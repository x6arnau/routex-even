// Engine ticker (navigation-engine §17): a real setInterval(250 ms) that emits exactly one tick
// per elapsed clock second, on the second boundary, with a catch-up loop. Replays are therefore
// identical whatever the timer jitter or the fake-clock speed. Also detects a suspension gap
// (> SUSPEND_GAP_S of real time without a wake) and reports it before the catch-up ticks.
import { DEFAULT_CONFIG } from '../engine/config';
import { monotonicNow, type Clock } from './clock';

export const TICK_INTERVAL_MS = 250;
/** Max ticks emitted per wake; beyond that the ticker skips ahead (no 10-minute catch-up storm). */
export const MAX_CATCH_UP = 600;

export interface TickerOptions {
  intervalMs?: number;
  maxCatchUp?: number;
  suspendGapMs?: number;
  realNow?: () => number;
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (handle: unknown) => void;
}

export interface TickerHandlers {
  /** One engine tick at exactly `now` (a multiple of 1000 ms). */
  tick(now: number): void;
  /** Real time passed without a wake (WebView suspended). */
  resumeGap?(now: number, gapMs: number): void;
}

export class Ticker {
  private next: number | null = null;
  private lastWakeReal: number | null = null;
  private handle: unknown = null;
  private readonly realNow: () => number;

  constructor(
    private readonly clock: Clock,
    private readonly handlers: TickerHandlers,
    private readonly options: TickerOptions = {},
  ) {
    this.realNow = options.realNow ?? monotonicNow;
  }

  start(): void {
    if (this.handle !== null) return;
    this.next = Math.floor(this.clock.now() / 1000) * 1000 + 1000;
    this.lastWakeReal = this.realNow();
    const set = this.options.setInterval ?? ((fn, ms) => setInterval(fn, ms));
    this.handle = set(() => this.wake(), this.options.intervalMs ?? TICK_INTERVAL_MS);
  }

  stop(): void {
    if (this.handle === null) return;
    const clear = this.options.clearInterval ?? ((h) => clearInterval(h as ReturnType<typeof setInterval>));
    clear(this.handle);
    this.handle = null;
  }

  /** Re-aligns to the clock (after the fake clock jumped, e.g. a checkpoint freeze). */
  resync(): void {
    this.next = Math.floor(this.clock.now() / 1000) * 1000 + 1000;
  }

  /** One timer wake; public for tests. Returns the number of ticks emitted. */
  wake(): number {
    const real = this.realNow();
    const gapMs = this.lastWakeReal === null ? 0 : real - this.lastWakeReal;
    this.lastWakeReal = real;
    const now = this.clock.now();
    if (gapMs > (this.options.suspendGapMs ?? DEFAULT_CONFIG.SUSPEND_GAP_S * 1000)) this.handlers.resumeGap?.(now, gapMs);
    if (this.next === null) this.next = Math.floor(now / 1000) * 1000 + 1000;
    const cap = this.options.maxCatchUp ?? MAX_CATCH_UP;
    let emitted = 0;
    while (this.next <= now && emitted < cap) {
      this.handlers.tick(this.next);
      this.next += 1000;
      emitted++;
    }
    if (this.next <= now) this.next = Math.floor(now / 1000) * 1000 + 1000; // skipped ahead
    return emitted;
  }
}
