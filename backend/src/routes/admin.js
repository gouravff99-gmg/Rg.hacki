import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { db, now, tx } from '../db.js';
import { requireAuth, requireRole } from '../auth.js';
import { bad, str, int, oneOf, notFound } from '../errors.js';
import { password, EMAIL } from './auth.js';
import * as svc from '../services/complaints.js';
import { buildRanking, sourceRows, departmentRanking, districtHistory, publicSource, setPublicSource, liveVerified } from '../services/districtRanking.js';
import { audit, auditLog } from '../services/audit.js';
import * as forensics from '../services/forensics.js';
import { demoPoints, demoRecord, demoMetadata, geoFile, geoManifest } from '../services/demo.js';
import { LANGUAGES } from '../services/languages.js';
import { aiEngine } from '../services/ai.js';
import { geminiEnabled, checkGemini } from '../services/gemini.js';
import { datasetAvailable, datasetSummary, datasetImagePath, buildCivicIndex } from '../services/rag.js';
import { DAMAGE_CATEGORIES, DAMAGE_LABEL } from '../services/vision.js';
import * as field from '../services/fieldwork.js';
import multer from 'multer';
import * as kb from '../services/knowledge.js';
import { providerHealth } from '../services/providers.js';
import { claudeEnabled, claudeModel } from '../services/ai.js';
import { claudeBlock, claudeVisionEnabled } from '../services/claude.js';
import { embeddingModel, embeddingDim, embeddingsEnabled } from '../services/gemini.js';
import { ROAD_TYPES, RULES } from '../services/rules.js';
import { getEscalationConfig, saveEscalationConfig } from '../services/escalation.js';
import * as aiConfig from '../services/aiConfig.js';
import { regenerateDemo, DEMO_CATEGORIES } from '../services/districtDemo.js';

const pdfUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 100 * 1024 * 1024, files: 1 } });
const KB_ROAD_TYPES = ['all', 'national_highway', 'state_road', 'municipal_road', 'rural_road'];

const r = Router();

// Reference data (categories, departments, SLA) is readable by any signed-in user.
r.get('/meta', requireAuth, (_req, res) => {
  res.json({
    categories: db.prepare('SELECT c.*, d.name AS default_department_name FROM categories c LEFT JOIN departments d ON d.id = c.default_department_id ORDER BY c.name').all(),
    departments: db.prepare(`SELECT d.*, (SELECT COUNT(*) FROM users u WHERE u.department_id = d.id AND u.role = 'staff') AS staff_count,
      (SELECT COUNT(*) FROM complaints c WHERE c.department_id = d.id AND c.status NOT IN ('resolved','rejected')) AS open_count FROM departments d ORDER BY d.name`).all(),
    sla: db.prepare("SELECT * FROM sla_policies ORDER BY CASE priority WHEN 'critical' THEN 1 WHEN 'high' THEN 2 WHEN 'medium' THEN 3 ELSE 4 END").all(),
    escalation: getEscalationConfig(),
    statuses: svc.STATUSES.map((s) => ({ key: s, label: svc.STATUS_LABEL[s] })),
    priorities: svc.PRIORITIES,
    districts: db.prepare('SELECT id, name FROM districts ORDER BY name').all(),
    languages: LANGUAGES,
    ai_engine: aiEngine(),
    image_analysis: geminiEnabled(),
    dataset_available: datasetAvailable(),
    damage_categories: DAMAGE_CATEGORIES.map((k) => ({ key: k, label: DAMAGE_LABEL[k] })),
    road_types: ROAD_TYPES.map((k) => ({ key: k, label: RULES.road_types[k].label })),
    knowledge_base: kb.kbStats(),
  });
});

