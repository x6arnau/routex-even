// Map raster for the G2 (hud-design §12 rule 5, architecture §6.5): a small software rasteriser
// that draws straight into 16 grey levels on black and encodes an 8-bit greyscale PNG (values
// level × 17) with fflate. No canvas: the output is byte-identical in every WebView and in Node,
// so tests can hash it, and there is no anti-aliasing or dithering noise for the host's 4-bit
// conversion to smear. Lines are capsules (distance to segment ≤ width / 2), so joins and caps are
// round. Drawing is `max` blending; `clear` knocks out a black halo so the route and markers
// stand off the streets.
import { zlibSync } from 'fflate';
import type { DecodedTile, RoadClass } from './tiles';
import type { WorldPx } from './mercator';
import { BASE_Z } from './mercator';

export type Level = number; // 0–15
type Mode = 'max' | 'clear';

export class GreyRaster {
  readonly data: Uint8Array;

  constructor(
    readonly width: number,
    readonly height: number,
  ) {
    this.data = new Uint8Array(width * height);
  }

  private put(x: number, y: number, level: Level, mode: Mode): void {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
    const i = y * this.width + x;
    if (mode === 'clear') this.data[i] = 0;
    else if (level > this.data[i]) this.data[i] = level;
  }

  /** Capsule from (x0, y0) to (x1, y1) of `width`. */
  line(x0: number, y0: number, x1: number, y1: number, width: number, level: Level, mode: Mode = 'max'): void {
    const r = width / 2;
    const minX = Math.max(0, Math.floor(Math.min(x0, x1) - r));
    const maxX = Math.min(this.width - 1, Math.ceil(Math.max(x0, x1) + r));
    const minY = Math.max(0, Math.floor(Math.min(y0, y1) - r));
    const maxY = Math.min(this.height - 1, Math.ceil(Math.max(y0, y1) + r));
    if (minX > maxX || minY > maxY) return;
    const dx = x1 - x0;
    const dy = y1 - y0;
    const len2 = dx * dx + dy * dy;
    const r2 = r * r;
    for (let y = minY; y <= maxY; y++) {
      const py = y + 0.5;
      for (let x = minX; x <= maxX; x++) {
        const px = x + 0.5;
        let t = len2 === 0 ? 0 : ((px - x0) * dx + (py - y0) * dy) / len2;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const ex = px - (x0 + t * dx);
        const ey = py - (y0 + t * dy);
        if (ex * ex + ey * ey <= r2) this.put(x, y, level, mode);
      }
    }
  }

  /**
   * Polyline (flat x,y pairs); `dash` = [on, off] lengths in px, measured along the line from
   * `dashOffset` (px), so dashes stay put on the ground when the line's start moves.
   */
  polyline(pts: ArrayLike<number>, width: number, level: Level, dash?: readonly [number, number], mode: Mode = 'max', dashOffset = 0): void {
    if (!dash) {
      for (let i = 2; i < pts.length; i += 2) this.line(pts[i - 2], pts[i - 1], pts[i], pts[i + 1], width, level, mode);
      return;
    }
    const [on, off] = dash;
    const period = on + off;
    let phase = ((dashOffset % period) + period) % period; // distance into the current period
    for (let i = 2; i < pts.length; i += 2) {
      const ax = pts[i - 2];
      const ay = pts[i - 1];
      const bx = pts[i];
      const by = pts[i + 1];
      const len = Math.hypot(bx - ax, by - ay);
      let s = 0;
      while (s < len) {
        const inOn = phase < on;
        const step = Math.min(len - s, inOn ? on - phase : period - phase);
        if (inOn) {
          const t0 = s / len;
          const t1 = (s + step) / len;
          this.line(ax + (bx - ax) * t0, ay + (by - ay) * t0, ax + (bx - ax) * t1, ay + (by - ay) * t1, width, level, mode);
        }
        s += step;
        phase = (phase + step) % period;
      }
    }
  }

  disc(cx: number, cy: number, r: number, level: Level, mode: Mode = 'max'): void {
    this.line(cx, cy, cx, cy, r * 2, level, mode);
  }

