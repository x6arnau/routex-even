// Runtime side of slice 7 (src/runtime/app.ts + store/journey-store.ts + runtime/lifecycle.ts):
// a cold start with a saved journey (seeded exactly like the dev `seedJourney=` param), the S12
// resuming card, the reconciled screen and its banner / footer, the expired and corrupt seeds,
// FOREGROUND hints that never rebuild, SYSTEM_EXIT, keep-alive and End route clearing storage.
import { afterEach, describe, expect, it } from 'vitest';
import { FakeClock } from '../../../src/dev/fake-clock';
import { createFixtureProviders, FixtureData, loadScenario } from '../../../src/dev/fixture-client';
import { seedPlaces } from '../../../src/dev/seed';
import { loadJourneyFixture, seedJourney } from '../../../src/dev/seed-journey';
import { DEFAULT_CONFIG as CFG } from '../../../src/engine/config';
import { pageKey } from '../../../src/runtime/render-loop';
import type { HudRenderState } from '../../../src/glasses/types';
import { MockGps } from '../../../src/location/mock-gps';
import { MENU_TAP_GUARD_MS, RoutexApp } from '../../../src/runtime/app';
import { SAVE_DEBOUNCE_MS } from '../../../src/store/journey-store';
import { createStore, memoryBackend, STORAGE_KEYS } from '../../../src/store/storage';

const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

let app: RoutexApp | null = null;
afterEach(() => app?.stop());

async function setup(journey: string | null, lang: 'en' | 'es' = 'en') {
  const data = new FixtureData(await loadScenario('espanya-sagrada'));
  let real = 0;
  const clock = new FakeClock(data.startMs, 1, () => real);
  const backend = memoryBackend();
  const store = createStore(backend);
  seedPlaces(store, 'demo', data.scenario);
  const seedLogs: string[] = [];
  if (journey) {
    const fixture = await loadJourneyFixture(journey);
    expect(fixture, journey).toBeDefined();
    const seeded = seedJourney(store, fixture!, data, clock);
    expect(seeded.ok, seeded.line).toBe(true);
    seedLogs.push(seeded.line);
  }
  const frames: HudRenderState[] = [];
  const logs: string[] = [];
  const keepAlive: string[] = [];
  let exits = 0;
  const mock = new MockGps({ mode: 'route', origin: data.scenario.origin.location, seed: 1, startMs: clock.now(), now: () => clock.now() });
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
    keepAlive: { activate: () => keepAlive.push('on'), deactivate: () => keepAlive.push('off') },
    onExit: () => void exits++,
  });
  await app.start();
  await flush();
  const last = () => frames[frames.length - 1];
  const label = () => `${last().screen}${last().variant ? `:${last().variant}` : ''}`;
  const cmd = async (c: Parameters<RoutexApp['handleCommand']>[0]) => {
    app!.handleCommand(c);
    await flush();
  };
  /** Fake (= real, speed 1) time passes; the ticker catches up on its next 250 ms wake. */
  const advance = async (ms: number) => {
    real += ms;
    await wait(300);
    await flush();
  };
  const saved = () => {
    const raw = backend.getItem(STORAGE_KEYS.activeJourney);
    return raw === null ? null : (JSON.parse(raw) as { v: number; savedAt: number; journey: { name: string; ride?: { resumeCheck?: boolean } } });
  };
  /** The boot card is the attribution splash on every cold start: a click ends it (the 5 s timer is off when frozen). */
  const leaveSplash = async () => {
    expect(label()).toBe('system:boot');
    await cmd({ type: 'click' });
  };
  return { app: app!, data, clock, frames, logs, seedLogs, keepAlive, exits: () => exits, last, label, cmd, advance, saved, leaveSplash };
}

