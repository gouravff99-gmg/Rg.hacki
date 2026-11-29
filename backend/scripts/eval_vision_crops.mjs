// Accuracy on close-up damage crops (closer to how citizens photograph damage). Excludes the few-shot crops.
// Usage (from backend/): node scripts/eval_vision_crops.mjs [perClass=3]
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
process.env.DATA_DIR = process.env.DATA_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'civ-eval-'));
const { config } = await import('../src/config.js');
const { classifyRoadImage } = await import('../src/services/vision.js');
const per = Number(process.argv[2] || 3);
const idx = JSON.parse(fs.readFileSync(path.join(config.datasetDir, 'optimized', 'crops_index.json'), 'utf8'));
const few = new Set(JSON.parse(fs.readFileSync(path.join(config.datasetDir, 'optimized', 'fewshot', 'fewshot.json'), 'utf8')).map((x) => x.source_image_id));
let exact = 0, detected = 0, n = 0;
for (const [cat, list] of Object.entries(idx)) {
  const pool = list.filter((p) => !few.has(path.basename(p).replace(/_\d+\.jpg$/, '')));
  const pickd = pool.filter((_, i) => i % Math.max(1, Math.floor(pool.length / per)) === 0).slice(0, per);
  for (const rel of pickd) {
    const t0 = Date.now();
    try {
      const r = await classifyRoadImage(fs.readFileSync(path.join(config.datasetDir, rel)), 'image/jpeg');
      n++; if (r.result.damage_category === cat) exact++; if (!['normal_road', 'unknown', 'waterlogging'].includes(r.result.damage_category)) detected++;
      console.log(`${cat.padEnd(19)} -> ${r.result.damage_category.padEnd(19)} ${r.model} ${Date.now() - t0}ms`);
    } catch (e) { console.log(`${cat.padEnd(19)} -> ERROR ${e.kind}: ${e.message.slice(0, 100)}`); }
  }
}
console.log(`\nClose-up crops: damage detected ${detected}/${n}; exact category ${exact}/${n}.`);
