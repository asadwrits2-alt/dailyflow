'use strict';
/**
 * Settings: profile, password, preferences (language/theme/currency/timezone),
 * notification prefs, categories, backup & restore, data export.
 */
const path = require('path');
const fs = require('fs');
const express = require('express');
const { db, BACKUP_DIR, DB_PATH } = require('../db');
const H = require('../helpers');

const BACKUP_NAME_RE = /^dailyflow-backup-[\dT-]+\.db$/;

const router = express.Router();

/* ---------- automatic daily backup (optional, off by default) ---------- */
function maybeAutoBackup() {
  try {
    const auto = db.prepare("SELECT value FROM settings WHERE key = 'auto_backup'").get();
    const last = db.prepare("SELECT value FROM settings WHERE key = 'last_backup'").get();
    const today = new Date().toISOString().slice(0, 10);
    if (auto && auto.value === 'on' && (!last || !last.value || last.value < today)) {
      createBackupFile();
    }
  } catch (e) { console.error('[backup] auto backup failed:', e.message); }
}
function createBackupFile() {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const file = path.join(BACKUP_DIR, `dailyflow-backup-${stamp}.db`);
  db.prepare("VACUUM INTO ?").run(file); // safe, consistent snapshot of the live DB
  db.prepare("UPDATE settings SET value = ? WHERE key = 'last_backup'").run(new Date().toISOString().slice(0, 10));
  pruneBackups();
  return file;
}
function pruneBackups(keep = 14) { // never delete user data silently — only cap backup copies
  try {
    const files = fs.readdirSync(BACKUP_DIR).filter(f => f.endsWith('.db')).sort().reverse();
    for (const f of files.slice(keep)) fs.unlinkSync(path.join(BACKUP_DIR, f));
  } catch { /* ignore */ }
}

/* ---------- page ---------- */
router.get('/', (req, res) => {
  const uid = req.user.id;
  const categories = db.prepare('SELECT * FROM categories WHERE user_id = ? ORDER BY module, workspace, name').all(uid);
  const appSettings = Object.fromEntries(db.prepare('SELECT key, value FROM settings').all().map(r => [r.key, r.value]));
  maybeAutoBackup();
  const backups = fs.readdirSync(BACKUP_DIR).filter(f => f.endsWith('.db')).sort().reverse().map(f => {
    const st = fs.statSync(path.join(BACKUP_DIR, f));
    return { file: f, size: st.size, created: st.mtime.toISOString() };
  });
  res.render('settings/index', {
    tab: ['profile', 'preferences', 'notifications', 'categories', 'backup', 'data'].includes(req.query.tab) ? req.query.tab : 'profile',
    categories, backups, appSettings,
  });
});

/* ---------- profile ---------- */
router.post('/profile', (req, res) => {
  const uid = req.user.id;
  const name = H.cleanStr(req.body.name, 100);
  const email = H.cleanStr(req.body.email, 200).toLowerCase();
  if (!name) { H.flash(req, 'error', 'Name is required.'); return res.redirect('/settings'); }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { H.flash(req, 'error', 'Please enter a valid email.'); return res.redirect('/settings'); }
  const dupe = db.prepare('SELECT id FROM users WHERE email = ? AND id != ?').get(email, uid);
  if (dupe) { H.flash(req, 'error', 'That email is already in use.'); return res.redirect('/settings'); }
  db.prepare('UPDATE users SET name = ?, email = ?, updated_at = ? WHERE id = ?').run(name, email, new Date().toISOString(), uid);
  H.flash(req, 'success', req.t('profile_updated'));
  res.redirect('/settings');
});

/* ---------- password ---------- */
router.post('/password', (req, res) => {
  const uid = req.user.id;
  const current = String(req.body.current_password || '');
  const next = String(req.body.new_password || '');
  const confirm = String(req.body.confirm_password || '');
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(uid);
  if (!H.verifyPassword(current, user.password_hash)) { H.flash(req, 'error', 'Current password is incorrect.'); return res.redirect('/settings?tab=profile'); }
  if (next.length < 8) { H.flash(req, 'error', 'New password must be at least 8 characters.'); return res.redirect('/settings?tab=profile'); }
  if (next !== confirm) { H.flash(req, 'error', 'Passwords do not match.'); return res.redirect('/settings?tab=profile'); }
  db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(H.hashPassword(next), new Date().toISOString(), uid);
  H.flash(req, 'success', req.t('password_changed'));
  res.redirect('/settings?tab=profile');
});

/* ---------- preferences ---------- */
router.post('/preferences', (req, res) => {
  const uid = req.user.id;
  const language = H.enumVal(req.body.language, ['en', 'ur'], 'en');
  const theme = H.enumVal(req.body.theme, ['light', 'dark'], 'light');
  const currency = H.cleanStr(req.body.currency, 8).toUpperCase() || 'PKR';
  const timezone = H.cleanStr(req.body.timezone, 60) || H.DEFAULT_TZ;
  db.prepare('UPDATE users SET language = ?, theme = ?, currency = ?, timezone = ?, updated_at = ? WHERE id = ?')
    .run(language, theme, currency, timezone, new Date().toISOString(), uid);
  req.session.lang = language;
  H.flash(req, 'success', req.t('save_ok'));
  res.redirect('/settings?tab=preferences');
});

/* ---------- notifications ---------- */
router.post('/notifications', (req, res) => {
  const notif = req.body.notif_enabled ? 1 : 0;
  db.prepare('UPDATE users SET notif_enabled = ?, updated_at = ? WHERE id = ?').run(notif, new Date().toISOString(), req.user.id);
  H.flash(req, 'success', req.t('save_ok'));
  res.redirect('/settings?tab=notifications');
});

