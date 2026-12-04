import { afterEach, describe, expect, it, vi } from 'vitest';
import { encodePolyline } from '../../../shared/polyline';
import type { Leg } from '../../../shared/types';
import { stationIndex } from '../../../server/lib/data';
import { UpstreamError } from '../../../server/lib/errors';
import { itinerarySignature } from '../../../server/lib/itineraries';
import { RequestLog } from '../../../server/lib/log';
import {
  agencyOf,
  classifyPlanResponse,
  decodeLegGeometry,
  fetchTmbPlan,
  gtfsStopId,
  mapTmbPlan,
  plannerQuery,
  toTmbDateTime,
  type OtpItinerary,
  type OtpLeg,
  type TmbPlanResponse,
} from '../../../server/providers/tmb-planner';
import { authErrorFixture, json, PLAN_SETS, plannerMeta, plannerRaw, TEST_ENV, transitLookup } from '../fixtures';
import { planGolden, serializeGolden } from '../golden';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('recorded planner responses → goldens (tests/fixtures/expected/plan)', () => {
  it.each(PLAN_SETS)('%s', async (id) => {
    const golden = await planGolden(plannerRaw(id), transitLookup, Date.parse(plannerMeta(id).capturedAt), stationIndex);
    await expect(serializeGolden(golden)).toMatchFileSnapshot(`../../fixtures/expected/plan/${id}.json`);
  });

  it.each(PLAN_SETS)('%s: invariants (v1 lines only, ≤ 3, consistent totals)', async (id) => {
    const golden = await planGolden(plannerRaw(id), transitLookup, Date.parse(plannerMeta(id).capturedAt), stationIndex);
    expect(golden.data.length).toBeLessThanOrEqual(3);
    for (const it of golden.data) {
      expect(it.id).toMatch(/^it_[0-9a-f]{12}$/);
      expect(it.departure).toBe(it.legs[0].start);
      expect(it.arrival).toBe(it.legs[it.legs.length - 1].end);
      expect(it.durationS).toBe(Math.round((it.arrival - it.departure) / 1000));
      const subway = it.legs.filter((l) => l.mode === 'SUBWAY');
      expect(it.transfers).toBe(Math.max(0, subway.length - 1));
      expect(it.summary).toBe(subway.map((l) => l.line).join(' » '));
      expect(it.walkDistanceM).toBe(Math.round(it.legs.filter((l) => l.mode === 'WALK').reduce((s, l) => s + l.distanceM, 0)));
      for (const leg of it.legs) {
        expect(['WALK', 'SUBWAY']).toContain(leg.mode);
        if (leg.mode === 'SUBWAY') {
          expect(leg.line).toMatch(/^L\d{1,2}[NS]?$/);
          expect(['TMB', 'FGC']).toContain(leg.agency);
          expect(leg.from.stationId).toBeDefined();
          expect(leg.to.stationId).toBeDefined();
        }
        for (const s of leg.steps ?? []) expect(s.street ?? '').not.toMatch(/Sense Nom/);
      }
    }
    expect(JSON.stringify(golden)).not.toMatch(/requestParameters|debugOutput|app_key|app_id/);
  });

  it('FGC legs keep the platform stop_id as realtimeId and map to FGC:<parent>', async () => {
    const golden = await planGolden(plannerRaw('ft3'), transitLookup, 0, stationIndex);
    const fgc = golden.data.flatMap((it) => it.legs).find((l) => l.agency === 'FGC')!;
    expect(fgc.line).toMatch(/^L[67]$/);
    expect(fgc.from).toMatchObject({ stationId: 'FGC:GR', realtimeId: expect.stringMatching(/^GR\d$/) });
  });

  it('the L8 probe returns an FGC L8 leg', async () => {
    const golden = await planGolden(plannerRaw('l8-probe'), transitLookup, 0, stationIndex);
    expect(golden.data.flatMap((it) => it.legs).some((l) => l.line === 'L8' && l.agency === 'FGC')).toBe(true);
  });

  it('attaches the TMB entrance and exit named by ENTER/EXIT_STATION steps', async () => {
    const golden = await planGolden(plannerRaw('ft1'), transitLookup, 0, stationIndex);
    const ride = golden.data[0].legs.find((l) => l.mode === 'SUBWAY')!;
    expect(ride.entrance).toMatchObject({ stationId: 'TMB:6660319', source: 'TMB' });
    expect(ride.exit).toMatchObject({ stationId: 'TMB:6660216', name: 'Mallorca - Marina', source: 'TMB' });
  });
});

