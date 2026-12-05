// Slice 10 scenarios: service alerts and re-plan, with `alerts=demo` (src/dev/fixture-client.ts
// demoAlerts: severe on L5, warning on L3, info on L4) on the synthetic Espanya → Sagrada Família
// journey (options L3 » L5, L3 » L2, L1 » L2). The fixture client answers everything.
//
//  alerts-s3    S3 flags the options whose lines have an alert: `[!]` on L3 » L5 and L3 » L2, none on
//               L1 » L2 (`route-options options flags=1,1,0`); the detail line names the L5 alert.
//  alerts-demo  S4 after choosing L3 » L5: the P2 banner `[!] L5: … · Menú: Recalcular` (major), then
//               the P6 `[!] L3: …` (minor) once it ends, then the P2 `Otra ruta disponible` when
//               the automatic re-plan answers; `[!]` stays in the header; menu item 4 while
//               walking shows the alert without its description (`Detente para leer…`).
//  alert-detail S7 (checkpoint platform-l3): menu item 4 → S12 alertDetail `Avisos 1/2`, a swipe
//               → `2/2`, double-tap → S7.
//  replan       mid-walk (#8b / #11): the severe L5 alert sends an automatic re-plan; menu item 2
//               opens the S3 re-plan list from the current position, the third option (L1 » L2)
//               is chosen and the journey continues on it (S4, then S6 at the L1 station).
//  replan-s7    S7 waiting for L3 while L5 is suspended: menu item 2 → re-plan list from this
//               station → L1 » L2 → S7 on the new itinerary.
import { sleep, type Automation } from '../lib/automation';
import type { Scenario, ScenarioContext } from '../run-hud';
import { reach, screenRe } from './happy-path';
import { shot, startJourney } from './realtime';

const DEMO = 'alerts=demo&seedPlaces=demo&imageHealth=ignore';

/** Opens the contextual menu and picks item `n` (1–5): the first item is highlighted on open. */
export async function menuItem(sim: Automation, n: number): Promise<number> {
  const mark = sim.mark();
  await sim.input('context_menu');
  await sleep(700);
  for (let i = 1; i < n; i++) {
    await sim.input('down');
    await sleep(300);
  }
  await sim.input('click');
  await sim.waitForLog(new RegExp(`\\[routex\\] input=menu item=${n}`), 10_000, mark);
  return mark;
}

async function readyLog(sim: Automation): Promise<void> {
  await sim.waitForLog(/\[routex\] ready mode=normal lang=(es|en)/, 60_000);
}

export const alertsS3: Scenario = {
  id: 'alerts-s3',
  query: () => `scenario=espanya-sagrada&mockGps=route&speed=1&${DEMO}`,
  async run(sim, ctx) {
    await readyLog(sim);
    let mark = await reach(sim, ctx, 'system', 0, 10_000, 'boot');
    await sim.input('click');
    mark = await reach(sim, ctx, 'home', mark, 10_000);
    await sim.input('down');
    await sleep(500);
    mark = sim.mark();
    await sim.input('click');
    await sim.waitForLog(/\[routex\] screen=destinations:recent gen=\d+/, 10_000, mark);
    await sleep(400);
    mark = sim.mark();
    await sim.input('click');
    await sim.waitForLog(/\[routex\] alerts fetch lines=L1,L2,L3,L5 n=2/, 15_000, mark);
    await sim.waitForLog(/\[routex\] route-options options flags=1,1,0/, 15_000, mark);
    await sim.waitForLog(screenRe('routeOptions:options'), 15_000, mark);
    await shot(sim, ctx, 's3-flags', 1200);
  },
};

export const alertsDemo: Scenario = {
  id: 'alerts-demo',
  query: () => `scenario=espanya-sagrada&mockGps=route&speed=6&${DEMO}`,
  async run(sim, ctx) {
    let mark = await startJourney(sim, ctx);
    await sim.waitForLog(/\[routex\] alert=service id=atm-alerts:demo-l5 severity=severe lines=L5 major=1/, 15_000, mark);
    await sim.waitForLog(/\[routex\] alert=service id=atm-alerts:demo-l3 severity=warning lines=L3 major=0/, 15_000, mark);
    await sim.waitForLog(/\[routex\] banner=svc:atm-alerts:demo-l5 p=2/, 15_000, mark);
    mark = await reach(sim, ctx, 'walk', mark, 15_000, 'walk-p2-major');
    // P2 lasts 30 fake s (5 real s at speed 6); the queued P6 follows.
    const minor = await sim.waitForLog(/\[routex\] banner=svc:atm-alerts:demo-l3 p=6/, 30_000, mark);
    await shot(sim, ctx, 'walk-p6-minor', 500);
    // The automatic re-plan the severe alert asked for answers 60 s (fake) after the plan, when the
    // service P2 has gone: its options are announced by the P2 `Otra ruta disponible` (#11).
    const other = await sim.waitForLog(/\[routex\] banner=otherRoute p=2/, 30_000, minor.entry);
    await sim.waitForLog(/\[routex\] alert=other_route replan=1 shown=1/, 5_000, minor.entry);
    await shot(sim, ctx, 'walk-p2-other-route', 500);
    // After it (30 s) the default card returns; `[!]` stays in the header.
    await sim.waitForLog(/\[routex\] banner=(none|startHint p=7)/, 30_000, other.entry);
    await shot(sim, ctx, 'walk-flag', 500);
    // Menu item 4 while walking: the alert header, the description replaced by `Detente…`.
    mark = await menuItem(sim, 4);
    await sim.waitForLog(/\[routex\] alert-detail i=1 n=2/, 10_000, mark);
    await sim.waitForLog(screenRe('system:alertDetail'), 10_000, mark);
    await shot(sim, ctx, 'alert-detail-moving');
    mark = sim.mark();
    await sim.input('double_click');
    await sim.waitForLog(screenRe('walk'), 10_000, mark);
  },
};

