// runtime/lifecycle.ts (architecture §8, monorepo docs/background-lifecycle.md): FOREGROUND hints
// never tear down, SYSTEM_EXIT / ABNORMAL_EXIT save synchronously and stop, the 10 s location
// watchdog with back-off (never where silence is the underground signal), keep-alive only while a
// journey exists.
import { beforeAll, describe, expect, it } from 'vitest';
import { FixtureData, loadScenario } from '../../../src/dev/fixture-client';
import { replayScenario, type ReplayResult } from '../../../src/dev/scenario-runner';
import { DEFAULT_CONFIG as CFG } from '../../../src/engine/config';
import { haversineM } from '../../../src/engine/geo';
import { entrancePoint, initialState } from '../../../src/engine/journey';
import type { JourneyState } from '../../../src/engine/types';
import { expectsFixes, Lifecycle, WATCHDOG_MAX_BACKOFF_S, WATCHDOG_S, WATCHDOG_SETTLE_S } from '../../../src/runtime/lifecycle';

let data: FixtureData;
const cache = new Map<string, ReplayResult>();
beforeAll(async () => {
  data = new FixtureData(await loadScenario('espanya-sagrada'));
});
function at(id: string): ReplayResult {
  let r = cache.get(id);
  if (!r) {
    r = replayScenario(data, id);
    cache.set(id, r);
  }
  return r;
}

function setup(state: JourneyState, rearmOk = true) {
  let current = state;
  let real = 0;
  let clock = 0;
  const calls: string[] = [];
  const logs: string[] = [];
  const lc = new Lifecycle({
    getState: () => current,
    flush: (reason) => {
      calls.push(`flush:${reason}`);
      return current.name !== 'IDLE';
    },
    rearmLocation: async () => {
      calls.push('rearm');
      return rearmOk;
    },
    now: () => clock,
    requestRender: () => calls.push('render'),
    shutdown: () => calls.push('shutdown'),
    keepAlive: { activate: () => calls.push('ka:on'), deactivate: () => calls.push('ka:off') },
    log: (l) => logs.push(l),
    warn: (l) => logs.push(`warn ${l}`),
    realNow: () => real,
  });
  return {
    lc,
    calls,
    /** The calls without keep-alive (ticks turn it on). */
    acts: () => calls.filter((c) => !c.startsWith('ka:')),
    logs,
    set(s: JourneyState) {
      current = s;
    },
    real(ms: number) {
      real = ms;
    },
    clock(ms: number) {
      clock = ms;
    },
  };
}

describe('FOREGROUND hints (J9)', () => {
  it('EXIT saves synchronously and tears nothing down; ENTER right after (menu) does nothing else', () => {
    const t = setup(at('onboard-l5').state);
    t.lc.foregroundExit();
    t.real(800);
    t.lc.foregroundEnter();
    expect(t.calls).toEqual(['flush:foregroundExit']);
    expect(t.logs).toEqual(['lifecycle hint=foregroundExit saved=1', 'lifecycle hint=foregroundEnter awayS=1 rearm=0']);
  });

  it('ENTER without a preceding EXIT (the menu opening) is only logged', () => {
    const t = setup(at('walk-start').state);
    t.lc.foregroundEnter();
    expect(t.calls).toEqual([]);
  });

  it('a long time between EXIT and ENTER alone does nothing (menu close, then the next menu open)', () => {
    const t = setup(at('walk-start').state);
    t.lc.onTick(0);
    t.lc.onFix(0);
    t.lc.foregroundExit();
    t.real(CFG.SUSPEND_GAP_S * 1000 + 5000);
    t.clock(5000);
    t.lc.foregroundEnter();
    expect(t.acts()).toEqual(['flush:foregroundExit']);
    expect(t.logs).toContain('lifecycle hint=foregroundEnter awayS=15 rearm=0');
  });

  it('ENTER with a dead stream (journey expects fixes, none for WATCHDOG_S): re-arm now and ask for a frame', () => {
    const t = setup(at('walk-start').state);
    t.lc.onTick(0);
    t.clock(WATCHDOG_S * 1000 - 1000);
    t.lc.foregroundEnter();
    expect(t.acts()).toEqual([]);
    t.clock(WATCHDOG_S * 1000 + 500);
    t.lc.foregroundEnter();
    expect(t.acts()).toEqual(['rearm', 'render']);
    // The watchdog does not restart it again right after: the ENTER restart counts in the back-off.
    t.lc.onTick(WATCHDOG_S * 1000 + 1000);
    expect(t.calls.filter((c) => c === 'rearm')).toHaveLength(1);
    expect(t.lc.watchdogRestarts).toBe(1);
    // Another ENTER 10 s later (menu reopened, user still standing): the back-off (20 s) is not due.
    t.clock(WATCHDOG_S * 2000 + 600);
    t.lc.foregroundEnter();
    expect(t.calls.filter((c) => c === 'rearm')).toHaveLength(1);
  });

  it('…never underground or without a journey', () => {
    for (const s of [initialState(0), at('onboard-l3').state]) {
      const t = setup(s);
      t.lc.onTick(0);
      t.clock(120_000);
      t.lc.foregroundEnter();
      expect(t.acts()).toEqual([]);
    }
  });
});