describe('request building', () => {
  it('converts instants to Europe/Madrid date/time (api-contract §4.4 table)', () => {
    expect(toTmbDateTime(Date.parse('2026-12-04T12:30:00Z'))).toEqual({ date: '12-04-2026', time: '01:30pm' });
    expect(toTmbDateTime(Date.parse('2026-12-04T11:00:00Z'))).toEqual({ date: '12-04-2026', time: '12:00pm' });
    expect(toTmbDateTime(Date.parse('2026-12-04T23:15:00Z'))).toEqual({ date: '12-05-2026', time: '12:15am' });
    expect(toTmbDateTime(Date.parse('2026-07-01T10:05:00Z'))).toEqual({ date: '07-01-2026', time: '12:05pm' });
  });

  it('asks for SUBWAY,WALK with intermediate stops, and carries no credentials', () => {
    const q = plannerQuery({ from: { lat: 41.37905, lon: 2.1396 }, to: { lat: 41.40363, lon: 2.17436 }, time: Date.parse('2026-12-04T12:30:00Z'), arriveBy: false });
    expect(q).toContain('fromPlace=41.379050,2.139600');
    expect(q).toContain('toPlace=41.403630,2.174360');
    expect(q).toContain('date=12-04-2026');
    expect(q).toContain('time=01%3A30pm');
    expect(q).toContain('mode=SUBWAY,WALK');
    expect(q).toContain('showIntermediateStops=true');
    expect(q).toContain('arriveBy=false');
    expect(q).not.toMatch(/app_(id|key)/);
  });

  it('appends the keys server-side and sends the User-Agent', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(json(plannerRaw('ft1')));
    await fetchTmbPlan({ from: { lat: 41.37905, lon: 2.1396 }, to: { lat: 41.40363, lon: 2.17436 }, time: Date.now(), arriveBy: false }, TEST_ENV);
    const [url, init] = spy.mock.calls[0] as [string, RequestInit];
    expect(url).toContain(`app_id=${TEST_ENV.TMB_APP_ID}`);
    expect((init.headers as Record<string, string>)['User-Agent']).toBe('Routex/test');
  });
});

describe('response handling', () => {
  it('treats the recorded empty plan and error.noPath as "no route"', async () => {
    expect(await mapTmbPlan(plannerRaw('nopath'), { index: stationIndex })).toEqual([]);
    expect(classifyPlanResponse({ plan: { itineraries: [] }, error: { message: 'PATH_NOT_FOUND', noPath: true } })).toEqual({ kind: 'noPath' });
    expect(classifyPlanResponse({ error: { message: 'NO_TRANSIT_TIMES' } })).toEqual({ kind: 'noPath' });
  });

  it('rejects malformed answers', () => {
    expect(() => classifyPlanResponse({ error: { message: 'SYSTEM_ERROR' } } as TmbPlanResponse)).toThrow(UpstreamError);
    expect(() => classifyPlanResponse(null as unknown as TmbPlanResponse)).toThrow(UpstreamError);
  });

  it('maps 401/403 to an auth failure without echoing keys', async () => {
    const fx = authErrorFixture();
    expect(fx.status).toBe(401);
    for (const status of [401, 403]) {
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(fx.body, { status }));
      const log = new RequestLog('/v1/plan');
      const err = await fetchTmbPlan({ from: { lat: 41.38, lon: 2.17 }, to: { lat: 41.39, lon: 2.16 }, time: Date.now(), arriveBy: false }, TEST_ENV, log).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(UpstreamError);
      expect((err as UpstreamError).kind).toBe('auth');
      expect(String((err as Error).message)).not.toContain(TEST_ENV.TMB_APP_KEY!);
      expect(log.line(502)).not.toContain(TEST_ENV.TMB_APP_KEY!);
      expect(log.notes).toContain('tmb-planner-auth');
    }
  });

  it('fails as a config error when the keys are missing', async () => {
    await expect(fetchTmbPlan({ from: { lat: 41.38, lon: 2.17 }, to: { lat: 41.39, lon: 2.16 }, time: Date.now(), arriveBy: false }, { ...TEST_ENV, TMB_APP_KEY: '' })).rejects.toMatchObject({
      kind: 'auth',
    });
  });
});

