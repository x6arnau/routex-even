// Dev fake clock: starts at the `now` URL param (or the scenario start, else real now) and
// advances (performance.now() − t0) × speed. speed=0 freezes it. Date and timers are never
// patched (the SDK wraps timers); only code that reads the injected Clock sees fake time.
import { monotonicNow, type Clock } from '../runtime/clock';
import { DEV_SENTINEL } from './sentinel';

export const FAKE_CLOCK_MARKER = DEV_SENTINEL;

export class FakeClock implements Clock {
  private baseMs: number;
  private baseReal: number;
  private currentSpeed: number;

  constructor(
    startMs: number,
    speed: number,
    private readonly realNow: () => number = monotonicNow,
  ) {
    this.baseMs = startMs;
    this.baseReal = realNow();
    this.currentSpeed = Math.max(0, speed);
  }

  get speed(): number {
    return this.currentSpeed;
  }

  now(): number {
    return Math.round(this.baseMs + (this.realNow() - this.baseReal) * this.currentSpeed);
  }

  /** Changes the speed from now on (0 freezes). */
  setSpeed(speed: number): void {
    this.baseMs = this.now();
    this.baseReal = this.realNow();
    this.currentSpeed = Math.max(0, speed);
  }

  /** Jumps to `ms` (checkpoints). */
  set(ms: number): void {
    this.baseMs = ms;
    this.baseReal = this.realNow();
  }
}

/** `now` param, else the scenario start, else the real time. */
export function createFakeClock(params: { now?: number; speed: number }, scenarioStart?: number): FakeClock {
  return new FakeClock(params.now ?? scenarioStart ?? Date.now(), params.speed);
}
