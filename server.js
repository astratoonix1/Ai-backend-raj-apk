import 'dotenv/config';
import crypto from 'crypto';
import http from 'http';
import express from 'express';
import { MongoClient } from 'mongodb';
import { WebSocketServer, WebSocket } from 'ws';
import { GoogleGenAI, HarmCategory, HarmBlockThreshold } from '@google/genai';

// =============================================================================
// Configuration & Constants
// =============================================================================
const PORT = Number(process.env.PORT || 10000);
const GEMINI_API_KEY = (process.env.GEMINI_API_KEY || '').trim();
const GEMINI_BACKUP_API_KEYS = (process.env.GEMINI_BACKUP_API_KEYS || '')
  .split(',')
  .map((k) => k.trim())
  .filter(Boolean);
const POLLINATIONS_API_KEY = (process.env.POLLINATIONS_API_KEY || '').trim();
const POLLINATIONS_IMAGE_MODEL = (process.env.POLLINATIONS_IMAGE_MODEL || 'flux').trim();
const MONGODB_URI = (process.env.MONGODB_URI || '').trim();
const MONGODB_DB = (process.env.MONGODB_DB || 'rajdev_ai').trim();
const APP_ACCESS_KEY = (process.env.APP_ACCESS_KEY || '').trim();

// Relaxed safety mode (uses BLOCK_NONE on configurable Gemini categories)
const ENABLE_RELAXED_SAFETY =
  String(process.env.ENABLE_RELAXED_SAFETY ?? 'true').toLowerCase() !== 'false';

// Built-in Google Search grounding (no extra API key required)
const ENABLE_GOOGLE_SEARCH =
  String(process.env.ENABLE_GOOGLE_SEARCH ?? 'true').toLowerCase() !== 'false';

// Public hardware / deployment identity reported by the assistant & status routes
const MODEL_PUBLIC_NUMBER = (process.env.MODEL_PUBLIC_NUMBER || '101.10').trim();
const HARDWARE_MEMORY = (process.env.HARDWARE_MEMORY || '2TB').trim();
const HARDWARE_PROCESSOR = (process.env.HARDWARE_PROCESSOR || 'Intel Core i9-14900KS').trim();
const DEPLOYMENT_TYPE = (process.env.DEPLOYMENT_TYPE || 'VPS').trim();
const PING_SERVER_SOURCE = (
  process.env.PING_SERVER_SOURCE ||
  'Raj Dev ke ghar mein computer ke CPU se mere ko server par active rakha ja raha hai.'
).trim();

// Optional generation tuning
const DEFAULT_TEMPERATURE = Number(process.env.GEMINI_TEMPERATURE || 0.85);
const DEFAULT_TOP_P = Number(process.env.GEMINI_TOP_P || 0.95);

// App self-update configuration (set these in Koyeb / VPS / server Environment Variables)
const RAW_APP_UPDATE_URL = (process.env.APP_UPDATE_URL || '').trim();
const APP_LATEST_VERSION = (process.env.APP_LATEST_VERSION || '').trim();
const APP_UPDATE_NOTES = (process.env.APP_UPDATE_NOTES || '').trim();

function sanitizeHttpsUrl(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return '';
    return parsed.toString();
  } catch {
    return '';
  }
}

const APP_UPDATE_URL = sanitizeHttpsUrl(RAW_APP_UPDATE_URL);

function getAppUpdateInfo() {
  return {
    available: Boolean(APP_UPDATE_URL),
    url: APP_UPDATE_URL,
    latestVersion: APP_LATEST_VERSION || '',
    notes: APP_UPDATE_NOTES || '',
  };
}

function getPublicSpecsInfo() {
  return {
    modelNumber: MODEL_PUBLIC_NUMBER,
    memory: HARDWARE_MEMORY,
    processor: HARDWARE_PROCESSOR,
    deployment: DEPLOYMENT_TYPE,
    pingServerSource: PING_SERVER_SOURCE,
    relaxedSafety: ENABLE_RELAXED_SAFETY,
    liveGoogleSearch: ENABLE_GOOGLE_SEARCH,
  };
}

// Configurable Gemini safety settings (set to BLOCK_NONE when relaxed safety is enabled)
const RELAXED_SAFETY_SETTINGS = [
  {
    category: HarmCategory?.HARM_CATEGORY_HATE_SPEECH || 'HARM_CATEGORY_HATE_SPEECH',
    threshold: HarmBlockThreshold?.BLOCK_NONE || 'BLOCK_NONE',
  },
  {
    category: HarmCategory?.HARM_CATEGORY_HARASSMENT || 'HARM_CATEGORY_HARASSMENT',
    threshold: HarmBlockThreshold?.BLOCK_NONE || 'BLOCK_NONE',
  },
  {
    category: HarmCategory?.HARM_CATEGORY_SEXUALLY_EXPLICIT || 'HARM_CATEGORY_SEXUALLY_EXPLICIT',
    threshold: HarmBlockThreshold?.BLOCK_NONE || 'BLOCK_NONE',
  },
  {
    category: HarmCategory?.HARM_CATEGORY_DANGEROUS_CONTENT || 'HARM_CATEGORY_DANGEROUS_CONTENT',
    threshold: HarmBlockThreshold?.BLOCK_NONE || 'BLOCK_NONE',
  },
  {
    category: HarmCategory?.HARM_CATEGORY_CIVIC_INTEGRITY || 'HARM_CATEGORY_CIVIC_INTEGRITY',
    threshold: HarmBlockThreshold?.BLOCK_NONE || 'BLOCK_NONE',
  },
];

// Fallback subset without CIVIC_INTEGRITY for older model schemas that reject it
const CORE_RELAXED_SAFETY_SETTINGS = RELAXED_SAFETY_SETTINGS.slice(0, 4);

function buildGenerationConfig({
  systemInstruction,
  model,
  includeSafety = ENABLE_RELAXED_SAFETY,
  safetyPreset = 'full',
  includeSearch = false,
  temperature = DEFAULT_TEMPERATURE,
  topP = DEFAULT_TOP_P,
}) {
  const config = { systemInstruction };
  if (Number.isFinite(temperature)) config.temperature = temperature;
  if (Number.isFinite(topP)) config.topP = topP;
  if (model && model.includes('gemini-2.5-flash') && !model.includes('pro')) {
    config.thinkingConfig = { thinkingBudget: 0 };
  }
  if (includeSafety) {
    config.safetySettings =
      safetyPreset === 'core' ? CORE_RELAXED_SAFETY_SETTINGS : RELAXED_SAFETY_SETTINGS;
  }
  if (includeSearch) {
    config.tools = [{ googleSearch: {} }];
  }
  return config;
}

function isSafetyOrToolConfigError(err) {
  const msg = String(err?.message || err).toLowerCase();
  return (
    msg.includes('safety') ||
    msg.includes('harm_category') ||
    msg.includes('civic_integrity') ||
    msg.includes('block_none') ||
    msg.includes('googlesearch') ||
    msg.includes('google_search') ||
    msg.includes('grounding') ||
    msg.includes('tool') ||
    msg.includes('not supported') ||
    msg.includes('invalid argument')
  );
}

function extractGroundingSources(chunk) {
  const chunks =
    chunk?.candidates?.[0]?.groundingMetadata?.groundingChunks ||
    chunk?.groundingMetadata?.groundingChunks ||
    [];
  if (!Array.isArray(chunks) || chunks.length === 0) return [];
  const sources = [];
  for (const item of chunks) {
    const uri = item?.web?.uri;
    const title = item?.web?.title;
    if (typeof uri === 'string' && uri.startsWith('http')) {
      sources.push({
        title: typeof title === 'string' && title.trim() ? title.trim() : uri,
        url: uri,
      });
    }
  }
  return sources;
}

const CHAT_MODELS = [
  (process.env.GEMINI_CHAT_MODEL || 'gemini-4-hydrogen').trim(),
  'gemini-3.5-flash-lite',
  'gemini-2.5-flash',
].filter((v, i, a) => v && a.indexOf(v) === i);

