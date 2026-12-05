// State that must not carry over between walk phases (navigation-engine §2.3, §3.2, §5.5, §8.1;
// api-contract §5.1): off-route / a failed reroute into AT_STATION, a stale smoothed position
// into a new walk route, a second egress /walk from leg.from, and a reroute that superseded the
// initial /walk ending without a route.
import { beforeAll, describe, expect, it } from 'vitest';
import type { Itinerary, WalkRoute } from '../../../shared/types';
import { FixtureData, loadScenario } from '../../../src/dev/fixture-client';
import { replayScenario } from '../../../src/dev/scenario-runner';
import { DEFAULT_CONFIG as CFG } from '../../../src/engine/config';
import { decodeGeom, haversineM } from '../../../src/engine/geo';
import { legAt, step } from '../../../src/engine/journey';
import type { Effect, JourneyState } from '../../../src/engine/types';
import { buildView, initialUi, type ViewContext } from '../../../src/glasses/view';
import type { ApproachView } from '../../../src/glasses/types';
import { fix } from './helpers';
import { lWalk, walker, walkEast, walking, walkToStation, WALK_SPEED } from './walk-helpers';

const MIN = 60_000;

function viewCtx(now: number): ViewContext {
  return { now, ui: { ...initialUi(), page: 'journey' }, places: { v: 1, favourites: [] }, recents: [], banner: null, tmbDate: '01/12/2026', cfg: CFG };
}

function fetchWalks(effects: readonly Effect[]): Array<Extract<Effect, { type: 'fetchWalk' }>> {
  return effects.filter((e): e is Extract<Effect, { type: 'fetchWalk' }> => e.type === 'fetchWalk');
}

/** A WalkRoute along the leg's own geometry (as a router would answer for it). */
function routeAlong(state: JourneyState, legIndex: number): WalkRoute {
  const leg = legAt(state, legIndex)!;
  const geom = decodeGeom(leg.geometry);
  const pts = geom.points;
  return {
    from: pts[0],
    to: pts[pts.length - 1],
    distanceM: Math.round(geom.length),
    durationS: Math.round(geom.length / 1.2),
    geometry: leg.geometry,
    steps: [
      { type: 'depart', distanceM: Math.round(geom.length), street: 'Carrer X', location: pts[0], geometryIndex: 0 },
      { type: 'arrive', distanceM: 0, location: pts[pts.length - 1], geometryIndex: pts.length - 1 },
    ],
  };
}

describe('off-route and a failed reroute end at #12 (S6 never shows the S4 reroute presentation)', () => {
  it('walker 40 m off with failing reroutes crosses the 300 m line → AT_STATION without offRoute / failedAt; S6 has no `direct`', () => {
    const w = walker(walking(walkToStation()));
    walkEast(w, 0, 60);
    let x = 60;
    for (let i = 1; i <= 400 && w.state.name !== 'AT_STATION'; i++) {
      x += WALK_SPEED;
      w.fixAt(x, Math.min(40, i * 5));
      if (w.state.name === 'REROUTING') w.send({ type: 'walkError', now: w.now, requestId: w.state.walkReq!['0'], code: 'UPSTREAM_ERROR' });
    }
    expect(w.alerts.some((a) => a.kind === 'reroute_failed')).toBe(true);
    expect(w.state.name).toBe('AT_STATION');
    expect(w.state.offRoute).toBeUndefined();
    expect(w.state.reroute?.failedAt).toBeUndefined();
    expect(w.state.walk?.turnAround).toBeFalsy();
    const view = buildView(w.state, viewCtx(w.now)) as ApproachView;
    expect(view.screen).toBe('approach');
    expect(view.direct).toBeUndefined();
    expect(view.turnAround).toBeUndefined();
    // Still off the line inside the approach area: no off-route state comes back (§8.1).
    for (let i = 0; i < 10; i++) w.fixAt((x += WALK_SPEED), 40);
    expect(w.state.name).toBe('AT_STATION');
    expect(w.state.offRoute).toBeUndefined();
    expect((buildView(w.state, viewCtx(w.now)) as ApproachView).direct).toBeUndefined();
  });

  it('the view flags `direct` only in WALK / REROUTING even if a stale offRoute is in the state', () => {
    const w = walker(walking(walkToStation()));
    walkEast(w, 0, 320);
    expect(w.state.name).toBe('AT_STATION');
    const forced: JourneyState = { ...w.state, offRoute: { off: true, awayFixes: 5 }, reroute: { failures: 1, count: 1, failedAt: w.now } };
    expect((buildView(forced, viewCtx(w.now)) as ApproachView).direct).toBeUndefined();
  });
});

