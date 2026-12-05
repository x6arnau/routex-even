// S4/S6 minimap (hud-design S4 "Minimap", §12): 288 × 144 at z16 (~1.79 m/px, ~516 × 258 m).
// Heading-up with the user ▲ at (144, 108) when a heading is known, north-up with a ● at the
// centre otherwise; route ahead dashed at full brightness (passed route not drawn), streets thin
// and dim, the next maneuver as a ring, the S6 entrance as a framed M, a dim heading cone, and
// the N tick on the edge. Redraw policy: the user moved > 4 px or turned > 6°, and at least
// MINIMAP_MIN_INTERVAL_MS since the last frame (adaptive: slower when image sends are slow).
import type { LatLon } from '../../shared/types';
import { BASE_Z, metresPerPx, tilesAround, toWorld, type TileId, type WorldPx } from './mercator';
import {
  drawChevron,
  drawCone,
  drawDot,
  drawEntrance,
  drawNorth,
  drawRing,
  drawRoute,
  drawStreets,
  GreyRaster,
  MINIMAP_STREETS,
  project,
  projectLine,
  type ViewTransform,
} from './render';
import type { DecodedTile } from './tiles';

export const MINIMAP_W = 288;
export const MINIMAP_H = 144;
export const MOVE_THRESHOLD_PX = 4;
export const TURN_THRESHOLD_DEG = 6;
export const MINIMAP_MIN_INTERVAL_MS = 3_000;
/** Adaptive cadence (hud-design §12 rule 6): median image send time → minimap interval. */
export const SLOW_SEND_MS = 600;
export const VERY_SLOW_SEND_MS = 1_500;

export interface MinimapInput {
  user: LatLon;
  /** Heading in degrees (heading-up); undefined → north-up. */
  headingDeg?: number;
  /** Remaining route of the current walk leg, from the user's progress point to its end. */
  routeAhead: LatLon[];
  /** Distance along the leg where `routeAhead` starts (anchors the dashes to the ground). */
  routeOffsetM?: number;
  nextManeuver?: LatLon;
  /** S6: the planned entrance. */
  entrance?: LatLon;
  /** GPS lost: hollow marker, no further sends (hud-design S4 edge states). */
  frozen: boolean;
}

/** What changes a frame regardless of movement (route, mode, marker style, entrance). */
export function sceneKey(input: MinimapInput, routeId: string): string {
  const m = input.nextManeuver;
  return [
    routeId,
    input.headingDeg === undefined ? 'north' : 'heading',
    input.frozen ? 'frozen' : 'live',
    input.entrance ? 'entrance' : '-',
    m ? `${m.lat.toFixed(5)},${m.lon.toFixed(5)}` : '-',
  ].join('|');
}

export interface FrameMeta {
  at: number;
  world: WorldPx;
  headingDeg?: number;
  key: string;
}

export type RedrawReason = 'first' | 'scene' | 'moved' | 'turned';

export interface RedrawDecision {
  redraw: boolean;
  reason?: RedrawReason;
  movedPx: number;
  turnedDeg: number;
  /** ms since the last frame (Infinity before the first). */
  dtMs: number;
}

function turned(a: number | undefined, b: number | undefined): number {
  if (a === undefined || b === undefined) return a === b ? 0 : 180;
  const d = Math.abs((((b - a) % 360) + 540) % 360 - 180);
  return d;
}

/**
 * The redraw rule: first frame at once; otherwise only after `minIntervalMs`, and only when the
 * scene changed, the user moved more than MOVE_THRESHOLD_PX (z16 pixels), or the heading turned
 * more than TURN_THRESHOLD_DEG. Frozen scenes never redraw on movement.
 */
