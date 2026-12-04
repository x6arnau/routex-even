// Validates app.json against the Even Hub manifest rules in AGENTS.md and blocks packaging while
// the Worker origin is still the REPLACE_ME placeholder. Run by `npm run build:prod` (and so
// `npm run pack`). With .env.prod present, VITE_WORKER_URL's origin must be whitelisted.
// Usage: npm run check:app-json [-- --file other.json] [-- --allow-placeholder]
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

export interface Manifest {
  package_id?: unknown;
  edition?: unknown;
  name?: unknown;
  version?: unknown;
  min_sdk_version?: unknown;
  min_app_version?: unknown;
  entrypoint?: unknown;
  permissions?: unknown;
  supported_languages?: unknown;
}

const PERMISSIONS = new Set(['network', 'location', 'g2-microphone', 'phone-microphone', 'album', 'camera']);
const LANGS = new Set(['en', 'de', 'fr', 'es', 'it', 'zh', 'ja', 'ko']);
export const PINNED_SDK = '0.0.16';

/** Returns the list of problems (empty = valid). */
export function checkManifest(m: Manifest, opts: { allowPlaceholder?: boolean; workerUrl?: string } = {}): string[] {
  const errors: string[] = [];
  const str = (v: unknown): v is string => typeof v === 'string';
  if (!str(m.package_id) || !/^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*)+$/.test(m.package_id)) errors.push('package_id must be reverse-domain, ≥ 2 segments of lowercase letters/digits starting with a letter');
  if (m.edition !== '202601') errors.push('edition must be "202601"');
  if (!str(m.name) || m.name.length === 0 || m.name.length > 20) errors.push('name must be 1–20 characters');
  else if (/even/i.test(m.name)) errors.push('name must not contain "Even"');
  if (!str(m.version) || !/^\d+\.\d+\.\d+$/.test(m.version)) errors.push('version must be x.y.z (no v prefix, no suffix)');
  if (m.min_sdk_version !== PINNED_SDK) errors.push(`min_sdk_version must be "${PINNED_SDK}" (the pinned SDK)`);
  if (m.min_app_version !== undefined) errors.push('min_app_version must not be set (the CLI derives it)');
  if (!str(m.entrypoint) || !m.entrypoint) errors.push('entrypoint is required');
  if (!Array.isArray(m.supported_languages) || m.supported_languages.length === 0 || !m.supported_languages.every((l) => str(l) && LANGS.has(l))) {
    errors.push(`supported_languages must be a non-empty subset of ${[...LANGS].join(', ')}`);
  }
  if (!Array.isArray(m.permissions)) {
    errors.push('permissions must be an array of objects');
    return errors;
  }
  const seen = new Set<string>();
  for (const [i, p] of (m.permissions as unknown[]).entries()) {
    if (!p || typeof p !== 'object' || Array.isArray(p)) {
      errors.push(`permissions[${i}] must be an object`);
      continue;
    }
    const perm = p as { name?: unknown; desc?: unknown; whitelist?: unknown };
    if (!str(perm.name) || !PERMISSIONS.has(perm.name)) errors.push(`permissions[${i}].name must be one of ${[...PERMISSIONS].join(', ')}`);
    else if (seen.has(perm.name)) errors.push(`permissions[${i}]: duplicate ${perm.name}`);
    else seen.add(perm.name);
    if (!str(perm.desc) || perm.desc.length < 1 || perm.desc.length > 300) errors.push(`permissions[${i}].desc must be 1–300 characters`);
    if (perm.name === 'network') {
      if (!Array.isArray(perm.whitelist) || perm.whitelist.length === 0) errors.push('network permission needs a non-empty whitelist');
      else {
        for (const w of perm.whitelist as unknown[]) {
          if (!str(w)) {
            errors.push('whitelist entries must be strings');
            continue;
          }
          let ok = false;
          try {
            const u = new URL(w);
            ok = u.protocol === 'https:' && `${u.protocol}//${u.host}` === w.toLowerCase() && !w.includes('*');
          } catch {
            ok = false;
          }
          if (!ok) errors.push(`whitelist entry "${w}" must be a full https origin (no path, no wildcard, no trailing slash)`);
          if (/REPLACE_ME/i.test(w)) {
            if (!opts.allowPlaceholder) errors.push(`whitelist entry "${w}" is a placeholder: deploy the Worker and put its origin here`);
          } else if (w !== w.toLowerCase()) errors.push(`whitelist entry "${w}" must be lower case`);
        }
        if (opts.workerUrl) {
          let origin = '';
          try {
            const u = new URL(opts.workerUrl);
            origin = `${u.protocol}//${u.host}`;
          } catch {
            errors.push('VITE_WORKER_URL in .env.prod is not a valid URL');
          }
          if (origin && !(perm.whitelist as unknown[]).includes(origin)) errors.push(`the Worker origin ${origin} (VITE_WORKER_URL) is not in the network whitelist`);
          if (/REPLACE_ME/i.test(opts.workerUrl) && !opts.allowPlaceholder) errors.push('VITE_WORKER_URL in .env.prod is still the placeholder');
        }
      }
    } else if (perm.whitelist !== undefined) errors.push(`permissions[${i}]: only network takes a whitelist`);
  }
  return errors;
}

