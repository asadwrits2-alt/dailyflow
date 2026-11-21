'use strict';
/** Task management: CRUD, search/filter/sort, day/week/month views, completion + recurrence. */
const express = require('express');
const { db } = require('../db');
const H = require('../helpers');

const router = express.Router();

function loadCategories(uid) {
  return db.prepare('SELECT * FROM categories WHERE user_id = ? AND module = ? ORDER BY name').all(uid, 'task');
}
function loadProjects(uid) {
  return db.prepare("SELECT id, name, workspace, status FROM projects WHERE user_id = ? AND status IN ('planning','active','on_hold') ORDER BY name").all(uid);
}
function syncReminder(uid, taskId, reminderAt, title) {
  db.prepare('DELETE FROM reminders WHERE task_id = ? AND status = ?').run(taskId, 'pending');
  if (reminderAt) {
    db.prepare('INSERT INTO reminders (user_id, task_id, remind_at, message, status, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(uid, taskId, reminderAt, title, 'pending', new Date().toISOString());
  }
}
function taskFromForm(req, uid) {
  const title = H.cleanStr(req.body.title, 200);
  if (!title) return { error: 'Title is required.' };
  const dueDate = H.validDate(H.cleanStr(req.body.due_date, 10));
  const dueTime = H.validTime(H.cleanStr(req.body.due_time, 5));
  let reminderAt = H.validStamp(H.cleanStr(req.body.reminder_at, 20));
  if (reminderAt && (!dueDate || !dueTime)) reminderAt = null; // reminder needs context; keep simple when no due date/time
  return {
    title,
    description: H.cleanStr(req.body.description, 5000),
    workspace: H.enumVal(req.body.workspace, H.WORKSPACES, 'personal'),
    category_id: H.intVal(req.body.category_id, null, 1) || null,
    priority: H.enumVal(req.body.priority, H.PRIORITIES, 'medium'),
    due_date: dueDate,
    due_time: dueTime,
    status: H.enumVal(req.body.status, H.TASK_STATUSES, 'pending'),
    reminder_at: reminderAt,
    recurrence: H.enumVal(req.body.recurrence, H.RECURRENCES, 'none'),
    project_id: H.intVal(req.body.project_id, null, 1) || null,
  };
}

/* ---------------- list ---------------- */
router.get('/', (req, res) => {
  const uid = req.user.id;
  const view = ['day', 'week', 'month', 'list'].includes(req.query.view) ? req.query.view : 'list';
  const ws = H.wsFilter(req);
  const { date } = req.now();
  const q = H.cleanStr(req.query.q, 100);
  const status = ['pending', 'in_progress', 'completed', 'overdue', 'all'].includes(req.query.status) ? req.query.status : 'all';
  const priority = ['all', ...H.PRIORITIES].includes(req.query.priority) ? req.query.priority : 'all';
  const categoryId = H.intVal(req.query.category, null, 1) || null;
  const sort = ['due', 'priority', 'created'].includes(req.query.sort) ? req.query.sort : 'due';
  const refDate = H.validDate(req.query.date) || date;

  const where = ['t.user_id = @uid'];
  const params = { uid };
  if (ws !== 'all') { where.push('t.workspace = @ws'); params.ws = ws; }
  if (q) { where.push('(t.title LIKE @q OR t.description LIKE @q)'); params.q = `%${q}%`; }
  if (priority !== 'all') { where.push('t.priority = @p'); params.p = priority; }
  if (categoryId) { where.push('t.category_id = @cat'); params.cat = categoryId; }
  if (status === 'overdue') { where.push("t.status != 'completed' AND t.due_date IS NOT NULL AND t.due_date < @today"); params.today = date; }
  else if (status !== 'all') { where.push('t.status = @st'); params.st = status; }

  let rangeWhere = '';
  if (view === 'day') { rangeWhere = 'AND t.due_date = @ref'; params.ref = refDate; }
  else if (view === 'week') {
    rangeWhere = 'AND t.due_date >= @wstart AND t.due_date <= @wend';
    params.wstart = H.weekStart(refDate); params.wend = H.addDays(params.wstart, 6);
  } else if (view === 'month') {
    rangeWhere = 'AND t.due_date LIKE @mprefix';
    params.mprefix = `${refDate.slice(0, 7)}-%`;
  }

  const orderSql = sort === 'priority'
    ? `CASE t.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, t.due_date IS NULL, t.due_date, t.due_time IS NULL, t.due_time`
    : sort === 'created' ? 't.created_at DESC, t.id DESC'
    : `t.status != 'completed' DESC, t.due_date IS NULL, t.due_date, t.due_time IS NULL, t.due_time`;

  const tasks = db.prepare(`
    SELECT t.*, c.name AS category_name, c.color AS category_color, p.name AS project_name
    FROM tasks t
    LEFT JOIN categories c ON c.id = t.category_id
    LEFT JOIN projects p ON p.id = t.project_id
    WHERE ${where.join(' AND ')} ${rangeWhere}
    ORDER BY ${orderSql}
  `).all(params);

  // group for week/month views
  let groups = null;
  if (view === 'week' || view === 'month') {
    groups = new Map();
    for (const t of tasks) {
      const key = t.due_date || 'none';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(t);
    }
  }

  res.render('tasks/list', {
    tasks, groups, view, ws, q, status, priority, categoryId, sort, refDate,
    categories: loadCategories(uid),
    stats: {
      pending: tasks.filter(t => t.status === 'pending').length,
      prog: tasks.filter(t => t.status === 'in_progress').length,
      done: tasks.filter(t => t.status === 'completed').length,
    },
  });
});

/* ---------------- create ---------------- */
router.get('/new', (req, res) => {
  res.render('tasks/form', {
    task: null, categories: loadCategories(req.user.id), projects: loadProjects(req.user.id),
    values: { workspace: H.wsFilter(req) === 'all' ? 'personal' : H.wsFilter(req), due_date: req.now().date },
  });
});

router.post('/', (req, res) => {
  const uid = req.user.id;
  const data = taskFromForm(req, uid);
  if (data.error) return res.status(400).render('tasks/form', { task: null, categories: loadCategories(uid), projects: loadProjects(uid), values: req.body, error: data.error });
  const now = req.now();
  const info = db.prepare(`
    INSERT INTO tasks (user_id, project_id, title, description, workspace, category_id, priority, due_date, due_time, status, reminder_at, recurrence, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(uid, data.project_id, data.title, data.description, data.workspace, data.category_id, data.priority, data.due_date, data.due_time, data.status, data.reminder_at, data.recurrence, now.stamp, now.stamp);
  syncReminder(uid, info.lastInsertRowid, data.reminder_at, data.title);
  H.flash(req, 'success', req.t('save_ok'));
  res.redirect(req.body.redirect || '/tasks');
});

/* ---------------- edit ---------------- */
router.get('/:id/edit', (req, res) => {
  const task = db.prepare('SELECT * FROM tasks WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!task) return res.status(404).render('error', { message: req.t('not_found') });
  res.render('tasks/form', { task, categories: loadCategories(req.user.id), projects: loadProjects(req.user.id), values: task });
});

router.post('/:id', (req, res) => {
  const uid = req.user.id;
  const task = db.prepare('SELECT * FROM tasks WHERE id = ? AND user_id = ?').get(req.params.id, uid);
  if (!task) return res.status(404).render('error', { message: req.t('not_found') });
  const data = taskFromForm(req, uid);
  if (data.error) return res.status(400).render('tasks/form', { task, categories: loadCategories(uid), projects: loadProjects(uid), values: req.body, error: data.error });
  db.prepare(`
    UPDATE tasks SET project_id=?, title=?, description=?, workspace=?, category_id=?, priority=?, due_date=?, due_time=?, status=?, reminder_at=?, recurrence=?, updated_at=?
    WHERE id = ? AND user_id = ?
  `).run(data.project_id, data.title, data.description, data.workspace, data.category_id, data.priority, data.due_date, data.due_time, data.status, data.reminder_at, data.recurrence, req.now().stamp, task.id, uid);
  // if it was completed and now reopened, clear completed_at
  if (data.status !== 'completed' && task.status === 'completed') {
    db.prepare('UPDATE tasks SET completed_at = NULL WHERE id = ?').run(task.id);
  }
  if (data.status === 'completed' && task.status !== 'completed') {
    db.prepare('UPDATE tasks SET completed_at = ? WHERE id = ?').run(req.now().stamp, task.id);
    db.prepare("UPDATE reminders SET status = 'done' WHERE task_id = ? AND status = 'pending'").run(task.id);
  } else {
    syncReminder(uid, task.id, data.reminder_at, data.title);
  }
  H.flash(req, 'success', req.t('save_ok'));
  res.redirect(req.body.redirect || '/tasks');
});

/* ---------------- status actions ---------------- */
router.post('/:id/complete', (req, res) => {
  const uid = req.user.id;
  const task = db.prepare('SELECT * FROM tasks WHERE id = ? AND user_id = ?').get(req.params.id, uid);
  if (!task) return res.status(404).json({ error: 'not found' });
  const now = req.now().stamp;
  db.prepare("UPDATE tasks SET status = 'completed', completed_at = ?, updated_at = ? WHERE id = ?").run(now, now, task.id);
  db.prepare("UPDATE reminders SET status = 'done' WHERE task_id = ? AND status = 'pending'").run(task.id);

  // recurrence: create the next occurrence correctly
  if (task.recurrence && task.recurrence !== 'none' && task.due_date) {
    const nextDate = H.nextOccurrence(task.due_date, task.recurrence);
    if (nextDate) {
      let nextReminder = null;
      if (task.reminder_at) {
        const rTime = task.reminder_at.split('T')[1];
        nextReminder = `${nextDate}T${rTime}`;
      }
      db.prepare(`
        INSERT INTO tasks (user_id, project_id, title, description, workspace, category_id, priority, due_date, due_time, status, reminder_at, recurrence, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)
      `).run(uid, task.project_id, task.title, task.description, task.workspace, task.category_id, task.priority, nextDate, task.due_time, nextReminder, task.recurrence, now, now);
      if (nextReminder) syncReminder(uid, db.prepare('SELECT last_insert_rowid() AS id').get().id, nextReminder, task.title);
    }
  }
  if (req.accepts('json') && req.path.startsWith('/api/')) return res.json({ ok: true });
  res.redirect(req.body.redirect || '/tasks');
});

router.post('/:id/status', (req, res) => {
  const uid = req.user.id;
  const status = H.enumVal(req.body.status, H.TASK_STATUSES, 'pending');
  const task = db.prepare('SELECT * FROM tasks WHERE id = ? AND user_id = ?').get(req.params.id, uid);
  if (!task) return res.status(404).json({ error: 'not found' });
  const now = req.now().stamp;
  db.prepare('UPDATE tasks SET status = ?, completed_at = ?, updated_at = ? WHERE id = ?').run(
    status, status === 'completed' ? now : null, now, task.id
  );
  if (status === 'completed') db.prepare("UPDATE reminders SET status = 'done' WHERE task_id = ? AND status = 'pending'").run(task.id);
  else syncReminder(uid, task.id, task.reminder_at, task.title);
  res.redirect(req.body.redirect || '/tasks');
});

/* ---------------- delete (confirmed client-side) ---------------- */
router.post('/:id/delete', (req, res) => {
  db.prepare('DELETE FROM tasks WHERE id = ? AND user_id = ?').run(req.params.id, req.user.id);
  H.flash(req, 'success', req.t('deleted'));
  res.redirect(req.body.redirect || '/tasks');
});

module.exports = router;
