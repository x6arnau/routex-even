// Slice 4 scenarios: live arrivals, the "only just / run" banner and scheduled times.
//
//  approach-tight  synthetic Espanya → Sagrada Família with a slow mock walker (walkSpeed=0.6):
//                  on S6 the tracked train goes only_just → run (P3 banner), a train is lost
//                  (`alert=departure_missed`, banner `Lo pierdes · siguiente hh:mm`) and, after
//                  menu item 3 (Next train, `alert=next_train outcome=retarget`), the banner names
//                  the following train.
//  fgc-l6          recorded FT3 FGC part (near Gràcia → Sarrià) with the FGC GTFS-RT snapshot
//                  recorded at the same moment: S6 and S7 show live L6 departures.
//  l9-scheduled    recorded FT5 (L5 → L9S at Collblanc) on the production path: the fixture
//                  client answers `[]` for L9S exactly like the Worker (iMetro has no L9
//                  predictions), so S9 and S7 show the single scheduled `~` time of the itinerary.
// The fixture client answers everything (no Worker, no keys).
import { sleep, type Automation } from '../lib/automation';
import { litPixels } from '../lib/png';
import type { Scenario, ScenarioContext } from '../run-hud';
import { click, reach } from './happy-path';

const SETTLE_MS = 600;

export async function shot(sim: Automation, ctx: ScenarioContext, name: string, settleMs = SETTLE_MS): Promise<void> {
  await sleep(settleMs);
  const raw = await ctx.shot(name);
  if (litPixels(raw) === 0) throw new Error(`${name} rendered nothing`);
  await sim.poll();
}

/** S12 → S1 → S2 recents → S3 → option `option` (swipes down to it). */
export async function startJourney(sim: Automation, ctx: ScenarioContext, option = 0): Promise<number> {
  await sim.waitForLog(/\[routex\] ready mode=normal lang=(es|en)/, 60_000);
  let mark = await reach(sim, ctx, 'system', 0, 10_000, 'boot');
  mark = await click(sim);
  mark = await reach(sim, ctx, 'home', mark, 10_000);
  await sim.input('down');
  await sleep(500);
  mark = await click(sim);
  await sim.waitForLog(/\[routex\] screen=destinations:recent gen=\d+/, 10_000, mark);
  await sleep(400);
  mark = await click(sim);
  mark = await reach(sim, ctx, 'routeOptions:options', mark, 15_000, 'routeOptions');
  for (let i = 0; i < option; i++) {
    await sim.input('down');
    await sleep(400);
  }
  return click(sim);
}

