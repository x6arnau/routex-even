// store/journey-store.ts (navigation-engine §18, architecture §7.1 / §7.4): schema version,
// corrupt values, expiry, debounced eager saves, synchronous flush, clear (testing J4, J6, J7, J10).
import { beforeAll, describe, expect, it } from 'vitest';
import { FixtureData, loadScenario } from '../../../src/dev/fixture-client';
import { replayScenario, type ReplayResult } from '../../../src/dev/scenario-runner';
import { DEFAULT_CONFIG as CFG } from '../../../src/engine/config';
import { initialState } from '../../../src/engine/journey';
import { SAVED_JOURNEY_VERSION, toSavedJourney } from '../../../src/engine/resume';
import type { JourneyState } from '../../../src/engine/types';
import { journeySignature, JourneyStore, SAVE_DEBOUNCE_MS, WALK_SAVE_INTERVAL_S } from '../../../src/store/journey-store';
import { createStore, memoryBackend, SCHEMA_VERSION, STORAGE_KEYS, type StorageBackend } from '../../../src/store/storage';

let data: FixtureData;
let onboard: ReplayResult;
let walk: ReplayResult;

beforeAll(async () => {
  data = new FixtureData(await loadScenario('espanya-sagrada'));
  onboard = replayScenario(data, 'onboard-l5');
  walk = replayScenario(data, 'walk-start');
});

/** Manual timers: `run()` fires what is due. */
function timers() {
  const queue: Array<{ fn: () => void; ms: number; id: number }> = [];
  let id = 0;
  return {
    set: (fn: () => void, ms: number) => {
      queue.push({ fn, ms, id: ++id });
      return id;
    },
    clear: (h: unknown) => {
      const i = queue.findIndex((t) => t.id === h);
      if (i >= 0) queue.splice(i, 1);
    },
    run() {
      const due = queue.splice(0);
      for (const t of due) t.fn();
      return due.length;
    },
    get size() {
      return queue.length;
    },
  };
}

function setup(state: JourneyState, now: number, backend: StorageBackend = memoryBackend()) {
  const t = timers();
  const logs: string[] = [];
  let current = state;
  let clock = now;
  const store = createStore(backend, (l) => logs.push(`warn ${l}`));
  const js = new JourneyStore({ store, getState: () => current, now: () => clock, log: (l) => logs.push(l), setTimer: t.set, clearTimer: t.clear });
  return {
    js,
    store,
    backend,
    t,
    logs,
    set(s: JourneyState) {
      current = s;
    },
    at(ms: number) {
      clock = ms;
    },
    raw: () => backend.getItem(STORAGE_KEYS.activeJourney),
  };
}

