// Effect runner: executes the engine's effects (navigation-engine §1.3) against the providers
// and feeds the results back as engine events, stamped with the injected clock. /plan and /walk
// answers echo the effect's `requestId`, so the engine can drop late answers to old requests. Real-time and
// alert polls are scheduled on engine ticks (fake time), not on timers of their own. Which
// real-time polls run follows the engine state (runtime/pollers.ts); startRealtime /
// refreshRealtime only make a poll due at once (a new poll is due on creation; one in flight is
// left alone), stopRealtime re-syncs the set, fetchRealtimeOnce is a single fetch outside it.
//
// `persist` goes to the journey store (store/journey-store.ts: debounced save, or clear);
// `rearmLocation` restarts the location stream in its current mode (#28).
//
// Providers: the dev fixture client (fixtures=client / scenario=…) or, from slice 3, the Worker
// client. This module only sees the `Providers` interface (architecture §4).
import { errorCode, type Providers, type StationRef } from '../data/providers';
import { DEFAULT_CONFIG, type EngineConfig } from '../engine/config';
import type { Effect, EngineEvent, JourneyState, RealtimeStation } from '../engine/types';
import type { Clock } from './clock';
import type { LocationModeController } from './location-mode';
import { AlertsPoller, desiredAlertLines, RealtimePollers } from './pollers';

export interface RunnerDeps {
  providers: Providers;
  clock: Clock;
  dispatch(event: EngineEvent): void;
  location: LocationModeController;
  /** The journey store: `request` a debounced save, `clear` the saved journey. */
  persistence: { request(): void; clear(reason: string): void };
  getState(): JourneyState;
  /** S1 is on the glasses (IDLE polls every v1 line for its metro status). */
  onHome?(): boolean;
  /** The alerts source answered (true) or failed (false); changes only (phone "Alerts unavailable"). */
  onAlertsStatus?(ok: boolean): void;
  log(line: string): void;
  warn(line: string): void;
  config?: EngineConfig;
}

export function toStationRef(station: RealtimeStation): StationRef {
  return station.agency === 'FGC' ? { agency: 'FGC', stopId: station.code } : { agency: 'TMB', stationCode: station.code };
}

export class EffectRunner {
  readonly alerts: AlertsPoller;
  readonly pollers: RealtimePollers;
  private readonly cfg: EngineConfig;

  constructor(private readonly deps: RunnerDeps) {
    this.cfg = deps.config ?? DEFAULT_CONFIG;
    this.pollers = new RealtimePollers({
      fetch: (station) => deps.providers.realtime.arrivals(toStationRef(station)),
      dispatch: (event) => deps.dispatch(event),
      now: () => deps.clock.now(),
      warn: deps.warn,
      log: deps.log,
      errorCode,
    });
    this.alerts = new AlertsPoller({
      fetch: (lines) => deps.providers.alerts.alerts(lines),
      dispatch: (event) => deps.dispatch(event),
      now: () => deps.clock.now(),
      warn: deps.warn,
      log: deps.log,
      errorCode,
      everyMs: this.cfg.ALERTS_POLL_S * 1000,
      ...(deps.onAlertsStatus ? { onStatus: deps.onAlertsStatus } : {}),
    });
  }

  /** Alerts poll set from the state (and whether S1 is up); polls when due. */
  syncAlerts(now: number): void {
    this.alerts.sync(desiredAlertLines(this.deps.getState(), this.deps.onHome?.() ?? false), now);
  }

  run(effects: readonly Effect[]): void {
    for (const effect of effects) {
      this.deps.log(`effect=${effect.type}`);
      this.execute(effect);
    }
  }

  /** Called on every engine tick: fires the polls that are due. */
  onTick(now: number): void {
    this.pollers.sync(this.deps.getState(), now, this.cfg);
    this.syncAlerts(now);
  }

  stopAll(): void {
    this.pollers.stopAll();
    this.alerts.stop();
  }

  private execute(effect: Effect): void {
    const { deps } = this;
    switch (effect.type) {
      case 'fetchPlan':
        deps.providers.routing.plan({ from: effect.from, to: effect.to, time: effect.time, arriveBy: false }).then(
          (env) =>
            deps.dispatch({
              type: 'planResult',
              now: deps.clock.now(),
              requestId: effect.requestId,
              itineraries: env.data,
              // S3 credit (api-contract §2.13): Transitous when the fallback produced the plan.
              source: env.source === 'transitous' ? 'transitous' : env.source === 'merged' ? 'merged' : 'tmb-planner',
            }),
          (error) => {
            deps.warn(`plan failed code=${errorCode(error)}`);
            deps.dispatch({ type: 'planError', now: deps.clock.now(), requestId: effect.requestId, code: errorCode(error) });
          },
        );
        return;
      case 'fetchWalk':
        // Reroutes and initial legs alike; the engine drops answers to superseded requests.
        deps.providers.walk.walk(effect.from, effect.to).then(
          (env) => {
            deps.log(`walk result leg=${effect.legIndex} source=${env.source}${env.stale ? ' stale=1' : ''}${effect.reroute ? ' reroute=1' : ''}`);
            deps.dispatch({ type: 'walkResult', now: deps.clock.now(), requestId: effect.requestId, legIndex: effect.legIndex, route: env.data, source: env.source });
          },
          (error) => {
            deps.warn(`walk failed code=${errorCode(error)}${effect.reroute ? ' reroute=1' : ''}`);
            deps.dispatch({ type: 'walkError', now: deps.clock.now(), requestId: effect.requestId, code: errorCode(error) });
          },
        );
        return;
      case 'fetchStationData': {
        const id = effect.stationId;
        void Promise.allSettled([deps.providers.stations.exits(id), deps.providers.stations.transfers(id)]).then(([exits, transfers]) => {
          if (exits.status === 'rejected' && transfers.status === 'rejected') {
            deps.warn(`station data failed code=${errorCode(exits.reason)}`);
            return;
          }
          deps.dispatch({
            type: 'stationData',
            now: deps.clock.now(),
            stationId: id,
            ...(exits.status === 'fulfilled' ? { exits: exits.value.data } : {}),
            ...(transfers.status === 'fulfilled' ? { transfers: transfers.value.data } : {}),
          });
        });
        return;
      }
      case 'startRealtime':
      case 'refreshRealtime':
        this.pollers.sync(deps.getState(), deps.clock.now(), this.cfg);
        this.pollers.refresh(effect.key);
        this.pollers.sync(deps.getState(), deps.clock.now(), this.cfg);
        return;
      case 'stopRealtime':
        this.pollers.sync(deps.getState(), deps.clock.now(), this.cfg);
        return;
      case 'fetchRealtimeOnce':
        this.pollers.once(effect.key, effect.station);
        return;
      case 'pollAlerts':
        // The poll set follows the state (runtime/pollers.ts); a non-empty set polls now.
        if (effect.lines.length) this.alerts.refresh();
        this.syncAlerts(deps.clock.now());
        return;
      case 'setLocationMode':
        void deps.location.apply(effect.mode);
        return;
      case 'persist':
        if (effect.cleared) deps.persistence.clear(deps.getState().name === 'ARRIVED' ? 'arrived' : 'ended');
        else deps.persistence.request();
        return;
      case 'rearmLocation':
        void deps.location.rearm().then((ok) => deps.log(`location rearmed=${ok ? 1 : 0}`));
        return;
      case 'redrawMinimap':
        // Unused: map redraws are decided at compose time by runtime/map-frames.ts (slice 9).
        return;
    }
  }
}
