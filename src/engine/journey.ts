// Journey state machine (navigation-engine §2): step(state, event) → { state, effects, alerts }.
// Pure: no SDK, DOM, network, storage or wall clock; every event carries `now`.
//
// Implemented transitions (§2.3): #1–7, 8 (menu Reroute), 9, 10, 12–19, 19b, 20, 21 (get-off
// alert + egress prefetch), 22–25, 27, 32, plus the §14 departure status (only just / run /
// missed, hysteresis, silent retarget) in WALK / REROUTING (to a station), AT_STATION and
// TRANSFER, the §3.2 smoothing, §4.2 turn-around, §5.5 derived maneuvers, §6 heading, the §8
// off-route / reroute rules (offroute.ts), and slice 6: §9.2 entrance and §13 exit selection
// (approach side, lift preference, the extra /walk to a distant entrance), the §10.1 underground
// heuristic (#16), §10.3 boarding by train-speed fixes, §11.2 GPS stop snapping, the A7 passed
// stop (`alightAssumed`) and the §12 TransferInfo of the next station; slice 7: persistence and
// resume through PAUSED (#28 suspension gap, #29 cold restore, #30 reconciliation per §18.3, #31
// stale journey; the saved format and its validation live in resume.ts). Everything else is
// reported as `ignored` with the state unchanged (testing J3). Slice 10: service alerts (#33,
// §16: matched against the SUBWAY legs still ahead, announced once per alert, severe ones propose
// a re-plan) and the mid-journey re-plan sub-state (#8b menu item 2, #11 automatic): a /plan from
// the current position (the station in WAITING / TRANSFER, the next stop on board) whose options
// the HUD shows as the S3 re-plan list; choosing one replaces the itinerary (old polls, walk
// requests and the saved journey go with it) and re-enters the matching state.
//
// Leg index convention: WALK / AT_STATION / EXITING point at the walk leg being walked (or about
// to be walked, in EXITING); WAITING / ON_BOARD / TRANSFER point at the SUBWAY leg being waited
// for or ridden (in TRANSFER: the next SUBWAY leg; the in-station walk leg, if any, is the one
// before it).
import { pickEntrance, pickExit, pointAlong, preferLiftAccess } from '../../shared/exits';
import { deriveManeuvers, normalizeManeuvers, straightLineManeuvers, type DerivedEnd } from '../../shared/maneuvers';
import { decodePolyline } from '../../shared/polyline';
import type { Agency, Arrival, DataSource, Itinerary, LatLon, Leg, Maneuver, StationExit, StopRef, TransferInfo, WalkRoute } from '../../shared/types';
import type { ScreenId } from '../glasses/types';
import { advanceStage, makeAlert, matchAlerts, needsAnnouncement, raiseOnce, serviceAlertKey } from './alerts';
import { DEFAULT_CONFIG, type EngineConfig } from './config';
import { bearingAt, decodeGeom, haversineM, nearestOnLine } from './geo';
import { headingAfterTick, headingFromCompass, headingFromFix } from './heading';
import { manualRerouteWaitS, nextRerouteAt, offRouteSuppressed, offRouteThreshold, updateOffRoute } from './offroute';
import { parseSavedJourney, staleReason } from './resume';
import {
  acceptFix,
  gpsAfterTick,
  etaSpeedMps,
  initialProgress,
  legModel,
  nextManeuverIndex,
  remainingOnLeg,
  smoothFix,
  snapProgress,
  snapWindowed,
  stageFor,
  updatePace,
  updateTurnAround,
} from './progress';
import {
  departureStatus,
  findTrain,
  legCandidates,
  matchingArrivals,
  nextTrainAfter,
  planSpeedMps,
  reanchorNextStop,
  rideEstimate,
  rideOffsets,
  rideStops,
  stepDepartureStatus,
  targetDeparted,
  targetFor,
  type Candidates,
} from './timing';
import {
  ACTIVE_STATES,
  type Effect,
  type EngineAlert,
  type EngineEvent,
  type JourneyState,
  type AcceptedFix,
  type JourneyStateName,
  type LocationMode,
  type RealtimeStation,
  type StepResult,
  type TargetDeparture,
} from './types';

export function initialState(now = 0): JourneyState {
  return {
    v: 1,
    name: 'IDLE',
    now,
    gps: { state: 'none' },
    legIndex: 0,
    stations: {},
    arrivals: {},
    announced: {},
    locationMode: 'oneShot',
    reqSeq: 0,
  };
}

/**
 * Origin for a /plan (#1): the last good (else last) fix if it is at most PLAN_FIX_MAX_AGE_S old;
 * with `useCached` (the user accepted it on gpsWait) up to PLAN_FIX_CACHED_MAX_S. Undefined = no
 * usable fix: the shell asks for a one-shot fix first.
 */
export function planOrigin(state: JourneyState, now: number, cfg: EngineConfig = DEFAULT_CONFIG, useCached = false): LatLon | undefined {
  const maxAgeMs = (useCached ? cfg.PLAN_FIX_CACHED_MAX_S : cfg.PLAN_FIX_MAX_AGE_S) * 1000;
  for (const f of [state.gps.lastGood, state.gps.last]) {
    if (f && now - f.at <= maxAgeMs) return { lat: f.lat, lon: f.lon };
  }
  return undefined;
}

export function isActive(name: JourneyStateName): boolean {
  return ACTIVE_STATES.includes(name);
}

/** A journey exists: an active state, or PAUSED while it is being resumed (S1 offers Resume / End). */
export function hasJourney(name: JourneyStateName): boolean {
  return isActive(name) || name === 'PAUSED';
}

/** The location mode an active state runs (§2.1); `off` elsewhere. */
export function locationModeFor(name: JourneyStateName): LocationMode {
  switch (name) {
    case 'WALK':
    case 'REROUTING':
    case 'EXITING':
      return 'high';
    case 'AT_STATION':
      return 'station';
    case 'WAITING':
    case 'ON_BOARD':
    case 'TRANSFER':
      return 'medium';
    default:
      return 'off';
  }
}

// ─────────────────────────── State → screen (§2.1, hud-design §8) ───────────────────────────

const SCREEN_BY_STATE: Record<JourneyStateName, ScreenId> = {
  IDLE: 'home',
  PLANNING: 'routeOptions',
  READY: 'routeOptions',
  WALK: 'walk',
  REROUTING: 'walk',
  AT_STATION: 'approach',
  WAITING: 'platform',
  ON_BOARD: 'onBoard',
  TRANSFER: 'transfer',
  EXITING: 'exit',
  ARRIVED: 'arrived',
  PAUSED: 'system',
};

/** The HUD screen for an engine state (S5 overview is a HUD toggle on top of WALK / AT_STATION). */
export function screenForState(name: JourneyStateName): ScreenId {
  return SCREEN_BY_STATE[name];
}

// ─────────────────────────── Itinerary helpers ───────────────────────────

export function legAt(state: JourneyState, index = state.legIndex): Leg | undefined {
  return state.itinerary?.legs[index];
}

/** Realtime poll key for a SUBWAY leg's boarding stop. */
export function realtimeKey(legIndex: number, leg: Leg): string {
  return `${legIndex}:${leg.from.realtimeId ?? leg.from.stationId ?? leg.from.name}:${leg.line ?? ''}`;
}

/**
 * Real-time code of a stop: the TMB iMetro code, or for FGC the 2-letter station (every platform,
 * api-contract §6.2): the planner's platform (`GR1`) is not always the one GTFS-RT reports, and
 * the line + headsign filter picks the direction anyway.
 */
export function realtimeCode(stop: StopRef, agency: Agency): string {
  const raw = stop.realtimeId ?? stop.stationId?.split(':')[1] ?? stop.name;
  return agency === 'FGC' ? raw.replace(/\d+$/, '') : raw;
}

export function legAgency(leg: Leg): Agency {
  return leg.agency ?? (leg.from.stationId?.startsWith('FGC:') ? 'FGC' : 'TMB');
}

export function realtimeStation(leg: Leg): RealtimeStation {
  const agency = legAgency(leg);
  return {
    agency,
    code: realtimeCode(leg.from, agency),
    ...(leg.from.stationId ? { stationId: leg.from.stationId } : {}),
  };
}

/** A WALK leg between two SUBWAY legs that stays inside a station (§12.1). */
export function isInStationTransfer(itinerary: Itinerary, walkIndex: number, cfg: EngineConfig = DEFAULT_CONFIG): boolean {
  const prev = itinerary.legs[walkIndex - 1];
  const walk = itinerary.legs[walkIndex];
  const next = itinerary.legs[walkIndex + 1];
  if (!prev || !walk || !next || walk.mode !== 'WALK' || prev.mode !== 'SUBWAY' || next.mode !== 'SUBWAY') return false;
  if (prev.to.stationId && prev.to.stationId === next.from.stationId) return true;
  const namedStreet = (walk.steps ?? []).some((s) => (s.type === 'turn' || s.type === 'continue' || s.type === 'depart') && !!s.street);
  return walk.distanceM <= cfg.TRANSFER_INDOOR_MAX_M && !namedStreet;
}

/** Index of the SUBWAY leg boarded from the current state. */
export function boardLegIndex(state: JourneyState): number {
  return state.name === 'AT_STATION' || state.name === 'WALK' || state.name === 'REROUTING' ? state.legIndex + 1 : state.legIndex;
}

/**
 * Where a walk leg leads (§8.2 `leg.to`, api-contract §5.1): the chosen entrance on S6, else the
 * planner's entrance of the next SUBWAY leg, else the leg end (next station or destination).
 */
export function walkTarget(state: JourneyState, walkIndex = state.legIndex): LatLon {
  const leg = legAt(state, walkIndex);
  const next = legAt(state, walkIndex + 1);
  if (next?.mode === 'SUBWAY') {
    if (state.name === 'AT_STATION' && state.legIndex === walkIndex && state.entrance) return state.entrance.location;
    if (next.entrance) return next.entrance.location;
  }
  return leg ? leg.to.location : { lat: 0, lon: 0 };
}

/** The smoothed position (§3.2), else the last accepted fix. */
export function currentPosition(state: JourneyState): LatLon | undefined {
  if (state.smooth) return { lat: state.smooth.lat, lon: state.smooth.lon };
  const f = state.gps.last;
  return f ? { lat: f.lat, lon: f.lon } : undefined;
}

/** How a walk leg ends for derived / adapted maneuvers: a station entrance or the destination. */
function legEnd(state: JourneyState, walkIndex: number): DerivedEnd {
  const next = legAt(state, walkIndex + 1);
  if (next?.mode !== 'SUBWAY') return { type: 'arrive' };
  const name = next.entrance?.name ?? (state.legIndex === walkIndex ? state.entrance?.name : undefined);
  return { type: 'enter_station', ...(name ? { street: name } : {}) };
}

/**
 * A router's steps for walk leg `walkIndex` (api-contract §5.1): §5.2 normalization (idempotent),
 * the final `arrive` becomes `enter_station` when the leg ends at a station entrance, and on an
 * egress leg (not a reroute) the first `depart` becomes `exit_station`.
 */
export function adaptWalkSteps(state: JourneyState, walkIndex: number, steps: readonly Maneuver[], points: readonly LatLon[], reroute: boolean): Maneuver[] {
  const out = normalizeManeuvers(steps, points);
  const end = legEnd(state, walkIndex);
  const last = out[out.length - 1];
  if (end.type === 'enter_station' && last?.type === 'arrive') {
    out[out.length - 1] = { ...last, type: 'enter_station', ...(end.street ? { street: end.street } : {}) };
  }
  const prev = legAt(state, walkIndex - 1);
  const first = out[0];
  if (!reroute && prev?.mode === 'SUBWAY' && first?.type === 'depart') {
    const exitName = prev.exit?.name ?? state.exit?.name;
    const { direction: _d, ...rest } = first;
    out[0] = { ...rest, type: 'exit_station', ...(exitName ? { street: exitName } : {}) };
  }
  return out;
}

function linesOf(itineraries: readonly Itinerary[]): string[] {
  const set = new Set<string>();
  for (const it of itineraries) for (const leg of it.legs) if (leg.mode === 'SUBWAY' && leg.line) set.add(leg.line);
  return [...set].sort();
}

