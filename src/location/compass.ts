// Phone compass (F17, ADR-004, navigation-engine §6): opt-in only. The heading priority is GPS
// course while walking, then this compass, then north-up (engine/heading.ts decides; it only
// receives `compass` events while the user enabled the setting).
// - Permission: iOS (WKWebView) needs `DeviceOrientationEvent.requestPermission()` from a user
//   gesture, so the phone Settings switch calls `requestCompassPermission()` in its tap handler.
//   Android / desktop WebViews have no prompt: the API simply exists (or not). The grant does not
//   survive a WebView reload, so after a cold start with the setting on the listener may receive
//   nothing: `needsGesture` tells runtime/phone-link.ts to watch for silence and flag it to the
//   phone (Settings then offers a "Re-enable" tap that asks again).
// - Readings: iOS `webkitCompassHeading` (degrees from north, clockwise; accuracy in
//   `webkitCompassAccuracy`), else an absolute `alpha` (`deviceorientationabsolute`, or
//   `deviceorientation` with `absolute: true`) as `360 − alpha`. Relative alphas are ignored
//   (no north reference). Throttled to COMPASS_MIN_INTERVAL_MS.
// Readings stay on the phone (privacy.md): never logged, never sent anywhere.

export const COMPASS_MIN_INTERVAL_MS = 250;

export type CompassPermission = 'granted' | 'denied' | 'unsupported';

interface OrientationCtor {
  requestPermission?: () => Promise<'granted' | 'denied' | 'default'>;
}

interface CompassEvent {
  alpha: number | null;
  absolute?: boolean;
  webkitCompassHeading?: number;
  webkitCompassAccuracy?: number;
}

function orientationCtor(): OrientationCtor | null {
  const g = globalThis as { DeviceOrientationEvent?: OrientationCtor };
  return g.DeviceOrientationEvent ?? null;
}

/** Asks for the motion/orientation permission where the platform has one (call it from a tap). */
export async function requestCompassPermission(): Promise<CompassPermission> {
  const ctor = orientationCtor();
  if (!ctor || typeof window === 'undefined') return 'unsupported';
  if (typeof ctor.requestPermission !== 'function') return 'granted';
  try {
    return (await ctor.requestPermission()) === 'granted' ? 'granted' : 'denied';
  } catch {
    // Called outside a user gesture, or the WebView refused: treat as denied.
    return 'denied';
  }
}

/** Heading in [0, 360) from an orientation event, or null when it has no north reference. */
export function compassHeading(e: CompassEvent, absoluteEvent: boolean): { deg: number; accuracyDeg?: number } | null {
  if (typeof e.webkitCompassHeading === 'number' && Number.isFinite(e.webkitCompassHeading)) {
    const acc = e.webkitCompassAccuracy;
    return { deg: ((e.webkitCompassHeading % 360) + 360) % 360, ...(typeof acc === 'number' && acc >= 0 ? { accuracyDeg: acc } : {}) };
  }
  if (e.alpha === null || !Number.isFinite(e.alpha)) return null;
  if (!absoluteEvent && e.absolute !== true) return null;
  return { deg: (((360 - e.alpha) % 360) + 360) % 360 };
}

export interface CompassListener {
  start(onReading: (deg: number, accuracyDeg?: number) => void): boolean;
  stop(): void;
  readonly running: boolean;
  /** The platform gates readings behind a permission asked from a tap (iOS `requestPermission`). */
  readonly needsGesture?: boolean;
}

/** True where `DeviceOrientationEvent.requestPermission` exists (iOS WKWebView). */
export function compassNeedsGesture(): boolean {
  return typeof orientationCtor()?.requestPermission === 'function';
}

/** DeviceOrientation listener (window events); `now` is real time, for the throttle only. */
export function createPhoneCompass(now: () => number = () => performance.now()): CompassListener {
  let handler: ((e: Event) => void) | null = null;
  let eventName: string | null = null;
  return {
    get running() {
      return handler !== null;
    },
    get needsGesture() {
      return compassNeedsGesture();
    },
    start(onReading) {
      if (handler || typeof window === 'undefined' || !orientationCtor()) return false;
      const absolute = 'ondeviceorientationabsolute' in window;
      eventName = absolute ? 'deviceorientationabsolute' : 'deviceorientation';
      let last = Number.NEGATIVE_INFINITY;
      handler = (event) => {
        const t = now();
        if (t - last < COMPASS_MIN_INTERVAL_MS) return;
        const reading = compassHeading(event as unknown as CompassEvent, absolute);
        if (!reading) return;
        last = t;
        onReading(reading.deg, reading.accuracyDeg);
      };
      window.addEventListener(eventName, handler);
      return true;
    },
    stop() {
      if (handler && eventName) window.removeEventListener(eventName, handler);
      handler = null;
      eventName = null;
    },
  };
}
