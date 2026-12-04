// Happy path (product-spec §7) end to end in the simulator, with NO Worker and NO keys: the
// fixture client answers, the mock GPS walks the route and the fake clock runs at `speed`.
// S12 boot → S1 → S2 (recents) → S3 → S4 → S6 → S7 → S8 → S9 → S7 → S8 → S10 → S4 → S11.
// Asserts the order of `[routex] screen=` ids (variants allowed) and shoots every new screen.
import { sleep, type Automation } from '../lib/automation';
import { litPixels } from '../lib/png';
import type { Scenario, ScenarioContext } from '../run-hud';

/** Fake seconds per real second: the whole trip (~32 fake min) takes ~2.5 real min. */
const SPEED = 12;
const SETTLE_MS = 450;

const EXPECTED = [
  'system', 'home', 'destinations', 'routeOptions', 'walk', 'approach', 'platform', 'onBoard',
  'transfer', 'platform', 'onBoard', 'exit', 'walk', 'arrived',
];

export function screenRe(screen: string): RegExp {
  return new RegExp(`\\[routex\\] screen=${screen}(?::\\S+)? gen=\\d+`);
}

/** Waits for a screen log after `from`, settles, shoots and checks something is lit. */
export async function reach(sim: Automation, ctx: ScenarioContext, screen: string, from: number, timeoutMs: number, shot = screen): Promise<number> {
  await sim.waitForLog(screenRe(screen), timeoutMs, from);
  await sleep(SETTLE_MS);
  const raw = await ctx.shot(shot);
  if (litPixels(raw) === 0) throw new Error(`${shot} rendered nothing`);
  return sim.mark();
}

export async function click(sim: Automation): Promise<number> {
  const mark = sim.mark();
  await sim.input('click');
  return mark;
}

/** The ordered screen ids from the console (variants dropped, consecutive duplicates collapsed). */
export function screenOrder(messages: readonly string[]): string[] {
  const out: string[] = [];
  for (const m of messages) {
    const hit = m.match(/\[routex\] screen=([A-Za-z]+)/);
    if (hit && out[out.length - 1] !== hit[1]) out.push(hit[1]);
  }
  return out;
}

export const happyPath: Scenario = {
  id: 'happy-path',
  query: () => `scenario=espanya-sagrada&mockGps=route&speed=${SPEED}&seedPlaces=demo&imageHealth=ignore`,
  async run(sim, ctx) {
    await sim.waitForLog(/\[routex\] ready mode=normal lang=(es|en)/, 60_000);
    let mark = await reach(sim, ctx, 'system', 0, 10_000, 'boot');

    // S12 → S1
    mark = await click(sim);
    mark = await reach(sim, ctx, 'home', mark, 10_000);

    // S1 → S2 recents: highlight "Recent" (index 1), then click.
    await sim.input('down');
    await sleep(500);
    mark = await click(sim);
    const destMark = mark;
    await sim.waitForLog(/\[routex\] screen=destinations(:\S+)? gen=\d+/, 10_000, destMark);
    const dest = sim.seen.slice(destMark).find((e) => /screen=destinations/.test(e.message))?.message ?? '';
    if (!/destinations:recent/.test(dest)) {
      // The list click arrived without an index: go back and try the highlight once more.
      throw new Error(`expected recents, got "${dest}"`);
    }
    await sleep(SETTLE_MS);
    await ctx.shot('destinations');
    mark = sim.mark();

    // S2 → S3: the scenario destination is the first recent.
    mark = await click(sim);
    mark = await reach(sim, ctx, 'routeOptions:options', mark, 15_000, 'routeOptions');

    // S3 → S4: option 1 (L3 » L5).
    mark = await click(sim);
    mark = await reach(sim, ctx, 'walk', mark, 15_000, 'walk');
    // A few seconds of walking (distance and maneuver update), then the approach at 300 m.
    await sleep(4_000);
    await ctx.shot('walk-moving');
    mark = await reach(sim, ctx, 'approach', mark, 90_000);

    // S6 → S7: "I'm inside".
    await sleep(3_000);
    await ctx.shot('approach-later');
    mark = await click(sim);
    mark = await reach(sim, ctx, 'platform', mark, 15_000, 'platform-l3');

    // S7 → S8: "I'm on the train".
    mark = await click(sim);
    mark = await reach(sim, ctx, 'onBoard', mark, 15_000, 'onboard-l3');
    mark = await reach(sim, ctx, 'onBoard:getOff', mark, 120_000, 'onboard-getoff');

    // S8 → S9 (the ride ends by itself), S9 → S7: "I'm on the platform".
    mark = await reach(sim, ctx, 'transfer', mark, 60_000);
    mark = await click(sim);
    mark = await reach(sim, ctx, 'platform', mark, 15_000, 'platform-l5');

    // S7 → S8 → S10.
    mark = await click(sim);
    mark = await reach(sim, ctx, 'onBoard', mark, 15_000, 'onboard-l5');
    mark = await reach(sim, ctx, 'exit', mark, 90_000);

    // S10 → S4: the mock GPS surfaces at the exit (~40 fake s); click if it takes too long.
    try {
      mark = await reach(sim, ctx, 'walk', mark, 15_000, 'walk-final');
    } catch {
      mark = await click(sim);
      mark = await reach(sim, ctx, 'walk', mark, 10_000, 'walk-final');
    }
    mark = await reach(sim, ctx, 'arrived', mark, 60_000);

    const order = screenOrder(sim.seen.map((e) => e.message));
    if (JSON.stringify(order) !== JSON.stringify(EXPECTED)) {
      throw new Error(`screen order:\n  got      ${order.join(' → ')}\n  expected ${EXPECTED.join(' → ')}`);
    }
    const states = sim.seen.map((e) => e.message.match(/\[routex\] state=(\w+)/)?.[1]).filter(Boolean);
    console.log(`happy-path [${ctx.lang}]: ${order.join(' → ')}`);
    console.log(`  states: ${states.join(' → ')}`);
  },
};
