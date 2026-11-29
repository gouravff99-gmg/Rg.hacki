// District-level DEMO dataset for all 31 Karnataka districts. Every figure is SIMULATED, generated deterministically
// from a stored seed (the same seed gives the same dataset, so rankings do not change between page loads). Nothing is
// written to the complaints table: real records and demo figures never mix. Scores come from the published formula
// (ranking.js scoreFromMetrics) applied to the generated figures; ranks come from sorting those scores.
import crypto from 'node:crypto';
import { db, now } from '../db.js';
import { KARNATAKA_DISTRICTS } from './karnatakaDistricts.js';
import { scoreFromMetrics, bandOf } from './ranking.js';

export const DEFAULT_SEED = 20261129;
const SEED_KEY = 'district_demo_seed';
// Complaint categories and the department that handles each (for the category and department breakdowns).
export const DEMO_CATEGORIES = [
  ['Potholes', 'Roads & Infrastructure'], ['Road surface damage', 'Public Works Department'], ['Drainage & waterlogging', 'Drainage & Sewerage'],
  ['Streetlights', 'Electrical maintenance'], ['Footpaths & pedestrian safety', 'Roads & Infrastructure'], ['Garbage & debris on roads', 'Solid Waste Management'],
];

function mulberry32(a) { return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const lerp = (a, b, t) => a + (b - a) * t;
const clamp01 = (x) => Math.max(0, Math.min(1, x));

/** Splits `n` into integer parts proportional to `weights` (largest remainder), so the parts always add up to n. */
export function apportion(n, weights) {
  const sum = weights.reduce((a, b) => a + b, 0) || 1;
  const raw = weights.map((w) => (n * w) / sum);
  const out = raw.map(Math.floor);
  let left = n - out.reduce((a, b) => a + b, 0);
  raw.map((r, i) => [r - Math.floor(r), i]).sort((a, b) => b[0] - a[0]).forEach(([, i]) => { if (left > 0) { out[i]++; left--; } });
  return out;
}

export function demoSeed() {
  const r = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(SEED_KEY);
  return r ? Number(JSON.parse(r.value).seed) : DEFAULT_SEED;
}

const cache = new Map();
/** The 31 district records for a seed (cached). */
export function generateDistrictDemo(seed = demoSeed()) {
  if (cache.has(seed)) return cache.get(seed);
  const asOf = '2026-11-28T18:00:00Z';
  const districts = KARNATAKA_DISTRICTS.map((d, i) => {
    const rnd = mulberry32(seed * 31 + i * 7919 + 1);
    const q = rnd(); // latent service quality: good districts tend to be good on every measure (realistic, not uniform noise)
    const mix = () => clamp01(0.82 * q + 0.18 * rnd());
    const total = Math.round(lerp(120, 1500, rnd()));
    let pendingPct = lerp(0.30, 0.05, mix());
    const reviewPct = lerp(0.15, 0.02, mix());
    let resolvedPct = 1 - pendingPct - reviewPct; // 0.55 .. 0.93
    if (resolvedPct > 0.9) { pendingPct += resolvedPct - 0.9; resolvedPct = 0.9; } // keep resolved within 50-90%
    const under_review = Math.max(Math.ceil(total * 0.02), Math.min(Math.floor(total * 0.15), Math.round(total * reviewPct)));
    let pending = Math.max(Math.ceil(total * 0.05), Math.round(total * pendingPct));
    // whole numbers can push resolved just past 90%: move the excess to pending
    pending += Math.max(0, total - pending - under_review - Math.floor(total * 0.9));
    const resolved = total - pending - under_review; // status counts always add up to the total
    const reopened = Math.min(resolved, Math.round(total * lerp(0.10, 0.0, mix())));
    const sla = lerp(0.55, 0.98, mix());
    const avgDays = lerp(12, 1, mix());
    const overdue = Math.round(pending * lerp(0.8, 0.15, mix()));
    const m = { sla_compliance: sla, resolution_rate: resolved / total, median_resolution_hours: avgDays * 24, overdue_rate: overdue / total, reopened_rate: reopened / total };
    const { score, contributions, component_scores } = scoreFromMetrics(m);
    // Category breakdown: complaints and resolved split across categories; both add up to the district totals.
    const weights = DEMO_CATEGORIES.map((_, k) => (k === 0 ? 2.2 : 1) * (0.4 + rnd()));
    const counts = apportion(total, weights);
    const resolvedBy = apportion(resolved, counts);
    const categories = DEMO_CATEGORIES.map(([name, department], k) => ({ category: name, department, complaints: counts[k], resolved: resolvedBy[k] }));
    // Six months of scores ending at the current score; better districts drift upward.
    const history = [score];
    for (let k = 1; k < 6; k++) history.unshift(Math.max(40, Math.min(99, Math.round((history[0] - (q - 0.45) * 3 + (rnd() - 0.5) * 4) * 10) / 10)));
    const months = Array.from({ length: 6 }, (_, k) => new Date(Date.UTC(2026, 5 + k, 1)).toISOString().slice(0, 7));
    const slaPrev = clamp01(sla - (q - 0.4) * 0.08 - (rnd() - 0.5) * 0.06);
    return {
      district_id: d.code, code: d.code, district_name: d.name, state: 'Karnataka', aliases: d.aliases,
      total, resolved, pending, under_review, open: pending + under_review, overdue, reopened, critical: Math.round(total * lerp(0.02, 0.08, rnd())),
      confirmed_unresolved: 0, confirmed_unresolved_rate: 0, ...m, avg_resolution_hours: Math.round(avgDays * 24 * 10) / 10,
      score, contributions, component_scores, band: bandOf(score), eligible: true,
      trend_pp: Math.round((sla - slaPrev) * 1000) / 10, categories,
      history: months.map((month, k) => ({ month, score: history[k] })),
    };
  });
  districts.sort((a, b) => b.score - a.score || b.total - a.total || a.district_name.localeCompare(b.district_name));
  districts.forEach((d, i) => { d.rank = i + 1; });
  const out = { seed, as_of: asOf, period: { from: '2026-06-01', to: '2026-11-28' }, districts };
  cache.set(seed, out);
  return out;
}

/** Admin action: a new random seed (a different, still reproducible, demo dataset). */
export function regenerateDemo(userId) {
  const seed = crypto.randomInt(1, 2 ** 31 - 1);
  db.prepare(`INSERT INTO app_settings (key, value, updated_by, updated_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`).run(SEED_KEY, JSON.stringify({ seed }), userId, now());
  return seed;
}
