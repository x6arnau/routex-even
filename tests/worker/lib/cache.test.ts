import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cacheApiEffective,
  cached,
  cacheGet,
  cacheKey,
  cachePut,
  cacheStoreFor,
  createCacheStore,
  type KvLike,
  MEMORY_MAX_ENTRIES,
  normalizeParams,
  resetMemoryCache,
  TTL,
} from '../../../server/lib/cache';
import { UpstreamError } from '../../../server/lib/errors';
import { cacheStore } from '../setup';

const T0 = Date.parse('2026-12-04T12:00:00Z');

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
});
afterEach(() => {
  vi.useRealTimers();
});

describe('cache keys', () => {
  it('are namespaced and hashed: no coordinates or ids in the key', async () => {
    const key = await cacheKey('plan', { from: '41.3791,2.1396', to: '41.4036,2.1744', minute: 1, arriveBy: false });
    expect(key).toMatch(/^https:\/\/cache\.routex\.internal\/v1\/plan\/[0-9a-f]{64}$/);
    expect(key).not.toContain('41.37');
    const exits = await cacheKey('exits', { id: 'TMB:6660216' }, 'lastgood');
    expect(exits).toMatch(/^https:\/\/cache\.routex\.internal\/v1\/exits:lastgood\/[0-9a-f]{64}$/);
    expect(exits).not.toContain('6660216');
  });

  it('do not depend on parameter order', async () => {
    expect(normalizeParams({ b: 1, a: 'x' })).toBe(normalizeParams({ a: 'x', b: 1 }));
    expect(await cacheKey('plan', { a: 1, b: 2 })).toBe(await cacheKey('plan', { b: 2, a: 1 }));
  });
});

describe('cachePut / cacheGet', () => {
  it('honour the stored expiry against the clock', async () => {
    const key = await cacheKey('t', { k: 1 });
    await cachePut(key, { v: 1 }, 60);
    expect(await cacheGet(key)).toEqual({ v: 1 });
    vi.setSystemTime(T0 + 59_000);
    expect(await cacheGet(key)).toEqual({ v: 1 });
    vi.setSystemTime(T0 + 60_000);
    expect(await cacheGet(key)).toBeNull();
  });
});

