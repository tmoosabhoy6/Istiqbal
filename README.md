# Faiz Arrivals

Who is arriving to stay at Faiz in Karbala on a chosen date, and when they will reach Faiz — read live from NKERP.

- **Read-only.** The NKERP client has an allowlist: login, the role call, the accommodation dashboard, arrivals, departures and sub-venue transfers. Nothing else can be called.
- **No AI.** Every number comes straight from NKERP; the arrival windows are the travel-time settings applied to NKERP's times.
- **Private.** The whole app sits behind a shared password (`APP_PASSWORD`, HttpOnly cookie). NKERP credentials live only in Worker secrets.

## How it decides

1. **Who arrives at Faiz on day D** — a tour is in Karbala's `CapacityTours` in NKERP's accommodation dashboard on D with `PaxRequiredCount > 0`, and was not there on D−1. Faiz people = `PaxRequiredCount` on D. Hotel-only tours never appear.
2. **How they come** — matched by `TourId` to a Karbala arrival row dated D or D−1, or a Najaf → Karbala transfer dated D. Safwan (`Saffan`) arrivals are left out and noted under the card. No row → listed as "Not in NKERP transport".
3. **When they reach Faiz** — NKERP time + out-of-airport time + drive time, each end rounded to 15 minutes. Tours that join the dashboard on D−1, D and D+1 are all checked, and each is shown on the day its Faiz arrival falls on (so a late D−1 landing appears on D).
4. **Grouping** — same short group name + same flight (or same transfer time) = one row. Different NKERP times on one flight use the latest, with a "times differ" note.

| Coming in | Out of airport | Drive | Shown as |
|---|---|---|---|
| Baghdad airport | 60 min | 120–150 min | +3h to +3h30 |
| Najaf airport | 45 min | 90–120 min | +2h15 to +2h45 |
| Basra airport | 60 min | 330–360 min | +6h30 to +7h |
| From Najaf | — | 90–120 min | +1h30 to +2h |

Editable in the app under **Travel-time settings** (saved in each browser).

## Project

```
src/index.ts       Worker: routes, sign-in, /api/arrivals
src/nkerp.ts       NKERP client: allowlist, cookies, 401 re-login, wrong-password stop, 60 s cache
src/load.ts        Fetches the date window from NKERP
src/arrivals.ts    Dashboard diff, matching, time rules, grouping (pure, unit-tested)
src/names.ts       Short group names (FH KUWAIT, Rainbow, …)
public/            The page (HTML, CSS, JS, PNG export), bundled into the Worker at build
test/              Unit tests; fixtures are real NKERP reads for 14–19 Dec 2026
```

## Run the tests

```sh
npm install
npm test
```

## Run locally

Create `.dev.vars` (git-ignored) from `.dev.vars.example`:

```
NKERP_LOGIN_ID=...
NKERP_PASSWORD=...
APP_PASSWORD=...
```

then `npm run dev` and open http://localhost:8787.

## Deploy to Cloudflare

```sh
npm install
npx wrangler login                       # once, opens the browser
npx wrangler deploy
npx wrangler secret put NKERP_LOGIN_ID   # type the NKERP login ID when asked
npx wrangler secret put NKERP_PASSWORD   # type the NKERP password when asked
npx wrangler secret put APP_PASSWORD     # choose the team password for the app
```

The app is then at `https://faiz-arrivals.<your-subdomain>.workers.dev`.

To change the team password later, run `npx wrangler secret put APP_PASSWORD` again: everyone is signed out and signs in with the new one.

If NKERP rejects the login (wrong password), the app shows NKERP's message and **does not try again**, so the account is not locked out. Fix it with `npx wrangler secret put NKERP_PASSWORD`.
