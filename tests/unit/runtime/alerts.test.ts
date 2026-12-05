// Runtime side of slice 10 (src/runtime/app.ts, runtime/pollers.ts): the /alerts poll set and its
// 60 s cadence, the P2 / P6 service banners and the `[!]` header flag, menu item 4 (S12
// alertDetail, paged within the byte budgets) and menu item 2 (the S3 re-plan list, switching
// itinerary) on the dev `checkpoint=` path with `alerts=demo`.
import { afterEach, describe, expect, it } from 'vitest';
import { V1_LINE_NAMES } from '../../../shared/lines';
import type { ApiEnvelope, ServiceAlert } from '../../../shared/types';
import { FakeClock } from '../../../src/dev/fake-clock';
import { createFixtureProviders, FixtureData, loadScenario } from '../../../src/dev/fixture-client';
import { replayScenario } from '../../../src/dev/scenario-runner';
import { seedPlaces } from '../../../src/dev/seed';
import type { EngineEvent } from '../../../src/engine/types';
import type { HudRenderState } from '../../../src/glasses/types';
import { MockGps } from '../../../src/location/mock-gps';
import { renderSystem } from '../../../src/glasses/screens/system';
import { RoutexApp } from '../../../src/runtime/app';
import { AlertsPoller, desiredAlertLines } from '../../../src/runtime/pollers';
import { createStore, memoryBackend } from '../../../src/store/storage';

const flush = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0));
};
const bytes = (s: string) => new TextEncoder().encode(s).length;

let app: RoutexApp | null = null;
afterEach(() => app?.stop());

async function setup(lang: 'en' | 'es', alerts: 'demo' | 'fail' = 'demo') {
  const data = new FixtureData(await loadScenario('espanya-sagrada'));
  const clock = new FakeClock(data.startMs, 0, () => 0);
  const store = createStore(memoryBackend());
  seedPlaces(store, 'demo', data.scenario);
  const frames: HudRenderState[] = [];
  const logs: string[] = [];
  const snapshots: Array<{ alertsUnavailable?: boolean }> = [];
  const mock = new MockGps({ mode: 'route', origin: data.scenario.origin.location, seed: 1, startMs: data.startMs, now: () => clock.now() });
  app = new RoutexApp({
    clock,
    providers: createFixtureProviders(data, { now: () => clock.now(), alertsDemo: { lang: () => lang }, ...(alerts === 'fail' ? { fail: { route: 'alerts', code: 'UPSTREAM_ERROR' } } : {}) }),
    location: mock,
    store,
    lang,
    render: async (s) => void frames.push(s),
    imagesHealthy: () => true,
    shutdown: async () => {},
    log: (l) => logs.push(l),
    warn: (l) => logs.push(`warn ${l}`),
    frozen: true,
    onJourney: (_s, info) => snapshots.push(info),
  });
  await app.start();
  await flush();
  const last = () => frames[frames.length - 1];
  const cmd = async (c: Parameters<RoutexApp['handleCommand']>[0], waitMs = 0) => {
    app!.handleCommand(c);
    if (waitMs) await new Promise((r) => setTimeout(r, waitMs));
    await flush();
  };
  const checkpoint = async (id: string) => {
    const r = replayScenario(data, id);
    expect(r.reached, id).toBe(true);
    clock.set(r.now);
    app!.load(r.state, { page: r.page });
    await flush();
    return r;
  };
  /** Moves the frozen clock on; the ticker catches up one engine tick per second (no suspension gap). */
  const advance = async (ms: number) => {
    clock.set(clock.now() + ms);
    await new Promise((r) => setTimeout(r, 350));
    await flush();
  };
  return { app: app!, data, frames, logs, last, cmd, checkpoint, snapshots, clock, advance };
}

function withinBudget(f: HudRenderState): void {
  for (const [name, text] of Object.entries(f.textContents)) expect(bytes(text), name).toBeLessThanOrEqual(999);
  for (const items of Object.values(f.listItems ?? {})) for (const item of items) expect(bytes(item)).toBeLessThanOrEqual(63);
}

