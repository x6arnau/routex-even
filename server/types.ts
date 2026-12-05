// Worker bindings and Hono context types (architecture §9.1).
import type { CacheStore, KvLike } from './lib/cache';
import type { RequestLog } from './lib/log';

export interface Env {
  /** Secret: .dev.vars locally, `wrangler secret put TMB_APP_ID` in production. */
  TMB_APP_ID?: string;
  /** Secret: .dev.vars locally, `wrangler secret put TMB_APP_KEY` in production. */
  TMB_APP_KEY?: string;
  /** [vars] CORS origin; '*' because the packaged WebView origin is undocumented. */
  ALLOWED_ORIGIN?: string;
  /** [vars] Build label reported by /v1/health ('dev' locally). */
  BUILD?: string;
  /** [vars] Identifies Routex to upstreams (TMB, FGC, FOSSGIS, Photon, Transitous). */
  UPSTREAM_USER_AGENT?: string;
  /** [vars, optional] /v1/walk router chain, comma list (default `valhalla,osrm-foot`). */
  WALK_ROUTERS?: string;
  /** [vars, optional] /v1/plan planner chain, comma list (default `tmb-planner,transitous`). */
  PLAN_PROVIDERS?: string;
  /** Optional KV namespace for the long-lived cache tiers (exits/transfers). Needed when the
   *  Worker is served from *.workers.dev, where the Cache API is a no-op (architecture §9.3). */
  ROUTEX_CACHE?: KvLike;
}

export interface AppEnv {
  Bindings: Env;
  Variables: { log: RequestLog; cache: CacheStore };
}
