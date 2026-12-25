'use strict';
/* app.js: the screens. Stored cells become S, S is drawn, and taps become new cells.
   Every change goes one way: tap -> Store.set -> apply -> render. Sync uses the same path, so the screens never differ. */

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';'); // entries are text, never markup
const TABS = [['today', 'Today'], ['tasks', 'Study'], ['gym', 'Gym'], ['money', 'Money'], ['week', 'Week'], ['goals', 'Goals']];
let D = { id: null, rep: '', later: false, day: null, ids: [] };               // to-do: the one in the form, whether "Later" is open, and the order on the screen
let T = { open: undefined, done: false, order: null, type: 'Exam', id: null }; // study: the open course, and the entry in the form
let C = null;                                                                 // study: the course in the form
const NO_SET = { type: null, id: null, open: null, set: null, kg: '', reps: '', mins: null, note: '' };
let B = { kind: 'class' };                                                     // the block of the 24 hours in the form
let shown = { day: '', ids: new Set(), list: false };                         // the 24-hour bar: what is on it, and whether its list is open
let G = { ...NO_SET };                                                        // gym: the workout, the open exercise and its next set
let P = { open: null, by: null, at: null };                                   // exercise progress: the open one, what the chart shows, the chosen workout
let M = { kind: 'expense', cat: null, id: null };                             // the money form
let H = [];                                                                   // the habits in the goals form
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
    else if (a.k === 'block') { putBlock(d, null, { ...spanOf(a.kind, date, a.from, a.to), kind: a.kind, sub: a.sub, note: a.note }); if (a.habit) cell('h.' + a.habit, () => true); }
    else if (a.k === 'todo') doc('todos', newTodo(a.title, a.day || date, a.rep, at++));
    else if (a.k === 'task') { const course = courseOf(a.title, a.due); doc('tasks', { title: a.title, type: a.type, due: a.due, done: null, course, at: Date.now() }); T.order = null; T.open = course || ''; }
    else if (a.k === 'gym') { // "upper 75" after you logged sets for upper sets the minutes of that workout
      const w = ['Upper', 'Lower'].includes(a.type) && list(S.gym, x => x.date === date && x.type === a.type)[0];
      doc('gym', { ...(w ? plainDoc('gym', w.id) : { date, type: a.type, note: '', ex: [], at: Date.now() }), mins: a.mins }, w ? w.id : undefined);
    }
    else if (a.k === 'money') doc('money', { date, kind: a.kind, amount: a.amount, cat: a.cat || rank('expense')[0], note: a.note || '', at: Date.now() });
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
    const w = S.gym[id] || list(S.gym, x => x.date === b.date && x.type === b.note && (x.from == null || ['Upper', 'Lower'].includes(x.type)))[0];
    d.set(docKey('gym', w?.id || uid()), { ...(w ? plainDoc('gym', w.id) : { date: b.date, note: '', ex: [], at: Date.now() }), type: b.note, from: b.from, mins: b.to - b.from });
    return;
  }
  const sub = b.kind === 'study' ? habitOf(b.sub)?.id || b.sub || null : null, open = old ? 0 : noTime(b.date).find(x => x.kind === b.kind && x.sub === sub)?.h || 0, h = (b.to - b.from) / 60;
  d.set(docKey('blocks', id || uid()), { date: b.date, kind: b.kind, from: b.from, to: b.to, sub, note: b.note || '', rep: b.rep || '', end: b.end || null, off: b.off || {}, at: old?.at || Date.now() });
  countHours(d, { ...b, sub }, 1, b.kind === 'sleep' ? (h * 60 >= NAP ? open : 0) : place ? Math.min(open, h) : 0); // the night takes the place of the hours you typed for it
}
const newTodo = (title, day, rep = '', at = Date.now()) => ({ title, day, on: day, rep, log: {}, at });
function stepBy(k, n) {
  const d = S.days[S.date];
  if (k === 'sleep') return saveDay({ sleep: d?.sleep == null ? S.goals.sleep : Math.min(24, Math.max(0, d.sleep + n)) });
  const was = (k === 'rest' ? d?.rest : d?.subj[k]) || 0, now = tidy(was + n), habit = S.goals.habits.some(h => h.id === k);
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
  if (state === 'error') return 'Sync needs you: see Goals';
  return n ? `${plural(n, 'change')} to sync` : `Synced ${clockTime(Store.meta.sync.at)}`;
}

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

