// Phone Places (F12): Home / Work / favourites / recents CRUD on the shared store, each change
// announced to the glasses (`placesChanged`), the Set flow through the Search picker, tap = plan.
import { act, fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { setGeocoder, type PhoneGeocoder } from '../../src/data/geocode';
import { PlacesScreen } from '../../src/phone/places';
import { loadPlaces, loadRecents, MAX_FAVOURITES, savePlaces } from '../../src/store/places';
import { createStore, memoryBackend } from '../../src/store/storage';
import { place, renderApp, renderScreen } from './helpers';

const home = place('saved:h', 'Carrer de Mallorca 401', 41.4036, 2.1565, { kind: 'saved', source: 'user' });
const work = place('saved:w', 'Torre Glòries', 41.4034, 2.1896, { kind: 'saved', source: 'user' });
const fav = place('saved:f', 'Mercat de la Boqueria', 41.3818, 2.1716, { kind: 'saved', source: 'user' });
const recent = place('photon:R1', 'Park Güell', 41.4145, 2.1527);

function seeded() {
  const store = createStore(memoryBackend());
  savePlaces(store, { v: 1, home, work, favourites: [fav] });
  store.write('recents', { items: [recent] });
  return store;
}

describe('phone Places', () => {
  it('lists Home, Work, favourites and recents from the store', () => {
    renderScreen(<PlacesScreen />, '/places', { store: seeded() });
    expect(screen.getByRole('heading', { level: 1, name: 'Places' })).toBeTruthy();
    expect(within(screen.getByTestId('slot-home')).getByText('Carrer de Mallorca 401')).toBeTruthy();
    expect(within(screen.getByTestId('slot-work')).getByText('Torre Glòries')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Favourites (1/8)' })).toBeTruthy();
    expect(within(screen.getByTestId('favourites')).getByText('Mercat de la Boqueria')).toBeTruthy();
    expect(within(screen.getByTestId('recents')).getByText('Park Güell')).toBeTruthy();
  });

  it('removes a favourite, Home and a recent; clears recents — each sends placesChanged', () => {
    const h = renderScreen(<PlacesScreen />, '/places', { store: seeded() });
    fireEvent.click(screen.getByRole('button', { name: 'Remove Mercat de la Boqueria' }));
    expect(loadPlaces(h.store).favourites).toEqual([]);
    expect(screen.getByText('No favourites yet.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Remove Home' }));
    expect(loadPlaces(h.store).home).toBeUndefined();
    expect(within(screen.getByTestId('slot-home')).getByText('Not set')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Remove Park Güell' }));
    expect(loadRecents(h.store)).toEqual([]);
    expect(h.commands.filter((c) => c.type === 'placesChanged')).toHaveLength(3);
    // Work survives.
    expect(loadPlaces(h.store).work?.name).toBe('Torre Glòries');
  });

  it('Clear recents empties the list', () => {
    const h = renderScreen(<PlacesScreen />, '/places', { store: seeded() });
    fireEvent.click(screen.getByRole('button', { name: 'Clear recents' }));
    expect(loadRecents(h.store)).toEqual([]);
    expect(screen.getByText(/Destinations you start appear here/)).toBeTruthy();
  });

  it('tapping a place plans a route to it on the glasses', () => {
    const h = renderScreen(<PlacesScreen />, '/places', { store: seeded() });
    fireEvent.click(screen.getByRole('button', { name: 'Plan a route to Mercat de la Boqueria' }));
    expect(h.commands).toEqual([{ type: 'plan', place: fav }]);
  });

  it('hides "Add favourite" at 8 favourites', () => {
    const store = createStore(memoryBackend());
    savePlaces(store, { v: 1, favourites: Array.from({ length: MAX_FAVOURITES }, (_, i) => place(`saved:${i}`, `Fav ${i}`, 41.38 + i * 0.01)) });
    renderScreen(<PlacesScreen />, '/places', { store });
    expect(screen.getByRole('heading', { name: 'Favourites (8/8)' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add favourite' })).toBeNull();
  });

  it('Set Home goes through the Search picker and back to Places', async () => {
    const picked = place('icgc:address:41.40194,2.17281', 'Plaça de la Sagrada Família', 41.40194, 2.17281, { kind: 'address', source: 'icgc' });
    const geocoder: PhoneGeocoder = {
      searchDetailed: async () => ({ places: [picked], sources: ['icgc'], failed: [] }),
      search: async () => [picked],
      reverse: async () => null,
    };
    setGeocoder(geocoder);
    const h = renderApp('/places');
    fireEvent.click(screen.getByRole('button', { name: 'Set Home' }));
    expect(h.location()).toBe('/search?save=home');
    expect(screen.getByRole('heading', { level: 1, name: 'Choose Home' })).toBeTruthy();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Destination' }), { target: { value: 'plaça sagrada' } });
    const pick = await screen.findByRole('button', { name: 'Choose Plaça de la Sagrada Família' }, { timeout: 2000 });
    fireEvent.click(pick);
    await act(async () => {
      await Promise.resolve();
    });
    expect(h.location()).toBe('/places');
    expect(within(screen.getByTestId('slot-home')).getByText('Plaça de la Sagrada Família')).toBeTruthy();
    expect(loadPlaces(h.store).home).toMatchObject({ name: 'Plaça de la Sagrada Família', kind: 'saved', source: 'user', location: picked.location });
    expect(h.commands).toContainEqual({ type: 'placesChanged' });
  });
});
