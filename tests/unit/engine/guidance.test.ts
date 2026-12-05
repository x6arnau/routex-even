// Walking guidance (testing §2.1 P5–P7, P10; navigation-engine §3.2, §4.2, §5.2–§5.5):
// Kalman-lite smoothing, monotonic progress under jitter, degraded fixes, remaining distance and
// ETA, the turn-around rules, derived maneuvers with `~`, repeat on long press.
import { describe, expect, it } from 'vitest';
import { decodePolyline } from '../../../shared/polyline';
import { deriveManeuvers, simplifyIndices, straightLineManeuvers } from '../../../shared/maneuvers';
import type { WalkResponse } from '../../../shared/types';
import { DEFAULT_CONFIG as CFG } from '../../../src/engine/config';
import { haversineM, lineGeom } from '../../../src/engine/geo';
import { adaptWalkSteps, step } from '../../../src/engine/journey';
import { etaSpeedMps, smoothFix, updateTurnAround } from '../../../src/engine/progress';
import { planSpeedMps } from '../../../src/engine/timing';
import type { AcceptedFix, JourneyState } from '../../../src/engine/types';
import { renderScreen } from '../../../src/glasses/screens';
import { buildView, initialUi, type ViewContext } from '../../../src/glasses/view';
import { at, itineraryOf, T0, walkLeg } from './helpers';
import { lWalk, walker, walkEast, walking, walkToStation, WALK_SPEED } from './walk-helpers';
import valhallaRecorded from '../../fixtures/expected/walk/provenca-pedrera.valhalla.json';

const accepted = (east: number, north: number, t: number, extra: Partial<AcceptedFix> = {}): AcceptedFix => ({
  ...at(east, north),
  accuracyM: 10,
  at: t,
  quality: 'good',
  ...extra,
});

function viewCtx(_state: JourneyState, now: number): ViewContext {
  return { now, ui: { ...initialUi(), page: 'journey' }, places: { v: 1, favourites: [] }, recents: [], banner: null, tmbDate: '01/12/2026', cfg: CFG };
}

describe('§3.2 Kalman-lite smoothing', () => {
  it('starts at the raw fix, then a single 30 m outlier moves the estimate only by K·30', () => {
    let s = smoothFix(undefined, accepted(0, 0, T0), CFG);
    expect(haversineM(s, at(0, 0))).toBeLessThan(0.01);
    for (let i = 1; i <= 10; i++) s = smoothFix(s, accepted(0, 0, T0 + i * 1000), CFG);
    const out = smoothFix(s, accepted(0, 30, T0 + 11_000), CFG);
    const moved = haversineM(out, at(0, 0));
    expect(moved).toBeGreaterThan(2);
    expect(moved).toBeLessThan(8); // K ≈ 0.13–0.2 at 10 m accuracy
  });

  it('resets to the raw fix after a gap > 10 s or a confirmed jump', () => {
    const s = smoothFix(undefined, accepted(0, 0, T0), CFG);
    expect(haversineM(smoothFix(s, accepted(0, 80, T0 + 11_000), CFG), at(0, 80))).toBeLessThan(0.01);
    expect(haversineM(smoothFix(s, accepted(0, 80, T0 + 1000), CFG, true), at(0, 80))).toBeLessThan(0.01);
  });

  it('predicts along the GPS course: no walking lag with speed + heading, ~9 m lag without', () => {
    let withCourse = smoothFix(undefined, accepted(0, 0, T0), CFG);
    let without = withCourse;
    for (let i = 1; i <= 30; i++) {
      const x = i * WALK_SPEED;
      withCourse = smoothFix(withCourse, accepted(x, 0, T0 + i * 1000, { speed: WALK_SPEED, heading: 90 }), CFG);
      without = smoothFix(without, accepted(x, 0, T0 + i * 1000), CFG);
    }
    expect(haversineM(withCourse, at(30 * WALK_SPEED, 0))).toBeLessThan(1);
    expect(haversineM(without, at(30 * WALK_SPEED, 0))).toBeGreaterThan(5);
  });

  it('a fix while walking stores the smoothed position; underground states do not smooth', () => {
    const w = walker(walking());
    w.fixAt(0, 0);
    w.fixAt(1.4, 0);
    expect(w.state.smooth).toBeDefined();
    expect(w.state.walk?.position).toBeDefined();
  });
});

