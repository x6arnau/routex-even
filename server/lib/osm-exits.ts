// OSM station exits for FGC stations (api-contract §7.1, data-sources "OSM subway entrance
// extract"). Built ONCE at build time by scripts/data/build-osm-exits.ts from a single Overpass
// query (ADR-005 bans Overpass only at runtime) into server/data/osm-exits.json, bundled with the
// Worker and served by server/providers/fgc-exits.ts. Data © OpenStreetMap contributors, ODbL 1.0
// (NOTICE). No Worker-only types here: the build script imports this module too.
//
// Transform rules (pure, unit-tested on tests/fixtures/osm/overpass-sample.json):
//   entrances  nodes tagged railway=subway_entrance or railway=train_station_entrance, and the
//              entrance=* nodes of station buildings (building=train_station, railway=station or
//              public_transport=station ways; surface stations rarely have the railway tags),
//              except entrance=no / emergency / service; each is assigned to the nearest FGC
//              station within OSM_EXIT_RADIUS_M, and also to any other within OSM_SHARED_MAX_M
//              and at most OSM_SHARED_EXTRA_M farther (interchange complexes share accesses);
//              nodes whose operator / network names TMB (Metro de Barcelona) and not FGC are
//              skipped (shared interchanges)
//   name       `name` unless it only repeats the station name, else `ref`, else `addr:street`,
//              else the compass point from the station centroid (`NE`); names repeated within a
//              station get the compass point of each door from the group's mean position
//              (`Via Augusta-Doctor Roux NE` / `… SW`), never a number
//   lift       elevator=yes, highway=elevator on the node, or a street-level highway=elevator
//              node (not indoor=yes / location=underground, not itself an entrance) within
//              OSM_LIFT_NEAR_M of an entrance not tagged wheelchair=no → `lift` (kind elevator)
//   escalator  conveying=* → `escalator` (kind escalator); otherwise kind stairs (assumption:
//              most untagged entrances are stairs)
//   wheelchair kept in the file (yes → true, no / limited → false); on the wire `accessible` is
//              true only for a lift entrance (unless wheelchair=no), false for wheelchair=no /
//              limited, else omitted: wheelchair=yes without a lift is step-free, not a lift
//   rounding   lat / lng to 6 decimals; exits sorted by name (Catalan collation), then id
import { V1_LINES, type LatLon, type StationExit, type StationId } from '../../shared/types';
import { bearingDeg, haversineM } from '../../shared/geo';
import { normalizeStationName, type StationIndexFile } from './station-index';

/** An entrance belongs to the nearest FGC station within this distance (m): big underground stations spread their accesses ~150–200 m from the GTFS parent stop. */
export const OSM_EXIT_RADIUS_M = 200;
/** Station buildings whose entrance=* nodes are exits: searched this close to the station (m). */
export const OSM_BUILDING_RADIUS_M = 150;
/** A highway=elevator node this close to an entrance makes it a lift entrance (m). */
export const OSM_LIFT_NEAR_M = 20;
/**
 * Interchange complexes share their accesses: an entrance also belongs to every other FGC station
 * within OSM_SHARED_MAX_M of it whose distance exceeds the nearest station's by at most
 * OSM_SHARED_EXTRA_M (Pl. Molina L7 and Sant Gervasi L6 are 77 m apart; their five accesses lie
 * 50–73 m from Pl. Molina and slightly nearer Sant Gervasi).
 */
export const OSM_SHARED_MAX_M = 100;
export const OSM_SHARED_EXTRA_M = 40;

/** One exit in the bundled file (compact; mapped to StationExit by `toStationExits`). */
export interface OsmExitRow {
  /** OSM node id. */
  id: number;
  name: string;
  lat: number;
  lng: number;
  wheelchair?: boolean;
  lift?: true;
  escalator?: true;
}

export interface OsmExitsMeta {
  source: string;
  licence: string;
  attribution: string;
  /** Overpass `osm3s.timestamp_osm_base`: the OSM data date (envelope `sourceUpdatedAt`). */
  osmBase?: string;
  builtAt: string;
  radiusM: number;
  /** FGC stations considered / with at least one exit / exits in the file. */
  stations: number;
  stationsWithExits: number;
  exits: number;
  /** The same counts for the stations of v1 lines (L6, L7, L8, L12). */
  v1Stations?: number;
  v1StationsWithExits?: number;
}

export interface OsmExitsFile {
  meta: OsmExitsMeta;
  byStation: Record<string, OsmExitRow[]>;
}

