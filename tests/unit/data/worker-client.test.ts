import { describe, expect, it, vi } from 'vitest';
import { ProviderError } from '../../../src/data/providers';
import { createWorkerProviders, isoTime } from '../../../src/data/worker-client';
import { resolveWorkerConfig } from '../../../src/config';

const env = (data: unknown = []) => ({ data, source: 'tmb-planner', fetchedAt: 1 });
const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const apiError = (status: number, code: string, extra: Record<string, unknown> = {}) =>
  new Response(JSON.stringify({ error: { code, message: code, ...extra }, status }), { status });

const FROM = { lat: 41.3778, lon: 2.1458 };
const TO = { lat: 41.4036, lon: 2.1744 };
const NOW = Date.parse('2026-12-04T17:05:00Z');

function client(fetchImpl: (url: string, init?: RequestInit) => Promise<Response>, lang?: 'es' | 'en') {
  const sleep = vi.fn(async () => {});
  const spy = vi.fn(fetchImpl);
  const providers = createWorkerProviders({ apiBase: '/v1/', now: () => NOW, fetchImpl: spy as unknown as typeof fetch, sleep, ...(lang ? { lang: () => lang } : {}) });
  return { providers, fetch: spy, sleep };
}

describe('worker client requests', () => {
  it('sends /plan with coordinates and the ISO time from the injected clock', async () => {
    const { providers, fetch } = client(async () => ok(env()));
    await providers.routing.plan({ from: FROM, to: TO, time: NOW, arriveBy: false });
    const url = fetch.mock.calls[0][0];
    expect(url).toBe(`/v1/plan?from=41.377800,2.145800&to=41.403600,2.174400&time=${encodeURIComponent('2026-12-04T17:05:00.000Z')}&arriveBy=false`);
    expect(isoTime(NOW)).toMatch(/Z$/);
  });

  it('encodes station ids and real-time keys', async () => {
    const { providers, fetch } = client(async () => ok(env()));
    await providers.stations.exits('TMB:6660216');
    await providers.stations.transfers('FGC:PR');
    await providers.realtime.arrivals({ agency: 'TMB', stationCode: '523' });
    await providers.realtime.arrivals({ agency: 'FGC', stopId: 'PR1' });
    expect(fetch.mock.calls.map((c) => c[0])).toEqual([
      '/v1/stations/TMB%3A6660216/exits',
      '/v1/stations/FGC%3APR/transfers',
      '/v1/realtime/metro/523',
      '/v1/realtime/fgc/PR1',
    ]);
  });

  it('returns the envelope as-is', async () => {
    const { providers } = client(async () => ok({ ...env([{ id: 'x' }]), stale: true }));
    const res = await providers.stations.exits('TMB:1');
    expect(res).toEqual({ data: [{ id: 'x' }], source: 'tmb-planner', fetchedAt: 1, stale: true });
  });
});

