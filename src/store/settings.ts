// User settings under `routex.settings` (architecture §7.1), edited on the phone Settings screen
// (src/phone/settings.tsx, slice 8) and read by the glasses runtime:
//   - `language`: 'auto' (follow the phone, es* → Spanish, else English), 'es' or 'en' (F10).
//     The HUD and the phone UI use the same resolved language; a change applies at once.
//   - `preferLift`: prefer entrances / exits with a lift (navigation-engine §9.2 / §13). Read by
//     the engine through `routeChosen.prefs`. Information only, not step-free routing. Default off.
//   - `compass`: phone-compass heading opt-in (F17, ADR-004). Only true after the user tapped the
//     switch (iOS asks for the motion permission in that tap). The runtime listens to
//     DeviceOrientationEvent only while it is on (location/compass.ts, started and stopped by
//     runtime/phone-link.ts). Default off.
// Unknown fields are kept (forward compatibility). Never holds anything secret.
import type { JourneyPrefs } from '../engine/types';
import { resolveLang, type Lang } from '../i18n';
import type { Store } from './storage';

export type LanguageSetting = 'auto' | Lang;

export interface SettingsData {
  v: number;
  language?: LanguageSetting;
  /** Prefer entrances / exits with a lift. Default off. */
  preferLift?: boolean;
  /** Phone compass heading (F17). Default off; only set from a user tap. */
  compass?: boolean;
  [key: string]: unknown;
}

/** The settings with defaults filled in (what the screens show). */
export interface Settings {
  language: LanguageSetting;
  preferLift: boolean;
  compass: boolean;
}

export const DEFAULT_SETTINGS: Settings = { language: 'auto', preferLift: false, compass: false };

export function loadSettings(store: Store): SettingsData {
  return store.read<SettingsData>('settings') ?? { v: 1 };
}

export function readSettings(store: Store): Settings {
  const s = loadSettings(store);
  return {
    language: s.language === 'es' || s.language === 'en' ? s.language : 'auto',
    preferLift: s.preferLift === true,
    compass: s.compass === true,
  };
}

/** Merges `patch` into the stored settings (unknown fields kept). False when the write failed. */
export function updateSettings(store: Store, patch: Partial<Settings>): boolean {
  const { v: _v, ...rest } = loadSettings(store);
  return store.write('settings', { ...rest, ...patch });
}

/** The language the HUD and the phone UI use: the setting, else the phone's language (F10). */
export function settingsLang(store: Store, navigatorLanguage: string | undefined): Lang {
  const { language } = readSettings(store);
  return resolveLang(language === 'auto' ? null : language, navigatorLanguage);
}

/** The engine's view of the settings (routeChosen `prefs`). */
export function journeyPrefs(store: Store): JourneyPrefs {
  return readSettings(store).preferLift ? { preferLift: true } : {};
}

export function setPreferLift(store: Store, on: boolean): boolean {
  return updateSettings(store, { preferLift: on });
}
