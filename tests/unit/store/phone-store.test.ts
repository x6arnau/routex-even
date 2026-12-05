// Slice 8 store pieces: the phone bus (commands, change-only snapshots), settings (language,
// preferLift, compass; persisted, unknown fields kept) and the Places CRUD helpers (F12).
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import type { Place } from '../../../shared/types';
import { effectiveDevSearch, PANEL_PARAMS, panelExtra, panelQuery, parseDevParams } from '../../../src/dev/params';
import {
  addFavourite,
  asSavedPlace,
  clearRecents,
  clearSlot,
  loadPlaces,
  loadRecents,
  MAX_FAVOURITES,
  removeFavourite,
  removeRecent,
  setSlot,
} from '../../../src/store/places';
import { createPhoneBus } from '../../../src/store/phone-bus';
import { journeyPrefs, loadSettings, readSettings, settingsLang, updateSettings } from '../../../src/store/settings';
import { createStore, memoryBackend, STORAGE_KEYS } from '../../../src/store/storage';

const place = (id: string, lat: number, lon = 2.17): Place => ({ id, name: id, label: `${id}, Barcelona`, location: { lat, lon }, kind: 'poi', source: 'photon' });

describe('phone bus', () => {
  it('publishes only real changes and bumps the revision', () => {
    const bus = createPhoneBus();
    let calls = 0;
    const off = bus.subscribe(() => calls++);
    expect(bus.snapshot()).toMatchObject({ glasses: 'connecting', state: null, rev: 0 });
    bus.publish({ glasses: 'connected', state: 'IDLE' });
    bus.publish({ glasses: 'connected', state: 'IDLE', bias: undefined });
    expect(calls).toBe(1);
    bus.publish({ bias: { lat: 41.387, lon: 2.17 } });
    bus.publish({ bias: { lat: 41.387, lon: 2.17 } }); // equal value, new object
    expect(calls).toBe(2);
    bus.publish({ bias: undefined });
    expect('bias' in bus.snapshot()).toBe(false);
    expect(bus.snapshot().rev).toBe(3);
    off();
    bus.publish({ state: 'PLANNING' });
    expect(calls).toBe(3);
  });

  it('routes commands to the one handler; unhandled → noGlasses', () => {
    const bus = createPhoneBus();
    expect(bus.send({ type: 'cancel' })).toEqual({ ok: false, reason: 'noGlasses' });
    const seen: string[] = [];
    const off = bus.handle((c) => (seen.push(c.type), { ok: true }));
    expect(bus.send({ type: 'end' })).toEqual({ ok: true });
    off();
    expect(bus.send({ type: 'end' })).toEqual({ ok: false, reason: 'noGlasses' });
    expect(seen).toEqual(['end']);
  });
});

describe('settings', () => {
  it('defaults, partial updates, unknown fields kept, persisted under routex.settings', () => {
    const backend = memoryBackend();
    const store = createStore(backend);
    expect(readSettings(store)).toEqual({ language: 'auto', preferLift: false, compass: false });
    store.write('settings', { future: 'x' });
    updateSettings(store, { language: 'es' });
    updateSettings(store, { compass: true });
    expect(readSettings(store)).toEqual({ language: 'es', preferLift: false, compass: true });
    expect(loadSettings(store).future).toBe('x');
    // A reload = a new store on the same storage.
    expect(readSettings(createStore(backend))).toEqual({ language: 'es', preferLift: false, compass: true });
    expect(JSON.parse(backend.getItem(STORAGE_KEYS.settings)!).v).toBe(1);
  });

  it('language: the setting wins, else the phone language (es* → es, else en)', () => {
    const store = createStore(memoryBackend());
    expect(settingsLang(store, 'es-ES')).toBe('es');
    expect(settingsLang(store, 'ca-ES')).toBe('en');
    updateSettings(store, { language: 'en' });
    expect(settingsLang(store, 'es-ES')).toBe('en');
    store.write('settings', { language: 'fr' });
    expect(readSettings(store).language).toBe('auto');
  });

  it('preferLift feeds the engine prefs', () => {
    const store = createStore(memoryBackend());
    expect(journeyPrefs(store)).toEqual({});
    updateSettings(store, { preferLift: true });
    expect(journeyPrefs(store)).toEqual({ preferLift: true });
  });
});

