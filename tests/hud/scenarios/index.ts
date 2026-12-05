import type { Scenario } from '../run-hud';
import { alertScenarios } from './alerts';
import { checkpointScenarios } from './checkpoint';
import { gallery, readmeScreens } from './gallery';
import { happyPath } from './happy-path';
import { mapScenarios } from './maps';
import { phoneScenarios } from './phone';
import { realtimeScenarios } from './realtime';
import { recordedScenarios } from './recorded';
import { resumeScenarios } from './resume';
import { rootExit } from './root-exit';
import { smoke } from './smoke';
import { stationScenarios } from './stations';
import { walkGuidanceScenarios } from './walk-guidance';

export const scenarios: Record<string, Scenario> = {
  [smoke.id]: smoke,
  [gallery.id]: gallery,
  [readmeScreens.id]: readmeScreens,
  [rootExit.id]: rootExit,
  [happyPath.id]: happyPath,
  ...Object.fromEntries(checkpointScenarios.map((s) => [s.id, s])),
  ...Object.fromEntries(recordedScenarios.map((s) => [s.id, s])),
  ...Object.fromEntries(realtimeScenarios.map((s) => [s.id, s])),
  ...Object.fromEntries(walkGuidanceScenarios.map((s) => [s.id, s])),
  ...Object.fromEntries(stationScenarios.map((s) => [s.id, s])),
  ...Object.fromEntries(resumeScenarios.map((s) => [s.id, s])),
  ...Object.fromEntries(phoneScenarios.map((s) => [s.id, s])),
  ...Object.fromEntries(mapScenarios.map((s) => [s.id, s])),
  ...Object.fromEntries(alertScenarios.map((s) => [s.id, s])),
};
