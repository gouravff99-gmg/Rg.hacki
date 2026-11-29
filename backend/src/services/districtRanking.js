// District performance ranking: one service for the public leaderboard and the admin analytics, so both use the same
// data, the same formula (ranking.js) and the same labels. Live mode reads the complaints table; demo mode reads the
// separate seeded district-level dataset (districtDemo.js) and never touches real records.
import fs from 'node:fs';
import { db, now } from '../db.js';
import { rankDistricts, stateSummary, monthlyHistory, scoreFromMetrics, METHODOLOGY, MIN_COMPLAINTS, WEIGHTS, BANDS, COMPONENT_LABELS } from './ranking.js';
import { geoFile } from './demo.js';
import { KARNATAKA_DISTRICTS, districtByName } from './karnatakaDistricts.js';
import { generateDistrictDemo, demoSeed } from './districtDemo.js';

export const DEMO_LABEL = 'DEMO DATA — SIMULATED RESULTS — NOT OFFICIAL GOVERNMENT STATISTICS';
export const LIVE_LABEL = 'Live JAN SUVIDHA complaint records. Computed by this application; not official government statistics.';

// Older / alternate spellings from the master list, so "Mysore" or "Davangere" finds the official district name.
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z]/g, '');
const NAME_INDEX = new Map();
for (const d of KARNATAKA_DISTRICTS) for (const a of [d.name, ...d.aliases]) if (!NAME_INDEX.has(norm(a))) NAME_INDEX.set(norm(a), d.name);
export const canonicalDistrict = (name) => NAME_INDEX.get(norm(name)) || name;

let centroidCache;
/** Official district centroids from the processed KSRSAC boundaries (Karnataka), name -> [lat, lng]. */
function officialCentroids() {
  if (centroidCache) return centroidCache;
  centroidCache = new Map();
  const f = geoFile('districts');
  if (f) {
    try { for (const ft of JSON.parse(fs.readFileSync(f, 'utf8')).features) if (ft.properties?.centroid) centroidCache.set(norm(ft.properties.name), ft.properties.centroid); }
    catch { /* boundaries unreadable: centroids stay empty (no "nearby" list) */ }
  }
  return centroidCache;
}

function liveRows() {
  return db.prepare(`SELECT c.district_id, dist.name AS district_name, COALESCE(c.state, 'Karnataka') AS state, c.status, c.created_at, c.resolved_at, c.due_at,
      c.reopened_count, (c.priority = 'critical') AS critical, cat.name AS category, dep.name AS department,
      (SELECT COUNT(*) FROM complaint_confirmations cc WHERE cc.complaint_id = c.id) AS confirmations
    FROM complaints c JOIN districts dist ON dist.id = c.district_id JOIN categories cat ON cat.id = c.category_id
    LEFT JOIN departments dep ON dep.id = c.department_id`).all();
}

const isoDay = (s) => (/^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) ? s : null);

/** Live complaint rows after the optional category / date filters (dates filter on the day a complaint was received). */
export function sourceRows({ category, from, to } = {}) {
  let rows = liveRows();
  if (category) rows = rows.filter((r) => r.category === category);
  const f = isoDay(from), tt = isoDay(to);
  if (f) rows = rows.filter((r) => r.created_at >= f);
  if (tt) rows = rows.filter((r) => r.created_at < `${tt}T23:59:59.999Z`);
  return rows;
}

const haversine = (a, b) => {
  const R = 6371, toR = Math.PI / 180, dLat = (b[0] - a[0]) * toR, dLng = (b[1] - a[1]) * toR;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * toR) * Math.cos(b[0] * toR) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};

/** Live mode: complaint-level ranking plus each district's category breakdown and six-month history. */
function liveDistricts(filters) {
  const rows = sourceRows(filters);
  const asOf = now();
  const districts = rankDistricts(rows, asOf);
  for (const d of districts) {
    const mine = rows.filter((r) => r.district_id === d.district_id);
    const cats = new Map();
    for (const r of mine) {
      const c = cats.get(r.category) || { category: r.category, department: r.department || null, complaints: 0, resolved: 0 };
      c.complaints++; if (r.status === 'resolved') c.resolved++;
      cats.set(r.category, c);
    }
    d.categories = [...cats.values()].sort((a, b) => b.complaints - a.complaints);
    d.history = monthlyHistory(mine, 6, asOf).map(({ month, score }) => ({ month, score }));
  }
  const dates = rows.map((r) => r.created_at).sort();
  return { districts, asOf, period: { from: isoDay(filters.from) || dates[0]?.slice(0, 10) || null, to: isoDay(filters.to) || asOf.slice(0, 10) } };
}

