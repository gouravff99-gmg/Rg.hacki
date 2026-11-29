// Road-sector knowledge base: genuine RAG over indexed PDFs (rg folder + admin uploads).
// Ingestion: PDF -> per-page text (scripts/rag/extract_pdf.py, pypdf) -> cleaning -> paragraph-aware chunks that never
// cross a page (so every passage keeps its exact page number) -> duplicate removal -> embeddings (EMBEDDING_MODEL,
// independent of the generation model) stored once in SQLite. Retrieval: BM25 (FTS5) + cosine similarity, fused with
// reciprocal-rank fusion, filtered by road type. Lives in the app's existing SQLite database; no second database.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { db, now } from '../db.js';
import { config } from '../config.js';
import { ftsQuery } from './rag.js';
import { embedTexts, embeddingsEnabled, embeddingModel, embeddingDim, AiUnavailable } from './gemini.js';

const run = promisify(execFile);
export const KB_STATUSES = ['uploaded', 'processing', 'indexed', 'failed', 'requires_review'];
export const INSUFFICIENT = 'Insufficient supporting information in the current knowledge base.';
const KB_DIR = path.join(config.dataDir, 'kb');
fs.mkdirSync(KB_DIR, { recursive: true });

db.exec(`
CREATE TABLE IF NOT EXISTS kb_documents (
  id INTEGER PRIMARY KEY,
  file_name TEXT NOT NULL,
  title TEXT NOT NULL,
  organization TEXT, published TEXT, source_url TEXT,
  road_type TEXT NOT NULL DEFAULT 'all' CHECK (road_type IN ('all','national_highway','state_road','municipal_road','rural_road')),
  category TEXT,
  sha256 TEXT NOT NULL UNIQUE,
  version INTEGER NOT NULL DEFAULT 1,
  superseded_by INTEGER REFERENCES kb_documents(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'uploaded' CHECK (status IN ('uploaded','processing','indexed','failed','requires_review')),
  stored_name TEXT NOT NULL,
  size INTEGER NOT NULL,
  page_count INTEGER, text_pages INTEGER, chunk_count INTEGER NOT NULL DEFAULT 0, embedded_count INTEGER NOT NULL DEFAULT 0,
  duplicate_chunks INTEGER NOT NULL DEFAULT 0, embedding_model TEXT, error TEXT,
  uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, indexed_at TEXT
);
CREATE TABLE IF NOT EXISTS kb_chunks (
  id INTEGER PRIMARY KEY,
  document_id INTEGER NOT NULL REFERENCES kb_documents(id) ON DELETE CASCADE,
  page INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  text TEXT NOT NULL,
  text_hash TEXT NOT NULL,
  embedding BLOB
);
CREATE INDEX IF NOT EXISTS idx_kb_chunks_doc ON kb_chunks(document_id, page);
CREATE VIRTUAL TABLE IF NOT EXISTS kb_fts USING fts5(text, chunk_id UNINDEXED);
CREATE TABLE IF NOT EXISTS kb_pages (
  document_id INTEGER NOT NULL REFERENCES kb_documents(id) ON DELETE CASCADE,
  page INTEGER NOT NULL,
  method TEXT NOT NULL,            -- text | ocr | none
  chars INTEGER NOT NULL,
  ocr_confidence REAL,
  error TEXT,
  text TEXT NOT NULL,
  PRIMARY KEY (document_id, page)
);
`);
// Pipeline stage + counters (additive columns). status keeps its CHECK constraint; the displayed state is derived below.
for (const [col, def] of [['stage', 'TEXT'], ['ocr_pages', 'INTEGER NOT NULL DEFAULT 0'], ['failed_pages', 'INTEGER NOT NULL DEFAULT 0'],
  ['failed_embeddings', 'INTEGER NOT NULL DEFAULT 0'], ['embedding_error', 'TEXT'], ['ocr_info', 'TEXT']]) {
  if (!db.prepare('PRAGMA table_info(kb_documents)').all().some((c) => c.name === col)) db.exec(`ALTER TABLE kb_documents ADD COLUMN ${col} ${def}`);
}

// ---------- chunking ----------
const CHUNK = 1200, OVERLAP = 150, MIN_PAGE_CHARS = 40;
// Legacy (Nudi/Baraha) Kannada fonts extract as Latin-1 mojibake; such lines are noise, not text.
const garbled = (line) => line.length > 8 && (line.match(/[À-ÿ§¥¸ºª®´°]/g) || []).length / line.length > 0.25;

