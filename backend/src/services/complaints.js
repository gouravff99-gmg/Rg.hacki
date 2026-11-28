import { db, now, tx } from '../db.js';
import { bad, forbidden, notFound } from '../errors.js';
import { findDuplicates, haversine } from './duplicates.js';
import { notify, adminIds, staffIds } from './notify.js';

export const STATUSES = ['submitted', 'under_review', 'assigned', 'in_progress', 'resolved', 'rejected'];
export const PRIORITIES = ['low', 'medium', 'high', 'critical'];
export const STATUS_LABEL = { submitted: 'Submitted', under_review: 'Under Review', assigned: 'Assigned', in_progress: 'In Progress', resolved: 'Resolved', rejected: 'Rejected' };

// Allowed status transitions and which roles may perform them. Assignment has its own action.
export const TRANSITIONS = {
  submitted: { under_review: ['admin'], rejected: ['admin'] },
  under_review: { rejected: ['admin'] },
  assigned: { in_progress: ['admin', 'staff'], under_review: ['admin'] },
  in_progress: { resolved: ['admin', 'staff'], assigned: ['admin'] },
  resolved: { in_progress: ['admin'] },
  rejected: { under_review: ['admin'] },
};

// SLA state computed in SQL from real timestamps. at_risk = less than 25% of the window left.
export const SLA_SQL = (p = 'c') => `CASE
  WHEN ${p}.status = 'rejected' THEN 'closed'
  WHEN ${p}.status = 'resolved' THEN CASE WHEN ${p}.resolved_at <= ${p}.due_at THEN 'met' ELSE 'breached' END
  WHEN julianday(:now) > julianday(${p}.due_at) THEN 'overdue'
  WHEN (julianday(${p}.due_at) - julianday(:now)) < 0.25 * (julianday(${p}.due_at) - julianday(${p}.created_at)) THEN 'at_risk'
  ELSE 'on_track' END`;

export const slaHours = (priority) => db.prepare('SELECT hours FROM sla_policies WHERE priority = ?').get(priority)?.hours ?? 168;
export const addHours = (iso, h) => new Date(new Date(iso).getTime() + h * 3600e3).toISOString();

const insEvent = db.prepare(`INSERT INTO complaint_events (complaint_id, type, from_status, to_status, message, visibility, actor_id, created_at)
  VALUES (:complaint_id, :type, :from_status, :to_status, :message, :visibility, :actor_id, :created_at)`);
export function addEvent(e) {
  insEvent.run({ from_status: null, to_status: null, message: null, visibility: 'public', actor_id: null, created_at: now(), ...e });
}

export function nextCode(year) {
  const { value } = db.prepare(`INSERT INTO id_counters (year, value) VALUES (?, 1)
    ON CONFLICT(year) DO UPDATE SET value = value + 1 RETURNING value`).get(year);
  return `CIV-${year}-${String(value).padStart(6, '0')}`;
}

/** Row-level access scope for a user. Returns SQL fragment + params. */
export function scopeFor(user, p = 'c') {
  if (user.role === 'admin') return { sql: '1=1', params: {} };
  if (user.role === 'staff') return { sql: `${p}.department_id = :scope_dept`, params: { scope_dept: user.department_id ?? -1 } };
  return { sql: `${p}.citizen_id = :scope_user`, params: { scope_user: user.id } };
}

const BASE_SELECT = `SELECT c.id, c.code, c.title, c.description, c.status, c.priority, c.address, c.lat, c.lng, c.is_demo,
  c.created_at, c.updated_at, c.assigned_at, c.due_at, c.resolved_at, c.duplicate_of,
  c.category_id, cat.name AS category_name, cat.slug AS category_slug,
  c.department_id, d.name AS department_name,
  c.citizen_id, u.name AS citizen_name,
  c.district_id, dist.name AS district_name,
  c.ai_assisted, c.input_language, c.suggested_priority, c.suggested_department_id, sd.name AS suggested_department_name,
  (SELECT COUNT(*) FROM complaint_confirmations cc WHERE cc.complaint_id = c.id) AS confirmations,
  (SELECT MAX(created_at) FROM complaint_confirmations cc WHERE cc.complaint_id = c.id) AS last_confirmed_at,
  ${SLA_SQL()} AS sla_state,
  (SELECT COUNT(*) FROM duplicate_suggestions ds WHERE ds.complaint_id = c.id AND ds.status = 'pending') AS pending_duplicates,
  (SELECT message FROM complaint_events e WHERE e.complaint_id = c.id AND e.visibility = 'public' AND e.message IS NOT NULL ORDER BY e.created_at DESC, e.id DESC LIMIT 1) AS latest_update
  FROM complaints c
  JOIN categories cat ON cat.id = c.category_id
  JOIN users u ON u.id = c.citizen_id
  LEFT JOIN departments d ON d.id = c.department_id
  LEFT JOIN districts dist ON dist.id = c.district_id
  LEFT JOIN departments sd ON sd.id = c.suggested_department_id`;

