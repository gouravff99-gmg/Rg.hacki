// Append-only audit log for security-relevant and administrative actions (no passwords, tokens or file contents).
import { db, now } from '../db.js';

const ins = db.prepare('INSERT INTO audit_log (actor_id, action, target, detail, ip, created_at) VALUES (?, ?, ?, ?, ?, ?)');
export function audit(req, action, target = null, detail = null) {
  ins.run(req?.user?.id ?? null, action, target, detail ? JSON.stringify(detail).slice(0, 2000) : null, req?.ip ?? null, now());
}
export const auditLog = ({ limit = 200, action } = {}) => db.prepare(`SELECT a.id, a.action, a.target, a.detail, a.ip, a.created_at, u.name AS actor_name, u.role AS actor_role
  FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id ${action ? 'WHERE a.action LIKE ?' : ''} ORDER BY a.id DESC LIMIT ?`).all(...(action ? [`${action}%`, limit] : [limit]))
  .map((r) => ({ ...r, detail: r.detail ? JSON.parse(r.detail) : null }));
