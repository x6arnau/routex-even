// Test helpers: small synthetic legs in Barcelona (metre-level maths at 41.4° N) and an engine
// driver. Not a test file (no `.test.ts`).
import { encodePolyline } from '../../../shared/polyline';
import type { Itinerary, LatLon, Leg, Maneuver, Place, PlanResponse } from '../../../shared/types';
import { projection } from '../../../src/engine/geo';
import { initialState, step } from '../../../src/engine/journey';
import type { EngineAlert, EngineEvent, Fix, JourneyState, StepResult } from '../../../src/engine/types';
import planJson from '../../fixtures/expected/plan/espanya-sagrada.json';

export const ORIGIN: LatLon = { lat: 41.39, lon: 2.16 };
export const PROJ = projection(ORIGIN);
export const T0 = Date.UTC(2026, 11, 4, 17, 5, 0); // 18:05 Madrid

/** Point `east`/`north` metres from ORIGIN. */
export function at(east: number, north: number): LatLon {
  return PROJ.toLatLon([east, north]);
}

export function fix(p: LatLon, now: number, accuracy = 5, extra: Partial<Fix> = {}): Fix {
  return { latitude: p.lat, longitude: p.lon, accuracy, timestamp: now, ...extra };
}

export function walkLeg(points: LatLon[], steps: Array<Omit<Maneuver, 'location' | 'distanceM'> & { i: number }>, start = T0, toName = ''): Leg {
  let length = 0;
  const cum = [0];
  for (let i = 1; i < points.length; i++) {
    const [ax, ay] = PROJ.toXY(points[i - 1]);
    const [bx, by] = PROJ.toXY(points[i]);
    length += Math.hypot(bx - ax, by - ay);
    cum.push(length);
  }
  return {
    mode: 'WALK',
    from: { name: '', location: points[0] },
    to: { name: toName, location: points[points.length - 1] },
    start,
    end: start + Math.round((length / 1.3) * 1000),
    distanceM: Math.round(length),
    geometry: encodePolyline(points),
    steps: steps.map(({ i, ...s }, k) => ({ ...s, location: points[i], geometryIndex: i, distanceM: Math.round((cum[steps[k + 1]?.i ?? i] ?? cum[i]) - cum[i]) })),
  };
}

export function itineraryOf(legs: Leg[], id = 'it_test00000001'): Itinerary {
  const walk = legs.filter((l) => l.mode === 'WALK');
  return {
    id,
    departure: legs[0].start,
    arrival: legs[legs.length - 1].end,
    durationS: Math.round((legs[legs.length - 1].end - legs[0].start) / 1000),
    walkDistanceM: walk.reduce((s, l) => s + l.distanceM, 0),
    transfers: Math.max(0, legs.filter((l) => l.mode === 'SUBWAY').length - 1),
    legs,
    summary: legs.filter((l) => l.mode === 'SUBWAY').map((l) => l.line).join(' » '),
    planner: 'tmb-planner',
  };
}

export const PLACE: Place = { id: 'photon:test', name: 'Test place', label: 'Test place', location: ORIGIN, kind: 'poi', source: 'photon' };

/** The synthetic Espanya → Sagrada Família plan (scripts/make-synthetic-journey.ts). */
export const PLAN = planJson as unknown as PlanResponse;

export interface Drive {
  state: JourneyState;
  names: string[];
  alerts: EngineAlert[];
  results: StepResult[];
}

/** Applies events, recording the state-name sequence (deduplicated), alerts and results. */
export function drive(start: JourneyState, events: readonly EngineEvent[]): Drive {
  let state = start;
  const names = [state.name as string];
  const alerts: EngineAlert[] = [];
  const results: StepResult[] = [];
  for (const e of events) {
    const r = step(state, e);
    results.push(r);
    state = r.state;
    alerts.push(...r.alerts);
    if (names[names.length - 1] !== state.name) names.push(state.name);
  }
  return { state, names, alerts, results };
}

/** The id of the /plan request `state` is waiting for (PLANNING). */
export function planReq(state: JourneyState): number {
  if (state.planReq === undefined) throw new Error(`no pending plan in ${state.name}`);
  return state.planReq;
}

/** IDLE with a fix → PLANNING → READY with `itinerary` → routeChosen. */
export function startJourney(itinerary: Itinerary, fixAt: LatLon, now = T0): Drive {
  const first = drive(initialState(now), [
    { type: 'fix', now, fix: fix(fixAt, now) },
    { type: 'destinationSelected', now, place: { ...PLACE, location: itinerary.legs[itinerary.legs.length - 1].to.location } },
  ]);
  const rest = drive(first.state, [
    { type: 'planResult', now, requestId: planReq(first.state), itineraries: [itinerary] },
    { type: 'routeChosen', now: now + 1000, itineraryId: itinerary.id },
  ]);
  return {
    state: rest.state,
    names: [...first.names, ...rest.names.slice(1)],
    alerts: [...first.alerts, ...rest.alerts],
    results: [...first.results, ...rest.results],
  };
}
