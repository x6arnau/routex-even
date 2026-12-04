// TMB Transit adapter (api-contract §7, data-sources "Transit"; field names Verified 2026-12-04):
//   estacions/{grup}/accessos                → StationExit[] (one per access)
//   estacions/{grup}/accessos/{acces}/fisics → StationExit.kind (lift / escalator / stairs)
//   linies/metro/{l}/estacions/{e}/corresp   → TransferInfo[] (metro rows only)
// GeoJSON is EPSG:4326 [lon, lat]. `DATA` is the last-update date (attribution).
import { round6 } from '../../shared/geo';
import { isV1Line, normalizeLine, v1Agency } from '../../shared/lines';
import type { ExitKind, StationExit, StationId, TransferInfo } from '../../shared/types';
import { UpstreamError } from '../lib/errors';
import type { RequestLog } from '../lib/log';
import type { IndexedStation, StationIndex } from '../lib/station-index';
import { TIMEOUTS, tmbAuth, upstreamJson } from '../lib/upstream';
import type { Env } from '../types';

export const TMB_TRANSIT = 'https://api.tmb.cat/v1/transit';
const PROVIDER = 'tmb-transit';

export interface Feature<P> {
  type?: string;
  geometry: { type: string; coordinates: [number, number] } | null;
  properties: P;
}
export interface FeatureCollection<P> {
  type?: string;
  features: Feature<P>[];
}

export interface AccessProps {
  CODI_ACCES: number | string;
  NOM_ACCES: string;
  CODI_GRUP_ESTACIO?: number;
  NOM_TIPUS_ACCESSIBILITAT?: string;
  NUM_ASCENSORS?: number;
  DATA?: string;
}

export interface FisicProps {
  NOM_TIPUS_ACCES?: string;
  CODI_ACCES?: number | string;
  DATA?: string;
}

export interface CorrespProps {
  CODI_ESTACIO?: number;
  NOM_OPERADOR?: string;
  NOM_FAMILIA?: string;
  NOM_LINIA?: string;
  CODI_ELEMENT_CORRESP?: number;
  DATA?: string;
}

/** '2026-12-03Z' / '2026-12-03' → epoch ms (UTC midnight). */
export function parseTmbDate(raw: string | undefined): number | undefined {
  const m = raw?.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : undefined;
}

function maxDate(dates: Array<number | undefined>): number | undefined {
  const known = dates.filter((d): d is number => d !== undefined);
  return known.length ? Math.max(...known) : undefined;
}

/** Physical access type (Catalan, e.g. 'Ascensor', "Escala d'obra", 'Escala mecànica') → kind. */
export function physicalKind(name: string | undefined): ExitKind | undefined {
  const n = (name ?? '').toLowerCase();
  if (!n) return undefined;
  if (n.includes('ascensor')) return 'elevator';
  if (n.includes('mecànica') || n.includes('mecanica') || n.includes('mecàniques')) return 'escalator';
  if (n.includes('escala') || n.includes('escales')) return 'stairs';
  return undefined;
}

/** One distinct kind → that kind; several → 'mixed'; none known → lift count, else 'mixed'. */
export function exitKind(types: Array<string | undefined>, lifts: number | undefined): ExitKind {
  const kinds = new Set(types.map(physicalKind).filter((k): k is ExitKind => k !== undefined));
  if (kinds.size === 1) return [...kinds][0];
  if (kinds.size > 1) return 'mixed';
  return (lifts ?? 0) > 0 ? 'elevator' : 'mixed';
}

export function grupOf(stationId: string): string {
  return stationId.slice('TMB:'.length);
}

export function mapExits(
  stationId: StationId,
  accessos: FeatureCollection<AccessProps>,
  fisics: Record<string, FeatureCollection<FisicProps> | undefined>,
): { exits: StationExit[]; sourceUpdatedAt?: number } {
  if (!Array.isArray(accessos?.features)) throw new UpstreamError(PROVIDER, 'malformed');
  const dates: Array<number | undefined> = [];
  const exits: StationExit[] = [];
  for (const f of accessos.features) {
    const p = f.properties;
    if (!p || p.CODI_ACCES === undefined || f.geometry?.type !== 'Point') continue;
    const [lon, lat] = f.geometry.coordinates;
    const code = String(p.CODI_ACCES);
    const physical = fisics[code]?.features ?? [];
    dates.push(parseTmbDate(p.DATA), ...physical.map((x) => parseTmbDate(x.properties?.DATA)));
    exits.push({
      id: `TMB:${grupOf(stationId)}:${code}`,
      stationId,
      name: (p.NOM_ACCES ?? '').trim(),
      location: round6({ lat, lon }),
      kind: exitKind(
        physical.map((x) => x.properties?.NOM_TIPUS_ACCES),
        p.NUM_ASCENSORS,
      ),
      accessible: (p.NOM_TIPUS_ACCESSIBILITAT ?? '').trim().toLowerCase() === 'accessible',
      source: 'TMB',
    });
  }
  exits.sort((a, b) => a.name.localeCompare(b.name, 'ca') || a.id.localeCompare(b.id));
  const sourceUpdatedAt = maxDate(dates);
  return { exits, ...(sourceUpdatedAt !== undefined ? { sourceUpdatedAt } : {}) };
}

