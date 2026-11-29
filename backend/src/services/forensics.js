// Image authenticity assessment for complaint and completion photos. Modular: (A) metadata signals parsed locally,
// (B) visual signals from Gemini, (C) a replaceable pretrained detector reached over HTTP. It never rejects a complaint:
// anything other than ORIGINAL_LIKELY is flagged for administrator review. No detector is 100% accurate.
import fs from 'node:fs';
import path from 'node:path';
import { db, now } from '../db.js';
import { config } from '../config.js';
import { generateJson, geminiEnabled } from './gemini.js';

db.exec(`CREATE TABLE IF NOT EXISTS image_assessments (
  attachment_id INTEGER PRIMARY KEY REFERENCES attachments(id) ON DELETE CASCADE,
  complaint_id INTEGER NOT NULL REFERENCES complaints(id) ON DELETE CASCADE,
  classification TEXT NOT NULL CHECK (classification IN ('ORIGINAL_LIKELY','AI_GENERATED_SUSPECTED','MANIPULATED_SUSPECTED','INCONCLUSIVE')),
  confidence REAL NOT NULL,
  review_required INTEGER NOT NULL,
  result TEXT NOT NULL,
  created_at TEXT NOT NULL,
  review_decision TEXT CHECK (review_decision IN ('genuine','suspicious')),
  review_note TEXT,
  reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_image_assess_complaint ON image_assessments(complaint_id);`);

export const LIMITATIONS = [
  'Missing EXIF does not prove an image is AI-generated: many apps and messengers strip metadata.',
  'Camera metadata does not prove authenticity: metadata can be copied or edited.',
  'Visual and model signals are probabilistic and can be wrong, especially on compressed or resized photos.',
  'Photos compressed in the browser before upload (large phone photos) lose their original metadata.',
  'This assessment never rejects a complaint; an administrator decides.',
];

// ---------- A. metadata ----------
const TIFF_TAGS = { 0x010f: 'make', 0x0110: 'model', 0x0131: 'software', 0x0132: 'modify_date', 0x9003: 'date_original', 0xa002: 'exif_width', 0xa003: 'exif_height' };

function readTiff(buf) {
  const le = buf.toString('latin1', 0, 2) === 'II';
  const u16 = (o) => (le ? buf.readUInt16LE(o) : buf.readUInt16BE(o));
  const u32 = (o) => (le ? buf.readUInt32LE(o) : buf.readUInt32BE(o));
  const out = {};
  const ifd = (off, depth = 0) => {
    if (off <= 0 || off + 2 > buf.length || depth > 2) return;
    const n = u16(off);
    for (let i = 0; i < n && off + 2 + i * 12 + 12 <= buf.length; i++) {
      const e = off + 2 + i * 12, tag = u16(e), type = u16(e + 2), count = u32(e + 4);
      if (tag === 0x8769) { ifd(u32(e + 8), depth + 1); continue; } // Exif sub-IFD
      const name = TIFF_TAGS[tag];
      if (!name) continue;
      if (type === 2) { // ASCII
        const at = count <= 4 ? e + 8 : u32(e + 8);
        if (at + count <= buf.length) out[name] = buf.toString('latin1', at, at + count).replace(/\0+$/, '').trim();
      } else if (type === 3) out[name] = u16(e + 8);
      else if (type === 4) out[name] = u32(e + 8);
    }
  };
  ifd(u32(4));
  return out;
}

function jpegInfo(buf) {
  const info = { exif: null, width: null, height: null };
  let o = 2;
  while (o + 4 <= buf.length && buf[o] === 0xff) {
    const marker = buf[o + 1], len = buf.readUInt16BE(o + 2);
    if (marker === 0xe1 && buf.toString('latin1', o + 4, o + 10) === 'Exif\0\0') {
      try { info.exif = readTiff(buf.subarray(o + 10, o + 2 + len)); } catch { info.exif = null; }
    }
    if (marker >= 0xc0 && marker <= 0xc3) { info.height = buf.readUInt16BE(o + 5); info.width = buf.readUInt16BE(o + 7); }
    if (marker === 0xda) break; // image data starts
    o += 2 + len;
  }
  return info;
}

function pngInfo(buf) {
  const info = { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), text: [] };
  let o = 8;
  while (o + 8 <= buf.length) {
    const len = buf.readUInt32BE(o), type = buf.toString('latin1', o + 4, o + 8);
    if (type === 'tEXt' || type === 'iTXt') info.text.push(buf.toString('latin1', o + 8, o + 8 + Math.min(len, 2000)));
    if (type === 'IEND') break;
    o += 12 + len;
  }
  return info;
}

