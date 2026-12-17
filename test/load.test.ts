import { describe, expect, it } from 'vitest';
import { DEFAULT_RULES } from '../src/arrivals';
import { arrivalsFor, arrivalsForRange } from '../src/load';
import { NkerpClient, NkerpSession } from '../src/nkerp';
import fixture from './fixtures/nkerp-dec-2026.json';

const DAY = 86_400_000;
const SUB = { 3: 'najaf', 4: 'karbala' } as const;

type Break =
  | 'dashboard-down' // NKERP answers with an error
  | 'dashboard-no-najaf' // the reply has Karbala only
  | 'dashboard-missing-day' // the reply skips 17 Dec
  | 'arrivals-null' // the arrivals list is missing from the reply
  | 'transfers-null'; // the transfer list is missing from the reply

/** A fake NKERP that answers from the fixture the way the real one does, and counts calls. */
function fakeNkerp(broken?: Break) {
  const counts: Record<string, number> = {};
  const busy = { now: 0, most: 0 };
  const answer = async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace('https://to.najafkarbala.com/NKERPApi/', '');
    counts[path] = (counts[path] ?? 0) + 1;
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    const reply = (j: unknown, status = 200) => new Response(JSON.stringify(j), { status });

    if (path === 'api/accounts/Login') return reply({ ReturnStatus: true, IsAuthenicated: true, Role: '74', UserId: 1 });
    if (path.startsWith('api/user/GetSectionIdByGroupId')) return reply({});
    if (path === 'api/tours/getAccommodationStatusDashBoard') {
      if (broken === 'dashboard-down') return reply({ IsError: true, ReturnMessage: ['Dashboard is down'] }, 500);
      // FromDate/ToDate are Iraq midnights in UTC: +3h gives the local date.
      const from = Date.parse(body.FromDate) + 3 * 3600_000;
      const to = Date.parse(body.ToDate) + 3 * 3600_000;
      // Like NKERP: both cities, every day of the range, null on a day with no tours.
      const subs = ([3, 4] as const).map((id) => {
        const details = [];
        for (let t = from; t <= to; t += DAY) {
          const d = new Date(t).toISOString().slice(0, 10);
          if (broken === 'dashboard-missing-day' && d === '2026-12-17') continue;
          const tours = (fixture.dashboard[SUB[id]] as Record<string, unknown[]>)[d] ?? null;
          details.push({ Date: `${d}T00:00:00Z`, CapacityTours: tours });
        }
        return { SubVenueId: id, AccommodationStatusDetails: details };
      });
      return reply({
        ReturnStatus: true,
        AccommodationStatusSubVenueDetails: broken === 'dashboard-no-najaf' ? subs.filter((s) => s.SubVenueId === 4) : subs,
      });
    }
    const date = String(body.Date).slice(0, 10);
    if (path === 'api/vehicle/getArrivals') {
      if (broken === 'arrivals-null') return reply({ ReturnStatus: true, arrivalRequest: null });
      const rows = (fixture.arrivals as Record<string, { SubVenue: string }[]>)[date] ?? [];
      const only = body.SubVenueId === null ? null : SUB[body.SubVenueId as 3 | 4].toUpperCase();
      return reply({ ReturnStatus: true, arrivalRequest: only ? rows.filter((r) => r.SubVenue === only) : rows });
    }
    if (path === 'api/vehicle/getSubVenueTransfers') {
      if (broken === 'transfers-null') return reply({ ReturnStatus: true, subVenueTransferRequest: null });
      const city = SUB[body.SubVenueId as 3 | 4];
      return reply({ ReturnStatus: true, subVenueTransferRequest: (fixture.transfers[city] as Record<string, unknown[]>)[date] ?? [] });
    }
    return reply({}, 404);
  };
  // Each answer takes a moment, so reads sent together would overlap.
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    busy.most = Math.max(busy.most, ++busy.now);
    await new Promise((r) => setTimeout(r, 1));
    try {
      return await answer(input, init);
    } finally {
      busy.now -= 1;
    }
  }) as typeof fetch;
  return { counts, busy, fetchImpl };
}

const creds = () => ({ loginId: 'id', password: 'pw' });
const load = (date: string, broken?: Break) => arrivalsFor(new NkerpClient(creds, fakeNkerp(broken).fetchImpl), date, DEFAULT_RULES);

describe('arrivalsFor', () => {
  it('builds both Faiz houses for 17 Dec from NKERP reads', async () => {
    const r = await load('2026-12-17');
    expect(r.date).toBe('2026-12-17');
    expect(typeof r.fetchedAt).toBe('string');

    const k = r.cities.karbala;
    expect(k.total).toBe(54);
    expect(k.groups.map((g) => g.group)).toEqual(['FH KUWAIT', 'Saif', 'FH MUMBAI', 'Rainbow', 'FH KARACHI', 'FH MUMBAI', 'Kun Hr']);
    expect(k.safwan.people).toBe(4);
    expect(k.unlisted.people).toBe(0);

    const n = r.cities.najaf;
    expect(n.total).toBe(66);
    expect(n.groups.map((g) => [g.people, g.group, g.how, g.arrive])).toContainEqual(
      [26, 'FH UAE', 'Najaf airport · FZ 221 · 3:05 PM', '~4:00–4:15 PM'],
    );
    expect(n.unlisted.people).toBe(0);
  });

  it('reads the leaving time from the other city’s transfer list', async () => {
    const r = await load('2026-12-17');
    const kuwait = r.cities.karbala.groups[0];
    expect([kuwait.how, kuwait.arrive]).toEqual(['From Najaf · leaves 8:00 AM', '~9:30–10:00 AM']);
    expect(kuwait.tours[0].reachTimeText).toBe('11:00 AM');
  });

  it('reads each NKERP list once for both houses', async () => {
    const { counts, fetchImpl } = fakeNkerp();
    await arrivalsFor(new NkerpClient(creds, fetchImpl), '2026-12-17', DEFAULT_RULES);
    expect(counts['api/tours/getAccommodationStatusDashBoard']).toBe(1);
    expect(counts['api/vehicle/getArrivals']).toBe(4); // D−2 … D+1
    expect(counts['api/vehicle/getSubVenueTransfers']).toBe(6); // D−1 … D+1, each city's list
  });

  it('reads only the new day of the dashboard for the next date', async () => {
    const { counts, fetchImpl } = fakeNkerp();
    const client = new NkerpClient(creds, fetchImpl);
    await arrivalsFor(client, '2026-12-16', DEFAULT_RULES);
    await arrivalsFor(client, '2026-12-17', DEFAULT_RULES);
    expect(counts['api/tours/getAccommodationStatusDashBoard']).toBe(2);
    expect(counts['api/vehicle/getArrivals']).toBe(5); // 14 … 17, then 18
    expect(counts['api/accounts/Login']).toBe(1);
  });
});

