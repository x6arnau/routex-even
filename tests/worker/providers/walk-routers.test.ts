// Valhalla and OSRM foot adapters (testing §3.1; api-contract §5.4, §5.5): recorded FOSSGIS
// answers → WalkRoute goldens, the type / modifier tables, request shape, errors.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { decodePolyline, encodePolyline } from '../../../shared/polyline';
import { haversineM } from '../../../shared/geo';
import { UpstreamError } from '../../../server/lib/errors';
import { fetchOsrmFoot, mapOsrm, osrmType, osrmUrl, type OsrmResponse } from '../../../server/providers/osrm-foot';
import { fetchValhalla, mapValhalla, valhallaRequest, valhallaType, valhallaUrl, type ValhallaResponse } from '../../../server/providers/valhalla';
import { json, osrmRaw, TEST_ENV, valhallaRaw, WALK_SETS, walkMeta } from '../fixtures';
import { serializeGolden, walkGolden } from '../golden';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('recorded routes → goldens (tests/fixtures/expected/walk)', () => {
  it.each(WALK_SETS)('valhalla %s', async (id) => {
    const golden = walkGolden(valhallaRaw(id), 'valhalla', Date.parse(walkMeta('valhalla', id).capturedAt));
    await expect(serializeGolden(golden)).toMatchFileSnapshot(`../../fixtures/expected/walk/${id}.valhalla.json`);
  });

  it.each(WALK_SETS)('osrm-foot %s', async (id) => {
    const golden = walkGolden(osrmRaw(id), 'osrm-foot', Date.parse(walkMeta('osrm', id).capturedAt));
    await expect(serializeGolden(golden)).toMatchFileSnapshot(`../../fixtures/expected/walk/${id}.osrm-foot.json`);
  });

  it.each(WALK_SETS)('%s: invariants (polyline6 ends, depart … arrive, indices in range, no instruction-only streets)', (id) => {
    const meta = walkMeta('valhalla', id);
    for (const route of [mapValhalla(valhallaRaw(id) as ValhallaResponse), mapOsrm(osrmRaw(id) as OsrmResponse)]) {
      const pts = decodePolyline(route.geometry, 6);
      expect(haversineM(pts[0], meta.from)).toBeLessThan(40);
      expect(haversineM(pts[pts.length - 1], meta.to)).toBeLessThan(40);
      expect(route.steps[0].type).toBe('depart');
      expect(route.steps[route.steps.length - 1].type).toBe('arrive');
      for (const s of route.steps) {
        expect(s.geometryIndex).toBeGreaterThanOrEqual(0);
        expect(s.geometryIndex).toBeLessThan(pts.length);
        if (s.type === 'turn') expect(s.direction).toBeDefined();
        expect(s.street ?? '').not.toMatch(/^(sense nom|-?\d+)$/i);
      }
      expect(route.distanceM).toBeGreaterThan(0);
      expect(route.durationS).toBeGreaterThan(0);
    }
  });

  it('Valhalla keeps its instruction text (phone UI only); OSRM has none', () => {
    const v = mapValhalla(valhallaRaw('provenca-pedrera') as ValhallaResponse);
    expect(v.steps.some((s) => typeof s.instruction === 'string' && s.instruction.length > 0)).toBe(true);
    const o = mapOsrm(osrmRaw('provenca-pedrera') as OsrmResponse);
    expect(o.steps.every((s) => s.instruction === undefined)).toBe(true);
  });
});

