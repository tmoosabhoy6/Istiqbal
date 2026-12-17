'use strict';

// ---- The two Faiz houses, and their travel-time rules (saved in this browser)

const CITIES = [
  {
    id: 'karbala', label: 'Karbala', settingsKey: 'faiz-arrivals:rules:v1', param: 'rules',
    modes: [
      { id: 'baghdad', label: 'Baghdad airport', exit: 60, driveMin: 120, driveMax: 150 },
      { id: 'najaf', label: 'Najaf airport', exit: 45, driveMin: 90, driveMax: 120 },
      { id: 'basra', label: 'Basra airport', exit: 60, driveMin: 330, driveMax: 360 },
      { id: 'transfer', label: 'From Najaf', exit: 0, driveMin: 90, driveMax: 120, noExit: true },
    ],
  },
  {
    id: 'najaf', label: 'Najaf', settingsKey: 'faiz-arrivals:rules:najaf:v1', param: 'najafRules',
    modes: [
      { id: 'baghdad', label: 'Baghdad airport', exit: 60, driveMin: 150, driveMax: 180 },
      { id: 'najaf', label: 'Najaf airport', exit: 45, driveMin: 15, driveMax: 30 },
      { id: 'basra', label: 'Basra airport', exit: 60, driveMin: 270, driveMax: 300 },
      { id: 'transfer', label: 'From Karbala', exit: 0, driveMin: 90, driveMax: 120, noExit: true },
    ],
  },
];
const CITY_KEY = 'faiz-arrivals:city';
const cityOf = (id) => CITIES.find((c) => c.id === id) || CITIES[0];
const isCity = (id) => CITIES.some((c) => c.id === id);

function defaultRules(city) {
  return Object.fromEntries(city.modes.map((m) => [m.id, { exit: m.exit, driveMin: m.driveMin, driveMax: m.driveMax }]));
}

function loadRules(city) {
  const rules = defaultRules(city);
  try {
    const saved = JSON.parse(localStorage.getItem(city.settingsKey) || 'null');
    if (saved && typeof saved === 'object') {
      for (const m of city.modes) {
        // Settings saved before Najaf was added call the drive between the cities "najafsub".
        const r = saved[m.id] || (m.id === 'transfer' ? saved.najafsub : null);
        if (r && [r.exit, r.driveMin, r.driveMax].every((n) => Number.isInteger(n) && n >= 0 && n <= 1440) && r.driveMax >= r.driveMin) {
          rules[m.id] = { exit: m.noExit ? 0 : r.exit, driveMin: r.driveMin, driveMax: r.driveMax };
        }
      }
    }
  } catch { /* keep defaults */ }
  return rules;
}

function rulesParam(city, rules) {
  return city.modes.map((m) => `${m.id}:${rules[m.id].exit}:${rules[m.id].driveMin}:${rules[m.id].driveMax}`).join(';');
}

function isDefaultRules(city, rules) {
  return rulesParam(city, rules) === rulesParam(city, defaultRules(city));
}

function savedCity() {
  try {
    const c = localStorage.getItem(CITY_KEY);
    return isCity(c) ? c : 'karbala';
  } catch {
    return 'karbala';
  }
}

// ---- Dates & times --------------------------------------------------------

const DAY = 86400000;
const iraqNow = () => new Date(Date.now() + 3 * 3600000);
const iraqToday = () => iraqNow().toISOString().slice(0, 10);
const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const isIsoDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '') && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));

function dayLabel(date, today) {
  const d = new Date(`${date}T00:00:00Z`);
  const long = d.toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' });
  const withYear = date.slice(0, 4) === today.slice(0, 4) ? long : `${long} ${date.slice(0, 4)}`;
  if (date === today) return `Today · ${withYear}`;
  if (date === addDays(today, 1)) return `Tomorrow · ${withYear}`;
  return withYear;
}

function time12(ms) {
  const d = new Date(ms);
  const H = d.getUTCHours();
  return `${H % 12 === 0 ? 12 : H % 12}:${String(d.getUTCMinutes()).padStart(2, '0')} ${H < 12 ? 'AM' : 'PM'}`;
}

