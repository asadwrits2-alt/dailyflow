'use strict';
/** Dashboard: overview with workspace filter (all | personal | jamia). */
const express = require('express');
const { db } = require('../db');
const H = require('../helpers');

const router = express.Router();

router.get('/', (req, res) => {
  const uid = req.user.id;
  const ws = H.wsFilter(req);
  const wsCol = ws === 'all' ? '' : ` AND workspace = '${ws}'`;       // single-table queries
  const wsSql = ws === 'all' ? '' : ` AND t.workspace = '${ws}'`;     // queries joined with categories
  const { date, time, weekday } = req.now();
  const weekStartYmd = H.weekStart(date);

  // --- task stats for today ---
  const stats = db.prepare(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS done,
      SUM(CASE WHEN status != 'completed' THEN 1 ELSE 0 END) AS pending,
      SUM(CASE WHEN status != 'completed' AND due_date < ? THEN 1 ELSE 0 END) AS overdue,
      SUM(CASE WHEN status = 'in_progress' THEN 1 ELSE 0 END) AS prog
    FROM tasks WHERE user_id = ? AND due_date = ?${wsCol}
  `).get(date, uid, date);

  // overdue regardless of due date (all time, not just today's tasks)
  const overdueAll = db.prepare(`
    SELECT COUNT(*) AS n FROM tasks WHERE user_id = ? AND status != 'completed' AND due_date IS NOT NULL AND due_date < ?${wsCol}
  `).get(uid, date);

  // --- today's task list ---
  const todayTasks = db.prepare(`
    SELECT t.*, c.name AS category_name, c.color AS category_color
    FROM tasks t LEFT JOIN categories c ON c.id = t.category_id
    WHERE t.user_id = ? AND t.due_date = ?${wsSql}
    ORDER BY CASE t.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, t.due_time IS NULL, t.due_time
    LIMIT 8
  `).all(uid, date);

  // --- upcoming events (next 5, expanding recurrences) ---
  const evRows = db.prepare(`
    SELECT e.*, c.name AS category_name, c.color AS category_color
    FROM events e LEFT JOIN categories c ON c.id = e.category_id
    WHERE e.user_id = ?${ws === 'all' ? '' : ` AND e.workspace = '${ws}'`}
    ORDER BY e.start_date, e.start_time LIMIT 200
  `).all(uid);
  const upcoming = [];
  for (const e of evRows) {
    for (const occ of H.occurrences(e.start_date, e.recurrence, date, H.addDays(date, 30))) {
      upcoming.push({ ...e, occ_date: occ });
      if (upcoming.length >= 6) break;
    }
    if (upcoming.length >= 6) break;
  }
  upcoming.sort((a, b) => (a.occ_date + a.start_time).localeCompare(b.occ_date + b.start_time));

  // --- today's reminders (pending, due today or earlier) ---
  const reminders = db.prepare(`
    SELECT r.*, t.title AS task_title
    FROM reminders r LEFT JOIN tasks t ON t.id = r.task_id
    WHERE r.user_id = ? AND r.status = 'pending' AND r.remind_at <= ?
    ORDER BY r.remind_at LIMIT 6
  `).all(uid, `${date}T23:59`);

  // --- recent notes ---
  const notes = db.prepare(
    `SELECT id, title, workspace, updated_at FROM notes WHERE user_id = ?${wsCol} ORDER BY pinned DESC, updated_at DESC LIMIT 4`
  ).all(uid);

  // --- recent expenses ---
  const expenses = db.prepare(
    `SELECT id, title, amount, type, date, workspace FROM expenses WHERE user_id = ?${wsCol} ORDER BY date DESC, id DESC LIMIT 5`
  ).all(uid);

  // expense totals this month
  const monthPrefix = date.slice(0, 7);
  const expTotals = db.prepare(`
    SELECT
      SUM(CASE WHEN type = 'income' THEN amount ELSE 0 END) AS inc,
      SUM(CASE WHEN type = 'expense' THEN amount ELSE 0 END) AS exp
    FROM expenses WHERE user_id = ? AND date LIKE ?${wsCol}
  `).get(uid, `${monthPrefix}-%`) || { inc: null, exp: null };

  // --- weekly completion chart data (last 7 days, Mon-based) ---
  const chart = [];
  for (let i = 0; i < 7; i++) {
    const d = H.addDays(weekStartYmd, i);
    const row = db.prepare(`
      SELECT COUNT(*) AS total, SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS done
      FROM tasks WHERE user_id = ? AND due_date = ?${wsCol}
    `).get(uid, d);
    chart.push({ date: d, label: ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][new Date(d + 'T00:00:00Z').getUTCDay()], total: row.total || 0, done: row.done || 0 });
  }

  const greeting = Number(time.slice(0, 2)) < 12 ? req.t('good_morning') : Number(time.slice(0, 2)) < 17 ? req.t('good_afternoon') : req.t('good_evening');

  res.render('dashboard', {
    greeting, date, weekday, ws, stats, overdueAll: overdueAll.n,
    todayTasks, upcoming, reminders, notes, expenses, expTotals, chart,
  });
});

module.exports = router;
