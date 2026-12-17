// Read-only NKERP client.
//
// - Only the endpoints in ALLOWED can ever be called. Some NKERP endpoints
//   change data (even some GETs), so everything else is refused before any
//   network request is made.
// - Session cookies and finished reads live in memory for the life of the
//   Worker isolate (NkerpSession). A read that is still running is never
//   shared between requests: Cloudflare cancels it when the request that
//   started it ends, and any other request waiting on it would fail.
// - When NKERP no longer accepts the session (HTTP 401/403 or "Access
//   Denied") it logs in again once and retries the read once.
// - A wrong-password answer stops everything (no retry), so the NKERP account
//   cannot be locked out by repeated refreshes.
// - Credentials come from Worker secrets only and are never logged or returned.

export const NKERP_BASE = 'https://to.najafkarbala.com/NKERPApi/';
const ORIGIN = 'https://to.najafkarbala.com';
const ROLE_PREFERENCE = ['74', '73', '67', '12'];
const TIMEOUT_MS = 45_000;
const CACHE_TTL_MS = 60_000;

type Method = 'GET' | 'POST';

const ALLOWED: { method: Method; path: RegExp }[] = [
  { method: 'POST', path: /^api\/accounts\/Login$/ },
  { method: 'GET', path: /^api\/user\/GetSectionIdByGroupId\/(74|73|67|12)$/ },
  { method: 'POST', path: /^api\/tours\/getAccommodationStatusDashBoard$/ },
  { method: 'POST', path: /^api\/vehicle\/getArrivals$/ },
  { method: 'POST', path: /^api\/vehicle\/getDepartures$/ },
  { method: 'POST', path: /^api\/vehicle\/getSubVenueTransfers$/ },
];

export function isAllowed(method: string, path: string): boolean {
  return ALLOWED.some((a) => a.method === method && a.path.test(path));
}

export class NkerpError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = 'NkerpError';
  }
}

/** NKERP refused the login itself (wrong ID or password). Never retried. */
export class NkerpLoginRejected extends NkerpError {
  constructor(message: string) {
    super(message);
    this.name = 'NkerpLoginRejected';
  }
}

export interface Credentials {
  loginId: string;
  password: string;
}

type Fetch = typeof fetch;

function messageOf(body: unknown, fallback: string): string {
  const m = (body as { ReturnMessage?: unknown })?.ReturnMessage;
  if (Array.isArray(m) && m.length) return m.map(String).join(' ');
  if (typeof m === 'string' && m.trim()) return m;
  return fallback;
}

