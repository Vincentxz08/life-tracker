'use strict';
/* app.js: the screens. Stored cells become S, S is drawn, and taps become new cells.
   Every change goes one way: tap -> Store.set -> apply -> render. Sync uses the same path, so the screens never differ. */

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';'); // entries are text, never markup
const TABS = [['today', 'Today'], ['study', 'Study'], ['workout', 'Workout'], ['money', 'Money'], ['progress', 'Progress']]; // the menu at the bottom; settings open from the top
const WAS = { tasks: 'study', gym: 'workout', week: 'progress', goals: 'settings' }; // the names before version 1.6, which a saved link can still have
let D = { id: null, rep: '', later: false, day: null, ids: [] };          // to-do: the one in the form, whether "Later" is open, and the order on the screen
let T = { open: null, done: false, order: null, type: 'Exam', id: null }; // study: the open course, and the entry in the form
let C = null;                                                            // study: the course in the form
let U = '';                                                              // study: the subject in the study time form
let B = { kind: 'class' };                                                // the block of the 24 hours in the form
let shown = { day: '', ids: new Set(), list: false };                    // the 24-hour bar: what is on it, and whether its list is open
const NO_SET = { sport: null, id: null, open: null, set: null, kg: '', reps: '', mins: null };
let G = { ...NO_SET };                                                   // workout: the one you are in, the open exercise and its next set
let K = { sport: null, group: null };                                    // the exercise picker: for which workout, and the group it shows
let P = { open: null, by: null, at: null };                              // exercise progress: the open one, what the chart shows, the chosen workout
let M = { kind: 'expense', cat: null, id: null, cur: 'TWD', rate: null }; // the money form
let H = [], W = [];                                                      // the rows of the habits form and of the plan form
let repeats = [], installEvent = null, undoFn = null, toastTimer = 0, lastToday = today();

/* ---------- from stored cells to S ---------- */
function apply(key, v) {
  const [file, coll, id, field] = key.split('/');
  if (file === 'settings') {
    if (coll === 'goals') S.goals = v ? { ...DEFAULT_GOALS, ...v } : DEFAULT_GOALS;
    if (coll === 'timer') S.timer = v?.sub ? v : null;
    if (coll === 'focus') S.focus = v?.k && v.k !== 'Spending' ? v : null; // money has no goal since version 1.3
  } else if (coll === 'days') {
    const d = (S.days[id] ??= { date: id, habits: {}, subj: {} });
    if (field.startsWith('h.')) d.habits[field.slice(2)] = !!v;
    else if (field.startsWith('s.')) d.subj[field.slice(2)] = +v || 0;
    else d[field] = v;
    d.study = tidy((d.rest || 0) + sum(Object.values(d.subj))); // rest = study hours without a subject
  } else if (v) S[coll][id] = { ...v, id };
  else delete S[coll][id];
}
Store.on(rows => { for (const [k, c] of rows) apply(k, c.v); render(); });

/* ---------- from taps to stored cells ---------- */
const save = values => Store.set(values).then(() => true, () => { say('This device could not save that. Free some space, then try again.', 1); return false; });
const saveDoc = (coll, id, doc) => save({ [docKey(coll, id)]: doc });
const plainDoc = (coll, id) => { if (!S[coll][id]) return null; const { id: _, ...doc } = S[coll][id]; return doc; };
const stored = key => Store.cells.get(key)?.v ?? null;
// Saves values together, with one undo for all of them.
async function saveAll(values, message) {
  const back = Object.fromEntries(Object.keys(values).map(k => [k, stored(k)])), ok = await save(values);
  if (ok) toast(message, () => save(back));
  return ok;
}
const saveDocs = (rows, message) => saveAll(Object.fromEntries(rows.map(([coll, id, doc]) => [docKey(coll, id), doc])), message); // rows: [collection, id, document or null]
// Changes that belong together, collected first. get also sees the ones that are not saved yet.
const draft = () => { const values = {}; return { values, get: k => (k in values ? values[k] : stored(k)), set: (k, v) => { values[k] = v; } }; };
const saveDay = (fields, date = S.date) => save(Object.fromEntries(Object.entries(fields).map(([f, v]) => [dayKey(date, f), v])));

// Saves parsed entries together. One undo takes them all back.
function addEntries(items, date) {
  const d = draft(), cell = (field, next) => { const k = dayKey(date, field); d.set(k, next(d.get(k))); }, doc = (coll, v, id = uid()) => d.set(docKey(coll, id), v);
  let at = Date.now();
  for (const a of items) {
    if (a.k === 'note') cell('note', was => [was, a.text].filter(Boolean).join('\n').slice(0, 1000));
    else if (a.k === 'habit') cell('h.' + a.id, () => true);
    else if (a.k === 'study') { const h = habitOf(a.id), id = h?.id || a.id; cell(id ? 's.' + id : 'rest', was => tidy((was || 0) + a.v)); if (h) cell('h.' + h.id, () => true); } // hours tick the habit too
    else if (a.k === 'block') { putBlock(d, null, { ...spanOf(a.kind, date, a.from, a.to), kind: a.kind, sub: a.sub, note: a.note, sport: a.sport }); if (a.habit) cell('h.' + a.habit, () => true); }
    else if (a.k === 'todo') doc('todos', newTodo(a.title, a.day || date, a.rep, at++));
    else if (a.k === 'task') { const course = courseOf(a.title, a.due); doc('tasks', { title: a.title, type: a.type, due: a.due, done: null, course, at: Date.now() }); T.order = null; T.open = course || ''; }
    else if (a.k === 'gym') { // "upper 75" after you logged sets for upper sets the minutes of that workout
      const w = sportBy(a.sport)?.sets && list(S.gym, g => g.date === date && sportOf(g) === a.sport)[0];
      doc('gym', { ...(w ? plainDoc('gym', w.id) : { date, type: a.type, sport: a.sport, note: '', ex: [], at: Date.now() }), mins: a.mins }, w ? w.id : undefined);
    }
    else if (a.k === 'money') doc('money', moneyDoc({ date, kind: a.kind, cat: a.cat || rank('expense')[0], note: a.note || '', at: Date.now(), paid: a.paid, cur: a.cur }));
    else cell(a.k, () => a.v);
  }
  saveAll(d.values, (items.length === 1 ? label(items[0]) : `${items.length} entries`) + ' saved');
}
// Study and sleep on the bar also count as hours of their day, and hours of study tick their habit. sign -1 takes them back.
// spare = hours that you had logged without a time and that this block now stands for.
function countHours(d, b, sign, spare = 0) {
  if (b.kind !== 'study' && b.kind !== 'sleep') return;
  const key = dayKey(b.date, b.kind === 'sleep' ? 'sleep' : b.sub ? 's.' + b.sub : 'rest'), h = tidy((d.get(key) || 0) - spare + (sign * (b.to - b.from)) / 60);
  d.set(key, b.kind === 'sleep' && !h ? null : h);
  if (S.goals.habits.some(x => x.id === b.sub)) d.set(dayKey(b.date, 'h.' + b.sub), h > 0);
}
// Puts a block in a draft: a new one (id null) or in place of the stored one. A workout stays a workout, with a start.
function putBlock(d, id, b, place) {
  const old = S.blocks[id];
  if (old) countHours(d, old, -1);
  if (b.kind === 'gym') {
    if (old) d.set(docKey('blocks', id), null);
    const w = S.gym[id] || list(S.gym, g => g.date === b.date && sportOf(g) === b.sport && (g.from == null || sportBy(b.sport)?.sets))[0];
    d.set(docKey('gym', w?.id || uid()), { ...(w ? plainDoc('gym', w.id) : { date: b.date, note: '', ex: [], at: Date.now() }), type: b.note, sport: b.sport, from: b.from, mins: b.to - b.from });
    return;
  }
  const sub = b.kind === 'study' ? habitOf(b.sub)?.id || b.sub || null : null, open = old ? 0 : noTime(b.date).find(x => x.kind === b.kind && x.sub === sub)?.h || 0, h = (b.to - b.from) / 60;
  d.set(docKey('blocks', id || uid()), { date: b.date, kind: b.kind, from: b.from, to: b.to, sub, note: b.note || '', rep: b.rep || '', end: b.end || null, off: b.off || {}, at: old?.at || Date.now() });
  countHours(d, { ...b, sub }, 1, b.kind === 'sleep' ? (h * 60 >= NAP ? open : 0) : place ? Math.min(open, h) : 0); // the night takes the place of the hours you typed for it
}
const newTodo = (title, day, rep = '', at = Date.now()) => ({ title, day, on: day, rep, log: {}, at });
function stepBy(k, n) {
  const d = S.days[S.date], was = (k === 'rest' ? d?.rest : d?.subj[k]) || 0, now = tidy(was + n), habit = S.goals.habits.some(h => h.id === k);
  if (now === was) return undefined;
  if (k === 'rest') return saveDay({ rest: now });
  return saveDay({ ['s.' + k]: now, ...(habit && (n > 0 || !now) && { ['h.' + k]: n > 0 }) });
}

/* ---------- messages ---------- */
const say = (text, bad) => { const e = document.querySelector('dialog[open] .msg') || $('msg'); e.hidden = !text; e.textContent = text || ''; e.classList.toggle('bad', !!bad); }; // an open dialog covers the page, so it has its own line
function toast(text, undo, name = 'Undo') { $('toastt').textContent = text; $('undo').hidden = !undo; $('undo').textContent = name; undoFn = undo; $('toast').hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true; }, undo ? 7000 : 3000); }
$('undo').onclick = () => { $('toast').hidden = true; undoFn?.(); };
const clockTime = t => new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
function syncText() {
  const n = Store.pending(), state = Sync.status.state;
  if (!Store.meta.sync) return navigator.onLine ? '' : 'Offline · saved on this device';
  if (state === 'busy') return 'Syncing…';
  if (state === 'offline') return n ? `Offline · ${plural(n, 'change')} waiting` : 'Offline · saved on this device';
  if (state === 'error') return 'Sync needs you: see Settings';
  return n ? `${plural(n, 'change')} to sync` : `Synced ${clockTime(Store.meta.sync.at)}`;
}

const trouble = () => { const s = syncText(); return /^(?:Offline|Sync needs)/.test(s) ? s : ''; }; // what the top of the page mentions

/* ---------- motion: every tap answers ---------- */
const calm = matchMedia('(prefers-reduced-motion: reduce)'); // a phone or laptop can have animations switched off
const move = (e, frames, ms) => { if (e && !calm.matches) e.animate(frames, { duration: ms, easing: 'cubic-bezier(.3, .7, .3, 1)' }); };
// The button springs and a wave runs from your finger. This starts before the tap is handled, because that may replace the button
// by a new one. The next frame then moves the one that is there. The wave lies above the page, so a redraw does not cut it off.
document.addEventListener('click', e => {
  const b = e.target.closest('button, a, input[type=checkbox], #hbar');
  if (!b || b.disabled || calm.matches) return;
  const home = b.parentElement.closest('[id]'), same = marks(b);
  requestAnimationFrame(() => {
    const now = b.isConnected ? b : same && [...home.querySelectorAll(same)].find(x => x.offsetParent);
    if (!now?.offsetParent) return; // gone, such as the button of a form that closed
    const r = now.getBoundingClientRect(), k = Math.min(0.08, 8 / r.width), spring = [{ transform: 'none' }, { transform: `scale(${1 - k})`, offset: 0.3 }, { transform: `scale(${1 + k / 2})`, offset: 0.65 }, { transform: 'none' }];
    for (const part of now.id === 'hbar' ? [] : now.matches('.fb') ? now.children : [now]) move(part, spring, 340);
    if (now.matches('.tick[aria-pressed=true]')) move(now.querySelector('i'), [{ transform: 'scale(.4)' }, { transform: 'scale(1.35)', offset: 0.5 }, { transform: 'none' }], 420);
    const wave = document.createElement('span'), i = wave.appendChild(document.createElement('i')), x = e.detail ? e.clientX - r.left : r.width / 2, y = e.detail ? e.clientY - r.top : r.height / 2, far = Math.hypot(Math.max(x, r.width - x), Math.max(y, r.height - y));
    wave.className = now.matches('.go') ? 'wave light' : 'wave';
    wave.style.cssText = `left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;border-radius:${getComputedStyle(now).borderRadius}`;
    i.style.cssText = `left:${x - far}px;top:${y - far}px;width:${2 * far}px;height:${2 * far}px`;
    (now.closest('dialog') || document.body).append(wave);
    i.animate([{ transform: 'scale(.1)', opacity: 0.35 }, { transform: 'scale(1)', opacity: 0 }], { duration: 520, easing: 'ease-out' }).onfinish = () => wave.remove();
  });
}, true);

