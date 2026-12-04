// Real-time matching, target lock, "only just / run" and Next train (navigation-engine §9.3,
// §10, §14; testing §2.5 T1–T7; transitions #19, #19b, #20).
import { describe, expect, it } from 'vitest';
import type { Arrival } from '../../../shared/types';
import { DEFAULT_CONFIG as CFG } from '../../../src/engine/config';
import { departureInputs, legAt, realtimeKey, realtimeStation, step, transferTiming } from '../../../src/engine/journey';
import {
  departureStatus,
  findTrain,
  HYSTERESIS,
  legCandidates,
  matchingArrivals,
  scheduledTrains,
  scheduleHeadwayS,
  nextTrainAfter,
  stepDepartureStatus,
  stopKey,
} from '../../../src/engine/timing';
import type { DepartureStatus, EngineEvent, JourneyState, StepResult } from '../../../src/engine/types';
import { FixtureData, loadScenario } from '../../../src/dev/fixture-client';
import { checkpointView, replayScenario } from '../../../src/dev/scenario-runner';
import { departureBannerMsg, missedBannerMsg } from '../../../src/runtime/app';
import { t } from '../../../src/i18n';

const data = new FixtureData(await loadScenario('espanya-sagrada'));
const S = 1000;

/** §14.1 with a walk ETA in seconds (1.3 m/s) and the default STATION_ACCESS_S. */
function status(walkEtaS: number, departureInS: number, accessS = CFG.STATION_ACCESS_S): DepartureStatus {
  return departureStatus({ departureAt: departureInS * S, now: 0, remainingWalkM: walkEtaS * 1.3, walkSpeedMps: 1.3, stationAccessS: accessS }, CFG);
}

describe('"only just / run" formula (testing §2.5)', () => {
  it('T1 walk 120 s, train in 300 s → ok (slack 90)', () => expect(status(120, 300)).toBe('ok'));
  it('T2 walk 120 s, train in 270 s → ok (slack 60, boundary)', () => expect(status(120, 270)).toBe('ok'));
  it('T3 walk 120 s, train in 269 s → only_just (slack 59)', () => expect(status(120, 269)).toBe('only_just'));
  it('T4 walk 300 s (390 m), train in 240 s → missed (390/2.5 + 90 = 246 > 240)', () => {
    expect(status(300, 240)).toBe('missed');
    expect(status(300, 246)).toBe('run');
  });
  it('run needs ≤ RUN_MAX_DISTANCE_M (600 m)', () => {
    const at = (m: number, dep: number) => departureStatus({ departureAt: dep * S, now: 0, remainingWalkM: m, walkSpeedMps: 1.3, stationAccessS: 90 }, CFG);
    expect(at(590, 330)).toBe('run');
    expect(at(610, 340)).toBe('missed');
  });
  it('T7 TRANSFER: STATION_ACCESS_S is 0', () => {
    expect(status(120, 150, 0)).toBe('only_just');
    expect(status(120, 150)).toBe('missed');
  });

  it('T5 a scheduled departure still gets the banner, marked `~`', () => {
    const m = departureBannerMsg('only_just', { at: 4 * 60 * S, realtime: false }, 0);
    expect(m && t('es', m.key, m.params)).toBe('Vas justo · tren en ~4min');
    const r = departureBannerMsg('run', { at: 2 * 60 * S, realtime: true }, 0, '[L5]');
    expect(r && t('en', r.key, r.params)).toBe('Run to make it · [L5] in 2min');
    expect(departureBannerMsg('ok', { at: 0, realtime: true }, 0)).toBeNull();
  });

  it('T6 nothing after a missed train: banner text only, no "next" part', () => {
    const m = departureBannerMsg('missed', { at: 0, realtime: true }, 0);
    expect(m && t('es', m.key)).toBe('Lo pierdes · sin más trenes conocidos');
  });
});

