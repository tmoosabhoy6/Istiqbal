# Faiz Arrivals

Who is arriving to stay at Faiz on a chosen date, and when they will reach Faiz — read live from NKERP, for **both houses: Faiz Karbala and Faiz Najaf**. The page has one button per house, each showing its total for the day, so neither list can be overlooked.

- **Read-only.** The NKERP client has an allowlist: login, the role call, the accommodation dashboard, arrivals, departures and sub-venue transfers. Nothing else can be called.
- **No AI.** Every number comes straight from NKERP; the arrival windows are the travel-time settings applied to NKERP's times.
- **No sign-in.** Anyone with the link can open the app. NKERP credentials live only in Worker secrets and never reach the browser.

## Loading

Opening the app reads NKERP once for **four days** — the chosen date and the three after it — so stepping between those days is instant. A date outside them loads its own run of four (stepping back from the earliest loaded day loads the four days ending there). **Refresh** reads the shown day's run again. A day shown again more than 15 minutes after it was read is refreshed quietly, with the list staying on screen.

NKERP answers one request at a time for a login, and requests that queue behind each other cost it extra. So the page runs one load at a time, and the Worker sends NKERP its reads one after another: the quick arrival and transfer lists first, then the accommodation dashboard for the whole run in a single read.

## How it decides

The same steps run for each house, on that city's part of NKERP.

The **Karbala first** and **Najaf first** lists use the selected NKERP entry date and the arrival row's `SubVenue`. They include hotel guests and Safwan arrivals. Times are airport or border times. A tour landing at Najaf airport can go straight to Karbala. Transfers between cities are excluded from these lists.

The Faiz card, totals and image export use the accommodation rules below.

1. **Who arrives at Faiz on day D** — a tour is in the city's `CapacityTours` in NKERP's accommodation dashboard on D with `PaxRequiredCount > 0`, and was not there on D−1. Faiz people = `PaxRequiredCount` on D.
2. **How they come** — matched by `TourId` to an arrival row whose first city is this one, dated D or D−1, or a transfer into this city from the other one dated D. Safwan (`Saffan`) arrivals are left out and noted under the card. No row → listed as "Not in NKERP transport".
3. **When they reach Faiz** — NKERP time + out-of-airport time + drive time, each end rounded to 15 minutes. Tours that join the dashboard on D−1, D and D+1 are all checked, and each is shown on the day its Faiz arrival falls on (so a late D−1 landing appears on D).
4. **Grouping** — same short group name + same flight (or same transfer time) = one row. Different NKERP times on one flight use the latest, with a "times differ" note.

### Transfers between the cities

NKERP gives a different time for the same move depending on whose transfer list is read: the city they leave gives the **leaving** time, the city they go to gives its own time for them (usually 8:00 AM and 11:00 AM). Both lists are read and joined. The drive time is added to the leaving time; NKERP's own time for the city is shown in the tour details.

### Travel times

| Coming in | Out of airport | Drive to Faiz Karbala | Drive to Faiz Najaf |
|---|---|---|---|
| Baghdad airport | 60 min | 120–150 min | 150–180 min |
| Najaf airport | 45 min | 90–120 min | 15–30 min |
| Basra airport | 60 min | 330–360 min | 270–300 min |
| From the other city | — | 90–120 min | 90–120 min |

Editable in the app under **Travel-time settings**, separately for each house (saved in each browser).

## Checks that keep the list honest

- **Cross-check against the transport lists.** Every tour NKERP's arrivals or transfer list brings to the city on D with Faiz people must be placed by the steps above (on D, on the day beside it, or as a Safwan arrival). Any that is not is shown in a "Check in NKERP" box under the card — never dropped silently.
- **Different counts.** When the transport list and the dashboard disagree on a tour's Faiz count, the tour details say so.
- **Incomplete replies are errors.** NKERP returns both cities and every day of the range in the dashboard, and an (empty) list for a day with no arrivals. A reply missing a city, a day or a list shows an error with Refresh, never an empty list.

## Project

```
src/index.ts       Worker: the page and /api/arrivals (?date=…&days=1–4)
src/nkerp.ts       NKERP client: allowlist, cookies, re-login when the session lapses, wrong-password stop, 60 s of kept reads
src/load.ts        Fetches a run of dates from NKERP for both cities, checks the replies are complete
src/arrivals.ts    Dashboard diff, matching, time rules, grouping, cross-check (pure, unit-tested)
src/names.ts       Short group names (FH KUWAIT, Rainbow, …)
public/            The page (HTML, CSS, JS, PNG export), bundled into the Worker at build
test/              Unit tests; fixtures are real NKERP reads for 13–20 Dec 2026, Najaf and Karbala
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
```

then `npm run dev` and open http://localhost:8787.

## Deploy to Cloudflare

```sh
npm install
npx wrangler login                       # once, opens the browser
npx wrangler deploy
npx wrangler secret put NKERP_LOGIN_ID   # type the NKERP login ID when asked
npx wrangler secret put NKERP_PASSWORD   # type the NKERP password when asked
```

The app is then at `https://faiz-arrivals.<your-subdomain>.workers.dev`.

NKERP drops a session that has been idle and then answers "Access Denied"; the Worker logs in again once and repeats the read. The login and finished reads are shared between requests, but a read that is still running never is: Cloudflare cancels it when the request that started it ends.

If NKERP rejects the login (wrong password), the app shows NKERP's message and **does not try again**, so the account is not locked out. Fix it with `npx wrangler secret put NKERP_PASSWORD`.
