// Timing basics (navigation-engine §10, §11, §14; testing §2.4/§2.5): dead reckoning with and
// without per-stop times, stops-remaining countdown, get-off alert at n − 1, one-stop ride,
// re-anchoring, the only-just formula, ETA and target selection.
import { describe, expect, it } from 'vitest';
import { encodePolyline } from '../../../shared/polyline';
import type { Arrival, Leg } from '../../../shared/types';
import { DEFAULT_CONFIG as CFG } from '../../../src/engine/config';
import {
  departureStatus,
  matchingArrivals,
  planSpeedMps,
  reanchorNextStop,
  rideEstimate,
  rideOffsets,
  targetFor,
} from '../../../src/engine/timing';
import { at, T0 } from './helpers';

const MIN = 60_000;

/** A ride of `n` gaps along a straight line, stops every `spacing` m, `minPerStop` minutes apart. */
function ride(n: number, withTimes: boolean, spacing = [500, 500, 500, 500, 500]): Leg {
  const xs = [0];
  for (let i = 0; i < n; i++) xs.push(xs[i] + spacing[i % spacing.length]);
  const pts = xs.map((x) => at(x, 0));
  const stop = (i: number) => ({ name: `S${i}`, location: pts[i] });
  return {
    mode: 'SUBWAY',
    from: stop(0),
    to: stop(n),
    start: T0,
    end: T0 + n * 2 * MIN,
    distanceM: xs[n],
    geometry: encodePolyline(pts),
    line: 'L5',
    headsign: "Vall d'Hebron",
    intermediateStops: Array.from({ length: n - 1 }, (_, k) => ({ ...stop(k + 1), ...(withTimes ? { at: T0 + (k + 1) * 2 * MIN + (k === 0 ? 30_000 : 0) } : {}) })),
  };
}

describe('on-board dead reckoning (§11)', () => {
  it('uses scheduled per-stop times when every stop has one', () => {
    const offsets = rideOffsets(ride(5, true));
    expect(offsets).toEqual([0, 2.5 * MIN, 4 * MIN, 6 * MIN, 8 * MIN, 10 * MIN]);
  });

  it('falls back to distance-proportional offsets without stop times', () => {
    const leg = ride(4, false, [400, 800, 400, 400]);
    const offsets = rideOffsets(leg);
    // 2000 m in 8 min: 400 m = 96 s, 1200 m = 288 s, 1600 m = 384 s.
    expect(offsets.map((o) => Math.round(o / 1000))).toEqual([0, 96, 288, 384, 480]);
  });

  it('counts stops down 5 → 1 as each stop time passes, and fires get-off on leaving stop n − 1 (A1, A3)', () => {
    const leg = ride(5, false);
    const offsets = rideOffsets(leg);
    const r = { t0: T0, deltaMs: 0 };
    const at0 = rideEstimate(r, offsets, T0, CFG);
    expect(at0.stopsRemaining).toBe(5);
    expect(at0.nextIndex).toBe(1);
    expect(at0.left).toBe(-1);
    expect(at0.getOff).toBe(false);
    const remaining = [1, 2, 3, 4].map((k) => rideEstimate(r, offsets, T0 + k * 2 * MIN + 1000, CFG).stopsRemaining);
    expect(remaining).toEqual([4, 3, 2, 1]);
    // At stop 4 (n − 1) but still dwelling: no alert yet.
    expect(rideEstimate(r, offsets, T0 + 8 * MIN + 5_000, CFG).getOff).toBe(false);
    // Train left stop 4: alert.
    const left4 = rideEstimate(r, offsets, T0 + 8 * MIN + CFG.DWELL_S * 1000 + 1000, CFG);
    expect(left4.getOff).toBe(true);
    expect(left4.atAlight).toBe(false);
    const arrived = rideEstimate(r, offsets, T0 + 10 * MIN, CFG);
    expect(arrived.atAlight).toBe(true);
    expect(arrived.stopsRemaining).toBe(0);
    expect(arrived.alightDeadline).toBe(T0 + 10 * MIN + CFG.ALIGHT_GRACE_S * 1000);
  });

  it('fires get-off at boarding for a one-stop ride (A2)', () => {
    const leg = ride(1, false);
    const est = rideEstimate({ t0: T0, deltaMs: 0 }, rideOffsets(leg), T0, CFG);
    expect(est.n).toBe(1);
    expect(est.getOff).toBe(true);
    expect(est.stopsRemaining).toBe(1);
  });

  it('reports position and progress fraction between stops', () => {
    const offsets = rideOffsets(ride(5, false));
    const mid = rideEstimate({ t0: T0, deltaMs: 0 }, offsets, T0 + 3 * MIN, CFG);
    expect(mid.reached).toBe(1);
    expect(mid.position).toBeGreaterThan(1);
    expect(mid.position).toBeLessThan(2);
    expect(mid.fraction).toBeCloseTo(0.3, 5);
  });

  it('click "next stop" re-anchors the timeline (A5)', () => {
    const offsets = rideOffsets(ride(5, false));
    const state = { legIndex: 1, t0: T0, deltaMs: 0, boarded: 'confirmed' as const, boardedAt: T0, getOffFired: false, getReadyFired: false };
    // 3 min in: estimate says between S1 and S2; the user says "we are at S2 now" (1 min early).
    const now = T0 + 3 * MIN;
    const re = reanchorNextStop(state, offsets, now, CFG);
    expect(Math.abs(re.deltaMs + MIN)).toBeLessThan(50); // offsets are rounded to the ms
    const est = rideEstimate(re, offsets, now, CFG);
    expect(est.reached).toBe(2);
    expect(Math.abs(est.est[5] - (T0 + 9 * MIN))).toBeLessThan(50);
  });

  it('assumed boarding anchors at the target departure', () => {
    const leg = ride(3, false);
    const t = targetFor(1, leg, undefined, T0 - MIN, T0 - MIN);
    expect(t).toEqual({ legIndex: 1, at: leg.start, realtime: false, locked: false });
  });
});