describe('hysteresis (§14.2)', () => {
  it('the first evaluation applies at once', () => {
    expect(stepDepartureStatus(undefined, 1, 'run', 0)).toEqual({ legIndex: 1, status: 'run' });
  });

  it('a worse status applies after 2 consecutive evaluations', () => {
    let d = stepDepartureStatus(undefined, 1, 'ok', 0);
    d = stepDepartureStatus(d, 1, 'only_just', 1 * S);
    expect(d.status).toBe('ok');
    d = stepDepartureStatus(d, 1, 'only_just', 2 * S);
    expect(d.status).toBe('only_just');
    expect(HYSTERESIS.worseEvaluations).toBe(2);
  });

  it('a better status applies after it held for 5 s; a flap resets the wait', () => {
    let d = stepDepartureStatus(undefined, 1, 'run', 0);
    d = stepDepartureStatus(d, 1, 'only_just', 1 * S);
    d = stepDepartureStatus(d, 1, 'only_just', 5 * S);
    expect(d.status).toBe('run');
    d = stepDepartureStatus(d, 1, 'run', 5.5 * S); // flap back
    expect(d.pending).toBeUndefined();
    d = stepDepartureStatus(d, 1, 'only_just', 6 * S);
    d = stepDepartureStatus(d, 1, 'only_just', 10 * S);
    expect(d.status).toBe('run');
    d = stepDepartureStatus(d, 1, 'only_just', 11 * S);
    expect(d.status).toBe('only_just');
  });

  it('another leg starts over', () => {
    const d = stepDepartureStatus({ legIndex: 1, status: 'run' }, 3, 'ok', 0);
    expect(d).toEqual({ legIndex: 3, status: 'ok' });
  });
});

describe('real-time matching (§9.3)', () => {
  const leg = data.set.plan.data[0].legs[1];
  const arr = (patch: Partial<Arrival>): Arrival => ({ line: 'L3', headsign: leg.headsign ?? '', at: 1, realtime: true, source: 'tmb-imetro', ...patch });

  it('matches line + headsign case- and accent-insensitively, or any stop after boarding (short turn)', () => {
    const list = [
      arr({ headsign: (leg.headsign ?? '').toUpperCase(), at: 3 }),
      arr({ headsign: leg.intermediateStops?.[1]?.name ?? 'x', at: 2 }),
      arr({ headsign: 'Zona Universitària', at: 1 }),
      arr({ line: 'L5', at: 4 }),
    ];
    expect(matchingArrivals(list, leg).map((a) => a.at)).toEqual([2, 3]);
  });

  it('station keys ignore the FGC "Barcelona - " prefix and spell out Av./Pl.', () => {
    expect(stopKey('Barcelona - Plaça Catalunya')).toBe(stopKey('Plaça Catalunya'));
    expect(stopKey('Av. Tibidabo')).toBe(stopKey('Avinguda Tibidabo'));
  });

  it('without matching real time (or with data older than 3 min) the schedule is used, realtime:false', () => {
    const none = legCandidates(leg, { arrivals: [], fetchedAt: 0 }, 1);
    // The itinerary's departure, then headway estimates (§14.3) up to MAX_WAIT_S ahead.
    expect(none.list[0]).toEqual({ line: 'L3', headsign: leg.headsign, at: leg.start, realtime: false, source: 'schedule' });
    expect(none.realtime).toBe(false);
    const h = scheduleHeadwayS('L3') * S;
    expect(none.list.map((a) => a.at - leg.start)).toEqual(Array.from({ length: Math.floor((CFG.MAX_WAIT_S * S) / h) + 1 }, (_, k) => k * h));
    expect(none.list.every((a) => !a.realtime && a.source === 'schedule')).toBe(true);
    const old = legCandidates(leg, { arrivals: [arr({ at: leg.start })], fetchedAt: 0 }, 181 * S);
    expect(old.realtime).toBe(false);
    const stale = legCandidates(leg, { arrivals: [arr({ at: leg.start })], fetchedAt: 0 }, 46 * S);
    expect(stale).toMatchObject({ realtime: true, stale: true });
  });

  it('headway schedule: per-line assumed headways, covering MAX_WAIT_S past now when the departure is gone', () => {
    expect(scheduleHeadwayS('L9S')).toBe(600);
    expect(scheduleHeadwayS('l7')).toBe(900);
    expect(scheduleHeadwayS('X1')).toBe(600);
    const late = leg.start + 30 * 60 * S;
    const list = scheduledTrains(leg, late);
    expect(list[0].at).toBe(leg.start);
    expect(list[list.length - 1].at).toBeLessThanOrEqual(late + CFG.MAX_WAIT_S * S);
    expect(list[list.length - 1].at).toBeGreaterThan(late + CFG.MAX_WAIT_S * S - scheduleHeadwayS('L3') * S);
  });

  it('re-identifies a train within ±60 s; "next" skips the same train', () => {
    const list = [arr({ at: 100 * S }), arr({ at: 115 * S }), arr({ at: 400 * S })];
    expect(findTrain(list, 160 * S)?.at).toBe(115 * S);
    expect(findTrain(list, 300 * S)).toBeUndefined();
    expect(nextTrainAfter(list, 100 * S, 0)?.at).toBe(400 * S);
  });

  it('FGC legs poll the whole station (2-letter id), not the planned platform', () => {
    const fgc = { ...leg, agency: 'FGC' as const, from: { ...leg.from, realtimeId: 'GR1', stationId: 'FGC:GR' as const } };
    expect(realtimeStation(fgc)).toEqual({ agency: 'FGC', code: 'GR', stationId: 'FGC:GR' });
  });
});

