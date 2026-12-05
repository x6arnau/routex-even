// Slice 9 scenarios: map images on the synthetic Espanya → Sagrada Família trip with the recorded
// tiles (`tiles=fixtures`, implied by `scenario=`), no Worker, no network.
//
//  map-minimap   mockGps=route&speed=4: S4 and S6 minimap rectangle (288 × 144 at 288,144) lit,
//                with full-brightness pixels (route, marker) and the marker at its anchor
//                (heading-up (432, 252), north-up (432, 216)); S6 frames carry the entrance.
//                From `minimap frame` logs: every frame after the first of a visit is ≥ 3 s after
//                the previous one and has a reason (moved > 4 px, turned > 6°, or a scene change).
//  map-still     mockGps=static: the user stands still on S4: after the first frames, no minimap
//                frame and no minimap send for 12 s (stationary = no sends, hud-design §12).
//  map-overview  (overviewReturn=off: S5 is held while walking) S4 click → S5: the overview opens
//                with four tile sends, the tile under the user first; swipe up → zoom 1 (z15
//                streets): all four quadrants lit; walking on, a live refresh ≥ 10 s later resends
//                only the tiles its log says changed; click → S4.
//  map-overview-return  S4 click → S5 while walking (speed=4): S5 auto-returns to S4 by itself
//                (`overview auto-return reason=moving|maneuver|alert`, hud-design S5 edge states),
//                minimap again; the next S5 opens at zoom 0.
//  map-fallback  images=fail&imagesFailN=4&imageProbeS=6&overviewReturn=off (no imageHealth=ignore): three failed
//                sends → `image channel healthy=false` → S4t (`walk:text`, no image sends) and
//                S5t on click; the first probe (6 s) fails → wait doubles (12 s); the second probe
//                succeeds → `healthy=true` → S4 with images again, minimap lit.
import { sleep, type Automation } from '../lib/automation';
import { decodePng, litPixels, type Rect } from '../lib/png';
import type { Scenario, ScenarioContext } from '../run-hud';
import { click, reach } from './happy-path';
import { startWalk } from './walk-guidance';

const MINIMAP: Rect = { x: 288, y: 144, w: 288, h: 144 };
const QUADRANTS: Record<string, Rect> = {
  tileNW: { x: 0, y: 40, w: 288, h: 124 },
  tileNE: { x: 288, y: 40, w: 288, h: 124 },
  tileSW: { x: 0, y: 164, w: 288, h: 124 },
  tileSE: { x: 288, y: 164, w: 288, h: 124 },
};
const QUERY = 'scenario=espanya-sagrada&mockGps=route&speed=4&seedPlaces=demo';

/** Pixels at full brightness (route, markers) inside `rect`. */
function brightPixels(raw: Buffer, rect: Rect): number {
  return litPixels(raw, rect, 250);
}

/** Lit pixels per alpha value inside `rect` (for the report). */
function levels(raw: Buffer, rect: Rect): string {
  const png = decodePng(raw);
  const counts = new Map<number, number>();
  for (let y = rect.y; y < rect.y + rect.h; y++) {
    for (let x = rect.x; x < rect.x + rect.w; x++) {
      const a = png.data[(y * png.width + x) * 4 + 3];
      if (a > 0) counts.set(a, (counts.get(a) ?? 0) + 1);
    }
  }
  return [...counts.entries()].sort((a, b) => a[0] - b[0]).map(([a, n]) => `${a}:${n}`).join(' ');
}

/** Waits for `pattern` after `from`, then for the next send of `container` that succeeded. */
async function frameSent(sim: Automation, pattern: RegExp, container: string, from: number, timeoutMs = 20_000): Promise<{ frame: RegExpMatchArray; next: number }> {
  const frame = await sim.waitForLog(pattern, timeoutMs, from);
  const sent = await sim.waitForLog(new RegExp(`\\[routex\\] image container=${container} ok=1 ms=\\d+`), timeoutMs, frame.entry + 1);
  return { frame, next: sent.entry + 1 };
}

