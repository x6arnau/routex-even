import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiError, ExitsResponse, HealthResponse, PlanResponse, TransfersResponse } from '../../../shared/types';
import app from '../../../server/index';
import { resetMemoryCache } from '../../../server/lib/cache';
import { osmExitsFile, stationIndex } from '../../../server/lib/data';
import { logSink } from '../../../server/lib/log';
import { json, mockUpstream, plannerMeta, plannerRaw, TEST_ENV } from '../fixtures';
import { cacheStore } from '../setup';

const lines: string[] = [];
const NOW = Date.parse(plannerMeta('ft1').requestTime);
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

function expectNoSecrets(...texts: string[]): void {
  for (const t of texts) {
    expect(t).not.toContain(TEST_ENV.TMB_APP_ID!);
    expect(t).not.toContain(TEST_ENV.TMB_APP_KEY!);
    expect(t).not.toMatch(/app_key=|app_id=|requestParameters/);
  }
}

describe('GET /v1/health', () => {
  it('reports ok, api and build without upstream calls', async () => {
    const spy = vi.spyOn(globalThis, 'fetch');
    const res = await get('/v1/health');
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const body = (await res.json()) as HealthResponse;
    expect(body).toEqual({ data: { ok: true, api: 'v1', build: 'test-build' }, source: 'worker', fetchedAt: NOW });
    expect(spy).not.toHaveBeenCalled();
  });

  it('404s unknown paths with an ApiError', async () => {
    for (const path of ['/', '/v1', '/v1/nope', '/v2/plan']) {
      const res = await get(path);
      expect(res.status).toBe(404);
      expect(((await res.json()) as ApiError).error.code).toBe('NOT_FOUND');
    }
  });
});

