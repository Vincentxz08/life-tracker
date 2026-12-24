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
  assert.deepEqual(kinds('exam room was cold'), [['note', null, null]]); assert.equal(L.readLine('yesterday 90 dinner').date, L.add(L.today(), -1));
});
test('quick add reads deadlines', () => {
  const one = t => { const a = L.readLine(t).list[0]; return [a.k, a.type, a.title, a.due]; }, t = L.today(), y = +t.slice(0, 4);
  const next = (m, d) => { const s = `${y}-${m}-${d}`; return s >= t ? s : `${y + 1}-${m}-${d}`; };
  assert.deepEqual(one('exam calculus 28 dec'), ['task', 'Exam', 'Exam calculus', next('12', '28')]); assert.deepEqual(one('task essay 12/30'), ['task', 'Task', 'Essay', next('12', '30')]);
  assert.deepEqual(one('ujian OS besok'), ['task', 'Exam', 'Ujian OS', L.add(t, 1)]); assert.deepEqual(one('tugas laporan'), ['task', 'Task', 'Laporan', null]);
  const fri = L.readDue('homework due friday')[0]; assert.equal(L.weekday(fri), 4); assert.ok(fri > t); assert.equal(one('homework calculus due friday')[2], 'Homework calculus'); assert.equal(one('coding 45m')[0], 'study');
});
test('streaks count days in a row and forgive only today', () => {
  const t = L.today(), on = n => [L.add(t, -n), { date: L.add(t, -n), habits: { coding: true } }];
  L.S.days = Object.fromEntries([1, 2, 5, 6, 7, 8].map(on)); assert.deepEqual(L.streak('coding'), { now: 2, best: 4 });
  L.S.days = Object.fromEntries([0, 1, 2].map(on)); assert.deepEqual(L.streak('coding'), { now: 3, best: 3 }); L.S.days = {}; assert.deepEqual(L.streak('coding'), { now: 0, best: 0 });
});
test('the score needs three logged days and follows the goals', () => {
  const mon = L.add(L.monday(L.today()), -7), day = i => ({ date: L.add(mon, i), sleep: 7.5, study: 2, habits: { coding: true, calculus: true, mandarin: true, english: true }, subj: {} });
  L.S.days = { a: day(0), b: day(1) }; assert.equal(L.evaluate(mon).score, null);
  L.S.days = Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map(i => [i, day(i)])); L.S.gym = Object.fromEntries([0, 1, 3, 4].map(i => [i, { date: L.add(mon, i), type: 'Upper', mins: 60 }]));
  assert.equal(L.evaluate(mon).score, 100);
});

