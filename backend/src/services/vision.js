// Road-damage image classification with Gemini Vision + labelled RDD2022 references from the RAG index.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { db, now } from '../db.js';
import { z } from 'zod';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { generateJson, geminiEnabled, AiUnavailable } from './gemini.js';
import { getClaude, claudeModel, claudeVisionEnabled, noteClaudeError } from './claude.js';
import { recordSuccess, recordFailure } from './providers.js';
import { retrieveDamageExamples, damageDefinition } from './rag.js';

export const DAMAGE_CATEGORIES = ['pothole', 'longitudinal_crack', 'transverse_crack', 'alligator_crack', 'broken_road', 'damaged_pavement', 'road_erosion', 'damaged_shoulder', 'waterlogging', 'normal_road', 'unknown'];
export const DAMAGE_LABEL = {
  pothole: 'Pothole', longitudinal_crack: 'Longitudinal crack', transverse_crack: 'Transverse crack', alligator_crack: 'Alligator crack',
  broken_road: 'Broken road', damaged_pavement: 'Damaged pavement', road_erosion: 'Road erosion', damaged_shoulder: 'Damaged road shoulder', waterlogging: 'Waterlogging', normal_road: 'Normal road', unknown: 'Unknown',
};

export const QUALITY_ISSUES = ['blurry', 'too_dark', 'too_far', 'obstructed', 'low_resolution', 'not_a_road'];
const SEVERITIES = ['low', 'moderate', 'high', 'not_assessable'];

const SCHEMA = {
  type: 'object',
  properties: {
    is_road_scene: { type: 'boolean', description: 'true if the photo shows a road, street or pavement surface' },
    damage_category: { type: 'string', enum: DAMAGE_CATEGORIES },
    explanation: { type: 'string', description: 'One or two sentences describing only what is visible' },
    severity: { type: 'string', enum: ['low', 'moderate', 'high', 'not_assessable'] },
    severity_basis: { type: 'string', description: 'Visible evidence for the severity, or why it cannot be assessed' },
    image_quality: { type: 'string', enum: ['good', 'acceptable', 'poor'], description: 'poor = blurred, dark, too far or obstructed' },
    quality_issues: { type: 'array', items: { type: 'string', enum: QUALITY_ISSUES } },
    safety_risk: { type: 'string', enum: ['none', 'low', 'moderate', 'high', 'not_assessable'] },
    safety_risk_reason: { type: 'string', description: 'Visible reason for the safety risk, or why it cannot be assessed' },
    confidence: { type: 'number', minimum: 0, maximum: 1 },
    other_visible_issues: { type: 'array', items: { type: 'string', enum: DAMAGE_CATEGORIES } },
  },
  required: ['is_road_scene', 'damage_category', 'explanation', 'severity', 'severity_basis', 'image_quality', 'quality_issues', 'safety_risk', 'safety_risk_reason', 'confidence', 'other_visible_issues'],
};

const PROMPT = `You classify civic road-damage photos for a municipal complaint system.
Photos may be close-ups or wide road scenes taken from a vehicle or a footpath. Inspect the road surface itself carefully,
especially the lower half of the image and the lane in front of the camera: real damage is often small compared with the
whole scene (thin dark crack lines, patches of broken asphalt, dark holes). Report damage whenever it is visible, even if
minor; use normal_road only when the visible surface is clearly intact. If several damage types are visible, choose the most
severe as damage_category (pothole > broken_road > alligator_crack > transverse_crack > longitudinal_crack) and list the others.
Categories: pothole (bowl-shaped hole, missing surface), longitudinal_crack (crack along the traffic direction),
transverse_crack (crack across the road), alligator_crack (interconnected cracks like alligator skin), broken_road
(large collapsed or missing sections), damaged_pavement (footpath/paving damage), road_erosion (road edge or surface washed away by water),
damaged_shoulder (broken, eroded or dropped-off shoulder beside the carriageway), waterlogging (standing water on the road),
normal_road (road visible, no damage), unknown (unclear, not a road, or cannot tell).
Visual severity criteria (relative to the visible lane; never state measurements in cm/m):
  low = small or isolated defect, the lane remains easily usable; moderate = defect covers a noticeable part of the lane or
  several defects, vehicles would slow down; high = defect spans most of a lane, is deep-looking, or forces vehicles to swerve
  or stop; not_assessable = scale or extent cannot be judged from this photo.
Safety risk: what the visible defect could cause for road users (e.g. two-wheelers falling, vehicles swerving into
oncoming traffic, hidden depth under water, pedestrians tripping). Use not_assessable if it cannot be judged.
Quality: list every problem that limits the analysis (blurry, too_dark, too_far, obstructed, low_resolution, not_a_road).
Rules: describe only what is visible. Do not claim the exact location, road ownership, the cause of the damage, physical
dimensions, or any inspection or repair status. This is a visual estimate, not an engineering assessment. If the photo is
unclear or not of a road, use "unknown" with low confidence. Return JSON only.`;

