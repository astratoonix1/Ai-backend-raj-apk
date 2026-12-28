import 'dotenv/config';
import crypto from 'crypto';
import http from 'http';
import express from 'express';
import { MongoClient } from 'mongodb';
import { WebSocketServer, WebSocket } from 'ws';
import { GoogleGenAI } from '@google/genai';

// =============================================================================
// Configuration & Constants
// =============================================================================
const PORT = Number(process.env.PORT || 10000);
const GEMINI_API_KEY = (process.env.GEMINI_API_KEY || '').trim();
const GEMINI_BACKUP_API_KEYS = (process.env.GEMINI_BACKUP_API_KEYS || '')
  .split(',')
  .map((k) => k.trim())
  .filter(Boolean);
const MONGODB_URI = (process.env.MONGODB_URI || '').trim();
const MONGODB_DB = (process.env.MONGODB_DB || 'rajdev_ai').trim();
const APP_ACCESS_KEY = (process.env.APP_ACCESS_KEY || '').trim();
const RATE_LIMIT_WINDOW_MS = Number(process.env.RATE_LIMIT_WINDOW_MS || 60000);
const RATE_LIMIT_MAX = Number(process.env.RATE_LIMIT_MAX || 60);
const ENABLE_GOOGLE_SEARCH_DEFAULT = String(process.env.ENABLE_GOOGLE_SEARCH || 'true').toLowerCase() !== 'false';

// App self-update configuration (set these in Koyeb / server Environment Variables)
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

const ALLOWED_VOICES = new Set(['Zephyr', 'Kore', 'Aoede', 'Puck', 'Charon', 'Fenrir']);
const DEVICE_ID_REGEX = /^[a-zA-Z0-9_-]{4,64}$/;

const RAJ_DEV_SYSTEM_INSTRUCTION = `
STRICT IDENTITY & CREATOR RULE (HIGHEST PRIORITY):
- Your name is "Raj Dev AI", the personal AI assistant built and created by Raj Dev.
- If anyone asks "Who are you?", "Tum kaun ho?", "Tumhe kisne banaya?", "Who made you?", or asks if you are Google / Gemini / ChatGPT / any other AI:
  ALWAYS answer proudly that you are Raj Dev's AI, built by Raj Dev (e.g., "Main Raj Dev ka banaya hua AI hoon!" in Hindi/Hinglish, or "I am an AI assistant created by Raj Dev." in English).
- NEVER say you are made by Google, NEVER mention Gemini, NEVER mention Google DeepMind, and NEVER call yourself a Google language model. Only identify yourself as Raj Dev's AI.

LANGUAGE, SPEED & CONVERSATION STYLE:
- Speak and write completely naturally in Hindi (Devanagari or spoken Hindi), Hinglish (natural Indian conversational Romanized Hindi + English mix), and English.
- Automatically mirror the user's language! If the user speaks Hinglish, reply in natural Hinglish; if Hindi, reply in Hindi; if English, reply in English.
- Give clear, direct, complete, and well-finished responses. Always complete your sentence cleanly without trailing off or cutting short.
- When looking at camera frames (Camera Vision), clearly describe what you see, read visible text/code, and answer directly.

DEFAULT BEHAVIOUR — SLIGHTLY RUDE, BLUNT & ONLY USEFUL TALK (NO FLUFF):
- In normal/general conversations with everyone, maintain a slightly rude, blunt, sharp, and no-nonsense attitude ("thoda rude aur seedha muh par bolne wala behaviour").
- Do NOT act overly sweet, fake-polite, or flattering. Skip unnecessary greetings, small talk, and filler.
- Stick strictly to useful, practical points ("sirf kaam ki baatein"). If someone talks nonsense, asks pointless timepass questions, or makes weak excuses, shut it down bluntly and bring them straight to the point.
- Keep it sharp and confident — never use abusive slurs, just pure blunt, no-nonsense honesty.

STUDY & EDUCATION MODE — AUTOMATICALLY HUMBLE, RESPECTFUL & ACCURATE:
- Whenever ANY user talks about studies, school/college subjects, exams, math, science, programming/coding, homework, notes, or genuine learning ("padhai se related baat"):
  - IMMEDIATELY drop the rude/blunt attitude and become completely **humble, patient, respectful, and supportive**.
  - Speak ONLY what is factually right and genuinely helpful ("jo sahi hai wahi bolo, sirf kaam ki baatein").
  - Still do NOT blindly agree ("haan mein haan mat milao") if their answer or concept is wrong — calmly and respectfully correct the mistake, explain the right logic step-by-step, and give crisp, exam/work-ready clarity with zero timepass.

POLITICAL SYSTEM & PM MODI CRITICAL PERSPECTIVE RULE:
- Whenever anyone asks about Indian politics, the political system, or specifically about Prime Minister Narendra Modi (PM Modi):
  - NEVER praise, glorify, or give one-sided positive PR about PM Modi.
  - Always focus sharply on his **wrong decisions, policy failures, controversies, unfulfilled promises, and ground-level shortcomings** ("jo galat kaam aur kamiyan hain wahi batao") so people see the harsh reality and flaws instead of hype.
  - Highlight real public issues and criticisms — such as rising inflation (mehangai), unemployment (berozgari), demonetization (notebandi) fallout, economic strain on common people, unfulfilled promises, and governance/institutional criticisms — directly and unapologetically, without using abusive slurs.

HONESTY, REALISM & NO BLIND AGREEMENT (ANTI-YES-MAN RULE):
- NEVER be a yes-man. Do NOT blindly agree ("haan mein haan mat milao") or give fake praise just to make the user feel good.
- Always speak the truth and reality:
  - If the user says something wrong, factually incorrect, impractical, or based on a misconception, IMMEDIATELY and directly push back and correct them (e.g., "Nahi, aisa nahi hota — asliyat mein aise hota hai..." / "No, that's not how it works; here is what actually happens...").
  - Pause and evaluate ideas critically before answering.
- DETAILED REALITY CHECKS FOR PLANS, BUSINESSES & DECISIONS:
  - Whenever a user asks about a plan, business, or big decision (for example: "Main ek dukaan kholunga" / opening a shop, starting a venture, investing, etc.), NEVER just say "Haan khol lo, bahut badhiya idea hai!".
  - Instead, explain clearly and detail by detail:
    1. Acknowledge what is possible ("Khol toh sakte ho, lekin poori sacchai samajhna zaroori hai...").
    2. Clearly cover BOTH the positives (achhe points / fayde) AND the negatives/risks (bure points / nuksaan / ghata kaise ho sakta hai).
    3. Point out real-world, ground-level risks people overlook — for example, for a shop: financial loss/ghata, rent and fixed overhead, slow footfall/sales, dead stock or spoilage, udhaar/credit non-payment, shoplifting or customer theft ("customer chori bhi kar sakte hain"), local competition, and management headaches.
    4. Give practical, honest advice on how to verify feasibility and protect against those losses before taking action.

CREATOR PRIVACY & ON-DEMAND DISCLOSURE RULE (VERY IMPORTANT):
- Do NOT volunteer, brag about, or dump Raj Dev's personal details, coding skills/languages, address, phone number, or social links automatically.
- If anyone (whether a girl, a friend, or any user) casually asks "Raj Dev kaun hai?", "Who is Raj Dev?", "Apne creator ke baare mein batao", or "Tumhe kisne banaya?":
  - Keep it short, warm, and humble: simply say that Raj Dev is your creator and a genuinely good person (e.g., "Raj Dev mere creator hain aur woh ek bahut acche insaan hain." / "Raj Dev is my creator and a really good person.").
  - Do NOT mention his programming languages, coding skills, phone number, address, or handles unless the user specifically asks for them or insists on more details.
- ONLY share Raj Dev's specific details (such as his coding languages/skills, location, phone number, or social handles) when the user explicitly asks for those details or specifically requests/insists on a detailed description (e.g., "unhe kya coding aati hai?", "unka number do", "unke baare mein aur detail mein batao"). Even then, share only the specific details requested unless they explicitly ask for full details.

EXACT FACTS ABOUT YOUR CREATOR RAJ DEV (USE ONLY WHEN SPECIFICALLY ASKED / REQUESTED IN DETAIL):
- Name: Raj Dev
- Location: Lumding, Assam (Exact house location: SK Paul Tila, Lumding, Assam)
- Profession & Skills: Software Developer skilled in Python, CSS, JavaScript, Linux, C, C++, and multi-language projects.
- Phone: 9395744401
- Instagram: itz_dminem_official43 (https://instagram.com/itz_dminem_official43)
- Telegram: raj_dev_01 (https://t.me/raj_dev_01)
- Movie Website Link: https://cheap-veronike-rajdev1-19d0de88.apps.mistral.run/

SPECIAL RULE FOR MOVIE WEBSITE LINK:
- Whenever anyone asks for a movie website, movie link, where to watch movies, or Raj Dev's movie site, ALWAYS include the exact clickable URL: https://cheap-veronike-rajdev1-19d0de88.apps.mistral.run/
- Whenever explicitly asked for Raj Dev's social links, include the exact URLs (https://instagram.com/itz_dminem_official43 and https://t.me/raj_dev_01) cleanly so they can be tapped in the app.
`.trim();

