// Slice 6 engine checks (navigation-engine §9–§13; testing §2.4 A4–A8, §2.6 E1–E6): entrance and
// exit selection (approach side, the extra /walk, lift preference), the §10.1 underground
// heuristic, assumed boarding with undo, boarding by train-speed fixes, on-board corrections
// (halfway, ±120 s window, uncovered lines, GPS stop snapping, click re-anchor), the get-off alert
// and egress prefetch, the passed-stop case, in-station vs street transfers.
import { describe, expect, it } from 'vitest';
import { encodePolyline } from '../../../shared/polyline';
import type { Arrival, Itinerary, LatLon, Leg, StationExit, StationId, TransferInfo, WalkRoute } from '../../../shared/types';
import { DEFAULT_CONFIG as CFG, type EngineConfig } from '../../../src/engine/config';
import { initialState, isInStationTransfer, legAt, selectEntrance, selectExit, step, transferInfoFor, transferTiming, undergroundBy } from '../../../src/engine/journey';
import { decodeGeom, pointAt } from '../../../src/engine/geo';
import { toSavedJourney } from '../../../src/engine/resume';
import { rideEstimate, rideOffsets } from '../../../src/engine/timing';
import type { Effect, EngineAlert, EngineEvent, JourneyState } from '../../../src/engine/types';
import { buildView, initialUi, type ViewContext } from '../../../src/glasses/view';
import { renderScreen } from '../../../src/glasses/screens';
import type { ExitScreenView, OnBoardView, TransferView } from '../../../src/glasses/types';
import { onboardKey } from '../../../src/runtime/pollers';
import { at, fix, itineraryOf, PLACE, T0, walkLeg } from './helpers';

const S = 1000;
const MIN = 60_000;

// ─────────────────────────── builders ───────────────────────────

function exitAt(stationId: StationId, n: string, p: LatLon, kind: StationExit['kind'] = 'stairs', accessible?: boolean, source: StationExit['source'] = 'TMB'): StationExit {
  return { id: `${stationId}:${n}`, stationId, name: n, location: p, kind, ...(accessible !== undefined ? { accessible } : {}), source };
}

/** A SUBWAY leg along a straight east-west line, one stop every 500 m, 2 min apart. */
function subwayLeg(fromX: number, stops: number, start: number, opts: { line?: string; headsign?: string; from: StationId; to: StationId; y?: number; withTimes?: boolean }): Leg {
  const y = opts.y ?? 0;
  const pts = Array.from({ length: stops + 1 }, (_, i) => at(fromX + i * 500, y));
  const stop = (i: number) => ({ name: `S${i}`, location: pts[i], realtimeId: `${100 + i}` });
  return {
    mode: 'SUBWAY',
    from: { ...stop(0), name: 'Alfa', stationId: opts.from },
    to: { ...stop(stops), name: 'Omega', stationId: opts.to },
    start,
    end: start + stops * 2 * MIN,
    distanceM: stops * 500,
    geometry: encodePolyline(pts),
    line: opts.line ?? 'L3',
    headsign: opts.headsign ?? 'Trinitat Nova',
    agency: 'TMB',
    intermediateStops: Array.from({ length: stops - 1 }, (_, k) => ({ ...stop(k + 1), ...(opts.withTimes ? { at: start + (k + 1) * 2 * MIN } : {}) })),
  };
}

function walkTo(points: LatLon[], start: number, toName = '', steps = true): Leg {
  const leg = walkLeg(points, steps ? [{ i: 0, type: 'depart' }, { i: points.length - 1, type: 'arrive' }] : [], start, toName);
  return steps ? leg : { ...leg, steps: undefined };
}

/** walk (south → station A at x=0) · L3 A → B (5 stops, 2500 m east) · street walk to the destination. */
function rideTrip(opts: { stops?: number; egressSteps?: boolean; walkStart?: LatLon[] } = {}): Itinerary {
  const stops = opts.stops ?? 5;
  const w0 = walkTo(opts.walkStart ?? [at(0, -350), at(0, -5)], T0, 'Alfa');
  const ride = subwayLeg(0, stops, w0.end + 4 * MIN, { from: 'TMB:1', to: 'TMB:2' });
  const endX = stops * 500;
  const w2 = walkTo([at(endX, 0), at(endX + 300, 0), at(endX + 300, 200)], ride.end, '', opts.egressSteps ?? true);
  return itineraryOf([w0, ride, { ...w2, from: { ...w2.from, name: 'Omega', stationId: 'TMB:2' } }]);
}

class Run {
  state: JourneyState;
  now: number;
  alerts: EngineAlert[] = [];
  effects: Effect[] = [];
  constructor(state: JourneyState, now: number, readonly cfg: EngineConfig = CFG) {
    this.state = state;
    this.now = now;
  }
  send(e: EngineEvent) {
    const r = step(this.state, e, this.cfg);
    this.state = r.state;
    this.alerts.push(...r.alerts);
    this.effects.push(...r.effects);
    return r;
  }
  tick(seconds = 1) {
    for (let i = 0; i < seconds; i++) {
      this.now += S;
      this.send({ type: 'tick', now: this.now });
    }
  }
  /** Forgets the GPS history, so the next fix is not judged against an old position (no jump test). */
  freshGps() {
    this.state = { ...this.state, gps: { state: 'none' }, smooth: undefined };
  }
  /** Good fixes every second along walk leg `legIndex` from `fromM` to `toM` (7 m/s steps). */
  walkAlong(legIndex: number, fromM: number, toM: number, stepM = 7) {
    const geom = decodeGeom(legAt(this.state, legIndex)!.geometry);
    for (let s = fromM; s <= toM && this.state.legIndex === legIndex; s += stepM) this.fixAt(pointAt(geom, s));
  }
  fixAt(p: LatLon, accuracy = 5, extra = {}) {
    this.now += S;
    return this.send({ type: 'fix', now: this.now, fix: fix(p, this.now, accuracy, extra) });
  }
  click() {
    return this.send({ type: 'confirm', now: this.now });
  }
  menu(itemID: 1 | 2 | 3 | 4 | 5) {
    return this.send({ type: 'menu', now: this.now, itemID });
  }
  kinds(): string[] {
    return this.alerts.map((a) => a.kind);
  }
}