// ─────────────────────────── Engine integration ───────────────────────────

function at(state: JourneyState, ...events: EngineEvent[]): { state: JourneyState; results: StepResult[] } {
  let s = state;
  const results: StepResult[] = [];
  for (const e of events) {
    const r = step(s, e);
    results.push(r);
    s = r.state;
  }
  return { state: s, results };
}

const approach = replayScenario(data, 'approach');
const board = legAt(approach.state, 1)!;
const KEY = realtimeKey(1, board);
const train = (inS: number, patch: Partial<Arrival> = {}): Arrival => ({ line: 'L3', headsign: board.headsign ?? '', at: approach.now + inS * S, realtime: true, source: 'tmb-imetro', ...patch });
const arrivals = (now: number, list: Arrival[]): EngineEvent => ({ type: 'arrivals', now, key: KEY, arrivals: list });
const tick = (dt: number): EngineEvent => ({ type: 'tick', now: approach.now + dt * S });
const alerts = (r: { results: StepResult[] }) => r.results.flatMap((x) => x.alerts);

/** Seconds of t_walk at the approach checkpoint (remaining walk / plan speed + access). */
const inp = departureInputs(approach.state, approach.now, CFG)!;
const T_WALK = inp.remainingM / inp.speedMps + CFG.STATION_ACCESS_S;

