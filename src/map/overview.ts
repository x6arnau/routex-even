// S5 overview (hud-design S5): north-up 576 × 248 map below the header row, sent as a 2 × 2 grid
// of 288 × 124 images. Zoom level 0 fits the remaining route plus the user; levels 1–2 are z15 /
// z16 around the user (at the centre of the quadrant facing the route ahead). Walk legs dashed, metro legs solid with rings at the stations, user ▲
// along the course (● without heading, hollow without a fix), destination ◎, and the map credit
// (`ICGC · © OSM` / `OFM · © OSM`) drawn into tileSE's bottom-right corner. Only tiles whose
// bytes changed are resent (diffTiles; the session also dedupes by FNV hash), the tile under the
// user first. The viewport is pinned (OverviewPin) while the user stays inside the inner box, so
// a live refresh changes only the tiles where the marker was and is; it refits / recentres when
// the user nears the edge (or on a zoom, route or page change).
import type { LatLon } from '../../shared/types';
import { BASE_Z, metresPerPx, tilesForBox, toWorld, type TileId, type WorldPx } from './mercator';
import {
  drawChevron,
  drawDot,
  drawRing,
  drawRoute,
  drawStreets,
  drawTarget,
  GreyRaster,
  OVERVIEW_STREETS,
  project,
  projectLine,
  textWidth,
  type ViewTransform,
} from './render';
import type { DecodedTile, TileSourceId } from './tiles';

export const OVERVIEW_W = 576;
export const OVERVIEW_H = 248;
export const OVERVIEW_TILE_W = 288;
export const OVERVIEW_TILE_H = 124;
export const OVERVIEW_NAMES = ['tileNW', 'tileNE', 'tileSW', 'tileSE'] as const;
export type OverviewTileName = (typeof OVERVIEW_NAMES)[number];
/** Live refresh cadence while moving (hud-design S5 "Updates"). */
export const OVERVIEW_MIN_INTERVAL_MS = 10_000;
export const OVERVIEW_ZOOM_LEVELS = 3;
/** Below this display zoom streets are not drawn (too many tiles to fetch; the route alone reads). */
export const OVERVIEW_MIN_STREET_Z = 13.5;
const FIT_MARGIN_PX = 18;
/**
 * Zoom 1–2 (centred on the user): the pin holds while the user is at least this far inside the
 * canvas edges. Zoom 0 (the fit, where the user starts at the edge of the route's box): while the
 * user is still on the canvas with PIN_FIT_INSET to spare.
 */
export const PIN_INSET_X = 40;
export const PIN_INSET_Y = 24;
export const PIN_FIT_INSET = 6;

/** A fixed viewport (centre + display zoom) kept across live refreshes. */
export interface OverviewPin {
  centre: WorldPx;
  displayZ: number;
}

export interface OverviewLeg {
  mode: 'WALK' | 'SUBWAY';
  /** Remaining part of the leg (the current walk leg starts at the user's progress point). */
  points: LatLon[];
  /** Distance along the leg where `points` starts (dashes stay put as the start moves). */
  offsetM?: number;
}

export interface OverviewInput {
  /** User position; undefined underground with no fix. */
  user?: LatLon;
  headingDeg?: number;
  /** No current fix: marker hollow at the last position. */
  stale: boolean;
  legs: OverviewLeg[];
  destination: LatLon;
  /** 0 = fit the remaining route, 1 = z15, 2 = z16 centred on the user. */
  zoom: number;
  credit: TileSourceId;
}

export interface OverviewViewport {
  transform: ViewTransform;
  /** Display zoom (16 = 1 screen px per z16 px). */
  displayZ: number;
  /** Tile zoom to fetch, or null when the scale is too small for streets. */
  tileZ: number | null;
}

