// Faiz Arrivals — one Cloudflare Worker: the page and /api/arrivals (Faiz Najaf and Faiz Karbala).

import { parseRules } from './arrivals';
import { arrivalsFor } from './load';
import { NkerpClient, NkerpError, NkerpLoginRejected } from './nkerp';
import { STATIC } from './static.generated';
import { addDays, iraqToday, isIsoDate } from './time';

export interface Env {
  NKERP_LOGIN_ID: string;
  NKERP_PASSWORD: string;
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

function redirect(to: string): Response {
  return withHeaders(new Response(null, { status: 303, headers: { Location: to } }), { 'Cache-Control': 'no-store' });
}

async function handleArrivals(url: URL): Promise<Response> {
  const today = iraqToday();
  const date = url.searchParams.get('date') ?? today;
  if (!isIsoDate(date)) return json({ error: 'Use a date like 2026-12-17.', kind: 'bad-request' }, 400);
  // Keep requests to a sensible range around today.
  if (date < addDays(today, -400) || date > addDays(today, 400)) {
    return json({ error: 'Pick a date within a year of today.', kind: 'bad-request' }, 400);
  }
  // `rules` is Karbala's travel times (its name from before Najaf was added).
  const rules = {
    karbala: parseRules(url.searchParams.get('rules'), 'karbala'),
    najaf: parseRules(url.searchParams.get('najafRules'), 'najaf'),
  };
  try {
    const result = await arrivalsFor(nkerp, date, rules);
    // Karbala's list is also spread at the top level, so a page that was
    // opened before Najaf was added keeps working until it is reloaded.
    return json({ ...result.cities.karbala, ...result, today, rules });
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

    // Old sign-in links go straight to the app.
    if (url.pathname === '/login' || url.pathname === '/logout') return redirect('/');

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
