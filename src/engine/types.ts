// Engine-internal types (navigation-engine §1.5). Not API: the Worker never sees these.
// JourneyState is plain JSON (epoch ms, no Date, no class instances) so it can be persisted,
// snapshotted and replayed byte for byte.
import type {
  Agency,
  Arrival,
  Itinerary,
  LatLon,
  Place,
  ServiceAlert,
  StationExit,
  StationId,
  TransferInfo,
  WalkRoute,
} from '../../shared/types';

export type JourneyStateName =
  | 'IDLE' | 'PLANNING' | 'READY' | 'WALK' | 'REROUTING' | 'AT_STATION'
  | 'WAITING' | 'ON_BOARD' | 'TRANSFER' | 'EXITING' | 'ARRIVED' | 'PAUSED';

/** "Active" states of §2.3 (a journey is running). */
export const ACTIVE_STATES: readonly JourneyStateName[] = [
  'WALK', 'REROUTING', 'AT_STATION', 'WAITING', 'ON_BOARD', 'TRANSFER', 'EXITING',
];

/** A location fix, structurally identical to the SDK's `AppLocation` (the engine never imports the SDK). */
export interface Fix {
  latitude: number;
  longitude: number;
  accuracy?: number;
  altitude?: number;
  speed?: number;
  heading?: number;
  timestamp?: number;
}

export type GpsQuality = 'good' | 'degraded';

/** The last accepted fix, as the engine keeps it. */
export interface AcceptedFix {
  lat: number;
  lon: number;
  accuracyM: number;
  at: number;
  quality: GpsQuality;
  speed?: number;
  heading?: number;
}

export interface GpsStatus {
  state: 'ok' | 'weak' | 'lost' | 'none';
  /** Last good fix (drives snapping, arrival, planning origin). */
  lastGood?: AcceptedFix;
  /** Last accepted fix of any quality (display, approach distance). */
  last?: AcceptedFix;
  /** Consecutive fixes rejected as jumps that agree with each other (§3.1). */
  jumpRun?: { lat: number; lon: number; count: number };
}

/** Walking progress on the current WALK leg (§4). */
export interface WalkProgress {
  legIndex: number;
  /** Along-track progress `s` in metres. */
  progressM: number;
  /** Last snapped segment (search window anchor). */
  segIndex: number;
  crossTrackM: number;
  /** Snapped position (or the raw fix before the first snap). */
  position?: LatLon;
  /** Consecutive good fixes satisfying the arrival condition (§15). */
  arrivalHits: number;
  /** Full-search jump candidate waiting for a second fix (§4.2). */
  jump?: { segIndex: number; progressM: number; count: number };
}

/** The departure the user is aiming for (§10.2). */
export interface TargetDeparture {
  legIndex: number;
  at: number;
  realtime: boolean;
  locked: boolean;
}

/** On-board timeline (§11). Offsets are recomputed from the leg (pure), so only anchors live here. */
export interface RideState {
  legIndex: number;
  /** Timeline anchor: click time (confirmed) or target departure (assumed). */
  t0: number;
  /** Running correction δ in ms. */
  deltaMs: number;
  boarded: 'assumed' | 'confirmed';
  boardedAt: number;
  getOffFired: boolean;
  getReadyFired: boolean;
}

export interface ArrivalsEntry {
  arrivals: Arrival[];
  fetchedAt: number;
  stale?: boolean;
  error?: boolean;
}

export interface StationData {
  exits?: StationExit[];
  transfers?: TransferInfo[];
}

export interface JourneyState {
  v: 1;
  name: JourneyStateName;
  /** Time of the last processed event. */
  now: number;
  gps: GpsStatus;
  destination?: Place;
  /** Origin used for the last /plan. */
  planFrom?: LatLon;
  planRequestedAt?: number;
  planFetchedAt?: number;
  planSource?: Itinerary['planner'];
  /** READY options (≤ MAX_OPTIONS). */
  options?: Itinerary[];
  /** The chosen itinerary (walk legs may be replaced by /walk results). */
  itinerary?: Itinerary;
  legIndex: number;
  /** When the current leg (or phase) started, e.g. the walk on the final leg after exiting. */
  legStartedAt?: number;
  startedAt?: number;
  arrivedAt?: number;
  walk?: WalkProgress;
  target?: TargetDeparture;
  ride?: RideState;
  /** TRANSFER started. */
  transferStartedAt?: number;
  /** EXITING started. */
  exitingStartedAt?: number;
  entrance?: StationExit | null;
  exit?: StationExit | null;
  stations: Record<string, StationData>;
  /** Realtime arrivals by realtime key (`realtimeKey`). */
  arrivals: Record<string, ArrivalsEntry>;
  /** Alert dedupe: alert id → stage/marker (§5.3, §16). */
  announced: Record<string, string>;
  serviceAlerts?: ServiceAlert[];
  /** Location mode last requested from the shell. */
  locationMode: LocationMode;
  lastError?: string;
  /**
   * Request counter for /plan and /walk (kept across journeys). Answers carry the id of the
   * request they answer; the engine drops any whose id is not the pending one (late answers of a
   * cancelled plan or of an earlier itinerary).
   */
  reqSeq: number;
  /** Pending /plan request id (PLANNING). */
  planReq?: number;
  /** Pending /walk request id per walk leg index. */
  walkReq?: Record<string, number>;
}

