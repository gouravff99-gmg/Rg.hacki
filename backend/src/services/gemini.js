// Gemini (Google GenAI SDK) for image understanding and complaint drafting. Server-side only; the key never reaches the browser.
import { GoogleGenAI, ApiError } from '@google/genai';
import { recordSuccess, recordFailure } from './providers.js';

let client = null;
let keySeen = null;
const getClient = () => {
  const key = process.env.GEMINI_API_KEY;
  if (!key) return null;
  if (key !== keySeen) {
    // GEMINI_BASE_URL is optional (corporate proxy, or a local mock for integration tests).
    client = new GoogleGenAI({ apiKey: key, ...(process.env.GEMINI_BASE_URL ? { httpOptions: { baseUrl: process.env.GEMINI_BASE_URL } } : {}) });
    keySeen = key; available = null; cooldown.clear();
  }
  return client;
};
export const geminiEnabled = () => !!process.env.GEMINI_API_KEY;
let stub = null;
/** Test hook: a fake with generateContent(params) => { text }. */
export const setGeminiForTests = (s) => { stub = s; };

export class AiUnavailable extends Error {
  constructor(message, kind) { super(message); this.kind = kind; }
}

let available = null; // { names, at } from the Models API, cached 6 hours
const cooldown = new Map(); // model -> until (ms); overloaded/unavailable models are skipped for a while

