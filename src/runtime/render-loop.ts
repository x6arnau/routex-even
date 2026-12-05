// Render scheduling (architecture §6.3): coalescing and single-flight. A screen change renders
// at once; text-only changes render at most once per TEXT_INTERVAL_MS of real time. A request
// during a render marks the loop dirty and the newest state is rendered once the session queue
// is idle again (HudSession.render resolves on frame complete).
import type { HudRenderState } from '../glasses/types';
import { monotonicNow } from './clock';

export const TEXT_INTERVAL_MS = 1_000;

export interface RenderLoopDeps {
  /** Builds the newest render state (map frames are filled in, never awaited: map-frames.ts). */
  compose(): Promise<HudRenderState>;
  render(state: HudRenderState): Promise<void>;
  realNow?: () => number;
  textIntervalMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  onError?: (error: unknown) => void;
}

export function pageKey(state: HudRenderState): string {
  return `${state.screen}:${state.variant ?? ''}:${state.layout.key}`;
}

export class RenderLoop {
  private inFlight = false;
  private dirty = false;
  private dirtyUrgent = false;
  private lastKey: string | null = null;
  private lastRenderAt = Number.NEGATIVE_INFINITY;
  private timerPending = false;
  private stopped = false;
  private readonly realNow: () => number;

  constructor(private readonly deps: RenderLoopDeps) {
    this.realNow = deps.realNow ?? monotonicNow;
  }

  /** Asks for a frame. `urgent` skips the text throttle (gesture feedback, engine transitions). */
  request(urgent = false): void {
    if (this.stopped) return;
    if (this.inFlight) {
      this.dirty = true;
      this.dirtyUrgent ||= urgent;
      return;
    }
    void this.run(urgent);
  }

  /** SYSTEM_EXIT: the page is gone; no frame is sent again (a frame already in flight finishes). */
  stop(): void {
    this.stopped = true;
    this.dirty = false;
  }

  private async run(urgent: boolean): Promise<void> {
    this.inFlight = true;
    try {
      const state = await this.deps.compose();
      const key = pageKey(state);
      const wait = this.lastRenderAt + (this.deps.textIntervalMs ?? TEXT_INTERVAL_MS) - this.realNow();
      if (key === this.lastKey && !urgent && wait > 0) {
        this.scheduleLater(wait);
        return;
      }
      this.lastKey = key;
      this.lastRenderAt = this.realNow();
      await this.deps.render(state);
    } catch (error) {
      this.deps.onError?.(error);
    } finally {
      this.inFlight = false;
      if (this.dirty) {
        const urgentNext = this.dirtyUrgent;
        this.dirty = false;
        this.dirtyUrgent = false;
        this.request(urgentNext);
      }
    }
  }

  private scheduleLater(ms: number): void {
    if (this.timerPending) return;
    this.timerPending = true;
    const set = this.deps.setTimer ?? ((fn, delay) => setTimeout(fn, delay));
    set(() => {
      this.timerPending = false;
      this.request();
    }, Math.max(0, Math.ceil(ms)));
  }
}
