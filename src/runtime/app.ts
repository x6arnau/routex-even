// The Routex runtime: owns the engine state and the HUD-local UI state, turns HUD commands into
// engine events, runs effects, maps engine alerts to banners and asks the render loop for frames.
// glasses-main.ts only builds the dependencies and calls start().
//
// Logs (never coordinates): `state=<NAME>` on every transition, `effect=<type>` per effect,
// `input=<cmd>` per gesture, `ignored <event> in <STATE>` for rejected user events.
import type { Place } from '../../shared/types';
import type { Providers } from '../data/providers';
import { DEFAULT_CONFIG, type EngineConfig } from '../engine/config';
import { initialState, isActive, legAt, planOrigin, step } from '../engine/journey';
import type { EngineAlert, EngineEvent, Fix, JourneyState } from '../engine/types';
import { activeBanner, createBannerQueue, pushBanner, tickBanners, toBannerView, type BannerQueue } from '../glasses/banners';
import type { HudCommand } from '../glasses/input';
import { isMenuItemId } from '../glasses/menu';
import { renderScreen } from '../glasses/screens';
import { maneuverMsg } from '../glasses/screens/walk-family';
import type { HudRenderState, HudScreenView, RenderFlags } from '../glasses/types';
import { buildView, initialUi, isRootPage, withFeedback, type HudUi, type ViewContext } from '../glasses/view';
import { msg, type Lang } from '../i18n';
import type { LocationSource } from '../location/types';
import { addRecent, destinationEntries, hasAnyPlace, loadPlaces, loadRecents, type PlacesData } from '../store/places';
import type { Store } from '../store/storage';
import { monotonicNow, type Clock } from './clock';
import { LocationModeController, locationContext } from './location-mode';
import { RenderLoop } from './render-loop';
import { EffectRunner } from './runner';
import { Ticker } from './ticker';

export const BOOT_SPLASH_MS = 5_000;
export const FEEDBACK_MS = 1_500;
/**
 * Menu tap guard (hud-design §7): on S4–S10 a click acts only after this long without a
 * LONG_PRESS_EVENT or FOREGROUND_ENTER_EVENT, since either means the tap was the first half of
 * "tap, then long press" (contextual menu). Real time, not the fake clock.
 */
export const MENU_TAP_GUARD_MS = 350;
/** gpsWait shows only if the one-shot fix has not answered within this (no flash when it is quick). */
export const GPS_WAIT_SHOW_MS = 1_000;
/** One-shot retries while gpsWait waits for a fresh fix. */
export const GPS_WAIT_RETRY_MS = 5_000;
export const TMB_DATA_DATE = '01/12/2026';

export interface AppDeps {
  clock: Clock;
  providers: Providers;
  location: LocationSource;
  store: Store;
  lang: Lang;
  /** Sends a frame to the glasses (HudSession.render). */
  render(state: HudRenderState): Promise<void>;
  /** Image channel health (text-only layouts when false). */
  imagesHealthy(): boolean;
  shutdown(): Promise<void>;
  log(line: string): void;
  warn(line: string): void;
  sprites?: RenderFlags['sprites'];
  /** Dev: fills empty map frames with placeholders. */
  decorate?: (view: HudScreenView) => Promise<HudScreenView>;
  config?: EngineConfig;
  /** Dev `speed=0`: no automatic boot timeout. */
  frozen?: boolean;
}

export class RoutexApp {
  private state: JourneyState;
  private ui: HudUi = initialUi();
  private banners: BannerQueue = createBannerQueue();
  private places: PlacesData;
  private recents: Place[];
  private feedbackUntil = 0;
  /** List highlight tracked from swipes, for clicks that arrive without an index (simulator). */
  private cursor = 0;
  private pendingDestination: Place | null = null;
  private gpsWaitTimer: ReturnType<typeof setTimeout> | null = null;
  private bootTimer: ReturnType<typeof setTimeout> | null = null;
  /** A journey click held by the menu tap guard. */
  private pendingClick: ReturnType<typeof setTimeout> | null = null;
  private readonly cfg: EngineConfig;
  private readonly runner: EffectRunner;
  private readonly locationMode: LocationModeController;
  private readonly renderLoop: RenderLoop;
  private readonly ticker: Ticker;

