// SLA escalation (Rule Engine responsibility; deterministic; demo tiers configurable by admins in SQLite). A periodic sweep
// compares each open complaint's elapsed time with its own SLA window and records each level once per deadline, keeping
// history across reopen or priority change. Department managers and/or administrators are notified.
import { db, now, tx, ESCALATION_POLICY_LABEL } from '../db.js';
import { notify, adminIds, staffIds } from './notify.js';
import { RULES } from './rules.js';

const setting = (key, fallback) => db.prepare('SELECT value FROM escalation_settings WHERE key = ?').get(key)?.value ?? fallback;

export function getEscalationConfig() {
  const levels = db.prepare('SELECT level, when_window_used, label, notify FROM escalation_config ORDER BY level').all()
    .map((l) => ({ ...l, when_window_used: Number(l.when_window_used), notify: JSON.parse(l.notify) }));
  return {
    policy_label: setting('policy_label', ESCALATION_POLICY_LABEL),
    is_demo_configuration: true,
    sweep_minutes: Number(setting('sweep_minutes', RULES.escalation.sweep_minutes)),
    levels,
  };
}

export function saveEscalationConfig({ levels, sweep_minutes }) {
  return tx(() => {
    const up = db.prepare('UPDATE escalation_config SET when_window_used = ?, label = ?, notify = ?, updated_at = ? WHERE level = ?');
    for (const l of levels) up.run(l.when_window_used, l.label, JSON.stringify(l.notify), now(), l.level);
    db.prepare("UPDATE escalation_settings SET value = ?, updated_at = ? WHERE key = 'sweep_minutes'").run(String(sweep_minutes), now());
    return getEscalationConfig();
  });
}

/** One sweep. at: ISO time (tests pass a later time). Returns escalations created. */
export function runEscalations(at = now()) {
  const cfg = getEscalationConfig();
  const t = new Date(at).getTime();
  const open = db.prepare("SELECT id, code, title, department_id, created_at, due_at FROM complaints WHERE status NOT IN ('resolved','rejected') AND duplicate_of IS NULL").all();
  const created = [];
  for (const c of open) {
    const start = new Date(c.created_at).getTime(), due = new Date(c.due_at).getTime();
    const used = (t - start) / Math.max(due - start, 1);
    const have = new Set(db.prepare('SELECT level FROM complaint_escalations WHERE complaint_id = ? AND due_at = ?').all(c.id, c.due_at).map((r) => r.level));
    const fresh = cfg.levels.filter((l) => used >= l.when_window_used && !have.has(l.level));
    if (!fresh.length) continue;
    for (const l of fresh) db.prepare('INSERT OR IGNORE INTO complaint_escalations (complaint_id, level, reason, due_at, created_at) VALUES (?, ?, ?, ?, ?)').run(c.id, l.level, l.label, c.due_at, at);
    const top = fresh[fresh.length - 1]; // one notification for the highest new level
    const who = new Set();
    if (top.notify.includes('department') && c.department_id) staffIds(c.department_id).forEach((id) => who.add(id));
    if (top.notify.includes('admin') || !c.department_id) adminIds().forEach((id) => who.add(id));
    db.prepare("INSERT INTO complaint_events (complaint_id, type, message, visibility, actor_id, created_at) VALUES (?, 'note', ?, 'public', NULL, ?)")
      .run(c.id, `Escalated (level ${top.level}): ${top.label}`, at);
    notify([...who], c.id, `${c.code} escalated: ${top.label}`, `"${c.title}" reached escalation level ${top.level} (${cfg.policy_label}).`, at);
    created.push({ code: c.code, level: top.level, reason: top.label, policy_label: cfg.policy_label });
  }
  return created;
}

export const escalationsFor = (complaintId) => db.prepare('SELECT level, reason, due_at, created_at FROM complaint_escalations WHERE complaint_id = ? ORDER BY created_at, level').all(complaintId);

export function startEscalationSweep() {
  const run = () => {
    try { const n = runEscalations().length; if (n) console.log(`[civitrace] Escalated ${n} complaint(s)`); }
    catch (e) { console.error('[civitrace] escalation sweep failed', e); }
    const minutes = Math.min(Math.max(getEscalationConfig().sweep_minutes, 1), 1440);
    setTimeout(run, minutes * 60e3).unref();
  };
  run();
}
