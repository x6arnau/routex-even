// Persistence and resume (navigation-engine §18, transitions #28–#31; testing J4–J10): the saved
// format (engine/resume.ts), the `restore` / `resumeGap` events, PAUSED and the §18.3
// reconciliation per saved state. Real engine states come from the dev replay of the synthetic
// Espanya → Sagrada Família scenario (legs: 0 walk · 1 L3 · 2 in-station walk · 3 L5 · 4 walk).
import { beforeAll, describe, expect, it } from 'vitest';
import { FixtureData, loadScenario } from '../../../src/dev/fixture-client';
import { replayScenario, type ReplayResult } from '../../../src/dev/scenario-runner';
import { DEFAULT_CONFIG as CFG } from '../../../src/engine/config';
import { decodeGeom, pointAt } from '../../../src/engine/geo';
import { entrancePoint, initialState, legAt, replay, step } from '../../../src/engine/journey';
import { finalArrival, parseSavedJourney, SAVED_JOURNEY_VERSION, staleReason, toSavedJourney, type SavedJourney } from '../../../src/engine/resume';
import { rideEstimate, rideOffsets } from '../../../src/engine/timing';
import type { EngineEvent, Fix, JourneyState, StepResult } from '../../../src/engine/types';
import { buildView, initialUi } from '../../../src/glasses/view';
import type { OnBoardView } from '../../../src/glasses/types';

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

/** What storage holds: the saved record, through JSON. */
function saved(r: ReplayResult, savedAt = r.now): SavedJourney {
  return JSON.parse(JSON.stringify(toSavedJourney(r.state, savedAt))) as SavedJourney;
}

function restore(record: unknown, now: number): StepResult {
  return step(initialState(now), { type: 'restore', now, saved: record });
}

/** Ticks from `from` (exclusive) to `to` (inclusive), one per second. */
function ticks(state: JourneyState, from: number, to: number): { state: JourneyState; results: StepResult[] } {
  let s = state;
  const results: StepResult[] = [];
  for (let t = from + 1000; t <= to; t += 1000) {
    const r = step(s, { type: 'tick', now: t });
    results.push(r);
    s = r.state;
  }
  return { state: s, results };
}

function gpsFix(lat: number, lon: number, now: number, accuracy = 6): Fix {
  return { latitude: lat, longitude: lon, accuracy, timestamp: now };
}

/** Restore at `now`, then let RESTORE_WAIT_S run out without a fix. */
function resumeWithoutFix(record: SavedJourney, now: number) {
  const r = restore(record, now);
  expect(r.state.name).toBe('PAUSED');
  const out = ticks(r.state, now, now + CFG.RESTORE_WAIT_S * 1000);
  return { restored: r, ...out, alerts: out.results.flatMap((x) => x.alerts), effects: out.results.flatMap((x) => x.effects) };
}

