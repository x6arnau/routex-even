// Active journey persistence (navigation-engine §18, architecture §7.1 / §7.4 / §8): key
// `routex.activeJourney`, schema version `v` (engine/resume.ts, shared with the engine's
// `restore`). Android can reclaim the WebView at any time (monorepo docs/background-lifecycle.md),
// so the journey is written eagerly:
//   - the engine's `persist` effect (every transition, leg / stop / target change, reroute result)
//     and any other meaningful change (target, ride anchor, chosen door, a confirm) → a save
//     debounced by SAVE_DEBOUNCE_MS of real time (several changes in a burst cost one write);
//   - walking progress alone at most every WALK_SAVE_INTERVAL_S of engine time;
//   - `flush()` writes synchronously, for FOREGROUND_EXIT and SYSTEM_EXIT / ABNORMAL_EXIT;
//   - `persist(cleared)` (ARRIVED, End route, a stale restore) removes the key at once.
// `load()` never throws: a missing key is `none`; unparsable JSON, another schema version or a
// value that fails validation is discarded (`corrupt`); a journey saved more than RESUME_MAX_AGE_H
// ago or already over is discarded (`expired`, S1 shows `Ruta terminada`).
// Logs never contain coordinates: `journey saved reason= state= leg=`, `journey cleared reason=`,
// `journey found state= ageS=`, `journey discarded reason=corrupt|expired detail=`.
import { DEFAULT_CONFIG, type EngineConfig } from '../engine/config';
import { hasJourney } from '../engine/journey';
import { parseSavedJourney, savedStateName, staleReason, toSavedJourney, type SavedJourney, type StaleReason } from '../engine/resume';
import type { JourneyState } from '../engine/types';
import type { Store } from './storage';

export const SAVE_DEBOUNCE_MS = 500;
export const WALK_SAVE_INTERVAL_S = 10;

export type JourneyLoad =
  | { kind: 'none' }
  | { kind: 'ok'; saved: SavedJourney }
  | { kind: 'corrupt'; reason: string }
  | { kind: 'expired'; reason: StaleReason };

export interface JourneyStoreDeps {
  store: Store;
  getState(): JourneyState;
  /** The injected clock (fake in dev): `savedAt` and the expiry. */
  now(): number;
  log(line: string): void;
  config?: EngineConfig;
  debounceMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

/** What makes a save worth it (§18.2), without the walking progress (throttled separately). */
export function journeySignature(s: JourneyState): string {
  const r = s.ride;
  const t = s.target;
  return JSON.stringify([
    s.name,
    s.paused?.from,
    s.legIndex,
    s.legStartedAt,
    s.transferStartedAt,
    s.exitingStartedAt,
    t ? [t.legIndex, t.at, t.locked] : null,
    r ? [r.legIndex, r.t0, r.deltaMs, r.boarded, r.getOffFired, r.getReadyFired, r.resumeCheck === true] : null,
    s.entrance?.id ?? null,
    s.exit?.id ?? null,
    s.alightAssumed === true,
    s.waitingBy ?? null,
    s.reroute ? [s.reroute.count, s.reroute.failures] : null,
    Object.keys(s.announced).length,
    s.egressWalk?.applied === true,
    (s.itinerary?.legs ?? []).map((l) => `${l.geometry.length}:${l.steps?.length ?? 0}`).join(','),
    Object.keys(s.stations).length,
  ]);
}

export class JourneyStore {
  private timer: unknown = null;
  private lastSig: string | null = null;
  private lastWalkM: number | null = null;
  private lastWalkSaveAt = Number.NEGATIVE_INFINITY;
  private lastLogged = '';
  private readonly cfg: EngineConfig;

  constructor(private readonly deps: JourneyStoreDeps) {
    this.cfg = deps.config ?? DEFAULT_CONFIG;
  }

