// Pure arrivals logic: dashboard diff, transport matching, Faiz arrival times
// and grouping. No I/O here, so it is fully unit-tested against real NKERP days.

import { shortName } from './names';
import {
  addDays, addMinutes, localDate, localIso, parseLocal, range12, roundTo15, time12, weekdayShort,
} from './time';

// ---- NKERP row shapes (only the fields we read) ----------------------------

export interface CapacityTour {
  TourId: number;
  TourReferenceNo: string;
  OfficeName: string;
  PaxRequiredCount: number;
  PaxNotRequiredCount: number;
}

export interface ArrivalRow {
  TourId: number;
  TourReferenceNo: string;
  OfficeName: string;
  GroupLeaderName: string;
  NoOfPax: number;
  PaxRequiredAcc: number;
  PaxNotRequiredAcc: number;
  SubVenue: string;
  ArrivalPort: string;
  FlightCode: string;
  ArrivalTimeWithTimeZone: string;
  Transport: boolean;
}

export interface TransferRow {
  TourId: number;
  TourReferenceNo: string;
  OfficeName: string;
  GroupLeaderName: string;
  NoOfPax: number;
  PaxRequiredAcc: number;
  PaxNotRequiredAcc: number;
  SubVenueFrom: string;
  SubVenueTo: string;
  ArrivalDepartureTime: string;
  Transport: boolean;
}

// ---- Travel-time rules ------------------------------------------------------

export type Mode = 'baghdad' | 'najaf' | 'basra' | 'najafsub';

export interface Rule {
  /** Minutes to get out of the airport (customs, bags). */
  exit: number;
  /** Drive to Karbala, shortest and longest, in minutes. */
  driveMin: number;
  driveMax: number;
}

export type Rules = Record<Mode, Rule>;

export const DEFAULT_RULES: Rules = {
  baghdad: { exit: 60, driveMin: 120, driveMax: 150 },
  najaf: { exit: 45, driveMin: 90, driveMax: 120 },
  basra: { exit: 60, driveMin: 330, driveMax: 360 },
  najafsub: { exit: 0, driveMin: 90, driveMax: 120 },
};

export const MODES: Mode[] = ['baghdad', 'najaf', 'basra', 'najafsub'];

const MODE_LABEL: Record<Mode, string> = {
  baghdad: 'Baghdad airport',
  najaf: 'Najaf airport',
  basra: 'Basra airport',
  najafsub: 'From Najaf',
};

/** Parse "baghdad:60:120:150;najaf:45:90:120;..." — anything missing or invalid keeps its default. */
export function parseRules(param: string | null | undefined): Rules {
  const rules: Rules = structuredClone(DEFAULT_RULES);
  if (!param) return rules;
  for (const part of param.split(';')) {
    const [mode, ...nums] = part.split(':');
    if (!MODES.includes(mode as Mode) || nums.length !== 3) continue;
    const [exit, driveMin, driveMax] = nums.map((n) => Number(n));
    const ok = [exit, driveMin, driveMax].every((n) => Number.isInteger(n) && n >= 0 && n <= 1440);
    if (!ok || driveMax < driveMin) continue;
    rules[mode as Mode] = { exit, driveMin, driveMax };
  }
  return rules;
}

// ---- Ports & flights --------------------------------------------------------

export type Port = 'baghdad' | 'najaf' | 'basra' | 'safwan' | 'unknown';

export function classifyPort(port: string | null | undefined): Port {
  const p = (port ?? '').toLowerCase();
  if (p.includes('baghdad')) return 'baghdad';
  if (p.includes('najaf')) return 'najaf';
  if (p.includes('basra')) return 'basra';
  if (p.includes('saffan') || p.includes('safwan') || p.includes('safawan')) return 'safwan';
  return 'unknown';
}

/** "FZ 221 EVE" → "FZ 221"; "NA 7 AM" (no flight, by road) → null. */
export function normaliseFlight(code: string | null | undefined): string | null {
  const c = (code ?? '').trim().toUpperCase().replace(/\s+/g, ' ');
  if (!c || /^NA\b/.test(c)) return null;
  const m = /^([A-Z0-9]{2})\s?-?\s?(\d{1,4})/.exec(c);
  return m ? `${m[1]} ${m[2]}` : c;
}

