// Shared-password sign-in. The cookie holds an expiry and an HMAC of it keyed
// by APP_PASSWORD, so changing the password signs everyone out.

const COOKIE = 'fa_session';
const MAX_AGE_S = 30 * 24 * 3600;
const enc = new TextEncoder();

async function hmac(key: string, msg: string): Promise<string> {
  const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', k, enc.encode(msg));
  return btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Constant-time string comparison. */
export function safeEqual(a: string, b: string): boolean {
  const x = enc.encode(a);
  const y = enc.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

export async function makeSession(password: string, now = Date.now()): Promise<string> {
  const exp = Math.floor(now / 1000) + MAX_AGE_S;
  return `${exp}.${await hmac(password, `faiz-arrivals:${exp}`)}`;
}

export async function isSignedIn(req: Request, password: string, now = Date.now()): Promise<boolean> {
  if (!password) return false;
  const cookie = req.headers.get('cookie') ?? '';
  const m = new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`).exec(cookie);
  if (!m) return false;
  const [expStr, sig] = m[1].split('.');
  const exp = Number(expStr);
  if (!Number.isInteger(exp) || exp * 1000 < now || !sig) return false;
  return safeEqual(sig, await hmac(password, `faiz-arrivals:${exp}`));
}

export function sessionCookie(value: string): string {
  return `${COOKIE}=${value}; Path=/; Max-Age=${MAX_AGE_S}; HttpOnly; Secure; SameSite=Strict`;
}

export function clearCookie(): string {
  return `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict`;
}

// Slow down password guessing: per-IP failures in a rolling window.
const failures = new Map<string, { count: number; first: number }>();
const WINDOW_MS = 15 * 60_000;
const MAX_FAILS = 8;

export function tooManyAttempts(ip: string, now = Date.now()): boolean {
  const f = failures.get(ip);
  if (!f || now - f.first > WINDOW_MS) return false;
  return f.count >= MAX_FAILS;
}

export function recordFailure(ip: string, now = Date.now()): void {
  const f = failures.get(ip);
  if (!f || now - f.first > WINDOW_MS) failures.set(ip, { count: 1, first: now });
  else f.count += 1;
  if (failures.size > 5000) failures.clear();
}

export function clearFailures(ip: string): void {
  failures.delete(ip);
}
