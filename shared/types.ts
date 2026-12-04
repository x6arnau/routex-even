// shared/types.ts
// Normalized wire types shared by the Routex client (src/) and Worker (server/).
// Contract: apps/routex/docs/api-contract.md (Draft v0.1). Inside /v1, changes are additive only.

// ─────────────────────────── Primitives ───────────────────────────

export const API_VERSION = 'v1' as const;

/** Milliseconds since the Unix epoch, UTC. Every instant in a response uses this. */
export type EpochMs = number;

/** WGS84 decimal degrees. Always an object in JSON; rounded to 6 decimals. */
export interface LatLon {
  lat: number;
  lon: number;
}

/** Google encoded polyline, precision 6 (factor 1e6), lat/lon order. */
export type Polyline6 = string;

export type Lang = 'es' | 'en';

export interface LocalizedText {
  es: string;
  en: string;
}

export type Agency = 'TMB' | 'FGC';

/** Metro lines in scope for v1 and their operator (ADR-006). Line names are an Assumption (Open check 1). */
export const V1_LINES = {
  L1: 'TMB', L2: 'TMB', L3: 'TMB', L4: 'TMB', L5: 'TMB',
  L9N: 'TMB', L9S: 'TMB', L10N: 'TMB', L10S: 'TMB', L11: 'TMB',
  L6: 'FGC', L7: 'FGC', L8: 'FGC', L12: 'FGC',
} as const satisfies Record<string, Agency>;
export type MetroLine = keyof typeof V1_LINES;

/** 'TMB:<codi_grup_estacio>' | 'FGC:<parent stop_id>'. Assumption pending Open check 2 (§9). */
export type StationId = `TMB:${string}` | `FGC:${string}`;

/** Who produced a piece of data. Drives attribution (§2.13). New values may be added inside /v1. */
export type DataSource =
  | 'tmb-planner' | 'transitous' | 'merged'        // planning (merged = more than one upstream)
  | 'valhalla' | 'osrm-foot'                        // walking
  | 'derived'                                       // client-side maneuvers from leg geometry
  | 'tmb-imetro' | 'fgc-gtfsrt'                     // real time (fgc-gtfsrt also for FGC alerts)
  | 'schedule'                                      // client-side Arrival built from the itinerary
  | 'tmb-transit' | 'osm-exits' | 'curated'         // station data
  | 'atm-alerts'                                    // ATM / T-mobilitat GTFS-RT alerts
  | 'photon'                                        // POI search
  | 'worker';                                       // the Worker itself (health)

// ─────────────────────────── Places ───────────────────────────

export type PlaceKind = 'address' | 'poi' | 'toponym' | 'station' | 'saved' | 'current';

export interface Place {
  /** 'photon:<osm_type><osm_id>' | 'icgc:<layer>:<lat5>,<lon5>' | 'saved:<uuid>' | 'current' */
  id: string;
  /** Primary name in its official form, e.g. 'Basílica de la Sagrada Família'. */
  name: string;
  /** One-line label for lists, e.g. 'Basílica de la Sagrada Família, Barcelona'. ≤ 64 chars after HUD truncation. */
  label: string;
  location: LatLon;
  municipality?: string;
  kind: PlaceKind;
  /** OSM 'key=value' for Photon results, e.g. 'railway=station'. */
  category?: string;
  /** 'user' = saved place or current position, built on the client. */
  source: 'icgc' | 'photon' | 'user';
  /** Straight-line distance from the search bias point, when one was sent. */
  distanceM?: number;
}

// ─────────────────────────── Itineraries ───────────────────────────

/** A point where a leg starts, ends or stops. */
export interface StopRef {
  /** Official name. Empty string for the journey origin/destination: the client shows the chosen Place. */
  name: string;
  location: LatLon;
  /** Set when the point is a metro station. */
  stationId?: StationId;
  /** Key for the real-time route: TMB iMetro codi_estacio ('523') or FGC GTFS stop_id ('PR1'). */
  realtimeId?: string;
  /** Platform/track label when the upstream gives one, e.g. '1'. (Addition) */
  track?: string;
}

