// SDK location wrapper (LocationSource): getAppLocation / startAppLocationUpdates /
// onAppLocationChanged / stopAppLocationUpdates, each in try/catch with its own timeout.
// The simulator does not implement the location API (getAppLocation throws, testing §4.0), and
// hardware may hang without a fix, so nothing here ever throws or waits forever.
import { AppLocationAccuracy, type AppLocation, type AppLocationOptions } from '@evenrealities/even_hub_sdk';
import type { Fix, LocationSource, LocationStartOptions } from './types';

/** The subset of EvenAppBridge used here (a fake implements it in tests). */
export interface LocationBridge {
  getAppLocation(options?: AppLocationOptions): Promise<AppLocation | null>;
  startAppLocationUpdates(options?: AppLocationOptions): Promise<boolean>;
  stopAppLocationUpdates(): Promise<boolean>;
  onAppLocationChanged(callback: (location: AppLocation) => void): () => void;
}

export const ONCE_TIMEOUT_MS = 8_000;
export const CALL_TIMEOUT_MS = 4_000;

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(fallback);
      },
    );
  });
}

function toFix(location: AppLocation | null | undefined): Fix | null {
  if (!location || !Number.isFinite(location.latitude) || !Number.isFinite(location.longitude)) return null;
  return { ...location };
}

export class SdkLocationSource implements LocationSource {
  readonly name = 'sdk';
  private readonly listeners = new Set<(fix: Fix) => void>();
  private unsubscribe: (() => void) | null = null;
  private running = false;

  constructor(
    private readonly bridge: LocationBridge,
    private readonly warn: (message: string) => void = () => {},
  ) {}

  async start(options: LocationStartOptions): Promise<boolean> {
    if (!this.unsubscribe) {
      try {
        this.unsubscribe = this.bridge.onAppLocationChanged((location) => {
          const fix = toFix(location);
          if (fix) for (const cb of this.listeners) cb(fix);
        });
      } catch (error) {
        this.warn(`location subscribe failed${error instanceof Error ? ` (${error.message})` : ''}`);
      }
    }
    const sdkOptions: AppLocationOptions = {
      accuracy: options.accuracy === 'high' ? AppLocationAccuracy.High : AppLocationAccuracy.Medium,
      intervalMs: options.intervalMs,
      distanceFilter: options.distanceFilterM,
    };
    let ok = false;
    try {
      ok = await withTimeout(this.bridge.startAppLocationUpdates(sdkOptions), CALL_TIMEOUT_MS, false);
    } catch (error) {
      this.warn(`location start failed${error instanceof Error ? ` (${error.message})` : ''}`);
    }
    this.running = ok;
    if (!ok) this.warn('location updates unavailable');
    return ok;
  }

  async stop(): Promise<void> {
    if (!this.running) return;
    this.running = false;
    try {
      await withTimeout(this.bridge.stopAppLocationUpdates(), CALL_TIMEOUT_MS, false);
    } catch {
      // ignore: the stream is gone either way
    }
  }

  async once(timeoutMs = ONCE_TIMEOUT_MS): Promise<Fix | null> {
    try {
      const location = await withTimeout(
        this.bridge.getAppLocation({ accuracy: AppLocationAccuracy.Medium, timeoutMs }),
        timeoutMs + 500,
        null,
      );
      return toFix(location);
    } catch (error) {
      this.warn(`getAppLocation failed${error instanceof Error ? ` (${error.message})` : ''}`);
      return null;
    }
  }

  onFix(callback: (fix: Fix) => void): () => void {
    this.listeners.add(callback);
    return () => this.listeners.delete(callback);
  }
}