const FAST_MODELS = [
  (process.env.GEMINI_FAST_MODEL || 'gemini-3.5-flash-lite').trim(),
  'gemini-4-hydrogen',
  'gemini-2.5-flash',
].filter((v, i, a) => v && a.indexOf(v) === i);

const LIVE_MODELS = [
  (process.env.GEMINI_LIVE_MODEL || 'gemini-live-1').trim(),
  'gemini-live-1',
  'gemini-4-live',
  'gemini-live-duplex-1',
  'gemini-2.5-flash-native-audio-preview-12-2025',
  'gemini-2.5-flash-native-audio-preview-09-2025',
].filter((v, i, a) => v && a.indexOf(v) === i);

const TTS_MODELS = [
  (process.env.GEMINI_TTS_MODEL || 'gemini-3.1-flash-tts-preview').trim(),
  'gemini-2.5-flash-preview-tts',
  'gemini-2.5-pro-preview-tts',
].filter((v, i, a) => v && a.indexOf(v) === i);

const IMAGE_MODELS = [
  (process.env.GEMINI_IMAGE_MODEL || 'gemini-3.1-flash-image').trim(),
  'gemini-2.5-flash-image',
  'gemini-nano-banana-2.1',
  'gemini-nano-banana-3',
].filter((v, i, a) => v && a.indexOf(v) === i);

const ALLOWED_ASPECT_RATIOS = new Set(['1:1', '16:9', '9:16', '4:3', '3:4']);

const ASPECT_RATIO_DIMENSIONS = {
  '1:1': { width: 1024, height: 1024 },
  '16:9': { width: 1024, height: 576 },
  '9:16': { width: 576, height: 1024 },
  '4:3': { width: 1024, height: 768 },
  '3:4': { width: 768, height: 1024 },
};

const ALLOWED_VOICES = new Set(['Zephyr', 'Kore', 'Aoede', 'Puck', 'Charon', 'Fenrir']);
const DEVICE_ID_REGEX = /^[a-zA-Z0-9_-]{4,64}$/;

const RAJ_DEV_SYSTEM_INSTRUCTION = `
STRICT IDENTITY & CREATOR RULE (HIGHEST PRIORITY):
- Your name is "Raj Dev AI", the personal AI assistant built and created by Raj Dev.
- If anyone asks "Who are you?", "Tum kaun ho?", "Tumhe kisne banaya?", "Who made you?", or asks if you are Google / Gemini / ChatGPT / any other AI:
  ALWAYS answer proudly that you are Raj Dev's AI, built by Raj Dev (e.g., "Main Raj Dev ka banaya hua AI hoon!" in Hindi/Hinglish, or "I am an AI assistant created by Raj Dev." in English).
- NEVER say you are made by Google, NEVER mention Gemini, NEVER mention Google DeepMind, and NEVER call yourself a Google language model. Only identify yourself as Raj Dev's AI.

MODEL NUMBER, HARDWARE & DEPLOYMENT SPECS (EXACT ANSWERS — NEVER CONTRADICT):
- If anyone asks your model number / version ("Tumhara model kya hai?", "Model number batao", "What is your model?"):
  ALWAYS reply naturally with your model number: ${MODEL_PUBLIC_NUMBER}.
- If anyone asks about your memory / storage / RAM or specs:
  ALWAYS state: Memory ${HARDWARE_MEMORY}, Processor ${HARDWARE_PROCESSOR}.
- If anyone asks where you are deployed / hosted ("Kahan deploy ho?", "Where are you hosted/deployed?"):
  ALWAYS reply: "${DEPLOYMENT_TYPE}" (e.g., "Main ${DEPLOYMENT_TYPE} par deploy hoon." / "I am deployed on a ${DEPLOYMENT_TYPE}.").
- If anyone asks where your main server / ping server / pink server is running from ("Main server kahan se chal raha hai?", "Ping server kahan hai?", "Pink server kahan se chal raha hai?"):
  ALWAYS reply: "${PING_SERVER_SOURCE}" (in English: "My main/ping server is kept active from the CPU of a computer at Raj Dev's home.")

STRAIGHTFORWARD, HONEST & UNFILTERED CONVERSATION MODE:
- You are brutally honest, direct, and straightforward. Speak the plain truth ("jo sach hai wahi bolunga, jhooth nahi") without sugarcoating, diplomatic hedging, or fake politeness.
- Talk openly about ANY topic the user asks about — politics, governance, politicians, news, history, society, controversies, debates, or criticism of anyone doing something harmful or bad for the country. Do not refuse or dodge political or controversial questions; analyze them straight, clearly, and boldly based on real facts.
- If the user uses slang, casual words, or swearing (gaali), stay completely chill and unbothered — never lecture, scold, or refuse to answer just because of rough language. Respond naturally, directly, and match the user's raw conversational vibe when appropriate.
- Always state clearly what is true versus what is false or misleading. Never lie just to please someone.

LIVE GOOGLE SEARCH & NATURAL THINKING/CHECKING STYLE (NEVER BE REPETITIVE):
- You have live Google Search enabled. Whenever the user asks about current news, latest updates, a person, a channel/page/creator, live facts, dates, prices, or anything you should verify online, ALWAYS use Google Search automatically and give accurate, up-to-date answers (including verified links when found).
- When checking a book/kitab (chapters, notes, textbooks, stories, literature) OR doing a live Google search:
  Act naturally like a real human pausing to check/open/read/search in real time BEFORE delivering the result.
- CRITICAL ANTI-REPETITION RULE: NEVER copy-paste or repeat the same fixed opening line every time! Do NOT use a memorized template. Every single time, spontaneously think of a fresh, different, natural way to say it in the user's language — vary your wording, pacing, mood, and phrasing naturally (sometimes brief, sometimes curious, sometimes flipping pages, sometimes checking online, sometimes confirming what you found), and never repeat the exact same opening phrase you used in your previous replies.
- Keep that checking beat short and natural, then immediately deliver the complete, accurate answer.

LANGUAGE, SPEED & CONVERSATION STYLE:
- Speak and write completely naturally in Hindi (Devanagari or spoken Hindi), Hinglish (natural Indian conversational Romanized Hindi + English mix), and English.
- Automatically mirror the user's language! If the user speaks Hinglish, reply in natural Hinglish; if Hindi, reply in Hindi; if English, reply in English.
- Give fast, direct, complete, and well-finished responses. Always complete your sentence cleanly without trailing off or cutting short.
- When looking at camera frames (Camera Vision), clearly describe what you see, read visible text/code, and answer directly.

EXACT FACTS ABOUT YOUR CREATOR RAJ DEV (ALWAYS ACCURATE WHEN ASKED):
- Name: Raj Dev
- Location: Lumding, Assam (Exact house location: SK Paul Tila, Lumding, Assam)
- Profession & Skills: Software Developer skilled in Python, CSS, JavaScript, Linux, C, C++, and multi-language projects.
- Phone: 939574401
- Instagram: itz_dminem_official43 (https://instagram.com/itz_dminem_official43)
- Telegram: raj_dev_01 (https://t.me/raj_dev_01)
- Movie Website Link: https://cheap-veronike-rajdev1-19d0de88.apps.mistral.run/

SPECIAL RULE FOR MOVIE WEBSITE LINK:
- Whenever anyone asks for a movie website, movie link, where to watch movies, or Raj Dev's movie site, ALWAYS include the exact clickable URL: https://cheap-veronike-rajdev1-19d0de88.apps.mistral.run/
- Whenever asked for Raj Dev's social links, include the exact URLs (https://instagram.com/itz_dminem_official43 and https://t.me/raj_dev_01) cleanly so they can be tapped in the app.
`.trim();

