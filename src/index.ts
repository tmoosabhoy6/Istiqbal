// Faiz Arrivals — one Cloudflare Worker: the page, the sign-in, and /api/arrivals.

import { parseRules } from './arrivals';
import {
  clearCookie, clearFailures, isSignedIn, makeSession, recordFailure, safeEqual, sessionCookie, tooManyAttempts,
} from './auth';
import { arrivalsFor } from './load';
import { signInPage } from './login-page';
import { NkerpClient, NkerpError, NkerpLoginRejected } from './nkerp';
import { STATIC } from './static.generated';
import { addDays, iraqToday, isIsoDate } from './time';

export interface Env {
  NKERP_LOGIN_ID: string;
  NKERP_PASSWORD: string;
  APP_PASSWORD: string;
}

// One NKERP session per Worker isolate. The getter always reads the current
// secrets, so a changed secret is picked up without restarting.
let currentEnv: Env | null = null;
const nkerp = new NkerpClient(() => ({
  loginId: currentEnv?.NKERP_LOGIN_ID ?? '',
  password: currentEnv?.NKERP_PASSWORD ?? '',
}));

const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: blob:",
    "connect-src 'self' https://fonts.googleapis.com https://fonts.gstatic.com",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'self'",
  ].join('; '),
};

function withHeaders(res: Response, extra: Record<string, string> = {}): Response {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries({ ...SECURITY_HEADERS, ...extra })) out.headers.set(k, v);
  return out;
}

function json(body: unknown, status = 200): Response {
  return withHeaders(new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  }), { 'Cache-Control': 'no-store' });
}

function html(body: string, status = 200, extra: Record<string, string> = {}): Response {
  return withHeaders(new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } }), {
    'Cache-Control': 'no-store',
    ...extra,
  });
}

function redirect(to: string, extra: Record<string, string> = {}): Response {
  return withHeaders(new Response(null, { status: 303, headers: { Location: to } }), { 'Cache-Control': 'no-store', ...extra });
}

async function handleSignIn(req: Request, env: Env): Promise<Response> {
  const ip = req.headers.get('cf-connecting-ip') ?? 'local';
  if (tooManyAttempts(ip)) {
    return html(signInPage('Too many wrong passwords. Wait 15 minutes, then try again.'), 429);
  }
  if (!env.APP_PASSWORD) {
    return html(signInPage('The app password is not set up yet. Run: wrangler secret put APP_PASSWORD'), 503);
  }
  const form = await req.formData().catch(() => null);
  const given = String(form?.get('password') ?? '');
  if (!safeEqual(given, env.APP_PASSWORD)) {
    recordFailure(ip);
    await new Promise((r) => setTimeout(r, 400));
    return html(signInPage('That password is not right. Check it and try again.'), 401);
  }
  clearFailures(ip);
  return redirect('/', { 'Set-Cookie': sessionCookie(await makeSession(env.APP_PASSWORD)) });
}

async function handleArrivals(url: URL): Promise<Response> {
  const today = iraqToday();
  const date = url.searchParams.get('date') ?? today;
  if (!isIsoDate(date)) return json({ error: 'Use a date like 2026-12-17.', kind: 'bad-request' }, 400);
  // Keep requests to a sensible range around today.
  if (date < addDays(today, -400) || date > addDays(today, 400)) {
    return json({ error: 'Pick a date within a year of today.', kind: 'bad-request' }, 400);
  }
  const rules = parseRules(url.searchParams.get('rules'));
  try {
    const result = await arrivalsFor(nkerp, date, rules);
    return json({ ...result, today, rules });
  } catch (err) {
    if (err instanceof NkerpLoginRejected) {
      console.error('NKERP login rejected');
      return json({
        error: `${err.message} The app will not try again, so the account is not locked. Fix the secret with "wrangler secret put NKERP_PASSWORD" and redeploy.`,
        kind: 'login-rejected',
      }, 502);
    }
    const message = err instanceof NkerpError
      ? err.message
      : err instanceof Error && err.name === 'TimeoutError'
        ? 'NKERP took too long to answer. Try Refresh in a minute.'
        : 'Could not reach NKERP. Try Refresh in a minute.';
    console.error('NKERP read failed:', err instanceof Error ? err.message : String(err));
    return json({ error: message, kind: 'nkerp' }, 502);
  }
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    currentEnv = env;
    const url = new URL(req.url);
    const signedIn = await isSignedIn(req, env.APP_PASSWORD);

    if (url.pathname === '/login') {
      if (req.method === 'POST') return handleSignIn(req, env);
      if (signedIn) return redirect('/');
      return html(signInPage());
    }
    if (url.pathname === '/logout' && req.method === 'POST') {
      return redirect('/login', { 'Set-Cookie': clearCookie() });
    }

    if (!signedIn) {
      if (url.pathname.startsWith('/api/')) return json({ error: 'Sign in first.', kind: 'signed-out' }, 401);
      if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) return redirect('/login');
      return withHeaders(new Response('Not found', { status: 404 }));
    }

    if (url.pathname === '/api/arrivals' && req.method === 'GET') return handleArrivals(url);
    if (url.pathname.startsWith('/api/')) return json({ error: 'Not found', kind: 'bad-request' }, 404);
    if (req.method !== 'GET' && req.method !== 'HEAD') return withHeaders(new Response('Method not allowed', { status: 405 }));

    const file = STATIC[url.pathname];
    if (!file) return withHeaders(new Response('Not found', { status: 404 }));
    const headers = { 'Content-Type': file.type, ETag: file.etag };
    if (req.headers.get('if-none-match') === file.etag) {
      return withHeaders(new Response(null, { status: 304, headers }), { 'Cache-Control': 'private, no-cache' });
    }
    return withHeaders(new Response(req.method === 'HEAD' ? null : file.body, { headers }), { 'Cache-Control': 'private, no-cache' });
  },
} satisfies ExportedHandler<Env>;