/** Index of the `state=WALK` line (the journey's first walk). */
function walkStart(sim: Automation): number {
  return Math.max(0, sim.seen.findIndex((e) => /\[routex\] state=WALK$/.test(e.message)));
}

async function shoot(sim: Automation, ctx: ScenarioContext, name: string): Promise<Buffer> {
  await sleep(450);
  const raw = await ctx.shot(name);
  if (litPixels(raw) === 0) throw new Error(`${name} rendered nothing`);
  await sim.poll();
  return raw;
}

function assertMinimap(raw: Buffer, name: string, headingUp: boolean): void {
  const lit = litPixels(raw, MINIMAP);
  const bright = brightPixels(raw, MINIMAP);
  const anchor: Rect = headingUp ? { x: 420, y: 240, w: 24, h: 24 } : { x: 420, y: 204, w: 24, h: 24 };
  const marker = brightPixels(raw, anchor);
  console.log(`  ${name}: minimap lit=${lit} bright=${bright} marker=${marker} alpha ${levels(raw, MINIMAP)}`);
  if (lit < 1500) throw new Error(`${name}: minimap rectangle has only ${lit} lit pixels`);
  if (bright < 150) throw new Error(`${name}: no full-brightness route/marker (${bright} px)`);
  if (marker < 25) throw new Error(`${name}: no position marker at the ${headingUp ? 'heading-up' : 'north-up'} anchor (${marker} px)`);
}

interface FrameLog {
  index: number;
  n: number;
  reason: string;
  moved: number;
  turned: number;
  dtMs: number | null;
  heading: string;
  entrance: boolean;
}

function minimapFrames(sim: Automation): FrameLog[] {
  return sim.seen.flatMap((e, index) => {
    const m = e.message.match(/\[routex\] minimap frame n=(\d+) reason=(\w+) moved=([\d.]+) turned=([\d.]+) dtMs=(\d+|-) .* heading=(\w+) frozen=\d entrance=(\d)/);
    return m
      ? [{ index, n: Number(m[1]), reason: m[2], moved: Number(m[3]), turned: Number(m[4]), dtMs: m[5] === '-' ? null : Number(m[5]), heading: m[6], entrance: m[7] === '1' }]
      : [];
  });
}

/** The redraw rule, from the frame logs (hud-design S4: > 4 px or > 6°, ≥ 3 s apart). */
function assertThresholds(frames: FrameLog[]): void {
  for (const f of frames) {
    if (f.reason === 'first') continue;
    if (f.dtMs === null || f.dtMs < 3_000) throw new Error(`minimap frame n=${f.n} only ${f.dtMs} ms after the previous one`);
    if (f.reason === 'moved' && !(f.moved > 4)) throw new Error(`minimap frame n=${f.n} reason=moved but moved=${f.moved}`);
    if (f.reason === 'turned' && !(f.turned > 6)) throw new Error(`minimap frame n=${f.n} reason=turned but turned=${f.turned}`);
    if (!['moved', 'turned', 'scene'].includes(f.reason)) throw new Error(`minimap frame n=${f.n} unexpected reason=${f.reason}`);
  }
}