const ClaudeVision = z.object({
  is_road_scene: z.boolean(), damage_category: z.enum(DAMAGE_CATEGORIES), explanation: z.string(), severity: z.enum(SEVERITIES),
  severity_basis: z.string(), image_quality: z.enum(['good', 'acceptable', 'poor']), quality_issues: z.array(z.enum(QUALITY_ISSUES)),
  safety_risk: z.enum(['none', 'low', 'moderate', 'high', 'not_assessable']), safety_risk_reason: z.string(),
  confidence: z.number(), other_visible_issues: z.array(z.enum(DAMAGE_CATEGORIES)),
});
const LOW_CONFIDENCE = 0.5;

// Labelled few-shot crops from the optimised RDD2022 folder (optimized/fewshot). Loaded once; absent dataset = zero-shot.
let fewshot;
function fewshotParts() {
  if (fewshot !== undefined) return fewshot;
  fewshot = [];
  try {
    const dir = path.join(config.datasetDir, 'optimized', 'fewshot');
    const list = JSON.parse(fs.readFileSync(path.join(dir, 'fewshot.json'), 'utf8'));
    for (const x of list) {
      fewshot.push({ text: `Labelled example (RDD2022 annotation): ${DAMAGE_LABEL[x.category]} — close-up crop of the annotated region.` });
      fewshot.push({ inlineData: { mimeType: 'image/jpeg', data: fs.readFileSync(path.join(config.datasetDir, x.path)).toString('base64') } });
    }
  } catch { fewshot = []; }
  return fewshot;
}
export const fewshotCount = () => fewshotParts().length / 2;

async function viaGemini(buffer, mime) {
  const examples = fewshotParts();
  const r = await generateJson({ parts: [{ text: PROMPT }, ...examples, { text: examples.length ? 'Now classify THIS photo (the photo submitted by the citizen):' : 'Photo to classify:' }, { inlineData: { mimeType: mime, data: buffer.toString('base64') } }], schema: SCHEMA, timeoutMs: 30000, maxOutputTokens: 800 });
  return { engine: 'gemini', model: r.model, result: r.data };
}

async function viaClaude(buffer, mime) {
  const response = await getClaude().beta.messages.parse({
    model: claudeModel(), max_tokens: 1500,
    output_config: { effort: 'low', format: betaZodOutputFormat(ClaudeVision) },
    messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: mime, data: buffer.toString('base64') } }, { type: 'text', text: PROMPT }] }],
  }, { timeout: 45_000 });
  if (response.stop_reason === 'refusal' || !response.parsed_output) throw new Error(`no structured output (stop_reason: ${response.stop_reason})`);
  return { engine: 'claude', model: claudeModel(), result: response.parsed_output };
}

