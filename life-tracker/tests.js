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
      if (Math.random() < 0.6) await any().set({ [dayKey('2026-12-2' + Math.floor(Math.random() * 5), ['sleep', 'rest', 'h.coding', 's.coding'][Math.floor(Math.random() * 4)])]: Math.floor(Math.random() * 9) });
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
  await phone.store.set({ [dayKey('2026-12-24', 'sleep')]: 7 }); await laptop.store.set({ [dayKey('2026-12-24', 'rest')]: 4 });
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
  assert.deepEqual(kinds('60 kg, weight 61, mood good, 2 kg rice 90'), [['note', null, null], ['note', null, null], ['note', null, null], ['money', 'Food', 90]]); // no body weight or mood any more, and a weight is not a price
});
test('quick add reads deadlines', () => {
  const one = t => { const a = L.readLine(t).list[0]; return [a.k, a.type, a.title, a.due]; }, t = L.today(), y = +t.slice(0, 4);
  const next = (m, d) => { const s = `${y}-${m}-${d}`; return s >= t ? s : `${y + 1}-${m}-${d}`; };
  assert.deepEqual(one('exam calculus 28 dec'), ['task', 'Exam', 'Exam calculus', next('12', '28')]); assert.deepEqual(one('task essay 12/30'), ['task', 'Task', 'Essay', next('12', '30')]);
  assert.deepEqual(one('ujian OS besok'), ['task', 'Exam', 'Ujian OS', L.add(t, 1)]); assert.deepEqual(one('tugas laporan'), ['task', 'Task', 'Laporan', null]);
  const fri = L.readDue('homework due friday')[0]; assert.equal(L.weekday(fri), 4); assert.ok(fri > t); assert.equal(one('homework calculus due friday')[2], 'Homework calculus'); assert.equal(one('coding 45m')[0], 'study');
});
test('quick add reads to-dos, with a date and a rhythm', () => {
  const t = L.today(), one = s => { const { k, title, day, rep } = L.readLine(s).list[0]; return [k, title, day, rep]; }, own = s => { const { title, day, rep } = L.readTodo(s); return [title, day, rep]; };
  assert.deepEqual(one('todo buy soap tomorrow'), ['todo', 'Buy soap', L.add(t, 1), '']); assert.deepEqual(one('to do: cuci baju'), ['todo', 'Cuci baju', null, '']); assert.deepEqual(one('To-do pay NT$500 rent'), ['todo', 'Pay NT$500 rent', null, '']);
  assert.deepEqual(L.readLine('todo laundry, 2 kg rice besok, call home').list.map(x => [x.k, x.title, x.day]), [['todo', 'Laundry', null], ['todo', '2 kg rice', L.add(t, 1)], ['todo', 'Call home', null]]);
  assert.equal(L.readLine('todo').list[0].k, 'note'); assert.equal(L.readLine('today was fine').list[0].k, 'note'); assert.equal(L.readLine('task essay').list[0].k, 'task');
  assert.deepEqual(own('vitamins every day'), ['Vitamins', null, 'day']); assert.deepEqual(own('bersihkan kamar setiap hari'), ['Bersihkan kamar', null, 'day']); assert.deepEqual(own('cuci baju tiap minggu'), ['Cuci baju', null, 'week']); assert.deepEqual(own('bayar kos tiap bulan').slice(2), ['month']);
  const [title, day, rep] = own('laundry every sunday'); assert.deepEqual([title, L.weekday(day), rep], ['Laundry', 6, 'week']); assert.ok(day >= t && day < L.add(t, 7)); // on a sunday it starts today
  for (const [i, n] of ['monday', 'selasa', 'wed', 'kamis', 'friday', 'sabtu', 'sunday'].entries()) { const x = L.readTodo('x every ' + n); assert.equal(L.weekday(x.day), i); assert.ok(x.day < L.add(t, 7)); }
  assert.deepEqual(own('Turn the laptop on'), ['Turn the laptop on', null, '']); assert.deepEqual(own('besok'), ['Besok', L.add(t, 1), '']); assert.equal(own('return books due on friday')[0], 'Return books'); assert.equal(own('every other thing')[2], ''); assert.equal(own('   ')[0], '');
  assert.equal(L.label(L.readLine('todo laundry every day').list[0]), 'To-do: Laundry, every day');
  for (const s of ['buy 3 marker pens', '2 martabak', '5 sepatu', '4 junior tickets']) assert.equal(L.readDue(s), null, s); // only whole names of months
  for (const s of ['28 dec', '28 December', 'desember 28', '28 des']) assert.equal(L.readDue(s)[0].slice(5), '12-28', s); assert.equal(L.readDue('5 agustus')[0].slice(5), '08-05'); assert.equal(L.readDue('sept 9')[0].slice(5), '09-09');
});
test('a to-do waits until it is ticked, and a repeating one comes back', () => {
  const n = L.nextDay; // 20 and 27 December 2026 are Sundays
  assert.equal(n('', '2026-12-20', '2026-12-20'), null); assert.equal(n('day', '2026-12-01', '2026-12-31'), '2027-01-01');
  assert.deepEqual(['2026-12-20', '2026-12-23', '2026-12-26', '2026-12-27'].map(d => n('week', '2026-12-20', d)), ['2026-12-27', '2026-12-27', '2026-12-27', '2027-01-03']);
  assert.deepEqual(['2026-01-31', '2026-02-28', '2026-04-02', '2026-12-31'].map(d => n('month', '2026-01-31', d)), ['2026-02-28', '2026-03-31', '2026-04-30', '2027-01-31']); assert.equal(n('month', '2026-12-05', '2026-12-04'), '2026-12-05'); assert.equal(n('month', '2028-01-30', '2028-02-01'), '2028-02-29');
  const x = (rep, day) => ({ title: 'x', day, on: day, rep, log: {}, at: 1 }), tick = (a, ...days) => days.reduce((b, d) => L.tickTodo({ ...b, id: 'i' }, d), a);
  const once = x('', '2026-12-20'); assert.deepEqual(tick(once, '2026-12-23'), { ...once, day: null, log: { '2026-12-23': '2026-12-20' } }); assert.deepEqual(tick(once, '2026-12-23', '2026-12-23'), once);
  const week = x('week', '2026-12-20'); assert.equal(tick(week, '2026-12-23').day, '2026-12-27'); assert.deepEqual(tick(week, '2026-12-23', '2026-12-23'), week); assert.equal(tick(week, '2026-12-18').day, '2026-12-27', 'done early: not twice in one week');
  const day = tick(x('day', '2026-12-20'), '2026-12-22', '2026-12-23'); assert.equal(day.day, '2026-12-24'); assert.equal(tick(day, '2026-12-22').day, '2026-12-24', 'the later tick stays'); assert.equal(tick(day, '2026-12-23').day, '2026-12-23');
});
test('the to-do list of a day, and its place in the week', () => {
  const t = L.today(), mon = L.monday(t), at = i => L.add(t, i), put = (id, day, log = {}, rep = '') => { L.S.todos[id] = { id, title: id, day, on: day || t, rep, log, at: Object.keys(L.S.todos).length }; };
  L.S.todos = {}; assert.equal(L.evaluate(mon).areas.some(a => a.k === 'To-do'), false);
  put('today', at(0)); put('waits', at(-9)); put('later', at(3)); put('ticked', null, { [t]: at(0) }); put('before', null, { [at(-1)]: at(-1) }); put('daily', at(1), { [t]: t }, 'day'); L.S.todos.odd = { id: 'odd', title: 'odd', day: at(0), at: 99 }; // from outside, without a log
  const ids = a => a.map(x => x.id); assert.deepEqual(ids(L.todosOn(t)), ['waits', 'today', 'odd', 'ticked', 'daily']); assert.deepEqual(ids(L.todosAfter(t)), ['later']); assert.deepEqual(ids(L.todosOn(at(-1))), ['waits', 'before']);
  const w = L.evaluate(mon).areas.find(a => a.k === 'To-do'), n = at(-1) >= mon ? 3 : 2; assert.deepEqual([w.s, w.v], [null, `${n} done`]); assert.match(w.t, /^3 still open\./); assert.equal(L.facts(L.add(mon, -7)).todo.done, 3 - n); assert.equal('open' in L.facts(L.add(mon, -7)).todo, false);
  L.S.todos = {};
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
  L.S.money = { a: { date: mon, kind: 'expense', amount: 9000, cat: 'Fun' } }; L.S.goals = { ...L.DEFAULT_GOALS, budget: 10 }; // a limit from an older version
  const e = L.evaluate(mon); assert.equal(e.score, 100); assert.equal(e.areas.find(a => a.k === 'Spending').v, 'NT$9,000'); assert.equal(e.fix.length, 0);
  L.S.money = {}; L.S.goals = L.DEFAULT_GOALS; L.S.days = {}; L.S.gym = {};
});

