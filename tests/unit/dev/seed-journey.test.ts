// Dev `seedJourney=<id>` (src/dev/seed-journey.ts): every journey fixture loads; recipes replay to
// their checkpoint and write a record the store accepts (or rejects, for the expired / corrupt ones),
// with the fake clock moved savedAgoS past the save so the seeds never age.
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { FakeClock } from '../../../src/dev/fake-clock';
import { FixtureData, loadScenario } from '../../../src/dev/fixture-client';
import { loadJourneyFixture, seedJourney } from '../../../src/dev/seed-journey';
import { initialState } from '../../../src/engine/journey';
import { JourneyStore } from '../../../src/store/journey-store';
import { createStore, memoryBackend } from '../../../src/store/storage';

const DIR = path.resolve(__dirname, '../../fixtures/journeys');
const EXPECTED: Record<string, string> = { 'onboard-l5': 'ok', 'transfer-diagonal': 'ok', 'expired-4h': 'expired', corrupt: 'corrupt' };

describe('journey fixtures (seedJourney)', () => {
  it('the four fixtures of testing §8.1 exist', () => {
    const ids = readdirSync(DIR).filter((f) => f.endsWith('.json')).map((f) => f.replace(/\.json$/, '')).sort();
    expect(ids).toEqual(Object.keys(EXPECTED).sort());
  });

  for (const [id, kind] of Object.entries(EXPECTED)) {
    it(`${id} → ${kind} at boot`, async () => {
      const fixture = await loadJourneyFixture(id);
      expect(fixture?.meta.id).toBe(id);
      const data = fixture?.scenario ? new FixtureData(await loadScenario(fixture.scenario)) : null;
      const clock = new FakeClock(data?.startMs ?? 0, 0, () => 0);
      const store = createStore(memoryBackend());
      const seeded = seedJourney(store, fixture!, data, clock);
      expect(seeded.ok, seeded.line).toBe(true);
      expect(seeded.line).not.toMatch(/\d+\.\d{4,}/); // no coordinates in the log line
      const js = new JourneyStore({ store, getState: () => initialState(0), now: () => clock.now(), log: () => {} });
      const loaded = js.load();
      expect(loaded.kind).toBe(kind);
      if (loaded.kind === 'ok') expect(clock.now() - loaded.saved.savedAt).toBe((fixture!.savedAgoS ?? 0) * 1000);
    });
  }
});
