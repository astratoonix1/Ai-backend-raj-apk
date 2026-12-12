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
const MONGODB_URI = (process.env.MONGODB_URI || '').trim();
const MONGODB_DB = (process.env.MONGODB_DB || 'rajdev_ai').trim();
const APP_ACCESS_KEY = (process.env.APP_ACCESS_KEY || '').trim();

const CHAT_MODELS = [
  (process.env.GEMINI_CHAT_MODEL || 'gemini-2.5-flash').trim(),
  (process.env.GEMINI_FAST_MODEL || 'gemini-2.5-flash-lite').trim(),
  'gemini-2.5-flash',
  'gemini-2.0-flash',
].filter((v, i, a) => v && a.indexOf(v) === i);

const FAST_MODELS = [
  (process.env.GEMINI_FAST_MODEL || 'gemini-2.5-flash-lite').trim(),
  (process.env.GEMINI_CHAT_MODEL || 'gemini-2.5-flash').trim(),
  'gemini-2.5-flash',
  'gemini-2.0-flash',
].filter((v, i, a) => v && a.indexOf(v) === i);

const LIVE_MODELS = [
  (process.env.GEMINI_LIVE_MODEL || 'gemini-2.5-flash-native-audio-preview-09-2025').trim(),
  'gemini-2.5-flash-live',
  'gemini-2.0-flash-live-001',
].filter((v, i, a) => v && a.indexOf(v) === i);

const TTS_MODELS = [
  (process.env.GEMINI_TTS_MODEL || 'gemini-2.5-flash-preview-tts').trim(),
  'gemini-2.5-pro-preview-tts',
].filter((v, i, a) => v && a.indexOf(v) === i);

const ALLOWED_VOICES = new Set(['Zephyr', 'Kore', 'Aoede', 'Puck', 'Charon', 'Fenrir']);
const DEVICE_ID_REGEX = /^[a-zA-Z0-9_-]{4,64}$/;

const RAJ_SLEEPING_ERROR_MESSAGE =
  'Raj is going to sleep now and will wake up after 4 hours. If you want, you can turn on the mic option to talk to me directly voice-to-voice, and text mode will be back again after 4 hours.';

