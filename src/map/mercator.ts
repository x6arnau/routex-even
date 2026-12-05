// Web Mercator helpers for the map renderer (architecture §2.4). "World pixels" are 256-px tile
// pixels at a given zoom: at z16 and 41.4° N one pixel is ~1.79 m (hud-design S4 minimap).
// Pure; no coordinates ever reach a log line.
import type { LatLon } from '../../shared/types';

export const TILE_PX = 256;
/** Zoom of the map's base pixel grid (minimap scale). */
export const BASE_Z = 16;

export interface WorldPx {
  x: number;
  y: number;
}

export interface TileId {
  z: number;
  x: number;
  y: number;
}

const RAD = Math.PI / 180;
const MAX_LAT = 85.05112878;

/** World pixel of `p` at zoom `z` (fractional zooms allowed). */
export function toWorld(p: LatLon, z = BASE_Z): WorldPx {
  const size = TILE_PX * 2 ** z;
  const lat = Math.max(-MAX_LAT, Math.min(MAX_LAT, p.lat)) * RAD;
  return {
    x: ((p.lon + 180) / 360) * size,
    y: ((1 - Math.log(Math.tan(lat) + 1 / Math.cos(lat)) / Math.PI) / 2) * size,
  };
}

/** Inverse of toWorld. */
export function fromWorld(w: WorldPx, z = BASE_Z): LatLon {
  const size = TILE_PX * 2 ** z;
  const lon = (w.x / size) * 360 - 180;
  const n = Math.PI - (2 * Math.PI * w.y) / size;
  return { lat: Math.atan(Math.sinh(n)) / RAD, lon };
}

/** Metres per world pixel at `lat` and zoom `z`. */
export function metresPerPx(lat: number, z = BASE_Z): number {
  return (156_543.033_92 * Math.cos(lat * RAD)) / 2 ** z;
}

/** Tile ids at zoom `z` covering a world-pixel box given at zoom `boxZ`. */
export function tilesForBox(box: { minX: number; minY: number; maxX: number; maxY: number }, boxZ: number, z: number): TileId[] {
  const k = 2 ** (z - boxZ) / TILE_PX;
  const n = 2 ** z;
  const x0 = Math.max(0, Math.floor(box.minX * k));
  const x1 = Math.min(n - 1, Math.floor(box.maxX * k));
  const y0 = Math.max(0, Math.floor(box.minY * k));
  const y1 = Math.min(n - 1, Math.floor(box.maxY * k));
  const out: TileId[] = [];
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) out.push({ z, x, y });
  return out;
}

/** Tiles at zoom `z` covering a disc of `radiusPx` (pixels at `centreZ`) around `centre`. */
export function tilesAround(centre: WorldPx, radiusPx: number, centreZ: number, z: number): TileId[] {
  return tilesForBox(
    { minX: centre.x - radiusPx, minY: centre.y - radiusPx, maxX: centre.x + radiusPx, maxY: centre.y + radiusPx },
    centreZ,
    z,
  );
}

export function tileKey(t: TileId): string {
  return `${t.z}/${t.x}/${t.y}`;
}
