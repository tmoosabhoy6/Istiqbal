import { describe, expect, it } from 'vitest';
import { NkerpClient, NkerpError, NkerpLoginRejected, NkerpSession, isAllowed } from '../src/nkerp';

type Call = { method: string; url: string; headers: Record<string, string>; body: unknown };

function json(body: unknown, status = 200, cookies: string[] = []) {
  const h = new Headers({ 'content-type': 'application/json' });
  for (const c of cookies) h.append('set-cookie', c);
  return new Response(JSON.stringify(body), { status, headers: h });
}

const OK_LOGIN = { ReturnStatus: true, IsAuthenicated: true, Role: '13,16,73,74', UserId: 9001, ReturnMessage: ['Login successful.'] };

function fakeNkerp(handlers: { login?: () => Response; read?: (n: number) => Response }) {
  const calls: Call[] = [];
  let reads = 0;
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({
      method: init?.method ?? 'GET',
      url,
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    if (url.endsWith('api/accounts/Login')) return handlers.login?.() ?? json(OK_LOGIN, 200, ['ASP.NET_SessionId=abc; path=/; HttpOnly']);
    if (url.includes('GetSectionIdByGroupId')) return json({ Users: [] }, 200, ['Section=1; path=/']);
    reads += 1;
    return handlers.read?.(reads) ?? json({ ReturnStatus: true, arrivalRequest: [] });
  }) as typeof fetch;
  return { calls, fetchImpl };
}

const creds = () => ({ loginId: 'id', password: 'pw' });

describe('allowlist', () => {
  it('allows only the read endpoints, login and the role call', () => {
    expect(isAllowed('POST', 'api/vehicle/getArrivals')).toBe(true);
    expect(isAllowed('POST', 'api/vehicle/getDepartures')).toBe(true);
    expect(isAllowed('POST', 'api/vehicle/getSubVenueTransfers')).toBe(true);
    expect(isAllowed('POST', 'api/tours/getAccommodationStatusDashBoard')).toBe(true);
    expect(isAllowed('POST', 'api/accounts/Login')).toBe(true);
    expect(isAllowed('GET', 'api/user/GetSectionIdByGroupId/74')).toBe(true);

    expect(isAllowed('GET', 'api/vehicle/getArrivals')).toBe(false);
    expect(isAllowed('GET', 'api/user/GetSectionIdByGroupId/1')).toBe(false);
    expect(isAllowed('POST', 'api/tours/approveAccommodation')).toBe(false);
    expect(isAllowed('POST', 'api/vehicle/getArrivals/../saveVehicle')).toBe(false);
    expect(isAllowed('POST', 'api/vehicle/getArrivalsX')).toBe(false);
  });

  it('refuses anything else before touching the network', async () => {
    const { calls, fetchImpl } = fakeNkerp({});
    const c = new NkerpClient(creds, fetchImpl);
    await expect(c.read('POST', 'api/tours/saveTour', {})).rejects.toThrow(/allowlist/);
    expect(calls.filter((x) => x.url.includes('saveTour'))).toHaveLength(0);
  });
});

