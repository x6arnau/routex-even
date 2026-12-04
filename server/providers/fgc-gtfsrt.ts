// FGC GTFS-RT trip updates → Arrival[] (api-contract §6.2, architecture §9.5).
// The global snapshot (server/lib/snapshot.ts) is processed once into compact trips: platform
// stop ids with absolute times, the candidate lines from stop-sequence inference narrowed by the
// trip-id key (server/lib/fgc-lines.ts) and a headsign per candidate line (the name of the last station of
// the matched static pattern). Each request then filters the trips at one station and applies
// the D6 rule for that station.
import type { Arrival } from '../../shared/types';
import { fgcPatterns, stationIndex } from '../lib/data';
import { classOf, linesForStation, matchPatterns, narrowByTripKey, parentOf, tripKeyOf, trustedTripKeys, type FgcPatternsFile, type PatternMatch, type TripClass } from '../lib/fgc-lines';
import type { FeedMessage, SanitizedFeed } from '../lib/gtfs-rt';
import type { RequestLog } from '../lib/log';
import { getSnapshot, type SnapshotResult } from '../lib/snapshot';
import type { CacheStore } from '../lib/cache';
import type { StationIndex } from '../lib/station-index';
import type { Env } from '../types';

export const FGC_TRIP_UPDATES = 'trip-updates-gtfs_realtime';
/** Trip-updates snapshot lifetime (s); the feed is ~1.5–2 min old anyway. */
export const FGC_SNAPSHOT_TTL_S = 60;
/** A previous snapshot may be served stale for this long after its fetch (60 s fresh + 2 min). */
export const FGC_SNAPSHOT_LAST_GOOD_S = 180;

const CANCELED = 3;
const SKIPPED = 1;

export interface FgcTrip {
  /** Candidate lines (v1 and S/R) after pattern matching and end anchoring. */
  lines: string[];
  /** Headsign per candidate line. */
  heads: Record<string, string>;
  /** [platform stop_id, epoch ms] for every non-skipped stop with an absolute time, in trip order. */
  stops: Array<[string, number]>;
  /**
   * stop_id of the trip's last stop_time_update (its terminus), whether or not that update is
   * skipped or carries a time: a train takes no passengers there (api-contract §6.2).
   */
  last?: string;
}

export interface FgcCoverage {
  total: number;
  /** Exactly one FGC v1 line. */
  line: number;
  /** Only FGC v1 lines, more than one (accepted per station, D6). */
  v1Ambiguous: number;
  /** v1 and S/R candidates (dropped). */
  mixed: number;
  /** S/R only (dropped). */
  other: number;
  unmatched: number;
  /** Trips whose candidates the trip-id key narrowed (included in the counts above). */
  byTripKey: number;
  /** Trip-id keys ignored in this snapshot because they contradicted a stop sequence. */
  distrustedKeys: number;
}

export interface FgcSnapshotValue {
  trips: FgcTrip[];
  coverage: FgcCoverage;
}

function emptyCoverage(): FgcCoverage {
  return { total: 0, line: 0, v1Ambiguous: 0, mixed: 0, other: 0, unmatched: 0, byTripKey: 0, distrustedKeys: 0 };
}

const COVERAGE_KEY: Record<TripClass, keyof FgcCoverage> = {
  line: 'line',
  'v1-ambiguous': 'v1Ambiguous',
  mixed: 'mixed',
  other: 'other',
  unmatched: 'unmatched',
};

