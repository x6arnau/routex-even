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
import type { Fix, JourneyState } from '../../../src/engine/types';
import { createStore, memoryBackend } from '../../../src/store/storage';
import { DEFAULT_CONFIG } from '../../../src/engine/config';
import { rideEstimate, rideOffsets } from '../../../src/engine/timing';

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
    // Menu Reroute (#8): REROUTING now, the fixture /walk answers and guidance continues in WALK.
    await t.cmd({ type: 'menu', itemID: 2 });
    expect(t.logs).toContain('state=REROUTING');
    expect(t.logs.some((l) => /^walk result leg=0 source=/.test(l))).toBe(true);
    expect(t.app.journey.name).toBe('WALK');
    // A second one within REROUTE_MANUAL_MIN_S only shows `Rerouting in Ns` (R4).
    await t.cmd({ type: 'menu', itemID: 2 });
    expect(t.app.journey.name).toBe('WALK');
    expect(t.last().textContents.banner).toMatch(/Rerouting in \d+s/);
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

  describe('real time on the HUD (hud-design S4, S6, S7, S9, §10, §11)', () => {
    async function loaded(checkpoint: string, patch: (state: JourneyState) => JourneyState = (x) => x) {
      const data = new FixtureData(await loadScenario('espanya-sagrada'));
      const replayed = replayScenario(data, checkpoint);
      const t = await setup({ startMs: replayed.now });
      t.app.load(patch(replayed.state), { page: 'journey' });
      await flush();
      return { ...t, replayed };
    }
    const count = (logs: string[], re: RegExp) => logs.filter((l) => re.test(l)).length;

    it('assumed boarding on resume raises get_ready in the same step: get_ready shows, then the assumed undo banner', async () => {
      const data = new FixtureData(await loadScenario('espanya-sagrada'));
      const replayed = replayScenario(data, 'platform-l3');
      const t = await setup({ startMs: replayed.now, speed: 1 });
      const leg = replayed.state.itinerary!.legs[replayed.state.legIndex];
      const offsets = rideOffsets(leg);
      // A departure long enough ago that, boarded then, 2 stops are left now (resume after a pause).
      let ago = 0;
      for (let x = 0; x < leg.end - leg.start; x += 5_000) {
        if (rideEstimate({ t0: replayed.now - x, deltaMs: 0 }, offsets, replayed.now, DEFAULT_CONFIG).stopsRemaining === DEFAULT_CONFIG.GET_READY_STOPS) {
          ago = x;
          break;
        }
      }
      expect(ago).toBeGreaterThan(DEFAULT_CONFIG.BOARD_GRACE_S * 1000);
      const target = { legIndex: replayed.state.legIndex, at: replayed.now - ago, realtime: false, locked: true };
      t.app.load({ ...replayed.state, target }, { page: 'journey' });
      // The tick before the checkpoint's realtime answer lands (it would retarget to a live train).
      t.app.dispatch({ type: 'tick', now: t.clock.now() });
      await flush();
      expect(t.logs).toContain('alert=boarded_assumed undo=120s');
      expect(t.logs.filter((l) => l === 'assumed-banner=1')).toHaveLength(1);
      expect(t.last().textContents.banner).toContain('Get ready');
      t.advance(7_000); // get_ready lasts 6 s
      (t.app as unknown as { onTick(now: number): void }).onTick(t.clock.now());
      await flush();
      expect(t.last().textContents.banner).toMatch(/Next train/);
      expect(t.logs.filter((l) => l === 'assumed-banner=1')).toHaveLength(1);
    });

    it('a loaded checkpoint fetches its station at once, with the clock frozen (no tick)', async () => {
      const t = await loaded('approach');
      await flush();
      expect(t.logs.filter((l) => l.startsWith('realtime fetch key=1:322:L3 '))).toHaveLength(1);
      expect(t.logs).not.toContain('effect=refreshRealtime');
    });

    for (const [checkpoint, screen] of [['approach', 'approach'], ['platform-l3', 'platform'], ['transfer', 'transfer']] as const) {
      it(`long press on ${screen} refreshes the station’s real time at once`, async () => {
        const t = await loaded(checkpoint);
        expect(t.label()).toBe(screen);
        await t.cmd({ type: 'longPress' });
        expect(t.logs).toContain('effect=refreshRealtime');
        await flush();
        expect(t.logs.some((l) => /^realtime fetch key=\d+:\d+:L\d+ /.test(l))).toBe(true);
      });
    }

    it('long press elsewhere (S4, S1, the overview) does not poll', async () => {
      const t = await loaded('walk-start');
      await t.cmd({ type: 'longPress' });
      await t.cmd({ type: 'doubleClick' });
      await t.cmd({ type: 'longPress' });
      const s = await loaded('approach');
      await s.cmd({ type: 'menu', itemID: 1 });
      expect(s.label()).toBe('overview');
      await s.cmd({ type: 'longPress' });
      expect([...t.logs, ...s.logs]).not.toContain('effect=refreshRealtime');
    });

    it('menu 3 on S4: answers at once, fetches the upcoming boarding station once, then answers with that data', async () => {
      const t = await loaded('walk-start');
      await t.cmd({ type: 'menu', itemID: 3 });
      expect(t.logs).toContain('effect=fetchRealtimeOnce');
      await flush();
      expect(t.logs.some((l) => /^realtime fetch key=1:322:L3 once=1 /.test(l))).toBe(true);
      expect(count(t.logs, /^alert=next_train outcome=(info|none)$/)).toBe(2);
      expect(t.app.journey.nextTrainReq).toBeUndefined();
    });

    /** Ticks until the engine reports a missed train (schedule only: an empty real-time answer). */
    async function untilMissed(t: Awaited<ReturnType<typeof loaded>>) {
      const key = '1:322:L3';
      t.app.dispatch({ type: 'arrivals', now: t.replayed.now, key, arrivals: [] });
      for (let i = 1; i < 1500 && !t.logs.some((l) => l.startsWith('alert=departure_missed')); i++) {
        t.app.dispatch({ type: 'tick', now: t.replayed.now + i * 1000 });
      }
      await flush();
      return t.logs.find((l) => l.startsWith('alert=departure_missed'));
    }
    const shown = (t: { frames: HudRenderState[] }) => t.frames.some((f) => Object.values(f.textContents).some((x) => /miss it/.test(x)));

    it('S6: a missed train logs `alert=departure_missed next=hh:mm` and shows `You’ll miss it · next …`', async () => {
      const t = await loaded('approach');
      expect(await untilMissed(t)).toMatch(/^alert=departure_missed next=\d{2}:\d{2}$/);
      expect(shown(t)).toBe(true);
    });

    it('S4 (WALK, e.g. after leaving the station area): the retarget stays silent, no missed banner', async () => {
      // Back on the walk, far enough from the station that the tick does not re-enter AT_STATION.
      const t = await loaded('approach', (state) => ({ ...state, name: 'WALK', walk: { ...state.walk!, progressM: 0 } }));
      expect(t.label()).toBe('walk');
      expect(await untilMissed(t)).toMatch(/^alert=departure_missed next=\d{2}:\d{2} shown=0$/);
      expect(t.app.journey.name).toBe('WALK');
      expect(shown(t)).toBe(false);
    });
  });
});
