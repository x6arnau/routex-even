// Renders phone screens the way main.tsx does (PhoneProvider + router), on a memory store and a
// fresh phone bus whose command handler the test controls.
import { render, type RenderResult } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import type { ReactElement } from 'react';
import type { Place } from '../../shared/types';
import App from '../../src/App';
import { PhoneProvider } from '../../src/phone/context';
import { createPhoneBus, type PhoneBus, type PhoneCommand, type PhoneCommandResult } from '../../src/store/phone-bus';
import { createStore, memoryBackend, type Store } from '../../src/store/storage';

export const place = (id: string, name: string, lat = 41.4036, lon = 2.1744, extra: Partial<Place> = {}): Place => ({
  id,
  name,
  label: `${name}, Barcelona`,
  location: { lat, lon },
  municipality: 'Barcelona',
  kind: 'poi',
  source: 'photon',
  ...extra,
});

export interface Harness extends RenderResult {
  store: Store;
  bus: PhoneBus;
  commands: PhoneCommand[];
  location(): string;
}

let currentPath = '';
function PathProbe() {
  const loc = useLocation();
  currentPath = `${loc.pathname}${loc.search}`;
  return null;
}

export interface RenderOptions {
  store?: Store;
  bus?: PhoneBus;
  /** Answer for every command (default ok; `null` = no runtime attached). */
  answer?: ((c: PhoneCommand) => PhoneCommandResult) | null;
  lang?: 'es' | 'en';
}

function setup(options: RenderOptions) {
  const store = options.store ?? createStore(memoryBackend());
  const bus = options.bus ?? createPhoneBus();
  const commands: PhoneCommand[] = [];
  if (options.answer !== null) {
    bus.handle((c) => {
      commands.push(c);
      return options.answer ? options.answer(c) : { ok: true };
    });
    bus.publish({ glasses: 'connected' });
  }
  if (options.lang) store.write('settings', { language: options.lang });
  return { store, bus, commands };
}

/** The whole app (tab bar + routes) at `path`. */
export function renderApp(path: string, options: RenderOptions = {}): Harness {
  const { store, bus, commands } = setup(options);
  const r = render(
    <MemoryRouter initialEntries={[path]}>
      <App store={store} bus={bus} />
      <PathProbe />
    </MemoryRouter>,
  );
  return { ...r, store, bus, commands, location: () => currentPath };
}

/** One screen at `path`, with a probe route for where it navigates. */
export function renderScreen(element: ReactElement, path: string, options: RenderOptions = {}): Harness {
  const { store, bus, commands } = setup(options);
  const route = path.split('?')[0];
  const r = render(
    <MemoryRouter initialEntries={[path]}>
      <PhoneProvider store={store} bus={bus} navigatorLanguage="en-GB">
        <Routes>
          <Route path={route} element={element} />
          <Route path="*" element={<p>elsewhere</p>} />
        </Routes>
        <PathProbe />
      </PhoneProvider>
    </MemoryRouter>,
  );
  return { ...r, store, bus, commands, location: () => currentPath };
}