describe('departure tracking in AT_STATION (§10.2, §14)', () => {
  it('targets the earliest reachable matching train and evaluates its status on ticks', () => {
    const r = at(approach.state, arrivals(approach.now, [train(T_WALK - 200), train(T_WALK + 30), train(T_WALK + 400)]), tick(1));
    expect(r.state.target?.at).toBe(approach.now + (T_WALK + 30) * S);
    expect(r.state.target?.locked).toBe(false);
    expect(r.state.departure?.status).toBe('only_just');
  });

  it('worse status after 2 evaluations: only_just → run while the user stands still', () => {
    let r = at(approach.state, arrivals(approach.now, [train(T_WALK + 2.5)]), tick(1));
    expect(r.state.departure?.status).toBe('only_just');
    // Standing still: slack drops 1 s/s (2.5 − t). The instant status is run from +3 s; it applies
    // on the second evaluation (+4 s).
    r = at(r.state, tick(2), tick(3));
    expect(r.state.departure?.status).toBe('only_just');
    expect(r.state.departure?.pending).toMatchObject({ status: 'run', count: 1 });
    r = at(r.state, tick(4));
    expect(r.state.departure?.status).toBe('run');
  });

  it('missed → silent retarget to the next train with a departure_missed alert (§14.3)', () => {
    const next = train(T_WALK + 240);
    const r = at(approach.state, arrivals(approach.now, [train(T_WALK - 200), next]), tick(1));
    // The first train is already unreachable at walking and running pace: skipped at once.
    expect(r.state.target?.at).toBe(next.at);
    expect(alerts(r).some((a) => a.kind === 'departure_missed')).toBe(false);
    // Now track a train that becomes unreachable.
    const s2 = at(approach.state, arrivals(approach.now, [train(T_WALK + 1), next]), tick(1)).state;
    expect(s2.departure?.status).toBe('only_just');
    const runOut = (inp.remainingM / CFG.RUN_SPEED_MPS + CFG.STATION_ACCESS_S) - 0; // slackRun hits 0 at departure − tRun
    const late = at(s2, ...Array.from({ length: Math.ceil(T_WALK + 1 - runOut) + 4 }, (_, i) => tick(2 + i)));
    const missed = alerts(late).find((a) => a.kind === 'departure_missed');
    expect(missed?.data?.nextAt).toBe(next.at);
    expect(late.state.target?.at).toBe(next.at);
    expect(late.state.departure?.status).toBe('ok');
    expect(late.state.departure?.otherRoute).toBeUndefined();
  });

  it('flags "other route" when the next train is more than REPLAN_DELAY_S after the planned departure', () => {
    const far = { ...train(0), at: board.start + (CFG.REPLAN_DELAY_S + 60) * S };
    const r = at(approach.state, arrivals(approach.now, [train(T_WALK + 1), far]), tick(1));
    const late = at(r.state, ...Array.from({ length: 150 }, (_, i) => tick(2 + i)));
    expect(late.state.departure?.otherRoute).toBe(true);
    expect(alerts(late).filter((a) => a.kind === 'other_route')).toHaveLength(1);
  });

  it('T6: with no later train known the status stays missed, no retarget, no other-route flag', () => {
    const r = at(approach.state, arrivals(approach.now, [train(T_WALK + 1)]), tick(1));
    const late = at(r.state, ...Array.from({ length: 150 }, (_, i) => tick(2 + i)));
    expect(late.state.departure?.status).toBe('missed');
    expect(alerts(late).some((a) => a.kind === 'departure_missed' || a.kind === 'other_route')).toBe(false);
  });

  it('follows the tracked train when its prediction moves (±60 s), carrying the target into WAITING locked', () => {
    let r = at(approach.state, arrivals(approach.now, [train(T_WALK + 100)]), tick(1));
    r = at(r.state, arrivals(approach.now + 2 * S, [train(T_WALK + 140)]));
    expect(r.state.target?.at).toBe(train(T_WALK + 140).at);
    r = at(r.state, { type: 'confirm', now: approach.now + 3 * S });
    expect(r.state.name).toBe('WAITING');
    expect(r.state.target).toMatchObject({ at: train(T_WALK + 140).at, locked: true, realtime: true });
    expect(r.state.departure).toBeUndefined();
  });

  it('#19b Next train in AT_STATION: the following train, an immediate poll, never back to the earlier one', () => {
    const list = [train(T_WALK + 100), train(T_WALK + 340), train(T_WALK + 580)];
    let r = at(approach.state, arrivals(approach.now, list), tick(1));
    r = at(r.state, { type: 'menu', now: approach.now + 2 * S, itemID: 3 });
    expect(r.results[0].effects).toContainEqual({ type: 'refreshRealtime', key: KEY });
    expect(r.results[0].alerts[0]).toMatchObject({ kind: 'next_train', data: { outcome: 'retarget', at: list[1].at } });
    expect(r.state.target?.at).toBe(list[1].at);
    r = at(r.state, arrivals(approach.now + 3 * S, list), tick(4), tick(5));
    expect(r.state.target?.at).toBe(list[1].at);
  });
});

describe('§14.1 walks at v_eta, not the plan speed (§3.3)', () => {
  it('a slow walker (measured 0.6 m/s for a minute → v_eta 0.8) gets only_just / run where the plan speed says ok', () => {
    const planInp = departureInputs(approach.state, approach.now, CFG)!;
    const slowState: JourneyState = { ...approach.state, pace: { user: 0.6, v: 0.6, movingS: 60, moving: true } };
    const slowInp = departureInputs(slowState, approach.now, CFG)!;
    expect(slowInp.speedMps).toBeCloseTo(CFG.WALK_SPEED_MIN_MPS);
    expect(slowInp.speedMps).toBeLessThan(planInp.speedMps);
    // A train 30 s beyond the plan-speed only-just boundary: ok at plan speed, not at the user's.
    const tPlan = planInp.remainingM / planInp.speedMps + CFG.STATION_ACCESS_S;
    const dep = train(tPlan + CFG.ONLY_JUST_BUFFER_S + 30);
    // Two ticks: a worse status needs two evaluations when the tracked train is carried over.
    expect(at(approach.state, arrivals(approach.now, [dep]), tick(1), tick(2)).state.departure?.status).toBe('ok');
    expect(at(slowState, arrivals(approach.now, [dep]), tick(1), tick(2)).state.departure?.status).toBe('run');
  });

  it('fixes in WALK / AT_STATION feed the pace; a fix on board does not', () => {
    const f = (dt: number, speed: number): EngineEvent => {
      const p = approach.state.gps.last!;
      return { type: 'fix', now: approach.now + dt * S, fix: { latitude: p.lat, longitude: p.lon, accuracy: 8, speed, timestamp: approach.now + dt * S } };
    };
    const r = at(approach.state, f(1, 0.7), f(2, 0.7));
    expect(r.state.pace?.user).toBeDefined();
    const onBoard: JourneyState = { ...approach.state, name: 'ON_BOARD', pace: undefined };
    expect(at(onBoard, f(1, 9)).state.pace).toBeUndefined();
  });
});