export const EMPTY_OSM_EXITS: OsmExitsFile = {
  meta: { source: 'none', licence: 'ODbL-1.0', attribution: '© OpenStreetMap contributors', builtAt: '', radiusM: OSM_EXIT_RADIUS_M, stations: 0, stationsWithExits: 0, exits: 0 },
  byStation: {},
};

/** The subset of an Overpass JSON answer the transform reads. */
export interface OverpassNode {
  type: 'node' | string;
  id: number;
  lat?: number;
  lon?: number;
  tags?: Record<string, string>;
}

export interface OverpassResponse {
  osm3s?: { timestamp_osm_base?: string };
  /** Set by Overpass on a query timeout or memory exhaustion (HTTP 200, partial `elements`). */
  remark?: string;
  elements: OverpassNode[];
}

/** v1 lines: the build refuses an extract below this share of stations with exits (unit test gate). */
export const OSM_MIN_V1_COVERAGE = 0.8;
/** …or one that loses more than this share of the stations with exits of the current file. */
export const OSM_MAX_STATION_LOSS = 0.2;

/**
 * Why an Overpass answer must not be used (undefined = fine): a runtime error `remark` (timeout,
 * out of memory: Overpass answers HTTP 200 with partial or empty `elements`), or no elements.
 */
export function overpassProblem(answer: OverpassResponse): string | undefined {
  if (!Array.isArray(answer.elements)) return 'no `elements` in the answer';
  if (answer.remark && /error|timed out|timeout|out of memory/i.test(answer.remark)) return `Overpass remark: ${answer.remark.slice(0, 200)}`;
  if (answer.elements.length === 0) return 'empty answer (0 elements)';
  return undefined;
}

/**
 * Why a freshly built extract must not replace the current one (undefined = fine): v1 coverage
 * below OSM_MIN_V1_COVERAGE, or more than OSM_MAX_STATION_LOSS of the current stations with
 * exits lost (a truncated answer). `--force` in the build script overrides it.
 */
export function coverageRegression(next: OsmExitsMeta, current?: OsmExitsMeta): string | undefined {
  if (next.v1Stations && (next.v1StationsWithExits ?? 0) / next.v1Stations < OSM_MIN_V1_COVERAGE) {
    return `v1 coverage ${next.v1StationsWithExits ?? 0}/${next.v1Stations} is below ${Math.round(OSM_MIN_V1_COVERAGE * 100)}%`;
  }
  if (current && current.stationsWithExits > 0 && next.stationsWithExits < current.stationsWithExits * (1 - OSM_MAX_STATION_LOSS)) {
    return `stations with exits fell from ${current.stationsWithExits} to ${next.stationsWithExits}`;
  }
  return undefined;
}

export interface StationForExits {
  id: string;
  name: string;
  location: LatLon;
  /** Serves an FGC v1 line (coverage report only). */
  v1?: boolean;
}

const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;
const COMPASS16 = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'] as const;

/** Compass point (8-wind) of `p` seen from `from`. */
export function compassPoint(from: LatLon, p: LatLon): string {
  return COMPASS[Math.round(bearingDeg(from, p) / 45) % 8];
}

/** Compass point (16-wind) of `p` seen from `from`. */
export function compassPoint16(from: LatLon, p: LatLon): string {
  return COMPASS16[Math.round(bearingDeg(from, p) / 22.5) % 16];
}

const round6 = (v: number) => Math.round(v * 1e6) / 1e6;

const NOT_A_WAY_IN = new Set(['no', 'emergency', 'service']);

/**
 * A station access. The query only returns railway entrances, elevators and the entrance=* nodes
 * of station buildings, so any entrance=* node here is a door of a station building.
 */
function isEntrance(tags: Record<string, string>): boolean {
  if (tags.railway === 'subway_entrance' || tags.railway === 'train_station_entrance') return true;
  return tags.entrance !== undefined && !NOT_A_WAY_IN.has(tags.entrance);
}

/** A lift at street level (an indoor / underground lift near an entrance is a platform lift). */
function isStreetLift(tags: Record<string, string>): boolean {
  return tags.highway === 'elevator' && tags.indoor !== 'yes' && tags.location !== 'underground';
}

/** Operator / network says TMB (metro) and not FGC: an interchange entrance of the metro station. */
function isTmbOnly(tags: Record<string, string>): boolean {
  const who = `${tags.operator ?? ''} ${tags.network ?? ''}`;
  return /\bTMB\b|Transports Metropolitans|Metro de Barcelona/i.test(who) && !/\bFGC\b|Ferrocarrils/i.test(who);
}

function wheelchair(tags: Record<string, string>): boolean | undefined {
  const v = tags.wheelchair;
  if (v === 'yes') return true;
  if (v === 'no' || v === 'limited') return false;
  return undefined;
}

