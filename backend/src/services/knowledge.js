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
`);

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
export function enqueue(id) {
  if (pending.has(id)) return;
  pending.add(id);
  queue = queue.then(() => ingest(id)).catch((e) => console.error('[kb] ingestion crashed', e)).finally(() => pending.delete(id));
}
export const ingestionIdle = () => queue;

let vectorCache = null; // [{ id, document_id, vec }] for active documents, rebuilt after any change
const invalidate = () => { vectorCache = null; };

export async function ingest(id) {
  const doc = getDoc(id);
  if (!doc) return;
  setDoc(id, { status: 'processing', error: null });
  let extracted;
  try {
    const { stdout } = await run(process.env.PYTHON || 'python', ['-I', path.join(config.root, 'scripts', 'rag', 'extract_pdf.py'), path.join(KB_DIR, doc.stored_name)],
      { maxBuffer: 512 * 1024 * 1024, timeout: 10 * 60e3, windowsHide: true });
    extracted = JSON.parse(stdout);
  } catch (e) {
    setDoc(id, { status: 'failed', error: `Text extraction failed (corrupt or unreadable PDF?): ${String(e.stderr || e.message).split('\n').filter(Boolean).pop()?.slice(0, 300)}` });
    return;
  }
  const { chunks, textPages } = chunkPages(extracted.pages);
  const seen = new Set();
  const unique = chunks.filter((c) => { const h = sha(c.text.toLowerCase().replace(/\W+/g, '')); c.hash = h; return !seen.has(h) && seen.add(h); });
  const noText = extracted.page_count - textPages;
  if (!unique.length) {
    setDoc(id, { status: 'failed', page_count: extracted.page_count, text_pages: 0, chunk_count: 0, error: 'No extractable text (scanned images). OCR is not installed, so this document cannot be indexed.' });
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
    error: noText ? `${noText} page(s) had no extractable text (images/scanned; OCR not installed) and were skipped.` : null });
  invalidate();
  await embedDocument(id);
}

/** Embeds chunks that have no vector yet. INDEXED only when every chunk has one; otherwise REQUIRES_REVIEW (keyword search still works). */
export async function embedDocument(id) {
  const doc = getDoc(id);
  const note = (msg) => [doc.error, msg].filter(Boolean).join(' ');
  if (!embeddingsEnabled()) { setDoc(id, { status: 'requires_review', error: note('No embedding provider configured (GEMINI_API_KEY); keyword search only.') }); return; }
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
      i += BATCH; failures = 0;
      setDoc(id, { embedded_count: db.prepare('SELECT COUNT(*) AS n FROM kb_chunks WHERE document_id = ? AND embedding IS NOT NULL').get(id).n });
      if (!process.env.KB_BACKOFF_MS && i < todo.length) await new Promise((r) => setTimeout(r, (batch.length * 60000) / perMinute));
    } catch (e) {
      const permanent = e instanceof AiUnavailable && ['auth', 'config', 'model', 'request'].includes(e.kind);
      // Bounded exponential backoff for rate limits/transient errors; permanent errors stop at once.
      if (permanent || ++failures > 5) { // a daily quota ends here too: status REQUIRES_REVIEW, resume later with npm run kb:ingest
        const done = db.prepare('SELECT COUNT(*) AS n FROM kb_chunks WHERE document_id = ? AND embedding IS NOT NULL').get(id).n;
        setDoc(id, { status: 'requires_review', embedded_count: done, error: note(`Embeddings incomplete (${done}/${todo.length + (doc.embedded_count || 0)}): ${e.message}. Keyword search works; re-index to retry.`) });
        invalidate();
        return;
      }
      await new Promise((r) => setTimeout(r, backoff * 2 ** (failures - 1))); // 15 s, 30 s, 1 min, 2 min, 4 min
    }
  }
  const total = db.prepare('SELECT COUNT(*) AS n, COUNT(embedding) AS e FROM kb_chunks WHERE document_id = ?').get(id);
  if (total.n > 0 && total.e === total.n) setDoc(id, { status: 'indexed', embedded_count: total.e, embedding_model: `${embeddingModel()}@${embeddingDim()}`, indexed_at: now() });
  else setDoc(id, { status: 'requires_review', embedded_count: total.e, error: note(`Only ${total.e}/${total.n} chunks embedded.`) });
  invalidate();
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

export const listDocuments = () => db.prepare('SELECT * FROM kb_documents ORDER BY superseded_by IS NOT NULL, title, version DESC').all()
  .map(({ stored_name, sha256, ...d }) => ({ ...d, sha256: sha256.slice(0, 12), active: !d.superseded_by }));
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
  return db.prepare(`SELECT COUNT(*) AS documents, SUM(status = 'indexed') AS indexed, SUM(status = 'failed') AS failed, SUM(status = 'requires_review') AS requires_review,
    SUM(status IN ('uploaded','processing')) AS processing, COALESCE(SUM(chunk_count), 0) AS chunks, COALESCE(SUM(embedded_count), 0) AS embedded, COALESCE(SUM(page_count), 0) AS pages
    FROM kb_documents WHERE superseded_by IS NULL`).get();
}

/** After a restart, finish documents whose ingestion was interrupted. */
export function resumeIngestion() {
  const ids = db.prepare("SELECT id FROM kb_documents WHERE status IN ('uploaded','processing') AND superseded_by IS NULL").all().map((r) => r.id);
  ids.forEach(enqueue); // ingest() reuses stored vectors, so an interrupted document is not re-embedded from scratch
  return ids.length;
}