  constructor(private readonly deps: AppDeps) {
    this.cfg = deps.config ?? DEFAULT_CONFIG;
    this.state = initialState(deps.clock.now());
    this.places = loadPlaces(deps.store);
    this.recents = loadRecents(deps.store);
    this.locationMode = new LocationModeController(deps.location, (fix) => {
      if (fix) this.onFix(fix);
    });
    this.runner = new EffectRunner({
      providers: deps.providers,
      clock: deps.clock,
      dispatch: (event) => this.dispatch(event),
      location: this.locationMode,
      store: deps.store,
      getState: () => this.state,
      log: deps.log,
      warn: deps.warn,
    });
    this.renderLoop = new RenderLoop({
      compose: () => this.compose(),
      render: (s) => deps.render(s),
      onError: (error) => deps.warn(`render failed${error instanceof Error ? ` (${error.message})` : ''}`),
    });
    this.ticker = new Ticker(deps.clock, {
      tick: (now) => this.onTick(now),
      resumeGap: (now, gapMs) => this.dispatch({ type: 'resumeGap', now, gapMs }),
    });
    deps.location.onFix((fix) => this.onFix(fix));
  }

  get journey(): JourneyState {
    return this.state;
  }

  get hud(): HudUi {
    return this.ui;
  }

  /** First frame (boot card), the first location mode, the ticker. */
  async start(): Promise<void> {
    this.renderLoop.request(true);
    void this.locationMode.apply(this.state.locationMode);
    this.ticker.start();
    if (!this.deps.frozen) this.bootTimer = setTimeout(() => this.leaveBoot(), BOOT_SPLASH_MS);
  }

  /** Stops the ticker and polls (tests, SYSTEM_EXIT). */
  stop(): void {
    this.ticker.stop();
    this.runner.stopAll();
    if (this.bootTimer) clearTimeout(this.bootTimer);
    this.cancelPendingClick();
    this.cancelGpsWait();
  }

  /** Dev checkpoint: replaces the engine and HUD state (the clock is frozen by the caller). */
  load(state: JourneyState, ui: Partial<HudUi>): void {
    if (this.bootTimer) clearTimeout(this.bootTimer);
    this.state = state;
    this.ui = { ...initialUi(), ...ui };
    this.banners = createBannerQueue();
    this.ticker.resync();
    this.deps.log(`state=${state.name}`);
    this.renderLoop.request(true);
  }

  // ─────────────────────────── engine ───────────────────────────

  dispatch(event: EngineEvent): void {
    const prev = this.state;
    const result = step(prev, event, this.cfg);
    if (result.ignored) {
      if (event.type !== 'tick' && event.type !== 'fix') this.deps.log(`ignored ${result.ignored}`);
      if (isUserEvent(event)) this.feedback();
      return;
    }
    this.state = result.state;
    if (result.state.name !== prev.name) this.onTransition(prev, result.state);
    this.runner.run(result.effects);
    for (const alert of result.alerts) this.onAlert(alert);
    // Ticks and fixes follow the ~1 s text cadence; transitions, alerts and data answers render now.
    const routine = event.type === 'tick' || event.type === 'fix';
    this.renderLoop.request(result.state.name !== prev.name || result.alerts.length > 0 || !routine);
  }

  private onTransition(prev: JourneyState, next: JourneyState): void {
    this.deps.log(`state=${next.name}`);
    this.banners = createBannerQueue();
    // The click feedback of the previous screen does not carry over to the new one.
    this.feedbackUntil = 0;
    this.ui = { ...this.ui, card: 0, overview: false };
    if (next.name === 'PLANNING') this.ui = { ...this.ui, page: 'journey' };
    if (next.name === 'IDLE') {
      if (prev.name === 'PLANNING' && next.lastError) this.ui = { ...this.ui, ...errorPage(next.lastError) };
      else if (prev.name === 'PLANNING' || prev.name === 'READY') this.ui = { ...this.ui, page: 'destinations' };
      else this.ui = { ...this.ui, page: 'home' };
    }
  }

  private onAlert(alert: EngineAlert): void {
    const now = this.deps.clock.now();
    switch (alert.kind) {
      case 'maneuver_50': {
        const step = alert.legIndex !== undefined && alert.maneuverIndex !== undefined ? legAt(this.state, alert.legIndex)?.steps?.[alert.maneuverIndex] : undefined;
        if (step) this.banners = pushBanner(this.banners, { id: 'maneuver', priority: 5, msg: maneuverMsg(step), color: 4, durationMs: 6_000 }, now);
        return;
      }
      case 'approach': {
        const entrance = this.state.entrance;
        if (!entrance) return;
        const kind = entrance.kind === 'elevator' || entrance.accessible ? 'exitKind.elevator' : entrance.kind === 'stairs' ? 'exitKind.stairs' : entrance.kind === 'escalator' ? 'exitKind.escalator' : 'exitKind.mixed';
        this.banners = pushBanner(this.banners, { id: 'approach', priority: 5, msg: msg('approach.enterVia', { entrance: entrance.name, kind: { msg: msg(kind) } }), color: 4, durationMs: 4_000 }, now);
        return;
      }
      case 'get_ready':
        this.banners = pushBanner(this.banners, { id: 'getReady', priority: 5, msg: msg('alert.getReady', { n: Number(alert.data?.stops ?? 2) }), color: 3, durationMs: 6_000 }, now);
        return;
      default:
        return;
    }
  }

