// The injected clock. Production reads Date.now(); dev swaps in src/dev/fake-clock.ts (start
// time + speed). Date and timers are never monkeypatched: the SDK wraps timers.
// This file (with i18n/format.ts, src/dev/*, scripts, server and tests) is on the allowlist for
// Date.now / new Date; the engine never reads the wall clock.

export interface Clock {
  /** Epoch ms ("fake" in dev scenarios). */
  now(): number;
  /** Fake-clock speed (1 = real time, 0 = frozen); always 1 in production. */
  readonly speed: number;
}

export const systemClock: Clock = {
  now: () => Date.now(),
  speed: 1,
};

/** Monotonic real time in ms, for throttles and suspension detection (never fake). */
export function monotonicNow(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}