export function accessosUrl(grup: string): string {
  return `${TMB_TRANSIT}/estacions/${encodeURIComponent(grup)}/accessos`;
}
export function fisicsUrl(grup: string, acces: string): string {
  return `${TMB_TRANSIT}/estacions/${encodeURIComponent(grup)}/accessos/${encodeURIComponent(acces)}/fisics`;
}
export function correspUrl(lineCode: number, stationCode: string): string {
  return `${TMB_TRANSIT}/linies/metro/${lineCode}/estacions/${encodeURIComponent(stationCode)}/corresp`;
}

const withAuth = (url: string, auth: string) => `${url}?${auth}`;

/** accessos + per-access fisics (bounded N+1, in parallel). A failed fisics call only loses `kind` detail. */
export async function fetchTmbExits(stationId: StationId, env: Env, log?: RequestLog): Promise<{ exits: StationExit[]; sourceUpdatedAt?: number }> {
  const auth = tmbAuth(env, log);
  const grup = grupOf(stationId);
  const opts = { provider: PROVIDER, timeoutMs: TIMEOUTS.tmbTransit, env, ...(log ? { log } : {}) };
  const accessos = await upstreamJson<FeatureCollection<AccessProps>>(withAuth(accessosUrl(grup), auth), opts);
  if (!Array.isArray(accessos?.features)) throw new UpstreamError(PROVIDER, 'malformed');
  const codes = [...new Set(accessos.features.map((f) => f.properties?.CODI_ACCES).filter((c) => c !== undefined).map(String))].slice(0, 16);
  const fisicsList = await Promise.all(
    codes.map((code) => upstreamJson<FeatureCollection<FisicProps>>(withAuth(fisicsUrl(grup, code), auth), opts).catch(() => undefined)),
  );
  const fisics = Object.fromEntries(codes.map((c, i) => [c, fisicsList[i]]));
  return mapExits(stationId, accessos, fisics);
}

/** Metro rows of a `corresp` response → TransferInfo (fromLine = the line queried). */
export function mapCorresp(stationId: StationId, fromLine: string, fc: FeatureCollection<CorrespProps>, index: StationIndex): TransferInfo[] {
  if (!Array.isArray(fc?.features)) throw new UpstreamError(PROVIDER, 'malformed');
  const out: TransferInfo[] = [];
  for (const f of fc.features) {
    const p = f.properties ?? {};
    const isMetro = /^metro$/i.test(p.NOM_OPERADOR ?? '') || /^metro$/i.test(p.NOM_FAMILIA ?? '');
    const toLine = normalizeLine(p.NOM_LINIA);
    if (!isMetro || !isV1Line(toLine) || v1Agency(toLine) !== 'TMB' || toLine === fromLine) continue;
    const target = p.CODI_ELEMENT_CORRESP !== undefined ? index.byTmbCode(String(p.CODI_ELEMENT_CORRESP)) : undefined;
    const toStationId = target && index.get(target)?.lines.includes(toLine) ? target : stationId;
    if (out.some((t) => t.toLine === toLine && t.toStationId === toStationId)) continue;
    out.push({ stationId, fromLine, toLine, toStationId, minTransferS: 180, source: 'TMB' });
  }
  return out;
}

export async function fetchTmbTransfers(
  stationId: StationId,
  station: IndexedStation,
  index: StationIndex,
  env: Env,
  log?: RequestLog,
): Promise<{ transfers: TransferInfo[]; sourceUpdatedAt?: number }> {
  const auth = tmbAuth(env, log);
  const opts = { provider: PROVIDER, timeoutMs: TIMEOUTS.tmbTransit, env, ...(log ? { log } : {}) };
  const lines = station.tmb ?? [];
  const responses = await Promise.all(lines.map((l) => upstreamJson<FeatureCollection<CorrespProps>>(withAuth(correspUrl(l.lineCode, l.code), auth), opts)));
  const transfers = lines.flatMap((l, i) => mapCorresp(stationId, l.line, responses[i], index));
  const sourceUpdatedAt = maxDate(responses.flatMap((r) => r.features.map((f) => parseTmbDate(f.properties?.DATA))));
  return { transfers, ...(sourceUpdatedAt !== undefined ? { sourceUpdatedAt } : {}) };
}
