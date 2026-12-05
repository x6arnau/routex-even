// Service alerts (#33, navigation-engine §16; testing engine scenario 21) and the mid-journey
// re-plan (#8b, #11, §8.3) on real engine states from the dev replay of the synthetic Espanya →
// Sagrada Família scenario (legs: 0 walk · 1 L3 · 2 in-station walk · 3 L5 · 4 walk) and the
// fixture client's re-plan answers (dev/fixture-client.ts replanFrom).
import { beforeAll, describe, expect, it } from 'vitest';
import type { Itinerary, ServiceAlert } from '../../../shared/types';
import { demoAlerts, FixtureData, loadScenario, replanFrom } from '../../../src/dev/fixture-client';
import { replayScenario, type ReplayResult } from '../../../src/dev/scenario-runner';
import { matchAlerts, serviceAlertKey } from '../../../src/engine/alerts';
import { DEFAULT_CONFIG as CFG } from '../../../src/engine/config';
import { replanOrigin, step } from '../../../src/engine/journey';
import { toSavedJourney } from '../../../src/engine/resume';
import type { Effect, EngineEvent, JourneyState, StepResult } from '../../../src/engine/types';

let data: FixtureData;
const cache = new Map<string, ReplayResult>();

beforeAll(async () => {
  data = new FixtureData(await loadScenario('espanya-sagrada'));
});

function at(checkpoint: string): ReplayResult {
  let r = cache.get(checkpoint);
  if (!r) {
    r = replayScenario(data, checkpoint);
    expect(r.reached, checkpoint).toBe(true);
    cache.set(checkpoint, r);
  }
  return r;
}

const alertEvent = (now: number, alerts: ServiceAlert[]): EngineEvent => ({ type: 'alerts', now, alerts, fetchedAt: now - 2000 });
const kinds = (r: StepResult) => r.alerts.map((a) => a.kind);
const effectOf = <T extends Effect['type']>(r: StepResult, type: T) => r.effects.find((e): e is Extract<Effect, { type: T }> => e.type === type);

function alert(over: Partial<ServiceAlert> & Pick<ServiceAlert, 'id' | 'lines'>): ServiceAlert {
  return { header: 'h', description: '', activeFrom: null, activeTo: null, severity: 'warning', source: 'atm-alerts', ...over };
}

/** Ticks until `until` (inclusive), returning every result. */
function tickTo(state: JourneyState, from: number, until: number): { state: JourneyState; results: StepResult[] } {
  let s = state;
  const results: StepResult[] = [];
  for (let t = from + 1000; t <= until; t += 1000) {
    const r = step(s, { type: 'tick', now: t });
    results.push(r);
    s = r.state;
  }
  return { state: s, results };
}

