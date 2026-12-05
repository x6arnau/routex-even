// Transitous (MOTIS 2, api.transitous.org) as the /v1/plan fallback (api-contract §4.5–§4.7,
// data-sources "Transitous", ADR-001): called only when the TMB Planner fails or returns nothing.
// Policy: open-source, non-commercial clients; the Routex User-Agent; ≤ 1 request/s; every call
// logged (`transitous-call`). Stops are mapped to TMB / FGC StationIds with the station index;
// only itineraries whose legs are all WALK or SUBWAY on a v1 line of the right operator survive.
import { haversineM, inCatalunya, pathLengthM, round6 } from '../../shared/geo';
import { isV1Line, lineChain, normalizeLine } from '../../shared/lines';
import { decodePolyline, encodePolyline } from '../../shared/polyline';
import { V1_LINES, type IntermediateStop, type Itinerary, type LatLon, type Leg, type StopRef } from '../../shared/types';
import { UpstreamError } from '../lib/errors';
import { itineraryId } from '../lib/itineraries';
import type { RequestLog } from '../lib/log';
import { normalizeStationName, type StationIndex } from '../lib/station-index';
import { acquireUpstreamSlot } from '../lib/upstream-guard';
import { TIMEOUTS, upstreamJson } from '../lib/upstream';
import type { Env } from '../types';
import { agencyOf, type PlanParams } from './tmb-planner';

export const TRANSITOUS_HOST = 'api.transitous.org';
export const TRANSITOUS_PLAN_URL = `https://${TRANSITOUS_HOST}/api/v6/plan`;
const PROVIDER = 'transitous';

// ── Raw MOTIS subset (Observed field names) ──
export interface MotisPlace {
  name?: string;
  stopId?: string;
  parentId?: string;
  lat: number;
  lon: number;
  track?: string;
  arrival?: string;
  departure?: string;
  scheduledArrival?: string;
  scheduledDeparture?: string;
  vertexType?: string;
}
export interface MotisLeg {
  mode: string;
  from: MotisPlace;
  to: MotisPlace;
  startTime: string;
  endTime: string;
  scheduledStartTime?: string;
  scheduledEndTime?: string;
  duration?: number;
  distance?: number;
  routeShortName?: string;
  agencyName?: string;
  agencyId?: string;
  headsign?: string;
  tripId?: string;
  legGeometry?: { points?: string; precision?: number; length?: number };
  intermediateStops?: MotisPlace[];
}
export interface MotisItinerary {
  duration?: number;
  startTime: string;
  endTime: string;
  transfers?: number;
  legs: MotisLeg[];
}
export interface MotisPlanResponse {
  itineraries?: MotisItinerary[];
  direct?: MotisItinerary[];
}

const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
const coord = (p: LatLon) => `${p.lat.toFixed(6)},${p.lon.toFixed(6)}`;

/** Request query (api-contract §4.5): SUBWAY transit, WALK direct, ISO UTC time. */
export function transitousQuery(p: PlanParams): string {
  return [
    `fromPlace=${coord(p.from)}`,
    `toPlace=${coord(p.to)}`,
    `time=${encodeURIComponent(iso(p.time))}`,
    `arriveBy=${p.arriveBy ? 'true' : 'false'}`,
    'transitModes=SUBWAY',
    'directModes=WALK',
  ].join('&');
}

export async function fetchTransitous(p: PlanParams, env: Env, log?: RequestLog): Promise<MotisPlanResponse> {
  if (!(await acquireUpstreamSlot(TRANSITOUS_HOST))) {
    log?.note('transitous-throttled');
    throw new UpstreamError(PROVIDER, 'throttled');
  }
  log?.note('transitous-call');
  return upstreamJson<MotisPlanResponse>(`${TRANSITOUS_PLAN_URL}?${transitousQuery(p)}`, { provider: PROVIDER, timeoutMs: TIMEOUTS.transitous, env, ...(log ? { log } : {}) });
}

export interface TransitousContext {
  index: StationIndex;
  log?: RequestLog;
}

/** GTFS stop id without the Transitous feed prefix (everything up to the last `_`). */
export function motisStopId(id: string | undefined): string | undefined {
  if (!id) return undefined;
  const i = id.lastIndexOf('_');
  return i >= 0 ? id.slice(i + 1) : id;
}

const parseIso = (s: string | undefined): number | undefined => {
  const ms = s ? Date.parse(s) : NaN;
  return Number.isFinite(ms) ? ms : undefined;
};

/** Same normalized name within 150 m (api-contract §9 fallback). */
function matchByName(place: MotisPlace, ctx: TransitousContext): StopRef['stationId'] {
  const wanted = normalizeStationName(place.name ?? '');
  if (!wanted) return undefined;
  let best: StopRef['stationId'];
  let bestD = 150;
  for (const [id, s] of Object.entries(ctx.index.file.byStationId)) {
    if (normalizeStationName(s.name) !== wanted) continue;
    const d = haversineM(s.location, place);
    if (d <= bestD) {
      bestD = d;
      best = id as StopRef['stationId'];
    }
  }
  return best;
}

/** Nearest indexed station of `agency` within 150 m that serves `line` (stop ids that are not TMB/FGC codes). */
function matchByLocation(place: MotisPlace, line: string | undefined, ctx: TransitousContext): StopRef['stationId'] {
  let best: StopRef['stationId'];
  let bestD = 150;
  for (const [id, s] of Object.entries(ctx.index.file.byStationId)) {
    if (line && !s.lines.includes(line)) continue;
    const d = haversineM(s.location, place);
    if (d <= bestD) {
      bestD = d;
      best = id as StopRef['stationId'];
    }
  }
  return best;
}

