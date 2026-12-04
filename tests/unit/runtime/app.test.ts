// Runtime wiring (src/runtime/app.ts) with fake dependencies: HUD commands → engine events,
// effects through the fixture client, the S1/S2/S3 list flow, the overview toggle, End route
// and double-tap behaviour (hud-design §7, §8, §10).
import { afterEach, describe, expect, it } from 'vitest';
import { FakeClock } from '../../../src/dev/fake-clock';
import { createFixtureProviders, FixtureData, loadScenario } from '../../../src/dev/fixture-client';
import { seedPlaces } from '../../../src/dev/seed';
import type { HudRenderState } from '../../../src/glasses/types';
import { MockGps } from '../../../src/location/mock-gps';
import { GPS_WAIT_SHOW_MS, MENU_TAP_GUARD_MS, RoutexApp } from '../../../src/runtime/app';
import { replayScenario } from '../../../src/dev/scenario-runner';
import type { LocationSource } from '../../../src/location/types';
import type { Fix } from '../../../src/engine/types';
import { createStore, memoryBackend } from '../../../src/store/storage';

const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};

let app: RoutexApp | null = null;
afterEach(() => app?.stop());

interface SetupOptions {
  /** Fake clock start (default: the scenario start). */
  startMs?: number;
  /** Fake ms per unit of the test's real time (`advance`); 0 = frozen. */
  speed?: number;
  /** Wraps the location source (e.g. a one-shot that fails). */
  location?: (mock: MockGps) => LocationSource;
}

