// The Routex runtime: owns the engine state and the HUD-local UI state, turns HUD commands into
// engine events, runs effects, maps engine alerts to banners and asks the render loop for frames.
// glasses-main.ts only builds the dependencies and calls start().
//
// Logs (never coordinates): `state=<NAME>` on every transition, `effect=<type>` per effect,
// `input=<cmd>` per gesture, `ignored <event> in <STATE>` for rejected user events,
// `departure=<status> in=<s>s realtime=<0|1>` when the §14 status changes,
// `alert=departure_missed next=<hh:mm>` (plus ` shown=0` in WALK) and
// `alert=next_train outcome=<retarget|info|none|missed|onTrain|noMetro>` per engine alert.
//
// Banners from the engine (hud-design §11): P3 `departure` (only just / run, and missed with no
// later train) follows the engine's departure status while S4 (to a station), S6 or S9 is up; P3
// `missed` (6 s, never in S4: the WALK retarget is silent) and the menu-3 answer (5 s) come from
// engine alerts; P2 `otherRoute` from the engine's other_route alert. P4 `route` follows the walk
// state (navigation-engine §8, hud-design S4 edge states): `Recalculando...` (REROUTING),
// `Sin ruta nueva · sigue la flecha` (failed), `Fuera de ruta` (off route), `Da la vuelta` (turn
// around); `Recalculando en {n}s` (menu Reroute inside 5 s) for 3 s. P5 `maneuver`: the `near`
// stage and the long-press repeat (5 s; not queued behind P2–P4: `alert=repeat shown=0` + click
// feedback). P7 `startHint` at the start of a leg without heading. Logs: `route-banner=<key|none>`,
// `alert=off_route n= t=`, `alert=reroute_failed code=`, `alert=turn_around`, `alert=repeat`,
// `start-hint=<0|1>`, `card=<n>` on swipes.
//
// Stations (slice 6): `entrance name= kind= lift= source= pref=` (S6), `boarded=<assumed|confirmed>`
// (S8), `transfer in-station from= to= walkMin= hint= source= next=` (S9), `exit name= kind= lift=
// source= pref= then=<walk|street-transfer>` (S10), `alert=get_off_next`, `alert=boarded_assumed
// undo=<s>s`, `alert=underground by=<gps|time>`, `assumed-banner=<0|1>`. P5 `¿No subiste? Menú:
// Siguiente tren` while an assumed boarding can still be undone (menu item 3, UNDO_BOARD_S).
//
// Resume and lifecycle (slice 7, navigation-engine §18, architecture §7.4 / §8): at start, right
// after the boot frame, the saved journey is read (store/journey-store.ts). A valid one is handed
// to the engine (`restore` → PAUSED; the engine and location run under the boot card, which stays
// the attribution splash until the first click or 5 s as on every cold start, data-sources.md, then
// S12 `resuming` or, if it already reconciled, the reconciled screen with its `Ruta reanudada`
// banner, held while the splash is up); an expired one is
// dropped and S1 shows `Ruta terminada` for HOME_NOTE_MS after the boot card; a corrupt one is
// dropped silently (S1). Every step feeds the journey store (eager, debounced saves) and the
// lifecycle (keep-alive, location watchdog); FOREGROUND_* / SYSTEM_EXIT go to runtime/lifecycle.ts.
// Logs: `resume from= to= cold= fix= check=`, `resume-check=confirmed` (S8 click), `home-note=ended|none`, plus the store's and the
// lifecycle's own lines.
//
// Phone UI (slice 8, architecture §2.1): the phone sends commands through store/phone-bus.ts and
// glasses-main hands them to `handlePhone`, which uses the same engine events as the HUD gestures:
// `plan` → destinationSelected (via the same fresh-fix / gpsWait path as S2; an open S3 or S11 is
// left first), `choose` → routeChosen with the settings' prefs, `cancel` → back, `end` → menu 5.
// `onJourney` reports every engine step so glasses-main can publish the phone snapshot. A plan
// started on the phone makes S3's double-tap return to S1, not S2 (hud-design §8). `setLang`
// switches the HUD language at once (phone Settings); `onCompass` feeds the opt-in phone compass
// (F17) as engine `compass` events. Logs: `phone cmd=<type> ok=<0|1>[ reason=]`, `lang=<es|en>`.
//
// Map images (slice 9, architecture §2.4 / §6.4): runtime/map-frames.ts fills the S4/S6 minimap
// and the S5 overview tiles at compose time (background draws, newest frame wins). Text-only
// layouts follow the image-health state machine (glasses/image-health.ts): compose starts a
// recovery probe when one is due and the screen is S4/S6 with no P1–P4 alert; a one-shot timer
// wakes the render loop when the next probe falls due (never while it is due but not allowed:
// the next screen change or banner change re-checks). An input event after the exit dialog was
// opened (shutDownPageContainer(1)) means it was cancelled: the image channel is suspect
// (`exit-dialog cancelled`, ImageHealth.suspect). On the image S5 swipes zoom (3 levels, ≤ 1 per
// 2 s, only when the global image cap has room for the 4 tiles; logs `overview zoom=<n>` /
// `overview zoom held reason=cap`); on S5t they only give the click feedback. S5 always opens at
// zoom 0 and auto-returns to S4/S6 (hud-design S5 edge states; log `overview auto-return
// reason=<alert|maneuver|moving>`) when a P1–P4 banner comes up, the next maneuver comes within
// ANNOUNCE_NEAR_M, or after OVERVIEW_AUTO_RETURN_MS without a gesture while moving ≥ 1 m/s.
//
// Service alerts and re-plan (slice 10, navigation-engine §16, §8.3; hud-design §10, §11, S3, S12):
// /alerts is polled every 60 s for the lines the state asks about (runtime/pollers.ts; S1 polls
// every v1 line for its `info` status). An engine `service_alert` becomes the P2 banner `[!] L5:
// … · Menú: Recalcular` (severe on a line ahead, 30 s) or the P6 `[!] L3: …` (warning `textColor`
// 3 / info 2, 8 s); `[!]` then stays in `hdr` (view.ts). Menu item 4 opens S12 `alertDetail`
// (swipes page, double-tap back). Menu item 2 on S6–S10, or on S4 while a P2 `Menú: Recalcular`
// banner is up or re-plan options exist, opens the S3 re-plan list (loading card first when the
// /plan is still running); click switches to the highlighted option, double-tap keeps the route.
// Logs: `alert=service id= severity= lines= major=`, `replan status=<pending|ready|failed|none>
// show= reason=`, `replan chosen=<id> lines=`, `alert=replan_failed code=`, `route-options
// flags=<1,0,…>`, `alert-detail i= n=`, `alerts-status=<ok|unavailable>`.
import type { Place, ServiceAlert } from '../../shared/types';
import type { Providers } from '../data/providers';
import { DEFAULT_CONFIG, type EngineConfig } from '../engine/config';
import { boardLegIndex, hasJourney, initialState, isActive, legAt, planOrigin, realtimeKey, step } from '../engine/journey';
import { legModel, nextManeuverIndex } from '../engine/progress';
import type { DepartureStatus, EngineAlert, EngineEvent, Fix, JourneyState } from '../engine/types';
import { activeBanner, clearBanner, createBannerQueue, pushBanner, tickBanners, toBannerView, type BannerItem, type BannerQueue } from '../glasses/banners';
import type { HudCommand } from '../glasses/input';
import { isMenuItemId } from '../glasses/menu';
import { renderScreen } from '../glasses/screens';
import { maneuverMsg } from '../glasses/screens/walk-family';
import type { HudRenderState, HudScreenView, RenderFlags } from '../glasses/types';
import { buildView, departCue, detailAlerts, initialUi, isRootPage, optionAlerts, withFeedback, type HudUi, type ViewContext } from '../glasses/view';
import { msg, t, type Lang, type MessageKey, type Msg } from '../i18n';
import { getTextWidth, pxTruncate } from '../glasses/utils';
import { formatClock, lineBadge, minutesUntil } from '../i18n/format';
import type { LocationSource } from '../location/types';
import { DATA_DATES, formatDataDate } from '../data/data-dates';
import { addRecent, destinationEntries, hasAnyPlace, loadPlaces, loadRecents, type PlacesData } from '../store/places';
import { journeyPrefs } from '../store/settings';
import { JourneyStore } from '../store/journey-store';
import type { PhoneCommand, PhoneCommandResult } from '../store/phone-bus';
import type { Store } from '../store/storage';
import { monotonicNow, type Clock } from './clock';
import { Lifecycle, noKeepAlive, type KeepAlive } from './lifecycle';
import { LocationModeController, locationContext } from './location-mode';
import { MapFrames } from './map-frames';
import type { ImageHealth } from '../glasses/image-health';
import type { TileLoader } from '../map/tiles';
import { OVERVIEW_NAMES, OVERVIEW_ZOOM_LEVELS } from '../map/overview';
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
/** S1 `Ruta terminada` after a stale restore (hud-design S1, HUD-only default), real time. */
export const HOME_NOTE_MS = 60_000;
/** P7 `Ruta reanudada` banner (hud-design §11). */
export const RESUMED_BANNER_MS = 4_000;
/** S5 zoom steps (hud-design S5: ≤ 1 zoom per 2 s), real time. */
export const OVERVIEW_ZOOM_MS = 2_000;
/** S5 auto-return while moving (hud-design S5 edge states): this long since open / the last gesture. */
export const OVERVIEW_AUTO_RETURN_MS = 20_000;
/** "Moving" for the S5 auto-return (m/s). */
export const OVERVIEW_MOVING_MPS = 1;

