'use strict';
/** Projects: CRUD, status, progress, related tasks. */
const express = require('express');
const { db } = require('../db');
const H = require('../helpers');

const router = express.Router();

function projectFromForm(req) {
  const name = H.cleanStr(req.body.name, 200);
  if (!name) return { error: 'Project name is required.' };
  const startDate = H.validDate(H.cleanStr(req.body.start_date, 10));
  const targetDate = H.validDate(H.cleanStr(req.body.target_date, 10));
  if (startDate && targetDate && targetDate < startDate) return { error: 'Target date cannot be before start date.' };
  return {
    name,
    description: H.cleanStr(req.body.description, 5000),
    workspace: H.enumVal(req.body.workspace, H.WORKSPACES, 'personal'),
    start_date: startDate,
    target_date: targetDate,
    status: H.enumVal(req.body.status, H.PROJECT_STATUSES, 'planning'),
    progress: Math.max(0, Math.min(100, H.intVal(req.body.progress, 0, 0, 100))),
  };
}

router.get('/', (req, res) => {
  const uid = req.user.id;
  const ws = H.wsFilter(req);
  const params = { uid };
  let where = 'p.user_id = @uid';
  if (ws !== 'all') { where += ' AND p.workspace = @ws'; params.ws = ws; }
  const projects = db.prepare(`
    SELECT p.*,
      (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id) AS task_count,
      (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id AND t.status = 'completed') AS tasks_done
    FROM projects p WHERE ${where}
    ORDER BY CASE p.status WHEN 'active' THEN 0 WHEN 'planning' THEN 1 WHEN 'on_hold' THEN 2 ELSE 3 END, p.updated_at DESC
  `).all(params);
  res.render('projects/list', { projects, ws });
});

router.get('/new', (req, res) => {
  const { date } = req.now();
  res.render('projects/form', {
    project: null,
    values: { workspace: H.wsFilter(req) === 'all' ? 'personal' : H.wsFilter(req), start_date: date },
  });
});

router.post('/', (req, res) => {
  const uid = req.user.id;
  const data = projectFromForm(req);
  if (data.error) return res.status(400).render('projects/form', { project: null, values: req.body, error: data.error });
  const now = req.now().stamp;
  const info = db.prepare('INSERT INTO projects (user_id, name, description, workspace, start_date, target_date, status, progress, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(uid, data.name, data.description, data.workspace, data.start_date, data.target_date, data.status, data.progress, now, now);
  res.redirect(`/projects/${info.lastInsertRowid}`);
});

router.get('/:id', (req, res) => {
  const uid = req.user.id;
  const project = db.prepare('SELECT * FROM projects WHERE id = ? AND user_id = ?').get(req.params.id, uid);
  if (!project) return res.status(404).render('error', { message: req.t('not_found') });
  const tasks = db.prepare(`
    SELECT t.*, c.name AS category_name, c.color AS category_color
    FROM tasks t LEFT JOIN categories c ON c.id = t.category_id
    WHERE t.user_id = ? AND t.project_id = ?
    ORDER BY t.status != 'completed' DESC, t.due_date IS NULL, t.due_date
  `).all(uid, project.id);
  const autoProgress = tasks.length ? Math.round(tasks.filter(t => t.status === 'completed').length / tasks.length * 100) : 0;
  res.render('projects/detail', { project, tasks, autoProgress });
});

router.get('/:id/edit', (req, res) => {
  const project = db.prepare('SELECT * FROM projects WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!project) return res.status(404).render('error', { message: req.t('not_found') });
  res.render('projects/form', { project, values: project });
});

router.post('/:id', (req, res) => {
  const uid = req.user.id;
  const project = db.prepare('SELECT * FROM projects WHERE id = ? AND user_id = ?').get(req.params.id, uid);
  if (!project) return res.status(404).render('error', { message: req.t('not_found') });
  const data = projectFromForm(req);
  if (data.error) return res.status(400).render('projects/form', { project, values: req.body, error: data.error });
  db.prepare('UPDATE projects SET name=?, description=?, workspace=?, start_date=?, target_date=?, status=?, progress=?, updated_at=? WHERE id=? AND user_id=?')
    .run(data.name, data.description, data.workspace, data.start_date, data.target_date, data.status, data.progress, req.now().stamp, project.id, uid);
  res.redirect(`/projects/${project.id}`);
});

router.post('/:id/progress', (req, res) => {
  const progress = Math.max(0, Math.min(100, H.intVal(req.body.progress, null, 0, 100)));
  if (progress == null) return res.redirect(req.body.redirect || '/projects');
  db.prepare('UPDATE projects SET progress = ?, updated_at = ? WHERE id = ? AND user_id = ?').run(progress, req.now().stamp, req.params.id, req.user.id);
  res.redirect(req.body.redirect || `/projects/${req.params.id}`);
});

router.post('/:id/delete', (req, res) => {
  // tasks are kept (project_id → NULL via FK ON DELETE SET NULL); nothing is silently destroyed
  db.prepare('DELETE FROM projects WHERE id = ? AND user_id = ?').run(req.params.id, req.user.id);
  H.flash(req, 'success', req.t('deleted'));
  res.redirect('/projects');
});

module.exports = router;
