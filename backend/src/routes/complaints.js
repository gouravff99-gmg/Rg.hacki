import { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { db } from '../db.js';
import { config } from '../config.js';
import { requireAuth, requireRole } from '../auth.js';
import { bad, str, oneOf, int, notFound } from '../errors.js';
import { upload, persistFiles, removeFiles, parseSources } from '../uploads.js';
import * as svc from '../services/complaints.js';
import { draftComplaint, draftAnalysis, reevaluateDraft } from '../services/ai.js';
import { ROAD_TYPES } from '../services/rules.js';
import * as field from '../services/fieldwork.js';
import { classifyRoadImage, storedVision, DAMAGE_CATEGORIES } from '../services/vision.js';
import { AiUnavailable } from '../services/gemini.js';
import { reverseGeocode } from '../services/geocode.js';
import { transcribe, detectAudio } from '../services/transcribe.js';
import { assessPending } from '../services/forensics.js';
import multer from 'multer';
import { detectType } from '../uploads.js';

const imageUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } });
import { LANGUAGE_CODES } from '../services/languages.js';
import { audit } from '../services/audit.js';

const r = Router();
r.use(requireAuth);
// Audit every successful state change on complaints (AI helpers that change nothing are not logged).
const NOT_AUDITED = ['/draft', '/analyze-image', '/geocode', '/similar'];
r.use((req, res, next) => {
  if (req.method !== 'GET' && !NOT_AUDITED.some((p) => req.path.startsWith(p))) {
    res.on('finish', () => { if (res.statusCode < 400) audit(req, `complaint:${req.method === 'DELETE' ? 'delete:' : ''}${req.path.split('/').slice(2).join('/') || 'create'}`, req.path.split('/')[1] || null); });
  }
  next();
});

const coord = (v, field, lim) => {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || Math.abs(n) > lim) throw bad(`${field} is invalid`, { field });
  return n;
};

r.get('/', (req, res) => res.json(svc.listComplaints(req.user, req.query)));

// Public, privacy-reduced view of nearby reports so citizens can confirm "still broken".
r.get('/community', (req, res) => res.json(svc.communityComplaints(req.user, req.query)));

r.post('/similar', requireRole('citizen'), (req, res) => {
  res.json(svc.similarComplaints(req.user, {
    title: str(req.body.title, { field: 'title', max: 200 }),
    description: str(req.body.description, { field: 'description', max: 4000 }),
    category_id: int(req.body.category_id, 'category_id'),
    lat: coord(req.body.lat, 'lat', 90),
    lng: coord(req.body.lng, 'lng', 180),
  }));
});

// AI-assisted drafting. Returns a proposal only; nothing is saved. Simple per-user rate limit protects the paid API.
const draftHits = new Map();
r.post('/draft', requireRole('citizen'), async (req, res) => {
  const t = Date.now();
  const recent = (draftHits.get(req.user.id) || []).filter((x) => t - x < 10 * 60e3);
  if (recent.length >= 20) throw bad('Too many drafting requests. Please wait a few minutes or use the form.');
  draftHits.set(req.user.id, [...recent, t]);
  const language = oneOf(req.body.language || 'en', LANGUAGE_CODES, 'language');
  const previous = req.body.previous && typeof req.body.previous === 'object' ? req.body.previous : null;
  const img = req.body.image && typeof req.body.image === 'object' ? req.body.image : null;
  res.json(await draftComplaint({
    text: str(req.body.text, { field: 'text', min: 10, max: 4000 }),
    language,
    road_type: req.body.road_type ? oneOf(req.body.road_type, ROAD_TYPES, 'road_type') : 'unknown',
    vision: storedVision(req.body.analysis_id), // the server's own earlier result, never client-supplied labels
    photo_attached: req.body.photo_attached === true,
    address: str(req.body.address, { field: 'address', max: 240, optional: true }),
    hasPin: req.body.hasPin === true,
    image: img && DAMAGE_CATEGORIES.includes(img.damage_category) ? { damage_category: img.damage_category, explanation: str(img.explanation, { field: 'image', max: 500, optional: true }) } : null,
    previous,
    feedback: previous ? str(req.body.feedback, { field: 'feedback', min: 2, max: 1000 }) : null,
  }, req.user.id));
});

