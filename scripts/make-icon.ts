// Writes public/icon.png: 24×24, 1-bit (white route glyph on transparent), per docs/submission.md.
// A route: start dot bottom-left, a polyline with two turns, a ring at the destination top-right.
import { mkdirSync, writeFileSync } from 'node:fs';
import { PNG } from 'pngjs';

const S = 24;
const png = new PNG({ width: S, height: S, colorType: 6 });
const on = (x: number, y: number) => {
  if (x < 0 || y < 0 || x >= S || y >= S) return;
  const i = (y * S + x) * 4;
  png.data[i] = png.data[i + 1] = png.data[i + 2] = 255;
  png.data[i + 3] = 255;
};
const disc = (cx: number, cy: number, r: number, hollow = false) => {
  for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) {
    const d = x * x + y * y;
    if (d <= r * r + r && (!hollow || d >= (r - 1.6) * (r - 1.6))) on(cx + x, cy + y);
  }
};
const line = (x0: number, y0: number, x1: number, y1: number) => {
  const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0));
  for (let i = 0; i <= n; i++) {
    const x = Math.round(x0 + ((x1 - x0) * i) / n);
    const y = Math.round(y0 + ((y1 - y0) * i) / n);
    on(x, y); on(x + 1, y); on(x, y + 1); on(x + 1, y + 1);
  }
};
disc(4, 19, 3);
line(4, 19, 4, 12);
line(4, 12, 12, 12);
line(12, 12, 12, 6);
line(12, 6, 16, 6);
disc(19, 5, 4, true);
mkdirSync('public', { recursive: true });
writeFileSync('public/icon.png', PNG.sync.write(png));
console.log('public/icon.png written (24x24)');