/* ---------- drawing ---------- */
const setValue = (id, v) => { const e = $(id); if (document.activeElement !== e && e.value !== String(v ?? '')) e.value = v ?? ''; };
const marks = e => [...e.attributes].filter(x => x.name.startsWith('data-')).map(x => `[${x.name}="${CSS.escape(x.value)}"]`).join(''); // finds the same button again after a redraw
// Redraws a part only when it changed, and puts keyboard focus back on the same button.
function html(id, h) {
  const e = $(id);
  if (e.shown === h) return;
  const a = document.activeElement, same = a !== e && e.contains(a) ? marks(a) : '';
  e.shown = h; e.innerHTML = h;
  if (same) e.querySelector(same)?.focus({ preventScroll: true });
}
const chips = (id, rows, key, on) => html(id, rows.map(([v, n]) => `<button type="button" data-${key}="${esc(v)}" class="${v === on ? 'on' : ''}" aria-pressed="${v === on}">${esc(n)}</button>`).join(''));
const options = rows => rows.map(([v, n]) => `<option value="${esc(v)}">${esc(n)}</option>`).join('');
const icon = name => `<svg class="i" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const pen = (key, id, what) => `<button type="button" class="ed" data-${key}="${esc(id)}" aria-label="Edit ${esc(what)}">${icon('pen')}</button>`;
const bar = share => `<div class="bar"><i style="width:${Math.min(100, Math.max(0, share * 100))}%"></i></div>`;
// Columns that start at zero. Items: v value, t text, l label, on, tap = [name, value] of the data attribute that a tap sends
function chart(items, max) {
  const top = max || Math.max(...items.map(x => x.v || 0), 1);
  return '<div class="ch">' + items.map(x => {
    const tag = x.tap ? 'button' : 'div', open = x.tap ? ` type="button" data-${x.tap[0]}="${esc(x.tap[1])}" aria-pressed="${!!x.on}" aria-label="${esc(x.l)}: ${x.v == null ? 'no score' : esc(x.t ?? x.v)}"` : '';
    return `<${tag} class="c${x.on ? ' on' : ''}"${open}><b>${x.v == null ? '–' : esc(x.t ?? x.v)}</b><span><i style="height:${x.v ? Math.max(3, (x.v / top) * 100) : 0}%"></i></span><small>${esc(x.l)}</small></${tag}>`;
  }).join('') + '</div>';
}
// A progress ring. share is 0 to 1; text goes in the middle.
function ring(share, text) {
  text = String(text);
  const len = 2 * Math.PI * 17, on = Math.min(1, share) * len;
  return `<svg class="ring${share >= 1 ? ' full' : ''}${text.length > 2 ? ' s' : ''}" viewBox="0 0 44 44" aria-hidden="true"><circle class="track" cx="22" cy="22" r="17"/>${share > 0 ? `<circle class="fill" cx="22" cy="22" r="17" stroke-dasharray="${on.toFixed(1)} ${len.toFixed(1)}" transform="rotate(-90 22 22)"/>` : ''}<text x="22" y="27" text-anchor="middle">${esc(text)}</text></svg>`;
}
// A row that opens in place. key and id are the data attribute that the click handler reads; body is a function, called only when open.
const fold = ({ key, id, open, lead = '', title, sub, tail = '', body }) => `<div class="fold${open ? ' open' : ''}"><div class="fh"><button type="button" class="fb" data-${key}="${esc(id)}" aria-expanded="${open}">${lead}<span><b>${esc(title)}</b>${sub || ''}</span></button>${tail}</div>${open ? `<div class="fbody">${body()}</div>` : ''}</div>`;
// Opens or closes such a row and keeps it under your finger, also when a row above it closes.
function toggle(b, key, change) {
  const y = b.getBoundingClientRect().top;
  change(); render();
  const now = document.querySelector(`[data-${key}="${CSS.escape(b.dataset[key])}"]`);
  if (now) scrollBy(0, now.getBoundingClientRect().top - y);
  move(now?.closest('.fold').querySelector('.fbody'), [{ opacity: 0, transform: 'translateY(-8px)' }, { opacity: 1, transform: 'none' }], 220);
}

const weekName = (mon, off) => (off === 0 ? 'This week' : off === 1 ? 'Last week' : `${nice(mon, DM)} – ${nice(add(mon, 6), DM)}`);
function render() {
  const t = today(), mon = monday(S.date), off = Math.round((parse(monday(t)) - parse(mon)) / 6048e5), f = facts(mon), tab = S.tab;
  drawHeader(t, mon);
  document.querySelectorAll('.v').forEach(v => { v.hidden = v.id !== 'v-' + tab; });
  for (const a of [...$('tabs').children, $('gear')]) if (a.hash === '#' + tab) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  const last = tab === 'money' && S.range === 'month' ? S.date.slice(0, 7) === t.slice(0, 7) : off === 0;
  document.querySelectorAll('[data-by="1"]').forEach(b => { b.disabled = last; });
  if (tab === 'today') drawToday(t, off, f);
  if (tab === 'study') drawStudy(f);
  if (tab === 'workout') drawGym(t, mon, off);
  if (tab === 'money') drawMoney(mon, off);
  if (tab === 'progress') drawWeek(mon, off);
  if (tab === 'settings') { html('mine', choices()); drawSync(); }
  if ($('addd').open) preview();
  if ($('studyd').open) drawStudyForm();
  if ($('pickd').open) drawPick();
  tick(); getRates();
}
function drawHeader(t, mon) {
  const tab = S.tab, now = S.date === t, day = tab === 'today', ago = -daysTo(S.date);
  $('title').textContent = !day ? cap(tab) : now ? 'Today' : nice(S.date);
  $('sub').textContent = [day && !now ? (ago === 1 ? 'Yesterday' : `${ago} days ago`) : day || tab === 'workout' ? nice(S.date, { weekday: 'long', day: 'numeric', month: 'long' }) : '', trouble()].filter(Boolean).join(' · ');
  $('now').hidden = now || tab === 'study' || tab === 'settings';
  $('strip').hidden = !day; $('next').disabled = mon === monday(t);
  if (day) html('days', WEEKDAYS.map((n, i) => {
    const k = add(mon, i), habits = S.goals.habits, done = habits.filter(h => S.days[k]?.habits[h.id]).length;
    return `<button type="button" data-day="${k}" ${k > t ? 'disabled' : ''} aria-pressed="${k === S.date}" aria-label="${esc(nice(k))}, ${done} of ${plural(habits.length, 'habit')} done"><span>${n}</span>${ring(done / habits.length, parse(k).getDate())}</button>`;
  }).join(''));
}
function drawToday(t, off, f) {
  const d = S.days[S.date], now = S.date === t;
  $('banner').hidden = !installEvent || !!Store.meta.nobanner; $('welcome').hidden = !Store.meta.welcome;
  if (Store.meta.welcome) html('firsts', choices(true));
  drawHours(); drawTodos();
  $('numbers').hidden = off !== 0 || !(f.logged || f.gym || f.spendN || S.focus || Object.keys(S.days).length);
  drawNumbers(f);
  const days = h => { const n = streak(h.id).now; return n > 1 ? `<small>${n}-day streak</small>` : ''; }, hours = h => (d?.subj[h.id] ? dur(d.subj[h.id]) : 'Time');
  html('habits', S.goals.habits.map(h => `<div class="hab"><button type="button" class="tick" data-h="${esc(h.id)}" aria-pressed="${!!d?.habits[h.id]}"><i></i><span><b>${esc(h.name)}</b>${days(h)}</span></button>${isStudy(h) ? `<button type="button" class="time" data-su="${esc(h.id)}" aria-label="Study time for ${esc(h.name)}${d?.subj[h.id] ? ': ' + hours(h) : ''}">${icon('timer')}${hours(h)}</button>` : ''}</div>`).join(''));
  if (!noteDate) setValue('note', d?.note);
  // What needs you soon: the workout you planned for today, and deadlines within a week.
  const train = now ? plannedOn(t).filter(x => !list(S.gym, g => g.date === t).some(g => sportOf(g) === x.id)) : [], due = now ? openTasks().filter(x => x.due && daysTo(x.due) <= 7) : [];
  $('nextup').hidden = !train.length && !due.length;
  html('soon', train.map(x => `<button type="button" class="wp" data-wo="${t}/${esc(x.id)}">${icon('workout')}<b>${esc(x.name)}</b><span class="when near">Today</span></button>`).join('') + due.slice(0, 4).map(taskRow).join(''));
}
function drawNumbers(f) { // the week in four numbers. Each one opens its page
  const g = S.goals, fo = metric(S.focus, f), e = evaluate(f.mon), more = f.spent - e.p.spent, wait = Math.max(0, e.need - f.logged);
  const tile = (tab, name, big, small) => `<button type="button" class="k" data-tab="${tab}"><span>${name}</span><b>${big}</b>${typeof small === 'number' ? bar(small) : `<small>${esc(small)}</small>`}</button>`;
  $('focus').textContent = fo ? `Focus: ${fo.name}, ${fo.text}` : '';
  html('kpis', tile('progress', 'Score', e.score == null ? '–' : `${e.score}<em> of 100</em>`, e.score == null ? `after ${plural(Math.max(1, wait), 'more day')}` : e.score / 100)
    + tile('study', 'Study', `${dur(f.study)}<em> of ${dur(g.study)}</em>`, f.study / g.study)
    + tile('money', 'Spent', brief(f.spent), !e.p.spendN ? 'so far' : Math.abs(more) < 1 ? 'same as last week' : `${brief(Math.abs(more))} ${more > 0 ? 'more' : 'less'} than last week`)
    + tile('workout', 'Workouts', `${f.gym}<em> of ${esc(gymGoal())}</em>`, f.gym / gymGoal()));
}
// What everybody sets differently, with what it is now. first = the card on a new device.
function choices(first) {
  const g = S.goals, t = termNow(), n = coursesOf(t?.id).length, row = (key, id, name, about) => `<button type="button" class="set" data-${key}="${id}"><span><b>${name}</b><small>${esc(about)}</small></span></button>`;
  return row('form', 'habits', 'Habits', g.habits.map(h => h.name).join(', ')) + row('form', 'plan', 'Workouts and sports', sports().map(x => x.name).join(', ') || 'None yet')
    + (first ? '' : row('form', 'goals', 'Weekly goals', `${dur(g.sleep)} of sleep a night, ${dur(g.study)} of study, ${plural(gymGoal(), 'workout')}`))
    + `<div class="set"><b>Currency</b><select data-main="1" aria-label="Main currency">${Object.entries(CURRENCIES).map(([k, c]) => `<option value="${k}" ${k === mainCur() ? 'selected' : ''}>${c.name}</option>`).join('')}</select></div>`
    + (first && n ? `<div class="set"><span><b>Courses</b><small>${plural(n, 'course')} of semester ${esc(t.name)} ${n === 1 ? 'is' : 'are'} already in here</small></span><button type="button" class="link" data-wipe="1">Remove</button></div>` : row('tab', 'study', 'Courses', n ? `${plural(n, 'course')} in ${t.name}` : 'None yet'));
}

/* ---------- the 24 hours of a day: what you did and when ---------- */
const nowMin = () => minuteOf(Date.now());
const kdot = kind => `<i class="kdot k-${kind}"></i>`;
const times = b => `${clock(b.from)}–${clock(b.to)}`;
const blockRow = b => `<div class="task"><span class="act">${kdot(b.kind)}<span><b>${esc(nameOf(b))}</b><small>${esc([times(b), dur((b.to - b.from) / 60) + (b.z - b.a < b.to - b.from ? `, ${dur((b.z - b.a) / 60)} on this day` : ''), nameOf(b) !== KINDS[b.kind] && KINDS[b.kind], b.rep && rhythm({ rep: b.rep, on: b.date }), S.date === today() && b.a >= nowMin() && 'still to come'].filter(Boolean).join(' · '))}</small></span></span>${b.live ? '<span class="when near">Timer is on</span>' : `<button type="button" class="ed" data-be="${esc(b.id)}/${b.day}" aria-label="Edit ${esc(nameOf(b))}, ${times(b)}">${icon('pen')}</button>`}</div>`;
function barRows(date) { // what is stored, and the study timer while it runs
  const rows = blocksOn(date), t = S.timer, from = t && Math.round((t.start - parse(date)) / 6e4), to = Math.round((Date.now() - parse(date)) / 6e4);
  if (t && t.kind !== 'break' && t.kind !== 'wait' && from < DAY && to > Math.max(0, from)) rows.push({ kind: 'study', sub: t.sub, from, to, a: Math.max(0, from), z: Math.min(DAY, to), live: true });
  return rows.sort((x, y) => x.a - y.a || y.z - x.z);
}
// The line above the bar: the block you point at, else the time.
function drawNow(e) { const key = e?.target.dataset.bl, b = key && findBlock(key); $('hnow').textContent = b ? `${times(b)} ${nameOf(b)}` : S.date === today() ? 'now ' + clock(nowMin()) : nice(S.date); }
function drawHours() {
  const date = S.date, live = date === today(), until = live ? nowMin() : DAY, rows = barRows(date), open = noTime(date), empty = until - covered(rows, until), at = m => (m / DAY * 100).toFixed(2) + '%';
  html('hbar', rows.map(b => { const place = `class="k-${b.kind}" style="left:${at(b.a)};width:${at(b.z - b.a)}"`; return b.live ? `<i ${place}></i>` : `<button type="button" ${place} data-bl="${esc(b.id)}/${b.day}" aria-label="${esc(nameOf(b))}, ${times(b)}"></button>`; }).join('') + (live ? `<span style="left:${at(until)}"></span>` : ''));
  drawNow();
  html('hadd', Object.entries(KINDS).map(([k, n]) => { const m = covered(rows.filter(b => b.kind === k), until); return `<button type="button" data-ak="${k}" aria-label="${n}${m ? ' ' + dur(m / 60) : ''}, ${m && k === 'sleep' ? 'change' : 'add'}">${kdot(k)}<span>${n}</span>${m ? `<b>${dur(m / 60)}</b>` : '<em>+</em>'}</button>`; }).join(''));
  html('hopen', open.length ? '<span class="soft">No time yet:</span>' + open.map((x, i) => `<button type="button" data-nt="${i}">${esc(nameOf(x))} ${dur(x.h)}</button>`).join('') : '');
  html('hlist', rows.length ? fold({ key: 'hl', id: '1', open: shown.list, title: 'What you did', sub: `<small>${rows.length === 1 ? '1 entry' : rows.length + ' entries'}, ${empty ? dur(empty / 60) + ' still empty' : 'nothing empty'}</small>`, body: () => rows.map(blockRow).join('') })
    : `<p class="soft">Tap a colour to add what you did${live ? '' : ' that day'}. Study and workouts fill in by themselves when you use the timer or log a set.</p>`);
  // A block that was not there a moment ago grows in, so you see where it landed.
  const ids = rows.filter(b => b.id).map(b => `${b.id}/${b.day}`);
  if (shown.day === date) for (const id of ids) if (!shown.ids.has(id)) move($('hbar').querySelector(`[data-bl="${CSS.escape(id)}"]`), [{ transform: 'scaleY(0)' }, { transform: 'scaleY(1.12)', offset: 0.6 }, { transform: 'none' }], 450);
  shown.day = date; shown.ids = new Set(ids);
}
const findBlock = key => blocksOn(S.date).find(b => `${b.id}/${b.day}` === key);
// A tap on the bar opens the block under your finger; a short one can be tapped as if it were 16 pixels wide. An empty part starts a new block there.
$('hbar').onclick = e => {
  const own = e.target.closest('[data-bl]')?.dataset.bl, box = $('hbar').getBoundingClientRect(), m = Math.min(DAY - 1, Math.max(0, ((e.clientX - box.left) / box.width) * DAY));
  if (!e.detail) { if (own) openHours(findBlock(own)); return; } // the keyboard has no place on the bar
  const rows = barRows(S.date), far = b => Math.max(b.a - m, m - b.z, 0), [hit] = rows.filter(b => far(b) <= Math.max(0, (8 / box.width) * DAY - (b.z - b.a) / 2)).sort((x, y) => far(x) - far(y) || x.z - x.a - (y.z - y.a));
  if (hit?.live) toast('The timer is still running. It stays on the bar when you stop it.');
  else if (hit) openHours(hit);
  else openFree(m, freeAt(rows, m, S.date === today() ? nowMin() : DAY));
};
$('hbar').onpointerover = e => { if (e.pointerType === 'mouse') drawNow(e); };
$('hbar').onpointerleave = () => drawNow();
$('hbar').addEventListener('focusin', drawNow); $('hbar').addEventListener('focusout', () => drawNow());

const hasNight = day => Object.values(S.blocks).some(b => b.kind === 'sleep' && b.date === day && b.to - b.from >= NAP);
function openFree(m, [from, to]) { // a new block in a free part. Before 7 in the morning that is your sleep
  if (m < 420 && !hasNight(S.date)) { const [a, z] = usualSleep(); openHours({ kind: 'sleep', from: a, to: z, free: [from, to] }); }
  else openHours({ kind: B.kind === 'sleep' ? 'class' : B.kind, from, to, free: [from, to] });
}
// Without a place on the bar: the last hour, or since the last block ended. The night opens again when it is there already.
function addHours(kind) {
  const rows = barRows(S.date), night = kind === 'sleep' && rows.find(b => b.kind === 'sleep' && b.day === S.date && b.to - b.from >= NAP), to = nowMin();
  if (night) return openHours(night);
  const free = S.date !== today() ? freeAt(rows, 720) : [Math.max(0, to - 60, ...rows.filter(b => b.z < to).map(b => b.z)), to];
  if (!kind) return openFree(720, free);
  const [from, end] = kind === 'sleep' ? usualSleep() : free;
  return openHours({ kind, from, to: end, free });
}
function placeHours(x) { // gives hours that you logged before a time of day
  const to = x.kind === 'sleep' ? usualSleep()[1] : S.date === today() ? nowMin() : 1200;
  openHours({ ...x, from: x.kind === 'sleep' ? to - Math.round(x.h * 60) : Math.max(0, to - Math.round(x.h * 60)), to, place: true });
}
/* The form. B = { id, day, kind, rep, place, free }: free holds the times of the empty part, until you change them yourself. */
const loose = kind => kind === 'class' || kind === 'meal' || kind === 'other'; // these have a name of their own and can repeat; the others count hours of one day
const setTimes = (from, to) => { $('hfrom').value = clock(from); $('hto').value = clock(to); };
function openHours(b) { // one from the bar, or what a new one starts with
  B = { id: b.id || null, day: b.day || S.date, kind: b.kind, rep: b.rep || '', place: !!b.place, free: b.free || null };
  setTimes(b.from, b.to); $('hnote').value = loose(b.kind) ? b.note || '' : '';
  drawWhat(b.kind === 'gym' ? b.sport : b.sub); drawHourForm(); openForm('hourd');
}
// What can have hours of study: habits, then the courses of this semester that have no habit of the same name.
function subjects(id) {
  const rows = [...S.goals.habits.filter(isStudy), ...coursesOf(termNow()?.id).filter(c => !habitOf(c.id))].map(x => [x.id, x.name]);
  if (id && !rows.some(x => x[0] === id)) rows.push([id, subject(id)]); // from another semester
  return [...rows, ['', 'Other study']];
}
const lastSubject = () => { const rows = subjects(), id = list(S.blocks, b => b.kind === 'study')[0]?.sub; return rows.some(x => x[0] === id) ? id : rows[0][0]; };
const nameOfSport = id => sportBy(id)?.name || list(S.gym, g => sportOf(g) === id)[0]?.type || 'Other';
const sportRows = (...ids) => [...new Set([...sports().map(x => x.id), ...ids.filter(Boolean)])].map(id => [id, nameOfSport(id)]); // your list, and these even when they are off it
function drawWhat(value) { // the subject of study, or which workout
  const gym = B.kind === 'gym', next = gym ? value || nextSport(B.day).id : value ?? (B.id || B.place ? '' : lastSubject());
  $('hwhatn').textContent = gym ? 'Workout' : 'Subject';
  html('hwhat', options(gym ? sportRows(next) : subjects(next)));
  $('hwhat').value = next;
}
function drawHourForm() {
  const { id, day, kind, rep } = B, old = S.blocks[id], later = !!old?.rep && old.date !== day, that = day === today() ? '' : ', ' + nice(day, DM);
  $('hourh').textContent = (id ? 'Edit' : 'What did you do?') + that;
  $('hkinds').hidden = !!S.gym[id];
  html('hkinds', Object.entries(KINDS).map(([k, n]) => `<button type="button" data-hk="${k}" class="${k === kind ? 'on' : ''}" aria-pressed="${k === kind}">${kdot(k)}${n}</button>`).join(''));
  $('hwhatl').hidden = kind !== 'study' && kind !== 'gym'; $('hnotel').hidden = $('hrepw').hidden = !loose(kind);
  const names = kind === 'class' ? coursesOf(termNow()?.id).map(c => c.name) : kind === 'meal' ? ['Breakfast', 'Lunch', 'Dinner', 'Snack'] : [];
  html('hnames', [...new Set([...names, ...list(S.blocks, b => b.kind === kind && b.note).map(b => b.note)])].slice(0, 40).map(n => `<option value="${esc(n)}">`).join(''));
  chips('hreps', [['', 'Once'], ['day', 'Every day'], ['week', 'Every ' + nice(day, { weekday: 'long' })]], 'hr', rep);
  $('hall').hidden = !old?.rep; $('hall').textContent = later ? 'Changes count from this day on. The days before stay as they are.' : 'Changes count for every day it repeats.';
  $('hskip').hidden = !old?.rep; $('hdel').hidden = !id || (S.gym[id] && S.gym[id].from == null);
  $('hdel').textContent = S.gym[id] ? 'Take off the bar' : later ? 'Stop from this day on' : old?.rep ? 'Delete all days' : 'Delete';
  drawSum();
}
function formBlock() {
  const [from, to] = [$('hfrom').value, $('hto').value].map(v => { const [h, m] = v.split(':').map(Number); return h * 60 + m; }), { kind } = B, what = $('hwhat').value;
  if (Number.isNaN(from) || Number.isNaN(to)) return null;
  const b = { kind, ...spanOf(kind, B.day, from, to), sub: kind === 'study' ? what || null : null, note: kind === 'gym' ? nameOfSport(what) : loose(kind) ? $('hnote').value.trim() : '', ...(kind === 'gym' && { sport: what }), rep: loose(kind) ? B.rep : '' }, old = S.blocks[B.id];
  return { ...b, off: old?.off, end: b.rep ? old?.end || (kind === 'class' ? lastClass(b.date) : null) : null };
}
function drawSum() { // how long it is and where it lands, so a wrong time shows before you save
  const b = formBlock(), wrong = b && wrongTime(b);
  $('hsum').textContent = !b ? '' : wrong || [dur((b.to - b.from) / 60), b.from < 0 || b.date < B.day ? 'from the evening before' : b.to > DAY ? 'until the next day' : '', b.end && `every week until ${nice(b.end, DM)}`].filter(Boolean).join(', ');
  $('hsum').classList.toggle('bad', !!wrong);
}
$('hfrom').oninput = $('hto').oninput = () => { B.free = null; drawSum(); };
function pickKind(kind) {
  if (B.free) setTimes(...(kind === 'sleep' && !hasNight(B.day) ? usualSleep() : B.free));
  B.kind = kind; drawWhat(); drawHourForm();
}
$('hourf').onsubmit = async e => {
  e.preventDefault();
  const b = formBlock(), old = S.blocks[B.id], wrong = wrongTime(b), d = draft();
  if (wrong) return say(wrong, 1);
  if (old?.rep && old.date !== B.day) { d.set(docKey('blocks', old.id), { ...plainDoc('blocks', old.id), end: add(B.day, -1) }); putBlock(d, null, b); } // the days before keep the old one
  else putBlock(d, B.id, b, B.place);
  if (await saveAll(d.values, label({ k: 'block', ...b }) + ' saved')) $('hourd').close();
  return undefined;
};
$('hskip').onclick = async () => { const b = plainDoc('blocks', B.id); if (await saveDocs([['blocks', B.id, { ...b, off: { ...b.off, [B.day]: true } }]], 'Left out on this day.')) $('hourd').close(); };
$('hdel').onclick = async () => {
  const { id, day } = B, old = S.blocks[id], later = !!old?.rep && old.date !== day, d = draft();
  if (S.gym[id]) d.set(docKey('gym', id), { ...plainDoc('gym', id), from: null });
  else if (later) d.set(docKey('blocks', id), { ...plainDoc('blocks', id), end: add(day, -1) });
  else { d.set(docKey('blocks', id), null); countHours(d, old, -1); }
  if (await saveAll(d.values, S.gym[id] ? 'Off the bar. The workout itself stays.' : later ? 'It stops here. The days before stay.' : 'Deleted.')) $('hourd').close();
};

/* ---------- to-do: what you want to get done besides study ---------- */
// The small line says what the list does not show by itself: that it waited, comes later or comes back.
function todoRow(x) {
  const on = !!x.log?.[S.date], late = !on && x.day < S.date && x.rep !== 'day', later = !on && x.day > S.date;
  const about = [late && 'From ' + (x.day === add(today(), -1) ? 'yesterday' : nice(x.day)), later && (daysTo(x.day) === 1 ? 'Tomorrow' : nice(x.day)), rhythm(x)].filter(Boolean).join(' · ');
  return `<div class="task${on ? ' done' : ''}"><button type="button" class="tick" data-to="${esc(x.id)}" aria-pressed="${on}"><i></i><span><b>${esc(x.title)}</b>${about && `<small>${esc(about)}</small>`}</span></button>${pen('oe', x.id, x.title)}</div>`;
}
function drawTodos() {
  const now = todosOn(S.date).map(x => x.id), next = S.date === today() ? todosAfter(S.date) : [];
  if (D.day !== S.date) { D.day = S.date; D.ids = now; }
  D.ids = [...D.ids.filter(id => now.includes(id)), ...now.filter(id => !D.ids.includes(id))]; // a row keeps its place while the tab is open, so a tick does not make the list jump
  const rows = D.ids.map(id => S.todos[id]);
  $('todon').textContent = rows.length ? `${rows.filter(x => x.log?.[S.date]).length} of ${rows.length} done` : '';
  html('todos', rows.map(todoRow).join('') || `<p class="soft">${next.length ? 'Nothing left for today.' : 'What do you want to get done besides study?'}</p>`);
  html('later', next.length ? fold({ key: 'lt', id: '1', open: D.later, title: `Later (${next.length})`, sub: `<small>${esc(next[0].title)}: ${countdown(next[0].day).toLowerCase()}</small>`, body: () => next.map(todoRow).join('') }) : '');
}
$('todof').onsubmit = async e => {
  e.preventDefault();
  const typed = $('todonew').value, { title, day, rep } = readTodo(typed), plan = day || S.date, id = uid(), x = newTodo(title, plan, rep);
  if (!title) return;
  $('todonew').value = ''; // and the field keeps the focus, for the next one
  if (!await (plan > S.date ? saveDocs([['todos', id, x]], `Planned for ${nice(plan)}.`) : saveDoc('todos', id, x))) $('todonew').value = typed;
};
const drawRepeat = () => chips('oreps', Object.entries(REPEAT), 'tr', D.rep);
function openTodo(x) { // without x: a new one
  D.id = x?.id || null; D.rep = x?.rep || ''; $('todoeh').textContent = x ? 'Edit to-do' : 'Add to-do'; $('odel').hidden = !x;
  $('otitle').value = x?.title || ''; $('oday').value = x ? x.day || x.on : S.date; drawRepeat(); openForm('todod', !x && 'otitle');
}
$('todoef').onsubmit = async e => {
  e.preventDefault();
  const title = $('otitle').value.trim(), date = $('oday').value, { rep } = D;
  if (!title) return;
  if (!D.id) { if (await saveDocs([['todos', uid(), newTodo(title, date, rep)]], date > today() ? `Planned for ${nice(date)}.` : 'To-do added.')) $('todod').close(); return; }
  const { id, ...x } = S.todos[D.id], moved = date !== (x.day || x.on);
  // Another date plans it again. A finished one comes back when you let it repeat.
  const day = moved ? date : x.day || nextDay(rep, date, Object.keys(x.log).sort().pop());
  if (await saveDocs([['todos', id, { ...x, title, day, on: moved || rep !== x.rep ? date : x.on, rep }]], 'Saved.')) $('todod').close();
};
$('odel').onclick = async () => { if (await saveDocs([['todos', D.id, null]], 'Deleted.')) $('todod').close(); };

/* ---------- study: every course holds its own exams and tasks ---------- */
const urgent = t => (isDone(t) || !t.due || daysTo(t.due) > 2 ? '' : daysTo(t.due) < 0 ? ' late' : ' near');
// In "Coming up": the nearest deadlines of all courses, with the days that are left.
const taskRow = t => `<div class="task"><button type="button" class="tick" data-tk="${esc(t.id)}" aria-pressed="false"><i></i><span><b>${esc(t.title)}</b><small>${[S.courses[t.course]?.name, nice(t.due)].filter(Boolean).map(esc).join(' · ')}</small></span></button><span class="when${urgent(t)}">${countdown(t.due)}</span>${pen('te', t.id, t.title)}</div>`;
// Inside a course. An exam whose day has passed is done by itself, so its circle cannot be tapped.
const itemRow = t => {
  const when = t.done ? `Done ${nice(t.done, DM)}` : isDone(t) ? `Was on ${nice(t.due, DM)}` : t.due ? `${nice(t.due)}, ${countdown(t.due).toLowerCase()}` : 'No date';
  return `<div class="task${isDone(t) ? ' done' : ''}"><button type="button" class="tick" data-tk="${esc(t.id)}" aria-pressed="${isDone(t)}" ${isDone(t) && !t.done ? 'disabled' : ''}><i></i><span><b>${esc(t.title)}</b><small class="when${urgent(t)}">${esc(when)}</small></span></button>${pen('te', t.id, t.title)}</div>`;
};
// One course: closed it shows what comes next, open it shows everything in it. Without a course: what belongs to none.
function courseRow(c, f) {
  const id = c?.id || '', x = itemsOf(id), [next] = x.open, hours = sum(f.subj.filter(s => s.id === id || (c && s.id === habitOf(id)?.id)), s => s.h), about = [c?.ilearn !== c?.name && c?.ilearn, c?.teacher, c?.pct != null && `iLearn ${c.pct}%`].filter(Boolean).map(esc).join(' · ');
  const part = type => {
    const rows = x.open.filter(t => (t.type === 'Exam') === (type === 'exam'));
    return `<div class="row part"><h3>${cap(type)}s</h3><button type="button" class="link" data-ta="${cap(type)}" data-of="${esc(id)}">Add ${type}</button></div>${rows.map(itemRow).join('') || `<p class="soft">No ${x.done.some(t => (t.type === 'Exam') === (type === 'exam')) ? 'open ' : ''}${type}s${x.total ? '' : ' yet'}.</p>`}`;
  };
  return fold({ key: 'co', id, open: T.open === id, lead: ring(x.total ? x.done.length / x.total : 0, x.total ? `${x.done.length}/${x.total}` : ''), title: c?.name || 'Other exams and tasks',
    sub: next ? `<small class="when${urgent(next)}">${esc(next.title)}: ${countdown(next.due).toLowerCase()}</small>` : x.total ? '<small>All done</small>' : '',
    body: () => (about ? `<p class="soft">${about}</p>` : '') + part('exam') + part('task')
      + (x.done.length ? `<button type="button" class="link part" data-dn="1" aria-expanded="${T.done}">${T.done ? 'Hide' : 'Show'} ${x.done.length} done</button>${T.done ? x.done.map(itemRow).join('') : ''}` : '')
      + (c ? `<p class="soft part">${hours ? `${dur(hours)} of study` : 'No study time'} this week</p><div class="chips part"><button type="button" class="time" data-su="${esc(id)}">${icon('timer')}Study now</button><button type="button" data-ce="${esc(id)}">Edit course</button></div>` : '') });
}
// The order stays while the tab is open, so a row does not jump away after a tick.
function courseOrder(term) {
  const now = byNeed(term);
  if (T.order?.term !== term) T.order = { term, ids: now };
  return [...T.order.ids.filter(id => now.includes(id)), ...now.filter(id => !T.order.ids.includes(id))];
}
function drawStudy(f) {
  const due = openTasks(), near = due.filter(t => t.due).slice(0, 6), t = termNow(), sem = semester(t), many = terms().length > 1, g = S.goals;
  html('due', near.map(taskRow).join('') + (due.length > near.length ? `<p class="soft part">${near.length ? 'And ' : ''}${due.length - near.length} ${near.length ? 'more ' : ''}without a near date. You find them in their course.</p>` : near.length ? '' : '<p class="soft">Nothing yet. Add an exam or a task, and it counts down here.</p>'));
  $('cterms').hidden = !many; chips('cterms', terms().map(x => [x.id, x.name]), 'term', t?.id);
  $('cweek').hidden = !t; $('cweek').textContent = !sem ? 'Set the first day of class' : cap(many ? sem.text : `${t.name}, ${sem.text}`);
  html('cbar', sem ? bar(sem.share) : '');
  const ids = courseOrder(t?.id ?? null).filter(id => id || itemsOf('').total);
  $('chint').hidden = !ids.length || ids.some(id => itemsOf(id).total);
  html('clist', ids.map(id => courseRow(S.courses[id], f)).join('') || '<p class="soft">No courses yet. Add one, or import them from iLearn.</p>');

  const rows = f.subj.filter(x => x.h > 0).sort((a, b) => b.h - a.h), rest = tidy(f.study - sum(rows, x => x.h));
  $('stotal').textContent = `${dur(f.study)} of ${dur(g.study)}`;
  html('stime', bar(f.study / g.study) + [...rows, ...(rest > 0 ? [{ name: 'Other study', h: rest }] : [])].map(x => `<div class="cat"><div class="row"><span>${esc(x.name)}</span><b>${dur(x.h)}</b></div>${bar(x.h / Math.max(rest, rows[0]?.h || 0))}</div>`).join(''));
}
// One form for all study time: a timer for now, or hours that you did already.
function openStudy(id) { U = id ? habitOf(id)?.id || id : lastSubject(); drawStudyForm(); openForm('studyd'); }
function drawStudyForm() {
  const d = S.days[S.date], h = (U ? d?.subj[U] : d?.rest) || 0, now = S.date === today(), mode = Store.meta.tmode || 'free', [work, pause] = mode.split('/'), on = S.timer && S.timer.kind !== 'break' && S.timer.kind !== 'wait' && (S.timer.sub || '') === U;
  html('ssub', options(subjects(U))); $('ssub').value = U;
  $('stimer').hidden = !now;
  chips('tmode', [['free', 'Free'], ['25/5', '25 + 5'], ['50/10', '50 + 10']], 'tmode', mode);
  $('tabout').textContent = pause ? `Pomodoro: ${work} minutes of work, then a break of ${pause}, and again.` : 'Runs until you stop it.';
  $('sstart').textContent = on ? 'Timer is on' : 'Start timer'; $('sstart').disabled = !!on;
  $('swhen').textContent = now ? 'Studied today' : `Studied on ${nice(S.date)}`;
  html('sstep', `<button type="button" data-step="${esc(U || 'rest')}" data-d="-.5" aria-label="30 minutes less" ${h ? '' : 'disabled'}>−</button><output>${dur(h)}</output><button type="button" data-step="${esc(U || 'rest')}" data-d=".5" aria-label="30 minutes more">+</button>`);
}
$('ssub').onchange = e => { U = e.target.value; drawStudyForm(); };
$('sstart').onclick = () => { $('studyd').close(); startTimer(U); };

/* ---------- the forms of the study screen ---------- */
function drawTaskForm() { $('taskh').textContent = `${T.id ? 'Edit' : 'Add'} ${T.type.toLowerCase()}`; $('ttitle').placeholder = T.type === 'Exam' ? 'Midterm' : 'Homework 3'; $('tdel').hidden = !T.id; chips('ttypes', [['Exam', 'Exam'], ['Task', 'Task']], 'tt', T.type); }
function openTask(t) { // a stored one, or { type, course } for a new one
  const own = S.courses[t.course], rows = coursesOf(termNow()?.id);
  if (own && !rows.includes(own)) rows.push(own); // from another semester
  Object.assign(T, { type: t.type, id: t.id || null });
  html('tcourse', options([['', 'No course'], ...rows.map(c => [c.id, c.name]), ['todo', 'Not study: put it in To-do']]));
  $('tcourse').value = own ? own.id : ''; $('ttitle').value = t.title || ''; $('tdue').value = t.due || '';
  drawTaskForm(); openForm('taskd', !t.id && 'ttitle');
}
$('taskf').onsubmit = async e => {
  e.preventDefault();
  const id = T.id || uid(), old = S.tasks[id], title = $('ttitle').value.trim(), course = $('tcourse').value || null, due = $('tdue').value || null;
  if (!title) return;
  if (course === 'todo') {
    const day = due || today(), x = newTodo(title, day);
    if (await saveDocs([...(old ? [['tasks', id, null]] : []), ['todos', uid(), old?.done ? { ...x, day: null, log: { [old.done]: day } } : x]], 'It is in your to-do list on Today.')) $('taskd').close();
    return;
  }
  if (!await saveDocs([['tasks', id, { title, type: T.type, due, course, done: old?.done || null, at: old?.at || Date.now() }]], old ? 'Saved.' : T.type + ' added.')) return;
  $('taskd').close(); T.order = null; render();
};
$('tdel').onclick = async () => { if (await saveDocs([['tasks', T.id, null]], 'Deleted.')) $('taskd').close(); };

function openCourse(id) {
  const c = S.courses[id]; C = c ? id : null;
  for (const [i, v] of [['cname', c?.name], ['cilearn', c?.ilearn], ['cteacher', c?.teacher], ['cterm', (c ? S.terms[c.term] : termNow())?.name]]) $(i).value = v ?? '';
  html('termnames', terms().map(x => `<option value="${esc(x.name)}">`).join(''));
  $('courseh').textContent = c ? 'Edit course' : 'Add a course'; $('cdel').hidden = !c; openForm('coursed');
}
$('coursef').onsubmit = async e => {
  e.preventDefault();
  const old = S.courses[C], id = C || uid(), name = $('cname').value.trim(), termName = $('cterm').value.trim() || termNow()?.name || 'This semester', term = slug(termName);
  if (!name) return;
  const rows = [['courses', id, { name, ilearn: $('cilearn').value.trim(), teacher: $('cteacher').value.trim(), term, pct: old?.pct ?? null, at: old?.at || Date.now() }]];
  if (!S.terms[term]) rows.push(['terms', term, { name: termName, start: null, weeks: 16 }]);
  if (!await saveDocs(rows, 'Course saved.')) return;
  $('coursed').close(); S.term = term; T.order = null; if (!old) T.open = id; render();
  if (!old) document.querySelector(`[data-co="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'center' });
};
$('cdel').onclick = async () => { if (await saveDocs([['courses', C, null]], 'Course deleted.')) $('coursed').close(); };
$('cadd').onclick = () => openCourse(null);
$('cweek').onclick = () => { const t = termNow(); $('termh').textContent = 'Semester ' + t.name; $('tstart').value = t.start || ''; $('tweeks').value = t.weeks; openForm('termd'); };
$('termf').onsubmit = async e => { e.preventDefault(); const t = termNow(); if (await saveDocs([['terms', t.id, { name: t.name, start: $('tstart').value || null, weeks: +$('tweeks').value }]], 'Semester saved.')) $('termd').close(); };

