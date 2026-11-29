import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { db, now, tx } from './db.js';
import { config } from './config.js';
import { ensureRuleDepartments } from './services/rules.js';

const DEPARTMENTS = [
  ['Roads & Infrastructure', 'RDI', 'Road surfaces, footpaths, bridges and public structures'],
  ['Solid Waste Management', 'SWM', 'Garbage collection, dumping and street cleaning'],
  ['Water Supply Board', 'WSB', 'Drinking water supply, leaks and pipelines'],
  ['Electrical & Street Lighting', 'ESL', 'Streetlights and public electrical fixtures'],
  ['Drainage & Sewerage', 'DSW', 'Storm drains, sewage lines and waterlogging'],
  ['Public Health & Sanitation', 'PHS', 'Public toilets, sanitation and disease vectors'],
  ['Public Safety', 'PSF', 'Hazards, encroachments and unsafe public spaces'],
];
// [name, department code, default priority]
const CATEGORIES = [
  ['Roads and potholes', 'RDI', 'high'],
  ['Waste management', 'SWM', 'medium'],
  ['Water supply', 'WSB', 'high'],
  ['Street lighting', 'ESL', 'medium'],
  ['Drainage and sewage', 'DSW', 'high'],
  ['Public safety', 'PSF', 'critical'],
  ['Sanitation', 'PHS', 'medium'],
  ['Public infrastructure', 'RDI', 'medium'],
  ['Other civic issues', null, 'low'],
];
const SLA = { critical: 24, high: 72, medium: 168, low: 336 };

// Districts of Karnataka (admin can add/rename in Settings). Used for district performance ranking.
const DISTRICTS = [
  'Bagalkote', 'Ballari', 'Belagavi', 'Bengaluru Rural', 'Bengaluru South (Ramanagara)', 'Bengaluru Urban', 'Bidar',
  'Chamarajanagar', 'Chikkaballapura', 'Chikkamagaluru', 'Chitradurga', 'Dakshina Kannada', 'Davanagere', 'Dharwad',
  'Gadag', 'Hassan', 'Haveri', 'Kalaburagi', 'Kodagu', 'Kolar', 'Koppal', 'Mandya', 'Mysuru', 'Raichur', 'Shivamogga',
  'Tumakuru', 'Udupi', 'Uttara Kannada', 'Vijayanagara', 'Vijayapura', 'Yadgir',
];

export const DEMO_USERS = [
  { name: 'Meera Iyer', email: 'admin@civitrace.demo', password: 'Admin@2026', role: 'admin' },
  { name: 'Ravi Kumar', email: 'roads@civitrace.demo', password: 'Staff@2026', role: 'staff', dept: 'RDI' },
  { name: 'Farah Khan', email: 'waste@civitrace.demo', password: 'Staff@2026', role: 'staff', dept: 'SWM' },
  { name: 'Joseph D\'Souza', email: 'water@civitrace.demo', password: 'Staff@2026', role: 'staff', dept: 'WSB' },
  { name: 'Lakshmi N', email: 'lights@civitrace.demo', password: 'Staff@2026', role: 'staff', dept: 'ESL' },
  { name: 'Arjun Shetty', email: 'drainage@civitrace.demo', password: 'Staff@2026', role: 'staff', dept: 'DSW' },
  { name: 'Asha Rao', email: 'citizen@civitrace.demo', password: 'Citizen@2026', role: 'citizen' },
  { name: 'Vikram Patel', email: 'vikram@civitrace.demo', password: 'Citizen@2026', role: 'citizen' },
];

