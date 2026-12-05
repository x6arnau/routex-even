// Dev-only mock GPS (architecture §11.1, testing §4.1). Pull-based: the ticker calls
// pump(now, context) once per fake second and the mock emits the fix due at that instant, so a
// replay is identical whatever the timer jitter or clock speed. Reached only through
// `if (import.meta.env.DEV) await import(...)`.
//
// Modes:
//   static  fixed position (lat, lng, acc)
//   route   walks the ACTIVE walk leg at 1.4 m/s (`walkSpeed=`) with seeded ±5 m noise, accuracy 8–15 m, speed
//           and heading; silent underground; resumes at the chosen exit (else the walk leg start)
//           `surfaceAfterS` after surfacing starts; `offrouteM` adds a 40 m perpendicular excursion after N metres (held for
//           `offrouteHoldM`, default 40 m) and
//           `reverseM` turns the walker around after N metres (walks back towards the leg start,
//           course flipped), both once, on the first walk leg only: after a reroute (a new leg
//           geometry, a new context key) the walker follows the new route
//   trace   replays tests/fixtures/traces/<id>.json ({meta, fixes:[{t, lat, lng, acc, speed?, heading?}]})
// Common: gapS drops fixes between two seconds after the clock start; headingOff strips heading.
import type { LatLon } from '../../shared/types';
import { signedUnit, unit } from '../dev/prng';
import { DEV_SENTINEL } from '../dev/sentinel';
import { bearingAt, decodeGeom, normalizeDeg, pointAt } from '../engine/geo';
import type { Fix, LocationContext, LocationSource, LocationStartOptions } from './types';

export const MOCK_GPS_MARKER = DEV_SENTINEL;

export const MOCK_WALK_SPEED_MPS = 1.4;
export const MOCK_NOISE_M = 5;
export const OFFROUTE_EXCURSION_M = 40;
export const OFFROUTE_RAMP_M = 20;
export const OFFROUTE_HOLD_M = 40;

export interface TraceFix {
  /** Seconds since the trace start. */
  t: number;
  lat: number;
  lng: number;
  acc: number;
  speed?: number;
  heading?: number;
}

export interface TraceFile {
  meta: { id: string; synthetic: boolean };
  fixes: TraceFix[];
}

export type MockMode = 'static' | 'route' | 'trace';

export interface MockGpsOptions {
  mode: MockMode;
  /** Static position, and the idle position before a journey (route mode). */
  origin: LatLon;
  accuracyM?: number;
  seed: number;
  /** Fake-clock start (trace t = 0, gpsGap seconds). */
  startMs: number;
  gapS?: [number, number];
  headingOff?: boolean;
  offrouteM?: number;
  /** Metres the excursion holds at 40 m (dev `offrouteHold=`, default OFFROUTE_HOLD_M). */
  offrouteHoldM?: number;
  /** Turn around after this many metres of the first walk leg (dev `reverse=`). */
  reverseM?: number;
  trace?: TraceFile;
  /** Seconds underground after an EXITING starts before the first fix at the exit. */
  surfaceAfterS?: number;
  /** Route-mode walking speed (dev `walkSpeed=`), default MOCK_WALK_SPEED_MPS. */
  speedMps?: number;
  /** Current fake time (for once()). */
  now: () => number;
}

export class MockGps implements LocationSource {
  readonly name = 'mock';
  private readonly listeners = new Set<(fix: Fix) => void>();
  private intervalMs = 0;
  private lastEmitAt = Number.NEGATIVE_INFINITY;
  /** Last noise-free position (idle phases stay here; noise never accumulates). */
  private lastBase: LatLon;
  private lastContext: LocationContext = { phase: 'idle', since: 0, key: 'idle' };
  private traceIndex = -1;
  /** The first walk context: the only one the excursion / reversal applies to. */
  private firstWalkKey: string | null = null;

  constructor(private readonly options: MockGpsOptions) {
    this.lastBase = options.origin;
  }

  async start(options: LocationStartOptions): Promise<boolean> {
    this.intervalMs = options.intervalMs;
    return true;
  }

  async stop(): Promise<void> {
    this.intervalMs = 0;
  }

  async once(): Promise<Fix | null> {
    return this.fixAt(this.options.now(), this.lastContext);
  }

  onFix(callback: (fix: Fix) => void): () => void {
    this.listeners.add(callback);
    return () => this.listeners.delete(callback);
  }

  pump(now: number, context: LocationContext): void {
    this.lastContext = context;
    if (this.intervalMs <= 0) return;
    if (now - this.lastEmitAt < this.intervalMs) return;
    const fix = this.fixAt(now, context);
    if (!fix) return;
    this.lastEmitAt = now;
    for (const cb of this.listeners) cb(fix);
  }

