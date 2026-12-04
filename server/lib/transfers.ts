// Curated transfer table (server/data/transfers.json, api-contract §7.2) and the merge with TMB
// `corresp` rows. Curated rows win for the same (fromLine, toLine, toStationId) because they
// carry the change time and the S9 hint; lines with no information get the 180 s default.
import type { LocalizedText, StationId, TransferInfo } from '../../shared/types';
import type { IndexedStation } from './station-index';

export const DEFAULT_TRANSFER_S = 180;

export interface CuratedFile {
  meta: { source: string; updated: string; note?: string };
  inStation: Array<{ stationId: string; name?: string; lines: string[]; minTransferS?: number; walkDistanceM?: number }>;
  links: Array<{
    a: { stationId: string; lines: string[] };
    b: { stationId: string; lines: string[] };
    minTransferS?: number;
    walkDistanceM?: number;
    hintAtoB?: LocalizedText;
    hintBtoA?: LocalizedText;
  }>;
}

export function followSignsHint(line: string): LocalizedText {
  return { es: `Sigue las indicaciones de la ${line}`, en: `Follow the signs for ${line}` };
}

/** Every curated TransferInfo that starts at `stationId`. */
export function curatedTransfers(file: CuratedFile, stationId: string): TransferInfo[] {
  const out: TransferInfo[] = [];
  for (const row of file.inStation) {
    if (row.stationId !== stationId) continue;
    for (const fromLine of row.lines) {
      for (const toLine of row.lines) {
        if (fromLine === toLine) continue;
        out.push({
          stationId: stationId as StationId,
          fromLine,
          toLine,
          toStationId: stationId as StationId,
          minTransferS: row.minTransferS ?? DEFAULT_TRANSFER_S,
          ...(row.walkDistanceM !== undefined ? { walkDistanceM: row.walkDistanceM } : {}),
          hint: followSignsHint(toLine),
          source: 'curated',
        });
      }
    }
  }
  for (const link of file.links) {
    const sides = [
      [link.a, link.b, link.hintAtoB],
      [link.b, link.a, link.hintBtoA],
    ] as const;
    for (const [from, to, hint] of sides) {
      if (from.stationId !== stationId) continue;
      for (const fromLine of from.lines) {
        for (const toLine of to.lines) {
          out.push({
            stationId: stationId as StationId,
            fromLine,
            toLine,
            toStationId: to.stationId as StationId,
            minTransferS: link.minTransferS ?? DEFAULT_TRANSFER_S,
            ...(link.walkDistanceM !== undefined ? { walkDistanceM: link.walkDistanceM } : {}),
            ...(hint ? { hint } : {}),
            source: 'curated',
          });
        }
      }
    }
  }
  return out;
}

/** Same-station pairs of the station's v1 lines that nothing else describes (source 'default'). */
export function defaultTransfers(stationId: string, station: IndexedStation, v1Lines: readonly string[], known: readonly TransferInfo[]): TransferInfo[] {
  const lines = station.lines.filter((l) => v1Lines.includes(l));
  const out: TransferInfo[] = [];
  for (const fromLine of lines) {
    for (const toLine of lines) {
      if (fromLine === toLine) continue;
      if (known.some((t) => t.fromLine === fromLine && t.toLine === toLine && t.toStationId === stationId)) continue;
      out.push({ stationId: stationId as StationId, fromLine, toLine, toStationId: stationId as StationId, minTransferS: DEFAULT_TRANSFER_S, source: 'default' });
    }
  }
  return out;
}

const pairKey = (t: TransferInfo) => `${t.fromLine}>${t.toLine}@${t.toStationId}`;

/** TMB rows + curated rows (curated wins per pair), sorted by fromLine, toLine, toStationId. */
export function mergeTransfers(tmb: readonly TransferInfo[], curated: readonly TransferInfo[]): TransferInfo[] {
  const byKey = new Map<string, TransferInfo>();
  for (const t of tmb) byKey.set(pairKey(t), t);
  for (const t of curated) byKey.set(pairKey(t), t);
  return [...byKey.values()].sort((a, b) => a.fromLine.localeCompare(b.fromLine) || a.toLine.localeCompare(b.toLine) || a.toStationId.localeCompare(b.toStationId));
}

export interface ComposedTransfers {
  data: TransferInfo[];
  /** 'merged' when TMB and curated rows both contributed. */
  source: 'merged' | 'tmb-transit' | 'curated';
}

/** The /transfers payload: TMB rows + curated rows (curated wins) + 180 s defaults for the rest. */
export function composeTransfers(stationId: string, station: IndexedStation, tmbRows: readonly TransferInfo[], curated: CuratedFile, v1Lines: readonly string[]): ComposedTransfers {
  const curatedRows = curatedTransfers(curated, stationId);
  const merged = mergeTransfers(tmbRows, curatedRows);
  const data = [...merged, ...defaultTransfers(stationId, station, v1Lines, merged)];
  const source = tmbRows.length && curatedRows.length ? 'merged' : tmbRows.length ? 'tmb-transit' : 'curated';
  return { data, source };
}
