import type { Scenario } from '../run-hud';
import { smoke } from './smoke';

export const scenarios: Record<string, Scenario> = {
  [smoke.id]: smoke,
};