describe('cold restore (§18.3)', () => {
  it('onboard-l5: boot splash, S12 resuming, then S8 asking to confirm the stop with `Route resumed · check your stop`', async () => {
    const t = await setup('onboard-l5');
    expect(t.seedLogs[0]).toMatch(/^seed journey=onboard-l5 state=ON_BOARD leg=3 savedAgoS=40$/);
    expect(t.logs).toContain('journey found state=ON_BOARD leg=3 ageS=40');
    // The engine is PAUSED under the boot card, which stays the attribution splash (data-sources.md).
    expect(t.app.journey.name).toBe('PAUSED');
    expect(t.label()).toBe('system:boot');
    expect(t.frames[0].variant).toBe('boot');
    expect(t.keepAlive).toEqual(['on']);
    const seededAt = t.saved()!.savedAt;
    await t.leaveSplash();
    expect(t.label()).toBe('system:resuming');
    expect(t.last().textContents.title).toBe('Resuming route...');
    // The mock GPS is silent underground: RESTORE_WAIT_S later the ride is reconciled without a fix.
    await t.advance(CFG.RESTORE_WAIT_S * 1000);
    expect(t.app.journey.name).toBe('ON_BOARD');
    expect(t.logs).toContain('resume from=ON_BOARD to=ON_BOARD cold=1 fix=0 check=1');
    expect(t.label()).toBe('onBoard');
    expect(t.last().textContents.foot).toBe('Next stop right? Click: yes');
    expect(t.last().textContents.banner).toBe('Route resumed · check your stop');
    expect(t.last().textContents.title).toMatch(/^Next: /);
    // Eager save of the reconciled state: only the post-reconcile save carries resumeCheck, and it is newer than the seed.
    await wait(SAVE_DEBOUNCE_MS + 50);
    expect(t.saved()?.journey.name).toBe('ON_BOARD');
    expect(t.saved()?.journey.ride?.resumeCheck).toBe(true);
    expect(t.saved()!.savedAt).toBeGreaterThan(seededAt);
    expect(t.saved()?.v).toBe(2);
    // The click (after the menu tap guard) confirms the stop: the normal footer comes back.
    await t.cmd({ type: 'click' });
    await wait(MENU_TAP_GUARD_MS + 50);
    await flush();
    expect(t.app.journey.ride?.resumeCheck).toBeUndefined();
    expect(t.app.journey.ride?.boarded).toBe('confirmed');
    expect(t.last().textContents.foot).toBe('Click: next stop');
  });

  it('onboard-l5 in Spanish: `¿Próxima correcta? Clic: sí`', async () => {
    const t = await setup('onboard-l5', 'es');
    await t.leaveSplash();
    await t.advance(CFG.RESTORE_WAIT_S * 1000);
    expect(t.last().textContents.foot).toBe('¿Próxima correcta? Clic: sí');
    expect(t.last().textContents.banner).toBe('Ruta reanudada · comprueba la parada');
  });

  it('reconciled while the splash is up: leaving it shows S8 directly, with the held `Route resumed` banner', async () => {
    const t = await setup('onboard-l5');
    await t.advance(CFG.RESTORE_WAIT_S * 1000);
    expect(t.app.journey.name).toBe('ON_BOARD');
    expect(t.logs).toContain('resume from=ON_BOARD to=ON_BOARD cold=1 fix=0 check=1');
    expect(t.label()).toBe('system:boot');
    await t.leaveSplash();
    expect(t.label()).toBe('onBoard');
    expect(t.last().textContents.banner).toBe('Route resumed · check your stop');
    expect(t.last().textContents.foot).toBe('Next stop right? Click: yes');
  });

  it('transfer-diagonal: S12 resuming → S9 (the transfer timer has not run out)', async () => {
    const t = await setup('transfer-diagonal');
    await t.leaveSplash();
    expect(t.label()).toBe('system:resuming');
    await t.advance(CFG.RESTORE_WAIT_S * 1000);
    expect(t.app.journey.name).toBe('TRANSFER');
    expect(t.label()).toBe('transfer');
    expect(t.logs).toContain('resume from=TRANSFER to=TRANSFER cold=1 fix=0 check=0');
    // P7 `Route resumed` unless a higher banner holds the slot (here the P3 departure status, §11).
    expect(t.last().textContents.banner).toMatch(/^(Route resumed|Only just .*|Run .*)$/);
  });

  it('expired-4h: discarded; boot card, then S1 with `Route ended` (not first run), the key gone', async () => {
    const t = await setup('expired-4h');
    expect(t.logs).toContain('journey discarded reason=expired detail=age ageMin=241');
    expect(t.saved()).toBeNull();
    expect(t.app.journey.name).toBe('IDLE');
    expect(t.label()).toBe('system:boot');
    await t.cmd({ type: 'click' });
    expect(t.label()).toBe('home');
    expect(t.logs).toContain('home-note=ended');
    expect(t.last().textContents.info).toContain('Route ended');
    // No journey items on S1.
    expect(t.last().listItems?.list.some((i) => i.includes('Resume'))).toBe(false);
    expect(t.keepAlive).toEqual([]);
  });

  it('corrupt: discarded without an error; boot card, then plain S1', async () => {
    const t = await setup('corrupt');
    expect(t.logs).toContain('journey discarded reason=corrupt detail=json');
    expect(t.logs.filter((l) => l.startsWith('warn'))).toEqual([]);
    expect(t.saved()).toBeNull();
    await t.cmd({ type: 'click' });
    expect(t.label()).toBe('home');
    expect(t.last().textContents.info).not.toContain('Route ended');
  });

  it('double-tap on the resuming card → S1 with Resume / End route; End route clears storage (J10)', async () => {
    const t = await setup('onboard-l5');
    await t.leaveSplash();
    await t.cmd({ type: 'doubleClick' });
    expect(t.label()).toBe('home');
    const items = t.last().listItems?.list ?? [];
    expect(items[0]).toContain('Resume');
    expect(items[items.length - 1]).toContain('End route');
    await t.cmd({ type: 'click', listIndex: items.length - 1 });
    expect(t.label()).toBe('system:endConfirm');
    await t.cmd({ type: 'click' });
    expect(t.app.journey.name).toBe('IDLE');
    expect(t.label()).toBe('home');
    expect(t.saved()).toBeNull();
    expect(t.logs).toContain('journey cleared reason=ended');
    expect(t.keepAlive).toEqual(['on', 'off']);
  });
});

