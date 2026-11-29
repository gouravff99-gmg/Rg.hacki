// District performance ranking. Pure functions over complaint rows so the method is reproducible and testable.

export const MIN_COMPLAINTS = 3; // districts with fewer eligible complaints are listed but not ranked
export const SPEED_CEILING_HOURS = 336; // 14 days: median resolution at/above this scores 0 for speed
export const WEIGHTS = { resolution_rate: 0.25, sla_compliance: 0.25, overdue_free: 0.20, speed: 0.10, unconfirmed: 0.10, reopen_free: 0.10 };

export const METHODOLOGY = [
  `Only non-rejected complaints count. Districts with fewer than ${MIN_COMPLAINTS} are shown but not ranked.`,
  'Resolution rate = resolved ÷ complaints.',
  'SLA compliance = resolved within the SLA deadline ÷ resolved.',
  'Overdue rate = open complaints past their deadline ÷ complaints.',
  'Citizen-confirmed unresolved rate = open complaints with at least one "still broken" confirmation ÷ complaints.',
  'Reopened rate = complaints the citizen reopened as "still broken" after resolution ÷ complaints (a fix that did not hold).',
  `Speed = 1 − median resolution hours ÷ ${SPEED_CEILING_HOURS} (floored at 0).`,
  `Score (0–100) = ${WEIGHTS.resolution_rate * 100}% resolution rate + ${WEIGHTS.sla_compliance * 100}% SLA compliance + ${WEIGHTS.overdue_free * 100}% (1 − overdue rate) + ${WEIGHTS.speed * 100}% speed + ${WEIGHTS.unconfirmed * 100}% (1 − confirmed-unresolved rate) + ${WEIGHTS.reopen_free * 100}% (1 − reopened rate). Each district's breakdown shows the points from every component.`,
  'Every component is a rate, so a district is not penalised for receiving more complaints. Missing components (e.g. no resolved complaints yet) count as 0.',
  'Trend = SLA compliance of complaints resolved in the last 30 days minus the previous 30 days (percentage points).',
];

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
    const speed = med === null ? 0 : Math.max(0, 1 - med / SPEED_CEILING_HOURS);
    const parts = {
      resolution_rate: WEIGHTS.resolution_rate * m.resolution_rate, sla_compliance: WEIGHTS.sla_compliance * (m.sla_compliance ?? 0),
      overdue_free: WEIGHTS.overdue_free * (1 - m.overdue_rate), speed: WEIGHTS.speed * speed,
      unconfirmed: WEIGHTS.unconfirmed * (1 - m.confirmed_unresolved_rate), reopen_free: WEIGHTS.reopen_free * (1 - m.reopened_rate),
    };
    const score = 100 * Object.values(parts).reduce((a, b) => a + b, 0);
    const contributions = Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, Math.round(v * 1000) / 10]));
    const sla = (from, to) => {
      const w = resolved.filter((r) => { const t = new Date(r.resolved_at).getTime(); return t >= from && t < to; });
      return w.length ? w.filter((r) => r.resolved_at <= r.due_at).length / w.length : null;
    };
    const cur = sla(d30, now + 1), prev = sla(d60, d30);
    return {
      district_id: id, district_name: name, total, resolved: resolved.length, open: open.length, pending: open.length, overdue: overdue.length,
      confirmed_unresolved: confirmedOpen.length, reopened: reopened.length, critical: items.filter((r) => r.critical).length, ...m, contributions,
      score: Math.round(score * 10) / 10,
      trend_pp: cur === null || prev === null ? null : Math.round((cur - prev) * 1000) / 10,
      eligible: total >= MIN_COMPLAINTS,
    };
  });
  const ranked = out.filter((d) => d.eligible).sort((a, b) => b.score - a.score || b.total - a.total || a.district_name.localeCompare(b.district_name));
  ranked.forEach((d, i) => { d.rank = i + 1; });
  const unranked = out.filter((d) => !d.eligible).sort((a, b) => b.total - a.total).map((d) => ({ ...d, rank: null }));
  return [...ranked, ...unranked];
}

