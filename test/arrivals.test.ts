import { describe, expect, it } from 'vitest';
import {
  type ArrivalRow, type City, type Dashboard, type TransferRow,
  CITIES, DEFAULT_RULES, classifyPort, computeArrivals, matchTransport, newFaizTours, normaliseFlight, parseRules,
} from '../src/arrivals';
import { type RawTransferRow, joinTransfers } from '../src/load';
import fixture from './fixtures/nkerp-dec-2026.json';

const dashboards = fixture.dashboard as Record<City, Dashboard>;
const arrivals = fixture.arrivals as Record<string, ArrivalRow[]>;
const rawTransfers = fixture.transfers as Record<City, Record<string, RawTransferRow[]>>;
const transfers: Record<string, TransferRow[]> = {};
for (const d of Object.keys(arrivals)) {
  transfers[d] = joinTransfers(CITIES.map((city) => ({ city, rows: rawTransfers[city][d] })));
}

const run = (date: string, city: City = 'karbala', rules = DEFAULT_RULES[city]) =>
  computeArrivals({ date, city, dashboard: dashboards[city], arrivals, transfers, rules });
const tourNos = (date: string, city: City = 'karbala') =>
  newFaizTours(dashboards[city], date).map((t) => t.TourReferenceNo.split('/').pop()).sort();
const summary = (r: ReturnType<typeof run>) => r.groups.map((g) => [g.people, g.group, g.how, g.arrive]);
const allTours = (r: ReturnType<typeof run>) => r.groups.flatMap((g) => g.tours.map((t) => t.tourNo));

describe('dashboard diff', () => {
  it('finds the tours new at Faiz Karbala on 17 Dec', () => {
    expect(tourNos('2026-12-17')).toEqual(['2270', '2865', '2883', '3725', '3805', '4110', '4257', '4333', '4346', '4499']);
  });

  it('finds the tours new at Faiz Najaf on 17 Dec, with the FZ 221 group', () => {
    expect(tourNos('2026-12-17', 'najaf')).toEqual(
      ['2697', '3393', '3602', '3745', '3965', '4028', '4044', '4134', '4223', '4334', '4336'],
    );
  });

  it('uses Faiz people from the dashboard on the arrival day', () => {
    const t = newFaizTours(dashboards.karbala, '2026-12-17').find((x) => x.TourReferenceNo.endsWith('3805'))!;
    expect(t.PaxRequiredCount).toBe(10);
    expect(t.PaxNotRequiredCount).toBe(18);
  });

  it('ignores hotel-only tours even when NKERP shows them travelling to Karbala', () => {
    // 4220 (FH KARACHI) lands on the same flight as 3805 but has no Faiz people.
    expect(tourNos('2026-12-17')).not.toContain('4220');
  });

  it('returns nothing when the previous day is missing', () => {
    expect(newFaizTours(dashboards.karbala, '2026-12-13')).toEqual([]);
  });

  it('does not count a tour that was already at Faiz the night before', () => {
    const d: Dashboard = {
      '2026-01-01': [{ TourId: 1, TourReferenceNo: 'R/1', OfficeName: 'X', PaxRequiredCount: 3, PaxNotRequiredCount: 0 }],
      '2026-01-02': [
        { TourId: 1, TourReferenceNo: 'R/1', OfficeName: 'X', PaxRequiredCount: 3, PaxNotRequiredCount: 0 },
        { TourId: 2, TourReferenceNo: 'R/2', OfficeName: 'Y', PaxRequiredCount: 0, PaxNotRequiredCount: 9 },
      ],
    };
    expect(newFaizTours(d, '2026-01-02')).toEqual([]);
  });
});

