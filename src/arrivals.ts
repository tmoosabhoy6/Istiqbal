// Pure arrivals logic: dashboard diff, transport matching, Faiz arrival times,
// grouping and the cross-check against NKERP's transport lists. No I/O here,
// so it is fully unit-tested against real NKERP days.

import { shortName } from './names';
import {
  addDays, addMinutes, localDate, localIso, parseLocal, range12, roundTo15, time12, weekdayShort,
} from './time';

// ---- The two Faiz houses ---------------------------------------------------

export type City = 'karbala' | 'najaf';

export const CITIES: City[] = ['karbala', 'najaf'];

export const CITY: Record<City, { label: string; nkerp: string; subVenueId: number }> = {
  karbala: { label: 'Karbala', nkerp: 'KARBALA', subVenueId: 4 },
  najaf: { label: 'Najaf', nkerp: 'NAJAF', subVenueId: 3 },
};

export function isCity(s: string | null | undefined): s is City {
  return s === 'karbala' || s === 'najaf';
}

function isIn(city: City, subVenue: string | null | undefined): boolean {
  return (subVenue ?? '').trim().toUpperCase() === CITY[city].nkerp;
}

/** "NAJAF" → "Najaf". */
function placeName(subVenue: string | null | undefined): string {
  const s = (subVenue ?? '').trim().toLowerCase();
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : 'Other city';
}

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
  /** The city the tour goes to first. */
  SubVenue: string;
  ArrivalPort: string;
  FlightCode: string;
  ArrivalTimeWithTimeZone: string;
  Transport: boolean;
}

/**
 * One move between the two cities. NKERP gives a different time depending on
 * which city's list is read, so the loader reads both and keeps both.
 */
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
  Transport: boolean;
  /** When they leave SubVenueFrom (from that city's transfer list). */
  LeaveTime: string | null;
  /** NKERP's own time for them at SubVenueTo (from that city's transfer list). */
  ReachTime: string | null;
}

// ---- Travel-time rules ------------------------------------------------------

export type Mode = 'baghdad' | 'najaf' | 'basra' | 'transfer';

export interface Rule {
  /** Minutes to get out of the airport (customs, bags). */
  exit: number;
  /** Drive to Faiz, shortest and longest, in minutes. */
  driveMin: number;
  driveMax: number;
}

export type Rules = Record<Mode, Rule>;

export const DEFAULT_RULES: Record<City, Rules> = {
  karbala: {
    baghdad: { exit: 60, driveMin: 120, driveMax: 150 },
    najaf: { exit: 45, driveMin: 90, driveMax: 120 },
    basra: { exit: 60, driveMin: 330, driveMax: 360 },
    transfer: { exit: 0, driveMin: 90, driveMax: 120 },
  },
  najaf: {
    baghdad: { exit: 60, driveMin: 150, driveMax: 180 },
    najaf: { exit: 45, driveMin: 15, driveMax: 30 },
    basra: { exit: 60, driveMin: 270, driveMax: 300 },
    transfer: { exit: 0, driveMin: 90, driveMax: 120 },
  },
};

export const MODES: Mode[] = ['baghdad', 'najaf', 'basra', 'transfer'];

/** Older links and saved settings call the city-to-city drive "najafsub". */
const MODE_ALIAS: Record<string, Mode> = { najafsub: 'transfer', karbalasub: 'transfer' };