export function tourNumber(ref: string): string {
  const last = (ref ?? '').split('/').pop() ?? '';
  return last || String(ref ?? '');
}

function cleanName(s: string | null | undefined): string {
  return (s ?? '').replace(/\s+/g, ' ').trim();
}

// ---- Step 1: dashboard diff -------------------------------------------------

/** Karbala dashboard, keyed by date "YYYY-MM-DD". */
export type Dashboard = Record<string, CapacityTour[]>;

/**
 * Tours that arrive at Faiz Karbala on `date`: in Karbala's CapacityTours on
 * `date` with Faiz people, and not there (with Faiz people) the day before.
 */
export function newFaizTours(dash: Dashboard, date: string): CapacityTour[] {
  const today = dash[date];
  const yesterday = dash[addDays(date, -1)];
  if (!today || !yesterday) return [];
  const before = new Set(yesterday.filter((t) => t.PaxRequiredCount > 0).map((t) => t.TourId));
  return today.filter((t) => t.PaxRequiredCount > 0 && !before.has(t.TourId));
}

// ---- Step 2: matching ------------------------------------------------------

export type Match =
  | { kind: 'arrival'; date: string; row: ArrivalRow }
  | { kind: 'transfer'; date: string; row: TransferRow }
  | { kind: 'none' };

/**
 * Find how a tour arriving at Faiz on `date` reaches Karbala: a Karbala arrival
 * row dated `date` or the day before, or a Najaf → Karbala transfer on `date`.
 */
export function matchTransport(
  tourId: number,
  date: string,
  arrivals: Record<string, ArrivalRow[]>,
  transfers: Record<string, TransferRow[]>,
): Match {
  const arr = (d: string) =>
    (arrivals[d] ?? []).find((r) => r.TourId === tourId && (r.SubVenue ?? '').toUpperCase() === 'KARBALA');
  const tr = (d: string) =>
    (transfers[d] ?? []).find(
      (r) => r.TourId === tourId
        && (r.SubVenueFrom ?? '').toUpperCase() === 'NAJAF'
        && (r.SubVenueTo ?? '').toUpperCase() === 'KARBALA',
    );

  const a0 = arr(date);
  if (a0) return { kind: 'arrival', date, row: a0 };
  const t0 = tr(date);
  if (t0) return { kind: 'transfer', date, row: t0 };
  const prev = addDays(date, -1);
  const a1 = arr(prev);
  if (a1) return { kind: 'arrival', date: prev, row: a1 };
  return { kind: 'none' };
}

// ---- Step 3: per-tour arrival ---------------------------------------------

export interface TourDetail {
  tourId: number;
  tourNo: string;
  office: string;
  leader: string;
  faiz: number;
  hotel: number;
  /** How NKERP has them coming. */
  via: string;
  port: string | null;
  flight: string | null;
  /** NKERP's own time, Iraq local, "YYYY-MM-DDTHH:mm". */
  nkerpTime: string | null;
  nkerpTimeText: string | null;
  transport: boolean | null;
}

interface TourArrival {
  group: string;
  detail: TourDetail;
  /** Group key part describing how they come. */
  wayKey: string;
  mode: Mode | null;
  warning: string | null;
  nkerpMs: number | null;
  flight: string | null;
  portLabel: string | null;
  start: number | null;
  end: number | null;
  /** The Karbala arrival date in the dashboard. */
  dashDate: string;
}

function faizWindow(mode: Mode, nkerpMs: number, rules: Rules) {
  const r = rules[mode];
  return {
    start: roundTo15(addMinutes(nkerpMs, r.exit + r.driveMin)),
    end: roundTo15(addMinutes(nkerpMs, r.exit + r.driveMax)),
  };
}

const PORT_LABEL: Record<Exclude<Port, 'safwan' | 'unknown'>, string> = {
  baghdad: 'Baghdad airport',
  najaf: 'Najaf airport',
  basra: 'Basra airport',
};