/* ---------- courses ---------- */
const run = plan => { for (const [coll, id, doc] of plan.rows) L.S[coll][id] = { ...doc, id }; return plan.count; };
const empty = () => { L.S.courses = {}; L.S.terms = {}; L.S.tasks = {}; L.S.term = null; };
const answer = (o = {}) => 'Here it is:\n```json\n' + JSON.stringify({ term: '115-1', weeks: 16, courses: [{ name: 'Calculus 1', ilearn: '微積分(一)', progress: 40, tasks: [{ title: 'Homework 3', type: 'Task', due: '2026-12-31', done: false }] }, { name: 'Programming 1' }, { name: 'Programming 2' }], ...o }) + '\n```\nDone.';
test('courses import once, and importing again changes only what is new', () => {
  empty();
  assert.deepEqual(run(L.planCourses(L.readCourses(answer()))), { courses: 3, tasks: 1, updated: 0 });
  assert.equal(L.planCourses(L.readCourses(answer())).rows.length, 0);
  const c = Object.values(L.S.courses).find(x => x.name === 'Calculus 1'), k = Object.values(L.S.tasks)[0];
  k.done = '2026-12-20';
  const n = run(L.planCourses(L.readCourses(answer({ courses: [{ name: '微積分(一)', progress: 55, tasks: [{ title: 'homework 3', due: '2027-01-02' }] }] }))));
  assert.deepEqual(n, { courses: 0, tasks: 0, updated: 2 });
  assert.deepEqual([L.S.courses[c.id].pct, L.S.courses[c.id].name], [55, 'Calculus 1']);
  assert.deepEqual([L.S.tasks[k.id].done, L.S.tasks[k.id].due, L.S.tasks[k.id].course], ['2026-12-20', '2027-01-02', c.id]);
});
test('a wrong answer is refused, and wrong values in a good one are dropped', () => {
  empty();
  for (const bad of ['', 'no list here', '{"courses":[]}', '{"courses":"x"}', '{broken}']) assert.throws(() => L.readCourses(bad));
  const [t] = L.readCourses('{"start":"2026-02-31","weeks":-3,"courses":[null,{"name":7},{"name":"A","progress":900,"tasks":[{"title":"T","due":"soon","type":"Other","done":"yes"},{}]}]}');
  assert.deepEqual([t.start, t.weeks, t.courses.length, t.courses[0].pct], [null, null, 1, 100]);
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
test('the week of the semester counts itself from the first day of class', () => {
  const t = L.today(), mon = L.monday(t), at = (start, weeks = 16) => L.semester({ name: 'x', start, weeks });
  assert.equal(L.semester({ start: null, weeks: 16 }), null); assert.equal(L.semester(null), null);
  assert.equal(at(L.add(t, 1)).text, 'starts in 1 day'); assert.equal(at(L.add(t, 59)).text, 'starts in 59 days');
  assert.equal(at(t).text, 'week 1 of 16'); assert.equal(at(mon).text, 'week 1 of 16'); assert.equal(at(L.add(mon, -1)).text, 'week 2 of 16'); assert.equal(at(L.add(mon, -21)).text, 'week 4 of 16');
  assert.equal(at(L.add(mon, -7 * 15)).text, 'week 16 of 16'); assert.deepEqual(at(L.add(mon, -7 * 16)), { text: 'classes are over', share: 1 });
  for (let i = -10; i < 150; i++) { const s = at(L.add(t, -i)).share; assert.ok(s >= 0 && s <= 1, String(s)); }
});
test('the running semester is shown', () => {
  empty(); const mon = L.monday(L.today());
  L.S.terms = { old: { id: 'old', name: 'old', start: null, weeks: 16 }, now: { id: 'now', name: 'now', start: L.add(mon, -21), weeks: 16 }, next: { id: 'next', name: 'next', start: L.add(mon, 70), weeks: 16 } };
  const fill = () => { L.S.courses = Object.fromEntries(Object.keys(L.S.terms).map(t => ['c' + t, { id: 'c' + t, name: 'C', term: t }])); }; fill();
  assert.equal(L.termNow().id, 'now');
  L.S.terms = { b: { id: 'b', name: '115-2', start: null, weeks: 16 }, a: { id: 'a', name: '115-1', start: null, weeks: 16 } }; fill(); assert.equal(L.termNow().id, 'b'); // no dates: the newest
  L.S.terms.b.start = L.add(L.today(), 1); assert.equal(L.termNow().id, 'b'); L.S.terms.a.start = L.today(); assert.equal(L.termNow().id, 'a');
  L.S.term = 'b'; assert.equal(L.termNow().id, 'b'); delete L.S.courses.cb; assert.equal(L.termNow().id, 'a'); // a semester without courses is not shown
  L.S.courses = {}; assert.equal(L.termNow().id, 'b'); L.S.terms = {}; assert.equal(L.termNow(), null); // no courses at all: it still knows where new ones go
  assert.notEqual(L.termId('115上'), L.termId('115下'));
  for (const n of ['115-2', '115上', 'Spring 2027!']) assert.match(docKey('terms', L.termId(n)), /^courses\/terms\/[\w-]+$/);
});
test('a course holds its own exams and tasks, and a past exam is done by itself', () => {
  empty(); const day = n => L.add(L.today(), n);
  L.S.terms = { t: { id: 't', name: 't', start: null, weeks: 16 } }; L.S.courses = Object.fromEntries(['a', 'b', 'c'].map((id, i) => [id, { id, name: id.toUpperCase(), term: 't', at: i }]));
  const put = (id, course, type, due, done = null) => { L.S.tasks[id] = { id, title: id, type, due, done, course, at: 1 }; };
  put('past exam', 'a', 'Exam', day(-1)); put('late task', 'b', 'Task', day(-1)); put('exam today', 'c', 'Exam', day(0)); put('ticked', 'c', 'Task', day(3), day(-2)); put('someday', 'a', 'Task', null); put('own', null, 'Task', day(5)); put('lost', 'deleted course', 'Exam', day(9));
  assert.deepEqual(L.openTasks().map(t => t.id), ['late task', 'exam today', 'own', 'lost', 'someday']);
  const ids = x => [x.total, x.open.map(t => t.id), x.done.map(t => t.id)];
  assert.deepEqual(ids(L.itemsOf('a')), [2, ['someday'], ['past exam']]); assert.deepEqual(ids(L.itemsOf('c')), [2, ['exam today'], ['ticked']]); assert.deepEqual(ids(L.itemsOf('')), [2, ['own', 'lost'], []]);
  assert.deepEqual(L.byNeed('t'), ['b', 'c', '', 'a']); L.S.tasks = {}; assert.deepEqual(L.byNeed('t'), ['a', 'b', 'c', '']); assert.deepEqual(L.byNeed(undefined), ['']);
});
test('hours of study can belong to a course', () => {
  empty(); L.S.terms = { t: { id: 't', name: 't', start: null, weeks: 16 } };
  L.S.courses = Object.fromEntries([['1-c', 'Calculus 2', '微積分(二)'], ['1-l', 'Logic Design', '邏輯設計'], ['1-b', 'Logic Design Lab', '邏輯設計實習']].map(([id, name, ilearn]) => [id, { id, name, ilearn, term: 't' }]));
  const one = t => { const a = L.readLine(t).list[0]; return [a.k, a.id ?? null, a.v ?? null]; };
  assert.deepEqual(one('logic design 1h30'), ['study', '1-l', 1.5]); assert.deepEqual(one('logic design lab 45m'), ['study', '1-b', 0.75]); assert.deepEqual(one('邏輯設計實習 2h'), ['study', '1-b', 2]);
  assert.deepEqual(one('calculus 2 1h'), ['study', '1-c', 1]); assert.deepEqual(one('calculus 2h'), ['study', 'calculus', 2]); // the habit, for two hours
  assert.equal(one('logic design 90 lunch')[0], 'money'); assert.equal(one('logic design room 2h')[0], 'money');
  assert.equal(L.habitOf('1-c'), null); L.S.terms.t.start = L.today(); assert.equal(L.habitOf('1-c').id, 'calculus'); assert.equal(L.habitOf('1-l'), null); assert.equal(L.habitOf('coding').id, 'coding'); assert.equal(L.habitOf(null), null);
  const t = L.today(); L.S.days = { [t]: { date: t, study: 3, habits: {}, subj: { coding: 1, '1-l': 2 } } };
  assert.deepEqual(L.facts(L.monday(t)).subj.filter(x => x.h).map(x => [x.name, x.h]), [['Coding', 1], ['Logic Design', 2]]); L.S.days = {};
});

/* ---------- gym ---------- */
test('sets are kept one by one, and older workouts are read as sets', () => {
  assert.equal(L.setsOf({ name: 'Row', kg: 50, reps: 10, sets: 3 }).length, 3); assert.deepEqual(L.setsOf({ name: 'Dip', kg: null, reps: 12, sets: null }), [{ kg: null, reps: 12 }]);
  assert.deepEqual(L.setsOf({ name: 'Row', kg: null, reps: null, sets: null }), []); assert.deepEqual(L.setsOf(undefined), []); assert.equal(L.setsOf({ sets: 1e9 }).length, 50);
  const x = L.withSets('Bench', [{ kg: 60, reps: 8 }, { kg: 65, reps: 5 }, { kg: 65, reps: 6 }]);
  assert.deepEqual([x.kg, x.reps, x.sets, L.setsOf(x).length], [65, 6, 3, 3]);
  assert.equal(L.setText(x.log), '60 kg × 8 · 65 kg × 5, 6'); assert.equal(L.setText([{ kg: null, reps: 10 }, { kg: null, reps: 8 }]), '10, 8 reps');
  assert.equal(L.setText([{ kg: 20, reps: null }, { kg: 20, reps: null }]), '20 kg, 2 sets'); assert.equal(L.setText(L.setsOf({ sets: 3 })), '3 sets'); assert.equal(L.setText([]), '');
});
test('an exercise is added once and comes back with its last sets', () => {
  const w = (id, date, type, ...ex) => [id, { id, date, type, mins: 60, at: 1, ex }], old = (name, kg, reps, sets) => ({ name, kg, reps, sets });
  L.S.plans = {}; L.S.gym = Object.fromEntries([w('1', '2026-12-01', 'Upper', old('Bench press', 55, 8, 3), old('Curl', 10, 12, 2)), w('2', '2026-12-08', 'Upper', L.withSets('bench press', [{ kg: 60, reps: 8 }, { kg: 60, reps: 7 }]), old('Row', 50, 10, 3)), w('3', '2026-12-09', 'Lower', old('Squat', 80, 5, 5))]);
  assert.deepEqual(L.exercisesOf('Upper'), ['bench press', 'Row', 'Curl']); assert.deepEqual(L.exercisesOf('Swimming'), []);
  L.S.plans = { upper: { list: ['Dip', 'Row'], off: ['CURL'] } }; assert.deepEqual(L.exercisesOf('Upper'), ['Dip', 'Row', 'bench press']); L.S.plans = {};
  assert.deepEqual(L.sessionsOf('Bench Press').map(x => [x.date, x.kg, x.reps, x.n, x.volume]), [['2026-12-01', 55, 24, 3, 1320], ['2026-12-08', 60, 15, 2, 900]]);
  assert.equal(L.lastTime('Bench press', '2026-12-10').date, '2026-12-08'); assert.equal(L.lastTime('Bench press', '2026-12-10', '2').date, '2026-12-01'); assert.equal(L.lastTime('Bench press', '2026-12-05').date, '2026-12-01'); assert.equal(L.lastTime('Dip', '2026-12-10'), null);
  L.S.gym = {};
});
test('what a new version stores also reaches a device that skipped it before its update', async () => {
  const hub = fakeGitHub(), a = await device(), b = await device(), k = docKey('courses', L.uid());
  const plan = docKey('plans', 'upper'), todo = docKey('todos', L.uid()), hour = docKey('blocks', L.uid()); assert.equal(plan, 'gym/plans/upper'); assert.match(todo, /^todo-\d{4}-\d{2}\/todos\/\w+$/); assert.match(hour, /^time-\d{4}-\d{2}\/blocks\/\w+$/);
  await a.store.set({ [k]: { name: 'Calculus 1', term: '115-1' } }); await a.sync.run(); await a.store.set({ [plan]: { list: ['Row'], off: [] }, [todo]: { title: 'Laundry', day: '2026-12-27' }, [hour]: { date: '2026-12-24', kind: 'class', from: 480, to: 720 } }); await a.sync.run();
  await b.store.setMeta('sync', { ...b.store.meta.sync, shas: Object.fromEntries([...hub.files].map(([f, x]) => [f.slice(0, -5), x.sha])), format: 4 }); assert.equal(hub.files.size, 4); // read by an older version, so marked as read
  globalThis.addEventListener ??= () => {}; globalThis.document = { addEventListener() {}, hidden: true };
  const timer = globalThis.setInterval; globalThis.setInterval = () => 0;
  try { await b.sync.start(); } finally { globalThis.setInterval = timer; delete globalThis.document; }
  assert.equal(value(b.store, k)?.name, 'Calculus 1'); assert.deepEqual(value(b.store, plan)?.list, ['Row']); assert.equal(value(b.store, todo)?.title, 'Laundry'); assert.equal(value(b.store, hour)?.to, 720);
});

/* ---------- the 24 hours of a day ---------- */
const block = (date, kind, from, to, more = {}) => ({ id: kind + from + date, date, kind, from, to, sub: null, note: '', rep: '', end: null, off: {}, at: 1, ...more });
const fill = (...blocks) => { L.S.blocks = Object.fromEntries(blocks.map(b => [b.id, b])); }, bar = date => L.blocksOn(date).map(b => [b.kind, b.a, b.z]);
test('the bar of a day holds what happened in its 24 hours, also across midnight', () => {
  const d = '2026-12-24'; // a Thursday
  L.S.gym = { g: { id: 'g', date: d, type: 'Upper', mins: 65, from: 1050 }, untimed: { id: 'untimed', date: d, type: 'Lower', mins: 60 } };
  fill(block(d, 'sleep', -30, 420), block('2026-12-25', 'sleep', -60, 400), block('2026-12-23', 'other', 1380, 1500), block(d, 'class', 490, 720), block(d, 'odd', 1, 2), block(d, 'meal', NaN, 700));
  assert.deepEqual(bar(d), [['sleep', 0, 420], ['other', 0, 60], ['class', 490, 720], ['gym', 1050, 1115], ['sleep', 1380, 1440]]); assert.deepEqual(bar('2026-12-23'), [['other', 1380, 1440], ['sleep', 1410, 1440]]);
  const rows = L.blocksOn(d); assert.equal(L.covered(rows), 420 + 230 + 65 + 60); assert.equal(L.covered(rows, 600), 420 + 110); assert.equal(L.covered([]), 0); // time that two share counts once
  assert.deepEqual(L.freeAt(rows, 450), [420, 490]); assert.deepEqual(L.freeAt(rows, 800), [780, 840]); assert.deepEqual(L.freeAt(rows, 725), [720, 780]); assert.deepEqual(L.freeAt(rows, 1045), [1020, 1050]); assert.deepEqual(L.freeAt([], 870, 875), [840, 875]);
  assert.deepEqual([-30, 0, 65, 1439, 1440, 1500].map(L.clock), ['23:30', '00:00', '01:05', '23:59', '00:00', '01:00']);
  L.S.gym = {}; fill();
});
test('a class comes back every week until it stops, except where you skipped it', () => {
  fill(block('2026-12-03', 'class', 490, 720, { rep: 'week', end: '2027-01-07', off: { '2026-12-24': true } }), block('2026-12-05', 'meal', 725, 760, { rep: 'day' }));
  const on = d => bar(d).map(x => x[0]).join();
  assert.deepEqual(['2026-11-26', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-10', '2026-12-24', '2027-01-07', '2027-01-14'].map(on), ['', 'class', '', 'meal', 'class,meal', 'meal', 'class,meal', 'meal']);
  fill(block('2026-12-24', 'other', 1380, 1470, { rep: 'day' })); assert.deepEqual(bar('2026-12-25'), [['other', 0, 30], ['other', 1380, 1440]]); fill();
  empty(); L.S.terms = { t: { id: 't', name: 't', start: '2027-02-22', weeks: 16 } }; assert.equal(L.lastClass('2027-03-01'), '2027-06-13'); assert.equal(L.lastClass('2027-02-21'), null); assert.equal(L.lastClass('2027-06-14'), null); L.S.terms.t.start = null; assert.equal(L.lastClass('2027-03-01'), null); empty();
});
test('times across midnight land on the right day, and wrong ones are named', () => {
  const t = L.today(), y = L.add(t, -1), now = L.minuteOf(Date.now()), past = '2026-12-01';
  assert.deepEqual(L.spanOf('sleep', past, 1410, 420), { date: past, from: -30, to: 420 }); assert.deepEqual(L.spanOf('class', past, 480, 720), { date: past, from: 480, to: 720 }); assert.deepEqual(L.spanOf('other', past, 1320, 60), { date: past, from: 1320, to: 1500 });
  if (now > 0 && now < 1439) { assert.deepEqual(L.spanOf('other', t, now + 1, now), { date: y, from: now + 1, to: now + 1440 }); assert.deepEqual(L.spanOf('other', t, 1439, now + 1 === 1439 ? 1438 : now + 1).date, now + 1 === 1439 ? y : t); }
  assert.match(L.wrongTime({ kind: 'class', ...L.spanOf('class', past, 480, 480) }), /same/); assert.match(L.wrongTime({ kind: 'sleep', ...L.spanOf('sleep', past, 480, 480) }), /same/);
  assert.match(L.wrongTime({ kind: 'class', date: past, from: 480, to: 1500 }), /17h/); assert.match(L.wrongTime({ kind: 'gym', date: past, from: 480, to: 1140 }), /11h/); assert.equal(L.wrongTime({ kind: 'sleep', date: past, from: -30, to: 420 }), '');
  if (now < 1430) { assert.match(L.wrongTime({ kind: 'study', date: t, from: now + 5, to: now + 9 }), /still to come/); assert.equal(L.wrongTime({ kind: 'class', date: t, from: now + 5, to: now + 9 }), ''); assert.equal(L.wrongTime({ kind: 'study', date: t, from: now, to: now + 9 }), ''); }
});
test('hours without a time of day are listed until they get one', () => {
  const d = '2026-12-24', got = () => L.noTime(d).map(x => [x.kind, x.sub ?? x.note ?? null, x.h]);
  L.S.days = { [d]: { date: d, sleep: 7, rest: 0.5, study: 3, habits: {}, subj: { coding: 1.5, calculus: 1 } } }; L.S.gym = { a: { id: 'a', date: d, type: 'Upper', mins: 60 }, b: { id: 'b', date: d, type: 'Swimming', mins: 45, from: 600 } };
  assert.deepEqual(got(), [['sleep', null, 7], ['study', 'coding', 1.5], ['study', 'calculus', 1], ['study', null, 0.5], ['gym', 'Upper', 1]]);
  fill(block(d, 'sleep', 0, 360), block(d, 'study', 600, 660, { sub: 'coding' }), block(d, 'study', 700, 758, { sub: 'calculus' }), block(d, 'study', 900, 960));
  assert.deepEqual(got(), [['study', 'coding', 0.5], ['gym', 'Upper', 1]]); // 6 of 7 hours of sleep: the night is there, so nothing is missing
  fill(block(d, 'sleep', 780, 840)); assert.deepEqual(got()[0], ['sleep', null, 6]); assert.deepEqual(L.noTime('2026-12-01'), []); // a nap is not the night
  fill(block('2026-12-23', 'sleep', 30, 400), block(d, 'sleep', 780, 840)); assert.deepEqual(L.usualSleep(), [30, 400]); fill(); assert.deepEqual(L.usualSleep(), [-30, 420]); L.S.days = {}; L.S.gym = {};
});
test('quick add reads a start and an end', () => {
  empty(); L.S.terms = { t: { id: 't', name: 't', start: null, weeks: 16 } }; L.S.courses = { p3: { id: 'p3', name: 'Programming 3', term: 't' } };
  const one = s => { const [a, more] = L.readLine(s).list; assert.equal(more, undefined, s); return a.k === 'block' ? [a.kind, a.sub || a.note, L.clock(a.from), L.clock(a.to)].join(' ') : a.k; };
  for (const [s, want] of Object.entries({
    'sleep 23:30-7': 'sleep  23:30 07:00', 'tidur jam 23-7': 'sleep  23:00 07:00', 'nap 13-14': 'sleep  13:00 14:00', 'slept 0:30 to 7:15': 'sleep  00:30 07:15', 'class 8-12': 'class  08:00 12:00', 'kelas kalkulus 8.10-12': 'class Kalkulus 08:10 12:00', 'class programming 3 13-16': 'class Programming 3 13:00 16:00', '上課 8-10': 'class  08:00 10:00',
    'calculus 19-21': 'study calculus 19:00 21:00', 'calc from 19:00 to 20:30': 'study calculus 19:00 20:30', 'programming 3 13-16': 'study p3 13:00 16:00', 'belajar 20-22': 'study  20:00 22:00', 'upper 17:30-18:35': 'gym Upper 17:30 18:35', 'swim 11am-1pm': 'gym Swimming 11:00 13:00', 'lower 7-9pm': 'gym Lower 19:00 21:00',
    'lunch 12-13': 'meal Lunch 12:00 13:00', 'makan malam 18:00–18:30': 'meal Makan malam 18:00 18:30', 'main game 22-1': 'other Main game 22:00 01:00', 'mandi 6:30-7': 'other Mandi 06:30 07:00', 'nonton 19-24': 'other Nonton 19:00 00:00',
    'lunch 12-13 80': 'money', '80 7-11': 'money', '7-11 snack': 'note', 'badminton 21-19': 'gym', 'calculus 1h': 'study', 'coding 1h30': 'study', 'sleep 7': 'sleep', '80 lunch': 'money', 'todo call mom 19-20': 'todo', 'exam calculus 28 dec 9-11': 'task',
  })) assert.equal(one(s), want, s);
  for (const s of ['chapter 1-2', 'read page 10-12', 'won 21-19', '2026-12-25', '28-12', '10-10', 'x 23-25']) assert.notEqual(L.readLine(s).list[0].k, 'block', s);
  assert.deepEqual(L.readLine('sleep 23:30-7, class 8-12, lunch 12-12:30').list.map(L.label), ['Sleep 23:30–07:00', 'Class 08:00–12:00', 'Lunch 12:00–12:30']); assert.equal(L.label(L.readLine('class programming 3 13-16').list[0]), 'Class: Programming 3 13:00–16:00'); empty();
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
  await a.set({ [docKey('courses', one.id)]: null, [docKey('courses', two.id)]: { ...L.S.courses[two.id], teacher: 'Me' } });
  await start(a); assert.equal(names().length, n - 1); assert.equal(L.S.courses[two.id].teacher, 'Me');
  await start(b); await b.merge(copy(a)); await a.merge(copy(b)); await start(b);
  assert.equal(view(a), view(b)); assert.equal(names().length, n - 1); assert.equal(L.S.courses[two.id].teacher, 'Me');
});
test('courses that were already imported are not doubled, in any order of devices', async () => {
  const phone = createStore('p'), laptop = createStore('l'), n = START_COURSES.courses.length;
  empty();
  const file = JSON.stringify({ terms: START_COURSES.terms.map(t => ({ term: t.name, weeks: t.weeks, start: t.start, courses: START_COURSES.courses.filter(c => c.term === t.id).map((c, i) => ({ name: c.name, ilearn: c.ilearn, progress: 30, tasks: i ? [] : [{ title: 'Final', type: 'Exam', due: '2026-12-28' }] })) })) });
  await phone.set(Object.fromEntries(L.planCourses(L.readCourses(file)).rows.map(([coll, id, doc]) => [docKey(coll, id), doc])));
  await start(laptop); assert.equal(names().length, n); // the laptop starts before it has seen the phone's import
  await laptop.merge(copy(phone)); await start(laptop); await start(phone); await phone.merge(copy(laptop)); await start(phone);
  assert.equal(view(phone), view(laptop)); assert.equal(names().length, n); assert.ok(Object.values(L.S.courses).every(c => c.pct === 30));
  assert.equal(Object.keys(L.S.tasks).length, START_COURSES.terms.length); assert.ok(Object.values(L.S.tasks).every(t => L.S.courses[t.course]));
  const c = Object.values(L.S.courses)[0]; await phone.set({ [docKey('courses', c.id)]: null }); await start(phone); assert.equal(names().length, n - 1); // deleting the imported one does not bring the starting one back
});
test('what an earlier list added goes away, unless it was edited', async () => {
  const a = createStore('a'), b = createStore('b'), c = createStore('c'), n = START_COURSES.courses.length, k = (coll, id) => docKey(coll, id), mine = L.uid();
  const course = name => ({ name, ilearn: '', teacher: '', term: '100-1', pct: null, at: 1 }), exam = { title: 'Final', type: 'Exam', due: '2026-12-28', done: null, course: '1001-old', at: 1 }, [term] = START_COURSES.terms;
  const { id, ...now } = term, before = [[k('terms', '100-1'), { name: '100-1', start: null, weeks: 16 }, 1], [k('terms', id), { ...now, start: '2020-01-01' }, 1], [k('courses', '1001-old'), course('Old'), 1], [k('courses', '1001-kept'), course('Kept'), 1], [k('tasks', '1001-final'), exam, 1]];
  for (const x of [a, b]) await x.merge(before, 1);
  await a.set({ [k('tasks', mine)]: { ...exam, title: 'My own exam' } });
  await b.set({ [k('courses', '1001-kept')]: { ...course('Kept'), teacher: 'Me' } });
  await start(a); assert.equal(names().length, n); assert.deepEqual(Object.values(L.S.tasks).map(t => t.title), ['My own exam']); assert.equal(value(a, k('terms', id)).start, now.start);
  await start(b); assert.equal(names().length, n + 1);
  for (const x of [a, b, c]) await start(x);
  for (let i = 0; i < 2; i++) for (const x of [a, b, c]) for (const y of [a, b, c]) { await x.merge(copy(y)); await start(x); }
  assert.equal(view(a), view(b)); assert.equal(view(b), view(c)); assert.equal(names().length, n + 1); assert.equal(L.S.courses['1001-kept'].teacher, 'Me'); assert.ok(L.S.terms['100-1']); assert.equal(Object.keys(L.S.tasks).length, 1);
});