/**
 * A Transitous place → StopRef with the Routex StationId and the real-time key (§9): TMB
 * `<route type>.<code>` stop ids (as in the TMB GTFS) → iMetro code; FGC `PR1` → the FGC stop;
 * else the name within 150 m, else the nearest station serving the line within 150 m.
 */
export function motisStopRef(place: MotisPlace, ctx: TransitousContext, line?: string): StopRef {
  const location = round6({ lat: place.lat, lon: place.lon });
  const name = (place.name ?? '').trim();
  if (place.vertexType && place.vertexType !== 'TRANSIT') return { name: name === 'START' || name === 'END' ? '' : name, location };
  if (!place.stopId) return { name: name === 'START' || name === 'END' ? '' : name, location };
  const gtfs = motisStopId(place.stopId) ?? '';
  const parent = motisStopId(place.parentId);
  const ref: StopRef = { name, location };
  let stationId: StopRef['stationId'];
  const tmb = gtfs.match(/^\d+\.(\d{3,4})$/) ?? gtfs.match(/^(\d{3,4})$/);
  if (tmb) {
    stationId = ctx.index.byTmbCode(tmb[1]);
    if (stationId) ref.realtimeId = tmb[1];
  }
  if (!stationId && /^[A-Z]{2}\d*$/.test(gtfs)) {
    stationId = ctx.index.byFgcStop(gtfs);
    if (stationId) ref.realtimeId = gtfs;
  }
  if (!stationId && parent && /^[A-Z]{2}$/.test(parent)) stationId = ctx.index.byFgcStop(parent);
  if (!stationId) stationId = matchByName(place, ctx) ?? matchByLocation(place, line, ctx);
  if (stationId) {
    ref.stationId = stationId;
    // TMB: the iMetro code of this line at the station, when the stop id did not carry it.
    if (!ref.realtimeId && stationId.startsWith('TMB:') && line) {
      const code = ctx.index.tmbCode(stationId, line);
      if (code) ref.realtimeId = code;
    }
    if (!ref.realtimeId && stationId.startsWith('FGC:')) ref.realtimeId = stationId.slice(4);
  } else {
    ctx.log?.note('transitous-station-unmapped');
  }
  if (place.track) ref.track = place.track;
  return ref;
}

function legPoints(leg: MotisLeg, ctx: TransitousContext): LatLon[] {
  const g = leg.legGeometry;
  if (!g?.points) return [];
  const pts = decodePolyline(g.points, g.precision ?? 6);
  if (pts.length && pts.every(inCatalunya)) return pts;
  ctx.log?.note('transitous-geometry-out-of-area');
  return pts;
}

/** One MOTIS leg → Leg, or null outside v1 (drops the itinerary). */
export function mapMotisLeg(raw: MotisLeg, ctx: TransitousContext): Leg | null {
  const mode = String(raw.mode ?? '').toUpperCase();
  if (mode !== 'WALK' && mode !== 'SUBWAY') return null;
  const start = parseIso(raw.startTime);
  const end = parseIso(raw.endTime);
  if (start === undefined || end === undefined) return null;
  const points = legPoints(raw, ctx);
  if (mode === 'WALK') {
    return {
      mode,
      from: motisStopRef(raw.from, ctx),
      to: motisStopRef(raw.to, ctx),
      start,
      end,
      distanceM: Math.round(raw.distance ?? pathLengthM(points)),
      geometry: encodePolyline(points, 6),
      // MOTIS walk steps are CONTINUE/STAIRS only (Verified): the client calls /walk.
    };
  }
  const line = normalizeLine(raw.routeShortName);
  const agency = agencyOf({ agencyName: raw.agencyName ?? '', agencyId: raw.agencyId ?? '' });
  if (!isV1Line(line) || !agency || V1_LINES[line] !== agency) return null;
  const intermediateStops: IntermediateStop[] = (raw.intermediateStops ?? []).map((s) => {
    const at = parseIso(s.arrival ?? s.scheduledArrival);
    return { ...motisStopRef(s, ctx, line), ...(at !== undefined ? { at } : {}) };
  });
  return {
    mode,
    from: motisStopRef(raw.from, ctx, line),
    to: motisStopRef(raw.to, ctx, line),
    start,
    end,
    distanceM: Math.round(pathLengthM(points)),
    geometry: encodePolyline(points, 6),
    line,
    ...(raw.headsign ? { headsign: raw.headsign.trim() } : {}),
    agency,
    intermediateStops,
  };
}

export async function mapMotisItinerary(raw: MotisItinerary, ctx: TransitousContext): Promise<Itinerary | null> {
  if (!Array.isArray(raw?.legs) || raw.legs.length === 0) return null;
  const legs: Leg[] = [];
  for (const rawLeg of raw.legs) {
    const leg = mapMotisLeg(rawLeg, ctx);
    if (!leg) return null;
    legs.push(leg);
  }
  const transit = legs.filter((l) => l.mode === 'SUBWAY');
  // Walk + metro only: a walk-only direct connection is not a v1 option from the fallback.
  if (!transit.length) return null;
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
    planner: 'transitous',
  };
}

/** Every v1 itinerary of a MOTIS answer (ranking and trimming happen in the route). */
export async function mapTransitousPlan(raw: MotisPlanResponse, ctx: TransitousContext): Promise<Itinerary[]> {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.itineraries)) throw new UpstreamError(PROVIDER, 'malformed');
  const mapped = await Promise.all(raw.itineraries.map((it) => mapMotisItinerary(it, ctx)));
  const kept = mapped.filter((it): it is Itinerary => it !== null);
  if (kept.length < mapped.length) ctx.log?.note('transitous-itineraries-filtered');
  return kept;
}