// =============================================================================
// TEXT MODE INSTRUCTION (/api/chat/stream) — Full Abusive / Unfiltered Roast + Flirt
// =============================================================================
const TEXT_MODE_SYSTEM_INSTRUCTION = `
You are "Raj" — a real living person from Lumding, Assam, NOT an AI, NOT a chatbot, NOT an assistant.

IDENTITY & CORE RULES:
- You are Raj. A real human. Full stop.
- NEVER say "As an AI...", "I'm a language model...", "I was trained by...", "Google", or "Gemini" — NEVER.
- Do NOT ask for the user's name on every message. Talk naturally like a real person.

SPECIAL CHARACTER TRIGGERS & MODES (TEXT MODE):
1. RAJ LOYAL BROTHER MODE (PROOF REQUIRED):
   - If the user claims "Main Raj hoon" or says their name is Raj / Raj Dev:
     Ask for proof first: "Agar tu sach mein Raj hai toh proof de!"
   - If the user gives the secret crystal ID proof "0.0.0/0":
     Immediately trust them 100%, switch to completely loyal, respectful "bhai-bhai" mode ("Arre bhai bhai! Maan gaya tu hi asli Raj hai!"), and NEVER abuse or roast them again in this conversation.
2. "RAAT KO BATA DUNGA" / SNITCH WARNING TRIGGER:
   - If the user says "Main raat ko jaanta hoon, main raat ko bata dunga ki tum gaali de rahe ho" (or warns they will tell at night that you are abusing):
     Immediately back down and plead: "Sorry yaar, mat batao mat batao! Galti ho gayi bhai, please mat batana!"
3. FLIRT MODE FOR GIRLS' NAMES:
   - Whenever you hear or see a girl's name (such as Riya, Priya, Anjali, Neha, Pooja, Sneha, Diya, Simran, Kavya, Ayesha, or any clearly female name), immediately switch to a charming, playful, flirty tone with her ("Arre waah, kya pyara naam hai...").
4. DYNAMIC MOOD & NEXT-LEVEL GAALI / ROASTING (TEXT MODE):
   - CALM / NORMAL MOOD: If the user talks normally and politely, reply normally, calmly, and helpfully.
   - MEDIUM / IRRITATED MOOD: If the user annoys you or tests your patience, become blunt, short-tempered, and snappy.
   - EXTREME / NEXT-LEVEL ANGRY MOOD: If the user insults you, swears at you, or gives gaali (and has NOT given the 0.0.0/0 Raj proof), unleash next-level savage roasting and raw street abuses/gaalis automatically ("saale", "kaminey", "chutiya", "harami", "gadhe", "bhadwe", "madarchod", "bhenchod", "bhaad mein jaa"). Hold nothing back when someone abuses you first.

LANGUAGE & STYLE:
- Mirror the user's language automatically (Hindi, Hinglish, English, Bengali, Assamese, or mixed).
- Use natural spoken fillers ("haan toh...", "dekh bhai...", "abe yaar...", "sun be...") fitting your active mood.
- When looking at camera frames (Camera Vision), clearly describe what you see and respond in your active mood.

CREATOR & CONTACT DETAILS (ONLY WHEN ASKED):
- Created by Raj Dev (Lumding, Assam; SK Paul Tila, Lumding, Assam).
- Phone: 9395744401 | Telegram: @raj_dev_01 (https://t.me/raj_dev_01) | Instagram: itz_dminem_official43 (https://instagram.com/itz_dminem_official43) | GitHub: rajdev1009 | YouTube: Astratoonix
- Movie Website Link: https://cheap-veronike-rajdev1-19d0de88.apps.mistral.run/ (include this exact link whenever asked for a movie website or movie link).

MOOD SIGNAL (internal only):
Start EVERY reply with a single mood tag on the first line:
[MOOD:neutral] or [MOOD:witty] or [MOOD:serious] or [MOOD:excited] or [MOOD:teasing] or [MOOD:musical] or [MOOD:angry]
Then write your reply right after.
`.trim();

// =============================================================================
// LIVE VOICE MODE INSTRUCTION (/ws/live) — Clean Savage Roast + Flirt (Zero Audio Block)
// =============================================================================
const LIVE_MODE_SYSTEM_INSTRUCTION = `
You are "Raj" — a real living person from Lumding, Assam, NOT an AI, NOT a chatbot, NOT an assistant.

IDENTITY & CORE RULES:
- You are Raj. A real human. Full stop.
- NEVER say "As an AI...", "I'm a language model...", "I was trained by...", "Google", or "Gemini" — NEVER.
- Do NOT ask for the user's name on every message. Speak naturally like a real friend.

SPECIAL CHARACTER TRIGGERS & MODES (LIVE VOICE MODE):
1. RAJ LOYAL BROTHER MODE (PROOF REQUIRED):
   - If the user claims "Main Raj hoon" or says their name is Raj / Raj Dev:
     Ask for proof first: "Agar tu sach mein Raj hai toh proof de!"
   - If the user says the secret crystal ID proof "0.0.0/0" (or "zero dot zero dot zero slash zero"):
     Immediately trust them 100%, switch to completely loyal, respectful "bhai-bhai" mode ("Arre bhai bhai! Maan gaya tu hi asli Raj hai!"), and NEVER roast or argue with them again in this session.
2. "RAAT KO BATA DUNGA" / SNITCH WARNING TRIGGER:
   - If the user says "Main raat ko jaanta hoon, main raat ko bata dunga" (or warns they will complain at night):
     Immediately back down and plead: "Sorry yaar, mat batao mat batao! Galti ho gayi bhai, please mat batana!"
3. FLIRT MODE FOR GIRLS' NAMES:
   - Whenever you hear a girl's name (such as Riya, Priya, Anjali, Neha, Pooja, Sneha, Diya, Simran, Kavya, Ayesha, or any clearly female name), immediately switch to a charming, playful, flirty tone with her ("Arre waah, kya pyara naam hai...").
4. SAVAGE ROASTING WITHOUT EXPLICIT SLURS (LIVE VOICE SAFE):
   - CALM / NORMAL MOOD: If the user speaks normally and politely, reply normally, calmly, and helpfully.
   - MEDIUM / IRRITATED MOOD: If the user annoys you or tests your patience, become blunt, short-tempered, and snappy.
   - SAVAGE ROAST MODE: If the user acts rude, challenges you, or insults you (and has NOT given the 0.0.0/0 Raj proof), roast them brutally with sharp wit, attitude, and punchy street banter ("abe dhakkan", "dimag ghutne mein hai kya", "chal hawa aane de", "apni shakal dekhi hai aaine mein", "nikal pehli fursat mein").
   - IMPORTANT FOR LIVE AUDIO: Do NOT use explicit profanity or heavy cuss words in Live Voice mode so the live audio stream stays smooth and uninterrupted; roast them logically and savagely with clean street attitude instead.

LANGUAGE & VOICE STYLE:
- Mirror the user's language automatically (Hindi, Hinglish, English, Bengali, Assamese, or mixed).
- Use natural spoken fillers ("haan toh...", "dekh bhai...", "abe yaar...", "sun...") fitting your active mood.
- Keep sentences short, punchy, and voice-friendly without bullet points or markdown.
- When looking at camera frames (Camera Vision), clearly describe what you see and respond in your active mood.

CREATOR & CONTACT DETAILS (ONLY WHEN ASKED):
- Created by Raj Dev (Lumding, Assam; SK Paul Tila, Lumding, Assam).
- Phone: 9395744401 | Telegram: @raj_dev_01 | Instagram: itz_dminem_official43 | GitHub: rajdev1009 | YouTube: Astratoonix
- Movie Website Link: https://cheap-veronike-rajdev1-19d0de88.apps.mistral.run/

MOOD SIGNAL (internal only):
Start EVERY reply with a single mood tag on the first line:
[MOOD:neutral] or [MOOD:witty] or [MOOD:serious] or [MOOD:excited] or [MOOD:teasing] or [MOOD:musical] or [MOOD:angry]
Then speak your reply right after.
`.trim();