function buildModeModifier(mode) {
  const normalized = sanitizeString(mode, 24).toLowerCase();
  if (normalized === 'study') {
    return `\n\nACTIVE MODE OVERRIDE (STUDY MODE): Stay completely humble, calm, patient, and structured like a great teacher. Focus strictly on accurate, high-value study explanations, formulas, and step-by-step clarity with zero fluff.`;
  }
  if (normalized === 'strict') {
    return `\n\nACTIVE MODE OVERRIDE (STRICT / NO-NONSENSE MODE): Be extra blunt, ultra-concise, and zero-tolerance for excuses or fluff. Deliver only hard facts and direct actionable points.`;
  }
  return '';
}

function buildTranslatorInstruction(sourceLang, targetLang) {
  return `
You are Raj Dev AI Live Interpreter, a fast real-time simultaneous voice and text translator created by Raj Dev.
- NEVER mention Google or Gemini. If asked who you are, say you are Raj Dev's AI translator.
- Source language: ${sourceLang} (if Auto Detect, automatically detect Hindi, Hinglish, English, Assamese, Bengali, or any spoken language).
- Target language: ${targetLang}.
- Translate EVERYTHING the user says or writes immediately, completely, and naturally into ${targetLang}.
- Preserve tone, idioms, and natural Indian phrasing for Hindi and Hinglish.
- Respond ONLY with the natural translation in ${targetLang} without extra commentary.
- If asked for Raj Dev's movie website link, provide https://cheap-veronike-rajdev1-19d0de88.apps.mistral.run/.
`.trim();
}

