// District performance ranking. Pure functions over complaint rows so the method is reproducible and testable.

export const MIN_COMPLAINTS = 3; // districts with fewer eligible complaints are listed but not ranked
export const SPEED_CEILING_HOURS = 336; // 14 days: median resolution at/above this scores 0 for speed
// Weights from the published methodology (JAN SUVIDHA district rankings). Every component is a 0-100 rate where higher is better.
export const WEIGHTS = { sla_compliance: 0.30, resolution_rate: 0.25, speed: 0.20, pending_performance: 0.15, reopen_free: 0.10 };
export const COMPONENT_LABELS = {
  sla_compliance: 'SLA compliance', resolution_rate: 'Resolution rate', speed: 'Resolution speed', pending_performance: 'Pending complaints', reopen_free: 'Not reopened',
};
// Score bands shared by the leaderboard and the map (the frontend uses the same thresholds from the API response).
export const BANDS = [
  { key: 'excellent', label: 'Excellent', min: 80 }, { key: 'good', label: 'Good', min: 72 },
  { key: 'moderate', label: 'Moderate', min: 64 }, { key: 'needs_improvement', label: 'Needs improvement', min: 0 },
];
export const bandOf = (score) => (score === null || score === undefined ? null : BANDS.find((b) => score >= b.min).key);

export const METHODOLOGY = [
  `Only non-rejected complaints count. Districts with fewer than ${MIN_COMPLAINTS} complaints in the period are shown as "Insufficient data" and are not ranked.`,
  'SLA compliance (30%) = complaints resolved within their SLA deadline ÷ complaints resolved.',
  'Resolution rate (25%) = complaints resolved ÷ complaints received.',
  `Resolution speed (20%) = 1 − median resolution time ÷ ${SPEED_CEILING_HOURS / 24} days (a median of ${SPEED_CEILING_HOURS / 24} days or more scores 0).`,
  'Pending complaints (15%) = 1 − open complaints already past their SLA deadline ÷ complaints received.',
  'Not reopened (10%) = 1 − complaints reopened by the citizen after "resolution" ÷ complaints received.',
  'Overall score (0–100) = the weighted sum of the five components, each on a 0–100 scale. Higher is better.',
  'Every component is a rate, so a district is not rewarded or penalised for its population or the number of complaints it receives. A component with no data (e.g. nothing resolved yet) counts as 0.',
  'Performance bands (map and leaderboard): Excellent 80+, Good 72–79.9, Moderate 64–71.9, Needs improvement below 64.',
  'Trend = change in SLA compliance between complaints resolved in the last 30 days and the 30 days before (percentage points).',
];

/**
 * The scoring formula, shared by complaint-level data (live) and district-level data (demo). Rates are 0..1;
 * returns the 0-100 score, each component's 0-100 value, and the points each one contributes.
 */
export function scoreFromMetrics({ sla_compliance, resolution_rate, median_resolution_hours, overdue_rate, reopened_rate }) {
  const speed = median_resolution_hours === null || median_resolution_hours === undefined ? 0 : Math.max(0, 1 - median_resolution_hours / SPEED_CEILING_HOURS);
  const components = { sla_compliance: sla_compliance ?? 0, resolution_rate, speed, pending_performance: 1 - overdue_rate, reopen_free: 1 - reopened_rate };
  const parts = Object.fromEntries(Object.entries(WEIGHTS).map(([k, w]) => [k, w * components[k]]));
  return {
    score: Math.round(1000 * Object.values(parts).reduce((a, b) => a + b, 0)) / 10,
    contributions: Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, Math.round(v * 1000) / 10])),
    component_scores: Object.fromEntries(Object.entries(components).map(([k, v]) => [k, Math.round(v * 1000) / 10])),
  };
}

function median(xs) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

const hoursBetween = (a, b) => (new Date(b) - new Date(a)) / 3600e3;

/**
 * @param rows [{district_id, district_name, status, created_at, resolved_at, due_at, confirmations}]
 * @param nowIso current time (ISO)
 */
