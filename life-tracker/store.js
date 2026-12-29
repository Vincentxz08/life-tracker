'use strict';
/* store.js: local-first storage in IndexedDB. The app always reads and writes here, with or without internet.

   Every value is a "cell":  key -> { v: value, t: time of the change, d: 1 while it still has to be synced }
   Two copies of the data are merged by keeping, for every key, the cell with the newer time. The result is the same
   in any order and any number of times, so devices can sync whenever they like. (This is a last-write-wins map, a
   simple CRDT.) A day is split into one cell per field, so two devices can edit the same day without losing anything. */

// "2026-12/days/2026-12-24/sleep", "2026-12/money/<id>", "settings/goals". The first part is the file it syncs to.
const KEY = /^(?:(?:\d{4}-\d{2}|misc)\/(?:days\/\d{4}-\d{2}-\d{2}\/[\w.-]+|(?:gym|money|reviews)\/[\w-]+)|todo-(?:\d{4}-\d{2}|misc)\/todos\/[\w-]+|time-(?:\d{4}-\d{2}|misc)\/blocks\/[\w-]+|tasks\/tasks\/[\w-]+|courses\/(?:courses|terms)\/[\w-]+|gym\/plans\/[\w-]+|sport\/sports\/[\w-]+|settings\/(?:goals|focus|timer))$/;
const fileOf = key => key.slice(0, key.indexOf('/'));
const dayKey = (date, field) => `${date.slice(0, 7)}/days/${date}/${field}`;
// An entry stays in the file of the month it was created in (its id starts with that time), even if its date is edited.
function docKey(coll, id) {
  if (coll === 'tasks') return `tasks/tasks/${id}`; // one file for all tasks
  if (coll === 'courses' || coll === 'terms') return `courses/${coll}/${id}`; // and one for all courses
  if (coll === 'plans') return `gym/plans/${id}`; // your exercises, one list per kind of workout
  if (coll === 'sports') return `sport/sports/${id}`; // your workouts and the days you plan them
  if (/^\d{4}-\d{2}-\d{2}$/.test(id)) return `${id.slice(0, 7)}/${coll}/${id}`;
  const ms = parseInt(id.slice(0, -5), 36), month = ms > 1.5e12 && ms < 4e12 ? new Date(ms).toISOString().slice(0, 7) : 'misc';
  return `${{ todos: 'todo-', blocks: 'time-' }[coll] || ''}${month}/${coll}/${id}`; // a file of their own per month, which older versions of the app leave alone
}

const newer = (a, b) => !b || a.t > b.t || (a.t === b.t && JSON.stringify(a.v) > JSON.stringify(b.v)); // same time: any fixed rule will do

function createStore(name) {
  const cells = new Map(), meta = {}, watchers = [];
  let db = null, clock = 0;
  const tabs = typeof document !== 'undefined' && 'BroadcastChannel' in self ? new BroadcastChannel(name) : null; // other open windows of the app
  if (tabs) tabs.onmessage = e => keep(e.data, 'tab');

  const done = r => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
  async function open() {
    const r = indexedDB.open(name, 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('cells'); r.result.createObjectStore('meta'); };
    db = await done(r);
    const tx = db.transaction(['cells', 'meta']), c = tx.objectStore('cells'), m = tx.objectStore('meta');
    const [ck, cv, mk, mv] = await Promise.all([done(c.getAllKeys()), done(c.getAll()), done(m.getAllKeys()), done(m.getAll())]);
    ck.forEach((k, i) => { cells.set(k, cv[i]); clock = Math.max(clock, cv[i].t); });
    mk.forEach((k, i) => { meta[k] = mv[i]; });
    navigator.storage?.persist?.().catch(() => {}); // ask the browser not to clear this data when space is low
  }
  function write(where, rows) { // one transaction: all rows are saved, or none
    if (!db || !rows.length) return Promise.resolve();
    return new Promise((ok, no) => {
      const tx = db.transaction(where, 'readwrite'), s = tx.objectStore(where);
      for (const [k, v] of rows) v === undefined ? s.delete(k) : s.put(v, k);
      tx.oncomplete = () => ok(); tx.onerror = tx.onabort = () => no(tx.error);
    });
  }

  // Remembers the cells that win and tells the screens. from: 'here', 'sync' or 'tab'.
  function keep(rows, from) {
    const won = rows.filter(([k, c]) => KEY.test(k) && newer(c, cells.get(k)));
    for (const [k, c] of won) { cells.set(k, c); clock = Math.max(clock, c.t); }
    if (won.length) watchers.forEach(f => f(won, from));
    return won;
  }
  function save(rows, from) { const won = keep(rows, from); if (won.length) tabs?.postMessage(won); return write('cells', won).then(() => won.length); }

  return {
    cells, meta, open,
    on: f => watchers.push(f),
    // A change made on this device. The clock never goes back, so a later edit always wins, even over a device whose time is ahead.
    set: values => save(Object.entries(values).map(([k, v]) => [k, { v, t: (clock = Math.max(Date.now(), clock + 1)), d: 1 }]), 'here'),
    // Rows [key, value, time] from another copy. dirty = 1 when they still have to be synced, such as an imported file.
    merge: (rows, dirty = 0) => save(rows.filter(r => Array.isArray(r) && typeof r[2] === 'number' && r[1] !== undefined).map(([k, v, t]) => [k, { v, t, d: dirty }]), dirty ? 'here' : 'sync'),
    setMeta: (k, v) => { if (v === undefined) delete meta[k]; else meta[k] = v; return write('meta', [[k, v]]); },
    pending: () => { let n = 0; for (const c of cells.values()) n += c.d ? 1 : 0; return n; },
    dirtyFiles: () => { const s = new Set(); for (const [k, c] of cells) if (c.d) s.add(fileOf(k)); return [...s]; },
    // One file as text, one cell per line and sorted, so its history on GitHub is easy to read.
    file(which) {
      const rows = [...cells].filter(([k]) => fileOf(k) === which).sort(([a], [b]) => (a < b ? -1 : 1));
      return { text: '{\n' + rows.map(([k, c]) => `${JSON.stringify(k)}: ${JSON.stringify([c.v, c.t])}`).join(',\n') + '\n}\n', sent: rows.filter(([, c]) => c.d).map(([k, c]) => [k, c.t]) };
    },
    // These cells reached the other side, unless they changed again in the meantime.
    markSent(rows) { const ok = []; for (const [k, t] of rows) { const c = cells.get(k); if (c.t === t) { c.d = 0; ok.push([k, c]); } } return write('cells', ok); },
    // Send again: one file, or everything.
    resend(which) { const rows = [...cells].filter(([k, c]) => !c.d && (!which || fileOf(k) === which)); rows.forEach(([, c]) => { c.d = 1; }); return write('cells', rows); },
  };
}

if (typeof module !== 'undefined') module.exports = { createStore, dayKey, docKey, fileOf, KEY };
else window.Store = createStore('life-tracker');
