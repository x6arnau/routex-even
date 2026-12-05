// Off-route hysteresis (testing §2.2 O1–O8; navigation-engine §8.1).
import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG as CFG } from '../../../src/engine/config';
import { step } from '../../../src/engine/journey';
import { offRouteSuppressed, offRouteThreshold, updateOffRoute, type OffRouteInput } from '../../../src/engine/offroute';
import type { OffRouteState } from '../../../src/engine/types';
import { at, T0 } from './helpers';
import { walker, walkEast, walking, walkToStation, WALK_SPEED } from './walk-helpers';

const S = 1000;

/** Feeds (time s, d m, accuracy) samples; returns the states after each. */
function run(samples: Array<[number, number, number?]>, extra: Partial<OffRouteInput> = {}): OffRouteState[] {
  let s: OffRouteState | undefined;
  const out: OffRouteState[] = [];
  for (const [t, d, acc] of samples) {
    s = updateOffRoute(s, { now: T0 + t * S, crossTrackM: d, accuracyM: acc ?? 10, good: true, suppressed: false, backM: 0, ...extra }, CFG);
    out.push(s);
  }
  return out;
}

describe('off-route hysteresis (O1–O4, O6, O7)', () => {
  it('O1: 30 m off for 3.9 s then back on → never off-route; the timer resets', () => {
    const states = run([[0, 30], [1, 30], [2, 30], [3, 30], [3.9, 30], [4.5, 5], [5.5, 30], [6.5, 30], [7.5, 30], [8.5, 30]]);
    expect(states.some((s) => s.off)).toBe(false);
    expect(states[5]).toMatchObject({ off: false, awayFixes: 0 });
    expect(states[5].awaySince).toBeUndefined();
  });

  it('O2: 30 m off for 4.0 s with accuracy 10 m → off-route, emitted once (stays off)', () => {
    const states = run([[0, 30], [1, 30], [2, 30], [3, 30], [4, 30], [5, 30]]);
    expect(states.map((s) => s.off)).toEqual([false, false, false, false, true, true]);
  });

  it('O3: 35 m off with accuracy 40 m → threshold 40 m, not off-route', () => {
    expect(offRouteThreshold(40, CFG)).toBe(40);
    expect(run([[0, 35, 40], [2, 35, 40], [5, 35, 40], [9, 35, 40]]).some((s) => s.off)).toBe(false);
  });

  it('O4: missing accuracy → 25 m threshold (through the engine: FIX_DEFAULT_ACCURACY_M 20 m)', () => {
    expect(offRouteThreshold(undefined, CFG)).toBe(25);
    const w = walker(walking());
    walkEast(w, 0, 60);
    // 3 m/s sideways ramp, then hold 30 m (no accuracy field).
    for (let i = 1; i <= 10; i++) w.fixAt(60 + i * WALK_SPEED, Math.min(30, i * 3), { accuracy: undefined });
    for (let i = 11; i <= 20 && w.state.name === 'WALK'; i++) w.fixAt(60 + i * WALK_SPEED, 30, { accuracy: undefined });
    expect(w.state.name).toBe('REROUTING');
  });

  it('O6: a single outlier 200 m away between good fixes → not off-route (rejected as a jump)', () => {
    const w = walker(walking());
    walkEast(w, 0, 60);
    w.fixAt(62, 200);
    expect(w.state.gps.jumpRun?.count).toBe(1); // rejected: implied speed > 8 m/s
    walkEast(w, 63, 80);
    expect(w.state.offRoute?.off).toBe(false);
    expect(w.state.name).toBe('WALK');
    // Directly: one away sample between on-route ones never holds 4 s.
    expect(run([[0, 5], [1, 200], [2, 5], [3, 5], [4, 5], [5, 5]]).some((s) => s.off)).toBe(false);
  });

  it('O7: a GPS gap is neither on- nor off-route; no reroute while lost', () => {
    // An away fix, 10 s without fixes, an away fix: the run restarts (hold not met).
    expect(run([[0, 30], [10, 30], [11, 30]]).some((s) => s.off)).toBe(false);
    const w = walker(walking());
    walkEast(w, 0, 60);
    for (let i = 0; i < 20; i++) w.tick(1000);
    expect(w.state.gps.state).toBe('lost');
    expect(w.state.name).toBe('WALK');
    expect(w.effects.some((e) => e.type === 'fetchWalk')).toBe(false);
  });

  it('returns on route only after 2 s within 0.7 × threshold (hysteresis)', () => {
    const states = run([[0, 30], [1, 30], [2, 30], [3, 30], [4, 30], [5, 20], [6, 15], [7, 15], [8, 15]]);
    expect(states.map((s) => s.off)).toEqual([false, false, false, false, true, true, true, true, false]);
  });
});

describe('suppression (§8.1)', () => {
  it('no off-route near a station exit at the leg start or an entrance at the leg end', () => {
    const it = walkToStation();
    expect(offRouteSuppressed(at(590, 10), it.legs, 0, CFG)).toBe(true); // ≤ 30 m from the entrance end
    expect(offRouteSuppressed(at(300, 40), it.legs, 0, CFG)).toBe(false);
    expect(offRouteSuppressed(at(2005, 1510), it.legs, 2, CFG)).toBe(true); // ≤ 20 m from the exit start
    expect(offRouteSuppressed(at(2050, 1540), it.legs, 2, CFG)).toBe(false);
  });

  it('degraded fixes are no evidence', () => {
    const states = run([[0, 60, 60], [2, 70, 70], [5, 70, 70]], { good: false });
    expect(states.every((s) => !s.off && s.awayFixes === 0)).toBe(true);
  });
});

describe('O8: off-route only applies to WALK', () => {
  it('a fix far from any walk geometry while WAITING / ON_BOARD changes nothing', () => {
    const it = walkToStation();
    const w = walker(walking(it));
    walkEast(w, 0, 320);
    expect(w.state.name).toBe('AT_STATION');
    w.send({ type: 'confirm', now: w.now + 500 });
    expect(w.state.name).toBe('WAITING');
    for (let i = 0; i < 8; i++) w.fixAt(900, 400 + i);
    expect(w.state.offRoute?.off ?? false).toBe(false);
    expect(w.state.name).toBe('WAITING');
    const boarded = step(w.state, { type: 'confirm', now: w.now + 1000 }).state;
    expect(boarded.name).toBe('ON_BOARD');
    let s = boarded;
    for (let i = 0; i < 8; i++) s = step(s, { type: 'fix', now: w.now + 2000 + i * 1000, fix: { latitude: at(1200, 900).lat, longitude: at(1200, 900 + i).lon, accuracy: 8, timestamp: w.now + 2000 + i * 1000 } }).state;
    expect(s.name).toBe('ON_BOARD');
    expect(s.offRoute?.off ?? false).toBe(false);
  });
});
