// Records real upstream responses for the Worker tests (testing.md §8) and regenerates the
// normalized goldens from them.
//   raw:      tests/fixtures/tmb/planner/<set>.json (+ .meta.json), nopath.json, 403.json
//             tests/fixtures/tmb/transit/{accessos,fisics,corresp}-*.json (+ index.meta.json)
//   goldens:  tests/fixtures/expected/plan/<set>.json (+ .meta.json)
//             tests/fixtures/expected/stations/TMB-<grup>.{exits,transfers}.json (+ .meta.json)
//   scenarios tests/fixtures/scenarios/<set>.json (dev fixture client: ?scenario=<set>)
//   realtime (slice 4, `-- --realtime`): tests/fixtures/tmb/imetro/<set>.json (+ .meta.json),
//             tests/fixtures/fgc/gtfs-rt/{ods-records.json, tripupdates-clean.pb,
//             tripupdates-prefix-<n>.pb (synthetic PHP prefixes), tripupdates-php-prefix.pb when the
//             live file has one} (+ .meta.json), and the `rt` planner sets (recorded at the same
//             moment, departing now) → goldens tests/fixtures/expected/realtime/{metro-<code>,fgc-<stop>}.json
//   walk (slice 5, `-- --walk`): tests/fixtures/{valhalla,osrm}/route-<set>.json (+ .meta.json), one
//             request per router per set, ≥ 1.1 s apart, Routex User-Agent → goldens
//             tests/fixtures/expected/walk/<set>.{valhalla,osrm-foot}.json
//   transitous (slice 5, `-- --transitous`): tests/fixtures/transitous/plan-<set>.json (+ .meta.json)
//             → goldens tests/fixtures/expected/plan/<set>.transitous.json. No keys involved.
// Keys come from .dev.vars; responses are scrubbed (requestParameters/debugOutput dropped, key
// values redacted) and the script refuses to write anything that still contains a key.
// Usage: npm run fixtures:record            (record + goldens)
//        npm run fixtures:record -- --goldens-only   (rebuild goldens from the recorded raw files)
//        npm run fixtures:record -- --realtime       (iMetro + FGC GTFS-RT + the `rt` planner sets only)
//        npm run fixtures:record -- --walk --transitous   (FOSSGIS routers / Transitous only; no keys)
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Place, StationId } from '../shared/types';
import { curatedFile, stationIndex } from '../server/lib/data';
import { stationsNeedingExits } from '../server/lib/itineraries';
import { mapTmbPlan, plannerQuery, TMB_PLANNER_URL, type PlanParams, type TmbPlanResponse } from '../server/providers/tmb-planner';
import { accessosUrl, correspUrl, fisicsUrl, grupOf, type AccessProps, type FeatureCollection } from '../server/providers/tmb-transit';
import { imetroUrl, type ImetroResponse } from '../server/providers/tmb-imetro';
import { FGC_TRIP_UPDATES } from '../server/providers/fgc-gtfsrt';
import { ODS_BASE, safeFileUrl } from '../server/lib/snapshot';
import { sanitizeFeed, trimFeed } from '../server/lib/gtfs-rt';
import { exitsGolden, fgcGolden, metroGolden, planGolden, serializeGolden, transfersGolden, transitFile, transitousGolden, walkGolden } from '../tests/worker/golden';
import { valhallaUrl, type WalkParams } from '../server/providers/valhalla';
import { osrmUrl } from '../server/providers/osrm-foot';
import { TRANSITOUS_PLAN_URL, transitousQuery } from '../server/providers/transitous';
import { readTmbKeys, safeLogger, type TmbKeys } from './lib/dev-vars';
import { containsSecrets, dropEchoes, stripKeysFromUrl } from './lib/scrub';

const FIX = path.resolve('tests/fixtures');
const PLANNER_DIR = path.join(FIX, 'tmb/planner');
const TRANSIT_DIR = path.join(FIX, 'tmb/transit');
const EXPECTED_PLAN = path.join(FIX, 'expected/plan');
const EXPECTED_STATIONS = path.join(FIX, 'expected/stations');
const SCENARIOS = path.join(FIX, 'scenarios');
const IMETRO_DIR = path.join(FIX, 'tmb/imetro');
const FGC_RT_DIR = path.join(FIX, 'fgc/gtfs-rt');
const EXPECTED_REALTIME = path.join(FIX, 'expected/realtime');