function render() {
  const t = today(), mon = monday(S.date), off = Math.round((parse(monday(t)) - parse(mon)) / 6048e5), f = facts(mon), tab = S.tab;
  drawHeader(t, mon, off);
  document.querySelectorAll('.v').forEach(v => { v.hidden = v.id !== 'v-' + tab; });
  for (const a of $('tabs').children) if (a.hash === '#' + tab) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  drawQuick(tab);
  if (tab === 'today') drawToday(t, off, f);
  if (tab === 'tasks') drawStudy(off, f);
  if (tab === 'gym') drawGym(mon);
  if (tab === 'money') drawMoney(mon, off);
  if (tab === 'week') drawWeek(mon, off);
  if (tab === 'goals') drawSync();
}
function drawHeader(t, mon, off) {
  $('title').textContent = off === 0 ? 'This week' : off === 1 ? 'Last week' : nice(mon, DM) + ' – ' + nice(add(mon, 6), DM);
  $('sub').textContent = syncText() || 'Ring = habits done, dot = workout';
  $('next').disabled = off === 0;
  html('days', WEEKDAYS.map((n, i) => {
    const k = add(mon, i), d = S.days[k], habits = S.goals.habits, done = habits.filter(h => d?.habits[h.id]).length, trained = Object.values(S.gym).some(q => q.date === k);
    return `<button type="button" data-day="${k}" ${k > t ? 'disabled' : ''} aria-pressed="${k === S.date}" aria-label="${esc(nice(k))}, ${done} of ${plural(habits.length, 'habit')}${trained ? ', workout' : ''}"><span>${n}</span>${ring(done / habits.length, parse(k).getDate())}<i class="${trained ? 'dot' : ''}"></i></button>`;
  }).join(''));
}
function preview() {
  const v = $('q').value.trim();
  if (!v) return html('qp', Store.cells.size < 40 ? '<span class="soft">Also: sleep 23:30-7, upper 60, exam calculus 28 dec</span>' : '');
  const r = readLine(v), first = r.list[0];
  if (!first) return html('qp', '');
  const ask = r.list.length === 1 && first.k === 'money' && !first.cat;
  return html('qp', (r.date === today() ? '' : `<span class="pill">${esc(nice(r.date))}</span>`) + (ask
    ? `<span class="pill">${nt(first.amount)} on</span>` + rank('expense').map(c => `<button type="button" data-c="${esc(c)}">${esc(c)}</button>`).join('')
    : r.list.map(a => `<span class="pill">${esc(label(a))}</span>`).join('')));
}
function drawQuick(tab) {
  $('qf').hidden = $('qp').hidden = tab === 'week' || tab === 'goals';
  preview();
  const seen = {};
  for (const x of list(S.money, m => m.kind === 'expense')) (seen[[x.cat, x.note || '', x.amount].join('|')] ??= { x, n: 0 }).n++;
  repeats = Object.values(seen).sort((a, b) => b.n - a.n || (b.x.at || 0) - (a.x.at || 0)).slice(0, 4).map(o => o.x);
  $('again').hidden = !repeats.length || (tab !== 'today' && tab !== 'money');
  html('again', '<span class="soft">Again:</span>' + repeats.map((x, i) => `<button type="button" data-r="${i}">${esc(cap(x.note || x.cat))} ${nt(x.amount)}</button>`).join(''));
  tick();
  $('banner').hidden = !installEvent || tab !== 'today' || !!Store.meta.nobanner;
}
function drawToday(t, off, f) {
  const d = S.days[S.date], g = S.goals;
  const step = (k, v, n) => `<button type="button" class="ic" data-step="${esc(k)}" data-d="-.5" aria-label="Less ${esc(n)}" ${v ? '' : 'disabled'}>−</button><output>${v ? dur(v) : '–'}</output><button type="button" class="ic up" data-step="${esc(k)}" data-d=".5" aria-label="More ${esc(n)}">+</button>`;
  const play = h => `<button type="button" class="ic" data-run="${esc(h.id)}" aria-label="Start the timer for ${esc(h.name)}"><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M7 4.5v15l12-7.5z" fill="var(--act)"/></svg></button>`;
  const that = S.date === t ? '' : ', ' + nice(S.date);
  drawHours(); drawTodos(); $('todoh').textContent = 'To-do' + that; $('dayname').textContent = 'Habits' + that;
  $('daystudy').textContent = d?.study ? dur(d.study) + ' of study' : '';
  const days = h => { const n = streak(h.id).now; return n > 1 ? `<small>${n}-day streak</small>` : ''; };
  html('habits', `<div class="hab"><b>Sleep</b>${step('sleep', d?.sleep, 'sleep')}</div>`
    + g.habits.map(h => `<div class="hab"><button type="button" class="tick" data-h="${esc(h.id)}" aria-pressed="${!!d?.habits[h.id]}"><i></i><span><b>${esc(h.name)}</b>${days(h)}</span></button>${isStudy(h) ? step(h.id, d?.subj[h.id], h.name) + play(h) : ''}</div>`).join('')
    + Object.values(S.courses).filter(c => d?.subj[c.id] > 0).map(c => `<div class="hab"><b>${esc(c.name)}</b>${step(c.id, d.subj[c.id], c.name) + play(c)}</div>`).join('')
    + (d?.rest > 0 ? `<div class="hab"><b>Other study</b>${step('rest', d.rest, 'other study')}</div>` : ''));
  if (!noteDate) setValue('note', d?.note);
  $('kpis').hidden = off !== 0;
  if (off === 0) html('kpis', tiles(f));
  chips('tmode', [['free', 'Free'], ['25/5', 'Pomodoro 25/5'], ['50/10', 'Pomodoro 50/10']], 'tmode', Store.meta.tmode || 'free');
  html('soon', openTasks().filter(x => x.due).slice(0, 4).map(taskRow).join('') || '<p class="soft">No deadlines. Type "exam calculus 28 dec" above to add one.</p>');
}
function tiles(f) { // the week in four numbers, plus the focus. What remains counts until Sunday, today included
  const g = S.goals, n = 7 - weekday(today()), fo = metric(S.focus, f), e = evaluate(f.mon), study = g.study - f.study, gym = g.gym - f.gym, more = f.spent - e.p.spent;
  const tile = (tab, name, big, small, share) => `<button type="button" class="k" data-tab="${tab}"><span>${name}</span><b>${big}</b><small>${esc(small)}</small>${share == null ? '' : bar(share)}</button>`;
  return tile('week', 'Week score', e.score ?? '–', e.score == null ? `${plural(Math.max(0, e.need - e.f.logged), 'more day')} needed` : 'out of 100, so far', e.score == null ? 0 : e.score / 100)
    + tile('tasks', 'Study', dur(f.study), study > 0 ? `${dur(study / n)} a day to reach ${dur(g.study)}` : `goal ${dur(g.study)} reached`, f.study / g.study)
    + tile('money', 'Spent', nt(f.spent), !e.p.spendN ? 'this week' : Math.abs(more) < 1 ? 'same as last week by now' : `${nt(Math.abs(more))} ${more > 0 ? 'more' : 'less'} than last week by now`, null)
    + tile('gym', 'Workouts', `${f.gym}<em>/${esc(g.gym)}</em>`, gym > 0 ? 'Next: ' + nextType().toLowerCase() : 'goal reached', f.gym / g.gym)
    + (fo ? `<button type="button" class="k wide" data-tab="week"><span>Focus: ${esc(fo.name)}</span><small>${esc(fo.text)}</small>${bar(fo.r)}</button>` : '');
}