describe('no real time (L9/L10, unattributed FGC trips): headway schedule (§14.3)', () => {
  const sched = at(approach.state, arrivals(approach.now, [])).state;
  const tRunS = inp.remainingM / CFG.RUN_SPEED_MPS + CFG.STATION_ACCESS_S;
  const headwayMs = scheduleHeadwayS(board.line) * S;

  it('a missed scheduled train retargets to the next estimated one, `~`, with no other-route flag', () => {
    const missAt = Math.max(approach.now + S, board.start - tRunS * S + 5 * S);
    const r = at(sched, { type: 'tick', now: missAt }, { type: 'tick', now: missAt + S }, { type: 'tick', now: missAt + 2 * S });
    const missed = alerts(r).find((a) => a.kind === 'departure_missed');
    expect(missed?.data).toMatchObject({ nextAt: board.start + headwayMs, realtime: 0 });
    expect(r.state.target).toMatchObject({ at: board.start + headwayMs, realtime: false });
    expect(r.state.departure?.status).not.toBe('missed');
    expect(r.state.departure?.otherRoute).toBeUndefined();
    expect(alerts(r).some((a) => a.kind === 'other_route')).toBe(false);
  });

  it('#19b menu 3 offers the next estimated train instead of "no data"', () => {
    const r = at(sched, tick(1), { type: 'menu', now: approach.now + 2 * S, itemID: 3 });
    const answer = alerts(r).find((a) => a.kind === 'next_train');
    expect(answer?.data).toMatchObject({ outcome: 'retarget', realtime: 0 });
    expect(Number(answer?.data?.at)).toBeGreaterThan(board.start);
  });

  it('S6 lists only the first scheduled train (no "luego" list from estimates)', () => {
    const view = checkpointView(data, { ...approach, state: at(sched, tick(1)).state, now: approach.now + S });
    expect(view.screen).toBe('approach');
    if (view.screen !== 'approach') return;
    expect(view.arrivals).toHaveLength(1);
    expect(view.arrivals[0]).toMatchObject({ at: board.start, realtime: false });
  });

  it('the missed banner marks an estimated next train with `~`', () => {
    const at2214 = Date.parse('2026-12-04T22:14:00+01:00');
    const est = missedBannerMsg(at2214, false);
    expect(t('es', est.key, est.params)).toBe('Lo pierdes · siguiente ~22:14');
    const live = missedBannerMsg(at2214, true);
    expect(t('en', live.key, live.params)).toBe("You'll miss it · next 22:14");
  });
});

