// GET /v1/alerts (api-contract §8.1, §2.10, §2.11; testing §3.3): validation, the merged
// envelope, the 60 s route cache, the 5 min FGC snapshot, last-good copies when one feed fails,
// 502 when both fail with nothing cached, the User-Agent, and no coordinates or keys in logs.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AlertsResponse, ApiError } from '../../../shared/types';
import app from '../../../server/index';
import { logSink } from '../../../server/lib/log';
import { ATM_ALERTS_URL } from '../../../server/providers/atm-alerts';
import { json, TEST_ENV } from '../fixtures';
import { alertFeed } from '../pbf-writer';
import { bytesResponse, jsonWithHeaders } from '../realtime-fixtures';

const lines: string[] = [];
const get = (path: string) => app.request(path, {}, TEST_ENV);
const body = async (res: Response) => (await res.json()) as AlertsResponse;

const atmSample = () => JSON.parse(new TextDecoder().decode(readFileSync(new URL('../../fixtures/atm/alerts-sample.json', import.meta.url)))) as { header: { timestamp: number } };
const NOW = 1_796_460_800_000; // 2026-12-05 08:53:20Z, inside the recorded ATM alert's period
const T = Math.floor(NOW / 1000);
const FGC_FILE = 'https://dadesobertes.fgc.cat/api/explore/v2.1/catalog/datasets/alerts-gtfs_realtime/files/abc';

function fgcAlerts(): Uint8Array {
  return alertFeed(T - 60, [
    { id: '901', routeIds: ['L6'], effect: 2, header: [['ca', 'L6: freqüència reduïda'], ['es', 'L6: frecuencia reducida'], ['en', 'L6: reduced service']] },
    { id: '902', routeIds: ['L8'], effect: 1, header: [['ca', 'L8: sense servei'], ['es', 'L8: sin servicio']] },
  ]);
}

interface Mock {
  calls: Array<{ url: string; ua: string | null }>;
  atm: () => Response | Promise<Response>;
  fgcFile: () => Response | Promise<Response>;
}

function mockUpstreams(): Mock {
  const mock: Mock = {
    calls: [],
    atm: () => json(atmSample()),
    fgcFile: () => bytesResponse(fgcAlerts()),
  };
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const headers = new Headers(init?.headers);
    mock.calls.push({ url: url.href, ua: headers.get('User-Agent') });
    if (url.href === ATM_ALERTS_URL) return mock.atm();
    if (url.hostname === 'dadesobertes.fgc.cat' && url.pathname.endsWith('/alerts-gtfs_realtime/records')) {
      return jsonWithHeaders({ total_count: 1, results: [{ file: { url: FGC_FILE } }] });
    }
    if (url.href === FGC_FILE) return mock.fgcFile();
    return json({ error: 'unexpected upstream' }, 599);
  });
  return mock;
}

const count = (m: Mock, host: string) => m.calls.filter((c) => c.url.includes(host)).length;

