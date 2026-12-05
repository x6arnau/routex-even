// Reroute rules (testing §2.3 R1–R6, O5; navigation-engine §2.3 #7–#10, §8.2).
import { describe, expect, it } from 'vitest';
import { encodePolyline } from '../../../shared/polyline';
import type { LatLon, WalkRoute } from '../../../shared/types';
import { DEFAULT_CONFIG as CFG } from '../../../src/engine/config';
import { haversineM } from '../../../src/engine/geo';
import { nextRerouteAt } from '../../../src/engine/offroute';
import type { Effect } from '../../../src/engine/types';
import { at } from './helpers';
import { walker, walkEast, walking, walkToStation, WALK_SPEED, type Walker } from './walk-helpers';

const S = 1000;

/** Walk east to x = 60, then step sideways to `side` m and keep walking until REROUTING (or 30 fixes). */
function goOffRoute(w: Walker, side = 40): void {
  walkEast(w, 0, 60);
  let x = 60;
  for (let i = 1; i <= 30 && w.state.name === 'WALK'; i++) {
    x += WALK_SPEED;
    w.fixAt(x, Math.min(side, i * 5));
  }
}

function walkEffects(effects: readonly Effect[]): Array<Extract<Effect, { type: 'fetchWalk' }>> {
  return effects.filter((e): e is Extract<Effect, { type: 'fetchWalk' }> => e.type === 'fetchWalk');
}

function route(points: LatLon[], durationS = 300): WalkRoute {
  const d = Math.round(points.slice(1).reduce((s, p, i) => s + haversineM(points[i], p), 0));
  return {
    from: points[0],
    to: points[points.length - 1],
    distanceM: d,
    durationS,
    geometry: encodePolyline(points),
    steps: [
      { type: 'depart', distanceM: d, street: 'Carrer C', location: points[0], geometryIndex: 0 },
      { type: 'arrive', distanceM: 0, location: points[points.length - 1], geometryIndex: points.length - 1 },
    ],
  };
}

