'use strict';
/**
 * DailyFlow database layer — node:sqlite, versioned migrations, FKs, indexes.
 * All data lives in a configurable persistent directory (DATA_DIR) so it
 * survives redeploys on Railway volumes. Local dev falls back to ./data.
 */
const path = require('path');
const fs = require('fs');
const { DatabaseSync } = require('node:sqlite');

/* ---------- resolve data directory ---------- */
const DATA_DIR = process.env.DATA_DIR
  ? process.env.DATA_DIR
  : path.join(__dirname, '..', 'data');

const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const DB_PATH = path.join(DATA_DIR, 'dailyflow.db');

for (const dir of [DATA_DIR, UPLOADS_DIR, BACKUP_DIR]) {
  fs.mkdirSync(dir, { recursive: true });
}

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

/* ---------- schema (v1) ---------- */
const MIGRATIONS = [
  {
    version: 1,
    up: `
      CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        email TEXT NOT NULL UNIQUE COLLATE NOCASE,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'admin',          -- future: admin | staff | viewer
        language TEXT NOT NULL DEFAULT 'en',         -- en | ur
        theme TEXT NOT NULL DEFAULT 'light',         -- light | dark
        currency TEXT NOT NULL DEFAULT 'PKR',
        timezone TEXT NOT NULL DEFAULT 'Asia/Karachi',
        notif_enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS categories (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        module TEXT NOT NULL,                        -- task | event | note | expense
        workspace TEXT NOT NULL DEFAULT 'personal',  -- personal | jamia
        color TEXT NOT NULL DEFAULT '#6366f1',
        created_at TEXT NOT NULL,
        UNIQUE (user_id, module, workspace, name)
      );

      CREATE TABLE IF NOT EXISTS projects (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        workspace TEXT NOT NULL DEFAULT 'personal',
        start_date TEXT,
        target_date TEXT,
        status TEXT NOT NULL DEFAULT 'planning',     -- planning | active | on_hold | completed | cancelled
        progress INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS tasks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        workspace TEXT NOT NULL DEFAULT 'personal',
        category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
        priority TEXT NOT NULL DEFAULT 'medium',     -- low | medium | high | urgent
        due_date TEXT,                               -- YYYY-MM-DD (Karachi)
        due_time TEXT,                               -- HH:MM
        status TEXT NOT NULL DEFAULT 'pending',      -- pending | in_progress | completed
        reminder_at TEXT,                            -- ISO datetime (Karachi)
        recurrence TEXT NOT NULL DEFAULT 'none',     -- none | daily | weekly | monthly | yearly
        completed_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_tasks_due ON tasks(due_date);
      CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status);
      CREATE INDEX IF NOT EXISTS idx_tasks_workspace ON tasks(workspace);
      CREATE INDEX IF NOT EXISTS idx_tasks_user ON tasks(user_id);
      CREATE INDEX IF NOT EXISTS idx_tasks_project ON tasks(project_id);

      CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        workspace TEXT NOT NULL DEFAULT 'personal',
        category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
        start_date TEXT NOT NULL,                    -- YYYY-MM-DD
        start_time TEXT NOT NULL,                    -- HH:MM
        end_date TEXT,
        end_time TEXT,
        recurrence TEXT NOT NULL DEFAULT 'none',     -- none | daily | weekly | monthly | yearly
        reminder_minutes INTEGER,                    -- minutes before start (optional)
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_events_start ON events(start_date);
      CREATE INDEX IF NOT EXISTS idx_events_workspace ON events(workspace);

      CREATE TABLE IF NOT EXISTS reminders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        task_id INTEGER REFERENCES tasks(id) ON DELETE CASCADE,
        event_id INTEGER REFERENCES events(id) ON DELETE CASCADE,
        remind_at TEXT NOT NULL,                     -- ISO datetime (Karachi)
        message TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'pending',      -- pending | done | dismissed
        fired_at TEXT,                               -- set once delivered in-app (dedup)
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_reminders_due ON reminders(remind_at, status);
      CREATE INDEX IF NOT EXISTS idx_reminders_user ON reminders(user_id);

      CREATE TABLE IF NOT EXISTS notes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        content TEXT NOT NULL DEFAULT '',
        workspace TEXT NOT NULL DEFAULT 'personal',
        category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
        tags TEXT NOT NULL DEFAULT '',               -- comma separated
        pinned INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_notes_pinned ON notes(pinned);
      CREATE INDEX IF NOT EXISTS idx_notes_workspace ON notes(workspace);

      CREATE TABLE IF NOT EXISTS expenses (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        amount INTEGER NOT NULL,                     -- stored in paisa (1 PKR = 100 paisa) to avoid float errors
        type TEXT NOT NULL,                          -- income | expense
        workspace TEXT NOT NULL DEFAULT 'personal',
        category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
        date TEXT NOT NULL,                          -- YYYY-MM-DD
        payment_method TEXT NOT NULL DEFAULT 'cash', -- cash | card | bank | easypaisa | jazzcash | other
        description TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_expenses_date ON expenses(date);
      CREATE INDEX IF NOT EXISTS idx_expenses_workspace ON expenses(workspace);
      CREATE INDEX IF NOT EXISTS idx_expenses_type ON expenses(type);

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      INSERT OR IGNORE INTO settings (key, value) VALUES
        ('schema_version', '1'),
        ('auto_backup', 'off'),
        ('last_backup', '');
    `,
  },
  {
    /* v2: offline sync support — stable uids, tombstones, revision stamps.
       Additive only: existing rows are backfilled, nothing is ever removed. */
    version: 2,
    up: `
      ALTER TABLE categories ADD COLUMN uid TEXT;
      ALTER TABLE categories ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE categories ADD COLUMN rev TEXT;
      ALTER TABLE projects ADD COLUMN uid TEXT;
      ALTER TABLE projects ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE projects ADD COLUMN rev TEXT;
      ALTER TABLE tasks ADD COLUMN uid TEXT;
      ALTER TABLE tasks ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE tasks ADD COLUMN rev TEXT;
      ALTER TABLE events ADD COLUMN uid TEXT;
      ALTER TABLE events ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE events ADD COLUMN rev TEXT;
      ALTER TABLE notes ADD COLUMN uid TEXT;
      ALTER TABLE notes ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE notes ADD COLUMN rev TEXT;
      ALTER TABLE expenses ADD COLUMN uid TEXT;
      ALTER TABLE expenses ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE expenses ADD COLUMN rev TEXT;

      UPDATE settings SET value = '2' WHERE key = 'schema_version';
    `,
  },
  {
    /* v3: password reset tokens. Additive only — no existing data touched.
       Tokens are stored as SHA-256 hashes (never plaintext), single-use, expiring. */
    version: 3,
    up: `
      CREATE TABLE IF NOT EXISTS password_resets (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL UNIQUE,
        expires_at TEXT NOT NULL,
        used_at TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_password_resets_token ON password_resets(token_hash);
      CREATE INDEX IF NOT EXISTS idx_password_resets_user ON password_resets(user_id);
    `,
  },
];

