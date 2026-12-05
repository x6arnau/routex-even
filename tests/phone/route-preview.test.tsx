// Phone RoutePreview: mirrors the glasses snapshot. PLANNING (cancel), READY options (lines,
// walk, changes, times, alerts, source) and "Start on glasses" → routeChosen, the active journey
// with End route (confirmed), planning errors with retry, glasses not connected.
import { act, fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import plan from '../fixtures/expected/plan/espanya-sagrada-rec.json';
import type { Itinerary, ServiceAlert } from '../../shared/types';
import { RoutePreviewScreen } from '../../src/phone/route-preview';
import { createPhoneBus } from '../../src/store/phone-bus';
import { place, renderScreen } from './helpers';

const options = (plan as { data: Itinerary[] }).data;
const dest = place('photon:R9194723', 'Basílica de la Sagrada Família');

describe('phone RoutePreview', () => {
  it('nothing planned: points to Search', () => {
    renderScreen(<RoutePreviewScreen />, '/route');
    expect(screen.getByText('No destination yet')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
  });

  it('glasses not connected', () => {
    const bus = createPhoneBus();
    bus.publish({ glasses: 'unavailable' });
    renderScreen(<RoutePreviewScreen />, '/route', { bus, answer: null });
    expect(screen.getByText(/Glasses not connected/)).toBeTruthy();
  });

  it('PLANNING: progress and Cancel (= the S3 double-tap)', () => {
    const h = renderScreen(<RoutePreviewScreen />, '/route');
    act(() => h.bus.publish({ state: 'PLANNING', destination: dest }));
    expect(screen.getByText('Finding routes to Basílica de la Sagrada Família…')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(h.commands).toEqual([{ type: 'cancel' }]);
  });

  it('READY: up to 3 options with lines, walk, changes and times; Start sends the chosen one', () => {
    const h = renderScreen(<RoutePreviewScreen />, '/route');
    const alert: ServiceAlert = { id: 'atm:1', lines: [options[0].legs.find((l) => l.line)!.line!], header: 'Works', description: '', activeFrom: null, activeTo: null, severity: 'warning', source: 'atm-alerts' };
    const fetchedAt = Date.parse('2026-12-05T17:05:00Z'); // 18:05 in Madrid
    act(() => h.bus.publish({ state: 'READY', destination: dest, options, planSource: 'tmb-planner', planFetchedAt: fetchedAt, serviceAlerts: [alert] }));
    expect(screen.getByRole('heading', { level: 1, name: 'Routes to Basílica de la Sagrada Família' })).toBeTruthy();
    const radios = screen.getAllByRole('radio');
    expect(radios).toHaveLength(Math.min(3, options.length));
    expect(radios[0].getAttribute('aria-checked')).toBe('true');
    const first = within(radios[0]);
    expect(first.getByText(`${Math.round(options[0].durationS / 60)} min`)).toBeTruthy();
    for (const l of options[0].legs.filter((x) => x.mode === 'SUBWAY')) expect(first.getByText(l.line!)).toBeTruthy();
    expect(first.getByText(/min walk · (No changes|1 change|\d changes) · Leave \d\d:\d\d · Arrive \d\d:\d\d/)).toBeTruthy();
    expect(first.getByText(/Service alert on/)).toBeTruthy();
    expect(screen.getByText('Source: TMB · upd. 18:05')).toBeTruthy();
    // Radio-group keyboard pattern: only the checked option is a tab stop; arrows move the choice.
    expect(radios.map((r) => r.getAttribute('tabindex'))).toEqual(radios.map((_, i) => (i === 0 ? '0' : '-1')));
    if (radios.length > 1) {
      fireEvent.click(radios[1]);
      expect(radios[1].getAttribute('aria-checked')).toBe('true');
    }
    fireEvent.click(screen.getByRole('button', { name: 'Start on glasses' }));
    expect(h.commands).toEqual([{ type: 'choose', itineraryId: options[radios.length > 1 ? 1 : 0].id }]);
  });

  it('READY with the alerts source down: "Alerts unavailable" (F13), no alert text', () => {
    const h = renderScreen(<RoutePreviewScreen />, '/route');
    act(() => h.bus.publish({ state: 'READY', destination: dest, options, planSource: 'tmb-planner', planFetchedAt: 0, alertsUnavailable: true }));
    expect(screen.getByTestId('alerts-unavailable').textContent).toBe('Alerts unavailable');
    expect(screen.queryByText(/Service alert on/)).toBeNull();
    act(() => h.bus.publish({ alertsUnavailable: undefined }));
    expect(screen.queryByTestId('alerts-unavailable')).toBeNull();
  });

  it('READY from Transitous credits it', () => {
    const h = renderScreen(<RoutePreviewScreen />, '/route');
    act(() => h.bus.publish({ state: 'READY', destination: dest, options: options.slice(0, 1), planSource: 'transitous', planFetchedAt: Date.parse('2026-12-05T17:05:00Z') }));
    expect(screen.getByText('Source: Transitous · upd. 18:05 · © OpenStreetMap contributors')).toBeTruthy();
  });

  it('READY options: ArrowDown / ArrowUp move the selection and the focus', () => {
    const h = renderScreen(<RoutePreviewScreen />, '/route');
    act(() => h.bus.publish({ state: 'READY', destination: dest, options, planSource: 'tmb-planner', planFetchedAt: 0 }));
    const radios = screen.getAllByRole('radio');
    if (radios.length < 2) return;
    const group = screen.getByRole('radiogroup');
    fireEvent.keyDown(group, { key: 'ArrowDown' });
    expect(screen.getAllByRole('radio')[1].getAttribute('aria-checked')).toBe('true');
    expect(document.activeElement).toBe(screen.getAllByRole('radio')[1]);
    fireEvent.keyDown(group, { key: 'ArrowUp' });
    expect(screen.getAllByRole('radio')[0].getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Start on glasses' }));
    expect(h.commands).toEqual([{ type: 'choose', itineraryId: options[0].id }]);
  });

  it('an active journey: state and End route behind a confirmation', () => {
    const h = renderScreen(<RoutePreviewScreen />, '/route');
    act(() => h.bus.publish({ state: 'ON_BOARD', destination: dest, chosenId: options[0].id }));
    expect(screen.getByText('Route to Basílica de la Sagrada Família')).toBeTruthy();
    expect(screen.getByText('On board')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'End route' }));
    expect(h.commands).toEqual([]);
    expect(screen.getByText('End this route?')).toBeTruthy();
    const dialogButtons = screen.getAllByRole('button', { name: 'End route' });
    fireEvent.click(dialogButtons[dialogButtons.length - 1]);
    expect(h.commands).toEqual([{ type: 'end' }]);
  });

  it('a failed plan shows why and retries the same destination', () => {
    const h = renderScreen(<RoutePreviewScreen />, '/route');
    act(() => h.bus.publish({ state: 'IDLE', destination: dest, error: 'NO_ROUTES' }));
    expect(screen.getByText('No walk + metro route found to Basílica de la Sagrada Família.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(h.commands).toEqual([{ type: 'plan', place: dest }]);
  });
});