r.get('/stats', requireAuth, (req, res) => res.json(svc.stats(req.user)));
r.get('/map/heat', requireAuth, (req, res) => res.json(svc.heatmap(req.user, req.query)));
// Live complaint points in the same shape as the demo points (citizens get no titles or reporter data).
r.get('/map/points', requireAuth, (req, res) => res.json(svc.mapPoints(req.user)));
// Official Karnataka boundaries (processed from KSRSAC) for the heatmap; static files, cached by the browser.
r.get('/geo/manifest', requireAuth, (_req, res) => {
  const m = geoManifest();
  if (!m) return res.status(404).json({ error: 'Geographic data not processed yet' });
  res.json({ sources: m.sources, not_obtained: m.not_obtained, counts: m.counts, coordinate_method: m.coordinate_method });
});
r.get('/geo/:layer', requireAuth, (req, res) => {
  const f = ['districts', 'taluks'].includes(req.params.layer) && geoFile(req.params.layer);
  if (!f) return res.status(404).json({ error: 'Boundary layer not available' });
  res.setHeader('Cache-Control', 'private, max-age=86400');
  res.type('application/geo+json').sendFile(f);
});
// The single synthetic demo dataset (read-only, clearly labelled).
r.get('/demo/heatmap', requireAuth, (_req, res) => {
  const d = demoPoints();
  if (!d) return res.status(404).json({ error: 'Demo dataset not found (data/karnataka_road_complaints_demo.json)' });
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.json(d);
});
r.get('/demo/complaints/:id', requireAuth, (req, res) => {
  const rec = demoRecord(String(req.params.id));
  if (!rec) return res.status(404).json({ error: 'Not found' });
  res.json(rec);
});
r.get('/dataset/summary', requireAuth, (_req, res) => res.json(datasetSummary()));
// Reference images from the prepared RDD2022 dataset (DEMO). Only ids from the index resolve; paths are confined to the dataset folder.
r.get('/dataset/examples/:id/image', requireAuth, (req, res) => {
  const file = datasetImagePath(req.params.id);
  if (!file) return res.status(404).json({ error: 'Not found' });
  res.setHeader('Cache-Control', 'private, max-age=86400');
  res.sendFile(file);
});
r.get('/admin/ai-status', requireRole('admin'), async (req, res) => {
  const gemini = req.query.check === '1' ? await checkGemini() : null; // live check costs a request; only on demand
  res.json({
    engine: aiEngine(),
    primary: { name: 'Gemini', model: process.env.GEMINI_MODEL || 'auto (newest flash)', ...providerHealth('gemini', geminiEnabled()), live_check: gemini },
    secondary: { name: 'Claude', model: claudeModel(), ...providerHealth('claude', claudeEnabled()), image_analysis: claudeVisionEnabled(), paused: claudeBlock() },
    final_fallback: { name: 'Rule Engine + local drafter', status: 'always_available' },
    embeddings: { model: embeddingModel(), dim: embeddingDim(), configured: embeddingsEnabled() },
    knowledge_base: kb.kbStats(),
    dataset: datasetSummary()?.totals || null,
  });
});
r.get('/work/mine', requireAuth, (req, res) => res.json(field.myAssignments(req.user)));
r.get('/work/workers', requireAuth, (req, res) => res.json(field.departmentWorkers(req.user, req.query.department)));

// Public, honest platform counters for the landing page (no personal data).
r.get('/public/stats', (_req, res) => {
  res.json(db.prepare(`SELECT COUNT(*) AS total, SUM(status = 'resolved') AS resolved,
    (SELECT COUNT(*) FROM departments) AS departments, SUM(is_demo = 1) AS demo FROM complaints`).get());
});

const admin = Router();
admin.use(requireRole('admin'));
// Keep the civic RAG index in sync with departments, categories and SLA rules after any successful admin change.
admin.use((req, res, next) => { if (req.method !== 'GET') res.on('finish', () => { if (res.statusCode < 400) { buildCivicIndex(); audit(req, `admin:${req.method} ${req.path}`); } }); next(); });
admin.get('/audit', (req, res) => res.json(auditLog({ limit: Math.min(Number(req.query.limit) || 200, 1000), action: req.query.action ? String(req.query.action).slice(0, 40) : undefined })));

// ---- AI provider configuration (admin only; keys are never returned, only masked) ----
const testHits = new Map();
const testLimit = (key) => { const t = Date.now(), w = (testHits.get(key) || []).filter((x) => t - x < 60e3); w.push(t); testHits.set(key, w); return w.length <= 10; };
admin.get('/ai-config', (_req, res) => res.json({ providers: aiConfig.getConfig() }));
admin.put('/ai-config/:provider', (req, res) => {
  const r = aiConfig.saveConfig(req.params.provider, { api_key: req.body.api_key, model: req.body.model }, req.user.id);
  if (!r.ok) throw bad(r.error, { field: r.field });
  // The knowledge base picks up a new Gemini key at once: documents waiting for embeddings are queued again.
  const kbRequeued = req.params.provider === 'gemini' && r.changed.includes('api_key') ? kb.retryAllFailed() : 0;
  audit(req, 'ai_config.update', req.params.provider, { changed: r.changed, key: r.key_masked });
  res.json({ ...r, kb_requeued: kbRequeued, providers: aiConfig.getConfig() });
});
admin.post('/ai-config/:provider/test', async (req, res) => {
  if (!aiConfig.PROVIDERS[req.params.provider]) throw bad('Unknown provider', { field: 'provider' });
  if (!testLimit(`ai:${req.params.provider}`)) return res.status(429).json({ error: 'Too many connection tests. Wait a minute.' });
  const r = await aiConfig.testConnection(req.params.provider, req.user.id);
  audit(req, 'ai_config.test', req.params.provider, { state: r.state, model: r.model });
  res.json(r);
});

