// Builds the FGC half of server/data/stations.json and server/data/fgc-patterns.json from the FGC
// static GTFS (CC BY 4.0): https://www.fgc.cat/google/google_transit.zip, downloaded into .cache/.
//   stations.json  byStationId['FGC:<parent>'] + byFgcStop (platform and parent stop_id → StationId)
//   fgc-patterns   ordered parent-station sequences per route + direction, for EVERY FGC line
//                  (S/R lines included: slice 4 infers the line of GTFS-RT trips, which carry no
//                  route_id, by matching stop sequences, and must tell L6/L7 apart from S1/S2)
//                  + tripKeys: trip-id key (first byte of the part after '|') → lines of the static
//                  trips carrying it; resolves the trunk trips stop sequences cannot (fgc-lines.ts)
// Usage: npm run data:fgc [-- --offline]  (--offline reuses .cache/fgc/google_transit.zip)
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import { normalizeLine } from '../../shared/lines';
import { V1_LINES } from '../../shared/types';
import { tripKeyOf } from '../../server/lib/fgc-lines';
import { EMPTY_INDEX, type IndexedStation, type StationIndexFile } from '../../server/lib/station-index';

const GTFS_URL = 'https://www.fgc.cat/google/google_transit.zip';
const CACHE_DIR = path.resolve('.cache/fgc');
const ZIP = path.join(CACHE_DIR, 'google_transit.zip');
const STATIONS_OUT = path.resolve('server/data/stations.json');
const PATTERNS_OUT = path.resolve('server/data/fgc-patterns.json');
const offline = process.argv.includes('--offline');

/** Minimal RFC 4180 CSV parser (quoted fields, commas and newlines inside quotes). */
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const src = text.replace(/^﻿/, '');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
    } else field += ch;
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  const [header, ...body] = rows;
  const names = header.map((h) => h.trim());
  return body.map((r) => Object.fromEntries(names.map((n, i) => [n, (r[i] ?? '').trim()])));
}