  /** The fix at `now` for `context` (null = no fix: underground, gap, before the first trace point). */
  fixAt(now: number, context: LocationContext): Fix | null {
    const elapsedS = (now - this.options.startMs) / 1000;
    const gap = this.options.gapS;
    if (gap && elapsedS >= gap[0] && elapsedS < gap[1]) return null;

    let fix: Fix | null;
    switch (this.options.mode) {
      case 'static':
        fix = { latitude: this.options.origin.lat, longitude: this.options.origin.lon, accuracy: this.options.accuracyM ?? 10, timestamp: now };
        break;
      case 'trace':
        fix = this.traceFix(now, elapsedS);
        break;
      default:
        fix = this.routeFix(now, context);
    }
    if (!fix) return null;
    if (this.options.headingOff) {
      const { heading: _drop, ...rest } = fix;
      return rest;
    }
    return fix;
  }

  private traceFix(now: number, elapsedS: number): Fix | null {
    const fixes = this.options.trace?.fixes ?? [];
    let i = this.traceIndex;
    while (i + 1 < fixes.length && fixes[i + 1].t <= elapsedS) i++;
    if (i < 0 || i === this.traceIndex) return null;
    this.traceIndex = i;
    const f = fixes[i];
    return {
      latitude: f.lat,
      longitude: f.lng,
      accuracy: f.acc,
      timestamp: now,
      ...(f.speed !== undefined ? { speed: f.speed } : {}),
      ...(f.heading !== undefined ? { heading: f.heading } : {}),
    };
  }

  private noisy(now: number, base: LatLon, extraEastM = 0, extraNorthM = 0): Fix {
    const second = Math.floor(now / 1000);
    const seed = this.options.seed;
    const k = 111_320;
    const east = signedUnit(seed, second, 1) * MOCK_NOISE_M + extraEastM;
    const north = signedUnit(seed, second, 2) * MOCK_NOISE_M + extraNorthM;
    const lat = base.lat + north / k;
    const lon = base.lon + east / (k * Math.cos((base.lat * Math.PI) / 180));
    const accuracy = Math.round(8 + unit(seed, second, 3) * 7);
    return { latitude: round6(lat), longitude: round6(lon), accuracy, timestamp: now };
  }

  private routeFix(now: number, context: LocationContext): Fix | null {
    switch (context.phase) {
      case 'underground':
        return null;
      case 'surfacing': {
        const waitS = this.options.surfaceAfterS ?? 40;
        if (!context.leg || now - context.since < waitS * 1000) return null;
        this.lastBase = context.at ?? context.leg.from.location;
        return this.noisy(now, this.lastBase);
      }
      case 'walk': {
        if (!context.leg) return this.noisy(now, this.lastBase);
        this.firstWalkKey ??= context.key;
        const first = context.key === this.firstWalkKey;
        const geom = decodeGeom(context.leg.geometry);
        const speed = this.options.speedMps ?? MOCK_WALK_SPEED_MPS;
        const walked = Math.max(0, ((now - context.since) / 1000) * speed);
        const turnAt = first ? this.options.reverseM : undefined;
        const reversed = turnAt !== undefined && walked > turnAt;
        const along = reversed ? Math.max(0, turnAt - (walked - turnAt)) : Math.min(geom.length, walked);
        const base = pointAt(geom, along);
        this.lastBase = base;
        const lineDeg = bearingAt(geom, Math.min(along, Math.max(0, geom.length - 0.5)));
        const heading = reversed ? lineDeg + 180 : lineDeg;
        const offset = first ? this.offrouteOffset(walked) : 0;
        const perp = ((lineDeg + 90) * Math.PI) / 180;
        const fix = this.noisy(now, base, Math.sin(perp) * offset, Math.cos(perp) * offset);
        const moving = reversed ? along > 0 : walked < geom.length;
        return { ...fix, speed: moving ? speed : 0, ...(moving ? { heading: Math.round(normalizeDeg(heading)) } : {}) };
      }
      default:
        return this.noisy(now, this.lastBase);
    }
  }

  /** 0 → 40 m over 20 m, 40 m for `offrouteHoldM` (40 m), back to 0 over 20 m, starting `offrouteM` into the walk. */
  private offrouteOffset(walkedM: number): number {
    const start = this.options.offrouteM;
    if (start === undefined) return 0;
    const hold = this.options.offrouteHoldM ?? OFFROUTE_HOLD_M;
    const x = walkedM - start;
    if (x <= 0) return 0;
    if (x < OFFROUTE_RAMP_M) return (x / OFFROUTE_RAMP_M) * OFFROUTE_EXCURSION_M;
    if (x < OFFROUTE_RAMP_M + hold) return OFFROUTE_EXCURSION_M;
    const back = x - OFFROUTE_RAMP_M - hold;
    return back < OFFROUTE_RAMP_M ? OFFROUTE_EXCURSION_M * (1 - back / OFFROUTE_RAMP_M) : 0;
  }
}

function round6(v: number): number {
  return Math.round(v * 1e6) / 1e6;
}