  private onTick(now: number): void {
    this.dispatch({ type: 'tick', now });
    this.runner.onTick(now);
    this.deps.location.pump?.(now, locationContext(this.state));
    const before = activeBanner(this.banners);
    this.banners = tickBanners(this.banners, now);
    if (activeBanner(this.banners) !== before) this.renderLoop.request(true);
  }

  private onFix(fix: Fix): void {
    this.dispatch({ type: 'fix', now: this.deps.clock.now(), fix });
    if (this.pendingDestination && planOrigin(this.state, this.now(), this.cfg)) {
      const place = this.pendingDestination;
      this.cancelGpsWait();
      this.selectDestination(place);
    }
  }

  // ─────────────────────────── HUD ───────────────────────────

  private go(patch: Partial<HudUi>): void {
    this.ui = { ...this.ui, ...patch };
    this.cursor = 0;
    this.feedbackUntil = 0;
    this.renderLoop.request(true);
  }

  private feedback(): void {
    this.feedbackUntil = monotonicNow() + FEEDBACK_MS;
    this.renderLoop.request(true);
    setTimeout(() => this.renderLoop.request(true), FEEDBACK_MS + 20);
  }

  private leaveBoot(): void {
    if (this.bootTimer) clearTimeout(this.bootTimer);
    this.bootTimer = null;
    if (this.ui.page !== 'boot') return;
    this.go({ page: hasAnyPlace(this.places, this.recents) ? 'home' : 'firstRun' });
  }

  /**
   * Plans only from a fresh fix (≤ PLAN_FIX_MAX_AGE_S): the last fix may be from the previous
   * journey, hours ago. Otherwise asks for a one-shot fix and, if it does not answer at once,
   * shows gpsWait (hud-design S12), where a cached fix ≤ 5 min old can be accepted by click
   * after GPS_WAIT_USE_LAST_S.
   */
  private selectDestination(place: Place, useCached = false): void {
    if (!planOrigin(this.state, this.now(), this.cfg, useCached)) {
      this.cancelGpsWait();
      this.pendingDestination = place;
      this.gpsWaitTimer = setTimeout(() => {
        this.gpsWaitTimer = null;
        if (this.pendingDestination) this.go({ page: 'gpsWait', gpsWaitSince: this.now() });
      }, GPS_WAIT_SHOW_MS);
      this.requestOneShot();
      return;
    }
    this.cancelGpsWait();
    this.recents = addRecent(this.deps.store, place);
    this.dispatch({ type: 'destinationSelected', now: this.now(), place, ...(useCached ? { useCached: true } : {}) });
  }

  /** One-shot fix for a pending destination, retried while gpsWait is up. */
  private requestOneShot(): void {
    const place = this.pendingDestination;
    void this.deps.location.once().then((fix) => {
      if (fix) this.onFix(fix);
      if (this.pendingDestination && this.pendingDestination === place) {
        setTimeout(() => this.pendingDestination === place && this.requestOneShot(), GPS_WAIT_RETRY_MS);
      }
    });
  }

  private cancelGpsWait(): void {
    this.pendingDestination = null;
    if (this.gpsWaitTimer) clearTimeout(this.gpsWaitTimer);
    this.gpsWaitTimer = null;
  }

  /** gpsWait `Clic: usar última posición`: shown ≥ GPS_WAIT_USE_LAST_S and a fix ≤ PLAN_FIX_CACHED_MAX_S old exists. */
  private canUseLastFix(): boolean {
    const since = this.ui.gpsWaitSince;
    return since !== undefined && this.now() - since >= this.cfg.GPS_WAIT_USE_LAST_S * 1000 && !!planOrigin(this.state, this.now(), this.cfg, true);
  }

  // ─────────────────────────── Menu tap guard (hud-design §7) ───────────────────────────

