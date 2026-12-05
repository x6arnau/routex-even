// S5 overview and image-health wiring in the runtime (slice 9 review fixes), with fake timers,
// the real ticker, mock GPS walking the espanya-sagrada route and the fixture providers:
// - S5 auto-return to S4/S6 (hud-design S5 edge states): moving for 20 s, the next maneuver
//   within 50 m, a P1–P4 banner coming up; `overviewAutoReturn: false` (dev) keeps S5;
// - every S5 opening starts at zoom 0; S5t swipes only give feedback; a zoom that would exceed
//   the global image cap is held;
// - a recovery probe that is due but not allowed polls nothing (no render loop);
// - an input event after the exit dialog was opened makes the image channel suspect (§13).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeClock } from '../../../src/dev/fake-clock';
import { createFixtureProviders, FixtureData, loadScenario } from '../../../src/dev/fixture-client';
import { seedPlaces } from '../../../src/dev/seed';
import { ImageHealth } from '../../../src/glasses/image-health';
import type { HudRenderState } from '../../../src/glasses/types';
import { MockGps } from '../../../src/location/mock-gps';
import { MENU_TAP_GUARD_MS, OVERVIEW_AUTO_RETURN_MS, RoutexApp } from '../../../src/runtime/app';
import { createStore, memoryBackend } from '../../../src/store/storage';
import { DEFAULT_CONFIG, type EngineConfig } from '../../../src/engine/config';

const data = new FixtureData(await loadScenario('espanya-sagrada'));
let app: RoutexApp | null = null;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
});
afterEach(() => {
  app?.stop();
  app = null;
  vi.useRealTimers();
});

interface StartOptions {
  mock?: { offrouteM?: number; reverseM?: number; speedMps?: number };
  imagesHealthy?: () => boolean;
  imageHealth?: ImageHealth;
  imageSendsLeft?: () => number;
  overviewAutoReturn?: boolean;
  config?: EngineConfig;
  /** Stop at S1 (no journey). */
  home?: boolean;
}

async function start(options: StartOptions = {}) {
  const clock = new FakeClock(data.startMs, 1, () => Date.now());
  const store = createStore(memoryBackend());
  seedPlaces(store, 'demo', data.scenario);
  const frames: HudRenderState[] = [];
  const logs: string[] = [];
  let shutdowns = 0;
  const mock = new MockGps({ mode: 'route', origin: data.scenario.origin.location, seed: 1, startMs: data.startMs, now: () => clock.now(), ...options.mock });
  app = new RoutexApp({
    clock,
    providers: createFixtureProviders(data, { now: () => clock.now() }),
    location: mock,
    store,
    lang: 'en',
    render: async (s) => void frames.push(s),
    imagesHealthy: options.imagesHealthy ?? (() => true),
    ...(options.imageHealth ? { imageHealth: options.imageHealth } : {}),
    ...(options.imageSendsLeft ? { imageSendsLeft: options.imageSendsLeft } : {}),
    ...(options.overviewAutoReturn !== undefined ? { overviewAutoReturn: options.overviewAutoReturn } : {}),
    ...(options.config ? { config: options.config } : {}),
    shutdown: async () => void shutdowns++,
    log: (l) => logs.push(l),
    warn: (l) => logs.push(`warn ${l}`),
    frozen: true,
  });
  await app.start();
  const cmd = async (c: Parameters<RoutexApp['handleCommand']>[0], waitMs = 0) => {
    app!.handleCommand(c);
    await vi.advanceTimersByTimeAsync(waitMs);
  };
  await cmd({ type: 'click' });
  if (!options.home) {
    await cmd({ type: 'click', listIndex: 1 });
    await cmd({ type: 'click', listIndex: 0 });
    await cmd({ type: 'click', listIndex: 0 });
    expect(app.journey.name).toBe('WALK');
  }
  const label = () => {
    const last = frames[frames.length - 1];
    return `${last.screen}${last.variant ? `:${last.variant}` : ''}`;
  };
  /** S4 click → S5 (the click waits for the menu tap guard). */
  const openOverview = async () => {
    await cmd({ type: 'click' }, MENU_TAP_GUARD_MS + 50);
    expect(app!.hud.overview).toBe(true);
  };
  const returns = () => logs.filter((l) => l.startsWith('overview auto-return'));
  return { app: app!, logs, frames, cmd, clock, label, openOverview, returns, shutdowns: () => shutdowns };
}