describe('reroute rate limit (R1–R5)', () => {
  it('R1: off-route held 4 s → REROUTING with one /walk from the smoothed position to the leg target', () => {
    const w = walker(walking());
    goOffRoute(w);
    expect(w.state.name).toBe('REROUTING');
    const fetches = walkEffects(w.effects);
    expect(fetches).toHaveLength(1);
    expect(fetches[0]).toMatchObject({ legIndex: 0, reroute: true });
    expect(haversineM(fetches[0].from, { lat: w.state.smooth!.lat, lon: w.state.smooth!.lon })).toBeLessThan(0.5);
    expect(haversineM(fetches[0].to, at(300, 300))).toBeLessThan(0.5);
    expect(w.alerts.filter((a) => a.kind === 'off_route')).toHaveLength(1);
    expect(w.state.reroute).toMatchObject({ count: 1, failures: 0 });
  });

  it('R2/R3: still off after a failed reroute → no new request before 15 s, a second one at ≥ 15 s', () => {
    const w = walker(walking());
    goOffRoute(w);
    const t0 = w.state.reroute!.lastAt!;
    w.send({ type: 'walkError', now: w.now, requestId: w.state.walkReq!['0'], code: 'UPSTREAM_ERROR' });
    expect(w.state.name).toBe('WALK');
    let x = 100;
    while (w.now < t0 + 14 * S) {
      x += WALK_SPEED;
      w.fixAt(x, 40);
    }
    expect(walkEffects(w.effects)).toHaveLength(1); // R2
    while (w.state.name === 'WALK' && w.now < t0 + 20 * S) {
      x += WALK_SPEED;
      w.fixAt(x, 40);
    }
    expect(w.state.name).toBe('REROUTING'); // R3
    expect(w.state.reroute!.lastAt! - t0).toBeGreaterThanOrEqual(15 * S);
    expect(walkEffects(w.effects)).toHaveLength(2);
  });

  it('R3 on ticks: the cooldown ends between fixes → the tick requests again', () => {
    const w = walker(walking());
    goOffRoute(w);
    const t0 = w.state.reroute!.lastAt!;
    w.send({ type: 'walkError', now: w.now, requestId: w.state.walkReq!['0'], code: 'OFFLINE' });
    w.now = t0 + 15 * S - 1;
    w.tick();
    expect(w.state.name).toBe('WALK');
    w.tick(1);
    expect(w.state.name).toBe('REROUTING');
  });

  it('R4: menu Reroute 5 s after the previous one → allowed; at 3 s → `Rerouting in 2s`, no request', () => {
    const w = walker(walking());
    walkEast(w, 0, 40);
    w.send({ type: 'menu', now: w.now, itemID: 2 });
    expect(w.state.name).toBe('REROUTING');
    expect(w.state.reroute).toMatchObject({ manual: true });
    w.send({ type: 'walkResult', now: w.now + 500, requestId: w.state.walkReq!['0'], legIndex: 0, route: route([at(40, 0), at(300, 0), at(300, 300)]) });
    expect(w.state.name).toBe('WALK');
    const first = w.state.reroute!.lastAt!;
    const early = w.send({ type: 'menu', now: first + 3 * S, itemID: 2 });
    expect(early.alerts).toEqual([expect.objectContaining({ kind: 'reroute_wait', data: { n: 2 } })]);
    expect(w.state.name).toBe('WALK');
    expect(walkEffects(early.effects)).toHaveLength(0);
    const ok = w.send({ type: 'menu', now: first + 5 * S, itemID: 2 });
    expect(w.state.name).toBe('REROUTING');
    expect(walkEffects(ok.effects)).toHaveLength(1);
    // A manual reroute is not an off-route alert.
    expect(w.alerts.some((a) => a.kind === 'off_route')).toBe(false);
  });

  it('R5: a failed reroute keeps the old route, flags `Sin ruta nueva` and backs off 15 → 30 → 60 s', () => {
    const w = walker(walking());
    const geometry = w.state.itinerary!.legs[0].geometry;
    goOffRoute(w);
    const r = w.send({ type: 'walkError', now: w.now, requestId: w.state.walkReq!['0'], code: 'UPSTREAM_TIMEOUT' });
    expect(w.state.name).toBe('WALK');
    expect(w.state.itinerary!.legs[0].geometry).toBe(geometry);
    expect(w.state.reroute!.failedAt).toBe(w.now);
    expect(r.alerts).toEqual([expect.objectContaining({ kind: 'reroute_failed', data: { code: 'UPSTREAM_TIMEOUT' } })]);
    const base = { lastAt: 1_000_000, count: 1 };
    expect(nextRerouteAt({ ...base, failures: 0 }, CFG) - base.lastAt).toBe(15 * S);
    expect(nextRerouteAt({ ...base, failures: 1 }, CFG) - base.lastAt).toBe(15 * S);
    expect(nextRerouteAt({ ...base, failures: 2 }, CFG) - base.lastAt).toBe(30 * S);
    expect(nextRerouteAt({ ...base, failures: 3 }, CFG) - base.lastAt).toBe(60 * S);
    expect(nextRerouteAt({ ...base, failures: 7 }, CFG) - base.lastAt).toBe(60 * S);
  });

  it('#10 timeout: no answer within 8 s → WALK on the old leg; the late answer is dropped', () => {
    const w = walker(walking());
    goOffRoute(w);
    const id = w.state.walkReq!['0'];
    const since = w.state.reroute!.pendingSince!;
    w.now = since + 8 * S;
    w.tick();
    expect(w.state.name).toBe('WALK');
    expect(w.state.reroute).toMatchObject({ failures: 1 });
    expect(w.alerts.some((a) => a.kind === 'reroute_failed' && a.data?.code === 'TIMEOUT')).toBe(true);
    const late = w.send({ type: 'walkResult', now: w.now + 100, requestId: id, legIndex: 0, route: route([at(60, 40), at(300, 300)]) });
    expect(late.ignored).toBeTruthy();
  });
});

