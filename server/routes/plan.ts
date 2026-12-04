// GET /v1/plan (api-contract §4): TMB Planner → ≤ 3 walk + metro itineraries.
// Transitous fallback arrives in slice 5; until then a TMB failure is a 502/503/504 (no stale
// plans: departures in an old plan may already have left).
import type { Hono } from 'hono';
import { haversineM } from '../../shared/geo';
import type { Itinerary, StationExit, StationId } from '../../shared/types';
import { cached, TTL, type CacheStore } from '../lib/cache';
import { stationIndex } from '../lib/data';
import { envelopeResponse } from '../lib/envelope';
import { badRequest } from '../lib/errors';
import { attachExits, rankItineraries, stationsNeedingExits } from '../lib/itineraries';
import type { RequestLog } from '../lib/log';
import { limit, route } from '../lib/middleware';
import type { StationIndex } from '../lib/station-index';
import { parseBool, parseLatLon, parseTime, roundedKey } from '../lib/validate';
import { fetchTmbPlan, mapTmbPlan, MAX_ITINERARIES, type PlanParams } from '../providers/tmb-planner';
import type { AppEnv, Env } from '../types';
import { getStationExits } from './stations';

/** Whole budget for reading the exits needed to name entrances/exits (api-contract §4.6 step 5). */
export const EXITS_BUDGET_MS = 1500;
/** Below the arrival radius a plan makes no sense (api-contract §4.1). */
export const MIN_TRIP_M = 20;

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      () => {
        clearTimeout(timer);
        resolve(undefined);
      },
    );
  });
}

/** Planner call + mapping + ranking + entrance/exit attachment. */
export async function planWithTmb(params: PlanParams, env: Env, log?: RequestLog, index: StationIndex = stationIndex, store?: CacheStore): Promise<Itinerary[]> {
  const raw = await fetchTmbPlan(params, env, log);
  const itineraries = rankItineraries(await mapTmbPlan(raw, { index, ...(log ? { log } : {}) }), params.arriveBy).slice(0, MAX_ITINERARIES);
  const ids = stationsNeedingExits(itineraries);
  if (!ids.length) return itineraries;
  const results = await withTimeout(
    Promise.all(ids.map((id) => getStationExits(id as StationId, env, log, index, store).then((r) => r.envelope.data, () => undefined))),
    EXITS_BUDGET_MS,
  );
  if (!results) log?.note('exits-budget-exceeded');
  const exits = new Map<string, StationExit[]>();
  ids.forEach((id, i) => {
    const list = results?.[i];
    if (list) exits.set(id, list);
  });
  return attachExits(itineraries, exits);
}

export function registerPlan(app: Hono<AppEnv>): void {
  app.get('/plan', route('/v1/plan'), limit('plan'), async (c) => {
    const log = c.get('log');
    const from = parseLatLon(c.req.query('from'), 'from');
    const to = parseLatLon(c.req.query('to'), 'to');
    if (haversineM(from, to) < MIN_TRIP_M) throw badRequest(`'to' must be at least ${MIN_TRIP_M} m from 'from'.`, 'to');
    const time = parseTime(c.req.query('time'), Date.now());
    const arriveBy = parseBool(c.req.query('arriveBy'), 'arriveBy', false);
    const params: PlanParams = { from, to, time, arriveBy };
    const store = c.get('cache');
    const r = await cached<Itinerary[]>({
      route: 'plan',
      params: { from: roundedKey(from, 4), to: roundedKey(to, 4), minute: Math.floor(time / 60_000), arriveBy },
      ttlS: TTL.plan.fresh,
      negativeTtlS: TTL.plan.negative,
      isEmpty: (d) => d.length === 0,
      store,
      fetch: async () => ({ data: await planWithTmb(params, c.env, log, stationIndex, store), source: 'tmb-planner' }),
    });
    log.cache = r.cache;
    return envelopeResponse(r.envelope, r.cache, 'no-store');
  });
}
