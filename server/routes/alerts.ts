// GET /v1/alerts?lines&lang (api-contract §8.1): TMB metro alerts from ATM / T-mobilitat and FGC
// alerts from the FGC GTFS-RT alerts feed, merged.
//
//  - Feeds: ATM through the route cache (`atm-alerts`, 60 s fresh, 30 min last-good, 30 s error
//    marker; one language-neutral copy for every request); FGC through its central snapshot
//    (5 min, 30 min last-good; server/providers/fgc-alerts.ts).
//  - The answer per normalized (lines, lang) is cached 60 s (`alerts`); a stale answer 30 s.
//  - One feed fails → 200 with the other feed plus the failed feed's last-good copy (`stale: true`
//    when one was used); with no copy the failed feed simply contributes nothing. Both fail with
//    nothing cached → 502 (the HUD shows no banner; alerts are advisory).
//  - `Cache-Control: no-store` towards the client; `X-Cache` HIT / MISS / STALE.
import type { Hono } from 'hono';
import { V1_LINE_NAMES, expandLine } from '../../shared/lines';
import type { ApiEnvelope, ServiceAlert } from '../../shared/types';
import { toServiceAlerts, type AlertLang, type FeedAlert } from '../lib/alerts';
import { cached, cacheKey, type CacheStore } from '../lib/cache';
import { envelopeResponse, type CacheStatus } from '../lib/envelope';
import { badRequest, HttpError, toHttpError } from '../lib/errors';
import type { RequestLog } from '../lib/log';
import { limit, route } from '../lib/middleware';
import { atmFeedTime, fetchAtmAlerts, mapAtmAlerts } from '../providers/atm-alerts';
import { getFgcAlertsSnapshot } from '../providers/fgc-alerts';
import type { AppEnv, Env } from '../types';

export const ALERTS_TTL = { fresh: 60, stale: 30, lastGood: 1800 } as const;
const NO_STORE = 'no-store';
const MAX_LINES = 10;
const LINE_RE = /^L\d{1,2}[NS]?$/;

/** `lines` → sorted, de-duplicated v1 names (L9 / L10 expand to both branches); none = every v1 line. */
export function parseAlertLines(raw: string | undefined): string[] {
  if (raw === undefined || raw.trim() === '') return [...V1_LINE_NAMES].sort();
  const parts = raw.split(',').map((p) => p.trim().toUpperCase()).filter(Boolean);
  if (parts.length > MAX_LINES) throw badRequest(`'lines' takes at most ${MAX_LINES} lines.`, 'lines');
  for (const p of parts) if (!LINE_RE.test(p)) throw badRequest("'lines' must be line names like L1,L6,L9N.", 'lines');
  // Names outside the v1 set are ignored (api-contract §8.1); none left = nothing to report.
  return [...new Set(parts.flatMap((p) => expandLine(p)))].sort();
}

export function parseAlertLang(raw: string | undefined): AlertLang {
  if (raw === undefined || raw === '') return 'es';
  if (raw === 'es' || raw === 'en') return raw;
  throw badRequest("'lang' must be 'es' or 'en'.", 'lang');
}

interface FeedPart {
  alerts: FeedAlert[];
  fetchedAt: number;
  sourceUpdatedAt?: number;
  stale: boolean;
}

async function atmPart(env: Env, store: CacheStore, log?: RequestLog): Promise<FeedPart> {
  const r = await cached<FeedAlert[]>({
    route: 'atm-alerts',
    params: { v: 1 },
    ttlS: ALERTS_TTL.fresh,
    lastGoodTtlS: ALERTS_TTL.lastGood,
    store,
    fetch: async () => {
      const feed = await fetchAtmAlerts(env, log);
      const data = mapAtmAlerts(feed);
      log?.note(`atm-alerts:${data.length}/${feed.entity?.length ?? 0}`);
      const t = atmFeedTime(feed);
      return { data, source: 'atm-alerts', ...(t !== undefined ? { sourceUpdatedAt: t } : {}) };
    },
  });
  return {
    alerts: r.envelope.data,
    fetchedAt: r.envelope.fetchedAt,
    ...(r.envelope.sourceUpdatedAt !== undefined ? { sourceUpdatedAt: r.envelope.sourceUpdatedAt } : {}),
    stale: r.cache === 'STALE',
  };
}

