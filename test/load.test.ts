import { describe, expect, it } from 'vitest';
import { DEFAULT_RULES } from '../src/arrivals';
import { arrivalsFor } from '../src/load';
import { NkerpClient } from '../src/nkerp';
import fixture from './fixtures/nkerp-dec-2026.json';

const DAY = 86_400_000;

/** A fake NKERP that answers from the fixture and counts calls. */
function fakeNkerp(opts: { failDashboard?: boolean } = {}) {
  const counts: Record<string, number> = {};
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace('https://to.najafkarbala.com/NKERPApi/', '');
    counts[path] = (counts[path] ?? 0) + 1;
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    const reply = (j: unknown, status = 200) => new Response(JSON.stringify(j), { status });

    if (path === 'api/accounts/Login') return reply({ ReturnStatus: true, IsAuthenicated: true, Role: '74', UserId: 1 });
    if (path.startsWith('api/user/GetSectionIdByGroupId')) return reply({});
    if (path === 'api/tours/getAccommodationStatusDashBoard') {
      if (opts.failDashboard) return reply({ IsError: true, ReturnMessage: ['Dashboard is down'] }, 500);
      // FromDate/ToDate are Iraq midnights in UTC: +3h gives the local date.
      const from = Date.parse(body.FromDate) + 3 * 3600_000;
      const to = Date.parse(body.ToDate) + 3 * 3600_000;
      const details = [];
      for (let t = from; t <= to; t += DAY) {
        const d = new Date(t).toISOString().slice(0, 10);
        const tours = (fixture.dashboard as Record<string, unknown[]>)[d];
        if (tours) details.push({ Date: `${d}T00:00:00Z`, CapacityTours: tours });
      }
      return reply({ ReturnStatus: true, AccommodationStatusSubVenueDetails: [{ SubVenueId: 4, AccommodationStatusDetails: details }] });
    }
    const date = String(body.Date).slice(0, 10);
    if (path === 'api/vehicle/getArrivals') {
      return reply({ ReturnStatus: true, arrivalRequest: (fixture.arrivals as Record<string, unknown[]>)[date] ?? [] });
    }
    if (path === 'api/vehicle/getSubVenueTransfers') {
      return reply({ ReturnStatus: true, subVenueTransferRequest: (fixture.transfers as Record<string, unknown[]>)[date] ?? [] });
    }
    return reply({}, 404);
  }) as typeof fetch;
  return { counts, fetchImpl };
}

const creds = () => ({ loginId: 'id', password: 'pw' });

describe('arrivalsFor', () => {
  it('builds 17 Dec from NKERP reads', async () => {
    const { fetchImpl } = fakeNkerp();
    const r = await arrivalsFor(new NkerpClient(creds, fetchImpl), '2026-12-17', DEFAULT_RULES);
    expect(r.total).toBe(48);
    expect(r.groups.map((g) => g.group)).toEqual(['FH KARACHI', 'FH KUWAIT', 'Saif', 'FH MUMBAI', 'Rainbow', 'FH MUMBAI']);
    expect(r.safwan.people).toBe(4);
    expect(typeof r.fetchedAt).toBe('string');
  });

  it('reuses the cached dashboard for the next day', async () => {
    const { counts, fetchImpl } = fakeNkerp();
    const client = new NkerpClient(creds, fetchImpl);
    await arrivalsFor(client, '2026-12-16', DEFAULT_RULES);
    await arrivalsFor(client, '2026-12-17', DEFAULT_RULES);
    expect(counts['api/tours/getAccommodationStatusDashBoard']).toBe(1);
    expect(counts['api/accounts/Login']).toBe(1);
  });

  it('turns a failed dashboard read into an error, never an empty list', async () => {
    const { fetchImpl } = fakeNkerp({ failDashboard: true });
    await expect(arrivalsFor(new NkerpClient(creds, fetchImpl), '2026-12-17', DEFAULT_RULES)).rejects.toThrow('Dashboard is down');
  });
});