beforeEach(() => {
  lines.length = 0;
  vi.spyOn(logSink, 'write').mockImplementation((line) => {
    lines.push(line);
  });
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('GET /v1/alerts', () => {
  it('merges ATM (TMB metro) and FGC alerts: severe first, no-store, MISS then HIT, User-Agent', async () => {
    const mock = mockUpstreams();
    const res = await get('/v1/alerts?lines=L1,L6,L8&lang=es');
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('X-Cache')).toBe('MISS');
    const b = await body(res);
    expect(b.source).toBe('merged');
    expect(b.stale).toBeUndefined();
    expect(b.data.map((a) => [a.id, a.lines, a.severity, a.header])).toEqual([
      ['fgc-gtfsrt:902', ['L8'], 'severe', 'L8: sin servicio'],
      ['fgc-gtfsrt:901', ['L6'], 'warning', 'L6: frecuencia reducida'],
      ['atm-alerts:216313', ['L1', 'L5'], 'info', 'Enlace cerrado'],
    ]);
    expect(mock.calls.every((c) => c.ua && /^Routex\//.test(c.ua))).toBe(true);
    const again = await get('/v1/alerts?lines=L8,L6,L1&lang=es'); // same normalized key
    expect(again.headers.get('X-Cache')).toBe('HIT');
    expect(mock.calls).toHaveLength(3); // ATM + ODS records + ODS file, once
  });

  it('answers in English when asked; L9 expands to both branches; non-v1 names are ignored', async () => {
    mockUpstreams();
    const en = await body(await get('/v1/alerts?lines=L5,L6&lang=en'));
    expect(en.data.map((a) => a.header)).toEqual(['L6: reduced service', 'Closed transfer']);
    const l99 = await get('/v1/alerts?lines=L99');
    expect(l99.status).toBe(200);
    expect((await body(l99)).data).toEqual([]);
    const l9 = await get('/v1/alerts?lines=L9');
    expect(l9.status).toBe(200);
  });

  it('asks only the feeds the lines need: FGC lines never call ATM, TMB lines never call the ODS portal', async () => {
    const mock = mockUpstreams();
    await get('/v1/alerts?lines=L6');
    expect(count(mock, 't-mobilitat.cat')).toBe(0);
    expect(count(mock, 'dadesobertes.fgc.cat')).toBe(2);
    await get('/v1/alerts?lines=L3');
    expect(count(mock, 't-mobilitat.cat')).toBe(1);
    expect(count(mock, 'dadesobertes.fgc.cat')).toBe(2);
  });

  it('defaults to every v1 line and lang=es', async () => {
    mockUpstreams();
    const b = await body(await get('/v1/alerts'));
    expect(b.data.map((a) => a.id)).toEqual(['fgc-gtfsrt:902', 'fgc-gtfsrt:901', 'atm-alerts:216313']);
    expect(b.data[2].header).toBe('Enlace cerrado');
  });

  it('validates lines and lang', async () => {
    mockUpstreams();
    for (const q of ['lines=5', 'lines=L1;DROP', `lines=${Array.from({ length: 11 }, (_, i) => `L${i + 1}`).join(',')}`, 'lang=ca', 'lang=xx']) {
      const res = await get(`/v1/alerts?${q}`);
      expect(res.status, q).toBe(400);
      const err = (await res.json()) as ApiError;
      expect(err.error.code).toBe('BAD_REQUEST');
    }
  });

  it('route TTL 60 s, ATM 60 s, FGC snapshot 5 min', async () => {
    const mock = mockUpstreams();
    await get('/v1/alerts?lines=L1,L6');
    vi.setSystemTime(NOW + 61_000);
    const res = await get('/v1/alerts?lines=L1,L6');
    expect(res.headers.get('X-Cache')).toBe('MISS');
    expect(count(mock, 't-mobilitat.cat')).toBe(2);
    expect(count(mock, '/files/')).toBe(1); // the FGC snapshot still holds (5 min)
    vi.setSystemTime(NOW + 301_000);
    await get('/v1/alerts?lines=L1,L6');
    expect(count(mock, 't-mobilitat.cat')).toBe(3);
    expect(count(mock, '/files/')).toBe(2);
  });

  it('ATM fails: FGC alerts plus the ATM last-good copy (stale: true); with no copy only FGC, still 200', async () => {
    const mock = mockUpstreams();
    await get('/v1/alerts?lines=L1,L6');
    mock.atm = () => json({ error: 'down' }, 503);
    vi.setSystemTime(NOW + 120_000);
    const res = await get('/v1/alerts?lines=L1,L6');
    expect(res.status).toBe(200);
    expect(res.headers.get('X-Cache')).toBe('STALE');
    const b = await body(res);
    expect(b.stale).toBe(true);
    expect(b.data.map((a) => a.id)).toEqual(['fgc-gtfsrt:901', 'atm-alerts:216313']);
    expect(lines.some((l) => l.includes('alerts-atm-failed'))).toBe(false); // last-good: the feed answered

    // A cold isolate with ATM down and no copy: FGC alone, stale.
    vi.setSystemTime(NOW + 40 * 60_000); // past the 30 min last-good of the ATM copy
    const cold = await get('/v1/alerts?lines=L1,L6');
    expect(cold.status).toBe(200);
    const c = await body(cold);
    expect(c.stale).toBe(true);
    expect(c.data.map((a) => a.id)).toEqual(['fgc-gtfsrt:901']);
    expect(lines.some((l) => l.includes('alerts-atm-failed'))).toBe(true);
  });

  it('both feeds down and nothing cached → 502 UPSTREAM_ERROR (no banner on the HUD)', async () => {
    const mock = mockUpstreams();
    mock.atm = () => json({ error: 'down' }, 500);
    mock.fgcFile = () => new Response('<html>Service unavailable</html>', { status: 200 });
    const res = await get('/v1/alerts?lines=L1,L6');
    expect(res.status).toBe(502);
    expect(((await res.json()) as ApiError).error.code).toBe('UPSTREAM_ERROR');
  });

  it('ATM timeout without a copy → 504 for TMB-only lines', async () => {
    const mock = mockUpstreams();
    mock.atm = () => Promise.reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    const res = await get('/v1/alerts?lines=L3');
    expect(res.status).toBe(504);
  });

  it('logs no coordinates, alert text or keys', async () => {
    mockUpstreams();
    await get('/v1/alerts?lines=L1,L6&lang=es');
    expect(lines.length).toBeGreaterThan(0);
    for (const l of lines) {
      expect(l).not.toContain('Enlace');
      expect(l).not.toContain(TEST_ENV.TMB_APP_KEY!);
      expect(l).not.toMatch(/41\.\d{3,}/);
      expect(l).toMatch(/\/v1\/alerts/);
    }
  });
});