describe('saved format (§18.1)', () => {
  it('strips what is transient or refetched and keeps what resume needs', () => {
    const r = at('walk-start');
    expect(r.state.smooth).toBeDefined();
    const s = toSavedJourney(r.state, r.now);
    expect(s.v).toBe(SAVED_JOURNEY_VERSION);
    expect(s.savedAt).toBe(r.now);
    expect(s.startedAt).toBe(r.state.startedAt);
    const j = s.journey;
    for (const key of ['smooth', 'heading', 'pace', 'offRoute', 'serviceAlerts', 'departure', 'walkReq', 'planReq', 'options', 'paused'] as const) {
      expect(j[key], key).toBeUndefined();
    }
    expect(j.arrivals).toEqual({});
    expect(j.itinerary).toEqual(r.state.itinerary);
    expect(j.walk?.progressM).toBe(r.state.walk?.progressM);
    expect(j.announced).toEqual(r.state.announced);
    expect(j.gps.lastGood).toEqual(r.state.gps.lastGood);
    expect(j.gps.jumpRun).toBeUndefined();
  });

  it('saves REROUTING as WALK (the /walk died with the process) and PAUSED as the state it resumes', () => {
    const r = at('walk-start');
    const rerouting: JourneyState = { ...r.state, name: 'REROUTING', reroute: { count: 1, failures: 0, pendingSince: r.now, manual: true, lastAt: r.now }, walkReq: { '0': 9 } };
    const s = toSavedJourney(rerouting, r.now).journey;
    expect(s.name).toBe('WALK');
    expect(s.reroute).toEqual({ count: 1, failures: 0, lastAt: r.now });
    const paused: JourneyState = { ...at('onboard-l5').state, name: 'PAUSED', paused: { from: 'ON_BOARD', since: r.now, cold: false } };
    expect(toSavedJourney(paused, r.now).journey.name).toBe('ON_BOARD');
  });

  it('a real journey round-trips through JSON and stays well under the 300 KB budget', () => {
    for (const id of ['walk-start', 'approach', 'platform-l3', 'onboard-l3', 'transfer', 'onboard-l5', 'exit']) {
      const record = saved(at(id));
      const parsed = parseSavedJourney(record);
      expect(parsed.ok, id).toBe(true);
      if (parsed.ok) expect(parsed.saved.journey.name).toBe(at(id).state.name);
      expect(JSON.stringify(record).length, id).toBeLessThan(300_000);
    }
  });

  it('J7: rejects anything unexpected with a reason, never throws', () => {
    const good = saved(at('onboard-l5'));
    const bad: Array<[string, unknown]> = [
      ['null', null],
      ['string', 'garbage'],
      ['array', [1, 2]],
      ['old schema', { ...good, v: 1 }],
      ['future schema', { ...good, v: 3 }],
      ['no savedAt', { ...good, savedAt: 'yesterday' }],
      ['no journey', { ...good, journey: null }],
      ['IDLE', { ...good, journey: { ...good.journey, name: 'IDLE' } }],
      ['ARRIVED', { ...good, journey: { ...good.journey, name: 'ARRIVED' } }],
      ['unknown state', { ...good, journey: { ...good.journey, name: 'FLYING' } }],
      ['no itinerary', { ...good, journey: { ...good.journey, itinerary: undefined } }],
      ['empty legs', { ...good, journey: { ...good.journey, itinerary: { ...good.journey.itinerary, legs: [] } } }],
      ['leg index out of range', { ...good, journey: { ...good.journey, legIndex: 9 } }],
      ['leg mode mismatch', { ...good, journey: { ...good.journey, legIndex: 4 } }],
      ['ON_BOARD without ride', { ...good, journey: { ...good.journey, ride: undefined } }],
      ['broken leg', { ...good, journey: { ...good.journey, itinerary: { ...good.journey.itinerary, legs: [{ mode: 'WALK' }] } } }],
      ['NaN times', { ...good, journey: { ...good.journey, ride: { ...good.journey.ride, t0: null } } }],
    ];
    for (const [label, value] of bad) {
      const r = parseSavedJourney(value);
      expect(r.ok, label).toBe(false);
    }
  });

  it('resets request ids and real-time data of a parsed journey', () => {
    const record = saved(at('onboard-l5'));
    const tampered = { ...record, journey: { ...record.journey, walkReq: { '4': 3 }, planReq: 2, arrivals: { x: { arrivals: [], fetchedAt: 0 } } } };
    const r = parseSavedJourney(tampered);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.saved.journey.walkReq).toBeUndefined();
    expect(r.saved.journey.planReq).toBeUndefined();
    expect(r.saved.journey.arrivals).toEqual({});
  });
});

