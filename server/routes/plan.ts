// GET /v1/plan (api-contract §4): TMB Planner → Transitous fallback → ≤ 3 walk + metro
// itineraries. Transitous is called only when the TMB Planner fails (timeout, auth, quota, 5xx,
// malformed) or returns no v1 itinerary (§4.6 step 2, §4.7); its stops are mapped to TMB / FGC
// StationIds and `source: transitous` makes S3 credit it. Both fail → 502 / 503 (TMB quota) /
// 504 (both timed out); no stale plans (departures in an old plan may already have left).
// `PLAN_PROVIDERS` (var, comma list, default `tmb-planner,transitous`) reorders or restricts the
// chain (`--var PLAN_PROVIDERS:transitous` forces the fallback in a local smoke test).
// The §4.6 FGC merge (TMB without FGC legs near an FGC station) is not needed: the TMB Planner
// returns FGC L6/L7/L8/L12 legs (Open check 1, Verified 2026-12-04).
import type { Hono } from 'hono';
import { haversineM } from '../../shared/geo';
import type { Itinerary, StationExit, StationId } from '../../shared/types';
import { cached, TTL, type CacheStore, type Fetched } from '../lib/cache';
import { stationIndex } from '../lib/data';
import { envelopeResponse } from '../lib/envelope';
import { badRequest, UpstreamError } from '../lib/errors';
import { attachExits, rankItineraries, stationsNeedingExits } from '../lib/itineraries';
import type { RequestLog } from '../lib/log';
import { limit, route } from '../lib/middleware';
import type { StationIndex } from '../lib/station-index';
import { parseBool, parseLatLon, parseTime, roundedKey } from '../lib/validate';
import { fetchTmbPlan, mapTmbPlan, MAX_ITINERARIES, type PlanParams } from '../providers/tmb-planner';
import { fetchTransitous, mapTransitousPlan } from '../providers/transitous';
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
  return attachStationExits(itineraries, env, log, index, store);
}

/**
 * §4.6 step 5 for any planner: reads the exits of the stations that need them (same code and
 * cache as /stations/:id/exits, EXITS_BUDGET_MS for the whole step) and attaches `entrance` /
 * `exit` to the SUBWAY legs. Exits not read in time → the fields are omitted (the client picks).
 */
export async function attachStationExits(itineraries: Itinerary[], env: Env, log?: RequestLog, index: StationIndex = stationIndex, store?: CacheStore): Promise<Itinerary[]> {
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

/** Transitous call + mapping (v1 lines only, stops → StationIds) + ranking + entrance/exit attachment. */
export async function planWithTransitous(params: PlanParams, env: Env, log?: RequestLog, index: StationIndex = stationIndex, store?: CacheStore): Promise<Itinerary[]> {
  const raw = await fetchTransitous(params, env, log);
  const itineraries = rankItineraries(await mapTransitousPlan(raw, { index, ...(log ? { log } : {}) }), params.arriveBy).slice(0, MAX_ITINERARIES);
  return attachStationExits(itineraries, env, log, index, store);
}

export type Planner = 'tmb-planner' | 'transitous';
export const DEFAULT_PLANNERS: readonly Planner[] = ['tmb-planner', 'transitous'];

/** The planner chain from the `PLAN_PROVIDERS` var (unknown names ignored; empty → default). */
export function planProviders(env: Env): Planner[] {
  const list = (env.PLAN_PROVIDERS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s): s is Planner => s === 'tmb-planner' || s === 'transitous');
  return list.length ? [...new Set(list)] : [...DEFAULT_PLANNERS];
}

/**
 * The planner chain (api-contract §4.7): the first planner with ≥ 1 v1 itinerary wins. If one
 * answered "no route" and the rest failed or were empty too, the answer is `[]` (negative cache).
 * All failed: 504 if every one timed out, 503 if the TMB Planner hit its quota, else 502.
 */
export async function planWithFallback(params: PlanParams, env: Env, log?: RequestLog, index: StationIndex = stationIndex, store?: CacheStore): Promise<Fetched<Itinerary[]>> {
  const failures: Array<{ planner: Planner; error: unknown }> = [];
  let empty: Planner | undefined;
  for (const planner of planProviders(env)) {
    try {
      const data = planner === 'tmb-planner' ? await planWithTmb(params, env, log, index, store) : await planWithTransitous(params, env, log, index, store);
      if (data.length) {
        if (planner === 'transitous') log?.note(failures.length ? 'transitous-fallback-after-error' : 'transitous-fallback-after-empty');
        return { data, source: planner };
      }
      empty ??= planner;
    } catch (error) {
      failures.push({ planner, error });
    }
  }
  if (empty) return { data: [], source: empty };
  const errors = failures.map((f) => f.error);
  const upstream = errors.filter((e): e is UpstreamError => e instanceof UpstreamError);
  if (upstream.length === errors.length && upstream.every((e) => e.kind === 'timeout')) throw upstream[0];
  const tmb = failures.find((f) => f.planner === 'tmb-planner')?.error;
  if (tmb instanceof UpstreamError && tmb.kind === 'quota') throw tmb;
  throw new UpstreamError('plan', 'http');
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
      params: {
        from: roundedKey(from, 4),
        to: roundedKey(to, 4),
        minute: Math.floor(time / 60_000),
        arriveBy,
        // A non-default planner chain is part of the key (a forced fallback never reads the default's cache).
        ...(planProviders(c.env).join(',') !== DEFAULT_PLANNERS.join(',') ? { chain: planProviders(c.env).join(',') } : {}),
      },
      ttlS: TTL.plan.fresh,
      negativeTtlS: TTL.plan.negative,
      isEmpty: (d) => d.length === 0,
      store,
      fetch: () => planWithFallback(params, c.env, log, stationIndex, store),
    });
    log.cache = r.cache;
    return envelopeResponse(r.envelope, r.cache, 'no-store');
  });
}