/* ---------- categories ---------- */
router.post('/categories', (req, res) => {
  const name = H.cleanStr(req.body.name, 60);
  const module = H.enumVal(req.body.module, ['task', 'event', 'note', 'expense'], 'task');
  const workspace = H.enumVal(req.body.workspace, H.WORKSPACES, 'personal');
  const color = /^#[0-9a-fA-F]{6}$/.test(req.body.color || '') ? req.body.color : '#6366f1';
  if (name) {
    db.prepare('INSERT OR IGNORE INTO categories (user_id, name, module, workspace, color, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(req.user.id, name, module, workspace, color, new Date().toISOString());
  }
  res.redirect('/settings?tab=categories');
});
router.post('/categories/:id/delete', (req, res) => {
  db.prepare('DELETE FROM categories WHERE id = ? AND user_id = ?').run(req.params.id, req.user.id); // references become NULL, records are kept
  res.redirect('/settings?tab=categories');
});

/* ---------- backup & restore ---------- */
router.post('/backup/create', (req, res) => {
  createBackupFile();
  H.flash(req, 'success', 'Backup created.');
  res.redirect('/settings?tab=backup');
});
router.post('/backup/auto', (req, res) => {
  const on = req.body.auto_backup ? 'on' : 'off';
  db.prepare("UPDATE settings SET value = ? WHERE key = 'auto_backup'").run(on);
  H.flash(req, 'success', req.t('save_ok'));
  res.redirect('/settings?tab=backup');
});
router.get('/backup/download/:file', (req, res) => {
  const file = path.basename(req.params.file);
  if (!BACKUP_NAME_RE.test(file)) return res.status(400).render('error', { message: 'Invalid file.' });
  const full = path.join(BACKUP_DIR, file);
  if (!fs.existsSync(full)) return res.status(404).render('error', { message: req.t('not_found') });
  res.download(full);
});

/* restore: intentionally explicit + destructive confirmation (typed RESTORE) */
router.post('/backup/restore', (req, res) => {
  const file = path.basename(String(req.body.backup_file || ''));
  const confirm = String(req.body.confirm || '').trim().toUpperCase();
  if (!BACKUP_NAME_RE.test(file) || !fs.existsSync(path.join(BACKUP_DIR, file))) {
    H.flash(req, 'error', 'Backup file not found.');
    return res.redirect('/settings?tab=backup');
  }
  if (confirm !== 'RESTORE') {
    H.flash(req, 'error', 'Confirmation failed — nothing was changed. Type RESTORE exactly to confirm.');
    return res.redirect('/settings?tab=backup');
  }
  try {
    // safety snapshot of the current DB first (never destroys the only copy)
    createBackupFile();
    // close the live connection, remove DB + WAL/SHM, then swap in the restore copy
    db.close();
    for (const suffix of ['', '-wal', '-shm']) {
      const p = DB_PATH + suffix;
      if (fs.existsSync(p)) fs.rmSync(p);
    }
    fs.copyFileSync(path.join(BACKUP_DIR, file), DB_PATH);
    req.session.userId = null; // force re-login on the restored data
    res.redirect('/login?restored=1');
    // the app must restart to reopen the database — exit cleanly after the response
    setTimeout(() => process.exit(0), 300);
  } catch (e) {
    console.error('[backup] restore failed:', e.message);
    H.flash(req, 'error', 'Restore failed: ' + e.message + '. Nothing was replaced.');
    res.redirect('/settings?tab=backup');
  }
});

/* ---------- data export ---------- */
router.get('/export/:what.csv', (req, res) => {
  const uid = req.user.id;
  const what = req.params.what;
  let rows, header;
  if (what === 'tasks') {
    header = 'Title,Workspace,Category,Priority,Due Date,Due Time,Status,Recurrence,Completed At,Created At';
    rows = db.prepare(`SELECT t.title, t.workspace, c.name AS cat, t.priority, t.due_date, t.due_time, t.status, t.recurrence, t.completed_at, t.created_at FROM tasks t LEFT JOIN categories c ON c.id=t.category_id WHERE t.user_id = ? ORDER BY t.created_at`).all(uid);
  } else if (what === 'notes') {
    header = 'Title,Workspace,Category,Tags,Pinned,Updated';
    rows = db.prepare(`SELECT n.title, n.workspace, c.name AS cat, n.tags, n.pinned, n.updated_at FROM notes n LEFT JOIN categories c ON c.id=n.category_id WHERE n.user_id = ? ORDER BY n.updated_at`).all(uid);
  } else if (what === 'expenses') {
    header = 'Date,Title,Type,Workspace,Category,Amount,Payment';
    rows = db.prepare(`SELECT x.date, x.title, x.type, x.workspace, c.name AS cat, x.amount, x.payment_method FROM expenses x LEFT JOIN categories c ON c.id=x.category_id WHERE x.user_id = ? ORDER BY x.date`).all(uid);
  } else if (what === 'projects') {
    header = 'Name,Workspace,Status,Progress,Start,Target';
    rows = db.prepare('SELECT name, workspace, status, progress, start_date, target_date FROM projects WHERE user_id = ? ORDER BY name').all(uid);
  } else return res.status(404).render('error', { message: req.t('not_found') });

  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [header];
  for (const r of rows) {
    const vals = Object.entries(r).map(([k, v]) => (k === 'amount' ? H.paisaToNumber(v).toFixed(2) : v));
    lines.push(vals.map(esc).join(','));
  }
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="dailyflow-${what}.csv"`);
  res.send('\ufeff' + lines.join('\n'));
});

module.exports = router;
