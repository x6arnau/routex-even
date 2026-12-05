// ICGC geocoder, called directly from the WebView (data-sources "ICGC geocoder", ADR-005):
// `autocompletar` for the phone search (addresses, toponyms, stations; Catalunya only) and
// `invers` for "what is here". No key, CORS `*`, origin `https://eines.icgc.cat` (app.json
// whitelist). Privacy (privacy.md §4.2): the typed text and a focus point rounded to 3 decimals
// (~100 m) leave the device; the precise position never does for a search.
//
// Search sessions (GeocodeSearch): ≥ 3 characters, 300 ms debounce, every request tagged with a
// sequence number and the previous one aborted, so a response that arrives after a newer query
// is dropped (product-spec F01). Results of ICGC and the Worker's Photon POIs (/geocode/poi,
// bias rounded to 0.01°) are merged in src/data/geocode.ts.
import { haversineM, round6 } from '../../shared/geo';
import type { LatLon, Place, PlaceKind } from '../../shared/types';
import { ProviderError, type GeocodeQuery, type RequestOptions } from './providers';

export const ICGC_ORIGIN = 'https://eines.icgc.cat';
export const ICGC_BASE = `${ICGC_ORIGIN}/geocodificador`;
/** Layers asked from `autocompletar` (data-sources "Our usage"). */
export const ICGC_LAYERS = 'address,topo1,topo2';
/** ICGC `size` (per layer). */
export const ICGC_SIZE = 5;
export const ICGC_TIMEOUT_MS = 6_000;
export const SEARCH_DEBOUNCE_MS = 300;
export const SEARCH_MIN_CHARS = 3;

/** ICGC focus point: 3 decimals (~100 m, privacy.md). */
export function roundIcgcFocus(p: LatLon): LatLon {
  return { lat: Math.round(p.lat * 1000) / 1000, lon: Math.round(p.lon * 1000) / 1000 };
}

/** Worker / Photon bias: 0.01° (~1 km, api-contract §2.14, §8.2). */
export function roundPoiBias(p: LatLon): LatLon {
  return { lat: Math.round(p.lat * 100) / 100, lon: Math.round(p.lon * 100) / 100 };
}

export function icgcAutocompleteUrl(text: string, focus?: LatLon, size = ICGC_SIZE): string {
  const q = new URLSearchParams({ text: text.trim(), layers: ICGC_LAYERS, size: String(size) });
  if (focus) {
    const f = roundIcgcFocus(focus);
    q.set('focus.point.lat', f.lat.toFixed(3));
    q.set('focus.point.lon', f.lon.toFixed(3));
  }
  return `${ICGC_BASE}/autocompletar?${q.toString()}`;
}

export function icgcReverseUrl(at: LatLon): string {
  const q = new URLSearchParams({ lat: at.lat.toFixed(6), lon: at.lon.toFixed(6), size: '1' });
  return `${ICGC_BASE}/invers?${q.toString()}`;
}

export interface IcgcFeature {
  geometry?: { type?: string; coordinates?: number[] };
  properties?: {
    layer?: string;
    nom?: string;
    etiqueta?: string;
    municipi?: string;
    portal?: string;
    /** Kilometres from the focus point. */
    distancia?: number;
    addendum?: { tipus?: string };
  };
}

export interface IcgcResponse {
  type?: string;
  features?: IcgcFeature[];
}

function icgcKind(layer: string, tipus: string | undefined): PlaceKind {
  if (layer === 'address' || layer === 'pk') return 'address';
  if (tipus && /estaci/i.test(tipus)) return 'station';
  return 'toponym';
}

/** ICGC GeoJSON → Place[] (Place.id `icgc:<layer>:<lat5>,<lon5>`), in ICGC's order. */
export function mapIcgc(body: IcgcResponse): Place[] {
  const out: Place[] = [];
  for (const f of body.features ?? []) {
    const p = f.properties ?? {};
    const c = f.geometry?.coordinates;
    if (!c || !Number.isFinite(c[0]) || !Number.isFinite(c[1])) continue;
    const location = round6({ lat: c[1], lon: c[0] });
    const layer = p.layer ?? 'address';
    const portal = p.portal?.trim();
    const base = (p.nom ?? '').trim();
    const name = portal ? `${base} ${portal}` : base;
    if (!name) continue;
    // "Plaça de la Sagrada Família, Barcelona - [primer portal]" → drop the bracketed note.
    const label = (p.etiqueta ?? '').replace(/\s*-\s*\[[^\]]*\]\s*$/, '').trim() || (p.municipi ? `${name}, ${p.municipi}` : name);
    out.push({
      id: `icgc:${layer}:${location.lat.toFixed(5)},${location.lon.toFixed(5)}`,
      name,
      label,
      location,
      ...(p.municipi ? { municipality: p.municipi } : {}),
      kind: icgcKind(layer, p.addendum?.tipus),
      source: 'icgc',
      ...(typeof p.distancia === 'number' && Number.isFinite(p.distancia) ? { distanceM: Math.round(p.distancia * 1000) } : {}),
    });
  }
  return out;
}

