// Valhalla on the FOSSGIS server (api-contract §5.4, data-sources "Valhalla"): pedestrian
// costing, polyline6 shape, maneuvers with street names. ≤ 1 request/s (upstream-guard), the
// Routex User-Agent (upstream.ts), ≤ 4 s timeout cut to the /walk chain budget (routes/walk.ts). The Worker rebuilds the request from validated
// coordinates; nothing from the client query string is forwarded.
import { bearingChange, classifyTurn, cleanStreetName, normalizeManeuvers } from '../../shared/maneuvers';
import { inCatalunya, round6 } from '../../shared/geo';
import { decodePolyline, encodePolyline } from '../../shared/polyline';
import type { LatLon, Maneuver, ManeuverType, TurnDirection, WalkRoute } from '../../shared/types';
import { UpstreamError } from '../lib/errors';
import type { RequestLog } from '../lib/log';
import { acquireUpstreamSlot, guardNow } from '../lib/upstream-guard';
import { TIMEOUTS, upstreamJson } from '../lib/upstream';
import type { Env } from '../types';

export const VALHALLA_HOST = 'valhalla1.openstreetmap.de';
export const VALHALLA_URL = `https://${VALHALLA_HOST}/route`;
const PROVIDER = 'valhalla';

export interface WalkParams {
  from: LatLon;
  to: LatLon;
  lang: 'es' | 'en';
}

export interface ValhallaManeuver {
  type: number;
  instruction?: string;
  street_names?: string[];
  /** Kilometres (units=kilometers). */
  length?: number;
  time?: number;
  begin_shape_index?: number;
  end_shape_index?: number;
}

export interface ValhallaResponse {
  trip?: {
    status?: number;
    legs?: Array<{ shape?: string; maneuvers?: ValhallaManeuver[]; summary?: { length?: number; time?: number } }>;
    summary?: { length?: number; time?: number };
  };
  error_code?: number;
  error?: string;
}

/** The `json=` request body (api-contract §5.4). */
export function valhallaRequest(p: WalkParams): Record<string, unknown> {
  return {
    locations: [
      { lat: Number(p.from.lat.toFixed(6)), lon: Number(p.from.lon.toFixed(6)) },
      { lat: Number(p.to.lat.toFixed(6)), lon: Number(p.to.lon.toFixed(6)) },
    ],
    costing: 'pedestrian',
    directions_options: { units: 'kilometers', language: p.lang === 'en' ? 'en-US' : 'es-ES' },
  };
}

export function valhallaUrl(p: WalkParams): string {
  return `${VALHALLA_URL}?json=${encodeURIComponent(JSON.stringify(valhallaRequest(p)))}`;
}

/**
 * Time limits of one router call inside the /walk chain budget (routes/walk.ts): the longest
 * wait for this host's 1 req/s slot, and the latest moment the answer is still useful.
 */
export interface RouterBudget {
  maxWaitMs?: number;
  /** Guard-clock time by which the call must end (the request timeout is cut to fit). */
  endsAt?: number;
}

/** The request timeout left after the slot wait: TIMEOUTS.walk, cut to the budget's end. */
export function routerTimeoutMs(budget: RouterBudget | undefined): number {
  return budget?.endsAt === undefined ? TIMEOUTS.walk : Math.max(1, Math.min(TIMEOUTS.walk, budget.endsAt - guardNow()));
}

export async function fetchValhalla(p: WalkParams, env: Env, log?: RequestLog, budget?: RouterBudget): Promise<ValhallaResponse> {
  if (!(await acquireUpstreamSlot(VALHALLA_HOST, budget?.maxWaitMs !== undefined ? { maxWaitMs: budget.maxWaitMs } : {}))) {
    log?.note('valhalla-throttled');
    throw new UpstreamError(PROVIDER, 'throttled');
  }
  return upstreamJson<ValhallaResponse>(valhallaUrl(p), { provider: PROVIDER, timeoutMs: routerTimeoutMs(budget), env, ...(log ? { log } : {}) });
}

const TYPES: Record<number, { type: ManeuverType; direction?: TurnDirection }> = {
  1: { type: 'depart' },
  2: { type: 'depart' },
  3: { type: 'depart' },
  4: { type: 'arrive' },
  5: { type: 'arrive' },
  6: { type: 'arrive' },
  7: { type: 'continue', direction: 'straight' },
  8: { type: 'continue', direction: 'straight' },
  17: { type: 'continue', direction: 'straight' },
  22: { type: 'continue', direction: 'straight' },
  9: { type: 'turn', direction: 'slight_right' },
  16: { type: 'turn', direction: 'slight_left' },
  10: { type: 'turn', direction: 'right' },
  15: { type: 'turn', direction: 'left' },
  11: { type: 'turn', direction: 'sharp_right' },
  14: { type: 'turn', direction: 'sharp_left' },
  12: { type: 'turn', direction: 'uturn' },
  13: { type: 'turn', direction: 'uturn' },
  // 23 StayRight / 24 StayLeft: collapsed into the previous step by the §5.2 rules (same street).
  23: { type: 'continue' },
  24: { type: 'continue' },
  39: { type: 'elevator' },
  40: { type: 'stairs' },
  41: { type: 'stairs' },
};

/** Valhalla maneuver type → Maneuver type/direction (api-contract §5.4 table). */
export function valhallaType(t: number, points: readonly LatLon[], at: number): { type: ManeuverType; direction?: TurnDirection } {
  if (t === 26 || t === 27) {
    const dir = classifyTurn(bearingChange(points, at, at) ?? 0);
    return dir ? { type: 'turn', direction: dir } : { type: 'continue', direction: 'straight' };
  }
  return TYPES[t] ?? { type: 'continue' };
}

/** Valhalla JSON → WalkRoute (polyline6 geometry, normalized maneuvers); throws on garbage. */
export function mapValhalla(raw: ValhallaResponse): WalkRoute {
  const leg = raw?.trip?.legs?.[0];
  const points = leg?.shape ? decodePolyline(leg.shape, 6) : [];
  if (points.length < 2 || !points.every(inCatalunya)) throw new UpstreamError(PROVIDER, 'malformed');
  const last = points.length - 1;
  const steps: Maneuver[] = [];
  for (const m of leg?.maneuvers ?? []) {
    const at = Math.min(last, Math.max(0, Math.round(m.begin_shape_index ?? 0)));
    const mapped = valhallaType(Number(m.type), points, at);
    const street = mapped.type === 'arrive' ? undefined : cleanStreetName(m.street_names?.[0]);
    steps.push({
      type: mapped.type,
      ...(mapped.direction ? { direction: mapped.direction } : {}),
      distanceM: Math.max(0, Math.round((m.length ?? 0) * 1000)),
      ...(street ? { street } : {}),
      ...(m.instruction ? { instruction: m.instruction } : {}),
      location: round6(points[at]),
      geometryIndex: at,
    });
  }
  if (steps[0]?.type !== 'depart') steps.unshift({ type: 'depart', distanceM: 0, location: round6(points[0]), geometryIndex: 0 });
  if (steps[steps.length - 1]?.type !== 'arrive') steps.push({ type: 'arrive', distanceM: 0, location: round6(points[last]), geometryIndex: last });
  const summary = raw.trip?.summary ?? leg?.summary ?? {};
  return {
    from: round6(points[0]),
    to: round6(points[last]),
    distanceM: Math.round((summary.length ?? 0) * 1000),
    durationS: Math.round(summary.time ?? 0),
    geometry: encodePolyline(points, 6),
    steps: normalizeManeuvers(steps, points),
  };
}
