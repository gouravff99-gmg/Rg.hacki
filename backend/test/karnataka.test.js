// Karnataka geography, the unified demo dataset, demo/live analytics separation, escalation, audit log,
// citizen resolution confirmation and role-specific login.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'civitrace-ka-'));
process.env.DATA_DIR = dir;
process.env.JWT_SECRET = 'test-secret';
process.env.DATASET_DIR = path.join(dir, 'none');
process.env.GEMINI_API_KEY = '';
delete process.env.ANTHROPIC_API_KEY;

let server, base, m;
before(async () => {
  m = { seed: await import('../src/seed.js'), app: await import('../src/app.js'), db: await import('../src/db.js'), esc: await import('../src/services/escalation.js') };
  m.seed.seed(); m.seed.ensureDemoWorkers();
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
    return { status: res.status, data: (res.headers.get('content-type') || '').includes('json') ? await res.json() : await res.text() };
  };
  return { get: (u) => call('GET', u), post: (u, b) => call('POST', u, b), put: (u, b) => call('PUT', u, b) };
}
const login = async (body) => { const c = client(); const r = await c.post('/auth/login', body); assert.equal(r.status, 200, JSON.stringify(r.data)); return c; };
let n = 0;
const register = async () => { const c = client(); assert.equal((await c.post('/auth/register', { name: 'KA Citizen', email: `k${Date.now()}${n++}@x.io`, password: 'abc12345' })).status, 201); return c; };
const form = (fields) => { const f = new FormData(); for (const [k, v] of Object.entries(fields)) f.append(k, String(v)); return f; };

test('official boundaries: 31 districts matching the app, 239 taluks', async () => {
  const c = await register();
  const d = (await c.get('/geo/districts')).data;
  assert.equal(d.features.length, 31);
  const appDistricts = m.db.db.prepare('SELECT name FROM districts').all().map((r) => r.name).sort();
  assert.deepEqual(d.features.map((f) => f.properties.name).sort(), appDistricts, 'every app district has an official polygon');
  assert.ok(d.features.every((f) => f.geometry.type === 'MultiPolygon' && f.properties.bbox.length === 4));
  assert.equal(d.features.find((f) => f.properties.name === 'Belagavi').properties.lgd_code, '527');
  assert.equal(d.features.find((f) => f.properties.name === 'Bengaluru South (Ramanagara)').properties.derived_from_taluks, true);
  const t = (await c.get('/geo/taluks')).data;
  assert.equal(t.features.length, 239);
  assert.equal((await c.get('/geo/rivers')).status, 404);
  const man = (await c.get('/geo/manifest')).data;
  assert.ok(man.sources.every((s) => s.url && s.retrieved));
  assert.ok(man.not_obtained.length >= 3, 'blocked sources are reported');
  assert.equal((await client().get('/geo/districts')).status, 401, 'requires sign-in');
});

test('unified demo dataset: 1,000-1,500 synthetic records, all 31 districts, separate from real complaints', async () => {
  const c = await register();
  const before = m.db.db.prepare('SELECT COUNT(*) AS n FROM complaints').get().n;
  const d = (await c.get('/demo/heatmap')).data;
  assert.ok(d.points.length >= 1000 && d.points.length <= 1500);
  assert.equal(d.metadata.label, 'DEMO DATA — SYNTHETIC RECORDS FOR PRODUCT DEMONSTRATION');
  assert.equal(new Set(d.points.map((p) => p.district)).size, 31);
  const geo = new Set((await c.get('/geo/districts')).data.features.map((f) => f.properties.name));
  assert.ok(d.points.every((p) => geo.has(p.district) && p.taluk && p.locality), 'verified district, taluk and locality on every record');
  assert.ok(d.points.every((p) => p.lat > 11.5 && p.lat < 18.5 && p.lng > 74 && p.lng < 78.6), 'all points inside Karnataka');
  assert.ok(d.points.every((p) => ['Submitted', 'Assigned', 'In Progress', 'Resolved', 'Overdue'].includes(p.status) && ['Low', 'Medium', 'High', 'Critical'].includes(p.severity)));
  const rec = (await c.get(`/demo/complaints/${d.points[0].id}`)).data;
  assert.equal(rec.is_demo, true); assert.equal(rec.source_type, 'synthetic_demo'); assert.ok(rec.complaint_description);
  assert.equal(m.db.db.prepare('SELECT COUNT(*) AS n FROM complaints').get().n, before, 'demo data never enters the complaints table');
  // Live points are a different source with the same shape.
  const live = (await c.get('/map/points')).data;
  assert.equal(live.metadata.source, 'live');
  assert.ok(live.points.every((p) => !p.id.startsWith('DEMO-')));
});

