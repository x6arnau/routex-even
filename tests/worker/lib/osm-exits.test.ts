// OSM exits for FGC stations (api-contract §7.1): the pure build transform on a small recorded
// Overpass answer (tests/fixtures/osm/overpass-sample.json, the build query's elements within
// 200 m of Gràcia, Les Tres Torres, Almeda and Pl. Catalunya), the bundled extract and the
// provider mapping.
import { describe, expect, it } from 'vitest';
import sample from '../../fixtures/osm/overpass-sample.json';
import { osmExitsFile, stationIndex } from '../../../server/lib/data';
import {
  buildOsmExits,
  compassPoint,
  coverageRegression,
  disambiguateNames,
  fgcStations,
  overpassProblem,
  stationsForEntrance,
  overpassQuery,
  serializeOsmExits,
  toStationExits,
  type OverpassResponse,
  type StationForExits,
} from '../../../server/lib/osm-exits';
import { fgcExits } from '../../../server/providers/fgc-exits';
import { osmExitsGolden, serializeGolden } from '../golden';

/** FGC stations of the recorded scenarios: their /exits answers are the fixture client's goldens. */
const SCENARIO_FGC = ['FGC:EP', 'FGC:GR', 'FGC:ML', 'FGC:PE', 'FGC:PR', 'FGC:RE', 'FGC:SR', 'FGC:TB', 'FGC:TT'] as const;

const ANSWER = sample as unknown as OverpassResponse;
const STATIONS = fgcStations(stationIndex.file);
const BUILT = '2026-12-05T00:00:00.000Z';

