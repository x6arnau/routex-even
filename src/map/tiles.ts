// Vector tiles for the minimap and the overview (data-sources.md "ICGC ContextMaps vector tiles",
// "OpenFreeMap", architecture §7.2). Called directly from the WebView.
//
// - Primary: ICGC ContextMaps z ≤ 16 (`geoserveis.icgc.cat/vector-tiles/contextmaps/{z}/{x}/{y}.pbf`,
//   CC BY 4.0 / ODbL, no key, CORS *). Fallback: OpenFreeMap z ≤ 14 (overzoomed; the versioned
//   tile path comes from its TileJSON, fetched once per hour with the tile timeout and shared by
//   concurrent loads). After ICGC_FAILS_FOR_BACKOFF network failures in a row ICGC is skipped for
//   ICGC_BACKOFF_MS, and OpenFreeMap for OFM_BACKOFF_MS after as many; only network answers count
//   (cache hits neither reset nor add to the count); a 404 is "no data", never a failure.
// - Concurrent requests for the same raw tile (prefetch, minimap, overview) share one fetch.
// - The store may be a promise (glasses-main: the IndexedDB open never delays the boot); loads
//   wait for it.
// - Only the `transportation` layer is kept (filterTileLayers copies the layer bytes verbatim):
//   a z16 tile drops from ~19 KB to ~2 KB, so the cache holds ~200 tiles in a few hundred KB.
// - Cache: IndexedDB `routex-tiles` / `tiles`, LRU by lastUsedAt, ~200 tiles, 7 days per tile
//   (a stale tile is still used when the refetch fails); without IndexedDB an in-memory LRU of
//   MEMORY_CACHE_TILES tiles. Decoded tiles are memoised (DECODED_MAX).
// - Logs (never coordinates or tile x/y): `tiles source=<icgc|ofm> reason=` on a source switch,
//   `tiles cache=<idb|memory>` once.
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { tileKey, TILE_PX, type TileId } from './mercator';

export type TileSourceId = 'icgc' | 'ofm';
/** Rendering buckets (weight and brightness per bucket, render.ts). */
export type RoadClass = 'major' | 'medium' | 'minor' | 'path' | 'rail';

export const ICGC_MAX_Z = 16;
export const OFM_MAX_Z = 14;
export const TILE_TTL_MS = 7 * 24 * 3600_000;
export const IDB_CACHE_TILES = 200;
export const MEMORY_CACHE_TILES = 30;
export const DECODED_MAX = 48;
export const ICGC_FAILS_FOR_BACKOFF = 2;
export const ICGC_BACKOFF_MS = 120_000;
export const OFM_BACKOFF_MS = 60_000;
export const KEEP_LAYERS: ReadonlySet<string> = new Set(['transportation']);

export const ICGC_TILE_URL = 'https://geoserveis.icgc.cat/vector-tiles/contextmaps/{z}/{x}/{y}.pbf';
export const OFM_TILEJSON_URL = 'https://tiles.openfreemap.org/planet';

/** One line feature in world pixels at the tile's own zoom (flat x,y pairs). */
export interface TileLine {
  cls: RoadClass;
  pts: Float64Array;
}

export interface DecodedTile {
  source: TileSourceId;
  z: number;
  x: number;
  y: number;
  lines: TileLine[];
}

// ─────────────────────────── MVT bytes ───────────────────────────

function readVarint(b: Uint8Array, p: { i: number }): number {
  let value = 0;
  let shift = 0;
  let byte: number;
  do {
    if (p.i >= b.length) throw new Error('truncated varint');
    byte = b[p.i++];
    value += (byte & 0x7f) * 2 ** shift;
    shift += 7;
  } while (byte & 0x80);
  return value;
}

function skipField(b: Uint8Array, p: { i: number }, wire: number): void {
  if (wire === 0) readVarint(b, p);
  else if (wire === 1) p.i += 8;
  else if (wire === 2) p.i += readVarint(b, p);
  else if (wire === 5) p.i += 4;
  else throw new Error(`unsupported wire type ${wire}`);
}

