// GET /v1/realtime/metro/:stationCode and /v1/realtime/fgc/:stopId (api-contract §6, §2.10,
// §2.11; testing §3.2 F1–F7, §3.3): validation, envelope, caching, stale copies, the shared FGC
// snapshot, the ODS quota guard, and no secrets or coordinates in logs.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiError, ArrivalsResponse } from '../../../shared/types';
import app from '../../../server/index';
import { logSink } from '../../../server/lib/log';
import { nextUtcMidnight, snapshotQuotaState } from '../../../server/lib/snapshot';
import { json, TEST_ENV } from '../fixtures';
import {
  bytesResponse,
  fgcBytes,
  fgcCapturedAt,
  imetroCapturedAt,
  imetroRaw,
  jsonWithHeaders,
  mockRealtimeUpstream,
  odsHeaders,
  odsRecords,
} from '../realtime-fixtures';

const lines: string[] = [];
const get = (path: string) => app.request(path, {}, TEST_ENV);
const body = async (res: Response) => (await res.json()) as ArrivalsResponse;

function setNow(ms: number): void {
  vi.setSystemTime(ms);
}

beforeEach(() => {
  lines.length = 0;
  vi.spyOn(logSink, 'write').mockImplementation((line) => {
    lines.push(line);
  });
  vi.useFakeTimers({ toFake: ['Date'] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function expectClean(...texts: string[]): void {
  for (const t of texts) {
    expect(t).not.toContain(TEST_ENV.TMB_APP_ID!);
    expect(t).not.toContain(TEST_ENV.TMB_APP_KEY!);
    expect(t).not.toMatch(/app_key=|app_id=/);
    expect(t).not.toMatch(/41\.\d{3,}|2\.1\d{3,}/); // no coordinates
  }
}

describe('GET /v1/realtime/metro/:stationCode', () => {
  const NOW = imetroCapturedAt('sants-l5');

  it('maps iMetro: sorted, realtime, no-store, MISS then HIT, keys never leave the Worker', async () => {
    setNow(NOW);
    const mock = mockRealtimeUpstream();
    const res = await get('/v1/realtime/metro/518');
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('X-Cache')).toBe('MISS');
    const text = await res.text();
    const env = JSON.parse(text) as ArrivalsResponse;
    expect(env.source).toBe('tmb-imetro');
    expect(env.fetchedAt).toBe(NOW);
    expect(env.sourceUpdatedAt).toBe(imetroRaw('sants-l5').timestamp);
    expect(env.stale).toBeUndefined();
    expect(env.data.length).toBeGreaterThan(0);
    expect(env.data.map((a) => a.at)).toEqual([...env.data.map((a) => a.at)].sort((a, b) => a - b));
    expect(env.data.every((a) => a.line === 'L5' && a.realtime && a.source === 'tmb-imetro')).toBe(true);
    expect(mock.calls[0]).toContain('estacions=518');
    expectClean(text, ...lines);
    expect(JSON.parse(lines[lines.length - 1])).toMatchObject({ route: '/v1/realtime/metro/:code', status: 200, cache: 'MISS' });

    const again = await get('/v1/realtime/metro/518');
    expect(again.headers.get('X-Cache')).toBe('HIT');
    expect(mock.calls).toHaveLength(1);
  });

  it('refetches after the 15 s TTL', async () => {
    setNow(NOW);
    const mock = mockRealtimeUpstream();
    await get('/v1/realtime/metro/518');
    setNow(NOW + 14_000);
    await get('/v1/realtime/metro/518');
    expect(mock.calls).toHaveLength(1);
    setNow(NOW + 16_000);
    expect((await get('/v1/realtime/metro/518')).headers.get('X-Cache')).toBe('MISS');
    expect(mock.calls).toHaveLength(2);
  });

  it('L9S at Collblanc: 200 with data [] (the client shows the schedule)', async () => {
    setNow(imetroCapturedAt('no-l9'));
    mockRealtimeUpstream();
    const res = await get('/v1/realtime/metro/916');
    expect(res.status).toBe(200);
    expect((await body(res)).data).toEqual([]);
  });

  it('validates the code: malformed → 400, unknown to the station index → 404 (no upstream call)', async () => {
    setNow(NOW);
    const mock = mockRealtimeUpstream();
    const bad = await get('/v1/realtime/metro/52a');
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as ApiError).error.param).toBe('stationCode');
    const unknown = await get('/v1/realtime/metro/999');
    expect(unknown.status).toBe(404);
    expect(((await unknown.json()) as ApiError).error.code).toBe('NOT_FOUND');
    expect(mock.calls).toHaveLength(0);
  });

  it('TMB 403 (bad key) → 502 UPSTREAM_ERROR, logged as a config error', async () => {
    setNow(NOW);
    const mock = mockRealtimeUpstream();
    mock.imetro = () => json({ error: 'forbidden' }, 403);
    const res = await get('/v1/realtime/metro/518');
    expect(res.status).toBe(502);
    expect(((await res.json()) as ApiError).error.code).toBe('UPSTREAM_ERROR');
    const log = JSON.parse(lines[lines.length - 1]) as { notes?: string[] };
    expect(log.notes).toEqual(expect.arrayContaining(['tmb-imetro-auth', 'tmb-config-error']));
    expectClean(...lines);
  });

  it('upstream down: the last-good copy (≤ 2 min) is served stale with past arrivals removed', async () => {
    setNow(NOW);
    const mock = mockRealtimeUpstream();
    const first = await body(await get('/v1/realtime/metro/518'));
    mock.imetro = () => json({ error: 'boom' }, 500);
    const later = first.data[1].at + 31_000;
    setNow(later);
    const res = await get('/v1/realtime/metro/518');
    expect(res.status).toBe(200);
    expect(res.headers.get('X-Cache')).toBe('STALE');
    const env = await body(res);
    expect(env.stale).toBe(true);
    expect(env.fetchedAt).toBe(NOW);
    expect(env.data.every((a) => a.at >= later - 30_000)).toBe(true);
    expect(env.data.length).toBe(first.data.filter((a) => a.at >= later - 30_000).length);
  });

  it('upstream down and nothing cached → 502; the 30 s error marker stops hammering it', async () => {
    setNow(NOW);
    const mock = mockRealtimeUpstream();
    mock.imetro = () => json({ error: 'boom' }, 500);
    expect((await get('/v1/realtime/metro/518')).status).toBe(502);
    expect((await get('/v1/realtime/metro/518')).status).toBe(502);
    expect(mock.calls).toHaveLength(1);
  });

  it('applies the contract filters: ≤ 3 per (line, headsign), ≤ 12, ≥ now − 30 s', async () => {
    setNow(NOW);
    const mock = mockRealtimeUpstream();
    const trains = (n: number, from: number) => Array.from({ length: n }, (_, i) => ({ codi_servei: String(i), temps_arribada: NOW + (from + i * 90) * 1000 }));
    mock.imetro = () =>
      json({
        timestamp: NOW,
        linies: [{ nom_linia: 'L5', estacions: [
          { codi_via: 1, codi_estacio: 518, linies_trajectes: [{ nom_linia: 'L5', desti_trajecte: "Vall d'Hebron", propers_trens: trains(6, -60) }] },
          { codi_via: 2, codi_estacio: 518, linies_trajectes: [{ nom_linia: 'L5', desti_trajecte: 'Cornellà Centre', propers_trens: trains(6, 10) }] },
        ] }],
      });
    const env = await body(await get('/v1/realtime/metro/518'));
    expect(env.data).toHaveLength(6);
    expect(env.data.filter((a) => a.headsign === "Vall d'Hebron").map((a) => (a.at - NOW) / 1000)).toEqual([30, 120, 210]);
  });
});

describe('GET /v1/realtime/fgc/:stopId', () => {
  const NOW = fgcCapturedAt();

  it('F1/F6: resolves the ODS file URL, decodes, infers lines; one snapshot serves every station', async () => {
    setNow(NOW);
    const mock = mockRealtimeUpstream();
    const res = await get('/v1/realtime/fgc/GR');
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const text = await res.text();
    const env = JSON.parse(text) as ArrivalsResponse;
    expect(env.source).toBe('fgc-gtfsrt');
    expect(env.fetchedAt).toBe(NOW);
    expect(env.sourceUpdatedAt).toBeLessThan(NOW);
    expect(env.stale).toBeUndefined();
    expect(env.data.length).toBeGreaterThan(0);
    expect(env.data.every((a) => ['L6', 'L7'].includes(a.line) && /^GR\d$/.test(a.platform ?? ''))).toBe(true);
    expect(mock.odsCalls()).toHaveLength(2);
    expect(mock.odsCalls()[0]).toContain('/datasets/trip-updates-gtfs_realtime/records?limit=1');
    const fileUrl = (odsRecords() as { results: Array<{ file: { url: string } }> }).results[0].file.url;
    expect(mock.odsCalls()[1]).toBe(fileUrl);

    // Another station within 60 s: the shared snapshot, no new ODS request.
    expect((await get('/v1/realtime/fgc/PR')).status).toBe(200);
    expect(mock.odsCalls()).toHaveLength(2);
    const log = JSON.parse(lines[0]) as { notes?: string[] };
    expect(log.notes?.some((n) => /^fgc-coverage:\d+\+\d+\/\d+:k\d+$/.test(n))).toBe(true);
    expectClean(text, ...lines);
  });

  it('refreshes the snapshot at most every 60 s, only on demand', async () => {
    setNow(NOW);
    const mock = mockRealtimeUpstream();
    await get('/v1/realtime/fgc/GR');
    setNow(NOW + 30_000);
    await get('/v1/realtime/fgc/PC');
    expect(mock.odsCalls()).toHaveLength(2);
    setNow(NOW + 61_000);
    await get('/v1/realtime/fgc/SR');
    expect(mock.odsCalls()).toHaveLength(4);
  });

  it('F6: a file URL that answers 404 is re-resolved once; a records answer without file.url → 502', async () => {
    setNow(NOW);
    const mock = mockRealtimeUpstream();
    let files = 0;
    mock.file = () => (++files === 1 ? json({ error: 'gone' }, 404) : bytesResponse(fgcBytes('tripupdates-clean.pb')));
    expect((await get('/v1/realtime/fgc/GR')).status).toBe(200);
    expect(mock.odsCalls().filter((u) => u.includes('/records'))).toHaveLength(2);

    setNow(NOW + 200_000);
    mock.records = () => jsonWithHeaders({ total_count: 0, results: [] });
    const res = await get('/v1/realtime/fgc/PR');
    // The previous snapshot is past its 3 min last-good window: nothing to serve.
    expect(res.status).toBe(502);
  });

  it('only fetches portal-hosted https file URLs', async () => {
    setNow(NOW);
    const mock = mockRealtimeUpstream();
    mock.records = () => jsonWithHeaders({ results: [{ file: { url: 'https://evil.example/tu.pb' } }] });
    expect((await get('/v1/realtime/fgc/GR')).status).toBe(502);
    expect(mock.calls.some((u) => u.includes('evil.example'))).toBe(false);
  });

  it.each([
    ['real 1,367-byte capture', 'tripupdates-php-prefix.pb', 1367],
    ['synthetic 1,366 bytes', 'tripupdates-prefix-1366.pb', 1366],
    ['synthetic 5,000 bytes', 'tripupdates-prefix-5000.pb', 5000],
  ])('F2/F3 PHP prefix (%s): stripped, logged by length only', async (_label, file, n) => {
    setNow(file === 'tripupdates-php-prefix.pb' ? 1796387582_000 + 30_000 : NOW);
    const mock = mockRealtimeUpstream();
    mock.file = () => bytesResponse(fgcBytes(file));
    const res = await get('/v1/realtime/fgc/GR');
    expect(res.status).toBe(200);
    expect((await body(res)).stale).toBeUndefined();
    const log = JSON.parse(lines[0]) as { notes?: string[] };
    expect(log.notes).toContain(`fgc-prefix-bytes:${n}`);
    expect(lines.join('\n')).not.toMatch(/Warning|stdClass|var\/www/);
  });

  it.each([
    ['F4 HTML only', () => new TextEncoder().encode('<br />\n<b>Warning</b>: x\n')],
    ['F5 empty body', () => new Uint8Array(0)],
    ['F5 truncated', () => fgcBytes('tripupdates-clean.pb').subarray(0, 5000)],
  ])('%s: 502 without a previous snapshot; the previous one (stale) with it', async (_label, broken) => {
    setNow(NOW);
    const mock = mockRealtimeUpstream();
    mock.file = () => bytesResponse(broken());
    const first = await get('/v1/realtime/fgc/GR');
    expect(first.status).toBe(502);
    expect(JSON.parse(lines[0]).notes).toContain('fgc-undecodable');

    // A good snapshot, then the feed breaks: the previous snapshot is served stale.
    setNow(NOW + 40_000);
    mock.file = () => bytesResponse(fgcBytes('tripupdates-clean.pb'));
    const good = await body(await get('/v1/realtime/fgc/PR'));
    expect(good.stale).toBeUndefined();
    setNow(NOW + 40_000 + 61_000);
    mock.file = () => bytesResponse(broken());
    const res = await get('/v1/realtime/fgc/PR');
    expect(res.status).toBe(200);
    expect(res.headers.get('X-Cache')).toBe('STALE');
    const env = await body(res);
    expect(env.stale).toBe(true);
    expect(env.fetchedAt).toBe(NOW + 40_000);
  });

  it('a header older than 10 min is served with stale: true', async () => {
    setNow(NOW + 11 * 60_000);
    mockRealtimeUpstream();
    const env = await body(await get('/v1/realtime/fgc/GR'));
    expect(env.stale).toBe(true);
    expect(JSON.parse(lines[0]).notes).toContain('fgc-feed-old');
  });

  it('F7: ODS 429 → the previous snapshot is served stale and the portal is not called again (no retry loop)', async () => {
    setNow(NOW);
    const mock = mockRealtimeUpstream();
    await get('/v1/realtime/fgc/GR');
    mock.records = () => jsonWithHeaders({ error: 'quota' }, 429, odsHeaders(0));
    setNow(NOW + 61_000);
    const res = await get('/v1/realtime/fgc/GR');
    expect(res.status).toBe(200);
    expect((await body(res)).stale).toBe(true);
    const calls = mock.odsCalls().length;
    for (const dt of [70_000, 80_000, 100_000]) {
      setNow(NOW + dt);
      await get('/v1/realtime/fgc/PR');
    }
    expect(mock.odsCalls()).toHaveLength(calls);
    expect(snapshotQuotaState().blockedUntil).toBe(Date.parse('2026-12-05T00:00:00Z'));
  });

  it('F7: ODS 429 with nothing cached → 503 UPSTREAM_QUOTA with Retry-After until the reset', async () => {
    setNow(NOW);
    const mock = mockRealtimeUpstream();
    mock.records = () => new Response('{}', { status: 429 });
    const res = await get('/v1/realtime/fgc/GR');
    expect(res.status).toBe(503);
    const err = (await res.json()) as ApiError;
    expect(err.error.code).toBe('UPSTREAM_QUOTA');
    const expected = Math.ceil((nextUtcMidnight(NOW) - NOW) / 1000);
    expect(err.error.retryAfterS).toBe(expected);
    expect(res.headers.get('Retry-After')).toBe(String(expected));
  });

  it('quota below 20 %: snapshot TTLs double (60 s → 120 s)', async () => {
    setNow(NOW);
    const mock = mockRealtimeUpstream();
    mock.records = () => jsonWithHeaders(odsRecords(), 200, odsHeaders(900));
    mock.file = () => bytesResponse(fgcBytes('tripupdates-clean.pb'), 200, odsHeaders(899));
    await get('/v1/realtime/fgc/GR');
    expect(snapshotQuotaState().low).toBe(true);
    expect(JSON.parse(lines[0]).notes).toContain('fgc-quota-low');
    setNow(NOW + 90_000);
    await get('/v1/realtime/fgc/PR');
    expect(mock.odsCalls()).toHaveLength(2);
    setNow(NOW + 121_000);
    await get('/v1/realtime/fgc/PC');
    expect(mock.odsCalls()).toHaveLength(4);
  });

  it('validates the stop: lower case / malformed → 400; unknown station or platform → 404', async () => {
    setNow(NOW);
    const mock = mockRealtimeUpstream();
    expect((await get('/v1/realtime/fgc/pr')).status).toBe(400);
    expect((await get('/v1/realtime/fgc/P')).status).toBe(400);
    expect((await get('/v1/realtime/fgc/ZZ')).status).toBe(404);
    expect((await get('/v1/realtime/fgc/PR9')).status).toBe(404);
    expect(mock.calls).toHaveLength(0);
    expect((await get('/v1/realtime/fgc/PR1')).status).toBe(200);
  });

  it('a stop id with a platform returns only that platform', async () => {
    setNow(NOW);
    mockRealtimeUpstream();
    const env = await body(await get('/v1/realtime/fgc/GR1'));
    expect(env.data.every((a) => a.platform === 'GR1')).toBe(true);
  });
});