export interface AppDeps {
  clock: Clock;
  providers: Providers;
  location: LocationSource;
  store: Store;
  lang: Lang;
  /** Sends a frame to the glasses (HudSession.render). */
  render(state: HudRenderState): Promise<void>;
  /** Image channel health (text-only layouts when false); used when `imageHealth` is absent. */
  imagesHealthy(): boolean;
  /** Health state machine shared with the session: text-only mode and recovery probes. */
  imageHealth?: ImageHealth;
  /** Vector tiles for the map images; absent = no map frames (tests), null = route-only maps. */
  tiles?: TileLoader | null;
  /** Median image send time (session), for the adaptive map cadence. */
  medianImageSendMs?: () => number | null;
  /** Image sends left under the global cap (session, hud-design §12); absent = no cap. */
  imageSendsLeft?: () => number;
  /** Dev `overviewReturn=off`: S5 never auto-returns (default true). */
  overviewAutoReturn?: boolean;
  shutdown(): Promise<void>;
  log(line: string): void;
  warn(line: string): void;
  sprites?: RenderFlags['sprites'];
  config?: EngineConfig;
  /** Dev `speed=0`: no automatic boot timeout. */
  frozen?: boolean;
  /** Keep-alive while a journey exists (glasses-main passes even-toolkit's; tests a fake). Default: none. */
  keepAlive?: KeepAlive;
  /** SYSTEM_EXIT / ABNORMAL_EXIT: unsubscribe the host events (glasses-main). */
  onExit?: () => void;
  /** After every engine step (and a checkpoint load): the phone snapshot (glasses-main). */
  onJourney?: (state: JourneyState, info: { waitingForFix: boolean; alertsUnavailable?: boolean }) => void;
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
  /** The P4 walk banner the engine state asks for (logged on change). */
  private routeKey: MessageKey | null = null;
  /** The P7 GPS banner shown on S4 (logged on change). */
  private gpsKey: MessageKey | null = null;
  /** The P7 start-of-leg hint without a heading is up (logged on change). */
  private startHint = false;
  /** The assumed-boarding undo window is open (S8 P5 banner wanted; logged on change). */
  private assumedOn = false;
  /** A saved journey was discarded as expired: S1 shows `Ruta terminada` after the boot card. */
  private routeEndedPending = false;
  /** #30 reconciled under the boot card: the `Ruta reanudada` banner (with `check`) waits for it to leave. */
  private resumedBannerPending: { check: boolean } | null = null;
  private homeNoteTimer: ReturnType<typeof setTimeout> | null = null;
  /** The current plan was started from the phone (S3 double-tap → S1, hud-design §8). */
  private phonePlan = false;
  private lang: Lang;
  private readonly journeyStore: JourneyStore;
  private readonly lifecycle: Lifecycle;
  private readonly cfg: EngineConfig;
  private readonly runner: EffectRunner;
  private readonly locationMode: LocationModeController;
  private readonly renderLoop: RenderLoop;
  private readonly ticker: Ticker;
  private readonly maps: MapFrames | null;
  private probeTimer: ReturnType<typeof setTimeout> | null = null;
  private lastZoomAt = Number.NEGATIVE_INFINITY;
  /**
   * S5 open: since when (engine time; reset by a zoom), and the P1–P4 banner / near maneuver last
   * seen, so only one that comes up while S5 is open closes it.
   */
  private overviewOpen: { since: number; alert: string | null; near: number | null } | null = null;
  /** S12 alertDetail open: the P1–P4 banner up when it opened (auto-return, syncAlertDetail). */
  private alertDetailOpen: { alert: string | null } | null = null;
  /** shutDownPageContainer(1) was issued: an input event after it means the dialog was cancelled. */
  private exitDialogOpen = false;
  /** The last /alerts poll failed (phone note, F13). */
  private alertsUnavailable = false;
  /** Last logged S3 option flags (`route-options flags=`). */
  private optionFlags = '';
  /** Last logged banner (`banner=<id> p=<n>` | `banner=none`, at compose time). */
  private bannerKey = 'none';

