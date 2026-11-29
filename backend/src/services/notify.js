import { db, now } from '../db.js';

const ins = db.prepare('INSERT INTO notifications (user_id, complaint_id, title, body, created_at) VALUES (?, ?, ?, ?, ?)');
export function notify(userIds, complaintId, title, body, at) {
  const t = at || now();
  for (const id of new Set(userIds)) if (id) ins.run(id, complaintId, title, body, t);
}
export const adminIds = () => db.prepare("SELECT id FROM users WHERE role = 'admin'").all().map((r) => r.id);
export const staffIds = (deptId) => db.prepare("SELECT id FROM users WHERE role = 'staff' AND staff_role IS NOT 'worker' AND department_id = ?").all(deptId).map((r) => r.id); // department managers