describe('reroute result (#9) and cancel (O5)', () => {
  it('#9: the new route replaces the leg, resets snapping / stages / off-route, re-times the leg and persists', () => {
    const w = walker(walking());
    walkEast(w, 0, 230);
    expect(w.state.announced['m:0:1']).toBe('prepare');
    // Off to the south, then the reroute.
    let x = 230;
    for (let i = 1; i <= 20 && w.state.name === 'WALK'; i++) {
      x += 0.5;
      w.fixAt(x, -Math.min(40, i * 5));
    }
    expect(w.state.name).toBe('REROUTING');
    const pos = { lat: w.state.smooth!.lat, lon: w.state.smooth!.lon };
    const r = w.send({ type: 'walkResult', now: w.now + 300, requestId: w.state.walkReq!['0'], legIndex: 0, route: route([pos, at(300, -30), at(300, 300)], 260), source: 'valhalla' });
    expect(w.state.name).toBe('WALK');
    const leg = w.state.itinerary!.legs[0];
    expect(leg.steps!.map((s) => s.type)).toEqual(['depart', 'arrive']);
    expect(leg.start).toBe(w.now + 300);
    expect(leg.end).toBe(w.now + 300 + 260 * S);
    expect(w.state.walk!.progressM).toBeLessThan(5);
    expect(w.state.offRoute).toBeUndefined();
    expect(w.state.announced['m:0:1']).toBeUndefined();
    expect(w.state.legStartedAt).toBe(w.now + 300);
    expect(w.state.reroute).toMatchObject({ failures: 0, count: 1 });
    expect(w.state.reroute!.pendingSince).toBeUndefined();
    expect(w.state.walkReq?.['0']).toBeUndefined();
    expect(r.effects).toContainEqual({ type: 'persist' });
  });

  it('O5: back on route before the answer → WALK on the old leg, the pending answer ignored', () => {
    const w = walker(walking());
    goOffRoute(w);
    const id = w.state.walkReq!['0'];
    let x = 100;
    for (let i = 0; i < 12 && w.state.name === 'REROUTING'; i++) {
      x += WALK_SPEED;
      w.fixAt(x, Math.max(0, 40 - i * 8));
    }
    expect(w.state.name).toBe('WALK');
    expect(w.state.offRoute?.off).toBe(false);
    expect(w.state.walkReq?.['0']).toBeUndefined();
    const late = w.send({ type: 'walkResult', now: w.now + 100, requestId: id, legIndex: 0, route: route([at(60, 40), at(300, 300)]) });
    expect(late.ignored).toBeTruthy();
  });

  it('a manual reroute is not cancelled by being on route', () => {
    const w = walker(walking());
    walkEast(w, 0, 40);
    w.send({ type: 'menu', now: w.now, itemID: 2 });
    walkEast(w, 41.4, 50);
    expect(w.state.name).toBe('REROUTING');
  });
});

describe('R6: reroute on a walk leg to a station', () => {
  it('re-plans the walk to the same entrance, ends with enter_station and keeps the chosen train', () => {
    const it = walkToStation();
    const w = walker(walking(it));
    walkEast(w, 0, 60);
    w.tick(0);
    const train = w.state.target;
    expect(train).toMatchObject({ legIndex: 1 });
    let x = 60;
    for (let i = 1; i <= 20 && w.state.name === 'WALK'; i++) {
      x += WALK_SPEED;
      w.fixAt(x, Math.min(40, i * 5));
    }
    expect(w.state.name).toBe('REROUTING');
    const fetch = walkEffects(w.effects)[0];
    const entrance = it.legs[1].entrance!.location;
    expect(haversineM(fetch.to, entrance)).toBeLessThan(0.5);
    const pos = { lat: w.state.smooth!.lat, lon: w.state.smooth!.lon };
    w.send({ type: 'walkResult', now: w.now + 200, requestId: w.state.walkReq!['0'], legIndex: 0, route: route([pos, at(300, 0), entrance], 400) });
    const steps = w.state.itinerary!.legs[0].steps!;
    expect(steps[steps.length - 1]).toMatchObject({ type: 'enter_station', street: 'Entrada Reina' });
    w.tick(800);
    expect(w.state.target?.at).toBe(train!.at);
    expect(w.state.departure?.legIndex).toBe(1);
  });
});
