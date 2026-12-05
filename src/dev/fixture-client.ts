// Dev fixture client (`fixtures=client`, implied by `scenario=<id>`): implements the provider
// interfaces from tests/fixtures/** JSON loaded lazily with import.meta.glob. No fetch, no Worker,
// no keys. The fixture layer lives in the client, so the Worker needs no fixture mode
// (no X-Routex-Fixture header).
//
// - plan: the scenario's recorded/synthetic plan, re-timed so it departs at the request time
// - stations: expected/stations/<TMB-ID>.exits.json / .transfers.json
// - realtime: the recorded answer (expected/realtime/metro-<code>.json, fgc-<stop>.json) while the
//   clock is within RECORDED_REALTIME_WINDOW_MS of its capture, else synth-arrivals.ts from the
//   last plan served (L9/L10: `[]`, as the real Worker answers; the engine then uses the schedule)
// - walk: a recorded route (expected/walk/*.json) whose ends are within 30 m of the request, else
//   a synthetic route: from the request origin back to the served plan's walk leg that ends at
//   the requested target (30 m ahead of the nearest point), then along that leg with its own
//   steps (a stand-in for the router, labelled like one); with no such leg a straight line
//   (`source: 'derived'`, the HUD marks it `~`)
// - alerts: none; with `alerts=demo` the deterministic demoAlerts() (slice 10)
// - a re-plan (/plan from a point away from the scenario origin, #8b / #11): each recorded option
//   cut at the leg nearest the request origin (replanFrom), re-timed to the request
// Dev params honoured: latency=<ms>, hold=<route> (never answers), fail=<route>:<CODE>, net=offline, alerts=demo.
import { straightLineManeuvers } from '../../shared/maneuvers';
import { decodePolyline, encodePolyline } from '../../shared/polyline';
import type {
  AlertsResponse,
  ArrivalsResponse,
  ExitsResponse,
  Itinerary,
  LatLon,
  Maneuver,
  Place,
  PlanResponse,
  ServiceAlert,
  TransfersResponse,
  WalkResponse,
} from '../../shared/types';
import { haversineM, lineGeom, nearestOnLine, pointAt } from '../engine/geo';
import { ProviderError, type Providers, type ProviderErrorCode, type StationRef } from '../data/providers';
import type { TraceFile } from '../location/mock-gps';
import { DEV_SENTINEL } from './sentinel';
import { synthArrivals } from './synth-arrivals';

export const FIXTURE_CLIENT_MARKER = DEV_SENTINEL;

export interface ScenarioDef {
  meta: { id: string; synthetic: boolean; source?: string };
  /** ISO start time (fake clock start). */
  start: string;
  origin: { name: string; location: LatLon };
  destination: Place;
  /** Plan fixture id (expected/plan/<id>.json). */
  plan: string;
  /** Route option the scenario user picks (index into the plan; default 0). */
  option?: number;
  stations: string[];
  seed: {
    places: { home?: Place; work?: Place; favourites: Place[] };
    recents: Place[];
  };
}

type Loader<T> = Record<string, () => Promise<T>>;

const SCENARIOS = import.meta.glob<ScenarioDef>('../../tests/fixtures/scenarios/*.json', { import: 'default' }) as Loader<ScenarioDef>;
const PLANS = import.meta.glob<PlanResponse>('../../tests/fixtures/expected/plan/*.json', { import: 'default' }) as Loader<PlanResponse>;
const STATIONS = import.meta.glob<ExitsResponse | TransfersResponse>('../../tests/fixtures/expected/stations/*.json', { import: 'default' }) as Loader<
  ExitsResponse | TransfersResponse
>;
const TRACES = import.meta.glob<TraceFile>('../../tests/fixtures/traces/*.json', { import: 'default' }) as Loader<TraceFile>;
const REALTIME = import.meta.glob<ArrivalsResponse>('../../tests/fixtures/expected/realtime/*.json', { import: 'default' }) as Loader<ArrivalsResponse>;
const WALKS = import.meta.glob<WalkResponse>('../../tests/fixtures/expected/walk/*.json', { import: 'default' }) as Loader<WalkResponse>;

/** A recorded /walk answer serves a request whose ends are this close (m). */
export const WALK_MATCH_M = 30;
/** The synthetic reroute rejoins the planned leg this far ahead of the nearest point (m). */
export const WALK_REJOIN_AHEAD_M = 30;
/** Speed of synthetic walk durations (api-contract §5.6). */
const DERIVED_SPEED_MPS = 1.3;

