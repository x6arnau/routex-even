// Dev params saved by the Settings dev panel (`routex.devParams`), merged under the page URL's
// (params.ts effectiveDevSearch). Lets the QR sideload use scenarios, mock GPS and fixtures
// without editing the URL. Dev builds only (DEV_SENTINEL; reached via dynamic import).
import type { Store } from '../store/storage';
import { effectiveDevSearch } from './params';
import { DEV_SENTINEL } from './sentinel';

export const PARAM_STORE_MARKER = DEV_SENTINEL;

interface StoredDevParams {
  v: number;
  query: string;
}

export function storedDevSearch(store: Store): string | null {
  const q = store.read<StoredDevParams>('devParams')?.query;
  return typeof q === 'string' && q ? q : null;
}

export function saveDevSearch(store: Store, query: string): boolean {
  const clean = new URLSearchParams(query);
  for (const [k, v] of [...clean]) if (v === '') clean.delete(k);
  if (![...clean].length) {
    store.remove('devParams');
    return true;
  }
  return store.write('devParams', { query: clean.toString() });
}

/** The params the dev harness and the phone dev hooks use: stored panel params + the URL. */
export function devSearch(store: Store, urlSearch = typeof window === 'undefined' ? '' : window.location.search): string {
  return effectiveDevSearch(storedDevSearch(store), urlSearch);
}
