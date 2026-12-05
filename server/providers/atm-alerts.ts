// ATM / T-mobilitat service alerts → FeedAlert[] (api-contract §8.1, data-sources "ATM").
// The JSON variant of the open GTFS-RT alerts feed (`…/alerts/json/user/token/open`, a public
// "open" token in the path, no key) is used: same GTFS-RT fields, enum names instead of numbers.
// TMB metro uses `TMB_1.*` ids (bus is `TMB_2.*`, tram `TBX_*`/`TBS_*`, Rodalies `ROD_*`, AMB
// `AMB_*`): route `TMB_1.<CODI_LINIA>.<n>` → the v1 line with that TMB line code (L1–L5, L11; the
// branch codes 91/94 → L9S/L9N and 101/104 → L10S/L10N as in Transit `linies/metro`; a bare 9 or
// 10 → both branches), stop `TMB_1.<CODI_ESTACIO>` → the line of that line-station code (only
// when the alert names no metro route). Everything else (bus, tram, other operators) is dropped.
import { expandLine, isV1Line } from '../../shared/lines';
import { alertSeverity, safeAlertUrl, uniqueLines, type AlertText, type FeedAlert } from '../lib/alerts';
import { stationIndex } from '../lib/data';
import { UpstreamError } from '../lib/errors';
import type { RequestLog } from '../lib/log';
import type { StationIndex } from '../lib/station-index';
import { TIMEOUTS, upstreamJson } from '../lib/upstream';
import type { Env } from '../types';

export const ATM_ALERTS_URL = 'https://t-mobilitat.cat/opendata/alerts/json/user/token/open';

interface AtmTranslated {
  translation?: Array<{ text?: string; language?: string }>;
}

export interface AtmAlertJson {
  active_period?: Array<{ start?: number | string; end?: number | string }>;
  informed_entity?: Array<{ agency_id?: string; route_id?: string; stop_id?: string }>;
  cause?: string | number;
  effect?: string | number;
  severity_level?: string | number;
  url?: AtmTranslated;
  header_text?: AtmTranslated;
  description_text?: AtmTranslated;
}

export interface AtmFeedJson {
  header?: { gtfs_realtime_version?: string; timestamp?: number | string };
  entity?: Array<{ id?: string; is_deleted?: boolean; alert?: AtmAlertJson }>;
}

/** TMB CODI_LINIA (Transit `linies/metro`, Verified 2026-12-04 in server/data/stations.json) → v1 lines. */
const TMB_LINE_CODES: Record<string, string[]> = {
  '1': ['L1'],
  '2': ['L2'],
  '3': ['L3'],
  '4': ['L4'],
  '5': ['L5'],
  '11': ['L11'],
  '91': ['L9S'],
  '94': ['L9N'],
  '101': ['L10S'],
  '104': ['L10N'],
};

const ROUTE_RE = /^TMB_1\.(\d{1,3})(?:\.\d+)?$/;
const STOP_RE = /^TMB_1\.(\d{3,4})$/;

/** `TMB_1.<code>.<n>` → v1 lines ([] for bus, tram, other operators or unknown codes). */
export function tmbMetroLines(routeId: string | undefined): string[] {
  const m = routeId?.trim().match(ROUTE_RE);
  if (!m) return [];
  const code = String(Number(m[1]));
  return TMB_LINE_CODES[code] ?? (code === '9' || code === '10' ? expandLine(`L${code}`) : []);
}

/** `TMB_1.<CODI_ESTACIO>` → the line of that line-station code, via the bundled station index. */
export function tmbStopLine(stopId: string | undefined, index: StationIndex = stationIndex): string | undefined {
  const m = stopId?.trim().match(STOP_RE);
  if (!m) return undefined;
  const stationId = index.byTmbCode(m[1]);
  const line = stationId ? index.get(stationId)?.tmb?.find((t) => t.code === m[1])?.line : undefined;
  return line && isV1Line(line) ? line : undefined;
}

function texts(t: AtmTranslated | undefined): AlertText[] {
  return (t?.translation ?? [])
    .filter((x): x is { text: string; language?: string } => typeof x?.text === 'string')
    .map((x) => ({ text: x.text, ...(typeof x.language === 'string' ? { language: x.language } : {}) }));
}

function seconds(raw: number | string | undefined): number | null {
  const n = typeof raw === 'string' ? Number(raw) : raw;
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n * 1000 : null;
}

/** The feed → TMB metro FeedAlerts (see the header). Pure. */
export function mapAtmAlerts(feed: AtmFeedJson, index: StationIndex = stationIndex): FeedAlert[] {
  const out: FeedAlert[] = [];
  for (const entity of feed.entity ?? []) {
    const a = entity?.alert;
    if (!a || entity.is_deleted || typeof entity.id !== 'string' || !entity.id) continue;
    const selectors = a.informed_entity ?? [];
    const routeLines = selectors.flatMap((s) => tmbMetroLines(s.route_id));
    const lines = routeLines.length ? routeLines : selectors.map((s) => tmbStopLine(s.stop_id, index)).filter((l): l is string => !!l);
    if (!lines.length) continue;
    const header = texts(a.header_text);
    if (!header.length) continue;
    const url = safeAlertUrl(texts(a.url)[0]?.text);
    out.push({
      id: `atm-alerts:${entity.id}`,
      source: 'atm-alerts',
      lines: uniqueLines(lines),
      periods: (a.active_period ?? []).map((p) => ({ from: seconds(p.start), to: seconds(p.end) })),
      severity: alertSeverity(a.severity_level, a.effect),
      header,
      description: texts(a.description_text),
      ...(url ? { url } : {}),
    });
  }
  return out;
}

/** header.timestamp × 1000, if any. */
export function atmFeedTime(feed: AtmFeedJson): number | undefined {
  const t = seconds(feed.header?.timestamp);
  return t ?? undefined;
}

/** GET the JSON feed (User-Agent, 4 s timeout, typed failures). */
export async function fetchAtmAlerts(env: Env, log?: RequestLog): Promise<AtmFeedJson> {
  const body = await upstreamJson<AtmFeedJson>(ATM_ALERTS_URL, { provider: 'atm-alerts', timeoutMs: TIMEOUTS.atm, env, ...(log ? { log } : {}) });
  if (!body || typeof body !== 'object' || !Array.isArray(body.entity)) throw new UpstreamError('atm-alerts', 'malformed', 200);
  return body;
}
