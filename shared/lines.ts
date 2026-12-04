// Line-name normalization and the v1 allow-list (ADR-006), shared by the client and the Worker.
// TMB names its branches L9N / L9S / L10N / L10S (Verified 2026-12-04 in Transit `linies/metro`).
import { V1_LINES, type Agency, type MetroLine } from './types';

const METRO_RE = /^L?\s*(\d{1,2})\s*([NS])?$/i;

/**
 * 'L5' | '5' | 'l9n' | 'L 10 S' → 'L5' | 'L5' | 'L9N' | 'L10S'. Other names (S1, R5, RL1, FM, V7)
 * are returned trimmed and upper-cased; empty input → ''.
 */
export function normalizeLine(raw: string | number | null | undefined): string {
  const text = String(raw ?? '').trim();
  if (!text) return '';
  const m = text.match(METRO_RE);
  if (m) return `L${Number(m[1])}${(m[2] ?? '').toUpperCase()}`;
  return text.toUpperCase().replace(/\s+/g, '');
}

export function isV1Line(line: string | null | undefined): line is MetroLine {
  return !!line && Object.prototype.hasOwnProperty.call(V1_LINES, line);
}

/** Operator of a v1 line, else undefined. */
export function v1Agency(line: string | null | undefined): Agency | undefined {
  return isV1Line(line) ? V1_LINES[line] : undefined;
}

export const V1_LINE_NAMES = Object.keys(V1_LINES) as MetroLine[];

/** 'L9' / 'L10' expand to both branches; other v1 names map to themselves; non-v1 → []. */
export function expandLine(raw: string): MetroLine[] {
  const line = normalizeLine(raw);
  if (line === 'L9' || line === 'L10') return V1_LINE_NAMES.filter((l) => l === `${line}N` || l === `${line}S`);
  return isV1Line(line) ? [line] : [];
}

/** Language-neutral chain for Itinerary.summary: 'L3 » L5' (U+00BB). */
export function lineChain(lines: readonly string[]): string {
  return lines.join(' » ');
}
