// Greyscale quantisation and PNG encoding for G2 image containers (4-bit, 16 levels).
// Pattern from apps/birdie/src/hud/bird-image.ts: PNG bytes as number[] are the only format
// reliably decoded on every firmware. Not even-toolkit/png-utils (needs upng-js, not installed).

/** BT.601 luma of an RGB triple, 0–255. */
export function luma(r: number, g: number, b: number): number {
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

/** Maps 0–255 to one of 16 levels and back to 0–255 (level × 17). */
export function quantizeLevel(value: number): number {
  const level = Math.max(0, Math.min(15, Math.round(value / 17)));
  return level * 17;
}

/** In-place: RGBA → quantised grey, alpha forced opaque. */
export function quantizeImageData(data: Uint8ClampedArray): void {
  for (let i = 0; i < data.length; i += 4) {
    const v = quantizeLevel(luma(data[i], data[i + 1], data[i + 2]));
    data[i] = v;
    data[i + 1] = v;
    data[i + 2] = v;
    data[i + 3] = 255;
  }
}

type AnyCanvas = HTMLCanvasElement | OffscreenCanvas;
type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export function createCanvas(width: number, height: number): AnyCanvas {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(width, height);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

export function context2d(canvas: AnyCanvas): Ctx2D {
  const ctx = canvas.getContext('2d') as Ctx2D | null;
  if (!ctx) throw new Error('2d context unavailable');
  return ctx;
}

async function canvasToPngBuffer(canvas: AnyCanvas): Promise<ArrayBuffer> {
  if ('convertToBlob' in canvas) {
    return (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer();
  }
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('PNG encoding failed');
  return blob.arrayBuffer();
}

/** Draws with `draw` on a black canvas, quantises to 16 greys and returns PNG bytes. */
export async function renderPng(
  width: number,
  height: number,
  draw: (ctx: Ctx2D) => void,
): Promise<number[]> {
  const canvas = createCanvas(width, height);
  const ctx = context2d(canvas);
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, width, height);
  draw(ctx);
  const image = ctx.getImageData(0, 0, width, height);
  quantizeImageData(image.data);
  ctx.putImageData(image, 0, 0);
  return Array.from(new Uint8Array(await canvasToPngBuffer(canvas)));
}