describe('stale journeys (§18.3, #31)', () => {
  it('J6: saved 4 h 01 min ago → discarded: IDLE, persist(cleared), route_ended, nothing else', () => {
    const r = at('onboard-l5');
    const now = r.now + (4 * 3600 + 60) * 1000;
    expect(staleReason(saved(r), now, CFG)).toBe('age');
    const out = restore(saved(r), now);
    expect(out.ignored).toBeUndefined();
    expect(out.state.name).toBe('IDLE');
    expect(out.state.itinerary).toBeUndefined();
    expect(out.effects).toEqual([{ type: 'persist', cleared: true }]);
    expect(out.alerts.map((a) => [a.kind, a.data?.reason])).toEqual([['route_ended', 'age']]);
  });

  it('saved 3 h 59 min ago but the arrival + RESUME_GRACE_S is past → `ended`', () => {
    const r = at('walk-start');
    const record = saved(r);
    const now = finalArrival(record.journey) + CFG.RESUME_GRACE_S * 1000 + 1000;
    const recent = { ...record, savedAt: now - (4 * 3600 - 60) * 1000 };
    expect(staleReason(recent, now, CFG)).toBe('ended');
    expect(restore(recent, now).alerts[0]?.data?.reason).toBe('ended');
  });

  it('a late train pushes the expected arrival (the grace counts from the delayed arrival)', () => {
    const r = at('onboard-l5');
    const j = saved(r).journey;
    const late = { ...j, ride: { ...j.ride!, deltaMs: 20 * 60_000 } };
    expect(finalArrival(late)).toBe(finalArrival(j) + 20 * 60_000);
  });

  it('J7 (engine side): an invalid record is ignored; the state stays IDLE', () => {
    const out = restore({ v: SAVED_JOURNEY_VERSION, savedAt: 1, startedAt: 1, journey: { name: 'WALK' } }, 1000);
    expect(out.ignored).toMatch(/^restore invalid/);
    expect(out.state).toEqual(initialState(1000));
  });

  it('restore is only valid in IDLE', () => {
    const r = at('walk-start');
    expect(step(r.state, { type: 'restore', now: r.now, saved: saved(r) }).ignored).toBeDefined();
  });
});

describe('#29 cold restore → PAUSED', () => {
  it('arms the saved state location mode, refetches station data, keeps the journey', () => {
    const r = at('onboard-l5');
    const out = restore(saved(r), r.now + 60_000);
    expect(out.state.name).toBe('PAUSED');
    expect(out.state.paused).toEqual({ from: 'ON_BOARD', since: r.now + 60_000, cold: true });
    expect(out.effects).toContainEqual({ type: 'setLocationMode', mode: 'medium' });
    expect(out.state.locationMode).toBe('medium');
    expect(out.state.itinerary).toEqual(r.state.itinerary);
    expect(out.state.ride?.t0).toBe(r.state.ride?.t0);
    // The S12 resuming card while PAUSED (cold).
    const view = buildView(out.state, { now: out.state.now, ui: { ...initialUi(), page: 'journey' }, places: { v: 1, favourites: [] }, recents: [], banner: null, tmbDate: '' });
    expect(view).toMatchObject({ screen: 'system', variant: 'resuming', place: r.state.destination?.name });
  });

  it('station data known at save time is not fetched again', () => {
    const r = at('onboard-l5');
    const out = restore(saved(r), r.now + 60_000);
    const fetched = out.effects.filter((e) => e.type === 'fetchStationData').map((e) => (e.type === 'fetchStationData' ? e.stationId : ''));
    for (const id of fetched) expect(r.state.stations[id]?.exits).toBeUndefined();
  });

  it('#30: PAUSED holds for RESTORE_WAIT_S, then reconciles without a fix', () => {
    const r = at('transfer');
    const now = r.now + 20_000;
    const p = restore(saved(r), now);
    const nine = ticks(p.state, now, now + 9_000);
    expect(nine.state.name).toBe('PAUSED');
    const ten = ticks(nine.state, now + 9_000, now + 10_000);
    expect(ten.state.name).toBe('TRANSFER');
    const resumed = ten.results.flatMap((x) => x.alerts).find((a) => a.kind === 'resumed');
    expect(resumed?.data).toEqual({ from: 'TRANSFER', cold: 1, fix: 0, check: 0 });
    expect(ten.results.flatMap((x) => x.effects)).toEqual(expect.arrayContaining([{ type: 'persist' }, expect.objectContaining({ type: 'pollAlerts' })]));
  });

  it('a degraded fix does not end PAUSED; a good one does at once', () => {
    const r = at('walk-start');
    const now = r.now + 30_000;
    const p = restore(saved(r), now);
    const lg = r.state.gps.lastGood!;
    const weak = step(p.state, { type: 'fix', now: now + 1000, fix: gpsFix(lg.lat, lg.lon, now + 1000, 80) });
    expect(weak.state.name).toBe('PAUSED');
    const good = step(weak.state, { type: 'fix', now: now + 2000, fix: gpsFix(lg.lat, lg.lon, now + 2000) });
    expect(good.state.name).toBe('WALK');
    expect(good.alerts.find((a) => a.kind === 'resumed')?.data?.fix).toBe(1);
  });

  it('J10 in PAUSED: menu End route clears the saved journey', () => {
    const r = at('onboard-l5');
    const p = restore(saved(r), r.now + 60_000);
    const end = step(p.state, { type: 'menu', now: r.now + 61_000, itemID: 5 });
    expect(end.state.name).toBe('IDLE');
    expect(end.effects).toContainEqual({ type: 'persist', cleared: true });
  });

  it('clicks and other menu items are ignored while cold PAUSED (S12 resuming card: feedback only)', () => {
    const r = at('onboard-l5');
    const p = restore(saved(r), r.now + 60_000);
    expect(step(p.state, { type: 'confirm', now: r.now + 61_000 }).ignored).toBeDefined();
    expect(step(p.state, { type: 'menu', now: r.now + 61_000, itemID: 3 }).ignored).toBeDefined();
  });
});