async function importCourses(answer) {
  let plan;
  try { plan = planCourses(readCourses(answer)); } catch (x) { say(x.message, 1); return false; }
  const { rows, count: n } = plan, parts = [n.courses && plural(n.courses, 'new course'), n.tasks && plural(n.tasks, 'new deadline'), n.updated && `${n.updated} updated`].filter(Boolean);
  if (rows.length && !await saveDocs(rows, parts.length ? cap(parts.join(', ')) + '.' : 'Semester saved.')) return false;
  if (!rows.length) toast('Everything in there is already here.');
  $('impd').close(); T.order = null; render();
  return true;
}
$('cimp').onclick = () => { $('cask').textContent = 'Copy request for Claude'; openForm('impd'); };
$('impf').onsubmit = async e => { e.preventDefault(); if (await importCourses($('imp').value)) $('imp').value = ''; };
$('cfile').onclick = () => $('file').click();
$('cask').onclick = async () => { await copyText(askCourses()); $('cask').textContent = 'Copied. Paste it into a chat with Claude.'; };
async function copyText(t) {
  try { await navigator.clipboard.writeText(t); } catch { const a = document.createElement('textarea'); a.value = t; (document.querySelector('dialog[open]') || document.body).append(a); a.select(); document.execCommand('copy'); a.remove(); }
}
// Adds the courses of courses.js that this device does not know yet. Runs again after a sync, which can bring the same course from another device.
const addStart = () => Store.merge(planStart(START_COURSES, (coll, id) => Store.cells.get(docKey(coll, id))).map(([coll, id, doc, t]) => [docKey(coll, id), doc, t]), 1).catch(() => {});

