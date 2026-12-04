// Shared GTFS-RT snapshots from the FGC Opendatasoft portal (architecture §9.5, api-contract
// §2.11 and §6.2). One snapshot per dataset for the whole Worker, never one fetch per client
// request:
//
//  - fetched only on demand, at most once per `ttlS` (60 s for trip updates), with one fetch in
//    flight per dataset and isolate; the processed snapshot lives in the cache store (memory +
//    Cache API), so other isolates of the same data centre reuse it;
//  - the file URL is resolved from `/records?limit=1` → results[0].file.url, cached for `ttlS`
//    and re-resolved once when the file answers 404; only https URLs on the portal host are used;
//  - the bytes go through the PHP-prefix sanitizer (gtfs-rt.ts); a header older than 10 min marks
//    the snapshot stale;
//  - quota guard (5,000 requests/day, x-ratelimit-* headers): below 20 % remaining every TTL here
//    doubles; a 429 blocks the portal until the reset time (00:00 UTC unless the headers say
//    otherwise) and the previous snapshot is served stale, with no retry loop;
//  - any other failure caches a 30 s error marker and serves the previous snapshot stale (up to
//    `lastGoodS` after it was fetched), else throws.
import { cacheKey, TTL, type CacheStore } from './cache';
import { HttpError, UpstreamError } from './errors';
import { sanitizeFeed, type SanitizedFeed } from './gtfs-rt';
import type { RequestLog } from './log';
import { TIMEOUTS, upstreamFetch } from './upstream';
import type { Env } from '../types';

export const ODS_BASE = 'https://dadesobertes.fgc.cat/api/explore/v2.1/catalog/datasets';
const ODS_HOST = 'dadesobertes.fgc.cat';
const PROVIDER = 'fgc-ods';

/** Below this share of the daily quota every snapshot TTL doubles. */
export const QUOTA_LOW_SHARE = 0.2;

export interface SnapshotOptions<T> {
  /** ODS dataset id, e.g. 'trip-updates-gtfs_realtime'. */
  dataset: string;
  /** Snapshot lifetime (s), before the quota factor. */
  ttlS: number;
  /** How long after its fetch a snapshot may still be served stale (s). */
  lastGoodS: number;
  env: Env;
  log?: RequestLog | undefined;
  store: CacheStore;
  /** Turns the decoded feed into the stored value (must be JSON-serializable). */
  process(input: SanitizedFeed): T;
}

export interface Snapshot<T> {
  value: T;
  /** When the Worker fetched the file (epoch ms). */
  fetchedAt: number;
  /** header.timestamp × 1000. */
  sourceUpdatedAt: number;
  /** header.timestamp more than 10 min off. */
  old: boolean;
  prefixBytes: number;
}

export interface SnapshotResult<T> {
  snapshot: Snapshot<T>;
  /** Served from an expired/previous snapshot, or the feed itself is old. */
  stale: boolean;
  cache: 'HIT' | 'MISS' | 'STALE';
}

interface Quota {
  limit?: number;
  remaining?: number;
}

// Per-isolate state (resets with the isolate; tests call resetSnapshotState).
const urls = new Map<string, { url: string; exp: number }>();
const inFlight = new Map<string, Promise<Snapshot<unknown>>>();
let quota: Quota = {};
let blockedUntil = 0;

export function resetSnapshotState(): void {
  urls.clear();
  inFlight.clear();
  quota = {};
  blockedUntil = 0;
}

/** Test/diagnostic view of the quota guard. */
export function snapshotQuotaState(): { quota: Quota; blockedUntil: number; low: boolean } {
  return { quota: { ...quota }, blockedUntil, low: quotaLow() };
}

export function quotaLow(): boolean {
  return quota.limit !== undefined && quota.remaining !== undefined && quota.limit > 0 && quota.remaining < quota.limit * QUOTA_LOW_SHARE;
}

/** TTL factor of the quota guard (×2 below 20 % remaining). */
export function quotaFactor(): number {
  return quotaLow() ? 2 : 1;
}

function readQuota(res: Response): void {
  const limit = Number(res.headers.get('x-ratelimit-limit'));
  const remaining = Number(res.headers.get('x-ratelimit-remaining'));
  if (Number.isFinite(limit) && res.headers.has('x-ratelimit-limit')) quota.limit = limit;
  if (Number.isFinite(remaining) && res.headers.has('x-ratelimit-remaining')) quota.remaining = remaining;
}

/** Next 00:00 UTC after `now` (ODS quota reset). */
export function nextUtcMidnight(now: number): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
}

function resetTime(res: Response, now: number): number {
  const raw = res.headers.get('x-ratelimit-reset');
  const parsed = raw ? Date.parse(raw.replace(' ', 'T')) : NaN;
  if (Number.isFinite(parsed) && parsed > now) return parsed;
  const retry = Number(res.headers.get('Retry-After'));
  if (Number.isFinite(retry) && retry > 0) return now + retry * 1000;
  return nextUtcMidnight(now);
}

function quotaError(now: number): HttpError {
  const retryAfterS = Math.max(1, Math.ceil((blockedUntil - now) / 1000));
  return new HttpError(503, 'UPSTREAM_QUOTA', 'FGC open-data quota exhausted.', { retryAfterS });
}

/** Only https file URLs on the portal itself are fetched. */
export function safeFileUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' && u.hostname === ODS_HOST ? u.href : null;
  } catch {
    return null;
  }
}

class Deadline {
  readonly end: number;
  constructor(ms: number) {
    this.end = Date.now() + ms;
  }
  left(): number {
    return Math.max(250, this.end - Date.now());
  }
}

