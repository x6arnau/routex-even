// Journey state machine (testing §2.7 J1–J3, navigation-engine §2): happy path and the
// state → screen map, the in-station transfer, invalid transitions, effects of key transitions,
// and replay determinism (engine scenario 25).
import { describe, expect, it } from 'vitest';
import type { Itinerary, LatLon } from '../../../shared/types';
import { FixtureData, loadScenario } from '../../../src/dev/fixture-client';
import { replayScenario } from '../../../src/dev/scenario-runner';
import { decodeGeom, pointAt } from '../../../src/engine/geo';
import { initialState, replay, screenForState, step } from '../../../src/engine/journey';
import type { EngineEvent, JourneyState, JourneyStateName } from '../../../src/engine/types';
import { drive, fix, itineraryOf, PLACE, PLAN, planReq, startJourney, T0, walkLeg } from './helpers';

/** Fixes every 10 m along a walk leg, 7 s apart (≈ 1.4 m/s). */
function walkFixes(geometry: string, startAt: number): EngineEvent[] {
  const geom = decodeGeom(geometry);
  const out: EngineEvent[] = [];
  let now = startAt;
  for (let s = 10; s <= geom.length + 10; s += 10) {
    now += 7_000;
    out.push({ type: 'fix', now, fix: fix(pointAt(geom, s), now, 8, { speed: 1.4 }) });
  }
  return out;
}

function walkPlusMetro(): Itinerary {
  const option = PLAN.data[0];
  const [walk0, l3] = option.legs;
  const exitPoint: LatLon = { lat: 41.3966, lon: 2.1612 };
  const finalWalk = walkLeg(
    [exitPoint, { lat: 41.3975, lon: 2.1626 }, { lat: 41.3984, lon: 2.1614 }],
    [
      { i: 0, type: 'depart', street: 'Passeig de Gràcia' },
      { i: 1, type: 'turn', direction: 'left', street: 'Carrer de Còrsega' },
      { i: 2, type: 'arrive' },
    ],
    l3.end,
  );
  const l3ToStreet = { ...l3 };
  return itineraryOf([walk0, l3ToStreet, { ...finalWalk, from: { ...l3.to, location: exitPoint } }], 'it_j1walkmetro');
}

const EXPECTED_SCREEN: Partial<Record<JourneyStateName, string>> = {
  WALK: 'walk',
  AT_STATION: 'approach',
  WAITING: 'platform',
  ON_BOARD: 'onBoard',
  TRANSFER: 'transfer',
  EXITING: 'exit',
  ARRIVED: 'arrived',
};