/* ---------- workouts: choose one, log its sets. An exercise is added once ---------- */
const onDay = () => list(S.gym, g => g.date === S.date);
const sportNow = () => { const g = S.gym[G.id] || (!G.sport && onDay()[0]); return g ? sportOf(g) : G.sport || nextSport(S.date).id; };
const workout = () => S.gym[G.id] || onDay().find(g => sportOf(g) === sportNow()) || null; // the one you are in, on the chosen day
const hasSets = id => sportBy(id)?.sets ?? exercisesOf(id).length > 0;
const setsNow = name => (workout()?.ex || []).filter(x => sameName(x.name, name)).flatMap(setsOf);
const lastSets = name => lastTime(name, S.date, workout()?.id);
const usualMins = id => list(S.gym, g => sportOf(g) === id)[0]?.mins || 60;
// Stores a change to this workout. The first set, or its minutes, creates it.
function saveWorkout(change, message) {
  const w = workout(), id = w?.id || uid(), sport = sportNow();
  G.id = id;
  return saveDocs([['gym', id, { ...(w ? plainDoc('gym', id) : { date: S.date, type: nameOfSport(sport), sport, mins: usualMins(sport), note: '', ex: [], at: Date.now() }), ...change }]], message);
}
function openExercise(name) { // the next set starts as a copy of your last one
  const s = setsNow(name).pop() || lastSets(name)?.sets[0];
  Object.assign(G, { open: name, set: null, kg: s?.kg ?? '', reps: s?.reps ?? '' });
}
function saveSet(remove) {
  const kg = +G.kg || null, reps = Math.round(+G.reps) || null, sets = setsNow(G.open), n = G.set ?? sets.length;
  if (!remove && !(reps > 0)) return say('Type how many reps you did.', 1);
  say('');
  if (remove) sets.splice(n, 1); else sets[n] = { kg, reps };
  const others = (workout()?.ex || []).filter(x => !sameName(x.name, G.open)), old = (workout()?.ex || []).findIndex(x => sameName(x.name, G.open));
  if (sets.length) others.splice(old < 0 ? others.length : old, 0, withSets(G.open, sets));
  // The first set of today gives the workout its start, for the 24-hour bar. A set after its end makes it longer, unless you add it much later.
  const w = workout(), live = !remove && G.set == null && S.date === today(), over = live && w?.from != null ? nowMin() - w.from - w.mins : 0;
  const time = live && w?.from == null && !w?.ex?.length ? { from: nowMin() } : over > 0 && over <= 30 ? { mins: w.mins + over } : {};
  G.set = null;
  return saveWorkout({ ex: others, ...time }, remove ? 'Set removed.' : `Set ${n + 1} saved: ${setText([{ kg, reps }])}`);
}
function drawGym(t, mon, off) {
  const id = sportNow(), w = workout(), sets = hasSets(id) || !!w?.ex?.length, names = exercisesOf(id), done = onDay().map(sportOf);
  for (const x of w?.ex || []) if (!names.some(n => sameName(n, x.name))) names.push(x.name);
  if (sets && G.open == null) openExercise(names.find(n => !setsNow(n).length) || '');
  if (!sets && G.mins == null) G.mins = usualMins(id);
  html('gtypes', sportRows(...done, id).map(([v, n]) => `<button type="button" data-g="${esc(v)}" class="${v === id ? 'on' : ''}" aria-pressed="${v === id}">${done.includes(v) ? '✓ ' : ''}${esc(n)}</button>`).join('') + '<button type="button" class="more" data-form="plan" data-new="1">+ Add</button>');
  html('exs', sets ? names.map(exerciseRow).join('') || '<p class="soft">Choose your exercises once. They stay here, and after that you only log sets.</p>' : '');
  $('exadd').hidden = !sets; $('exadd').classList.toggle('go', !names.length);
  $('minsf').hidden = sets || !!w;
  html('minsf', number('mins', 'Minutes', 15, G.mins) + '<button class="go">Save</button>');
  html('gfoot', w ? `<span class="soft">✓ Saved, ${esc(w.mins)} minutes${w.note ? ' · ' + esc(w.note) : ''}</span><button type="button" class="link" data-gd="1">Details</button>` : sets ? '<span class="soft">No sets to log?</span><button type="button" class="link" data-gd="1">Log only the time</button>' : '');
  $('planh').textContent = weekName(mon, off);
  html('plan', weekPlan(mon).filter(x => x.gym || !off).map(x => planRow(x, t)).join('') || `<p class="soft">${off ? 'No workouts in this week.' : 'No plan yet. Choose the days you train, and your week shows here.'}</p>`);
  drawProgress();
}
function planRow({ date, id, name, gym }, t) { // one line of the week: what you did, or what you planned
  const n = gym?.ex?.length, about = gym ? `✓ ${gym.mins} min${n ? ', ' + plural(n, 'exercise') : ''}` : date === t ? 'Today' : date > t ? 'Planned' : 'Not logged';
  const inside = `<span class="dn">${WEEKDAYS[weekday(date)]}</span><b>${esc(name)}</b><span class="when${gym || date !== t ? '' : ' near'}">${esc(about)}</span>`;
  return date > t ? `<div class="wp">${inside}</div>` : `<button type="button" class="wp" data-wo="${esc(gym ? gym.id : `${date}/${id}`)}">${inside}</button>`;
}
const number = (field, label, by, value) => `<div class="num"><span>${label}</span><button type="button" class="ic" data-gn="${field}" data-d="${-by}" aria-label="Less ${label}">−</button><input type="number" inputmode="decimal" min="0" step="any" data-gf="${field}" value="${esc(value)}" aria-label="${label}"><button type="button" class="ic" data-gn="${field}" data-d="${by}" aria-label="More ${label}">+</button></div>`;
function exerciseRow(name) {
  const now = setsNow(name), last = lastSets(name), open = !!G.open && sameName(G.open, name), n = (G.set ?? now.length) + 1;
  return fold({ key: 'xo', id: name, open, title: name, lead: ring(last ? now.length / last.sets.length : now.length ? 1 : 0, last ? `${now.length}/${last.sets.length}` : now.length),
    sub: `<small>${now.length ? esc(setText(now)) : last && !open ? 'Last time: ' + esc(setText(last.sets)) : 'No sets yet'}</small>`,
    tail: pen('xe', name, name),
    body: () => (last ? `<p class="soft">Last time, ${esc(nice(last.date))}: ${esc(setText(last.sets))}</p>` : '')
      + `<form class="setf">${number('kg', 'kg', 2.5, G.kg)}${number('reps', 'reps', 1, G.reps)}<button class="go">${G.set == null ? 'Add' : 'Save'} set ${n}</button>${G.set == null ? '' : '<button type="button" data-gx="1">Remove this set</button>'}</form>`
      + (now.length ? `<div class="rest"><span class="soft">Rest</span>${[[60, '1:00'], [90, '1:30'], [120, '2:00'], [180, '3:00']].map(([s, t]) => `<button type="button" data-rest="${s}" class="${rest?.total === s ? 'on' : ''}" aria-pressed="${rest?.total === s}">${t}</button>`).join('')}</div>` : '')
      + (now.length ? `<div class="chips sets">${now.map((s, i) => `<button type="button" data-gs="${i}" class="${G.set === i ? 'on' : ''}" aria-pressed="${G.set === i}" aria-label="Change set ${i + 1}: ${esc(setText([s]))}"><small>${i + 1}</small> ${esc(setText([s]))}</button>`).join('')}</div>` : '') }); // below the button, so the button does not move when a set is added
}
for (const id of ['exs', 'minsf']) {
  $(id).addEventListener('focusin', e => { if (e.target.dataset.gf) e.target.select(); }); // the next key replaces the number
  $(id).oninput = e => { const f = e.target.dataset.gf; if (f) G[f] = e.target.value; };
}
$('exs').onsubmit = e => { e.preventDefault(); if (!matchMedia('(hover:hover)').matches) document.activeElement?.blur(); saveSet(); }; // blur closes the phone keyboard
$('minsf').onsubmit = e => { e.preventDefault(); const mins = Math.round(+G.mins); if (mins > 0 && mins <= 600) { say(''); saveWorkout({ mins }, nameOfSport(sportNow()) + ' saved.'); } else say('Type the minutes, from 1 to 600.', 1); };

