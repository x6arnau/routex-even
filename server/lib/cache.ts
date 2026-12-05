// Worker cache layer (api-contract §2.10, architecture §9.3; birdie cache.ts pattern).
// Keys: https://cache.routex.internal/v1/<route>[:tier]/<sha256 of normalized params>, so no
// coordinates or search text ever appear in a key. Each entry stores its own expiry, checked
// on read against Date.now() (no backend's own TTL is trusted as exact, and tests run with fake
// time). Tiers per route: fresh copy (route TTL), last-good copy (stale-if-error) and a 30 s
// upstream-error marker so a broken upstream is not hammered.
//
// Backends, read in this order (architecture §9.3):
//  1. memory: a bounded per-isolate LRU. Always on, works on every deployment, including
//     *.workers.dev. Isolates are reused across requests, so hot keys and error markers hold.
//  2. Cache API (caches.default): per data centre. Cloudflare documents it as a no-op on
//     *.workers.dev (and in dashboard/Playground previews): it only works when the Worker is
//     served from a custom domain or route, so the request host decides (cacheStoreFor).
//  3. Workers KV (optional ROUTEX_CACHE binding): global and works on *.workers.dev. Only
//     "durable" routes use it (exits/transfers: 7 d fresh, 30 d last-good), which costs a few
//     writes per station per week; plan entries (60 s) and error markers (30 s) never touch KV
//     (KV's 60 s minimum expiry, 1 write/s per key and the free plan's 1,000 writes/day).
// A backend failure (Cache API 413, KV quota) never fails the request: it is logged as a note.
import type { ApiEnvelope, ApiErrorCode, DataSource } from '../../shared/types';
import { HttpError, isLocalThrottle, toHttpError } from './errors';
import type { CacheStatus } from './envelope';

const ORIGIN = 'https://cache.routex.internal/';
const NAMESPACE = `${ORIGIN}v1/`;

const MIN = 60;
const HOUR = 3600;
const DAY = 86_400;

/** Seconds. Route TTL, last-good TTL and negative TTL per route (api-contract §2.10). */
export const TTL = {
  plan: { fresh: 60, negative: 60 },
  walk: { fresh: 10 * MIN, lastGood: DAY },
  exits: { fresh: 7 * DAY, lastGood: 30 * DAY, negative: HOUR },
  transfers: { fresh: 7 * DAY, lastGood: 30 * DAY, negative: HOUR },
  poi: { fresh: DAY, lastGood: 7 * DAY, negative: DAY },
  upstreamError: 30,
  minute: MIN,
} as const;

/** Entries kept by the per-isolate memory tier (LRU). */
export const MEMORY_MAX_ENTRIES = 512;
/** Workers KV refuses an expirationTtl below 60 s. */
export const KV_MIN_TTL_S = 60;

interface Stored<T> {
  v: T;
  /** Expiry, epoch ms. */
  exp: number;
}

/** The part of a Workers KV namespace this module uses. */
export interface KvLike {
  get(key: string, type: 'text'): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
}

export interface CacheStore {
  /** Active backends, e.g. 'memory+cache-api' or 'memory+kv'. */
  readonly label: string;
  /** `durable` entries may also live in KV (see the header). */
  get<T>(key: string, durable?: boolean): Promise<T | null>;
  put<T>(key: string, value: T, ttlS: number, durable?: boolean): Promise<void>;
}

export interface CacheStoreOptions {
  /** Use caches.default (only effective on a custom domain or route). */
  cacheApi: boolean;
  kv?: KvLike | undefined;
  /** Receives fixed tokens ('kv-write-failed', …) when a backend fails. */
  onError?: (token: string) => void;
}

// Memory tier: serialized bodies (callers can never mutate a cached value), LRU by Map order.
const memory = new Map<string, { exp: number; body: string }>();

/** Clears the per-isolate memory tier (tests). */
export function resetMemoryCache(): void {
  memory.clear();
}

function memoryGet(key: string): string | null {
  const e = memory.get(key);
  if (!e) return null;
  memory.delete(key);
  if (Date.now() >= e.exp) return null;
  memory.set(key, e);
  return e.body;
}

