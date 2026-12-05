// Per-upstream request spacing (api-contract §2.11, data-sources "Outbound budget"): the FOSSGIS
// Valhalla and OSRM servers and Transitous ask for at most 1 request/s. A request reserves the
// next free slot of its host and waits for it; if the wait would exceed `maxWaitMs` (2 s) it
// takes no slot and the caller moves on (Valhalla → OSRM → client-side derived turns).
// Per isolate in v1, like the client limits (architecture §9.4): a Durable Object makes it
// global before public launch. The clock is injectable so tests never really sleep.

export const UPSTREAM_MIN_INTERVAL_MS = 1000;
export const UPSTREAM_MAX_WAIT_MS = 2000;

export interface GuardClock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

const realClock: GuardClock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

let clock: GuardClock = realClock;
const nextFree = new Map<string, number>();

/** The guard clock's now (virtual in tests): budgets measured against the slot waits use it. */
export function guardNow(): number {
  return clock.now();
}

/** Tests: a virtual clock (sleep advances it instead of waiting). */
export function setGuardClock(c: GuardClock | null): void {
  clock = c ?? realClock;
}

export function resetUpstreamGuards(): void {
  nextFree.clear();
}

export interface SlotOptions {
  minIntervalMs?: number;
  maxWaitMs?: number;
}

/**
 * Waits for the next slot of `host` (≥ minIntervalMs after the previous one). Resolves false,
 * without reserving anything, when that slot is more than maxWaitMs away.
 */
export async function acquireUpstreamSlot(host: string, opts: SlotOptions = {}): Promise<boolean> {
  const min = opts.minIntervalMs ?? UPSTREAM_MIN_INTERVAL_MS;
  const maxWait = opts.maxWaitMs ?? UPSTREAM_MAX_WAIT_MS;
  const now = clock.now();
  const start = Math.max(now, nextFree.get(host) ?? Number.NEGATIVE_INFINITY);
  const wait = start - now;
  if (wait > maxWait) return false;
  nextFree.set(host, start + min);
  if (wait > 0) await clock.sleep(wait);
  return true;
}