/* The picker: tap an exercise to put it on the list of this workout, tap it again to take it off. */
const listNow = (id, names, off) => saveDoc('plans', id, { list: names, off });
function openPick() { K = { sport: sportNow(), group: groupsFor(nameOfSport(sportNow()))[0] }; $('pkq').value = ''; drawPick(); openForm('pickd'); $('pkl').scrollTop = 0; G.open = null; }
function drawPick() {
  const name = nameOfSport(K.sport), typed = $('pkq').value.trim(), have = exercisesOf(K.sport), found = findExercises(typed, K.group), groups = [...groupsFor(name), ...(findExercises('', 'Yours').length ? ['Yours'] : [])];
  const row = (n, on, text) => `<button type="button" class="pk" data-px="${esc(n)}" aria-pressed="${on}"><b>${esc(text || n)}</b><i>${on ? '✓' : '+'}</i></button>`;
  $('pickh').textContent = 'Exercises for ' + name;
  chips('pkg', groups.map(g => [g, g]), 'pg', typed ? null : K.group);
  html('pkl', (typed && !found.some(n => sameName(n, typed)) ? row(cap(typed), have.some(x => sameName(x, typed)), `Add "${cap(typed)}"`) : '') + found.map(n => row(n, have.some(x => sameName(x, n)))).join(''));
  $('pkdone').textContent = have.length ? `Done, ${plural(have.length, 'exercise')}` : 'Done';
}
$('pkq').oninput = drawPick;
$('pkq').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); $('pkl').querySelector('.pk')?.click(); } };
async function pick(name) {
  const have = exercisesOf(K.sport), off = (S.plans[K.sport]?.off || []).filter(n => !sameName(n, name)), on = have.some(n => sameName(n, name));
  if (await listNow(K.sport, on ? have.filter(n => !sameName(n, name)) : [...have, name], on ? [...off, name] : off) && $('pkq').value) { $('pkq').value = ''; drawPick(); }
}
$('exadd').onclick = openPick;

/* The plan: your own list of workouts and sports, each with its days. */
function openPlan(fresh) { W = sports().map(({ id, name, sets, days, at }) => ({ id, name, sets: !!sets, days: [...(days || [])], at })); if (fresh) addSport(); else drawPlan(); openForm('pland'); if (fresh) $('planl').querySelector('.wk:last-child input').focus(); }
function addSport() { W.push({ id: null, name: '', sets: true, days: [] }); drawPlan(); }
const drawPlan = () => { $('planl').innerHTML = W.map((w, i) => `<div class="wk"><div class="hr"><input data-wn="${i}" maxlength="30" value="${esc(w.name)}" placeholder="Yoga" aria-label="Name of the workout"><button type="button" class="x" data-wx="${i}" aria-label="Remove ${esc(w.name || 'workout')}">×</button></div>
<div class="days">${WEEKDAYS.map((d, n) => `<button type="button" data-wd="${i}/${n}" class="${w.days.includes(n) ? 'on' : ''}" aria-pressed="${w.days.includes(n)}">${d}</button>`).join('')}</div>
<label class="check"><input type="checkbox" data-ws="${i}" ${w.sets ? 'checked' : ''}>Log exercises with sets and reps</label></div>`).join(''); };
$('planl').oninput = e => {
  const { wn, ws } = e.target.dataset;
  if (ws != null) Object.assign(W[ws], { sets: e.target.checked, sure: true });
  if (wn != null) { W[wn].name = e.target.value; if (!W[wn].id && !W[wn].sure) $('planl').querySelector(`[data-ws="${wn}"]`).checked = W[wn].sets = !noSets(e.target.value); } // running has no sets, a push day has
};
$('wadd').onclick = () => { if (W.length >= 20) return say('20 workouts is the most this can show.', 1); addSport(); return $('planl').querySelector('.wk:last-child input').focus(); };
$('planf').onsubmit = async e => {
  e.preventDefault();
  const rows = [], used = new Set(W.map(w => w.id)), keep = W.map(w => ({ ...w, name: w.name.trim() })).filter(w => w.name);
  if (!keep.length) return say('Add at least one workout.', 1);
  if (new Set(keep.map(w => w.name.toLowerCase())).size < keep.length) return say('Two workouts have the same name.', 1);
  keep.forEach((w, i) => {
    let id = w.id || slug(w.name) || uid(); // a name you removed before comes back with its history
    for (let n = 2; !w.id && used.has(id); n++) id = `${slug(w.name)}-${n}`;
    used.add(id);
    const doc = { name: w.name, sets: w.sets, days: [...w.days].sort(), at: w.at || Date.now() + i }, was = sportBy(id);
    if (!was || was.gone || was.name !== doc.name || !!was.sets !== doc.sets || (was.days || []).join() !== doc.days.join()) rows.push(['sports', id, doc]);
  });
  for (const x of sports()) if (!keep.some(w => w.id === x.id)) rows.push(['sports', x.id, { name: x.name, sets: !!x.sets, days: [], at: x.at || 0, gone: true }]);
  if (rows.length && !await saveDocs(rows, 'Plan saved.')) return undefined;
  $('pland').close(); G = { ...NO_SET }; render();
  return undefined;
};
let renaming = '';
$('exnamef').onsubmit = async e => { // a new name also changes the workouts you logged, so the progress stays in one place
  e.preventDefault();
  const from = renaming, name = $('exname').value.trim(), unique = a => a.filter((n, i) => a.findIndex(x => sameName(x, n)) === i), to = n => (sameName(n, from) ? name : n), rows = [];
  if (!name) return;
  if (name !== from) {
    for (const { id, ...g } of Object.values(S.gym)) {
      if (!g.ex?.some(x => sameName(x.name, from))) continue;
      const ex = [];
      for (const x of g.ex) { const n = to(x.name), twin = ex.findIndex(y => sameName(y.name, n)); if (twin < 0) ex.push({ ...x, name: n }); else ex[twin] = withSets(n, [...setsOf(ex[twin]), ...setsOf(x)]); }
      rows.push(['gym', id, { ...g, ex }]);
    }
    for (const id of new Set([...sports().map(x => x.id), ...Object.keys(S.plans), ...Object.values(S.gym).map(sportOf)])) { const names = exercisesOf(id); if (names.some(n => sameName(n, from))) rows.push(['plans', id, { list: unique(names.map(to)), off: (S.plans[id]?.off || []).filter(n => !sameName(n, name)) }]); }
    if (!await saveDocs(rows, 'Renamed.')) return;
    if (G.open && sameName(G.open, from)) G.open = name;
    if (P.open && sameName(P.open, from)) P.open = name;
  }
  $('exd').close(); render();
};
$('exoff').onclick = async () => {
  const id = sportNow(), off = S.plans[id]?.off || [];
  if (await saveDocs([['plans', id, { list: exercisesOf(id).filter(n => !sameName(n, renaming)), off: [...off, renaming] }]], renaming + ' is off the list.')) { $('exd').close(); G.open = ''; render(); }
};
const okDate = v => { const ok = !!v && v <= today(); say(ok ? '' : 'Choose today or an earlier date.', 1); return ok; };
function openWorkout() { // time, day and note of this workout, or of a new one without sets
  const w = workout(), id = sportNow();
  $('gymh').textContent = w ? 'Edit workout' : 'Log a workout'; $('gdel').hidden = !w;
  html('gsport', options(sportRows(id))); $('gsport').value = id;
  $('gmins').value = w?.mins ?? usualMins(id); $('gdate').value = w?.date || S.date; $('gnote').value = w?.note || '';
  openForm('gymd');
}
$('gymf').onsubmit = async e => {
  e.preventDefault();
  const date = $('gdate').value, sport = $('gsport').value;
  if (!okDate(date) || !await saveWorkout({ date, sport, type: nameOfSport(sport), mins: +$('gmins').value, note: $('gnote').value.trim() }, 'Workout saved.')) return;
  const { id } = G;
  $('gymd').close(); setDate(date); G.id = id; render();
};
$('gdel').onclick = async () => { if (await saveDocs([['gym', workout().id, null]], 'Workout deleted.')) { $('gymd').close(); G = { ...NO_SET }; render(); } };

