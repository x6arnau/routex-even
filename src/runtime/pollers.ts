// Real-time pollers (navigation-engine §9.3, §11.2, §17; architecture §5.4). The set of polls is
// derived from the engine state on every tick, so polling can never outlive the journey state it
// serves. It follows the state, not the screen: while S1 or the S5 overview is shown the journey
// keeps running, and WAITING needs its poll to follow delays and detect the departure (#18).
//
//   AT_STATION (S6), WAITING (S7), TRANSFER (S9)  the boarding station of the SUBWAY leg, every
//                                                 REALTIME_POLL_S (20 s), REALTIME_POLL_FAST_S
//                                                 (15 s) when the target train is < 3 min away
//   ON_BOARD (S8)                                 the next station ahead, every ONBOARD_POLL_S (60 s)
//   anything else (WALK, PAUSED, IDLE, ARRIVED…)  nothing
//
// One request in flight per key; answers for a key that is no longer wanted are dropped; the
// envelope's `stale` flag is passed to the engine. `once` is the one user-initiated fetch outside
// the set (menu Next train on S4 / S10). Time is the injected clock (fake in dev).
import { V1_LINE_NAMES } from '../../shared/lines';
import type { ApiEnvelope, Arrival, Itinerary, ServiceAlert } from '../../shared/types';
import { subwayLegsAhead } from '../engine/alerts';
import type { EngineConfig } from '../engine/config';
import { hasJourney, legAgency, legAt, realtimeCode, realtimeKey, realtimeStation } from '../engine/journey';
import { rideEstimate, rideOffsets, rideStops } from '../engine/timing';
import type { EngineEvent, JourneyState, RealtimeStation } from '../engine/types';

export interface PollPlan {
  key: string;
  station: RealtimeStation;
  everyMs: number;
}

/** Key of the on-board poll of stop `k` of leg `legIndex`. */
export function onboardKey(legIndex: number, k: number): string {
  return `onboard:${legIndex}:${k}`;
}

/** The polls the state wants right now (see the header). */
export function desiredPolls(state: JourneyState, now: number, cfg: EngineConfig): PollPlan[] {
  const subwayIndex = state.name === 'AT_STATION' ? state.legIndex + 1 : state.name === 'WAITING' || state.name === 'TRANSFER' ? state.legIndex : -1;
  if (subwayIndex >= 0) {
    const leg = legAt(state, subwayIndex);
    if (!leg || leg.mode !== 'SUBWAY') return [];
    const target = state.target?.legIndex === subwayIndex ? state.target : undefined;
    const fast = target !== undefined && target.at - now < cfg.REALTIME_FAST_WITHIN_S * 1000;
    return [{ key: realtimeKey(subwayIndex, leg), station: realtimeStation(leg), everyMs: (fast ? cfg.REALTIME_POLL_FAST_S : cfg.REALTIME_POLL_S) * 1000 }];
  }
  if (state.name === 'ON_BOARD' && state.ride) {
    const leg = legAt(state);
    if (!leg || leg.mode !== 'SUBWAY') return [];
    const est = rideEstimate(state.ride, rideOffsets(leg), now, cfg);
    if (est.atAlight) return [];
    const k = est.nextIndex;
    const stop = rideStops(leg)[k];
    if (!stop?.realtimeId) return [];
    const agency = legAgency(leg);
    return [
      {
        key: onboardKey(state.legIndex, k),
        station: { agency, code: realtimeCode(stop, agency), ...(stop.stationId ? { stationId: stop.stationId } : {}) },
        everyMs: cfg.ONBOARD_POLL_S * 1000,
      },
    ];
  }
  return [];
}

export interface PollerDeps {
  fetch(station: RealtimeStation): Promise<ApiEnvelope<Arrival[]>>;
  dispatch(event: EngineEvent): void;
  now(): number;
  warn(line: string): void;
  log?(line: string): void;
  /** Error code of a failed fetch, for the warn line. */
  errorCode?(error: unknown): string;
}

interface Poll {
  plan: PollPlan;
  /** Last request start (0 = never). */
  lastAt: number;
  nextAt: number;
  inFlight: boolean;
}

