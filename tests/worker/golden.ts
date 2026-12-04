// Pure golden builders shared by scripts/record-fixtures.ts (writes tests/fixtures/expected/**)
// and the worker tests (toMatchFileSnapshot against the same files). Input: recorded raw
// upstream JSON looked up by fixture file name; no network, no Date.now().
import { V1_LINE_NAMES } from '../../shared/lines';
import type { ExitsResponse, PlanResponse, StationExit, StationId, TransfersResponse } from '../../shared/types';
import { attachExits, rankItineraries, stationsNeedingExits } from '../../server/lib/itineraries';
import type { StationIndex } from '../../server/lib/station-index';
import { composeTransfers, type CuratedFile } from '../../server/lib/transfers';
import { mapTmbPlan, MAX_ITINERARIES, type TmbPlanResponse } from '../../server/providers/tmb-planner';
import { grupOf, mapCorresp, mapExits, parseTmbDate, type AccessProps, type CorrespProps, type FeatureCollection, type FisicProps } from '../../server/providers/tmb-transit';

/** Returns a recorded transit fixture by file name (e.g. 'accessos-6660216.json'), or undefined. */
export type TransitLookup = (file: string) => unknown;

export const transitFile = {
  accessos: (grup: string) => `accessos-${grup}.json`,
  fisics: (grup: string, acces: string) => `fisics-${grup}-${acces}.json`,
  corresp: (lineCode: number, code: string) => `corresp-${lineCode}-${code}.json`,
};

export function serializeGolden(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

export function exitsFromTransit(stationId: StationId, lookup: TransitLookup): { exits: StationExit[]; sourceUpdatedAt?: number } | undefined {
  const grup = grupOf(stationId);
  const accessos = lookup(transitFile.accessos(grup)) as FeatureCollection<AccessProps> | undefined;
  if (!accessos) return undefined;
  const fisics: Record<string, FeatureCollection<FisicProps> | undefined> = {};
  for (const f of accessos.features) {
    const code = String(f.properties.CODI_ACCES);
    fisics[code] = lookup(transitFile.fisics(grup, code)) as FeatureCollection<FisicProps> | undefined;
  }
  return mapExits(stationId, accessos, fisics);
}

export async function planGolden(raw: TmbPlanResponse, lookup: TransitLookup, capturedAt: number, index: StationIndex): Promise<PlanResponse> {
  const ranked = rankItineraries(await mapTmbPlan(raw, { index }), false).slice(0, MAX_ITINERARIES);
  const exits = new Map<string, StationExit[]>();
  for (const id of stationsNeedingExits(ranked)) {
    const hit = exitsFromTransit(id as StationId, lookup);
    if (hit) exits.set(id, hit.exits);
  }
  return { data: attachExits(ranked, exits), source: 'tmb-planner', fetchedAt: capturedAt };
}

export function exitsGolden(stationId: StationId, lookup: TransitLookup, capturedAt: number): ExitsResponse | undefined {
  const hit = exitsFromTransit(stationId, lookup);
  if (!hit) return undefined;
  return { data: hit.exits, source: 'tmb-transit', fetchedAt: capturedAt, ...(hit.sourceUpdatedAt !== undefined ? { sourceUpdatedAt: hit.sourceUpdatedAt } : {}) };
}

export function transfersGolden(stationId: StationId, lookup: TransitLookup, capturedAt: number, index: StationIndex, curated: CuratedFile): TransfersResponse | undefined {
  const station = index.get(stationId);
  if (!station?.tmb) return undefined;
  const responses = station.tmb.map((l) => lookup(transitFile.corresp(l.lineCode, l.code)) as FeatureCollection<CorrespProps> | undefined);
  if (responses.some((r) => !r)) return undefined;
  const rows = station.tmb.flatMap((l, i) => mapCorresp(stationId, l.line, responses[i]!, index));
  const dates = responses.flatMap((r) => r!.features.map((f) => parseTmbDate(f.properties?.DATA))).filter((d): d is number => d !== undefined);
  const { data, source } = composeTransfers(stationId, station, rows, curated, V1_LINE_NAMES);
  return { data, source, fetchedAt: capturedAt, ...(dates.length ? { sourceUpdatedAt: Math.max(...dates) } : {}) };
}