  /** S4–S10 (an active journey on the journey page, overview closed): clicks wait for the guard. */
  private clickIsGuarded(): boolean {
    return this.ui.page === 'journey' && !this.ui.overview && isActive(this.state.name);
  }

  private deferClick(index: number): void {
    this.cancelPendingClick();
    this.feedback(); // visible feedback now; only the journey action waits
    this.pendingClick = setTimeout(() => {
      this.pendingClick = null;
      this.onClick(index);
    }, MENU_TAP_GUARD_MS);
  }

  private cancelPendingClick(): boolean {
    if (!this.pendingClick) return false;
    clearTimeout(this.pendingClick);
    this.pendingClick = null;
    return true;
  }

  private now(): number {
    return this.deps.clock.now();
  }

  handleCommand(command: HudCommand): void {
    if (command.type !== 'none') {
      const extra = command.type === 'click' && command.listIndex !== undefined ? ` list=${command.listIndex}` : command.type === 'menu' ? ` item=${command.itemID}` : '';
      this.deps.log(`input=${command.type}${extra} page=${this.ui.page}`);
    }
    switch (command.type) {
      case 'click':
        if (this.clickIsGuarded()) this.deferClick(command.listIndex ?? this.cursor);
        else this.onClick(command.listIndex ?? this.cursor);
        return;
      case 'doubleClick':
        this.cancelPendingClick();
        this.onBack();
        return;
      case 'up':
      case 'down':
        this.onSwipe(command.type === 'down' ? 1 : -1);
        return;
      case 'longPress':
        // Tap, then long press = contextual menu: the held click must not act.
        if (this.cancelPendingClick()) this.deps.log('click cancelled by longPress');
        if (this.ui.page === 'home') {
          this.go({ refreshing: true });
          setTimeout(() => this.ui.page === 'home' && this.go({ refreshing: false }), FEEDBACK_MS);
        } else this.feedback();
        return;
      case 'menu':
        this.cancelPendingClick();
        this.onMenu(command.itemID);
        return;
      case 'foregroundEnter':
        // Also fires when the contextual menu opens: cancels a held click, tears nothing down.
        if (this.cancelPendingClick()) this.deps.log('click cancelled by foregroundEnter');
        return;
      case 'systemExit':
        if (isActive(this.state.name)) this.runner.run([{ type: 'persist' }]);
        return;
      default:
        // Foreground events also fire when the menu opens/closes: never tear anything down.
        return;
    }
  }

  private onSwipe(delta: number): void {
    if (this.ui.page === 'home' || this.ui.page === 'destinations' || (this.ui.page === 'journey' && this.state.name === 'READY')) {
      // The firmware moves the list highlight; track it for index-less clicks.
      this.cursor = Math.max(0, this.cursor + delta);
      return;
    }
    if (this.ui.page === 'journey' && isActive(this.state.name)) {
      this.ui = { ...this.ui, card: this.ui.card + delta };
      this.renderLoop.request(true);
      return;
    }
    this.feedback();
  }

  private onClick(index: number): void {
    switch (this.ui.page) {
      case 'boot':
        this.leaveBoot();
        return;
      case 'firstRun':
        this.go({ page: 'home' });
        return;
      case 'home':
        this.onHomeItem(index);
        return;
      case 'destinations': {
        const entries = destinationEntries(this.places, this.recents, this.ui.destMode);
        const entry = entries[Math.min(index, entries.length - 1)];
        if (!entry) this.go({ page: 'firstRun' });
        else this.selectDestination(entry.place);
        return;
      }
      case 'endConfirm':
        this.ui = { ...this.ui, page: 'journey' };
        this.dispatch({ type: 'menu', now: this.now(), itemID: 5 });
        if (this.state.name === 'IDLE') this.go({ page: 'home' });
        return;
      case 'error':
      case 'offline':
        this.go({ page: 'home' });
        return;
      case 'gpsWait': {
        const place = this.pendingDestination;
        if (place && this.canUseLastFix()) this.selectDestination(place, true);
        else this.feedback();
        return;
      }
      case 'searchHint':
        this.feedback();
        return;
      case 'journey':
        this.onJourneyClick(index);
        return;
    }
  }

  private onHomeItem(index: number): void {
    const items = isActive(this.state.name) ? ['resume', 'saved', 'recent', 'search', 'end'] : ['saved', 'recent', 'search'];
    switch (items[Math.min(index, items.length - 1)]) {
      case 'resume':
        this.go({ page: 'journey' });
        return;
      case 'saved':
        this.go({ page: 'destinations', destMode: 'saved' });
        return;
      case 'recent':
        this.go({ page: 'destinations', destMode: 'recent' });
        return;
      case 'search':
        this.go({ page: 'searchHint' });
        return;
      case 'end':
        this.go({ page: 'endConfirm' });
        return;
    }
  }

