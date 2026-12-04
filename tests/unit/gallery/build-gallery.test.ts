// Engine-produced gallery snapshots: replays the Espanya → Sagrada Família scenario through the
// real engine to each named checkpoint and stores the HudScreenView the HUD would show under
// tests/fixtures/screens/<id>.json. The dev gallery shows these as `<id>:engine` items (catalog.ts).
// Regenerate after an intended change: npx vitest run tests/unit/gallery -u
import { describe, expect, it } from 'vitest';
import { FixtureData, loadScenario } from '../../../src/dev/fixture-client';
import { CHECKPOINTS, checkpointView, replayScenario } from '../../../src/dev/scenario-runner';
import { renderScreen } from '../../../src/glasses/screens';

describe('engine gallery snapshots (espanya-sagrada)', async () => {
  const data = new FixtureData(await loadScenario('espanya-sagrada'));

  for (const checkpoint of CHECKPOINTS) {
    it(checkpoint.id, async () => {
      const result = replayScenario(data, checkpoint.id);
      expect(result.reached, `${checkpoint.id} reached`).toBe(true);
      const view = checkpointView(data, result);
      // Renders in both languages (the page budget test checks the details).
      for (const lang of ['es', 'en'] as const) expect(renderScreen(view, lang).screen).toBe(view.screen);
      const snapshot = { id: checkpoint.id, title: checkpoint.title, state: result.state.name, view };
      await expect(`${JSON.stringify(snapshot, null, 2)}\n`).toMatchFileSnapshot(`../../fixtures/screens/${checkpoint.id}.json`);
    });
  }

  it('reaches the checkpoints in walkthrough order', () => {
    const times = CHECKPOINTS.map((c) => replayScenario(data, c.id).now);
    for (let i = 1; i < times.length; i++) expect(times[i]).toBeGreaterThanOrEqual(times[i - 1]);
  });
});
