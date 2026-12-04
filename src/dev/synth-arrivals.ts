// Dev: synthetic arrivals for the fixture client (no recorded iMetro / GTFS-RT snapshot yet).
// For every SUBWAY leg boarding at the station: the boarding train at leg.start, then one every
// HEADWAY_S (and the ones before it). L9/L10 are realtime:false (iMetro does not cover them,
// open check 3); everything else is marked realtime with the provider's source.
import type { Arrival, Itinerary } from '../../shared/types';
import { DEV_SENTINEL } from './sentinel';

export const SYNTH_MARKER = DEV_SENTINEL;
export const HEADWAY_S = 240;

export function isScheduleOnlyLine(line: string): boolean {
  return /^L(9|10)/.test(line);
}

export function synthArrivals(itineraries: readonly Itinerary[], stationCode: string, now: number, perLine = 4): Arrival[] {
  const seen = new Set<string>();
  const out: Arrival[] = [];
  for (const it of itineraries) {
    for (const leg of it.legs) {
      if (leg.mode !== 'SUBWAY' || leg.from.realtimeId !== stationCode || !leg.line) continue;
      const key = `${leg.line}|${leg.headsign ?? ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const realtime = !isScheduleOnlyLine(leg.line);
      const source = realtime ? (leg.agency === 'FGC' ? 'fgc-gtfsrt' : 'tmb-imetro') : 'schedule';
      const times: number[] = [];
      for (let k = -3; k <= 12 && times.length < perLine; k++) {
        const at = leg.start + k * HEADWAY_S * 1000;
        if (at >= now - 60_000) times.push(at);
      }
      for (const at of times) out.push({ line: leg.line, headsign: leg.headsign ?? leg.to.name, at, realtime, source, ...(realtime ? { track: '1' } : {}) });
    }
  }
  return out.sort((a, b) => a.at - b.at || a.line.localeCompare(b.line));
}