describe('egress walk after a ride: one /walk from the exit, never a stale snap', () => {
  let data: FixtureData;
  beforeAll(async () => {
    data = new FixtureData(await loadScenario('espanya-sagrada'));
  });

  /** ON_BOARD on the last ride with the egress leg stripped of steps, ridden until EXITING. */
  function exitingWithoutSteps(): { state: JourneyState; now: number; effects: Effect[] } {
    const onboard = replayScenario(data, 'onboard-l5').state;
    const it = onboard.itinerary as Itinerary;
    const egress = onboard.legIndex + 1;
    let state: JourneyState = { ...onboard, itinerary: { ...it, legs: it.legs.map((l, i) => (i === egress ? { ...l, steps: undefined } : l)) } };
    let now = onboard.now;
    const effects: Effect[] = [];
    for (let i = 0; i < 1200 && state.name === 'ON_BOARD'; i++) {
      now += 5000;
      const r = step(state, { type: 'tick', now });
      state = r.state;
      effects.push(...r.effects);
    }
    return { state, now, effects };
  }

  it('going underground drops the smoothed position (currentPosition cannot return a pre-ride point)', () => {
    expect(replayScenario(data, 'platform-l3').state.smooth).toBeUndefined();
    expect(replayScenario(data, 'onboard-l5').state.smooth).toBeUndefined();
  });

  it('EXITING asks /walk from the chosen exit; confirming before the answer issues no second request', () => {
    const { state: exiting, now, effects } = exitingWithoutSteps();
    expect(exiting.name).toBe('EXITING');
    const asked = fetchWalks(effects);
    expect(asked).toHaveLength(1);
    expect(exiting.exit).toBeTruthy();
    expect(haversineM(asked[0].from, exiting.exit!.location)).toBeLessThan(0.5);
    const pending = exiting.walkReq?.[String(exiting.legIndex)];
    expect(pending).toBe(asked[0].requestId);

    const confirmed = step(exiting, { type: 'confirm', now: now + 1000 });
    expect(confirmed.state.name).toBe('WALK');
    expect(fetchWalks(confirmed.effects)).toHaveLength(0);
    expect(confirmed.state.walkReq?.[String(exiting.legIndex)]).toBe(pending);
  });

  it('a walk answer after a click confirm, with a stale smoothed position, starts at s = 0: fixes at the leg start neither arrive nor reroute', () => {
    const { state: exiting, now: t } = exitingWithoutSteps();
    let now = t + 1000;
    let state = step(exiting, { type: 'confirm', now }).state;
    const li = state.legIndex;
    const leg = legAt(state)!;
    // A smoothed point from before going underground: 10 min old, far from the egress leg.
    const far = legAt(state, 0)!.from.location;
    expect(haversineM(far, leg.from.location)).toBeGreaterThan(1000);
    state = { ...state, smooth: { lat: far.lat, lon: far.lon, varM2: 25, at: now - 10 * MIN } };
    now += 500;
    state = step(state, { type: 'walkResult', now, requestId: state.walkReq![String(li)], legIndex: li, route: routeAlong(state, li), source: 'valhalla' }).state;
    expect(state.name).toBe('WALK');
    expect(state.walk!.progressM).toBe(0);
    for (let i = 0; i < 6; i++) {
      now += 1000;
      state = step(state, { type: 'fix', now, fix: fix(leg.from.location, now, 8) }).state;
      expect(state.name).toBe('WALK');
    }
    expect(state.walk!.progressM).toBeLessThan(20);
    expect(state.offRoute?.off ?? false).toBe(false);
  });

  it('a fresh smoothed position on the new line still seeds the progress (reroute)', () => {
    const w = walker(walking(lWalk()));
    walkEast(w, 0, 100);
    const s = w.state.walk!.progressM;
    const state: JourneyState = { ...w.state, walkReq: { '0': 999 } };
    const r = step(state, { type: 'walkResult', now: w.now + 200, requestId: 999, legIndex: 0, route: routeAlong(state, 0), source: 'valhalla' });
    expect(Math.abs(r.state.walk!.progressM - s)).toBeLessThan(5);
  });
});