describe('transfer times', () => {
  // NKERP gives a different time for the same move in each city's list:
  // Najaf's list says when they leave Najaf, Karbala's list its own time.
  it('keeps both the leaving time and the other city’s time', () => {
    const t = transfers['2026-12-17'].find((r) => r.TourReferenceNo.endsWith('/4257'))!;
    expect([t.SubVenueFrom, t.SubVenueTo, t.LeaveTime, t.ReachTime]).toEqual(
      ['NAJAF', 'KARBALA', '2026-12-17T08:00:00', '2026-12-17T11:00:00'],
    );
    const back = transfers['2026-12-17'].find((r) => r.TourReferenceNo.endsWith('/4044'))!;
    expect([back.SubVenueFrom, back.SubVenueTo, back.LeaveTime, back.ReachTime]).toEqual(
      ['KARBALA', 'NAJAF', '2026-12-17T08:00:00', '2026-12-17T11:00:00'],
    );
  });

  it('joins the two lists into one row per move', () => {
    expect(transfers['2026-12-17']).toHaveLength(rawTransfers.karbala['2026-12-17'].length);
    expect(rawTransfers.najaf['2026-12-17']).toHaveLength(rawTransfers.karbala['2026-12-17'].length);
  });

  it('treats NKERP’s unset time as no time, and falls back to the time that is set', () => {
    const raw = { ...rawTransfers.karbala['2026-12-17'].find((r) => r.TourReferenceNo.endsWith('/4257'))! };
    const [onlyReach] = joinTransfers([
      { city: 'najaf', rows: [{ ...raw, ArrivalDepartureTime: '0001-01-01T00:00:00' }] },
      { city: 'karbala', rows: [raw] },
    ]);
    expect([onlyReach.LeaveTime, onlyReach.ReachTime]).toEqual([null, '2026-12-17T11:00:00']);
    const r = computeArrivals({
      date: '2026-12-17', city: 'karbala', dashboard: dashboards.karbala, arrivals: {}, transfers: { '2026-12-17': [onlyReach] },
    });
    const g = r.groups.find((x) => x.tours.some((t) => t.tourNo === '4257'))!;
    expect([g.how, g.arrive]).toEqual(['From Najaf · NKERP time 11:00 AM', '~11:00 AM']);
  });
});

describe('matching', () => {
  it('matches a Karbala airport arrival on the same day', () => {
    const m = matchTransport(428791229, '2026-12-17', 'karbala', arrivals, transfers);
    expect(m.kind).toBe('arrival');
    if (m.kind === 'arrival') expect(m.row.FlightCode).toBe('IA 432');
  });

  it('matches a Najaf → Karbala transfer', () => {
    const m = matchTransport(428791691, '2026-12-17', 'karbala', arrivals, transfers); // 4257
    expect(m.kind).toBe('transfer');
  });

  it('treats Karbala → Najaf as an arrival in Najaf only', () => {
    // 4044 FH UK leaves Karbala for Najaf on 17 Dec.
    expect(matchTransport(428791468, '2026-12-17', 'karbala', arrivals, transfers).kind).toBe('none');
    expect(matchTransport(428791468, '2026-12-17', 'najaf', arrivals, transfers).kind).toBe('transfer');
  });

  it('matches a flight only to the city the tour goes to first', () => {
    // 3602 FH UAE lands on FZ 221 and goes to Najaf first.
    expect(matchTransport(428791026, '2026-12-17', 'najaf', arrivals, transfers).kind).toBe('arrival');
    expect(matchTransport(428791026, '2026-12-17', 'karbala', arrivals, transfers).kind).toBe('none');
  });

  it('looks one day back for an arrival row', () => {
    const karachi = arrivals['2026-12-17'].find((r) => r.TourReferenceNo.endsWith('/3805'))!;
    const arr = { '2026-12-16': [{ ...karachi, TourId: 99 }] };
    const m = matchTransport(99, '2026-12-17', 'karbala', arr, {});
    expect(m.kind === 'arrival' && m.date).toBe('2026-12-16');
  });

  it('reports no match when NKERP has no transport row', () => {
    expect(matchTransport(12345, '2026-12-17', 'karbala', arrivals, transfers).kind).toBe('none');
  });
});