describe('session', () => {
  it('logs in, picks the role, and sends every cookie plus GroupId and UserId', async () => {
    const { calls, fetchImpl } = fakeNkerp({});
    const c = new NkerpClient(creds, fetchImpl);
    await c.read('POST', 'api/vehicle/getArrivals', { Date: 'x' });

    expect(calls.map((x) => x.url.replace('https://to.najafkarbala.com/NKERPApi/', ''))).toEqual([
      'api/accounts/Login',
      'api/user/GetSectionIdByGroupId/74',
      'api/vehicle/getArrivals',
    ]);
    expect(calls[0].body).toEqual(expect.objectContaining({ LoginId: 'id', Password: 'pw' }));
    const read = calls[2];
    expect(read.headers.origin).toBe('https://to.najafkarbala.com');
    expect(read.headers.referer).toBe('https://to.najafkarbala.com/');
    expect(read.headers.accept).toBe('application/json');
    expect(read.headers.cookie).toBe('ASP.NET_SessionId=abc; Section=1; GroupId=74; UserId=9001');
  });

  it('logs in again once on 401 and retries the read', async () => {
    const { calls, fetchImpl } = fakeNkerp({
      read: (n) => (n === 1 ? json({ Message: 'Authorization has been denied' }, 401) : json({ ReturnStatus: true })),
    });
    const c = new NkerpClient(creds, fetchImpl);
    await c.read('POST', 'api/vehicle/getArrivals', {});
    expect(calls.filter((x) => x.url.endsWith('Login'))).toHaveLength(2);
    expect(calls.filter((x) => x.url.endsWith('getArrivals'))).toHaveLength(2);
  });

  it('gives up after one retry if NKERP keeps answering 401', async () => {
    const { calls, fetchImpl } = fakeNkerp({ read: () => json({}, 401) });
    const c = new NkerpClient(creds, fetchImpl);
    await expect(c.read('POST', 'api/vehicle/getArrivals', {})).rejects.toBeInstanceOf(NkerpError);
    expect(calls.filter((x) => x.url.endsWith('Login'))).toHaveLength(2);
  });

  // What NKERP answers once an idle session has lapsed (seen live, 17 Dec 2026).
  const DENIED = { IsError: true, ReturnMessage: ['Access Denied! You do not have a sufficient permision. Please contact to administrator.'] };

  it('logs in again once when NKERP answers Access Denied, whatever the HTTP status', async () => {
    for (const status of [200, 403]) {
      const { calls, fetchImpl } = fakeNkerp({ read: (n) => (n === 1 ? json(DENIED, status) : json({ ReturnStatus: true })) });
      const c = new NkerpClient(creds, fetchImpl);
      await c.read('POST', 'api/vehicle/getArrivals', {});
      expect(calls.filter((x) => x.url.endsWith('Login'))).toHaveLength(2);
      expect(calls.filter((x) => x.url.endsWith('getArrivals'))).toHaveLength(2);
    }
  });

  it('shows Access Denied if a fresh login does not help', async () => {
    const { calls, fetchImpl } = fakeNkerp({ read: () => json(DENIED) });
    const c = new NkerpClient(creds, fetchImpl);
    await expect(c.read('POST', 'api/vehicle/getArrivals', {})).rejects.toThrow('Access Denied');
    expect(calls.filter((x) => x.url.endsWith('Login'))).toHaveLength(2);
  });

  it('logs in again only once when a lapsed session fails many reads at the same time', async () => {
    let session = 0;
    const { calls, fetchImpl } = fakeNkerp({ login: () => json(OK_LOGIN, 200, [`ASP.NET_SessionId=s${++session}; path=/`]) });
    const lapsing = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const cookie = new Headers(init?.headers).get('cookie') ?? '';
      const isRead = String(input).endsWith('getArrivals');
      // Only the first session has lapsed.
      if (isRead && cookie.includes('ASP.NET_SessionId=s1')) {
        calls.push({ method: 'POST', url: String(input), headers: {}, body: undefined });
        return json(DENIED);
      }
      return fetchImpl(input, init);
    }) as typeof fetch;
    const store = new NkerpSession();
    await new NkerpClient(creds, fetchImpl, undefined, store).read('POST', 'api/vehicle/getArrivals', {});
    const c = new NkerpClient(creds, lapsing, undefined, store);
    await Promise.all([1, 2, 3, 4, 5].map(() => c.read('POST', 'api/vehicle/getArrivals', {})));
    expect(calls.filter((x) => x.url.endsWith('Login'))).toHaveLength(2);
  });

  it('keeps the old cookies out of the new login', async () => {
    let session = 0;
    const { calls, fetchImpl } = fakeNkerp({
      login: () => json(OK_LOGIN, 200, [`ASP.NET_SessionId=s${++session}; path=/`]),
      read: (n) => (n === 1 ? json(DENIED) : json({ ReturnStatus: true })),
    });
    await new NkerpClient(creds, fetchImpl).read('POST', 'api/vehicle/getArrivals', {});
    const logins = calls.filter((x) => x.url.endsWith('Login'));
    expect(logins.map((x) => x.headers.cookie)).toEqual([undefined, undefined]);
    expect(calls[calls.length - 1].headers.cookie).toBe('ASP.NET_SessionId=s2; Section=1; GroupId=74; UserId=9001');
  });

  it('shares the login between requests, but never a read that is still running', async () => {
    const { calls, fetchImpl } = fakeNkerp({});
    const store = new NkerpSession();
    // The first request's read never finishes, as when Cloudflare ends the request that started it.
    const hanging = ((input: RequestInfo | URL, init?: RequestInit) =>
      String(input).endsWith('getArrivals') ? new Promise<Response>(() => {}) : fetchImpl(input, init)) as typeof fetch;
    const first = new NkerpClient(creds, hanging, undefined, store);
    void first.cached('arr:2026-12-17', () => first.read('POST', 'api/vehicle/getArrivals', {}));
    await new Promise((r) => setTimeout(r, 10));

    const second = new NkerpClient(creds, fetchImpl, undefined, store);
    const r = await second.cached('arr:2026-12-17', () => second.read('POST', 'api/vehicle/getArrivals', {}));
    expect(r.data).toEqual({ ReturnStatus: true, arrivalRequest: [] });
    expect(calls.filter((x) => x.url.endsWith('Login'))).toHaveLength(1);
  });

  it('stops on a wrong password and never tries the login again', async () => {
    const { calls, fetchImpl } = fakeNkerp({
      login: () => json({ ReturnStatus: false, IsAuthenicated: false, ReturnMessage: ['Invalid Login Id or Password.'] }),
    });
    const c = new NkerpClient(creds, fetchImpl);
    await expect(c.read('POST', 'api/vehicle/getArrivals', {})).rejects.toThrow(/Invalid Login Id or Password/);
    await expect(c.read('POST', 'api/vehicle/getArrivals', {})).rejects.toBeInstanceOf(NkerpLoginRejected);
    await expect(c.read('POST', 'api/vehicle/getArrivals', {})).rejects.toBeInstanceOf(NkerpLoginRejected);
    expect(calls.filter((x) => x.url.endsWith('Login'))).toHaveLength(1);
    expect(calls.filter((x) => x.url.endsWith('getArrivals'))).toHaveLength(0);
  });

  it('logs in only once for parallel reads', async () => {
    const { calls, fetchImpl } = fakeNkerp({});
    const c = new NkerpClient(creds, fetchImpl);
    await Promise.all([1, 2, 3].map(() => c.read('POST', 'api/vehicle/getArrivals', {})));
    expect(calls.filter((x) => x.url.endsWith('Login'))).toHaveLength(1);
  });

  it('shows ReturnMessage for IsError and ReturnStatus false', async () => {
    const { fetchImpl } = fakeNkerp({ read: () => json({ IsError: true, ReturnMessage: ['Something broke'] }) });
    await expect(new NkerpClient(creds, fetchImpl).read('POST', 'api/vehicle/getArrivals', {})).rejects.toThrow('Something broke');
    const f2 = fakeNkerp({ read: () => json({ ReturnStatus: false, ReturnMessage: ['No access'] }) });
    await expect(new NkerpClient(creds, f2.fetchImpl).read('POST', 'api/vehicle/getArrivals', {})).rejects.toThrow('No access');
  });
});

describe('cache', () => {
  it('shares a read for 60 seconds, then fetches again', async () => {
    let now = 1_000_000;
    let loads = 0;
    const c = new NkerpClient(creds, fakeNkerp({}).fetchImpl, () => now);
    const load = async () => ++loads;
    expect((await c.cached('k', load)).data).toBe(1);
    now += 30_000;
    expect((await c.cached('k', load)).data).toBe(1);
    now += 31_000;
    expect((await c.cached('k', load)).data).toBe(2);
  });

  it('runs a read once when it is asked for twice at the same time', async () => {
    let loads = 0;
    const c = new NkerpClient(creds, fakeNkerp({}).fetchImpl);
    const load = async () => ++loads;
    const [a, b] = await Promise.all([c.cached('k', load), c.cached('k', load)]);
    expect([a.data, b.data, loads]).toEqual([1, 1, 1]);
  });

  it('does not keep a failed read', async () => {
    let n = 0;
    const c = new NkerpClient(creds, fakeNkerp({}).fetchImpl);
    await expect(c.cached('k', async () => { n++; throw new Error('x'); })).rejects.toThrow('x');
    expect((await c.cached('k', async () => ++n)).data).toBe(2);
  });
});