/** Advances in 1 s steps until `done()` or `maxMs`; returns the time spent. */
async function until(done: () => boolean, maxMs: number): Promise<number> {
  let spent = 0;
  while (!done() && spent < maxMs) {
    await vi.advanceTimersByTimeAsync(1_000);
    spent += 1_000;
  }
  return spent;
}

describe('S5 auto-return (hud-design S5 edge states)', () => {
  it('after 20 s on S5 while moving ≥ 1 m/s, back to S4', async () => {
    const t = await start();
    await vi.advanceTimersByTimeAsync(10_000); // walking, first maneuver ~290 m ahead
    await t.openOverview();
    expect(t.label()).toBe('overview');
    await vi.advanceTimersByTimeAsync(OVERVIEW_AUTO_RETURN_MS - 3_000);
    expect(t.app.hud.overview).toBe(true);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(t.returns()).toEqual(['overview auto-return reason=moving']);
    expect(t.app.hud.overview).toBe(false);
    expect(t.label()).toBe('walk');
  });

  it('a zoom gesture restarts the 20 s', async () => {
    const t = await start();
    await vi.advanceTimersByTimeAsync(10_000);
    await t.openOverview();
    await vi.advanceTimersByTimeAsync(OVERVIEW_AUTO_RETURN_MS - 5_000);
    await t.cmd({ type: 'up' });
    expect(t.logs).toContain('overview zoom=1');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(t.app.hud.overview).toBe(true);
    await vi.advanceTimersByTimeAsync(12_000);
    expect(t.returns()).toEqual(['overview auto-return reason=moving']);
  });

  it('when the next maneuver comes within ANNOUNCE_NEAR_M (50 m)', async () => {
    // On this route the first turn (294 m) is within the station radius (AT_STATION ~237 m, which
    // closes S5 by itself): a 120 m announce distance moves the check onto open street.
    const near = 120;
    const t = await start({ config: { ...DEFAULT_CONFIG, ANNOUNCE_NEAR_M: near } });
    // Walk until ~12 m before the near mark of the first turn, then open S5.
    const app = t.app;
    const close = () => (app.journey.walk?.progressM ?? 0) > 294 - near - 12;
    await until(close, 400_000);
    await t.openOverview();
    await until(() => !app.hud.overview, OVERVIEW_AUTO_RETURN_MS - 2_000);
    expect(app.journey.name).toBe('WALK');
    expect(t.returns()).toEqual(['overview auto-return reason=maneuver']);
    expect(t.label()).toBe('walk');
  });

  it('when a P1–P4 banner comes up (turn around, P4)', async () => {
    const t = await start({ mock: { reverseM: 120 } });
    // Open S5 just before the walker turns back (120 m); `Da la vuelta` follows within seconds
    // (GPS course > 120° off the route for 10 m, or a 20 m drop).
    await until(() => (t.app.journey.walk?.progressM ?? 0) > 113, 200_000);
    expect(t.logs).not.toContain('alert=turn_around');
    await t.openOverview();
    await until(() => !t.app.hud.overview, OVERVIEW_AUTO_RETURN_MS - 2_000);
    expect(t.logs).toContain('alert=turn_around');
    expect(t.returns()).toEqual(['overview auto-return reason=alert']);
  });

  it('a banner already up when S5 opens does not close it', async () => {
    const t = await start({ mock: { reverseM: 60 } });
    await until(() => t.logs.includes('route-banner=walk.turnAround'), 200_000);
    expect(t.app.journey.walk?.turnAround).toBe(true);
    await t.openOverview();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(t.app.hud.overview).toBe(true);
    expect(t.returns()).toEqual([]);
  });

  it('dev overviewAutoReturn=false keeps S5 up', async () => {
    const t = await start({ overviewAutoReturn: false });
    await vi.advanceTimersByTimeAsync(10_000);
    await t.openOverview();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(t.app.hud.overview).toBe(true);
    expect(t.returns()).toEqual([]);
  });
});

