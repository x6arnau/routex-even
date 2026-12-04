// TMB Planner adapter (api-contract §4.4; Verified 2026-12-04, data-sources Open check 1).
// Request: mode=SUBWAY,WALK (TRANSIT,WALK returns bus/Renfe instead of FGC), Europe/Madrid
// date/time. Response: OTP2 JSON. `requestParameters` (echoes the keys) and `debugOutput` are
// never read or forwarded. Only itineraries whose legs are all WALK or SUBWAY on a v1 line of
// the right operator survive (RAIL = Renfe / FGC S-lines, BUS, TRAM → dropped).
import { normalizeLine, isV1Line, lineChain } from '../../shared/lines';
import { otpStepsToManeuvers, type OtpStep } from '../../shared/maneuvers';
import { decodePolyline, encodePolyline } from '../../shared/polyline';
import { haversineM, inCatalunya, pathLengthM, round6 } from '../../shared/geo';
import { V1_LINES, type Agency, type IntermediateStop, type Itinerary, type LatLon, type Leg, type StopRef } from '../../shared/types';
import { UpstreamError } from '../lib/errors';
import { itineraryId } from '../lib/itineraries';
import type { RequestLog } from '../lib/log';
import { normalizeStationName, type StationIndex } from '../lib/station-index';
import { TIMEOUTS, tmbAuth, upstreamJson } from '../lib/upstream';
import type { Env } from '../types';

export const TMB_PLANNER_URL = 'https://api.tmb.cat/v1/planner/plan';
export const PLANNER_MODE = 'SUBWAY,WALK';
/** Tunable (api-contract §4.4, Assumption): OTP2 mostly ignores it, harmless otherwise. */
export const MAX_WALK_DISTANCE_M = 1500;
export const MAX_ITINERARIES = 3;
const PROVIDER = 'tmb-planner';

export interface PlanParams {
  from: LatLon;
  to: LatLon;
  /** Epoch ms. */
  time: number;
  arriveBy: boolean;
}

// ── Raw OTP2 subset (Verified field names) ──
export interface OtpPlace {
  name?: string;
  stopId?: string;
  stopCode?: string;
  platformCode?: string;
  lat: number;
  lon: number;
  arrival?: number;
  departure?: number;
  vertexType?: string;
}
export interface OtpLeg {
  mode: string;
  startTime: number;
  endTime: number;
  distance?: number;
  route?: string;
  routeShortName?: string;
  agencyName?: string;
  agencyId?: string;
  headsign?: string;
  from: OtpPlace;
  to: OtpPlace;
  legGeometry?: { points?: string; length?: number };
  intermediateStops?: OtpPlace[];
  steps?: OtpStep[];
}
export interface OtpItinerary {
  duration?: number;
  startTime: number;
  endTime: number;
  walkDistance?: number;
  transfers?: number;
  legs: OtpLeg[];
}
export interface TmbPlanResponse {
  plan?: { itineraries?: OtpItinerary[] };
  error?: { id?: number; msg?: string; message?: string; noPath?: boolean; missing?: string[] };
}

const MADRID = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Europe/Madrid',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: true,
});

/** Instant → TMB `date=MM-DD-YYYY`, `time=hh:mm(am|pm)` in Europe/Madrid (api-contract §4.4). */
export function toTmbDateTime(epochMs: number): { date: string; time: string } {
  const p = Object.fromEntries(MADRID.formatToParts(new Date(epochMs)).map((x) => [x.type, x.value]));
  const hour = String(Number(p.hour) % 12 === 0 ? 12 : Number(p.hour) % 12).padStart(2, '0');
  return { date: `${p.month}-${p.day}-${p.year}`, time: `${hour}:${p.minute}${String(p.dayPeriod).toLowerCase()}` };
}

const coord = (p: LatLon) => `${p.lat.toFixed(6)},${p.lon.toFixed(6)}`;

/** Query without credentials (safe to log or store in fixture sidecars). */
export function plannerQuery(params: PlanParams): string {
  const { date, time } = toTmbDateTime(params.time);
  return [
    `fromPlace=${coord(params.from)}`,
    `toPlace=${coord(params.to)}`,
    `date=${date}`,
    `time=${encodeURIComponent(time)}`,
    `arriveBy=${params.arriveBy ? 'true' : 'false'}`,
    `mode=${PLANNER_MODE}`,
    `maxWalkDistance=${MAX_WALK_DISTANCE_M}`,
    'showIntermediateStops=true',
  ].join('&');
}

