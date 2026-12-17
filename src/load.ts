// Fetch everything one date needs from NKERP (through the cache) and compute
// both Faiz houses. Every reply is checked for completeness: a reply that is
// missing a city, a day or a list becomes an error, never an empty list.

import {
  type ArrivalRow, type ArrivalsResult, type CapacityTour, type City, type Dashboard, type Rules, type TransferRow,
  CITIES, CITY, candidateDates, computeArrivals,
} from './arrivals';
import { type NkerpClient, NkerpError } from './nkerp';
import { addDays, iraqMidnightUtc, parseLocal } from './time';

const VENUE_IRAQ = 2;

interface DashboardReply {
  AccommodationStatusSubVenueDetails?: {
    SubVenueId: number;
    AccommodationStatusDetails?: { Date: string; CapacityTours?: CapacityTour[] | null }[] | null;
  }[] | null;
}

/** NKERP's transfer row as one city's list returns it. */
export interface RawTransferRow extends Omit<TransferRow, 'LeaveTime' | 'ReachTime'> {
  ArrivalDepartureTime?: string | null;
}

function listBody(date: string, subVenueId: number | null, sortBy: string, withTransportCode: boolean) {
  return {
    Date: `${date}T00:00:00.000Z`,
    VenueId: VENUE_IRAQ,
    SubVenueId: subVenueId,
    TimeZone: null,
    Timezone: 3,
    // NKERP ignores paging on these lists and always returns every row.
    itemsPerPage: 500,
    maxSize: 10,
    totalItems: 0,
    currentPage: 1,
    reverse: false,
    IsForRoomAccomDashboard: false,
    EntryPort: null,
    ExitPort: null,
    sortBy,
    ...(withTransportCode ? { TransportCode: null } : {}),
  };
}

// The dashboard call costs NKERP several seconds, so it is cached per day and
// fetched a few days wider than needed: stepping to the previous or next day
// then reuses it.
const DASH_PAD_DAYS = 2;

type DashDay = Record<City, CapacityTour[]>;

function dashKey(day: string) {
  return `dash:${day}`;
}

async function fetchDashboardRange(client: NkerpClient, from: string, to: string): Promise<Record<string, DashDay>> {
  const r = await client.read<DashboardReply>('POST', 'api/tours/getAccommodationStatusDashBoard', {
    VenueId: VENUE_IRAQ,
    FromDate: iraqMidnightUtc(from),
    ToDate: iraqMidnightUtc(to),
    TimeZone: 3,
  });
  const subs = Array.isArray(r.AccommodationStatusSubVenueDetails) ? r.AccommodationStatusSubVenueDetails : [];
  const out: Record<string, DashDay> = {};
  for (const city of CITIES) {
    const sub = subs.find((s) => s.SubVenueId === CITY[city].subVenueId);
    if (!sub || !Array.isArray(sub.AccommodationStatusDetails)) {
      throw new NkerpError(`NKERP's accommodation dashboard came back without ${CITY[city].label}. Try Refresh in a minute.`);
    }
    const byDate = new Map<string, CapacityTour[]>();
    for (const day of sub.AccommodationStatusDetails) byDate.set(String(day.Date).slice(0, 10), day.CapacityTours ?? []);
    // NKERP returns every day of the range, with no tours on an empty day. A
    // day that is not there at all means the reply is incomplete.
    for (let d = from; d <= to; d = addDays(d, 1)) {
      const tours = byDate.get(d);
      if (!tours) {
        throw new NkerpError(`NKERP's accommodation dashboard came back without ${d} for ${CITY[city].label}. Try Refresh in a minute.`);
      }
      (out[d] ??= { karbala: [], najaf: [] })[city] = tours;
    }
  }
  return out;
}

export async function loadDashboard(client: NkerpClient, from: string, to: string) {
  const days: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) days.push(d);

  const missing = days.filter((d) => !client.isFresh(dashKey(d)));
  if (missing.length) {
    const wideFrom = addDays(missing[0], -DASH_PAD_DAYS);
    const wideTo = addDays(missing[missing.length - 1], DASH_PAD_DAYS);
    const range = fetchDashboardRange(client, wideFrom, wideTo);
    for (let d = wideFrom; d <= wideTo; d = addDays(d, 1)) {
      const day = d;
      client.prime(dashKey(day), range.then((dash) => dash[day]));
    }
  }

  const parts = await Promise.all(days.map(async (d) => {
    const e = client.entry<DashDay>(dashKey(d));
    if (!e) throw new NkerpError('Could not read the accommodation dashboard.');
    return { data: await e.promise, at: e.at };
  }));
  const data: Record<City, Dashboard> = { karbala: {}, najaf: {} };
  days.forEach((d, i) => {
    for (const city of CITIES) data[city][d] = parts[i].data[city];
  });
  return { data, at: Math.min(...parts.map((p) => p.at)) };
}