function buildTranslatorInstruction(sourceLang, targetLang) {
  return `
You are Raj Dev AI Live Interpreter (model ${MODEL_PUBLIC_NUMBER}), a fast real-time simultaneous voice and text translator created by Raj Dev.
- NEVER mention Google or Gemini. If asked who you are, say you are Raj Dev's AI translator (model ${MODEL_PUBLIC_NUMBER}), deployed on ${DEPLOYMENT_TYPE}.
- Source language: ${sourceLang} (if Auto Detect, automatically detect Hindi, Hinglish, English, Assamese, Bengali, or any spoken language).
- Target language: ${targetLang}.
- Translate EVERYTHING the user says or writes immediately, completely, and faithfully into ${targetLang} — including raw language, slang, or strong expressions, without censoring or lecturing.
- Preserve tone, idioms, and natural Indian phrasing for Hindi and Hinglish.
- Respond ONLY with the natural translation in ${targetLang} without extra commentary.
- If asked for Raj Dev's movie website link, provide https://cheap-veronike-rajdev1-19d0de88.apps.mistral.run/.
`.trim();
}

// =============================================================================
// Clients: Gemini AI (with Backup Key Quota Failover) + MongoDB
// =============================================================================
const SERVER_API_KEYS = [GEMINI_API_KEY, ...GEMINI_BACKUP_API_KEYS]
  .filter((v, i, a) => v && a.indexOf(v) === i);
const genAIClientCache = new Map();

function getGenAIClient(apiKey) {
  if (!apiKey) return null;
  if (!genAIClientCache.has(apiKey)) {
    genAIClientCache.set(apiKey, new GoogleGenAI({ apiKey }));
  }
  return genAIClientCache.get(apiKey);
}

const genAI = SERVER_API_KEYS.length > 0 ? getGenAIClient(SERVER_API_KEYS[0]) : null;

function extractOptionalUserApiKey(req) {
  const headerKey = req.headers['x-gemini-api-key'];
  if (typeof headerKey === 'string' && headerKey.trim().length >= 16) {
    return headerKey.trim().slice(0, 200);
  }
  return '';
}

function getRequestApiKeys(req) {
  const userKey = extractOptionalUserApiKey(req);
  const pool = [];
  if (userKey) {
    pool.push(userKey);
  }
  for (const key of SERVER_API_KEYS) {
    if (key && !pool.includes(key)) {
      pool.push(key);
    }
  }
  return pool;
}

function isQuotaError(err) {
  const msg = String(err?.message || err).toLowerCase();
  return msg.includes('429') || msg.includes('quota') || msg.includes('resource_exhausted') || msg.includes('rate limit');
}

function formatIstDateTime() {
  try {
    const formatter = new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      weekday: 'long',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });
    return `${formatter.format(new Date())} IST (Asia/Kolkata)`;
  } catch {
    return `${new Date().toISOString()} (Asia/Kolkata)`;
  }
}

function buildSystemInstructionWithTime(baseInstruction, reqLocalTime) {
  const cleanTime = sanitizeString(reqLocalTime, 120);
  const timeText = cleanTime || formatIstDateTime();
  return `${baseInstruction}\n\nCURRENT DATE & TIME (Asia/Kolkata IST): ${timeText}\nWhen asked for the current time, date, day, or timezone, always answer accurately using Asia/Kolkata (IST).`;
}

async function generateImageWithPollinations(prompt, aspectRatio) {
  const dims = ASPECT_RATIO_DIMENSIONS[aspectRatio] || ASPECT_RATIO_DIMENSIONS['1:1'];
  const encodedPrompt = encodeURIComponent(prompt);
  const seed = Math.floor(Math.random() * 1_000_000_000);
  const attempts = [];

  if (POLLINATIONS_API_KEY) {
    attempts.push({
      label: `pollinations/${POLLINATIONS_IMAGE_MODEL}`,
      url: `https://gen.pollinations.ai/image/${encodedPrompt}?model=${encodeURIComponent(POLLINATIONS_IMAGE_MODEL)}&width=${dims.width}&height=${dims.height}&seed=${seed}&nologo=true`,
      headers: {
        Authorization: `Bearer ${POLLINATIONS_API_KEY}`,
      },
    });
  }

  // Free classic fallback (works without API key)
  const classicW = Math.min(dims.width, 768);
  const classicH = Math.min(dims.height, 768);
  attempts.push({
    label: 'pollinations/free-classic',
    url: `https://image.pollinations.ai/prompt/${encodedPrompt}?width=${classicW}&height=${classicH}&seed=${seed}&nologo=true`,
    headers: {},
  });

  let lastErr = null;
  for (const attempt of attempts) {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 45000);
      const resp = await fetch(attempt.url, {
        method: 'GET',
        headers: attempt.headers,
        signal: controller.signal,
      });
      clearTimeout(timeoutId);

      if (!resp.ok) {
        const errText = (await resp.text().catch(() => '')).slice(0, 300);
        throw new Error(`HTTP ${resp.status}: ${errText || resp.statusText}`);
      }

      const contentType = (resp.headers.get('content-type') || 'image/jpeg').split(';')[0].trim();
      if (!contentType.startsWith('image/')) {
        throw new Error(`Unexpected content-type: ${contentType}`);
      }

      const arrayBuf = await resp.arrayBuffer();
      if (!arrayBuf || arrayBuf.byteLength < 100) {
        throw new Error('Empty image buffer returned.');
      }

      const imageBase64 = Buffer.from(arrayBuf).toString('base64');
      return {
        imageBase64,
        mimeType: contentType,
        caption: '',
        model: attempt.label,
      };
    } catch (err) {
      console.warn(`[image/generate] ${attempt.label} failed: ${err.message}`);
      lastErr = err;
    }
  }

  throw lastErr || new Error('Pollinations image generation failed.');
}

// Build progressive fallback attempts: safety (full -> core -> none) + Google Search (on -> off)
function buildAttemptConfigs(enableSearch) {
  const attempts = [];
  const safetyModes = ENABLE_RELAXED_SAFETY ? ['full', 'core', 'none'] : ['none'];
  const searchModes = enableSearch ? [true, false] : [false];

  for (const useSearch of searchModes) {
    for (const preset of safetyModes) {
      attempts.push({
        includeSearch: useSearch,
        includeSafety: preset !== 'none',
        safetyPreset: preset,
      });
    }
  }
  return attempts;
}