  constructor(private readonly deps: AppDeps) {
    this.cfg = deps.config ?? DEFAULT_CONFIG;
    this.lang = deps.lang;
    this.state = initialState(deps.clock.now());
    this.places = loadPlaces(deps.store);
    this.recents = loadRecents(deps.store);
    this.locationMode = new LocationModeController(deps.location, (fix) => {
      if (fix) this.onFix(fix);
    });
    this.journeyStore = new JourneyStore({ store: deps.store, getState: () => this.state, now: () => deps.clock.now(), log: deps.log, config: this.cfg });
    this.runner = new EffectRunner({
      providers: deps.providers,
      clock: deps.clock,
      dispatch: (event) => this.dispatch(event),
      location: this.locationMode,
      persistence: { request: () => this.journeyStore.request(), clear: (reason) => this.journeyStore.clear(reason) },
      getState: () => this.state,
      onHome: () => this.ui.page === 'home',
      onAlertsStatus: (ok) => {
        this.alertsUnavailable = !ok;
        deps.log(`alerts-status=${ok ? 'ok' : 'unavailable'}`);
        this.notifyJourney();
      },
      log: deps.log,
      warn: deps.warn,
      config: this.cfg,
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
    this.lifecycle = new Lifecycle({
      getState: () => this.state,
      flush: (reason) => this.journeyStore.flush(reason),
      rearmLocation: () => this.locationMode.rearm(),
      now: () => deps.clock.now(),
      requestRender: () => this.renderLoop.request(false),
      shutdown: () => {
        this.stop();
        // Through the controller: it stops after any pending rearm / apply, and refuses later ones.
        void this.locationMode.dispose();
        // The page is gone: no frame after the exit (provider answers still in flight are dropped in dispatch).
        this.renderLoop.stop();
        deps.onExit?.();
      },
      keepAlive: deps.keepAlive ?? noKeepAlive,
      log: deps.log,
      warn: deps.warn,
      config: this.cfg,
    });
    deps.location.onFix((fix) => this.onFix(fix));
    this.maps =
      deps.tiles === undefined
        ? null
        : new MapFrames({
            loader: deps.tiles,
            // Urgent: a finished map frame skips the 1 s text throttle (frames come ≤ 1 per 3 s).
            requestRender: () => this.renderLoop.request(true),
            log: deps.log,
            warn: deps.warn,
            ...(deps.medianImageSendMs ? { medianSendMs: deps.medianImageSendMs } : {}),
            cfg: this.cfg,
          });
  }

  /** Asks for a frame (image-health changes from the session). */
  refresh(): void {
    this.renderLoop.request(true);
  }

  get journey(): JourneyState {
    return this.state;
  }

  get hud(): HudUi {
    return this.ui;
  }

  /** First frame (boot card), then the saved journey (§18.3), the first location mode, the ticker. */
  async start(): Promise<void> {
    this.renderLoop.request(true);
    this.restoreJourney();
    void this.locationMode.apply(this.state.locationMode);
    this.ticker.start();
    if (!this.deps.frozen && this.ui.page === 'boot') this.bootTimer = setTimeout(() => this.leaveBoot(), BOOT_SPLASH_MS);
  }

  /** Stops the ticker, polls, pending saves and keep-alive (tests, SYSTEM_EXIT). */
  stop(): void {
    this.ticker.stop();
    this.runner.stopAll();
    this.journeyStore.dispose();
    this.lifecycle.stop();
    if (this.bootTimer) clearTimeout(this.bootTimer);
    if (this.homeNoteTimer) clearTimeout(this.homeNoteTimer);
    if (this.probeTimer) clearTimeout(this.probeTimer);
    this.probeTimer = null;
    this.cancelPendingClick();
    this.cancelGpsWait();
  }

  /**
   * Boot (§18.3, architecture §7.4): a valid saved journey → engine `restore` → PAUSED under the
   * boot card (the attribution splash, until the first click or 5 s), then the S12 resuming card or
   * the reconciled screen (leaveBoot); expired → S1 `Ruta terminada` after the boot card; corrupt /
   * none → S1.
   */
  private restoreJourney(): void {
    const loaded = this.journeyStore.load();
    if (loaded.kind === 'expired') {
      this.routeEnded();
      return;
    }
    if (loaded.kind !== 'ok') return;
    this.dispatch({ type: 'restore', now: this.now(), saved: loaded.saved });
  }

  /** #31 / expired: S1 shows `Ruta terminada` for HOME_NOTE_MS (now if S1 is up, else when the boot card leaves). */
  private routeEnded(): void {
    if (this.ui.page === 'boot' || this.ui.page === 'firstRun') {
      this.routeEndedPending = true;
      return;
    }
    this.showHomeNote();
  }

  private showHomeNote(): void {
    this.routeEndedPending = false;
    if (this.homeNoteTimer) clearTimeout(this.homeNoteTimer);
    this.deps.log('home-note=ended');
    this.go({ page: 'home', homeNote: 'ended' });
    this.homeNoteTimer = setTimeout(() => {
      this.homeNoteTimer = null;
      this.ui = { ...this.ui, homeNote: undefined };
      this.deps.log('home-note=none');
      this.renderLoop.request(true);
    }, HOME_NOTE_MS);
  }

  /** Dev checkpoint: replaces the engine and HUD state (the clock is frozen by the caller) and syncs the polls. */
  load(state: JourneyState, ui: Partial<HudUi>): void {
    if (this.bootTimer) clearTimeout(this.bootTimer);
    this.state = state;
    this.ui = { ...initialUi(), ...ui };
    this.banners = createBannerQueue();
    this.overviewOpen = null;
    this.syncOverview();
    this.ticker.resync();
    this.deps.log(`state=${state.name}`);
    for (const [key, entry] of Object.entries(state.arrivals)) {
      this.deps.log(`arrivals key=${key} n=${entry.arrivals.length} realtime=${entry.arrivals.filter((x) => x.realtime).length}${entry.stale ? ' stale=1' : ''}`);
    }
    this.syncDepartureBanner();
    this.syncAssumedBanner();
    this.logStation(state);
    // The loaded state's real-time polls start now, not at the next tick (a frozen checkpoint
    // clock never ticks): the station shown is fetched once, as on entering its state.
    this.runner.pollers.sync(state, this.deps.clock.now(), this.cfg);
    this.runner.syncAlerts(this.deps.clock.now());
    this.notifyJourney();
    this.renderLoop.request(true);
  }

  private notifyJourney(): void {
    this.deps.onJourney?.(this.state, { waitingForFix: this.pendingDestination !== null, ...(this.alertsUnavailable ? { alertsUnavailable: true } : {}) });
  }

  // ─────────────────────────── engine ───────────────────────────

  dispatch(event: EngineEvent): void {
    // After SYSTEM_EXIT / ABNORMAL_EXIT the journey is saved and everything stopped: an answer
    // still in flight (walk, station data, arrivals, alerts) must not step the engine or run effects.
    if (this.lifecycle.hasExited) return;
    const prev = this.state;
    const result = step(prev, event, this.cfg);
    if (result.ignored) {
      if (event.type !== 'tick' && event.type !== 'fix' && event.type !== 'compass') this.deps.log(`ignored ${result.ignored}`);
      if (isUserEvent(event)) this.feedback();
      return;
    }
    this.state = result.state;
    if (prev.name === 'EXITING' && result.state.name === 'WALK') {
      // #25 by a fix near the exit / walk leg, the click, or EXIT_TIMEOUT_S (HUD scenarios assert which).
      this.deps.log(`surfaced by=${event.type === 'fix' ? 'fix' : event.type === 'confirm' ? 'click' : event.type === 'tick' ? 'timeout' : event.type}`);
    }
    if (prev.ride?.resumeCheck && !result.state.ride?.resumeCheck) {
      // The stop is confirmed (or the ride moved on): `comprueba la parada` no longer applies.
      this.deps.log(`resume-check=${result.state.name === 'ON_BOARD' ? 'confirmed' : 'done'}`);
      this.banners = clearBanner(this.banners, RESUMED_BANNER, this.deps.clock.now());
      this.resumedBannerPending = null;
    }
    this.onReplan(prev, result.state);
    if (result.state.name !== prev.name) this.onTransition(prev, result.state);
    else if ((result.state.name === 'EXITING' && prev.exit?.id !== result.state.exit?.id) || (result.state.name === 'AT_STATION' && prev.entrance?.id !== result.state.entrance?.id)) {
      this.logStation(result.state); // the door was chosen when the station data arrived
    }
    this.runner.run(result.effects);
    this.journeyStore.observe(this.state);
    this.lifecycle.onState(this.state);
    for (const alert of result.alerts) this.onAlert(alert);
    this.syncDepartureBanner(prev);
    this.syncAssumedBanner();
    this.syncRouteBanner();
    this.syncGpsBanner();
    this.syncStartHint();
    const detailClosed = this.syncAlertDetail(prev, result.alerts);
    const closed = this.syncOverview() || detailClosed;
    // Ticks, fixes and compass readings follow the ~1 s text cadence; transitions, alerts and data answers render now.
    const routine = event.type === 'tick' || event.type === 'fix' || event.type === 'compass';
    this.logOptionFlags();
    this.renderLoop.request(closed || result.state.name !== prev.name || result.alerts.length > 0 || !routine);
    this.notifyJourney();
  }

  /**
   * Re-plan bookkeeping (#8b / #11): the S3 re-plan list opening resets the list cursor and closes
   * the overview; status changes and a chosen option are logged.
   */
  private onReplan(prev: JourneyState, next: JourneyState): void {
    const a = prev.replan;
    const b = next.replan;
    if (b?.show && !a?.show) {
      this.cursor = 0;
      this.feedbackUntil = 0;
      this.ui = { ...this.ui, page: 'journey', overview: false };
      // The user is looking at the options now: `Otra ruta disponible` has done its job.
      this.banners = clearBanner(this.banners, 'otherRoute', this.deps.clock.now());
    } else if (b?.show && b.status === 'ready' && a?.status !== 'ready') {
      // The loading card became the list: the firmware highlight starts on row 0 again.
      this.cursor = 0;
    }
    if (a?.status !== b?.status || !!a?.show !== !!b?.show) this.deps.log(`replan status=${b?.status ?? 'none'} show=${b?.show ? 1 : 0}${b ? ` reason=${b.reason}` : ''}`);
    if (a?.show && prev.itinerary && next.itinerary && prev.itinerary.id !== next.itinerary.id && isActive(next.name)) {
      const lines = next.itinerary.legs.filter((l) => l.mode === 'SUBWAY' && l.line).map((l) => l.line).join(',');
      this.deps.log(`replan chosen=${next.itinerary.id} lines=${lines || '-'} state=${next.name}`);
      // The old itinerary's banners (its departure, its station) do not apply to the new one.
      this.banners = createBannerQueue();
    }
  }

  /** `route-options flags=` (HUD scenarios): the S3 `[!]` per option, READY or the re-plan list. */
  private logOptionFlags(): void {
    const s = this.state;
    const options = s.name === 'READY' ? s.options : s.replan?.status === 'ready' ? s.replan.itineraries : undefined;
    if (!options?.length) {
      this.optionFlags = '';
      return;
    }
    const { flags } = optionAlerts(s, options);
    const key = `${s.name === 'READY' ? 'options' : 'replan'} flags=${flags.map((f) => (f ? 1 : 0)).join(',')}`;
    if (key === this.optionFlags) return;
    this.optionFlags = key;
    this.deps.log(`route-options ${key}`);
  }

  private onTransition(prev: JourneyState, next: JourneyState): void {
    this.deps.log(`state=${next.name}`);
    this.logStation(next);
    this.banners = createBannerQueue();
    // The click feedback of the previous screen does not carry over to the new one.
    this.feedbackUntil = 0;
    this.ui = { ...this.ui, card: 0, overview: false, overviewZoom: 0 };
    if (next.name === 'PLANNING') this.ui = { ...this.ui, page: 'journey' };
    // Under the boot card (a restored journey that ended while the splash is up) leaveBoot decides.
    if (next.name === 'IDLE' && this.ui.page !== 'boot') {
      if (prev.name === 'PLANNING' && next.lastError) this.ui = { ...this.ui, ...errorPage(next.lastError) };
      // A destination picked on the phone has no S2 to return to (hud-design §8 note).
      else if ((prev.name === 'PLANNING' || prev.name === 'READY') && !this.phonePlan) this.ui = { ...this.ui, page: 'destinations' };
      else this.ui = { ...this.ui, page: 'home' };
    }
    if (next.name === 'IDLE' || isActive(next.name)) this.phonePlan = false;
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
      case 'get_off_next':
        // The P1 banner itself comes from the S8 view (bordered rebuild, hud-design S8).
        this.deps.log(`alert=get_off_next leg=${alert.legIndex ?? '-'}`);
        return;
      case 'boarded_assumed':
        this.deps.log(`alert=boarded_assumed undo=${String(alert.data?.undoS ?? '-')}s`);
        return;
      case 'underground':
        this.deps.log(`alert=underground by=${String(alert.data?.by ?? '-')}`);
        return;
      case 'get_ready':
        this.banners = pushBanner(this.banners, { id: 'getReady', priority: 5, msg: msg('alert.getReady', { n: Number(alert.data?.stops ?? 2) }), color: 3, durationMs: 6_000 }, now);
        return;
      case 'departure_missed': {
        // §14.3: "Lo pierdes · siguiente 22:14" for 6 s, then the retargeted train. Not in S4
        // (WALK, e.g. after leaving the station area, #14): there the retarget stays silent.
        const nextAt = Number(alert.data?.nextAt ?? 0);
        const walking = this.state.name === 'WALK';
        this.deps.log(`alert=departure_missed next=${nextAt ? formatClock(nextAt) : '-'}${walking ? ' shown=0' : ''}`);
        if (!nextAt || walking) return;
        const missed = missedBannerMsg(nextAt, Number(alert.data?.realtime ?? 1) !== 0);
        this.banners = pushBanner(this.banners, { id: MISSED_BANNER, priority: 3, msg: missed, color: 4, durationMs: MISSED_BANNER_MS }, now);
        return;
      }
      case 'other_route': {
        // #11 automatic re-plan results (`replan=1`) and the §14.3 lost departure. Re-plan results
        // are not announced again while a P2 `… · Menú: Recalcular` (the severe alert that asked for
        // them) is up or waiting: it already points at menu item 2.
        const replan = Number(alert.data?.replan ?? 0) === 1;
        const recalc = (b: BannerItem | undefined | null) => !!b && b.priority === 2 && (b.msg.key === 'alert.serviceReroute' || b.msg.key === 'alert.otherRoute');
        const covered = replan && (recalc(this.banners.current?.item) || this.banners.waiting.some(recalc));
        this.deps.log(`alert=other_route${replan ? ' replan=1' : ''} shown=${covered ? 0 : 1}`);
        if (!covered) this.banners = pushBanner(this.banners, { id: 'otherRoute', priority: 2, msg: msg('alert.otherRoute'), color: 4 }, now);
        return;
      }
      case 'next_train': {
        this.deps.log(`alert=next_train outcome=${String(alert.data?.outcome ?? '-')}`);
        const banner = nextTrainBanner(alert.data ?? {}, now);
        if (banner) this.banners = pushBanner(this.banners, banner, now);
        return;
      }
      case 'off_route':
        // `t` is the engine time of the reroute (the injected clock, fake in dev, at the event
        // that started it): HUD scenarios check the 15 s rate limit / back-off from it exactly.
        this.deps.log(`alert=off_route n=${String(alert.data?.n ?? '-')} t=${alert.at}`);
        return;
      case 'reroute_failed':
        this.deps.log(`alert=reroute_failed code=${String(alert.data?.code ?? '-')}`);
        return;
      case 'turn_around':
        this.deps.log('alert=turn_around');
        return;
      case 'resumed': {
        // #30 (hud-design §8, §11 P7): `Ruta reanudada` 4 s; on S8 (stop to confirm) and S9/S10
        // (got off?) `Ruta reanudada · comprueba la parada`.
        const d = alert.data ?? {};
        const check = Number(d.check ?? 0) === 1;
        this.deps.log(`resume from=${String(d.from ?? '-')} to=${this.state.name} cold=${String(d.cold ?? '-')} fix=${String(d.fix ?? '-')} check=${check ? 1 : 0}`);
        if (this.ui.page === 'boot') {
          // Not lost under the splash: shown (4 s) when the boot card leaves.
          this.resumedBannerPending = { check };
          return;
        }
        this.banners = pushBanner(this.banners, { id: RESUMED_BANNER, priority: 7, msg: msg(check ? 'alert.resumedCheck' : 'alert.resumed'), color: 2, durationMs: RESUMED_BANNER_MS }, now);
        return;
      }
      case 'route_ended':
        this.deps.log(`alert=route_ended reason=${String(alert.data?.reason ?? '-')}`);
        this.routeEnded();
        return;
      case 'service_alert': {
        // #33 (hud-design §11): severe on a line ahead → P2 `[!] L5: … · Menú: Recalcular` (30 s);
        // otherwise P6 `[!] L3: …` (8 s, textColor 3 for warning, 2 for info).
        const d = alert.data ?? {};
        const major = Number(d.major ?? 0) === 1;
        this.deps.log(`alert=service id=${String(d.alertId ?? '-')} severity=${String(d.severity ?? '-')} lines=${String(d.lines ?? '-')} major=${major ? 1 : 0}`);
        const a = this.state.serviceAlerts?.find((x) => x.id === d.alertId);
        if (!a) return;
        this.banners = pushBanner(this.banners, serviceBanner(a, String(d.lines ?? ''), major, this.lang), now);
        return;
      }
      case 'replan_ready':
        this.deps.log(`alert=replan_ready n=${String(alert.data?.n ?? '-')} show=${String(alert.data?.show ?? 0)} auto=${String(alert.data?.auto ?? 0)}`);
        return;
      case 'replan_failed': {
        this.deps.log(`alert=replan_failed code=${String(alert.data?.code ?? '-')}`);
        // Only an answer the user waits for (S3 loading) gets a banner; an automatic one stays quiet.
        if (Number(alert.data?.show ?? 0) === 1) {
          this.banners = pushBanner(this.banners, { id: 'replanFailed', priority: 4, msg: msg('alert.replanFailed'), color: 4, durationMs: REPLAN_FAILED_MS }, now);
        }
        return;
      }
      case 'reroute_wait':
        this.banners = pushBanner(this.banners, { id: REROUTE_WAIT_BANNER, priority: 4, msg: msg('walk.rerouteWait', { n: Number(alert.data?.n ?? 1) }), color: 4, durationMs: REROUTE_WAIT_MS }, now);
        return;
      case 'repeat': {
        // §5.3 long press: the full current instruction at textColor 4 for 5 s (hud-design S4).
        // Shown now or not at all: while a P2–P4 banner holds the slot (or its dwell blocks a P5),
        // the repeat is not queued (it would show seconds later with a stale instruction); the
        // gesture gets the click feedback instead (AGENTS.md: every gesture gets visible feedback).
        const item: BannerItem = { id: 'maneuver', priority: 5, msg: repeatMsg(this.state, alert), color: 4, durationMs: REPEAT_BANNER_MS };
        const pushed = pushBanner(this.banners, item, now);
        if (activeBanner(pushed) !== item) {
          this.deps.log('alert=repeat shown=0');
          this.feedback();
          return;
        }
        this.deps.log('alert=repeat');
        this.banners = pushed;
        return;
      }
      default:
        return;
    }
  }

  /**
   * The P3 departure banner follows the engine's §14 status (only just / run; missed only when no
   * later train is known). A user-facing P3 answer (missed, menu 3) keeps the slot until it ends.
   */
  private syncDepartureBanner(prev?: JourneyState): void {
    const s = this.state;
    const now = this.deps.clock.now();
    const dep = s.departure;
    const target = s.target;
    if (dep && (dep.status !== prev?.departure?.status || dep.legIndex !== prev?.departure?.legIndex)) {
      const inS = target ? Math.round((target.at - now) / 1000) : -1;
      this.deps.log(`departure=${dep.status} in=${inS}s realtime=${target?.realtime ? 1 : 0}`);
    }
    const walking = s.name === 'WALK' || s.name === 'REROUTING';
    const onScreen = s.name === 'AT_STATION' || s.name === 'TRANSFER' || (walking && dep !== undefined);
    const show = onScreen && dep && target && dep.legIndex === target.legIndex && (dep.status === 'only_just' || dep.status === 'run' || (dep.status === 'missed' && !walking));
    if (!show || !dep || !target) {
      if (this.banners.current?.item.id === DEPARTURE_BANNER || this.banners.waiting.some((w) => w.id === DEPARTURE_BANNER)) {
        this.banners = clearBanner(this.banners, DEPARTURE_BANNER, now);
        this.renderLoop.request(true);
      }
      return;
    }
    const current = this.banners.current?.item.id;
    if (current === MISSED_BANNER || current === NEXT_TRAIN_BANNER) return;
    const leg = legAt(this.state, dep.legIndex);
    const badge = s.name === 'TRANSFER' && leg?.line ? lineBadge(leg.line) : undefined;
    const text = departureBannerMsg(dep.status, target, now, badge);
    if (!text) return;
    const before = activeBanner(this.banners);
    this.banners = pushBanner(this.banners, { id: DEPARTURE_BANNER, priority: 3, msg: text, color: 4 }, now);
    if (activeBanner(this.banners) !== before) this.renderLoop.request(true);
  }

  /**
   * P5 `¿No subiste? Menú: Siguiente tren` (hud-design S8 assumed boarding): while boarding is
   * assumed and menu item 3 can still undo it (UNDO_BOARD_S); cleared by a click, a stop advance
   * or the end of the window. It yields to any other P1–P5 banner (e.g. the get_ready hint
   * raised in the same step on a short ride or on resume): pushing it then would pre-empt and
   * drop that timed banner. It is (re)shown once nothing of P1–P5 is up, for the time left.
   */
  private syncAssumedBanner(): void {
    const s = this.state;
    const now = this.deps.clock.now();
    const ride = s.ride;
    const leftMs = ride ? this.cfg.UNDO_BOARD_S * 1000 - (now - ride.boardedAt) : 0;
    const on = s.name === 'ON_BOARD' && ride?.boarded === 'assumed' && leftMs > 0;
    if (on !== this.assumedOn) {
      this.assumedOn = on;
      this.deps.log(`assumed-banner=${on ? 1 : 0}`);
    }
    const shown = this.banners.current?.item.id === ASSUMED_BANNER || this.banners.waiting.some((w) => w.id === ASSUMED_BANNER);
    if (!on) {
      if (!shown) return;
      this.banners = clearBanner(this.banners, ASSUMED_BANNER, now);
      this.renderLoop.request(true);
      return;
    }
    const cur = this.banners.current?.item;
    if (shown || (cur && cur.priority <= 5)) return;
    this.banners = pushBanner(this.banners, { id: ASSUMED_BANNER, priority: 5, msg: msg('alert.assumedBoarding'), color: 4, durationMs: leftMs }, now);
    this.renderLoop.request(true);
  }

  /**
   * Station details on S6 / S8 / S9 / S10 for the logs (HUD scenarios assert them; names only,
   * never coordinates): the entrance or exit chosen (kind, lift, source), how boarding happened,
   * and the transfer (in-station row, walk minutes, hint).
   */
  private logStation(s: JourneyState): void {
    const door = (e: JourneyState['entrance']) =>
      e ? `name=${e.name} kind=${e.kind} lift=${e.kind === 'elevator' || e.accessible ? 1 : 0} source=${e.source}` : 'name=- kind=- lift=0 source=-';
    const pref = s.prefs?.preferLift ? 1 : 0;
    switch (s.name) {
      case 'AT_STATION':
        this.deps.log(`entrance ${door(s.entrance)} pref=${pref}`);
        return;
      case 'ON_BOARD':
        this.deps.log(`boarded=${s.ride?.boarded ?? '-'}`);
        return;
      case 'TRANSFER': {
        const view = this.currentView();
        if (view.screen !== 'transfer') return;
        this.deps.log(`transfer in-station from=${view.fromLine} to=${view.toLine} walkMin=${view.walkMin} hint=${view.hint ? 1 : 0} source=${view.source} next=${view.arrivals.length}${s.alightAssumed ? ' offCheck=1' : ''}`);
        return;
      }
      case 'EXITING': {
        const after = legAt(s, s.legIndex + 1);
        this.deps.log(`exit ${door(s.exit)} pref=${pref} then=${after?.mode === 'SUBWAY' ? 'street-transfer' : 'walk'}${s.alightAssumed ? ' offCheck=1' : ''}`);
        return;
      }
      default:
        return;
    }
  }

  /** P4 walk banner from the engine state (see the header); one id, replaced in place. */
  private syncRouteBanner(): void {
    const key = routeBannerKey(this.state);
    const now = this.deps.clock.now();
    if (key !== this.routeKey) {
      this.deps.log(`route-banner=${key ?? 'none'}`);
      this.routeKey = key;
    }
    const shown = this.banners.current?.item.id === ROUTE_BANNER ? this.banners.current.item.msg.key : this.banners.waiting.find((w) => w.id === ROUTE_BANNER)?.msg.key;
    if ((key ?? null) === (shown ?? null)) return;
    this.banners = key ? pushBanner(this.banners, { id: ROUTE_BANNER, priority: 4, msg: msg(key), color: 4 }, now) : clearBanner(this.banners, ROUTE_BANNER, now);
    this.renderLoop.request(true);
  }

  /**
   * P7 data health on S4 (hud-design S4 edge states, testing O7): `Sin GPS · hace {n}s` once no
   * good fix came for FIX_LOST_S, `GPS débil ±{n}m` on a degraded fix; S4 stays up. Not shown
   * underground (S7–S10: expected there).
   */
  private syncGpsBanner(): void {
    const s = this.state;
    const now = this.deps.clock.now();
    const walking = s.name === 'WALK' || s.name === 'REROUTING';
    let item: { key: 'alert.gpsLost' | 'alert.gpsWeak'; n: number } | null = null;
    if (walking && s.gps.state === 'lost' && s.gps.lastGood) item = { key: 'alert.gpsLost', n: Math.max(0, Math.round((now - s.gps.lastGood.at) / 1000)) };
    else if (walking && s.gps.state === 'weak' && s.gps.last) item = { key: 'alert.gpsWeak', n: Math.round(s.gps.last.accuracyM) };
    if ((item?.key ?? null) !== this.gpsKey) {
      this.deps.log(`gps-banner=${item ? item.key.slice('alert.'.length) : 'none'}`);
      this.gpsKey = item?.key ?? null;
      if (!item) {
        this.banners = clearBanner(this.banners, GPS_BANNER, now);
        this.renderLoop.request(true);
        return;
      }
    }
    if (!item) return;
    const before = activeBanner(this.banners);
    this.banners = pushBanner(this.banners, { id: GPS_BANNER, priority: 7, msg: msg(item.key, { n: item.n }), color: 2 }, now);
    if (activeBanner(this.banners) !== before) this.renderLoop.request(true);
  }

  /**
   * P7 `Empieza a caminar · se orientará solo` (hud-design S4 "No heading"): at the start of a
   * WALK leg with no heading source (view `departCue`), unless a GPS banner (also P7) is up.
   * Logged `start-hint=1|0` on change.
   */
  private syncStartHint(): void {
    const now = this.deps.clock.now();
    const on = this.gpsKey === null && departCue(this.state, this.cfg) !== undefined;
    if (on !== this.startHint) {
      this.deps.log(`start-hint=${on ? 1 : 0}`);
      this.startHint = on;
      if (!on) {
        this.banners = clearBanner(this.banners, START_HINT_BANNER, now);
        this.renderLoop.request(true);
        return;
      }
    }
    if (!on) return;
    const before = activeBanner(this.banners);
    this.banners = pushBanner(this.banners, { id: START_HINT_BANNER, priority: 7, msg: msg('walk.startHint'), color: 2 }, now);
    if (activeBanner(this.banners) !== before) this.renderLoop.request(true);
  }

  private onTick(now: number): void {
    this.dispatch({ type: 'tick', now });
    this.runner.onTick(now);
    this.lifecycle.onTick(now);
    this.deps.location.pump?.(now, locationContext(this.state));
    const before = activeBanner(this.banners);
    this.banners = tickBanners(this.banners, now);
    // A banner the assumed-boarding one yielded to may just have ended: it comes back now.
    this.syncAssumedBanner();
    const detailClosed = this.syncAlertDetail();
    const closed = this.syncOverview() || detailClosed;
    if (closed || activeBanner(this.banners) !== before) this.renderLoop.request(true);
  }

  /**
   * S12 alertDetail is a card over the journey, and card pages show no banners (hud-design §11):
   * like S5 it returns to the navigation screen when the engine state changes (S8 → S9 / S10,
   * ARRIVED…; PAUSED and WALK ↔ REROUTING are the same screen), the P1 get-off alert fires, or a
   * P1–P4 banner comes up while it is open (one already up when it opened does not close it).
   * Logged `alert-detail auto-return reason=<state|getOff|alert>`. Returns true when it closed.
   */
  private syncAlertDetail(prev?: JourneyState, alerts: readonly EngineAlert[] = []): boolean {
    if (this.ui.page !== 'alertDetail') {
      this.alertDetailOpen = null;
      return false;
    }
    const alert = this.alertKey();
    const seen = this.alertDetailOpen;
    if (!seen) this.alertDetailOpen = { alert };
    const screen = (n: JourneyState['name']) => (n === 'REROUTING' ? 'WALK' : n);
    const next = this.state.name;
    const changed = !!prev && screen(prev.name) !== screen(next) && prev.name !== 'PAUSED' && next !== 'PAUSED';
    const reason = changed ? 'state' : alerts.some((a) => a.kind === 'get_off_next') ? 'getOff' : seen && alert !== null && alert !== seen.alert ? 'alert' : null;
    if (seen) seen.alert = alert;
    if (!reason) return false;
    this.deps.log(`alert-detail auto-return reason=${reason}`);
    this.ui = { ...this.ui, page: 'journey' };
    this.alertDetailOpen = null;
    this.feedbackUntil = 0;
    return true;
  }

  // ─────────────────────────── S5 overview ───────────────────────────

  /** The active P1–P4 banner (id + copy key), the alerts S5 has no slot for. */
  private alertKey(): string | null {
    const b = activeBanner(this.banners);
    return b && b.priority <= 4 ? `${b.id}|${b.msg.key}` : null;
  }

  /** The next maneuver of the walk leg (index; -1 = the leg's end) when within ANNOUNCE_NEAR_M, else null. */
  private nearManeuver(): number | null {
    const s = this.state;
    if (s.name !== 'WALK' && s.name !== 'REROUTING') return null;
    const leg = legAt(s);
    if (!leg || leg.mode !== 'WALK') return null;
    const model = legModel(leg, this.cfg);
    const progressM = s.walk?.legIndex === s.legIndex ? s.walk.progressM : 0;
    const i = nextManeuverIndex(model.maneuvers, progressM, this.cfg);
    const alongM = i >= 0 ? model.maneuvers[i].alongM : model.geom.length;
    return alongM - progressM < this.cfg.ANNOUNCE_NEAR_M ? i : null;
  }

  /**
   * S5 bookkeeping (hud-design S5): every opening starts at zoom 0, and the overview auto-returns
   * to S4/S6 when a P1–P4 banner comes up, the next maneuver comes near, or after
   * OVERVIEW_AUTO_RETURN_MS while moving. Returns true when it closed the overview.
   */
  private syncOverview(): boolean {
    const open = this.ui.page === 'journey' && this.ui.overview;
    if (!open) {
      this.overviewOpen = null;
      if (this.ui.overviewZoom) this.ui = { ...this.ui, overviewZoom: 0 };
      return false;
    }
    const now = this.now();
    const alert = this.alertKey();
    const near = this.nearManeuver();
    const seen = this.overviewOpen;
    if (!seen) {
      this.overviewOpen = { since: now, alert, near };
      if (this.ui.overviewZoom) this.ui = { ...this.ui, overviewZoom: 0 };
      return false;
    }
    const s = this.state;
    const speed = s.pace?.v ?? s.gps.last?.speed ?? 0;
    const reason =
      alert !== null && alert !== seen.alert
        ? 'alert'
        : near !== null && near !== seen.near
          ? 'maneuver'
          : now - seen.since >= OVERVIEW_AUTO_RETURN_MS && speed >= OVERVIEW_MOVING_MPS
            ? 'moving'
            : null;
    seen.alert = alert;
    seen.near = near;
    if (!reason || this.deps.overviewAutoReturn === false) return false;
    this.deps.log(`overview auto-return reason=${reason}`);
    this.ui = { ...this.ui, overview: false, overviewZoom: 0 };
    this.overviewOpen = null;
    this.feedbackUntil = 0;
    return true;
  }

  /** Image layouts are in use (S5 with tiles, not S5t). */
  private imagesShown(): boolean {
    const health = this.deps.imageHealth;
    return health ? !health.textOnly() : this.deps.imagesHealthy();
  }

  private onFix(fix: Fix): void {
    if (this.lifecycle.hasExited) return;
    this.lifecycle.onFix(this.deps.clock.now());
    this.dispatch({ type: 'fix', now: this.deps.clock.now(), fix });
    if (this.pendingDestination && planOrigin(this.state, this.now(), this.cfg)) {
      const place = this.pendingDestination;
      this.cancelGpsWait();
      this.selectDestination(place);
    }
  }

  // ─────────────────────────── HUD ───────────────────────────

  private go(patch: Partial<HudUi>): void {
    const page = this.ui.page;
    this.ui = { ...this.ui, ...patch };
    this.cursor = 0;
    this.feedbackUntil = 0;
    this.syncOverview();
    // S1 polls every v1 line: the poll set follows the page at once (a frozen clock never ticks).
    if (this.ui.page !== page && (page === 'home' || this.ui.page === 'home')) this.runner.syncAlerts(this.deps.clock.now());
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
    if (this.state.name !== 'IDLE') {
      // A restored journey (§18.3): the S12 resuming card while PAUSED, else the reconciled screen (S11 if it arrived).
      const pending = this.resumedBannerPending;
      this.resumedBannerPending = null;
      if (pending && isActive(this.state.name)) {
        this.banners = pushBanner(this.banners, { id: RESUMED_BANNER, priority: 7, msg: msg(pending.check ? 'alert.resumedCheck' : 'alert.resumed'), color: 2, durationMs: RESUMED_BANNER_MS }, this.deps.clock.now());
      }
      this.go({ page: 'journey' });
      return;
    }
    // After an expired restore the user has used Routex before: S1 with the note, not first run.
    if (this.routeEndedPending) this.showHomeNote();
    else this.go({ page: hasAnyPlace(this.places, this.recents) ? 'home' : 'firstRun' });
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

  // ─────────────────────────── Phone UI (slice 8) ───────────────────────────

  /** A command from the phone UI (store/phone-bus.ts): the same engine events as the HUD gestures. */
  handlePhone(command: PhoneCommand): PhoneCommandResult {
    const result = this.phoneCommand(command);
    this.deps.log(`phone cmd=${command.type} ok=${result.ok ? 1 : 0}${result.ok ? '' : ` reason=${result.reason}`}`);
    return result;
  }

  private phoneCommand(command: PhoneCommand): PhoneCommandResult {
    if (this.lifecycle.hasExited) return { ok: false, reason: 'noGlasses' };
    const s = this.state;
    switch (command.type) {
      case 'plan': {
        // An active journey is never replaced from the phone: End route first (the phone asks).
        if (isActive(s.name) || s.name === 'PAUSED') return { ok: false, reason: 'busy' };
        if (s.name === 'PLANNING' || s.name === 'READY' || s.name === 'ARRIVED') this.dispatch({ type: 'back', now: this.now() });
        if (this.bootTimer) clearTimeout(this.bootTimer);
        this.bootTimer = null;
        this.cancelPendingClick();
        this.phonePlan = true;
        // Off the boot / first-run card without a frame of its own: the S3 loading card (or, while
        // a fresh fix is awaited, S12 gpsWait after GPS_WAIT_SHOW_MS) is the next frame.
        if (this.ui.page !== 'journey') {
          this.ui = { ...this.ui, page: 'home', overview: false };
          this.cursor = 0;
        }
        this.selectDestination(command.place);
        this.notifyJourney();
        return { ok: true };
      }
      case 'choose': {
        if (s.name !== 'READY' || !s.options?.some((o) => o.id === command.itineraryId)) return { ok: false, reason: 'notReady' };
        this.ui = { ...this.ui, page: 'journey', overview: false };
        this.dispatch({ type: 'routeChosen', now: this.now(), itineraryId: command.itineraryId, prefs: journeyPrefs(this.deps.store) });
        return { ok: true };
      }
      case 'cancel': {
        if (this.pendingDestination) {
          this.phonePlan = true;
          this.dropPendingDestination();
          return { ok: true };
        }
        if (s.name !== 'PLANNING' && s.name !== 'READY') return { ok: false, reason: 'notReady' };
        this.phonePlan = true;
        this.dispatch({ type: 'back', now: this.now() });
        return { ok: true };
      }
      case 'end': {
        if (!hasJourney(s.name)) return { ok: false, reason: 'notReady' };
        this.ui = { ...this.ui, page: 'journey' };
        this.dispatch({ type: 'menu', now: this.now(), itemID: 5 });
        this.go({ page: 'home' });
        return { ok: true };
      }
      case 'placesChanged':
        this.reloadPlaces();
        // S1 / S2 are rebuilt from the new lists; the cursor restarts at the top. The first-run
        // card is shown only until a place exists (hud-design S12): the first save moves it to S1.
        if (this.ui.page === 'firstRun' && hasAnyPlace(this.places, this.recents)) this.go({ page: 'home' });
        else if (this.ui.page === 'home' || this.ui.page === 'destinations' || this.ui.page === 'firstRun') this.go({});
        return { ok: true };
      case 'settingsChanged':
        // Language and compass are applied by glasses-main (setLang / the compass listener);
        // preferLift is read from the store at routeChosen.
        return { ok: true };
    }
  }

  /** The HUD language (phone Settings → glasses-main): applies to the next frame. */
  setLang(lang: Lang): void {
    if (lang === this.lang) return;
    this.lang = lang;
    this.deps.log(`lang=${lang}`);
    // Alert headers / descriptions come in the HUD language (/alerts?lang=): fetch them again.
    this.runner.alerts.refresh();
    this.runner.syncAlerts(this.deps.clock.now());
    this.renderLoop.request(true);
  }

  /** A phone-compass reading (F17 opt-in; runtime/compass wiring in glasses-main). */
  onCompass(headingDeg: number, accuracyDeg?: number): void {
    if (this.lifecycle.hasExited) return;
    this.dispatch({ type: 'compass', now: this.now(), headingDeg, ...(accuracyDeg !== undefined ? { accuracyDeg } : {}) });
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

  /**
   * gpsWait abandoned (HUD double-tap or phone Cancel): the destination is dropped without
   * planning, so no engine transition clears `phonePlan` — it is cleared here. A phone pick goes
   * back to S1 (it has no S2), a HUD pick to S2.
   */
  private dropPendingDestination(): void {
    const fromPhone = this.phonePlan;
    this.phonePlan = false;
    this.cancelGpsWait();
    this.go({ page: fromPhone ? 'home' : 'destinations' });
    // The phone's route preview leaves "Waiting for GPS" (no engine step publishes this).
    this.notifyJourney();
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
    if (this.lifecycle.hasExited) return;
    if (this.exitDialogOpen && isGesture(command)) {
      // Events keep arriving after shutDownPageContainer(1): the user cancelled the exit dialog,
      // and the host's image channel is suspect until a probe succeeds (hud-design §13).
      this.exitDialogOpen = false;
      this.deps.log('exit-dialog cancelled');
      this.deps.imageHealth?.suspect();
    }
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
          // hud-design S1: refresh the GPS and alert status in `info` (`Actualizando...`).
          this.refreshHomeInfo();
          this.go({ refreshing: true });
          setTimeout(() => this.ui.page === 'home' && this.go({ refreshing: false }), FEEDBACK_MS);
          return;
        }
        if (this.ui.page === 'journey' && !this.ui.overview && (this.state.name === 'WALK' || this.state.name === 'REROUTING')) {
          // S4: repeat the current instruction (engine `repeat`, navigation-engine §5.3).
          this.dispatch({ type: 'repeat', now: this.now() });
          return;
        }
        this.refreshStationRealtime();
        this.feedback();
        return;
      case 'menu':
        this.cancelPendingClick();
        this.onMenu(command.itemID);
        return;
      case 'foregroundEnter':
        // Also fires when the contextual menu opens: cancels a held click, tears nothing down,
        // never rebuilds (runtime/lifecycle.ts).
        if (this.cancelPendingClick()) this.deps.log('click cancelled by foregroundEnter');
        this.lifecycle.foregroundEnter();
        return;
      case 'foregroundExit':
        // Also fires when the menu closes: the journey is saved now; nothing is torn down.
        this.lifecycle.foregroundExit();
        return;
      case 'systemExit':
        this.lifecycle.systemExit(command.abnormal === true);
        return;
      default:
        return;
    }
  }

  /**
   * Long press on S1: the alerts poll (every v1 line) goes out now, and without a journey (no
   * location stream running) one fix is asked for the GPS line. Logged `home refresh`.
   */
  private refreshHomeInfo(): void {
    const now = this.deps.clock.now();
    this.deps.log('home refresh');
    this.runner.alerts.refresh();
    this.runner.syncAlerts(now);
    if (this.state.name !== 'IDLE') return;
    void this.deps.location.once().then((fix) => {
      if (fix && !this.lifecycle.hasExited) this.onFix(fix);
    });
  }

  /** Long press on S6 / S7 / S9: an immediate real-time refresh of the station shown (hud-design S6, S7, S9). */
  private refreshStationRealtime(): void {
    const s = this.state;
    if (this.ui.page !== 'journey' || this.ui.overview) return;
    if (s.name !== 'AT_STATION' && s.name !== 'WAITING' && s.name !== 'TRANSFER') return;
    const index = boardLegIndex(s);
    const leg = legAt(s, index);
    if (leg?.mode === 'SUBWAY') this.runner.run([{ type: 'refreshRealtime', key: realtimeKey(index, leg) }]);
  }

  private onSwipe(delta: number): void {
    if (this.ui.page === 'alertDetail') {
      // S12 alertDetail: swipes page through the alerts (wrapping, hud-design S12).
      const n = detailAlerts(this.state).length;
      const i = (this.ui.alertIndex ?? 0) + delta;
      this.ui = { ...this.ui, alertIndex: i };
      this.deps.log(`alert-detail i=${n ? (((i % n) + n) % n) + 1 : 0} n=${n}`);
      this.renderLoop.request(true);
      return;
    }
    const replan = this.ui.page === 'journey' ? this.state.replan : undefined;
    if (replan?.show && replan.status !== 'ready') {
      // The S3 re-plan loading card: no list to move, and the swipe must not leave the card.
      this.feedback();
      return;
    }
    if (this.ui.page === 'home' || this.ui.page === 'destinations' || (this.ui.page === 'journey' && (this.state.name === 'READY' || replan?.show))) {
      // The firmware moves the list highlight; track it for index-less clicks.
      this.cursor = Math.max(0, this.cursor + delta);
      return;
    }
    if (this.ui.page === 'journey' && this.ui.overview) {
      // S5t (text overview): nothing to zoom; the swipe gets the click feedback.
      if (!this.imagesShown()) {
        this.feedback();
        return;
      }
      // S5: swipe up = zoom in, down = zoom out (hud-design S5), at most one step per 2 s.
      const now = monotonicNow();
      const zoom = Math.max(0, Math.min(OVERVIEW_ZOOM_LEVELS - 1, (this.ui.overviewZoom ?? 0) - delta));
      if (zoom === (this.ui.overviewZoom ?? 0) || now - this.lastZoomAt < OVERVIEW_ZOOM_MS) {
        this.feedback();
        return;
      }
      // A zoom resends the 4 tiles: never above the global image cap (hud-design §12).
      const left = this.deps.imageSendsLeft?.() ?? Number.POSITIVE_INFINITY;
      if (left < OVERVIEW_NAMES.length) {
        this.deps.log(`overview zoom held reason=cap left=${left}`);
        this.feedback();
        return;
      }
      this.lastZoomAt = now;
      this.ui = { ...this.ui, overviewZoom: zoom };
      if (this.overviewOpen) this.overviewOpen.since = this.now();
      this.deps.log(`overview zoom=${zoom}`);
      // The new tiles take a moment (tile load + raster): the click feedback shows the swipe landed.
      this.feedback();
      return;
    }
    if (this.ui.page === 'journey' && isActive(this.state.name)) {
      // Swipes cycle the banner info cards (S4 hud-design: next / previous card), not a list.
      this.ui = { ...this.ui, card: this.ui.card + delta };
      this.deps.log(`card=${this.ui.card}`);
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
        else {
          // A HUD pick: its S3 double-tap returns to S2, whatever an abandoned phone plan left.
          this.phonePlan = false;
          this.selectDestination(entry.place);
        }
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
      case 'alertDetail':
        this.feedback();
        return;
      case 'journey':
        this.onJourneyClick(index);
        return;
    }
  }

  private onHomeItem(index: number): void {
    const items = hasJourney(this.state.name) ? ['resume', 'saved', 'recent', 'search', 'end'] : ['saved', 'recent', 'search'];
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
    if (s.replan?.show && hasJourney(s.name)) {
      // S3 re-plan list: switch to the highlighted option; the loading card only gives feedback.
      const options = s.replan.status === 'ready' ? (s.replan.itineraries ?? []) : [];
      const option = options[Math.min(index, options.length - 1)];
      if (option) this.dispatch({ type: 'routeChosen', now: this.now(), itineraryId: option.id, prefs: journeyPrefs(this.deps.store) });
      else this.feedback();
      return;
    }
    if (s.name === 'READY') {
      const option = s.options?.[Math.min(index, (s.options?.length ?? 1) - 1)];
      if (option) this.dispatch({ type: 'routeChosen', now: this.now(), itineraryId: option.id, prefs: journeyPrefs(this.deps.store) });
      return;
    }
    if (this.ui.overview) {
      this.go({ overview: false });
      return;
    }
    // After a suspension gap (non-cold PAUSED) the paused state's screen is up: its click applies
    // (the engine reconciles first, navigation-engine §18.3).
    const shown = s.name === 'PAUSED' && s.paused && !s.paused.cold ? s.paused.from : s.name;
    if (shown === 'WALK' || shown === 'REROUTING') {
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
      this.exitDialogOpen = true;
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
        // A destination picked on the phone has no S2 to return to (hud-design §8 note, §17).
        this.dropPendingDestination();
        return;
      case 'endConfirm':
      case 'alertDetail':
        this.go({ page: 'journey' });
        return;
      default:
        break;
    }
    const s = this.state;
    if (s.replan?.show && hasJourney(s.name)) {
      // S3 re-plan: double-tap keeps the current route (the engine closes the list).
      this.dispatch({ type: 'back', now: this.now() });
      return;
    }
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
        if (this.ui.page === 'journey' && (s.name === 'WALK' || s.name === 'REROUTING' || s.name === 'AT_STATION')) this.go({ overview: !this.ui.overview });
        else this.feedback();
        return;
      case 2: {
        // hud-design §10: on S4 the re-plan list replaces the walk reroute while a P2 banner ending
        // in `Menú: Recalcular` is up or re-plan options are on their way / ready; S6–S10 always re-plan.
        const b = activeBanner(this.banners);
        const recalc = !!b && b.priority === 2 && (b.msg.key === 'alert.serviceReroute' || b.msg.key === 'alert.otherRoute');
        const r = s.replan;
        const replan = recalc || r?.status === 'pending' || r?.status === 'ready';
        if (this.ui.overview) this.ui = { ...this.ui, overview: false };
        this.dispatch({ type: 'menu', now: this.now(), itemID: 2, ...(replan ? { replan: true as const } : {}) });
        return;
      }
      case 4: {
        // S12 alertDetail (hud-design S12): the alerts on the lines still ahead, severe first.
        if (!hasJourney(s.name)) {
          this.feedback();
          return;
        }
        const n = detailAlerts(s).length;
        this.deps.log(`alert-detail i=${n ? 1 : 0} n=${n}`);
        this.go({ page: 'alertDetail', alertIndex: 0, overview: false });
        this.alertDetailOpen = { alert: this.alertKey() };
        return;
      }
      case 5:
        if (hasJourney(s.name)) this.go({ page: 'endConfirm' });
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
      tmbDate: formatDataDate(DATA_DATES.tmb, this.lang),
      metroAlerts: activeAlertCount(this.state.serviceAlerts, this.deps.clock.now()),
      cfg: this.cfg,
    };
  }