describe('alerts poll set and cadence (runtime/pollers.ts)', () => {
  it('lines per state: READY = every option, a journey = the lines ahead, S1 in IDLE = every v1 line', async () => {
    const data = new FixtureData(await loadScenario('espanya-sagrada'));
    expect(desiredAlertLines(replayScenario(data, 'route-options').state, false)).toEqual(['L1', 'L2', 'L3', 'L5']);
    expect(desiredAlertLines(replayScenario(data, 'walk-start').state, false)).toEqual(['L3', 'L5']);
    expect(desiredAlertLines(replayScenario(data, 'platform-l5').state, false)).toEqual(['L5']);
    const idle = replayScenario(data, 'route-options').state;
    expect(desiredAlertLines({ ...idle, name: 'IDLE', options: undefined }, true)).toEqual([...V1_LINE_NAMES].sort());
    expect(desiredAlertLines({ ...idle, name: 'IDLE', options: undefined }, false)).toEqual([]);
    // S1 over a running journey (`▶ Continuar`): every v1 line too (hud-design S1 `info`).
    expect(desiredAlertLines(replayScenario(data, 'platform-l5').state, true)).toEqual([...V1_LINE_NAMES].sort());
  });

  it('S1 polls every v1 line with a journey too; long press on S1 polls again (`Actualizando...`)', async () => {
    const t = await setup('es');
    await t.checkpoint('platform-l3');
    const all = [...V1_LINE_NAMES].sort().join(',');
    await t.cmd({ type: 'doubleClick' }); // S7 → S1, the journey keeps running
    expect(t.last().screen).toBe('home');
    expect(t.logs).toContain(`alerts fetch lines=${all} n=3`);
    const fetches = () => t.logs.filter((l) => l.startsWith(`alerts fetch lines=${all}`)).length;
    const before = fetches();
    await t.cmd({ type: 'longPress' });
    expect(t.logs).toContain('home refresh');
    expect(fetches()).toBe(before + 1);
  });

  it('polls at once, then every 60 s; a new line set or refresh polls now; one in flight; stale answers dropped', async () => {
    const calls: string[][] = [];
    const events: EngineEvent[] = [];
    const status: boolean[] = [];
    let resolve: ((env: ApiEnvelope<ServiceAlert[]>) => void) | null = null;
    const poller = new AlertsPoller({
      fetch: (lines) => {
        calls.push(lines);
        return new Promise((r) => (resolve = r));
      },
      dispatch: (e) => events.push(e),
      now: () => 0,
      warn: () => {},
      everyMs: 60_000,
      onStatus: (ok) => status.push(ok),
    });
    poller.sync(['L3', 'L5'], 1000);
    poller.sync(['L3', 'L5'], 2000); // in flight
    expect(calls).toEqual([['L3', 'L5']]);
    resolve!({ data: [], source: 'merged', fetchedAt: 1000 });
    await flush();
    expect(events).toHaveLength(1);
    poller.sync(['L3', 'L5'], 60_000);
    expect(calls).toHaveLength(1);
    poller.sync(['L3', 'L5'], 61_000);
    expect(calls).toHaveLength(2);
    // The line set changes while that one is in flight: its answer is dropped, the new set polls next.
    poller.sync(['L5'], 62_000);
    resolve!({ data: [], source: 'merged', fetchedAt: 61_000 });
    await flush();
    expect(events).toHaveLength(1);
    poller.sync(['L5'], 63_000);
    expect(calls[2]).toEqual(['L5']);
    resolve!({ data: [], source: 'merged', fetchedAt: 63_000 });
    await flush();
    poller.refresh();
    poller.sync(['L5'], 64_000);
    expect(calls).toHaveLength(4);
    poller.sync([], 65_000); // nothing wanted
    expect(status).toEqual([true]);
  });
});

