// Screen gallery capture: every screen × variant from the builders' VARIANTS, one screenshot each
// (raw + flattened under tests/hud/out/gallery/<lang>/), plus the contextual menu over S4.
// npm run screens  (= --scenario gallery --lang en,es)
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { sleep, type Automation } from '../lib/automation';
import { litPixels } from '../lib/png';
import type { Scenario } from '../run-hud';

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
