// GET /v1/walk (api-contract §5) and the /v1/plan Transitous fallback (§4.7): router chain,
// cache + last-good, validation, the 1 req/s upstream guard, User-Agent, logs without coordinates.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiError, PlanResponse, WalkResponse } from '../../../shared/types';
import app from '../../../server/index';
import { logSink } from '../../../server/lib/log';
import { acquireUpstreamSlot, setGuardClock } from '../../../server/lib/upstream-guard';
import { json, mockUpstream, osrmRaw, plannerMeta, TEST_ENV, transitousRaw, valhallaRaw, walkMeta } from '../fixtures';
import { guardSleeps } from '../setup';

const lines: string[] = [];
const NOW = Date.parse(walkMeta('valhalla', 'provenca-pedrera').capturedAt);
const WALK = '/v1/walk?from=41.39282,2.15803&to=41.39492,2.1619&lang=es';
const WALK2 = '/v1/walk?from=41.3778,2.1458&to=41.375,2.149&lang=es';
const FT1 = '/v1/plan?from=41.37905,2.1396&to=41.40363,2.17436';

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

function routers(mock: ReturnType<typeof mockUpstream>): void {
  mock.valhalla = (url) => json(valhallaRaw(url.searchParams.get('json')!.includes('41.3778') ? 'espanya-hotel' : 'provenca-pedrera'));
  mock.osrm = (url) => json(osrmRaw(url.pathname.includes('41.377800') ? 'espanya-hotel' : 'provenca-pedrera'));
}

describe('GET /v1/walk', () => {
  it('Valhalla first: normalized WalkRoute, MISS then HIT, public 10 min Cache-Control, Routex User-Agent', async () => {
    const mock = mockUpstream();
    routers(mock);
    const res = await get(WALK);
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=600');
    expect(res.headers.get('X-Cache')).toBe('MISS');
    const body = (await res.json()) as WalkResponse;
    expect(body.source).toBe('valhalla');
    expect(body.data.steps[0].type).toBe('depart');
    expect(body.data.steps.at(-1)!.type).toBe('arrive');
    expect((await get(WALK)).headers.get('X-Cache')).toBe('HIT');
    expect(mock.calls.filter((u) => u.includes('valhalla1'))).toHaveLength(1);
    expect(mock.calls.some((u) => u.includes('routing.openstreetmap.de'))).toBe(false);
    expect(mock.agents.every((a) => a === 'Routex/test')).toBe(true);
  });

  it('Valhalla fails → OSRM foot (source osrm-foot)', async () => {
    const mock = mockUpstream();
    routers(mock);
    mock.valhalla = () => json({ error: 'down' }, 503);
    const body = (await (await get(WALK)).json()) as WalkResponse;
    expect(body.source).toBe('osrm-foot');
    expect(body.data.steps.length).toBeGreaterThan(2);
    const line = JSON.parse(lines.at(-1)!) as { providers: string[]; notes?: string[] };
    expect(line.providers.map((p) => p.split(':')[0])).toEqual(['valhalla', 'osrm-foot']);
    expect(line.notes).toContain('walk-fallback-osrm-foot');
  });

  it('both fail → 502; both time out → 504; after a success the 24 h last-good copy is served stale', async () => {
    const mock = mockUpstream();
    mock.valhalla = () => json({}, 500);
    mock.osrm = () => json({ code: 'NoRoute' }, 400);
    const res = await get(WALK);
    expect(res.status).toBe(502);
    expect(((await res.json()) as ApiError).error.code).toBe('UPSTREAM_ERROR');

    vi.setSystemTime(NOW + 31_000); // past the 30 s error marker
    const timeout = () => {
      throw new DOMException('aborted', 'AbortError');
    };
    mock.valhalla = timeout;
    mock.osrm = timeout;
    expect((await get(WALK)).status).toBe(504);

    vi.setSystemTime(NOW + 62_000);
    routers(mock);
    expect((await get(WALK)).status).toBe(200);
    vi.setSystemTime(NOW + 62_000 + 11 * 60_000); // fresh copy expired
    mock.valhalla = () => json({}, 500);
    mock.osrm = () => json({}, 500);
    const stale = await get(WALK);
    expect(stale.status).toBe(200);
    expect(stale.headers.get('X-Cache')).toBe('STALE');
    expect(((await stale.json()) as WalkResponse).stale).toBe(true);
  });

  it('WALK_ROUTERS=osrm-foot forces the fallback (local smoke test)', async () => {
    const mock = mockUpstream();
    routers(mock);
    expect(((await (await get(WALK)).json()) as WalkResponse).source).toBe('valhalla'); // cached by the default chain
    const before = mock.calls.length;
    const body = (await (await get(WALK, { ...TEST_ENV, WALK_ROUTERS: 'osrm-foot' })).json()) as WalkResponse;
    expect(body.source).toBe('osrm-foot'); // the forced chain has its own cache key
    expect(mock.calls.slice(before).some((u) => u.includes('valhalla1'))).toBe(false);
  });

  it('≤ 1 request/s per upstream: a second walk right away waits ~1 s for its Valhalla slot', async () => {
    const mock = mockUpstream();
    routers(mock);
    await get(WALK);
    await get(WALK2);
    expect(mock.calls.filter((u) => u.includes('valhalla1'))).toHaveLength(2);
    expect(guardSleeps).toHaveLength(1);
    expect(guardSleeps[0]).toBeGreaterThan(900);
    expect(guardSleeps[0]).toBeLessThanOrEqual(1000);
  });

  it('a Valhalla slot more than 2 s away skips straight to OSRM', async () => {
    const mock = mockUpstream();
    routers(mock);
    // Concurrent requests holding the next three slots (now, +1 s, +2 s): ours would wait 3 s.
    setGuardClock({ now: () => Date.now(), sleep: async () => {} });
    expect(await acquireUpstreamSlot('valhalla1.openstreetmap.de')).toBe(true);
    expect(await acquireUpstreamSlot('valhalla1.openstreetmap.de')).toBe(true);
    expect(await acquireUpstreamSlot('valhalla1.openstreetmap.de')).toBe(true);
    const body = (await (await get(WALK)).json()) as WalkResponse;
    expect(body.source).toBe('osrm-foot');
    expect(mock.calls.some((u) => u.includes('valhalla1'))).toBe(false);
    expect(JSON.parse(lines.at(-1)!).notes).toContain('valhalla-throttled');
  });

  it.each([
    ['', 'from'],
    ['?from=41.39282,2.15803', 'to'],
    ['?from=41.39282,2.15803&to=41.39283,2.15803', 'to'], // < 5 m
    ['?from=41.39282,2.15803&to=41.45,2.2', 'to'], // > 5 km
    ['?from=41.39282,2.15803&to=41.39492,2.1619&lang=ca', 'lang'],
  ])('400 for %s (%s)', async (query, param) => {
    const spy = vi.spyOn(globalThis, 'fetch');
    const res = await get(`/v1/walk${query}`);
    expect(res.status).toBe(400);
    expect(((await res.json()) as ApiError).error).toMatchObject({ code: 'BAD_REQUEST', param });
    expect(spy).not.toHaveBeenCalled();
  });

  it('logs never contain coordinates', async () => {
    routers(mockUpstream());
    await get(WALK);
    expect(lines.join('\n')).not.toMatch(/41\.39|2\.158/);
  });
});

