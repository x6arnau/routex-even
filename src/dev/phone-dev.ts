// Phone UI dev hooks (dev builds only; main.tsx reaches this through
// `if (import.meta.env.DEV) await import(...)`). Runs before React mounts:
//   - the params are the URL's over the ones saved by the Settings dev panel (param-store.ts),
//     so they also apply in the QR sideload;
//   - `geocode=fixtures` (default with fixtures=client / a scenario) swaps in the fixture geocoder;
//   - `phoneRoute=<screen>` opens that phone screen (search, places, route, settings, licences);
//   - `phoneScript=<id>` drives the phone UI for the HUD scenarios (phone-script.ts);
//   - `storeShot=1` marks the page (`<html data-routex-store-shot>`) so Settings renders as in a
//     production build (no dev panel, no dev server line): README / store screenshots.
// Logs: `phone dev geocode= route= script=`, search sessions' `search seq= n=` (no text).
import { setGeocoder, setSearchLog } from '../data/geocode';
import { rlog } from '../glasses/log';
import type { Store } from '../store/storage';
import { createFixtureGeocoder } from './fixture-geocode';
import { devSearch } from './param-store';
import { parseDevParams } from './params';
import { DEV_SENTINEL } from './sentinel';

export const PHONE_DEV_MARKER = DEV_SENTINEL;

const SCREENS = new Set(['search', 'places', 'route', 'settings', 'licences']);

export async function setupPhoneDev(store: Store): Promise<void> {
  const params = parseDevParams(devSearch(store));
  setSearchLog(rlog);
  if (params.geocode === 'fixtures') {
    setGeocoder(await createFixtureGeocoder({ latencyMs: params.latency, ...(params.fail ? { fail: params.fail } : {}), log: rlog }));
  }
  const route = params.phoneRoute?.replace(/^\/+/, '');
  if (route && SCREENS.has(route.split('?')[0])) window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}#/${route}`);
  if (params.storeShot) document.documentElement.dataset.routexStoreShot = '1';
  rlog(`phone dev ${DEV_SENTINEL} geocode=${params.geocode} route=${route ?? '-'} script=${params.phoneScript ?? '-'}`);
  if (params.phoneScript) {
    const id = params.phoneScript;
    void import('./phone-script').then((m) => m.runPhoneScript(id, store));
  }
}