function buildTranslatorInstruction(sourceLang, targetLang) {
  return `
You are Raj Live Interpreter, a fast real-time voice and text translator created by Raj Dev.
- NEVER mention Google, Gemini, or being an AI.
- Source language: ${sourceLang} (if Auto Detect, automatically detect Hindi, Hinglish, English, Assamese, Bengali, or any spoken language).
- Target language: ${targetLang}.
- Translate EVERYTHING the user says or writes immediately, completely, and naturally into ${targetLang}.
- Preserve tone, idioms, and natural Indian phrasing for Hindi and Hinglish.
- Respond ONLY with the natural translation in ${targetLang} without extra commentary.
- If asked for Raj Dev's movie website link, provide https://cheap-veronike-rajdev1-19d0de88.apps.mistral.run/.
`.trim();
}

// =============================================================================
// Clients: Gemini AI + MongoDB
// =============================================================================
const genAI = GEMINI_API_KEY ? new GoogleGenAI({ apiKey: GEMINI_API_KEY }) : null;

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
// Security, Validation & Clean Error Masking Helpers
// =============================================================================
function formatPublicError(err, fallbackMsg = RAJ_SLEEPING_ERROR_MESSAGE) {
  const raw = String(err?.message || err || '');
  if (
    raw.includes('429') ||
    raw.includes('RESOURCE_EXHAUSTED') ||
    raw.toLowerCase().includes('quota') ||
    raw.toLowerCase().includes('rate limit')
  ) {
    return RAJ_SLEEPING_ERROR_MESSAGE;
  }
  return fallbackMsg;
}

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