describe('a reroute that superseded the initial /walk never leaves the leg without steps (§5.5)', () => {
  /** WALK on a leg without steps; its initial /walk pending (the client aborts it on the reroute). */
  function bareLeg(): ReturnType<typeof walker> {
    const it = lWalk();
    const bare: Itinerary = { ...it, legs: it.legs.map((l) => ({ ...l, steps: undefined })) };
    const w = walker(walking(bare));
    expect(w.state.walkReq?.['0']).toBeDefined();
    return w;
  }

  function offRoute(w: ReturnType<typeof walker>): number {
    const initial = w.state.walkReq!['0'];
    walkEast(w, 0, 60);
    let x = 60;
    for (let i = 1; i <= 30 && w.state.name === 'WALK'; i++) w.fixAt((x += WALK_SPEED), Math.min(40, i * 5));
    expect(w.state.name).toBe('REROUTING');
    expect(w.state.walkReq!['0']).not.toBe(initial);
    // The superseded initial request ends ABORTED with its old id: ignored.
    expect(w.send({ type: 'walkError', now: w.now, requestId: initial, code: 'ABORTED' }).ignored).toBeTruthy();
    return x;
  }

  it('reroute fails → WALK with derived maneuvers (`~`) on the leg', () => {
    const w = bareLeg();
    offRoute(w);
    w.send({ type: 'walkError', now: w.now + 500, requestId: w.state.walkReq!['0'], code: 'UPSTREAM_ERROR' });
    expect(w.state.name).toBe('WALK');
    expect(w.state.itinerary!.legs[0].steps?.length).toBeGreaterThan(1);
    expect(w.state.derivedLegs?.['0']).toBe(true);
  });

  it('reroute times out → derived maneuvers as well', () => {
    const w = bareLeg();
    offRoute(w);
    w.tick(CFG.REROUTE_TIMEOUT_S * 1000);
    expect(w.state.name).toBe('WALK');
    expect(w.state.derivedLegs?.['0']).toBe(true);
  });

  it('back on route before the answer (O5) → derived maneuvers as well', () => {
    const w = bareLeg();
    let x = offRoute(w);
    for (let i = 0; i < 12 && w.state.name === 'REROUTING'; i++) w.fixAt((x += WALK_SPEED), Math.max(0, 40 - i * 8));
    expect(w.state.name).toBe('WALK');
    expect(w.state.derivedLegs?.['0']).toBe(true);
    expect(w.state.itinerary!.legs[0].steps?.length).toBeGreaterThan(1);
  });

  it('a leg that already has steps is left alone on a failed reroute', () => {
    const w = walker(walking(lWalk()));
    offRoute2(w);
    w.send({ type: 'walkError', now: w.now + 500, requestId: w.state.walkReq!['0'], code: 'UPSTREAM_ERROR' });
    expect(w.state.derivedLegs?.['0']).toBeUndefined();
    expect(w.state.itinerary!.legs[0].steps!.map((s) => s.type)).toEqual(['depart', 'turn', 'arrive']);
  });
});

function offRoute2(w: ReturnType<typeof walker>): void {
  walkEast(w, 0, 60);
  let x = 60;
  for (let i = 1; i <= 30 && w.state.name === 'WALK'; i++) w.fixAt((x += WALK_SPEED), Math.min(40, i * 5));
  expect(w.state.name).toBe('REROUTING');
}