function viewportOf(centre: WorldPx, displayZ: number): OverviewViewport {
  const tileZ = displayZ < OVERVIEW_MIN_STREET_Z ? null : Math.max(14, Math.min(16, Math.round(displayZ)));
  return {
    transform: { centre, anchor: { x: OVERVIEW_W / 2, y: OVERVIEW_H / 2 }, scale: 2 ** (displayZ - BASE_Z), rotationDeg: 0 },
    displayZ,
    tileZ,
  };
}

/** Whether `pin` still frames the user well (inside the inner box); no user → keep it. */
export function keepsPin(input: OverviewInput, pin: OverviewPin): boolean {
  if (!input.user) return true;
  const [x, y] = project(viewportOf(pin.centre, pin.displayZ).transform, toWorld(input.user, BASE_Z));
  const ix = input.zoom > 0 ? PIN_INSET_X : PIN_FIT_INSET;
  const iy = input.zoom > 0 ? PIN_INSET_Y : PIN_FIT_INSET;
  return x >= ix && x <= OVERVIEW_W - ix && y >= iy && y <= OVERVIEW_H - iy;
}

/** The first remaining route point at least `minPx` (z16 px) from the user, else the destination. */
function aheadOf(input: OverviewInput, user: WorldPx, minPx: number): WorldPx {
  for (const leg of input.legs) {
    for (const p of leg.points) {
      const w = toWorld(p, BASE_Z);
      if (Math.hypot(w.x - user.x, w.y - user.y) >= minPx) return w;
    }
  }
  return toWorld(input.destination, BASE_Z);
}