  /** Reads the saved journey (boot, §18.3); discards what cannot or must not be resumed. */
  load(): JourneyLoad {
    const { store, log } = this.deps;
    const raw = store.readRaw('activeJourney');
    if (raw === null) return { kind: 'none' };
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      return this.discardCorrupt('json');
    }
    const parsed = parseSavedJourney(value);
    if (!parsed.ok) return this.discardCorrupt(parsed.reason);
    const now = this.deps.now();
    const stale = staleReason(parsed.saved, now, this.cfg);
    if (stale) {
      store.remove('activeJourney');
      log(`journey discarded reason=expired detail=${stale} ageMin=${Math.round((now - parsed.saved.savedAt) / 60_000)}`);
      return { kind: 'expired', reason: stale };
    }
    log(`journey found state=${parsed.saved.journey.name} leg=${parsed.saved.journey.legIndex} ageS=${Math.round((now - parsed.saved.savedAt) / 1000)}`);
    return { kind: 'ok', saved: parsed.saved };
  }

  private discardCorrupt(reason: string): JourneyLoad {
    this.deps.store.remove('activeJourney');
    // Not an error: an unreadable leftover is dropped and the app starts on S1 (testing J7).
    this.deps.log(`journey discarded reason=corrupt detail=${reason.replace(/\s+/g, '_')}`);
    return { kind: 'corrupt', reason };
  }

  /** After every engine step: saves on a meaningful change, walking progress at most every 10 s. */
  observe(state: JourneyState): void {
    if (!hasJourney(state.name)) {
      this.lastSig = null;
      this.lastWalkM = null;
      return;
    }
    const sig = journeySignature(state);
    if (sig !== this.lastSig) {
      this.request();
      return;
    }
    const m = state.walk?.progressM ?? null;
    if (m !== null && m !== this.lastWalkM && state.now - this.lastWalkSaveAt >= WALK_SAVE_INTERVAL_S * 1000) this.request();
  }

  /** A save soon (the engine's `persist` effect, a change): one write per burst. */
  request(): void {
    if (this.timer !== null) return;
    const set = this.deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.timer = set(() => {
      this.timer = null;
      this.write('change', false);
    }, this.deps.debounceMs ?? SAVE_DEBOUNCE_MS);
  }

  /** Writes now, synchronously (FOREGROUND_EXIT, SYSTEM_EXIT / ABNORMAL_EXIT). True if a journey was saved. */
  flush(reason: string): boolean {
    this.cancel();
    return this.write(reason, true);
  }

  /** Removes the saved journey (ARRIVED, End route, stale restore). */
  clear(reason: string): void {
    this.cancel();
    this.deps.store.remove('activeJourney');
    this.lastSig = null;
    this.lastWalkM = null;
    this.lastLogged = '';
    this.deps.log(`journey cleared reason=${reason}`);
  }

  /** Drops a pending debounced save (tests, shutdown after a flush). */
  dispose(): void {
    this.cancel();
  }

  get pending(): boolean {
    return this.timer !== null;
  }

  private cancel(): void {
    if (this.timer === null) return;
    const clear = this.deps.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
    clear(this.timer);
    this.timer = null;
  }

  private write(reason: string, always: boolean): boolean {
    const state = this.deps.getState();
    if (!hasJourney(state.name)) {
      // Ended meanwhile (the clear already ran): never resurrect it.
      this.deps.store.remove('activeJourney');
      return false;
    }
    const ok = this.deps.store.write('activeJourney', toSavedJourney(state, this.deps.now()));
    this.lastSig = journeySignature(state);
    this.lastWalkM = state.walk?.progressM ?? null;
    this.lastWalkSaveAt = state.now;
    const what = `${savedStateName(state)}:${state.legIndex}`;
    if (always || what !== this.lastLogged || !ok) {
      this.lastLogged = what;
      this.deps.log(`journey saved reason=${reason} state=${savedStateName(state)} leg=${state.legIndex}${ok ? '' : ' failed=1'}`);
    }
    return ok;
  }
}
