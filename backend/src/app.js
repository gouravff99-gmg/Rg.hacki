import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import cookieParser from 'cookie-parser';
import { config } from './config.js';
import { authenticate } from './auth.js';
import { HttpError } from './errors.js';
import { uploadErrors } from './uploads.js';
import authRoutes, { avatars } from './routes/auth.js';
import complaintRoutes, { attachments } from './routes/complaints.js';
import adminRoutes from './routes/admin.js';
import { publicRoutes } from './routes/public.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    next();
  });
  // General API rate limit per client IP (fixed 1-minute window, in memory). Specific endpoints add stricter limits.
  const limit = Number(process.env.RATE_LIMIT_PER_MIN || 600);
  const hits = new Map();
  app.use('/api', (req, res, next) => {
    const t = Date.now(), key = req.ip;
    const w = hits.get(key);
    if (!w || t - w.start > 60e3) { hits.set(key, { start: t, n: 1 }); if (hits.size > 10000) hits.clear(); return next(); }
    if (++w.n > limit) { res.setHeader('Retry-After', String(Math.ceil((w.start + 60e3 - t) / 1000))); return res.status(429).json({ error: 'Too many requests. Please slow down and try again in a minute.' }); }
    next();
  });
  app.use('/api', authenticate);
  app.get('/api/health', (_req, res) => res.json({ ok: true }));
  app.use('/api/public', publicRoutes);
  app.use('/api/auth', authRoutes);
  app.use('/api/complaints', complaintRoutes);
  app.use('/api/attachments', attachments);
  app.use('/api/users', avatars);
  app.use('/api', adminRoutes);
  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Endpoint not found')));
  app.use(uploadErrors);
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    const status = err.status || (err.type === 'entity.parse.failed' ? 400 : 500);
    if (status >= 500) console.error(err);
    res.status(status).json({ error: status >= 500 ? 'Something went wrong on our side' : err.message, details: err.details });
  });

  // Production: serve the built frontend.
  const dist = path.join(config.root, '..', 'frontend', 'dist');
  if (fs.existsSync(dist)) {
    app.use(express.static(dist));
    app.get(/^\/(?!api\/).*/, (_req, res) => res.sendFile(path.join(dist, 'index.html')));
  }
  return app;
}