describe('17 Dec 2026, Faiz Karbala (real NKERP data)', () => {
  const r = run('2026-12-17');

  it('shows Oxford as Karbala first despite landing at Najaf airport with no Faiz guests', () => {
    expect(r.direct.find(t => t.tourNo === '2489')).toEqual({
      tourNo: '2489', group: 'Oxford', people: 6, faiz: 0, how: 'Najaf airport · G9 373 · 1:45 PM',
    });
    expect(allTours(r)).not.toContain('2489');
    expect(run('2026-12-17', 'najaf').direct.some(t => t.tourNo === '2489')).toBe(false);
    expect(r.direct.map(t => t.tourNo)).toContain('4552'); // Safwan, hotel only
    expect(r.direct.map(t => t.tourNo)).not.toContain('4257'); // transfer from Najaf
  });

  it('gives the expected list, in arrival order', () => {
    expect(summary(r)).toEqual([
      [10, 'FH KUWAIT', 'From Najaf · leaves 8:00 AM', '~9:30–10:00 AM'],
      [4, 'Saif', 'From Najaf · leaves 8:00 AM', '~9:30–10:00 AM'],
      [2, 'FH MUMBAI', 'From Najaf · leaves 8:00 AM', '~9:30–10:00 AM'],
      [2, 'Rainbow', 'From Najaf · leaves 8:00 AM', '~9:30–10:00 AM'],
      [10, 'FH KARACHI', 'Baghdad airport · IA 432 · 7:00 AM', '~10:00–10:30 AM'],
      [21, 'FH MUMBAI', 'Baghdad airport · MS 637 · 3:05 PM', '~6:00–6:30 PM'],
      [5, 'Kun Hr', 'Najaf airport · IA 450 · 5:00 PM', '~7:15–7:45 PM'],
    ]);
  });

  it('totals 54', () => {
    expect(r.total).toBe(54);
    expect(r.city).toBe('karbala');
  });

  it('keeps tour details, with Faiz/hotel split and own transport', () => {
    const karachi = r.groups[4];
    expect(karachi.tours).toEqual([
      expect.objectContaining({
        tourNo: '3805', faiz: 10, hotel: 18, kind: 'arrival', flight: 'IA 432', nkerpTimeText: '7:00 AM', transport: true,
      }),
    ]);
    const kuwait = r.groups[0];
    expect(kuwait.tours.map((t) => [t.tourNo, t.faiz, t.transport])).toEqual([
      ['4257', 7, true],
      ['4346', 3, false],
    ]);
    expect(kuwait.tours[0]).toEqual(expect.objectContaining({
      kind: 'transfer', via: 'Najaf → Karbala', nkerpTimeText: '8:00 AM', reachTimeText: '11:00 AM',
    }));
    expect(kuwait.ownTransport).toBe(true);
    expect(r.groups[1].ownTransport).toBe(true); // Saif 4499
    expect(r.groups[5].tours[0]).toEqual(expect.objectContaining({ tourNo: '2270', faiz: 20, hotel: 28 }));
  });

  it('leaves out Safwan and reports it separately', () => {
    expect(r.safwan).toEqual({ people: 4, tours: [{ tourNo: '2865', group: 'FH KUWAIT', faiz: 4 }] });
    expect(allTours(r)).not.toContain('2865');
  });

  it('shows no group without Faiz people', () => {
    const names = r.groups.map((g) => g.group);
    for (const n of ['Burhani', 'Huseni', 'Oxford', 'Havra', 'Almas', 'Noori']) expect(names).not.toContain(n);
    expect(allTours(r)).not.toContain('4220');
    expect(allTours(r)).not.toContain('4480');
  });

  it('does not show tours that go to Najaf first', () => {
    for (const n of ['3602', '4223', '4336', '3745', '4334']) expect(allTours(r)).not.toContain(n);
  });
});

describe('17 Dec 2026, Faiz Najaf (real NKERP data)', () => {
  const r = run('2026-12-17', 'najaf');

  it('gives the expected list, in arrival order', () => {
    expect(summary(r)).toEqual([
      [24, 'FH MUMBAI', 'From Karbala · leaves 8:00 AM', '~9:30–10:00 AM'],
      [5, 'FH UK', 'From Karbala · leaves 8:00 AM', '~9:30–10:00 AM'],
      [3, 'Qafla-e-hussaini53', 'From Karbala · leaves 8:00 AM', '~9:30–10:00 AM'],
      [3, 'FH UAE', 'Najaf airport · G9 373 · 1:45 PM', '~2:45–3:00 PM'],
      [26, 'FH UAE', 'Najaf airport · FZ 221 · 3:05 PM', '~4:00–4:15 PM'],
      [5, 'Kun Hr', 'Najaf airport · IA 450 · 5:00 PM', '~6:00–6:15 PM'],
    ]);
  });

  it('shows the 26 people of FH UAE on FZ 221', () => {
    const g = r.groups.find((x) => x.how.includes('FZ 221'))!;
    expect(g.people).toBe(26);
    expect(g.tours.map((t) => [t.tourNo, t.faiz, t.hotel])).toEqual([
      ['3602', 24, 2],
      ['4223', 1, 0],
      ['4336', 1, 0],
    ]);
    expect(g.tours[0]).toEqual(expect.objectContaining({ port: 'Najaf airport', flight: 'FZ 221', nkerpTimeText: '3:05 PM' }));
  });

  it('totals 66', () => {
    expect(r.total).toBe(66);
    expect(r.city).toBe('najaf');
  });

  it('notes where NKERP’s transport list has a different Faiz count', () => {
    const t = r.groups[0].tours.find((x) => x.tourNo === '2697')!;
    expect([t.faiz, t.transportFaiz]).toEqual([18, 17]);
    expect(r.groups[0].tours.find((x) => x.tourNo === '3965')!.transportFaiz).toBeNull();
  });

  it('moves a late Baghdad landing to the day it reaches Faiz', () => {
    // 4134 FH UK lands at Baghdad at 8:55 PM on the 17th.
    expect(allTours(r)).not.toContain('4134');
    const next = run('2026-12-18', 'najaf');
    expect(summary(next)[0]).toEqual([1, 'FH UK', 'Baghdad airport · QR 442 · Thu 8:55 PM', '~12:30–1:00 AM']);
  });

  it('does not show tours that go to Karbala first or leave Najaf', () => {
    for (const n of ['3805', '2270', '4333', '4257', '4499']) expect(allTours(r)).not.toContain(n);
  });
});