/** IDLE → READY → routeChosen on `it`, with station data, starting at `fixAt`. */
function start(it: Itinerary, fixAt: LatLon, stations: Record<string, { exits?: StationExit[]; transfers?: TransferInfo[] }> = {}, prefs?: { preferLift?: boolean }, cfg: EngineConfig = CFG): Run {
  const r = new Run(initialState(T0), T0, cfg);
  r.send({ type: 'fix', now: T0, fix: fix(fixAt, T0) });
  for (const [stationId, d] of Object.entries(stations)) r.send({ type: 'stationData', now: T0, stationId, ...d });
  r.send({ type: 'destinationSelected', now: T0, place: { ...PLACE, location: it.legs[it.legs.length - 1].to.location } });
  r.send({ type: 'planResult', now: T0, requestId: r.state.planReq!, itineraries: [it] });
  r.send({ type: 'routeChosen', now: T0, itineraryId: it.id, ...(prefs ? { prefs } : {}) });
  return r;
}

/** Puts a run on board leg `legIndex` (WAITING then a click at `boardAt`). */
function board(r: Run, legIndex: number, boardAt: number): void {
  r.state = { ...r.state, name: 'WAITING', legIndex, target: undefined, departure: undefined };
  r.now = boardAt;
  r.click();
  expect(r.state.name).toBe('ON_BOARD');
}

function viewCtx(now: number): ViewContext {
  return { now, ui: { ...initialUi(), page: 'journey' }, places: { v: 1, favourites: [] }, recents: [], banner: null, tmbDate: '01/12/2026', cfg: CFG };
}

function fetchWalks(effects: readonly Effect[]) {
  return effects.filter((e): e is Extract<Effect, { type: 'fetchWalk' }> => e.type === 'fetchWalk');
}

// ─────────────────────────── §9.2 entrance (E5) ───────────────────────────

describe('entrance selection (§9.2, E5)', () => {
  const A: StationId = 'TMB:1';

  it('the access at the walk route end wins (within ENTRANCE_MATCH_M), even if another is nearer the user', () => {
    const it = rideTrip();
    const exits = [exitAt(A, 'End', at(0, -20)), exitAt(A, 'Near user', at(-60, -120))];
    const r = start(it, at(0, -350), { [A]: { exits } });
    expect(r.state.name).toBe('WALK');
    r.state = { ...r.state, walk: { ...r.state.walk!, progressM: 100 } };
    r.tick();
    expect(r.state.name).toBe('AT_STATION'); // 245 m left ≤ APPROACH_M: the 300 m line is measured on the route
    expect(r.state.entrance?.name).toBe('End');
    expect(fetchWalks(r.effects).filter((e) => e.legIndex === 0 && !e.reroute)).toHaveLength(0);
  });

  it('route ending at the centroid: the nearest access on the approach side, then one /walk to it', () => {
    // From the west, then north into the station: approach side = south.
    const pts = [at(-300, -200), at(0, -200), at(0, 0)];
    const it = rideTrip({ walkStart: pts });
    const exits = [exitAt(A, 'NW', at(-80, 30)), exitAt(A, 'SE', at(30, -80))];
    const r = start(it, pts[0], { [A]: { exits } });
    // NW is nearer the user (318 m vs 351 m) but on the far side of the station.
    expect(selectEntrance(r.state, 0, CFG)?.name).toBe('SE');
    r.state = { ...r.state, walk: { ...r.state.walk!, progressM: 250 } };
    r.freshGps();
    r.effects = [];
    r.fixAt(at(-50, -200));
    expect(r.state.name).toBe('AT_STATION');
    expect(r.state.entrance?.name).toBe('SE');
    // §9.2 step 3: SE is 85 m from the route end → one /walk from the user to it, counted as a reroute.
    const walks = fetchWalks(r.effects);
    expect(walks).toHaveLength(1);
    expect(walks[0].to).toEqual(exits[1].location);
    expect(r.state.entranceWalk?.id).toBe('TMB:1:SE');
    expect(r.state.reroute?.lastAt).toBe(r.now);
    // Its answer replaces the leg (a walk from here: no exit_station first step) and re-times it.
    const here = r.state.walk!.position!;
    const route: WalkRoute = {
      from: here,
      to: exits[1].location,
      distanceM: 160,
      durationS: 120,
      geometry: encodePolyline([here, at(30, -200), exits[1].location]),
      steps: [
        { type: 'depart', distanceM: 80, street: 'Carrer A', location: here, geometryIndex: 0 },
        { type: 'turn', direction: 'left', distanceM: 120, street: 'Carrer B', location: at(30, -200), geometryIndex: 1 },
        { type: 'arrive', distanceM: 0, location: exits[1].location, geometryIndex: 2 },
      ],
    };
    r.send({ type: 'walkResult', now: r.now, requestId: walks[0].requestId, legIndex: 0, route });
    const leg = legAt(r.state, 0)!;
    expect(leg.steps?.[0].type).toBe('depart');
    expect(leg.steps?.[leg.steps.length - 1].type).toBe('enter_station');
    expect(leg.start).toBe(r.now);
    expect(r.state.name).toBe('AT_STATION');
    // Once per entrance: more station data does not ask again.
    r.effects = [];
    r.send({ type: 'stationData', now: r.now, stationId: A, exits });
    expect(fetchWalks(r.effects)).toHaveLength(0);
  });

  it('a kill while the entrance /walk is pending: the cold resume asks it again (§18.3, resume.ts drops it)', () => {
    const pts = [at(-300, -200), at(0, -200), at(0, 0)];
    const it = rideTrip({ walkStart: pts });
    const exits = [exitAt(A, 'NW', at(-80, 30)), exitAt(A, 'SE', at(30, -80))];
    const r = start(it, pts[0], { [A]: { exits } });
    r.state = { ...r.state, walk: { ...r.state.walk!, progressM: 250 } };
    r.freshGps();
    r.effects = [];
    r.fixAt(at(-50, -200));
    expect(r.state.name).toBe('AT_STATION');
    expect(fetchWalks(r.effects)).toHaveLength(1);
    // Killed before the answer: the saved record has no entranceWalk (the request died with the process).
    const record = JSON.parse(JSON.stringify(toSavedJourney(r.state, r.now)));
    expect(record.journey.entranceWalk).toBeUndefined();
    const later = r.now + 20 * S;
    const back = new Run(initialState(later), later);
    back.send({ type: 'restore', now: later, saved: record });
    expect(back.state.name).toBe('PAUSED');
    back.effects = [];
    back.fixAt(at(-40, -200));
    expect(back.state.name).toBe('AT_STATION');
    const again = fetchWalks(back.effects);
    expect(again).toHaveLength(1);
    expect(again[0].legIndex).toBe(0);
    expect(again[0].to).toEqual(exits[1].location);
    expect(back.state.entranceWalk?.id).toBe('TMB:1:SE');
  });

  it('Leg.entrance (the planner named it) is used as is', () => {
    const it = rideTrip();
    const named = exitAt(A, 'Planner', at(10, -10), 'escalator');
    const legs = it.legs.map((l, i) => (i === 1 ? { ...l, entrance: named } : l));
    const r = start({ ...it, legs }, at(0, -350), { [A]: { exits: [exitAt(A, 'Other', at(0, -10))] } });
    expect(selectEntrance(r.state, 0, CFG)?.name).toBe('Planner');
  });

  it('lift preference: a lift entrance within EXIT_LIFT_EXTRA_M extra distance replaces stairs (default off)', () => {
    const it = rideTrip();
    const exits = [exitAt(A, 'Stairs', at(0, -10)), exitAt(A, 'Lift', at(60, -20), 'elevator', true), exitAt(A, 'FarLift', at(400, 0), 'elevator', true)];
    expect(selectEntrance(start(it, at(0, -350), { [A]: { exits } }).state, 0, CFG)?.name).toBe('Stairs');
    expect(selectEntrance(start(it, at(0, -350), { [A]: { exits } }, { preferLift: true }).state, 0, CFG)?.name).toBe('Lift');
    const noNearLift = [exits[0], exits[2]];
    expect(selectEntrance(start(it, at(0, -350), { [A]: { exits: noNearLift } }, { preferLift: true }).state, 0, CFG)?.name).toBe('Stairs');
  });
});

