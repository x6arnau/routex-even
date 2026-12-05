// Photon POI search (komoot public instance) for GET /v1/geocode/poi (api-contract §8.2,
// data-sources "Photon"). The WebView calls the ICGC geocoder directly; Photon complements it
// with points of interest and is the search fallback when ICGC fails. Called from the Worker only:
// the 24 h cache, the Routex User-Agent and a 1 request/s slot (upstream-guard) keep us within
// Photon's fair-use policy. 4 s timeout. `lang=default` (ca/es return 400), Catalunya bbox.
// Logs carry the provider status only, never the query text or the bias point.
import { CATALUNYA_BBOX } from '../../shared/geo';
import type { PhotonResponse } from '../../shared/photon';
import type { LatLon } from '../../shared/types';
import { UpstreamError } from '../lib/errors';
import type { RequestLog } from '../lib/log';
import { acquireUpstreamSlot } from '../lib/upstream-guard';
import { TIMEOUTS, upstreamJson } from '../lib/upstream';
import type { Env } from '../types';

export const PHOTON_HOST = 'photon.komoot.io';
export const PHOTON_BASE = `https://${PHOTON_HOST}/api`;
const PROVIDER = 'photon';
/** Upstream `limit`: more than we return, so the filters and the dedupe still leave enough. */
export const PHOTON_UPSTREAM_LIMIT = 15;
/** Slot wait for the 1 req/s guard: ≤ 1 s, so wait + 4 s timeout stays below the client's 6 s. */
export const PHOTON_MAX_WAIT_MS = 1000;

export interface PoiParams {
  q: string;
  /** Bias point, already rounded to 0.01° by the client (re-rounded here for the cache key). */
  near?: LatLon;
}

export function photonUrl(p: PoiParams): string {
  const b = CATALUNYA_BBOX;
  const q = new URLSearchParams({
    q: p.q,
    lang: 'default',
    bbox: `${b.minLon},${b.minLat},${b.maxLon},${b.maxLat}`,
    limit: String(PHOTON_UPSTREAM_LIMIT),
  });
  if (p.near) {
    q.set('lat', p.near.lat.toFixed(2));
    q.set('lon', p.near.lon.toFixed(2));
  }
  return `${PHOTON_BASE}?${q.toString()}`;
}

export async function fetchPhoton(p: PoiParams, env: Env, log?: RequestLog): Promise<PhotonResponse> {
  if (!(await acquireUpstreamSlot(PHOTON_HOST, { maxWaitMs: PHOTON_MAX_WAIT_MS }))) {
    log?.note('photon-throttled');
    throw new UpstreamError(PROVIDER, 'throttled');
  }
  const body = await upstreamJson<PhotonResponse>(photonUrl(p), { provider: PROVIDER, timeoutMs: TIMEOUTS.photon, env, ...(log ? { log } : {}) });
  if (!body || !Array.isArray(body.features)) throw new UpstreamError(PROVIDER, 'malformed');
  return body;
}

export { mapPhoton, photonKind, POI_DEDUPE_M, POI_MAX_RESULTS } from '../../shared/photon';
export type { PhotonFeature, PhotonProperties, PhotonResponse } from '../../shared/photon';
