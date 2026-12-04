// Container registry and page families (hud-design §6), with the geometry of each screen's
// container table in §9 and the text-only layouts in §13. IDs and names are fixed app-wide so
// textContainerUpgrade always matches. Non-list pages put `evt` (full screen, capture) at the
// back and set zOrderIndex on every container (declaration order); list pages set none.
import type { ImageDescriptor, LayoutDescriptor, ListDescriptor, TextColor, TextDescriptor } from './types';
import { innerWidth, linesFor } from './utils';

export const HUD_W = 576;
export const HUD_H = 288;
/** Border radius used by bordered containers (SDK range 0–10). */
export const BORDER_RADIUS = 6;

export const ID = {
  evt: 1,
  hdr: 2,
  banner: 3,
  title: 4,
  main: 5,
  detail: 6,
  foot: 7,
  instr: 8,
  info: 9,
  list: 10,
  arrow: 11,
  minimap: 12,
  tileNW: 21,
  tileNE: 22,
  tileSW: 23,
  tileSE: 24,
} as const;

export type ContainerName = keyof typeof ID;

type TextSpec = {
  name: Exclude<ContainerName, 'list' | 'arrow' | 'minimap' | 'tileNW' | 'tileNE' | 'tileSW' | 'tileSE'>;
  x: number;
  y: number;
  w: number;
  h: number;
  pad?: number;
  border?: [width: number, color: number, radius: number];
  color?: TextColor;
};

function text(spec: TextSpec): TextDescriptor {
  const [borderWidth, borderColor, borderRadius] = spec.border ?? [0, 0, 0];
  return {
    containerID: ID[spec.name],
    containerName: spec.name,
    xPosition: spec.x,
    yPosition: spec.y,
    width: spec.w,
    height: spec.h,
    borderWidth,
    borderColor,
    borderRadius,
    paddingLength: spec.pad ?? 4,
    isEventCapture: 0,
    ...(spec.color !== undefined ? { textColor: spec.color } : {}),
  };
}

function image(name: 'arrow' | 'minimap' | 'tileNW' | 'tileNE' | 'tileSW' | 'tileSE', x: number, y: number, w: number, h: number): ImageDescriptor {
  return { containerID: ID[name], containerName: name, xPosition: x, yPosition: y, width: w, height: h };
}

const EVT: TextDescriptor = {
  containerID: ID.evt,
  containerName: 'evt',
  xPosition: 0,
  yPosition: 0,
  width: HUD_W,
  height: HUD_H,
  borderWidth: 0,
  borderColor: 0,
  borderRadius: 0,
  paddingLength: 0,
  isEventCapture: 1,
};

/** Assigns zOrderIndex 1…n in the given order (evt first = back) and splits by container kind. */
function zPage(key: string, ordered: Array<{ kind: 'text'; d: TextDescriptor } | { kind: 'image'; d: ImageDescriptor }>): LayoutDescriptor {
  const textList: TextDescriptor[] = [];
  const imageList: ImageDescriptor[] = [];
  ordered.forEach((entry, i) => {
    if (entry.kind === 'text') textList.push({ ...entry.d, zOrderIndex: i + 1 });
    else imageList.push({ ...entry.d, zOrderIndex: i + 1 });
  });
  return { key, text: textList, list: [], image: imageList };
}

const T = (d: TextDescriptor) => ({ kind: 'text' as const, d });
const I = (d: ImageDescriptor) => ({ kind: 'image' as const, d });

// Rows (hud-design §2): hdr y4, banner y40, title y76, main y112 / y76 (walk), detail y184, foot y249.
const HDR = text({ name: 'hdr', x: 12, y: 4, w: 552, h: 35, color: 3 });
const BANNER = text({ name: 'banner', x: 12, y: 40, w: 552, h: 35, color: 2 });
const BANNER_ALERT = text({ name: 'banner', x: 12, y: 40, w: 552, h: 35, pad: 2, border: [2, 15, BORDER_RADIUS], color: 4 });
const TITLE = text({ name: 'title', x: 12, y: 76, w: 552, h: 35, color: 4 });
const MAIN_TRANSIT = text({ name: 'main', x: 12, y: 112, w: 552, h: 62, color: 4 });
const DETAIL = text({ name: 'detail', x: 12, y: 184, w: 552, h: 62, color: 2 });
const FOOT = text({ name: 'foot', x: 12, y: 249, w: 552, h: 35, color: 1 });

// ─────────────────────────── List family (S1, S2, S3) ───────────────────────────

function list(x: number, y: number, w: number, h: number, border: [number, number, number]): ListDescriptor {
  return {
    containerID: ID.list,
    containerName: 'list',
    xPosition: x,
    yPosition: y,
    width: w,
    height: h,
    borderWidth: border[0],
    borderColor: border[1],
    borderRadius: border[2],
    paddingLength: 4,
    isEventCapture: 1,
    itemWidth: 0,
    isItemSelectBorderEn: 1,
  };
}

/** S1 home: bordered list left (5 rows), info panel right (6 lines). */
export const LAYOUT_HOME: LayoutDescriptor = {
  key: 'home',
  text: [HDR, text({ name: 'info', x: 324, y: 40, w: 240, h: 172, border: [1, 5, BORDER_RADIUS], color: 2 })],
  list: [list(12, 40, 300, 210, [1, 13, BORDER_RADIUS])],
  image: [],
};