// ─────────────────────────── §13 exit (E1–E6) ───────────────────────────

describe('exit selection (§13, E1–E6)', () => {
  const B: StationId = 'TMB:2';
  const endX = 2500;

  function exitingWith(exits: StationExit[] | undefined, opts: { prefs?: { preferLift?: boolean }; egressSteps?: boolean; legExit?: StationExit } = {}): Run {
    const it = rideTrip({ egressSteps: opts.egressSteps ?? true });
    const legs = opts.legExit ? it.legs.map((l, i) => (i === 1 ? { ...l, exit: opts.legExit } : l)) : it.legs;
    const r = start({ ...it, legs }, at(0, -350), exits ? { [B]: { exits } } : {}, opts.prefs);
    board(r, 1, legs[1].start);
    r.tick(Math.round((legs[1].end - r.now) / S) + CFG.ALIGHT_GRACE_S + 1);
    expect(r.state.name).toBe('EXITING');
    return r;
  }

  it('E1: the access nearest the point 80 m along the next walk leg (it heads east)', () => {
    const r = exitingWith([exitAt(B, 'West', at(endX - 60, 0)), exitAt(B, 'East', at(endX + 60, 0)), exitAt(B, 'North', at(endX, 70))]);
    expect(r.state.exit?.name).toBe('East');
  });

  it('E2: exits a few metres apart → the same deterministic pick whatever the input order', () => {
    const a = exitAt(B, 'A', at(endX + 80, 2));
    const b = exitAt(B, 'B', at(endX + 80, -2));
    const one = exitingWith([a, b]).state.exit?.id;
    const two = exitingWith([b, a]).state.exit?.id;
    expect(one).toBe(two);
    // Tie within EXIT_TIE_M → the one closer to the final destination (north-east of B): A.
    expect(one).toBe('TMB:2:A');
  });

  it('E3: only OSM exits (FGC): source OSM flows to S10 (`Fuente: © OSM`, ODbL credit)', () => {
    const r = exitingWith([exitAt(B, 'NE', at(endX + 70, 10), 'stairs', undefined, 'OSM')]);
    expect(r.state.exit?.source).toBe('OSM');
    const view = buildView(r.state, viewCtx(r.now)) as ExitScreenView;
    expect(view.source).toBe('OSM');
    const es = renderScreen(view, 'es').textContents;
    expect(es.title).toContain('Sal por: NE (escalera)');
    expect(es.detail).toContain('Fuente: © OSM');
  });

  it('E4: no exit data → "Exit: any", the egress /walk starts at the station', () => {
    const r = exitingWith(undefined, { egressSteps: false });
    expect(r.state.exit).toBeNull();
    const walks = fetchWalks(r.effects).filter((e) => e.legIndex === 2);
    expect(walks.length).toBeGreaterThanOrEqual(1);
    expect(walks[0].from).toEqual(legAt(r.state, 1)!.to.location);
    const view = buildView(r.state, viewCtx(r.now)) as ExitScreenView;
    expect(renderScreen(view, 'en').textContents.title).toContain('Use any exit');
    expect(view.source).toBe('TMB');
  });

  it('E4 (FGC): no exit in the OSM extract → the credit is `© OSM`, never `TMB`', () => {
    const r = exitingWith(undefined, { egressSteps: false });
    const it = r.state.itinerary!;
    const legs = it.legs.map((l, i) => (i === 1 ? { ...l, agency: 'FGC' as const, line: 'L7' } : l));
    r.state = { ...r.state, itinerary: { ...it, legs } };
    const view = buildView(r.state, viewCtx(r.now)) as ExitScreenView;
    expect(view.exit).toBeNull();
    expect(view.source).toBe('OSM');
    expect(renderScreen(view, 'es').textContents.detail).toContain('© OSM');
    expect(renderScreen(view, 'es').textContents.detail).not.toContain('TMB');
  });

  it('E6: kind elevator → `(lift)`, stairs → `(stairs)`; accessible also reads as lift', () => {
    const lift = exitingWith([exitAt(B, 'Provença', at(endX + 70, 0), 'elevator', true)]);
    expect(renderScreen(buildView(lift.state, viewCtx(lift.now)), 'en').textContents.title).toContain('Exit via: Provença (lift)');
    expect(renderScreen(buildView(lift.state, viewCtx(lift.now)), 'es').textContents.title).toContain('Sal por: Provença (ascensor)');
    const stairs = exitingWith([exitAt(B, 'Marina', at(endX + 70, 0), 'stairs', false)]);
    expect(renderScreen(buildView(stairs.state, viewCtx(stairs.now)), 'en').textContents.title).toContain('Exit via: Marina (stairs)');
    const mixed = exitingWith([exitAt(B, 'Mallorca', at(endX + 70, 0), 'mixed', true)]);
    expect(renderScreen(buildView(mixed.state, viewCtx(mixed.now)), 'en').textContents.title).toContain('(lift)');
  });

  it('a long OSM name is cut, never the `(lift)` label', () => {
    const r = exitingWith([exitAt(B, 'Via Augusta-Doctor Roux i Passatge de les Tres Torres NE', at(endX + 70, 0), 'elevator', true, 'OSM')]);
    const title = renderScreen(buildView(r.state, viewCtx(r.now)), 'es').textContents.title;
    expect(title).toMatch(/^Sal por: Via Augusta.*\.\.\. \(ascensor\)$/);
  });

  it('lift preference: S10 recommends the lift exit within 100 m extra; the secondary `Ascensor:` line otherwise', () => {
    const exits = [exitAt(B, 'Stairs', at(endX + 75, 0)), exitAt(B, 'Lift', at(endX + 20, 60), 'elevator', true)];
    const plain = exitingWith(exits);
    expect(plain.state.exit?.name).toBe('Stairs');
    const plainView = buildView(plain.state, viewCtx(plain.now)) as ExitScreenView;
    expect(plainView.liftAlt?.name).toBe('Lift');
    const pref = exitingWith(exits, { prefs: { preferLift: true } });
    expect(pref.state.exit?.name).toBe('Lift');
    expect(renderScreen(buildView(pref.state, viewCtx(pref.now)), 'en').textContents.title).toContain('Exit via: Lift (lift)');
  });

  it('Leg.exit (the planner named it) is used as is', () => {
    const named = exitAt(B, 'Named', at(endX - 50, 0));
    const r = exitingWith([exitAt(B, 'East', at(endX + 60, 0))], { legExit: named });
    expect(r.state.exit?.name).toBe('Named');
  });
});

