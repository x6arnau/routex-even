// Dev seeding (`seedPlaces=demo`): the simulator's localStorage may or may not survive a relaunch
// (testing §4.0) and the HUD runner resets it (`reset=1`), so saved places and recents are written
// at launch, after the reset. With a scenario the scenario's own seed is
// used (Home, Work and the destination in recents); otherwise a default Home/Work pair.
import type { Place } from '../../shared/types';
import { savePlaces } from '../store/places';
import type { Store } from '../store/storage';
import type { ScenarioDef } from './fixture-client';
import { DEV_SENTINEL } from './sentinel';

export const SEED_MARKER = DEV_SENTINEL;

const DEFAULT_HOME: Place = { id: 'saved:home', name: 'Home', label: 'Home', location: { lat: 41.4036, lon: 2.1565 }, kind: 'saved', source: 'user' };
const DEFAULT_WORK: Place = { id: 'saved:work', name: 'Work', label: 'Work', location: { lat: 41.4034, lon: 2.1946 }, kind: 'saved', source: 'user' };

export function seedPlaces(store: Store, mode: string, scenario?: ScenarioDef): boolean {
  if (mode === 'none' || mode === 'empty') {
    store.remove('places');
    store.remove('recents');
    return true;
  }
  if (mode !== 'demo') return false;
  const seed = scenario?.seed ?? { places: { home: DEFAULT_HOME, work: DEFAULT_WORK, favourites: [] }, recents: [] };
  savePlaces(store, { v: 1, ...(seed.places.home ? { home: seed.places.home } : {}), ...(seed.places.work ? { work: seed.places.work } : {}), favourites: seed.places.favourites });
  store.write('recents', { items: seed.recents });
  return true;
}
