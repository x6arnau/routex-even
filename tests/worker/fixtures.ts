// Recorded upstream fixtures for the worker tests, loaded eagerly through Vite's glob import
// (no node:fs in the Worker tsconfig), plus a fetch mock that answers TMB URLs from them.
import { vi } from 'vitest';
import type { TmbPlanResponse } from '../../server/providers/tmb-planner';
import type { Env } from '../../server/types';

const planner = import.meta.glob<unknown>('../fixtures/tmb/planner/*.json', { eager: true, import: 'default' });
const valhalla = import.meta.glob<unknown>('../fixtures/valhalla/*.json', { eager: true, import: 'default' });
const osrm = import.meta.glob<unknown>('../fixtures/osrm/*.json', { eager: true, import: 'default' });
const transitous = import.meta.glob<unknown>('../fixtures/transitous/*.json', { eager: true, import: 'default' });
const transit = import.meta.glob<unknown>('../fixtures/tmb/transit/*.json', { eager: true, import: 'default' });
const photon = import.meta.glob<unknown>('../fixtures/photon/*.json', { eager: true, import: 'default' });

const base = (p: string) => p.slice(p.lastIndexOf('/') + 1);
const plannerByName = new Map(Object.entries(planner).map(([k, v]) => [base(k), v]));
const transitByName = new Map(Object.entries(transit).map(([k, v]) => [base(k), v]));
const byName = (files: Record<string, unknown>) => new Map(Object.entries(files).map(([k, v]) => [base(k), v]));
const valhallaByName = byName(valhalla);
const osrmByName = byName(osrm);
const transitousByName = byName(transitous);
const photonByName = byName(photon);

/** Recorded walk sets (tests/fixtures/{valhalla,osrm}/route-<id>.json). */
export const WALK_SETS = ['provenca-pedrera', 'espanya-hotel'] as const;

function recorded(map: Map<string, unknown>, file: string): unknown {
  const hit = map.get(file);
  if (hit === undefined) throw new Error(`missing fixture ${file}`);
  return structuredClone(hit);
}

export const valhallaRaw = (id: string) => recorded(valhallaByName, `route-${id}.json`);
export const osrmRaw = (id: string) => recorded(osrmByName, `route-${id}.json`);
export const transitousRaw = (id: string) => recorded(transitousByName, `plan-${id}.json`);
/** Recorded Photon answers (tests/fixtures/photon/search-<id>.json). */
export const photonRaw = (id: string) => recorded(photonByName, `search-${id}.json`);
export const walkMeta = (dir: 'valhalla' | 'osrm', id: string) =>
  (dir === 'valhalla' ? valhallaByName : osrmByName).get(`route-${id}.meta.json`) as { capturedAt: string; from: { lat: number; lon: number }; to: { lat: number; lon: number } };
export const transitousMeta = (id: string) => transitousByName.get(`plan-${id}.meta.json`) as { capturedAt: string; requestTime: string };

/** Recorded plan sets (tests/fixtures/tmb/planner/<id>.json). */
export const PLAN_SETS = ['ft1', 'ft3', 'ft4', 'ft5', 'espanya-sagrada-rec', 'l8-probe', 'l12-probe', 'ft3-gracia'] as const;

export function plannerRaw(id: string): TmbPlanResponse {
  const raw = plannerByName.get(`${id}.json`);
  if (!raw) throw new Error(`missing planner fixture ${id}`);
  return structuredClone(raw) as TmbPlanResponse;
}

export function plannerMeta(id: string): { capturedAt: string; requestTime: string; from: { lat: number; lon: number }; to: { lat: number; lon: number } } {
  return plannerByName.get(`${id}.meta.json`) as ReturnType<typeof plannerMeta>;
}

export function authErrorFixture(): { status: number; body: string } {
  return plannerByName.get('auth-error.json') as { status: number; body: string };
}

export function transitLookup(file: string): unknown {
  const hit = transitByName.get(file);
  return hit === undefined ? undefined : structuredClone(hit);
}

/** Fake secrets: tests assert these never leave the Worker. */
export const TEST_ENV: Env = {
  TMB_APP_ID: 'test-app-id-7f3a91',
  TMB_APP_KEY: 'test-app-key-c0ffee42d',
  ALLOWED_ORIGIN: '*',
  BUILD: 'test-build',
  UPSTREAM_USER_AGENT: 'Routex/test',
};

export const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

export interface UpstreamMock {
  calls: string[];
  /** User-Agent header of every call, in order. */
  agents: string[];
  /** Override Valhalla / OSRM / Transitous (default: 599, i.e. "unexpected upstream"). */
  valhalla: (url: URL) => Response | Promise<Response>;
  osrm: (url: URL) => Response | Promise<Response>;
  transitous: (url: URL) => Response | Promise<Response>;
  /** Photon (default: 599). */
  photon: (url: URL) => Response | Promise<Response>;
  /** Override the planner answer. */
  planner: (url: URL) => Response | Promise<Response>;
  /** Override transit answers (default: recorded fixtures, 404 when missing). */
  transit: (file: string, url: URL) => Response | Promise<Response>;
}

/** Routes fetch() to recorded fixtures by URL. Returns the mock to tweak per test. */
export function mockUpstream(planSet = 'ft1'): UpstreamMock {
  const mock: UpstreamMock = {
    calls: [],
    agents: [],
    valhalla: () => json({ error: 'unexpected upstream' }, 599),
    osrm: () => json({ error: 'unexpected upstream' }, 599),
    transitous: () => json({ error: 'unexpected upstream' }, 599),
    photon: () => json({ error: 'unexpected upstream' }, 599),
    planner: () => json(plannerRaw(planSet)),
    transit: (file) => {
      const hit = transitLookup(file);
      return hit === undefined ? json({ error: 'not found' }, 404) : json(hit);
    },
  };
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    mock.calls.push(url.href);
    mock.agents.push(new Headers(init?.headers).get('User-Agent') ?? '');
    if (url.hostname === 'valhalla1.openstreetmap.de') return mock.valhalla(url);
    if (url.hostname === 'routing.openstreetmap.de') return mock.osrm(url);
    if (url.hostname === 'api.transitous.org') return mock.transitous(url);
    if (url.hostname === 'photon.komoot.io') return mock.photon(url);
    if (url.pathname === '/v1/planner/plan') return mock.planner(url);
    let m = url.pathname.match(/^\/v1\/transit\/estacions\/(\d+)\/accessos$/);
    if (m) return mock.transit(`accessos-${m[1]}.json`, url);
    m = url.pathname.match(/^\/v1\/transit\/estacions\/(\d+)\/accessos\/(\d+)\/fisics$/);
    if (m) return mock.transit(`fisics-${m[1]}-${m[2]}.json`, url);
    m = url.pathname.match(/^\/v1\/transit\/linies\/metro\/(\d+)\/estacions\/(\d+)\/corresp$/);
    if (m) return mock.transit(`corresp-${m[1]}-${m[2]}.json`, url);
    return json({ error: 'unexpected upstream' }, 599);
  });
  return mock;
}
