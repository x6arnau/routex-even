// Glasses bootstrap: waits for the bridge, picks the language, then runs either a dev mode
// (smoke / gallery, dev builds only) or the slice-1 HUD shell: S12 boot card (startup page) →
// S1 home with the demo saved places. Never a black screen; root double-tap → exit dialog.
import { waitForEvenAppBridge, type EvenAppBridge } from '@evenrealities/even_hub_sdk';
import { InputMapper, type HudCommand } from './glasses/input';
import { rlog, rwarn } from './glasses/log';
import { HudSession } from './glasses/session';
import { DEMO_APP_DATA, isRootPage, renderHud, withFeedback, type HudUiState } from './glasses/view';
import { resolveLang, type Lang } from './i18n';

const BOOT_SPLASH_MS = 5_000;
const FEEDBACK_MS = 1_500;
const CLOCK_TICK_MS = 15_000;

let bridge: EvenAppBridge | null = null;
let session: HudSession | null = null;
let lang: Lang = 'en';
let ui: HudUiState = { kind: 'boot' };
let feedbackUntil = 0;
let bootTimer: ReturnType<typeof setTimeout> | null = null;
/** Dev `speed=0`: no automatic boot-card timeout, so scenarios step deterministically. */
let frozen = false;

function render(): Promise<void> {
  if (!session) return Promise.resolve();
  const now = Date.now();
  let state = renderHud(ui, DEMO_APP_DATA, now, lang);
  if (now < feedbackUntil) state = withFeedback(state);
  return session.render(state);
}

function go(next: HudUiState): void {
  ui = next;
  feedbackUntil = 0;
  void render();
}

function feedback(): void {
  feedbackUntil = Date.now() + FEEDBACK_MS;
  void render();
  setTimeout(() => void render(), FEEDBACK_MS + 20);
}

function leaveBoot(): void {
  if (bootTimer) clearTimeout(bootTimer);
  bootTimer = null;
  if (ui.kind !== 'boot') return;
  const hasPlaces = DEMO_APP_DATA.saved.length > 0 || DEMO_APP_DATA.recents.length > 0;
  go(hasPlaces ? { kind: 'home' } : { kind: 'firstRun' });
}

async function shutdown(): Promise<void> {
  rlog('shutdown exitMode=1');
  try {
    await bridge?.shutDownPageContainer(1);
  } catch (error) {
    rwarn('shutDownPageContainer failed', error);
  }
}

function onHomeClick(index: number): void {
  // Items: 0 saved, 1 recent, 2 search (view.homeItems).
  if (index === 1) go({ kind: 'destinations', mode: 'recent' });
  else if (index === 2) go({ kind: 'searchHint' });
  else go({ kind: 'destinations', mode: 'saved' });
}

function handle(command: HudCommand): void {
  switch (command.type) {
    case 'doubleClick':
      if (isRootPage(ui)) void shutdown();
      else go({ kind: 'home' });
      return;
    case 'click':
      if (ui.kind === 'boot') leaveBoot();
      else if (ui.kind === 'firstRun') go({ kind: 'home' });
      else if (ui.kind === 'home') onHomeClick(command.listIndex ?? 0);
      else feedback(); // planning arrives with the engine (slice 2)
      return;
    case 'longPress':
      if (ui.kind === 'home') {
        go({ kind: 'home', refreshing: true });
        setTimeout(() => ui.kind === 'home' && go({ kind: 'home' }), FEEDBACK_MS);
      } else feedback();
      return;
    case 'up':
    case 'down':
      // Lists move their own highlight; other pages have nothing to cycle yet.
      if (ui.kind !== 'home' && ui.kind !== 'destinations') feedback();
      return;
    default:
      // Menu, foreground and lifecycle events never tear anything down (hud-design §7).
      return;
  }
}

async function boot(): Promise<void> {
  try {
    bridge = await waitForEvenAppBridge();
  } catch (error) {
    rwarn('bridge unavailable; web-only mode', error);
    return;
  }
  lang = resolveLang(null, typeof navigator === 'undefined' ? undefined : navigator.language);

  if (import.meta.env.DEV) {
    const { parseDevParams } = await import('./dev/params');
    const dev = parseDevParams(window.location.search);
    if (dev.lang) lang = dev.lang;
    frozen = dev.speed === 0;
    if (dev.smoke) {
      const { runSmoke } = await import('./dev/smoke');
      await runSmoke(bridge);
      return;
    }
    if (dev.gallery) {
      const { runGallery } = await import('./dev/gallery');
      await runGallery(bridge, lang, dev);
      return;
    }
  }

  session = new HudSession(bridge);
  const input = new InputMapper();
  bridge.onEvenHubEvent((event) => handle(input.map(event)));
  await render();
  rlog(`ready mode=normal lang=${lang}`);
  if (!frozen) bootTimer = setTimeout(leaveBoot, BOOT_SPLASH_MS);
  // Keep the clock fresh; only changed texts are sent.
  setInterval(() => void render(), CLOCK_TICK_MS);
}

void boot();