function memoryPut(key: string, exp: number, body: string): void {
  memory.delete(key);
  memory.set(key, { exp, body });
  while (memory.size > MEMORY_MAX_ENTRIES) {
    const oldest = memory.keys().next().value;
    if (oldest === undefined) break;
    memory.delete(oldest);
  }
}

function cacheApiStore(): Cache | null {
  const c = (globalThis as { caches?: { default?: Cache } }).caches;
  return c?.default ?? null;
}

function parseStored<T>(body: string): Stored<T> | null {
  try {
    const stored = JSON.parse(body) as Stored<T>;
    return typeof stored?.exp === 'number' && Date.now() < stored.exp ? stored : null;
  } catch {
    return null;
  }
}

/** KV keys drop the fake origin: 'v1/<route>[:tier]/<sha256>'. */
function kvKey(key: string): string {
  return key.startsWith(ORIGIN) ? key.slice(ORIGIN.length) : key;
}

export function createCacheStore(opts: CacheStoreOptions): CacheStore {
  const kv = opts.kv;
  const fail = (token: string): void => opts.onError?.(token);
  const label = ['memory', ...(opts.cacheApi ? ['cache-api'] : []), ...(kv ? ['kv'] : [])].join('+');
  return {
    label,
    async get<T>(key: string, durable = false): Promise<T | null> {
      const mem = memoryGet(key);
      if (mem !== null) return parseStored<T>(mem)?.v ?? null;
      let body: string | null = null;
      let stored: Stored<T> | null = null;
      const cache = opts.cacheApi ? cacheApiStore() : null;
      if (cache) {
        try {
          const hit = await cache.match(new Request(key));
          if (hit) {
            body = await hit.text();
            stored = parseStored<T>(body);
          }
        } catch {
          fail('cache-api-read-failed');
        }
      }
      if (!stored && durable && kv) {
        try {
          body = await kv.get(kvKey(key), 'text');
          stored = body ? parseStored<T>(body) : null;
        } catch {
          fail('kv-read-failed');
        }
      }
      if (!stored || body === null) return null;
      memoryPut(key, stored.exp, body);
      return stored.v;
    },
    async put<T>(key: string, value: T, ttlS: number, durable = false): Promise<void> {
      const stored: Stored<T> = { v: value, exp: Date.now() + ttlS * 1000 };
      const body = JSON.stringify(stored);
      memoryPut(key, stored.exp, body);
      const cache = opts.cacheApi ? cacheApiStore() : null;
      if (cache) {
        try {
          await cache.put(
            new Request(key),
            new Response(body, {
              headers: { 'Content-Type': 'application/json', 'Cache-Control': `public, max-age=${ttlS}, s-maxage=${ttlS}` },
            }),
          );
        } catch {
          fail('cache-api-write-failed');
        }
      }
      if (durable && kv) {
        try {
          await kv.put(kvKey(key), body, { expirationTtl: Math.max(KV_MIN_TTL_S, Math.ceil(ttlS)) });
        } catch {
          fail('kv-write-failed');
        }
      }
    },
  };
}

/** Cloudflare: Cache API operations on *.workers.dev have no effect (custom domain/route needed). */
export function cacheApiEffective(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host !== 'workers.dev' && !host.endsWith('.workers.dev');
}

/** Request-scoped store: memory always, Cache API unless served from *.workers.dev, KV if bound. */
export function cacheStoreFor(hostname: string, kv: KvLike | undefined, onError?: (token: string) => void): CacheStore {
  return createCacheStore({ cacheApi: cacheApiEffective(hostname), kv, ...(onError ? { onError } : {}) });
}

/** Store for callers without a request (tests, scripts): memory + Cache API. */
export const defaultCacheStore: CacheStore = createCacheStore({ cacheApi: true });

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Stable JSON of the normalized params (sorted keys). */
export function normalizeParams(params: Record<string, string | number | boolean>): string {
  return JSON.stringify(Object.keys(params).sort().map((k) => [k, params[k]]));
}

