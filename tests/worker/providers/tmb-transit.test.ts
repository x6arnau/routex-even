import { describe, expect, it } from 'vitest';
import type { StationId } from '../../../shared/types';
import { curatedFile, stationIndex } from '../../../server/lib/data';
import { exitKind, mapCorresp, mapExits, parseTmbDate, physicalKind, type CorrespProps, type FeatureCollection } from '../../../server/providers/tmb-transit';
import { plannerMeta, transitLookup } from '../fixtures';
import { exitsGolden, serializeGolden, transfersGolden } from '../golden';
import diagonalMeta from '../../fixtures/expected/stations/TMB-6660328.meta.json';

const SAGRADA = 'TMB:6660216' as StationId;
const capturedAt = Date.parse(plannerMeta('ft1').capturedAt);

describe('accessos + fisics → StationExit[]', () => {
  it('matches the golden for Sagrada Família (recorded 2026-12-04)', async () => {
    const golden = exitsGolden(SAGRADA, transitLookup, capturedAt)!;
    await expect(serializeGolden(golden)).toMatchFileSnapshot('../../fixtures/expected/stations/TMB-6660216.exits.json');
  });

  it('maps ids, GeoJSON [lon, lat], accessibility, kinds and the update date', () => {
    const golden = exitsGolden(SAGRADA, transitLookup, capturedAt)!;
    expect(golden.source).toBe('tmb-transit');
    expect(golden.data).toHaveLength(4);
    const exit = golden.data.find((e) => e.name === 'Mallorca - Marina')!;
    expect(exit).toMatchObject({ id: 'TMB:6660216:21601', stationId: SAGRADA, kind: 'mixed', accessible: true, source: 'TMB' });
    expect(exit.location.lat).toBeCloseTo(41.40387, 4);
    expect(exit.location.lon).toBeCloseTo(2.17574, 4);
    expect(golden.sourceUpdatedAt).toBe(Date.UTC(2026, 11, 3));
    expect([...golden.data].map((e) => e.name)).toEqual([...golden.data].map((e) => e.name).sort((a, b) => a.localeCompare(b, 'ca')));
  });

  it('derives kind from physical access types', () => {
    expect(physicalKind('Ascensor')).toBe('elevator');
    expect(physicalKind("Escala d'obra")).toBe('stairs');
    expect(physicalKind('Escala mecànica')).toBe('escalator');
    expect(exitKind(['Ascensor'], 1)).toBe('elevator');
    expect(exitKind(["Escala d'obra", "Escala d'obra"], 0)).toBe('stairs');
    expect(exitKind(['Ascensor', "Escala d'obra"], 1)).toBe('mixed');
    expect(exitKind([], 1)).toBe('elevator');
    expect(exitKind([undefined], 0)).toBe('mixed');
  });

  it('skips features without a point and parses TMB dates', () => {
    const out = mapExits(SAGRADA, { features: [{ geometry: null, properties: { CODI_ACCES: 1, NOM_ACCES: 'X' } }] }, {});
    expect(out.exits).toEqual([]);
    expect(parseTmbDate('2026-12-03Z')).toBe(Date.UTC(2026, 11, 3));
    expect(parseTmbDate(undefined)).toBeUndefined();
  });
});

describe('corresp → TransferInfo[]', () => {
  it('keeps metro rows on v1 TMB lines only', () => {
    const fc = transitLookup('corresp-5-523.json') as FeatureCollection<CorrespProps>;
    const rows = mapCorresp(SAGRADA, 'L5', fc, stationIndex);
    expect(rows).toEqual([{ stationId: SAGRADA, fromLine: 'L5', toLine: 'L2', toStationId: SAGRADA, minTransferS: 180, source: 'TMB' }]);
  });

  it('merges with the curated table (Diagonal ↔ FGC Provença)', async () => {
    const diagonal = 'TMB:6660328' as StationId;
    const golden = transfersGolden(diagonal, transitLookup, Date.parse(diagonalMeta.capturedAt), stationIndex, curatedFile)!;
    await expect(serializeGolden(golden)).toMatchFileSnapshot('../../fixtures/expected/stations/TMB-6660328.transfers.json');
    expect(golden.source).toBe('merged');
    const toFgc = golden.data.find((t) => t.fromLine === 'L5' && t.toLine === 'L6')!;
    expect(toFgc).toMatchObject({ toStationId: 'FGC:PR', minTransferS: 420, source: 'curated', hint: { es: 'Sigue las indicaciones a FGC Provença' } });
    const inStation = golden.data.find((t) => t.fromLine === 'L3' && t.toLine === 'L5')!;
    expect(inStation).toMatchObject({ toStationId: diagonal, minTransferS: 240, source: 'curated' });
  });
});
