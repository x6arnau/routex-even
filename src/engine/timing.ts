// Timing (navigation-engine §4.3, §9.3, §10, §11, §14): walking ETA, departure targeting,
// boarding, on-board dead reckoning and the "only just / run" status. Pure; `now` is an input.
import type { Arrival, IntermediateStop, Itinerary, Leg, StopRef } from '../../shared/types';
import { DEFAULT_CONFIG, type EngineConfig } from './config';
import { decodeGeom, haversineM, nearestOnLine } from './geo';
import { etaSpeedMps } from './progress';
import type { ArrivalsEntry, DepartureStatus, DepartureTracking, PaceState, RideState, TargetDeparture } from './types';

export type { DepartureStatus } from './types';

// ─────────────────────────── Walking speed and ETA (§3.3, §4.3) ───────────────────────────

/** Planned walking speed of a leg, clamped to [0.8, 1.8] m/s (default 1.3 when unknown). */
export function planSpeedMps(leg: Leg, cfg: EngineConfig): number {
  const durS = (leg.end - leg.start) / 1000;
  const v = durS > 0 && leg.distanceM > 0 ? leg.distanceM / durS : cfg.WALK_SPEED_DEFAULT_MPS;
  return Math.min(cfg.WALK_SPEED_MAX_MPS, Math.max(cfg.WALK_SPEED_MIN_MPS, v));
}

