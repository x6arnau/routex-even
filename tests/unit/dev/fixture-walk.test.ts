// Dev fixture client /walk (slice 5): a recorded route near both ends, else a synthetic rejoin of
// the served plan's walk leg with that leg's later steps, else a straight line (`derived`).
import { describe, expect, it } from 'vitest';
import { decodePolyline } from '../../../shared/polyline';
import { createFixtureProviders, FixtureData, loadScenario } from '../../../src/dev/fixture-client';
import { decodeGeom, haversineM, nearestOnLine } from '../../../src/engine/geo';

const data = new FixtureData(await loadScenario('espanya-sagrada'));
const NOW = data.startMs;
data.plan(NOW); // the served plan (the rejoin follows its walk legs)

describe('fixture client /walk', () => {
  it('serves the recorded Valhalla route when both ends are within 30 m', () => {
    const r = data.walk({ lat: 41.37785, lon: 2.14585 }, { lat: 41.37505, lon: 2.14895 }, NOW);
    expect(r.source).toBe('valhalla');
    expect(r.data.distanceM).toBeGreaterThan(400);
    expect(r.fetchedAt).toBe(NOW);
  });

  it('rejoins the planned leg 30 m ahead and keeps its later steps (synthetic reroute)', () => {
    const leg = data.set.plan.data[0].legs[0];
    const geom = decodeGeom(leg.geometry);
    const off = geom.proj.toLatLon([geom.xy[1][0] + 40, geom.xy[1][1] + 40]);
    const r = data.walk(off, leg.to.location, NOW);
    const pts = decodePolyline(r.data.geometry, 6);
    expect(haversineM(pts[0], off)).toBeLessThan(0.5);
    expect(haversineM(pts[pts.length - 1], leg.to.location)).toBeLessThan(6);
    expect(nearestOnLine(geom, geom.proj.toXY(pts[1])).d).toBeLessThan(0.5);
    expect(r.data.steps[0].type).toBe('depart');
    expect(r.data.steps.some((s) => !!s.street)).toBe(true);
    expect(r.data.steps.every((s) => (s.geometryIndex ?? 0) < pts.length)).toBe(true);
  });

  it('falls back to a straight line marked derived; the provider honours fail=walk', async () => {
    const r = data.walk({ lat: 41.42, lon: 2.18 }, { lat: 41.421, lon: 2.181 }, NOW);
    expect(r.source).toBe('derived');
    expect(r.data.steps.map((s) => s.type)).toEqual(['depart', 'arrive']);
    const failing = createFixtureProviders(data, { now: () => NOW, fail: { route: 'walk', code: 'UPSTREAM_ERROR' } });
    await expect(failing.walk.walk({ lat: 41.42, lon: 2.18 }, { lat: 41.421, lon: 2.181 })).rejects.toMatchObject({ code: 'UPSTREAM_ERROR' });
  });
});