describe('JourneyStore.load', () => {
  it('schema version is the engine one (v2: v1 was the unvalidated dump of slices 2–6)', () => {
    expect(SCHEMA_VERSION.activeJourney).toBe(SAVED_JOURNEY_VERSION);
    expect(SAVED_JOURNEY_VERSION).toBe(2);
  });

  it('none when nothing is saved', () => {
    const s = setup(initialState(0), 0);
    expect(s.js.load()).toEqual({ kind: 'none' });
    expect(s.logs).toEqual([]);
  });

  it('ok for a fresh journey (logs state and age, never coordinates)', () => {
    const s = setup(initialState(0), onboard.now + 60_000);
    s.store.write('activeJourney', toSavedJourney(onboard.state, onboard.now));
    const r = s.js.load();
    expect(r.kind).toBe('ok');
    if (r.kind === 'ok') expect(r.saved.journey.name).toBe('ON_BOARD');
    expect(s.logs).toEqual(['journey found state=ON_BOARD leg=3 ageS=60']);
    expect(s.raw()).not.toBeNull();
  });

  it('J7: unparsable JSON, another schema version or a failed validation → discarded and logged (not an error)', () => {
    const cases: Array<[string, string]> = [
      ['truncated', '{"v":2,"savedAt":17964'],
      ['v1 dump', JSON.stringify({ v: 1, savedAt: 1, journey: onboard.state })],
      ['bad state', JSON.stringify({ ...toSavedJourney(onboard.state, onboard.now), journey: { ...onboard.state, name: 'ARRIVED' } })],
      ['not json at all', 'undefined'],
    ];
    for (const [label, raw] of cases) {
      const s = setup(initialState(0), onboard.now);
      s.store.writeRaw('activeJourney', raw);
      const r = s.js.load();
      expect(r.kind, label).toBe('corrupt');
      expect(s.raw(), label).toBeNull();
      expect(s.logs[0], label).toMatch(/^journey discarded reason=corrupt detail=\S+$/);
      expect(s.logs.some((l) => l.startsWith('warn')), label).toBe(false);
    }
  });

  it('J6: saved 4 h 01 min ago → discarded as expired', () => {
    const s = setup(initialState(0), onboard.now + (4 * 3600 + 60) * 1000);
    s.store.write('activeJourney', toSavedJourney(onboard.state, onboard.now));
    expect(s.js.load()).toEqual({ kind: 'expired', reason: 'age' });
    expect(s.raw()).toBeNull();
    expect(s.logs).toEqual(['journey discarded reason=expired detail=age ageMin=241']);
  });

  it('a journey saved 3 h 59 min ago is still resumed (unless its arrival + grace is past)', () => {
    const s = setup(initialState(0), onboard.now + (4 * 3600 - 60) * 1000);
    const record = toSavedJourney(onboard.state, onboard.now);
    // Push the planned arrival so the grace has not run out: only the age decides.
    const it = record.journey.itinerary!;
    s.store.write('activeJourney', { ...record, journey: { ...record.journey, itinerary: { ...it, arrival: onboard.now + 4 * 3600_000 } } });
    expect(s.js.load().kind).toBe('ok');
  });

  it('a storage that throws on read is treated as empty', () => {
    const backend: StorageBackend = { getItem: () => { throw new Error('denied'); }, setItem: () => {}, removeItem: () => {} };
    const s = setup(initialState(0), 0, backend);
    expect(s.js.load()).toEqual({ kind: 'none' });
  });
});