  currentView(): HudScreenView {
    return buildView(this.state, this.viewContext());
  }

  /**
   * Text-only mode for this frame (hud-design §13). Starts a recovery probe when one is due and
   * allowed: S4/S6 with no P1–P4 banner up, so a probe flicker never hides an alert.
   */
  private textOnlyFor(view: HudScreenView): boolean {
    const health = this.deps.imageHealth;
    if (!health) return !this.deps.imagesHealthy();
    const banner = activeBanner(this.banners);
    const alertUp = banner !== null && banner.priority <= 4;
    health.maybeProbe((view.screen === 'walk' || view.screen === 'approach') && !alertUp);
    const textOnly = health.textOnly();
    const wait = health.probeInMs();
    // Wake up when the next probe falls due. A probe that is due but not allowed here arms no
    // timer (it would poll in a loop): the next screen change or banner change composes again.
    if (wait !== null && wait > 0 && !this.probeTimer && !this.lifecycle.hasExited) {
      this.probeTimer = setTimeout(() => {
        this.probeTimer = null;
        this.renderLoop.request(true);
      }, wait + 50);
    }
    return textOnly;
  }

  private async compose(): Promise<HudRenderState> {
    // The banner slot as it is drawn (HUD scenarios wait for a P2 / P6 before shooting).
    const b = activeBanner(this.banners);
    const bannerKey = b ? `${b.id} p=${b.priority}` : 'none';
    if (bannerKey !== this.bannerKey) {
      this.bannerKey = bannerKey;
      this.deps.log(`banner=${bannerKey}`);
    }
    let view = this.currentView();
    const textOnly = this.textOnlyFor(view);
    if (!textOnly && this.maps) view = this.maps.fill(view, this.state, this.ui.overviewZoom ?? 0);
    let state = renderScreen(view, this.lang, { textOnly, ...(this.deps.sprites ? { sprites: this.deps.sprites } : {}) });
    if (monotonicNow() < this.feedbackUntil) state = withFeedback(state);
    return state;
  }

