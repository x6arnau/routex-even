// Typed localStorage wrapper with a key registry (architecture §7.1). The only module that
// touches localStorage. Values are JSON with a schema version `v`; reads of unparsable or
// old-schema values return null; writes never throw (quota errors are swallowed and reported).

/** Registered keys (architecture §7.1). */
export const STORAGE_KEYS = {
  activeJourney: 'routex.activeJourney',
  places: 'routex.places',
  recents: 'routex.recents',
  settings: 'routex.settings',
  tileCache: 'routex.tileCache',
} as const;

export type StorageKeyName = keyof typeof STORAGE_KEYS;

/** Current schema version per key. */
export const SCHEMA_VERSION: Record<StorageKeyName, number> = {
  activeJourney: 1,
  places: 1,
  recents: 1,
  settings: 1,
  tileCache: 1,
};

/** The subset of the Web Storage API used (a Map-backed fake implements it in tests). */
export interface StorageBackend {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function memoryBackend(): StorageBackend {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  };
}

function defaultBackend(): StorageBackend {
  try {
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch {
    // Access can throw (privacy mode): fall through to memory.
  }
  return memoryBackend();
}

export interface Store {
  read<T extends { v: number }>(name: StorageKeyName): T | null;
  /** Writes `{ ...value, v }`; returns false when the write failed. */
  write<T extends object>(name: StorageKeyName, value: T): boolean;
  remove(name: StorageKeyName): void;
}

export function createStore(backend: StorageBackend = defaultBackend(), onError?: (message: string) => void): Store {
  return {
    read<T extends { v: number }>(name: StorageKeyName): T | null {
      try {
        const raw = backend.getItem(STORAGE_KEYS[name]);
        if (raw === null) return null;
        const value = JSON.parse(raw) as T;
        if (typeof value !== 'object' || value === null || value.v !== SCHEMA_VERSION[name]) return null;
        return value;
      } catch {
        return null;
      }
    },
    write(name, value) {
      try {
        backend.setItem(STORAGE_KEYS[name], JSON.stringify({ ...value, v: SCHEMA_VERSION[name] }));
        return true;
      } catch (error) {
        onError?.(`storage write failed key=${STORAGE_KEYS[name]}${error instanceof Error ? ` (${error.name})` : ''}`);
        return false;
      }
    },
    remove(name) {
      try {
        backend.removeItem(STORAGE_KEYS[name]);
      } catch {
        // ignore
      }
    },
  };
}
