// Mock GPS (testing §4.1): deterministic for a seed, walks the active walk leg at 1.4 m/s with
// ±5 m noise and 8–15 m accuracy, silent underground, gaps, heading=off, off-route excursion.
import { describe, expect, it } from 'vitest';
import { decodeGeom, haversineM, nearestOnLine } from '../../../src/engine/geo';
import type { Fix } from '../../../src/engine/types';
import { MockGps } from '../../../src/location/mock-gps';
import type { LocationContext } from '../../../src/location/types';
import { PLAN, T0 } from '../engine/helpers';

const leg = PLAN.data[0].legs[0];
const geom = decodeGeom(leg.geometry);
const walkCtx: LocationContext = { phase: 'walk', leg, since: T0, key: 'walk:0' };

function collect(seed: number, extra: Partial<ConstructorParameters<typeof MockGps>[0]> = {}, ctx = walkCtx, seconds = 120): Array<Fix | null> {
  let now = T0;
  const mock = new MockGps({ mode: 'route', origin: leg.from.location, seed, startMs: T0, now: () => now, ...extra });
  const out: Array<Fix | null> = [];
  for (let i = 0; i < seconds; i++) {
    now = T0 + i * 1000;
    out.push(mock.fixAt(now, ctx));
  }
  return out;
}

describe('mock GPS', () => {
  it('same seed → same fixes; another seed → different noise', () => {
    expect(collect(7)).toEqual(collect(7));
    expect(collect(7)).not.toEqual(collect(8));
  });

  it('walks the leg at 1.4 m/s with ≤ ~7 m noise, accuracy 8–15 m, speed and heading', () => {
    const fixes = collect(3) as Fix[];
    for (const [i, f] of fixes.entries()) {
      expect(f.accuracy).toBeGreaterThanOrEqual(8);
      expect(f.accuracy).toBeLessThanOrEqual(15);
      const p = { lat: f.latitude, lon: f.longitude };
      const snap = nearestOnLine(geom, geom.proj.toXY(p));
      expect(snap.d).toBeLessThan(7.5);
      const expected = Math.min(geom.length, i * 1.4);
      expect(Math.abs(snap.s - expected)).toBeLessThan(8);
      expect(f.speed).toBe(1.4);
      expect(typeof f.heading).toBe('number');
    }
  });

  it('stops at the leg end (speed 0, no heading) and is silent underground', () => {
    const end = collect(3, {}, walkCtx, 600).at(-1) as Fix;
    expect(end.speed).toBe(0);
    expect(end.heading).toBeUndefined();
    expect(haversineM({ lat: end.latitude, lon: end.longitude }, geom.points[geom.points.length - 1])).toBeLessThan(10);
    expect(collect(3, {}, { phase: 'underground', since: T0, key: 'u' }, 30).every((f) => f === null)).toBe(true);
  });

  it('surfaces at the exit after the configured delay', () => {
    const exitLeg = PLAN.data[0].legs[4];
    const fixes = collect(3, { surfaceAfterS: 40 }, { phase: 'surfacing', leg: exitLeg, since: T0, key: 's' }, 60);
    expect(fixes.slice(0, 40).every((f) => f === null)).toBe(true);
    const first = fixes[40] as Fix;
    expect(haversineM({ lat: first.latitude, lon: first.longitude }, exitLeg.from.location)).toBeLessThan(10);
    // With a chosen exit (`at`), the user comes up there.
    const door = { lat: exitLeg.from.location.lat + 0.0006, lon: exitLeg.from.location.lon };
    const atDoor = collect(3, { surfaceAfterS: 40 }, { phase: 'surfacing', leg: exitLeg, since: T0, key: 's', at: door }, 60)[40] as Fix;
    expect(haversineM({ lat: atDoor.latitude, lon: atDoor.longitude }, door)).toBeLessThan(10);
  });

  it('honours gpsGap, heading=off and the off-route excursion', () => {
    const gap = collect(3, { gapS: [10, 20] });
    expect(gap.slice(10, 20).every((f) => f === null)).toBe(true);
    expect(gap[20]).not.toBeNull();
    expect((collect(3, { headingOff: true }) as Fix[]).every((f) => f.heading === undefined)).toBe(true);
    const off = collect(3, { offrouteM: 50 }, walkCtx, 120) as Fix[];
    const cross = off.map((f) => nearestOnLine(geom, geom.proj.toXY({ lat: f.latitude, lon: f.longitude })).d);
    expect(Math.max(...cross)).toBeGreaterThan(30);
    expect(Math.max(...cross.slice(0, 30))).toBeLessThan(8); // first 42 m on route
  });

  it('pump() emits on the start() interval only', async () => {
    let now = T0;
    const mock = new MockGps({ mode: 'route', origin: leg.from.location, seed: 1, startMs: T0, now: () => now });
    const got: Fix[] = [];
    mock.onFix((f) => got.push(f));
    mock.pump(now, walkCtx);
    expect(got).toHaveLength(0); // stopped
    await mock.start({ accuracy: 'medium', intervalMs: 5000, distanceFilterM: 10 });
    for (let i = 0; i < 20; i++) {
      now = T0 + i * 1000;
      mock.pump(now, walkCtx);
    }
    expect(got).toHaveLength(4);
  });
});

