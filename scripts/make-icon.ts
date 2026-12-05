// Writes public/icon.png per the Even Hub icon rules (monorepo docs/submission.md#icon-rules):
// PNG, exactly 24×24, every pixel fully transparent or opaque #F4F4F4 (1-bit, no anti-aliasing),
// lit pixels in complete 2×2 blocks (2 px thinnest stroke). Drawn on a 12×12 grid, scaled ×2.
// The glyph is a route: a start dot bottom-left, a path with two turns, a ring at the destination.
// `checkIcon` validates any icon against the same rules (tests/unit/scripts/release-scripts.test.ts).
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';

export const ICON_GRID = [
  '........###.',
  '.......#...#',
  '.....###...#',
  '.....#.#...#',
  '.....#..###.',
  '.....#......',
  '.#####......',
  '.#..........',
  '.#..........',
  '###.........',
  '###.........',
  '###.........',
];

const SIZE = 24;
const LIT = [0xf4, 0xf4, 0xf4, 0xff] as const;

export function makeIcon(grid: readonly string[] = ICON_GRID): Buffer {
  const png = new PNG({ width: SIZE, height: SIZE, colorType: 6 });
  png.data.fill(0);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      if (grid[y >> 1][x >> 1] !== '#') continue;
      png.data.set(LIT, (y * SIZE + x) * 4);
    }
  }
  return PNG.sync.write(png);
}

/** Problems with `buf` as an Even Hub icon (empty = valid). */
export function checkIcon(buf: Buffer): string[] {
  const errors: string[] = [];
  if (buf.length > 1024 * 1024) errors.push('larger than 1 MB');
  const png = PNG.sync.read(buf);
  if (png.width !== SIZE || png.height !== SIZE) return [...errors, `${png.width}×${png.height}, expected 24×24`];
  const lit = (x: number, y: number) => png.data[(y * SIZE + x) * 4 + 3] !== 0;
  let any = false;
  for (let i = 0; i < png.data.length; i += 4) {
    const [r, g, b, a] = png.data.subarray(i, i + 4);
    if (a === 0) continue;
    any = true;
    if (a !== 255 || r !== 0xf4 || g !== 0xf4 || b !== 0xf4) {
      errors.push(`pixel ${(i / 4) % SIZE},${Math.floor(i / 4 / SIZE)} is not transparent or opaque #F4F4F4`);
      break;
    }
  }
  if (!any) errors.push('no lit pixel');
  for (let y = 0; y < SIZE; y += 2) {
    for (let x = 0; x < SIZE; x += 2) {
      const n = [lit(x, y), lit(x + 1, y), lit(x, y + 1), lit(x + 1, y + 1)].filter(Boolean).length;
      if (n !== 0 && n !== 4) {
        errors.push(`lit pixels at ${x},${y} do not form a complete 2×2 block`);
        return errors;
      }
    }
  }
  return errors;
}

function main(): void {
  const icon = makeIcon();
  const problems = checkIcon(icon);
  if (problems.length) throw new Error(`icon invalid: ${problems.join('; ')}`);
  mkdirSync('public', { recursive: true });
  writeFileSync('public/icon.png', icon);
  console.log('public/icon.png written (24×24, 1-bit #F4F4F4, 2×2 blocks)');
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename ?? '')) main();
