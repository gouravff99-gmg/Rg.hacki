// End-to-end workflow (work.mm.md §12): AI-assisted reporting -> location -> photo analysis -> RAG -> Rule Engine ->
// citizen confirmation -> manager -> field worker (Work ID login) -> before/after evidence -> verification -> citizen ->
// admin analytics + heatmap. Plus the listed failure cases. AI providers are stubbed; storage, rules and auth are real.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'civitrace-workflow-'));
process.env.DATA_DIR = dir;
process.env.JWT_SECRET = 'test-secret';
process.env.FORENSICS = 'off'; // image authenticity has its own test file
process.env.DATASET_DIR = path.join(dir, 'no-dataset');
process.env.RG_FOLDER = path.join(dir, 'no-rg-folder');
process.env.GEMINI_API_KEY = '';
process.env.GEMINI_MODEL = '';
process.env.ANTHROPIC_API_KEY = ''; // never call the real API from tests (an empty value also stops .env from supplying one)

let server, base, m;
before(async () => {
  m = {
    seed: await import('../src/seed.js'), app: await import('../src/app.js'), db: await import('../src/db.js'),
    gemini: await import('../src/services/gemini.js'), claude: await import('../src/services/claude.js'), geo: await import('../src/services/geocode.js'),
  };
  m.seed.seed();
  m.seed.ensureDemoWorkers();
  await new Promise((r) => { server = m.app.createApp().listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(() => server.close());

function client() {
  let cookie = '';
  const call = async (method, url, body) => {
    const isForm = body instanceof FormData;
    const res = await fetch(base + url, { method, headers: { ...(cookie && { cookie }), ...(body && !isForm && { 'content-type': 'application/json' }) }, body: body ? (isForm ? body : JSON.stringify(body)) : undefined });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const type = res.headers.get('content-type') || '';
    return { status: res.status, type, data: type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()) };
  };
  return { get: (u) => call('GET', u), post: (u, b) => call('POST', u, b) };
}
const login = async (creds) => { const c = client(); const r = await c.post('/auth/login', creds); assert.equal(r.status, 200, JSON.stringify(r.data)); c.user = r.data.user; return c; };
let n = 0;
const register = async () => { const c = client(); assert.equal((await c.post('/auth/register', { name: 'Flow Citizen', email: `w${Date.now()}${n++}@x.io`, password: 'abc12345' })).status, 201); return c; };
// Distinct valid-looking JPEG/PNG byte strings (type is detected by magic bytes).
const jpeg = (tag) => Buffer.concat([Buffer.from('ffd8ffe000104a464946', 'hex'), Buffer.from(`photo-${tag}-`.padEnd(40, 'x'))]);
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
const form = (fields, files = [], phases) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) if (v !== undefined && v !== null) f.append(k, String(v));
  for (const [name, buf] of files) f.append('files', new Blob([buf]), name);
  if (files.length) f.append('sources', JSON.stringify(files.map(() => 'camera')));
  if (phases) f.append('phases', JSON.stringify(phases));
  return f;
};

let vision, draftCalls = 0, geminiDown = false;
const geminiStub = { generateContent: async (p) => {
  if (geminiDown) throw Object.assign(new Error('unavailable'), { status: 503 });
  if (p.config.responseJsonSchema.properties.is_road_scene) return { text: JSON.stringify(vision) };
  draftCalls++;
  return { text: JSON.stringify({ title: 'Large pothole near Davanagere bus stand', description: 'A large pothole near the bus stand; vehicles struggle to pass.', category_id: 1, department_id: 1,
    priority: 'medium', damage_category: 'pothole', location_text: 'Bus stand', district_id: null, details: [], missing_information: ['How long the problem has existed'], clarifying_questions: [],
    detected_language: 'en', user_language_summary: null, classification_explanation: 'pothole', confidence: 0.9, rag_sources: [], recommended_action: 'Inspect and patch',
    technical_guidance: 'Insufficient supporting information in the current knowledge base.', guidance_sources: [] }) };
} };
const goodVision = { is_road_scene: true, damage_category: 'pothole', explanation: 'A deep pothole in the lane.', severity: 'high', severity_basis: 'spans most of the lane',
  image_quality: 'good', quality_issues: [], safety_risk: 'high', safety_risk_reason: 'two-wheelers may fall', confidence: 0.86, other_visible_issues: [] };

test('end-to-end: citizen AI report -> manager -> field worker -> verification -> citizen -> admin analytics', async () => {
  process.env.GEMINI_API_KEY = 'test-key';
  m.gemini.setGeminiForTests(geminiStub);
  const citizen = await register();
  const meta = (await citizen.get('/meta')).data;
  assert.ok(meta.road_types.some((r) => r.key === 'municipal_road'));

  // (3) location: reverse geocoding returns structured fields; nothing invented.
  const fakeGeo = async () => ({ ok: true, json: async () => ({ address: { road: 'PB Road', suburb: 'Vidyanagar', city: 'Davangere', county: 'Davangere taluk', state_district: 'Davanagere District', state: 'Karnataka', postcode: '577005' } }) });
  const loc = await m.geo.reverseGeocode(14.4542, 75.9105, fakeGeo);
  assert.deepEqual([loc.locality, loc.town, loc.taluk, loc.district, loc.state, loc.postcode], ['Vidyanagar', 'Davangere', 'Davangere taluk', 'Davanagere', 'Karnataka', '577005']);
  assert.equal(loc.label, 'Vidyanagar, Davanagere, Karnataka');

  // (4) photo analysis: severity, safety risk, confidence, quality; low resolution flagged from the real pixel size.
  vision = goodVision;
  const small = await citizen.post('/complaints/analyze-image', (() => { const f = new FormData(); f.append('image', new Blob([jpeg('small')]), 'a.jpg'); f.append('width', '320'); f.append('height', '240'); return f; })());
  assert.equal(small.status, 200);
  assert.ok(small.data.result.quality_issues.includes('low_resolution'));
  const v = await citizen.post('/complaints/analyze-image', (() => { const f = new FormData(); f.append('image', new Blob([jpeg('road')]), 'a.jpg'); f.append('width', '1280'); f.append('height', '960'); return f; })());
  assert.equal(v.data.result.severity, 'high'); assert.equal(v.data.result.safety_risk, 'high');
  assert.equal(v.data.result.needs_better_photo, false); assert.equal(v.data.engine, 'gemini');

  // (1,2,5,6) AI-assisted draft: fields filled, missing info listed, rules decide the department.
  const dr = await citizen.post('/complaints/draft', { text: 'There is a large pothole near the bus stand in Davangere. Vehicles are struggling to pass.', language: 'en', analysis_id: v.data.analysis_id, photo_attached: true });
  assert.equal(dr.status, 200);
  const { draft: d, analysis: a, draft_id } = dr.data;
  assert.equal(d.jurisdiction_status, 'PENDING_JURISDICTION_REVIEW', 'road owner not given yet: asks instead of guessing');
  assert.equal(d.department_id, null);
  assert.ok(d.missing_information.length > 0, 'missing information is highlighted, not invented');
  assert.equal(a.rules.safety_risk.visible_in_photo, 'high');
  assert.equal(d.priority, 'high');
  assert.equal(a.image_analysis.safety_risk, 'high');
  // Citizen says it is a city road: only the Rule Engine re-runs (no new AI call) and the department appears.
  const calls = draftCalls;
  const rr = await citizen.post(`/complaints/draft/${draft_id}/rules`, { road_type: 'municipal_road', damage_category: 'pothole' });
  assert.equal(rr.status, 200);
  assert.equal(draftCalls, calls, 'no repeated AI call');
  assert.equal(rr.data.draft.department_name, 'Roads & Infrastructure');
  assert.equal(rr.data.draft.jurisdiction_status, 'ASSIGNED_BY_RULE');
  assert.equal((await (await register()).post(`/complaints/draft/${draft_id}/rules`, { road_type: 'state_road' })).status, 404, 'draft belongs to its citizen');

  // (7) confirm and submit with structured location, severity, safety risk and evidence.
  const sub = await citizen.post('/complaints', form({ title: d.title, description: d.description, category_id: d.category_id, address: 'PB Road, Vidyanagar', lat: 14.4542, lng: 75.9105,
    district_id: loc.district_id, locality: loc.locality, town: loc.town, taluk: loc.taluk, state: loc.state, pincode: loc.postcode, landmark: 'Opposite bus stand',
    severity: 'high', safety_risk: 'high — two-wheelers may fall', damage_category: 'pothole', road_type: 'municipal_road', draft_id, ai_assisted: 'true',
    suggested_department_id: rr.data.draft.department_id, input_language: 'en', original_text: 'There is a large pothole near the bus stand in Davangere.' }, [['road.jpg', jpeg('evidence')]]));
  assert.equal(sub.status, 201, JSON.stringify(sub.data));
  const code = sub.data.code;
  const mine = (await citizen.get(`/complaints/${code}`)).data;
  assert.equal(mine.locality, 'Vidyanagar'); assert.equal(mine.pincode, '577005'); assert.equal(mine.severity, 'high'); assert.equal(mine.landmark, 'Opposite bus stand');
  assert.equal(mine.ai_analysis.rules.jurisdiction.department_name, 'Roads & Infrastructure', 'stored analysis reflects the citizen correction');
  assert.equal(mine.ai_analysis.citizen_corrections.length, 1);
  // Image flow: upload -> storage -> DB row -> authorized download with the same bytes and type.
  const ev = mine.attachments.find((x) => x.kind === 'evidence');
  const file = await citizen.get(`/attachments/${ev.id}`);
  assert.equal(file.status, 200); assert.equal(file.type, 'image/jpeg'); assert.ok(file.data.equals(jpeg('evidence')), 'original bytes preserved');
  assert.equal((await (await register()).get(`/attachments/${ev.id}`)).status, 404, 'other citizens cannot fetch the evidence');

  // (8) admin assigns the department; manager assigns a field worker.
  const admin = await login({ email: 'admin@civitrace.demo', password: 'Admin@2026' });
  assert.equal((await admin.post(`/complaints/${code}/assign`, { department_id: rr.data.draft.department_id })).status, 200);
  const manager = await login({ email: 'roads@civitrace.demo', password: 'Staff@2026' });
  const workers = (await manager.get(`/work/workers?department=${rr.data.draft.department_id}`)).data;
  const w1 = workers.find((w) => w.work_id === 'WORK-1001');
  assert.equal((await manager.post(`/complaints/${code}/workers`, { worker_ids: [w1.id], instructions: 'Cut, clean, tack coat and patch with hot mix' })).status, 200);

  // (9) field worker signs in with the Work ID and sees only assigned work, with manager details.
  assert.equal((await client().post('/auth/login', { work_id: 'WORK-1001', password: 'wrong-password' })).status, 401);
  const worker = await login({ work_id: 'work-1001', password: 'Worker@2026' });
  assert.equal(worker.user.staff_role, 'worker');
  const q = (await worker.get('/work/mine')).data;
  const job = q.find((x) => x.code === code);
  assert.equal(job.assigned_by_name, 'Ravi Kumar'); assert.equal(job.instructions, 'Cut, clean, tack coat and patch with hot mix'); assert.ok(job.description);
  const other = await citizen.post('/complaints', form({ title: 'Another pothole elsewhere', description: 'Another pothole on a different street, not assigned to this worker.', category_id: d.category_id, address: 'Other street' }));
  assert.equal((await worker.get(`/complaints/${other.data.code}`)).status, 404, 'worker cannot open complaints not assigned to them');
  assert.equal((await worker.post(`/complaints/${code}/work/accept`, {})).status, 200);
  assert.equal((await worker.post(`/complaints/${code}/work/start`, {})).status, 200);

  // (10) before/after photos; at least one AFTER photo is required; the citizen's photo cannot be reused as AFTER.
  assert.equal((await worker.post(`/complaints/${code}/work/complete`, form({ description: 'Patched the pothole with hot mix and compacted.' }, [['before.jpg', jpeg('before')]], ['before']))).status, 400);
  assert.equal((await worker.post(`/complaints/${code}/work/complete`, form({ description: 'Patched the pothole with hot mix and compacted.' }, [['reuse.jpg', jpeg('evidence')]], ['after']))).status, 400);
  const done = await worker.post(`/complaints/${code}/work/complete`, form({ description: 'Patched the pothole with hot mix and compacted.' }, [['before.jpg', jpeg('before')], ['after.jpg', jpeg('after')]], ['before', 'after']));
  assert.equal(done.status, 200, JSON.stringify(done.data));
  assert.deepEqual(done.data.field.completions[0].photos.map((p) => p.phase), ['before', 'after']);
  assert.equal((await worker.post(`/complaints/${code}/verify`, { decision: 'approve' })).status, 403, 'a worker cannot verify their own work');

  // (11) manager reviews the evidence and approves.
  assert.equal((await manager.post(`/complaints/${code}/verify`, { decision: 'approve', note: 'Checked on site photos' })).status, 200);
  // (12) citizen sees the update and before/after photos, and can say it is still broken.
  const resolved = (await citizen.get(`/complaints/${code}`)).data;
  assert.equal(resolved.status, 'resolved');
  assert.deepEqual(resolved.attachments.filter((x) => x.kind === 'resolution').map((x) => x.phase), ['before', 'after']);
  assert.equal((await citizen.get(`/attachments/${resolved.attachments.find((x) => x.phase === 'after').id}`)).status, 200);
  assert.equal((await citizen.post(`/complaints/${code}/confirm`, { note: 'Patch already broke' })).status, 200);
  assert.equal((await citizen.get(`/complaints/${code}`)).data.status, 'in_progress');

  // (13) admin analytics + heatmap with geographic filters.
  const rank = (await admin.get('/admin/districts/ranking')).data;
  const dav = rank.districts.find((x) => x.district_name === 'Davanagere');
  assert.equal(dav.reopened, 1); assert.equal(dav.pending, 1); assert.ok('avg_resolution_hours' in dav);
  assert.ok(Math.abs(Object.values(dav.contributions).reduce((s, x) => s + x, 0) - dav.score) < 0.2, 'contributions add up to the score');
  assert.equal(rank.external_data.status, 'unavailable');
  const heat = (await admin.get('/map/heat?locality=Vidyanagar&state=Karnataka&severity=high')).data;
  assert.equal(heat.totals.all, 1); assert.equal(heat.localities[0].name, 'Vidyanagar');
  assert.ok(heat.options.localities.includes('Vidyanagar') && heat.options.taluks.includes('Davangere taluk'));
  assert.ok(heat.by_category.length >= 1); assert.equal(heat.source, 'live');
  assert.equal((await admin.get('/map/heat?locality=Nowhere')).data.totals.all, 0);
  const citizenHeat = (await citizen.get('/map/heat?locality=Vidyanagar')).data;
  assert.ok(citizenHeat.cells.every((c) => !c.items), 'citizens see counts, not individual records');

  m.gemini.setGeminiForTests(null);
  process.env.GEMINI_API_KEY = '';
});

test('failure cases: invalid image, low confidence, Gemini down -> Claude vision, both down, missing mapping, failed upload, department dispute', async () => {
  const citizen = await register();
  // Invalid image (not an image by content).
  process.env.GEMINI_API_KEY = 'test-key';
  m.gemini.setGeminiForTests(geminiStub);
  const bad = await citizen.post('/complaints/analyze-image', (() => { const f = new FormData(); f.append('image', new Blob([Buffer.from('%PDF-1.4 not a photo at all')]), 'x.jpg'); return f; })());
  assert.equal(bad.status, 400);
  // Low-confidence analysis -> better photo requested.
  vision = { ...goodVision, confidence: 0.3 };
  const low = await citizen.post('/complaints/analyze-image', (() => { const f = new FormData(); f.append('image', new Blob([jpeg('low')]), 'l.jpg'); return f; })());
  assert.equal(low.data.result.low_confidence, true); assert.equal(low.data.result.needs_better_photo, true);
  // Gemini unavailable -> Claude Haiku analyses the image (image content block sent).
  geminiDown = true;
  let claudeReq = null;
  m.claude.setClaudeForTests({ beta: { messages: { parse: async (p) => { claudeReq = p; return { stop_reason: 'end_turn', parsed_output: { ...goodVision, damage_category: 'alligator_crack', severity: 'moderate' } }; } } } });
  const viaClaude = await citizen.post('/complaints/analyze-image', (() => { const f = new FormData(); f.append('image', new Blob([jpeg('claude')]), 'c.jpg'); return f; })());
  assert.equal(viaClaude.status, 200, JSON.stringify(viaClaude.data));
  assert.equal(viaClaude.data.engine, 'claude'); assert.equal(viaClaude.data.result.damage_category, 'alligator_crack');
  assert.equal(claudeReq.model, 'claude-haiku-5-5');
  assert.equal(claudeReq.messages[0].content[0].type, 'image');
  assert.deepEqual(viaClaude.data.attempts.map((x) => `${x.provider}:${x.ok}`), ['gemini:false', 'claude:true']);
  // Both providers down -> 503, no fabricated result; drafting falls back to rules; registration still works.
  m.claude.setClaudeForTests({ beta: { messages: { parse: async () => { throw Object.assign(new Error('down'), { status: 529 }); } } } });
  const none = await citizen.post('/complaints/analyze-image', (() => { const f = new FormData(); f.append('image', new Blob([jpeg('none')]), 'n.jpg'); return f; })());
  assert.equal(none.status, 503); assert.ok(!none.data.result);
  const local = (await citizen.post('/complaints/draft', { text: 'Big pothole on the main road near the market, two wheelers falling', language: 'en' })).data;
  assert.equal(local.engine, 'local');
  // Missing department mapping: unknown road owner -> no department, manual review.
  assert.equal(local.draft.department_id, null); assert.equal(local.analysis.rules.manual_review, true);
  // Department dispute is recorded (internal note for officials, not shown to the citizen).
  const sub = await citizen.post('/complaints', form({ title: local.draft.title, description: local.draft.description, category_id: local.draft.category_id, address: 'Main road, market',
    draft_id: local.draft_id, department_feedback: 'Suggested "none" looks wrong; citizen suggests Karnataka Public Works Department: it is a state highway', pincode: '57700' }));
  assert.equal(sub.status, 400, 'invalid PIN code rejected'); assert.equal(sub.data.details.field, 'pincode');
  const ok = await citizen.post('/complaints', form({ title: local.draft.title, description: local.draft.description, category_id: local.draft.category_id, address: 'Main road, market',
    draft_id: local.draft_id, department_feedback: 'Suggested "none" looks wrong; citizen suggests Karnataka Public Works Department: it is a state highway' }));
  assert.equal(ok.status, 201);
  const admin = await login({ email: 'admin@civitrace.demo', password: 'Admin@2026' });
  const forAdmin = (await admin.get(`/complaints/${ok.data.code}`)).data;
  assert.match(forAdmin.department_feedback, /state highway/);
  assert.ok(forAdmin.events.some((e) => e.visibility === 'internal' && /looks incorrect/.test(e.message)));
  assert.ok(!(await citizen.get(`/complaints/${ok.data.code}`)).data.events.some((e) => e.visibility === 'internal'));
  // Failed image upload: unsupported content is rejected and nothing is stored.
  const before = fs.readdirSync(path.join(dir, 'uploads')).length;
  const up = await citizen.post('/complaints', form({ title: 'Upload failure check', description: 'This upload contains a file that is not an image or PDF.', category_id: 1, address: 'Test road' }, [['evil.jpg', Buffer.from('MZ this is an executable, not a photo')]]));
  assert.equal(up.status, 400); assert.match(up.data.error, /not an allowed file type/);
  assert.equal(fs.readdirSync(path.join(dir, 'uploads')).length, before, 'no file written on failure');
  // Location permission denied / no GPS: complaints without coordinates are still accepted.
  const noGps = await citizen.post('/complaints', form({ title: 'No GPS complaint here', description: 'Submitted without coordinates because location was denied.', category_id: 1, address: 'Typed address only' }));
  assert.equal(noGps.status, 201);
  m.claude.setClaudeForTests(null);
  m.gemini.setGeminiForTests(null);
  geminiDown = false;
  process.env.GEMINI_API_KEY = '';
});

test('field worker login: Work ID only for active workers, failed-attempt lockout', async () => {
  // Citizens/admins cannot use the Work ID path.
  assert.equal((await client().post('/auth/login', { work_id: 'ADMIN', password: 'Admin@2026' })).status, 401);
  // Deactivated worker is refused even with the right password.
  m.db.db.prepare("UPDATE users SET active = 0 WHERE work_id = 'WORK-1004'").run();
  assert.equal((await client().post('/auth/login', { work_id: 'WORK-1004', password: 'Worker@2026' })).status, 403);
  // 10 failures lock the identifier for a while; the right password is then refused too.
  const c = client();
  for (let i = 0; i < 10; i++) assert.equal((await c.post('/auth/login', { work_id: 'WORK-1003', password: `nope${i}` })).status, 401);
  assert.equal((await c.post('/auth/login', { work_id: 'WORK-1003', password: 'Worker@2026' })).status, 429);
});
