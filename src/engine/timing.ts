// Timing (navigation-engine §4.3, §9.3, §10, §11, §14): walking ETA, departure targeting,
// boarding, on-board dead reckoning and the "only just / run" status. Pure; `now` is an input.
import type { Arrival, IntermediateStop, Itinerary, Leg, StopRef } from '../../shared/types';
import type { EngineConfig } from './config';
import { decodeGeom, haversineM, nearestOnLine } from './geo';
import type { RideState, TargetDeparture } from './types';

// ─────────────────────────── Walking speed and ETA (§3.3, §4.3) ───────────────────────────

/** Planned walking speed of a leg, clamped to [0.8, 1.8] m/s (default 1.3 when unknown). */
export function planSpeedMps(leg: Leg, cfg: EngineConfig): number {
  const durS = (leg.end - leg.start) / 1000;
  const v = durS > 0 && leg.distanceM > 0 ? leg.distanceM / durS : cfg.WALK_SPEED_DEFAULT_MPS;
  return Math.min(cfg.WALK_SPEED_MAX_MPS, Math.max(cfg.WALK_SPEED_MIN_MPS, v));
}

export function walkSeconds(remainingM: number, leg: Leg, cfg: EngineConfig): number {
  return Math.max(0, remainingM) / planSpeedMps(leg, cfg);
}

// ─────────────────────────── Arrivals (§9.3, §10.2) ───────────────────────────

/** Case- and accent-insensitive comparison key. */
export function normName(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/gi, ' ')
    .trim()
    .toLowerCase();
}

/** Arrivals of the leg's line and direction (headsign, or any stop after boarding for short-turn trains). */
export function matchingArrivals(arrivals: readonly Arrival[], leg: Leg): Arrival[] {
  const line = (leg.line ?? '').toUpperCase();
  const accepted = new Set<string>([normName(leg.headsign ?? ''), normName(leg.to.name)]);
  for (const s of leg.intermediateStops ?? []) accepted.add(normName(s.name));
  return arrivals
    .filter((a) => a.line.toUpperCase() === line && accepted.has(normName(a.headsign)))
    .sort((a, b) => a.at - b.at);
}

/** The scheduled departure from the itinerary, as an Arrival (no realtime available). */
export function scheduledArrival(leg: Leg): Arrival {
  return { line: leg.line ?? '', headsign: leg.headsign ?? leg.to.name, at: leg.start, realtime: false, source: 'schedule' };
}

/** Earliest matching arrival that is still reachable (§10.2). */
export function pickTarget(arrivals: readonly Arrival[], now: number, minAt: number): Arrival | undefined {
  return arrivals.find((a) => a.at >= minAt && a.at >= now - 30_000);
}

/**
 * Target train for a SUBWAY leg (§10.2): the earliest matching arrival at or after `earliest`,
 * else the scheduled `leg.start` if that is still at or after `earliest`. Undefined when no
 * reachable train is known (no realtime and the scheduled departure has passed): a past time
 * is never a target, so boarding is never assumed from a train that left before the user got
 * there (#18).
 */
export function targetFor(legIndex: number, leg: Leg, arrivals: readonly Arrival[] | undefined, now: number, earliest: number): TargetDeparture | undefined {
  const matching = arrivals ? matchingArrivals(arrivals, leg) : [];
  const hit = pickTarget(matching, now, earliest);
  if (hit) return { legIndex, at: hit.at, realtime: hit.realtime, locked: false };
  if (leg.start >= earliest) return { legIndex, at: leg.start, realtime: false, locked: false };
  return undefined;
}

/** Boarding assumed once the target left + BOARD_GRACE_S (§10.3). */
export function targetDeparted(target: TargetDeparture, now: number, cfg: EngineConfig): boolean {
  return now >= target.at + cfg.BOARD_GRACE_S * 1000;
}

// ─────────────────────────── §14 Only just / run ───────────────────────────

export type DepartureStatus = 'ok' | 'only_just' | 'run' | 'missed';

export interface DepartureInput {
  departureAt: number;
  now: number;
  remainingWalkM: number;
  walkSpeedMps: number;
  /** STATION_ACCESS_S normally, 0 in TRANSFER (§12.2). */
  stationAccessS: number;
}

/** Instant evaluation (hysteresis is applied by the caller, slice 4). */
export function departureStatus(input: DepartureInput, cfg: EngineConfig): DepartureStatus {
  const tWalk = input.remainingWalkM / Math.max(0.1, input.walkSpeedMps) + input.stationAccessS;
  const slack = (input.departureAt - input.now) / 1000 - tWalk;
  if (slack >= cfg.ONLY_JUST_BUFFER_S) return 'ok';
  if (slack >= 0) return 'only_just';
  const tRun = input.remainingWalkM / cfg.RUN_SPEED_MPS + input.stationAccessS;
  const slackRun = (input.departureAt - input.now) / 1000 - tRun;
  if (slackRun >= 0 && input.remainingWalkM <= cfg.RUN_MAX_DISTANCE_M) return 'run';
  return 'missed';
}

// ─────────────────────────── §11 On-board dead reckoning ───────────────────────────

