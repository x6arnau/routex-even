// Runtime reroute wiring with fake timers (testing §1: fake timers only in runtime tests):
// the real ticker, mock GPS (`offroute=`), fixture /walk and the engine together keep automatic
// reroutes ≥ 15 s apart (back-off 15 → 30 s on errors), apply new routes, show the P4 banners,
// and long press on S4 repeats the current instruction (simulator 0.9.5 delivers no long press).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeClock } from '../../../src/dev/fake-clock';
import { createFixtureProviders, FixtureData, loadScenario, type FixtureClientOptions } from '../../../src/dev/fixture-client';
import { seedPlaces } from '../../../src/dev/seed';
import type { HudRenderState } from '../../../src/glasses/types';
import { MockGps } from '../../../src/location/mock-gps';
import { MENU_TAP_GUARD_MS, RoutexApp } from '../../../src/runtime/app';
import { createStore, memoryBackend } from '../../../src/store/storage';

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

async function start(mockOptions: { offrouteM?: number; offrouteHoldM?: number; reverseM?: number; gapS?: [number, number]; speedMps?: number; headingOff?: boolean }, fixture: Partial<FixtureClientOptions> = {}) {
  const clock = new FakeClock(data.startMs, 1, () => Date.now());
  const store = createStore(memoryBackend());
  seedPlaces(store, 'demo', data.scenario);
  const frames: HudRenderState[] = [];
  const logs: string[] = [];
  const mock = new MockGps({ mode: 'route', origin: data.scenario.origin.location, seed: 1, startMs: data.startMs, now: () => clock.now(), ...mockOptions });
  app = new RoutexApp({
    clock,
    providers: createFixtureProviders(data, { now: () => clock.now(), ...fixture }),
    location: mock,
    store,
    lang: 'en',
    render: async (s) => void frames.push(s),
    imagesHealthy: () => true,
    shutdown: async () => {},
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
  await cmd({ type: 'click', listIndex: 1 });
  await cmd({ type: 'click', listIndex: 0 });
  await cmd({ type: 'click', listIndex: 0 });
  expect(app.journey.name).toBe('WALK');
  const offRoutes = () => logs.flatMap((l) => (l.match(/^alert=off_route n=\d+ t=(\d+)$/) ? [Number(l.match(/t=(\d+)/)![1])] : []));
  return { app: app!, logs, frames, cmd, clock, offRoutes, last: () => frames[frames.length - 1] };
}

describe('runtime reroute (mock GPS offroute=150)', () => {
  it('one automatic reroute: REROUTING once, the new route applied, P4 banners shown then cleared', async () => {
    const t = await start({ offrouteM: 150 });
    const before = t.app.journey.itinerary!.legs[0].geometry;
    await vi.advanceTimersByTimeAsync(300_000);
    expect(t.offRoutes()).toHaveLength(1);
    expect(t.logs.filter((l) => l === 'state=REROUTING')).toHaveLength(1);
    expect(t.logs.some((l) => /^walk result leg=0 source=valhalla reroute=1$/.test(l))).toBe(true);
    expect(t.app.journey.reroute).toMatchObject({ count: 1, failures: 0 });
    // Rerouted at once (no cooldown pending): `Recalculando...` until the new route, then none.
    expect(t.logs).toEqual(expect.arrayContaining(['route-banner=walk.rerouting', 'route-banner=none']));
    expect(t.logs).toContain('state=AT_STATION');
    // The walk leg (and the approach that followed it) runs on the new geometry.
    const legs = t.app.journey.itinerary!.legs;
    expect(legs[0].geometry).not.toBe(before);
  });

  it('failing /walk: retries no sooner than 15 s, then backs off to 30 s; never two within 15 s', async () => {
    // A long excursion (40 m off for 200 m ≈ 140 s) so the back-off has room for ≥ 3 attempts.
    const t = await start({ offrouteM: 150, offrouteHoldM: 200 }, { fail: { route: 'walk', code: 'UPSTREAM_ERROR' } });
    await vi.advanceTimersByTimeAsync(300_000);
    const times = t.offRoutes();
    expect(times.length).toBeGreaterThanOrEqual(3);
    const gaps = times.slice(1).map((x, i) => x - times[i]);
    expect(gaps[0]).toBeGreaterThanOrEqual(15_000);
    expect(gaps[1]).toBeGreaterThanOrEqual(30_000);
    expect(gaps.every((g) => g >= 15_000)).toBe(true);
    expect(t.logs).toContain('route-banner=walk.rerouteFailed');
    expect(t.logs.some((l) => l.startsWith('alert=reroute_failed code=UPSTREAM_ERROR'))).toBe(true);
    expect(t.app.journey.name).not.toBe('REROUTING');
  });
});

describe('runtime turn around (mock GPS reverse=120)', () => {
  it('the walker reverses: `Turn around` banner, then a reroute leads forward again', async () => {
    const t = await start({ reverseM: 120 });
    await vi.advanceTimersByTimeAsync(150_000);
    expect(t.logs).toContain('alert=turn_around');
    const turned = t.logs.indexOf('route-banner=walk.turnAround');
    expect(turned).toBeGreaterThanOrEqual(0);
    const shown = t.frames.some((f) => f.screen === 'walk' && /Turn around/.test(f.textContents.banner ?? ''));
    expect(shown).toBe(true);
    // Walking back ≥ 30 m counts as off route: one reroute leads forward again, then no banner.
    const result = t.logs.findIndex((l, i) => i > turned && /^walk result leg=0 source=\w+ reroute=1$/.test(l));
    expect(result).toBeGreaterThan(turned);
    expect(t.logs.slice(result).includes('route-banner=none')).toBe(true);
    expect(t.app.journey.reroute?.count).toBeGreaterThanOrEqual(1);
  });
});

describe('O7: GPS gap on S4 (mock GPS gpsGap=60-100)', () => {
  it('no reroute; after FIX_LOST_S the P7 `No GPS · Ns ago` banner, S4 kept; cleared when fixes return', async () => {
    const t = await start({ gapS: [60, 100] });
    await vi.advanceTimersByTimeAsync(80_000);
    expect(t.app.journey.name).toBe('WALK');
    expect(t.app.journey.gps.state).toBe('lost');
    expect(t.logs).toContain('gps-banner=gpsLost');
    expect(t.last().screen).toBe('walk');
    expect(t.last().textContents.banner).toMatch(/^No GPS · \d+s ago$/);
    expect(t.offRoutes()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(25_000);
    expect(t.logs).toContain('gps-banner=none');
    expect(t.offRoutes()).toHaveLength(0);
  });
});

describe('long press on S4 repeats the current instruction (navigation-engine §5.3)', () => {
  it('shows the full instruction for 5 s at textColor 4, with no state change', async () => {
    const t = await start({});
    await vi.advanceTimersByTimeAsync(20_000);
    const state = t.app.journey;
    await t.cmd({ type: 'longPress' }, 10);
    expect(t.logs).toContain('alert=repeat');
    expect(t.app.journey.walk).toBe(state.walk);
    const frame = t.last();
    expect(frame.textContents.banner).toMatch(/^(Turn|Bear|Sharp|Continue|Walk along|Enter the metro|Arrive)/);
    expect(frame.textColors?.banner).toBe(4);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(t.last().textColors?.banner ?? 2).toBe(2);
    // A click on S4 still opens the overview after the tap guard.
    await t.cmd({ type: 'click' }, MENU_TAP_GUARD_MS + 50);
    expect(t.last().screen).toBe('overview');
  });
});

describe('long press while a P2–P4 banner holds the slot', () => {
  it('REROUTING: no queued repeat (`alert=repeat shown=0`), click feedback instead, `Rerouting...` stays', async () => {
    // The /walk never answers: REROUTING lasts until the 8 s timeout.
    const t = await start({ offrouteM: 150 }, { hold: 'walk' });
    for (let i = 0; i < 400 && t.app.journey.name !== 'REROUTING'; i++) await vi.advanceTimersByTimeAsync(500);
    expect(t.app.journey.name).toBe('REROUTING');
    await vi.advanceTimersByTimeAsync(600);
    const before = t.last();
    expect(before.textContents.banner).toBe('Rerouting...');
    await t.cmd({ type: 'longPress' }, 30);
    expect(t.logs).toContain('alert=repeat shown=0');
    expect(t.logs).not.toContain('alert=repeat');
    const after = t.last();
    expect(after.textContents.banner).toBe('Rerouting...');
    // Visible feedback: the header is raised one brightness level.
    expect(after.textColors?.hdr ?? 4).toBeGreaterThanOrEqual(before.textColors?.hdr ?? 0);
    expect(after).not.toBe(before);
    // When the reroute ends (timeout → `No new route`), the press does not surface later.
    await vi.advanceTimersByTimeAsync(20_000);
    expect(t.logs).toContain('route-banner=walk.rerouteFailed');
    expect(t.logs).not.toContain('alert=repeat');
  });
});

describe('no heading at the start of a leg (hud-design S4 "No heading", engine §6.1 row 3)', () => {
  it('standing still with heading off: P7 `Start walking · it will orient itself` and a cardinal first instruction; both go once walking', async () => {
    // speedMps 0 is not allowed by the mock; a very slow walker keeps v < 0.7 m/s (no GPS course).
    const t = await start({ headingOff: true, speedMps: 0.3 });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(t.logs).toContain('start-hint=1');
    const frame = t.last();
    expect(frame.screen).toBe('walk');
    expect(frame.textContents.banner).toBe('Start walking · it will orient itself');
    expect(frame.textContents.instr).toMatch(/Head (N|NE|E|SE|S|SW|W|NW)\son /);
    await vi.advanceTimersByTimeAsync(200_000);
    expect(t.logs).toContain('start-hint=0');
    expect(t.last().textContents.instr ?? '').not.toMatch(/Head (N|NE|E|SE|S|SW|W|NW)\son /);
  });

  it('walking with a GPS course: no start hint', async () => {
    const t = await start({});
    await vi.advanceTimersByTimeAsync(30_000);
    expect(t.last().textContents.banner ?? '').not.toBe('Start walking · it will orient itself');
  });
});