describe('SYSTEM_EXIT / ABNORMAL_EXIT', () => {
  it('saves synchronously, keep-alive off, stops everything; once only', () => {
    const t = setup(at('onboard-l5').state);
    t.lc.onState(at('onboard-l5').state);
    t.lc.systemExit();
    t.lc.systemExit(true);
    expect(t.calls).toEqual(['ka:on', 'flush:systemExit', 'ka:off', 'shutdown']);
    expect(t.logs).toContain('lifecycle exit=system saved=1');
    expect(t.lc.hasExited).toBe(true);
    // Nothing after the exit.
    t.lc.foregroundExit();
    t.lc.onTick(1);
    expect(t.calls).toHaveLength(4);
  });

  it('ABNORMAL_EXIT is logged as such', () => {
    const t = setup(at('onboard-l5').state);
    t.lc.systemExit(true);
    expect(t.calls[0]).toBe('flush:abnormalExit');
    expect(t.logs).toContain('lifecycle exit=abnormal saved=1');
  });
});

describe('keep-alive', () => {
  it('on while a journey exists (active or PAUSED), off otherwise; never twice in a row', () => {
    const r = at('walk-start');
    const t = setup(initialState(0));
    t.lc.onState(initialState(0));
    expect(t.calls).toEqual([]);
    t.lc.onState(r.state);
    t.lc.onState(r.state);
    t.lc.onState({ ...r.state, name: 'PAUSED', paused: { from: 'WALK', since: 0, cold: true } });
    expect(t.calls).toEqual(['ka:on']);
    expect(t.lc.keepAliveActive).toBe(true);
    t.lc.onState({ ...r.state, name: 'ARRIVED' });
    t.lc.onState(initialState(0));
    expect(t.calls).toEqual(['ka:on', 'ka:off']);
    expect(t.logs).toEqual(['keep-alive=1', 'keep-alive=0']);
  });

  it('a keep-alive that throws is reported, never thrown', () => {
    const logs: string[] = [];
    const lc = new Lifecycle({
      getState: () => at('walk-start').state,
      flush: () => true,
      rearmLocation: async () => true,
      now: () => 0,
      requestRender: () => {},
      shutdown: () => {},
      keepAlive: { activate: () => { throw new Error('AudioContext blocked'); }, deactivate: () => {} },
      log: (l) => logs.push(l),
      warn: (l) => logs.push(`warn ${l}`),
    });
    expect(() => lc.onState(at('walk-start').state)).not.toThrow();
    expect(logs).toContain('warn keep-alive activate failed (AudioContext blocked)');
  });
});

