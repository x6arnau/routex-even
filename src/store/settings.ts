// User settings under `routex.settings` (architecture §7.1). Slice 6 adds the one the engine
// reads: the lift preference (navigation-engine §9.2 / §13; information only, not step-free
// routing). The phone Settings screen (slice 8) edits the rest; unknown fields are kept.
import type { JourneyPrefs } from '../engine/types';
import type { Store } from './storage';

export interface SettingsData {
  v: number;
  /** Prefer entrances / exits with a lift. Default off. */
  preferLift?: boolean;
  [key: string]: unknown;
}

export function loadSettings(store: Store): SettingsData {
  return store.read<SettingsData>('settings') ?? { v: 1 };
}

/** The engine's view of the settings (routeChosen `prefs`). */
export function journeyPrefs(store: Store): JourneyPrefs {
  return loadSettings(store).preferLift === true ? { preferLift: true } : {};
}

export function setPreferLift(store: Store, on: boolean): boolean {
  const { v: _v, ...rest } = loadSettings(store);
  return store.write('settings', { ...rest, preferLift: on });
}