/** Reference data + demo accounts. No demo complaints are created: complaints come only from real submissions. */
export function seed() {
  const t = now();
  let created = false;
  if (db.prepare('SELECT COUNT(*) AS n FROM departments').get().n === 0) {
    tx(() => {
      for (const [name, code, desc] of DEPARTMENTS) db.prepare('INSERT INTO departments (name, code, description, created_at) VALUES (?, ?, ?, ?)').run(name, code, desc, t);
      const dept = (code) => code && db.prepare('SELECT id FROM departments WHERE code = ?').get(code).id;
      for (const [name, code, pr] of CATEGORIES) {
        db.prepare('INSERT INTO categories (name, slug, default_department_id, default_priority) VALUES (?, ?, ?, ?)')
          .run(name, name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), dept(code) || null, pr);
      }
      for (const [p, h] of Object.entries(SLA)) db.prepare('INSERT INTO sla_policies (priority, hours) VALUES (?, ?)').run(p, h);
      for (const u of DEMO_USERS) {
        db.prepare('INSERT INTO users (name, email, password_hash, role, department_id, is_demo, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)')
          .run(u.name, u.email, bcrypt.hashSync(u.password, 10), u.role, dept(u.dept) || null, t);
      }
    });
    created = true;
  }
  if (db.prepare('SELECT COUNT(*) AS n FROM districts').get().n === 0) {
    tx(() => { for (const d of DISTRICTS) db.prepare('INSERT INTO districts (name, created_at) VALUES (?, ?)').run(d, t); });
  }
  ensureRuleDepartments(); // road-ownership departments used by the Rule Engine (demo routing)
  return created;
}

// Demo Roads Department field workers (is_demo = 1). Work IDs are demo labels, not employee credentials.
export const DEMO_WORKERS = [
  { name: 'Ramesh Kumar', email: 'worker1@civitrace.demo', work_id: 'WORK-1001' },
  { name: 'Suresh Patil', email: 'worker2@civitrace.demo', work_id: 'WORK-1002' },
  { name: 'Mahesh Rao', email: 'worker3@civitrace.demo', work_id: 'WORK-1003' },
  { name: 'Prakash Naik', email: 'worker4@civitrace.demo', work_id: 'WORK-1004' },
];
export const DEMO_WORKER_PASSWORD = 'Worker@2026';

/** Idempotent: adds the demo workers to the Roads department if they don't exist yet. Never touches other users. */
export function ensureDemoWorkers() {
  const dept = db.prepare("SELECT id FROM departments WHERE code = 'RDI'").get();
  if (!dept) return 0;
  let added = 0;
  for (const w of DEMO_WORKERS) {
    if (db.prepare('SELECT 1 FROM users WHERE email = ? OR work_id = ?').get(w.email, w.work_id)) continue;
    db.prepare("INSERT INTO users (name, email, password_hash, role, staff_role, work_id, department_id, is_demo, created_at) VALUES (?, ?, ?, 'staff', 'worker', ?, ?, 1, ?)")
      .run(w.name, w.email, bcrypt.hashSync(DEMO_WORKER_PASSWORD, 10), w.work_id, dept.id, now());
    added++;
  }
  return added;
}

/**
 * Removes complaints that were seeded for demonstration (is_demo = 1) and everything that depends on them.
 * Real submissions (is_demo = 0) are never touched. Idempotent: safe to run on every start.
 * Dependent rows (events, attachments, duplicate suggestions, notifications, confirmations) cascade via foreign keys;
 * real complaints that pointed at a demo complaint as their duplicate_of are unlinked (ON DELETE SET NULL).
 */
export function removeDemoComplaints() {
  const files = db.prepare('SELECT a.stored_name FROM attachments a JOIN complaints c ON c.id = a.complaint_id WHERE c.is_demo = 1').all();
  const removed = tx(() => {
    const ids = db.prepare('SELECT id FROM complaints WHERE is_demo = 1').all().map((r) => r.id);
    if (!ids.length) return { complaints: 0, notifications: 0 };
    const marks = ids.map(() => '?').join(',');
    const notifications = db.prepare(`SELECT COUNT(*) AS n FROM notifications WHERE complaint_id IN (${marks})`).get(...ids).n;
    db.prepare(`DELETE FROM complaints WHERE id IN (${marks})`).run(...ids);
    return { complaints: ids.length, notifications };
  });
  for (const f of files) fs.rmSync(path.join(config.uploadDir, f.stored_name), { force: true });
  const fk = db.prepare('PRAGMA foreign_key_check').all();
  if (fk.length) throw new Error(`Foreign key check failed after demo cleanup: ${JSON.stringify(fk.slice(0, 3))}`);
  return removed;
}
