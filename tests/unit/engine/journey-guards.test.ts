// Journey guards (navigation-engine §2.3, §10.2, §15, §17): stale data must never drive the
// state machine. Late /plan and /walk answers, a past scheduled departure, a pre-underground fix
// seeding the final walk, and the location stream after ARRIVED.
import { beforeAll, describe, expect, it } from 'vitest';
import type { WalkRoute } from '../../../shared/types';
import { FixtureData, loadScenario } from '../../../src/dev/fixture-client';
import { replayScenario } from '../../../src/dev/scenario-runner';
import { DEFAULT_CONFIG } from '../../../src/engine/config';
import { decodeGeom } from '../../../src/engine/geo';
import { initialState, legAt, realtimeKey, step } from '../../../src/engine/journey';
import type { EngineEvent, JourneyState } from '../../../src/engine/types';
import { drive, fix, itineraryOf, PLACE, PLAN, planReq, startJourney, T0 } from './helpers';

const MIN = 60_000;
let data: FixtureData;
beforeAll(async () => {
  data = new FixtureData(await loadScenario('espanya-sagrada'));
});

function ticks(from: number, count: number, everyMs = 1000): EngineEvent[] {
  return Array.from({ length: count }, (_, i) => ({ type: 'tick' as const, now: from + (i + 1) * everyMs }));
}

describe('J11 final walk after EXITING starts from the exit, not from a stale fix', () => {
  it('EXITING → confirm → two good fixes at the exit stay in WALK (no false ARRIVED)', () => {
    const exiting = replayScenario(data, 'exit').state;
    expect(exiting.name).toBe('EXITING');
    // The last fix is the one before going underground at Espanya, minutes old and km away.
    expect(exiting.now - (exiting.gps.last?.at ?? 0)).toBeGreaterThan(10 * MIN);

    let now = exiting.now + 1000;
    const walking = step(exiting, { type: 'confirm', now }).state; // #25
    expect(walking.name).toBe('WALK');
    expect(walking.walk?.progressM).toBe(0);

    const leg = legAt(walking)!;
    let state = walking;
    for (let i = 0; i < 3; i++) {
      now += 1000;
      state = step(state, { type: 'fix', now, fix: fix(leg.from.location, now, 8) }).state;
      expect(state.name).toBe('WALK');
    }
    expect(state.walk!.progressM).toBeLessThan(20);
  });

  it('the EXIT_TIMEOUT_S path starts the walk at s = 0 as well', () => {
    const exiting = replayScenario(data, 'exit').state;
    const at = (exiting.exitingStartedAt ?? exiting.now) + DEFAULT_CONFIG.EXIT_TIMEOUT_S * 1000;
    const walking = step(exiting, { type: 'tick', now: at }).state;
    expect(walking.name).toBe('WALK');
    expect(walking.walk?.progressM).toBe(0);
  });

  it('a fresh fix on the leg still seeds the progress (first frame right)', () => {
    const it = itineraryOf([PLAN.data[0].legs[0]], 'it_seed');
    const geom = decodeGeom(it.legs[0].geometry);
    const run = startJourney(it, geom.proj.toLatLon(geom.xy[Math.floor(geom.xy.length / 2)]));
    expect(run.state.name).toBe('WALK');
    expect(run.state.walk!.progressM).toBeGreaterThan(10);
  });
});

describe('J12 a past scheduled departure is never a target (§10.2)', () => {
  it('late on the platform with no realtime: WAITING without a target, no assumed boarding', () => {
    const approach = replayScenario(data, 'approach').state;
    const board = legAt(approach, approach.legIndex + 1)!;
    const key = realtimeKey(approach.legIndex + 1, board);
    const noRealtime: JourneyState = { ...approach, arrivals: {} };
    const now = Math.max(approach.now, board.start) + 5 * MIN;

    const waiting = step(noRealtime, { type: 'confirm', now }).state; // #15
    expect(waiting.name).toBe('WAITING');
    expect(waiting.target).toBeUndefined();
    const idle = drive(waiting, ticks(now, 400));
    expect(idle.names).toEqual(['WAITING']);

    // The next poll lists a train still to come: it becomes the target, and #18 fires after it.
    const nextTrain = now + 3 * MIN;
    const polled = step(idle.state, {
      type: 'arrivals',
      now: idle.state.now,
      key,
      arrivals: [
        { line: board.line ?? '', headsign: board.headsign ?? board.to.name, at: board.start, realtime: false, source: 'schedule' },
        { line: board.line ?? '', headsign: board.headsign ?? board.to.name, at: idle.state.now + 3 * MIN, realtime: true, source: 'tmb-imetro' },
      ],
    }).state;
    expect(polled.target?.at).toBe(idle.state.now + 3 * MIN);
    expect(polled.target!.at).toBeGreaterThan(nextTrain);
    const boarded = drive(polled, ticks(polled.now, 3 * 60 + DEFAULT_CONFIG.BOARD_GRACE_S + 2));
    expect(boarded.state.name).toBe('ON_BOARD');
    expect(boarded.state.ride?.boarded).toBe('assumed');
    expect(boarded.state.ride?.t0).toBe(polled.target!.at);
  });

  it('transfer finished late with the poll failing underground: WAITING keeps no past target', () => {
    const transfer = replayScenario(data, 'transfer').state;
    const l5 = legAt(transfer)!;
    const key = realtimeKey(transfer.legIndex, l5);
    let state: JourneyState = { ...transfer, arrivals: {} };
    state = step(state, { type: 'arrivalsError', now: state.now, key }).state;
    const now = Math.max(state.now, l5.start) + MIN;
    state = step(state, { type: 'confirm', now }).state; // #24
    expect(state.name).toBe('WAITING');
    expect(state.target).toBeUndefined();
    expect(drive(state, ticks(now, 10)).state.name).toBe('WAITING');
    // The user can still say "I'm on the train" (#17).
    const onBoard = step(state, { type: 'confirm', now: now + 2000 }).state;
    expect(onBoard.name).toBe('ON_BOARD');
    expect(onBoard.ride?.t0).toBe(now + 2000);
  });
});

