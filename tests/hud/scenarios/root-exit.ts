// Root exit: normal launch shows the S12 boot card, a click goes to S1, and a double-tap on S1
// calls shutDownPageContainer(1) (Even Hub review rule). The runner resets storage on every launch
// (reset=1), so `seedPlaces=demo` provides the places that make the click land on S1, not first run.
import { sleep } from '../lib/automation';
import { litPixels } from '../lib/png';
import type { Scenario } from '../run-hud';
import { NO_WORKER_ALERTS } from './phone';

export const rootExit: Scenario = {
  id: 'root-exit',
  query: () => 'speed=0&seedPlaces=demo',
  // No fixtures: S1 polls /v1/alerts as soon as it shows (also with the clock frozen), and the
  // runner starts no Worker, so the Vite proxy answers 502 (no banner; S1 says `Metro: normal`).
  allowErrors: NO_WORKER_ALERTS,
  async run(sim, ctx) {
    await sim.waitForLog(/\[routex\] ready mode=normal lang=(es|en)/, 30_000);
    await sim.waitForLog(/\[routex\] screen=system:boot gen=1/, 5_000);
    await sleep(400);
    const boot = await ctx.shot('boot');
    if (litPixels(boot) === 0) throw new Error('boot card is black');

    let mark = sim.mark();
    await sim.input('click');
    await sim.waitForLog(/\[routex\] screen=home gen=\d+/, 8_000, mark);
    await sim.waitForLog(/\[routex\] frame-complete gen=\d+/, 8_000, mark);
    await sleep(400);
    const home = await ctx.shot('home');
    if (litPixels(home) === 0) throw new Error('S1 is black');

    mark = sim.mark();
    await sim.input('double_click');
    await sim.waitForLog(/\[routex\] shutdown exitMode=1/, 8_000, mark);
    await sleep(600);
    await ctx.shot('exit-dialog');
  },
};