export interface IntermediateStop extends StopRef {
  /** Scheduled arrival at this stop (used for underground progress, S8). */
  at?: EpochMs;
}

export type LegMode = 'WALK' | 'SUBWAY';

export interface Leg {
  mode: LegMode;
  from: StopRef;
  to: StopRef;
  start: EpochMs;
  end: EpochMs;
  /** Length along `geometry`. (Addition) */
  distanceM: number;
  geometry: Polyline6;

  // SUBWAY legs only
  /** Normalized line name, e.g. 'L5'. In v1 always a MetroLine. */
  line?: string;
  /** Destination shown on the train, e.g. "Vall d'Hebron". */
  headsign?: string;
  agency?: Agency;
  /** Stops between `from` and `to`, excluding both. */
  intermediateStops?: IntermediateStop[];
  /** Where to enter `from` (set when the previous leg is a street walk). */
  entrance?: StationExit;
  /** Where to leave `to` (set when the next leg is a street walk). */
  exit?: StationExit;

  // WALK legs only
  /** Turn-by-turn steps. Absent when the planner gives none: the client then calls /walk (ADR-008). */
  steps?: Maneuver[];
}

export interface Itinerary {
  /** 'it_' + 12 hex chars; deterministic (§2.8). */
  id: string;
  /** = legs[0].start */
  departure: EpochMs;
  /** = legs[legs.length - 1].end */
  arrival: EpochMs;
  durationS: number;
  /** Sum of WALK legs' distanceM. */
  walkDistanceM: number;
  /** Number of vehicle changes (SUBWAY legs − 1, min 0). */
  transfers: number;
  legs: Leg[];
  /** Language-neutral line chain, e.g. 'L3 » L5' (U+00BB; '›' is not in the G2 font); '' for walk-only. The HUD adds duration and walk time. */
  summary: string;
  /** Planner that produced this itinerary. (Addition) */
  planner: 'tmb-planner' | 'transitous';
}

// ─────────────────────────── Walking ───────────────────────────

export type ManeuverType =
  | 'depart' | 'turn' | 'continue' | 'arrive'
  | 'stairs' | 'elevator' | 'enter_station' | 'exit_station';

export type TurnDirection =
  | 'left' | 'right' | 'slight_left' | 'slight_right'
  | 'sharp_left' | 'sharp_right' | 'straight' | 'uturn';

export interface Maneuver {
  type: ManeuverType;
  /** Required for 'turn'; 'straight' allowed on 'continue'; absent otherwise. */
  direction?: TurnDirection;
  /** Length of the segment from this maneuver to the next one (0 for 'arrive'). */
  distanceM: number;
  /** Street followed after the maneuver, official form. */
  street?: string;
  /** Upstream text in the requested language. Phone UI / debugging only; never shown on the HUD. */
  instruction?: string;
  /** Where the maneuver happens. */
  location: LatLon;
  /** Index into the decoded points of the owning geometry. (Addition) */
  geometryIndex?: number;
}

export interface WalkRoute {
  /** Start and end as snapped by the router. */
  from: LatLon;
  to: LatLon;
  distanceM: number;
  durationS: number;
  geometry: Polyline6;
  /** Same name and type as Leg.steps, so a WalkRoute can be dropped into a WALK leg. */
  steps: Maneuver[];
}

// ─────────────────────────── Stations ───────────────────────────

export type ExitKind = 'stairs' | 'escalator' | 'elevator' | 'mixed';

