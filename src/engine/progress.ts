// Location processing and walking progress (navigation-engine §3.1, §4, §5.1, §5.3).
// Pure functions over plain data. Kalman smoothing, turn-around and off-route come in slice 5;
// this slice snaps the raw (accepted) fix.
import type { LatLon, Leg, Maneuver } from '../../shared/types';
import type { EngineConfig } from './config';
import {
  decodeGeom,
  distXY,
  haversineM,
  nearestOnLine,
  projectOnSegment,
  type LineGeom,
  type SegmentProjection,
} from './geo';
import type { AcceptedFix, Fix, GpsStatus, PaceState, WalkProgress } from './types';

// ─────────────────────────── §3.1 Fix acceptance ───────────────────────────

export type FixVerdict =
  | { quality: 'good' | 'degraded'; fix: AcceptedFix; gps: GpsStatus }
  | { quality: 'rejected'; reason: 'invalid' | 'order' | 'stale' | 'accuracy' | 'jump'; gps: GpsStatus };

export function acceptFix(fix: Fix, gps: GpsStatus, now: number, cfg: EngineConfig): FixVerdict {
  const { latitude: lat, longitude: lon } = fix;
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180 || (lat === 0 && lon === 0)) {
    return { quality: 'rejected', reason: 'invalid', gps };
  }
  const at = typeof fix.timestamp === 'number' && Number.isFinite(fix.timestamp) ? fix.timestamp : now;
  if (gps.last && at <= gps.last.at) return { quality: 'rejected', reason: 'order', gps };
  if (now - at > cfg.FIX_MAX_AGE_S * 1000) return { quality: 'rejected', reason: 'stale', gps };

  const accuracyM = typeof fix.accuracy === 'number' && fix.accuracy >= 0 ? fix.accuracy : cfg.FIX_DEFAULT_ACCURACY_M;
  if (accuracyM > cfg.FIX_DEGRADED_ACCURACY_M) return { quality: 'rejected', reason: 'accuracy', gps };
  const quality = accuracyM <= cfg.FIX_MAX_ACCURACY_M ? 'good' : 'degraded';

  const accepted: AcceptedFix = {
    lat,
    lon,
    accuracyM,
    at,
    quality,
    ...(typeof fix.speed === 'number' && fix.speed >= 0 ? { speed: fix.speed } : {}),
    ...(typeof fix.heading === 'number' && Number.isFinite(fix.heading) ? { heading: fix.heading } : {}),
  };

  // Jump check against the last good fix (§3.1): distance not explained by both accuracies.
  const prev = gps.lastGood;
  if (prev) {
    const dt = Math.max(0.001, (at - prev.at) / 1000);
    const unexplained = haversineM(prev, accepted) - prev.accuracyM - accuracyM;
    if (unexplained > cfg.MAX_WALK_SPEED_MPS * dt) {
      const run = gps.jumpRun;
      const agrees = run && haversineM(run, accepted) <= Math.max(accuracyM, cfg.FIX_DEFAULT_ACCURACY_M) + cfg.MAX_WALK_SPEED_MPS * dt;
      const count = agrees ? run.count + 1 : 1;
      if (count < cfg.JUMP_CONFIRM_FIXES) {
        return { quality: 'rejected', reason: 'jump', gps: { ...gps, jumpRun: { lat, lon, count } } };
      }
    }
  }

  const next: GpsStatus = {
    state: quality === 'good' ? 'ok' : 'weak',
    last: accepted,
    lastGood: quality === 'good' ? accepted : gps.lastGood,
  };
  return { quality, fix: accepted, gps: next };
}

/** `lost` when no good fix arrived for FIX_LOST_S (§3.1). */
export function gpsAfterTick(gps: GpsStatus, now: number, cfg: EngineConfig): GpsStatus {
  if (!gps.lastGood) return gps.state === 'none' ? gps : { ...gps, state: 'none' };
  const lost = now - gps.lastGood.at > cfg.FIX_LOST_S * 1000;
  if (lost && gps.state !== 'lost') return { ...gps, state: 'lost' };
  return gps;
}

// ─────────────────────────── §3.3 Speed and v_eta ───────────────────────────

/** A sample gap longer than this is not counted as moving time (fix gaps, tunnels). */
const PACE_MAX_GAP_S = 10;

/**
 * One good fix of a walking state → the pace (§3.3): sample `v_fix` (fix.speed), else `v_derived`
 * over ≥ SPEED_DERIVE_MIN_S from the reference fix; `v` = EMA of the samples; moving at
 * ≥ MOVING_MIN_MPS, stationary after STATIONARY_HOLD_S below STATIONARY_MAX_MPS; `v_user` = EMA
 * of the samples taken while moving, `movingS` the time spent moving. Raw accepted fixes for now
 * (the Kalman smoothing of §3.2 is slice 5).
 */
