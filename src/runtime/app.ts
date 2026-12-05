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
import type { Place } from '../../shared/types';
import type { Providers } from '../data/providers';
import { DEFAULT_CONFIG, type EngineConfig } from '../engine/config';
import { boardLegIndex, initialState, isActive, legAt, planOrigin, realtimeKey, step } from '../engine/journey';
import type { DepartureStatus, EngineAlert, EngineEvent, Fix, JourneyState } from '../engine/types';
import { activeBanner, clearBanner, createBannerQueue, pushBanner, tickBanners, toBannerView, type BannerItem, type BannerQueue } from '../glasses/banners';
import type { HudCommand } from '../glasses/input';
import { isMenuItemId } from '../glasses/menu';
import { renderScreen } from '../glasses/screens';
import { maneuverMsg } from '../glasses/screens/walk-family';
import type { HudRenderState, HudScreenView, RenderFlags } from '../glasses/types';
import { buildView, departCue, initialUi, isRootPage, withFeedback, type HudUi, type ViewContext } from '../glasses/view';
import { msg, type Lang, type MessageKey, type Msg } from '../i18n';
import { formatClock, lineBadge, minutesUntil } from '../i18n/format';
import type { LocationSource } from '../location/types';
import { addRecent, destinationEntries, hasAnyPlace, loadPlaces, loadRecents, type PlacesData } from '../store/places';
import { journeyPrefs } from '../store/settings';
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
  /** The P4 walk banner the engine state asks for (logged on change). */
  private routeKey: MessageKey | null = null;
  /** The P7 GPS banner shown on S4 (logged on change). */
  private gpsKey: MessageKey | null = null;
  /** The P7 start-of-leg hint without a heading is up (logged on change). */
  private startHint = false;
  /** The assumed-boarding undo window is open (S8 P5 banner wanted; logged on change). */
  private assumedOn = false;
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

  /** Dev checkpoint: replaces the engine and HUD state (the clock is frozen by the caller) and syncs the polls. */
  load(state: JourneyState, ui: Partial<HudUi>): void {
    if (this.bootTimer) clearTimeout(this.bootTimer);
    this.state = state;
    this.ui = { ...initialUi(), ...ui };
    this.banners = createBannerQueue();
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
    if (prev.name === 'EXITING' && result.state.name === 'WALK') {
      // #25 by a fix near the exit / walk leg, the click, or EXIT_TIMEOUT_S (HUD scenarios assert which).
      this.deps.log(`surfaced by=${event.type === 'fix' ? 'fix' : event.type === 'confirm' ? 'click' : event.type === 'tick' ? 'timeout' : event.type}`);
    }
    if (result.state.name !== prev.name) this.onTransition(prev, result.state);
    else if ((result.state.name === 'EXITING' && prev.exit?.id !== result.state.exit?.id) || (result.state.name === 'AT_STATION' && prev.entrance?.id !== result.state.entrance?.id)) {
      this.logStation(result.state); // the door was chosen when the station data arrived
    }
    this.runner.run(result.effects);
    for (const alert of result.alerts) this.onAlert(alert);
    this.syncDepartureBanner(prev);
    this.syncAssumedBanner();
    this.syncRouteBanner();
    this.syncGpsBanner();
    this.syncStartHint();
    // Ticks and fixes follow the ~1 s text cadence; transitions, alerts and data answers render now.
    const routine = event.type === 'tick' || event.type === 'fix';
    this.renderLoop.request(result.state.name !== prev.name || result.alerts.length > 0 || !routine);
  }

  private onTransition(prev: JourneyState, next: JourneyState): void {
    this.deps.log(`state=${next.name}`);
    this.logStation(next);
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
      case 'other_route':
        this.banners = pushBanner(this.banners, { id: 'otherRoute', priority: 2, msg: msg('alert.otherRoute'), color: 4 }, now);
        return;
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
    this.deps.location.pump?.(now, locationContext(this.state));
    const before = activeBanner(this.banners);
    this.banners = tickBanners(this.banners, now);
    // A banner the assumed-boarding one yielded to may just have ended: it comes back now.
    this.syncAssumedBanner();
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
    if (this.ui.page === 'home' || this.ui.page === 'destinations' || (this.ui.page === 'journey' && this.state.name === 'READY')) {
      // The firmware moves the list highlight; track it for index-less clicks.
      this.cursor = Math.max(0, this.cursor + delta);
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
      if (option) this.dispatch({ type: 'routeChosen', now: this.now(), itineraryId: option.id, prefs: journeyPrefs(this.deps.store) });
      return;
    }
    if (this.ui.overview) {
      this.go({ overview: false });
      return;
    }
    if (s.name === 'WALK' || s.name === 'REROUTING') {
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
        if (this.ui.page === 'journey' && (s.name === 'WALK' || s.name === 'REROUTING' || s.name === 'AT_STATION')) this.go({ overview: !this.ui.overview });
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

const DEPARTURE_BANNER = 'departure';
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
