// HudSession: the only module that calls display APIs (architecture §6, hud-design §12).
//
// - One serial queue for every bridge call, priority rebuild > text upgrade > image. Never two
//   calls in flight.
// - createStartUpPageContainer exactly once (the first render); if it fails (hot reload: a page
//   already exists) the same page is sent with rebuildPageContainer.
// - A rebuild happens when the page signature changes (layout, list items or menu). Every
//   rebuild re-sends menuObject when the page has a menu; omitting it clears the menu. A render
//   is compared against the newest page requested (queued rebuild > rebuild in flight > active),
//   so a render during a rebuild never re-rebuilds the same page nor diffs into the wrong one.
// - Same page: textContainerUpgrade only for texts (or text colours) that changed.
// - Images: latest frame wins per container, FNV-1a dedupe, a generation counter drops frames
//   queued for an older page, 350 ms pause before the first image after a (re)build, one retry
//   after 120 ms on sendFailed. Health and recovery probes live in image-health.ts: 3 consecutive
//   failures (or sends slower than 3 s) → imageChannelHealthy = false (S4t / S5t); a probe send
//   that succeeds restores it. `imagePriority` puts named containers first (S5: the user's tile).
// - Global cap (hud-design §12): at most IMAGE_CAP_PER_MIN image sends in any 60 s window.
//   At the cap the queued frames are held (latest wins per container, texts and rebuilds still
//   go) and the queue wakes when the window frees a slot; `imageSendsLeft` lets the runtime refuse
//   work that would not fit (S5 zoom). Logs `image cap held pending=<n> inMs=<n>` once per hold.
// - Logs `image container=<name> ok=<0|1> ms=<n>` per image send (no content, no coordinates).
// - Logs `screen=<id>[:variant] gen=<n>` on a screen change and
//   `frame-complete gen=<n> images=<ok>/<total>` once the queue drains after a rebuild.
import {
  CreateStartUpPageContainer,
  ImageRawDataUpdate,
  ImageRawDataUpdateResult,
  RebuildPageContainer,
  StartUpPageCreateResult,
  TextContainerUpgrade,
} from '@evenrealities/even_hub_sdk';
import { ImageHealth } from './image-health';
import { rlog, rwarn } from './log';
import { pageSignature, sendableText, toSdkPage } from './page';
import type { HudRenderState, TextColor } from './types';
import { TEXT_BYTES_CREATE, TEXT_BYTES_UPGRADE, utf8Bytes } from './utils';

/** The subset of EvenAppBridge the session uses (a fake implements it in tests). */
export interface BridgeLike {
  createStartUpPageContainer(container: CreateStartUpPageContainer): Promise<StartUpPageCreateResult>;
  rebuildPageContainer(container: RebuildPageContainer): Promise<boolean>;
  textContainerUpgrade(container: TextContainerUpgrade): Promise<boolean>;
  updateImageRawData(data: ImageRawDataUpdate): Promise<ImageRawDataUpdateResult>;
}

export interface HudSessionOptions {
  /** Dev flag `imageHealth=ignore`: keep the image lane alive whatever the results. */
  ignoreImageHealth?: boolean;
  onImageHealthChange?: (healthy: boolean) => void;
  /** Shared health state machine (the runtime starts probes on it); default: a private one. */
  health?: ImageHealth;
  log?: (line: string) => void;
  warn?: (line: string) => void;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Wakes the queue when the image cap frees a slot (tests: a fake). */
  setTimer?: (fn: () => void, ms: number) => unknown;
}

export const FIRST_IMAGE_DELAY_MS = 350;
export const IMAGE_RETRY_MS = 120;
export { IMAGE_FAILURES_UNHEALTHY } from './image-health';
/** Send times kept for the adaptive map cadence (hud-design §12 rule 6). */
const SEND_STATS = 5;
export const IMAGE_SLOW_MS = 3_000;
/** Global image cap (hud-design §12): sends per IMAGE_CAP_WINDOW_MS. */
export const IMAGE_CAP_PER_MIN = 30;
export const IMAGE_CAP_WINDOW_MS = 60_000;

interface TextJob {
  content: string;
  color?: TextColor;
}

interface ImageJob {
  gen: number;
  bytes: number[];
  hash: number;
}

/** FNV-1a over the frame bytes. */
export function fnv1a(bytes: readonly number[]): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    hash ^= bytes[i] & 0xff;
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function label(state: HudRenderState): string {
  return state.variant ? `${state.screen}:${state.variant}` : state.screen;
}

export class HudSession {
  private created = false;
  private activeSig: string | null = null;
  private active: HudRenderState | null = null;
  private gen = 0;
  private imagePauseUntil = 0;
  private lastLabel: string | null = null;

