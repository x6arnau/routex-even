// Phone search data layer (F01; src/data/geocode-icgc.ts, src/data/geocode.ts): ICGC mapping on a
// recorded answer, focus / bias rounding (privacy.md: ICGC 3 decimals, Photon 0.01°), merge and
// dedupe, ICGC → Photon fallback, and the search session (debounce, abort, stale answers dropped).
import { afterEach, describe, expect, it, vi } from 'vitest';
import icgcSagrada from '../../fixtures/icgc/autocompletar-sagrada-familia.json';
import photonSagrada from '../../fixtures/photon/search-sagrada-familia.json';
import { mapPhoton, type PhotonResponse } from '../../../shared/photon';
import type { ApiEnvelope, Place } from '../../../shared/types';
import { createGeocoder, GeocodeSearch, type GeocodeResult, type SearchBackend } from '../../../src/data/geocode';
import {
  createIcgcGeocoder,
  icgcAutocompleteUrl,
  mapIcgc,
  matchesAllWords,
  mergePlaces,
  roundIcgcFocus,
  roundPoiBias,
  type IcgcResponse,
} from '../../../src/data/geocode-icgc';
import { ProviderError, type PoiProvider } from '../../../src/data/providers';
import { createWorkerProviders } from '../../../src/data/worker-client';

const ICGC = icgcSagrada as IcgcResponse;
const FOCUS = { lat: 41.38712, lon: 2.16998 };

afterEach(() => {
  vi.useRealTimers();
});

describe('ICGC client', () => {
  it('maps the recorded autocompletar answer: names, labels without the portal note, kinds, distances', () => {
    const places = mapIcgc(ICGC);
    expect(places).toHaveLength(15);
    const plaza = places[0];
    expect(plaza).toMatchObject({
      name: 'Plaça de la Sagrada Família',
      label: 'Plaça de la Sagrada Família, Barcelona',
      municipality: 'Barcelona',
      kind: 'address',
      source: 'icgc',
      distanceM: 1680,
    });
    expect(plaza.id).toMatch(/^icgc:address:41\.40194,2\.17281$/);
    expect(places.find((p) => p.name === 'la Sagrada Família')?.kind).toBe('toponym');
    for (const p of places) expect(p.label).not.toContain('[');
  });

  it('rounds the focus to 3 decimals in the URL (never the precise position)', () => {
    const url = new URL(icgcAutocompleteUrl(' sagrada familia ', FOCUS));
    expect(url.origin).toBe('https://eines.icgc.cat');
    expect(url.pathname).toBe('/geocodificador/autocompletar');
    expect(url.searchParams.get('text')).toBe('sagrada familia');
    expect(url.searchParams.get('layers')).toBe('address,topo1,topo2');
    expect(url.searchParams.get('size')).toBe('5');
    expect(url.searchParams.get('focus.point.lat')).toBe('41.387');
    expect(url.searchParams.get('focus.point.lon')).toBe('2.170');
    expect(url.href).not.toContain('41.38712');
    expect(roundIcgcFocus(FOCUS)).toEqual({ lat: 41.387, lon: 2.17 });
    expect(roundPoiBias(FOCUS)).toEqual({ lat: 41.39, lon: 2.17 });
  });

  it('fetches with a timeout and maps HTTP / network failures to ProviderError', async () => {
    const ok = createIcgcGeocoder({ fetchImpl: async () => new Response(JSON.stringify(ICGC), { status: 200 }) });
    expect((await ok.autocomplete({ text: 'sagrada familia' })).length).toBe(15);
    const down = createIcgcGeocoder({ fetchImpl: async () => new Response('x', { status: 503 }) });
    await expect(down.autocomplete({ text: 'sagrada' })).rejects.toMatchObject({ code: 'UPSTREAM_ERROR' });
    const offline = createIcgcGeocoder({ fetchImpl: async () => Promise.reject(new TypeError('fetch failed')) });
    await expect(offline.autocomplete({ text: 'sagrada' })).rejects.toMatchObject({ code: 'OFFLINE' });
    const controller = new AbortController();
    const hang = createIcgcGeocoder({
      fetchImpl: (_u, init) => new Promise((_r, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))),
    });
    const p = hang.autocomplete({ text: 'sagrada' }, { signal: controller.signal });
    controller.abort();
    await expect(p).rejects.toMatchObject({ code: 'ABORTED' });
  });
});

