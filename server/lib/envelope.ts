// Response helpers: ApiEnvelope on 2xx (api-contract §2.3), ApiError otherwise (§2.4).
// Every response carries JSON content type, X-Cache and (via the CORS middleware) CORS headers.
import type { ApiEnvelope, ApiError } from '../../shared/types';
import type { HttpError } from './errors';

export type CacheStatus = 'HIT' | 'MISS' | 'STALE' | 'BYPASS';

const JSON_TYPE = 'application/json; charset=utf-8';

export function envelopeResponse<T>(env: ApiEnvelope<T>, cache: CacheStatus, cacheControl: string): Response {
  const body: ApiEnvelope<T> = {
    data: env.data,
    source: env.source,
    fetchedAt: env.fetchedAt,
    ...(env.sourceUpdatedAt !== undefined ? { sourceUpdatedAt: env.sourceUpdatedAt } : {}),
    ...(env.stale ? { stale: true as const } : {}),
  };
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': JSON_TYPE, 'X-Cache': cache, 'Cache-Control': cacheControl },
  });
}

export function errorBody(err: HttpError): ApiError {
  return {
    error: {
      code: err.code,
      message: err.message,
      ...(err.extra.param ? { param: err.extra.param } : {}),
      ...(err.extra.retryAfterS !== undefined ? { retryAfterS: err.extra.retryAfterS } : {}),
    },
    status: err.status,
  };
}

export function errorResponse(err: HttpError, cache: CacheStatus = 'BYPASS'): Response {
  const headers: Record<string, string> = { 'Content-Type': JSON_TYPE, 'X-Cache': cache, 'Cache-Control': 'no-store' };
  if (err.extra.retryAfterS !== undefined) headers['Retry-After'] = String(err.extra.retryAfterS);
  return new Response(JSON.stringify(errorBody(err)), { status: err.status, headers });
}
