// Dev harness entry (dev builds only, reached via `if (import.meta.env.DEV) await import(...)`).
// Reads the dev URL params and returns the overrides glasses-main wires into the runtime:
// fake clock, mock GPS, fixture providers, seeded places, placeholder map frames and the
// checkpoint replay. `smoke` and `gallery` take over the whole app and return `handled`.
// Slice 7: `seedJourney=<id>` writes a saved journey before boot (dev/seed-journey.ts; its
// scenario also selects the fixtures when `scenario` is absent) and `sysExitAfter=<s>` feeds a
// SYSTEM_EXIT_EVENT through the app's own event handler that many real seconds after the first
// FOREGROUND_EXIT host event (the contextual menu closing): tied to scenario progress, not to boot.
import { OsEventTypeList, type EvenAppBridge, type EvenHubEvent } from '@evenrealities/even_hub_sdk';
import type { Providers } from '../data/providers';
import { rlog, rwarn } from '../glasses/log';
import type { HudCommand } from '../glasses/input';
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
import { setPreferLift, updateSettings } from '../store/settings';
import { devSearch } from './param-store';
import { seedPlaces } from './seed';
import { loadJourneyFixture, seedJourney } from './seed-journey';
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
  /** Runs after app.start(): checkpoint replay. `emit` feeds a host event to the app (the injected SYSTEM_EXIT). */
  afterStart(app: RoutexApp, emit: (event: EvenHubEvent) => void): void;
  /** Sees every mapped host command before the app does (arms `sysExitAfter`). */
  onCommand(command: HudCommand): void;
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
  // URL params, over the ones saved by the Settings dev panel (QR sideload).
  const params = parseDevParams(devSearch(store));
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

  const journeyFixture = params.seedJourney ? await loadJourneyFixture(params.seedJourney) : undefined;
  if (params.seedJourney && !journeyFixture) rwarn(`unknown journey fixture ${params.seedJourney}`);
  const scenarioId = params.scenario ?? journeyFixture?.scenario;
  const fixtures = scenarioId ? new FixtureData(await loadScenario(scenarioId)) : null;
  const clock: FakeClock = createFakeClock(params, fixtures?.startMs);
  if (params.reset) {
    // Before any seed. The HUD runner always passes reset=1: the simulator's WebView profile can
    // keep localStorage between launches (a journey saved by one scenario would be resumed by the next).
    store.remove('activeJourney');
    store.remove('places');
    store.remove('recents');
    store.remove('settings');
  }
  if (journeyFixture) {
    // Before the location mock exists and before boot: the app restores it like a cold start.
    const seeded = seedJourney(store, journeyFixture, fixtures, clock, params.seed);
    if (seeded.ok) rlog(seeded.line);
    else rwarn(seeded.line);
  }
  if (params.seedPlaces) seedPlaces(store, params.seedPlaces, fixtures?.scenario);
  if (params.preferLift) setPreferLift(store, true);
  // `lang=` seeds the language setting (the HUD and the phone UI read the setting, slice 8).
  if (params.lang) updateSettings(store, { language: params.lang });

  // fixtures=client without a scenario still answers from the default scenario's fixtures
  // (without its fake-clock start); no fixtures param and no scenario → the Worker client.
  const wantsFixtures = params.fixtures === 'client' || (!!journeyFixture?.scenario && params.fixtures !== 'off');
  const providerFixtures = wantsFixtures ? (fixtures ?? new FixtureData(await loadScenario(DEFAULT_FIXTURE_SCENARIO))) : null;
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

  rlog(`dev harness ${DEV_SENTINEL} scenario=${scenarioId ?? '-'}${params.seedJourney ? ` seedJourney=${params.seedJourney}` : ''} speed=${params.speed} mockGps=${typeof mockMode === 'object' ? mockMode.trace : (mockMode ?? '-')} providers=${providers?.name ?? 'default'}${params.preferLift ? ' preferLift=1' : ''}`);

  let emitHost: ((event: EvenHubEvent) => void) | null = null;
  let sysExitArmed = false;
  return {
    handled: false,
    onCommand(command) {
      const after = params.sysExitAfter;
      if (command.type !== 'foregroundExit' || after === undefined || after < 0 || sysExitArmed || !emitHost) return;
      sysExitArmed = true;
      const emit = emitHost;
      rlog(`dev sysExit armed inS=${after}`);
      setTimeout(() => {
        rlog('dev inject sysEvent=SYSTEM_EXIT');
        emit({ sysEvent: { eventType: OsEventTypeList.SYSTEM_EXIT_EVENT } } as unknown as EvenHubEvent);
      }, after * 1000);
    },
    params,
    lang: devLang,
    clock,
    ...(providers ? { providers } : {}),
    ...(location ? { location } : {}),
    decorate: placeholderDecorator(),
    frozen: params.speed === 0 || !!params.checkpoint,
    imageHealthIgnore: params.imageHealthIgnore,
    afterStart(app, emit) {
      emitHost = emit;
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
