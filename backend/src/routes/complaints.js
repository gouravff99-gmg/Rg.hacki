import { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { db } from '../db.js';
import { config } from '../config.js';
import { requireAuth, requireRole } from '../auth.js';
import { bad, str, oneOf, int, notFound } from '../errors.js';
import { upload, persistFiles, removeFiles } from '../uploads.js';
import * as svc from '../services/complaints.js';

const r = Router();
r.use(requireAuth);

const coord = (v, field, lim) => {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || Math.abs(n) > lim) throw bad(`${field} is invalid`, { field });
  return n;
};

r.get('/', (req, res) => res.json(svc.listComplaints(req.user, req.query)));

r.post('/', requireRole('citizen'), upload.array('files', config.maxFiles), (req, res) => {
  const b = req.body;
  const input = {
    title: str(b.title, { field: 'title', min: 8, max: 120 }),
    description: str(b.description, { field: 'description', min: 20, max: 4000 }),
    category_id: int(b.category_id, 'category_id'),
    address: str(b.address, { field: 'address', min: 3, max: 240 }),
    lat: coord(b.lat, 'lat', 90),
    lng: coord(b.lng, 'lng', 180),
  };
  if ((input.lat === null) !== (input.lng === null)) throw bad('Both latitude and longitude are required for a pin', { field: 'lat' });
  const files = persistFiles(req.files);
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

r.post('/:code/evidence', requireRole('admin', 'staff'), upload.array('files', config.maxFiles), (req, res) => {
  svc.loadForUser(req.user, req.params.code); // authorize before touching disk
  const files = persistFiles(req.files);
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