interface FixtureSet {
  id: string;
  label: string;
  originName: string;
  from: { lat: number; lon: number };
  destination: Omit<Place, 'source' | 'kind'> & { kind?: Place['kind'] };
  /** Recorded only with `--realtime`, departing now, together with the real-time snapshots. */
  rt?: boolean;
  /** The scenario user picks the first itinerary using this line (default: option 1). */
  pickLine?: string;
}

/** testing.md §7 field tests + probes. `espanya-sagrada-rec` is the recorded twin of the synthetic happy path. */
export const SETS: FixtureSet[] = [
  {
    id: 'ft1',
    label: 'FT1 Sants Estació → Sagrada Família',
    originName: 'Plaça dels Països Catalans',
    from: { lat: 41.37905, lon: 2.1396 },
    destination: { id: 'photon:W15000000', name: 'Basílica de la Sagrada Família', label: 'Basílica de la Sagrada Família, Barcelona', location: { lat: 41.40363, lon: 2.17436 }, municipality: 'Barcelona', kind: 'poi', category: 'amenity=place_of_worship' },
  },
  {
    id: 'ft3',
    label: 'FT3 Plaça de Catalunya → Sarrià (FGC L6)',
    originName: 'Plaça de Catalunya',
    from: { lat: 41.387, lon: 2.17 },
    destination: { id: 'icgc:address:41.39900,2.12250', name: 'Sarrià', label: 'Sarrià, Barcelona', location: { lat: 41.399, lon: 2.1225 }, municipality: 'Barcelona', kind: 'toponym' },
  },
  {
    id: 'ft4',
    label: 'FT4 Liceu → Av. Tibidabo (L3 + FGC L7)',
    originName: 'Liceu',
    from: { lat: 41.3814, lon: 2.1731 },
    destination: { id: 'icgc:address:41.41050,2.13680', name: 'Av. Tibidabo', label: 'Avinguda del Tibidabo, Barcelona', location: { lat: 41.4105, lon: 2.1368 }, municipality: 'Barcelona', kind: 'address' },
  },
  {
    id: 'ft5',
    label: 'FT5 Sants Estació → Aeroport T1 (L5 → L9S)',
    originName: 'Plaça dels Països Catalans',
    from: { lat: 41.37905, lon: 2.1396 },
    destination: { id: 'photon:N2000000001', name: 'Aeroport T1', label: 'Aeroport T1, El Prat de Llobregat', location: { lat: 41.2885, lon: 2.0716 }, municipality: 'El Prat de Llobregat', kind: 'station', category: 'railway=station' },
  },
  {
    id: 'espanya-sagrada-rec',
    label: "Hotel Plaça d'Espanya → Sagrada Família (recorded)",
    originName: "Hotel Plaça d'Espanya",
    from: { lat: 41.3778, lon: 2.1458 },
    destination: { id: 'photon:W15000000', name: 'Basílica de la Sagrada Família', label: 'Basílica de la Sagrada Família, Barcelona', location: { lat: 41.4036, lon: 2.1744 }, municipality: 'Barcelona', kind: 'poi', category: 'amenity=place_of_worship' },
  },
  {
    id: 'l8-probe',
    label: 'L8 probe: Pl. Espanya → Molí Nou - Ciutat Cooperativa',
    originName: "Plaça d'Espanya",
    from: { lat: 41.375, lon: 2.149 },
    destination: { id: 'icgc:address:41.35750,2.03530', name: 'Molí Nou', label: 'Molí Nou - Ciutat Cooperativa, Sant Boi de Llobregat', location: { lat: 41.3575, lon: 2.0353 }, municipality: 'Sant Boi de Llobregat', kind: 'toponym' },
  },
  {
    id: 'ft3-gracia',
    label: 'FT3, FGC part: near Gràcia → Sarrià (L6), recorded with the FGC GTFS-RT snapshot',
    originName: 'Gràcia (north of the FGC station)',
    from: { lat: 41.4016, lon: 2.154 },
    destination: { id: 'icgc:address:41.39900,2.12250', name: 'Sarrià', label: 'Sarrià, Barcelona', location: { lat: 41.399, lon: 2.1225 }, municipality: 'Barcelona', kind: 'toponym' },
    rt: true,
    pickLine: 'L6',
  },
  {
    id: 'l12-probe',
    label: 'L12 probe: Pl. Catalunya → Reina Elisenda',
    originName: 'Plaça de Catalunya',
    from: { lat: 41.387, lon: 2.17 },
    destination: { id: 'icgc:address:41.39870,2.11900', name: 'Reina Elisenda', label: 'Reina Elisenda, Barcelona', location: { lat: 41.3987, lon: 2.119 }, municipality: 'Barcelona', kind: 'toponym' },
  },
];