describe('§18.3 reconciliation by saved state', () => {
  it('J5: ON_BOARD saved 40 s ago → S8 with the estimate advanced to now and the stop to confirm', () => {
    const r = at('onboard-l5');
    const now = r.now + 40_000;
    const out = resumeWithoutFix(saved(r), now);
    expect(out.state.name).toBe('ON_BOARD');
    expect(out.state.ride?.resumeCheck).toBe(true);
    expect(out.alerts.find((a) => a.kind === 'resumed')?.data).toEqual({ from: 'ON_BOARD', cold: 1, fix: 0, check: 1 });
    const leg = legAt(out.state)!;
    const est = rideEstimate(out.state.ride!, rideOffsets(leg), now + 10_000, CFG);
    expect(est.position).toBeGreaterThan(rideEstimate(r.state.ride!, rideOffsets(leg), r.now, CFG).position);
    const view = buildView(out.state, { now: now + 10_000, ui: { ...initialUi(), page: 'journey' }, places: { v: 1, favourites: [] }, recents: [], banner: null, tmbDate: '' }) as OnBoardView;
    expect(view.screen).toBe('onBoard');
    expect(view.resumeCheck).toBe(true);
  });

  it('ON_BOARD: a click confirms the estimated stop (boarded confirmed, no re-anchor) and persists', () => {
    const r = at('onboard-l3');
    const now = r.now + 30_000;
    const out = resumeWithoutFix(saved(r), now);
    const t = now + 10_000;
    const click = step(out.state, { type: 'confirm', now: t + 1000 });
    expect(click.state.name).toBe('ON_BOARD');
    expect(click.state.ride?.resumeCheck).toBeUndefined();
    expect(click.state.ride?.boarded).toBe('confirmed');
    expect(click.state.ride?.deltaMs).toBe(out.state.ride?.deltaMs);
    expect(click.effects).toContainEqual({ type: 'persist' });
  });

  it('J8: ON_BOARD whose estimated arrival is more than RESUME_RIDE_OVER_S past → EXITING flagged, asks to confirm', () => {
    const r = at('onboard-l5');
    const leg = legAt(r.state)!;
    const est = rideEstimate(r.state.ride!, rideOffsets(leg), r.now, CFG);
    const now = est.est[est.n] + (CFG.RESUME_RIDE_OVER_S + 60) * 1000 - CFG.RESTORE_WAIT_S * 1000;
    const out = resumeWithoutFix(saved(r), now);
    expect(out.state.name).toBe('EXITING');
    expect(out.state.alightAssumed).toBe(true);
    expect(out.alerts.find((a) => a.kind === 'resumed')?.data?.check).toBe(1);
    // No late get-off alert for a stop long passed.
    expect(out.alerts.map((a) => a.kind)).not.toContain('get_off_next');
    // The first click is "yes, I got off" (S10 stays), the next one leaves S10.
    const yes = step(out.state, { type: 'confirm', now: now + 11_000 });
    expect(yes.state.name).toBe('EXITING');
    expect(yes.state.alightAssumed).toBeUndefined();
  });

  it('J8 (transfer): the L3 ride long over → TRANSFER flagged', () => {
    const r = at('onboard-l3');
    const leg = legAt(r.state)!;
    const est = rideEstimate(r.state.ride!, rideOffsets(leg), r.now, CFG);
    const out = resumeWithoutFix(saved(r), est.est[est.n] + (CFG.RESUME_RIDE_OVER_S + 30) * 1000);
    expect(out.state.name).toBe('TRANSFER');
    expect(out.state.alightAssumed).toBe(true);
  });

  it('ON_BOARD past the estimated arrival but within RESUME_RIDE_OVER_S → stays on S8 until the slack runs out', () => {
    const r = at('onboard-l5');
    const leg = legAt(r.state)!;
    const est = rideEstimate(r.state.ride!, rideOffsets(leg), r.now, CFG);
    const now = est.est[est.n] + 60_000;
    const out = resumeWithoutFix(saved(r), now);
    expect(out.state.name).toBe('ON_BOARD');
    expect(out.state.ride?.resumeCheck).toBe(true);
    // A7's 30 s deadline does not apply to an unconfirmed resumed stop...
    const later = ticks(out.state, now + 10_000, est.est[est.n] + CFG.RESUME_RIDE_OVER_S * 1000 - 1000);
    expect(later.state.name).toBe('ON_BOARD');
    // ...the RESUME_RIDE_OVER_S slack does.
    const over = ticks(later.state, est.est[est.n] + CFG.RESUME_RIDE_OVER_S * 1000 - 1000, est.est[est.n] + CFG.RESUME_RIDE_OVER_S * 1000);
    expect(over.state.name).toBe('EXITING');
  });

  it('TRANSFER: stays on S9, polls the next line now, and the transfer timer (#24) still runs', () => {
    const r = at('transfer');
    const now = r.now + 20_000;
    const out = resumeWithoutFix(saved(r), now);
    expect(out.state.name).toBe('TRANSFER');
    expect(out.state.transferStartedAt).toBe(r.state.transferStartedAt);
    expect(out.effects).toContainEqual(expect.objectContaining({ type: 'startRealtime', legIndex: 3 }));
    const end = ticks(out.state, now + 10_000, now + 10 * 60_000);
    expect(end.results.some((x) => x.state.name === 'WAITING')).toBe(true);
  });

  it('WAITING: keeps a locked train still to come; a gone one is replaced by the next reachable', () => {
    const r = at('platform-l3');
    const kept = resumeWithoutFix(saved(r), r.now + 5_000);
    expect(kept.state.name).toBe('WAITING');
    if (r.state.target && r.state.target.at >= r.now + 15_000) expect(kept.state.target?.at).toBe(r.state.target.at);
    const late = r.now + 30 * 60_000;
    const out = restore(saved(r), late);
    const reconciled = ticks(out.state, late, late + CFG.RESTORE_WAIT_S * 1000);
    const first = reconciled.results.find((x) => x.alerts.some((a) => a.kind === 'resumed'))!;
    expect(first.effects).toContainEqual(expect.objectContaining({ type: 'startRealtime', legIndex: 1 }));
    const target = first.state.target;
    if (target) expect(target.at).toBeGreaterThanOrEqual(late + CFG.RESTORE_WAIT_S * 1000);
  });

  it('AT_STATION: stays on S6 and tracks the next reachable train afresh', () => {
    const r = at('approach');
    const now = r.now + 15_000;
    const p = restore(saved(r), now);
    const lg = r.state.gps.lastGood!;
    const f = step(p.state, { type: 'fix', now: now + 1000, fix: gpsFix(lg.lat, lg.lon, now + 1000) });
    expect(f.state.name).toBe('AT_STATION');
    expect(f.effects).toContainEqual(expect.objectContaining({ type: 'startRealtime', legIndex: 1 }));
    expect(f.state.locationMode).toBe('station');
  });

  it('WALK: a fresh fix further along the leg re-snaps the progress (the user walked on while the app was down)', () => {
    const r = at('walk-start');
    const leg = legAt(r.state)!;
    const geom = decodeGeom(leg.geometry);
    const ahead = pointAt(geom, Math.min(geom.length - 400, (r.state.walk?.progressM ?? 0) + 150));
    const now = r.now + 120_000;
    const p = restore(saved(r), now);
    const out = step(p.state, { type: 'fix', now: now + 1000, fix: gpsFix(ahead.lat, ahead.lon, now + 1000) });
    expect(out.state.name).toBe('WALK');
    expect(out.state.walk!.progressM).toBeGreaterThan((r.state.walk?.progressM ?? 0) + 100);
    // Armed by the restore itself (#29), not again by the reconciliation.
    expect(p.effects).toContainEqual({ type: 'setLocationMode', mode: 'high' });
    expect(out.state.locationMode).toBe('high');
  });

  it('WALK: a fresh fix far off the leg reroutes at once (the 4 s hold is bypassed)', () => {
    const r = at('walk-start');
    const lg = r.state.gps.lastGood!;
    const off = { lat: lg.lat + 0.0012, lon: lg.lon + 0.0012 }; // ~160 m away
    const now = r.now + 60_000;
    const p = restore(saved(r), now);
    const out = step(p.state, { type: 'fix', now: now + 1000, fix: gpsFix(off.lat, off.lon, now + 1000) });
    expect(out.state.name).toBe('REROUTING');
    expect(out.effects).toContainEqual(expect.objectContaining({ type: 'fetchWalk', reroute: true, legIndex: 0 }));
    expect(out.alerts.map((a) => a.kind)).toEqual(expect.arrayContaining(['off_route', 'resumed']));
  });

  it('WALK: a fresh fix near the entrance goes straight to AT_STATION (#12)', () => {
    const r = at('walk-start');
    const door = entrancePoint({ ...r.state, name: 'AT_STATION' }, 0)!;
    const now = r.now + 10 * 60_000;
    const p = restore(saved(r), now);
    const out = step(p.state, { type: 'fix', now: now + 1000, fix: gpsFix(door.lat, door.lon, now + 1000) });
    expect(out.state.name).toBe('AT_STATION');
  });

  it('WALK without a fix: the saved progress stands and the GPS reads lost', () => {
    const r = at('walk-start');
    const out = resumeWithoutFix(saved(r), r.now + 60_000);
    expect(out.state.name).toBe('WALK');
    expect(out.state.walk?.progressM).toBe(r.state.walk?.progressM);
    expect(out.state.gps.state).toBe('lost');
  });

  it('EXITING: a good fix at the exit → WALK; without one it stays on S10', () => {
    const r = at('exit');
    const now = r.now + 60_000;
    const stay = resumeWithoutFix(saved(r), now);
    expect(stay.state.name).toBe('EXITING');
    const exit = r.state.exit?.location ?? legAt(r.state)!.from.location;
    const p = restore(saved(r), now);
    const out = step(p.state, { type: 'fix', now: now + 1000, fix: gpsFix(exit.lat, exit.lon, now + 1000, 8) });
    expect(out.state.name).toBe('WALK');
    expect(out.state.legIndex).toBe(4);
  });
});