export const alertDetail: Scenario = {
  id: 'alert-detail',
  query: () => `scenario=espanya-sagrada&checkpoint=platform-l3&${DEMO}`,
  async run(sim, ctx) {
    await readyLog(sim);
    const reached = await sim.waitForLog(/\[routex\] checkpoint reached=platform-l3/, 15_000);
    await sim.waitForLog(/\[routex\] banner=svc:atm-alerts:demo-l5 p=2/, 15_000, reached.entry);
    await sim.waitForLog(screenRe('platform'), 10_000, reached.entry);
    await shot(sim, ctx, 'platform-p2');
    let mark = await menuItem(sim, 4);
    await sim.waitForLog(/\[routex\] alert-detail i=1 n=2/, 10_000, mark);
    await sim.waitForLog(screenRe('system:alertDetail'), 10_000, mark);
    await shot(sim, ctx, 'alert-detail-1');
    mark = sim.mark();
    await sim.input('down');
    await sim.waitForLog(/\[routex\] alert-detail i=2 n=2/, 10_000, mark);
    await shot(sim, ctx, 'alert-detail-2');
    mark = sim.mark();
    await sim.input('double_click');
    await sim.waitForLog(screenRe('platform'), 10_000, mark);
    await shot(sim, ctx, 'platform-back');
  },
};

/** On the S3 re-plan list: highlight option `index`, click, and wait for the switch. */
async function chooseReplan(sim: Automation, ctx: ScenarioContext, index: number, expectState: RegExp): Promise<number> {
  for (let i = 0; i < index; i++) {
    await sim.input('down');
    await sleep(400);
  }
  const mark = sim.mark();
  await sim.input('click');
  const chosen = await sim.waitForLog(/\[routex\] replan chosen=(\S+) lines=(\S+) state=(\w+)/, 10_000, mark);
  console.log(`${ctx.lang}: replan chosen ${chosen[1]} lines=${chosen[2]} state=${chosen[3]}`);
  if (chosen[2] !== 'L1,L2') throw new Error(`expected the L1 » L2 option, got ${chosen[2]}`);
  if (!expectState.test(chosen[3])) throw new Error(`expected ${expectState}, got ${chosen[3]}`);
  return mark;
}

export const replan: Scenario = {
  id: 'replan',
  query: () => `scenario=espanya-sagrada&mockGps=route&speed=6&${DEMO}`,
  async run(sim, ctx) {
    let mark = await startJourney(sim, ctx);
    await reach(sim, ctx, 'walk', mark, 15_000, 'walk');
    // The severe L5 alert proposes a re-plan (#11): it goes out once 60 s (fake) since the plan.
    const start = mark;
    await sim.waitForLog(/\[routex\] replan status=ready show=0 reason=alert/, 60_000, mark);
    // The re-plan options are flagged like S3 (logged when they arrive).
    await sim.waitForLog(/\[routex\] route-options replan flags=1,1,0/, 10_000, start);
    mark = await menuItem(sim, 2);
    await sim.waitForLog(/\[routex\] replan status=ready show=1/, 10_000, mark);
    await sim.waitForLog(screenRe('routeOptions:replan'), 10_000, mark);
    await shot(sim, ctx, 'replan-list');
    // Near the start of the walk the new route may begin within 300 m of the L1 entrance (S6, #5).
    mark = await chooseReplan(sim, ctx, 2, /^(WALK|AT_STATION)$/);
    await sim.waitForLog(/\[routex\] screen=(walk|approach)(?::\S+)? gen=\d+/, 10_000, mark);
    await shot(sim, ctx, 'replan-new-route');
    // The journey continues on the new itinerary: the L1 platform (S7) after the entrance click.
    await sim.waitForLog(screenRe('approach'), 180_000, mark);
    await sleep(800);
    mark = sim.mark();
    await sim.input('click');
    await sim.waitForLog(/\[routex\] state=WAITING/, 15_000, mark);
    await sim.waitForLog(screenRe('platform'), 10_000, mark);
    await shot(sim, ctx, 'replan-platform-l1');
  },
};

export const replanS7: Scenario = {
  id: 'replan-s7',
  query: () => `scenario=espanya-sagrada&checkpoint=platform-l3&${DEMO}`,
  async run(sim, ctx) {
    await readyLog(sim);
    const reached = await sim.waitForLog(/\[routex\] checkpoint reached=platform-l3/, 15_000);
    await sim.waitForLog(/\[routex\] replan status=ready show=0 reason=alert/, 15_000, reached.entry);
    await sim.waitForLog(screenRe('platform'), 10_000, reached.entry);
    await shot(sim, ctx, 'platform-suspended');
    let mark = await menuItem(sim, 2);
    await sim.waitForLog(screenRe('routeOptions:replan'), 10_000, mark);
    await shot(sim, ctx, 'replan-list');
    mark = await chooseReplan(sim, ctx, 2, /^WAITING$/);
    await sim.waitForLog(screenRe('platform'), 10_000, mark);
    await shot(sim, ctx, 'replan-platform');
  },
};

export const alertScenarios: Scenario[] = [alertsS3, alertsDemo, alertDetail, replan, replanS7];
