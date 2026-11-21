'use strict';
/**
 * Sync API for the offline-first PWA (/app).
 *
 * Model:
 *  - Every syncable row has a stable `uid` (client-generated UUID or server-trigger),
 *    a `deleted` tombstone flag, and a server-clock `rev` (maintained by DB triggers).
 *  - Pull: GET-able via POST /api/sync/pull { since } → rows with rev > since.
 *  - Push: POST /api/sync/push { ops: [{op:'upsert'|'delete', table, uid, ts, data}] }
 *    → applies ops, never overwrites newer server data (conflicts returned, not applied).
 *  - Bootstrap: POST /api/bootstrap → full snapshot for a fresh device.
 * Auth: session cookie (same as the web app). CSRF via X-CSRF-Token header.
 */
const express = require('express');
const { db } = require('../db');
const H = require('../helpers');

const router = express.Router();

const SYNC_TABLES = {
  categories: { cols: ['name', 'module', 'workspace', 'color'] },
  projects: { cols: ['name', 'description', 'workspace', 'start_date', 'target_date', 'status', 'progress'] },
  tasks: { cols: ['title', 'description', 'workspace', 'priority', 'due_date', 'due_time', 'status', 'reminder_at', 'recurrence', 'completed_at'] },
  events: { cols: ['title', 'description', 'workspace', 'start_date', 'start_time', 'end_date', 'end_time', 'recurrence', 'reminder_minutes'] },
  notes: { cols: ['title', 'content', 'workspace', 'tags', 'pinned'] },
  expenses: { cols: ['title', 'amount', 'type', 'workspace', 'date', 'payment_method', 'description'] },
};
const REF_COLS = { tasks: { category_id: 'categories', project_id: 'projects' }, events: { category_id: 'categories' }, notes: { category_id: 'categories' }, expenses: { category_id: 'categories' } };

const nowIso = () => new Date().toISOString();

function uidToId(table, uid, userId) {
  if (!uid) return null;
  const row = db.prepare(`SELECT id FROM ${table} WHERE uid = ? AND user_id = ?`).get(uid, userId);
  return row ? row.id : null;
}
function idToUid(table, id) {
  if (!id) return null;
  const row = db.prepare(`SELECT uid FROM ${table} WHERE id = ?`).get(id);
  return row ? row.uid : null;
}

function sanitize(table, data, userId) {
  const clean = {};
  const cols = SYNC_TABLES[table].cols;
  for (const [k, v] of Object.entries(data || {})) {
    if (k === 'category_uid' || k === 'project_uid') continue;
    if (!cols.includes(k)) continue;
    if (k === 'amount') { clean.amount = Math.max(0, Math.round(Number(v) || 0)); continue; }
    if (k === 'progress') { clean.progress = Math.min(100, Math.max(0, Math.round(Number(v) || 0))); continue; }
    if (k === 'pinned' || k === 'deleted' || k === 'reminder_minutes') { clean[k] = v == null ? null : Math.round(Number(v) || 0); continue; }
    if (k === 'status' && table === 'tasks') { clean.status = H.enumVal(v, H.TASK_STATUSES, 'pending'); continue; }
    if (k === 'workspace') { clean.workspace = H.enumVal(v, H.WORKSPACES, 'personal'); continue; }
    if (k === 'priority') { clean.priority = H.enumVal(v, H.PRIORITIES, 'medium'); continue; }
    if (k === 'recurrence') { clean.recurrence = H.enumVal(v, H.RECURRENCES, 'none'); continue; }
    if (k === 'type') { clean.type = H.enumVal(v, H.EXPENSE_TYPES, 'expense'); continue; }
    if (k === 'payment_method') { clean.payment_method = H.enumVal(v, H.PAYMENT_METHODS, 'cash'); continue; }
    if (k === 'module') { clean.module = ['task', 'event', 'note', 'expense'].includes(v) ? v : 'task'; continue; }
    if (k === 'status') { clean.status = H.enumVal(v, H.PROJECT_STATUSES, 'planning'); continue; }
    clean[k] = v == null ? null : String(v).slice(0, 50000);
  }
  // reference columns: client sends <name>_uid
  const refs = REF_COLS[table] || {};
  for (const [col, refTable] of Object.entries(refs)) {
    const uidKey = col.replace('_id', '_uid');
    if (data && uidKey in data) clean[col] = data[uidKey] ? uidToId(refTable, data[uidKey], userId) : null;
  }
  return clean;
}

function serialize(table, row) {
  if (!row) return null;
  const out = { ...row };
  const refs = REF_COLS[table] || {};
  for (const [col, refTable] of Object.entries(refs)) {
    out[col.replace('_id', '_uid')] = idToUid(refTable, row[col]);
    delete out[col];
  }
  return out;
}

/* ---------------- me / csrf ---------------- */
router.get('/me', (req, res) => {
  const u = req.user;
  res.json({
    user: {
      id: u.id, name: u.name, email: u.email, role: u.role,
      language: u.language, theme: u.theme, currency: u.currency,
      timezone: u.timezone, notif_enabled: u.notif_enabled,
    },
    server_time: nowIso(),
  });
});