export async function fetchTmbPlan(params: PlanParams, env: Env, log?: RequestLog): Promise<TmbPlanResponse> {
  const auth = tmbAuth(env, log);
  return upstreamJson<TmbPlanResponse>(`${TMB_PLANNER_URL}?${plannerQuery(params)}&${auth}`, {
    provider: PROVIDER,
    timeoutMs: TIMEOUTS.tmbPlanner,
    env,
    ...(log ? { log } : {}),
  });
}

/** OTP "no route" outcomes (empty answer, negative-cached), as opposed to failures. */
const NO_PATH_MESSAGES = new Set([
  'PATH_NOT_FOUND',
  'NO_TRANSIT_TIMES',
  'NO_STOPS_IN_RANGE',
  'TOO_CLOSE',
  'LOCATION_NOT_ACCESSIBLE',
  'OUTSIDE_BOUNDS',
  'OUTSIDE_SERVICE_PERIOD',
  'NO_TRANSIT_CONNECTION',
  'NO_TRANSIT_CONNECTION_IN_SEARCH_WINDOW',
  'WALKING_BETTER_THAN_TRANSIT',
]);

export type PlanOutcome = { kind: 'ok'; itineraries: OtpItinerary[] } | { kind: 'noPath' };

/** Classifies a 200 response: itineraries, a "no path", or (throws) a malformed/failed answer. */
export function classifyPlanResponse(raw: TmbPlanResponse): PlanOutcome {
  if (!raw || typeof raw !== 'object') throw new UpstreamError(PROVIDER, 'malformed');
  const its = raw.plan?.itineraries;
  if (Array.isArray(its) && its.length > 0) return { kind: 'ok', itineraries: its };
  const err = raw.error;
  if (err && (err.noPath || NO_PATH_MESSAGES.has(String(err.message ?? '')))) return { kind: 'noPath' };
  if (Array.isArray(its) && (!err || err.message === 'PLAN_OK')) return { kind: 'noPath' };
  throw new UpstreamError(PROVIDER, 'malformed');
}

/** Planner agency name → v1 operator. */
export function agencyOf(leg: Pick<OtpLeg, 'agencyName' | 'agencyId'>): Agency | undefined {
  const name = `${leg.agencyName ?? ''}`.toLowerCase();
  if (/fgc|ferrocarrils/.test(name)) return 'FGC';
  if (/tmb|transports metropolitans|metro/.test(name)) return 'TMB';
  return undefined;
}

/** Geometry: precision 5 (OTP), checked against the Catalunya bbox; else precision 6 (§2.7). */
export function decodeLegGeometry(points: string | undefined, log?: RequestLog): LatLon[] {
  if (!points) return [];
  const p5 = decodePolyline(points, 5);
  if (p5.length && p5.every(inCatalunya)) return p5;
  const p6 = decodePolyline(points, 6);
  if (p6.length && p6.every(inCatalunya)) {
    log?.note('geometry-precision-6');
    return p6;
  }
  log?.note('geometry-out-of-area');
  return p5;
}

export interface MapContext {
  index: StationIndex;
  log?: RequestLog;
}

/** GTFS stop id without the OTP feed prefix: '3:1.326' → '1.326', '2:GR1' → 'GR1'. */
export function gtfsStopId(stopId: string | undefined): string | undefined {
  if (!stopId) return undefined;
  const i = stopId.indexOf(':');
  return i >= 0 ? stopId.slice(i + 1) : stopId;
}

