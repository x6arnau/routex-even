// Glasses bootstrap only: waits for the bridge, builds the runtime's dependencies (clock,
// location source, providers, storage, HUD session) and starts it. Providers: the Worker client
// (src/data/worker-client.ts; '/v1' through the Vite proxy in dev). Dev builds may swap in the
// fake clock, mock GPS and fixture providers (src/dev/harness.ts, DEV-gated dynamic import).
// Never a black screen: the S12 boot card is the startup page; root double-tap → exit dialog.
// Phone UI link (slice 8): the store is the page's shared one (store/app-store.ts), the language
// comes from the phone Settings (store/settings.ts), and runtime/phone-link.ts connects the app
// to the phone bus (commands in, journey snapshot out, compass opt-in).
import { waitForEvenAppBridge, type EvenAppBridge, type EvenHubEvent } from '@evenrealities/even_hub_sdk';
import { workerConfig } from './config';
import { createUnavailableProviders, type Providers } from './data/providers';
import { createWorkerProviders } from './data/worker-client';
import { InputMapper, type HudCommand } from './glasses/input';
import { rlog, rwarn } from './glasses/log';
import { HudSession } from './glasses/session';
import type { HudScreenView } from './glasses/types';
import type { Lang } from './i18n';
import { createPhoneCompass } from './location/compass';
import { SdkLocationSource } from './location/location';
import type { LocationSource } from './location/types';
import { preloadArrowSprites } from './map/arrows';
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
  let decorate: ((view: HudScreenView) => Promise<HudScreenView>) | undefined;
  let frozen = false;
  let imageHealthIgnore = false;
  let afterStart: ((app: RoutexApp, emit: (event: EvenHubEvent) => void) => void) | undefined;
  let observeCommand: ((command: HudCommand) => void) | undefined;

  if (import.meta.env.DEV) {
    const { setupDevHarness } = await import('./dev/harness');
    const dev = await setupDevHarness(bridge, store, lang);
    if (dev.handled) return;
    lang = dev.lang ?? lang;
    clock = dev.clock;
    providers = dev.providers ?? providers;
    location = dev.location ?? location;
    decorate = dev.decorate;
    frozen = dev.frozen;
    imageHealthIgnore = dev.imageHealthIgnore;
    afterStart = (app, emit) => dev.afterStart(app, emit);
    observeCommand = (command) => dev.onCommand(command);
  }

  const session = new HudSession(bridge, { ignoreImageHealth: imageHealthIgnore });
  const sprites = await preloadArrowSprites().catch(() => undefined);
  let unsubscribe: (() => void) | null = null;
  const app = new RoutexApp({
    clock,
    providers,
    location,
    store,
    lang,
    render: (state) => session.render(state),
    imagesHealthy: () => session.imageChannelHealthy,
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
    ...(decorate ? { decorate } : {}),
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