/* ---------- courses ---------- */
const run = plan => { for (const [coll, id, doc] of plan.rows) L.S[coll][id] = { ...doc, id }; return plan.count; };
const empty = () => { L.S.courses = {}; L.S.terms = {}; L.S.tasks = {}; L.S.term = null; };
const answer = (o = {}) => 'Here it is:\n```json\n' + JSON.stringify({ term: '115-1', weeks: 16, courses: [{ name: 'Calculus 1', ilearn: '微積分(一)', weeksDone: 5, progress: 40, tasks: [{ title: 'Homework 3', type: 'Task', due: '2026-12-31', done: false }] }, { name: 'Programming 1' }, { name: 'Programming 2' }], ...o }) + '\n```\nDone.';
test('courses import once, and importing again changes only what is new', () => {
  empty();
  assert.deepEqual(run(L.planCourses(L.readCourses(answer()))), { courses: 3, tasks: 1, updated: 0 });
  assert.equal(L.planCourses(L.readCourses(answer())).rows.length, 0);
  const c = Object.values(L.S.courses).find(x => x.name === 'Calculus 1'), k = Object.values(L.S.tasks)[0];
  c.done = 9; k.done = '2026-12-20';
  const n = run(L.planCourses(L.readCourses(answer({ courses: [{ name: '微積分(一)', progress: 55, weeksDone: 6, tasks: [{ title: 'homework 3', due: '2027-01-02' }] }] }))));
  assert.deepEqual(n, { courses: 0, tasks: 0, updated: 2 });
  assert.deepEqual([L.S.courses[c.id].done, L.S.courses[c.id].pct, L.S.courses[c.id].name], [9, 55, 'Calculus 1']);
  assert.deepEqual([L.S.tasks[k.id].done, L.S.tasks[k.id].due, L.S.tasks[k.id].course], ['2026-12-20', '2027-01-02', c.id]);
});
test('a wrong answer is refused, and wrong values in a good one are dropped', () => {
  empty();
  for (const bad of ['', 'no list here', '{"courses":[]}', '{"courses":"x"}', '{broken}']) assert.throws(() => L.readCourses(bad));
  const [t] = L.readCourses('{"start":"2026-02-31","weeks":-3,"courses":[null,{"name":7},{"name":"A","weeksDone":"x","progress":900,"tasks":[{"title":"T","due":"soon","type":"Other","done":"yes"},{}]}]}');
  assert.deepEqual([t.start, t.weeks, t.courses.length, t.courses[0].done, t.courses[0].pct], [null, null, 1, null, 100]);
  assert.deepEqual(t.courses[0].tasks, [{ title: 'T', type: 'Task', due: null, done: false }]);
});
test('a task finds its course', () => {
  const load = start => { empty(); run(L.planCourses(L.readCourses(answer({ start, courses: [{ name: 'Calculus 1', ilearn: '微積分(一)' }, { name: 'Programming 1' }, { name: 'Programming 2' }, { name: 'PE 1' }] })))); };
  const name = (s, due) => L.S.courses[L.courseOf(s, due)]?.name, day = n => L.add(L.today(), n);
  load(day(-7));
  assert.equal(name('Exam calculus'), 'Calculus 1'); assert.equal(name('微積分(一) 作業'), 'Calculus 1'); assert.equal(name('Programming 2 lab'), 'Programming 2');
  assert.equal(name('Programming lab'), undefined); assert.equal(name('Speech essay'), undefined);
  load(day(30)); // the semester has not begun: "calculus" next week is another course, after the first day it is this one
  assert.equal(name('Exam calculus', day(7)), undefined); assert.equal(name('Exam calculus'), undefined); assert.equal(name('Exam calculus', day(40)), 'Calculus 1'); assert.equal(name('Exam calculus 1', day(7)), 'Calculus 1');
  load(null); assert.equal(name('Exam calculus', day(7)), undefined); assert.equal(name('Exam calculus 1', day(7)), 'Calculus 1');
});
test('weeks behind count from the start of the semester, and the running semester is shown', () => {
  empty(); const mon = L.monday(L.today());
  L.S.terms = { old: { id: 'old', name: 'old', start: null, weeks: 16 }, now: { id: 'now', name: 'now', start: L.add(mon, -21), weeks: 16 }, next: { id: 'next', name: 'next', start: L.add(mon, 70), weeks: 16 } };
  const fill = () => { L.S.courses = Object.fromEntries(Object.keys(L.S.terms).map(t => ['c' + t, { id: 'c' + t, name: 'C', term: t }])); }; fill();
  assert.equal(L.termNow().id, 'now');
  assert.equal(L.pace({ term: 'now', done: 1 }).text, '1 of 16 weeks done, 2 weeks behind'); assert.equal(L.pace({ term: 'now', done: 3 }).late, 0);
  assert.equal(L.pace({ term: 'next', done: 0 }).text, '0 of 16 weeks done'); assert.equal(L.pace({ term: 'old', done: 2 }).text, '2 of 16 weeks done');
  L.S.terms = { b: { id: 'b', name: '115-2', start: null, weeks: 16 }, a: { id: 'a', name: '115-1', start: null, weeks: 16 } }; fill(); assert.equal(L.termNow().id, 'b'); // no dates: the newest
  L.S.terms.b.start = L.add(L.today(), 1); assert.equal(L.termNow().id, 'b'); L.S.terms.a.start = L.today(); assert.equal(L.termNow().id, 'a');
  L.S.term = 'b'; assert.equal(L.termNow().id, 'b'); delete L.S.courses.cb; assert.equal(L.termNow().id, 'a'); // a semester without courses is not shown
  L.S.courses = {}; assert.equal(L.termNow().id, 'b'); L.S.terms = {}; assert.equal(L.termNow(), null); // no courses at all: it still knows where new ones go
  assert.notEqual(L.termId('115上'), L.termId('115下'));
  for (const n of ['115-2', '115上', 'Spring 2027!']) assert.match(docKey('terms', L.termId(n)), /^courses\/terms\/[\w-]+$/);
});
test('courses sync, also to a device that skipped them before its update', async () => {
  const hub = fakeGitHub(), a = await device(), b = await device(), k = docKey('courses', L.uid());
  await a.store.set({ [k]: { name: 'Calculus 1', term: '115-1', done: 0 } }); await a.sync.run();
  const old = { ...b.store.meta.sync, shas: { courses: 'sha' + hub.writes } }; delete old.format; await b.store.setMeta('sync', old); // what version 1.1.0 left behind
  globalThis.addEventListener ??= () => {}; globalThis.document = { addEventListener() {}, hidden: true };
  const timer = globalThis.setInterval; globalThis.setInterval = () => 0;
  try { await b.sync.start(); } finally { globalThis.setInterval = timer; delete globalThis.document; }
  assert.equal(value(b.store, k)?.name, 'Calculus 1');
});

