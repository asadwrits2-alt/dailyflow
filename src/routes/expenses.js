'use strict';
/** Expenses: two workspaces (personal / jamia), income+expense, summaries, category chart, CSV export. */
const express = require('express');
const { db } = require('../db');
const H = require('../helpers');

const router = express.Router();

function loadCategories(uid) {
  return db.prepare('SELECT * FROM categories WHERE user_id = ? AND module = ? ORDER BY name').all(uid, 'expense');
}
function expenseFromForm(req) {
  const title = H.cleanStr(req.body.title, 200);
  if (!title) return { error: 'Title is required.' };
  const paisa = H.moneyToPaisa(req.body.amount);
  if (paisa == null || paisa <= 0) return { error: 'Please enter a valid amount.' };
  const date = H.validDate(H.cleanStr(req.body.date, 10));
  if (!date) return { error: 'A valid date is required.' };
  return {
    title,
    amount: paisa,
    type: H.enumVal(req.body.type, H.EXPENSE_TYPES, 'expense'),
    workspace: H.enumVal(req.body.workspace, H.WORKSPACES, 'personal'),
    category_id: H.intVal(req.body.category_id, null, 1) || null,
    date,
    payment_method: H.enumVal(req.body.payment_method, H.PAYMENT_METHODS, 'cash'),
    description: H.cleanStr(req.body.description, 2000),
  };
}

router.get('/', (req, res) => {
  const uid = req.user.id;
  const ws = H.wsFilter(req) === 'all' ? 'personal' : H.wsFilter(req); // expenses always live in one workspace
  const { date } = req.now();
  const from = H.validDate(req.query.from) || `${date.slice(0, 7)}-01`;
  const to = H.validDate(req.query.to) || date;
  const typeFilter = ['all', ...H.EXPENSE_TYPES].includes(req.query.type) ? req.query.type : 'all';
  const categoryId = H.intVal(req.query.category, null, 1) || null;

  const params = { uid, ws, from, to };
  let where = 'x.user_id = @uid AND x.workspace = @ws AND x.date >= @from AND x.date <= @to';
  if (typeFilter !== 'all') { where += ' AND type = @tf'; params.tf = typeFilter; }
  if (categoryId) { where += ' AND category_id = @cat'; params.cat = categoryId; }

  const rows = db.prepare(`
    SELECT x.*, c.name AS category_name, c.color AS category_color
    FROM expenses x LEFT JOIN categories c ON c.id = x.category_id
    WHERE ${where}
    ORDER BY x.date DESC, x.id DESC LIMIT 300
  `).all(params);

  const sum = (rows2, type) => rows2.filter(r => r.type === type).reduce((a, r) => a + r.amount, 0);
  const totals = { income: sum(rows, 'income'), expense: sum(rows, 'expense') };
  totals.balance = totals.income - totals.expense;

  // day / week / month quick summaries (independent of the from/to filter)
  const weekStart = H.weekStart(date);
  const quick = {};
  for (const [key, fromD, toD] of [['today', date, date], ['week', weekStart, H.addDays(weekStart, 6)], ['month', `${date.slice(0, 7)}-01`, `${date.slice(0, 7)}-${String(H.monthDays(date)).padStart(2, '0')}`]]) {
    const r = db.prepare(`
      SELECT
        SUM(CASE WHEN type = 'income' THEN amount ELSE 0 END) AS inc,
        SUM(CASE WHEN type = 'expense' THEN amount ELSE 0 END) AS exp
      FROM expenses WHERE user_id = ? AND workspace = ? AND date >= ? AND date <= ?
    `).get(uid, ws, fromD, toD);
    quick[key] = { income: r.inc || 0, expense: r.exp || 0, balance: (r.inc || 0) - (r.exp || 0) };
  }

  // category-wise expense chart data (expenses only, within filter)
  const catMap = new Map();
  for (const r of rows.filter(r => r.type === 'expense')) {
    const key = r.category_name || 'Uncategorized';
    const cur = catMap.get(key) || { name: key, color: r.category_color || '#94a3b8', amount: 0 };
    cur.amount += r.amount;
    catMap.set(key, cur);
  }
  const catChart = [...catMap.values()].sort((a, b) => b.amount - a.amount).slice(0, 8);

  // all-time balance for this workspace
  const allTime = db.prepare(`
    SELECT
      SUM(CASE WHEN type = 'income' THEN amount ELSE 0 END) AS inc,
      SUM(CASE WHEN type = 'expense' THEN amount ELSE 0 END) AS exp
    FROM expenses WHERE user_id = ? AND workspace = ?
  `).get(uid, ws);

  res.render('expenses/list', {
    rows, totals, quick, catChart, allTime,
    ws, from, to, typeFilter, categoryId, categories: loadCategories(uid),
  });
});