// Markers that generators / editors write into files (searched in the first part of the file, metadata lives there).
const AI_MARKERS = [[/trainedAlgorithmicMedia/i, 'IPTC digital source type says AI-generated (trainedAlgorithmicMedia)'], [/c2pa/i, 'C2PA content-credentials manifest present (check its claims)'],
  [/stable diffusion|sd-metadata|"sampler"|Negative prompt:/i, 'Stable Diffusion generation parameters embedded'], [/midjourney/i, 'Midjourney marker'], [/DALL[·-]?E|openai/i, 'DALL·E / OpenAI marker'],
  [/firefly/i, 'Adobe Firefly marker'], [/imagen|gemini/i, 'Google generative-model marker']];
const EDIT_MARKERS = [[/photoshop/i, 'Adobe Photoshop'], [/lightroom/i, 'Adobe Lightroom'], [/gimp/i, 'GIMP'], [/snapseed/i, 'Snapseed'], [/picsart/i, 'PicsArt'], [/canva/i, 'Canva']];

export function metadataSignals(buf, mime, { uploadedAt = new Date(), source } = {}) {
  const signals = [];
  let ai = 0, edit = 0, camera = false;
  const meta = { format: mime, size_bytes: buf.length };
  const head = buf.toString('latin1', 0, Math.min(buf.length, 256 * 1024));
  if (mime === 'image/jpeg') {
    const j = jpegInfo(buf);
    Object.assign(meta, { width: j.width, height: j.height, exif: j.exif });
    if (j.exif?.make || j.exif?.model) { camera = true; signals.push({ kind: 'info', text: `Camera metadata: ${[j.exif.make, j.exif.model].filter(Boolean).join(' ')}` }); }
    if (!j.exif) signals.push({ kind: 'info', text: 'No EXIF metadata (common for screenshots, messaging apps and edited images; not proof of AI generation).' });
    const d = j.exif?.date_original;
    if (d) {
      const t = new Date(d.replace(/^(\d{4}):(\d{2}):(\d{2})/, '$1-$2-$3'));
      if (!Number.isNaN(t.getTime())) {
        if (t > new Date(uploadedAt.getTime() + 24 * 3600e3)) { signals.push({ kind: 'warn', text: `Capture date ${d} is in the future.` }); edit++; }
        else if (uploadedAt - t > 365 * 24 * 3600e3) signals.push({ kind: 'info', text: `Photo was taken more than a year before upload (${d}); it may not show the current condition.` });
      }
      if (j.exif.modify_date && j.exif.modify_date !== d) signals.push({ kind: 'info', text: `Modified after capture (${j.exif.modify_date}).` });
    }
    if (j.exif?.software) {
      const hit = EDIT_MARKERS.find(([re]) => re.test(j.exif.software));
      if (hit) { signals.push({ kind: 'warn', text: `Edited with ${hit[1]} (software tag).` }); edit++; } else signals.push({ kind: 'info', text: `Software tag: ${j.exif.software}` });
    }
  } else if (mime === 'image/png') {
    const p = pngInfo(buf);
    Object.assign(meta, { width: p.width, height: p.height });
    if (p.text.some((x) => /^parameters\0/.test(x))) { signals.push({ kind: 'alert', text: 'PNG "parameters" text chunk (typical of Stable Diffusion output).' }); ai += 2; }
  } else if (mime === 'image/webp') signals.push({ kind: 'info', text: 'WebP image: usually exported or re-encoded, original camera metadata is often missing.' });
  for (const [re, label] of AI_MARKERS) if (re.test(head)) { signals.push({ kind: 'alert', text: label }); ai += /C2PA/.test(label) ? 0 : 2; }
  for (const [re, label] of EDIT_MARKERS) if (re.test(head) && !signals.some((s) => s.text.includes(label))) { signals.push({ kind: 'warn', text: `${label} marker in file metadata.` }); edit++; }
  if (source === 'camera') signals.push({ kind: 'info', text: 'Captured with the in-app camera (recorded capture method; not proof of authenticity).' });
  return { meta, signals, ai_score: ai, edit_score: edit, camera };
}