describe('16 Dec 2026 (real NKERP data)', () => {
  it('lists the Karbala arrivals and notes FH KUWAIT 4407 by Safwan', () => {
    const r = run('2026-12-16');
    expect(summary(r)).toEqual([[6, 'Office', 'Baghdad airport · G9 368 · 10:15 AM', '~1:15–1:45 PM']]);
    expect(r.safwan.people).toBe(5);
    expect(r.safwan.tours.map((t) => t.tourNo)).toEqual(['4407']);
  });

  it('lists the Najaf arrivals', () => {
    const r = run('2026-12-16', 'najaf');
    expect(summary(r)).toEqual([
      [24, 'Office', 'From Karbala · leaves 8:00 AM', '~9:30–10:00 AM'],
      [7, 'FH KUWAIT', 'From Karbala · leaves 8:00 AM', '~9:30–10:00 AM'],
      [2, 'FH UAE', 'Najaf airport · FZ 221 · 8:50 AM', '~9:45–10:00 AM'],
    ]);
    expect(r.total).toBe(33);
    expect(r.safwan.people).toBe(11);
  });
});

describe('15 Dec 2026: one flight, different NKERP times', () => {
  const r = run('2026-12-15');
  it('groups FZ 201 under the latest time and flags it', () => {
    const g = r.groups.find((x) => x.group === 'FH UAE' && x.how.includes('FZ 201'))!;
    expect(g.people).toBe(24); // 2640: 18, 3963: 5, 4115: 1
    expect(g.how).toBe('Baghdad airport · FZ 201 · 12:55 PM');
    expect(g.arrive).toBe('~4:00–4:30 PM');
    expect(g.timesDiffer).toBe(true);
  });
  it('drops the evening suffix from flight codes', () => {
    const g = r.groups.find((x) => x.how.includes('FZ 221'))!;
    expect(g.how).toBe('Najaf airport · FZ 221 · 3:05 PM');
    expect(g.arrive).toBe('~5:15–5:45 PM');
  });
});

