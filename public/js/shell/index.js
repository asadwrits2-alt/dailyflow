/* DailyFlow offline PWA shell — entry point, navigation and all module views.
   IndexedDB-first: every record is read/written locally on THIS device only.
   No cross-device sync. Works fully offline after first load. */
'use strict';

const SPA = (function () {
  const idb = DFDB;
  const i18n = window.SPA_I18N;
  const UI = window.UI;

  function E(s) { return document.getElementById(s); }
  function $(s) { return document.querySelector(s); }
  function qsa(s) { return document.querySelectorAll(s); }
  function ceT(tag, text, cls) { const e = document.createElement(tag); if (cls) e.className = cls; e.textContent = text; return e; }
  function esc(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
  function t(k) { return i18n.t(k); }
  function today() { return UI.todayYmd(); }

  const state = { currency: 'PKR', username: '', lang: 'en', booted: false };

  /* ================= net status ================= */
  function updateNetStatus() {
    const pill = E('spa-net');
    if (!pill) return;
    pill.dataset.net = navigator.onLine ? 'online' : 'offline';
    pill.className = 'net-pill' + (navigator.onLine ? '' : ' offline');
    E('spa-net-label').textContent = t(navigator.onLine ? 'online' : 'offline');
  }

  /* ================= currency helper ================= */
  function money(paisa) { return UI.fmtMoney(paisa || 0, state.currency); }

  /* ================= auth (per device, cookie session) ================= */
  async function fetchMe() {
    try {
      const res = await fetch('/api/me', { credentials: 'same-origin' });
      if (res.status === 401) return { authed: false, unauthorized: true };
      if (!res.ok) return { authed: false };
      let me;
      try { me = await res.json(); } catch (e) { return { authed: false, unauthorized: true }; } // HTML (login page) → not signed in
      return { authed: true, user: me.user || null };
    } catch (e) {
      return { authed: null }; // offline — cannot ask the server
    }
  }

  async function ensureSignedIn() {
    const stored = await idb.metaGet('signedin', false);
    state.username = (await idb.metaGet('username', '')) || '';
    const me = await fetchMe();
    if (me.authed) {
      await idb.metaSet('signedin', true);
      if (me.user && me.user.name) { state.username = me.user.name; await idb.metaSet('username', me.user.name); }
      return true;
    }
    if (me.unauthorized) {
      await idb.metaSet('signedin', false);
      location.replace('/login?next=/app');
      return false;
    }
    if (stored) return true; // offline, known device — continue with local data
    // offline AND never signed in on this device → prompt
    renderLoginRequired();
    return false;
  }

  function renderLoginRequired() {
    hideChrome();
    E('spa-main').innerHTML = `
      <div class="spa-login">
        <div class="auth-logo"><img src="/icons/icon-192.png" alt="DailyFlow"></div>
        <h1 class="auth-title">${t('login_required')}</h1>
        <p class="auth-sub">${t('login_required_hint')}</p>
        <a class="btn btn-primary btn-block" href="/login?next=/app">${t('sign_in')}</a>
      </div>`;
  }

  function hideChrome() {
    ['spa-sidebar', 'spa-bottomnav'].forEach(id => { const el = E(id); if (el) el.hidden = true; });
  }
  function showChrome() {
    ['spa-sidebar', 'spa-bottomnav'].forEach(id => { const el = E(id); if (el) el.hidden = false; });
  }

  /* ================= logout ================= */
  async function logout() {
    try {
      const r = await fetch('/api/csrf', { credentials: 'same-origin' });
      if (!r.ok) throw new Error('csrf');
      const { csrf } = await r.json();
      await fetch('/logout', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'X-CSRF-Token': csrf },
      });
      await idb.metaSet('signedin', false);
      location.href = '/login';
    } catch (e) {
      UI.toast(t('logout_offline'), 'warn');
    }
  }

  /* ================= navigation ================= */
  const NAV = [
    { key: 'dashboard', label: 'dashboard', icon: 'M3 12l9-9 9 9M5 10v10a1 1 0 001 1h4v-6h4v6h4a1 1 0 001-1V10' },
    { key: 'tasks', label: 'tasks', icon: 'M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002-2h2a2 2 0 002 2m-6 9l2 2 4-4' },
    { key: 'schedule', label: 'schedule', icon: 'M8 7V3m8 4V3M3 9h18M5 5h14a2 2 0 012 2v12a2 2 0 01-2 2H5a2 2 0 01-2-2V7a2 2 0 012-2z' },
    { key: 'notes', label: 'notes', icon: 'M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.4-9.4a2 2 0 112.8 2.8L11 15H8v-3l9.6-9.4z' },
    { key: 'expenses', label: 'expenses', icon: 'M12 8c-1.7 0-3 .9-3 2s1.3 2 3 2 3 .9 3 2-1.3 2-3 2m0-8c1.7 0 3 .9 3 2m-3-2V7m0 10v-1m-9-4a9 9 0 1018 0 9 9 0 00-18 0z' },
    { key: 'projects', label: 'projects', icon: 'M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2V7z' },
    { key: 'reports', label: 'reports', icon: 'M9 17v-6m4 6V7m4 10v-3M5 21h14a2 2 0 002-2V5a2 2 0 00-2-2H5a2 2 0 00-2 2v14a2 2 0 002 2z' },
    { key: 'settings', label: 'settings', icon: 'M12 15a3 3 0 100-6 3 3 0 000 6zm7.4-3a7.4 7.4 0 00-.1-1.2l2-1.6-2-3.4-2.4 1a7.4 7.4 0 00-2-1.2L14.4 3h-4l-.4 2.6a7.4 7.4 0 00-2 1.2l-2.4-1-2 3.4 2 1.6a7.4 7.4 0 000 2.4l-2 1.6 2 3.4 2.4-1a7.4 7.4 0 002 1.2l.4 2.6h4l.4-2.6a7.4 7.4 0 002-1.2l2.4 1 2-3.4-2-1.6c.06-.4.1-.8.1-1.2z' },
  ];
  const BOTTOM = ['dashboard', 'tasks', 'expenses', 'notes'];

  function iconSvg(d) { return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg>`; }

  function buildNav() {
    const nav = E('spa-nav');
    nav.innerHTML = NAV.map(n => `
      <a href="#/${n.key}" data-nav="${n.key}" class="nav-item">${iconSvg(n.icon)}<span>${t(n.label)}</span></a>`).join('');
    const bottom = E('spa-bottomnav');
    bottom.innerHTML = BOTTOM.map(k => {
      const n = NAV.find(x => x.key === k);
      return `<a href="#/${k}" data-nav="${k}" class="bottom-item">${iconSvg(n.icon)}<span>${t(n.label)}</span></a>`;
    }).join('') + `
      <button class="bottom-item" id="spa-more-btn" type="button">${iconSvg('M4 6h16M4 12h16M4 18h16')}<span>${t('more')}</span></button>`;
    E('spa-more-btn').addEventListener('click', () => toggleSheet(true));

    const sheet = E('spa-sheet-items');
    sheet.innerHTML = NAV.filter(n => !BOTTOM.includes(n.key)).map(n => `
      <a href="#/${n.key}" data-nav="${n.key}" class="sheet-item" onclick="SPA.toggleSheet(false)">${iconSvg(n.icon)}<span>${t(n.label)}</span></a>`).join('') + `
      <button class="sheet-item sheet-danger" id="spa-sheet-logout" type="button">${iconSvg('M15 12H3m6-6l-6 6 6 6m6-12h4a2 2 0 012 2v8a2 2 0 01-2 2h-4')}<span>${t('logout')}</span></button>`;
    E('spa-sheet-logout').addEventListener('click', () => { toggleSheet(false); logout(); });
  }

  function setActive(key) {
    qsa('[data-nav]').forEach(el => el.classList.toggle('active', el.dataset.nav === key));
    E('spa-title').textContent = t(key);
    E('spa-username').textContent = state.username || 'DailyFlow';
  }

  function toggleSheet(show) {
    const sheet = E('spa-sheet');
    sheet.hidden = show === undefined ? !sheet.hidden : !show;
  }

  /* ================= module plumbing ================= */
  const MODS = {};
  function skeleton(mod) {
    return `
      <div class="spa-page-head">
        <h2 class="page-title">${t(mod.label)}</h2>
        <button class="btn btn-primary" type="button" onclick="SPA.toggleForm('${mod.key}')">＋ ${t(mod.addLabel)}</button>
      </div>
      <div class="spa-form-panel" id="${mod.key}-form" hidden></div>
      <div id="${mod.key}-list"></div>`;
  }
  function toggleForm(key) {
    const panel = E(key + '-form');
    if (!panel) return;
    const showing = panel.hidden;
    panel.hidden = !showing;
    if (showing) MODS[key].renderForm().catch(err => UI.toast(err.message, 'error'));
    else if (MODS[key].renderList) MODS[key].renderList().catch(err => UI.toast(err.message, 'error'));
  }
  function openFormFor(key, record) {
    const panel = E(key + '-form');
    if (!panel) return;
    panel.hidden = false;
    MODS[key].renderForm(true, record).catch(err => UI.toast(err.message, 'error'));
    panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  /* ================= TASKS ================= */
  MODS.tasks = {
    key: 'tasks', label: 'tasks', addLabel: 'add_task',
    renderForm: async function (editing = false, record = null) {
      const rows = [
        { field: 'title', label: t('title'), type: 'text', required: true, value: editing ? record.title : '' },
        { field: 'workspace', label: t('workspace'), type: 'select', options: [{ label: t('personal'), value: 'personal' }, { label: t('jamia'), value: 'jamia' }], value: editing ? record.workspace : 'personal' },
        { field: 'priority', label: t('priority'), type: 'select', options: [{ label: t('low'), value: 'low' }, { label: t('medium'), value: 'medium' }, { label: t('high'), value: 'high' }, { label: t('urgent'), value: 'urgent' }], value: editing ? record.priority : 'medium' },
        { field: 'due_date', label: t('due_date'), type: 'date', value: editing ? (record.due_date || '') : today() },
        { field: 'due_time', label: t('due_time'), type: 'time', value: editing ? (record.due_time || '') : '' },
        { field: 'recurrence', label: t('recurrence'), type: 'select', options: [{ label: t('none'), value: 'none' }, { label: t('daily'), value: 'daily' }, { label: t('weekly'), value: 'weekly' }, { label: t('monthly'), value: 'monthly' }, { label: t('yearly'), value: 'yearly' }], value: editing ? (record.recurrence || 'none') : 'none' },
        { field: 'status', label: t('status'), type: 'select', options: [{ label: t('pending'), value: 'pending' }, { label: t('in_progress'), value: 'in_progress' }, { label: t('completed'), value: 'completed' }], value: editing ? record.status : 'pending' },
      ];
      E('tasks-form').innerHTML = `
        <form class="spa-form" id="spa-fm">
          ${rows.map(r => r.type === 'select'
            ? `<div class="field-row"><label class="field-label">${r.label}</label><select class="spa-input" data-field="${r.field}">${r.options.map(o => `<option value="${o.value}" ${o.value === r.value ? 'selected' : ''}>${o.label}</option>`).join('')}</select></div>`
            : `<div class="field-row"><label class="field-label">${r.label}</label><input class="spa-input" data-field="${r.field}" type="${r.type}" ${r.required ? 'required' : ''} value="${esc(r.value)}"></div>`).join('')}
          <div class="action-row">
            <button class="btn btn-primary" type="submit">${editing ? t('save') : t('add_task')}</button>
            <button class="btn btn-ghost" type="button" onclick="SPA.toggleForm('tasks')">${t('cancel')}</button>
            ${editing ? `<button class="btn btn-danger-outline" type="button" onclick="SPA.deleteRecord('tasks','${record.uid}')">${t('delete')}</button>` : ''}
          </div>
        </form>`;
      E('spa-fm').onsubmit = async (e) => {
        e.preventDefault();
        const data = {};
        qsa('#spa-fm [data-field]').forEach(inp => { data[inp.dataset.field] = inp.value; });
        if (editing && record) await idb.saveRecord('tasks', { ...record, ...data, completed_at: data.status === 'completed' ? (record.completed_at || new Date().toISOString()) : null });
        else await idb.saveRecord('tasks', { uid: idb.uid(), ...data, completed_at: null });
        UI.toast(t('saved'));
        E('tasks-form').hidden = true;
        await MODS.tasks.renderList();
      };
    },
    renderList: async function () {
      const all = (await idb.all('tasks')).filter(r => !r.deleted);
      all.sort((a, b) => String(a.due_date || '').localeCompare(String(b.due_date || '')) || String(a.due_time || '').localeCompare(String(b.due_time || '')));
      const td = today();
      E('tasks-list').innerHTML = `
        <ul class="item-list">
          ${all.map(r => {
            const done = r.status === 'completed';
            const late = !done && r.due_date && r.due_date < td;
            return `<li class="item-row ${done ? 'row-done' : ''}">
              <button class="check-btn ${done ? 'checked' : ''}" type="button" data-toggle="${r.uid}" aria-label="${t('completed')}">${done ? '✓' : ''}</button>
              <div class="item-main">
                <span class="item-title">${esc(r.title)}</span>
                <span class="item-meta">${r.due_date ? UI.fmtDateShort(r.due_date, state.lang) : ''}${r.due_time ? ' · ' + r.due_time : ''} · ${t(r.workspace)}${late ? ' · <b class="fin-red">' + t('overdue') + '</b>' : ''}</span>
              </div>
              <div class="item-actions">
                <a href="#" class="icon-btn" data-edit="${r.uid}" title="${t('edit')}">✎</a>
              </div>
            </li>`;
          }).join('')}
        </ul>${all.length === 0 ? `<p class="empty">${t('no_tasks')}</p>` : ''}`;
      qsa('#tasks-list [data-toggle]').forEach(b => b.addEventListener('click', async () => {
        const rec = all.find(r => r.uid === b.dataset.toggle);
        const nowDone = rec.status === 'completed';
        await idb.saveRecord('tasks', { ...rec, status: nowDone ? 'pending' : 'completed', completed_at: nowDone ? null : new Date().toISOString() });
        await MODS.tasks.renderList();
      }));
      qsa('#tasks-list [data-edit]').forEach(b => b.addEventListener('click', async (e) => {
        e.preventDefault();
        openFormFor('tasks', all.find(r => r.uid === b.dataset.edit));
      }));
    },
  };

  /* ================= SCHEDULE (events) ================= */
  MODS.schedule = {
    key: 'schedule', label: 'schedule', addLabel: 'add_event',
    renderForm: async function (editing = false, record = null) {
      E('schedule-form').innerHTML = `
        <form class="spa-form" id="spa-fm">
          <div class="field-row"><label class="field-label">${t('title')}</label><input class="spa-input" data-field="title" type="text" required value="${esc(editing ? record.title : '')}"></div>
          <div class="field-row"><label class="field-label">${t('description')}</label><textarea class="spa-input" data-field="description" rows="2">${esc(editing ? record.description : '')}</textarea></div>
          <div class="field-row"><label class="field-label">${t('workspace')}</label><select class="spa-input" data-field="workspace"><option value="personal" ${(editing ? record.workspace : 'personal') === 'personal' ? 'selected' : ''}>${t('personal')}</option><option value="jamia" ${(editing ? record.workspace : '') === 'jamia' ? 'selected' : ''}>${t('jamia')}</option></select></div>
          <div class="field-row"><label class="field-label">${t('start_date')}</label><input class="spa-input" data-field="start_date" type="date" required value="${editing ? record.start_date : today()}"></div>
          <div class="field-row"><label class="field-label">${t('due_time')}</label><input class="spa-input" data-field="start_time" type="time" value="${editing ? (record.start_time || '') : ''}"></div>
          <div class="field-row"><label class="field-label">${t('to')}</label><input class="spa-input" data-field="end_time" type="time" value="${editing ? (record.end_time || '') : ''}"></div>
          <div class="field-row"><label class="field-label">${t('recurrence')}</label><select class="spa-input" data-field="recurrence"><option value="none" ${(editing ? record.recurrence : 'none') === 'none' ? 'selected' : ''}>${t('none')}</option><option value="daily">${t('daily')}</option><option value="weekly">${t('weekly')}</option><option value="monthly">${t('monthly')}</option><option value="yearly">${t('yearly')}</option></select></div>
          <div class="action-row">
            <button class="btn btn-primary" type="submit">${editing ? t('save') : t('add_event')}</button>
            <button class="btn btn-ghost" type="button" onclick="SPA.toggleForm('schedule')">${t('cancel')}</button>
            ${editing ? `<button class="btn btn-danger-outline" type="button" onclick="SPA.deleteRecord('schedule','${record.uid}')">${t('delete')}</button>` : ''}
          </div>
        </form>`;
      E('spa-fm').onsubmit = async (e) => {
        e.preventDefault();
        const data = {};
        qsa('#spa-fm [data-field]').forEach(inp => { data[inp.dataset.field] = inp.value; });
        if (editing && record) await idb.saveRecord('events', { ...record, ...data });
        else await idb.saveRecord('events', { uid: idb.uid(), ...data });
        UI.toast(t('saved'));
        E('schedule-form').hidden = true;
        await MODS.schedule.renderList();
      };
    },
    renderList: async function () {
      const all = (await idb.all('events')).filter(r => !r.deleted);
      all.sort((a, b) => String(a.start_date || '').localeCompare(String(b.start_date || '')) || String(a.start_time || '').localeCompare(String(b.start_time || '')));
      const td = today();
      const upcoming = all.filter(r => r.start_date >= td);
      const past = all.filter(r => r.start_date < td).reverse();
      const row = (r, cls) => `<li class="item-row ${cls || ''}">
        <span class="event-dot"></span>
        <div class="item-main">
          <span class="item-title">${esc(r.title)}</span>
          <span class="item-meta">${UI.fmtDateShort(r.start_date, state.lang)}${r.start_time ? ' · ' + r.start_time : ''}${r.end_time ? '–' + r.end_time : ''} · ${t(r.workspace)}</span>
        </div>
        <div class="item-actions"><a href="#" class="icon-btn" data-edit="${r.uid}" title="${t('edit')}">✎</a></div>
      </li>`;
      E('schedule-list').innerHTML = `
        <h3 class="list-sub">${t('upcoming')}</h3>
        <ul class="item-list">${upcoming.map(r => row(r)).join('')}</ul>
        ${upcoming.length === 0 ? `<p class="empty">${t('no_events')}</p>` : ''}
        ${past.length ? `<h3 class="list-sub">${t('summary_month')}</h3><ul class="item-list item-past">${past.map(r => row(r, 'row-past')).join('')}</ul>` : ''}`;
      qsa('#schedule-list [data-edit]').forEach(b => b.addEventListener('click', async (e) => {
        e.preventDefault();
        openFormFor('schedule', all.find(r => r.uid === b.dataset.edit));
      }));
    },
  };

  /* ================= NOTES ================= */
  MODS.notes = {
    key: 'notes', label: 'notes', addLabel: 'add_note',
    renderForm: async function (editing = false, record = null) {
      E('notes-form').innerHTML = `
        <form class="spa-form" id="spa-fm">
          <div class="field-row"><label class="field-label">${t('title')}</label><input class="spa-input" data-field="title" type="text" required value="${esc(editing ? record.title : '')}"></div>
          <div class="field-row"><label class="field-label">${t('content')}</label><textarea class="spa-input" data-field="content" rows="5">${esc(editing ? record.content : '')}</textarea></div>
          <div class="field-row"><label class="field-label">${t('workspace')}</label><select class="spa-input" data-field="workspace"><option value="personal" ${(editing ? record.workspace : 'personal') === 'personal' ? 'selected' : ''}>${t('personal')}</option><option value="jamia" ${(editing ? record.workspace : '') === 'jamia' ? 'selected' : ''}>${t('jamia')}</option></select></div>
          <div class="field-row"><label class="field-label">${t('tags')}</label><input class="spa-input" data-field="tags" type="text" placeholder="${t('tags_hint')}" value="${esc(editing ? (record.tags || '') : '')}"></div>
          <div class="action-row">
            <button class="btn btn-primary" type="submit">${editing ? t('save') : t('add_note')}</button>
            <button class="btn btn-ghost" type="button" onclick="SPA.toggleForm('notes')">${t('cancel')}</button>
            ${editing ? `<button class="btn btn-danger-outline" type="button" onclick="SPA.deleteRecord('notes','${record.uid}')">${t('delete')}</button>` : ''}
          </div>
        </form>`;
      E('spa-fm').onsubmit = async (e) => {
        e.preventDefault();
        const data = {};
        qsa('#spa-fm [data-field]').forEach(inp => { data[inp.dataset.field] = inp.value; });
        if (editing && record) await idb.saveRecord('notes', { ...record, ...data });
        else await idb.saveRecord('notes', { uid: idb.uid(), ...data, pinned: 0 });
        UI.toast(t('saved'));
        E('notes-form').hidden = true;
        await MODS.notes.renderList();
      };
    },
    renderList: async function () {
      const all = (await idb.all('notes')).filter(r => !r.deleted);
      all.sort((a, b) => (b.pinned - a.pinned) || String(b.updated_at || '').localeCompare(String(a.updated_at || '')));
      E('notes-list').innerHTML = `
        <ul class="item-list">
          ${all.map(r => `<li class="item-row ${r.pinned ? 'row-pinned' : ''}">
            <span class="event-dot"></span>
            <div class="item-main">
              <span class="item-title">${esc(r.title)}${r.pinned ? ' 📌' : ''}</span>
              <span class="item-meta">${esc((r.content || '').slice(0, 60))}${(r.content || '').length > 60 ? '…' : ''}</span>
              <span class="item-meta">${UI.fmtDateShort(String(r.updated_at || '').slice(0, 10), state.lang)}${r.tags ? ' · ' + esc(r.tags) : ''}</span>
            </div>
            <div class="item-actions">
              <a href="#" class="icon-btn" data-pin="${r.uid}" title="${t('pin')}">📌</a>
              <a href="#" class="icon-btn" data-edit="${r.uid}" title="${t('edit')}">✎</a>
            </div>
          </li>`).join('')}
        </ul>${all.length === 0 ? `<p class="empty">${t('no_notes')}</p>` : ''}`;
      qsa('#notes-list [data-pin]').forEach(b => b.addEventListener('click', async (e) => {
        e.preventDefault();
        const rec = all.find(r => r.uid === b.dataset.pin);
        await idb.saveRecord('notes', { ...rec, pinned: rec.pinned ? 0 : 1 });
        await MODS.notes.renderList();
      }));
      qsa('#notes-list [data-edit]').forEach(b => b.addEventListener('click', async (e) => {
        e.preventDefault();
        openFormFor('notes', all.find(r => r.uid === b.dataset.edit));
      }));
    },
  };

  /* ================= EXPENSES ================= */
  MODS.expenses = {
    key: 'expenses', label: 'expenses', addLabel: 'add_expense',
    renderForm: async function (editing = false, record = null) {
      const cats = (await idb.all('categories')).filter(c => c.module === 'expense' && !c.deleted);
      const methods = [['cash', 'cash'], ['card', 'card'], ['bank', 'bank'], ['easypaisa', 'easypaisa'], ['jazzcash', 'jazzcash'], ['other', 'other']];
      const sel = (field, label, options, value) => `
        <div class="field-row"><label class="field-label">${label}</label><select class="spa-input" data-field="${field}">${options.map(o => `<option value="${esc(o[0])}" ${o[0] === value ? 'selected' : ''}>${esc(o[1])}</option>`).join('')}</select></div>`;
      E('expenses-form').innerHTML = `
        <form class="spa-form" id="spa-fm">
          <div class="field-row"><label class="field-label">${t('title')}</label><input class="spa-input" data-field="title" type="text" required value="${esc(editing ? record.title : '')}"></div>
          ${sel('type', t('type'), [['expense', t('expense')], ['income', t('income')]], editing ? record.type : 'expense')}
          <div class="field-row"><label class="field-label">${t('amount')}</label><input class="spa-input" data-field="amount" type="number" min="0.01" step="0.01" required value="${editing ? (record.amount / 100).toFixed(2) : ''}"></div>
          <div class="field-row"><label class="field-label">${t('date')}</label><input class="spa-input" data-field="date" type="date" required value="${editing ? record.date : today()}"></div>
          ${sel('workspace', t('workspace'), [['personal', t('personal')], ['jamia', t('jamia')]], editing ? record.workspace : 'personal')}
          ${sel('payment_method', t('payment_method'), methods, editing ? record.payment_method : 'cash')}
          ${sel('category', t('category'), [['', t('none')], ...cats.map(c => [c.name, c.name])], editing ? (record.category || '') : '')}
          <div class="field-row"><label class="field-label">${t('description')}</label><textarea class="spa-input" data-field="description" rows="2">${esc(editing ? record.description : '')}</textarea></div>
          <div class="action-row">
            <button class="btn btn-primary" type="submit">${editing ? t('save') : t('add_expense')}</button>
            <button class="btn btn-ghost" type="button" onclick="SPA.toggleForm('expenses')">${t('cancel')}</button>
            ${editing ? `<button class="btn btn-danger-outline" type="button" onclick="SPA.deleteRecord('expenses','${record.uid}')">${t('delete')}</button>` : ''}
          </div>
        </form>`;
      E('spa-fm').onsubmit = async (e) => {
        e.preventDefault();
        const data = {};
        qsa('#spa-fm [data-field]').forEach(inp => { data[inp.dataset.field] = inp.value; });
        const amount = UI.toPaisa(data.amount);
        if (!amount) { UI.toast(t('amount'), 'error'); return; }
        const rec = {
          uid: editing && record ? record.uid : idb.uid(),
          title: data.title, type: data.type, amount,
          date: data.date, workspace: data.workspace,
          payment_method: data.payment_method,
          category: data.category || '', description: data.description || '',
        };
        await idb.saveRecord('expenses', rec);
        UI.toast(t('saved'));
        E('expenses-form').hidden = true;
        await MODS.expenses.renderList();
      };
    },
    renderList: async function () {
      const all = (await idb.all('expenses')).filter(r => !r.deleted);
      all.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
      E('expenses-list').innerHTML = `
        <ul class="item-list">
          ${all.map(r => {
            const dot = r.type === 'income' ? '↓' : '↑';
            return `<li class="item-row">
              <span class="tx-dot ${r.type === 'income' ? 'tx-in' : 'tx-out'}">${dot}</span>
              <div class="item-main">
                <span class="item-title">${esc(r.title)}</span>
                <span class="item-meta">${UI.fmtDateShort(r.date, state.lang)} · ${t(r.payment_method)}${r.category ? ' · ' + esc(r.category) : ''}</span>
              </div>
              <strong class="${r.type === 'income' ? 'fin-green' : 'fin-red'}">${money(r.amount)}</strong>
              <div class="item-actions"><a href="#" class="icon-btn" data-edit="${r.uid}" title="${t('edit')}">✎</a></div>
            </li>`;
          }).join('')}
        </ul>${all.length === 0 ? `<p class="empty">${t('no_expenses')}</p>` : ''}`;
      qsa('#expenses-list [data-edit]').forEach(b => b.addEventListener('click', async (e) => {
        e.preventDefault();
        openFormFor('expenses', all.find(r => r.uid === b.dataset.edit));
      }));
    },
  };

  /* ================= PROJECTS ================= */
  MODS.projects = {
    key: 'projects', label: 'projects', addLabel: 'add_project',
    renderForm: async function (editing = false, record = null) {
      const statuses = [['planning', t('planning')], ['active', t('active')], ['on_hold', t('on_hold')], ['completed', t('completed_status')], ['cancelled', t('cancelled')]];
      E('projects-form').innerHTML = `
        <form class="spa-form" id="spa-fm">
          <div class="field-row"><label class="field-label">${t('project_name')}</label><input class="spa-input" data-field="name" type="text" required value="${esc(editing ? record.name : '')}"></div>
          <div class="field-row"><label class="field-label">${t('description')}</label><textarea class="spa-input" data-field="description" rows="2">${esc(editing ? record.description : '')}</textarea></div>
          <div class="field-row"><label class="field-label">${t('workspace')}</label><select class="spa-input" data-field="workspace"><option value="personal" ${(editing ? record.workspace : 'personal') === 'personal' ? 'selected' : ''}>${t('personal')}</option><option value="jamia" ${(editing ? record.workspace : '') === 'jamia' ? 'selected' : ''}>${t('jamia')}</option></select></div>
          <div class="field-row"><label class="field-label">${t('status')}</label><select class="spa-input" data-field="status">${statuses.map(s => `<option value="${s[0]}" ${(editing ? record.status : 'planning') === s[0] ? 'selected' : ''}>${s[1]}</option>`).join('')}</select></div>
          <div class="field-row"><label class="field-label">${t('progress')}</label><input class="spa-input" data-field="progress" type="number" min="0" max="100" value="${editing ? (record.progress || 0) : 0}"></div>
          <div class="field-row"><label class="field-label">${t('start_date')}</label><input class="spa-input" data-field="start_date" type="date" value="${editing ? (record.start_date || '') : ''}"></div>
          <div class="field-row"><label class="field-label">${t('target_date')}</label><input class="spa-input" data-field="target_date" type="date" value="${editing ? (record.target_date || '') : ''}"></div>
          <div class="action-row">
            <button class="btn btn-primary" type="submit">${editing ? t('save') : t('add_project')}</button>
            <button class="btn btn-ghost" type="button" onclick="SPA.toggleForm('projects')">${t('cancel')}</button>
            ${editing ? `<button class="btn btn-danger-outline" type="button" onclick="SPA.deleteRecord('projects','${record.uid}')">${t('delete')}</button>` : ''}
          </div>
        </form>`;
      E('spa-fm').onsubmit = async (e) => {
        e.preventDefault();
        const data = {};
        qsa('#spa-fm [data-field]').forEach(inp => { data[inp.dataset.field] = inp.value; });
        data.progress = Math.max(0, Math.min(100, parseInt(data.progress, 10) || 0));
        if (editing && record) await idb.saveRecord('projects', { ...record, ...data });
        else await idb.saveRecord('projects', { uid: idb.uid(), ...data });
        UI.toast(t('saved'));
        E('projects-form').hidden = true;
        await MODS.projects.renderList();
      };
    },
    renderList: async function () {
      const all = (await idb.all('projects')).filter(r => !r.deleted);
      all.sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')));
      E('projects-list').innerHTML = `
        <ul class="item-list">
          ${all.map(r => `<li class="item-row">
            <div class="item-main">
              <span class="item-title">${esc(r.name)}</span>
              <span class="item-meta">${t(r.status === 'completed' ? 'completed_status' : r.status)} · ${r.progress || 0}%${r.target_date ? ' · ' + UI.fmtDateShort(r.target_date, state.lang) : ''}</span>
              <div class="storage-bar"><div class="storage-fill" style="width:${r.progress || 0}%"></div></div>
            </div>
            <div class="item-actions"><a href="#" class="icon-btn" data-edit="${r.uid}" title="${t('edit')}">✎</a></div>
          </li>`).join('')}
        </ul>${all.length === 0 ? `<p class="empty">${t('no_projects')}</p>` : ''}`;
      qsa('#projects-list [data-edit]').forEach(b => b.addEventListener('click', async (e) => {
        e.preventDefault();
        openFormFor('projects', all.find(r => r.uid === b.dataset.edit));
      }));
    },
  };

  /* ================= DASHBOARD ================= */
  async function renderDashboard() {
    const td = today();
    const [tasks, events, expenses] = await Promise.all([idb.all('tasks'), idb.all('events'), idb.all('expenses')]);
    const live = a => a.filter(r => !r.deleted);
    const todays = live(tasks).filter(r => r.due_date === td).sort((a, b) => String(a.due_time || '').localeCompare(String(b.due_time || '')));
    const overdue = live(tasks).filter(r => r.status !== 'completed' && r.due_date && r.due_date < td);
    const upcoming = live(events).filter(r => r.start_date >= td && r.start_date <= UI.addDays(td, 7))
      .sort((a, b) => String(a.start_date).localeCompare(String(b.start_date)) || String(a.start_time || '').localeCompare(String(b.start_time || '')));
    const ym = td.slice(0, 7);
    const monthTx = live(expenses).filter(r => (r.date || '').startsWith(ym));
    const inc = monthTx.filter(r => r.type === 'income').reduce((s, r) => s + (r.amount || 0), 0);
    const exp = monthTx.filter(r => r.type !== 'income').reduce((s, r) => s + (r.amount || 0), 0);
    const h = parseInt(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Karachi', hour: '2-digit', hour12: false }).format(new Date()), 10);
    const greet = h < 12 ? 'good_morning' : h < 17 ? 'good_afternoon' : 'good_evening';

    E('spa-main').innerHTML = `
      <div class="spa-page-head">
        <h2 class="page-title">${t(greet)}${state.username ? ', ' + esc(state.username) : ''}</h2>
      </div>
      <div class="data-loss-warning">
        <strong>⚠️ ${t('data_loss_warning_title')}</strong>
        ${t('data_loss_warning')}
      </div>
      <div class="quick-actions">
        <button class="quick-action" onclick="SPA.goto('tasks')"><span class="qa-icon qa-task">＋</span>${t('add_task')}</button>
        <button class="quick-action" onclick="SPA.goto('expenses')"><span class="qa-icon qa-expense">＋</span>${t('add_expense')}</button>
        <button class="quick-action" onclick="SPA.goto('notes')"><span class="qa-icon qa-note">＋</span>${t('add_note')}</button>
      </div>
      <div class="stat-grid">
        <div class="stat-card"><span class="stat-num">${todays.filter(r => r.status === 'completed').length}/${todays.length}</span><span class="stat-label">${t('todays_tasks')}</span></div>
        <div class="stat-card"><span class="stat-num fin-red">${overdue.length}</span><span class="stat-label">${t('overdue')}</span></div>
        <div class="stat-card"><span class="stat-num fin-green">${money(inc - exp)}</span><span class="stat-label">${t('balance')} · ${t('summary_month')}</span></div>
      </div>
      <div class="dash-cols">
        <section class="dash-card">
          <h3 class="list-sub">${t('todays_tasks')}</h3>
          <ul class="item-list">
            ${todays.map(r => {
              const done = r.status === 'completed';
              return `<li class="item-row ${done ? 'row-done' : ''}">
                <button class="check-btn ${done ? 'checked' : ''}" type="button" data-toggle="${r.uid}">${done ? '✓' : ''}</button>
                <div class="item-main"><span class="item-title">${esc(r.title)}</span><span class="item-meta">${r.due_time || ''} · ${t(r.priority)}</span></div>
              </li>`;
            }).join('')}
          </ul>
          ${todays.length === 0 ? `<p class="empty">${t('no_tasks')}</p>` : ''}
        </section>
        <section class="dash-card">
          <h3 class="list-sub">${t('upcoming')}</h3>
          <ul class="item-list">
            ${upcoming.map(r => `<li class="item-row"><span class="event-dot"></span>
              <div class="item-main"><span class="item-title">${esc(r.title)}</span>
              <span class="item-meta">${UI.fmtDateShort(r.start_date, state.lang)}${r.start_time ? ' · ' + r.start_time : ''}</span></div></li>`).join('')}
          </ul>
          ${upcoming.length === 0 ? `<p class="empty">${t('no_events')}</p>` : ''}
        </section>
      </div>`;
    qsa('#spa-main [data-toggle]').forEach(b => b.addEventListener('click', async () => {
      const rec = todays.find(r => r.uid === b.dataset.toggle);
      const nowDone = rec.status === 'completed';
      await idb.saveRecord('tasks', { ...rec, status: nowDone ? 'pending' : 'completed', completed_at: nowDone ? null : new Date().toISOString() });
      await renderDashboard();
    }));
  }

  /* ================= REPORTS ================= */
  async function renderReports() {
    const td = today();
    const period = (await idb.metaGet('reportPeriod', 'month'));
    const from = period === 'week' ? UI.weekStart(td) : period === 'all' ? '0000-01-01' : td.slice(0, 7) + '-01';
    const to = td;
    const expenses = (await idb.all('expenses')).filter(r => !r.deleted && r.date >= from && r.date <= to);
    const tasks = (await idb.all('tasks')).filter(r => !r.deleted && r.completed_at && r.completed_at.slice(0, 10) >= from);
    const inc = expenses.filter(r => r.type === 'income').reduce((s, r) => s + (r.amount || 0), 0);
    const exp = expenses.filter(r => r.type !== 'income').reduce((s, r) => s + (r.amount || 0), 0);

    const byCat = {};
    for (const r of expenses.filter(x => x.type !== 'income')) {
      const k = r.category || t('none');
      byCat[k] = (byCat[k] || 0) + (r.amount || 0);
    }
    const catRows = Object.entries(byCat).sort((a, b) => b[1] - a[1]);
    const maxCat = catRows.length ? catRows[0][1] : 1;

    E('spa-main').innerHTML = `
      <div class="spa-page-head">
        <h2 class="page-title">${t('reports')}</h2>
        <div class="seg-tabs">
          ${[['week', 'summary_week'], ['month', 'summary_month'], ['all', 'all']].map(([k, l]) =>
            `<button class="seg-tab ${period === k ? 'active' : ''}" type="button" data-period="${k}">${t(l)}</button>`).join('')}
        </div>
      </div>
      <div class="stat-grid">
        <div class="stat-card"><span class="stat-num fin-green">${money(inc)}</span><span class="stat-label">${t('total_income')}</span></div>
        <div class="stat-card"><span class="stat-num fin-red">${money(exp)}</span><span class="stat-label">${t('total_expense')}</span></div>
        <div class="stat-card"><span class="stat-num">${money(inc - exp)}</span><span class="stat-label">${t('balance')}</span></div>
      </div>
      <section class="dash-card">
        <h3 class="list-sub">${t('by_category')}</h3>
        ${catRows.length === 0 ? `<p class="empty">${t('no_data')}</p>` : `
        <div class="kv-list">
          ${catRows.map(([name, amt]) => `<div class="cat-bar-row">
            <div class="cat-bar-head"><span>${esc(name)}</span><strong>${money(amt)}</strong></div>
            <div class="storage-bar"><div class="storage-fill" style="width:${Math.round((amt / maxCat) * 100)}%"></div></div>
          </div>`).join('')}
        </div>`}
      </section>
      <section class="dash-card">
        <h3 class="list-sub">${t('report_done')}</h3>
        <p class="empty">${t('completed')}: ${tasks.length}</p>
      </section>
      <div class="action-row">
        <button class="btn btn-ghost" type="button" id="spa-export-csv">⬇ ${t('export_csv')}</button>
      </div>`;
    qsa('#spa-main [data-period]').forEach(b => b.addEventListener('click', async () => {
      await idb.metaSet('reportPeriod', b.dataset.period);
      await renderReports();
    }));
    E('spa-export-csv').addEventListener('click', () => {
      const rows = [['date', 'type', 'title', 'category', 'amount', 'payment_method']];
      for (const r of expenses) rows.push([r.date, r.type, r.title, r.category || '', (r.amount / 100).toFixed(2), r.payment_method]);
      const csv = rows.map(r => r.map(UI.csvEscape).join(',')).join('\n');
      UI.download(`dailyflow-report-${from}_${to}.csv`, csv, 'text/csv');
    });
  }

  /* ================= SETTINGS ================= */
  async function renderSettings() {
    const est = await idb.storageEstimate();
    const persisted = (navigator.storage && navigator.storage.persisted) ? await navigator.storage.persisted().catch(() => false) : false;
    const usedMB = est && est.usage ? (est.usage / 1048576).toFixed(1) : '0';
    const quotaMB = est && est.quota ? Math.round(est.quota / 1048576) : '—';
    E('spa-main').innerHTML = `
      <div class="spa-page-head"><h2 class="page-title">${t('settings')}</h2></div>
      <section class="dash-card">
        <h3 class="list-sub">${t('preferences')}</h3>
        <div class="field-row"><label class="field-label">${t('language')}</label>
          <select class="spa-input" id="set-lang"><option value="en" ${state.lang === 'en' ? 'selected' : ''}>English</option><option value="ur" ${state.lang === 'ur' ? 'selected' : ''}>اردو</option></select></div>
        <div class="field-row"><label class="field-label">${t('theme')}</label>
          <select class="spa-input" id="set-theme"><option value="light" ${document.documentElement.dataset.theme !== 'dark' ? 'selected' : ''}>${t('light')}</option><option value="dark" ${document.documentElement.dataset.theme === 'dark' ? 'selected' : ''}>${t('dark')}</option></select></div>
      </section>
      <section class="dash-card">
        <h3 class="list-sub">${t('backup')}</h3>
        <p class="hint">${t('data_loss_warning')}</p>
        <div class="action-row">
          <button class="btn btn-primary" type="button" id="set-export">⬇ ${t('create_backup')}</button>
          <label class="btn btn-ghost" for="set-import">⬆ ${t('restore')}</label>
          <input type="file" id="set-import" accept="application/json" hidden>
        </div>
      </section>
      <section class="dash-card">
        <h3 class="list-sub">${t('storage')}</h3>
        <div class="kv-list">
          <div class="kv-row"><span>${t('est_usage')}</span><strong>${usedMB} MB</strong></div>
          <div class="kv-row"><span>${t('quota')}</span><strong>${quotaMB} MB</strong></div>
          <div class="kv-row"><span>${t('storage_persist')}</span><strong>${persisted ? '✓' : '—'} <button class="btn btn-ghost btn-sm" type="button" id="set-persist">${t('storage_persist')}</button></strong></div>
        </div>
        <p class="hint">${t('storage_persist_hint')}</p>
      </section>
      <section class="dash-card">
        <h3 class="list-sub">${t('local_only')}</h3>
        <p class="hint">${t('local_only_hint')}</p>
        <div class="action-row">
          <a class="btn btn-ghost" href="/dashboard">${t('open_web')}</a>
        </div>
      </section>
      <section class="dash-card">
        <h3 class="list-sub">${t('account')}</h3>
        <div class="kv-list">
          <div class="kv-row"><span>${t('name')}</span><strong>${esc(state.username || '—')}</strong></div>
        </div>
        <div class="action-row">
          <button class="btn btn-primary" type="button" id="set-logout">${t('logout')}</button>
          <button class="btn btn-danger-outline" type="button" id="set-erase">${t('erase_data')}</button>
        </div>
      </section>`;
    E('set-lang').addEventListener('change', async (e) => {
      state.lang = e.target.value;
      i18n.setLang(state.lang);
      localStorage.setItem('df-lang', state.lang);
      await idb.metaSet('lang', state.lang);
      buildNav(); route(true);
    });
    E('set-theme').addEventListener('change', (e) => {
      document.documentElement.dataset.theme = e.target.value;
      localStorage.setItem('df-theme', e.target.value);
    });
    E('set-export').addEventListener('click', async () => {
      const data = await idb.exportAll();
      UI.download(`dailyflow-backup-${today()}.json`, JSON.stringify(data, null, 2), 'application/json');
    });
    E('set-import').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      if (!(await UI.confirm(t('restore')))) return;
      try {
        const backup = JSON.parse(await file.text());
        await idb.importAll(backup, { replace: false });
        UI.toast(t('saved'));
        route(true);
      } catch (err) { UI.toast(err.message, 'error'); }
    });
    E('set-persist').addEventListener('click', async () => {
      const ok = await idb.requestPersistence();
      UI.toast(ok ? t('saved') : t('storage_persist'), ok ? undefined : 'warn');
      renderSettings();
    });
    E('set-logout').addEventListener('click', logout);
    E('set-erase').addEventListener('click', async () => {
      if (!(await UI.confirm(t('erase_confirm')))) return;
      if (!(await UI.confirm(t('erase_confirm2')))) return;
      await idb.wipe();
      await seedDefaultCategories();
      UI.toast(t('erased'));
      route(true);
    });
  }

  /* ================= routing ================= */
  const STORE_TO_KEY = { tasks: 'tasks', events: 'schedule', notes: 'notes', expenses: 'expenses', projects: 'projects' };
  const KEY_TO_STORE = { tasks: 'tasks', schedule: 'events', notes: 'notes', expenses: 'expenses', projects: 'projects' };
  const MOD_KEYS = ['tasks', 'schedule', 'notes', 'expenses', 'projects'];
  async function route(rerenderOnly) {
    if (!state.booted) return;
    const key = (location.hash.replace('#/', '').replace('#', '') || 'dashboard');
    const known = ['dashboard', ...MOD_KEYS, 'reports', 'settings'];
    const mod = known.includes(key) ? key : 'dashboard';
    try {
      if (mod === 'dashboard') { await renderDashboard(); }
      else if (mod === 'reports') { await renderReports(); }
      else if (mod === 'settings') { await renderSettings(); }
      else {
        const m = MODS[mod];
        E('spa-main').innerHTML = skeleton(m);
        await m.renderList();
      }
      setActive(mod);
      showChrome();
      E('spa-main').scrollTop = 0;
    } catch (err) {
      console.error('[DailyFlow] route error:', err);
      E('spa-main').innerHTML = `<div class="flash flash-error">${esc(err.message || 'Error')}</div>
        <div class="action-row"><button class="btn btn-primary" onclick="SPA.route()">↻</button></div>`;
    }
  }
  function goto(key) { location.hash = '#/' + key; }

  /* ================= local seeding ================= */
  const DEFAULT_CATEGORIES = [
    ['Study', 'task', 'personal', '#6366f1'], ['Home', 'task', 'personal', '#f59e0b'], ['Health', 'task', 'personal', '#10b981'], ['Errands', 'task', 'personal', '#0ea5e0'],
    ['Administration', 'task', 'jamia', '#ef4444'], ['Teaching', 'task', 'jamia', '#8b5cf6'], ['Students', 'task', 'jamia', '#14b8a6'],
    ['Meeting', 'event', 'personal', '#0ea5e0'], ['Class', 'event', 'jamia', '#8b5cf6'], ['Assembly', 'event', 'jamia', '#ef4444'],
    ['Ideas', 'note', 'personal', '#f59e0b'], ['Journal', 'note', 'personal', '#10b981'], ['Records', 'note', 'jamia', '#ef4444'],
    ['Salary', 'expense', 'personal', '#10b981'], ['Groceries', 'expense', 'personal', '#f59e0b'], ['Bills', 'expense', 'personal', '#ef4444'], ['Transport', 'expense', 'personal', '#0ea5e0'],
    ['Fees', 'expense', 'jamia', '#6366f1'], ['Supplies', 'expense', 'jamia', '#f59e0b'], ['Maintenance', 'expense', 'jamia', '#ef4444'], ['Donations', 'expense', 'jamia', '#8b5cf6'],
  ];
  async function seedDefaultCategories() {
    const n = (await idb.all('categories')).filter(c => !c.deleted).length;
    if (n > 0) return;
    const now = new Date().toISOString();
    for (const [name, module, workspace, color] of DEFAULT_CATEGORIES) {
      await idb.saveRecord('categories', { uid: idb.uid(), name, module, workspace, color, created_at: now });
    }
  }

  /* ================= boot ================= */
  async function start() {
    // register the service worker FIRST so install/activation starts immediately
    // (critical for iOS Home-Screen installs: the shell must be precached while online)
    if ('serviceWorker' in navigator) {
      try { navigator.serviceWorker.register('/service-worker.js', { scope: '/' }).catch(() => {}); } catch (e) { /* unsupported */ }
    }
    // prefs before anything renders
    state.lang = localStorage.getItem('df-lang') || (await idb.metaGet('lang', 'en'));
    i18n.setLang(state.lang);
    state.currency = (await idb.metaGet('currency', 'PKR'));
    const savedTheme = localStorage.getItem('df-theme');
    if (savedTheme) document.documentElement.setAttribute('data-theme', savedTheme);

    updateNetStatus();
    buildNav();

    // theme + menu buttons in topbar
    addEventListener('online', updateNetStatus);
    addEventListener('offline', updateNetStatus);
    E('spa-theme').addEventListener('click', () => {
      const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
      document.documentElement.dataset.theme = next;
      localStorage.setItem('df-theme', next);
    });
    E('spa-menu').addEventListener('click', () => {
      const sb = E('spa-sidebar');
      sb.classList.toggle('open');
      document.body.classList.toggle('sidebar-open');
    });
    const logoutLink = E('spa-logout');
    if (logoutLink) logoutLink.addEventListener('click', (e) => { e.preventDefault(); logout(); });

    const signedIn = await ensureSignedIn();
    if (!signedIn) return;

    await seedDefaultCategories();
    await idb.requestPersistence();

    addEventListener('hashchange', () => route());
    state.booted = true;
    await route();
  }

  return {
    start,
    route: () => route(),
    goto,
    toggleForm,
    toggleSheet,
    deleteRecord: async function (key, uid) {
      const store = KEY_TO_STORE[key] || key;
      const all = await idb.all(store);
      const rec = all.find(r => r.uid === uid);
      if (!rec) return;
      if (!(await UI.confirm(t('confirm_delete')))) return;
      await idb.deleteRecord(store, rec);
      UI.toast(t('deleted_done'));
      const panel = E(key + '-form');
      if (panel) panel.hidden = true;
      await MODS[key].renderList();
    },
    resolveConfirm: UI.resolveConfirm,
    get state() { return state; },
  };
})();

SPA.start().catch(err => {
  console.error('[DailyFlow] boot failed:', err);
  const main = document.getElementById('spa-main');
  if (main) main.innerHTML = `<div class="flash flash-error">DailyFlow failed to start: ${String(err.message || err)}</div>`;
});