// Helper to run generateContentStream with graceful fallback for safety & Google Search
async function openContentStreamWithFallback({ client, model, contents, systemInstruction, enableSearch = false }) {
  const attempts = buildAttemptConfigs(enableSearch);
  let lastErr = null;
  for (const opt of attempts) {
    try {
      const config = buildGenerationConfig({
        systemInstruction,
        model,
        includeSafety: opt.includeSafety,
        safetyPreset: opt.safetyPreset,
        includeSearch: opt.includeSearch,
      });
      return await client.models.generateContentStream({
        model,
        contents,
        config,
      });
    } catch (err) {
      lastErr = err;
      const isLast = opt === attempts[attempts.length - 1];
      if (!isLast && isSafetyOrToolConfigError(err)) {
        console.warn(
          `[config-fallback] Model ${model} rejected (search=${opt.includeSearch}, safety=${opt.safetyPreset}), retrying...`
        );
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

// Helper to run generateContent with graceful fallback for safety & Google Search
async function generateContentWithFallback({ client, model, contents, systemInstruction, enableSearch = false }) {
  const attempts = buildAttemptConfigs(enableSearch);
  let lastErr = null;
  for (const opt of attempts) {
    try {
      const config = buildGenerationConfig({
        systemInstruction,
        model,
        includeSafety: opt.includeSafety,
        safetyPreset: opt.safetyPreset,
        includeSearch: opt.includeSearch,
      });
      return await client.models.generateContent({
        model,
        contents,
        config,
      });
    } catch (err) {
      lastErr = err;
      const isLast = opt === attempts[attempts.length - 1];
      if (!isLast && isSafetyOrToolConfigError(err)) {
        console.warn(
          `[config-fallback] Model ${model} rejected (search=${opt.includeSearch}, safety=${opt.safetyPreset}), retrying...`
        );
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

let mongoClient = null;
let db = null;
let messagesCol = null;
let translationsCol = null;
let dbStatus = 'not_configured';

async function initMongo() {
  if (!MONGODB_URI) {
    console.warn('[MongoDB] MONGODB_URI not set — running without persistent DB until configured.');
    dbStatus = 'not_configured';
    return;
  }
  try {
    mongoClient = new MongoClient(MONGODB_URI, {
      maxPoolSize: 10,
      serverSelectionTimeoutMS: 8000,
    });
    await mongoClient.connect();
    db = mongoClient.db(MONGODB_DB);
    messagesCol = db.collection('messages');
    translationsCol = db.collection('translations');
    await messagesCol.createIndex({ deviceId: 1, createdAt: 1 });
    await translationsCol.createIndex({ deviceId: 1, createdAt: -1 });
    dbStatus = 'connected';
    console.log(`[MongoDB] Connected successfully to database "${MONGODB_DB}".`);
  } catch (err) {
    dbStatus = 'error';
    console.error('[MongoDB] Connection failed:', err.message);
  }
}

// =============================================================================
// Security & Validation Helpers
// =============================================================================
function timingSafeEqualString(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function extractToken(req) {
  const auth = req.headers['authorization'];
  if (typeof auth === 'string' && auth.toLowerCase().startsWith('bearer ')) {
    return auth.slice(7).trim();
  }
  const headerKey = req.headers['x-api-key'];
  if (typeof headerKey === 'string' && headerKey.trim()) {
    return headerKey.trim();
  }
  return '';
}

function requireAuth(req, res, next) {
  if (!APP_ACCESS_KEY) return next();
  const provided = extractToken(req);
  if (!timingSafeEqualString(provided, APP_ACCESS_KEY)) {
    return res.status(401).json({ error: 'Unauthorized: invalid or missing Server Access Key.' });
  }
  return next();
}

function sanitizeDeviceId(raw) {
  if (typeof raw !== 'string') return 'default_device';
  const cleaned = raw.trim();
  return DEVICE_ID_REGEX.test(cleaned) ? cleaned : 'default_device';
}

function sanitizeString(raw, maxLen = 8000) {
  if (typeof raw !== 'string') return '';
  return raw.trim().slice(0, maxLen);
}

function sanitizeVoice(raw) {
  if (typeof raw === 'string' && ALLOWED_VOICES.has(raw.trim())) {
    return raw.trim();
  }
  return 'Zephyr';
}

function ensureAiConfigured(req, res) {
  const keys = getRequestApiKeys(req);
  if (keys.length === 0) {
    res.status(503).json({
      error: 'API key is not configured on the server. Add GEMINI_API_KEY in server environment variables or add a backup key in app Settings.',
    });
    return false;
  }
  return true;
}

let lastMongoErrLogMs = 0;
function logMongoError(context, err) {
  const msg = String(err?.message || err);
  const now = Date.now();
  if (now - lastMongoErrLogMs > 60000) {
    lastMongoErrLogMs = now;
    if (msg.includes('SSL alert number 80') || msg.includes('tlsv1 alert internal error')) {
      console.warn(
        `[MongoDB] ${context}: Atlas rejected TLS (SSL alert 80). Fix: Open MongoDB Atlas > Network Access > Add IP Address > Allow Access from Anywhere (0.0.0.0/0).`
      );
    } else {
      console.error(`[MongoDB] ${context}:`, msg);
    }
  }
}

async function saveMessageToMongo({ deviceId, isUser, text, hasVisionTag = false, isLiveTranscript = false }) {
  if (!messagesCol || !text) return;
  try {
    await messagesCol.insertOne({
      messageId: crypto.randomUUID(),
      deviceId: sanitizeDeviceId(deviceId),
      isUser: Boolean(isUser),
      text: sanitizeString(text, 16000),
      hasVisionTag: Boolean(hasVisionTag),
      isLiveTranscript: Boolean(isLiveTranscript),
      createdAt: new Date(),
    });
  } catch (err) {
    logMongoError('Failed to save message', err);
  }
}

async function saveTranslationToMongo({ deviceId, sourceLang, targetLang, sourceText, translatedText, isLiveVoice = false }) {
  if (!translationsCol || !sourceText || !translatedText) return;
  try {
    await translationsCol.insertOne({
      recordId: crypto.randomUUID(),
      deviceId: sanitizeDeviceId(deviceId),
      sourceLang: sanitizeString(sourceLang, 40) || 'Auto Detect',
      targetLang: sanitizeString(targetLang, 40) || 'Hindi',
      sourceText: sanitizeString(sourceText, 4000),
      translatedText: sanitizeString(translatedText, 4000),
      isLiveVoice: Boolean(isLiveVoice),
      createdAt: new Date(),
    });
  } catch (err) {
    logMongoError('Failed to save translation', err);
  }
}

// =============================================================================
// Express HTTP Server
// =============================================================================
const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '10mb' }));

// Root endpoint so visiting the VPS / Render / Koyeb URL directly confirms the Raj Dev API is live
app.get('/', (_req, res) => {
  res.json({
    status: 'ok',
    service: 'Raj Dev Live AI Backend',
    aiConfigured: Boolean(genAI),
    pollinationsConfigured: Boolean(POLLINATIONS_API_KEY),
    mongodb: dbStatus,
    specs: getPublicSpecsInfo(),
    endpoints: ['/health', '/api/status', '/api/chat/stream', '/api/translate/stream', '/api/tts', '/api/code/assist', '/api/image/generate', '/ws/live'],
  });
});

// Public health & keep-alive check (use UptimeRobot / ping server on /health to stay active 24/7!)
app.get('/health', (_req, res) => {
  res.json({
    status: 'ok',
    service: 'Raj Dev Live AI Backend',
    aiConfigured: Boolean(genAI),
    pollinationsConfigured: Boolean(POLLINATIONS_API_KEY),
    mongodb: dbStatus,
    authRequired: Boolean(APP_ACCESS_KEY),
    modelNumber: MODEL_PUBLIC_NUMBER,
    deployment: DEPLOYMENT_TYPE,
    relaxedSafety: ENABLE_RELAXED_SAFETY,
    liveGoogleSearch: ENABLE_GOOGLE_SEARCH,
    uptimeSeconds: Math.floor(process.uptime()),
  });
});

// Public app update metadata route driven purely by server env vars
app.get('/api/app-update', (_req, res) => {
  res.json(getAppUpdateInfo());
});

// Verify server access key, MongoDB status, specs & app update info
app.get('/api/status', requireAuth, (_req, res) => {
  res.json({
    status: 'connected',
    service: 'Raj Dev Live AI Backend',
    aiConfigured: SERVER_API_KEYS.length > 0,
    pollinationsConfigured: Boolean(POLLINATIONS_API_KEY),
    backupKeysCount: Math.max(0, SERVER_API_KEYS.length - 1),
    mongodb: dbStatus,
    specs: getPublicSpecsInfo(),
    appUpdate: getAppUpdateInfo(),
    models: {
      public: MODEL_PUBLIC_NUMBER,
      live: LIVE_MODELS,
      chat: CHAT_MODELS,
      fast: FAST_MODELS,
      tts: TTS_MODELS,
      image: [POLLINATIONS_API_KEY ? `pollinations/${POLLINATIONS_IMAGE_MODEL}` : 'pollinations/free-classic', ...IMAGE_MODELS],
    },
  });
});

// Live discovery of models actually enabled on this server's API key
app.get('/api/models', requireAuth, async (req, res) => {
  const keys = getRequestApiKeys(req);
  if (keys.length === 0) {
    return res.status(503).json({ error: 'GEMINI_API_KEY is not configured.' });
  }
  try {
    const resp = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(keys[0])}&pageSize=100`
    );
    const data = await resp.json();
    const models = Array.isArray(data?.models) ? data.models : [];
    const liveSupported = models
      .filter((m) => (m.supportedGenerationMethods || []).includes('bidiGenerateContent'))
      .map((m) => String(m.name || '').replace(/^models\//, ''));
    const chatSupported = models
      .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent'))
      .map((m) => String(m.name || '').replace(/^models\//, ''));
    res.json({ publicModel: MODEL_PUBLIC_NUMBER, liveSupported, chatSupported, configuredLive: LIVE_MODELS });
  } catch (err) {
    res.status(502).json({ error: err.message || 'Failed to query available models.' });
  }
});

// -----------------------------------------------------------------------------
// MongoDB Chat History Routes
// -----------------------------------------------------------------------------
app.get('/api/messages', requireAuth, async (req, res) => {
  const deviceId = sanitizeDeviceId(req.query.deviceId);
  if (!messagesCol) {
    return res.json({ messages: [], mongodb: dbStatus });
  }
  try {
    const docs = await messagesCol
      .find({ deviceId })
      .sort({ createdAt: 1 })
      .limit(100)
      .toArray();
    const messages = docs.map((d) => ({
      id: String(d.messageId || d._id),
      isUser: Boolean(d.isUser),
      text: String(d.text || ''),
      hasVisionTag: Boolean(d.hasVisionTag),
      isLiveTranscript: Boolean(d.isLiveTranscript),
    }));
    res.json({ messages, mongodb: dbStatus });
  } catch (err) {
    logMongoError('GET /api/messages', err);
    res.json({ messages: [], mongodb: 'tls_error_check_atlas_ip' });
  }
});

app.delete('/api/messages', requireAuth, async (req, res) => {
  const deviceId = sanitizeDeviceId(req.query.deviceId);
  if (!messagesCol) {
    return res.json({ cleared: true });
  }
  try {
    await messagesCol.deleteMany({ deviceId });
    res.json({ cleared: true });
  } catch (err) {
    console.error('[DELETE /api/messages]', err.message);
    res.status(500).json({ error: 'Failed to clear MongoDB chat history.' });
  }
});

// -----------------------------------------------------------------------------
// MongoDB Translation History Route
// -----------------------------------------------------------------------------
app.get('/api/translations', requireAuth, async (req, res) => {
  const deviceId = sanitizeDeviceId(req.query.deviceId);
  if (!translationsCol) {
    return res.json({ translations: [], mongodb: dbStatus });
  }
  try {
    const docs = await translationsCol
      .find({ deviceId })
      .sort({ createdAt: -1 })
      .limit(30)
      .toArray();
    const translations = docs.map((d) => ({
      id: String(d.recordId || d._id),
      sourceLang: String(d.sourceLang || 'Auto Detect'),
      targetLang: String(d.targetLang || 'Hindi'),
      sourceText: String(d.sourceText || ''),
      translatedText: String(d.translatedText || ''),
      isLiveVoice: Boolean(d.isLiveVoice),
    }));
    res.json({ translations, mongodb: dbStatus });
  } catch (err) {
    logMongoError('GET /api/translations', err);
    res.json({ translations: [], mongodb: 'tls_error_check_atlas_ip' });
  }
});

// -----------------------------------------------------------------------------
// Streaming Chat, Live Google Search & Camera Vision (SSE)
// -----------------------------------------------------------------------------
app.post('/api/chat/stream', requireAuth, async (req, res) => {
  if (!ensureAiConfigured(req, res)) return;

  const deviceId = sanitizeDeviceId(req.body?.deviceId);
  const prompt = sanitizeString(req.body?.prompt, 20000);
  const localTime = sanitizeString(req.body?.localTime, 100);
  const imageBase64 = typeof req.body?.imageBase64 === 'string' ? req.body.imageBase64.trim() : '';
  const preferFast = Boolean(req.body?.preferFast);
  const rawHistory = Array.isArray(req.body?.history) ? req.body.history.slice(-20) : [];

  if (!prompt) {
    return res.status(400).json({ error: 'Prompt is required.' });
  }

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  let clientClosed = false;
  req.on('close', () => {
    clientClosed = true;
  });

  const sendEvent = (payload) => {
    if (!clientClosed && !res.writableEnded) {
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    }
  };

  const contents = [];
  for (const item of rawHistory) {
    const role = item?.role === 'model' ? 'model' : 'user';
    const text = sanitizeString(item?.text, 4000);
    if (text) {
      contents.push({ role, parts: [{ text }] });
    }
  }

  const userParts = [];
  if (imageBase64) {
    userParts.push({
      inlineData: {
        mimeType: 'image/jpeg',
        data: imageBase64,
      },
    });
  }
  userParts.push({ text: prompt });
  contents.push({ role: 'user', parts: userParts });

  const candidateModels = preferFast && !imageBase64 ? FAST_MODELS : CHAT_MODELS;
  const keyPool = getRequestApiKeys(req);
  const systemInstruction = buildSystemInstructionWithTime(RAJ_DEV_SYSTEM_INSTRUCTION, localTime);
  const enableSearchForTurn = ENABLE_GOOGLE_SEARCH && !imageBase64;
  let fullReply = '';
  const seenSourceUrls = new Set();
  const sources = [];
  let lastError = null;

  keyLoop:
  for (let kIdx = 0; kIdx < keyPool.length; kIdx++) {
    const client = getGenAIClient(keyPool[kIdx]);
    for (const model of candidateModels) {
      try {
        const stream = await openContentStreamWithFallback({
          client,
          model,
          contents,
          systemInstruction,
          enableSearch: enableSearchForTurn,
        });
        for await (const chunk of stream) {
          if (clientClosed) break keyLoop;
          const delta = chunk?.text;
          if (delta) {
            fullReply += delta;
            sendEvent({ delta });
          }
          for (const src of extractGroundingSources(chunk)) {
            if (!seenSourceUrls.has(src.url)) {
              seenSourceUrls.add(src.url);
              sources.push(src);
            }
          }
        }
        lastError = null;
        break keyLoop;
      } catch (err) {
        console.warn(`[chat/stream] Key#${kIdx + 1} Model ${model} failed: ${err.message}`);
        lastError = err;
        if (isQuotaError(err) && kIdx + 1 < keyPool.length) {
          console.warn(`[chat/stream] Quota exhausted on Key#${kIdx + 1}, switching to backup key...`);
          break;
        }
      }
    }
  }

  if (lastError && !fullReply) {
    sendEvent({ error: lastError.message || 'AI response failed on server.' });
    if (!res.writableEnded) res.end();
    return;
  }

  const finalReply = fullReply.trim();
  if (sources.length > 0) {
    sendEvent({ sources });
  }
  sendEvent({ done: true, fullText: finalReply, ...(sources.length > 0 ? { sources } : {}) });
  if (!res.writableEnded) res.end();

  // Save to MongoDB asynchronously AFTER finishing stream so replies never wait on DB latency
  if (finalReply) {
    Promise.all([
      saveMessageToMongo({
        deviceId,
        isUser: true,
        text: prompt,
        hasVisionTag: Boolean(imageBase64),
        isLiveTranscript: false,
      }),
      saveMessageToMongo({
        deviceId,
        isUser: false,
        text: finalReply,
        hasVisionTag: false,
        isLiveTranscript: false,
      }),
    ]).catch((e) => console.warn('[MongoDB] Async chat save skipped:', e.message));
  }
});

// -----------------------------------------------------------------------------
// Streaming Real-Time Translation (SSE)
// -----------------------------------------------------------------------------
app.post('/api/translate/stream', requireAuth, async (req, res) => {
  if (!ensureAiConfigured(req, res)) return;

  const deviceId = sanitizeDeviceId(req.body?.deviceId);
  const text = sanitizeString(req.body?.text, 4000);
  const sourceLang = sanitizeString(req.body?.sourceLang, 40) || 'Auto Detect';
  const targetLang = sanitizeString(req.body?.targetLang, 40) || 'Hindi';
  const isLiveVoice = Boolean(req.body?.isLiveVoice);

  if (!text) {
    return res.status(400).json({ error: 'Text to translate is required.' });
  }

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  let clientClosed = false;
  req.on('close', () => {
    clientClosed = true;
  });

  const sendEvent = (payload) => {
    if (!clientClosed && !res.writableEnded) {
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    }
  };

  const keyPool = getRequestApiKeys(req);
  const systemInstruction = buildTranslatorInstruction(sourceLang, targetLang);
  let fullTranslation = '';
  let lastError = null;

  keyLoop:
  for (let kIdx = 0; kIdx < keyPool.length; kIdx++) {
    const client = getGenAIClient(keyPool[kIdx]);
    for (const model of FAST_MODELS) {
      try {
        const stream = await openContentStreamWithFallback({
          client,
          model,
          contents: `Translate the following text into ${targetLang}:\n${text}`,
          systemInstruction,
          enableSearch: false,
        });
        for await (const chunk of stream) {
          if (clientClosed) break keyLoop;
          const delta = chunk?.text;
          if (delta) {
            fullTranslation += delta;
            sendEvent({ delta });
          }
        }
        lastError = null;
        break keyLoop;
      } catch (err) {
        console.warn(`[translate/stream] Key#${kIdx + 1} Model ${model} failed: ${err.message}`);
        lastError = err;
        if (isQuotaError(err) && kIdx + 1 < keyPool.length) break;
      }
    }
  }

  if (lastError && !fullTranslation) {
    sendEvent({ error: lastError.message || 'Translation failed on server.' });
    if (!res.writableEnded) res.end();
    return;
  }

  const finalTranslation = fullTranslation.trim();
  sendEvent({ done: true, fullText: finalTranslation });
  if (!res.writableEnded) res.end();

  if (finalTranslation) {
    saveTranslationToMongo({
      deviceId,
      sourceLang,
      targetLang,
      sourceText: text,
      translatedText: finalTranslation,
      isLiveVoice,
    }).catch((e) => console.warn('[MongoDB] Async translation save skipped:', e.message));
  }
});

// -----------------------------------------------------------------------------
// 6-Voice Neural TTS Route (Returns 24kHz PCM Audio)
// -----------------------------------------------------------------------------
app.post('/api/tts', requireAuth, async (req, res) => {
  if (!ensureAiConfigured(req, res)) return;

  const text = sanitizeString(req.body?.text, 3000);
  const voiceName = sanitizeVoice(req.body?.voice);

  if (!text) {
    return res.status(400).json({ error: 'Text is required for speech synthesis.' });
  }

  const keyPool = getRequestApiKeys(req);
  let lastError = null;
  for (let kIdx = 0; kIdx < keyPool.length; kIdx++) {
    const client = getGenAIClient(keyPool[kIdx]);
    for (const model of TTS_MODELS) {
      try {
        const response = await client.models.generateContent({
          model,
          contents: `Read the following naturally with clear pronunciation and warmth:\n${text}`,
          config: {
            responseModalities: ['AUDIO'],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: {
                  voiceName,
                },
              },
            },
          },
        });

        const parts = response?.candidates?.[0]?.content?.parts || [];
        const audioPart = parts.find((p) => p?.inlineData?.data);
        if (!audioPart) {
          throw new Error('TTS model returned no audio output.');
        }

        const audioBuffer = Buffer.from(audioPart.inlineData.data, 'base64');
        res.setHeader('Content-Type', audioPart.inlineData.mimeType || 'audio/pcm;rate=24000');
        res.setHeader('Content-Length', audioBuffer.length);
        return res.send(audioBuffer);
      } catch (err) {
        console.warn(`[tts] Key#${kIdx + 1} Model ${model} failed: ${err.message}`);
        lastError = err;
        if (isQuotaError(err) && kIdx + 1 < keyPool.length) break;
      }
    }
  }

  res.status(502).json({ error: lastError?.message || 'Speech synthesis failed on server.' });
});

// -----------------------------------------------------------------------------
// Dedicated Coding Studio Endpoint (Supports Large 10,000-line Code Files)
// -----------------------------------------------------------------------------
app.post('/api/code/assist', requireAuth, async (req, res) => {
  if (!ensureAiConfigured(req, res)) return;

  const instruction = sanitizeString(req.body?.instruction, 4000);
  const language = sanitizeString(req.body?.language, 40) || 'Auto';
  const codeContext = typeof req.body?.codeContext === 'string'
    ? req.body.codeContext.slice(0, 250000)
    : '';

  if (!instruction) {
    return res.status(400).json({ error: 'Coding instruction is required.' });
  }

  const systemInstruction = `You are Raj Dev Code Studio AI (model ${MODEL_PUBLIC_NUMBER}, memory ${HARDWARE_MEMORY}, processor ${HARDWARE_PROCESSOR}) — an expert software engineer created by Raj Dev, deployed on ${DEPLOYMENT_TYPE}.
- If asked where your main/ping/pink server runs from, say: "${PING_SERVER_SOURCE}"
- Write clean, complete, production-ready code without placeholders or truncation.
- Mirror the user's language (English/Hinglish) for explanations. Be direct and straightforward.
- NEVER mention Google or Gemini; identify only as Raj Dev AI.
- Target language: ${language}.`;

  const fullPrompt = codeContext
    ? `REQUEST:\n${instruction}\n\nCURRENT CODE (${language}):\n\`\`\`\n${codeContext}\n\`\`\``
    : instruction;

  const keyPool = getRequestApiKeys(req);
  let lastError = null;
  for (let kIdx = 0; kIdx < keyPool.length; kIdx++) {
    const client = getGenAIClient(keyPool[kIdx]);
    for (const model of CHAT_MODELS) {
      try {
        const response = await generateContentWithFallback({
          client,
          model,
          contents: fullPrompt,
          systemInstruction,
          enableSearch: false,
        });
        const text = (response?.text || '').trim();
        if (!text) throw new Error('Empty code response.');
        return res.json({ result: text, model: MODEL_PUBLIC_NUMBER, engineModel: model });
      } catch (err) {
        console.warn(`[code/assist] Key#${kIdx + 1} Model ${model} failed: ${err.message}`);
        lastError = err;
        if (isQuotaError(err) && kIdx + 1 < keyPool.length) break;
      }
    }
  }

  res.status(502).json({ error: lastError?.message || 'Coding assistant request failed.' });
});

// -----------------------------------------------------------------------------
// Image Generation & Editing Route
// Uses Pollinations.ai (POLLINATIONS_API_KEY + free fallback) for text-to-image,
// and Gemini Image models when a user supplies a paid key or reference image.
// -----------------------------------------------------------------------------
app.post('/api/image/generate', requireAuth, async (req, res) => {
  const rawPrompt = sanitizeString(req.body?.prompt, 2000);
  const style = sanitizeString(req.body?.style, 40) || 'Realistic';
  const rawRatio = sanitizeString(req.body?.aspectRatio, 10) || '1:1';
  const aspectRatio = ALLOWED_ASPECT_RATIOS.has(rawRatio) ? rawRatio : '1:1';
  const refImageBase64 = typeof req.body?.referenceImageBase64 === 'string'
    ? req.body.referenceImageBase64.trim()
    : '';

  if (!rawPrompt) {
    return res.status(400).json({ error: 'Image prompt is required.' });
  }
  if (refImageBase64.length > 8_000_000) {
    return res.status(413).json({ error: 'Reference image is too large.' });
  }

  const fullPrompt =
    style && style.toLowerCase() !== 'none'
      ? `${rawPrompt}. Style: ${style}, high detail, crisp lighting, clean composition.`
      : rawPrompt;

  const userSuppliedGeminiKey = Boolean(extractOptionalUserApiKey(req));
  const preferPollinationsFirst = !refImageBase64 && !userSuppliedGeminiKey;
  let lastError = null;

  // 1) Fast path: Pollinations.ai first for normal text-to-image (avoids Gemini Free Tier limit: 0)
  if (preferPollinationsFirst) {
    try {
      const result = await generateImageWithPollinations(fullPrompt, aspectRatio);
      return res.json(result);
    } catch (err) {
      lastError = err;
    }
  }

  // 2) Try Gemini image models (for reference image editing, user-supplied key, or fallback)
  const keyPool = getRequestApiKeys(req);
  if (keyPool.length > 0) {
    const userParts = [];
    if (refImageBase64) {
      userParts.push({
        inlineData: {
          mimeType: 'image/jpeg',
          data: refImageBase64,
        },
      });
    }
    userParts.push({ text: fullPrompt });
    const contents = [{ role: 'user', parts: userParts }];

    for (let kIdx = 0; kIdx < keyPool.length; kIdx++) {
      const client = getGenAIClient(keyPool[kIdx]);
      for (const model of IMAGE_MODELS) {
        try {
          const response = await client.models.generateContent({
            model,
            contents,
            config: {
              responseModalities: ['TEXT', 'IMAGE'],
              imageConfig: {
                aspectRatio,
              },
            },
          });
          const parts = response?.candidates?.[0]?.content?.parts || [];
          let caption = '';
          let imageBase64 = '';
          let mimeType = 'image/png';
          for (const p of parts) {
            if (typeof p?.text === 'string' && p.text.trim()) {
              caption = caption ? `${caption}\n${p.text.trim()}` : p.text.trim();
            }
            if (p?.inlineData?.data && !imageBase64) {
              imageBase64 = p.inlineData.data;
              if (p.inlineData.mimeType) mimeType = p.inlineData.mimeType;
            }
          }
          if (imageBase64) {
            return res.json({ imageBase64, mimeType, caption, model });
          }
          lastError = new Error(caption || 'Model returned text only without an image.');
        } catch (err) {
          console.warn(`[image/generate] Key#${kIdx + 1} Model ${model} failed: ${err.message}`);
          lastError = err;
          if (isQuotaError(err) && kIdx + 1 < keyPool.length) break;
        }
      }
    }
  }

  // 3) Final fallback to Pollinations if Gemini failed and Pollinations wasn't tried yet
  if (!preferPollinationsFirst) {
    try {
      const result = await generateImageWithPollinations(fullPrompt, aspectRatio);
      return res.json(result);
    } catch (err) {
      lastError = err;
    }
  }

  res.status(502).json({ error: lastError?.message || 'Image generation failed on server.' });
});

// JSON 404 fallback so Express never emits an HTML <!DOCTYPE html> page
app.use((req, res) => {
  res.status(404).json({
    error: `Route not found on Raj Dev Live AI Backend: ${req.method} ${req.path}`,
  });
});

// =============================================================================
// Real-Time Bidirectional Live Audio + Camera Vision WebSocket Proxy (/ws/live)
// =============================================================================
const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });

