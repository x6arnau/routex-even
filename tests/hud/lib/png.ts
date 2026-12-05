// PNG helpers for simulator screenshots. The glasses screenshot is RGBA where RGB is pure green
// and brightness lives in alpha (docs/simulator.md). Never convert to RGB before measuring.
import { PNG } from 'pngjs';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function decodePng(buf: Buffer): PNG {
  return PNG.sync.read(buf);
}

/** Pixels with alpha > threshold inside `rect` (whole image when omitted). */
export function litPixels(buf: Buffer, rect?: Rect, threshold = 0): number {
  const png = decodePng(buf);
  const r = rect ?? { x: 0, y: 0, w: png.width, h: png.height };
  let lit = 0;
  for (let y = r.y; y < Math.min(png.height, r.y + r.h); y++) {
    for (let x = r.x; x < Math.min(png.width, r.x + r.w); x++) {
      if (png.data[(y * png.width + x) * 4 + 3] > threshold) lit++;
    }
  }
  return lit;
}

/** Distinct alpha values inside `rect`, sorted. */
export function alphaLevels(buf: Buffer, rect: Rect): number[] {
  const png = decodePng(buf);
  const set = new Set<number>();
  for (let y = rect.y; y < Math.min(png.height, rect.y + rect.h); y++) {
    for (let x = rect.x; x < Math.min(png.width, rect.x + rect.w); x++) {
      set.add(png.data[(y * png.width + x) * 4 + 3]);
    }
  }
  return [...set].sort((a, b) => a - b);
}

/** Opaque copy: RGB(0, alpha, 0) on black, readable on GitHub's light theme. Written as 8-bit RGB
 *  (no alpha channel) at the highest deflate level: about half the size of the RGBA original. */
export function flattenOnBlack(buf: Buffer): Buffer {
  const png = decodePng(buf);
  const out = new PNG({ width: png.width, height: png.height });
  for (let i = 0; i < png.data.length; i += 4) {
    const a = png.data[i + 3];
    out.data[i] = 0;
    out.data[i + 1] = Math.round((png.data[i + 1] * a) / 255);
    out.data[i + 2] = 0;
    out.data[i + 3] = 255;
  }
  return PNG.sync.write(out, { colorType: 2, deflateLevel: 9 });
}

/**
 * The smaller of `buf` and its 8-bit RGB re-encoding at the highest deflate level (for opaque
 * PNGs such as WebView screenshots; the simulator's own encoding is often already smaller).
 */
export function smallestOpaque(buf: Buffer): Buffer {
  const rgb = PNG.sync.write(decodePng(buf), { colorType: 2, deflateLevel: 9 });
  return rgb.length < buf.length ? rgb : buf;
}