router.get('/csrf', (req, res) => res.json({ csrf: req.session.csrf }));

/* ---------------- bootstrap (fresh device / reinstall) ---------------- */
router.post('/bootstrap', (req, res) => {
  const uid = req.user.id;
  const out = { server_time: nowIso(), data: {} };
  for (const table of Object.keys(SYNC_TABLES)) {
    const rows = db.prepare(`SELECT * FROM ${table} WHERE user_id = ? AND deleted = 0`).all(uid);
    out.data[table] = rows.map(r => serialize(table, r));
  }
  res.json(out);
});

/* ---------------- pull: everything changed since a watermark ---------------- */
router.post('/sync/pull', (req, res) => {
  const uid = req.user.id;
  const since = String(req.body.since || '');
  const valid = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z?$/.test(since);
  const watermark = valid ? since : null; // ISO from server_time of last pull
  const out = { server_time: nowIso(), changes: {} };
  for (const table of Object.keys(SYNC_TABLES)) {
    const rows = watermark
      ? db.prepare(`SELECT * FROM ${table} WHERE user_id = ? AND rev > ?`).all(uid, watermark)
      : db.prepare(`SELECT * FROM ${table} WHERE user_id = ?`).all(uid);
    out.changes[table] = rows.map(r => serialize(table, r));
  }
  res.json(out);
});

/* ---------------- push: apply queued client ops ---------------- */
router.post('/sync/push', (req, res) => {
  const userId = req.user.id;
  const ops = Array.isArray(req.body.ops) ? req.body.ops.slice(0, 500) : [];
  const applied = [];
  const conflicts = [];
  const errors = [];

  const applyOp = (op) => {
    const table = SYNC_TABLES[op.table] ? op.table : null;
    if (!table || !op.uid || !/^[0-9a-fA-F-]{10,40}$/.test(String(op.uid))) {
      errors.push({ uid: op.uid, reason: 'bad op' });
      return;
    }
    const ts = /^\d{4}-\d{2}-\d{2}T/.test(String(op.ts)) ? op.ts : nowIso();
    const existing = db.prepare(`SELECT * FROM ${table} WHERE uid = ? AND user_id = ?`).get(op.uid, userId);

    if (op.op === 'delete') {
      if (!existing) {
        // create a tombstone so other devices learn about the deletion
        const cols = SYNC_TABLES[table].cols;
        const data = sanitize(table, op.data || {}, userId);
        const colNames = cols.filter(c => data[c] !== undefined);
        db.prepare(`INSERT INTO ${table} (user_id, uid, ${colNames.join(',')}, deleted, updated_at) VALUES (?, ?, ${colNames.map(() => '?').join(',')}, 1, ?)`)
          .run(userId, op.uid, ...colNames.map(c => data[c]), nowIso());
      } else if (!existing.deleted) {
        db.prepare(`UPDATE ${table} SET deleted = 1, updated_at = ? WHERE id = ?`).run(nowIso(), existing.id);
      }
      applied.push({ table, uid: op.uid });
      return;
    }

    // upsert
    const data = sanitize(table, op.data, userId);
    if (data.title != null && data.title === '') { errors.push({ uid: op.uid, reason: 'empty title' }); return; }
    if (!existing) {
      const cols = SYNC_TABLES[table].cols.filter(c => data[c] !== undefined);
      const withCreated = ['created_at', ...cols, 'updated_at'];
      const vals = [nowIso(), ...cols.map(c => data[c]), ts];
      db.prepare(`INSERT INTO ${table} (user_id, uid, ${withCreated.join(',')}) VALUES (?, ?, ${withCreated.map(() => '?').join(',')})`)
        .run(userId, op.uid, ...vals);
      applied.push({ table, uid: op.uid });
      return;
    }
    // conflict policy: never overwrite newer server data
    const serverRev = existing.rev || normalize(existing.updated_at);
    if (serverRev > ts && !existing.deleted) {
      conflicts.push({ table, uid: op.uid, server: serialize(table, existing) });
      return;
    }
    const cols = SYNC_TABLES[table].cols.filter(c => data[c] !== undefined);
    if (cols.length) {
      db.prepare(`UPDATE ${table} SET ${cols.map(c => `${c} = ?`).join(', ')}, updated_at = ?, deleted = 0 WHERE id = ?`)
        .run(...cols.map(c => data[c]), ts, existing.id);
    } else {
      db.prepare('UPDATE ' + table + ' SET updated_at = ?, deleted = 0 WHERE id = ?').run(ts, existing.id);
    }
    applied.push({ table, uid: op.uid });
  };

  for (const op of ops) {
    try { applyOp(op); } catch (e) {
      console.error('[sync] op failed:', e.message);
      errors.push({ uid: op && op.uid, reason: 'server error' });
    }
  }
  res.json({ applied, conflicts, errors, server_time: nowIso() });
});

function normalize(s) {
  if (!s) return '';
  try { return new Date(s.endsWith('Z') || s.includes('+') ? s : s + ':00+05:00').toISOString(); } catch { return ''; }
}

module.exports = router;
