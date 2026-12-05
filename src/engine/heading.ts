// Heading strategy (navigation-engine §6). The glasses have no north-referenced yaw, so the
// heading comes from the phone: the GPS course while walking (fix.heading, else the bearing
// between smoothed positions ≥ 8 m apart), else the opt-in phone compass, else none (north-up).
// - GPS course needs v ≥ 1.0 m/s (off below 0.7 m/s, hysteresis) and accuracy ≤ 25 m.
// - Compass needs a reading < 2 s old with a reported accuracy ≤ 25° (when reported).
// - A new source must hold HEADING_SWITCH_S (3 s) before it becomes active (no flapping).
// - Each source is smoothed with a circular EMA (α = 0.3); a single GPS course jump > 90° is
//   ignored until a second fix agrees (then the estimate jumps to it).
// There is deliberately no IMU / head-up mode: the G2 IMU gives no north reference.
// Pure: every input carries its time.
import type { LatLon } from '../../shared/types';
import type { EngineConfig } from './config';
import { bearingDeg, haversineM, normalizeDeg, signedDeltaDeg } from './geo';
import type { AcceptedFix, HeadingSource, HeadingState } from './types';

export function initialHeading(): HeadingState {
  return { source: 'none', gpsMoving: false };
}

/** Circular EMA on unit vectors: `prev` moved by α towards `next`, degrees in [0, 360). */
export function circularEma(prev: number | undefined, next: number, alpha: number): number {
  if (prev === undefined) return normalizeDeg(next);
  const r = Math.PI / 180;
  const x = (1 - alpha) * Math.cos(prev * r) + alpha * Math.cos(next * r);
  const y = (1 - alpha) * Math.sin(prev * r) + alpha * Math.sin(next * r);
  if (Math.hypot(x, y) < 1e-9) return normalizeDeg(next);
  return normalizeDeg(Math.atan2(y, x) / r);
}

function compassUsable(h: HeadingState, now: number, cfg: EngineConfig): boolean {
  const c = h.compass;
  if (!c || now - c.at > cfg.COMPASS_FRESH_S * 1000) return false;
  return c.accuracyDeg === undefined || c.accuracyDeg <= cfg.COMPASS_MAX_ACCURACY_DEG;
}

function degOf(h: HeadingState, source: HeadingSource): number | undefined {
  if (source === 'gps') return h.gpsDeg;
  if (source === 'compass') return h.compassDeg;
  return undefined;
}

/** Source priority (§6.1) with the HEADING_SWITCH_S hold. */
export function selectHeading(h: HeadingState, now: number, cfg: EngineConfig): HeadingState {
  const desired: HeadingSource = h.gpsMoving && h.gpsDeg !== undefined ? 'gps' : compassUsable(h, now, cfg) ? 'compass' : 'none';
  if (desired === h.source) {
    const { pending: _drop, ...rest } = h;
    const deg = degOf(h, desired);
    return { ...rest, ...(deg !== undefined ? { deg } : { deg: undefined }) };
  }
  const pending = h.pending?.source === desired ? h.pending : { source: desired, since: now };
  if (now - pending.since >= cfg.HEADING_SWITCH_S * 1000) {
    const { pending: _drop, ...rest } = h;
    const deg = degOf(h, desired);
    return { ...rest, source: desired, ...(deg !== undefined ? { deg } : { deg: undefined }) };
  }
  // Keep showing the current source (its last value) while the switch is pending.
  const deg = degOf(h, h.source);
  return { ...h, pending, ...(deg !== undefined ? { deg } : { deg: undefined }) };
}

/**
 * A good accepted fix (with the smoothed position and the walking speed estimate, for fixes
 * without `speed`). Updates the GPS-course condition, the raw course and its smoothed value.
 */
export function headingFromFix(prev: HeadingState | undefined, fix: AcceptedFix, pos: LatLon, speedMps: number | undefined, cfg: EngineConfig): HeadingState {
  const h = prev ?? initialHeading();
  const v = fix.speed ?? speedMps;
  const accurate = fix.accuracyM <= cfg.HEADING_MAX_ACCURACY_M;
  const gpsMoving = accurate && v !== undefined && v >= (h.gpsMoving ? cfg.HEADING_GPS_EXIT_SPEED_MPS : cfg.HEADING_GPS_MIN_SPEED_MPS);

  let raw = fix.heading;
  let ref = h.ref;
  if (raw === undefined) {
    if (!ref) ref = { lat: pos.lat, lon: pos.lon };
    else if (haversineM(ref, pos) >= cfg.HEADING_DERIVE_MIN_M) {
      raw = bearingDeg(ref, pos);
      ref = { lat: pos.lat, lon: pos.lon };
    }
  } else {
    ref = { lat: pos.lat, lon: pos.lon };
  }

  let { gpsDeg, jump, course } = h;
  if (raw !== undefined && gpsMoving) {
    raw = normalizeDeg(raw);
    course = { deg: raw, at: fix.at };
    if (gpsDeg === undefined) {
      gpsDeg = raw;
      jump = undefined;
    } else if (Math.abs(signedDeltaDeg(gpsDeg, raw)) > cfg.HEADING_JUMP_DEG) {
      if (jump && Math.abs(signedDeltaDeg(jump.deg, raw)) <= cfg.HEADING_JUMP_DEG) {
        gpsDeg = raw; // confirmed by a second fix: a real turn
        jump = undefined;
      } else {
        jump = { deg: raw };
      }
    } else {
      gpsDeg = circularEma(gpsDeg, raw, cfg.HEADING_EMA_ALPHA);
      jump = undefined;
    }
  } else if (!gpsMoving) {
    course = undefined;
    jump = undefined;
  }

  const next: HeadingState = { ...h, gpsMoving, ...(ref ? { ref } : {}) };
  if (gpsDeg !== undefined) next.gpsDeg = gpsDeg;
  if (course) next.course = course;
  else delete next.course;
  if (jump) next.jump = jump;
  else delete next.jump;
  return selectHeading(next, fix.at, cfg);
}

/** A phone-compass reading (`compass` event, §6.1 priority 2). */
export function headingFromCompass(prev: HeadingState | undefined, deg: number, accuracyDeg: number | undefined, now: number, cfg: EngineConfig): HeadingState {
  const h = prev ?? initialHeading();
  const next: HeadingState = {
    ...h,
    compass: { deg: normalizeDeg(deg), at: now, ...(accuracyDeg !== undefined ? { accuracyDeg } : {}) },
    compassDeg: circularEma(compassUsable(h, now, cfg) ? h.compassDeg : undefined, deg, cfg.HEADING_EMA_ALPHA),
  };
  return selectHeading(next, now, cfg);
}

/** Per tick: compass staleness and pending switches. */
export function headingAfterTick(h: HeadingState | undefined, now: number, cfg: EngineConfig): HeadingState | undefined {
  return h ? selectHeading(h, now, cfg) : h;
}

/** The heading the HUD may use: undefined for `none` (north-up / cardinal text). */
export function activeHeading(h: HeadingState | undefined): number | undefined {
  return h && h.source !== 'none' ? h.deg : undefined;
}