describe('build transform (scripts/data/build-osm-exits.ts)', () => {
  const file = buildOsmExits(ANSWER, STATIONS, BUILT);

  it('assigns railway entrances to the nearest FGC station and records the OSM date', () => {
    expect(Object.keys(file.byStation).sort()).toEqual(['FGC:AL', 'FGC:GR', 'FGC:PC', 'FGC:TT']);
    expect(file.meta).toMatchObject({ licence: 'ODbL-1.0', attribution: '© OpenStreetMap contributors', osmBase: ANSWER.osm3s?.timestamp_osm_base, builtAt: BUILT, stations: STATIONS.length });
    expect(file.meta.stationsWithExits).toBe(4);
    expect(file.meta.exits).toBe(Object.values(file.byStation).reduce((n, rows) => n + rows.length, 0));
  });

  it('names: the OSM name, told apart by side (never a number) when repeated; a compass point when there is none', () => {
    expect(file.byStation['FGC:AL'].map((r) => r.name)).toEqual(['E', 'W']);
    expect(file.byStation['FGC:GR'].map((r) => r.name)).toEqual(['Gal·la Placídia E', 'Gal·la Placídia W', 'Via Augusta - Marià Cubí']);
    for (const rows of Object.values(osmExitsFile.byStation)) {
      expect(new Set(rows.map((r) => r.name)).size).toBe(rows.length);
      for (const r of rows) expect(r.name, r.name).not.toMatch(/ \d+$/);
    }
    expect(compassPoint({ lat: 41.4, lon: 2.15 }, { lat: 41.401, lon: 2.151 })).toBe('NE');
    expect(compassPoint({ lat: 41.4, lon: 2.15 }, { lat: 41.399, lon: 2.15 })).toBe('S');
  });

  it('flags lifts (elevator tag or a street-level lift node within 20 m) and wheelchair access', () => {
    const gracia = file.byStation['FGC:GR'];
    expect(gracia.find((r) => r.id === 5308271841)).toMatchObject({ lift: true, wheelchair: true });
    expect(gracia.find((r) => r.id === 5485540667)?.lift).toBeUndefined();
    // Indoor / underground lifts are platform lifts, not a lift entrance.
    const indoorOnly: OverpassResponse = {
      elements: [
        { type: 'node', id: 1, lat: 41.4016, lon: 2.1529, tags: { railway: 'subway_entrance', name: 'Test' } },
        { type: 'node', id: 2, lat: 41.40161, lon: 2.15291, tags: { highway: 'elevator', indoor: 'yes' } },
      ],
    };
    const gr: StationForExits[] = [{ id: 'FGC:GR', name: 'Gràcia', location: { lat: 41.4016, lon: 2.153 } }];
    expect(buildOsmExits(indoorOnly, gr, BUILT).byStation['FGC:GR'][0].lift).toBeUndefined();
  });

  it('duplicate names: side from the group, then from the station, then a letter; unnamed doors: 16-wind', () => {
    const st = { lat: 41.4, lon: 2.15 };
    const rows = (pts: [string, number, number][]) => pts.map(([name, lat, lng], i) => ({ id: i + 1, name, lat, lng }));
    const pair = rows([['Via Augusta', 41.4001, 2.1501], ['Via Augusta', 41.3999, 2.1499], ['Rosari', 41.4, 2.151]]);
    disambiguateNames(pair, st);
    expect(pair.map((r) => r.name)).toEqual(['Via Augusta NE', 'Via Augusta SW', 'Rosari']);
    const same = rows([['X', 41.4001, 2.1501], ['X', 41.4001, 2.1501]]);
    disambiguateNames(same, st);
    expect(same.map((r) => r.name)).toEqual(['X A', 'X B']);
    const unnamed = rows([['NW', 41.4006, 2.1498], ['NW', 41.4002, 2.1494]]);
    disambiguateNames(unnamed, st);
    expect(unnamed.map((r) => r.name)).toEqual(['NNW', 'WNW']);
  });

  it('interchange complexes share accesses: Pl. Molina (L7) gets the doors nearer Sant Gervasi (L6)', () => {
    const pm: StationForExits = { id: 'FGC:PM', name: 'Pl. Molina', location: { lat: 41.401694, lon: 2.146755 } };
    const sg: StationForExits = { id: 'FGC:SG', name: 'Sant Gervasi', location: { lat: 41.401066, lon: 2.147134 } };
    const far: StationForExits = { id: 'FGC:XX', name: 'Far', location: { lat: 41.4025, lon: 2.1455 } }; // ~140 m
    const door = { lat: 41.4014856, lon: 2.1473794 }; // 'Plaça Molina-Balmes': 51 m from SG, 57 m from PM
    expect(stationsForEntrance(door, [pm, sg, far]).map((s) => s.id)).toEqual(['FGC:SG', 'FGC:PM']);
    expect(stationsForEntrance({ lat: 41.3, lon: 2.1 }, [pm, sg])).toEqual([]);
    expect(osmExitsFile.byStation['FGC:PM']?.length).toBeGreaterThan(0);
    expect(osmExitsFile.byStation['FGC:PM'].map((r) => r.name)).toContain('Plaça Molina-Balmes NW');
  });

  it('a lift entrance node does not make the stairs next to it a lift (nor a wheelchair=no door)', () => {
    const gr: StationForExits[] = [{ id: 'FGC:GR', name: 'Gràcia', location: { lat: 41.4016, lon: 2.153 } }];
    const answer: OverpassResponse = {
      elements: [
        { type: 'node', id: 1, lat: 41.4016, lon: 2.1529, tags: { railway: 'subway_entrance', name: 'Stairs', wheelchair: 'no' } },
        { type: 'node', id: 2, lat: 41.40161, lon: 2.15291, tags: { railway: 'subway_entrance', highway: 'elevator', name: 'Lift', wheelchair: 'yes' } },
        { type: 'node', id: 3, lat: 41.4019, lon: 2.1531, tags: { railway: 'subway_entrance', name: 'Ramp', wheelchair: 'yes' } },
        { type: 'node', id: 4, lat: 41.40191, lon: 2.15311, tags: { highway: 'elevator' } },
        { type: 'node', id: 5, lat: 41.4013, lon: 2.1533, tags: { railway: 'subway_entrance', name: 'Level', wheelchair: 'yes' } },
      ],
    };
    const rows = buildOsmExits(answer, gr, BUILT).byStation['FGC:GR'];
    expect(rows.find((r) => r.id === 1)?.lift).toBeUndefined();
    expect(rows.find((r) => r.id === 2)?.lift).toBe(true);
    expect(rows.find((r) => r.id === 3)?.lift).toBe(true); // a bare street lift node 1 m away
    // wheelchair=yes without a lift is step-free, not a lift: no `accessible` on the wire (no `(lift)` label).
    const level = toStationExits('FGC:GR', rows).find((e) => e.id === 'OSM:node/5');
    expect(level).toMatchObject({ kind: 'stairs' });
    expect(level?.accessible).toBeUndefined();
  });

  it('refuses an Overpass runtime error or an empty answer, and an extract that lost coverage', () => {
    expect(overpassProblem(ANSWER)).toBeUndefined();
    expect(overpassProblem({ ...ANSWER, remark: 'runtime error: Query timed out in "query" at line 3 after 181 seconds.' })).toMatch(/remark/);
    expect(overpassProblem({ elements: [] })).toMatch(/empty/);
    const meta = (stationsWithExits: number, v1With: number) => ({ ...osmExitsFile.meta, stationsWithExits, v1Stations: 24, v1StationsWithExits: v1With });
    expect(coverageRegression(meta(47, 22), meta(45, 21))).toBeUndefined();
    expect(coverageRegression(meta(47, 12), meta(45, 21))).toMatch(/v1 coverage 12\/24/);
    expect(coverageRegression(meta(30, 20), meta(45, 21))).toMatch(/fell from 45 to 30/);
    expect(coverageRegression(meta(30, 20))).toBeUndefined();
  });

  it('skips TMB-only entrances, far nodes, bare lifts and closed doors; rounds to 6 decimals', () => {
    const gr: StationForExits[] = [{ id: 'FGC:GR', name: 'Gràcia', location: { lat: 41.4016, lon: 2.153 } }];
    const answer: OverpassResponse = {
      elements: [
        { type: 'node', id: 10, lat: 41.40161234, lon: 2.15301234, tags: { railway: 'subway_entrance', operator: 'Transports Metropolitans de Barcelona' } },
        { type: 'node', id: 11, lat: 41.4016, lon: 2.1531, tags: { railway: 'subway_entrance', operator: 'TMB;FGC', name: 'Shared' } },
        { type: 'node', id: 12, lat: 41.41, lon: 2.153, tags: { railway: 'subway_entrance', name: 'Far' } },
        { type: 'node', id: 13, lat: 41.4017, lon: 2.153, tags: { highway: 'elevator' } },
        { type: 'node', id: 14, lat: 41.4015, lon: 2.153, tags: { entrance: 'emergency' } },
        { type: 'node', id: 15, lat: 41.40151234567, lon: 2.15291234567, tags: { entrance: 'main', 'addr:street': 'Carrer Gran' } },
        { type: 'node', id: 16, lat: 41.4016, lon: 2.1532, tags: { railway: 'train_station_entrance', name: 'Gràcia', ref: 'B', conveying: 'yes', wheelchair: 'limited' } },
      ],
    };
    const rows = buildOsmExits(answer, gr, BUILT).byStation['FGC:GR'];
    expect(rows.map((r) => r.id).sort()).toEqual([11, 15, 16]);
    expect(rows.find((r) => r.id === 15)).toEqual({ id: 15, name: 'Carrer Gran', lat: 41.401512, lng: 2.152912 });
    // A name that only repeats the station falls back to `ref`; conveying → escalator; limited → not accessible.
    expect(rows.find((r) => r.id === 16)).toMatchObject({ name: 'B', escalator: true, wheelchair: false });
  });

  it('serializes to JSON that parses back to the same file', () => {
    expect(JSON.parse(serializeOsmExits(file))).toEqual(file);
  });

  it('the query is ONE request covering every station (entrances, lifts, station buildings)', () => {
    const q = overpassQuery(STATIONS);
    expect(q.startsWith('[out:json]')).toBe(true);
    expect(q.match(/subway_entrance\|train_station_entrance/g)).toHaveLength(STATIONS.length);
    expect(q).toContain('node(w.halls)["entrance"]');
    expect(q.trim().endsWith('out body;')).toBe(true);
  });
});

