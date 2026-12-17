// Fetch everything a run of dates needs from NKERP (through the cache) and
// compute both Faiz houses for each date. Every reply is checked for
// completeness: a reply that is missing a city, a day or a list becomes an
// error, never an empty list.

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

type DashDay = Record<City, CapacityTour[]>;

function dashKey(day: string) {
  return `dash:${day}`;
}

function daysBetween(from: string, to: string): string[] {
  const days: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) days.push(d);
  return days;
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
    for (const d of daysBetween(from, to)) {
      const tours = byDate.get(d);
      if (!tours) {
        throw new NkerpError(`NKERP's accommodation dashboard came back without ${d} for ${CITY[city].label}. Try Refresh in a minute.`);
      }
      (out[d] ??= { karbala: [], najaf: [] })[city] = tours;
    }
  }
  return out;
}

/**
 * The accommodation dashboard for `from`…`to`. The call costs NKERP several
 * seconds however many days it covers, so the days that are not already kept
 * are read in one call and then kept per day.
 */
export async function loadDashboard(client: NkerpClient, from: string, to: string) {
  const days = daysBetween(from, to);
  const kept = days.map((d) => client.fresh<DashDay>(dashKey(d)));
  const missing = days.filter((_, i) => !kept[i]);
  const read = missing.length ? await fetchDashboardRange(client, missing[0], missing[missing.length - 1]) : {};
  const parts = days.map((d, i) => kept[i] ?? client.keep(dashKey(d), read[d]));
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
    const lists: { city: City; rows: RawTransferRow[] }[] = [];
    for (const city of CITIES) {
      const r = await client.read<{ subVenueTransferRequest?: RawTransferRow[] | null }>(
        'POST', 'api/vehicle/getSubVenueTransfers', listBody(date, CITY[city].subVenueId, 'DepartureTime', false),
      );
      if (!Array.isArray(r.subVenueTransferRequest)) {
        throw new NkerpError(`NKERP's transfer list for ${date} came back incomplete. Try Refresh in a minute.`);
      }
      lists.push({ city, rows: r.subVenueTransferRequest });
    }
    return joinTransfers(lists);
  });
}

export interface DayArrivals {
  date: string;
  cities: Record<City, ArrivalsResult>;
}

export interface ArrivalsResponse extends DayArrivals {
  fetchedAt: string;
}

export interface RangeResponse {
  /** One entry per date, in order. */
  days: DayArrivals[];
  fetchedAt: string;
}

/**
 * The most days one request may ask for. Four days are 20 reads of NKERP, or
 * 44 calls when the session has lapsed and every read is sent twice, which
 * stays inside Cloudflare's 50 calls per request.
 */
export const MAX_DAYS = 4;

/** Both Faiz houses for `count` dates from `from`, on one read of NKERP. */
export async function arrivalsForRange(
  client: NkerpClient,
  from: string,
  count: number,
  rules: Record<City, Rules>,
): Promise<RangeResponse> {
  if (!Number.isInteger(count) || count < 1 || count > MAX_DAYS) throw new Error(`Bad number of days: ${count}`);
  const dates = daysBetween(from, addDays(from, count - 1));
  // Tours new in the dashboard on D−1, D and D+1 can reach Faiz on D.
  // Diffing D−1 needs D−2; matching an arrival row looks one day back.
  const first = candidateDates(dates[0]);
  const last = candidateDates(dates[dates.length - 1]);
  const dashDays = daysBetween(first[0], last[last.length - 1]);
  const dashFrom = addDays(dashDays[0], -1);
  const arrivalDays = [dashFrom, ...dashDays];

  // NKERP answers one request at a time for a login, and a request that has
  // to wait behind another costs it more than its own time (seen live: 20
  // reads sent together took 26 s to over 45 s). So the reads go one after
  // another: the quick lists first, then the dashboard.
  const arrs: Awaited<ReturnType<typeof loadArrivals>>[] = [];
  for (const d of arrivalDays) arrs.push(await loadArrivals(client, d));
  const trs: Awaited<ReturnType<typeof loadTransfers>>[] = [];
  for (const d of dashDays) trs.push(await loadTransfers(client, d));
  const dash = await loadDashboard(client, dashFrom, dashDays[dashDays.length - 1]);

  const arrivals: Record<string, ArrivalRow[]> = {};
  arrivalDays.forEach((d, i) => (arrivals[d] = arrs[i].data));
  const transfers: Record<string, TransferRow[]> = {};
  dashDays.forEach((d, i) => (transfers[d] = trs[i].data));

  const fetchedAt = Math.min(dash.at, ...arrs.map((a) => a.at), ...trs.map((t) => t.at));
  const days = dates.map((date) => {
    const cities = {} as Record<City, ArrivalsResult>;
    for (const city of CITIES) {
      cities[city] = computeArrivals({ date, city, dashboard: dash.data[city], arrivals, transfers, rules: rules[city] });
    }
    return { date, cities };
  });
  return { days, fetchedAt: new Date(fetchedAt).toISOString() };
}

export async function arrivalsFor(
  client: NkerpClient,
  date: string,
  rules: Record<City, Rules>,
): Promise<ArrivalsResponse> {
  const r = await arrivalsForRange(client, date, 1, rules);
  return { ...r.days[0], fetchedAt: r.fetchedAt };
}
