// Dev-only placeholder map frames for the screen gallery: streets as dim lines, the route
// brighter (walk dotted, metro solid), the user marker and the N tick, so the minimap and the
// overview tiles are visibly populated. Real map rendering arrives in slice 9.
import type { HeadingSource, HudScreenView, MapImageView } from '../glasses/types';
import { TILE_H, TILE_W } from '../glasses/layouts';
import { renderPng } from '../map/quantize';
import { DEV_SENTINEL } from './sentinel';

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export const PLACEHOLDER_MARKER = DEV_SENTINEL;

function rng(seedText: string): () => number {
  let s = 2166136261;
  for (const ch of seedText) s = Math.imul(s ^ ch.charCodeAt(0), 16777619) >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function streets(ctx: Ctx, w: number, h: number, angleDeg: number, rand: () => number): void {
  ctx.save();
  ctx.translate(w / 2, h / 2);
  ctx.rotate((angleDeg * Math.PI) / 180);
  ctx.strokeStyle = '#262626';
  ctx.lineWidth = 2;
  const span = Math.max(w, h) * 1.5;
  for (let i = -span; i <= span; i += 46 + Math.floor(rand() * 20)) {
    ctx.beginPath();
    ctx.moveTo(i, -span);
    ctx.lineTo(i, span);
    ctx.stroke();
  }
  for (let j = -span; j <= span; j += 40 + Math.floor(rand() * 24)) {
    ctx.beginPath();
    ctx.moveTo(-span, j);
    ctx.lineTo(span, j);
    ctx.stroke();
  }
  // One diagonal avenue (Gran Via / Diagonal style).
  ctx.lineWidth = 4;
  ctx.strokeStyle = '#3a3a3a';
  ctx.beginPath();
  ctx.moveTo(-span, -span * 0.4);
  ctx.lineTo(span, span * 0.4);
  ctx.stroke();
  ctx.restore();
}

function dotted(ctx: Ctx, points: Array<[number, number]>, width = 4): void {
  ctx.save();
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = width;
  ctx.setLineDash([3, 6]);
  ctx.lineCap = 'round';
  ctx.beginPath();
  points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.stroke();
  ctx.restore();
}

function solid(ctx: Ctx, points: Array<[number, number]>, width = 3): void {
  ctx.save();
  ctx.strokeStyle = '#ddd';
  ctx.lineWidth = width;
  ctx.beginPath();
  points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.stroke();
  ctx.restore();
}

function chevron(ctx: Ctx, x: number, y: number, hollow = false): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.beginPath();
  ctx.moveTo(0, -11);
  ctx.lineTo(8, 8);
  ctx.lineTo(0, 3);
  ctx.lineTo(-8, 8);
  ctx.closePath();
  ctx.fillStyle = '#fff';
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = 2;
  if (hollow) ctx.stroke();
  else ctx.fill();
  ctx.restore();
}

function dot(ctx: Ctx, x: number, y: number, r: number, filled: boolean): void {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = '#fff';
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = 2;
  if (filled) ctx.fill();
  else ctx.stroke();
}

function northTick(ctx: Ctx, w: number, headingUp: boolean): void {
  // North-up: N fixed at the top centre. Heading-up: N moves round the edge (here: upper left).
  const [x, y] = headingUp ? [26, 22] : [w / 2, 16];
  ctx.fillStyle = '#ccc';
  ctx.font = 'bold 15px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('N', x, y);
}

export interface MinimapOptions {
  headingSource: HeadingSource;
  frozen?: boolean;
  entrance?: boolean;
}

/** 288×144 heading-up (or north-up) minimap placeholder. */
export function placeholderMinimap(seed: string, options: MinimapOptions): Promise<number[]> {
  const w = 288;
  const h = 144;
  const headingUp = options.headingSource !== 'none';
  return renderPng(w, h, (ctx) => {
    const rand = rng(seed);
    streets(ctx, w, h, headingUp ? 18 : 0, rand);
    const ux = 144;
    const uy = headingUp ? 108 : 72;
    const turnY = uy - 58;
    dotted(ctx, [[ux, uy], [ux, turnY], [ux - 120, turnY - 14]]);
    // Next maneuver point as a small ring.
    dot(ctx, ux, turnY, 6, false);
    if (options.entrance) {
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 2;
      ctx.strokeRect(ux - 70, turnY - 22, 16, 16);
      ctx.fillStyle = '#fff';
      ctx.font = 'bold 11px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('M', ux - 62, turnY - 14);
    }
    if (headingUp) chevron(ctx, ux, uy, options.frozen);
    else dot(ctx, ux, uy, 6, !options.frozen);
    northTick(ctx, w, headingUp);
  });
}

/** Four 288×124 north-up overview tiles cut from one 576×248 drawing, with the map credit. */
export async function placeholderOverviewTiles(seed: string): Promise<[number[], number[], number[], number[]]> {
  const W = TILE_W * 2;
  const H = TILE_H * 2;
  const draw = (ctx: Ctx) => {
    const rand = rng(seed);
    streets(ctx, W, H, 0, rand);
    // Walk leg dotted, metro legs solid with transfer rings, destination ◎.
    dotted(ctx, [[70, 200], [96, 196], [110, 178]]);
    solid(ctx, [[110, 178], [180, 150], [260, 120], [330, 96], [372, 74]]);
    dot(ctx, 372, 74, 7, false);
    solid(ctx, [[372, 74], [430, 70], [478, 92]]);
    dot(ctx, 478, 92, 7, false);
    dotted(ctx, [[478, 92], [500, 110], [512, 126]]);
    dot(ctx, 512, 126, 9, false);
    dot(ctx, 512, 126, 3, true);
    chevron(ctx, 80, 199);
    ctx.fillStyle = '#888';
    ctx.font = '10px sans-serif';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'bottom';
    ctx.fillText('ICGC · © OSM', W - 6, H - 4);
  };
  const tile = (ox: number, oy: number) =>
    renderPng(TILE_W, TILE_H, (ctx) => {
      ctx.translate(-ox, -oy);
      draw(ctx);
    });
  return [await tile(0, 0), await tile(TILE_W, 0), await tile(0, TILE_H), await tile(TILE_W, TILE_H)];
}

function filled(map: MapImageView, png: number[]): MapImageView {
  return { ...map, png };
}

/** Returns `view` with placeholder frames in every map container that has none. */
export async function withPlaceholderMaps(view: HudScreenView, seed: string): Promise<HudScreenView> {
  if ((view.screen === 'walk' || view.screen === 'approach') && view.minimap && !view.minimap.png) {
    const png = await placeholderMinimap(seed, {
      headingSource: view.headingSource,
      frozen: view.minimap.status === 'frozen',
      entrance: view.screen === 'approach',
    });
    return { ...view, minimap: filled(view.minimap, png) };
  }
  if (view.screen === 'overview' && view.tiles.some((tile) => !tile.png)) {
    const pngs = await placeholderOverviewTiles(seed);
    return { ...view, tiles: [filled(view.tiles[0], pngs[0]), filled(view.tiles[1], pngs[1]), filled(view.tiles[2], pngs[2]), filled(view.tiles[3], pngs[3])] };
  }
  return view;
}