// Citizen corrected road type / damage type in the review: Rule Engine only, no AI call.
r.post('/draft/:id/rules', requireRole('citizen'), (req, res) => {
  const out = reevaluateDraft(req.params.id, req.user.id, {
    road_type: req.body.road_type ? oneOf(req.body.road_type, ROAD_TYPES, 'road_type') : 'unknown',
    damage_category: req.body.damage_category === undefined ? undefined : (req.body.damage_category ? oneOf(req.body.damage_category, DAMAGE_CATEGORIES, 'damage_category') : null),
  });
  if (!out) throw notFound('This draft has expired. Please run the assistant again.');
  res.json(out);
});

// Road-damage photo analysis (Gemini Vision) + labelled dataset references. Nothing is stored.
r.post('/analyze-image', requireRole('citizen'), imageUpload.single('image'), async (req, res) => {
  const t = Date.now();
  const recent = (draftHits.get(`img${req.user.id}`) || []).filter((x) => t - x < 10 * 60e3);
  if (recent.length >= 20) throw bad('Too many image analyses. Please wait a few minutes.');
  draftHits.set(`img${req.user.id}`, [...recent, t]);
  if (!req.file) throw bad('Attach a photo', { field: 'image' });
  const type = detectType(req.file.buffer);
  if (!type || !type.mime.startsWith('image/')) throw bad('Only JPG, PNG or WEBP photos can be analysed', { field: 'image' });
  try {
    res.json(await classifyRoadImage(req.file.buffer, type.mime, { width: Number(req.body.width) || null, height: Number(req.body.height) || null }));
  } catch (e) {
    if (e instanceof AiUnavailable) return res.status(503).json({ error: e.message, kind: e.kind });
    throw e;
  }
});

// Voice fallback: transcribe a short recorded clip (used when the browser's own speech service is unavailable, e.g. Brave).
const audioUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024, files: 1 } });
r.post('/transcribe', audioUpload.single('audio'), async (req, res) => {
  const t = Date.now();
  const recent = (draftHits.get(`voice${req.user.id}`) || []).filter((x) => t - x < 10 * 60e3);
  if (recent.length >= 30) throw bad('Too many voice requests. Please wait a few minutes or type instead.');
  draftHits.set(`voice${req.user.id}`, [...recent, t]);
  if (!req.file) throw bad('Attach a recording', { field: 'audio' });
  const mime = detectAudio(req.file.buffer);
  if (!mime) throw bad('Unsupported audio format. Use the in-app recorder.', { field: 'audio' });
  const language = oneOf(req.body.language || 'en', LANGUAGE_CODES, 'language');
  try {
    res.json(await transcribe(req.file.buffer, mime, language));
  } catch (e) {
    if (e instanceof AiUnavailable) return res.status(503).json({ error: e.message, kind: e.kind });
    throw e;
  }
});

r.post('/geocode', (req, res, next) => reverseGeocode(Number(req.body.lat), Number(req.body.lng)).then((x) => res.json(x)).catch(next));

