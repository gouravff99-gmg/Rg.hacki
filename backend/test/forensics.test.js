// Image authenticity assessment: metadata signals, visual (Gemini, stubbed) and model (stubbed) signals, combination
// rules, storage with the complaint, official-only visibility, and the admin review queue.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'civitrace-forensics-'));
process.env.DATA_DIR = dir;
process.env.JWT_SECRET = 'test-secret';
process.env.DATASET_DIR = path.join(dir, 'none');
process.env.GEMINI_API_KEY = '';
process.env.ANTHROPIC_API_KEY = ''; // never call the real API from tests (an empty value also stops .env from supplying one)
delete process.env.FORENSICS_MODEL_URL;

// Real image fixtures made with Pillow: camera JPEG with EXIF, Photoshop-edited JPEG, Stable Diffusion PNG, bare JPEG.
let pillow = true;
try {
  execFileSync(process.env.PYTHON || 'python', ['-I', '-c', `
from PIL import Image, PngImagePlugin
d = r'${dir}'
img = Image.new('RGB', (640, 480), (120, 120, 120))
ex = Image.Exif(); ex[0x010f] = 'Samsung'; ex[0x0110] = 'SM-A525F'; ex[0x0132] = '2026:11:20 10:00:00'
ex.get_ifd(0x8769)[0x9003] = '2026:11:20 10:00:00'
img.save(d + '/camera.jpg', exif=ex)
ex2 = Image.Exif(); ex2[0x0131] = 'Adobe Photoshop 25.0 (Windows)'
img.save(d + '/edited.jpg', exif=ex2)
info = PngImagePlugin.PngInfo(); info.add_text('parameters', 'pothole on a road, photorealistic\\nSteps: 20, Sampler: Euler a, CFG scale: 7')
img.save(d + '/sd.png', pnginfo=info)
img.save(d + '/plain.jpg')`]);
} catch { pillow = false; }
const read = (f) => fs.readFileSync(path.join(dir, f));

let server, base, m;
before(async () => {
  m = { seed: await import('../src/seed.js'), app: await import('../src/app.js'), db: await import('../src/db.js'), f: await import('../src/services/forensics.js'), gemini: await import('../src/services/gemini.js') };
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
    return { status: res.status, data: (res.headers.get('content-type') || '').includes('json') ? await res.json() : null };
  };
  return { get: (u) => call('GET', u), post: (u, b) => call('POST', u, b) };
}
const login = async (email, password) => { const c = client(); assert.equal((await c.post('/auth/login', { email, password })).status, 200); return c; };
const visual = (ai, manip, signals = []) => ({ generateContent: async (p) => ({ text: JSON.stringify(p.config.responseJsonSchema.properties.ai_generated_likelihood
  ? { ai_generated_likelihood: ai, manipulation_likelihood: manip, signals, explanation: 'stub' } : {}) }) });

test('metadata signals: camera EXIF, editing software, Stable Diffusion parameters, no EXIF', { skip: !pillow && 'Pillow not available' }, () => {
  const cam = m.f.metadataSignals(read('camera.jpg'), 'image/jpeg', { uploadedAt: new Date('2026-11-21') });
  assert.equal(cam.camera, true); assert.equal(cam.meta.width, 640); assert.equal(cam.meta.exif.model, 'SM-A525F');
  assert.ok(cam.signals.some((s) => /Samsung SM-A525F/.test(s.text)));
  const future = m.f.metadataSignals(read('camera.jpg'), 'image/jpeg', { uploadedAt: new Date('2026-11-01') });
  assert.ok(future.signals.some((s) => s.kind === 'warn' && /future/.test(s.text)), 'capture date after upload is flagged');
  const ed = m.f.metadataSignals(read('edited.jpg'), 'image/jpeg');
  assert.equal(ed.edit_score >= 1, true); assert.ok(ed.signals.some((s) => /Photoshop/.test(s.text)));
  const sd = m.f.metadataSignals(read('sd.png'), 'image/png');
  assert.ok(sd.ai_score >= 2); assert.ok(sd.signals.some((s) => s.kind === 'alert' && /Stable Diffusion/.test(s.text)));
  const plain = m.f.metadataSignals(read('plain.jpg'), 'image/jpeg');
  assert.equal(plain.camera, false); assert.equal(plain.ai_score, 0, 'missing EXIF is not evidence of AI generation');
});