describe('location watchdog', () => {
  it('only where fixes are expected: WALK, AT_STATION away from the door; never underground or near the door', () => {
    expect(expectsFixes(at('walk-start').state)).toBe(true);
    for (const id of ['platform-l3', 'onboard-l3', 'transfer', 'exit']) expect(expectsFixes(at(id).state), id).toBe(false);
    const approach = at('approach').state;
    const door = entrancePoint(approach)!;
    const lg = approach.gps.lastGood!;
    expect(expectsFixes(approach)).toBe(haversineM(lg, door) > CFG.UNDERGROUND_RADIUS_M);
    const atDoor: JourneyState = { ...approach, gps: { ...approach.gps, lastGood: { ...lg, lat: door.lat, lon: door.lon } } };
    expect(expectsFixes(atDoor)).toBe(false);
    expect(expectsFixes(initialState(0))).toBe(false);
  });

  it('no fix for 10 s in WALK → one restart; then 20 s, 40 s… (capped); a fix resets it', () => {
    const t = setup(at('walk-start').state);
    const t0 = 1_000_000;
    for (let s = 0; s <= WATCHDOG_S; s++) t.lc.onTick(t0 + s * 1000);
    expect(t.calls.filter((c) => c === 'rearm')).toHaveLength(1);
    expect(t.logs).toContain('location watchdog restart n=1 state=WALK quietS=10');
    // Next one 20 s after the first restart, not before.
    for (let s = WATCHDOG_S + 1; s < WATCHDOG_S + 20; s++) t.lc.onTick(t0 + s * 1000);
    expect(t.calls.filter((c) => c === 'rearm')).toHaveLength(1);
    t.lc.onTick(t0 + (WATCHDOG_S + 20) * 1000);
    expect(t.calls.filter((c) => c === 'rearm')).toHaveLength(2);
    expect(t.lc.watchdogRestarts).toBe(2);
    // A fix the settle time after the restart: the stream lives, the back-off resets; silence
    // counts again from that fix.
    t.lc.onFix(t0 + (30 + WATCHDOG_SETTLE_S) * 1000);
    expect(t.lc.watchdogRestarts).toBe(0);
    for (let s = 36; s < 45; s++) t.lc.onTick(t0 + s * 1000);
    expect(t.calls.filter((c) => c === 'rearm')).toHaveLength(2);
    t.lc.onTick(t0 + 45_000);
    expect(t.calls.filter((c) => c === 'rearm')).toHaveLength(3);
  });

  it('stationary WALK (5 m filter: silence is legitimate): each restart answered by one fix still backs off', () => {
    const t = setup(at('walk-start').state);
    const restartsAt: number[] = [];
    let sent = 0;
    for (let s = 0; s <= 400; s++) {
      const now = s * 1000;
      t.lc.onTick(now);
      const n = t.calls.filter((c) => c === 'rearm').length;
      if (n > sent) {
        sent = n;
        restartsAt.push(s);
        // The restarted stream answers at once with one fix, then the 5 m filter keeps it silent.
        t.lc.onFix(now + 500);
      }
    }
    // 10, +20, +40, +80, +120, +120 (from each answer's fix, 0.5 s later): not every 10 s.
    expect(restartsAt).toEqual([10, 31, 72, 153, 274, 395]);
    expect(t.lc.watchdogRestarts).toBe(6);
    // The stream proves alive (a fix well after the restart): the back-off resets.
    t.lc.onFix(400_000);
    expect(t.lc.watchdogRestarts).toBe(0);
  });

  it('a failed restart is reported (the source refused the start)', async () => {
    const t = setup(at('walk-start').state, false);
    for (let s = 0; s <= WATCHDOG_S; s++) t.lc.onTick(s * 1000);
    await Promise.resolve();
    await Promise.resolve();
    expect(t.logs).toContain('warn location watchdog: stream not restarted');
  });

  it('the back-off is capped at WATCHDOG_MAX_BACKOFF_S', () => {
    const t = setup(at('walk-start').state);
    const t0 = 0;
    for (let s = 0; s <= 1200; s++) t.lc.onTick(t0 + s * 1000);
    const restarts = t.logs.filter((l) => l.startsWith('location watchdog restart')).length;
    // 10, +20, +40, +80, +120, +120, … within 1200 s.
    expect(restarts).toBe(4 + Math.floor((1200 - 150) / WATCHDOG_MAX_BACKOFF_S));
  });

  it('never restarts while underground (WAITING / ON_BOARD / TRANSFER) or surfacing (EXITING)', () => {
    for (const id of ['platform-l3', 'onboard-l3', 'transfer', 'exit']) {
      const t = setup(at(id).state);
      for (let s = 0; s < 120; s++) t.lc.onTick(s * 1000);
      expect(t.calls.filter((c) => c === 'rearm'), id).toHaveLength(0);
    }
  });

  it('the silence counts from when fixes became expected (not from boot)', () => {
    const t = setup(initialState(0));
    for (let s = 0; s < 60; s++) t.lc.onTick(s * 1000);
    t.set(at('walk-start').state);
    for (let s = 60; s < 69; s++) t.lc.onTick(s * 1000);
    expect(t.calls.filter((c) => c === 'rearm')).toHaveLength(0);
    t.lc.onTick(70_000);
    expect(t.calls.filter((c) => c === 'rearm')).toHaveLength(1);
  });
});
