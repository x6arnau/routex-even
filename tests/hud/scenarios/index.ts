import type { Scenario } from '../run-hud';
import { gallery } from './gallery';
import { rootExit } from './root-exit';
import { smoke } from './smoke';

export const scenarios: Record<string, Scenario> = {
  [smoke.id]: smoke,
  [gallery.id]: gallery,
  [rootExit.id]: rootExit,
};
