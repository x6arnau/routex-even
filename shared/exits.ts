// Station entrance / exit choice from walk-route geometry (navigation-engine §9.2, §13;
// api-contract §4.6 step 5). Shared by the Worker (/plan, when the planner gives no
// ENTER_STATION / EXIT_STATION step, e.g. Transitous) and the engine (selectEntrance /
// selectExit when the leg carries none), so both pick the same access.
import { bearingDeg, haversineM, pathLengthM, signedDeltaDeg } from './geo';
import type { LatLon, StationExit } from './types';

/** Defaults (engine config ENTRANCE_MATCH_M / EXIT_LOOKAHEAD_M / EXIT_TIE_M, navigation-engine §19). */
export const ENTRANCE_MATCH_M = 60;
export const EXIT_LOOKAHEAD_M = 80;
export const EXIT_TIE_M = 20;
/** §9.2: the approach side is read from the route point this far before its end (engine APPROACH_BACK_M). */
export const APPROACH_BACK_M = 50;
/** §9.2 / §13 lift preference: an access with a lift is preferred within this much extra distance (EXIT_LIFT_EXTRA_M). */
export const LIFT_EXTRA_M = 100;

/** The point `s` metres along a polyline (its end if shorter). */
export function pointAlong(points: readonly LatLon[], s: number): LatLon {
  if (points.length === 0) throw new Error('empty polyline');
  let left = Math.max(0, s);
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const d = haversineM(a, b);
    if (d >= left && d > 0) {
      const t = left / d;
      return { lat: a.lat + t * (b.lat - a.lat), lon: a.lon + t * (b.lon - a.lon) };
    }
    left -= d;
  }
  return points[points.length - 1];
}

/** Step-free access: a lift (`kind = elevator`) or flagged accessible. Drives the `(ascensor / lift)` label. */
export function hasLift(exit: Pick<StationExit, 'kind' | 'accessible'>): boolean {
  return exit.kind === 'elevator' || exit.accessible === true;
}

function byDistance(exits: readonly StationExit[], p: LatLon): StationExit[] {
  return [...exits].sort((a, b) => haversineM(a.location, p) - haversineM(b.location, p) || a.id.localeCompare(b.id));
}

function nearest(exits: readonly StationExit[], p: LatLon): StationExit {
  return byDistance(exits, p)[0];
}

/**
 * With the lift preference on and `chosen` without a lift: the access with a lift whose distance
 * to `ref` exceeds `chosen`'s by at most `extraM` (closest first); else `chosen`. Information
 * only: v1 does not route step-free (product-spec L01).
 */
export function preferLiftAccess(chosen: StationExit, exits: readonly StationExit[], ref: LatLon, extraM: number = LIFT_EXTRA_M): StationExit {
  if (hasLift(chosen)) return chosen;
  const base = haversineM(chosen.location, ref);
  const lift = byDistance(exits.filter((e) => e.id !== chosen.id && hasLift(e)), ref)[0];
  return lift && haversineM(lift.location, ref) - base <= extraM ? lift : chosen;
}

export interface EntranceOptions {
  matchM: number;
  /** The user's position (the walk start at plan time). */
  user?: LatLon;
  /** Station centroid: enables the approach-side rule when the route ends away from every access. */
  centroid?: LatLon;
  /** The approach side is read from the route point this far before its end (default APPROACH_BACK_M). */
  backM?: number;
}

/**
 * §9.2: the access nearest the walk route end `E` if within `matchM` (routers usually end at an
 * access node). Otherwise (the route ends at the station centroid) the access nearest the user
 * among those on the approach side: bearing from the centroid within ±90° of the bearing from
 * the centroid to the route point `backM` (APPROACH_BACK_M) before `E`. Fallback: nearest the user.
 */
export function pickEntrance(walkPoints: readonly LatLon[], exits: readonly StationExit[], opts: EntranceOptions): StationExit | undefined {
  if (!exits.length || !walkPoints.length) return undefined;
  const end = walkPoints[walkPoints.length - 1];
  const byEnd = nearest(exits, end);
  if (haversineM(byEnd.location, end) <= opts.matchM) return byEnd;
  const user = opts.user ?? walkPoints[0];
  if (opts.centroid && walkPoints.length >= 2) {
    const back = pointAlong(walkPoints, Math.max(0, pathLengthM(walkPoints) - (opts.backM ?? APPROACH_BACK_M)));
    if (haversineM(back, opts.centroid) > 1) {
      const side = bearingDeg(opts.centroid, back);
      const facing = exits.filter((e) => Math.abs(signedDeltaDeg(side, bearingDeg(opts.centroid as LatLon, e.location))) <= 90);
      if (facing.length) return nearest(facing, user);
    }
  }
  return nearest(exits, user);
}

/**
 * §13: the access nearest the point `lookaheadM` along the following walk leg; candidates within
 * `tieM` of the best go to the one closer to `dest` (the final destination), then the lower id.
 */
export function pickExit(walkPoints: readonly LatLon[], exits: readonly StationExit[], opts: { lookaheadM: number; tieM: number; dest: LatLon }): StationExit | undefined {
  if (!exits.length || !walkPoints.length) return undefined;
  const target = pointAlong(walkPoints, opts.lookaheadM);
  const scored = exits.map((e) => ({ e, d: haversineM(e.location, target) })).sort((a, b) => a.d - b.d);
  const best = scored[0];
  const tied = scored.filter((s) => s.d - best.d <= opts.tieM);
  tied.sort((a, b) => haversineM(a.e.location, opts.dest) - haversineM(b.e.location, opts.dest) || a.e.id.localeCompare(b.e.id));
  return tied[0].e;
}
