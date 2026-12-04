// TMB iMetro → Arrival[] (testing §3.1): recorded responses → goldens, field mapping, string
// codes, de-duplication of shared codes and the empty L9/L10 answer.
import { describe, expect, it } from 'vitest';
import { finalizeArrivals } from '../../../server/lib/arrivals';
import { mapImetro, type ImetroResponse } from '../../../server/providers/tmb-imetro';
import { metroGolden, serializeGolden } from '../golden';
import { IMETRO_SETS, imetroCapturedAt, imetroRaw, type ImetroSet } from '../realtime-fixtures';

const CASES = (Object.keys(IMETRO_SETS) as ImetroSet[]).flatMap((id) => IMETRO_SETS[id].map((code) => [id, code] as const));

describe('recorded iMetro responses → goldens (tests/fixtures/expected/realtime)', () => {
  it.each(CASES)('%s code %s', async (id, code) => {
    const golden = metroGolden(imetroRaw(id), code, imetroCapturedAt(id));
    await expect(serializeGolden(golden)).toMatchFileSnapshot(`../../fixtures/expected/realtime/metro-${code}.json`);
  });
});

describe('mapImetro', () => {
  it('maps nom_linia, desti_trajecte, codi_via, temps_arribada; realtime from tmb-imetro', () => {
    const raw = imetroRaw('sants-l5');
    const { arrivals, sourceUpdatedAt } = mapImetro(raw, '518');
    expect(sourceUpdatedAt).toBe(raw.timestamp);
    expect(arrivals.length).toBeGreaterThan(0);
    for (const a of arrivals) {
      expect(a.line).toBe('L5');
      expect(["Vall d'Hebron", 'Cornellà Centre']).toContain(a.headsign);
      expect(['1', '2']).toContain(a.track);
      expect(a.at).toBeGreaterThan(1.7e12);
      expect(a).toMatchObject({ realtime: true, source: 'tmb-imetro' });
    }
  });

  it('keeps only the requested code when one answer covers two stations', () => {
    const raw = imetroRaw('diagonal-l3-l5');
    expect(mapImetro(raw, '328').arrivals.every((a) => a.line === 'L3')).toBe(true);
    expect(mapImetro(raw, '521').arrivals.every((a) => a.line === 'L5')).toBe(true);
  });

  it('accepts codi_* and temps_arribada as strings', () => {
    const raw = imetroRaw('sants-l5');
    const stringly = JSON.parse(JSON.stringify(raw), (k, v) => (/^(codi_|temps_arribada)/.test(k) && typeof v === 'number' ? String(v) : v)) as ImetroResponse;
    expect(mapImetro(stringly, '518').arrivals).toEqual(mapImetro(raw, '518').arrivals);
  });

  it('L9S/L10S at Collblanc are listed with no trains → [] (client shows the schedule)', () => {
    expect(mapImetro(imetroRaw('no-l9'), '916').arrivals).toEqual([]);
  });

  it('de-duplicates trains listed under two lines of a shared code; drops non-v1 lines', () => {
    const train = { codi_servei: '1', temps_arribada: 1796414700000 };
    const station = (line: string) => ({ codi_via: 1, codi_estacio: 916, linies_trajectes: [{ nom_linia: line, desti_trajecte: 'Aeroport T1', propers_trens: [train] }] });
    const raw: ImetroResponse = {
      timestamp: 1796414600000,
      linies: [
        { nom_linia: 'L9S', estacions: [station('L9S')] },
        { nom_linia: 'L10S', estacions: [station('L9S')] },
        { nom_linia: 'FM', estacions: [station('FM')] },
      ],
    };
    expect(mapImetro(raw, '916').arrivals).toHaveLength(1);
  });
});

describe('finalizeArrivals (api-contract §6)', () => {
  const now = 1_796_414_700_000;
  const a = (line: string, headsign: string, dt: number) => ({ line, headsign, at: now + dt * 1000, realtime: true, source: 'tmb-imetro' as const });

  it('drops arrivals more than 30 s past, sorts, ≤ 3 per (line, headsign), ≤ 12 total', () => {
    const list = [
      a('L5', 'A', 200), a('L5', 'A', -31), a('L5', 'A', -29), a('L5', 'A', 100), a('L5', 'A', 400), a('L5', 'A', 600),
      ...Array.from({ length: 20 }, (_, i) => a(`L${(i % 5) + 1}`, `H${i % 7}`, 1000 + i)),
    ];
    const out = finalizeArrivals(list, now);
    expect(out.length).toBe(12);
    expect(out.map((x) => x.at)).toEqual([...out.map((x) => x.at)].sort((p, q) => p - q));
    expect(out.some((x) => x.at === now - 31_000)).toBe(false);
    expect(out.filter((x) => x.line === 'L5' && x.headsign === 'A').map((x) => (x.at - now) / 1000)).toEqual([-29, 100, 200]);
    const perKey = new Map<string, number>();
    for (const x of out) perKey.set(`${x.line}|${x.headsign}`, (perKey.get(`${x.line}|${x.headsign}`) ?? 0) + 1);
    expect(Math.max(...perKey.values())).toBeLessThanOrEqual(3);
  });
});