/** S2 destinations: unbordered full-width list (6 rows). */
export const LAYOUT_DESTINATIONS: LayoutDescriptor = {
  key: 'destinations',
  text: [HDR],
  list: [list(12, 40, 552, 248, [0, 0, 0])],
  image: [],
};

/** S3 route options: 3-row list, alert + attribution detail, foot. */
export const LAYOUT_ROUTE_OPTIONS: LayoutDescriptor = {
  key: 'routeOptions',
  text: [HDR, text({ name: 'detail', x: 12, y: 176, w: 552, h: 62, color: 2 }), FOOT],
  list: [list(12, 40, 552, 128, [0, 0, 0])],
  image: [],
};

// ─────────────────────────── Walk family (S4, S6) ───────────────────────────

const WALK_MAIN = text({ name: 'main', x: 12, y: 76, w: 552, h: 62, color: 4 });
const INSTR = text({ name: 'instr', x: 88, y: 214, w: 196, h: 62, color: 4 });
const ARROW = image('arrow', 16, 214, 64, 64);
const MINIMAP = image('minimap', 288, 144, 288, 144);

/** S4/S6 with turn arrow + minimap (2 images, 7 containers). */
export const LAYOUT_WALK = zPage('walk', [T(EVT), T(HDR), T(BANNER), T(WALK_MAIN), T(INSTR), I(ARROW), I(MINIMAP)]);
/** S4/S6 with the phone setting *Minimap* off (1 image, 6 containers). */
export const LAYOUT_WALK_NO_MINIMAP = zPage('walk.noMinimap', [T(EVT), T(HDR), T(BANNER), T(WALK_MAIN), T(INSTR), I(ARROW)]);
/** S4t text-only walk (hud-design §13): full-width instr, foot with the destination bearing. */
export const LAYOUT_WALK_TEXT = zPage('walk.text', [
  T(EVT), T(HDR), T(BANNER), T(WALK_MAIN), T(text({ name: 'instr', x: 12, y: 178, w: 552, h: 62, color: 4 })), T(FOOT),
]);

// ─────────────────────────── Map family (S5) ───────────────────────────

export const TILE_W = 288;
export const TILE_H = 124;

/** S5 overview: 2×2 tiles of 288×124 below the header row; hdr on top (z 6). */
export const LAYOUT_OVERVIEW = zPage('overview', [
  T(EVT),
  I(image('tileNW', 0, 40, TILE_W, TILE_H)),
  I(image('tileNE', 288, 40, TILE_W, TILE_H)),
  I(image('tileSW', 0, 164, TILE_W, TILE_H)),
  I(image('tileSE', 288, 164, TILE_W, TILE_H)),
  T(HDR),
]);
/** S5t text overview (hud-design §13). */
export const LAYOUT_OVERVIEW_TEXT = zPage('overview.text', [
  T(EVT), T(HDR), T(TITLE), T(text({ name: 'main', x: 12, y: 112, w: 552, h: 116, color: 3 })), T(FOOT),
]);

// ─────────────────────────── Transit family (S7–S10) ───────────────────────────

export const LAYOUT_TRANSIT = zPage('transit', [T(EVT), T(HDR), T(BANNER), T(TITLE), T(MAIN_TRANSIT), T(DETAIL), T(FOOT)]);
/** P1 get-off alert: same set, bordered banner 2/15/6 with padding 2 (rebuild = the flicker cue). */
export const LAYOUT_TRANSIT_ALERT = zPage('transit.alert', [T(EVT), T(HDR), T(BANNER_ALERT), T(TITLE), T(MAIN_TRANSIT), T(DETAIL), T(FOOT)]);

// ─────────────────────────── Card family (S3 loading, S11, S12) ───────────────────────────

export const LAYOUT_CARD_LOADING = zPage('card.loading', [T(EVT), T(HDR), T(TITLE), T(FOOT)]);
export const LAYOUT_ARRIVED = zPage('card.arrived', [T(EVT), T(HDR), T(TITLE), T(MAIN_TRANSIT), T(DETAIL), T(FOOT)]);
export const LAYOUT_SYSTEM = zPage('card.system', [
  T(EVT), T(HDR), T(TITLE), T(text({ name: 'main', x: 12, y: 112, w: 552, h: 116, color: 3 })), T(FOOT),
]);

export const ALL_LAYOUTS: readonly LayoutDescriptor[] = [
  LAYOUT_HOME, LAYOUT_DESTINATIONS, LAYOUT_ROUTE_OPTIONS,
  LAYOUT_WALK, LAYOUT_WALK_NO_MINIMAP, LAYOUT_WALK_TEXT,
  LAYOUT_OVERVIEW, LAYOUT_OVERVIEW_TEXT,
  LAYOUT_TRANSIT, LAYOUT_TRANSIT_ALERT,
  LAYOUT_CARD_LOADING, LAYOUT_ARRIVED, LAYOUT_SYSTEM,
];

/** Inner width (px) and line count of a text container in a layout. */
export function textBox(layout: LayoutDescriptor, name: string): { px: number; lines: number } {
  const d = layout.text.find((c) => c.containerName === name);
  if (!d) throw new Error(`layout ${layout.key} has no text container ${name}`);
  return {
    px: innerWidth(d.width, d.paddingLength, d.borderWidth),
    lines: Math.max(1, linesFor(d.height, d.paddingLength, d.borderWidth)),
  };
}

/** Inner width of the list container (item text budget). */
export function listItemPx(layout: LayoutDescriptor): number {
  const d = layout.list[0];
  return innerWidth(d.width, d.paddingLength, d.borderWidth);
}