describe('#28 suspension gap (no kill)', () => {
  it('→ PAUSED (same screen), location re-armed; a fresh fix reconciles; gaps ≤ SUSPEND_GAP_S and IDLE are ignored', () => {
    const r = at('walk-start');
    expect(step(r.state, { type: 'resumeGap', now: r.now + 1000, gapMs: CFG.SUSPEND_GAP_S * 1000 }).ignored).toBeDefined();
    expect(step(initialState(r.now), { type: 'resumeGap', now: r.now, gapMs: 60_000 }).ignored).toBeDefined();
    const gap = step(r.state, { type: 'resumeGap', now: r.now + 30_000, gapMs: 30_000 });
    expect(gap.state.name).toBe('PAUSED');
    expect(gap.state.paused).toEqual({ from: 'WALK', since: r.now + 30_000, cold: false });
    expect(gap.effects).toEqual([{ type: 'rearmLocation' }]);
    const view = buildView(gap.state, { now: r.now + 30_000, ui: { ...initialUi(), page: 'journey' }, places: { v: 1, favourites: [] }, recents: [], banner: null, tmbDate: '' });
    expect(view.screen).toBe('walk');
    const lg = r.state.gps.lastGood!;
    const back = step(gap.state, { type: 'fix', now: r.now + 31_000, fix: gpsFix(lg.lat, lg.lon, r.now + 31_000) });
    expect(back.state.name).toBe('WALK');
    expect(back.alerts.find((a) => a.kind === 'resumed')?.data).toEqual({ from: 'WALK', cold: 0, fix: 1, check: 0 });
  });

  it('an ON_BOARD gap reconciles to S8 asking to confirm the stop', () => {
    const r = at('onboard-l3');
    const gap = step(r.state, { type: 'resumeGap', now: r.now + 60_000, gapMs: 60_000 });
    const out = ticks(gap.state, r.now + 60_000, r.now + 70_000);
    expect(out.state.name).toBe('ON_BOARD');
    expect(out.state.ride?.resumeCheck).toBe(true);
  });

  it('a click while the gap PAUSED keeps S8 up reconciles first, then applies: near the alighting stop → alights', () => {
    const r = at('onboard-l5');
    const leg = legAt(r.state)!;
    const offsets = rideOffsets(leg);
    let t = r.now;
    while (!rideEstimate(r.state.ride!, offsets, t, CFG).getOff) t += 10_000;
    const gap = step(r.state, { type: 'resumeGap', now: t, gapMs: 60_000 });
    expect(gap.state.name).toBe('PAUSED');
    // The S8 footer offers `Clic: ya bajé`: the click must not be lost in PAUSED.
    const click = step(gap.state, { type: 'confirm', now: t + 1000 });
    expect(click.ignored).toBeUndefined();
    expect(['TRANSFER', 'EXITING']).toContain(click.state.name);
    expect(click.alerts.find((a) => a.kind === 'resumed')?.data).toMatchObject({ from: 'ON_BOARD', cold: 0 });
    expect(click.effects).toContainEqual({ type: 'persist' });
  });

  it('a click in the gap PAUSED that the reconciled state would ignore is ignored (state unchanged)', () => {
    const r = at('platform-l3');
    const gap = step(r.state, { type: 'resumeGap', now: r.now + 30_000, gapMs: 30_000 });
    // WAITING: a click is boarding (#17), so it applies.
    const board = step(gap.state, { type: 'confirm', now: r.now + 31_000 });
    expect(board.state.name).toBe('ON_BOARD');
    // menu 1 (overview) never reaches the engine: ignored, still PAUSED. (Menu 2 is a re-plan
    // on S7 since slice 10, #8b.)
    const menu = step(gap.state, { type: 'menu', now: r.now + 31_000, itemID: 1 });
    expect(menu.ignored).toBeDefined();
    expect(menu.state).toBe(gap.state);
  });
});