/** A pair that should produce no route (point in the sea off Barceloneta). */
const NOPATH = { from: { lat: 41.37, lon: 2.26 }, to: { lat: 41.3, lon: 2.3 } };

const goldensOnly = process.argv.includes('--goldens-only');
const keys: TmbKeys | null = readTmbKeys();
const log = safeLogger(keys);

function writeChecked(file: string, text: string): void {
  if (containsSecrets(text, keys)) throw new Error(`refusing to write ${path.relative(process.cwd(), file)}: it still contains a key`);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

/** Drops payload that tests never read (elevation strings) to keep fixtures small. */
function slim<T>(value: T): T {
  if (Array.isArray(value)) return value.map(slim) as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === 'legElevation' || k === 'elevation' || k === 'elevationMetadata') continue;
      out[k] = slim(v);
    }
    return out as T;
  }
  return value;
}

async function getJson(url: string): Promise<{ status: number; body: unknown }> {
  const res = await fetch(url, { headers: { 'User-Agent': 'Routex/0.1 fixtures (+https://github.com/x6arnau/routex-even)' } });
  const text = await res.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    /* keep text */
  }
  return { status: res.status, body };
}

const auth = () => (keys ? `app_id=${encodeURIComponent(keys.appId)}&app_key=${encodeURIComponent(keys.appKey)}` : '');
const withAuth = (url: string) => `${url}${url.includes('?') ? '&' : '?'}${auth()}`;

const transitMeta: Record<string, { capturedAt: string; url: string; provider: string; status: number }> = existsSync(path.join(TRANSIT_DIR, 'index.meta.json'))
  ? JSON.parse(readFileSync(path.join(TRANSIT_DIR, 'index.meta.json'), 'utf8'))
  : {};

async function recordTransit(file: string, url: string): Promise<unknown> {
  const { status, body } = await getJson(withAuth(url));
  if (status !== 200) {
    log(`  transit ${file}: HTTP ${status}`);
    return undefined;
  }
  writeChecked(path.join(TRANSIT_DIR, file), JSON.stringify(dropEchoes(body)));
  transitMeta[file] = { capturedAt: new Date().toISOString(), url: stripKeysFromUrl(url), provider: 'tmb-transit', status };
  return body;
}

async function recordStation(stationId: StationId): Promise<void> {
  const grup = grupOf(stationId);
  const accessos = (await recordTransit(transitFile.accessos(grup), accessosUrl(grup))) as FeatureCollection<AccessProps> | undefined;
  for (const f of accessos?.features ?? []) {
    const code = String(f.properties.CODI_ACCES);
    await recordTransit(transitFile.fisics(grup, code), fisicsUrl(grup, code));
  }
  for (const l of stationIndex.get(stationId)?.tmb ?? []) await recordTransit(transitFile.corresp(l.lineCode, l.code), correspUrl(l.lineCode, l.code));
  log(`  station ${stationId}: ${accessos?.features.length ?? 0} accesses`);
}