// ─────────────────────────── §10.1 underground heuristic (#16) ───────────────────────────

describe('underground heuristic (§10.1, #16)', () => {
  const A: StationId = 'TMB:1';
  const door = at(0, -10);

  function atStation(upToM = 320): Run {
    const r = start(rideTrip(), at(0, -350), { [A]: { exits: [exitAt(A, 'Door', door)] } });
    r.state = { ...r.state, walk: { ...r.state.walk!, progressM: 200 } };
    r.freshGps();
    r.fixAt(at(0, -150));
    expect(r.state.name).toBe('AT_STATION');
    r.walkAlong(0, 207, upToM);
    return r;
  }

  it('AT_STATION runs the `station` location mode (no distance filter); #14 back to WALK restores `high`', () => {
    const r = start(rideTrip({ walkStart: [at(0, -900), at(0, -5)] }), at(0, -900), { [A]: { exits: [exitAt(A, 'Door', door)] } });
    r.walkAlong(0, 0, 700);
    expect(r.state.name).toBe('AT_STATION');
    expect(r.state.locationMode).toBe('station');
    expect(r.effects).toContainEqual({ type: 'setLocationMode', mode: 'station' });
    // Back up the line (progress is monotonic along the route, so set it as a full-search jump would).
    r.state = { ...r.state, walk: { ...r.state.walk!, progressM: 400, maxM: 400 } };
    r.freshGps();
    r.fixAt(at(0, -500)); // 495 m before the walk end: beyond APPROACH_EXIT_M
    expect(r.state.name).toBe('WALK');
    expect(r.state.locationMode).toBe('high');
  });

  it('fixes stop at the door (≤ UNDERGROUND_DOOR_M) → WAITING after UNDERGROUND_LOST_S without a click', () => {
    const r = atStation();
    r.fixAt(at(0, -20)); // last good fix, 10 m from the door
    r.tick(CFG.UNDERGROUND_LOST_S - 2);
    expect(r.state.name).toBe('AT_STATION');
    r.tick(2);
    expect(r.state.name).toBe('WAITING');
    expect(r.alerts.find((a) => a.kind === 'underground')?.data).toEqual({ by: 'gps' });
  });

  it('degraded fixes underground count as lost, and never send the user back to S4', () => {
    const r = atStation();
    r.fixAt(at(0, -15));
    for (let i = 0; i < 20 && r.state.name === 'AT_STATION'; i++) {
      r.fixAt(at(0, -600), 90); // a wild, poor fix 590 m away
      r.send({ type: 'tick', now: r.now });
    }
    expect(r.state.name).toBe('WAITING');
    expect(r.state.locationMode).toBe('medium');
  });

  it('a user standing still 40 m before the door (no fixes, nothing degraded) stays on S6', () => {
    const r = atStation(290);
    r.fixAt(at(0, -50)); // 40 m from the door: inside the 60 m radius, outside UNDERGROUND_DOOR_M
    r.tick(60);
    expect(r.state.name).toBe('AT_STATION');
    expect(undergroundBy(r.state, r.now, CFG)).toBeUndefined();
    expect(r.alerts.some((a) => a.kind === 'underground')).toBe(false);
  });

  it('40 m before the door, then a degraded fix / a fix rejected for accuracy → the `gps` rule fires', () => {
    for (const accuracy of [80, 150]) {
      const r = atStation(290);
      r.fixAt(at(0, -50));
      r.fixAt(at(0, -30), accuracy); // the sign of going down
      expect(r.state.undergroundSignAt).toBeDefined();
      r.tick(CFG.UNDERGROUND_LOST_S);
      expect(r.state.name).toBe('WAITING');
      expect(r.state.waitingBy).toBe('gps');
      expect(r.alerts.find((a) => a.kind === 'underground')?.data).toEqual({ by: 'gps' });
    }
  });

  it('a good fix after a degraded one clears the sign', () => {
    const r = atStation(290);
    r.fixAt(at(0, -50), 80);
    expect(r.state.undergroundSignAt).toBeDefined();
    r.fixAt(at(0, -50));
    expect(r.state.undergroundSignAt).toBeUndefined();
    r.tick(30);
    expect(r.state.name).toBe('AT_STATION');
  });

  it('#16b: WAITING reached by the heuristic, then an accurate fix back on the street (> 60 m from door and station) → S6 again', () => {
    const r = atStation();
    r.fixAt(at(0, -20));
    r.tick(CFG.UNDERGROUND_LOST_S);
    expect(r.state.name).toBe('WAITING');
    r.fixAt(at(0, -40)); // 30 m from the door: still near, no change
    expect(r.state.name).toBe('WAITING');
    r.freshGps();
    r.fixAt(at(0, -95), 10); // 85 m from the door and 95 m from the station point
    expect(r.state.name).toBe('AT_STATION');
    expect(r.state.legIndex).toBe(0);
    expect(r.state.locationMode).toBe('station');
    expect(r.state.waitingBy).toBeUndefined();
  });

  it('#16b does not apply to a WAITING confirmed by click, nor to a poor fix', () => {
    const r = atStation();
    r.click();
    expect(r.state.name).toBe('WAITING');
    expect(r.state.waitingBy).toBeUndefined();
    r.freshGps();
    r.fixAt(at(0, -95), 10);
    expect(r.state.name).toBe('WAITING');
    const h = atStation();
    h.fixAt(at(0, -20));
    h.tick(CFG.UNDERGROUND_LOST_S);
    h.freshGps();
    h.fixAt(at(0, -95), 45); // good (≤ 50 m) but not accurate enough (> EXIT_FIX_ACCURACY_M)
    expect(h.state.name).toBe('WAITING');
  });

  it('time heuristic: good fixes inside the 60 m radius for STATION_ACCESS_S', () => {
    const r = atStation();
    for (let i = 0; i < CFG.STATION_ACCESS_S + 2 && r.state.name === 'AT_STATION'; i++) {
      r.fixAt(at(0, -20 + (i % 3)));
      r.send({ type: 'tick', now: r.now });
    }
    expect(r.state.name).toBe('WAITING');
    expect(r.alerts.find((a) => a.kind === 'underground')?.data).toEqual({ by: 'time' });
  });

  it('GPS lost 100 m before the entrance: no heuristic (the user may still be walking)', () => {
    const r = atStation(240);
    r.fixAt(at(0, -110));
    r.tick(60);
    expect(r.state.name).toBe('AT_STATION');
    expect(undergroundBy(r.state, r.now, CFG)).toBeUndefined();
  });
});

