// Dev fixture geocoder for the phone search (`geocode=fixtures`, the default with fixtures=client
// or a scenario): answers from the recorded ICGC and Photon answers under tests/fixtures/{icgc,
// photon} with the production mappers (mapIcgc, shared/photon mapPhoton) and the same merge, so
// the phone UI behaves as with the live sources, offline and deterministically. A query keeps the
// recorded places whose name or label contains every typed word. `latency` delays each answer
// (abortable); `fail=icgc:<CODE>` / `fail=poi:<CODE>` / `fail=geocode:<CODE>` fails ICGC, the
// Photon side or both (the fallback paths). Dev only (DEV_SENTINEL).
import { mapPhoton, type PhotonResponse } from '../../shared/photon';
import { haversineM } from '../../shared/geo';
import type { LatLon, Place } from '../../shared/types';
import type { GeocodeResult, PhoneGeocoder } from '../data/geocode';
import { mapIcgc, matchesAllWords, mergePlaces, type IcgcResponse } from '../data/geocode-icgc';
import { ProviderError, type ProviderErrorCode, type RequestOptions } from '../data/providers';
import { DEV_SENTINEL } from './sentinel';

export const FIXTURE_GEOCODE_MARKER = DEV_SENTINEL;

const icgcFiles = import.meta.glob<IcgcResponse>(['../../tests/fixtures/icgc/*.json', '!../../tests/fixtures/icgc/*.meta.json'], { import: 'default' });
const photonFiles = import.meta.glob<PhotonResponse>(['../../tests/fixtures/photon/*.json', '!../../tests/fixtures/photon/*.meta.json'], { import: 'default' });

export interface FixtureGeocodeOptions {
  latencyMs?: number;
  fail?: { route: string; code: string };
  log?: (line: string) => void;
}

function dedupeById(places: Place[]): Place[] {
  const seen = new Set<string>();
  return places.filter((p) => (seen.has(p.id) ? false : (seen.add(p.id), true)));
}

function withDistance(places: Place[], focus?: LatLon): Place[] {
  if (!focus) return places.map(({ distanceM: _d, ...p }) => p);
  return places.map((p) => ({ ...p, distanceM: Math.round(haversineM(focus, p.location)) }));
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      reject(new ProviderError('ABORTED', 'superseded'));
    });
  });
}

export async function createFixtureGeocoder(options: FixtureGeocodeOptions = {}): Promise<PhoneGeocoder> {
  const icgcAll = dedupeById((await Promise.all(Object.values(icgcFiles).map((load) => load()))).flatMap((body) => mapIcgc(body)));
  const photonAll = dedupeById((await Promise.all(Object.values(photonFiles).map((load) => load()))).flatMap((body) => mapPhoton(body)));
  const failing = (side: 'icgc' | 'poi'): ProviderErrorCode | null => {
    const f = options.fail;
    if (!f) return null;
    return f.route === side || f.route === 'geocode' ? (f.code as ProviderErrorCode) : null;
  };

  async function searchDetailed(q: { text: string; focus?: LatLon; limit?: number }, opts?: RequestOptions): Promise<GeocodeResult> {
    await delay(options.latencyMs ?? 0, opts?.signal);
    if (opts?.signal?.aborted) throw new ProviderError('ABORTED', 'superseded');
    const lists: Place[][] = [];
    const sources: GeocodeResult['sources'] = [];
    const failed: GeocodeResult['failed'] = [];
    const icgcFail = failing('icgc');
    if (icgcFail) failed.push('icgc');
    else {
      lists.push(withDistance(icgcAll.filter((p) => matchesAllWords(p, q.text)), q.focus));
      sources.push('icgc');
    }
    const poiFail = failing('poi');
    if (poiFail) failed.push('photon');
    else {
      lists.push(withDistance(photonAll.filter((p) => matchesAllWords(p, q.text)), q.focus));
      sources.push('photon');
    }
    if (!sources.length) throw new ProviderError(icgcFail ?? poiFail ?? 'UPSTREAM_ERROR', 'fixture geocoder failure');
    const places = mergePlaces(lists, q.text, q.limit);
    options.log?.(`fixture geocode n=${places.length}${failed.length ? ` failed=${failed.join(',')}` : ''}`);
    return { places, sources, failed };
  }

  return {
    searchDetailed,
    search: async (q, opts) => (await searchDetailed(q, opts)).places,
    reverse: async (at) => {
      const all = [...icgcAll, ...photonAll];
      let best: Place | null = null;
      let bestD = Number.POSITIVE_INFINITY;
      for (const p of all) {
        const d = haversineM(at, p.location);
        if (d < bestD) {
          bestD = d;
          best = p;
        }
      }
      return bestD <= 200 ? best : null;
    },
  };
}