function stopRef(place: OtpPlace, ctx: MapContext): StopRef {
  const location = round6({ lat: place.lat, lon: place.lon });
  const gtfs = gtfsStopId(place.stopId);
  if (!gtfs) return { name: '', location };
  const ref: StopRef = { name: (place.name ?? '').trim(), location };
  let stationId: StopRef['stationId'];
  if (/^\d+\.\d+$/.test(gtfs) || place.stopCode) {
    const code = place.stopCode ?? gtfs.replace(/^\d+\./, '');
    stationId = ctx.index.byTmbCode(code);
    ref.realtimeId = code;
  } else if (/^[A-Z]{2}\d*$/.test(gtfs)) {
    stationId = ctx.index.byFgcStop(gtfs);
    ref.realtimeId = gtfs;
  }
  if (!stationId) stationId = matchByName(place, ctx);
  if (stationId) ref.stationId = stationId;
  else ctx.log?.note('station-unmapped');
  if (place.platformCode) ref.track = place.platformCode;
  return ref;
}

/** §9 fallback: same normalized name within 150 m. */
function matchByName(place: OtpPlace, ctx: MapContext): StopRef['stationId'] {
  const wanted = normalizeStationName(place.name ?? '');
  if (!wanted) return undefined;
  for (const [id, s] of Object.entries(ctx.index.file.byStationId)) {
    if (normalizeStationName(s.name) === wanted && haversineM(s.location, place) <= 150) return id as StopRef['stationId'];
  }
  return undefined;
}

/** One OTP leg → Leg, or null when the leg is outside v1 (drops the whole itinerary). */
export function mapLeg(raw: OtpLeg, ctx: MapContext): Leg | null {
  const mode = String(raw.mode ?? '').toUpperCase();
  if (mode !== 'WALK' && mode !== 'SUBWAY') return null;
  const points = decodeLegGeometry(raw.legGeometry?.points, ctx.log);
  const from = stopRef(raw.from, ctx);
  const to = stopRef(raw.to, ctx);
  const base: Leg = {
    mode,
    from,
    to,
    start: raw.startTime,
    end: raw.endTime,
    distanceM: Math.round(raw.distance ?? pathLengthM(points)),
    geometry: encodePolyline(points, 6),
  };
  if (mode === 'WALK') {
    const steps = otpStepsToManeuvers(raw.steps, { geometry: points, end: to.location });
    return steps ? { ...base, steps } : base;
  }
  const line = normalizeLine(raw.routeShortName || raw.route);
  const agency = agencyOf(raw);
  if (!isV1Line(line) || !agency || V1_LINES[line] !== agency) return null;
  const intermediateStops: IntermediateStop[] = (raw.intermediateStops ?? []).map((s) => {
    const ref = stopRef(s, ctx);
    return { ...ref, ...(s.arrival !== undefined ? { at: s.arrival } : {}) };
  });
  return {
    ...base,
    line,
    ...(raw.headsign ? { headsign: raw.headsign.trim() } : {}),
    agency,
    intermediateStops,
  };
}

/** One OTP itinerary → Itinerary, or null when any leg is out of v1 scope. */
export async function mapItinerary(raw: OtpItinerary, ctx: MapContext): Promise<Itinerary | null> {
  if (!Array.isArray(raw?.legs) || raw.legs.length === 0) return null;
  const legs: Leg[] = [];
  for (const rawLeg of raw.legs) {
    const leg = mapLeg(rawLeg, ctx);
    if (!leg) return null;
    legs.push(leg);
  }
  const transit = legs.filter((l) => l.mode === 'SUBWAY');
  const departure = legs[0].start;
  const arrival = legs[legs.length - 1].end;
  return {
    id: await itineraryId(legs),
    departure,
    arrival,
    durationS: Math.round((arrival - departure) / 1000),
    walkDistanceM: Math.round(legs.filter((l) => l.mode === 'WALK').reduce((s, l) => s + l.distanceM, 0)),
    transfers: Math.max(0, transit.length - 1),
    legs,
    summary: lineChain(transit.map((l) => l.line ?? '')),
    planner: 'tmb-planner',
  };
}

/** All v1 itineraries of a planner response, in planner order (ranking and trimming happen later). */
export async function mapTmbPlan(raw: TmbPlanResponse, ctx: MapContext): Promise<Itinerary[]> {
  const outcome = classifyPlanResponse(raw);
  if (outcome.kind === 'noPath') return [];
  const mapped = await Promise.all(outcome.itineraries.map((it) => mapItinerary(it, ctx)));
  const kept = mapped.filter((it): it is Itinerary => it !== null);
  if (kept.length < mapped.length) ctx.log?.note('itineraries-filtered');
  return kept;
}
