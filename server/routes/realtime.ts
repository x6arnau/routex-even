// GET /v1/realtime/metro/:stationCode (TMB iMetro) and /v1/realtime/fgc/:stopId (FGC GTFS-RT),
// api-contract §6. Route cache 15 s, last-good 2 min (past arrivals removed), 30 s upstream-error
// marker (§2.10); responses are `Cache-Control: no-store`. Every answer — fresh, cached or stale —
// goes through finalizeArrivals: sorted, ≥ now − 30 s, ≤ 3 per (line, headsign), ≤ 12.
import type { Hono } from 'hono';
import type { ApiEnvelope, Arrival } from '../../shared/types';
import { finalizeArrivals } from '../lib/arrivals';
import { cached, cacheKey, type CacheStore } from '../lib/cache';
import { stationIndex } from '../lib/data';
import { envelopeResponse, type CacheStatus } from '../lib/envelope';
import { badRequest, notFound, toHttpError, UpstreamError } from '../lib/errors';
import type { RequestLog } from '../lib/log';
import { limit, route } from '../lib/middleware';
import type { StationIndex } from '../lib/station-index';
import { fgcArrivals, getFgcSnapshot } from '../providers/fgc-gtfsrt';
import { fetchImetro, mapImetro } from '../providers/tmb-imetro';
import type { AppEnv, Env } from '../types';

export const REALTIME_TTL = { fresh: 15, lastGood: 120 } as const;
const NO_STORE = 'no-store';

const METRO_CODE_RE = /^\d{3,4}$/;
const FGC_STOP_RE = /^[A-Z]{2}\d{0,2}$/;

export interface RealtimeResult {
  envelope: ApiEnvelope<Arrival[]>;
  cache: CacheStatus;
}

function finalize(r: RealtimeResult, now: number): RealtimeResult {
  return { ...r, envelope: { ...r.envelope, data: finalizeArrivals(r.envelope.data, now) } };
}

/** TMB iMetro arrivals for one line-station code (404 when the index does not know it). */
export async function metroArrivals(code: string, env: Env, store: CacheStore, log?: RequestLog, index: StationIndex = stationIndex): Promise<RealtimeResult> {
  if (!METRO_CODE_RE.test(code)) throw badRequest("'stationCode' must be 3–4 digits.", 'stationCode');
  if (!index.byTmbCode(code)) throw notFound('Unknown station code.', 'stationCode');
  const r = await cached<Arrival[]>({
    route: 'realtime-metro',
    params: { code },
    ttlS: REALTIME_TTL.fresh,
    lastGoodTtlS: REALTIME_TTL.lastGood,
    isEmpty: (d) => d.length === 0,
    store,
    fetch: async () => {
      let raw;
      try {
        raw = await fetchImetro(code, env, log);
      } catch (error) {
        // Bad or missing keys: a configuration error, never retried by the client as a 4xx.
        if (error instanceof UpstreamError && error.kind === 'auth') log?.note('tmb-config-error');
        throw error;
      }
      const mapped = mapImetro(raw, code);
      return {
        data: finalizeArrivals(mapped.arrivals, Date.now()),
        source: 'tmb-imetro',
        ...(mapped.sourceUpdatedAt !== undefined ? { sourceUpdatedAt: mapped.sourceUpdatedAt } : {}),
      };
    },
  });
  return finalize(r, Date.now());
}

/** FGC arrivals at a station (2 letters) or platform, from the shared trip-updates snapshot. */
export async function fgcStopArrivals(stopId: string, env: Env, store: CacheStore, log?: RequestLog, index: StationIndex = stationIndex): Promise<RealtimeResult> {
  if (!FGC_STOP_RE.test(stopId)) throw badRequest("'stopId' must be an FGC stop id (e.g. PR or PR1).", 'stopId');
  const stationId = index.byFgcStop(stopId);
  if (!stationId || !index.get(stationId)) throw notFound('Unknown FGC stop.', 'stopId');
  if (stopId.length > 2 && !(index.get(stationId)?.stops ?? []).includes(stopId)) throw notFound('Unknown FGC platform.', 'stopId');

  const freshKey = await cacheKey('realtime-fgc', { stop: stopId });
  const hit = await store.get<ApiEnvelope<Arrival[]>>(freshKey);
  if (hit) return finalize({ envelope: hit, cache: 'HIT' }, Date.now());

  let snap;
  try {
    snap = await getFgcSnapshot(env, store, log);
  } catch (error) {
    throw toHttpError(error);
  }
  const { snapshot, stale } = snap;
  const envelope: ApiEnvelope<Arrival[]> = {
    data: finalizeArrivals(fgcArrivals(snapshot.value, stopId, index), Date.now()),
    source: 'fgc-gtfsrt',
    fetchedAt: snapshot.fetchedAt,
    ...(snapshot.sourceUpdatedAt ? { sourceUpdatedAt: snapshot.sourceUpdatedAt } : {}),
    ...(stale ? { stale: true as const } : {}),
  };
  await store.put(freshKey, envelope, REALTIME_TTL.fresh);
  return { envelope, cache: stale ? 'STALE' : snap.cache === 'HIT' ? 'HIT' : 'MISS' };
}

export function registerRealtime(app: Hono<AppEnv>): void {
  app.get('/realtime/metro/:stationCode', route('/v1/realtime/metro/:code'), limit('realtime'), async (c) => {
    const log = c.get('log');
    const r = await metroArrivals(c.req.param('stationCode'), c.env, c.get('cache'), log);
    log.cache = r.cache;
    return envelopeResponse(r.envelope, r.cache, NO_STORE);
  });

  app.get('/realtime/fgc/:stopId', route('/v1/realtime/fgc/:stopId'), limit('realtime'), async (c) => {
    const log = c.get('log');
    const r = await fgcStopArrivals(c.req.param('stopId'), c.env, c.get('cache'), log);
    log.cache = r.cache;
    return envelopeResponse(r.envelope, r.cache, NO_STORE);
  });
}
