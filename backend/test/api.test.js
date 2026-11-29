import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'civitrace-test-'));
process.env.DATA_DIR = dir;
process.env.JWT_SECRET = 'test-secret';
process.env.FORENSICS = 'off'; // image authenticity has its own test file
process.env.ANTHROPIC_API_KEY = ''; // never call the real API from tests (an empty value also stops .env from supplying one)
process.env.GEMINI_API_KEY = '';
process.env.GEMINI_MODEL = '';
// Small road-damage dataset fixture (same layout as the prepared RDD2022 folder).
const dsDir = path.join(dir, 'dataset');
process.env.DATASET_DIR = dsDir;
{
  const { DatabaseSync } = await import('node:sqlite');
  fs.mkdirSync(path.join(dsDir, 'rag', 'road_damage_index'), { recursive: true });
  fs.mkdirSync(path.join(dsDir, 'processed', 'pothole'), { recursive: true });
  fs.mkdirSync(path.join(dsDir, 'metadata'), { recursive: true });
  fs.writeFileSync(path.join(dsDir, 'processed', 'pothole', 'India_000005.jpg'), Buffer.from('ffd8ffe0', 'hex'));
  fs.writeFileSync(path.join(dsDir, 'metadata', 'dataset_manifest.json'), JSON.stringify({ name: 'fixture', totals: { images: 2, annotated_images: 1 }, object_counts_by_category: { pothole: 1 } }));
  fs.writeFileSync(path.join(dir, 'secret.txt'), 'outside the dataset');
  const ix = new DatabaseSync(path.join(dsDir, 'rag', 'road_damage_index', 'index.sqlite'));
  ix.exec(`CREATE TABLE docs (id TEXT PRIMARY KEY, kind TEXT, category TEXT, title TEXT, text TEXT, image_path TEXT, sample_copy TEXT, bbox_count INTEGER);
    CREATE VIRTUAL TABLE docs_fts USING fts5(title, text, category, content='docs', content_rowid='rowid');
    INSERT INTO docs VALUES ('damage_pothole','damage_category','pothole','Pothole','Pothole: a bowl-shaped hole in the road surface.',NULL,NULL,0);
    INSERT INTO docs VALUES ('rdd_in_train_India_000005','dataset_example','pothole','RDD2022 India train image India_000005.jpg','Annotated road damage: 1 pothole (RDD2022 labels D40).','raw/x.jpg','processed/pothole/India_000005.jpg',1);
    INSERT INTO docs VALUES ('rdd_evil','dataset_example','pothole','evil','Annotated road damage: 1 pothole.','../secret.txt',NULL,1);
    INSERT INTO docs_fts (rowid, title, text, category) SELECT rowid, title, text, category FROM docs;`);
  ix.close();
}