// ---- Road-sector knowledge base (RAG) ----
admin.get('/kb/health', (_req, res) => res.json(kb.lastHealth()));
admin.post('/kb/health', async (req, res) => {
  if (!testLimit('kb-health')) return res.status(429).json({ error: 'Too many health checks. Wait a minute.' });
  const r = await kb.healthCheck({ testProvider: async () => {
    const t = await aiConfig.testConnection('gemini', req.user.id);
    return { status: t.state === 'connected' ? 'connected' : t.state === 'configuration_missing' ? 'not_configured' : 'failed', detail: `${t.name} · ${t.model || '—'} · ${t.state.replace(/_/g, ' ')}${t.response_ms != null ? ` · ${t.response_ms} ms` : ''}`, error: t.state === 'connected' ? undefined : `${t.explanation} ${t.message || ''}`.trim(), ms: t.response_ms };
  } });
  res.json(r);
});
admin.post('/kb/retry-failed', (_req, res) => res.json({ queued: kb.retryAllFailed() }));

admin.get('/kb/documents', (_req, res) => res.json({ documents: kb.listDocuments(), stats: kb.kbStats(), rg_folder_found: !!kb.rgFolder(), generated_at: new Date().toISOString() }));
admin.get('/kb/documents/:id/chunks', (req, res) => {
  const out = kb.documentChunks(int(req.params.id, 'id'), { page: int(req.query.page, 'page', { optional: true }), limit: Math.min(int(req.query.limit, 'limit', { optional: true }) || 50, 200), offset: int(req.query.offset, 'offset', { optional: true }) || 0 });
  if (!out.document) throw notFound();
  res.json(out);
});
admin.post('/kb/documents', pdfUpload.single('file'), (req, res) => {
  if (!req.file) throw bad('Attach a PDF', { field: 'file' });
  const r = kb.addDocument(req.file.buffer, {
    file_name: req.file.originalname.slice(0, 200),
    title: str(req.body.title, { field: 'title', min: 3, max: 300 }),
    organization: str(req.body.organization, { field: 'organization', max: 200, optional: true }),
    published: str(req.body.published, { field: 'published', max: 60, optional: true }),
    source_url: str(req.body.source_url, { field: 'source_url', max: 500, optional: true }),
    road_type: oneOf(req.body.road_type || 'all', KB_ROAD_TYPES, 'road_type'),
    category: str(req.body.category, { field: 'category', max: 60, optional: true }),
  }, req.user.id);
  res.status(r.duplicate ? 200 : 202).json(r);
});
admin.post('/kb/import-rg', (_req, res) => {
  const dir = kb.rgFolder();
  if (!dir) throw bad('The "rg folder" was not found on the Desktop. Set RG_FOLDER in backend/.env.');
  res.status(202).json({ folder: dir, results: kb.importFolder(dir) });
});
admin.post('/kb/documents/:id/retry-embeddings', (req, res) => {
  if (!kb.retryEmbeddings(int(req.params.id, 'id'))) throw notFound();
  res.status(202).json({ ok: true });
});
// Per-page extraction results; ?page=N returns that page's extracted text, ?failed=1 only unreadable pages.
admin.get('/kb/documents/:id/pages', (req, res) => {
  const id = int(req.params.id, 'id');
  if (!kb.listDocuments().some((d) => d.id === id)) throw notFound();
  const page = int(req.query.page, 'page', { optional: true });
  const out = kb.documentPages(id, { page, failedOnly: req.query.failed === '1' });
  if (page && !out) throw notFound('No such page');
  res.json(out);
});
admin.post('/kb/documents/:id/reindex', (req, res) => {
  if (!kb.reindex(int(req.params.id, 'id'), { reembed: req.body?.reembed === true })) throw notFound();
  res.status(202).json({ ok: true });
});
admin.delete('/kb/documents/:id', (req, res) => {
  if (!kb.removeDocument(int(req.params.id, 'id'))) throw notFound();
  res.json({ ok: true });
});
admin.get('/kb/search', async (req, res) => {
  res.json(await kb.retrieve({ text: str(req.query.q, { field: 'q', min: 3, max: 500 }), roadType: ROAD_TYPES.includes(req.query.road_type) ? req.query.road_type : 'unknown',
    topK: Math.min(int(req.query.k, 'k', { optional: true }) || 5, 10) }));
});