/** True when wrangler.toml has an uncommented ROUTEX_CACHE KV binding. */
export function hasKvCacheBinding(wranglerToml: string): boolean {
  return wranglerToml.split(/\r?\n/).some((l) => /^\s*binding\s*=\s*["']ROUTEX_CACHE["']/.test(l));
}

/**
 * Non-blocking deploy warnings. Cloudflare's Cache API is a no-op on *.workers.dev, so a
 * *.workers.dev Worker origin without the ROUTEX_CACHE KV binding leaves only the per-isolate
 * memory cache (architecture §9.3): no shared 7 d exits cache, no last-good copies.
 */
export function cacheWarnings(m: Manifest, wranglerToml: string | null): string[] {
  const network = Array.isArray(m.permissions)
    ? (m.permissions as Array<{ name?: unknown; whitelist?: unknown }>).find((p) => p && p.name === 'network')
    : undefined;
  const origins = Array.isArray(network?.whitelist) ? (network.whitelist as unknown[]).filter((w): w is string => typeof w === 'string') : [];
  const workersDev = origins.filter((w) => /\.workers\.dev$/i.test(w));
  if (!workersDev.length || (wranglerToml !== null && hasKvCacheBinding(wranglerToml))) return [];
  return workersDev.map(
    (w) =>
      `${w} is a *.workers.dev origin, where the Workers Cache API is a no-op: serve the Worker from a custom domain (and whitelist it) or bind the ROUTEX_CACHE KV namespace in wrangler.toml (architecture §9.3)`,
  );
}

function readWorkerUrl(file: string): string | undefined {
  if (!existsSync(file)) return undefined;
  const line = readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .find((l) => /^\s*VITE_WORKER_URL\s*=/.test(l));
  return line?.split('=').slice(1).join('=').trim().replace(/^(['"])(.*)\1$/, '$2') || undefined;
}

function main(): void {
  const args = process.argv.slice(2);
  const fileArg = args.indexOf('--file');
  const file = path.resolve(fileArg >= 0 ? args[fileArg + 1] : 'app.json');
  const manifest = JSON.parse(readFileSync(file, 'utf8')) as Manifest;
  const workerUrl = readWorkerUrl(path.resolve('.env.prod'));
  const errors = checkManifest(manifest, { allowPlaceholder: args.includes('--allow-placeholder'), ...(workerUrl ? { workerUrl } : {}) });
  const wranglerFile = path.resolve('wrangler.toml');
  for (const w of cacheWarnings(manifest, existsSync(wranglerFile) ? readFileSync(wranglerFile, 'utf8') : null)) console.warn(`check-app-json: warning: ${w}`);
  if (errors.length) {
    for (const e of errors) console.error(`check-app-json: ${e}`);
    process.exit(1);
  }
  console.log(`check-app-json: ${path.basename(file)} ok`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename ?? '')) main();
