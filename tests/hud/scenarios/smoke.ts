// Slice 0 smoke protocol: records what simulator 0.9.5 actually does with images, menus,
// long press, text brightness, location and storage. Output: tests/hud/out/smoke/verdict.json.
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { sleep, type Automation } from '../lib/automation';
import { alphaLevels, litPixels } from '../lib/png';
import type { Scenario } from '../run-hud';

export const smoke: Scenario = {
  id: 'smoke',
  query: () => 'smoke=1&speed=0',
  async run(sim: Automation, ctx) {
    const verdict: Record<string, unknown> = {};
    await sim.waitForLog(/\[routex\] ready mode=smoke/, 20_000);
    verdict.consoleEntrySample = sim.seen[0]?.raw;
    await ctx.shot('boot');

    // Images
    let mark = sim.mark();
    await sim.input('click');
    await sim.waitForLog(/smoke step=images done/, 15_000, mark);
    await sleep(800);
    const imgShot = await ctx.shot('images');
    const results = sim.seen.slice(mark).map((e) => e.message).filter((m) => m.includes('smoke image'));
    verdict.imageResults = results;
    verdict.litArrow = litPixels(imgShot, { x: 16, y: 214, w: 64, h: 64 });
    verdict.litMinimap = litPixels(imgShot, { x: 288, y: 144, w: 288, h: 144 });

    // Menu
    mark = sim.mark();
    await sim.input('click');
    await sim.waitForLog(/smoke step=menu rebuild=/, 10_000, mark);
    await sleep(500);
    await sim.input('context_menu');
    await sleep(700);
    await ctx.shot('menu');
    await sim.input('down');
    await sleep(300);
    await sim.input('click');
    try {
      const m = await sim.waitForLog(/\[routex\] menu item=(\d+)/, 5_000, mark);
      verdict.menuItemClicked = Number(m[1]);
    } catch {
      verdict.menuItemClicked = null;
    }

    // Long press
    mark = sim.mark();
    await sim.input('long_press');
    await sleep(400);
    await sim.input('long_press_release');
    await sleep(600);
    verdict.longPressEvents = sim.seen.slice(mark).map((e) => e.message).filter((m) => m.includes('smoke event'));

    // Brightness (the click may first close a still-open menu, so retry once)
    mark = sim.mark();
    await sim.input('click');
    try {
      await sim.waitForLog(/smoke step=brightness/, 4_000, mark);
    } catch {
      await sim.input('click');
      await sim.waitForLog(/smoke step=brightness/, 6_000, mark);
    }
    await sleep(600);
    const bright = await ctx.shot('brightness');
    verdict.brightnessAlpha = [0, 1, 2, 3, 4].map((level) => {
      const levels = alphaLevels(bright, { x: 8, y: 10 + level * 52, w: 560, h: 40 });
      return { level, maxAlpha: levels[levels.length - 1] ?? 0, distinct: levels.length };
    });

    // Location + storage
    mark = sim.mark();
    await sim.input('click');
    const loc = await sim.waitForLog(/smoke step=location outcome=(\S+)/, 10_000, mark);
    verdict.location = loc[1];
    const st = await sim.waitForLog(/smoke step=storage local=(\d+) bridge=(\S+)/, 5_000, mark);
    verdict.storage = { localBefore: Number(st[1]), bridge: st[2] };

    const lit = Number(verdict.litArrow) > 0 && Number(verdict.litMinimap) > 0;
    verdict.imagesVisible = lit;
    writeFileSync(path.join(ctx.outDir, 'verdict.json'), JSON.stringify(verdict, null, 2));
    console.log(JSON.stringify(verdict, null, 2));
    console.log(lit ? 'IMAGE_LIT' : 'IMAGE_BLANK');
  },
};
