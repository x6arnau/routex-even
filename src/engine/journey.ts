// Journey state machine (navigation-engine §2): step(state, event) → { state, effects, alerts }.
// Pure: no SDK, DOM, network, storage or wall clock; every event carries `now`.
//
// Implemented transitions (§2.3): #1–7, 8 (menu Reroute), 9, 10, 12, 13, 15, 17, 18, 19, 19b,
// 20, 21 (get-off alert), 22–25, 27, 32, plus the §14 departure status (only just / run /
// missed, hysteresis, silent retarget) in WALK / REROUTING (to a station), AT_STATION and
// TRANSFER, the §3.2 smoothing, §4.2 turn-around, §5.5 derived maneuvers, §6 heading and the §8
// off-route / reroute rules (offroute.ts). Everything else is reported as `ignored` with the
// state unchanged (testing J3). Re-plan (#8b, #11) and restore arrive in later slices.
//
// Leg index convention: WALK / AT_STATION / EXITING point at the walk leg being walked (or about
// to be walked, in EXITING); WAITING / ON_BOARD / TRANSFER point at the SUBWAY leg being waited
// for or ridden (in TRANSFER: the next SUBWAY leg; the in-station walk leg, if any, is the one
// before it).
import { pickEntrance, pickExit } from '../../shared/exits';
import { deriveManeuvers, normalizeManeuvers, straightLineManeuvers, type DerivedEnd } from '../../shared/maneuvers';
import { decodePolyline } from '../../shared/polyline';
import type { Agency, Arrival, DataSource, Itinerary, LatLon, Leg, Maneuver, StationExit, StopRef, TransferInfo, WalkRoute } from '../../shared/types';
import type { ScreenId } from '../glasses/types';
import { advanceStage, makeAlert, raiseOnce } from './alerts';
import { DEFAULT_CONFIG, type EngineConfig } from './config';
import { bearingAt, decodeGeom, haversineM, nearestOnLine } from './geo';
import { headingAfterTick, headingFromCompass, headingFromFix } from './heading';
import { manualRerouteWaitS, nextRerouteAt, offRouteSuppressed, offRouteThreshold, updateOffRoute } from './offroute';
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

/** §9.2 (simplified): `Leg.entrance`, else the access nearest the walk route end within ENTRANCE_MATCH_M, else the access nearest the user. */
export function selectEntrance(state: JourneyState, walkIndex: number, cfg: EngineConfig): StationExit | null {
  const walk = legAt(state, walkIndex);
  const board = legAt(state, walkIndex + 1);
  if (!walk || !board) return null;
  if (board.entrance) return board.entrance;
  const exits = board.from.stationId ? state.stations[board.from.stationId]?.exits : undefined;
  if (!exits?.length) return null;
  const user = state.gps.last ? { lat: state.gps.last.lat, lon: state.gps.last.lon } : walk.from.location;
  // shared/exits.ts: the same rule the Worker applies when the planner names no entrance.
  return pickEntrance(decodeGeom(walk.geometry).points, exits, { matchM: cfg.ENTRANCE_MATCH_M, user }) ?? null;
}

/** §13: `Leg.exit`, else the access nearest the point EXIT_LOOKAHEAD_M along the next walk leg (ties → closer to the destination, then id). */
export function selectExit(state: JourneyState, walkIndex: number, cfg: EngineConfig): StationExit | null {
  const walk = legAt(state, walkIndex);
  const ride = legAt(state, walkIndex - 1);
  if (!walk || !ride) return null;
  if (ride.exit) return ride.exit;
  const exits = ride.to.stationId ? state.stations[ride.to.stationId]?.exits : undefined;
  if (!exits?.length) return null;
  return pickExit(decodeGeom(walk.geometry).points, exits, { lookaheadM: cfg.EXIT_LOOKAHEAD_M, tieM: cfg.EXIT_TIE_M, dest: walk.to.location }) ?? null;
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
  };
  next = { ...next, entrance: selectEntrance(next, walkIndex, ctx.cfg) };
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
  next = setMode(raised.state, 'high', ctx);
  ctx.effects.push({ type: 'persist' });
  return next;
}

function enterWaiting(state: JourneyState, subwayIndex: number, now: number, ctx: Ctx): JourneyState {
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
    ride: { legIndex: state.legIndex, t0, deltaMs: 0, boarded, boardedAt: now, getOffFired: false, getReadyFired: false },
  };
  next = setMode(next, 'medium', ctx);
  ctx.effects.push({ type: 'persist' });
  return onBoardProgress(next, now, ctx);
}