/** Remaining walk time `remainingM / v_eta` (§4.3); `v_eta` blends the measured pace when known (§3.3). */
export function walkSeconds(remainingM: number, leg: Leg, cfg: EngineConfig, pace?: PaceState): number {
  return Math.max(0, remainingM) / etaSpeedMps(pace, planSpeedMps(leg, cfg), cfg);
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

/**
 * Station-name key for headsign matching: `normName` without the `Barcelona - ` prefix FGC puts
 * on its termini, with `Av.`/`Pl.` spelled out (FGC `Av. Tibidabo` = `Avinguda Tibidabo`).
 */
export function stopKey(value: string): string {
  return normName(value)
    .replace(/^barcelona /, '')
    .replace(/^av /, 'avinguda ')
    .replace(/^pl /, 'placa ');
}

/** Arrivals of the leg's line and direction (headsign, or any stop after boarding for short-turn trains). */
export function matchingArrivals(arrivals: readonly Arrival[], leg: Leg): Arrival[] {
  const line = (leg.line ?? '').toUpperCase();
  const accepted = new Set<string>([stopKey(leg.headsign ?? ''), stopKey(leg.to.name)]);
  for (const s of leg.intermediateStops ?? []) accepted.add(stopKey(s.name));
  accepted.delete('');
  return arrivals
    .filter((a) => a.line.toUpperCase() === line && accepted.has(stopKey(a.headsign)))
    .sort((a, b) => a.at - b.at);
}

/** The scheduled departure from the itinerary, as an Arrival (no realtime available). */
export function scheduledArrival(leg: Leg): Arrival {
  return { line: leg.line ?? '', headsign: leg.headsign ?? leg.to.name, at: leg.start, realtime: false, source: 'schedule' };
}

/**
 * Assumed headway per line (s) for the headway-based schedule of §14.3, used only when no
 * real-time train matches. Deliberately on the long side (an estimate that is too early would
 * mislead; one too late only means the train comes sooner). Assumption, not a timetable:
 * FGC values are the larger of the weekday and weekend daytime medians in the FGC static GTFS
 * (2026-12-04: L6 10–11 / 15 min, L7 7–8 / 15, L8 15–16 / 19–29, L12 10 / 10); TMB values are
 * unverified typical off-peak headways (TMB `horaris`, data-sources, would replace them).
 */
export const SCHEDULE_HEADWAY_S: Readonly<Record<string, number>> = {
  L1: 360, L2: 360, L3: 360, L4: 360, L5: 360,
  L9N: 600, L9S: 600, L10N: 600, L10S: 600, L11: 600,
  L6: 900, L7: 900, L8: 1200, L12: 600,
};
export const SCHEDULE_HEADWAY_DEFAULT_S = 600;

export function scheduleHeadwayS(line: string | undefined): number {
  return SCHEDULE_HEADWAY_S[(line ?? '').toUpperCase()] ?? SCHEDULE_HEADWAY_DEFAULT_S;
}

/**
 * The schedule of a SUBWAY leg without real time (§9.3, §14.3): the itinerary's departure, then
 * one estimated train per `scheduleHeadwayS` up to `horizonS` past max(now, leg.start). Every
 * train is `realtime: false` (`~` on the HUD); only the first is a timetable time.
 */
export function scheduledTrains(leg: Leg, now: number, horizonS = DEFAULT_CONFIG.MAX_WAIT_S): Arrival[] {
  const first = scheduledArrival(leg);
  const out = [first];
  const stepMs = scheduleHeadwayS(leg.line) * 1000;
  const until = Math.max(now, leg.start) + horizonS * 1000;
  for (let at = leg.start + stepMs; at <= until; at += stepMs) out.push({ ...first, at });
  return out;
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

export interface DepartureInput {
  departureAt: number;
  now: number;
  remainingWalkM: number;
  walkSpeedMps: number;
  /** STATION_ACCESS_S normally, 0 in TRANSFER (§12.2). */
  stationAccessS: number;
}

/** Instant evaluation, exact §14.1 formulas (hysteresis: `stepDepartureStatus`). */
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


// ─────────────────────────── §9.3 / §10.2 / §14 departure tracking ───────────────────────────

/** A realtime train is the same train in the next poll when its time moved by at most this. */
export const TRACK_TOLERANCE_MS = 60_000;
/** Two arrivals of the same direction closer than this are the same train ("next" skips it). */
export const SAME_TRAIN_MS = 30_000;
/** Real-time data older than this is replaced by the schedule (hud-design S6 edge states). */
export const REALTIME_SCHEDULE_AFTER_MS = 180_000;
/** Real-time data older than this (or `stale`) is shown dimmed with `~`. */
export const REALTIME_STALE_AFTER_MS = 45_000;

export interface Candidates {
  /**
   * Matching arrivals (sorted), or the schedule: the scheduled departure and the headway-estimated
   * trains after it (`scheduledTrains`).
   */
  list: Arrival[];
  /** `list` comes from a real-time answer. */
  realtime: boolean;
  /** That answer is stale (flag, error, or > 45 s old). */
  stale: boolean;
}

/**
 * The trains of a SUBWAY leg the engine and the HUD work with (§9.3 "no real-time" rule). An
 * empty answer (iMetro has no L9/L10 predictions; FGC trips it cannot attribute) falls back to
 * the schedule, so a missed train still has a next one (§14.3). The HUD lists only the first
 * scheduled train from the target on (view.ts): the estimated ones serve retargeting.
 */
export function legCandidates(leg: Leg, entry: ArrivalsEntry | undefined, now: number): Candidates {
  if (entry && now - entry.fetchedAt <= REALTIME_SCHEDULE_AFTER_MS) {
    const matched = matchingArrivals(entry.arrivals, leg);
    if (matched.length) {
      const stale = entry.stale === true || entry.error === true || now - entry.fetchedAt > REALTIME_STALE_AFTER_MS;
      return { list: matched, realtime: matched.some((a) => a.realtime), stale };
    }
  }
  return { list: scheduledTrains(leg, now), realtime: false, stale: false };
}

/** The train in `list` closest to `at` within `tolMs` (re-identifies the tracked train after a poll). */
export function findTrain(list: readonly Arrival[], at: number, tolMs = TRACK_TOLERANCE_MS): Arrival | undefined {
  let best: Arrival | undefined;
  for (const a of list) {
    const d = Math.abs(a.at - at);
    if (d <= tolMs && (!best || d < Math.abs(best.at - at))) best = a;
  }
  return best;
}

/** The first train after the one at `at` (a different train: more than SAME_TRAIN_MS later). */
export function nextTrainAfter(list: readonly Arrival[], at: number, now: number): Arrival | undefined {
  return list.find((a) => a.at > at + SAME_TRAIN_MS && a.at >= now - 30_000);
}

const STATUS_RANK: Record<DepartureStatus, number> = { ok: 0, only_just: 1, run: 2, missed: 3 };

/** Evaluations a worse status must hold, and seconds a better one must hold (§14.2). */
export const HYSTERESIS = { worseEvaluations: 2, betterS: 5 } as const;

/**
 * One hysteresis step (§14.2): a worse instant status applies after 2 consecutive evaluations
 * (2 s at one evaluation per tick), a better one after it held for 5 s. The first evaluation of a
 * departure applies at once.
 */
export function stepDepartureStatus(prev: DepartureTracking | undefined, legIndex: number, instant: DepartureStatus, now: number): DepartureTracking {
  if (!prev || prev.legIndex !== legIndex) return { legIndex, status: instant };
  if (instant === prev.status) {
    const { pending: _drop, ...rest } = prev;
    return rest;
  }
  const worse = STATUS_RANK[instant] > STATUS_RANK[prev.status];
  const pending = prev.pending && prev.pending.status === instant ? { ...prev.pending, count: prev.pending.count + 1 } : { status: instant, since: now, count: 1 };
  const ready = worse ? pending.count >= HYSTERESIS.worseEvaluations : now - pending.since >= HYSTERESIS.betterS * 1000;
  if (!ready) return { ...prev, pending };
  return { legIndex, status: instant, ...(prev.otherRoute ? { otherRoute: true } : {}) };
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