describe('arrivals and targets (§9.3, §10.2)', () => {
  const leg = ride(3, false);
  const arrivals: Arrival[] = [
    { line: 'L5', headsign: 'Cornellà Centre', at: T0 + MIN, realtime: true, source: 'tmb-imetro' },
    { line: 'L5', headsign: "Vall d'Hebron", at: T0 + 2 * MIN, realtime: true, source: 'tmb-imetro' },
    { line: 'L5', headsign: 'vall d hebron', at: T0 + 6 * MIN, realtime: true, source: 'tmb-imetro' },
    { line: 'L3', headsign: "Vall d'Hebron", at: T0 + 3 * MIN, realtime: true, source: 'tmb-imetro' },
    { line: 'L5', headsign: 'S2', at: T0 + 4 * MIN, realtime: true, source: 'tmb-imetro' },
  ];

  it('matches line + headsign (accent/case-insensitive) or a stop after boarding (short-turn)', () => {
    expect(matchingArrivals(arrivals, leg).map((a) => a.at)).toEqual([T0 + 2 * MIN, T0 + 4 * MIN, T0 + 6 * MIN]);
  });

  it('targets the earliest reachable matching arrival', () => {
    expect(targetFor(1, leg, arrivals, T0 + 2.5 * MIN, T0 + 2.5 * MIN)?.at).toBe(T0 + 4 * MIN);
  });
});

describe('only just / run (§14)', () => {
  const base = { now: T0, walkSpeedMps: 1.3, stationAccessS: 90 };
  // Walk ETA 120 s (testing §2.5 table), plus STATION_ACCESS_S 90 s.
  const walk120 = { ...base, remainingWalkM: 120 * 1.3 };

  it('T1–T3: ok down to 60 s slack, only_just below', () => {
    expect(departureStatus({ ...walk120, departureAt: T0 + 300_000 }, CFG)).toBe('ok');
    expect(departureStatus({ ...walk120, departureAt: T0 + 270_000 }, CFG)).toBe('ok');
    expect(departureStatus({ ...walk120, departureAt: T0 + 269_000 }, CFG)).toBe('only_just');
  });

  it('T4: 390 m with the train in 240 s is missed (390/2.5 + 90 = 246 > 240); run when it fits', () => {
    expect(departureStatus({ ...base, remainingWalkM: 390, departureAt: T0 + 240_000 }, CFG)).toBe('missed');
    expect(departureStatus({ ...base, remainingWalkM: 300, departureAt: T0 + 240_000 }, CFG)).toBe('run');
  });

  it('T7: no station access time in TRANSFER', () => {
    expect(departureStatus({ ...base, stationAccessS: 0, remainingWalkM: 130, departureAt: T0 + 170_000 }, CFG)).toBe('ok');
  });

  it('plan walking speed is clamped to 0.8–1.8 m/s', () => {
    const fast = { ...ride(1, false), mode: 'WALK' as const, distanceM: 1000, end: T0 + 100_000 };
    expect(planSpeedMps(fast, CFG)).toBe(1.8);
  });
});
