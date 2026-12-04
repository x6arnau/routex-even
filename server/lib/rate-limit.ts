// Per-client-IP sliding-window limits (api-contract §1, §2.11; architecture §9.4).
// v1 keeps the counters in isolate memory: adequate at low traffic, not a global guarantee.
// The Cloudflare Rate Limiting binding (or a Durable Object) replaces this before public launch.
// IPs are transient counter keys only: never logged, never cached, dropped after the window.

export const WINDOW_MS = 60_000;

/** Requests per 60 s per IP, by route bucket. */
export const LIMITS = {
  plan: 10,
  walk: 12,
  realtime: 30,
  poi: 30,
  default: 60,
} as const;

export type LimitBucket = keyof typeof LIMITS;

const MAX_KEYS = 10_000;
const hits = new Map<string, number[]>();

export interface LimitResult {
  ok: boolean;
  retryAfterS: number;
}

export function checkRateLimit(bucket: LimitBucket, ip: string, now = Date.now()): LimitResult {
  const key = `${bucket}|${ip}`;
  const since = now - WINDOW_MS;
  const list = (hits.get(key) ?? []).filter((t) => t > since);
  const limit = LIMITS[bucket];
  if (list.length >= limit) {
    hits.set(key, list);
    return { ok: false, retryAfterS: Math.max(1, Math.ceil((list[0] + WINDOW_MS - now) / 1000)) };
  }
  list.push(now);
  if (!hits.has(key) && hits.size >= MAX_KEYS) hits.clear();
  hits.set(key, list);
  return { ok: true, retryAfterS: 0 };
}

export function resetRateLimits(): void {
  hits.clear();
}
