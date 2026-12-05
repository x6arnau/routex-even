// Text helpers for the HUD: UTF-8 byte limits (the simulator and firmware count bytes, not
// characters), pixel measuring with @evenrealities/pretext, space-based alignment and wrapping.
import { getTextWidth, pxTruncate } from '@evenrealities/pretext';

/** Text limits in UTF-8 bytes (simulator 0.9.5: 999 per container, 63 per list item). */
export const TEXT_BYTES_CREATE = 999;
export const TEXT_BYTES_UPGRADE = 1999;
export const LIST_ITEM_BYTES = 63;
export const MENU_ITEM_BYTES = 32;
export const LINE_HEIGHT = 27;

const encoder = new TextEncoder();

export function utf8Bytes(value: string): number {
  return encoder.encode(value).length;
}

/** Cuts `value` to at most `maxBytes` UTF-8 bytes on a code point boundary, appending `...` when cut. */
export function truncateBytes(value: string, maxBytes: number): string {
  if (utf8Bytes(value) <= maxBytes) return value;
  const ellipsis = '...';
  const budget = Math.max(0, maxBytes - ellipsis.length);
  let out = '';
  let used = 0;
  for (const ch of value) {
    const size = utf8Bytes(ch);
    if (used + size > budget) break;
    out += ch;
    used += size;
  }
  return `${out.trimEnd()}${ellipsis}`;
}

/** Fits one line into `maxPx` (pxTruncate appends `...`) and `maxBytes`. */
export function fitLine(value: string, maxPx: number, maxBytes = TEXT_BYTES_CREATE): string {
  const px = getTextWidth(value) <= maxPx ? value : pxTruncate(value, maxPx);
  return truncateBytes(px, maxBytes);
}

/**
 * A template line where only `name` may be shortened: `fill(name)` is kept whole when it fits,
 * otherwise `name` is cut (`...`) so the fixed part, e.g. a `(lift)` label, stays visible.
 */
export function fitWithName(fill: (name: string) => string, name: string, maxPx: number): string {
  const full = fill(name);
  if (getTextWidth(full) <= maxPx) return truncateBytes(full, TEXT_BYTES_CREATE);
  const room = maxPx - getTextWidth(fill(''));
  if (room <= getTextWidth('...')) return fitLine(full, maxPx);
  return fitLine(fill(pxTruncate(name, room)), maxPx);
}

/** Pixel + byte truncation (kept under its old name for callers that only had a char cap). */
export function truncate(value: string, maxPx: number, maxBytes = TEXT_BYTES_CREATE): string {
  return fitLine(value, maxPx, maxBytes);
}

/** Inner width of a container: width − 2·(padding + border). */
export function innerWidth(width: number, padding: number, border = 0): number {
  return width - 2 * (padding + border);
}

/** Lines that fit in a container: (height − 2·(padding + border)) / 27. */
export function linesFor(height: number, padding: number, border = 0): number {
  return Math.floor((height - 2 * (padding + border)) / LINE_HEIGHT);
}

const SPACE_WIDTH = getTextWidth(' ') || 5;

function spacesForPx(targetPx: number): string {
  if (targetPx <= 0) return '';
  return ' '.repeat(Math.floor(targetPx / SPACE_WIDTH));
}

/** `left …spaces… right` within `innerWidthPx`; the left part is cut first if both don't fit. */
export function alignRow(left: string, right: string, innerWidthPx: number): string {
  const rightWidth = getTextWidth(right);
  const minGap = SPACE_WIDTH * 2;
  let l = left;
  if (getTextWidth(l) + minGap + rightWidth > innerWidthPx) {
    l = pxTruncate(l, Math.max(0, innerWidthPx - rightWidth - minGap));
  }
  const available = innerWidthPx - getTextWidth(l) - rightWidth - 2;
  if (!right) return l;
  if (available <= 0) return `${l} ${right}`;
  return `${l}${spacesForPx(available)}${right}`;
}

/** Three parts on one line: left, centred, right (falls back to `left center … right`). */
export function alignThree(left: string, center: string, right: string, innerWidthPx: number): string {
  const leftWidth = getTextWidth(left);
  const centerWidth = getTextWidth(center);
  const rightWidth = getTextWidth(right);
  const centerStart = Math.max(0, Math.floor((innerWidthPx - centerWidth) / 2));
  const leftEnd = leftWidth + 4;
  const rightStart = Math.max(centerStart + centerWidth + 4, innerWidthPx - rightWidth - 2);

  if (leftEnd >= centerStart || rightStart + rightWidth > innerWidthPx) {
    return alignRow(`${left} ${center}`, right, innerWidthPx);
  }
  const gapAfterLeft = centerStart - leftWidth;
  const gapAfterCenter = rightStart - (centerStart + centerWidth);
  return `${left}${spacesForPx(gapAfterLeft)}${center}${spacesForPx(gapAfterCenter)}${right}`;
}

export function centerLine(text: string, innerWidthPx: number): string {
  const fitted = fitLine(text, innerWidthPx);
  const leftPx = Math.max(0, (innerWidthPx - getTextWidth(fitted) - 4) / 2);
  return `${spacesForPx(leftPx)}${fitted}`;
}

/**
 * Greedy word wrap to `maxPx`, at most `maxLines` lines; the last line is cut with `...`.
 * Explicit wrapping keeps the line count predictable (the firmware would wrap anyway).
 */
export function wrapText(text: string, maxPx: number, maxLines: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    const words = paragraph.split(/\s+/).filter(Boolean);
    let line = '';
    for (const word of words) {
      const candidate = line ? `${line} ${word}` : word;
      if (getTextWidth(candidate) <= maxPx) {
        line = candidate;
      } else {
        if (line) lines.push(line);
        line = getTextWidth(word) <= maxPx ? word : pxTruncate(word, maxPx);
      }
    }
    lines.push(line);
  }
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  kept[maxLines - 1] = pxTruncate(`${kept[maxLines - 1]} ${lines[maxLines]}`, maxPx);
  if (!kept[maxLines - 1].endsWith('...')) kept[maxLines - 1] = pxTruncate(`${kept[maxLines - 1]}...`, maxPx);
  return kept;
}

/** Fits each line to `maxPx`, keeps at most `maxLines`, joins with `\n`. */
export function fitLines(lines: readonly string[], maxPx: number, maxLines: number): string {
  return lines.slice(0, maxLines).map((l) => fitLine(l, maxPx)).join('\n');
}

const STREET_PREFIXES: Array<[RegExp, string]> = [
  [/^Gran Via de les Corts Catalanes\b/, 'Gran Via'],
  [/^Carrer\s+/, 'C/ '],
  [/^Avinguda\s+/, 'Av. '],
  [/^Passeig\s+/, 'Pg. '],
  [/^Plaça\s+/, 'Pl. '],
  [/^Ronda\s+/, 'Rda. '],
  [/^Travessera\s+/, 'Trav. '],
];

/** Standard Catalan street-type abbreviations for tight containers (hud-design §5). Not for stations. */
export function abbreviateStreet(name: string): string {
  for (const [re, short] of STREET_PREFIXES) {
    if (re.test(name)) return name.replace(re, short);
  }
  return name;
}

export { getTextWidth, pxTruncate };