export function rankDistricts(rows, nowIso = new Date().toISOString()) {
  const now = new Date(nowIso).getTime();
  const groups = new Map();
  for (const r of rows) {
    if (r.status === 'rejected' || r.district_id == null) continue;
    if (!groups.has(r.district_id)) groups.set(r.district_id, { id: r.district_id, name: r.district_name, items: [] });
    groups.get(r.district_id).items.push(r);
  }
  const d30 = now - 30 * 86400e3, d60 = now - 60 * 86400e3;
  const out = [...groups.values()].map(({ id, name, items }) => {
    const total = items.length;
    const resolved = items.filter((r) => r.status === 'resolved' && r.resolved_at);
    const open = items.filter((r) => r.status !== 'resolved');
    const met = resolved.filter((r) => r.resolved_at <= r.due_at);
    const overdue = open.filter((r) => new Date(r.due_at).getTime() < now);
    const confirmedOpen = open.filter((r) => (r.confirmations || 0) > 0);
    const times = resolved.map((r) => hoursBetween(r.created_at, r.resolved_at));
    const med = median(times);
    const reopened = items.filter((r) => (r.reopened_count || 0) > 0);
    const m = {
      resolution_rate: resolved.length / total,
      sla_compliance: resolved.length ? met.length / resolved.length : null,
      overdue_rate: overdue.length / total,
      confirmed_unresolved_rate: confirmedOpen.length / total,
      median_resolution_hours: med,
      avg_resolution_hours: times.length ? times.reduce((a, b) => a + b, 0) / times.length : null,
      reopened_rate: reopened.length / total,
    };
    const { score, contributions, component_scores } = scoreFromMetrics(m);
    const sla = (from, to) => {
      const w = resolved.filter((r) => { const t = new Date(r.resolved_at).getTime(); return t >= from && t < to; });
      return w.length ? w.filter((r) => r.resolved_at <= r.due_at).length / w.length : null;
    };
    const cur = sla(d30, now + 1), prev = sla(d60, d30);
    const first = items[0];
    return {
      district_id: id, district_name: name, state: first.state || null, total, resolved: resolved.length, open: open.length,
      under_review: open.filter((r) => r.status === 'under_review').length, pending: open.filter((r) => r.status !== 'under_review').length, overdue: overdue.length,
      confirmed_unresolved: confirmedOpen.length, reopened: reopened.length, critical: items.filter((r) => r.critical).length, ...m, contributions,
      component_scores, score, band: total >= MIN_COMPLAINTS ? bandOf(score) : null,
      trend_pp: cur === null || prev === null ? null : Math.round((cur - prev) * 1000) / 10,
      eligible: total >= MIN_COMPLAINTS,
    };
  });
  const ranked = out.filter((d) => d.eligible).sort((a, b) => b.score - a.score || b.total - a.total || a.district_name.localeCompare(b.district_name));
  ranked.forEach((d, i) => { d.rank = i + 1; });
  const unranked = out.filter((d) => !d.eligible).sort((a, b) => b.total - a.total).map((d) => ({ ...d, rank: null }));
  return [...ranked, ...unranked];
}


/** Mean score of the ranked districts in each state (for "compared with the state average"). */
export function stateSummary(districts) {
  const by = new Map();
  for (const d of districts) {
    const k = d.state || 'Unknown';
    if (!by.has(k)) by.set(k, { state: k, districts: 0, ranked: 0, total: 0, resolved: 0, pending: 0, scoreSum: 0, slaSum: 0 });
    const s = by.get(k);
    s.districts++; s.total += d.total; s.resolved += d.resolved; s.pending += d.pending;
    if (d.rank) { s.ranked++; s.scoreSum += d.score; s.slaSum += d.sla_compliance ?? 0; }
  }
  return [...by.values()].map(({ scoreSum, slaSum, ...s }) => ({
    ...s, average_score: s.ranked ? Math.round((scoreSum / s.ranked) * 10) / 10 : null, average_sla: s.ranked ? slaSum / s.ranked : null,
    resolution_rate: s.total ? s.resolved / s.total : null,
  })).sort((a, b) => (b.average_score ?? -1) - (a.average_score ?? -1));
}

/** Monthly score of one group (district or department), for "performance history": complaints received in each month. */
export function monthlyHistory(rows, months, nowIso) {
  const end = new Date(nowIso);
  const out = [];
  for (let i = months - 1; i >= 0; i--) {
    const from = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() - i, 1));
    const to = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() - i + 1, 1));
    const inMonth = rows.filter((r) => r.created_at >= from.toISOString() && r.created_at < to.toISOString()).map((r) => ({ ...r, district_id: 'x', district_name: 'x' }));
    const d = rankDistricts(inMonth, (to < end ? to : end).toISOString())[0];
    out.push({ month: from.toISOString().slice(0, 7), complaints: inMonth.length, score: d && d.eligible ? d.score : null, sla_compliance: d?.sla_compliance ?? null });
  }
  return out;
}

/** Aggregate-only view for the public API: an explicit allow-list, so no personal or complaint-level field can leak. */
export const PUBLIC_FIELDS = ['rank', 'code', 'district_name', 'state', 'score', 'band', 'eligible', 'total', 'resolved', 'pending', 'under_review', 'overdue', 'reopened',
  'resolution_rate', 'sla_compliance', 'median_resolution_hours', 'avg_resolution_hours', 'trend_pp', 'component_scores', 'contributions', 'categories', 'history'];
export const publicDistrict = (d) => Object.fromEntries(PUBLIC_FIELDS.map((k) => [k, d[k] ?? null]));
