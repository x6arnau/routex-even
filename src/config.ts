// Client configuration (architecture §10.1; birdie src/config.ts pattern).
// - Dev (`npm run dev`, simulator or QR sideload): same-origin '/v1', proxied by Vite to the
//   local Worker on 127.0.0.1:3001, so the phone only needs the LAN dev-server address.
// - Production: `${VITE_WORKER_URL}/v1`. `vite build --mode prod` refuses a missing or local
//   URL (vite.config.ts); this module refuses a local URL again at runtime.
// Nothing secret lives here: the Worker holds the TMB keys.

const LOCAL_URL_RE = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::|\/|$)/i;

export function isLocalWorkerUrl(url: string): boolean {
  return LOCAL_URL_RE.test(url);
}

export interface WorkerConfig {
  /** Base for API paths, without a trailing slash: '/v1' in dev, 'https://…/v1' in production. */
  apiBase: string | null;
  /** Human label for logs and the phone Settings screen. */
  label: string;
}

/** Dev: same-origin '/v1' through the Vite proxy. The label carries no host:port on purpose:
 *  `check-bundle --prod` rejects any local Worker address in a prod bundle. */
export const DEV_WORKER_CONFIG: WorkerConfig = { apiBase: '/v1', label: 'local dev proxy (/v1 via Vite)' };

export function resolveWorkerConfig(env: { DEV: boolean; MODE: string; VITE_WORKER_URL?: string }): WorkerConfig {
  if (env.DEV) return DEV_WORKER_CONFIG;
  const url = (env.VITE_WORKER_URL ?? '').trim().replace(/\/+$/, '');
  if (!url) return { apiBase: null, label: 'not configured (VITE_WORKER_URL missing)' };
  if (env.MODE === 'prod' && isLocalWorkerUrl(url)) {
    throw new Error('[routex] Refusing a local VITE_WORKER_URL in a prod build. Set the deployed Worker URL in .env.prod.');
  }
  return { apiBase: `${url}/v1`, label: url };
}

// `import.meta.env.DEV` is read inline (not only through the env parameter) so Vite folds it to
// a constant and drops the dev branch from non-dev bundles.
export const workerConfig: WorkerConfig = import.meta.env.DEV
  ? DEV_WORKER_CONFIG
  : resolveWorkerConfig({
      DEV: false,
      MODE: import.meta.env.MODE,
      VITE_WORKER_URL: import.meta.env.VITE_WORKER_URL as string | undefined,
    });
