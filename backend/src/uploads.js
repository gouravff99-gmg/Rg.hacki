import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import multer from 'multer';
import { config } from './config.js';
import { bad } from './errors.js';

// Type is decided by magic bytes, never by the client's extension or mime header.
const SIGNATURES = [
  { mime: 'image/jpeg', ext: 'jpg', test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mime: 'image/png', ext: 'png', test: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { mime: 'image/webp', ext: 'webp', test: (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP' },
  { mime: 'application/pdf', ext: 'pdf', test: (b) => b.subarray(0, 5).toString('latin1') === '%PDF-' },
];
export const detectType = (buf) => SIGNATURES.find((s) => buf.length >= 12 && s.test(buf)) || null;

export const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.maxUploadBytes, files: config.maxFiles, fields: 40 }, // a full complaint form sends ~30 text fields
});

const safeName = (n) => path.basename(String(n)).replace(/[^\w.\- ]+/g, '_').slice(0, 120) || 'file';

/**
 * Validates multer memory files and writes them to disk with random names. Returns attachment rows.
 * sources[i] is the client-declared capture method ('camera' | 'upload') for files[i]; it is context only, not proof of authenticity.
 */
export function persistFiles(files = [], sources = []) {
  const prepared = files.map((f) => {
    const type = detectType(f.buffer);
    if (!type) throw bad(`"${safeName(f.originalname)}" is not an allowed file type. Use JPG, PNG, WEBP or PDF.`, { field: 'files' });
    return { f, type };
  });
  return prepared.map(({ f, type }, i) => {
    const stored = `${crypto.randomUUID()}.${type.ext}`;
    fs.writeFileSync(path.join(config.uploadDir, stored), f.buffer, { flag: 'wx' });
    return { stored_name: stored, original_name: safeName(f.originalname), mime: type.mime, size: f.size, source: sources[i] === 'camera' && type.mime.startsWith('image/') ? 'camera' : 'upload' };
  });
}

export const parseSources = (v) => { try { const a = JSON.parse(v || '[]'); return Array.isArray(a) ? a : []; } catch { return []; } };

export const avatarUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024, files: 1 } });

/** Avatar: images only (by content), max 2 MB. Returns stored filename. */
export function persistAvatar(file) {
  if (!file) throw bad('Choose an image', { field: 'avatar' });
  const type = detectType(file.buffer);
  if (!type || !type.mime.startsWith('image/')) throw bad('Profile photo must be a JPG, PNG or WEBP image', { field: 'avatar' });
  const stored = `avatar-${crypto.randomUUID()}.${type.ext}`;
  fs.writeFileSync(path.join(config.uploadDir, stored), file.buffer, { flag: 'wx' });
  return stored;
}

export function removeFiles(rows) {
  for (const r of rows) fs.rmSync(path.join(config.uploadDir, r.stored_name), { force: true });
}

// Converts multer errors into friendly 400s.
export function uploadErrors(err, _req, _res, next) {
  if (err instanceof multer.MulterError) {
    const msg = err.code === 'LIMIT_FILE_SIZE' ? (err.field === 'avatar' ? 'Profile photo must be 2 MB or smaller' : `Each file must be ${config.maxUploadBytes / 1024 / 1024} MB or smaller`)
      : err.code === 'LIMIT_FILE_COUNT' ? `At most ${config.maxFiles} files are allowed` : err.message;
    return next(bad(msg, { field: 'files' }));
  }
  next(err);
}