export interface SafwanTour {
  tourNo: string;
  group: string;
  faiz: number;
}

function tourArrival(
  tour: CapacityTour,
  dashDate: string,
  match: Match,
  rules: Rules,
): TourArrival | { safwan: SafwanTour } {
  const group = shortName(tour.OfficeName);
  const base = {
    tourId: tour.TourId,
    tourNo: tourNumber(tour.TourReferenceNo),
    office: cleanName(tour.OfficeName),
    faiz: tour.PaxRequiredCount,
    hotel: tour.PaxNotRequiredCount ?? 0,
  };

  if (match.kind === 'none') {
    return {
      group, dashDate, mode: null, nkerpMs: null, flight: null, portLabel: null, start: null, end: null,
      wayKey: 'none',
      warning: 'Not in NKERP transport',
      detail: {
        ...base, leader: '', via: 'No Karbala arrival or Najaf transfer in NKERP',
        port: null, flight: null, nkerpTime: null, nkerpTimeText: null, transport: null,
      },
    };
  }

  if (match.kind === 'transfer') {
    const r = match.row;
    const ms = parseLocal(r.ArrivalDepartureTime);
    const w = ms === null ? null : faizWindow('najafsub', ms, rules);
    return {
      group, dashDate, mode: 'najafsub', nkerpMs: ms, flight: null, portLabel: null,
      start: w?.start ?? null, end: w?.end ?? null,
      wayKey: `najafsub|${ms === null ? '?' : localIso(ms)}`,
      warning: ms === null ? 'No transfer time in NKERP' : null,
      detail: {
        ...base,
        leader: cleanName(r.GroupLeaderName),
        via: 'Najaf → Karbala transfer',
        port: 'Najaf', flight: null,
        nkerpTime: ms === null ? null : localIso(ms),
        nkerpTimeText: ms === null ? null : time12(ms),
        transport: !!r.Transport,
      },
    };
  }

  const r = match.row;
  const port = classifyPort(r.ArrivalPort);
  if (port === 'safwan') {
    return { safwan: { tourNo: base.tourNo, group, faiz: base.faiz } };
  }
  const ms = parseLocal(r.ArrivalTimeWithTimeZone);
  const flight = normaliseFlight(r.FlightCode);
  const known = port !== 'unknown';
  const w = known && ms !== null ? faizWindow(port, ms, rules) : null;
  const portLabel = known ? PORT_LABEL[port] : cleanName(r.ArrivalPort) || 'Unknown port';
  // Same flight on the same day groups together even if NKERP times differ;
  // road arrivals (no flight) group only on an identical time.
  const wayKey = flight
    ? `${port}|${portLabel}|${flight}|${ms === null ? '?' : localDate(ms)}`
    : `${port}|${portLabel}|road|${ms === null ? '?' : localIso(ms)}`;
  return {
    group, dashDate, mode: known ? port : null, nkerpMs: ms, flight, portLabel,
    start: w?.start ?? null, end: w?.end ?? null,
    wayKey,
    warning: !known ? `Port not recognised: ${portLabel}` : ms === null ? 'No arrival time in NKERP' : null,
    detail: {
      ...base,
      leader: cleanName(r.GroupLeaderName),
      via: portLabel,
      port: portLabel,
      flight: flight ?? (cleanName(r.FlightCode) || null),
      nkerpTime: ms === null ? null : localIso(ms),
      nkerpTimeText: ms === null ? null : time12(ms),
      transport: !!r.Transport,
    },
  };
}

// ---- Step 4: grouping & the day's list ------------------------------------

export interface ArrivalGroup {
  key: string;
  group: string;
  people: number;
  /** "From Najaf · 11:00 AM", "Baghdad airport · MS 637 · 3:05 PM". */
  how: string;
  /** "~12:30–1:00 PM", or the warning text when there is no time. */
  arrive: string;
  start: string | null;
  end: string | null;
  warning: string | null;
  timesDiffer: boolean;
  ownTransport: boolean;
  tours: TourDetail[];
}

