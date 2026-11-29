// Field work: department managers assign workers; workers accept, start and submit completion reports with photos;
// managers (or admins) verify. A complaint with field assignments becomes "resolved" only through an approved verification.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { db, now, tx } from '../db.js';
import { config } from '../config.js';
import { bad, forbidden, notFound } from '../errors.js';
import { notify, adminIds } from './notify.js';
import { addEvent, loadForUser } from './complaints.js';

export const isWorker = (u) => u?.role === 'staff' && u.staff_role === 'worker';
export const isManager = (u) => u?.role === 'staff' && u.staff_role !== 'worker';
export const WORK_STATUS_LABEL = {
  worker_assigned: 'Worker assigned', accepted: 'Assignment accepted', in_progress: 'Work in progress',
  awaiting_verification: 'Work completed — awaiting verification', rework_requested: 'Rework requested', verified: 'Verified and resolved',
};
const ACTIVE = "('assigned','accepted','started','completed','reassignment_requested')";
const managerIds = (deptId) => db.prepare("SELECT id FROM users WHERE role = 'staff' AND staff_role != 'worker' AND department_id = ? AND active = 1").all(deptId).map((r) => r.id);
const workerLabel = (w) => `${w.name.split(' ')[0]} (${w.work_id})`;
const setWork = (id, workStatus, extra = '', params = {}) => db.prepare(`UPDATE complaints SET work_status = :ws, updated_at = :t ${extra} WHERE id = :id`).run({ ws: workStatus, t: now(), id, ...params });

/** Manager of the complaint's department, or an admin. */
function loadForManager(user, code) {
  if (!(user.role === 'admin' || isManager(user))) throw forbidden('Only the department manager or an administrator can do this');
  const c = loadForUser(user, code);
  if (!c.department_id) throw bad('Assign the complaint to a department first');
  return c;
}

function activeAssignment(user, c) {
  if (!isWorker(user)) throw forbidden('Only the assigned field worker can do this');
  const a = db.prepare(`SELECT * FROM worker_assignments WHERE complaint_id = ? AND worker_id = ? AND status IN ${ACTIVE}`).get(c.id, user.id);
  if (!a) throw forbidden('You are not assigned to this complaint');
  return a;
}

export function departmentWorkers(user, departmentId) {
  if (!(user.role === 'admin' || isManager(user))) throw forbidden();
  const dept = user.role === 'admin' ? Number(departmentId) : user.department_id;
  return db.prepare(`SELECT u.id, u.name, u.work_id, u.is_demo,
      (SELECT COUNT(*) FROM worker_assignments a JOIN complaints c ON c.id = a.complaint_id
        WHERE a.worker_id = u.id AND a.status IN ${ACTIVE} AND c.status NOT IN ('resolved','rejected')) AS open_assignments
    FROM users u WHERE u.role = 'staff' AND u.staff_role = 'worker' AND u.active = 1 AND u.department_id = ? ORDER BY u.name`).all(dept);
}

