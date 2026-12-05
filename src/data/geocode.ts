// Phone destination search (F01, ADR-005, architecture §5.2): ICGC `autocompletar` direct from
// the WebView and the Worker's Photon POIs (/geocode/poi) in parallel, merged and deduplicated
// within ~50 m (geocode-icgc.ts mergePlaces). Either source alone is enough: when ICGC fails the
// Photon results are shown on their own (the fallback), and vice versa; only both failing is an
// error. The first source to answer is shown at once (`onPartial`); the other is merged in when it
// settles, so a slow or throttled Photon never holds ICGC's results back. Complete answers are
// cached for the page session (normalised text + rounded focus), so retyping a query does not
// refetch. `GeocodeSearch` is the framework-free search session the Search screen drives: ≥ 3
// characters, 300 ms debounce, one request in flight (the previous one is aborted) and a sequence
// number so a late answer to an older query is dropped.
import type { LatLon, Place } from '../../shared/types';
import { createIcgcGeocoder, mergePlaces, SEARCH_DEBOUNCE_MS, SEARCH_MIN_CHARS, type IcgcGeocoder } from './geocode-icgc';
import { errorCode, ProviderError, type GeocodeProvider, type GeocodeQuery, type PoiProvider, type ProviderErrorCode, type RequestOptions } from './providers';

export type GeocodeSourceName = 'icgc' | 'photon';

export interface GeocodeResult {
  places: Place[];
  /** Sources that answered. */
  sources: GeocodeSourceName[];
  /** Sources that failed (the other one's results are still shown). */
  failed: GeocodeSourceName[];
}

export interface SearchOptions extends RequestOptions {
  /** The first source answered while the other is still pending: its results, to show now. */
  onPartial?: (partial: GeocodeResult) => void;
}

export interface SearchBackend {
  searchDetailed(q: GeocodeQuery, opts?: SearchOptions): Promise<GeocodeResult>;
}

export type PhoneGeocoder = GeocodeProvider & SearchBackend;

export interface GeocoderParts {
  icgc: IcgcGeocoder;
  /** The Worker POI search; absent when no Worker is configured (ICGC alone). */
  poi?: PoiProvider;
}

/** Complete answers kept per page session (data-sources ICGC row: in-memory, no persistent cache). */
export const SEARCH_CACHE_MAX = 50;

function cacheKey(q: GeocodeQuery): string {
  const text = q.text.trim().toLowerCase().replace(/\s+/g, ' ');
  const focus = q.focus ? `${q.focus.lat.toFixed(3)},${q.focus.lon.toFixed(3)}` : '';
  return `${text}|${focus}|${q.limit ?? ''}`;
}

export function createGeocoder(parts: GeocoderParts): PhoneGeocoder {
  const cache = new Map<string, GeocodeResult>();

  async function searchDetailed(q: GeocodeQuery, opts?: SearchOptions): Promise<GeocodeResult> {
    const key = cacheKey(q);
    const hit = cache.get(key);
    if (hit) {
      // Refresh the entry's age (least recently used is evicted first).
      cache.delete(key);
      cache.set(key, hit);
      return { places: [...hit.places], sources: [...hit.sources], failed: [] };
    }
    const calls: Array<[GeocodeSourceName, Promise<Place[]>]> = [['icgc', parts.icgc.autocomplete(q, opts)]];
    if (parts.poi) calls.push(['photon', parts.poi.search(q.text, q.focus, opts).then((env) => env.data)]);
    // Per call, in call order (ICGC first) whatever answered first, so the merge is deterministic.
    const answers: Array<Place[] | undefined> = calls.map(() => undefined);
    const errors: unknown[] = calls.map(() => undefined);
    const done: boolean[] = calls.map(() => false);
    const snapshot = (): GeocodeResult => {
      const lists = answers.filter((a): a is Place[] => a !== undefined);
      return {
        places: mergePlaces(lists, q.text, q.limit),
        sources: calls.filter((_, i) => answers[i] !== undefined).map(([n]) => n),
        failed: calls.filter((_, i) => done[i] && answers[i] === undefined).map(([n]) => n),
      };
    };
    await Promise.all(
      calls.map(([, promise], i) =>
        promise.then(
          (places) => {
            answers[i] = places;
            done[i] = true;
            // First answer while another source is still out: show it now.
            if (done.includes(false) && !opts?.signal?.aborted) opts?.onPartial?.(snapshot());
          },
          (error: unknown) => {
            errors[i] = error;
            done[i] = true;
          },
        ),
      ),
    );
    if (opts?.signal?.aborted) throw new ProviderError('ABORTED', 'superseded');
    const result = snapshot();
    if (!result.sources.length) {
      const lastError = errors.filter((e) => e !== undefined).pop();
      throw lastError instanceof ProviderError ? lastError : new ProviderError(errorCode(lastError), 'search failed');
    }
    if (!result.failed.length) {
      cache.set(key, result);
      if (cache.size > SEARCH_CACHE_MAX) cache.delete(cache.keys().next().value as string);
    }
    return { places: [...result.places], sources: [...result.sources], failed: [...result.failed] };
  }
  return {
    searchDetailed,
    search: async (q, opts) => (await searchDetailed(q, opts)).places,
    reverse: (at, opts) => parts.icgc.reverse(at, opts),
  };
}

// ─────────────────────────── The page's geocoder ───────────────────────────

let current: PhoneGeocoder | null = null;
let factory: (() => PhoneGeocoder) | null = null;

/** Production default: ICGC direct + Worker POIs (set by main.tsx from the Worker config). */
export function setGeocoderFactory(make: () => PhoneGeocoder): void {
  factory = make;
}

