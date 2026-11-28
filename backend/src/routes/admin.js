import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { db, now } from '../db.js';
import { requireAuth, requireRole } from '../auth.js';
import { bad, str, int, oneOf, notFound } from '../errors.js';
import { password, EMAIL } from './auth.js';
import * as svc from '../services/complaints.js';
import { rankDistricts, syntheticRows, METHODOLOGY, MIN_COMPLAINTS } from '../services/ranking.js';
import { LANGUAGES } from '../services/languages.js';
import { aiEnabled } from '../services/ai.js';

const r = Router();

// Reference data (categories, departments, SLA) is readable by any signed-in user.
r.get('/meta', requireAuth, (_req, res) => {
  res.json({
    categories: db.prepare('SELECT c.*, d.name AS default_department_name FROM categories c LEFT JOIN departments d ON d.id = c.default_department_id ORDER BY c.name').all(),
    departments: db.prepare(`SELECT d.*, (SELECT COUNT(*) FROM users u WHERE u.department_id = d.id AND u.role = 'staff') AS staff_count,
      (SELECT COUNT(*) FROM complaints c WHERE c.department_id = d.id AND c.status NOT IN ('resolved','rejected')) AS open_count FROM departments d ORDER BY d.name`).all(),
    sla: db.prepare("SELECT * FROM sla_policies ORDER BY CASE priority WHEN 'critical' THEN 1 WHEN 'high' THEN 2 WHEN 'medium' THEN 3 ELSE 4 END").all(),
    statuses: svc.STATUSES.map((s) => ({ key: s, label: svc.STATUS_LABEL[s] })),
    priorities: svc.PRIORITIES,
    districts: db.prepare('SELECT id, name FROM districts ORDER BY name').all(),
    languages: LANGUAGES,
    ai_engine: aiEnabled() ? 'claude' : 'local',
  });
});

r.get('/stats', requireAuth, (req, res) => res.json(svc.stats(req.user)));
r.get('/map/heat', requireAuth, (req, res) => res.json(svc.heatmap(req.user, req.query)));

// Public, honest platform counters for the landing page (no personal data).
r.get('/public/stats', (_req, res) => {
  res.json(db.prepare(`SELECT COUNT(*) AS total, SUM(status = 'resolved') AS resolved,
    (SELECT COUNT(*) FROM departments) AS departments, SUM(is_demo = 1) AS demo FROM complaints`).get());
});

const admin = Router();
admin.use(requireRole('admin'));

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

// Changing an SLA window applies to open complaints of that priority (deadline recomputed from submission time).
admin.put('/sla/:priority', (req, res) => {
  const priority = oneOf(req.params.priority, svc.PRIORITIES, 'priority');
  const hours = Number(req.body.hours);
  if (!Number.isInteger(hours) || hours < 1 || hours > 24 * 90) throw bad('Hours must be between 1 and 2160', { field: 'hours' });
  db.prepare('UPDATE sla_policies SET hours = ? WHERE priority = ?').run(hours, priority);
  const open = db.prepare("SELECT id, created_at FROM complaints WHERE priority = ? AND status NOT IN ('resolved','rejected')").all(priority);
  for (const c of open) db.prepare('UPDATE complaints SET due_at = ? WHERE id = ?').run(svc.addHours(c.created_at, hours), c.id);
  res.json({ ok: true, updated: open.length });
});

admin.post('/districts', (req, res) => {
  const name = str(req.body.name, { field: 'name', min: 2, max: 80 });
  if (db.prepare('SELECT 1 FROM districts WHERE name = ?').get(name)) throw bad('District already exists', { field: 'name' });
  db.prepare('INSERT INTO districts (name, created_at) VALUES (?, ?)').run(name, now());
  res.status(201).json({ ok: true });
});

// District ranking from real data, or (synthetic=1) a clearly flagged synthetic preview that is never stored.
admin.get('/districts/ranking', (req, res) => {
  const synthetic = req.query.synthetic === '1';
  const rows = synthetic
    ? syntheticRows(db.prepare('SELECT id, name FROM districts ORDER BY name').all())
    : db.prepare(`SELECT c.district_id, dist.name AS district_name, c.status, c.created_at, c.resolved_at, c.due_at,
        (SELECT COUNT(*) FROM complaint_confirmations cc WHERE cc.complaint_id = c.id) AS confirmations
        FROM complaints c JOIN districts dist ON dist.id = c.district_id`).all();
  const withoutDistrict = synthetic ? 0 : db.prepare("SELECT COUNT(*) AS n FROM complaints WHERE district_id IS NULL AND status != 'rejected'").get().n;
  res.json({ synthetic, min_complaints: MIN_COMPLAINTS, methodology: METHODOLOGY, without_district: withoutDistrict, districts: rankDistricts(rows) });
});

admin.get('/users', (_req, res) => {
  res.json(db.prepare(`SELECT u.id, u.name, u.email, u.role, u.department_id, d.name AS department_name, u.created_at, u.is_demo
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
  db.prepare('INSERT INTO users (name, email, password_hash, role, department_id, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(name, email, bcrypt.hashSync(password(req.body.password), 10), role, dept, now());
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
