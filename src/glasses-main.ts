// Glasses bootstrap only: waits for the bridge, builds the runtime's dependencies (clock,
// location source, providers, storage, HUD session) and starts it. Providers: the Worker client
// (src/data/worker-client.ts; '/v1' through the Vite proxy in dev). Dev builds may swap in the
// fake clock, mock GPS and fixture providers (src/dev/harness.ts, DEV-gated dynamic import).
// Never a black screen: the S12 boot card is the startup page; root double-tap → exit dialog.
// Phone UI link (slice 8): the store is the page's shared one (store/app-store.ts), the language
// comes from the phone Settings (store/settings.ts), and runtime/phone-link.ts connects the app
// to the phone bus (commands in, journey snapshot out, compass opt-in).
// Map images (slice 9): vector tiles from ICGC (OpenFreeMap fallback) through map/tiles.ts with
// the IndexedDB LRU cache; one ImageHealth (glasses/image-health.ts) is shared by the session
// (send results) and the runtime (text-only layouts, recovery probes). Dev: `tiles=fixtures`,
// `images=off|fail`, `imagesFailN`, `imageProbeS`, `imageHealth=ignore`.
import { waitForEvenAppBridge, type EvenAppBridge, type EvenHubEvent } from '@evenrealities/even_hub_sdk';
import { workerConfig } from './config';
import { createUnavailableProviders, type Providers } from './data/providers';
import { createWorkerProviders } from './data/worker-client';
import { InputMapper, type HudCommand } from './glasses/input';
import { rlog, rwarn } from './glasses/log';
import { ImageHealth } from './glasses/image-health';
import { HudSession, type BridgeLike } from './glasses/session';
import type { Lang } from './i18n';
import { createPhoneCompass } from './location/compass';
import { SdkLocationSource } from './location/location';
import type { LocationSource } from './location/types';
import { preloadArrowSprites } from './map/arrows';
import { httpTileFetcher, MemoryTileStore, openTileStore, TileLoader, type TileFetcher } from './map/tiles';
import { RoutexApp } from './runtime/app';
import { systemClock, type Clock } from './runtime/clock';
import { toolkitKeepAlive } from './runtime/lifecycle';
import { PhoneLink } from './runtime/phone-link';
import { appStore } from './store/app-store';
import { phoneBus } from './store/phone-bus';
import { settingsLang } from './store/settings';

const navigatorLanguage = () => (typeof navigator === 'undefined' ? undefined : navigator.language);

