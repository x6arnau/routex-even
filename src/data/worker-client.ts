// Provider implementations against the Routex Worker (api-contract §2, §4, §7).
// - Times: ISO 8601 with offset from the injected clock (never Date.now()), so fake-clock runs
//   and the Worker agree on "now".
// - Timeouts: 12 s for /plan, 6 s for the rest (§2.12).
// - Retries: one, after a network error or a 5xx (1 s backoff), or after a 429 that asks for
//   ≤ 10 s; never after any other 4xx. The phone POI search (`poi`) never retries.
// - Supersede: a newer /plan or /walk aborts the previous one of the same kind.
// - Failures become ProviderError with the ApiError code (or OFFLINE / TIMEOUT / ABORTED).
import { inCatalunya } from '../../shared/geo';
import { V1_LINE_NAMES } from '../../shared/lines';
import { isApiError, type ApiEnvelope, type Arrival, type Itinerary, type LatLon, type Place, type ServiceAlert, type StationExit, type TransferInfo, type WalkRoute } from '../../shared/types';
import { ProviderError, type PlanRequest, type Providers, type ProviderErrorCode, type RequestOptions, type StationRef } from './providers';

export const PLAN_TIMEOUT_MS = 12_000;
export const DEFAULT_TIMEOUT_MS = 6_000;
export const RETRY_BACKOFF_MS = 1_000;
export const MAX_RETRY_AFTER_S = 10;
/** The Worker's cap on `/alerts?lines=` (server/routes/alerts.ts MAX_LINES, api-contract §8.1). */
export const ALERTS_MAX_LINES = 10;

export interface WorkerClientOptions {
  /** '/v1' (dev proxy) or 'https://routex-api.<sub>.workers.dev/v1'. */
  apiBase: string;
  /** Injected clock (epoch ms). */
  now: () => number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** HUD language for `/walk?lang=` (router instruction text, phone UI only; api-contract §2.9) and `/alerts?lang=` (§8.1). */
  lang?: () => 'es' | 'en';
}

const coord = (p: LatLon) => `${p.lat.toFixed(6)},${p.lon.toFixed(6)}`;

/** Epoch ms → ISO 8601 with an explicit UTC offset ('Z'). */
export function isoTime(epochMs: number): string {
  return new Date(epochMs).toISOString();
}

type Kind = 'plan' | 'walk' | 'realtime' | 'stations' | 'alerts' | 'poi';

interface Attempt {
  ok: boolean;
  /** Retry decision for a failed attempt. */
  retry?: { afterMs: number };
  error?: ProviderError;
  body?: unknown;
}

