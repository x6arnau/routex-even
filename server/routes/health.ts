// GET /v1/health (api-contract §8.3): no upstream calls, never cached.
import type { Hono } from 'hono';
import { API_VERSION, type HealthResponse } from '../../shared/types';
import { envelopeResponse } from '../lib/envelope';
import { limit, route } from '../lib/middleware';
import type { AppEnv } from '../types';

export function registerHealth(app: Hono<AppEnv>): void {
  app.get('/health', route('/v1/health'), limit('default'), (c) => {
    const body: HealthResponse = {
      data: { ok: true, api: API_VERSION, build: c.env?.BUILD || 'dev' },
      source: 'worker',
      fetchedAt: Date.now(),
    };
    return envelopeResponse(body, 'BYPASS', 'no-store');
  });
}
