// FGC line inference (api-contract §6.2, architecture §9.5): ordered subsequence of the static
// patterns, end anchoring, the trip-id key with its per-snapshot guard, the D6 rule per station,
// and the slice-4 gate (≥ 90 % of the trips with an L-line candidate get a line).
import { describe, expect, it } from 'vitest';
import { fgcPatterns, stationIndex } from '../../../server/lib/data';
import { classOf, isOrderedSubsequence, linesForStation, matchPatterns, narrowByTripKey, parentOf, tripKeyOf, trustedTripKeys, type FgcPatternsFile } from '../../../server/lib/fgc-lines';
import { decodeFeed, sanitizeFeed, type FeedMessage, type StopTimeUpdate } from '../../../server/lib/gtfs-rt';
import { attributedShare, buildFgcSnapshot, coverageNote, fgcArrivals } from '../../../server/providers/fgc-gtfsrt';
import { fgcBytes } from '../realtime-fixtures';

const P = fgcPatterns.patterns;
const station = (id: string) => stationIndex.get(`FGC:${id}`);
const lines = (parents: string[]) => matchPatterns(parents, P).lines;

describe('stop-sequence matching', () => {
  it('maps platform stop ids to parent stations', () => {
    expect(parentOf('PR1', stationIndex)).toBe('PR');
    expect(parentOf('PC4', stationIndex)).toBe('PC');
    expect(parentOf('GR', stationIndex)).toBe('GR');
    expect(parentOf('ZZ7')).toBe('ZZ');
  });

  it('accepts ordered subsequences with gaps, never out of order', () => {
    expect(isOrderedSubsequence(['PC', 'GR', 'TB'], ['PC', 'PR', 'GR', 'PM', 'PD', 'EP', 'TB'])).toBe(true);
    expect(isOrderedSubsequence(['GR', 'PC'], ['PC', 'PR', 'GR'])).toBe(false);
    expect(isOrderedSubsequence([], ['PC'])).toBe(false);
  });

  it('L6 to Sarrià: the trip ends at SR, so S1/S2 (which run through SR) drop out', () => {
    expect(lines(['PC', 'PR', 'GR', 'SG', 'MN', 'BN', 'TT', 'SR'])).toEqual(['L6']);
    expect(lines(['BN', 'TT', 'SR'])).toEqual(['L6']);
  });

  it('L7 to Tibidabo', () => {
    expect(lines(['GR', 'PM', 'PD', 'EP', 'TB'])).toEqual(['L7']);
    expect(lines(['EP', 'TB'])).toEqual(['L7']);
  });

  it('L8 vs the S/R lines on the Llobregat line: an outbound trip ending at Molí Nou is L8', () => {
    expect(lines(['GO', 'SP', 'LH', 'AL', 'CO', 'BO', 'ML'])).toEqual(['L8']);
    const inbound = lines(['BO', 'CO', 'AL', 'LH', 'SP', 'GO', 'EU', 'IC', 'MG', 'PE']);
    expect(inbound).toContain('L8');
    expect(inbound.some((l) => /^[RS]/.test(l))).toBe(true);
    expect(classOf(inbound)).toBe('mixed');
    expect(linesForStation(inbound, station('GO'))).toEqual([]);
  });

  it('S/R-only trips are dropped', () => {
    const s8 = lines(['CR', 'QC', 'PA', 'SA', 'PL', 'MV', 'MC', 'ME']);
    expect(classOf(s8)).toBe('other');
    expect(linesForStation(s8, station('QC'))).toEqual([]);
  });

  it('trunk-only trips (Gràcia → Pl. Catalunya: L6, L7, S1, S2) are dropped: the client shows the schedule', () => {
    const trunk = lines(['GR', 'PR', 'PC']);
    expect(trunk.sort()).toEqual(['L6', 'L7', 'S1', 'S2']);
    expect(linesForStation(trunk, station('PR'))).toEqual([]);
  });

  it('D6: several candidates that are all v1 lines are accepted only where every one of them stops', () => {
    const sarria = lines(['SR']); // L6 ends at SR, L12 (Reina Elisenda → Sarrià) too
    expect(sarria.sort()).toEqual(['L12', 'L6']);
    expect(classOf(sarria)).toBe('v1-ambiguous');
    expect(linesForStation(sarria, station('SR')).sort()).toEqual(['L12', 'L6']);
    expect(linesForStation(sarria, station('GR'))).toEqual([]);
    expect(linesForStation(sarria, undefined)).toEqual([]);
  });

  it('without a trip-id key the trunk stays ambiguous (stop sequences alone)', () => {
    expect(narrowByTripKey(['L6', 'S1', 'S2'], undefined, {}, new Set())).toEqual(['L6', 'S1', 'S2']);
  });

  it('an unknown sequence matches nothing', () => {
    expect(lines(['TB', 'SR'])).toEqual([]);
    expect(classOf([])).toBe('unmatched');
  });
});

