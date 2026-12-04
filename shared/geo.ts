// Small geodesy helpers shared by the Worker and shared/maneuvers.ts (the engine keeps its own
// projection-based helpers in src/engine/geo.ts).
import type { LatLon } from './types';

const EARTH_RADIUS_M = 6_371_000;
const RAD = Math.PI / 180;

/** Catalunya bbox used for validation and geometry sanity checks (api-contract §2.6). */
export const CATALUNYA_BBOX = { minLon: 0.15, minLat: 40.5, maxLon: 3.35, maxLat: 42.9 } as const;

export function inCatalunya(p: LatLon): boolean {
  return p.lat >= CATALUNYA_BBOX.minLat && p.lat <= CATALUNYA_BBOX.maxLat && p.lon >= CATALUNYA_BBOX.minLon && p.lon <= CATALUNYA_BBOX.maxLon;
}

export function haversineM(a: LatLon, b: LatLon): number {
  const dLat = (b.lat - a.lat) * RAD;
  const dLon = (b.lon - a.lon) * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Initial bearing a → b in [0, 360). */
export function bearingDeg(a: LatLon, b: LatLon): number {
  const φ1 = a.lat * RAD;
  const φ2 = b.lat * RAD;
  const Δλ = (b.lon - a.lon) * RAD;
  const y = Math.sin(Δλ) * Math.cos(φ2);
  const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ);
  return ((Math.atan2(y, x) / RAD) % 360 + 360) % 360;
}

/** (−180, 180]; positive = clockwise (right). */
export function signedDeltaDeg(fromDeg: number, toDeg: number): number {
  const d = (((toDeg - fromDeg) % 360) + 360) % 360;
  return d > 180 ? d - 360 : d;
}

/** Rounds to 6 decimals (~0.11 m), the wire precision. */
export function round6(p: LatLon): LatLon {
  return { lat: Math.round(p.lat * 1e6) / 1e6, lon: Math.round(p.lon * 1e6) / 1e6 };
}

/** Length of a polyline in metres. */
export function pathLengthM(points: readonly LatLon[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += haversineM(points[i - 1], points[i]);
  return total;
}