describe('arrivalsForRange', () => {
  it('gives four dates the same lists as four single reads', async () => {
    const range = await arrivalsForRange(new NkerpClient(creds, fakeNkerp().fetchImpl), '2026-12-15', 4, DEFAULT_RULES);
    expect(range.days.map((d) => d.date)).toEqual(['2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18']);
    for (const day of range.days) {
      const single = await load(day.date);
      expect(day.cities).toEqual(single.cities);
    }
    expect(range.days[2].cities.karbala.total).toBe(54);
    expect(range.days[2].cities.najaf.total).toBe(66);
  });

  it('reads the dashboard once for all four dates', async () => {
    const { counts, fetchImpl } = fakeNkerp();
    await arrivalsForRange(new NkerpClient(creds, fetchImpl), '2026-12-15', 4, DEFAULT_RULES);
    expect(counts['api/tours/getAccommodationStatusDashBoard']).toBe(1);
    expect(counts['api/vehicle/getArrivals']).toBe(7); // 13 … 19
    expect(counts['api/vehicle/getSubVenueTransfers']).toBe(12); // 14 … 19, each city's list
    expect(counts['api/accounts/Login']).toBe(1);
  });

  it('asks NKERP for one thing at a time, the dashboard last', async () => {
    const { counts, busy, fetchImpl } = fakeNkerp();
    let listsBeforeDashboard = -1;
    const watching = ((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('getAccommodationStatusDashBoard')) {
        listsBeforeDashboard = (counts['api/vehicle/getArrivals'] ?? 0) + (counts['api/vehicle/getSubVenueTransfers'] ?? 0);
      }
      return fetchImpl(input, init);
    }) as typeof fetch;
    await arrivalsForRange(new NkerpClient(creds, watching), '2026-12-15', 4, DEFAULT_RULES);
    expect(busy.most).toBe(1);
    expect(listsBeforeDashboard).toBe(19);
  });

  it('answers the next request from what the first one read, without sharing a client', async () => {
    const { counts, fetchImpl } = fakeNkerp();
    const session = new NkerpSession();
    const client = () => new NkerpClient(creds, fetchImpl, undefined, session);
    await arrivalsForRange(client(), '2026-12-15', 4, DEFAULT_RULES);
    const before = { ...counts };
    const r = await arrivalsForRange(client(), '2026-12-16', 2, DEFAULT_RULES);
    expect(counts).toEqual(before);
    expect(r.days[1].cities.najaf.total).toBe(66);
  });

  it('refuses a number of days it cannot read in one request', async () => {
    const client = new NkerpClient(creds, fakeNkerp().fetchImpl);
    await expect(arrivalsForRange(client, '2026-12-15', 0, DEFAULT_RULES)).rejects.toThrow('Bad number of days');
    await expect(arrivalsForRange(client, '2026-12-15', 5, DEFAULT_RULES)).rejects.toThrow('Bad number of days');
  });
});

describe('incomplete NKERP replies become errors, never an empty list', () => {
  it('a failed dashboard read', async () => {
    await expect(load('2026-12-17', 'dashboard-down')).rejects.toThrow('Dashboard is down');
  });

  it('a dashboard reply without one of the cities', async () => {
    await expect(load('2026-12-17', 'dashboard-no-najaf')).rejects.toThrow('came back without Najaf');
  });

  it('a dashboard reply that skips a day', async () => {
    await expect(load('2026-12-17', 'dashboard-missing-day')).rejects.toThrow('came back without 2026-12-17');
  });

  it('an arrivals reply without its list', async () => {
    await expect(load('2026-12-17', 'arrivals-null')).rejects.toThrow('arrivals list for');
  });

  it('a transfer reply without its list', async () => {
    await expect(load('2026-12-17', 'transfers-null')).rejects.toThrow('transfer list for');
  });

  it('retries after a failed read instead of keeping it', async () => {
    let broken: Break | undefined = 'arrivals-null';
    const good = fakeNkerp();
    const bad = fakeNkerp('arrivals-null');
    const client = new NkerpClient(creds, ((...a: Parameters<typeof fetch>) => (broken ? bad : good).fetchImpl(...a)) as typeof fetch);
    await expect(arrivalsFor(client, '2026-12-17', DEFAULT_RULES)).rejects.toThrow('arrivals list for');
    broken = undefined;
    const r = await arrivalsFor(client, '2026-12-17', DEFAULT_RULES);
    expect(r.cities.najaf.total).toBe(66);
  });
});