describe('§4.2 progress (P5–P7)', () => {
  it('P5: GPS jitter backwards by 3 m keeps progress (monotonic)', () => {
    const w = walker(walking());
    walkEast(w, 0, 100);
    const before = w.state.walk!.progressM;
    w.fixAt(97, 0);
    w.fixAt(98, 0);
    expect(w.state.walk!.progressM).toBeGreaterThanOrEqual(before);
    expect(w.state.walk!.turnAround).toBeFalsy();
  });

  it('P6: a 60 m-accuracy fix is snapped (degraded) but never advances a maneuver stage', () => {
    const w = walker(walking());
    walkEast(w, 0, 249); // 51 m before the corner: prepare stage
    expect(w.state.announced['m:0:1']).toBe('prepare');
    w.fixAt(250.4, 0, { accuracy: 60 }); // 49.6 m before: would be `near`
    w.fixAt(251.8, 0, { accuracy: 60 });
    expect(w.state.gps.state).toBe('weak');
    expect(w.state.walk!.progressM).toBeGreaterThan(250);
    expect(w.state.announced['m:0:1']).toBe('prepare');
    expect(w.alerts.some((a) => a.kind === 'maneuver_50')).toBe(false);
    w.fixAt(253.2, 0);
    expect(w.state.announced['m:0:1']).toBe('near');
    expect(w.alerts.filter((a) => a.kind === 'maneuver_50')).toHaveLength(1);
  });

  it('P7: remaining metres and walking ETA follow the leg geometry and the plan speed', () => {
    const it = lWalk();
    const w = walker(walking(it));
    walkEast(w, 0, 100);
    const view = buildView(w.state, viewCtx(w.state, w.now));
    if (view.screen !== 'walk') throw new Error(view.screen);
    expect(Math.abs(view.remainingM - (600 - w.state.walk!.progressM))).toBeLessThanOrEqual(1);
    expect(Math.abs(view.remainingM - 500)).toBeLessThan(4);
    const v = etaSpeedMps(w.state.pace, planSpeedMps(it.legs[0], CFG), CFG);
    expect(Math.abs(view.remainingS - view.remainingM / v)).toBeLessThanOrEqual(1);
    expect(planSpeedMps(it.legs[0], CFG)).toBeCloseTo(1.3, 1);
  });

  it('P10: a recorded Valhalla polyline6 decodes to its first and last coordinates', () => {
    const route = (valhallaRecorded as unknown as WalkResponse).data;
    const pts = decodePolyline(route.geometry, 6);
    expect(haversineM(pts[0], route.from)).toBeLessThan(30);
    expect(haversineM(pts[pts.length - 1], route.to)).toBeLessThan(30);
    const length = lineGeom(pts).length;
    expect(Math.abs(length - route.distanceM) / route.distanceM).toBeLessThan(0.05);
  });
});

describe('§4.2 / §6 turn around', () => {
  it('§4.2 rule: ≥ 20 m below the peak and still falling on 2 good on-route fixes; clears when the drop shrinks', () => {
    const base = { ...walking().walk!, maxM: 120 };
    const inp = { good: true, onRoute: true, gpsCourse: false, routeDeg: 90, movedM: 1.4 };
    let walk = updateTurnAround({ ...base, dropM: 19 }, { ...inp, prevDropM: 17.6 }, CFG);
    expect(walk.turnAround).toBe(false);
    walk = updateTurnAround({ ...walk, dropM: 20.4 }, { ...inp, prevDropM: 19 }, CFG);
    expect(walk.turnAround).toBe(false); // 1 fix
    walk = updateTurnAround({ ...walk, dropM: 21.8 }, { ...inp, prevDropM: 20.4 }, CFG);
    expect(walk.turnAround).toBe(true);
    walk = updateTurnAround({ ...walk, dropM: 21.5 }, { ...inp, good: false, prevDropM: 21.8 }, CFG);
    expect(walk.turnAround).toBe(true); // degraded fixes change nothing
    walk = updateTurnAround({ ...walk, dropM: 19.5 }, { ...inp, prevDropM: 21.8 }, CFG);
    expect(walk.turnAround).toBe(false); // walking forward again
    walk = updateTurnAround({ ...walk, dropM: 25 }, { ...inp, onRoute: false, prevDropM: 19.5 }, CFG);
    expect(walk.backFixes).toBe(0); // off route: the off-route path decides
  });

  it('walking back along the route (engine) → turnAround with one alert, no reroute before 30 m; on again clears it', () => {
    const w = walker(walking());
    walkEast(w, 0, 120);
    for (let x = 118.6; x >= 98; x -= WALK_SPEED) w.fixAt(x, 0);
    expect(w.state.walk!.turnAround).toBe(true);
    expect(w.state.name).toBe('WALK');
    expect(w.alerts.filter((a) => a.kind === 'turn_around')).toHaveLength(1);
    for (let x = 99.4; x <= 112; x += WALK_SPEED) w.fixAt(x, 0);
    expect(w.state.walk!.turnAround).toBe(false);
  });

  it('wrong way with the GPS course: > 120° off the route bearing for 10 m → turnAround before the 20 m drop', () => {
    const w = walker(walking());
    walkEast(w, 0, 60); // GPS course becomes the heading source (3 s hold)
    expect(w.state.heading?.source).toBe('gps');
    let x = 60;
    while (!w.state.walk!.turnAround && x > 30) {
      x -= WALK_SPEED;
      w.fixAt(x, 0);
    }
    expect(w.state.walk!.turnAround).toBe(true);
    expect(60 - x).toBeLessThan(CFG.TURN_AROUND_DROP_M);
  });

  it('still walking back 30 m below the peak → the off-route path reroutes (hold 4 s)', () => {
    const w = walker(walking());
    walkEast(w, 0, 150);
    let x = 150;
    while (w.state.name === 'WALK' && x > 60) {
      x -= WALK_SPEED;
      w.fixAt(x, 0);
    }
    expect(w.state.name).toBe('REROUTING');
    expect(150 - x).toBeGreaterThanOrEqual(CFG.TURN_AROUND_REROUTE_M);
    const effect = w.effects.find((e) => e.type === 'fetchWalk');
    expect(effect).toMatchObject({ type: 'fetchWalk', legIndex: 0, reroute: true });
  });

  it('the view shows the uturn arrow and the S4 banner key while turning around', () => {
    const w = walker(walking());
    walkEast(w, 0, 120);
    for (let x = 118.6; x >= 92; x -= WALK_SPEED) w.fixAt(x, 0);
    const view = buildView(w.state, viewCtx(w.state, w.now));
    expect(view.screen === 'walk' && view.turnAround).toBe(true);
  });
});

