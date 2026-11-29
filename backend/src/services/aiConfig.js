// AI provider configuration: read (masked), update (validated, persisted to the git-ignored backend/.env, applied
// without a restart) and live connection tests. Keys never leave the server: responses carry only masked values.
import fs from 'node:fs';
import path from 'node:path';
import { GoogleGenAI } from '@google/genai';
import Anthropic from '@anthropic-ai/sdk';
import { db, now } from '../db.js';
import { config } from '../config.js';
import { reloadClaude, claudeModel } from './claude.js';
import { embeddingModel, embeddingDim } from './gemini.js';

export const PROVIDERS = {
  gemini: { name: 'Google Gemini', keyVar: 'GEMINI_API_KEY', modelVar: 'GEMINI_MODEL', keyPattern: /^[A-Za-z0-9_-]{30,100}$/, defaultModel: null },
  anthropic: { name: 'Anthropic Claude', keyVar: 'ANTHROPIC_API_KEY', modelVar: 'CLAUDE_MODEL', keyPattern: /^sk-ant-[A-Za-z0-9_-]{20,200}$/, defaultModel: 'claude-haiku-5-5' },
};
const MODEL_PATTERN = /^[a-z0-9][a-z0-9._-]{2,79}$/i;
const envFile = () => process.env.ENV_FILE || path.join(config.root, '.env');

/** "AIza••••••••1234": enough to recognise which key is in use, never enough to use it. */
export function mask(key) {
  if (!key) return null;
  return `${key.slice(0, key.startsWith('sk-ant-') ? 7 : 4)}••••••••${key.slice(-4)}`;
}

const setting = (k) => { const v = db.prepare('SELECT value, updated_at FROM app_settings WHERE key = ?').get(k); return v ? { ...JSON.parse(v.value), saved_at: v.updated_at } : null; };
const saveSetting = (k, v, userId = null) => db.prepare(`INSERT INTO app_settings (key, value, updated_by, updated_at) VALUES (?, ?, ?, ?)
  ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`).run(k, JSON.stringify(v), userId, now());

export function getConfig() {
  return Object.fromEntries(Object.entries(PROVIDERS).map(([id, p]) => {
    const key = process.env[p.keyVar];
    return [id, {
      provider: id, name: p.name, key_configured: !!key, key_masked: mask(key),
      model: process.env[p.modelVar] || p.defaultModel || null, model_mode: process.env[p.modelVar] ? 'fixed' : id === 'gemini' ? 'automatic (newest available flash model)' : 'default',
      ...(id === 'gemini' ? { embedding_model: `${embeddingModel()} (${embeddingDim()} dims)` } : {}),
      source: 'backend/.env (server only, not in git)', changed: setting(`ai_config_changed_${id}`), last_test: setting(`ai_test_${id}`),
    }];
  }));
}