test('district analytics: live vs demo dataset (same records as the heatmap), critical counts, official data unavailable', async () => {
  const admin = await login({ email: 'admin@civitrace.demo', password: 'Admin@2026', as: 'admin' });
  const demo = (await admin.get('/admin/districts/ranking?source=demo')).data;
  assert.equal(demo.synthetic, true); assert.equal(demo.source, 'demo_dataset');
  assert.equal(demo.districts.length, 31);
  const heat = (await admin.get('/demo/heatmap')).data.points;
  assert.equal(demo.districts.reduce((s, d) => s + d.total, 0), heat.length, 'analytics use exactly the heatmap records');
  assert.equal(demo.districts.reduce((s, d) => s + d.critical, 0), heat.filter((p) => p.severity === 'Critical').length);
  assert.ok(demo.districts.filter((d) => d.rank).length >= 20);
  const live = (await admin.get('/admin/districts/ranking')).data;
  assert.equal(live.synthetic, false); assert.equal(live.source, 'live_application_records');
  assert.equal(live.external_data.status, 'unavailable');
});

test('overdue escalation: levels recorded once per deadline, notified, visible on the complaint', async () => {
  const c = await register();
  const sub = await c.post('/complaints', form({ title: 'Pothole near the market road', description: 'Deep pothole near the market road junction, growing daily.', category_id: 1, address: 'Market road' }));
  const code = sub.data.code;
  const row = m.db.db.prepare('SELECT id, created_at, due_at FROM complaints WHERE code = ?').get(code);
  const window = new Date(row.due_at) - new Date(row.created_at);
  const at80 = new Date(new Date(row.created_at).getTime() + window * 0.8).toISOString();
  assert.deepEqual(m.esc.runEscalations(at80).filter((x) => x.code === code).map((x) => x.level), [1]);
  const at250 = new Date(new Date(row.created_at).getTime() + window * 2.5).toISOString();
  assert.deepEqual(m.esc.runEscalations(at250).filter((x) => x.code === code).map((x) => x.level), [3], 'one notification for the highest new level');
  assert.equal(m.esc.runEscalations(at250).filter((x) => x.code === code).length, 0, 'idempotent');
  const det = (await c.get(`/complaints/${code}`)).data;
  assert.deepEqual(det.escalations.map((e) => e.level), [1, 2, 3]);
  assert.ok(det.events.some((e) => /Escalated \(level 3\)/.test(e.message)));
  assert.ok(m.db.db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE complaint_id = ? AND title LIKE '%escalated%'").get(row.id).n >= 2);
});

test('escalation policy is demo-labelled, admin-editable, audited, and drives the sweep', async () => {
  const LABEL = 'Demo escalation policy — not an official government SLA';
  const admin = await login({ email: 'admin@civitrace.demo', password: 'Admin@2026', as: 'admin' });
  const meta = (await (await register()).get('/meta')).data;
  assert.equal(meta.escalation.policy_label, LABEL);
  assert.equal(meta.escalation.is_demo_configuration, true);
  const before = (await admin.get('/admin/escalation')).data;
  assert.deepEqual(before.levels.map((l) => l.level), [1, 2, 3]);

  assert.equal((await admin.put('/admin/escalation', { levels: [{ level: 1, when_window_used: 2 }, { level: 2, when_window_used: 1 }] })).status, 400, 'thresholds must increase');
  assert.equal((await (await register()).put('/admin/escalation', { sweep_minutes: 5 })).status, 403, 'citizens cannot change policy');

  const changedLevels = before.levels.map((l) => l.level === 1 ? { ...l, when_window_used: 0.5, label: 'Early review (demo)' } : l);
  const changed = await admin.put('/admin/escalation', { sweep_minutes: 5, levels: changedLevels });
  assert.equal(changed.status, 200);
  assert.equal(changed.data.levels[0].when_window_used, 0.5);
  assert.equal(changed.data.sweep_minutes, 5);
  assert.equal(changed.data.policy_label, LABEL);

  const c = await register();
  const sub = await c.post('/complaints', form({ title: 'Cracked road near the school', description: 'A long crack near the school gate is widening after rain.', category_id: 1, address: 'School gate' }));
  const row = m.db.db.prepare('SELECT id, created_at, due_at FROM complaints WHERE code = ?').get(sub.data.code);
  const window = new Date(row.due_at) - new Date(row.created_at);
  const at06 = new Date(new Date(row.created_at).getTime() + window * 0.6).toISOString();
  const got = m.esc.runEscalations(at06).filter((x) => x.code === sub.data.code);
  assert.equal(got.length, 1);
  assert.equal(got[0].reason, 'Early review (demo)');
  assert.equal(got[0].policy_label, LABEL);
  assert.ok(m.db.db.prepare('SELECT 1 FROM notifications WHERE complaint_id = ? AND body LIKE ?').get(row.id, `%${LABEL}%`), 'notification carries the exact demo policy label');
  const det = (await c.get(`/complaints/${sub.data.code}`)).data;
  assert.equal(det.escalation_policy.policy_label, LABEL);

  const log = (await admin.get('/admin/audit?action=admin:escalation')).data;
  const entry = log.find((a) => a.action === 'admin:escalation.update');
  assert.ok(entry?.detail?.before && entry?.detail?.after, 'config changes audit before and after values');
  assert.equal(entry.detail.after.levels[0].when_window_used, 0.5);

  const sla = await admin.put('/admin/sla/high', { hours: 73 });
  assert.equal(sla.status, 200);
  const slaLog = (await admin.get('/admin/audit?action=admin:sla')).data;
  assert.ok(slaLog.some((a) => a.action === 'admin:sla.update' && a.detail?.before?.hours === 72 && a.detail?.after?.hours === 73));
  await admin.put('/admin/sla/high', { hours: 72 });
  await admin.put('/admin/escalation', { sweep_minutes: before.sweep_minutes, levels: before.levels });
});

test('citizen confirms a verified resolution; only the owner, only after resolution', async () => {
  const c = await register();
  const sub = await c.post('/complaints', form({ title: 'Broken road edge near school', description: 'The road edge near the school has broken away badly.', category_id: 1, address: 'School road' }));
  const code = sub.data.code;
  assert.equal((await c.post(`/complaints/${code}/confirm-resolved`, {})).status, 400, 'not resolved yet');
  const admin = await login({ email: 'admin@civitrace.demo', password: 'Admin@2026' });
  await admin.post(`/complaints/${code}/assign`, { department_id: 1 });
  await admin.post(`/complaints/${code}/status`, { status: 'in_progress' });
  await admin.post(`/complaints/${code}/status`, { status: 'resolved', message: 'Repaired' });
  assert.equal((await (await register()).post(`/complaints/${code}/confirm-resolved`, {})).status, 404, 'other citizens cannot confirm');
  const ok = await c.post(`/complaints/${code}/confirm-resolved`, {});
  assert.equal(ok.status, 200); assert.ok(ok.data.citizen_confirmed_at);
  assert.ok(ok.data.events.some((e) => /confirmed the issue is resolved/.test(e.message)));
});

test('login options are role-specific; audit log records sign-ins and actions (admin only)', async () => {
  assert.equal((await client().post('/auth/login', { email: 'citizen@civitrace.demo', password: 'Citizen@2026', as: 'admin' })).status, 403);
  assert.equal((await client().post('/auth/login', { email: 'admin@civitrace.demo', password: 'Admin@2026', as: 'citizen' })).status, 403);
  assert.equal((await client().post('/auth/login', { email: 'roads@civitrace.demo', password: 'Staff@2026', as: 'worker' })).status, 403);
  await login({ email: 'roads@civitrace.demo', password: 'Staff@2026', as: 'manager' });
  await login({ work_id: 'WORK-1002', password: 'Worker@2026', as: 'worker' });
  await login({ email: 'citizen@civitrace.demo', password: 'Citizen@2026', as: 'citizen' });
  await client().post('/auth/login', { email: 'citizen@civitrace.demo', password: 'wrong-password-1' });
  const admin = await login({ email: 'admin@civitrace.demo', password: 'Admin@2026', as: 'admin' });
  const log = (await admin.get('/admin/audit?limit=500')).data;
  assert.ok(log.some((a) => a.action === 'auth:login' && a.target === 'manager'));
  assert.ok(log.some((a) => a.action === 'auth:login' && a.target === 'worker'));
  assert.ok(log.some((a) => a.action === 'auth:login_failed'));
  assert.ok(log.some((a) => a.action.startsWith('complaint:')), 'complaint actions are audited');
  assert.ok(!JSON.stringify(log).includes('Admin@2026'), 'no passwords in the audit log');
  assert.equal((await (await register()).get('/admin/audit')).status, 403);
});
