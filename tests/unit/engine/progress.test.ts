// Snapping and progress (testing §2.1): P1–P4, P8, P9, plus fix acceptance (§3.1) and the
// walking pace / v_eta (§3.3).
import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG as CFG } from '../../../src/engine/config';
import { EARTH_RADIUS_M, haversineM, lineGeom, nearestOnLine } from '../../../src/engine/geo';
import { initialState, step } from '../../../src/engine/journey';
import { acceptFix, etaSpeedMps, initialProgress, monotonicProgress, snapProgress, snapWindowed, stageFor, updatePace } from '../../../src/engine/progress';
import type { AcceptedFix, JourneyState, PaceState } from '../../../src/engine/types';
import { at, drive, fix, itineraryOf, startJourney, T0, walkLeg } from './helpers';

describe('snapping (§4)', () => {
  // Carrer de Mallorca-like east–west street, 41.39° N.
  const A = { lat: 41.39, lon: 2.16 };
  const B = { lat: 41.39, lon: 2.17 };
  const geom = lineGeom([A, B]);

  it('P1: a fix on the polyline mid-segment snaps onto itself', () => {
    const mid = { lat: 41.39, lon: 2.165 };
    const expected = EARTH_RADIUS_M * ((0.005 * Math.PI) / 180) * Math.cos((41.39 * Math.PI) / 180);
    const snap = snapWindowed(geom, mid, { segIndex: 0, progressM: expected - 50 }, CFG);
    expect(snap.d).toBeLessThan(0.5);
    expect(Math.abs(snap.s - expected)).toBeLessThan(0.5);
    const point = geom.proj.toLatLon(snap.point);
    expect(haversineM(point, mid)).toBeLessThan(0.5);
  });

  it('P2: a fix 10 m to the side gives 10 m cross-track and progress = projection', () => {
    const line = lineGeom([at(0, 0), at(400, 0)]);
    const side = { lat: at(150, 10).lat, lon: at(150, 10).lon };
    const snap = snapWindowed(line, side, { segIndex: 0, progressM: 100 }, CFG);
    expect(Math.abs(snap.d - 10)).toBeLessThan(0.5);
    expect(Math.abs(snap.s - 150)).toBeLessThan(0.5);
  });

  it('P3: near a 90° vertex it snaps to the nearer segment without a progress jump', () => {
    const corner = lineGeom([at(0, 0), at(200, 0), at(200, 200)]);
    let progress = initialProgress(0);
    const path = [
      [150, 2],
      [180, -2],
      [196, 3],
      [198, 5], // nearer the second segment (2 m) than the first (5 m)
      [201, 20],
      [199, 40],
    ];
    const seen: number[] = [];
    for (const [x, y] of path) {
      progress = snapProgress(corner, at(x, y), progress, 5, CFG);
      seen.push(progress.progressM);
    }
    expect(seen[3]).toBeGreaterThan(200); // second segment
    expect(Math.abs(seen[3] - 205)).toBeLessThan(1);
    for (let i = 1; i < seen.length; i++) {
      expect(seen[i]).toBeGreaterThanOrEqual(seen[i - 1]);
      expect(seen[i] - seen[i - 1]).toBeLessThan(40); // no jump
    }
  });

  it('P4: an out-and-back route stays on the outward pass (search window)', () => {
    // East 300 m, step north 10 m, back west 300 m.
    const uTurn = lineGeom([at(0, 0), at(300, 0), at(300, 10), at(0, 10)]);
    // Closer to the return pass (4 m) than to the outward pass (6 m).
    const snap = snapWindowed(uTurn, at(100, 6), { segIndex: 0, progressM: 90 }, CFG);
    expect(snap.segIndex).toBe(0);
    expect(Math.abs(snap.s - 100)).toBeLessThan(0.5);
    // Without the window, the globally nearest segment is the return pass.
    const global = nearestOnLine(uTurn, uTurn.proj.toXY(at(100, 6)));
    expect(global.segIndex).toBe(2);
    // And progress through snapProgress stays on the outward pass too.
    const progress = snapProgress(uTurn, at(100, 6), { ...initialProgress(0), progressM: 90 }, 5, CFG);
    expect(Math.abs(progress.progressM - 100)).toBeLessThan(0.5);
  });

  it('keeps progress monotonic under backward jitter (P5 support)', () => {
    expect(monotonicProgress(100, 97, CFG)).toBe(100);
    expect(monotonicProgress(100, 104, CFG)).toBe(104);
    expect(monotonicProgress(100, 60, CFG)).toBe(90);
  });
});