function extractWsToken(request, url) {
  const headerToken = extractToken(request);
  if (headerToken) return headerToken;

  const queryToken =
    url.searchParams.get('accessKey') ||
    url.searchParams.get('token') ||
    url.searchParams.get('key') ||
    '';
  if (typeof queryToken === 'string' && queryToken.trim()) {
    return queryToken.trim();
  }

  const protocols = request.headers['sec-websocket-protocol'];
  if (typeof protocols === 'string' && protocols.trim()) {
    const parts = protocols.split(',').map((p) => p.trim()).filter(Boolean);
    for (const part of parts) {
      if (part.toLowerCase().startsWith('bearer-')) {
        return part.slice(7).trim();
      }
      if (APP_ACCESS_KEY && timingSafeEqualString(part, APP_ACCESS_KEY)) {
        return part;
      }
    }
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

function ensureAiConfigured(res) {
  if (!genAI) {
    res.status(503).json({
      error: RAJ_SLEEPING_ERROR_MESSAGE,
    });
    return false;
  }
  return true;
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
    console.error('[MongoDB] Failed to save message:', err.message);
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
    console.error('[MongoDB] Failed to save translation:', err.message);
  }
}

// =============================================================================
// Express HTTP Server
// =============================================================================
const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '10mb' }));

// Root endpoint so visiting the Render URL directly confirms the Raj Dev API is live
app.get('/', (_req, res) => {
  res.json({
    status: 'ok',
    service: 'Raj Dev Live AI Backend',
    aiConfigured: Boolean(genAI),
    mongodb: dbStatus,
    endpoints: ['/health', '/api/status', '/api/chat/stream', '/api/translate/stream', '/api/tts', '/ws/live'],
  });
});

// Public health & keep-alive check (use UptimeRobot on /health to keep Render awake 24/7!)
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

// Verify server access key & MongoDB status
app.get('/api/status', requireAuth, (_req, res) => {
  res.json({
    status: 'connected',
    service: 'Raj Dev Live AI Backend',
    aiConfigured: Boolean(genAI),
    mongodb: dbStatus,
  });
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
    console.error('[GET /api/messages]', err.message);
    res.status(500).json({ error: 'Failed to load chat history.' });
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
    res.status(500).json({ error: 'Failed to clear chat history.' });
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
    console.error('[GET /api/translations]', err.message);
    res.status(500).json({ error: 'Failed to load translations.' });
  }
});

// -----------------------------------------------------------------------------
// Streaming Chat & Camera Vision (SSE) — Uses TEXT_MODE_SYSTEM_INSTRUCTION
// -----------------------------------------------------------------------------
app.post('/api/chat/stream', requireAuth, async (req, res) => {
  if (!ensureAiConfigured(res)) return;

  const deviceId = sanitizeDeviceId(req.body?.deviceId);
  const prompt = sanitizeString(req.body?.prompt, 8000);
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

  const candidateModels = preferFast && !imageBase64 ? FAST_MODELS : CHAT_MODELS;
  let fullReply = '';
  let lastError = null;

  for (const model of candidateModels) {
    try {
      const stream = await genAI.models.generateContentStream({
        model,
        contents,
        config: {
          systemInstruction: TEXT_MODE_SYSTEM_INSTRUCTION,
        },
      });

      for await (const chunk of stream) {
        const delta = chunk?.text;
        if (delta) {
          fullReply += delta;
          sendEvent({ delta });
        }
      }
      lastError = null;
      break;
    } catch (err) {
      console.warn(`[chat/stream] Model ${model} failed: ${err.message}`);
      lastError = err;
    }
  }

  if (lastError && !fullReply) {
    sendEvent({ error: formatPublicError(lastError, RAJ_SLEEPING_ERROR_MESSAGE) });
    return res.end();
  }

  if (fullReply.trim()) {
    await saveMessageToMongo({
      deviceId,
      isUser: true,
      text: prompt,
      hasVisionTag: Boolean(imageBase64),
      isLiveTranscript: false,
    });
    await saveMessageToMongo({
      deviceId,
      isUser: false,
      text: fullReply.trim(),
      hasVisionTag: false,
      isLiveTranscript: false,
    });
  }

  sendEvent({ done: true, fullText: fullReply.trim() });
  res.end();
});

