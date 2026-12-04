// Records real upstream responses for the Worker tests (testing.md §8) and regenerates the
// normalized goldens from them.
//   raw:      tests/fixtures/tmb/planner/<set>.json (+ .meta.json), nopath.json, 403.json
//             tests/fixtures/tmb/transit/{accessos,fisics,corresp}-*.json (+ index.meta.json)
//   goldens:  tests/fixtures/expected/plan/<set>.json (+ .meta.json)
//             tests/fixtures/expected/stations/TMB-<grup>.{exits,transfers}.json (+ .meta.json)
//   scenarios tests/fixtures/scenarios/<set>.json (dev fixture client: ?scenario=<set>)
// Keys come from .dev.vars; responses are scrubbed (requestParameters/debugOutput dropped, key
// values redacted) and the script refuses to write anything that still contains a key.
// Usage: npm run fixtures:record            (record + goldens)
//        npm run fixtures:record -- --goldens-only   (rebuild goldens from the recorded raw files)
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Place, StationId } from '../shared/types';
import { curatedFile, stationIndex } from '../server/lib/data';
import { stationsNeedingExits } from '../server/lib/itineraries';
import { mapTmbPlan, plannerQuery, TMB_PLANNER_URL, type PlanParams, type TmbPlanResponse } from '../server/providers/tmb-planner';
import { accessosUrl, correspUrl, fisicsUrl, grupOf, type AccessProps, type FeatureCollection } from '../server/providers/tmb-transit';
import { exitsGolden, planGolden, serializeGolden, transfersGolden, transitFile } from '../tests/worker/golden';
import { readTmbKeys, safeLogger, type TmbKeys } from './lib/dev-vars';
import { containsSecrets, dropEchoes, stripKeysFromUrl } from './lib/scrub';

const FIX = path.resolve('tests/fixtures');
const PLANNER_DIR = path.join(FIX, 'tmb/planner');
const TRANSIT_DIR = path.join(FIX, 'tmb/transit');
const EXPECTED_PLAN = path.join(FIX, 'expected/plan');
const EXPECTED_STATIONS = path.join(FIX, 'expected/stations');
const SCENARIOS = path.join(FIX, 'scenarios');

interface FixtureSet {
  id: string;
  label: string;
  originName: string;
  from: { lat: number; lon: number };
  destination: Omit<Place, 'source' | 'kind'> & { kind?: Place['kind'] };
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

async function record(): Promise<void> {
  if (!keys) throw new Error('Missing TMB_APP_ID / TMB_APP_KEY in .dev.vars');
  const time = Math.ceil((Date.now() + 5 * 60_000) / 60_000) * 60_000;
  const stations = new Set<StationId>();
  for (const set of SETS) {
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
    for (const id of await stationsOf(raw)) stations.add(id);
  }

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
    const scenario = {
      meta: { id: set.id, synthetic: false, source: `TMB Planner, recorded ${meta.capturedAt}` },
      start: meta.requestTime,
      origin: { name: set.originName, location: set.from },
      destination: { ...set.destination, kind: set.destination.kind ?? 'poi', source: set.destination.id.startsWith('photon:') ? 'photon' : 'icgc' },
      plan: set.id,
      stations: [...stationIds].sort(),
      seed: { places: { favourites: [] }, recents: [{ ...set.destination, kind: set.destination.kind ?? 'poi', source: set.destination.id.startsWith('photon:') ? 'photon' : 'icgc' }] },
    };
    writeChecked(path.join(SCENARIOS, `${set.id}.json`), serializeGolden(scenario));
    const summary = golden.data.map((it) => `${it.summary || 'walk'} ${Math.round(it.durationS / 60)}min`).join(' | ');
    log(`${set.id}: golden ${golden.data.length} itineraries: ${summary || '(none)'}`);
  }
}

async function main(): Promise<void> {
  if (!goldensOnly) await record();
  await goldens();
  const count = readdirSync(TRANSIT_DIR).length;
  log(`done (${count} transit files)`);
}

main().catch((error: unknown) => {
  log(`record-fixtures failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
