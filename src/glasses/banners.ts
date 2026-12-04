// One banner slot, P1–P7 priority queue with dwell rules (hud-design §11). Pure and immutable:
// every function returns a new queue. Time comes in as `now` (epoch ms).
//
// Rules:
// - Higher priority pre-empts immediately; the same priority pre-empts too (newest wins).
// - A lower-priority banner only replaces another after the current one was shown for
//   BANNER_DWELL_MS (4 s). P1 ignores dwell (it always pre-empts: nothing is higher).
// - A pre-empted timed banner (P5–P7) is dropped; a pre-empted P2–P4 waits and returns when the
//   higher one clears, if still valid.
// - Timed banners expire after their duration (P2 30 s, P5 4 s, P6 8 s, or the item's own).
import type { Msg } from '../i18n';
import type { BannerView, TextColor } from './types';

export type BannerPriority = 1 | 2 | 3 | 4 | 5 | 6 | 7;

export const BANNER_DWELL_MS = 4_000;

/** Default lifetimes; P1, P3, P4 and P7 conditions last until cleared unless the item sets one. */
export const DEFAULT_DURATION_MS: Partial<Record<BannerPriority, number>> = {
  2: 30_000,
  5: 4_000,
  6: 8_000,
};

export interface BannerItem {
  /** Stable id: pushing the same id again replaces the item (e.g. a countdown update). */
  id: string;
  priority: BannerPriority;
  msg: Msg;
  color: TextColor;
  bordered?: boolean;
  /** Lifetime from when it is first shown; overrides DEFAULT_DURATION_MS. */
  durationMs?: number;
}

interface Shown {
  item: BannerItem;
  shownAt: number;
}

export interface BannerQueue {
  current: Shown | null;
  /** Waiting items, in arrival order. */
  waiting: BannerItem[];
  /** When the last banner went away (dwell gate for a lower-priority successor). */
  lastShownAt: number | null;
  lastPriority: BannerPriority | null;
}

export function createBannerQueue(): BannerQueue {
  return { current: null, waiting: [], lastShownAt: null, lastPriority: null };
}

function isTimed(p: BannerPriority): boolean {
  return p >= 5;
}

function durationOf(item: BannerItem): number | undefined {
  return item.durationMs ?? DEFAULT_DURATION_MS[item.priority];
}

/** Lower number = more important. */
function outranks(a: BannerItem, b: BannerItem): boolean {
  return a.priority <= b.priority;
}

function pickNext(waiting: BannerItem[]): BannerItem | null {
  let best: BannerItem | null = null;
  for (const item of waiting) {
    // Same priority: the newest (later in the array) wins.
    if (!best || item.priority <= best.priority) best = item;
  }
  return best;
}

function promote(q: BannerQueue, now: number): BannerQueue {
  if (q.current) return q;
  const next = pickNext(q.waiting);
  if (!next) return q;
  // Dwell: a lower-priority successor waits until the previous banner had its 4 s.
  if (
    q.lastShownAt !== null &&
    q.lastPriority !== null &&
    next.priority > q.lastPriority &&
    next.priority !== 1 &&
    now - q.lastShownAt < BANNER_DWELL_MS
  ) {
    return q;
  }
  return {
    ...q,
    current: { item: next, shownAt: now },
    waiting: q.waiting.filter((w) => w !== next),
    lastShownAt: now,
    lastPriority: next.priority,
  };
}

/** Adds or replaces (same id) a banner. */
export function pushBanner(q: BannerQueue, item: BannerItem, now: number): BannerQueue {
  // Same id already showing: update the content in place (keep shownAt and its dwell).
  if (q.current?.item.id === item.id) {
    return { ...q, current: { item, shownAt: q.current.shownAt } };
  }
  const waiting = q.waiting.filter((w) => w.id !== item.id);
  const cur = q.current;
  if (!cur) return promote({ ...q, waiting: [...waiting, item] }, now);

  if (outranks(item, cur.item)) {
    // Pre-empt: timed banners are dropped, P1–P4 wait to return.
    const keep = isTimed(cur.item.priority) ? waiting : [...waiting, cur.item];
    return { ...q, current: { item, shownAt: now }, waiting: keep, lastShownAt: now, lastPriority: item.priority };
  }
  return { ...q, waiting: [...waiting, item] };
}

/** Removes a banner (its condition ended). */
export function clearBanner(q: BannerQueue, id: string, now: number): BannerQueue {
  const waiting = q.waiting.filter((w) => w.id !== id);
  if (q.current?.item.id !== id) return { ...q, waiting };
  return promote({ ...q, current: null, waiting, lastShownAt: q.current.shownAt }, now);
}

/** Expires timed banners and promotes waiting ones once dwell allows. */
export function tickBanners(q: BannerQueue, now: number): BannerQueue {
  let next = q;
  const cur = q.current;
  if (cur) {
    const d = durationOf(cur.item);
    if (d !== undefined && now - cur.shownAt >= d) {
      next = { ...q, current: null, lastShownAt: cur.shownAt };
    }
  }
  return promote(next, now);
}

export function activeBanner(q: BannerQueue): BannerItem | null {
  return q.current?.item ?? null;
}

export function toBannerView(item: BannerItem | null): BannerView | null {
  if (!item) return null;
  return { msg: item.msg, color: item.color, ...(item.bordered ? { bordered: true } : {}) };
}
