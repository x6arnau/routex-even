// TMB iMetro adapter (api-contract §6.1, data-sources "iMetro"; field names Verified 2026-12-04):
//   GET https://api.tmb.cat/v1/itransit/metro/estacions?estacions=<code>&app_id&app_key
//   { timestamp, linies: [{ nom_linia, estacions: [{ codi_via, id_sentit, codi_estacio,
//     linies_trajectes: [{ nom_linia, desti_trajecte, propers_trens: [{ codi_servei, temps_arribada }] }] }] }] }
// `codi_*` may be numbers or strings. A code shared by two lines (e.g. 916 = L9S + L10S at
// Collblanc) is listed under both `linies`, so arrivals are de-duplicated. L9/L10 come back with
// empty `propers_trens` (Verified 2026-12-04): the route then answers [] and the client shows the
// scheduled time.
import { normalizeLine, v1Agency } from '../../shared/lines';
import type { Arrival } from '../../shared/types';
import type { RequestLog } from '../lib/log';
import { TIMEOUTS, tmbAuth, upstreamJson } from '../lib/upstream';
import type { Env } from '../types';

export const IMETRO_URL = 'https://api.tmb.cat/v1/itransit/metro/estacions';
const PROVIDER = 'tmb-imetro';

export interface ImetroTrain {
  codi_servei?: string | number;
  temps_arribada?: number | string;
}

export interface ImetroTrajecte {
  codi_linia?: number | string;
  nom_linia?: string;
  codi_trajecte?: string | number;
  desti_trajecte?: string;
  propers_trens?: ImetroTrain[];
}

export interface ImetroStation {
  codi_via?: number | string;
  id_sentit?: number | string;
  codi_estacio?: number | string;
  linies_trajectes?: ImetroTrajecte[];
}

export interface ImetroLine {
  codi_linia?: number | string;
  nom_linia?: string;
  estacions?: ImetroStation[];
}

export interface ImetroResponse {
  timestamp?: number;
  linies?: ImetroLine[];
}

export function imetroUrl(code: string): string {
  return `${IMETRO_URL}?estacions=${encodeURIComponent(code)}`;
}

export async function fetchImetro(code: string, env: Env, log?: RequestLog): Promise<ImetroResponse> {
  return upstreamJson<ImetroResponse>(`${imetroUrl(code)}&${tmbAuth(env, log)}`, { provider: PROVIDER, timeoutMs: TIMEOUTS.imetro, env, ...(log ? { log } : {}) });
}

/** Epoch ms; tolerates seconds (defensive: the docs say ms, Verified). */
function epochMs(raw: number | string | undefined): number | undefined {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return n < 1e12 ? n * 1000 : n;
}

/** Unfiltered arrivals for one station code (route post-processing sorts and limits them). */
export function mapImetro(raw: ImetroResponse, code: string): { arrivals: Arrival[]; sourceUpdatedAt?: number } {
  const seen = new Set<string>();
  const arrivals: Arrival[] = [];
  for (const linia of raw.linies ?? []) {
    for (const station of linia.estacions ?? []) {
      if (String(station.codi_estacio ?? '') !== code) continue;
      for (const traj of station.linies_trajectes ?? []) {
        const line = normalizeLine(traj.nom_linia ?? linia.nom_linia);
        if (v1Agency(line) !== 'TMB') continue;
        const headsign = String(traj.desti_trajecte ?? '').trim();
        for (const train of traj.propers_trens ?? []) {
          const at = epochMs(train.temps_arribada);
          if (at === undefined) continue;
          const key = `${line}|${headsign}|${at}|${train.codi_servei ?? ''}`;
          if (seen.has(key)) continue;
          seen.add(key);
          arrivals.push({
            line,
            headsign,
            ...(station.codi_via !== undefined && station.codi_via !== null ? { track: String(station.codi_via) } : {}),
            at,
            realtime: true,
            source: 'tmb-imetro',
          });
        }
      }
    }
  }
  const updated = epochMs(raw.timestamp);
  return { arrivals, ...(updated !== undefined ? { sourceUpdatedAt: updated } : {}) };
}