  private readonly sentTexts = new Map<string, string>();
  private readonly sentColors = new Map<string, TextColor | undefined>();
  private readonly sentImages = new Map<string, number>();

  private pendingLayout: HudRenderState | null = null;
  /** The page whose create/rebuild is in flight (the glasses still show `active`). */
  private applyingSig: string | null = null;
  /** Newest content for the in-flight page; diffed in right after the rebuild succeeds. */
  private applyingLatest: HudRenderState | null = null;
  private readonly pendingTexts = new Map<string, TextJob>();
  private readonly pendingImages = new Map<string, ImageJob>();

  private running = false;
  private idle: Promise<void> = Promise.resolve();
  private resolveIdle: (() => void) | null = null;

  private frame = { gen: 0, ok: 0, total: 0, logged: true };
  private readonly health: ImageHealth;
  private readonly sendMs: number[] = [];
  /** Start times of the image bridge calls in the cap window (oldest first). */
  private readonly sendTimes: number[] = [];
  private capTimer = false;

  private readonly log: (line: string) => void;
  private readonly warn: (line: string) => void;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;

  constructor(
    private readonly bridge: BridgeLike,
    options: HudSessionOptions = {},
  ) {
    this.log = options.log ?? rlog;
    this.warn = options.warn ?? ((line) => rwarn(line));
    this.now = options.now ?? (() => Date.now());
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.health =
      options.health ??
      new ImageHealth({
        ignore: options.ignoreImageHealth,
        log: this.log,
        onChange: (healthy) => options.onImageHealthChange?.(healthy),
      });
  }

  get generation(): number {
    return this.gen;
  }

  get imageChannelHealthy(): boolean {
    return this.health.healthy;
  }

  /** Median of the last image send times (ms), null before the first send. */
  get medianImageSendMs(): number | null {
    if (!this.sendMs.length) return null;
    const sorted = [...this.sendMs].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
  }

  /** Image sends still allowed in the current cap window (hud-design §12: 30/min). */
  imageSendsLeft(): number {
    this.pruneSends(this.now());
    return Math.max(0, IMAGE_CAP_PER_MIN - this.sendTimes.length);
  }

  private pruneSends(now: number): void {
    while (this.sendTimes.length && now - this.sendTimes[0] >= IMAGE_CAP_WINDOW_MS) this.sendTimes.shift();
  }

  /** ms until the cap allows one more send (0 = now). */
  private capWaitMs(now: number): number {
    this.pruneSends(now);
    if (this.sendTimes.length < IMAGE_CAP_PER_MIN) return 0;
    return Math.max(1, this.sendTimes[0] + IMAGE_CAP_WINDOW_MS - now);
  }

  /** At the cap: the pending frames stay queued (latest wins) and the queue wakes when a slot frees. */
  private holdForCap(waitMs: number): void {
    if (this.capTimer) return;
    this.capTimer = true;
    this.log(`image cap held pending=${this.pendingImages.size} inMs=${Math.round(waitMs)}`);
    this.setTimer(() => {
      this.capTimer = false;
      this.kick();
    }, waitMs);
  }

  /** The state the glasses show (after the last successful create/rebuild + upgrades). */
  get activeState(): HudRenderState | null {
    return this.active;
  }

  /** Queues `state`; resolves when the queue is idle again. Safe to call without awaiting. */
  render(state: HudRenderState): Promise<void> {
    const sig = pageSignature(state);
    // Compare against the newest page the glasses will show: the queued rebuild, else the one
    // in flight, else the active page. Comparing against `activeSig` alone during a rebuild
    // would send a duplicate rebuild (same page) or diff texts into the wrong page (going back).
    const target = this.pendingLayout
      ? pageSignature(this.pendingLayout)
      : (this.applyingSig ?? this.activeSig);
    if (sig === target) {
      if (this.pendingLayout) {
        // Same page still waiting to be built: the newest content rides along with it.
        this.pendingLayout = state;
      } else if (this.applyingSig !== null) {
        // Same page as the one being built: diff it in once the rebuild lands.
        this.applyingLatest = state;
      } else {
        this.diffInto(state);
      }
    } else if (this.pendingLayout && sig === this.applyingSig) {
      // Back to the page in flight before the queued one was built: drop the queued rebuild.
      this.pendingLayout = null;
      this.applyingLatest = state;
      this.pendingTexts.clear();
      this.pendingImages.clear();
    } else if (this.pendingLayout && this.applyingSig === null && sig === this.activeSig) {
      // Back to the page on the glasses before the queued rebuild started: cancel it.
      this.pendingLayout = null;
      this.pendingTexts.clear();
      this.pendingImages.clear();
      this.diffInto(state);
    } else {
      // New page (including the page being left while its replacement is in flight):
      // everything queued for any other page is obsolete.
      this.pendingLayout = state;
      this.applyingLatest = null;
      this.pendingTexts.clear();
      this.pendingImages.clear();
    }
    this.kick();
    return this.whenIdle();
  }