r.post('/', requireRole('citizen'), upload.array('files', config.maxFiles), (req, res) => {
  const b = req.body;
  const input = {
    title: str(b.title, { field: 'title', min: 8, max: 120 }),
    description: str(b.description, { field: 'description', min: 20, max: 4000 }),
    category_id: int(b.category_id, 'category_id'),
    address: str(b.address, { field: 'address', min: 3, max: 240 }),
    lat: coord(b.lat, 'lat', 90),
    lng: coord(b.lng, 'lng', 180),
    district_id: int(b.district_id, 'district_id', { optional: true }),
    original_text: str(b.original_text, { field: 'original_text', max: 4000, optional: true }),
    input_language: b.input_language ? oneOf(b.input_language, LANGUAGE_CODES, 'input_language') : null,
    ai_assisted: b.ai_assisted === 'true',
    suggested_department_id: int(b.suggested_department_id, 'suggested_department_id', { optional: true }),
    suggested_priority: b.suggested_priority ? oneOf(b.suggested_priority, svc.PRIORITIES, 'suggested_priority') : null,
    damage_category: b.damage_category ? oneOf(b.damage_category, DAMAGE_CATEGORIES, 'damage_category') : null,
    place: str(b.place, { field: 'place', max: 120, optional: true }),
    road_type: b.road_type ? oneOf(b.road_type, ROAD_TYPES, 'road_type') : null,
    locality: str(b.locality, { field: 'locality', max: 120, optional: true }),
    town: str(b.town, { field: 'town', max: 120, optional: true }),
    taluk: str(b.taluk, { field: 'taluk', max: 120, optional: true }),
    state: str(b.state, { field: 'state', max: 80, optional: true }),
    pincode: b.pincode ? (/^\d{6}$/.test(String(b.pincode).trim()) ? String(b.pincode).trim() : (() => { throw bad('PIN code must be 6 digits', { field: 'pincode' }); })()) : null,
    landmark: str(b.landmark, { field: 'landmark', max: 160, optional: true }),
    severity: b.severity ? oneOf(b.severity, ['low', 'moderate', 'high', 'not_assessable'], 'severity') : null,
    safety_risk: str(b.safety_risk, { field: 'safety_risk', max: 300, optional: true }),
    department_feedback: str(b.department_feedback, { field: 'department_feedback', max: 300, optional: true }),
    ai_analysis: b.draft_id ? draftAnalysis(b.draft_id, req.user.id) : null,
  };
  if (b.draft_id && !input.ai_analysis) throw bad('The AI analysis for this draft has expired. Please run the assistant again or use the form.', { field: 'draft_id' });
  if ((input.lat === null) !== (input.lng === null)) throw bad('Both latitude and longitude are required for a pin', { field: 'lat' });
  const files = persistFiles(req.files, parseSources(b.sources));
  try {
    const out = svc.createComplaint(req.user, input, files);
    assessPending(out.id); // image authenticity checks run in the background; never delay or block submission
    res.status(201).json(out);
  } catch (e) {
    removeFiles(files); // keep disk consistent with DB on failure
    throw e;
  }
});

r.get('/:code', (req, res) => res.json(svc.getDetail(req.user, req.params.code)));

r.post('/:code/assign', requireRole('admin'), (req, res) => {
  svc.assignDepartment(req.user, req.params.code, int(req.body.department_id, 'department_id'), str(req.body.note, { field: 'note', max: 1000, optional: true }));
  res.json(svc.getDetail(req.user, req.params.code));
});

r.post('/:code/priority', requireRole('admin'), (req, res) => {
  svc.setPriority(req.user, req.params.code, oneOf(req.body.priority, svc.PRIORITIES, 'priority'));
  res.json(svc.getDetail(req.user, req.params.code));
});

r.post('/:code/status', requireRole('admin', 'staff'), (req, res) => {
  svc.changeStatus(req.user, req.params.code, oneOf(req.body.status, svc.STATUSES, 'status'), str(req.body.message, { field: 'message', max: 1000, optional: true }));
  res.json(svc.getDetail(req.user, req.params.code));
});

r.post('/:code/notes', (req, res) => {
  svc.addNote(req.user, req.params.code, {
    type: oneOf(req.body.type, ['note', 'clarification', 'comment'], 'type'),
    message: str(req.body.message, { field: 'message', min: 2, max: 1000 }),
    shared: req.body.shared === true,
  });
  res.json(svc.getDetail(req.user, req.params.code));
});

r.post('/:code/district', requireRole('admin'), (req, res) => {
  svc.setDistrict(req.user, req.params.code, int(req.body.district_id, 'district_id', { optional: true }));
  res.json(svc.getDetail(req.user, req.params.code));
});

