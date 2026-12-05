// Image health and recovery probes (hud-design §13): 3 failures → text-only; probes only when
// allowed, back-off 60 s → 2 → 4 → 8 → 10 min; probe success → images; stragglers ignored;
// probe timeout; dev ignore / forcedOff.
import { describe, expect, it } from 'vitest';
import { ImageHealth, PROBE_FIRST_MS, PROBE_MAX_MS, PROBE_TIMEOUT_MS } from '../../../src/glasses/image-health';

function setup(options: ConstructorParameters<typeof ImageHealth>[0] = {}) {
  const logs: string[] = [];
  const changes: boolean[] = [];
  const h = new ImageHealth({ log: (l) => logs.push(l), onChange: (c) => changes.push(c), ...options });
  return { h, logs, changes };
}

function fail3(h: ImageHealth, now = 0): void {
  for (let i = 0; i < 3; i++) h.record(false, now);
}

describe('ImageHealth', () => {
  it('goes text-only after 3 consecutive failures; a success resets the count', () => {
    const { h, changes, logs } = setup();
    h.record(false, 0);
    h.record(false, 0);
    h.record(true, 0);
    h.record(false, 0);
    h.record(false, 0);
    expect(h.textOnly(0)).toBe(false);
    h.record(false, 0);
    expect(h.textOnly(0)).toBe(true);
    expect(changes).toEqual([false]);
    expect(logs).toContain('image channel healthy=false');
    expect(logs).toContain('image probe inS=60');
  });

  it('probes only when due and allowed; success restores images', () => {
    const { h, changes } = setup();
    fail3(h, 1_000);
    expect(h.probeInMs(1_000)).toBe(PROBE_FIRST_MS);
    expect(h.maybeProbe(true, 1_000 + PROBE_FIRST_MS - 1)).toBe(false);
    expect(h.maybeProbe(false, 1_000 + PROBE_FIRST_MS)).toBe(false); // S5 or an alert up
    expect(h.maybeProbe(true, 1_000 + PROBE_FIRST_MS)).toBe(true);
    expect(h.textOnly(1_000 + PROBE_FIRST_MS)).toBe(false); // image layout for the probe
    h.record(true, 1_000 + PROBE_FIRST_MS + 50);
    expect(h.state.name).toBe('healthy');
    expect(changes).toEqual([false, true]);
  });

  it('doubles the wait after each failed probe, up to 10 min', () => {
    const { h, logs } = setup();
    fail3(h);
    let now = 0;
    const waits: number[] = [];
    for (let i = 0; i < 6; i++) {
      now += h.probeInMs(now)!;
      expect(h.maybeProbe(true, now)).toBe(true);
      h.record(false, now + 10);
      now += 10;
      waits.push(h.probeInMs(now)!);
    }
    expect(waits).toEqual([120_000, 240_000, 480_000, PROBE_MAX_MS, PROBE_MAX_MS, PROBE_MAX_MS]);
    expect(logs).toContain('image probe failed nextInS=120');
  });

  it('ignores straggler results while unhealthy: only a probe decides', () => {
    const { h } = setup();
    fail3(h);
    h.record(true, 10);
    expect(h.textOnly(10)).toBe(true);
  });

  it('a probe with no result (page changed) times out back to unhealthy, same wait', () => {
    const { h, logs } = setup({ firstProbeMs: 5_000 });
    fail3(h);
    expect(h.maybeProbe(true, 5_000)).toBe(true);
    expect(h.textOnly(5_000 + PROBE_TIMEOUT_MS + 1)).toBe(true);
    expect(logs).toContain('image probe timeout');
    expect(h.probeInMs(5_000 + PROBE_TIMEOUT_MS + 1)).toBe(5_000);
  });

  it('dev: ignore never leaves healthy; forcedOff is text-only with no probes', () => {
    const ignore = setup({ ignore: true });
    fail3(ignore.h);
    expect(ignore.h.textOnly(0)).toBe(false);
    expect(ignore.changes).toEqual([]);
    const off = setup({ forcedOff: true });
    expect(off.h.textOnly(0)).toBe(true);
    expect(off.h.maybeProbe(true, 1e9)).toBe(false);
    off.h.record(true, 0);
    expect(off.h.textOnly(0)).toBe(true);
  });

  it('suspect (cancelled exit dialog): text-only at once, probe due on the next S4/S6, a failed one waits the first wait', () => {
    const { h, logs, changes } = setup();
    h.suspect(5_000);
    expect(h.textOnly(5_000)).toBe(true);
    expect(changes).toEqual([false]);
    expect(logs).toContain('image channel healthy=false reason=suspect');
    expect(h.probeInMs(5_000)).toBe(0);
    expect(h.maybeProbe(false, 5_000)).toBe(false); // S1 / an alert: no probe
    expect(h.maybeProbe(true, 5_100)).toBe(true);
    h.record(false, 5_200);
    expect(h.probeInMs(5_200)).toBe(PROBE_FIRST_MS);
    expect(h.maybeProbe(true, 5_200 + PROBE_FIRST_MS)).toBe(true);
    h.record(true, 5_300 + PROBE_FIRST_MS);
    expect(h.state.name).toBe('healthy');
  });

  it('suspect is a no-op while already text-only, off, or ignored by the dev flag', () => {
    const a = setup();
    fail3(a.h, 0);
    a.h.suspect(1_000);
    expect(a.h.probeInMs(1_000)).toBe(PROBE_FIRST_MS - 1_000);
    const b = setup({ forcedOff: true });
    b.h.suspect(0);
    expect(b.h.state.name).toBe('off');
    const c = setup({ ignore: true });
    c.h.suspect(0);
    expect(c.h.state.name).toBe('healthy');
    expect(c.logs).toContain('image channel suspect (ignored by dev flag)');
  });
});
