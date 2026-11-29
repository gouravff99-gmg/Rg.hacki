// District rankings (work.mm.md): all 31 Karnataka districts with seeded simulated demo data, public without sign-in,
// aggregate-only API, one formula for public / admin / map, demo kept apart from real complaints, live switch only with
// verified records, rankings follow the data.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'civitrace-rank-'));
process.env.DATA_DIR = dir;
process.env.JWT_SECRET = 'test-secret';
process.env.FORENSICS = 'off';
process.env.DATASET_DIR = path.join(dir, 'none');
process.env.GEMINI_API_KEY = '';
process.env.ANTHROPIC_API_KEY = ''; // never call the real API from tests (an empty value also stops .env from supplying one)

let server, base, m;
before(async () => {
  m = { seed: await import('../src/seed.js'), app: await import('../src/app.js'), db: await import('../src/db.js'), ranking: await import('../src/services/ranking.js'), demo: await import('../src/services/districtDemo.js'), master: await import('../src/services/karnatakaDistricts.js') };
  m.seed.seed();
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
  return { get: (u) => call('GET', u), post: (u, b) => call('POST', u, b) };
}
const login = async (body) => { const c = client(); const r = await c.post('/auth/login', body); assert.equal(r.status, 200, JSON.stringify(r.data)); return c; };
let n = 0;
const register = async () => { const c = client(); assert.equal((await c.post('/auth/register', { name: 'Rank Citizen', email: `r${Date.now()}${n++}@x.io`, password: 'abc12345' })).status, 201); return c; };
const form = (fields) => { const f = new FormData(); for (const [k, v] of Object.entries(fields)) f.append(k, String(v)); return f; };
const recompute = (d, weights) => Math.round(Object.entries(weights).reduce((s, [k, w]) => s + w * d.component_scores[k], 0) * 10) / 10;

test('all 31 Karnataka districts: unique, every one with demo data and a calculated rank, counts add up', async () => {
  const r = await client().get('/public/districts/ranking');
  assert.equal(r.status, 200, 'citizens can see rankings without logging in');
  const d = r.data;
  assert.equal(d.synthetic, true);
  assert.equal(d.label, 'DEMO DATA — SIMULATED RESULTS — NOT OFFICIAL GOVERNMENT STATISTICS');
  assert.equal(d.districts.length, 31, 'exactly 31 districts');
  assert.equal(new Set(d.districts.map((x) => x.district_name)).size, 31, 'no duplicate names');
  assert.equal(new Set(d.districts.map((x) => x.code)).size, 31, 'no duplicate district codes');
  assert.ok(!d.districts.some((x) => /^Ramanagara$|^Bengaluru South$/.test(x.district_name)), 'Bengaluru South / Ramanagara listed once, under its current name');
  assert.deepEqual(d.districts.map((x) => x.rank), Array.from({ length: 31 }, (_, i) => i + 1), 'every district ranked 1..31');
  for (const x of d.districts) {
    assert.equal(x.resolved + x.pending + x.under_review, x.total, `${x.district_name}: status counts add up`);
    assert.ok(x.total >= 120 && x.total <= 1500, `${x.district_name}: total in range`);
    const r2 = x.resolved / x.total;
    assert.ok(r2 >= 0.5 && r2 <= 0.9 && x.pending / x.total >= 0.05 && x.pending / x.total <= 0.30 && x.under_review / x.total >= 0.02 && x.under_review / x.total <= 0.15, `${x.district_name}: shares in range`);
    assert.ok(x.reopened / x.total <= 0.10 && x.sla_compliance >= 0.55 && x.sla_compliance <= 0.98 && x.avg_resolution_hours >= 24 && x.avg_resolution_hours <= 288);
    assert.ok(x.score >= 45 && x.score <= 98);
    assert.equal(x.categories.reduce((s, c) => s + c.complaints, 0), x.total, 'category breakdown adds up');
    assert.equal(x.categories.reduce((s, c) => s + c.resolved, 0), x.resolved);
    assert.ok(Math.abs(recompute(x, d.weights) - x.score) <= 0.15, `${x.district_name}: score is the published formula, not a stored number`);
    assert.equal(x.band, m.ranking.bandOf(x.score), 'map colour band uses the same score');
    assert.equal(x.history.length, 6); assert.equal(x.history.at(-1).score, x.score);
  }
  assert.ok(d.districts.every((x, i, a) => i === 0 || a[i - 1].score >= x.score), 'ranks follow the score');
  assert.ok(new Set(d.districts.map((x) => x.band)).size >= 3, 'high, medium and low performers');
  assert.equal(d.districts.find((x) => x.district_name === 'Davanagere').aliases.includes('Davangere'), true);
});

test('district names and codes join the master list, the database and every map polygon', async () => {
  const pub = (await client().get('/public/districts/ranking')).data.districts;
  const geo = (await client().get('/public/geo/districts')).data;
  assert.equal(geo.features.length, 31);
  const polys = new Map(geo.features.map((f) => [f.properties.name, `KA-${f.properties.kgis_code}`]));
  for (const x of pub) assert.equal(polys.get(x.district_name), x.code, `${x.district_name} has its own polygon with the same code`);
  const dbNames = m.db.db.prepare('SELECT name FROM districts').all().map((r) => r.name).sort();
  assert.deepEqual(dbNames, m.master.DISTRICT_NAMES.slice().sort());
});

test('seeded: the same dataset on every request; regenerate gives a new but stable one (admin only)', async () => {
  const a = (await client().get('/public/districts/ranking')).data.districts.map((x) => [x.district_name, x.score, x.total]);
  const b = (await client().get('/public/districts/ranking')).data.districts.map((x) => [x.district_name, x.score, x.total]);
  assert.deepEqual(a, b, 'refreshing keeps the demo dataset');
  const citizen = await register();
  assert.equal((await citizen.post('/admin/districts/demo/regenerate')).status, 403);
  const admin = await login({ email: 'admin@civitrace.demo', password: 'Admin@2026', as: 'admin' });
  assert.equal((await admin.post('/admin/districts/demo/regenerate')).status, 200);
  const c = (await client().get('/public/districts/ranking')).data.districts.map((x) => [x.district_name, x.score, x.total]);
  assert.notDeepEqual(c, a, 'new seed, new figures');
  assert.deepEqual((await client().get('/public/districts/ranking')).data.districts.map((x) => [x.district_name, x.score, x.total]), c, 'and stable again');
  assert.equal(m.db.db.prepare('SELECT COUNT(*) AS n FROM complaints').get().n, 0, 'demo data never enters the complaints table');
});

test('public API exposes aggregates only: no personal or complaint-level data', async () => {
  const c = await register();
  const dist = m.db.db.prepare("SELECT id FROM districts WHERE name = 'Mysuru'").get().id;
  assert.equal((await c.post('/complaints', form({ title: 'Pothole near my house 9876543210', description: 'Ring me at 9876543210, I live at 12 Secret Lane.', category_id: 1, address: '12 Secret Lane', district_id: dist }))).status, 201);
  const pub = (await client().get('/public/districts/ranking')).data;
  const text = JSON.stringify(pub);
  for (const bad of ['9876543210', 'Secret Lane', 'Rank Citizen', '@x.io', 'CIV-', 'citizen_id', 'description', 'address', 'phone', 'email']) assert.ok(!text.includes(bad), `public ranking leaks "${bad}"`);
  const allowed = new Set([...m.ranking.PUBLIC_FIELDS, 'centroid', 'nearby', 'aliases']);
  for (const x of pub.districts) assert.ok(Object.keys(x).every((k) => allowed.has(k)), Object.keys(x).join());
  assert.equal((await c.get('/public/districts/ranking')).data.my_district, 'Mysuru', "a signed-in citizen's district comes from their latest complaint");
});

test('admin sees the same rankings; live switch only with verified records; rankings follow real data', async () => {
  const admin = await login({ email: 'admin@civitrace.demo', password: 'Admin@2026', as: 'admin' });
  const pub = (await client().get('/public/districts/ranking')).data;
  const demo = (await admin.get('/admin/districts/ranking?source=demo')).data;
  for (const p of pub.districts) {
    const a = demo.districts.find((x) => x.district_name === p.district_name);
    assert.equal(a.score, p.score); assert.equal(a.rank, p.rank);
  }
  assert.ok(demo.departments.length >= 3 && demo.categories.length >= 3);
  assert.equal((await admin.get('/admin/districts/history?source=demo&district=Mysuru')).data.history.length, 6);

  assert.equal(demo.live_verified, false);
  assert.equal((await admin.post('/admin/districts/public-source', { source: 'live' })).status, 400);
  assert.equal((await client().post('/admin/districts/public-source', { source: 'demo' })).status, 401);

  // Verified outcomes in Belagavi: the live ranking changes.
  const citizen = await register();
  const dist = m.db.db.prepare("SELECT id FROM districts WHERE name = 'Belagavi'").get().id;
  const codes = [];
  for (let i = 0; i < 4; i++) {
    const r = await citizen.post('/complaints', form({ title: `Pothole ${i} on station road`, description: 'Deep pothole on the station road near the bus stop.', category_id: 1, address: 'Station road', district_id: dist }));
    assert.equal(r.status, 201); codes.push(r.data.code);
  }
  const before = (await admin.get('/admin/districts/ranking')).data.districts.find((d) => d.district_name === 'Belagavi');
  assert.equal(before.resolved, 0); assert.equal(before.resolved + before.pending + before.under_review, before.total);
  const t0 = new Date(Date.now() - 3600e3).toISOString();
  for (const code of codes.slice(0, 3)) m.db.db.prepare("UPDATE complaints SET status = 'resolved', resolved_at = ? WHERE code = ?").run(t0, code);
  const after = (await admin.get('/admin/districts/ranking')).data;
  const bel = after.districts.find((d) => d.district_name === 'Belagavi');
  assert.equal(bel.resolved, 3); assert.ok(bel.score > before.score); assert.equal(bel.rank, 1);
  assert.equal(bel.code, 'KA-01'); assert.equal(bel.categories.reduce((s, c) => s + c.complaints, 0), bel.total);
  const dated = (await admin.get('/admin/districts/ranking?from=2020-01-01&to=2020-12-31')).data;
  assert.equal(dated.districts.length, 0, 'date filter applies to live records');

  assert.equal((await admin.post('/admin/districts/public-source', { source: 'live' })).status, 200);
  const live = (await client().get('/public/districts/ranking')).data;
  assert.equal(live.synthetic, false);
  assert.ok(!live.label.includes('DEMO') && live.label.includes('not official government statistics'));
  assert.equal(live.districts.find((d) => d.district_name === 'Belagavi').score, bel.score);
  assert.equal((await admin.post('/admin/districts/public-source', { source: 'demo' })).status, 200);
});

test('formula: higher performance scores higher; volume alone does not; small samples are not ranked', () => {
  const { rankDistricts } = m.ranking;
  const nowIso = '2026-11-28T00:00:00.000Z';
  const mk = (name, n, { resolved, late = 0, reopened = 0 }) => Array.from({ length: n }, (_, i) => ({
    district_id: name, district_name: name, state: 'X', status: i < resolved ? 'resolved' : 'in_progress', created_at: '2026-11-01T00:00:00.000Z',
    resolved_at: i < resolved ? new Date(Date.parse('2026-11-01T00:00:00.000Z') + (i < late ? 200 : 24) * 3600e3).toISOString() : null,
    due_at: '2026-11-04T00:00:00.000Z', reopened_count: i < reopened ? 1 : 0, confirmations: 0,
  }));
  const out = Object.fromEntries(rankDistricts([
    ...mk('Good', 10, { resolved: 9 }), ...mk('Late', 10, { resolved: 9, late: 6 }), ...mk('Reopens', 10, { resolved: 9, reopened: 4 }),
    ...mk('Big', 100, { resolved: 90 }), ...mk('Few', 2, { resolved: 2 }),
  ], nowIso).map((d) => [d.district_name, d]));
  assert.ok(out.Good.score > out.Late.score); assert.ok(out.Good.score > out.Reopens.score);
  assert.equal(out.Good.score, out.Big.score, 'same rates at 10x volume: same score');
  assert.equal(out.Few.rank, null);
  assert.deepEqual(m.demo.apportion(10, [1, 1, 1]), [4, 3, 3]);
  assert.equal(m.demo.apportion(997, [3, 7, 11, 2]).reduce((a, b) => a + b, 0), 997);
});