let server, base, mods;
before(async () => {
  mods = {
    seed: await import('../src/seed.js'),
    app: await import('../src/app.js'),
    db: await import('../src/db.js'),
    svc: await import('../src/services/complaints.js'),
    ai: await import('../src/services/ai.js'),
    ranking: await import('../src/services/ranking.js'),
    drafter: await import('../src/services/drafter.js'),
    dups: await import('../src/services/duplicates.js'),
  };
  mods.seed.seed();
  await new Promise((r) => { server = mods.app.createApp().listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(() => server.close());

function client() {
  let cookie = '';
  const call = async (method, url, body) => {
    const isForm = body instanceof FormData;
    const res = await fetch(base + url, {
      method, headers: { ...(cookie && { cookie }), ...(body && !isForm && { 'content-type': 'application/json' }) },
      body: body ? (isForm ? body : JSON.stringify(body)) : undefined,
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const data = res.headers.get('content-type')?.includes('json') ? await res.json() : await res.arrayBuffer();
    return { status: res.status, data };
  };
  return { get: (u) => call('GET', u), post: (u, b) => call('POST', u, b), put: (u, b) => call('PUT', u, b), patch: (u, b) => call('PATCH', u, b), del: (u) => call('DELETE', u) };
}
const login = async (email, password) => { const c = client(); const r = await c.post('/auth/login', { email, password }); assert.equal(r.status, 200, JSON.stringify(r.data)); return c; };
let n = 0;
const register = async () => { const c = client(); const r = await c.post('/auth/register', { name: 'Test Citizen', email: `t${Date.now()}${n++}@x.io`, password: 'abc12345' }); assert.equal(r.status, 201); c.user = r.data.user; return c; };
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
const cat = (meta, name) => meta.categories.find((c) => c.name === name);
async function submit(c, fields, files = []) {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.append(k, String(v));
  for (const [name, buf, source] of files) f.append('files', new Blob([buf]), name);
  if (files.length) f.append('sources', JSON.stringify(files.map((x) => x[2] || 'upload')));
  return c.post('/complaints', f);
}

test('demo cleanup removes only seeded complaints and their dependents', () => {
  const { db } = mods.db;
  const { createComplaint } = mods.svc;
  const citizen = db.prepare("SELECT * FROM users WHERE email = 'citizen@civitrace.demo'").get();
  const catId = db.prepare('SELECT id FROM categories LIMIT 1').get().id;
  const base = { description: 'A demo description that is long enough to pass validation.', category_id: catId, address: 'Somewhere' };
  const file = 'demo-test-file.png';
  fs.writeFileSync(path.join(dir, 'uploads', file), PNG);
  const demo = createComplaint(citizen, { ...base, title: 'Seeded demo complaint', is_demo: true }, [{ stored_name: file, original_name: 'x.png', mime: 'image/png', size: PNG.length }]);
  const real = createComplaint(citizen, { ...base, title: 'Real citizen complaint' });
  db.prepare('UPDATE complaints SET duplicate_of = ? WHERE id = ?').run(demo.id, real.id);
  const before = db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE complaint_id = ?').get(real.id).n;

  const r = mods.seed.removeDemoComplaints();
  assert.equal(r.complaints, 1);
  assert.ok(r.notifications >= 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM complaints WHERE is_demo = 1').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM complaint_events WHERE complaint_id = ?').get(demo.id).n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE complaint_id = ?').get(demo.id).n, 0);
  assert.ok(!fs.existsSync(path.join(dir, 'uploads', file)), 'demo attachment file removed from disk');
  const kept = db.prepare('SELECT * FROM complaints WHERE id = ?').get(real.id);
  assert.ok(kept, 'real complaint kept');
  assert.equal(kept.duplicate_of, null, 'link to removed demo complaint cleared');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE complaint_id = ?').get(real.id).n, before);
  assert.equal(mods.seed.removeDemoComplaints().complaints, 0, 'idempotent');
  db.prepare('DELETE FROM complaints WHERE id = ?').run(real.id); // keep later tests isolated
});

test('full complaint workflow with role enforcement, camera source and before/after evidence', async () => {
  const citizen = await register();
  const meta = (await citizen.get('/meta')).data;
  assert.ok(meta.districts.length >= 30);
  assert.deepEqual(meta.languages.map((l) => l.code), ['en', 'kn', 'hi']);
  assert.equal(meta.ai_engine, 'local');
  const roads = cat(meta, 'Roads and potholes');

  // invalid file type is rejected by content, not extension
  const bad = await submit(citizen, { title: 'Pothole near the bus stop', description: 'A pothole has formed near the bus stop and is dangerous for riders.', category_id: roads.id, address: 'Jayanagar' }, [['evil.png', Buffer.from('<script>alert(1)</script>')]]);
  assert.equal(bad.status, 400);

  const district = meta.districts.find((d) => d.name === 'Davanagere');
  const created = await submit(citizen, {
    title: 'Pothole near SS Layout A block bus stop', description: 'A deep pothole near the SS Layout A block bus stop is causing two-wheelers to swerve.',
    category_id: roads.id, address: 'SS Layout A block, 1st main', lat: 14.4644, lng: 75.9218, district_id: district.id,
    ai_assisted: 'true', original_text: 'deep poth hole at ss layout', input_language: 'en', suggested_department_id: roads.default_department_id, suggested_priority: 'high',
  }, [['live.jpg', PNG, 'camera'], ['file.png', PNG, 'upload']]);
  assert.equal(created.status, 201, JSON.stringify(created.data));
  assert.match(created.data.code, /^CIV-\d{4}-\d{6}$/);
  const code = created.data.code;

  const mine = (await citizen.get(`/complaints/${code}`)).data;
  assert.equal(mine.district_name, 'Davanagere');
  assert.equal(mine.priority, 'high', 'priority comes from the category default, not the citizen');
  assert.equal(mine.suggested_priority, 'high');
  assert.equal(mine.ai_assisted, 1);
  assert.equal(mine.original_text, 'deep poth hole at ss layout');
  assert.deepEqual(mine.attachments.map((a) => a.source), ['camera', 'upload']);

  // a second citizen reporting the same thing gets a duplicate suggestion (never auto-rejected)
  const other = await register();
  const dup = await submit(other, { title: 'Big pothole at SS Layout A block bus stop', description: 'There is a big pothole at the SS Layout A block bus stop, two-wheelers swerve.', category_id: roads.id, address: 'SS Layout', lat: 14.4645, lng: 75.9219 });
  assert.equal(dup.status, 201);
  assert.ok(dup.data.duplicates >= 1);

  assert.equal((await citizen.post(`/complaints/${code}/assign`, { department_id: 1 })).status, 403);
  assert.equal((await citizen.get(`/complaints/${dup.data.code}`)).status, 404, 'citizens cannot open others\' complaints');

  const admin = await login('admin@civitrace.demo', 'Admin@2026');
  const dupDetail = (await admin.get(`/complaints/${dup.data.code}`)).data;
  assert.ok(dupDetail.duplicates.some((d) => d.candidate_code === code));
  assert.equal((await admin.post(`/complaints/${code}/district`, { district_id: meta.districts[0].id })).data.district_id, meta.districts[0].id);
  const rdi = meta.departments.find((d) => d.code === 'RDI');
  const assigned = await admin.post(`/complaints/${code}/assign`, { department_id: rdi.id, note: 'Urgent' });
  assert.equal(assigned.data.status, 'assigned');

  const waste = await login('waste@civitrace.demo', 'Staff@2026');
  assert.equal((await waste.get(`/complaints/${code}`)).status, 404);

  const roadsStaff = await login('roads@civitrace.demo', 'Staff@2026');
  assert.equal((await roadsStaff.post(`/complaints/${code}/status`, { status: 'resolved', message: 'x' })).status, 400, 'cannot skip in_progress');
  assert.equal((await roadsStaff.post(`/complaints/${code}/status`, { status: 'in_progress' })).status, 200);
  const ev = new FormData();
  ev.append('files', new Blob([PNG]), 'after.jpg');
  ev.append('sources', JSON.stringify(['camera']));
  assert.equal((await roadsStaff.post(`/complaints/${code}/evidence`, ev)).status, 200);
  assert.equal((await roadsStaff.post(`/complaints/${code}/status`, { status: 'resolved' })).status, 400, 'summary required');
  const done = await roadsStaff.post(`/complaints/${code}/status`, { status: 'resolved', message: 'Patched and compacted' });
  assert.equal(done.data.status, 'resolved');

  const view = (await citizen.get(`/complaints/${code}`)).data;
  const after = view.attachments.find((a) => a.kind === 'resolution');
  assert.equal(after.uploader_name, 'Department official', 'citizens see the role, not the official\'s name');
  assert.equal(after.source, 'camera');
  assert.ok(!view.events.some((e) => e.visibility === 'internal'));
  assert.deepEqual(view.events.filter((e) => e.type === 'status').map((e) => e.to_status), ['submitted', 'in_progress', 'resolved']);
  const notes = (await citizen.get('/notifications')).data;
  for (const t of ['received', 'assigned to', 'In Progress', 'resolved']) assert.ok(notes.items.some((x) => x.title.includes(t)), `notification for ${t}`);
});

test('still-broken confirmations: unique per citizen, owner rules, notifications, community view', async () => {
  const meta = (await (await register()).get('/meta')).data;
  const owner = await register();
  const r = await submit(owner, { title: 'Overflowing drain near the market', description: 'The drain near the market overflows every evening and smells.', category_id: cat(meta, 'Drainage and sewage').id, address: 'Market road', lat: 12.30, lng: 76.65 });
  const code = r.data.code;
  const neighbour = await register();

  assert.equal((await owner.post(`/complaints/${code}/confirm`, {})).status, 400, 'reporter cannot confirm own open complaint');
  const ok = await neighbour.post(`/complaints/${code}/confirm`, { note: 'Still overflowing today' });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.confirmations, 1);
  assert.equal((await neighbour.post(`/complaints/${code}/confirm`, {})).status, 400, 'no repeat votes');
  const staff = await login('drainage@civitrace.demo', 'Staff@2026');
  assert.equal((await staff.post(`/complaints/${code}/confirm`, {})).status, 403);

  const community = (await neighbour.get('/complaints/community?lat=12.30&lng=76.65&radius_km=1')).data;
  const item = community.find((x) => x.code === code);
  assert.ok(item);
  assert.equal(item.confirmations, 1);
  assert.equal(item.confirmed_by_me, true);
  assert.equal(item.citizen_name, undefined);
  assert.equal(item.description, undefined);
  assert.equal((await neighbour.get('/complaints/community?lat=13.5&lng=77.6&radius_km=1')).data.some((x) => x.code === code), false, 'radius filter');

  assert.ok((await owner.get('/notifications')).data.items.some((x) => x.title.includes('Another citizen confirmed')));
  const admin = await login('admin@civitrace.demo', 'Admin@2026');
  const d = (await admin.get(`/complaints/${code}`)).data;
  assert.equal(d.confirmation_list.length, 1);
  assert.equal(d.confirmation_list[0].note, 'Still overflowing today');
  assert.equal(d.accountability.confirmations, 1);
  assert.equal(d.accountability.reports, 1);
  assert.ok((await admin.get('/stats')).data.topConfirmed.some((x) => x.code === code));
  assert.equal((await admin.get('/complaints?sort=pressure&order=desc&pageSize=1')).data.items[0].code, code);

  assert.equal((await neighbour.del(`/complaints/${code}/confirm`)).data.confirmations, 0, 'withdraw');

  const similar = await neighbour.post('/complaints/similar', { title: 'Drain overflowing near market', description: 'Drain near the market overflowing and smelling', category_id: cat(meta, 'Drainage and sewage').id, lat: 12.3001, lng: 76.6501 });
  assert.equal(similar.status, 200);
  assert.equal(similar.data[0].code, code);
  assert.ok(similar.data[0].reasons.length);
});

test('profile updates are validated, cannot change role, avatar is validated and private', async () => {
  const c = await register();
  assert.equal((await c.patch('/auth/me', { name: 'Asha', phone: 'abc' })).status, 400);
  assert.equal((await c.patch('/auth/me', { name: 'Asha', preferred_language: 'xx' })).status, 400);
  const u = await c.patch('/auth/me', { name: 'Asha K', phone: '+91 98450 12345', locality: 'Vidyanagar, Davanagere', preferred_language: 'kn', role: 'admin', department_id: 1, email: 'hack@x.io' });
  assert.equal(u.status, 200);
  assert.equal(u.data.user.role, 'citizen');
  assert.equal(u.data.user.department_id, null);
  assert.notEqual(u.data.user.email, 'hack@x.io');
  assert.equal(u.data.user.locality, 'Vidyanagar, Davanagere');
  assert.equal(u.data.user.preferred_language, 'kn');
  assert.equal((await c.patch('/auth/me', { name: 'Asha K', currentPassword: 'wrong', newPassword: 'newpass123' })).status, 400);

  const badAvatar = new FormData();
  badAvatar.append('avatar', new Blob(['%PDF-1.4 not an image']), 'me.png');
  assert.equal((await c.post('/auth/me/avatar', badAvatar)).status, 400);
  const good = new FormData();
  good.append('avatar', new Blob([PNG]), 'me.png');
  const up = await c.post('/auth/me/avatar', good);
  assert.equal(up.status, 200);
  const url = up.data.user.avatar_url.replace('/api', '');
  assert.equal((await c.get(url)).status, 200);
  assert.equal((await (await register()).get(url)).status, 404, 'other citizens cannot fetch it');
  assert.equal((await (await login('admin@civitrace.demo', 'Admin@2026')).get(url)).status, 200);
  assert.equal((await c.del('/auth/me/avatar')).data.user.avatar_url, null);
});

test('heatmap bins real coordinates, levels, unlocated count, citizen sees counts only', async () => {
  const c = await register();
  const meta = (await c.get('/meta')).data;
  const waste = cat(meta, 'Waste management').id;
  const pts = [[15.3001, 75.1001], [15.3002, 75.1002], [15.3003, 75.1001], [15.40, 75.20]];
  for (const [lat, lng] of pts) assert.equal((await submit(c, { title: 'Garbage pile not cleared', description: 'Garbage has piled up at this corner for days now.', category_id: waste, address: 'Corner', lat, lng })).status, 201);
  assert.equal((await submit(c, { title: 'Garbage pile without pin', description: 'Garbage pile, I could not drop a pin on the map.', category_id: waste, address: 'Corner' })).status, 201);

  const admin = await login('admin@civitrace.demo', 'Admin@2026');
  const h = (await admin.get(`/map/heat?category=${waste}&cell_m=500`)).data;
  assert.equal(h.unlocated, 1);
  assert.equal(h.located, 4);
  const hot = h.cells.find((x) => x.n === 3);
  assert.equal(hot.level, 'high');
  assert.equal(hot.items.length, 3);
  assert.equal(h.cells.find((x) => x.n === 1).level, 'low');
  assert.equal((await admin.get(`/map/heat?category=${waste}&measure=overdue`)).data.located, 0, 'nothing overdue yet');
  assert.equal((await admin.get(`/map/heat?category=${waste}&from=2000-01-01&to=2000-01-02`)).data.located, 0, 'date filter');
  const cit = (await c.get(`/map/heat?category=${waste}`)).data;
  assert.ok(cit.cells.every((x) => x.items === undefined));
});

test('district ranking uses normalised rates, minimum volume and flags synthetic data', async () => {
  const { rankDistricts, MIN_COMPLAINTS } = mods.ranking;
  const nowIso = '2026-11-28T00:00:00.000Z';
  const mk = (id, name, resolvedCount, openCount) => [
    ...Array.from({ length: resolvedCount }, () => ({ district_id: id, district_name: name, status: 'resolved', created_at: '2026-11-01T00:00:00.000Z', resolved_at: '2026-11-02T00:00:00.000Z', due_at: '2026-11-04T00:00:00.000Z', confirmations: 0 })),
    ...Array.from({ length: openCount }, () => ({ district_id: id, district_name: name, status: 'in_progress', created_at: '2026-11-20T00:00:00.000Z', resolved_at: null, due_at: '2026-12-20T00:00:00.000Z', confirmations: 0 })),
  ];
  // Same rates, 10x volume: must score identically (volume is not a penalty).
  const out = rankDistricts([...mk(1, 'Small', 3, 1), ...mk(2, 'Large', 30, 10), ...mk(3, 'Tiny', 1, 0), ...mk(4, 'Weak', 1, 5)], nowIso);
  const by = Object.fromEntries(out.map((d) => [d.district_name, d]));
  assert.equal(by.Small.score, by.Large.score);
  assert.equal(by.Small.resolution_rate, 0.75);
  assert.equal(by.Small.median_resolution_hours, 24);
  assert.equal(by.Tiny.rank, null, `fewer than ${MIN_COMPLAINTS} complaints is not ranked`);
  assert.ok(by.Weak.rank > by.Small.rank);

  const admin = await login('admin@civitrace.demo', 'Admin@2026');
  const real = (await admin.get('/admin/districts/ranking')).data;
  assert.equal(real.synthetic, false);
  assert.ok(real.methodology.length >= 5);
  const syn = (await admin.get('/admin/districts/ranking?synthetic=1')).data;
  assert.equal(syn.synthetic, true);
  assert.ok(syn.districts.filter((d) => d.rank).length >= 3);
  assert.equal((await (await register()).get('/admin/districts/ranking')).status, 403);
});

test('complaint drafting: local engine and Claude path (stubbed) with validation of model output', async () => {
  const c = await register();
  const meta = (await c.get('/meta')).data;
  const local = await c.post('/complaints/draft', { text: 'ನಮ್ಮ ರಸ್ತೆಯಲ್ಲಿ ದೊಡ್ಡ ಗುಂಡಿ ಇದೆ, ಮೂರು ದಿನಗಳಿಂದ', language: 'kn' });
  assert.equal(local.status, 200);
  assert.equal(local.data.engine, 'local');
  assert.equal(local.data.draft.category_name, 'Roads and potholes');
  assert.equal(local.data.draft.department_id, null, 'road ownership unknown: never assumed');
  assert.equal(local.data.draft.jurisdiction_status, 'PENDING_JURISDICTION_REVIEW');
  assert.equal(local.data.draft.detected_language, 'kn');
  assert.ok(local.data.draft.missing_information.some((m) => m.startsWith('Exact location')));

  const en = (await c.post('/complaints/draft', { text: 'garbage not collected near Davanagere bus stand, children walk past it', language: 'en', address: 'Bus stand' })).data.draft;
  assert.equal(en.category_name, 'Waste management');
  assert.equal(en.district_name, 'Davanagere');
  assert.equal(en.priority, 'high', 'raised only because "children" is explicitly mentioned');
  assert.ok(en.details.some((d) => d.includes('children')));
  assert.ok(en.description.toLowerCase().includes('garbage not collected near davanagere bus stand'), 'keeps the citizen\'s words');
  assert.equal((await c.post('/complaints/draft', { text: 'short' })).status, 400);
  assert.equal((await (await login('admin@civitrace.demo', 'Admin@2026')).post('/complaints/draft', { text: 'garbage not collected for days' })).status, 403);

  let seen;
  mods.ai.setAiClientForTests({ beta: { messages: { parse: async (p) => { seen = p; return { stop_reason: 'end_turn', parsed_output: {
    title: 'Water pipeline leaking', description: 'Leak.', category_id: 99999, priority: 'medium', location_text: null, district_id: 424242,
    details: [], missing_information: [], clarifying_questions: [], detected_language: 'en', user_language_summary: null } }; } } } });
  const ai = (await c.post('/complaints/draft', { text: 'pipe leaking on my street since morning', language: 'en' })).data;
  assert.equal(ai.engine, 'claude');
  assert.equal(ai.draft.category_name, 'Other civic issues', 'unknown model category id falls back to a real category');
  assert.equal(ai.draft.district_id, null, 'unknown district id dropped');
  assert.equal(seen.model, 'claude-haiku-5-5');
  assert.ok(seen.messages[0].content.includes('<citizen_text>'));

  mods.ai.setAiClientForTests({ beta: { messages: { parse: async () => { throw Object.assign(new Error('overloaded'), { status: 529 }); } } } });
  const fb = (await c.post('/complaints/draft', { text: 'pipe leaking on my street since morning', language: 'en' })).data;
  assert.equal(fb.engine, 'local');
  assert.match(fb.notice, /unavailable/);
  mods.ai.setAiClientForTests(null);
  assert.ok(meta.categories.length);
});

test('field work: assign workers, accept, start, complete with photos, verify, rework, visibility', async () => {
  mods.seed.ensureDemoWorkers();
  const citizen = await register();
  const meta = (await citizen.get('/meta')).data;
  const JPG2 = Buffer.concat([Buffer.from('ffd8ffe000104a464946', 'hex'), Buffer.from('completion-photo-1')]);
  const JPG3 = Buffer.concat([Buffer.from('ffd8ffe000104a464946', 'hex'), Buffer.from('completion-photo-2')]);
  const created = await submit(citizen, { title: 'Pothole on 2nd main near the school', description: 'A deep pothole on 2nd main near the school gate, bikes swerve.', category_id: cat(meta, 'Roads and potholes').id, address: '2nd main', lat: 14.47, lng: 75.92 }, [['before.png', PNG]]);
  const code = created.data.code;
  const admin = await login('admin@civitrace.demo', 'Admin@2026');
  const rdi = meta.departments.find((d) => d.code === 'RDI');
  const swm = meta.departments.find((d) => d.code === 'SWM');

  const manager = await login('roads@civitrace.demo', 'Staff@2026');
  assert.equal((await manager.post(`/complaints/${code}/workers`, { worker_ids: [1] })).status, 404, 'not visible before the department assignment');
  await admin.post(`/complaints/${code}/assign`, { department_id: rdi.id });
  const workers = (await manager.get('/work/workers')).data;
  assert.deepEqual(workers.map((w) => w.work_id).sort(), ['WORK-1001', 'WORK-1002', 'WORK-1003', 'WORK-1004']);
  const [w1, w2, w3] = workers.sort((a, b) => a.work_id.localeCompare(b.work_id));

  // invalid / unauthorised assignments
  assert.equal((await manager.post(`/complaints/${code}/workers`, { worker_ids: [] })).status, 400);
  assert.equal((await manager.post(`/complaints/${code}/workers`, { worker_ids: [999999] })).status, 400, 'unknown worker id');
  const managerUser = (await manager.get('/auth/me')).data.user;
  assert.equal((await manager.post(`/complaints/${code}/workers`, { worker_ids: [managerUser.id] })).status, 400, 'a manager is not a field worker');
  await admin.post('/admin/users', { name: 'Waste Worker', email: `ww${Date.now()}@x.io`, role: 'staff', staff_role: 'worker', work_id: `SWM-${String(Date.now()).slice(-4)}`, department_id: swm.id, password: 'abc12345' });
  const wasteWorker = (await admin.get('/admin/users')).data.find((u) => u.name === 'Waste Worker');
  assert.equal((await manager.post(`/complaints/${code}/workers`, { worker_ids: [wasteWorker.id] })).status, 403, 'cross-department assignment blocked');
  const wasteManager = await login('waste@civitrace.demo', 'Staff@2026');
  assert.equal((await wasteManager.post(`/complaints/${code}/workers`, { worker_ids: [w1.id] })).status, 404, 'other department manager cannot see it');
  assert.equal((await citizen.post(`/complaints/${code}/workers`, { worker_ids: [w1.id] })).status, 403);

  const assigned = await manager.post(`/complaints/${code}/workers`, { worker_ids: [w1.id, w2.id], instructions: 'Bring cold-mix; barricade first.' });
  assert.equal(assigned.status, 200, JSON.stringify(assigned.data));
  assert.equal(assigned.data.field.work_status, 'worker_assigned');
  assert.equal((await manager.post(`/complaints/${code}/workers`, { worker_ids: [w1.id] })).status, 400, 'duplicate assignment');

  const worker1 = await login('worker1@civitrace.demo', 'Worker@2026');
  const worker3 = await login('worker3@civitrace.demo', 'Worker@2026');
  const mine = (await worker1.get('/work/mine')).data;
  assert.equal(mine.find((x) => x.code === code).tab, 'new');
  assert.equal((await worker3.get(`/complaints/${code}`)).status, 404, 'unassigned worker cannot see it');
  assert.equal((await worker3.post(`/complaints/${code}/work/accept`, {})).status, 404);
  assert.equal((await worker1.post(`/complaints/${code}/status`, { status: 'in_progress' })).status, 403, 'workers cannot use manager status changes');
  assert.equal((await worker1.post(`/complaints/${code}/workers`, { worker_ids: [w3.id] })).status, 403, 'workers cannot assign');
  const wView = (await worker1.get(`/complaints/${code}`)).data;
  assert.equal(wView.field.my_assignment.instructions, 'Bring cold-mix; barricade first.');

  // completion before start is refused; accept → start
  const early = new FormData(); early.append('description', 'Filled the pothole fully'); early.append('files', new Blob([JPG2]), 'after.jpg');
  assert.equal((await worker1.post(`/complaints/${code}/work/complete`, early)).status, 400);
  assert.equal((await worker1.post(`/complaints/${code}/work/accept`, {})).status, 200);
  assert.equal((await worker1.post(`/complaints/${code}/work/accept`, {})).status, 400);
  const started = await worker1.post(`/complaints/${code}/work/start`, {});
  assert.equal(started.data.status, 'in_progress');
  assert.equal(started.data.field.work_status, 'in_progress');

  // manager cannot resolve directly once field work exists
  assert.equal((await manager.post(`/complaints/${code}/status`, { status: 'resolved', message: 'done' })).status, 400);
  assert.ok(!(await manager.get(`/complaints/${code}`)).data.allowed_transitions.includes('resolved'));

  // evidence rules: photo mandatory, PDF alone rejected, original citizen photo rejected, bad type rejected
  const noPhoto = new FormData(); noPhoto.append('description', 'Filled the pothole fully');
  assert.equal((await worker1.post(`/complaints/${code}/work/complete`, noPhoto)).status, 400);
  const pdfOnly = new FormData(); pdfOnly.append('description', 'Filled the pothole fully'); pdfOnly.append('files', new Blob([Buffer.from('%PDF-1.4 report body ...')]), 'r.pdf');
  assert.equal((await worker1.post(`/complaints/${code}/work/complete`, pdfOnly)).status, 400);
  const reused = new FormData(); reused.append('description', 'Filled the pothole fully'); reused.append('files', new Blob([PNG]), 'same.png');
  const reusedRes = await worker1.post(`/complaints/${code}/work/complete`, reused);
  assert.equal(reusedRes.status, 400);
  assert.match(reusedRes.data.error, /original complaint photo/);
  const badType = new FormData(); badType.append('description', 'Filled the pothole fully'); badType.append('files', new Blob(['not an image']), 'x.jpg');
  assert.equal((await worker1.post(`/complaints/${code}/work/complete`, badType)).status, 400);

  const done = new FormData(); done.append('description', 'Pothole cut, cleaned and filled with hot-mix; compacted.'); done.append('remarks', 'Area barricaded for 2 hours.');
  done.append('files', new Blob([JPG2]), 'after1.jpg'); done.append('files', new Blob([JPG3]), 'after2.jpg'); done.append('sources', JSON.stringify(['camera', 'upload']));
  const submitted = await worker1.post(`/complaints/${code}/work/complete`, done);
  assert.equal(submitted.status, 200, JSON.stringify(submitted.data));
  assert.equal(submitted.data.status, 'in_progress', 'not resolved by the worker');
  assert.equal(submitted.data.field.work_status, 'awaiting_verification');
  assert.equal(submitted.data.field.completions[0].photos.length, 2);
  assert.equal((await worker1.post(`/complaints/${code}/work/complete`, done)).status, 400, 'no duplicate submission while pending');

  // rework keeps the first submission
  assert.equal((await manager.post(`/complaints/${code}/verify`, { decision: 'rework' })).status, 400, 'reason required');
  const rework = await manager.post(`/complaints/${code}/verify`, { decision: 'rework', note: 'Edges not sealed; please seal joints.' });
  assert.equal(rework.data.field.work_status, 'rework_requested');
  assert.equal(rework.data.field.completions[0].verification_status, 'rejected');
  assert.equal((await worker1.get('/work/mine')).data.find((x) => x.code === code).tab, 'rework');
  assert.ok((await worker1.get('/notifications')).data.items.some((n) => n.body.includes('Edges not sealed')));
  const redo = new FormData(); redo.append('description', 'Joints sealed with bitumen emulsion after rework.');
  redo.append('files', new Blob([Buffer.concat([JPG2, Buffer.from('v2')])]), 'after3.jpg');
  assert.equal((await worker1.post(`/complaints/${code}/work/complete`, redo)).status, 200);

  // the citizen sees progress but no internal notes, no worker surnames, no rework reason
  const cv = (await citizen.get(`/complaints/${code}`)).data;
  assert.equal(cv.field.completions.length, 2);
  assert.ok(cv.field.assignments.every((a) => !a.worker_name.includes(' ') && a.instructions === undefined));
  assert.equal(cv.field.completions[0].verification_note, undefined);
  assert.ok(!cv.events.some((e) => e.visibility === 'internal'));
  assert.ok(cv.events.some((e) => e.type === 'field' && e.to_status === 'completed'));

  // remove the second worker (history kept), approve → resolved
  const removed = await manager.post(`/complaints/${code}/workers/${w2.id}/remove`, { reason: 'Not needed' });
  assert.equal(removed.data.field.assignments.find((a) => a.worker_id === w2.id).status, 'removed');
  const approved = await manager.post(`/complaints/${code}/verify`, { decision: 'approve', note: 'Checked photos and site.' });
  assert.equal(approved.data.status, 'resolved');
  assert.equal(approved.data.field.work_status, 'verified');
  assert.equal((await manager.post(`/complaints/${code}/verify`, { decision: 'approve' })).status, 400, 'nothing left to verify');

  // admin sees full history; citizen notified; worker2 (removed) no longer sees it
  const av = (await admin.get(`/complaints/${code}`)).data;
  assert.equal(av.field.assignments.length, 2);
  assert.ok(av.field.assignments[0].assigned_by_name);
  assert.equal(av.field.completions.map((c) => c.verification_status).join(','), 'rejected,approved');
  assert.ok(av.events.some((e) => e.visibility === 'internal' && e.message.includes('Edges not sealed')));
  const worker2 = await login('worker2@civitrace.demo', 'Worker@2026');
  assert.equal((await worker2.get(`/complaints/${code}`)).status, 404);
  const titles = (await citizen.get('/notifications')).data.items.map((n) => n.title).join(' | ');
  for (const t of ['Field worker assigned', 'Work started', 'Repair completed', 'resolved']) assert.ok(titles.includes(t), t);
  const photo = cv.field.completions[1].photos[0].id;
  assert.equal((await citizen.get(`/attachments/${photo}`)).status, 200);
  assert.equal((await worker3.get(`/attachments/${photo}`)).status, 404);
});

test('Gemini vision + RAG drafting (stubbed), dataset references, reverse geocoding', async () => {
  const gemini = await import('../src/services/gemini.js');
  const rag = await import('../src/services/rag.js');
  const geo = await import('../src/services/geocode.js');
  const c = await register();
  const meta = (await c.get('/meta')).data;
  assert.equal(meta.dataset_available, true);
  assert.equal(meta.image_analysis, false);

  // without a key: image analysis says so (503), never fabricates a result
  const img = new FormData(); img.append('image', new Blob([PNG]), 'road.png');
  const off = await c.post('/complaints/analyze-image', img);
  assert.equal(off.status, 503);
  assert.match(off.data.error, /GEMINI_API_KEY/);
  const notImg = new FormData(); notImg.append('image', new Blob(['%PDF-1.4 hello']), 'x.png');
  process.env.GEMINI_API_KEY = 'test-key';
  assert.equal((await c.post('/complaints/analyze-image', notImg)).status, 400, 'non-image rejected by content');

  // vision with a stubbed Gemini: schema-constrained call, category validated, references retrieved, result cached
  let calls = 0, lastParams;
  gemini.setGeminiForTests({ generateContent: async (p) => { calls++; lastParams = p; return { text: JSON.stringify({ is_road_scene: true, damage_category: 'pothole', explanation: 'A deep pothole filled with water.', severity: 'high', severity_basis: 'Hole spans most of the lane', confidence: 0.86, other_visible_issues: [] }) }; } });
  const v = await c.post('/complaints/analyze-image', (() => { const f = new FormData(); f.append('image', new Blob([PNG]), 'road.png'); return f; })());
  assert.equal(v.status, 200, JSON.stringify(v.data));
  assert.equal(v.data.result.damage_category, 'pothole');
  assert.equal(v.data.engine, 'gemini');
  assert.equal(lastParams.config.responseMimeType, 'application/json');
  assert.ok(lastParams.contents[0].parts.some((p) => p.inlineData?.mimeType === 'image/png'));
  assert.ok(v.data.references.some((r) => r.id === 'rdd_in_train_India_000005' && r.is_demo));
  const again = await c.post('/complaints/analyze-image', (() => { const f = new FormData(); f.append('image', new Blob([PNG]), 'road.png'); return f; })());
  assert.equal(again.data.cached, true); assert.equal(calls, 1, 'identical image served from cache');
  assert.equal((await c.get('/dataset/examples/rdd_in_train_India_000005/image')).status, 200);
  assert.equal((await c.get('/dataset/examples/rdd_evil/image')).status, 404, 'paths outside the dataset folder are refused');
  assert.equal((await c.get('/dataset/examples/..%2F..%2Fsecret.txt/image')).status, 404);

  // an unclear / non-road image falls back to "unknown"
  gemini.setGeminiForTests({ generateContent: async () => ({ text: JSON.stringify({ is_road_scene: false, damage_category: 'pothole', explanation: 'A cat.', severity: 'not_assessable', severity_basis: 'no road', confidence: 0.9, other_visible_issues: [] }) }) });
  const cat2 = await c.post('/complaints/analyze-image', (() => { const f = new FormData(); f.append('image', new Blob([Buffer.concat([PNG, Buffer.from('cat')])]), 'cat.png'); return f; })());
  assert.equal(cat2.data.result.damage_category, 'unknown');

  // drafting with Gemini + RAG: invented department id is rejected and mapped to the category's real department
  const roads = cat(meta, 'Roads and potholes');
  let draftPrompt;
  gemini.setGeminiForTests({ generateContent: async (p) => { draftPrompt = p.contents[0].parts[0].text; return { text: JSON.stringify({
    title: 'Deep pothole near bus stop', description: 'A deep pothole near the bus stop.', category_id: roads.id, department_id: 424242, priority: 'high',
    damage_category: 'pothole', location_text: 'Vidyanagar', district_id: null, details: [], missing_information: [], clarifying_questions: [],
    detected_language: 'en', user_language_summary: null, classification_explanation: 'Potholes go to roads [category_1].', confidence: 0.9, rag_sources: [`category_${roads.id}`, 'made_up'] }) }; } });
  const d = (await c.post('/complaints/draft', { text: 'big pothole near the bus stop in vidyanagar', language: 'en', road_type: 'municipal_road', image: { damage_category: 'pothole', explanation: 'deep pothole' } })).data;
  assert.equal(d.engine, 'gemini');
  assert.equal(d.draft.department_name, 'Roads & Infrastructure');
  assert.equal(d.draft.department_from_model, false, 'invented id not trusted');
  assert.equal(d.draft.original_text, 'big pothole near the bus stop in vidyanagar', 'original preserved exactly');
  assert.equal(d.draft.sla_hours, 72, 'SLA comes from the database, not the model');
  assert.deepEqual(d.draft.rag_sources.map((s) => s.id), [`category_${roads.id}`], 'only real retrieved sources are cited');
  assert.ok(draftPrompt.includes('Retrieved civic context') && draftPrompt.includes('Roads & Infrastructure'));
  assert.ok(draftPrompt.includes('Damage type chosen by the citizen: pothole'), 'client-sent labels are not presented as photo analysis');

  // Gemini failure (quota) → falls back to the local drafter with a notice, never a fake success
  gemini.setGeminiForTests({ generateContent: async () => { throw Object.assign(new Error('quota'), { status: 429 }); } });
  const fb = (await c.post('/complaints/draft', { text: 'garbage not collected for a week near the market', language: 'en' })).data;
  assert.equal(fb.engine, 'local');
  assert.match(fb.notice, /quota/i);
  gemini.setGeminiForTests(null);
  process.env.GEMINI_API_KEY = '';

  // RAG retrieval
  const ctx = rag.retrieveCivicContext('water pipeline leaking on the street');
  assert.ok(ctx.some((x) => x.title === 'Water supply' || x.title === 'Water Supply Board'));
  assert.ok(ctx.some((x) => x.id === 'sla_policies'));

  // reverse geocoding (fake geocoder response), district matching with aliases
  assert.equal(geo.matchDistrict('Davangere district')?.name, 'Davanagere');
  assert.equal(geo.matchDistrict('Bangalore Urban', 'Bangalore')?.name, 'Bengaluru Urban');
  assert.equal(geo.matchDistrict('Atlantis'), null);
  const fake = async () => ({ ok: true, json: async () => ({ display_name: 'x', address: { suburb: 'Vidyanagar', county: 'Davangere taluk', state_district: 'Davanagere District', state: 'Karnataka' } }) });
  const r = await geo.reverseGeocode(14.4542, 75.9105, fake);
  assert.equal(r.label, 'Vidyanagar, Davanagere, Karnataka', 'Locality, District, State');
  assert.equal(r.locality, 'Vidyanagar'); assert.equal(r.taluk, 'Davangere taluk'); assert.equal(r.state, 'Karnataka');
  // no district field from the geocoder -> no district (a city name is never promoted to a district)
  const noDist = await geo.reverseGeocode(14.4, 75.9, async () => ({ ok: true, json: async () => ({ address: { city: 'Davangere', state: 'Karnataka' } }) }));
  assert.equal(noDist.district, null); assert.equal(noDist.district_id, null); assert.equal(noDist.town, 'Davangere');
  assert.ok(r.district_id);
  await assert.rejects(() => geo.reverseGeocode(200, 0, fake));
  await assert.rejects(() => geo.reverseGeocode(14.1, 75.1, async () => ({ ok: false })), /manually/);

  // complaint stores damage category + place; heatmap district layer and damage filter
  const sub = await submit(c, { title: 'Pothole near Vidyanagar bus stop', description: 'Deep pothole near the Vidyanagar bus stop, bikes swerving.', category_id: roads.id, address: 'Davanagere, Vidyanagar', place: 'Vidyanagar', district_id: r.district_id, damage_category: 'pothole', lat: 14.4542, lng: 75.9105 });
  assert.equal(sub.status, 201, JSON.stringify(sub.data));
  const admin = await login('admin@civitrace.demo', 'Admin@2026');
  const h = (await admin.get('/map/heat?damage=pothole')).data;
  assert.equal(h.located, 1);
  assert.equal(h.districts[0].name, 'Davanagere');
  assert.equal(h.districts[0].pending, 1);
  assert.equal((await c.post('/complaints', (() => { const f = new FormData(); Object.entries({ title: 'Some issue here please', description: 'Some description long enough to pass.', category_id: roads.id, address: 'x street', damage_category: 'lava' }).forEach(([k, v]) => f.append(k, String(v))); return f; })())).status, 400, 'unknown damage category rejected');
});

test('auth guards and unique sequential codes', async () => {
  const anon = client();
  assert.equal((await anon.get('/complaints')).status, 401);
  assert.equal((await anon.post('/auth/login', { email: 'admin@civitrace.demo', password: 'wrong' })).status, 401);
  const citizen = await login('citizen@civitrace.demo', 'Citizen@2026');
  assert.equal((await citizen.get('/admin/users')).status, 403);
  assert.equal((await citizen.put('/admin/sla/high', { hours: 1 })).status, 403);
  const { nextCode } = mods.svc;
  assert.equal(nextCode(2099), 'CIV-2099-000001');
  assert.equal(nextCode(2099), 'CIV-2099-000002');
});

test('duplicate scoring', () => {
  const r = mods.dups.findDuplicates(
    { title: 'Garbage not collected on 3rd cross', description: 'Garbage bags piled up, not collected for a week', category_id: 2, lat: 12.97, lng: 77.64 },
    [
      { id: 1, title: 'Garbage not picked up for a week', description: 'Bags of garbage piling near transformer, not collected', category_id: 2, lat: 12.9705, lng: 77.6405 },
      { id: 2, title: 'Streetlight broken', description: 'The light at the junction is dark at night', category_id: 4, lat: 12.97, lng: 77.64 },
    ],
  );
  assert.equal(r.length, 1);
  assert.equal(r[0].id, 1);
});