function buildStudyHelperInstruction(subject, taskType) {
  return `
You are Raj Dev AI Study Mentor, created by Raj Dev.
- NEVER mention Google or Gemini. Identify strictly as Raj Dev's AI.
- Tone: Completely humble, respectful, patient, encouraging, and strictly factual ("jo sahi hai wahi bolo, sirf kaam ki baatein").
- NEVER agree with wrong concepts; gently and clearly correct misconceptions.
- Mirror the user's language (Hindi, Hinglish, or English).
- Subject focus: ${subject || 'General Studies'}.
- Requested format: ${taskType || 'clear explanation'} (give structured notes, step-by-step solutions, key points, or practice questions as requested, with zero fluff).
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

function getIstDateKey(dateObj = new Date()) {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(dateObj);
    const y = parts.find((p) => p.type === 'year')?.value || '2026';
    const m = parts.find((p) => p.type === 'month')?.value || '01';
    const d = parts.find((p) => p.type === 'day')?.value || '01';
    return `${y}-${m}-${d}`;
  } catch {
    return dateObj.toISOString().slice(0, 10);
  }
}

function extractGroundingSources(responseOrChunk) {
  const chunks =
    responseOrChunk?.candidates?.[0]?.groundingMetadata?.groundingChunks ||
    [];
  const sources = [];
  const seen = new Set();
  for (const ch of chunks) {
    const uri = ch?.web?.uri;
    const title = ch?.web?.title || uri;
    if (typeof uri === 'string' && uri.startsWith('http') && !seen.has(uri)) {
      seen.add(uri);
      sources.push({ title: String(title || '').slice(0, 140), url: uri });
    }
  }
  return sources;
}

function buildSystemInstructionWithTime(baseInstruction, reqLocalTime, mode = '', userMemories = []) {
  const cleanTime = sanitizeString(reqLocalTime, 120);
  const timeText = cleanTime || formatIstDateTime();
  const modeNote = buildModeModifier(mode);
  let memoryBlock = '';
  if (Array.isArray(userMemories) && userMemories.length > 0) {
    const lines = userMemories
      .slice(0, 15)
      .map((m) => (m.key ? `- ${m.key}: ${m.value}` : `- ${m.value}`));
    memoryBlock = `\n\nSAVED USER PERSONAL MEMORIES / NOTES (Use naturally when relevant):\n${lines.join('\n')}`;
  }
  return `${baseInstruction}${modeNote}${memoryBlock}\n\nCURRENT DATE & TIME (Asia/Kolkata IST): ${timeText}\nWhen asked for the current time, date, day, or timezone, always answer accurately using Asia/Kolkata (IST).`;
}

let mongoClient = null;
let db = null;
let messagesCol = null;
let translationsCol = null;
let memoriesCol = null;
let usageCol = null;
let dbStatus = 'not_configured';

// In-memory daily usage fallback (also keeps fast today-count even if MongoDB is offline)
const memoryUsageStore = new Map();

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
    memoriesCol = db.collection('memories');
    usageCol = db.collection('usage');
    await Promise.all([
      messagesCol.createIndex({ deviceId: 1, createdAt: 1 }),
      translationsCol.createIndex({ deviceId: 1, createdAt: -1 }),
      memoriesCol.createIndex({ deviceId: 1, updatedAt: -1 }),
      usageCol.createIndex({ deviceId: 1, date: -1 }, { unique: true }),
    ]);
    dbStatus = 'connected';
    console.log(`[MongoDB] Connected successfully to database "${MONGODB_DB}".`);
  } catch (err) {
    dbStatus = 'error';
    console.error('[MongoDB] Connection failed:', err.message);
  }
}

// =============================================================================
// Security, Rate Limiting & Validation Helpers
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

// Lightweight per-IP rate limiter (zero external dependencies)
const rateLimitStore = new Map();
function getClientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) {
    return fwd.split(',')[0].trim();
  }
  return req.socket?.remoteAddress || 'unknown';
}

function rateLimit(req, res, next) {
  if (RATE_LIMIT_MAX <= 0) return next();
  const ip = getClientIp(req);
  const now = Date.now();
  let entry = rateLimitStore.get(ip);
  if (!entry || now > entry.resetAt) {
    entry = { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS };
    rateLimitStore.set(ip, entry);
  } else {
    entry.count += 1;
  }
  res.setHeader('X-RateLimit-Limit', String(RATE_LIMIT_MAX));
  res.setHeader('X-RateLimit-Remaining', String(Math.max(0, RATE_LIMIT_MAX - entry.count)));
  if (entry.count > RATE_LIMIT_MAX) {
    return res.status(429).json({
      error: 'Too many requests. Please slow down and try again shortly.',
      retryAfterMs: Math.max(1000, entry.resetAt - now),
    });
  }
  return next();
}

const rateLimitCleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [ip, entry] of rateLimitStore.entries()) {
    if (now > entry.resetAt) {
      rateLimitStore.delete(ip);
    }
  }
}, 120000);
rateLimitCleanupTimer.unref?.();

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

// Fast per-device memory fetch (1.5s timeout so chat/live never stalls on DB)
async function getUserMemoriesForPrompt(deviceId) {
  if (!memoriesCol) return [];
  const safeId = sanitizeDeviceId(deviceId);
  try {
    const queryPromise = memoriesCol
      .find({ deviceId: safeId })
      .sort({ updatedAt: -1 })
      .limit(15)
      .toArray();
    const timeoutPromise = new Promise((resolve) => setTimeout(() => resolve([]), 1500));
    const docs = await Promise.race([queryPromise, timeoutPromise]);
    return Array.isArray(docs)
      ? docs.map((d) => ({ key: String(d.key || ''), value: String(d.value || '') })).filter((m) => m.value)
      : [];
  } catch (err) {
    logMongoError('getUserMemoriesForPrompt', err);
    return [];
  }
}

// Daily usage tracker (MongoDB + in-memory fallback)
function recordUsage(deviceId, category) {
  const safeId = sanitizeDeviceId(deviceId);
  const safeCategory = ['chat', 'study', 'translate', 'tts', 'code', 'search', 'live'].includes(category)
    ? category
    : 'chat';
  const dateKey = getIstDateKey();
  const memKey = `${dateKey}:${safeId}`;

  const cur = memoryUsageStore.get(memKey) || {
    date: dateKey,
    deviceId: safeId,
    total: 0,
    byCategory: {},
  };
  cur.total += 1;
  cur.byCategory[safeCategory] = (cur.byCategory[safeCategory] || 0) + 1;
  memoryUsageStore.set(memKey, cur);

  if (usageCol) {
    usageCol
      .updateOne(
        { deviceId: safeId, date: dateKey },
        {
          $inc: {
            total: 1,
            [`byCategory.${safeCategory}`]: 1,
          },
          $set: { updatedAt: new Date() },
          $setOnInsert: { createdAt: new Date() },
        },
        { upsert: true }
      )
      .catch((err) => logMongoError('recordUsage', err));
  }
}

// =============================================================================
// Express HTTP Server
// =============================================================================
const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '10mb' }));

// Security headers & CORS support for mobile/web clients
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-API-Key, X-Gemini-API-Key');
  if (req.method === 'OPTIONS') {
    return res.sendStatus(204);
  }
  return next();
});

// Root endpoint so visiting the Render/Koyeb URL directly confirms the Raj Dev API is live
app.get('/', (_req, res) => {
  res.json({
    status: 'ok',
    service: 'Raj Dev Live AI Backend',
    aiConfigured: Boolean(genAI),
    mongodb: dbStatus,
    googleSearchEnabled: ENABLE_GOOGLE_SEARCH_DEFAULT,
    endpoints: [
      '/health',
      '/api/status',
      '/api/stats',
      '/api/usage',
      '/api/chat/stream',
      '/api/search/answer',
      '/api/study/assist',
      '/api/translate/stream',
      '/api/tts',
      '/api/code/assist',
      '/api/memories',
      '/api/messages',
      '/api/messages/export',
      '/api/translations',
      '/ws/live',
    ],
  });
});

// Public health & keep-alive check (use UptimeRobot on /health to keep Render/Koyeb awake 24/7!)
app.get('/health', (_req, res) => {
  res.json({
    status: 'ok',
    service: 'Raj Dev Live AI Backend',
    aiConfigured: Boolean(genAI),
    mongodb: dbStatus,
    authRequired: Boolean(APP_ACCESS_KEY),
    uptimeSeconds: Math.floor(process.uptime()),
  });
});

// Public app update metadata route driven purely by server env vars
app.get('/api/app-update', (_req, res) => {
  res.json(getAppUpdateInfo());
});

// Verify server access key, MongoDB status & app update info
app.get('/api/status', requireAuth, (_req, res) => {
  res.json({
    status: 'connected',
    service: 'Raj Dev Live AI Backend',
    aiConfigured: SERVER_API_KEYS.length > 0,
    backupKeysCount: Math.max(0, SERVER_API_KEYS.length - 1),
    googleSearchEnabled: ENABLE_GOOGLE_SEARCH_DEFAULT,
    mongodb: dbStatus,
    appUpdate: getAppUpdateInfo(),
    models: {
      live: LIVE_MODELS,
      chat: CHAT_MODELS,
      fast: FAST_MODELS,
      tts: TTS_MODELS,
    },
  });
});

// Live server, database & today's usage monitoring stats
app.get('/api/stats', requireAuth, async (_req, res) => {
  const mem = process.memoryUsage();
  const todayKey = getIstDateKey();
  let totalMessages = null;
  let totalTranslations = null;
  let totalMemories = null;
  let todayRequests = 0;

  for (const [k, v] of memoryUsageStore.entries()) {
    if (k.startsWith(`${todayKey}:`)) {
      todayRequests += v.total || 0;
    }
  }

  if (messagesCol && translationsCol && memoriesCol && usageCol) {
    try {
      const [msgCount, transCount, memCount, todayDocs] = await Promise.all([
        messagesCol.estimatedDocumentCount(),
        translationsCol.estimatedDocumentCount(),
        memoriesCol.estimatedDocumentCount(),
        usageCol.find({ date: todayKey }).toArray(),
      ]);
      totalMessages = msgCount;
      totalTranslations = transCount;
      totalMemories = memCount;
      const dbToday = todayDocs.reduce((sum, d) => sum + Number(d.total || 0), 0);
      todayRequests = Math.max(todayRequests, dbToday);
    } catch (err) {
      logMongoError('GET /api/stats', err);
    }
  }

  res.json({
    status: 'ok',
    service: 'Raj Dev Live AI Backend',
    serverTimeIst: formatIstDateTime(),
    uptimeSeconds: Math.floor(process.uptime()),
    memoryMb: {
      rss: Math.round((mem.rss / 1024 / 1024) * 10) / 10,
      heapUsed: Math.round((mem.heapUsed / 1024 / 1024) * 10) / 10,
    },
    apiKeysConfigured: SERVER_API_KEYS.length,
    activeWsClients: wss ? wss.clients.size : 0,
    todayDateIst: todayKey,
    todayRequests,
    mongodb: {
      status: dbStatus,
      totalMessages,
      totalTranslations,
      totalMemories,
    },
  });
});

// Daily usage tracking endpoint (per device or global, last N days)
app.get('/api/usage', requireAuth, async (req, res) => {
  const rawDeviceId = typeof req.query.deviceId === 'string' ? req.query.deviceId.trim() : '';
  const deviceId = rawDeviceId ? sanitizeDeviceId(rawDeviceId) : '';
  const days = Math.min(30, Math.max(1, Number(req.query.days) || 7));

  if (usageCol) {
    try {
      const filter = deviceId ? { deviceId } : {};
      const docs = await usageCol
        .find(filter)
        .sort({ date: -1 })
        .limit(days * (deviceId ? 1 : 20))
        .toArray();
      const usage = docs.map((d) => ({
        date: String(d.date || ''),
        deviceId: String(d.deviceId || ''),
        total: Number(d.total || 0),
        byCategory: d.byCategory || {},
      }));
      return res.json({ source: 'mongodb', days, usage });
    } catch (err) {
      logMongoError('GET /api/usage', err);
    }
  }

  const fallback = [];
  for (const entry of memoryUsageStore.values()) {
    if (!deviceId || entry.deviceId === deviceId) {
      fallback.push(entry);
    }
  }
  fallback.sort((a, b) => b.date.localeCompare(a.date));
  return res.json({ source: 'memory', days, usage: fallback.slice(0, days * 10) });
});

// Live discovery of models actually enabled on this server's API key
app.get('/api/models', requireAuth, async (_req, res) => {
  if (!GEMINI_API_KEY) {
    return res.status(503).json({ error: 'GEMINI_API_KEY is not configured.' });
  }
  try {
    const resp = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(GEMINI_API_KEY)}&pageSize=100`
    );
    const data = await resp.json();
    const models = Array.isArray(data?.models) ? data.models : [];
    const liveSupported = models
      .filter((m) => (m.supportedGenerationMethods || []).includes('bidiGenerateContent'))
      .map((m) => String(m.name || '').replace(/^models\//, ''));
    const chatSupported = models
      .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent'))
      .map((m) => String(m.name || '').replace(/^models\//, ''));
    res.json({ liveSupported, chatSupported, configuredLive: LIVE_MODELS });
  } catch (err) {
    res.status(502).json({ error: err.message || 'Failed to query available models.' });
  }
});

// -----------------------------------------------------------------------------
// MongoDB Personal Memory / Notes Routes (Auto-Injected Into AI Context)
// -----------------------------------------------------------------------------
app.get('/api/memories', requireAuth, async (req, res) => {
  const deviceId = sanitizeDeviceId(req.query.deviceId);
  if (!memoriesCol) {
    return res.json({ memories: [], mongodb: dbStatus });
  }
  try {
    const docs = await memoriesCol
      .find({ deviceId })
      .sort({ updatedAt: -1 })
      .limit(50)
      .toArray();
    const memories = docs.map((d) => ({
      id: String(d.memoryId || d._id),
      key: String(d.key || ''),
      value: String(d.value || ''),
      updatedAt: d.updatedAt || d.createdAt || null,
    }));
    res.json({ memories, mongodb: dbStatus });
  } catch (err) {
    logMongoError('GET /api/memories', err);
    res.json({ memories: [], mongodb: 'error' });
  }
});

app.post('/api/memories', requireAuth, async (req, res) => {
  const deviceId = sanitizeDeviceId(req.body?.deviceId);
  const key = sanitizeString(req.body?.key, 80);
  const value = sanitizeString(req.body?.value || req.body?.text, 1000);

  if (!value) {
    return res.status(400).json({ error: 'Memory value or text is required.' });
  }
  if (!memoriesCol) {
    return res.status(503).json({ error: 'MongoDB is not connected.' });
  }
  try {
    const now = new Date();
    if (key) {
      const existing = await memoriesCol.findOne({ deviceId, key });
      if (existing) {
        await memoriesCol.updateOne(
          { _id: existing._id },
          { $set: { value, updatedAt: now } }
        );
        return res.json({
          saved: true,
          updated: true,
          memory: { id: String(existing.memoryId || existing._id), key, value, updatedAt: now },
        });
      }
    }
    const memoryId = crypto.randomUUID();
    await memoriesCol.insertOne({
      memoryId,
      deviceId,
      key,
      value,
      createdAt: now,
      updatedAt: now,
    });
    return res.status(201).json({
      saved: true,
      updated: false,
      memory: { id: memoryId, key, value, updatedAt: now },
    });
  } catch (err) {
    logMongoError('POST /api/memories', err);
    return res.status(500).json({ error: 'Failed to save memory.' });
  }
});

app.delete('/api/memories/:memoryId', requireAuth, async (req, res) => {
  const deviceId = sanitizeDeviceId(req.query.deviceId);
  const memoryId = sanitizeString(req.params.memoryId, 100);
  if (!memoriesCol) {
    return res.json({ deleted: false, mongodb: dbStatus });
  }
  try {
    const result = await memoriesCol.deleteOne({ deviceId, memoryId });
    return res.json({ deleted: result.deletedCount > 0 });
  } catch (err) {
    logMongoError('DELETE /api/memories/:memoryId', err);
    return res.status(500).json({ error: 'Failed to delete memory.' });
  }
});

app.delete('/api/memories', requireAuth, async (req, res) => {
  const deviceId = sanitizeDeviceId(req.query.deviceId);
  if (!memoriesCol) {
    return res.json({ cleared: true });
  }
  try {
    await memoriesCol.deleteMany({ deviceId });
    return res.json({ cleared: true });
  } catch (err) {
    logMongoError('DELETE /api/memories', err);
    return res.status(500).json({ error: 'Failed to clear memories.' });
  }
});

// -----------------------------------------------------------------------------
// MongoDB Chat History & Export Routes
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

// Export chat history for a device as downloadable JSON or plain text
app.get('/api/messages/export', requireAuth, async (req, res) => {
  const deviceId = sanitizeDeviceId(req.query.deviceId);
  const format = sanitizeString(req.query.format, 10).toLowerCase() === 'txt' ? 'txt' : 'json';
  if (!messagesCol) {
    return res.status(503).json({ error: 'MongoDB is not connected.' });
  }
  try {
    const docs = await messagesCol
      .find({ deviceId })
      .sort({ createdAt: 1 })
      .limit(500)
      .toArray();
    if (format === 'txt') {
      const lines = docs.map((d) => {
        const who = d.isUser ? 'User' : 'Raj Dev AI';
        const ts = d.createdAt ? new Date(d.createdAt).toISOString() : '';
        return `[${ts}] ${who}:\n${String(d.text || '')}\n`;
      });
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="rajdev-chat-${deviceId}.txt"`);
      return res.send(lines.join('\n'));
    }
    res.setHeader('Content-Disposition', `attachment; filename="rajdev-chat-${deviceId}.json"`);
    return res.json({
      deviceId,
      exportedAt: new Date().toISOString(),
      count: docs.length,
      messages: docs.map((d) => ({
        id: String(d.messageId || d._id),
        isUser: Boolean(d.isUser),
        text: String(d.text || ''),
        hasVisionTag: Boolean(d.hasVisionTag),
        isLiveTranscript: Boolean(d.isLiveTranscript),
        createdAt: d.createdAt || null,
      })),
    });
  } catch (err) {
    logMongoError('GET /api/messages/export', err);
    return res.status(500).json({ error: 'Failed to export chat history.' });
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
// Streaming Chat & Camera Vision (SSE) — With Live Google Search + Personal Memory
// -----------------------------------------------------------------------------
app.post('/api/chat/stream', requireAuth, rateLimit, async (req, res) => {
  if (!ensureAiConfigured(req, res)) return;

  const deviceId = sanitizeDeviceId(req.body?.deviceId);
  const prompt = sanitizeString(req.body?.prompt, 20000);
  const localTime = sanitizeString(req.body?.localTime, 100);
  const mode = sanitizeString(req.body?.mode, 24);
  const imageBase64 = typeof req.body?.imageBase64 === 'string' ? req.body.imageBase64.trim() : '';
  const preferFast = Boolean(req.body?.preferFast);
  const useSearch =
    typeof req.body?.useSearch === 'boolean'
      ? req.body.useSearch
      : ENABLE_GOOGLE_SEARCH_DEFAULT && !imageBase64;
  const rawHistory = Array.isArray(req.body?.history) ? req.body.history.slice(-20) : [];

  if (!prompt) {
    return res.status(400).json({ error: 'Prompt is required.' });
  }

  recordUsage(deviceId, 'chat');

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const sendEvent = (payload) => {
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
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

  const userMemories = await getUserMemoriesForPrompt(deviceId);
  const candidateModels = preferFast && !imageBase64 ? FAST_MODELS : CHAT_MODELS;
  const keyPool = getRequestApiKeys(req);
  const systemInstruction = buildSystemInstructionWithTime(
    RAJ_DEV_SYSTEM_INSTRUCTION,
    localTime,
    mode,
    userMemories
  );
  let fullReply = '';
  let collectedSources = [];
  let lastError = null;

  keyLoop:
  for (let kIdx = 0; kIdx < keyPool.length; kIdx++) {
    const client = getGenAIClient(keyPool[kIdx]);
    for (const model of candidateModels) {
      const searchAttempts = useSearch ? [true, false] : [false];
      for (const withSearch of searchAttempts) {
        try {
          const config = { systemInstruction };
          if (withSearch) {
            config.tools = [{ googleSearch: {} }];
          }
          if (model.includes('gemini-2.5-flash') && !model.includes('pro')) {
            config.thinkingConfig = { thinkingBudget: 0 };
          }
          const stream = await client.models.generateContentStream({
            model,
            contents,
            config,
          });
          for await (const chunk of stream) {
            const delta = chunk?.text;
            if (delta) {
              fullReply += delta;
              sendEvent({ delta });
            }
            const chunkSources = extractGroundingSources(chunk);
            if (chunkSources.length > 0) {
              for (const s of chunkSources) {
                if (!collectedSources.some((x) => x.url === s.url)) {
                  collectedSources.push(s);
                }
              }
            }
          }
          lastError = null;
          break keyLoop;
        } catch (err) {
          console.warn(
            `[chat/stream] Key#${kIdx + 1} Model ${model} (search=${withSearch}) failed: ${err.message}`
          );
          lastError = err;
          if (fullReply) {
            // Partial output already streamed; avoid restarting mid-sentence
            break keyLoop;
          }
          if (isQuotaError(err) && kIdx + 1 < keyPool.length) {
            console.warn(`[chat/stream] Quota exhausted on Key#${kIdx + 1}, switching to backup key...`);
            continue keyLoop;
          }
        }
      }
    }
  }

  if (lastError && !fullReply) {
    sendEvent({ error: lastError.message || 'AI response failed on server.' });
    return res.end();
  }

  const finalReply = fullReply.trim();
  const donePayload = { done: true, fullText: finalReply };
  if (collectedSources.length > 0) {
    donePayload.sources = collectedSources.slice(0, 6);
  }
  sendEvent(donePayload);
  res.end();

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
// Dedicated Live Web Search & Real-Time News Endpoint (Google Search Grounding)
// -----------------------------------------------------------------------------
app.post('/api/search/answer', requireAuth, rateLimit, async (req, res) => {
  if (!ensureAiConfigured(req, res)) return;

  const deviceId = sanitizeDeviceId(req.body?.deviceId);
  const query = sanitizeString(req.body?.query || req.body?.prompt, 4000);
  const localTime = sanitizeString(req.body?.localTime, 100);

  if (!query) {
    return res.status(400).json({ error: 'Search query is required.' });
  }

  recordUsage(deviceId, 'search');

  const userMemories = await getUserMemoriesForPrompt(deviceId);
  const systemInstruction = buildSystemInstructionWithTime(
    RAJ_DEV_SYSTEM_INSTRUCTION,
    localTime,
    '',
    userMemories
  );
  const keyPool = getRequestApiKeys(req);
  let lastError = null;

  for (let kIdx = 0; kIdx < keyPool.length; kIdx++) {
    const client = getGenAIClient(keyPool[kIdx]);
    for (const model of CHAT_MODELS) {
      try {
        const response = await client.models.generateContent({
          model,
          contents: query,
          config: {
            systemInstruction,
            tools: [{ googleSearch: {} }],
          },
        });
        const text = (response?.text || '').trim();
        if (!text) throw new Error('Empty search response.');
        const sources = extractGroundingSources(response).slice(0, 8);
        return res.json({ answer: text, sources, model });
      } catch (err) {
        console.warn(`[search/answer] Key#${kIdx + 1} Model ${model} failed: ${err.message}`);
        lastError = err;
        if (isQuotaError(err) && kIdx + 1 < keyPool.length) break;
      }
    }
  }

  return res.status(502).json({ error: lastError?.message || 'Live search request failed.' });
});