const SORTS = { pressure: 'x.confirmations', created_at: 'x.created_at', due_at: 'x.due_at', priority: "CASE x.priority WHEN 'critical' THEN 4 WHEN 'high' THEN 3 WHEN 'medium' THEN 2 ELSE 1 END", status: 'x.status', code: 'x.code', title: 'x.title' };
const SLA_STATES = ['on_track', 'at_risk', 'overdue', 'met', 'breached', 'closed'];

export function listComplaints(user, q = {}) {
  const scope = scopeFor(user);
  const where = [scope.sql];
  const params = { ...scope.params, now: now() };
  if (q.q) { where.push('(c.code LIKE :q OR c.title LIKE :q OR c.description LIKE :q OR c.address LIKE :q)'); params.q = `%${String(q.q).slice(0, 100)}%`; }
  if (STATUSES.includes(q.status)) { where.push('c.status = :status'); params.status = q.status; }
  if (q.status === 'open') where.push("c.status NOT IN ('resolved','rejected')");
  if (PRIORITIES.includes(q.priority)) { where.push('c.priority = :priority'); params.priority = q.priority; }
  if (q.category) { where.push('c.category_id = :category'); params.category = Number(q.category); }
  if (q.department === 'none') where.push('c.department_id IS NULL');
  else if (q.department) { where.push('c.department_id = :department'); params.department = Number(q.department); }
  if (q.location === '1') where.push('c.lat IS NOT NULL AND c.lng IS NOT NULL');
  if (q.district === 'none') where.push('c.district_id IS NULL');
  else if (q.district) { where.push('c.district_id = :district'); params.district = Number(q.district); }
  let sql = `SELECT * FROM (${BASE_SELECT} WHERE ${where.join(' AND ')}) x`;
  if (SLA_STATES.includes(q.sla)) { sql += ' WHERE x.sla_state = :sla'; params.sla = q.sla; }
  const total = db.prepare(`SELECT COUNT(*) AS n FROM (${sql})`).get(params).n;
  const sortCol = SORTS[q.sort] || SORTS.created_at;
  const order = q.order === 'asc' ? 'ASC' : 'DESC';
  const pageSize = Math.min(Math.max(Number(q.pageSize) || 20, 1), 500);
  const page = Math.max(Number(q.page) || 1, 1);
  const rows = db.prepare(`${sql} ORDER BY ${sortCol} ${order}, x.id DESC LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`).all(params);
  return { items: rows.map(({ description, ...r }) => ({ ...r, excerpt: description.slice(0, 160) })), total, page, pageSize };
}

/** Loads a complaint the user is allowed to see, else 404 (never reveals existence of others' complaints). */
export function loadForUser(user, code) {
  const scope = scopeFor(user);
  const row = db.prepare(`${BASE_SELECT} WHERE c.code = :code AND ${scope.sql}`).get({ ...scope.params, code: String(code), now: now() });
  if (!row) throw notFound('Complaint not found');
  return row;
}

