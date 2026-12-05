// Heading strategy (testing §2.8 Heading; navigation-engine §6.1).
import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG as CFG } from '../../../src/engine/config';
import { activeHeading, circularEma, headingAfterTick, headingFromCompass, headingFromFix } from '../../../src/engine/heading';
import type { AcceptedFix, HeadingState } from '../../../src/engine/types';
import { at, T0 } from './helpers';
import { walker, walkEast, walking } from './walk-helpers';

const S = 1000;

function fixAt(t: number, east: number, extra: Partial<AcceptedFix> = {}): AcceptedFix {
  return { ...at(east, 0), accuracyM: 8, at: T0 + t * S, quality: 'good', ...extra };
}

/** Feeds one fix per second walking east at `speed` with `heading` (undefined = none). */
function feed(h: HeadingState | undefined, from: number, to: number, speed: number | undefined, heading: number | undefined): HeadingState {
  let s = h;
  for (let t = from; t <= to; t++) {
    const f = fixAt(t, t * (speed ?? 1.4), { ...(speed !== undefined ? { speed } : {}), ...(heading !== undefined ? { heading } : {}) });
    s = headingFromFix(s, f, at(t * (speed ?? 1.4), 0), speed, CFG);
  }
  return s as HeadingState;
}

describe('§6.1 source selection', () => {
  it('speed ≥ 1 m/s with a course → GPS (after the 3 s switch hold)', () => {
    let h = feed(undefined, 0, 2, 1.4, 90);
    expect(h.source).toBe('none');
    h = feed(h, 3, 3, 1.4, 90);
    expect(h.source).toBe('gps');
    expect(activeHeading(h)).toBeCloseTo(90, 5);
  });

  it('slow (< 1 m/s) with the compass enabled and fresh → compass; neither → none (north-up)', () => {
    let h = feed(undefined, 0, 1, 0.4, 90);
    for (let t = 2; t <= 6; t++) h = headingFromCompass(h, 200, 10, T0 + t * S, CFG);
    expect(h.source).toBe('compass');
    expect(activeHeading(h)).toBeCloseTo(200, 3);
    // The compass goes quiet: stale after 2 s, none after the 3 s hold.
    h = headingAfterTick(h, T0 + 9 * S, CFG)!;
    h = headingAfterTick(h, T0 + 12 * S, CFG)!;
    expect(h.source).toBe('none');
    expect(activeHeading(h)).toBeUndefined();
  });

  it('a compass reporting accuracy > 25° is not used', () => {
    let h: HeadingState | undefined;
    for (let t = 0; t <= 5; t++) h = headingFromCompass(h, 120, 40, T0 + t * S, CFG);
    expect(h!.source).toBe('none');
  });

  it('heading missing at speed → bearing between smoothed positions ≥ 8 m apart', () => {
    const h = feed(undefined, 0, 12, 1.4, undefined);
    expect(h.source).toBe('gps');
    expect(h.gpsDeg).toBeCloseTo(90, 0);
  });

  it('no flapping around 1 m/s: enters at 1.0, leaves only below 0.7', () => {
    let h = feed(undefined, 0, 4, 1.2, 90);
    expect(h.source).toBe('gps');
    for (const [t, v] of [[5, 0.9], [6, 0.8], [7, 1.05], [8, 0.75], [9, 0.95]] as const) {
      h = headingFromFix(h, fixAt(t, t, { speed: v, heading: 90 }), at(t, 0), v, CFG);
      expect(h.source).toBe('gps');
    }
    for (let t = 10; t <= 14; t++) h = headingFromFix(h, fixAt(t, 10, { speed: 0.3 }), at(10, 0), 0.3, CFG);
    expect(h.gpsMoving).toBe(false);
    expect(h.source).toBe('none');
  });

  it('a single course jump > 90° is ignored; a second agreeing fix is accepted', () => {
    let h = feed(undefined, 0, 4, 1.4, 90);
    h = headingFromFix(h, fixAt(5, 7, { speed: 1.4, heading: 270 }), at(7, 0), 1.4, CFG);
    expect(h.gpsDeg).toBeCloseTo(90, 3);
    expect(h.course?.deg).toBe(270); // the raw course is still available for the wrong-way rule
    h = headingFromFix(h, fixAt(6, 5.6, { speed: 1.4, heading: 268 }), at(5.6, 0), 1.4, CFG);
    expect(h.gpsDeg).toBeCloseTo(268, 3);
  });

  it('circular EMA wraps through north', () => {
    expect(circularEma(350, 10, 0.5)).toBeCloseTo(0, 5);
    expect(circularEma(undefined, -30, 0.3)).toBe(330);
  });
});

describe('heading in the engine and the view', () => {
  it('walking fixes make the GPS course the labelled source; `heading=off` fixes derive it', () => {
    const w = walker(walking());
    walkEast(w, 0, 20);
    expect(w.state.heading?.source).toBe('gps');
    const off = walker(walking());
    for (let x = 0; x <= 30; x += 1.4) off.fixAt(x, 0, { heading: undefined });
    expect(off.state.heading?.source).toBe('gps');
    expect(off.state.heading?.deg).toBeCloseTo(90, 0);
  });

  it('a compass event outside a journey is ignored', async () => {
    const { initialState, step } = await import('../../../src/engine/journey');
    expect(step(initialState(T0), { type: 'compass', now: T0, headingDeg: 10 }).ignored).toBeTruthy();
  });
});
