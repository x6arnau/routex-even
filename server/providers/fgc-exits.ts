// FGC station exits (api-contract §7.1): the bundled OSM extract server/data/osm-exits.json,
// built once at build time by scripts/data/build-osm-exits.ts (one Overpass query; ADR-005 bans
// Overpass only at runtime). No network at runtime. Envelope `source: 'osm-exits'` carries the
// "© OpenStreetMap contributors" (ODbL) credit (api-contract §2.13); `sourceUpdatedAt` is the
// OSM data date of the extract (Overpass `timestamp_osm_base`), else its build date.
import type { StationExit, StationId } from '../../shared/types';
import { osmExitsFile } from '../lib/data';
import { toStationExits, type OsmExitsFile } from '../lib/osm-exits';

export interface FgcExits {
  exits: StationExit[];
  sourceUpdatedAt?: number;
}

/** The OSM exits of an FGC station (`[]` when OSM has none near it). */
export function fgcExits(stationId: StationId, file: OsmExitsFile = osmExitsFile): FgcExits {
  const rows = Object.prototype.hasOwnProperty.call(file.byStation, stationId) ? file.byStation[stationId] : [];
  const updated = Date.parse(file.meta.osmBase ?? file.meta.builtAt);
  return { exits: toStationExits(stationId, rows), ...(Number.isFinite(updated) ? { sourceUpdatedAt: updated } : {}) };
}