// ---- Image authenticity review ----
admin.get('/image-reviews', (req, res) => res.json(forensics.reviewQueue(['pending', 'reviewed', 'all'].includes(req.query.status) ? req.query.status : 'pending')));
admin.post('/image-reviews/:attachmentId', (req, res) => {
  const ok = forensics.reviewAssessment(req.user, int(req.params.attachmentId, 'attachmentId'), oneOf(req.body.decision, ['genuine', 'suspicious'], 'decision'), str(req.body.note, { field: 'note', max: 500, optional: true }));
  if (!ok) throw notFound();
  res.json({ ok: true });
});
admin.post('/image-reviews/:attachmentId/reassess', async (req, res) => {
  const r = await forensics.assessAttachment(int(req.params.attachmentId, 'attachmentId'));
  if (!r) throw notFound();
  res.json(r);
});

admin.get('/duplicates', (req, res) => res.json(svc.listDuplicateQueue(['pending', 'confirmed', 'dismissed'].includes(req.query.status) ? req.query.status : 'pending')));
admin.post('/duplicates/:id', (req, res) => {
  svc.reviewDuplicate(req.user, int(req.params.id, 'id'), oneOf(req.body.action, ['confirm', 'dismiss'], 'action'));
  res.json({ ok: true });
});

admin.post('/departments', (req, res) => {
  const name = str(req.body.name, { field: 'name', min: 3, max: 80 });
  const code = str(req.body.code, { field: 'code', min: 2, max: 10 }).toUpperCase();
  if (!/^[A-Z0-9]+$/.test(code)) throw bad('Code must be letters and numbers only', { field: 'code' });
  if (db.prepare('SELECT 1 FROM departments WHERE name = ? OR code = ?').get(name, code)) throw bad('A department with this name or code exists');
  const { lastInsertRowid } = db.prepare('INSERT INTO departments (name, code, description, created_at) VALUES (?, ?, ?, ?)')
    .run(name, code, str(req.body.description, { field: 'description', max: 300, optional: true }) || '', now());
  res.status(201).json(db.prepare('SELECT * FROM departments WHERE id = ?').get(lastInsertRowid));
});

admin.patch('/departments/:id', (req, res) => {
  const id = int(req.params.id, 'id');
  if (!db.prepare('SELECT 1 FROM departments WHERE id = ?').get(id)) throw notFound();
  const name = str(req.body.name, { field: 'name', min: 3, max: 80 });
  if (db.prepare('SELECT 1 FROM departments WHERE name = ? AND id != ?').get(name, id)) throw bad('A department with this name exists');
  db.prepare('UPDATE departments SET name = ?, description = ? WHERE id = ?').run(name, str(req.body.description, { field: 'description', max: 300, optional: true }) || '', id);
  res.json({ ok: true });
});

admin.post('/categories', (req, res) => {
  const name = str(req.body.name, { field: 'name', min: 3, max: 60 });
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  if (db.prepare('SELECT 1 FROM categories WHERE name = ? OR slug = ?').get(name, slug)) throw bad('Category already exists');
  db.prepare('INSERT INTO categories (name, slug, default_department_id, default_priority) VALUES (?, ?, ?, ?)')
    .run(name, slug, int(req.body.default_department_id, 'default_department_id', { optional: true }), oneOf(req.body.default_priority || 'medium', svc.PRIORITIES, 'default_priority'));
  res.status(201).json({ ok: true });
});

admin.patch('/categories/:id', (req, res) => {
  const id = int(req.params.id, 'id');
  const c = db.prepare('SELECT * FROM categories WHERE id = ?').get(id);
  if (!c) throw notFound();
  db.prepare('UPDATE categories SET default_department_id = ?, default_priority = ?, active = ? WHERE id = ?').run(
    req.body.default_department_id === undefined ? c.default_department_id : int(req.body.default_department_id, 'default_department_id', { optional: true }),
    req.body.default_priority === undefined ? c.default_priority : oneOf(req.body.default_priority, svc.PRIORITIES, 'default_priority'),
    req.body.active === undefined ? c.active : (req.body.active ? 1 : 0), id);
  res.json({ ok: true });
});