export function updatePace(pace: PaceState | undefined, fix: AcceptedFix, cfg: EngineConfig): PaceState {
  const prev: PaceState = pace ?? { movingS: 0, moving: false };
  let sample = fix.speed;
  let ref = prev.ref;
  if (!ref || fix.at <= ref.at) ref = { lat: fix.lat, lon: fix.lon, at: fix.at };
  else if ((fix.at - ref.at) / 1000 >= cfg.SPEED_DERIVE_MIN_S) {
    sample ??= haversineM(ref, fix) / ((fix.at - ref.at) / 1000);
    ref = { lat: fix.lat, lon: fix.lon, at: fix.at };
  }
  if (sample === undefined) return { ...prev, ref };
  sample = Math.min(cfg.MAX_WALK_SPEED_MPS, Math.max(0, sample));
  const a = cfg.SPEED_EMA_ALPHA;
  const v = prev.v === undefined ? sample : a * sample + (1 - a) * prev.v;
  let moving = prev.moving;
  let slowSince = v < cfg.STATIONARY_MAX_MPS ? (prev.slowSince ?? fix.at) : undefined;
  if (v >= cfg.MOVING_MIN_MPS) moving = true;
  else if (slowSince !== undefined && fix.at - slowSince >= cfg.STATIONARY_HOLD_S * 1000) moving = false;
  const gapS = prev.lastAt !== undefined ? (fix.at - prev.lastAt) / 1000 : 0;
  const next: PaceState = { ...prev, v, moving, ref, lastAt: fix.at, movingS: prev.movingS };
  if (slowSince !== undefined) next.slowSince = slowSince;
  else delete next.slowSince;
  if (moving) {
    next.user = prev.user === undefined ? sample : a * sample + (1 - a) * prev.user;
    if (prev.moving && gapS > 0 && gapS <= PACE_MAX_GAP_S) next.movingS = prev.movingS + gapS;
  }
  return next;
}

/** `v_eta = clamp(w · v_user + (1 − w) · v_plan, 0.8, 1.8)`, `w = min(1, movingS / 60)` (§3.3). */
export function etaSpeedMps(pace: PaceState | undefined, planMps: number, cfg: EngineConfig): number {
  const w = pace?.user === undefined ? 0 : Math.min(1, pace.movingS / cfg.PACE_FULL_WEIGHT_S);
  const v = w * (pace?.user ?? 0) + (1 - w) * planMps;
  return Math.min(cfg.WALK_SPEED_MAX_MPS, Math.max(cfg.WALK_SPEED_MIN_MPS, v));
}

// ─────────────────────────── Leg geometry and maneuvers (§5.1) ───────────────────────────

export interface LegManeuver extends Maneuver {
  /** Index into `leg.steps`. */
  index: number;
  /** Along-track position of the maneuver on the leg geometry. */
  alongM: number;
}

export interface LegModel {
  geom: LineGeom;
  maneuvers: LegManeuver[];
}

const MODEL_CACHE = new Map<string, LegModel>();

function modelKey(leg: Leg): string {
  return `${leg.geometry}|${leg.steps?.length ?? 0}|${leg.steps?.[0]?.location.lat ?? ''}`;
}

/** Decoded geometry + maneuvers snapped once to `alongM`; maneuvers > 30 m off the line are dropped. */
export function legModel(leg: Leg, cfg: EngineConfig): LegModel {
  const key = modelKey(leg);
  const hit = MODEL_CACHE.get(key);
  if (hit) return hit;
  const geom = decodeGeom(leg.geometry);
  const maneuvers: LegManeuver[] = [];
  for (const [index, step] of (leg.steps ?? []).entries()) {
    let alongM: number;
    let d = 0;
    if (typeof step.geometryIndex === 'number' && step.geometryIndex >= 0 && step.geometryIndex < geom.cum.length) {
      alongM = geom.cum[step.geometryIndex];
    } else {
      const proj = nearestOnLine(geom, geom.proj.toXY(step.location));
      alongM = proj.s;
      d = proj.d;
    }
    if (d > cfg.MANEUVER_SNAP_MAX_M) continue;
    maneuvers.push({ ...step, index, alongM });
  }
  if (MODEL_CACHE.size > 64) MODEL_CACHE.delete(MODEL_CACHE.keys().next().value as string);
  const model = { geom, maneuvers };
  MODEL_CACHE.set(key, model);
  return model;
}

// ─────────────────────────── §4.2 Snapping ───────────────────────────

export function initialProgress(legIndex: number): WalkProgress {
  return { legIndex, progressM: 0, segIndex: 0, crossTrackM: 0, arrivalHits: 0 };
}

