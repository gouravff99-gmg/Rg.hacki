// Accuracy check of Gemini road-damage classification on labelled RDD2022 images (uses the real API and your key).
// Usage (from backend/): node scripts/eval_vision.mjs [perClass=3]
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
process.env.DATA_DIR = process.env.DATA_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'civ-eval-'));
const { config } = await import('../src/config.js');
const { classifyRoadImage } = await import('../src/services/vision.js');
const per = Number(process.argv[2] || 3);
const meta = JSON.parse(fs.readFileSync(path.join(config.datasetDir, 'metadata', 'image_metadata.json'), 'utf8'));
const pick = (pred) => meta.filter(pred).sort((a, b) => a.image_id.localeCompare(b.image_id)).filter((_, i) => i % 97 === 0).slice(0, per);
const sample = [
  ...['pothole', 'alligator_crack', 'longitudinal_crack', 'transverse_crack'].flatMap((c) => pick((r) => r.damage_category === c)),
  ...pick((r) => r.annotation_status === 'available' && r.bounding_boxes.length === 0).map((r) => ({ ...r, damage_category: 'none' })),
];
const ROAD_DAMAGE = new Set(['pothole', 'alligator_crack', 'longitudinal_crack', 'transverse_crack', 'broken_road', 'damaged_pavement']);
let exact = 0, detected = 0, damaged = 0, cleanOk = 0, clean = 0;
for (const r of sample) {
  const t0 = Date.now();
  try {
    const res = await classifyRoadImage(fs.readFileSync(path.join(config.datasetDir, r.image_path)), 'image/jpeg');
    const got = res.result.damage_category;
    if (r.damage_category === 'none') { clean++; if (!ROAD_DAMAGE.has(got)) cleanOk++; }
    else { damaged++; if (got === r.damage_category) exact++; if (ROAD_DAMAGE.has(got)) detected++; }
    console.log(`${r.damage_category.padEnd(19)} -> ${got.padEnd(19)} conf ${res.result.confidence.toFixed(2)}  ${res.model} ${Date.now() - t0}ms`);
  } catch (e) { console.log(`${r.damage_category.padEnd(19)} -> ERROR ${e.kind}: ${e.message}`); }
}
console.log(`\nDamaged images: ${damaged}; damage detected ${detected}/${damaged}; exact category ${exact}/${damaged}. No-damage images: ${cleanOk}/${clean} not flagged as damage.`);
