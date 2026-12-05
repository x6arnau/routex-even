// /v1/walk chain budget and local throttling (api-contract §2.10, §2.12): the Valhalla → OSRM
// chain answers within WALK_BUDGET_MS (below the client's 6 s /walk timeout), so the OSRM
// fallback still reaches the client when Valhalla hangs; the Worker's own 1 req/s spacing is a
// short-lived 503 that is never cached as an upstream error.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiError, WalkResponse } from '../../../shared/types';
import app from '../../../server/index';
import { logSink } from '../../../server/lib/log';
import { acquireUpstreamSlot, setGuardClock } from '../../../server/lib/upstream-guard';
import { WALK_BUDGET_MS } from '../../../server/routes/walk';
import { DEFAULT_TIMEOUT_MS } from '../../../src/data/worker-client';
import { DEFAULT_CONFIG } from '../../../src/engine/config';
import { json, osrmRaw, TEST_ENV, valhallaRaw, walkMeta } from '../fixtures';

const NOW = Date.parse(walkMeta('valhalla', 'provenca-pedrera').capturedAt);
const WALK = '/v1/walk?from=41.39282,2.15803&to=41.39492,2.1619&lang=es';

interface Call {
  host: string;
  at: number;
  abortedAt?: number;
}

/** fetch mock whose handlers may hang until the request's AbortSignal fires (real upstreamFetch timeouts). */
function upstream(handlers: { valhalla: 'hang' | 'ok' | 'fail'; osrm: 'hang' | 'ok' | 'fail' }): Call[] {
  const calls: Call[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const host = url.hostname;
    const call: Call = { host, at: Date.now() };
    calls.push(call);
    const mode = host.startsWith('valhalla1') ? handlers.valhalla : handlers.osrm;
    if (mode === 'ok') return host.startsWith('valhalla1') ? json(valhallaRaw('provenca-pedrera')) : json(osrmRaw('provenca-pedrera'));
    if (mode === 'fail') return json({}, 500);
    hanging++;
    return new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener('abort', () => {
        hanging--;
        call.abortedAt = Date.now();
        reject(new DOMException('aborted', 'AbortError'));
      });
    });
  });
  return calls;
}

beforeEach(() => {
  hanging = 0;
  vi.spyOn(logSink, 'write').mockImplementation(() => {});
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

let hanging = 0;

/**
 * Runs a request on fake timers. Fake time advances only while an upstream call hangs (so the
 * Worker's own real async work, e.g. crypto digests, never consumes budget); otherwise the
 * loop yields in real time. `endAt` is the fake time when the answer was seen.
 */
async function timed(path: string, env = TEST_ENV): Promise<{ res: Response; endAt: number }> {
  const pending = Promise.resolve(app.request(path, {}, env));
  let res: Response | undefined;
  void pending.then((r) => (res = r));
  for (let i = 0; i < 20_000 && !res; i++) {
    if (hanging > 0) await vi.advanceTimersByTimeAsync(10);
    else await new Promise<void>((r) => setImmediate(r));
  }
  if (!res) throw new Error('no answer');
  return { res, endAt: Date.now() };
}

describe('/v1/walk chain budget (api-contract §2.12)', () => {
  it('the budget is below the client /walk timeout, which is below the engine reroute timeout', () => {
    expect(WALK_BUDGET_MS).toBeLessThan(DEFAULT_TIMEOUT_MS);
    expect(DEFAULT_TIMEOUT_MS).toBeLessThan(DEFAULT_CONFIG.REROUTE_TIMEOUT_S * 1000);
  });

  it('Valhalla hangs → cut at ≤ 3.5 s, OSRM answers; the whole answer comes before the client gives up (6 s)', async () => {
    const calls = upstream({ valhalla: 'hang', osrm: 'ok' });
    const { res, endAt } = await timed(WALK);
    expect(res.status).toBe(200);
    expect(((await res.json()) as WalkResponse).source).toBe('osrm-foot');
    const v = calls.find((c) => c.host.startsWith('valhalla1'))!;
    expect(v.abortedAt! - v.at).toBeLessThanOrEqual(3500);
    // Timed from the first upstream call: fake time also runs while the request awaits real
    // async work (crypto digests) before it.
    expect(endAt - calls[0].at).toBeLessThan(DEFAULT_TIMEOUT_MS);
  });

  it('both hang → 504 within the budget (never after the client timeout)', async () => {
    const calls = upstream({ valhalla: 'hang', osrm: 'hang' });
    const { res } = await timed(WALK);
    expect(res.status).toBe(504);
    // Fake time also runs while the request awaits real async work (crypto digests), so the
    // chain is timed from its first upstream call to its last abort.
    const o = calls.find((c) => c.host === 'routing.openstreetmap.de')!;
    expect(o.abortedAt! - calls[0].at).toBeLessThanOrEqual(WALK_BUDGET_MS + 50);
    expect(o.abortedAt! - o.at).toBeGreaterThanOrEqual(1000); // the fallback keeps ≥ 1 s (≥ 1.5 s after a full Valhalla timeout)
  });

  it('OSRM alone (WALK_ROUTERS=osrm-foot) is also cut to the budget', async () => {
    const calls = upstream({ valhalla: 'ok', osrm: 'hang' });
    const { res } = await timed(WALK, { ...TEST_ENV, WALK_ROUTERS: 'osrm-foot' });
    expect(res.status).toBe(504);
    expect(calls[0].abortedAt! - calls[0].at).toBeLessThanOrEqual(4000); // TIMEOUTS.walk, inside the 5 s budget
  });
});

describe('local throttle (upstream-guard) is not an upstream failure', () => {
  it('both router slots > their wait away → 503 UPSTREAM_QUOTA with a short Retry-After, no 30 s marker: the next try is real', async () => {
    const calls = upstream({ valhalla: 'ok', osrm: 'ok' });
    // Concurrent requests on this isolate hold the next slots of both hosts (≥ 3 s away).
    setGuardClock({ now: () => Date.now(), sleep: async () => {} });
    for (let i = 0; i < 3; i++) {
      expect(await acquireUpstreamSlot('valhalla1.openstreetmap.de')).toBe(true);
      expect(await acquireUpstreamSlot('routing.openstreetmap.de')).toBe(true);
    }
    const busy = await app.request(WALK, {}, TEST_ENV);
    expect(busy.status).toBe(503);
    const body = (await busy.json()) as ApiError;
    expect(body.error.code).toBe('UPSTREAM_QUOTA');
    expect(body.error.retryAfterS).toBeLessThanOrEqual(2);
    expect(calls).toHaveLength(0);

    // The client's single retry a moment later (slots free again): a real answer, not the marker.
    vi.setSystemTime(NOW + 4000);
    const retry = await app.request(WALK, {}, TEST_ENV);
    expect(retry.status).toBe(200);
    expect(((await retry.json()) as WalkResponse).source).toBe('valhalla');
  });

  it('a real upstream failure still writes the 30 s marker', async () => {
    const calls = upstream({ valhalla: 'fail', osrm: 'fail' });
    expect((await app.request(WALK, {}, TEST_ENV)).status).toBe(502);
    const n = calls.length;
    vi.setSystemTime(NOW + 4000);
    expect((await app.request(WALK, {}, TEST_ENV)).status).toBe(502);
    expect(calls).toHaveLength(n); // answered from the marker
  });
});
