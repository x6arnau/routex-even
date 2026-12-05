// Phone ↔ glasses (slice 8, architecture §2.1): RoutexApp.handlePhone uses the HUD's engine events
// (plan → destinationSelected, choose → routeChosen with the stored prefs, cancel → back,
// end → menu 5), the snapshot published on the phone bus, places / language / compass changes.
import { afterEach, describe, expect, it } from 'vitest';
import { FakeClock } from '../../../src/dev/fake-clock';
import { createFixtureProviders, FixtureData, loadScenario } from '../../../src/dev/fixture-client';
import { seedPlaces } from '../../../src/dev/seed';
import type { HudRenderState } from '../../../src/glasses/types';
import type { CompassListener } from '../../../src/location/compass';
import { MockGps } from '../../../src/location/mock-gps';
import type { Fix } from '../../../src/engine/types';
import type { LocationSource } from '../../../src/location/types';
import { GPS_WAIT_SHOW_MS } from '../../../src/runtime/app';
import { RoutexApp } from '../../../src/runtime/app';
import { COMPASS_SILENT_MS, journeySnapshot, PhoneLink, searchBias } from '../../../src/runtime/phone-link';
import { addFavourite, asSavedPlace, loadPlaces } from '../../../src/store/places';
import { createPhoneBus } from '../../../src/store/phone-bus';
import { updateSettings } from '../../../src/store/settings';
import { createStore, memoryBackend } from '../../../src/store/storage';
import { initialState } from '../../../src/engine/journey';

const flush = async () => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0));
};

let app: RoutexApp | null = null;
afterEach(() => app?.stop());

function fakeCompass(needsGesture = false): CompassListener & { emit(deg: number): void; starts: number } {
  let cb: ((deg: number, acc?: number) => void) | null = null;
  const c = {
    starts: 0,
    needsGesture,
    get running() {
      return cb !== null;
    },
    start(fn: (deg: number, acc?: number) => void) {
      cb = fn;
      c.starts++;
      return true;
    },
    stop() {
      cb = null;
    },
    emit(deg: number) {
      cb?.(deg, 10);
    },
  };
  return c;
}

async function setup(options: { places?: boolean; needsGesture?: boolean } = {}) {
  const data = new FixtureData(await loadScenario('espanya-sagrada'));
  const clock = new FakeClock(data.startMs, 0, () => 0);
  const store = createStore(memoryBackend());
  if (options.places !== false) seedPlaces(store, 'demo', data.scenario);
  const frames: HudRenderState[] = [];
  const logs: string[] = [];
  const bus = createPhoneBus();
  const compass = fakeCompass(options.needsGesture);
  const timers: Array<{ fn: () => void; ms: number; cleared: boolean }> = [];
  const link = new PhoneLink({
    bus,
    store,
    compass,
    navigatorLanguage: () => 'en-GB',
    log: (l) => logs.push(l),
    setTimer: (fn, ms) => {
      const h = { fn, ms, cleared: false };
      timers.push(h);
      return h;
    },
    clearTimer: (h) => void ((h as { cleared: boolean }).cleared = true),
  });
  const runTimers = () => {
    for (const h of timers.splice(0)) if (!h.cleared) h.fn();
  };
  const mock = new MockGps({ mode: 'static', origin: data.scenario.origin.location, seed: 1, startMs: data.startMs, now: () => clock.now() });
  // The one-shot fix can be made to fail (`gps.ok = false`): planning then waits (S12 gpsWait).
  const gps = { ok: true };
  const location: LocationSource = {
    name: 'flaky',
    start: (o) => mock.start(o),
    stop: () => mock.stop(),
    once: async (): Promise<Fix | null> => (gps.ok ? mock.once() : null),
    onFix: (cb) => mock.onFix(cb),
    pump: (now, ctx) => mock.pump(now, ctx),
  };
  app = new RoutexApp({
    clock,
    providers: createFixtureProviders(data, { now: () => clock.now() }),
    location,
    store,
    lang: 'en',
    render: async (s) => void frames.push(s),
    imagesHealthy: () => true,
    shutdown: async () => undefined,
    log: (l) => logs.push(l),
    warn: (l) => logs.push(`warn ${l}`),
    frozen: true,
    onJourney: (s, info) => link.publish(s, info),
  });
  await app.start();
  link.attach(app);
  await flush();
  const label = () => {
    const last = frames[frames.length - 1];
    return `${last.screen}${last.variant ? `:${last.variant}` : ''}`;
  };
  const cmd = async (c: Parameters<RoutexApp['handleCommand']>[0]) => {
    app!.handleCommand(c);
    await flush();
  };
  /** The GPS goes quiet and the boot fix ages past PLAN_FIX_MAX_AGE_S: a plan now needs a fresh fix. */
  const loseFix = () => {
    gps.ok = false;
    clock.set(clock.now() + 2 * 60_000);
  };
  return { app: app!, data, bus, store, frames, logs, label, compass, link, cmd, gps, loseFix, runTimers, timers };
}