export function overviewViewport(input: OverviewInput, pin?: OverviewPin): OverviewViewport {
  if (pin) return viewportOf(pin.centre, pin.displayZ);
  const pts: WorldPx[] = [];
  for (const leg of input.legs) for (const p of leg.points) pts.push(toWorld(p, BASE_Z));
  pts.push(toWorld(input.destination, BASE_Z));
  const user = input.user ? toWorld(input.user, BASE_Z) : null;
  if (user) pts.push(user);
  let centre: WorldPx;
  let displayZ: number;
  if (input.zoom > 0 && user) {
    // Zoom 1–2 frame the user at the centre of the quadrant that faces the route ahead, not at
    // the canvas centre: that is the corner of all four tiles, so every move would resend four.
    displayZ = input.zoom >= 2 ? 16 : 15;
    const s = 2 ** (displayZ - BASE_Z);
    const ahead = aheadOf(input, user, 40 / s);
    centre = {
      x: user.x + ((ahead.x >= user.x ? 1 : -1) * OVERVIEW_TILE_W) / 2 / s,
      y: user.y + ((ahead.y >= user.y ? 1 : -1) * OVERVIEW_TILE_H) / 2 / s,
    };
  } else {
    const minX = Math.min(...pts.map((p) => p.x));
    const maxX = Math.max(...pts.map((p) => p.x));
    const minY = Math.min(...pts.map((p) => p.y));
    const maxY = Math.max(...pts.map((p) => p.y));
    const scale = Math.min(1, (OVERVIEW_W - 2 * FIT_MARGIN_PX) / Math.max(1, maxX - minX), (OVERVIEW_H - 2 * FIT_MARGIN_PX) / Math.max(1, maxY - minY));
    displayZ = BASE_Z + Math.log2(scale);
    centre = { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
  }
  return viewportOf(centre, displayZ);
}

export function overviewTiles(vp: OverviewViewport): TileId[] {
  if (vp.tileZ === null) return [];
  const t = vp.transform;
  const halfW = OVERVIEW_W / 2 / t.scale;
  const halfH = OVERVIEW_H / 2 / t.scale;
  return tilesForBox({ minX: t.centre.x - halfW, minY: t.centre.y - halfH, maxX: t.centre.x + halfW, maxY: t.centre.y + halfH }, BASE_Z, vp.tileZ);
}

export function creditText(source: TileSourceId): string {
  return source === 'ofm' ? 'OFM · © OSM' : 'ICGC · © OSM';
}

/** The full 576 × 248 overview raster. */
export function drawOverview(input: OverviewInput, vp: OverviewViewport, tiles: readonly DecodedTile[]): GreyRaster {
  const r = new GreyRaster(OVERVIEW_W, OVERVIEW_H);
  const t = vp.transform;
  if (vp.tileZ !== null) drawStreets(r, tiles, t, OVERVIEW_STREETS);
  const stations: Array<[number, number]> = [];
  for (const leg of input.legs) {
    const screen = projectLine(t, leg.points.map((p) => toWorld(p, BASE_Z)));
    if (leg.mode === 'SUBWAY') {
      drawRoute(r, screen, 2, 8);
      if (screen.length >= 2) {
        stations.push([screen[0], screen[1]], [screen[screen.length - 2], screen[screen.length - 1]]);
      }
    } else {
      const offsetPx = leg.points.length ? ((leg.offsetM ?? 0) / metresPerPx(leg.points[0].lat, BASE_Z)) * t.scale : 0;
      drawRoute(r, screen, 3, 15, [3, 6], offsetPx);
    }
  }
  // One ring per station (a ride's end and the next ride's start coincide at a transfer).
  const rings: Array<[number, number]> = [];
  for (const [x, y] of stations) if (!rings.some(([rx, ry]) => Math.hypot(rx - x, ry - y) < 8)) rings.push([x, y]);
  for (const [x, y] of rings) drawRing(r, x, y, 5, 15);
  const [dx, dy] = project(t, toWorld(input.destination, BASE_Z));
  drawTarget(r, dx, dy, 15);
  if (input.user) {
    const [ux, uy] = project(t, toWorld(input.user, BASE_Z));
    if (input.headingDeg !== undefined) drawChevron(r, ux, uy, input.headingDeg, 11, 15, input.stale);
    else drawDot(r, ux, uy, 5, 15, input.stale);
  }
  // Credit in tileSE's bottom-right corner (part of the image, hud-design S5 "Map credit").
  const credit = creditText(input.credit);
  const w = textWidth(credit);
  r.rect(OVERVIEW_W - 5 - w - 3, OVERVIEW_H - 12, w + 8, 12, 0, 'clear');
  r.text(credit, OVERVIEW_W - 5, OVERVIEW_H - 9, 4, 'right');
  return r;
}

/** The four overview images NW, NE, SW, SE. */
export function splitOverview(r: GreyRaster): [number[], number[], number[], number[]] {
  const tile = (x: number, y: number) => r.crop(x, y, OVERVIEW_TILE_W, OVERVIEW_TILE_H).toPng();
  return [tile(0, 0), tile(OVERVIEW_TILE_W, 0), tile(0, OVERVIEW_TILE_H), tile(OVERVIEW_TILE_W, OVERVIEW_TILE_H)];
}

/** FNV-1a (same as the session's dedupe hash). */
export function hashBytes(bytes: readonly number[]): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    hash ^= bytes[i] & 0xff;
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** Indices (0 NW … 3 SE) whose bytes differ from the previous frame's hashes. */
export function diffTiles(prev: readonly (number | null)[] | null, next: readonly (readonly number[])[]): number[] {
  return next.map((bytes, i) => (prev && prev[i] === hashBytes(bytes) ? -1 : i)).filter((i) => i >= 0);
}

/** Which overview tile holds the user (send order: that tile first). */
export function userTileIndex(input: OverviewInput, vp: OverviewViewport): number | null {
  if (!input.user) return null;
  const [x, y] = project(vp.transform, toWorld(input.user, BASE_Z));
  if (x < 0 || y < 0 || x >= OVERVIEW_W || y >= OVERVIEW_H) return null;
  return (y >= OVERVIEW_TILE_H ? 2 : 0) + (x >= OVERVIEW_TILE_W ? 1 : 0);
}