export class RealtimePollers {
  private readonly polls = new Map<string, Poll>();
  private readonly onceInFlight = new Set<string>();

  constructor(private readonly deps: PollerDeps) {}

  /** Reconciles the poll set with the state and fires every poll that is due. */
  sync(state: JourneyState, now: number, cfg: EngineConfig): void {
    const wanted = desiredPolls(state, now, cfg);
    const keys = new Set(wanted.map((p) => p.key));
    for (const key of [...this.polls.keys()]) if (!keys.has(key)) this.polls.delete(key);
    for (const plan of wanted) {
      const poll = this.polls.get(plan.key);
      if (!poll) {
        this.polls.set(plan.key, { plan, lastAt: 0, nextAt: now, inFlight: false });
        continue;
      }
      if (plan.everyMs !== poll.plan.everyMs && poll.lastAt > 0) poll.nextAt = poll.lastAt + plan.everyMs;
      poll.plan = plan;
    }
    for (const poll of this.polls.values()) if (!poll.inFlight && now >= poll.nextAt) this.fire(poll, now);
  }

  /**
   * Makes `key` due at once (menu Next train, long press, a new start); applied at the next sync.
   * A poll already in flight (e.g. created and fired by the sync just before) is left alone: its
   * answer is the fresh data, and resetting it would fire a second request right after.
   */
  refresh(key: string): void {
    const poll = this.polls.get(key);
    if (poll && !poll.inFlight) poll.nextAt = 0;
  }

  /**
   * One fetch of `key` outside the poll set; its answer always reaches the engine. Skipped while a
   * poll or another one-shot for that key is in flight (that answer is on its way).
   */
  once(key: string, station: RealtimeStation): void {
    if (this.polls.get(key)?.inFlight || this.onceInFlight.has(key)) return;
    const { deps } = this;
    this.onceInFlight.add(key);
    deps.fetch(station).then(
      (env) => {
        this.onceInFlight.delete(key);
        deps.log?.(`realtime fetch key=${key} once=1 n=${env.data.length} realtime=${env.data.filter((a) => a.realtime).length}${env.stale ? ' stale=1' : ''}`);
        deps.dispatch({ type: 'arrivals', now: deps.now(), key, arrivals: env.data, ...(env.stale ? { stale: true } : {}) });
      },
      (error: unknown) => {
        this.onceInFlight.delete(key);
        deps.warn(`realtime failed code=${deps.errorCode?.(error) ?? 'INTERNAL'}`);
        deps.dispatch({ type: 'arrivalsError', now: deps.now(), key });
      },
    );
  }

  stopAll(): void {
    this.polls.clear();
  }

  /** Active poll keys and cadences (tests, logs). */
  active(): Array<{ key: string; everyMs: number; inFlight: boolean }> {
    return [...this.polls.values()].map((p) => ({ key: p.plan.key, everyMs: p.plan.everyMs, inFlight: p.inFlight }));
  }

  private fire(poll: Poll, now: number): void {
    const { deps } = this;
    poll.inFlight = true;
    poll.lastAt = now;
    poll.nextAt = now + poll.plan.everyMs;
    const key = poll.plan.key;
    deps.fetch(poll.plan.station).then(
      (env) => {
        poll.inFlight = false;
        if (this.polls.get(key) !== poll) return; // no longer wanted
        const realtime = env.data.filter((a) => a.realtime).length;
        deps.log?.(`realtime fetch key=${key} n=${env.data.length} realtime=${realtime}${env.stale ? ' stale=1' : ''}`);
        deps.dispatch({ type: 'arrivals', now: deps.now(), key, arrivals: env.data, ...(env.stale ? { stale: true } : {}) });
      },
      (error: unknown) => {
        poll.inFlight = false;
        if (this.polls.get(key) !== poll) return;
        deps.warn(`realtime failed code=${deps.errorCode?.(error) ?? 'INTERNAL'}`);
        deps.dispatch({ type: 'arrivalsError', now: deps.now(), key });
      },
    );
  }
}