/** The ranking for one source, with the state average, centroids, nearby districts and the reporting period. */
export function buildRanking(source, filters = {}) {
  const demo = source === 'demo';
  let districts, asOf, period;
  if (demo) {
    const g = generateDistrictDemo();
    districts = g.districts.map((d) => ({ ...d })); asOf = g.as_of; period = g.period;
  } else ({ districts, asOf, period } = liveDistricts(filters));
  for (const d of districts) {
    const m = districtByName(d.district_name);
    d.code = d.code || m?.code || null;
    d.aliases = m?.aliases || [];
    d.centroid = officialCentroids().get(norm(d.district_name)) || null;
  }
  for (const d of districts) {
    d.nearby = !d.centroid ? [] : districts.filter((o) => o !== d && o.centroid)
      .map((o) => [o.district_name, haversine(d.centroid, o.centroid)]).sort((a, b) => a[1] - b[1]).slice(0, 4).map(([n]) => n);
  }
  return {
    source: demo ? 'demo' : 'live', synthetic: demo, label: demo ? DEMO_LABEL : LIVE_LABEL,
    dataset: demo ? { seed: demoSeed(), districts: districts.length, kind: 'district-level simulated figures (seeded)' } : null,
    period, as_of: asOf, generated_at: now(), min_complaints: MIN_COMPLAINTS, weights: WEIGHTS, component_labels: COMPONENT_LABELS, bands: BANDS,
    methodology: demo ? [...METHODOLOGY, 'Demo data: every district figure is simulated from a fixed random seed, then scored with this same formula; resolution speed uses the simulated average resolution time.'] : METHODOLOGY,
    districts, states: stateSummary(districts),
  };
}

/** Department-wise performance with the same formula (departments in place of districts). */
export function departmentRanking(source, filters = {}) {
  if (source === 'demo') {
    // Demo: departments aggregated from the simulated category breakdowns of all districts.
    const by = new Map();
    for (const d of generateDistrictDemo().districts) for (const c of d.categories) {
      const x = by.get(c.department) || { department: c.department, total: 0, resolved: 0, slaW: 0, hoursW: 0, overdue: 0, reopened: 0 };
      x.total += c.complaints; x.resolved += c.resolved; x.slaW += d.sla_compliance * c.resolved; x.hoursW += d.median_resolution_hours * c.resolved;
      x.overdue += d.overdue_rate * c.complaints; x.reopened += d.reopened_rate * c.complaints; // district rates, weighted by this category's share
      by.set(c.department, x);
    }
    const rows = [...by.values()].map((x) => {
      const m = { sla_compliance: x.slaW / x.resolved, resolution_rate: x.resolved / x.total, median_resolution_hours: x.hoursW / x.resolved, overdue_rate: x.overdue / x.total, reopened_rate: x.reopened / x.total };
      const { score } = scoreFromMetrics(m);
      return { department: x.department, score, total: x.total, resolved: x.resolved, pending: x.total - x.resolved, sla_compliance: m.sla_compliance, resolution_rate: m.resolution_rate, median_resolution_hours: m.median_resolution_hours, eligible: true };
    }).sort((a, b) => b.score - a.score);
    rows.forEach((r, i) => { r.rank = i + 1; });
    return rows;
  }
  const rows = sourceRows(filters).filter((r) => r.department).map((r) => ({ ...r, district_id: r.department, district_name: r.department, state: null }));
  return rankDistricts(rows, now()).map(({ district_name, rank, score, total, resolved, pending, sla_compliance, resolution_rate, median_resolution_hours, eligible }) =>
    ({ department: district_name, rank, score, total, resolved, pending, sla_compliance, resolution_rate, median_resolution_hours, eligible }));
}

/** Six-month score history of one district. */
export function districtHistory(source, district, filters = {}) {
  if (source === 'demo') return (generateDistrictDemo().districts.find((d) => d.district_name === district)?.history || []).map((h) => ({ ...h, complaints: null }));
  const rows = sourceRows({ category: filters.category }).filter((r) => r.district_name === district);
  return monthlyHistory(rows, 6, now());
}

// ---- which source the public leaderboard shows (administrators choose; live only once verified records exist) ----
const KEY = 'ranking_public_source';
/** Live records are "verified" for public ranking once at least one district has enough complaints with an official outcome. */
export function liveVerified() {
  return rankDistricts(liveRows(), now()).some((d) => d.rank && d.resolved > 0);
}
export function publicSource() {
  const v = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(KEY)?.value;
  return v === 'live' && liveVerified() ? 'live' : 'demo';
}
export function setPublicSource(source, userId) {
  if (!['demo', 'live'].includes(source)) return { ok: false, error: 'Unknown source' };
  if (source === 'live' && !liveVerified()) return { ok: false, error: `Live mode needs verified records: at least one district with ${MIN_COMPLAINTS} or more complaints and a resolved outcome.` };
  db.prepare(`INSERT INTO app_settings (key, value, updated_by, updated_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`).run(KEY, source, userId, now());
  return { ok: true, source };
}

/** The signed-in citizen's district: from their most recent complaint that has one (their own data only). */
export function citizenDistrict(user) {
  if (!user || user.role !== 'citizen') return null;
  const r = db.prepare(`SELECT dist.name FROM complaints c JOIN districts dist ON dist.id = c.district_id
    WHERE c.citizen_id = ? ORDER BY c.created_at DESC LIMIT 1`).get(user.id);
  return r ? canonicalDistrict(r.name) : null;
}
