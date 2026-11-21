/* DailyFlow client app — vanilla JS, no dependencies */
(function () {
  'use strict';
  window.DF = {};

  /* ---------- theme ---------- */
  DF.toggleTheme = function () {
    var cur = document.documentElement.getAttribute('data-theme') || 'light';
    var next = cur === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    try { localStorage.setItem('df-theme', next); } catch (e) {}
  };

  /* ---------- mobile "more" sheet ---------- */
  DF.toggleMore = function () {
    var sheet = document.getElementById('more-sheet');
    if (!sheet) return;
    sheet.hidden = !sheet.hidden;
  };

  /* ---------- confirm before destructive actions ---------- */
  document.addEventListener('submit', function (e) {
    var form = e.target;
    if (form.matches('[data-confirm]')) {
      if (!window.confirm(form.getAttribute('data-confirm'))) {
        e.preventDefault();
      }
    }
  });

  /* auto-hide flash messages */
  document.querySelectorAll('.flash').forEach(function (el) {
    setTimeout(function () { el.style.transition = 'opacity .4s'; el.style.opacity = '0'; setTimeout(function () { el.remove(); }, 450); }, 4000);
  });

  /* ---------- notifications permission ---------- */
  DF.requestNotificationPermission = function (enabled) {
    if (!enabled) return;
    if (!('Notification' in window)) { alert('This browser does not support notifications.'); return; }
    if (Notification.permission === 'granted') return;
    Notification.requestPermission().catch(function () {});
  };

  /* ---------- reminder polling (in-app + browser notification) ----------
     The server exposes GET /reminders/api/due which marks each reminder as
     delivered exactly once (fired_at). This only works while the app is open.
     NOTE: no push notifications when the app is closed — that requires Web
     Push + VAPID, deliberately not claimed in this version. */
  function showReminder(r) {
    var title = r.task_title ? 'Task: ' + r.task_title : (r.event_title ? 'Event: ' + r.event_title : 'Reminder');
    var host = document.getElementById('toast-host');
    if (host) {
      var el = document.createElement('div');
      el.className = 'toast';
      el.innerHTML = '<strong>⏰ ' + title + '</strong>' + (r.message || '') + ' · ' + r.remind_at.replace('T', ' ');
      host.appendChild(el);
      setTimeout(function () { el.remove(); }, 10000);
    }
    if ('Notification' in window && Notification.permission === 'granted') {
      try { new Notification('DailyFlow — ' + title, { body: r.message || r.remind_at.replace('T', ' '), tag: 'df-reminder-' + r.id }); } catch (e) {}
    }
  }

  function pollReminders() {
    var isAuthed = document.getElementById('toast-host') !== null;
    if (!isAuthed) return;
    fetch('/reminders/api/due', { headers: { 'X-CSRF-Token': window.__DF_CSRF || '' }, credentials: 'same-origin' })
      .then(function (res) { return res.ok ? res.json() : null; })
      .then(function (data) {
        if (data && data.due) data.due.forEach(showReminder);
      })
      .catch(function () { /* offline or logged out — silent */ });
  }
  if (document.getElementById('toast-host')) {
    pollReminders();
    setInterval(pollReminders, 45000);
  }
})();