describe('#33 service alerts (§16)', () => {
  it('a matching alert raises service_alert once (severe first, major=1), with the matching lines; P6 for the minor one', () => {
    const r = at('walk-start');
    const res = step(r.state, alertEvent(r.now, demoAlerts(r.now, 'es')));
    const svc = res.alerts.filter((a) => a.kind === 'service_alert');
    expect(svc.map((a) => [a.data?.alertId, a.data?.major, a.data?.lines])).toEqual([
      ['atm-alerts:demo-l5', 1, 'L5'],
      ['atm-alerts:demo-l3', 0, 'L3'],
    ]);
    expect(res.state.serviceAlertsAt).toBe(r.now - 2000);
    expect(res.state.announced[serviceAlertKey('atm-alerts:demo-l5')]).toBe('severe');
    // The same list 60 s later: nothing new (dedupe by id).
    const again = step(res.state, alertEvent(r.now + 60_000, demoAlerts(r.now + 60_000, 'es')));
    expect(kinds(again)).not.toContain('service_alert');
    // A dedupe that survives a save / restore (the announced map is persisted).
    expect(toSavedJourney(res.state, r.now).journey.announced[serviceAlertKey('atm-alerts:demo-l3')]).toBe('warning');
  });

  it('a minor alert that becomes severe is announced again; updated text alone is not', () => {
    const r = at('walk-start');
    const a1 = alert({ id: 'x:1', lines: ['L3'], severity: 'info', header: 'Obras' });
    const s1 = step(r.state, alertEvent(r.now, [a1]));
    expect(kinds(s1)).toEqual(['service_alert']);
    const s2 = step(s1.state, alertEvent(r.now + 60_000, [{ ...a1, header: 'Obras (ampliado)' }]));
    expect(kinds(s2)).not.toContain('service_alert');
    const s3 = step(s2.state, alertEvent(r.now + 120_000, [{ ...a1, severity: 'severe' }]));
    expect(s3.alerts.find((a) => a.kind === 'service_alert')?.data?.major).toBe(1);
  });

  it('alerts on completed legs, other lines or outside the leg window are ignored; READY only stores them', () => {
    const onL5 = at('platform-l5');
    const past = alert({ id: 'x:l3', lines: ['L3'], severity: 'severe' }); // L3 was leg 1, done
    const other = alert({ id: 'x:l1', lines: ['L1'], severity: 'severe' });
    const leg = onL5.state.itinerary!.legs[3];
    const later = alert({ id: 'x:later', lines: ['L5'], activeFrom: leg.end + 3600_000 });
    const res = step(onL5.state, alertEvent(onL5.now, [past, other, later]));
    expect(kinds(res)).not.toContain('service_alert');
    expect(matchAlerts(res.state)).toEqual([]);

    const ready = at('route-options');
    const r2 = step(ready.state, alertEvent(ready.now, demoAlerts(ready.now, 'en')));
    expect(r2.alerts).toEqual([]);
    expect(r2.state.serviceAlerts).toHaveLength(3);
    // routeChosen announces what is already known (no wait for the next poll).
    const chosen = step(r2.state, { type: 'routeChosen', now: ready.now + 1000, itineraryId: ready.state.options![0].id });
    expect(chosen.alerts.filter((a) => a.kind === 'service_alert').map((a) => a.data?.alertId)).toEqual(['atm-alerts:demo-l5', 'atm-alerts:demo-l3']);
  });
});

describe('#11 automatic re-plan', () => {
  it('a severe alert ahead proposes a re-plan, sent once REPLAN_MIN_INTERVAL_S since the last /plan allows; the answer is ready, not shown', () => {
    const r = at('walk-start');
    const res = step(r.state, alertEvent(r.now, demoAlerts(r.now, 'es')));
    expect(res.state.replanWanted).toBe('alert');
    const since = res.state.planRequestedAt!;
    const run = tickTo(res.state, r.now, Math.max(r.now, since + CFG.REPLAN_MIN_INTERVAL_S * 1000) + 1000);
    const asked = run.results.flatMap((x) => x.effects).filter((e) => e.type === 'fetchPlan');
    expect(asked).toHaveLength(1);
    const s = run.state;
    expect(s.replan).toMatchObject({ status: 'pending', reason: 'alert', show: false });
    expect(s.replanCount).toBe(1);
    expect(s.name).toBe('WALK'); // guidance continues
    const req = s.replan!.req!;
    const fetch = asked[0] as Extract<Effect, { type: 'fetchPlan' }>;
    const answer = step(s, { type: 'planResult', now: s.now + 500, requestId: req, itineraries: data.plan(fetch.time, fetch.from).data });
    expect(answer.state.replan).toMatchObject({ status: 'ready', show: false });
    expect(answer.alerts.find((a) => a.kind === 'replan_ready')?.data).toMatchObject({ show: 0, auto: 1 });
    expect(answer.effects).toContainEqual(expect.objectContaining({ type: 'pollAlerts' }));
  });

  it('never more than REPLAN_MAX_PER_JOURNEY automatic re-plans', () => {
    const r = at('walk-start');
    const s: JourneyState = { ...r.state, replanCount: CFG.REPLAN_MAX_PER_JOURNEY, replanWanted: 'alert', planRequestedAt: r.now - 600_000 };
    const res = step(s, { type: 'tick', now: r.now + 1000 });
    expect(res.effects.some((e) => e.type === 'fetchPlan')).toBe(false);
    expect(res.state.replanWanted).toBeUndefined();
  });
});