function layerName(b: Uint8Array, start: number, end: number): string {
  const p = { i: start };
  while (p.i < end) {
    const key = readVarint(b, p);
    const wire = key & 7;
    if (key >>> 3 === 1 && wire === 2) {
      const len = readVarint(b, p);
      return new TextDecoder().decode(b.subarray(p.i, p.i + len));
    }
    skipField(b, p, wire);
  }
  return '';
}

/**
 * Keeps only the layers in `keep` (MVT field 3, copied verbatim): the result is a valid tile.
 * Idempotent, so already-filtered fixtures pass through unchanged.
 */
export function filterTileLayers(bytes: Uint8Array, keep: ReadonlySet<string> = KEEP_LAYERS): Uint8Array {
  const parts: Uint8Array[] = [];
  const p = { i: 0 };
  while (p.i < bytes.length) {
    const start = p.i;
    const key = readVarint(bytes, p);
    const wire = key & 7;
    if (key >>> 3 === 3 && wire === 2) {
      const len = readVarint(bytes, p);
      const end = p.i + len;
      if (end > bytes.length) throw new Error('truncated layer');
      if (keep.has(layerName(bytes, p.i, end))) parts.push(bytes.subarray(start, end));
      p.i = end;
    } else {
      skipField(bytes, p, wire);
    }
  }
  const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
  let o = 0;
  for (const part of parts) {
    out.set(part, o);
    o += part.length;
  }
  return out;
}

/** OpenMapTiles + ICGC `transportation` class → bucket; null = not drawn (curbs, sidewalks, tunnels). */
export function roadClass(props: Record<string, unknown>): RoadClass | null {
  if (props.brunnel === 'tunnel') return null;
  switch (props.class) {
    case 'motorway':
    case 'trunk':
    case 'primary':
      return 'major';
    case 'secondary':
    case 'tertiary':
    case 'busway':
      return 'medium';
    case 'minor':
    case 'street':
      return 'minor';
    case 'service':
    case 'pedestrian':
    case 'path':
    case 'track':
    case 'footway':
      return 'path';
    case 'rail':
    case 'transit':
      return 'rail';
    default:
      // minor_limit (curb lines), sidewalk, ferry, aerialway, raceway…
      return null;
  }
}

/** Decodes the transportation lines of a tile into world pixels at the tile's zoom. */
export function decodeTile(bytes: Uint8Array, id: TileId, source: TileSourceId): DecodedTile {
  const tile = new VectorTile(new PbfReader(bytes));
  const layer = tile.layers.transportation;
  const lines: TileLine[] = [];
  if (layer) {
    const k = TILE_PX / layer.extent;
    const ox = id.x * TILE_PX;
    const oy = id.y * TILE_PX;
    for (let i = 0; i < layer.length; i++) {
      const feature = layer.feature(i);
      if (feature.type !== 2) continue;
      const cls = roadClass(feature.properties);
      if (!cls) continue;
      for (const ring of feature.loadGeometry()) {
        if (ring.length < 2) continue;
        const pts = new Float64Array(ring.length * 2);
        ring.forEach((pt, j) => {
          pts[j * 2] = ox + pt.x * k;
          pts[j * 2 + 1] = oy + pt.y * k;
        });
        lines.push({ cls, pts });
      }
    }
  }
  return { source, z: id.z, x: id.x, y: id.y, lines };
}

// ─────────────────────────── LRU cache ───────────────────────────

/** LRU bookkeeping by last use; `add` returns the keys to evict so that size ≤ max. */
export class LruIndex {
  private readonly used = new Map<string, number>();

  constructor(readonly max: number) {}

  get size(): number {
    return this.used.size;
  }

  has(key: string): boolean {
    return this.used.has(key);
  }

  lastUsed(key: string): number | undefined {
    return this.used.get(key);
  }

  touch(key: string, at: number): void {
    if (this.used.has(key)) this.used.set(key, at);
  }

  delete(key: string): void {
    this.used.delete(key);
  }

