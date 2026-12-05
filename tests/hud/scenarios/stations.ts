// Slice 6 scenarios: stations, on board, transfers and exits (navigation-engine §9–§13,
// hud-design S8 / S9 / S10). Fixture client and mock GPS only (no Worker, no keys).
//
//  s8-getoff     checkpoint `onboard-getoff` (L3, one stop before Diagonal): S8 rebuilt with the
//                P1 bordered banner (`screen=onBoard:getOff`), then a click ("I'm off") → S9.
//  s8-assumed    checkpoint `onboard-assumed`: the replayed user never clicked on S7, so boarding
//                was assumed when the train left (#18): P5 `¿No subiste? Menú: Siguiente tren`
//                (`assumed-banner=1`); menu item 3 ("I missed it", #20) → S7.
//  s9-transfer   checkpoint `transfer` (Diagonal L3 → L5, in-station): S9 with the curated hint,
//                the walking minutes and the next L5 trains (a real-time poll after the
//                checkpoint), then the next `detail` card.
//  s10-lift      checkpoint `exit` with `preferLift=1` (settings): S10 recommends the lift exit
//                (`Sal por: Provença (ascensor)`, `exit … lift=1 … pref=1`).
//  fgc-ft3-exit  a live FT3 journey on FGC L6, Gràcia → Les Tres Torres (recorded plan, mock GPS):
//                S6 enters by an OSM entrance, S10 exits by an OSM exit (`source=OSM`,
//                `Fuente: © OSM`), then the final walk, reached by itself when the mock GPS
//                surfaces at that exit (`surfaced by=fix`, #25; never a click).
import { sleep } from '../lib/automation';
import type { Scenario } from '../run-hud';
import { click, reach } from './happy-path';
import { shot, startJourney } from './realtime';

const READY = /\[routex\] ready mode=normal/;

function checkpointQuery(checkpoint: string, extra = ''): string {
  return `scenario=espanya-sagrada&checkpoint=${checkpoint}&seedPlaces=demo&imageHealth=ignore${extra}`;
}

/** Context menu → item `n` (the overlay opens on item 1; `down` moves the highlight). */
async function menuItem(sim: Parameters<Scenario['run']>[0], n: number): Promise<void> {
  await sim.input('context_menu');
  await sleep(700);
  for (let i = 1; i < n; i++) {
    await sim.input('down');
    await sleep(300);
  }
  await sim.input('click');
}

export const s8GetOff: Scenario = {
  id: 's8-getoff',
  query: () => checkpointQuery('onboard-getoff'),
  async run(sim, ctx) {
    await sim.waitForLog(READY, 60_000);
    const reached = await sim.waitForLog(/\[routex\] checkpoint reached=onboard-getoff/, 15_000);
    await sim.waitForLog(/\[routex\] screen=onBoard:getOff gen=\d+/, 10_000, reached.entry + 1);
    await shot(sim, ctx, 'onboard-getoff');
    // "Ya bajé / I'm off" → S9 (in-station transfer at Diagonal).
    const mark = await click(sim);
    await sim.waitForLog(/\[routex\] state=TRANSFER/, 10_000, mark);
    await sim.waitForLog(/\[routex\] transfer in-station from=L3 to=L5/, 10_000, mark);
    await sim.waitForLog(/\[routex\] screen=transfer gen=\d+/, 10_000, mark);
    await shot(sim, ctx, 'transfer-after-getoff');
  },
};

export const s8Assumed: Scenario = {
  id: 's8-assumed',
  query: () => checkpointQuery('onboard-assumed'),
  async run(sim, ctx) {
    await sim.waitForLog(READY, 60_000);
    const reached = await sim.waitForLog(/\[routex\] checkpoint reached=onboard-assumed/, 15_000);
    await sim.waitForLog(/\[routex\] boarded=assumed/, 10_000);
    await sim.waitForLog(/\[routex\] assumed-banner=1/, 10_000);
    await sim.waitForLog(/\[routex\] screen=onBoard gen=\d+/, 10_000, reached.entry + 1);
    await shot(sim, ctx, 'onboard-assumed');
    // Menu item 3 "Next train" within UNDO_BOARD_S = "I missed it" → S7 on the next train.
    const mark = sim.mark();
    await menuItem(sim, 3);
    await sim.waitForLog(/\[routex\] input=menu item=3/, 10_000, mark);
    await sim.waitForLog(/\[routex\] alert=next_train outcome=missed/, 10_000, mark);
    await sim.waitForLog(/\[routex\] state=WAITING/, 10_000, mark);
    await sim.waitForLog(/\[routex\] screen=platform gen=\d+/, 10_000, mark);
    await shot(sim, ctx, 'platform-after-undo', 900);
  },
};