describe('S5 zoom', () => {
  it('every opening starts at zoom 0', async () => {
    const t = await start({ overviewAutoReturn: false });
    await t.openOverview();
    await t.cmd({ type: 'up' });
    expect(t.app.hud.overviewZoom).toBe(1);
    await t.cmd({ type: 'click' }); // back to S4
    expect(t.app.hud.overview).toBe(false);
    expect(t.app.hud.overviewZoom ?? 0).toBe(0);
    await t.cmd({ type: 'menu', itemID: 1 });
    expect(t.app.hud.overview).toBe(true);
    expect(t.app.hud.overviewZoom ?? 0).toBe(0);
  });

  it('on S5t (text-only) a swipe gives feedback and changes no hidden zoom', async () => {
    const t = await start({ imagesHealthy: () => false, overviewAutoReturn: false });
    await t.openOverview();
    expect(t.label()).toBe('overview:text');
    const before = t.frames.length;
    await t.cmd({ type: 'up' });
    expect(t.app.hud.overviewZoom ?? 0).toBe(0);
    expect(t.logs.some((l) => l.startsWith('overview zoom'))).toBe(false);
    // The click feedback: the foot (or hdr) colour is raised in the next frame.
    expect(t.frames.length).toBeGreaterThan(before);
    const last = t.frames[t.frames.length - 1];
    expect(Object.keys(last.textColors ?? {}).length).toBeGreaterThan(0);
  });

  it('a zoom that would exceed the global image cap is held (feedback, no zoom)', async () => {
    let left = 3;
    const t = await start({ imageSendsLeft: () => left, overviewAutoReturn: false });
    await t.openOverview();
    await t.cmd({ type: 'up' });
    expect(t.app.hud.overviewZoom ?? 0).toBe(0);
    expect(t.logs).toContain('overview zoom held reason=cap left=3');
    left = 30;
    await vi.advanceTimersByTimeAsync(2_100);
    await t.cmd({ type: 'up' });
    expect(t.app.hud.overviewZoom).toBe(1);
  });
});

describe('image health in the runtime', () => {
  it('a probe that is due on a screen that may not probe (S1) arms no render loop', async () => {
    const health = new ImageHealth({ firstProbeMs: 1_000, now: () => Date.now() });
    const t = await start({ imageHealth: health, home: true });
    expect(t.label()).toBe('home');
    for (let i = 0; i < 3; i++) health.record(false);
    expect(health.textOnly()).toBe(true);
    t.app.refresh();
    await vi.advanceTimersByTimeAsync(1_100); // the probe falls due; one wake-up render
    const before = t.frames.length;
    await vi.advanceTimersByTimeAsync(5_000);
    // S1 renders nothing new on its own: no 50 ms polling of a due-but-blocked probe.
    expect(t.frames.length - before).toBeLessThanOrEqual(1);
    expect(health.state.name).toBe('unhealthy');
  });

  it('the due probe starts as soon as S4 is up', async () => {
    const health = new ImageHealth({ firstProbeMs: 1_000, now: () => Date.now() });
    const t = await start({ imageHealth: health });
    for (let i = 0; i < 3; i++) health.record(false);
    t.app.refresh();
    await vi.advanceTimersByTimeAsync(1_200);
    expect(health.state.name).toBe('probing');
    expect(t.label()).toBe('walk');
  });

  it('an input event after the exit dialog was opened: the image channel is suspect until a probe', async () => {
    const logs: string[] = [];
    const health = new ImageHealth({ now: () => Date.now(), log: (l) => logs.push(l) });
    const t = await start({ imageHealth: health, home: true });
    await t.cmd({ type: 'doubleClick' }); // S1 root → shutDownPageContainer(1)
    expect(t.shutdowns()).toBe(1);
    expect(health.state.name).toBe('healthy');
    await t.cmd({ type: 'down' }); // the dialog was cancelled: events keep coming
    expect(t.logs).toContain('exit-dialog cancelled');
    expect(logs).toContain('image channel healthy=false reason=suspect');
    expect(health.textOnly()).toBe(true);
    expect(health.probeInMs()).toBe(0);
    // Only once per dialog.
    await t.cmd({ type: 'down' });
    expect(t.logs.filter((l) => l === 'exit-dialog cancelled')).toHaveLength(1);
  });
});
