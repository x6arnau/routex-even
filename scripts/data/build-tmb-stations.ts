// Builds the TMB half of server/data/stations.json (api-contract §9) from the TMB Transit API:
//   GET /v1/transit/linies/metro                     → line names + CODI_LINIA
//   GET /v1/transit/linies/metro/{codi}/estacions    → per-line stations (CODI_ESTACIO, CODI_GRUP_ESTACIO)
// Keys come from .dev.vars and are never printed. Only v1 TMB lines are indexed (FM is skipped).
// Usage: npm run data:tmb
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { isV1Line, normalizeLine } from '../../shared/lines';
import { V1_LINES } from '../../shared/types';
import { EMPTY_INDEX, type IndexedStation, type StationIndexFile, type TmbLineAtStation } from '../../server/lib/station-index';
import { requireTmbKeys, safeLogger } from '../lib/dev-vars';

const OUT = path.resolve('server/data/stations.json');
const keys = requireTmbKeys();
const log = safeLogger(keys);
const auth = `app_id=${encodeURIComponent(keys.appId)}&app_key=${encodeURIComponent(keys.appKey)}`;
const BASE = 'https://api.tmb.cat/v1/transit';

interface Feature<P> {
  geometry: { type: string; coordinates: [number, number] } | null;
  properties: P;
}
interface LineProps {
  CODI_LINIA: number;
  NOM_LINIA: string;
  DATA?: string;
}
interface StationProps {
  CODI_ESTACIO: number;
  CODI_GRUP_ESTACIO: number;
  NOM_ESTACIO: string;
  NOM_LINIA: string;
  CODI_LINIA: number;
  DATA?: string;
}

async function getFeatures<P>(url: string): Promise<Feature<P>[]> {
  const res = await fetch(`${url}${url.includes('?') ? '&' : '?'}${auth}`, { headers: { 'User-Agent': 'Routex/0.1 data build' } });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  const body = (await res.json()) as { features?: Feature<P>[] };
  if (!Array.isArray(body.features)) throw new Error(`no features in ${url}`);
  return body.features;
}

function assertProps(obj: object, names: string[], what: string): void {
  const missing = names.filter((n) => !(n in obj));
  if (missing.length) throw new Error(`${what}: missing properties ${missing.join(', ')} (TMB schema changed?)`);
}

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

async function main(): Promise<void> {
  const lines = (await getFeatures<LineProps>(`${BASE}/linies/metro`)).map((f) => f.properties);
  assertProps(lines[0], ['CODI_LINIA', 'NOM_LINIA'], 'linies/metro');
  const v1 = lines.filter((l) => isV1Line(normalizeLine(l.NOM_LINIA)) && V1_LINES[normalizeLine(l.NOM_LINIA) as keyof typeof V1_LINES] === 'TMB');
  log(`linies/metro: ${lines.length} lines, v1 TMB: ${v1.map((l) => normalizeLine(l.NOM_LINIA)).join(' ')}`);

  const groups = new Map<string, { name: string; points: [number, number][]; tmb: TmbLineAtStation[] }>();
  const byTmbCode: Record<string, string> = {};
  let dataDate = '';
  for (const line of v1) {
    const name = normalizeLine(line.NOM_LINIA);
    const features = await getFeatures<StationProps>(`${BASE}/linies/metro/${line.CODI_LINIA}/estacions`);
    assertProps(features[0].properties, ['CODI_ESTACIO', 'CODI_GRUP_ESTACIO', 'NOM_ESTACIO'], `linies/metro/${line.CODI_LINIA}/estacions`);
    for (const f of features) {
      const p = f.properties;
      const id = `TMB:${p.CODI_GRUP_ESTACIO}`;
      const code = String(p.CODI_ESTACIO);
      const g = groups.get(id) ?? { name: p.NOM_ESTACIO, points: [], tmb: [] };
      if (f.geometry?.type === 'Point') g.points.push(f.geometry.coordinates);
      if (!g.tmb.some((t) => t.line === name)) g.tmb.push({ line: name, lineCode: line.CODI_LINIA, code });
      groups.set(id, g);
      byTmbCode[code] = id;
      if (p.DATA && p.DATA > dataDate) dataDate = p.DATA;
    }
    log(`  ${name}: ${features.length} stations`);
  }

  const byStationId: Record<string, IndexedStation> = {};
  for (const [id, g] of [...groups.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const n = Math.max(1, g.points.length);
    const lon = g.points.reduce((s, p) => s + p[0], 0) / n;
    const lat = g.points.reduce((s, p) => s + p[1], 0) / n;
    const order = Object.keys(V1_LINES);
    g.tmb.sort((a, b) => order.indexOf(a.line) - order.indexOf(b.line));
    byStationId[id] = { name: g.name, location: { lat: round6(lat), lon: round6(lon) }, agency: 'TMB', lines: g.tmb.map((t) => t.line), tmb: g.tmb };
  }

  const prev: StationIndexFile = existsSync(OUT) ? (JSON.parse(readFileSync(OUT, 'utf8')) as StationIndexFile) : EMPTY_INDEX;
  const keepFgc = Object.fromEntries(Object.entries(prev.byStationId).filter(([id]) => id.startsWith('FGC:')));
  const next: StationIndexFile = {
    meta: { ...prev.meta, tmb: { builtAt: new Date().toISOString(), dataDate: dataDate.replace(/Z$/, '') || undefined, stations: Object.keys(byStationId).length } },
    byStationId: { ...byStationId, ...keepFgc },
    byTmbCode: Object.fromEntries(Object.entries(byTmbCode).sort(([a], [b]) => a.localeCompare(b))),
    byFgcStop: prev.byFgcStop,
  };
  mkdirSync(path.dirname(OUT), { recursive: true });
  writeFileSync(OUT, `${JSON.stringify(next)}\n`);
  log(`wrote ${path.relative(process.cwd(), OUT)}: ${Object.keys(byStationId).length} TMB stations, ${Object.keys(byTmbCode).length} line-station codes, data date ${dataDate || '?'}`);
}

main().catch((error: unknown) => {
  log(`build-tmb-stations failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
