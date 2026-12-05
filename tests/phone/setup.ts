// Phone project setup (jsdom): unmount React trees and restore spies between tests.
import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';
import { setGeocoder } from '../../src/data/geocode';

// React 19 act() environment flag for @testing-library/react.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// jsdom has no scrollIntoView / focus options quirks that matter here; matchMedia for components.
if (!window.matchMedia) {
  window.matchMedia = ((query: string) => ({ matches: false, media: query, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false })) as typeof window.matchMedia;
}

afterEach(() => {
  cleanup();
  setGeocoder(null);
  vi.restoreAllMocks();
  vi.useRealTimers();
});