admin.get('/escalation', (_req, res) => res.json(getEscalationConfig()));
admin.put('/escalation', (req, res) => {
  const before = getEscalationConfig();
  const sweep = req.body.sweep_minutes === undefined ? before.sweep_minutes : int(req.body.sweep_minutes, 'sweep_minutes');
  if (sweep > 1440) throw bad('Sweep interval must be between 1 and 1440 minutes', { field: 'sweep_minutes' });
  const supplied = Array.isArray(req.body.levels) ? req.body.levels : [];
  const levels = before.levels.map((l) => {
    const patch = supplied.find((x) => x && Number(x.level) === l.level) || {};
    const used = patch.when_window_used === undefined ? l.when_window_used : Number(patch.when_window_used);
    if (!Number.isFinite(used) || used < 0.1 || used > 10) throw bad('Window used must be between 0.1 and 10', { field: 'when_window_used' });
    const label = patch.label === undefined ? l.label : str(patch.label, { field: 'label', min: 3, max: 120 });
    let notify = l.notify;
    if (patch.notify !== undefined) {
      if (!Array.isArray(patch.notify)) throw bad('Notify must be a list', { field: 'notify' });
      notify = [...new Set(patch.notify.map((x) => String(x)))];
      if (!notify.length || notify.some((x) => !['department', 'admin'].includes(x))) throw bad('Notify must include department and/or admin', { field: 'notify' });
    }
    return { level: l.level, when_window_used: used, label, notify };
  });
  for (let i = 1; i < levels.length; i++) if (levels[i].when_window_used <= levels[i - 1].when_window_used) throw bad('Escalation thresholds must increase by level', { field: 'when_window_used' });
  const after = saveEscalationConfig({ levels, sweep_minutes: sweep });
  audit(req, 'admin:escalation.update', 'escalation_policy', { before, after });
  res.json(after);
});

// Changing an SLA window applies to open complaints of that priority (deadline recomputed from submission time).
admin.put('/sla/:priority', (req, res) => {
  const priority = oneOf(req.params.priority, svc.PRIORITIES, 'priority');
  const hours = Number(req.body.hours);
  if (!Number.isInteger(hours) || hours < 1 || hours > 24 * 90) throw bad('Hours must be between 1 and 2160', { field: 'hours' });
  const before = db.prepare('SELECT hours FROM sla_policies WHERE priority = ?').get(priority);
  if (!before) throw notFound('SLA policy not found');
  const updated = tx(() => {
    db.prepare('UPDATE sla_policies SET hours = ? WHERE priority = ?').run(hours, priority);
    const open = db.prepare("SELECT id, created_at FROM complaints WHERE priority = ? AND status NOT IN ('resolved','rejected')").all(priority);
    for (const c of open) db.prepare('UPDATE complaints SET due_at = ? WHERE id = ?').run(svc.addHours(c.created_at, hours), c.id);
    return open.length;
  });
  audit(req, 'admin:sla.update', priority, { before, after: { hours } });
  res.json({ ok: true, updated });
});

admin.post('/districts', (req, res) => {
  const name = str(req.body.name, { field: 'name', min: 2, max: 80 });
  if (db.prepare('SELECT 1 FROM districts WHERE name = ?').get(name)) throw bad('District already exists', { field: 'name' });
  db.prepare('INSERT INTO districts (name, created_at) VALUES (?, ?)').run(name, now());
  res.status(201).json({ ok: true });
});

