// Builds server/data/osm-exits.json: the entrances of every FGC station from OpenStreetMap
// (© OpenStreetMap contributors, ODbL 1.0; NOTICE), with ONE Overpass query at build time.
// ADR-005 bans Overpass at runtime only; this script is run by hand when the data needs a refresh
// (npm run data:osm), never by the Worker or CI.
//
// Overpass usage policy (https://dev.overpass-api.de/overpass-doc/en/preface/commons.html):
// one request per run, a custom User-Agent naming the app, no retry loop. If the server is busy
// (429 / 504 / "at capacity") the script stops; run it again later.
//
// Usage:
//   npm run data:osm                           one Overpass request; the raw answer is kept in
//                                              .cache/osm/overpass.json (gitignored)
//   npm run data:osm -- --offline              rebuild from .cache/osm/overpass.json (no network)
//   npm run data:osm -- --endpoint <url>       another public Overpass instance
//   npm run data:osm -- --print-query          print the query and exit
//   npm run data:osm -- --force                write even if the coverage check fails
//
// Safety: an answer with an Overpass runtime-error `remark` (timeout / out of memory come back
// as HTTP 200 with partial elements) or no elements is refused, and so is an extract whose v1
// coverage is below 80 % or that lost more than 20 % of the current file's stations with exits
// (unless --force): the bundled data is never silently replaced by a truncated one.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { buildOsmExits, coverageRegression, fgcStations, overpassProblem, overpassQuery, serializeOsmExits, type OsmExitsFile, type OverpassResponse } from '../../server/lib/osm-exits';
import type { StationIndexFile } from '../../server/lib/station-index';

const DEFAULT_ENDPOINT = 'https://overpass-api.de/api/interpreter';
const USER_AGENT = 'Routex/0.1 build-osm-exits (+https://github.com/x6arnau/routex-even)';
const STATIONS = path.resolve('server/data/stations.json');
const OUT = path.resolve('server/data/osm-exits.json');
const CACHE_DIR = path.resolve('.cache/osm');
const RAW = path.join(CACHE_DIR, 'overpass.json');

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function fetchOnce(endpoint: string, query: string): Promise<OverpassResponse> {
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `data=${encodeURIComponent(query)}`,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Overpass answered ${res.status}: ${text.slice(0, 200).replace(/\s+/g, ' ')}`);
  return JSON.parse(text) as OverpassResponse;
}

async function main(): Promise<void> {
  const index = JSON.parse(readFileSync(STATIONS, 'utf8')) as StationIndexFile;
  const stations = fgcStations(index);
  const query = overpassQuery(stations);
  if (process.argv.includes('--print-query')) {
    process.stdout.write(query);
    return;
  }
  let answer: OverpassResponse;
  if (process.argv.includes('--offline')) {
    if (!existsSync(RAW)) throw new Error(`--offline: ${path.relative(process.cwd(), RAW)} does not exist`);
    answer = JSON.parse(readFileSync(RAW, 'utf8')) as OverpassResponse;
  } else {
    const endpoint = arg('--endpoint') ?? DEFAULT_ENDPOINT;
    console.log(`overpass: one request to ${endpoint} for ${stations.length} FGC stations`);
    answer = await fetchOnce(endpoint, query);
    mkdirSync(CACHE_DIR, { recursive: true });
    writeFileSync(RAW, JSON.stringify(answer));
  }
  const problem = overpassProblem(answer);
  if (problem) throw new Error(`refusing the answer: ${problem}`);
  const file = buildOsmExits(answer, stations, new Date().toISOString());
  const current = existsSync(OUT) ? (JSON.parse(readFileSync(OUT, 'utf8')) as OsmExitsFile).meta : undefined;
  const regression = coverageRegression(file.meta, current);
  if (regression && !process.argv.includes('--force')) throw new Error(`not written: ${regression} (rerun with --force to accept it)`);
  writeFileSync(OUT, serializeOsmExits(file));
  const m = file.meta;
  const pct = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)}%` : '-');
  console.log(`osm-exits: ${m.exits} exits; ${m.stationsWithExits}/${m.stations} FGC stations with ≥ 1 exit (${pct(m.stationsWithExits, m.stations)})`);
  if (m.v1Stations) console.log(`  v1 lines (L6 L7 L8 L12): ${m.v1StationsWithExits}/${m.v1Stations} (${pct(m.v1StationsWithExits ?? 0, m.v1Stations)})`);
  const missing = stations.filter((s) => !file.byStation[s.id]?.length).map((s) => `${s.id} ${s.name}${s.v1 ? ' (v1)' : ''}`);
  if (missing.length) console.log(`  without exits: ${missing.join(', ')}`);
  console.log(`  OSM base ${m.osmBase ?? '?'} → ${path.relative(process.cwd(), OUT)}`);
}

main().catch((error: unknown) => {
  console.error(`build-osm-exits: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