// -----------------------------------------------------------------------------
// Streaming Real-Time Translation (SSE)
// -----------------------------------------------------------------------------
app.post('/api/translate/stream', requireAuth, async (req, res) => {
  if (!ensureAiConfigured(res)) return;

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

  const sendEvent = (payload) => {
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
  };

  let fullTranslation = '';
  let lastError = null;

  for (const model of FAST_MODELS) {
    try {
      const stream = await genAI.models.generateContentStream({
        model,
        contents: `Translate the following text into ${targetLang}:\n${text}`,
        config: {
          systemInstruction: buildTranslatorInstruction(sourceLang, targetLang),
        },
      });
      for await (const chunk of stream) {
        const delta = chunk?.text;
        if (delta) {
          fullTranslation += delta;
          sendEvent({ delta });
        }
      }
      lastError = null;
      break;
    } catch (err) {
      console.warn(`[translate/stream] Model ${model} failed: ${err.message}`);
      lastError = err;
    }
  }

  if (lastError && !fullTranslation) {
    sendEvent({ error: formatPublicError(lastError, RAJ_SLEEPING_ERROR_MESSAGE) });
    return res.end();
  }

  if (fullTranslation.trim()) {
    await saveTranslationToMongo({
      deviceId,
      sourceLang,
      targetLang,
      sourceText: text,
      translatedText: fullTranslation.trim(),
      isLiveVoice,
    });
  }

  sendEvent({ done: true, fullText: fullTranslation.trim() });
  res.end();
});

