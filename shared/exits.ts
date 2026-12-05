// Station entrance / exit choice from walk-route geometry (navigation-engine §9.2, §13;
// api-contract §4.6 step 5). Shared by the Worker (/plan, when the planner gives no
// ENTER_STATION / EXIT_STATION step, e.g. Transitous) and the engine (selectEntrance /
// selectExit when the leg carries none), so both pick the same access.
import { haversineM } from './geo';
import type { LatLon, StationExit } from './types';

/** Defaults (engine config ENTRANCE_MATCH_M / EXIT_LOOKAHEAD_M / EXIT_TIE_M, navigation-engine §19). */
export const ENTRANCE_MATCH_M = 60;
export const EXIT_LOOKAHEAD_M = 80;
export const EXIT_TIE_M = 20;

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

function nearest(exits: readonly StationExit[], p: LatLon): StationExit {
  return [...exits].sort((a, b) => haversineM(a.location, p) - haversineM(b.location, p) || a.id.localeCompare(b.id))[0];
}

/**
 * §9.2 (simplified): the access nearest the walk route end if within `matchM` (routers usually
 * end at an access node), else the access nearest `user` (the walk start at plan time).
 */
export function pickEntrance(walkPoints: readonly LatLon[], exits: readonly StationExit[], opts: { matchM: number; user?: LatLon }): StationExit | undefined {
  if (!exits.length || !walkPoints.length) return undefined;
  const end = walkPoints[walkPoints.length - 1];
  const byEnd = nearest(exits, end);
  if (haversineM(byEnd.location, end) <= opts.matchM) return byEnd;
  return nearest(exits, opts.user ?? walkPoints[0]);
}

/**
 * §13: the access nearest the point `lookaheadM` along the following walk leg; candidates within
 * `tieM` of the best go to the one closer to `dest`, then the lower id.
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