describe('retries and errors (api-contract §2.12)', () => {
  it('retries once after a 5xx with a 1 s backoff', async () => {
    let n = 0;
    const { providers, fetch, sleep } = client(async () => (n++ === 0 ? apiError(502, 'UPSTREAM_ERROR') : ok(env())));
    await expect(providers.routing.plan({ from: FROM, to: TO, time: NOW, arriveBy: false })).resolves.toMatchObject({ data: [] });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(1000);
  });

  it('gives up after the second 5xx with the API error code', async () => {
    const { providers, fetch } = client(async () => apiError(504, 'UPSTREAM_TIMEOUT'));
    await expect(providers.stations.exits('TMB:1')).rejects.toMatchObject({ code: 'UPSTREAM_TIMEOUT', status: 504 });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('retries once after a network error, then reports OFFLINE', async () => {
    const { providers, fetch } = client(async () => {
      throw new TypeError('Failed to fetch');
    });
    const err = await providers.stations.exits('TMB:1').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect((err as ProviderError).code).toBe('OFFLINE');
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each([
    [400, 'OUT_OF_AREA'],
    [400, 'BAD_REQUEST'],
    [404, 'NOT_FOUND'],
  ])('never retries a %s %s', async (status, code) => {
    const { providers, fetch } = client(async () => apiError(status, code));
    await expect(providers.routing.plan({ from: FROM, to: TO, time: NOW, arriveBy: false })).rejects.toMatchObject({ code, status });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('retries a 429 after Retry-After when it is short, not when it is long', async () => {
    let n = 0;
    const short = client(async () => (n++ === 0 ? apiError(429, 'RATE_LIMITED', { retryAfterS: 3 }) : ok(env())));
    await short.providers.stations.exits('TMB:1');
    expect(short.sleep).toHaveBeenCalledWith(3000);
    const long = client(async () => apiError(429, 'RATE_LIMITED', { retryAfterS: 60 }));
    await expect(long.providers.stations.exits('TMB:1')).rejects.toMatchObject({ code: 'RATE_LIMITED' });
    expect(long.fetch).toHaveBeenCalledTimes(1);
  });

  it('times out with TIMEOUT (12 s for /plan, 6 s otherwise) and does not retry', async () => {
    vi.useFakeTimers();
    try {
      const hang = (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
      const { providers, fetch } = client(hang);
      const p = providers.stations.exits('TMB:1').catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(5_999);
      expect(fetch).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(await p).toMatchObject({ code: 'TIMEOUT' });
      const plan = providers.routing.plan({ from: FROM, to: TO, time: NOW, arriveBy: false }).catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(11_999);
      await vi.advanceTimersByTimeAsync(1);
      expect(await plan).toMatchObject({ code: 'TIMEOUT' });
      expect(fetch).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a newer /plan supersedes (aborts) the previous one', async () => {
    const hang = (_url: string, init?: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        setTimeout(() => resolve(ok(env())), 50);
      });
    const { providers } = client(hang);
    const first = providers.routing.plan({ from: FROM, to: TO, time: NOW, arriveBy: false }).catch((e: unknown) => e);
    const second = providers.routing.plan({ from: FROM, to: TO, time: NOW + 1000, arriveBy: false });
    expect(await first).toMatchObject({ code: 'ABORTED' });
    await expect(second).resolves.toMatchObject({ data: [] });
  });

  it('sends /walk with the HUD language (default es); a newer /walk (reroute) aborts the previous one', async () => {
    const hang = (_url: string, init?: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        setTimeout(() => resolve(ok({ data: {}, source: 'valhalla', fetchedAt: 1 })), 50);
      });
    const spy = vi.fn(hang);
    const fetchImpl = spy as unknown as typeof fetch;
    let lang: 'es' | 'en' = 'en';
    const providers = createWorkerProviders({ apiBase: '/v1', now: () => NOW, fetchImpl, sleep: async () => {}, lang: () => lang });
    const first = providers.walk.walk(FROM, TO).catch((e: unknown) => e);
    lang = 'es';
    const second = providers.walk.walk(TO, FROM);
    expect(await first).toMatchObject({ code: 'ABORTED' });
    await expect(second).resolves.toMatchObject({ source: 'valhalla' });
    expect(spy.mock.calls.map((c) => c[0])).toEqual([
      '/v1/walk?from=41.377800,2.145800&to=41.403600,2.174400&lang=en',
      '/v1/walk?from=41.403600,2.174400&to=41.377800,2.145800&lang=es',
    ]);
    const plain = client(async () => ok({ data: {}, source: 'osrm-foot', fetchedAt: 1 }));
    await plain.providers.walk.walk(FROM, TO);
    expect(plain.fetch.mock.calls[0][0]).toMatch(/&lang=es$/);
  });

  it('honours an external AbortSignal', async () => {
    const hang = (_url: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
    const { providers } = client(hang);
    const ctrl = new AbortController();
    const p = providers.stations.exits('TMB:1', { signal: ctrl.signal }).catch((e: unknown) => e);
    ctrl.abort();
    expect(await p).toMatchObject({ code: 'ABORTED' });
  });

  it('rejects a 200 without an envelope', async () => {
    const { providers } = client(async () => ok({ nope: true }));
    await expect(providers.stations.exits('TMB:1')).rejects.toMatchObject({ code: 'INTERNAL' });
  });
});

describe('resolveWorkerConfig', () => {
  it('uses the Vite proxy path in dev', () => {
    const dev = resolveWorkerConfig({ DEV: true, MODE: 'development', VITE_WORKER_URL: 'https://x.example' });
    expect(dev.apiBase).toBe('/v1');
    // No local host:port in any string: check-bundle --prod would reject the prod bundle.
    expect(dev.label).not.toMatch(/(127\.0\.0\.1|localhost):3001/);
  });

  it('uses VITE_WORKER_URL (trailing slashes stripped) outside dev', () => {
    expect(resolveWorkerConfig({ DEV: false, MODE: 'prod', VITE_WORKER_URL: 'https://routex-api.a.workers.dev//' }).apiBase).toBe('https://routex-api.a.workers.dev/v1');
  });

  it('is unconfigured without a URL and refuses localhost in prod', () => {
    expect(resolveWorkerConfig({ DEV: false, MODE: 'production' }).apiBase).toBeNull();
    expect(() => resolveWorkerConfig({ DEV: false, MODE: 'prod', VITE_WORKER_URL: 'http://127.0.0.1:3001' })).toThrow(/local/);
    expect(resolveWorkerConfig({ DEV: false, MODE: 'production', VITE_WORKER_URL: 'http://127.0.0.1:3001' }).apiBase).toBe('http://127.0.0.1:3001/v1');
  });
});

describe('worker client: real time (api-contract §6)', () => {
  it('FGC asks for the whole station; the stale flag comes back untouched', async () => {
    const body = { data: [{ line: 'L6', headsign: 'Sarrià', at: 2, realtime: true, source: 'fgc-gtfsrt' }], source: 'fgc-gtfsrt', fetchedAt: 1, stale: true };
    const { providers, fetch } = client(async () => ok(body));
    const res = await providers.realtime.arrivals({ agency: 'FGC', stopId: 'GR' });
    expect(fetch.mock.calls[0][0]).toBe('/v1/realtime/fgc/GR');
    expect(res).toEqual(body);
  });

  it('404 (unknown station) fails at once; 503 quota is retried once', async () => {
    const notFound = client(async () => apiError(404, 'NOT_FOUND'));
    await expect(notFound.providers.realtime.arrivals({ agency: 'TMB', stationCode: '999' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(notFound.fetch).toHaveBeenCalledTimes(1);
    const quota = client(async () => apiError(503, 'UPSTREAM_QUOTA', { retryAfterS: 3600 }));
    await expect(quota.providers.realtime.arrivals({ agency: 'FGC', stopId: 'PR' })).rejects.toMatchObject({ code: 'UPSTREAM_QUOTA' });
    expect(quota.fetch).toHaveBeenCalledTimes(2);
  });
});

describe('worker client: service alerts (api-contract §8.1)', () => {
  const alert = (id: string, lines: string[]) => ({ id, lines, header: 'h', description: '', activeFrom: null, activeTo: null, severity: 'info', source: 'atm-alerts' });

  it('sends the sorted line list and the HUD language', async () => {
    const en = client(async () => ok(env()), 'en');
    await en.providers.alerts.alerts(['L5', 'L3', 'L5']);
    expect(en.fetch.mock.calls[0][0]).toBe(`/v1/alerts?lines=${encodeURIComponent('L3,L5')}&lang=en`);
    const { providers: es, fetch } = client(async () => ok(env()));
    await es.alerts.alerts(['L1']);
    expect(fetch.mock.calls[0][0]).toBe('/v1/alerts?lines=L1&lang=es');
  });

  it('every v1 line (S1) or more than the Worker cap of 10: no `lines` (= every v1 line), the answer cut back to the lines asked', async () => {
    const { V1_LINE_NAMES } = await import('../../../shared/lines');
    const { parseAlertLines } = await import('../../../server/routes/alerts');
    const body = { data: [alert('a', ['L1']), alert('b', ['L12'])], source: 'merged', fetchedAt: 1 };
    const { providers, fetch } = client(async () => ok(body));
    const all = await providers.alerts.alerts([...V1_LINE_NAMES]);
    const url = fetch.mock.calls[0][0];
    expect(url).toBe('/v1/alerts?lang=es');
    // The Worker accepts that query (the 14-line list would be a 400).
    expect(parseAlertLines(new URL(url, 'http://x').searchParams.get('lines') ?? undefined)).toHaveLength(V1_LINE_NAMES.length);
    expect(() => parseAlertLines(V1_LINE_NAMES.join(','))).toThrow();
    expect(all.data.map((a) => a.id)).toEqual(['a', 'b']);
    const many = V1_LINE_NAMES.filter((l) => l !== 'L12');
    expect(many.length).toBeGreaterThan(10);
    const some = await providers.alerts.alerts(many);
    expect(fetch.mock.calls[1][0]).toBe('/v1/alerts?lang=es');
    expect(some.data.map((a) => a.id)).toEqual(['a']);
  });
});
