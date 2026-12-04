// Worker test setup (apps/this-day/tests/setup.ts pattern): an in-memory `caches.default`;
// the Worker's own per-isolate memory tier is reset before every test too.
// Entries honour nothing but their own stored expiry (server/lib/cache.ts checks it against
// Date.now(), so fake timers drive TTLs). The store is cleared before every test.
import { beforeEach } from 'vitest';
import { resetMemoryCache } from '../../server/lib/cache';
import { resetRateLimits } from '../../server/lib/rate-limit';
import { resetSnapshotState } from '../../server/lib/snapshot';

const store = new Map<string, Response>();

export const cacheStore = store;

Object.defineProperty(globalThis, 'caches', {
  value: {
    default: {
      async match(request: Request) {
        const hit = store.get(request.url);
        return hit ? hit.clone() : undefined;
      },
      async put(request: Request, response: Response) {
        store.set(request.url, response.clone());
      },
      async delete(request: Request) {
        return store.delete(request.url);
      },
    },
  },
  configurable: true,
});

beforeEach(() => {
  store.clear();
  resetMemoryCache();
  resetRateLimits();
  resetSnapshotState();
});
