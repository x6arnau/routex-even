// Engine location mode → LocationSource calls (navigation-engine §2.1, §17; architecture §8.1):
//   off      stream stopped
//   oneShot  stream stopped, one getAppLocation now
//   high     1 s interval, 5 m filter, high accuracy (WALK, EXITING)
//   station  1 s interval, no distance filter, high accuracy (AT_STATION: a phone standing still
//            above ground keeps reporting good fixes, so the §10.1 underground rule only sees
//            silence or degraded fixes once the user has gone down)
//   medium   5 s interval, medium accuracy (WAITING, ON_BOARD, TRANSFER: only to detect surfacing)
// `rearm()` restarts the stream in the current mode (suspension gap #28, the lifecycle watchdog):
// a WebView that was suspended may come back with the updates stopped.
// Every source call (apply, rearm, dispose) is serialized on one promise chain, and a queued call
// re-reads the mode when it runs: a rearm whose stop is still pending can never start a stream that
// End route (`off`), a mode change (`station` keeps distanceFilter 0) or SYSTEM_EXIT (`dispose`)
// has since replaced. A bridge stop/start can take up to 4 s (location.ts CALL_TIMEOUT_MS).
// Also derives the LocationContext a pull-based source (dev mock) needs from the engine state.
import { DEFAULT_CONFIG } from '../engine/config';
import { legAt } from '../engine/journey';
import type { Fix, JourneyState, LocationMode } from '../engine/types';
import type { LocationContext, LocationSource, LocationStartOptions } from '../location/types';

export const HIGH: LocationStartOptions = { accuracy: 'high', intervalMs: 1_000, distanceFilterM: 5 };
export const STATION: LocationStartOptions = { accuracy: 'high', intervalMs: 1_000, distanceFilterM: 0 };
export const MEDIUM: LocationStartOptions = {
  accuracy: 'medium',
  intervalMs: DEFAULT_CONFIG.LOCATION_UNDERGROUND_INTERVAL_S * 1000,
  distanceFilterM: 10,
};

export class LocationModeController {
  private mode: LocationMode | null = null;
  private disposed = false;
  /** Every source call runs after the previous one settled (see the header). */
  private chain: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly source: LocationSource,
    private readonly onOneShot: (fix: Fix | null) => void,
  ) {}

  get current(): LocationMode | null {
    return this.mode;
  }

  /**
   * Stop + start in the current stream mode. Resolves true only when the restarted stream is
   * running (`source.start` said so); false when no stream is supposed to run, the mode changed
   * while the stop was pending (the queued apply takes over), the controller was disposed, or the
   * host refused the start.
   */
  rearm(): Promise<boolean> {
    if (this.disposed) return Promise.resolve(false);
    return this.enqueue(async () => {
      const options = streamOptions(this.mode);
      if (!options || this.disposed) return false;
      await this.source.stop();
      // An apply() or dispose() called during the stop is queued behind this op: never start a
      // stream it no longer wants (End route → off, SYSTEM_EXIT, station's distanceFilter 0).
      if (this.disposed || streamOptions(this.mode) !== options) return false;
      return await this.source.start(options);
    });
  }

  apply(mode: LocationMode): Promise<void> {
    if (this.disposed || mode === this.mode) return Promise.resolve();
    this.mode = mode;
    return this.enqueue(async () => {
      // Superseded by a later apply() (queued behind this one) or disposed: skip.
      if (this.disposed || this.mode !== mode) return;
      switch (mode) {
        case 'off':
          await this.source.stop();
          return;
        case 'oneShot': {
          await this.source.stop();
          const fix = await this.source.once();
          if (!this.disposed) this.onOneShot(fix);
          return;
        }
        case 'high':
          await this.source.start(HIGH);
          return;
        case 'station':
          await this.source.start(STATION);
          return;
        case 'medium':
          await this.source.start(MEDIUM);
          return;
      }
    });
  }

  /** SYSTEM_EXIT / ABNORMAL_EXIT: stops the stream after any pending call; every later call is a no-op. */
  dispose(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    this.disposed = true;
    this.mode = 'off';
    return this.enqueue(() => this.source.stop());
  }

  private enqueue<T>(op: () => Promise<T>): Promise<T> {
    const run = this.chain.then(op);
    this.chain = run.catch(() => undefined);
    return run;
  }
}

/** Stream options of a mode (null: off / one-shot). */
export function streamOptions(mode: LocationMode | null): LocationStartOptions | null {
  switch (mode) {
    case 'high':
      return HIGH;
    case 'station':
      return STATION;
    case 'medium':
      return MEDIUM;
    default:
      return null;
  }
}

/** What the user is physically doing, for the mock GPS (route mode). PAUSED: what the resumed state does. */
export function locationContext(state: JourneyState): LocationContext {
  if (state.name === 'PAUSED' && state.paused) return locationContext({ ...state, name: state.paused.from, paused: undefined });
  const leg = legAt(state);
  const since = state.legStartedAt ?? state.now;
  switch (state.name) {
    case 'WALK':
    case 'REROUTING':
    case 'AT_STATION':
      return leg && leg.mode === 'WALK' ? { phase: 'walk', leg, since, key: `walk:${state.legIndex}:${since}` } : { phase: 'idle', since, key: 'idle' };
    case 'WAITING':
    case 'ON_BOARD':
    case 'TRANSFER':
      return { phase: 'underground', since, key: `under:${state.legIndex}` };
    case 'EXITING':
      return { phase: 'surfacing', since: state.exitingStartedAt ?? since, key: `surf:${state.legIndex}`, ...(leg ? { leg } : {}), ...(state.exit ? { at: state.exit.location } : {}) };
    default:
      return { phase: 'idle', since, key: 'idle' };
  }
}