function stationIdsOf(itinerary: Itinerary): Array<NonNullable<Leg['from']['stationId']>> {
  const ids: Array<NonNullable<Leg['from']['stationId']>> = [];
  for (const leg of itinerary.legs) {
    if (leg.mode !== 'SUBWAY') continue;
    for (const id of [leg.from.stationId, leg.to.stationId]) if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

// ─────────────────────────── Entrance and exit selection (§9.2, §13) ───────────────────────────

/** The user's position for the access choice: smoothed, else the last fix, else the walk start. */
function userPosition(state: JourneyState, walk: Leg): LatLon {
  return currentPosition(state) ?? walk.from.location;
}

/**
 * §9.2: `Leg.entrance`, else the shared geometric rule (shared/exits.ts: the access nearest the
 * walk route end within ENTRANCE_MATCH_M, else the nearest to the user on the approach side of
 * the station centroid, else the nearest to the user). With the lift preference an access with a
 * lift within EXIT_LIFT_EXTRA_M extra distance from the user replaces one without.
 */
export function selectEntrance(state: JourneyState, walkIndex: number, cfg: EngineConfig): StationExit | null {
  const walk = legAt(state, walkIndex);
  const board = legAt(state, walkIndex + 1);
  if (!walk || !board) return null;
  const exits = (board.from.stationId ? state.stations[board.from.stationId]?.exits : undefined) ?? [];
  const user = userPosition(state, walk);
  const chosen =
    board.entrance ??
    (exits.length ? pickEntrance(decodeGeom(walk.geometry).points, exits, { matchM: cfg.ENTRANCE_MATCH_M, user, centroid: board.from.location, backM: cfg.APPROACH_BACK_M }) : undefined);
  if (!chosen) return null;
  return state.prefs?.preferLift && exits.length ? preferLiftAccess(chosen, exits, user, cfg.EXIT_LIFT_EXTRA_M) : chosen;
}

/**
 * §13: `Leg.exit`, else the access nearest the point EXIT_LOOKAHEAD_M along the next walk leg
 * (ties within EXIT_TIE_M → closer to the final destination, then id). With the lift preference
 * an access with a lift within EXIT_LIFT_EXTRA_M extra distance from that point replaces one without.
 */
export function selectExit(state: JourneyState, walkIndex: number, cfg: EngineConfig): StationExit | null {
  const walk = legAt(state, walkIndex);
  const ride = legAt(state, walkIndex - 1);
  const it = state.itinerary;
  if (!walk || !ride || !it) return null;
  const exits = (ride.to.stationId ? state.stations[ride.to.stationId]?.exits : undefined) ?? [];
  const points = decodeGeom(walk.geometry).points;
  const dest = it.legs[it.legs.length - 1].to.location;
  const chosen = ride.exit ?? (exits.length ? pickExit(points, exits, { lookaheadM: cfg.EXIT_LOOKAHEAD_M, tieM: cfg.EXIT_TIE_M, dest }) : undefined);
  if (!chosen) return null;
  return state.prefs?.preferLift && exits.length ? preferLiftAccess(chosen, exits, pointAlong(points, cfg.EXIT_LOOKAHEAD_M), cfg.EXIT_LIFT_EXTRA_M) : chosen;
}

/** The door the approach converges on: the chosen entrance, else the walk route end (§9.2, §10.1). */
export function entrancePoint(state: JourneyState, walkIndex = state.legIndex): LatLon | undefined {
  if (state.entrance) return state.entrance.location;
  const walk = legAt(state, walkIndex);
  if (!walk) return undefined;
  const points = decodeGeom(walk.geometry).points;
  return points[points.length - 1] ?? walk.to.location;
}

/**
 * §10.1 underground heuristic in AT_STATION. `gps`: the last good fix was within
 * UNDERGROUND_RADIUS_M of the entrance, no good fix came for UNDERGROUND_LOST_S, and there is a
 * positive sign of going down: a degraded fix or one rejected for accuracy since that good fix
 * (`undergroundSignAt`), or, with no fix at all, that good fix was at the door (within
 * UNDERGROUND_DOOR_M). Silence alone farther out is a user standing still (AT_STATION runs the
 * `station` location mode with no distance filter, so a still phone above ground keeps reporting
 * anyway). `time`: the user has been within the radius for STATION_ACCESS_S. Undefined = not yet.
 */
export function undergroundBy(state: JourneyState, now: number, cfg: EngineConfig): 'gps' | 'time' | undefined {
  if (state.name !== 'AT_STATION') return undefined;
  const door = entrancePoint(state);
  const lg = state.gps.lastGood;
  if (!door || !lg) return undefined;
  const doorM = haversineM(lg, door);
  if (doorM > cfg.UNDERGROUND_RADIUS_M) return undefined;
  const sign = state.undergroundSignAt !== undefined && state.undergroundSignAt > lg.at;
  if (now - lg.at >= cfg.UNDERGROUND_LOST_S * 1000 && (sign || doorM <= cfg.UNDERGROUND_DOOR_M)) return 'gps';
  if (state.nearEntranceSince !== undefined && now - state.nearEntranceSince >= cfg.STATION_ACCESS_S * 1000) return 'time';
  return undefined;
}

// ─────────────────────────── Step ───────────────────────────

interface Ctx {
  cfg: EngineConfig;
  effects: Effect[];
  alerts: EngineAlert[];
}

function setMode(state: JourneyState, mode: LocationMode, ctx: Ctx): JourneyState {
  if (state.locationMode === mode) return state;
  ctx.effects.push({ type: 'setLocationMode', mode });
  return { ...state, locationMode: mode };
}

function ignore(state: JourneyState, event: EngineEvent): StepResult {
  return { state, effects: [], alerts: [], ignored: `${event.type} in ${state.name}` };
}

/** IDLE with nothing of the journey left; keeps the GPS status, the location mode and the request counter. */
function clearedJourney(state: JourneyState, now: number): JourneyState {
  return {
    ...initialState(now),
    gps: state.gps,
    locationMode: state.locationMode,
    reqSeq: state.reqSeq ?? 0,
  };
}

/** Leaving ARRIVED (#32): IDLE with location updates stopped (the stream may still be on if left within ARRIVED_GPS_OFF_S). */
function leaveArrived(state: JourneyState, now: number, ctx: Ctx): JourneyState {
  return setMode(clearedJourney(state, now), 'off', ctx);
}

/** Pushes a fetchWalk for a walk leg and records its request id (older answers for that leg are dropped). */
function requestWalk(state: JourneyState, legIndex: number, from: LatLon, to: LatLon, ctx: Ctx, reroute = false): JourneyState {
  const requestId = (state.reqSeq ?? 0) + 1;
  ctx.effects.push({ type: 'fetchWalk', requestId, legIndex, from, to, ...(reroute ? { reroute: true } : {}) });
  return { ...state, reqSeq: requestId, walkReq: { ...state.walkReq, [String(legIndex)]: requestId } };
}

function dropWalkReq(state: JourneyState, legIndex: number): JourneyState {
  const walkReq = { ...state.walkReq };
  delete walkReq[String(legIndex)];
  return { ...state, walkReq };
}

/** The walk leg whose pending /walk request this id answers. */
function walkReqLeg(state: JourneyState, requestId: number): number | undefined {
  for (const [key, id] of Object.entries(state.walkReq ?? {})) if (id === requestId) return Number(key);
  return undefined;
}

function endJourney(state: JourneyState, now: number, ctx: Ctx): JourneyState {
  ctx.effects.push({ type: 'stopRealtime' }, { type: 'pollAlerts', lines: [] });
  const next = setMode(clearedJourney(state, now), 'off', ctx);
  ctx.effects.push({ type: 'persist', cleared: true });
  return next;
}

/** Enters WALK on `walkIndex` (fresh snapping and stages; off-route and a failed reroute of an earlier leg end). */
function enterWalk(state: JourneyState, walkIndex: number, now: number, ctx: Ctx): JourneyState {
  const leg = legAt(state, walkIndex);
  let next: JourneyState = {
    ...state,
    name: 'WALK',
    legIndex: walkIndex,
    legStartedAt: now,
    walk: initialProgress(walkIndex),
    offRoute: undefined,
    ...(state.reroute ? { reroute: withoutFailure(state.reroute) } : {}),
    target: undefined,
    departure: undefined,
    ride: undefined,
    transferStartedAt: undefined,
    exitingStartedAt: undefined,
    nearEntranceSince: undefined,
    alightAssumed: undefined,
  };
  // The initial /walk, unless one is already in flight for this leg (EXITING asked for it from
  // the chosen exit, api-contract §5.1: a second request would supersede it from leg.from).
  if (leg && !(leg.steps && leg.steps.length) && state.walkReq?.[String(walkIndex)] === undefined) {
    const prev = legAt(state, walkIndex - 1);
    const from = prev?.mode === 'SUBWAY' ? (state.exit?.location ?? leg.from.location) : leg.from.location;
    next = requestWalk(next, walkIndex, from, walkTarget(next, walkIndex), ctx);
  }
  next = setMode(next, 'high', ctx);
  // Seed the progress with the last fix so the first frame is right, but only from a fresh fix
  // that lies on the leg: a fix from before going underground (EXITING → WALK) would project
  // anywhere on the leg and, with monotonic progress, stick there (false arrival).
  if (leg) {
    const seeded = freshSnap(state, leg, walkIndex, now, ctx.cfg);
    if (seeded) next = { ...next, walk: seeded };
  }
  return next;
}

/**
 * The progress on `leg` from a fresh position that lies on it (smoothed position, else the last
 * fix, at most FIX_MAX_AGE_S old, within max(OFFROUTE_MIN_M, accuracy) of the line); undefined
 * otherwise. A position from before going underground must never seed monotonic progress.
 */
function freshSnap(state: JourneyState, leg: Leg, walkIndex: number, now: number, cfg: EngineConfig) {
  const maxAge = cfg.FIX_MAX_AGE_S * 1000;
  const fix = state.gps.last;
  const smooth = state.smooth && now - state.smooth.at <= maxAge ? state.smooth : undefined;
  const pos = smooth ?? (fix && now - fix.at <= maxAge ? fix : undefined);
  if (!pos) return undefined;
  const seeded = initialSnap(leg, { lat: pos.lat, lon: pos.lon }, walkIndex);
  return seeded.crossTrackM <= Math.max(cfg.OFFROUTE_MIN_M, fix?.accuracyM ?? 0) ? seeded : undefined;
}

/** The reroute record without the P4 `Sin ruta nueva` marker. */
function withoutFailure(r: NonNullable<JourneyState['reroute']>): NonNullable<JourneyState['reroute']> {
  const { failedAt: _f, ...rest } = r;
  return rest;
}

/** Going underground (WAITING / ON_BOARD): the smoothed position and the derived-course anchor are dropped. */
function underground(state: JourneyState): JourneyState {
  if (!state.smooth && !state.heading?.ref) return state;
  const { ref: _r, ...heading } = state.heading ?? { source: 'none' as const, gpsMoving: false };
  return { ...state, smooth: undefined, ...(state.heading ? { heading } : {}) };
}

function initialSnap(leg: Leg, p: LatLon, walkIndex: number) {
  const geom = decodeGeom(leg.geometry);
  const proj = nearestOnLine(geom, geom.proj.toXY(p));
  return { ...initialProgress(walkIndex), progressM: proj.s, segIndex: proj.segIndex, crossTrackM: proj.d, position: geom.proj.toLatLon(proj.point), maxM: proj.s, dropM: 0 };
}

function enterAtStation(state: JourneyState, walkIndex: number, now: number, ctx: Ctx): JourneyState {
  const board = legAt(state, walkIndex + 1);
  // Off-route, a failed reroute and turn-around do not apply in AT_STATION (§8.1): they end
  // here, or S6 would keep the S4 direct-bearing presentation (hud-design §11 P4).
  let next: JourneyState = {
    ...state,
    name: 'AT_STATION',
    legIndex: walkIndex,
    offRoute: undefined,
    ...(state.reroute ? { reroute: withoutFailure(state.reroute) } : {}),
    ...(state.walk ? { walk: { ...state.walk, turnAround: false } } : {}),
    nearEntranceSince: undefined,
    undergroundSignAt: undefined,
    waitingBy: undefined,
  };
  next = { ...next, entrance: selectEntrance(next, walkIndex, ctx.cfg) };
  next = entranceWalk(next, walkIndex, now, ctx);
  if (board) {
    ctx.effects.push({
      type: 'startRealtime',
      key: realtimeKey(walkIndex + 1, board),
      station: realtimeStation(board),
      line: board.line ?? '',
      legIndex: walkIndex + 1,
      everyS: ctx.cfg.REALTIME_POLL_S,
    });
  }
  const raised = raiseOnce(next, { id: `approach:${walkIndex}`, kind: 'approach', legIndex: walkIndex }, now);
  if (raised.alert) ctx.alerts.push(raised.alert);
  next = setMode(raised.state, 'station', ctx);
  ctx.effects.push({ type: 'persist' });
  return next;
}

/**
 * §9.2 step 3: the chosen access is more than ENTRANCE_REROUTE_M from the walk route end → one
 * `fetchWalk(user → access)` so the arrow leads to the door shown (once per entrance; it counts
 * toward the reroute rate limit). Needs a position.
 */
function entranceWalk(state: JourneyState, walkIndex: number, now: number, ctx: Ctx): JourneyState {
  const e = state.entrance;
  const walk = legAt(state, walkIndex);
  if (!e || !walk || walk.mode !== 'WALK' || state.entranceWalk?.id === e.id) return state;
  const points = decodeGeom(walk.geometry).points;
  const end = points[points.length - 1] ?? walk.to.location;
  if (haversineM(e.location, end) <= ctx.cfg.ENTRANCE_REROUTE_M) return state;
  const from = currentPosition(state);
  if (!from) return state;
  const next = requestWalk(state, walkIndex, from, e.location, ctx);
  const r = state.reroute ?? { failures: 0, count: 0 };
  return { ...next, entranceWalk: { id: e.id, req: next.reqSeq }, reroute: { ...r, lastAt: now } };
}

/** `by`: reached by the #16 heuristic (no click), which a good fix back on the street undoes (#16b). */
function enterWaiting(state: JourneyState, subwayIndex: number, now: number, ctx: Ctx, by?: 'gps' | 'time'): JourneyState {
  const leg = legAt(state, subwayIndex);
  if (!leg) return state;
  const entry = state.arrivals[realtimeKey(subwayIndex, leg)];
  // The train tracked on the way in (AT_STATION / TRANSFER) is locked if it is still to come;
  // otherwise the earliest reachable one. In WAITING a target must be reachable (at ≥ now,
  // §10.2). With no such train known (no realtime and the scheduled departure already passed)
  // there is no target: boarding is then never assumed (#18) until an `arrivals` answer gives
  // one, or the user clicks.
  const carried = state.target?.legIndex === subwayIndex && state.target.at >= now ? state.target : undefined;
  const found = carried ? { legIndex: subwayIndex, at: carried.at, realtime: carried.realtime, locked: true } : targetFor(subwayIndex, leg, entry?.arrivals, now, now);
  const target = found ? { ...found, locked: true } : undefined;
  let next: JourneyState = {
    ...underground(state),
    name: 'WAITING',
    legIndex: subwayIndex,
    legStartedAt: now,
    target,
    departure: undefined,
    ride: undefined,
    transferStartedAt: undefined,
    nearEntranceSince: undefined,
    undergroundSignAt: undefined,
    waitingBy: by,
    alightAssumed: undefined,
  };
  next = setMode(next, 'medium', ctx);
  ctx.effects.push({ type: 'persist' });
  return next;
}

function enterOnBoard(state: JourneyState, now: number, boarded: 'assumed' | 'confirmed', ctx: Ctx): JourneyState {
  const leg = legAt(state);
  if (!leg) return state;
  const t0 = boarded === 'assumed' && state.target ? state.target.at : now;
  ctx.effects.push({ type: 'stopRealtime', key: realtimeKey(state.legIndex, leg) });
  let next: JourneyState = {
    ...underground(state),
    name: 'ON_BOARD',
    legStartedAt: now,
    exit: undefined,
    waitingBy: undefined,
    ride: { legIndex: state.legIndex, t0, deltaMs: 0, boarded, boardedAt: now, getOffFired: false, getReadyFired: false },
  };
  next = setMode(next, 'medium', ctx);
  ctx.effects.push({ type: 'persist' });
  if (boarded === 'assumed') {
    // #18: the HUD offers the undo (menu item 3, #20) while UNDO_BOARD_S lasts (hud-design S8).
    ctx.alerts.push(makeAlert({ id: `assumed:${state.legIndex}:${now}`, kind: 'boarded_assumed', legIndex: state.legIndex, data: { undoS: ctx.cfg.UNDO_BOARD_S } }, now));
  }
  return onBoardProgress(next, now, ctx);
}

/**
 * Alighting stop reached: TRANSFER (#22) or EXITING (#23), or ARRIVED when nothing follows.
 * `assumed`: reached without the get-off alert ever showing (app paused across it, testing A7):
 * the next screen asks for a click to confirm (`alightAssumed`).
 */
function alight(state: JourneyState, now: number, ctx: Ctx, assumed = false): JourneyState {
  const itinerary = state.itinerary;
  if (!itinerary) return state;
  const i = state.legIndex;
  const next = itinerary.legs[i + 1];
  if (!next) return arrive(state, now, ctx);
  let nextSubway = -1;
  if (next.mode === 'SUBWAY') nextSubway = i + 1;
  else if (isInStationTransfer(itinerary, i + 1, ctx.cfg)) nextSubway = i + 2;
  if (nextSubway >= 0) {
    const leg = itinerary.legs[nextSubway];
    ctx.effects.push({
      type: 'startRealtime',
      key: realtimeKey(nextSubway, leg),
      station: realtimeStation(leg),
      line: leg.line ?? '',
      legIndex: nextSubway,
      everyS: ctx.cfg.REALTIME_POLL_S,
    });
    const raised = raiseOnce(state, { id: `transfer:${nextSubway}`, kind: 'transfer', legIndex: nextSubway }, now);
    if (raised.alert) ctx.alerts.push(raised.alert);
    let s: JourneyState = {
      ...raised.state,
      name: 'TRANSFER',
      legIndex: nextSubway,
      legStartedAt: now,
      transferStartedAt: now,
      ride: undefined,
      target: undefined,
      departure: undefined,
      ...(assumed ? { alightAssumed: true } : {}),
    };
    s = setMode(s, 'medium', ctx);
    ctx.effects.push({ type: 'persist' });
    return s;
  }
  // Street walk follows: EXITING (#23). The exit is chosen now (station data was prefetched).
  const walkIndex = i + 1;
  ctx.effects.push({ type: 'stopRealtime' });
  let s: JourneyState = {
    ...state,
    name: 'EXITING',
    legIndex: walkIndex,
    legStartedAt: now,
    exitingStartedAt: now,
    ride: undefined,
    target: undefined,
    ...(assumed ? { alightAssumed: true } : {}),
  };
  s = { ...s, exit: selectExit(s, walkIndex, ctx.cfg) };
  // §13 step 5: the egress /walk from the chosen exit when the leg needs one, unless the get-off
  // prefetch asked for it from the same exit and it is still pending or was applied (§11.4); a
  // failed prefetch, or one from another exit, is asked again.
  s = requestEgress(s, walkIndex, s.exit ?? null, ctx);
  s = setMode(s, 'high', ctx);
  ctx.effects.push({ type: 'persist' });
  return s;
}

function arrive(state: JourneyState, now: number, ctx: Ctx): JourneyState {
  ctx.effects.push({ type: 'stopRealtime' }, { type: 'pollAlerts', lines: [] }, { type: 'persist', cleared: true });
  const raised = raiseOnce(state, { id: 'arrived', kind: 'arrived' }, now);
  if (raised.alert) ctx.alerts.push(raised.alert);
  return { ...raised.state, name: 'ARRIVED', arrivedAt: now, legStartedAt: now, ride: undefined, target: undefined };
}

/**
 * §13 step 5: the egress walk leg needs a /walk from the chosen exit when it has no steps, or when
 * the engine picked the exit (no `Leg.exit` from the planner, e.g. OSM exits of FGC stations) and
 * it is more than ENTRANCE_REROUTE_M from where the planned walk starts (often the platform).
 */
function egressNeedsWalk(state: JourneyState, walkIndex: number, exit: StationExit | null, cfg: EngineConfig): boolean {
  const walk = legAt(state, walkIndex);
  const ride = legAt(state, walkIndex - 1);
  if (!walk) return false;
  if (egressAsked(state, walkIndex, exit)) return false;
  if (!(walk.steps && walk.steps.length)) return true;
  if (!exit || ride?.exit) return false;
  const start = decodeGeom(walk.geometry).points[0] ?? walk.from.location;
  return haversineM(exit.location, start) > cfg.ENTRANCE_REROUTE_M;
}

/** The egress /walk from `exit` is pending or its route was applied (a failed one is not). */
function egressAsked(state: JourneyState, walkIndex: number, exit: StationExit | null): boolean {
  const e = state.egressWalk;
  if (!e || e.legIndex !== walkIndex || e.exitId !== (exit?.id ?? null)) return false;
  return e.applied === true || state.walkReq?.[String(walkIndex)] === e.req;
}

/** §13 step 5: `fetchWalk(exit → walk target)` when `egressNeedsWalk`, recorded in `egressWalk`. */
function requestEgress(state: JourneyState, walkIndex: number, exit: StationExit | null, ctx: Ctx): JourneyState {
  const walk = legAt(state, walkIndex);
  if (!walk || !egressNeedsWalk(state, walkIndex, exit, ctx.cfg)) return state;
  const next = requestWalk(state, walkIndex, exit?.location ?? walk.from.location, walkTarget(state, walkIndex), ctx);
  return { ...next, egressWalk: { legIndex: walkIndex, exitId: exit?.id ?? null, req: next.reqSeq } };
}

/**
 * §11.4 side effect of the get-off alert: while the network is likely still there, fetch the
 * alighting station's data if it is missing and the egress `/walk` from the exit the engine will
 * pick (street walk next, not an in-station transfer).
 */
function prefetchEgress(state: JourneyState, ctx: Ctx): JourneyState {
  const it = state.itinerary;
  const ride = legAt(state);
  const walkIndex = state.legIndex + 1;
  const walk = it?.legs[walkIndex];
  if (!it || !ride || !walk || walk.mode !== 'WALK' || isInStationTransfer(it, walkIndex, ctx.cfg)) return state;
  const stationId = ride.to.stationId;
  if (stationId && !state.stations[stationId]?.exits) ctx.effects.push({ type: 'fetchStationData', stationId });
  const exit = selectExit(state, walkIndex, ctx.cfg);
  if (!egressNeedsWalk(state, walkIndex, exit, ctx.cfg)) return state;
  return requestEgress({ ...state, exit }, walkIndex, exit, ctx);
}

/** ON_BOARD per tick / click: get-ready and get-off alerts (#21) and auto-alight (#22/#23). */
function onBoardProgress(state: JourneyState, now: number, ctx: Ctx): JourneyState {
  const leg = legAt(state);
  const ride = state.ride;
  if (!leg || !ride) return state;
  const offsets = rideOffsets(leg);
  const est = rideEstimate(ride, offsets, now, ctx.cfg);
  // §18.3: a resumed ride whose stop is not confirmed yet gives the estimate RESUME_RIDE_OVER_S of slack.
  const deadline = ride.resumeCheck ? Math.max(est.alightDeadline, est.est[est.n] + ctx.cfg.RESUME_RIDE_OVER_S * 1000) : est.alightDeadline;
  // A7: the stop was passed while nothing ran (no tick across the get-off time): no late alert,
  // straight to TRANSFER / EXITING flagged `alightAssumed`.
  if (now >= deadline && !ride.getOffFired) return alight({ ...state, ride: { ...ride, getOffFired: true } }, now, ctx, true);
  let next = state;
  if (!ride.getReadyFired && est.n > ctx.cfg.GET_READY_STOPS && est.stopsRemaining === ctx.cfg.GET_READY_STOPS) {
    const raised = raiseOnce(next, { id: `getready:${state.legIndex}`, kind: 'get_ready', legIndex: state.legIndex, data: { stops: ctx.cfg.GET_READY_STOPS } }, now);
    if (raised.alert) ctx.alerts.push(raised.alert);
    next = { ...raised.state, ride: { ...ride, getReadyFired: true } };
  }
  if (est.getOff && !(next.ride?.getOffFired ?? false)) {
    const raised = raiseOnce(next, { id: `getoff:${state.legIndex}`, kind: 'get_off_next', legIndex: state.legIndex }, now);
    if (raised.alert) ctx.alerts.push(raised.alert);
    next = prefetchEgress({ ...raised.state, ride: { ...(next.ride ?? ride), getOffFired: true } }, ctx);
  }
  if (now >= deadline) return alight(next, now, ctx);
  return next;
}


// ─────────────────────────── §14 Departure tracking (only just / run / missed) ───────────────────────────

/** The TransferInfo row for the change into the current SUBWAY leg (TRANSFER). */
export function transferInfoFor(state: JourneyState): TransferInfo | undefined {
  const it = state.itinerary;
  const leg = legAt(state);
  if (!it || !leg) return undefined;
  const walk = it.legs[state.legIndex - 1]?.mode === 'WALK' ? it.legs[state.legIndex - 1] : undefined;
  const from = walk ? it.legs[state.legIndex - 2] : it.legs[state.legIndex - 1];
  if (!from?.to.stationId) return undefined;
  const rows = (state.stations[from.to.stationId]?.transfers ?? []).filter((t) => t.fromLine === from.line && t.toLine === leg.line);
  // The row for the station the next line leaves from (a TMB ↔ FGC link has its own), else any.
  return rows.find((t) => t.toStationId === leg.from.stationId) ?? rows[0];
}

export interface TransferTiming {
  info?: TransferInfo;
  /** Planned transfer walk (leg duration, else TransferInfo.minTransferS, else TRANSFER_MIN_S). */
  walkS: number;
  /** Its distance (walk leg, else TransferInfo.walkDistanceM, else walkS at the default speed). */
  walkM: number;
  remainingS: number;
  /** The part of `walkM` not yet walked: walkM × remainingS / walkS. */
  remainingM: number;
  /** walkM / walkS: the pace that walks `remainingM` in `remainingS` (t_walk, §14.1). */
  speedMps: number;
}

/** Remaining transfer walk in TRANSFER (§12, §14.1: the walk time, no station access). */
export function transferTiming(state: JourneyState, now: number, cfg: EngineConfig): TransferTiming {
  const it = state.itinerary;
  const walk = it?.legs[state.legIndex - 1]?.mode === 'WALK' ? it.legs[state.legIndex - 1] : undefined;
  const info = transferInfoFor(state);
  const walkS = walk ? (walk.end - walk.start) / 1000 : (info?.minTransferS ?? cfg.TRANSFER_DEFAULT_S);
  const fallbackMps = walk ? planSpeedMps(walk, cfg) : cfg.WALK_SPEED_DEFAULT_MPS;
  const walkM = walk?.distanceM ?? info?.walkDistanceM ?? walkS * fallbackMps;
  const elapsedS = state.transferStartedAt !== undefined ? Math.max(0, (now - state.transferStartedAt) / 1000) : 0;
  const remainingS = Math.max(0, walkS - elapsedS);
  // The real distance, scaled by the share of the planned time still to walk; the §14 `run` test
  // (remainingM / RUN_SPEED_MPS, RUN_MAX_DISTANCE_M) needs metres, not seconds × a default speed.
  const remainingM = walkS > 0 ? (walkM * remainingS) / walkS : 0;
  const speedMps = walkS > 0 && walkM > 0 ? walkM / walkS : fallbackMps;
  return { ...(info ? { info } : {}), walkS, walkM, remainingS, remainingM, speedMps };
}

export interface DepartureInputs {
  subwayIndex: number;
  leg: Leg;
  remainingM: number;
  speedMps: number;
  /** STATION_ACCESS_S, or 0 in TRANSFER (§14.2). */
  accessS: number;
}

/** What §14.1 needs in WALK (next leg SUBWAY), AT_STATION and TRANSFER; undefined elsewhere. */
export function departureInputs(state: JourneyState, now: number, cfg: EngineConfig): DepartureInputs | undefined {
  if (state.name === 'WALK' || state.name === 'REROUTING' || state.name === 'AT_STATION') {
    const walk = legAt(state);
    const board = legAt(state, state.legIndex + 1);
    if (!walk || walk.mode !== 'WALK' || board?.mode !== 'SUBWAY') return undefined;
    const remainingM = remainingOnLeg(decodeGeom(walk.geometry), state.walk?.progressM ?? 0);
    // §14.1: t_walk = remainingWalkM / v_eta + STATION_ACCESS_S (v_eta blends the measured pace, §3.3).
    return { subwayIndex: state.legIndex + 1, leg: board, remainingM, speedMps: etaSpeedMps(state.pace, planSpeedMps(walk, cfg), cfg), accessS: cfg.STATION_ACCESS_S };
  }
  if (state.name === 'TRANSFER') {
    const leg = legAt(state);
    if (!leg || leg.mode !== 'SUBWAY') return undefined;
    const t = transferTiming(state, now, cfg);
    // The planned remaining distance at the user's pace (v_eta, §3.3), no station access (§14.2).
    return { subwayIndex: state.legIndex, leg, remainingM: t.remainingM, speedMps: etaSpeedMps(state.pace, t.speedMps, cfg), accessS: 0 };
  }
  return undefined;
}

function statusFor(inp: DepartureInputs, at: number, now: number, cfg: EngineConfig) {
  return departureStatus({ departureAt: at, now, remainingWalkM: inp.remainingM, walkSpeedMps: inp.speedMps, stationAccessS: inp.accessS }, cfg);
}

/** The trains of `leg` (realtime if known, else the schedule). */
export function candidatesFor(state: JourneyState, subwayIndex: number, leg: Leg, now: number): Candidates {
  return legCandidates(leg, state.arrivals[realtimeKey(subwayIndex, leg)], now);
}

/**
 * §14.3 on `missed`: retarget silently to the next train still reachable (skipping any that are
 * missed too), raise `departure_missed` with its time, and flag "other route" when that train
 * delays the trip by more than REPLAN_DELAY_S or is more than MAX_WAIT_S away. With no later
 * train known the status stays `missed` (no "next train" offer, testing T6).
 */
function retargetAfterMiss(state: JourneyState, inp: DepartureInputs, list: Candidates['list'], missedAt: number, now: number, ctx: Ctx): JourneyState {
  let next = nextTrainAfter(list, missedAt, now);
  while (next && statusFor(inp, next.at, now, ctx.cfg) === 'missed') next = nextTrainAfter(list, next.at, now);
  if (!next) return state;
  const cfg = ctx.cfg;
  // Judged against known (real-time) trains only: a headway estimate says nothing about delays.
  const otherRoute = next.realtime && (next.at - inp.leg.start > cfg.REPLAN_DELAY_S * 1000 || next.at - now > cfg.MAX_WAIT_S * 1000);
  ctx.alerts.push(
    makeAlert({ id: `missed:${inp.subwayIndex}:${missedAt}`, kind: 'departure_missed', legIndex: inp.subwayIndex, data: { nextAt: next.at, line: inp.leg.line ?? '', realtime: next.realtime ? 1 : 0 } }, now),
  );
  let out: JourneyState = {
    ...state,
    target: { legIndex: inp.subwayIndex, at: next.at, realtime: next.realtime, locked: false, floorAt: missedAt },
    departure: { legIndex: inp.subwayIndex, status: statusFor(inp, next.at, now, cfg), ...(otherRoute ? { otherRoute: true } : {}) },
  };
  if (otherRoute) {
    const raised = raiseOnce(out, { id: `otherroute:${inp.subwayIndex}`, kind: 'other_route', legIndex: inp.subwayIndex }, now);
    if (raised.alert) ctx.alerts.push(raised.alert);
    out = raised.state;
    // #11: on the way to the station the trip is re-planned once the rate limit allows (§8.3).
    if ((out.name === 'WALK' || out.name === 'REROUTING' || out.name === 'AT_STATION') && !replanLive(out, now, ctx.cfg) && !out.replanWanted) out = { ...out, replanWanted: 'departure' };
  }
  return out;
}

/**
 * Tracks the target train (§10.2: the earliest reachable matching train, re-identified in every
 * poll) and its §14 status. `stepStatus` (ticks) advances the hysteresis; other events only
 * re-track the train (a first status applies at once).
 */
function trackDeparture(state: JourneyState, now: number, ctx: Ctx, stepStatus: boolean): JourneyState {
  const inp = departureInputs(state, now, ctx.cfg);
  if (!inp) return state;
  const { list } = candidatesFor(state, inp.subwayIndex, inp.leg, now);
  const prev = state.target?.legIndex === inp.subwayIndex ? state.target : undefined;
  const floor = prev?.floorAt;
  let tracking = state.departure?.legIndex === inp.subwayIndex ? state.departure : undefined;
  let train = prev ? findTrain(list, prev.at) : undefined;
  if (train && floor !== undefined && train.at <= floor) train = undefined;
  if (!train) {
    const pool = list.filter((a) => (floor === undefined || a.at > floor) && a.at >= now - 30_000);
    train = pool.find((a) => statusFor(inp, a.at, now, ctx.cfg) !== 'missed') ?? pool[0];
    tracking = undefined; // another train: its status applies at once
  }
  if (!train) return state.target || state.departure ? { ...state, target: undefined, departure: undefined } : state;
  const target: TargetDeparture = { legIndex: inp.subwayIndex, at: train.at, realtime: train.realtime, locked: false, ...(floor !== undefined ? { floorAt: floor } : {}) };
  const instant = statusFor(inp, train.at, now, ctx.cfg);
  const departure = stepStatus || !tracking ? stepDepartureStatus(tracking, inp.subwayIndex, instant, now) : tracking;
  const out: JourneyState = { ...state, target, departure };
  // Missed (newly, or still: e.g. carried from a WALK on schedule only until real time arrived).
  if (departure.status === 'missed') return retargetAfterMiss(out, inp, list, train.at, now, ctx);
  return out;
}

/** Menu item 3 "Next train" (#19, #19b, #20; hud-design §10). */
function handleNextTrain(state: JourneyState, now: number, ctx: Ctx): JourneyState {
  const info = (data: Record<string, string | number>) => ctx.alerts.push(makeAlert({ id: `next:${now}`, kind: 'next_train', legIndex: state.legIndex, data }, now));
  switch (state.name) {
    case 'WAITING': {
      // #19: retarget to the next arrival on the same line + direction, locked.
      const leg = legAt(state);
      if (!leg) return state;
      const { list } = candidatesFor(state, state.legIndex, leg, now);
      const from = state.target?.at ?? now - 30_000;
      const next = list.find((a) => a.at > from + 30_000 && a.at >= now);
      if (!next) {
        info({ outcome: 'none', line: leg.line ?? '' });
        return state;
      }
      info({ outcome: 'retarget', at: next.at, line: leg.line ?? '', realtime: next.realtime ? 1 : 0 });
      return { ...state, target: { legIndex: state.legIndex, at: next.at, realtime: next.realtime, locked: true } };
    }
    case 'AT_STATION':
    case 'TRANSFER': {
      // #19b: the following departure, and poll now.
      const inp = departureInputs(state, now, ctx.cfg);
      if (!inp) return state;
      const key = realtimeKey(inp.subwayIndex, inp.leg);
      ctx.effects.push({ type: 'refreshRealtime', key });
      const tracked = trackDeparture(state, now, ctx, false);
      const current = tracked.target?.legIndex === inp.subwayIndex ? tracked.target : undefined;
      const { list } = candidatesFor(tracked, inp.subwayIndex, inp.leg, now);
      const next = current ? nextTrainAfter(list, current.at, now) : list.find((a) => a.at >= now);
      if (!next) {
        info({ outcome: 'none', line: inp.leg.line ?? '' });
        return tracked;
      }
      info({ outcome: 'retarget', at: next.at, line: inp.leg.line ?? '', realtime: next.realtime ? 1 : 0 });
      return {
        ...tracked,
        target: { legIndex: inp.subwayIndex, at: next.at, realtime: next.realtime, locked: false, floorAt: current?.at ?? now },
        departure: { legIndex: inp.subwayIndex, status: statusFor(inp, next.at, now, ctx.cfg) },
      };
    }
    case 'ON_BOARD': {
      // #20: "I missed it" within UNDO_BOARD_S of an assumed boarding → WAITING for the next one.
      const leg = legAt(state);
      const ride = state.ride;
      if (!leg || !ride || ride.boarded !== 'assumed' || now - ride.boardedAt > ctx.cfg.UNDO_BOARD_S * 1000) {
        info({ outcome: 'onTrain' });
        return state;
      }
      const key = realtimeKey(state.legIndex, leg);
      const { list } = candidatesFor(state, state.legIndex, leg, now);
      const next = list.find((a) => a.at > ride.t0 + 30_000 && a.at >= now);
      ctx.effects.push({ type: 'startRealtime', key, station: realtimeStation(leg), line: leg.line ?? '', legIndex: state.legIndex, everyS: ctx.cfg.REALTIME_POLL_S });
      info({ outcome: 'missed', line: leg.line ?? '', ...(next ? { at: next.at, realtime: next.realtime ? 1 : 0 } : {}) });
      ctx.effects.push({ type: 'persist' });
      return {
        ...state,
        name: 'WAITING',
        legStartedAt: now,
        ride: undefined,
        target: next ? { legIndex: state.legIndex, at: next.at, realtime: next.realtime, locked: true } : undefined,
      };
    }
    default: {
      // S4 / S10: the next departure of the upcoming metro leg, or "no more metro". Answers at
      // once from what is known, and asks for one real-time fetch of that leg's boarding station
      // (hud-design §10); its answer repeats the banner with live times (handleArrivals).
      if (!state.itinerary || !isActive(state.name)) return state;
      const upcoming = upcomingSubway(state);
      if (!upcoming) {
        info({ outcome: 'noMetro' });
        return state;
      }
      const { index, leg } = upcoming;
      const key = realtimeKey(index, leg);
      ctx.effects.push({ type: 'fetchRealtimeOnce', key, station: realtimeStation(leg), legIndex: index });
      info(upcomingInfo(state, index, leg, now));
      return { ...state, nextTrainReq: key };
    }
  }
}

/** The next SUBWAY leg after the current one (menu item 3 on S4 / S10). */
function upcomingSubway(state: JourneyState): { index: number; leg: Leg } | undefined {
  const legs = state.itinerary?.legs ?? [];
  const index = legs.findIndex((l, i) => i > state.legIndex && l.mode === 'SUBWAY');
  return index < 0 ? undefined : { index, leg: legs[index] };
}

/**
 * The menu-3 answer for an upcoming leg: the tracked train (if any) or the next one still to come.
 * A train that has already left is never offered: with nothing to come the answer is `none`.
 */
function upcomingInfo(state: JourneyState, index: number, leg: Leg, now: number): Record<string, string | number> {
  const { list } = candidatesFor(state, index, leg, now);
  const live = list.filter((a) => a.at >= now - 30_000);
  const tracked = state.target?.legIndex === index ? state.target.at : undefined;
  const next = (tracked !== undefined ? live.find((a) => a.at >= tracked - 30_000) : undefined) ?? live[0];
  if (!next) return { outcome: 'none', line: leg.line ?? '' };
  return { outcome: 'info', line: leg.line ?? '', at: next.at, realtime: next.realtime ? 1 : 0 };
}

/**
 * §11.2 GPS (opportunistic, above-ground stretches): a good fix within ONBOARD_STOP_SNAP_M of a
 * stop S_i ahead (i > k) sets k = i and re-anchors δ ← now − (T_0 + o_i); a stop advance also
 * confirms an assumed boarding (hud-design S8). The nearest such stop wins.
 */
function onBoardSnap(state: JourneyState, p: LatLon, now: number, ctx: Ctx): JourneyState {
  const leg = legAt(state);
  const ride = state.ride;
  if (!leg || !ride) return state;
  const offsets = rideOffsets(leg);
  const est = rideEstimate(ride, offsets, now, ctx.cfg);
  const stops = rideStops(leg);
  let hit = -1;
  let best = ctx.cfg.ONBOARD_STOP_SNAP_M;
  for (let i = est.reached + 1; i <= est.n; i++) {
    const d = haversineM(stops[i].location, p);
    if (d <= best) {
      best = d;
      hit = i;
    }
  }
  if (hit < 0) return state;
  const { resumeCheck: _r, ...rest } = ride;
  return onBoardProgress({ ...state, ride: { ...rest, deltaMs: now - (ride.t0 + offsets[hit]), boarded: 'confirmed' } }, now, ctx);
}

/**
 * On board: the sparse poll of the next station ahead (§11.2, iMetro and FGC GTFS-RT alike): the
 * matching train nearest est_(k+1) within ±ONBOARD_MAX_CORRECTION_S is ours; δ moves halfway
 * toward it, each update clamped to ±ONBOARD_MAX_CORRECTION_S. Lines without predictions
 * (L9/L10: `[]`) leave δ alone: timetable + click only.
 */
function onBoardCorrection(state: JourneyState, key: string, arrivals: readonly Arrival[], now: number, ctx: Ctx): JourneyState {
  const leg = legAt(state);
  const ride = state.ride;
  const m = key.match(/^onboard:(\d+):(\d+)$/);
  if (!leg || !ride || !m || Number(m[1]) !== state.legIndex) return state;
  const k = Number(m[2]);
  const offsets = rideOffsets(leg);
  const est = rideEstimate(ride, offsets, now, ctx.cfg);
  if (k <= est.reached || k > est.n) return state;
  const expected = est.est[k];
  const maxMs = ctx.cfg.ONBOARD_MAX_CORRECTION_S * 1000;
  // The matching train nearest the estimate within ±120 s is ours; δ moves halfway toward it,
  // each update clamped to ±ONBOARD_MAX_CORRECTION_S (§11.2).
  const hit = findTrain(matchingArrivals(arrivals, leg), expected, maxMs);
  if (!hit) return state;
  const step = Math.max(-maxMs, Math.min(maxMs, 0.5 * (hit.at - expected)));
  return { ...state, ride: { ...ride, deltaMs: ride.deltaMs + Math.round(step) } };
}

const WALKING_STATES: readonly JourneyStateName[] = ['WALK', 'REROUTING', 'AT_STATION', 'EXITING'];

/**
 * #16b: WAITING reached by the heuristic, then an accurate good fix farther than
 * UNDERGROUND_RADIUS_M from both the entrance and the station point: the user never went down
 * (a platform fix lies near the station point, so it does not count).
 */
function backOnStreet(state: JourneyState, p: LatLon, cfg: EngineConfig): boolean {
  const walkIndex = state.legIndex - 1;
  const walk = legAt(state, walkIndex);
  const ride = legAt(state);
  if (!walk || walk.mode !== 'WALK' || !ride) return false;
  const door = state.entrance?.location ?? entrancePoint(state, walkIndex);
  const far = (q: LatLon | undefined) => !q || haversineM(p, q) > cfg.UNDERGROUND_RADIUS_M;
  return far(door) && far(ride.from.location);
}

/** #16b: back to AT_STATION on the walk leg (S6), the train tracked again rather than locked. */
function leaveHeuristicWaiting(state: JourneyState, now: number, ctx: Ctx): JourneyState {
  const target = state.target ? { ...state.target, locked: false } : undefined;
  const back = enterAtStation({ ...state, target, waitingBy: undefined }, state.legIndex - 1, now, ctx);
  return back.name === 'AT_STATION' ? { ...back, target } : back;
}

function handleFix(state: JourneyState, event: Extract<EngineEvent, { type: 'fix' }>, ctx: Ctx): JourneyState {
  const cfg = ctx.cfg;
  const now = event.now;
  const verdict = acceptFix(event.fix, state.gps, now, cfg);
  let next: JourneyState = { ...state, gps: verdict.gps };
  if (next.name === 'AT_STATION') {
    // §10.1: a degraded fix, or one too inaccurate to accept (also a poor one rejected as a
    // jump), is the sign of going underground the `gps` rule needs (silence alone may be a user
    // standing still); a good fix clears it.
    const acc = event.fix.accuracy;
    const poorJump = verdict.quality === 'rejected' && verdict.reason === 'jump' && typeof acc === 'number' && acc > cfg.FIX_MAX_ACCURACY_M;
    const weak = verdict.quality === 'degraded' || (verdict.quality === 'rejected' && verdict.reason === 'accuracy') || poorJump;
    if (weak) next = { ...next, undergroundSignAt: next.undergroundSignAt ?? now };
    else if (verdict.quality === 'good') next = { ...next, undergroundSignAt: undefined };
  }
  if (verdict.quality === 'rejected') return next;
  // #30: the first fresh good fix ends PAUSED (a degraded one is not good enough to snap with).
  if (next.name === 'PAUSED') return verdict.quality === 'good' ? reconcile(next, now, ctx) : next;
  const fix = verdict.fix;
  const raw = { lat: fix.lat, lon: fix.lon };
  const good = verdict.quality === 'good';
  const walking = WALKING_STATES.includes(next.name);
  // §3.2: the smoothed position drives snapping, off-route and the reroute origin; the raw fix
  // only the arrival radius (no smoothing lag at the door).
  const prevSmooth = state.smooth;
  if (walking) next = { ...next, smooth: smoothFix(prevSmooth, fix, cfg, verdict.jumped === true) };
  const pos = walking && next.smooth ? { lat: next.smooth.lat, lon: next.smooth.lon } : raw;
  // §3.3 pace: good fixes of the walking states only (a fix on board would measure the train).
  if (good && walking) next = { ...next, pace: updatePace(next.pace, fix, cfg) };
  // §6 heading from good fixes of the walking states.
  if (good && walking) next = { ...next, heading: headingFromFix(next.heading, fix, pos, next.pace?.v, cfg) };

  if (next.name === 'WALK' || next.name === 'REROUTING' || next.name === 'AT_STATION') {
    const leg = legAt(next);
    if (!leg || leg.mode !== 'WALK') return next;
    const model = legModel(leg, cfg);
    const prevWalk = next.walk ?? initialProgress(next.legIndex);
    let walk = snapProgress(model.geom, pos, prevWalk, fix.accuracyM, cfg);
    const onRoute = walk.crossTrackM <= offRouteThreshold(fix.accuracyM, cfg);
    if (next.name !== 'AT_STATION') {
      // §4.2 backward walk / §6 wrong way → "Turn around".
      const heading = next.heading;
      const course = heading?.course && heading.course.at === fix.at ? heading.course.deg : undefined;
      const movedM = prevSmooth ? haversineM(prevSmooth, pos) : 0;
      const was = prevWalk.turnAround === true;
      walk = updateTurnAround(
        walk,
        { good, onRoute, gpsCourse: heading?.source === 'gps', ...(course !== undefined ? { courseDeg: course } : {}), routeDeg: bearingAt(model.geom, walk.progressM), movedM, prevDropM: prevWalk.dropM ?? 0 },
        cfg,
      );
      if (walk.turnAround && !was) ctx.alerts.push(makeAlert({ id: `turn:${next.legIndex}:${now}`, kind: 'turn_around', legIndex: next.legIndex }, now));
    }
    next = { ...next, walk };
    const remaining = remainingOnLeg(model.geom, walk.progressM);

    // §8.1 off-route (WALK / REROUTING only; AT_STATION converges on the entrance). `d` is the
    // raw fix's cross-track around the snapped progress: the hold time is the noise filter, and
    // the smoothed position (Q = 2 m²/s) would need ~15 s to show a 30 m sideways step.
    const wasOff = next.offRoute?.off === true;
    if (next.name !== 'AT_STATION') {
      const suppressed = offRouteSuppressed(raw, next.itinerary?.legs ?? [], next.legIndex, cfg);
      const rawD = snapWindowed(model.geom, raw, walk, cfg).d;
      next = { ...next, offRoute: updateOffRoute(next.offRoute, { now, crossTrackM: rawD, accuracyM: fix.accuracyM, good, suppressed, backM: walk.dropM ?? 0 }, cfg) };
      next = clearRerouteFailure(next, now, cfg);
    }

    if (good && next.name !== 'REROUTING') {
      const mi = nextManeuverIndex(model.maneuvers, walk.progressM, cfg);
      if (mi >= 0) {
        const m = model.maneuvers[mi];
        const stage = stageFor(m.alongM - walk.progressM, fix.speed, cfg);
        const adv = advanceStage(next, next.legIndex, m.index, stage, now);
        next = adv.state;
        if (adv.alert) ctx.alerts.push(adv.alert);
      }
    }

    const itinerary = next.itinerary;
    const isLast = !!itinerary && next.legIndex === itinerary.legs.length - 1;
    const nextLeg = legAt(next, next.legIndex + 1);

    if (next.name === 'WALK' && isLast && good) {
      // #13 Arrival (§15): 2 consecutive good fixes; the raw fix for the radius.
      const dest = leg.to.location;
      const radius = Math.max(cfg.ARRIVAL_RADIUS_M, Math.min(fix.accuracyM, cfg.ARRIVAL_ACCURACY_CAP_M));
      const hit = remaining <= cfg.ARRIVAL_RADIUS_M || haversineM(raw, dest) <= radius || walk.progressM >= model.geom.length - cfg.ARRIVAL_END_SLACK_M;
      const hits = hit ? walk.arrivalHits + 1 : 0;
      next = { ...next, walk: { ...walk, arrivalHits: hits } };
      if (hits >= cfg.ARRIVAL_CONFIRM_FIXES) return arrive(next, now, ctx);
    }
    if (next.name === 'WALK' && nextLeg?.mode === 'SUBWAY' && remaining <= cfg.APPROACH_M) {
      return enterAtStation(next, next.legIndex, now, ctx); // #12
    }
    if (next.name === 'AT_STATION' && good) {
      // §10.1 time heuristic: since when the good fixes are within UNDERGROUND_RADIUS_M of the door.
      const door = entrancePoint(next);
      const near = !!door && haversineM(raw, door) <= cfg.UNDERGROUND_RADIUS_M;
      next = { ...next, nearEntranceSince: near ? (next.nearEntranceSince ?? now) : undefined };
    }
    if (next.name === 'AT_STATION' && good && remaining > cfg.APPROACH_EXIT_M) {
      // #14 (cheap and symmetric to #12): left the station area. Good fixes only: a degraded fix
      // near the entrance (going underground) never sends the user back to S4.
      if (nextLeg) ctx.effects.push({ type: 'stopRealtime', key: realtimeKey(next.legIndex + 1, nextLeg) });
      return setMode({ ...next, name: 'WALK', offRoute: undefined, nearEntranceSince: undefined, undergroundSignAt: undefined }, 'high', ctx);
    }
    if (next.name === 'REROUTING' && wasOff && next.offRoute?.off === false && next.reroute?.manual !== true) {
      return cancelReroute(next, now); // O5: back on route before the new route came
    }
    if (next.name === 'WALK') return maybeReroute(next, now, ctx); // #7
    return next;
  }

  if (next.name === 'WAITING' && next.waitingBy && good && fix.accuracyM <= cfg.EXIT_FIX_ACCURACY_M && backOnStreet(next, raw, cfg)) {
    return leaveHeuristicWaiting(next, now, ctx); // #16b
  }

  if (next.name === 'WAITING' && good && (fix.speed ?? 0) >= cfg.BOARD_MOVING_MIN_MPS) {
    // §10.3 row 3 (rare, above-ground stretches): moving at train speed along the line = on board.
    const leg = legAt(next);
    if (leg?.mode === 'SUBWAY' && leg.geometry) {
      const geom = decodeGeom(leg.geometry);
      if (nearestOnLine(geom, geom.proj.toXY(raw)).d <= cfg.BOARD_MOVING_NEAR_M) return enterOnBoard(next, now, 'confirmed', ctx);
    }
    return next;
  }

  if (next.name === 'ON_BOARD' && good) return onBoardSnap(next, raw, now, ctx); // §11.2 GPS

  if (next.name === 'EXITING') {
    // #25: a good fix near the exit or the walk leg.
    const leg = legAt(next);
    if (!leg || fix.accuracyM > cfg.EXIT_FIX_ACCURACY_M) return next;
    const nearExit = next.exit ? haversineM(raw, next.exit.location) <= cfg.EXIT_RADIUS_M : false;
    const geom = decodeGeom(leg.geometry);
    const nearLeg = nearestOnLine(geom, geom.proj.toXY(raw)).d <= cfg.EXIT_RADIUS_M;
    if (nearExit || nearLeg) return exitToWalk(next, now, ctx);
  }
  return next;
}

// ─────────────────────────── §8 Reroute (#7–#10) ───────────────────────────

/** #7: off-route held and the rate limit / back-off allows it → REROUTING with a new /walk. */
function maybeReroute(state: JourneyState, now: number, ctx: Ctx): JourneyState {
  if (state.name !== 'WALK' || state.offRoute?.off !== true) return state;
  if (now < nextRerouteAt(state.reroute, ctx.cfg)) return state;
  return startReroute(state, now, ctx, false);
}

/** WALK → REROUTING: `fetchWalk(from = smoothed position, to = leg target)` (§8.2). */
function startReroute(state: JourneyState, now: number, ctx: Ctx, manual: boolean): JourneyState {
  const from = currentPosition(state);
  const leg = legAt(state);
  if (!from || !leg || leg.mode !== 'WALK') return state;
  const prev = state.reroute ?? { failures: 0, count: 0 };
  let next = requestWalk(state, state.legIndex, from, walkTarget(state), ctx, true);
  const { failedAt: _f, ...rest } = prev;
  next = { ...next, name: 'REROUTING', reroute: { ...rest, lastAt: now, pendingSince: now, manual, count: prev.count + 1 } };
  if (!manual) ctx.alerts.push(makeAlert({ id: `offroute:${prev.count + 1}`, kind: 'off_route', legIndex: state.legIndex, data: { n: prev.count + 1 } }, now));
  return next;
}

/** O5: back on route before the answer → WALK on the old leg; the late answer is dropped. */
function cancelReroute(state: JourneyState, _now: number): JourneyState {
  const r = state.reroute ?? { failures: 0, count: 0 };
  const { pendingSince: _p, manual: _m, ...rest } = r;
  return deriveIfMissing({ ...dropWalkReq(state, state.legIndex), name: 'WALK', reroute: rest }, state.legIndex);
}

/** #10: /walk failed or timed out → WALK on the old leg, direct-bearing arrow, back-off. */
function failReroute(state: JourneyState, now: number, code: string, ctx: Ctx): JourneyState {
  const r = state.reroute ?? { failures: 0, count: 0 };
  const { pendingSince: _p, manual: _m, ...rest } = r;
  ctx.alerts.push(makeAlert({ id: `reroutefail:${now}`, kind: 'reroute_failed', legIndex: state.legIndex, data: { code } }, now));
  return deriveIfMissing({ ...dropWalkReq(state, state.legIndex), name: 'WALK', reroute: { ...rest, failures: r.failures + 1, failedAt: now } }, state.legIndex);
}

/**
 * §5.5 / ADR-008 third tier: a walk leg still without steps gets turns derived from its shape.
 * Used when its initial /walk failed, and when a reroute that superseded (aborted) that initial
 * request ends without a route (failed, timed out or cancelled), so the leg is never left bare.
 */
function deriveIfMissing(state: JourneyState, legIndex: number): JourneyState {
  const it = state.itinerary;
  const leg = it?.legs[legIndex];
  if (!it || !leg || leg.mode !== 'WALK' || (leg.steps && leg.steps.length)) return state;
  const points = decodePolyline(leg.geometry, 6);
  const end = legEnd(state, legIndex);
  const steps = points.length >= 2 ? deriveManeuvers(points, end) : straightLineManeuvers(leg.from.location, leg.to.location, end);
  const legs = it.legs.map((l, i) => (i === legIndex ? { ...l, steps } : l));
  return { ...state, itinerary: { ...it, legs }, derivedLegs: { ...state.derivedLegs, [String(legIndex)]: true } };
}

/** The P4 `Sin ruta nueva` state ends once back on route, REROUTE_FAILED_SHOW_S after the failure. */
function clearRerouteFailure(state: JourneyState, now: number, cfg: EngineConfig): JourneyState {
  const r = state.reroute;
  if (r?.failedAt === undefined || state.offRoute?.off === true || now - r.failedAt < cfg.REROUTE_FAILED_SHOW_S * 1000) return state;
  const { failedAt: _f, ...rest } = r;
  return { ...state, reroute: rest };
}

/**
 * A /walk answer for walk leg `legIndex` (#4 initial fetch, #9 reroute): geometry + adapted steps
 * replace the leg; that leg's maneuver stages start over; snapping restarts from the current
 * position. A reroute also re-times the leg from now (plan speed of the new route).
 */
function applyWalkRoute(state: JourneyState, legIndex: number, route: WalkRoute, source: DataSource | undefined, now: number, ctx: Ctx): JourneyState {
  const it = state.itinerary as Itinerary;
  const reroute = state.name === 'REROUTING' && state.legIndex === legIndex;
  // §9.2 step 3: the walk from the user to the chosen entrance also starts here, not at a station exit.
  const fromHere = reroute || (state.entranceWalk !== undefined && state.walkReq?.[String(legIndex)] === state.entranceWalk.req);
  const points = decodePolyline(route.geometry, 6);
  const steps = adaptWalkSteps(state, legIndex, route.steps, points, fromHere);
  const legs = it.legs.map((l, i) =>
    i === legIndex
      ? {
          ...l,
          geometry: route.geometry,
          steps,
          distanceM: route.distanceM,
          ...(fromHere ? { start: now, end: now + Math.max(1, Math.round(route.durationS)) * 1000 } : {}),
        }
      : l,
  );
  const derivedLegs = { ...state.derivedLegs };
  if (source === 'derived') derivedLegs[String(legIndex)] = true;
  else delete derivedLegs[String(legIndex)];
  // New steps: the maneuver stages of that leg start over (#9).
  const prefix = `m:${legIndex}:`;
  const announced = Object.fromEntries(Object.entries(state.announced).filter(([id]) => !id.startsWith(prefix)));
  let next: JourneyState = { ...dropWalkReq(state, legIndex), itinerary: { ...it, legs }, announced, derivedLegs };
  const egress = state.egressWalk;
  if (egress && egress.legIndex === legIndex && state.walkReq?.[String(legIndex)] === egress.req) next = { ...next, egressWalk: { ...egress, applied: true } };
  if (state.legIndex === legIndex && state.walk) {
    // Re-snap only from a fresh position on the new line (as on entering WALK): a stale one,
    // e.g. the last smoothed point before going underground, would stick the monotonic progress
    // anywhere on the leg (false arrival, or a reroute loop).
    const seeded = freshSnap(state, legs[legIndex], legIndex, now, ctx.cfg);
    next = { ...next, walk: seeded ?? initialProgress(legIndex), offRoute: undefined };
  }
  if (reroute) {
    const r = state.reroute ?? { failures: 0, count: 0 };
    const { pendingSince: _p, manual: _m, failedAt: _f, ...rest } = r;
    // §8.3 condition 2 (#11): the walk's planned duration is the one before its first reroute.
    const old = it.legs[legIndex];
    const planned = r.planned?.legIndex === legIndex ? r.planned : { legIndex, durationS: Math.max(0, Math.round((old.end - old.start) / 1000)) };
    // legStartedAt: the walk on the new geometry starts now (the dev mock walker follows it).
    next = { ...next, name: 'WALK', legStartedAt: now, reroute: { ...rest, failures: 0, planned } };
    const growthS = Math.round(route.durationS) - planned.durationS;
    if (legAt(next, legIndex + 1)?.mode === 'SUBWAY' && growthS > ctx.cfg.REPLAN_WALK_GROWTH_S && !replanLive(next, now, ctx.cfg) && !next.replanWanted) {
      // The detour makes the walk to the station > 5 min longer: another station or line may be better.
      next = { ...next, replanWanted: 'departure' };
    }
    ctx.effects.push({ type: 'persist' });
  }
  return next;
}

/** /walk failed (#10 for a reroute; for an initial fetch the §5.5 derived maneuvers, ADR-008 third tier). */
function handleWalkError(state: JourneyState, event: Extract<EngineEvent, { type: 'walkError' }>, ctx: Ctx): StepResult | JourneyState {
  const legIndex = walkReqLeg(state, event.requestId);
  const it = state.itinerary;
  if (legIndex === undefined || !it) return ignore(state, event);
  if (state.name === 'REROUTING' && state.legIndex === legIndex) return failReroute(state, event.now, event.code, ctx);
  return deriveIfMissing(dropWalkReq(state, legIndex), legIndex);
}

/** #8 menu Reroute in WALK: now (skips the 4 s hold) unless within REROUTE_MANUAL_MIN_S of the last one. */
function handleMenuReroute(state: JourneyState, event: EngineEvent, ctx: Ctx): StepResult | JourneyState {
  if (state.name !== 'WALK') return ignore(state, event);
  const wait = manualRerouteWaitS(state.reroute, event.now, ctx.cfg);
  if (wait > 0) {
    ctx.alerts.push(makeAlert({ id: `reroutewait:${event.now}`, kind: 'reroute_wait', legIndex: state.legIndex, data: { n: wait } }, event.now));
    return state;
  }
  const next = startReroute(state, event.now, ctx, true);
  return next === state ? ignore(state, event) : next;
}

/** §5.3 long press: re-show the current instruction (no state change). */
function handleRepeat(state: JourneyState, event: EngineEvent, ctx: Ctx): StepResult | JourneyState {
  if (state.name !== 'WALK' && state.name !== 'REROUTING' && state.name !== 'AT_STATION') return ignore(state, event);
  const leg = legAt(state);
  if (!leg || leg.mode !== 'WALK') return ignore(state, event);
  const model = legModel(leg, ctx.cfg);
  const mi = nextManeuverIndex(model.maneuvers, state.walk?.progressM ?? 0, ctx.cfg);
  const m = mi >= 0 ? model.maneuvers[mi] : undefined;
  ctx.alerts.push(makeAlert({ id: `repeat:${event.now}`, kind: 'repeat', legIndex: state.legIndex, ...(m ? { maneuverIndex: m.index } : {}) }, event.now));
  return state;
}

function exitToWalk(state: JourneyState, now: number, ctx: Ctx): JourneyState {
  ctx.effects.push({ type: 'stopRealtime' });
  const next = enterWalk(state, state.legIndex, now, ctx);
  ctx.effects.push({ type: 'persist' });
  return next;
}

function handleTick(state: JourneyState, now: number, ctx: Ctx): JourneyState {
  let next: JourneyState = { ...state, gps: gpsAfterTick(state.gps, now, ctx.cfg) };
  const heading = headingAfterTick(next.heading, now, ctx.cfg);
  if (heading !== next.heading) next = { ...next, ...(heading ? { heading } : {}) };
  switch (next.name) {
    case 'WALK': {
      // #12 on tick as well (e.g. a reroute shortened the leg).
      const leg = legAt(next);
      const nextLeg = legAt(next, next.legIndex + 1);
      if (leg && next.walk && nextLeg?.mode === 'SUBWAY') {
        const remaining = remainingOnLeg(decodeGeom(leg.geometry), next.walk.progressM);
        if (remaining <= ctx.cfg.APPROACH_M) return enterAtStation(next, next.legIndex, now, ctx);
      }
      // §8.2: still off route when the cooldown ends → request again (not while the GPS is lost).
      next = clearRerouteFailure(next, now, ctx.cfg);
      if (next.gps.state !== 'lost') return maybeReroute(next, now, ctx);
      return next;
    }
    case 'REROUTING': {
      // #10 timeout: back to WALK on the old leg; a late answer is dropped.
      const since = next.reroute?.pendingSince;
      if (since !== undefined && now - since >= ctx.cfg.REROUTE_TIMEOUT_S * 1000) return failReroute(next, now, 'TIMEOUT', ctx);
      return next;
    }
    case 'AT_STATION': {
      // #16 underground heuristic (§10.1): no click needed to reach S7.
      const by = undergroundBy(next, now, ctx.cfg);
      if (!by) return next;
      ctx.alerts.push(makeAlert({ id: `underground:${next.legIndex}`, kind: 'underground', legIndex: next.legIndex, data: { by } }, now));
      return enterWaiting(next, next.legIndex + 1, now, ctx, by);
    }
    case 'WAITING':
      if (next.target && targetDeparted(next.target, now, ctx.cfg)) return enterOnBoard(next, now, 'assumed', ctx); // #18
      return next;
    case 'ON_BOARD':
      return onBoardProgress(next, now, ctx);
    case 'TRANSFER': {
      // #24 (§12.3): transfer walk time × factor elapsed (at least TRANSFER_MIN_S); without a
      // walk leg the change time of the TransferInfo row stands in for it, else TRANSFER_DEFAULT_S.
      const walkS = transferTiming(next, now, ctx.cfg).walkS;
      const needS = Math.max(ctx.cfg.TRANSFER_MIN_S, walkS * ctx.cfg.TRANSFER_TIME_FACTOR);
      if (next.transferStartedAt !== undefined && now - next.transferStartedAt >= needS * 1000) return enterWaiting(next, next.legIndex, now, ctx);
      return next;
    }
    case 'EXITING':
      if (next.exitingStartedAt !== undefined && now - next.exitingStartedAt >= ctx.cfg.EXIT_TIMEOUT_S * 1000) return exitToWalk(next, now, ctx);
      return next;
    case 'PAUSED':
      // #30: no fresh fix within RESTORE_WAIT_S → reconcile without one (gps lost; underground states need none).
      if (next.paused && now - next.paused.since >= ctx.cfg.RESTORE_WAIT_S * 1000) return reconcile(next, now, ctx);
      return next;
    case 'ARRIVED': {
      const at = next.arrivedAt ?? now;
      if (now - at >= ctx.cfg.ARRIVED_IDLE_S * 1000) return leaveArrived(next, now, ctx); // #32
      if (now - at >= ctx.cfg.ARRIVED_GPS_OFF_S * 1000) next = setMode(next, 'off', ctx);
      return next;
    }
    default:
      return next;
  }
}

// ─────────────────────────── §16 Service alerts (#33) ───────────────────────────

/**
 * #33: every alert of `serviceAlerts` that touches a SUBWAY leg still ahead and was not announced
 * yet (or is now more severe) raises one `service_alert`, most severe first (so a P6 never pre-empts
 * the P2 of the same batch). A severe one proposes a re-plan (#11, `replanWanted = 'alert'`).
 * Active states only: in READY the alerts only flag the S3 options.
 */
function announceServiceAlerts(state: JourneyState, now: number, ctx: Ctx): JourneyState {
  if (!isActive(state.name) || !state.serviceAlerts?.length) return state;
  let next = state;
  for (const m of matchAlerts(next)) {
    if (!needsAnnouncement(next, m)) continue;
    const severity = m.alert.severity;
    next = { ...next, announced: { ...next.announced, [serviceAlertKey(m.alert.id)]: severity } };
    const major = severity === 'severe';
    ctx.alerts.push(
      makeAlert(
        { id: `svc:${m.alert.id}:${severity}`, kind: 'service_alert', legIndex: m.legIndex, data: { alertId: m.alert.id, severity, lines: m.lines.join(','), major: major ? 1 : 0 } },
        now,
      ),
    );
    if (major && !replanLive(next, now, ctx.cfg) && !next.replanWanted) next = { ...next, replanWanted: 'alert' };
  }
  return next;
}

function handleAlerts(state: JourneyState, event: Extract<EngineEvent, { type: 'alerts' }>, ctx: Ctx): JourneyState {
  const next: JourneyState = { ...state, serviceAlerts: event.alerts, serviceAlertsAt: event.fetchedAt ?? event.now };
  return announceServiceAlerts(next, event.now, ctx);
}

// ─────────────────────────── §8.3 Re-plan (#8b, #11) ───────────────────────────

/** A re-plan in flight, or options young enough to show (REPLAN_RESULT_MAX_AGE_S). */
export function replanLive(state: JourneyState, now: number, cfg: EngineConfig): boolean {
  const r = state.replan;
  if (!r) return false;
  if (r.status === 'pending') return true;
  return r.status === 'ready' && !!r.itineraries?.length && r.fetchedAt !== undefined && now - r.fetchedAt <= cfg.REPLAN_RESULT_MAX_AGE_S * 1000;
}

/**
 * Where a mid-journey /plan starts (#8b, hud-design §10): the current position (smoothed, else a
 * fix; either at most PLAN_FIX_CACHED_MAX_S old) while walking (S4 / S6 / S10; S6 and S10 fall
 * back to the station / exit, never to made-up coordinates); the station in WAITING / TRANSFER (`Re-plan from this station`); on board the next
 * stop, departing at its estimated time (`Re-plan from the next stop`).
 */
export function replanOrigin(state: JourneyState, now: number, cfg: EngineConfig): { from: LatLon; time: number } | undefined {
  const leg = legAt(state);
  switch (state.name) {
    case 'WAITING':
    case 'TRANSFER':
      return leg ? { from: leg.from.location, time: now } : undefined;
    case 'ON_BOARD': {
      const ride = state.ride;
      if (!leg || !ride) return undefined;
      const est = rideEstimate(ride, rideOffsets(leg), now, cfg);
      const stop = rideStops(leg)[est.nextIndex];
      return stop ? { from: stop.location, time: Math.max(now, est.est[est.nextIndex] ?? now) } : undefined;
    }
    default: {
      // The smoothed position only while it is as fresh as a cached planning fix: after a long GPS
      // loss (underground, an urban canyon) the station / exit below is the better origin.
      const smooth = state.smooth && now - state.smooth.at <= cfg.PLAN_FIX_CACHED_MAX_S * 1000 ? { lat: state.smooth.lat, lon: state.smooth.lon } : undefined;
      const here = smooth ?? planOrigin(state, now, cfg, true);
      if (here) return { from: here, time: now };
      if (state.name === 'AT_STATION') {
        const board = legAt(state, state.legIndex + 1);
        return board ? { from: board.from.location, time: now } : undefined;
      }
      if (state.name === 'EXITING') {
        const from = state.exit?.location ?? leg?.from.location;
        return from ? { from, time: now } : undefined;
      }
      return undefined;
    }
  }
}

/** Asks the /plan (`replan = pending`); automatic ones count toward REPLAN_MAX_PER_JOURNEY. */
function startReplan(state: JourneyState, now: number, ctx: Ctx, reason: 'menu' | 'departure' | 'alert', show: boolean): JourneyState {
  const origin = replanOrigin(state, now, ctx.cfg);
  const it = state.itinerary;
  const to = state.destination?.location ?? it?.legs[it.legs.length - 1]?.to.location;
  if (!origin || !to) return state;
  const requestId = (state.reqSeq ?? 0) + 1;
  ctx.effects.push({ type: 'fetchPlan', requestId, from: origin.from, to, time: origin.time });
  return {
    ...state,
    reqSeq: requestId,
    planRequestedAt: now,
    replan: { status: 'pending', req: requestId, reason, show, at: now },
    replanWanted: undefined,
    ...(reason !== 'menu' ? { replanCount: (state.replanCount ?? 0) + 1 } : {}),
  };
}

/**
 * #8b menu item 2 (S6–S10, or S4 with `replan`): opens the S3 re-plan list. Options in flight or
 * fresh are shown at once; otherwise a /plan from `replanOrigin`, unless one was asked less than
 * REPLAN_MIN_INTERVAL_S ago (then `reroute_wait`: `Recalculando en {n}s`).
 */
function handleMenuReplan(state: JourneyState, event: Extract<EngineEvent, { type: 'menu' }>, ctx: Ctx): StepResult | JourneyState {
  const now = event.now;
  const r = state.replan;
  if (r && replanLive(state, now, ctx.cfg)) return { ...state, replan: { ...r, show: true } };
  const since = state.planRequestedAt;
  const waitS = since === undefined ? 0 : Math.ceil(ctx.cfg.REPLAN_MIN_INTERVAL_S - (now - since) / 1000);
  if (waitS > 0) {
    ctx.alerts.push(makeAlert({ id: `replanwait:${now}`, kind: 'reroute_wait', legIndex: state.legIndex, data: { n: waitS } }, now));
    return state;
  }
  const next = startReplan(state, now, ctx, 'menu', true);
  return next === state ? ignore(state, event) : next;
}

/**
 * #11: a wanted automatic re-plan fires once REPLAN_MIN_INTERVAL_S since the last /plan allows,
 * at most REPLAN_MAX_PER_JOURNEY times (then only the menu asks). A lost departure only matters
 * on the way to the station (WALK / REROUTING / AT_STATION); an alert ahead in any active state.
 */
function maybeAutoReplan(state: JourneyState, now: number, ctx: Ctx): JourneyState {
  const wanted = state.replanWanted;
  if (!wanted || !isActive(state.name)) return state;
  const walking = state.name === 'WALK' || state.name === 'REROUTING' || state.name === 'AT_STATION';
  if (replanLive(state, now, ctx.cfg) || (state.replanCount ?? 0) >= ctx.cfg.REPLAN_MAX_PER_JOURNEY || (wanted === 'departure' && !walking)) {
    return { ...state, replanWanted: undefined };
  }
  if (state.planRequestedAt !== undefined && now - state.planRequestedAt < ctx.cfg.REPLAN_MIN_INTERVAL_S * 1000) return state;
  return startReplan(state, now, ctx, wanted, false);
}

/** The pending re-plan answered: options ready (`replan_ready`), or none / an error (`replan_failed`, the list closes). */
function handleReplanAnswer(state: JourneyState, event: Extract<EngineEvent, { type: 'planResult' | 'planError' }>, ctx: Ctx): JourneyState {
  const r = state.replan as NonNullable<JourneyState['replan']>;
  const now = event.now;
  const options = event.type === 'planResult' ? event.itineraries.slice(0, ctx.cfg.MAX_OPTIONS) : [];
  if (!options.length) {
    const code = event.type === 'planError' ? event.code : 'NO_ROUTES';
    ctx.alerts.push(makeAlert({ id: `replanfail:${now}`, kind: 'replan_failed', legIndex: state.legIndex, data: { code, show: r.show ? 1 : 0 } }, now));
    return { ...state, replan: { status: 'failed', reason: r.reason, show: false, at: r.at, fetchedAt: now } };
  }
  // The S3 re-plan list flags options with alerts on their lines: poll those lines too.
  ctx.effects.push({ type: 'pollAlerts', lines: linesOf(options) });
  ctx.alerts.push(makeAlert({ id: `replanready:${now}`, kind: 'replan_ready', legIndex: state.legIndex, data: { n: options.length, show: r.show ? 1 : 0, auto: r.reason === 'menu' ? 0 : 1 } }, now));
  // #11: options the user is not looking at (an automatic re-plan, or a list closed while loading)
  // are announced by the P2 `Otra ruta disponible · Menú: Recalcular` (hud-design S3, §11).
  if (!r.show) ctx.alerts.push(makeAlert({ id: `otherroute:replan:${now}`, kind: 'other_route', legIndex: state.legIndex, data: { replan: 1 } }, now));
  const source = event.type === 'planResult' ? (event.source ?? options[0].planner) : undefined;
  return { ...state, replan: { status: 'ready', reason: r.reason, show: r.show, at: r.at, fetchedAt: now, itineraries: options, ...(source ? { source } : {}) } };
}

/**
 * A re-plan option chosen on the S3 re-plan list: the old itinerary is dropped (every real-time
 * poll stopped, pending /walk ids forgotten so late answers are ignored, the saved journey
 * replaced by the `persist` of #4/#5) and the new one starts in its first state (S4 walk, S6 at a
 * station, S7 when it starts on a platform). The journey start time, its pace, the automatic
 * re-plan count and the service alerts already announced (dismissed ones stay dismissed) are kept.
 */
function switchItinerary(state: JourneyState, event: Extract<EngineEvent, { type: 'routeChosen' }>, ctx: Ctx): StepResult | JourneyState {
  const r = state.replan;
  if (!r || r.status !== 'ready' || !r.itineraries?.some((it) => it.id === event.itineraryId)) return ignore(state, event);
  ctx.effects.push({ type: 'stopRealtime' });
  const keep = Object.fromEntries(Object.entries(state.announced).filter(([k]) => k.startsWith('svc:')));
  const ready: JourneyState = {
    ...state,
    name: 'READY',
    options: r.itineraries,
    planFetchedAt: r.fetchedAt,
    ...(r.source ? { planSource: r.source } : {}),
    replan: undefined,
    replanWanted: undefined,
    ride: undefined,
    target: undefined,
    departure: undefined,
    walk: undefined,
    transferStartedAt: undefined,
    exitingStartedAt: undefined,
    nextTrainReq: undefined,
  };
  const out = handleRouteChosen(ready, { ...event, ...(event.prefs || !state.prefs ? {} : { prefs: state.prefs }) }, ctx);
  if ('state' in out) return ignore(state, event);
  return { ...out, announced: { ...keep, ...out.announced }, ...(state.startedAt !== undefined ? { startedAt: state.startedAt } : {}), ...(state.pace ? { pace: state.pace } : {}) };
}

function handleRouteChosen(state: JourneyState, event: Extract<EngineEvent, { type: 'routeChosen' }>, ctx: Ctx): StepResult | JourneyState {
  const chosen = state.options?.find((it) => it.id === event.itineraryId);
  if (!chosen || chosen.legs.length === 0) return ignore(state, event);
  const now = event.now;
  let next: JourneyState = {
    ...state,
    itinerary: chosen,
    options: undefined,
    startedAt: now,
    legIndex: 0,
    pace: undefined,
    announced: {},
    arrivals: {},
    entrance: undefined,
    exit: undefined,
    walkReq: undefined,
    offRoute: undefined,
    reroute: undefined,
    derivedLegs: undefined,
    entranceWalk: undefined,
    egressWalk: undefined,
    nearEntranceSince: undefined,
    undergroundSignAt: undefined,
    waitingBy: undefined,
    alightAssumed: undefined,
    prefs: event.prefs?.preferLift ? { preferLift: true } : undefined,
  };
  for (const stationId of stationIdsOf(chosen)) ctx.effects.push({ type: 'fetchStationData', stationId });
  ctx.effects.push({ type: 'pollAlerts', lines: linesOf([chosen]) });

  const first = chosen.legs[0];
  if (first.mode === 'SUBWAY') {
    // Starting on the platform (no walk leg): wait for the train.
    next = setMode({ ...next, legStartedAt: now }, 'medium', ctx);
    return enterWaiting(next, 0, now, ctx);
  }
  next = enterWalk(next, 0, now, ctx);
  const second = chosen.legs[1];
  if (second?.mode === 'SUBWAY' && next.walk) {
    const remaining = remainingOnLeg(decodeGeom(first.geometry), next.walk.progressM);
    if (remaining <= ctx.cfg.APPROACH_M) return enterAtStation(next, 0, now, ctx); // #5
  }
  ctx.effects.push({ type: 'persist' });
  return next; // #4
}

function handleConfirm(state: JourneyState, event: EngineEvent, ctx: Ctx): StepResult | JourneyState {
  const now = event.now;
  switch (state.name) {
    case 'AT_STATION':
      return enterWaiting(state, state.legIndex + 1, now, ctx); // #15
    case 'WAITING':
      return enterOnBoard(state, now, 'confirmed', ctx); // #17
    case 'ON_BOARD': {
      const leg = legAt(state);
      const ride = state.ride;
      if (!leg || !ride) return ignore(state, event);
      const offsets = rideOffsets(leg);
      const est = rideEstimate(ride, offsets, now, ctx.cfg);
      if (est.getOff || est.atAlight) return alight({ ...state, ride: { ...ride, getOffFired: true } }, now, ctx); // #22 / #23
      if (ride.resumeCheck) {
        // §18.3: "yes, that is the next stop" after a resume: the estimate stands, the ride is confirmed.
        const { resumeCheck: _r, ...rest } = ride;
        ctx.effects.push({ type: 'persist' });
        return { ...state, ride: { ...rest, boarded: 'confirmed' } };
      }
      if (ride.boarded === 'assumed') return { ...state, ride: { ...ride, boarded: 'confirmed' } };
      return onBoardProgress({ ...state, ride: reanchorNextStop(ride, offsets, now, ctx.cfg) }, now, ctx); // §11.2
    }
    case 'TRANSFER':
      if (state.alightAssumed) return { ...state, alightAssumed: undefined }; // A7: "Yes, I got off"
      return enterWaiting(state, state.legIndex, now, ctx); // #24
    case 'EXITING':
      if (state.alightAssumed) return { ...state, alightAssumed: undefined };
      return exitToWalk(state, now, ctx); // #25
    case 'WALK': {
      // A click within 50 m of the destination on the last leg confirms arrival (§15).
      const itinerary = state.itinerary;
      const fix = state.gps.lastGood;
      const leg = legAt(state);
      if (itinerary && leg && fix && state.legIndex === itinerary.legs.length - 1 && haversineM(fix, leg.to.location) <= 50) {
        return arrive(state, now, ctx);
      }
      return ignore(state, event);
    }
    case 'ARRIVED':
      return leaveArrived(state, now, ctx); // #32
    default:
      return ignore(state, event);
  }
}

function handleStationData(state: JourneyState, event: Extract<EngineEvent, { type: 'stationData' }>, ctx: Ctx): JourneyState {
  const prev = state.stations[event.stationId] ?? {};
  let next: JourneyState = {
    ...state,
    stations: {
      ...state.stations,
      [event.stationId]: {
        ...prev,
        ...(event.exits ? { exits: event.exits } : {}),
        ...(event.transfers ? { transfers: event.transfers } : {}),
      },
    },
  };
  // Data that arrives late still picks the door.
  if (next.name === 'AT_STATION' && !next.entrance) {
    next = { ...next, entrance: selectEntrance(next, next.legIndex, ctx.cfg) };
    next = entranceWalk(next, next.legIndex, event.now, ctx);
  }
  if (next.name === 'EXITING' && !next.exit) {
    // Late station data on S10: the exit, then the §13 step 5 egress /walk from it (as in `alight`).
    next = { ...next, exit: selectExit(next, next.legIndex, ctx.cfg) };
    next = requestEgress(next, next.legIndex, next.exit ?? null, ctx);
  }
  return next;
}

function handleArrivals(state: JourneyState, event: Extract<EngineEvent, { type: 'arrivals' | 'arrivalsError' }>, ctx: Ctx): JourneyState {
  const prev = state.arrivals[event.key];
  const entry =
    event.type === 'arrivals'
      ? { arrivals: event.arrivals, fetchedAt: event.now, ...(event.stale ? { stale: true as const } : {}) }
      : { arrivals: prev?.arrivals ?? [], fetchedAt: prev?.fetchedAt ?? event.now, stale: true, error: true };
  let next: JourneyState = { ...state, arrivals: { ...state.arrivals, [event.key]: entry } };
  if (state.nextTrainReq === event.key) {
    // The menu-3 one-shot fetch on S4 / S10 answered: repeat the banner with what it says.
    next = { ...next, nextTrainReq: undefined };
    const upcoming = upcomingSubway(next);
    const stillAsked = !['AT_STATION', 'WAITING', 'ON_BOARD', 'TRANSFER'].includes(next.name) && isActive(next.name);
    if (event.type === 'arrivals' && stillAsked && upcoming && realtimeKey(upcoming.index, upcoming.leg) === event.key) {
      const data = upcomingInfo(next, upcoming.index, upcoming.leg, event.now);
      ctx.alerts.push(makeAlert({ id: `next:${event.now}`, kind: 'next_train', legIndex: next.legIndex, data }, event.now));
    }
  }
  if (event.type !== 'arrivals') return next;
  if (next.name === 'ON_BOARD') return onBoardCorrection(next, event.key, event.arrivals, event.now, ctx);
  if (next.name !== 'WAITING') return next;
  const leg = legAt(next);
  if (!leg || realtimeKey(next.legIndex, leg) !== event.key) return next;
  const now = event.now;
  const target = next.target;
  if (!target || !target.realtime) {
    // WAITING with a scheduled target (or none: the scheduled train had already left): the first
    // answer picks the real train (§10.2). Only trains still to come (at ≥ now) are targeted.
    const t = targetFor(next.legIndex, leg, event.arrivals, now, now);
    if (t && (t.realtime || !target)) next = { ...next, target: { ...t, locked: true } };
  } else {
    // Locked realtime target (§10.2, §10.3): follow its new prediction; if it vanished before its
    // time, take the next train; if it vanished around its time, that is departure evidence. Only
    // an answer that still has real-time trains of this line and direction says anything about
    // it: `[]` means "no prediction" (api-contract §6), so it and a schedule-only answer keep the
    // target, and the schedule never replaces a real-time target.
    const live = matchingArrivals(event.arrivals, leg).filter((a) => a.realtime);
    const same = live.length ? findTrain(live, target.at) : undefined;
    if (!live.length) {
      // Keep the target: the tick still assumes boarding once it has left (#18).
    } else if (same) {
      if (same.at !== target.at) next = { ...next, target: { ...target, at: same.at } };
    } else if (now < target.at - 30_000) {
      const t = live.find((a) => a.at >= now);
      if (t) next = { ...next, target: { legIndex: next.legIndex, at: t.at, realtime: true, locked: true } };
    } else {
      const delayed = live.find((a) => a.at > target.at && a.at <= target.at + 120_000);
      if (delayed) next = { ...next, target: { ...target, at: delayed.at } };
      else return enterOnBoard(next, now, 'assumed', ctx); // #18: gone from a feed that covers the line, at its time
    }
  }
  if (next.target && targetDeparted(next.target, now, ctx.cfg)) return enterOnBoard(next, now, 'assumed', ctx);
  return next;
}

// ─────────────────────────── §18 Persistence and resume (#28–#31) ───────────────────────────

/** The newer of two fixes. */
function newer(a: AcceptedFix | undefined, b: AcceptedFix | undefined): AcceptedFix | undefined {
  if (!a) return b;
  if (!b) return a;
  return b.at > a.at ? b : a;
}

/**
 * #29 / #31 (cold start): a saved journey (resume.ts validates it) in IDLE. Stale (saved more than
 * RESUME_MAX_AGE_H ago, or its arrival + RESUME_GRACE_S is past) → stays IDLE, the key is
 * cleared and `route_ended` raised (S1 `Ruta terminada`). Otherwise PAUSED (S12 resuming): the
 * saved state's location mode is armed, station data and alerts are refetched, and the first
 * fresh fix or RESTORE_WAIT_S reconciles (#30). Invalid data is `ignored` (never thrown).
 */
function handleRestore(state: JourneyState, event: Extract<EngineEvent, { type: 'restore' }>, ctx: Ctx): StepResult {
  const now = event.now;
  if (state.name !== 'IDLE') return ignore(state, event);
  const parsed = parseSavedJourney(event.saved);
  if (!parsed.ok) return { ...ignore(state, event), ignored: `restore invalid (${parsed.reason})` };
  const reason = staleReason(parsed.saved, now, ctx.cfg);
  if (reason) {
    ctx.effects.push({ type: 'persist', cleared: true });
    ctx.alerts.push(makeAlert({ id: 'route_ended', kind: 'route_ended', data: { reason } }, now));
    return { state: { ...state, now }, effects: ctx.effects, alerts: ctx.alerts };
  }
  const j = parsed.saved.journey;
  const it = j.itinerary as Itinerary;
  let next: JourneyState = {
    ...j,
    name: 'PAUSED',
    now,
    paused: { from: j.name, since: now, cold: true },
    // What the shell has armed now (boot), not what was armed before the kill.
    locationMode: state.locationMode,
    reqSeq: Math.max(state.reqSeq ?? 0, j.reqSeq ?? 0),
    gps: { state: 'none', ...optionalFix('lastGood', newer(state.gps.lastGood, j.gps.lastGood)), ...optionalFix('last', newer(state.gps.last, j.gps.last)) },
  };
  next = setMode(next, locationModeFor(j.name), ctx);
  for (const stationId of stationIdsOf(it)) if (!next.stations[stationId]?.exits) ctx.effects.push({ type: 'fetchStationData', stationId });
  return { state: next, effects: ctx.effects, alerts: ctx.alerts };
}

function optionalFix(key: 'lastGood' | 'last', f: AcceptedFix | undefined): Partial<JourneyState['gps']> {
  return f ? { [key]: f } : {};
}

/**
 * #30 (§18.3): PAUSED → the reconciled state, after the first fresh good fix or RESTORE_WAIT_S.
 * `fresh` = a good fix at most FIX_MAX_AGE_S old (the one that ended PAUSED); without one every
 * state stays as saved with the GPS lost (underground states never need one).
 */
function reconcile(state: JourneyState, now: number, ctx: Ctx): JourneyState {
  const paused = state.paused;
  const it = state.itinerary;
  if (!paused || !it || !isActive(paused.from)) return endJourney({ ...state, paused: undefined }, now, ctx);
  const cfg = ctx.cfg;
  const lg = state.gps.lastGood;
  const fresh = lg && now - lg.at <= cfg.FIX_MAX_AGE_S * 1000 ? lg : undefined;
  const from = paused.from;
  let next: JourneyState = { ...state, name: from, paused: undefined };
  switch (from) {
    case 'WALK':
    case 'REROUTING':
      next = reconcileWalk(next, fresh, now, ctx);
      break;
    case 'AT_STATION':
      next = reconcileApproach(next, fresh, now, ctx);
      break;
    case 'WAITING':
    case 'TRANSFER':
      next = reconcilePlatform(next, now, ctx);
      break;
    case 'ON_BOARD':
      next = reconcileRide(next, fresh, now, ctx);
      break;
    case 'EXITING':
      next = reconcileExit(next, fresh, now, ctx);
      break;
    default:
      break;
  }
  if (!hasJourney(next.name)) return next; // the ride was over and nothing followed (ARRIVED)
  const check = (next.name === 'ON_BOARD' && next.ride?.resumeCheck) || next.alightAssumed ? 1 : 0;
  ctx.alerts.push(makeAlert({ id: `resumed:${now}`, kind: 'resumed', legIndex: next.legIndex, data: { from, cold: paused.cold ? 1 : 0, fix: fresh ? 1 : 0, check } }, now));
  ctx.effects.push({ type: 'pollAlerts', lines: linesOf([it]) }, { type: 'persist' });
  return announceServiceAlerts(next, now, ctx);
}

/** The snapped progress on `leg` from a fix, if the fix lies on it (within the off-route threshold). */
function snapOnLeg(leg: Leg, f: AcceptedFix, walkIndex: number, cfg: EngineConfig) {
  const snap = initialSnap(leg, { lat: f.lat, lon: f.lon }, walkIndex);
  return { snap, onRoute: snap.crossTrackM <= offRouteThreshold(f.accuracyM, cfg) };
}

/**
 * WALK / REROUTING: a fresh fix on the leg re-snaps (from anywhere on it: the user may have
 * walked on, or back, while the app was down); off the leg → reroute at once (the 4 s hold is
 * bypassed once, #7); within APPROACH_M of the entrance → AT_STATION (#12). A reroute that was in
 * flight across a gap ends like O5 (the old leg is kept). No fix: the saved progress stands.
 */
function reconcileWalk(state: JourneyState, fresh: AcceptedFix | undefined, now: number, ctx: Ctx): JourneyState {
  const cfg = ctx.cfg;
  const i = state.legIndex;
  let s: JourneyState = state.reroute?.pendingSince !== undefined ? cancelReroute(state, now) : { ...state, name: 'WALK' };
  s = { ...s, offRoute: undefined };
  s = setMode(s, 'high', ctx);
  const leg = legAt(s);
  if (!leg || leg.mode !== 'WALK') return s;
  if (!(leg.steps && leg.steps.length) && s.walkReq?.[String(i)] === undefined) {
    const prev = legAt(s, i - 1);
    const from = prev?.mode === 'SUBWAY' ? (s.exit?.location ?? leg.from.location) : leg.from.location;
    s = requestWalk(s, i, from, walkTarget(s, i), ctx);
  }
  if (fresh) {
    const { snap, onRoute } = snapOnLeg(leg, fresh, i, cfg);
    if (onRoute) s = { ...s, walk: snap };
    else if (!offRouteSuppressed({ lat: fresh.lat, lon: fresh.lon }, s.itinerary?.legs ?? [], i, cfg)) return startReroute(s, now, ctx, false);
  }
  const nextLeg = legAt(s, i + 1);
  if (nextLeg?.mode === 'SUBWAY' && s.walk && remainingOnLeg(decodeGeom(leg.geometry), s.walk.progressM) <= cfg.APPROACH_M) {
    return enterAtStation(s, i, now, ctx); // #12
  }
  return s;
}

/**
 * AT_STATION: stay; the next reachable train is tracked afresh (§14) and the station polled now.
 * A §9.2 /walk to a distant chosen entrance that was still pending at the save was dropped
 * (resume.ts) and is asked again here, from the re-snapped (or last known) position.
 */
function reconcileApproach(state: JourneyState, fresh: AcceptedFix | undefined, now: number, ctx: Ctx): JourneyState {
  const i = state.legIndex;
  let s: JourneyState = { ...state, target: undefined, departure: undefined, nearEntranceSince: undefined, undergroundSignAt: undefined };
  const leg = legAt(s);
  if (fresh && leg?.mode === 'WALK') {
    const { snap, onRoute } = snapOnLeg(leg, fresh, i, ctx.cfg);
    if (onRoute) s = { ...s, walk: { ...snap, turnAround: false } };
  }
  s = entranceWalk(s, i, now, ctx);
  s = setMode(s, 'station', ctx);
  const board = legAt(s, i + 1);
  if (board?.mode === 'SUBWAY') {
    ctx.effects.push({ type: 'startRealtime', key: realtimeKey(i + 1, board), station: realtimeStation(board), line: board.line ?? '', legIndex: i + 1, everyS: ctx.cfg.REALTIME_POLL_S });
  }
  return s;
}

/**
 * WAITING / TRANSFER: stay; the station is polled now. WAITING keeps its locked train if it is
 * still to come, else locks the next one the schedule knows (the first real-time answer replaces
 * it, §10.2); TRANSFER tracks the next reachable one afresh. The TRANSFER timer (#24) keeps running.
 */
function reconcilePlatform(state: JourneyState, now: number, ctx: Ctx): JourneyState {
  const i = state.legIndex;
  const leg = legAt(state);
  if (!leg || leg.mode !== 'SUBWAY') return state;
  let s: JourneyState = { ...state, departure: undefined };
  if (s.name === 'WAITING') {
    const kept = s.target && s.target.legIndex === i && s.target.at >= now ? s.target : undefined;
    const found = kept ?? targetFor(i, leg, undefined, now, now);
    s = { ...s, target: found ? { ...found, locked: true } : undefined };
  } else {
    s = { ...s, target: undefined };
  }
  s = setMode(s, 'medium', ctx);
  ctx.effects.push({ type: 'startRealtime', key: realtimeKey(i, leg), station: realtimeStation(leg), line: leg.line ?? '', legIndex: i, everyS: ctx.cfg.REALTIME_POLL_S });
  return s;
}

/**
 * ON_BOARD: the timeline runs on to `now` (the sparse on-board poll corrects it, §11.2). Long
 * over (now > estimated arrival + RESUME_RIDE_OVER_S) → TRANSFER / EXITING flagged
 * `alightAssumed` (`¿Ya bajaste? Clic: sí`); otherwise S8 with the estimate marked and the stop
 * to confirm (`resumeCheck`). A fresh fix near a stop ahead re-anchors it as usual.
 */
function reconcileRide(state: JourneyState, fresh: AcceptedFix | undefined, now: number, ctx: Ctx): JourneyState {
  const leg = legAt(state);
  const ride = state.ride;
  if (!leg || !ride) return state;
  const est = rideEstimate(ride, rideOffsets(leg), now, ctx.cfg);
  if (now > est.est[est.n] + ctx.cfg.RESUME_RIDE_OVER_S * 1000) return alight({ ...state, ride: { ...ride, getOffFired: true } }, now, ctx, true);
  let s: JourneyState = { ...state, ride: { ...ride, resumeCheck: true } };
  s = setMode(s, 'medium', ctx);
  const snapped = fresh ? onBoardSnap(s, { lat: fresh.lat, lon: fresh.lon }, now, ctx) : s;
  return snapped === s ? onBoardProgress(s, now, ctx) : snapped;
}

/** EXITING: a fresh accurate fix near the exit or the walk leg → WALK (#25); else stay (EXIT_TIMEOUT_S still runs). */
function reconcileExit(state: JourneyState, fresh: AcceptedFix | undefined, now: number, ctx: Ctx): JourneyState {
  const cfg = ctx.cfg;
  const i = state.legIndex;
  let s = setMode(state, 'high', ctx);
  if (!s.exit) s = { ...s, exit: selectExit(s, i, cfg) };
  const leg = legAt(s);
  if (fresh && leg && fresh.accuracyM <= cfg.EXIT_FIX_ACCURACY_M) {
    const p = { lat: fresh.lat, lon: fresh.lon };
    const nearExit = s.exit ? haversineM(p, s.exit.location) <= cfg.EXIT_RADIUS_M : false;
    const geom = decodeGeom(leg.geometry);
    if (nearExit || nearestOnLine(geom, geom.proj.toXY(p)).d <= cfg.EXIT_RADIUS_M) return exitToWalk(s, now, ctx);
  }
  return requestEgress(s, i, s.exit ?? null, ctx);
}

/**
 * §18.3 / #28: after a suspension gap (`paused.cold = false`) the HUD keeps the paused state's
 * screen and its footer action (S8 `Clic: ya bajé`, S7 boarding, S6 "at the entrance", S9…).
 * A user action there must not be lost: the engine reconciles now (as RESTORE_WAIT_S would, with
 * the last fix it has) and applies the action to the reconciled state. End route (menu 5) needs no
 * reconciliation; a cold PAUSED (S12 resuming card) keeps ignoring actions (feedback only).
 */
function settleThenApply(state: JourneyState, event: EngineEvent, cfg: EngineConfig): StepResult | null {
  if (state.name !== 'PAUSED' || !state.paused || state.paused.cold) return null;
  if (!(event.type === 'confirm' || event.type === 'repeat' || (event.type === 'menu' && event.itemID !== 5))) return null;
  const ctx: Ctx = { cfg, effects: [], alerts: [] };
  const settled = reconcile({ ...state, now: event.now }, event.now, ctx);
  // The journey was over (ARRIVED, or ended): show that, the click is not applied to it.
  if (!isActive(settled.name)) return { state: settled, effects: ctx.effects, alerts: ctx.alerts };
  const applied = step(settled, event, cfg);
  if (applied.ignored) return ignore(state, event);
  return { state: applied.state, effects: [...ctx.effects, ...applied.effects], alerts: [...ctx.alerts, ...applied.alerts] };
}

/** Applies one event. Never mutates `state`. */
export function step(state: JourneyState, event: EngineEvent, cfg: EngineConfig = DEFAULT_CONFIG): StepResult {
  const settled = settleThenApply(state, event, cfg);
  if (settled) return settled;
  const ctx: Ctx = { cfg, effects: [], alerts: [] };
  const now = event.now;
  const base: JourneyState = { ...state, now };
  let out: StepResult | JourneyState;

  switch (event.type) {
    case 'tick':
      out = handleTick(base, now, ctx);
      break;
    case 'fix':
      out = handleFix(base, event, ctx);
      break;
    case 'destinationSelected': {
      if (state.name !== 'IDLE') return ignore(state, event);
      const planFrom = planOrigin(state, now, cfg, event.useCached === true);
      if (!planFrom) {
        const why = state.gps.last || state.gps.lastGood ? 'with a stale fix' : 'without a fix';
        return { ...ignore(state, event), ignored: `destinationSelected ${why}` };
      }
      const requestId = (state.reqSeq ?? 0) + 1;
      ctx.effects.push({ type: 'fetchPlan', requestId, from: planFrom, to: event.place.location, time: now });
      out = setMode(
        { ...base, name: 'PLANNING', destination: event.place, planFrom, planRequestedAt: now, options: undefined, reqSeq: requestId, planReq: requestId },
        'oneShot',
        ctx,
      ); // #1
      break;
    }
    case 'planResult': {
      // A mid-journey re-plan (#8b, #11): only the answer to its pending request.
      if (hasJourney(state.name) && state.replan?.status === 'pending' && event.requestId === state.replan.req) {
        out = handleReplanAnswer(base, event, ctx);
        break;
      }
      // Only the answer to the pending request: a late answer to a cancelled plan is dropped.
      if (state.name !== 'PLANNING' || event.requestId !== state.planReq) return ignore(state, event);
      const options = event.itineraries.slice(0, cfg.MAX_OPTIONS);
      if (options.length === 0) {
        ctx.alerts.push(makeAlert({ id: 'plan_failed', kind: 'plan_failed', data: { code: 'NO_ROUTES' } }, now)); // #3
        out = { ...clearedJourney(base, now), name: 'IDLE', lastError: 'NO_ROUTES' };
        break;
      }
      ctx.effects.push({ type: 'pollAlerts', lines: linesOf(options) });
      out = { ...base, name: 'READY', options, planFetchedAt: now, planSource: event.source ?? options[0].planner, lastError: undefined, planReq: undefined }; // #2
      break;
    }
    case 'planError':
      if (hasJourney(state.name) && state.replan?.status === 'pending' && event.requestId === state.replan.req) {
        out = handleReplanAnswer(base, event, ctx);
        break;
      }
      if (state.name !== 'PLANNING' || event.requestId !== state.planReq) return ignore(state, event);
      ctx.alerts.push(makeAlert({ id: 'plan_failed', kind: 'plan_failed', data: { code: event.code } }, now)); // #3
      out = { ...clearedJourney(base, now), lastError: event.code };
      break;
    case 'routeChosen':
      if (state.name === 'READY') out = handleRouteChosen(base, event, ctx);
      else if (isActive(state.name) && state.replan?.show) out = switchItinerary(base, event, ctx); // S3 re-plan list
      else return ignore(state, event);
      if (!('state' in out)) out = announceServiceAlerts(out, now, ctx);
      break;
    case 'back':
      if (hasJourney(state.name) && state.replan?.show) {
        // Double-tap on the S3 re-plan list: keep the current route. Options stay for menu item 2;
        // a /plan still in flight is dropped (its late answer is ignored).
        const r = state.replan;
        out = { ...base, replan: r.status === 'ready' ? { ...r, show: false } : undefined };
        break;
      }
      if (state.name === 'PLANNING' || state.name === 'READY') {
        out = clearedJourney(base, now); // #6
        break;
      }
      if (state.name === 'ARRIVED') {
        out = leaveArrived(base, now, ctx); // #32
        break;
      }
      return ignore(state, event);
    case 'confirm':
      out = handleConfirm(base, event, ctx);
      break;
    case 'menu':
      if (event.itemID === 5 && hasJourney(state.name)) {
        out = endJourney(base, now, ctx); // #27
        break;
      }
      if (event.itemID === 3 && isActive(state.name)) {
        out = handleNextTrain(base, now, ctx); // #19, #19b, #20
        break;
      }
      if (event.itemID === 2 && isActive(state.name)) {
        // #8 walk reroute in S4; with `replan` (a P2 `Menú: Recalcular` up, or options pending /
        // ready) and on S6–S10 the #8b re-plan list.
        if ((state.name === 'WALK' || state.name === 'REROUTING') && !event.replan) {
          if (state.name !== 'WALK') return ignore(state, event);
          out = handleMenuReroute(base, event, ctx);
        } else out = handleMenuReplan(base, event, ctx);
        break;
      }
      return ignore(state, event);
    case 'stationData':
      out = handleStationData(base, event, ctx);
      break;
    case 'arrivals':
    case 'arrivalsError':
      out = handleArrivals(base, event, ctx);
      break;
    case 'alerts':
      out = handleAlerts(base, event, ctx); // #33
      break;
    case 'walkResult': {
      // #4 initial /walk for a leg without steps, #9 reroute: only the answer to the pending
      // request for that leg (not one from an earlier itinerary or a cancelled reroute).
      const it = state.itinerary;
      const leg = it?.legs[event.legIndex];
      if (!it || !leg || leg.mode !== 'WALK' || state.walkReq?.[String(event.legIndex)] !== event.requestId) return ignore(state, event);
      out = applyWalkRoute(base, event.legIndex, event.route, event.source, now, ctx);
      break;
    }
    case 'walkError':
      out = handleWalkError(base, event, ctx);
      break;
    case 'compass':
      if (!isActive(state.name)) return ignore(state, event);
      out = { ...base, heading: headingFromCompass(base.heading, event.headingDeg, event.accuracyDeg, now, cfg) };
      break;
    case 'repeat':
      out = handleRepeat(base, event, ctx);
      break;
    case 'restore':
      return handleRestore(state, event, ctx);
    case 'resumeGap':
      // #28: a suspension gap (no tick for > SUSPEND_GAP_S) while a journey runs: PAUSED (the same
      // screen stays up), location re-armed; the first fresh fix or RESTORE_WAIT_S reconciles.
      if (!isActive(state.name) || event.gapMs <= cfg.SUSPEND_GAP_S * 1000) return ignore(state, event);
      ctx.effects.push({ type: 'rearmLocation' });
      out = { ...base, name: 'PAUSED', paused: { from: state.name, since: now, cold: false } };
      break;
    default:
      return ignore(state, event);
  }

  // A rejected event leaves the original state untouched (not even `now`).
  if ('state' in out) return out.ignored ? ignore(state, event) : out;
  // §14: every tick advances the departure status; a new arrivals answer re-tracks the train.
  if (event.type === 'tick') out = trackDeparture(out, now, ctx, true);
  else if (event.type === 'arrivals' || event.type === 'arrivalsError') out = trackDeparture(out, now, ctx, false);
  // #11: a wanted automatic re-plan goes out as soon as the rate limit allows.
  out = maybeAutoReplan(out, now, ctx);
  out = closeReplanList(state, out, ctx);
  return { state: out, effects: ctx.effects, alerts: ctx.alerts };
}

/**
 * The S3 re-plan list is a card over the navigation screen, which shows no banners (hud-design
 * §11): a state change (S8 → S9 / S10, S4 → S6, ARRIVED…) or the P1 get-off alert closes it so the
 * new screen and its banner are seen. Ready options stay for menu item 2 and a /plan in flight
 * keeps going (`show: false`; its answer is then announced by the P2 `Otra ruta disponible`).
 * PAUSED (same screen, suspended) and WALK ↔ REROUTING (both S4) are not a change.
 */
function closeReplanList(prev: JourneyState, out: JourneyState, ctx: Ctx): JourneyState {
  const r = out.replan;
  if (!r?.show) return out;
  const screen = (n: JourneyState['name']) => (n === 'REROUTING' ? 'WALK' : n);
  const changed = screen(out.name) !== screen(prev.name) && out.name !== 'PAUSED' && prev.name !== 'PAUSED';
  const getOff = ctx.alerts.some((a) => a.kind === 'get_off_next');
  if (!changed && !getOff) return out;
  return { ...out, replan: { ...r, show: false } };
}

/** Runs a list of events from a state (replay harness, tests). */
export function replay(state: JourneyState, events: readonly EngineEvent[], cfg: EngineConfig = DEFAULT_CONFIG): JourneyState {
  return events.reduce((s, e) => step(s, e, cfg).state, state);
}
