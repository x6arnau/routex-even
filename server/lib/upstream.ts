// Worker → upstream fetch (api-contract §2.11, §2.12): AbortController timeout, User-Agent,
// typed failures. The URL (which may carry TMB keys) is never logged or put in an error.
import type { Env } from '../types';
import { UpstreamError } from './errors';
import type { RequestLog } from './log';

export const DEFAULT_USER_AGENT = 'Routex/0.1 (+https://github.com/x6arnau/routex-even)';

/** Timeouts in ms (api-contract §2.12). */
export const TIMEOUTS = {
  tmbPlanner: 4000,
  tmbTransit: 4000,
  imetro: 3000,
  transitous: 5000,
  walk: 4000,
  fgcOds: 5000,
  photon: 4000,
  /** ATM / T-mobilitat alerts (api-contract §2.12: Transit, ATM, Photon 4 s). */
  atm: 4000,
} as const;

export interface UpstreamOptions {
  provider: string;
  timeoutMs: number;
  env: Env;
  log?: RequestLog;
  /** Accept header (default application/json). */
  accept?: string;
}

export async function upstreamFetch(url: string, opts: UpstreamOptions): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
  const started = Date.now();
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: { 'User-Agent': opts.env.UPSTREAM_USER_AGENT || DEFAULT_USER_AGENT, Accept: opts.accept ?? 'application/json' },
      signal: controller.signal,
    });
    opts.log?.provider({ provider: opts.provider, status: res.status, ms: Date.now() - started });
    return res;
  } catch (error) {
    const aborted = controller.signal.aborted || (error instanceof Error && error.name === 'AbortError');
    opts.log?.provider({ provider: opts.provider, status: aborted ? 'timeout' : 'network', ms: Date.now() - started });
    throw new UpstreamError(opts.provider, aborted ? 'timeout' : 'network');
  } finally {
    clearTimeout(timer);
  }
}

/** GET + JSON with status mapping: 401/403 → auth, 429 → quota, other non-2xx → http, bad JSON → malformed. */
export async function upstreamJson<T>(url: string, opts: UpstreamOptions): Promise<T> {
  const res = await upstreamFetch(url, opts);
  if (res.status === 401 || res.status === 403) {
    opts.log?.note(`${opts.provider}-auth`);
    throw new UpstreamError(opts.provider, 'auth', res.status);
  }
  if (res.status === 429) throw new UpstreamError(opts.provider, 'quota', res.status);
  if (!res.ok) throw new UpstreamError(opts.provider, 'http', res.status);
  try {
    return (await res.json()) as T;
  } catch {
    throw new UpstreamError(opts.provider, 'malformed', res.status);
  }
}

/** TMB auth query string; throws a config error (502, logged as tmb-config) when keys are missing. */
export function tmbAuth(env: Env, log?: RequestLog): string {
  const id = env.TMB_APP_ID?.trim();
  const key = env.TMB_APP_KEY?.trim();
  if (!id || !key) {
    log?.note('tmb-config-missing-keys');
    throw new UpstreamError('tmb', 'auth');
  }
  return `app_id=${encodeURIComponent(id)}&app_key=${encodeURIComponent(key)}`;
}
