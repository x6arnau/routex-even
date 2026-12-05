// GET /v1/geocode/poi (api-contract §8.2): Photon mapping and filters on a recorded answer,
// validation 400s, the 24 h cache keyed by the normalized text (negative cache for empty
// answers), the 7 d last-good copy, the 1 req/s guard, User-Agent, and logs without the query.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiError, PoiResponse } from '../../../shared/types';
import app from '../../../server/index';
import { logSink } from '../../../server/lib/log';
import { acquireUpstreamSlot, setGuardClock } from '../../../server/lib/upstream-guard';
import { mapPhoton, photonKind, photonUrl, POI_MAX_RESULTS } from '../../../server/providers/photon';
import { normalizePoiQuery } from '../../../server/routes/geocode';
import { json, mockUpstream, photonRaw, TEST_ENV } from '../fixtures';
import { guardSleeps } from '../setup';

const lines: string[] = [];
const NOW = Date.parse('2026-12-05T05:20:00+01:00');
const POI = '/v1/geocode/poi?q=sagrada%20familia&lat=41.39&lon=2.17';

beforeEach(() => {
  lines.length = 0;
  vi.spyOn(logSink, 'write').mockImplementation((line) => {
    lines.push(line);
  });
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const get = (path: string, env = TEST_ENV) => app.request(path, {}, env);

describe('Photon mapping (server/providers/photon.ts)', () => {
  it('maps the recorded answer: stations first-class, no stop nodes or defibrillators, same-name twins merged', () => {
    const places = mapPhoton(photonRaw('sagrada-familia') as never, { lat: 41.39, lon: 2.17 });
    expect(places.length).toBeGreaterThan(3);
    expect(places.length).toBeLessThanOrEqual(POI_MAX_RESULTS);
    for (const p of places) {
      expect(p.source).toBe('photon');
      expect(p.id).toMatch(/^photon:[NWR]\d+$/);
      expect(p.category).not.toMatch(/^emergency=|^railway=stop$/);
      expect(p.distanceM).toBeGreaterThanOrEqual(0);
    }
    const basilica = places.find((p) => p.name === 'Basílica de la Sagrada Família');
    expect(basilica).toMatchObject({ kind: 'poi', category: 'amenity=place_of_worship', municipality: 'Barcelona', label: 'Basílica de la Sagrada Família, Barcelona' });
    // The metro station node and its stop/defibrillator nodes share a name within 50 m: one station entry.
    const stations = places.filter((p) => p.name === 'Sagrada Família');
    expect(stations).toHaveLength(1);
    expect(stations[0]).toMatchObject({ kind: 'station', category: 'railway=station' });
  });

  it('kinds and URL (lang=default, Catalunya bbox, bias to 2 decimals)', () => {
    expect(photonKind({ osm_key: 'railway', osm_value: 'subway_entrance', name: 'x' })).toBe('station');
    expect(photonKind({ osm_key: 'place', osm_value: 'house', housenumber: '12' })).toBe('address');
    expect(photonKind({ osm_key: 'tourism', osm_value: 'museum', name: 'MNAC' })).toBe('poi');
    const url = new URL(photonUrl({ q: 'mnac', near: { lat: 41.38712, lon: 2.16998 } }));
    expect(url.hostname).toBe('photon.komoot.io');
    expect(url.searchParams.get('lang')).toBe('default');
    expect(url.searchParams.get('bbox')).toBe('0.15,40.5,3.35,42.9');
    expect(url.searchParams.get('lat')).toBe('41.39');
    expect(url.searchParams.get('lon')).toBe('2.17');
  });

  it('drops places outside Catalunya and features without coordinates or a name', () => {
    const out = mapPhoton({
      features: [
        { geometry: { coordinates: [-3.7, 40.4] }, properties: { osm_type: 'N', osm_id: 1, osm_key: 'tourism', osm_value: 'museum', name: 'Prado' } },
        { properties: { osm_type: 'N', osm_id: 2, name: 'No geometry' } },
        { geometry: { coordinates: [2.17, 41.39] }, properties: { osm_type: 'N', osm_id: 3, osm_key: 'shop', osm_value: 'bakery' } },
        { geometry: { coordinates: [2.17, 41.39] }, properties: { osm_type: 'W', osm_id: 4, osm_key: 'railway', osm_value: 'construction', name: 'Future' } },
        { geometry: { coordinates: [2.17, 41.39] }, properties: { osm_type: 'N', osm_id: 5, osm_key: 'place', osm_value: 'house', street: 'Carrer de Mallorca', housenumber: '401', city: 'Barcelona' } },
      ],
    });
    expect(out.map((p) => p.id)).toEqual(['photon:N5']);
    expect(out[0]).toMatchObject({ name: 'Carrer de Mallorca 401', kind: 'address' });
  });

  it('normalizes the cache-key text', () => {
    expect(normalizePoiQuery('  Sagrada   FAMÍLIA ')).toBe('sagrada família');
    expect(normalizePoiQuery('Sagrada Família')).toBe(normalizePoiQuery('sagrada família'));
  });
});

describe('GET /v1/geocode/poi', () => {
  it('returns photon places, MISS then HIT for an equivalent query, 24 h Cache-Control, Routex User-Agent', async () => {
    const mock = mockUpstream();
    mock.photon = () => json(photonRaw('sagrada-familia'));
    const res = await get(POI);
    expect(res.status).toBe(200);
    expect(res.headers.get('X-Cache')).toBe('MISS');
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=86400');
    const body = (await res.json()) as PoiResponse;
    expect(body.source).toBe('photon');
    expect(body.data.some((p) => p.name === 'Basílica de la Sagrada Família')).toBe(true);
    // Same text after normalization, same 0.01° bias: one upstream call.
    const again = await get('/v1/geocode/poi?q=%20Sagrada%20%20Familia&lat=41.391&lon=2.168');
    expect(again.headers.get('X-Cache')).toBe('HIT');
    expect(mock.calls.filter((u) => u.includes('photon.komoot.io'))).toHaveLength(1);
    expect(mock.agents[0]).toBe('Routex/test');
    const upstream = new URL(mock.calls[0]);
    expect(upstream.searchParams.get('q')).toBe('sagrada familia');
  });

  it('works without a bias point (no lat/lon sent upstream, no distanceM)', async () => {
    const mock = mockUpstream();
    mock.photon = () => json(photonRaw('sagrada-familia'));
    const res = await get('/v1/geocode/poi?q=sagrada');
    expect(res.status).toBe(200);
    const body = (await res.json()) as PoiResponse;
    expect(body.data[0].distanceM).toBeUndefined();
    const upstream = new URL(mock.calls[0]);
    expect(upstream.searchParams.has('lat')).toBe(false);
  });

  it.each([
    ['/v1/geocode/poi', 'q'],
    ['/v1/geocode/poi?q=a', 'q'],
    [`/v1/geocode/poi?q=${'x'.repeat(101)}`, 'q'],
    ['/v1/geocode/poi?q=mnac&lat=41.39', 'lon'],
    ['/v1/geocode/poi?q=mnac&lon=2.17', 'lat'],
    ['/v1/geocode/poi?q=mnac&lat=abc&lon=2.17', 'lat'],
  ])('%s → 400 (param %s), no upstream call', async (path, param) => {
    const mock = mockUpstream();
    const res = await get(path);
    expect(res.status).toBe(400);
    const body = (await res.json()) as ApiError;
    expect(body.error.code).toBe('BAD_REQUEST');
    expect(body.error.param).toBe(param);
    expect(mock.calls).toHaveLength(0);
  });

  it('a bias outside Catalunya → 400 OUT_OF_AREA', async () => {
    mockUpstream();
    const res = await get('/v1/geocode/poi?q=prado&lat=40.41&lon=-3.69');
    expect(res.status).toBe(400);
    expect(((await res.json()) as ApiError).error.code).toBe('OUT_OF_AREA');
  });

  it('an empty answer is cached too (negative cache)', async () => {
    const mock = mockUpstream();
    mock.photon = () => json({ type: 'FeatureCollection', features: [] });
    expect(((await (await get('/v1/geocode/poi?q=zzzqqq')).json()) as PoiResponse).data).toEqual([]);
    expect((await get('/v1/geocode/poi?q=zzzqqq')).headers.get('X-Cache')).toBe('HIT');
    expect(mock.calls).toHaveLength(1);
  });

  it('Photon down: 502 without a copy; the last-good copy (stale) once the fresh one expired', async () => {
    const mock = mockUpstream();
    mock.photon = () => json({ message: 'down' }, 500);
    const fail = await get('/v1/geocode/poi?q=mnac');
    expect(fail.status).toBe(502);
    expect(((await fail.json()) as ApiError).error.code).toBe('UPSTREAM_ERROR');

    mock.photon = () => json(photonRaw('sagrada-familia'));
    expect((await get(POI)).status).toBe(200);
    vi.setSystemTime(NOW + 25 * 3600_000); // fresh (24 h) expired, last-good (7 d) kept
    mock.photon = () => json({ message: 'down' }, 503);
    const stale = await get(POI);
    expect(stale.status).toBe(200);
    expect(stale.headers.get('X-Cache')).toBe('STALE');
    expect(((await stale.json()) as PoiResponse).stale).toBe(true);
  });

  it('respects the 1 req/s Photon slot: waits ≤ 1 s, else 503 UPSTREAM_QUOTA without an error marker', async () => {
    const mock = mockUpstream();
    mock.photon = () => json(photonRaw('sagrada-familia'));
    expect((await get('/v1/geocode/poi?q=one')).status).toBe(200);
    expect((await get('/v1/geocode/poi?q=two')).status).toBe(200);
    expect(guardSleeps.at(-1)).toBeGreaterThan(0);
    expect(guardSleeps.at(-1)).toBeLessThanOrEqual(1000);
    // Concurrent requests holding the next slots (a clock that does not move): ours would wait > 1 s.
    setGuardClock({ now: () => Date.now(), sleep: async () => {} });
    expect(await acquireUpstreamSlot('photon.komoot.io', { maxWaitMs: 10_000 })).toBe(true);
    expect(await acquireUpstreamSlot('photon.komoot.io', { maxWaitMs: 10_000 })).toBe(true);
    expect(await acquireUpstreamSlot('photon.komoot.io', { maxWaitMs: 10_000 })).toBe(true);
    const busy = await get('/v1/geocode/poi?q=three');
    expect(busy.status).toBe(503);
    expect(((await busy.json()) as ApiError).error).toMatchObject({ code: 'UPSTREAM_QUOTA', retryAfterS: 2 });
    expect(lines.some((l) => l.includes('photon-throttled'))).toBe(true);
  });

  it('logs the route and provider status, never the query text or the bias point', async () => {
    const mock = mockUpstream();
    mock.photon = () => json(photonRaw('sagrada-familia'));
    await get(POI);
    const log = lines.join('\n');
    expect(log).toContain('/v1/geocode/poi');
    expect(log).toContain('photon');
    expect(log).not.toMatch(/sagrada/i);
    expect(log).not.toContain('41.39');
    expect(log).not.toContain('2.17');
  });

  it('rate limit: 30 requests per minute per IP (poi bucket)', async () => {
    const mock = mockUpstream();
    mock.photon = () => json(photonRaw('sagrada-familia'));
    let last = 200;
    for (let i = 0; i < 31; i++) last = (await app.request(POI, { headers: { 'CF-Connecting-IP': '203.0.113.9' } }, TEST_ENV)).status;
    expect(last).toBe(429);
  });
});
