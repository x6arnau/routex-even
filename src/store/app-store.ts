// The one Store of the page (architecture §2.1, §7.1): the phone UI and the glasses runtime read
// and write the same localStorage-backed store, so saved places, recents and settings edited on
// the phone are what S1/S2 and the engine see. Created on first use.
import { createStore, type Store } from './storage';

let instance: Store | null = null;
let errorSink: ((message: string) => void) | undefined;

/** The shared store. `onError` (first caller wins; glasses-main passes rwarn) reports failed writes. */
export function appStore(onError?: (message: string) => void): Store {
  if (onError && !errorSink) errorSink = onError;
  instance ??= createStore(undefined, (message) => errorSink?.(message));
  return instance;
}

/** Tests: swap the shared store (e.g. a memory backend). */
export function setAppStore(store: Store | null): void {
  instance = store;
}