/* ---------- the 24 hours of a day: what you did and when ---------- */
const nowMin = () => minuteOf(Date.now());
const kdot = kind => `<i class="kdot k-${kind}"></i>`;
const times = b => `${clock(b.from)}–${clock(b.to)}`;
const blockRow = b => `<div class="task"><span class="act">${kdot(b.kind)}<span><b>${esc(nameOf(b))}</b><small>${esc([times(b), dur((b.to - b.from) / 60) + (b.z - b.a < b.to - b.from ? `, ${dur((b.z - b.a) / 60)} on this day` : ''), nameOf(b) !== KINDS[b.kind] && KINDS[b.kind], b.rep && rhythm({ rep: b.rep, on: b.date }), S.date === today() && b.a >= nowMin() && 'still to come'].filter(Boolean).join(' · '))}</small></span></span>${b.live ? '<span class="when near">Timer is on</span>' : `<button type="button" class="link" data-be="${esc(b.id)}/${b.day}" aria-label="Edit ${esc(nameOf(b))}, ${times(b)}">Edit</button>`}</div>`;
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
  html('hkey', Object.keys(KINDS).map(k => [k, rows.filter(b => b.kind === k)]).filter(x => x[1].length).map(([k, own]) => { const m = covered(own, until); return `<span>${kdot(k)}${KINDS[k]}${m ? ` <b>${dur(m / 60)}</b>` : ''}</span>`; }).join(''));
  html('hopen', open.length ? '<span class="soft">No time yet:</span>' + open.map((x, i) => `<button type="button" data-nt="${i}">${esc(nameOf(x))} ${dur(x.h)}</button>`).join('') : '');
  const add = '<button type="button" class="link" data-ha="1">Add</button>';
  html('hlist', rows.length ? fold({ key: 'hl', id: '1', open: shown.list, title: 'What you did', sub: `<small>${rows.length === 1 ? '1 entry' : rows.length + ' entries'}, ${empty ? dur(empty / 60) + ' still empty' : 'nothing empty'}</small>`, tail: add, body: () => rows.map(blockRow).join('') })
    : `<div class="row"><p class="soft">Tap the bar to fill in ${live ? 'your day' : 'this day'}, or type "class 8-12, lunch 12-13" above.</p>${add}</div>`);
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
function addHours() { // without a place on the bar: the last hour, or since the last block ended
  if (S.date !== today()) return openFree(720, freeAt(barRows(S.date), 720));
  const to = nowMin();
  return openFree(720, [Math.max(0, to - 60, ...barRows(S.date).filter(b => b.z < to).map(b => b.z)), to]);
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
  drawWhat(b.kind === 'gym' ? b.note : b.sub); drawHourForm(); openForm('hourd');
}
function drawWhat(value) { // the subject of study, or the kind of workout
  const rows = B.kind === 'gym' ? GYM_TYPES.map(x => [x, x]) : [...S.goals.habits.filter(isStudy), ...coursesOf(termNow()?.id).filter(c => !habitOf(c.id))].map(x => [x.id, x.name]);
  if (B.kind !== 'gym') { if (value && !rows.some(x => x[0] === value)) rows.push([value, subject(value)]); rows.push(['', 'Other study']); }
  $('hwhatn').textContent = B.kind === 'gym' ? 'Workout' : 'Subject';
  html('hwhat', rows.map(([v, n]) => `<option value="${esc(v)}">${esc(n)}</option>`).join(''));
  $('hwhat').value = value ?? (B.kind === 'gym' ? nextType() : B.id || B.place ? '' : list(S.blocks, b => b.kind === 'study')[0]?.sub ?? rows[0][0]);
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
  const b = { kind, ...spanOf(kind, B.day, from, to), sub: kind === 'study' ? what || null : null, note: kind === 'gym' ? what : loose(kind) ? $('hnote').value.trim() : '', rep: loose(kind) ? B.rep : '' }, old = S.blocks[B.id];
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
  return `<div class="task${on ? ' done' : ''}"><button type="button" class="tick" data-to="${esc(x.id)}" aria-pressed="${on}"><i></i><span><b>${esc(x.title)}</b>${about && `<small>${esc(about)}</small>`}</span></button><button type="button" class="link" data-oe="${esc(x.id)}" aria-label="Edit ${esc(x.title)}">Edit</button></div>`;
}
function drawTodos() {
  const now = todosOn(S.date).map(x => x.id), next = S.date === today() ? todosAfter(S.date) : [];
  if (D.day !== S.date) { D.day = S.date; D.ids = now; }
  D.ids = [...D.ids.filter(id => now.includes(id)), ...now.filter(id => !D.ids.includes(id))]; // a row keeps its place while the tab is open, so a tick does not make the list jump
  const rows = D.ids.map(id => S.todos[id]);
  $('todon').textContent = rows.length ? `${rows.filter(x => x.log?.[S.date]).length} of ${rows.length} done` : '';
  html('todos', rows.map(todoRow).join('') || `<p class="soft">${next.length ? 'Nothing left for today.' : 'What do you want to get done besides study? Words like "tomorrow" or "every Sunday" set the date.'}</p>`);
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
function openTodo(x) { D.id = x.id; D.rep = x.rep; $('otitle').value = x.title; $('oday').value = x.day || x.on; drawRepeat(); openForm('todod'); }
$('todoef').onsubmit = async e => {
  e.preventDefault();
  const { id, ...x } = S.todos[D.id], title = $('otitle').value.trim(), date = $('oday').value, moved = date !== (x.day || x.on), { rep } = D;
  if (!title) return;
  // Another date plans it again. A finished one comes back when you let it repeat.
  const day = moved ? date : x.day || nextDay(rep, date, Object.keys(x.log).sort().pop());
  if (await saveDocs([['todos', id, { ...x, title, day, on: moved || rep !== x.rep ? date : x.on, rep }]], 'Saved.')) $('todod').close();
};
$('odel').onclick = async () => { if (await saveDocs([['todos', D.id, null]], 'Deleted.')) $('todod').close(); };

/* ---------- study: every course holds its own exams and tasks ---------- */
const urgent = t => (isDone(t) || !t.due || daysTo(t.due) > 2 ? '' : daysTo(t.due) < 0 ? ' late' : ' near');
// On Today: the nearest deadlines of all courses.
const taskRow = t => `<div class="task"><button type="button" class="tick" data-tk="${esc(t.id)}" aria-pressed="false"><i></i><span><b>${esc(t.title)}</b><small>${S.courses[t.course] ? esc(S.courses[t.course].name) + ', ' : ''}${esc(t.type)}, ${esc(nice(t.due))}</small></span></button><span class="when${urgent(t)}">${countdown(t.due)}</span></div>`;
// Inside a course. An exam whose day has passed is done by itself, so its circle cannot be tapped.
const itemRow = t => {
  const when = t.done ? `Done ${nice(t.done, DM)}` : isDone(t) ? `Was on ${nice(t.due, DM)}` : t.due ? `${nice(t.due)}, ${countdown(t.due).toLowerCase()}` : 'No date';
  return `<div class="task${isDone(t) ? ' done' : ''}"><button type="button" class="tick" data-tk="${esc(t.id)}" aria-pressed="${isDone(t)}" ${isDone(t) && !t.done ? 'disabled' : ''}><i></i><span><b>${esc(t.title)}</b><small class="when${urgent(t)}">${esc(when)}</small></span></button><button type="button" class="link" data-te="${esc(t.id)}" aria-label="Edit ${esc(t.title)}">Edit</button></div>`;
};
// One course: closed it shows what comes next, open it shows everything in it. Without a course: what belongs to none.
function courseRow(c, f) {
  const id = c?.id || '', x = itemsOf(id), [next] = x.open, hours = sum(f.subj.filter(s => s.id === id || (c && s.id === habitOf(id)?.id)), s => s.h), about = [c?.ilearn !== c?.name && c?.ilearn, c?.teacher, c?.pct != null && `iLearn ${c.pct}%`].filter(Boolean).map(esc).join(' · ');
  const part = type => {
    const rows = x.open.filter(t => (t.type === 'Exam') === (type === 'exam'));
    return `<div class="row part"><h3>${cap(type)}s</h3><button type="button" class="link" data-ta="${cap(type)}" data-of="${esc(id)}">Add ${type}</button></div>${rows.map(itemRow).join('') || `<p class="soft">No ${x.done.some(t => (t.type === 'Exam') === (type === 'exam')) ? 'open ' : ''}${type}s${x.total ? '' : ' yet'}.</p>`}`;
  };
  return fold({ key: 'co', id, open: T.open === id, lead: ring(x.total ? x.done.length / x.total : 0, x.total ? `${x.done.length}/${x.total}` : '–'), title: c?.name || 'Other exams and tasks',
    sub: next ? `<small class="when${urgent(next)}">${esc(next.title)}: ${countdown(next.due).toLowerCase()}</small>` : x.total ? '<small>All done</small>' : about && `<small>${about}</small>`,
    tail: c ? `<button type="button" class="link" data-ce="${esc(id)}" aria-label="Edit ${esc(c.name)}">Edit</button>` : '',
    body: () => (x.total && about ? `<p class="soft">${about}</p>` : '') + part('exam') + part('task')
      + (x.done.length ? `<button type="button" class="link part" data-dn="1" aria-expanded="${T.done}">${T.done ? 'Hide' : 'Show'} ${x.done.length} done</button>${T.done ? x.done.map(itemRow).join('') : ''}` : '')
      + (c ? `<div class="row part"><span class="soft">${hours ? `${dur(hours)} of study` : 'No study time'} this week</span><button type="button" data-run="${esc(id)}" ${S.timer?.sub === id ? 'disabled' : ''}>${S.timer?.sub === id ? 'Timer is on' : 'Start timer'}</button></div>` : '') });
}
// The order stays while the tab is open, so a row does not jump away after a tick.
function courseOrder(term) {
  const now = byNeed(term);
  if (T.order?.term !== term) T.order = { term, ids: now };
  return [...T.order.ids.filter(id => now.includes(id)), ...now.filter(id => !T.order.ids.includes(id))];
}
function drawStudy(off, f) {
  const next = openTasks().find(t => t.type === 'Exam' && t.due), t = termNow(), sem = semester(t), many = terms().length > 1, g = S.goals;
  $('nextexam').hidden = !next;
  if (next) { const n = daysTo(next.due); html('nextexam', `<span class="soft">Next exam${S.courses[next.course] ? ', ' + esc(S.courses[next.course].name) : ''}</span><p class="huge">${n ? `${n}<em> ${n === 1 ? 'day' : 'days'}</em>` : 'Today'}</p><b>${esc(next.title)}</b><p class="soft">${esc(nice(next.due, { weekday: 'long', day: 'numeric', month: 'long' }))}</p>`); }
  $('cterms').hidden = !many; chips('cterms', terms().map(x => [x.id, x.name]), 'term', t?.id);
  $('cweek').hidden = !t; $('cweek').textContent = !sem ? 'Set the first day of class' : cap(many ? sem.text : `${t.name}, ${sem.text}`);
  html('cbar', sem ? bar(sem.share) : '');
  const ids = courseOrder(t?.id ?? null).filter(id => id || itemsOf('').total);
  $('chint').hidden = !ids.length || ids.some(id => itemsOf(id).total);
  if (T.open === undefined) T.open = ids[0] ?? null; // at the start the most urgent course is open
  html('clist', ids.map(id => courseRow(S.courses[id], f)).join('') || '<p class="soft">No courses yet. Add one, or import them from iLearn.</p>');

  const rows = f.subj.filter(x => x.h > 0).sort((a, b) => b.h - a.h), rest = tidy(f.study - sum(rows, x => x.h));
  $('stotal').textContent = `${dur(f.study)} of ${dur(g.study)}`; $('sweek').textContent = off === 0 ? 'Study time this week' : 'Study time that week';
  html('stime', bar(f.study / g.study) + [...rows, ...(rest > 0 ? [{ name: 'Other study', h: rest }] : [])].map(x => `<div class="cat"><div class="row"><span>${esc(x.name)}</span><b>${dur(x.h)}</b></div>${bar(x.h / Math.max(rest, rows[0]?.h || 0))}</div>`).join('')
    + (f.study ? '' : '<p class="soft">Nothing yet. Open a course and start its timer, or type "calculus 1h" above.</p>'));
}

/* ---------- the forms of the study screen ---------- */
function drawTaskForm() { $('taskh').textContent = `${T.id ? 'Edit' : 'Add'} ${T.type.toLowerCase()}`; $('ttitle').placeholder = T.type === 'Exam' ? 'Midterm' : 'Homework 3'; $('tdel').hidden = !T.id; chips('ttypes', [['Exam', 'Exam'], ['Task', 'Task']], 'tt', T.type); }
function openTask(t) { // a stored one, or { type, course } for a new one
  const own = S.courses[t.course], rows = coursesOf(termNow()?.id);
  if (own && !rows.includes(own)) rows.push(own); // from another semester
  Object.assign(T, { type: t.type, id: t.id || null });
  html('tcourse', '<option value="">No course</option>' + rows.map(c => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('') + '<option value="todo">Not study: put it in To-do</option>');
  $('tcourse').value = own ? own.id : ''; $('ttitle').value = t.title || ''; $('tdue').value = t.due || '';
  drawTaskForm(); openForm('taskd');
}
function showCourse(id) { T.open = id || ''; T.order = null; render(); document.querySelector(`[data-co="${CSS.escape(T.open)}"]`)?.scrollIntoView({ block: 'center' }); }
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
  $('taskd').close(); showCourse(course);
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
  const old = S.courses[C], id = C || uid(), name = $('cname').value.trim(), termName = $('cterm').value.trim() || termNow()?.name || 'This semester', term = termId(termName);
  if (!name) return;
  const rows = [['courses', id, { name, ilearn: $('cilearn').value.trim(), teacher: $('cteacher').value.trim(), term, pct: old?.pct ?? null, at: old?.at || Date.now() }]];
  if (!S.terms[term]) rows.push(['terms', term, { name: termName, start: null, weeks: 16 }]);
  if (!await saveDocs(rows, 'Course saved.')) return;
  $('coursed').close(); S.term = term; if (old) render(); else showCourse(id);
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

/* ---------- gym: an exercise is added once, after that you only log sets ---------- */
const gymType = () => S.gym[G.id]?.type || G.type || list(S.gym, x => x.date === S.date)[0]?.type || nextType();
const workout = () => S.gym[G.id] || list(S.gym, x => x.date === S.date && x.type === gymType())[0] || null; // the one you are in, on the chosen day
const setsNow = name => (workout()?.ex || []).filter(x => sameName(x.name, name)).flatMap(setsOf);
const lastSets = name => lastTime(name, S.date, workout()?.id);
const usualMins = type => list(S.gym, x => x.type === type)[0]?.mins || 60;
// Stores a change to this workout. The first set, or "Log workout", creates it.
function saveWorkout(change, message) {
  const w = workout(), id = w?.id || uid(), type = gymType();
  G.id = id;
  return saveDocs([['gym', id, { ...(w ? plainDoc('gym', id) : { date: S.date, type, mins: G.mins || usualMins(type), note: G.note, ex: [], at: Date.now() }), ...change }]], message);
}
const savePlan = (type, names, off, message) => saveDocs([['plans', planId(type), { list: names, off }]], message);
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
function drawGym(mon) {
  const type = gymType(), w = workout(), names = exercisesOf(type);
  for (const x of w?.ex || []) if (!names.some(n => sameName(n, x.name))) names.push(x.name);
  if (G.open == null) openExercise(names.find(n => !setsNow(n).length) || '');
  chips('gtypes', GYM_TYPES.map(x => [x, x]), 'g', type);
  $('gymh').textContent = S.date === today() ? 'Workout' : 'Workout, ' + nice(S.date);
  html('exs', names.map(exerciseRow).join('') || (['Swimming', 'Badminton'].includes(type) ? '' : '<p class="soft">Add your exercises once. They stay here, and next time you only log sets.</p>'));
  $('exf').hidden = !names.length && ['Swimming', 'Badminton'].includes(type);
  setValue('gmins', w?.mins ?? G.mins ?? usualMins(type)); setValue('gdate', w?.date || S.date); setValue('gnote', w ? w.note : G.note);
  $('gsave').hidden = !!w; $('gdel').hidden = $('gsaved').hidden = !w;
  html('glist', list(S.gym, inWeek(mon)).map(x => `<div class="item"><div class="row"><b>${esc(x.type)}, ${esc(x.mins)} min</b><button type="button" class="link" data-ge="${esc(x.id)}" aria-label="Edit ${esc(x.type)}, ${esc(nice(x.date))}">Edit</button></div><p class="soft">${esc(nice(x.date))}${x.note ? ' · ' + esc(x.note) : ''}</p>${(x.ex || []).map(e => `<p>${esc([e.name, setText(setsOf(e))].filter(Boolean).join(': '))}</p>`).join('')}</div>`).join('') || '<p class="soft">None logged yet. Type "upper 60" above to add one fast.</p>');
  drawProgress();
}
function exerciseRow(name) {
  const now = setsNow(name), last = lastSets(name), open = !!G.open && sameName(G.open, name), n = (G.set ?? now.length) + 1;
  const num = (field, label, by) => `<div class="num"><span>${label}</span><button type="button" class="ic" data-gn="${field}" data-d="${-by}" aria-label="Less ${label}">−</button><input type="number" inputmode="decimal" min="0" step="any" data-gf="${field}" value="${esc(G[field])}" aria-label="${label}"><button type="button" class="ic" data-gn="${field}" data-d="${by}" aria-label="More ${label}">+</button></div>`;
  return fold({ key: 'xo', id: name, open, title: name, lead: ring(last ? now.length / last.sets.length : now.length ? 1 : 0, last ? `${now.length}/${last.sets.length}` : now.length),
    sub: `<small>${now.length ? esc(setText(now)) : last && !open ? 'Last time: ' + esc(setText(last.sets)) : 'No sets yet'}</small>`,
    tail: `<button type="button" class="link" data-xe="${esc(name)}" aria-label="Edit ${esc(name)}">Edit</button>`,
    body: () => (last ? `<p class="soft">Last time, ${esc(nice(last.date))}: ${esc(setText(last.sets))}</p>` : '')
      + `<form class="setf">${num('kg', 'kg', 2.5)}${num('reps', 'reps', 1)}<button class="go">${G.set == null ? 'Add' : 'Save'} set ${n}</button>${G.set == null ? '' : '<button type="button" data-gx="1">Remove this set</button>'}</form>`
      + `<div class="rest"><span class="soft">Rest</span>${[[60, '1:00'], [90, '1:30'], [120, '2:00'], [180, '3:00']].map(([s, t]) => `<button type="button" data-rest="${s}" class="${rest?.total === s ? 'on' : ''}" aria-pressed="${rest?.total === s}">${t}</button>`).join('')}</div>`
      + (now.length ? `<div class="chips sets">${now.map((s, i) => `<button type="button" data-gs="${i}" class="${G.set === i ? 'on' : ''}" aria-pressed="${G.set === i}" aria-label="Change set ${i + 1}: ${esc(setText([s]))}"><small>${i + 1}</small> ${esc(setText([s]))}</button>`).join('')}</div>` : '') }); // below the button, so the button does not move when a set is added
}
$('exs').addEventListener('focusin', e => { if (e.target.dataset.gf) e.target.select(); }); // the next key replaces the number
$('exs').oninput = e => { const f = e.target.dataset.gf; if (f) G[f] = e.target.value; };
$('exs').onsubmit = e => { e.preventDefault(); if (!matchMedia('(hover:hover)').matches) document.activeElement?.blur(); saveSet(); }; // blur closes the phone keyboard
$('exf').onsubmit = async e => {
  e.preventDefault();
  const type = gymType(), names = exercisesOf(type), typed = $('exnew').value.trim(), name = names.find(n => sameName(n, typed)) || typed;
  if (!name) return;
  if (!names.includes(name) && !await savePlan(type, [...names, name], (S.plans[planId(type)]?.off || []).filter(n => !sameName(n, name)), name + ' added.')) return;
  $('exnew').value = ''; openExercise(name); render();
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
    for (const type of GYM_TYPES) { const names = exercisesOf(type); if (names.some(n => sameName(n, from))) rows.push(['plans', planId(type), { list: unique(names.map(to)), off: (S.plans[planId(type)]?.off || []).filter(n => !sameName(n, name)) }]); }
    if (!await saveDocs(rows, 'Renamed.')) return;
    if (G.open && sameName(G.open, from)) G.open = name;
    if (P.open && sameName(P.open, from)) P.open = name;
  }
  $('exd').close(); render();
};
$('exoff').onclick = async () => {
  const type = gymType(), off = S.plans[planId(type)]?.off || [];
  if (await savePlan(type, exercisesOf(type).filter(n => !sameName(n, renaming)), [...off, renaming], renaming + ' is off the list.')) { $('exd').close(); G.open = ''; render(); }
};
const okDate = v => { const ok = !!v && v <= today(); say(ok ? '' : 'Choose today or an earlier date.', 1); return ok; };
// Minutes and note are saved as soon as you leave the field. Before the workout exists they wait in G.
$('gmins').onchange = e => { if (!e.target.reportValidity()) return; if (workout()) saveWorkout({ mins: +e.target.value }, 'Minutes saved.'); else G.mins = +e.target.value; };
$('gnote').onchange = e => { const note = e.target.value.trim(); if (workout()) saveWorkout({ note }, 'Note saved.'); else G.note = note; };
$('gdate').onchange = async e => {
  const date = e.target.value, w = workout();
  if (!okDate(date)) { e.target.value = w?.date || S.date; return; }
  if (w && !await saveWorkout({ date }, `Moved to ${nice(date)}.`)) return;
  goDate(date);
};
$('gymf').onsubmit = e => { e.preventDefault(); if (!workout()) saveWorkout({ mins: +$('gmins').value, note: $('gnote').value.trim() }, 'Workout saved.'); };
$('gdel').onclick = () => { const { id } = workout(); G = { ...NO_SET }; saveDocs([['gym', id, null]], 'Workout deleted.'); };

/* ---------- exercise progress ---------- */
const MEASURES = [['kg', 'Weight', 'kg'], ['reps', 'Reps', 'rep'], ['n', 'Sets', 'set'], ['volume', 'Total kg', 'kg']]; // the field, the button, the unit
const short = v => (v >= 1e4 ? (v / 1000).toFixed(1) + 'k' : v.toLocaleString('en-US'));
function drawProgress() {
  const names = {};
  for (const g of list(S.gym)) for (const x of g.ex || []) names[x.name.trim().toLowerCase()] ??= x.name.trim(); // newest first
  const all = Object.values(names).map(name => [name, sessionsOf(name)]).filter(x => x[1].length);
  html('names', Object.values(names).map(n => `<option value="${esc(n)}">`).join(''));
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
function drawMoney(mon, off) {
  const month = S.range === 'month', mn = nice(S.date, { month: 'long' }), wk = off === 0 ? 'this week' : 'that week';
  const pool = list(S.money, month ? x => x.date.startsWith(S.date.slice(0, 7)) : inWeek(mon)), out = pool.filter(m => m.kind === 'expense'), spent = sum(out, m => m.amount), inc = sum(pool, m => (m.kind === 'income' ? m.amount : 0)), cats = tally(out);
  chips('ranges', [['week', 'Week'], ['month', mn]], 'range', S.range);
  $('mleft').textContent = `${nt(spent)} spent ${month ? 'in ' + mn : wk}`;
  const days = WEEKDAYS.map((n, i) => { const k = add(mon, i), v = sum(out.filter(m => m.date === k), m => m.amount); return { v, t: v >= 1000 ? (v / 1000).toFixed(1) + 'k' : Math.round(v), l: n, on: k === S.date }; });
  html('msum', `<p class="soft">${inc ? `Income ${nt(inc)}, so ${inc >= spent ? nt(inc - spent) + ' kept' : nt(spent - inc) + ' more out than in'}.` : 'No income logged.'}</p>` + (month || !spent ? '' : chart(days))
    + cats.map(([c, v]) => `<div class="cat"><div class="row"><span>${esc(c)}</span><b>${nt(v)}</b></div>${bar(v / cats[0][1])}</div>`).join(''));
  const rk = rank(M.kind);
  chips('kinds', [['expense', 'Spent'], ['income', 'Received']], 'k', M.kind); chips('mcats', rk.map(c => [c, c]), 'cat', M.cat || rk[0]);
  $('moneyh').textContent = M.id ? 'Edit entry' : 'Add money'; $('mcancel').hidden = !M.id;
  html('mlist', pool.map(x => `<div class="item"><div class="row"><b>${x.kind === 'income' ? '+' : '−'}${nt(+x.amount || 0)}</b><span class="chips"><button type="button" data-me="${esc(x.id)}">Edit</button><button type="button" data-md="${esc(x.id)}">Delete</button></span></div><p class="soft">${esc(nice(x.date))} · ${esc(x.cat)}${x.note ? ' · ' + esc(x.note) : ''}</p></div>`).join('') || '<p class="soft">Nothing logged yet.</p>');
}
function drawWeek(mon, off) {
  const e = evaluate(mon), prev = evaluate(add(mon, -7)).score, s = e.score, best = e.areas.filter(a => a.s != null).sort((a, b) => b.s - a.s)[0], worst = e.fix[0], now = monday(today());
  $('score').hidden = s == null; $('score').textContent = s ?? '';
  $('verdict').textContent = s == null ? `Not enough entries to judge this week: ${plural(e.f.logged, 'day')} logged, and it needs at least ${e.need}. Tap an empty day above to fill it in.`
    : `out of 100${off === 0 && e.f.elapsed < 7 ? ' so far' : ''}. ${prev != null ? (s === prev ? 'Same score as the week before. ' : `${Math.abs(s - prev)} points ${s > prev ? 'up' : 'down'} on the week before. `) : ''}${worst ? `${worst.k} is what pulled you down most.` : `You met your goals; ${best.k.toLowerCase()} was strongest.`}${e.f.logged < e.f.elapsed ? ` You logged ${e.f.logged} of ${e.f.elapsed} days, and the gaps count as missed for habits and study.` : ''}`;
  html('areas', e.areas.map(a => `<div class="area"><div class="row"><b>${a.k}</b><b>${a.v ?? a.s ?? 'Not scored'}</b></div>${a.s == null ? '' : bar(a.s / 100)}<p class="soft">${esc(a.t)}</p></div>`).join(''));
  html('fix', e.fix.map(a => { const on = S.focus?.k === a.k && (a.k !== 'Habits' || S.focus.h === a.h); return `<li><p>${esc(a.a)}</p><button type="button" data-fo="${esc(a.k)}" data-id="${esc(a.h || '')}" class="${on ? 'on' : ''}" aria-pressed="${on}">${on ? 'Your focus now' : 'Make this my focus'}</button></li>`; }).join(''));
  const m = metric(S.focus, e.f), base = S.focus && monday(S.focus.since);
  $('fstat').textContent = m ? `Your focus since ${nice(S.focus.since, DM)}: ${m.name}, ${m.text}.${mon > base ? ` In the week you chose it: ${metric(S.focus, facts(base)).text}.` : ''}` : e.fix.length ? 'Choose one focus. It stays on Today until you change it.' : s == null ? 'Your advice appears here once there is enough data.' : 'Nothing urgent. Keep the same goals next week, or raise one of them a little.';
  html('trend', chart(Array.from({ length: 8 }, (_, i) => { const k = add(now, (i - 7) * 7); return { v: k === mon ? s : evaluate(k).score, l: nice(k, { day: 'numeric', month: 'numeric' }), tap: ['day', k === now ? today() : k], on: k === mon }; }), 100));
  html('streaks', S.goals.habits.map(h => { const x = streak(h.id); return `<div class="cat"><div class="row"><span>${esc(h.name)}</span><span><b>${plural(x.now, 'day')}</b> <span class="soft">best ${x.best}</span></span></div>${bar(x.best ? x.now / x.best : 0)}</div>`; }).join(''));
  const r = S.reviews[mon];
  $('review').hidden = !r; $('review').textContent = r?.text || '';
  $('ask').disabled = !(e.f.logged || e.f.gym || e.f.spendN);
}
function drawSync() {
  const cfg = Store.meta.sync, n = Store.pending();
  $('syncon').hidden = !cfg; $('syncf').hidden = !!cfg;
  $('synct').textContent = !cfg ? 'Now your entries live only on this device. Connect it to a private GitHub repo to use the same data on your phone and laptop.'
    : Sync.status.state === 'error' ? Sync.status.text : `Connected to ${cfg.owner}/${cfg.repo}. ${syncText()}.${n && Sync.status.state !== 'offline' ? ' It syncs by itself in a moment.' : ''}`;
  $('synct').classList.toggle('bad', !!cfg && Sync.status.state === 'error');
  $('inst').hidden = !installEvent;
}

/* ---------- study timer and Pomodoro ----------
   The timer cell is { sub, start } for a free timer. A Pomodoro adds len (minutes), kind ('work', 'break' or 'wait'),
   pause (break length), n (round) and by (the device that started it). Only that device closes a round, so two open
   devices never log the same round twice. The start time is stored, so it goes on while the app is closed. */
const clockText = s => { const h = Math.floor(s / 3600); return `${h ? h + ':' : ''}${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`; };
const setTimer = t => save({ 'settings/timer': t });
const logStudy = (sub, h, start) => addEntries([{ k: 'block', kind: 'study', sub: S.courses[sub] || S.goals.habits.some(x => x.id === sub) ? sub : null, note: '', from: minuteOf(start), to: minuteOf(start) + Math.max(1, Math.round(h * 60)) }], iso(new Date(start)));
let sound = null, rest = null, wake = null; // rest: the break between gym sets, only on this device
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
  if (h > 5) { location.hash = 'today'; $('q').value = `${subject(t.sub)} ${clock(minuteOf(t.start))}-${clock(nowMin())}`; preview(); return say(`The timer ran for ${dur(h)}. Correct the time above, then tap Add.`, 1); }
  return logStudy(t.sub, h, t.start);
}
$('stop').onclick = () => { const t = S.timer; wakeSound(); if (t.kind === 'break' || t.kind === 'wait') setTimer(newRound(t.sub, t.work, t.pause, t.n + 1)); else stopTimer(); };
$('drop').onclick = () => { const t = S.timer; setTimer(null); if (t.kind === 'break' || t.kind === 'wait') toast(`${plural(t.n, 'round')} done.`); else toast('Timer discarded.', () => setTimer(t)); };
function startRest(s) { wakeSound(); rest = { end: Date.now() + s * 1000, total: s }; navigator.wakeLock?.request('screen').then(w => { if (rest) wake = w; else w.release(); }, () => {}); render(); } // keep the screen on
function stopRest() { rest = null; wake?.release(); wake = null; render(); }
$('restadd').onclick = () => { rest.end += 15000; tick(); };
$('reststop').onclick = stopRest;

/* ---------- forms ---------- */
function goDate(d) { saveNote(); if (d > today()) d = today(); S.date = d; G = { ...NO_SET }; if (!M.id) $('mdate').value = d; render(); }
function sendQuick(cat) {
  const r = readLine($('q').value);
  if (!r.list.length) return undefined;
  if (cat) r.list[0].cat = cat;
  const wrong = r.list.map(a => a.k === 'block' && wrongTime({ kind: a.kind, ...spanOf(a.kind, r.date, a.from, a.to) })).find(Boolean);
  if (wrong) return say(wrong, 1);
  say(''); $('q').value = ''; addEntries(r.list, r.date);
  if (!matchMedia('(hover:hover)').matches) $('q').blur(); // close the phone keyboard
  return undefined;
}
$('q').oninput = preview;
$('qf').onsubmit = e => { e.preventDefault(); sendQuick(); };

let noteDate = '', noteTimer = 0; // the note is saved a moment after the last key
function saveNote() { clearTimeout(noteTimer); if (!noteDate) return; const d = noteDate; noteDate = ''; if ($('note').value !== (S.days[d]?.note ?? '')) saveDay({ note: $('note').value }, d); }
$('note').oninput = () => { noteDate = S.date; clearTimeout(noteTimer); noteTimer = setTimeout(saveNote, 500); };
$('note').onblur = saveNote;
// Forms that open over the page. A click next to one closes it; mousedown, so that selecting text in a field does not.
function openForm(id) { $(id).showModal(); say(''); }
for (const d of document.querySelectorAll('dialog')) d.addEventListener('mousedown', e => { if (e.target === d) d.close(); });
function resetMoney() { M = { kind: M.kind, cat: null, id: null }; $('monf').reset(); $('mdate').value = S.date; render(); }
$('mcancel').onclick = resetMoney;
$('monf').onsubmit = async e => {
  e.preventDefault();
  const date = $('mdate').value, id = M.id || uid();
  if (!okDate(date)) return;
  const ok = await saveDoc('money', id, { date, kind: M.kind, amount: +$('mamt').value, cat: M.cat || rank(M.kind)[0], note: $('mnote').value.trim(), at: S.money[id]?.at || Date.now() });
  if (ok) { goDate(date); resetMoney(); toast('Entry saved.'); }
};
function drawHabits() { $('habf').innerHTML = H.map((h, i) => `<div class="hr"><input data-hn="${i}" maxlength="30" value="${esc(h.name)}" aria-label="Habit name"><label><input type="checkbox" data-hs="${i}" ${h.study ? 'checked' : ''}>Study</label><button type="button" data-hx="${i}" aria-label="Remove ${esc(h.name || 'habit')}">×</button></div>`).join(''); }
function fillGoals() { for (const k of ['sleep', 'study', 'gym', 'hab']) $('o-' + k).value = S.goals[k] ?? ''; H = S.goals.habits.map(h => ({ id: h.id, name: h.name, study: isStudy(h) })); drawHabits(); }
$('habf').oninput = e => { const { hn, hs } = e.target.dataset; if (hn != null) H[hn].name = e.target.value; if (hs != null) H[hs].study = e.target.checked; };
$('addhab').onclick = () => { if (H.length >= 12) return say('12 habits is the most this can show.', 1); H.push({ id: uid(), name: '', study: false }); drawHabits(); return $('habf').querySelector('.hr:last-child input').focus(); };
$('goalf').onsubmit = async e => {
  e.preventDefault();
  const habits = H.map(h => ({ id: h.id, name: h.name.trim(), study: !!h.study })).filter(h => h.name), v = k => +$('o-' + k).value;
  if (!habits.length) return say('Add at least one habit.', 1);
  if (await save({ 'settings/goals': { sleep: v('sleep'), study: v('study'), gym: v('gym'), hab: v('hab'), habits } })) { fillGoals(); toast('Goals saved.'); }
  return undefined;
};

/* ---------- taps ---------- */
document.addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b || b.matches(':disabled')) return;
  const a = b.dataset, d = S.days[S.date];
  if (a.day) goDate(a.day);
  else if (a.h) saveDay({ ['h.' + a.h]: !d?.habits[a.h] });
  else if (a.step) stepBy(a.step, +a.d);
  else if (a.run) startTimer(a.run);
  else if (a.c) sendQuick(a.c);
  else if (a.r) { const x = repeats[a.r]; if (x) addEntries([{ k: 'money', kind: 'expense', amount: x.amount, cat: x.cat, note: x.note || '' }], S.date); }
  else if (a.to) saveDoc('todos', a.to, tickTodo(S.todos[a.to], S.date));
  else if (a.ha) addHours();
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
  else if (a.g) { G = { ...NO_SET, type: a.g }; render(); }
  else if (a.gn) { G[a.gn] = tidy((+G[a.gn] || 0) + +a.d) || ''; render(); }
  else if (a.gs) { const i = +a.gs, s = setsNow(G.open)[i]; if (G.set === i) openExercise(G.open); else Object.assign(G, { set: i, kg: s.kg ?? '', reps: s.reps ?? '' }); render(); }
  else if (a.gx) saveSet(true);
  else if (a.xe) { renaming = a.xe; $('exname').value = a.xe; openForm('exd'); }
  else if (a.pm) { P.by = a.pm; render(); }
  else if (a.pa) { P.at = a.pa; render(); }
  else if (a.k) { M.kind = a.k; M.cat = null; render(); }
  else if (a.cat) { M.cat = a.cat; render(); }
  else if (a.range) { S.range = a.range; render(); }
  else if (a.tab) location.hash = a.tab;
  else if (a.hx) { H.splice(+a.hx, 1); drawHabits(); }
  else if (a.fo) save({ 'settings/focus': b.getAttribute('aria-pressed') === 'true' ? null : { k: a.fo, h: a.id || null, since: today() } });
  else if (a.tmode) { Store.setMeta('tmode', a.tmode); render(); }
  else if (a.rest) startRest(+a.rest);
  else if (a.tt) { T.type = a.tt; drawTaskForm(); }
  else if (a.ta) openTask({ type: a.ta, course: a.of });
  else if (a.te) openTask(S.tasks[a.te]);
  else if (a.dn) { T.done = !T.done; render(); }
  else if (a.tk) { const { id, ...x } = S.tasks[a.tk]; saveDoc('tasks', id, { ...x, done: x.done ? null : today() }); if (!x.done) toast(x.title + ' done', () => saveDoc('tasks', id, x)); }
  else if (a.term) { S.term = a.term; T.open = null; render(); }
  else if (a.ce) openCourse(a.ce);
  else if (a.md) saveDocs([['money', a.md, null]], 'Deleted.');
  else if (a.ge) { const x = S.gym[a.ge]; goDate(x.date); G.id = x.id; render(); $('gymh').scrollIntoView({ block: 'center' }); }
  else if (a.me) { const x = S.money[a.me]; M = { kind: x.kind, cat: x.cat, id: x.id }; render(); $('mdate').value = x.date; $('mamt').value = x.amount; $('mnote').value = x.note || ''; $('moneyh').scrollIntoView({ block: 'center' }); }
  else if (a.install) installEvent?.prompt();
});
$('prev').onclick = () => goDate(add(monday(S.date), -1));
$('next').onclick = () => goDate(add(monday(S.date), 13));
$('nobanner').onclick = () => { Store.setMeta('nobanner', true); render(); };
addEventListener('keydown', e => { // "/" jumps to quick add
  if (e.key !== '/' || e.ctrlKey || e.metaKey || /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName)) return;
  if (document.querySelector('dialog[open]')) return;
  e.preventDefault();
  if ($('qf').hidden) { S.tab = 'today'; location.hash = 'today'; render(); }
  $('q').focus();
});