export function chunkPages(pages) {
  const chunks = [];
  let textPages = 0;
  for (const { page, text } of pages) {
    const clean = text.split('\n').filter((l) => !garbled(l)).join('\n').trim();
    if (clean.length < MIN_PAGE_CHARS) continue;
    textPages++;
    const paras = clean.split(/\n(?=[A-Z0-9(•\-–])|\n\n/).map((p) => p.replace(/\s*\n\s*/g, ' ').trim()).filter(Boolean);
    let cur = '';
    let seq = 0;
    const flush = () => { if (cur.trim().length >= MIN_PAGE_CHARS) chunks.push({ page, seq: seq++, text: cur.trim() }); };
    for (const p of paras) {
      if (cur && cur.length + p.length + 1 > CHUNK) { flush(); cur = cur.slice(-OVERLAP).replace(/^\S*\s/, ''); }
      cur = cur ? `${cur} ${p}` : p;
      while (cur.length > CHUNK * 1.5) { // one very long paragraph: hard split on a sentence/space boundary
        const cut = Math.max(cur.lastIndexOf('. ', CHUNK), cur.lastIndexOf(' ', CHUNK));
        const at = cut > CHUNK / 2 ? cut + 1 : CHUNK;
        const head = cur.slice(0, at);
        cur = cur.slice(at - OVERLAP).replace(/^\S*\s/, '');
        if (head.trim().length >= MIN_PAGE_CHARS) chunks.push({ page, seq: seq++, text: head.trim() });
      }
    }
    flush();
  }
  return { chunks, textPages };
}

// ---------- documents ----------
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const getDoc = (id) => db.prepare('SELECT * FROM kb_documents WHERE id = ?').get(id);
const setDoc = (id, fields) => {
  const keys = Object.keys(fields);
  db.prepare(`UPDATE kb_documents SET ${keys.map((k) => `${k} = :${k}`).join(', ')}, updated_at = :updated_at WHERE id = :id`).run({ ...fields, updated_at: now(), id });
};

/**
 * Registers a PDF (bytes) and queues ingestion. Same bytes = duplicate (returns the existing row).
 * Same file_name with new bytes = new version; the old version stays for audit but is excluded from retrieval.
 */
export function addDocument(buffer, meta, userId = null) {
  if (buffer.subarray(0, 5).toString('latin1') !== '%PDF-') throw Object.assign(new Error('Only PDF documents can be indexed'), { status: 400 });
  const hash = sha(buffer);
  const existing = db.prepare('SELECT * FROM kb_documents WHERE sha256 = ?').get(hash);
  if (existing) return { document: existing, duplicate: true };
  const prev = db.prepare('SELECT id, version FROM kb_documents WHERE file_name = ? AND superseded_by IS NULL ORDER BY version DESC LIMIT 1').get(meta.file_name);
  const stored = `${hash}.pdf`;
  fs.writeFileSync(path.join(KB_DIR, stored), buffer);
  const t = now();
  const { lastInsertRowid } = db.prepare(`INSERT INTO kb_documents (file_name, title, organization, published, source_url, road_type, category, sha256, version, stored_name, size, uploaded_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(meta.file_name, meta.title, meta.organization || null, meta.published || null, meta.source_url || null,
    meta.road_type || 'all', meta.category || null, hash, prev ? prev.version + 1 : 1, stored, buffer.length, userId, t, t);
  const id = Number(lastInsertRowid);
  if (prev) db.prepare('UPDATE kb_documents SET superseded_by = ? WHERE id = ?').run(id, prev.id);
  enqueue(id);
  return { document: getDoc(id), duplicate: false };
}

// One ingestion at a time, in the background: complaint registration is never blocked by it.
let queue = Promise.resolve();
const pending = new Set();
// Several app processes can share one database (e.g. two dev servers). A document is worked on by one process at a time:
// a job first CLAIMS it atomically; a claim held by a process that is still making progress (updated within STALE_MS)
// is respected. Progress updates (setDoc) refresh updated_at, which acts as the heartbeat.
const STALE_MS = 10 * 60e3;
function claim(id, stage) {
  const t = now();
  return db.prepare(`UPDATE kb_documents SET status = 'processing', stage = :stage, updated_at = :t
    WHERE id = :id AND NOT (status = 'processing' AND updated_at > :stale)`).run({ id, stage, t, stale: new Date(Date.now() - STALE_MS).toISOString() }).changes > 0;
}

export function enqueue(id, { embedOnly = false } = {}) {
  if (pending.has(id)) return;
  pending.add(id);
  queue = queue.then(() => (embedOnly ? embedDocument(id) : ingest(id))).catch((e) => console.error('[kb] ingestion crashed', e)).finally(() => pending.delete(id));
}
/** Retry only the chunks that have no embedding yet (existing vectors are kept). */
export function retryEmbeddings(id) {
  const d = getDoc(id);
  if (!d) return false;
  if (!d.chunk_count) { enqueue(id); return true; } // nothing extracted yet: full ingestion
  enqueue(id, { embedOnly: true });
  return true;
}
export const ingestionIdle = () => queue;

let vectorCache = null; // [{ id, document_id, vec }] for active documents, rebuilt after any change
const invalidate = () => { vectorCache = null; };

export async function ingest(id) {
  const doc = getDoc(id);
  if (!doc) return;
  if (!claim(id, 'extracting')) { console.log(`[kb] document ${id} is being processed by another process; skipped`); return; }
  setDoc(id, { error: null, embedding_error: null });
  let extracted;
  try {
    const { stdout } = await run(process.env.PYTHON || 'python', ['-I', path.join(config.root, 'scripts', 'rag', 'extract_pdf.py'), path.join(KB_DIR, doc.stored_name)],
      { maxBuffer: 512 * 1024 * 1024, timeout: 10 * 60e3, windowsHide: true });
    extracted = JSON.parse(stdout);
  } catch (e) {
    setDoc(id, { status: 'failed', error: `Text extraction failed (corrupt or unreadable PDF?): ${String(e.stderr || e.message).split('\n').filter(Boolean).pop()?.slice(0, 300)}` });
    return;
  }
  // Keep what happened to every page (text layer, OCR or unreadable, with the reason) for the admin view.
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM kb_pages WHERE document_id = ?').run(id);
    const insPage = db.prepare('INSERT INTO kb_pages (document_id, page, method, chars, ocr_confidence, error, text) VALUES (?, ?, ?, ?, ?, ?, ?)');
    for (const pg of extracted.pages) insPage.run(id, pg.page, pg.method || 'text', pg.chars ?? pg.text.length, pg.ocr_confidence ?? null, pg.error ?? null, pg.text);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  const ocrPages = extracted.pages.filter((pg) => pg.method === 'ocr').length;
  const failedPages = extracted.pages.filter((pg) => pg.method === 'none').length;
  setDoc(id, { stage: 'chunking', ocr_pages: ocrPages, failed_pages: failedPages, ocr_info: JSON.stringify(extracted.ocr || null) });
  const { chunks, textPages } = chunkPages(extracted.pages.filter((pg) => pg.method !== 'none'));
  const seen = new Set();
  const unique = chunks.filter((c) => { const h = sha(c.text.toLowerCase().replace(/\W+/g, '')); c.hash = h; return !seen.has(h) && seen.add(h); });
  const noText = extracted.page_count - textPages;
  if (!unique.length) {
    setDoc(id, { status: 'failed', stage: null, page_count: extracted.page_count, text_pages: 0, chunk_count: 0, error: `No readable text: ${failedPages} page(s) without a text layer could not be OCR-processed (see the page list).` });
    return;
  }
  // Re-indexing keeps the stored vector of any chunk whose text did not change (no repeated embedding cost).
  const keep = new Map(db.prepare('SELECT text_hash, embedding FROM kb_chunks WHERE document_id = ? AND embedding IS NOT NULL').all(id).map((r) => [r.text_hash, r.embedding]));
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('DELETE FROM kb_fts WHERE chunk_id IN (SELECT id FROM kb_chunks WHERE document_id = ?)').run(id);
    db.prepare('DELETE FROM kb_chunks WHERE document_id = ?').run(id);
    const ins = db.prepare('INSERT INTO kb_chunks (document_id, page, seq, text, text_hash, embedding) VALUES (?, ?, ?, ?, ?, ?)');
    const fts = db.prepare('INSERT INTO kb_fts (text, chunk_id) VALUES (?, ?)');
    for (const c of unique) fts.run(c.text, Number(ins.run(id, c.page, c.seq, c.text, c.hash, keep.get(c.hash) ?? null).lastInsertRowid));
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); setDoc(id, { status: 'failed', error: `Storing chunks failed: ${e.message}` }); return; }
  setDoc(id, { page_count: extracted.page_count, text_pages: textPages, chunk_count: unique.length, duplicate_chunks: chunks.length - unique.length,
    embedded_count: db.prepare('SELECT COUNT(embedding) AS n FROM kb_chunks WHERE document_id = ?').get(id).n,
    error: noText ? `${failedPages} page(s) unreadable${ocrPages ? `; ${ocrPages} page(s) read with OCR` : ''}. See the page list for reasons.` : (ocrPages ? `${ocrPages} page(s) read with OCR.` : null) });
  invalidate();
  await embedDocument(id, { claimed: true });
}

/** Embeds chunks that have no vector yet. INDEXED only when every chunk has one; otherwise REQUIRES_REVIEW (keyword search still works). */
export async function embedDocument(id, { claimed = false } = {}) {
  if (!getDoc(id)) return;
  if (!claimed && !claim(id, 'embedding')) { console.log(`[kb] document ${id} is being processed by another process; skipped`); return; }
  const counts = () => db.prepare('SELECT COUNT(*) AS n, COUNT(embedding) AS e FROM kb_chunks WHERE document_id = ?').get(id);
  if (!embeddingsEnabled()) { const c = counts(); setDoc(id, { status: 'requires_review', stage: null, failed_embeddings: c.n - c.e, embedding_error: 'No embedding provider configured (GEMINI_API_KEY); keyword search only.' }); return; }
  setDoc(id, { status: 'processing', stage: 'embedding', embedding_error: null });
  const todo = db.prepare('SELECT id, text FROM kb_chunks WHERE document_id = ? AND embedding IS NULL ORDER BY id').all(id);
  const BATCH = Number(process.env.KB_EMBED_BATCH || 25);
  // Pace to the provider's per-minute limit (Gemini free tier counts each text: 100/min).
  const perMinute = Number(process.env.KB_EMBED_PER_MINUTE || 90);
  const backoff = process.env.KB_BACKOFF_MS ? Number(process.env.KB_BACKOFF_MS) : 15000;
  let failures = 0;
  for (let i = 0; i < todo.length;) {
    const batch = todo.slice(i, i + BATCH);
    try {
      const vecs = await embedTexts(batch.map((c) => c.text.slice(0, 6000)), 'RETRIEVAL_DOCUMENT');
      if (vecs.length !== batch.length) throw new Error('embedding count mismatch');
      const up = db.prepare('UPDATE kb_chunks SET embedding = ? WHERE id = ?');
      db.exec('BEGIN'); batch.forEach((c, k) => up.run(new Uint8Array(vecs[k].buffer), c.id)); db.exec('COMMIT');
      i += BATCH; failures = 0; markSync();
      setDoc(id, { embedded_count: db.prepare('SELECT COUNT(*) AS n FROM kb_chunks WHERE document_id = ? AND embedding IS NOT NULL').get(id).n });
      if (!process.env.KB_BACKOFF_MS && i < todo.length) await new Promise((r) => setTimeout(r, (batch.length * 60000) / perMinute));
    } catch (e) {
      // Permanent errors and an exhausted DAILY quota stop at once (retrying cannot help today); per-minute limits and
      // transient errors are retried with exponential backoff + jitter, honouring the provider's retry delay, at most 6 times.
      const permanent = e instanceof AiUnavailable && ['auth', 'config', 'model', 'request'].includes(e.kind);
      const daily = e.quotaScope === 'day';
      if (permanent || daily || ++failures > 6) {
        const c = counts();
        const why = daily ? (/^Daily embedding quota/.test(e.message) ? `${e.message} Use "Retry failed processing" then.` : 'Daily embedding quota exhausted; use "Retry embeddings" after the quota resets')
          : permanent ? e.message : `Gave up after repeated errors: ${e.message}`;
        setDoc(id, { status: 'requires_review', stage: null, embedded_count: c.e, failed_embeddings: c.n - c.e, embedding_error: why });
        invalidate();
        return;
      }
      const wait = Math.max(e.retryAfterMs || 0, backoff * 2 ** (failures - 1)) * (0.75 + Math.random() * 0.5);
      setDoc(id, { embedding_error: `Waiting ${Math.round(wait / 1000)} s (${e.kind || 'error'}${e.quotaScope ? `, per-${e.quotaScope} limit` : ''}); attempt ${failures}/6` });
      await new Promise((r) => setTimeout(r, wait));
    }
  }
  const total = counts();
  if (total.n > 0 && total.e === total.n) setDoc(id, { status: 'indexed', stage: null, embedded_count: total.e, failed_embeddings: 0, embedding_error: null, embedding_model: `${embeddingModel()}@${embeddingDim()}`, indexed_at: now() });
  else setDoc(id, { status: 'requires_review', stage: null, embedded_count: total.e, failed_embeddings: total.n - total.e, embedding_error: `Only ${total.e}/${total.n} chunks embedded.` });
  invalidate();
}

const markSync = () => db.prepare(`INSERT INTO app_settings (key, value, updated_at) VALUES ('kb_last_sync', ?, ?)
  ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).run(JSON.stringify(now()), now());
// Last time embeddings were stored (falls back to the newest fully indexed document, for data indexed before tracking began).
export const lastSync = () => { const r = db.prepare("SELECT value FROM app_settings WHERE key = 'kb_last_sync'").get(); return r ? JSON.parse(r.value) : db.prepare('SELECT MAX(indexed_at) AS t FROM kb_documents').get().t; };

/** Retries every active document with missing embeddings or a failed extraction; finished work is kept. */
export function retryAllFailed() {
  const docs = db.prepare(`SELECT id FROM kb_documents WHERE superseded_by IS NULL AND status != 'processing'
    AND (status = 'failed' OR chunk_count > embedded_count)`).all();
  docs.forEach((d) => retryEmbeddings(d.id));
  return docs.length;
}

export function reindex(id, { reembed = false } = {}) {
  if (!getDoc(id)) return false;
  if (reembed) db.prepare('UPDATE kb_chunks SET embedding = NULL WHERE document_id = ?').run(id);
  enqueue(id);
  return true;
}

export function removeDocument(id) {
  const doc = getDoc(id);
  if (!doc) return false;
  db.prepare('DELETE FROM kb_fts WHERE chunk_id IN (SELECT id FROM kb_chunks WHERE document_id = ?)').run(id);
  db.prepare('DELETE FROM kb_documents WHERE id = ?').run(id);
  if (!db.prepare('SELECT 1 FROM kb_documents WHERE stored_name = ?').get(doc.stored_name)) fs.rmSync(path.join(KB_DIR, doc.stored_name), { force: true });
  invalidate();
  return true;
}

/** Displayed pipeline state: UPLOADED -> EXTRACTING (incl. OCR) -> CHUNKING -> EMBEDDING -> INDEXED / OCR_REQUIRED / PARTIALLY_INDEXED / REQUIRES_REVIEW / FAILED. */
export function displayState(d) {
  if (d.status === 'processing' || d.status === 'uploaded') return ({ extracting: 'EXTRACTING', chunking: 'CHUNKING', embedding: 'EMBEDDING' }[d.stage] || 'UPLOADED');
  if (d.status === 'indexed') return d.failed_pages ? 'OCR_REQUIRED' : 'INDEXED'; // some pages still need OCR: not fully indexed
  if (d.status === 'failed') return 'FAILED';
  return d.embedded_count > 0 && d.embedded_count < d.chunk_count ? 'PARTIALLY_INDEXED' : 'REQUIRES_REVIEW';
}
export const listDocuments = () => db.prepare('SELECT * FROM kb_documents ORDER BY superseded_by IS NOT NULL, title, version DESC').all()
  .map(({ stored_name, sha256, ocr_info, ...d }) => ({ ...d, sha256: sha256.slice(0, 12), active: !d.superseded_by, display_state: displayState(d),
    pending_embeddings: Math.max(0, d.chunk_count - d.embedded_count), progress: d.chunk_count ? Math.round((100 * d.embedded_count) / d.chunk_count) : 0,
    ocr: ocr_info ? JSON.parse(ocr_info) : null }));
/** Per-page extraction results (method, OCR confidence, reason for unreadable pages); text only for one page on request. */
export function documentPages(id, { page, failedOnly } = {}) {
  if (page) return db.prepare('SELECT page, method, chars, ocr_confidence, error, text FROM kb_pages WHERE document_id = ? AND page = ?').get(id, page) || null;
  return db.prepare(`SELECT page, method, chars, ocr_confidence, error FROM kb_pages WHERE document_id = ? ${failedOnly ? "AND method = 'none'" : ''} ORDER BY page`).all(id);
}
export const documentChunks = (id, { page, limit = 50, offset = 0 } = {}) => ({
  document: listDocuments().find((d) => d.id === id) || null,
  chunks: db.prepare(`SELECT id, page, seq, text, embedding IS NOT NULL AS embedded FROM kb_chunks WHERE document_id = ? ${page ? 'AND page = ?' : ''} ORDER BY page, seq LIMIT ? OFFSET ?`)
    .all(...[id, ...(page ? [page] : []), limit, offset]).map((c) => ({ ...c, embedded: !!c.embedded })),
});

/** Seeds the knowledge base from the Desktop rg folder using src/rules/kb_sources.json. Originals are only read. */
export function importFolder(dir) {
  const manifest = JSON.parse(fs.readFileSync(path.join(config.root, 'src', 'rules', 'kb_sources.json'), 'utf8'));
  return manifest.documents.map((m) => {
    const file = path.join(dir, m.file);
    if (!fs.existsSync(file)) return { file: m.file, result: 'missing' };
    const r = addDocument(fs.readFileSync(file), { ...m, file_name: m.file });
    return { file: m.file, result: r.duplicate ? 'already_indexed' : 'queued', id: r.document.id };
  });
}
export function rgFolder() {
  if (process.env.RG_FOLDER) return path.resolve(process.env.RG_FOLDER);
  const home = process.env.USERPROFILE || process.env.HOME || '';
  return [path.join(home, 'OneDrive', 'Desktop', 'rg folder'), path.join(home, 'Desktop', 'rg folder')].find((d) => fs.existsSync(d)) || null;
}

// ---------- retrieval ----------
// Issue-specific query expansion (technical vocabulary used in the maintenance codes).
const HINTS = {
  POTHOLE: 'pothole patching repair bituminous', ROAD_CRACK: 'crack sealing cracking repair', SURFACE_DETERIORATION: 'ravelling surface deterioration patching',
  ROAD_EROSION: 'erosion washout shoulder repair drainage', DAMAGED_SHOULDER: 'shoulder edge drop maintenance', WATERLOGGING: 'drainage water stagnation side drain',
};
const ROAD_FILTER = { national_highway: ['all', 'national_highway'], state_road: ['all', 'state_road'], rural_road: ['all', 'rural_road'], municipal_road: ['all', 'municipal_road'], unknown: ['all'] };
const MIN_COSINE = () => Number(process.env.KB_MIN_SCORE || 0.6);

function vectors() {
  if (vectorCache) return vectorCache;
  vectorCache = db.prepare(`SELECT k.id, k.document_id, k.embedding FROM kb_chunks k JOIN kb_documents d ON d.id = k.document_id
    WHERE d.superseded_by IS NULL AND d.status IN ('indexed','requires_review') AND k.embedding IS NOT NULL`).all()
    .map((r) => ({ id: r.id, document_id: r.document_id, vec: new Float32Array(r.embedding.buffer, r.embedding.byteOffset, r.embedding.byteLength / 4) }));
  return vectorCache;
}

async function queryVector(q) {
  const key = `kbq:${embeddingModel()}@${embeddingDim()}:${sha(Buffer.from(q))}`;
  const hit = db.prepare('SELECT value FROM ai_cache WHERE key = ?').get(key);
  if (hit) return Float32Array.from(JSON.parse(hit.value));
  const [v] = await embedTexts([q], 'RETRIEVAL_QUERY');
  db.prepare('INSERT OR REPLACE INTO ai_cache (key, value, created_at) VALUES (?, ?, ?)').run(key, JSON.stringify(Array.from(v)), now());
  return v;
}

/**
 * Hybrid retrieval. Returns only passages that exist in the index; titles/pages come from stored rows.
 * relevance_score is the real cosine similarity when embeddings were used, else normalised BM25 (score_type says which).
 */
export async function retrieve({ text, issueType = null, roadType = 'unknown', topK = Number(process.env.KB_TOP_K || 4) }) {
  const allowed = ROAD_FILTER[roadType] || ROAD_FILTER.unknown;
  const active = db.prepare(`SELECT id, title, organization, road_type, published FROM kb_documents WHERE superseded_by IS NULL AND status IN ('indexed','requires_review')
    AND road_type IN (${allowed.map(() => '?').join(',')})`).all(...allowed);
  if (!active.length) return { retrieval_status: 'NO_DOCUMENTS', retrieved_documents: [], context_available: false, road_filter: allowed, mode: null };
  const docs = new Map(active.map((d) => [d.id, d]));
  const query = [issueType && HINTS[issueType], text].filter(Boolean).join(' ').slice(0, 1000);

  // Keyword (BM25) ranking.
  const fq = ftsQuery(query);
  const kw = fq ? db.prepare(`SELECT k.id, k.document_id, bm25(kb_fts) AS s FROM kb_fts JOIN kb_chunks k ON k.id = kb_fts.chunk_id WHERE kb_fts MATCH ? ORDER BY s LIMIT 200`).all(fq)
    .filter((r) => docs.has(r.document_id)).slice(0, 50) : [];
  // Semantic ranking (skipped, not faked, when embeddings are unavailable).
  let sem = [], mode = 'keyword', semError = null;
  if (embeddingsEnabled() && vectors().length) {
    try {
      const q = await queryVector(query);
      sem = vectors().filter((v) => docs.has(v.document_id)).map((v) => {
        let s = 0; for (let i = 0; i < q.length; i++) s += q[i] * v.vec[i];
        return { id: v.id, document_id: v.document_id, s };
      }).sort((a, b) => b.s - a.s).slice(0, 50);
      mode = 'hybrid';
    } catch (e) { semError = e.message; }
  }
  const cos = new Map(sem.map((r) => [r.id, r.s]));
  const bm = new Map(kw.map((r) => [r.id, r.s]));
  const fused = new Map();
  kw.forEach((r, i) => fused.set(r.id, (fused.get(r.id) || 0) + 1 / (60 + i)));
  sem.forEach((r, i) => fused.set(r.id, (fused.get(r.id) || 0) + 1 / (60 + i)));
  const ranked = [...fused.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id)
    // Relevance threshold: semantic score when we have it; keyword-only hits need a meaningful BM25 score.
    .filter((id) => (mode === 'hybrid' ? (cos.get(id) ?? 0) >= MIN_COSINE() : -(bm.get(id) ?? 0) >= 4))
    .slice(0, topK);
  const rows = ranked.length ? db.prepare(`SELECT id, document_id, page, text FROM kb_chunks WHERE id IN (${ranked.map(() => '?').join(',')})`).all(...ranked) : [];
  const byId = new Map(rows.map((r) => [r.id, r]));
  const out = ranked.map((id) => {
    const r = byId.get(id); const d = docs.get(r.document_id);
    const hasCos = cos.has(id);
    return {
      chunk_id: id, document_id: d.id, document_title: d.title, organization: d.organization, road_type: d.road_type, published: d.published,
      page_number: r.page, relevant_passage: r.text,
      relevance_score: Number((hasCos ? cos.get(id) : -bm.get(id) / (1 - bm.get(id))).toFixed(3)), score_type: hasCos ? 'cosine' : 'bm25_normalized',
    };
  });
  return {
    retrieval_status: out.length ? 'SUCCESS' : 'NO_RELEVANT_RESULTS', retrieved_documents: out, context_available: out.length > 0,
    road_filter: allowed, mode, ...(semError ? { semantic_error: semError } : {}),
  };
}

export function kbStats() {
  const s = db.prepare(`SELECT COUNT(*) AS documents, SUM(status = 'indexed') AS indexed, SUM(status = 'failed') AS failed, SUM(status = 'requires_review') AS requires_review,
    SUM(status IN ('uploaded','processing')) AS processing, COALESCE(SUM(chunk_count), 0) AS chunks, COALESCE(SUM(embedded_count), 0) AS embedded, COALESCE(SUM(page_count), 0) AS pages,
    COALESCE(SUM(ocr_pages), 0) AS ocr_pages, COALESCE(SUM(failed_pages), 0) AS failed_pages, COALESCE(SUM(chunk_count - embedded_count), 0) AS pending_embeddings,
    COALESCE(SUM(chunk_count > 0), 0) AS extracted_documents, COALESCE(SUM(MIN(COALESCE(failed_embeddings, 0), chunk_count - embedded_count)), 0) AS failed_chunks,
    COALESCE(SUM(status = 'indexed' AND COALESCE(failed_pages, 0) = 0), 0) AS fully_indexed
    FROM kb_documents WHERE superseded_by IS NULL`).get();
  // failed = attempted and refused (e.g. quota); pending = not attempted yet. Both are chunks without an embedding.
  return { ...s, indexed_chunks: s.embedded, pending_chunks: Math.max(0, s.pending_embeddings - s.failed_chunks), ocr_required_pages: s.failed_pages, last_sync: lastSync() };
}

/**
 * Live health check of the knowledge base: every component is exercised for real (database, documents, PDF text
 * extraction + OCR tools, full-text index, embeddings, retrieval with a test query, the AI provider). Never reports
 * healthy when a critical part fails.
 */
export async function healthCheck({ testProvider } = {}) {
  const checked_at = now();
  const c = {};
  const time = async (fn) => { const t0 = performance.now(); try { return { ...(await fn()), ms: Math.round(performance.now() - t0) }; } catch (e) { return { status: 'failed', error: String(e?.message || e).slice(0, 300), ms: Math.round(performance.now() - t0) }; } };
  c.database = await time(async () => { db.prepare('SELECT COUNT(*) AS n FROM kb_documents').get(); return { status: 'connected' }; });
  const st = kbStats();
  c.documents = { status: st.documents ? 'available' : 'empty', detail: `${st.documents} active · ${st.extracted_documents} extracted · ${st.chunks} chunks` };
  c.extraction = await time(async () => {
    const probe = "import json, os, shutil, pypdf\nd = r'C:\\Program Files\\Tesseract-OCR\\tesseract.exe'\nt = os.environ.get('TESSERACT_CMD') or shutil.which('tesseract') or (d if os.path.exists(d) else None)\nprint(json.dumps({'pypdf': pypdf.__version__, 'tesseract': t}))";
    const { stdout } = await run(process.env.PYTHON || 'python', ['-I', '-c', probe], { timeout: 20000 });
    const r = JSON.parse(stdout);
    return { status: 'available', detail: `pypdf ${r.pypdf} · OCR: ${r.tesseract ? 'Tesseract available' : 'not available (scanned pages cannot be read)'}`, ocr: !!r.tesseract };
  });
  c.index = await time(async () => {
    const fts = db.prepare('SELECT COUNT(*) AS n FROM kb_fts').get().n;
    return { status: fts > 0 ? 'available' : 'empty', detail: `${fts} chunks in the full-text index · ${st.embedded} with embeddings` };
  });
  c.embeddings = !embeddingsEnabled() ? { status: 'not_configured', detail: 'GEMINI_API_KEY is not set: keyword search only.' }
    : await time(async () => { const v = await embedTexts(['knowledge base health check'], 'RETRIEVAL_QUERY'); return { status: 'working', detail: `${embeddingModel()} returned ${v[0].length} dims` }; });
  c.retrieval = await time(async () => {
    const r = await retrieve({ text: 'pothole repair patching', roadType: 'unknown', topK: 3 });
    const top = r.retrieved_documents[0];
    return { status: r.retrieved_documents.length ? 'working' : 'failed', detail: top ? `${r.mode} search · "${top.document_title}" p. ${top.page_number}` : 'The test query returned nothing.', mode: r.mode };
  });
  c.ai_provider = testProvider ? await testProvider() : { status: 'not_checked' };
  const critical = c.database.status !== 'connected' || c.documents.status !== 'available' || c.retrieval.status !== 'working';
  const degraded = ['failed', 'not_configured'].includes(c.embeddings.status) || c.ai_provider.status === 'failed' || c.extraction.status === 'failed'
    || c.index.status !== 'available' || st.pending_embeddings > 0 || st.failed_pages > 0;
  const out = { checked_at, overall: critical ? 'failed' : degraded ? 'degraded' : 'healthy', checks: c, stats: st };
  db.prepare(`INSERT INTO app_settings (key, value, updated_at) VALUES ('kb_health_last', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).run(JSON.stringify(out), now());
  return out;
}
export const lastHealth = () => { const r = db.prepare("SELECT value FROM app_settings WHERE key = 'kb_health_last'").get(); return r ? JSON.parse(r.value) : null; };

/** After a restart, finish documents whose ingestion was interrupted. */
export function resumeIngestion() {
  // Only documents whose processing stalled (no progress for STALE_MS): a live job in another process is left alone.
  const ids = db.prepare("SELECT id FROM kb_documents WHERE status IN ('uploaded','processing') AND superseded_by IS NULL AND (status = 'uploaded' OR updated_at < ?)")
    .all(new Date(Date.now() - STALE_MS).toISOString()).map((r) => r.id);
  ids.forEach(enqueue); // ingest() reuses stored vectors, so an interrupted document is not re-embedded from scratch
  return ids.length;
}
