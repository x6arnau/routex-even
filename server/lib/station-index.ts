// Station index (api-contract §9): maps upstream ids to Routex StationIds. Built offline by
// scripts/data/build-tmb-stations.ts and scripts/data/build-fgc-index.ts into
// server/data/stations.json and bundled with the Worker. No Worker-only types here: the build
// scripts import this module too.
import type { Agency, LatLon, StationId } from '../../shared/types';

/** One TMB line at a station: line name, TMB line code (CODI_LINIA) and line-station code (CODI_ESTACIO = iMetro code). */
export interface TmbLineAtStation {
  line: string;
  lineCode: number;
  code: string;
}

export interface IndexedStation {
  name: string;
  location: LatLon;
  agency: Agency;
  /** Every line serving the station (FGC includes S/R lines). */
  lines: string[];
  /** TMB only: per-line codes, for iMetro and Transit `corresp`. */
  tmb?: TmbLineAtStation[];
  /** FGC only: platform stop_ids (GTFS location_type 0). */
  stops?: string[];
}

export interface StationIndexMeta {
  tmb?: { builtAt: string; dataDate?: string; stations: number };
  fgc?: { builtAt: string; feedStart?: string; feedEnd?: string; stations: number };
}

export interface StationIndexFile {
  meta: StationIndexMeta;
  byStationId: Record<string, IndexedStation>;
  /** TMB CODI_ESTACIO (= planner stopCode = iMetro code) → StationId. */
  byTmbCode: Record<string, string>;
  /** FGC stop_id (platform or parent) → StationId. */
  byFgcStop: Record<string, string>;
}

export const EMPTY_INDEX: StationIndexFile = { meta: {}, byStationId: {}, byTmbCode: {}, byFgcStop: {} };

export class StationIndex {
  constructor(readonly file: StationIndexFile) {}

  get(stationId: string): IndexedStation | undefined {
    return Object.prototype.hasOwnProperty.call(this.file.byStationId, stationId) ? this.file.byStationId[stationId] : undefined;
  }

  byTmbCode(code: string): StationId | undefined {
    const id = this.file.byTmbCode[code];
    return id as StationId | undefined;
  }

  byFgcStop(stopId: string): StationId | undefined {
    const id = this.file.byFgcStop[stopId] ?? this.file.byFgcStop[stopId.replace(/\d+$/, '')];
    return id as StationId | undefined;
  }

  /** Line-station code of `line` at a TMB station (for iMetro/corresp). */
  tmbCode(stationId: string, line: string): string | undefined {
    return this.get(stationId)?.tmb?.find((l) => l.line === line)?.code;
  }

  /** Epoch ms of the TMB data date (Transit `DATA`), if known. */
  tmbDataDate(): number | undefined {
    const d = this.file.meta.tmb?.dataDate;
    const ms = d ? Date.parse(d) : NaN;
    return Number.isFinite(ms) ? ms : undefined;
  }

  fgcBuiltAt(): number | undefined {
    const d = this.file.meta.fgc?.builtAt;
    const ms = d ? Date.parse(d) : NaN;
    return Number.isFinite(ms) ? ms : undefined;
  }
}

/** Normalized station name for the fallback matcher (§9): lower case, no accents, no 'Barcelona - '. */
export function normalizeStationName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/^barcelona\s*-\s*/, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}
