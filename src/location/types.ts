// LocationSource: one interface for the SDK stream (location.ts) and the dev mock (dev/…/mock-gps),
// so the runtime and the engine cannot tell them apart (architecture §11.1).
import type { LatLon, Leg } from '../../shared/types';
import type { Fix } from '../engine/types';

export type { Fix };

export interface LocationStartOptions {
  accuracy: 'high' | 'medium';
  intervalMs: number;
  distanceFilterM: number;
}

/** What the journey is doing, for pull-based sources (the mock walks the active walk leg). */
export interface LocationContext {
  /** idle: no journey; walk: on `leg`; underground: no sky; surfacing: leaving a station onto `leg`. */
  phase: 'idle' | 'walk' | 'underground' | 'surfacing';
  leg?: Leg;
  /** When this phase started on this leg (fake-clock ms). */
  since: number;
  /** Stable id of the leg/phase, so a new leg restarts the walk. */
  key: string;
  /** surfacing: where the user comes up (the chosen exit), else the leg start. */
  at?: LatLon;
}

export interface LocationSource {
  readonly name: string;
  /** Starts the stream; resolves false when the host refused or failed. */
  start(options: LocationStartOptions): Promise<boolean>;
  stop(): Promise<void>;
  /** One fix, or null on failure / timeout. Never throws. */
  once(timeoutMs?: number): Promise<Fix | null>;
  /** Subscribes to fixes; returns the unsubscribe function. */
  onFix(callback: (fix: Fix) => void): () => void;
  /** Pull-based sources only (dev mock): emit the fixes due at `now`. Called once per engine tick. */
  pump?(now: number, context: LocationContext): void;
}
