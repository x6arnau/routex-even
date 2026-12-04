// Real-time pollers (navigation-engine §9.3, §11.2, §17): which polls each state wants, their
// cadence, one request in flight per key, late answers dropped, the stale flag passed on.
// Fake timers drive the provider latency (runtime tests only, testing §1).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiEnvelope, Arrival } from '../../../shared/types';
import { FixtureData, loadScenario } from '../../../src/dev/fixture-client';
import { replayScenario } from '../../../src/dev/scenario-runner';
import { DEFAULT_CONFIG as CFG } from '../../../src/engine/config';
import type { EngineEvent, JourneyState, RealtimeStation } from '../../../src/engine/types';
import { desiredPolls, RealtimePollers } from '../../../src/runtime/pollers';

const data = new FixtureData(await loadScenario('espanya-sagrada'));
const S = 1000;

const approach = replayScenario(data, 'approach');
const platform = replayScenario(data, 'platform-l3');
// Recorded plan: every stop carries its iMetro code (the synthetic one only has the ends).
const onboard = replayScenario(new FixtureData(await loadScenario('ft1')), 'ON_BOARD');

describe('desiredPolls', () => {
  it('S6/S7/S9 poll the boarding station every 20 s (15 s when the target is < 3 min away)', () => {
    const far = { ...approach.state, target: { legIndex: 1, at: approach.now + 400 * S, realtime: true, locked: false } };
    const [p] = desiredPolls(far, approach.now, CFG);
    expect(p).toMatchObject({ key: '1:322:L3', station: { agency: 'TMB', code: '322' }, everyMs: 20 * S });
    const near = { ...far, target: { ...far.target, at: approach.now + 170 * S } };
    expect(desiredPolls(near, approach.now, CFG)[0].everyMs).toBe(15 * S);
    expect(desiredPolls(platform.state, platform.now, CFG).map((x) => x.key)).toEqual(['1:322:L3']);
    const transfer = replayScenario(data, 'transfer');
    expect(desiredPolls(transfer.state, transfer.now, CFG)).toHaveLength(1);
  });

  it('on board: the next station ahead every 60 s', () => {
    const [p] = desiredPolls(onboard.state, onboard.now, CFG);
    expect(p.key).toMatch(/^onboard:1:\d+$/);
    expect(p.station).toMatchObject({ agency: 'TMB' });
    expect(p.everyMs).toBe(60 * S);
  });

  it('nothing while walking far, paused, idle or arrived', () => {
    for (const id of ['walk-start', 'arrived'] as const) {
      const r = replayScenario(data, id);
      expect(desiredPolls(r.state, r.now, CFG)).toEqual([]);
    }
    expect(desiredPolls({ ...platform.state, name: 'PAUSED' }, platform.now, CFG)).toEqual([]);
    expect(desiredPolls({ ...platform.state, name: 'IDLE' }, platform.now, CFG)).toEqual([]);
  });
});