describe('WAITING: target lock and Next train (§10.2, #18, #19)', () => {
  const platform = replayScenario(data, 'platform-l3');
  const P = platform.now;
  const leg = legAt(platform.state)!;
  const key = realtimeKey(platform.state.legIndex, leg);
  const tr = (inS: number): Arrival => ({ line: 'L3', headsign: leg.headsign ?? '', at: P + inS * S, realtime: true, source: 'tmb-imetro' });

  it('#19 menu 3 retargets to the next arrival, locked; nothing later → "none"', () => {
    const base = at(platform.state, { type: 'arrivals', now: P, key, arrivals: [tr(120), tr(360)] }).state;
    expect(base.target?.at).toBe(tr(120).at);
    const r = at(base, { type: 'menu', now: P + S, itemID: 3 });
    expect(r.state.target).toMatchObject({ at: tr(360).at, locked: true });
    expect(r.results[0].alerts[0].data).toMatchObject({ outcome: 'retarget', at: tr(360).at });
    const again = at(r.state, { type: 'menu', now: P + 2 * S, itemID: 3 });
    expect(again.state.target?.at).toBe(tr(360).at);
    expect(again.results[0].alerts[0].data).toMatchObject({ outcome: 'none' });
  });

  it('a locked train that vanishes before its time is replaced by the next one; at its time it means departure', () => {
    const base = at(platform.state, { type: 'arrivals', now: P, key, arrivals: [tr(120), tr(360)] }).state;
    const early = at(base, { type: 'arrivals', now: P + 20 * S, key, arrivals: [tr(360)] });
    expect(early.state.name).toBe('WAITING');
    expect(early.state.target?.at).toBe(tr(360).at);
    const gone = at(base, { type: 'arrivals', now: P + 110 * S, key, arrivals: [tr(360)] });
    expect(gone.state.name).toBe('ON_BOARD');
    expect(gone.state.ride?.boarded).toBe('assumed');
  });

  it('`[]` (no prediction) keeps a locked real-time target: no schedule fallback, no assumed boarding near its time', () => {
    const base = at(platform.state, { type: 'arrivals', now: P, key, arrivals: [tr(120), tr(360)] }).state;
    const locked = { at: tr(120).at, realtime: true, locked: true };
    // Early: not replaced by the scheduled departure.
    const early = at(base, { type: 'arrivals', now: P + 20 * S, key, arrivals: [] });
    expect(early.state.target).toMatchObject(locked);
    // Within 30 s of its time: an iMetro gap is not departure evidence.
    const near = at(base, { type: 'arrivals', now: P + 110 * S, key, arrivals: [] });
    expect(near.state.name).toBe('WAITING');
    expect(near.state.target).toMatchObject(locked);
    // Then the polls fail: the target still is the real train, not the schedule.
    const failed = at(near.state, { type: 'arrivalsError', now: P + 125 * S, key });
    expect(failed.state.target).toMatchObject(locked);
    // The tick still assumes boarding once it has left (#18).
    const gone = at(failed.state, { type: 'tick', now: tr(120).at + CFG.BOARD_GRACE_S * S });
    expect(gone.state.name).toBe('ON_BOARD');
    expect(gone.state.ride?.t0).toBe(tr(120).at);
  });

  it('only an answer that still covers the line + direction counts a vanished train as departed', () => {
    const base = at(platform.state, { type: 'arrivals', now: P, key, arrivals: [tr(120), tr(360)] }).state;
    const other = { ...tr(300), line: 'L5' };
    const sched = { ...tr(300), realtime: false, source: 'schedule' as const };
    for (const arrivals of [[other], [sched]]) {
      const r = at(base, { type: 'arrivals', now: P + 110 * S, key, arrivals });
      expect(r.state.name).toBe('WAITING');
      expect(r.state.target).toMatchObject({ at: tr(120).at, realtime: true, locked: true });
    }
    // A schedule-only answer earlier does not replace it either.
    expect(at(base, { type: 'arrivals', now: P + 20 * S, key, arrivals: [sched] }).state.target).toMatchObject({ at: tr(120).at, realtime: true });
  });

  it('#20 within UNDO_BOARD_S of an assumed boarding, menu 3 returns to WAITING on the next train', () => {
    const base = at(platform.state, { type: 'arrivals', now: P, key, arrivals: [tr(60), tr(300)] }).state;
    const boarded = at(base, { type: 'tick', now: P + 91 * S }).state; // 60 s + BOARD_GRACE_S 30 s
    expect(boarded.name).toBe('ON_BOARD');
    expect(boarded.ride?.boarded).toBe('assumed');
    const undo = at(boarded, { type: 'menu', now: P + 120 * S, itemID: 3 });
    expect(undo.state.name).toBe('WAITING');
    expect(undo.state.target).toMatchObject({ at: tr(300).at, locked: true });
    expect(undo.results[0].effects.some((e) => e.type === 'startRealtime')).toBe(true);
    expect(undo.results[0].alerts[0].data).toMatchObject({ outcome: 'missed', at: tr(300).at });
  });

  it('#20 after UNDO_BOARD_S (or a confirmed boarding) it only answers "already on the metro"', () => {
    const base = at(platform.state, { type: 'arrivals', now: P, key, arrivals: [tr(60), tr(300)] }).state;
    const boarded = at(base, { type: 'tick', now: P + 91 * S }).state;
    const late = at(boarded, { type: 'menu', now: P + 91 * S + (CFG.UNDO_BOARD_S + 1) * S, itemID: 3 });
    expect(late.state.name).toBe('ON_BOARD');
    expect(late.results[0].alerts[0].data).toMatchObject({ outcome: 'onTrain' });
    const confirmed = at(base, { type: 'confirm', now: P + 10 * S }, { type: 'menu', now: P + 20 * S, itemID: 3 });
    expect(confirmed.state.name).toBe('ON_BOARD');
    expect(confirmed.results[1].alerts[0].data).toMatchObject({ outcome: 'onTrain' });
  });
});