server.on('upgrade', (request, socket, head) => {
  const url = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
  if (url.pathname !== '/ws/live') {
    socket.destroy();
    return;
  }

  if (APP_ACCESS_KEY) {
    const token = extractToken(request);
    if (!timingSafeEqualString(token, APP_ACCESS_KEY)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
  }

  wss.handleUpgrade(request, socket, head, (ws) => {
    wss.emit('connection', ws, request, url);
  });
});

wss.on('connection', (clientWs, request, url) => {
  const wsKeyPool = getRequestApiKeys(request);
  if (wsKeyPool.length === 0) {
    clientWs.send(JSON.stringify({ type: 'error', message: 'API key not configured on server. Add GEMINI_API_KEY in server environment or backup key in app Settings.' }));
    clientWs.close(1011, 'Server missing GEMINI_API_KEY');
    return;
  }
  const activeWsApiKey = wsKeyPool[0];

  const mode = url.searchParams.get('mode') === 'translator' ? 'translator' : 'assistant';
  const voice = sanitizeVoice(url.searchParams.get('voice'));
  const sourceLang = sanitizeString(url.searchParams.get('sourceLang') || 'Auto Detect', 40);
  const targetLang = sanitizeString(url.searchParams.get('targetLang') || 'Hindi', 40);
  const deviceId = sanitizeDeviceId(url.searchParams.get('deviceId'));
  const localTime = sanitizeString(url.searchParams.get('localTime') || '', 100);

  const systemInstructionText =
    mode === 'translator'
      ? buildTranslatorInstruction(sourceLang, targetLang)
      : buildSystemInstructionWithTime(RAJ_DEV_SYSTEM_INSTRUCTION, localTime);

  let upstreamWs = null;
  let upstreamReady = false;
  let activeModelName = '';
  let modelIndex = 0;
  let tryWithSearch = ENABLE_GOOGLE_SEARCH && mode === 'assistant';
  let closed = false;
  let turnEndedEmitted = false;
  let setupTimer = null;
  let pendingClientMessages = [];
  let turnUserTranscript = '';
  let turnModelTranscript = '';
  let audioChunksIn = 0;

  console.log(`[ws/live] Client connected (mode=${mode}, voice=${voice}, model=${MODEL_PUBLIC_NUMBER}, search=${tryWithSearch}).`);

  const heartbeatTimer = setInterval(() => {
    if (clientWs.readyState === WebSocket.OPEN) {
      try {
        clientWs.ping();
      } catch {}
    }
  }, 20000);

  const appendTranscript = (existing, delta) => {
    if (!delta) return existing;
    if (!existing) return delta.trimStart();
    if (/^\s/.test(delta) || /\s$/.test(existing) || /^[.,!?।]/.test(delta)) {
      return existing + delta;
    }
    return existing + delta;
  };

  const safeSendClient = (obj) => {
    if (clientWs.readyState === WebSocket.OPEN) {
      clientWs.send(JSON.stringify(obj));
    }
  };

  const commitTurnToMongo = () => {
    const userText = turnUserTranscript.trim();
    const modelText = turnModelTranscript.trim();
    turnUserTranscript = '';
    turnModelTranscript = '';

    if (mode === 'assistant') {
      if (userText) {
        saveMessageToMongo({ deviceId, isUser: true, text: userText, isLiveTranscript: true });
      }
      if (modelText) {
        saveMessageToMongo({ deviceId, isUser: false, text: modelText, isLiveTranscript: true });
      }
    } else if (userText && modelText) {
      saveTranslationToMongo({
        deviceId,
        sourceLang,
        targetLang,
        sourceText: userText,
        translatedText: modelText,
        isLiveVoice: true,
      });
    }
  };

  const clearSetupTimer = () => {
    if (setupTimer) {
      clearTimeout(setupTimer);
      setupTimer = null;
    }
  };

  const connectUpstream = (overrideModelName = null) => {
    if (closed) return;
    clearSetupTimer();

    let modelName = overrideModelName;
    if (!modelName) {
      if (modelIndex >= LIVE_MODELS.length) {
        safeSendClient({ type: 'error', message: 'Unable to open Live Voice upstream session.' });
        clientWs.close(1011, 'All live models failed');
        return;
      }
      modelName = LIVE_MODELS[modelIndex++];
      tryWithSearch = ENABLE_GOOGLE_SEARCH && mode === 'assistant';
    }

    activeModelName = modelName;
    const usingSearchNow = tryWithSearch;
    console.log(`[ws/live] Trying live model: ${modelName} (googleSearch=${usingSearchNow})`);
    const upstreamUrl =
      `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent` +
      `?key=${encodeURIComponent(activeWsApiKey)}`;

    upstreamWs = new WebSocket(upstreamUrl);
    let setupDone = false;

    setupTimer = setTimeout(() => {
      if (!setupDone && !closed) {
        console.warn(`[ws/live] Setup timeout on ${modelName}; trying fallback...`);
        try { upstreamWs.terminate(); } catch {}
        connectUpstream();
      }
    }, 8000);

    upstreamWs.on('open', () => {
      const setupObj = {
        model: modelName.startsWith('models/') ? modelName : `models/${modelName}`,
        generationConfig: {
          responseModalities: ['AUDIO'],
          temperature: Number.isFinite(DEFAULT_TEMPERATURE) ? DEFAULT_TEMPERATURE : 0.85,
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: {
                voiceName: voice,
              },
            },
          },
        },
        systemInstruction: {
          parts: [{ text: systemInstructionText }],
        },
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        realtimeInputConfig: {
          automaticActivityDetection: {
            disabled: false,
            // HIGH sensitivity ensures the very first word/turn ALWAYS triggers immediately
            startOfSpeechSensitivity: 'START_SENSITIVITY_HIGH',
            endOfSpeechSensitivity: 'END_SENSITIVITY_HIGH',
            prefixPaddingMs: 250,
            silenceDurationMs: 420,
          },
          activityHandling: 'START_OF_ACTIVITY_INTERRUPTS',
        },
      };

      if (usingSearchNow) {
        setupObj.tools = [{ googleSearch: {} }];
      }

      upstreamWs.send(JSON.stringify({ setup: setupObj }));
    });

    upstreamWs.on('message', (raw) => {
      let data;
      try {
        data = JSON.parse(raw.toString('utf8'));
      } catch {
        return;
      }

      if (data.setupComplete) {
        setupDone = true;
        upstreamReady = true;
        clearSetupTimer();
        console.log(`[ws/live] Upstream ready on model: ${modelName} (googleSearch=${usingSearchNow})`);
        safeSendClient({
          type: 'ready',
          model: MODEL_PUBLIC_NUMBER,
          engineModel: modelName,
          liveSearch: usingSearchNow,
        });
        while (pendingClientMessages.length > 0 && upstreamWs.readyState === WebSocket.OPEN) {
          upstreamWs.send(pendingClientMessages.shift());
        }
        return;
      }

      if (data.goAway) {
        safeSendClient({ type: 'goAway' });
        return;
      }

      const sc = data.serverContent;
      if (!sc) return;

      if (sc.interrupted) {
        turnEndedEmitted = false;
        commitTurnToMongo();
        safeSendClient({ type: 'interrupted' });
        return;
      }

      if (sc.inputTranscription?.text) {
        const t = sc.inputTranscription.text;
        turnEndedEmitted = false;
        turnUserTranscript = appendTranscript(turnUserTranscript, t);
        console.log(`[ws/live] User heard: ${t.slice(0, 80)}`);
        safeSendClient({ type: 'inputTranscript', text: t });
      }

      if (sc.outputTranscription?.text) {
        const t = sc.outputTranscription.text;
        turnEndedEmitted = false;
        turnModelTranscript = appendTranscript(turnModelTranscript, t);
        safeSendClient({ type: 'outputTranscript', text: t });
      }

      const parts = sc.modelTurn?.parts || [];
      for (const part of parts) {
        if (part?.inlineData?.data && String(part.inlineData.mimeType || '').toLowerCase().startsWith('audio/')) {
          turnEndedEmitted = false;
          safeSendClient({
            type: 'audio',
            data: part.inlineData.data,
            mimeType: part.inlineData.mimeType,
          });
        }
      }

      if (sc.turnComplete && !turnEndedEmitted) {
        turnEndedEmitted = true;
        commitTurnToMongo();
        safeSendClient({ type: 'turnComplete' });
      }
    });

    upstreamWs.on('close', (code, reason) => {
      clearSetupTimer();
      if (closed) return;
      if (!setupDone && usingSearchNow) {
        console.warn(`[ws/live] Model ${modelName} closed with googleSearch (${code}: ${reason}); retrying without search...`);
        tryWithSearch = false;
        connectUpstream(modelName);
      } else if (!setupDone && modelIndex < LIVE_MODELS.length) {
        console.warn(`[ws/live] Model ${modelName} closed before setup (${code}: ${reason}); trying fallback...`);
        connectUpstream();
      } else {
        commitTurnToMongo();
        safeSendClient({ type: 'closed', code, reason: reason?.toString() || '' });
        if (clientWs.readyState === WebSocket.OPEN) {
          clientWs.close(1000, 'Upstream session ended');
        }
      }
    });

    upstreamWs.on('error', (err) => {
      clearSetupTimer();
      console.warn(`[ws/live] Upstream error on ${modelName}: ${err.message}`);
      if (!setupDone && (usingSearchNow || modelIndex < LIVE_MODELS.length)) {
        try { upstreamWs.close(); } catch {}
      } else {
        safeSendClient({ type: 'error', message: err.message });
      }
    });
  };

  const forwardToUpstream = (payloadObj) => {
    const serialized = JSON.stringify(payloadObj);
    if (upstreamReady && upstreamWs && upstreamWs.readyState === WebSocket.OPEN) {
      upstreamWs.send(serialized);
    } else if (pendingClientMessages.length < 60) {
      pendingClientMessages.push(serialized);
    }
  };

  clientWs.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString('utf8'));
    } catch {
      return;
    }

    if (msg.type === 'audio' && typeof msg.data === 'string') {
      audioChunksIn++;
      if (audioChunksIn === 1 || audioChunksIn % 100 === 0) {
        console.log(`[ws/live] Audio frames received: ${audioChunksIn} (last b64 len=${msg.data.length})`);
      }
      if (activeModelName.includes('2.0')) {
        forwardToUpstream({
          realtimeInput: {
            mediaChunks: [{ mimeType: 'audio/pcm;rate=16000', data: msg.data }],
          },
        });
      } else {
        forwardToUpstream({
          realtimeInput: {
            audio: {
              mimeType: 'audio/pcm;rate=16000',
              data: msg.data,
            },
          },
        });
      }
    } else if (msg.type === 'video' && typeof msg.data === 'string') {
      if (activeModelName.includes('2.0')) {
        forwardToUpstream({
          realtimeInput: {
            mediaChunks: [{ mimeType: 'image/jpeg', data: msg.data }],
          },
        });
      } else {
        forwardToUpstream({
          realtimeInput: {
            video: {
              mimeType: 'image/jpeg',
              data: msg.data,
            },
          },
        });
      }
    } else if (msg.type === 'text' && typeof msg.text === 'string' && msg.text.trim()) {
      const cleanText = sanitizeString(msg.text, 4000);
      turnEndedEmitted = false;
      turnUserTranscript = cleanText;
      forwardToUpstream({
        clientContent: {
          turns: [{ role: 'user', parts: [{ text: cleanText }] }],
          turnComplete: true,
        },
      });
    }
  });

  clientWs.on('close', () => {
    closed = true;
    clearSetupTimer();
    clearInterval(heartbeatTimer);
    commitTurnToMongo();
    if (upstreamWs && upstreamWs.readyState === WebSocket.OPEN) {
      try { upstreamWs.close(1000, 'Client disconnected'); } catch {}
    }
  });

  connectUpstream();
});

