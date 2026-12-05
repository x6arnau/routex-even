// Scripted phone-UI runs for the HUD scenarios (`phoneScript=<id>`, dev only). The simulator's
// automation API drives the glasses only (no typing or tapping in the WebView), so these scripts
// use the phone screens like a user would — set the search box, tap buttons — through the DOM.
// Protocol with tests/hud/scenarios/phone.ts: `[routex] phone shot=<name>` means "the phone shows
// <name> now": the script then holds still SHOT_HOLD_MS so the runner can take
// /api/screenshot/webview. Every step logs `[routex] phone …` (no coordinates, no typed text).
// Scripts: `search` (search → pick → route preview → Start on glasses), `places` (Home, Work and a
// favourite through the picker), `settings` (language, lift, compass, then a reload) and its
// `settings-verify` second half, `licences` (top and bottom of the list), `tour` (every screen).
import { rlog, rwarn } from '../glasses/log';
import { phoneBus, type JourneySnapshot } from '../store/phone-bus';
import { readSettings } from '../store/settings';
import type { Store } from '../store/storage';
import { DEV_SENTINEL } from './sentinel';

export const PHONE_SCRIPT_MARKER = DEV_SENTINEL;

/** Time the phone holds still after `phone shot=` (the runner screenshots within it). */
export const SHOT_HOLD_MS = 1800;
const STEP_TIMEOUT_MS = 15_000;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const log = (line: string) => rlog(`phone ${line}`);

async function waitFor<T>(what: string, probe: () => T | null | undefined | false, timeoutMs = STEP_TIMEOUT_MS): Promise<T> {
  const end = performance.now() + timeoutMs;
  for (;;) {
    const v = probe();
    if (v) return v;
    if (performance.now() > end) throw new Error(`phone script timeout: ${what}`);
    await sleep(50);
  }
}

const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

async function tap(id: string): Promise<void> {
  const el = await waitFor(`tap ${id}`, () => byTestId(id));
  el.click();
  await sleep(80);
}