describe('bundled extract (server/data/osm-exits.json)', () => {
  it('covers ≥ 80% of the FGC stations of v1 lines (L6, L7, L8, L12)', () => {
    const v1 = STATIONS.filter((s) => s.v1);
    const covered = v1.filter((s) => osmExitsFile.byStation[s.id]?.length);
    expect(v1.length).toBe(osmExitsFile.meta.v1Stations);
    expect(covered.length / v1.length).toBeGreaterThanOrEqual(0.8);
    // The FT3 stations the HUD scenarios walk through.
    for (const id of ['FGC:GR', 'FGC:TT', 'FGC:SR', 'FGC:PR', 'FGC:PC', 'FGC:PE']) expect(osmExitsFile.byStation[id]?.length, id).toBeGreaterThan(0);
  });

  it('only FGC stations of the index, compact rows with 6-decimal coordinates', () => {
    for (const [id, rows] of Object.entries(osmExitsFile.byStation)) {
      expect(stationIndex.get(id)?.agency, id).toBe('FGC');
      for (const r of rows) {
        expect(Object.keys(r).every((k) => ['id', 'name', 'lat', 'lng', 'wheelchair', 'lift', 'escalator'].includes(k))).toBe(true);
        expect(Math.round(r.lat * 1e6) / 1e6).toBe(r.lat);
        expect(r.name.length).toBeGreaterThan(0);
      }
    }
  });
});