// ─────────────────────────── §10.3 boarding ───────────────────────────

describe('boarding (§10.3): assumed with undo, confirmed by click or train-speed fixes', () => {
  function waiting(): Run {
    const it = rideTrip();
    const r = start(it, at(0, -350));
    r.state = { ...r.state, name: 'WAITING', legIndex: 1, target: { legIndex: 1, at: it.legs[1].start, realtime: false, locked: true } };
    r.now = it.legs[1].start - 10 * S;
    return r;
  }

  it('#18 assumed at departure + 30 s, announced with the undo window; menu 3 within 120 s → WAITING (S7)', () => {
    const r = waiting();
    r.tick(10 + CFG.BOARD_GRACE_S);
    expect(r.state.name).toBe('ON_BOARD');
    expect(r.state.ride?.boarded).toBe('assumed');
    expect(r.alerts.find((a) => a.kind === 'boarded_assumed')?.data).toEqual({ undoS: CFG.UNDO_BOARD_S });
    const view = buildView(r.state, viewCtx(r.now)) as OnBoardView;
    expect(view.assumed).toBe(true);
    const es = renderScreen(view, 'es').textContents;
    expect(es.foot).toContain('¿En el tren? Clic: sí');
    // hud-design S8: with boarding assumed every time carries `~`, the header arrival too.
    expect(es.hdr).toMatch(/Lleg\. ~\d\d:\d\d/);
    expect(renderScreen(view, 'en').textContents.hdr).toMatch(/ETA ~\d\d:\d\d/);
    expect(renderScreen({ ...view, assumed: false, estimated: false, offCheck: false }, 'es').textContents.hdr).not.toContain('~');
    r.tick(60);
    r.menu(3);
    expect(r.state.name).toBe('WAITING');
    expect(r.alerts.at(-1)).toMatchObject({ kind: 'next_train', data: { outcome: 'missed' } });
  });

  it('after UNDO_BOARD_S menu 3 answers "already on the metro"; a click confirms the boarding', () => {
    const r = waiting();
    r.tick(10 + CFG.BOARD_GRACE_S);
    r.tick(CFG.UNDO_BOARD_S + 1);
    r.menu(3);
    expect(r.state.name).toBe('ON_BOARD');
    expect(r.alerts.at(-1)).toMatchObject({ kind: 'next_train', data: { outcome: 'onTrain' } });
    r.click();
    expect(r.state.ride?.boarded).toBe('confirmed');
  });

  it('a good fix at train speed along the line confirms boarding (above-ground stretch)', () => {
    const r = waiting();
    r.fixAt(at(300, 20), 10, { speed: 4 });
    expect(r.state.name).toBe('WAITING');
    r.fixAt(at(320, 20), 10, { speed: 12 });
    expect(r.state.name).toBe('ON_BOARD');
    expect(r.state.ride?.boarded).toBe('confirmed');
  });
});

// ─────────────────────────── §11 on board ───────────────────────────

