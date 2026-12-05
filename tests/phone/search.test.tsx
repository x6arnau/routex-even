// Phone Search (F01): 300 ms debounce, ≥ 3 characters, stale answers dropped, the fallback notice,
// retry, picking a result plans on the glasses and opens the route preview, saving a result.
import { act, fireEvent, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Place } from '../../shared/types';
import { setGeocoder, type GeocodeResult, type PhoneGeocoder } from '../../src/data/geocode';
import { ProviderError, type GeocodeQuery } from '../../src/data/providers';
import { SearchScreen } from '../../src/phone/search';
import { loadPlaces } from '../../src/store/places';
import { place, renderScreen } from './helpers';

interface Call {
  q: GeocodeQuery;
  signal?: AbortSignal;
  resolve(r: GeocodeResult): void;
  reject(e: unknown): void;
}

function controlledGeocoder() {
  const calls: Call[] = [];
  const geocoder: PhoneGeocoder = {
    searchDetailed: (q, opts) =>
      new Promise<GeocodeResult>((resolve, reject) => {
        calls.push({ q, ...(opts?.signal ? { signal: opts.signal } : {}), resolve, reject });
      }),
    search: async () => [],
    reverse: async () => null,
  };
  setGeocoder(geocoder);
  return calls;
}

const basilica = place('photon:R9194723', 'Basílica de la Sagrada Família', 41.4035, 2.1744, { distanceM: 1559 });
const station = place('photon:N5308859849', 'Sagrada Família', 41.404, 2.1739, { kind: 'station', distanceM: 2100 });
const result = (places: Place[], failed: GeocodeResult['failed'] = []): GeocodeResult => ({ places, sources: failed.includes('icgc') ? ['photon'] : ['icgc', 'photon'], failed });

const input = () => screen.getByRole('searchbox', { name: 'Destination' }) as HTMLInputElement;
const typeText = (value: string) => fireEvent.change(input(), { target: { value } });
const settle = async () => {
  await act(async () => {
    await Promise.resolve();
  });
};

