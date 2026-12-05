// HudSession against a fake bridge: serial calls, create once, menu on every rebuild, text
// upgrades only on change, stale image generations dropped, image health after 3 failures.
import {
  CreateStartUpPageContainer,
  ImageRawDataUpdate,
  ImageRawDataUpdateResult,
  RebuildPageContainer,
  StartUpPageCreateResult,
  TextContainerUpgrade,
} from '@evenrealities/even_hub_sdk';
import { describe, expect, it } from 'vitest';
import { renderScreen } from '../../../src/glasses/screens';
import { galleryItems } from '../../../src/glasses/screens/catalog';
import { FIRST_IMAGE_DELAY_MS, HudSession, IMAGE_CAP_PER_MIN, IMAGE_CAP_WINDOW_MS, type BridgeLike } from '../../../src/glasses/session';
import type { HudRenderState, HudScreenView, RenderFlags } from '../../../src/glasses/types';

type Call =
  | { kind: 'create'; arg: CreateStartUpPageContainer; at: number }
  | { kind: 'rebuild'; arg: RebuildPageContainer; at: number }
  | { kind: 'text'; arg: TextContainerUpgrade; at: number }
  | { kind: 'image'; arg: ImageRawDataUpdate; at: number };

class FakeBridge implements BridgeLike {
  calls: Call[] = [];
  inFlight = 0;
  maxInFlight = 0;
  createResult: StartUpPageCreateResult = StartUpPageCreateResult.success;
  imageResults: ImageRawDataUpdateResult[] = [];

  constructor(private readonly clock: { now: number }) {}

  private async run<T>(call: Call, result: T): Promise<T> {
    this.calls.push(call);
    this.inFlight += 1;
    this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
    await Promise.resolve();
    await Promise.resolve();
    this.clock.now += 5;
    this.inFlight -= 1;
    return result;
  }

  createStartUpPageContainer(arg: CreateStartUpPageContainer) {
    return this.run({ kind: 'create', arg, at: this.clock.now }, this.createResult);
  }
  /** When true, rebuilds stay in flight until `release()` (a slow BLE rebuild). */
  holdRebuilds = false;
  rebuildResults: boolean[] = [];
  private held: (() => void)[] = [];

  rebuildPageContainer(arg: RebuildPageContainer) {
    const result = this.rebuildResults.shift() ?? true;
    if (!this.holdRebuilds) return this.run({ kind: 'rebuild', arg, at: this.clock.now }, result);
    this.calls.push({ kind: 'rebuild', arg, at: this.clock.now });
    this.inFlight += 1;
    this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
    return new Promise<boolean>((resolve) => {
      this.held.push(() => {
        this.clock.now += 165;
        this.inFlight -= 1;
        resolve(result);
      });
    });
  }

  /** Resolves the oldest held rebuild and lets the queue run on. */
  async release(): Promise<void> {
    const next = this.held.shift();
    if (!next) throw new Error('no rebuild in flight');
    next();
    for (let i = 0; i < 10; i++) await Promise.resolve();
  }

  get heldCount(): number {
    return this.held.length;
  }
  textContainerUpgrade(arg: TextContainerUpgrade) {
    return this.run({ kind: 'text', arg, at: this.clock.now }, true);
  }
  updateImageRawData(arg: ImageRawDataUpdate) {
    const result = this.imageResults.shift() ?? ImageRawDataUpdateResult.success;
    return this.run({ kind: 'image', arg, at: this.clock.now }, result);
  }

  of<K extends Call['kind']>(kind: K): Extract<Call, { kind: K }>[] {
    return this.calls.filter((c) => c.kind === kind) as Extract<Call, { kind: K }>[];
  }
}

function setup(options: { ignoreImageHealth?: boolean } = {}) {
  const clock = { now: 1_000 };
  const bridge = new FakeBridge(clock);
  const logs: string[] = [];
  const health: boolean[] = [];
  const timers: { fn: () => void; ms: number }[] = [];
  const session = new HudSession(bridge, {
    ...options,
    setTimer: (fn, ms) => void timers.push({ fn, ms }),
    now: () => clock.now,
    sleep: async (ms) => {
      clock.now += ms;
      await Promise.resolve();
    },
    log: (l) => logs.push(l),
    warn: (l) => logs.push(`WARN ${l}`),
    onImageHealthChange: (h) => health.push(h),
  });
  return { clock, bridge, logs, health, session, timers };
}

