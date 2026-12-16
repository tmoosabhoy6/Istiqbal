// Read-only NKERP client.
//
// - Only the endpoints in ALLOWED can ever be called. Some NKERP endpoints
//   change data (even some GETs), so everything else is refused before any
//   network request is made.
// - Session cookies live in memory for the life of the Worker isolate.
// - On HTTP 401 it logs in again once and retries the read once.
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

export class NkerpClient {
  private cookies = new Map<string, string>();
  private loggedIn = false;
  private loginInFlight: Promise<void> | null = null;
  /** Set once NKERP rejects these credentials; keyed by a hash so a new secret clears it. */
  private rejected: { fingerprint: string; message: string } | null = null;
  private cache = new Map<string, { at: number; promise: Promise<unknown> }>();

  constructor(
    private readonly creds: () => Credentials,
    private readonly fetchImpl: Fetch = (...a) => fetch(...a),
    private readonly now: () => number = Date.now,
  ) {}

  private cookieHeader(): string {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  private keepCookies(res: Response): void {
    const hdrs = res.headers as Headers & { getSetCookie?: () => string[]; getAll?: (n: string) => string[] };
    const list = typeof hdrs.getSetCookie === 'function'
      ? hdrs.getSetCookie()
      : typeof hdrs.getAll === 'function'
        ? hdrs.getAll('set-cookie')
        : (hdrs.get('set-cookie') ?? '').split(/,(?=\s*[^;,=\s]+=)/).filter(Boolean);
    for (const c of list) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      if (i > 0) this.cookies.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
    }
  }

  private async raw(method: Method, path: string, body?: unknown): Promise<{ status: number; json: unknown }> {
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
        ...(this.cookies.size ? { Cookie: this.cookieHeader() } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    this.keepCookies(res);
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
    if (this.rejected && this.rejected.fingerprint === fingerprint) {
      throw new NkerpLoginRejected(this.rejected.message);
    }

    this.cookies.clear();
    this.loggedIn = false;
    const { status, json } = await this.raw('POST', 'api/accounts/Login', {
      LocalUTCTime: new Date(this.now()).toISOString(),
      LoginId: creds.loginId,
      Password: creds.password,
    });
    const b = json as { IsError?: boolean; ReturnStatus?: boolean; IsAuthenicated?: boolean; Role?: string; UserId?: unknown };

    if (status >= 500 || json === null) {
      throw new NkerpError(`NKERP login failed (HTTP ${status}). Try again shortly.`, status);
    }
    if (status >= 400 || b?.IsError || b?.ReturnStatus !== true || b?.IsAuthenicated !== true) {
      const message = `NKERP refused the login: ${messageOf(b, `HTTP ${status}`)}`;
      this.rejected = { fingerprint, message };
      throw new NkerpLoginRejected(message);
    }

    const roles = String(b.Role ?? '').split(',').map((r) => r.trim());
    const role = ROLE_PREFERENCE.find((r) => roles.includes(r));
    if (!role) throw new NkerpError('This NKERP account has none of the roles 74, 73, 67 or 12.');

    const sec = await this.raw('GET', `api/user/GetSectionIdByGroupId/${role}`);
    if (sec.status >= 400) throw new NkerpError(`NKERP role setup failed (HTTP ${sec.status}).`, sec.status);

    this.cookies.set('GroupId', role);
    this.cookies.set('UserId', String(b.UserId ?? ''));
    this.loggedIn = true;
  }

  private ensureLogin(): Promise<void> {
    if (this.loggedIn) return Promise.resolve();
    this.loginInFlight ??= this.login().finally(() => {
      this.loginInFlight = null;
    });
    return this.loginInFlight;
  }

  private relogin(): Promise<void> {
    this.loggedIn = false;
    return this.ensureLogin();
  }

  /** One read, with a single re-login on HTTP 401. */
  async read<T>(method: Method, path: string, body?: unknown): Promise<T> {
    if (path === 'api/accounts/Login' || path.startsWith('api/user/GetSectionIdByGroupId')) {
      throw new NkerpError('Login endpoints are not readable directly');
    }
    await this.ensureLogin();
    let r = await this.raw(method, path, body);
    if (r.status === 401) {
      await this.relogin();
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

  /** Is there a result (or a read in flight) for `key` from the last ~60 s? */
  isFresh(key: string): boolean {
    const hit = this.cache.get(key);
    return !!hit && this.now() - hit.at < CACHE_TTL_MS;
  }

  /** The cached entry for `key`, fresh or not. */
  entry<T>(key: string): { at: number; promise: Promise<T> } | undefined {
    return this.cache.get(key) as { at: number; promise: Promise<T> } | undefined;
  }

  /** Store a read in the cache. A failed read is dropped so the next request tries again. */
  prime<T>(key: string, promise: Promise<T>): { at: number; promise: Promise<T> } {
    const now = this.now();
    const entry = { at: now, promise: promise as Promise<unknown> };
    this.cache.set(key, entry);
    entry.promise.catch(() => {
      if (this.cache.get(key) === entry) this.cache.delete(key);
    });
    // Drop old entries so memory stays small.
    for (const [k, v] of this.cache) if (now - v.at > CACHE_TTL_MS * 5) this.cache.delete(k);
    return entry as { at: number; promise: Promise<T> };
  }

  /** Shares one result for ~60 s per key. Returns when the data was fetched. */
  async cached<T>(key: string, load: () => Promise<T>): Promise<{ data: T; at: number }> {
    const hit = this.isFresh(key) ? this.entry<T>(key)! : this.prime(key, load());
    return { data: await hit.promise, at: hit.at };
  }
}
