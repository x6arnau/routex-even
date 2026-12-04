// Checkpoint replay: `checkpoint=<id>` replays the scenario through the real engine to a named
// point, freezes the fake clock and renders it. Checks the in-app path of src/dev/scenario-runner.ts
// on a few points of the walkthrough (one simulator launch each).
import { sleep } from '../lib/automation';
import { litPixels } from '../lib/png';
import type { Scenario } from '../run-hud';

const POINTS: Array<[checkpoint: string, screen: string]> = [
  ['approach', 'approach'],
  ['onboard-getoff', 'onBoard:getOff'],
  ['transfer', 'transfer'],
];

export function checkpointScenario(checkpoint: string, screen: string): Scenario {
  return {
    id: `checkpoint-${checkpoint}`,
    query: () => `scenario=espanya-sagrada&checkpoint=${checkpoint}&seedPlaces=demo&imageHealth=ignore`,
    async run(sim, ctx) {
      await sim.waitForLog(/\[routex\] ready mode=normal/, 60_000);
      await sim.waitForLog(new RegExp(`\\[routex\\] checkpoint reached=${checkpoint}`), 15_000);
      await sim.waitForLog(new RegExp(`\\[routex\\] screen=${screen} gen=\\d+`), 10_000);
      await sleep(600);
      const raw = await ctx.shot(checkpoint);
      if (litPixels(raw) === 0) throw new Error(`${checkpoint} rendered nothing`);
    },
  };
}

export const checkpointScenarios: Scenario[] = POINTS.map(([c, s]) => checkpointScenario(c, s));
