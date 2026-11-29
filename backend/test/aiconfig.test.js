// API configuration (masked keys, validation, persistence, no empty overwrite, audit without secrets), the live connection
// test's state mapping, and the knowledge base health check. The provider call is replaced only in these tests; the
// production path always contacts the real provider.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'civitrace-aicfg-'));
process.env.DATA_DIR = dir;
process.env.ENV_FILE = path.join(dir, '.env'); // never touch the real backend/.env
fs.writeFileSync(process.env.ENV_FILE, 'PORT=4000\n# keep this comment\nGEMINI_MODEL=gemini-test-flash\n');
process.env.JWT_SECRET = 'test-secret';
process.env.FORENSICS = 'off';
process.env.DATASET_DIR = path.join(dir, 'none');
process.env.GEMINI_API_KEY = '';
process.env.GEMINI_MODEL = 'gemini-test-flash';
process.env.ANTHROPIC_API_KEY = '';

const GKEY = 'AIzaSyTESTkey0123456789abcdefghijklmnop';
let server, base, m;
before(async () => {
  m = { seed: await import('../src/seed.js'), app: await import('../src/app.js'), ai: await import('../src/services/aiConfig.js'), db: await import('../src/db.js') };
  m.seed.seed();
  await new Promise((r) => { server = m.app.createApp().listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(() => { m.ai.setPingForTests(null); server.close(); });

function client() {
  let cookie = '';
  const call = async (method, url, body) => {
    const res = await fetch(base + url, { method, headers: { ...(cookie && { cookie }), ...(body && { 'content-type': 'application/json' }) }, body: body ? JSON.stringify(body) : undefined });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return { status: res.status, data: (res.headers.get('content-type') || '').includes('json') ? await res.json() : await res.text() };
  };
  return { get: (u) => call('GET', u), post: (u, b) => call('POST', u, b), put: (u, b) => call('PUT', u, b) };
}
const admin = async () => { const c = client(); assert.equal((await c.post('/auth/login', { email: 'admin@civitrace.demo', password: 'Admin@2026', as: 'admin' })).status, 200); return c; };

test('configuration: admin only, masked, validated, persisted, never overwritten with an empty key', async () => {
  assert.equal((await client().get('/admin/ai-config')).status, 401);
  const a = await admin();
  let cfg = (await a.get('/admin/ai-config')).data.providers;
  assert.equal(cfg.gemini.key_configured, false); assert.equal(cfg.gemini.model, 'gemini-test-flash');

  assert.equal((await a.put('/admin/ai-config/gemini', { api_key: 'not a key' })).status, 400);
  assert.equal((await a.put('/admin/ai-config/anthropic', { api_key: GKEY })).status, 400, 'a Gemini key is not accepted as an Anthropic key');
  assert.equal((await a.put('/admin/ai-config/gemini', { model: 'bad model!' })).status, 400);
  const r = await a.put('/admin/ai-config/gemini', { api_key: GKEY });
  assert.equal(r.status, 200);
  assert.equal(r.data.key_masked, 'AIza••••••••mnop');
  assert.ok(!JSON.stringify(r.data).includes(GKEY), 'response never contains the key');
  assert.equal(process.env.GEMINI_API_KEY, GKEY, 'applied without a restart');
  const env = fs.readFileSync(process.env.ENV_FILE, 'utf8');
  assert.ok(env.includes(`GEMINI_API_KEY=${GKEY}`) && env.includes('# keep this comment') && env.includes('PORT=4000'), 'saved to .env, other lines kept');

  assert.equal((await a.put('/admin/ai-config/gemini', { api_key: '', model: 'gemini-other-flash' })).status, 200);
  assert.equal(process.env.GEMINI_API_KEY, GKEY, 'empty key keeps the working one');
  cfg = (await a.get('/admin/ai-config')).data.providers;
  assert.equal(cfg.gemini.model, 'gemini-other-flash'); assert.equal(cfg.gemini.key_masked, 'AIza••••••••mnop');
  assert.ok(!JSON.stringify(cfg).includes(GKEY));
  const log = JSON.stringify(m.db.db.prepare("SELECT detail FROM audit_log WHERE action LIKE 'ai_config%'").all());
  assert.ok(log.includes('ai_config') || log.length > 2); assert.ok(!log.includes(GKEY), 'audit trail has no secret');
});

test('Test API Connection: real-provider states mapped correctly, timed, stored, key never echoed', async () => {
  const a = await admin();
  const cases = [
    [null, 'connected'],
    [Object.assign(new Error('{"error":{"code":400,"message":"API key not valid. Please pass a valid API key.","status":"INVALID_ARGUMENT"}}'), { status: 400 }), 'invalid_key'],
    [Object.assign(new Error('401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}'), { status: 401 }), 'invalid_key'],
    [Object.assign(new Error(`{"error":{"code":429,"message":"You exceeded your current quota","details":[{"violations":[{"quotaId":"GenerateRequestsPerDayPerProjectPerModel-FreeTier","quotaValue":"20"}]},{"retryDelay":"13481s"}]}} key=${GKEY}`), { status: 429 }), 'quota_exceeded'],
    [Object.assign(new Error('400 {"error":{"message":"Your credit balance is too low to access the Anthropic API."}}'), { status: 400 }), 'quota_exceeded'],
    [Object.assign(new Error('{"error":{"code":429,"details":[{"violations":[{"quotaId":"GenerateRequestsPerMinutePerProjectPerModel"}]},{"retryDelay":"31s"}]}}'), { status: 429 }), 'rate_limited'],
    [Object.assign(new Error('models/gemini-x is not found for API version v1beta'), { status: 404 }), 'model_unavailable'],
    [Object.assign(new Error('fetch failed'), { cause: { code: 'ENOTFOUND' } }), 'network_error'],
    [Object.assign(new Error('Something odd happened'), { status: 500 }), 'unknown_error'],
  ];
  for (const [err, state] of cases) {
    m.ai.setPingForTests(async (provider, model) => { assert.equal(provider, 'gemini'); assert.equal(model, 'gemini-other-flash'); await new Promise((r) => setTimeout(r, 5)); if (err) throw err; });
    const r = (await a.post('/admin/ai-config/gemini/test')).data;
    assert.equal(r.state, state, `${err?.message?.slice(0, 40)} -> ${state}`);
    assert.ok(r.response_ms >= 0 && r.tested_at && r.explanation && r.model === 'gemini-other-flash');
    assert.ok(!JSON.stringify(r).includes(GKEY), 'key never echoed, even when the provider error contains it');
    if (state === 'quota_exceeded' && /PerDay/.test(err.message)) assert.match(r.message, /20 requests per day.*Resets in about 3\.7 h/);
  }
  // persisted: the last result survives a page refresh
  assert.equal((await a.get('/admin/ai-config')).data.providers.gemini.last_test.state, 'unknown_error');
  // missing configuration
  const t = (await a.post('/admin/ai-config/anthropic/test')).data;
  assert.equal(t.state, 'configuration_missing');
  m.ai.setPingForTests(null);
});

test('knowledge base health: real checks, never healthy when a critical part fails; counts and retry', async () => {
  const a = await admin();
  m.ai.setPingForTests(async () => { throw Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNREFUSED' } }); });
  const h = (await a.post('/admin/kb/health')).data;
  assert.equal(h.checks.database.status, 'connected');
  assert.equal(h.checks.documents.status, 'empty');
  assert.equal(h.checks.retrieval.status, 'failed', 'an empty knowledge base cannot answer the test query');
  assert.equal(h.checks.ai_provider.status, 'failed');
  assert.equal(h.overall, 'failed', 'not healthy with no documents');
  assert.ok(h.checked_at);
  assert.equal((await a.get('/admin/kb/health')).data.checked_at, h.checked_at, 'last result persists');
  const docs = (await a.get('/admin/kb/documents')).data;
  for (const k of ['documents', 'extracted_documents', 'chunks', 'indexed_chunks', 'failed_chunks', 'pending_chunks', 'ocr_required_pages']) assert.ok(k in docs.stats, k);
  assert.ok(docs.generated_at);
  assert.deepEqual((await a.post('/admin/kb/retry-failed')).data, { queued: 0 });
  m.ai.setPingForTests(null);
});