describe('lifecycle hints in the runtime (J9)', () => {
  it('FOREGROUND_EXIT saves now; FOREGROUND_ENTER / EXIT never change the state or rebuild', async () => {
    const t = await setup('transfer-diagonal');
    await t.leaveSplash();
    await t.advance(CFG.RESTORE_WAIT_S * 1000);
    expect(t.app.journey.name).toBe('TRANSFER');
    const before = t.app.journey;
    const keyBefore = pageKey(t.last());
    await t.cmd({ type: 'foregroundEnter' });
    await t.cmd({ type: 'foregroundExit' });
    await t.cmd({ type: 'foregroundEnter' });
    expect(t.app.journey).toBe(before);
    expect(pageKey(t.last())).toBe(keyBefore);
    expect(t.logs).toContain('lifecycle hint=foregroundExit saved=1');
    expect(t.logs).toContain('journey saved reason=foregroundExit state=TRANSFER leg=3');
    expect(t.saved()?.journey.name).toBe('TRANSFER');
  });

  it('SYSTEM_EXIT: synchronous save, keep-alive off, ticker stopped, host events released', async () => {
    const t = await setup('transfer-diagonal');
    await t.leaveSplash();
    await t.advance(CFG.RESTORE_WAIT_S * 1000);
    await t.cmd({ type: 'systemExit' });
    expect(t.logs).toContain('lifecycle exit=system saved=1');
    expect(t.saved()?.journey.name).toBe('TRANSFER');
    expect(t.keepAlive).toEqual(['on', 'off']);
    expect(t.exits()).toBe(1);
    const now = t.app.journey.now;
    const frames = t.frames.length;
    await t.advance(5 * 60_000);
    expect(t.app.journey.now).toBe(now);
    // An answer still in flight at the exit (here End route, as a late event would arrive through
    // the runner's dispatch) steps nothing, saves nothing, renders nothing.
    const state = t.app.journey;
    t.app.dispatch({ type: 'menu', now: now + 1000, itemID: 5 });
    t.app.dispatch({ type: 'alerts', now: now + 1000, alerts: [] });
    t.app.handleCommand({ type: 'click' });
    await wait(SAVE_DEBOUNCE_MS + 50);
    await flush();
    expect(t.app.journey).toBe(state);
    expect(t.saved()?.journey.name).toBe('TRANSFER');
    expect(t.frames.length).toBe(frames);
  });

  it('ABNORMAL_EXIT saves too (reason abnormalExit)', async () => {
    const t = await setup('onboard-l5');
    await t.cmd({ type: 'systemExit', abnormal: true });
    expect(t.logs).toContain('journey saved reason=abnormalExit state=ON_BOARD leg=3');
    expect(t.logs).toContain('lifecycle exit=abnormal saved=1');
  });
});
