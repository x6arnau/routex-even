// FGC GTFS-RT line inference (api-contract §6.2, architecture §9.5, decisions D18). FGC trip updates
// carry no route_id (Verified 2026-12-04), so the line of a trip is inferred:
//
//  1. Map each stop_time_update stop_id (platform, e.g. PR1) to its parent station (PR).
//  2. Candidates = patterns of server/data/fgc-patterns.json that contain that parent sequence as
//     an ordered subsequence.
//  3. End anchoring: the feed lists every remaining stop of a trip up to its terminus (Observed
//     2026-12-04), so when some candidates END at the trip's last stop, only those are kept. This
//     is what tells an L6 trip to Sarrià (ends at SR) from S1/S2 trips that run through SR.
//  4. Trip-id key: the trip_ids are the static GTFS ones (Verified 2026-12-04: 63/63 found in
//     trips.txt), and the first byte of the part after '|' identifies the line within a network
//     in the whole static feed (e.g. 6f → L6, 6c → L7, 6a → S1, 68 → S2; 62 → L12 or L8, told
//     apart by the network of the stop sequence). The candidates are intersected with the lines of
//     the key (fgc-patterns.json tripKeys, built from trips.txt). This resolves the inbound trips
//     on the shared trunks (Gràcia → Pl. Catalunya: L6, L7, S1, S2; the Llobregat line into
//     Pl. Espanya: L8 and the S/R lines) that steps 2–3 cannot. Guard: a key whose lines are
//     disjoint from the candidates of any trip in the snapshot is ignored for the whole snapshot
//     (the id scheme changed or the table is out of date), and so is an empty intersection; the
//     stop-sequence result then stands.
//  5. Per queried station (linesForStation, the D6 rule): one FGC v1 line → that line; several
//     candidates that are all FGC v1 lines (L6/L7/L8/L12) → accepted, under each line, only if
//     every one serves the queried station; any S/R candidate left → dropped (the client then
//     shows the scheduled time).
import { v1Agency } from '../../shared/lines';
import type { IndexedStation, StationIndex } from './station-index';

export interface FgcPattern {
  line: string;
  routeId: string;
  dir: number;
  /** Parent station ids in order. */
  stops: string[];
  trips: number;
}

export interface FgcPatternsFile {
  meta: { builtAt?: string; source?: string; licence?: string; feedStart?: string; feedEnd?: string };
  routeIdToLine: Record<string, string>;
  /** Trip-id key (`tripKeyOf`) → lines of the static trips that carry it. */
  tripKeys?: Record<string, string[]>;
  patterns: FgcPattern[];
}

/** Trip-id key: the first byte (2 hex digits, lowercase) of the trip_id part after the last '|'. */
export function tripKeyOf(tripId: string | undefined): string | undefined {
  const m = tripId?.match(/\|([0-9a-f]{2})[0-9a-f]*$/i);
  return m ? m[1].toLowerCase() : undefined;
}

/**
 * Keys usable in this snapshot: a key is dropped when, for any trip carrying it, none of the
 * key's lines is among the trip's stop-sequence candidates (step 4 guard).
 */
export function trustedTripKeys(trips: ReadonlyArray<{ key?: string; lines: readonly string[] }>, table: Readonly<Record<string, readonly string[]>>): Set<string> {
  const trusted = new Set<string>();
  const broken = new Set<string>();
  for (const t of trips) {
    if (!t.key || !table[t.key] || t.lines.length === 0) continue;
    if (t.lines.some((l) => table[t.key!].includes(l))) trusted.add(t.key);
    else broken.add(t.key);
  }
  for (const k of broken) trusted.delete(k);
  return trusted;
}

/** Step 4: candidates narrowed by a trusted trip-id key (unchanged when the key cannot help). */
export function narrowByTripKey(lines: readonly string[], key: string | undefined, table: Readonly<Record<string, readonly string[]>>, trusted: ReadonlySet<string>): string[] {
  if (!key || !trusted.has(key)) return [...lines];
  const keep = lines.filter((l) => table[key].includes(l));
  return keep.length ? keep : [...lines];
}

/** FGC metro line in the v1 scope (L6, L7, L8, L12). FGC's own 'L1' (Lleida) is not. */
export function isFgcV1(line: string): boolean {
  return v1Agency(line) === 'FGC';
}

/** Platform or parent stop_id → parent station id ('PR1' → 'PR'). */
export function parentOf(stopId: string, index?: StationIndex): string {
  const sid = index?.byFgcStop(stopId);
  if (sid?.startsWith('FGC:')) return sid.slice(4);
  return stopId.replace(/\d+$/, '');
}

/** True when `seq` appears in `stops` in order (gaps allowed). */
export function isOrderedSubsequence(seq: readonly string[], stops: readonly string[]): boolean {
  if (seq.length === 0) return false;
  let k = 0;
  for (const s of stops) {
    if (s === seq[k]) k++;
    if (k === seq.length) return true;
  }
  return false;
}

export interface PatternMatch {
  /** Patterns kept after end anchoring. */
  patterns: FgcPattern[];
  /** Distinct candidate lines, in pattern order. */
  lines: string[];
  anchored: boolean;
}

export function matchPatterns(parents: readonly string[], patterns: readonly FgcPattern[]): PatternMatch {
  const matched = patterns.filter((p) => isOrderedSubsequence(parents, p.stops));
  const last = parents[parents.length - 1];
  const anchored = matched.filter((p) => p.stops[p.stops.length - 1] === last);
  const use = anchored.length ? anchored : matched;
  return { patterns: use, lines: [...new Set(use.map((p) => p.line))], anchored: anchored.length > 0 };
}

export type TripClass = 'line' | 'v1-ambiguous' | 'mixed' | 'other' | 'unmatched';

/** Station-independent class of a candidate set (coverage stats). */
export function classOf(lines: readonly string[]): TripClass {
  if (lines.length === 0) return 'unmatched';
  const v1 = lines.filter(isFgcV1);
  if (v1.length === 0) return 'other';
  if (v1.length < lines.length) return 'mixed';
  return v1.length === 1 ? 'line' : 'v1-ambiguous';
}

/** D6 rule: the lines a trip's arrivals are published under at `station` ([] = dropped). */
export function linesForStation(lines: readonly string[], station: IndexedStation | undefined): string[] {
  const kind = classOf(lines);
  if (kind === 'line') return [...lines];
  if (kind === 'v1-ambiguous' && station && lines.every((l) => station.lines.includes(l))) return [...lines];
  return [];
}