describe('J13 leaving ARRIVED stops the location stream (#32)', () => {
  for (const event of ['confirm', 'back'] as const) {
    it(`${event} within ARRIVED_GPS_OFF_S emits setLocationMode(off)`, () => {
      const arrived = replayScenario(data, 'arrived').state;
      expect(arrived.name).toBe('ARRIVED');
      expect(arrived.locationMode).toBe('high');
      const r = step(arrived, { type: event, now: arrived.now + 2000 });
      expect(r.state.name).toBe('IDLE');
      expect(r.state.locationMode).toBe('off');
      expect(r.effects).toContainEqual({ type: 'setLocationMode', mode: 'off' });
    });
  }

  it('ARRIVED_IDLE_S goes to IDLE with location off', () => {
    const arrived = replayScenario(data, 'arrived').state;
    const r = step(arrived, { type: 'tick', now: (arrived.arrivedAt ?? arrived.now) + DEFAULT_CONFIG.ARRIVED_IDLE_S * 1000 });
    expect(r.state.name).toBe('IDLE');
    expect(r.state.locationMode).toBe('off');
  });
});

describe('J14 answers carry the request id (late answers are dropped)', () => {
  const idle = step(initialState(T0), { type: 'fix', now: T0, fix: fix(PLACE.location, T0) }).state;
  const placeA = { ...PLACE, id: 'photon:a', name: 'A' };
  const placeB = { ...PLACE, id: 'photon:b', name: 'B' };

  it('a /plan answer for a cancelled destination is not taken as the new one', () => {
    const planningA = step(idle, { type: 'destinationSelected', now: T0, place: placeA }).state;
    const reqA = planReq(planningA);
    const back = step(planningA, { type: 'back', now: T0 + 500 }).state;
    expect(back.name).toBe('IDLE');
    const planningB = step(back, { type: 'destinationSelected', now: T0 + 1000, place: placeB }).state;
    expect(planReq(planningB)).not.toBe(reqA);
    const late = step(planningB, { type: 'planResult', now: T0 + 1500, requestId: reqA, itineraries: PLAN.data });
    expect(late.ignored).toBeTruthy();
    expect(late.state).toBe(planningB);
    expect(step(planningB, { type: 'planError', now: T0 + 1500, requestId: reqA, code: 'UPSTREAM_ERROR' }).ignored).toBeTruthy();
    const ready = step(planningB, { type: 'planResult', now: T0 + 2000, requestId: planReq(planningB), itineraries: PLAN.data }).state;
    expect(ready.name).toBe('READY');
    expect(ready.destination?.name).toBe('B');
  });

  it('a /walk answer applies only to the pending request of that leg and resets its stages (#9)', () => {
    const [walk0, ...rest] = PLAN.data[0].legs;
    const it = itineraryOf([{ ...walk0, steps: [] }, ...rest], 'it_nosteps');
    const run = startJourney(it, walk0.from.location);
    const fetch = run.results.flatMap((r) => r.effects).find((e) => e.type === 'fetchWalk');
    expect(fetch?.type).toBe('fetchWalk');
    const id = fetch!.type === 'fetchWalk' ? fetch!.requestId : -1;
    const walking: JourneyState = { ...run.state, announced: { ...run.state.announced, 'm:0:1': 'prepare', 'approach:0': '1' } };
    const route: WalkRoute = {
      from: walk0.from.location,
      to: walk0.to.location,
      geometry: walk0.geometry,
      steps: walk0.steps ?? [],
      distanceM: walk0.distanceM,
      durationS: 300,
    };

    expect(step(walking, { type: 'walkResult', now: walking.now + 1000, requestId: id - 1, legIndex: 0, route }).ignored).toBeTruthy();
    const applied = step(walking, { type: 'walkResult', now: walking.now + 1000, requestId: id, legIndex: 0, route }).state;
    expect(applied.itinerary?.legs[0].steps?.length).toBe(walk0.steps?.length);
    expect(applied.announced['m:0:1']).toBeUndefined();
    expect(applied.announced['approach:0']).toBe('1');
    // The same answer again (or any later one for that request) is dropped.
    expect(step(applied, { type: 'walkResult', now: walking.now + 2000, requestId: id, legIndex: 0, route }).ignored).toBeTruthy();
  });
});

describe('J15 planning origin must be fresh (hud-design S12 gpsWait)', () => {
  const idle = step(initialState(T0), { type: 'fix', now: T0, fix: fix(PLACE.location, T0) }).state;

  it('rejects a fix older than PLAN_FIX_MAX_AGE_S, unless the user accepted a cached one ≤ 5 min old', () => {
    const late = T0 + (DEFAULT_CONFIG.PLAN_FIX_MAX_AGE_S + 1) * 1000;
    const stale = step(idle, { type: 'destinationSelected', now: late, place: PLACE });
    expect(stale.ignored).toMatch(/stale fix/);
    expect(stale.effects).toEqual([]);
    const cached = step(idle, { type: 'destinationSelected', now: late, place: PLACE, useCached: true });
    expect(cached.state.name).toBe('PLANNING');
    const tooOld = T0 + (DEFAULT_CONFIG.PLAN_FIX_CACHED_MAX_S + 1) * 1000;
    expect(step(idle, { type: 'destinationSelected', now: tooOld, place: PLACE, useCached: true }).ignored).toBeTruthy();
  });
});