export const s9Transfer: Scenario = {
  id: 's9-transfer',
  query: () => checkpointQuery('transfer'),
  async run(sim, ctx) {
    await sim.waitForLog(READY, 60_000);
    const reached = await sim.waitForLog(/\[routex\] checkpoint reached=transfer/, 15_000);
    const t = await sim.waitForLog(/\[routex\] transfer in-station from=L3 to=L5 walkMin=(\d+) hint=1 source=curated next=([1-9]\d*)/, 10_000);
    // The L5 poll at Diagonal runs after the checkpoint (S9 polls every 15–20 s).
    await sim.waitForLog(/\[routex\] realtime fetch key=3:\S+:L5 n=\d+/, 10_000, reached.entry + 1);
    await sim.waitForLog(/\[routex\] screen=transfer gen=\d+/, 10_000, reached.entry + 1);
    await shot(sim, ctx, 'transfer');
    // Swipe: the next detail card (arrival), then back.
    const mark = sim.mark();
    await sim.input('down');
    await sim.waitForLog(/\[routex\] card=1/, 10_000, mark);
    await shot(sim, ctx, 'transfer-card-2');
    console.log(`s9-transfer [${ctx.lang}]: walk ~${t[1]} min, ${t[2]} trains listed`);
  },
};

export const s10Lift: Scenario = {
  id: 's10-lift',
  query: () => checkpointQuery('exit', '&preferLift=1'),
  async run(sim, ctx) {
    await sim.waitForLog(READY, 60_000);
    await sim.waitForLog(/\[routex\] dev harness .* preferLift=1/, 10_000);
    const reached = await sim.waitForLog(/\[routex\] checkpoint reached=exit/, 15_000);
    const e = await sim.waitForLog(/\[routex\] exit name=(.+) kind=elevator lift=1 source=TMB pref=1 then=walk/, 10_000);
    await sim.waitForLog(/\[routex\] screen=exit gen=\d+/, 10_000, reached.entry + 1);
    await shot(sim, ctx, 'exit-lift');
    console.log(`s10-lift [${ctx.lang}]: exit ${e[1]}`);
  },
};

export const fgcFt3Exit: Scenario = {
  id: 'fgc-ft3-exit',
  query: () => 'scenario=ft3-gracia&mockGps=route&speed=12&seedPlaces=demo&imageHealth=ignore',
  async run(sim, ctx) {
    let mark = await startJourney(sim, ctx);
    mark = await reach(sim, ctx, 'walk', mark, 15_000, 'walk');
    const entrance = await sim.waitForLog(/\[routex\] entrance name=(.+) kind=(\w+) lift=[01] source=(OSM|-) pref=0/, 120_000, mark);
    mark = await reach(sim, ctx, 'approach', mark, 60_000);
    // S6 → S7 → S8 by clicks; the ride and the exit at Les Tres Torres run by themselves.
    await sleep(1_500);
    mark = await click(sim);
    mark = await reach(sim, ctx, 'platform', mark, 15_000);
    mark = await click(sim);
    mark = await reach(sim, ctx, 'onBoard', mark, 15_000);
    const exit = await sim.waitForLog(/\[routex\] exit name=(.+) kind=(\w+) lift=([01]) source=OSM pref=0 then=walk/, 120_000, mark);
    mark = await reach(sim, ctx, 'exit', mark, 15_000);
    // S10 → S4 by itself (#25): the mock GPS surfaces at the chosen OSM exit after ~40 fake s and
    // that good fix near the exit moves EXITING to WALK. No click; not the 180 s EXIT_TIMEOUT_S.
    try {
      await sim.waitForLog(/\[routex\] surfaced by=fix/, 15_000, mark);
    } catch {
      throw new Error('S10 did not leave by itself on a fix near the OSM exit (#25): no `surfaced by=fix` within 15 s');
    }
    mark = await reach(sim, ctx, 'walk', mark, 10_000, 'walk-final');
    console.log(`fgc-ft3-exit [${ctx.lang}]: entrance "${entrance[1]}" (${entrance[2]}, ${entrance[3]}); exit "${exit[1]}" (${exit[2]}, lift=${exit[3]})`);
    if (entrance[3] !== 'OSM') throw new Error(`entrance at Gràcia not from OSM: ${entrance[0]}`);
  },
};

export const stationScenarios: Scenario[] = [s8GetOff, s8Assumed, s9Transfer, s10Lift, fgcFt3Exit];