describe('#8b menu item 2: the S3 re-plan list', () => {
  it('in WAITING: /plan from this station, S3 loading then the list; choosing switches the itinerary cleanly', () => {
    const r = at('platform-l3');
    // The severe L5 alert is announced and (the last /plan being minutes old) its automatic
    // re-plan goes out at once; menu 2 then only shows it (no second /plan).
    const announced = step(r.state, alertEvent(r.now, demoAlerts(r.now, 'es')));
    const fetch = effectOf(announced, 'fetchPlan')!;
    expect(fetch.from).toEqual(r.state.itinerary!.legs[1].from.location); // the station
    expect(announced.state.replan).toMatchObject({ status: 'pending', show: false, reason: 'alert' });
    const asked = step(announced.state, { type: 'menu', now: r.now + 1000, itemID: 2 });
    expect(effectOf(asked, 'fetchPlan')).toBeUndefined();
    expect(asked.state.replan).toMatchObject({ status: 'pending', show: true });
    // Without the alert, menu 2 asks itself (not counted as automatic).
    const own = step({ ...r.state, planRequestedAt: r.now - 120_000 }, { type: 'menu', now: r.now, itemID: 2 });
    expect(effectOf(own, 'fetchPlan')?.from).toEqual(r.state.itinerary!.legs[1].from.location);
    expect(own.state.replan).toMatchObject({ status: 'pending', show: true, reason: 'menu' });
    expect(own.state.replanCount ?? 0).toBe(0);
    const plan = data.plan(fetch.time, fetch.from).data;
    expect(plan.length).toBeGreaterThan(0);
    expect(plan[0].legs[0].mode).toBe('SUBWAY'); // cut at the platform
    const ready = step(asked.state, { type: 'planResult', now: r.now + 1500, requestId: fetch.requestId, itineraries: plan });
    expect(ready.state.replan).toMatchObject({ status: 'ready', show: true });
    expect(ready.state.name).toBe('WAITING');

    const pick = plan.find((it) => !it.legs.some((l) => l.line === 'L5')) as Itinerary;
    const old = ready.state;
    const chosen = step(old, { type: 'routeChosen', now: r.now + 3000, itineraryId: pick.id });
    const s = chosen.state;
    expect(s.itinerary?.id).toBe(pick.id);
    expect(s.name).toBe('WAITING'); // starts on the platform
    expect(s.replan).toBeUndefined();
    expect(s.startedAt).toBe(old.startedAt);
    expect(s.destination).toEqual(old.destination);
    expect(s.announced[serviceAlertKey('atm-alerts:demo-l5')]).toBe('severe'); // dismissed stays dismissed
    expect(s.walkReq ?? {}).toEqual({});
    const types = chosen.effects.map((e) => e.type);
    expect(types[0]).toBe('stopRealtime');
    expect(types).toContain('persist');
    expect(types).toContain('pollAlerts');
    // The saved journey is the new itinerary.
    expect(toSavedJourney(s, r.now + 3000).journey.itinerary?.id).toBe(pick.id);
    expect(toSavedJourney(s, r.now + 3000).journey.replan).toBeUndefined();
  });

  it('a late /walk answer of the old itinerary is ignored after the switch', () => {
    const r = at('walk-start');
    const s0 = { ...r.state, walkReq: { '0': 999 }, reqSeq: Math.max(999, r.state.reqSeq) };
    const asked = step({ ...s0, planRequestedAt: r.now - 120_000 }, { type: 'menu', now: r.now, itemID: 2, replan: true });
    const fetch = effectOf(asked, 'fetchPlan')!;
    const plan = data.plan(fetch.time, fetch.from).data;
    const ready = step(asked.state, { type: 'planResult', now: r.now + 500, requestId: fetch.requestId, itineraries: plan });
    const switched = step(ready.state, { type: 'routeChosen', now: r.now + 1000, itineraryId: plan[1].id });
    expect(switched.state.itinerary?.id).toBe(plan[1].id);
    expect(switched.state.name).toBe('WALK');
    const late = step(switched.state, { type: 'walkResult', now: r.now + 1500, requestId: 999, legIndex: 0, route: { from: fetch.from, to: fetch.to, distanceM: 1, durationS: 1, geometry: '', steps: [] } });
    expect(late.ignored).toBeDefined();
  });

  it('in WALK without `replan` menu 2 is the walk reroute (#8); with it, the re-plan (#8b)', () => {
    const r = at('walk-start');
    const s = { ...r.state, planRequestedAt: r.now - 120_000 };
    const reroute = step(s, { type: 'menu', now: r.now, itemID: 2 });
    expect(reroute.state.name).toBe('REROUTING');
    const replan = step(s, { type: 'menu', now: r.now, itemID: 2, replan: true });
    expect(replan.state.name).toBe('WALK');
    expect(effectOf(replan, 'fetchPlan')).toBeDefined();
  });

  it('inside REPLAN_MIN_INTERVAL_S: `Recalculando en {n}s`; ready options are shown again without a /plan', () => {
    const r = at('platform-l3');
    const s = { ...r.state, planRequestedAt: r.now - 20_000 };
    const wait = step(s, { type: 'menu', now: r.now, itemID: 2 });
    expect(wait.alerts.find((a) => a.kind === 'reroute_wait')?.data?.n).toBe(40);
    expect(effectOf(wait, 'fetchPlan')).toBeUndefined();
    const ready: JourneyState = { ...s, replan: { status: 'ready', reason: 'alert', show: false, at: r.now - 5000, fetchedAt: r.now - 5000, itineraries: data.set.plan.data } };
    const shown = step(ready, { type: 'menu', now: r.now, itemID: 2 });
    expect(shown.state.replan?.show).toBe(true);
    expect(effectOf(shown, 'fetchPlan')).toBeUndefined();
    // Double-tap keeps the route: the list closes, the options stay for menu 2.
    const back = step(shown.state, { type: 'back', now: r.now + 1000 });
    expect(back.state.replan).toMatchObject({ status: 'ready', show: false });
    expect(back.state.name).toBe('WAITING');
  });

  it('double-tap on the loading card drops the /plan; its late answer is ignored', () => {
    const r = at('platform-l3');
    const asked = step({ ...r.state, planRequestedAt: r.now - 120_000 }, { type: 'menu', now: r.now, itemID: 2 });
    const req = asked.state.replan!.req!;
    const back = step(asked.state, { type: 'back', now: r.now + 500 });
    expect(back.state.replan).toBeUndefined();
    const late = step(back.state, { type: 'planResult', now: r.now + 900, requestId: req, itineraries: data.set.plan.data });
    expect(late.ignored).toBeDefined();
  });

  it('nothing found or an error closes the list with replan_failed', () => {
    const r = at('platform-l3');
    const asked = step({ ...r.state, planRequestedAt: r.now - 120_000 }, { type: 'menu', now: r.now, itemID: 2 });
    const req = asked.state.replan!.req!;
    const none = step(asked.state, { type: 'planResult', now: r.now + 500, requestId: req, itineraries: [] });
    expect(none.alerts.find((a) => a.kind === 'replan_failed')?.data).toMatchObject({ code: 'NO_ROUTES', show: 1 });
    expect(none.state.replan).toMatchObject({ status: 'failed', show: false });
    expect(none.state.name).toBe('WAITING');
    const err = step(asked.state, { type: 'planError', now: r.now + 500, requestId: req, code: 'UPSTREAM_ERROR' });
    expect(err.alerts.find((a) => a.kind === 'replan_failed')?.data?.code).toBe('UPSTREAM_ERROR');
  });

  it('on board the /plan starts at the next stop, at its estimated time', () => {
    const r = at('onboard-l3');
    const o = replanOrigin(r.state, r.now, CFG)!;
    const leg = r.state.itinerary!.legs[1];
    const stops = [leg.from, ...(leg.intermediateStops ?? []), leg.to];
    expect(stops.some((st) => st.location.lat === o.from.lat && st.location.lon === o.from.lon)).toBe(true);
    expect(o.from).not.toEqual(leg.from.location);
    expect(o.time).toBeGreaterThanOrEqual(r.now);
  });
});

