// Vector tiles (slice 9): layer filtering, decoding the recorded ICGC / OpenFreeMap fixtures,
// road classes, LRU eviction and the loader's ICGC → OpenFreeMap fallback, cache and prefetch.
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BASE_Z, toWorld, type TileId } from '../../../src/map/mercator';
import {
  decodeTile,
  filterTileLayers,
  httpTileFetcher,
  ICGC_BACKOFF_MS,
  OFM_BACKOFF_MS,
  OFM_TILEJSON_URL,
  LruIndex,
  MemoryTileStore,
  roadClass,
  TILE_TTL_MS,
  TileLoader,
  type TileFetcher,
} from '../../../src/map/tiles';
import { FIRST_WALK, fixtureBytes, fixtureFetcher, TILES_DIR } from './helpers';

const START = toWorld(FIRST_WALK[0], BASE_Z);
const Z16: TileId = { z: 16, x: Math.floor(START.x / 256), y: Math.floor(START.y / 256) };
const OFM_ID: TileId = (() => {
  const x = readdirSync(path.join(TILES_DIR, 'ofm', '14'))[0];
  const y = readdirSync(path.join(TILES_DIR, 'ofm', '14', x))[0].replace('.pbf', '');
  return { z: 14, x: Number(x), y: Number(y) };
})();