/**
 * The FGC stations an entrance at `p` belongs to: the nearest within `radiusM`, plus any other
 * within OSM_SHARED_MAX_M and at most OSM_SHARED_EXTRA_M farther than it (shared interchange
 * accesses). Nearest first.
 */
export function stationsForEntrance(p: LatLon, stations: readonly StationForExits[], radiusM = OSM_EXIT_RADIUS_M): StationForExits[] {
  const near = stations
    .map((s) => ({ s, d: haversineM(s.location, p) }))
    .filter((x) => x.d <= radiusM)
    .sort((a, b) => a.d - b.d || a.s.id.localeCompare(b.s.id));
  if (!near.length) return [];
  const best = near[0].d;
  return near.filter((x, i) => i === 0 || (x.d <= OSM_SHARED_MAX_M && x.d - best <= OSM_SHARED_EXTRA_M)).map((x) => x.s);
}

/**
 * Exits of one station sharing a name (two `Via Augusta-Doctor Roux` doors, one per side of the
 * street) are told apart by their compass point from the group's mean position
 * (`Via Augusta-Doctor Roux NE` / `… SW`), never by a number a reader would take for a street
 * number; if that still repeats, by the compass point from the station; then by a letter.
 * Unnamed doors (the name is already a compass point from the station, `NW`) take the 16-wind
 * point from the station instead (`NNW` / `WNW`), then a letter (`NW A`).
 */
export function disambiguateNames(rows: OsmExitRow[], station: LatLon): void {
  const groups = new Map<string, OsmExitRow[]>();
  for (const r of rows) groups.set(r.name, [...(groups.get(r.name) ?? []), r]);
  const unique = (names: string[]) => new Set(names).size === names.length;
  const at = (r: OsmExitRow) => ({ lat: r.lat, lon: r.lng });
  for (const [name, group] of groups) {
    if (group.length < 2) continue;
    const letters = group.map((_, i) => `${name} ${String.fromCharCode(65 + i)}`);
    let names: string[];
    if ((COMPASS as readonly string[]).includes(name)) {
      names = group.map((r) => compassPoint16(station, at(r)));
      if (!unique(names) || names.some((n) => n !== name && groups.has(n))) names = letters;
    } else {
      const mean = { lat: group.reduce((a, r) => a + r.lat, 0) / group.length, lon: group.reduce((a, r) => a + r.lng, 0) / group.length };
      names = group.map((r) => `${name} ${compassPoint(mean, at(r))}`);
      if (!unique(names)) names = group.map((r) => `${name} ${compassPoint(station, at(r))}`);
      if (!unique(names)) names = letters;
    }
    group.forEach((r, i) => {
      r.name = names[i];
    });
  }
}

/** Overpass answer + FGC stations → the bundled file (pure; `builtAt` passed in). */
export function buildOsmExits(answer: OverpassResponse, stations: readonly StationForExits[], builtAt: string, radiusM = OSM_EXIT_RADIUS_M): OsmExitsFile {
  const nodes = answer.elements.filter((e): e is OverpassNode & { lat: number; lon: number } => e.type === 'node' && typeof e.lat === 'number' && typeof e.lon === 'number');
  // Street lifts that are not themselves an entrance (a lift entrance is its own row; it does
  // not make the stairs next to it a lift entrance).
  const elevators = nodes.filter((n) => isStreetLift(n.tags ?? {}) && !isEntrance(n.tags ?? {})).map((n) => ({ lat: n.lat, lon: n.lon }));
  const byStation: Record<string, OsmExitRow[]> = {};
  const seen = new Set<number>();
  for (const node of nodes) {
    const tags = node.tags ?? {};
    if (!isEntrance(tags) || isTmbOnly(tags) || seen.has(node.id)) continue;
    seen.add(node.id);
    const p = { lat: node.lat, lon: node.lon };
    const w = wheelchair(tags);
    const nearLift = w !== false && elevators.some((e) => haversineM(e, p) <= OSM_LIFT_NEAR_M);
    const lift = tags.elevator === 'yes' || tags.highway === 'elevator' || nearLift;
    for (const station of stationsForEntrance(p, stations, radiusM)) {
      const ownName = tags.name && normalizeStationName(tags.name) !== normalizeStationName(station.name) ? tags.name : undefined;
      const name = (ownName ?? tags.ref ?? tags['addr:street'] ?? compassPoint(station.location, p)).trim();
      const row: OsmExitRow = {
        id: node.id,
        name,
        lat: round6(node.lat),
        lng: round6(node.lon),
        ...(w !== undefined ? { wheelchair: w } : {}),
        ...(lift ? { lift: true as const } : {}),
        ...(!lift && tags.conveying ? { escalator: true as const } : {}),
      };
      (byStation[station.id] ??= []).push(row);
    }
  }
  let exits = 0;
  const sorted: Record<string, OsmExitRow[]> = {};
  const where = new Map(stations.map((s) => [s.id, s.location]));
  for (const id of Object.keys(byStation).sort()) {
    const rows = byStation[id].sort((a, b) => a.name.localeCompare(b.name, 'ca') || a.id - b.id);
    disambiguateNames(rows, where.get(id) as LatLon);
    rows.sort((a, b) => a.name.localeCompare(b.name, 'ca') || a.id - b.id);
    sorted[id] = rows;
    exits += rows.length;
  }
  const v1 = stations.filter((s) => s.v1);
  return {
    meta: {
      source: 'OpenStreetMap via the Overpass API (build time, scripts/data/build-osm-exits.ts)',
      licence: 'ODbL-1.0',
      attribution: '© OpenStreetMap contributors',
      ...(answer.osm3s?.timestamp_osm_base ? { osmBase: answer.osm3s.timestamp_osm_base } : {}),
      builtAt,
      radiusM,
      stations: stations.length,
      stationsWithExits: stations.filter((s) => sorted[s.id]?.length).length,
      exits,
      ...(v1.length ? { v1Stations: v1.length, v1StationsWithExits: v1.filter((s) => sorted[s.id]?.length).length } : {}),
    },
    byStation: sorted,
  };
}

