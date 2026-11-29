// Retrieval for complaint drafting and road-damage references.
// Two SQLite FTS5 (BM25) indexes: civic knowledge rebuilt from the live database (departments, categories, SLA,
// workflow rules) and the prepared RDD2022 road-damage index on disk. Hybrid = metadata filters + BM25 keyword search
// + TF-IDF re-ranking. There are no learned embeddings; images are understood by Gemini, not by this index.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { db } from '../db.js';
import { config } from '../config.js';
import { tokenize } from './duplicates.js';

const WORKFLOW_DOCS = [
  ['workflow_lifecycle', 'Complaint lifecycle', 'Complaints move Submitted → Under Review → Assigned (department) → In Progress → Resolved, or Rejected. Administrators assign the department and the final priority. Citizens confirm the suggested department before submitting; the administrator makes the final assignment.'],
  ['workflow_field', 'Field work and verification', 'For field work the department manager assigns one or more field workers. Workers accept, start work on site and submit a completion report with new photographs. The complaint is resolved only after the department manager or an administrator verifies the completion evidence; rework can be requested.'],
  ['workflow_priority', 'Priority rules', 'Critical: immediate risk to life or safety. High: serious disruption or a hazard (e.g. a deep pothole on a busy road). Medium: ordinary problems. Low: minor inconvenience. Priority sets the SLA deadline.'],
  ['workflow_evidence', 'Evidence rules', 'Photos help officials act faster. A photo does not prove the exact location, ownership of the road, the cause of the damage, or that an official inspection or repair happened.'],
];

let civic = null;
/** (Re)build the civic knowledge index from current database rows. Cheap; called lazily and after config changes. */
export function buildCivicIndex() {
  const idx = new DatabaseSync(':memory:');
  idx.exec(`CREATE TABLE docs (rowid INTEGER PRIMARY KEY, id TEXT, kind TEXT, category TEXT, title TEXT, text TEXT, ref_id INTEGER);
    CREATE VIRTUAL TABLE docs_fts USING fts5(title, text, category, content='docs', content_rowid='rowid');`);
  const ins = idx.prepare('INSERT INTO docs (id, kind, category, title, text, ref_id) VALUES (?, ?, ?, ?, ?, ?)');
  const sla = Object.fromEntries(db.prepare('SELECT priority, hours FROM sla_policies').all().map((r) => [r.priority, r.hours]));
  for (const d of db.prepare('SELECT * FROM departments').all()) {
    const cats = db.prepare('SELECT name FROM categories WHERE default_department_id = ? AND active = 1').all(d.id).map((c) => c.name);
    ins.run(`department_${d.id}`, 'department', null, d.name, `${d.name} (${d.code}): ${d.description || ''}. Handles complaint categories: ${cats.join(', ') || 'assigned by administrator'}.`, d.id);
  }
  for (const c of db.prepare('SELECT c.*, d.name AS dept FROM categories c LEFT JOIN departments d ON d.id = c.default_department_id WHERE c.active = 1').all()) {
    ins.run(`category_${c.id}`, 'category', c.slug, c.name, `Complaint category "${c.name}" is routed to ${c.dept || 'the department chosen by an administrator'}. Default priority ${c.default_priority} (SLA ${sla[c.default_priority] ?? '?'} hours).`, c.id);
  }
  ins.run('sla_policies', 'sla', null, 'SLA resolution windows', `Resolution deadlines by priority: ${Object.entries(sla).map(([p, h]) => `${p} ${h} hours`).join(', ')}. Deadline = submission time + window.`, null);
  for (const [id, title, text] of WORKFLOW_DOCS) ins.run(id, 'workflow', null, title, text, null);
  idx.exec("INSERT INTO docs_fts (rowid, title, text, category) SELECT rowid, title, text, coalesce(category, '') FROM docs");
  civic = idx;
  return idx.prepare('SELECT COUNT(*) AS n FROM docs').get().n;
}

let dataset;
function datasetIndex() {
  if (dataset !== undefined) return dataset;
  const file = config.datasetDir && path.join(config.datasetDir, 'rag', 'road_damage_index', 'index.sqlite');
  dataset = file && fs.existsSync(file) ? new DatabaseSync(file, { readOnly: true }) : null;
  return dataset;
}
export const datasetAvailable = () => !!datasetIndex();

