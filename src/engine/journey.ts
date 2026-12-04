// Journey state machine (navigation-engine §2): step(state, event) → { state, effects, alerts }.
// Pure: no SDK, DOM, network, storage or wall clock; every event carries `now`.
//
// Implemented transitions (§2.3): #1–6, 12, 13, 15, 17, 18, 21 (get-off alert), 22–25, 27, 32.
// Everything else is reported as `ignored` with the state unchanged (testing J3). Off-route,
// reroute, re-plan, next-train and restore arrive in later slices.
//
// Leg index convention: WALK / AT_STATION / EXITING point at the walk leg being walked (or about
// to be walked, in EXITING); WAITING / ON_BOARD / TRANSFER point at the SUBWAY leg being waited
// for or ridden (in TRANSFER: the next SUBWAY leg; the in-station walk leg, if any, is the one
// before it).
import type { Itinerary, LatLon, Leg, StationExit } from '../../shared/types';
import type { ScreenId } from '../glasses/types';
import { advanceStage, makeAlert, raiseOnce } from './alerts';
import { DEFAULT_CONFIG, type EngineConfig } from './config';
import { decodeGeom, haversineM, nearestOnLine, pointAt } from './geo';
import {
  acceptFix,
  gpsAfterTick,
  initialProgress,
  legModel,
  nextManeuverIndex,
  remainingOnLeg,
  snapProgress,
  stageFor,
} from './progress';
import { reanchorNextStop, rideEstimate, rideOffsets, targetDeparted, targetFor } from './timing';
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