describe('GET /v1/plan', () => {
  it('returns ≤ 3 normalized itineraries, MISS then HIT, no-store', async () => {
    const mock = mockUpstream('ft1');
    const res = await get(FT1);
    expect(res.status).toBe(200);
    expect(res.headers.get('X-Cache')).toBe('MISS');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const text = await res.text();
    const body = JSON.parse(text) as PlanResponse;
    expect(body.source).toBe('tmb-planner');
    expect(body.fetchedAt).toBe(NOW);
    expect(body.data[0].summary).toBe('L5');
    expect(body.data[0].legs[1].exit?.name).toBe('Mallorca - Marina');
    expectNoSecrets(text, ...lines);

    const plannerCalls = mock.calls.filter((u) => u.includes('/planner/'));
    expect(plannerCalls).toHaveLength(1);
    expect(plannerCalls[0]).toContain('mode=SUBWAY,WALK');
    const again = await get(FT1);
    expect(again.headers.get('X-Cache')).toBe('HIT');
    expect(mock.calls.filter((u) => u.includes('/planner/'))).toHaveLength(1);
  });

  it('logs route, providers, cache and status, never coordinates', async () => {
    mockUpstream('ft1');
    await get(FT1);
    const line = JSON.parse(lines[lines.length - 1]) as { route: string; status: number; cache: string; providers: string[] };
    expect(line).toMatchObject({ route: '/v1/plan', status: 200, cache: 'MISS' });
    expect(line.providers.some((p) => p.startsWith('tmb-planner:200:'))).toBe(true);
    expect(lines.join('\n')).not.toMatch(/41\.37|2\.139/);
  });

  it('answers a recorded "no path" with 200 [] and caches it briefly', async () => {
    const mock = mockUpstream('nopath');
    const res = await get(FT1);
    expect(res.status).toBe(200);
    expect(((await res.json()) as PlanResponse).data).toEqual([]);
    expect((await get(FT1)).headers.get('X-Cache')).toBe('HIT');
    vi.setSystemTime(NOW + 61_000);
    expect((await get(FT1)).headers.get('X-Cache')).toBe('MISS');
    expect(mock.calls.filter((u) => u.includes('/planner/'))).toHaveLength(2);
  });

  it.each([
    ['', 'from', 'BAD_REQUEST'],
    ['?from=41.37905,2.1396', 'to', 'BAD_REQUEST'],
    ['?from=abc&to=41.40363,2.17436', 'from', 'BAD_REQUEST'],
    ['?from=40.4168,-3.7038&to=41.40363,2.17436', 'from', 'OUT_OF_AREA'],
    ['?from=41.37905,2.1396&to=48.8566,2.3522', 'to', 'OUT_OF_AREA'],
    ['?from=41.37905,2.1396&to=41.37906,2.1396', 'to', 'BAD_REQUEST'],
    ['?from=41.37905,2.1396&to=41.40363,2.17436&time=2026-12-04T20:05:00', 'time', 'BAD_REQUEST'],
    ['?from=41.37905,2.1396&to=41.40363,2.17436&arriveBy=yes', 'arriveBy', 'BAD_REQUEST'],
  ])('400 for %s (%s)', async (query, param, code) => {
    const spy = vi.spyOn(globalThis, 'fetch');
    const res = await get(`/v1/plan${query}`);
    expect(res.status).toBe(400);
    const body = (await res.json()) as ApiError;
    expect(body).toMatchObject({ status: 400, error: { code, param } });
    expect(spy).not.toHaveBeenCalled();
  });

  it('accepts a time with an explicit offset', async () => {
    mockUpstream('ft1');
    const iso = new Date(NOW + 60_000).toISOString();
    expect((await get(`${FT1}&time=${encodeURIComponent(iso)}`)).status).toBe(200);
  });

  it.each([
    [500, 502, 'UPSTREAM_ERROR'],
    [403, 502, 'UPSTREAM_ERROR'],
    [401, 502, 'UPSTREAM_ERROR'],
    [429, 503, 'UPSTREAM_QUOTA'],
  ])('maps a TMB %s to %s %s, never echoing keys', async (upstream, status, code) => {
    const mock = mockUpstream('ft1');
    mock.planner = () => new Response(`echo app_key=${TEST_ENV.TMB_APP_KEY}`, { status: upstream });
    const res = await get(FT1);
    expect(res.status).toBe(status);
    const text = await res.text();
    expect((JSON.parse(text) as ApiError).error.code).toBe(code);
    expectNoSecrets(text, ...lines, ...[...res.headers.values()]);
  });

  it('maps a TMB timeout (and a Transitous timeout) to 504 and never serves a stale plan', async () => {
    const mock = mockUpstream('ft1');
    await get(FT1); // cached plan
    vi.setSystemTime(NOW + 61_000); // expired
    mock.planner = () => {
      throw new DOMException('aborted', 'AbortError');
    };
    mock.transitous = () => {
      throw new DOMException('aborted', 'AbortError');
    };
    const res = await get(FT1);
    expect(res.status).toBe(504);
    expect(((await res.json()) as ApiError).error.code).toBe('UPSTREAM_TIMEOUT');
  });

  it('maps a malformed TMB answer to 502', async () => {
    const mock = mockUpstream('ft1');
    mock.planner = () => json({ error: { message: 'SYSTEM_ERROR' } });
    expect((await get(FT1)).status).toBe(502);
  });

  it('still answers when the exits lookup fails (entrance/exit omitted)', async () => {
    const mock = mockUpstream('ft1');
    mock.transit = () => new Response('down', { status: 500 });
    const res = await get(FT1);
    expect(res.status).toBe(200);
    const body = (await res.json()) as PlanResponse;
    expect(body.data[0].legs[1].exit).toBeUndefined();
    expect(body.data[0].legs[1].line).toBe('L5');
  });

  it('drops requestParameters and non-v1 itineraries from a raw planner answer', async () => {
    const mock = mockUpstream('ft1');
    const raw = plannerRaw('ft1') as unknown as Record<string, unknown> & { plan: { itineraries: Array<{ legs: Array<{ mode: string }> }> } };
    raw.requestParameters = { app_key: TEST_ENV.TMB_APP_KEY };
    const bus = structuredClone(raw.plan.itineraries[0]);
    bus.legs[1].mode = 'BUS';
    raw.plan.itineraries.push(bus);
    mock.planner = () => json(raw);
    const text = await (await get(FT1)).text();
    expectNoSecrets(text);
    expect((JSON.parse(text) as PlanResponse).data).toHaveLength(1);
  });
});