/** Dev / tests: replace the geocoder (fixture answers). */
export function setGeocoder(geocoder: PhoneGeocoder | null): void {
  current = geocoder;
}

export function geocoder(): PhoneGeocoder {
  current ??= factory ? factory() : createGeocoder({ icgc: createIcgcGeocoder() });
  return current;
}

// ─────────────────────────── Search session ───────────────────────────

export type SearchStatus = 'idle' | 'short' | 'loading' | 'done' | 'error';

export interface SearchState {
  status: SearchStatus;
  /** The query the state belongs to (trimmed). */
  text: string;
  results: Place[];
  /** One source failed; the results come from the other (e.g. ICGC down → Photon only). */
  partial?: GeocodeSourceName[];
  error?: ProviderErrorCode;
  /** Sequence number of the request these results answer. */
  seq: number;
}

export interface SearchSessionOptions {
  backend: SearchBackend;
  debounceMs?: number;
  minChars?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  /** Dev logs (`search seq= n= dropped=`); never the text or the bias. */
  log?: (line: string) => void;
}

let defaultSearchLog: ((line: string) => void) | undefined;

/** Dev: where search sessions without their own `log` report (`search seq= n=`, never the text). */
export function setSearchLog(log: ((line: string) => void) | undefined): void {
  defaultSearchLog = log;
}

export class GeocodeSearch {
  private state: SearchState = { status: 'idle', text: '', results: [], seq: 0 };
  private seq = 0;
  private timer: unknown = null;
  private controller: AbortController | null = null;
  private listeners = new Set<(s: SearchState) => void>();
  private lastQuery: { text: string; focus?: LatLon } | null = null;
  private readonly debounceMs: number;
  private readonly minChars: number;

  constructor(private readonly opts: SearchSessionOptions) {
    this.debounceMs = opts.debounceMs ?? SEARCH_DEBOUNCE_MS;
    this.minChars = opts.minChars ?? SEARCH_MIN_CHARS;
  }

  get current(): SearchState {
    return this.state;
  }

  subscribe(listener: (s: SearchState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** A keystroke: shorter than minChars clears the results; otherwise a search after the debounce. */
  update(text: string, focus?: LatLon): void {
    const trimmed = text.trim();
    // Same query as the pending / in-flight / shown one (e.g. a trailing space): nothing to do.
    // Checked before the timer is cancelled, or the pending search would never run.
    if (trimmed.length >= this.minChars && this.lastQuery && this.lastQuery.text === trimmed && this.state.status !== 'error') return;
    this.cancelTimer();
    if (trimmed.length < this.minChars) {
      this.abortInFlight();
      this.lastQuery = null;
      this.set({ status: trimmed.length ? 'short' : 'idle', text: trimmed, results: [], seq: this.state.seq });
      return;
    }
    // A newer query: the answer to the older one must not land (F01), even before the debounce ends.
    this.abortInFlight();
    this.lastQuery = { text: trimmed, ...(focus ? { focus } : {}) };
    // Keep the previous results visible while typing (no flicker); the status says loading.
    this.set({ ...this.state, status: 'loading', text: trimmed });
    const set = this.opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.timer = set(() => {
      this.timer = null;
      void this.run();
    }, this.debounceMs);
  }

  /** The Retry button after an error: the same query again, now. */
  retry(): void {
    if (!this.lastQuery) return;
    this.cancelTimer();
    this.set({ ...this.state, status: 'loading' });
    void this.run();
  }

  dispose(): void {
    this.cancelTimer();
    this.abortInFlight();
    this.listeners.clear();
  }

  private async run(): Promise<void> {
    const query = this.lastQuery;
    if (!query) return;
    this.abortInFlight();
    const controller = new AbortController();
    this.controller = controller;
    const seq = ++this.seq;
    try {
      const onPartial = (partial: GeocodeResult) => {
        // The first source's results while the other is pending: shown, still `loading`.
        if (seq !== this.seq) return;
        this.set({ status: 'loading', text: query.text, results: partial.places, seq });
      };
      const result = await this.opts.backend.searchDetailed({ text: query.text, ...(query.focus ? { focus: query.focus } : {}) }, { signal: controller.signal, onPartial });
      if (seq !== this.seq) {
        this.log(`search seq=${seq} dropped=stale`);
        return;
      }
      this.log(`search seq=${seq} n=${result.places.length}${result.failed.length ? ` failed=${result.failed.join(',')}` : ''}`);
      this.set({ status: 'done', text: query.text, results: result.places, seq, ...(result.failed.length ? { partial: result.failed } : {}) });
    } catch (error) {
      if (seq !== this.seq || controller.signal.aborted) {
        this.log(`search seq=${seq} dropped=stale`);
        return;
      }
      const code = errorCode(error);
      this.log(`search seq=${seq} error=${code}`);
      this.set({ status: 'error', text: query.text, results: [], seq, error: code });
    } finally {
      if (this.controller === controller) this.controller = null;
    }
  }

  private log(line: string): void {
    (this.opts.log ?? defaultSearchLog)?.(line);
  }

  private set(next: SearchState): void {
    this.state = next;
    for (const l of [...this.listeners]) l(next);
  }

  private cancelTimer(): void {
    if (this.timer === null) return;
    const clear = this.opts.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
    clear(this.timer);
    this.timer = null;
  }

  private abortInFlight(): void {
    if (!this.controller) return;
    // Invalidate the in-flight sequence so its answer (or abort error) is dropped.
    this.seq++;
    this.controller.abort();
    this.controller = null;
  }
}