describe('JourneyStore saves (§18.2)', () => {
  it('J4: a request is debounced: one write per burst, after SAVE_DEBOUNCE_MS', () => {
    const s = setup(onboard.state, onboard.now);
    s.js.request();
    s.js.request();
    s.js.request();
    expect(s.t.size).toBe(1);
    expect(s.raw()).toBeNull();
    expect(SAVE_DEBOUNCE_MS).toBeLessThanOrEqual(1000);
    s.t.run();
    const stored = JSON.parse(s.raw()!);
    expect(stored.v).toBe(2);
    expect(stored.savedAt).toBe(onboard.now);
    expect(stored.journey.name).toBe('ON_BOARD');
    expect(s.logs).toEqual(['journey saved reason=change state=ON_BOARD leg=3']);
  });

  it('the write takes the newest state (not the one at request time)', () => {
    const s = setup(walk.state, walk.now);
    s.js.request();
    s.set(onboard.state);
    s.at(onboard.now);
    s.t.run();
    expect(JSON.parse(s.raw()!).journey.name).toBe('ON_BOARD');
  });

  it('flush writes synchronously and cancels the pending debounce (SYSTEM_EXIT, FOREGROUND_EXIT)', () => {
    const s = setup(onboard.state, onboard.now);
    s.js.request();
    expect(s.js.flush('systemExit')).toBe(true);
    expect(s.t.size).toBe(0);
    expect(JSON.parse(s.raw()!).journey.name).toBe('ON_BOARD');
    expect(s.logs).toEqual(['journey saved reason=systemExit state=ON_BOARD leg=3']);
  });

  it('flush without a journey writes nothing (and removes a leftover)', () => {
    const s = setup(initialState(0), 0);
    s.store.write('activeJourney', toSavedJourney(onboard.state, onboard.now));
    expect(s.js.flush('foregroundExit')).toBe(false);
    expect(s.raw()).toBeNull();
  });

  it('J10: clear removes the key; a debounced save due after the journey ended never resurrects it', () => {
    const s = setup(onboard.state, onboard.now);
    s.js.flush('x');
    s.js.request();
    s.set(initialState(onboard.now));
    s.js.clear('ended');
    expect(s.raw()).toBeNull();
    expect(s.t.size).toBe(0);
    s.js.request();
    s.t.run();
    expect(s.raw()).toBeNull();
    expect(s.logs).toContain('journey cleared reason=ended');
  });

  it('observe: a meaningful change saves, the same state does not, walking progress at most every 10 s', () => {
    const s = setup(walk.state, walk.now);
    s.js.observe(walk.state);
    expect(s.t.size).toBe(1);
    s.t.run();
    s.js.observe(walk.state);
    expect(s.t.size).toBe(0);
    // Progress only: not before WALK_SAVE_INTERVAL_S of engine time.
    const moved = (dt: number, dm: number): JourneyState => ({ ...walk.state, now: walk.now + dt, walk: { ...walk.state.walk!, progressM: walk.state.walk!.progressM + dm } });
    s.js.observe(moved(5_000, 5));
    expect(s.t.size).toBe(0);
    s.js.observe(moved(WALK_SAVE_INTERVAL_S * 1000, 12));
    expect(s.t.size).toBe(1);
    s.t.run();
    // A target change is meaningful at once.
    const retarget: JourneyState = { ...walk.state, now: walk.now + 11_000, walk: moved(WALK_SAVE_INTERVAL_S * 1000, 12).walk, target: { legIndex: 1, at: walk.now + 600_000, realtime: true, locked: false } };
    s.js.observe(retarget);
    expect(s.t.size).toBe(1);
  });

  it('observe outside a journey resets and never writes', () => {
    const s = setup(initialState(0), 0);
    s.js.observe(initialState(0));
    expect(s.t.size).toBe(0);
  });

  it('the signature ignores the walking progress and real-time arrivals', () => {
    const a = walk.state;
    const b: JourneyState = { ...a, walk: { ...a.walk!, progressM: a.walk!.progressM + 50 }, arrivals: { k: { arrivals: [], fetchedAt: 1 } } };
    expect(journeySignature(b)).toBe(journeySignature(a));
    expect(journeySignature({ ...a, name: 'AT_STATION' })).not.toBe(journeySignature(a));
  });

  it('a failing write (quota) never throws: logged with failed=1, false returned', () => {
    const backend: StorageBackend = { getItem: () => null, setItem: () => { throw Object.assign(new Error('full'), { name: 'QuotaExceededError' }); }, removeItem: () => {} };
    const s = setup(onboard.state, onboard.now, backend);
    expect(s.js.flush('systemExit')).toBe(false);
    expect(s.logs).toEqual(['warn storage write failed key=routex.activeJourney (QuotaExceededError)', 'journey saved reason=systemExit state=ON_BOARD leg=3 failed=1']);
  });

  it('a PAUSED journey is saved as the state it resumes (savedAt refreshed: resuming is activity)', () => {
    const paused: JourneyState = { ...onboard.state, name: 'PAUSED', paused: { from: 'ON_BOARD', since: onboard.now, cold: true } };
    const s = setup(paused, onboard.now + 5000);
    s.js.flush('foregroundExit');
    const stored = JSON.parse(s.raw()!);
    expect(stored.journey.name).toBe('ON_BOARD');
    expect(stored.journey.paused).toBeUndefined();
    expect(stored.savedAt).toBe(onboard.now + 5000);
    expect(CFG.RESUME_MAX_AGE_H).toBe(4);
  });
});
