// Engine location mode → LocationSource calls (navigation-engine §2.1, §17; architecture §8.1):
//   off      stream stopped
//   oneShot  stream stopped, one getAppLocation now
//   high     1 s interval, 5 m filter, high accuracy (WALK, EXITING)
//   station  1 s interval, no distance filter, high accuracy (AT_STATION: a phone standing still
//            above ground keeps reporting good fixes, so the §10.1 underground rule only sees
//            silence or degraded fixes once the user has gone down)
//   medium   5 s interval, medium accuracy (WAITING, ON_BOARD, TRANSFER: only to detect surfacing)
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

  constructor(
    private readonly source: LocationSource,
    private readonly onOneShot: (fix: Fix | null) => void,
  ) {}

  get current(): LocationMode | null {
    return this.mode;
  }

  async apply(mode: LocationMode): Promise<void> {
    if (mode === this.mode) return;
    this.mode = mode;
    switch (mode) {
      case 'off':
        await this.source.stop();
        return;
      case 'oneShot':
        await this.source.stop();
        this.onOneShot(await this.source.once());
        return;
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
  }
}

/** What the user is physically doing, for the mock GPS (route mode). */
export function locationContext(state: JourneyState): LocationContext {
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