/** Rewrites only the given KEY=VALUE lines of the .env file (atomic: temp file + rename); other lines are kept. */
function writeEnv(values) {
  const file = envFile();
  const lines = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split(/\r?\n/) : [];
  const done = new Set();
  const out = lines.map((l) => {
    const m = l.match(/^\s*#?\s*([A-Z0-9_]+)\s*=/);
    if (m && m[1] in values && !done.has(m[1])) { done.add(m[1]); return `${m[1]}=${values[m[1]]}`; }
    return l;
  }).filter((l, i, a) => !(i === a.length - 1 && l === ''));
  for (const [k, v] of Object.entries(values)) if (!done.has(k)) out.push(`${k}=${v}`);
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, `${out.join('\n')}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/**
 * Validates and saves a provider's key and/or model. An empty key keeps the current one (a working key is never
 * replaced by an empty value). Returns what changed, with the key masked.
 */
export function saveConfig(providerId, { api_key, model } = {}, userId = null) {
  const p = PROVIDERS[providerId];
  if (!p) return { ok: false, field: 'provider', error: 'Unknown provider' };
  const values = {};
  const key = typeof api_key === 'string' ? api_key.trim() : '';
  if (key) {
    if (/\s/.test(key) || !p.keyPattern.test(key)) return { ok: false, field: 'api_key', error: `This does not look like a ${p.name} API key.` };
    if (key !== process.env[p.keyVar]) values[p.keyVar] = key;
  }
  if (typeof model === 'string' && model.trim() !== (process.env[p.modelVar] || '')) {
    const m = model.trim();
    if (m && !MODEL_PATTERN.test(m)) return { ok: false, field: 'model', error: 'Model names contain only letters, digits, dots, dashes and underscores.' };
    if (m) values[p.modelVar] = m;
  }
  if (!Object.keys(values).length) return { ok: true, changed: [] };
  writeEnv(values);
  Object.assign(process.env, values);
  if (providerId === 'anthropic') reloadClaude();
  const changed = Object.keys(values).map((k) => (k === p.keyVar ? 'api_key' : 'model'));
  saveSetting(`ai_config_changed_${providerId}`, { changed, key_masked: mask(process.env[p.keyVar]), model: process.env[p.modelVar] || null }, userId);
  db.prepare('DELETE FROM app_settings WHERE key = ?').run(`ai_test_${providerId}`); // the previous test no longer describes this configuration
  return { ok: true, changed, key_masked: mask(process.env[p.keyVar]) };
}

const EXPLAIN = {
  connected: 'The provider accepted the key and answered a test request.',
  invalid_key: 'The provider rejected the API key. Check that it was copied completely and has not been revoked.',
  quota_exceeded: 'The key works, but its quota or billing limit is used up. Add credits / raise the quota, or wait for the quota to reset.',
  rate_limited: 'Too many requests in a short time. Retry in a minute.',
  model_unavailable: 'The configured model is not available for this key. Choose another model or clear the field to use the default.',
  network_error: 'The provider could not be reached from the server (network, firewall or DNS). Retry later.',
  configuration_missing: 'No API key is configured for this provider.',
  unknown_error: 'The provider returned an unexpected error.',
};

/** Maps a provider SDK error to one of the connection states; the message has any key value removed. */
export function classifyError(e) {
  const msg = String(e?.message || e || '');
  const status = Number(e?.status ?? e?.code) || null;
  const net = ['ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', 'ECONNRESET', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT'];
  let state = 'unknown_error';
  if (net.includes(e?.code) || net.includes(e?.cause?.code) || /APIConnection(Timeout)?Error/.test(e?.name || '') || /fetch failed|network|timed? ?out|socket hang up|getaddrinfo/i.test(msg)) state = 'network_error';
  else if (/credit balance|billing|PerDay|per day|daily/i.test(msg) || (status === 429 && /quota/i.test(msg) && !/PerMinute|per minute/i.test(msg))) state = 'quota_exceeded';
  else if (status === 429 || /rate.?limit|PerMinute|per minute|RESOURCE_EXHAUSTED/i.test(msg)) state = 'rate_limited';
  else if (status === 401 || /API key not valid|API_KEY_INVALID|invalid x-api-key|authentication_error|invalid api key|unauthori[sz]ed/i.test(msg)) state = 'invalid_key';
  else if (status === 403 && /permission|key|denied/i.test(msg)) state = 'invalid_key';
  else if (status === 404 || /not found|is not supported|does not exist|not_found_error|unknown model/i.test(msg)) state = 'model_unavailable';
  let safe = msg;
  for (const p of Object.values(PROVIDERS)) { const k = process.env[p.keyVar]; if (k) safe = safe.split(k).join(mask(k)); }
  safe = safe.replace(/(AIza|sk-ant-)[A-Za-z0-9_-]{8,}/g, (m) => mask(m));
  // Turn provider JSON into a sentence: which quota, its size, and when it resets.
  const quotaId = (msg.match(/"quotaId"\s*:\s*"([^"]+)"/) || [])[1];
  const quotaValue = (msg.match(/"quotaValue"\s*:\s*"(\d+)"/) || [])[1];
  const delay = Number((msg.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/) || [])[1]) || null;
  const apiMsg = (msg.match(/"message"\s*:\s*"([^"]{3,200})"/) || [])[1];
  let summary = apiMsg || safe;
  if (quotaId) {
    const per = /PerDay/.test(quotaId) ? 'day' : /PerMinute/.test(quotaId) ? 'minute' : null;
    summary = `${/FreeTier/.test(quotaId) ? 'Free-tier' : 'Quota'} limit${quotaValue ? ` of ${quotaValue} requests` : ''}${per ? ` per ${per}` : ''} reached (${quotaId}).`;
  }
  const retry_after_s = delay ? Math.ceil(delay) : null;
  if (retry_after_s) summary += retry_after_s >= 3600 ? ` Resets in about ${Math.round(retry_after_s / 360) / 10} h.` : ` Retry in ${retry_after_s} s.`;
  if (state === 'quota_exceeded' && /PerMinute/.test(quotaId || '')) state = 'rate_limited';
  return { state, status, message: summary.slice(0, 300), retry_after_s };
}

async function ping(providerId, model) {
  if (providerId === 'gemini') {
    const client = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY, ...(process.env.GEMINI_BASE_URL ? { httpOptions: { baseUrl: process.env.GEMINI_BASE_URL } } : {}) });
    // One-token request against the configured model: proves key, model and quota with minimal usage.
    await client.models.generateContent({ model, contents: 'ping', config: { maxOutputTokens: 1, httpOptions: { timeout: 15000 } } });
  } else {
    const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, maxRetries: 0, timeout: 15000 });
    await client.messages.create({ model, max_tokens: 1, messages: [{ role: 'user', content: 'ping' }] });
  }
}
let pingImpl = ping;
/** Test hook: replace the network call (the classification and bookkeeping stay real). */
export const setPingForTests = (f) => { pingImpl = f || ping; };

/** Live connection test: a real request to the provider. Stored (without secrets) so the result survives a refresh. */
export async function testConnection(providerId, userId = null) {
  const p = PROVIDERS[providerId];
  if (!p) return null;
  const tested_at = now();
  let model = process.env[p.modelVar] || p.defaultModel;
  let result;
  if (!process.env[p.keyVar]) result = { state: 'configuration_missing', message: `${p.keyVar} is not set.` };
  else {
    if (!model && providerId === 'gemini') {
      try { model = await (await import('./gemini.js')).selectModel(); } catch (e) { result = classifyError(e); }
    }
    if (!result) {
      const t0 = performance.now();
      try { await pingImpl(providerId, model); result = { state: 'connected', response_ms: Math.round(performance.now() - t0) }; }
      catch (e) { result = { ...classifyError(e), response_ms: Math.round(performance.now() - t0) }; }
    }
  }
  if (providerId === 'anthropic' && result.state === 'connected') reloadClaude(); // clears a billing/auth pause once the key works again
  const out = { provider: providerId, name: p.name, model: model || null, key_masked: mask(process.env[p.keyVar]), tested_at, ...result, explanation: EXPLAIN[result.state] };
  saveSetting(`ai_test_${providerId}`, out, userId);
  return out;
}