/** Normalises a model reply; anything outside the schema becomes "unknown" rather than a guess. */
function clean(result) {
  const r = { ...result };
  if (!DAMAGE_CATEGORIES.includes(r.damage_category)) r.damage_category = 'unknown';
  if (!SEVERITIES.includes(r.severity)) r.severity = 'not_assessable';
  r.confidence = Math.max(0, Math.min(1, Number(r.confidence) || 0));
  r.quality_issues = (r.quality_issues || []).filter((q) => QUALITY_ISSUES.includes(q));
  if (!r.is_road_scene) { r.damage_category = 'unknown'; if (!r.quality_issues.includes('not_a_road')) r.quality_issues.push('not_a_road'); }
  return r;
}

/**
 * buffer: validated image bytes (resized client-side). meta: { width, height } from the browser, used only for the
 * low-resolution flag. Gemini first; Claude (if configured) when Gemini fails. A failure is reported, never faked.
 */
export async function classifyRoadImage(buffer, mime, meta = {}) {
  if (!geminiEnabled() && !claudeVisionEnabled()) throw new AiUnavailable('Photo analysis needs an AI service (GEMINI_API_KEY). You can still choose the damage type yourself.', 'config');
  const hash = crypto.createHash('sha256').update(buffer).digest('hex');
  const key = `vision:v5:${hash}`;
  const cached = db.prepare('SELECT value FROM ai_cache WHERE key = ?').get(key);
  let result, model, engine, fromCache = false;
  const attempts = [];
  if (cached) { ({ result, model, engine = 'gemini' } = JSON.parse(cached.value)); fromCache = true; }
  else {
    let out = null, lastErr = null;
    if (geminiEnabled()) {
      try { out = await viaGemini(buffer, mime); attempts.push({ provider: 'gemini', ok: true }); }
      catch (e) { lastErr = e; attempts.push({ provider: 'gemini', ok: false, kind: e.kind || null }); }
    }
    if (!out && claudeVisionEnabled() && getClaude()) {
      try { out = await viaClaude(buffer, mime); recordSuccess('claude'); attempts.push({ provider: 'claude', ok: true }); }
      catch (e) { recordFailure('claude', { ...e, message: noteClaudeError(e), status: e?.status }); lastErr = lastErr || e; attempts.push({ provider: 'claude', ok: false, kind: e?.status ? `http_${e.status}` : 'error' }); }
    }
    if (!out) {
      throw lastErr instanceof AiUnavailable ? lastErr : new AiUnavailable('Photo analysis is unavailable right now. Your photo is kept; choose the damage type yourself or try again.', 'unavailable');
    }
    ({ engine, model } = out);
    result = clean(out.result);
    // Only valid results are cached; an identical image then always gets the same answer.
    db.prepare('INSERT OR REPLACE INTO ai_cache (key, value, created_at) VALUES (?, ?, ?)').run(key, JSON.stringify({ result, model, engine }), now());
  }
  const small = meta.width && meta.height && Math.min(meta.width, meta.height) < 480;
  const issues = [...new Set([...(result.quality_issues || []), ...(small ? ['low_resolution'] : [])])];
  const lowConfidence = result.confidence < LOW_CONFIDENCE;
  return {
    engine, model, cached: fromCache, analysis_id: hash, attempts,
    result: { ...result, quality_issues: issues, label: DAMAGE_LABEL[result.damage_category], low_confidence: lowConfidence,
      needs_better_photo: result.damage_category === 'unknown' || result.image_quality === 'poor' || lowConfidence || issues.includes('not_a_road') },
    definition: damageDefinition(result.damage_category),
    references: retrieveDamageExamples({ category: result.damage_category, text: result.explanation, limit: 4 }),
  };
}

/** Server-side vision result for an analysis_id returned earlier (never trust client-sent classifications). */
export function storedVision(id) {
  if (!/^[0-9a-f]{64}$/.test(String(id || ''))) return null;
  const row = db.prepare('SELECT value FROM ai_cache WHERE key = ?').get(`vision:v5:${id}`);
  if (!row) return null;
  const { result, model, engine = 'gemini' } = JSON.parse(row.value);
  return { ...result, model, engine, analysis_id: id };
}