async function sha256(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** A finished read and when it finished. */
export interface Kept<T> {
  data: T;
  at: number;
}

/**
 * What is remembered between requests: the NKERP login and finished reads.
 * Plain data only, never a promise, so nothing here depends on a request
 * that may already have ended.
 */
export class NkerpSession {
  cookies = new Map<string, string>();
  loggedIn = false;
  /** Goes up with every login, so a read can tell that another one already logged in again. */
  logins = 0;
  /** Set once NKERP rejects these credentials; keyed by a hash so a new secret clears it. */
  rejected: { fingerprint: string; message: string } | null = null;
  kept = new Map<string, Kept<unknown>>();
}

/** NKERP's answer when it no longer accepts the session. */
function sessionLost(r: { status: number; json: unknown }): boolean {
  return r.status === 401 || r.status === 403 || /access denied/i.test(messageOf(r.json, ''));
}

/**
 * Make one per request (sharing the isolate's NkerpSession): reads that are
 * still running are shared only inside the client that started them.
 */
export class NkerpClient {
  private loginInFlight: Promise<void> | null = null;
  private inFlight = new Map<string, Promise<Kept<unknown>>>();

  constructor(
    private readonly creds: () => Credentials,
    private readonly fetchImpl: Fetch = (...a) => fetch(...a),
    private readonly now: () => number = Date.now,
    private readonly session = new NkerpSession(),
  ) {}


  private keepCookies(res: Response, jar: Map<string, string>): void {
    const hdrs = res.headers as Headers & { getSetCookie?: () => string[]; getAll?: (n: string) => string[] };
    const list = typeof hdrs.getSetCookie === 'function'
      ? hdrs.getSetCookie()
      : typeof hdrs.getAll === 'function'
        ? hdrs.getAll('set-cookie')
        : (hdrs.get('set-cookie') ?? '').split(/,(?=\s*[^;,=\s]+=)/).filter(Boolean);
    for (const c of list) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      if (i > 0) jar.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
    }
  }

  private async raw(
    method: Method,
    path: string,
    body?: unknown,
    jar: Map<string, string> = this.session.cookies,
  ): Promise<{ status: number; json: unknown }> {
    if (!isAllowed(method, path)) {
      throw new NkerpError(`Blocked: ${method} ${path} is not on the read-only allowlist`);
    }
    const res = await this.fetchImpl(NKERP_BASE + path, {
      method,
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Origin: ORIGIN,
        Referer: `${ORIGIN}/`,
        ...(jar.size ? { Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    this.keepCookies(res, jar);
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { status: res.status, json };
  }

  private async login(): Promise<void> {
    const creds = this.creds();
    if (!creds.loginId || !creds.password) {
      throw new NkerpLoginRejected('NKERP_LOGIN_ID or NKERP_PASSWORD is not set on the Worker.');
    }
    const fingerprint = await sha256(`${creds.loginId}\u0000${creds.password}`);
    const rejected = this.session.rejected;
    if (rejected && rejected.fingerprint === fingerprint) {
      throw new NkerpLoginRejected(rejected.message);
    }

    // The new session's cookies are collected on their own and only replace
    // the old ones once the login is complete.
    const jar = new Map<string, string>();
    const { status, json } = await this.raw('POST', 'api/accounts/Login', {
      LocalUTCTime: new Date(this.now()).toISOString(),
      LoginId: creds.loginId,
      Password: creds.password,
    }, jar);
    const b = json as { IsError?: boolean; ReturnStatus?: boolean; IsAuthenicated?: boolean; Role?: string; UserId?: unknown };

    if (status >= 500 || json === null) {
      throw new NkerpError(`NKERP login failed (HTTP ${status}). Try again shortly.`, status);
    }
    if (status >= 400 || b?.IsError || b?.ReturnStatus !== true || b?.IsAuthenicated !== true) {
      const message = `NKERP refused the login: ${messageOf(b, `HTTP ${status}`)}`;
      this.session.rejected = { fingerprint, message };
      throw new NkerpLoginRejected(message);
    }

    const roles = String(b.Role ?? '').split(',').map((r) => r.trim());
    const role = ROLE_PREFERENCE.find((r) => roles.includes(r));
    if (!role) throw new NkerpError('This NKERP account has none of the roles 74, 73, 67 or 12.');

    const sec = await this.raw('GET', `api/user/GetSectionIdByGroupId/${role}`, undefined, jar);
    if (sec.status >= 400) throw new NkerpError(`NKERP role setup failed (HTTP ${sec.status}).`, sec.status);

    jar.set('GroupId', role);
    jar.set('UserId', String(b.UserId ?? ''));
    this.session.cookies = jar;
    this.session.loggedIn = true;
    this.session.logins += 1;
  }

  private ensureLogin(): Promise<void> {
    if (this.session.loggedIn) return Promise.resolve();
    this.loginInFlight ??= this.login().finally(() => {
      this.loginInFlight = null;
    });
    return this.loginInFlight;
  }

  private relogin(): Promise<void> {
    this.session.loggedIn = false;
    return this.ensureLogin();
  }

  /** One read, with a single re-login when NKERP no longer accepts the session. */
  async read<T>(method: Method, path: string, body?: unknown): Promise<T> {
    if (path === 'api/accounts/Login' || path.startsWith('api/user/GetSectionIdByGroupId')) {
      throw new NkerpError('Login endpoints are not readable directly');
    }
    await this.ensureLogin();
    const logins = this.session.logins;
    let r = await this.raw(method, path, body);
    if (sessionLost(r)) {
      // NKERP drops an idle session and then answers "Access Denied". If a
      // read beside this one has already logged in again, just use that.
      if (this.session.logins === logins) await this.relogin();
      else await this.ensureLogin();
      r = await this.raw(method, path, body);
    }
    const b = r.json as { IsError?: boolean; ReturnStatus?: boolean };
    if (r.status >= 400 || b?.IsError) {
      throw new NkerpError(messageOf(b, `NKERP answered HTTP ${r.status} for ${path}`), r.status);
    }
    if (b?.ReturnStatus !== true) {
      throw new NkerpError(messageOf(b, `NKERP did not return data for ${path}`), r.status);
    }
    return r.json as T;
  }

  /** The finished read for `key` from the last ~60 s, if there is one. */
  fresh<T>(key: string): Kept<T> | undefined {
    const hit = this.session.kept.get(key);
    return hit && this.now() - hit.at < CACHE_TTL_MS ? (hit as Kept<T>) : undefined;
  }

  /** Keep a finished read for the requests that follow. */
  keep<T>(key: string, data: T): Kept<T> {
    const now = this.now();
    const kept = { data, at: now };
    this.session.kept.set(key, kept);
    // Drop old entries so memory stays small.
    for (const [k, v] of this.session.kept) if (now - v.at > CACHE_TTL_MS * 5) this.session.kept.delete(k);
    return kept;
  }

  /**
   * Shares one result for ~60 s per key. A failed read is not kept, so the
   * next request tries again. Returns when the data was fetched.
   */
  cached<T>(key: string, load: () => Promise<T>): Promise<Kept<T>> {
    const hit = this.fresh<T>(key);
    if (hit) return Promise.resolve(hit);
    let running = this.inFlight.get(key) as Promise<Kept<T>> | undefined;
    if (!running) {
      running = load().then((data) => this.keep(key, data)).finally(() => this.inFlight.delete(key));
      this.inFlight.set(key, running);
    }
    return running;
  }
}