/* ---------- exercise progress ---------- */
const MEASURES = [['kg', 'Weight', 'kg'], ['reps', 'Reps', 'rep'], ['n', 'Sets', 'set'], ['volume', 'Total kg', 'kg']]; // the field, the button, the unit
const short = v => (v >= 1e4 ? (v / 1000).toFixed(1) + 'k' : v.toLocaleString('en-US'));
function drawProgress() {
  const names = {};
  for (const g of list(S.gym)) for (const x of g.ex || []) names[x.name.trim().toLowerCase()] ??= x.name.trim(); // newest first
  const all = Object.values(names).map(name => [name, sessionsOf(name)]).filter(x => x[1].length);
  html('plist', all.map(([name, rows]) => {
    const last = rows[rows.length - 1];
    return fold({ key: 'po', id: name, open: !!P.open && sameName(P.open, name), title: name, sub: `<small>${esc(nice(last.date, DM))}: ${esc(setText(last.sets))}</small>`, body: () => progress(rows) });
  }).join('') || '<p class="soft">Log a few sets and their progress shows here.</p>');
}
function progress(rows) { // rows: every workout with this exercise, oldest first
  const kinds = MEASURES.filter(([k]) => rows.some(x => x[k] > 0)), [k, , unit] = kinds.find(x => x[0] === P.by) || kinds[0];
  const shown = rows.slice(-8), at = shown.find(x => x.id === P.at) || shown[shown.length - 1], num = v => (unit === 'kg' ? v.toLocaleString('en-US') + ' kg' : plural(v, unit));
  const span = k === 'kg' ? rows : rows.filter(x => x.date < today()), [a, b] = [span[0], span[span.length - 1]], dif = span.length > 1 ? Math.round((b[k] - a[k]) * 10) / 10 : null; // today's sets may still go on
  const best = rows.reduce((x, y) => (y[k] > x[k] ? y : x)), change = dif == null ? '' : `${dif > 0 ? 'Up ' + num(dif) : dif < 0 ? 'Down ' + num(-dif) : 'No change'} from ${nice(a.date, DM)} to ${nice(b.date, DM)}. `;
  const about = [plural(at.n, 'set'), at.reps && plural(at.reps, 'rep'), at.volume && `${at.volume.toLocaleString('en-US')} kg in total`].filter(Boolean).join(', ');
  return `<div class="chips">${kinds.map(([m, name]) => `<button type="button" data-pm="${m}" class="${m === k ? 'on' : ''}" aria-pressed="${m === k}">${name}</button>`).join('')}</div>`
    + `<p class="soft">${rows.length < 2 ? 'Log this exercise once more to see the change.' : `${change}Best: ${num(best[k])} on ${nice(best.date, DM)}.`}</p>`
    + (rows.length < 2 ? '' : chart(shown.map(x => ({ v: x[k], t: short(x[k]), l: nice(x.date, { day: 'numeric', month: 'numeric' }), on: x === at, tap: ['pa', x.id] }))))
    + `<table><caption><b>${esc(nice(at.date))}</b><br>${about}</caption><thead><tr><th>Set</th><th>kg</th><th>Reps</th></tr></thead><tbody>${at.sets.map((s, i) => `<tr><td>${i + 1}</td><td>${esc(s.kg || '–')}</td><td>${esc(s.reps || '–')}</td></tr>`).join('')}</tbody></table>`;
}

/* ---------- money ---------- */
const RATES = 'https://open.er-api.com/v6/latest/TWD', SOURCE = '<a href="https://www.exchangerate-api.com" target="_blank" rel="noopener">Rates By Exchange Rate API</a>'; // the free service asks for this link
const rateDay = () => nice(S.rates?.day || RATE_DAY, { ...DM, year: 'numeric' });
let asked = 0;
// Fetches the rates once a day, and only when you use another currency. The request says nothing about you or your entries.
async function getRates() {
  const used = mainCur() !== 'TWD' || ($('mond').open && M.cur !== 'TWD') || Object.values(S.money).some(m => m.cur);
  if (!used || !navigator.onLine || Date.now() - asked < 36e5 || Date.now() - (Store.meta.rates?.got || 0) < 864e5) return;
  asked = Date.now();
  try {
    const x = readRates(await (await fetch(RATES, { credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(15000) })).json());
    if (x) { S.rates = x; await Store.setMeta('rates', { ...x, got: Date.now() }); render(); if ($('mond').open) drawConverted(); }
  } catch { /* the last known rates go on */ }
}
function drawMoney(mon, off) {
  const month = S.range === 'month', key = S.date.slice(0, 7), main = mainCur(), pool = list(S.money, month ? x => x.date.startsWith(key) : inWeek(mon)), out = pool.filter(m => m.kind === 'expense'), spent = sum(out, m => worth(m)), inc = sum(pool, m => (m.kind === 'income' ? worth(m) : 0)), cats = tally(out), name = weekName(mon, off);
  chips('ranges', [['week', 'Week'], ['month', 'Month']], 'range', S.range);
  $('mwhen').textContent = 'Spent ' + (month ? 'in ' + nice(S.date, { month: 'long', year: 'numeric' }) : off < 2 ? name.toLowerCase() : name);
  $('mtotal').textContent = cash(spent);
  $('minc').textContent = inc ? `Income ${cash(inc)}, so ${inc >= spent ? cash(inc - spent) + ' kept' : cash(spent - inc) + ' more out than in'}.` : '';
  const seen = {};
  for (const x of list(S.money, m => m.kind === 'expense')) (seen[[x.cat, x.note || '', ...paidOf(x)].join('|')] ??= { x, n: 0 }).n++;
  repeats = off ? [] : Object.values(seen).sort((a, b) => b.n - a.n || (b.x.at || 0) - (a.x.at || 0)).slice(0, 4).map(o => o.x);
  html('again', repeats.length ? '<span class="soft">Again:</span>' + repeats.map((x, i) => `<button type="button" data-r="${i}">${esc(cap(x.note || x.cat))} ${cash(...paidOf(x))}</button>`).join('') : '');
  const days = WEEKDAYS.map((n, i) => { const k = add(mon, i), v = sum(out.filter(m => m.date === k), m => worth(m)); return { v, t: v ? brief(v).replace(CURRENCIES[main].sign, '') : 0, l: n, on: k === S.date }; });
  html('msum', (month || !spent ? '' : chart(days)) + cats.map(([c, v]) => `<div class="cat"><div class="row"><span>${esc(c)}</span><b>${cash(v)}</b></div>${bar(v / cats[0][1])}</div>`).join(''));
  html('mmain', options(Object.entries(CURRENCIES).map(([k, c]) => [k, c.name]))); $('mmain').value = main;
  html('mrate', pool.some(m => paidOf(m)[1] !== main) ? `Converted with the rate of the day you logged it. Latest: ${rateDay()}. ${SOURCE}` : '');
  html('mlist', pool.map(x => {
    const [paid, cur] = paidOf(x);
    return `<button type="button" class="entry" data-me="${esc(x.id)}"><span><b>${esc(cap(x.note || x.cat))}</b><small>${esc([nice(x.date), x.note && x.cat].filter(Boolean).join(' · '))}</small></span><span class="amt"><b>${x.kind === 'income' ? '+' : ''}${cash(paid, cur)}</b>${cur === main ? '' : `<small>≈ ${cash(worth(x))}</small>`}</span></button>`;
  }).join('') || '<p class="soft">Nothing logged here yet.</p>');
}
function openMoney(x) { // a stored entry, or { kind } for a new one
  const [paid, cur] = x.id ? paidOf(x) : ['', mainCur()];
  M = { kind: x.kind, cat: x.cat || null, id: x.id || null, cur, rate: x.id && cur !== 'TWD' && paid ? x.amount / paid : null, own: cur }; // an edit keeps the rate of its day
  html('mcur', options(Object.entries(CURRENCIES).map(([k, c]) => [k, `${k} (${c.sign.trim()})`]))); $('mcur').value = cur;
  $('mamt').value = paid; $('mnote').value = x.note || ''; $('mdate').value = x.date || S.date;
  drawMoneyForm(); openForm('mond', !x.id && 'mamt');
}
function drawMoneyForm() {
  const rk = rank(M.kind);
  $('moneyh').textContent = M.id ? 'Edit entry' : M.kind === 'income' ? 'Add income' : 'Add spending'; $('mdel').hidden = !M.id;
  chips('kinds', [['expense', 'Spent'], ['income', 'Received']], 'k', M.kind); chips('mcats', rk.map(c => [c, c]), 'cat', M.cat || rk[0]);
  $('mnote').placeholder = M.kind === 'income' ? 'From whom' : 'Lunch';
  drawConverted();
}
function drawConverted() { // what the app read, so a dot or a comma in the wrong place shows, and what it is worth
  const { cur } = M, main = mainCur(), typed = $('mamt').value, paid = readAmount(typed, cur), rate = M.rate || rateOf(cur);
  html('mconv', (paid && (cur !== main || paid >= 1000 || /[.,a-z]/i.test(typed)) ? `<b>${cash(paid, cur)}${cur === main ? '' : ` ≈ ${cash(worth({ cur, paid, amount: paid * rate }))}`}</b><br>` : '') + (cur === main ? '' : `${rateText(cur, rate)}, ${M.rate ? 'the rate when you logged it' : 'rate of ' + rateDay()}. ${SOURCE}`));
  getRates();
}
$('mamt').oninput = drawConverted;
$('mcur').onchange = e => { const x = S.money[M.id]; M.cur = e.target.value; M.rate = x && M.cur === M.own && M.cur !== 'TWD' ? x.amount / paidOf(x)[0] : null; drawConverted(); };
$('monf').onsubmit = async e => {
  e.preventDefault();
  const date = $('mdate').value, id = M.id || uid(), { cur, kind } = M, paid = readAmount($('mamt').value, cur);
  if (!okDate(date)) return undefined;
  if (!(paid > 0)) return say('Type the amount as a number, such as 80 or 12.50.', 1);
  if (paid >= 1e7 / CURRENCIES[cur].rate) return say(`${cash(paid, cur)} is too much. Check the dots and commas.`, 1);
  const doc = moneyDoc({ date, kind, cat: M.cat || rank(kind)[0], note: $('mnote').value.trim(), at: S.money[id]?.at || Date.now(), paid, cur, ...(M.rate && { rate: M.rate }) });
  if (await saveDocs([['money', id, doc]], `${cash(paid, cur)} saved.`)) $('mond').close();
  return undefined;
};
$('mdel').onclick = async () => { if (await saveDocs([['money', M.id, null]], 'Deleted.')) $('mond').close(); };