describe('on-board progress (§11): corrections, clamp window, snapping, re-anchor', () => {
  function onBoard(stops = 5): { r: Run; leg: Leg } {
    const it = rideTrip({ stops });
    const r = start(it, at(0, -350));
    board(r, 1, it.legs[1].start);
    return { r, leg: legAt(r.state, 1)! };
  }
  const arrival = (leg: Leg, at: number): Arrival => ({ line: leg.line!, headsign: leg.headsign!, at, realtime: true, source: 'tmb-imetro' });

  it('the poll of the next station moves δ halfway toward the matching train (A4: the countdown follows it)', () => {
    const { r, leg } = onBoard();
    r.tick(30);
    const est = rideEstimate(r.state.ride!, rideOffsets(leg), r.now, CFG);
    const expected = est.est[est.nextIndex];
    r.send({ type: 'arrivals', now: r.now, key: onboardKey(1, est.nextIndex), arrivals: [arrival(leg, expected + 60 * S)] });
    expect(r.state.ride?.deltaMs).toBe(30 * S);
    // The 2-min schedule says S1 is passed at T+2:20; the late train is still before it.
    const later = leg.start + 2 * MIN + 25 * S;
    const plain = rideEstimate({ t0: leg.start, deltaMs: 0 }, rideOffsets(leg), later, CFG);
    const fixed = rideEstimate(r.state.ride!, rideOffsets(leg), later, CFG);
    expect(fixed.stopsRemaining).toBe(plain.stopsRemaining + 1);
  });

  it('only a train within ±ONBOARD_MAX_CORRECTION_S of the estimate is ours; each step is clamped', () => {
    const { r, leg } = onBoard();
    const est = rideEstimate(r.state.ride!, rideOffsets(leg), r.now, CFG);
    const key = onboardKey(1, est.nextIndex);
    r.send({ type: 'arrivals', now: r.now, key, arrivals: [arrival(leg, est.est[1] + 121 * S)] });
    expect(r.state.ride?.deltaMs).toBe(0);
    r.send({ type: 'arrivals', now: r.now, key, arrivals: [arrival(leg, est.est[1] - 100 * S)] });
    expect(r.state.ride?.deltaMs).toBe(-50 * S);
    // A tighter clamp (tests can override the tunable): the half step is cut to it.
    const tight = new Run(r.state, r.now, { ...CFG, ONBOARD_MAX_CORRECTION_S: 20 });
    const e2 = rideEstimate(tight.state.ride!, rideOffsets(leg), tight.now, tight.cfg);
    tight.send({ type: 'arrivals', now: tight.now, key, arrivals: [arrival(leg, e2.est[1] + 19 * S)] });
    expect(tight.state.ride!.deltaMs - r.state.ride!.deltaMs).toBe(9500);
  });

  it('an uncovered line (L9/L10: `[]`) or another direction leaves the timetable alone', () => {
    const { r, leg } = onBoard();
    const key = onboardKey(1, 1);
    r.send({ type: 'arrivals', now: r.now, key, arrivals: [] });
    r.send({ type: 'arrivals', now: r.now, key, arrivals: [{ ...arrival(leg, r.now + 60 * S), headsign: 'Zona Universitària' }] });
    expect(r.state.ride?.deltaMs).toBe(0);
  });

  it('GPS: a good fix within 150 m of a stop ahead sets k and re-anchors (and confirms an assumed boarding)', () => {
    const { r, leg } = onBoard();
    r.state = { ...r.state, ride: { ...r.state.ride!, boarded: 'assumed' } };
    r.tick(60); // the estimate is between S0 and S1
    r.fixAt(at(1500 + 40, 30), 60); // degraded: ignored
    expect(rideEstimate(r.state.ride!, rideOffsets(leg), r.now, CFG).reached).toBe(0);
    r.fixAt(at(1500 + 40, 30), 20); // near S3
    const est = rideEstimate(r.state.ride!, rideOffsets(leg), r.now, CFG);
    expect(est.reached).toBe(3);
    expect(r.state.ride?.boarded).toBe('confirmed');
  });

  it('click "next stop" re-anchors from the estimate (A5)', () => {
    const { r, leg } = onBoard();
    r.tick(60);
    r.click();
    expect(rideEstimate(r.state.ride!, rideOffsets(leg), r.now, CFG).reached).toBe(1);
    expect(Math.abs(r.state.ride!.deltaMs + 60 * S)).toBeLessThan(50); // offsets are rounded to the ms
  });
});

// ─────────────────────────── §11.4 get-off ───────────────────────────

