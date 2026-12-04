// Ticker (navigation-engine §17): one tick per elapsed clock second on the second boundary,
// whatever the timer jitter or clock speed; catch-up capped; suspension gaps reported.
import { describe, expect, it } from 'vitest';
import { FakeClock } from '../../../src/dev/fake-clock';
import { Ticker } from '../../../src/runtime/ticker';

function harness(speed: number, start = 1_000_000) {
  let real = 0;
  const clock = new FakeClock(start, speed, () => real);
  const ticks: number[] = [];
  const gaps: number[] = [];
  const ticker = new Ticker(
    clock,
    { tick: (now) => ticks.push(now), resumeGap: (_now, gap) => gaps.push(gap) },
    { realNow: () => real, setInterval: () => 1, clearInterval: () => {} },
  );
  ticker.start();
  return {
    ticks,
    gaps,
    advance(ms: number) {
      real += ms;
      return ticker.wake();
    },
  };
}

describe('ticker', () => {
  it('emits exactly one tick per fake second regardless of wake jitter', () => {
    const a = harness(10);
    for (const ms of [250, 260, 240, 900, 30, 250, 1320]) a.advance(ms);
    const b = harness(10);
    for (let i = 0; i < 13; i++) b.advance(250);
    // 3250 ms real × 10 = 32.5 fake s either way: 32 ticks at the same instants.
    expect(a.ticks).toHaveLength(32);
    expect(b.ticks).toEqual(a.ticks);
    expect(a.ticks.every((t, i) => t === 1_001_000 + i * 1000)).toBe(true);
  });

  it('never ticks while frozen (speed 0)', () => {
    const h = harness(0);
    for (let i = 0; i < 10; i++) h.advance(250);
    expect(h.ticks).toHaveLength(0);
  });

  it('caps the catch-up and reports a suspension gap', () => {
    const h = harness(1);
    h.advance(250);
    const emitted = h.advance(15 * 60_000);
    expect(emitted).toBe(600);
    expect(h.gaps).toHaveLength(1);
    const before = h.ticks.length;
    h.advance(1000);
    expect(h.ticks.length - before).toBe(1); // skipped ahead, back to one per second
  });
});

describe('fake clock', () => {
  it('advances × speed, freezes at 0 and jumps', () => {
    let real = 0;
    const clock = new FakeClock(5000, 4, () => real);
    real = 1000;
    expect(clock.now()).toBe(9000);
    clock.setSpeed(0);
    real = 5000;
    expect(clock.now()).toBe(9000);
    clock.set(100);
    expect(clock.now()).toBe(100);
  });
});