// ---------- B. visual (Gemini) ----------
const VISUAL_SCHEMA = {
  type: 'object',
  properties: {
    ai_generated_likelihood: { type: 'number', minimum: 0, maximum: 1 },
    manipulation_likelihood: { type: 'number', minimum: 0, maximum: 1 },
    signals: { type: 'array', items: { type: 'string', enum: ['unnatural_textures', 'repeated_patterns', 'lighting_inconsistency', 'shadow_inconsistency', 'boundary_distortions', 'structural_inconsistencies', 'compression_or_resampling_artifacts', 'text_or_signage_garbled', 'none_observed'] } },
    explanation: { type: 'string' },
  },
  required: ['ai_generated_likelihood', 'manipulation_likelihood', 'signals', 'explanation'],
};

async function visualSignals(buf, mime) {
  if (!geminiEnabled()) return { status: 'unavailable', reason: 'GEMINI_API_KEY not configured' };
  try {
    const r = await generateJson({
      parts: [{ text: 'You are assisting a civic complaint system with image forensics. Inspect this photo for signs that it was AI-generated or digitally manipulated: unnatural textures, repeated patterns, inconsistent lighting or shadows, distorted object boundaries, impossible structures, garbled text/signage, compression or resampling artifacts around edited areas. Be conservative: ordinary phone photos are usually genuine. Report likelihoods between 0 and 1 and only signals you can actually see. Return JSON only.' },
        { inlineData: { mimeType: mime, data: buf.toString('base64') } }],
      schema: VISUAL_SCHEMA, timeoutMs: 30000, maxOutputTokens: 500,
    });
    const v = r.data;
    return { status: 'ok', model: r.model, ai_generated_likelihood: Math.max(0, Math.min(1, Number(v.ai_generated_likelihood) || 0)),
      manipulation_likelihood: Math.max(0, Math.min(1, Number(v.manipulation_likelihood) || 0)), signals: (v.signals || []).filter((x) => x !== 'none_observed'), explanation: String(v.explanation || '').slice(0, 400) };
  } catch (e) { return { status: 'failed', reason: e.message }; }
}

// ---------- C. pretrained detector (replaceable) ----------
// FORENSICS_MODEL_URL: any HTTP endpoint that accepts the raw image bytes and returns {"ai_probability": 0..1} or a
// Hugging Face style [{label, score}] list. FORENSICS_MODEL_TOKEN is sent as a Bearer token if set.
// Example: FORENSICS_MODEL_URL=https://api-inference.huggingface.co/models/<org>/<ai-image-detector>
let modelStub = null;
export const setForensicsModelForTests = (f) => { modelStub = f; };
async function modelScore(buf, mime) {
  if (modelStub) return modelStub(buf, mime);
  const url = process.env.FORENSICS_MODEL_URL;
  if (!url) return { status: 'not_configured', reason: 'No pretrained detector configured (FORENSICS_MODEL_URL).' };
  try {
    const res = await fetch(url, { method: 'POST', body: buf, headers: { 'content-type': mime, ...(process.env.FORENSICS_MODEL_TOKEN ? { authorization: `Bearer ${process.env.FORENSICS_MODEL_TOKEN}` } : {}) }, signal: AbortSignal.timeout(30000) });
    if (!res.ok) return { status: 'failed', reason: `HTTP ${res.status}` };
    const j = await res.json();
    let p = typeof j.ai_probability === 'number' ? j.ai_probability : null;
    if (p === null && Array.isArray(j)) {
      const list = Array.isArray(j[0]) ? j[0] : j;
      const hit = list.find((x) => /artificial|ai|fake|generated/i.test(x.label));
      const real = list.find((x) => /human|real|authentic/i.test(x.label));
      p = hit ? hit.score : real ? 1 - real.score : null;
    }
    return p === null ? { status: 'failed', reason: 'Unrecognised model response' } : { status: 'ok', source: new URL(url).host, ai_probability: Math.max(0, Math.min(1, p)) };
  } catch (e) { return { status: 'failed', reason: e.message }; }
}