// ─────────────────────────── Service alerts (navigation-engine §16, §17) ───────────────────────────
//
// One /alerts poll every ALERTS_POLL_S (60 s, the Worker TTL) for the lines the state asks about:
//   READY (S3)                       the lines of every option
//   a journey (active, PAUSED)       the lines of the SUBWAY legs still ahead, plus those of ready
//                                    re-plan options (S3 re-plan flags)
//   S1 on the glasses (IDLE, or a    every v1 line (S1 `info`: `Metro: normal` / `[!] n avisos metro`);
//   journey under `▶ Continuar`)     the client then leaves `lines` out (= every v1 line, §8.1)
//   anything else (PLANNING, …)      nothing
// A different line set polls at once; `refresh` (engine `pollAlerts`) makes the next sync poll
// now. One request in flight; an answer for a line set no longer wanted is dropped. The answer is
// the engine `alerts` event (it dedupes and announces, #33); a failure keeps the last list and is
// reported through `onStatus` (phone: "Alerts unavailable", F13).

/** The lines whose alerts the state wants (see above). */
export function desiredAlertLines(state: JourneyState, onHome: boolean): string[] {
  const set = new Set<string>();
  const add = (its: readonly Itinerary[] | undefined) => {
    for (const it of its ?? []) for (const leg of it.legs) if (leg.mode === 'SUBWAY' && leg.line) set.add(leg.line);
  };
  if (state.name === 'READY') add(state.options);
  else if (hasJourney(state.name)) {
    for (const x of subwayLegsAhead(state)) set.add(x.leg.line as string);
    if (state.replan?.status === 'ready') add(state.replan.itineraries);
  }
  // S1 `info` counts the alerts of every v1 line, with or without a journey (hud-design S1).
  if (onHome && (state.name === 'IDLE' || hasJourney(state.name))) for (const l of V1_LINE_NAMES) set.add(l);
  return [...set].sort();
}

export interface AlertsPollerDeps {
  fetch(lines: string[]): Promise<ApiEnvelope<ServiceAlert[]>>;
  dispatch(event: EngineEvent): void;
  now(): number;
  warn(line: string): void;
  log?(line: string): void;
  errorCode?(error: unknown): string;
  /** true after an answer, false after a failure (changes only). */
  onStatus?(ok: boolean): void;
  everyMs?: number;
}

export class AlertsPoller {
  private key = '';
  private lines: string[] = [];
  private nextAt = 0;
  private inFlight = false;
  private ok: boolean | null = null;

  constructor(private readonly deps: AlertsPollerDeps) {}

  /** Follows the wanted line set and polls when due. */
  sync(lines: readonly string[], now: number): void {
    const key = lines.join(',');
    if (key !== this.key) {
      this.key = key;
      this.lines = [...lines];
      this.nextAt = now;
    }
    if (!key || this.inFlight || now < this.nextAt) return;
    this.fire(now);
  }

  /** The next sync polls at once (engine `pollAlerts`). */
  refresh(): void {
    this.nextAt = 0;
  }

  stop(): void {
    this.key = '';
    this.lines = [];
  }

  /** Lines polled now (tests, logs). */
  get active(): string[] {
    return [...this.lines];
  }

  private status(ok: boolean): void {
    if (this.ok === ok) return;
    this.ok = ok;
    this.deps.onStatus?.(ok);
  }

  private fire(now: number): void {
    const { deps } = this;
    const key = this.key;
    this.inFlight = true;
    this.nextAt = now + (deps.everyMs ?? 60_000);
    deps.fetch(this.lines).then(
      (env) => {
        this.inFlight = false;
        this.status(true);
        if (key !== this.key) return; // no longer wanted
        deps.log?.(`alerts fetch lines=${key} n=${env.data.length}${env.stale ? ' stale=1' : ''}`);
        deps.dispatch({ type: 'alerts', now: deps.now(), alerts: env.data, fetchedAt: env.fetchedAt });
      },
      (error: unknown) => {
        this.inFlight = false;
        this.status(false);
        deps.warn(`alerts failed code=${deps.errorCode?.(error) ?? 'INTERNAL'}`);
      },
    );
  }
}