  whenIdle(): Promise<void> {
    return this.running ? this.idle : Promise.resolve();
  }

  // ─────────────────────────── queue ───────────────────────────

  private diffInto(state: HudRenderState): void {
    this.active = state;
    const name = label(state);
    if (name !== this.lastLabel) {
      this.lastLabel = name;
      this.log(`screen=${name} gen=${this.gen}`);
    }
    for (const d of state.layout.text) {
      const content = sendableText(state.textContents[d.containerName], TEXT_BYTES_UPGRADE);
      const color = state.textColors?.[d.containerName] ?? d.textColor;
      if (this.sentTexts.get(d.containerName) === content && this.sentColors.get(d.containerName) === color) {
        this.pendingTexts.delete(d.containerName);
      } else {
        this.pendingTexts.set(d.containerName, { content, color });
      }
    }
    this.queueImages(state);
  }

  private queueImages(state: HudRenderState): void {
    const first = state.imagePriority ?? [];
    const rank = (name: string) => (first.includes(name) ? first.indexOf(name) : first.length);
    const ordered = [...state.layout.image].sort((a, b) => rank(a.containerName) - rank(b.containerName));
    for (const d of ordered) {
      const bytes = state.images[d.containerName];
      if (!bytes || bytes.length === 0) continue;
      const hash = fnv1a(bytes);
      if (this.sentImages.get(d.containerName) === hash) {
        this.pendingImages.delete(d.containerName);
      } else {
        this.pendingImages.set(d.containerName, { gen: this.gen, bytes, hash });
      }
    }
  }

  private kick(): void {
    if (this.running) return;
    this.running = true;
    this.idle = new Promise<void>((resolve) => {
      this.resolveIdle = resolve;
    });
    void this.loop();
  }

  private async loop(): Promise<void> {
    try {
      for (;;) {
        if (this.pendingLayout) {
          const state = this.pendingLayout;
          this.pendingLayout = null;
          this.applyingSig = pageSignature(state);
          this.applyingLatest = null;
          let ok = false;
          try {
            ok = await this.applyLayout(state);
          } finally {
            const latest = this.applyingLatest;
            this.applyingSig = null;
            this.applyingLatest = null;
            // A render for this same page arrived mid-flight: apply its content now (or, if the
            // rebuild failed, try the newest state once more). A queued page change wins.
            if (latest && !this.pendingLayout) {
              if (ok) this.diffInto(latest);
              else this.pendingLayout = latest;
            }
          }
          continue;
        }
        const textEntry = this.pendingTexts.entries().next();
        if (!textEntry.done) {
          const [name, job] = textEntry.value;
          this.pendingTexts.delete(name);
          await this.sendText(name, job);
          continue;
        }
        const imageEntry = this.pendingImages.entries().next();
        if (!imageEntry.done) {
          const [name, job] = imageEntry.value;
          if (job.gen !== this.gen || !this.active?.layout.image.some((d) => d.containerName === name)) {
            this.pendingImages.delete(name);
            continue;
          }
          const wait = this.imagePauseUntil - this.now();
          if (wait > 0) {
            // Re-check the queue afterwards: a rebuild or text may have arrived meanwhile.
            await this.sleep(wait);
            continue;
          }
          const capWait = this.capWaitMs(this.now());
          if (capWait > 0) {
            // Never sleep here: texts and rebuilds keep flowing while images wait for the window.
            this.holdForCap(capWait);
            break;
          }
          this.pendingImages.delete(name);
          await this.sendImage(name, job);
          continue;
        }
        break;
      }
    } finally {
      this.running = false;
      // Images held by the cap: the frame completes when they go.
      if (this.active && !this.frame.logged && this.frame.gen === this.gen && this.pendingImages.size === 0) {
        this.frame.logged = true;
        this.log(`frame-complete gen=${this.gen} images=${this.frame.ok}/${this.frame.total}`);
      }
      const resolve = this.resolveIdle;
      this.resolveIdle = null;
      resolve?.();
    }
  }

  // ─────────────────────────── bridge calls ───────────────────────────

