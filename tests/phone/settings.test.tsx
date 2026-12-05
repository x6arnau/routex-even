// Phone Settings (F10, F17): language, lift preference and the compass opt-in persist in the
// shared store, survive a remount (reload) and are announced to the glasses (`settingsChanged`).
// The compass asks for permission inside the tap and stays off when refused or unsupported.
import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { SettingsScreen } from '../../src/phone/settings';
import { readSettings } from '../../src/store/settings';
import { createStore, memoryBackend } from '../../src/store/storage';
import { renderApp, renderScreen } from './helpers';

const g = globalThis as { DeviceOrientationEvent?: unknown };
const original = g.DeviceOrientationEvent;
afterEach(() => {
  g.DeviceOrientationEvent = original;
});

const settle = () => new Promise((r) => setTimeout(r, 0));

describe('phone Settings', () => {
  it('switches the language: stored, sent to the glasses, applied to the phone UI at once', () => {
    const h = renderApp('/settings');
    expect(screen.getByRole('radio', { name: 'Phone' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByRole('radio', { name: 'Español' }));
    expect(readSettings(h.store).language).toBe('es');
    expect(h.commands).toContainEqual({ type: 'settingsChanged' });
    expect(screen.getByRole('heading', { level: 1, name: 'Ajustes' })).toBeTruthy();
    expect(screen.getByRole('navigation', { name: 'Secciones' })).toBeTruthy();
    expect(document.documentElement.lang).toBe('es');
  });

  it('lift preference: a labelled switch, persisted', () => {
    const h = renderScreen(<SettingsScreen />, '/settings');
    const lift = screen.getByRole('switch', { name: 'Prefer lifts' });
    expect(lift.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(lift);
    expect(readSettings(h.store).preferLift).toBe(true);
    expect(screen.getByRole('switch', { name: 'Prefer lifts' }).getAttribute('aria-checked')).toBe('true');
  });

  it('compass opt-in: asks permission in the tap (iOS) and saves only when granted', async () => {
    let asked = 0;
    g.DeviceOrientationEvent = { requestPermission: async () => (asked++, 'granted') };
    const h = renderScreen(<SettingsScreen />, '/settings');
    fireEvent.click(screen.getByRole('switch', { name: 'Phone compass' }));
    await settle();
    expect(asked).toBe(1);
    expect(readSettings(h.store).compass).toBe(true);
    expect(h.commands.filter((c) => c.type === 'settingsChanged')).toHaveLength(1);
    // Off needs no permission.
    fireEvent.click(screen.getByRole('switch', { name: 'Phone compass' }));
    await settle();
    expect(readSettings(h.store).compass).toBe(false);
    expect(asked).toBe(1);
  });

  it('compass refused or unsupported: stays off with an explanation', async () => {
    g.DeviceOrientationEvent = { requestPermission: async () => 'denied' };
    const h = renderScreen(<SettingsScreen />, '/settings');
    fireEvent.click(screen.getByRole('switch', { name: 'Phone compass' }));
    await settle();
    expect(readSettings(h.store).compass).toBe(false);
    expect(screen.getByText(/Motion access was refused/)).toBeTruthy();

    g.DeviceOrientationEvent = undefined;
    fireEvent.click(screen.getByRole('switch', { name: 'Phone compass' }));
    await settle();
    expect(screen.getByText(/does not report a compass heading/)).toBeTruthy();
    expect(h.commands.some((c) => c.type === 'settingsChanged')).toBe(false);
  });

  it('Android-style WebView (no permission API): enabling just works', async () => {
    g.DeviceOrientationEvent = function DeviceOrientationEvent() {};
    const h = renderScreen(<SettingsScreen />, '/settings');
    fireEvent.click(screen.getByRole('switch', { name: 'Phone compass' }));
    await settle();
    expect(readSettings(h.store).compass).toBe(true);
  });

  it('settings persist across a reload (a new tree on the same storage)', async () => {
    g.DeviceOrientationEvent = { requestPermission: async () => 'granted' };
    const store = createStore(memoryBackend());
    const first = renderApp('/settings', { store });
    fireEvent.click(screen.getByRole('radio', { name: 'Español' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Preferir ascensores' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Brújula del móvil' }));
    await settle();
    first.unmount();
    renderApp('/settings', { store });
    expect(screen.getByRole('radio', { name: 'Español' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('switch', { name: 'Preferir ascensores' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('switch', { name: 'Brújula del móvil' }).getAttribute('aria-checked')).toBe('true');
    expect(readSettings(store)).toEqual({ language: 'es', preferLift: true, compass: true });
  });

  it('language radio group: one tab stop (the checked radio), arrow keys move selection and focus', () => {
    const h = renderScreen(<SettingsScreen />, '/settings');
    const radios = () => screen.getAllByRole('radio');
    expect(radios().map((r) => r.getAttribute('tabindex'))).toEqual(['0', '-1', '-1']);
    const group = screen.getByRole('radiogroup', { name: 'Language' });
    radios()[0].focus();
    fireEvent.keyDown(group, { key: 'ArrowRight' });
    expect(readSettings(h.store).language).toBe('es');
    expect(document.activeElement).toBe(radios()[1]);
    expect(radios().map((r) => r.getAttribute('tabindex'))).toEqual(['-1', '0', '-1']);
    fireEvent.keyDown(group, { key: 'ArrowDown' });
    expect(readSettings(h.store).language).toBe('en');
    fireEvent.keyDown(group, { key: 'ArrowRight' }); // wraps
    expect(readSettings(h.store).language).toBe('auto');
    fireEvent.keyDown(group, { key: 'ArrowLeft' }); // wraps back
    expect(readSettings(h.store).language).toBe('en');
    expect(document.activeElement).toBe(radios()[2]);
    fireEvent.keyDown(group, { key: 'Home' });
    expect(readSettings(h.store).language).toBe('auto');
  });

  it('compass on but silent after a restart (iOS): "Re-enable compass" asks again inside the tap', async () => {
    let asked = 0;
    let answer: 'granted' | 'denied' = 'granted';
    g.DeviceOrientationEvent = { requestPermission: async () => (asked++, answer) };
    const store = createStore(memoryBackend());
    store.write('settings', { compass: true });
    const h = renderScreen(<SettingsScreen />, '/settings', { store });
    expect(screen.queryByTestId('compass-blocked')).toBeNull();
    act(() => h.bus.publish({ compassBlocked: true }));
    expect(screen.getByText(/gets no readings/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Re-enable compass' }));
    await settle();
    expect(asked).toBe(1);
    expect(readSettings(store).compass).toBe(true);
    expect(h.commands).toContainEqual({ type: 'settingsChanged' });
    // Refused this time: the switch goes off instead of showing On with no readings.
    answer = 'denied';
    fireEvent.click(screen.getByRole('button', { name: 'Re-enable compass' }));
    await settle();
    expect(readSettings(store).compass).toBe(false);
    expect(screen.getByRole('switch', { name: 'Phone compass' }).getAttribute('aria-checked')).toBe('false');
    expect(screen.getByText(/Motion access was refused/)).toBeTruthy();
  });

  it('links to the Licences screen', () => {
    const h = renderApp('/settings');
    fireEvent.click(screen.getByRole('link', { name: /Licences and data sources/ }));
    expect(h.location()).toBe('/licences');
    expect(screen.getByRole('heading', { level: 1, name: 'Licences' })).toBeTruthy();
  });

  it('dev build: shows the dev server line and the dev panel', async () => {
    renderScreen(<SettingsScreen />, '/settings');
    expect(screen.getByText(/Routex server: local dev proxy/)).toBeTruthy();
    expect(await screen.findByTestId('dev-panel')).toBeTruthy();
  });

  it('storeShot screenshot mode (dev only): no dev server line and no dev panel', async () => {
    document.documentElement.dataset.routexStoreShot = '1';
    try {
      renderScreen(<SettingsScreen />, '/settings');
      await settle();
      expect(screen.getByRole('link', { name: /Licences and data sources/ })).toBeTruthy();
      expect(screen.queryByText(/Routex server/)).toBeNull();
      expect(screen.queryByTestId('dev-panel')).toBeNull();
    } finally {
      delete document.documentElement.dataset.routexStoreShot;
    }
  });
});