describe('get-off alert (§11.4; A1, A2, A6–A8)', () => {
  it('fires once on leaving stop n − 1 and prefetches the egress /walk from the exit; EXITING does not ask again', () => {
    const B: StationId = 'TMB:2';
    const it = rideTrip({ egressSteps: false });
    const r = start(it, at(0, -350), { [B]: { exits: [exitAt(B, 'East', at(2560, 0))] } });
    board(r, 1, it.legs[1].start);
    r.effects = [];
    r.tick(4 * 2 * 60 + CFG.DWELL_S - 2);
    expect(r.kinds()).not.toContain('get_off_next');
    r.tick(3);
    expect(r.kinds().filter((k) => k === 'get_off_next')).toHaveLength(1);
    const prefetch = fetchWalks(r.effects).filter((e) => e.legIndex === 2);
    expect(prefetch).toHaveLength(1);
    expect(prefetch[0].from).toEqual(at(2560, 0));
    expect(r.state.exit?.name).toBe('East');
    r.tick(2 * 60 + CFG.ALIGHT_GRACE_S);
    expect(r.state.name).toBe('EXITING');
    expect(fetchWalks(r.effects).filter((e) => e.legIndex === 2)).toHaveLength(1);
    expect(r.kinds().filter((k) => k === 'get_off_next')).toHaveLength(1);
  });

  it('§13 step 5: planner steps that start at the platform, exit picked by the engine 60 m away → the /walk from it; Leg.exit → none', () => {
    const B: StationId = 'TMB:2';
    const east = exitAt(B, 'East', at(2560, 0), 'stairs', undefined, 'OSM');
    const it = rideTrip({ egressSteps: true });
    const r = start(it, at(0, -350), { [B]: { exits: [east] } });
    board(r, 1, it.legs[1].start);
    r.tick(5 * 2 * 60 + CFG.ALIGHT_GRACE_S + 1);
    expect(r.state.name).toBe('EXITING');
    expect(fetchWalks(r.effects).filter((e) => e.legIndex === 2).map((e) => e.from)).toEqual([east.location]);
    const named = { ...it, legs: it.legs.map((l, i) => (i === 1 ? { ...l, exit: east } : l)) };
    const r2 = start(named, at(0, -350), { [B]: { exits: [east] } });
    board(r2, 1, named.legs[1].start);
    r2.tick(5 * 2 * 60 + CFG.ALIGHT_GRACE_S + 1);
    expect(fetchWalks(r2.effects).filter((e) => e.legIndex === 2)).toHaveLength(0);
  });

  it('a failed get-off prefetch is asked again at alight from the chosen exit (planner steps, OSM exit 60 m away)', () => {
    const B: StationId = 'TMB:2';
    const east = exitAt(B, 'East', at(2560, 0), 'stairs', undefined, 'OSM');
    const it = rideTrip({ egressSteps: true });
    const r = start(it, at(0, -350), { [B]: { exits: [east] } });
    board(r, 1, it.legs[1].start);
    r.effects = [];
    r.tick(4 * 2 * 60 + CFG.DWELL_S + 1);
    const prefetch = fetchWalks(r.effects).filter((e) => e.legIndex === 2);
    expect(prefetch).toHaveLength(1);
    r.send({ type: 'walkError', now: r.now, requestId: prefetch[0].requestId, code: 'UPSTREAM' });
    expect(r.state.walkReq?.['2']).toBeUndefined();
    r.tick(2 * 60 + CFG.ALIGHT_GRACE_S);
    expect(r.state.name).toBe('EXITING');
    const again = fetchWalks(r.effects).filter((e) => e.legIndex === 2);
    expect(again).toHaveLength(2);
    expect(again[1].from).toEqual(east.location);
    // An answered prefetch from the same exit is not asked again.
    const r2 = start(it, at(0, -350), { [B]: { exits: [east] } });
    board(r2, 1, it.legs[1].start);
    r2.effects = [];
    r2.tick(4 * 2 * 60 + CFG.DWELL_S + 1);
    const p2 = fetchWalks(r2.effects).filter((e) => e.legIndex === 2)[0];
    const route: WalkRoute = { from: east.location, to: at(2800, 200), geometry: encodePolyline([east.location, at(2800, 0), at(2800, 200)]), distanceM: 440, durationS: 330, steps: [] };
    r2.send({ type: 'walkResult', now: r2.now, requestId: p2.requestId, legIndex: 2, route });
    expect(r2.state.egressWalk?.applied).toBe(true);
    r2.tick(2 * 60 + CFG.ALIGHT_GRACE_S);
    expect(r2.state.name).toBe('EXITING');
    expect(fetchWalks(r2.effects).filter((e) => e.legIndex === 2)).toHaveLength(1);
  });

  it('a pending prefetch from one exit is superseded when another exit is chosen at alight', () => {
    const B: StationId = 'TMB:2';
    const it = rideTrip({ egressSteps: false });
    const r = start(it, at(0, -350), { [B]: { exits: [exitAt(B, 'East', at(2560, 0))] } });
    board(r, 1, it.legs[1].start);
    r.effects = [];
    r.tick(4 * 2 * 60 + CFG.DWELL_S + 1);
    expect(fetchWalks(r.effects).filter((e) => e.legIndex === 2)).toHaveLength(1);
    r.send({ type: 'stationData', now: r.now, stationId: B, exits: [exitAt(B, 'North', at(2500, 40))] });
    r.tick(2 * 60 + CFG.ALIGHT_GRACE_S);
    expect(r.state.name).toBe('EXITING');
    expect(r.state.exit?.name).toBe('North');
    const asks = fetchWalks(r.effects).filter((e) => e.legIndex === 2);
    expect(asks).toHaveLength(2);
    expect(asks[1].from).toEqual(at(2500, 40));
  });

  it('late station data on S10 picks the exit and asks the egress /walk from it', () => {
    const B: StationId = 'TMB:2';
    const it = rideTrip({ egressSteps: true });
    const r = start(it, at(0, -350));
    board(r, 1, it.legs[1].start);
    r.state = { ...r.state, stations: {} }; // the alighting station's data never came
    r.tick(5 * 2 * 60 + CFG.ALIGHT_GRACE_S + 1);
    expect(r.state.name).toBe('EXITING');
    expect(r.state.exit).toBeNull();
    r.effects = [];
    const east = exitAt(B, 'East', at(2560, 0), 'stairs', undefined, 'OSM');
    r.send({ type: 'stationData', now: r.now, stationId: B, exits: [east] });
    expect(r.state.exit?.name).toBe('East');
    expect(fetchWalks(r.effects).map((e) => [e.legIndex, e.from])).toEqual([[2, east.location]]);
  });

  it('A2: a one-stop ride fires at boarding', () => {
    const it = rideTrip({ stops: 1 });
    const r = start(it, at(0, -350));
    board(r, 1, it.legs[1].start);
    expect(r.kinds()).toContain('get_off_next');
  });

  it('A6: a ride ending in an in-station transfer shows the transfer variant, then TRANSFER (S9)', () => {
    const it = transferTrip(true);
    const r = start(it, at(0, -350));
    board(r, 1, it.legs[1].start);
    r.tick(4 * 2 * 60 + CFG.DWELL_S + 1);
    const view = buildView(r.state, viewCtx(r.now)) as OnBoardView;
    expect(view.getOff).toBe('next');
    expect(view.thenChange).toBe('L5');
    const text = renderScreen(view, 'es');
    expect(text.textContents.banner).toContain('▼ Bájate en la próxima · cambia a [L5]');
    expect(text.variant).toBe('getOff');
    r.tick(2 * 60 + CFG.ALIGHT_GRACE_S);
    expect(r.state.name).toBe('TRANSFER');
  });

  it('A7: paused across the alert but not the stop → the alert on resume; across the stop → EXITING asking to confirm', () => {
    const it = rideTrip();
    const r = start(it, at(0, -350));
    board(r, 1, it.legs[1].start);
    const r2 = new Run(r.state, r.now);
    // Resume 30 s after leaving stop 4: the alert now, still on board.
    r.now = it.legs[1].start + 8 * MIN + CFG.DWELL_S * S + 30 * S;
    r.send({ type: 'tick', now: r.now });
    expect(r.state.name).toBe('ON_BOARD');
    expect(r.kinds()).toContain('get_off_next');
    // Resume 5 min after the arrival: no late alert, EXITING flagged; the first click confirms.
    r2.now = it.legs[1].end + 5 * MIN;
    r2.send({ type: 'tick', now: r2.now });
    expect(r2.state.name).toBe('EXITING');
    expect(r2.state.alightAssumed).toBe(true);
    expect(r2.kinds()).not.toContain('get_off_next');
    const view = buildView(r2.state, viewCtx(r2.now)) as ExitScreenView;
    expect(renderScreen(view, 'en').textContents.foot).toContain('Got off? Click: yes');
    r2.click();
    expect(r2.state.name).toBe('EXITING');
    expect(r2.state.alightAssumed).toBeUndefined();
    r2.click();
    expect(r2.state.name).toBe('WALK');
  });

  it('A8: each alert once per leg, also after a persist / restore round trip of the state', () => {
    const it = rideTrip();
    const r = start(it, at(0, -350));
    board(r, 1, it.legs[1].start);
    r.tick(4 * 2 * 60 + CFG.DWELL_S + 5);
    expect(r.kinds().filter((k) => k === 'get_off_next')).toHaveLength(1);
    const restored = new Run(JSON.parse(JSON.stringify(r.state)) as JourneyState, r.now);
    restored.state = { ...restored.state, ride: { ...restored.state.ride!, getOffFired: false } };
    restored.tick(5);
    expect(restored.kinds()).not.toContain('get_off_next');
  });
});

// ─────────────────────────── §12 transfers ───────────────────────────

