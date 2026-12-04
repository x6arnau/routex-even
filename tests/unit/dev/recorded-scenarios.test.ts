// The recorded TMB goldens (slice 3) as fixture-client scenarios: the real engine must drive
// each of them from route options to arrival, and every screen on the way must render in both
// languages within the page budget (renderScreen throws on overflow).
import { describe, expect, it } from 'vitest';
import { FixtureData, loadScenario } from '../../../src/dev/fixture-client';
import { checkpointView, replayScenario } from '../../../src/dev/scenario-runner';
import { renderScreen } from '../../../src/glasses/screens';

const RECORDED = ['ft1', 'ft3', 'ft4', 'ft5', 'espanya-sagrada-rec', 'l8-probe', 'l12-probe'];
const STATES = ['READY', 'WALK', 'AT_STATION', 'WAITING', 'ON_BOARD', 'ARRIVED'];

describe.each(RECORDED)('recorded scenario %s', async (id) => {
  const data = new FixtureData(await loadScenario(id));

  it('is a real (non-synthetic) TMB plan', () => {
    expect(data.scenario.meta.synthetic).toBe(false);
    expect(data.set.plan.source).toBe('tmb-planner');
    expect(data.set.plan.data.length).toBeGreaterThan(0);
  });

  it.each(STATES)('reaches %s and renders it', (state) => {
    const result = replayScenario(data, state, { maxSeconds: 4 * 3600 });
    expect(result.reached, `${id} ${state} (stopped in ${result.state.name})`).toBe(true);
    const view = checkpointView(data, result);
    for (const lang of ['es', 'en'] as const) expect(renderScreen(view, lang).screen).toBe(view.screen);
  });
});