describe('RealtimePollers', () => {
  let now = 0;
  let events: EngineEvent[];
  let calls: RealtimeStation[];
  let warns: string[];
  let answer: (station: RealtimeStation) => ApiEnvelope<Arrival[]> | Error;
  const LATENCY = 2 * S;

  beforeEach(() => {
    vi.useFakeTimers();
    now = approach.now;
    events = [];
    calls = [];
    warns = [];
    answer = () => ({ data: [], source: 'tmb-imetro', fetchedAt: now });
  });
  afterEach(() => vi.useRealTimers());

  function pollers(): RealtimePollers {
    return new RealtimePollers({
      fetch: (station) => {
        calls.push(station);
        return new Promise((resolve, reject) =>
          setTimeout(() => {
            const a = answer(station);
            if (a instanceof Error) reject(a);
            else resolve(a);
          }, LATENCY),
        );
      },
      dispatch: (e) => events.push(e),
      now: () => now,
      warn: (l) => warns.push(l),
    });
  }

  const at = (state: JourneyState, t: number) => ({ ...state, now: t });

  it('polls on entry, then every 20 s; one request in flight per key', async () => {
    const p = pollers();
    const state = { ...approach.state, target: { legIndex: 1, at: now + 600 * S, realtime: true, locked: false } };
    p.sync(state, now, CFG);
    expect(calls).toHaveLength(1);
    p.sync(state, now + S, CFG); // still in flight
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(LATENCY);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'arrivals', key: '1:322:L3' });
    p.sync(state, now + 19 * S, CFG);
    expect(calls).toHaveLength(1);
    p.sync(state, now + 20 * S, CFG);
    expect(calls).toHaveLength(2);
  });

  it('switches to 15 s when the target comes within 3 min', async () => {
    const p = pollers();
    const state = { ...approach.state, target: { legIndex: 1, at: now + 190 * S, realtime: true, locked: false } };
    p.sync(state, now, CFG);
    await vi.advanceTimersByTimeAsync(LATENCY);
    p.sync(at(state, now + 15 * S), now + 15 * S, CFG); // target 175 s away → fast cadence
    expect(calls).toHaveLength(2);
    expect(p.active()[0].everyMs).toBe(15 * S);
  });

  it('stops when the state no longer wants the poll and drops a late answer', async () => {
    const p = pollers();
    p.sync(approach.state, now, CFG);
    const walking = replayScenario(data, 'walk-start').state;
    p.sync(walking, now + S, CFG);
    expect(p.active()).toEqual([]);
    await vi.advanceTimersByTimeAsync(LATENCY);
    expect(events).toEqual([]);
  });

  it('passes the stale flag; a failure becomes arrivalsError', async () => {
    const p = pollers();
    answer = () => ({ data: [], source: 'tmb-imetro', fetchedAt: now, stale: true });
    p.sync(approach.state, now, CFG);
    await vi.advanceTimersByTimeAsync(LATENCY);
    expect(events[0]).toMatchObject({ type: 'arrivals', stale: true });
    answer = () => new Error('down');
    p.sync(approach.state, now + 20 * S, CFG);
    await vi.advanceTimersByTimeAsync(LATENCY);
    expect(events[1]).toMatchObject({ type: 'arrivalsError', key: '1:322:L3' });
    expect(warns[0]).toMatch(/^realtime failed/);
  });

  it('refresh() makes a poll due at the next sync (menu Next train)', async () => {
    const p = pollers();
    p.sync(approach.state, now, CFG);
    await vi.advanceTimersByTimeAsync(LATENCY);
    p.refresh('1:322:L3');
    p.sync(approach.state, now + 3 * S, CFG);
    expect(calls).toHaveLength(2);
  });

  it('a start (sync, refresh, sync — the runner’s startRealtime) sends one request, not a second one after the answer', async () => {
    const p = pollers();
    const state = { ...approach.state, target: { legIndex: 1, at: now + 600 * S, realtime: true, locked: false } };
    p.sync(state, now, CFG);
    p.refresh('1:322:L3');
    p.sync(state, now, CFG);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(LATENCY);
    expect(events).toHaveLength(1);
    p.sync(state, now + 3 * S, CFG); // the next tick
    expect(calls).toHaveLength(1);
    p.sync(state, now + 20 * S, CFG);
    expect(calls).toHaveLength(2);
  });

  it('once(): a fetch outside the poll set whose answer reaches the engine; none while that key is in flight', async () => {
    const p = pollers();
    const walking = replayScenario(data, 'walk-start').state;
    p.sync(walking, now, CFG);
    p.once('1:322:L3', { agency: 'TMB', code: '322' });
    p.once('1:322:L3', { agency: 'TMB', code: '322' });
    expect(calls).toHaveLength(1);
    expect(p.active()).toEqual([]);
    await vi.advanceTimersByTimeAsync(LATENCY);
    expect(events).toEqual([expect.objectContaining({ type: 'arrivals', key: '1:322:L3' })]);
    // A poll of the same key already in flight answers instead.
    p.sync(approach.state, now + 5 * S, CFG);
    p.once('1:322:L3', { agency: 'TMB', code: '322' });
    expect(calls).toHaveLength(2);
  });

  it('on board: one poll of the station ahead per minute, a new one when the train passes it', async () => {
    const p = pollers();
    now = onboard.now;
    const key = (t: number) => desiredPolls(onboard.state, t, CFG)[0]?.key;
    p.sync(onboard.state, now, CFG);
    await vi.advanceTimersByTimeAsync(LATENCY);
    // Find a later instant still before the next stop (same key) and one after it.
    let same = now + S;
    while (key(same + S) === key(now) && same - now < 59 * S) same += S;
    p.sync(onboard.state, same, CFG);
    expect(calls).toHaveLength(1);
    let passed = same + S;
    while (key(passed) === key(now)) passed += S;
    p.sync(onboard.state, passed, CFG);
    expect(calls).toHaveLength(2);
    expect(p.active()[0].key).toBe(key(passed));
  });
});
