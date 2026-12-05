// Slice 5 scenarios: walking guidance and rerouting on the synthetic Espanya → Sagrada Família
// trip (fixture client, no Worker). The fixture /walk answers after `latency` real ms so the P4
// `Recalculando...` banner is on screen long enough to be shot (well inside REROUTE_TIMEOUT_S).
//
//  offroute     mockGps=route&offroute=150: 150 m into the first walk the walker steps 40 m off
//               the route; S4 shows `Recalculando...` (P4) with the direct-bearing arrow, a new
//               walk route is applied (`walk result … reroute=1`) and the trip continues to S6.
//               From the logs: every automatic reroute (`alert=off_route n= t=<fake ms>`) is
//               ≥ 15 s after the previous one, and REROUTING is entered once per reroute.
//  offroute-fail the excursion held for 200 m (offrouteHold=200, ~140 s off route) with every /walk
//               failing (fail=walk:UPSTREAM_ERROR): the old route is kept with `Sin ruta nueva ·
//               sigue la flecha` (P4); ≥ 3 attempts, the second ≥ 15 s after the first and the
//               third ≥ 30 s after the second (back-off); the P4 state ends (back on route or at
//               the 300 m approach line) and S6 shows the entrance guidance, not the direct arrow.
//  turn-around  mockGps=route&reverse=120: the walker turns back after 120 m; S4 shows
//               `Da la vuelta` / `Turn around` (P4) with the U-turn arrow, then a reroute leads
//               forward again.
//  walk-swipe   swipes on S4 cycle the banner info cards (`card=<n>`): next maneuver, full
//               instruction, arrival, next train; one screenshot per card (after the P7 start
//               hint of the first seconds, which a banner-over-card rule keeps on top).
import { sleep, type Automation } from '../lib/automation';
import { litPixels } from '../lib/png';
import type { Scenario, ScenarioContext } from '../run-hud';
import { click, reach } from './happy-path';

const SETTLE_MS = 450;

async function shot(sim: Automation, ctx: ScenarioContext, name: string, settleMs = SETTLE_MS): Promise<void> {
  await sleep(settleMs);
  const raw = await ctx.shot(name);
  if (litPixels(raw) === 0) throw new Error(`${name} rendered nothing`);
  await sim.poll();
}

/** S12 → S1 → S2 recents → S3 → option 1 → S4. Returns the mark after S4. */
export async function startWalk(sim: Automation, ctx: ScenarioContext): Promise<number> {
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
  mark = await reach(sim, ctx, 'routeOptions:options', mark, 20_000, 'routeOptions');
  mark = await click(sim);
  return reach(sim, ctx, 'walk', mark, 20_000, 'walk');
}

/** Fake-clock times of the automatic reroutes, from `alert=off_route n=<k> t=<ms>`. */
function rerouteTimes(sim: Automation): number[] {
  return sim.seen.flatMap((e) => {
    const m = e.message.match(/\[routex\] alert=off_route n=\d+ t=(\d+)/);
    return m ? [Number(m[1])] : [];
  });
}

function assertRateLimit(sim: Automation, label: string): void {
  const times = rerouteTimes(sim);
  const states = sim.seen.filter((e) => /\[routex\] state=REROUTING$/.test(e.message)).length;
  const gaps = times.slice(1).map((t, i) => t - times[i]);
  if (gaps.some((g) => g < 15_000)) throw new Error(`${label}: two reroutes within 15 s (gaps ${gaps.join(', ')} ms)`);
  if (states !== times.length) throw new Error(`${label}: ${states} REROUTING states for ${times.length} automatic reroutes`);
  console.log(`  ${label}: ${times.length} automatic reroute(s), gaps ${gaps.length ? gaps.map((g) => `${g / 1000}s`).join(', ') : '-'}; REROUTING ×${states}`);
}

export const offroute: Scenario = {
  id: 'offroute',
  query: () => 'scenario=espanya-sagrada&mockGps=route&offroute=150&speed=4&latency=1200&seedPlaces=demo&imageHealth=ignore',
  // The fixture client's walk fetch may warn if the reroute is superseded; never an error.
  async run(sim, ctx) {
    let mark = await startWalk(sim, ctx);
    const banner = await sim.waitForLog(/\[routex\] route-banner=walk\.(offRoute|rerouting)/, 120_000, mark);
    await shot(sim, ctx, `banner-${banner[1]}`, 250);
    mark = banner.entry + 1;
    const result = await sim.waitForLog(/\[routex\] walk result leg=0 source=(\w+)(?: stale=1)? reroute=1/, 30_000, mark);
    mark = result.entry + 1;
    await sim.waitForLog(/\[routex\] route-banner=none/, 30_000, mark);
    await shot(sim, ctx, 'rerouted');
    mark = sim.mark();
    await sim.waitForLog(/\[routex\] screen=approach(?::\S+)? gen=\d+/, 180_000, mark);
    await shot(sim, ctx, 'approach');
    assertRateLimit(sim, `offroute [${ctx.lang}]`);
    if (rerouteTimes(sim).length < 1) throw new Error('no automatic reroute');
  },
};

