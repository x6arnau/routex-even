// GET /v1/stations/:stationId/exits and /transfers (api-contract §7).
// TMB: Transit accessos/fisics and corresp, cached 7 d with a 30 d last-good copy.
// FGC: exits are [] until the OSM extract lands (slice 6); transfers come from the curated table.
import type { Hono } from 'hono';
import { V1_LINE_NAMES } from '../../shared/lines';
import type { ApiEnvelope, StationExit, StationId, TransferInfo } from '../../shared/types';
import { cached, TTL, type CachedResult, type CacheStore } from '../lib/cache';
import { curatedFile, stationIndex } from '../lib/data';
import { envelopeResponse } from '../lib/envelope';
import { notFound } from '../lib/errors';
import type { RequestLog } from '../lib/log';
import { limit, route } from '../lib/middleware';
import type { StationIndex } from '../lib/station-index';
import { parseStationId } from '../lib/validate';
import { composeTransfers, type CuratedFile } from '../lib/transfers';
import { fetchTmbExits, fetchTmbTransfers } from '../providers/tmb-transit';
import type { AppEnv, Env } from '../types';

const STATIC_CACHE_CONTROL = `public, max-age=${TTL.exits.fresh}`;

/** Exits of a known station (shared by /exits and /plan's entrance/exit attachment). */
export async function getStationExits(
  stationId: StationId,
  env: Env,
  log?: RequestLog,
  index: StationIndex = stationIndex,
  store?: CacheStore,
): Promise<CachedResult<StationExit[]>> {
  if (stationId.startsWith('FGC:')) {
    const builtAt = index.fgcBuiltAt();
    return { envelope: { data: [], source: 'osm-exits', fetchedAt: Date.now(), ...(builtAt ? { sourceUpdatedAt: builtAt } : {}) }, cache: 'BYPASS' };
  }
  return cached<StationExit[]>({
    route: 'exits',
    params: { id: stationId },
    ttlS: TTL.exits.fresh,
    lastGoodTtlS: TTL.exits.lastGood,
    negativeTtlS: TTL.exits.negative,
    isEmpty: (d) => d.length === 0,
    durable: true,
    ...(store ? { store } : {}),
    fetch: async () => {
      const r = await fetchTmbExits(stationId, env, log);
      const updated = r.sourceUpdatedAt ?? index.tmbDataDate();
      return { data: r.exits, source: 'tmb-transit', ...(updated !== undefined ? { sourceUpdatedAt: updated } : {}) };
    },
  });
}

/** Transfers at a known station: TMB corresp (cached) merged with the curated table and defaults. */
export async function getStationTransfers(
  stationId: StationId,
  env: Env,
  log?: RequestLog,
  index: StationIndex = stationIndex,
  curated: CuratedFile = curatedFile,
  store?: CacheStore,
): Promise<CachedResult<TransferInfo[]>> {
  const station = index.get(stationId);
  if (!station) throw notFound('Unknown station.', 'stationId');
  const finish = (tmb: ApiEnvelope<TransferInfo[]> | null, cache: CachedResult<TransferInfo[]>['cache']): CachedResult<TransferInfo[]> => {
    const { data, source } = composeTransfers(stationId, station, tmb?.data ?? [], curated, V1_LINE_NAMES);
    return {
      envelope: {
        data,
        source,
        fetchedAt: tmb?.fetchedAt ?? Date.now(),
        ...(tmb?.sourceUpdatedAt !== undefined ? { sourceUpdatedAt: tmb.sourceUpdatedAt } : {}),
        ...(tmb?.stale ? { stale: true as const } : {}),
      },
      cache,
    };
  };
  if (!stationId.startsWith('TMB:')) return finish(null, 'BYPASS');
  try {
    const r = await cached<TransferInfo[]>({
      route: 'transfers',
      params: { id: stationId },
      ttlS: TTL.transfers.fresh,
      lastGoodTtlS: TTL.transfers.lastGood,
      negativeTtlS: TTL.transfers.negative,
      isEmpty: (d) => d.length === 0,
      durable: true,
      ...(store ? { store } : {}),
      fetch: async () => {
        const t = await fetchTmbTransfers(stationId, station, index, env, log);
        return { data: t.transfers, source: 'tmb-transit', ...(t.sourceUpdatedAt !== undefined ? { sourceUpdatedAt: t.sourceUpdatedAt } : {}) };
      },
    });
    return finish(r.envelope, r.cache);
  } catch {
    // TMB down and no last-good copy: curated rows + defaults still answer (api-contract §7.2).
    log?.note('transfers-curated-only');
    return finish(null, 'BYPASS');
  }
}

export function registerStations(app: Hono<AppEnv>): void {
  app.get('/stations/:stationId/exits', route('/v1/stations/:id/exits'), limit('default'), async (c) => {
    const log = c.get('log');
    const id = parseStationId(c.req.param('stationId'));
    if (!stationIndex.get(id)) throw notFound('Unknown station.', 'stationId');
    const r = await getStationExits(id, c.env, log, stationIndex, c.get('cache'));
    log.cache = r.cache;
    return envelopeResponse(r.envelope, r.cache, STATIC_CACHE_CONTROL);
  });

  app.get('/stations/:stationId/transfers', route('/v1/stations/:id/transfers'), limit('default'), async (c) => {
    const log = c.get('log');
    const id = parseStationId(c.req.param('stationId'));
    const r = await getStationTransfers(id, c.env, log, stationIndex, curatedFile, c.get('cache'));
    log.cache = r.cache;
    return envelopeResponse(r.envelope, r.cache, STATIC_CACHE_CONTROL);
  });
}