describe('/v1/plan Transitous fallback (§4.7)', () => {
  beforeEach(() => {
    vi.setSystemTime(Date.parse(plannerMeta('ft1').requestTime));
  });

  it('TMB fails → Transitous answers: source transitous, TMB station codes, `transitous-call` logged', async () => {
    const mock = mockUpstream('ft1');
    mock.planner = () => json({ error: 'down' }, 500);
    mock.transitous = () => json(transitousRaw('ft1'));
    const res = await get(FT1);
    expect(res.status).toBe(200);
    const body = (await res.json()) as PlanResponse;
    expect(body.source).toBe('transitous');
    expect(body.data[0].planner).toBe('transitous');
    expect(body.data[0].legs.find((l) => l.mode === 'SUBWAY')).toMatchObject({ line: 'L5', from: { stationId: 'TMB:6660319', realtimeId: '518' } });
    const line = JSON.parse(lines.at(-1)!) as { providers: string[]; notes: string[] };
    // §4.6 step 5 applies to the fallback too: station exits are read (tmb-transit) and the
    // access walk's SUBWAY leg gets `entrance`, the egress walk's gets `exit` (no MOTIS station steps).
    expect(line.providers.map((p) => p.split(':')[0]).filter((p) => p !== 'tmb-transit')).toEqual(['tmb-planner', 'transitous']);
    expect(line.providers.some((p) => p.startsWith('tmb-transit'))).toBe(true);
    const subway = body.data[0].legs.filter((l) => l.mode === 'SUBWAY');
    expect(subway[0].entrance?.stationId).toBe(subway[0].from.stationId);
    expect(subway.at(-1)!.exit?.stationId).toBe(subway.at(-1)!.to.stationId);
    expect(line.notes).toEqual(expect.arrayContaining(['transitous-call', 'transitous-fallback-after-error']));
    expect(mock.agents.every((a) => a === 'Routex/test')).toBe(true);
    expect(lines.join('\n')).not.toMatch(/41\.37|2\.139/);
  });

  it('TMB "no path" → Transitous is asked; both empty → 200 []', async () => {
    const mock = mockUpstream('nopath');
    mock.transitous = () => json({ itineraries: [], direct: [] });
    const body = (await (await get(FT1)).json()) as PlanResponse;
    expect(body.data).toEqual([]);
    expect(mock.calls.some((u) => u.includes('transitous'))).toBe(true);
  });

  it('TMB ok → Transitous is never called', async () => {
    const mock = mockUpstream('ft1');
    const body = (await (await get(FT1)).json()) as PlanResponse;
    expect(body.source).toBe('tmb-planner');
    expect(mock.calls.some((u) => u.includes('transitous'))).toBe(false);
  });

  it('TMB quota (429) and Transitous down → 503; both down → 502', async () => {
    const mock = mockUpstream('ft1');
    mock.planner = () => json({}, 429);
    mock.transitous = () => json({}, 500);
    const quota = await get(FT1);
    expect(quota.status).toBe(503);
    expect(((await quota.json()) as ApiError).error.code).toBe('UPSTREAM_QUOTA');
    vi.setSystemTime(Date.now() + 31_000);
    mock.planner = () => json({}, 500);
    expect((await get(FT1)).status).toBe(502);
  });

  it('PLAN_PROVIDERS=transitous forces the fallback (local smoke test)', async () => {
    const mock = mockUpstream('ft1');
    mock.transitous = () => json(transitousRaw('ft1'));
    const body = (await (await get(FT1, { ...TEST_ENV, PLAN_PROVIDERS: 'transitous' })).json()) as PlanResponse;
    expect(body.source).toBe('transitous');
    expect(mock.calls.some((u) => u.includes('/planner/'))).toBe(false);
  });
});
