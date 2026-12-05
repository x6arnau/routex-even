// Journey persistence format and resume rules (navigation-engine §18). Pure: the store
// (src/store/journey-store.ts) does the I/O, the engine (`restore` event, #29–#31) and the store
// share these rules so they can never disagree about what is valid or stale.
//
// What is saved (§18.1): the journey as the engine keeps it, minus what is transient or refetched:
// the smoothed position, heading and pace (§3.2, §6, §3.3), the off-route run, real-time arrivals
// and service alerts (refetched), the §14 status hysteresis, pending request ids (nothing is in
// flight after a restart, and a stale id would block the leg's /walk) and READY options.
// REROUTING is saved as WALK (its /walk died with the process) and PAUSED as the state it resumes.
import type { Itinerary, LatLon, Leg } from '../../shared/types';
import type { EngineConfig } from './config';
import { ACTIVE_STATES, type AcceptedFix, type GpsStatus, type JourneyState, type JourneyStateName } from './types';

/** Schema version of `routex.activeJourney` (field `v`). 1 was the unvalidated state dump of slices 2–6. */
export const SAVED_JOURNEY_VERSION = 2;

export interface SavedJourney {
  v: typeof SAVED_JOURNEY_VERSION;
  startedAt: number;
  /** Last save (the 4 h inactivity limit counts from here). */
  savedAt: number;
  journey: JourneyState;
}

export type StaleReason = 'age' | 'ended';

const WALK_LEG_STATES: readonly JourneyStateName[] = ['WALK', 'REROUTING', 'AT_STATION', 'EXITING'];

/** The active state a journey is saved as (PAUSED → the state it resumes, REROUTING → WALK). */
export function savedStateName(state: JourneyState): JourneyStateName {
  const name = state.name === 'PAUSED' ? (state.paused?.from ?? 'IDLE') : state.name;
  return name === 'REROUTING' ? 'WALK' : name;
}

/** The persistable copy of `state` (§18.1), stamped `savedAt`. */
export function toSavedJourney(state: JourneyState, savedAt: number): SavedJourney {
  const {
    smooth: _smooth,
    heading: _heading,
    pace: _pace,
    offRoute: _offRoute,
    serviceAlerts: _alerts,
    serviceAlertsAt: _alertsAt,
    replan: _replan,
    replanWanted: _replanWanted,
    nextTrainReq: _next,
    planReq: _planReq,
    walkReq,
    options: _options,
    departure: _departure,
    paused: _paused,
    lastError: _lastError,
    entranceWalk,
    reroute,
    gps,
    ...rest
  } = state;
  const name = savedStateName(state);
  // A /walk to the chosen entrance still pending is dropped: reconcileApproach (journey.ts, #30)
  // asks it again after the restart (entranceWalk() re-requests when entranceWalk is absent).
  const keepEntranceWalk = entranceWalk && walkReq?.[String(state.legIndex)] !== entranceWalk.req;
  let savedReroute = reroute;
  if (reroute) {
    const { pendingSince: _p, manual: _m, ...r } = reroute;
    savedReroute = r;
  }
  const savedGps: GpsStatus = { state: gps.state, ...(gps.lastGood ? { lastGood: gps.lastGood } : {}), ...(gps.last ? { last: gps.last } : {}) };
  const journey: JourneyState = {
    ...rest,
    name,
    gps: savedGps,
    arrivals: {},
    ...(keepEntranceWalk ? { entranceWalk } : {}),
    ...(savedReroute ? { reroute: savedReroute } : {}),
  };
  return { v: SAVED_JOURNEY_VERSION, startedAt: state.startedAt ?? savedAt, savedAt, journey };
}

// ─────────────────────────── validation ───────────────────────────

type Obj = Record<string, unknown>;

const isObj = (x: unknown): x is Obj => typeof x === 'object' && x !== null && !Array.isArray(x);
const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const isInt = (x: unknown): x is number => isNum(x) && Number.isInteger(x);
const isStr = (x: unknown): x is string => typeof x === 'string';

function isLatLon(x: unknown): x is LatLon {
  return isObj(x) && isNum(x.lat) && isNum(x.lon) && Math.abs(x.lat) <= 90 && Math.abs(x.lon) <= 180;
}

function isFix(x: unknown): x is AcceptedFix {
  return isObj(x) && isNum(x.lat) && isNum(x.lon) && isNum(x.accuracyM) && isNum(x.at) && (x.quality === 'good' || x.quality === 'degraded');
}

function legProblem(leg: unknown, i: number): string | undefined {
  if (!isObj(leg)) return `leg ${i} not an object`;
  if (leg.mode !== 'WALK' && leg.mode !== 'SUBWAY') return `leg ${i} mode`;
  for (const end of ['from', 'to'] as const) {
    const stop = leg[end];
    if (!isObj(stop) || !isStr(stop.name) || !isLatLon(stop.location)) return `leg ${i} ${end}`;
  }
  if (!isNum(leg.start) || !isNum(leg.end) || !isNum(leg.distanceM) || !isStr(leg.geometry)) return `leg ${i} times/geometry`;
  if (leg.steps !== undefined && !Array.isArray(leg.steps)) return `leg ${i} steps`;
  if (leg.intermediateStops !== undefined && !Array.isArray(leg.intermediateStops)) return `leg ${i} stops`;
  return undefined;
}

