'use strict';
/**
 * Reminder system: in-app list + JSON polling API for the client.
 * Design note: built so Web Push / VAPID background notifications can be added
 * later (subscription table + server-side sender) without changing this shape.
 * This version does NOT deliver notifications when the app is closed.
 */
const express = require('express');
const { db } = require('../db');
const H = require('../helpers');

const router = express.Router();

/* page */
router.get('/', (req, res) => {
  const uid = req.user.id;
  const { date } = req.now();
  const rows = db.prepare(`
    SELECT r.*, t.title AS task_title, e.title AS event_title
    FROM reminders r
    LEFT JOIN tasks t ON t.id = r.task_id
    LEFT JOIN events e ON e.id = r.event_id
    WHERE r.user_id = ?
    ORDER BY CASE r.status WHEN 'pending' THEN 0 ELSE 1 END, r.remind_at DESC
    LIMIT 200
  `).all(uid);
  const nowStamp = req.now().stamp;
  res.render('reminders/index', {
    reminders: rows, nowStamp,
    counts: {
      pending: rows.filter(r => r.status === 'pending').length,
      due: rows.filter(r => r.status === 'pending' && r.remind_at <= nowStamp).length,
      done: rows.filter(r => r.status === 'done').length,
      dismissed: rows.filter(r => r.status === 'dismissed').length,
    },
    todayPrefix: date,
  });
});

/* JSON API for client polling — returns due reminders once each (fired_at dedup) */
router.get('/api/due', (req, res) => {
  const uid = req.user.id;
  const stamp = req.now().stamp;
  const due = db.prepare(`
    SELECT r.id, r.remind_at, r.message, t.title AS task_title, e.title AS event_title
    FROM reminders r
    LEFT JOIN tasks t ON t.id = r.task_id
    LEFT JOIN events e ON e.id = r.event_id
    WHERE r.user_id = ? AND r.status = 'pending' AND r.fired_at IS NULL AND r.remind_at <= ?
    ORDER BY r.remind_at LIMIT 10
  `).all(uid, stamp);
  if (due.length) {
    const mark = db.prepare('UPDATE reminders SET fired_at = ? WHERE id = ?');
    for (const r of due) mark.run(stamp, r.id);
  }
  res.json({ due });
});

/* actions */
router.post('/:id/done', (req, res) => {
  db.prepare("UPDATE reminders SET status = 'done' WHERE id = ? AND user_id = ?").run(req.params.id, req.user.id);
  res.redirect(req.body.redirect || '/reminders');
});
router.post('/:id/dismiss', (req, res) => {
  db.prepare("UPDATE reminders SET status = 'dismissed' WHERE id = ? AND user_id = ?").run(req.params.id, req.user.id);
  res.redirect(req.body.redirect || '/reminders');
});

module.exports = router;
