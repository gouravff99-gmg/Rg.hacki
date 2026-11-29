import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

export const ESCALATION_POLICY_LABEL = 'Demo escalation policy — not an official government SLA';

export const db = new DatabaseSync(config.dbPath);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

db.exec(`
CREATE TABLE IF NOT EXISTS departments (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  code TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  slug TEXT NOT NULL UNIQUE,
  default_department_id INTEGER REFERENCES departments(id) ON DELETE SET NULL,
  default_priority TEXT NOT NULL DEFAULT 'medium' CHECK (default_priority IN ('low','medium','high','critical')),
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS sla_policies (
  priority TEXT PRIMARY KEY CHECK (priority IN ('low','medium','high','critical')),
  hours INTEGER NOT NULL CHECK (hours > 0)
);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('citizen','admin','staff')),
  department_id INTEGER REFERENCES departments(id) ON DELETE SET NULL,
  phone TEXT,
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS id_counters (
  year INTEGER PRIMARY KEY,
  value INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS complaints (
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  category_id INTEGER NOT NULL REFERENCES categories(id),
  citizen_id INTEGER NOT NULL REFERENCES users(id),
  department_id INTEGER REFERENCES departments(id) ON DELETE SET NULL,
  priority TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('low','medium','high','critical')),
  status TEXT NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted','under_review','assigned','in_progress','resolved','rejected')),
  address TEXT,
  lat REAL,
  lng REAL,
  duplicate_of INTEGER REFERENCES complaints(id) ON DELETE SET NULL,
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  assigned_at TEXT,
  due_at TEXT NOT NULL,
  resolved_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_complaints_citizen ON complaints(citizen_id);
CREATE INDEX IF NOT EXISTS idx_complaints_department ON complaints(department_id);
CREATE INDEX IF NOT EXISTS idx_complaints_status ON complaints(status);
CREATE INDEX IF NOT EXISTS idx_complaints_created ON complaints(created_at);

-- Timeline: status changes, assignments, priority changes, notes, clarifications, comments.
CREATE TABLE IF NOT EXISTS complaint_events (
  id INTEGER PRIMARY KEY,
  complaint_id INTEGER NOT NULL REFERENCES complaints(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('status','assignment','priority','note','clarification','comment','duplicate','evidence')),
  from_status TEXT,
  to_status TEXT,
  message TEXT,
  visibility TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('public','internal')),
  actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_complaint ON complaint_events(complaint_id, created_at);

CREATE TABLE IF NOT EXISTS attachments (
  id INTEGER PRIMARY KEY,
  complaint_id INTEGER NOT NULL REFERENCES complaints(id) ON DELETE CASCADE,
  uploader_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK (kind IN ('evidence','resolution')),
  stored_name TEXT NOT NULL UNIQUE,
  original_name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_attachments_complaint ON attachments(complaint_id);

CREATE TABLE IF NOT EXISTS duplicate_suggestions (
  id INTEGER PRIMARY KEY,
  complaint_id INTEGER NOT NULL REFERENCES complaints(id) ON DELETE CASCADE,
  candidate_id INTEGER NOT NULL REFERENCES complaints(id) ON DELETE CASCADE,
  score REAL NOT NULL,
  text_score REAL NOT NULL,
  distance_m REAL,
  reasons TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','dismissed')),
  reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (complaint_id, candidate_id)
);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  complaint_id INTEGER REFERENCES complaints(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  read_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, read_at);
`);

// ---- v2 additive migrations (safe on existing databases; never drops data) ----
db.exec(`
CREATE TABLE IF NOT EXISTS districts (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS complaint_confirmations (
  id INTEGER PRIMARY KEY,
  complaint_id INTEGER NOT NULL REFERENCES complaints(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  note TEXT,
  after_resolution INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  UNIQUE (complaint_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_confirmations_complaint ON complaint_confirmations(complaint_id);
`);

function addColumn(table, column, definition) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!cols.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}
addColumn('users', 'avatar', 'TEXT');
addColumn('users', 'locality', 'TEXT');
addColumn('users', 'preferred_language', "TEXT NOT NULL DEFAULT 'en'");
addColumn('complaints', 'district_id', 'INTEGER REFERENCES districts(id) ON DELETE SET NULL');
addColumn('complaints', 'original_text', 'TEXT');
addColumn('complaints', 'input_language', 'TEXT');
addColumn('complaints', 'ai_assisted', 'INTEGER NOT NULL DEFAULT 0');
addColumn('complaints', 'suggested_department_id', 'INTEGER REFERENCES departments(id) ON DELETE SET NULL');
addColumn('complaints', 'suggested_priority', 'TEXT');
addColumn('attachments', 'source', "TEXT NOT NULL DEFAULT 'upload'");
db.exec('CREATE INDEX IF NOT EXISTS idx_complaints_district ON complaints(district_id)');