/* ---------- progress of the week ---------- */
function drawWeek(mon, off) {
  const e = evaluate(mon), prev = evaluate(add(mon, -7)).score, s = e.score, best = e.areas.filter(a => a.s != null).sort((a, b) => b.s - a.s)[0], worst = e.fix[0], now = monday(today());
  $('scoreh').textContent = weekName(mon, off);
  $('score').hidden = s == null; $('score').textContent = s ?? '';
  $('verdict').textContent = s == null ? `No score yet. It needs ${plural(e.need, 'day')} with something in it, and this week has ${e.f.logged}. A day counts once you log sleep, study, a habit or a note.`
    : `out of 100${off === 0 && e.f.elapsed < 7 ? ' so far' : ''}. ${prev != null ? (s === prev ? 'Same score as the week before. ' : `${Math.abs(s - prev)} points ${s > prev ? 'up' : 'down'} on the week before. `) : ''}${worst ? `${worst.name || worst.k} pulled you down most.` : `You met your goals; ${(best.name || best.k).toLowerCase()} was strongest.`}${e.f.logged < e.f.elapsed ? ` You logged ${e.f.logged} of ${e.f.elapsed} days, and the gaps count as missed for habits and study.` : ''}`;
  const none = !e.f.logged && !e.f.gym && !e.f.spendN, g = S.goals;
  html('areas', none ? `<p class="soft area">Your goals: ${plural(g.hab, 'day')} for each habit, ${dur(g.sleep)} of sleep a night, ${dur(g.study)} of study and ${plural(gymGoal(), 'workout')} a week.</p>` : e.areas.map(a => `<div class="area"><div class="row"><b>${a.name || a.k}</b><b>${a.v ?? a.s ?? '–'}</b></div>${a.s == null ? '' : bar(a.s / 100)}<p class="soft">${esc(a.t)}</p></div>`).join(''));
  html('fix', e.fix.map(a => { const on = S.focus?.k === a.k && (a.k !== 'Habits' || S.focus.h === a.h); return `<li><p>${esc(a.a)}</p><button type="button" data-fo="${esc(a.k)}" data-id="${esc(a.h || '')}" class="${on ? 'on' : ''}" aria-pressed="${on}">${on ? 'Your focus now' : 'Make this my focus'}</button></li>`; }).join(''));
  $('fixp').hidden = !e.fix.length && !S.focus;
  const m = metric(S.focus, e.f), base = S.focus && monday(S.focus.since);
  $('fstat').textContent = m ? `Your focus since ${nice(S.focus.since, DM)}: ${m.name}, ${m.text}.${mon > base ? ` In the week you chose it: ${metric(S.focus, facts(base)).text}.` : ''}` : e.fix.length ? 'Choose one focus. It stays on Today until you change it.' : s == null ? 'Your advice appears here once there is enough data.' : 'Nothing urgent. Keep the same goals next week, or raise one of them a little.';
  const weeks = Array.from({ length: 8 }, (_, i) => add(now, (i - 7) * 7)).map(k => [k, k === mon ? s : evaluate(k).score]);
  $('trendp').hidden = weeks.filter(x => x[1] != null).length < 2; // one column says nothing
  html('trend', chart(weeks.map(([k, v]) => { return { v, l: nice(k, { day: 'numeric', month: 'numeric' }), tap: ['day', k === now ? today() : k], on: k === mon }; }), 100));
  const runs = S.goals.habits.map(h => [h, streak(h.id)]).filter(x => x[1].best > 0);
  $('streakp').hidden = !runs.length;
  html('streaks', runs.map(([h, x]) => { return `<div class="cat"><div class="row"><span>${esc(h.name)}</span><span><b>${plural(x.now, 'day')}</b> <span class="soft">best ${x.best}</span></span></div>${bar(x.best ? x.now / x.best : 0)}</div>`; }).join(''));
  const r = S.reviews[mon];
  $('review').hidden = !r; $('review').textContent = r?.text || '';
  $('ask').disabled = !(e.f.logged || e.f.gym || e.f.spendN);
}
let askSync = false; // whether the steps to connect are open
function drawSync() {
  const cfg = Store.meta.sync, n = Store.pending();
  $('syncon').hidden = !cfg; $('syncf').hidden = !!cfg || !askSync; $('syncset').hidden = !!cfg || askSync;
  $('synct').textContent = !cfg ? 'Now your entries live only on this device. Connect it to a private GitHub repo to use the same data on your phone and laptop.'
    : Sync.status.state === 'error' ? Sync.status.text : `Connected to ${cfg.owner}/${cfg.repo}. ${syncText()}.${n && Sync.status.state !== 'offline' ? ' It syncs by itself in a moment.' : ''}`;
  $('synct').classList.toggle('bad', !!cfg && Sync.status.state === 'error');
  $('inst').hidden = !installEvent;
  if ('caches' in self) caches.keys().then(a => { const [v] = a.filter(k => k.startsWith('life-tracker-')); $('ver').textContent = v ? 'Version ' + v.slice(13) : 'Not saved for offline use yet'; }, () => {});
}

/* ---------- study timer and Pomodoro ----------
   The timer cell is { sub, start } for a free timer. A Pomodoro adds len (minutes), kind ('work', 'break' or 'wait'),
   pause (break length), n (round) and by (the device that started it). Only that device closes a round, so two open
   devices never log the same round twice. The start time is stored, so it goes on while the app is closed. */
const clockText = s => { const h = Math.floor(s / 3600); return `${h ? h + ':' : ''}${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`; };
const setTimer = t => save({ 'settings/timer': t });
const logStudy = (sub, h, start) => addEntries([{ k: 'block', kind: 'study', sub: S.courses[sub] || S.goals.habits.some(x => x.id === sub) ? sub : null, note: '', from: minuteOf(start), to: minuteOf(start) + Math.max(1, Math.round(h * 60)) }], iso(new Date(start)));
let sound = null, rest = null, wake = null; // rest: the break between sets, only on this device
function wakeSound() { sound ??= new AudioContext(); sound.resume(); } // browsers allow sound only after a tap
function alarm() {
  navigator.vibrate?.([250, 120, 250, 120, 400]);
  if (sound) for (const i of [0, 1, 2]) { const o = sound.createOscillator(), v = sound.createGain(), at = sound.currentTime + i * 0.35; o.frequency.value = 880; v.gain.setValueAtTime(0.25, at); v.gain.exponentialRampToValueAtTime(0.001, at + 0.3); o.connect(v).connect(sound.destination); o.start(at); o.stop(at + 0.3); }
}
function tick() {
  const t = S.timer, now = Date.now();
  $('run').hidden = !t; $('restbar').hidden = !rest;
  if (rest) {
    const left = Math.ceil((rest.end - now) / 1000);
    if (left <= 0) { stopRest(); alarm(); toast('Rest is over. Next set.'); } else $('restt').textContent = 'Rest ' + clockText(left);
  }
  if (!t) return;
  const s = Math.max(0, Math.floor((now - t.start) / 1000)), left = (t.len || 0) * 60 - s, name = subject(t.sub);
  if (t.len && t.kind !== 'wait' && left <= 0 && t.by === Store.meta.id) return endRound(t);
  $('runt').textContent = !t.len ? `${name} ${clockText(s)}` : t.kind === 'wait' ? 'Break is over' : `${t.kind === 'break' ? 'Break' : `${name}, round ${t.n}`} ${clockText(Math.max(0, left))}`;
  $('stop').textContent = t.kind === 'wait' ? `Round ${t.n + 1}` : t.kind === 'break' ? 'Skip break' : 'Stop';
  $('drop').textContent = t.kind === 'wait' || t.kind === 'break' ? 'Finish' : 'Discard';
  return undefined;
}
setInterval(tick, 500);
const newRound = (sub, len, pause, n) => ({ sub, start: Date.now(), len, pause, n, kind: 'work', by: Store.meta.id });
function endRound(t) { // save the new state first: drawing calls tick again
  alarm();
  if (t.kind === 'break') { setTimer({ ...t, kind: 'wait' }); return; }
  setTimer({ ...t, kind: 'break', work: t.len, len: t.n % 4 ? t.pause : t.pause * 2 + 5 * (t.pause === 5), start: t.start + t.len * 60000 }); // a longer break after four rounds
  logStudy(t.sub, t.len / 60, t.start);
}
function startTimer(sub) {
  if (S.timer?.sub === sub && S.timer.kind !== 'wait' && S.timer.kind !== 'break') return;
  wakeSound(); if (S.timer) stopTimer(true);
  const [len, pause] = (Store.meta.tmode || 'free').split('/').map(Number);
  setTimer(len ? newRound(sub, len, pause, 1) : { sub, start: Date.now() });
}
function stopTimer(quiet) { // ends the work and saves the time so far
  const t = S.timer, h = Math.min((Date.now() - t.start) / 36e5, t.len ? t.len / 60 : Infinity);
  setTimer(null);
  if (t.kind === 'break' || t.kind === 'wait') return undefined;
  if (h < 1 / 60) return quiet === true ? undefined : toast('Under a minute, so nothing was saved.');
  if (h > 5) { openAdd(`${subject(t.sub)} ${clock(minuteOf(t.start))}-${clock(nowMin())}`); return say(`The timer ran for ${dur(h)}. Correct the time, then tap Add.`, 1); }
  return logStudy(t.sub, h, t.start);
}
$('stop').onclick = () => { const t = S.timer; wakeSound(); if (t.kind === 'break' || t.kind === 'wait') setTimer(newRound(t.sub, t.work, t.pause, t.n + 1)); else stopTimer(); };
$('drop').onclick = () => { const t = S.timer; setTimer(null); if (t.kind === 'break' || t.kind === 'wait') toast(`${plural(t.n, 'round')} done.`); else toast('Timer discarded.', () => setTimer(t)); };
function startRest(s) { wakeSound(); rest = { end: Date.now() + s * 1000, total: s }; navigator.wakeLock?.request('screen').then(w => { if (rest) wake = w; else w.release(); }, () => {}); render(); } // keep the screen on
function stopRest() { rest = null; wake?.release(); wake = null; render(); }
$('restadd').onclick = () => { rest.end += 15000; tick(); };
$('reststop').onclick = stopRest;

/* ---------- forms ---------- */
function setDate(d) { saveNote(); S.date = d > today() ? today() : d; G = { ...NO_SET }; }
function goDate(d) { setDate(d); render(); }
function goBy(n) { // to the last day of the week or month before or after this one
  const [y, m] = S.date.split('-').map(Number);
  goDate(S.tab === 'money' && S.range === 'month' ? iso(new Date(y, m - 1 + (n > 0 ? 2 : 0), 0)) : add(monday(S.date), n > 0 ? 13 : -1));
}
let keep = false; // the next page opens on the day you are looking at, not on today
function goPage(tab) { if (S.tab === tab) { render(); scrollTo(0, 0); } else { keep = true; location.hash = tab; } }
// The + button: what do you want to add? Choose it, or type it.
function openAdd(typed) {
  $('addh').textContent = 'What do you want to add' + (S.date === today() ? '?' : ` to ${nice(S.date)}?`);
  $('q').value = typed || ''; openForm('addd', (typed || matchMedia('(hover:hover)').matches) && 'q'); preview();
}
$('plus').onclick = () => openAdd();
function preview() { // shows what the app understood, before you add it
  const v = $('q').value.trim(), r = v ? readLine(v) : null, first = r?.list[0];
  $('qhint').hidden = !!first;
  if (!first) return html('qp', '');
  const ask = r.list.length === 1 && first.k === 'money' && !first.cat;
  return html('qp', (r.date === today() ? '' : `<span class="pill">${esc(nice(r.date))}</span>`) + (ask
    ? `<span class="pill">${cash(first.paid, first.cur)} on</span>` + rank('expense').map(c => `<button type="button" data-c="${esc(c)}">${esc(c)}</button>`).join('')
    : r.list.map(a => `<span class="pill">${esc(label(a))}</span>`).join('')));
}
const NEW = { money: () => openMoney({ kind: 'expense' }), todo: () => openTodo(), task: () => openTask({ type: 'Exam' }), hours: () => addHours(), gym: () => goPage('workout'), study: () => openStudy() };
function sendQuick(cat) {
  const r = readLine($('q').value);
  if (!r.list.length) return undefined;
  if (cat) r.list[0].cat = cat;
  const wrong = r.list.map(a => a.k === 'block' && wrongTime({ kind: a.kind, ...spanOf(a.kind, r.date, a.from, a.to) })).find(Boolean);
  if (wrong) return say(wrong, 1);
  $('addd').close(); addEntries(r.list, r.date);
  return undefined;
}
$('q').oninput = preview;
$('qf').onsubmit = e => { e.preventDefault(); sendQuick(); };

let noteDate = '', noteTimer = 0; // the note is saved a moment after the last key
function saveNote() { clearTimeout(noteTimer); if (!noteDate) return; const d = noteDate; noteDate = ''; if ($('note').value !== (S.days[d]?.note ?? '')) saveDay({ note: $('note').value }, d); }
$('note').oninput = () => { noteDate = S.date; clearTimeout(noteTimer); noteTimer = setTimeout(saveNote, 500); };
$('note').onblur = saveNote;
// Forms that open over the page. A click next to one closes it; mousedown, so that selecting text in a field does not.
function openForm(id, focus) { if (!$(id).open) $(id).showModal(); say(''); if (focus) $(focus).focus(); }
for (const d of document.querySelectorAll('dialog')) d.addEventListener('mousedown', e => { if (e.target === d) d.close(); });
function openHabits() { H = S.goals.habits.map(h => ({ id: h.id, name: h.name, study: isStudy(h) })); drawHabits(); openForm('habd'); }
function drawHabits() { $('habl').innerHTML = H.map((h, i) => `<div class="hr"><input data-hn="${i}" maxlength="30" value="${esc(h.name)}" placeholder="Read 10 pages" aria-label="Habit name"><label><input type="checkbox" data-hs="${i}" ${h.study ? 'checked' : ''}>Study</label><button type="button" class="x" data-hx="${i}" aria-label="Remove ${esc(h.name || 'habit')}">×</button></div>`).join(''); }
$('habl').oninput = e => { const { hn, hs } = e.target.dataset; if (hn != null) H[hn].name = e.target.value; if (hs != null) H[hs].study = e.target.checked; };
$('addhab').onclick = () => { if (H.length >= 12) return say('12 habits is the most this can show.', 1); H.push({ id: uid(), name: '', study: false }); drawHabits(); return $('habl').querySelector('.hr:last-child input').focus(); };
const saveGoals = (change, message) => { const { sleep, study, gym, hab, habits, cur } = { ...S.goals, ...change }; return saveAll({ 'settings/goals': { sleep, study, gym, hab, habits, cur: cur || 'TWD' } }, message); };
$('habitf').onsubmit = async e => {
  e.preventDefault();
  const habits = H.map(h => ({ id: h.id, name: h.name.trim(), study: !!h.study })).filter(h => h.name);
  if (!habits.length) return say('Add at least one habit.', 1);
  if (await saveGoals({ habits }, 'Habits saved.')) $('habd').close();
  return undefined;
};
function openGoals() { // with a plan, the number of workouts comes from there
  const plan = sum(sports(), x => x.days?.length);
  for (const k of ['sleep', 'study', 'hab']) $('o-' + k).value = S.goals[k];
  $('o-gym').value = gymGoal(); $('o-gym').disabled = !!plan; $('oplan').hidden = !plan; openForm('goald');
}
$('goalf').onsubmit = async e => {
  e.preventDefault();
  const v = k => +$('o-' + k).value;
  if (await saveGoals({ sleep: v('sleep'), study: v('study'), hab: v('hab'), ...(!$('o-gym').disabled && { gym: v('gym') }) }, 'Goals saved.')) $('goald').close();
};
const FORMS = { habits: openHabits, plan: openPlan, goals: openGoals };
document.addEventListener('change', e => { if (e.target.dataset.main) saveGoals({ cur: e.target.value }, `Totals are now in ${CURRENCIES[e.target.value].name}.`); });
// The card on a new device: your choices, until you press Start.
$('begin').onclick = () => { Store.setMeta('welcome'); render(); scrollTo(0, 0); };