describe('walking pace and v_eta (§3.3)', () => {
  const S = 1000;
  const good = (t: number, patch: Partial<AcceptedFix> = {}): AcceptedFix => ({ lat: 41.39, lon: 2.16, accuracyM: 8, at: t * S, quality: 'good', ...patch });
  /** A walker at `v` m/s reporting fix.speed every second for `seconds`. */
  const walk = (v: number, seconds: number, from: PaceState | undefined = undefined, t0 = 0) => {
    let p = from;
    for (let t = 0; t <= seconds; t++) p = updatePace(p, good(t0 + t, { speed: v }), CFG);
    return p!;
  };

  it('v_eta is the plan speed until the user has moved, then blends in v_user over 60 s', () => {
    expect(etaSpeedMps(undefined, 1.2, CFG)).toBeCloseTo(1.2);
    const p30 = walk(1.0, 30);
    expect(p30.moving).toBe(true);
    expect(p30.user).toBeCloseTo(1.0);
    expect(p30.movingS).toBe(30);
    expect(etaSpeedMps(p30, 1.4, CFG)).toBeCloseTo(0.5 * 1.0 + 0.5 * 1.4); // w = 0.5
    const p90 = walk(1.0, 90);
    expect(etaSpeedMps(p90, 1.4, CFG)).toBeCloseTo(1.0); // w = 1
  });

  it('clamps v_eta to [0.8, 1.8] m/s: a slow walker counts as 0.8, a runner as 1.8', () => {
    expect(etaSpeedMps(walk(0.6, 120), 1.3, CFG)).toBeCloseTo(0.8);
    expect(etaSpeedMps(walk(3, 120), 1.3, CFG)).toBeCloseTo(1.8);
  });

  it('standing still does not lower v_user (EMA over moving periods only); stationary after 5 s below 0.3 m/s', () => {
    const moving = walk(1.0, 60);
    let p = moving;
    for (let t = 61; t <= 70; t++) p = updatePace(p, good(t, { speed: 0 }), CFG);
    expect(p.moving).toBe(false);
    p = updatePace(p, good(71, { speed: 0 }), CFG);
    const user = p.user!;
    for (let t = 72; t <= 120; t++) p = updatePace(p, good(t, { speed: 0 }), CFG);
    expect(p.user).toBe(user);
    expect(p.movingS).toBeLessThan(70);
  });

  it('derives the speed over ≥ 5 s when fixes carry none', () => {
    let p: PaceState | undefined;
    const dLat = 6 / 111_195; // 6 m north per 5 s → 1.2 m/s
    for (let k = 0; k <= 12; k++) p = updatePace(p, good(5 * k, { lat: 41.39 + k * dLat }), CFG);
    expect(p!.v).toBeCloseTo(1.2, 1);
    expect(p!.user).toBeCloseTo(1.2, 1);
    expect(p!.movingS).toBe(55);
  });

  it('a fix gap over 10 s is not counted as moving time', () => {
    const p = walk(1.0, 10);
    const after = updatePace(p, good(40, { speed: 1.0 }), CFG);
    expect(after.movingS).toBe(p.movingS);
  });
});

describe('fix acceptance (§3.1)', () => {
  const gps0 = initialState(T0).gps;

  it('classifies accuracy as good / degraded / rejected', () => {
    expect(acceptFix(fix(at(0, 0), T0, 30), gps0, T0, CFG).quality).toBe('good');
    expect(acceptFix(fix(at(0, 0), T0, 80), gps0, T0, CFG).quality).toBe('degraded');
    expect(acceptFix(fix(at(0, 0), T0, 150), gps0, T0, CFG).quality).toBe('rejected');
  });

  it('rejects invalid, stale and out-of-order fixes; defaults a missing accuracy to 20 m', () => {
    expect(acceptFix({ latitude: 0, longitude: 0, timestamp: T0 }, gps0, T0, CFG).quality).toBe('rejected');
    expect(acceptFix(fix(at(0, 0), T0 - 11_000), gps0, T0, CFG).quality).toBe('rejected');
    const first = acceptFix({ latitude: 41.39, longitude: 2.16, timestamp: T0 }, gps0, T0, CFG);
    expect(first.quality === 'good' && first.fix.accuracyM).toBe(20);
    expect(acceptFix(fix(at(0, 0), T0), first.gps, T0 + 1000, CFG).quality).toBe('rejected');
  });

  it('rejects a teleport but accepts it after 3 agreeing fixes', () => {
    const a = acceptFix(fix(at(0, 0), T0), gps0, T0, CFG);
    let gps = a.gps;
    const far = at(2000, 0);
    const v1 = acceptFix(fix(far, T0 + 1000), gps, T0 + 1000, CFG);
    expect(v1.quality).toBe('rejected');
    gps = v1.gps;
    const v2 = acceptFix(fix(far, T0 + 2000), gps, T0 + 2000, CFG);
    expect(v2.quality).toBe('rejected');
    const v3 = acceptFix(fix(far, T0 + 3000), v2.gps, T0 + 3000, CFG);
    expect(v3.quality).toBe('good');
  });
});

