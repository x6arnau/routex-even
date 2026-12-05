// Transitous fallback adapter (testing §3.1 "Transitous plan → Itinerary[]"; api-contract §4.5,
// §4.6, §9): recorded MOTIS answers → goldens, stop → StationId mapping, v1 filter, request.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { encodePolyline } from '../../../shared/polyline';
import { stationIndex } from '../../../server/lib/data';
import { UpstreamError } from '../../../server/lib/errors';
import {
  fetchTransitous,
  mapMotisItinerary,
  mapTransitousPlan,
  motisStopId,
  motisStopRef,
  transitousQuery,
  type MotisItinerary,
  type MotisLeg,
  type MotisPlanResponse,
} from '../../../server/providers/transitous';
import { json, TEST_ENV, transitLookup, transitousMeta, transitousRaw } from '../fixtures';
import { serializeGolden, transitousGolden } from '../golden';

const SETS = ['ft1', 'ft3-gracia'] as const;
const ctx = { index: stationIndex };

afterEach(() => {
  vi.restoreAllMocks();
});

describe('recorded Transitous plans → goldens (tests/fixtures/expected/plan/<set>.transitous.json)', () => {
  it.each(SETS)('%s', async (id) => {
    const golden = await transitousGolden(transitousRaw(id), transitLookup, Date.parse(transitousMeta(id).capturedAt), stationIndex);
    await expect(serializeGolden(golden)).toMatchFileSnapshot(`../../fixtures/expected/plan/${id}.transitous.json`);
  });

  it.each(SETS)('%s: v1 lines only, stations mapped, planner transitous, ≤ 3', async (id) => {
    const golden = await transitousGolden(transitousRaw(id), transitLookup, Date.parse(transitousMeta(id).capturedAt), stationIndex);
    expect(golden.source).toBe('transitous');
    expect(golden.data.length).toBeGreaterThan(0);
    expect(golden.data.length).toBeLessThanOrEqual(3);
    for (const it of golden.data) {
      expect(it.planner).toBe('transitous');
      expect(it.id).toMatch(/^it_[0-9a-f]{12}$/);
      expect(it.legs[0].from.name).toBe(''); // START → the client shows the chosen place
      expect(it.legs[it.legs.length - 1].to.name).toBe('');
      for (const leg of it.legs) {
        expect(['WALK', 'SUBWAY']).toContain(leg.mode);
        if (leg.mode !== 'SUBWAY') continue;
        expect(leg.from.stationId).toMatch(/^(TMB:\d+|FGC:[A-Z]{2})$/);
        expect(leg.to.stationId).toMatch(/^(TMB:\d+|FGC:[A-Z]{2})$/);
        expect(leg.from.realtimeId).toBeTruthy();
        expect(leg.steps).toBeUndefined();
      }
    }
  });

  it('ft1: TMB stop ids `1.518` map to TMB:6660319 with iMetro code 518 (L5 Sants → Sagrada Família)', async () => {
    const [it] = await mapTransitousPlan(transitousRaw('ft1') as MotisPlanResponse, ctx);
    const ride = it.legs.find((l) => l.mode === 'SUBWAY')!;
    expect(ride).toMatchObject({ line: 'L5', agency: 'TMB', from: { stationId: 'TMB:6660319', realtimeId: '518' }, to: { stationId: 'TMB:6660216', realtimeId: '523' } });
    expect(ride.intermediateStops?.map((s) => s.realtimeId)).toEqual(['519', '520', '521', '522']);
    expect(ride.intermediateStops?.every((s) => typeof s.at === 'number')).toBe(true);
  });

  it('ft3-gracia: FGC platform GR1 → FGC:GR, realtime GR1 (L6 to Sarrià)', async () => {
    const [it] = await mapTransitousPlan(transitousRaw('ft3-gracia') as MotisPlanResponse, ctx);
    const ride = it.legs.find((l) => l.mode === 'SUBWAY')!;
    expect(ride).toMatchObject({ line: 'L6', agency: 'FGC', headsign: 'Sarrià', from: { stationId: 'FGC:GR', realtimeId: 'GR1' }, to: { stationId: 'FGC:SR' } });
  });
});