/* ---------- starting courses ---------- */
const { START_COURSES } = require('./courses.js');
const load = store => { empty(); for (const [k, c] of store.cells) { const [, coll, id] = k.split('/'); if (c.v && L.S[coll] && k.split('/').length === 3) L.S[coll][id] = { ...c.v, id }; } };
const start = async store => { load(store); await store.merge(L.planStart(START_COURSES, (coll, id) => store.cells.get(docKey(coll, id))).map(([coll, id, doc, t]) => [docKey(coll, id), doc, t]), 1); load(store); };
const names = () => Object.values(L.S.courses).map(c => c.term + c.name).sort();
test('starting courses are added once, and edits and deletes stay', async () => {
  const a = createStore('a'), b = createStore('b'), n = START_COURSES.courses.length, [one, two] = START_COURSES.courses;
  assert.equal(new Set(START_COURSES.courses.map(c => c.id)).size, n);
  for (const t of START_COURSES.terms) assert.equal(t.id, L.termId(t.name));
  await start(a); assert.equal(names().length, n);
  await a.set({ [docKey('courses', one.id)]: null, [docKey('courses', two.id)]: { ...L.S.courses[two.id], done: 5 } });
  await start(a); assert.equal(names().length, n - 1); assert.equal(L.S.courses[two.id].done, 5);
  await start(b); await b.merge(copy(a)); await a.merge(copy(b)); await start(b);
  assert.equal(view(a), view(b)); assert.equal(names().length, n - 1); assert.equal(L.S.courses[two.id].done, 5);
});
test('courses that were already imported are not doubled, in any order of devices', async () => {
  const phone = createStore('p'), laptop = createStore('l'), n = START_COURSES.courses.length;
  empty();
  const file = JSON.stringify({ terms: START_COURSES.terms.map(t => ({ term: t.name, weeks: t.weeks, start: t.start, courses: START_COURSES.courses.filter(c => c.term === t.id).map((c, i) => ({ name: c.name, ilearn: c.ilearn, weeksDone: 3, tasks: i ? [] : [{ title: 'Final', type: 'Exam', due: '2026-12-28' }] })) })) });
  await phone.set(Object.fromEntries(L.planCourses(L.readCourses(file)).rows.map(([coll, id, doc]) => [docKey(coll, id), doc])));
  await start(laptop); assert.equal(names().length, n); // the laptop starts before it has seen the phone's import
  await laptop.merge(copy(phone)); await start(laptop); await start(phone); await phone.merge(copy(laptop)); await start(phone);
  assert.equal(view(phone), view(laptop)); assert.equal(names().length, n); assert.ok(Object.values(L.S.courses).every(c => c.done === 3));
  assert.equal(Object.keys(L.S.tasks).length, START_COURSES.terms.length); assert.ok(Object.values(L.S.tasks).every(t => L.S.courses[t.course]));
  const c = Object.values(L.S.courses)[0]; await phone.set({ [docKey('courses', c.id)]: null }); await start(phone); assert.equal(names().length, n - 1); // deleting the imported one does not bring the starting one back
});
test('what an earlier list added goes away, unless it was edited', async () => {
  const a = createStore('a'), b = createStore('b'), c = createStore('c'), n = START_COURSES.courses.length, k = (coll, id) => docKey(coll, id), mine = L.uid();
  const course = name => ({ name, ilearn: '', teacher: '', term: '100-1', done: 0, pct: null, at: 1 }), exam = { title: 'Final', type: 'Exam', due: '2026-12-28', done: null, course: '1001-old', at: 1 }, [term] = START_COURSES.terms;
  const { id, ...now } = term, before = [[k('terms', '100-1'), { name: '100-1', start: null, weeks: 16 }, 1], [k('terms', id), { ...now, start: '2020-01-01' }, 1], [k('courses', '1001-old'), course('Old'), 1], [k('courses', '1001-kept'), course('Kept'), 1], [k('tasks', '1001-final'), exam, 1]];
  for (const x of [a, b]) await x.merge(before, 1);
  await a.set({ [k('tasks', mine)]: { ...exam, title: 'My own exam' } });
  await b.set({ [k('courses', '1001-kept')]: { ...course('Kept'), done: 3 } });
  await start(a); assert.equal(names().length, n); assert.deepEqual(Object.values(L.S.tasks).map(t => t.title), ['My own exam']); assert.equal(value(a, k('terms', id)).start, now.start);
  await start(b); assert.equal(names().length, n + 1);
  for (const x of [a, b, c]) await start(x);
  for (let i = 0; i < 2; i++) for (const x of [a, b, c]) for (const y of [a, b, c]) { await x.merge(copy(y)); await start(x); }
  assert.equal(view(a), view(b)); assert.equal(view(b), view(c)); assert.equal(names().length, n + 1); assert.equal(L.S.courses['1001-kept'].done, 3); assert.ok(L.S.terms['100-1']); assert.equal(Object.keys(L.S.tasks).length, 1);
});