function fetchedLabel(iso) {
  const ms = Date.parse(iso) + 3 * 3600000; // Iraq time
  const sameDay = new Date(ms).toISOString().slice(0, 10) === iraqToday();
  const when = sameDay ? time12(ms) : `${new Date(ms).toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' })}, ${time12(ms)}`;
  return `Data from NKERP at ${when} (Iraq time)`;
}

function minutesLabel(min) {
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (!h) return `${m}m`;
  return m ? `${h}h${String(m).padStart(2, '0')}` : `${h}h`;
}

// ---- Tiny DOM helper -------------------------------------------------------

function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === false || v === null || v === undefined) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

function svg(path) {
  const ns = 'http://www.w3.org/2000/svg';
  const s = document.createElementNS(ns, 'svg');
  s.setAttribute('viewBox', '0 0 20 20');
  s.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', path);
  s.append(p);
  return s;
}

// ---- State -----------------------------------------------------------------

const $ = (id) => document.getElementById(id);
const state = {
  date: iraqToday(),
  city: savedCity(),
  rules: Object.fromEntries(CITIES.map((c) => [c.id, loadRules(c)])),
  /** Loaded days by date: { date, cities, fetchedAt, from } — `from` is the first day of the run it came in. */
  days: new Map(),
  today: null,
  error: null,
  loading: false,
  /** First day of a run to load again even though it is already here (Refresh, new settings, old data). */
  reload: null,
  open: new Set(),
};

// ---- Loading ---------------------------------------------------------------

// NKERP is read for a run of days at once, so stepping between them needs no
// new load. The slow part of a read takes about as long for four days as for one.
const RUN_DAYS = 4;
// A day shown again after this long is quietly loaded again.
const STALE_MS = 15 * 60000;

/** Which run of days to load next, or null when the chosen date is here and nothing is to be reloaded. */
function nextRun() {
  if (state.reload) return state.reload;
  if (state.days.has(state.date)) return null;
  // Stepping back from the earliest loaded day loads the days before it;
  // anything else loads the days from the chosen date on.
  const earliest = [...state.days.keys()].sort()[0];
  return earliest && state.date === addDays(earliest, -1) ? addDays(state.date, 1 - RUN_DAYS) : state.date;
}

async function fetchRun(from) {
  const q = new URLSearchParams({ date: from, days: String(RUN_DAYS) });
  for (const c of CITIES) {
    if (!isDefaultRules(c, state.rules[c.id])) q.set(c.param, rulesParam(c, state.rules[c.id]));
  }
  const res = await fetch(`/api/arrivals?${q}`, { headers: { Accept: 'application/json' }, cache: 'no-store' });
  const body = await res.json().catch(() => null);
  if (!res.ok || !body || body.error) {
    throw Object.assign(new Error(body?.error || `The server answered ${res.status}.`), { kind: body?.kind });
  }
  const complete = Array.isArray(body.days) && body.days.length === RUN_DAYS
    && body.days.every((d, i) => d.date === addDays(from, i) && CITIES.every((c) => Array.isArray(d.cities?.[c.id]?.direct)));
  if (!complete) throw new Error('The server sent an incomplete answer. Press Refresh.');
  return body;
}

/** Load until the chosen date is here. Only one read of NKERP runs at a time. */
async function load() {
  if (state.loading) return;
  state.loading = true;
  try {
    for (let from = nextRun(); from; from = nextRun()) {
      state.error = null;
      state.reload = null;
      renderControls();
      renderSheet();
      const rules = JSON.stringify(state.rules);
      try {
        const body = await fetchRun(from);
        // Times worked out with settings that have since changed are not kept.
        if (rules !== JSON.stringify(state.rules)) continue;
        state.today = body.today;
        for (const d of body.days) state.days.set(d.date, { ...d, fetchedAt: body.fetchedAt, from });
      } catch (err) {
        state.error = {
          message: err?.message && !/Failed to fetch|NetworkError|Load failed/i.test(err.message)
            ? err.message
            : 'No connection. Check the internet and press Refresh.',
          kind: err?.kind,
        };
        break;
      }
    }
  } finally {
    state.loading = false;
    renderControls();
    renderSheet();
  }
}

/** Load the chosen date's run of days again, keeping what is shown until the new answer is in. */
function refresh() {
  state.reload = state.days.get(state.date)?.from || state.date;
  load();
}