  add(key: string, at: number): string[] {
    this.used.set(key, at);
    const evicted: string[] = [];
    while (this.used.size > this.max) {
      let oldest: string | null = null;
      let oldestAt = Infinity;
      for (const [k, t] of this.used) {
        if (k !== key && t < oldestAt) {
          oldest = k;
          oldestAt = t;
        }
      }
      if (oldest === null) break;
      this.used.delete(oldest);
      evicted.push(oldest);
    }
    return evicted;
  }
}

export interface CachedTile {
  data: Uint8Array;
  fetchedAt: number;
}

export interface TileStore {
  readonly kind: 'idb' | 'memory';
  get(key: string, now: number): Promise<CachedTile | null>;
  put(key: string, tile: CachedTile, now: number): Promise<void>;
}

export class MemoryTileStore implements TileStore {
  readonly kind = 'memory' as const;
  private readonly tiles = new Map<string, CachedTile>();
  private readonly lru: LruIndex;

  constructor(max = MEMORY_CACHE_TILES) {
    this.lru = new LruIndex(max);
  }

  get size(): number {
    return this.tiles.size;
  }

  keys(): string[] {
    return [...this.tiles.keys()];
  }

  async get(key: string, now: number): Promise<CachedTile | null> {
    const hit = this.tiles.get(key) ?? null;
    if (hit) this.lru.touch(key, now);
    return hit;
  }

  async put(key: string, tile: CachedTile, now: number): Promise<void> {
    this.tiles.set(key, tile);
    for (const old of this.lru.add(key, now)) this.tiles.delete(old);
  }
}

const IDB_NAME = 'routex-tiles';
const IDB_STORE = 'tiles';
const IDB_INDEX = 'lastUsedAt';
/** A read refreshes lastUsedAt at most this often (saves a write per frame). */
const IDB_TOUCH_MS = 60_000;

interface IdbRecord {
  key: string;
  data: ArrayBuffer;
  fetchedAt: number;
  lastUsedAt: number;
}

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error('IndexedDB request failed'));
  });
}

/** IndexedDB LRU store (architecture §7.2). `open` resolves null when IndexedDB is unusable. */
export class IdbTileStore implements TileStore {
  readonly kind = 'idb' as const;

  private constructor(
    private readonly db: IDBDatabase,
    private readonly lru: LruIndex,
  ) {}

  static async open(max = IDB_CACHE_TILES): Promise<IdbTileStore | null> {
    if (typeof indexedDB === 'undefined') return null;
    try {
      const open = indexedDB.open(IDB_NAME, 1);
      open.onupgradeneeded = () => {
        const store = open.result.createObjectStore(IDB_STORE, { keyPath: 'key' });
        store.createIndex(IDB_INDEX, IDB_INDEX);
      };
      const db = await req(open);
      const lru = new LruIndex(max);
      // Key cursor over the lastUsedAt index: builds the LRU without loading tile bytes.
      await new Promise<void>((resolve, reject) => {
        const cursorReq = db.transaction(IDB_STORE, 'readonly').objectStore(IDB_STORE).index(IDB_INDEX).openKeyCursor();
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          if (!cursor) return resolve();
          lru.add(String(cursor.primaryKey), Number(cursor.key));
          cursor.continue();
        };
        cursorReq.onerror = () => reject(cursorReq.error ?? new Error('cursor failed'));
      });
      return new IdbTileStore(db, lru);
    } catch {
      return null;
    }
  }

  async get(key: string, now: number): Promise<CachedTile | null> {
    if (!this.lru.has(key)) return null;
    try {
      const rec = (await req(this.db.transaction(IDB_STORE, 'readonly').objectStore(IDB_STORE).get(key))) as IdbRecord | undefined;
      if (!rec) {
        this.lru.delete(key);
        return null;
      }
      if (now - (this.lru.lastUsed(key) ?? 0) > IDB_TOUCH_MS) {
        this.lru.touch(key, now);
        void req(this.db.transaction(IDB_STORE, 'readwrite').objectStore(IDB_STORE).put({ ...rec, lastUsedAt: now })).catch(() => undefined);
      }
      return { data: new Uint8Array(rec.data), fetchedAt: rec.fetchedAt };
    } catch {
      return null;
    }
  }

  async put(key: string, tile: CachedTile, now: number): Promise<void> {
    const evicted = this.lru.add(key, now);
    try {
      const tx = this.db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      const data = tile.data.slice().buffer;
      store.put({ key, data, fetchedAt: tile.fetchedAt, lastUsedAt: now } satisfies IdbRecord);
      for (const old of evicted) store.delete(old);
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('tile write failed'));
        tx.onabort = () => reject(tx.error ?? new Error('tile write aborted'));
      });
    } catch {
      // Quota or a closed database: the tile is still used this time, just not kept.
    }
  }
}