/** A minimal MVT layer message named `name` (field 3 of the tile). */
function fakeLayer(name: string): Uint8Array {
  const nameBytes = new TextEncoder().encode(name);
  const body = [0x78, 2, 0x0a, nameBytes.length, ...nameBytes, 0x28, 0x80, 0x20];
  return new Uint8Array([0x1a, body.length, ...body]);
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

describe('filterTileLayers', () => {
  it('keeps only the transportation layer, byte for byte, and is idempotent', () => {
    const tile = fixtureBytes('icgc', Z16)!;
    expect(tile).not.toBeNull();
    const mixed = concat(fakeLayer('building'), tile, fakeLayer('poi'));
    expect(Array.from(filterTileLayers(mixed))).toEqual(Array.from(tile));
    expect(Array.from(filterTileLayers(tile))).toEqual(Array.from(tile));
    expect(filterTileLayers(fakeLayer('water')).length).toBe(0);
  });
});

describe('decodeTile', () => {
  it('decodes the recorded ICGC z16 tile at Plaça d’Espanya into street lines inside the tile', () => {
    const decoded = decodeTile(fixtureBytes('icgc', Z16)!, Z16, 'icgc');
    expect(decoded.source).toBe('icgc');
    expect(decoded.lines.length).toBeGreaterThan(5);
    expect(new Set(decoded.lines.map((l) => l.cls))).toContain('minor');
    for (const line of decoded.lines) {
      for (let i = 0; i < line.pts.length; i += 2) {
        // MVT geometry may run a little past the tile edge (buffer).
        expect(line.pts[i]).toBeGreaterThan(Z16.x * 256 - 64);
        expect(line.pts[i]).toBeLessThan((Z16.x + 1) * 256 + 64);
        expect(line.pts[i + 1]).toBeGreaterThan(Z16.y * 256 - 64);
        expect(line.pts[i + 1]).toBeLessThan((Z16.y + 1) * 256 + 64);
      }
    }
  });

  it('decodes the recorded OpenFreeMap z14 tile (OpenMapTiles classes)', () => {
    const decoded = decodeTile(fixtureBytes('ofm', OFM_ID)!, OFM_ID, 'ofm');
    expect(decoded.lines.length).toBeGreaterThan(50);
    const classes = new Set(decoded.lines.map((l) => l.cls));
    expect(classes.has('major') || classes.has('medium')).toBe(true);
  });

  it('maps classes to buckets and drops curbs, sidewalks and tunnels', () => {
    expect(roadClass({ class: 'primary' })).toBe('major');
    expect(roadClass({ class: 'busway' })).toBe('medium');
    expect(roadClass({ class: 'minor' })).toBe('minor');
    expect(roadClass({ class: 'pedestrian' })).toBe('path');
    expect(roadClass({ class: 'minor_limit' })).toBeNull();
    expect(roadClass({ class: 'sidewalk' })).toBeNull();
    expect(roadClass({ class: 'rail', brunnel: 'tunnel' })).toBeNull();
  });
});

describe('LRU cache', () => {
  it('evicts the least recently used key past the limit', () => {
    const lru = new LruIndex(3);
    expect(lru.add('a', 1)).toEqual([]);
    expect(lru.add('b', 2)).toEqual([]);
    expect(lru.add('c', 3)).toEqual([]);
    lru.touch('a', 4); // a is now the newest
    expect(lru.add('d', 5)).toEqual(['b']);
    expect(lru.add('e', 6)).toEqual(['c']);
    expect(lru.size).toBe(3);
    expect(lru.has('a')).toBe(true);
  });

  it('MemoryTileStore keeps at most `max` tiles, touched ones survive', async () => {
    const store = new MemoryTileStore(2);
    const t = (n: number) => ({ data: new Uint8Array([n]), fetchedAt: 0 });
    await store.put('x', t(1), 1);
    await store.put('y', t(2), 2);
    await store.get('x', 3);
    await store.put('z', t(3), 4);
    expect(store.keys().sort()).toEqual(['x', 'z']);
    expect(await store.get('y', 5)).toBeNull();
  });
});

describe('TileLoader', () => {
  it('serves ICGC from the cache after the first fetch (filtered bytes stored)', async () => {
    const fetcher = fixtureFetcher();
    const store = new MemoryTileStore(10);
    const loader = new TileLoader({ fetcher, store, now: () => 1_000 });
    const a = await loader.load(Z16);
    expect(a?.source).toBe('icgc');
    const again = new TileLoader({ fetcher, store, now: () => 2_000 });
    await again.load(Z16);
    expect(fetcher.calls).toEqual([`icgc/16/${Z16.x}/${Z16.y}`]);
  });

  it('falls back to the OpenFreeMap parent tile on ICGC errors and backs off ICGC', async () => {
    const calls: string[] = [];
    let now = 0;
    const fetcher: TileFetcher = {
      name: 'flaky',
      async fetch(source, t) {
        calls.push(source);
        if (source === 'icgc') throw new Error('network down');
        return fixtureBytes('ofm', t);
      },
    };
    const logs: string[] = [];
    const loader = new TileLoader({ fetcher, store: new MemoryTileStore(10), now: () => now, log: (l) => logs.push(l) });
    // z16 children of the recorded OpenFreeMap z14 tile.
    const child: TileId = { z: 16, x: OFM_ID.x * 4 + 1, y: OFM_ID.y * 4 + 1 };
    const ids: TileId[] = [child, { ...child, x: child.x + 1 }];
    const first = await loader.load(ids[0]);
    expect(first?.source).toBe('ofm');
    expect(first?.z).toBe(14);
    expect(logs.some((l) => /^tiles source=ofm reason=icgc-error$/.test(l))).toBe(true);
    await loader.load(ids[1]); // second ICGC failure → back-off
    calls.length = 0;
    now = 1_000;
    await loader.load({ ...child, y: child.y + 1 });
    expect(calls).not.toContain('icgc');
    now = ICGC_BACKOFF_MS + 2_000;
    await loader.load({ ...child, y: child.y + 2 });
    expect(calls).toContain('icgc');
    // Same OFM parent for every z16 child: loadAll dedupes it.
    expect((await loader.loadAll(ids)).length).toBe(1);
  });

  it('a 404 is "no data", not a failure (no OpenFreeMap call)', async () => {
    const calls: string[] = [];
    const loader = new TileLoader({
      fetcher: { name: 'empty', fetch: async (source) => (calls.push(source), null) },
      store: new MemoryTileStore(10),
    });
    expect(await loader.load(Z16)).toBeNull();
    expect(calls).toEqual(['icgc']);
  });

  it('uses a stale cached tile when the refetch fails', async () => {
    const store = new MemoryTileStore(10);
    await store.put(`icgc/16/${Z16.x}/${Z16.y}`, { data: fixtureBytes('icgc', Z16)!, fetchedAt: 0 }, 0);
    const loader = new TileLoader({
      fetcher: { name: 'down', fetch: async () => { throw new Error('down'); } },
      store,
      now: () => TILE_TTL_MS + 1,
    });
    expect((await loader.load(Z16))?.source).toBe('icgc');
  });

  it('prefetch fills the cache from ICGC only', async () => {
    const fetcher = fixtureFetcher();
    const store = new MemoryTileStore(50);
    const loader = new TileLoader({ fetcher, store });
    const n = await loader.prefetch([Z16, { ...Z16, x: Z16.x + 1 }]);
    expect(n).toBe(2);
    expect(fetcher.calls.every((c) => c.startsWith('icgc/'))).toBe(true);
    expect(store.size).toBe(2);
  });

  it('prefetch and a load of the same tile share one request', async () => {
    const calls: string[] = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const fetcher: TileFetcher = {
      name: 'slow',
      async fetch(source, t) {
        calls.push(`${source}/${tileKeyOf(t)}`);
        await gate;
        return fixtureBytes(source, t);
      },
    };
    const loader = new TileLoader({ fetcher, store: new MemoryTileStore(10) });
    const prefetch = loader.prefetch([Z16]);
    const load = loader.load(Z16);
    release();
    expect(await prefetch).toBe(1);
    expect((await load)?.source).toBe('icgc');
    expect(calls).toEqual([`icgc/${tileKeyOf(Z16)}`]);
  });

  it('only network answers move the ICGC back-off: cache hits neither reset nor add to it', async () => {
    const store = new MemoryTileStore(20);
    // Two tiles cached (fresh), the rest only on a network that is down for ICGC.
    const cachedIds = [Z16, { ...Z16, x: Z16.x + 1 }];
    for (const id of cachedIds) await store.put(`icgc/${tileKeyOf(id)}`, { data: fixtureBytes('icgc', Z16)!, fetchedAt: 0 }, 0);
    const calls: string[] = [];
    const logs: string[] = [];
    const fetcher: TileFetcher = {
      name: 'icgc-down',
      async fetch(source, t) {
        calls.push(source);
        if (source === 'icgc') throw new Error('down');
        return fixtureBytes('ofm', t);
      },
    };
    const loader = new TileLoader({ fetcher, store, now: () => 1_000, log: (l) => logs.push(l) });
    // Uncached, cached, uncached: the cache hit in between does not reset the count → back-off.
    await loader.load({ ...Z16, y: Z16.y + 5 });
    await loader.load(cachedIds[0]);
    await loader.load({ ...Z16, y: Z16.y + 6 });
    expect(logs).toContain(`tiles backoff source=icgc s=${ICGC_BACKOFF_MS / 1000}`);
    calls.length = 0;
    await loader.load({ ...Z16, y: Z16.y + 7 });
    expect(calls).not.toContain('icgc');
  });

  it('backs off OpenFreeMap too after repeated failures', async () => {
    let now = 0;
    const calls: string[] = [];
    const logs: string[] = [];
    const loader = new TileLoader({
      fetcher: { name: 'down', fetch: async (source) => { calls.push(source); throw new Error('down'); } },
      store: new MemoryTileStore(10),
      now: () => now,
      log: (l) => logs.push(l),
    });
    const far = (dy: number): TileId => ({ z: 16, x: Z16.x, y: Z16.y + dy * 4 }); // a different z14 parent each time
    expect(await loader.load(far(1))).toBeNull();
    expect(await loader.load(far(2))).toBeNull();
    expect(logs).toContain(`tiles backoff source=ofm s=${OFM_BACKOFF_MS / 1000}`);
    calls.length = 0;
    now = 1_000;
    expect(await loader.load(far(3))).toBeNull();
    expect(calls).toEqual([]); // both sources backing off: no request at all
  });

  it('takes the store as a promise (the boot never waits for IndexedDB)', async () => {
    let resolveStore: (s: MemoryTileStore) => void = () => undefined;
    const pending = new Promise<MemoryTileStore>((resolve) => (resolveStore = resolve));
    const logs: string[] = [];
    const fetcher = fixtureFetcher();
    const loader = new TileLoader({ fetcher, store: pending, log: (l) => logs.push(l) });
    const tile = loader.load(Z16);
    expect(logs).toEqual([]);
    const store = new MemoryTileStore(10);
    resolveStore(store);
    expect((await tile)?.source).toBe('icgc');
    expect(logs).toContain('tiles cache=memory fetcher=test-fixtures');
    expect(store.size).toBe(1);
  });
});

describe('httpTileFetcher', () => {
  /** A fetch that never answers until aborted (a stalled connection). */
  function stalled(calls: string[]): typeof fetch {
    return ((url: string, init?: RequestInit) => {
      calls.push(String(url));
      return new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
    }) as unknown as typeof fetch;
  }

  it('the OpenFreeMap TileJSON request times out like a tile request', async () => {
    const calls: string[] = [];
    const fetcher = httpTileFetcher({ fetchImpl: stalled(calls), timeoutMs: 30 });
    const started = Date.now();
    await expect(fetcher.fetch('ofm', OFM_ID)).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(calls).toEqual([OFM_TILEJSON_URL]);
  });

  it('concurrent OpenFreeMap loads share one TileJSON request; a failed one is retried later', async () => {
    const calls: string[] = [];
    let tileJsonOk = false;
    const fetchImpl = (async (url: string) => {
      calls.push(String(url));
      if (url === OFM_TILEJSON_URL) {
        await new Promise((r) => setTimeout(r, 5));
        if (!tileJsonOk) return new Response('nope', { status: 503 });
        return new Response(JSON.stringify({ tiles: ['https://tiles.openfreemap.org/planet/x/{z}/{x}/{y}.pbf'] }), { status: 200 });
      }
      return new Response(new Uint8Array([]), { status: 200 });
    }) as unknown as typeof fetch;
    const fetcher = httpTileFetcher({ fetchImpl });
    const results = await Promise.allSettled([fetcher.fetch('ofm', OFM_ID), fetcher.fetch('ofm', { ...OFM_ID, x: OFM_ID.x + 1 })]);
    expect(results.every((r) => r.status === 'rejected')).toBe(true);
    expect(calls.filter((u) => u === OFM_TILEJSON_URL)).toHaveLength(1);
    tileJsonOk = true;
    await Promise.all([fetcher.fetch('ofm', OFM_ID), fetcher.fetch('ofm', { ...OFM_ID, x: OFM_ID.x + 1 })]);
    expect(calls.filter((u) => u === OFM_TILEJSON_URL)).toHaveLength(2);
    expect(calls.filter((u) => u.endsWith('.pbf'))).toHaveLength(2);
  });
});

function tileKeyOf(t: TileId): string {
  return `${t.z}/${t.x}/${t.y}`;
}