function refreshIfOld() {
  const day = state.days.get(state.date);
  if (day && !state.loading && Date.now() - Date.parse(day.fetchedAt) > STALE_MS) refresh();
}

function syncUrl() {
  const url = new URL(window.location.href);
  if (state.date === iraqToday()) url.searchParams.delete('date');
  else url.searchParams.set('date', state.date);
  if (state.city === 'karbala') url.searchParams.delete('city');
  else url.searchParams.set('city', state.city);
  history.replaceState(null, '', url);
}

function setDate(date) {
  if (!isIsoDate(date) || date === state.date) return;
  state.date = date;
  state.open.clear();
  state.error = null;
  syncUrl();
  renderControls();
  renderSheet();
  load();
  refreshIfOld();
}

// Both houses come in one answer, so switching needs no new load.
function setCity(city) {
  if (!isCity(city) || city === state.city) return;
  state.city = city;
  state.open.clear();
  try { localStorage.setItem(CITY_KEY, city); } catch { /* not saved */ }
  syncUrl();
  renderSettings();
  renderControls();
  renderSheet();
}

/** The loaded list for the chosen date and house, or null. */
function current() {
  const d = state.days.get(state.date);
  if (!d) return null;
  return { ...d.cities[state.city], today: state.today, fetchedAt: d.fetchedAt };
}

// ---- Rendering -------------------------------------------------------------

function renderControls() {
  $('date').value = state.date;
  $('today').hidden = state.date === iraqToday();
  $('refresh').classList.toggle('is-loading', state.loading);
  $('refresh').disabled = state.loading;
  const f = $('fetched');
  f.classList.toggle('is-error', !!state.error);
  const loaded = state.days.get(state.date);
  if (state.loading) f.textContent = loaded ? 'Refreshing from NKERP…' : `Loading ${RUN_DAYS} days from NKERP… this can take 10–20 seconds`;
  else if (state.error) f.textContent = 'Could not load from NKERP';
  else if (loaded) f.textContent = fetchedLabel(loaded.fetchedAt);

  for (const c of CITIES) {
    const btn = document.querySelector(`.city[data-city="${c.id}"]`);
    const total = loaded ? loaded.cities[c.id].total : null;
    btn.setAttribute('aria-pressed', String(c.id === state.city));
    btn.setAttribute('aria-label', `Faiz ${c.label}${total === null ? '' : `, ${total} arriving`}`);
    $(`count-${c.id}`).textContent = total === null ? '–' : total;
  }
}

function transportTag(t) {
  if (t.transport === null) return h('span', { class: 'tag warn' }, 'Not in NKERP transport');
  return t.transport
    ? h('span', { class: 'tour-meta' }, 'Transport: Yes')
    : h('span', {}, h('span', { class: 'tour-meta' }, 'Transport: No '), h('span', { class: 'tag' }, 'own transport'));
}

function tourItem(t) {
  const here = cityOf(state.city).label;
  let how;
  if (t.kind === 'transfer') {
    how = [t.via, t.nkerpTimeText ? `leaves ${t.nkerpTimeText}` : null, t.reachTimeText ? `NKERP ${here} time ${t.reachTimeText}` : null];
  } else if (t.kind === 'arrival') {
    how = [t.port, t.flight, t.nkerpTimeText ? `NKERP ${t.nkerpTimeText}` : null];
  } else {
    how = [t.via];
  }
  return h('li', { class: 'tour' },
    h('div', { class: 'tour-top' },
      h('span', { class: 'tour-no' }, t.tourNo),
      t.leader ? h('span', { class: 'tour-leader' }, t.leader) : null),
    h('div', { class: 'tour-split' }, `${t.faiz} Faiz · ${t.hotel} hotel`,
      t.transportFaiz !== null && t.transportFaiz !== undefined
        ? [' ', h('span', { class: 'tag warn' }, `NKERP transport list says ${t.transportFaiz} Faiz`)]
        : null),
    h('div', { class: 'tour-meta' }, how.filter(Boolean).join(' · ')),
    h('div', {}, transportTag(t)));
}

