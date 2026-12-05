// Dev tile fetcher for `tiles=fixtures` (slice 9): answers from the recorded tiles in
// tests/fixtures/tiles/<icgc|ofm>/<z>/<x>/<y>.pbf (scripts/record-tiles.ts, transportation layer
// only). A tile that was not recorded is "no tile here" (null), never a network call, so HUD runs
// never hit ICGC or OpenFreeMap. Only reached through `if (import.meta.env.DEV) await import(...)`.
import type { TileId } from '../map/mercator';
import type { TileFetcher, TileSourceId } from '../map/tiles';
import { DEV_SENTINEL } from './sentinel';

export const FIXTURE_TILES_MARKER = DEV_SENTINEL;

const TILES = import.meta.glob<string>('../../tests/fixtures/tiles/*/*/*/*.pbf', { query: '?url', import: 'default' });

export function fixtureTilePath(source: TileSourceId, t: TileId): string {
  return `../../tests/fixtures/tiles/${source}/${t.z}/${t.x}/${t.y}.pbf`;
}

export function fixtureTileFetcher(): TileFetcher {
  return {
    name: 'fixtures',
    async fetch(source, t) {
      const load = TILES[fixtureTilePath(source, t)];
      if (!load) return null;
      const res = await fetch(await load());
      if (!res.ok) throw new Error(`fixture tile HTTP ${res.status}`);
      return new Uint8Array(await res.arrayBuffer());
    },
  };
}