describe('TRANSFER (§12, T7)', () => {
  const transfer = replayScenario(data, 'transfer');
  it('uses the remaining transfer walk with no station access time', () => {
    const i = departureInputs(transfer.state, transfer.now, CFG);
    expect(i?.accessS).toBe(0);
    expect(i?.subwayIndex).toBe(transfer.state.legIndex);
    expect(transfer.state.departure?.legIndex).toBe(transfer.state.legIndex);
  });

  it('transferTiming: the remaining part of the real transfer distance, walked at walkM / walkS', () => {
    const st = transfer.state;
    const it = st.itinerary!;
    const leg = legAt(st)!;
    const walkIdx = it.legs[st.legIndex - 1]?.mode === 'WALK' ? st.legIndex - 1 : -1;
    // Curated change with no walk leg: 300 m in 120 s.
    const legs = walkIdx >= 0 ? it.legs.filter((_, i) => i !== walkIdx) : it.legs;
    const legIndex = legs.indexOf(leg);
    const from = legs[legIndex - 1];
    const stationId = from.to.stationId!;
    const curated: JourneyState = {
      ...st,
      itinerary: { ...it, legs },
      legIndex,
      transferStartedAt: transfer.now,
      stations: { ...st.stations, [stationId]: { transfers: [{ stationId, toStationId: stationId, fromLine: from.line ?? '', toLine: leg.line ?? '', minTransferS: 120, walkDistanceM: 300, source: 'curated' }] } },
    };
    const t0 = transferTiming(curated, transfer.now, CFG);
    expect(t0).toMatchObject({ walkS: 120, walkM: 300, remainingS: 120, remainingM: 300, speedMps: 2.5 });
    const t1 = transferTiming(curated, transfer.now + 60 * S, CFG);
    expect(t1.remainingM).toBeCloseTo(150);
    // t_run uses the real 150 m: 150 / RUN_SPEED_MPS = 60 s, not 78 m (60 s × 1.3 m/s) / 2.5 = 31 s.
    const inp2 = departureInputs({ ...curated, now: transfer.now + 60 * S }, transfer.now + 60 * S, CFG)!;
    expect(inp2.remainingM).toBeCloseTo(150);
    const dep = (inS: number) => departureStatus({ departureAt: transfer.now + (60 + inS) * S, now: transfer.now + 60 * S, remainingWalkM: inp2.remainingM, walkSpeedMps: inp2.speedMps, stationAccessS: inp2.accessS }, CFG);
    expect(dep(45)).toBe('missed'); // the old made-up 78 m said `run`
    expect(dep(61)).toBe('run');
    // With a walk leg: its own distance, scaled by the time left.
    if (walkIdx >= 0) {
      const walk = it.legs[walkIdx];
      const walkS = (walk.end - walk.start) / 1000;
      const half = transferTiming({ ...st, transferStartedAt: transfer.now }, transfer.now + (walkS / 2) * S, CFG);
      expect(half.remainingM).toBeCloseTo(walk.distanceM / 2);
    }
  });

  it('#19b in TRANSFER: retarget + immediate poll', () => {
    const r = step(transfer.state, { type: 'menu', now: transfer.now + S, itemID: 3 });
    expect(r.effects.some((e) => e.type === 'refreshRealtime')).toBe(true);
    expect(r.alerts[0].kind).toBe('next_train');
  });
});