describe('trip-id key (static trips.txt ids)', () => {
  const table = fgcPatterns.tripKeys ?? {};

  it('is the first byte after the last |, lowercase', () => {
    expect(tripKeyOf('6c4bdae202747640fd55c10d40|6f2dc6e602')).toBe('6f');
    expect(tripKeyOf('625cdae20274310fba|622DC7EA00')).toBe('62');
    expect(tripKeyOf('no-pipe')).toBeUndefined();
    expect(tripKeyOf(undefined)).toBeUndefined();
  });

  it('the bundled table maps each FGC v1 line to its own keys', () => {
    expect(table['6f']).toEqual(['L6']);
    expect(table['6c']).toEqual(['L7']);
    expect(table['6a']).toEqual(['S1']);
    expect(table['68']).toEqual(['S2']);
    expect(table['62']).toEqual(['L8', 'L12']);
  });

  it('resolves inbound trunk trips: L6 / L7 / S1 toward Pl. Catalunya, L8 toward Pl. Espanya', () => {
    const all = new Set(Object.keys(table));
    const trunk = lines(['TT', 'BN', 'MN', 'SG', 'GR', 'PR', 'PC']);
    expect(trunk.sort()).toEqual(['L6', 'S1', 'S2']);
    expect(narrowByTripKey(trunk, '6f', table, all)).toEqual(['L6']);
    expect(narrowByTripKey(trunk, '6a', table, all)).toEqual(['S1']);
    expect(narrowByTripKey(lines(['GR', 'PR', 'PC']), '6c', table, all)).toEqual(['L7']);
    // 62 is L12 on the Barcelona–Vallès network and L8 on the Llobregat one: the stop sequence decides.
    const llobregat = lines(['BO', 'CO', 'AL', 'LH', 'SP', 'GO', 'EU', 'IC', 'MG', 'PE']);
    expect(narrowByTripKey(llobregat, '62', table, all)).toEqual(['L8']);
    expect(linesForStation(narrowByTripKey(llobregat, '62', table, all), station('GO'))).toEqual(['L8']);
  });

  it('a key that contradicts any stop sequence of the snapshot is ignored for the whole snapshot', () => {
    const fake = { '6f': ['S2'] };
    const trusted = trustedTripKeys(
      [
        { key: '6f', lines: ['L6'] }, // an outbound L6 trip ending at Sarrià: the table says S2 → broken
        { key: '6f', lines: ['L6', 'S1', 'S2'] },
      ],
      fake,
    );
    expect(trusted.has('6f')).toBe(false);
    expect(narrowByTripKey(['L6', 'S1', 'S2'], '6f', fake, trusted)).toEqual(['L6', 'S1', 'S2']);
  });

  it('an empty intersection keeps the stop-sequence candidates', () => {
    expect(narrowByTripKey(['L7'], '6a', table, new Set(['6a']))).toEqual(['L7']);
  });

  it('a feed under an unknown id scheme falls back to stop sequences and logs the ignored keys', () => {
    const feed = decodeFeed(fgcBytes('tripupdates-clean.pb'));
    const scrambled: FeedMessage = {
      ...feed,
      entities: feed.entities.map((e) => (e.tripUpdate ? { ...e, tripUpdate: { ...e.tripUpdate, trip: { ...e.tripUpdate.trip, tripId: `x|6a${e.id.length}` } } } : e)),
    };
    const value = buildFgcSnapshot(scrambled);
    expect(value.coverage.distrustedKeys).toBe(1);
    expect(value.coverage.byTripKey).toBe(0);
    expect(value.coverage.mixed).toBeGreaterThan(0);
    expect(coverageNote(value.coverage)).toMatch(/:x1$/);
  });
});

describe('slice-4 gate: ≥ 90 % of the recorded FGC L-line trips get a line', () => {
  const cases: Array<[string, Uint8Array]> = [
    ['tripupdates-clean.pb (21:04)', fgcBytes('tripupdates-clean.pb')],
    ['tripupdates-php-prefix.pb (13:33)', fgcBytes('tripupdates-php-prefix.pb')],
  ];

  it.each(cases)('%s', (_name, bytes) => {
    const sanitized = sanitizeFeed(bytes, Number.MAX_SAFE_INTEGER);
    expect(sanitized).not.toBeNull();
    const c = buildFgcSnapshot(sanitized!.feed).coverage;
    const withV1 = c.line + c.v1Ambiguous + c.mixed;
    expect(withV1).toBeGreaterThanOrEqual(15);
    expect(attributedShare(c)).toBeGreaterThanOrEqual(0.9);
    expect(c.byTripKey).toBeGreaterThan(0);
    expect(c.distrustedKeys).toBe(0);
  });

  it('stop sequences alone stay under the gate (why the trip-id key is needed)', () => {
    const noKeys: FgcPatternsFile = { ...fgcPatterns, tripKeys: {} };
    const c = buildFgcSnapshot(decodeFeed(fgcBytes('tripupdates-clean.pb')), noKeys).coverage;
    expect(attributedShare(c)).toBeLessThan(0.9);
  });
});

