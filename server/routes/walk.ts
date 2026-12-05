// GET /v1/walk?from&to&lang (api-contract §5): pedestrian route with turn-by-turn maneuvers for
// one WALK leg or a reroute. Valhalla (FOSSGIS) → OSRM foot (FOSSGIS) → 502/504; the client's
// third tier derives turns from the leg shape (ADR-008). Each router: ≤ 1 request/s
// (upstream-guard), the Routex User-Agent. The whole chain answers within WALK_BUDGET_MS (5 s,
// below the client's 6 s /walk timeout, api-contract §2.12): the first router may wait ≤ 1 s for
// its slot and must answer within 3.5 s of its start (slot wait included), so a fallback always
// keeps ≥ 1.5 s; the last router gets the rest (slot wait ≤ 2 s, request ≤ 4 s, never past the
// budget). A router with < 1 s left is skipped (counted as a timeout).
// Cache 10 min (from/to rounded to 5 decimals + lang), last-good 24 h, 30 s error marker.
// `WALK_ROUTERS` (var, comma list, default `valhalla,osrm-foot`) reorders or restricts the chain
// (`--var WALK_ROUTERS:osrm-foot` forces the fallback in a local smoke test).
import type { Hono } from 'hono';
import { haversineM } from '../../shared/geo';
import type { WalkRoute } from '../../shared/types';
import { cached, TTL, type CacheStore } from '../lib/cache';
import { envelopeResponse } from '../lib/envelope';
import { badRequest, UpstreamError } from '../lib/errors';
import { guardNow, UPSTREAM_MAX_WAIT_MS } from '../lib/upstream-guard';
import type { RequestLog } from '../lib/log';
import { limit, route } from '../lib/middleware';
import { parseLatLon, roundedKey } from '../lib/validate';
import { fetchOsrmFoot, mapOsrm } from '../providers/osrm-foot';
import { fetchValhalla, mapValhalla, type RouterBudget, type WalkParams } from '../providers/valhalla';
import type { AppEnv, Env } from '../types';

/** Straight line between the ends (api-contract §5.1). */
export const WALK_MIN_M = 5;
export const WALK_MAX_M = 5000;

export type WalkRouter = 'valhalla' | 'osrm-foot';
export const DEFAULT_WALK_ROUTERS: readonly WalkRouter[] = ['valhalla', 'osrm-foot'];

/** The router chain from the `WALK_ROUTERS` var (unknown names ignored; empty → default). */
export function walkRouters(env: Env): WalkRouter[] {
  const list = (env.WALK_ROUTERS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s): s is WalkRouter => s === 'valhalla' || s === 'osrm-foot');
  return list.length ? [...new Set(list)] : [...DEFAULT_WALK_ROUTERS];
}

const ROUTERS: Record<WalkRouter, (p: WalkParams, env: Env, log: RequestLog | undefined, budget: RouterBudget) => Promise<WalkRoute>> = {
  valhalla: async (p, env, log, budget) => mapValhalla(await fetchValhalla(p, env, log, budget)),
  'osrm-foot': async (p, env, log, budget) => mapOsrm(await fetchOsrmFoot(p, env, log, budget)),
};

/** Whole /walk chain (api-contract §2.12): below the client's 6 s /walk timeout. */
export const WALK_BUDGET_MS = 5000;
/** A router that is not the last: slot wait ≤ 1 s, done ≤ 3.5 s after its start (leaving ≥ 1.5 s). */
export const WALK_FIRST_MAX_WAIT_MS = 1000;
export const WALK_FIRST_TIMEOUT_MS = 2500;
/** A router with less than this left in the budget is not tried. */
export const WALK_MIN_ATTEMPT_MS = 1000;

/**
 * The router chain: the first router that answers wins, all within WALK_BUDGET_MS. When all
 * fail: only local throttles → that 503 (short Retry-After, no error marker); every real
 * failure a timeout (a router skipped for lack of budget counts as one) → 504; else the last
 * real failure (502 / 503).
 */
