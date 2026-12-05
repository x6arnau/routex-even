// DATA_DATES (HUD boot card + phone Licences, F09) must match the shipped data's metadata: the
// TMB terms ask for the date of last update, so a data rebuild without updating them must fail.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DATA_DATES, formatDataDate } from '../../../src/data/data-dates';

function meta<T>(file: string): T {
  return (JSON.parse(readFileSync(new URL(`../../../server/data/${file}`, import.meta.url), 'utf8')) as { meta: T }).meta;
}

describe('DATA_DATES', () => {
  it('TMB = stations.json meta.tmb.dataDate (the Transit DATA field)', () => {
    expect(DATA_DATES.tmb).toBe(meta<{ tmb: { dataDate: string } }>('stations.json').tmb.dataDate);
  });

  it('FGC = fgc-patterns.json meta.builtAt (date part)', () => {
    expect(DATA_DATES.fgc).toBe(meta<{ builtAt: string }>('fgc-patterns.json').builtAt.slice(0, 10));
  });

  it('OSM = osm-exits.json meta.osmBase (date part)', () => {
    expect(DATA_DATES.osm).toBe(meta<{ osmBase: string }>('osm-exits.json').osmBase.slice(0, 10));
  });

  it('formats dd/mm/yyyy in Spanish, ISO in English', () => {
    expect(formatDataDate('2026-12-03', 'es')).toBe('03/12/2026');
    expect(formatDataDate('2026-12-03', 'en')).toBe('2026-12-03');
  });
});
