// Itinerary post-processing shared by the planner adapters (api-contract §2.8, §4.2, §4.6):
// deterministic ids, ranking, and entrance/exit attachment from the station's exits.
import { haversineM } from '../../shared/geo';
import type { Itinerary, Leg, Maneuver, StationExit } from '../../shared/types';
import { normalizeStationName } from './station-index';

/** Max distance between an ENTER/EXIT_STATION step and the access it names when names differ. */
export const EXIT_STEP_MATCH_M = 60;

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Transit-leg signature (§2.8): `line|from.stationId|to.stationId|start` per SUBWAY leg, ';'-joined. */
export function itinerarySignature(legs: readonly Leg[]): string {
  const transit = legs.filter((l) => l.mode === 'SUBWAY');
  if (transit.length) return transit.map((l) => `${l.line ?? ''}|${l.from.stationId ?? ''}|${l.to.stationId ?? ''}|${l.start}`).join(';');
  const first = legs[0];
  const last = legs[legs.length - 1];
  const p = (x: { lat: number; lon: number }) => `${x.lat.toFixed(5)},${x.lon.toFixed(5)}`;
  return `walk|${p(first.from.location)}|${p(last.to.location)}|${first.start}`;
}

export async function itineraryId(legs: readonly Leg[]): Promise<string> {
  return `it_${(await sha256Hex(itinerarySignature(legs))).slice(0, 12)}`;
}

/** Departures: earliest arrival, then fewer transfers, then less walking (§4.2). arriveBy: latest departure first. */
export function rankItineraries(list: readonly Itinerary[], arriveBy = false): Itinerary[] {
  const seen = new Set<string>();
  const unique = list.filter((it) => (seen.has(it.id) ? false : (seen.add(it.id), true)));
  return unique.sort((a, b) =>
    arriveBy
      ? b.departure - a.departure || a.transfers - b.transfers || a.walkDistanceM - b.walkDistanceM
      : a.arrival - b.arrival || a.transfers - b.transfers || a.walkDistanceM - b.walkDistanceM,
  );
}

/** The access a planner ENTER/EXIT_STATION maneuver names: same name, else nearest within 60 m. */
export function matchExit(step: Maneuver | undefined, exits: readonly StationExit[] | undefined): StationExit | undefined {
  if (!step || !exits?.length) return undefined;
  if (step.street) {
    const wanted = normalizeStationName(step.street);
    const byName = exits.find((e) => normalizeStationName(e.name) === wanted);
    if (byName) return byName;
  }
  let best: StationExit | undefined;
  let bestD = EXIT_STEP_MATCH_M;
  for (const e of exits) {
    const d = haversineM(e.location, step.location);
    if (d <= bestD) {
      bestD = d;
      best = e;
    }
  }
  return best;
}

/** The ENTER_STATION maneuver of the walk leg before a SUBWAY leg, and the EXIT_STATION of the one after. */
export function stationSteps(legs: readonly Leg[], i: number): { enter?: Maneuver; exit?: Maneuver } {
  const prev = legs[i - 1];
  const next = legs[i + 1];
  const enter = prev?.mode === 'WALK' ? [...(prev.steps ?? [])].reverse().find((m) => m.type === 'enter_station') : undefined;
  const exit = next?.mode === 'WALK' ? (next.steps ?? []).find((m) => m.type === 'exit_station') : undefined;
  return { ...(enter ? { enter } : {}), ...(exit ? { exit } : {}) };
}

/** Station ids whose exits are needed to resolve entrances/exits (TMB only until slice 6). */
export function stationsNeedingExits(itineraries: readonly Itinerary[]): string[] {
  const ids = new Set<string>();
  for (const it of itineraries) {
    it.legs.forEach((leg, i) => {
      if (leg.mode !== 'SUBWAY') return;
      const { enter, exit } = stationSteps(it.legs, i);
      if (enter && leg.from.stationId?.startsWith('TMB:')) ids.add(leg.from.stationId);
      if (exit && leg.to.stationId?.startsWith('TMB:')) ids.add(leg.to.stationId);
    });
  }
  return [...ids].sort();
}

/** Sets Leg.entrance / Leg.exit from the named steps and the stations' exits (when known). */
export function attachExits(itineraries: readonly Itinerary[], exitsByStation: ReadonlyMap<string, readonly StationExit[]>): Itinerary[] {
  return itineraries.map((it) => ({
    ...it,
    legs: it.legs.map((leg, i) => {
      if (leg.mode !== 'SUBWAY') return leg;
      const { enter, exit } = stationSteps(it.legs, i);
      const entrance = leg.from.stationId ? matchExit(enter, exitsByStation.get(leg.from.stationId)) : undefined;
      const leave = leg.to.stationId ? matchExit(exit, exitsByStation.get(leg.to.stationId)) : undefined;
      return { ...leg, ...(entrance ? { entrance } : {}), ...(leave ? { exit: leave } : {}) };
    }),
  }));
}