describe('provider (server/providers/fgc-exits.ts)', () => {
  it('maps rows to StationExit (api-contract §7.1 OSM mapping)', () => {
    const exits = toStationExits('FGC:GR', [
      { id: 1, name: 'A', lat: 41.4, lng: 2.15, lift: true },
      { id: 2, name: 'B', lat: 41.4, lng: 2.15, escalator: true, wheelchair: false },
      { id: 3, name: 'C', lat: 41.4, lng: 2.15 },
      { id: 4, name: 'D', lat: 41.4, lng: 2.15, wheelchair: true },
      { id: 5, name: 'E', lat: 41.4, lng: 2.15, lift: true, wheelchair: false },
    ]);
    expect(exits).toEqual([
      { id: 'OSM:node/1', stationId: 'FGC:GR', name: 'A', location: { lat: 41.4, lon: 2.15 }, kind: 'elevator', accessible: true, source: 'OSM' },
      { id: 'OSM:node/2', stationId: 'FGC:GR', name: 'B', location: { lat: 41.4, lon: 2.15 }, kind: 'escalator', accessible: false, source: 'OSM' },
      { id: 'OSM:node/3', stationId: 'FGC:GR', name: 'C', location: { lat: 41.4, lon: 2.15 }, kind: 'stairs', source: 'OSM' },
      // wheelchair=yes alone: step-free, not a lift → no `accessible` (the HUD would say `(lift)`).
      { id: 'OSM:node/4', stationId: 'FGC:GR', name: 'D', location: { lat: 41.4, lon: 2.15 }, kind: 'stairs', source: 'OSM' },
      { id: 'OSM:node/5', stationId: 'FGC:GR', name: 'E', location: { lat: 41.4, lon: 2.15 }, kind: 'elevator', accessible: false, source: 'OSM' },
    ]);
  });

  it('answers the bundled exits with the OSM date; [] for a station OSM lacks', () => {
    const tt = fgcExits('FGC:TT');
    expect(tt.exits.length).toBe(osmExitsFile.byStation['FGC:TT'].length);
    expect(tt.sourceUpdatedAt).toBe(Date.parse(osmExitsFile.meta.osmBase ?? ''));
    expect(fgcExits('FGC:ZZ').exits).toEqual([]);
  });
});

describe('fixture goldens (tests/fixtures/expected/stations/FGC-*.exits.json)', () => {
  for (const id of SCENARIO_FGC) {
    it(id, async () => {
      await expect(serializeGolden(osmExitsGolden(id))).toMatchFileSnapshot(`../../fixtures/expected/stations/${id.replace(':', '-')}.exits.json`);
    });
  }
});
