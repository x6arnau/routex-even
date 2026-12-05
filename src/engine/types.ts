// Engine-internal types (navigation-engine §1.5). Not API: the Worker never sees these.
// JourneyState is plain JSON (epoch ms, no Date, no class instances) so it can be persisted,
// snapshotted and replayed byte for byte.
import type {
  Agency,
  Arrival,
  DataSource,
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
  /** Furthest snapped progress reached on this leg (good fixes): the peak a backward walk is measured from (§4.2). */
  maxM?: number;
  /** maxM − the last raw snapped progress (before the monotonic clamp). */
  dropM?: number;
  /** Consecutive good on-route fixes walking backwards ≥ TURN_AROUND_DROP_M below the peak. */
  backFixes?: number;
  /** Metres walked with a GPS course > WRONG_WAY_DEG off the route bearing (§6). */
  wrongWayM?: number;
  /** "Turn around / Da la vuelta" (P4, uturn arrow): backward walk (§4.2) or wrong way (§6). */
  turnAround?: boolean;
}

/** §3.2 Kalman-lite smoothed position (local metres around the previous estimate). Not persisted (§18.1). */
export interface SmoothedPosition {
  lat: number;
  lon: number;
  /** Variance P (m²), the same on both axes. */
  varM2: number;
  /** Time of the fix it includes. */
  at: number;
}

export type HeadingSource = 'gps' | 'compass' | 'none';

/** §6 heading: source selection with hysteresis, circular EMA per source. Not persisted (§18.1). */
export interface HeadingState {
  /** Active, labelled source (the HUD shows heading-up vs north-up from it). */
  source: HeadingSource;
  /** Smoothed heading of `source` (undefined for `none`). */
  deg?: number;
  /** GPS-course condition (v ≥ 1.0 m/s on, < 0.7 m/s off, accuracy ≤ 25 m). */
  gpsMoving: boolean;
  /** Smoothed GPS course. */
  gpsDeg?: number;
  /** Last raw GPS course while moving (wrong-way check, §6). */
  course?: { deg: number; at: number };
  /** Anchor of the derived course (bearing between smoothed positions ≥ 8 m apart). */
  ref?: { lat: number; lon: number };
  /** A GPS course jump > 90° waiting for a second agreeing fix. */
  jump?: { deg: number };
  /** Last phone-compass reading. */
  compass?: { deg: number; at: number; accuracyDeg?: number };
  compassDeg?: number;
  /** A different source whose condition must hold HEADING_SWITCH_S before it becomes active. */
  pending?: { source: HeadingSource; since: number };
}

/** §8.1 off-route detection with hysteresis (good fixes in WALK / REROUTING only). */
export interface OffRouteState {
  off: boolean;
  /** First good fix of the current away run (d > threshold, or walking back ≥ TURN_AROUND_REROUTE_M). */
  awaySince?: number;
  awayFixes: number;
  /** While off: since when the fixes are back within OFFROUTE_RETURN_FACTOR × threshold. */
  backSince?: number;
  /** Last good fix considered (a gap longer than OFFROUTE_HOLD_S restarts the away run). */
  lastAt?: number;
}

/** §8.2 walk reroutes: rate limit, back-off, timeout. Survives the reroute itself (persisted, §18.1). */
export interface RerouteState {
  /** Last /walk reroute request (automatic or menu). */
  lastAt?: number;
  /** Consecutive failures (back-off 15 → 30 → 60 s); reset by a new route. */
  failures: number;
  /** The pending request started (REROUTING). */
  pendingSince?: number;
  /** The pending request came from the menu (#8): not cancelled by a return on route. */
  manual?: boolean;
  /** The last reroute failed (P4 `Sin ruta nueva · sigue la flecha`) at this time. */
  failedAt?: number;
  /** Reroutes requested this journey. */
  count: number;
  /**
   * The walk leg's duration before its first reroute (§8.3 condition 2, #11): a reroute whose new
   * walk to the station is longer by more than REPLAN_WALK_GROWTH_S asks for a re-plan.
   */
  planned?: { legIndex: number; durationS: number };
}

/**
 * Walking pace (§3.3) from the good fixes of the walking states. Feeds `v_eta`, the speed of the
 * remaining-walk time (§4.3) and of the §14 only-just formula. Not persisted (§18.1).
 */