/**
 * The Overpass QL of the build (one request): railway entrances and elevators around every
 * station, plus the entrance=* nodes of the station buildings near it.
 */
export function overpassQuery(stations: readonly StationForExits[], radiusM = OSM_EXIT_RADIUS_M, buildingM = OSM_BUILDING_RADIUS_M): string {
  const around = (s: StationForExits, m: number) => `around:${m},${s.location.lat.toFixed(6)},${s.location.lon.toFixed(6)}`;
  const doors = stations.flatMap((s) => [
    `  node(${around(s, radiusM)})["railway"~"^(subway_entrance|train_station_entrance)$"];`,
    `  node(${around(s, radiusM)})["highway"="elevator"];`,
  ]);
  const halls = stations.flatMap((s) => [
    `  way(${around(s, buildingM)})["building"="train_station"];`,
    `  way(${around(s, buildingM)})["railway"="station"];`,
    `  way(${around(s, buildingM)})["public_transport"="station"];`,
  ]);
  return ['[out:json][timeout:180];', '(', ...doors, ')->.doors;', '(', ...halls, ')->.halls;', 'node(w.halls)["entrance"]->.hallDoors;', '(.doors; .hallDoors;);', 'out body;', ''].join('\n');
}

/** The exits of one station as StationExit (api-contract §7.1 OSM mapping). */
export function toStationExits(stationId: StationId, rows: readonly OsmExitRow[]): StationExit[] {
  return rows.map((r) => ({
    id: `OSM:node/${r.id}`,
    stationId,
    name: r.name,
    location: { lat: r.lat, lon: r.lng },
    kind: r.lift ? 'elevator' : r.escalator ? 'escalator' : 'stairs',
    // `accessible` means a lift on the wire (StationExit; the HUD `(ascensor)` label): OSM
    // wheelchair=yes alone is step-free (ramp, level), not a lift, so it is not carried over.
    ...(r.lift ? { accessible: r.wheelchair !== false } : r.wheelchair === false ? { accessible: false } : {}),
    source: 'OSM',
  }));
}

/** The FGC stations of the station index (every line: S/R stations get exits too). */
export function fgcStations(index: StationIndexFile): StationForExits[] {
  const v1 = new Set(Object.entries(V1_LINES).filter(([, agency]) => agency === 'FGC').map(([line]) => line));
  return Object.entries(index.byStationId)
    .filter(([id]) => id.startsWith('FGC:'))
    .map(([id, s]) => ({ id, name: s.name, location: s.location, v1: s.lines.some((l) => v1.has(l)) }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

/** One station array per line: small diffs when OSM changes. */
export function serializeOsmExits(file: OsmExitsFile): string {
  const ids = Object.keys(file.byStation);
  const body = ids.map((id) => `    ${JSON.stringify(id)}: [\n${file.byStation[id].map((r) => `      ${JSON.stringify(r)}`).join(',\n')}\n    ]`).join(',\n');
  return `{\n  "meta": ${JSON.stringify(file.meta, null, 2).replace(/\n/g, '\n  ')},\n  "byStation": {\n${body}\n  }\n}\n`;
}