export function shouldRedraw(prev: FrameMeta | null, next: { world: WorldPx; headingDeg?: number; key: string; frozen: boolean }, now: number, minIntervalMs = MINIMAP_MIN_INTERVAL_MS): RedrawDecision {
  if (!prev) return { redraw: true, reason: 'first', movedPx: 0, turnedDeg: 0, dtMs: Infinity };
  const movedPx = Math.hypot(next.world.x - prev.world.x, next.world.y - prev.world.y);
  const turnedDeg = turned(prev.headingDeg, next.headingDeg);
  const dtMs = now - prev.at;
  const base = { movedPx, turnedDeg, dtMs };
  if (dtMs < minIntervalMs) return { redraw: false, ...base };
  if (next.key !== prev.key) return { redraw: true, reason: 'scene', ...base };
  if (next.frozen) return { redraw: false, ...base };
  if (movedPx > MOVE_THRESHOLD_PX) return { redraw: true, reason: 'moved', ...base };
  if (turnedDeg > TURN_THRESHOLD_DEG) return { redraw: true, reason: 'turned', ...base };
  return { redraw: false, ...base };
}

/** Adaptive minimap interval from the median image send time. */
export function minimapIntervalMs(medianSendMs: number | null): number {
  if (medianSendMs === null) return MINIMAP_MIN_INTERVAL_MS;
  if (medianSendMs > VERY_SLOW_SEND_MS) return 10_000;
  if (medianSendMs > SLOW_SEND_MS) return 6_000;
  return MINIMAP_MIN_INTERVAL_MS;
}

export function minimapTransform(input: MinimapInput): ViewTransform {
  const headingUp = input.headingDeg !== undefined;
  return {
    centre: toWorld(input.user, BASE_Z),
    anchor: headingUp ? { x: 144, y: 108 } : { x: 144, y: 72 },
    scale: 1,
    rotationDeg: headingUp ? (input.headingDeg as number) : 0,
  };
}

/** z16 tiles under the minimap (any rotation: the disc round the user that covers the frame). */
export function minimapTiles(input: MinimapInput): TileId[] {
  const radius = Math.hypot(MINIMAP_W / 2, 108) + 8;
  return tilesAround(toWorld(input.user, BASE_Z), radius, BASE_Z, BASE_Z);
}

/** Draws the minimap; pure and deterministic for the same input and tiles. */
export function drawMinimap(input: MinimapInput, tiles: readonly DecodedTile[]): GreyRaster {
  const r = new GreyRaster(MINIMAP_W, MINIMAP_H);
  const t = minimapTransform(input);
  const headingUp = input.headingDeg !== undefined;
  drawStreets(r, tiles, t, MINIMAP_STREETS);
  if (headingUp && !input.frozen) drawCone(r, t.anchor.x, t.anchor.y, 0, 44, 24, 1);
  const route = projectLine(t, input.routeAhead.map((p) => toWorld(p, BASE_Z)));
  // Dashes measured centre to centre: with round caps a [4, 9] pattern at width 5 shows 9-px
  // dashes and 4-px gaps (dotted, hud-design S4), unmistakable against solid streets.
  const offsetPx = (input.routeOffsetM ?? 0) / metresPerPx(input.user.lat, BASE_Z);
  drawRoute(r, route, 5, 15, [4, 9], offsetPx);
  if (input.nextManeuver) {
    const [x, y] = project(t, toWorld(input.nextManeuver, BASE_Z));
    drawRing(r, x, y, 6, 15);
  }
  if (input.entrance) {
    const [x, y] = project(t, toWorld(input.entrance, BASE_Z));
    drawEntrance(r, x, y, 15);
  }
  if (headingUp) drawChevron(r, t.anchor.x, t.anchor.y, 0, 10, 15, input.frozen);
  else drawDot(r, t.anchor.x, t.anchor.y, 6, 15, input.frozen);
  drawNorth(r, t.anchor, t.rotationDeg, 6);
  return r;
}

export function renderMinimapPng(input: MinimapInput, tiles: readonly DecodedTile[]): number[] {
  return drawMinimap(input, tiles).toPng();
}
