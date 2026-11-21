'use strict';
/** Notes: CRUD, pin, categories, tags, search. */
const express = require('express');
const { db } = require('../db');
const H = require('../helpers');

const router = express.Router();

function loadCategories(uid) {
  return db.prepare('SELECT * FROM categories WHERE user_id = ? AND module = ? ORDER BY name').all(uid, 'note');
}
function noteFromForm(req) {
  const title = H.cleanStr(req.body.title, 200);
  if (!title) return { error: 'Title is required.' };
  return {
    title,
    content: H.cleanStr(req.body.content, 50000),
    workspace: H.enumVal(req.body.workspace, H.WORKSPACES, 'personal'),
    category_id: H.intVal(req.body.category_id, null, 1) || null,
    tags: H.cleanStr(req.body.tags, 300).split(',').map(t => t.trim()).filter(Boolean).slice(0, 12).join(','),
  };
}

router.get('/', (req, res) => {
  const uid = req.user.id;
  const ws = H.wsFilter(req);
  const q = H.cleanStr(req.query.q, 100);
  const params = { uid };
  let where = 'n.user_id = @uid';
  if (ws !== 'all') { where += ' AND workspace = @ws'; params.ws = ws; }
  if (q) { where += ' AND (title LIKE @q OR content LIKE @q OR tags LIKE @q)'; params.q = `%${q}%`; }
  const notes = db.prepare(`
    SELECT n.*, c.name AS category_name, c.color AS category_color
    FROM notes n LEFT JOIN categories c ON c.id = n.category_id
    WHERE ${where}
    ORDER BY n.pinned DESC, n.updated_at DESC LIMIT 200
  `).all(params);
  res.render('notes/list', { notes, ws, q, categories: loadCategories(uid) });
});

router.get('/new', (req, res) => {
  res.render('notes/form', {
    note: null, categories: loadCategories(req.user.id),
    values: { workspace: H.wsFilter(req) === 'all' ? 'personal' : H.wsFilter(req) },
  });
});

router.post('/', (req, res) => {
  const uid = req.user.id;
  const data = noteFromForm(req);
  if (data.error) return res.status(400).render('notes/form', { note: null, categories: loadCategories(uid), values: req.body, error: data.error });
  const now = req.now().stamp;
  db.prepare('INSERT INTO notes (user_id, title, content, workspace, category_id, tags, pinned, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)')
    .run(uid, data.title, data.content, data.workspace, data.category_id, data.tags, now, now);
  H.flash(req, 'success', req.t('save_ok'));
  res.redirect('/notes');
});

router.get('/:id/edit', (req, res) => {
  const note = db.prepare('SELECT * FROM notes WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!note) return res.status(404).render('error', { message: req.t('not_found') });
  res.render('notes/form', { note, categories: loadCategories(req.user.id), values: note });
});

router.post('/:id', (req, res) => {
  const uid = req.user.id;
  const note = db.prepare('SELECT * FROM notes WHERE id = ? AND user_id = ?').get(req.params.id, uid);
  if (!note) return res.status(404).render('error', { message: req.t('not_found') });
  const data = noteFromForm(req);
  if (data.error) return res.status(400).render('notes/form', { note, categories: loadCategories(uid), values: req.body, error: data.error });
  db.prepare('UPDATE notes SET title=?, content=?, workspace=?, category_id=?, tags=?, updated_at=? WHERE id=? AND user_id=?')
    .run(data.title, data.content, data.workspace, data.category_id, data.tags, req.now().stamp, note.id, uid);
  H.flash(req, 'success', req.t('save_ok'));
  res.redirect('/notes');
});

router.post('/:id/pin', (req, res) => {
  db.prepare('UPDATE notes SET pinned = 1 - pinned, updated_at = updated_at WHERE id = ? AND user_id = ?').run(req.params.id, req.user.id);
  res.redirect(req.body.redirect || '/notes');
});

router.post('/:id/delete', (req, res) => {
  db.prepare('DELETE FROM notes WHERE id = ? AND user_id = ?').run(req.params.id, req.user.id);
  H.flash(req, 'success', req.t('deleted'));
  res.redirect(req.body.redirect || '/notes');
});

module.exports = router;
