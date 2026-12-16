// Fetch everything one date needs from NKERP (through the cache) and compute.

import {
  type ArrivalRow, type ArrivalsResult, type CapacityTour, type Dashboard, type Rules, type TransferRow,
  candidateDates, computeArrivals,
} from './arrivals';
import { type NkerpClient, NkerpError } from './nkerp';
import { addDays, iraqMidnightUtc } from './time';

const VENUE_IRAQ = 2;
const SUBVENUE_KARBALA = 4;

interface DashboardReply {
  AccommodationStatusSubVenueDetails?: {
    SubVenueId: number;
    AccommodationStatusDetails?: { Date: string; CapacityTours?: CapacityTour[] }[];
  }[];
}

function listBody(date: string, sortBy: string, withTransportCode: boolean) {
  return {
    Date: `${date}T00:00:00.000Z`,
    VenueId: VENUE_IRAQ,
    SubVenueId: SUBVENUE_KARBALA,
    TimeZone: null,
    Timezone: 3,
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

// The dashboard call costs NKERP several seconds whatever its range, so it is
// cached per day and fetched a few days wider than needed: stepping to the
// previous or next day then reuses it.
const DASH_PAD_DAYS = 2;

function dashKey(day: string) {
  return `dash:${day}`;
}

async function fetchDashboardRange(client: NkerpClient, from: string, to: string): Promise<Dashboard> {
  const r = await client.read<DashboardReply>('POST', 'api/tours/getAccommodationStatusDashBoard', {
    VenueId: VENUE_IRAQ,
    FromDate: iraqMidnightUtc(from),
    ToDate: iraqMidnightUtc(to),
    TimeZone: 3,
  });
  const karbala = (r.AccommodationStatusSubVenueDetails ?? []).find((s) => s.SubVenueId === SUBVENUE_KARBALA);
  const dash: Dashboard = {};
  for (const day of karbala?.AccommodationStatusDetails ?? []) {
    dash[String(day.Date).slice(0, 10)] = day.CapacityTours ?? [];
  }
  // A day NKERP did not return is still a known day with nobody in it.
  for (let d = from; d <= to; d = addDays(d, 1)) dash[d] ??= [];
  return dash;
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
      client.prime(dashKey(day), range.then((dash) => dash[day] ?? []));
    }
  }

  const parts = await Promise.all(days.map(async (d) => {
    const e = client.entry<CapacityTour[]>(dashKey(d));
    if (!e) throw new NkerpError('Could not read the accommodation dashboard.');
    return { data: await e.promise, at: e.at };
  }));
  const dash: Dashboard = {};
  days.forEach((d, i) => (dash[d] = parts[i].data));
  return { data: dash, at: Math.min(...parts.map((p) => p.at)) };
}

export function loadArrivals(client: NkerpClient, date: string) {
  return client.cached(`arr:${date}`, async () => {
    const r = await client.read<{ arrivalRequest?: ArrivalRow[] }>(
      'POST', 'api/vehicle/getArrivals', listBody(date, 'ArrivalTime', true),
    );
    return r.arrivalRequest ?? [];
  });
}

export function loadTransfers(client: NkerpClient, date: string) {
  return client.cached(`tr:${date}`, async () => {
    const r = await client.read<{ subVenueTransferRequest?: TransferRow[] }>(
      'POST', 'api/vehicle/getSubVenueTransfers', listBody(date, 'DepartureTime', false),
    );
    return r.subVenueTransferRequest ?? [];
  });
}

export interface ArrivalsResponse extends ArrivalsResult {
  fetchedAt: string;
}

export async function arrivalsFor(client: NkerpClient, date: string, rules: Rules): Promise<ArrivalsResponse> {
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
  const result = computeArrivals({ date, dashboard: dash.data, arrivals, transfers, rules });
  return { ...result, fetchedAt: new Date(fetchedAt).toISOString() };
}
