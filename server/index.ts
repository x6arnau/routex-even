// Routex Worker (architecture §9, api-contract): Hono app, every route under /v1.
// GET + OPTIONS only; unknown paths → 404 NOT_FOUND; errors → ApiError envelopes.
import { Hono } from 'hono';
import { errorResponse } from './lib/envelope';
import { HttpError, notFound } from './lib/errors';
import { requestContext } from './lib/middleware';
import { registerAlerts } from './routes/alerts';
import { registerGeocode } from './routes/geocode';
import { registerHealth } from './routes/health';
import { registerPlan } from './routes/plan';
import { registerRealtime } from './routes/realtime';
import { registerStations } from './routes/stations';
import { registerWalk } from './routes/walk';
import type { AppEnv } from './types';

const v1 = new Hono<AppEnv>();
registerHealth(v1);
registerPlan(v1);
registerRealtime(v1);
registerStations(v1);
registerWalk(v1);
registerGeocode(v1);
registerAlerts(v1);

const app = new Hono<AppEnv>();
app.use('*', requestContext);
app.route('/v1', v1);

app.notFound(() => errorResponse(notFound('Unknown path.')));
app.onError((error, c) => {
  if (error instanceof HttpError) return errorResponse(error);
  c.get('log')?.note('internal-error');
  return errorResponse(new HttpError(500, 'INTERNAL', 'Internal error.'));
});

export default app;