export const mapMinimap: Scenario = {
  id: 'map-minimap',
  query: () => QUERY,
  async run(sim, ctx) {
    let mark = await startWalk(sim, ctx);
    // First frame of S4 (it may be the hollow pre-fix marker), then a live one; searched from
    // WALK, since startWalk returns after its own screenshot.
    let sent = await frameSent(sim, /\[routex\] minimap frame n=\d+ .*frozen=0 entrance=0/, 'minimap', walkStart(sim), 30_000);
    let raw = await shoot(sim, ctx, 'walk-minimap');
    assertMinimap(raw, 'S4', /heading=up/.test(sent.frame[0]));

    await sleep(12_000);
    sent = await frameSent(sim, /\[routex\] minimap frame n=\d+ reason=(moved|turned|scene)/, 'minimap', sim.mark(), 15_000);
    raw = await shoot(sim, ctx, 'walk-minimap-later');
    assertMinimap(raw, 'S4 later', /heading=up/.test(sent.frame[0]));

    mark = await reach(sim, ctx, 'approach', sent.next, 120_000, 'approach');
    sent = await frameSent(sim, /\[routex\] minimap frame n=\d+ .*entrance=1/, 'minimap', mark, 20_000);
    raw = await shoot(sim, ctx, 'approach-minimap');
    assertMinimap(raw, 'S6', /heading=up/.test(sent.frame[0]));

    const frames = minimapFrames(sim);
    assertThresholds(frames);
    const s4 = frames.filter((f) => !f.entrance).length;
    if (s4 < 4) throw new Error(`only ${s4} S4 minimap frames while walking`);
    const reasons = frames.map((f) => f.reason).join(',');
    console.log(`  minimap frames=${frames.length} (S4 ${s4}, S6 ${frames.length - s4}) reasons=${reasons}`);
  },
};

export const mapStill: Scenario = {
  id: 'map-still',
  query: () => 'scenario=espanya-sagrada&mockGps=static&speed=1&seedPlaces=demo',
  async run(sim, ctx) {
    await startWalk(sim, ctx);
    const sent = await frameSent(sim, /\[routex\] minimap frame n=\d+ .*frozen=0/, 'minimap', walkStart(sim), 30_000);
    const raw = await shoot(sim, ctx, 'walk-still');
    assertMinimap(raw, 'S4 still', /heading=up/.test(sent.frame[0]));
    await sleep(4_000);
    const from = sim.mark();
    await sleep(12_000);
    await sim.poll();
    const later = sim.seen.slice(from).filter((e) => /\[routex\] (minimap frame|image container=minimap)/.test(e.message));
    if (later.length) throw new Error(`standing still, yet ${later.length} minimap frame/send line(s): ${later[0].message}`);
    assertThresholds(minimapFrames(sim));
    console.log(`  still: ${minimapFrames(sim).length} frame(s) in total, none in the last 12 s`);
  },
};

/** Tile sends logged after `from` (container names, in order). */
function tileSends(sim: Automation, from: number, to = sim.seen.length): string[] {
  return sim.seen.slice(from, to).flatMap((e) => {
    const m = e.message.match(/\[routex\] image container=(tile\w+) ok=1/);
    return m ? [m[1]] : [];
  });
}

async function waitTileSends(sim: Automation, from: number, n: number, timeoutMs = 15_000): Promise<string[]> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    await sim.poll();
    const sends = tileSends(sim, from);
    if (sends.length >= n) return sends;
    if (Date.now() > end) throw new Error(`expected ${n} tile sends, saw ${sends.length}`);
    await sleep(200);
  }
}

