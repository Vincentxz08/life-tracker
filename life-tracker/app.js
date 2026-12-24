'use strict';
/* app.js: the screens. Stored cells become S, S is drawn, and taps become new cells.
   Every change goes one way: tap -> Store.set -> apply -> render. Sync uses the same path, so the screens never differ. */

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';'); // entries are text, never markup
const TABS = [['today', 'Today'], ['gym', 'Gym'], ['money', 'Money'], ['week', 'Week'], ['goals', 'Goals']];
let G = { type: null, ex: [], id: null };            // the workout form
let M = { kind: 'expense', cat: null, id: null };    // the money form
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
function toast(text, undo) { $('toastt').textContent = text; $('undo').hidden = !undo; undoFn = undo; $('toast').hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true; }, undo ? 7000 : 3000); }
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
function plant(n, total, bloom, logged) { // a leaf per habit, a flower for a workout
  if (!n && !bloom) return logged ? '<circle cx="22" cy="82" r="3.5" fill="var(--stem)"/>' : '';
  const h = 16 + 44 * (total ? Math.min(1, n / total) : 0), top = 84 - h, leaves = Math.min(n, 10);
  let s = `<path d="M22 84Q${n % 2 ? 19 : 25} ${84 - h / 2} 22 ${top}" fill="none" stroke="var(--stem)" stroke-width="2.8" stroke-linecap="round"/>`;
  for (let i = 0; i < leaves; i++) {
    const y = 84 - (h * (i + 1)) / (leaves + 0.4), z = (leaves > 6 ? 0.6 : 1) * (1 - (0.2 * i) / leaves);
    s += `<path transform="translate(22 ${y.toFixed(1)}) scale(${(i % 2 ? -z : z).toFixed(2)} ${z.toFixed(2)})" d="M0 0C2-9 11-13 20-10C17-2 8 3 0 0Z" fill="var(--leaf)"/>`;
  }
  if (bloom) s += `<g transform="translate(22 ${top - 1})">` + [0, 60, 120, 180, 240, 300].map(a => `<ellipse cy="-5.5" rx="3.6" ry="5.6" transform="rotate(${a})" fill="var(--bloom)"/>`).join('') + '<circle r="3.6" fill="var(--soil)"/></g>';
  return '<g>' + s + '</g>';
}

