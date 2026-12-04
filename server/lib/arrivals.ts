// Shared post-processing for both real-time routes (api-contract §6): drop arrivals more than
// 30 s in the past, keep at most 3 per (line, headsign) and 12 in total, sorted by `at`.
// Also applied to cache hits and last-good copies before they are served (§2.10 stale rule).
import type { Arrival } from '../../shared/types';

export const PAST_GRACE_MS = 30_000;
export const MAX_PER_DIRECTION = 3;
export const MAX_ARRIVALS = 12;

export function finalizeArrivals(arrivals: readonly Arrival[], now: number): Arrival[] {
  const sorted = arrivals
    .filter((a) => Number.isFinite(a.at) && a.at >= now - PAST_GRACE_MS)
    .sort((a, b) => a.at - b.at || a.line.localeCompare(b.line) || a.headsign.localeCompare(b.headsign));
  const perKey = new Map<string, number>();
  const out: Arrival[] = [];
  for (const a of sorted) {
    const key = `${a.line}|${a.headsign}`;
    const n = perKey.get(key) ?? 0;
    if (n >= MAX_PER_DIRECTION) continue;
    perKey.set(key, n + 1);
    out.push(a);
    if (out.length >= MAX_ARRIVALS) break;
  }
  return out;
}