  ring(cx: number, cy: number, r: number, thickness: number, level: Level): void {
    const outer = r + thickness / 2;
    const inner = r - thickness / 2;
    const minX = Math.max(0, Math.floor(cx - outer));
    const maxX = Math.min(this.width - 1, Math.ceil(cx + outer));
    const minY = Math.max(0, Math.floor(cy - outer));
    const maxY = Math.min(this.height - 1, Math.ceil(cy + outer));
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
        if (d <= outer && d >= inner) this.put(x, y, level, 'max');
      }
    }
  }

  /** Even-odd scanline fill of a polygon (flat x,y pairs). */
  polygon(pts: ArrayLike<number>, level: Level, mode: Mode = 'max'): void {
    const n = pts.length / 2;
    if (n < 3) return;
    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 1; i < pts.length; i += 2) {
      minY = Math.min(minY, pts[i]);
      maxY = Math.max(maxY, pts[i]);
    }
    const y0 = Math.max(0, Math.floor(minY));
    const y1 = Math.min(this.height - 1, Math.ceil(maxY));
    const xs: number[] = [];
    for (let y = y0; y <= y1; y++) {
      const py = y + 0.5;
      xs.length = 0;
      for (let i = 0; i < n; i++) {
        const ax = pts[i * 2];
        const ay = pts[i * 2 + 1];
        const bx = pts[((i + 1) % n) * 2];
        const by = pts[((i + 1) % n) * 2 + 1];
        if ((ay <= py && by > py) || (by <= py && ay > py)) xs.push(ax + ((py - ay) / (by - ay)) * (bx - ax));
      }
      xs.sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const from = Math.max(0, Math.ceil(xs[k] - 0.5));
        const to = Math.min(this.width - 1, Math.floor(xs[k + 1] - 0.5));
        for (let x = from; x <= to; x++) this.put(x, y, level, mode);
      }
    }
  }

  rect(x: number, y: number, w: number, h: number, level: Level, mode: Mode = 'max'): void {
    for (let yy = Math.max(0, y); yy < Math.min(this.height, y + h); yy++) {
      for (let xx = Math.max(0, x); xx < Math.min(this.width, x + w); xx++) this.put(xx, yy, level, mode);
    }
  }

  /** Tiny 7-px font (FONT below); `align` anchors x at the left or right edge of the text. */
  text(text: string, x: number, y: number, level: Level, align: 'left' | 'right' | 'center' = 'left', scale = 1): void {
    const width = textWidth(text) * scale;
    let cx = Math.round(align === 'right' ? x - width : align === 'center' ? x - width / 2 : x);
    for (const ch of text) {
      const glyph = FONT[ch] ?? FONT[' '];
      glyph.forEach((row, gy) => {
        for (let gx = 0; gx < row.length; gx++) {
          if (row[gx] !== '#') continue;
          for (let sy = 0; sy < scale; sy++) for (let sx = 0; sx < scale; sx++) this.put(cx + gx * scale + sx, y + gy * scale + sy, level, 'max');
        }
      });
      cx += (glyph[0].length + 1) * scale;
    }
  }

  /** A sub-rectangle as a new raster (overview tiles). */
  crop(x: number, y: number, w: number, h: number): GreyRaster {
    const out = new GreyRaster(w, h);
    for (let yy = 0; yy < h; yy++) out.data.set(this.data.subarray((y + yy) * this.width + x, (y + yy) * this.width + x + w), yy * w);
    return out;
  }

  /** Pixels at level > 0 (tests). */
  lit(): number {
    let n = 0;
    for (const v of this.data) if (v > 0) n++;
    return n;
  }

  toPng(): number[] {
    return encodeGreyPng(this.data, this.width, this.height);
  }
}

// ─────────────────────────── Tiny font (7 px high) ───────────────────────────

const FONT: Record<string, string[]> = {
  ' ': ['...', '...', '...', '...', '...', '...', '...'],
  '·': ['...', '...', '...', '.#.', '...', '...', '...'],
  '©': ['.#####.', '#.....#', '#.###.#', '#.#...#', '#.###.#', '#.....#', '.#####.'],
  C: ['.####', '#....', '#....', '#....', '#....', '#....', '.####'],
  F: ['#####', '#....', '#....', '####.', '#....', '#....', '#....'],
  G: ['.####', '#....', '#....', '#..##', '#...#', '#...#', '.####'],
  I: ['###', '.#.', '.#.', '.#.', '.#.', '.#.', '###'],
  M: ['#...#', '##.##', '#.#.#', '#.#.#', '#...#', '#...#', '#...#'],
  N: ['#...#', '##..#', '#.#.#', '#.#.#', '#..##', '#...#', '#...#'],
  O: ['.###.', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  S: ['.####', '#....', '#....', '.###.', '....#', '....#', '####.'],
};
export const FONT_H = 7;

export function textWidth(text: string): number {
  let w = 0;
  for (const ch of text) w += (FONT[ch] ?? FONT[' '])[0].length + 1;
  return Math.max(0, w - 1);
}

// ─────────────────────────── PNG ───────────────────────────

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/** 8-bit greyscale PNG of 16-level data (sample = level × 17), as the `number[]` the SDK takes. */
export function encodeGreyPng(levels: Uint8Array, width: number, height: number): number[] {
  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, width);
  v.setUint32(4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // greyscale
  const raw = new Uint8Array((width + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width + 1)] = 0; // filter: none
    for (let x = 0; x < width; x++) raw[y * (width + 1) + 1 + x] = Math.min(15, levels[y * width + x]) * 17;
  }
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlibSync(raw, { level: 6 })),
    chunk('IEND', new Uint8Array(0)),
  ];
  const out: number[] = [];
  for (const p of parts) for (const b of p) out.push(b);
  return out;
}

