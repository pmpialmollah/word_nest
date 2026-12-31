import { createServer } from 'node:http';
import { EdgeTTS } from 'node-edge-tts';

const HOST = process.env.TTS_HOST || '127.0.0.1';
const PORT = Number(process.env.TTS_PORT || 8000);
const MAX_BODY_BYTES = 4096;
const MAX_TEXT_LENGTH = 300;
const MAX_PENDING_SYNTHESIS = 6;
const AUDIO_CACHE_LIMIT = 64;
const MIN_UPSTREAM_INTERVAL_MS = 1000;
const UPSTREAM_COOLDOWN_MS = 60_000;
const ENGLISH_RATE = '-10%';
const KOREAN_RATE = '-10%';
const LANGUAGES = {
  en: {
    locale: 'en-US',
    voices: { female: 'en-US-AriaNeural', male: 'en-US-GuyNeural' }
  },
  ko: {
    locale: 'ko-KR',
    voices: { female: 'ko-KR-SunHiNeural', male: 'ko-KR-InJoonNeural' }
  }
};
const audioCache = new Map();
const inFlightSynthesis = new Map();
let synthesisQueue = Promise.resolve();
let pendingSynthesis = 0;
let nextSynthesisAt = 0;
let upstreamRateLimitedUntil = 0;

function sendJson(response, status, message, headers = {}){
  const body = Buffer.from(JSON.stringify({ error:message }));
  response.writeHead(status, {
    'Content-Type':'application/json',
    'Content-Length':body.length,
    'Cache-Control':'no-store',
    'X-Content-Type-Options':'nosniff',
    ...headers
  });
  response.end(body);
}

async function readJson(request){
  const chunks = [];
  let size = 0;
  for await (const chunk of request){
    size += chunk.length;
    if(size > MAX_BODY_BYTES){
      const error = new Error('Request body is too large');
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  try{
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }catch{
    const error = new Error('Invalid JSON');
    error.status = 400;
    throw error;
  }
}

function rateLimitError(retryAfter, message = 'Speech service is rate-limited'){
  const error = new Error(message);
  error.status = 429;
  error.retryAfter = retryAfter;
  return error;
}

function errorText(error){
  if(typeof error === 'string') return error;
  return error?.message?.trim() || String(error);
}

function isRateLimitError(error){
  return error?.status === 429 || /\b429\b|too many requests/i.test(errorText(error));
}

function enqueueSynthesis(synthesize){
  const task = synthesisQueue.then(async () => {
    const remainingCooldown = upstreamRateLimitedUntil - Date.now();
    if(remainingCooldown > 0){
      throw rateLimitError(Math.ceil(remainingCooldown / 1000));
    }

    const delay = nextSynthesisAt - Date.now();
    if(delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
    try{
      return await synthesize();
    }catch(error){
      if(isRateLimitError(error)){
        upstreamRateLimitedUntil = Date.now() + UPSTREAM_COOLDOWN_MS;
        throw rateLimitError(UPSTREAM_COOLDOWN_MS / 1000);
      }
      throw error;
    }finally{
      nextSynthesisAt = Date.now() + MIN_UPSTREAM_INTERVAL_MS;
    }
  });
  synthesisQueue = task.catch(() => {});
  return task;
}

function getCachedAudio(key){
  const audio = audioCache.get(key);
  if(!audio) return null;
  audioCache.delete(key);
  audioCache.set(key, audio);
  return audio;
}

async function getAudio(text, language, gender, pitch){
  const voice = language.voices[gender];
  const rate = language.locale === 'ko-KR' ? KOREAN_RATE : ENGLISH_RATE;
  const key = JSON.stringify([text, voice, pitch, rate]);
  const cachedAudio = getCachedAudio(key);
  if(cachedAudio) return cachedAudio;
  if(inFlightSynthesis.has(key)) return inFlightSynthesis.get(key);
  if(pendingSynthesis >= MAX_PENDING_SYNTHESIS){
    throw rateLimitError(3, 'Speech queue is full');
  }

  pendingSynthesis += 1;
  const synthesis = enqueueSynthesis(async () => {
    const tts = new EdgeTTS({
      voice,
      lang: language.locale,
      outputFormat: 'audio-24khz-96kbitrate-mono-mp3',
      pitch: `${pitch >= 0 ? '+' : ''}${pitch}%`,
      rate,
      timeout: 20000
    });
    const chunks = [];
    for await (const chunk of tts.streamAudio(text)){
      if(Buffer.isBuffer(chunk)) chunks.push(chunk);
    }
    const audio = Buffer.concat(chunks);
    if(!audio.length) throw new Error('Speech service returned no audio');
    return audio;
  });
  inFlightSynthesis.set(key, synthesis);
  try{
    const audio = await synthesis;
    audioCache.set(key, audio);
    if(audioCache.size > AUDIO_CACHE_LIMIT){
      audioCache.delete(audioCache.keys().next().value);
    }
    return audio;
  }finally{
    pendingSynthesis -= 1;
    inFlightSynthesis.delete(key);
  }
}

async function handleTts(request, response){
  const url = new URL(request.url || '/', 'http://localhost');
  if(request.method !== 'POST' || url.pathname !== '/api/tts'){
    sendJson(response, 404, 'Not found');
    return;
  }

  try{
    const payload = await readJson(request);
    if(!payload || typeof payload !== 'object' || Array.isArray(payload)){
      sendJson(response, 400, 'Expected a JSON object');
      return;
    }

    const text = payload.text;
    const language = LANGUAGES[payload.language];
    const gender = payload.gender || 'female';
    const pitch = payload.pitch === undefined ? 0 : payload.pitch;
    if(typeof text !== 'string' || !text.trim()){
      sendJson(response, 400, 'Text is required');
      return;
    }
    if(text.length > MAX_TEXT_LENGTH){
      sendJson(response, 413, 'Text is too long');
      return;
    }
    if(!language){
      sendJson(response, 400, 'Unsupported language');
      return;
    }
    if(!Object.hasOwn(language.voices, gender)){
      sendJson(response, 400, 'Unsupported voice');
      return;
    }
    if(!Number.isInteger(pitch) || pitch < -20 || pitch > 20){
      sendJson(response, 400, 'Pitch must be an integer from -20 to 20');
      return;
    }

    const audio = await getAudio(text.trim(), language, gender, pitch);
    response.writeHead(200, {
      'Content-Type':'audio/mpeg',
      'Content-Length':audio.length,
      'Cache-Control':'no-store',
      'X-Content-Type-Options':'nosniff'
    });
    response.end(audio);
  }catch(error){
    if(response.headersSent){
      response.destroy(error);
      return;
    }
    if(error.status){
      const headers = error.status === 429
        ? { 'Retry-After':String(error.retryAfter || 60) }
        : {};
      sendJson(response, error.status, error.message, headers);
      return;
    }
    console.error('edge-tts synthesis failed:', errorText(error));
    sendJson(response, 502, 'Speech service is unavailable');
  }
}

const server = createServer((request, response) => {
  void handleTts(request, response);
});

server.listen(PORT, HOST, () => {
  console.info(`edge-tts server listening on http://${HOST}:${PORT}`);
});