/** A minimal OTP leg pair for filter tests. */
function itinerary(transit: Partial<OtpLeg>): TmbPlanResponse {
  const walkPts = encodePolyline(
    [
      { lat: 41.375, lon: 2.149 },
      { lat: 41.3752, lon: 2.1492 },
    ],
    5,
  );
  const leg = (over: Partial<OtpLeg>): OtpLeg => ({
    mode: 'WALK',
    startTime: 1,
    endTime: 2,
    distance: 30,
    from: { name: 'Origin', lat: 41.375, lon: 2.149 },
    to: { name: 'X', lat: 41.3752, lon: 2.1492 },
    legGeometry: { points: walkPts },
    ...over,
  });
  const it: OtpItinerary = {
    startTime: 1,
    endTime: 10,
    legs: [
      leg({}),
      leg({ mode: 'SUBWAY', startTime: 3, endTime: 9, routeShortName: 'L3', agencyName: 'TMB', from: { name: 'Espanya', stopId: '3:1.321', stopCode: '321', lat: 41.375, lon: 2.149 }, to: { name: 'Diagonal', stopId: '3:1.328', stopCode: '328', lat: 41.395, lon: 2.159 }, ...transit }),
    ],
  };
  return { plan: { itineraries: [it] } };
}

describe('v1 scope filter', () => {
  it('keeps a TMB L3 leg', async () => {
    expect(await mapTmbPlan(itinerary({}), { index: stationIndex })).toHaveLength(1);
  });

  it.each([
    ['RAIL (Renfe / FGC S-lines)', { mode: 'RAIL', routeShortName: 'R4', agencyName: 'Renfe Cercanias' }],
    ['FGC S1 as RAIL', { mode: 'RAIL', routeShortName: 'S1', agencyName: 'FGC' }],
    ['BUS', { mode: 'BUS', routeShortName: 'V7', agencyName: 'TMB' }],
    ['funicular FM', { routeShortName: 'FM', agencyName: 'TMB' }],
    ['FGC line named like a TMB line (L1 Lleida)', { routeShortName: 'L1', agencyName: 'FGC' }],
    ['TMB claiming an FGC line', { routeShortName: 'L6', agencyName: 'TMB' }],
  ])('drops itineraries with %s', async (_label, over) => {
    expect(await mapTmbPlan(itinerary(over as Partial<OtpLeg>), { index: stationIndex })).toEqual([]);
  });

  it('normalizes branch names (L9 Sud → L9S)', async () => {
    const [it] = await mapTmbPlan(itinerary({ routeShortName: 'l9s' }), { index: stationIndex });
    expect(it.legs[1].line).toBe('L9S');
    expect(it.summary).toBe('L9S');
  });

  it('maps stop ids through the station index', async () => {
    const [it] = await mapTmbPlan(itinerary({}), { index: stationIndex });
    expect(it.legs[1].from).toMatchObject({ name: 'Espanya', stationId: 'TMB:6660122', realtimeId: '321' });
    expect(it.legs[0].from).toEqual({ name: '', location: { lat: 41.375, lon: 2.149 } });
    expect(gtfsStopId('3:1.326')).toBe('1.326');
    expect(gtfsStopId('2:GR1')).toBe('GR1');
    expect(agencyOf({ agencyName: 'FGC' })).toBe('FGC');
    expect(agencyOf({ agencyName: 'TMB' })).toBe('TMB');
    expect(agencyOf({ agencyName: 'Renfe Cercanias' })).toBeUndefined();
  });
});

describe('geometry (api-contract §2.7)', () => {
  const pts = [
    { lat: 41.38, lon: 2.17 },
    { lat: 41.39, lon: 2.16 },
  ];

  it('decodes precision 5 (OTP) and re-encodes as polyline6', async () => {
    expect(decodeLegGeometry(encodePolyline(pts, 5))).toEqual(pts);
    const [it] = await mapTmbPlan(itinerary({ legGeometry: { points: encodePolyline(pts, 5) } }), { index: stationIndex });
    expect(it.legs[1].geometry).toBe(encodePolyline(pts, 6));
  });

  it('falls back to precision 6 when precision 5 lands outside Catalunya, and logs it', () => {
    const log = new RequestLog('/v1/plan');
    expect(decodeLegGeometry(encodePolyline(pts, 6), log)).toEqual(pts);
    expect(log.notes).toContain('geometry-precision-6');
  });
});

describe('itinerary ids (api-contract §2.8)', () => {
  it('are deterministic over the transit-leg signature', async () => {
    const [a] = await mapTmbPlan(itinerary({}), { index: stationIndex });
    const [b] = await mapTmbPlan(itinerary({}), { index: stationIndex });
    expect(a.id).toBe(b.id);
    expect(itinerarySignature(a.legs as Leg[])).toBe('L3|TMB:6660122|TMB:6660328|3');
  });
});