export interface ArrivalsResult {
  date: string;
  groups: ArrivalGroup[];
  total: number;
  safwan: { people: number; tours: SafwanTour[] };
}

export interface ArrivalsInput {
  date: string;
  dashboard: Dashboard;
  arrivals: Record<string, ArrivalRow[]>;
  transfers: Record<string, TransferRow[]>;
  rules?: Rules;
}

/** The dates whose dashboard-new tours can reach Faiz on `date`. */
export function candidateDates(date: string): string[] {
  return [addDays(date, -1), date, addDays(date, 1)];
}

function nkerpWhen(ms: number, date: string): string {
  return localDate(ms) === date ? time12(ms) : `${weekdayShort(ms)} ${time12(ms)}`;
}

export function computeArrivals(input: ArrivalsInput): ArrivalsResult {
  const { date, dashboard, arrivals, transfers } = input;
  const rules = input.rules ?? DEFAULT_RULES;

  const shown: TourArrival[] = [];
  const safwan: SafwanTour[] = [];

  for (const dashDate of candidateDates(date)) {
    for (const tour of newFaizTours(dashboard, dashDate)) {
      const match = matchTransport(tour.TourId, dashDate, arrivals, transfers);
      const a = tourArrival(tour, dashDate, match, rules);
      if ('safwan' in a) {
        if (dashDate === date) safwan.push(a.safwan);
        continue;
      }
      // Timed tours appear on the day their Faiz arrival starts; untimed ones on
      // their dashboard day.
      const onDate = a.start !== null ? localDate(a.start) : a.dashDate;
      if (onDate === date) shown.push(a);
    }
  }

  const byKey = new Map<string, TourArrival[]>();
  for (const a of shown) {
    const key = `${a.group}|${a.wayKey}`;
    const list = byKey.get(key) ?? [];
    list.push(a);
    byKey.set(key, list);
  }

  const groups: (ArrivalGroup & { sortStart: number })[] = [];
  for (const [key, list] of byKey) {
    const first = list[0];
    const times = list.map((a) => a.nkerpMs).filter((t): t is number => t !== null);
    const latest = times.length ? Math.max(...times) : null;
    const timesDiffer = new Set(times).size > 1;

    let start: number | null = null;
    let end: number | null = null;
    if (first.mode && latest !== null && !first.warning) {
      ({ start, end } = faizWindow(first.mode, latest, rules));
    }

    let how: string;
    if (first.wayKey === 'none') how = 'Not in NKERP transport';
    else if (first.mode === 'najafsub') how = `From Najaf · ${latest === null ? 'time not set' : nkerpWhen(latest, date)}`;
    else {
      const bits = [first.portLabel ?? 'Airport', first.flight ?? 'by road'];
      if (latest !== null) bits.push(nkerpWhen(latest, date));
      how = bits.join(' · ');
    }

    const tours = list
      .map((a) => a.detail)
      .sort((x, y) => y.faiz - x.faiz || x.tourNo.localeCompare(y.tourNo));

    groups.push({
      key,
      group: first.group,
      people: list.reduce((s, a) => s + a.detail.faiz, 0),
      how,
      arrive: start !== null && end !== null ? range12(start, end) : (first.warning ?? 'Time unknown'),
      start: start === null ? null : localIso(start),
      end: end === null ? null : localIso(end),
      warning: start === null ? (first.warning ?? 'Time unknown') : null,
      timesDiffer,
      ownTransport: list.some((a) => a.detail.transport === false),
      tours,
      sortStart: start ?? Number.MAX_SAFE_INTEGER,
    });
  }

  groups.sort(
    (a, b) => a.sortStart - b.sortStart || b.people - a.people || a.group.localeCompare(b.group),
  );

  const total = groups.reduce((s, g) => s + g.people, 0);
  return {
    date,
    groups: groups.map(({ sortStart: _s, ...g }) => g),
    total,
    safwan: { people: safwan.reduce((s, t) => s + t.faiz, 0), tours: safwan },
  };
}

export function modeLabel(mode: Mode): string {
  return MODE_LABEL[mode];
}