  /** Dev: re-reads places after seeding. */
  reloadPlaces(): void {
    this.places = loadPlaces(this.deps.store);
    this.recents = loadRecents(this.deps.store);
  }
}

const DEPARTURE_BANNER = 'departure';
/** hud-design §11 P4-style answer when a re-plan the user waits for finds nothing. */
export const REPLAN_FAILED_MS = 5_000;
/** P6 service-alert banner (hud-design §11). */
export const SERVICE_MINOR_MS = 8_000;

/**
 * hud-design §11: `[!] L5: header · Menú: Recalcular` (P2, textColor 4, default 30 s) for a severe
 * alert on a line ahead; `[!] L3: header` (P6, 8 s, textColor 3 for warning, 2 for info) otherwise.
 * `lines`: the matching lines (comma list), else the alert's. The banner is one line (§11): a long
 * header is cut (`...`) so the `· Menú: Recalcular` action at the end always shows.
 */
export function serviceBanner(alert: ServiceAlert, lines: string, major: boolean, lang: Lang = 'es'): BannerItem {
  const names = (lines || alert.lines.join(',')).split(',').filter(Boolean).join(', ');
  const key = major ? 'alert.serviceReroute' : 'alert.service';
  const room = BANNER_TEXT_PX - getTextWidth(t(lang, key, { lines: names, header: '' }));
  const header = getTextWidth(alert.header) <= room || room <= getTextWidth('...') ? alert.header : pxTruncate(alert.header, room);
  if (major) return { id: `svc:${alert.id}`, priority: 2, msg: msg(key, { lines: names, header }), color: 4 };
  return { id: `svc:${alert.id}`, priority: 6, msg: msg(key, { lines: names, header }), color: alert.severity === 'warning' ? 3 : 2, durationMs: SERVICE_MINOR_MS };
}