export interface PaceState {
  /** EMA (α = 0.3) of the speed samples: `fix.speed`, else derived over ≥ 5 s. */
  v?: number;
  /** `v_user`: EMA (α = 0.3) of the samples taken while moving. */
  user?: number;
  /** Seconds spent moving (w = min(1, movingS / 60)). */
  movingS: number;
  moving: boolean;
  /** Since when `v` < 0.3 m/s (stationary after 5 s). */
  slowSince?: number;
  /** Time of the last sample. */
  lastAt?: number;
  /** Reference fix for the derived speed (re-anchored every ≥ 5 s). */
  ref?: { lat: number; lon: number; at: number };
}

/** The departure the user is aiming for (§10.2). */
export interface TargetDeparture {
  legIndex: number;
  at: number;
  realtime: boolean;
  /** Locked in WAITING (§10.2): moves only if the train vanishes early or on menu Next train. */
  locked: boolean;
  /** Menu Next train before WAITING (#19b): only trains after this instant may be tracked. */
  floorAt?: number;
}

export type DepartureStatus = 'ok' | 'only_just' | 'run' | 'missed';

/** "Only just / run" status of the tracked departure with hysteresis (§14.2). */
export interface DepartureTracking {
  /** SUBWAY leg the status belongs to. */
  legIndex: number;
  /** Applied status (what the HUD shows). */
  status: DepartureStatus;
  /** A different instant status waiting out the hysteresis: worse after 2 evaluations, better after 5 s. */
  pending?: { status: DepartureStatus; since: number; count: number };
  /**
   * The departure was lost and the next known train delays the trip by more than REPLAN_DELAY_S
   * or is more than MAX_WAIT_S away (§14.3): "Other route available" (the re-plan is slice 10).
   */
  otherRoute?: boolean;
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
  /**
   * §18.3 cold restore / suspension gap while on board: the stop is an estimate from the elapsed
   * time (and the sparse real-time poll); S8 asks the user to confirm it. Until a click (or a stop
   * advance by GPS) confirms, the auto-alight waits RESUME_RIDE_OVER_S past the estimated arrival.
   */
  resumeCheck?: boolean;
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

/** §18 PAUSED: what is being resumed (navigation-engine #28–#31). */
export interface PausedInfo {
  /** The state to reconcile into (an active state). */
  from: JourneyStateName;
  /** When PAUSED was entered (RESTORE_WAIT_S counts from here). */
  since: number;
  /** Cold start (restore from storage, #29) vs a suspension gap without a kill (#28). */
  cold: boolean;
}

/** A mid-journey /plan (#8b menu item 2, #11 automatic). Guidance on the current itinerary continues meanwhile. */
export interface ReplanState {
  status: 'pending' | 'ready' | 'failed';
  /** Pending /plan request id (answers to any other id are dropped). */
  req?: number;
  /** Why it was asked: the user (menu item 2), a lost departure, or a severe alert ahead. */
  reason: 'menu' | 'departure' | 'alert';
  /** The user asked (or reopened it): the HUD shows S3 in its re-plan variant (loading, then the list). */
  show: boolean;
  /** When the /plan was asked. */
  at: number;
  /** Answer time and options (≤ MAX_OPTIONS), once ready. */
  fetchedAt?: number;
  itineraries?: Itinerary[];
  source?: Itinerary['planner'] | 'merged';
}

/** User preferences the engine reads (settings `routex.settings`; slice 8 adds the phone UI). */
export interface JourneyPrefs {
  /** Prefer an entrance / exit with a lift (navigation-engine §9.2, §13). Default off. Information only, not step-free routing. */
  preferLift?: boolean;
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
  /** Who produced the READY options (S3 credit): `merged` = TMB + Transitous. */
  planSource?: Itinerary['planner'] | 'merged';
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
  /** Walking pace of this journey (§3.3). */
  pace?: PaceState;
  /** §3.2 smoothed position (drives snapping, off-route, reroute origin). */
  smooth?: SmoothedPosition;
  /** §6 heading source and value. */
  heading?: HeadingState;
  /** §8.1 off-route state of the current walk leg. */
  offRoute?: OffRouteState;
  /** §8.2 reroute rate limit and back-off (per journey). */
  reroute?: RerouteState;
  /** Walk legs whose maneuvers were derived from the leg shape (§5.5; the HUD marks distances `~`). */
  derivedLegs?: Record<string, true>;
  target?: TargetDeparture;
  /** §14 status of `target` in WALK (to a station), AT_STATION and TRANSFER. */
  departure?: DepartureTracking;
  ride?: RideState;
  /** TRANSFER started. */
  transferStartedAt?: number;
  /** EXITING started. */
  exitingStartedAt?: number;
  entrance?: StationExit | null;
  exit?: StationExit | null;
  /** §9.2 step 3: the entrance a `fetchWalk(user → access)` was requested for (once per entrance) and its request id. */
  entranceWalk?: { id: string; req: number };
  /**
   * §11.4 / §13 step 5: the egress `fetchWalk(exit → walk target)` of walk leg `legIndex`, the exit
   * it starts from (null = the station point) and its request id; `applied` once its route replaced
   * the leg. A request that failed (no longer pending, not applied) does not count: it is asked again.
   */
  egressWalk?: { legIndex: number; exitId: string | null; req: number; applied?: true };
  /** §10.1 time heuristic: first good fix of the current run within UNDERGROUND_RADIUS_M of the entrance (AT_STATION). */
  nearEntranceSince?: number;
  /**
   * §10.1 underground rule: first sign of going underground after the last good fix in AT_STATION
   * (a degraded fix, or one rejected for accuracy). Cleared by a good fix.
   */
  undergroundSignAt?: number;
  /** WAITING reached by the #16 heuristic (no click): a good fix back on the street undoes it (#16b). */
  waitingBy?: 'gps' | 'time';
  /**
   * TRANSFER / EXITING reached without the get-off alert ever showing (the app was paused across
   * it, testing A7): the HUD asks `¿Ya bajaste? Clic: sí`; the first click confirms.
   */
  alightAssumed?: boolean;
  /** Preferences given with routeChosen. */
  prefs?: JourneyPrefs;
  /** PAUSED only (§18.3): the state being resumed. */
  paused?: PausedInfo;
  stations: Record<string, StationData>;
  /** Realtime arrivals by realtime key (`realtimeKey`). */
  arrivals: Record<string, ArrivalsEntry>;
  /** Key of the menu-3 one-shot fetch (S4 / S10) still to answer: its answer repeats the banner. */
  nextTrainReq?: string;
  /** Alert dedupe: alert id → stage/marker (§5.3, §16; service alerts: `svc:<alert id>` → severity announced). */
  announced: Record<string, string>;
  serviceAlerts?: ServiceAlert[];
  /** When the Worker fetched `serviceAlerts` (the HUD credit `act. hh:mm`). */
  serviceAlertsAt?: number;
  /** Mid-journey re-plan sub-state (#8b, #11; navigation-engine §8.3). Not persisted. */
  replan?: ReplanState;
  /** Automatic re-plans requested this journey (REPLAN_MAX_PER_JOURNEY). */
  replanCount?: number;
  /**
   * An automatic re-plan is wanted (#11: the departure is lost with no train within MAX_WAIT_S /
   * REPLAN_DELAY_S, or a severe service alert on a line still ahead) and fires as soon as
   * REPLAN_MIN_INTERVAL_S since the last /plan allows. Not persisted.
   */
  replanWanted?: 'departure' | 'alert';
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

/**
 * `high` WALK / EXITING (1 s, 5 m filter); `station` AT_STATION (1 s, no distance filter: a phone
 * standing still above ground keeps reporting, so silence near the door means underground, §10.1);
 * `medium` WAITING / ON_BOARD / TRANSFER.
 */
export type LocationMode = 'off' | 'oneShot' | 'high' | 'station' | 'medium';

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
  | { type: 'planResult'; now: number; requestId: number; itineraries: Itinerary[]; source?: Itinerary['planner'] | 'merged' }
  | { type: 'planError'; now: number; requestId: number; code: string }
  | { type: 'routeChosen'; now: number; itineraryId: string; prefs?: JourneyPrefs }
  /** `source`: the envelope's (`derived` = the client-side third tier; the HUD marks it `~`). */
  | { type: 'walkResult'; now: number; requestId: number; legIndex: number; route: WalkRoute; source?: DataSource }
  | { type: 'walkError'; now: number; requestId: number; code: string }
  | { type: 'stationData'; now: number; stationId: string; exits?: StationExit[]; transfers?: TransferInfo[] }
  | { type: 'arrivals'; now: number; key: string; arrivals: Arrival[]; stale?: boolean }
  | { type: 'arrivalsError'; now: number; key: string }
  /** `fetchedAt`: the envelope's (HUD credit). */
  | { type: 'alerts'; now: number; alerts: ServiceAlert[]; fetchedAt?: number }
  | { type: 'confirm'; now: number }
  | { type: 'back'; now: number }
  /**
   * `replan`: menu item 2 in WALK / REROUTING while a P2 `Menú: Recalcular` banner is up or
   * re-plan results are pending / ready: the S3 re-plan list instead of a walk reroute (hud-design §10).
   */
  | { type: 'menu'; now: number; itemID: 1 | 2 | 3 | 4 | 5; replan?: true }
  | { type: 'repeat'; now: number }
  | { type: 'restore'; now: number; saved: unknown }
  | { type: 'resumeGap'; now: number; gapMs: number };

export type EngineEventType = EngineEvent['type'];

// ─────────────────────────── Effects (§1.3) ───────────────────────────

export type Effect =
  /** `requestId` is echoed in `planResult` / `planError`. */
  | { type: 'fetchPlan'; requestId: number; from: LatLon; to: LatLon; time: number }
  /** `requestId` is echoed in `walkResult` / `walkError`. */
  | { type: 'fetchWalk'; requestId: number; legIndex: number; from: LatLon; to: LatLon; reroute?: boolean }
  | { type: 'fetchStationData'; stationId: StationId }
  | { type: 'startRealtime'; key: string; station: RealtimeStation; line: string; legIndex: number; everyS: number }
  /** Poll `key` now (menu Next train, #19b); the poll set itself follows the state (runtime/pollers.ts). */
  | { type: 'refreshRealtime'; key: string }
  /**
   * One user-initiated fetch outside the poll set (menu Next train on S4 / S10, hud-design §10):
   * the answer comes back as an `arrivals` (or `arrivalsError`) event for `key`.
   */
  | { type: 'fetchRealtimeOnce'; key: string; station: RealtimeStation; legIndex: number }
  /** `key` omitted = stop every realtime poll. */
  | { type: 'stopRealtime'; key?: string }
  /** `lines` empty = stop polling alerts. */
  | { type: 'pollAlerts'; lines: string[] }
  | { type: 'setLocationMode'; mode: LocationMode }
  /** Restart the location stream in the current mode (#28 suspension gap: updates stop while suspended). */
  | { type: 'rearmLocation' }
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
  /** #18 boarding assumed (target train left, no click): data.undoS = seconds menu item 3 can undo it. */
  | 'boarded_assumed'
  /** #16 AT_STATION → WAITING without a click: data.by = gps (fixes lost / degraded near the entrance) | time. */
  | 'underground'
  | 'transfer'
  | 'plan_failed'
  | 'arrived'
  /** §14.3: the tracked train can no longer be caught; data.nextAt = the train retargeted to. */
  | 'departure_missed'
  /** §14.3: re-plan advisable (delay > REPLAN_DELAY_S or nothing within MAX_WAIT_S). */
  | 'other_route'
  /** Menu item 3 answer: data.outcome = retarget | none | missed | info | onTrain | noMetro. */
  | 'next_train'
  /** §8.2 automatic reroute requested (WALK → REROUTING, #7); data.n = reroutes this journey. */
  | 'off_route'
  /** #8 menu Reroute inside REROUTE_MANUAL_MIN_S: data.n = seconds left (`Recalculando en {n}s`). */
  | 'reroute_wait'
  /** #10 the reroute failed or timed out; the old leg is kept. data.code. */
  | 'reroute_failed'
  /** §4.2 / §6: the user started walking the wrong way. */
  | 'turn_around'
  /** §5.3 long press: re-show the current instruction (maneuverIndex = leg.steps index, absent = arrival). */
  | 'repeat'
  /**
   * #30 PAUSED reconciled: data.from = the saved state, data.cold = 1 (restore) | 0 (gap),
   * data.fix = 1 if a fresh fix decided it, data.check = 1 if the user must confirm (S8 stop, S9/S10 got off).
   */
  | 'resumed'
  /**
   * #33 (§16): a service alert matches a line still ahead, announced once per alert (again only if
   * it becomes more severe). data.alertId, data.severity, data.lines (comma list of the matching
   * lines), data.major = 1 for `severe` (P2 `… · Menú: Recalcular`; an automatic re-plan is
   * proposed), else 0 (P6).
   */
  | 'service_alert'
  /** #8b / #11 re-plan answered: data.n options, data.show = 1 when S3 is up (the user asked), data.auto. */
  | 'replan_ready'
  /** #8b / #11 re-plan failed or found nothing: data.code, data.show. */
  | 'replan_failed'
  /** #31 a saved journey was too old or already over: discarded (S1 `Ruta terminada`). data.reason = age | ended. */
  | 'route_ended';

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
