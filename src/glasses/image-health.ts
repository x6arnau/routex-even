// Image channel health and recovery probes (hud-design §13, architecture §6.4). Pure: the time
// comes in as an argument, or from the injected `now` (real monotonic ms by default: the channel
// is a real-world thing, never the dev fake clock).
//
//   healthy ──3 failures in a row──▶ unhealthy ──probe due + allowed──▶ probing
//      ▲                                ▲  │                              │
//      └──────────── probe send ok ─────┼──┼──────────────────────────────┘
//                                       └──┴── probe send failed: wait × 2 (60 s → … → 10 min)
//
// A send slower than IMAGE_SLOW_MS counts as a failure (the session decides that). Probes run
// only where the runtime allows them (S4/S6 with no P1–P4 alert up), so a probe flicker never
// hides an alert. A probe that never got a result (the page changed first) times out back to
// unhealthy without doubling the wait. `ignore` (dev `imageHealth=ignore`) never leaves healthy;
// `forcedOff` (dev `images=off`) is text-only for good, with no probes.
//
// `suspect` (hud-design §13 second trigger): an input event after shutDownPageContainer(1) means
// the exit dialog was cancelled, and the host's image channel is then suspect. Text-only until a
// probe succeeds; the probe is due at once (the first S4/S6 frame), and a failed one waits the
// usual first wait (then doubles).

export const IMAGE_FAILURES_UNHEALTHY = 3;
export const PROBE_FIRST_MS = 60_000;
export const PROBE_MAX_MS = 600_000;
export const PROBE_TIMEOUT_MS = 15_000;

export type ImageHealthState =
  | { name: 'healthy'; failures: number }
  | { name: 'unhealthy'; nextProbeAt: number; waitMs: number }
  | { name: 'probing'; startedAt: number; waitMs: number }
  | { name: 'off' };

export interface ImageHealthOptions {
  ignore?: boolean;
  forcedOff?: boolean;
  /** First probe wait (dev `imageProbeS=`); doubles on every failed probe. */
  firstProbeMs?: number;
  log?: (line: string) => void;
  onChange?: (healthy: boolean) => void;
  now?: () => number;
}

const realNow = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

export class ImageHealth {
  private s: ImageHealthState;
  private readonly firstProbeMs: number;
  private readonly log: (line: string) => void;
  private readonly clock: () => number;

  constructor(private readonly options: ImageHealthOptions = {}) {
    this.firstProbeMs = options.firstProbeMs ?? PROBE_FIRST_MS;
    this.log = options.log ?? (() => undefined);
    this.clock = options.now ?? realNow;
    this.s = options.forcedOff ? { name: 'off' } : { name: 'healthy', failures: 0 };
  }

  get state(): ImageHealthState {
    return this.s;
  }

  /** Healthy or probing: image layouts may be used. */
  get healthy(): boolean {
    return this.s.name === 'healthy' || this.s.name === 'probing';
  }

  /** Text-only layouts (S4t / S5t) right now. */
  textOnly(now = this.clock()): boolean {
    this.expireProbe(now);
    return !this.healthy;
  }

  /** One image send finished (`ok` = accepted in time). */
  record(ok: boolean, now = this.clock()): void {
    const s = this.s;
    switch (s.name) {
      case 'off':
        return;
      case 'healthy':
        if (ok) {
          if (s.failures) this.s = { name: 'healthy', failures: 0 };
          return;
        }
        if (s.failures + 1 >= IMAGE_FAILURES_UNHEALTHY) {
          if (this.options.ignore) {
            this.log(`image channel failures=${s.failures + 1} (ignored by dev flag)`);
            this.s = { name: 'healthy', failures: 0 };
            return;
          }
          this.s = { name: 'unhealthy', nextProbeAt: now + this.firstProbeMs, waitMs: this.firstProbeMs };
          this.log('image channel healthy=false');
          this.log(`image probe inS=${Math.round(this.firstProbeMs / 1000)}`);
          this.options.onChange?.(false);
        } else {
          this.s = { name: 'healthy', failures: s.failures + 1 };
        }
        return;
      case 'probing':
        if (ok) {
          this.s = { name: 'healthy', failures: 0 };
          this.log('image probe ok');
          this.log('image channel healthy=true');
          this.options.onChange?.(true);
        } else {
          const waitMs = Math.min(PROBE_MAX_MS, s.waitMs * 2);
          this.s = { name: 'unhealthy', nextProbeAt: now + waitMs, waitMs };
          this.log(`image probe failed nextInS=${Math.round(waitMs / 1000)}`);
          this.options.onChange?.(false);
        }
        return;
      case 'unhealthy':
        // A straggler queued before the switch: only a probe decides recovery (one lucky send
        // must not flip the layout back and forth).
        return;
    }
  }

  /** The exit dialog was cancelled (hud-design §13): text-only until a probe succeeds. */
  suspect(now = this.clock()): void {
    const s = this.s;
    if (s.name === 'off' || s.name === 'unhealthy') return;
    if (this.options.ignore) {
      this.log('image channel suspect (ignored by dev flag)');
      return;
    }
    // waitMs is halved so that a failed probe waits firstProbeMs (the wait doubles on failure).
    this.s = { name: 'unhealthy', nextProbeAt: now, waitMs: this.firstProbeMs / 2 };
    this.log('image channel healthy=false reason=suspect');
    this.options.onChange?.(false);
  }

  /**
   * Starts a probe when one is due and `allowed` (S4/S6, no P1–P4 alert). Returns true when the
   * caller should now render the image layout (the arrow send is the probe).
   */
  maybeProbe(allowed: boolean, now = this.clock()): boolean {
    this.expireProbe(now);
    const s = this.s;
    if (s.name !== 'unhealthy' || !allowed || now < s.nextProbeAt) return false;
    this.s = { name: 'probing', startedAt: now, waitMs: s.waitMs };
    this.log(`image probe start waitS=${Math.round(s.waitMs / 1000)}`);
    return true;
  }

  /** Seconds until the next probe (null when none is pending). */
  probeInMs(now = this.clock()): number | null {
    return this.s.name === 'unhealthy' ? Math.max(0, this.s.nextProbeAt - now) : null;
  }

  private expireProbe(now: number): void {
    const s = this.s;
    if (s.name === 'probing' && now - s.startedAt > PROBE_TIMEOUT_MS) {
      this.s = { name: 'unhealthy', nextProbeAt: now + s.waitMs, waitMs: s.waitMs };
      this.log('image probe timeout');
    }
  }
}