describe('service banners, [!] and alertDetail (menu item 4)', () => {
  it('S7 with alerts=demo: P2 `[!] L5: … · Menú: Recalcular`, `[!]` in the header; menu 4 pages the alerts of the lines ahead', async () => {
    const t = await setup('es');
    await t.checkpoint('platform-l3');
    expect(t.logs).toContain('alerts fetch lines=L3,L5 n=2');
    expect(t.logs.some((l) => /^alert=service id=atm-alerts:demo-l5 severity=severe lines=L5 major=1$/.test(l))).toBe(true);
    expect(t.logs.some((l) => /^alert=service id=atm-alerts:demo-l3 severity=warning lines=L3 major=0$/.test(l))).toBe(true);
    expect(t.last().screen).toBe('platform');
    expect(t.last().textContents.banner).toMatch(/^\[!\] L5: Sin servicio/);
    expect(t.last().textContents.hdr).toContain('[!]');

    await t.cmd({ type: 'menu', itemID: 4 });
    expect(t.logs).toContain('alert-detail i=1 n=2');
    let f = t.last();
    expect([f.screen, f.variant]).toEqual(['system', 'alertDetail']);
    expect(f.menu).toBeUndefined();
    expect(f.textContents.hdr).toContain('Avisos 1/2');
    expect(f.textContents.title).toContain('[!] L5: Sin servicio');
    expect(f.textContents.main).toContain('Fuente: ATM');
    expect(f.textContents.main).toContain('incidencia');
    withinBudget(f);
    await t.cmd({ type: 'down' });
    f = t.last();
    expect(f.textContents.hdr).toContain('Avisos 2/2');
    expect(f.textContents.title).toContain('[!] L3');
    withinBudget(f);
    await t.cmd({ type: 'down' }); // wraps
    expect(t.last().textContents.hdr).toContain('Avisos 1/2');
    await t.cmd({ type: 'doubleClick' });
    expect(t.last().screen).toBe('platform');
  });

  it('EN copy; alertDetail while walking hides the description (`Stop walking to read the details`)', async () => {
    const t = await setup('en');
    await t.checkpoint('walk-start');
    expect(t.last().textContents.banner).toMatch(/^\[!\] L5: No service/);
    expect(t.last().textContents.banner).toContain('Menu: Reroute');
    await t.cmd({ type: 'menu', itemID: 4 });
    const f = t.last();
    expect(f.textContents.hdr).toContain('Alerts 1/2');
    expect(f.textContents.main).toContain('Stop walking to read the details');
    expect(f.textContents.main).not.toContain('technical incident');
  });

  it('the alerts source failing: no banner, the phone is told (`alertsUnavailable`)', async () => {
    const t = await setup('en', 'fail');
    await t.checkpoint('platform-l3');
    expect(t.logs).toContain('alerts-status=unavailable');
    expect(t.logs.some((l) => l.startsWith('alert=service'))).toBe(false);
    expect(t.snapshots[t.snapshots.length - 1].alertsUnavailable).toBe(true);
  });
});

describe('menu item 2: S3 re-plan list (#8b)', () => {
  it('S7: menu 2 shows the re-plan list (flags on the L5 options); a click switches the itinerary', async () => {
    const t = await setup('es');
    await t.checkpoint('platform-l3');
    // The severe L5 alert already sent the automatic re-plan; it answered.
    expect(t.logs.some((l) => /^replan status=ready show=0 reason=alert$/.test(l))).toBe(true);
    await t.cmd({ type: 'menu', itemID: 2 });
    let f = t.last();
    expect([f.screen, f.variant]).toEqual(['routeOptions', 'replan']);
    expect(f.menu).toBeUndefined();
    expect(f.textContents.hdr).toContain('Otra ruta a');
    expect(f.textContents.foot).toContain('Clic: cambiar');
    expect(t.logs).toContain('route-options replan flags=1,1,0');
    expect(f.listItems?.list[0]).toMatch(/^\[!\] /);
    expect(f.listItems?.list[2]).not.toMatch(/^\[!\]/);
    withinBudget(f);
    // Third option (no alert): highlight it, click (the menu tap guard holds the click 350 ms).
    await t.cmd({ type: 'click', listIndex: 2 }, 450);
    const chosen = t.logs.find((l) => l.startsWith('replan chosen='));
    expect(chosen).toMatch(/lines=L1,L2 state=WAITING$/);
    f = t.last();
    expect(f.screen).toBe('platform');
    expect(f.menu).toBeDefined();
    expect(t.app.journey.itinerary?.legs.some((l) => l.line === 'L5')).toBe(false);
  });

  it('double-tap on the list keeps the route', async () => {
    const t = await setup('en');
    await t.checkpoint('platform-l3');
    const before = t.app.journey.itinerary?.id;
    await t.cmd({ type: 'menu', itemID: 2 });
    expect(t.last().variant).toBe('replan');
    await t.cmd({ type: 'doubleClick' });
    expect(t.last().screen).toBe('platform');
    expect(t.app.journey.itinerary?.id).toBe(before);
    expect(t.logs).toContain('replan status=ready show=0 reason=alert');
  });
});

