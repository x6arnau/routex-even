// Redraw thresholds (hud-design S4 / §12): moved > 4 px or turned > 6°, and ≥ 3 s since the last
// frame; scene changes; frozen scenes; adaptive cadence; overview tile diffing and send order.
import { describe, expect, it } from 'vitest';
import { minimapIntervalMs, sceneKey, shouldRedraw, type FrameMeta } from '../../../src/map/minimap';
import { BASE_Z, toWorld } from '../../../src/map/mercator';
import { diffTiles, hashBytes, keepsPin, overviewViewport, userTileIndex, type OverviewInput } from '../../../src/map/overview';
import { project } from '../../../src/map/render';
import { FIRST_WALK } from './helpers';

const PREV: FrameMeta = { at: 10_000, world: { x: 1000, y: 1000 }, headingDeg: 90, key: 'k' };
const next = (dx: number, heading: number | undefined = 90, key = 'k', frozen = false) => ({
  world: { x: 1000 + dx, y: 1000 },
  ...(heading !== undefined ? { headingDeg: heading } : {}),
  key,
  frozen,
});

describe('minimap redraw thresholds', () => {
  it('draws the first frame at once', () => {
    expect(shouldRedraw(null, next(0), 0)).toMatchObject({ redraw: true, reason: 'first' });
  });

  it('never redraws within 3 s, whatever changed', () => {
    for (const n of [next(50), next(0, 180), next(0, 90, 'other')]) {
      expect(shouldRedraw(PREV, n, PREV.at + 2_999).redraw).toBe(false);
    }
  });

  it('after 3 s: moved > 4 px or turned > 6° or a scene change', () => {
    const t = PREV.at + 3_000;
    expect(shouldRedraw(PREV, next(4), t)).toMatchObject({ redraw: false, movedPx: 4 });
    expect(shouldRedraw(PREV, next(4.5), t)).toMatchObject({ redraw: true, reason: 'moved' });
    expect(shouldRedraw(PREV, next(0, 96), t)).toMatchObject({ redraw: false, turnedDeg: 6 });
    expect(shouldRedraw(PREV, next(0, 97), t)).toMatchObject({ redraw: true, reason: 'turned' });
    expect(shouldRedraw(PREV, next(0, 90, 'route2'), t)).toMatchObject({ redraw: true, reason: 'scene' });
    // Turning across north: 358° → 3° is 5°.
    expect(shouldRedraw({ ...PREV, headingDeg: 358 }, next(0, 3), t).turnedDeg).toBeCloseTo(5);
  });

  it('stationary: no frames', () => {
    for (let t = PREV.at + 3_000; t < PREV.at + 60_000; t += 1_000) expect(shouldRedraw(PREV, next(1), t).redraw).toBe(false);
  });

  it('frozen (GPS lost): no movement redraws, a scene change still draws once', () => {
    const t = PREV.at + 10_000;
    expect(shouldRedraw(PREV, next(40, 90, 'k', true), t).redraw).toBe(false);
    expect(shouldRedraw(PREV, next(40, 90, 'k|frozen', true), t)).toMatchObject({ redraw: true, reason: 'scene' });
  });

  it('adaptive interval from the median send time', () => {
    expect(minimapIntervalMs(null)).toBe(3_000);
    expect(minimapIntervalMs(200)).toBe(3_000);
    expect(minimapIntervalMs(700)).toBe(6_000);
    expect(minimapIntervalMs(1_600)).toBe(10_000);
  });

  it('scene key changes with heading mode, frozen marker and entrance, not with position', () => {
    const input = { user: FIRST_WALK[0], headingDeg: 10, routeAhead: FIRST_WALK, frozen: false };
    const k = sceneKey(input, 'r');
    expect(sceneKey({ ...input, user: FIRST_WALK[1], headingDeg: 40 }, 'r')).toBe(k);
    expect(sceneKey({ ...input, headingDeg: undefined }, 'r')).not.toBe(k);
    expect(sceneKey({ ...input, frozen: true }, 'r')).not.toBe(k);
    expect(sceneKey({ ...input, entrance: FIRST_WALK[FIRST_WALK.length - 1] }, 'r')).not.toBe(k);
    expect(sceneKey(input, 'r2')).not.toBe(k);
  });
});

describe('overview tile diffing', () => {
  const a = [[1, 2, 3], [4, 5], [6], [7, 8]];
  it('all four on the first frame, then only the changed ones', () => {
    expect(diffTiles(null, a)).toEqual([0, 1, 2, 3]);
    const hashes = a.map(hashBytes);
    expect(diffTiles(hashes, a)).toEqual([]);
    expect(diffTiles(hashes, [a[0], [4, 6], a[2], [9]])).toEqual([1, 3]);
  });

  it('the tile under the user goes first', () => {
    const input: OverviewInput = { user: FIRST_WALK[0], stale: false, legs: [{ mode: 'WALK', points: FIRST_WALK }], destination: FIRST_WALK[FIRST_WALK.length - 1], zoom: 2, credit: 'icgc' };
    // Zoom 2 puts the user at the centre of the quadrant facing the route ahead, never on the
    // corner where all four tiles meet.
    const vp = overviewViewport(input);
    const [x, y] = project(vp.transform, toWorld(input.user!, BASE_Z));
    expect([144, 432]).toContain(Math.round(x));
    expect([62, 186]).toContain(Math.round(y));
    expect(userTileIndex(input, vp)).toBe((y >= 124 ? 2 : 0) + (x >= 288 ? 1 : 0));
    expect(userTileIndex({ ...input, user: undefined }, vp)).toBeNull();
  });

  it('keeps the viewport pinned while the user stays inside the inner box', () => {
    const input: OverviewInput = { user: FIRST_WALK[0], stale: false, legs: [{ mode: 'WALK', points: FIRST_WALK }], destination: FIRST_WALK[FIRST_WALK.length - 1], zoom: 2, credit: 'icgc' };
    const vp = overviewViewport(input);
    const pin = { centre: vp.transform.centre, displayZ: vp.displayZ };
    expect(keepsPin(input, pin)).toBe(true);
    // ~50 m east (~28 px at z16): still inside.
    expect(keepsPin({ ...input, user: { lat: FIRST_WALK[0].lat, lon: FIRST_WALK[0].lon + 0.0006 } }, pin)).toBe(true);
    // ~1 km north: off the canvas → refit.
    expect(keepsPin({ ...input, user: { lat: FIRST_WALK[0].lat + 0.01, lon: FIRST_WALK[0].lon } }, pin)).toBe(false);
  });
});