export interface StationExit {
  /** 'TMB:<codi_grup_estacio>:<codi_acces>' | 'OSM:node/<id>' */
  id: string;
  /** Station this exit belongs to. (Addition) */
  stationId: StationId;
  /** Access name, usually a street, e.g. 'Provença'. OSM fallback: ref or compass point ('NE'). */
  name: string;
  location: LatLon;
  kind: ExitKind;
  /** True when step-free (lift). Informational only: v1 does not do step-free routing. */
  accessible?: boolean;
  source: 'TMB' | 'OSM';
}

export interface TransferInfo {
  /** Station where the change starts. */
  stationId: StationId;
  fromLine: string;
  toLine: string;
  /** Station of the new line: same as stationId, or another one for TMB ↔ FGC changes. */
  toStationId: StationId;
  /** Minimum change time used for "only just" checks. Default 180 s when no source gives one. */
  minTransferS: number;
  walkDistanceM?: number;
  /** Corridor guidance for S9, from the curated table. */
  hint?: LocalizedText;
  source: 'TMB' | 'curated' | 'default';
}

// ─────────────────────────── Real time and alerts ───────────────────────────

export interface Arrival {
  /** 'L5' */
  line: string;
  /** "Vall d'Hebron" */
  headsign: string;
  /** FGC platform stop_id, e.g. 'PR1'. */
  platform?: string;
  /** TMB track (iMetro codi_via '1' | '2'). */
  track?: string;
  /** Predicted (realtime) or scheduled arrival at the station. */
  at: EpochMs;
  realtime: boolean;
  source: DataSource;
}

export type AlertSeverity = 'info' | 'warning' | 'severe';

export interface ServiceAlert {
  /** '<source>:<GTFS-RT entity id>' */
  id: string;
  /** Normalized line names affected, e.g. ['L6']. */
  lines: string[];
  /** Plain text (HTML stripped), in the requested language if available. */
  header: string;
  /** Plain text; '' when the feed has none. */
  description: string;
  /** null = open-ended. */
  activeFrom: EpochMs | null;
  activeTo: EpochMs | null;
  severity: AlertSeverity;
  /** (Addition) */
  source: DataSource;
  /** GTFS-RT alert url, if any. (Addition) */
  url?: string;
}

// ─────────────────────────── Envelope and errors ───────────────────────────

export interface ApiEnvelope<T> {
  data: T;
  source: DataSource;
  /** When the Worker got the data from the upstream (cache hits keep it). */
  fetchedAt: EpochMs;
  /** Upstream's own last-update time, when known. (Addition) */
  sourceUpdatedAt?: EpochMs;
  /** Only present (true) when a last-good copy is served after an upstream failure. */
  stale?: true;
}

export type ApiErrorCode =
  | 'BAD_REQUEST' | 'OUT_OF_AREA' | 'NOT_FOUND' | 'RATE_LIMITED'
  | 'INTERNAL' | 'UPSTREAM_ERROR' | 'UPSTREAM_QUOTA' | 'UPSTREAM_TIMEOUT';

export interface ApiError {
  error: {
    code: ApiErrorCode;
    /** English, for logs; never shown on the HUD. */
    message: string;
    /** Offending parameter. (Addition) */
    param?: string;
    /** Mirrors Retry-After on 429/503. (Addition) */
    retryAfterS?: number;
  };
  /** Same as the HTTP status. */
  status: number;
}

export function isApiError(body: unknown): body is ApiError {
  return typeof body === 'object' && body !== null && 'error' in body && 'status' in body;
}

// Response aliases
export type PlanResponse = ApiEnvelope<Itinerary[]>;
export type WalkResponse = ApiEnvelope<WalkRoute>;
export type ArrivalsResponse = ApiEnvelope<Arrival[]>;
export type ExitsResponse = ApiEnvelope<StationExit[]>;
export type TransfersResponse = ApiEnvelope<TransferInfo[]>;
export type AlertsResponse = ApiEnvelope<ServiceAlert[]>;
export type PoiResponse = ApiEnvelope<Place[]>;
export type HealthResponse = ApiEnvelope<{ ok: true; api: typeof API_VERSION; build: string }>;