export function getDetail(user, code) {
  const c = loadForUser(user, code);
  const internal = user.role !== 'citizen';
  const events = db.prepare(`SELECT e.id, e.type, e.from_status, e.to_status, e.message, e.visibility, e.created_at, u.name AS actor_name, u.role AS actor_role
    FROM complaint_events e LEFT JOIN users u ON u.id = e.actor_id
    WHERE e.complaint_id = ? ${internal ? '' : "AND e.visibility = 'public'"} ORDER BY e.created_at ASC, e.id ASC`).all(c.id)
    // Citizens see the role of officials, not their names.
    .map((e) => (internal || e.actor_role === 'citizen' ? e : { ...e, actor_name: e.actor_role === 'admin' ? 'Civic administration' : 'Department official' }));
  const attachments = db.prepare(`SELECT a.id, a.kind, a.source, a.original_name, a.mime, a.size, a.created_at, u.role AS uploader_role,
    ${internal ? 'u.name' : "CASE WHEN u.role = 'citizen' THEN u.name WHEN u.role = 'staff' THEN 'Department official' ELSE 'Civic administration' END"} AS uploader_name
    FROM attachments a LEFT JOIN users u ON u.id = a.uploader_id WHERE a.complaint_id = ? ORDER BY a.id`).all(c.id);
  const confirmationList = user.role === 'admin'
    ? db.prepare(`SELECT cc.id, cc.note, cc.after_resolution, cc.created_at, u.name AS user_name FROM complaint_confirmations cc
        JOIN users u ON u.id = cc.user_id WHERE cc.complaint_id = ? ORDER BY cc.created_at DESC`).all(c.id)
    : undefined;
  const confirmedByMe = !!db.prepare('SELECT 1 FROM complaint_confirmations WHERE complaint_id = ? AND user_id = ?').get(c.id, user.id);
  const linked = db.prepare(`SELECT code, title, status, created_at FROM complaints WHERE duplicate_of = ? ORDER BY created_at`).all(c.id);
  const lastDeptUpdate = db.prepare(`SELECT MAX(e.created_at) AS at FROM complaint_events e JOIN users u ON u.id = e.actor_id
    WHERE e.complaint_id = ? AND u.role IN ('staff','admin') AND e.type IN ('status','note','evidence','assignment')`).get(c.id).at;
  const firstReport = [c.created_at, ...linked.map((l) => l.created_at)].sort()[0];
  const accountability = {
    reports: 1 + linked.length,
    confirmations: c.confirmations,
    last_confirmed_at: c.last_confirmed_at,
    first_reported_at: firstReport,
    last_department_update_at: lastDeptUpdate,
    sla_state: c.sla_state,
  };
  const open = !['resolved', 'rejected'].includes(c.status);
  const staleHours = lastDeptUpdate ? (Date.now() - new Date(lastDeptUpdate)) / 3600e3 : (Date.now() - new Date(c.created_at)) / 3600e3;
  accountability.attention_reasons = [
    c.sla_state === 'overdue' && 'Past its SLA deadline',
    open && c.confirmations >= 3 && `${c.confirmations} citizens confirm it is still unresolved`,
    open && staleHours > 72 && 'No official update in over 72 hours',
  ].filter(Boolean);
  let duplicates = [];
  if (user.role === 'admin') {
    duplicates = db.prepare(`SELECT ds.id, ds.score, ds.text_score, ds.distance_m, ds.reasons, ds.status, o.code AS candidate_code, o.title AS candidate_title, o.status AS candidate_status, o.created_at AS candidate_created_at
      FROM duplicate_suggestions ds JOIN complaints o ON o.id = ds.candidate_id WHERE ds.complaint_id = ? ORDER BY ds.score DESC`).all(c.id)
      .map((d) => ({ ...d, reasons: JSON.parse(d.reasons) }));
  }
  const duplicateOf = c.duplicate_of ? db.prepare('SELECT code, title FROM complaints WHERE id = ?').get(c.duplicate_of) : null;
  const { citizen_name, ...rest } = c;
  return {
    ...rest,
    ...(internal ? { citizen_name } : {}),
    events, attachments, duplicates, duplicate_of: duplicateOf,
    confirmation_list: confirmationList, confirmed_by_me: confirmedByMe, linked_reports: linked, accountability,
    original_text: internal || c.citizen_id === user.id ? db.prepare('SELECT original_text FROM complaints WHERE id = ?').get(c.id).original_text : undefined,
    sla_hours: slaHours(c.priority),
    allowed_transitions: Object.entries(TRANSITIONS[c.status] || {}).filter(([, roles]) => roles.includes(user.role)).map(([s]) => s),
  };
}