describe('review fixes: cards over the journey and re-plan announcements', () => {
  it('S8 + menu 4: the get-off P1 returns to S8 with the bordered banner (alertDetail shows no banners)', async () => {
    const t = await setup('es');
    await t.checkpoint('onboard-l3');
    await t.cmd({ type: 'menu', itemID: 4 });
    expect(t.last().variant).toBe('alertDetail');
    const getOff = replayScenario(t.data, 'onboard-getoff');
    await t.advance(getOff.now - t.clock.now());
    expect(t.logs).toContain('alert-detail auto-return reason=getOff');
    const f = t.last();
    expect(f.screen).toBe('onBoard');
    expect(f.variant).toBe('getOff');
    expect(f.textContents.banner).toMatch(/^▼ /);
  });

  it('alertDetail returns to the navigation screen when the state changes (S7 → S8)', async () => {
    const t = await setup('en');
    await t.checkpoint('platform-l3');
    await t.cmd({ type: 'menu', itemID: 4 });
    expect(t.last().variant).toBe('alertDetail');
    t.app.dispatch({ type: 'confirm', now: t.clock.now() });
    await flush();
    expect(t.logs).toContain('alert-detail auto-return reason=state');
    expect(t.last().screen).toBe('onBoard');
  });

  it('automatic re-plan results after the severe P2 expired: P2 `Otra ruta disponible · Menú: Recalcular`', async () => {
    const t = await setup('es');
    await t.checkpoint('walk-start');
    expect(t.last().textContents.banner).toMatch(/^\[!\] L5: Sin servicio/);
    // The /plan of the journey is 26 s old: the automatic re-plan waits for REPLAN_MIN_INTERVAL_S
    // (60 s), by when the 30 s service P2 is gone.
    await t.advance(40_000);
    expect(t.logs.some((l) => /^alert=replan_ready n=\d+ show=0 auto=1$/.test(l))).toBe(true);
    expect(t.logs).toContain('alert=other_route replan=1 shown=1');
    expect(t.last().textContents.banner).toContain('Otra ruta disponible');
    // Menu 2 opens the ready list and the banner has done its job.
    await t.cmd({ type: 'menu', itemID: 2 });
    expect(t.last().variant).toBe('replan');
  });

  it('swipes on the re-plan loading card do not move the cursor; the list starts on row 0', async () => {
    const t = await setup('en');
    const r = replayScenario(t.data, 'platform-l3');
    const req = r.state.reqSeq + 1;
    t.clock.set(r.now);
    t.app.load({ ...r.state, reqSeq: req, planRequestedAt: r.now, replan: { status: 'pending', req, reason: 'menu', show: true, at: r.now } }, { page: 'journey' });
    await flush();
    expect(t.last().screen).toBe('routeOptions');
    await t.cmd({ type: 'down' });
    await t.cmd({ type: 'down' });
    expect(t.last().screen).toBe('routeOptions'); // still the loading card
    const station = r.state.itinerary!.legs[1].from.location;
    const plan = t.data.plan(r.now, station).data;
    expect(plan.length).toBeGreaterThan(1);
    t.app.dispatch({ type: 'planResult', now: r.now + 500, requestId: req, itineraries: plan });
    await flush();
    expect(t.last().variant).toBe('replan');
    await t.cmd({ type: 'click' }, 450); // index-less (sysEvent / textEvent click)
    expect(t.logs.find((l) => l.startsWith('replan chosen='))).toContain(`replan chosen=${plan[0].id} `);
  });
});

describe('S12 alertDetail credit line (TMB / ATM terms)', () => {
  it('a long description keeps `Fuente: ATM · act. hh:mm` on its own last line', () => {
    const description =
      'Por una incidencia técnica no hay servicio entre Diagonal y Sagrada Família. Usa la L2 o la L4 como alternativa. Previsión de restablecimiento: 20:30. Disculpen las molestias. Más información en tmb.cat y en las estaciones.';
    for (const lang of ['es', 'en'] as const) {
      const f = renderSystem(
        { screen: 'system', now: 0, variant: 'alertDetail', index: 0, moving: false, alerts: [{ lines: ['L5'], header: 'Sin servicio', description, source: 'ATM', updatedAt: Date.UTC(2026, 11, 4, 10, 4) }] },
        lang,
      );
      const main = f.textContents.main.split('\n');
      expect(main.length).toBeLessThanOrEqual(5);
      expect(main[main.length - 1]).toMatch(lang === 'es' ? /^Fuente: ATM · act\. \d\d:\d\d$/ : /^Source: ATM · upd\. \d\d:\d\d$|^Source: ATM/);
      expect(main[main.length - 2]).toMatch(/\.\.\.$/); // the description is cut above the credit
      expect(main.slice(0, -1).join(' ')).not.toContain('ATM ·');
      withinBudget(f);
    }
  });
});