// ---- v3: field workers, assignments, completion reports (additive) ----
addColumn('users', 'staff_role', 'TEXT'); // 'manager' | 'worker' for role = 'staff'
addColumn('users', 'work_id', 'TEXT');
addColumn('users', 'active', 'INTEGER NOT NULL DEFAULT 1');
db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_work_id ON users(work_id) WHERE work_id IS NOT NULL");
db.exec("UPDATE users SET staff_role = 'manager' WHERE role = 'staff' AND staff_role IS NULL");
addColumn('complaints', 'work_status', 'TEXT'); // field stage; complaint status stays authoritative for SLA/analytics
addColumn('complaints', 'damage_category', 'TEXT');
addColumn('complaints', 'place', 'TEXT');
addColumn('attachments', 'completion_id', 'INTEGER REFERENCES work_completions(id) ON DELETE SET NULL');
addColumn('attachments', 'sha256', 'TEXT');
db.exec(`
CREATE TABLE IF NOT EXISTS worker_assignments (
  id INTEGER PRIMARY KEY,
  complaint_id INTEGER NOT NULL REFERENCES complaints(id) ON DELETE CASCADE,
  worker_id INTEGER NOT NULL REFERENCES users(id),
  assigned_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  instructions TEXT,
  status TEXT NOT NULL DEFAULT 'assigned' CHECK (status IN ('assigned','accepted','started','completed','reassignment_requested','removed')),
  assigned_at TEXT NOT NULL,
  accepted_at TEXT, started_at TEXT, completed_at TEXT,
  removed_at TEXT, removed_by INTEGER REFERENCES users(id) ON DELETE SET NULL, note TEXT
);
CREATE INDEX IF NOT EXISTS idx_assign_complaint ON worker_assignments(complaint_id);
CREATE INDEX IF NOT EXISTS idx_assign_worker ON worker_assignments(worker_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_assign_active ON worker_assignments(complaint_id, worker_id) WHERE status != 'removed';
CREATE TABLE IF NOT EXISTS work_completions (
  id INTEGER PRIMARY KEY,
  complaint_id INTEGER NOT NULL REFERENCES complaints(id) ON DELETE CASCADE,
  worker_id INTEGER NOT NULL REFERENCES users(id),
  assignment_id INTEGER REFERENCES worker_assignments(id) ON DELETE SET NULL,
  description TEXT NOT NULL,
  remarks TEXT,
  submitted_at TEXT NOT NULL,
  verification_status TEXT NOT NULL DEFAULT 'pending' CHECK (verification_status IN ('pending','approved','rejected')),
  rejection_type TEXT CHECK (rejection_type IN ('rework','more_photos')),
  verified_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  verified_at TEXT,
  verification_note TEXT
);
CREATE INDEX IF NOT EXISTS idx_completion_complaint ON work_completions(complaint_id);
CREATE TABLE IF NOT EXISTS ai_cache (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  created_at TEXT NOT NULL
);
`);

// ---- v4: hybrid AI analysis + road ownership + reopen history (additive) ----
addColumn('complaints', 'ai_analysis', 'TEXT'); // JSON: vision, RAG passages, provider used, rule decisions (as shown at submission)
addColumn('complaints', 'road_type', 'TEXT');
addColumn('complaints', 'reopened_count', 'INTEGER NOT NULL DEFAULT 0');
// ---- v5: structured location, citizen-confirmed severity/safety, department feedback (additive) ----
for (const col of ['locality', 'town', 'taluk', 'state', 'pincode', 'landmark', 'severity', 'safety_risk', 'department_feedback']) addColumn('complaints', col, 'TEXT');
db.exec('CREATE INDEX IF NOT EXISTS idx_complaints_state ON complaints(state)');
addColumn('attachments', 'phase', 'TEXT');
addColumn('complaints', 'citizen_confirmed_at', 'TEXT'); // citizen confirmed the verified resolution
db.exec(`
CREATE TABLE IF NOT EXISTS complaint_escalations (
  id INTEGER PRIMARY KEY,
  complaint_id INTEGER NOT NULL REFERENCES complaints(id) ON DELETE CASCADE,
  level INTEGER NOT NULL,
  reason TEXT NOT NULL,
  due_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (complaint_id, level, due_at)
);
CREATE INDEX IF NOT EXISTS idx_escalations_complaint ON complaint_escalations(complaint_id);
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY,
  actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  target TEXT,
  detail TEXT,
  ip TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_log(created_at);
`); // field-work photos: 'before' | 'after' (null = citizen evidence / legacy)