export function assignWorkers(user, code, workerIds, instructions) {
  const c = loadForManager(user, code);
  if (!['assigned', 'in_progress'].includes(c.status)) throw bad('Workers can be assigned only while the complaint is with the department (assigned or in progress)');
  const ids = [...new Set(workerIds.map(Number))];
  if (!ids.length || ids.some((x) => !Number.isInteger(x) || x <= 0)) throw bad('Choose at least one valid worker', { field: 'worker_ids' });
  const workers = ids.map((id) => db.prepare("SELECT id, name, work_id, department_id, staff_role, role, active FROM users WHERE id = ?").get(id));
  workers.forEach((w, i) => {
    if (!w || w.role !== 'staff' || w.staff_role !== 'worker' || !w.active) throw bad(`User ${ids[i]} is not an active field worker`, { field: 'worker_ids' });
    if (w.department_id !== c.department_id) throw forbidden(`${w.name} (${w.work_id}) does not belong to ${c.department_name}`);
    if (db.prepare(`SELECT 1 FROM worker_assignments WHERE complaint_id = ? AND worker_id = ? AND status != 'removed'`).get(c.id, w.id)) throw bad(`${w.name} (${w.work_id}) is already assigned to this complaint`);
  });
  tx(() => {
    const t = now();
    for (const w of workers) {
      db.prepare('INSERT INTO worker_assignments (complaint_id, worker_id, assigned_by, instructions, assigned_at) VALUES (?, ?, ?, ?, ?)').run(c.id, w.id, user.id, instructions || null, t);
      addEvent({ complaint_id: c.id, type: 'field', to_status: 'worker_assigned', message: `Field worker ${workerLabel(w)} assigned`, actor_id: user.id, created_at: t });
      notify([w.id], c.id, `New assignment ${c.code}`, `${c.title}${instructions ? ` — Instructions: ${instructions}` : ''}`, t);
    }
    if (instructions) addEvent({ complaint_id: c.id, type: 'note', message: `Instructions to field workers: ${instructions}`, visibility: 'internal', actor_id: user.id, created_at: t });
    // Don't move an ongoing job backwards when an extra worker joins.
    if (!['in_progress', 'awaiting_verification', 'rework_requested'].includes(c.work_status)) setWork(c.id, 'worker_assigned');
    notify([c.citizen_id], c.id, `Field worker assigned to ${c.code}`, `${c.department_name} assigned ${workers.length} field worker${workers.length > 1 ? 's' : ''} to your complaint.`, t);
  });
}

export function removeWorker(user, code, workerId, reason) {
  const c = loadForManager(user, code);
  const a = db.prepare(`SELECT a.*, u.name, u.work_id FROM worker_assignments a JOIN users u ON u.id = a.worker_id
    WHERE a.complaint_id = ? AND a.worker_id = ? AND a.status != 'removed'`).get(c.id, workerId);
  if (!a) throw notFound('This worker has no active assignment on this complaint');
  if (c.status === 'resolved') throw bad('The complaint is already resolved; assignment history is kept as is');
  tx(() => {
    const t = now();
    db.prepare("UPDATE worker_assignments SET status = 'removed', removed_at = ?, removed_by = ?, note = ? WHERE id = ?").run(t, user.id, reason || null, a.id);
    addEvent({ complaint_id: c.id, type: 'field', to_status: 'unassigned', message: `Field worker ${workerLabel(a)} removed from the assignment${reason ? `: ${reason}` : ''}`, visibility: 'internal', actor_id: user.id, created_at: t });
    notify([a.worker_id], c.id, `Removed from ${c.code}`, reason || 'Your manager removed you from this assignment.', t);
    const left = db.prepare(`SELECT COUNT(*) AS n FROM worker_assignments WHERE complaint_id = ? AND status IN ${ACTIVE}`).get(c.id).n;
    if (!left && c.work_status !== 'awaiting_verification') setWork(c.id, null);
  });
}