/* ---------- taps ---------- */
document.addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b || b.matches(':disabled')) return;
  const a = b.dataset, d = S.days[S.date];
  if (a.day) goDate(a.day);
  else if (a.h) saveDay({ ['h.' + a.h]: !d?.habits[a.h] });
  else if (a.step) stepBy(a.step, +a.d);
  else if (a.su != null) openStudy(a.su);
  else if (a.new && FORMS[a.form]) FORMS[a.form](true);
  else if (a.form) FORMS[a.form]();
  else if (a.new) { $('addd').close(); NEW[a.new](); }
  else if (a.by) goBy(+a.by);
  else if (a.c) sendQuick(a.c);
  else if (a.r) { const x = repeats[a.r], [paid, cur] = x ? paidOf(x) : []; if (x) addEntries([{ k: 'money', kind: 'expense', paid, cur, cat: x.cat, note: x.note || '' }], S.date); }
  else if (a.to) saveDoc('todos', a.to, tickTodo(S.todos[a.to], S.date));
  else if (a.ak) addHours(a.ak);
  else if (a.be) openHours(findBlock(a.be));
  else if (a.nt) { const x = noTime(S.date)[a.nt]; if (x) placeHours(x); }
  else if (a.hk) pickKind(a.hk);
  else if (a.hr != null) { B.rep = a.hr; drawHourForm(); }
  else if (a.hl) toggle(b, 'hl', () => { shown.list = !shown.list; });
  else if (a.oe) openTodo(S.todos[a.oe]);
  else if (a.tr != null) { D.rep = a.tr; drawRepeat(); }
  else if (a.lt) toggle(b, 'lt', () => { D.later = !D.later; });
  else if (a.co != null) toggle(b, 'co', () => { T.open = T.open === a.co ? null : a.co; T.done = false; });
  else if (a.xo) toggle(b, 'xo', () => { if (G.open && sameName(G.open, a.xo)) G.open = ''; else openExercise(a.xo); });
  else if (a.po) toggle(b, 'po', () => { P = { ...P, open: P.open && sameName(P.open, a.po) ? null : a.po, at: null }; });
  else if (a.close) b.closest('dialog').close();
  else if (a.g) { G = { ...NO_SET, sport: a.g }; render(); }
  else if (a.wo) { const [date, sport] = a.wo.split('/'), g = S.gym[a.wo]; setDate(g ? g.date : date); if (g) G.id = g.id; else G.sport = sport; goPage('workout'); }
  else if (a.gd) openWorkout();
  else if (a.pg) { K.group = a.pg; $('pkq').value = ''; drawPick(); $('pkl').scrollTop = 0; }
  else if (a.px) pick(a.px);
  else if (a.wd) { const [i, n] = a.wd.split('/').map(Number), w = W[i]; w.days = w.days.includes(n) ? w.days.filter(x => x !== n) : [...w.days, n]; drawPlan(); }
  else if (a.wx) { W.splice(+a.wx, 1); drawPlan(); }
  else if (a.gn) { G[a.gn] = tidy((+G[a.gn] || 0) + +a.d) || ''; render(); }
  else if (a.gs) { const i = +a.gs, s = setsNow(G.open)[i]; if (G.set === i) openExercise(G.open); else Object.assign(G, { set: i, kg: s.kg ?? '', reps: s.reps ?? '' }); render(); }
  else if (a.gx) saveSet(true);
  else if (a.xe) { renaming = a.xe; $('exname').value = a.xe; openForm('exd'); }
  else if (a.pm) { P.by = a.pm; render(); }
  else if (a.pa) { P.at = a.pa; render(); }
  else if (a.mn) openMoney({ kind: a.mn });
  else if (a.k) { M.kind = a.k; M.cat = null; drawMoneyForm(); }
  else if (a.cat) { M.cat = a.cat; drawMoneyForm(); }
  else if (a.range) { S.range = a.range; render(); }
  else if (a.tab) location.hash = a.tab;
  else if (a.hx) { H.splice(+a.hx, 1); drawHabits(); }
  else if (a.fo) save({ 'settings/focus': b.getAttribute('aria-pressed') === 'true' ? null : { k: a.fo, h: a.id || null, since: today() } });
  else if (a.tmode) { Store.setMeta('tmode', a.tmode); render(); }
  else if (a.rest) startRest(+a.rest);
  else if (a.tt) { T.type = a.tt; drawTaskForm(); }
  else if (a.ta) openTask({ type: a.ta, course: a.of });
  else if (a.wipe) saveDocs(coursesOf(termNow()?.id).map(c => ['courses', c.id, null]), 'Courses removed.');
  else if (a.te) openTask(S.tasks[a.te]);
  else if (a.dn) { T.done = !T.done; render(); }
  else if (a.tk) { const { id, ...x } = S.tasks[a.tk]; saveDoc('tasks', id, { ...x, done: x.done ? null : today() }); if (!x.done) toast(x.title + ' done', () => saveDoc('tasks', id, x)); }
  else if (a.term) { S.term = a.term; T.open = null; render(); }
  else if (a.ce) openCourse(a.ce);
  else if (a.me) openMoney(S.money[a.me]);
  else if (a.install) installEvent?.prompt();
});
$('prev').onclick = () => goBy(-1);
$('next').onclick = () => goBy(1);
$('now').onclick = () => goDate(today());
$('syncset').onclick = () => { askSync = true; drawSync(); $('gh-owner').focus(); };
$('nobanner').onclick = () => { Store.setMeta('nobanner', true); render(); };
addEventListener('keydown', e => { // "/" does the same as the + button
  if (e.key !== '/' || e.ctrlKey || e.metaKey || /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName)) return;
  if (document.querySelector('dialog[open]')) return;
  e.preventDefault();
  openAdd();
});

/* ---------- a week as text, to paste into a chat with Claude ---------- */
$('ask').onclick = async () => {
  const mon = monday(S.date), e = evaluate(mon);
  const text = `Review one week of my own tracker. Be an objective coach: say directly what went wrong, do not flatter, and back every point with a number from the data. Use simple English (B1 to B2), under 170 words: the verdict; the pattern that matters most (say it may be a coincidence, since one week is little data); then two concrete actions for next week, each with a day or a number. If a focus is set, say whether it moved. If days are missing, say what cannot be judged. Judge workouts only by consistency. Hours are decimal, money is in ${CURRENCIES[mainCur()].name}, elapsed = days counted.\n\n`
    + JSON.stringify({ goals: { ...S.goals, gym: gymGoal(), budget: undefined }, focus: S.focus && { since: S.focus.since, now: metric(S.focus, e.f), weekBefore: metric(S.focus, e.p) }, score: e.score, areas: e.areas.map(a => ({ area: a.name || a.k, score: a.s, facts: a.t })), thisWeek: e.f, weekBefore: facts(add(mon, -7)) });
  await copyText(text);
  toast('Copied. Paste it into a chat with Claude.');
};

/* ---------- backup file: the online tracker uses the same format, so its file can be imported here ---------- */
function backup() {
  const plain = o => Object.fromEntries(Object.entries(o).map(([id, { id: _, ...doc }]) => [id, doc]));
  return { exported: new Date().toISOString(), goals: S.goals, focus: S.focus, days: S.days, gym: plain(S.gym), plans: plain(S.plans), sports: plain(S.sports), money: plain(S.money), reviews: plain(S.reviews), todos: plain(S.todos), blocks: plain(S.blocks), tasks: plain(S.tasks), courses: plain(S.courses), terms: plain(S.terms) };
}
function restore(x) { // every imported value gets the time of the file, so newer edits on this device stay
  const t = Date.parse(x.exported) || 1, rows = [], row = (key, v) => { if (v != null) rows.push([key, v, t]); };
  for (const [date, d] of Object.entries(x.days || {})) {
    const rest = tidy((d.study || 0) - sum(Object.values(d.subj || {})));
    for (const f of ['sleep', 'mood', 'weight', 'note']) row(dayKey(date, f), d[f]); // mood and weight come only from files older than version 1.3
    if (rest) row(dayKey(date, 'rest'), rest);
    for (const h in d.habits) row(dayKey(date, 'h.' + h), !!d.habits[h]);
    for (const h in d.subj) row(dayKey(date, 's.' + h), +d.subj[h] || 0);
  }
  for (const coll of ['gym', 'money', 'reviews']) for (const [id, doc] of Object.entries(x[coll] || {})) if (doc?.date) row(docKey(coll, id), doc);
  for (const [id, doc] of Object.entries(x.blocks || {})) if (KINDS[doc?.kind] && doc.date && doc.to > doc.from) row(docKey('blocks', id), doc);
  for (const coll of ['todos', 'tasks']) for (const [id, doc] of Object.entries(x[coll] || {})) if (doc?.title) row(docKey(coll, id), doc);
  for (const coll of ['courses', 'terms']) for (const [id, doc] of Object.entries(x[coll] || {})) if (doc?.name) row(docKey(coll, id), doc);
  for (const [id, doc] of Object.entries(x.plans || {})) if (Array.isArray(doc?.list)) row(docKey('plans', id), doc);
  for (const [id, doc] of Object.entries(x.sports || {})) if (doc?.name && Array.isArray(doc.days)) row(docKey('sports', id), doc);
  if (x.goals?.habits?.length) row('settings/goals', x.goals);
  if (x.focus?.k) row('settings/focus', { k: x.focus.k, h: x.focus.h ?? null, since: x.focus.since || today() });
  return Store.merge(rows, 1);
}
$('dl').onclick = () => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(backup(), null, 1)], { type: 'application/json' })); a.download = `life-tracker-${today()}.json`; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
};
$('up').onclick = () => $('file').click();
$('file').onchange = async e => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  try { const text = await f.text(), x = JSON.parse(text); if (!x.days && (Array.isArray(x.courses) || Array.isArray(x.terms))) { await importCourses(text); return; } if (!x.days && !x.money && !x.gym) throw new Error(); const n = await restore(x); say(''); $('impd').close(); toast(n ? `Imported ${plural(n, 'value')}.` : 'Nothing new in that file.'); }
  catch { say('That is not a tracker file. Choose the .json file you downloaded from the tracker.', 1); }
};

/* ---------- sync form ---------- */
const owner = () => $('gh-owner').value.trim().replace(/^@/, '');
function links() {
  $('gh-repo').href = `https://github.com/new?name=${Sync.REPO}&visibility=private&description=Data+of+my+life+tracker`;
  $('gh-token').href = `https://github.com/settings/personal-access-tokens/new?name=Life+tracker&description=Sync+for+my+life+tracker&expires_in=366&contents=write${owner() ? '&target_name=' + encodeURIComponent(owner()) : ''}`;
}
$('gh-owner').oninput = links;
$('syncf').onsubmit = async e => {
  e.preventDefault();
  const b = $('gh-go'); b.disabled = true; b.textContent = 'Connecting…'; say('');
  try { await Sync.connect(owner(), $('gh-pat').value.trim()); $('gh-pat').value = ''; askSync = false; Store.setMeta('welcome'); toast('Connected. From now on it syncs by itself.'); }
  catch (x) { say(x.message, 1); }
  b.disabled = false; b.textContent = 'Connect'; render();
};
$('syncnow').onclick = () => Sync.run();
$('syncoff').onclick = async () => { await Sync.disconnect(); render(); toast('Sync is off on this device. Your entries stay here and on GitHub.'); };
Sync.on(() => { drawHeader(today(), monday(S.date)); if (S.tab === 'settings') drawSync(); });

/* ---------- start ---------- */
function route() { // every page opens on today, unless you came to it from a certain day
  const h = location.hash.slice(1), tab = WAS[h] || h;
  S.tab = tab === 'settings' || TABS.some(t => t[0] === tab) ? tab : 'today'; T.order = D.day = null;
  if (!keep && S.date !== today()) setDate(today());
  keep = false; render(); scrollTo(0, 0);
}
function newDay() { const t = today(); if (t === lastToday) return; const was = lastToday; lastToday = t; if (S.date === was) goDate(t); else render(); }
setInterval(() => { newDay(); if (S.tab === 'today' && !document.hidden) drawHours(); }, 60000);
document.addEventListener('visibilitychange', () => { if (document.hidden) saveNote(); else { newDay(); if (S.tab === 'today') drawHours(); } });
addEventListener('hashchange', route); addEventListener('online', render); addEventListener('offline', render);
addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvent = e; render(); });
addEventListener('appinstalled', () => { installEvent = null; render(); toast('Installed. Open it from your home screen or Start menu.'); });

(async () => {
  try { await Store.open(); } catch { say('This browser can\'t keep data here, so new entries will be lost when you close it. Open the app in Chrome or Edge, not in a private window.', 1); }
  if (!Store.meta.id) Store.setMeta('id', uid());
  for (const [k, c] of Store.cells) apply(k, c.v);
  S.rates = Store.meta.rates || null;
  if (!Store.cells.size && !Store.meta.sync) Store.setMeta('welcome', true); // nothing here yet: a new user or a new device
  await addStart();
  Store.on((rows, from) => { if (from === 'sync' && rows.some(([k]) => k.startsWith('courses/') || k.startsWith('tasks/'))) addStart(); });
  $('tabs').innerHTML = TABS.map(([k, n]) => `<a href="#${k}">${icon(k)}${n}</a>`).join('');
  links(); route(); $('main').hidden = false;
  if (location.search === '?add') openAdd(); // the "Quick add" shortcut on the app icon
  Sync.start();
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    if (navigator.serviceWorker.controller) navigator.serviceWorker.addEventListener('controllerchange', () => toast('A new version is ready.', () => location.reload(), 'Use it'));
    await navigator.serviceWorker.register('sw.js');
    await navigator.serviceWorker.ready;
    if (!Store.meta.offline) { Store.setMeta('offline', true); toast('Ready. This app now opens without internet.'); }
  }
})();
