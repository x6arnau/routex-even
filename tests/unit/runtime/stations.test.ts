// Runtime side of slice 6 (src/runtime/app.ts): the S8 get-off P1 rebuild, the P5 assumed-boarding
// banner and its undo through menu item 3, the S9 / S10 station logs the HUD scenarios assert, and
// the lift preference from `routex.settings` reaching routeChosen.
import { afterEach, describe, expect, it } from 'vitest';
import { FakeClock } from '../../../src/dev/fake-clock';
import { createFixtureProviders, FixtureData, loadScenario } from '../../../src/dev/fixture-client';
import { replayScenario, type ReplayOptions } from '../../../src/dev/scenario-runner';
import { seedPlaces } from '../../../src/dev/seed';
import type { HudRenderState } from '../../../src/glasses/types';
import { MockGps } from '../../../src/location/mock-gps';
import { RoutexApp } from '../../../src/runtime/app';
import { journeyPrefs, loadSettings, setPreferLift } from '../../../src/store/settings';
import { createStore, memoryBackend, type Store } from '../../../src/store/storage';

const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};

let app: RoutexApp | null = null;
afterEach(() => app?.stop());

async function setup(scenario = 'espanya-sagrada', lang: 'en' | 'es' = 'en', prepare?: (store: Store) => void) {
  const data = new FixtureData(await loadScenario(scenario));
  const clock = new FakeClock(data.startMs, 0, () => 0);
  const store = createStore(memoryBackend());
  seedPlaces(store, 'demo', data.scenario);
  prepare?.(store);
  const frames: HudRenderState[] = [];
  const logs: string[] = [];
  const mock = new MockGps({ mode: 'route', origin: data.scenario.origin.location, seed: 1, startMs: data.startMs, now: () => clock.now() });
  app = new RoutexApp({
    clock,
    providers: createFixtureProviders(data, { now: () => clock.now() }),
    location: mock,
    store,
    lang,
    render: async (s) => void frames.push(s),
    imagesHealthy: () => true,
    shutdown: async () => {},
    log: (l) => logs.push(l),
    warn: (l) => logs.push(`warn ${l}`),
    frozen: true,
  });
  await app.start();
  await flush();
  const last = () => frames[frames.length - 1];
  const cmd = async (c: Parameters<RoutexApp['handleCommand']>[0]) => {
    app!.handleCommand(c);
    await flush();
  };
  /** The dev `checkpoint=` path: replay, freeze the clock there, load. */
  const checkpoint = async (id: string, options: ReplayOptions = {}) => {
    const r = replayScenario(data, id, options);
    expect(r.reached, id).toBe(true);
    clock.set(r.now);
    app!.load(r.state, { page: r.page });
    await flush();
    return r;
  };
  return { app: app!, store, frames, logs, last, cmd, checkpoint };
}

describe('S8: get-off alert and assumed boarding', () => {
  it('get-off: the P1 bordered banner is a rebuild (variant getOff) with the I-am-off footer', async () => {
    const t = await setup();
    await t.checkpoint('onboard-getoff');
    expect(t.last().screen).toBe('onBoard');
    expect(t.last().variant).toBe('getOff');
    expect(t.last().textContents.banner).toContain('▼ Get off next · change to [L5]');
    expect(t.last().textContents.foot).toContain("Click: I'm off");
    expect(t.last().layout.text.find((d) => d.containerName === 'banner')?.borderWidth).toBeGreaterThan(0);
  });

  it('assumed: P5 `Not on it? Menu: Next train`; menu item 3 undoes it → S7', async () => {
    const t = await setup('espanya-sagrada', 'es');
    await t.checkpoint('onboard-assumed');
    expect(t.logs).toContain('boarded=assumed');
    expect(t.logs).toContain('assumed-banner=1');
    expect(t.last().textContents.banner).toContain('¿No subiste? Menú: Siguiente tren');
    expect(t.last().textContents.foot).toContain('¿En el tren? Clic: sí');
    await t.cmd({ type: 'menu', itemID: 3 });
    expect(t.app.journey.name).toBe('WAITING');
    expect(t.last().screen).toBe('platform');
    expect(t.logs).toContain('alert=next_train outcome=missed');
    expect(t.last().textContents.banner).not.toContain('¿No subiste?');
  });

  it('a click on S8 confirms an assumed boarding and clears the banner', async () => {
    const t = await setup();
    await t.checkpoint('onboard-assumed');
    // The journey click waits for the menu tap guard (350 ms of real time).
    await t.cmd({ type: 'click' });
    await new Promise((r) => setTimeout(r, 400));
    await flush();
    expect(t.app.journey.ride?.boarded).toBe('confirmed');
    expect(t.logs).toContain('assumed-banner=0');
    expect(t.last().textContents.foot).toContain('Click: next stop');
  });
});

describe('S9 / S10 station logs (HUD scenarios assert them)', () => {
  it('S9 in-station transfer at Diagonal: walk minutes, curated hint, next trains', async () => {
    const t = await setup();
    await t.checkpoint('transfer');
    const line = t.logs.find((l) => l.startsWith('transfer in-station'));
    expect(line).toMatch(/^transfer in-station from=L3 to=L5 walkMin=\d+ hint=1 source=curated next=[1-9]/);
    expect(t.last().textContents.title).toContain("Change to [L5] → Vall d'Hebron");
  });

  it('S10 with the lift preference: the lift exit, logged with pref=1', async () => {
    const t = await setup();
    await t.checkpoint('exit', { prefs: { preferLift: true } });
    expect(t.logs.find((l) => l.startsWith('exit '))).toMatch(/^exit name=Provença kind=elevator lift=1 source=TMB pref=1 then=walk$/);
    expect(t.last().textContents.title).toContain('Exit via: Provença (lift)');
  });

  it('FT3 (FGC): the exit at Les Tres Torres comes from the OSM extract', async () => {
    const t = await setup('ft3-gracia');
    await t.checkpoint('EXITING');
    expect(t.logs.find((l) => l.startsWith('exit '))).toMatch(/^exit name=.+ kind=\w+ lift=[01] source=OSM pref=0 then=walk$/);
    expect(t.last().textContents.detail).toContain('Source: © OSM');
  });
});

describe('lift preference setting (routex.settings)', () => {
  it('defaults off; set on, routeChosen carries prefs.preferLift', async () => {
    const t = await setup('espanya-sagrada', 'en', (store) => setPreferLift(store, true));
    expect(loadSettings(t.store).preferLift).toBe(true);
    expect(journeyPrefs(createStore(memoryBackend()))).toEqual({});
    await t.cmd({ type: 'click' });
    await t.cmd({ type: 'click', listIndex: 1 });
    await t.cmd({ type: 'click', listIndex: 0 });
    await t.cmd({ type: 'click', listIndex: 0 });
    expect(t.app.journey.name).toBe('WALK');
    expect(t.app.journey.prefs).toEqual({ preferLift: true });
  });
});