/** A recorded real-time answer is served while the fake clock is this close to its capture. */
export const RECORDED_REALTIME_WINDOW_MS = 10 * 60_000;

function byName<T>(loaders: Loader<T>, file: string): (() => Promise<T>) | undefined {
  const key = Object.keys(loaders).find((k) => k.endsWith(`/${file}`));
  return key ? loaders[key] : undefined;
}

export function stationFileId(stationId: string): string {
  return stationId.replace(':', '-');
}

export interface FixtureSet {
  scenario: ScenarioDef;
  plan: PlanResponse;
  exits: Record<string, ExitsResponse>;
  transfers: Record<string, TransfersResponse>;
  /** Recorded real-time answers by file id (`metro-518`, `fgc-GR`). */
  realtime: Record<string, ArrivalsResponse>;
  /** Recorded /walk goldens (expected/walk/*.json). */
  walks?: WalkResponse[];
}

export async function loadScenario(id: string): Promise<FixtureSet> {
  const loadScenarioDef = byName(SCENARIOS, `${id}.json`);
  if (!loadScenarioDef) throw new Error(`unknown scenario ${id}`);
  const scenario = await loadScenarioDef();
  const loadPlan = byName(PLANS, `${scenario.plan}.json`);
  if (!loadPlan) throw new Error(`missing plan fixture ${scenario.plan}`);
  const plan = await loadPlan();
  const exits: Record<string, ExitsResponse> = {};
  const transfers: Record<string, TransfersResponse> = {};
  for (const stationId of scenario.stations) {
    const ex = byName(STATIONS, `${stationFileId(stationId)}.exits.json`);
    const tr = byName(STATIONS, `${stationFileId(stationId)}.transfers.json`);
    if (ex) exits[stationId] = (await ex()) as ExitsResponse;
    if (tr) transfers[stationId] = (await tr()) as TransfersResponse;
  }
  const realtime: Record<string, ArrivalsResponse> = {};
  for (const [file, load] of Object.entries(REALTIME)) realtime[file.slice(file.lastIndexOf('/') + 1).replace(/\.json$/, '')] = await load();
  const walks: WalkResponse[] = [];
  for (const [file, load] of Object.entries(WALKS)) if (!file.endsWith('.meta.json')) walks.push(await load());
  return { scenario, plan, exits, transfers, realtime, walks };
}

/** File id of the recorded real-time answer for a station ref. */
export function realtimeFileId(station: StationRef): string {
  return station.agency === 'TMB' ? `metro-${station.stationCode}` : `fgc-${station.stopId}`;
}

export async function loadTrace(id: string): Promise<TraceFile | undefined> {
  const loader = byName(TRACES, `${id}.json`);
  return loader ? loader() : undefined;
}

/** Shifts every instant of an itinerary by `deltaMs` (plans are re-timed to the request). */
export function shiftItinerary(it: Itinerary, deltaMs: number): Itinerary {
  if (deltaMs === 0) return it;
  return {
    ...it,
    departure: it.departure + deltaMs,
    arrival: it.arrival + deltaMs,
    legs: it.legs.map((leg) => ({
      ...leg,
      start: leg.start + deltaMs,
      end: leg.end + deltaMs,
      ...(leg.intermediateStops ? { intermediateStops: leg.intermediateStops.map((s) => (s.at === undefined ? s : { ...s, at: s.at + deltaMs })) } : {}),
    })),
  };
}

/** Synchronous fixture answers (the replay harness uses these directly; providers wrap them). */
export class FixtureData {
  private lastPlan: Itinerary[];

  constructor(readonly set: FixtureSet) {
    this.lastPlan = set.plan.data;
  }

  get scenario(): ScenarioDef {
    return this.set.scenario;
  }

  get startMs(): number {
    return Date.parse(this.set.scenario.start);
  }