describe('places CRUD (phone Places screen)', () => {
  it('saved copies get their own id, saved kind and user source', () => {
    const saved = asSavedPlace(place('photon:N1', 41.4));
    expect(saved.id).toMatch(/^saved:/);
    expect(saved).toMatchObject({ kind: 'saved', source: 'user', name: 'photon:N1', location: { lat: 41.4, lon: 2.17 } });
    expect(asSavedPlace(place('photon:N1', 41.4)).id).not.toBe(saved.id);
  });

  it('Home / Work set and cleared; favourites ≤ 8 without near-duplicates; removal by id', () => {
    const store = createStore(memoryBackend());
    setSlot(store, 'home', place('saved:h', 41.4));
    setSlot(store, 'work', place('saved:w', 41.41));
    expect(loadPlaces(store)).toMatchObject({ home: { id: 'saved:h' }, work: { id: 'saved:w' } });
    clearSlot(store, 'home');
    expect(loadPlaces(store).home).toBeUndefined();
    expect(loadPlaces(store).work?.id).toBe('saved:w');

    for (let i = 0; i < MAX_FAVOURITES; i++) expect(addFavourite(store, place(`saved:f${i}`, 41.3 + i * 0.01)).ok).toBe(true);
    expect(addFavourite(store, place('saved:extra', 41.6))).toMatchObject({ ok: false, reason: 'full' });
    removeFavourite(store, 'saved:f3');
    expect(addFavourite(store, place('saved:near', 41.3 + 0.0001))).toMatchObject({ ok: false, reason: 'duplicate' });
    expect(addFavourite(store, place('saved:new', 41.7)).ok).toBe(true);
    expect(loadPlaces(store).favourites.map((p) => p.id)).not.toContain('saved:f3');
    expect(loadPlaces(store).favourites).toHaveLength(MAX_FAVOURITES);
  });

  it('recents: remove one, clear all', () => {
    const store = createStore(memoryBackend());
    store.write('recents', { items: [place('a', 41.4), place('b', 41.41)] });
    expect(removeRecent(store, 'a').map((p) => p.id)).toEqual(['b']);
    clearRecents(store);
    expect(loadRecents(store)).toEqual([]);
  });
});

describe('dev params (slice 8 additions)', () => {
  it('geocode defaults to fixtures with a scenario / fixtures=client, live otherwise; phoneScript parsed', () => {
    expect(parseDevParams('').geocode).toBe('live');
    expect(parseDevParams('?scenario=espanya-sagrada').geocode).toBe('fixtures');
    expect(parseDevParams('?fixtures=client&geocode=live').geocode).toBe('live');
    expect(parseDevParams('?phoneScript=search&phoneRoute=places')).toMatchObject({ phoneScript: 'search', phoneRoute: 'places' });
  });

  it('the dev panel has a field for every setting-like URL param parseDevParams reads', () => {
    const src = readFileSync(new URL('../../../src/dev/params.ts', import.meta.url), 'utf8');
    const read = new Set([...src.matchAll(/q\.(?:get|has)\('([A-Za-z]+)'\)/g)].map((m) => m[1]));
    for (const oneShot of ['reset', 'smoke', 'gallery', 'item', 'items', 'phoneScript', 'storeShot']) read.delete(oneShot);
    for (const k of read) expect(PANEL_PARAMS as readonly string[]).toContain(k);
  });

  it('saving the panel keeps stored keys it has no field for ("Other params")', () => {
    const stored = 'scenario=ft5&custom=7&reset=1';
    expect(panelExtra(stored)).toBe('custom=7&reset=1');
    const values = { scenario: 'ft3-gracia', gpsGap: '60-120', speed: ' ' };
    expect(panelQuery(values, panelExtra(stored))).toBe('scenario=ft3-gracia&gpsGap=60-120&custom=7&reset=1');
    // A field key typed in "Other params" never overrides its field; a leading ? is fine.
    expect(panelQuery({ scenario: 'a' }, '?scenario=b&x=1')).toBe('scenario=a&x=1');
  });

  it('storeShot=1 (README / store phone screenshots) is a one-shot, never taken from storage', () => {
    expect(parseDevParams('?storeShot=1').storeShot).toBe(true);
    expect(parseDevParams('').storeShot).toBe(false);
    expect(effectiveDevSearch('storeShot=1&scenario=ft5', '')).toBe('?scenario=ft5');
    expect(effectiveDevSearch('', '?storeShot=1')).toBe('?storeShot=1');
  });

  it('the dev panel params merge under the URL; one-shot actions never come from storage', () => {
    expect(effectiveDevSearch('scenario=ft5&mockGps=route&reset=1&phoneScript=search', '?mockGps=static&lang=es')).toBe('?scenario=ft5&mockGps=static&lang=es');
    expect(effectiveDevSearch(null, '')).toBe('');
  });
});