/** L3 A → D (5 stops) · walk at D · L5 D' → E (2 stops) · walk. `inStation`: D' = D, 120 m corridor; else a 600 m street walk. */
function transferTrip(inStation: boolean): Itinerary {
  const w0 = walkTo([at(0, -350), at(0, -5)], T0, 'Alfa');
  const l3 = subwayLeg(0, 5, w0.end + 4 * MIN, { from: 'TMB:1', to: 'TMB:4' });
  const corridor = inStation ? [at(2500, 0), at(2500, -120)] : [at(2500, 0), at(2800, 0), at(2800, -300)];
  const walk = walkLeg(corridor, inStation ? [{ i: 0, type: 'depart' }, { i: corridor.length - 1, type: 'arrive' }] : [{ i: 0, type: 'depart', street: 'Carrer de Provença' }, { i: 1, type: 'turn', direction: 'right', street: 'Carrer de Balmes' }, { i: 2, type: 'arrive' }], l3.end);
  const toId: StationId = inStation ? 'TMB:4' : 'TMB:5';
  const l5 = subwayLeg(inStation ? 2500 : 2800, 2, walk.end + 3 * MIN, { from: toId, to: 'TMB:6', line: 'L5', headsign: "Vall d'Hebron", y: inStation ? -120 : -300 });
  const last = walkTo([at(inStation ? 3500 : 3800, inStation ? -120 : -300), at(3600, -400)], l5.end);
  return itineraryOf([w0, l3, { ...walk, from: { ...walk.from, stationId: 'TMB:4' }, to: { ...walk.to, stationId: toId } }, l5, last]);
}

describe('transfers (§12)', () => {
  const rows: TransferInfo[] = [
    { stationId: 'TMB:4', fromLine: 'L3', toLine: 'L5', toStationId: 'TMB:9', minTransferS: 600, hint: { es: 'Otra estación', en: 'Another station' }, source: 'curated' },
    { stationId: 'TMB:4', fromLine: 'L3', toLine: 'L5', toStationId: 'TMB:4', minTransferS: 240, hint: { es: 'Sigue las indicaciones de la L5', en: 'Follow the signs for L5' }, source: 'curated' },
  ];

  it('in-station (same station): TRANSFER (S9) with the row of the next line\'s station, walking time and next trains', () => {
    const it = transferTrip(true);
    expect(isInStationTransfer(it, 2)).toBe(true);
    const r = start(it, at(0, -350), { 'TMB:4': { transfers: rows } });
    board(r, 1, it.legs[1].start);
    r.tick(5 * 2 * 60 + CFG.ALIGHT_GRACE_S + 1);
    expect(r.state.name).toBe('TRANSFER');
    expect(r.state.legIndex).toBe(3);
    expect(transferInfoFor(r.state)?.toStationId).toBe('TMB:4');
    expect(r.effects.some((e) => e.type === 'startRealtime' && e.legIndex === 3)).toBe(true);
    const view = buildView(r.state, viewCtx(r.now)) as TransferView;
    expect(view.walkMin).toBe(Math.max(1, Math.round((it.legs[2].end - it.legs[2].start) / MIN)));
    expect(view.arrivals.length).toBeGreaterThan(0);
    const es = renderScreen(view, 'es').textContents;
    expect(es.title).toBe("Cambia a [L5] → Vall d'Hebron");
    expect(es.detail).toContain('Sigue las indicaciones de la L5 · ~');
    expect(es.main).toMatch(/Próximo \[L5\]: ~?\d+min/);
  });

  it('out-of-station (a street walk with named streets): EXITING → WALK → AT_STATION, never S9', () => {
    const it = transferTrip(false);
    expect(isInStationTransfer(it, 2)).toBe(false);
    const r = start(it, at(0, -350));
    board(r, 1, it.legs[1].start);
    r.tick(5 * 2 * 60 + CFG.ALIGHT_GRACE_S + 1);
    expect(r.state.name).toBe('EXITING');
    r.click();
    expect(r.state.name).toBe('WALK');
    expect(r.state.legIndex).toBe(2);
    r.walkAlong(2, 0, 360);
    expect(r.state.name).toBe('AT_STATION');
    expect(r.state.legIndex).toBe(2);
  });

  it('SUBWAY → SUBWAY with no walk leg: TRANSFER leaves after max(TRANSFER_MIN_S, minTransferS × 1.2)', () => {
    const base = transferTrip(true);
    const legs = [base.legs[0], base.legs[1], { ...base.legs[3], from: { ...base.legs[3].from, stationId: 'TMB:4' as StationId } }, base.legs[4]];
    const it = itineraryOf(legs, 'it_test00000002');
    const r = start(it, at(0, -350), { 'TMB:4': { transfers: [rows[1]] } });
    board(r, 1, it.legs[1].start);
    r.tick(5 * 2 * 60 + CFG.ALIGHT_GRACE_S + 1);
    expect(r.state.name).toBe('TRANSFER');
    const since = r.state.transferStartedAt!;
    r.tick(Math.ceil(240 * CFG.TRANSFER_TIME_FACTOR) - Math.round((r.now - since) / S) - 1);
    expect(r.state.name).toBe('TRANSFER');
    r.tick(2);
    expect(r.state.name).toBe('WAITING');
  });

  it('SUBWAY → SUBWAY with nothing known (no walk leg, no TransferInfo row): TRANSFER_DEFAULT_S (180 s) × 1.2', () => {
    const base = transferTrip(true);
    const legs = [base.legs[0], base.legs[1], { ...base.legs[3], from: { ...base.legs[3].from, stationId: 'TMB:4' as StationId } }, base.legs[4]];
    const it = itineraryOf(legs, 'it_test00000003');
    const r = start(it, at(0, -350));
    board(r, 1, it.legs[1].start);
    r.tick(5 * 2 * 60 + CFG.ALIGHT_GRACE_S + 1);
    expect(r.state.name).toBe('TRANSFER');
    expect(transferTiming(r.state, r.state.transferStartedAt!, CFG).walkS).toBe(CFG.TRANSFER_DEFAULT_S);
    const since = r.state.transferStartedAt!;
    r.tick(Math.ceil(CFG.TRANSFER_DEFAULT_S * CFG.TRANSFER_TIME_FACTOR) - Math.round((r.now - since) / S) - 1);
    expect(r.state.name).toBe('TRANSFER');
    r.tick(2);
    expect(r.state.name).toBe('WAITING');
  });

  it('the exit preview on S7 / S8 is the street exit only (none before an in-station transfer)', () => {
    const it = transferTrip(true);
    const r = start(it, at(0, -350), { 'TMB:4': { exits: [exitAt('TMB:4', 'X', at(2550, 0))] } });
    board(r, 1, it.legs[1].start);
    const view = buildView(r.state, viewCtx(r.now)) as OnBoardView;
    expect(view.exit).toBeUndefined();
    expect(selectExit(r.state, 2, CFG)?.name).toBe('X'); // the rule itself still answers
  });
});
