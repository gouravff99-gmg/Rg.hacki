// District performance ranking. Pure functions over complaint rows so the method is reproducible and testable.

export const MIN_COMPLAINTS = 3; // districts with fewer eligible complaints are listed but not ranked
export const SPEED_CEILING_HOURS = 336; // 14 days: median resolution at/above this scores 0 for speed
export const WEIGHTS = { resolution_rate: 0.30, sla_compliance: 0.30, overdue_free: 0.20, speed: 0.10, unconfirmed: 0.10 };

export const METHODOLOGY = [
  `Only non-rejected complaints count. Districts with fewer than ${MIN_COMPLAINTS} are shown but not ranked.`,
  'Resolution rate = resolved ÷ complaints.',
  'SLA compliance = resolved within the SLA deadline ÷ resolved.',
  'Overdue rate = open complaints past their deadline ÷ complaints.',
  'Citizen-confirmed unresolved rate = open complaints with at least one "still broken" confirmation ÷ complaints.',
  `Speed = 1 − median resolution hours ÷ ${SPEED_CEILING_HOURS} (floored at 0).`,
  `Score (0–100) = ${WEIGHTS.resolution_rate * 100}% resolution rate + ${WEIGHTS.sla_compliance * 100}% SLA compliance + ${WEIGHTS.overdue_free * 100}% (1 − overdue rate) + ${WEIGHTS.speed * 100}% speed + ${WEIGHTS.unconfirmed * 100}% (1 − confirmed-unresolved rate).`,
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
    const med = median(resolved.map((r) => hoursBetween(r.created_at, r.resolved_at)));
    const m = {
      resolution_rate: resolved.length / total,
      sla_compliance: resolved.length ? met.length / resolved.length : null,
      overdue_rate: overdue.length / total,
      confirmed_unresolved_rate: confirmedOpen.length / total,
      median_resolution_hours: med,
    };
    const speed = med === null ? 0 : Math.max(0, 1 - med / SPEED_CEILING_HOURS);
    const score = 100 * (WEIGHTS.resolution_rate * m.resolution_rate + WEIGHTS.sla_compliance * (m.sla_compliance ?? 0)
      + WEIGHTS.overdue_free * (1 - m.overdue_rate) + WEIGHTS.speed * speed + WEIGHTS.unconfirmed * (1 - m.confirmed_unresolved_rate));
    const sla = (from, to) => {
      const w = resolved.filter((r) => { const t = new Date(r.resolved_at).getTime(); return t >= from && t < to; });
      return w.length ? w.filter((r) => r.resolved_at <= r.due_at).length / w.length : null;
    };
    const cur = sla(d30, now + 1), prev = sla(d60, d30);
    return {
      district_id: id, district_name: name, total, resolved: resolved.length, open: open.length, overdue: overdue.length,
      confirmed_unresolved: confirmedOpen.length, ...m,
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

/** Deterministic synthetic complaint rows for presentation only. Never stored; responses are flagged synthetic. */
export function syntheticRows(districts, nowIso = new Date().toISOString(), seed = 2026) {
  let s = seed >>> 0;
  const rand = () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const now = new Date(nowIso).getTime();
  const rows = [];
  for (const d of districts.slice(0, 12)) {
    const n = 5 + Math.floor(rand() * 40);
    const skill = 0.35 + rand() * 0.6; // hidden per-district efficiency
    for (let i = 0; i < n; i++) {
      const created = now - rand() * 60 * 86400e3;
      const slaH = [24, 72, 168, 336][Math.floor(rand() * 4)];
      const due = created + slaH * 3600e3;
      const resolvedFlag = rand() < skill;
      const resolveH = slaH * (0.3 + (1.4 - skill) * rand() * 1.6);
      const resolvedAt = created + resolveH * 3600e3;
      const isResolved = resolvedFlag && resolvedAt < now;
      rows.push({
        district_id: d.id, district_name: d.name, status: isResolved ? 'resolved' : 'in_progress',
        created_at: new Date(created).toISOString(), due_at: new Date(due).toISOString(),
        resolved_at: isResolved ? new Date(resolvedAt).toISOString() : null,
        confirmations: !isResolved && rand() < 0.3 ? 1 + Math.floor(rand() * 4) : 0,
      });
    }
  }
  return rows;
}