export const mapOverview: Scenario = {
  id: 'map-overview',
  query: () => `${QUERY}&overviewReturn=off`,
  async run(sim, ctx) {
    await startWalk(sim, ctx);
    let mark = (await frameSent(sim, /\[routex\] minimap frame n=\d+/, 'minimap', walkStart(sim), 30_000)).next;

    // S4 click → S5 (the click waits for the 350 ms menu tap guard).
    mark = await click(sim);
    await sim.waitForLog(/\[routex\] screen=overview gen=\d+/, 10_000, mark);
    let frame = await sim.waitForLog(/\[routex\] overview frame n=\d+ reason=first zoom=0 changed=(\S+) first=(\S+)/, 20_000, mark);
    let sends = await waitTileSends(sim, frame.entry + 1, 4);
    if (frame[2] !== '-' && sends[0] !== frame[2]) throw new Error(`first tile sent ${sends[0]}, expected the user's ${frame[2]}`);
    let raw = await shoot(sim, ctx, 'overview-zoom0');
    const mapLit = litPixels(raw, { x: 0, y: 40, w: 576, h: 248 });
    console.log(`  zoom 0: sends=${sends.join(',')} map lit=${mapLit} bright=${brightPixels(raw, { x: 0, y: 40, w: 576, h: 248 })}`);
    if (mapLit < 400) throw new Error(`overview zoom 0 nearly empty (${mapLit} px)`);
    if (litPixels(raw, { x: 0, y: 0, w: 576, h: 40 }) === 0) throw new Error('overview header empty');

    // Swipe up → zoom 1: streets around the user in every quadrant.
    mark = sim.mark();
    await sim.input('up');
    await sim.waitForLog(/\[routex\] overview zoom=1/, 5_000, mark);
    frame = await sim.waitForLog(/\[routex\] overview frame n=\d+ reason=\w+ zoom=1 changed=(\S+)/, 15_000, mark);
    const changed1 = frame[1] === 'none' ? 0 : frame[1].split(',').length;
    sends = await waitTileSends(sim, frame.entry + 1, changed1);
    raw = await shoot(sim, ctx, 'overview-zoom1');
    for (const [name, rect] of Object.entries(QUADRANTS)) {
      const lit = litPixels(raw, rect);
      if (lit < 300) throw new Error(`overview zoom 1: ${name} has only ${lit} lit pixels`);
    }
    console.log(`  zoom 1: changed=${frame[1]} sends=${sends.join(',')}`);

    // Walking on: a live refresh ≥ 10 s later, resending only what changed.
    const refresh = await sim.waitForLog(/\[routex\] overview frame n=\d+ reason=(moved|turned) zoom=1 changed=(\S+) first=\S+ dtMs=(\d+)/, 30_000, frame.entry + 1);
    if (Number(refresh[3]) < 10_000) throw new Error(`overview refreshed after ${refresh[3]} ms (< 10 s)`);
    await sleep(2_500);
    await sim.poll();
    const nextFrame = sim.seen.findIndex((e, i) => i > refresh.entry && /\[routex\] overview frame/.test(e.message));
    const resent = tileSends(sim, refresh.entry + 1, nextFrame > 0 ? nextFrame : sim.seen.length);
    const expected = refresh[2] === 'none' ? [] : refresh[2].split(',');
    if (resent.length !== expected.length || resent.some((t) => !expected.includes(t))) {
      throw new Error(`refresh changed=${refresh[2]} but sent ${resent.join(',') || 'nothing'}`);
    }
    if (expected.length >= 4) throw new Error('a live refresh resent all four tiles');
    raw = await shoot(sim, ctx, 'overview-refresh');
    console.log(`  live refresh after ${refresh[3]} ms: changed=${refresh[2]} resent=${resent.join(',') || 'none'}`);

    // Click → back to S4, minimap again.
    mark = await click(sim);
    await sim.waitForLog(/\[routex\] screen=(walk|approach) gen=\d+/, 10_000, mark);
    await frameSent(sim, /\[routex\] minimap frame n=\d+ reason=first/, 'minimap', mark, 15_000);
    raw = await shoot(sim, ctx, 'walk-back');
    assertMinimap(raw, 'S4 after S5', true);
  },
};

