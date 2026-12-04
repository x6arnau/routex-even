// Effect runner: executes the engine's effects (navigation-engine §1.3) against the providers
// and feeds the results back as engine events, stamped with the injected clock. /plan and /walk
// answers echo the effect's `requestId`, so the engine can drop late answers to old requests. Real-time and
// alert polls are scheduled on engine ticks (fake time), not on timers of their own.
//
// Providers: the dev fixture client (fixtures=client / scenario=…) or, from slice 3, the Worker
// client. This module only sees the `Providers` interface (architecture §4).
import { errorCode, type Providers, type StationRef } from '../data/providers';
import { DEFAULT_CONFIG } from '../engine/config';
import type { Effect, EngineEvent, JourneyState, RealtimeStation } from '../engine/types';
import type { Store } from '../store/storage';
import type { Clock } from './clock';
import type { LocationModeController } from './location-mode';

export interface RunnerDeps {
  providers: Providers;
  clock: Clock;
  dispatch(event: EngineEvent): void;
  location: LocationModeController;
  store: Store;
  getState(): JourneyState;
  log(line: string): void;
  warn(line: string): void;
}

interface Poll {
  key: string;
  station: RealtimeStation;
  everyMs: number;
  nextAt: number;
  inFlight: boolean;
}

export function toStationRef(station: RealtimeStation): StationRef {
  return station.agency === 'FGC' ? { agency: 'FGC', stopId: station.code } : { agency: 'TMB', stationCode: station.code };
}

export class EffectRunner {
  private readonly polls = new Map<string, Poll>();
  private alerts: { lines: string[]; nextAt: number; inFlight: boolean } | null = null;

  constructor(private readonly deps: RunnerDeps) {}

  run(effects: readonly Effect[]): void {
    for (const effect of effects) {
      this.deps.log(`effect=${effect.type}`);
      this.execute(effect);
    }
  }

  /** Called on every engine tick: fires the polls that are due. */
  onTick(now: number): void {
    for (const poll of this.polls.values()) {
      if (!poll.inFlight && now >= poll.nextAt) this.pollRealtime(poll, now);
    }
    if (this.alerts && !this.alerts.inFlight && now >= this.alerts.nextAt) this.pollAlerts(now);
  }

  stopAll(): void {
    this.polls.clear();
    this.alerts = null;
  }

  private execute(effect: Effect): void {
    const { deps } = this;
    switch (effect.type) {
      case 'fetchPlan':
        deps.providers.routing.plan({ from: effect.from, to: effect.to, time: effect.time, arriveBy: false }).then(
          (env) => deps.dispatch({ type: 'planResult', now: deps.clock.now(), requestId: effect.requestId, itineraries: env.data }),
          (error) => {
            deps.warn(`plan failed code=${errorCode(error)}`);
            deps.dispatch({ type: 'planError', now: deps.clock.now(), requestId: effect.requestId, code: errorCode(error) });
          },
        );
        return;
      case 'fetchWalk':
        deps.providers.walk.walk(effect.from, effect.to).then(
          (env) => deps.dispatch({ type: 'walkResult', now: deps.clock.now(), requestId: effect.requestId, legIndex: effect.legIndex, route: env.data }),
          (error) => deps.dispatch({ type: 'walkError', now: deps.clock.now(), requestId: effect.requestId, code: errorCode(error) }),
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
      case 'startRealtime': {
        const poll: Poll = { key: effect.key, station: effect.station, everyMs: effect.everyS * 1000, nextAt: 0, inFlight: false };
        this.polls.set(effect.key, poll);
        this.pollRealtime(poll, deps.clock.now());
        return;
      }
      case 'stopRealtime':
        if (effect.key === undefined) this.polls.clear();
        else this.polls.delete(effect.key);
        return;
      case 'pollAlerts':
        if (effect.lines.length === 0) {
          this.alerts = null;
          return;
        }
        this.alerts = { lines: effect.lines, nextAt: 0, inFlight: false };
        this.pollAlerts(deps.clock.now());
        return;
      case 'setLocationMode':
        void deps.location.apply(effect.mode);
        return;
      case 'persist':
        if (effect.cleared) deps.store.remove('activeJourney');
        else deps.store.write('activeJourney', { savedAt: deps.clock.now(), journey: deps.getState() });
        return;
      case 'redrawMinimap':
        // Map rendering arrives in slice 9.
        return;
    }
  }

  private pollRealtime(poll: Poll, now: number): void {
    const { deps } = this;
    poll.inFlight = true;
    poll.nextAt = now + poll.everyMs;
    deps.providers.realtime.arrivals(toStationRef(poll.station)).then(
      (env) => {
        poll.inFlight = false;
        if (this.polls.get(poll.key) !== poll) return; // stopped meanwhile
        deps.dispatch({ type: 'arrivals', now: deps.clock.now(), key: poll.key, arrivals: env.data, ...(env.stale ? { stale: true } : {}) });
      },
      (error) => {
        poll.inFlight = false;
        if (this.polls.get(poll.key) !== poll) return;
        deps.warn(`realtime failed code=${errorCode(error)}`);
        deps.dispatch({ type: 'arrivalsError', now: deps.clock.now(), key: poll.key });
      },
    );
  }

  private pollAlerts(now: number): void {
    const { deps } = this;
    const job = this.alerts;
    if (!job) return;
    job.inFlight = true;
    job.nextAt = now + DEFAULT_CONFIG.ALERTS_POLL_S * 1000;
    deps.providers.alerts.alerts(job.lines).then(
      (env) => {
        job.inFlight = false;
        if (this.alerts === job) deps.dispatch({ type: 'alerts', now: deps.clock.now(), alerts: env.data });
      },
      () => {
        job.inFlight = false;
      },
    );
  }
}