describe('cross-check against NKERP’s transport lists', () => {
  it('finds nobody unaccounted for on the real days, in either city', () => {
    for (const city of CITIES) {
      for (const date of ['2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18']) {
        expect(run(date, city).unlisted).toEqual({ people: 0, tours: [] });
      }
    }
  });

  it('accounts for every Faiz person NKERP brings to each city on 17 Dec', () => {
    // Independent count from the transport lists alone: arrivals for the city
    // plus transfers into it, Faiz people only.
    for (const city of CITIES) {
      const name = city.toUpperCase();
      const byTransport = new Map<string, number>();
      for (const a of arrivals['2026-12-17']) if (a.SubVenue === name && a.PaxRequiredAcc > 0) byTransport.set(a.TourReferenceNo, a.PaxRequiredAcc);
      for (const t of transfers['2026-12-17']) if (t.SubVenueTo === name && t.PaxRequiredAcc > 0) byTransport.set(t.TourReferenceNo, t.PaxRequiredAcc);

      const today = run('2026-12-17', city);
      const tomorrow = run('2026-12-18', city);
      const placed = new Set([
        ...allTours(today), ...today.safwan.tours.map((t) => t.tourNo),
        ...allTours(tomorrow), // a late landing reaches Faiz after midnight
      ]);
      for (const ref of byTransport.keys()) expect(placed, `${city} ${ref}`).toContain(ref.split('/').pop());
    }
  });

  it('reports a flight with Faiz people that the dashboard does not show as new', () => {
    // The dashboard already had the tour the night before, so the diff alone
    // would drop it; the arrivals list still brings it in today.
    const row = arrivals['2026-12-17'].find((a) => a.TourReferenceNo.endsWith('/3602'))!;
    const dash: Dashboard = { ...dashboards.najaf };
    const tour = dash['2026-12-17'].find((t) => t.TourId === row.TourId)!;
    dash['2026-12-16'] = [...dash['2026-12-16'], tour];
    const r = computeArrivals({ date: '2026-12-17', city: 'najaf', dashboard: dash, arrivals, transfers });
    expect(allTours(r)).not.toContain('3602');
    expect(r.unlisted).toEqual({
      people: 24,
      tours: [{ tourNo: '3602', group: 'FH UAE', faiz: 24, how: 'Najaf airport · FZ 221 · 3:05 PM' }],
    });
    expect(r.total).toBe(66 - 24);
  });

  it('reports a transfer with Faiz people that the dashboard does not hold at all', () => {
    const dash: Dashboard = {
      ...dashboards.karbala,
      '2026-12-17': dashboards.karbala['2026-12-17'].filter((t) => !t.TourReferenceNo.endsWith('/4499')),
    };
    const r = computeArrivals({ date: '2026-12-17', city: 'karbala', dashboard: dash, arrivals, transfers });
    expect(r.unlisted.tours).toEqual([{ tourNo: '4499', group: 'Saif', faiz: 4, how: 'From Najaf · leaves 8:00 AM' }]);
  });

  it('never reports hotel-only tours or tours bound for the other city', () => {
    const r = computeArrivals({ date: '2026-12-17', city: 'karbala', dashboard: { '2026-12-16': [], '2026-12-17': [], '2026-12-18': [] }, arrivals, transfers });
    const nos = r.unlisted.tours.map((t) => t.tourNo);
    expect(nos).toContain('3805'); // Faiz people, Karbala first
    expect(nos).not.toContain('4220'); // hotel only
    expect(nos).not.toContain('3602'); // Najaf first
    expect(nos).not.toContain('4044'); // leaves Karbala
  });
});

describe('late arrivals', () => {
  // A flight that lands late on D−1 reaches Faiz after midnight on D.
  const dash: Dashboard = {
    '2026-03-08': [],
    '2026-03-09': [],
    '2026-03-10': [{ TourId: 7, TourReferenceNo: 'NKERP/TOUR/2026/0007', OfficeName: 'Faiz E Husaini Kuwait', PaxRequiredCount: 6, PaxNotRequiredCount: 0 }],
    '2026-03-11': [{ TourId: 7, TourReferenceNo: 'NKERP/TOUR/2026/0007', OfficeName: 'Faiz E Husaini Kuwait', PaxRequiredCount: 6, PaxNotRequiredCount: 0 }],
    '2026-03-12': [{ TourId: 7, TourReferenceNo: 'NKERP/TOUR/2026/0007', OfficeName: 'Faiz E Husaini Kuwait', PaxRequiredCount: 6, PaxNotRequiredCount: 0 }],
  };
  const row: ArrivalRow = {
    TourId: 7, TourReferenceNo: 'NKERP/TOUR/2026/0007', OfficeName: 'Faiz E Husaini Kuwait', GroupLeaderName: 'L',
    NoOfPax: 6, PaxRequiredAcc: 6, PaxNotRequiredAcc: 0, SubVenue: 'KARBALA', ArrivalPort: 'Baghdad Airport',
    FlightCode: 'QR 458', ArrivalTimeWithTimeZone: '2026-03-10T22:30:00', Transport: true,
  };
  const input = { city: 'karbala' as const, dashboard: dash, arrivals: { '2026-03-10': [row] }, transfers: {} };

  it('moves the group to the day it reaches Faiz', () => {
    const same = computeArrivals({ ...input, date: '2026-03-10' });
    expect(same.groups).toEqual([]);
    expect(same.unlisted.people).toBe(0); // placed on the next day, so not flagged
    const next = computeArrivals({ ...input, date: '2026-03-11' });
    expect(next.groups.map((g) => [g.group, g.how, g.arrive])).toEqual([
      ['FH KUWAIT', 'Baghdad airport · QR 458 · Tue 10:30 PM', '~1:30–2:00 AM'],
    ]);
    expect(next.total).toBe(6);
  });
});

