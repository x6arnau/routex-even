// Saved places and recents (testing §2.8) and the typed storage wrapper (architecture §7.1).
import { describe, expect, it } from 'vitest';
import type { Place } from '../../../shared/types';
import { addRecent, destinationEntries, loadPlaces, MAX_RECENTS, savePlaces, withRecent } from '../../../src/store/places';
import { createStore, memoryBackend, STORAGE_KEYS } from '../../../src/store/storage';

const place = (id: string, lat: number, lon = 2.17): Place => ({ id, name: id, label: id, location: { lat, lon }, kind: 'poi', source: 'photon' });

describe('storage', () => {
  it('writes versioned JSON under registered keys and rejects other versions or garbage', () => {
    const backend = memoryBackend();
    const store = createStore(backend);
    store.write('places', { favourites: [] });
    expect(JSON.parse(backend.getItem(STORAGE_KEYS.places) ?? '{}')).toEqual({ favourites: [], v: 1 });
    backend.setItem(STORAGE_KEYS.recents, JSON.stringify({ v: 99, items: [] }));
    expect(store.read('recents')).toBeNull();
    backend.setItem(STORAGE_KEYS.recents, '{not json');
    expect(store.read('recents')).toBeNull();
  });

  it('never throws on a failing backend', () => {
    const errors: string[] = [];
    const store = createStore({ getItem: () => { throw new Error('x'); }, setItem: () => { throw new Error('quota'); }, removeItem: () => {} }, (m) => errors.push(m));
    expect(store.read('places')).toBeNull();
    expect(store.write('places', { favourites: [] })).toBe(false);
    expect(errors).toHaveLength(1);
  });
});

describe('places and recents', () => {
  it('keeps recents most-recent first, deduplicated by id and within 50 m, max 10', () => {
    let items: Place[] = [];
    for (let i = 0; i < 12; i++) items = withRecent(items, place(`p${i}`, 41.38 + i * 0.01));
    expect(items).toHaveLength(MAX_RECENTS);
    expect(items[0].id).toBe('p11');
    items = withRecent(items, place('p5', 41.43));
    expect(items[0].id).toBe('p5');
    expect(items.filter((p) => p.id === 'p5')).toHaveLength(1);
    items = withRecent(items, place('near-p5', 41.4302));
    expect(items[0].id).toBe('near-p5');
    expect(items.some((p) => p.id === 'p5')).toBe(false);
  });

  it('lists Home, Work, favourites (≤ 8) in order; recents separately', () => {
    const store = createStore(memoryBackend());
    savePlaces(store, { v: 1, home: place('home', 41.4), work: place('work', 41.41), favourites: Array.from({ length: 10 }, (_, i) => place(`f${i}`, 41.3 + i / 100)) });
    const data = loadPlaces(store);
    expect(data.favourites).toHaveLength(8);
    const saved = destinationEntries(data, [], 'saved');
    expect(saved.map((e) => e.kind).slice(0, 3)).toEqual(['home', 'work', 'favourite']);
    const recents = addRecent(store, place('r1', 41.39));
    expect(destinationEntries(data, recents, 'recent')).toEqual([{ kind: 'recent', place: recents[0] }]);
  });
});