describe('fixture client re-plan (dev)', () => {
  it('cuts each option at the leg nearest the origin and re-times it to the request', () => {
    const it0 = data.set.plan.data[0];
    const station = it0.legs[1].from.location;
    const cut = replanFrom(it0, station, 1_800_000_000_000)!;
    expect(cut.legs[0].mode).toBe('SUBWAY');
    expect(cut.legs[0].start).toBeGreaterThan(1_800_000_000_000);
    expect(cut.id).not.toBe(it0.id);
    expect(cut.summary).toBe('L3 » L5');
    expect(replanFrom(it0, { lat: 41.6, lon: 2.4 }, 0)).toBeNull();
  });
});

describe('review fixes (slice 10)', () => {
  it('a user behind schedule still matches an alert that began after the planned leg end (window follows the lag)', () => {
    const r = at('platform-l3');
    const leg = r.state.itinerary!.legs[1];
    const now = leg.end + 5 * 60_000; // still WAITING: trains stopped
    const late: JourneyState = { ...r.state, now };
    const a = alert({ id: 'x:late', lines: ['L3'], severity: 'severe', activeFrom: now - 60_000 });
    expect(matchAlerts(late, [a]).map((m) => m.alert.id)).toEqual(['x:late']);
    const res = step(late, alertEvent(now, [a]));
    expect(res.alerts.find((x) => x.kind === 'service_alert')?.data?.alertId).toBe('x:late');
    expect(res.state.replanWanted ?? res.state.replan?.reason).toBe('alert');
    // An alert that only starts after the lagged leg would end still does not match.
    const after = alert({ id: 'x:after', lines: ['L3'], activeFrom: now + (leg.end - leg.start) + 3600_000 });
    expect(matchAlerts(late, [after])).toEqual([]);
  });

  it('automatic re-plan answer: other_route (P2) besides replan_ready; a shown list gets none', () => {
    const r = at('platform-l3');
    const asked = step({ ...r.state, planRequestedAt: r.now - 120_000, replanWanted: 'alert' }, { type: 'tick', now: r.now + 1000 });
    const fetch = effectOf(asked, 'fetchPlan')!;
    const plan = data.plan(fetch.time, fetch.from).data;
    const auto = step(asked.state, { type: 'planResult', now: r.now + 1500, requestId: fetch.requestId, itineraries: plan });
    expect(kinds(auto)).toEqual(expect.arrayContaining(['replan_ready', 'other_route']));
    expect(auto.alerts.find((a) => a.kind === 'other_route')?.data?.replan).toBe(1);
    const shown = step({ ...asked.state, replan: { ...asked.state.replan!, show: true } }, { type: 'planResult', now: r.now + 1500, requestId: fetch.requestId, itineraries: plan });
    expect(kinds(shown)).not.toContain('other_route');
  });

  it('the shown re-plan list closes on a state change (S7 → S8) and keeps its options for menu 2', () => {
    const r = at('platform-l3');
    const list: JourneyState = { ...r.state, replan: { status: 'ready', reason: 'menu', show: true, at: r.now, fetchedAt: r.now, itineraries: data.set.plan.data } };
    const boarded = step(list, { type: 'confirm', now: r.now + 1000 });
    expect(boarded.state.name).toBe('ON_BOARD');
    expect(boarded.state.replan).toMatchObject({ status: 'ready', show: false });
    // A list still loading keeps its /plan; the answer is then announced (P2), not shown.
    const loading: JourneyState = { ...r.state, reqSeq: r.state.reqSeq + 1, replan: { status: 'pending', req: r.state.reqSeq + 1, reason: 'menu', show: true, at: r.now } };
    const s2 = step(loading, { type: 'confirm', now: r.now + 1000 });
    expect(s2.state.replan).toMatchObject({ status: 'pending', show: false });
    const ans = step(s2.state, { type: 'planResult', now: r.now + 2000, requestId: r.state.reqSeq + 1, itineraries: data.set.plan.data });
    expect(ans.state.replan).toMatchObject({ status: 'ready', show: false });
    expect(kinds(ans)).toContain('other_route');
  });

  it('the shown re-plan list closes when the get-off P1 fires on board', () => {
    const before = at('onboard-l3');
    const getOff = at('onboard-getoff');
    const list: JourneyState = { ...before.state, replan: { status: 'ready', reason: 'menu', show: true, at: before.now, fetchedAt: before.now, itineraries: data.set.plan.data } };
    const run = tickTo(list, before.now, getOff.now);
    const fired = run.results.findIndex((x) => x.alerts.some((a) => a.kind === 'get_off_next'));
    expect(fired).toBeGreaterThanOrEqual(0);
    expect(run.results[fired].state.replan?.show).toBe(false);
    expect(run.results[fired - 1].state.replan?.show).toBe(true);
  });

  it('#11 walk growth: a reroute whose walk to the station is > REPLAN_WALK_GROWTH_S longer than planned asks for a re-plan', () => {
    const r = at('walk-start');
    const s = { ...r.state, planRequestedAt: r.now - 30_000 };
    const rerouting = step(s, { type: 'menu', now: r.now, itemID: 2 });
    expect(rerouting.state.name).toBe('REROUTING');
    const fetch = effectOf(rerouting, 'fetchWalk')!;
    const leg = r.state.itinerary!.legs[0];
    const plannedS = Math.round((leg.end - leg.start) / 1000);
    const route = (durationS: number) => ({ from: fetch.from, to: fetch.to, distanceM: durationS * 1.3, durationS, geometry: leg.geometry ?? '', steps: [] });
    const short = step(rerouting.state, { type: 'walkResult', now: r.now + 1000, requestId: fetch.requestId, legIndex: 0, route: route(plannedS + 60) });
    expect(short.state.name).toBe('WALK');
    expect(short.state.replanWanted).toBeUndefined();
    expect(short.state.reroute?.planned).toEqual({ legIndex: 0, durationS: plannedS });
    const long = step(rerouting.state, { type: 'walkResult', now: r.now + 1000, requestId: fetch.requestId, legIndex: 0, route: route(plannedS + CFG.REPLAN_WALK_GROWTH_S + 60) });
    expect(long.state.replanWanted).toBe('departure');
    // Fires once the 60 s since the last /plan allow it.
    const run = tickTo(long.state, r.now + 1000, r.now + 32_000);
    expect(run.results.flatMap((x) => x.effects).filter((e) => e.type === 'fetchPlan')).toHaveLength(1);
    expect(run.state.replan).toMatchObject({ status: 'pending', reason: 'departure', show: false });
  });

  it('replanOrigin: a smoothed position older than PLAN_FIX_CACHED_MAX_S is not used; no made-up coordinates', () => {
    const r = at('approach');
    const old = r.now - (CFG.PLAN_FIX_CACHED_MAX_S + 60) * 1000;
    const stale: JourneyState = {
      ...r.state,
      smooth: { lat: 41.39, lon: 2.15, varM2: 25, at: old },
      gps: { ...r.state.gps, last: r.state.gps.last ? { ...r.state.gps.last, at: old } : undefined, lastGood: r.state.gps.lastGood ? { ...r.state.gps.lastGood, at: old } : undefined },
    };
    expect(replanOrigin(stale, r.now, CFG)?.from).toEqual(r.state.itinerary!.legs[1].from.location); // the station
    const fresh = { ...stale, smooth: { ...stale.smooth!, at: r.now - 5000 } };
    expect(replanOrigin(fresh, r.now, CFG)?.from).toEqual({ lat: 41.39, lon: 2.15 });
    const walking: JourneyState = { ...stale, name: 'WALK' };
    expect(replanOrigin(walking, r.now, CFG)).toBeUndefined();
    const exiting: JourneyState = { ...stale, name: 'EXITING', exit: null, itinerary: undefined };
    expect(replanOrigin(exiting, r.now, CFG)).toBeUndefined();
  });
});