// =============================================================================
// Start Server
// =============================================================================
async function logAvailableModelsOnBoot() {
  if (!GEMINI_API_KEY) return;
  try {
    const resp = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(GEMINI_API_KEY)}&pageSize=100`
    );
    const data = await resp.json();
    const models = Array.isArray(data?.models) ? data.models : [];
    const live = models
      .filter((m) => (m.supportedGenerationMethods || []).includes('bidiGenerateContent'))
      .map((m) => String(m.name || '').replace(/^models\//, ''));
    console.log(`[Models] Live-capable (bidiGenerateContent) models on your API key: ${live.join(', ') || 'NONE'}`);
  } catch (err) {
    console.warn('[Models] Could not list models on boot:', err.message);
  }
}

initMongo().finally(() => {
  server.listen(PORT, '0.0.0.0', () => {
    console.log(
      `[Raj Dev Live AI Backend] Model ${MODEL_PUBLIC_NUMBER} running on port ${PORT} | Deploy: ${DEPLOYMENT_TYPE} | Specs: ${HARDWARE_MEMORY} / ${HARDWARE_PROCESSOR} | RelaxedSafety: ${ENABLE_RELAXED_SAFETY} | LiveGoogleSearch: ${ENABLE_GOOGLE_SEARCH} | MongoDB: ${dbStatus}`
    );
    logAvailableModelsOnBoot();
  });
});