/** Inner width of the banner slot (552 − 2 × 4 padding; hud-design §11: one line ≤ 544 px). */
const BANNER_TEXT_PX = 544;

/** S1 `info`: alerts active now (or open-started). */
export function activeAlertCount(alerts: readonly ServiceAlert[] | undefined, now: number): number {
  return (alerts ?? []).filter((a) => (a.activeFrom === null || a.activeFrom <= now) && (a.activeTo === null || a.activeTo >= now)).length;
}
const RESUMED_BANNER = 'resumed';
const ASSUMED_BANNER = 'assumed';
const ROUTE_BANNER = 'route';
const GPS_BANNER = 'gps';
const START_HINT_BANNER = 'startHint';
const REROUTE_WAIT_BANNER = 'rerouteWait';
export const REROUTE_WAIT_MS = 3_000;
export const REPEAT_BANNER_MS = 5_000;

/**
 * P4 walk banner key (hud-design S4 edge states, §11 P4) from the engine state: rerouting >
 * reroute failed > off route > turn around; none elsewhere.
 */
export function routeBannerKey(state: JourneyState): MessageKey | null {
  if (state.name === 'REROUTING') return 'walk.rerouting';
  if (state.name !== 'WALK') return null;
  if (state.reroute?.failedAt !== undefined) return 'walk.rerouteFailed';
  if (state.offRoute?.off) return 'walk.offRoute';
  if (state.walk?.turnAround) return 'walk.turnAround';
  return null;
}