async function download(): Promise<Uint8Array> {
  mkdirSync(CACHE_DIR, { recursive: true });
  if (offline && existsSync(ZIP)) return new Uint8Array(readFileSync(ZIP));
  const res = await fetch(GTFS_URL, { headers: { 'User-Agent': 'Routex/0.1 data build (+https://github.com/x6arnau/routex-even)' } });
  if (!res.ok) throw new Error(`FGC GTFS download HTTP ${res.status}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  writeFileSync(ZIP, bytes);
  return bytes;
}

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

async function main(): Promise<void> {
  const zip = unzipSync(await download(), { filter: (f) => /^(stops|routes|trips|stop_times|feed_info|calendar)\.txt$/.test(f.name) });
  const read = (name: string) => {
    const file = zip[name];
    if (!file) throw new Error(`${name} missing from the FGC GTFS`);
    return parseCsv(strFromU8(file));
  };
  const stops = read('stops.txt');
  const routes = read('routes.txt');
  const trips = read('trips.txt');
  const stopTimes = read('stop_times.txt');
  const feedInfo = zip['feed_info.txt'] ? parseCsv(strFromU8(zip['feed_info.txt']))[0] : undefined;
  const calendar = zip['calendar.txt'] ? parseCsv(strFromU8(zip['calendar.txt'])) : [];

  // Stations: parents (location_type 1); platforms (0) point at them. A platform without a parent
  // becomes its own station (id = its 2-letter prefix when that exists as a parent).
  const stopById = new Map(stops.map((s) => [s.stop_id, s]));
  const parentOf = (stopId: string): string => {
    const s = stopById.get(stopId);
    if (s?.parent_station) return s.parent_station;
    if (s?.location_type === '1') return stopId;
    const prefix = stopId.replace(/\d+$/, '');
    return stopById.get(prefix)?.location_type === '1' ? prefix : stopId;
  };

  const routeIdToLine: Record<string, string> = {};
  for (const r of routes) routeIdToLine[r.route_id] = normalizeLine(r.route_short_name || r.route_id);

  // Ordered stop sequences per trip → parent-station sequences per route + direction.
  const tripInfo = new Map(trips.map((t) => [t.trip_id, t]));
  const byTrip = new Map<string, Array<[number, string]>>();
  for (const st of stopTimes) {
    const list = byTrip.get(st.trip_id) ?? [];
    list.push([Number(st.stop_sequence), st.stop_id]);
    byTrip.set(st.trip_id, list);
  }
  const patternCounts = new Map<string, { line: string; routeId: string; dir: number; stops: string[]; trips: number }>();
  const linesAt = new Map<string, Set<string>>();
  const platformsAt = new Map<string, Set<string>>();
  for (const [tripId, seq] of byTrip) {
    const trip = tripInfo.get(tripId);
    if (!trip) continue;
    const line = routeIdToLine[trip.route_id] ?? trip.route_id;
    seq.sort((a, b) => a[0] - b[0]);
    const parents: string[] = [];
    for (const [, stopId] of seq) {
      const p = parentOf(stopId);
      if (parents[parents.length - 1] !== p) parents.push(p);
      (linesAt.get(p) ?? linesAt.set(p, new Set()).get(p)!).add(line);
      (platformsAt.get(p) ?? platformsAt.set(p, new Set()).get(p)!).add(stopId);
    }
    const dir = Number(trip.direction_id || 0);
    const key = `${trip.route_id}|${dir}|${parents.join('>')}`;
    const hit = patternCounts.get(key);
    if (hit) hit.trips++;
    else patternCounts.set(key, { line, routeId: trip.route_id, dir, stops: parents, trips: 1 });
  }

  const lineOrder = (l: string) => {
    const v1 = Object.keys(V1_LINES).indexOf(l);
    return v1 >= 0 ? `0${String(v1).padStart(2, '0')}` : `1${l}`;
  };
  const byStationId: Record<string, IndexedStation> = {};
  const byFgcStop: Record<string, string> = {};
  for (const [parent, lines] of [...linesAt.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const s = stopById.get(parent);
    if (!s || !/^[A-Z]{2}$/.test(parent)) {
      console.warn(`skipping FGC stop ${parent}: not a 2-letter parent station`);
      continue;
    }
    const id = `FGC:${parent}`;
    const platforms = [...(platformsAt.get(parent) ?? [])].filter((p) => p !== parent).sort();
    byStationId[id] = {
      name: s.stop_name,
      location: { lat: round6(Number(s.stop_lat)), lon: round6(Number(s.stop_lon)) },
      agency: 'FGC',
      lines: [...lines].sort((a, b) => lineOrder(a).localeCompare(lineOrder(b))),
      stops: platforms,
    };
    byFgcStop[parent] = id;
    for (const p of platforms) byFgcStop[p] = id;
  }

  // Trip-id keys (fgc-lines.ts tripKeyOf): which lines' static trips carry each key. The GTFS-RT
  // trip_ids are the static ones (Verified 2026-12-04: 63/63 found in trips.txt).
  const keyLines = new Map<string, Set<string>>();
  for (const t of trips) {
    const key = tripKeyOf(t.trip_id);
    if (!key) continue;
    (keyLines.get(key) ?? keyLines.set(key, new Set()).get(key)!).add(routeIdToLine[t.route_id] ?? t.route_id);
  }
  const tripKeys = Object.fromEntries(
    [...keyLines.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, [...v].sort((a, b) => lineOrder(a).localeCompare(lineOrder(b)))]),
  );

  const patterns = [...patternCounts.values()].sort((a, b) => lineOrder(a.line).localeCompare(lineOrder(b.line)) || a.dir - b.dir || b.trips - a.trips);
  const builtAt = new Date().toISOString();
  const dates = calendar.flatMap((c) => [c.start_date, c.end_date]).filter(Boolean).sort();
  const feedStart = feedInfo?.feed_start_date || dates[0];
  const feedEnd = feedInfo?.feed_end_date || dates[dates.length - 1];

  writeFileSync(
    PATTERNS_OUT,
    `${JSON.stringify({ meta: { builtAt, source: GTFS_URL, licence: 'CC BY 4.0 (FGC)', feedStart, feedEnd }, routeIdToLine, tripKeys, patterns })}\n`,
  );

  const prev: StationIndexFile = existsSync(STATIONS_OUT) ? (JSON.parse(readFileSync(STATIONS_OUT, 'utf8')) as StationIndexFile) : EMPTY_INDEX;
  const keepTmb = Object.fromEntries(Object.entries(prev.byStationId).filter(([id]) => id.startsWith('TMB:')));
  const next: StationIndexFile = {
    meta: { ...prev.meta, fgc: { builtAt, feedStart, feedEnd, stations: Object.keys(byStationId).length } },
    byStationId: { ...keepTmb, ...byStationId },
    byTmbCode: prev.byTmbCode,
    byFgcStop: Object.fromEntries(Object.entries(byFgcStop).sort(([a], [b]) => a.localeCompare(b))),
  };
  writeFileSync(STATIONS_OUT, `${JSON.stringify(next)}\n`);

  const v1Lines = new Set(patterns.map((p) => p.line).filter((l) => (V1_LINES as Record<string, string>)[l] === 'FGC'));
  console.log(
    `FGC GTFS: ${stops.length} stops, ${routes.length} routes, ${trips.length} trips → ${Object.keys(byStationId).length} stations, ` +
      `${patterns.length} patterns, ${Object.keys(tripKeys).length} trip keys (lines: ${[...new Set(patterns.map((p) => p.line))].join(' ')}; v1: ${[...v1Lines].join(' ')}), feed ${feedStart}–${feedEnd}`,
  );
}

main().catch((error: unknown) => {
  console.error(`build-fgc-index failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