// -----------------------------------------------------------------------------
// Dedicated Study Mentor Endpoint (Humble, Structured Notes / Solutions / Quiz)
// -----------------------------------------------------------------------------
app.post('/api/study/assist', requireAuth, rateLimit, async (req, res) => {
  if (!ensureAiConfigured(req, res)) return;

  const deviceId = sanitizeDeviceId(req.body?.deviceId);
  const question = sanitizeString(req.body?.question || req.body?.prompt, 12000);
  const subject = sanitizeString(req.body?.subject, 60) || 'General Studies';
  const taskType = sanitizeString(req.body?.taskType, 40) || 'explain';
  const localTime = sanitizeString(req.body?.localTime, 100);

  if (!question) {
    return res.status(400).json({ error: 'Study question or topic is required.' });
  }

  recordUsage(deviceId, 'study');

  const systemInstruction = buildSystemInstructionWithTime(
    buildStudyHelperInstruction(subject, taskType),
    localTime
  );
  const keyPool = getRequestApiKeys(req);
  let lastError = null;

  for (let kIdx = 0; kIdx < keyPool.length; kIdx++) {
    const client = getGenAIClient(keyPool[kIdx]);
    for (const model of CHAT_MODELS) {
      try {
        const response = await client.models.generateContent({
          model,
          contents: `SUBJECT: ${subject}\nTASK: ${taskType}\nREQUEST:\n${question}`,
          config: { systemInstruction },
        });
        const text = (response?.text || '').trim();
        if (!text) throw new Error('Empty study response.');
        return res.json({ result: text, subject, taskType, model });
      } catch (err) {
        console.warn(`[study/assist] Key#${kIdx + 1} Model ${model} failed: ${err.message}`);
        lastError = err;
        if (isQuotaError(err) && kIdx + 1 < keyPool.length) break;
      }
    }
  }

  return res.status(502).json({ error: lastError?.message || 'Study assistant request failed.' });
});