  /** Creates or rebuilds the page; returns whether the glasses now show it. */
  private async applyLayout(state: HudRenderState): Promise<boolean> {
    const page = toSdkPage(state);
    let ok = false;
    if (!this.created) {
      this.created = true;
      try {
        const result = await this.bridge.createStartUpPageContainer(new CreateStartUpPageContainer(page));
        ok = result === StartUpPageCreateResult.success;
        if (!ok) this.warn(`startup create result=${String(result)}; falling back to rebuild`);
      } catch (error) {
        this.warn(`startup create threw; falling back to rebuild${error instanceof Error ? ` (${error.message})` : ''}`);
      }
    }
    if (!ok) {
      try {
        ok = await this.bridge.rebuildPageContainer(new RebuildPageContainer(page));
      } catch (error) {
        this.warn(`rebuild threw${error instanceof Error ? ` (${error.message})` : ''}`);
        ok = false;
      }
    }
    if (!ok) {
      this.warn(`rebuild failed screen=${label(state)}`);
      this.activeSig = null;
      this.active = null;
      return false;
    }

    this.gen += 1;
    this.activeSig = pageSignature(state);
    this.active = state;
    this.imagePauseUntil = this.now() + FIRST_IMAGE_DELAY_MS;
    this.sentTexts.clear();
    this.sentColors.clear();
    this.sentImages.clear();
    for (const d of state.layout.text) {
      this.sentTexts.set(d.containerName, sendableText(state.textContents[d.containerName], TEXT_BYTES_CREATE));
      this.sentColors.set(d.containerName, state.textColors?.[d.containerName] ?? d.textColor);
    }
    this.frame = { gen: this.gen, ok: 0, total: 0, logged: false };
    this.lastLabel = label(state);
    this.log(`screen=${this.lastLabel} gen=${this.gen}`);
    // Texts longer than the create limit get their full content with an upgrade.
    for (const d of state.layout.text) {
      const full = sendableText(state.textContents[d.containerName], TEXT_BYTES_UPGRADE);
      if (full !== this.sentTexts.get(d.containerName)) {
        this.pendingTexts.set(d.containerName, { content: full, color: this.sentColors.get(d.containerName) });
      }
    }
    this.queueImages(state);
    return true;
  }

  private async sendText(name: string, job: TextJob): Promise<void> {
    const d = this.active?.layout.text.find((c) => c.containerName === name);
    if (!d) return;
    const previous = this.sentTexts.get(name) ?? '';
    try {
      const ok = await this.bridge.textContainerUpgrade(
        new TextContainerUpgrade({
          containerID: d.containerID,
          containerName: d.containerName,
          contentOffset: 0,
          contentLength: Math.max(utf8Bytes(previous), utf8Bytes(job.content)),
          content: job.content,
          ...(job.color !== undefined ? { textColor: job.color } : {}),
        }),
      );
      if (ok) {
        this.sentTexts.set(name, job.content);
        this.sentColors.set(name, job.color);
      } else {
        this.warn(`text upgrade rejected container=${name}`);
      }
    } catch (error) {
      this.warn(`text upgrade threw container=${name}${error instanceof Error ? ` (${error.message})` : ''}`);
    }
  }

  private async sendImage(name: string, job: ImageJob): Promise<void> {
    const d = this.active?.layout.image.find((c) => c.containerName === name);
    if (!d) return;
    const countsForFrame = this.frame.gen === job.gen && !this.frame.logged;
    if (countsForFrame) this.frame.total += 1;
    const send = () => {
      this.sendTimes.push(this.now());
      return this.bridge.updateImageRawData(
        new ImageRawDataUpdate({ containerID: d.containerID, containerName: d.containerName, imageData: job.bytes }),
      );
    };
    const started = this.now();
    let success = false;
    try {
      let result = await send();
      if (ImageRawDataUpdateResult.isSendFailed(result)) {
        await this.sleep(IMAGE_RETRY_MS);
        if (this.pendingLayout || job.gen !== this.gen) return; // page is about to change
        result = await send();
      }
      success = ImageRawDataUpdateResult.isSuccess(result);
      if (!success) this.warn(`image rejected container=${name} result=${String(result)}`);
    } catch (error) {
      this.warn(`image send threw container=${name}${error instanceof Error ? ` (${error.message})` : ''}`);
    }
    const ms = this.now() - started;
    const slow = ms > IMAGE_SLOW_MS;
    if (success) {
      this.sentImages.set(name, job.hash);
      if (countsForFrame) this.frame.ok += 1;
      this.sendMs.push(ms);
      if (this.sendMs.length > SEND_STATS) this.sendMs.shift();
    }
    this.log(`image container=${name} ok=${success ? 1 : 0} ms=${Math.round(ms)}`);
    this.health.record(success && !slow);
  }
}
