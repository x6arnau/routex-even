// Dev-only URL parameters (testing.md §4.1, superseded table in the v1 plan).
// The simulator has no reload/navigate endpoint, so every scenario is selected at launch.
// The phone Settings dev panel (src/dev/dev-panel.tsx) saves the same params in storage for the
// QR sideload, where the URL is fixed: `effectiveDevSearch` merges them (the URL wins).
// This module is only reached through `if (import.meta.env.DEV) await import(...)`.
import { DEV_SENTINEL } from './sentinel';

export type MockGpsMode = 'none' | 'static' | 'route' | { trace: string };

export interface DevParams {
  readonly sentinel: typeof DEV_SENTINEL;
  /** Fake clock start (epoch ms). */
  now?: number;
  /** Clock multiplier; 0 freezes time. */
  speed: number;
  mockGps?: MockGpsMode;
  lat?: number;
  lng?: number;
  acc?: number;
  gpsGap?: [number, number];
  headingOff: boolean;
  offroute?: number;
  /** Mock GPS route mode: metres the offroute excursion stays 40 m off (default 40; offroute-fail uses 200). */
  offrouteHold?: number;
  /** Mock GPS route mode: turn around after N metres of the first walk leg (turn-around scenario). */
  reverse?: number;
  /** Mock GPS route-mode walking speed (m/s), e.g. 0.6 for a slow walker (approach-tight). */
  walkSpeed?: number;
  seed: number;
  fixtures: 'client' | 'off';
  latency: number;
  hold?: string;
  netOffline: boolean;
  fail?: { route: string; code: string };
  alertsDemo: boolean;
  /**
   * Map tiles from tests/fixtures/tiles (`tiles=fixtures`, slice 9; the default with
   * fixtures=client or a scenario, so HUD runs never hit ICGC) or live (`tiles=live`).
   */
  tilesFixtures: boolean;
  scenario?: string;
  checkpoint?: string;
  seedPlaces?: string;
  /** Journey fixture (tests/fixtures/journeys/<id>.json) written to storage before boot (slice 7). */
  seedJourney?: string;
  /**
   * Real seconds after `ready` at which the dev harness feeds a SYSTEM_EXIT_EVENT through the
   * app's own event handler (the simulator cannot send one; slice 7 lifecycle scenario).
   */
  sysExitAfter?: number;
  reset: boolean;
  lang?: 'es' | 'en';
  gallery: boolean;
  galleryItem?: string;
  /** `items=<screen:variant>,…`: only these gallery items, in this order (README screenshots). */
  galleryIds?: string[];
  /** `off`: text-only from the start, no probes; `fail`: image sends fail (see imagesFailN). */
  images: 'on' | 'off' | 'fail';
  /** With images=fail: only the first N image sends fail (default: all). */
  imagesFailN?: number;
  /** First recovery-probe wait in seconds (default 60, doubles on each failed probe). */
  imageProbeS?: number;
  imageHealthIgnore: boolean;
  /** `overviewReturn=off`: S5 never auto-returns to S4/S6 (HUD scenarios that hold S5 while walking). */
  overviewReturn: boolean;
  smoke: boolean;
  /** Phone UI screen to open at launch (`search`, `places`, `route`, `settings`, `licences`). */
  phoneRoute?: string;
  /**
   * Phone search answers: `fixtures` (tests/fixtures/{icgc,photon}, no network; the default with
   * fixtures=client or a scenario) or `live` (ICGC direct + the Worker's /geocode/poi).
   */
  geocode: 'fixtures' | 'live';
  /** Scripted phone-UI run for the HUD scenarios (src/dev/phone-script.ts): `search`, `places`, `settings`, `licences`… */
  phoneScript?: string;
  /** Seeds the lift preference (settings `preferLift`, navigation-engine §9.2 / §13). */
  preferLift: boolean;
  /**
   * `storeShot=1` (slice 11, `npm run screens -- --out`): the phone UI as a production build shows
   * it, for README / store screenshots: no dev panel and no dev server line in Settings.
   */
  storeShot: boolean;
}