async function fgcPart(env: Env, store: CacheStore, log?: RequestLog): Promise<FeedPart> {
  const r = await getFgcAlertsSnapshot(env, store, log);
  return { alerts: r.snapshot.value, fetchedAt: r.snapshot.fetchedAt, sourceUpdatedAt: r.snapshot.sourceUpdatedAt, stale: r.stale };
}

export interface AlertsResult {
  envelope: ApiEnvelope<ServiceAlert[]>;
  cache: CacheStatus;
}

/** The merged answer for (lines, lang); see the header for the failure rules. */
export async function serviceAlerts(lines: string[], lang: AlertLang, env: Env, store: CacheStore, log?: RequestLog): Promise<AlertsResult> {
  const key = await cacheKey('alerts', { lines: lines.join(','), lang });
  const hit = await store.get<ApiEnvelope<ServiceAlert[]>>(key);
  if (hit) return { envelope: hit, cache: hit.stale ? 'STALE' : 'HIT' };

  const wantsTmb = lines.some((l) => !['L6', 'L7', 'L8', 'L12'].includes(l));
  const wantsFgc = lines.some((l) => ['L6', 'L7', 'L8', 'L12'].includes(l));
  const [atm, fgc] = await Promise.allSettled([
    wantsTmb ? atmPart(env, store, log) : Promise.resolve<FeedPart | null>(null),
    wantsFgc ? fgcPart(env, store, log) : Promise.resolve<FeedPart | null>(null),
  ]);
  const parts: FeedPart[] = [];
  const failures: unknown[] = [];
  for (const [name, r] of [['atm', atm], ['fgc', fgc]] as const) {
    if (r.status === 'fulfilled') {
      if (r.value) parts.push(r.value);
    } else {
      failures.push(r.reason);
      log?.note(`alerts-${name}-failed`);
    }
  }
  // Both feeds asked failed and nothing was cached (a feed with a last-good copy is fulfilled).
  if (!parts.length && failures.length) throw toHttpError(failures[0]);

  const now = Date.now();
  const data = toServiceAlerts(parts.flatMap((p) => p.alerts), lines, lang, now);
  const stale = failures.length > 0 || parts.some((p) => p.stale);
  const times = parts.map((p) => p.sourceUpdatedAt).filter((t): t is number => t !== undefined && t > 0);
  const envelope: ApiEnvelope<ServiceAlert[]> = {
    data,
    source: 'merged',
    fetchedAt: parts.length ? Math.min(...parts.map((p) => p.fetchedAt)) : now,
    ...(times.length ? { sourceUpdatedAt: Math.min(...times) } : {}),
    ...(stale ? { stale: true as const } : {}),
  };
  await store.put(key, envelope, stale ? ALERTS_TTL.stale : ALERTS_TTL.fresh);
  return { envelope, cache: stale ? 'STALE' : 'MISS' };
}

export function registerAlerts(app: Hono<AppEnv>): void {
  app.get('/alerts', route('/v1/alerts'), limit('default'), async (c) => {
    const log = c.get('log');
    const lines = parseAlertLines(c.req.query('lines'));
    const lang = parseAlertLang(c.req.query('lang'));
    if (!lines.length) {
      log.cache = 'BYPASS';
      return envelopeResponse<ServiceAlert[]>({ data: [], source: 'merged', fetchedAt: Date.now() }, 'BYPASS', NO_STORE);
    }
    try {
      const r = await serviceAlerts(lines, lang, c.env, c.get('cache'), log);
      log.cache = r.cache;
      return envelopeResponse(r.envelope, r.cache, NO_STORE);
    } catch (error) {
      throw error instanceof HttpError ? error : toHttpError(error);
    }
  });
}
