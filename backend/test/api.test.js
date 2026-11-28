import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'civitrace-test-'));
process.env.DATA_DIR = dir;
process.env.JWT_SECRET = 'test-secret';

let server, base;
before(async () => {
  const { seed, seedDemoComplaints } = await import('../src/seed.js');
  const { createApp } = await import('../src/app.js');
  seed();
  seedDemoComplaints();
  await new Promise((r) => { server = createApp().listen(0, r); });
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
  return { get: (u) => call('GET', u), post: (u, b) => call('POST', u, b), put: (u, b) => call('PUT', u, b) };
}
const login = async (email, password) => { const c = client(); const r = await c.post('/auth/login', { email, password }); assert.equal(r.status, 200, JSON.stringify(r.data)); return c; };
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');

test('full complaint workflow with role enforcement', async () => {
  const citizen = client();
  const reg = await citizen.post('/auth/register', { name: 'Test Citizen', email: `t${Date.now()}@x.io`, password: 'abc12345' });
  assert.equal(reg.status, 201);
  assert.equal(reg.data.user.role, 'citizen');

  const meta = (await citizen.get('/meta')).data;
  const roads = meta.categories.find((c) => c.name === 'Roads and potholes');

  // invalid file type is rejected by content, not extension
  const badForm = new FormData();
  Object.entries({ title: 'Pothole near the bus stop', description: 'A pothole has formed near the Jayanagar 4th block bus stop and is dangerous.', category_id: roads.id, address: 'Jayanagar' }).forEach(([k, v]) => badForm.append(k, String(v)));
  badForm.append('files', new Blob(['<script>alert(1)</script>']), 'evil.png');
  assert.equal((await citizen.post('/complaints', badForm)).status, 400);

  const form = new FormData();
  Object.entries({ title: 'Pothole near Jayanagar 4th Block bus stop', description: 'A deep pothole in front of the Jayanagar 4th Block bus stop is causing two-wheelers to swerve.', category_id: roads.id, address: '11th Main, Jayanagar', lat: 12.93, lng: 77.5827 }).forEach(([k, v]) => form.append(k, String(v)));
  form.append('files', new Blob([PNG], { type: 'image/png' }), 'photo.png');
  const created = await citizen.post('/complaints', form);
  assert.equal(created.status, 201, JSON.stringify(created.data));
  assert.match(created.data.code, /^CIV-\d{4}-\d{6}$/);
  assert.ok(created.data.duplicates >= 1, 'similar demo pothole complaint should be flagged');
  const code = created.data.code;

  // citizen cannot assign or see others' complaints
  assert.equal((await citizen.post(`/complaints/${code}/assign`, { department_id: 1 })).status, 403);
  const others = await citizen.get('/complaints?pageSize=100');
  assert.equal(others.data.total, 1);
  const demoCode = (await (await login('admin@civitrace.demo', 'Admin@2026')).get('/complaints?pageSize=1&sort=created_at&order=asc')).data.items[0].code;
  assert.equal((await citizen.get(`/complaints/${demoCode}`)).status, 404);

  const admin = await login('admin@civitrace.demo', 'Admin@2026');
  const detail = (await admin.get(`/complaints/${code}`)).data;
  assert.ok(detail.duplicates.length >= 1);
  assert.equal((await admin.post(`/admin/duplicates/${detail.duplicates[0].id}`, { action: 'dismiss' })).status, 200);

  // staff from another department cannot see it after assignment
  const rdi = meta.departments.find((d) => d.code === 'RDI');
  const assigned = await admin.post(`/complaints/${code}/assign`, { department_id: rdi.id, note: 'Urgent before monsoon' });
  assert.equal(assigned.status, 200);
  assert.equal(assigned.data.status, 'assigned');
  assert.equal((await admin.post(`/complaints/${code}/priority`, { priority: 'critical' })).data.priority, 'critical');

  const waste = await login('waste@civitrace.demo', 'Staff@2026');
  assert.equal((await waste.get(`/complaints/${code}`)).status, 404);

  const roadsStaff = await login('roads@civitrace.demo', 'Staff@2026');
  assert.equal((await roadsStaff.post(`/complaints/${code}/assign`, { department_id: 2 })).status, 403);
  assert.equal((await roadsStaff.post(`/complaints/${code}/status`, { status: 'resolved', message: 'x' })).status, 400, 'cannot skip in_progress');
  assert.equal((await roadsStaff.post(`/complaints/${code}/status`, { status: 'in_progress' })).status, 200);
  const ev = new FormData();
  ev.append('files', new Blob([PNG]), 'after.png');
  assert.equal((await roadsStaff.post(`/complaints/${code}/evidence`, ev)).status, 200);
  assert.equal((await roadsStaff.post(`/complaints/${code}/status`, { status: 'resolved' })).status, 400, 'summary required');
  const done = await roadsStaff.post(`/complaints/${code}/status`, { status: 'resolved', message: 'Patched and compacted' });
  assert.equal(done.data.status, 'resolved');
  assert.equal(done.data.sla_state, 'met');

  // citizen sees public timeline only, and the internal admin note is hidden
  const mine = (await citizen.get(`/complaints/${code}`)).data;
  assert.deepEqual(mine.events.filter((e) => e.type === 'status').map((e) => e.to_status), ['submitted', 'in_progress', 'resolved']);
  assert.ok(!mine.events.some((e) => e.visibility === 'internal'));
  assert.equal(mine.attachments.length, 2);
  const file = await citizen.get(`/attachments/${mine.attachments[0].id}`);
  assert.equal(file.status, 200);
  assert.equal((await waste.get(`/attachments/${mine.attachments[0].id}`)).status, 404);

  const notes = (await citizen.get('/notifications')).data;
  assert.ok(notes.items.some((n) => n.title.includes('resolved')));
  const stats = (await citizen.get('/stats')).data;
  assert.equal(stats.totals.total, 1);
  assert.equal(stats.totals.resolved, 1);

  const adminStats = (await admin.get('/stats')).data;
  assert.ok(adminStats.totals.total >= 13);
  assert.ok(adminStats.avgResolutionHours > 0);
});

test('auth guards', async () => {
  const anon = client();
  assert.equal((await anon.get('/complaints')).status, 401);
  assert.equal((await anon.post('/auth/login', { email: 'admin@civitrace.demo', password: 'wrong' })).status, 401);
  const citizen = await login('citizen@civitrace.demo', 'Citizen@2026');
  assert.equal((await citizen.get('/admin/users')).status, 403);
  assert.equal((await citizen.put('/admin/sla/high', { hours: 1 })).status, 403);
});

test('complaint codes are unique and sequential', async () => {
  const { nextCode } = await import('../src/services/complaints.js');
  const a = nextCode(2099), b = nextCode(2099);
  assert.equal(a, 'CIV-2099-000001');
  assert.equal(b, 'CIV-2099-000002');
});

test('duplicate scoring', async () => {
  const { findDuplicates } = await import('../src/services/duplicates.js');
  const target = { title: 'Garbage not collected on 3rd cross', description: 'Garbage bags piled up, not collected for a week', category_id: 2, lat: 12.97, lng: 77.64 };
  const pool = [
    { id: 1, title: 'Garbage not picked up for a week', description: 'Bags of garbage piling near transformer, not collected', category_id: 2, lat: 12.9705, lng: 77.6405 },
    { id: 2, title: 'Streetlight broken', description: 'The light at the junction is dark at night', category_id: 4, lat: 12.97, lng: 77.64 },
  ];
  const r = findDuplicates(target, pool);
  assert.equal(r.length, 1);
  assert.equal(r[0].id, 1);
  assert.ok(r[0].reasons.some((x) => x.includes('Same category')));
});