describe('merge (ICGC + Photon)', () => {
  const icgc = mapIcgc(ICGC).map((p) => p);
  const photon = mapPhoton(photonSagrada as PhotonResponse, { lat: 41.39, lon: 2.17 });

  it('keeps places matching every typed word first, nearest bucket first, stations and landmarks before shops', () => {
    const merged = mergePlaces([icgc, photon], 'sagrada familia');
    expect(merged.length).toBe(8);
    for (const p of merged) expect(matchesAllWords(p, 'sagrada familia')).toBe(true);
    const names = merged.map((p) => p.name);
    expect(names.indexOf('Basílica de la Sagrada Família')).toBeLessThan(names.indexOf('Plaça de la Sagrada Família'));
    expect(merged[0].kind).toBe('station');
    // Nothing from Lleida (130 km) or Oliana among the 8.
    expect(merged.some((p) => p.municipality === 'Lleida' || p.municipality === 'Oliana')).toBe(false);
  });

  it('drops a place within 50 m of a better-ranked one', () => {
    const a: Place = { id: 'icgc:a', name: 'Sagrada Família', label: 'x', location: { lat: 41.404, lon: 2.1739 }, kind: 'station', source: 'icgc', distanceM: 100 };
    const b: Place = { ...a, id: 'photon:b', source: 'photon', location: { lat: 41.4402, lon: 2.1739 } };
    const c: Place = { ...a, id: 'photon:c', source: 'photon', location: { lat: 41.4041, lon: 2.1739 } };
    expect(mergePlaces([[a], [c, b]], 'sagrada').map((p) => p.id)).toEqual(['icgc:a', 'photon:b']);
  });

  it('matching ignores accents and case', () => {
    const p: Place = { id: 'x', name: 'Plaça de Catalunya', label: 'Plaça de Catalunya, Barcelona', location: { lat: 41.38, lon: 2.17 }, kind: 'address', source: 'icgc' };
    expect(matchesAllWords(p, 'placa CATALUNYA')).toBe(true);
    expect(matchesAllWords(p, 'placa sants')).toBe(false);
  });
});