describe('menu 3 elsewhere', () => {
  it('S4: the next departure of the upcoming metro leg; after the last metro leg: no more metro', () => {
    const walk = replayScenario(data, 'walk-start');
    const r = step(walk.state, { type: 'menu', now: walk.now + S, itemID: 3 });
    expect(r.alerts[0].data).toMatchObject({ outcome: 'info', line: 'L3' });
    const final = replayScenario(data, 'walk-final');
    expect(step(final.state, { type: 'menu', now: final.now + S, itemID: 3 }).alerts[0].data).toMatchObject({ outcome: 'noMetro' });
  });

  it('S4: one real-time fetch of the upcoming leg’s boarding station; its answer repeats the banner with live times', () => {
    const walk = replayScenario(data, 'walk-start');
    const leg = legAt(walk.state, 1)!;
    const key = realtimeKey(1, leg);
    const r = step(walk.state, { type: 'menu', now: walk.now + S, itemID: 3 });
    expect(r.effects).toContainEqual({ type: 'fetchRealtimeOnce', key, station: realtimeStation(leg), legIndex: 1 });
    expect(r.state.nextTrainReq).toBe(key);
    const live = { line: 'L3', headsign: leg.headsign ?? '', at: walk.now + 300 * S, realtime: true, source: 'tmb-imetro' as const };
    const answer = step(r.state, { type: 'arrivals', now: walk.now + 2 * S, key, arrivals: [live] });
    expect(answer.alerts.filter((a) => a.kind === 'next_train').map((a) => a.data)).toEqual([{ outcome: 'info', line: 'L3', at: live.at, realtime: 1 }]);
    expect(answer.state.nextTrainReq).toBeUndefined();
    expect(answer.state.arrivals[key]?.arrivals).toEqual([live]);
    // A later poll answer is not a menu answer.
    expect(step(answer.state, { type: 'arrivals', now: walk.now + 3 * S, key, arrivals: [live] }).alerts.some((a) => a.kind === 'next_train')).toBe(false);
    // A failed fetch clears the request silently (the first banner already answered).
    const failed = step(r.state, { type: 'arrivalsError', now: walk.now + 2 * S, key });
    expect(failed.state.nextTrainReq).toBeUndefined();
    expect(failed.alerts.some((a) => a.kind === 'next_train')).toBe(false);
  });

  it('S4: never offers a train that has already left; nothing to come → none', () => {
    const walk = replayScenario(data, 'walk-start');
    const leg = legAt(walk.state, 1)!;
    const key = realtimeKey(1, leg);
    const now = walk.now + 120 * S;
    const left = { line: 'L3', headsign: leg.headsign ?? '', at: now - 90 * S, realtime: true, source: 'tmb-imetro' as const };
    const state: JourneyState = { ...walk.state, arrivals: { [key]: { arrivals: [left], fetchedAt: now - 100 * S } } };
    const r = step(state, { type: 'menu', now, itemID: 3 });
    expect(r.alerts[0].data).toEqual({ outcome: 'none', line: 'L3' });
  });

  it('ignored outside a journey', () => {
    const idle = replayScenario(data, 'arrived');
    expect(step({ ...idle.state, name: 'IDLE' }, { type: 'menu', now: idle.now, itemID: 3 }).ignored).toBeDefined();
  });
});

describe('on-board correction from the station ahead (§11.2)', async () => {
  const ft1 = new FixtureData(await loadScenario('ft1'));
  const ride = replayScenario(ft1, 'ON_BOARD');
  const { rideEstimate, rideOffsets } = await import('../../../src/engine/timing');
  const leg = legAt(ride.state)!;
  const est = rideEstimate(ride.state.ride!, rideOffsets(leg), ride.now, CFG);
  const k = est.nextIndex;
  const key = `onboard:${ride.state.legIndex}:${k}`;
  const ahead = (dt: number): Arrival => ({ line: leg.line ?? '', headsign: leg.headsign ?? '', at: est.est[k] + dt * S, realtime: true, source: 'tmb-imetro' });

  it('moves δ halfway toward the matching train within ±120 s', () => {
    const r = step(ride.state, { type: 'arrivals', now: ride.now, key, arrivals: [ahead(60)] });
    expect(r.state.ride!.deltaMs - ride.state.ride!.deltaMs).toBe(30 * S);
  });

  it('ignores trains outside ±120 s, other directions and stops already passed', () => {
    expect(step(ride.state, { type: 'arrivals', now: ride.now, key, arrivals: [ahead(200)] }).state.ride).toEqual(ride.state.ride);
    expect(step(ride.state, { type: 'arrivals', now: ride.now, key, arrivals: [{ ...ahead(60), headsign: 'Somewhere else' }] }).state.ride).toEqual(ride.state.ride);
    const passed = `onboard:${ride.state.legIndex}:${est.reached}`;
    expect(step(ride.state, { type: 'arrivals', now: ride.now, key: passed, arrivals: [ahead(60)] }).state.ride).toEqual(ride.state.ride);
  });
});