describe('phone Search', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });

  it('has a labelled search box, a hint and no request below 3 characters', () => {
    const calls = controlledGeocoder();
    renderScreen(<SearchScreen />, '/search');
    expect(screen.getByRole('heading', { level: 1, name: 'Where to?' })).toBeTruthy();
    typeText('sa');
    act(() => void vi.advanceTimersByTime(1000));
    expect(calls).toHaveLength(0);
    expect(screen.getByText(/at least 3 characters/)).toBeTruthy();
  });

  it('debounces keystrokes: one request 300 ms after the last one', () => {
    const calls = controlledGeocoder();
    renderScreen(<SearchScreen />, '/search');
    for (const text of ['sag', 'sagr', 'sagra', 'sagrada']) {
      typeText(text);
      act(() => void vi.advanceTimersByTime(100));
    }
    expect(calls).toHaveLength(0);
    act(() => void vi.advanceTimersByTime(199));
    expect(calls).toHaveLength(0);
    act(() => void vi.advanceTimersByTime(1));
    expect(calls).toHaveLength(1);
    expect(calls[0].q.text).toBe('sagrada');
    expect(screen.getByText('Searching…')).toBeTruthy();
  });

  it('drops a late answer to an older query (aborted) and shows the newer one', async () => {
    const calls = controlledGeocoder();
    renderScreen(<SearchScreen />, '/search');
    typeText('sagr');
    act(() => void vi.advanceTimersByTime(300));
    typeText('sagrada familia');
    expect(calls[0].signal?.aborted).toBe(true);
    act(() => void vi.advanceTimersByTime(300));
    expect(calls).toHaveLength(2);
    await act(async () => calls[1].resolve(result([basilica, station])));
    // The old request answers late: ignored.
    await act(async () => calls[0].resolve(result([place('icgc:x', 'Sagrera')])));
    expect(screen.getByText('2 results')).toBeTruthy();
    expect(screen.queryByText('Sagrera')).toBeNull();
    expect(screen.getByRole('button', { name: 'Plan a route to Basílica de la Sagrada Família' })).toBeTruthy();
    expect(screen.getByText('Station')).toBeTruthy();
    expect(screen.getByText(/Barcelona · 2.1km away/)).toBeTruthy();
  });

  it('passes the glasses bias (rounded snapshot) to the search', () => {
    const calls = controlledGeocoder();
    const h = renderScreen(<SearchScreen />, '/search');
    act(() => h.bus.publish({ bias: { lat: 41.387, lon: 2.17 } }));
    typeText('sagrada');
    act(() => void vi.advanceTimersByTime(300));
    expect(calls[0].q.focus).toEqual({ lat: 41.387, lon: 2.17 });
  });

  it('shows the fallback notice when one source failed, an error with Retry when both did', async () => {
    const calls = controlledGeocoder();
    renderScreen(<SearchScreen />, '/search');
    typeText('sagrada');
    act(() => void vi.advanceTimersByTime(300));
    await act(async () => calls[0].resolve(result([basilica], ['icgc'])));
    expect(screen.getByText(/one search service did not answer/)).toBeTruthy();

    typeText('mnac museu');
    act(() => void vi.advanceTimersByTime(300));
    await act(async () => calls[1].reject(new ProviderError('OFFLINE')));
    expect(screen.getByText(/Search failed/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(calls).toHaveLength(3);
    expect(calls[2].q.text).toBe('mnac museu');
    await act(async () => calls[2].resolve(result([basilica])));
    expect(screen.getByText('1 result')).toBeTruthy();
  });

  it('picking a result plans on the glasses and opens the route preview', async () => {
    const calls = controlledGeocoder();
    const h = renderScreen(<SearchScreen />, '/search');
    typeText('sagrada');
    act(() => void vi.advanceTimersByTime(300));
    await act(async () => calls[0].resolve(result([basilica])));
    fireEvent.click(screen.getByRole('button', { name: 'Plan a route to Basílica de la Sagrada Família' }));
    expect(h.commands).toEqual([{ type: 'plan', place: basilica }]);
    await settle();
    expect(h.location()).toBe('/route');
  });

  it('a busy glasses runtime keeps the phone on Search with a notice', async () => {
    const calls = controlledGeocoder();
    const h = renderScreen(<SearchScreen />, '/search', { answer: () => ({ ok: false, reason: 'busy' }) });
    typeText('sagrada');
    act(() => void vi.advanceTimersByTime(300));
    await act(async () => calls[0].resolve(result([basilica])));
    fireEvent.click(screen.getByRole('button', { name: 'Plan a route to Basílica de la Sagrada Família' }));
    expect(screen.getByText(/A route is active on the glasses/)).toBeTruthy();
    expect(h.location()).toBe('/search');
  });

  it('saves a result as a favourite (store + placesChanged)', async () => {
    const calls = controlledGeocoder();
    const h = renderScreen(<SearchScreen />, '/search');
    typeText('sagrada');
    act(() => void vi.advanceTimersByTime(300));
    await act(async () => calls[0].resolve(result([basilica])));
    const save = screen.getByRole('button', { name: 'Save Basílica de la Sagrada Família' });
    expect(save.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(save);
    fireEvent.click(screen.getByRole('button', { name: 'As favourite' }));
    const saved = loadPlaces(h.store).favourites;
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ name: 'Basílica de la Sagrada Família', kind: 'saved', source: 'user' });
    expect(saved[0].id).toMatch(/^saved:/);
    expect(h.commands).toContainEqual({ type: 'placesChanged' });
    expect(screen.getByText('Saved: Basílica de la Sagrada Família')).toBeTruthy();
  });

  it('?save=home is a picker: the pick becomes Home and returns to Places', async () => {
    const calls = controlledGeocoder();
    const h = renderScreen(<SearchScreen />, '/search?save=home');
    expect(screen.getByRole('heading', { level: 1, name: 'Choose Home' })).toBeTruthy();
    typeText('plaça sagrada');
    act(() => void vi.advanceTimersByTime(300));
    await act(async () => calls[0].resolve(result([basilica])));
    fireEvent.click(screen.getByRole('button', { name: 'Choose Basílica de la Sagrada Família' }));
    expect(loadPlaces(h.store).home?.name).toBe('Basílica de la Sagrada Família');
    expect(h.commands.some((c) => c.type === 'plan')).toBe(false);
    await settle();
    expect(h.location()).toBe('/places');
  });

  it('Spanish copy when the setting says so', () => {
    controlledGeocoder();
    renderScreen(<SearchScreen />, '/search', { lang: 'es' });
    expect(screen.getByRole('heading', { level: 1, name: '¿A dónde vas?' })).toBeTruthy();
    expect(screen.getByRole('searchbox', { name: 'Destino' })).toBeTruthy();
  });
});