  private onJourneyClick(index: number): void {
    const s = this.state;
    if (s.name === 'READY') {
      const option = s.options?.[Math.min(index, (s.options?.length ?? 1) - 1)];
      if (option) this.dispatch({ type: 'routeChosen', now: this.now(), itineraryId: option.id });
      return;
    }
    if (this.ui.overview) {
      this.go({ overview: false });
      return;
    }
    if (s.name === 'WALK') {
      // Click = overview (hud-design S4); within 50 m of the destination it confirms arrival.
      const before = this.state;
      const result = step(before, { type: 'confirm', now: this.now() }, this.cfg);
      if (result.ignored) this.go({ overview: true });
      else this.dispatch({ type: 'confirm', now: this.now() });
      return;
    }
    if (s.name === 'PLANNING') {
      this.feedback();
      return;
    }
    this.dispatch({ type: 'confirm', now: this.now() });
  }

  private onBack(): void {
    if (isRootPage(this.ui)) {
      void this.deps.shutdown();
      return;
    }
    switch (this.ui.page) {
      case 'destinations':
      case 'searchHint':
      case 'error':
      case 'offline':
        this.go({ page: 'home' });
        return;
      case 'gpsWait':
        this.cancelGpsWait();
        this.go({ page: 'destinations' });
        return;
      case 'endConfirm':
        this.go({ page: 'journey' });
        return;
      default:
        break;
    }
    const s = this.state;
    if (this.ui.overview) {
      this.go({ overview: false });
      return;
    }
    if (s.name === 'PLANNING' || s.name === 'READY' || s.name === 'ARRIVED') {
      this.dispatch({ type: 'back', now: this.now() });
      return;
    }
    // S4–S10: back to S1, the journey keeps running (`▶ Resume`).
    this.go({ page: 'home' });
  }

  private onMenu(itemID: number): void {
    if (!isMenuItemId(itemID)) return;
    const s = this.state;
    switch (itemID) {
      case 1:
        if (this.ui.page === 'journey' && (s.name === 'WALK' || s.name === 'AT_STATION')) this.go({ overview: !this.ui.overview });
        else this.feedback();
        return;
      case 4:
        this.feedback(); // alert detail arrives with slice 10
        return;
      case 5:
        if (isActive(s.name)) this.go({ page: 'endConfirm' });
        else this.feedback();
        return;
      default:
        this.dispatch({ type: 'menu', now: this.now(), itemID });
        return;
    }
  }

  // ─────────────────────────── render ───────────────────────────

  viewContext(): ViewContext {
    const banner = toBannerView(activeBanner(this.banners));
    return {
      now: this.deps.clock.now(),
      ui: this.ui.page === 'gpsWait' ? { ...this.ui, canUseLast: this.canUseLastFix() } : this.ui,
      places: this.places,
      recents: this.recents,
      banner,
      tmbDate: TMB_DATA_DATE,
      cfg: this.cfg,
    };
  }

  currentView(): HudScreenView {
    return buildView(this.state, this.viewContext());
  }

  private async compose(): Promise<HudRenderState> {
    let view = this.currentView();
    if (this.deps.decorate) view = await this.deps.decorate(view);
    let state = renderScreen(view, this.deps.lang, { textOnly: !this.deps.imagesHealthy(), ...(this.deps.sprites ? { sprites: this.deps.sprites } : {}) });
    if (monotonicNow() < this.feedbackUntil) state = withFeedback(state);
    return state;
  }

  /** Dev: re-reads places after seeding. */
  reloadPlaces(): void {
    this.places = loadPlaces(this.deps.store);
    this.recents = loadRecents(this.deps.store);
  }
}

function isUserEvent(event: EngineEvent): boolean {
  return event.type === 'confirm' || event.type === 'back' || event.type === 'menu' || event.type === 'repeat';
}

function errorPage(code: string): Partial<HudUi> {
  if (code === 'OFFLINE') return { page: 'offline' };
  if (code === 'NO_ROUTES' || code === 'NOT_FOUND') return { page: 'error', errorReason: 'noRoutes' };
  if (code === 'OUT_OF_AREA') return { page: 'error', errorReason: 'outOfArea' };
  if (code.startsWith('UPSTREAM')) return { page: 'error', errorReason: 'upstream' };
  return { page: 'error', errorReason: 'generic' };
}