describe('phone link', () => {
  it('attach marks the glasses connected and accepts commands; without a runtime the phone is told', async () => {
    const bare = createPhoneBus();
    expect(bare.send({ type: 'placesChanged' })).toEqual({ ok: false, reason: 'noGlasses' });
    const t = await setup();
    expect(t.bus.snapshot().glasses).toBe('connected');
    expect(t.bus.snapshot().state).toBe('IDLE');
  });

  it('plan from the phone: boot card → S3 options, READY snapshot with options and a rounded bias', async () => {
    const t = await setup();
    expect(t.label()).toBe('system:boot');
    const r = t.bus.send({ type: 'plan', place: t.data.scenario.destination });
    expect(r).toEqual({ ok: true });
    await flush();
    const snap = t.bus.snapshot();
    expect(snap.state).toBe('READY');
    expect(snap.destination?.name).toBe('Basílica de la Sagrada Família');
    expect(snap.options?.length).toBeGreaterThan(0);
    expect(snap.bias).toEqual({ lat: Math.round(t.data.scenario.origin.location.lat * 1000) / 1000, lon: Math.round(t.data.scenario.origin.location.lon * 1000) / 1000 });
    expect(t.label()).toBe('routeOptions:options');
    // No S1 frame flashed between the boot card and S3.
    expect(t.frames.map((f) => f.screen)).not.toContain('home');
    expect(t.logs).toContain('phone cmd=plan ok=1');
    // The pick is a recent, like a pick on S2.
    expect(t.store.read<{ v: number; items: Array<{ id: string }> }>('recents')?.items[0].id).toBe(t.data.scenario.destination.id);
  });

  it('choose starts the route with the stored lift preference; then plan is refused (busy)', async () => {
    const t = await setup();
    updateSettings(t.store, { preferLift: true });
    t.bus.send({ type: 'plan', place: t.data.scenario.destination });
    await flush();
    const id = t.bus.snapshot().options![1].id;
    expect(t.bus.send({ type: 'choose', itineraryId: 'it_nope' })).toEqual({ ok: false, reason: 'notReady' });
    expect(t.bus.send({ type: 'choose', itineraryId: id })).toEqual({ ok: true });
    await flush();
    expect(t.app.journey.itinerary?.id).toBe(id);
    expect(t.app.journey.prefs).toEqual({ preferLift: true });
    expect(['WALK', 'AT_STATION']).toContain(t.bus.snapshot().state);
    expect(t.bus.snapshot().chosenId).toBe(id);
    expect(t.bus.snapshot().options).toBeUndefined();
    expect(t.bus.send({ type: 'plan', place: t.data.scenario.destination })).toEqual({ ok: false, reason: 'busy' });
    // End route (the phone confirmed it): IDLE, S1, journey cleared.
    expect(t.bus.send({ type: 'end' })).toEqual({ ok: true });
    await flush();
    expect(t.bus.snapshot().state).toBe('IDLE');
    expect(t.label()).toBe('home');
  });

  it('cancel from the phone returns the HUD to S1 (not S2: the destination came from the phone)', async () => {
    const t = await setup();
    t.bus.send({ type: 'plan', place: t.data.scenario.destination });
    await flush();
    expect(t.bus.send({ type: 'cancel' })).toEqual({ ok: true });
    await flush();
    expect(t.bus.snapshot().state).toBe('IDLE');
    expect(t.label()).toBe('home');
    expect(t.bus.send({ type: 'cancel' })).toEqual({ ok: false, reason: 'notReady' });
  });

  describe('a phone plan that waits for a GPS fix (S12 gpsWait) and is abandoned', () => {
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

    it('phone Cancel while waiting: S1; a later HUD pick from S2 still returns to S2 on the S3 double-tap', async () => {
      const t = await setup();
      await t.cmd({ type: 'click' }); // boot → S1
      t.loseFix();
      expect(t.bus.send({ type: 'plan', place: t.data.scenario.destination })).toEqual({ ok: true });
      await flush();
      expect(t.app.journey.name).toBe('IDLE');
      expect(t.bus.snapshot().waitingForFix).toBe(true);
      expect(t.bus.send({ type: 'cancel' })).toEqual({ ok: true });
      await flush();
      expect(t.label()).toBe('home');
      expect(t.bus.snapshot().waitingForFix).toBeUndefined();
      // Now a HUD pick: S1 → S2 saved → first place → S3.
      t.gps.ok = true;
      await t.cmd({ type: 'click', listIndex: 0 });
      expect(t.label()).toBe('destinations:saved');
      await t.cmd({ type: 'click', listIndex: 0 });
      expect(t.app.journey.name).toBe('READY');
      await t.cmd({ type: 'doubleClick' });
      expect(t.app.journey.name).toBe('IDLE');
      expect(t.label()).toBe('destinations:saved');
    });

    it('HUD double-tap on gpsWait after a phone pick: S1 (no S2 to return to); then a HUD pick returns to S2', async () => {
      const t = await setup();
      await t.cmd({ type: 'click' }); // boot → S1
      t.loseFix();
      t.bus.send({ type: 'plan', place: t.data.scenario.destination });
      await wait(GPS_WAIT_SHOW_MS + 50);
      await flush();
      expect(t.label()).toBe('system:gpsWait');
      await t.cmd({ type: 'doubleClick' });
      expect(t.label()).toBe('home');
      expect(t.bus.snapshot().waitingForFix).toBeUndefined();
      t.gps.ok = true;
      await t.cmd({ type: 'click', listIndex: 0 });
      await t.cmd({ type: 'click', listIndex: 0 });
      expect(t.app.journey.name).toBe('READY');
      await t.cmd({ type: 'doubleClick' });
      expect(t.label()).toBe('destinations:saved');
    });
  });

  it('a new phone plan while S3 is up replaces the options', async () => {
    const t = await setup();
    t.bus.send({ type: 'plan', place: t.data.scenario.destination });
    await flush();
    const other = { ...t.data.scenario.destination, id: 'photon:N1', name: 'Hospital de Sant Pau' };
    expect(t.bus.send({ type: 'plan', place: other })).toEqual({ ok: true });
    await flush();
    expect(t.bus.snapshot().state).toBe('READY');
    expect(t.bus.snapshot().destination?.name).toBe('Hospital de Sant Pau');
  });

  it('placesChanged rebuilds S1 / S2 from the store (first run → saved places)', async () => {
    const t = await setup({ places: false });
    t.app.handleCommand({ type: 'click' }); // boot → first run (nothing saved)
    await flush();
    expect(t.label()).toBe('system:firstRun');
    // placesChanged with nothing saved yet keeps the first-run card.
    expect(t.bus.send({ type: 'placesChanged' })).toEqual({ ok: true });
    await flush();
    expect(t.label()).toBe('system:firstRun');
    addFavourite(t.store, asSavedPlace(t.data.scenario.destination));
    expect(t.bus.send({ type: 'placesChanged' })).toEqual({ ok: true });
    await flush();
    // The first saved place ends first run: S1 at once (hud-design S12 "until one exists").
    expect(t.label()).toBe('home');
    t.app.handleCommand({ type: 'click', listIndex: 0 }); // Saved places
    await flush();
    expect(t.label()).toBe('destinations:saved');
    expect(loadPlaces(t.store).favourites).toHaveLength(1);
  });

  it('settingsChanged: the HUD language switches at once; the compass runs only while enabled', async () => {
    const t = await setup();
    updateSettings(t.store, { language: 'es' });
    t.bus.send({ type: 'settingsChanged' });
    await flush();
    expect(t.logs).toContain('lang=es');
    expect(t.compass.running).toBe(false);
    updateSettings(t.store, { compass: true });
    t.bus.send({ type: 'settingsChanged' });
    expect(t.compass.running).toBe(true);
    expect(t.logs).toContain('compass=on');
    // Readings reach the engine only during a journey (the engine ignores them otherwise).
    t.bus.send({ type: 'plan', place: t.data.scenario.destination });
    await flush();
    t.bus.send({ type: 'choose', itineraryId: t.bus.snapshot().options![0].id });
    await flush();
    t.compass.emit(90);
    expect(t.app.journey.heading?.compass?.deg).toBe(90);
    updateSettings(t.store, { compass: false });
    t.bus.send({ type: 'settingsChanged' });
    expect(t.compass.running).toBe(false);
    expect(t.logs).toContain('compass=off');
    expect(t.logs.join('\n')).not.toMatch(/compass.*90/);
  });

  it('compass that needs a tap (iOS) and stays silent after start: compassBlocked, cleared by the first reading', async () => {
    const t = await setup({ needsGesture: true });
    updateSettings(t.store, { compass: true });
    t.bus.send({ type: 'settingsChanged' });
    expect(t.compass.running).toBe(true);
    expect(t.timers.map((x) => x.ms)).toEqual([COMPASS_SILENT_MS]);
    t.runTimers();
    expect(t.bus.snapshot().compassBlocked).toBe(true);
    expect(t.logs).toContain('compass=blocked');
    // "Re-enable compass" (permission granted in the tap) → settingsChanged → watched again.
    t.bus.send({ type: 'settingsChanged' });
    expect(t.timers.filter((x) => !x.cleared)).toHaveLength(1);
    t.compass.emit(45);
    expect(t.bus.snapshot().compassBlocked).toBeUndefined();
    expect(t.timers.every((x) => x.cleared)).toBe(true);
    // Readings arrive in time: no flag. Turning the setting off clears it too.
    updateSettings(t.store, { compass: false });
    t.bus.send({ type: 'settingsChanged' });
    expect(t.compass.running).toBe(false);
    expect(t.bus.snapshot().compassBlocked).toBeUndefined();
  });

  it('compass without a permission gate (Android): no silence watch', async () => {
    const t = await setup();
    updateSettings(t.store, { compass: true });
    t.bus.send({ type: 'settingsChanged' });
    expect(t.compass.running).toBe(true);
    expect(t.timers).toHaveLength(0);
  });

  it('detach on exit: commands refused, glasses unavailable', async () => {
    const t = await setup();
    t.link.detach('exit');
    expect(t.bus.snapshot().glasses).toBe('unavailable');
    expect(t.bus.send({ type: 'placesChanged' })).toEqual({ ok: false, reason: 'noGlasses' });
  });

  it('journeySnapshot / searchBias: options only in READY, error only in IDLE, bias rounded to 3 decimals', () => {
    const s = initialState(0);
    expect(searchBias(s)).toBeUndefined();
    const withFix = { ...s, gps: { state: 'ok' as const, lastGood: { lat: 41.387123, lon: 2.169876, accuracyM: 8, at: 0, quality: 'good' as const } } };
    expect(searchBias(withFix)).toEqual({ lat: 41.387, lon: 2.17 });
    const snap = journeySnapshot({ ...withFix, name: 'IDLE', lastError: 'NO_ROUTES' }, { waitingForFix: false });
    expect(snap).toMatchObject({ state: 'IDLE', error: 'NO_ROUTES', options: undefined, waitingForFix: undefined });
  });
});