describe('createGeocoder (ICGC direct + Worker POIs)', () => {
  const icgcOk = { autocomplete: async () => mapIcgc(ICGC), reverse: async () => null };
  const icgcDown = { autocomplete: async () => Promise.reject(new ProviderError('OFFLINE')), reverse: async () => null };
  const poi = (fn: PoiProvider['search']): PoiProvider => ({ search: fn });
  const photonEnv = (): ApiEnvelope<Place[]> => ({ data: mapPhoton(photonSagrada as PhotonResponse), source: 'photon', fetchedAt: 0 });

  it('merges both sources; the POI side gets the text and the bias (rounded later by the worker client)', async () => {
    const seen: unknown[] = [];
    const g = createGeocoder({ icgc: icgcOk, poi: poi(async (text, near) => (seen.push([text, near]), photonEnv())) });
    const r = await g.searchDetailed({ text: 'sagrada familia', focus: FOCUS });
    expect(r.sources).toEqual(['icgc', 'photon']);
    expect(r.failed).toEqual([]);
    expect(r.places.some((p) => p.source === 'icgc') && r.places.some((p) => p.source === 'photon')).toBe(true);
    expect(seen).toEqual([['sagrada familia', FOCUS]]);
  });

  it('ICGC down → Photon results alone (fallback), flagged partial', async () => {
    const g = createGeocoder({ icgc: icgcDown, poi: poi(async () => photonEnv()) });
    const r = await g.searchDetailed({ text: 'sagrada familia' });
    expect(r.failed).toEqual(['icgc']);
    expect(r.places.length).toBeGreaterThan(0);
    expect(r.places.every((p) => p.source === 'photon')).toBe(true);
  });

  it('both down → the error; no Worker configured → ICGC only', async () => {
    const g = createGeocoder({ icgc: icgcDown, poi: poi(async () => Promise.reject(new ProviderError('UPSTREAM_ERROR'))) });
    await expect(g.searchDetailed({ text: 'x y z' })).rejects.toBeInstanceOf(ProviderError);
    const solo = createGeocoder({ icgc: icgcOk });
    expect((await solo.searchDetailed({ text: 'sagrada familia' })).sources).toEqual(['icgc']);
  });

  it('the worker client sends the POI bias rounded to 0.01° and supersedes the previous search', async () => {
    const urls: string[] = [];
    const providers = createWorkerProviders({
      apiBase: '/v1',
      now: () => 0,
      fetchImpl: async (input) => {
        urls.push(String(input));
        return new Response(JSON.stringify({ data: [], source: 'photon', fetchedAt: 0 }), { status: 200 });
      },
    });
    await providers.poi!.search(' sagrada familia ', FOCUS);
    expect(urls[0]).toBe('/v1/geocode/poi?q=sagrada%20familia&lat=41.39&lon=2.17');
    await providers.poi!.search('mnac');
    expect(urls[1]).toBe('/v1/geocode/poi?q=mnac');
    // Outside the Catalunya bbox the Worker would answer 400 OUT_OF_AREA: the bias is left out.
    await providers.poi!.search('mnac', { lat: 40.4168, lon: -3.7038 });
    expect(urls[2]).toBe('/v1/geocode/poi?q=mnac');
  });

  it('the POI search never retries (a 503 throttle / 504 timeout fails at once; ICGC is already shown)', async () => {
    let calls = 0;
    const sleeps: number[] = [];
    const providers = createWorkerProviders({
      apiBase: '/v1',
      now: () => 0,
      sleep: async (ms) => void sleeps.push(ms),
      fetchImpl: async () => {
        calls++;
        return new Response(JSON.stringify({ error: { code: 'UPSTREAM_QUOTA', message: 'throttled' } }), { status: 503 });
      },
    });
    await expect(providers.poi!.search('sagrada', FOCUS)).rejects.toMatchObject({ status: 503 });
    expect(calls).toBe(1);
    expect(sleeps).toEqual([]);
  });

  it('shows the first source at once (onPartial) and merges the slow one when it settles', async () => {
    let releasePhoton: (env: ApiEnvelope<Place[]>) => void = () => undefined;
    const g = createGeocoder({ icgc: icgcOk, poi: poi(() => new Promise((r) => (releasePhoton = r))) });
    const partials: GeocodeResult[] = [];
    const p = g.searchDetailed({ text: 'sagrada familia' }, { onPartial: (r) => partials.push(r) });
    await Promise.resolve();
    await Promise.resolve();
    expect(partials).toHaveLength(1);
    expect(partials[0].sources).toEqual(['icgc']);
    expect(partials[0].places.every((x) => x.source === 'icgc')).toBe(true);
    releasePhoton(photonEnv());
    const r = await p;
    expect(r.sources).toEqual(['icgc', 'photon']);
    expect(r.places.some((x) => x.source === 'photon')).toBe(true);
  });

  it('caches complete answers per session (normalised text + rounded focus); partial answers are not cached', async () => {
    let icgcCalls = 0;
    let photonCalls = 0;
    let photonUp = false;
    const g = createGeocoder({
      icgc: { autocomplete: async () => (icgcCalls++, mapIcgc(ICGC)), reverse: async () => null },
      poi: poi(async () => {
        photonCalls++;
        if (!photonUp) throw new ProviderError('UPSTREAM_TIMEOUT');
        return photonEnv();
      }),
    });
    expect((await g.searchDetailed({ text: 'sagrada familia', focus: FOCUS })).failed).toEqual(['photon']);
    photonUp = true;
    const full = await g.searchDetailed({ text: 'sagrada familia', focus: FOCUS });
    expect(full.failed).toEqual([]);
    expect([icgcCalls, photonCalls]).toEqual([2, 2]);
    const again = await g.searchDetailed({ text: '  Sagrada   Familia ', focus: { lat: 41.38701, lon: 2.16999 } });
    expect([icgcCalls, photonCalls]).toEqual([2, 2]);
    expect(again.places.map((x) => x.id)).toEqual(full.places.map((x) => x.id));
    await g.searchDetailed({ text: 'sagrada familia', focus: { lat: 41.4, lon: 2.17 } });
    expect([icgcCalls, photonCalls]).toEqual([3, 3]);
  });
});