function getSchemaVersion() {
  try {
    const row = db.prepare("SELECT value FROM settings WHERE key = 'schema_version'").get();
    return row ? Number(row.value) : 0;
  } catch {
    return 0; // settings table may not exist yet
  }
}

/* Record the schema version even if the bookkeeping row is missing
   (a plain UPDATE would silently affect 0 rows). */
function markVersion(version) {
  db.prepare(
    `INSERT INTO settings (key, value) VALUES ('schema_version', ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run(String(version));
}

function tableColumns(table) {
  try { return db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name); }
  catch { return []; }
}

/* Signatures detect an already-applied migration when the version row was lost.
   Only used as a guard — the migration SQL itself is never edited. */
const APPLIED_SIGNATURES = {
  2: () => ['uid', 'deleted', 'rev'].every((c) => tableColumns('tasks').includes(c)),
};

/* Split a migration script into individual statements (fallback path only). */
function splitStatements(sql) {
  return sql.split(/;\s*(?:\r?\n|$)/).map((s) => s.trim()).filter(Boolean);
}

/* Finish a migration whose earlier run added some columns but never recorded
   the version: re-run its own statements, skipping ones already applied. */
function repairMigration(m) {
  db.exec('BEGIN');
  try {
    for (const stmt of splitStatements(m.up)) {
      try { db.exec(stmt); }
      catch (e) { if (!/duplicate column name/i.test(e.message || '')) throw e; }
    }
    markVersion(m.version);
    db.exec('COMMIT');
    console.log(`[db] migration v${m.version} completed (already-present columns skipped)`);
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
    throw e;
  }
}

function migrate() {
  let current = getSchemaVersion();
  for (const m of MIGRATIONS) {
    if (m.version > current) {
      const signature = APPLIED_SIGNATURES[m.version];
      if (signature && signature()) {
        // Schema already contains this migration's changes (version row lost) —
        // record it instead of re-running non-idempotent SQL.
        markVersion(m.version);
        console.log(`[db] migration v${m.version} already present — version recorded`);
        current = m.version;
        continue;
      }
      db.exec('BEGIN');
      try {
        db.exec(m.up);
        markVersion(m.version);
        db.exec('COMMIT');
        console.log(`[db] migration v${m.version} applied`);
      } catch (e) {
        try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
        if (/duplicate column name/i.test(e.message || '')) {
          repairMigration(m); // half-applied migration: add only what is missing
        } else {
          throw e;
        }
      }
      current = m.version;
    }
  }
}
migrate();

/* ---------- default categories (seeded once per user on setup) ---------- */
const DEFAULT_CATEGORIES = [
  { name: 'Study', module: 'task', workspace: 'personal', color: '#6366f1' },
  { name: 'Home', module: 'task', workspace: 'personal', color: '#f59e0b' },
  { name: 'Health', module: 'task', workspace: 'personal', color: '#10b981' },
  { name: 'Errands', module: 'task', workspace: 'personal', color: '#0ea5e9' },
  { name: 'Administration', module: 'task', workspace: 'jamia', color: '#ef4444' },
  { name: 'Teaching', module: 'task', workspace: 'jamia', color: '#8b5cf6' },
  { name: 'Students', module: 'task', workspace: 'jamia', color: '#14b8a6' },
  { name: 'Meeting', module: 'event', workspace: 'personal', color: '#0ea5e9' },
  { name: 'Class', module: 'event', workspace: 'jamia', color: '#8b5cf6' },
  { name: 'Assembly', module: 'event', workspace: 'jamia', color: '#ef4444' },
  { name: 'Ideas', module: 'note', workspace: 'personal', color: '#f59e0b' },
  { name: 'Journal', module: 'note', workspace: 'personal', color: '#10b981' },
  { name: 'Records', module: 'note', workspace: 'jamia', color: '#ef4444' },
  { name: 'Salary', module: 'expense', workspace: 'personal', color: '#10b981' },
  { name: 'Groceries', module: 'expense', workspace: 'personal', color: '#f59e0b' },
  { name: 'Bills', module: 'expense', workspace: 'personal', color: '#ef4444' },
  { name: 'Transport', module: 'expense', workspace: 'personal', color: '#0ea5e9' },
  { name: 'Fees', module: 'expense', workspace: 'jamia', color: '#6366f1' },
  { name: 'Supplies', module: 'expense', workspace: 'jamia', color: '#f59e0b' },
  { name: 'Maintenance', module: 'expense', workspace: 'jamia', color: '#ef4444' },
  { name: 'Donations', module: 'expense', workspace: 'jamia', color: '#8b5cf6' },
];

function seedCategories(userId) {
  const ins = db.prepare(
    'INSERT OR IGNORE INTO categories (user_id, name, module, workspace, color, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  );
  const now = new Date().toISOString();
  for (const c of DEFAULT_CATEGORIES) {
    ins.run(userId, c.name, c.module, c.workspace, c.color, now);
  }
}

function usersCount() {
  return db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
}

/* ---------- sync infrastructure helpers (called after migration) ---------- */
function ensureSyncInfra() {
  function colExists(db, table, col) {
    try { return db.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === col); } catch { return false; }
  }
  function normalizeTs(s) {
    if (!s) return '';
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s)) {
      try { const d = new Date(s + ':00+05:00'); if (!Number.isNaN(d.getTime())) return d.toISOString(); } catch { /* fall through */ }
    }
    const d = new Date(s);
    return Number.isNaN(d.getTime()) ? '' : d.toISOString();
  }

  const SYNC_TABLES = ['categories', 'projects', 'tasks', 'events', 'notes', 'expenses'];

  // indexes on rev
  for (const t of SYNC_TABLES) {
    try { db.exec(`CREATE INDEX IF NOT EXISTS idx_${t}_rev ON ${t}(rev)`); } catch { /* ignore */ }
  }

  // uid backfill: only if uid column exists and has NULLs
  if (colExists(db, 'tasks', 'uid')) {
    const needs = db.prepare(`SELECT COUNT(*) n FROM tasks WHERE uid IS NULL`).get().n;
    if (needs > 0) {
      const stmt = db.prepare(`UPDATE tasks SET uid = lower(hex(randomblob(4))||'-'||hex(randomblob(2))||'-4'||substr(hex(randomblob(2)),2)||'-'||substr('89ab',abs(random())%4+1,1)||substr(hex(randomblob(2)),2)||'-'||hex(randomblob(6))) WHERE uid IS NULL`);
      stmt.all();
    }
  }
  if (colExists(db, 'events', 'uid')) {
    const needs = db.prepare(`SELECT COUNT(*) n FROM events WHERE uid IS NULL`).get().n;
    if (needs > 0) {
      const stmt = db.prepare(`UPDATE events SET uid = lower(hex(randomblob(4))||'-'||hex(randomblob(2))||'-4'||substr(hex(randomblob(2)),2)||'-'||substr('89ab',abs(random())%4+1,1)||substr(hex(randomblob(2)),2)||'-'||hex(randomblob(6))) WHERE uid IS NULL`);
      stmt.all();
    }
  }
  if (colExists(db, 'notes', 'uid')) {
    const needs = db.prepare(`SELECT COUNT(*) n FROM notes WHERE uid IS NULL`).get().n;
    if (needs > 0) {
      const stmt = db.prepare(`UPDATE notes SET uid = lower(hex(randomblob(4))||'-'||hex(randomblob(2))||'-4'||substr(hex(randomblob(2)),2)||'-'||substr('89ab',abs(random())%4+1,1)||substr(hex(randomblob(2)),2)||'-'||hex(randomblob(6))) WHERE uid IS NULL`);
      stmt.all();
    }
  }
  if (colExists(db, 'expenses', 'uid')) {
    const needs = db.prepare(`SELECT COUNT(*) n FROM expenses WHERE uid IS NULL`).get().n;
    if (needs > 0) {
      const stmt = db.prepare(`UPDATE expenses SET uid = lower(hex(randomblob(4))||'-'||hex(randomblob(2))||'-4'||substr(hex(randomblob(2)),2)||'-'||substr('89ab',abs(random())%4+1,1)||substr(hex(randomblob(2)),2)||'-'||hex(randomblob(6))) WHERE uid IS NULL`);
      stmt.all();
    }
  }
  if (colExists(db, 'projects', 'uid')) {
    const needs = db.prepare(`SELECT COUNT(*) n FROM projects WHERE uid IS NULL`).get().n;
    if (needs > 0) {
      const stmt = db.prepare(`UPDATE projects SET uid = lower(hex(randomblob(4))||'-'||hex(randomblob(2))||'-4'||substr(hex(randomblob(2)),2)||'-'||substr('89ab',abs(random())%4+1,1)||substr(hex(randomblob(2)),2)||'-'||hex(randomblob(6))) WHERE uid IS NULL`);
      stmt.all();
    }
  }
  if (colExists(db, 'categories', 'uid')) {
    const needs = db.prepare(`SELECT COUNT(*) n FROM categories WHERE uid IS NULL`).get().n;
    if (needs > 0) {
      const stmt = db.prepare(`UPDATE categories SET uid = lower(hex(randomblob(4))||'-'||hex(randomblob(2))||'-4'||substr(hex(randomblob(2)),2)||'-'||substr('89ab',abs(random())%4+1,1)||substr(hex(randomblob(2)),2)||'-'||hex(randomblob(6))) WHERE uid IS NULL`);
      stmt.all();
    }
  }

  // rev backfill: only set rev for rows that have updated_at or created_at
  const revTables = ['tasks','events','notes','expenses','projects','categories'];
  for (const t of revTables) {
    if (colExists(db, t, 'rev')) {
      // some tables may not have updated_at column; use created_at as fallback
      const hasUpdatedAt = db.prepare(`PRAGMA table_info(${t})`).all().some(c => c.name === 'updated_at');
      const selCol = hasUpdatedAt ? 'updated_at' : 'created_at';
      const rows = db.prepare(`SELECT id, ${selCol} FROM ${t} WHERE rev IS NULL`).all();
      if (rows.length > 0) {
        const set = db.prepare(`UPDATE ${t} SET rev = ? WHERE id = ?`);
        for (const r of rows) {
          const iso = normalizeTs(r[selCol]);
          set.run(iso, r.id);
        }
      }
    }
  }

  // uid indexes
  for (const t of SYNC_TABLES) {
    try { if (colExists(db, t, 'uid')) db.exec(`CREATE INDEX IF NOT EXISTS idx_${t}_uid ON ${t}(uid)`); } catch { /* ignore */ }
  }
}

// run after migration
ensureSyncInfra();

/* ---------- exports ---------- */
module.exports = {
  db, DATA_DIR, UPLOADS_DIR, BACKUP_DIR, DB_PATH,
  migrate, seedCategories, usersCount,
};