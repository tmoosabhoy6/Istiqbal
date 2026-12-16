import { describe, expect, it } from 'vitest';
import {
  type ArrivalRow, type Dashboard, type TransferRow,
  DEFAULT_RULES, classifyPort, computeArrivals, matchTransport, newFaizTours, normaliseFlight, parseRules,
} from '../src/arrivals';
import fixture from './fixtures/nkerp-dec-2026.json';

const dashboard = fixture.dashboard as Dashboard;
const arrivals = fixture.arrivals as Record<string, ArrivalRow[]>;
const transfers = fixture.transfers as Record<string, TransferRow[]>;

const run = (date: string, rules = DEFAULT_RULES) => computeArrivals({ date, dashboard, arrivals, transfers, rules });
const tourNos = (date: string) => newFaizTours(dashboard, date).map((t) => t.TourReferenceNo.split('/').pop()).sort();

describe('dashboard diff', () => {
  it('finds the tours new at Faiz Karbala on 17 Dec', () => {
    expect(tourNos('2026-12-17')).toEqual(['2270', '2865', '2883', '3725', '3805', '4257', '4346', '4499']);
  });

  it('finds only FH KUWAIT 4407 on 16 Dec', () => {
    expect(tourNos('2026-12-16')).toEqual(['4407']);
  });

  it('uses Faiz people from the dashboard on the arrival day', () => {
    const t = newFaizTours(dashboard, '2026-12-17').find((x) => x.TourReferenceNo.endsWith('3805'))!;
    expect(t.PaxRequiredCount).toBe(10);
    expect(t.PaxNotRequiredCount).toBe(18);
  });

  it('ignores hotel-only tours even when NKERP shows them travelling to Karbala', () => {
    // 4220 (FH KARACHI) lands on the same flight as 3805 but has no Faiz people.
    expect(tourNos('2026-12-17')).not.toContain('4220');
  });

  it('returns nothing when the previous day is missing', () => {
    expect(newFaizTours(dashboard, '2026-12-14')).toEqual([]);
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

describe('matching', () => {
  it('matches a Karbala airport arrival on the same day', () => {
    const m = matchTransport(428791229, '2026-12-17', arrivals, transfers);
    expect(m.kind).toBe('arrival');
    if (m.kind === 'arrival') expect(m.row.FlightCode).toBe('IA 432');
  });

  it('matches a Najaf → Karbala transfer', () => {
    const m = matchTransport(428791691, '2026-12-17', arrivals, transfers); // 4257
    expect(m.kind).toBe('transfer');
  });

  it('never treats Karbala → Najaf as an arrival', () => {
    // 4044 FH UK leaves Karbala for Najaf on 17 Dec.
    expect(matchTransport(428791468, '2026-12-17', arrivals, transfers).kind).toBe('none');
  });

  it('looks one day back for a Karbala arrival row', () => {
    const arr = { '2026-12-16': [{ ...arrivals['2026-12-17'][2], TourId: 99 }] };
    const m = matchTransport(99, '2026-12-17', arr, {});
    expect(m.kind === 'arrival' && m.date).toBe('2026-12-16');
  });

  it('reports no match when NKERP has no transport row', () => {
    expect(matchTransport(12345, '2026-12-17', arrivals, transfers).kind).toBe('none');
  });
});

describe('17 Dec 2026 (real NKERP data)', () => {
  const r = run('2026-12-17');
  const summary = r.groups.map((g) => [g.people, g.group, g.how, g.arrive]);

  it('gives the expected list, in arrival order', () => {
    expect(summary).toEqual([
      [10, 'FH KARACHI', 'Baghdad airport · IA 432 · 7:00 AM', '~10:00–10:30 AM'],
      [10, 'FH KUWAIT', 'From Najaf · 11:00 AM', '~12:30–1:00 PM'],
      [4, 'Saif', 'From Najaf · 11:00 AM', '~12:30–1:00 PM'],
      [2, 'FH MUMBAI', 'From Najaf · 11:00 AM', '~12:30–1:00 PM'],
      [2, 'Rainbow', 'From Najaf · 11:00 AM', '~12:30–1:00 PM'],
      [20, 'FH MUMBAI', 'Baghdad airport · MS 637 · 3:05 PM', '~6:00–6:30 PM'],
    ]);
  });

  it('totals 48', () => {
    expect(r.total).toBe(48);
  });

  it('keeps tour details, with Faiz/hotel split and own transport', () => {
    const karachi = r.groups[0];
    expect(karachi.tours).toEqual([
      expect.objectContaining({ tourNo: '3805', faiz: 10, hotel: 18, flight: 'IA 432', nkerpTimeText: '7:00 AM', transport: true }),
    ]);
    const kuwait = r.groups[1];
    expect(kuwait.tours.map((t) => [t.tourNo, t.faiz, t.transport])).toEqual([
      ['4257', 7, true],
      ['4346', 3, false],
    ]);
    expect(kuwait.ownTransport).toBe(true);
    expect(r.groups[2].ownTransport).toBe(true); // Saif 4499
    expect(r.groups[5].tours[0]).toEqual(expect.objectContaining({ tourNo: '2270', faiz: 20, hotel: 28 }));
  });

  it('leaves out Safwan and reports it separately', () => {
    expect(r.safwan).toEqual({ people: 4, tours: [{ tourNo: '2865', group: 'FH KUWAIT', faiz: 4 }] });
    expect(r.groups.flatMap((g) => g.tours.map((t) => t.tourNo))).not.toContain('2865');
  });

  it('shows no group without Faiz people', () => {
    const names = r.groups.map((g) => g.group);
    for (const n of ['Burhani', 'Huseni', 'Oxford', 'Havra', 'Almas', 'Noori']) expect(names).not.toContain(n);
    expect(r.groups.flatMap((g) => g.tours.map((t) => t.tourNo))).not.toContain('4220');
    expect(r.groups.flatMap((g) => g.tours.map((t) => t.tourNo))).not.toContain('4480');
  });
});

describe('16 Dec 2026 (real NKERP data)', () => {
  const r = run('2026-12-16');
  it('has no Faiz arrivals', () => {
    expect(r.groups).toEqual([]);
    expect(r.total).toBe(0);
  });
  it('notes FH KUWAIT 4407 by Safwan', () => {
    expect(r.safwan.people).toBe(5);
    expect(r.safwan.tours.map((t) => t.tourNo)).toEqual(['4407']);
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
  const input = { dashboard: dash, arrivals: { '2026-03-10': [row] }, transfers: {} };

  it('moves the group to the day it reaches Faiz', () => {
    expect(computeArrivals({ ...input, date: '2026-03-10' }).groups).toEqual([]);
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
      '2026-05-01': [],
      '2026-05-02': [{ TourId: 5, TourReferenceNo: 'NKERP/TOUR/2026/5555', OfficeName: 'Al Husain Tours And Travels', PaxRequiredCount: 3, PaxNotRequiredCount: 2 }],
      '2026-05-03': [],
    };
    const r = computeArrivals({ date: '2026-05-02', dashboard: { ...dash, '2026-04-30': [] }, arrivals: {}, transfers: {} });
    expect(r.groups).toHaveLength(1);
    expect(r.groups[0]).toEqual(expect.objectContaining({
      group: 'Al Husain', people: 3, arrive: 'Not in NKERP transport', warning: 'Not in NKERP transport', start: null,
    }));
    expect(r.total).toBe(3);
  });
});

describe('time rules', () => {
  it('uses the editable settings', () => {
    const rules = parseRules('najafsub:0:60:75');
    const r = run('2026-12-17', rules);
    expect(r.groups.find((g) => g.group === 'Saif')!.arrive).toBe('~12:00–12:15 PM');
  });

  it('rejects bad settings and keeps the defaults', () => {
    expect(parseRules('baghdad:x:1:2;najaf:10:90:30;basra:1:2;nope:1:2:3')).toEqual(DEFAULT_RULES);
    expect(parseRules('basra:30:300:330').basra).toEqual({ exit: 30, driveMin: 300, driveMax: 330 });
  });

  it('applies the default offsets for each port', () => {
    const base = '2026-12-17T07:00:00';
    const mk = (port: string): ArrivalRow => ({ ...arrivals['2026-12-17'][2], ArrivalPort: port, ArrivalTimeWithTimeZone: base });
    const one = (port: string) => computeArrivals({
      date: '2026-12-17', dashboard, transfers: {},
      arrivals: { '2026-12-17': [mk(port)] },
    }).groups.find((g) => g.group === 'FH KARACHI')!.arrive;
    expect(one('Baghdad Airport')).toBe('~10:00–10:30 AM');
    expect(one('Najaf Airport')).toBe('~9:15–9:45 AM');
    expect(one('Basra Airport')).toBe('~1:30–2:00 PM');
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
