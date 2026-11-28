import { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { db } from '../db.js';
import { config } from '../config.js';
import { requireAuth, requireRole } from '../auth.js';
import { bad, str, oneOf, int, notFound } from '../errors.js';
import { upload, persistFiles, removeFiles, parseSources } from '../uploads.js';
import * as svc from '../services/complaints.js';
import { draftComplaint } from '../services/ai.js';
import { LANGUAGE_CODES } from '../services/languages.js';

const r = Router();
r.use(requireAuth);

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
  res.json(await draftComplaint({
    text: str(req.body.text, { field: 'text', min: 10, max: 4000 }),
    language,
    address: str(req.body.address, { field: 'address', max: 240, optional: true }),
    hasPin: req.body.hasPin === true,
    previous,
    feedback: previous ? str(req.body.feedback, { field: 'feedback', min: 2, max: 1000 }) : null,
  }));
});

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
  };
  if ((input.lat === null) !== (input.lng === null)) throw bad('Both latitude and longitude are required for a pin', { field: 'lat' });
  const files = persistFiles(req.files, parseSources(b.sources));
  try {
    res.status(201).json(svc.createComplaint(req.user, input, files));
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

r.post('/:code/confirm', requireRole('citizen'), (req, res) => {
  res.json(svc.confirmUnresolved(req.user, req.params.code, str(req.body.note, { field: 'note', max: 300, optional: true })));
});
r.delete('/:code/confirm', requireRole('citizen'), (req, res) => res.json(svc.withdrawConfirmation(req.user, req.params.code)));

r.post('/:code/evidence', requireRole('admin', 'staff'), upload.array('files', config.maxFiles), (req, res) => {
  svc.loadForUser(req.user, req.params.code); // authorize before touching disk
  const files = persistFiles(req.files, parseSources(req.body.sources));
  try { svc.addResolutionEvidence(req.user, req.params.code, files); } catch (e) { removeFiles(files); throw e; }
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