// ---------- combine ----------
export async function assessImage(buf, mime, opts = {}) {
  const m = metadataSignals(buf, mime, opts);
  const [visual, model] = await Promise.all([visualSignals(buf, mime), modelScore(buf, mime)]);
  const v = visual.status === 'ok' ? visual : null;
  const mp = model.status === 'ok' ? model.ai_probability : null;
  let classification = 'INCONCLUSIVE', confidence = 0.4;
  const aiEvidence = Math.max(m.ai_score >= 2 ? 0.85 : 0, mp ?? 0, v ? v.ai_generated_likelihood * 0.9 : 0);
  const editEvidence = Math.max(m.edit_score ? 0.55 + 0.1 * Math.min(m.edit_score, 2) : 0, v ? v.manipulation_likelihood * 0.9 : 0);
  if (aiEvidence >= 0.7) { classification = 'AI_GENERATED_SUSPECTED'; confidence = aiEvidence; }
  else if (editEvidence >= 0.6) { classification = 'MANIPULATED_SUSPECTED'; confidence = editEvidence; }
  else if ((v || mp !== null) && aiEvidence < 0.3 && editEvidence < 0.3 && (m.camera || opts.source === 'camera' || (v && mp !== null))) { classification = 'ORIGINAL_LIKELY'; confidence = 0.6 + (m.camera ? 0.1 : 0) + (mp !== null ? 0.1 : 0); }
  confidence = Math.round(Math.min(confidence, 0.9) * 100) / 100; // never claim certainty
  return {
    classification, confidence, review_required: classification !== 'ORIGINAL_LIKELY',
    metadata: m.meta, metadata_signals: m.signals, visual: visual, model: model, model_score: mp,
    limitations: LIMITATIONS, assessed_at: now(), version: 1,
  };
}

/** Assess one stored attachment and save the result (idempotent per attachment). */
export async function assessAttachment(attachmentId) {
  const a = db.prepare('SELECT a.*, c.created_at AS complaint_created FROM attachments a JOIN complaints c ON c.id = a.complaint_id WHERE a.id = ?').get(attachmentId);
  if (!a || !a.mime.startsWith('image/')) return null;
  const file = path.join(config.uploadDir, a.stored_name);
  if (!fs.existsSync(file)) return null;
  const r = await assessImage(fs.readFileSync(file), a.mime, { uploadedAt: new Date(a.created_at), source: a.source });
  db.prepare(`INSERT INTO image_assessments (attachment_id, complaint_id, classification, confidence, review_required, result, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(attachment_id) DO UPDATE SET classification = excluded.classification, confidence = excluded.confidence, review_required = excluded.review_required, result = excluded.result, created_at = excluded.created_at`)
    .run(a.id, a.complaint_id, r.classification, r.confidence, r.review_required ? 1 : 0, JSON.stringify(r), now());
  return r;
}

// Background queue so uploads are never slowed down by the assessment.
let chain = Promise.resolve();
export function queueAssessment(attachmentIds) {
  for (const id of attachmentIds) chain = chain.then(() => assessAttachment(id)).catch((e) => console.error('[forensics] assessment failed', id, e.message));
  return chain;
}
export const forensicsIdle = () => chain;

export function assessmentsFor(complaintId) {
  return db.prepare('SELECT * FROM image_assessments WHERE complaint_id = ?').all(complaintId).map((r) => ({ ...r, review_required: !!r.review_required, result: JSON.parse(r.result) }));
}
export function reviewQueue(status = 'pending') {
  const where = status === 'all' ? 'ia.review_required = 1' : status === 'reviewed' ? 'ia.review_decision IS NOT NULL' : 'ia.review_required = 1 AND ia.review_decision IS NULL';
  return db.prepare(`SELECT ia.attachment_id, ia.classification, ia.confidence, ia.review_decision, ia.review_note, ia.reviewed_at, ia.created_at, a.kind, a.original_name, c.code, c.title
    FROM image_assessments ia JOIN attachments a ON a.id = ia.attachment_id JOIN complaints c ON c.id = ia.complaint_id WHERE ${where} ORDER BY ia.created_at DESC LIMIT 200`).all();
}
export function reviewAssessment(user, attachmentId, decision, note) {
  const r = db.prepare('UPDATE image_assessments SET review_decision = ?, review_note = ?, reviewed_by = ?, reviewed_at = ? WHERE attachment_id = ?').run(decision, note || null, user.id, now(), attachmentId);
  return r.changes > 0;
}

/** Queue assessments for a complaint's image attachments that have not been assessed yet. */
export function assessPending(complaintId) {
  const ids = db.prepare(`SELECT a.id FROM attachments a LEFT JOIN image_assessments ia ON ia.attachment_id = a.id
    WHERE a.complaint_id = ? AND a.mime LIKE 'image/%' AND ia.attachment_id IS NULL`).all(complaintId).map((r) => r.id);
  if (ids.length && process.env.FORENSICS !== 'off') queueAssessment(ids);
  return ids.length;
}
