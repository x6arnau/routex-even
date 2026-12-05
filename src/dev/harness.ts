// Dev harness entry (dev builds only, reached via `if (import.meta.env.DEV) await import(...)`).
// Reads the dev URL params and returns the overrides glasses-main wires into the runtime:
// fake clock, mock GPS, fixture providers, seeded places, placeholder map frames and the
// checkpoint replay. `smoke` and `gallery` take over the whole app and return `handled`.
import type { EvenAppBridge } from '@evenrealities/even_hub_sdk';
import type { Providers } from '../data/providers';
import { rlog, rwarn } from '../glasses/log';
import type { HudScreenView } from '../glasses/types';
import type { Lang } from '../i18n';
import { MockGps, type MockMode, type TraceFile } from '../location/mock-gps';
import type { LocationSource } from '../location/types';
import type { RoutexApp } from '../runtime/app';
import type { Clock } from '../runtime/clock';
import type { Store } from '../store/storage';
import { createFakeClock, type FakeClock } from './fake-clock';
import { createFixtureProviders, FixtureData, loadScenario, loadTrace } from './fixture-client';
import { parseDevParams, type DevParams } from './params';
import { withPlaceholderMaps } from './placeholder-map';
import { replayScenario } from './scenario-runner';
import { setPreferLift } from '../store/settings';
import { seedPlaces } from './seed';
import { DEV_SENTINEL } from './sentinel';

/** Fixture set used by `fixtures=client` when no `scenario` is given. */
const DEFAULT_FIXTURE_SCENARIO = 'espanya-sagrada';

/** Plaça de Catalunya: mock origin when neither a scenario nor lat/lng is given. */
const DEFAULT_ORIGIN = { lat: 41.387, lon: 2.17 };

export interface DevOverrides {
  handled: false;
  params: DevParams;
  lang?: Lang;
  clock: Clock;
  providers?: Providers;
  location?: LocationSource;
  decorate: (view: HudScreenView) => Promise<HudScreenView>;
  frozen: boolean;
  imageHealthIgnore: boolean;
  /** Runs after app.start(): checkpoint replay. */
  afterStart(app: RoutexApp): void;
}

export type DevSetup = { handled: true } | DevOverrides;

/** Placeholder map frames, cached per screen/heading mode (they are static drawings). */
function placeholderDecorator(): (view: HudScreenView) => Promise<HudScreenView> {
  const cache = new Map<string, HudScreenView>();
  return async (view) => {
    let key: string | null = null;
    if ((view.screen === 'walk' || view.screen === 'approach') && view.minimap && !view.minimap.png) {
      key = `${view.screen}:${view.headingSource}:${view.minimap.status}`;
    } else if (view.screen === 'overview' && view.tiles.some((t) => !t.png)) {
      key = 'overview';
    }
    if (!key) return view;
    let filled = cache.get(key);
    if (!filled) {
      filled = await withPlaceholderMaps(view, key);
      cache.set(key, filled);
    }
    if (view.screen === 'overview' && filled.screen === 'overview') return { ...view, tiles: filled.tiles };
    if ((view.screen === 'walk' || view.screen === 'approach') && (filled.screen === 'walk' || filled.screen === 'approach')) {
      return { ...view, minimap: filled.minimap };
    }
    return view;
  };
}

export async function setupDevHarness(bridge: EvenAppBridge, store: Store, lang: Lang): Promise<DevSetup> {
  const params = parseDevParams(window.location.search);
  const devLang = params.lang ?? lang;

  if (params.smoke) {
    const { runSmoke } = await import('./smoke');
    await runSmoke(bridge);
    return { handled: true };
  }
  if (params.gallery) {
    const { runGallery } = await import('./gallery');
    await runGallery(bridge, devLang, params);
    return { handled: true };
  }

  const fixtures = params.scenario ? new FixtureData(await loadScenario(params.scenario)) : null;
  const clock: FakeClock = createFakeClock(params, fixtures?.startMs);
  if (params.reset) {
    store.remove('activeJourney');
    store.remove('places');
    store.remove('recents');
  }
  if (params.seedPlaces) seedPlaces(store, params.seedPlaces, fixtures?.scenario);
  if (params.preferLift) setPreferLift(store, true);

  // fixtures=client without a scenario still answers from the default scenario's fixtures
  // (without its fake-clock start); no fixtures param and no scenario → the Worker client.
  const providerFixtures = params.fixtures === 'client' ? (fixtures ?? new FixtureData(await loadScenario(DEFAULT_FIXTURE_SCENARIO))) : null;
  let providers: Providers | undefined;
  if (providerFixtures) {
    providers = createFixtureProviders(providerFixtures, {
      now: () => clock.now(),
      latencyMs: params.latency,
      ...(params.hold ? { hold: params.hold } : {}),
      ...(params.fail ? { fail: params.fail } : {}),
      offline: params.netOffline,
    });
  }

  let location: LocationSource | undefined;
  const mockMode = params.mockGps;
  if (mockMode && mockMode !== 'none') {
    let trace: TraceFile | undefined;
    let mode: MockMode = mockMode === 'static' ? 'static' : 'route';
    if (typeof mockMode === 'object') {
      trace = await loadTrace(mockMode.trace);
      if (!trace) rwarn(`unknown trace ${mockMode.trace}`);
      mode = 'trace';
    }
    const origin = params.lat !== undefined && params.lng !== undefined ? { lat: params.lat, lon: params.lng } : (fixtures?.scenario.origin.location ?? DEFAULT_ORIGIN);
    location = new MockGps({
      mode,
      origin,
      ...(params.acc !== undefined ? { accuracyM: params.acc } : {}),
      seed: params.seed,
      startMs: clock.now(),
      ...(params.gpsGap ? { gapS: params.gpsGap } : {}),
      headingOff: params.headingOff,
      ...(params.offroute !== undefined ? { offrouteM: params.offroute } : {}),
      ...(params.offrouteHold !== undefined && params.offrouteHold >= 0 ? { offrouteHoldM: params.offrouteHold } : {}),
      ...(params.reverse !== undefined ? { reverseM: params.reverse } : {}),
      ...(params.walkSpeed !== undefined && params.walkSpeed > 0 ? { speedMps: params.walkSpeed } : {}),
      ...(trace ? { trace } : {}),
      now: () => clock.now(),
    });
  }

  rlog(`dev harness ${DEV_SENTINEL} scenario=${params.scenario ?? '-'} speed=${params.speed} mockGps=${typeof mockMode === 'object' ? mockMode.trace : (mockMode ?? '-')} providers=${providers?.name ?? 'default'}${params.preferLift ? ' preferLift=1' : ''}`);

  return {
    handled: false,
    params,
    lang: devLang,
    clock,
    ...(providers ? { providers } : {}),
    ...(location ? { location } : {}),
    decorate: placeholderDecorator(),
    frozen: params.speed === 0 || !!params.checkpoint,
    imageHealthIgnore: params.imageHealthIgnore,
    afterStart(app) {
      if (!params.checkpoint) return;
      if (!fixtures) {
        rwarn('checkpoint needs scenario=<id>');
        return;
      }
      const result = replayScenario(fixtures, params.checkpoint, { seed: params.seed, ...(params.preferLift ? { prefs: { preferLift: true } } : {}) });
      clock.set(result.now);
      clock.setSpeed(0);
      app.reloadPlaces();
      app.load(result.state, { page: result.page });
      if (result.reached) rlog(`checkpoint reached=${result.id}`);
      else rwarn(`checkpoint not reached=${result.id} state=${result.state.name}`);
    },
  };
}