/** The instruction a `repeat` alert re-shows: the step it names, else the arrival at the place. */
export function repeatMsg(state: JourneyState, alert: EngineAlert): Msg {
  const step = alert.legIndex !== undefined && alert.maneuverIndex !== undefined ? legAt(state, alert.legIndex)?.steps?.[alert.maneuverIndex] : undefined;
  const place = state.destination?.name || state.itinerary?.legs[state.itinerary.legs.length - 1]?.to.name || '';
  return maneuverMsg(step ?? { type: 'arrive' }, place);
}
const MISSED_BANNER = 'departureMissed';
const NEXT_TRAIN_BANNER = 'nextTrain';
/** hud-design §11 P3: `missed` shows 6 s, then the default card with the retargeted train. */
export const MISSED_BANNER_MS = 6_000;
export const NEXT_TRAIN_BANNER_MS = 5_000;

/**
 * P3 text for a departure status (hud-design §11): `Vas justo · tren en 3min`, `Corre para
 * llegar · [L5] en 1min`; a scheduled target carries `~` (testing T5); `missed` with no later
 * train known has no "next" part (T6). Null for `ok`.
 */
export function departureBannerMsg(status: DepartureStatus, target: { at: number; realtime: boolean }, now: number, badge?: string): Msg | null {
  const n = `${target.realtime ? '' : '~'}${Math.max(1, minutesUntil(target.at, now))}`;
  switch (status) {
    case 'only_just':
      return badge ? msg('alert.tightLine', { badge, n }) : msg('alert.tight', { n });
    case 'run':
      return badge ? msg('alert.runLine', { badge, n }) : msg('alert.run', { n });
    case 'missed':
      return msg('alert.missedNoNext');
    default:
      return null;
  }
}

