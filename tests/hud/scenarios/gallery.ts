// Screen gallery capture: every screen × variant from the builders' VARIANTS, one screenshot each
// (raw + flattened under tests/hud/out/gallery/<lang>/), plus the contextual menu over S4.
// npm run screens  (= --scenario gallery --lang en,es)
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { sleep, type Automation } from '../lib/automation';
import { litPixels } from '../lib/png';
import { README_SCREENS } from '../readme-screens';
import type { Scenario, ScenarioContext } from '../run-hud';

/** Time for the simulator to paint after the last bridge call resolved. */
const SETTLE_MS = 350;

interface ShotEntry {
  index: number;
  id: string;
  title: string;
  file: string;
  lit: number;
}

async function waitItem(sim: Automation, index: number, from: number, timeoutMs = 15_000): Promise<RegExpMatchArray> {
  return sim.waitForLog(new RegExp(`\\[routex\\] gallery ${index}/(\\d+) id=(\\S+) title=(.+)$`), timeoutMs, from);
}

export const gallery: Scenario = {
  id: 'gallery',
  query: () => 'gallery=1&speed=0&imageHealth=ignore',
  async run(sim, ctx) {
    await sim.waitForLog(/\[routex\] ready mode=gallery/, 60_000);
    const first = await waitItem(sim, 1, 0);
    const total = Number(first[1]);
    const manifest: ShotEntry[] = [];
    let match: RegExpMatchArray = first;
    let menuShot = false;
    let shots = 0;
    const fileName = (name: string) => `${String(++shots).padStart(2, '0')}-${name}.png`;

    for (let i = 1; i <= total; i++) {
      const id = match[2];
      const title = match[3];
      await sleep(SETTLE_MS);
      const name = id.replace(/:/g, '-');
      const raw = await ctx.shot(name);
      const lit = litPixels(raw);
      if (lit === 0) throw new Error(`gallery item ${i} (${id}) rendered nothing`);
      manifest.push({ index: i, id, title, file: fileName(name), lit });

      // Contextual menu overlay on the first S4 item: open, shoot, select item 1, then carry on.
      if (!menuShot && id.startsWith('walk:')) {
        menuShot = true;
        const mark = sim.mark();
        await sim.input('context_menu');
        await sleep(800);
        const menuRaw = await ctx.shot('walk-menu');
        if (litPixels(menuRaw) === 0) throw new Error('menu overlay rendered nothing');
        manifest.push({ index: i, id: 'menu:walk', title: 'Contextual menu over S4', file: fileName('walk-menu'), lit: litPixels(menuRaw) });
        await sim.input('click');
        await sim.waitForLog(/\[routex\] menu item=(\d+)/, 5_000, mark);
        await sleep(600); // past the 350 ms click guard
      }

      if (i === total) break;
      const mark = sim.mark();
      await sim.input('click');
      try {
        match = await waitItem(sim, i + 1, mark, 8_000);
      } catch {
        // A still-open overlay can swallow the first click: retry once.
        await sim.input('click');
        match = await waitItem(sim, i + 1, mark, 10_000);
      }
    }

    // Double-tap goes back one item and never exits in gallery mode.
    const mark = sim.mark();
    await sim.input('double_click');
    await waitItem(sim, total - 1, mark, 8_000);
    if (sim.seen.slice(mark).some((e) => /shutdown/.test(e.message))) throw new Error('gallery double-tap triggered shutdown');

    writeFileSync(path.join(ctx.outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
    console.log(`gallery [${ctx.lang}]: ${manifest.length} screenshots`);
  },
};

/** One README capture: the row, its screenshot files (raw + flattened) and lit pixels. */
export interface ReadmeShot {
  slug: string;
  item: string;
  file: string;
  raw: string;
  lit: number;
}

/** The capture of one README row: the files ctx.shot actually wrote for it. */
function entry(ctx: ScenarioContext, slug: string, item: string, lit: number): ReadmeShot {
  if (!ctx.lastShot) throw new Error(`no screenshot recorded for ${slug}`);
  return { slug, item, file: ctx.lastShot.file, raw: ctx.lastShot.raw, lit };
}

/**
 * The README screenshot set (tests/hud/readme-screens.ts): the gallery restricted to those items
 * (`items=`), in README order; `menu` opens the contextual menu over the previous item. Writes
 * `readme.json` next to the shots; `npm run screens -- --out <dir>` exports them.
 */
export const readmeScreens: Scenario = {
  id: 'readme-screens',
  query: () => `gallery=1&speed=0&imageHealth=ignore&items=${README_SCREENS.filter((r) => r.item !== 'menu').map((r) => r.item).join(',')}`,
  async run(sim, ctx) {
    await sim.waitForLog(/\[routex\] ready mode=gallery/, 60_000);
    if (sim.seen.some((e) => /gallery unknown item=/.test(e.message))) throw new Error(sim.seen.find((e) => /gallery unknown item=/.test(e.message))!.message);
    let match = await waitItem(sim, 1, 0);
    const total = Number(match[1]);
    const expected = README_SCREENS.filter((r) => r.item !== 'menu').length;
    if (total !== expected) throw new Error(`gallery has ${total} items, expected ${expected}`);
    const shots: ReadmeShot[] = [];
    let shown = 1;
    for (let r = 0; r < README_SCREENS.length; r++) {
      const row = README_SCREENS[r];
      if (row.item === 'menu') {
        const mark = sim.mark();
        await sim.input('context_menu');
        await sleep(800);
        const raw = await ctx.shot(row.slug);
        const lit = litPixels(raw);
        if (lit === 0) throw new Error('menu overlay rendered nothing');
        shots.push(entry(ctx, row.slug, row.item, lit));
        await sim.input('click');
        await sim.waitForLog(/\[routex\] menu item=(\d+)/, 5_000, mark);
        await sleep(600); // past the 350 ms click guard
        continue;
      }
      if (shots.length > 0) {
        // Advance only now, so a following `menu` row opens over the item just captured.
        const mark = sim.mark();
        await sim.input('click');
        try {
          match = await waitItem(sim, shown + 1, mark, 8_000);
        } catch {
          await sim.input('click'); // a still-open overlay can swallow the first click
          match = await waitItem(sim, shown + 1, mark, 10_000);
        }
        shown += 1;
      }
      if (match[2] !== row.item) throw new Error(`gallery showed ${match[2]}, expected ${row.item}`);
      await sleep(SETTLE_MS);
      const raw = await ctx.shot(row.slug);
      const lit = litPixels(raw);
      if (lit === 0) throw new Error(`${row.item} rendered nothing`);
      shots.push(entry(ctx, row.slug, row.item, lit));
    }
    if (shown !== total) throw new Error(`captured ${shown} of ${total} gallery items`);
    writeFileSync(path.join(ctx.outDir, 'readme.json'), JSON.stringify(shots, null, 2));
    console.log(`readme-screens [${ctx.lang}]: ${shots.length} screenshots`);
  },
};
