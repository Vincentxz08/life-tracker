'use strict';
/* Run with:  node --test tests.js   (Node 20 or newer, nothing to install) */
const test = require('node:test'), assert = require('node:assert/strict');
const L = require('./logic.js'), { createStore, dayKey, docKey } = require('./store.js'), { createSync } = require('./sync.js');

const copy = s => [...s.cells].map(([k, c]) => [k, c.v, c.t]);
const view = s => JSON.stringify([...s.cells].map(([k, c]) => [k, c.v, c.t]).sort());
const value = (s, k) => s.cells.get(k)?.v;

/* ---------- a small GitHub: private repo, contents API, refuses a write when the sha is old ---------- */
function fakeGitHub() {
  const files = new Map(); let n = 0;
  const hub = { files, writes: 0, conflicts: 0, offline: false, before: null, private: true };
  globalThis.fetch = async (url, o = {}) => {
    if (hub.offline) throw new TypeError('Failed to fetch');
    const path = new URL(url).pathname, name = path.split('/contents/data/')[1], answer = (status, body) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
    if (o.headers.Authorization !== 'Bearer good') return answer(401, {});
    if (!path.includes('/contents/')) return answer(200, { private: hub.private });
    if (!name) return files.size ? answer(200, [...files].map(([f, x]) => ({ name: f, sha: x.sha }))) : answer(404, { message: 'This repository is empty.' });
    if (o.method !== 'PUT') return files.has(name) ? answer(200, files.get(name).text) : answer(404, {});
    await hub.before?.();
    const b = JSON.parse(o.body);
    if ((files.get(name)?.sha) !== b.sha) { hub.conflicts++; return answer(409, {}); }
    hub.writes++; files.set(name, { text: Buffer.from(b.content, 'base64').toString('utf8'), sha: 'sha' + ++n });
    return answer(200, { content: { sha: 'sha' + n } });
  };
  return hub;
}
const device = async () => { const store = createStore('test'), sync = createSync(store); await sync.connect('me', 'good'); return { store, sync }; };

/* ---------- merging ---------- */
test('copies that sync in any order end up the same', async () => {
  for (let round = 0; round < 60; round++) {
    const all = [createStore('a'), createStore('b'), createStore('c')], any = () => all[Math.floor(Math.random() * 3)];
    for (let i = 0; i < 40; i++) {
      if (Math.random() < 0.6) await any().set({ [dayKey('2026-12-2' + Math.floor(Math.random() * 5), ['sleep', 'mood', 'h.coding', 's.coding'][Math.floor(Math.random() * 4)])]: Math.floor(Math.random() * 9) });
      else await any().merge(copy(any()));
    }
    for (let i = 0; i < 2; i++) for (const x of all) for (const y of all) await x.merge(copy(y));
    assert.equal(view(all[0]), view(all[1])); assert.equal(view(all[1]), view(all[2]));
  }
});
test('two devices edit the same day offline: both edits stay', async () => {
  const phone = createStore('p'), laptop = createStore('l');
  await phone.set({ [dayKey('2026-12-24', 'sleep')]: 7 }); await laptop.set({ [dayKey('2026-12-24', 's.coding')]: 1.5 });
  await phone.merge(copy(laptop)); await laptop.merge(copy(phone));
  assert.equal(value(laptop, dayKey('2026-12-24', 'sleep')), 7); assert.equal(value(phone, dayKey('2026-12-24', 's.coding')), 1.5);
});
test('a deleted entry stays deleted, and an edit still wins over a device whose clock is ahead', async () => {
  const a = createStore('a'), b = createStore('b'), k = docKey('money', L.uid());
  await a.set({ [k]: { date: '2026-12-24', amount: 80 } }); const old = copy(a);
  await a.set({ [k]: null }); await a.merge(old); assert.equal(value(a, k), null);
  await b.merge([[k, { amount: 1 }, Date.now() + 9e8]]); await b.set({ [k]: { amount: 2 } }); assert.equal(value(b, k).amount, 2);
});
test('strange keys and values from outside are ignored', async () => {
  const a = createStore('a');
  await a.merge([['__proto__/x/y', 1, 1], ['2026-12/days/2026-12-24/a b', 1, 1], ['2026-12/money/x1', 1, 'soon'], null, ['settings/token', 'x', 5]]);
  assert.equal(a.cells.size, 0);
});
test('an entry keeps its file when its date is edited', () => {
  const id = Date.UTC(2026, 11, 24).toString(36) + 'abcde';
  assert.equal(docKey('money', id), '2026-12/money/' + id); assert.equal(docKey('reviews', '2026-12-21'), '2026-12/reviews/2026-12-21'); assert.equal(docKey('gym', 'odd'), 'misc/gym/odd');
});