describe('GeocodeSearch session', () => {
  function backend() {
    const calls: Array<{ text: string; signal?: AbortSignal; resolve(r: GeocodeResult): void; reject(e: unknown): void }> = [];
    const b: SearchBackend = {
      searchDetailed: (q, opts) => new Promise((resolve, reject) => calls.push({ text: q.text, ...(opts?.signal ? { signal: opts.signal } : {}), resolve, reject })),
    };
    return { b, calls };
  }
  const res = (n: number): GeocodeResult => ({ places: mapIcgc(ICGC).slice(0, n), sources: ['icgc'], failed: [] });

  it('≥ 3 characters, 300 ms debounce, one request for a burst of keystrokes', () => {
    vi.useFakeTimers();
    const { b, calls } = backend();
    const s = new GeocodeSearch({ backend: b });
    s.update('sa');
    expect(s.current.status).toBe('short');
    for (const t of ['sag', 'sagr', 'sagra']) {
      s.update(t);
      vi.advanceTimersByTime(250);
    }
    expect(calls).toHaveLength(0);
    vi.advanceTimersByTime(50);
    expect(calls.map((c) => c.text)).toEqual(['sagra']);
  });

  it('a newer query aborts the older request; its late answer is dropped', async () => {
    vi.useFakeTimers();
    const { b, calls } = backend();
    const logs: string[] = [];
    const s = new GeocodeSearch({ backend: b, log: (l) => logs.push(l) });
    s.update('sagr');
    vi.advanceTimersByTime(300);
    s.update('sagrada');
    expect(calls[0].signal?.aborted).toBe(true);
    vi.advanceTimersByTime(300);
    calls[1].resolve(res(2));
    await Promise.resolve();
    await Promise.resolve();
    calls[0].resolve(res(5));
    await Promise.resolve();
    await Promise.resolve();
    expect(s.current).toMatchObject({ status: 'done', text: 'sagrada' });
    expect(s.current.results).toHaveLength(2);
    expect(logs.some((l) => /dropped=stale/.test(l))).toBe(true);
    expect(logs.join('\n')).not.toContain('sagr');
  });

  it('a trailing space after a word does not cancel the pending search ("museu" → "museu ")', () => {
    vi.useFakeTimers();
    const { b, calls } = backend();
    const s = new GeocodeSearch({ backend: b });
    s.update('museu');
    vi.advanceTimersByTime(100);
    s.update('museu ');
    vi.advanceTimersByTime(1000);
    expect(calls.map((c) => c.text)).toEqual(['museu']);
    expect(s.current.status).toBe('loading');
    // The same text again once in flight or answered: still a single request.
    s.update('museu  ');
    vi.advanceTimersByTime(1000);
    expect(calls).toHaveLength(1);
  });

  it('partial results (first source) are shown while still loading; the final answer replaces them', async () => {
    vi.useFakeTimers();
    let finish: (r: GeocodeResult) => void = () => undefined;
    const b: SearchBackend = {
      searchDetailed: (_q, opts) =>
        new Promise((resolve) => {
          opts?.onPartial?.(res(1));
          finish = resolve;
        }),
    };
    const s = new GeocodeSearch({ backend: b });
    s.update('sagrada');
    vi.advanceTimersByTime(300);
    expect(s.current.status).toBe('loading');
    expect(s.current.results).toHaveLength(1);
    finish(res(3));
    await Promise.resolve();
    await Promise.resolve();
    expect(s.current).toMatchObject({ status: 'done' });
    expect(s.current.results).toHaveLength(3);
  });

  it('going below 3 characters cancels a pending request; errors keep the query for Retry', async () => {
    vi.useFakeTimers();
    const { b, calls } = backend();
    const s = new GeocodeSearch({ backend: b });
    s.update('sagrada');
    s.update('sa');
    vi.advanceTimersByTime(1000);
    expect(calls).toHaveLength(0);
    s.update('mnac museu');
    vi.advanceTimersByTime(300);
    calls[0].reject(new ProviderError('TIMEOUT'));
    await Promise.resolve();
    await Promise.resolve();
    expect(s.current).toMatchObject({ status: 'error', error: 'TIMEOUT' });
    s.retry();
    expect(calls).toHaveLength(2);
    expect(calls[1].text).toBe('mnac museu');
  });
});