/** Sets a React-controlled input like typing does (native setter + input event). */
function setInput(el: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

async function type(value: string, partial?: string): Promise<void> {
  const input = (await waitFor('search input', () => byTestId('search-input'))) as HTMLInputElement;
  input.focus();
  // A partial query first, replaced quickly: the debounce drops it (no request for it).
  if (partial) {
    setInput(input, partial);
    await sleep(120);
  }
  setInput(input, value);
}

async function go(path: string, heading?: RegExp): Promise<void> {
  window.location.hash = `#${path}`;
  await waitFor(`screen ${path}`, () => {
    const h1 = document.querySelector('h1');
    return !!h1 && window.location.hash === `#${path}` && (!heading || heading.test(h1.textContent ?? ''));
  });
  await sleep(150);
}

async function shot(name: string): Promise<void> {
  await sleep(250); // let the last render and transitions settle
  log(`shot=${name}`);
  await sleep(SHOT_HOLD_MS);
}

async function results(): Promise<HTMLElement[]> {
  return waitFor('search results', () => {
    const list = byTestId('search-results');
    if (!list || list.getAttribute('aria-busy') === 'true') return null;
    const rows = [...list.querySelectorAll<HTMLElement>('li[data-testid^="result-"]')];
    return rows.length ? rows : null;
  });
}

function snapshot(): JourneySnapshot {
  return phoneBus.snapshot();
}

const ACTIVE = new Set(['WALK', 'REROUTING', 'AT_STATION', 'WAITING', 'ON_BOARD', 'TRANSFER', 'EXITING']);

async function scriptSearch(): Promise<void> {
  await go('/search');
  await shot('search-empty');
  await type('sagrada familia', 'sagr');
  const rows = await results();
  log(`results n=${rows.length}`);
  await shot('search');
  const target = rows.find((r) => r.dataset.name === 'Basílica de la Sagrada Família') ?? rows[0];
  const index = Number((target.dataset.testid ?? 'result-0').replace('result-', ''));
  await tap(`result-go-${index}`);
  log(`pick index=${index}`);
  await waitFor('route options', () => byTestId('route-options'));
  log(`preview options=${snapshot().options?.length ?? 0} state=${snapshot().state}`);
  await shot('route-preview');
  await tap('route-start');
  const state = await waitFor('journey started', () => (snapshot().state && ACTIVE.has(snapshot().state!) ? snapshot().state : null));
  log(`started state=${state}`);
  await waitFor('route active card', () => byTestId('route-active'));
  await shot('route-active');
}

async function pickInto(setButton: string, query: string, expectPath = '/places'): Promise<void> {
  await tap(setButton);
  await waitFor('picker', () => window.location.hash.startsWith('#/search?save='));
  await type(query);
  await results();
  await tap('result-go-0');
  await waitFor('back on places', () => window.location.hash === `#${expectPath}`);
  await sleep(150);
}

async function scriptPlaces(store: Store): Promise<void> {
  await go('/places');
  await shot('places-empty');
  await pickInto('set-home', 'plaça sagrada familia');
  await pickInto('set-work', 'passatge sagrada familia');
  await pickInto('add-favourite', 'basilica sagrada');
  const places = store.read<{ v: number; home?: unknown; work?: unknown; favourites?: unknown[] }>('places');
  log(`places home=${places?.home ? 1 : 0} work=${places?.work ? 1 : 0} fav=${places?.favourites?.length ?? 0}`);
  await shot('places');
}

async function scriptSettings(store: Store): Promise<void> {
  await go('/settings');
  await shot('settings-before');
  const before = readSettings(store);
  const target = before.language === 'es' ? 'en' : 'es';
  await tap(`language-${target}`);
  // The switches are the even-toolkit Toggles (role=switch) in label order: lift, compass.
  const switches = await waitFor('switches', () => {
    const list = [...document.querySelectorAll<HTMLButtonElement>('button[role="switch"]')];
    return list.length >= 2 ? list : null;
  });
  if (switches[0].getAttribute('aria-checked') !== 'true') switches[0].click();
  await sleep(80);
  if (switches[1].getAttribute('aria-checked') !== 'true') switches[1].click();
  await waitFor('settings saved', () => {
    const s = readSettings(store);
    return s.language === target && s.preferLift && s.compass;
  });
  const s = readSettings(store);
  log(`settings lang=${s.language} lift=${s.preferLift ? 1 : 0} compass=${s.compass ? 1 : 0}`);
  await shot('settings');
  // A reload keeps storage: drop the one-shot params (reset would wipe it, lang would re-seed it).
  const q = new URLSearchParams(window.location.search);
  for (const k of ['reset', 'lang', 'seedPlaces', 'phoneRoute']) q.delete(k);
  q.set('phoneScript', 'settings-verify');
  log('reload');
  await sleep(300);
  window.location.replace(`${window.location.pathname}?${q.toString()}#/settings`);
}

async function scriptSettingsVerify(store: Store): Promise<void> {
  await waitFor('settings screen', () => window.location.hash === '#/settings' && document.querySelector('h1'));
  await sleep(300);
  const s = readSettings(store);
  const checked = [...document.querySelectorAll<HTMLButtonElement>('button[role="switch"]')].map((b) => b.getAttribute('aria-checked') === 'true');
  const radio = document.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]')?.dataset.testid?.replace('language-', '');
  log(`verify lang=${s.language} lift=${s.preferLift ? 1 : 0} compass=${s.compass ? 1 : 0} ui=${radio ?? '-'},${checked.map((c) => (c ? 1 : 0)).join(',')}`);
  await shot('settings-reloaded');
}

async function scriptLicences(): Promise<void> {
  await go('/licences');
  await shot('licences');
  const scroller = document.querySelector('main')?.closest<HTMLElement>('.overflow-y-auto');
  if (scroller) scroller.scrollTop = scroller.scrollHeight;
  log(`licences entries=${document.querySelectorAll('[data-testid^="licence-"]:not([data-testid="licence-list"])').length}`);
  await shot('licences-end');
}

async function scriptTour(store: Store): Promise<void> {
  for (const path of ['/search', '/places', '/route', '/settings', '/licences']) {
    await go(path);
    await shot(path.slice(1));
  }
  void store;
}

export async function runPhoneScript(id: string, store: Store): Promise<void> {
  try {
    log(`script=${id} start`);
    // The phone talks to the glasses runtime: wait until it is attached (after `ready`).
    await waitFor('glasses connected', () => snapshot().glasses === 'connected', 30_000);
    switch (id) {
      case 'search':
        await scriptSearch();
        break;
      case 'places':
        await scriptPlaces(store);
        break;
      case 'settings':
        await scriptSettings(store);
        return; // the page reloads; settings-verify continues
      case 'settings-verify':
        await scriptSettingsVerify(store);
        break;
      case 'licences':
        await scriptLicences();
        break;
      case 'tour':
        await scriptTour(store);
        break;
      default:
        rwarn(`phone script unknown id=${id}`);
        return;
    }
    log(`script=${id} done`);
  } catch (error) {
    rwarn(`phone script=${id} failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}
