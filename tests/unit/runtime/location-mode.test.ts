// runtime/location-mode.ts: engine mode → LocationSource calls, serialized. A rearm whose stop is
// still pending never starts a stream that a later apply / dispose no longer wants, and it reports
// the real outcome of the restart.
import { describe, expect, it } from 'vitest';
import type { Fix } from '../../../src/engine/types';
import type { LocationSource, LocationStartOptions } from '../../../src/location/types';
import { HIGH, LocationModeController, STATION } from '../../../src/runtime/location-mode';

/** A source whose stop / start resolve only when the test releases them. */
function slowSource(startResult = true) {
  const calls: string[] = [];
  const pending: Array<() => void> = [];
  const hold = <T>(value: T) =>
    new Promise<T>((resolve) => {
      pending.push(() => resolve(value));
    });
  const source: LocationSource = {
    name: 'slow',
    start: (options: LocationStartOptions) => {
      calls.push(`start:${options === HIGH ? 'high' : options === STATION ? 'station' : 'medium'}`);
      return hold(startResult);
    },
    stop: () => {
      calls.push('stop');
      return hold(undefined);
    },
    once: async () => {
      calls.push('once');
      return null as Fix | null;
    },
    onFix: () => () => {},
  };
  /** Lets every queued call run to completion. */
  async function drain(): Promise<void> {
    for (let i = 0; i < 50; i++) {
      await Promise.resolve();
      const next = pending.shift();
      if (next) next();
    }
  }
  /** Runs microtasks until the source has been called `n` times (without releasing anything). */
  async function calledTimes(n: number): Promise<void> {
    for (let i = 0; i < 50 && calls.length < n; i++) await Promise.resolve();
    if (calls.length < n) throw new Error(`only ${calls.length} calls`);
  }
  return { source, calls, drain, calledTimes };
}

describe('LocationModeController', () => {
  it('rearm resolves the result of the restart: false when the source refuses the start', async () => {
    const refused = slowSource(false);
    const c = new LocationModeController(refused.source, () => {});
    void c.apply('high');
    await refused.drain();
    const r = c.rearm();
    await refused.drain();
    await expect(r).resolves.toBe(false);
    expect(refused.calls).toEqual(['start:high', 'stop', 'start:high']);

    const ok = slowSource(true);
    const c2 = new LocationModeController(ok.source, () => {});
    void c2.apply('high');
    await ok.drain();
    const r2 = c2.rearm();
    await ok.drain();
    await expect(r2).resolves.toBe(true);
  });

  it('rearm without a stream mode does nothing', async () => {
    const t = slowSource();
    const c = new LocationModeController(t.source, () => {});
    await expect(c.rearm()).resolves.toBe(false);
    void c.apply('off');
    await t.drain();
    const r = c.rearm();
    await t.drain();
    await expect(r).resolves.toBe(false);
    expect(t.calls).toEqual(['stop']);
  });

  it('End route (off) while a rearm waits on its stop: the stream is not started again', async () => {
    const t = slowSource();
    const c = new LocationModeController(t.source, () => {});
    void c.apply('high');
    await t.drain();
    const r = c.rearm();
    await t.calledTimes(2); // the rearm's stop is pending
    void c.apply('off');
    await t.drain();
    await expect(r).resolves.toBe(false);
    // start (apply high), stop (rearm), stop (apply off): no start after the rearm's stop.
    expect(t.calls).toEqual(['start:high', 'stop', 'stop']);
    expect(c.current).toBe('off');
  });

  it('a mode change during a rearm wins (AT_STATION keeps distanceFilter 0)', async () => {
    const t = slowSource();
    const c = new LocationModeController(t.source, () => {});
    void c.apply('high');
    await t.drain();
    const r = c.rearm();
    await t.calledTimes(2);
    void c.apply('station');
    await t.drain();
    await expect(r).resolves.toBe(false);
    expect(t.calls).toEqual(['start:high', 'stop', 'start:station']);
  });

  it('dispose (SYSTEM_EXIT) during a rearm: stopped last, and later calls are no-ops', async () => {
    const t = slowSource();
    const c = new LocationModeController(t.source, () => {});
    void c.apply('high');
    await t.drain();
    const r = c.rearm();
    await t.calledTimes(2);
    void c.dispose();
    void c.apply('medium');
    const late = c.rearm();
    await t.drain();
    await expect(r).resolves.toBe(false);
    await expect(late).resolves.toBe(false);
    expect(t.calls).toEqual(['start:high', 'stop', 'stop']);
    expect(t.calls[t.calls.length - 1]).toBe('stop');
  });

  it('a one-shot answer after dispose is dropped', async () => {
    const t = slowSource();
    const got: Array<Fix | null> = [];
    const c = new LocationModeController(t.source, (fix) => got.push(fix));
    void c.apply('oneShot');
    await t.drain();
    expect(got).toEqual([null]);
    const t2 = slowSource();
    const got2: Array<Fix | null> = [];
    const c2 = new LocationModeController(t2.source, (fix) => got2.push(fix));
    void c2.apply('oneShot');
    void c2.dispose();
    await t2.drain();
    expect(got2).toEqual([]);
  });
});