/** Alighting stop reached: TRANSFER (#22) or EXITING (#23), or ARRIVED when nothing follows. */
function alight(state: JourneyState, now: number, ctx: Ctx): JourneyState {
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
    let s: JourneyState = { ...raised.state, name: 'TRANSFER', legIndex: nextSubway, legStartedAt: now, transferStartedAt: now, ride: undefined, target: undefined, departure: undefined };
    s = setMode(s, 'medium', ctx);
    ctx.effects.push({ type: 'persist' });
    return s;
  }
  // Street walk follows: EXITING (#23). The exit is chosen now (station data was prefetched).
  const walkIndex = i + 1;
  ctx.effects.push({ type: 'stopRealtime' });
  let s: JourneyState = { ...state, name: 'EXITING', legIndex: walkIndex, legStartedAt: now, exitingStartedAt: now, ride: undefined, target: undefined };
  s = { ...s, exit: selectExit(s, walkIndex, ctx.cfg) };
  if (!(next.steps && next.steps.length)) {
    s = requestWalk(s, walkIndex, s.exit?.location ?? next.from.location, walkTarget(s, walkIndex), ctx);
  }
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

/** ON_BOARD per tick / click: get-ready and get-off alerts (#21) and auto-alight (#22/#23). */
function onBoardProgress(state: JourneyState, now: number, ctx: Ctx): JourneyState {
  const leg = legAt(state);
  const ride = state.ride;
  if (!leg || !ride) return state;
  const offsets = rideOffsets(leg);
  const est = rideEstimate(ride, offsets, now, ctx.cfg);
  let next = state;
  if (!ride.getReadyFired && est.n > ctx.cfg.GET_READY_STOPS && est.stopsRemaining === ctx.cfg.GET_READY_STOPS) {
    const raised = raiseOnce(next, { id: `getready:${state.legIndex}`, kind: 'get_ready', legIndex: state.legIndex, data: { stops: ctx.cfg.GET_READY_STOPS } }, now);
    if (raised.alert) ctx.alerts.push(raised.alert);
    next = { ...raised.state, ride: { ...ride, getReadyFired: true } };
  }
  if (est.getOff && !(next.ride?.getOffFired ?? false)) {
    const raised = raiseOnce(next, { id: `getoff:${state.legIndex}`, kind: 'get_off_next', legIndex: state.legIndex }, now);
    if (raised.alert) ctx.alerts.push(raised.alert);
    next = { ...raised.state, ride: { ...(next.ride ?? ride), getOffFired: true } };
  }
  if (now >= est.alightDeadline) return alight(next, now, ctx);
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
  return state.stations[from.to.stationId]?.transfers?.find((t) => t.fromLine === from.line && t.toLine === leg.line);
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
  const walkS = walk ? (walk.end - walk.start) / 1000 : (info?.minTransferS ?? cfg.TRANSFER_MIN_S);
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

/** On board: the sparse poll of the next station ahead nudges δ (§11.2; slice 6 completes it). */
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

function handleFix(state: JourneyState, event: Extract<EngineEvent, { type: 'fix' }>, ctx: Ctx): JourneyState {
  const cfg = ctx.cfg;
  const now = event.now;
  const verdict = acceptFix(event.fix, state.gps, now, cfg);
  let next: JourneyState = { ...state, gps: verdict.gps };
  if (verdict.quality === 'rejected') return next;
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
    if (next.name === 'AT_STATION' && remaining > cfg.APPROACH_EXIT_M) {
      // #14 (cheap and symmetric to #12): left the station area.
      if (nextLeg) ctx.effects.push({ type: 'stopRealtime', key: realtimeKey(next.legIndex + 1, nextLeg) });
      return { ...next, name: 'WALK', offRoute: undefined };
    }
    if (next.name === 'REROUTING' && wasOff && next.offRoute?.off === false && next.reroute?.manual !== true) {
      return cancelReroute(next, now); // O5: back on route before the new route came
    }
    if (next.name === 'WALK') return maybeReroute(next, now, ctx); // #7
    return next;
  }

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
  const points = decodePolyline(route.geometry, 6);
  const steps = adaptWalkSteps(state, legIndex, route.steps, points, reroute);
  const legs = it.legs.map((l, i) =>
    i === legIndex
      ? {
          ...l,
          geometry: route.geometry,
          steps,
          distanceM: route.distanceM,
          ...(reroute ? { start: now, end: now + Math.max(1, Math.round(route.durationS)) * 1000 } : {}),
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
    // legStartedAt: the walk on the new geometry starts now (the dev mock walker follows it).
    next = { ...next, name: 'WALK', legStartedAt: now, reroute: { ...rest, failures: 0 } };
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
    case 'WAITING':
      if (next.target && targetDeparted(next.target, now, ctx.cfg)) return enterOnBoard(next, now, 'assumed', ctx); // #18
      return next;
    case 'ON_BOARD':
      return onBoardProgress(next, now, ctx);
    case 'TRANSFER': {
      // #24: transfer walk time × factor elapsed (at least TRANSFER_MIN_S).
      const walk = legAt(next, next.legIndex - 1);
      const walkS = walk?.mode === 'WALK' ? (walk.end - walk.start) / 1000 : 0;
      const needS = Math.max(ctx.cfg.TRANSFER_MIN_S, walkS * ctx.cfg.TRANSFER_TIME_FACTOR);
      if (next.transferStartedAt !== undefined && now - next.transferStartedAt >= needS * 1000) return enterWaiting(next, next.legIndex, now, ctx);
      return next;
    }
    case 'EXITING':
      if (next.exitingStartedAt !== undefined && now - next.exitingStartedAt >= ctx.cfg.EXIT_TIMEOUT_S * 1000) return exitToWalk(next, now, ctx);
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
      if (ride.boarded === 'assumed') return { ...state, ride: { ...ride, boarded: 'confirmed' } };
      return onBoardProgress({ ...state, ride: reanchorNextStop(ride, offsets, now, ctx.cfg) }, now, ctx); // §11.2
    }
    case 'TRANSFER':
      return enterWaiting(state, state.legIndex, now, ctx); // #24
    case 'EXITING':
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
  if (next.name === 'AT_STATION' && !next.entrance) next = { ...next, entrance: selectEntrance(next, next.legIndex, ctx.cfg) };
  if (next.name === 'EXITING' && !next.exit) next = { ...next, exit: selectExit(next, next.legIndex, ctx.cfg) };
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

/** Applies one event. Never mutates `state`. */
export function step(state: JourneyState, event: EngineEvent, cfg: EngineConfig = DEFAULT_CONFIG): StepResult {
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
      if (state.name !== 'PLANNING' || event.requestId !== state.planReq) return ignore(state, event);
      ctx.alerts.push(makeAlert({ id: 'plan_failed', kind: 'plan_failed', data: { code: event.code } }, now)); // #3
      out = { ...clearedJourney(base, now), lastError: event.code };
      break;
    case 'routeChosen':
      if (state.name !== 'READY') return ignore(state, event);
      out = handleRouteChosen(base, event, ctx);
      break;
    case 'back':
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
      if (event.itemID === 5 && isActive(state.name)) {
        out = endJourney(base, now, ctx); // #27
        break;
      }
      if (event.itemID === 3 && isActive(state.name)) {
        out = handleNextTrain(base, now, ctx); // #19, #19b, #20
        break;
      }
      if (event.itemID === 2 && state.name === 'WALK') {
        out = handleMenuReroute(base, event, ctx); // #8 (re-plan #8b: slice 10)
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
      out = { ...base, serviceAlerts: event.alerts };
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
    default:
      // restore, resumeGap: slice 7.
      return ignore(state, event);
  }

  // A rejected event leaves the original state untouched (not even `now`).
  if ('state' in out) return out.ignored ? ignore(state, event) : out;
  // §14: every tick advances the departure status; a new arrivals answer re-tracks the train.
  if (event.type === 'tick') out = trackDeparture(out, now, ctx, true);
  else if (event.type === 'arrivals' || event.type === 'arrivalsError') out = trackDeparture(out, now, ctx, false);
  return { state: out, effects: ctx.effects, alerts: ctx.alerts };
}

/** Runs a list of events from a state (replay harness, tests). */
export function replay(state: JourneyState, events: readonly EngineEvent[], cfg: EngineConfig = DEFAULT_CONFIG): JourneyState {
  return events.reduce((s, e) => step(s, e, cfg).state, state);
}