describe('J4 / J10 persistence effects and determinism', () => {
  it('J4: every transition into a new active state asks to persist (or is observed by the store)', () => {
    const r = at('arrived');
    let s = initialState(data.startMs);
    for (const e of r.events) {
      const out = step(s, e);
      if (out.state.name !== s.name && ['WALK', 'AT_STATION', 'WAITING', 'ON_BOARD', 'TRANSFER', 'EXITING'].includes(out.state.name)) {
        expect(out.effects.some((x) => x.type === 'persist'), `${s.name} → ${out.state.name}`).toBe(true);
      }
      if (out.state.name === 'ARRIVED' && s.name !== 'ARRIVED') expect(out.effects).toContainEqual({ type: 'persist', cleared: true });
      s = out.state;
    }
    expect(s.name).toBe('ARRIVED');
  });

  it('J10: End route from any active state clears the saved journey', () => {
    for (const id of ['walk-start', 'approach', 'platform-l3', 'onboard-l3', 'transfer', 'exit']) {
      const r = at(id);
      const out = step(r.state, { type: 'menu', now: r.now + 1000, itemID: 5 });
      expect(out.state.name, id).toBe('IDLE');
      expect(out.effects, id).toContainEqual({ type: 'persist', cleared: true });
    }
  });

  it('restore + reconciliation is deterministic', () => {
    const r = at('onboard-l5');
    const now = r.now + 40_000;
    const events: EngineEvent[] = [{ type: 'restore', now, saved: saved(r) }];
    for (let t = now + 1000; t <= now + 30_000; t += 1000) events.push({ type: 'tick', now: t });
    expect(replay(initialState(now), events)).toEqual(replay(initialState(now), events));
  });
});