/** Stops S_0 … S_n of a SUBWAY leg (board, intermediates, alight). */
export function rideStops(leg: Leg): Array<StopRef | IntermediateStop> {
  return [leg.from, ...(leg.intermediateStops ?? []), leg.to];
}

/**
 * Per-stop offsets o_i in ms from the boarding stop: scheduled times when every intermediate stop
 * has one, otherwise proportional to the distance along the leg geometry (§11.1).
 */
export function rideOffsets(leg: Leg): number[] {
  const stops = rideStops(leg);
  const total = Math.max(0, leg.end - leg.start);
  const mids = leg.intermediateStops ?? [];
  if (mids.length > 0 && mids.every((s) => typeof s.at === 'number')) {
    const offsets = [0, ...mids.map((s) => Math.min(total, Math.max(0, (s.at as number) - leg.start))), total];
    for (let i = 1; i < offsets.length; i++) offsets[i] = Math.max(offsets[i], offsets[i - 1]);
    return offsets;
  }
  const along = stopAlongM(leg, stops);
  const end = along[along.length - 1] || 1;
  return along.map((a) => Math.round((a / end) * total));
}

function stopAlongM(leg: Leg, stops: ReadonlyArray<StopRef>): number[] {
  if (leg.geometry) {
    const geom = decodeGeom(leg.geometry);
    if (geom.length > 0) {
      const along = stops.map((s) => nearestOnLine(geom, geom.proj.toXY(s.location)).s);
      along[0] = 0;
      along[along.length - 1] = Math.max(along[along.length - 1], geom.length);
      for (let i = 1; i < along.length; i++) along[i] = Math.max(along[i], along[i - 1]);
      return along;
    }
  }
  const along = [0];
  for (let i = 1; i < stops.length; i++) along.push(along[i - 1] + haversineM(stops[i - 1].location, stops[i].location));
  return along;
}

export interface RideEstimate {
  /** n = number of stop gaps; stops are 0 … n. */
  n: number;
  /** Estimated arrival est_i at each stop (ms). */
  est: number[];
  /** Largest i with est_i ≤ now: the stop reached (0 at boarding). */
  reached: number;
  /** Largest i with est_i + DWELL ≤ now: the stop the train has left (−1 at boarding). */
  left: number;
  /** Stops still to arrive at, including the alighting stop. */
  stopsRemaining: number;
  /** Index of the next stop (n once the alighting stop is reached). */
  nextIndex: number;
  /** Position along the stops (0 … n, fractional between stops) for the progress bar. */
  position: number;
  /** (now − T0 − δ) / o_n clamped to [0, 1] (§11.3). */
  fraction: number;
  /** Train departed the stop before the alighting stop (or a one-stop ride): get-off alert (§11.4). */
  getOff: boolean;
  /** Alighting stop reached (now ≥ est_n). */
  atAlight: boolean;
  /** Auto-advance time: est_n + ALIGHT_GRACE_S (§11.5). */
  alightDeadline: number;
}

export function rideEstimate(ride: Pick<RideState, 't0' | 'deltaMs'>, offsets: readonly number[], now: number, cfg: EngineConfig): RideEstimate {
  const n = Math.max(1, offsets.length - 1);
  const dwell = cfg.DWELL_S * 1000;
  const est = offsets.map((o) => ride.t0 + o + ride.deltaMs);
  let reached = 0;
  let left = -1;
  for (let i = 0; i <= n; i++) {
    if (est[i] <= now) reached = i;
    if (i < n && est[i] + dwell <= now) left = i;
  }
  let position = reached;
  if (reached < n) {
    const leaveAt = est[reached] + dwell;
    const span = est[reached + 1] - leaveAt;
    position = reached + (span > 0 ? Math.min(1, Math.max(0, (now - leaveAt) / span)) : 0);
  }
  const total = offsets[n] || 1;
  const fraction = Math.min(1, Math.max(0, (now - ride.t0 - ride.deltaMs) / total));
  return {
    n,
    est,
    reached,
    left,
    stopsRemaining: n - reached,
    nextIndex: Math.min(n, reached + 1),
    position,
    fraction,
    getOff: n === 1 || left >= n - 1,
    atAlight: now >= est[n],
    alightDeadline: est[n] + cfg.ALIGHT_GRACE_S * 1000,
  };
}

/** Click "we are at the next stop now" (§11.2): k ← k + 1 and δ ← now − (T0 + o_k). */
export function reanchorNextStop(ride: RideState, offsets: readonly number[], now: number, cfg: EngineConfig): RideState {
  const estimate = rideEstimate(ride, offsets, now, cfg);
  const k = Math.min(estimate.n, estimate.reached + 1);
  return { ...ride, deltaMs: now - (ride.t0 + offsets[k]) };
}

// ─────────────────────────── Journey ETA (§4.3) ───────────────────────────

/**
 * Journey ETA: on the last walk leg `now + remaining walk`; otherwise the planned arrival shifted
 * by the on-board correction (realtime shifts arrive with slice 4).
 */
export function journeyEta(itinerary: Itinerary, legIndex: number, now: number, remainingLegS: number | null, deltaMs = 0): number {
  const last = legIndex >= itinerary.legs.length - 1;
  if (last && remainingLegS !== null) return Math.round(now + remainingLegS * 1000);
  return Math.max(now, itinerary.arrival + deltaMs);
}