function num(value: string | null): number | undefined {
  if (value === null || value.trim() === '') return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

/** Comma list → trimmed non-empty entries; `undefined` when absent or empty. */
function list(value: string | null): string[] | undefined {
  const out = (value ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  return out.length ? out : undefined;
}

function flag(q: URLSearchParams, name: string): boolean {
  const v = q.get(name);
  return v !== null && v !== '0' && v !== 'false';
}

export function parseDevParams(search: string): DevParams {
  const q = new URLSearchParams(search);
  const nowRaw = q.get('now');
  const parsedNow = nowRaw ? Date.parse(nowRaw) : NaN;

  const mockRaw = q.get('mockGps');
  let mockGps: MockGpsMode | undefined;
  if (mockRaw === 'none' || mockRaw === 'static' || mockRaw === 'route') mockGps = mockRaw;
  else if (mockRaw) mockGps = { trace: mockRaw };
  else if (q.has('lat') && q.has('lng')) mockGps = 'static';

  const gapRaw = q.get('gpsGap')?.match(/^(\d+)-(\d+)$/);
  const failRaw = q.get('fail')?.match(/^([a-z]+):([A-Z_]+)$/);
  const langRaw = q.get('lang');
  const imagesRaw = q.get('images');
  const scenario = q.get('scenario') ?? undefined;

  return {
    sentinel: DEV_SENTINEL,
    now: Number.isFinite(parsedNow) ? parsedNow : undefined,
    speed: num(q.get('speed')) ?? 1,
    mockGps,
    lat: num(q.get('lat')),
    lng: num(q.get('lng')),
    acc: num(q.get('acc')),
    gpsGap: gapRaw ? [Number(gapRaw[1]), Number(gapRaw[2])] : undefined,
    headingOff: q.get('heading') === 'off',
    offroute: num(q.get('offroute')),
    offrouteHold: num(q.get('offrouteHold')),
    reverse: num(q.get('reverse')),
    walkSpeed: num(q.get('walkSpeed')),
    seed: num(q.get('seed')) ?? 1,
    fixtures: q.get('fixtures') === 'off' ? 'off' : q.get('fixtures') === 'client' || scenario ? 'client' : 'off',
    latency: num(q.get('latency')) ?? 0,
    hold: q.get('hold') ?? undefined,
    netOffline: q.get('net') === 'offline',
    fail: failRaw ? { route: failRaw[1], code: failRaw[2] } : undefined,
    alertsDemo: q.get('alerts') === 'demo',
    tilesFixtures: q.get('tiles') === 'fixtures' || (q.get('tiles') !== 'live' && (q.get('fixtures') === 'client' || (!!scenario && q.get('fixtures') !== 'off'))),
    scenario,
    checkpoint: q.get('checkpoint') ?? undefined,
    seedPlaces: q.get('seedPlaces') ?? undefined,
    seedJourney: q.get('seedJourney') ?? undefined,
    sysExitAfter: num(q.get('sysExitAfter')),
    reset: flag(q, 'reset'),
    lang: langRaw === 'es' || langRaw === 'en' ? langRaw : undefined,
    gallery: flag(q, 'gallery'),
    galleryItem: q.get('item') ?? undefined,
    galleryIds: list(q.get('items')),
    images: imagesRaw === 'off' || imagesRaw === 'fail' ? imagesRaw : 'on',
    imagesFailN: num(q.get('imagesFailN')),
    imageProbeS: num(q.get('imageProbeS')),
    imageHealthIgnore: q.get('imageHealth') === 'ignore',
    overviewReturn: q.get('overviewReturn') !== 'off',
    smoke: flag(q, 'smoke'),
    phoneRoute: q.get('phoneRoute') ?? undefined,
    geocode: q.get('geocode') === 'live' ? 'live' : q.get('geocode') === 'fixtures' ? 'fixtures' : q.get('fixtures') === 'client' || scenario ? 'fixtures' : 'live',
    phoneScript: q.get('phoneScript') ?? undefined,
    preferLift: flag(q, 'preferLift'),
    storeShot: flag(q, 'storeShot'),
  };
}

/**
 * Every setting-like param parseDevParams reads, in display order, one field each in the panel.
 * The one-shot actions (`reset`, `smoke`, `gallery` + `item` / `items`, `phoneScript`, `storeShot`) are not settings and
 * are never taken from storage; anything else can go in the panel's "Other params" field.
 */
export const PANEL_PARAMS = [
  'scenario', 'mockGps', 'speed', 'fixtures', 'geocode', 'seedPlaces', 'seedJourney', 'checkpoint', 'lang',
  'lat', 'lng', 'acc', 'now', 'gpsGap', 'offroute', 'offrouteHold', 'reverse', 'walkSpeed', 'seed', 'hold',
  'latency', 'net', 'fail', 'alerts', 'tiles', 'heading', 'images', 'imagesFailN', 'imageProbeS', 'imageHealth', 'overviewReturn', 'preferLift', 'sysExitAfter', 'phoneRoute',
] as const;

const PANEL_SET = new Set<string>(PANEL_PARAMS);

/** The stored params the panel has no field for, as a query string (the "Other params" field). */
export function panelExtra(stored: string | null | undefined): string {
  const q = new URLSearchParams(stored ?? '');
  for (const k of [...q.keys()]) if (PANEL_SET.has(k)) q.delete(k);
  return q.toString();
}

/**
 * The query the panel saves: its fields (empty = unset) plus the "Other params" field, so keys
 * without a field of their own survive a save. A leading `?` in the extra text is accepted.
 */
export function panelQuery(values: Readonly<Record<string, string>>, extra: string): string {
  const out = new URLSearchParams();
  for (const k of PANEL_PARAMS) {
    const v = values[k]?.trim();
    if (v) out.set(k, v);
  }
  for (const [k, v] of new URLSearchParams(extra.trim().replace(/^\?/, ''))) if (k && v !== '' && !PANEL_SET.has(k)) out.set(k, v);
  return out.toString();
}

/**
 * Stored panel params + the page URL's (the URL wins per name). `reset`, `smoke`, `gallery`,
 * `phoneScript` and `storeShot` are never taken from storage: they are one-shot actions, not settings.
 */
export function effectiveDevSearch(stored: string | null | undefined, urlSearch: string): string {
  const merged = new URLSearchParams(stored ?? '');
  for (const k of ['reset', 'smoke', 'gallery', 'phoneScript', 'storeShot']) merged.delete(k);
  for (const [k, v] of new URLSearchParams(urlSearch)) merged.set(k, v);
  const out = merged.toString();
  return out ? `?${out}` : '';
}
