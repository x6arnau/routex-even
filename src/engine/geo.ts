// Geometry helpers (navigation-engine §4.1, §4.2): local equirectangular projection around a
// leg's first point, haversine, bearings, polyline6 decoding with cumulative distances and
// point-to-segment projection. Pure; decoded geometries are memoised by their polyline string.
import { decodePolyline } from '../../shared/polyline';
import type { LatLon } from '../../shared/types';

export const EARTH_RADIUS_M = 6_371_000;
const RAD = Math.PI / 180;

export type Vec = readonly [number, number];

export function haversineM(a: LatLon, b: LatLon): number {
  const dLat = (b.lat - a.lat) * RAD;
  const dLon = (b.lon - a.lon) * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Initial great-circle bearing a → b, degrees in [0, 360). */
export function bearingDeg(a: LatLon, b: LatLon): number {
  const φ1 = a.lat * RAD;
  const φ2 = b.lat * RAD;
  const Δλ = (b.lon - a.lon) * RAD;
  const y = Math.sin(Δλ) * Math.cos(φ2);
  const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ);
  return normalizeDeg(Math.atan2(y, x) / RAD);
}

/** [0, 360). */
export function normalizeDeg(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

/** (−180, 180]: positive = clockwise (right). */
export function signedDeltaDeg(fromDeg: number, toDeg: number): number {
  const d = normalizeDeg(toDeg - fromDeg);
  return d > 180 ? d - 360 : d;
}

/** Local equirectangular frame around `origin` (§4.1): x east, y north, metres. */
export interface Projection {
  origin: LatLon;
  toXY(p: LatLon): Vec;
  toLatLon(v: Vec): LatLon;
}

export function projection(origin: LatLon): Projection {
  const k = EARTH_RADIUS_M * RAD;
  const cos0 = Math.cos(origin.lat * RAD);
  return {
    origin,
    toXY: (p) => [(p.lon - origin.lon) * k * cos0, (p.lat - origin.lat) * k],
    toLatLon: ([x, y]) => ({ lat: origin.lat + y / k, lon: origin.lon + x / (k * cos0) }),
  };
}

export function distXY(a: Vec, b: Vec): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
}

/** Decoded, projected geometry of a polyline with cumulative distances (`cum[0] = 0`). */
export interface LineGeom {
  points: LatLon[];
  xy: Vec[];
  cum: number[];
  length: number;
  proj: Projection;
}

export function lineGeom(points: readonly LatLon[]): LineGeom {
  const pts = points.length ? [...points] : [{ lat: 0, lon: 0 }];
  const proj = projection(pts[0]);
  const xy = pts.map((p) => proj.toXY(p));
  const cum = [0];
  for (let i = 1; i < xy.length; i++) cum.push(cum[i - 1] + distXY(xy[i - 1], xy[i]));
  return { points: pts, xy, cum, length: cum[cum.length - 1], proj };
}

const GEOM_CACHE = new Map<string, LineGeom>();
const GEOM_CACHE_MAX = 64;

/** Decodes a polyline6 once and memoises the projected geometry. */
export function decodeGeom(polyline: string): LineGeom {
  const hit = GEOM_CACHE.get(polyline);
  if (hit) return hit;
  const geom = lineGeom(decodePolyline(polyline, 6));
  if (GEOM_CACHE.size >= GEOM_CACHE_MAX) GEOM_CACHE.delete(GEOM_CACHE.keys().next().value as string);
  GEOM_CACHE.set(polyline, geom);
  return geom;
}

/** Projection of a point onto segment `i` (§4.2). */
export interface SegmentProjection {
  segIndex: number;
  /** Fraction along the segment, clamped to [0, 1]. */
  t: number;
  /** Along-track distance from the line start. */
  s: number;
  /** Cross-track distance. */
  d: number;
  point: Vec;
}

export function projectOnSegment(geom: LineGeom, i: number, p: Vec): SegmentProjection {
  if (geom.xy.length < 2) return { segIndex: 0, t: 0, s: 0, d: distXY(geom.xy[0], p), point: geom.xy[0] };
  const a = geom.xy[i];
  const b = geom.xy[i + 1];
  const abx = b[0] - a[0];
  const aby = b[1] - a[1];
  const len2 = abx * abx + aby * aby;
  const t = len2 === 0 ? 0 : Math.min(1, Math.max(0, ((p[0] - a[0]) * abx + (p[1] - a[1]) * aby) / len2));
  const q: Vec = [a[0] + t * abx, a[1] + t * aby];
  return { segIndex: i, t, s: geom.cum[i] + t * Math.sqrt(len2), d: distXY(p, q), point: q };
}

/** Closest projection over every segment (no window). */
export function nearestOnLine(geom: LineGeom, p: Vec): SegmentProjection {
  let best = projectOnSegment(geom, 0, p);
  for (let i = 1; i < geom.xy.length - 1; i++) {
    const c = projectOnSegment(geom, i, p);
    if (c.d < best.d) best = c;
  }
  return best;
}

/** Point at along-track distance `s` (clamped to the line). */
export function pointAt(geom: LineGeom, s: number): LatLon {
  if (geom.xy.length < 2) return geom.points[0];
  const target = Math.min(geom.length, Math.max(0, s));
  let i = 0;
  while (i < geom.cum.length - 2 && geom.cum[i + 1] < target) i++;
  const segLen = geom.cum[i + 1] - geom.cum[i];
  const t = segLen === 0 ? 0 : (target - geom.cum[i]) / segLen;
  const a = geom.xy[i];
  const b = geom.xy[i + 1];
  return geom.proj.toLatLon([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]);
}

/** Bearing of the line at along-track distance `s` (segment direction), degrees. */
export function bearingAt(geom: LineGeom, s: number): number {
  if (geom.xy.length < 2) return 0;
  let i = 0;
  while (i < geom.cum.length - 2 && geom.cum[i + 1] <= s) i++;
  const a = geom.xy[i];
  const b = geom.xy[i + 1];
  return normalizeDeg((Math.atan2(b[0] - a[0], b[1] - a[1]) * 180) / Math.PI);
}

export function toLatLon(fix: { latitude: number; longitude: number }): LatLon {
  return { lat: fix.latitude, lon: fix.longitude };
}