  plan(time: number, from?: LatLon): PlanResponse {
    const origin = this.set.scenario.origin.location;
    if (from && haversineM(from, origin) > REPLAN_AWAY_M) {
      // A re-plan mid-journey: the recorded options from the leg nearest the request origin on.
      const data = this.set.plan.data.map((it) => replanFrom(it, from, time)).filter((it): it is Itinerary => it !== null);
      if (data.length) {
        this.lastPlan = data;
        return { ...this.set.plan, data, fetchedAt: time };
      }
    }
    const first = this.set.plan.data[0];
    const delta = first ? Math.floor((time - first.departure) / 1000) * 1000 : 0;
    const data = delta > 0 ? this.set.plan.data.map((it) => shiftItinerary(it, delta)) : this.set.plan.data;
    this.lastPlan = data;
    return { ...this.set.plan, data, fetchedAt: time };
  }

  exits(stationId: string, now: number): ExitsResponse {
    const hit = this.set.exits[stationId];
    return hit ? { ...hit, fetchedAt: now } : { data: [], source: 'tmb-transit', fetchedAt: now };
  }

  transfers(stationId: string, now: number): TransfersResponse {
    const hit = this.set.transfers[stationId];
    return hit ? { ...hit, fetchedAt: now } : { data: [], source: 'curated', fetchedAt: now };
  }

  /** /walk: a recorded route near both ends, else the synthetic rejoin route, else a straight line (see the header). */
  walk(from: LatLon, to: LatLon, now: number): WalkResponse {
    const recorded = (this.set.walks ?? []).find((w) => haversineM(w.data.from, from) <= WALK_MATCH_M && haversineM(w.data.to, to) <= WALK_MATCH_M);
    if (recorded) return { ...recorded, fetchedAt: now };
    const legs = this.lastPlan.flatMap((it) => it.legs).filter((l) => l.mode === 'WALK');
    const leg = legs.find((l) => {
      const pts = decodePolyline(l.geometry, 6);
      const end = pts[pts.length - 1] ?? l.to.location;
      return haversineM(end, to) <= WALK_MATCH_M || haversineM(l.to.location, to) <= WALK_MATCH_M;
    });
    if (leg) return { data: rejoinRoute(from, to, decodePolyline(leg.geometry, 6), leg.steps ?? []), source: 'valhalla', fetchedAt: now };
    const distanceM = Math.round(haversineM(from, to));
    return {
      data: { from, to, distanceM, durationS: Math.round(distanceM / DERIVED_SPEED_MPS), geometry: encodePolyline([from, to], 6), steps: straightLineManeuvers(from, to) },
      source: 'derived',
      fetchedAt: now,
    };
  }

  /** The recorded answer within its window (past trains dropped), else synthetic arrivals. */
  arrivals(station: StationRef, now: number): ArrivalsResponse {
    const recorded = this.set.realtime?.[realtimeFileId(station)];
    if (recorded && Math.abs(now - recorded.fetchedAt) <= RECORDED_REALTIME_WINDOW_MS) {
      return { ...recorded, data: recorded.data.filter((a) => a.at >= now - 30_000) };
    }
    const data = synthArrivals(this.lastPlan, station.agency === 'TMB' ? station.stationCode : station.stopId, now);
    return { data, source: station.agency === 'FGC' ? 'fgc-gtfsrt' : 'tmb-imetro', fetchedAt: now };
  }
}

export interface FixtureClientOptions {
  now: () => number;
  latencyMs?: number;
  /** Route that never answers (e.g. `plan`, to keep S3 loading on screen). */
  hold?: string;
  fail?: { route: string; code: string };
  offline?: boolean;
  /** `alerts=demo`: demoAlerts() in this language instead of none. */
  alertsDemo?: { lang: () => 'es' | 'en' };
}

type Route = 'plan' | 'walk' | 'realtime' | 'stations' | 'alerts';

export function createFixtureProviders(data: FixtureData, options: FixtureClientOptions): Providers {
  const answer = <T>(route: Route, produce: () => T): Promise<T> => {
    if (options.offline) return Promise.reject(new ProviderError('OFFLINE', 'net=offline'));
    if (options.fail?.route === route) return Promise.reject(new ProviderError(options.fail.code as ProviderErrorCode, `fail=${route}`));
    if (options.hold === route) return new Promise<T>(() => {});
    const latency = options.latencyMs ?? 0;
    if (latency <= 0) return Promise.resolve().then(produce);
    return new Promise<T>((resolve) => setTimeout(() => resolve(produce()), latency));
  };
  return {
    name: `fixtures:${data.scenario.meta.id}`,
    routing: { plan: (req) => answer('plan', () => data.plan(req.time, req.from)) },
    walk: { walk: (from, to) => answer('walk', () => data.walk(from, to, options.now())) },
    realtime: { arrivals: (station) => answer('realtime', () => data.arrivals(station, options.now())) },
    stations: {
      exits: (id) => answer('stations', () => data.exits(id, options.now())),
      transfers: (id) => answer('stations', () => data.transfers(id, options.now())),
    },
    alerts: {
      alerts: (lines) =>
        answer('alerts', (): AlertsResponse => {
          const now = options.now();
          const data = options.alertsDemo ? demoAlerts(now, options.alertsDemo.lang()).filter((a) => a.lines.some((l) => lines.includes(l))) : [];
          return { data, source: 'merged', fetchedAt: now };
        }),
    },
  };
}