export function createWorkerProviders(options: WorkerClientOptions): Providers {
  const base = options.apiBase.replace(/\/+$/, '');
  const doFetch = options.fetchImpl ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const inFlight = new Map<Kind, AbortController>();

  async function attempt(url: string, timeoutMs: number, signal: AbortSignal): Promise<Attempt> {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    const onAbort = () => controller.abort();
    signal.addEventListener('abort', onAbort);
    try {
      const res = await doFetch(url, { method: 'GET', signal: controller.signal });
      let body: unknown = null;
      try {
        body = await res.json();
      } catch {
        body = null;
      }
      if (res.ok) return { ok: true, body };
      const status = res.status;
      const api = isApiError(body) ? body.error : undefined;
      const code: ProviderErrorCode = api?.code ?? (status >= 500 ? 'INTERNAL' : 'BAD_REQUEST');
      const error = new ProviderError(code, api?.message ?? `HTTP ${status}`, status);
      if (status >= 500) return { ok: false, error, retry: { afterMs: RETRY_BACKOFF_MS } };
      if (status === 429) {
        const after = api?.retryAfterS ?? Number(res.headers.get('Retry-After') ?? NaN);
        if (Number.isFinite(after) && after <= MAX_RETRY_AFTER_S) return { ok: false, error, retry: { afterMs: Math.max(RETRY_BACKOFF_MS, after * 1000) } };
      }
      return { ok: false, error };
    } catch {
      if (signal.aborted) return { ok: false, error: new ProviderError('ABORTED', 'superseded or cancelled') };
      if (timedOut) return { ok: false, error: new ProviderError('TIMEOUT', `no answer in ${timeoutMs} ms`) };
      return { ok: false, error: new ProviderError('OFFLINE', 'network error'), retry: { afterMs: RETRY_BACKOFF_MS } };
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
    }
  }

  async function get<T>(kind: Kind, path: string, timeoutMs: number, opts: RequestOptions = {}, supersede = false, retry = true): Promise<ApiEnvelope<T>> {
    const controller = new AbortController();
    if (supersede) {
      inFlight.get(kind)?.abort();
      inFlight.set(kind, controller);
    }
    const external = opts.signal;
    const onAbort = () => controller.abort();
    if (external) {
      if (external.aborted) controller.abort();
      else external.addEventListener('abort', onAbort);
    }
    const url = `${base}${path}`;
    const timeout = opts.timeoutMs ?? timeoutMs;
    try {
      let result = await attempt(url, timeout, controller.signal);
      if (retry && !result.ok && result.retry && !controller.signal.aborted) {
        await sleep(result.retry.afterMs);
        if (controller.signal.aborted) throw new ProviderError('ABORTED', 'superseded or cancelled');
        result = await attempt(url, timeout, controller.signal);
      }
      if (!result.ok) throw result.error ?? new ProviderError('INTERNAL');
      const body = result.body as ApiEnvelope<T> | null;
      if (!body || typeof body !== 'object' || !('data' in body)) throw new ProviderError('INTERNAL', 'malformed envelope');
      return body;
    } finally {
      external?.removeEventListener('abort', onAbort);
      if (supersede && inFlight.get(kind) === controller) inFlight.delete(kind);
    }
  }

  const station = (id: string) => encodeURIComponent(id);

  return {
    name: 'worker',
    routing: {
      plan: (req: PlanRequest, opts?: RequestOptions) =>
        get<Itinerary[]>(
          'plan',
          `/plan?from=${coord(req.from)}&to=${coord(req.to)}&time=${encodeURIComponent(isoTime(req.time))}&arriveBy=${req.arriveBy ? 'true' : 'false'}`,
          PLAN_TIMEOUT_MS,
          opts,
          true,
        ),
    },
    walk: {
      // A newer /walk (reroute) aborts the previous one (§2.12).
      walk: (from: LatLon, to: LatLon, opts?: RequestOptions) =>
        get<WalkRoute>('walk', `/walk?from=${coord(from)}&to=${coord(to)}&lang=${options.lang?.() ?? 'es'}`, DEFAULT_TIMEOUT_MS, opts, true),
    },
    realtime: {
      arrivals: (ref: StationRef, opts?: RequestOptions) =>
        get<Arrival[]>(
          'realtime',
          ref.agency === 'TMB' ? `/realtime/metro/${encodeURIComponent(ref.stationCode)}` : `/realtime/fgc/${encodeURIComponent(ref.stopId)}`,
          DEFAULT_TIMEOUT_MS,
          opts,
        ),
    },
    stations: {
      exits: (id: string, opts?: RequestOptions) => get<StationExit[]>('stations', `/stations/${station(id)}/exits`, DEFAULT_TIMEOUT_MS, opts),
      transfers: (id: string, opts?: RequestOptions) => get<TransferInfo[]>('stations', `/stations/${station(id)}/transfers`, DEFAULT_TIMEOUT_MS, opts),
    },
    alerts: {
      // `lines` is left out when the set covers every v1 line (S1) or exceeds the Worker's
      // ALERTS_MAX_LINES (api-contract §8.1: absent = every v1 line); the answer is then cut back
      // to the lines asked. `lang` as for /walk (header and description language).
      alerts: async (lines: string[], opts?: RequestOptions) => {
        const set = [...new Set(lines)].sort();
        const all = set.length > ALERTS_MAX_LINES || V1_LINE_NAMES.every((l) => set.includes(l));
        const query = `${all ? '' : `lines=${encodeURIComponent(set.join(','))}&`}lang=${options.lang?.() ?? 'es'}`;
        const env = await get<ServiceAlert[]>('alerts', `/alerts?${query}`, DEFAULT_TIMEOUT_MS, opts);
        return all ? { ...env, data: env.data.filter((a) => a.lines.some((l) => set.includes(l))) } : env;
      },
    },
    poi: {
      // A newer search aborts the previous one (§2.12). The bias is rounded to 0.01° here, on the
      // device, and left out outside the Catalunya bbox (the Worker answers 400 OUT_OF_AREA to it,
      // api-contract §8.2; an unbiased search still finds the place). No retry: a search box must
      // not wait 1 s + another Photon slot on a 503 throttle / 504 timeout — the next keystroke
      // searches again, and the ICGC results are already on screen (geocode.ts).
      search: (text: string, near?: LatLon, opts?: RequestOptions) => {
        const bias = near && inCatalunya(near) ? `&lat=${(Math.round(near.lat * 100) / 100).toFixed(2)}&lon=${(Math.round(near.lon * 100) / 100).toFixed(2)}` : '';
        return get<Place[]>('poi', `/geocode/poi?q=${encodeURIComponent(text.trim())}${bias}`, DEFAULT_TIMEOUT_MS, opts, true, false);
      },
    },
  };
}