/** Every arrival into Iraq dated `date`, whichever city the tour goes to first. */
export function loadArrivals(client: NkerpClient, date: string) {
  return client.cached(`arr:${date}`, async () => {
    const r = await client.read<{ arrivalRequest?: ArrivalRow[] | null }>(
      'POST', 'api/vehicle/getArrivals', listBody(date, null, 'ArrivalTime', true),
    );
    if (!Array.isArray(r.arrivalRequest)) {
      throw new NkerpError(`NKERP's arrivals list for ${date} came back incomplete. Try Refresh in a minute.`);
    }
    return r.arrivalRequest;
  });
}

function transferKey(r: { TourId: number; SubVenueFrom: string; SubVenueTo: string }) {
  return `${r.TourId}|${r.SubVenueFrom}|${r.SubVenueTo}`;
}

/** NKERP writes an unset time as year 1; keep only real times. */
function realTime(s: string | null | undefined): string | null {
  return parseLocal(s) === null ? null : (s as string);
}

/**
 * NKERP's time on a transfer row depends on whose list is read: the city they
 * leave gives the leaving time, the city they go to gives its own time for
 * them. Joining both lists gives each move both times.
 */
export function joinTransfers(lists: { city: City; rows: RawTransferRow[] }[]): TransferRow[] {
  const joined = new Map<string, TransferRow>();
  for (const { city, rows } of lists) {
    const here = CITY[city].nkerp;
    for (const raw of rows) {
      const { ArrivalDepartureTime, ...rest } = raw;
      const key = transferKey(raw);
      const row = joined.get(key) ?? { ...rest, LeaveTime: null, ReachTime: null };
      const time = realTime(ArrivalDepartureTime);
      if ((raw.SubVenueFrom ?? '').toUpperCase() === here) row.LeaveTime = time;
      else if ((raw.SubVenueTo ?? '').toUpperCase() === here) row.ReachTime = time;
      joined.set(key, row);
    }
  }
  return [...joined.values()];
}

/** Transfers between Najaf and Karbala dated `date`, read from both cities' lists. */
export function loadTransfers(client: NkerpClient, date: string) {
  return client.cached(`tr:${date}`, async () => {
    const lists = await Promise.all(CITIES.map(async (city) => {
      const r = await client.read<{ subVenueTransferRequest?: RawTransferRow[] | null }>(
        'POST', 'api/vehicle/getSubVenueTransfers', listBody(date, CITY[city].subVenueId, 'DepartureTime', false),
      );
      if (!Array.isArray(r.subVenueTransferRequest)) {
        throw new NkerpError(`NKERP's transfer list for ${date} came back incomplete. Try Refresh in a minute.`);
      }
      return { city, rows: r.subVenueTransferRequest };
    }));
    return joinTransfers(lists);
  });
}

export interface ArrivalsResponse {
  date: string;
  cities: Record<City, ArrivalsResult>;
  fetchedAt: string;
}

export async function arrivalsFor(
  client: NkerpClient,
  date: string,
  rules: Record<City, Rules>,
): Promise<ArrivalsResponse> {
  // Tours new in the dashboard on D−1, D and D+1 can reach Faiz on D.
  // Diffing D−1 needs D−2; matching an arrival row looks one day back.
  const dashDays = candidateDates(date);
  const from = addDays(dashDays[0], -1);
  const to = dashDays[dashDays.length - 1];
  const arrivalDays = [from, ...dashDays];

  const [dash, arrs, trs] = await Promise.all([
    loadDashboard(client, from, to),
    Promise.all(arrivalDays.map((d) => loadArrivals(client, d))),
    Promise.all(dashDays.map((d) => loadTransfers(client, d))),
  ]);

  const arrivals: Record<string, ArrivalRow[]> = {};
  arrivalDays.forEach((d, i) => (arrivals[d] = arrs[i].data));
  const transfers: Record<string, TransferRow[]> = {};
  dashDays.forEach((d, i) => (transfers[d] = trs[i].data));

  const fetchedAt = Math.min(dash.at, ...arrs.map((a) => a.at), ...trs.map((t) => t.at));
  const cities = {} as Record<City, ArrivalsResult>;
  for (const city of CITIES) {
    cities[city] = computeArrivals({ date, city, dashboard: dash.data[city], arrivals, transfers, rules: rules[city] });
  }
  return { date, cities, fetchedAt: new Date(fetchedAt).toISOString() };
}