describe('maneuver stages (§5.3)', () => {
  it('stage thresholds 200 / 50 / 15 m and the 5 s rule', () => {
    expect(stageFor(250, undefined, CFG)).toBe('far');
    expect(stageFor(200, undefined, CFG)).toBe('prepare');
    expect(stageFor(50, undefined, CFG)).toBe('near');
    expect(stageFor(15, undefined, CFG)).toBe('now');
    expect(stageFor(6, 1.4, CFG)).toBe('now');
    expect(stageFor(20, 5, CFG)).toBe('now');
  });

  it('P8: crossing 200 / 50 / now fires each announcement exactly once despite oscillation', () => {
    // 400 m east, then a left turn north for 200 m; last leg (destination at the end).
    const leg = walkLeg(
      [at(0, 0), at(400, 0), at(400, 200)],
      [
        { i: 0, type: 'depart', street: 'Carrer A' },
        { i: 1, type: 'turn', direction: 'left', street: 'Carrer B' },
        { i: 2, type: 'arrive' },
      ],
    );
    const it = itineraryOf([leg]);
    const start = startJourney(it, at(0, 0));
    expect(start.state.name).toBe('WALK');
    // Distance to the turn oscillates around 200, 50 and 15 m.
    const xs = [100, 150, 195, 205, 198, 210, 240, 300, 345, 355, 349, 360, 380, 385, 389, 384, 390, 395, 399];
    let now = T0 + 2000;
    const events = xs.map((x) => {
      now += 1000;
      return { type: 'fix' as const, now, fix: fix(at(x, 0), now) };
    });
    const run = drive(start.state, events);
    const kinds = run.alerts.filter((a) => a.maneuverIndex === 1).map((a) => a.kind);
    expect(kinds).toEqual(['maneuver_200', 'maneuver_50', 'maneuver_now']);
  });

  it('P8: a maneuver that becomes next inside a stage fires only that stage', () => {
    const leg = walkLeg(
      [at(0, 0), at(40, 0), at(40, 300)],
      [
        { i: 0, type: 'depart', street: 'Carrer A' },
        { i: 1, type: 'turn', direction: 'right', street: 'Carrer B' },
        { i: 2, type: 'arrive' },
      ],
    );
    const start = startJourney(itineraryOf([leg]), at(0, 0));
    const run = drive(start.state, [{ type: 'fix', now: T0 + 3000, fix: fix(at(2, 0), T0 + 3000) }]);
    expect(run.alerts.map((a) => a.kind)).toEqual(['maneuver_50']);
  });
});

describe('arrival (§15)', () => {
  function lastLegWalk(): JourneyState {
    const leg = walkLeg([at(0, 0), at(300, 0)], [{ i: 0, type: 'depart', street: 'Carrer A' }, { i: 1, type: 'arrive' }]);
    return startJourney(itineraryOf([leg]), at(0, 0)).state;
  }

  it('P9: 21 m from the destination stays WALK; within 20 m for 2 good fixes → ARRIVED', () => {
    let state = lastLegWalk();
    let now = T0 + 2000;
    const send = (x: number) => {
      now += 1000;
      state = step(state, { type: 'fix', now, fix: fix(at(x, 0), now, 5) }).state;
    };
    for (const x of [100, 200, 279, 279]) send(x); // 21 m left
    expect(state.name).toBe('WALK');
    send(281); // 19 m
    expect(state.name).toBe('WALK'); // first hit
    send(282);
    expect(state.name).toBe('ARRIVED');
  });

  it('degraded fixes never trigger arrival', () => {
    let state = lastLegWalk();
    let now = T0 + 2000;
    for (const x of [295, 298, 299]) {
      now += 1000;
      state = step(state, { type: 'fix', now, fix: fix(at(x, 0), now, 80) }).state;
    }
    expect(state.name).toBe('WALK');
  });
});
