// Phone ↔ glasses link (architecture §2.1): an in-page bus, free of React and of the SDK.
// - The phone UI sends commands ("plan to this place", "start option 2", "places changed"…);
//   the glasses runtime (runtime/app.ts, wired by glasses-main.ts) handles them with the same
//   engine events the HUD gestures produce (destinationSelected, routeChosen, back, menu 5).
// - The runtime publishes a small journey snapshot (state, destination, options, error); the
//   phone renders it (useSyncExternalStore). The snapshot changes only when one of its fields
//   does, never on every tick.
// The glasses never depend on this bus: with the phone locked the journey runs on glasses / ring
// input alone (review rule). Nothing here is logged with coordinates.
import type { Itinerary, LatLon, Place, ServiceAlert } from '../../shared/types';
import type { JourneyStateName } from '../engine/types';

export type PhoneCommand =
  | { type: 'plan'; place: Place }
  | { type: 'choose'; itineraryId: string }
  /** Leave PLANNING / READY (the HUD's double-tap on S3). */
  | { type: 'cancel' }
  /** End the journey (menu item 5 "End route"; the phone asks for confirmation first). */
  | { type: 'end' }
  | { type: 'placesChanged' }
  | { type: 'settingsChanged' };

export type PhoneRejectReason = 'noGlasses' | 'busy' | 'notReady';
export type PhoneCommandResult = { ok: true } | { ok: false; reason: PhoneRejectReason };

export type GlassesLink = 'connecting' | 'connected' | 'unavailable';

export interface JourneySnapshot {
  glasses: GlassesLink;
  state: JourneyStateName | null;
  destination?: Place;
  /** READY options (≤ 3), best first. */
  options?: Itinerary[];
  planSource?: string;
  /** When the READY options were fetched (epoch ms, the injected clock): the credit's `upd. hh:mm`. */
  planFetchedAt?: number;
  /** The chosen itinerary's id once a route started. */
  chosenId?: string;
  /** Last planning error code (IDLE after a failed plan). */
  error?: string;
  /** The HUD waits for a GPS fix before planning (S12 gpsWait). */
  waitingForFix?: boolean;
  serviceAlerts?: ServiceAlert[];
  /** The last /alerts poll failed (F13: the route preview notes "Alerts unavailable"; no banner on the HUD). */
  alertsUnavailable?: boolean;
  /**
   * The compass setting is on but no reading arrived within COMPASS_SILENT_MS of starting, on a
   * platform that asks for the motion permission from a tap (iOS after a cold start): Settings
   * offers "Re-enable compass" (F17).
   */
  compassBlocked?: boolean;
  /** Search bias: the last good fix rounded to 3 decimals (~100 m, privacy.md); absent without a fix. */
  bias?: LatLon;
  /** Increments on every published change. */
  rev: number;
}

export interface PhoneBus {
  /** Phone → runtime. Without a runtime handler: `{ ok: false, reason: 'noGlasses' }`. */
  send(command: PhoneCommand): PhoneCommandResult;
  /** Runtime: installs the command handler; returns an uninstall function. */
  handle(handler: (command: PhoneCommand) => PhoneCommandResult): () => void;
  /** Runtime → phone: merges `patch` into the snapshot (a no-op when nothing changed). */
  publish(patch: Partial<Omit<JourneySnapshot, 'rev'>>): void;
  snapshot(): JourneySnapshot;
  subscribe(listener: () => void): () => void;
}

const SNAPSHOT_KEYS: ReadonlyArray<keyof Omit<JourneySnapshot, 'rev'>> = [
  'glasses', 'state', 'destination', 'options', 'planSource', 'planFetchedAt', 'chosenId', 'error', 'waitingForFix', 'serviceAlerts', 'alertsUnavailable', 'bias', 'compassBlocked',
];

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a && b && typeof a === 'object' && typeof b === 'object') return JSON.stringify(a) === JSON.stringify(b);
  return false;
}

export function createPhoneBus(): PhoneBus {
  let handler: ((command: PhoneCommand) => PhoneCommandResult) | null = null;
  let snap: JourneySnapshot = { glasses: 'connecting', state: null, rev: 0 };
  const listeners = new Set<() => void>();
  return {
    send(command) {
      if (!handler) return { ok: false, reason: 'noGlasses' };
      return handler(command);
    },
    handle(h) {
      handler = h;
      return () => {
        if (handler === h) handler = null;
      };
    },
    publish(patch) {
      let changed = false;
      const next: JourneySnapshot = { ...snap };
      for (const key of SNAPSHOT_KEYS) {
        if (!(key in patch)) continue;
        const value = patch[key];
        if (sameValue(snap[key], value)) continue;
        changed = true;
        if (value === undefined) delete next[key];
        else (next as unknown as Record<string, unknown>)[key] = value;
      }
      if (!changed) return;
      snap = { ...next, rev: snap.rev + 1 };
      for (const l of [...listeners]) l();
    },
    snapshot: () => snap,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** The page's bus (one phone UI, one glasses runtime per WebView). */
export const phoneBus: PhoneBus = createPhoneBus();
