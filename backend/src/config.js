import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Minimal .env loader (no dependency): KEY=VALUE lines, existing env wins.
const envFile = path.join(root, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const dataDir = path.resolve(root, process.env.DATA_DIR || 'data');
fs.mkdirSync(path.join(dataDir, 'uploads'), { recursive: true });

// If no JWT_SECRET is configured, generate one once and persist it outside the repo's source.
function loadSecret() {
  if (process.env.JWT_SECRET) return process.env.JWT_SECRET;
  const f = path.join(dataDir, '.jwt-secret');
  if (!fs.existsSync(f)) fs.writeFileSync(f, crypto.randomBytes(48).toString('hex'));
  return fs.readFileSync(f, 'utf8').trim();
}

// Road-damage reference dataset (prepared by backend/scripts/dataset). Optional: features degrade gracefully without it.
function datasetDir() {
  if (process.env.DATASET_DIR) return path.resolve(process.env.DATASET_DIR);
  const home = process.env.USERPROFILE || process.env.HOME || '';
  return [path.join(home, 'OneDrive', 'Desktop'), path.join(home, 'Desktop')]
    .map((d) => path.join(d, 'CIVITRACE_Road_Damage_Dataset')).find((d) => fs.existsSync(d)) || null;
}

export const config = {
  datasetDir: datasetDir(),
  root,
  port: Number(process.env.PORT || 4000),
  dataDir,
  dbPath: process.env.DB_PATH || path.join(dataDir, 'civitrace.db'),
  uploadDir: path.join(dataDir, 'uploads'),
  jwtSecret: loadSecret(),
  maxUploadBytes: 5 * 1024 * 1024,
  maxFiles: 4,
  production: process.env.NODE_ENV === 'production',
};