/** Parse "baghdad:60:120:150;najaf:45:90:120;..." — anything missing or invalid keeps its default. */
export function parseRules(param: string | null | undefined, city: City = 'karbala'): Rules {
  const rules: Rules = structuredClone(DEFAULT_RULES[city]);
  if (!param) return rules;
  for (const part of param.split(';')) {
    const [name, ...nums] = part.split(':');
    const mode = MODE_ALIAS[name] ?? (name as Mode);
    if (!MODES.includes(mode) || nums.length !== 3) continue;
    const [exit, driveMin, driveMax] = nums.map((n) => Number(n));
    const ok = [exit, driveMin, driveMax].every((n) => Number.isInteger(n) && n >= 0 && n <= 1440);
    if (!ok || driveMax < driveMin) continue;
    rules[mode] = { exit, driveMin, driveMax };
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

/** One city's accommodation dashboard, keyed by date "YYYY-MM-DD". */
export type Dashboard = Record<string, CapacityTour[]>;

/**
 * Tours that arrive at Faiz on `date`: in the city's CapacityTours on `date`
 * with Faiz people, and not there (with Faiz people) the day before.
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
 * Find how a tour arriving at Faiz in `city` on `date` gets there: an arrival
 * row for that city dated `date` or the day before, or a transfer into that
 * city from the other one on `date`.
 */
export function matchTransport(
  tourId: number,
  date: string,
  city: City,
  arrivals: Record<string, ArrivalRow[]>,
  transfers: Record<string, TransferRow[]>,
): Match {
  const arr = (d: string) => (arrivals[d] ?? []).find((r) => r.TourId === tourId && isIn(city, r.SubVenue));
  const tr = (d: string) =>
    (transfers[d] ?? []).find((r) => r.TourId === tourId && isIn(city, r.SubVenueTo) && !isIn(city, r.SubVenueFrom));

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
  /** A flight or road arrival into Iraq, a move from the other city, or no transport row at all. */
  kind: 'arrival' | 'transfer' | 'none';
  /** How NKERP has them coming: "Baghdad airport", "Najaf → Karbala". */
  via: string;
  port: string | null;
  flight: string | null;
  /** NKERP's own time, Iraq local, "YYYY-MM-DDTHH:mm": landing time, or when they leave the other city. */
  nkerpTime: string | null;
  nkerpTimeText: string | null;
  /** Transfers only: NKERP's own time for them in this city, e.g. "11:00 AM". */
  reachTimeText: string | null;
  transport: boolean | null;
  /** Set when NKERP's transport list has a different Faiz count from the dashboard. */
  transportFaiz: number | null;
}

interface TourArrival {
  group: string;
  detail: TourDetail;
  /** Group key part describing how they come. */
  wayKey: string;
  mode: Mode | null;
  warning: string | null;
  nkerpMs: number | null;
  /** True when nkerpMs is NKERP's time in this city already, so no drive is added. */
  exact: boolean;
  flight: string | null;
  portLabel: string | null;
  fromLabel: string | null;
  start: number | null;
  end: number | null;
  /** The Faiz arrival date in the dashboard. */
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
  city: City,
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
  const differs = (n: number | null | undefined) => (typeof n === 'number' && n !== base.faiz ? n : null);

  if (match.kind === 'none') {
    return {
      group, dashDate, mode: null, nkerpMs: null, exact: false, flight: null, portLabel: null, fromLabel: null,
      start: null, end: null,
      wayKey: 'none',
      warning: 'Not in NKERP transport',
      detail: {
        ...base, kind: 'none', leader: '', via: `No ${CITY[city].label} arrival or transfer in NKERP`,
        port: null, flight: null, nkerpTime: null, nkerpTimeText: null, reachTimeText: null,
        transport: null, transportFaiz: null,
      },
    };
  }

  if (match.kind === 'transfer') {
    const r = match.row;
    const from = placeName(r.SubVenueFrom);
    const leave = parseLocal(r.LeaveTime);
    const reach = parseLocal(r.ReachTime);
    // The drive is added to the time they leave the other city. If NKERP has
    // only its own time for this city, that is shown as it is.
    const ms = leave ?? reach;
    const exact = leave === null && reach !== null;
    const w = leave !== null
      ? faizWindow('transfer', leave, rules)
      : reach !== null ? { start: roundTo15(reach), end: roundTo15(reach) } : null;
    return {
      group, dashDate, mode: 'transfer', nkerpMs: ms, exact, flight: null, portLabel: null, fromLabel: from,
      start: w?.start ?? null, end: w?.end ?? null,
      wayKey: `transfer|${from}|${exact ? 'reach' : 'leave'}|${ms === null ? '?' : localIso(ms)}`,
      warning: ms === null ? 'No transfer time in NKERP' : null,
      detail: {
        ...base,
        kind: 'transfer',
        leader: cleanName(r.GroupLeaderName),
        via: `${from} → ${CITY[city].label}`,
        port: from, flight: null,
        nkerpTime: leave === null ? null : localIso(leave),
        nkerpTimeText: leave === null ? null : time12(leave),
        reachTimeText: reach === null ? null : time12(reach),
        transport: !!r.Transport,
        transportFaiz: differs(r.PaxRequiredAcc),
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
    group, dashDate, mode: known ? port : null, nkerpMs: ms, exact: false, flight, portLabel, fromLabel: null,
    start: w?.start ?? null, end: w?.end ?? null,
    wayKey,
    warning: !known ? `Port not recognised: ${portLabel}` : ms === null ? 'No arrival time in NKERP' : null,
    detail: {
      ...base,
      kind: 'arrival',
      leader: cleanName(r.GroupLeaderName),
      via: portLabel,
      port: portLabel,
      flight: flight ?? (cleanName(r.FlightCode) || null),
      nkerpTime: ms === null ? null : localIso(ms),
      nkerpTimeText: ms === null ? null : time12(ms),
      reachTimeText: null,
      transport: !!r.Transport,
      transportFaiz: differs(r.PaxRequiredAcc),
    },
  };
}

// ---- Step 4: grouping & the day's list ------------------------------------

export interface ArrivalGroup {
  key: string;
  group: string;
  people: number;
  /** "From Najaf · leaves 8:00 AM", "Baghdad airport · MS 637 · 3:05 PM". */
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

/** A tour NKERP's transport lists bring to Faiz on the date, that the list above does not hold. */
export interface UnlistedTour {
  tourNo: string;
  group: string;
  faiz: number;
  /** "Najaf airport · FZ 221 · 3:05 PM", "From Karbala · leaves 8:00 AM". */
  how: string;
}

export interface ArrivalsResult {
  date: string;
  city: City;
  groups: ArrivalGroup[];
  total: number;
  /** First city on the NKERP entry date, regardless of accommodation. */
  direct: { tourNo: string; group: string; people: number; faiz: number; how: string }[];
  safwan: { people: number; tours: SafwanTour[] };
  /** Cross-check: in NKERP's arrivals or transfers for the date, with Faiz people, but not placed above. */
  unlisted: { people: number; tours: UnlistedTour[] };
}

export interface ArrivalsInput {
  date: string;
  city: City;
  /** The accommodation dashboard for `city`. */
  dashboard: Dashboard;
  /** Arrival rows by date; rows for the other city are ignored. */
  arrivals: Record<string, ArrivalRow[]>;
  /** Transfers between the cities by date; moves out of `city` are ignored. */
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

function arrivalHow(r: ArrivalRow, date: string): string {
  const port = classifyPort(r.ArrivalPort);
  const label = port === 'safwan'
    ? 'Safwan border'
    : port === 'unknown' ? cleanName(r.ArrivalPort) || 'Unknown port' : PORT_LABEL[port];
  const ms = parseLocal(r.ArrivalTimeWithTimeZone);
  const bits = [label, normaliseFlight(r.FlightCode) ?? 'by road'];
  if (ms !== null) bits.push(nkerpWhen(ms, date));
  return bits.join(' · ');
}

function transferHow(r: TransferRow, date: string): string {
  const leave = parseLocal(r.LeaveTime);
  const reach = parseLocal(r.ReachTime);
  const from = `From ${placeName(r.SubVenueFrom)}`;
  if (leave !== null) return `${from} · leaves ${nkerpWhen(leave, date)}`;
  if (reach !== null) return `${from} · NKERP time ${nkerpWhen(reach, date)}`;
  return `${from} · time not set`;
}

export function computeArrivals(input: ArrivalsInput): ArrivalsResult {
  const { date, city, dashboard, arrivals, transfers } = input;
  const rules = input.rules ?? DEFAULT_RULES[city];

  const shown: TourArrival[] = [];
  const safwan: SafwanTour[] = [];
  /** Every transport row the dashboard tours were matched to, on any of the candidate days. */
  const used = new Set<ArrivalRow | TransferRow>();

  for (const dashDate of candidateDates(date)) {
    for (const tour of newFaizTours(dashboard, dashDate)) {
      const match = matchTransport(tour.TourId, dashDate, city, arrivals, transfers);
      if (match.kind !== 'none') used.add(match.row);
      const a = tourArrival(tour, dashDate, city, match, rules);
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
      ({ start, end } = first.exact
        ? { start: roundTo15(latest), end: roundTo15(latest) }
        : faizWindow(first.mode, latest, rules));
    }

    let how: string;
    if (first.wayKey === 'none') how = 'Not in NKERP transport';
    else if (first.mode === 'transfer') {
      const from = `From ${first.fromLabel ?? 'the other city'}`;
      how = latest === null
        ? `${from} · time not set`
        : `${from} · ${first.exact ? 'NKERP time' : 'leaves'} ${nkerpWhen(latest, date)}`;
    } else {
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

  // Cross-check against NKERP's own transport lists: anyone they bring to this
  // city on `date` with Faiz people must be accounted for above (on this day
  // or the one beside it, or as a Safwan arrival). Whoever is not is reported,
  // never dropped.
  const unlisted: UnlistedTour[] = [];
  const direct: ArrivalsResult['direct'] = [];
  for (const r of arrivals[date] ?? []) {
    if (!isIn(city, r.SubVenue)) continue;
    const tour = {
      tourNo: tourNumber(r.TourReferenceNo), group: shortName(r.OfficeName), faiz: r.PaxRequiredAcc,
      how: arrivalHow(r, date),
    };
    direct.push({ ...tour, people: r.NoOfPax });
    if (r.PaxRequiredAcc > 0 && !used.has(r)) unlisted.push(tour);
  }
  for (const r of transfers[date] ?? []) {
    if (!isIn(city, r.SubVenueTo) || isIn(city, r.SubVenueFrom) || !(r.PaxRequiredAcc > 0) || used.has(r)) continue;
    unlisted.push({
      tourNo: tourNumber(r.TourReferenceNo), group: shortName(r.OfficeName), faiz: r.PaxRequiredAcc,
      how: transferHow(r, date),
    });
  }

  const total = groups.reduce((s, g) => s + g.people, 0);
  return {
    date,
    city,
    groups: groups.map(({ sortStart: _s, ...g }) => g),
    total,
    direct,
    safwan: { people: safwan.reduce((s, t) => s + t.faiz, 0), tours: safwan },
    unlisted: { people: unlisted.reduce((s, t) => s + t.faiz, 0), tours: unlisted },
  };
}
