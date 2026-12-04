// Input validation (api-contract §2.5, §2.6, §2.8, §4.1, §7). Upstream URLs are always rebuilt
// from these typed values; client query strings are never forwarded (§2.14).
import { inCatalunya } from '../../shared/geo';
import type { LatLon, StationId } from '../../shared/types';
import { badRequest, outOfArea } from './errors';

const LATLON_RE = /^(-?\d{1,3}(?:\.\d{1,8})?),(-?\d{1,3}(?:\.\d{1,8})?)$/;
/** ISO 8601 with an explicit offset (Z or ±hh:mm); seconds and milliseconds optional. */
const ISO_WITH_OFFSET_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;
const STATION_ID_RE = /^(TMB:\d{1,10}|FGC:[A-Z]{2})$/;

export const PLAN_TIME_PAST_MS = 15 * 60_000;
export const PLAN_TIME_FUTURE_MS = 7 * 24 * 3600_000;

export function parseLatLon(raw: string | undefined, param: string): LatLon {
  if (raw === undefined || raw === '') throw badRequest(`'${param}' is required (lat,lon).`, param);
  const m = raw.match(LATLON_RE);
  if (!m) throw badRequest(`'${param}' must be 'lat,lon' in decimal degrees.`, param);
  const lat = Number(m[1]);
  const lon = Number(m[2]);
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) throw badRequest(`'${param}' is out of range.`, param);
  const p = { lat, lon };
  if (!inCatalunya(p)) throw outOfArea(param);
  return p;
}

/** Epoch ms of an ISO time with offset; `now` when absent. Rejects offset-less strings. */
export function parseTime(raw: string | undefined, now: number, param = 'time'): number {
  if (raw === undefined || raw === '') return now;
  if (!ISO_WITH_OFFSET_RE.test(raw)) throw badRequest(`'${param}' must be ISO 8601 with an explicit offset (e.g. 2026-12-04T13:30:00+01:00).`, param);
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) throw badRequest(`'${param}' is not a valid time.`, param);
  if (ms < now - PLAN_TIME_PAST_MS || ms > now + PLAN_TIME_FUTURE_MS) throw badRequest(`'${param}' must be within [now - 15 min, now + 7 d].`, param);
  return ms;
}

export function parseBool(raw: string | undefined, param: string, fallback: boolean): boolean {
  if (raw === undefined || raw === '') return fallback;
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  throw badRequest(`'${param}' must be 'true' or 'false'.`, param);
}

/** Path param (Hono already percent-decodes it; a still-encoded value is decoded once more). */
export function parseStationId(raw: string | undefined): StationId {
  let value = raw ?? '';
  if (/%3A/i.test(value)) {
    try {
      value = decodeURIComponent(value);
    } catch {
      throw badRequest("'stationId' is not valid.", 'stationId');
    }
  }
  if (!STATION_ID_RE.test(value)) throw badRequest("'stationId' must be 'TMB:<digits>' or 'FGC:<two letters>'.", 'stationId');
  return value as StationId;
}

/** Rounds a coordinate pair for cache keys (api-contract §2.10). */
export function roundedKey(p: LatLon, decimals: number): string {
  return `${p.lat.toFixed(decimals)},${p.lon.toFixed(decimals)}`;
}