describe('snapshot from the recorded feed', () => {
  const value = buildFgcSnapshot(decodeFeed(fgcBytes('tripupdates-clean.pb')));

  it('records coverage stats that add up, as a fixed log token', () => {
    const c = value.coverage;
    expect(c.line + c.v1Ambiguous + c.mixed + c.other + c.unmatched).toBe(c.total);
    expect(c.total).toBeGreaterThan(40);
    expect(c.line).toBeGreaterThan(0);
    expect(coverageNote(c)).toMatch(/^fgc-coverage:\d+\+\d+\/\d+:k\d+$/);
  });

  it('keeps no trip ids, only stop ids, times, candidate lines and headsigns', () => {
    const text = JSON.stringify(value);
    expect(text).not.toMatch(/\|/);
    for (const trip of value.trips) for (const line of trip.lines) expect(typeof trip.heads[line]).toBe('string');
  });

  it('arrivals at Gràcia: FGC v1 lines only, headsigns from the static stations, platform kept', () => {
    const arrivals = fgcArrivals(value, 'GR');
    expect(arrivals.length).toBeGreaterThan(0);
    for (const a of arrivals) {
      expect(['L6', 'L7', 'L8', 'L12']).toContain(a.line);
      expect(a.platform).toMatch(/^GR\d$/);
      expect(a.realtime).toBe(true);
      expect(a.source).toBe('fgc-gtfsrt');
    }
    expect(arrivals.filter((a) => a.line === 'L6').every((a) => a.headsign === 'Sarrià' || a.headsign === 'Barcelona - Plaça Catalunya')).toBe(true);
    expect(arrivals.filter((a) => a.line === 'L7').every((a) => a.headsign === 'Av. Tibidabo' || a.headsign === 'Barcelona - Plaça Catalunya')).toBe(true);
    // Inbound trunk trains (resolved by the trip-id key) are published too.
    expect(arrivals.some((a) => a.line === 'L6' && a.headsign === 'Barcelona - Plaça Catalunya')).toBe(true);
  });

  it('a platform id narrows to that platform; a trip never departs from its own last stop', () => {
    const gr1 = fgcArrivals(value, 'GR1');
    expect(gr1.every((a) => a.platform === 'GR1')).toBe(true);
    const termini = fgcArrivals(value, 'TB');
    expect(termini.every((a) => a.headsign !== 'Av. Tibidabo')).toBe(true);
  });
});

describe('terminus rule: the trip’s last stop_time_update, not its last timed stop', () => {
  const T0 = 1_800_000_000;
  // An L6 trip Gràcia → Sarrià; Tres Torres (TT) is the stop before the terminus.
  const feedEnding = (terminus: StopTimeUpdate[]): FeedMessage => ({
    header: { gtfsRealtimeVersion: '1.0', timestamp: T0 },
    entities: [
      {
        id: 't1',
        tripUpdate: {
          trip: {},
          stopTimeUpdates: [
            { stopId: 'GR1', departure: { time: T0 + 60 } },
            { stopId: 'SG1', departure: { time: T0 + 180 } },
            { stopId: 'MN1', departure: { time: T0 + 300 } },
            { stopId: 'BN1', departure: { time: T0 + 420 } },
            { stopId: 'TT1', departure: { time: T0 + 540 } },
            ...terminus,
          ],
        },
      },
    ],
  });
  const at = (feed: FeedMessage, stop: string) => fgcArrivals(buildFgcSnapshot(feed), stop);

  it('a timed terminus: not an arrival, the stop before it is', () => {
    const feed = feedEnding([{ stopId: 'SR1', arrival: { time: T0 + 660 } }]);
    expect(at(feed, 'SR')).toEqual([]);
    expect(at(feed, 'TT').map((a) => [a.line, a.at])).toEqual([['L6', (T0 + 540) * 1000]]);
  });

  it.each([
    ['skipped', { stopId: 'SR1', scheduleRelationship: 1 }],
    ['delay-only', { stopId: 'SR1', arrival: { delay: 30 } }],
  ] as Array<[string, StopTimeUpdate]>)('a %s terminus update does not turn the stop before it into the terminus', (_name, terminus) => {
    const feed = feedEnding([terminus]);
    expect(at(feed, 'TT').map((a) => a.line)).toEqual(['L6']);
    expect(at(feed, 'SR')).toEqual([]);
  });
});