function madridIso(ms: number): string {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZoneName: 'longOffset' })
      .formatToParts(new Date(ms))
      .map((x) => [x.type, x.value]),
  );
  const offset = String(p.timeZoneName).replace('GMT', '') || '+00:00';
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}${offset}`;
}

/** Every TMB station of the SUBWAY legs (endpoints + intermediate) of a raw plan. */
async function stationsOf(raw: TmbPlanResponse): Promise<StationId[]> {
  const its = await mapTmbPlan(raw, { index: stationIndex }).catch(() => []);
  const ids = new Set<string>(stationsNeedingExits(its));
  for (const it of its) for (const leg of it.legs) if (leg.mode === 'SUBWAY') for (const s of [leg.from, leg.to]) if (s.stationId?.startsWith('TMB:')) ids.add(s.stationId);
  return [...ids].sort() as StationId[];
}

async function recordPlanSet(set: FixtureSet, time: number): Promise<StationId[]> {
  const params: PlanParams = { from: set.from, to: set.destination.location, time, arriveBy: false };
  const url = `${TMB_PLANNER_URL}?${plannerQuery(params)}`;
  const { status, body } = await getJson(withAuth(url));
  const raw = slim(dropEchoes(body)) as TmbPlanResponse;
  writeChecked(path.join(PLANNER_DIR, `${set.id}.json`), JSON.stringify(raw));
  writeChecked(
    path.join(PLANNER_DIR, `${set.id}.meta.json`),
    serializeGolden({ capturedAt: madridIso(Date.now()), requestTime: madridIso(time), url, provider: 'tmb-planner', status, label: set.label, from: set.from, to: set.destination.location }),
  );
  const lines = (raw.plan?.itineraries ?? []).map((it) => it.legs.filter((l) => l.mode !== 'WALK').map((l) => `${l.mode}:${l.routeShortName ?? l.route ?? ''}@${l.agencyName ?? ''}`).join('+') || 'walk');
  log(`${set.id}: HTTP ${status}, ${lines.length} itineraries: ${lines.join(' | ')}`);
  return stationsOf(raw);
}

async function record(): Promise<void> {
  if (!keys) throw new Error('Missing TMB_APP_ID / TMB_APP_KEY in .dev.vars');
  const time = Math.ceil((Date.now() + 5 * 60_000) / 60_000) * 60_000;
  const stations = new Set<StationId>();
  for (const set of SETS.filter((x) => !x.rt)) for (const id of await recordPlanSet(set, time)) stations.add(id);

  // No path and 403 (invalid keys: the response can never contain ours).
  {
    const params: PlanParams = { ...NOPATH, time, arriveBy: false };
    const url = `${TMB_PLANNER_URL}?${plannerQuery(params)}`;
    const { status, body } = await getJson(withAuth(url));
    writeChecked(path.join(PLANNER_DIR, 'nopath.json'), JSON.stringify(slim(dropEchoes(body))));
    writeChecked(path.join(PLANNER_DIR, 'nopath.meta.json'), serializeGolden({ capturedAt: madridIso(Date.now()), url, provider: 'tmb-planner', status }));
    log(`nopath: HTTP ${status}, error=${JSON.stringify((body as TmbPlanResponse).error ?? null)}, itineraries=${(body as TmbPlanResponse).plan?.itineraries?.length ?? 0}`);
    const bad = await getJson(`${url}&app_id=invalid&app_key=invalid`);
    writeChecked(path.join(PLANNER_DIR, '403.json'), JSON.stringify({ status: bad.status, body: bad.body }));
    writeChecked(path.join(PLANNER_DIR, '403.meta.json'), serializeGolden({ capturedAt: madridIso(Date.now()), url, auth: 'deliberately invalid credentials', provider: 'tmb-planner', status: bad.status }));
    log(`403 probe: HTTP ${bad.status}`);
  }

  for (const id of stations) await recordStation(id);
  writeChecked(path.join(TRANSIT_DIR, 'index.meta.json'), serializeGolden(transitMeta));
}


// ─────────────────────────── Real time (slice 4) ───────────────────────────

/** iMetro sets: one request each (comma-separated codes, as the Worker never does but iMetro allows). */
const IMETRO_SETS: Array<{ id: string; label: string; codes: string[] }> = [
  { id: 'sants-l5', label: 'Sants Estació L5', codes: ['518'] },
  { id: 'diagonal-l3-l5', label: 'Diagonal L3 + L5', codes: ['328', '521'] },
  { id: 'no-l9', label: 'Collblanc L9S/L10S (iMetro lists them with no trains)', codes: ['916'] },
];

/** FGC stations whose answers become goldens (the ft3-gracia boarding station first). */
const FGC_GOLDEN_STOPS = ['GR', 'PR', 'PC', 'SR', 'PE', 'TB', 'GR1'];
/** Synthetic PHP-prefix variants (testing §3.2 F3). */
const PREFIX_LENGTHS = [0, 1366, 5000];
/** Binary fixtures stay below 100 KB (testing §8.2). */
const MAX_PB_BYTES = 95_000;

/** A PHP warning prefix like the one seen on 2026-12-04, exactly `n` bytes (ASCII). */
export function phpPrefix(n: number): Uint8Array {
  const line = "<br />\n<b>Warning</b>:  Undefined property: stdClass::$trip in <b>/var/www/html/www/feed/TripUpdates.php</b> on line <b>119</b><br />\n";
  let text = '';
  while (text.length < n) text += line;
  return new TextEncoder().encode(text.slice(0, n));
}

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

function writeBinary(file: string, bytes: Uint8Array): void {
  if (containsSecrets(Buffer.from(bytes).toString('latin1'), keys)) throw new Error(`refusing to write ${path.relative(process.cwd(), file)}: it contains a key`);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, bytes);
}

const UA = { 'User-Agent': 'Routex/0.1 fixtures (+https://github.com/x6arnau/routex-even)' };

function quotaHeaders(res: Response): Record<string, string> {
  const out: Record<string, string> = {};
  for (const h of ['x-ratelimit-limit', 'x-ratelimit-remaining', 'x-ratelimit-reset']) {
    const v = res.headers.get(h);
    if (v !== null) out[h] = v;
  }
  return out;
}

async function recordImetro(): Promise<void> {
  for (const set of IMETRO_SETS) {
    const url = imetroUrl(set.codes.join(','));
    const { status, body } = await getJson(withAuth(url));
    if (status !== 200) {
      log(`  imetro ${set.id}: HTTP ${status}`);
      continue;
    }
    writeChecked(path.join(IMETRO_DIR, `${set.id}.json`), JSON.stringify(dropEchoes(body)));
    writeChecked(
      path.join(IMETRO_DIR, `${set.id}.meta.json`),
      serializeGolden({ capturedAt: madridIso(Date.now()), url: stripKeysFromUrl(url), provider: 'tmb-imetro', status, label: set.label, codes: set.codes, synthetic: false }),
    );
    const raw = body as ImetroResponse;
    const counts = (raw.linies ?? []).map((l) => `${l.nom_linia}:${(l.estacions ?? []).reduce((n, e) => n + (e.linies_trajectes ?? []).reduce((m, t) => m + (t.propers_trens?.length ?? 0), 0), 0)}`);
    log(`imetro ${set.id}: ${counts.join(' ')}`);
  }
}

async function recordFgc(): Promise<void> {
  const recordsUrl = `${ODS_BASE}/${FGC_TRIP_UPDATES}/records?limit=1`;
  const recRes = await fetch(recordsUrl, { headers: UA });
  const recText = await recRes.text();
  const quota = quotaHeaders(recRes);
  writeChecked(path.join(FGC_RT_DIR, 'ods-records.json'), recText.endsWith('\n') ? recText : `${recText}\n`);
  writeChecked(path.join(FGC_RT_DIR, 'ods-records.meta.json'), serializeGolden({ capturedAt: madridIso(Date.now()), url: recordsUrl, provider: 'fgc-ods', status: recRes.status, headers: quota, synthetic: false }));
  const fileUrl = safeFileUrl((JSON.parse(recText) as { results?: Array<{ file?: { url?: string } }> }).results?.[0]?.file?.url);
  if (!fileUrl) throw new Error('FGC ODS records: no file url');
  const fileRes = await fetch(fileUrl, { headers: UA });
  const capturedAt = Date.now();
  const bytes = new Uint8Array(await fileRes.arrayBuffer());
  const sanitized = sanitizeFeed(bytes, Math.floor(capturedAt / 1000));
  if (!sanitized) throw new Error(`FGC trip updates undecodable (HTTP ${fileRes.status}, ${bytes.length} bytes)`);
  const fileQuota = quotaHeaders(fileRes);
  if (sanitized.prefixBytes > 0) {
    writeBinary(path.join(FGC_RT_DIR, 'tripupdates-php-prefix.pb'), bytes);
    writeChecked(
      path.join(FGC_RT_DIR, 'tripupdates-php-prefix.meta.json'),
      serializeGolden({ capturedAt: madridIso(capturedAt), provider: 'fgc-gtfsrt', prefixBytes: sanitized.prefixBytes, bytes: bytes.length, synthetic: false }),
    );
  }
  const clean = trimFeed(bytes.subarray(sanitized.prefixBytes), MAX_PB_BYTES);
  writeBinary(path.join(FGC_RT_DIR, 'tripupdates-clean.pb'), clean);
  writeChecked(
    path.join(FGC_RT_DIR, 'tripupdates-clean.meta.json'),
    serializeGolden({
      capturedAt: madridIso(capturedAt),
      provider: 'fgc-gtfsrt',
      licence: 'CC BY 4.0 (FGC)',
      headerTimestamp: sanitized.feed.header.timestamp,
      entities: sanitized.feed.entities.length,
      bytes: clean.length,
      prefixBytesSeen: sanitized.prefixBytes,
      headers: fileQuota,
      synthetic: false,
    }),
  );
  for (const n of PREFIX_LENGTHS) {
    writeBinary(path.join(FGC_RT_DIR, `tripupdates-prefix-${n}.pb`), concatBytes(phpPrefix(n), clean));
  }
  writeChecked(
    path.join(FGC_RT_DIR, 'tripupdates-prefix.meta.json'),
    serializeGolden({ capturedAt: madridIso(capturedAt), provider: 'fgc-gtfsrt', synthetic: true, note: 'tripupdates-clean.pb behind a PHP-warning-like HTML prefix of <n> bytes', lengths: PREFIX_LENGTHS }),
  );
  log(`fgc: ${bytes.length} bytes, prefix ${sanitized.prefixBytes}, ${sanitized.feed.entities.length} entities, header age ${Math.round(capturedAt / 1000 - (sanitized.feed.header.timestamp ?? 0))} s, quota ${JSON.stringify(fileQuota)}`);
}

/** `--realtime`: the rt planner sets (departing now) right before the snapshots, so they agree. */
async function recordRealtime(): Promise<void> {
  if (!keys) throw new Error('Missing TMB_APP_ID / TMB_APP_KEY in .dev.vars');
  const time = Math.ceil(Date.now() / 60_000) * 60_000;
  const stations = new Set<StationId>();
  for (const set of SETS.filter((x) => x.rt)) for (const id of await recordPlanSet(set, time)) stations.add(id);
  await recordFgc();
  await recordImetro();
  for (const id of stations) if (!transitMeta[transitFile.accessos(grupOf(id))]) await recordStation(id);
  writeChecked(path.join(TRANSIT_DIR, 'index.meta.json'), serializeGolden(transitMeta));
}

function realtimeGoldens(): void {
  for (const set of IMETRO_SETS) {
    const file = path.join(IMETRO_DIR, `${set.id}.json`);
    if (!existsSync(file)) continue;
    const meta = JSON.parse(readFileSync(path.join(IMETRO_DIR, `${set.id}.meta.json`), 'utf8')) as { capturedAt: string };
    const raw = JSON.parse(readFileSync(file, 'utf8')) as ImetroResponse;
    for (const code of set.codes) {
      const golden = metroGolden(raw, code, Date.parse(meta.capturedAt));
      writeChecked(path.join(EXPECTED_REALTIME, `metro-${code}.json`), serializeGolden(golden));
      log(`metro-${code}: ${golden.data.length} arrivals (${[...new Set(golden.data.map((a) => a.line))].join(' ') || 'none'})`);
    }
  }
  const clean = path.join(FGC_RT_DIR, 'tripupdates-clean.pb');
  if (existsSync(clean)) {
    const meta = JSON.parse(readFileSync(path.join(FGC_RT_DIR, 'tripupdates-clean.meta.json'), 'utf8')) as { capturedAt: string };
    const bytes = new Uint8Array(readFileSync(clean));
    for (const stop of FGC_GOLDEN_STOPS) {
      const golden = fgcGolden(bytes, stop, Date.parse(meta.capturedAt), stationIndex);
      if (!golden) continue;
      writeChecked(path.join(EXPECTED_REALTIME, `fgc-${stop}.json`), serializeGolden(golden));
      log(`fgc-${stop}: ${golden.data.map((a) => `${a.line}>${a.headsign}`).join(', ') || 'none'}`);
    }
  }
}

function readJsonIfExists(file: string): unknown {
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined;
}

async function goldens(): Promise<void> {
  const lookup = (file: string) => readJsonIfExists(path.join(TRANSIT_DIR, file));
  const stationsDone = new Set<string>();
  for (const set of SETS) {
    const rawFile = path.join(PLANNER_DIR, `${set.id}.json`);
    if (!existsSync(rawFile)) {
      log(`${set.id}: no recorded planner response, skipped`);
      continue;
    }
    const meta = JSON.parse(readFileSync(path.join(PLANNER_DIR, `${set.id}.meta.json`), 'utf8')) as { capturedAt: string; requestTime: string };
    const capturedAt = Date.parse(meta.capturedAt);
    const golden = await planGolden(JSON.parse(readFileSync(rawFile, 'utf8')) as TmbPlanResponse, lookup, capturedAt, stationIndex);
    writeChecked(path.join(EXPECTED_PLAN, `${set.id}.json`), serializeGolden(golden));
    writeChecked(
      path.join(EXPECTED_PLAN, `${set.id}.meta.json`),
      serializeGolden({ capturedAt: meta.capturedAt, provider: 'tmb-planner', synthetic: false, raw: `tests/fixtures/tmb/planner/${set.id}.json`, generator: 'scripts/record-fixtures.ts' }),
    );

    const stationIds = new Set<StationId>();
    for (const it of golden.data) for (const leg of it.legs) if (leg.mode === 'SUBWAY') for (const s of [leg.from, leg.to]) if (s.stationId) stationIds.add(s.stationId);
    for (const id of stationIds) {
      if (stationsDone.has(id) || !id.startsWith('TMB:')) continue;
      stationsDone.add(id);
      const exits = exitsGolden(id, lookup, capturedAt);
      const transfers = transfersGolden(id, lookup, capturedAt, stationIndex, curatedFile);
      const fileId = id.replace(':', '-');
      if (exits) writeChecked(path.join(EXPECTED_STATIONS, `${fileId}.exits.json`), serializeGolden(exits));
      if (transfers) writeChecked(path.join(EXPECTED_STATIONS, `${fileId}.transfers.json`), serializeGolden(transfers));
      if (exits || transfers) {
        writeChecked(path.join(EXPECTED_STATIONS, `${fileId}.meta.json`), serializeGolden({ capturedAt: meta.capturedAt, provider: 'tmb-transit', synthetic: false, generator: 'scripts/record-fixtures.ts' }));
      }
    }

    // Dev fixture-client scenario (?scenario=<set>): starts at the recorded request time.
    const option = set.pickLine ? Math.max(0, golden.data.findIndex((it) => it.legs.some((l) => l.line === set.pickLine))) : 0;
    const scenario = {
      meta: { id: set.id, synthetic: false, source: `TMB Planner, recorded ${meta.capturedAt}` },
      start: meta.requestTime,
      origin: { name: set.originName, location: set.from },
      destination: { ...set.destination, kind: set.destination.kind ?? 'poi', source: set.destination.id.startsWith('photon:') ? 'photon' : 'icgc' },
      plan: set.id,
      ...(option ? { option } : {}),
      stations: [...stationIds].sort(),
      seed: { places: { favourites: [] }, recents: [{ ...set.destination, kind: set.destination.kind ?? 'poi', source: set.destination.id.startsWith('photon:') ? 'photon' : 'icgc' }] },
    };
    writeChecked(path.join(SCENARIOS, `${set.id}.json`), serializeGolden(scenario));
    const summary = golden.data.map((it) => `${it.summary || 'walk'} ${Math.round(it.durationS / 60)}min`).join(' | ');
    log(`${set.id}: golden ${golden.data.length} itineraries: ${summary || '(none)'}`);
  }
}

// ─────────────────────────── Walking routers and Transitous (slice 5) ───────────────────────────

const VALHALLA_DIR = path.join(FIX, 'valhalla');
const OSRM_DIR = path.join(FIX, 'osrm');
const TRANSITOUS_DIR = path.join(FIX, 'transitous');
const EXPECTED_WALK = path.join(FIX, 'expected/walk');

/** Short Barcelona walks (api-contract §5.3 example; the synthetic happy path's first leg). */
export const WALK_SETS: Array<WalkParams & { id: string; label: string }> = [
  { id: 'provenca-pedrera', label: 'FGC Provença → Casa Milà (api-contract §5.3)', from: { lat: 41.39282, lon: 2.15803 }, to: { lat: 41.39492, lon: 2.1619 }, lang: 'es' },
  { id: 'espanya-hotel', label: "Hotel Plaça d'Espanya → Espanya L3 (happy path leg 0)", from: { lat: 41.3778, lon: 2.1458 }, to: { lat: 41.375, lon: 2.149 }, lang: 'es' },
];

/** Transitous fallback sets (recorded departing now): a TMB trip and an FGC L6 trip. */
const TRANSITOUS_SETS = ['ft1', 'ft3-gracia'];

/** FOSSGIS / Transitous ask for ≤ 1 request/s: every recorder call waits this long first. */
const POLITE_GAP_MS = 1100;
const pause = () => new Promise((r) => setTimeout(r, POLITE_GAP_MS));

async function recordRaw(dir: string, file: string, url: string, provider: string, extra: Record<string, unknown> = {}): Promise<void> {
  await pause();
  const res = await fetch(url, { headers: UA });
  const text = await res.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    /* keep text */
  }
  // MOTIS echoes the request (`requestParameters`, `debugOutput`): dropped like the TMB echoes.
  writeChecked(path.join(dir, `${file}.json`), JSON.stringify(dropEchoes(body)));
  writeChecked(path.join(dir, `${file}.meta.json`), serializeGolden({ capturedAt: madridIso(Date.now()), url, provider, status: res.status, ...extra }));
  log(`${provider} ${file}: HTTP ${res.status}, ${text.length} bytes`);
}

async function recordWalk(): Promise<void> {
  for (const set of WALK_SETS) {
    await recordRaw(VALHALLA_DIR, `route-${set.id}`, valhallaUrl(set), 'valhalla', { label: set.label, from: set.from, to: set.to, lang: set.lang });
    await recordRaw(OSRM_DIR, `route-${set.id}`, osrmUrl(set), 'osrm-foot', { label: set.label, from: set.from, to: set.to });
  }
}

async function recordTransitous(): Promise<void> {
  const time = Math.ceil(Date.now() / 60_000) * 60_000;
  for (const id of TRANSITOUS_SETS) {
    const set = SETS.find((x) => x.id === id);
    if (!set) continue;
    const params: PlanParams = { from: set.from, to: set.destination.location, time, arriveBy: false };
    await recordRaw(TRANSITOUS_DIR, `plan-${id}`, `${TRANSITOUS_PLAN_URL}?${transitousQuery(params)}`, 'transitous', { label: set.label, requestTime: madridIso(time) });
  }
}

async function walkAndTransitousGoldens(): Promise<void> {
  for (const set of WALK_SETS) {
    for (const [dir, source] of [[VALHALLA_DIR, 'valhalla'], [OSRM_DIR, 'osrm-foot']] as const) {
      const file = path.join(dir, `route-${set.id}.json`);
      if (!existsSync(file)) continue;
      const meta = JSON.parse(readFileSync(path.join(dir, `route-${set.id}.meta.json`), 'utf8')) as { capturedAt: string; status: number };
      if (meta.status !== 200) {
        log(`${source} ${set.id}: HTTP ${meta.status}, no golden`);
        continue;
      }
      const golden = walkGolden(JSON.parse(readFileSync(file, 'utf8')), source, Date.parse(meta.capturedAt));
      writeChecked(path.join(EXPECTED_WALK, `${set.id}.${source}.json`), serializeGolden(golden));
      log(`walk ${set.id} ${source}: ${golden.data.distanceM} m, ${golden.data.steps.map((m) => `${m.type}${m.direction ? `:${m.direction}` : ''}`).join(' ')}`);
    }
  }
  for (const id of TRANSITOUS_SETS) {
    const file = path.join(TRANSITOUS_DIR, `plan-${id}.json`);
    if (!existsSync(file)) continue;
    const meta = JSON.parse(readFileSync(path.join(TRANSITOUS_DIR, `plan-${id}.meta.json`), 'utf8')) as { capturedAt: string; status: number };
    if (meta.status !== 200) {
      log(`transitous ${id}: HTTP ${meta.status}, no golden`);
      continue;
    }
    const lookup = (name: string) => readJsonIfExists(path.join(TRANSIT_DIR, name));
    const golden = await transitousGolden(JSON.parse(readFileSync(file, 'utf8')), lookup, Date.parse(meta.capturedAt), stationIndex);
    writeChecked(path.join(EXPECTED_PLAN, `${id}.transitous.json`), serializeGolden(golden));
    const summary = golden.data.map((it) => `${it.summary} ${Math.round(it.durationS / 60)}min [${it.legs.filter((l) => l.mode === 'SUBWAY').map((l) => `${l.from.stationId ?? '?'}>${l.to.stationId ?? '?'}`).join(' ')}]`).join(' | ');
    log(`transitous ${id}: ${golden.data.length} itineraries: ${summary || '(none)'}`);
  }
}

const realtimeOnly = process.argv.includes('--realtime');
const walkOnly = process.argv.includes('--walk');
const transitousOnly = process.argv.includes('--transitous');

async function main(): Promise<void> {
  if (walkOnly || transitousOnly) {
    if (walkOnly) await recordWalk();
    if (transitousOnly) await recordTransitous();
    await walkAndTransitousGoldens();
    return;
  }
  if (realtimeOnly) await recordRealtime();
  else if (!goldensOnly) await record();
  await goldens();
  realtimeGoldens();
  await walkAndTransitousGoldens();
  const count = readdirSync(TRANSIT_DIR).length;
  log(`done (${count} transit files)`);
}

main().catch((error: unknown) => {
  log(`record-fixtures failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