function groupItem(g, i) {
  const isOpen = state.open.has(g.key);
  const detailsId = `details-${i}`;
  const notes = [];
  if (g.timesDiffer) notes.push(h('span', { class: 'note' }, 'Times differ in NKERP'));

  const details = h('div', { class: `details${isOpen ? ' is-open' : ''}`, id: detailsId },
    h('div', {}, h('ul', { class: 'tour-list' }, g.tours.map(tourItem))));

  const button = h('button', {
    class: 'row-main', type: 'button', 'aria-expanded': String(isOpen), 'aria-controls': detailsId,
    onclick: () => {
      const open = !state.open.has(g.key);
      if (open) state.open.add(g.key); else state.open.delete(g.key);
      button.setAttribute('aria-expanded', String(open));
      details.classList.toggle('is-open', open);
    },
  },
  h('span', { class: 'people' }, g.people),
  h('span', { class: 'group' },
    h('span', { class: 'group-name' }, g.group),
    h('span', { class: 'how' }, g.how.split(' · ').flatMap((seg, j) => [j ? ' · ' : null, h('span', { class: 'seg' }, seg)])),
    notes),
  h('span', { class: `arrive${g.warning ? ' is-warn' : ''}` }, g.arrive),
  h('span', { class: 'chev' }, svg('M5.5 7.5 10 12l4.5-4.5')));

  return h('li', {}, button, details);
}

function skeletonRows() {
  return [0, 1, 2].map(() => h('li', { class: 'skeleton' },
    h('div', { class: 'row-main' },
      h('span', { class: 'bar big' }),
      h('span', {}, h('span', { class: 'bar name' }), h('span', { class: 'bar how' })),
      h('span', { class: 'bar time' }),
      h('span', {}))));
}

function renderSheet() {
  const today = state.today || iraqToday();
  const city = cityOf(state.city);
  $('sheet-title').textContent = `Arrivals at Faiz ${city.label}`;
  $('day-label').textContent = dayLabel(state.date, today);
  const rows = $('rows');
  const sheet = $('sheet');
  sheet.setAttribute('aria-busy', String(state.loading && !state.days.has(state.date)));

  const d = current();
  if (state.error && !d) {
    rows.replaceChildren(h('li', { class: 'error-box', role: 'alert' },
      h('p', {}, state.error.message),
      state.error.kind === 'login-rejected'
        ? h('small', {}, 'Nothing will be retried until the password secret is fixed.')
        : h('button', { class: 'secondary', type: 'button', onclick: refresh }, 'Try again')));
    $('total').textContent = '–';
  } else if (!d) {
    rows.replaceChildren(...skeletonRows());
    $('total').textContent = '–';
  } else if (!d.groups.length) {
    rows.replaceChildren(h('li', { class: 'empty' }, h('strong', {}, `No Faiz ${city.label} arrivals on this date`)));
    $('total').textContent = '0';
  } else {
    rows.replaceChildren(...d.groups.map(groupItem));
    $('total').textContent = d.total;
  }

  if (state.error && d) {
    $('fetched').textContent = `Refresh failed: ${state.error.message} Showing ${fetchedLabel(d.fetchedAt).toLowerCase()}.`;
  }

  // Cross-check: people NKERP's own arrival and transfer lists bring here on
  // this date who are not in the list above. Never hidden.
  const check = $('check');
  if (d && d.unlisted && d.unlisted.people > 0) {
    const n = d.unlisted.people;
    check.replaceChildren(
      h('strong', {}, `Check in NKERP: ${n} more Faiz ${n === 1 ? 'person is' : 'people are'} in NKERP’s transport lists for this date`),
      h('span', {}, `Not counted above, because the accommodation dashboard does not show ${n === 1 ? 'this tour' : 'these tours'} as new at Faiz ${city.label} on this date.`),
      h('ul', {}, d.unlisted.tours.map((t) => h('li', {}, `${t.group} ${t.tourNo} · ${t.faiz} Faiz · ${t.how}`))));
    check.hidden = false;
  } else {
    check.replaceChildren();
    check.hidden = true;
  }

  const ns = $('not-shown');
  if (d && d.safwan.people > 0) {
    const tours = d.safwan.tours.map((t) => `${t.group} ${t.tourNo}`).join(', ');
    ns.textContent = `Outside the Faiz total · ${d.safwan.people} Faiz ${d.safwan.people === 1 ? 'person' : 'people'} arriving by Safwan border (${tours})`;
    ns.hidden = false;
  } else {
    ns.hidden = true;
  }

  const direct = $('direct');
  direct.hidden = !d?.direct?.length;
  direct.replaceChildren();
  if (!direct.hidden) {
    direct.append(
      h('header', { class: 'sheet-head' },
        h('h2', {}, `${city.label} first`),
        h('p', {}, 'NKERP airport and border arrivals · Includes hotel guests')),
      h('ul', { class: 'rows' }, d.direct.map(t => h('li', {},
        h('div', { class: 'group' },
          h('strong', { class: 'group-name' }, `${t.group} · ${t.tourNo}`),
          h('span', { class: 'how' }, t.how)),
        h('div', { class: 'split' },
          h('strong', {}, `${t.people} ${t.people === 1 ? 'person' : 'people'}`),
          h('span', { class: 'how' }, `${t.faiz} Faiz`))))));
  }

  $('download').disabled = !d;
  $('share').disabled = !d;
}

