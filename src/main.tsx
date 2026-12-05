// Entry: mounts the phone UI (React, hash-routed) and side-effect-imports the glasses runtime,
// which never depends on React (architecture §2). The phone geocoder uses ICGC directly and the
// Worker's /geocode/poi when a Worker is configured. Dev builds first run the phone dev hooks
// (src/dev/phone-dev.ts: saved dev-panel params, fixture geocoder, `phoneRoute=`, `phoneScript=`).
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { HashRouter } from 'react-router';
import App from './App';
import './app.css';
import { workerConfig } from './config';
import { createGeocoder, setGeocoderFactory } from './data/geocode';
import { createIcgcGeocoder } from './data/geocode-icgc';
import { createWorkerProviders } from './data/worker-client';
import './glasses-main';
import { systemClock } from './runtime/clock';
import { appStore } from './store/app-store';
import { phoneBus } from './store/phone-bus';

setGeocoderFactory(() =>
  createGeocoder({
    icgc: createIcgcGeocoder(),
    ...(workerConfig.apiBase ? { poi: createWorkerProviders({ apiBase: workerConfig.apiBase, now: () => systemClock.now() }).poi } : {}),
  }),
);

async function mount(): Promise<void> {
  const store = appStore();
  if (import.meta.env.DEV) {
    const { setupPhoneDev } = await import('./dev/phone-dev');
    await setupPhoneDev(store);
  }
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <HashRouter>
        <App store={store} bus={phoneBus} />
      </HashRouter>
    </StrictMode>,
  );
}

void mount();
