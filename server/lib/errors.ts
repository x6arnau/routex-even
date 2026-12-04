// Typed failures. HttpError becomes an ApiError body (api-contract §2.4); UpstreamError is a
// provider failure that routes translate (or answer from a last-good copy).
import type { ApiErrorCode } from '../../shared/types';

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: ApiErrorCode,
    message: string,
    readonly extra: { param?: string; retryAfterS?: number } = {},
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export const badRequest = (message: string, param?: string) => new HttpError(400, 'BAD_REQUEST', message, param ? { param } : {});
export const outOfArea = (param: string) =>
  new HttpError(400, 'OUT_OF_AREA', `'${param}' is outside Catalunya (bbox 0.15,40.5,3.35,42.9).`, { param });
export const notFound = (message = 'Not found.', param?: string) => new HttpError(404, 'NOT_FOUND', message, param ? { param } : {});
export const rateLimited = (retryAfterS: number) => new HttpError(429, 'RATE_LIMITED', 'Too many requests.', { retryAfterS });

export type UpstreamKind = 'timeout' | 'network' | 'http' | 'auth' | 'quota' | 'malformed';

export class UpstreamError extends Error {
  constructor(
    readonly provider: string,
    readonly kind: UpstreamKind,
    readonly status?: number,
  ) {
    // The message never contains the URL (it would carry keys) or the body.
    super(`${provider} ${kind}${status ? ` ${status}` : ''}`);
    this.name = 'UpstreamError';
  }
}

/** Maps a provider-chain failure to the client-facing error (api-contract §2.4, §4.7). */
export function toHttpError(error: unknown): HttpError {
  if (error instanceof HttpError) return error;
  if (error instanceof UpstreamError) {
    if (error.kind === 'timeout') return new HttpError(504, 'UPSTREAM_TIMEOUT', `${error.provider} timed out.`);
    if (error.kind === 'quota') return new HttpError(503, 'UPSTREAM_QUOTA', `${error.provider} quota exhausted.`, { retryAfterS: 60 });
    return new HttpError(502, 'UPSTREAM_ERROR', `${error.provider} failed.`);
  }
  return new HttpError(500, 'INTERNAL', 'Internal error.');
}