// ─────────────────────────── View transform ───────────────────────────

/** World (z16 pixels) → screen: `centre` lands on `anchor`, scaled and rotated (heading-up). */
export interface ViewTransform {
  centre: WorldPx;
  anchor: { x: number; y: number };
  /** Screen pixels per z16 world pixel. */
  scale: number;
  /** Heading that points up (0 = north-up). */
  rotationDeg: number;
}

export function project(t: ViewTransform, w: WorldPx): [number, number] {
  const dx = (w.x - t.centre.x) * t.scale;
  const dy = (w.y - t.centre.y) * t.scale;
  const h = (t.rotationDeg * Math.PI) / 180;
  const c = Math.cos(h);
  const s = Math.sin(h);
  return [t.anchor.x + dx * c + dy * s, t.anchor.y + dy * c - dx * s];
}

// ─────────────────────────── Map layers ───────────────────────────

export interface StreetStyle {
  width: number;
  level: Level;
}

export type StreetPalette = Partial<Record<RoadClass, StreetStyle>>;

// Brightness is steep at the low end: simulator 0.9.5 shows image levels 1–8 at alpha 96, 131,
// 157, 179, 197, 214, 230, 244 and every level ≥ 9 at 255 (testing.md §4.0). So the hierarchy
// lives in levels 1–3 for context and 15 for what matters: streets at 1–3 stay clearly behind
// the route and markers.

/** Minimap streets: thin and dim, so the route at 15 reads first (hud-design S4). */
export const MINIMAP_STREETS: StreetPalette = {
  major: { width: 3, level: 3 },
  medium: { width: 3, level: 3 },
  minor: { width: 2, level: 2 },
  path: { width: 1, level: 1 },
  rail: { width: 1, level: 1 },
};

/** Overview streets (smaller scale): dimmer and thinner, no paths. */
export const OVERVIEW_STREETS: StreetPalette = {
  major: { width: 2, level: 3 },
  medium: { width: 2, level: 2 },
  minor: { width: 1, level: 1 },
  rail: { width: 1, level: 1 },
};