function itineraryProblem(it: unknown): string | undefined {
  if (!isObj(it) || !isStr(it.id) || !Array.isArray(it.legs) || it.legs.length === 0) return 'itinerary';
  if (!isNum(it.departure) || !isNum(it.arrival)) return 'itinerary times';
  for (let i = 0; i < it.legs.length; i++) {
    const p = legProblem(it.legs[i], i);
    if (p) return p;
  }
  return undefined;
}

function journeyProblem(j: Obj): string | undefined {
  const name = j.name as JourneyStateName;
  if (!ACTIVE_STATES.includes(name)) return `state ${String(j.name)}`;
  const p = itineraryProblem(j.itinerary);
  if (p) return p;
  const legs = (j.itinerary as Itinerary).legs;
  if (!isInt(j.legIndex) || j.legIndex < 0 || j.legIndex >= legs.length) return 'legIndex';
  const mode = legs[j.legIndex].mode;
  if (WALK_LEG_STATES.includes(name) ? mode !== 'WALK' : mode !== 'SUBWAY') return 'leg mode for state';
  if (name === 'AT_STATION' && legs[j.legIndex + 1]?.mode !== 'SUBWAY') return 'AT_STATION without a metro leg';
  if (name === 'ON_BOARD') {
    const r = j.ride;
    if (!isObj(r) || !isNum(r.t0) || !isNum(r.deltaMs) || !isNum(r.boardedAt) || r.legIndex !== j.legIndex) return 'ride';
    if (r.boarded !== 'assumed' && r.boarded !== 'confirmed') return 'ride boarded';
  }
  if (j.target !== undefined && (!isObj(j.target) || !isNum(j.target.at) || !isInt(j.target.legIndex))) return 'target';
  if (j.announced !== undefined && !isObj(j.announced)) return 'announced';
  if (j.stations !== undefined && !isObj(j.stations)) return 'stations';
  if (j.gps !== undefined && !isObj(j.gps)) return 'gps';
  if (j.destination !== undefined && (!isObj(j.destination) || !isLatLon(j.destination.location))) return 'destination';
  for (const key of ['now', 'startedAt', 'legStartedAt', 'transferStartedAt', 'exitingStartedAt', 'reqSeq'] as const) {
    if (j[key] !== undefined && !isNum(j[key])) return key;
  }
  return undefined;
}

export type ParseResult = { ok: true; saved: SavedJourney } | { ok: false; reason: string };

/**
 * Validates a stored value (§18.1). Anything unexpected (wrong version, missing or mistyped
 * fields, a state that is not an active one, a leg index that does not fit) is rejected with a
 * short reason, never thrown. The journey that comes out has the transient fields reset.
 */
export function parseSavedJourney(raw: unknown): ParseResult {
  if (!isObj(raw)) return { ok: false, reason: 'not an object' };
  if (raw.v !== SAVED_JOURNEY_VERSION) return { ok: false, reason: `schema v=${String(raw.v)}` };
  if (!isNum(raw.savedAt) || !isNum(raw.startedAt)) return { ok: false, reason: 'timestamps' };
  if (!isObj(raw.journey)) return { ok: false, reason: 'journey' };
  const problem = journeyProblem(raw.journey);
  if (problem) return { ok: false, reason: problem };
  // Request ids and the PAUSED marker never survive a restart (nothing is in flight).
  const { walkReq: _w, planReq: _p, nextTrainReq: _n, paused: _paused, options: _o, ...j } = raw.journey as unknown as JourneyState;
  const gpsIn = isObj(raw.journey.gps) ? (raw.journey.gps as Obj) : {};
  const gps: GpsStatus = {
    state: 'none',
    ...(isFix(gpsIn.lastGood) ? { lastGood: gpsIn.lastGood } : {}),
    ...(isFix(gpsIn.last) ? { last: gpsIn.last } : {}),
  };
  const journey: JourneyState = {
    ...(j as JourneyState),
    v: 1,
    now: isNum(j.now) ? j.now : raw.savedAt,
    gps,
    stations: j.stations ?? {},
    arrivals: {},
    announced: j.announced ?? {},
    locationMode: 'off',
    reqSeq: isInt(j.reqSeq) ? j.reqSeq : 0,
  };
  return { ok: true, saved: { v: SAVED_JOURNEY_VERSION, startedAt: raw.startedAt, savedAt: raw.savedAt, journey } };
}

/** The journey's expected final arrival: the itinerary's, delayed by a late train being ridden. */
export function finalArrival(journey: JourneyState): number {
  const it = journey.itinerary;
  if (!it) return journey.now;
  const last: Leg | undefined = it.legs[it.legs.length - 1];
  let arrival = Math.max(it.arrival, last?.end ?? it.arrival);
  const ride = journey.name === 'ON_BOARD' ? journey.ride : undefined;
  const leg = ride ? it.legs[ride.legIndex] : undefined;
  if (ride && leg) arrival += Math.max(0, ride.t0 + ride.deltaMs - leg.start);
  return arrival;
}

/**
 * §18.3: a saved journey is not resumed when it was last saved more than RESUME_MAX_AGE_H ago
 * (`age`) or its final arrival + RESUME_GRACE_S is in the past (`ended`).
 */
export function staleReason(saved: Pick<SavedJourney, 'savedAt' | 'journey'>, now: number, cfg: EngineConfig): StaleReason | undefined {
  if (now - saved.savedAt > cfg.RESUME_MAX_AGE_H * 3600_000) return 'age';
  if (finalArrival(saved.journey) + cfg.RESUME_GRACE_S * 1000 < now) return 'ended';
  return undefined;
}
