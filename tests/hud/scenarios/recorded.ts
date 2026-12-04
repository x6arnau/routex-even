// Recorded TMB plans (slice 3) in the simulator: `scenario=<set>&checkpoint=<STATE>` replays the
// real engine over a recorded golden (fixture client, no Worker) and shoots the screen it lands
// on. Proves real planner data (station names, exits, FGC legs, transfers) fits the layouts.
import { sleep } from '../lib/automation';
import { litPixels } from '../lib/png';
import type { Scenario } from '../run-hud';

const POINTS: Array<[set: string, checkpoint: string, screen: string]> = [
  ['espanya-sagrada-rec', 'READY', 'routeOptions'],
  ['espanya-sagrada-rec', 'WALK', 'walk'],
  ['espanya-sagrada-rec', 'AT_STATION', 'approach'],
  ['espanya-sagrada-rec', 'TRANSFER', 'transfer'],
  ['espanya-sagrada-rec', 'EXITING', 'exit'],
  ['ft3', 'READY', 'routeOptions'],
  ['l8-probe', 'ON_BOARD', 'onBoard'],
];

function recordedScenario(set: string, checkpoint: string, screen: string): Scenario {
  return {
    id: `rec-${set}-${checkpoint.toLowerCase()}`,
    query: () => `scenario=${set}&checkpoint=${checkpoint}&seedPlaces=demo&imageHealth=ignore`,
    async run(sim, ctx) {
      await sim.waitForLog(/\[routex\] ready mode=normal/, 60_000);
      await sim.waitForLog(new RegExp(`\\[routex\\] checkpoint reached=${checkpoint}`), 15_000);
      await sim.waitForLog(new RegExp(`\\[routex\\] screen=${screen}(?::\\S+)? gen=\\d+`), 10_000);
      await sleep(600);
      const raw = await ctx.shot(`${set}-${checkpoint.toLowerCase()}`);
      if (litPixels(raw) === 0) throw new Error(`${set} ${checkpoint} rendered nothing`);
    },
  };
}

export const recordedScenarios: Scenario[] = POINTS.map(([s, c, v]) => recordedScenario(s, c, v));
