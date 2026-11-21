/* DailyFlow offline DAL — IndexedDB with versioning, migrations, graceful errors.
   Records mirror server rows: keyed by `uid`, keep server `id` when known,
   `deleted` tombstone, `updated_at` ISO (client clock) for conflict policy. */
'use strict';

const DFDB = (function () {
  const NAME = 'dailyflow';
  const VERSION = 1;
  let _db = null;

  const STORES = ['tasks', 'events', 'notes', 'expenses', 'projects', 'categories', 'outbox', 'meta'];

  const MIGRATIONS = [
    {
      version: 1,
      up(db) {
        for (const s of ['tasks', 'events', 'notes', 'expenses', 'projects', 'categories']) {
          const store = db.createObjectStore(s, { keyPath: 'uid' });
          if (s === 'tasks') {
            store.createIndex('due_date', 'due_date');
            store.createIndex('project_uid', 'project_uid');
          }
          if (s === 'events') store.createIndex('start_date', 'start_date');
          if (s === 'expenses') { store.createIndex('date', 'date'); store.createIndex('workspace', 'workspace'); }
          if (s === 'notes') store.createIndex('updated_at', 'updated_at');
          store.createIndex('deleted', 'deleted');
        }
        db.createObjectStore('outbox', { keyPath: 'id', autoIncrement: true }).createIndex('ts', 'ts');
        db.createObjectStore('meta', { keyPath: 'key' });
      },
    },
  ];

  function open() {
    if (_db) return Promise.resolve(_db);
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(NAME, VERSION);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        for (const m of MIGRATIONS) {
          if (m.version > e.oldVersion) m.up(db);
        }
      };
      req.onsuccess = () => {
        _db = req.result;
        _db.onversionchange = () => { _db.close(); _db = null; }; // another tab upgraded
        resolve(_db);
      };
      req.onerror = () => reject(req.error || new Error('IndexedDB unavailable'));
      req.onblocked = () => reject(new Error('IndexedDB upgrade blocked — close other tabs and reload'));
    });
  }

  function tx(store, mode) { return open().then(db => db.transaction(store, mode).objectStore(store)); }
  function reqAsPromise(req) {
    return new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  /* ---- generic record ops (records are plain objects) ---- */
  return {
    open,
    async get(store, key) { return reqAsPromise((await tx(store, 'readonly')).get(key)); },
    async all(store) { return reqAsPromise((await tx(store, 'readonly')).getAll()); },
    async byIndex(store, index, value) { return reqAsPromise((await tx(store, 'readonly')).index(index).getAll(value)); },
    async put(store, value) { return reqAsPromise((await tx(store, 'readwrite')).put(value)); },
    async bulkPut(store, values) {
      const db = await open();
      return new Promise((resolve, reject) => {
        const t = db.transaction(store, 'readwrite');
        const os = t.objectStore(store);
        for (const v of values) os.put(v);
        t.oncomplete = () => resolve(true);
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error || new Error('transaction aborted'));
      });
    },
    async del(store, key) { return reqAsPromise((await tx(store, 'readwrite')).delete(key)); },
    async clear(store) { return reqAsPromise((await tx(store, 'readwrite')).clear()); },
    async count(store) { return reqAsPromise((await tx(store, 'readonly')).count()); },

    /* ---- meta (settings) ---- */
    async metaGet(key, fallback) {
      const row = await this.get('meta', key);
      return row === undefined ? fallback : row.value;
    },
    async metaSet(key, value) { return this.put('meta', { key, value }); },

    /* ---- outbox (sync queue) ---- */
    async outboxAll() { return this.all('outbox'); },
    async enqueue(op) {
      const item = { ...op, ts: new Date().toISOString() };
      const id = await reqAsPromise((await tx('outbox', 'readwrite')).add(item));
      return { ...item, id };
    },
    async outboxDelete(id) { return this.del('outbox', id); },

    /* ---- high-level: upsert a record locally + queue for sync ---- */
    async saveRecord(table, record, { queue = false } = {}) {
      const rec = { ...record, updated_at: new Date().toISOString(), deleted: 0 };
      await this.put(table, rec);
      if (queue) await this.enqueue({ op: 'upsert', table, uid: rec.uid, data: rec });
      return rec;
    },
    /* ---- high-level: tombstone locally (no sync queue) ---- */
    async deleteRecord(table, record) {
      const rec = { ...record, deleted: 1, updated_at: new Date().toISOString() };
      await this.put(table, rec);
      return rec;
    },

    /* ---- request persistent storage (prevents browser from clearing data) ---- */
    async requestPersistence() {
      if (navigator.storage && navigator.storage.persist) {
        try { return await navigator.storage.persist(); } catch (e) { return false; }
      }
      return false;
    },
    async storageEstimate() {
      if (navigator.storage && navigator.storage.estimate) {
        try { return await navigator.storage.estimate(); } catch (e) { return null; }
      }
      return null;
    },

    uid() {
      if (crypto.randomUUID) return crypto.randomUUID();
      return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
        const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
      });
    },

    async wipe() {
      for (const s of STORES) await this.clear(s);
    },

    /* full local backup: every store as JSON */
    async exportAll() {
      const out = { app: 'DailyFlow', type: 'local-backup', version: VERSION, exported_at: new Date().toISOString(), data: {} };
      for (const s of STORES) out.data[s] = await this.all(s);
      return out;
    },
    /* restore merges (never silently deletes what is not in the file) */
    async importAll(backup, { replace = false } = {}) {
      if (!backup || backup.app !== 'DailyFlow' || !backup.data) throw new Error('Not a DailyFlow backup file');
      for (const s of STORES) {
        if (!Array.isArray(backup.data[s])) continue;
        if (replace) await this.clear(s);
        await this.bulkPut(s, backup.data[s]);
      }
      return true;
    },
  };
})();
window.DFDB = DFDB;