async function listModels() {
  if (available && Date.now() - available.at < 6 * 3600e3) return available.names;
  const names = [];
  const pager = await getClient().models.list({ config: { pageSize: 200, httpOptions: { timeout: 15000 } } });
  for await (const m of pager) if ((m.supportedActions || []).includes('generateContent')) names.push(m.name.replace(/^models\//, ''));
  available = { names, at: Date.now() };
  return names;
}

const version = (n) => parseFloat((n.match(/gemini-(\d+(?:\.\d+)?)/) || [])[1] || 0);
const NOT_TEXT = /(preview|exp|image|audio|tts|live|thinking|8b|embedding|banana|omni)/;

/**
 * Ordered models to try: GEMINI_MODEL first (if set), then the other available "flash" models newest-first, then
 * "flash-lite" models newest-first (lighter and usually less congested). Discovered via the Models API, never hardcoded.
 * GEMINI_FALLBACK_MODELS (comma-separated) overrides the automatic fallbacks.
 */
export async function candidateModels() {
  if (stub) return [process.env.GEMINI_MODEL || 'gemini-test-model', ...(stub.fallbacks || [])];
  const preferred = process.env.GEMINI_MODEL ? [process.env.GEMINI_MODEL] : [];
  let fallbacks;
  if (process.env.GEMINI_FALLBACK_MODELS) fallbacks = process.env.GEMINI_FALLBACK_MODELS.split(',').map((x) => x.trim()).filter(Boolean);
  else {
    let names = [];
    try { names = await listModels(); } catch (e) { if (!preferred.length) throw classify(e); }
    const text = names.filter((n) => /^gemini-\d+(\.\d+)?-flash/.test(n) && !NOT_TEXT.test(n));
    const byVer = (a, b) => version(b) - version(a) || a.length - b.length;
    const full = text.filter((n) => !/lite/.test(n)).sort(byVer), lite = text.filter((n) => /lite/.test(n)).sort(byVer);
    // One more full model, then the best lite model early (lighter, usually not congested), then the rest.
    fallbacks = [...full.slice(0, 2), ...lite.slice(0, 1), ...full.slice(2), ...lite.slice(1)];
  }
  const all = [...new Set([...preferred, ...fallbacks])];
  if (!all.length) throw new AiUnavailable('No Gemini model that supports generateContent is available for this API key.', 'model');
  const now = Date.now();
  const ready = all.filter((m) => !(cooldown.get(m) > now));
  return ready.length ? ready : all; // if everything is cooling down, try anyway
}

/** First model that would be tried (for status displays). */
export async function selectModel() { return (await candidateModels())[0]; }

function classify(e) {
  const status = e instanceof ApiError ? e.status : e?.status;
  if (status === 429) return new AiUnavailable('Gemini quota or rate limit reached. Try again in a minute; the regular form still works.', 'quota');
  if (status === 401 || status === 403) return new AiUnavailable('The Gemini API key was rejected. Check GEMINI_API_KEY in backend/.env.', 'auth');
  if (status === 404) return new AiUnavailable('The configured Gemini model is not available for this key.', 'model');
  if (status === 400) return new AiUnavailable(`Gemini rejected the request: ${e.message?.slice(0, 200)}`, 'request');
  if (status === 504) return new AiUnavailable('Gemini did not respond in time.', 'timeout');
  if (status >= 500) return new AiUnavailable('Gemini is temporarily unavailable (high demand).', 'server');
  if (e?.name === 'AbortError' || /timed? ?out|deadline/i.test(e?.message || '')) return new AiUnavailable('Gemini did not respond in time.', 'timeout');
  return new AiUnavailable(`Could not reach Gemini (${e?.message?.slice(0, 120) || 'network error'}).`, 'network');
}

/**
 * One JSON-producing call. parts: [{ text } | { inlineData: { mimeType, data } }]. schema: JSON Schema for the reply.
 * Tries the candidate models in order: overloaded (5xx/timeout), unavailable (404) or per-model quota (429) errors move
 * on to the next model and put the failing one on a short cooldown. Auth and bad-request errors stop immediately.
 * A time budget (timeout + 15 s) bounds the whole request, so an outage cannot stall the citizen for long.
 */
export async function generateJson({ parts, schema, timeoutMs = 25000, maxOutputTokens = 1200 }) {
  if (!stub && !getClient()) throw new AiUnavailable('Gemini is not configured (GEMINI_API_KEY missing).', 'config');
  let lastErr;
  const started = Date.now();
  const budgetMs = timeoutMs + 15000; // whole request, across fallbacks
  for (const model of await candidateModels()) {
    const left = budgetMs - (Date.now() - started);
    if (left < 10000) break; // the API rejects deadlines under 10 s
    try {
      const params = {
        model,
        contents: [{ role: 'user', parts }],
        config: { responseMimeType: 'application/json', responseJsonSchema: schema, temperature: 0.1, maxOutputTokens, httpOptions: { timeout: Math.max(10000, Math.min(timeoutMs, 12000, left)) } }, // healthy replies take 1-3 s; don't wait long on a congested model
      };
      const res = stub ? await stub.generateContent(params) : await getClient().models.generateContent(params);
      const text = res.text;
      if (!text) throw new AiUnavailable('Gemini returned an empty response (possibly blocked by safety filters).', 'empty');
      let data;
      try { data = JSON.parse(text); } catch { throw new AiUnavailable('Gemini returned invalid JSON.', 'invalid'); }
      recordSuccess('gemini');
      return { model, data };
    } catch (e) {
      lastErr = e instanceof AiUnavailable ? e : classify(e);
      if (['auth', 'request', 'config', 'empty'].includes(lastErr.kind)) break;
      cooldown.set(model, Date.now() + (lastErr.kind === 'model' ? 3600e3 : 60e3));
      console.warn(`[civitrace] Gemini ${model}: ${lastErr.kind} — trying the next model`);
    }
  }
  recordFailure('gemini', lastErr);
  throw lastErr;
}

// Embeddings for the knowledge base. A separate model from generation (EMBEDDING_MODEL), so switching the LLM provider
// never requires re-embedding. Stored vectors record the model + dimension they were made with.
export const embeddingModel = () => process.env.EMBEDDING_MODEL || 'gemini-embedding-001';
export const embeddingDim = () => Number(process.env.EMBEDDING_DIM || 768);
export const embeddingsEnabled = () => !!(embedStub || process.env.GEMINI_API_KEY);
let embedStub = null;
/** Test hook: async (texts, taskType) => number[][]. */
export const setEmbedForTests = (f) => { embedStub = f; };

/** texts: string[] (<= 100). taskType: RETRIEVAL_DOCUMENT | RETRIEVAL_QUERY. Returns Float32Array[] (L2-normalised). */
export async function embedTexts(texts, taskType) {
  let vectors;
  if (embedStub) vectors = await embedStub(texts, taskType);
  else {
    if (!getClient()) throw new AiUnavailable('Embeddings need GEMINI_API_KEY.', 'config');
    try {
      const r = await getClient().models.embedContent({ model: embeddingModel(), contents: texts, config: { taskType, outputDimensionality: embeddingDim(), httpOptions: { timeout: 30000 } } });
      vectors = r.embeddings.map((e) => e.values);
    } catch (e) {
      if (e instanceof AiUnavailable) throw e;
      const c = classify(e);
      // Keep what the provider said about retrying: delay (retryDelay / Retry-After) and quota scope (per-minute vs per-day).
      const msg = String(e?.message || '');
      const delay = msg.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/) || msg.match(/retry in (\d+(?:\.\d+)?)\s*s/i);
      c.retryAfterMs = delay ? Math.ceil(Number(delay[1]) * 1000) : null;
      c.quotaScope = /PerDay|per day|daily/i.test(msg) ? 'day' : /PerMinute|per minute/i.test(msg) ? 'minute' : null;
      // Say what actually happened (the generic message suggests "try again in a minute", wrong for a daily quota).
      if (c.quotaScope === 'day') c.message = `Daily embedding quota for ${embeddingModel()} is used up${c.retryAfterMs ? `; it resets in about ${Math.max(1, Math.round(c.retryAfterMs / 3600e3))} h` : ''}. Completed work is kept; retry after the reset.`;
      else if (c.quotaScope === 'minute') c.message = `Per-minute embedding limit reached${c.retryAfterMs ? `; retry in ${Math.ceil(c.retryAfterMs / 1000)} s` : ''}.`;
      throw c;
    }
  }
  return vectors.map((v) => {
    const a = Float32Array.from(v);
    const n = Math.hypot(...a) || 1; // normalise so cosine similarity = dot product
    for (let i = 0; i < a.length; i++) a[i] /= n;
    return a;
  });
}

/** Connection test used by `npm run gemini:check` and the admin status endpoint. */
export async function checkGemini() {
  if (!geminiEnabled()) return { ok: false, configured: false, message: 'GEMINI_API_KEY is not set in backend/.env' };
  try {
    const { model, data } = await generateJson({ parts: [{ text: 'Reply with {"ok": true}.' }], schema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] }, timeoutMs: 15000, maxOutputTokens: 50 });
    return { ok: data.ok === true, configured: true, model };
  } catch (e) {
    return { ok: false, configured: true, message: e.message, kind: e.kind };
  }
}
