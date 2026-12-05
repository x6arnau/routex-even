// Phone UI state (architecture §2.1): the shared store (places, recents, settings), the phone bus
// (journey snapshot in, commands out) and the resolved language. Screens never call the SDK: they
// write the store and send bus commands; the glasses runtime reacts (runtime/phone-link.ts).
import { createContext, useCallback, useContext, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { Place } from '../../shared/types';
import { resolveLang, type Lang } from '../i18n';
import { pt, type PhoneKey } from '../i18n/phone';
import { loadPlaces, loadRecents, type PlacesData } from '../store/places';
import type { JourneySnapshot, PhoneBus, PhoneCommand, PhoneCommandResult } from '../store/phone-bus';
import { readSettings, updateSettings, type Settings } from '../store/settings';
import type { Store } from '../store/storage';

export interface PhoneContextValue {
  lang: Lang;
  t: (key: PhoneKey, params?: Record<string, string | number>) => string;
  store: Store;
  bus: PhoneBus;
  settings: Settings;
  /** Persists the patch and tells the glasses runtime (language / compass apply at once). */
  saveSettings(patch: Partial<Settings>): void;
  places: PlacesData;
  recents: Place[];
  /** Re-reads places and recents and tells the glasses runtime (S1 / S2 are rebuilt). */
  placesChanged(): void;
  send(command: PhoneCommand): PhoneCommandResult;
}

const PhoneContext = createContext<PhoneContextValue | null>(null);

export interface PhoneProviderProps {
  store: Store;
  bus: PhoneBus;
  navigatorLanguage?: string;
  children: ReactNode;
}

export function PhoneProvider({ store, bus, navigatorLanguage, children }: PhoneProviderProps) {
  const [settings, setSettings] = useState<Settings>(() => readSettings(store));
  const [places, setPlaces] = useState<PlacesData>(() => loadPlaces(store));
  const [recents, setRecents] = useState<Place[]>(() => loadRecents(store));
  // Re-read the store whenever the runtime publishes: it adds recents (a route planned from S2),
  // and at start-up (dev reset / seeds) it may have rewritten places and settings after the phone
  // UI mounted. Only on a published change, never per tick.
  const rev = useSyncExternalStore(bus.subscribe, () => bus.snapshot().rev);
  const [seenRev, setSeenRev] = useState(rev);
  if (rev !== seenRev) {
    setSeenRev(rev);
    setRecents(loadRecents(store));
    setPlaces(loadPlaces(store));
    setSettings(readSettings(store));
  }
  const lang = resolveLang(settings.language === 'auto' ? null : settings.language, navigatorLanguage);

  const saveSettings = useCallback(
    (patch: Partial<Settings>) => {
      updateSettings(store, patch);
      setSettings(readSettings(store));
      bus.send({ type: 'settingsChanged' });
    },
    [store, bus],
  );

  const placesChanged = useCallback(() => {
    setPlaces(loadPlaces(store));
    setRecents(loadRecents(store));
    bus.send({ type: 'placesChanged' });
  }, [store, bus]);

  const value = useMemo<PhoneContextValue>(
    () => ({
      lang,
      t: (key, params) => pt(lang, key, params),
      store,
      bus,
      settings,
      saveSettings,
      places,
      recents,
      placesChanged,
      send: (command) => bus.send(command),
    }),
    [lang, store, bus, settings, saveSettings, places, recents, placesChanged],
  );
  return <PhoneContext.Provider value={value}>{children}</PhoneContext.Provider>;
}

export function usePhone(): PhoneContextValue {
  const ctx = useContext(PhoneContext);
  if (!ctx) throw new Error('usePhone outside PhoneProvider');
  return ctx;
}

export function useJourney(): JourneySnapshot {
  const { bus } = usePhone();
  return useSyncExternalStore(bus.subscribe, bus.snapshot);
}