export const mapFallback: Scenario = {
  id: 'map-fallback',
  query: () => `${QUERY}&images=fail&imagesFailN=4&imageProbeS=6&overviewReturn=off`,
  async run(sim, ctx) {
    let mark = await startWalk(sim, ctx);
    const down = await sim.waitForLog(/\[routex\] image channel healthy=false/, 40_000, mark);
    const text1 = await sim.waitForLog(/\[routex\] screen=walk:text gen=\d+/, 10_000, down.entry);
    let raw = await shoot(sim, ctx, 'walk-text');
    const instr = litPixels(raw, { x: 12, y: 178, w: 552, h: 62 });
    const foot = litPixels(raw, { x: 12, y: 249, w: 552, h: 35 });
    if (instr < 100 || foot < 100) throw new Error(`S4t instr/foot not lit (${instr}/${foot})`);

    // S5t on click, back on click.
    mark = await click(sim);
    await sim.waitForLog(/\[routex\] screen=overview:text gen=\d+/, 10_000, mark);
    raw = await shoot(sim, ctx, 'overview-text');
    if (litPixels(raw, { x: 12, y: 112, w: 552, h: 116 }) < 200) throw new Error('S5t leg list not lit');
    mark = await click(sim);
    await sim.waitForLog(/\[routex\] screen=walk(:text)? gen=\d+/, 10_000, mark);

    // Probe 1 fails (the 4th failing send), the wait doubles; probe 2 succeeds.
    const p1 = await sim.waitForLog(/\[routex\] image probe start waitS=6/, 20_000, down.entry);
    const failed = await sim.waitForLog(/\[routex\] image probe failed nextInS=12/, 10_000, p1.entry);
    const text2 = await sim.waitForLog(/\[routex\] screen=walk:text gen=\d+/, 10_000, failed.entry);
    const p2 = await sim.waitForLog(/\[routex\] image probe start waitS=12/, 25_000, failed.entry);
    const ok = await sim.waitForLog(/\[routex\] image channel healthy=true/, 10_000, p2.entry);
    await sim.waitForLog(/\[routex\] screen=(walk|approach) gen=\d+/, 10_000, p2.entry);
    const sent = await frameSent(sim, /\[routex\] minimap frame n=\d+/, 'minimap', p2.entry, 15_000);
    raw = await shoot(sim, ctx, 'walk-recovered');
    assertMinimap(raw, 'S4 recovered', /heading=up/.test(sent.frame[0]));

    // While text-only: no image sends at all (between the switch and probe 1, and between the probes).
    const between = (a: number, b: number) => sim.seen.slice(a, b).filter((e) => /\[routex\] image container=/.test(e.message)).length;
    const quiet1 = between(text1.entry + 1, p1.entry);
    const quiet2 = between(text2.entry + 1, p2.entry);
    const fails = sim.seen.filter((e) => /\[routex\] dev image fail n=\d+/.test(e.message)).length;
    console.log(`  fallback: dev fails=${fails}, sends while text-only=${quiet1}+${quiet2}, recovered at entry ${ok.entry}`);
    if (fails !== 4) throw new Error(`expected 4 failed sends, saw ${fails}`);
    if (quiet1 + quiet2 > 0) throw new Error(`${quiet1 + quiet2} image sends while in text-only mode`);
  },
};

export const mapOverviewReturn: Scenario = {
  id: 'map-overview-return',
  query: () => QUERY,
  async run(sim, ctx) {
    await startWalk(sim, ctx);
    let mark = (await frameSent(sim, /\[routex\] minimap frame n=\d+/, 'minimap', walkStart(sim), 30_000)).next;
    mark = await click(sim);
    await sim.waitForLog(/\[routex\] screen=overview gen=\d+/, 10_000, mark);
    await sim.waitForLog(/\[routex\] overview frame n=\d+ reason=first zoom=0/, 20_000, mark);
    await shoot(sim, ctx, 'overview-before-return');
    // speed=4: 20 s of engine time on S5 while walking is ~5 s of real time.
    const back = await sim.waitForLog(/\[routex\] overview auto-return reason=(moving|maneuver|alert)/, 30_000, mark);
    await sim.waitForLog(/\[routex\] screen=(walk|approach) gen=\d+/, 10_000, back.entry);
    const sent = await frameSent(sim, /\[routex\] minimap frame n=\d+ reason=first/, 'minimap', back.entry, 15_000);
    const raw = await shoot(sim, ctx, 'walk-after-return');
    assertMinimap(raw, 'S4 after auto-return', /heading=up/.test(sent.frame[0]));
    console.log(`  auto-return reason=${back[1]}`);
    // Reopened: zoom 0 again (a fresh fit).
    mark = await click(sim);
    await sim.waitForLog(/\[routex\] overview frame n=\d+ reason=first zoom=0/, 20_000, mark);
  },
};

export const mapScenarios: Scenario[] = [mapMinimap, mapStill, mapOverview, mapOverviewReturn, mapFallback];