// FTS5 query from free text: OR of sanitised tokens (stemmed prefix match), never raw user syntax.
export function ftsQuery(text) {
  const toks = [...new Set(tokenize(text))].filter((t) => /^[a-z0-9]+$/.test(t)).slice(0, 12);
  return toks.length ? toks.map((t) => `"${t}"*`).join(' OR ') : null;
}

function search(idx, text, { kinds, category, limit = 5 } = {}) {
  if (!idx) return [];
  const q = ftsQuery(text);
  const where = [];
  const params = [];
  if (kinds?.length) { where.push(`d.kind IN (${kinds.map(() => '?').join(',')})`); params.push(...kinds); }
  if (category) { where.push('d.category = ?'); params.push(category); }
  const filter = where.length ? `AND ${where.join(' AND ')}` : '';
  const rows = q
    ? idx.prepare(`SELECT d.*, bm25(docs_fts) AS score FROM docs_fts JOIN docs d ON d.rowid = docs_fts.rowid WHERE docs_fts MATCH ? ${filter} ORDER BY score LIMIT ?`).all(q, ...params, limit * 4)
    : idx.prepare(`SELECT d.*, 0 AS score FROM docs d WHERE 1=1 ${filter} LIMIT ?`).all(...params, limit);
  // Re-rank by token overlap with the query (cheap TF-IDF-style tie-breaker over BM25 order).
  const qs = new Set(tokenize(text));
  return rows.map((r, i) => ({ ...r, overlap: tokenize(`${r.title} ${r.text}`).filter((t) => qs.has(t)).length, order: i }))
    .sort((a, b) => b.overlap - a.overlap || a.order - b.order).slice(0, limit)
    .map(({ order, overlap, ...r }) => r);
}

/** Civic context for drafting: departments, categories, SLA and workflow rules relevant to the text. */
export function retrieveCivicContext(text, limit = 6) {
  if (!civic) buildCivicIndex();
  const hits = search(civic, text, { limit });
  const base = ['sla_policies', 'workflow_priority'].filter((id) => !hits.some((h) => h.id === id))
    .map((id) => civic.prepare('SELECT * FROM docs WHERE id = ?').get(id));
  return [...hits, ...base].map((d) => ({ id: d.id, kind: d.kind, title: d.title, text: d.text }));
}

/** Labelled RDD2022 examples (metadata only) for a damage category and/or text. */
export function retrieveDamageExamples({ category, text = '', limit = 4 }) {
  const idx = datasetIndex();
  if (!idx) return [];
  const known = ['pothole', 'longitudinal_crack', 'transverse_crack', 'alligator_crack'];
  const rows = search(idx, `${category || ''} ${text}`, { kinds: ['dataset_example'], category: known.includes(category) ? category : undefined, limit });
  return rows.map((r) => ({ id: r.id, category: r.category, title: r.title, text: r.text, has_image: !!(r.sample_copy || r.image_path), source: 'RDD2022 India (CC BY-SA 4.0)', is_demo: true }));
}

export function damageDefinition(category) {
  const idx = datasetIndex();
  return idx?.prepare("SELECT title, text FROM docs WHERE id = ?").get(`damage_${category}`) || null;
}

/** Resolve a dataset example id to an image file inside the dataset folder (path-checked). */
export function datasetImagePath(id) {
  const idx = datasetIndex();
  if (!idx) return null;
  const row = idx.prepare('SELECT * FROM docs WHERE id = ? AND kind = ?').get(String(id), 'dataset_example');
  const rel = row && (row.thumbnail || row.sample_copy || row.image_path); // optimised 480 px thumbnail when available
  if (!rel) return null;
  const root = path.resolve(config.datasetDir);
  const file = path.resolve(root, rel);
  return file.startsWith(root + path.sep) && fs.existsSync(file) ? file : null;
}

export function datasetSummary() {
  const file = config.datasetDir && path.join(config.datasetDir, 'metadata', 'dataset_manifest.json');
  if (!file || !fs.existsSync(file)) return null;
  const m = JSON.parse(fs.readFileSync(file, 'utf8'));
  return { is_demo: true, name: m.name, totals: m.totals, object_counts_by_category: m.object_counts_by_category, images_by_primary_category: m.images_by_primary_category,
    unmapped_labels: m.unmapped_labels, licence: m.licence, citation: m.citation, source: { doi: m.source?.figshare_doi, repository: m.source?.repository } };
}