export const approachTight: Scenario = {
  id: 'approach-tight',
  query: () => 'scenario=espanya-sagrada&mockGps=route&speed=6&walkSpeed=0.6&seedPlaces=demo&imageHealth=ignore',
  async run(sim, ctx) {
    let mark = await startJourney(sim, ctx);
    mark = await reach(sim, ctx, 'walk', mark, 15_000, 'walk');
    // The first real-time status can arrive with the AT_STATION entry itself, before S6 is on
    // screen (a slow walker's v_eta makes `run` likely right away): look from the walk on.
    const fromWalk = mark;
    await sim.waitForLog(/\[routex\] screen=approach(?::\S+)? gen=\d+/, 120_000, mark);
    await shot(sim, ctx, 'approach');
    // The slow walker loses slack on every train: only just and run (P3) in either order, and on
    // S6 a train lost for good: `Lo pierdes · siguiente hh:mm` (6 fake s ≈ 1 real s at speed 6,
    // so it is shot at once) and a silent retarget; a miss while still in WALK logs `shown=0` (no
    // banner in S4) and does not count. Every match continues from the entry after it, so nothing
    // logged while a screenshot is taken is skipped.
    const event = /\[routex\] (?:departure=(only_just|run) in=\d+s realtime=1|alert=departure_missed next=(\d{2}:\d{2})(?! shown=0))/;
    const seen = new Set<string>();
    let from = fromWalk;
    while (seen.size < 3) {
      const m = await sim.waitForLog(event, 240_000, from);
      from = m.entry + 1;
      const status = m[1] ?? 'missed';
      if (seen.has(status)) continue;
      seen.add(status);
      if (status === 'missed') {
        await shot(sim, ctx, 'approach-missed', 0);
        console.log(`approach-tight [${ctx.lang}]: missed, next train ${m[2]}`);
      } else await shot(sim, ctx, `approach-${status.replace('_', '-')}`);
    }
    // Menu item 3: Next train → an immediate poll and the banner `Siguiente: [L3] hh:mm (n min)`.
    mark = sim.mark();
    await sim.input('context_menu');
    await sleep(700);
    await sim.input('down');
    await sleep(300);
    await sim.input('down');
    await sleep(300);
    await sim.input('click');
    await sim.waitForLog(/\[routex\] input=menu item=3/, 10_000, mark);
    await sim.waitForLog(/\[routex\] effect=refreshRealtime/, 10_000, mark);
    const next = await sim.waitForLog(/\[routex\] alert=next_train outcome=(\w+)/, 10_000, mark);
    await shot(sim, ctx, 'approach-next-train', 0);
    if (next[1] !== 'retarget') throw new Error(`menu 3 on S6: expected outcome=retarget, got ${next[1]}`);
    const states = sim.seen.map((e) => e.message.match(/\[routex\] departure=(\w+)/)?.[1]).filter(Boolean);
    console.log(`approach-tight [${ctx.lang}]: departure ${states.join(' → ')}; next_train ${next[1]}`);
  },
};

export const fgcL6: Scenario = {
  id: 'fgc-l6',
  query: () => 'scenario=ft3-gracia&checkpoint=AT_STATION&seedPlaces=demo&imageHealth=ignore',
  async run(sim, ctx) {
    await sim.waitForLog(/\[routex\] ready mode=normal/, 60_000);
    const reached = await sim.waitForLog(/\[routex\] checkpoint reached=AT_STATION/, 15_000);
    // The runtime poller fetched the recorded GTFS-RT snapshot after the checkpoint (not the
    // replayed `arrivals key=` lines of the checkpoint itself): live L6 trains at Gràcia.
    await sim.waitForLog(/\[routex\] realtime fetch key=1:GR1:L6 n=\d+ realtime=[1-9]/, 10_000, reached.entry + 1);
    await sim.waitForLog(/\[routex\] screen=approach gen=\d+/, 10_000);
    await shot(sim, ctx, 'fgc-l6-approach');
    const mark = await click(sim);
    await sim.waitForLog(/\[routex\] state=WAITING/, 10_000, mark);
    await sim.waitForLog(/\[routex\] screen=platform gen=\d+/, 10_000, mark);
    await shot(sim, ctx, 'fgc-l6-platform');
  },
};

export const l9Scheduled: Scenario = {
  id: 'l9-scheduled',
  query: () => 'scenario=ft5&checkpoint=TRANSFER&seedPlaces=demo&imageHealth=ignore',
  async run(sim, ctx) {
    await sim.waitForLog(/\[routex\] ready mode=normal/, 60_000);
    const reached = await sim.waitForLog(/\[routex\] checkpoint reached=TRANSFER/, 15_000);
    // No L9 predictions: the Worker's empty answer, so the schedule drives S9 and S7.
    await sim.waitForLog(/\[routex\] realtime fetch key=3:916:L9S n=0 realtime=0/, 10_000, reached.entry + 1);
    await sim.waitForLog(/\[routex\] screen=transfer gen=\d+/, 10_000);
    await shot(sim, ctx, 'l9-transfer');
    const mark = await click(sim);
    await sim.waitForLog(/\[routex\] state=WAITING/, 10_000, mark);
    await sim.waitForLog(/\[routex\] screen=platform gen=\d+/, 10_000, mark);
    await shot(sim, ctx, 'l9-platform');
  },
};

export const realtimeScenarios: Scenario[] = [approachTight, fgcL6, l9Scheduled];