// ---- Image export (drawn on canvas so it matches the card exactly) --------

const C = {
  maroon: '#7e2a33', soft: '#f1d9dc', blush: '#fbf5f5', ink: '#2b1d1f', muted: '#7d6b6d',
  line: '#eee3e4', rowLine: '#f3eaeb', ground: '#efe7e8', warn: '#9a5b00',
};
const FONT = "'Readex Pro', system-ui, sans-serif";

function roundRect(ctx, x, y, w, hgt, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + hgt, r);
  ctx.arcTo(x + w, y + hgt, x, y + hgt, r);
  ctx.arcTo(x, y + hgt, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function fit(ctx, text, max) {
  if (ctx.measureText(text).width <= max) return text;
  let t = text;
  while (t.length > 1 && ctx.measureText(`${t}…`).width > max) t = t.slice(0, -1);
  return `${t.trimEnd()}…`;
}

async function drawImage(d) {
  await Promise.all([400, 500, 600].map((w) => document.fonts.load(`${w} 18px 'Readex Pro'`).catch(() => null)));

  const W = 760, M = 20, PAD = 28, X_GROUP = 124, X_RIGHT = W - PAD;
  const HEAD = 108, COLS = 44, ROW = 80, EMPTY = 104, FOOT = 80;
  const body = d.groups.length ? d.groups.length * ROW : EMPTY;
  const H = HEAD + COLS + body + FOOT;
  const scale = 2;

  const canvas = document.createElement('canvas');
  canvas.width = (W + M * 2) * scale;
  canvas.height = (H + M * 2) * scale;
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  ctx.textBaseline = 'alphabetic';

  ctx.fillStyle = C.ground;
  ctx.fillRect(0, 0, W + M * 2, H + M * 2);

  ctx.save();
  ctx.translate(M, M);
  ctx.shadowColor = 'rgba(98, 31, 39, 0.16)';
  ctx.shadowBlur = 18;
  ctx.shadowOffsetY = 6;
  roundRect(ctx, 0, 0, W, H, 22);
  ctx.fillStyle = '#fff';
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.clip();

  // Header
  ctx.fillStyle = C.maroon;
  ctx.fillRect(0, 0, W, HEAD);
  ctx.fillStyle = '#fff';
  ctx.font = `600 32px ${FONT}`;
  ctx.fillText(`Arrivals at Faiz ${cityOf(d.city).label}`, PAD, 52);
  ctx.fillStyle = C.soft;
  ctx.font = `400 18px ${FONT}`;
  ctx.fillText(dayLabel(d.date, d.today), PAD, 84);

  // Column labels
  let y = HEAD;
  ctx.font = `600 12px ${FONT}`;
  if ('letterSpacing' in ctx) ctx.letterSpacing = '1px';
  ctx.fillStyle = C.muted;
  ctx.fillText('PEOPLE', PAD, y + 27);
  ctx.fillText('GROUP', X_GROUP, y + 27);
  ctx.textAlign = 'right';
  ctx.fillText('ARRIVE AT FAIZ', X_RIGHT, y + 27);
  ctx.textAlign = 'left';
  if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
  y += COLS;
  ctx.fillStyle = C.line;
  ctx.fillRect(0, y - 1, W, 1);

  // Rows
  if (!d.groups.length) {
    ctx.fillStyle = C.ink;
    ctx.font = `500 19px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.fillText(`No Faiz ${cityOf(d.city).label} arrivals on this date`, W / 2, y + EMPTY / 2 + 7);
    ctx.textAlign = 'left';
    y += EMPTY;
  } else {
    d.groups.forEach((g, i) => {
      if (i > 0) {
        ctx.fillStyle = C.rowLine;
        ctx.fillRect(PAD, y, W - PAD * 2, 1);
      }
      ctx.fillStyle = C.maroon;
      ctx.font = `600 32px ${FONT}`;
      ctx.fillText(String(g.people), PAD, y + 51);

      ctx.textAlign = 'right';
      ctx.fillStyle = g.warning ? C.warn : C.ink;
      ctx.font = g.warning ? `500 15px ${FONT}` : `600 19px ${FONT}`;
      ctx.fillText(g.arrive, X_RIGHT, y + 47);
      const timeW = ctx.measureText(g.arrive).width;
      ctx.textAlign = 'left';

      const maxW = X_RIGHT - timeW - 24 - X_GROUP;
      ctx.fillStyle = C.ink;
      ctx.font = `600 19px ${FONT}`;
      ctx.fillText(fit(ctx, g.group, maxW), X_GROUP, y + 36);

      ctx.font = `400 14px ${FONT}`;
      ctx.fillStyle = C.muted;
      const how = fit(ctx, g.how, maxW);
      ctx.fillText(how, X_GROUP, y + 59);
      if (g.timesDiffer) {
        const x = X_GROUP + ctx.measureText(`${how}  `).width;
        if (x + 150 < X_GROUP + maxW) {
          ctx.fillStyle = C.warn;
          ctx.font = `500 12px ${FONT}`;
          ctx.fillText('times differ in NKERP', x, y + 59);
        }
      }
      y += ROW;
    });
  }

  // Footer
  ctx.fillStyle = C.blush;
  ctx.fillRect(0, y, W, FOOT);
  ctx.fillStyle = C.line;
  ctx.fillRect(0, y, W, 1);
  ctx.fillStyle = C.ink;
  ctx.font = `500 19px ${FONT}`;
  ctx.fillText('Total arriving', PAD, y + 47);
  ctx.textAlign = 'right';
  ctx.fillStyle = C.maroon;
  ctx.font = `600 36px ${FONT}`;
  ctx.fillText(String(d.total), X_RIGHT, y + 53);
  ctx.textAlign = 'left';

  ctx.restore();
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not make the image'))), 'image/png'));
}

function fileName(d) {
  return `faiz-${d.city}-arrivals-${d.date}.png`;
}

async function downloadImage() {
  const d = current();
  if (!d) return;
  const btn = $('download');
  btn.disabled = true;
  try {
    const blob = await drawImage(d);
    const url = URL.createObjectURL(blob);
    const a = h('a', { href: url, download: fileName(d) });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  } finally {
    btn.disabled = !current();
  }
}

async function shareImage() {
  const d = current();
  if (!d) return;
  const blob = await drawImage(d);
  const file = new File([blob], fileName(d), { type: 'image/png' });
  try {
    await navigator.share({ files: [file], title: `Arrivals at Faiz ${cityOf(d.city).label}` });
  } catch (err) {
    if (err?.name !== 'AbortError') downloadImage();
  }
}

// ---- Settings form ---------------------------------------------------------

function renderSettings() {
  const city = cityOf(state.city);
  $('settings-title').textContent = `Travel-time settings · Faiz ${city.label}`;
  $('settings-hint').textContent = `How long each way of coming takes to reach Faiz ${city.label} after the NKERP time. Saved on this device only.`;
  const container = $('rule-rows');
  container.replaceChildren(...city.modes.map((m) => {
    const r = state.rules[city.id][m.id];
    const input = (field, label, disabled) => h('label', {},
      h('span', { class: 'rule-label' }, label),
      h('input', {
        type: 'number', inputmode: 'numeric', min: '0', max: '1440', step: '5', name: `${m.id}.${field}`,
        value: String(r[field]), disabled, 'aria-label': `${m.label}: ${label} (minutes)`,
        oninput: updateShown,
      }));
    return h('div', { class: 'rule', role: 'row', 'data-mode': m.id },
      h('span', { class: 'rule-name', role: 'cell' }, m.label),
      h('span', { role: 'cell' }, input('exit', 'Out of airport', !!m.noExit)),
      h('span', { role: 'cell' }, input('driveMin', 'Drive from', false)),
      h('span', { role: 'cell' }, input('driveMax', 'Drive to', false)),
      h('span', { class: 'rule-shown', role: 'cell' }, ''));
  }));
  updateShown();
}

function readForm() {
  const rules = {};
  let ok = true;
  for (const m of cityOf(state.city).modes) {
    const get = (f) => $('settings-form').elements[`${m.id}.${f}`];
    const vals = {};
    for (const f of ['exit', 'driveMin', 'driveMax']) {
      const el = get(f);
      const n = Number(el.value);
      const valid = el.value !== '' && Number.isInteger(n) && n >= 0 && n <= 1440;
      el.setAttribute('aria-invalid', String(!valid));
      if (!valid) ok = false;
      vals[f] = n;
    }
    if (ok && vals.driveMax < vals.driveMin) {
      get('driveMax').setAttribute('aria-invalid', 'true');
      ok = false;
    }
    rules[m.id] = { exit: m.noExit ? 0 : vals.exit, driveMin: vals.driveMin, driveMax: vals.driveMax };
  }
  return ok ? rules : null;
}

function updateShown() {
  for (const row of document.querySelectorAll('.rule')) {
    const id = row.dataset.mode;
    const f = (k) => Number($('settings-form').elements[`${id}.${k}`].value);
    const a = f('exit') + f('driveMin');
    const b = f('exit') + f('driveMax');
    row.querySelector('.rule-shown').textContent = Number.isFinite(a) && Number.isFinite(b) && b >= a
      ? `NKERP time +${minutesLabel(a)} to +${minutesLabel(b)}`
      : 'Check these numbers';
  }
  $('saved').textContent = '';
}

/**
 * The times are worked out with the travel-time settings, so the loaded days
 * are out of date: the chosen date's run is loaded again and the rest dropped.
 */
function rulesChanged() {
  const from = state.days.get(state.date)?.from;
  for (const [date, d] of state.days) if (d.from !== from) state.days.delete(date);
  refresh();
}

function saveSettings(e) {
  e.preventDefault();
  const rules = readForm();
  if (!rules) {
    $('saved').textContent = 'Fix the highlighted numbers. “Drive to” must be at least “Drive from”.';
    return;
  }
  const city = cityOf(state.city);
  state.rules[city.id] = rules;
  if (isDefaultRules(city, rules)) localStorage.removeItem(city.settingsKey);
  else localStorage.setItem(city.settingsKey, JSON.stringify(rules));
  $('saved').textContent = 'Saved. Times updated.';
  rulesChanged();
}

function resetSettings() {
  const city = cityOf(state.city);
  state.rules[city.id] = defaultRules(city);
  localStorage.removeItem(city.settingsKey);
  renderSettings();
  $('saved').textContent = 'Back to the default times.';
  rulesChanged();
}

// ---- Start -----------------------------------------------------------------

function start() {
  const params = new URL(window.location.href).searchParams;
  const q = params.get('date');
  if (isIsoDate(q)) state.date = q;
  if (isCity(params.get('city'))) state.city = params.get('city');

  $('prev').addEventListener('click', () => setDate(addDays(state.date, -1)));
  $('next').addEventListener('click', () => setDate(addDays(state.date, 1)));
  $('today').addEventListener('click', () => setDate(iraqToday()));
  $('date').addEventListener('change', (e) => setDate(e.target.value));
  $('refresh').addEventListener('click', refresh);
  // Coming back to a page left open: bring the shown day up to date.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') refreshIfOld();
  });
  for (const btn of document.querySelectorAll('.city')) btn.addEventListener('click', () => setCity(btn.dataset.city));
  $('download').addEventListener('click', downloadImage);
  $('share').addEventListener('click', shareImage);
  $('settings-form').addEventListener('submit', saveSettings);
  $('reset-settings').addEventListener('click', resetSettings);

  try {
    const probe = new File([new Blob(['x'], { type: 'image/png' })], 'x.png', { type: 'image/png' });
    $('share').hidden = !(navigator.canShare && navigator.canShare({ files: [probe] }));
  } catch { /* no sharing */ }

  renderSettings();
  renderControls();
  renderSheet();
  load();
}

start();
