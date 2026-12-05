// Provider interfaces (architecture §4). They import only shared/types.ts so the Worker adapters
// can `import type` them. Client implementations:
//   - dev:   src/dev/fixture-client.ts (fixtures=client / scenario=…; no network)
//   - Worker: src/data/worker-client.ts (production, and dev without fixtures; '/v1' via the Vite proxy)
//   - createUnavailableProviders() when no Worker URL is configured
import type {
  ApiEnvelope,
  ApiErrorCode,
  Arrival,
  Itinerary,
  LatLon,
  Place,
  ServiceAlert,
  StationExit,
  TransferInfo,
  WalkRoute,
} from '../../shared/types';

export interface RequestOptions {
  /** Superseded requests are aborted (e.g. a newer reroute). */
  signal?: AbortSignal;
  timeoutMs?: number;
}

// ---------- Routing: transit itineraries (walk + metro in v1) ----------
export interface PlanRequest {
  from: LatLon;
  to: LatLon;
  /** Epoch ms from the injected clock; sent as ISO 8601, the Worker converts to Europe/Madrid. */
  time: number;
  arriveBy: boolean;
}

export interface RoutingProvider {
  /** Up to 3 itineraries, best first. Empty array = no route (not an error). */
  plan(req: PlanRequest, opts?: RequestOptions): Promise<ApiEnvelope<Itinerary[]>>;
}

// ---------- Walking: geometry + turn-by-turn maneuvers ----------
export interface WalkProvider {
  walk(from: LatLon, to: LatLon, opts?: RequestOptions): Promise<ApiEnvelope<WalkRoute>>;
}

// ---------- Real-time departures ----------
/** Which real-time source a station uses. */
export type StationRef =
  | { agency: 'TMB'; stationCode: string } // → GET /realtime/metro/:stationCode (iMetro)
  | { agency: 'FGC'; stopId: string }; // → GET /realtime/fgc/:stopId (GTFS-RT)

export interface RealtimeProvider {
  /** Next departures at a station. `Arrival.realtime === false` means scheduled only. */
  arrivals(station: StationRef, opts?: RequestOptions): Promise<ApiEnvelope<Arrival[]>>;
}

// ---------- Static station data ----------
export interface StationProvider {
  exits(stationId: string, opts?: RequestOptions): Promise<ApiEnvelope<StationExit[]>>;
  transfers(stationId: string, opts?: RequestOptions): Promise<ApiEnvelope<TransferInfo[]>>;
}

// ---------- Geocoding ----------
export interface GeocodeQuery {
  text: string;
  /** The user's position; rounded before it leaves the device (ICGC 3 decimals, Photon 0.01°, privacy.md). */
  focus?: LatLon;
  /** ICGC `size` ≤ 40; UI uses 5. */
  limit?: number;
}

export interface GeocodeProvider {
  /** Merged ICGC (addresses, toponyms, stations) + Worker POIs (Photon), deduplicated within ~50 m. */
  search(q: GeocodeQuery, opts?: RequestOptions): Promise<Place[]>;
  /** ICGC `invers`; null if nothing nearby. */
  reverse(at: LatLon, opts?: RequestOptions): Promise<Place | null>;
}

/** Worker `GET /geocode/poi` (Photon POIs, api-contract §8.2). `near` is sent rounded to 0.01°. */
export interface PoiProvider {
  search(text: string, near?: LatLon, opts?: RequestOptions): Promise<ApiEnvelope<Place[]>>;
}

// ---------- Service alerts ----------
export interface AlertsProvider {
  /** Active or upcoming disruptions for the given line names (e.g. ['L1', 'L6']). */
  alerts(lines: string[], opts?: RequestOptions): Promise<ApiEnvelope<ServiceAlert[]>>;
}

/** Everything the runtime needs, in one bag (the effect runner's dependency). */
export interface Providers {
  routing: RoutingProvider;
  walk: WalkProvider;
  realtime: RealtimeProvider;
  stations: StationProvider;
  alerts: AlertsProvider;
  geocode?: GeocodeProvider;
  /** Worker POI search (the phone search merges it with ICGC; src/data/geocode.ts). */
  poi?: PoiProvider;
  /** Short name for logs, e.g. `fixtures`, `worker`, `unavailable`. */
  name: string;
}

/** Client-side failure codes: the API's, plus transport failures. */
export type ProviderErrorCode = ApiErrorCode | 'OFFLINE' | 'TIMEOUT' | 'ABORTED' | 'NOT_CONFIGURED';

export class ProviderError extends Error {
  constructor(
    readonly code: ProviderErrorCode,
    message: string = code,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

export function errorCode(error: unknown): ProviderErrorCode {
  return error instanceof ProviderError ? error.code : 'INTERNAL';
}

/**
 * Used when no Worker URL is configured (a non-prod build without VITE_WORKER_URL): every call
 * fails with NOT_CONFIGURED, so planning shows the S12 error card instead of hanging.
 */
export function createUnavailableProviders(): Providers {
  const fail = <T>(): Promise<T> => Promise.reject(new ProviderError('NOT_CONFIGURED', 'no data provider configured'));
  return {
    name: 'unavailable',
    routing: { plan: () => fail() },
    walk: { walk: () => fail() },
    realtime: { arrivals: () => fail() },
    stations: { exits: () => fail(), transfers: () => fail() },
    alerts: { alerts: () => fail() },
  };
}