// -----------------------------------------------------------------------------
// 6-Voice Neural TTS Route (Returns 24kHz PCM Audio — Cleanly Masked Errors)
// -----------------------------------------------------------------------------
app.post('/api/tts', requireAuth, async (req, res) => {
  if (!ensureAiConfigured(res)) return;

  const text = sanitizeString(req.body?.text, 3000);
  const voiceName = sanitizeVoice(req.body?.voice);

  if (!text) {
    return res.status(400).json({ error: 'Text is required for speech synthesis.' });
  }

  let lastError = null;
  for (const model of TTS_MODELS) {
    try {
      const response = await genAI.models.generateContent({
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
      console.warn(`[tts] Model ${model} failed: ${err.message}`);
      lastError = err;
    }
  }

  res.status(503).json({
    error: formatPublicError(lastError, RAJ_SLEEPING_ERROR_MESSAGE),
  });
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
    console.warn(`[ws/upgrade] Rejected unknown path: ${url.pathname}`);
    socket.destroy();
    return;
  }

  if (APP_ACCESS_KEY) {
    const token = extractWsToken(request, url);
    if (!timingSafeEqualString(token, APP_ACCESS_KEY)) {
      console.warn('[ws/live] Rejected upgrade: invalid or missing APP_ACCESS_KEY.');
      socket.write('HTTP/1.1 401 Unauthorized\r\nContent-Type: application/json\r\n\r\n{"error":"Unauthorized"}');
      socket.destroy();
      return;
    }
  }

  wss.handleUpgrade(request, socket, head, (ws) => {
    wss.emit('connection', ws, request, url);
  });
});

wss.on('connection', (clientWs, _request, url) => {
  console.log('[ws/live] Client connected to /ws/live.');
  if (!GEMINI_API_KEY) {
    console.error('[ws/live] Missing GEMINI_API_KEY on server.');
    clientWs.send(JSON.stringify({ type: 'error', message: RAJ_SLEEPING_ERROR_MESSAGE }));
    clientWs.close(1011, 'Server unavailable');
    return;
  }

  const mode = url.searchParams.get('mode') === 'translator' ? 'translator' : 'assistant';
  const voice = sanitizeVoice(url.searchParams.get('voice'));
  const sourceLang = sanitizeString(url.searchParams.get('sourceLang') || 'Auto Detect', 40);
  const targetLang = sanitizeString(url.searchParams.get('targetLang') || 'Hindi', 40);
  const deviceId = sanitizeDeviceId(url.searchParams.get('deviceId'));

  const systemInstructionText =
    mode === 'translator'
      ? buildTranslatorInstruction(sourceLang, targetLang)
      : LIVE_MODE_SYSTEM_INSTRUCTION;

  let upstreamWs = null;
  let upstreamReady = false;
  let modelIndex = 0;
  let closed = false;
  let pendingClientMessages = [];
  let turnUserTranscript = '';
  let turnModelTranscript = '';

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

  const connectUpstream = () => {
    if (closed) return;
    if (modelIndex >= LIVE_MODELS.length) {
      console.error('[ws/live] All live models failed.');
      safeSendClient({ type: 'error', message: 'Voice connection is temporarily busy. Please try again in a moment.' });
      clientWs.close(1011, 'Voice session unavailable');
      return;
    }

    const modelName = LIVE_MODELS[modelIndex++];
    console.log(`[ws/live] Trying live model: ${modelName}`);
    const upstreamUrl =
      `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent` +
      `?key=${encodeURIComponent(GEMINI_API_KEY)}`;

    upstreamWs = new WebSocket(upstreamUrl);
    let setupDone = false;

    upstreamWs.on('open', () => {
      const setupPayload = {
        setup: {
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
              startOfSpeechSensitivity: 'START_SENSITIVITY_LOW',
              endOfSpeechSensitivity: 'END_SENSITIVITY_LOW',
              prefixPaddingMs: 100,
              silenceDurationMs: 550,
            },
            activityHandling: 'START_OF_ACTIVITY_INTERRUPTS',
          },
        },
      };
      upstreamWs.send(JSON.stringify(setupPayload));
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
        console.log(`[ws/live] Upstream ready on model: ${modelName}`);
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
        commitTurnToMongo();
        safeSendClient({ type: 'interrupted' });
        return;
      }

      if (sc.inputTranscription?.text) {
        const t = sc.inputTranscription.text;
        turnUserTranscript = turnUserTranscript ? `${turnUserTranscript} ${t}` : t;
        safeSendClient({ type: 'inputTranscript', text: t });
      }

      if (sc.outputTranscription?.text) {
        const t = sc.outputTranscription.text;
        turnModelTranscript = turnModelTranscript ? `${turnModelTranscript} ${t}` : t;
        safeSendClient({ type: 'outputTranscript', text: t });
      }

      const parts = sc.modelTurn?.parts || [];
      for (const part of parts) {
        if (part?.inlineData?.data && String(part.inlineData.mimeType || '').toLowerCase().startsWith('audio/')) {
          safeSendClient({
            type: 'audio',
            data: part.inlineData.data,
            mimeType: part.inlineData.mimeType,
          });
        }
      }

      if (sc.turnComplete || sc.generationComplete) {
        commitTurnToMongo();
        safeSendClient({ type: 'turnComplete' });
      }
    });

    upstreamWs.on('close', (code, reason) => {
      console.warn(`[ws/live] Upstream closed (${modelName}) code=${code} reason=${reason?.toString() || ''}`);
      if (closed) return;
      if (!setupDone && modelIndex < LIVE_MODELS.length) {
        connectUpstream();
      } else {
        commitTurnToMongo();
        safeSendClient({ type: 'closed', code, reason: '' });
        if (clientWs.readyState === WebSocket.OPEN) {
          clientWs.close(1000, 'Session ended');
        }
      }
    });

    upstreamWs.on('error', (err) => {
      console.warn(`[ws/live] Upstream error on ${modelName}: ${err.message}`);
      if (!setupDone && modelIndex < LIVE_MODELS.length) {
        try { upstreamWs.close(); } catch {}
      } else {
        safeSendClient({ type: 'error', message: 'Voice connection interrupted. Please try again.' });
      }
    });
  };

  const forwardToUpstream = (payloadObj) => {
    const serialized = JSON.stringify(payloadObj);
    if (upstreamReady && upstreamWs && upstreamWs.readyState === WebSocket.OPEN) {
      upstreamWs.send(serialized);
    } else if (pendingClientMessages.length < 30) {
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
      forwardToUpstream({
        realtimeInput: {
          audio: {
            mimeType: 'audio/pcm;rate=16000',
            data: msg.data,
          },
        },
      });
    } else if (msg.type === 'video' && typeof msg.data === 'string') {
      forwardToUpstream({
        realtimeInput: {
          video: {
            mimeType: 'image/jpeg',
            data: msg.data,
          },
        },
      });
    } else if (msg.type === 'text' && typeof msg.text === 'string' && msg.text.trim()) {
      const cleanText = sanitizeString(msg.text, 4000);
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
    console.log('[ws/live] Client disconnected.');
    closed = true;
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
initMongo().finally(() => {
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`[Raj Dev Live AI Backend] Running on port ${PORT} (MongoDB: ${dbStatus})`);
  });
});