async function odsCall(url: string, opts: SnapshotOptions<unknown>, deadline: Deadline, accept: string): Promise<Response> {
  const res = await upstreamFetch(url, { provider: PROVIDER, timeoutMs: deadline.left(), env: opts.env, accept, ...(opts.log ? { log: opts.log } : {}) });
  readQuota(res);
  if (res.status === 429) {
    blockedUntil = resetTime(res, Date.now());
    opts.log?.note('fgc-quota-429');
    throw new UpstreamError(PROVIDER, 'quota', 429);
  }
  return res;
}

async function resolveUrl(opts: SnapshotOptions<unknown>, deadline: Deadline, force: boolean): Promise<string> {
  const cached = urls.get(opts.dataset);
  if (!force && cached && Date.now() < cached.exp) return cached.url;
  const res = await odsCall(`${ODS_BASE}/${encodeURIComponent(opts.dataset)}/records?limit=1`, opts, deadline, 'application/json');
  if (!res.ok) throw new UpstreamError(PROVIDER, 'http', res.status);
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new UpstreamError(PROVIDER, 'malformed', res.status);
  }
  const url = safeFileUrl((body as { results?: Array<{ file?: { url?: unknown } }> })?.results?.[0]?.file?.url);
  if (!url) {
    opts.log?.note('fgc-ods-no-file-url');
    throw new UpstreamError(PROVIDER, 'malformed', res.status);
  }
  urls.set(opts.dataset, { url, exp: Date.now() + opts.ttlS * quotaFactor() * 1000 });
  return url;
}

async function download(opts: SnapshotOptions<unknown>): Promise<Uint8Array> {
  const deadline = new Deadline(TIMEOUTS.fgcOds);
  let url = await resolveUrl(opts, deadline, false);
  let res = await odsCall(url, opts, deadline, 'application/octet-stream, */*');
  if (res.status === 404) {
    // The file id changed under a cached URL: resolve once more.
    opts.log?.note('fgc-ods-file-404');
    urls.delete(opts.dataset);
    url = await resolveUrl(opts, deadline, true);
    res = await odsCall(url, opts, deadline, 'application/octet-stream, */*');
  }
  if (!res.ok) throw new UpstreamError(PROVIDER, 'http', res.status);
  return new Uint8Array(await res.arrayBuffer());
}

async function fetchSnapshot<T>(opts: SnapshotOptions<T>): Promise<Snapshot<T>> {
  const bytes = await download(opts as SnapshotOptions<unknown>);
  const fetchedAt = Date.now();
  const decoded = sanitizeFeed(bytes, Math.floor(fetchedAt / 1000));
  if (!decoded) {
    opts.log?.note('fgc-undecodable');
    throw new UpstreamError(PROVIDER, 'malformed', 200);
  }
  if (decoded.prefixBytes > 0) opts.log?.note(`fgc-prefix-bytes:${decoded.prefixBytes}`);
  if (decoded.old) opts.log?.note('fgc-feed-old');
  return {
    value: opts.process(decoded),
    fetchedAt,
    sourceUpdatedAt: (decoded.feed.header.timestamp ?? 0) * 1000,
    old: decoded.old,
    prefixBytes: decoded.prefixBytes,
  };
}

/** The current snapshot of a dataset (see the header for the rules). */
export async function getSnapshot<T>(opts: SnapshotOptions<T>): Promise<SnapshotResult<T>> {
  const freshKey = await cacheKey(`snapshot:${opts.dataset}`, { v: 1 });
  const lastGoodKey = await cacheKey(`snapshot:${opts.dataset}`, { v: 1 }, 'lastgood');
  const errKey = await cacheKey(`snapshot:${opts.dataset}`, { v: 1 }, 'err');

  const fresh = await opts.store.get<Snapshot<T>>(freshKey);
  if (fresh) return { snapshot: fresh, stale: fresh.old, cache: 'HIT' };

  const previous = async (error: unknown): Promise<SnapshotResult<T>> => {
    const lg = await opts.store.get<Snapshot<T>>(lastGoodKey);
    if (lg) {
      opts.log?.note('fgc-snapshot-stale');
      return { snapshot: lg, stale: true, cache: 'STALE' };
    }
    if (error instanceof UpstreamError && error.kind === 'quota') throw quotaError(Date.now());
    throw error;
  };

  if (Date.now() < blockedUntil) {
    opts.log?.note('fgc-quota-blocked');
    return previous(new UpstreamError(PROVIDER, 'quota', 429));
  }
  if (await opts.store.get<{ at: number }>(errKey)) return previous(new UpstreamError(PROVIDER, 'http'));

  let job = inFlight.get(opts.dataset) as Promise<Snapshot<T>> | undefined;
  if (!job) {
    job = fetchSnapshot(opts);
    inFlight.set(opts.dataset, job as Promise<Snapshot<unknown>>);
    job.then(
      () => inFlight.delete(opts.dataset),
      () => inFlight.delete(opts.dataset),
    );
  }
  let snapshot: Snapshot<T>;
  try {
    snapshot = await job;
  } catch (error) {
    if (!(error instanceof UpstreamError && error.kind === 'quota')) {
      await opts.store.put(errKey, { at: Date.now() }, TTL.upstreamError);
    }
    return previous(error);
  }
  const factor = quotaFactor();
  if (factor > 1) opts.log?.note('fgc-quota-low');
  await opts.store.put(freshKey, snapshot, opts.ttlS * factor);
  await opts.store.put(lastGoodKey, snapshot, opts.lastGoodS * factor);
  return { snapshot, stale: snapshot.old, cache: 'MISS' };
}
