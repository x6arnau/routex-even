// OSRM foot profile on the FOSSGIS server (api-contract §5.4, data-sources "OSRM foot"): the
// /walk fallback when Valhalla fails, times out or is throttled. Coordinates go lon,lat in the
// path. No instruction text. ≤ 1 request/s, the Routex User-Agent, 4 s timeout.
import { cleanStreetName, normalizeManeuvers } from '../../shared/maneuvers';
import { haversineM, inCatalunya, round6 } from '../../shared/geo';
import { decodePolyline, encodePolyline } from '../../shared/polyline';
import type { LatLon, Maneuver, ManeuverType, TurnDirection, WalkRoute } from '../../shared/types';
import { UpstreamError } from '../lib/errors';
import type { RequestLog } from '../lib/log';
import { acquireUpstreamSlot } from '../lib/upstream-guard';
import { upstreamJson } from '../lib/upstream';
import type { Env } from '../types';
import { routerTimeoutMs, type RouterBudget, type WalkParams } from './valhalla';

export const OSRM_HOST = 'routing.openstreetmap.de';
export const OSRM_FOOT_BASE = `https://${OSRM_HOST}/routed-foot/route/v1/foot`;
const PROVIDER = 'osrm-foot';

export interface OsrmStep {
  distance?: number;
  duration?: number;
  name?: string;
  maneuver?: { type?: string; modifier?: string; location?: [number, number] };
}

export interface OsrmResponse {
  code?: string;
  message?: string;
  routes?: Array<{ distance?: number; duration?: number; geometry?: string; legs?: Array<{ steps?: OsrmStep[] }> }>;
}

export function osrmUrl(p: Pick<WalkParams, 'from' | 'to'>): string {
  const c = (x: LatLon) => `${x.lon.toFixed(6)},${x.lat.toFixed(6)}`;
  return `${OSRM_FOOT_BASE}/${c(p.from)};${c(p.to)}?overview=full&geometries=polyline6&steps=true`;
}

export async function fetchOsrmFoot(p: WalkParams, env: Env, log?: RequestLog, budget?: RouterBudget): Promise<OsrmResponse> {
  if (!(await acquireUpstreamSlot(OSRM_HOST, budget?.maxWaitMs !== undefined ? { maxWaitMs: budget.maxWaitMs } : {}))) {
    log?.note('osrm-throttled');
    throw new UpstreamError(PROVIDER, 'throttled');
  }
  return upstreamJson<OsrmResponse>(osrmUrl(p), { provider: PROVIDER, timeoutMs: routerTimeoutMs(budget), env, ...(log ? { log } : {}) });
}

const TURNS = new Set(['turn', 'end of road', 'fork', 'roundabout', 'rotary', 'exit roundabout', 'exit rotary', 'roundabout turn']);
const CONTINUES = new Set(['continue', 'new name', 'merge', 'on ramp', 'off ramp']);
const MODIFIERS: Record<string, TurnDirection> = {
  left: 'left',
  right: 'right',
  'slight left': 'slight_left',
  'slight right': 'slight_right',
  'sharp left': 'sharp_left',
  'sharp right': 'sharp_right',
  straight: 'straight',
  uturn: 'uturn',
};

/** OSRM `maneuver.type` + `modifier` → Maneuver type/direction (api-contract §5.4 table). */
export function osrmType(type: string | undefined, modifier: string | undefined): { type: ManeuverType; direction?: TurnDirection } {
  const t = (type ?? '').toLowerCase();
  const dir = modifier ? MODIFIERS[modifier.toLowerCase()] : undefined;
  if (t === 'depart') return { type: 'depart' };
  if (t === 'arrive') return { type: 'arrive' };
  if (TURNS.has(t) || CONTINUES.has(t)) {
    return dir && dir !== 'straight' ? { type: 'turn', direction: dir } : { type: 'continue', direction: 'straight' };
  }
  return { type: 'continue' };
}

/** Nearest vertex at or after `from` (monotonic along the route). */
function nearestIndex(points: readonly LatLon[], p: LatLon, from: number): number {
  let best = from;
  let bestD = Infinity;
  for (let i = from; i < points.length; i++) {
    const d = haversineM(points[i], p);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

/** OSRM JSON → WalkRoute; throws on a non-Ok code or a geometry outside Catalunya. */
export function mapOsrm(raw: OsrmResponse): WalkRoute {
  if (raw?.code !== 'Ok') throw new UpstreamError(PROVIDER, raw?.code === 'NoRoute' ? 'http' : 'malformed');
  const r = raw.routes?.[0];
  const points = r?.geometry ? decodePolyline(r.geometry, 6) : [];
  if (points.length < 2 || !points.every(inCatalunya)) throw new UpstreamError(PROVIDER, 'malformed');
  const last = points.length - 1;
  const steps: Maneuver[] = [];
  let cursor = 0;
  for (const s of r?.legs?.[0]?.steps ?? []) {
    const loc = s.maneuver?.location;
    const location = loc ? { lat: loc[1], lon: loc[0] } : points[cursor];
    cursor = nearestIndex(points, location, cursor);
    const mapped = osrmType(s.maneuver?.type, s.maneuver?.modifier);
    const street = mapped.type === 'arrive' ? undefined : cleanStreetName(s.name);
    steps.push({
      type: mapped.type,
      ...(mapped.direction ? { direction: mapped.direction } : {}),
      distanceM: Math.max(0, Math.round(s.distance ?? 0)),
      ...(street ? { street } : {}),
      location: round6(location),
      geometryIndex: cursor,
    });
  }
  if (steps[0]?.type !== 'depart') steps.unshift({ type: 'depart', distanceM: 0, location: round6(points[0]), geometryIndex: 0 });
  if (steps[steps.length - 1]?.type !== 'arrive') steps.push({ type: 'arrive', distanceM: 0, location: round6(points[last]), geometryIndex: last });
  return {
    from: round6(points[0]),
    to: round6(points[last]),
    distanceM: Math.round(r?.distance ?? 0),
    durationS: Math.round(r?.duration ?? 0),
    geometry: encodePolyline(points, 6),
    steps: normalizeManeuvers(steps, points),
  };
}
