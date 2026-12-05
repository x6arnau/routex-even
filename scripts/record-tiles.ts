// Records the vector-tile fixtures for `tiles=fixtures` (dev) and the map unit tests:
// tests/fixtures/tiles/<icgc|ofm>/<z>/<x>/<y>.pbf, transportation layer only (filterTileLayers),
// plus tests/fixtures/tiles/meta.json (sources, licences, date, tile list).
//
//   npm run fixtures:tiles            (record once; tiles already on disk are skipped)
//
// Coverage: the walk legs of the HUD scenario routes (espanya-sagrada, espanya-sagrada-rec,
// ft3-gracia): z16 within ±300 × ±200 px of every walk point (minimap, overview zoom 2); z15
// within ±600 × ±260 px (overview zoom 1) on the first walk of espanya-sagrada only (map-overview
// scenario); one OpenFreeMap z14 tile at Plaça d'Espanya for the fallback decode test. Tiles on
// disk that are no longer wanted are deleted, so the set stays small (~0.6 MB). Fair use: sequential requests, 250 ms apart, an identifying User-Agent; ICGC ContextMaps
// is "map as a service" with no published quota, OpenFreeMap allows this small one-off download.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { decodePolyline } from '../shared/polyline';
import type { Itinerary, LatLon } from '../shared/types';
import { BASE_Z, tileKey, tilesForBox, toWorld, type TileId, type WorldPx } from '../src/map/mercator';
import { filterTileLayers, ICGC_TILE_URL, OFM_TILEJSON_URL, type TileSourceId } from '../src/map/tiles';

const ROOT = path.resolve(import.meta.dirname, '..');
const OUT = path.join(ROOT, 'tests', 'fixtures', 'tiles');
const SCENARIOS = ['espanya-sagrada', 'espanya-sagrada-rec', 'ft3-gracia'];
const UA = 'Routex-fixture-recorder/0.1 (+https://github.com/x6arnau/routex-even)';
const ESPANYA: LatLon = { lat: 41.3751, lon: 2.1491 };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function readJson<T>(rel: string): T {
  return JSON.parse(readFileSync(path.join(ROOT, rel), 'utf8')) as T;
}

/** Points every ~30 m along a polyline. */
function sample(points: LatLon[]): LatLon[] {
  const out: LatLon[] = [];
  for (let i = 0; i < points.length; i++) {
    out.push(points[i]);
    if (i + 1 < points.length) {
      const a = points[i];
      const b = points[i + 1];
      const d = Math.hypot((b.lat - a.lat) * 111_000, (b.lon - a.lon) * 83_000);
      const n = Math.floor(d / 30);
      for (let k = 1; k <= n; k++) out.push({ lat: a.lat + ((b.lat - a.lat) * k) / (n + 1), lon: a.lon + ((b.lon - a.lon) * k) / (n + 1) });
    }
  }
  return out;
}

function box(w: WorldPx, dx: number, dy: number) {
  return { minX: w.x - dx, minY: w.y - dy, maxX: w.x + dx, maxY: w.y + dy };
}

function wanted(): Map<string, { source: TileSourceId; tile: TileId }> {
  const tiles = new Map<string, { source: TileSourceId; tile: TileId }>();
  const add = (source: TileSourceId, t: TileId) => tiles.set(`${source}/${tileKey(t)}`, { source, tile: t });
  for (const id of SCENARIOS) {
    const scenario = readJson<{ plan: string; option?: number; origin: { location: LatLon } }>(`tests/fixtures/scenarios/${id}.json`);
    const plan = readJson<{ data: Itinerary[] }>(`tests/fixtures/expected/plan/${scenario.plan}.json`);
    const it = plan.data[scenario.option ?? 0];
    const walkPoints = [scenario.origin.location];
    for (const leg of it.legs) if (leg.mode === 'WALK') walkPoints.push(...sample(decodePolyline(leg.geometry, 6)));
    for (const p of walkPoints) for (const t of tilesForBox(box(toWorld(p, BASE_Z), 300, 200), BASE_Z, 16)) add('icgc', t);
    if (id === 'espanya-sagrada') {
      const first = it.legs.find((l) => l.mode === 'WALK');
      for (const p of [scenario.origin.location, ...sample(first ? decodePolyline(first.geometry, 6) : [])]) {
        for (const t of tilesForBox(box(toWorld(p, BASE_Z), 600, 260), BASE_Z, 15)) add('icgc', t);
      }
    }
  }
  const e = toWorld(ESPANYA, BASE_Z);
  add('ofm', { z: 14, x: Math.floor(e.x / 256 / 4), y: Math.floor(e.y / 256 / 4) });
  return tiles;
}

async function get(url: string): Promise<Uint8Array> {
  const res = await fetch(url, { headers: { 'User-Agent': UA } });
  if (!res.ok) throw new Error(`${res.status} ${url.replace(/\/\d+\/\d+\/\d+\.pbf$/, '/…')}`);
  return new Uint8Array(await res.arrayBuffer());
}

function listPbf(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? listPbf(full) : full.endsWith('.pbf') ? [full] : [];
  });
}

async function main(): Promise<void> {
  const tiles = wanted();
  let pruned = 0;
  for (const file of listPbf(OUT)) {
    const key = path.relative(OUT, file).split(path.sep).join('/').replace(/\.pbf$/, '');
    if (!tiles.has(key)) {
      rmSync(file);
      pruned += 1;
    }
  }
  let ofmTemplate: string | null = null;
  let fetched = 0;
  let bytes = 0;
  for (const [key, { source, tile }] of tiles) {
    const file = path.join(OUT, `${key}.pbf`);
    if (existsSync(file)) continue;
    let url: string;
    if (source === 'icgc') {
      url = ICGC_TILE_URL;
    } else {
      if (!ofmTemplate) {
        const tj = (await (await fetch(OFM_TILEJSON_URL, { headers: { 'User-Agent': UA } })).json()) as { tiles: string[] };
        ofmTemplate = tj.tiles[0];
      }
      url = ofmTemplate;
    }
    const raw = await get(url.replace('{z}', String(tile.z)).replace('{x}', String(tile.x)).replace('{y}', String(tile.y)));
    const kept = filterTileLayers(raw);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, kept);
    fetched += 1;
    bytes += kept.length;
    await sleep(250);
  }
  const list = [...tiles.keys()].sort();
  writeFileSync(
    path.join(OUT, 'meta.json'),
    `${JSON.stringify(
      {
        recorded: new Date().toISOString().slice(0, 10),
        scenarios: SCENARIOS,
        layers: ['transportation'],
        sources: {
          icgc: {
            url: ICGC_TILE_URL,
            licence: 'CC BY 4.0 (Catalonia, ICGC data); ODbL (rest of the world, OSM data)',
            attribution: 'ContextMaps: Institut Cartogràfic i Geològic de Catalunya | © OpenMapTiles © OpenStreetMap contributors',
          },
          ofm: {
            url: OFM_TILEJSON_URL,
            licence: 'ODbL (OpenStreetMap data)',
            attribution: 'OpenFreeMap © OpenMapTiles Data from OpenStreetMap',
          },
        },
        note: 'Adapted: only the transportation layer is kept (filterTileLayers). Dev and test use only.',
        tiles: list,
      },
      null,
      2,
    )}\n`,
  );
  console.log(`record-tiles: ${list.length} tiles wanted, ${fetched} fetched now (${Math.round(bytes / 1024)} KB), ${pruned} pruned`);
}

void main();