function render() {
  const t = today(), mon = monday(S.date), off = Math.round((parse(monday(t)) - parse(mon)) / 6048e5), f = facts(mon), tab = S.tab;
  drawHeader(t, mon, off);
  document.querySelectorAll('.v').forEach(v => { v.hidden = v.id !== 'v-' + tab; });
  html('tabs', TABS.map(([k, n]) => `<a href="#${k}" ${k === tab ? 'aria-current="page"' : ''}>${n}</a>`).join(''));
  drawQuick(tab);
  if (tab === 'today') drawToday(t, off, f);
  if (tab === 'gym') drawGym(mon);
  if (tab === 'money') drawMoney(mon, off, f);
  if (tab === 'week') drawWeek(mon, off);
  if (tab === 'goals') drawSync();
}
function drawHeader(t, mon, off) {
  $('title').textContent = off === 0 ? 'This week' : off === 1 ? 'Last week' : nice(mon, DM) + ' – ' + nice(add(mon, 6), DM);
  $('sub').textContent = syncText() || 'Leaf = habit, flower = workout';
  $('next').disabled = off === 0;
  html('days', WEEKDAYS.map((n, i) => { const k = add(mon, i); return `<button type="button" data-day="${k}" ${k > t ? 'disabled' : ''}><svg viewBox="0 0 44 84" aria-hidden="true"></svg><span class="n">${n}<b>${parse(k).getDate()}</b></span></button>`; }).join(''));
  [...$('days').children].forEach((b, i) => {
    const k = add(mon, i), d = S.days[k], habits = S.goals.habits, n = habits.filter(h => d?.habits[h.id]).length, trained = Object.values(S.gym).some(q => q.date === k), svg = b.firstElementChild, p = plant(n, habits.length, trained, isLogged(d));
    b.setAttribute('aria-pressed', k === S.date);
    b.setAttribute('aria-label', `${nice(k)}, ${n} of ${plural(habits.length, 'habit')}${trained ? ', workout' : ''}`);
    if (svg.shown !== p) { svg.shown = p; svg.innerHTML = p; }
  });
}
function preview() {
  const v = $('q').value.trim();
  if (!v) return html('qp', Store.cells.size < 40 ? '<span class="soft">Also: sleep 7, upper 60, +5000 allowance</span>' : '');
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
  $('run').hidden = !S.timer; tickTimer();
  $('banner').hidden = !installEvent || tab !== 'today' || !!Store.meta.nobanner;
}
function drawToday(t, off, f) {
  const d = S.days[S.date], g = S.goals;
  const step = (k, v, n) => `<button type="button" class="ic" data-step="${esc(k)}" data-d="-.5" aria-label="Less ${esc(n)}" ${v ? '' : 'disabled'}>−</button><output>${v ? dur(v) : '–'}</output><button type="button" class="ic up" data-step="${esc(k)}" data-d=".5" aria-label="More ${esc(n)}">+</button>`;
  const play = h => `<button type="button" class="ic" data-run="${esc(h.id)}" aria-label="Start the timer for ${esc(h.name)}"><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M7 4.5v15l12-7.5z" fill="var(--act)"/></svg></button>`;
  $('dayname').textContent = S.date === t ? 'Today' : nice(S.date, { weekday: 'long', day: 'numeric', month: 'short' });
  $('daystudy').textContent = d?.study ? dur(d.study) + ' of study' : '';
  html('habits', `<div class="hab"><b>Sleep</b>${step('sleep', d?.sleep, 'sleep')}</div>`
    + g.habits.map(h => `<div class="hab"><button type="button" class="tick" data-h="${esc(h.id)}" aria-pressed="${!!d?.habits[h.id]}"><i></i><b>${esc(h.name)}</b></button>${isStudy(h) ? step(h.id, d?.subj[h.id], h.name) + play(h) : ''}</div>`).join('')
    + (d?.rest > 0 ? `<div class="hab"><b>Other study</b>${step('rest', d.rest, 'other study')}</div>` : ''));
  chips('moods', MOODS.map((m, i) => [String(i + 1), m]), 'm', String(d?.mood || ''));
  setValue('weight', d?.weight); if (!noteDate) setValue('note', d?.note);
  $('leftp').hidden = off !== 0;
  if (off === 0) html('left', leftRows(f));
}
function leftRows(f) { // what remains until Sunday, today included
  const g = S.goals, n = 7 - weekday(today()), rows = [], fo = metric(S.focus, f), money = g.budget - f.spent, study = g.study - f.study, gym = g.gym - f.gym;
  if (fo) rows.push(['Focus: ' + fo.name, esc(fo.text), fo.r, S.focus.k === 'Spending' && fo.r > 1]);
  if (!g.budget) rows.push([nt(f.spent) + ' spent', '<button type="button" data-tab="money">Set a weekly limit</button>', null]);
  else rows.push(money >= 0 ? [nt(money) + ' to spend', nt(money / n) + ' a day', f.spent / g.budget] : [nt(-money) + ' over your limit', plural(n, 'day') + ' left', 1, true]);
  rows.push(study > 0 ? [dur(study) + ' of study', dur(study / n) + ' a day', f.study / g.study] : ['Study goal reached', dur(f.study) + ' done', 1]);
  rows.push(gym > 0 ? [plural(gym, 'workout'), 'Next: ' + nextType().toLowerCase(), f.gym / g.gym] : ['Workout goal reached', f.gym + ' done', 1]);
  return rows.map(([a, b, share, bad]) => `<div class="lf"><div class="row"><b>${esc(a)}</b><span class="soft">${b}</span></div>${share == null ? '' : bar(share, bad)}</div>`).join('');
}

