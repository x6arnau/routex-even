// Off-route detection and reroute decisions (navigation-engine §8). Pure.
//
//   threshold = max(OFFROUTE_MIN_M, accuracy)                                    25 m
//   off       ⇐ away for ≥ OFFROUTE_HOLD_S (4 s) and ≥ OFFROUTE_MIN_FIXES (2) good fixes
//   on again  ⇐ d ≤ OFFROUTE_RETURN_FACTOR · threshold (0.7) for OFFROUTE_RETURN_S (2 s)
//   away      =  d > threshold, or walking back ≥ TURN_AROUND_REROUTE_M (30 m) below the
//                progress peak (§4.2: "if it continues for 30 m, the off-route path reroutes")
//
// Only good fixes in WALK / REROUTING count; degraded fixes, a lost GPS and the suppression zones
// (≤ 20 m from a leg start that is a station exit, ≤ 30 m from a station entrance at the leg end)
// are "no evidence": the state is left as it is. A gap of more than OFFROUTE_HOLD_S between good
// fixes restarts the away run (a GPS gap is neither on- nor off-route, testing O7).
import type { Leg, LatLon } from '../../shared/types';
import type { EngineConfig } from './config';
import { decodeGeom, haversineM } from './geo';
import type { OffRouteState, RerouteState } from './types';

export function offRouteThreshold(accuracyM: number | undefined, cfg: EngineConfig): number {
  return Math.max(cfg.OFFROUTE_MIN_M, accuracyM ?? cfg.FIX_DEFAULT_ACCURACY_M);
}

export interface OffRouteInput {
  now: number;
  /** Cross-track distance of the smoothed position from the leg. */
  crossTrackM: number;
  accuracyM: number;
  /** Good fix (degraded fixes never count). */
  good: boolean;
  /** In a suppression zone or not in WALK / REROUTING. */
  suppressed: boolean;
  /** dropM of the walk progress (backward walk below the peak). */
  backM: number;
}

export function initialOffRoute(): OffRouteState {
  return { off: false, awayFixes: 0 };
}

/** One fix through the §8.1 hysteresis. */
export function updateOffRoute(prev: OffRouteState | undefined, inp: OffRouteInput, cfg: EngineConfig): OffRouteState {
  const s = prev ?? initialOffRoute();
  if (!inp.good || inp.suppressed) return s;
  const gapped = s.lastAt !== undefined && inp.now - s.lastAt > cfg.OFFROUTE_HOLD_S * 1000;
  const threshold = offRouteThreshold(inp.accuracyM, cfg);
  const away = inp.crossTrackM > threshold || inp.backM >= cfg.TURN_AROUND_REROUTE_M;
  if (away) {
    const fresh = s.awaySince === undefined || gapped;
    const awaySince = fresh ? inp.now : (s.awaySince as number);
    const awayFixes = fresh ? 1 : s.awayFixes + 1;
    const off = s.off || (inp.now - awaySince >= cfg.OFFROUTE_HOLD_S * 1000 && awayFixes >= cfg.OFFROUTE_MIN_FIXES);
    return { off, awaySince, awayFixes, lastAt: inp.now };
  }
  const back = inp.crossTrackM <= cfg.OFFROUTE_RETURN_FACTOR * threshold;
  if (s.off) {
    if (!back) return { off: true, awayFixes: s.awayFixes, lastAt: inp.now, ...(s.awaySince !== undefined ? { awaySince: s.awaySince } : {}) };
    const backSince = s.backSince !== undefined && !gapped ? s.backSince : inp.now;
    if (inp.now - backSince >= cfg.OFFROUTE_RETURN_S * 1000) return { off: false, awayFixes: 0, lastAt: inp.now };
    return { ...s, backSince, lastAt: inp.now };
  }
  // Not away (O1): the away timer resets.
  return { off: false, awayFixes: 0, lastAt: inp.now };
}

/**
 * §8.1 suppression zones of a walk leg: near its start when it starts at a station exit (the
 * previous leg is a SUBWAY ride), near its end when it ends at a station entrance (the next leg
 * is a SUBWAY ride).
 */
export function offRouteSuppressed(pos: LatLon, legs: readonly Leg[], walkIndex: number, cfg: EngineConfig): boolean {
  const leg = legs[walkIndex];
  if (!leg || leg.mode !== 'WALK') return true;
  const geom = decodeGeom(leg.geometry);
  const start = geom.points[0];
  const end = geom.points[geom.points.length - 1];
  if (legs[walkIndex - 1]?.mode === 'SUBWAY' && haversineM(pos, start) <= cfg.OFFROUTE_SUPPRESS_START_M) return true;
  if (legs[walkIndex + 1]?.mode === 'SUBWAY' && haversineM(pos, end) <= cfg.OFFROUTE_SUPPRESS_END_M) return true;
  return false;
}

/**
 * Earliest time of the next automatic reroute (§8.2): REROUTE_MIN_INTERVAL_S (15 s) after the
 * last one; after errors the back-off 15 → 30 → 60 s (failures 1 → 2 → 3+), reset on success.
 */
export function nextRerouteAt(r: RerouteState | undefined, cfg: EngineConfig): number {
  if (r?.lastAt === undefined) return Number.NEGATIVE_INFINITY;
  const f = r.failures;
  const intervalS = f <= 1 ? cfg.REROUTE_MIN_INTERVAL_S : Math.min(cfg.REROUTE_BACKOFF_MAX_S, cfg.REROUTE_MIN_INTERVAL_S * 2 ** (f - 1));
  return r.lastAt + intervalS * 1000;
}

/** Menu Reroute (#8): allowed REROUTE_MANUAL_MIN_S after the last reroute; else the seconds to wait. */
export function manualRerouteWaitS(r: RerouteState | undefined, now: number, cfg: EngineConfig): number {
  if (r?.lastAt === undefined) return 0;
  const left = r.lastAt + cfg.REROUTE_MANUAL_MIN_S * 1000 - now;
  return left > 0 ? Math.ceil(left / 1000) : 0;
}
