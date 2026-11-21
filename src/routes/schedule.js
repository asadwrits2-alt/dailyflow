'use strict';
/** Schedule & calendar: day / week / month views, event CRUD, recurring events, reminders. */
const express = require('express');
const { db } = require('../db');
const H = require('../helpers');

const router = express.Router();

function loadCategories(uid) {
  return db.prepare('SELECT * FROM categories WHERE user_id = ? AND module = ? ORDER BY name').all(uid, 'event');
}
function syncEventReminder(uid, eventId, startDate, startTime, reminderMinutes, title) {
  db.prepare('DELETE FROM reminders WHERE event_id = ? AND status = ?').run(eventId, 'pending');
  if (reminderMinutes == null) return;
  const remindAt = H.addMinutesToStamp(`${startDate}T${startTime}`, -reminderMinutes);
  db.prepare('INSERT INTO reminders (user_id, event_id, remind_at, message, status, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(uid, eventId, remindAt, title, 'pending', new Date().toISOString());
}
function eventFromForm(req) {
  const title = H.cleanStr(req.body.title, 200);
  if (!title) return { error: 'Title is required.' };
  const startDate = H.validDate(H.cleanStr(req.body.start_date, 10));
  const startTime = H.validTime(H.cleanStr(req.body.start_time, 5));
  if (!startDate || !startTime) return { error: 'Valid start date and time are required.' };
  const endDate = H.validDate(H.cleanStr(req.body.end_date, 10));
  const endTime = H.validTime(H.cleanStr(req.body.end_time, 5));
  if (endDate && endDate < startDate) return { error: 'End date cannot be before start date.' };
  return {
    title,
    description: H.cleanStr(req.body.description, 5000),
    workspace: H.enumVal(req.body.workspace, H.WORKSPACES, 'personal'),
    category_id: H.intVal(req.body.category_id, null, 1) || null,
    start_date: startDate,
    start_time: startTime,
    end_date: endDate || startDate,
    end_time: endTime || startTime,
    recurrence: H.enumVal(req.body.recurrence, H.RECURRENCES, 'none'),
    reminder_minutes: req.body.reminder_minutes === '' || req.body.reminder_minutes == null ? null : H.intVal(req.body.reminder_minutes, null, 0, 10080),
  };
}

/* ---------------- views ---------------- */
router.get('/', (req, res) => {
  const uid = req.user.id;
  const view = ['day', 'week', 'month'].includes(req.query.view) ? req.query.view : 'week';
  const ws = H.wsFilter(req);
  const { date } = req.now();
  const refDate = H.validDate(req.query.date) || date;
  const params = { uid };
  let wsSql = '';
  if (ws !== 'all') { params.ws = ws; wsSql = 'AND e.workspace = @ws'; }

  const rows = db.prepare(`
    SELECT e.*, c.name AS category_name, c.color AS category_color
    FROM events e LEFT JOIN categories c ON c.id = e.category_id
    WHERE e.user_id = @uid ${wsSql}
    ORDER BY e.start_date, e.start_time
  `).all(params);

  // expand occurrences within the visible range
  let from, to;
  if (view === 'day') { from = refDate; to = refDate; }
  else if (view === 'week') { from = H.weekStart(refDate); to = H.addDays(from, 6); }
  else {
    from = `${refDate.slice(0, 7)}-01`;
    to = `${refDate.slice(0, 7)}-${String(H.monthDays(refDate)).padStart(2, '0')}`;
  }
  const events = [];
  for (const e of rows) {
    if (e.start_date > to) continue;
    for (const occ of H.occurrences(e.start_date, e.recurrence, from, to)) {
      events.push({ ...e, occ_date: occ });
    }
  }
  events.sort((a, b) => (a.occ_date + a.start_time).localeCompare(b.occ_date + b.start_time));

  // calendar grid for month view
  let grid = null;
  if (view === 'month') {
    const start = H.weekStart(from);
    grid = [];
    for (let w = 0; w < 6; w++) {
      const week = [];
      for (let d = 0; d < 7; d++) {
        const ymd = H.addDays(start, w * 7 + d);
        week.push({ date: ymd, inMonth: ymd.slice(0, 7) === refDate.slice(0, 7), isToday: ymd === date, events: events.filter(e => e.occ_date === ymd) });
      }
      grid.push(week);
      if (H.addDays(start, w * 7 + 6) >= to && w >= 4) break;
    }
  }

  // week header days
  const weekDays = view === 'week'
    ? Array.from({ length: 7 }, (_, i) => H.addDays(from, i))
    : null;

  // upcoming events list (next 30 days)
  const upcoming = [];
  for (const e of rows) {
    for (const occ of H.occurrences(e.start_date, e.recurrence, date, H.addDays(date, 30))) {
      upcoming.push({ ...e, occ_date: occ });
    }
  }
  upcoming.sort((a, b) => (a.occ_date + a.start_time).localeCompare(b.occ_date + b.start_time));

  res.render('schedule/index', {
    view, ws, refDate, events, grid, weekDays, upcoming: upcoming.slice(0, 10),
    categories: loadCategories(uid),
  });
});

/* ---------------- CRUD ---------------- */
router.get('/new', (req, res) => {
  const { date, time } = req.now();
  res.render('schedule/form', {
    event: null, categories: loadCategories(req.user.id),
    values: { workspace: H.wsFilter(req) === 'all' ? 'personal' : H.wsFilter(req), start_date: date, start_time: time },
  });
});

router.post('/', (req, res) => {
  const uid = req.user.id;
  const data = eventFromForm(req);
  if (data.error) return res.status(400).render('schedule/form', { event: null, categories: loadCategories(uid), values: req.body, error: data.error });
  const now = req.now().stamp;
  const info = db.prepare(`
    INSERT INTO events (user_id, title, description, workspace, category_id, start_date, start_time, end_date, end_time, recurrence, reminder_minutes, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(uid, data.title, data.description, data.workspace, data.category_id, data.start_date, data.start_time, data.end_date, data.end_time, data.recurrence, data.reminder_minutes, now, now);
  syncEventReminder(uid, info.lastInsertRowid, data.start_date, data.start_time, data.reminder_minutes, data.title);
  H.flash(req, 'success', req.t('save_ok'));
  res.redirect('/schedule');
});

router.get('/:id/edit', (req, res) => {
  const event = db.prepare('SELECT * FROM events WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!event) return res.status(404).render('error', { message: req.t('not_found') });
  res.render('schedule/form', { event, categories: loadCategories(req.user.id), values: event });
});

router.post('/:id', (req, res) => {
  const uid = req.user.id;
  const event = db.prepare('SELECT * FROM events WHERE id = ? AND user_id = ?').get(req.params.id, uid);
  if (!event) return res.status(404).render('error', { message: req.t('not_found') });
  const data = eventFromForm(req);
  if (data.error) return res.status(400).render('schedule/form', { event, categories: loadCategories(uid), values: req.body, error: data.error });
  db.prepare(`
    UPDATE events SET title=?, description=?, workspace=?, category_id=?, start_date=?, start_time=?, end_date=?, end_time=?, recurrence=?, reminder_minutes=?, updated_at=?
    WHERE id = ? AND user_id = ?
  `).run(data.title, data.description, data.workspace, data.category_id, data.start_date, data.start_time, data.end_date, data.end_time, data.recurrence, data.reminder_minutes, req.now().stamp, event.id, uid);
  syncEventReminder(uid, event.id, data.start_date, data.start_time, data.reminder_minutes, data.title);
  H.flash(req, 'success', req.t('save_ok'));
  res.redirect('/schedule');
});

router.post('/:id/delete', (req, res) => {
  db.prepare('DELETE FROM events WHERE id = ? AND user_id = ?').run(req.params.id, req.user.id);
  H.flash(req, 'success', req.t('deleted'));
  res.redirect('/schedule');
});

module.exports = router;