export function realtimeStation(leg: Leg): RealtimeStation {
  return {
    agency: leg.agency ?? (leg.from.stationId?.startsWith('FGC:') ? 'FGC' : 'TMB'),
    code: leg.from.realtimeId ?? leg.from.stationId?.split(':')[1] ?? leg.from.name,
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
  return state.name === 'AT_STATION' || state.name === 'WALK' ? state.legIndex + 1 : state.legIndex;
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
  const geom = decodeGeom(walk.geometry);
  const end = geom.points[geom.points.length - 1];
  const byEnd = [...exits].sort((a, b) => haversineM(a.location, end) - haversineM(b.location, end) || a.id.localeCompare(b.id));
  if (haversineM(byEnd[0].location, end) <= cfg.ENTRANCE_MATCH_M) return byEnd[0];
  const user = state.gps.last ? { lat: state.gps.last.lat, lon: state.gps.last.lon } : walk.from.location;
  return [...exits].sort((a, b) => haversineM(a.location, user) - haversineM(b.location, user) || a.id.localeCompare(b.id))[0];
}

/** §13: `Leg.exit`, else the access nearest the point EXIT_LOOKAHEAD_M along the next walk leg (ties → closer to the destination, then id). */
export function selectExit(state: JourneyState, walkIndex: number, cfg: EngineConfig): StationExit | null {
  const walk = legAt(state, walkIndex);
  const ride = legAt(state, walkIndex - 1);
  if (!walk || !ride) return null;
  if (ride.exit) return ride.exit;
  const exits = ride.to.stationId ? state.stations[ride.to.stationId]?.exits : undefined;
  if (!exits?.length) return null;
  const geom = decodeGeom(walk.geometry);
  const target = pointAt(geom, cfg.EXIT_LOOKAHEAD_M);
  const dest = walk.to.location;
  const scored = exits.map((e) => ({ e, d: haversineM(e.location, target) })).sort((a, b) => a.d - b.d);
  const best = scored[0];
  const tied = scored.filter((s) => s.d - best.d <= cfg.EXIT_TIE_M);
  tied.sort((a, b) => haversineM(a.e.location, dest) - haversineM(b.e.location, dest) || a.e.id.localeCompare(b.e.id));
  return tied[0].e;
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
function requestWalk(state: JourneyState, legIndex: number, from: LatLon, to: LatLon, ctx: Ctx): JourneyState {
  const requestId = (state.reqSeq ?? 0) + 1;
  ctx.effects.push({ type: 'fetchWalk', requestId, legIndex, from, to });
  return { ...state, reqSeq: requestId, walkReq: { ...state.walkReq, [String(legIndex)]: requestId } };
}

function endJourney(state: JourneyState, now: number, ctx: Ctx): JourneyState {
  ctx.effects.push({ type: 'stopRealtime' }, { type: 'pollAlerts', lines: [] });
  const next = setMode(clearedJourney(state, now), 'off', ctx);
  ctx.effects.push({ type: 'persist', cleared: true });
  return next;
}

/** Enters WALK on `walkIndex` (fresh snapping and stages). */
function enterWalk(state: JourneyState, walkIndex: number, now: number, ctx: Ctx): JourneyState {
  const leg = legAt(state, walkIndex);
  let next: JourneyState = {
    ...state,
    name: 'WALK',
    legIndex: walkIndex,
    legStartedAt: now,
    walk: initialProgress(walkIndex),
    target: undefined,
    ride: undefined,
    transferStartedAt: undefined,
    exitingStartedAt: undefined,
  };
  if (leg && !(leg.steps && leg.steps.length)) {
    next = requestWalk(next, walkIndex, leg.from.location, leg.to.location, ctx);
  }
  next = setMode(next, 'high', ctx);
  // Seed the progress with the last fix so the first frame is right, but only from a fresh fix
  // that lies on the leg: a fix from before going underground (EXITING → WALK) would project
  // anywhere on the leg and, with monotonic progress, stick there (false arrival).
  const fix = state.gps.last;
  if (leg && fix && now - fix.at <= ctx.cfg.FIX_MAX_AGE_S * 1000) {
    const seeded = initialSnap(leg, { lat: fix.lat, lon: fix.lon }, walkIndex);
    if (seeded.crossTrackM <= Math.max(ctx.cfg.OFFROUTE_MIN_M, fix.accuracyM)) next = { ...next, walk: seeded };
  }
  return next;
}

function initialSnap(leg: Leg, p: LatLon, walkIndex: number) {
  const geom = decodeGeom(leg.geometry);
  const proj = nearestOnLine(geom, geom.proj.toXY(p));
  return { ...initialProgress(walkIndex), progressM: proj.s, segIndex: proj.segIndex, crossTrackM: proj.d, position: geom.proj.toLatLon(proj.point) };
}

function enterAtStation(state: JourneyState, walkIndex: number, now: number, ctx: Ctx): JourneyState {
  const board = legAt(state, walkIndex + 1);
  let next: JourneyState = { ...state, name: 'AT_STATION', legIndex: walkIndex };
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
  // In WAITING a target must still be reachable (at ≥ now, §10.2). With no such train known
  // (no realtime and the scheduled departure already passed) there is no target: boarding is
  // then never assumed (#18) until an `arrivals` answer gives one, or the user clicks.
  const found = targetFor(subwayIndex, leg, entry?.arrivals, now, now);
  const target = found ? { ...found, locked: true } : undefined;
  let next: JourneyState = {
    ...state,
    name: 'WAITING',
    legIndex: subwayIndex,
    legStartedAt: now,
    target,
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
    ...state,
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
    let s: JourneyState = { ...raised.state, name: 'TRANSFER', legIndex: nextSubway, legStartedAt: now, transferStartedAt: now, ride: undefined, target: undefined };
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
    s = requestWalk(s, walkIndex, s.exit?.location ?? next.from.location, next.to.location, ctx);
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

function handleFix(state: JourneyState, event: Extract<EngineEvent, { type: 'fix' }>, ctx: Ctx): JourneyState {
  const verdict = acceptFix(event.fix, state.gps, event.now, ctx.cfg);
  let next: JourneyState = { ...state, gps: verdict.gps };
  if (verdict.quality === 'rejected') return next;
  const fix = verdict.fix;
  const pos = { lat: fix.lat, lon: fix.lon };
  const good = verdict.quality === 'good';

  if (next.name === 'WALK' || next.name === 'AT_STATION') {
    const leg = legAt(next);
    if (!leg || leg.mode !== 'WALK') return next;
    const model = legModel(leg, ctx.cfg);
    const walk = snapProgress(model.geom, pos, next.walk ?? initialProgress(next.legIndex), fix.accuracyM, ctx.cfg);
    next = { ...next, walk };
    const remaining = remainingOnLeg(model.geom, walk.progressM);

    if (good) {
      const mi = nextManeuverIndex(model.maneuvers, walk.progressM, ctx.cfg);
      if (mi >= 0) {
        const m = model.maneuvers[mi];
        const stage = stageFor(m.alongM - walk.progressM, fix.speed, ctx.cfg);
        const adv = advanceStage(next, next.legIndex, m.index, stage, event.now);
        next = adv.state;
        if (adv.alert) ctx.alerts.push(adv.alert);
      }
    }

    const itinerary = next.itinerary;
    const isLast = !!itinerary && next.legIndex === itinerary.legs.length - 1;
    const nextLeg = legAt(next, next.legIndex + 1);

    if (next.name === 'WALK' && isLast && good) {
      // #13 Arrival (§15): 2 consecutive good fixes.
      const dest = leg.to.location;
      const radius = Math.max(ctx.cfg.ARRIVAL_RADIUS_M, Math.min(fix.accuracyM, ctx.cfg.ARRIVAL_ACCURACY_CAP_M));
      const hit =
        remaining <= ctx.cfg.ARRIVAL_RADIUS_M ||
        haversineM(pos, dest) <= radius ||
        walk.progressM >= model.geom.length - ctx.cfg.ARRIVAL_END_SLACK_M;
      const hits = hit ? walk.arrivalHits + 1 : 0;
      next = { ...next, walk: { ...walk, arrivalHits: hits } };
      if (hits >= ctx.cfg.ARRIVAL_CONFIRM_FIXES) return arrive(next, event.now, ctx);
    }
    if (next.name === 'WALK' && nextLeg?.mode === 'SUBWAY' && remaining <= ctx.cfg.APPROACH_M) {
      return enterAtStation(next, next.legIndex, event.now, ctx); // #12
    }
    if (next.name === 'AT_STATION' && remaining > ctx.cfg.APPROACH_EXIT_M) {
      // #14 (cheap and symmetric to #12): left the station area.
      if (nextLeg) ctx.effects.push({ type: 'stopRealtime', key: realtimeKey(next.legIndex + 1, nextLeg) });
      return { ...next, name: 'WALK' };
    }
    return next;
  }

  if (next.name === 'EXITING') {
    // #25: a good fix near the exit or the walk leg.
    const leg = legAt(next);
    if (!leg || fix.accuracyM > ctx.cfg.EXIT_FIX_ACCURACY_M) return next;
    const nearExit = next.exit ? haversineM(pos, next.exit.location) <= ctx.cfg.EXIT_RADIUS_M : false;
    const geom = decodeGeom(leg.geometry);
    const nearLeg = nearestOnLine(geom, geom.proj.toXY(pos)).d <= ctx.cfg.EXIT_RADIUS_M;
    if (nearExit || nearLeg) return exitToWalk(next, event.now, ctx);
  }
  return next;
}

function exitToWalk(state: JourneyState, now: number, ctx: Ctx): JourneyState {
  ctx.effects.push({ type: 'stopRealtime' });
  const next = enterWalk(state, state.legIndex, now, ctx);
  ctx.effects.push({ type: 'persist' });
  return next;
}

function handleTick(state: JourneyState, now: number, ctx: Ctx): JourneyState {
  let next: JourneyState = { ...state, gps: gpsAfterTick(state.gps, now, ctx.cfg) };
  switch (next.name) {
    case 'WALK': {
      // #12 on tick as well (e.g. a reroute shortened the leg).
      const leg = legAt(next);
      const nextLeg = legAt(next, next.legIndex + 1);
      if (leg && next.walk && nextLeg?.mode === 'SUBWAY') {
        const remaining = remainingOnLeg(decodeGeom(leg.geometry), next.walk.progressM);
        if (remaining <= ctx.cfg.APPROACH_M) return enterAtStation(next, next.legIndex, now, ctx);
      }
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
    announced: {},
    arrivals: {},
    entrance: undefined,
    exit: undefined,
    walkReq: undefined,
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
  // WAITING with a scheduled target (or none: the scheduled train had already left): the first
  // answer picks the real train (§10.2). Only trains still to come (at ≥ now) are targeted.
  if (next.name === 'WAITING' && (!next.target || !next.target.realtime) && event.type === 'arrivals') {
    const leg = legAt(next);
    if (leg && realtimeKey(next.legIndex, leg) === event.key) {
      const t = targetFor(next.legIndex, leg, event.arrivals, event.now, event.now);
      if (t && (t.realtime || !next.target)) next = { ...next, target: { ...t, locked: true } };
    }
  }
  if (next.name === 'WAITING' && next.target && targetDeparted(next.target, event.now, ctx.cfg)) return enterOnBoard(next, event.now, 'assumed', ctx);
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
      // Initial /walk for a leg without steps (#4): replace geometry + steps of that leg. Only
      // the answer to the pending request for that leg (not one from an earlier itinerary).
      const it = state.itinerary;
      const leg = it?.legs[event.legIndex];
      const key = String(event.legIndex);
      if (!it || !leg || leg.mode !== 'WALK' || state.walkReq?.[key] !== event.requestId) return ignore(state, event);
      const legs = it.legs.map((l, i) =>
        i === event.legIndex ? { ...l, geometry: event.route.geometry, steps: event.route.steps, distanceM: event.route.distanceM } : l,
      );
      const walkReq = { ...state.walkReq };
      delete walkReq[key];
      // New steps: the maneuver stages of that leg start over (#9).
      const prefix = `m:${event.legIndex}:`;
      const announced = Object.fromEntries(Object.entries(state.announced).filter(([id]) => !id.startsWith(prefix)));
      out = { ...base, itinerary: { ...it, legs }, walkReq, announced };
      if (state.legIndex === event.legIndex && state.walk) out = { ...out, walk: initialProgress(event.legIndex) };
      break;
    }
    default:
      // compass, walkError, repeat, restore, resumeGap: later slices.
      return ignore(state, event);
  }

  // A rejected event leaves the original state untouched (not even `now`).
  if ('state' in out) return out.ignored ? ignore(state, event) : out;
  return { state: out, effects: ctx.effects, alerts: ctx.alerts };
}

/** Runs a list of events from a state (replay harness, tests). */
export function replay(state: JourneyState, events: readonly EngineEvent[], cfg: EngineConfig = DEFAULT_CONFIG): JourneyState {
  return events.reduce((s, e) => step(s, e, cfg).state, state);
}
