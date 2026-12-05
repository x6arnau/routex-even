// Map test helpers: the recorded tiles (tests/fixtures/tiles) read from disk, a fake fetcher and
// the espanya-sagrada plan. Not a test file.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { decodePolyline } from '../../../shared/polyline';
import type { Itinerary, LatLon } from '../../../shared/types';
import type { TileId } from '../../../src/map/mercator';
import { decodeTile, type DecodedTile, type TileFetcher, type TileSourceId } from '../../../src/map/tiles';
import planJson from '../../fixtures/expected/plan/espanya-sagrada.json';

export const TILES_DIR = path.resolve(import.meta.dirname, '../../fixtures/tiles');

export function tileFile(source: TileSourceId, t: TileId): string {
  return path.join(TILES_DIR, source, String(t.z), String(t.x), `${t.y}.pbf`);
}

export function fixtureBytes(source: TileSourceId, t: TileId): Uint8Array | null {
  const file = tileFile(source, t);
  return existsSync(file) ? new Uint8Array(readFileSync(file)) : null;
}

/** Decoded recorded tiles (missing ones skipped), as the loader would return them. */
export function fixtureTiles(ids: readonly TileId[], source: TileSourceId = 'icgc'): DecodedTile[] {
  return ids.flatMap((t) => {
    const bytes = fixtureBytes(source, t);
    return bytes ? [decodeTile(bytes, t, source)] : [];
  });
}

export function fixtureFetcher(): TileFetcher & { calls: string[] } {
  const calls: string[] = [];
  return {
    name: 'test-fixtures',
    calls,
    async fetch(source, t) {
      calls.push(`${source}/${t.z}/${t.x}/${t.y}`);
      return fixtureBytes(source, t);
    },
  };
}

export const PLAN: Itinerary = (planJson as unknown as { data: Itinerary[] }).data[0];
export const FIRST_WALK: LatLon[] = decodePolyline(PLAN.legs[0].geometry, 6);
