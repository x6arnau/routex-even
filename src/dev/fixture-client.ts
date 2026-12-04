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
// - alerts: none
// Dev params honoured: latency=<ms>, hold=<route> (never answers), fail=<route>:<CODE>, net=offline.
import type {
  ArrivalsResponse,
  ExitsResponse,
  Itinerary,
  LatLon,
  Place,
  PlanResponse,
  TransfersResponse,
} from '../../shared/types';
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
  return { scenario, plan, exits, transfers, realtime };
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

  plan(time: number): PlanResponse {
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
    routing: { plan: (req) => answer('plan', () => data.plan(req.time)) },
    // No /walk fixtures yet (the synthetic plan carries steps): slice 3/5 adds recorded routes.
    walk: { walk: () => Promise.reject(new ProviderError('NOT_FOUND', 'no walk fixture')) },
    realtime: { arrivals: (station) => answer('realtime', () => data.arrivals(station, options.now())) },
    stations: {
      exits: (id) => answer('stations', () => data.exits(id, options.now())),
      transfers: (id) => answer('stations', () => data.transfers(id, options.now())),
    },
    alerts: { alerts: () => answer('alerts', () => ({ data: [], source: 'atm-alerts' as const, fetchedAt: options.now() })) },
  };
}
