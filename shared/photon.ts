// Photon GeoJSON → Place[] (api-contract §8.2). Shared by the Worker route (server/routes/
// geocode.ts) and the dev fixture geocoder (src/dev/fixture-geocode.ts), so fixtures answer
// exactly like the Worker. Pure: no fetch, no Worker or DOM types.
import { haversineM, inCatalunya, round6 } from './geo';
import type { LatLon, Place, PlaceKind } from './types';

/** Places returned (api-contract §8.2). */
export const POI_MAX_RESULTS = 10;
/** Same-name duplicates closer than this are merged (api-contract §8.2). */
export const POI_DEDUPE_M = 50;

export interface PhotonProperties {
  osm_type?: string;
  osm_id?: number;
  osm_key?: string;
  osm_value?: string;
  name?: string;
  street?: string;
  housenumber?: string;
  city?: string;
  county?: string;
  state?: string;
  country?: string;
  type?: string;
}

export interface PhotonFeature {
  type?: string;
  geometry?: { type?: string; coordinates?: number[] };
  properties?: PhotonProperties;
}

export interface PhotonResponse {
  type?: string;
  features?: PhotonFeature[];
}

/** `osm_key=osm_value` pairs that are never a destination (api-contract §8.2 filters). */
const DROP_VALUES: Record<string, ReadonlySet<string>> = {
  railway: new Set(['construction', 'proposed', 'abandoned', 'disused', 'razed', 'stop', 'platform']),
  public_transport: new Set(['platform', 'stop_position']),
};
/** Whole keys that are never a destination (defibrillators, fire hydrants…). */
const DROP_KEYS: ReadonlySet<string> = new Set(['emergency']);

const STATION_CATEGORIES: ReadonlySet<string> = new Set(['railway=station', 'railway=subway_entrance', 'railway=halt', 'public_transport=station']);

export function photonKind(p: PhotonProperties): PlaceKind {
  const category = `${p.osm_key ?? ''}=${p.osm_value ?? ''}`;
  if (STATION_CATEGORIES.has(category)) return 'station';
  if (!p.name && p.housenumber) return 'address';
  return 'poi';
}

function dropped(p: PhotonProperties): boolean {
  const key = p.osm_key ?? '';
  if (DROP_KEYS.has(key)) return true;
  return DROP_VALUES[key]?.has(p.osm_value ?? '') ?? false;
}

const KIND_RANK: Record<PlaceKind, number> = { station: 0, poi: 1, address: 2, toponym: 3, saved: 4, current: 5 };

/**
 * Photon GeoJSON → Place[] (api-contract §8.2 mapping table), in Photon's relevance order:
 * drops non-destinations and anything outside the Catalunya bbox, merges same-name duplicates
 * within 50 m (keeping the better kind: station > poi > address), ≤ POI_MAX_RESULTS.
 */
export function mapPhoton(body: PhotonResponse, near?: LatLon): Place[] {
  const out: Place[] = [];
  for (const f of body.features ?? []) {
    const p = f.properties ?? {};
    const c = f.geometry?.coordinates;
    if (!c || c.length < 2 || !Number.isFinite(c[0]) || !Number.isFinite(c[1])) continue;
    const location = round6({ lat: c[1], lon: c[0] });
    if (!inCatalunya(location) || dropped(p)) continue;
    const street = [p.street, p.housenumber].filter(Boolean).join(' ');
    const name = (p.name ?? '').trim() || street;
    if (!name) continue;
    const city = p.city ?? p.county;
    const kind = photonKind(p);
    const place: Place = {
      id: `photon:${(p.osm_type ?? 'X').slice(0, 1).toUpperCase()}${p.osm_id ?? `${location.lat},${location.lon}`}`,
      name,
      label: city && city !== name ? `${name}, ${city}` : name,
      location,
      ...(city ? { municipality: city } : {}),
      kind,
      ...(p.osm_key && p.osm_value ? { category: `${p.osm_key}=${p.osm_value}` } : {}),
      source: 'photon',
      ...(near ? { distanceM: Math.round(haversineM(near, location)) } : {}),
    };
    const twin = out.findIndex((o) => o.name.toLocaleLowerCase() === name.toLocaleLowerCase() && haversineM(o.location, location) <= POI_DEDUPE_M);
    if (twin >= 0) {
      // Keep the first position in the list but the better kind (a station beats its stop nodes).
      if (KIND_RANK[kind] < KIND_RANK[out[twin].kind]) out[twin] = place;
      continue;
    }
    out.push(place);
  }
  return out.slice(0, POI_MAX_RESULTS);
}
