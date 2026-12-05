// Slice 5 test helpers: a reference walk (east 300 m, then north 300 m) and a fix driver that
// moves a walker in 1 s steps through the real engine. Not a test file.
import { encodePolyline } from '../../../shared/polyline';
import type { Itinerary, LatLon, Leg } from '../../../shared/types';
import { DEFAULT_CONFIG, type EngineConfig } from '../../../src/engine/config';
import { bearingDeg } from '../../../src/engine/geo';
import { step } from '../../../src/engine/journey';
import type { Effect, EngineAlert, Fix, JourneyState, StepResult } from '../../../src/engine/types';
import { at, itineraryOf, startJourney, T0, walkLeg } from './helpers';

export const WALK_SPEED = 1.4;

/** East 300 m on Carrer A, left turn, north 300 m on Carrer B to the destination (the last leg). */
export function lWalk(start = T0): Itinerary {
  const leg = walkLeg(
    [at(0, 0), at(300, 0), at(300, 300)],
    [
      { type: 'depart', street: 'Carrer A', i: 0 },
      { type: 'turn', direction: 'left', street: 'Carrer B', i: 1 },
      { type: 'arrive', i: 2 },
    ],
    start,
  );
  return itineraryOf([leg], 'it_lwalk0000001');
}

/** A walk to a station (east 600 m to the L3 entrance), the ride and a final walk. */
export function walkToStation(start = T0): Itinerary {
  const walk = walkLeg([at(0, 0), at(600, 0)], [{ type: 'depart', street: 'Carrer A', i: 0 }, { type: 'enter_station', street: 'Entrada', i: 1 }], start, 'Espanya');
  const entrance = { id: 'TMB:1:1', stationId: 'TMB:1' as const, name: 'Entrada Reina', location: at(605, 5), kind: 'stairs' as const, source: 'TMB' as const };
  const subway: Leg = {
    mode: 'SUBWAY',
    from: { name: 'Espanya', location: at(610, 0), stationId: 'TMB:1', realtimeId: '322' },
    to: { name: 'Diagonal', location: at(2000, 1500), stationId: 'TMB:2', realtimeId: '328' },
    start: walk.end + 5 * 60_000,
    end: walk.end + 15 * 60_000,
    distanceM: 2000,
    geometry: encodePolyline([at(610, 0), at(2000, 1500)]),
    line: 'L3',
    headsign: 'Trinitat Nova',
    agency: 'TMB',
    intermediateStops: [],
    entrance,
  };
  const last = walkLeg([at(2000, 1500), at(2100, 1500)], [{ type: 'depart', i: 0 }, { type: 'arrive', i: 1 }], subway.end);
  return itineraryOf([{ ...walk, to: { ...walk.to, stationId: 'TMB:1', realtimeId: '322' } }, subway, last], 'it_station00001');
}

/** WALK on `itinerary` at T0 + 1 s, the walker at the leg start. */
export function walking(itinerary: Itinerary = lWalk()): JourneyState {
  return startJourney(itinerary, itinerary.legs[0].from.location).state;
}

export interface Walker {
  state: JourneyState;
  now: number;
  results: StepResult[];
  effects: Effect[];
  alerts: EngineAlert[];
  /** One fix per second at `east`/`north` (local metres), speed + course from the movement. */
  fixAt(east: number, north: number, extra?: Partial<Fix>): StepResult;
  /** A tick at the current time + `ms`. */
  tick(ms?: number): StepResult;
  send(event: Parameters<typeof step>[1]): StepResult;
}

export function walker(state: JourneyState, now = T0 + 2000, cfg: EngineConfig = DEFAULT_CONFIG): Walker {
  let last: LatLon | null = null;
  const w: Walker = {
    state,
    now,
    results: [],
    effects: [],
    alerts: [],
    send(event) {
      const r = step(w.state, event, cfg);
      w.state = r.state;
      w.results.push(r);
      w.effects.push(...r.effects);
      w.alerts.push(...r.alerts);
      return r;
    },
    fixAt(east, north, extra = {}) {
      w.now += 1000;
      const p = at(east, north);
      const heading = last ? bearingDeg(last, p) : undefined;
      const moved = last !== null && (Math.abs(last.lat - p.lat) > 1e-9 || Math.abs(last.lon - p.lon) > 1e-9);
      last = p;
      const fix: Fix = {
        latitude: p.lat,
        longitude: p.lon,
        accuracy: 8,
        timestamp: w.now,
        speed: moved ? WALK_SPEED : 0,
        ...(moved && heading !== undefined ? { heading } : {}),
        ...extra,
      };
      return w.send({ type: 'fix', now: w.now, fix });
    },
    tick(ms = 0) {
      w.now += ms;
      return w.send({ type: 'tick', now: w.now });
    },
  };
  return w;
}

/** Walks east along y = `north` from `from` to `to` metres in 1.4 m steps (one fix per second). */
export function walkEast(w: Walker, from: number, to: number, north = 0): void {
  for (let x = from; x <= to + 1e-6; x += WALK_SPEED) w.fixAt(x, north);
}
