// Pure golden builders shared by scripts/record-fixtures.ts (writes tests/fixtures/expected/**)
// and the worker tests (toMatchFileSnapshot against the same files). Input: recorded raw
// upstream JSON looked up by fixture file name; no network, no Date.now().
import { V1_LINE_NAMES } from '../../shared/lines';
import type { ArrivalsResponse, ExitsResponse, Itinerary, PlanResponse, StationExit, StationId, TransfersResponse, WalkResponse } from '../../shared/types';
import { mapOsrm, type OsrmResponse } from '../../server/providers/osrm-foot';
import { mapTransitousPlan, type MotisPlanResponse } from '../../server/providers/transitous';
import { mapValhalla, type ValhallaResponse } from '../../server/providers/valhalla';
import { finalizeArrivals } from '../../server/lib/arrivals';
import { sanitizeFeed } from '../../server/lib/gtfs-rt';
import { attachExits, rankItineraries, stationsNeedingExits } from '../../server/lib/itineraries';
import type { StationIndex } from '../../server/lib/station-index';
import { composeTransfers, type CuratedFile } from '../../server/lib/transfers';
import { mapTmbPlan, MAX_ITINERARIES, type TmbPlanResponse } from '../../server/providers/tmb-planner';
import { grupOf, mapCorresp, mapExits, parseTmbDate, type AccessProps, type CorrespProps, type FeatureCollection, type FisicProps } from '../../server/providers/tmb-transit';
import { buildFgcSnapshot, fgcArrivals } from '../../server/providers/fgc-gtfsrt';
import { mapImetro, type ImetroResponse } from '../../server/providers/tmb-imetro';
import { fgcExits } from '../../server/providers/fgc-exits';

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

/** §4.6 step 5 from recorded station exits (same as attachStationExits in server/routes/plan.ts). */
function withRecordedExits(ranked: Itinerary[], lookup: TransitLookup): Itinerary[] {
  const exits = new Map<string, StationExit[]>();
  for (const id of stationsNeedingExits(ranked)) {
    const hit = exitsFromTransit(id as StationId, lookup);
    if (hit) exits.set(id, hit.exits);
  }
  return attachExits(ranked, exits);
}

export async function planGolden(raw: TmbPlanResponse, lookup: TransitLookup, capturedAt: number, index: StationIndex): Promise<PlanResponse> {
  const ranked = rankItineraries(await mapTmbPlan(raw, { index }), false).slice(0, MAX_ITINERARIES);
  return { data: withRecordedExits(ranked, lookup), source: 'tmb-planner', fetchedAt: capturedAt };
}

export function exitsGolden(stationId: StationId, lookup: TransitLookup, capturedAt: number): ExitsResponse | undefined {
  const hit = exitsFromTransit(stationId, lookup);
  if (!hit) return undefined;
  return { data: hit.exits, source: 'tmb-transit', fetchedAt: capturedAt, ...(hit.sourceUpdatedAt !== undefined ? { sourceUpdatedAt: hit.sourceUpdatedAt } : {}) };
}

/** /stations/FGC:<id>/exits from the bundled OSM extract (fixture client goldens; `fetchedAt` = the OSM date). */
export function osmExitsGolden(stationId: StationId): ExitsResponse {
  const r = fgcExits(stationId);
  return { data: r.exits, source: 'osm-exits', fetchedAt: r.sourceUpdatedAt ?? 0, ...(r.sourceUpdatedAt !== undefined ? { sourceUpdatedAt: r.sourceUpdatedAt } : {}) };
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

/** /realtime/metro/:code answer for a recorded iMetro response, as of `capturedAt`. */
export function metroGolden(raw: ImetroResponse, code: string, capturedAt: number): ArrivalsResponse {
  const mapped = mapImetro(raw, code);
  return {
    data: finalizeArrivals(mapped.arrivals, capturedAt),
    source: 'tmb-imetro',
    fetchedAt: capturedAt,
    ...(mapped.sourceUpdatedAt !== undefined ? { sourceUpdatedAt: mapped.sourceUpdatedAt } : {}),
  };
}

/** /realtime/fgc/:stopId answer for a recorded trip-updates file, as of `capturedAt`. */
export function fgcGolden(bytes: Uint8Array, stopId: string, capturedAt: number, index: StationIndex): ArrivalsResponse | undefined {
  const feed = sanitizeFeed(bytes, Math.floor(capturedAt / 1000));
  if (!feed) return undefined;
  const value = buildFgcSnapshot(feed.feed, undefined, index);
  return {
    data: finalizeArrivals(fgcArrivals(value, stopId, index), capturedAt),
    source: 'fgc-gtfsrt',
    fetchedAt: capturedAt,
    sourceUpdatedAt: (feed.feed.header.timestamp ?? 0) * 1000,
    ...(feed.old ? { stale: true as const } : {}),
  };
}

// ─────────────────────────── Slice 5: walking routers and the Transitous fallback ───────────────────────────

/** Recorded Valhalla / OSRM JSON → the /v1/walk envelope the Worker serves. */
export function walkGolden(raw: unknown, source: 'valhalla' | 'osrm-foot', capturedAt: number): WalkResponse {
  const data = source === 'valhalla' ? mapValhalla(raw as ValhallaResponse) : mapOsrm(raw as OsrmResponse);
  return { data, source, fetchedAt: capturedAt };
}

/** Recorded Transitous /plan JSON → the /v1/plan envelope of the fallback (ranked, ≤ 3). */
export async function transitousGolden(raw: unknown, lookup: TransitLookup, capturedAt: number, index: StationIndex): Promise<PlanResponse> {
  const ranked = rankItineraries(await mapTransitousPlan(raw as MotisPlanResponse, { index }), false).slice(0, MAX_ITINERARIES);
  return { data: withRecordedExits(ranked, lookup), source: 'transitous', fetchedAt: capturedAt };
}
