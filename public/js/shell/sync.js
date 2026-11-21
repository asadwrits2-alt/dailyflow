/* DailyFlow sync engine — outbox queue, pull/push, conflict-safe, status reporting.
   The app never blocks on sync: all CRUD works purely from IndexedDB. */
'use strict';

const Sync = (function () {
  let state = {
    online: navigator.onLine,
    syncing: false,
    authed: false,
    user: null,
    lastError: null,
  };
  const listeners = [];

  function notify() { listeners.forEach(fn => { try { fn(state); } catch (e) {} }); }
  function onChange(fn) { listeners.push(fn); }

  async function setStatus(patch) { state = { ...state, ...patch }; notify(); }

  async function api(path, body, method) {
    const res = await fetch(path, {
      method: method || (body ? 'POST' : 'GET'),
      credentials: 'same-origin',
      headers: { ...(window.__SPA_CSRF ? { 'X-CSRF-Token': window.__SPA_CSRF } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 401) { await setStatus({ authed: false, user: null }); throw new Error('unauthorized'); }
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.json();
  }

  /* ---- normalize server timestamps to ISO for conflict compares ---- */
  function normalizeTs(s) {
    if (!s) return '';
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s)) {
      const d = new Date(s + ':00+05:00'); // legacy Karachi stamp (no DST)
      if (!Number.isNaN(d.getTime())) return d.toISOString();
    }
    const d = new Date(s);
    return Number.isNaN(d.getTime()) ? '' : d.toISOString();
  }

  /* ---- auth / bootstrap ---- */
  async function checkAuth() {
    try {
      const me = await api('/api/me');
      window.__SPA_CSRF = (await api('/api/csrf')).csrf;
      await setStatus({ authed: true, user: me.user });
      return me.user;
    } catch (e) {
      await setStatus({ authed: e.message !== 'unauthorized' ? state.authed : false, user: null, lastError: e.message });
      return null;
    }
  }

  async function needsBootstrap() {
    const populated = await DFDB.metaGet('bootstrapped', false);
    const count = (await DFDB.count('tasks')) + (await DFDB.count('events')) + (await DFDB.count('notes')) + (await DFDB.count('expenses')) + (await DFDB.count('projects')) + (await DFDB.count('categories'));
    return !populated || count === 0;
  }

  async function bootstrap() {
    const boot = await api('/api/bootstrap');
    await DFDB.wipe(); // fresh device snapshot — meta is re-seeded below
    const tables = Object.keys(boot.data);
    for (const table of tables) {
      const rows = boot.data[table].map(r => ({ ...r, updated_at: normalizeTs(r.rev || r.updated_at) }));
      if (rows.length) await DFDB.bulkPut(table, rows);
    }
    await DFDB.metaSet('bootstrapped', true);
    await DFDB.metaSet('lastPull', boot.server_time);
    await DFDB.metaSet('lastSync', boot.server_time);
    notify();
    return true;
  }

  /* ---- pull: apply server changes, never overwrite newer local data ---- */
  async function pull() {
    const since = await DFDB.metaGet('lastPull', '');
    const result = await api('/api/sync/pull', { since });
    let applied = 0, skipped = 0;
    for (const [table, rows] of Object.entries(result.changes)) {
      if (!rows.length) continue;
      for (const serverRow of rows) {
        const serverTs = normalizeTs(serverRow.rev || serverRow.updated_at);
        const local = await DFDB.get(table, serverRow.uid);
        if (!local) {
          await DFDB.put(table, { ...serverRow, updated_at: serverTs });
          applied++;
          continue;
        }
        const localTs = normalizeTs(local.updated_at);
        const pending = (await DFDB.outboxAll()).some(o => o.table === table && o.uid === serverRow.uid);
        if (pending) { skipped++; continue; }           // local edit not yet pushed — keep it
        if (localTs > serverTs) { skipped++; continue; } // newer local data wins, never clobbered
        await DFDB.put(table, { ...serverRow, updated_at: serverTs });
        applied++;
      }
    }
    await DFDB.metaSet('lastPull', result.server_time);
    return { applied, skipped };
  }

  /* ---- push: send queued ops ---- */
  async function push() {
    const ops = await DFDB.outboxAll();
    if (!ops.length) return { sent: 0 };
    const batch = ops.slice(0, 100).map(o => ({ op: o.op, table: o.table, uid: o.uid, ts: o.ts, data: o.data }));
    const result = await api('/api/sync/push', { ops: batch });
    // applied + conflicts clear the queue entries; errors stay queued for retry
    const done = new Set([...result.applied.map(a => a.table + ':' + a.uid), ...result.conflicts.map(c => c.table + ':' + c.uid)]);
    for (const op of ops.slice(0, 100)) {
      if (done.has(op.table + ':' + op.uid)) await DFDB.outboxDelete(op.id);
    }
    // conflicts: server is newer — apply server copy locally (never silently newer-destroyed)
    for (const c of result.conflicts) {
      const serverTs = normalizeTs(c.server.rev || c.server.updated_at);
      await DFDB.put(c.table, { ...c.server, updated_at: serverTs });
    }
    await DFDB.metaSet('lastSync', result.server_time);
    return { sent: result.applied.length, conflicts: result.conflicts.length, failed: result.errors.length };
  }

  /* ---- full cycle ---- */
  async function syncNow() {
    if (!navigator.onLine || state.syncing || !state.authed) return null;
    await setStatus({ syncing: true, lastError: null });
    try {
      if (await needsBootstrap()) await bootstrap();
      const pushed = await push();
      const pulled = await pull();
      await setStatus({ syncing: false });
      notify();
      return { ...pushed, ...pulled };
    } catch (e) {
      await setStatus({ syncing: false, lastError: e.message });
      notify();
      return null;
    }
  }

  let autoTimer = null;
  function startAuto(intervalMs = 60000) {
    window.addEventListener('online', () => { setStatus({ online: true }); syncNow(); });
    window.addEventListener('offline', () => setStatus({ online: false }));
    if (autoTimer) clearInterval(autoTimer);
    autoTimer = setInterval(async () => {
      const pending = await DFDB.outboxAll();
      if (navigator.onLine && pending.length && !state.syncing) syncNow();
    }, intervalMs);
    // also try shortly after boot
    setTimeout(() => syncNow(), 2500);
  }

  async function enqueueCount() { return (await DFDB.outboxAll()).length; }

  return {
    state, onChange, checkAuth, bootstrap, needsBootstrap, syncNow, pull, push, startAuto, enqueueCount,
    setStatus, normalizeTs,
    get status() { return state; },
  };
})();
window.Sync = Sync;