test('classification combines signals conservatively and never claims certainty', { skip: !pillow && 'Pillow not available' }, async () => {
  // No AI service, no model configured: inconclusive, reviewed by a human, and says why.
  const none = await m.f.assessImage(read('plain.jpg'), 'image/jpeg');
  assert.equal(none.classification, 'INCONCLUSIVE'); assert.equal(none.review_required, true);
  assert.equal(none.visual.status, 'unavailable'); assert.equal(none.model.status, 'not_configured'); assert.ok(none.limitations.length >= 4);
  process.env.GEMINI_API_KEY = 'test-key';
  m.gemini.setGeminiForTests(visual(0.05, 0.05));
  m.f.setForensicsModelForTests(async () => ({ status: 'ok', ai_probability: 0.08 }));
  const cam = await m.f.assessImage(read('camera.jpg'), 'image/jpeg', { uploadedAt: new Date('2026-11-21') });
  assert.equal(cam.classification, 'ORIGINAL_LIKELY'); assert.equal(cam.review_required, false); assert.ok(cam.confidence <= 0.9);
  const sd = await m.f.assessImage(read('sd.png'), 'image/png');
  assert.equal(sd.classification, 'AI_GENERATED_SUSPECTED', 'embedded generator parameters outweigh a clean visual check'); assert.equal(sd.review_required, true);
  const ed = await m.f.assessImage(read('edited.jpg'), 'image/jpeg');
  assert.equal(ed.classification, 'MANIPULATED_SUSPECTED');
  m.f.setForensicsModelForTests(async () => ({ status: 'ok', ai_probability: 0.97 }));
  const byModel = await m.f.assessImage(read('camera.jpg'), 'image/jpeg', { uploadedAt: new Date('2026-11-21') });
  assert.equal(byModel.classification, 'AI_GENERATED_SUSPECTED'); assert.equal(byModel.confidence, 0.9, 'capped below certainty'); assert.equal(byModel.model_score, 0.97);
  m.gemini.setGeminiForTests(visual(0.1, 0.85, ['lighting_inconsistency', 'boundary_distortions']));
  m.f.setForensicsModelForTests(async () => ({ status: 'failed', reason: 'HTTP 503' }));
  const vis = await m.f.assessImage(read('plain.jpg'), 'image/jpeg');
  assert.equal(vis.classification, 'MANIPULATED_SUSPECTED'); assert.deepEqual(vis.visual.signals, ['lighting_inconsistency', 'boundary_distortions']); assert.equal(vis.model.status, 'failed');
  m.f.setForensicsModelForTests(null); m.gemini.setGeminiForTests(null); process.env.GEMINI_API_KEY = '';
});

test('assessments run after upload, are stored with the complaint, visible to officials only, and reviewed by an admin', { skip: !pillow && 'Pillow not available' }, async () => {
  const c = client();
  assert.equal((await c.post('/auth/register', { name: 'Photo Citizen', email: `p${Date.now()}@x.io`, password: 'abc12345' })).status, 201);
  const f = new FormData();
  for (const [k, v] of Object.entries({ title: 'Pothole with an odd photo', description: 'Photo attached of the pothole near the market road.', category_id: '1', address: 'Market road' })) f.append(k, v);
  f.append('files', new Blob([read('sd.png')]), 'road.png'); f.append('sources', '["upload"]');
  const sub = await c.post('/complaints', f);
  assert.equal(sub.status, 201, 'submission is never blocked by the assessment');
  await m.f.forensicsIdle();
  const admin = await login('admin@civitrace.demo', 'Admin@2026');
  const det = (await admin.get(`/complaints/${sub.data.code}`)).data;
  assert.equal(det.image_assessments.length, 1);
  assert.equal(det.image_assessments[0].classification, 'AI_GENERATED_SUSPECTED');
  assert.equal(det.status, 'submitted', 'not rejected automatically');
  assert.equal((await c.get(`/complaints/${sub.data.code}`)).data.image_assessments, undefined, 'citizens do not see detector labels');
  const q = (await admin.get('/admin/image-reviews')).data;
  const item = q.find((x) => x.code === sub.data.code);
  assert.ok(item);
  assert.equal((await admin.post(`/admin/image-reviews/${item.attachment_id}`, { decision: 'suspicious', note: 'Looks generated; ask for a new photo' })).status, 200);
  assert.equal((await admin.get('/admin/image-reviews')).data.filter((x) => x.code === sub.data.code).length, 0, 'leaves the pending queue');
  assert.equal((await admin.get('/admin/image-reviews?status=reviewed')).data.find((x) => x.code === sub.data.code).review_decision, 'suspicious');
  assert.equal((await c.get('/admin/image-reviews')).status, 403);
  assert.ok((await admin.get('/admin/audit')).data.some((a) => a.action.startsWith('admin:POST /image-reviews')), 'review decision audited');
});
