import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'civitrace-test-'));
process.env.DATA_DIR = dir;
process.env.JWT_SECRET = 'test-secret';
delete process.env.ANTHROPIC_API_KEY;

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
  assert.equal(local.data.draft.department_name, 'Roads & Infrastructure');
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
  assert.equal(seen.model, 'claude-opus-5-5');
  assert.ok(seen.messages[0].content.includes('<citizen_text>'));

  mods.ai.setAiClientForTests({ beta: { messages: { parse: async () => { throw Object.assign(new Error('overloaded'), { status: 529 }); } } } });
  const fb = (await c.post('/complaints/draft', { text: 'pipe leaking on my street since morning', language: 'en' })).data;
  assert.equal(fb.engine, 'local');
  assert.match(fb.notice, /unavailable/);
  mods.ai.setAiClientForTests(null);
  assert.ok(meta.categories.length);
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
