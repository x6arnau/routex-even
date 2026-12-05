// GET /v1/geocode/poi?q&lat&lon (api-contract §8.2): Photon POI search. The phone merges it with
// the ICGC geocoder it calls directly, and shows it alone when ICGC fails (fallback).
// Validation: `q` trimmed 2–100 chars; `lat`/`lon` both or neither, inside the Catalunya bbox.
// Cache 24 h keyed by the normalized text (trimmed, whitespace collapsed, lower-cased, NFC) and
// the bias rounded to 0.01°; empty answers 24 h (negative); last-good 7 d; 30 s error marker.
// The cache key is a SHA-256 hash, and the request log never records `q`, `lat` or `lon`.
import type { Hono } from 'hono';
import type { LatLon, Place } from '../../shared/types';
import { cached, TTL, type CacheStore } from '../lib/cache';
import { envelopeResponse } from '../lib/envelope';
import { badRequest } from '../lib/errors';
import type { RequestLog } from '../lib/log';
import { limit, route } from '../lib/middleware';
import { parseLatLon } from '../lib/validate';
import { fetchPhoton, mapPhoton, type PoiParams } from '../providers/photon';
import type { AppEnv, Env } from '../types';

export const POI_Q_MIN = 2;
export const POI_Q_MAX = 100;

/** The cache-key form of the search text (api-contract §2.10). */
export function normalizePoiQuery(q: string): string {
  return q.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
}

export function parsePoiQuery(raw: string | undefined): string {
  const q = (raw ?? '').normalize('NFC').trim().replace(/\s+/g, ' ');
  if (q.length < POI_Q_MIN || q.length > POI_Q_MAX) throw badRequest(`'q' must be ${POI_Q_MIN}–${POI_Q_MAX} characters.`, 'q');
  return q;
}

/** `lat` + `lon` (both or neither), rounded to 0.01° (the client already sends them rounded). */
export function parseBias(lat: string | undefined, lon: string | undefined): LatLon | undefined {
  const hasLat = lat !== undefined && lat !== '';
  const hasLon = lon !== undefined && lon !== '';
  if (!hasLat && !hasLon) return undefined;
  if (!hasLat || !hasLon) throw badRequest("'lat' and 'lon' must be given together.", hasLat ? 'lon' : 'lat');
  const p = parseLatLon(`${lat},${lon}`, 'lat');
  return { lat: Math.round(p.lat * 100) / 100, lon: Math.round(p.lon * 100) / 100 };
}

export async function getPoi(p: PoiParams, env: Env, store: CacheStore, log?: RequestLog) {
  return cached<Place[]>({
    route: 'geocode-poi',
    params: { q: normalizePoiQuery(p.q), ...(p.near ? { near: `${p.near.lat.toFixed(2)},${p.near.lon.toFixed(2)}` } : {}) },
    ttlS: TTL.poi.fresh,
    lastGoodTtlS: TTL.poi.lastGood,
    negativeTtlS: TTL.poi.negative,
    isEmpty: (data) => data.length === 0,
    store,
    fetch: async () => ({ data: mapPhoton(await fetchPhoton(p, env, log), p.near), source: 'photon' as const }),
  });
}

export function registerGeocode(app: Hono<AppEnv>): void {
  app.get('/geocode/poi', route('/v1/geocode/poi'), limit('poi'), async (c) => {
    const log = c.get('log');
    const q = parsePoiQuery(c.req.query('q'));
    const near = parseBias(c.req.query('lat'), c.req.query('lon'));
    const r = await getPoi({ q, ...(near ? { near } : {}) }, c.env, c.get('cache'), log);
    log.cache = r.cache;
    return envelopeResponse(r.envelope, r.cache, `public, max-age=${TTL.poi.fresh}`);
  });
}