export async function walkWithFallback(p: WalkParams, env: Env, log?: RequestLog): Promise<{ data: WalkRoute; source: WalkRouter }> {
  const failures: unknown[] = [];
  const chain = walkRouters(env);
  const deadline = guardNow() + WALK_BUDGET_MS;
  for (const [i, router] of chain.entries()) {
    const now = guardNow();
    const left = deadline - now;
    if (left < WALK_MIN_ATTEMPT_MS) {
      log?.note(`walk-budget-skip-${router}`);
      failures.push(new UpstreamError(router, 'timeout'));
      continue;
    }
    const last = i === chain.length - 1;
    // Each router may wait for its slot only as long as it still leaves WALK_MIN_ATTEMPT_MS to answer.
    const budget: RouterBudget = last
      ? { maxWaitMs: Math.min(UPSTREAM_MAX_WAIT_MS, left - WALK_MIN_ATTEMPT_MS), endsAt: deadline }
      : { maxWaitMs: Math.min(WALK_FIRST_MAX_WAIT_MS, left - WALK_MIN_ATTEMPT_MS), endsAt: Math.min(deadline, now + WALK_FIRST_MAX_WAIT_MS + WALK_FIRST_TIMEOUT_MS) };
    try {
      const data = await ROUTERS[router](p, env, log, budget);
      if (failures.length) log?.note(`walk-fallback-${router}`);
      return { data, source: router };
    } catch (error) {
      failures.push(error);
    }
  }
  const ups = failures.filter((e): e is UpstreamError => e instanceof UpstreamError);
  const real = failures.filter((e) => !(e instanceof UpstreamError && e.kind === 'throttled'));
  if (!real.length && ups.length) throw ups[ups.length - 1];
  const realUps = real.filter((e): e is UpstreamError => e instanceof UpstreamError);
  if (realUps.length && realUps.length === real.length && realUps.every((e) => e.kind === 'timeout')) throw realUps[realUps.length - 1];
  const lastReal = real[real.length - 1];
  if (lastReal instanceof UpstreamError && lastReal.kind !== 'timeout') throw lastReal;
  throw new UpstreamError('walk', 'http');
}

export function parseLang(raw: string | undefined): 'es' | 'en' {
  if (raw === undefined || raw === '') return 'es';
  if (raw === 'es' || raw === 'en') return raw;
  throw badRequest("'lang' must be 'es' or 'en'.", 'lang');
}

export async function getWalk(p: WalkParams, env: Env, store: CacheStore, log?: RequestLog) {
  // A non-default router chain is part of the key (a forced fallback never reads the default's cache).
  const chain = walkRouters(env).join(',');
  return cached<WalkRoute>({
    route: 'walk',
    params: { from: roundedKey(p.from, 5), to: roundedKey(p.to, 5), lang: p.lang, ...(chain !== DEFAULT_WALK_ROUTERS.join(',') ? { chain } : {}) },
    ttlS: TTL.walk.fresh,
    lastGoodTtlS: TTL.walk.lastGood,
    store,
    fetch: () => walkWithFallback(p, env, log),
  });
}

export function registerWalk(app: Hono<AppEnv>): void {
  app.get('/walk', route('/v1/walk'), limit('walk'), async (c) => {
    const log = c.get('log');
    const from = parseLatLon(c.req.query('from'), 'from');
    const to = parseLatLon(c.req.query('to'), 'to');
    const d = haversineM(from, to);
    if (d < WALK_MIN_M || d > WALK_MAX_M) throw badRequest(`'to' must be between ${WALK_MIN_M} m and ${WALK_MAX_M} m from 'from'.`, 'to');
    const lang = parseLang(c.req.query('lang'));
    const r = await getWalk({ from, to, lang }, c.env, c.get('cache'), log);
    log.cache = r.cache;
    return envelopeResponse(r.envelope, r.cache, `public, max-age=${TTL.walk.fresh}`);
  });
}