export function workerAction(user, code, action, note) {
  const c = loadForUser(user, code);
  const a = activeAssignment(user, c);
  if (['resolved', 'rejected'].includes(c.status)) throw bad('This complaint is closed');
  const t = now();
  const managers = managerIds(c.department_id);
  tx(() => {
    if (action === 'accept') {
      if (a.status !== 'assigned') throw bad('This assignment has already been accepted');
      db.prepare("UPDATE worker_assignments SET status = 'accepted', accepted_at = ? WHERE id = ?").run(t, a.id);
      addEvent({ complaint_id: c.id, type: 'field', to_status: 'accepted', message: `Field worker ${workerLabel(user)} accepted the assignment`, actor_id: user.id, created_at: t });
      if (c.work_status === 'worker_assigned') setWork(c.id, 'accepted');
      notify(managers, c.id, `${c.code}: assignment accepted`, `${user.name} (${user.work_id}) accepted the assignment.`, t);
    } else if (action === 'start') {
      if (!['assigned', 'accepted'].includes(a.status)) throw bad(a.status === 'started' ? 'Work has already started' : `Cannot start work from "${a.status}"`);
      db.prepare("UPDATE worker_assignments SET status = 'started', started_at = ?, accepted_at = COALESCE(accepted_at, ?) WHERE id = ?").run(t, t, a.id);
      if (c.status === 'assigned') {
        db.prepare("UPDATE complaints SET status = 'in_progress', updated_at = ? WHERE id = ?").run(t, c.id);
        addEvent({ complaint_id: c.id, type: 'status', from_status: 'assigned', to_status: 'in_progress', message: 'Field work started', actor_id: user.id, created_at: t });
      }
      addEvent({ complaint_id: c.id, type: 'field', to_status: 'started', message: `Field worker ${workerLabel(user)} started work on site`, actor_id: user.id, created_at: t });
      setWork(c.id, 'in_progress');
      notify([c.citizen_id], c.id, `Work started on ${c.code}`, 'A field worker has started work on your complaint.', t);
      notify(managers, c.id, `${c.code}: work started`, `${user.name} (${user.work_id}) started work.`, t);
    } else if (action === 'request_reassignment') {
      if (!note) throw bad('Please give a reason', { field: 'note' });
      db.prepare("UPDATE worker_assignments SET status = 'reassignment_requested', note = ? WHERE id = ?").run(note, a.id);
      addEvent({ complaint_id: c.id, type: 'field', to_status: 'reassignment_requested', message: `Field worker ${workerLabel(user)} requested reassignment: ${note}`, visibility: 'internal', actor_id: user.id, created_at: t });
      notify(managers, c.id, `${c.code}: reassignment requested`, `${user.name} (${user.work_id}): ${note}`, t);
    } else throw bad('Unknown action');
  });
}