export const offrouteFail: Scenario = {
  id: 'offroute-fail',
  query: () => 'scenario=espanya-sagrada&mockGps=route&offroute=150&offrouteHold=200&speed=4&fail=walk:UPSTREAM_ERROR&seedPlaces=demo&imageHealth=ignore',
  // The runner warns `walk failed code=UPSTREAM_ERROR` for each attempt (expected, a warning).
  async run(sim, ctx) {
    let mark = await startWalk(sim, ctx);
    const failed = await sim.waitForLog(/\[routex\] route-banner=walk\.rerouteFailed/, 120_000, mark);
    await shot(sim, ctx, 'reroute-failed', 250);
    mark = failed.entry + 1;
    // A second attempt after ≥ 15 s (the walker is still 40 m off), a third ≥ 30 s later.
    await sim.waitForLog(/\[routex\] alert=off_route n=2 /, 60_000, mark);
    await sim.waitForLog(/\[routex\] alert=off_route n=3 /, 90_000, mark);
    // The P4 state ends either back on route or at #12 (the 300 m line can come while still
    // 40 m off: AT_STATION clears the off-route / failed-reroute state, so S6 shows the
    // maneuver guidance, never the direct-bearing arrow).
    await sim.waitForLog(/\[routex\] route-banner=none/, 180_000, mark);
    await sim.waitForLog(/\[routex\] screen=approach(?::\S+)? gen=\d+/, 180_000, mark);
    await shot(sim, ctx, 'approach-after-failures');
    assertRateLimit(sim, `offroute-fail [${ctx.lang}]`);
    const times = rerouteTimes(sim);
    if (times.length < 3) throw new Error(`back-off: only ${times.length} attempt(s) while held off route`);
    if (times[1] - times[0] < 15_000) throw new Error('back-off: the second attempt came < 15 s after the first');
    if (times[2] - times[1] < 30_000) throw new Error('back-off: the third attempt came < 30 s after the second');
  },
};

export const turnAround: Scenario = {
  id: 'turn-around',
  query: () => 'scenario=espanya-sagrada&mockGps=route&reverse=120&speed=4&latency=1200&seedPlaces=demo&imageHealth=ignore',
  async run(sim, ctx) {
    let mark = await startWalk(sim, ctx);
    const m = await sim.waitForLog(/\[routex\] route-banner=walk\.turnAround/, 120_000, mark);
    await sim.waitForLog(/\[routex\] alert=turn_around/, 5_000, mark);
    await shot(sim, ctx, 'turn-around', 300);
    mark = m.entry + 1;
    // Still walking back: the off-route path reroutes (≥ 30 m below the peak), then forward.
    await sim.waitForLog(/\[routex\] walk result leg=0 source=\w+(?: stale=1)? reroute=1/, 120_000, mark);
    await sim.waitForLog(/\[routex\] route-banner=none/, 30_000, mark);
    await shot(sim, ctx, 'forward-again');
    assertRateLimit(sim, `turn-around [${ctx.lang}]`);
  },
};

export const walkSwipe: Scenario = {
  id: 'walk-swipe',
  query: () => 'scenario=espanya-sagrada&mockGps=route&speed=1&seedPlaces=demo&imageHealth=ignore',
  async run(sim, ctx) {
    const mark0 = sim.mark();
    await startWalk(sim, ctx);
    // At the start of the leg the P7 `Empieza a caminar` hint (no heading yet) holds the banner
    // slot, and a banner always wins over the info cards: shoot it, then wait until the GPS
    // course takes over (`start-hint=0`) before cycling the cards.
    if (sim.seen.slice(mark0).some((e) => /\[routex\] start-hint=1$/.test(e.message))) {
      await shot(sim, ctx, 'start-hint', 200);
      await sim.waitForLog(/\[routex\] start-hint=0$/, 30_000, mark0);
      await sleep(300);
    }
    await shot(sim, ctx, 'card-0-then', 300);
    const names = ['card-1-instruction', 'card-2-arrival', 'card-3-next-train'];
    for (let i = 1; i <= 3; i++) {
      const mark = sim.mark();
      await sim.input('down');
      await sim.waitForLog(new RegExp(`\\[routex\\] card=${i}$`), 5_000, mark);
      await shot(sim, ctx, names[i - 1]);
      await sleep(350); // swipe throttle
    }
    // Swipe up goes back one card; down past the last wraps to the first.
    let mark = sim.mark();
    await sim.input('up');
    await sim.waitForLog(/\[routex\] card=2$/, 5_000, mark);
    await sleep(400);
    mark = sim.mark();
    await sim.input('down');
    await sim.waitForLog(/\[routex\] card=3$/, 5_000, mark);
    await sleep(400);
    mark = sim.mark();
    await sim.input('down');
    await sim.waitForLog(/\[routex\] card=4$/, 5_000, mark);
    await shot(sim, ctx, 'card-4-wraps-to-then');
  },
};

export const walkGuidanceScenarios: Scenario[] = [offroute, offrouteFail, turnAround, walkSwipe];