{
  const cols = db.prepare('PRAGMA table_info(audit_log)').all().map((c) => c.name);
  if (cols.includes('target_type') && !cols.includes('target')) {
    const before = db.prepare('SELECT COUNT(*) AS n FROM audit_log').get().n;
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(`
        CREATE TABLE audit_log_v2 (
          id INTEGER PRIMARY KEY,
          actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
          action TEXT NOT NULL,
          target TEXT,
          detail TEXT,
          ip TEXT,
          created_at TEXT NOT NULL,
          target_type TEXT,
          target_id TEXT
        );
        INSERT INTO audit_log_v2 (id, actor_id, action, target, detail, created_at, target_type, target_id)
          SELECT id, actor_id, action,
            CASE WHEN target_id IS NOT NULL AND target_id != '' THEN target_type || ':' || target_id ELSE target_type END,
            detail, created_at, target_type, target_id FROM audit_log;
        DROP TABLE audit_log;
        ALTER TABLE audit_log_v2 RENAME TO audit_log;
        CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_log(created_at);
      `);
      const after = db.prepare('SELECT COUNT(*) AS n FROM audit_log').get().n;
      if (after !== before) throw new Error(`audit_log row count changed ${before} -> ${after}`);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
}


// complaint_events.type gained 'field' (field-work timeline). SQLite cannot alter a CHECK constraint, so the table is
// rebuilt once inside a transaction after a full backup. Nothing references complaint_events, and every row is copied.
{
  const sql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'complaint_events'").get()?.sql || '';
  if (!sql.includes("'field'")) {
    const hasRows = db.prepare('SELECT COUNT(*) AS n FROM complaint_events').get().n > 0;
    if (hasRows) {
      const backup = `${config.dbPath}.backup-before-v3-${Date.now()}`;
      db.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`);
      console.log(`[civitrace] Database backed up to ${backup} before migrating complaint_events`);
    }
    const before = db.prepare('SELECT COUNT(*) AS n FROM complaint_events').get().n;
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(`
        CREATE TABLE complaint_events_v3 (
          id INTEGER PRIMARY KEY,
          complaint_id INTEGER NOT NULL REFERENCES complaints(id) ON DELETE CASCADE,
          type TEXT NOT NULL CHECK (type IN ('status','assignment','priority','note','clarification','comment','duplicate','evidence','field')),
          from_status TEXT, to_status TEXT, message TEXT,
          visibility TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('public','internal')),
          actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
          created_at TEXT NOT NULL
        );
        INSERT INTO complaint_events_v3 (id, complaint_id, type, from_status, to_status, message, visibility, actor_id, created_at)
          SELECT id, complaint_id, type, from_status, to_status, message, visibility, actor_id, created_at FROM complaint_events;
        DROP TABLE complaint_events;
        ALTER TABLE complaint_events_v3 RENAME TO complaint_events;
        CREATE INDEX IF NOT EXISTS idx_events_complaint ON complaint_events(complaint_id, created_at);
      `);
      const after = db.prepare('SELECT COUNT(*) AS n FROM complaint_events').get().n;
      if (after !== before) throw new Error(`event row count changed ${before} -> ${after}`);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
}

// ---- v6: admin-editable demo escalation policy (never an official government SLA) ----
{
  const rulesPath = path.join(config.root, 'src', 'rules', 'road_rules.json');
  const defaults = JSON.parse(fs.readFileSync(rulesPath, 'utf8')).escalation;
  const seededAt = new Date().toISOString();
  db.exec(`
    CREATE TABLE IF NOT EXISTS escalation_config (
      level INTEGER PRIMARY KEY CHECK (level IN (1, 2, 3)),
      when_window_used REAL NOT NULL CHECK (when_window_used > 0),
      label TEXT NOT NULL,
      notify TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS escalation_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    -- General application settings (e.g. which source the public district ranking shows).
    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_by INTEGER,
      updated_at TEXT NOT NULL
    );
  `);
  const insertLevel = db.prepare('INSERT OR IGNORE INTO escalation_config (level, when_window_used, label, notify, updated_at) VALUES (?, ?, ?, ?, ?)');
  for (const l of defaults.levels) insertLevel.run(l.level, l.when_window_used, l.label, JSON.stringify(l.notify), seededAt);
  const insertSetting = db.prepare('INSERT OR IGNORE INTO escalation_settings (key, value, updated_at) VALUES (?, ?, ?)');
  insertSetting.run('sweep_minutes', String(defaults.sweep_minutes), seededAt);
  insertSetting.run('policy_label', ESCALATION_POLICY_LABEL, seededAt);
}

export const now = () => new Date().toISOString();

export function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

// Shared param objects (e.g. scope + :now) are reused across queries that don't use every key.
const prepare = db.prepare.bind(db);
db.prepare = (sql) => { const s = prepare(sql); s.setAllowUnknownNamedParameters(true); return s; };
