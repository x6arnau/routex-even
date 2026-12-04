// Cross-cutting middleware: request log + CORS + OPTIONS preflight, and per-IP rate limits.
import type { MiddlewareHandler } from 'hono';
import type { AppEnv } from '../types';
import { cacheStoreFor } from './cache';
import { corsHeaders } from './cors';
import { rateLimited } from './errors';
import { logSink, RequestLog } from './log';
import { checkRateLimit, type LimitBucket } from './rate-limit';

let cacheTiersAnnounced = false;

export const requestContext: MiddlewareHandler<AppEnv> = async (c, next) => {
  const log = new RequestLog('unmatched');
  c.set('log', log);
  const store = cacheStoreFor(new URL(c.req.url).hostname, c.env?.ROUTEX_CACHE, (token) => log.note(token));
  c.set('cache', store);
  if (!cacheTiersAnnounced) {
    // Once per isolate: which cache backends are live (e.g. 'cache:memory+kv' on workers.dev).
    cacheTiersAnnounced = true;
    log.note(`cache:${store.label}`);
  }
  if (c.req.method === 'OPTIONS') {
    log.route = 'OPTIONS';
    const res = new Response(null, { status: 204, headers: corsHeaders(c.env?.ALLOWED_ORIGIN) });
    logSink.write(log.line(204));
    return res;
  }
  await next();
  for (const [k, v] of Object.entries(corsHeaders(c.env?.ALLOWED_ORIGIN))) c.res.headers.set(k, v);
  if (!c.res.headers.has('X-Cache')) c.res.headers.set('X-Cache', 'BYPASS');
  logSink.write(log.line(c.res.status));
};

/** Names the route in the log (template, never the concrete path or query). */
export function route(name: string): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    c.get('log').route = name;
    await next();
  };
}

export function limit(bucket: LimitBucket): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const ip = c.req.header('CF-Connecting-IP') ?? 'local';
    const verdict = checkRateLimit(bucket, ip);
    if (!verdict.ok) throw rateLimited(verdict.retryAfterS);
    await next();
  };
}