export interface IcgcClientOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/** GET + JSON with a timeout and the caller's AbortSignal; failures become ProviderError. */
async function getJson<T>(url: string, opts: IcgcClientOptions, req?: RequestOptions): Promise<T> {
  const doFetch = opts.fetchImpl ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, req?.timeoutMs ?? opts.timeoutMs ?? ICGC_TIMEOUT_MS);
  const external = req?.signal;
  const onAbort = () => controller.abort();
  if (external?.aborted) controller.abort();
  else external?.addEventListener('abort', onAbort);
  try {
    const res = await doFetch(url, { method: 'GET', signal: controller.signal });
    if (!res.ok) throw new ProviderError(res.status >= 500 ? 'UPSTREAM_ERROR' : 'BAD_REQUEST', `ICGC HTTP ${res.status}`, res.status);
    return (await res.json()) as T;
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    if (external?.aborted) throw new ProviderError('ABORTED', 'superseded');
    if (timedOut) throw new ProviderError('TIMEOUT', 'ICGC timeout');
    throw new ProviderError('OFFLINE', 'ICGC unreachable');
  } finally {
    clearTimeout(timer);
    external?.removeEventListener('abort', onAbort);
  }
}

export interface IcgcGeocoder {
  autocomplete(q: GeocodeQuery, opts?: RequestOptions): Promise<Place[]>;
  reverse(at: LatLon, opts?: RequestOptions): Promise<Place | null>;
}

export function createIcgcGeocoder(options: IcgcClientOptions = {}): IcgcGeocoder {
  return {
    async autocomplete(q, opts) {
      const body = await getJson<IcgcResponse>(icgcAutocompleteUrl(q.text, q.focus, q.limit ?? ICGC_SIZE), options, opts);
      return mapIcgc(body);
    },
    async reverse(at, opts) {
      const body = await getJson<IcgcResponse>(icgcReverseUrl(at), options, opts);
      return mapIcgc(body)[0] ?? null;
    },
  };
}

// ─────────────────────────── Merge (ICGC + Photon) ───────────────────────────

/** Duplicates closer than this are merged (data-sources "Photon": ~50 m). */
export const MERGE_DEDUPE_M = 50;
/** Results shown on the phone. */
export const SEARCH_MAX_RESULTS = 8;

/** Lower-case, accents stripped, punctuation to spaces. */
export function foldText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9·]+/g, ' ')
    .trim();
}

/** Every typed word appears in the place's name or label (accent-insensitive). */
export function matchesAllWords(place: Place, text: string): boolean {
  const words = foldText(text).split(' ').filter((w) => w.length > 0);
  if (!words.length) return true;
  const hay = ` ${foldText(`${place.name} ${place.label}`)} `;
  return words.every((w) => hay.includes(` ${w}`) || hay.includes(w));
}

const LANDMARK_AMENITIES: ReadonlySet<string> = new Set(['place_of_worship', 'university', 'college', 'hospital', 'library', 'theatre', 'arts_centre', 'townhall', 'marketplace']);

/** Destination-likeness within a distance bucket: stations, then landmarks, places, addresses, other POIs. */
export function kindRank(place: Place): number {
  if (place.kind === 'station') return 0;
  if (place.kind === 'poi') {
    const [key = '', value = ''] = (place.category ?? '').split('=');
    if (key === 'tourism' || key === 'historic' || key === 'leisure' || (key === 'amenity' && LANDMARK_AMENITIES.has(value))) return 1;
    return 4;
  }
  if (place.kind === 'toponym') return 2;
  return 3;
}

/** Distance buckets for the ranking (1 km): nearer first, kind decides inside a bucket. */
export const RANK_BUCKET_M = 1000;

/**
 * One list from several providers (ICGC first, then Photon): places that contain every typed
 * word first; then by 1 km distance bucket (unknown distance last); inside a bucket stations,
 * landmarks, places, addresses, other POIs; then the providers' own order. A place within
 * MERGE_DEDUPE_M of a better-ranked one is dropped; ≤ SEARCH_MAX_RESULTS.
 */
export function mergePlaces(lists: ReadonlyArray<readonly Place[]>, text: string, max = SEARCH_MAX_RESULTS): Place[] {
  const all = lists.flatMap((list, li) =>
    list.map((place, i) => ({
      place,
      li,
      i,
      match: matchesAllWords(place, text),
      bucket: place.distanceM === undefined ? Number.POSITIVE_INFINITY : Math.floor(place.distanceM / RANK_BUCKET_M),
      rank: kindRank(place),
    })),
  );
  all.sort((a, b) => {
    if (a.match !== b.match) return a.match ? -1 : 1;
    if (a.bucket !== b.bucket) return a.bucket - b.bucket;
    if (a.rank !== b.rank) return a.rank - b.rank;
    return a.li - b.li || a.i - b.i;
  });
  const out: Place[] = [];
  for (const { place } of all) {
    if (out.some((o) => haversineM(o.location, place.location) <= MERGE_DEDUPE_M)) continue;
    out.push(place);
    if (out.length >= max) break;
  }
  return out;
}
