// Dev-only URL parameters (testing.md §4.1, superseded table in the v1 plan).
// The simulator has no reload/navigate endpoint, so every scenario is selected at launch.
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
  images: 'on' | 'off' | 'fail';
  imageHealthIgnore: boolean;
  smoke: boolean;
  phoneRoute?: string;
  /** Seeds the lift preference (settings `preferLift`, navigation-engine §9.2 / §13). */
  preferLift: boolean;
}

function num(value: string | null): number | undefined {
  if (value === null || value.trim() === '') return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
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
    tilesFixtures: q.get('tiles') === 'fixtures',
    scenario,
    checkpoint: q.get('checkpoint') ?? undefined,
    seedPlaces: q.get('seedPlaces') ?? undefined,
    seedJourney: q.get('seedJourney') ?? undefined,
    sysExitAfter: num(q.get('sysExitAfter')),
    reset: flag(q, 'reset'),
    lang: langRaw === 'es' || langRaw === 'en' ? langRaw : undefined,
    gallery: flag(q, 'gallery'),
    galleryItem: q.get('item') ?? undefined,
    images: imagesRaw === 'off' || imagesRaw === 'fail' ? imagesRaw : 'on',
    imageHealthIgnore: q.get('imageHealth') === 'ignore',
    smoke: flag(q, 'smoke'),
    phoneRoute: q.get('phoneRoute') ?? undefined,
    preferLift: flag(q, 'preferLift'),
  };
}