/** Decoded feed → compact trips + coverage stats (no coordinates, no trip ids kept). */
export function buildFgcSnapshot(feed: FeedMessage, patterns: FgcPatternsFile = fgcPatterns, index: StationIndex = stationIndex): FgcSnapshotValue {
  // Pass 1: stop sequences, candidates and trip-id keys.
  const parsed: Array<{ key?: string; match: PatternMatch; lines: string[]; stops: Array<[string, number]>; last: string }> = [];
  for (const entity of feed.entities) {
    const tu = entity.tripUpdate;
    if (!tu || entity.isDeleted || tu.trip.scheduleRelationship === CANCELED) continue;
    const parents: string[] = [];
    const stops: Array<[string, number]> = [];
    let last = '';
    for (const u of tu.stopTimeUpdates) {
      if (!u.stopId) continue;
      last = u.stopId;
      const parent = parentOf(u.stopId, index);
      if (parents[parents.length - 1] !== parent) parents.push(parent);
      if (u.scheduleRelationship === SKIPPED) continue;
      const time = u.arrival?.time ?? u.departure?.time;
      if (!time) continue; // delay-only updates: no timetable in the Worker
      stops.push([u.stopId, time * 1000]);
    }
    if (parents.length === 0) continue;
    const match = matchPatterns(parents, patterns.patterns);
    parsed.push({ key: tripKeyOf(tu.trip.tripId), match, lines: match.lines, stops, last });
  }

  // Pass 2: narrow by the trusted trip-id keys, classify, headsigns.
  const table = patterns.tripKeys ?? {};
  const trusted = trustedTripKeys(parsed, table);
  const trips: FgcTrip[] = [];
  const coverage = emptyCoverage();
  coverage.distrustedKeys = new Set(parsed.map((p) => p.key).filter((k): k is string => !!k && !!table[k] && !trusted.has(k))).size;
  for (const p of parsed) {
    const lines = narrowByTripKey(p.lines, p.key, table, trusted);
    coverage.total++;
    if (lines.length < p.lines.length) coverage.byTripKey++;
    coverage[COVERAGE_KEY[classOf(lines)]]++;
    const heads: Record<string, string> = {};
    for (const line of lines) {
      const pattern = p.match.patterns.find((x) => x.line === line);
      const last = pattern?.stops[pattern.stops.length - 1];
      heads[line] = (last && index.get(`FGC:${last}`)?.name) || last || '';
    }
    if (p.stops.length) trips.push({ lines, heads, stops: p.stops, last: p.last });
  }
  return { trips, coverage };
}

/** Share of the trips with an FGC v1 candidate that get a line (the slice-4 gate: ≥ 0.9). */
export function attributedShare(c: FgcCoverage): number {
  const withV1 = c.line + c.v1Ambiguous + c.mixed;
  return withV1 ? (c.line + c.v1Ambiguous) / withV1 : 1;
}

/**
 * Coverage as a fixed log token (no user data): `fgc-coverage:<line>+<amb>/<total>` plus the
 * trips the trip-id key resolved (`k<n>`) and, when any, the keys ignored (`x<n>`).
 */
export function coverageNote(c: FgcCoverage): string {
  return `fgc-coverage:${c.line}+${c.v1Ambiguous}/${c.total}:k${c.byTripKey}${c.distrustedKeys ? `:x${c.distrustedKeys}` : ''}`;
}

/**
 * Arrivals at a station (2-letter id = every platform) or one platform. The trip's own last stop
 * (its last stop_time_update, even one that is skipped or has no time) is not an arrival: a train
 * ending there takes no passengers. Unfiltered (the route sorts/limits).
 */
export function fgcArrivals(value: FgcSnapshotValue, stopId: string, index: StationIndex = stationIndex): Arrival[] {
  const stationId = index.byFgcStop(stopId);
  const station = stationId ? index.get(stationId) : undefined;
  const whole = /^[A-Z]{2}$/.test(stopId);
  const out: Arrival[] = [];
  for (const trip of value.trips) {
    const lines = linesForStation(trip.lines, station);
    if (!lines.length) continue;
    // A snapshot cached before `last` existed: its last timed stop (the former rule).
    const terminus = trip.last ?? trip.stops[trip.stops.length - 1]?.[0];
    for (const [sid, at] of trip.stops) {
      if (sid === terminus) continue;
      if (whole ? sid.replace(/\d+$/, '') !== stopId : sid !== stopId) continue;
      for (const line of lines) out.push({ line, headsign: trip.heads[line] ?? '', platform: sid, at, realtime: true, source: 'fgc-gtfsrt' });
    }
  }
  return out;
}

/** The shared trip-updates snapshot (fetched centrally; see server/lib/snapshot.ts). */
export function getFgcSnapshot(env: Env, store: CacheStore, log?: RequestLog): Promise<SnapshotResult<FgcSnapshotValue>> {
  return getSnapshot<FgcSnapshotValue>({
    dataset: FGC_TRIP_UPDATES,
    ttlS: FGC_SNAPSHOT_TTL_S,
    lastGoodS: FGC_SNAPSHOT_LAST_GOOD_S,
    env,
    log,
    store,
    process: (input: SanitizedFeed) => {
      const value = buildFgcSnapshot(input.feed);
      log?.note(coverageNote(value.coverage));
      return value;
    },
  });
}