/**
 * Synthetic reroute (dev): straight from `from` to the point WALK_REJOIN_AHEAD_M ahead of its
 * projection on the planned leg, then the rest of the leg with the leg's own later steps.
 */
export function rejoinRoute(from: LatLon, to: LatLon, points: readonly LatLon[], steps: readonly Maneuver[]): WalkResponse['data'] {
  const geom = lineGeom(points);
  const near = nearestOnLine(geom, geom.proj.toXY(from));
  const s1 = Math.min(geom.length, near.s + WALK_REJOIN_AHEAD_M);
  let cut = 0;
  while (cut < geom.cum.length - 1 && geom.cum[cut] <= s1) cut++;
  const rest = points.slice(cut);
  const route: LatLon[] = [from, pointAt(geom, s1), ...rest];
  const last = route[route.length - 1];
  if (haversineM(last, to) > 5) route.push(to);
  // Points of the new route: 0 = from, 1 = rejoin point, k ≥ 2 = points[cut + k − 2].
  const later = steps
    .filter((m) => m.geometryIndex !== undefined && m.geometryIndex >= cut && m.type !== 'depart')
    .map((m) => ({ ...m, geometryIndex: (m.geometryIndex as number) - cut + 2 }));
  const cum = [0];
  for (let i = 1; i < route.length; i++) cum.push(cum[i - 1] + haversineM(route[i - 1], route[i]));
  const list: Maneuver[] = [{ type: 'depart', distanceM: 0, location: from, geometryIndex: 0 }, ...later];
  if (list[list.length - 1].type !== 'arrive' && list[list.length - 1].type !== 'enter_station') list.push({ type: 'arrive', distanceM: 0, location: route[route.length - 1], geometryIndex: route.length - 1 });
  for (let i = 0; i < list.length; i++) {
    const a = list[i].geometryIndex ?? 0;
    const b = list[i + 1]?.geometryIndex ?? route.length - 1;
    list[i] = { ...list[i], distanceM: Math.max(0, Math.round(cum[b] - cum[a])) };
  }
  const distanceM = Math.round(cum[cum.length - 1]);
  return { from, to, distanceM, durationS: Math.round(distanceM / DERIVED_SPEED_MPS), geometry: encodePolyline(route, 6), steps: list };
}

/** A /plan from farther than this from the scenario origin is a re-plan (fixture client). */
export const REPLAN_AWAY_M = 150;
/** A re-plan origin farther than this from every leg of an option drops the option. */
const REPLAN_MATCH_M = 600;
/** The first train of a re-plan that starts on a platform leaves this long after the request. */
const REPLAN_TRAIN_IN_MS = 90_000;

/**
 * Dev re-plan (#8b / #11): the option from the leg nearest `from` on (distance to the leg shape or
 * its start). A walk leg becomes the rest of its shape from `from` (no steps: the engine asks
 * /walk, which the fixture client answers along it); a metro leg keeps its stops and leaves
 * REPLAN_TRAIN_IN_MS after `time`. The legs are re-timed to the request; the id gets a `r<leg>`
 * suffix (the same option re-planned from elsewhere is another itinerary). Null when `from` is
 * nowhere near the option.
 */