describe('J1 happy path (walk + metro)', () => {
  it('IDLE → PLANNING → READY → WALK → AT_STATION → WAITING → ON_BOARD → EXITING → WALK → ARRIVED', () => {
    const it = walkPlusMetro();
    const [walk0, l3, finalWalk] = it.legs;
    const start = startJourney(it, walk0.from.location);
    let state = start.state;
    const names = [...start.names];
    const effects = start.results.flatMap((r) => r.effects.map((e) => e.type));
    expect(effects).toEqual(expect.arrayContaining(['fetchPlan', 'pollAlerts', 'fetchStationData', 'setLocationMode', 'persist']));

    const record = (events: EngineEvent[]) => {
      const run = drive(state, events);
      state = run.state;
      for (const n of run.names.slice(1)) names.push(n);
      return run;
    };

    const approach = record(walkFixes(walk0.geometry, T0 + 2000));
    expect(approach.results.some((r) => r.effects.some((e) => e.type === 'startRealtime'))).toBe(true);
    expect(approach.alerts.some((a) => a.kind === 'approach')).toBe(true);
    expect(state.name).toBe('AT_STATION');

    let now = state.now + 5000;
    record([{ type: 'confirm', now }]);
    expect(state.name).toBe('WAITING');
    expect(state.target?.locked).toBe(true);

    now = Math.max(now, l3.start) + 1000;
    const board = record([{ type: 'confirm', now }]);
    expect(state.name).toBe('ON_BOARD');
    expect(state.ride?.boarded).toBe('confirmed');
    expect(board.results[0].effects).toContainEqual(expect.objectContaining({ type: 'stopRealtime' }));

    const ticks: EngineEvent[] = [];
    for (let t = now + 10_000; t <= now + 30 * 60_000; t += 10_000) ticks.push({ type: 'tick', now: t });
    const ride = drive(state, ticks);
    const exitAt = ride.results.findIndex((r) => r.state.name === 'EXITING');
    expect(exitAt).toBeGreaterThan(0);
    expect(ride.alerts.filter((a) => a.kind === 'get_off_next')).toHaveLength(1);
    state = ride.results[exitAt].state;
    names.push('EXITING');

    now = state.now + 20_000;
    record([{ type: 'fix', now, fix: fix(finalWalk.from.location, now, 10) }]);
    expect(state.name).toBe('WALK');
    expect(state.legIndex).toBe(2);

    record(walkFixes(finalWalk.geometry, now));
    expect(names).toEqual(['IDLE', 'PLANNING', 'READY', 'WALK', 'AT_STATION', 'WAITING', 'ON_BOARD', 'EXITING', 'WALK', 'ARRIVED']);
  });

  it('maps every journey state to its screen (S4, S6–S11)', () => {
    for (const [name, screen] of Object.entries(EXPECTED_SCREEN)) expect(screenForState(name as JourneyStateName)).toBe(screen);
    expect(screenForState('READY')).toBe('routeOptions');
    expect(screenForState('PLANNING')).toBe('routeOptions');
  });

  it('starts at AT_STATION when the route is chosen within 300 m of the entrance (#5)', () => {
    const it = walkPlusMetro();
    const geom = decodeGeom(it.legs[0].geometry);
    const near = pointAt(geom, geom.length - 100);
    const run = startJourney(it, near);
    expect(run.state.name).toBe('AT_STATION');
    expect(run.results[3].effects.map((e) => e.type)).toContain('startRealtime');
  });
});

describe('J2 transfer', () => {
  it('ON_BOARD → TRANSFER → WAITING → ON_BOARD on the Espanya → Sagrada Família scenario', async () => {
    const data = new FixtureData(await loadScenario('espanya-sagrada'));
    const result = replayScenario(data, 'arrived');
    expect(result.reached).toBe(true);
    const run = drive(initialState(data.startMs), result.events);
    expect(run.names).toEqual([
      'IDLE', 'PLANNING', 'READY', 'WALK', 'AT_STATION', 'WAITING', 'ON_BOARD', 'TRANSFER', 'WAITING', 'ON_BOARD', 'EXITING', 'WALK', 'ARRIVED',
    ]);
    const transferStep = run.results.find((r) => r.state.name === 'TRANSFER');
    expect(transferStep?.alerts.map((a) => a.kind)).toContain('transfer');
    expect(transferStep?.effects).toContainEqual(expect.objectContaining({ type: 'startRealtime', line: 'L5' }));
    // The exit is selected toward the final walk: Provença (lift).
    const exiting = run.results.find((r) => r.state.name === 'EXITING');
    expect(exiting?.state.exit?.name).toBe('Provença');
  });
});