async function boot(): Promise<void> {
  const store = appStore((line) => rwarn(line));
  const link = new PhoneLink({ bus: phoneBus, store, compass: createPhoneCompass(), navigatorLanguage, log: rlog });
  let bridge: EvenAppBridge;
  try {
    bridge = await waitForEvenAppBridge();
  } catch (error) {
    rwarn('bridge unavailable; web-only mode', error);
    link.detach('unavailable');
    return;
  }
  let lang: Lang = settingsLang(store, navigatorLanguage());

  let clock: Clock = systemClock;
  // The Worker client reads the clock through this closure, so a dev fake clock applies too.
  let providers: Providers = workerConfig.apiBase
    ? createWorkerProviders({ apiBase: workerConfig.apiBase, now: () => clock.now(), lang: () => lang })
    : createUnavailableProviders();
  if (!workerConfig.apiBase) rwarn(`worker ${workerConfig.label}`);
  let location: LocationSource = new SdkLocationSource(bridge, (line) => rwarn(line));
  let frozen = false;
  let imageHealthIgnore = false;
  let imagesMode: 'on' | 'off' | 'fail' = 'on';
  let imagesFailN: number | undefined;
  let firstProbeMs: number | undefined;
  let overviewAutoReturn = true;
  let tileFetcher: TileFetcher | undefined;
  let imageBridge: BridgeLike = bridge;
  let afterStart: ((app: RoutexApp, emit: (event: EvenHubEvent) => void) => void) | undefined;
  let observeCommand: ((command: HudCommand) => void) | undefined;

  if (import.meta.env.DEV) {
    const { setupDevHarness } = await import('./dev/harness');
    const dev = await setupDevHarness(bridge, store, lang);
    if (dev.handled) return;
    lang = dev.lang ?? lang;
    clock = dev.clock;
    providers = dev.providers ?? providers;
    if (dev.wrapProviders) providers = dev.wrapProviders(providers);
    location = dev.location ?? location;
    frozen = dev.frozen;
    imageHealthIgnore = dev.imageHealthIgnore;
    imagesMode = dev.params.images;
    imagesFailN = dev.params.imagesFailN;
    if (dev.params.imageProbeS !== undefined && dev.params.imageProbeS > 0) firstProbeMs = dev.params.imageProbeS * 1000;
    tileFetcher = dev.tileFetcher;
    overviewAutoReturn = dev.params.overviewReturn;
    if (imagesMode === 'fail') {
      const { failingImages } = await import('./dev/image-fail');
      imageBridge = failingImages(bridge, imagesFailN);
    }
    afterStart = (app, emit) => dev.afterStart(app, emit);
    observeCommand = (command) => dev.onCommand(command);
  }

  let appRef: RoutexApp | null = null;
  const imageHealth = new ImageHealth({
    ignore: imageHealthIgnore,
    forcedOff: imagesMode === 'off',
    ...(firstProbeMs !== undefined ? { firstProbeMs } : {}),
    log: rlog,
    onChange: () => appRef?.refresh(),
  });
  const session = new HudSession(imageBridge, { health: imageHealth });
  const sprites = await preloadArrowSprites().catch(() => undefined);
  // Recorded tiles (dev) live in memory only; real tiles go to the IndexedDB LRU. The IndexedDB
  // open is not awaited here: the first map draw waits for it, the boot frame never does.
  const tiles = new TileLoader({
    fetcher: tileFetcher ?? httpTileFetcher(),
    store: tileFetcher ? new MemoryTileStore(200) : openTileStore(),
    log: rlog,
  });
  let unsubscribe: (() => void) | null = null;
  const app = new RoutexApp({
    clock,
    providers,
    location,
    store,
    lang,
    render: (state) => session.render(state),
    imagesHealthy: () => session.imageChannelHealthy,
    imageHealth,
    tiles,
    medianImageSendMs: () => session.medianImageSendMs,
    imageSendsLeft: () => session.imageSendsLeft(),
    overviewAutoReturn,
    shutdown: async () => {
      rlog('shutdown exitMode=1');
      try {
        await bridge.shutDownPageContainer(1);
      } catch (error) {
        rwarn('shutDownPageContainer failed', error);
      }
    },
    log: rlog,
    warn: (line) => rwarn(line),
    ...(sprites ? { sprites } : {}),
    frozen,
    // Keep-alive only while a journey exists (runtime/lifecycle.ts); SYSTEM_EXIT unsubscribes.
    keepAlive: toolkitKeepAlive(),
    onExit: () => {
      unsubscribe?.();
      unsubscribe = null;
      link.detach('exit');
    },
    onJourney: (state, info) => link.publish(state, info),
  });

  appRef = app;
  const input = new InputMapper();
  const onEvent = (event: EvenHubEvent) => {
    const command = input.map(event);
    observeCommand?.(command);
    app.handleCommand(command);
  };
  unsubscribe = bridge.onEvenHubEvent(onEvent);
  await app.start();
  // The language setting also drives the Worker client's `/walk?lang=` (closure over `lang`).
  link.attach({
    handlePhone: (command) => app.handlePhone(command),
    setLang: (next) => {
      lang = next;
      app.setLang(next);
    },
    onCompass: (deg, acc) => app.onCompass(deg, acc),
  });
  rlog(`ready mode=normal lang=${lang} providers=${providers.name} location=${location.name}`);
  afterStart?.(app, onEvent);
}

void boot();