/** IndexedDB open budget: a blocked or slow open falls back to the memory cache (the boot never waits for it: glasses-main passes the promise). */
const IDB_OPEN_TIMEOUT_MS = 1_500;

/** IndexedDB when it opens in time, else the in-memory LRU (architecture §7.2). */
export async function openTileStore(): Promise<TileStore> {
  const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), IDB_OPEN_TIMEOUT_MS));
  return (await Promise.race([IdbTileStore.open(), timeout])) ?? new MemoryTileStore();
}

// ─────────────────────────── Fetching ───────────────────────────

/** Gets raw tile bytes; resolves null for "no tile here" (404/204), throws on network errors. */
export interface TileFetcher {
  readonly name: string;
  fetch(source: TileSourceId, tile: TileId): Promise<Uint8Array | null>;
}

export const FETCH_TIMEOUT_MS = 8_000;
const TILEJSON_TTL_MS = 3600_000;

/** `fetchImpl(url)` and `read(res)` under one timeout (the body read included): aborts after `timeoutMs`. */
async function timedFetch<T>(fetchImpl: typeof fetch, url: string, timeoutMs: number, read: (res: Response) => Promise<T>): Promise<T> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller?.abort();
      reject(new Error('fetch timeout'));
    }, timeoutMs);
  });
  try {
    return await Promise.race([fetchImpl(url, controller ? { signal: controller.signal } : {}).then(read), timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function readTile(res: Response): Promise<Uint8Array | null> {
  if (res.status === 404 || res.status === 204) return null;
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

async function readTileJson(res: Response): Promise<string> {
  if (!res.ok) throw new Error(`TileJSON HTTP ${res.status}`);
  const json = (await res.json()) as { tiles?: string[] };
  const url = json.tiles?.[0];
  if (!url) throw new Error('TileJSON without tiles');
  return url;
}

export interface HttpTileFetcherOptions {
  fetchImpl?: typeof fetch;
  now?: () => number;
  /** Per request, body included (default FETCH_TIMEOUT_MS). */
  timeoutMs?: number;
}

/**
 * Production fetcher: ICGC by URL template; OpenFreeMap through its TileJSON (cached 1 h, one
 * request shared by concurrent loads, dropped on failure so the next load retries).
 */
export function httpTileFetcher(options: HttpTileFetcherOptions = {}): TileFetcher {
  const fetchImpl = options.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const now = options.now ?? (() => Date.now());
  const timeoutMs = options.timeoutMs ?? FETCH_TIMEOUT_MS;
  let ofmTemplate: { url: Promise<string>; at: number } | null = null;
  const ofmUrl = async (t: TileId): Promise<string> => {
    if (!ofmTemplate || now() - ofmTemplate.at > TILEJSON_TTL_MS) {
      const entry = { url: timedFetch(fetchImpl, OFM_TILEJSON_URL, timeoutMs, readTileJson), at: now() };
      ofmTemplate = entry;
      entry.url.catch(() => {
        if (ofmTemplate === entry) ofmTemplate = null;
      });
    }
    const url = await ofmTemplate.url;
    return url.replace('{z}', String(t.z)).replace('{x}', String(t.x)).replace('{y}', String(t.y));
  };
  return {
    name: 'http',
    async fetch(source, t) {
      const url = source === 'icgc'
        ? ICGC_TILE_URL.replace('{z}', String(t.z)).replace('{x}', String(t.x)).replace('{y}', String(t.y))
        : await ofmUrl(t);
      return timedFetch(fetchImpl, url, timeoutMs, readTile);
    },
  };
}

// ─────────────────────────── Loader ───────────────────────────

export interface TileLoaderDeps {
  fetcher: TileFetcher;
  /** A promise is awaited by the first load (glasses-main: the IndexedDB open runs in the background). */
  store: TileStore | Promise<TileStore>;
  /** Wall clock (TTL, LRU). */
  now?: () => number;
  log?: (line: string) => void;
}

export interface LoadedTile {
  tile: DecodedTile | null;
  /** The source that answered (null: nothing anywhere). */
  source: TileSourceId | null;
}

/**
 * Loads decoded tiles: ICGC at the requested zoom (≤ 16), else the OpenFreeMap parent tile at
 * z ≤ 14. Concurrent requests for the same tile share one fetch.
 */
export class TileLoader {
  private readonly decoded = new Map<string, DecodedTile | null>();
  private readonly inflight = new Map<string, Promise<DecodedTile | null>>();
  /** Raw-bytes stage (prefetch and loads share it). */
  private readonly bytesInflight = new Map<string, Promise<Uint8Array>>();
  private readonly fails: Record<TileSourceId, number> = { icgc: 0, ofm: 0 };
  private readonly skipUntil: Record<TileSourceId, number> = { icgc: 0, ofm: 0 };
  private readonly store: Promise<TileStore>;
  private lastSource: TileSourceId | null = null;
  private readonly now: () => number;
  private readonly log: (line: string) => void;

  constructor(private readonly deps: TileLoaderDeps) {
    this.now = deps.now ?? (() => Date.now());
    this.log = deps.log ?? (() => undefined);
    this.store = Promise.resolve(deps.store);
    void this.store.then((store) => this.log(`tiles cache=${store.kind} fetcher=${deps.fetcher.name}`));
  }

  /** Tiles needed for `ids` (deduplicated by the tile that actually answers), at most 4 in parallel. */
  async loadAll(ids: readonly TileId[]): Promise<DecodedTile[]> {
    const out: DecodedTile[] = [];
    const seen = new Set<string>();
    for (let i = 0; i < ids.length; i += 4) {
      const batch = await Promise.all(ids.slice(i, i + 4).map((id) => this.load(id)));
      for (const t of batch) {
        if (!t) continue;
        const key = `${t.source}/${tileKey(t)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(t);
      }
    }
    return out;
  }

  async load(id: TileId): Promise<DecodedTile | null> {
    const useIcgc = this.now() >= this.skipUntil.icgc && id.z <= ICGC_MAX_Z;
    if (useIcgc) {
      try {
        const tile = await this.get('icgc', id);
        this.noteSource('icgc', 'ok');
        return tile;
      } catch {
        // Counted in bytes(): only network answers move the back-off.
      }
    }
    const z = Math.min(id.z, OFM_MAX_Z);
    const shift = id.z - z;
    const parent = { z, x: Math.floor(id.x / 2 ** shift), y: Math.floor(id.y / 2 ** shift) };
    const key = `ofm/${tileKey(parent)}`;
    // While OpenFreeMap backs off, only what is already decoded or cached is used.
    if (this.now() < this.skipUntil.ofm && !this.decoded.has(key)) {
      try {
        const cached = await (await this.store).get(key, this.now());
        if (!cached) return null;
      } catch {
        return null;
      }
    }
    try {
      const tile = await this.get('ofm', parent);
      this.noteSource('ofm', useIcgc ? 'icgc-error' : 'icgc-backoff');
      return tile;
    } catch {
      return null;
    }
  }

  /** One network answer for `source`: a success resets the failure count, a failure may start the back-off. */
  private noteNetwork(source: TileSourceId, ok: boolean): void {
    if (ok) {
      this.fails[source] = 0;
      return;
    }
    this.fails[source] += 1;
    if (this.fails[source] >= ICGC_FAILS_FOR_BACKOFF) {
      this.skipUntil[source] = this.now() + (source === 'icgc' ? ICGC_BACKOFF_MS : OFM_BACKOFF_MS);
      this.fails[source] = 0;
      this.log(`tiles backoff source=${source} s=${Math.round((source === 'icgc' ? ICGC_BACKOFF_MS : OFM_BACKOFF_MS) / 1000)}`);
    }
  }

  /** The source of the last successful load (overview credit). */
  get source(): TileSourceId | null {
    return this.lastSource;
  }

  private noteSource(source: TileSourceId, reason: string): void {
    if (source !== this.lastSource) {
      if (this.lastSource !== null || source !== 'icgc') this.log(`tiles source=${source} reason=${reason}`);
      this.lastSource = source;
    }
  }

  private get(source: TileSourceId, id: TileId): Promise<DecodedTile | null> {
    const key = `${source}/${tileKey(id)}`;
    if (this.decoded.has(key)) {
      const hit = this.decoded.get(key) ?? null;
      // LRU order for the decoded memo.
      this.decoded.delete(key);
      this.decoded.set(key, hit);
      return Promise.resolve(hit);
    }
    const running = this.inflight.get(key);
    if (running) return running;
    const job = this.fetchDecode(source, id, key).finally(() => this.inflight.delete(key));
    this.inflight.set(key, job);
    return job;
  }

  /**
   * Prefetch (architecture §7.3): fills the cache with ICGC tiles, 4 at a time, without decoding.
   * Stops when ICGC is backing off. Never OpenFreeMap. Resolves the number of tiles now cached.
   */
  async prefetch(ids: readonly TileId[]): Promise<number> {
    let ok = 0;
    for (let i = 0; i < ids.length; i += 4) {
      if (this.now() < this.skipUntil.icgc) break;
      const batch = await Promise.all(
        ids.slice(i, i + 4).map((id) => this.bytes('icgc', id, `icgc/${tileKey(id)}`).then(() => 1, () => 0)),
      );
      ok += batch.reduce((a: number, b: number) => a + b, 0);
    }
    return ok;
  }

  /** Filtered tile bytes; concurrent calls for one key share one request. */
  private bytes(source: TileSourceId, id: TileId, key: string): Promise<Uint8Array> {
    const running = this.bytesInflight.get(key);
    if (running) return running;
    const job = this.fetchBytes(source, id, key).finally(() => this.bytesInflight.delete(key));
    this.bytesInflight.set(key, job);
    return job;
  }

  /** From the cache (fresh), else the network (stale cache on failure). */
  private async fetchBytes(source: TileSourceId, id: TileId, key: string): Promise<Uint8Array> {
    const now = this.now();
    const store = await this.store;
    const cached = await store.get(key, now);
    if (cached && now - cached.fetchedAt < TILE_TTL_MS) return cached.data;
    let raw: Uint8Array | null;
    try {
      raw = await this.deps.fetcher.fetch(source, id);
    } catch (error) {
      this.noteNetwork(source, false);
      if (!cached) throw error;
      return cached.data; // stale beats nothing
    }
    this.noteNetwork(source, true);
    const bytes = raw ? filterTileLayers(raw) : new Uint8Array(0);
    await store.put(key, { data: bytes, fetchedAt: now }, now);
    return bytes;
  }

  private async fetchDecode(source: TileSourceId, id: TileId, key: string): Promise<DecodedTile | null> {
    const bytes = await this.bytes(source, id, key);
    let tile: DecodedTile | null = null;
    if (bytes.length) {
      try {
        tile = decodeTile(bytes, id, source);
      } catch {
        tile = null;
      }
    }
    this.decoded.set(key, tile);
    while (this.decoded.size > DECODED_MAX) this.decoded.delete(this.decoded.keys().next().value as string);
    return tile;
  }
}