/* ---------- a week as text, to paste into a chat with Claude ---------- */
$('ask').onclick = async () => {
  const mon = monday(S.date), e = evaluate(mon);
  const text = `Review one week of my own tracker. Be an objective coach: say directly what went wrong, do not flatter, and back every point with a number from the data. Use simple English (B1 to B2), under 170 words: the verdict; the pattern that matters most (say it may be a coincidence, since one week is little data); then two concrete actions for next week, each with a day or a number. If a focus is set, say whether it moved. If days are missing, say what cannot be judged. Judge workouts only by consistency. Hours are decimal, money is NT$, elapsed = days counted.\n\n`
    + JSON.stringify({ goals: { ...S.goals, budget: undefined }, focus: S.focus && { since: S.focus.since, now: metric(S.focus, e.f), weekBefore: metric(S.focus, e.p) }, score: e.score, areas: e.areas.map(a => ({ area: a.k, score: a.s, facts: a.t })), thisWeek: e.f, weekBefore: facts(add(mon, -7)) });
  await copyText(text);
  toast('Copied. Paste it into a chat with Claude.');
};

/* ---------- backup file: the online tracker uses the same format, so its file can be imported here ---------- */
function backup() {
  const plain = o => Object.fromEntries(Object.entries(o).map(([id, { id: _, ...doc }]) => [id, doc]));
  return { exported: new Date().toISOString(), goals: S.goals, focus: S.focus, days: S.days, gym: plain(S.gym), plans: plain(S.plans), money: plain(S.money), reviews: plain(S.reviews), todos: plain(S.todos), blocks: plain(S.blocks), tasks: plain(S.tasks), courses: plain(S.courses), terms: plain(S.terms) };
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
  try { const text = await f.text(), x = JSON.parse(text); if (!x.days && (Array.isArray(x.courses) || Array.isArray(x.terms))) { await importCourses(text); return; } if (!x.days && !x.money && !x.gym) throw new Error(); const n = await restore(x); say(''); $('impd').close(); fillGoals(); toast(n ? `Imported ${plural(n, 'value')}.` : 'Nothing new in that file.'); }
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
  try { await Sync.connect(owner(), $('gh-pat').value.trim()); $('gh-pat').value = ''; toast('Connected. From now on it syncs by itself.'); }
  catch (x) { say(x.message, 1); }
  b.disabled = false; b.textContent = 'Connect'; render();
};
$('syncnow').onclick = () => Sync.run();
$('syncoff').onclick = async () => { await Sync.disconnect(); render(); toast('Sync is off on this device. Your entries stay here and on GitHub.'); };
Sync.on(() => { $('sub').textContent = syncText() || 'Ring = habits done, dot = workout'; if (S.tab === 'goals') drawSync(); });

/* ---------- start ---------- */
function route() { const h = location.hash.slice(1); S.tab = TABS.some(t => t[0] === h) ? h : 'today'; T.order = D.day = null; if (S.tab === 'goals') fillGoals(); render(); scrollTo(0, 0); }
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
  $('mdate').value = S.date;
  if (location.hostname.endsWith('.github.io')) $('gh-owner').value = location.hostname.split('.')[0];
  await addStart();
  Store.on((rows, from) => { if (from === 'sync' && rows.some(([k]) => k.startsWith('courses/') || k.startsWith('tasks/'))) addStart(); });
  $('tabs').innerHTML = TABS.map(([k, n]) => `<a href="#${k}">${n}</a>`).join('');
  links(); route(); $('main').hidden = false;
  if (location.search === '?add') $('q').focus(); // the "Quick add" shortcut on the app icon
  Sync.start();
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    if (navigator.serviceWorker.controller) navigator.serviceWorker.addEventListener('controllerchange', () => toast('A new version is ready.', () => location.reload(), 'Use it'));
    await navigator.serviceWorker.register('sw.js');
    await navigator.serviceWorker.ready;
    if (!Store.meta.offline) { Store.setMeta('offline', true); toast('Ready. This app now opens without internet.'); }
  }
})();
