// Dev seeding of a saved journey (`seedJourney=<id>`, slice 7). The simulator's localStorage may
// or may not survive a relaunch (testing §4.0), so the HUD runner resets it (`reset=1`) and a cold
// restore is staged by writing `routex.activeJourney` after that reset, before the app boots. Fixtures live in tests/fixtures/journeys/<id>.json and are recipes:
//   { scenario, checkpoint, savedAgoS }  replay the scenario through the real engine to the
//                                        checkpoint (dev/scenario-runner.ts), save that state with
//                                        the real serializer (engine/resume.ts) as of the replay
//                                        time, and start the fake clock savedAgoS later: the
//                                        timestamps are relative by construction, so a seed never
//                                        ages and always matches the current schema;
//   { raw }                              store this string as is (a corrupt value).
// Dev only: reached through the DEV-gated harness import.
import { toSavedJourney } from '../engine/resume';
import type { Store } from '../store/storage';
import type { FakeClock } from './fake-clock';
import type { FixtureData } from './fixture-client';
import { replayScenario } from './scenario-runner';
import { DEV_SENTINEL } from './sentinel';

export const SEED_JOURNEY_MARKER = DEV_SENTINEL;

export interface JourneyFixture {
  meta: { id: string; synthetic: boolean; note?: string };
  scenario?: string;
  checkpoint?: string;
  savedAgoS?: number;
  raw?: string;
}

const JOURNEYS = import.meta.glob<JourneyFixture>('../../tests/fixtures/journeys/*.json', { import: 'default' }) as Record<string, () => Promise<JourneyFixture>>;

export async function loadJourneyFixture(id: string): Promise<JourneyFixture | undefined> {
  const key = Object.keys(JOURNEYS).find((k) => k.endsWith(`/${id}.json`));
  return key ? JOURNEYS[key]() : undefined;
}

export interface SeedResult {
  ok: boolean;
  /** Log line (no coordinates). */
  line: string;
}

/**
 * Writes the fixture's journey. A recipe needs the scenario's fixture data; the fake clock is set
 * to the save time + savedAgoS (its speed is left alone).
 */
export function seedJourney(store: Store, fixture: JourneyFixture, data: FixtureData | null, clock: FakeClock, seed = 1): SeedResult {
  const id = fixture.meta.id;
  if (fixture.raw !== undefined) {
    const ok = store.writeRaw('activeJourney', fixture.raw);
    return { ok, line: `seed journey=${id} raw=1 bytes=${fixture.raw.length}` };
  }
  if (!fixture.checkpoint || !data) return { ok: false, line: `seed journey=${id} failed: needs scenario + checkpoint` };
  const replay = replayScenario(data, fixture.checkpoint, { seed });
  if (!replay.reached) return { ok: false, line: `seed journey=${id} failed: checkpoint ${fixture.checkpoint} not reached (state=${replay.state.name})` };
  const savedAt = replay.now;
  const ok = store.write('activeJourney', toSavedJourney(replay.state, savedAt));
  const agoS = fixture.savedAgoS ?? 0;
  clock.set(savedAt + agoS * 1000);
  return { ok, line: `seed journey=${id} state=${replay.state.name} leg=${replay.state.legIndex} savedAgoS=${agoS}` };
}