describe('mock GPS slice 5 options', () => {
  it('offrouteHold keeps the excursion 40 m off for that many metres (default 40 m)', () => {
    const offFor = (extra: Partial<ConstructorParameters<typeof MockGps>[0]>) =>
      (collect(3, { offrouteM: 20, ...extra }, walkCtx, 300) as Fix[]).filter((f) => nearestOnLine(geom, geom.proj.toXY({ lat: f.latitude, lon: f.longitude })).d > 30).length;
    const short = offFor({});
    const long = offFor({ offrouteHoldM: 200 });
    expect(short).toBeLessThan(45); // ~40 m hold (+ ramps) at 1.4 m/s
    expect(long).toBeGreaterThan(130); // ~200 m hold
  });

  it('offroute applies once, on the first walk context only (a rerouted leg is walked straight)', () => {
    let now = T0;
    const mock = new MockGps({ mode: 'route', origin: leg.from.location, seed: 3, startMs: T0, now: () => now, offrouteM: 50 });
    const first = (t: number) => {
      now = T0 + t * 1000;
      return mock.fixAt(now, walkCtx)!;
    };
    const p = first(55); // 77 m walked: inside the 40 m hold
    expect(nearestOnLine(geom, geom.proj.toXY({ lat: p.latitude, lon: p.longitude })).d).toBeGreaterThan(30);
    const second: LocationContext = { ...walkCtx, since: T0 + 60_000, key: 'walk:0:rerouted' };
    now = T0 + 120_000; // 84 m into the second context: would be inside the excursion
    const q = mock.fixAt(now, second)!;
    expect(nearestOnLine(geom, geom.proj.toXY({ lat: q.latitude, lon: q.longitude })).d).toBeLessThan(7.5);
  });

  it('reverse turns the walker around after N metres with the course flipped', () => {
    const fixes = collect(3, { reverseM: 40 }, walkCtx, 60) as Fix[];
    const along = (f: Fix) => nearestOnLine(geom, geom.proj.toXY({ lat: f.latitude, lon: f.longitude })).s;
    expect(along(fixes[28])).toBeGreaterThan(30); // 39 m
    expect(along(fixes[50])).toBeLessThan(along(fixes[28]) - 15); // 40 − (70 − 40) = 10 m
    const fwd = fixes[10].heading!;
    const back = fixes[45].heading!;
    expect(Math.abs((((back - fwd) % 360) + 360) % 360 - 180)).toBeLessThan(30);
  });
});