async function setup(options: SetupOptions = {}) {
  const data = new FixtureData(await loadScenario('espanya-sagrada'));
  let real = 0;
  const clock = new FakeClock(options.startMs ?? data.startMs, options.speed ?? 0, () => real);
  const store = createStore(memoryBackend());
  seedPlaces(store, 'demo', data.scenario);
  const frames: HudRenderState[] = [];
  const logs: string[] = [];
  let shutdowns = 0;
  const mock = new MockGps({ mode: 'route', origin: data.scenario.origin.location, seed: 1, startMs: data.startMs, now: () => clock.now() });
  const location = options.location ? options.location(mock) : mock;
  app = new RoutexApp({
    clock,
    providers: createFixtureProviders(data, { now: () => clock.now() }),
    location,
    store,
    lang: 'en',
    render: async (s) => void frames.push(s),
    imagesHealthy: () => true,
    shutdown: async () => void shutdowns++,
    log: (l) => logs.push(l),
    warn: (l) => logs.push(`warn ${l}`),
    frozen: true,
  });
  await app.start();
  await flush();
  const last = () => frames[frames.length - 1];
  const label = () => `${last().screen}${last().variant ? `:${last().variant}` : ''}`;
  const cmd = async (c: Parameters<RoutexApp['handleCommand']>[0]) => {
    app!.handleCommand(c);
    await flush();
  };
  const advance = (ms: number) => {
    real += ms;
  };
  return { app: app!, data, clock, frames, logs, label, cmd, shutdowns: () => shutdowns, last, advance };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('RoutexApp', () => {
  it('boot → S1 → S2 recents → S3 → S4 with the one-shot fix and the fixture plan', async () => {
    const t = await setup();
    expect(t.label()).toBe('system:boot');
    await t.cmd({ type: 'click' });
    expect(t.label()).toBe('home');
    await t.cmd({ type: 'click', listIndex: 1 });
    expect(t.label()).toBe('destinations:recent');
    await t.cmd({ type: 'click', listIndex: 0 });
    expect(t.app.journey.name).toBe('READY');
    expect(t.label()).toBe('routeOptions:options');
    expect(t.last().listItems?.list).toHaveLength(3);
    await t.cmd({ type: 'click', listIndex: 0 });
    expect(t.app.journey.name).toBe('WALK');
    expect(t.label()).toBe('walk');
    expect(t.last().menu).toHaveLength(5);
    expect(t.logs).toEqual(expect.arrayContaining(['state=PLANNING', 'state=READY', 'state=WALK', 'effect=fetchPlan', 'effect=fetchStationData']));
    // Station data reached the engine through the runner.
    expect(Object.keys(t.app.journey.stations)).toHaveLength(3);
  });

  it('menu 1 toggles the overview; click closes it; double-tap goes to S1 with Resume; End route needs a confirm', async () => {
    const t = await setup();
    await t.cmd({ type: 'click' });
    await t.cmd({ type: 'click', listIndex: 1 });
    await t.cmd({ type: 'click', listIndex: 0 });
    await t.cmd({ type: 'click', listIndex: 0 });
    await t.cmd({ type: 'menu', itemID: 1 });
    expect(t.label()).toBe('overview');
    await t.cmd({ type: 'click' });
    expect(t.label()).toBe('walk');
    // Reroute is not implemented yet (slice 5): rejected by the engine, visible feedback only.
    await t.cmd({ type: 'menu', itemID: 2 });
    expect(t.logs.some((l) => l.startsWith('ignored menu in WALK'))).toBe(true);
    expect(t.app.journey.name).toBe('WALK');
    // Double-tap on a navigation screen: S1, journey keeps running.
    await t.cmd({ type: 'doubleClick' });
    expect(t.label()).toBe('home');
    expect(t.last().listItems?.list[0]).toContain('Resume');
    expect(t.shutdowns()).toBe(0);
    await t.cmd({ type: 'click', listIndex: 0 });
    expect(t.label()).toBe('walk');
    await t.cmd({ type: 'menu', itemID: 5 });
    expect(t.label()).toBe('system:endConfirm');
    await t.cmd({ type: 'doubleClick' });
    expect(t.label()).toBe('walk');
    await t.cmd({ type: 'menu', itemID: 5 });
    await t.cmd({ type: 'click' });
    expect(t.app.journey.name).toBe('IDLE');
    expect(t.label()).toBe('home');
    // Root page double-tap → exit dialog.
    await t.cmd({ type: 'doubleClick' });
    expect(t.shutdowns()).toBe(1);
  });

  it('double-tap on S3 cancels planning back to S2', async () => {
    const t = await setup();
    await t.cmd({ type: 'click' });
    await t.cmd({ type: 'click', listIndex: 1 });
    await t.cmd({ type: 'click', listIndex: 0 });
    await t.cmd({ type: 'doubleClick' });
    expect(t.app.journey.name).toBe('IDLE');
    expect(t.label()).toBe('destinations:recent');
  });

  describe('menu tap guard (hud-design §7)', () => {
    async function atStation() {
      const data = new FixtureData(await loadScenario('espanya-sagrada'));
      const replayed = replayScenario(data, 'approach');
      const t = await setup({ startMs: replayed.now });
      t.app.load(replayed.state, { page: 'journey' });
      await flush();
      expect(t.label()).toBe('approach');
      return t;
    }

    it('a click on S6 acts after the guard, with immediate visible feedback', async () => {
      const t = await atStation();
      const before = t.frames.length;
      await t.cmd({ type: 'click' });
      expect(t.app.journey.name).toBe('AT_STATION');
      expect(t.frames.length).toBeGreaterThan(before); // feedback frame
      await wait(MENU_TAP_GUARD_MS + 50);
      await flush();
      expect(t.app.journey.name).toBe('WAITING');
      expect(t.label()).toBe('platform');
    });

    for (const cancel of ['longPress', 'foregroundEnter'] as const) {
      it(`click then ${cancel} within ${MENU_TAP_GUARD_MS} ms (menu gesture) sends no confirm`, async () => {
        const t = await atStation();
        await t.cmd({ type: 'click' });
        await t.cmd({ type: cancel });
        await wait(MENU_TAP_GUARD_MS + 50);
        await flush();
        expect(t.app.journey.name).toBe('AT_STATION');
        expect(t.logs).toContain(`click cancelled by ${cancel}`);
        expect(t.logs.some((l) => l === 'state=WAITING')).toBe(false);
      });
    }

    it('clicks outside S4–S10 (S1–S3, S11) are not delayed', async () => {
      const t = await setup();
      await t.cmd({ type: 'click' });
      expect(t.label()).toBe('home');
      await t.cmd({ type: 'click', listIndex: 1 });
      await t.cmd({ type: 'click', listIndex: 0 });
      expect(t.app.journey.name).toBe('READY');
      await t.cmd({ type: 'click', listIndex: 0 });
      expect(t.app.journey.name).toBe('WALK');
    });
  });

  describe('planning origin (hud-design S12 gpsWait)', () => {
    /** The mock, with a one-shot that can be made to fail (no fix). */
    function flakyOnce(mock: MockGps, ok: { value: boolean }): LocationSource {
      return {
        name: 'flaky',
        start: (o) => mock.start(o),
        stop: () => mock.stop(),
        once: async (): Promise<Fix | null> => (ok.value ? mock.once() : null),
        onFix: (cb) => mock.onFix(cb),
        pump: (now, ctx) => mock.pump(now, ctx),
      };
    }

    async function toDestinations(ok: { value: boolean }) {
      const t = await setup({ speed: 1, location: (m) => flakyOnce(m, ok) });
      await t.cmd({ type: 'click' });
      await t.cmd({ type: 'click', listIndex: 1 });
      expect(t.label()).toBe('destinations:recent');
      return t;
    }

    it('a fix older than PLAN_FIX_MAX_AGE_S is not used: a fresh one-shot fix is planned from', async () => {
      const ok = { value: true };
      const t = await toDestinations(ok);
      const bootFixAt = t.app.journey.gps.last!.at;
      t.advance(10 * 60_000);
      await t.cmd({ type: 'click', listIndex: 0 });
      expect(t.app.journey.name).toBe('READY');
      expect(t.app.journey.planRequestedAt! - bootFixAt).toBeGreaterThanOrEqual(10 * 60_000);
      expect(t.app.journey.gps.last!.at).toBe(t.clock.now());
    });

    it('without a fresh fix: gpsWait, then "use last position" only after 30 s and within 5 min', async () => {
      const ok = { value: true }; // the boot one-shot works…
      const t = await toDestinations(ok);
      expect(t.app.journey.gps.last).toBeDefined();
      ok.value = false; // …then the GPS goes quiet
      t.advance(2 * 60_000); // boot fix is now 2 min old: stale for planning, fine as a cached fix
      await t.cmd({ type: 'click', listIndex: 0 });
      expect(t.app.journey.name).toBe('IDLE');
      await wait(GPS_WAIT_SHOW_MS + 50);
      await flush();
      expect(t.label()).toBe('system:gpsWait');
      await t.cmd({ type: 'click' });
      expect(t.app.journey.name).toBe('IDLE'); // not yet offered
      t.advance(31_000);
      await t.cmd({ type: 'click' });
      expect(t.app.journey.name).toBe('READY');
    });

    it('double-tap on gpsWait drops the pending destination', async () => {
      const ok = { value: true };
      const t = await toDestinations(ok);
      ok.value = false;
      t.advance(2 * 60_000);
      await t.cmd({ type: 'click', listIndex: 0 });
      await wait(GPS_WAIT_SHOW_MS + 50);
      await flush();
      await t.cmd({ type: 'doubleClick' });
      expect(t.label()).toBe('destinations:recent');
      ok.value = true;
      t.advance(1000);
      await wait(50);
      expect(t.app.journey.name).toBe('IDLE');
    });
  });
});