export async function cacheKey(route: string, params: Record<string, string | number | boolean>, tier = ''): Promise<string> {
  return `${NAMESPACE}${route}${tier ? `:${tier}` : ''}/${await sha256Hex(normalizeParams(params))}`;
}

export async function cacheGet<T>(key: string, store: CacheStore = defaultCacheStore, durable = false): Promise<T | null> {
  return store.get<T>(key, durable);
}

export async function cachePut<T>(key: string, value: T, ttlS: number, store: CacheStore = defaultCacheStore, durable = false): Promise<void> {
  await store.put(key, value, ttlS, durable);
}

export interface Fetched<T> {
  data: T;
  source: DataSource;
  sourceUpdatedAt?: number;
}

export interface CachedOptions<T> {
  route: string;
  params: Record<string, string | number | boolean>;
  /** Fresh TTL (s). */
  ttlS: number;
  /** Last-good TTL (s); omitted = no stale-if-error copy. */
  lastGoodTtlS?: number;
  /** TTL (s) for empty answers (no route, no exits). */
  negativeTtlS?: number;
  isEmpty?: (data: T) => boolean;
  /** Long-lived route: fresh and last-good copies may also go to KV (see the header). */
  durable?: boolean;
  /** Request-scoped store (cacheStoreFor); defaults to memory + Cache API. */
  store?: CacheStore;
  fetch: () => Promise<Fetched<T>>;
}

export interface CachedResult<T> {
  envelope: ApiEnvelope<T>;
  cache: CacheStatus;
}

interface ErrorMarker {
  status: number;
  code: ApiErrorCode;
  message: string;
}

/**
 * Cache-first fetch: fresh hit → HIT; upstream ok → MISS (fresh + last-good written);
 * upstream fails (or a 30 s error marker exists) → last-good with stale:true → STALE; otherwise
 * the mapped HttpError is thrown.
 */
export async function cached<T>(opts: CachedOptions<T>): Promise<CachedResult<T>> {
  const store = opts.store ?? defaultCacheStore;
  const durable = opts.durable ?? false;
  const freshKey = await cacheKey(opts.route, opts.params);
  const hit = await store.get<ApiEnvelope<T>>(freshKey, durable);
  if (hit) return { envelope: hit, cache: 'HIT' };

  const lastGoodKey = opts.lastGoodTtlS ? await cacheKey(opts.route, opts.params, 'lastgood') : null;
  const errKey = await cacheKey(opts.route, opts.params, 'err');
  const stale = async (): Promise<CachedResult<T> | null> => {
    if (!lastGoodKey) return null;
    const lg = await store.get<ApiEnvelope<T>>(lastGoodKey, durable);
    return lg ? { envelope: { ...lg, stale: true }, cache: 'STALE' } : null;
  };

  const marker = await store.get<ErrorMarker>(errKey);
  if (marker) {
    const s = await stale();
    if (s) return s;
    throw new HttpError(marker.status, marker.code, marker.message);
  }

  let fetched: Fetched<T>;
  try {
    fetched = await opts.fetch();
  } catch (error) {
    const http = toHttpError(error);
    if (http.status >= 500) {
      // A local throttle (our own 1 req/s spacing) is not an upstream failure: no 30 s marker,
      // so the client's retry a second later gets a real attempt.
      if (!isLocalThrottle(error)) await store.put<ErrorMarker>(errKey, { status: http.status, code: http.code, message: http.message }, TTL.upstreamError);
      const s = await stale();
      if (s) return s;
    }
    throw http;
  }

  const envelope: ApiEnvelope<T> = {
    data: fetched.data,
    source: fetched.source,
    fetchedAt: Date.now(),
    ...(fetched.sourceUpdatedAt !== undefined ? { sourceUpdatedAt: fetched.sourceUpdatedAt } : {}),
  };
  const empty = opts.isEmpty?.(fetched.data) ?? false;
  await store.put(freshKey, envelope, empty && opts.negativeTtlS ? opts.negativeTtlS : opts.ttlS, durable);
  if (lastGoodKey && opts.lastGoodTtlS && !empty) await store.put(lastGoodKey, envelope, opts.lastGoodTtlS, durable);
  return { envelope, cache: 'MISS' };
}