/** `Lo pierdes · siguiente 22:14`; a scheduled / headway-estimated next train carries `~` (hud-design principle 7). */
export function missedBannerMsg(nextAt: number, realtime: boolean): Msg {
  return msg('alert.missed', { 'hh:mm': realtime ? { clock: nextAt } : `~${formatClock(nextAt)}` });
}

/** Banner for an engine `next_train` alert (menu item 3, hud-design §10). */
export function nextTrainBanner(data: Record<string, string | number>, now: number): BannerItem | null {
  const base = { id: NEXT_TRAIN_BANNER, priority: 3 as const, color: 4 as const, durationMs: NEXT_TRAIN_BANNER_MS };
  switch (data.outcome) {
    case 'retarget':
    case 'missed':
    case 'info': {
      const at = Number(data.at ?? 0);
      if (!at) return { ...base, msg: msg('alert.noNextKnown') };
      const n = `${Number(data.realtime ?? 0) ? '' : '~'}${minutesUntil(at, now)}`;
      return { ...base, msg: msg('alert.nextChosen', { badge: lineBadge(String(data.line ?? '')), 'hh:mm': { clock: at }, n }) };
    }
    case 'none':
      return { ...base, msg: msg('alert.noNextKnown') };
    case 'onTrain':
      return { ...base, msg: msg('alert.onTrain') };
    case 'noMetro':
      return { ...base, msg: msg('alert.noMoreMetro') };
    default:
      return null;
  }
}

/** A user gesture on the glasses (not a lifecycle event). */
function isGesture(command: HudCommand): boolean {
  switch (command.type) {
    case 'click':
    case 'doubleClick':
    case 'up':
    case 'down':
    case 'longPress':
    case 'menu':
      return true;
    default:
      return false;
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