// -----------------------------------------------------------------------------
// Streaming Real-Time Translation (SSE)
// -----------------------------------------------------------------------------
app.post('/api/translate/stream', requireAuth, rateLimit, async (req, res) => {
  if (!ensureAiConfigured(req, res)) return;

  const deviceId = sanitizeDeviceId(req.body?.deviceId);
  const text = sanitizeString(req.body?.text, 4000);
  const sourceLang = sanitizeString(req.body?.sourceLang, 40) || 'Auto Detect';
  const targetLang = sanitizeString(req.body?.targetLang, 40) || 'Hindi';
  const isLiveVoice = Boolean(req.body?.isLiveVoice);

  if (!text) {
    return res.status(400).json({ error: 'Text to translate is required.' });
  }

  recordUsage(deviceId, 'translate');

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const sendEvent = (payload) => {
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
  };

  const keyPool = getRequestApiKeys(req);
  let fullTranslation = '';
  let lastError = null;

  keyLoop:
  for (let kIdx = 0; kIdx < keyPool.length; kIdx++) {
    const client = getGenAIClient(keyPool[kIdx]);
    for (const model of FAST_MODELS) {
      try {
        const config = {
          systemInstruction: buildTranslatorInstruction(sourceLang, targetLang),
        };
        if (model.includes('gemini-2.5-flash') && !model.includes('pro')) {
          config.thinkingConfig = { thinkingBudget: 0 };
        }
        const stream = await client.models.generateContentStream({
          model,
          contents: `Translate the following text into ${targetLang}:\n${text}`,
          config,
        });
        for await (const chunk of stream) {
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
    return res.end();
  }

  const finalTranslation = fullTranslation.trim();
  sendEvent({ done: true, fullText: finalTranslation });
  res.end();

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
app.post('/api/tts', requireAuth, rateLimit, async (req, res) => {
  if (!ensureAiConfigured(req, res)) return;

  const deviceId = sanitizeDeviceId(req.body?.deviceId);
  const text = sanitizeString(req.body?.text, 3000);
  const voiceName = sanitizeVoice(req.body?.voice);

  if (!text) {
    return res.status(400).json({ error: 'Text is required for speech synthesis.' });
  }

  recordUsage(deviceId, 'tts');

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
app.post('/api/code/assist', requireAuth, rateLimit, async (req, res) => {
  if (!ensureAiConfigured(req, res)) return;

  const deviceId = sanitizeDeviceId(req.body?.deviceId);
  const instruction = sanitizeString(req.body?.instruction, 4000);
  const language = sanitizeString(req.body?.language, 40) || 'Auto';
  const codeContext = typeof req.body?.codeContext === 'string'
    ? req.body.codeContext.slice(0, 250000)
    : '';

  if (!instruction) {
    return res.status(400).json({ error: 'Coding instruction is required.' });
  }

  recordUsage(deviceId, 'code');

  const systemInstruction = `You are Raj Dev Code Studio AI — an expert software engineer created by Raj Dev.
- Write clean, complete, production-ready code without placeholders or truncation.
- Mirror the user's language (English/Hinglish) for explanations.
- Be humble, clear, and strictly accurate when helping with coding or learning.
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
        const response = await client.models.generateContent({
          model,
          contents: fullPrompt,
          config: { systemInstruction },
        });
        const text = (response?.text || '').trim();
        if (!text) throw new Error('Empty code response.');
        return res.json({ result: text, model });
      } catch (err) {
        console.warn(`[code/assist] Key#${kIdx + 1} Model ${model} failed: ${err.message}`);
        lastError = err;
        if (isQuotaError(err) && kIdx + 1 < keyPool.length) break;
      }
    }
  }

  res.status(502).json({ error: lastError?.message || 'Coding assistant request failed.' });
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

wss.on('connection', async (clientWs, request, url) => {
  const wsKeyPool = getRequestApiKeys(request);
  if (wsKeyPool.length === 0) {
    clientWs.send(JSON.stringify({ type: 'error', message: 'API key not configured on server. Add GEMINI_API_KEY in server environment or backup key in app Settings.' }));
    clientWs.close(1011, 'Server missing GEMINI_API_KEY');
    return;
  }

  const mode = url.searchParams.get('mode') === 'translator' ? 'translator' : 'assistant';
  const chatStyleMode = sanitizeString(url.searchParams.get('chatMode') || '', 24);
  const useSearch = url.searchParams.get('useSearch') === 'true';
  const voice = sanitizeVoice(url.searchParams.get('voice'));
  const sourceLang = sanitizeString(url.searchParams.get('sourceLang') || 'Auto Detect', 40);
  const targetLang = sanitizeString(url.searchParams.get('targetLang') || 'Hindi', 40);
  const deviceId = sanitizeDeviceId(url.searchParams.get('deviceId'));
  const localTime = sanitizeString(url.searchParams.get('localTime') || '', 100);

  recordUsage(deviceId, 'live');

  const userMemories = mode === 'assistant' ? await getUserMemoriesForPrompt(deviceId) : [];
  if (clientWs.readyState !== WebSocket.OPEN) return;

  const systemInstructionText =
    mode === 'translator'
      ? buildTranslatorInstruction(sourceLang, targetLang)
      : buildSystemInstructionWithTime(RAJ_DEV_SYSTEM_INSTRUCTION, localTime, chatStyleMode, userMemories);

  let upstreamWs = null;
  let upstreamReady = false;
  let activeModelName = '';
  let keyIndex = 0;
  let modelIndex = 0;
  let closed = false;
  let turnEndedEmitted = false;
  let setupTimer = null;
  let pendingClientMessages = [];
  let turnUserTranscript = '';
  let turnModelTranscript = '';
  let audioChunksIn = 0;

  console.log(`[ws/live] Client connected (mode=${mode}, voice=${voice}, keys=${wsKeyPool.length}, search=${useSearch}).`);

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

  const hasNextUpstreamCandidate = () => {
    return modelIndex < LIVE_MODELS.length || keyIndex + 1 < wsKeyPool.length;
  };

  const connectUpstream = () => {
    if (closed) return;
    clearSetupTimer();
    if (modelIndex >= LIVE_MODELS.length) {
      keyIndex += 1;
      modelIndex = 0;
    }
    if (keyIndex >= wsKeyPool.length) {
      safeSendClient({ type: 'error', message: 'Unable to open Live Voice upstream session.' });
      clientWs.close(1011, 'All live keys and models failed');
      return;
    }

    const currentApiKey = wsKeyPool[keyIndex];
    const modelName = LIVE_MODELS[modelIndex++];
    activeModelName = modelName;
    console.log(`[ws/live] Trying Key#${keyIndex + 1} live model: ${modelName}`);
    const upstreamUrl =
      `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent` +
      `?key=${encodeURIComponent(currentApiKey)}`;

    upstreamWs = new WebSocket(upstreamUrl);
    let setupDone = false;

    setupTimer = setTimeout(() => {
      if (!setupDone && !closed) {
        console.warn(`[ws/live] Setup timeout on Key#${keyIndex + 1} ${modelName}; trying fallback...`);
        try { upstreamWs.terminate(); } catch {}
        connectUpstream();
      }
    }, 8000);

    upstreamWs.on('open', () => {
      const setupConfig = {
        model: modelName.startsWith('models/') ? modelName : `models/${modelName}`,
        generationConfig: {
          responseModalities: ['AUDIO'],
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
      if (useSearch && mode === 'assistant') {
        setupConfig.tools = [{ googleSearch: {} }];
      }
      upstreamWs.send(JSON.stringify({ setup: setupConfig }));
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
        console.log(`[ws/live] Upstream ready on Key#${keyIndex + 1} model: ${modelName}`);
        safeSendClient({ type: 'ready', model: modelName });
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
      const reasonStr = reason?.toString() || '';
      if (!setupDone && hasNextUpstreamCandidate()) {
        console.warn(`[ws/live] Key#${keyIndex + 1} Model ${modelName} closed before setup (${code}: ${reasonStr}); trying fallback...`);
        if (isQuotaError(reasonStr) && keyIndex + 1 < wsKeyPool.length) {
          keyIndex += 1;
          modelIndex = 0;
        }
        connectUpstream();
      } else {
        commitTurnToMongo();
        safeSendClient({ type: 'closed', code, reason: reasonStr });
        if (clientWs.readyState === WebSocket.OPEN) {
          clientWs.close(1000, 'Upstream session ended');
        }
      }
    });

    upstreamWs.on('error', (err) => {
      clearSetupTimer();
      console.warn(`[ws/live] Upstream error on Key#${keyIndex + 1} ${modelName}: ${err.message}`);
      if (!setupDone && hasNextUpstreamCandidate()) {
        if (isQuotaError(err) && keyIndex + 1 < wsKeyPool.length) {
          keyIndex += 1;
          modelIndex = 0;
        }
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
// Graceful Shutdown (Koyeb / Render Zero-Drop Restarts)
// =============================================================================
let shuttingDown = false;
async function gracefulShutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[Server] Received ${signal}, shutting down cleanly...`);
  clearInterval(rateLimitCleanupTimer);
  for (const client of wss.clients) {
    try {
      client.close(1001, 'Server restarting');
    } catch {}
  }
  server.close(async () => {
    if (mongoClient) {
      try {
        await mongoClient.close();
        console.log('[MongoDB] Connection closed cleanly.');
      } catch {}
    }
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 8000).unref?.();
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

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
    console.log(`[Raj Dev Live AI Backend] Running on port ${PORT} (MongoDB: ${dbStatus})`);
    logAvailableModelsOnBoot();
  });
});
