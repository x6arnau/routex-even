// Recorded real-time fixtures (slice 4) and a fetch mock for iMetro and the FGC Opendatasoft
// portal. iMetro JSON comes through Vite's glob import; GTFS-RT .pb files through node:fs.
import { readFileSync } from 'node:fs';
import { vi } from 'vitest';
import type { ImetroResponse } from '../../server/providers/tmb-imetro';
import { json } from './fixtures';

const imetro = import.meta.glob<unknown>('../fixtures/tmb/imetro/*.json', { eager: true, import: 'default' });
const fgcJson = import.meta.glob<unknown>('../fixtures/fgc/gtfs-rt/*.json', { eager: true, import: 'default' });
const base = (p: string) => p.slice(p.lastIndexOf('/') + 1);
const imetroByName = new Map(Object.entries(imetro).map(([k, v]) => [base(k), v]));
const fgcJsonByName = new Map(Object.entries(fgcJson).map(([k, v]) => [base(k), v]));

export const IMETRO_SETS = { 'sants-l5': ['518'], 'diagonal-l3-l5': ['328', '521'], 'no-l9': ['916'] } as const;
export type ImetroSet = keyof typeof IMETRO_SETS;

export function imetroRaw(id: ImetroSet): ImetroResponse {
  return structuredClone(imetroByName.get(`${id}.json`)) as ImetroResponse;
}

export function imetroCapturedAt(id: ImetroSet): number {
  return Date.parse((imetroByName.get(`${id}.meta.json`) as { capturedAt: string }).capturedAt);
}

/** Recorded GTFS-RT bytes (tests/fixtures/fgc/gtfs-rt/<name>). */
export function fgcBytes(name: string): Uint8Array {
  return new Uint8Array(readFileSync(new URL(`../fixtures/fgc/gtfs-rt/${name}`, import.meta.url)));
}

export function fgcMeta<T = Record<string, unknown>>(name: string): T {
  return fgcJsonByName.get(name) as T;
}

/** Capture time of tripupdates-clean.pb (tests set the clock to it). */
export function fgcCapturedAt(): number {
  return Date.parse(fgcMeta<{ capturedAt: string }>('tripupdates-clean.meta.json').capturedAt);
}

export function odsRecords(): unknown {
  return structuredClone(fgcJsonByName.get('ods-records.json'));
}

export const ODS_QUOTA = { limit: 5000, remaining: 4000 };

export function odsHeaders(remaining = ODS_QUOTA.remaining, limit = ODS_QUOTA.limit): Record<string, string> {
  return { 'x-ratelimit-limit': String(limit), 'x-ratelimit-remaining': String(remaining), 'x-ratelimit-reset': '2026-12-05 00:00:00+00:00' };
}

export function bytesResponse(bytes: Uint8Array, status = 200, headers: Record<string, string> = odsHeaders()): Response {
  return new Response(bytes, { status, headers: { 'Content-Type': 'application/octet-stream', ...headers } });
}

export function jsonWithHeaders(body: unknown, status = 200, headers: Record<string, string> = odsHeaders()): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
}

export interface RealtimeMock {
  calls: string[];
  imetro: (codes: string[], url: URL) => Response | Promise<Response>;
  records: (url: URL) => Response | Promise<Response>;
  file: (url: URL) => Response | Promise<Response>;
  /** Calls to the ODS portal (records + files). */
  odsCalls(): string[];
}

/** iMetro answers from the recorded sets (by code); ODS answers the recorded records + clean file. */
export function mockRealtimeUpstream(): RealtimeMock {
  const setFor = (code: string): ImetroSet | undefined =>
    (Object.keys(IMETRO_SETS) as ImetroSet[]).find((id) => (IMETRO_SETS[id] as readonly string[]).includes(code));
  const mock: RealtimeMock = {
    calls: [],
    imetro: (codes) => {
      const id = setFor(codes[0] ?? '');
      return id ? json(imetroRaw(id)) : json({ timestamp: Date.now(), linies: [] });
    },
    records: () => jsonWithHeaders(odsRecords()),
    file: () => bytesResponse(fgcBytes('tripupdates-clean.pb')),
    odsCalls: () => mock.calls.filter((u) => u.includes('dadesobertes.fgc.cat')),
  };
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    mock.calls.push(url.href);
    if (url.hostname === 'api.tmb.cat' && url.pathname === '/v1/itransit/metro/estacions') return mock.imetro((url.searchParams.get('estacions') ?? '').split(','), url);
    if (url.hostname === 'dadesobertes.fgc.cat' && url.pathname.endsWith('/records')) return mock.records(url);
    if (url.hostname === 'dadesobertes.fgc.cat' && url.pathname.includes('/files/')) return mock.file(url);
    return json({ error: 'unexpected upstream' }, 599);
  });
  return mock;
}