/** Windowed snap: segments from lastIndex − 2 up to SNAP_LOOKAHEAD_M ahead of the last progress. */
export function snapWindowed(geom: LineGeom, p: LatLon, prev: Pick<WalkProgress, 'segIndex' | 'progressM'>, cfg: EngineConfig): SegmentProjection {
  const xy = geom.proj.toXY(p);
  const segCount = Math.max(1, geom.xy.length - 1);
  const from = Math.max(0, prev.segIndex - 2);
  let best: SegmentProjection | null = null;
  let bestCost = Infinity;
  for (let i = from; i < segCount; i++) {
    if (geom.cum[i] > prev.progressM + cfg.SNAP_LOOKAHEAD_M) break;
    const c = projectOnSegment(geom, i, xy);
    const cost = c.d + cfg.SNAP_BACKTRACK_PENALTY * Math.max(0, prev.progressM - c.s);
    if (cost < bestCost) {
      bestCost = cost;
      best = c;
    }
  }
  return best ?? projectOnSegment(geom, Math.min(from, segCount - 1), xy);
}

/** Monotonic progress (§4.2): jitter backwards ≤ tolerance is ignored; larger drops move back at most `tolerance` per fix. */
export function monotonicProgress(prevM: number, snappedM: number, cfg: EngineConfig): number {
  if (snappedM >= prevM) return snappedM;
  const drop = prevM - snappedM;
  if (drop <= cfg.SNAP_BACKTRACK_TOLERANCE_M) return prevM;
  return prevM - cfg.SNAP_BACKTRACK_TOLERANCE_M;
}

/**
 * Snaps a position onto the leg and returns the updated progress. If the windowed best is
 * farther than the off-route threshold, the whole line is searched; a jump is accepted only when
 * the same candidate holds for 2 consecutive fixes.
 */
export function snapProgress(geom: LineGeom, p: LatLon, prev: WalkProgress, accuracyM: number, cfg: EngineConfig): WalkProgress {
  const windowed = snapWindowed(geom, p, prev, cfg);
  const threshold = Math.max(cfg.OFFROUTE_MIN_M, accuracyM);
  let chosen = windowed;
  let jump: WalkProgress['jump'];
  if (windowed.d > threshold) {
    const full = nearestOnLine(geom, geom.proj.toXY(p));
    if (full.d < windowed.d && Math.abs(full.s - windowed.s) > cfg.SNAP_LOOKAHEAD_M / 2) {
      const count = prev.jump && Math.abs(prev.jump.progressM - full.s) < cfg.SNAP_LOOKAHEAD_M / 2 ? prev.jump.count + 1 : 1;
      if (count >= 2) chosen = full;
      else jump = { segIndex: full.segIndex, progressM: full.s, count };
    }
  }
  const jumped = chosen !== windowed;
  const progressM = jumped ? chosen.s : monotonicProgress(prev.progressM, chosen.s, cfg);
  return {
    ...prev,
    progressM,
    segIndex: chosen.segIndex,
    crossTrackM: chosen.d,
    position: geom.proj.toLatLon(chosen.point),
    ...(jump ? { jump } : { jump: undefined }),
  };
}

/** Cross-track distance of a point from the whole line (no state). */
export function distanceFromLine(geom: LineGeom, p: LatLon): number {
  return nearestOnLine(geom, geom.proj.toXY(p)).d;
}

export function remainingOnLeg(geom: LineGeom, progressM: number): number {
  return Math.max(0, geom.length - progressM);
}

// ─────────────────────────── §5.3 Next maneuver and stages ───────────────────────────

export type Stage = 'far' | 'prepare' | 'near' | 'now';
export const STAGE_RANK: Record<Stage, number> = { far: 0, prepare: 1, near: 2, now: 3 };

/** The first maneuver ahead that is not passed. `depart` is the current street, never "next". */
export function nextManeuverIndex(maneuvers: readonly LegManeuver[], progressM: number, cfg: EngineConfig): number {
  for (let i = 0; i < maneuvers.length; i++) {
    const m = maneuvers[i];
    if (m.type === 'depart') continue;
    // Passed once the user is MANEUVER_PASSED_M beyond it (§5.3).
    if (progressM <= m.alongM + cfg.MANEUVER_PASSED_M) return i;
  }
  return -1;
}

export function stageFor(distanceM: number, speedMps: number | undefined, cfg: EngineConfig): Stage {
  const d = Math.max(0, distanceM);
  const nowBySpeed = speedMps !== undefined && speedMps > 0.5 && d / speedMps <= cfg.ANNOUNCE_NOW_S;
  if (d <= cfg.ANNOUNCE_NOW_M || nowBySpeed) return 'now';
  if (d <= cfg.ANNOUNCE_NEAR_M) return 'near';
  if (d <= cfg.ANNOUNCE_FAR_M) return 'prepare';
  return 'far';
}

/** Street the user is walking on now: the street of the last maneuver at or behind `progressM`. */
export function currentStreet(maneuvers: readonly LegManeuver[], progressM: number): string | undefined {
  let street: string | undefined;
  for (const m of maneuvers) {
    if (m.alongM <= progressM + 1 && m.street) street = m.street;
  }
  return street;
}

/** Distance from a point to a LatLon, in metres (re-exported for convenience). */
export function distanceM(a: LatLon, b: LatLon): number {
  return haversineM(a, b);
}

export { distXY };