/* ---------- sync ---------- */
test('phone and laptop share entries, notes in any language included', async () => {
  const hub = fakeGitHub(), phone = await device(), laptop = await device(), k = docKey('money', L.uid());
  await phone.store.set({ [k]: { date: '2026-12-24', note: '午餐 é 🍜', amount: 80 } }); await phone.sync.run(); await laptop.sync.run();
  assert.equal(value(laptop.store, k).note, '午餐 é 🍜'); assert.equal(phone.store.pending(), 0); assert.equal(hub.writes, 1);
  await laptop.sync.run(); await phone.sync.run(); assert.equal(hub.writes, 1, 'nothing changed, so nothing is written');
});
test('both write at the same moment: GitHub refuses one, it merges and tries again', async () => {
  const hub = fakeGitHub(), phone = await device(), laptop = await device();
  await phone.store.set({ [dayKey('2026-12-24', 'sleep')]: 7 }); await laptop.store.set({ [dayKey('2026-12-24', 'mood')]: 4 });
  hub.before = async () => { hub.before = null; await laptop.sync.run(); }; // the laptop writes while the phone is about to
  await phone.sync.run(); await laptop.sync.run();
  assert.equal(hub.conflicts, 1); assert.equal(view(phone.store), view(laptop.store)); assert.equal(phone.store.cells.size, 2);
});
test('offline changes wait and go out later', async () => {
  const hub = fakeGitHub(), phone = await device(), laptop = await device();
  hub.offline = true; await phone.store.set({ [dayKey('2026-12-24', 'sleep')]: 6 }); await phone.sync.run();
  assert.equal(phone.sync.status.state, 'offline'); assert.equal(phone.store.pending(), 1);
  hub.offline = false; await phone.sync.run(); await laptop.sync.run(); assert.equal(value(laptop.store, dayKey('2026-12-24', 'sleep')), 6);
});
test('an edit made while a sync is running is not marked as sent', async () => {
  const hub = fakeGitHub(), phone = await device(), k = dayKey('2026-12-24', 'sleep');
  await phone.store.set({ [k]: 6 }); hub.before = async () => { hub.before = null; await phone.store.set({ [k]: 8 }); };
  await phone.sync.run(); assert.equal(phone.store.pending(), 1); await phone.sync.run(); assert.equal(phone.store.pending(), 0);
  assert.equal(JSON.parse(hub.files.get('2026-12.json').text)[k][0], 8);
});
test('a file deleted on GitHub is sent again, a damaged one is named', async () => {
  const hub = fakeGitHub(), phone = await device();
  await phone.store.set({ [dayKey('2026-12-24', 'sleep')]: 6, [dayKey('2026-11-24', 'sleep')]: 7 }); await phone.sync.run(); assert.equal(hub.files.size, 2);
  hub.files.delete('2026-12.json'); await phone.sync.run(); assert.equal(hub.files.size, 2);
  hub.files.set('2026-12.json', { text: '{ oops', sha: 'x' }); await phone.sync.run(); assert.match(phone.sync.status.text, /2026-12\.json on GitHub is damaged/);
});
test('a wrong token and a public repo are refused', async () => {
  const hub = fakeGitHub(), store = createStore('t'), sync = createSync(store);
  await assert.rejects(sync.connect('me', 'bad'), /refused the token/); hub.private = false; await assert.rejects(sync.connect('me', 'good'), /public/); assert.equal(store.meta.sync, undefined);
});

/* ---------- quick add and the weekly score ---------- */
test('quick add reads one line as several entries', () => {
  const kinds = t => L.readLine(t).list.map(a => [a.k, a.cat ?? a.id ?? a.type ?? null, a.amount ?? a.v ?? a.mins ?? null]);
  assert.deepEqual(kinds('80 lunch, coding 1h30, sleep 7, upper 60, +5000 allowance'), [['money', 'Food', 80], ['study', 'coding', 1.5], ['sleep', null, 7], ['gym', 'Upper', 60], ['money', 'Allowance', 5000]]);
  assert.deepEqual(kinds('午餐80; calc 45; 1,500 rent'), [['money', 'Food', 80], ['study', 'calculus', 0.75], ['money', 'Bills', 1500]]);
  assert.deepEqual(kinds('calculus exam on 28'), [['note', null, null]]); assert.equal(L.readLine('yesterday 90 dinner').date, L.add(L.today(), -1));
});
test('the score needs three logged days and follows the goals', () => {
  const mon = L.add(L.monday(L.today()), -7), day = i => ({ date: L.add(mon, i), sleep: 7.5, study: 2, habits: { coding: true, calculus: true, mandarin: true, english: true }, subj: {} });
  L.S.days = { a: day(0), b: day(1) }; assert.equal(L.evaluate(mon).score, null);
  L.S.days = Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map(i => [i, day(i)])); L.S.gym = Object.fromEntries([0, 1, 3, 4].map(i => [i, { date: L.add(mon, i), type: 'Upper', mins: 60 }]));
  assert.equal(L.evaluate(mon).score, 100);
});