const exText = x => x.name + [x.kg && ` ${x.kg} kg`, x.reps && ` × ${x.reps}`, x.sets && ` × ${x.sets} sets`].filter(Boolean).join('');
const sameName = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
function lastTime(name) {
  if (name.trim()) for (const g of list(S.gym, g => g.id !== G.id)) { const x = g.ex?.find(x => sameName(x.name, name)); if (x) return `Last time (${nice(g.date)}): ${exText(x)}`; }
  return '';
}
const lastOf = type => list(S.gym, x => x.type === type && x.id !== G.id && x.ex?.length)[0];
function drawGym(mon) {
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

/* ---------- study timer: the start time is stored, so it goes on while the app is closed ---------- */
const subject = id => S.goals.habits.find(h => h.id === id)?.name || 'Study';
function tickTimer() {
  if (!S.timer) return;
  const s = Math.max(0, Math.floor((Date.now() - S.timer.start) / 1000)), h = Math.floor(s / 3600), two = n => String(n).padStart(2, '0');
  $('runt').textContent = `${subject(S.timer.sub)} ${h ? h + ':' : ''}${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
}
setInterval(tickTimer, 1000);
function startTimer(sub) { if (S.timer?.sub === sub) return; if (S.timer) stopTimer(); save({ 'settings/timer': { sub, start: Date.now() } }); }
function stopTimer() {
  const t = S.timer, h = (Date.now() - t.start) / 36e5;
  save({ 'settings/timer': null });
  if (h < 1 / 60) return toast('Under a minute, so nothing was saved.');
  if (h > 5) { location.hash = 'today'; $('q').value = `${subject(t.sub)} ${dur(h)}`; preview(); return say(`The timer ran for ${dur(h)}. Correct the time above, then tap Add.`, 1); }
  return addEntries([{ k: 'study', id: S.goals.habits.some(x => x.id === t.sub) ? t.sub : null, name: subject(t.sub), v: Math.round(h * 60) / 60 }], iso(new Date(t.start)));
}
$('stop').onclick = stopTimer;
$('drop').onclick = () => { const t = S.timer; save({ 'settings/timer': null }); toast('Timer discarded.', () => save({ 'settings/timer': t })); };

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
  else if (a.gd || a.md) { const coll = a.gd ? 'gym' : 'money', id = a.gd || a.md, { id: _, ...old } = S[coll][id]; saveDoc(coll, id, null); toast('Deleted.', () => saveDoc(coll, id, old)); }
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
  try { await navigator.clipboard.writeText(text); } catch { const t = document.createElement('textarea'); t.value = text; document.body.append(t); t.select(); document.execCommand('copy'); t.remove(); }
  toast('Copied. Paste it into a chat with Claude.');
};

/* ---------- backup file: the online tracker uses the same format, so its file can be imported here ---------- */
function backup() {
  const plain = o => Object.fromEntries(Object.entries(o).map(([id, { id: _, ...doc }]) => [id, doc]));
  return { exported: new Date().toISOString(), goals: S.goals, focus: S.focus, days: S.days, gym: plain(S.gym), money: plain(S.money), reviews: plain(S.reviews) };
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
  try { const x = JSON.parse(await f.text()); if (!x.days && !x.money && !x.gym) throw new Error(); const n = await restore(x); say(''); fillGoals(); toast(n ? `Imported ${plural(n, 'value')}.` : 'Nothing new in that file.'); }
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
Sync.on(() => { $('sub').textContent = syncText() || 'Leaf = habit, flower = workout'; if (S.tab === 'goals') drawSync(); });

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
  for (const [k, c] of Store.cells) apply(k, c.v);
  $('gdate').value = $('mdate').value = S.date;
  if (location.hostname.endsWith('.github.io')) $('gh-owner').value = location.hostname.split('.')[0];
  links(); route(); $('main').hidden = false;
  if (location.search === '?add') $('q').focus(); // the "Quick add" shortcut on the app icon
  Sync.start();
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    await navigator.serviceWorker.register('sw.js');
    await navigator.serviceWorker.ready;
    if (!Store.meta.offline) { Store.setMeta('offline', true); toast('Ready. This app now opens without internet.'); }
  }
})();
