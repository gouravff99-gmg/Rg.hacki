import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { db, now } from '../db.js';
import { setSession, clearSession, getUser, requireAuth } from '../auth.js';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { bad, str, oneOf, HttpError } from '../errors.js';
import { avatarUpload, persistAvatar, detectType } from '../uploads.js';
import { LANGUAGE_CODES } from '../services/languages.js';

const r = Router();
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function password(v) {
  const p = str(v, { field: 'password', min: 8, max: 128 });
  if (!/[A-Za-z]/.test(p) || !/\d/.test(p)) throw bad('Password must contain letters and numbers', { field: 'password' });
  return p;
}

// Public registration creates citizens only. Staff and admins are created by an administrator.
r.post('/register', (req, res) => {
  const name = str(req.body.name, { field: 'name', min: 2, max: 80 });
  const email = str(req.body.email, { field: 'email', max: 120 }).toLowerCase();
  if (!EMAIL.test(email)) throw bad('Enter a valid email address', { field: 'email' });
  const pw = password(req.body.password);
  const phone = str(req.body.phone, { field: 'phone', max: 20, optional: true });
  if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) throw bad('An account with this email already exists', { field: 'email' });
  const { lastInsertRowid } = db.prepare("INSERT INTO users (name, email, password_hash, role, phone, created_at) VALUES (?, ?, ?, 'citizen', ?, ?)")
    .run(name, email, bcrypt.hashSync(pw, 10), phone, now());
  const user = getUser(Number(lastInsertRowid));
  setSession(res, user);
  res.status(201).json({ user });
});

r.post('/login', (req, res) => {
  const email = str(req.body.email, { field: 'email', max: 120 });
  const pw = str(req.body.password, { field: 'password', max: 128 });
  const row = db.prepare('SELECT id, password_hash FROM users WHERE email = ?').get(email);
  if (!row || !bcrypt.compareSync(pw, row.password_hash)) throw new HttpError(401, 'Incorrect email or password');
  const user = getUser(row.id);
  setSession(res, user);
  res.json({ user });
});

r.post('/logout', (_req, res) => { clearSession(res); res.json({ ok: true }); });

r.get('/me', (req, res) => res.json({ user: req.user || null }));

// Profile update. Only these self-service fields are accepted; role, email and department are never read from the body.
r.patch('/me', requireAuth, (req, res) => {
  const name = str(req.body.name, { field: 'name', min: 2, max: 80 });
  const phone = str(req.body.phone, { field: 'phone', max: 20, optional: true });
  if (phone && !/^\+?[0-9][0-9\s-]{6,18}$/.test(phone)) throw bad('Enter a valid phone number (digits, spaces, + or -)', { field: 'phone' });
  const locality = str(req.body.locality, { field: 'locality', max: 120, optional: true });
  const language = req.body.preferred_language === undefined ? req.user.preferred_language : oneOf(req.body.preferred_language, LANGUAGE_CODES, 'preferred_language');
  let newHash = null;
  if (req.body.newPassword) { // validate everything before writing anything
    const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user.id);
    if (!bcrypt.compareSync(String(req.body.currentPassword || ''), row.password_hash)) throw bad('Current password is incorrect', { field: 'currentPassword' });
    newHash = bcrypt.hashSync(password(req.body.newPassword), 10);
  }
  db.prepare('UPDATE users SET name = ?, phone = ?, locality = ?, preferred_language = ? WHERE id = ?').run(name, phone, locality, language, req.user.id);
  if (newHash) db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(newHash, req.user.id);
  res.json({ user: getUser(req.user.id) });
});

r.post('/me/avatar', requireAuth, avatarUpload.single('avatar'), (req, res) => {
  const stored = persistAvatar(req.file);
  const prev = db.prepare('SELECT avatar FROM users WHERE id = ?').get(req.user.id).avatar;
  db.prepare('UPDATE users SET avatar = ? WHERE id = ?').run(stored, req.user.id);
  if (prev) fs.rmSync(path.join(config.uploadDir, prev), { force: true });
  res.json({ user: getUser(req.user.id) });
});

r.delete('/me/avatar', requireAuth, (req, res) => {
  const prev = db.prepare('SELECT avatar FROM users WHERE id = ?').get(req.user.id).avatar;
  db.prepare('UPDATE users SET avatar = NULL WHERE id = ?').run(req.user.id);
  if (prev) fs.rmSync(path.join(config.uploadDir, prev), { force: true });
  res.json({ user: getUser(req.user.id) });
});

export default r;

// Avatar images: visible to the owner and administrators only.
export const avatars = Router();
avatars.get('/:id/avatar', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  if (req.user.id !== id && req.user.role !== 'admin') throw new HttpError(404, 'Not found');
  const row = db.prepare('SELECT avatar FROM users WHERE id = ?').get(id);
  const file = row?.avatar && path.join(config.uploadDir, row.avatar);
  if (!file || !fs.existsSync(file)) throw new HttpError(404, 'Not found');
  res.setHeader('Content-Type', detectType(fs.readFileSync(file)).mime);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, max-age=86400');
  fs.createReadStream(file).pipe(res);
});
export { password, EMAIL };