describe('cached()', () => {
  const base = { route: 'exits', params: { id: 'TMB:1' }, ttlS: TTL.exits.fresh, lastGoodTtlS: TTL.exits.lastGood, negativeTtlS: TTL.exits.negative, isEmpty: (d: number[]) => d.length === 0 };

  it('MISS then HIT within the TTL, MISS again after it', async () => {
    const fetch = vi.fn(async () => ({ data: [1, 2], source: 'tmb-transit' as const }));
    const a = await cached({ ...base, fetch });
    expect(a.cache).toBe('MISS');
    expect(a.envelope).toEqual({ data: [1, 2], source: 'tmb-transit', fetchedAt: T0 });
    vi.setSystemTime(T0 + 6 * 86_400_000);
    const b = await cached({ ...base, fetch });
    expect(b.cache).toBe('HIT');
    expect(b.envelope.fetchedAt).toBe(T0); // fetchedAt survives cache hits
    vi.setSystemTime(T0 + 7 * 86_400_000);
    expect((await cached({ ...base, fetch })).cache).toBe('MISS');
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('caches empty answers for the negative TTL only, and never as last-good', async () => {
    const fetch = vi.fn(async () => ({ data: [] as number[], source: 'tmb-transit' as const }));
    await cached({ ...base, fetch });
    vi.setSystemTime(T0 + 3599_000);
    expect((await cached({ ...base, fetch })).cache).toBe('HIT');
    vi.setSystemTime(T0 + 3600_000);
    expect((await cached({ ...base, fetch })).cache).toBe('MISS');
    const keys = [...cacheStore.keys()];
    expect(keys.some((k) => k.includes(':lastgood/'))).toBe(false);
  });

  it('serves the last-good copy as stale (original fetchedAt) when the upstream fails', async () => {
    await cached({ ...base, fetch: async () => ({ data: [7], source: 'tmb-transit' as const, sourceUpdatedAt: 123 }) });
    vi.setSystemTime(T0 + 8 * 86_400_000); // fresh copy expired, last-good (30 d) alive
    const r = await cached({
      ...base,
      fetch: async () => {
        throw new UpstreamError('tmb-transit', 'http', 500);
      },
    });
    expect(r.cache).toBe('STALE');
    expect(r.envelope).toEqual({ data: [7], source: 'tmb-transit', fetchedAt: T0, sourceUpdatedAt: 123, stale: true });
  });

  it('throws the mapped error when there is no last-good copy, then holds a 30 s marker', async () => {
    const failing = vi.fn(async (): Promise<{ data: number[]; source: 'tmb-transit' }> => {
      throw new UpstreamError('tmb-transit', 'timeout');
    });
    await expect(cached({ ...base, fetch: failing })).rejects.toMatchObject({ status: 504, code: 'UPSTREAM_TIMEOUT' });
    vi.setSystemTime(T0 + 29_000);
    await expect(cached({ ...base, fetch: failing })).rejects.toMatchObject({ status: 504 });
    expect(failing).toHaveBeenCalledTimes(1); // the marker kept the upstream from being hammered
    vi.setSystemTime(T0 + 30_000);
    const ok = vi.fn(async () => ({ data: [1], source: 'tmb-transit' as const }));
    expect((await cached({ ...base, fetch: ok })).cache).toBe('MISS');
  });

  it('maps quota and auth failures (503 / 502)', async () => {
    await expect(
      cached({ ...base, params: { id: 'a' }, fetch: async () => Promise.reject(new UpstreamError('tmb', 'quota', 429)) }),
    ).rejects.toMatchObject({ status: 503, code: 'UPSTREAM_QUOTA' });
    await expect(
      cached({ ...base, params: { id: 'b' }, fetch: async () => Promise.reject(new UpstreamError('tmb', 'auth', 403)) }),
    ).rejects.toMatchObject({ status: 502, code: 'UPSTREAM_ERROR' });
  });
});

// Compile-time: a real Workers KV namespace satisfies the KvLike surface the cache uses.
const kvCompat: KvLike = {} as KVNamespace;
void kvCompat;

/** In-memory KV fake that records writes (honours expirationTtl against Date.now()). */
function fakeKv() {
  const data = new Map<string, { body: string; exp: number }>();
  const puts: Array<{ key: string; ttl: number | undefined }> = [];
  const kv: KvLike = {
    async get(key) {
      const e = data.get(key);
      return e && Date.now() < e.exp ? e.body : null;
    },
    async put(key, value, options) {
      if (options?.expirationTtl !== undefined && options.expirationTtl < 60) throw new Error('KV: expirationTtl < 60');
      puts.push({ key, ttl: options?.expirationTtl });
      data.set(key, { body: value, exp: Date.now() + (options?.expirationTtl ?? 1e9) * 1000 });
    },
  };
  return { kv, data, puts };
}

describe('cache backends (architecture §9.3)', () => {
  const base = { route: 'exits', params: { id: 'TMB:1' }, ttlS: TTL.exits.fresh, lastGoodTtlS: TTL.exits.lastGood, negativeTtlS: TTL.exits.negative, isEmpty: (d: number[]) => d.length === 0 };

  it('treat the Cache API as a no-op on *.workers.dev only', () => {
    expect(cacheApiEffective('routex-api.someone.workers.dev')).toBe(false);
    expect(cacheApiEffective('ROUTEX-API.X.WORKERS.DEV')).toBe(false);
    expect(cacheApiEffective('api.routex.example')).toBe(true);
    expect(cacheApiEffective('127.0.0.1')).toBe(true);
    expect(cacheStoreFor('routex-api.x.workers.dev', undefined).label).toBe('memory');
    expect(cacheStoreFor('routex-api.x.workers.dev', fakeKv().kv).label).toBe('memory+kv');
    expect(cacheStoreFor('api.routex.example', undefined).label).toBe('memory+cache-api');
  });

  it('on workers.dev without KV the memory tier still caches and holds the error marker', async () => {
    const store = cacheStoreFor('routex-api.x.workers.dev', undefined);
    const ok = vi.fn(async () => ({ data: [1], source: 'tmb-transit' as const }));
    expect((await cached({ ...base, store, fetch: ok })).cache).toBe('MISS');
    expect((await cached({ ...base, store, fetch: ok })).cache).toBe('HIT');
    expect(ok).toHaveBeenCalledTimes(1);
    expect(cacheStore.size).toBe(0); // caches.default never touched on workers.dev

    const failing = vi.fn(async (): Promise<{ data: number[]; source: 'tmb-transit' }> => {
      throw new UpstreamError('tmb-transit', 'http', 500);
    });
    const p = { ...base, params: { id: 'TMB:2' }, store, fetch: failing };
    await expect(cached(p)).rejects.toMatchObject({ status: 502 });
    await expect(cached(p)).rejects.toMatchObject({ status: 502 });
    expect(failing).toHaveBeenCalledTimes(1);
  });

  it('on workers.dev with KV, durable fresh + last-good copies survive a new isolate', async () => {
    const { kv, puts } = fakeKv();
    const store = cacheStoreFor('routex-api.x.workers.dev', kv);
    await cached({ ...base, durable: true, store, fetch: async () => ({ data: [7], source: 'tmb-transit' as const }) });
    expect(puts.map((p) => p.key)).toEqual([expect.stringMatching(/^v1\/exits\/[0-9a-f]{64}$/), expect.stringMatching(/^v1\/exits:lastgood\/[0-9a-f]{64}$/)]);
    expect(puts.map((p) => p.ttl)).toEqual([TTL.exits.fresh, TTL.exits.lastGood]);

    resetMemoryCache(); // another isolate / colo
    const fetch = vi.fn(async () => ({ data: [8], source: 'tmb-transit' as const }));
    expect((await cached({ ...base, durable: true, store, fetch })).cache).toBe('HIT');
    expect(fetch).not.toHaveBeenCalled();

    resetMemoryCache();
    vi.setSystemTime(T0 + 8 * 86_400_000); // fresh copy expired, last-good alive in KV
    const r = await cached({
      ...base,
      durable: true,
      store,
      fetch: async () => {
        throw new UpstreamError('tmb-transit', 'http', 503);
      },
    });
    expect(r.cache).toBe('STALE');
    expect(r.envelope.data).toEqual([7]);
  });

  it('never writes non-durable entries (plan, error markers) to KV', async () => {
    const { kv, puts } = fakeKv();
    const store = cacheStoreFor('routex-api.x.workers.dev', kv);
    await cached({ route: 'plan', params: { a: 1 }, ttlS: TTL.plan.fresh, store, fetch: async () => ({ data: [1], source: 'tmb-planner' as const }) });
    await expect(
      cached({ ...base, durable: true, params: { id: 'TMB:9' }, store, fetch: async () => Promise.reject(new UpstreamError('tmb', 'http', 500)) }),
    ).rejects.toMatchObject({ status: 502 });
    expect(puts).toEqual([]);
  });

  it('a failing backend never fails the request: it is reported as a note', async () => {
    const notes: string[] = [];
    const kv: KvLike = {
      get: async () => Promise.reject(new Error('KV read quota')),
      put: async () => Promise.reject(new Error('KV write quota')),
    };
    const store = createCacheStore({ cacheApi: false, kv, onError: (t) => notes.push(t) });
    const r = await cached({ ...base, durable: true, store, fetch: async () => ({ data: [1], source: 'tmb-transit' as const }) });
    expect(r.cache).toBe('MISS');
    resetMemoryCache();
    expect((await cached({ ...base, durable: true, store, fetch: async () => ({ data: [1], source: 'tmb-transit' as const }) })).cache).toBe('MISS');
    expect(notes).toEqual(expect.arrayContaining(['kv-write-failed', 'kv-read-failed']));
  });

  it('bounds the memory tier (LRU) and hands out copies, never the cached object', async () => {
    const store = createCacheStore({ cacheApi: false });
    const first = await cacheKey('t', { i: 0 });
    await cachePut(first, { n: [0] }, 60, store);
    const got = await cacheGet<{ n: number[] }>(first, store);
    got!.n.push(99);
    expect(await cacheGet(first, store)).toEqual({ n: [0] });
    for (let i = 1; i <= MEMORY_MAX_ENTRIES; i++) await cachePut(await cacheKey('t', { i }), i, 60, store);
    expect(await cacheGet(first, store)).toBeNull(); // evicted: the oldest entry went first
    expect(await cacheGet(await cacheKey('t', { i: MEMORY_MAX_ENTRIES }), store)).toBe(MEMORY_MAX_ENTRIES);
  });
});