describe('Valhalla mapping table (§5.4)', () => {
  const pts = decodePolyline(encodePolyline([{ lat: 41.39, lon: 2.16 }, { lat: 41.39, lon: 2.161 }, { lat: 41.391, lon: 2.161 }]), 6);
  it.each([
    [1, 'depart', undefined],
    [4, 'arrive', undefined],
    [8, 'continue', 'straight'],
    [9, 'turn', 'slight_right'],
    [10, 'turn', 'right'],
    [11, 'turn', 'sharp_right'],
    [12, 'turn', 'uturn'],
    [15, 'turn', 'left'],
    [16, 'turn', 'slight_left'],
    [23, 'continue', undefined],
    [24, 'continue', undefined],
    [39, 'elevator', undefined],
    [40, 'stairs', undefined],
    [41, 'stairs', undefined],
    [99, 'continue', undefined],
  ])('type %i → %s %s', (t, type, direction) => {
    expect(valhallaType(t, pts, 1)).toEqual({ type, ...(direction ? { direction } : {}) });
  });

  it('roundabouts take the direction from the bearing change (here a left turn)', () => {
    expect(valhallaType(26, pts, 1)).toEqual({ type: 'turn', direction: 'left' });
  });

  it('request: pedestrian costing, km units, language from lang, 6-decimal locations', () => {
    const p = { from: { lat: 41.3928211, lon: 2.1580344 }, to: { lat: 41.39492, lon: 2.1619 }, lang: 'en' as const };
    expect(valhallaRequest(p)).toEqual({
      locations: [{ lat: 41.392821, lon: 2.158034 }, { lat: 41.39492, lon: 2.1619 }],
      costing: 'pedestrian',
      directions_options: { units: 'kilometers', language: 'en-US' },
    });
    expect(valhallaRequest({ ...p, lang: 'es' }).directions_options).toMatchObject({ language: 'es-ES' });
    expect(valhallaUrl(p)).toMatch(/^https:\/\/valhalla1\.openstreetmap\.de\/route\?json=%7B/);
  });

  it('garbage or a shape outside Catalunya → malformed', () => {
    expect(() => mapValhalla({})).toThrow(UpstreamError);
    const far = encodePolyline([{ lat: 48.85, lon: 2.35 }, { lat: 48.86, lon: 2.35 }], 6);
    expect(() => mapValhalla({ trip: { legs: [{ shape: far, maneuvers: [] }] } })).toThrow(/malformed/);
  });

  it('a 400 "no route" answer is an upstream failure (the route then tries OSRM)', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(json({ error_code: 442, error: 'No path could be found for input' }, 400));
    await expect(fetchValhalla({ from: { lat: 41.39, lon: 2.16 }, to: { lat: 41.4, lon: 2.17 }, lang: 'es' }, TEST_ENV)).rejects.toMatchObject({ provider: 'valhalla', kind: 'http' });
  });

  it('sends the Routex User-Agent', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(json(valhallaRaw('provenca-pedrera')));
    await fetchValhalla({ from: { lat: 41.39282, lon: 2.15803 }, to: { lat: 41.39492, lon: 2.1619 }, lang: 'es' }, TEST_ENV);
    const init = spy.mock.calls[0][1] as RequestInit;
    expect(new Headers(init.headers).get('User-Agent')).toBe('Routex/test');
  });
});

describe('OSRM mapping table (§5.4)', () => {
  it.each([
    ['depart', undefined, 'depart', undefined],
    ['arrive', 'left', 'arrive', undefined],
    ['turn', 'slight right', 'turn', 'slight_right'],
    ['end of road', 'left', 'turn', 'left'],
    ['fork', 'sharp left', 'turn', 'sharp_left'],
    ['roundabout', 'right', 'turn', 'right'],
    ['turn', 'uturn', 'turn', 'uturn'],
    ['continue', 'straight', 'continue', 'straight'],
    ['new name', 'straight', 'continue', 'straight'],
    ['new name', 'left', 'turn', 'left'],
    ['merge', 'slight left', 'turn', 'slight_left'],
    ['notification', 'right', 'continue', undefined],
  ])('%s / %s → %s %s', (type, modifier, out, direction) => {
    expect(osrmType(type, modifier)).toEqual({ type: out, ...(direction ? { direction } : {}) });
  });

  it('URL puts lon,lat in the path and asks for polyline6 steps', () => {
    expect(osrmUrl({ from: { lat: 41.39282, lon: 2.15803 }, to: { lat: 41.39492, lon: 2.1619 } })).toBe(
      'https://routing.openstreetmap.de/routed-foot/route/v1/foot/2.158030,41.392820;2.161900,41.394920?overview=full&geometries=polyline6&steps=true',
    );
  });

  it('NoRoute and garbage are failures', async () => {
    expect(() => mapOsrm({ code: 'NoRoute', routes: [] })).toThrow(UpstreamError);
    expect(() => mapOsrm({})).toThrow(/malformed/);
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(json({ code: 'InvalidQuery' }, 400));
    await expect(fetchOsrmFoot({ from: { lat: 41.39, lon: 2.16 }, to: { lat: 41.4, lon: 2.17 }, lang: 'es' }, TEST_ENV)).rejects.toMatchObject({ provider: 'osrm-foot', kind: 'http' });
  });
});
