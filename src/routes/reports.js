'use strict';
/** Reports: daily/weekly/monthly task analytics, expenses per workspace, project progress, CSV export. */
const express = require('express');
const { db } = require('../db');
const H = require('../helpers');

const router = express.Router();

router.get('/', (req, res) => {
  const uid = req.user.id;
  const { date } = req.now();
  const from = H.validDate(req.query.from) || H.addDays(date, -29);
  const to = H.validDate(req.query.to) || date;
  const params = { uid, from, to };

  /* --- daily task stats in range --- */
  const dailyTasks = db.prepare(`
    SELECT due_date AS d,
      COUNT(*) AS total,
      SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS done,
      SUM(CASE WHEN status != 'completed' THEN 1 ELSE 0 END) AS pending
    FROM tasks WHERE user_id = @uid AND due_date >= @from AND due_date <= @to
    GROUP BY due_date ORDER BY due_date
  `).all(params);

  /* --- weekly completion --- */
  const weekly = new Map();
  for (const row of dailyTasks) {
    const wk = H.weekStart(row.d);
    const cur = weekly.get(wk) || { week: wk, total: 0, done: 0 };
    cur.total += row.total; cur.done += row.done;
    weekly.set(wk, cur);
  }

  /* --- monthly productivity (last 6 months, completion rate) --- */
  const monthly = new Map();
  for (let i = 5; i >= 0; i--) {
    const dt = H.addMonths(date, -i);
    const prefix = `${dt.slice(0, 7)}-%`;
    const r = db.prepare(`
      SELECT COUNT(*) AS total, SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS done
      FROM tasks WHERE user_id = ? AND due_date LIKE ?
    `).get(uid, prefix);
    monthly.set(dt.slice(0, 7), { month: dt.slice(0, 7), total: r.total || 0, done: r.done || 0 });
  }

  /* --- workspace completion split --- */
  const wsSplit = db.prepare(`
    SELECT workspace,
      COUNT(*) AS total,
      SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS done
    FROM tasks WHERE user_id = ? AND due_date >= ? AND due_date <= ?
    GROUP BY workspace
  `).all(uid, from, to);

  /* --- expenses per workspace in range --- */
  const expensesByWs = db.prepare(`
    SELECT workspace,
      SUM(CASE WHEN type = 'income' THEN amount ELSE 0 END) AS inc,
      SUM(CASE WHEN type = 'expense' THEN amount ELSE 0 END) AS exp
    FROM expenses WHERE user_id = @uid AND date >= @from AND date <= @to
    GROUP BY workspace
  `).all(params);

  /* --- project progress --- */
  const projects = db.prepare(`
    SELECT p.id, p.name, p.workspace, p.status, p.progress, p.target_date,
      (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id) AS task_count,
      (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id AND t.status = 'completed') AS tasks_done
    FROM projects p WHERE p.user_id = ? ORDER BY p.workspace, p.name
  `).all(uid);

  res.render('reports/index', {
    from, to, dailyTasks, weekly: [...weekly.values()], monthly: [...monthly.values()],
    wsSplit, expensesByWs, projects,
  });
});

/* CSV export of daily task report */
router.get('/tasks.csv', (req, res) => {
  const uid = req.user.id;
  const { date } = req.now();
  const from = H.validDate(req.query.from) || H.addDays(date, -29);
  const to = H.validDate(req.query.to) || date;
  const rows = db.prepare(`
    SELECT due_date AS d,
      COUNT(*) AS total,
      SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS done,
      SUM(CASE WHEN status = 'in_progress' THEN 1 ELSE 0 END) AS in_progress,
      SUM(CASE WHEN status != 'completed' AND due_date < ? THEN 1 ELSE 0 END) AS overdue
    FROM tasks WHERE user_id = ? AND due_date >= ? AND due_date <= ?
    GROUP BY due_date ORDER BY due_date
  `).all(from, uid, from, to);
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = ['Date,Total,Completed,In Progress,Overdue'];
  for (const r of rows) lines.push([r.d, r.total, r.done || 0, r.in_progress || 0, r.overdue || 0].map(esc).join(','));
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="dailyflow-task-report.csv"`);
  res.send('\ufeff' + lines.join('\n'));
});

module.exports = router;
