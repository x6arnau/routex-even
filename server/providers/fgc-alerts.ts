// FGC GTFS-RT service alerts → FeedAlert[] (api-contract §8.1, data-sources "FGC open data").
// The ODS dataset `alerts-gtfs_realtime` goes through the same central snapshot as the trip
// updates (server/lib/snapshot.ts: URL resolution, PHP-prefix sanitizer, quota guard, error
// marker), refreshed at most every 5 min; the alert entities are decoded by the hand-written
// reader (server/lib/gtfs-rt.ts) and stored language-neutral, so every language is served from
// one snapshot.
//
// Lines: an informed entity's `route_id` → line through the static routes table
// (fgc-patterns.json `routeIdToLine`, FGC route_id = line name), kept when it is an FGC v1 line
// (L6, L7, L8, L12). An entity with only a `stop_id` (the capture of 2026-12-05 has only those:
// per-train `OBSERVATIONS_*` notes) names the lines of that station only when every line serving
// it is a v1 line; at a station shared with S/R lines (Pl. Espanya, Sarrià…) the stop alone cannot
// say which line is meant and it is dropped, like an S/R-only alert. An agency-only entity
// (`agency_id` alone) applies to every FGC v1 line.
import { v1Agency } from '../../shared/lines';
import { alertSeverity, safeAlertUrl, uniqueLines, type FeedAlert } from '../lib/alerts';
import type { CacheStore } from '../lib/cache';
import { fgcPatterns, stationIndex } from '../lib/data';
import type { FgcPatternsFile } from '../lib/fgc-lines';
import type { EntitySelector, FeedMessage, SanitizedFeed } from '../lib/gtfs-rt';
import type { RequestLog } from '../lib/log';
import { getSnapshot, type SnapshotResult } from '../lib/snapshot';
import type { StationIndex } from '../lib/station-index';
import type { Env } from '../types';

export const FGC_ALERTS = 'alerts-gtfs_realtime';
/** Alerts snapshot lifetime (s): api-contract §2.11, "5 min alerts". */
export const FGC_ALERTS_TTL_S = 300;
/** The previous alerts snapshot may be served stale for 30 min after its fetch (api-contract §2.10). */
export const FGC_ALERTS_LAST_GOOD_S = 1800;

const FGC_V1 = ['L6', 'L7', 'L8', 'L12'];

function isFgcV1(line: string | undefined): line is string {
  return !!line && v1Agency(line) === 'FGC';
}

/** Lines one informed entity names (see the header). */
export function selectorLines(sel: EntitySelector, patterns: FgcPatternsFile = fgcPatterns, index: StationIndex = stationIndex): string[] {
  if (sel.routeId) {
    const line = patterns.routeIdToLine[sel.routeId] ?? sel.routeId.trim().toUpperCase();
    return isFgcV1(line) ? [line] : [];
  }
  if (sel.stopId) {
    const stationId = index.byFgcStop(sel.stopId.trim());
    const served = stationId ? (index.get(stationId)?.lines ?? []) : [];
    return served.length && served.every(isFgcV1) ? served : [];
  }
  return sel.agencyId ? [...FGC_V1] : [];
}

/** Decoded feed → FGC v1 FeedAlerts. Pure. */
export function mapFgcAlerts(feed: FeedMessage, patterns: FgcPatternsFile = fgcPatterns, index: StationIndex = stationIndex): FeedAlert[] {
  const out: FeedAlert[] = [];
  for (const entity of feed.entities) {
    const a = entity.alert;
    if (!a || entity.isDeleted || !entity.id) continue;
    const lines = uniqueLines(a.informedEntities.flatMap((s) => selectorLines(s, patterns, index)));
    if (!lines.length || !a.headerText.length) continue;
    const url = safeAlertUrl(a.url[0]?.text);
    out.push({
      id: `fgc-gtfsrt:${entity.id}`,
      source: 'fgc-gtfsrt',
      lines,
      periods: a.activePeriods.map((p) => ({ from: p.start ? p.start * 1000 : null, to: p.end ? p.end * 1000 : null })),
      severity: alertSeverity(a.severityLevel, a.effect),
      header: a.headerText.map((t) => ({ text: t.text, ...(t.language ? { language: t.language } : {}) })),
      description: a.descriptionText.map((t) => ({ text: t.text, ...(t.language ? { language: t.language } : {}) })),
      ...(url ? { url } : {}),
    });
  }
  return out;
}

/** The shared FGC alerts snapshot (fetched centrally, see server/lib/snapshot.ts). */
export function getFgcAlertsSnapshot(env: Env, store: CacheStore, log?: RequestLog): Promise<SnapshotResult<FeedAlert[]>> {
  return getSnapshot<FeedAlert[]>({
    dataset: FGC_ALERTS,
    ttlS: FGC_ALERTS_TTL_S,
    lastGoodS: FGC_ALERTS_LAST_GOOD_S,
    env,
    log,
    store,
    process: (input: SanitizedFeed) => {
      const alerts = mapFgcAlerts(input.feed);
      log?.note(`fgc-alerts:${alerts.length}/${input.feed.entities.length}`);
      return alerts;
    },
  });
}
