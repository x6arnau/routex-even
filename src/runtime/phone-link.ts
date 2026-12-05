// Glasses side of the phone link (architecture §2.1): wires the RoutexApp to store/phone-bus.ts.
// - Every engine step publishes a small snapshot (journeySnapshot): state, destination, READY
//   options, error, the search bias rounded to 3 decimals. The bus drops unchanged snapshots, so
//   the phone re-renders on changes only, not on ticks.
// - Phone commands go to app.handlePhone; `settingsChanged` re-applies the language and the
//   phone-compass opt-in (F17): the compass listener runs only while the setting is on.
// React-free and SDK-free (the HUD must work with the phone UI unmounted or the phone locked).
import { round6 } from '../../shared/geo';
import type { LatLon } from '../../shared/types';
import type { JourneyState } from '../engine/types';
import type { Lang } from '../i18n';
import type { CompassListener } from '../location/compass';
import type { JourneySnapshot, PhoneBus, PhoneCommand, PhoneCommandResult } from '../store/phone-bus';
import { readSettings, settingsLang } from '../store/settings';
import type { Store } from '../store/storage';

/** The phone's search bias: the last good fix rounded to 3 decimals (~100 m, privacy.md). */
export function searchBias(state: JourneyState): LatLon | undefined {
  const fix = state.gps.lastGood ?? state.gps.last;
  if (!fix) return undefined;
  return round6({ lat: Math.round(fix.lat * 1000) / 1000, lon: Math.round(fix.lon * 1000) / 1000 });
}

export function journeySnapshot(s: JourneyState, info: JourneyInfo): Omit<JourneySnapshot, 'rev' | 'glasses'> {
  return {
    state: s.name,
    destination: s.destination,
    options: s.name === 'READY' ? s.options : undefined,
    planSource: s.name === 'READY' ? s.planSource : undefined,
    planFetchedAt: s.name === 'READY' ? s.planFetchedAt : undefined,
    chosenId: s.itinerary?.id,
    error: s.name === 'IDLE' ? s.lastError : undefined,
    waitingForFix: info.waitingForFix || undefined,
    serviceAlerts: s.serviceAlerts?.length ? s.serviceAlerts : undefined,
    alertsUnavailable: info.alertsUnavailable || undefined,
    bias: searchBias(s),
  };
}

/** What the runtime adds to the engine state for the phone (RoutexApp `onJourney`). */
export interface JourneyInfo {
  waitingForFix: boolean;
  /** The last /alerts poll failed (F13). */
  alertsUnavailable?: boolean;
}

export interface PhoneLinkTarget {
  handlePhone(command: PhoneCommand): PhoneCommandResult;
  setLang(lang: Lang): void;
  onCompass(headingDeg: number, accuracyDeg?: number): void;
}

/** No compass reading this long after starting (iOS, permission not granted in this session) → `compassBlocked`. */
export const COMPASS_SILENT_MS = 3_000;

export interface PhoneLinkDeps {
  bus: PhoneBus;
  /** Timers for the compass silence check (tests inject fakes). */
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  store: Store;
  compass: CompassListener;
  /** The phone's language (navigator.language). */
  navigatorLanguage: () => string | undefined;
  log(line: string): void;
}

export class PhoneLink {
  private unhandle: (() => void) | null = null;
  private target: PhoneLinkTarget | null = null;
  private silenceTimer: unknown = null;
  private compassBlocked = false;

  constructor(private readonly deps: PhoneLinkDeps) {}

  /** The runtime started: commands are accepted from now on. */
  attach(target: PhoneLinkTarget): void {
    this.target = target;
    this.unhandle?.();
    this.unhandle = this.deps.bus.handle((command) => {
      const result = target.handlePhone(command);
      if (command.type === 'settingsChanged') this.applySettings();
      return result;
    });
    this.deps.bus.publish({ glasses: 'connected' });
    this.applySettings();
  }

  /** After every engine step (RoutexApp `onJourney`). */
  publish(state: JourneyState, info: JourneyInfo): void {
    this.deps.bus.publish(journeySnapshot(state, info));
  }

  /** The glasses session ended (SYSTEM_EXIT) or never started (no bridge). */
  detach(reason: 'exit' | 'unavailable'): void {
    this.unhandle?.();
    this.unhandle = null;
    this.target = null;
    this.stopCompass();
    this.deps.bus.publish({ glasses: 'unavailable' });
    this.deps.log(`phone link=${reason}`);
  }

  /** Language and compass from the settings (on attach and on every `settingsChanged`). */
  applySettings(): void {
    const target = this.target;
    if (!target) return;
    target.setLang(settingsLang(this.deps.store, this.deps.navigatorLanguage()));
    const want = readSettings(this.deps.store).compass;
    if (want && !this.deps.compass.running) {
      const started = this.deps.compass.start((deg, acc) => this.onReading(deg, acc));
      this.deps.log(`compass=${started ? 'on' : 'unavailable'}`);
      if (started && this.deps.compass.needsGesture) this.watchSilence();
    } else if (want && this.compassBlocked && this.deps.compass.needsGesture) {
      // "Re-enable compass" was tapped (permission asked in the tap): watch again.
      this.watchSilence();
    } else if (!want && this.deps.compass.running) {
      this.stopCompass();
    }
  }

  private onReading(deg: number, accuracyDeg?: number): void {
    this.cancelSilence();
    this.setBlocked(false);
    this.target?.onCompass(deg, accuracyDeg);
  }

  /** iOS: the motion grant does not survive a reload; silence after start means it must be asked again from a tap. */
  private watchSilence(): void {
    this.cancelSilence();
    const set = this.deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.silenceTimer = set(() => {
      this.silenceTimer = null;
      if (this.deps.compass.running) this.setBlocked(true);
    }, COMPASS_SILENT_MS);
  }

  private cancelSilence(): void {
    if (this.silenceTimer === null) return;
    const clear = this.deps.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
    clear(this.silenceTimer);
    this.silenceTimer = null;
  }

  private setBlocked(blocked: boolean): void {
    if (blocked === this.compassBlocked) return;
    this.compassBlocked = blocked;
    this.deps.log(`compass=${blocked ? 'blocked' : 'reading'}`);
    this.deps.bus.publish({ compassBlocked: blocked || undefined });
  }

  private stopCompass(): void {
    this.cancelSilence();
    this.setBlocked(false);
    if (!this.deps.compass.running) return;
    this.deps.compass.stop();
    this.deps.log('compass=off');
  }
}
