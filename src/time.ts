// Iraq-local time helpers. NKERP's *WithTimeZone / ArrivalDepartureTime values
// are already Iraq local time ("2026-12-17T15:05:00"), so every calculation
// here works on "naive local" timestamps: milliseconds as if the local wall
// clock were UTC. That keeps the maths free of time-zone conversions.

export const IRAQ_OFFSET_MIN = 180; // Asia/Baghdad, UTC+3, no daylight saving
const DAY_MS = 86_400_000;
const MIN_MS = 60_000;

/** "YYYY-MM-DD" → naive ms at local midnight. */
export function dayStart(date: string): number {
  const ms = Date.parse(`${date}T00:00:00Z`);
  if (Number.isNaN(ms)) throw new Error(`Bad date: ${date}`);
  return ms;
}

export function isIsoDate(s: string | null | undefined): s is string {
  if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  return !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s);
}

export function addDays(date: string, n: number): string {
  return new Date(dayStart(date) + n * DAY_MS).toISOString().slice(0, 10);
}

/** Today's date in Iraq. */
export function iraqToday(now = Date.now()): string {
  return new Date(now + IRAQ_OFFSET_MIN * MIN_MS).toISOString().slice(0, 10);
}

/** Local midnight of a date in Iraq, as a UTC ISO string (what NKERP's dashboard wants). */
export function iraqMidnightUtc(date: string): string {
  return new Date(dayStart(date) - IRAQ_OFFSET_MIN * MIN_MS).toISOString();
}

/** Parse an NKERP local time string ("2026-12-17T15:05:00") to naive ms. */
export function parseLocal(s: string | null | undefined): number | null {
  if (!s) return null;
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})/.exec(s);
  if (!m) return null;
  // NKERP writes an unset time as "0001-01-01T00:00:00".
  if (m[1] < '2000') return null;
  const ms = Date.parse(`${m[1]}T${m[2]}:${m[3]}:00Z`);
  return Number.isNaN(ms) ? null : ms;
}

export function localDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** Naive ms → "2026-12-17T15:05" (no zone, Iraq local). */
export function localIso(ms: number): string {
  return new Date(ms).toISOString().slice(0, 16);
}

export function addMinutes(ms: number, min: number): number {
  return ms + min * MIN_MS;
}

export function roundTo15(ms: number): number {
  const q = 15 * MIN_MS;
  return Math.round(ms / q) * q;
}

function parts(ms: number): { h: number; m: number; period: 'AM' | 'PM' } {
  const d = new Date(ms);
  const H = d.getUTCHours();
  return { h: H % 12 === 0 ? 12 : H % 12, m: d.getUTCMinutes(), period: H < 12 ? 'AM' : 'PM' };
}

/** 12-hour clock: "3:05 PM". */
export function time12(ms: number): string {
  const p = parts(ms);
  return `${p.h}:${String(p.m).padStart(2, '0')} ${p.period}`;
}

/** "~12:30–1:00 PM", or "~11:45 AM–12:15 PM" when the period changes. */
export function range12(start: number, end: number): string {
  const a = parts(start);
  const b = parts(end);
  const aT = `${a.h}:${String(a.m).padStart(2, '0')}`;
  const bT = `${b.h}:${String(b.m).padStart(2, '0')}`;
  if (start === end) return `~${aT} ${a.period}`;
  return a.period === b.period ? `~${aT}–${bT} ${b.period}` : `~${aT} ${a.period}–${bT} ${b.period}`;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export function weekdayShort(ms: number): string {
  return WEEKDAYS[new Date(ms).getUTCDay()];
}