/** Streets of every tile; tile coordinates are world pixels at the tile's own zoom. */
export function drawStreets(r: GreyRaster, tiles: readonly DecodedTile[], t: ViewTransform, palette: StreetPalette): void {
  const margin = 4;
  const order: RoadClass[] = ['path', 'rail', 'minor', 'medium', 'major'];
  for (const cls of order) {
    const style = palette[cls];
    if (!style) continue;
    for (const tile of tiles) {
      const k = 2 ** (BASE_Z - tile.z);
      for (const line of tile.lines) {
        if (line.cls !== cls) continue;
        const pts = line.pts;
        const out = new Float64Array(pts.length);
        let minX = Infinity;
        let maxX = -Infinity;
        let minY = Infinity;
        let maxY = -Infinity;
        for (let i = 0; i < pts.length; i += 2) {
          const [x, y] = project(t, { x: pts[i] * k, y: pts[i + 1] * k });
          out[i] = x;
          out[i + 1] = y;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
        if (maxX < -margin || maxY < -margin || minX > r.width + margin || minY > r.height + margin) continue;
        r.polyline(out, style.width, style.level);
      }
    }
  }
}

/** World polyline → screen flat array. */
export function projectLine(t: ViewTransform, pts: readonly WorldPx[]): number[] {
  const out: number[] = [];
  for (const p of pts) out.push(...project(t, p));
  return out;
}

/** Route with a black halo so it never merges with a street under it; `dashOffset` in px. */
export function drawRoute(r: GreyRaster, screen: number[], width: number, level: Level, dash?: readonly [number, number], dashOffset = 0): void {
  if (screen.length < 4) return;
  r.polyline(screen, width + 4, 0, undefined, 'clear');
  r.polyline(screen, width, level, dash, 'max', dashOffset);
}

/** ▲ pointing at `rotationDeg` on screen (0 = up), with a black halo; hollow = no current fix. */
export function drawChevron(r: GreyRaster, x: number, y: number, rotationDeg: number, size: number, level: Level, hollow: boolean): void {
  const h = (rotationDeg * Math.PI) / 180;
  const c = Math.cos(h);
  const s = Math.sin(h);
  // A deep notch so the tip reads unambiguously even at 10 px.
  const shape = [[0, -size], [size * 0.66, size * 0.82], [0, size * 0.22], [-size * 0.66, size * 0.82]];
  const pts: number[] = [];
  for (const [px, py] of shape) pts.push(x + px * c - py * s, y + px * s + py * c);
  const halo: number[] = [];
  for (let i = 0; i < pts.length; i += 2) halo.push(x + (pts[i] - x) * 1.35, y + (pts[i + 1] - y) * 1.35);
  r.polygon(halo, 0, 'clear');
  if (hollow) {
    for (let i = 0; i < pts.length; i += 2) {
      const j = (i + 2) % pts.length;
      r.line(pts[i], pts[i + 1], pts[j], pts[j + 1], 2, level);
    }
  } else {
    r.polygon(pts, level);
  }
}

/** ● user dot (north-up, no heading), hollow without a current fix. */
export function drawDot(r: GreyRaster, x: number, y: number, radius: number, level: Level, hollow: boolean): void {
  r.disc(x, y, radius + 2, 0, 'clear');
  if (hollow) r.ring(x, y, radius - 1, 2, level);
  else r.disc(x, y, radius, level);
}

/** Heading cone: a dim wedge ahead of the marker (±halfAngle, `radius` long). */
export function drawCone(r: GreyRaster, x: number, y: number, rotationDeg: number, radius: number, halfAngleDeg: number, level: Level): void {
  const pts: number[] = [x, y];
  const steps = 8;
  for (let i = 0; i <= steps; i++) {
    const a = ((rotationDeg - halfAngleDeg + (2 * halfAngleDeg * i) / steps) * Math.PI) / 180;
    pts.push(x + Math.sin(a) * radius, y - Math.cos(a) * radius);
  }
  r.polygon(pts, level);
}

/** Small ring (next maneuver, transfer stations), knocked out inside. */
export function drawRing(r: GreyRaster, x: number, y: number, radius: number, level: Level): void {
  r.disc(x, y, radius + 1, 0, 'clear');
  r.ring(x, y, radius, 2, level);
}

/** ◎ destination. */
export function drawTarget(r: GreyRaster, x: number, y: number, level: Level): void {
  drawRing(r, x, y, 7, level);
  r.disc(x, y, 2.5, level);
}

/** `[M]` station entrance: a framed M, knocked out behind. */
export function drawEntrance(r: GreyRaster, x: number, y: number, level: Level): void {
  const half = 7;
  r.rect(Math.round(x - half - 1), Math.round(y - half - 1), half * 2 + 3, half * 2 + 3, 0, 'clear');
  const x0 = Math.round(x - half);
  const y0 = Math.round(y - half);
  const x1 = x0 + half * 2;
  const y1 = y0 + half * 2;
  r.line(x0, y0, x1, y0, 1.5, level);
  r.line(x1, y0, x1, y1, 1.5, level);
  r.line(x1, y1, x0, y1, 1.5, level);
  r.line(x0, y1, x0, y0, 1.5, level);
  r.text('M', Math.round(x), Math.round(y) - 3, level, 'center');
}

/**
 * North tick: `N` on the edge in the direction of north. North-up → top centre; heading-up → it
 * moves round the edge (hud-design S4: "fixed at the top = north-up").
 */
export function drawNorth(r: GreyRaster, from: { x: number; y: number }, rotationDeg: number, level: Level): void {
  const a = (-rotationDeg * Math.PI) / 180;
  const dx = Math.sin(a);
  const dy = -Math.cos(a);
  const inset = 9;
  const tx = dx > 0 ? (r.width - inset - from.x) / dx : dx < 0 ? (inset - from.x) / dx : Infinity;
  const ty = dy > 0 ? (r.height - inset - from.y) / dy : dy < 0 ? (inset - from.y) / dy : Infinity;
  const k = Math.min(tx, ty);
  const x = from.x + dx * k;
  const y = from.y + dy * k;
  r.rect(Math.round(x) - 5, Math.round(y) - 6, 11, 12, 0, 'clear');
  r.text('N', Math.round(x), Math.round(y) - 3, level, 'center');
}
