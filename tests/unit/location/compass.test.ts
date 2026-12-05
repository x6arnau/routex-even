// Phone compass (F17): headings from iOS webkitCompassHeading or an absolute alpha; relative
// alphas (no north reference) are ignored; permission outcomes.
import { afterEach, describe, expect, it } from 'vitest';
import { compassHeading, requestCompassPermission } from '../../../src/location/compass';

const g = globalThis as { DeviceOrientationEvent?: unknown; window?: unknown };
const saved = { doe: g.DeviceOrientationEvent, win: g.window };
afterEach(() => {
  g.DeviceOrientationEvent = saved.doe;
  g.window = saved.win;
});

describe('compass', () => {
  it('reads iOS webkitCompassHeading (with accuracy), else 360 − alpha for absolute events', () => {
    expect(compassHeading({ alpha: 10, webkitCompassHeading: 370, webkitCompassAccuracy: 15 }, false)).toEqual({ deg: 10, accuracyDeg: 15 });
    expect(compassHeading({ alpha: 90 }, true)).toEqual({ deg: 270 });
    expect(compassHeading({ alpha: 90, absolute: true }, false)).toEqual({ deg: 270 });
    expect(compassHeading({ alpha: 90, absolute: false }, false)).toBeNull();
    expect(compassHeading({ alpha: null }, true)).toBeNull();
    expect(compassHeading({ alpha: 0 }, true)).toEqual({ deg: 0 });
  });

  it('permission: unsupported without the API, granted without a prompt, the prompt result otherwise', async () => {
    g.window = {};
    g.DeviceOrientationEvent = undefined;
    expect(await requestCompassPermission()).toBe('unsupported');
    g.DeviceOrientationEvent = function DeviceOrientationEvent() {};
    expect(await requestCompassPermission()).toBe('granted');
    g.DeviceOrientationEvent = { requestPermission: async () => 'denied' };
    expect(await requestCompassPermission()).toBe('denied');
    g.DeviceOrientationEvent = { requestPermission: async () => Promise.reject(new Error('no gesture')) };
    expect(await requestCompassPermission()).toBe('denied');
  });
});