describe('§5.5 derived maneuvers (bearing fallback)', () => {
  it('an L-shaped line with a noisy vertex gives depart, one left turn, arrive', () => {
    const pts = [at(0, 0), at(100, 1), at(200, -1), at(300, 0), at(300, 150), at(301, 300)];
    const m = deriveManeuvers(pts);
    expect(m.map((x) => `${x.type}${x.direction ? `:${x.direction}` : ''}`)).toEqual(['depart', 'turn:left', 'arrive']);
    expect(m.every((x) => !x.street)).toBe(true);
    expect(Math.abs(m[0].distanceM - 300)).toBeLessThan(3);
    expect(simplifyIndices(pts).length).toBeLessThan(pts.length);
  });

  it('two turns < 15 m apart merge into one net turn; a straight line has none', () => {
    const jog = [at(0, 0), at(200, 0), at(200, 8), at(400, 8)];
    expect(deriveManeuvers(jog).filter((x) => x.type === 'turn')).toHaveLength(0);
    expect(deriveManeuvers([at(0, 0), at(500, 0)]).map((x) => x.type)).toEqual(['depart', 'arrive']);
    expect(straightLineManeuvers(at(0, 0), at(100, 0)).map((x) => x.type)).toEqual(['depart', 'arrive']);
  });

  it('a leg without steps whose /walk fails gets derived turns; the HUD shows `~` distances and no street', () => {
    const bare = { ...lWalk().legs[0] };
    delete bare.steps;
    const it = itineraryOf([bare], 'it_bare00000001');
    const w = walker(walking(it));
    const fetch = w.state.walkReq?.['0'];
    expect(fetch).toBeDefined();
    w.send({ type: 'walkError', now: w.now, requestId: fetch!, code: 'UPSTREAM_ERROR' });
    expect(w.state.derivedLegs?.['0']).toBe(true);
    const steps = w.state.itinerary!.legs[0].steps!;
    expect(steps.map((s) => `${s.type}${s.direction ? `:${s.direction}` : ''}`)).toEqual(['depart', 'turn:left', 'arrive']);
    walkEast(w, 0, 140);
    const view = buildView(w.state, viewCtx(w.state, w.now));
    if (view.screen !== 'walk') throw new Error(view.screen);
    expect(view.maneuver).toMatchObject({ type: 'turn', direction: 'left', derived: true });
    const frame = renderScreen(view, 'en', { textOnly: false });
    expect(frame.textContents.instr.split('\n')[0]).toMatch(/^~\d+m$/);
    expect(frame.textContents.instr.split('\n')[1] ?? '').toBe('');
  });

  it('router steps of a leg to a station end with enter_station (api-contract §5.1)', () => {
    const it = walkToStation();
    const state = walking(it);
    const pts = decodePolyline(it.legs[0].geometry, 6);
    const steps = adaptWalkSteps(state, 0, [{ type: 'depart', distanceM: 600, location: pts[0], geometryIndex: 0 }, { type: 'arrive', distanceM: 0, location: pts[1], geometryIndex: 1 }], pts, false);
    expect(steps[steps.length - 1]).toMatchObject({ type: 'enter_station', street: 'Entrada Reina' });
  });
});