describe('GET /v1/stations/:id/exits', () => {
  it('returns TMB exits with the long static Cache-Control, then HIT', async () => {
    mockUpstream();
    const res = await get('/v1/stations/TMB%3A6660216/exits');
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=604800');
    expect(res.headers.get('X-Cache')).toBe('MISS');
    const body = (await res.json()) as ExitsResponse;
    expect(body.source).toBe('tmb-transit');
    expect(body.data).toHaveLength(4);
    expect(body.sourceUpdatedAt).toBe(Date.UTC(2026, 11, 3));
    expect((await get('/v1/stations/TMB:6660216/exits')).headers.get('X-Cache')).toBe('HIT');
  });

  it('serves the last-good copy as stale when TMB fails after the TTL', async () => {
    const mock = mockUpstream();
    await get('/v1/stations/TMB%3A6660216/exits');
    vi.setSystemTime(NOW + 8 * 86_400_000);
    mock.transit = () => new Response('down', { status: 503 });
    const res = await get('/v1/stations/TMB%3A6660216/exits');
    expect(res.status).toBe(200);
    expect(res.headers.get('X-Cache')).toBe('STALE');
    const body = (await res.json()) as ExitsResponse;
    expect(body.stale).toBe(true);
    expect(body.fetchedAt).toBe(NOW);
  });

  it('on *.workers.dev skips the Cache API and keeps exits in the ROUTEX_CACHE KV binding', async () => {
    const kvData = new Map<string, string>();
    const kv = {
      get: async (key: string) => kvData.get(key) ?? null,
      put: async (key: string, value: string) => {
        kvData.set(key, value);
      },
    };
    const env = { ...TEST_ENV, ROUTEX_CACHE: kv };
    const url = 'https://routex-api.someone.workers.dev/v1/stations/TMB%3A6660216/exits';
    const mock = mockUpstream();
    expect((await app.request(url, {}, env)).headers.get('X-Cache')).toBe('MISS');
    expect(cacheStore.size).toBe(0);
    expect([...kvData.keys()].every((k) => /^v1\/exits(:lastgood)?\/[0-9a-f]{64}$/.test(k))).toBe(true);
    expect(kvData.size).toBe(2);
    const upstreamCalls = mock.calls.length;
    resetMemoryCache(); // a cold isolate
    expect((await app.request(url, {}, env)).headers.get('X-Cache')).toBe('HIT');
    expect(mock.calls).toHaveLength(upstreamCalls);
  });

  it('502 when TMB fails and nothing is cached', async () => {
    const mock = mockUpstream();
    mock.transit = () => new Response('down', { status: 500 });
    const res = await get('/v1/stations/TMB%3A6660216/exits');
    expect(res.status).toBe(502);
  });

  it('FGC stations answer from the bundled OSM extract (no upstream call, ODbL source)', async () => {
    const spy = vi.spyOn(globalThis, 'fetch');
    const res = await get('/v1/stations/FGC%3ATT/exits');
    expect(res.status).toBe(200);
    expect(res.headers.get('X-Cache')).toBe('BYPASS');
    const body = (await res.json()) as ExitsResponse;
    expect(body.source).toBe('osm-exits');
    expect(body.sourceUpdatedAt).toBe(Date.parse(osmExitsFile.meta.osmBase ?? ''));
    expect(body.data.length).toBeGreaterThanOrEqual(1);
    for (const e of body.data) {
      expect(e).toMatchObject({ stationId: 'FGC:TT', source: 'OSM' });
      expect(e.id).toMatch(/^OSM:node\/\d+$/);
      expect(['stairs', 'escalator', 'elevator']).toContain(e.kind);
    }
    const names = body.data.map((e) => e.name);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, 'ca')));
    expect(spy).not.toHaveBeenCalled();
  });

  it('an FGC station with no OSM entrances answers [] (the HUD shows "Exit: any")', async () => {
    const empty = Object.keys(stationIndex.file.byStationId).find((id) => id.startsWith('FGC:') && !osmExitsFile.byStation[id]);
    expect(empty).toBeDefined();
    const body = (await (await get(`/v1/stations/${encodeURIComponent(empty as string)}/exits`)).json()) as ExitsResponse;
    expect(body).toMatchObject({ data: [], source: 'osm-exits' });
  });

  it('404 for unknown stations, 400 for malformed ids', async () => {
    expect((await get('/v1/stations/TMB%3A1/exits')).status).toBe(404);
    expect((await get('/v1/stations/FGC%3AZZ/exits')).status).toBe(404);
    const bad = await get('/v1/stations/TMB%3Aabc/exits');
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as ApiError).error.param).toBe('stationId');
  });
});

