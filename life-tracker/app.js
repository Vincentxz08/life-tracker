'use strict';
/* app.js: the screens. Stored cells become S, S is drawn, and taps become new cells.
   Every change goes one way: tap -> Store.set -> apply -> render. Sync uses the same path, so the screens never differ. */

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';'); // entries are text, never markup
const TABS = [['today', 'Today'], ['tasks', 'Study'], ['gym', 'Gym'], ['money', 'Money'], ['week', 'Week'], ['goals', 'Goals']];
let G = { type: null, ex: [], id: null };            // the workout form
let M = { kind: 'expense', cat: null, id: null };    // the money form
let T = { type: 'Task', id: null };                  // the task form
let C = null;                                        // the id of the course being edited
let H = [];                                          // the habits in the goals form
let repeats = [], exercise = '', installEvent = null, undoFn = null, toastTimer = 0, lastToday = today();

/* ---------- from stored cells to S ---------- */
function apply(key, v) {
  const [file, coll, id, field] = key.split('/');
  if (file === 'settings') {
    if (coll === 'goals') S.goals = v ? { ...DEFAULT_GOALS, ...v } : DEFAULT_GOALS;
    if (coll === 'timer') S.timer = v?.sub ? v : null;
    if (coll === 'focus') S.focus = v?.k ? v : null;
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
const saveDay = (fields, date = S.date) => save(Object.fromEntries(Object.entries(fields).map(([f, v]) => [dayKey(date, f), v])));

// Saves parsed entries together. One undo takes them all back.
function addEntries(items, date) {
  const day = S.days[date], now = {}, back = {};
  const cell = (field, next) => { const k = dayKey(date, field), was = field.startsWith('h.') ? !!day?.habits[field.slice(2)] : field.startsWith('s.') ? day?.subj[field.slice(2)] || 0 : day?.[field] ?? null; back[k] = was; now[k] = next(k in now ? now[k] : was); };
  const doc = (coll, v) => { const k = docKey(coll, uid()); back[k] = null; now[k] = v; };
  for (const a of items) {
    if (a.k === 'note') cell('note', was => [was, a.text].filter(Boolean).join('\n').slice(0, 1000));
    else if (a.k === 'habit') cell('h.' + a.id, () => true);
    else if (a.k === 'study') { cell(a.id ? 's.' + a.id : 'rest', was => tidy((was || 0) + a.v)); if (a.id) cell('h.' + a.id, () => true); } // hours tick the habit too
    else if (a.k === 'task') doc('tasks', { title: a.title, type: a.type, due: a.due, done: null, course: courseOf(a.title, a.due), at: Date.now() });
    else if (a.k === 'gym') doc('gym', { date, type: a.type, mins: a.mins, note: '', ex: [], at: Date.now() });
    else if (a.k === 'money') doc('money', { date, kind: a.kind, amount: a.amount, cat: a.cat || rank('expense')[0], note: a.note || '', at: Date.now() });
    else cell(a.k, () => a.v);
  }
  const text = items.length === 1 ? label(items[0]) : `${items.length} entries`;
  save(now).then(ok => ok && toast(text + ' saved', () => save(back)));
}
function stepBy(k, n) {
  const d = S.days[S.date];
  if (k === 'sleep') return saveDay({ sleep: d?.sleep == null ? S.goals.sleep : Math.min(24, Math.max(0, d.sleep + n)) });
  const was = (k === 'rest' ? d?.rest : d?.subj[k]) || 0, now = tidy(was + n);
  if (now === was) return undefined;
  if (k === 'rest') return saveDay({ rest: now });
  return saveDay({ ['s.' + k]: now, ...((n > 0 || !now) && { ['h.' + k]: n > 0 }) });
}

/* ---------- messages ---------- */
const say = (text, bad) => { $('msg').hidden = !text; $('msg').textContent = text || ''; $('msg').classList.toggle('bad', !!bad); };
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

/* ---------- drawing ---------- */
const setValue = (id, v) => { const e = $(id); if (document.activeElement !== e && e.value !== String(v ?? '')) e.value = v ?? ''; };
// Redraws a part only when it changed, and puts keyboard focus back on the same button.
function html(id, h) {
  const e = $(id);
  if (e.shown === h) return;
  const a = document.activeElement, same = a !== e && e.contains(a) ? [...a.attributes].filter(x => x.name.startsWith('data-')).map(x => `[${x.name}="${CSS.escape(x.value)}"]`).join('') : '';
  e.shown = h; e.innerHTML = h;
  if (same) e.querySelector(same)?.focus({ preventScroll: true });
}
const chips = (id, rows, key, on) => html(id, rows.map(([v, n]) => `<button type="button" data-${key}="${esc(v)}" class="${v === on ? 'on' : ''}" aria-pressed="${v === on}">${esc(n)}</button>`).join(''));
const bar = (share, bad) => `<div class="bar"><i class="${bad ? 'over' : ''}" style="width:${Math.min(100, Math.max(0, share * 100))}%"></i></div>`;
// Columns that start at zero. Items: v value, t text, l label, day to open, on
function chart(items, max) {
  const top = max || Math.max(...items.map(x => x.v || 0), 1);
  return '<div class="ch">' + items.map(x => {
    const tag = x.day ? 'button' : 'div', open = x.day ? ` type="button" data-day="${x.day}" aria-label="${esc(x.l)}: ${x.v == null ? 'no score' : esc(x.v)}"` : '';
    return `<${tag} class="c${x.on ? ' on' : ''}"${open}><b>${x.v == null ? '–' : esc(x.t ?? x.v)}</b><span><i style="height:${x.v ? Math.max(3, (x.v / top) * 100) : 0}%"></i></span><small>${esc(x.l)}</small></${tag}>`;
  }).join('') + '</div>';
}
// A progress ring. share is 0 to 1; text goes in the middle.
function ring(share, text) {
  const len = 2 * Math.PI * 17, on = Math.min(1, share) * len;
  return `<svg viewBox="0 0 44 44" aria-hidden="true"><circle class="track" cx="22" cy="22" r="17"/>${share > 0 ? `<circle class="fill" cx="22" cy="22" r="17" stroke-dasharray="${on.toFixed(1)} ${len.toFixed(1)}" transform="rotate(-90 22 22)"/>` : ''}<text x="22" y="27" text-anchor="middle">${esc(text)}</text></svg>`;
}

function render() {
  const t = today(), mon = monday(S.date), off = Math.round((parse(monday(t)) - parse(mon)) / 6048e5), f = facts(mon), tab = S.tab;
  drawHeader(t, mon, off);
  document.querySelectorAll('.v').forEach(v => { v.hidden = v.id !== 'v-' + tab; });
  html('tabs', TABS.map(([k, n]) => `<a href="#${k}" ${k === tab ? 'aria-current="page"' : ''}>${n}</a>`).join(''));
  drawQuick(tab);
  if (tab === 'today') drawToday(t, off, f);
  if (tab === 'tasks') drawTasks();
  if (tab === 'gym') drawGym(mon);
  if (tab === 'money') drawMoney(mon, off, f);
  if (tab === 'week') drawWeek(mon, off);
  if (tab === 'goals') drawSync();
}
function drawHeader(t, mon, off) {
  $('title').textContent = off === 0 ? 'This week' : off === 1 ? 'Last week' : nice(mon, DM) + ' – ' + nice(add(mon, 6), DM);
  $('sub').textContent = syncText() || 'Ring = habits done, dot = workout';
  $('next').disabled = off === 0;
  html('days', WEEKDAYS.map((n, i) => {
    const k = add(mon, i), d = S.days[k], habits = S.goals.habits, done = habits.filter(h => d?.habits[h.id]).length, trained = Object.values(S.gym).some(q => q.date === k);
    return `<button type="button" data-day="${k}" ${k > t ? 'disabled' : ''} class="${done === habits.length ? 'full' : ''}" aria-pressed="${k === S.date}" aria-label="${esc(nice(k))}, ${done} of ${plural(habits.length, 'habit')}${trained ? ', workout' : ''}"><span>${n}</span>${ring(done / habits.length, parse(k).getDate())}<i class="${trained ? 'dot' : ''}"></i></button>`;
  }).join(''));
}
function preview() {
  const v = $('q').value.trim();
  if (!v) return html('qp', Store.cells.size < 40 ? '<span class="soft">Also: sleep 7, upper 60, exam calculus 28 dec</span>' : '');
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
  $('dayname').textContent = S.date === t ? 'Today' : nice(S.date, { weekday: 'long', day: 'numeric', month: 'short' });
  $('daystudy').textContent = d?.study ? dur(d.study) + ' of study' : '';
  const days = h => { const n = streak(h.id).now; return n > 1 ? `<small>${n}-day streak</small>` : ''; };
  html('habits', `<div class="hab"><b>Sleep</b>${step('sleep', d?.sleep, 'sleep')}</div>`
    + g.habits.map(h => `<div class="hab"><button type="button" class="tick" data-h="${esc(h.id)}" aria-pressed="${!!d?.habits[h.id]}"><i></i><span><b>${esc(h.name)}</b>${days(h)}</span></button>${isStudy(h) ? step(h.id, d?.subj[h.id], h.name) + play(h) : ''}</div>`).join('')
    + (d?.rest > 0 ? `<div class="hab"><b>Other study</b>${step('rest', d.rest, 'other study')}</div>` : ''));
  chips('moods', MOODS.map((m, i) => [String(i + 1), m]), 'm', String(d?.mood || ''));
  setValue('weight', d?.weight); if (!noteDate) setValue('note', d?.note);
  $('kpis').hidden = off !== 0;
  if (off === 0) html('kpis', tiles(f));
  chips('tmode', [['free', 'Free'], ['25/5', 'Pomodoro 25/5'], ['50/10', 'Pomodoro 50/10']], 'tmode', Store.meta.tmode || 'free');
  html('soon', openTasks().filter(x => x.due).slice(0, 4).map(taskRow).join('') || '<p class="soft">No deadlines. Type "exam calculus 28 dec" above to add one.</p>');
}
function tiles(f) { // the week in four numbers, plus the focus. What remains counts until Sunday, today included
  const g = S.goals, n = 7 - weekday(today()), fo = metric(S.focus, f), e = evaluate(f.mon), money = g.budget - f.spent, study = g.study - f.study, gym = g.gym - f.gym;
  const tile = (tab, name, big, small, share, bad) => `<button type="button" class="k${bad ? ' over' : ''}" data-tab="${tab}"><span>${name}</span><b>${big}</b><small>${esc(small)}</small>${share == null ? '' : bar(share, bad)}</button>`;
  return tile('week', 'Week score', e.score ?? '–', e.score == null ? `${plural(Math.max(0, e.need - e.f.logged), 'more day')} needed` : 'out of 100, so far', e.score == null ? 0 : e.score / 100)
    + tile('week', 'Study', dur(f.study), study > 0 ? `${dur(study / n)} a day to reach ${dur(g.study)}` : `goal ${dur(g.study)} reached`, f.study / g.study)
    + (g.budget ? tile('money', money >= 0 ? 'Left to spend' : 'Over limit', nt(Math.abs(money)), money >= 0 ? `${nt(money / n)} a day` : `${plural(n, 'day')} left this week`, f.spent / g.budget, money < 0) : tile('money', 'Spent', nt(f.spent), 'Set a weekly limit', null))
    + tile('gym', 'Workouts', `${f.gym}<em>/${esc(g.gym)}</em>`, gym > 0 ? 'Next: ' + nextType().toLowerCase() : 'goal reached', f.gym / g.gym)
    + (fo ? `<button type="button" class="k wide" data-tab="week"><span>Focus: ${esc(fo.name)}</span><small>${esc(fo.text)}</small>${bar(fo.r, S.focus.k === 'Spending' && fo.r > 1)}</button>` : '');
}

/* ---------- tasks and exams ---------- */
const taskRow = t => `<div class="task${t.done ? ' done' : ''}"><button type="button" class="tick" data-tk="${esc(t.id)}" aria-pressed="${!!t.done}"><i></i><span><b>${esc(t.title)}</b><small>${S.courses[t.course] ? esc(S.courses[t.course].name) + ', ' : ''}${esc(t.type)}${t.due ? ', ' + esc(nice(t.due)) : ''}</small></span></button><span class="when${!t.done && t.due && daysTo(t.due) < 0 ? ' late' : !t.done && t.due && daysTo(t.due) < 3 ? ' near' : ''}">${t.done ? 'Done' : countdown(t.due)}</span></div>`;
const taskFull = t => taskRow(t) + `<div class="chips tools"><button type="button" data-te="${esc(t.id)}">Edit</button><button type="button" data-td="${esc(t.id)}">Delete</button></div>`;
function drawTasks() {
  const open = openTasks(), next = open.find(t => t.type === 'Exam' && t.due && daysTo(t.due) >= 0), done = Object.values(S.tasks).filter(t => t.done).sort((a, b) => b.done.localeCompare(a.done) || (b.at || 0) - (a.at || 0));
  $('nextexam').hidden = !next;
  if (next) html('nextexam', `<span class="soft">Next exam: ${esc(next.title)}</span><p class="huge">${daysTo(next.due) || 'Today'}${daysTo(next.due) ? `<em> ${daysTo(next.due) === 1 ? 'day' : 'days'}</em>` : ''}</p><span class="soft">${esc(nice(next.due, { weekday: 'long', day: 'numeric', month: 'long' }))}</span>`);
  html('tlist', open.map(taskFull).join('') || '<p class="soft">Nothing open.</p>');
  $('tdonep').hidden = !done.length; html('tdone', done.slice(0, 10).map(taskFull).join(''));
  chips('ttypes', [['Task', 'Task'], ['Exam', 'Exam']], 'tt', T.type);
  $('taskh').textContent = T.id ? 'Edit' : 'Add a task or exam'; $('tcancel').hidden = !T.id;
  drawCourses();
}

/* ---------- courses ---------- */
function drawCourses() {
  const t = termNow(), rows = t ? coursesOf(t.id) : [], over = weeksOver(t), open = openTasks(), chosen = T.course ?? '';
  const when = !t?.start ? '' : daysTo(t.start) > 0 ? `starts in ${plural(daysTo(t.start), 'day')}` : over < t.weeks ? `week ${over + 1} of ${t.weeks}` : 'finished', one = terms().length < 2;
  $('cweek').textContent = [one && t?.name, when].filter(Boolean).join(', '); // with one semester there are no buttons to show its name
  $('cterms').hidden = one; chips('cterms', terms().map(x => [x.id, x.name]), 'term', t?.id);
  html('clist', rows.map(c => {
    const p = pace(c), n = open.filter(x => x.course === c.id).length, more = [c.ilearn !== c.name && c.ilearn, c.teacher, c.pct != null && `iLearn ${c.pct}%`, n && plural(n, 'open task')].filter(Boolean).join(' · ');
    return `<div class="item course"><div><b>${esc(c.name)}</b>${more ? `<p class="soft">${esc(more)}</p>` : ''}<p class="${p.late > 1 ? 'bad' : 'soft'}">${esc(p.text)}</p>${bar(p.share)}</div><button type="button" data-cw="${esc(c.id)}" aria-label="One more week finished, ${esc(c.name)}" ${p.share >= 1 ? 'disabled' : ''}>+1</button><button type="button" data-ce="${esc(c.id)}" aria-label="Edit ${esc(c.name)}">Edit</button></div>`;
  }).join('') || '<p class="soft">No courses yet. Add one, or let Claude read them from iLearn.</p>');
  $('termd').hidden = !t;
  if (t && (!$('termd').open || $('termd').dataset.of !== t.id)) { $('termd').dataset.of = t.id; $('tstart').value = t.start || ''; $('tweeks').value = t.weeks; } // open: keep what is being typed
  html('termnames', terms().map(x => `<option value="${esc(x.name)}">`).join(''));
  const pick = S.courses[chosen] && !rows.some(c => c.id === chosen) ? [...rows, S.courses[chosen]] : rows; // a task from another semester keeps its course
  html('tcourse', '<option value="">None</option>' + pick.map(c => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('')); $('tcourse').value = S.courses[chosen] ? chosen : '';
  $('courseh').textContent = C ? 'Edit course' : 'Add a course'; $('ccancel').hidden = $('cdel').hidden = !C;
}
const plainDoc = (coll, id) => { if (!S[coll][id]) return null; const { id: _, ...doc } = S[coll][id]; return doc; };
// Saves documents together, with one undo for all of them.
async function saveDocs(rows, message) {
  const back = Object.fromEntries(rows.map(([coll, id]) => [docKey(coll, id), plainDoc(coll, id)]));
  const ok = await save(Object.fromEntries(rows.map(([coll, id, doc]) => [docKey(coll, id), doc])));
  if (ok) toast(message, () => save(back));
  return ok;
}
async function importCourses(answer) {
  let plan;
  try { plan = planCourses(readCourses(answer)); } catch (x) { say(x.message, 1); return false; }
  say('');
  const { rows, count: n } = plan, parts = [n.courses && plural(n.courses, 'new course'), n.tasks && plural(n.tasks, 'new task'), n.updated && `${n.updated} updated`].filter(Boolean);
  if (!rows.length) { toast('Everything in there is already here.'); return true; }
  return saveDocs(rows, parts.length ? cap(parts.join(', ')) + '.' : 'Semester saved.');
}
// Adds the courses of courses.js that this device does not know yet. Runs again after a sync, which can bring the same course from another device.
const addStart = () => Store.merge(planStart(START_COURSES, (coll, id) => Store.cells.get(docKey(coll, id))).map(([coll, id, doc, t]) => [docKey(coll, id), doc, t]), 1).catch(() => {});
function resetCourse() { C = null; $('coursef').reset(); render(); }
$('ccancel').onclick = resetCourse;
$('cdel').onclick = () => { const id = C; C = null; $('coursef').reset(); saveDocs([['courses', id, null]], 'Course deleted.'); };
$('coursef').onsubmit = async e => {
  e.preventDefault();
  const old = S.courses[C], name = $('cname').value.trim(), termName = $('cterm').value.trim() || (old && S.terms[old.term]?.name) || termNow()?.name || 'This semester', term = termId(termName), t = S.terms[term];
  if (!name) return;
  const rows = [['courses', C || uid(), { name, ilearn: $('cilearn').value.trim(), teacher: $('cteacher').value.trim(), term, done: Math.min(t?.weeks || 16, Math.max(0, Math.round(+$('cdone').value || 0))), pct: old?.pct ?? null, at: old?.at || Date.now() }]];
  if (!t) rows.push(['terms', term, { name: termName, start: null, weeks: 16 }]);
  S.term = term;
  if (await saveDocs(rows, 'Course saved.')) resetCourse();
};
$('termf').onsubmit = async e => { e.preventDefault(); const t = termNow(); if (t && await saveDocs([['terms', t.id, { name: t.name, start: $('tstart').value || null, weeks: +$('tweeks').value }]], 'Semester saved.')) $('termd').open = false; };
$('impf').onsubmit = async e => { e.preventDefault(); if (await importCourses($('imp').value)) $('imp').value = ''; };
$('tcourse').onchange = e => { T.course = e.target.value; };
$('cfile').onclick = () => $('file').click();
$('cask').onclick = async () => { await copyText(askCourses()); toast('Copied. Paste it into a chat with Claude.'); };
async function copyText(t) {
  try { await navigator.clipboard.writeText(t); } catch { const a = document.createElement('textarea'); a.value = t; document.body.append(a); a.select(); document.execCommand('copy'); a.remove(); }
}

const exText = x => x.name + [x.kg && ` ${x.kg} kg`, x.reps && ` × ${x.reps}`, x.sets && ` × ${x.sets} sets`].filter(Boolean).join('');
const sameName = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
function lastTime(name) {
  if (name.trim()) for (const g of list(S.gym, g => g.id !== G.id)) { const x = g.ex?.find(x => sameName(x.name, name)); if (x) return `Last time (${nice(g.date)}): ${exText(x)}`; }
  return '';
}
const lastOf = type => list(S.gym, x => x.type === type && x.id !== G.id && x.ex?.length)[0];
function drawGym(mon) {
  chips('rests', [[60, '1:00'], [90, '1:30'], [120, '2:00'], [180, '3:00']].map(([v, n]) => [String(v), n]), 'rest', rest ? String(rest.total) : '');
  const type = G.type || nextType(), last = lastOf(type), names = {};
  chips('gtypes', GYM_TYPES.map(x => [x, x]), 'g', type);
  $('gymh').textContent = G.id ? 'Edit workout' : 'Log a workout'; $('gcancel').hidden = !G.id;
  $('copyg').hidden = !last || G.ex.length > 0; if (last) $('copyg').textContent = `Copy ${type.toLowerCase()} from ${nice(last.date, DM)}`;
  html('glist', list(S.gym, inWeek(mon)).map(x => `<div class="item"><div class="row"><b>${esc(x.type)}, ${esc(x.mins)} min</b><span class="chips"><button type="button" data-ge="${esc(x.id)}">Edit</button><button type="button" data-gd="${esc(x.id)}">Delete</button></span></div><p class="soft">${esc(nice(x.date))}${x.note ? ' · ' + esc(x.note) : ''}</p>${(x.ex || []).map(e => `<p>${esc(exText(e))}</p>`).join('')}</div>`).join('') || '<p class="soft">None logged yet. Type "upper 60" above to add one fast.</p>');
  for (const x of list(S.gym)) for (const e of x.ex || []) (names[e.name.trim().toLowerCase()] ??= { name: e.name.trim(), n: 0 }).n++;
  const all = Object.values(names).sort((a, b) => b.n - a.n).map(x => x.name), cur = all.find(n => sameName(n, exercise)) || all[0] || '';
  html('names', all.map(n => `<option value="${esc(n)}">`).join('')); html('psel', all.map(n => `<option>${esc(n)}</option>`).join(''));
  $('psel').hidden = !all.length; $('psel').value = cur;
  const hits = list(S.gym, x => x.ex?.some(e => sameName(e.name, cur))).reverse().map(x => ({ date: x.date, ex: x.ex.filter(e => sameName(e.name, cur)) })), kg = hits.some(x => x.ex.some(e => e.kg)), unit = kg ? 'kg' : 'reps';
  const pts = hits.map(x => ({ v: Math.max(...x.ex.map(e => +(kg ? e.kg : e.reps) || 0)), l: nice(x.date, { day: 'numeric', month: 'numeric' }) })), dif = pts.length ? Math.round((pts[pts.length - 1].v - pts[0].v) * 10) / 10 : 0;
  $('ptext').textContent = !cur ? 'Add exercises to a workout and their progress shows here.' : pts.length < 2 ? 'Log this exercise once more to see the change.' : `${dif > 0 ? `Up ${dif}` : dif < 0 ? `Down ${-dif}` : 'No change in'} ${unit} since ${nice(hits[0].date, DM)}. Best: ${Math.max(...pts.map(p => p.v))} ${unit}.`;
  html('pch', pts.length < 2 ? '' : chart(pts.slice(-8).map((p, i, a) => ({ ...p, on: i === a.length - 1 }))));
}
function drawMoney(mon, off, f) {
  const g = S.goals, month = S.range === 'month', mn = nice(S.date, { month: 'long' }), wk = off === 0 ? 'this week' : 'that week';
  const pool = list(S.money, month ? x => x.date.startsWith(S.date.slice(0, 7)) : inWeek(mon)), out = pool.filter(m => m.kind === 'expense'), spent = sum(out, m => m.amount), inc = sum(pool, m => (m.kind === 'income' ? m.amount : 0)), cats = tally(out), left = g.budget - spent;
  chips('ranges', [['week', 'Week'], ['month', mn]], 'range', S.range); $('limf').hidden = month || !!g.budget;
  $('mleft').textContent = month ? `${nt(spent)} spent in ${mn}` : !g.budget ? `${nt(spent)} spent ${wk}` : left >= 0 ? `${nt(left)} left ${wk}` : `${nt(-left)} over your limit`;
  const days = WEEKDAYS.map((n, i) => { const k = add(mon, i), v = sum(out.filter(m => m.date === k), m => m.amount); return { v, t: v >= 1000 ? (v / 1000).toFixed(1) + 'k' : Math.round(v), l: n, on: k === S.date }; });
  html('msum', `<p class="soft">${!month && g.budget ? `${nt(spent)} of ${nt(g.budget)} spent. ` : ''}${inc ? `Income ${nt(inc)}, so ${inc >= spent ? nt(inc - spent) + ' kept' : nt(spent - inc) + ' more out than in'}.` : 'No income logged.'}</p>` + (month || !spent ? '' : chart(days))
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
  html('areas', e.areas.map(a => `<div class="area"><div class="row"><b>${a.k}</b><b>${a.s == null ? 'Not scored' : a.s}</b></div>${a.s == null ? '' : bar(a.s / 100)}<p class="soft">${esc(a.t)}</p></div>`).join(''));
  html('fix', e.fix.map(a => { const on = S.focus?.k === a.k && (a.k !== 'Habits' || S.focus.h === a.h); return `<li><p>${esc(a.a)}</p><button type="button" data-fo="${esc(a.k)}" data-id="${esc(a.h || '')}" class="${on ? 'on' : ''}" aria-pressed="${on}">${on ? 'Your focus now' : 'Make this my focus'}</button></li>`; }).join(''));
  const m = metric(S.focus, e.f), base = S.focus && monday(S.focus.since);
  $('fstat').textContent = m ? `Your focus since ${nice(S.focus.since, DM)}: ${m.name}, ${m.text}.${mon > base ? ` In the week you chose it: ${metric(S.focus, facts(base)).text}.` : ''}` : e.fix.length ? 'Choose one focus. It stays on Today until you change it.' : s == null ? 'Your advice appears here once there is enough data.' : 'Nothing urgent. Keep the same goals next week, or raise one of them a little.';
  html('trend', chart(Array.from({ length: 8 }, (_, i) => { const k = add(now, (i - 7) * 7); return { v: k === mon ? s : evaluate(k).score, l: nice(k, { day: 'numeric', month: 'numeric' }), day: k === now ? today() : k, on: k === mon }; }), 100));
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
const subject = id => S.goals.habits.find(h => h.id === id)?.name || 'Study';
const two = n => String(n).padStart(2, '0');
const clockText = s => { const h = Math.floor(s / 3600); return `${h ? h + ':' : ''}${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`; };
const setTimer = t => save({ 'settings/timer': t });
const logStudy = (sub, h, start) => addEntries([{ k: 'study', id: S.goals.habits.some(x => x.id === sub) ? sub : null, name: subject(sub), v: Math.round(h * 60) / 60 }], iso(new Date(start)));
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
  if (h > 5) { location.hash = 'today'; $('q').value = `${subject(t.sub)} ${dur(h)}`; preview(); return say(`The timer ran for ${dur(h)}. Correct the time above, then tap Add.`, 1); }
  return logStudy(t.sub, h, t.start);
}
$('stop').onclick = () => { const t = S.timer; wakeSound(); if (t.kind === 'break' || t.kind === 'wait') setTimer(newRound(t.sub, t.work, t.pause, t.n + 1)); else stopTimer(); };
$('drop').onclick = () => { const t = S.timer; setTimer(null); if (t.kind === 'break' || t.kind === 'wait') toast(`${plural(t.n, 'round')} done.`); else toast('Timer discarded.', () => setTimer(t)); };
function startRest(s) { wakeSound(); rest = { end: Date.now() + s * 1000, total: s }; navigator.wakeLock?.request('screen').then(w => { if (rest) wake = w; else w.release(); }, () => {}); render(); } // keep the screen on
function stopRest() { rest = null; wake?.release(); wake = null; render(); }
$('restadd').onclick = () => { rest.end += 15000; tick(); };
$('reststop').onclick = stopRest;

/* ---------- forms ---------- */
function goDate(d) { saveNote(); if (d > today()) d = today(); S.date = d; if (!G.id) $('gdate').value = d; if (!M.id) $('mdate').value = d; render(); }
function sendQuick(cat) {
  const r = readLine($('q').value);
  if (!r.list.length) return;
  if (cat) r.list[0].cat = cat;
  say(''); $('q').value = ''; addEntries(r.list, r.date);
  if (!matchMedia('(hover:hover)').matches) $('q').blur(); // close the phone keyboard
}
$('q').oninput = preview;
$('qf').onsubmit = e => { e.preventDefault(); sendQuick(); };

let noteDate = '', noteTimer = 0; // the note is saved a moment after the last key
function saveNote() { clearTimeout(noteTimer); if (!noteDate) return; const d = noteDate; noteDate = ''; if ($('note').value !== (S.days[d]?.note ?? '')) saveDay({ note: $('note').value }, d); }
$('note').oninput = () => { noteDate = S.date; clearTimeout(noteTimer); noteTimer = setTimeout(saveNote, 500); };
$('note').onblur = saveNote;
$('weight').onchange = e => {
  const v = e.target.value.trim().replace(',', '.');
  if (v && !(+v >= 25 && +v <= 250)) { say('Type your weight in kg, for example 60.5.', 1); e.target.value = S.days[S.date]?.weight ?? ''; return; }
  say(''); saveDay({ weight: v ? +v : null });
};

function drawExercises() {
  $('exs').innerHTML = G.ex.map((x, i) => `<div class="ex"><label class="nm">Exercise<input list="names" data-x="${i}" data-f="name" maxlength="60" value="${esc(x.name)}"></label>${[['kg', 'kg'], ['reps', 'Reps'], ['sets', 'Sets']].map(([f, l]) => `<label>${l}<input type="number" inputmode="decimal" min="0" step="any" data-x="${i}" data-f="${f}" value="${esc(x[f])}"></label>`).join('')}<button type="button" data-xd="${i}" aria-label="Remove exercise">×</button><p class="soft" data-l="${i}">${esc(lastTime(x.name))}</p></div>`).join('');
}
$('exs').oninput = e => { const { x, f } = e.target.dataset; if (x == null) return; G.ex[x][f] = e.target.value; if (f === 'name') $('exs').querySelector(`[data-l="${x}"]`).textContent = lastTime(e.target.value); };
$('addex').onclick = () => { G.ex.push({ name: '', kg: '', reps: '', sets: '' }); drawExercises(); render(); $('exs').querySelector('.ex:last-child input').focus(); };
$('copyg').onclick = () => { const l = lastOf(G.type || nextType()); if (!l) return; G.ex = l.ex.map(x => ({ ...x })); if (!$('gmins').value) $('gmins').value = l.mins; drawExercises(); render(); };
$('psel').onchange = e => { exercise = e.target.value; render(); };
function resetGym() { G = { type: null, ex: [], id: null }; $('gymf').reset(); $('gdate').value = S.date; drawExercises(); render(); }
function resetMoney() { M = { kind: M.kind, cat: null, id: null }; $('monf').reset(); $('mdate').value = S.date; render(); }
function resetTask() { T = { type: T.type, id: null }; $('taskf').reset(); render(); }
$('tcancel').onclick = resetTask;
$('taskf').onsubmit = async e => {
  e.preventDefault();
  const id = T.id || uid(), old = S.tasks[id], title = $('ttitle').value.trim();
  if (title && await saveDoc('tasks', id, { title, type: T.type, due: $('tdue').value || null, course: $('tcourse').value || (T.course === '' ? null : courseOf(title, $('tdue').value)), done: old?.done || null, at: old?.at || Date.now() })) { resetTask(); toast('Saved.'); }
};
$('gcancel').onclick = resetGym; $('mcancel').onclick = resetMoney;
const okDate = v => { const ok = v <= today(); say(ok ? '' : 'Choose today or an earlier date.', 1); return ok; };
$('gymf').onsubmit = async e => {
  e.preventDefault();
  const date = $('gdate').value, id = G.id || uid(), num = v => (v === '' || v == null ? null : +v);
  if (!okDate(date)) return;
  const ok = await saveDoc('gym', id, { date, type: G.type || nextType(), mins: +$('gmins').value, note: $('gnote').value.trim(), at: S.gym[id]?.at || Date.now(),
    ex: G.ex.filter(x => x.name.trim()).map(x => ({ name: x.name.trim(), kg: num(x.kg), reps: num(x.reps), sets: num(x.sets) })) });
  if (ok) { goDate(date); resetGym(); toast('Workout saved.'); }
};
$('monf').onsubmit = async e => {
  e.preventDefault();
  const date = $('mdate').value, id = M.id || uid();
  if (!okDate(date)) return;
  const ok = await saveDoc('money', id, { date, kind: M.kind, amount: +$('mamt').value, cat: M.cat || rank(M.kind)[0], note: $('mnote').value.trim(), at: S.money[id]?.at || Date.now() });
  if (ok) { goDate(date); resetMoney(); toast('Entry saved.'); }
};
$('limf').onsubmit = async e => { e.preventDefault(); if (await save({ 'settings/goals': { ...S.goals, budget: +$('lim').value } })) toast('Weekly limit saved.'); };
function drawHabits() { $('habf').innerHTML = H.map((h, i) => `<div class="hr"><input data-hn="${i}" maxlength="30" value="${esc(h.name)}" aria-label="Habit name"><label><input type="checkbox" data-hs="${i}" ${h.study ? 'checked' : ''}>Study</label><button type="button" data-hx="${i}" aria-label="Remove ${esc(h.name || 'habit')}">×</button></div>`).join(''); }
function fillGoals() { for (const k of ['sleep', 'study', 'gym', 'hab', 'budget']) $('o-' + k).value = S.goals[k] ?? ''; H = S.goals.habits.map(h => ({ id: h.id, name: h.name, study: isStudy(h) })); drawHabits(); }
$('habf').oninput = e => { const { hn, hs } = e.target.dataset; if (hn != null) H[hn].name = e.target.value; if (hs != null) H[hs].study = e.target.checked; };
$('addhab').onclick = () => { if (H.length >= 12) return say('12 habits is the most this can show.', 1); H.push({ id: uid(), name: '', study: false }); drawHabits(); return $('habf').querySelector('.hr:last-child input').focus(); };
$('goalf').onsubmit = async e => {
  e.preventDefault();
  const habits = H.map(h => ({ id: h.id, name: h.name.trim(), study: !!h.study })).filter(h => h.name), v = k => +$('o-' + k).value;
  if (!habits.length) return say('Add at least one habit.', 1);
  if (await save({ 'settings/goals': { sleep: v('sleep'), study: v('study'), gym: v('gym'), hab: v('hab'), budget: v('budget') || null, habits } })) { fillGoals(); toast('Goals saved.'); }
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
  else if (a.m) saveDay({ mood: d?.mood === +a.m ? null : +a.m });
  else if (a.c) sendQuick(a.c);
  else if (a.r) { const x = repeats[a.r]; if (x) addEntries([{ k: 'money', kind: 'expense', amount: x.amount, cat: x.cat, note: x.note || '' }], S.date); }
  else if (a.g) { G.type = a.g; render(); }
  else if (a.k) { M.kind = a.k; M.cat = null; render(); }
  else if (a.cat) { M.cat = a.cat; render(); }
  else if (a.range) { S.range = a.range; render(); }
  else if (a.tab) location.hash = a.tab;
  else if (a.xd) { G.ex.splice(+a.xd, 1); drawExercises(); render(); }
  else if (a.hx) { H.splice(+a.hx, 1); drawHabits(); }
  else if (a.fo) save({ 'settings/focus': b.getAttribute('aria-pressed') === 'true' ? null : { k: a.fo, h: a.id || null, since: today() } });
  else if (a.tmode) { Store.setMeta('tmode', a.tmode); render(); }
  else if (a.rest) startRest(+a.rest);
  else if (a.tt) { T.type = a.tt; render(); }
  else if (a.tk) { const { id, ...x } = S.tasks[a.tk]; saveDoc('tasks', id, { ...x, done: x.done ? null : today() }); if (!x.done) toast(x.title + ' done', () => saveDoc('tasks', id, x)); }
  else if (a.term) { S.term = a.term; render(); }
  else if (a.cw) { const c = plainDoc('courses', a.cw); saveDocs([['courses', a.cw, { ...c, done: Math.min(S.terms[c.term]?.weeks || 16, (c.done || 0) + 1) }]], c.name + ': one more week done'); }
  else if (a.ce) { const c = S.courses[a.ce]; C = c.id; render(); for (const [i, v] of [['cname', c.name], ['cilearn', c.ilearn], ['cteacher', c.teacher], ['cterm', S.terms[c.term]?.name], ['cdone', c.done]]) $(i).value = v ?? ''; $('courseh').scrollIntoView({ block: 'center' }); }
  else if (a.te) { const x = S.tasks[a.te]; T = { type: x.type, id: x.id, course: x.course }; render(); $('ttitle').value = x.title; $('tdue').value = x.due || ''; $('taskh').scrollIntoView({ block: 'center' }); }
  else if (a.gd || a.md || a.td) { const coll = a.gd ? 'gym' : a.md ? 'money' : 'tasks', id = a.gd || a.md || a.td, { id: _, ...old } = S[coll][id]; saveDoc(coll, id, null); toast('Deleted.', () => saveDoc(coll, id, old)); }
  else if (a.ge) { const x = S.gym[a.ge]; G = { type: x.type, id: x.id, ex: (x.ex || []).map(y => ({ ...y })) }; $('gdate').value = x.date; $('gmins').value = x.mins; $('gnote').value = x.note || ''; drawExercises(); render(); $('gymh').scrollIntoView({ block: 'center' }); }
  else if (a.me) { const x = S.money[a.me]; M = { kind: x.kind, cat: x.cat, id: x.id }; render(); $('mdate').value = x.date; $('mamt').value = x.amount; $('mnote').value = x.note || ''; $('moneyh').scrollIntoView({ block: 'center' }); }
  else if (a.install) installEvent?.prompt();
});
$('prev').onclick = () => goDate(add(monday(S.date), -1));
$('next').onclick = () => goDate(add(monday(S.date), 13));
$('nobanner').onclick = () => { Store.setMeta('nobanner', true); render(); };
addEventListener('keydown', e => { // "/" jumps to quick add
  if (e.key !== '/' || e.ctrlKey || e.metaKey || /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName)) return;
  e.preventDefault();
  if ($('qf').hidden) { S.tab = 'today'; location.hash = 'today'; render(); }
  $('q').focus();
});

/* ---------- a week as text, to paste into a chat with Claude ---------- */
$('ask').onclick = async () => {
  const mon = monday(S.date), e = evaluate(mon);
  const text = `Review one week of my own tracker. Be an objective coach: say directly what went wrong, do not flatter, and back every point with a number from the data. Use simple English (B1 to B2), under 170 words: the verdict; the pattern that matters most (say it may be a coincidence, since one week is little data); then two concrete actions for next week, each with a day or a number. If a focus is set, say whether it moved. If days are missing, say what cannot be judged. Judge workouts only by consistency. Hours are decimal, money is NT$, elapsed = days counted.\n\n`
    + JSON.stringify({ goals: S.goals, focus: S.focus && { since: S.focus.since, now: metric(S.focus, e.f), weekBefore: metric(S.focus, e.p) }, score: e.score, areas: e.areas.map(a => ({ area: a.k, score: a.s, facts: a.t })), thisWeek: e.f, weekBefore: facts(add(mon, -7)) });
  await copyText(text);
  toast('Copied. Paste it into a chat with Claude.');
};

/* ---------- backup file: the online tracker uses the same format, so its file can be imported here ---------- */
function backup() {
  const plain = o => Object.fromEntries(Object.entries(o).map(([id, { id: _, ...doc }]) => [id, doc]));
  return { exported: new Date().toISOString(), goals: S.goals, focus: S.focus, days: S.days, gym: plain(S.gym), money: plain(S.money), reviews: plain(S.reviews), tasks: plain(S.tasks), courses: plain(S.courses), terms: plain(S.terms) };
}
function restore(x) { // every imported value gets the time of the file, so newer edits on this device stay
  const t = Date.parse(x.exported) || 1, rows = [], row = (key, v) => { if (v != null) rows.push([key, v, t]); };
  for (const [date, d] of Object.entries(x.days || {})) {
    const rest = tidy((d.study || 0) - sum(Object.values(d.subj || {})));
    for (const f of ['sleep', 'mood', 'weight', 'note']) row(dayKey(date, f), d[f]);
    if (rest) row(dayKey(date, 'rest'), rest);
    for (const h in d.habits) row(dayKey(date, 'h.' + h), !!d.habits[h]);
    for (const h in d.subj) row(dayKey(date, 's.' + h), +d.subj[h] || 0);
  }
  for (const coll of ['gym', 'money', 'reviews']) for (const [id, doc] of Object.entries(x[coll] || {})) if (doc?.date) row(docKey(coll, id), doc);
  for (const [id, doc] of Object.entries(x.tasks || {})) if (doc?.title) row(docKey('tasks', id), doc);
  for (const coll of ['courses', 'terms']) for (const [id, doc] of Object.entries(x[coll] || {})) if (doc?.name) row(docKey(coll, id), doc);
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
  try { const text = await f.text(), x = JSON.parse(text); if (!x.days && (Array.isArray(x.courses) || Array.isArray(x.terms))) { await importCourses(text); return; } if (!x.days && !x.money && !x.gym) throw new Error(); const n = await restore(x); say(''); fillGoals(); toast(n ? `Imported ${plural(n, 'value')}.` : 'Nothing new in that file.'); }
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
function route() { const h = location.hash.slice(1); S.tab = TABS.some(t => t[0] === h) ? h : 'today'; if (S.tab === 'goals') fillGoals(); render(); scrollTo(0, 0); }
function newDay() { const t = today(); if (t === lastToday) return; const was = lastToday; lastToday = t; if (S.date === was) goDate(t); else render(); }
setInterval(newDay, 60000);
document.addEventListener('visibilitychange', () => { if (document.hidden) saveNote(); else newDay(); });
addEventListener('hashchange', route); addEventListener('online', render); addEventListener('offline', render);
addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvent = e; render(); });
addEventListener('appinstalled', () => { installEvent = null; render(); toast('Installed. Open it from your home screen or Start menu.'); });

(async () => {
  try { await Store.open(); } catch { say('This browser can\'t keep data here, so new entries will be lost when you close it. Open the app in Chrome or Edge, not in a private window.', 1); }
  if (!Store.meta.id) Store.setMeta('id', uid());
  for (const [k, c] of Store.cells) apply(k, c.v);
  $('gdate').value = $('mdate').value = S.date;
  if (location.hostname.endsWith('.github.io')) $('gh-owner').value = location.hostname.split('.')[0];
  await addStart();
  Store.on((rows, from) => { if (from === 'sync' && rows.some(([k]) => k.startsWith('courses/') || k.startsWith('tasks/'))) addStart(); });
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
