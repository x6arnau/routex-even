// Maneuver arrow sprites (hud-design §4 "Maneuver arrows"): 13 shapes, 64×64, drawn once on a
// canvas, quantised and PNG-encoded with renderPng, then reused for every send. The text glyph
// is the fallback for the text-only layout (S4t) and the S10 copy.
import type { ManeuverType, TurnDirection } from '../../shared/types';
import type { ManeuverStage } from '../glasses/types';
import { renderPng } from './quantize';

export const ARROW_SIZE = 64;

export const ARROW_KINDS = [
  'straight', 'slight_left', 'slight_right', 'left', 'right', 'sharp_left', 'sharp_right',
  'uturn', 'stairs', 'elevator', 'enter_station', 'exit_station', 'arrive',
] as const;

export type ArrowKind = (typeof ARROW_KINDS)[number];
export type ArrowSprites = Partial<Record<ArrowKind, number[]>>;

/** Text glyph per sprite (only confirmed glyphs: hud-design §4). */
export const ARROW_GLYPH: Record<ArrowKind, string> = {
  straight: '↑',
  slight_left: '↖',
  slight_right: '↗',
  left: '←',
  right: '→',
  sharp_left: '↙',
  sharp_right: '↘',
  uturn: '↓',
  stairs: '↕',
  elevator: '↕',
  enter_station: '▼',
  exit_station: '▲',
  arrive: '◎',
};

const DIRECTION_KIND: Record<TurnDirection, ArrowKind> = {
  straight: 'straight',
  slight_left: 'slight_left',
  slight_right: 'slight_right',
  left: 'left',
  right: 'right',
  sharp_left: 'sharp_left',
  sharp_right: 'sharp_right',
  uturn: 'uturn',
};

/** Sprite for a maneuver type + direction (no stage logic). */
export function arrowKindFor(type: ManeuverType, direction?: TurnDirection): ArrowKind {
  switch (type) {
    case 'stairs':
      return 'stairs';
    case 'elevator':
      return 'elevator';
    case 'enter_station':
      return 'enter_station';
    case 'exit_station':
      return 'exit_station';
    case 'arrive':
      return 'arrive';
    case 'turn':
    case 'continue':
      return direction ? DIRECTION_KIND[direction] : 'straight';
    default:
      return 'straight';
  }
}

/** The arrow follows the maneuver stage: `far` shows "keep going" (straight up). */
export function arrowKindForStage(type: ManeuverType, direction: TurnDirection | undefined, stage: ManeuverStage): ArrowKind {
  return stage === 'far' ? 'straight' : arrowKindFor(type, direction);
}

/** Direct-bearing arrow: 8-way sprite for a bearing relative to the heading. */
export function arrowKindForBearing(relativeDeg: number): ArrowKind {
  const idx = Math.round((((relativeDeg % 360) + 360) % 360) / 45) % 8;
  return (['straight', 'slight_right', 'right', 'sharp_right', 'uturn', 'sharp_left', 'left', 'slight_left'] as const)[idx];
}

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

const FG = '#fff';
const STROKE = 7;

function arrowHead(ctx: Ctx, x: number, y: number, angleRad: number, size = 14): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angleRad);
  ctx.beginPath();
  ctx.moveTo(0, -size);
  ctx.lineTo(size, size * 0.6);
  ctx.lineTo(-size, size * 0.6);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

/** A stem from the bottom centre that bends by `turnDeg` (negative = left) and ends in a head. */
function bentArrow(ctx: Ctx, turnDeg: number): void {
  const bx = 32;
  const by = 60;
  const kx = 32;
  const ky = 34;
  const rad = (turnDeg * Math.PI) / 180;
  const len = Math.abs(turnDeg) > 100 ? 20 : 22;
  const ex = kx + Math.sin(rad) * len;
  const ey = ky - Math.cos(rad) * len;
  ctx.beginPath();
  ctx.moveTo(bx, by);
  ctx.lineTo(kx, ky);
  ctx.lineTo(ex, ey);
  ctx.stroke();
  arrowHead(ctx, ex, ey, rad);
}

function drawKind(ctx: Ctx, kind: ArrowKind): void {
  ctx.fillStyle = FG;
  ctx.strokeStyle = FG;
  ctx.lineWidth = STROKE;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  switch (kind) {
    case 'straight':
      ctx.beginPath();
      ctx.moveTo(32, 60);
      ctx.lineTo(32, 18);
      ctx.stroke();
      arrowHead(ctx, 32, 14, 0);
      break;
    case 'slight_left':
      bentArrow(ctx, -45);
      break;
    case 'slight_right':
      bentArrow(ctx, 45);
      break;
    case 'left':
      bentArrow(ctx, -90);
      break;
    case 'right':
      bentArrow(ctx, 90);
      break;
    case 'sharp_left':
      bentArrow(ctx, -135);
      break;
    case 'sharp_right':
      bentArrow(ctx, 135);
      break;
    case 'uturn':
      ctx.beginPath();
      ctx.moveTo(42, 60);
      ctx.lineTo(42, 26);
      ctx.arc(30, 26, 12, 0, Math.PI, true);
      ctx.lineTo(18, 40);
      ctx.stroke();
      arrowHead(ctx, 18, 46, Math.PI);
      break;
    case 'stairs':
      ctx.beginPath();
      ctx.moveTo(6, 56);
      ctx.lineTo(18, 56);
      ctx.lineTo(18, 44);
      ctx.lineTo(30, 44);
      ctx.lineTo(30, 32);
      ctx.lineTo(42, 32);
      ctx.lineTo(42, 20);
      ctx.lineTo(56, 20);
      ctx.stroke();
      break;
    case 'elevator':
      ctx.lineWidth = 4;
      ctx.strokeRect(12, 6, 40, 52);
      arrowHead(ctx, 32, 22, 0, 9);
      arrowHead(ctx, 32, 42, Math.PI, 9);
      break;
    case 'enter_station':
      ctx.beginPath();
      ctx.moveTo(20, 4);
      ctx.lineTo(20, 28);
      ctx.stroke();
      arrowHead(ctx, 20, 34, Math.PI, 11);
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.moveTo(30, 60);
      ctx.lineTo(30, 30);
      ctx.lineTo(45, 48);
      ctx.lineTo(60, 30);
      ctx.lineTo(60, 60);
      ctx.stroke();
      break;
    case 'exit_station':
      ctx.lineWidth = 4;
      ctx.strokeRect(8, 34, 48, 26);
      ctx.lineWidth = STROKE;
      ctx.beginPath();
      ctx.moveTo(32, 52);
      ctx.lineTo(32, 16);
      ctx.stroke();
      arrowHead(ctx, 32, 12, 0);
      break;
    case 'arrive':
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.arc(32, 32, 24, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(32, 32, 10, 0, Math.PI * 2);
      ctx.fill();
      break;
  }
}

export function renderArrowSprite(kind: ArrowKind): Promise<number[]> {
  return renderPng(ARROW_SIZE, ARROW_SIZE, (ctx) => drawKind(ctx, kind));
}

/** Pre-renders all 13 sprites once (call after the bridge is up; needs a canvas). */
export async function preloadArrowSprites(): Promise<ArrowSprites> {
  const sprites: ArrowSprites = {};
  for (const kind of ARROW_KINDS) sprites[kind] = await renderArrowSprite(kind);
  return sprites;
}
