// Lifecycle (architecture §8; monorepo docs/background-lifecycle.md). The app must assume a cold
// start at any time (Android reclaims the WebView), so the journey is persisted eagerly
// (store/journey-store.ts) and these host events only add to that:
//
//   FOREGROUND_EXIT   hint only: the journey is saved synchronously; nothing is torn down (it also
//                     fires when the contextual menu closes).
//   FOREGROUND_ENTER  hint only: never a reset or a rebuild (it also fires when the menu opens, and
//                     a rebuild would close it). If the location stream looks dead (the journey
//                     expects fixes and none came for WATCHDOG_S) it is re-armed now rather than at
//                     the watchdog's next tick, and a frame is asked for (a text upgrade). The time
//                     since the last FOREGROUND_EXIT is only logged: a menu close (EXIT) followed by
//                     the next menu open (ENTER) looks just like an absence. Real-time polls follow
//                     the state; a real suspension shows up as a ticker gap (engine #28).
//   SYSTEM_EXIT /     the journey is saved synchronously, keep-alive off, ticker / polls / timers /
//   ABNORMAL_EXIT     location stopped, the host events unsubscribed.
//
// Location watchdog (architecture §8 "Location watchdog"): while the journey expects fixes and no
// fix arrived for WATCHDOG_S, the stream is restarted once and logged; the next restart waits
// twice as long (10 → 20 → 40 → 80 → 120 s cap). Only a fix that comes WATCHDOG_SETTLE_S or more
// after the last restart resets the back-off: WALK runs with a 5 m distance filter, so a user
// standing still (a red light) legitimately gets no fixes, and a restarted stream usually answers
// with one fix at once. Counting that fix as "alive" would restart the stream every 10 s for as
// long as the user stands still; with the settle rule the restarts back off instead (10, 20, 40…),
// and a stream that keeps delivering (the user walks again) resets it. FOREGROUND_ENTER re-arms
// only when the same back-off is due, and counts as a restart. It only runs where silence is
// not information: WALK / REROUTING, and AT_STATION while the last good fix is farther than
// UNDERGROUND_RADIUS_M from the door. Near the door, and in WAITING / ON_BOARD / TRANSFER /
// EXITING, silence is what the underground heuristic (navigation-engine §10.1) and the surfacing
// rule (#25) read, and a restart could replay a cached street fix that undoes them.
//
// Keep-alive: even-toolkit/keep-alive while a journey exists (active or PAUSED), off otherwise.
// Its activate() starts a near-silent WebAudio oscillator and takes a Web Lock; its deactivate()
// stops the audio but never releases the lock (the lock callback's promise never settles), so a
// second activation only queues behind the first lock. Harmless here (one name, one pending
// request per journey), but the wrapper never activates twice in a row.
//
// Times: the watchdog uses the injected clock (fake in dev: fixes come at fake-clock pace); the
// FOREGROUND absence uses real monotonic time. Logs never contain coordinates.
import { activateKeepAlive, deactivateKeepAlive } from 'even-toolkit/keep-alive';
import { DEFAULT_CONFIG, type EngineConfig } from '../engine/config';
import { haversineM } from '../engine/geo';
import { entrancePoint, hasJourney } from '../engine/journey';
import type { JourneyState } from '../engine/types';
import { monotonicNow } from './clock';

export const WATCHDOG_S = 10;
export const WATCHDOG_MAX_BACKOFF_S = 120;
/** A fix this soon after a restart is the restart's own answer: it does not reset the back-off. */
export const WATCHDOG_SETTLE_S = 5;
export const KEEP_ALIVE_LOCK = 'routex_journey';

export interface KeepAlive {
  activate(): void;
  deactivate(): void;
}

/** even-toolkit/keep-alive (silent WebAudio + Web Lock). */
export function toolkitKeepAlive(): KeepAlive {
  return {
    activate: () => activateKeepAlive(KEEP_ALIVE_LOCK),
    deactivate: () => deactivateKeepAlive(),
  };
}

export const noKeepAlive: KeepAlive = { activate: () => {}, deactivate: () => {} };

/** The journey state expects a steady stream of fixes, so silence means the stream died (see the header). */
export function expectsFixes(state: JourneyState, cfg: EngineConfig = DEFAULT_CONFIG): boolean {
  switch (state.name) {
    case 'WALK':
    case 'REROUTING':
      return true;
    case 'AT_STATION': {
      const door = entrancePoint(state);
      const lg = state.gps.lastGood;
      return !!door && !!lg && haversineM(lg, door) > cfg.UNDERGROUND_RADIUS_M;
    }
    default:
      return false;
  }
}

export interface LifecycleDeps {
  getState(): JourneyState;
  /** Synchronous journey save; true if a journey was written. */
  flush(reason: string): boolean;
  rearmLocation(): Promise<boolean>;
  /** The injected clock (fake in dev): the watchdog's time base. */
  now(): number;
  /** Asks for a frame (never forces a rebuild). */
  requestRender(): void;
  /** Stops the ticker, polls, timers and location; unsubscribes the host events. */
  shutdown(): void;
  keepAlive: KeepAlive;
  log(line: string): void;
  warn(line: string): void;
  realNow?: () => number;
  config?: EngineConfig;
}