// District ranking (admin analytics). source=live (application records, default) or demo (the separate simulated dataset).
// Filters: category, from, to (YYYY-MM-DD). Same service and formula as the public leaderboard.
admin.get('/districts/ranking', (req, res) => {
  const source = req.query.source === 'demo' || req.query.synthetic === '1' ? 'demo' : 'live';
  const filters = { category: req.query.category ? String(req.query.category).slice(0, 80) : null, from: req.query.from, to: req.query.to };
  const r = buildRanking(source, filters);
  const withoutDistrict = source === 'demo' ? 0 : db.prepare("SELECT COUNT(*) AS n FROM complaints WHERE district_id IS NULL AND status != 'rejected'").get().n;
  const categories = source === 'demo' ? DEMO_CATEGORIES.map(([c]) => c) : [...new Set(sourceRows().map((x) => x.category).filter(Boolean))].sort();
  res.json({ ...r, source: source === 'demo' ? 'demo_dataset' : 'live_application_records', filters, categories,
    departments: departmentRanking(source, filters), without_district: withoutDistrict,
    public_source: publicSource(), live_verified: liveVerified(),
    external_data: { status: 'unavailable', note: 'Data unavailable: no verified official district-level road-maintenance performance dataset is integrated. Rankings use only the complaint records in this application.' } });
});
admin.get('/districts/history', (req, res) => {
  const source = req.query.source === 'demo' ? 'demo' : 'live';
  res.json({ district: String(req.query.district || ''), history: districtHistory(source, String(req.query.district || ''), { category: req.query.category || null }) });
});
// New random seed for the demo district dataset (still reproducible: the seed is stored).
admin.post('/districts/demo/regenerate', (req, res) => {
  const seed = regenerateDemo(req.user.id);
  audit(req, 'ranking.demo_regenerate', null, { seed });
  res.json({ ok: true, seed });
});
// Which source the public leaderboard shows. Live is refused until verified records exist.
admin.post('/districts/public-source', (req, res) => {
  const r = setPublicSource(String(req.body.source || ''), req.user.id);
  if (!r.ok) throw bad(r.error, { field: 'source' });
  audit(req, 'ranking.public_source', null, { source: r.source });
  res.json(r);
});

admin.get('/users', (_req, res) => {
  res.json(db.prepare(`SELECT u.id, u.name, u.email, u.role, u.staff_role, u.work_id, u.department_id, d.name AS department_name, u.created_at, u.is_demo
    FROM users u LEFT JOIN departments d ON d.id = u.department_id WHERE u.role IN ('admin','staff') ORDER BY u.role, u.name`).all());
});

admin.post('/users', (req, res) => {
  const name = str(req.body.name, { field: 'name', min: 2, max: 80 });
  const email = str(req.body.email, { field: 'email', max: 120 }).toLowerCase();
  if (!EMAIL.test(email)) throw bad('Enter a valid email address', { field: 'email' });
  const role = oneOf(req.body.role, ['staff', 'admin'], 'role');
  const dept = role === 'staff' ? int(req.body.department_id, 'department_id') : null;
  if (dept && !db.prepare('SELECT 1 FROM departments WHERE id = ?').get(dept)) throw bad('Department not found', { field: 'department_id' });
  if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) throw bad('An account with this email already exists', { field: 'email' });
  const staffRole = role === 'staff' ? oneOf(req.body.staff_role || 'manager', ['manager', 'worker'], 'staff_role') : null;
  const workId = staffRole === 'worker' ? str(req.body.work_id, { field: 'work_id', max: 20 }).toUpperCase() : null;
  if (workId && !/^[A-Z]{2,6}-\d{3,6}$/.test(workId)) throw bad('Work ID must look like WORK-1001', { field: 'work_id' });
  if (workId && db.prepare('SELECT 1 FROM users WHERE work_id = ?').get(workId)) throw bad('This Work ID is already in use', { field: 'work_id' });
  db.prepare('INSERT INTO users (name, email, password_hash, role, staff_role, work_id, department_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(name, email, bcrypt.hashSync(password(req.body.password), 10), role, staffRole, workId, dept, now());
  res.status(201).json({ ok: true });
});

r.use('/admin', admin);

// Notifications for the signed-in user only.
const n = Router();
n.use(requireAuth);
n.get('/', (req, res) => {
  const items = db.prepare(`SELECT n.id, n.title, n.body, n.read_at, n.created_at, c.code FROM notifications n
    LEFT JOIN complaints c ON c.id = n.complaint_id WHERE n.user_id = ? ORDER BY n.created_at DESC, n.id DESC LIMIT ?`).all(req.user.id, Math.min(Number(req.query.limit) || 50, 200));
  const unread = db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL').get(req.user.id).n;
  res.json({ items, unread });
});
n.post('/read-all', (req, res) => {
  db.prepare('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL').run(now(), req.user.id);
  res.json({ ok: true });
});
n.post('/:id/read', (req, res) => {
  db.prepare('UPDATE notifications SET read_at = COALESCE(read_at, ?) WHERE id = ? AND user_id = ?').run(now(), Number(req.params.id), req.user.id);
  res.json({ ok: true });
});
r.use('/notifications', n);

export default r;