const SPRITES: RenderFlags['sprites'] = { straight: [1, 2, 3], left: [4, 5, 6], enter_station: [7, 8, 9] };

function view(screen: string, variant: string): HudScreenView {
  const item = galleryItems().find((i) => i.screen === screen && i.variant === variant);
  if (!item) throw new Error(`${screen}:${variant}`);
  return item.view;
}

function walkState(patch: Partial<HudScreenView> = {}, minimap: number[] | null = [10, 11, 12]): HudRenderState {
  const base = view('walk', 'far') as Extract<HudScreenView, { screen: 'walk' }>;
  return renderScreen({ ...base, minimap: { status: 'ready', png: minimap }, ...patch } as HudScreenView, 'es', { sprites: SPRITES });
}

describe('HudSession', () => {
  it('creates the startup page once, then rebuilds; never overlaps bridge calls', async () => {
    const { bridge, session } = setup();
    void session.render(renderScreen(view('system', 'boot'), 'es'));
    void session.render(renderScreen(view('home', 'default'), 'es'));
    void session.render(walkState());
    await session.whenIdle();
    expect(bridge.of('create')).toHaveLength(1);
    expect(bridge.of('rebuild').length).toBeGreaterThanOrEqual(1);
    expect(bridge.maxInFlight).toBe(1);
    // Startup page is the boot card (text only).
    expect(bridge.of('create')[0].arg.imageObject).toBeUndefined();
  });

  it('falls back to rebuild when create fails (hot reload)', async () => {
    const { bridge, session } = setup();
    bridge.createResult = StartUpPageCreateResult.invalid;
    await session.render(renderScreen(view('system', 'boot'), 'en'));
    expect(bridge.of('create')).toHaveLength(1);
    expect(bridge.of('rebuild')).toHaveLength(1);
    expect(session.generation).toBe(1);
  });

  it('re-sends the menu on every navigation rebuild and omits it elsewhere', async () => {
    const { bridge, session } = setup();
    await session.render(renderScreen(view('system', 'boot'), 'es'));
    await session.render(walkState());
    await session.render(renderScreen(view('platform', 'realtime'), 'es'));
    await session.render(renderScreen(view('onBoard', 'getOff'), 'es'));
    await session.render(renderScreen(view('arrived', 'default'), 'es'));
    await session.render(renderScreen(view('overview', 'map'), 'es'));
    const rebuilds = bridge.of('rebuild');
    expect(rebuilds).toHaveLength(5);
    const menus = rebuilds.map((r) => r.arg.menuObject?.menuItems?.map((m) => m.itemID) ?? null);
    expect(menus).toEqual([[1, 2, 3, 4, 5], [1, 2, 3, 4, 5], [1, 2, 3, 4, 5], null, [1, 2, 3, 4, 5]]);
    for (const r of rebuilds) {
      expect(r.arg).toBeInstanceOf(RebuildPageContainer);
    }
  });

  it('upgrades only the texts that changed, with textColor', async () => {
    const { bridge, session } = setup();
    await session.render(walkState());
    const before = bridge.of('text').length;
    // Same state again: nothing to send.
    await session.render(walkState());
    expect(bridge.of('text').length).toBe(before);
    // Banner alert: only the banner changes (text + colour 4).
    const base = view('walk', 'far') as Extract<HudScreenView, { screen: 'walk' }>;
    await session.render(walkState({ banner: { msg: { key: 'walk.offRoute' }, color: 4 } } as Partial<typeof base>));
    const upgrades = bridge.of('text').slice(before);
    expect(upgrades.map((u) => u.arg.containerName)).toEqual(['banner']);
    expect(upgrades[0].arg.textColor).toBe(4);
    expect(upgrades[0].arg).toBeInstanceOf(TextContainerUpgrade);
    expect(bridge.of('rebuild')).toHaveLength(0); // first page was the create
  });

  it('S4 → S6 is text upgrades only (same family)', async () => {
    const { bridge, session } = setup();
    await session.render(walkState());
    const approach = renderScreen(view('approach', 'ok'), 'es', { sprites: SPRITES });
    await session.render(approach);
    expect(bridge.of('rebuild')).toHaveLength(0);
    expect(bridge.of('text').map((c) => c.arg.containerName)).toEqual(expect.arrayContaining(['hdr', 'banner', 'main', 'instr']));
  });

  it('sends images after a 350 ms pause, arrow before minimap, deduped by hash', async () => {
    const { bridge, session, logs } = setup();
    await session.render(renderScreen(view('system', 'boot'), 'es'));
    await session.render(walkState());
    const rebuild = bridge.of('rebuild')[0];
    const images = bridge.of('image');
    expect(images.map((i) => i.arg.containerName)).toEqual(['arrow', 'minimap']);
    expect(images[0].at - rebuild.at).toBeGreaterThanOrEqual(FIRST_IMAGE_DELAY_MS);
    expect(logs).toContain('frame-complete gen=2 images=2/2');
    // Same frames again → no sends; a new minimap → one send.
    await session.render(walkState());
    expect(bridge.of('image')).toHaveLength(2);
    await session.render(walkState({}, [99, 98]));
    expect(bridge.of('image').map((i) => i.arg.containerName)).toEqual(['arrow', 'minimap', 'minimap']);
  });

  it('latest frame wins per container', async () => {
    const { bridge, session } = setup();
    await session.render(walkState());
    // A text change keeps the queue busy while two minimap frames arrive: only the newest goes out.
    void session.render(walkState({ card: 2 } as Partial<HudScreenView>, [1, 1, 1]));
    void session.render(walkState({ card: 2 } as Partial<HudScreenView>, [2, 2, 2]));
    await session.whenIdle();
    const sent = bridge.of('image').map((i) => i.arg.imageData);
    expect(sent).not.toContainEqual([1, 1, 1]);
    expect(sent[sent.length - 1]).toEqual([2, 2, 2]);
  });

  it('drops frames queued for a page that was replaced', async () => {
    const { bridge, session } = setup();
    await session.render(walkState());
    void session.render(walkState({ card: 2 } as Partial<HudScreenView>, [1, 1, 1]));
    void session.render(renderScreen(view('platform', 'realtime'), 'es'));
    await session.whenIdle();
    const sent = bridge.of('image').map((i) => i.arg.imageData);
    expect(sent).not.toContainEqual([1, 1, 1]);
    expect(bridge.maxInFlight).toBe(1);
  });

  it('retries once after sendFailed, marks the channel unhealthy after 3 failures', async () => {
    const { bridge, session, health, logs } = setup();
    await session.render(walkState());
    bridge.imageResults = [
      ImageRawDataUpdateResult.sendFailed, ImageRawDataUpdateResult.success, // retry succeeds
      ImageRawDataUpdateResult.imageException,
      ImageRawDataUpdateResult.imageException,
      ImageRawDataUpdateResult.imageException,
    ];
    await session.render(walkState({}, [3]));
    expect(session.imageChannelHealthy).toBe(true);
    await session.render(walkState({}, [4]));
    await session.render(walkState({}, [5]));
    expect(session.imageChannelHealthy).toBe(true);
    await session.render(walkState({}, [6]));
    expect(session.imageChannelHealthy).toBe(false);
    expect(health).toEqual([false]);
    expect(logs).toContain('image channel healthy=false');
    // A straggler success does not restore it: only a recovery probe does (hud-design §13).
    await session.render(walkState({}, [7]));
    expect(session.imageChannelHealthy).toBe(false);
    expect(health).toEqual([false]);
  });

  it('global cap: at most 30 image sends per minute; the rest is held (latest wins), texts still go', async () => {
    const { bridge, session, clock, logs, timers } = setup();
    await session.render(walkState());
    expect(bridge.of('image')).toHaveLength(2);
    for (let i = 0; i < IMAGE_CAP_PER_MIN + 5; i++) await session.render(walkState({}, [100 + i]));
    const sent = bridge.of('image');
    expect(sent).toHaveLength(IMAGE_CAP_PER_MIN);
    expect(session.imageSendsLeft()).toBe(0);
    expect(logs.filter((l) => l.startsWith('image cap held'))).toHaveLength(1);
    expect(timers).toHaveLength(1);
    // A text change while held: the upgrade goes, no image.
    const texts = bridge.of('text').length;
    await session.render(walkState({ card: 2 } as Partial<HudScreenView>, [999]));
    expect(bridge.of('text').length).toBeGreaterThan(texts);
    expect(bridge.of('image')).toHaveLength(IMAGE_CAP_PER_MIN);
    // The window frees a slot: only the newest held frame goes.
    clock.now = sent[0].at + IMAGE_CAP_WINDOW_MS + 1;
    timers.shift()!.fn();
    await session.whenIdle();
    const after = bridge.of('image');
    expect(after).toHaveLength(IMAGE_CAP_PER_MIN + 1);
    expect(after[after.length - 1].arg.imageData).toEqual([999]);
    // Never more than 30 in any 60 s window.
    const at = after.map((c) => c.at);
    for (let i = 0; i < at.length; i++) expect(at.filter((t) => t >= at[i] && t < at[i] + IMAGE_CAP_WINDOW_MS).length).toBeLessThanOrEqual(IMAGE_CAP_PER_MIN);
  });

  it('dev flag imageHealth=ignore keeps the channel healthy', async () => {
    const { bridge, session, health } = setup({ ignoreImageHealth: true });
    await session.render(walkState());
    bridge.imageResults = [
      ImageRawDataUpdateResult.imageException,
      ImageRawDataUpdateResult.imageException,
      ImageRawDataUpdateResult.imageException,
    ];
    for (const b of [[1], [2], [3]]) await session.render(walkState({}, b));
    expect(session.imageChannelHealthy).toBe(true);
    expect(health).toEqual([]);
  });

  it('logs screen changes and frame-complete per generation', async () => {
    const { session, logs } = setup();
    await session.render(renderScreen(view('system', 'boot'), 'en'));
    await session.render(renderScreen(view('home', 'default'), 'en'));
    expect(logs.filter((l) => !l.startsWith('WARN'))).toEqual([
      'screen=system:boot gen=1',
      'frame-complete gen=1 images=0/0',
      'screen=home gen=2',
      'frame-complete gen=2 images=0/0',
    ]);
  });

  it('caps text at 999 bytes on rebuild and sends the rest as an upgrade (≤ 1999)', async () => {
    const { bridge, session } = setup();
    const state = renderScreen(view('system', 'firstRun'), 'es');
    const long = 'ñ'.repeat(900); // 1800 bytes
    await session.render({ ...state, textContents: { ...state.textContents, main: long } });
    const created = bridge.of('create')[0].arg.textObject!.find((t) => t.containerName === 'main')!;
    expect(new TextEncoder().encode(created.content!).length).toBeLessThanOrEqual(999);
    const upgrade = bridge.of('text').find((t) => t.arg.containerName === 'main')!;
    expect(upgrade.arg.content).toBe(long);
  });
  describe('renders while a rebuild is in flight', () => {
    const withHdr = (state: HudRenderState, hdr: string): HudRenderState => ({
      ...state,
      textContents: { ...state.textContents, hdr },
    });
    const flush = async () => {
      for (let i = 0; i < 10; i++) await Promise.resolve();
    };
    const pageOf = (r: { arg: RebuildPageContainer }) => r.arg.textObject?.map((t) => t.containerName).join(',');
    const textCalls = (bridge: FakeBridge) => bridge.of('text').map((t) => `${t.arg.containerName}=${t.arg.content}`);

    it('same page again: one rebuild, then the newest content as an upgrade', async () => {
      const { bridge, session } = setup();
      await session.render(renderScreen(view('home', 'default'), 'es'));
      bridge.holdRebuilds = true;
      const platform = renderScreen(view('platform', 'realtime'), 'es');
      void session.render(platform);
      await flush();
      expect(bridge.heldCount).toBe(1);
      // A 1 s tick for the page being built.
      void session.render(withHdr(platform, 'TICK 18:32'));
      await bridge.release();
      await session.whenIdle();
      expect(bridge.of('rebuild')).toHaveLength(1);
      expect(textCalls(bridge)).toContain('hdr=TICK 18:32');
      expect(session.activeState?.screen).toBe('platform');
      expect(session.activeState?.textContents.hdr).toBe('TICK 18:32');
      expect(bridge.maxInFlight).toBe(1);
    });

    it('back to the outgoing page (A, B in flight, A): rebuilds A again, never diffs A into B', async () => {
      const { bridge, session } = setup();
      const home = renderScreen(view('home', 'default'), 'es');
      await session.render(home);
      bridge.holdRebuilds = true;
      const destinations = renderScreen(view('destinations', 'saved'), 'es');
      void session.render(destinations);
      await flush();
      void session.render(withHdr(home, 'HOME HEADER 18:31'));
      await flush();
      expect(bridge.of('text')).toHaveLength(0); // nothing sent into the destinations page
      await bridge.release();
      await flush();
      expect(bridge.heldCount).toBe(1); // the rebuild back to home is in flight
      await bridge.release();
      await session.whenIdle();
      const rebuilds = bridge.of('rebuild');
      expect(rebuilds).toHaveLength(2);
      expect(rebuilds[1].arg.textObject?.find((t) => t.containerName === 'hdr')?.content).toBe('HOME HEADER 18:31');
      expect(session.activeState?.screen).toBe('home');
      expect(bridge.of('text')).toHaveLength(0);
      expect(bridge.maxInFlight).toBe(1);
    });

    it('boot, platform in flight, boot again: the boot card ends up on the glasses', async () => {
      const { bridge, session, logs } = setup();
      const boot = renderScreen(view('system', 'boot'), 'es');
      await session.render(boot);
      bridge.holdRebuilds = true;
      void session.render(renderScreen(view('platform', 'realtime'), 'es'));
      await flush();
      void session.render(boot);
      await bridge.release();
      await bridge.release();
      await session.whenIdle();
      expect(bridge.of('rebuild').map(pageOf)).toHaveLength(2);
      expect(session.activeState?.screen).toBe('system');
      expect(bridge.of('text')).toHaveLength(0);
      expect(logs.filter((l) => l.startsWith('screen='))).toEqual([
        'screen=system:boot gen=1',
        'screen=platform gen=2',
        'screen=system:boot gen=3',
      ]);
    });

    it('A, B in flight, C queued, B again: the queued C is dropped, no second rebuild of B', async () => {
      const { bridge, session } = setup();
      await session.render(renderScreen(view('home', 'default'), 'es'));
      bridge.holdRebuilds = true;
      const platform = renderScreen(view('platform', 'realtime'), 'es');
      void session.render(platform);
      await flush();
      void session.render(renderScreen(view('arrived', 'default'), 'es'));
      void session.render(withHdr(platform, 'NEWEST'));
      await bridge.release();
      await session.whenIdle();
      expect(bridge.of('rebuild')).toHaveLength(1);
      expect(session.activeState?.screen).toBe('platform');
      expect(textCalls(bridge)).toEqual(['hdr=NEWEST']);
    });

    it('back to the active page before the queued rebuild starts: the rebuild is cancelled', async () => {
      const { bridge, session } = setup();
      const home = renderScreen(view('home', 'default'), 'es');
      await session.render(home);
      bridge.holdRebuilds = true;
      // Keep the queue busy with a text upgrade so the rebuild below stays queued, not in flight.
      void session.render(withHdr(home, 'BUSY'));
      void session.render(renderScreen(view('destinations', 'saved'), 'es'));
      void session.render(withHdr(home, 'BACK'));
      await session.whenIdle();
      expect(bridge.heldCount).toBe(0);
      expect(bridge.of('rebuild')).toHaveLength(0);
      expect(textCalls(bridge)).toEqual(['hdr=BUSY', 'hdr=BACK']);
      expect(session.activeState?.screen).toBe('home');
    });

    it('a failed rebuild retries once with the newest state that arrived in flight', async () => {
      const { bridge, session } = setup();
      await session.render(renderScreen(view('home', 'default'), 'es'));
      bridge.holdRebuilds = true;
      bridge.rebuildResults = [false, true];
      const platform = renderScreen(view('platform', 'realtime'), 'es');
      void session.render(platform);
      await flush();
      void session.render(withHdr(platform, 'RETRY'));
      await bridge.release();
      await bridge.release();
      await session.whenIdle();
      const rebuilds = bridge.of('rebuild');
      expect(rebuilds).toHaveLength(2);
      expect(rebuilds[1].arg.textObject?.find((t) => t.containerName === 'hdr')?.content).toBe('RETRY');
      expect(session.activeState?.textContents.hdr).toBe('RETRY');
    });
  });
});