export function replanFrom(it: Itinerary, from: LatLon, time: number): Itinerary | null {
  let best = { i: -1, d: Number.POSITIVE_INFINITY, s: 0 };
  it.legs.forEach((leg, i) => {
    const pts = decodePolyline(leg.geometry, 6);
    if (pts.length >= 2) {
      const g = lineGeom(pts);
      const n = nearestOnLine(g, g.proj.toXY(from));
      if (n.d < best.d) best = { i, d: n.d, s: n.s };
    }
    const d0 = haversineM(leg.from.location, from);
    if (d0 < best.d) best = { i, d: d0, s: 0 };
  });
  if (best.i < 0 || best.d > REPLAN_MATCH_M) return null;
  const legs = it.legs.slice(best.i).map((l) => ({ ...l }));
  const first = legs[0];
  let delta: number;
  if (first.mode === 'WALK') {
    const pts = decodePolyline(first.geometry, 6);
    const g = lineGeom(pts);
    let cut = 0;
    while (cut < g.cum.length - 1 && g.cum[cut] <= best.s) cut++;
    const route = [from, ...pts.slice(cut)];
    let distanceM = 0;
    for (let k = 1; k < route.length; k++) distanceM += haversineM(route[k - 1], route[k]);
    const plannedS = (first.end - first.start) / 1000;
    const durationS = Math.max(30, Math.round(first.distanceM > 0 ? (plannedS * distanceM) / first.distanceM : distanceM / DERIVED_SPEED_MPS));
    const { steps: _steps, ...rest } = first;
    legs[0] = { ...rest, from: { ...first.from, location: from }, geometry: encodePolyline(route, 6), distanceM: Math.round(distanceM), end: first.start + durationS * 1000 };
    delta = time - first.start;
  } else {
    delta = time + REPLAN_TRAIN_IN_MS - first.start;
  }
  const shifted = shiftItinerary({ ...it, legs, departure: legs[0].start, arrival: legs[legs.length - 1].end }, Math.round(delta / 1000) * 1000);
  const subway = shifted.legs.filter((l) => l.mode === 'SUBWAY');
  return {
    ...shifted,
    id: `${it.id}r${best.i}`,
    departure: shifted.legs[0].start,
    arrival: shifted.legs[shifted.legs.length - 1].end,
    durationS: Math.round((shifted.legs[shifted.legs.length - 1].end - shifted.legs[0].start) / 1000),
    walkDistanceM: Math.round(shifted.legs.filter((l) => l.mode === 'WALK').reduce((sum, l) => sum + l.distanceM, 0)),
    transfers: Math.max(0, subway.length - 1),
    summary: subway.map((l) => l.line).join(' » '),
  };
}

/**
 * `alerts=demo` (slice 10): three deterministic alerts around the injected clock, for the
 * espanya-sagrada journey (L3 » L5): a severe one on L5 (P2, re-plan proposed), a warning on L3
 * (P6) and an info one on L4, which no option of that scenario uses (S1 count only). Texts in the
 * HUD language, as the Worker answers `lang=`.
 */
export function demoAlerts(now: number, lang: 'es' | 'en'): ServiceAlert[] {
  const from = now - 30 * 60_000;
  const to = now + 3 * 3600_000;
  const es = lang === 'es';
  return [
    {
      id: 'atm-alerts:demo-l5',
      lines: ['L5'],
      header: es ? 'Sin servicio Diagonal - Sagrada Família' : 'No service Diagonal - Sagrada Família',
      description: es
        ? 'Por una incidencia técnica no hay servicio entre Diagonal y Sagrada Família. Usa la L2 o la L4 como alternativa. Previsión de restablecimiento: 20:30.'
        : 'Due to a technical incident there is no service between Diagonal and Sagrada Família. Use L2 or L4 instead. Service expected back by 20:30.',
      activeFrom: from,
      activeTo: to,
      severity: 'severe',
      source: 'atm-alerts',
    },
    {
      id: 'atm-alerts:demo-l3',
      lines: ['L3'],
      header: es ? 'Frecuencia reducida por obras' : 'Reduced frequency for works',
      description: es ? 'Trenes cada 8 min entre Paral·lel y Diagonal hasta el domingo.' : 'Trains every 8 min between Paral·lel and Diagonal until Sunday.',
      activeFrom: from,
      activeTo: to,
      severity: 'warning',
      source: 'atm-alerts',
    },
    {
      id: 'atm-alerts:demo-l4',
      lines: ['L4'],
      header: es ? 'Ascensor fuera de servicio en Urquinaona' : 'Lift out of service at Urquinaona',
      description: '',
      activeFrom: from,
      activeTo: to,
      severity: 'info',
      source: 'atm-alerts',
    },
  ];
}