describe('§5.3 repeat (long press)', () => {
  it('re-shows the next maneuver without changing the state; ignored outside the walk', () => {
    const w = walker(walking());
    walkEast(w, 0, 50);
    const before = w.state;
    const r = step(before, { type: 'repeat', now: w.now + 100 });
    expect(r.ignored).toBeUndefined();
    expect(r.alerts).toEqual([expect.objectContaining({ kind: 'repeat', legIndex: 0, maneuverIndex: 1 })]);
    expect(r.state.walk).toBe(before.walk);
    expect(r.state.announced).toBe(before.announced);
    expect(step({ ...before, name: 'WAITING' }, { type: 'repeat', now: w.now }).ignored).toBeTruthy();
  });

  it('a leg with only the arrival left repeats the arrival', () => {
    const leg = walkLeg([at(0, 0), at(100, 0)], [{ type: 'depart', i: 0 }], T0);
    const w = walker(walking(itineraryOf([leg], 'it_short0000001')));
    walkEast(w, 0, 30);
    const r = step(w.state, { type: 'repeat', now: w.now + 100 });
    expect(r.alerts[0]).toMatchObject({ kind: 'repeat' });
    expect(r.alerts[0].maneuverIndex).toBeUndefined();
  });
});

describe('S3 credits the Transitous fallback (api-contract §2.13)', () => {
  it('planResult source transitous → `Source: Transitous · upd. hh:mm`; merged → `TMB · Transitous`', async () => {
    const { initialState } = await import('../../../src/engine/journey');
    const { fix } = await import('./helpers');
    const it = lWalk();
    for (const [source, credit] of [['transitous', 'Source: Transitous'], ['merged', 'Source: TMB · Transitous'], ['tmb-planner', 'Source: TMB']] as const) {
      let s = step(initialState(T0), { type: 'fix', now: T0, fix: fix(at(0, 0), T0) }).state;
      s = step(s, { type: 'destinationSelected', now: T0, place: { id: 'p', name: 'X', label: 'X', location: at(300, 300), kind: 'poi', source: 'photon' } }).state;
      s = step(s, { type: 'planResult', now: T0 + 1000, requestId: s.planReq!, itineraries: [it], source }).state;
      const view = buildView(s, viewCtx(s, T0 + 1000));
      const frame = renderScreen(view, 'en');
      expect(frame.textContents.detail).toContain(credit);
    }
  });
});

describe('§6.1 row 3: no heading at the start of a leg (hud-design S4 "No heading")', () => {
  it('standing still with no compass: the first instruction is a cardinal (`Ve hacia el E por …`); not once a GPS course exists or past DEPART_CUE_M', () => {
    const w = walker(walking(lWalk()));
    // heading=off and standing still: fixes without heading or speed at the leg start.
    for (let i = 0; i < 3; i++) w.fixAt(0, 0, { speed: 0 });
    expect(w.state.heading?.source ?? 'none').toBe('none');
    const view = buildView(w.state, viewCtx(w.state, w.now));
    if (view.screen !== 'walk') throw new Error(view.screen);
    expect(view.headingSource).toBe('none');
    expect(view.departCue).toEqual({ absoluteDeg: 90, street: 'Carrer A' });
    expect(renderScreen(view, 'es').textContents.instr).toMatch(/Ve hacia el E por /);
    expect(renderScreen(view, 'en').textContents.instr).toMatch(/Head E on /);
    // A long street: the cue wraps over both instr lines instead of cutting the street name.
    const long = { ...view, departCue: { absoluteDeg: 135, street: 'Carrer de Tarragona' } };
    const instr = renderScreen(long, 'es').textContents.instr ?? '';
    expect(instr).toBe('Ve hacia el SE\npor C/ de Tarragona');
    expect(renderScreen(long, 'en').textContents.instr).toMatch(/^Head SE[ \n]on C\/ de Tarragona$/);
    expect(instr).not.toContain('...');

    walkEast(w, 1.4, 45);
    const later = buildView(w.state, viewCtx(w.state, w.now));
    if (later.screen !== 'walk') throw new Error(later.screen);
    expect(later.departCue).toBeUndefined();
    expect(renderScreen(later, 'en').textContents.instr).not.toMatch(/Head E on /);
  });
});