describe('GET /v1/stations/:id/transfers', () => {
  it('merges TMB corresp with the curated table', async () => {
    mockUpstream();
    const body = (await (await get('/v1/stations/TMB%3A6660328/transfers')).json()) as TransfersResponse;
    expect(body.source).toBe('merged');
    expect(body.data.some((t) => t.toStationId === 'FGC:PR' && t.hint?.en === 'Follow the signs to FGC Provença')).toBe(true);
  });

  it('falls back to curated rows + defaults when TMB is down', async () => {
    const mock = mockUpstream();
    mock.transit = () => new Response('down', { status: 500 });
    const res = await get('/v1/stations/TMB%3A6660328/transfers');
    expect(res.status).toBe(200);
    const body = (await res.json()) as TransfersResponse;
    expect(body.source).toBe('curated');
    expect(body.data.find((t) => t.fromLine === 'L3' && t.toLine === 'L5')?.minTransferS).toBe(240);
  });

  it('Passeig de Gràcia L2 / L3 / L4: every ordered pair in-station, curated change time (TMB down)', async () => {
    const mock = mockUpstream();
    mock.transit = () => new Response('down', { status: 500 });
    const body = (await (await get('/v1/stations/TMB%3A6660213/transfers')).json()) as TransfersResponse;
    const pairs = body.data.filter((t) => t.toStationId === 'TMB:6660213').map((t) => `${t.fromLine}>${t.toLine}`);
    for (const p of ['L2>L3', 'L2>L4', 'L3>L2', 'L3>L4', 'L4>L2', 'L4>L3']) expect(pairs).toContain(p);
    expect(body.data.find((t) => t.fromLine === 'L3' && t.toLine === 'L4')).toMatchObject({ minTransferS: 300, source: 'curated', hint: { en: 'Follow the signs for L4' } });
  });

  it('gives FGC stations their curated rows and 180 s defaults', async () => {
    const body = (await (await get('/v1/stations/FGC%3ASR/transfers')).json()) as TransfersResponse;
    expect(body.data.find((t) => t.fromLine === 'L6' && t.toLine === 'L12')).toMatchObject({ minTransferS: 120, source: 'curated' });
    const pc = (await (await get('/v1/stations/FGC%3APC/transfers')).json()) as TransfersResponse;
    expect(pc.data.find((t) => t.fromLine === 'L6' && t.toLine === 'L7')).toMatchObject({ minTransferS: 180, source: 'default' });
    expect(pc.data.some((t) => t.toStationId === 'TMB:6660126')).toBe(true);
  });

  it('404 for unknown stations', async () => {
    expect((await get('/v1/stations/TMB%3A42/transfers')).status).toBe(404);
  });
});