// ---- Field work ----
r.post('/:code/workers', requireRole('admin', 'staff'), (req, res) => {
  const ids = Array.isArray(req.body.worker_ids) ? req.body.worker_ids : [];
  field.assignWorkers(req.user, req.params.code, ids, str(req.body.instructions, { field: 'instructions', max: 1000, optional: true }));
  res.json(svc.getDetail(req.user, req.params.code));
});
r.post('/:code/workers/:workerId/remove', requireRole('admin', 'staff'), (req, res) => {
  field.removeWorker(req.user, req.params.code, int(req.params.workerId, 'workerId'), str(req.body.reason, { field: 'reason', max: 500, optional: true }));
  res.json(svc.getDetail(req.user, req.params.code));
});
r.post('/:code/work/complete', requireRole('staff'), upload.array('files', config.maxFiles), (req, res) => {
  svc.loadForUser(req.user, req.params.code); // authorize before touching disk
  const description = str(req.body.description, { field: 'description', min: 10, max: 2000 });
  const remarks = str(req.body.remarks, { field: 'remarks', max: 1000, optional: true });
  const files = persistFiles(req.files, parseSources(req.body.sources));
  try { field.submitCompletion(req.user, req.params.code, { description, remarks, phases: parseSources(req.body.phases) }, files); } catch (e) { removeFiles(files); throw e; }
  assessPending(svc.loadForUser(req.user, req.params.code).id);
  res.json(svc.getDetail(req.user, req.params.code));
});
r.post('/:code/work/:action', requireRole('staff'), (req, res) => {
  field.workerAction(req.user, req.params.code, oneOf(req.params.action, ['accept', 'start', 'request_reassignment'], 'action'), str(req.body.note, { field: 'note', max: 500, optional: true }));
  res.json(svc.getDetail(req.user, req.params.code));
});
r.post('/:code/verify', requireRole('admin', 'staff'), (req, res) => {
  field.verifyCompletion(req.user, req.params.code, oneOf(req.body.decision, ['approve', 'rework', 'more_photos'], 'decision'), str(req.body.note, { field: 'note', max: 1000, optional: true }));
  res.json(svc.getDetail(req.user, req.params.code));
});

r.post('/:code/confirm', requireRole('citizen'), (req, res) => {
  res.json(svc.confirmUnresolved(req.user, req.params.code, str(req.body.note, { field: 'note', max: 300, optional: true })));
});
r.delete('/:code/confirm', requireRole('citizen'), (req, res) => res.json(svc.withdrawConfirmation(req.user, req.params.code)));
r.post('/:code/confirm-resolved', requireRole('citizen'), (req, res) => { svc.confirmResolved(req.user, req.params.code); res.json(svc.getDetail(req.user, req.params.code)); });

r.post('/:code/evidence', requireRole('admin', 'staff'), upload.array('files', config.maxFiles), (req, res) => {
  svc.loadForUser(req.user, req.params.code); // authorize before touching disk
  const files = persistFiles(req.files, parseSources(req.body.sources));
  try { svc.addResolutionEvidence(req.user, req.params.code, files); } catch (e) { removeFiles(files); throw e; }
  assessPending(svc.loadForUser(req.user, req.params.code).id);
  res.json(svc.getDetail(req.user, req.params.code));
});

export default r;

// Attachment download, authorized through the parent complaint's scope.
export const attachments = Router();
attachments.get('/:id', requireAuth, (req, res) => {
  const a = db.prepare('SELECT a.*, c.code FROM attachments a JOIN complaints c ON c.id = a.complaint_id WHERE a.id = ?').get(Number(req.params.id));
  if (!a) throw notFound();
  svc.loadForUser(req.user, a.code);
  const file = path.join(config.uploadDir, a.stored_name);
  if (!fs.existsSync(file)) throw notFound('File missing');
  res.setHeader('Content-Type', a.mime);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', `${a.mime === 'application/pdf' ? 'attachment' : 'inline'}; filename="${a.original_name.replace(/"/g, '')}"`);
  res.setHeader('Cache-Control', 'private, max-age=3600');
  fs.createReadStream(file).pipe(res);
});