describe('missing transport', () => {
  it('still lists the tour, with a warning and no time', () => {
    const dash: Dashboard = {
      '2026-04-30': [],
      '2026-05-01': [],
      '2026-05-02': [{ TourId: 5, TourReferenceNo: 'NKERP/TOUR/2026/5555', OfficeName: 'Al Husain Tours And Travels', PaxRequiredCount: 3, PaxNotRequiredCount: 2 }],
      '2026-05-03': [],
    };
    const r = computeArrivals({ date: '2026-05-02', city: 'karbala', dashboard: dash, arrivals: {}, transfers: {} });
    expect(r.groups).toHaveLength(1);
    expect(r.groups[0]).toEqual(expect.objectContaining({
      group: 'Al Husain', people: 3, arrive: 'Not in NKERP transport', warning: 'Not in NKERP transport', start: null,
    }));
    expect(r.total).toBe(3);
  });
});

describe('time rules', () => {
  it('uses the editable settings', () => {
    const r = run('2026-12-17', 'karbala', parseRules('transfer:0:60:75'));
    expect(r.groups.find((g) => g.group === 'Saif')!.arrive).toBe('~9:00–9:15 AM');
  });

  it('still reads the older name for the drive between the cities', () => {
    expect(parseRules('najafsub:0:60:75').transfer).toEqual({ exit: 0, driveMin: 60, driveMax: 75 });
  });

  it('rejects bad settings and keeps the defaults', () => {
    expect(parseRules('baghdad:x:1:2;najaf:10:90:30;basra:1:2;nope:1:2:3')).toEqual(DEFAULT_RULES.karbala);
    expect(parseRules('basra:30:300:330').basra).toEqual({ exit: 30, driveMin: 300, driveMax: 330 });
  });

  it('keeps separate defaults for each city', () => {
    expect(parseRules(null, 'najaf')).toEqual(DEFAULT_RULES.najaf);
    expect(parseRules('najaf:30:20:40', 'najaf').najaf).toEqual({ exit: 30, driveMin: 20, driveMax: 40 });
    expect(parseRules('najaf:30:20:40', 'najaf').baghdad).toEqual(DEFAULT_RULES.najaf.baghdad);
  });

  it('applies the default offsets for each port', () => {
    const base = '2026-12-17T07:00:00';
    const one = (city: City, tourNo: string, group: string, port: string) => {
      const row = arrivals['2026-12-17'].find((a) => a.TourReferenceNo.endsWith(`/${tourNo}`))!;
      return computeArrivals({
        date: '2026-12-17', city, dashboard: dashboards[city], transfers: {},
        arrivals: { '2026-12-17': [{ ...row, ArrivalPort: port, ArrivalTimeWithTimeZone: base }] },
      }).groups.find((g) => g.group === group && g.tours.some((t) => t.tourNo === tourNo))!.arrive;
    };
    expect(one('karbala', '3805', 'FH KARACHI', 'Baghdad Airport')).toBe('~10:00–10:30 AM');
    expect(one('karbala', '3805', 'FH KARACHI', 'Najaf Airport')).toBe('~9:15–9:45 AM');
    expect(one('karbala', '3805', 'FH KARACHI', 'Basra Airport')).toBe('~1:30–2:00 PM');
    expect(one('najaf', '3602', 'FH UAE', 'Baghdad Airport')).toBe('~10:30–11:00 AM');
    expect(one('najaf', '3602', 'FH UAE', 'Najaf Airport')).toBe('~8:00–8:15 AM');
    expect(one('najaf', '3602', 'FH UAE', 'Basra Airport')).toBe('~12:30–1:00 PM');
  });
});

describe('ports and flights', () => {
  it('classifies ports, including NKERP’s Safwan spelling', () => {
    expect(classifyPort('Baghdad Airport')).toBe('baghdad');
    expect(classifyPort('Najaf Airport')).toBe('najaf');
    expect(classifyPort('Basra Airport')).toBe('basra');
    expect(classifyPort('Saffan')).toBe('safwan');
    expect(classifyPort('Arar')).toBe('unknown');
  });
  it('normalises flight codes', () => {
    expect(normaliseFlight('FZ 221 EVE')).toBe('FZ 221');
    expect(normaliseFlight('IA 432')).toBe('IA 432');
    expect(normaliseFlight('NA 7 AM')).toBeNull();
    expect(normaliseFlight('')).toBeNull();
  });
});