const insAttachmentStmt = db.prepare('INSERT INTO attachments (complaint_id, uploader_id, kind, stored_name, original_name, mime, size, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
const insAttachment = { run: (cid, uid, kind, f, t) => insAttachmentStmt.run(cid, uid, kind, f.stored_name, f.original_name, f.mime, f.size, f.source === 'camera' ? 'camera' : 'upload', t) };

export function createComplaint(user, input, files = []) {
  const category = db.prepare('SELECT * FROM categories WHERE id = ? AND active = 1').get(input.category_id);
  if (!category) throw bad('Please choose a valid category', { field: 'category_id' });
  if (input.district_id && !db.prepare('SELECT 1 FROM districts WHERE id = ?').get(input.district_id)) throw bad('Please choose a valid district', { field: 'district_id' });
  if (input.suggested_department_id && !db.prepare('SELECT 1 FROM departments WHERE id = ?').get(input.suggested_department_id)) throw bad('Unknown department', { field: 'suggested_department_id' });
  const t = input.created_at || now(); // created_at override is only used by tests
  // Priority and assignment stay administrative decisions: AI/citizen suggestions are stored separately for the admin to review.
  const priority = category.default_priority;
  return tx(() => {
    const code = nextCode(new Date(t).getUTCFullYear());
    const { lastInsertRowid } = db.prepare(`INSERT INTO complaints (code, title, description, category_id, citizen_id, priority, status, address, lat, lng, is_demo,
      district_id, original_text, input_language, ai_assisted, suggested_department_id, suggested_priority, created_at, updated_at, due_at)
      VALUES (?, ?, ?, ?, ?, ?, 'submitted', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(code, input.title, input.description, category.id, user.id, priority,
      input.address ?? null, input.lat ?? null, input.lng ?? null, input.is_demo ? 1 : 0,
      input.district_id ?? null, input.original_text ?? null, input.input_language ?? null, input.ai_assisted ? 1 : 0,
      input.suggested_department_id ?? null, input.suggested_priority ?? null, t, t, addHours(t, slaHours(priority)));
    const id = Number(lastInsertRowid);
    addEvent({ complaint_id: id, type: 'status', to_status: 'submitted', message: 'Complaint submitted', actor_id: user.id, created_at: t });
    for (const f of files) insAttachment.run(id, user.id, 'evidence', f, t);
    // Duplicate suggestions against non-rejected complaints from the last 90 days. Never auto-rejects: admins review.
    const pool = db.prepare(`SELECT id, title, description, category_id, lat, lng FROM complaints
      WHERE id != ? AND status != 'rejected' AND duplicate_of IS NULL AND created_at >= ?`).all(id, addHours(t, -90 * 24));
    const dups = findDuplicates({ id, title: input.title, description: input.description, category_id: category.id, lat: input.lat ?? null, lng: input.lng ?? null }, pool);
    for (const d of dups) {
      db.prepare('INSERT INTO duplicate_suggestions (complaint_id, candidate_id, score, text_score, distance_m, reasons, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(id, d.id, d.score, d.text_score, d.distance_m, JSON.stringify(d.reasons), t);
    }
    notify([user.id], id, `Complaint ${code} received`, `"${input.title}" was submitted and is awaiting review.`, t);
    notify(adminIds(), id, `New complaint ${code}`, `${category.name}: ${input.title}${dups.length ? ` (${dups.length} possible duplicate${dups.length > 1 ? 's' : ''} flagged)` : ''}`, t);
    return { id, code, duplicates: dups.length };
  });
}

const touch = (id, extra = '', params = {}) => db.prepare(`UPDATE complaints SET updated_at = :t ${extra} WHERE id = :id`).run({ t: now(), id, ...params });

export function assignDepartment(user, code, departmentId, note) {
  if (user.role !== 'admin') throw forbidden();
  const c = loadForUser(user, code);
  if (['resolved', 'rejected'].includes(c.status)) throw bad('Closed complaints cannot be reassigned. Reopen it first.');
  const dept = db.prepare('SELECT * FROM departments WHERE id = ?').get(departmentId);
  if (!dept) throw bad('Department not found', { field: 'department_id' });
  if (dept.id === c.department_id) throw bad(`Already assigned to ${dept.name}`);
  tx(() => {
    const t = now();
    const moveStatus = ['submitted', 'under_review'].includes(c.status);
    touch(c.id, `, department_id = :dept, assigned_at = :t ${moveStatus ? ", status = 'assigned'" : ''}`, { dept: dept.id });
    addEvent({ complaint_id: c.id, type: 'assignment', from_status: c.status, to_status: moveStatus ? 'assigned' : c.status, message: `Assigned to ${dept.name}${c.department_name ? ` (previously ${c.department_name})` : ''}`, actor_id: user.id, created_at: t });
    if (note) addEvent({ complaint_id: c.id, type: 'note', message: note, visibility: 'internal', actor_id: user.id, created_at: t });
    notify([c.citizen_id], c.id, `${c.code} assigned to ${dept.name}`, 'Your complaint has been routed to the responsible department.');
    notify(staffIds(dept.id), c.id, `New assignment ${c.code}`, `${c.title} (${c.priority} priority)`);
  });
}

export function setPriority(user, code, priority) {
  if (user.role !== 'admin') throw forbidden();
  const c = loadForUser(user, code);
  if (c.priority === priority) return;
  tx(() => {
    touch(c.id, ', priority = :p, due_at = :due', { p: priority, due: addHours(c.created_at, slaHours(priority)) });
    addEvent({ complaint_id: c.id, type: 'priority', message: `Priority changed from ${c.priority} to ${priority}`, visibility: 'internal', actor_id: user.id });
  });
}

export function changeStatus(user, code, to, message) {
  const c = loadForUser(user, code);
  const allowed = TRANSITIONS[c.status]?.[to];
  if (!allowed) throw bad(`Cannot move from ${STATUS_LABEL[c.status]} to ${STATUS_LABEL[to] || to}`);
  if (!allowed.includes(user.role)) throw forbidden();
  if ((to === 'resolved' || to === 'rejected') && !message) throw bad(`A ${to === 'resolved' ? 'resolution summary' : 'reason'} is required`, { field: 'message' });
  tx(() => {
    const t = now();
    const extra = to === 'resolved' ? ', resolved_at = :t' : (c.status === 'resolved' ? ', resolved_at = NULL' : '');
    touch(c.id, `, status = :to ${extra}`, { to });
    addEvent({ complaint_id: c.id, type: 'status', from_status: c.status, to_status: to, message: message || `Status changed to ${STATUS_LABEL[to]}`, actor_id: user.id, created_at: t });
    const body = message ? `${STATUS_LABEL[to]}: ${message}` : `Your complaint is now ${STATUS_LABEL[to]}.`;
    notify([c.citizen_id], c.id, to === 'resolved' ? `${c.code} resolved` : `${c.code} is now ${STATUS_LABEL[to]}`, body);
    if (user.role === 'staff' && to === 'resolved') notify(adminIds(), c.id, `${c.code} resolved by ${c.department_name}`, message);
  });
}

/** type: note (internal, or shared with citizen), clarification (admin -> citizen), comment (citizen reply). */
export function addNote(user, code, { type, message, shared }) {
  const c = loadForUser(user, code);
  if (user.role === 'citizen' && type !== 'comment') throw forbidden();
  if (user.role !== 'citizen' && type === 'comment') throw bad('Officials add notes, not comments');
  if (type === 'clarification' && user.role !== 'admin') throw forbidden();
  const visibility = type === 'note' && !shared ? 'internal' : 'public';
  tx(() => {
    touch(c.id);
    addEvent({ complaint_id: c.id, type, message, visibility, actor_id: user.id });
    if (type === 'clarification') notify([c.citizen_id], c.id, `Clarification requested on ${c.code}`, message);
    else if (type === 'note' && shared) notify([c.citizen_id], c.id, `Update on ${c.code}`, message);
    else if (type === 'comment') notify([...adminIds(), ...(c.department_id ? staffIds(c.department_id) : [])], c.id, `Citizen replied on ${c.code}`, message);
  });
}

export function addResolutionEvidence(user, code, files) {
  if (user.role === 'citizen') throw forbidden();
  const c = loadForUser(user, code);
  if (!files.length) throw bad('Please attach at least one file');
  tx(() => {
    const t = now();
    for (const f of files) insAttachment.run(c.id, user.id, 'resolution', f, t);
    touch(c.id);
    addEvent({ complaint_id: c.id, type: 'evidence', message: `${files.length} resolution evidence file${files.length > 1 ? 's' : ''} uploaded`, actor_id: user.id, created_at: t });
  });
}

export function reviewDuplicate(user, id, action) {
  if (user.role !== 'admin') throw forbidden();
  const s = db.prepare(`SELECT ds.*, c.code, o.code AS candidate_code FROM duplicate_suggestions ds
    JOIN complaints c ON c.id = ds.complaint_id JOIN complaints o ON o.id = ds.candidate_id WHERE ds.id = ?`).get(id);
  if (!s) throw notFound('Suggestion not found');
  if (s.status !== 'pending') throw bad('This suggestion was already reviewed');
  tx(() => {
    const t = now();
    db.prepare('UPDATE duplicate_suggestions SET status = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ?').run(action === 'confirm' ? 'confirmed' : 'dismissed', user.id, t, id);
    if (action === 'confirm') {
      db.prepare('UPDATE complaints SET duplicate_of = ?, updated_at = ? WHERE id = ?').run(s.candidate_id, t, s.complaint_id);
      // Remaining pending suggestions for this complaint are moot once one is confirmed.
      db.prepare("UPDATE duplicate_suggestions SET status = 'dismissed', reviewed_by = ?, reviewed_at = ? WHERE complaint_id = ? AND status = 'pending'").run(user.id, t, s.complaint_id);
      addEvent({ complaint_id: s.complaint_id, type: 'duplicate', message: `Linked as a duplicate of ${s.candidate_code}`, actor_id: user.id, created_at: t });
    } else {
      addEvent({ complaint_id: s.complaint_id, type: 'duplicate', message: `Duplicate suggestion ${s.candidate_code} dismissed`, visibility: 'internal', actor_id: user.id, created_at: t });
    }
  });
}

export function listDuplicateQueue(status = 'pending') {
  return db.prepare(`SELECT ds.id, ds.score, ds.text_score, ds.distance_m, ds.reasons, ds.status, ds.created_at,
    c.code, c.title, c.status AS complaint_status, cat.name AS category_name,
    o.code AS candidate_code, o.title AS candidate_title, o.status AS candidate_status
    FROM duplicate_suggestions ds JOIN complaints c ON c.id = ds.complaint_id JOIN complaints o ON o.id = ds.candidate_id
    JOIN categories cat ON cat.id = c.category_id
    WHERE ds.status = ? ORDER BY ds.created_at DESC, ds.score DESC LIMIT 200`).all(status)
    .map((d) => ({ ...d, reasons: JSON.parse(d.reasons) }));
}

export function stats(user) {
  const scope = scopeFor(user);
  const p = { ...scope.params, now: now() };
  const W = scope.sql;
  const one = (sql, extra = {}) => db.prepare(sql).get({ ...p, ...extra });
  const all = (sql, extra = {}) => db.prepare(sql).all({ ...p, ...extra });
  const totals = one(`SELECT COUNT(*) AS total,
    SUM(status IN ('submitted','under_review')) AS pending_review,
    SUM(status IN ('assigned','in_progress')) AS active,
    SUM(status = 'assigned') AS assigned,
    SUM(status = 'in_progress') AS in_progress,
    SUM(status = 'resolved') AS resolved,
    SUM(status = 'rejected') AS rejected
    FROM complaints c WHERE ${W}`);
  const sla = all(`SELECT sla_state AS key, COUNT(*) AS n FROM (SELECT ${SLA_SQL()} AS sla_state FROM complaints c WHERE ${W}) GROUP BY sla_state`);
  const res = one(`SELECT AVG((julianday(resolved_at) - julianday(created_at)) * 24) AS avg_hours, COUNT(*) AS n FROM complaints c WHERE ${W} AND status = 'resolved' AND resolved_at IS NOT NULL`);
  const byStatus = all(`SELECT status AS key, COUNT(*) AS n FROM complaints c WHERE ${W} GROUP BY status`);
  const byCategory = all(`SELECT cat.name AS key, COUNT(*) AS n FROM complaints c JOIN categories cat ON cat.id = c.category_id WHERE ${W} GROUP BY cat.id ORDER BY n DESC`);
  const byDepartment = all(`SELECT COALESCE(d.name, 'Unassigned') AS key, d.id AS id, COUNT(*) AS n,
    SUM(c.status NOT IN ('resolved','rejected')) AS open,
    SUM(c.status = 'resolved') AS resolved,
    SUM(c.status NOT IN ('resolved','rejected') AND julianday(:now) > julianday(c.due_at)) AS overdue,
    SUM(c.status = 'resolved' AND c.resolved_at <= c.due_at) AS met,
    AVG(CASE WHEN c.status = 'resolved' THEN (julianday(c.resolved_at) - julianday(c.created_at)) * 24 END) AS avg_hours
    FROM complaints c LEFT JOIN departments d ON d.id = c.department_id WHERE ${W} GROUP BY d.id ORDER BY n DESC`);
  const since = new Date(Date.now() - 29 * 86400e3).toISOString().slice(0, 10);
  const created = all(`SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS n FROM complaints c WHERE ${W} AND created_at >= :since GROUP BY day`, { since });
  const resolved = all(`SELECT substr(resolved_at, 1, 10) AS day, COUNT(*) AS n FROM complaints c WHERE ${W} AND resolved_at >= :since GROUP BY day`, { since });
  const trend = [];
  for (let i = 0; i < 30; i++) {
    const day = new Date(Date.now() - (29 - i) * 86400e3).toISOString().slice(0, 10);
    trend.push({ day, created: created.find((r) => r.day === day)?.n || 0, resolved: resolved.find((r) => r.day === day)?.n || 0 });
  }
  const internal = user.role !== 'citizen';
  const activity = all(`SELECT e.id, e.type, e.to_status, e.message, e.created_at, c.code, c.title, ${internal ? 'u.name' : "CASE WHEN u.role = 'citizen' THEN u.name ELSE 'Civic team' END"} AS actor_name
    FROM complaint_events e JOIN complaints c ON c.id = e.complaint_id LEFT JOIN users u ON u.id = e.actor_id
    WHERE ${W} ${internal ? '' : "AND e.visibility = 'public'"} ORDER BY e.created_at DESC, e.id DESC LIMIT 12`);
  const pendingDuplicates = user.role === 'admin' ? db.prepare("SELECT COUNT(*) AS n FROM duplicate_suggestions WHERE status = 'pending'").get().n : 0;
  const slaMap = Object.fromEntries(sla.map((r) => [r.key, r.n]));
  return {
    totals: Object.fromEntries(Object.entries(totals).map(([k, v]) => [k, v || 0])),
    sla: slaMap,
    overdue: slaMap.overdue || 0,
    avgResolutionHours: res.avg_hours === null ? null : Math.round(res.avg_hours * 10) / 10,
    resolvedCount: res.n,
    byStatus, byCategory, byDepartment, trend, activity, pendingDuplicates,
    topConfirmed: internal ? all(`SELECT c.code, c.title, c.status, d.name AS department_name, COUNT(cc.id) AS confirmations, MAX(cc.created_at) AS last_confirmed_at
      FROM complaints c JOIN complaint_confirmations cc ON cc.complaint_id = c.id LEFT JOIN departments d ON d.id = c.department_id
      WHERE ${W} AND c.status NOT IN ('rejected') GROUP BY c.id ORDER BY confirmations DESC, last_confirmed_at DESC LIMIT 5`) : [],
  };
}

/* ===================== v2: districts, confirmations, community, similar, heatmap ===================== */

export function setDistrict(user, code, districtId) {
  if (user.role !== 'admin') throw forbidden();
  const c = loadForUser(user, code);
  const d = districtId ? db.prepare('SELECT id, name FROM districts WHERE id = ?').get(districtId) : null;
  if (districtId && !d) throw bad('District not found', { field: 'district_id' });
  if ((c.district_id ?? null) === (d?.id ?? null)) return;
  tx(() => {
    touch(c.id, ', district_id = :d', { d: d?.id ?? null });
    addEvent({ complaint_id: c.id, type: 'note', message: d ? `District set to ${d.name}` : 'District cleared', visibility: 'internal', actor_id: user.id });
  });
}

const publicComplaint = (code) => db.prepare('SELECT id, code, title, status, citizen_id, department_id FROM complaints WHERE code = ?').get(String(code));

/** "Still broken" confirmation by a citizen. One per citizen per complaint (enforced by a UNIQUE constraint). */
export function confirmUnresolved(user, code, note) {
  if (user.role !== 'citizen') throw forbidden('Only citizens can confirm that an issue is still unresolved');
  const c = publicComplaint(code);
  if (!c) throw notFound('Complaint not found');
  if (c.status === 'rejected') throw bad('This complaint was closed by the administration');
  const own = c.citizen_id === user.id;
  if (own && c.status !== 'resolved') throw bad('You reported this issue. Other citizens can confirm it; you can add a reply on your complaint instead.');
  const afterResolution = c.status === 'resolved' ? 1 : 0;
  const t = now();
  try {
    db.prepare('INSERT INTO complaint_confirmations (complaint_id, user_id, note, after_resolution, created_at) VALUES (?, ?, ?, ?, ?)').run(c.id, user.id, note || null, afterResolution, t);
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) throw bad('You have already confirmed this issue');
    throw e;
  }
  const count = db.prepare('SELECT COUNT(*) AS n FROM complaint_confirmations WHERE complaint_id = ?').get(c.id).n;
  const what = afterResolution ? 'reports the problem is NOT fixed after resolution' : 'confirms the problem is still unresolved';
  const recipients = c.department_id ? [...staffIds(c.department_id), ...adminIds()] : adminIds();
  notify(recipients, c.id, `${c.code}: a citizen ${what}`, `${count} unique confirmation${count > 1 ? 's' : ''} so far.${note ? ` Note: ${note}` : ''}`, t);
  if (!own) notify([c.citizen_id], c.id, `Another citizen confirmed ${c.code}`, `${count} citizen${count > 1 ? 's have' : ' has'} confirmed this issue is still unresolved.`, t);
  return { confirmations: count };
}

export function withdrawConfirmation(user, code) {
  const c = publicComplaint(code);
  if (!c) throw notFound('Complaint not found');
  db.prepare('DELETE FROM complaint_confirmations WHERE complaint_id = ? AND user_id = ?').run(c.id, user.id);
  return { confirmations: db.prepare('SELECT COUNT(*) AS n FROM complaint_confirmations WHERE complaint_id = ?').get(c.id).n };
}

// Public projection for citizens: no reporter identity, description, evidence or internal data.
const COMMUNITY_SELECT = `SELECT c.id, c.code, c.title, c.status, c.address, c.lat, c.lng, c.created_at, c.resolved_at,
  cat.name AS category_name, cat.slug AS category_slug, d.name AS department_name,
  (SELECT COUNT(*) FROM complaint_confirmations cc WHERE cc.complaint_id = c.id) AS confirmations,
  (SELECT MAX(created_at) FROM complaint_confirmations cc WHERE cc.complaint_id = c.id) AS last_confirmed_at,
  EXISTS (SELECT 1 FROM complaint_confirmations cc WHERE cc.complaint_id = c.id AND cc.user_id = :me) AS confirmed_by_me,
  (c.citizen_id = :me) AS mine
  FROM complaints c JOIN categories cat ON cat.id = c.category_id LEFT JOIN departments d ON d.id = c.department_id`;
const shapeCommunity = ({ id, ...r }) => ({ ...r, confirmed_by_me: !!r.confirmed_by_me, mine: !!r.mine });

/** Open (or resolved in the last 30 days) located complaints, optionally within radius_km of lat/lng. */
export function communityComplaints(user, q = {}) {
  const params = { me: user.id, since: addHours(now(), -30 * 24) };
  const where = ["c.status != 'rejected'", 'c.duplicate_of IS NULL', 'c.lat IS NOT NULL', "(c.status != 'resolved' OR c.resolved_at >= :since)"];
  if (q.category) { where.push('c.category_id = :category'); params.category = Number(q.category); }
  let rows = db.prepare(`${COMMUNITY_SELECT} WHERE ${where.join(' AND ')} ORDER BY c.created_at DESC LIMIT 500`).all(params);
  const lat = Number(q.lat), lng = Number(q.lng);
  if (q.lat !== undefined && Number.isFinite(lat) && Number.isFinite(lng)) {
    const r = Math.min(Math.max(Number(q.radius_km) || 5, 0.1), 50) * 1000;
    rows = rows.map((x) => ({ ...x, distance_m: Math.round(haversine({ lat, lng }, x)) })).filter((x) => x.distance_m <= r).sort((a, b) => a.distance_m - b.distance_m);
  }
  return rows.map(shapeCommunity);
}

/** Similar open reports for a draft, so citizens can confirm an existing report. Read-only; never blocks submission. */
export function similarComplaints(user, input) {
  const pool = db.prepare(`SELECT id, title, description, category_id, lat, lng FROM complaints
    WHERE status NOT IN ('rejected','resolved') AND duplicate_of IS NULL AND created_at >= ?`).all(addHours(now(), -90 * 24));
  const hits = findDuplicates({ title: input.title, description: input.description, category_id: input.category_id, lat: input.lat ?? null, lng: input.lng ?? null }, pool, { limit: 3 });
  return hits.map((h) => ({
    ...shapeCommunity(db.prepare(`${COMMUNITY_SELECT} WHERE c.id = :id`).get({ me: user.id, id: h.id })),
    score: h.score, reasons: h.reasons, distance_m: h.distance_m,
  }));
}

/**
 * Grid-binned complaint concentration from real coordinates; complaints without coordinates are counted separately.
 * measure: all | open | overdue. Levels: high >= max(3, 67% of busiest cell); moderate >= max(2, 34%); otherwise low.
 * Officials see the (scoped) complaints inside each cell; citizens get aggregated counts only.
 */
export function heatmap(user, q = {}) {
  const official = user.role !== 'citizen';
  const scope = official ? scopeFor(user) : { sql: '1=1', params: {} };
  const params = { ...scope.params, now: now() };
  const where = [scope.sql, "c.status != 'rejected'"];
  if (q.category) { where.push('c.category_id = :category'); params.category = Number(q.category); }
  if (q.from) { where.push('c.created_at >= :from'); params.from = new Date(String(q.from)).toISOString(); }
  if (q.to) { where.push('c.created_at < :to'); params.to = new Date(new Date(String(q.to)).getTime() + 86400e3).toISOString(); }
  const rows = db.prepare(`SELECT c.code, c.title, c.status, c.lat, c.lng, c.due_at FROM complaints c WHERE ${where.join(' AND ')}`).all(params);
  const isOpen = (r) => r.status !== 'resolved';
  const isOverdue = (r) => isOpen(r) && r.due_at < params.now;
  const measure = ['open', 'overdue'].includes(q.measure) ? q.measure : 'all';
  const keep = measure === 'open' ? isOpen : measure === 'overdue' ? isOverdue : () => true;
  const totals = { all: rows.length, open: rows.filter(isOpen).length, overdue: rows.filter(isOverdue).length };
  const chosen = rows.filter(keep);
  const located = chosen.filter((r) => r.lat !== null && r.lng !== null);
  const cellM = Math.min(Math.max(Number(q.cell_m) || 500, 100), 20000);
  const meanLat = located.length ? located.reduce((s, r) => s + r.lat, 0) / located.length : 0;
  const dLat = cellM / 111320, dLng = cellM / (111320 * Math.max(Math.cos((meanLat * Math.PI) / 180), 0.01));
  const cells = new Map();
  for (const r of located) {
    const i = Math.floor(r.lat / dLat), j = Math.floor(r.lng / dLng);
    const k = `${i}:${j}`;
    if (!cells.has(k)) cells.set(k, { south: i * dLat, west: j * dLng, north: (i + 1) * dLat, east: (j + 1) * dLng, n: 0, items: [] });
    const cell = cells.get(k);
    cell.n += 1;
    cell.items.push({ code: r.code, title: r.title, status: r.status, overdue: isOverdue(r) });
  }
  const max = Math.max(0, ...[...cells.values()].map((c) => c.n));
  const highMin = Math.max(3, Math.ceil(0.67 * max)), modMin = Math.max(2, Math.ceil(0.34 * max));
  const out = [...cells.values()].map(({ items, ...c }) => ({ ...c, level: c.n >= highMin ? 'high' : c.n >= modMin ? 'moderate' : 'low', ...(official ? { items } : {}) }));
  return { measure, cell_m: cellM, totals, located: located.length, unlocated: chosen.length - located.length, thresholds: { moderate: modMin, high: highMin }, cells: out };
}
