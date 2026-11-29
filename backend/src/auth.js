import jwt from 'jsonwebtoken';
import { config } from './config.js';
import { db } from './db.js';
import { HttpError, forbidden } from './errors.js';

const COOKIE = 'civitrace_session';
const MAX_AGE = 7 * 24 * 3600 * 1000;

export function setSession(res, user) {
  const token = jwt.sign({ sub: user.id, role: user.role }, config.jwtSecret, { expiresIn: '7d' });
  res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'strict', secure: config.production, maxAge: MAX_AGE, path: '/' });
}
export const clearSession = (res) => res.clearCookie(COOKIE, { path: '/' });

const userQuery = db.prepare(`
  SELECT u.id, u.name, u.email, u.role, u.phone, u.department_id, u.is_demo, u.created_at, d.name AS department_name, u.staff_role, u.work_id,
    u.locality, u.preferred_language,
    CASE WHEN u.avatar IS NULL THEN NULL ELSE '/api/users/' || u.id || '/avatar?v=' || substr(u.avatar, 8, 8) END AS avatar_url
  FROM users u LEFT JOIN departments d ON d.id = u.department_id WHERE u.id = ?`);
export const getUser = (id) => userQuery.get(id);

// Attaches req.user when a valid session cookie is present. Role is re-read from the DB, never trusted from the token.
export function authenticate(req, _res, next) {
  const token = req.cookies?.[COOKIE];
  if (token) {
    try {
      const { sub } = jwt.verify(token, config.jwtSecret);
      req.user = getUser(sub) || null;
    } catch { req.user = null; }
  }
  next();
}

export function requireAuth(req, _res, next) {
  if (!req.user) return next(new HttpError(401, 'Please sign in'));
  next();
}
export const requireRole = (...roles) => (req, _res, next) => {
  if (!req.user) return next(new HttpError(401, 'Please sign in'));
  if (!roles.includes(req.user.role)) return next(forbidden());
  next();
};