export class Lifecycle {
  private keepAliveOn = false;
  private exited = false;
  private foregroundExitAt: number | null = null;
  private expecting = false;
  private expectSince = 0;
  private lastFixAt = Number.NEGATIVE_INFINITY;
  private lastRestartAt = Number.NEGATIVE_INFINITY;
  private restarts = 0;
  private readonly cfg: EngineConfig;
  private readonly realNow: () => number;

  constructor(private readonly deps: LifecycleDeps) {
    this.cfg = deps.config ?? DEFAULT_CONFIG;
    this.realNow = deps.realNow ?? monotonicNow;
  }

  get keepAliveActive(): boolean {
    return this.keepAliveOn;
  }

  get watchdogRestarts(): number {
    return this.restarts;
  }

  get hasExited(): boolean {
    return this.exited;
  }

  // ─────────────────────────── host events ───────────────────────────

  foregroundExit(): void {
    if (this.exited) return;
    this.foregroundExitAt = this.realNow();
    const saved = this.deps.flush('foregroundExit');
    this.deps.log(`lifecycle hint=foregroundExit saved=${saved ? 1 : 0}`);
  }

  foregroundEnter(): void {
    if (this.exited) return;
    const awayMs = this.foregroundExitAt === null ? 0 : this.realNow() - this.foregroundExitAt;
    this.foregroundExitAt = null;
    const state = this.deps.getState();
    const now = this.deps.now();
    const dead = expectsFixes(state, this.cfg) && now - this.quietSince(now) >= this.waitMs();
    this.deps.log(`lifecycle hint=foregroundEnter awayS=${Math.round(awayMs / 1000)} rearm=${dead ? 1 : 0}`);
    if (!dead) return;
    this.restart(now, 'foregroundEnter');
    this.deps.requestRender();
  }

  systemExit(abnormal = false): void {
    if (this.exited) return;
    this.exited = true;
    const saved = this.deps.flush(abnormal ? 'abnormalExit' : 'systemExit');
    this.setKeepAlive(false);
    this.deps.shutdown();
    this.deps.log(`lifecycle exit=${abnormal ? 'abnormal' : 'system'} saved=${saved ? 1 : 0}`);
  }

  // ─────────────────────────── engine side ───────────────────────────

  /** Any fix from the source (accepted or not): the stream is alive. */
  onFix(now: number): void {
    this.lastFixAt = now;
    // The first answer of a restarted stream does not prove it lives (see the header).
    if (now - this.lastRestartAt >= WATCHDOG_SETTLE_S * 1000) this.restarts = 0;
  }

  /** After every engine step: keep-alive follows the journey. */
  onState(state: JourneyState): void {
    if (this.exited) return;
    this.setKeepAlive(hasJourney(state.name));
  }

  /** Every engine tick: keep-alive and the location watchdog. */
  onTick(now: number): void {
    if (this.exited) return;
    const state = this.deps.getState();
    this.onState(state);
    this.watchdog(state, now);
  }

  /** Stops keep-alive without the exit bookkeeping (app.stop in tests). */
  stop(): void {
    this.setKeepAlive(false);
  }

  private watchdog(state: JourneyState, now: number): void {
    if (!expectsFixes(state, this.cfg)) {
      this.expecting = false;
      this.restarts = 0;
      return;
    }
    if (!this.expecting) {
      this.expecting = true;
      this.expectSince = now;
    }
    if (now - this.quietSince(now) < this.waitMs()) return;
    const quietS = Math.round((now - Math.max(this.expectSince, this.lastFixAt)) / 1000);
    this.deps.log(`location watchdog restart n=${this.restarts + 1} state=${state.name} quietS=${quietS}`);
    this.restart(now, 'watchdog');
  }

  /** When the current silence started: expecting fixes, the last fix or the last restart. */
  private quietSince(now: number): number {
    return Math.max(this.expecting ? this.expectSince : now, this.lastFixAt, this.lastRestartAt);
  }

  /** The current wait: WATCHDOG_S doubled per restart since the stream last proved alive, capped. */
  private waitMs(): number {
    return Math.min(WATCHDOG_MAX_BACKOFF_S, WATCHDOG_S * 2 ** this.restarts) * 1000;
  }

  private restart(now: number, by: 'watchdog' | 'foregroundEnter'): void {
    this.restarts++;
    this.lastRestartAt = now;
    void this.deps.rearmLocation().then(
      (ok) => {
        if (!ok) this.deps.warn(`location ${by}: stream not restarted`);
      },
      () => this.deps.warn(`location ${by}: restart failed`),
    );
  }

  private setKeepAlive(on: boolean): void {
    if (on === this.keepAliveOn) return;
    this.keepAliveOn = on;
    try {
      if (on) this.deps.keepAlive.activate();
      else this.deps.keepAlive.deactivate();
    } catch (error) {
      this.deps.warn(`keep-alive ${on ? 'activate' : 'deactivate'} failed${error instanceof Error ? ` (${error.message})` : ''}`);
    }
    this.deps.log(`keep-alive=${on ? 1 : 0}`);
  }
}