router.get('/export.csv', (req, res) => {
  const uid = req.user.id;
  const ws = ['personal', 'jamia'].includes(req.query.ws) ? req.query.ws : 'personal';
  const from = H.validDate(req.query.from);
  const to = H.validDate(req.query.to);
  let where = 'x.user_id = ? AND x.workspace = ?';
  const params = [uid, ws];
  if (from) { where += ' AND date >= ?'; params.push(from); }
  if (to) { where += ' AND date <= ?'; params.push(to); }
  const rows = db.prepare(`
    SELECT x.date, x.title, x.type, c.name AS category, x.amount, x.payment_method, x.description
    FROM expenses x LEFT JOIN categories c ON c.id = x.category_id
    WHERE ${where} ORDER BY x.date, x.id
  `).all(...params);

  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = ['Date,Title,Type,Category,Amount,Payment Method,Description'];
  for (const r of rows) lines.push([r.date, r.title, r.type, r.category, H.paisaToNumber(r.amount).toFixed(2), r.payment_method, r.description].map(esc).join(','));
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="dailyflow-${ws}-expenses.csv"`);
  res.send('\ufeff' + lines.join('\n')); // BOM so Excel opens Urdu text correctly
});

router.get('/new', (req, res) => {
  const { date } = req.now();
  res.render('expenses/form', {
    expense: null, categories: loadCategories(req.user.id),
    values: { workspace: H.wsFilter(req) === 'all' ? 'personal' : H.wsFilter(req), date, type: 'expense', payment_method: 'cash' },
  });
});

router.post('/', (req, res) => {
  const uid = req.user.id;
  const data = expenseFromForm(req);
  if (data.error) return res.status(400).render('expenses/form', { expense: null, categories: loadCategories(uid), values: req.body, error: data.error });
  const now = req.now().stamp;
  db.prepare('INSERT INTO expenses (user_id, title, amount, type, workspace, category_id, date, payment_method, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(uid, data.title, data.amount, data.type, data.workspace, data.category_id, data.date, data.payment_method, data.description, now, now);
  H.flash(req, 'success', req.t('save_ok'));
  res.redirect(`/expenses?ws=${data.workspace}`);
});

router.get('/:id/edit', (req, res) => {
  const expense = db.prepare('SELECT * FROM expenses WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!expense) return res.status(404).render('error', { message: req.t('not_found') });
  res.render('expenses/form', { expense, categories: loadCategories(req.user.id), values: expense });
});

router.post('/:id', (req, res) => {
  const uid = req.user.id;
  const expense = db.prepare('SELECT * FROM expenses WHERE id = ? AND user_id = ?').get(req.params.id, uid);
  if (!expense) return res.status(404).render('error', { message: req.t('not_found') });
  const data = expenseFromForm(req);
  if (data.error) return res.status(400).render('expenses/form', { expense, categories: loadCategories(uid), values: req.body, error: data.error });
  db.prepare('UPDATE expenses SET title=?, amount=?, type=?, workspace=?, category_id=?, date=?, payment_method=?, description=?, updated_at=? WHERE id=? AND user_id=?')
    .run(data.title, data.amount, data.type, data.workspace, data.category_id, data.date, data.payment_method, data.description, req.now().stamp, expense.id, uid);
  H.flash(req, 'success', req.t('save_ok'));
  res.redirect(`/expenses?ws=${data.workspace}`);
});

router.post('/:id/delete', (req, res) => {
  db.prepare('DELETE FROM expenses WHERE id = ? AND user_id = ?').run(req.params.id, req.user.id);
  H.flash(req, 'success', req.t('deleted'));
  res.redirect(req.body.redirect || '/expenses');
});

module.exports = router;