describe('mapping rules', () => {
  const geom = encodePolyline([{ lat: 41.38, lon: 2.14 }, { lat: 41.39, lon: 2.15 }], 6);
  const leg = (patch: Partial<MotisLeg>): MotisLeg => ({
    mode: 'SUBWAY',
    from: { name: 'Sants Estació', stopId: 'es-tmb_1.518', lat: 41.3792, lon: 2.1404, vertexType: 'TRANSIT' },
    to: { name: 'Entença', stopId: 'es-tmb_1.519', lat: 41.3836, lon: 2.1466, vertexType: 'TRANSIT' },
    startTime: '2026-12-04T22:41:00Z',
    endTime: '2026-12-04T22:43:00Z',
    routeShortName: 'L5',
    agencyName: 'TMB',
    headsign: "Vall d'Hebron",
    legGeometry: { points: geom, precision: 6 },
    ...patch,
  });
  const itinerary = (legs: MotisLeg[]): MotisItinerary => ({ startTime: legs[0].startTime, endTime: legs[legs.length - 1].endTime, legs });

  it('strips the feed prefix up to the last `_`', () => {
    expect(motisStopId('es-Transporte-metropolitano-de-Barcelona-(Bus-y-Metro)_1.518')).toBe('1.518');
    expect(motisStopId('es-Ferrocarriles-de-la-Generalitat-de-Cataluña_GR1')).toBe('GR1');
    expect(motisStopId(undefined)).toBeUndefined();
  });

  it('drops itineraries with a bus / rail leg, a non-v1 line or the wrong operator', async () => {
    expect(await mapMotisItinerary(itinerary([leg({ mode: 'BUS', routeShortName: 'V7' })]), ctx)).toBeNull();
    expect(await mapMotisItinerary(itinerary([leg({ routeShortName: 'S1', agencyName: 'FGC' })]), ctx)).toBeNull();
    expect(await mapMotisItinerary(itinerary([leg({ routeShortName: 'L6', agencyName: 'TMB' })]), ctx)).toBeNull();
    expect(await mapMotisItinerary(itinerary([leg({})]), ctx)).toMatchObject({ summary: 'L5', planner: 'transitous', transfers: 0 });
  });

  it('a walk-only direct connection is not a fallback option', async () => {
    const walk: MotisLeg = { mode: 'WALK', from: { name: 'START', lat: 41.38, lon: 2.14 }, to: { name: 'END', lat: 41.39, lon: 2.15 }, startTime: '2026-12-04T22:41:00Z', endTime: '2026-12-04T22:51:00Z', distance: 900, legGeometry: { points: geom, precision: 6 } };
    expect(await mapMotisItinerary(itinerary([walk]), ctx)).toBeNull();
  });

  it('an unknown stop id falls back to the station name within 150 m', () => {
    const ref = motisStopRef({ name: 'Sants Estació', stopId: 'xx_unknown', lat: 41.3805, lon: 2.1405, vertexType: 'TRANSIT' }, ctx, 'L5');
    expect(ref.stationId).toBe('TMB:6660319');
    expect(ref.realtimeId).toBe('518');
  });

  it('precision 5 geometries are re-encoded at precision 6', async () => {
    const p5 = encodePolyline([{ lat: 41.38, lon: 2.14 }, { lat: 41.39, lon: 2.15 }], 5);
    const it = await mapMotisItinerary(itinerary([leg({ legGeometry: { points: p5, precision: 5 } })]), ctx);
    expect(it!.legs[0].geometry).toBe(geom);
  });

  it('garbage is malformed', async () => {
    await expect(mapTransitousPlan({} as MotisPlanResponse, ctx)).rejects.toBeInstanceOf(UpstreamError);
  });

  it('request: SUBWAY transit, WALK direct, ISO UTC time; Routex User-Agent', async () => {
    const q = transitousQuery({ from: { lat: 41.37905, lon: 2.1396 }, to: { lat: 41.40363, lon: 2.17436 }, time: Date.parse('2026-12-04T12:30:00Z'), arriveBy: false });
    expect(q).toBe('fromPlace=41.379050,2.139600&toPlace=41.403630,2.174360&time=2026-12-04T12%3A30%3A00Z&arriveBy=false&transitModes=SUBWAY&directModes=WALK');
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(json(transitousRaw('ft1')));
    await fetchTransitous({ from: { lat: 41.37905, lon: 2.1396 }, to: { lat: 41.40363, lon: 2.17436 }, time: Date.now(), arriveBy: false }, TEST_ENV);
    expect(String(spy.mock.calls[0][0])).toMatch(/^https:\/\/api\.transitous\.org\/api\/v6\/plan\?/);
    expect(new Headers((spy.mock.calls[0][1] as RequestInit).headers).get('User-Agent')).toBe('Routex/test');
  });
});
