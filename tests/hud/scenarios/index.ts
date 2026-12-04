import type { Scenario } from '../run-hud';
import { checkpointScenarios } from './checkpoint';
import { gallery } from './gallery';
import { happyPath } from './happy-path';
import { rootExit } from './root-exit';
import { smoke } from './smoke';

export const scenarios: Record<string, Scenario> = {
  [smoke.id]: smoke,
  [gallery.id]: gallery,
  [rootExit.id]: rootExit,
  [happyPath.id]: happyPath,
  ...Object.fromEntries(checkpointScenarios.map((s) => [s.id, s])),
};