const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/** files: rows from persistFiles(). Photos are mandatory; PDFs alone are not accepted as photographic evidence. */
export function submitCompletion(user, code, { description, remarks, phases = [] }, files) {
  const c = loadForUser(user, code);
  const a = activeAssignment(user, c);
  if (!['started'].includes(a.status)) throw bad(a.status === 'completed' ? 'You have already submitted a completion report; wait for verification' : 'Start the work before submitting a completion report');
  const phaseOf = (i) => (phases[i] === 'before' ? 'before' : 'after');
  if (files.filter((_, i) => phaseOf(i) === 'before').length > 2) throw bad('Add at most 2 before-work photos', { field: 'files' });
  if (!files.some((f, i) => phaseOf(i) === 'after' && f.mime.startsWith('image/'))) throw bad('At least one photograph of the completed work (after) is required', { field: 'files' });
  if (db.prepare("SELECT 1 FROM work_completions WHERE complaint_id = ? AND verification_status = 'pending'").get(c.id)) throw bad('Another completion report is already awaiting verification');
  // The citizen's original photographs cannot be reused as completion evidence.
  const original = new Set(db.prepare("SELECT stored_name, sha256 FROM attachments WHERE complaint_id = ? AND kind = 'evidence'").all(c.id)
    .map((r) => r.sha256 || (fs.existsSync(path.join(config.uploadDir, r.stored_name)) ? sha256(path.join(config.uploadDir, r.stored_name)) : null)));
  const hashes = files.map((f) => sha256(path.join(config.uploadDir, f.stored_name)));
  if (hashes.some((h, i) => phaseOf(i) === 'after' && original.has(h))) throw bad("The citizen's original complaint photo cannot be used as completion evidence. Upload a new photo of the completed work.", { field: 'files' });
  return tx(() => {
    const t = now();
    const { lastInsertRowid } = db.prepare('INSERT INTO work_completions (complaint_id, worker_id, assignment_id, description, remarks, submitted_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(c.id, user.id, a.id, description, remarks || null, t);
    const completionId = Number(lastInsertRowid);
    files.forEach((f, i) => db.prepare(`INSERT INTO attachments (complaint_id, uploader_id, kind, stored_name, original_name, mime, size, source, completion_id, sha256, phase, created_at)
      VALUES (?, ?, 'resolution', ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(c.id, user.id, f.stored_name, f.original_name, f.mime, f.size, f.source || 'upload', completionId, hashes[i], phaseOf(i), t));
    db.prepare("UPDATE worker_assignments SET status = 'completed', completed_at = ? WHERE id = ?").run(t, a.id);
    setWork(c.id, 'awaiting_verification');
    addEvent({ complaint_id: c.id, type: 'field', to_status: 'completed', message: `Repair completed by field worker ${workerLabel(user)} — awaiting department verification (${files.length} photo${files.length > 1 ? 's' : ''})`, actor_id: user.id, created_at: t });
    notify(managerIds(c.department_id), c.id, `${c.code}: completion evidence submitted`, `${user.name} (${user.work_id}) submitted ${files.length} photo${files.length > 1 ? 's' : ''} for verification.`, t);
    notify(adminIds(), c.id, `${c.code} is awaiting verification`, `Completion report submitted by ${user.work_id}.`, t);
    notify([c.citizen_id], c.id, `Repair completed on ${c.code}`, 'The field worker reported the repair as complete. The department is verifying it.', t);
    return { completion_id: completionId };
  });
}

/** decision: approve | rework | more_photos. Only approval resolves the complaint. */
export function verifyCompletion(user, code, decision, note) {
  const c = loadForManager(user, code);
  const comp = db.prepare("SELECT w.*, u.name, u.work_id FROM work_completions w JOIN users u ON u.id = w.worker_id WHERE w.complaint_id = ? AND w.verification_status = 'pending'").get(c.id);
  if (!comp) throw bad('There is no completion report awaiting verification');
  if (decision !== 'approve' && !note) throw bad('Give the reason so the worker knows what to fix', { field: 'note' });
  tx(() => {
    const t = now();
    if (decision === 'approve') {
      db.prepare("UPDATE work_completions SET verification_status = 'approved', verified_by = ?, verified_at = ?, verification_note = ? WHERE id = ?").run(user.id, t, note || null, comp.id);
      db.prepare("UPDATE complaints SET status = 'resolved', resolved_at = ?, work_status = 'verified', updated_at = ? WHERE id = ?").run(t, t, c.id);
      addEvent({ complaint_id: c.id, type: 'field', to_status: 'verified', message: `Completion evidence verified by the department${note ? `: ${note}` : ''}`, actor_id: user.id, created_at: t });
      addEvent({ complaint_id: c.id, type: 'status', from_status: c.status, to_status: 'resolved', message: comp.description, actor_id: user.id, created_at: t });
      const workers = db.prepare(`SELECT DISTINCT worker_id FROM worker_assignments WHERE complaint_id = ? AND status != 'removed'`).all(c.id).map((r) => r.worker_id);
      notify(workers, c.id, `${c.code}: completion approved`, 'Your completion report was verified. Thank you.', t);
      notify([c.citizen_id], c.id, `${c.code} resolved`, `Resolved and verified by the department: ${comp.description}`, t);
      notify(adminIds(), c.id, `${c.code} resolved`, `Verified by ${user.name}.`, t);
    } else {
      db.prepare("UPDATE work_completions SET verification_status = 'rejected', rejection_type = ?, verified_by = ?, verified_at = ?, verification_note = ? WHERE id = ?")
        .run(decision, user.id, t, note, comp.id);
      db.prepare("UPDATE worker_assignments SET status = 'started' WHERE id = ? AND status = 'completed'").run(comp.assignment_id);
      setWork(c.id, 'rework_requested');
      const label = decision === 'more_photos' ? 'Additional photographs requested' : 'Rework requested';
      addEvent({ complaint_id: c.id, type: 'field', to_status: 'rework', message: `${label} by the department`, actor_id: user.id, created_at: t });
      addEvent({ complaint_id: c.id, type: 'note', message: `${label}: ${note}`, visibility: 'internal', actor_id: user.id, created_at: t });
      notify([comp.worker_id], c.id, `${c.code}: ${label.toLowerCase()}`, note, t);
      notify(adminIds(), c.id, `${c.code}: ${label.toLowerCase()}`, `${user.name}: ${note}`, t);
    }
  });
}

/** Field-work section of the complaint detail, shaped per viewer (citizens get first name + Work ID only). */
export function fieldWorkFor(user, c) {
  const official = user.role !== 'citizen';
  const assignments = db.prepare(`SELECT a.id, a.worker_id, a.status, a.instructions, a.assigned_at, a.accepted_at, a.started_at, a.completed_at, a.removed_at, a.note,
      u.name AS worker_name, u.work_id, u.is_demo, ab.name AS assigned_by_name
    FROM worker_assignments a JOIN users u ON u.id = a.worker_id LEFT JOIN users ab ON ab.id = a.assigned_by
    WHERE a.complaint_id = ? ORDER BY a.assigned_at, a.id`).all(c.id)
    .filter((a) => official || a.status !== 'removed')
    .map((a) => (official ? a : { id: a.id, status: a.status, assigned_at: a.assigned_at, started_at: a.started_at, completed_at: a.completed_at, worker_name: a.worker_name.split(' ')[0], work_id: a.work_id }));
  const completions = db.prepare(`SELECT w.id, w.worker_id, w.description, w.remarks, w.submitted_at, w.verification_status, w.rejection_type, w.verified_at,
      w.verification_note, u.name AS worker_name, u.work_id, vb.name AS verified_by_name
    FROM work_completions w JOIN users u ON u.id = w.worker_id LEFT JOIN users vb ON vb.id = w.verified_by WHERE w.complaint_id = ? ORDER BY w.submitted_at`).all(c.id)
    .map((w) => ({
      ...w,
      worker_name: official ? w.worker_name : w.worker_name.split(' ')[0],
      verified_by_name: official ? w.verified_by_name : (w.verified_by_name ? 'Department' : null),
      verification_note: official || w.verification_status === 'approved' ? w.verification_note : undefined,
      photos: db.prepare("SELECT id, mime, original_name, source, COALESCE(phase, 'after') AS phase, created_at FROM attachments WHERE completion_id = ? ORDER BY phase = 'after', id").all(w.id),
    }));
  const mine = isWorker(user) ? assignments.find((a) => a.worker_id === user.id && a.status !== 'removed') : null;
  return {
    work_status: c.work_status, work_status_label: WORK_STATUS_LABEL[c.work_status] || null,
    assignments, completions, my_assignment: mine || null,
    can_manage: user.role === 'admin' || (isManager(user) && user.department_id === c.department_id),
  };
}

/** Worker's own queue. */
export function myAssignments(user) {
  if (!isWorker(user)) throw forbidden();
  return db.prepare(`SELECT a.id AS assignment_id, a.status AS assignment_status, a.instructions, a.assigned_at, a.started_at, a.completed_at,
      c.code, c.title, c.description, c.status, c.work_status, c.priority, c.address, c.place, c.landmark, c.lat, c.lng, c.due_at, c.damage_category, cat.name AS category_name,
      dep.name AS department_name, ab.name AS assigned_by_name, ab.phone AS assigned_by_phone, ab.email AS assigned_by_email,
      dist.name AS district_name,
      (SELECT w.verification_status FROM work_completions w WHERE w.complaint_id = c.id AND w.worker_id = a.worker_id ORDER BY w.submitted_at DESC LIMIT 1) AS last_verification,
      (SELECT id FROM attachments x WHERE x.complaint_id = c.id AND x.kind = 'evidence' AND x.mime LIKE 'image/%' ORDER BY x.id LIMIT 1) AS photo_id
    FROM worker_assignments a JOIN complaints c ON c.id = a.complaint_id JOIN categories cat ON cat.id = c.category_id
    LEFT JOIN districts dist ON dist.id = c.district_id LEFT JOIN departments dep ON dep.id = c.department_id LEFT JOIN users ab ON ab.id = a.assigned_by
    WHERE a.worker_id = ? AND a.status != 'removed' ORDER BY a.assigned_at DESC`).all(user.id)
    .map((r) => ({ ...r, tab: r.status === 'resolved' ? 'completed' : r.work_status === 'rework_requested' && r.assignment_status === 'started' && r.last_verification === 'rejected' ? 'rework'
      : r.assignment_status === 'assigned' ? 'new' : r.assignment_status === 'completed' ? 'completed' : 'in_progress' }));
}