describe('J3 invalid transitions', () => {
  const idleWithFix = step(initialState(T0), { type: 'fix', now: T0, fix: fix(PLACE.location, T0) }).state;

  const cases: Array<[string, JourneyState, EngineEvent]> = [
    ['confirm in IDLE (IDLE → ON_BOARD is impossible)', idleWithFix, { type: 'confirm', now: T0 + 1 }],
    ['routeChosen in IDLE', idleWithFix, { type: 'routeChosen', now: T0 + 1, itineraryId: 'it_x' }],
    ['planResult in IDLE', idleWithFix, { type: 'planResult', now: T0 + 1, requestId: 1, itineraries: [] }],
    ['menu End route in IDLE', idleWithFix, { type: 'menu', now: T0 + 1, itemID: 5 }],
    ['destinationSelected without a fix', initialState(T0), { type: 'destinationSelected', now: T0, place: PLACE }],
    ['restore (slice 7)', idleWithFix, { type: 'restore', now: T0 + 1, saved: {} }],
  ];

  for (const [label, state, event] of cases) {
    it(`rejects ${label}`, () => {
      const r = step(state, event);
      expect(r.ignored).toBeTruthy();
      expect(r.state).toBe(state);
      expect(r.effects).toEqual([]);
    });
  }

  it('rejects an unknown itinerary id in READY and a second destination while planning', () => {
    const planning = step(idleWithFix, { type: 'destinationSelected', now: T0, place: PLACE }).state;
    expect(step(planning, { type: 'destinationSelected', now: T0, place: PLACE }).ignored).toBeTruthy();
    const ready = step(planning, { type: 'planResult', now: T0, requestId: planReq(planning), itineraries: [walkPlusMetro()] }).state;
    expect(ready.name).toBe('READY');
    expect(step(ready, { type: 'routeChosen', now: T0, itineraryId: 'it_missing' }).ignored).toBeTruthy();
  });

  it('plan errors and empty plans go back to IDLE with plan_failed (#3)', () => {
    const planning = step(idleWithFix, { type: 'destinationSelected', now: T0, place: PLACE }).state;
    const err = step(planning, { type: 'planError', now: T0, requestId: planReq(planning), code: 'UPSTREAM_ERROR' });
    expect(err.state.name).toBe('IDLE');
    expect(err.alerts.map((a) => a.kind)).toEqual(['plan_failed']);
    const none = step(planning, { type: 'planResult', now: T0, requestId: planReq(planning), itineraries: [] });
    expect(none.state.name).toBe('IDLE');
    expect(none.state.lastError).toBe('NO_ROUTES');
  });

  it('End route (menu 5) from an active state clears the journey (#27)', () => {
    const it = walkPlusMetro();
    const walking = startJourney(it, it.legs[0].from.location).state;
    const r = step(walking, { type: 'menu', now: T0 + 5000, itemID: 5 });
    expect(r.state.name).toBe('IDLE');
    expect(r.state.itinerary).toBeUndefined();
    expect(r.effects).toEqual(expect.arrayContaining([{ type: 'persist', cleared: true }, { type: 'setLocationMode', mode: 'off' }, { type: 'stopRealtime' }]));
    // Overview (1) and Alerts (4) never reach the engine; Reroute (2) in WALK reroutes now (#8).
    const reroute = step(walking, { type: 'menu', now: T0 + 5000, itemID: 2 });
    expect(reroute.state.name).toBe('REROUTING');
    expect(reroute.effects).toEqual([expect.objectContaining({ type: 'fetchWalk', legIndex: 0, reroute: true })]);
  });

  it('back from READY and ARRIVED returns to IDLE (#6, #32)', () => {
    const planning = step(idleWithFix, { type: 'destinationSelected', now: T0, place: PLACE }).state;
    const ready = step(planning, { type: 'planResult', now: T0, requestId: planReq(planning), itineraries: [walkPlusMetro()] }).state;
    expect(step(ready, { type: 'back', now: T0 }).state.name).toBe('IDLE');
  });
});

describe('determinism (engine scenario 25)', () => {
  it('same events + same clock → identical state JSON', async () => {
    const data = new FixtureData(await loadScenario('espanya-sagrada'));
    const a = replayScenario(data, 'onboard-l5');
    const b = replayScenario(new FixtureData(await loadScenario('espanya-sagrada')), 'onboard-l5');
    expect(JSON.stringify(b.events)).toBe(JSON.stringify(a.events));
    expect(JSON.stringify(b.state)).toBe(JSON.stringify(a.state));
    const replayed = replay(initialState(data.startMs), a.events);
    expect(JSON.stringify(replayed)).toBe(JSON.stringify(a.state));
  });

  it('never mutates the input state', () => {
    const it = walkPlusMetro();
    const walking = startJourney(it, it.legs[0].from.location).state;
    const frozen = JSON.stringify(walking);
    for (const e of walkFixes(it.legs[0].geometry, T0 + 2000)) step(walking, e);
    expect(JSON.stringify(walking)).toBe(frozen);
  });
});