export type LocationMode = 'off' | 'oneShot' | 'high' | 'medium';

/** Where a realtime poll goes. The runner turns it into the provider's StationRef. */
export interface RealtimeStation {
  agency: Agency;
  /** TMB iMetro station code or FGC stop id (`StopRef.realtimeId`). */
  code: string;
  stationId?: StationId;
}

// ─────────────────────────── Events (§1.5) ───────────────────────────

export type EngineEvent =
  | { type: 'tick'; now: number }
  | { type: 'fix'; now: number; fix: Fix }
  | { type: 'compass'; now: number; headingDeg: number; accuracyDeg?: number }
  /** `useCached`: the user accepted a cached fix on gpsWait (≤ PLAN_FIX_CACHED_MAX_S old). */
  | { type: 'destinationSelected'; now: number; place: Place; useCached?: boolean }
  | { type: 'planResult'; now: number; requestId: number; itineraries: Itinerary[]; source?: Itinerary['planner'] }
  | { type: 'planError'; now: number; requestId: number; code: string }
  | { type: 'routeChosen'; now: number; itineraryId: string }
  | { type: 'walkResult'; now: number; requestId: number; legIndex: number; route: WalkRoute }
  | { type: 'walkError'; now: number; requestId: number; code: string }
  | { type: 'stationData'; now: number; stationId: string; exits?: StationExit[]; transfers?: TransferInfo[] }
  | { type: 'arrivals'; now: number; key: string; arrivals: Arrival[]; stale?: boolean }
  | { type: 'arrivalsError'; now: number; key: string }
  | { type: 'alerts'; now: number; alerts: ServiceAlert[] }
  | { type: 'confirm'; now: number }
  | { type: 'back'; now: number }
  | { type: 'menu'; now: number; itemID: 1 | 2 | 3 | 4 | 5 }
  | { type: 'repeat'; now: number }
  | { type: 'restore'; now: number; saved: unknown }
  | { type: 'resumeGap'; now: number; gapMs: number };

export type EngineEventType = EngineEvent['type'];

// ─────────────────────────── Effects (§1.3) ───────────────────────────

export type Effect =
  /** `requestId` is echoed in `planResult` / `planError`. */
  | { type: 'fetchPlan'; requestId: number; from: LatLon; to: LatLon; time: number }
  /** `requestId` is echoed in `walkResult` / `walkError`. */
  | { type: 'fetchWalk'; requestId: number; legIndex: number; from: LatLon; to: LatLon }
  | { type: 'fetchStationData'; stationId: StationId }
  | { type: 'startRealtime'; key: string; station: RealtimeStation; line: string; legIndex: number; everyS: number }
  /** `key` omitted = stop every realtime poll. */
  | { type: 'stopRealtime'; key?: string }
  /** `lines` empty = stop polling alerts. */
  | { type: 'pollAlerts'; lines: string[] }
  | { type: 'setLocationMode'; mode: LocationMode }
  | { type: 'persist'; cleared?: boolean }
  | { type: 'redrawMinimap' };

export type EffectType = Effect['type'];

// ─────────────────────────── Alerts (§5.3, §11.4, §16) ───────────────────────────

export type EngineAlertKind =
  | 'maneuver_200'
  | 'maneuver_50'
  | 'maneuver_now'
  | 'approach'
  | 'get_ready'
  | 'get_off_next'
  | 'transfer'
  | 'plan_failed'
  | 'arrived';

export interface EngineAlert {
  /** Dedupe id, e.g. `m:0:2:near`, `getoff:1`. */
  id: string;
  kind: EngineAlertKind;
  at: number;
  legIndex?: number;
  maneuverIndex?: number;
  /** Small, language-neutral payload (e.g. `{ code: 'UPSTREAM_ERROR' }`, `{ stops: 2 }`). */
  data?: Record<string, string | number>;
}

export interface StepResult {
  state: JourneyState;
  effects: Effect[];
  alerts: EngineAlert[];
  /** Set when the event is not valid in this state (transition table): state is unchanged. */
  ignored?: string;
}
