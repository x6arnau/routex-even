// Saved places (Home, Work, ≤ 8 favourites) and recents (≤ 10, most recent first, deduplicated
// within ~50 m) — architecture §7.1 keys `routex.places` / `routex.recents`.
import type { LatLon, Place } from '../../shared/types';
import type { Store } from './storage';

export const MAX_FAVOURITES = 8;
export const MAX_RECENTS = 10;
export const RECENT_DEDUPE_M = 50;

export interface PlacesData {
  v: number;
  home?: Place;
  work?: Place;
  favourites: Place[];
}

export interface RecentsData {
  v: number;
  items: Place[];
}

export type DestinationKind = 'home' | 'work' | 'favourite' | 'recent';

export interface DestinationEntry {
  kind: DestinationKind;
  place: Place;
}

export function emptyPlaces(): PlacesData {
  return { v: 1, favourites: [] };
}

export function loadPlaces(store: Store): PlacesData {
  const data = store.read<PlacesData>('places');
  if (!data) return emptyPlaces();
  return { v: 1, ...(data.home ? { home: data.home } : {}), ...(data.work ? { work: data.work } : {}), favourites: (data.favourites ?? []).slice(0, MAX_FAVOURITES) };
}

export function savePlaces(store: Store, data: PlacesData): void {
  store.write('places', { ...data, favourites: data.favourites.slice(0, MAX_FAVOURITES) });
}

export function loadRecents(store: Store): Place[] {
  return (store.read<RecentsData>('recents')?.items ?? []).slice(0, MAX_RECENTS);
}

function approxDistanceM(a: LatLon, b: LatLon): number {
  const k = 111_320;
  const dx = (b.lon - a.lon) * k * Math.cos((a.lat * Math.PI) / 180);
  const dy = (b.lat - a.lat) * k;
  return Math.hypot(dx, dy);
}

/** Puts `place` first; drops entries with the same id or within RECENT_DEDUPE_M; keeps ≤ 10. */
export function withRecent(items: readonly Place[], place: Place): Place[] {
  const rest = items.filter((p) => p.id !== place.id && approxDistanceM(p.location, place.location) > RECENT_DEDUPE_M);
  return [place, ...rest].slice(0, MAX_RECENTS);
}

export function addRecent(store: Store, place: Place): Place[] {
  const items = withRecent(loadRecents(store), place);
  store.write('recents', { items });
  return items;
}

/** S2 list order: Home, Work, favourites (saved) — or recents. Index = list item index. */
export function destinationEntries(places: PlacesData, recents: readonly Place[], mode: 'saved' | 'recent'): DestinationEntry[] {
  if (mode === 'recent') return recents.map((place) => ({ kind: 'recent' as const, place }));
  const out: DestinationEntry[] = [];
  if (places.home) out.push({ kind: 'home', place: places.home });
  if (places.work) out.push({ kind: 'work', place: places.work });
  for (const place of places.favourites) out.push({ kind: 'favourite', place });
  return out;
}

export function hasAnyPlace(places: PlacesData, recents: readonly Place[]): boolean {
  return !!places.home || !!places.work || places.favourites.length > 0 || recents.length > 0;
}

// ─────────────────────────── Phone Places screen (F12, slice 8) ───────────────────────────
// Every write goes through savePlaces / the recents key; the phone then tells the glasses
// runtime (phone-bus `placesChanged`) so S1/S2 are rebuilt from the same store.

export type SavedSlot = 'home' | 'work';

let idSeq = 0;
/** `saved:<uuid>` (shared/types Place.id). */
export function newSavedId(): string {
  const uuid = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `${Date.now().toString(36)}-${(idSeq++).toString(36)}`;
  return `saved:${uuid}`;
}

/** A search result (or any place) as a saved place: its own id, `saved` kind, `user` source. */
export function asSavedPlace(place: Place, name?: string): Place {
  const label = name?.trim() || place.name;
  return {
    id: newSavedId(),
    name: label,
    label: place.label || label,
    location: place.location,
    ...(place.municipality ? { municipality: place.municipality } : {}),
    kind: 'saved',
    source: 'user',
  };
}

export function setSlot(store: Store, slot: SavedSlot, place: Place): PlacesData {
  const data = { ...loadPlaces(store), [slot]: place };
  savePlaces(store, data);
  return data;
}

export function clearSlot(store: Store, slot: SavedSlot): PlacesData {
  const { [slot]: _gone, ...rest } = loadPlaces(store);
  const data: PlacesData = { ...rest, v: 1, favourites: rest.favourites };
  savePlaces(store, data);
  return data;
}

export type AddFavouriteResult = { ok: true; data: PlacesData } | { ok: false; reason: 'full' | 'duplicate'; data: PlacesData };

/** Adds a favourite (≤ MAX_FAVOURITES; a place within RECENT_DEDUPE_M of one already saved is a duplicate). */
export function addFavourite(store: Store, place: Place): AddFavouriteResult {
  const data = loadPlaces(store);
  if (data.favourites.some((p) => p.id === place.id || approxDistanceM(p.location, place.location) <= RECENT_DEDUPE_M)) return { ok: false, reason: 'duplicate', data };
  if (data.favourites.length >= MAX_FAVOURITES) return { ok: false, reason: 'full', data };
  const next: PlacesData = { ...data, favourites: [...data.favourites, place] };
  savePlaces(store, next);
  return { ok: true, data: next };
}

export function removeFavourite(store: Store, id: string): PlacesData {
  const data = loadPlaces(store);
  const next: PlacesData = { ...data, favourites: data.favourites.filter((p) => p.id !== id) };
  savePlaces(store, next);
  return next;
}

export function removeRecent(store: Store, id: string): Place[] {
  const items = loadRecents(store).filter((p) => p.id !== id);
  store.write('recents', { items });
  return items;
}

export function clearRecents(store: Store): void {
  store.write('recents', { items: [] });
}
