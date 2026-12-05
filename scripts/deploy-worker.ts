// npm run deploy:worker [-- --check]: deploys the Worker (`wrangler deploy`) after checking that
// the required secrets exist on Cloudflare. `wrangler secret list` returns secret names only,
// never values; this script prints names only. `--check` stops after the check (no deploy).
// The deploy overrides wrangler.toml's `BUILD = "dev"` with `--var BUILD:<app.json version>+<git
// short SHA>` (`+dirty` with uncommitted changes), so /v1/health `data.build` names the build.
// Set a missing secret with `npx wrangler secret put <NAME>` (it prompts for the value).
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

/** Secrets the Worker needs in production (server/types.ts Env). */
export const REQUIRED_SECRETS = ['TMB_APP_ID', 'TMB_APP_KEY'] as const;

/** Names in `wrangler secret list --format json` output (`[{ name, type }]`); null if unparseable. */
export function secretNames(stdout: string): string[] | null {
  const json = stdout.slice(stdout.indexOf('['), stdout.lastIndexOf(']') + 1);
  try {
    const list = JSON.parse(json) as unknown;
    if (!Array.isArray(list)) return null;
    return list.flatMap((s) => (s && typeof s === 'object' && typeof (s as { name?: unknown }).name === 'string' ? [(s as { name: string }).name] : []));
  } catch {
    return null;
  }
}

export function missingSecrets(names: readonly string[]): string[] {
  return REQUIRED_SECRETS.filter((s) => !names.includes(s));
}

/** The Worker `BUILD` label: `0.1.0+abc1234`, `0.1.0+abc1234.dirty`, or `0.1.0` outside git. */
export function buildLabel(version: string, sha: string | null, dirty: boolean): string {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`app.json version ${JSON.stringify(version)} is not x.y.z`);
  if (!sha) return version;
  if (!/^[0-9a-f]{4,40}$/.test(sha)) throw new Error(`unexpected git SHA ${JSON.stringify(sha)}`);
  return `${version}+${sha}${dirty ? '.dirty' : ''}`;
}

function git(args: string[]): string | null {
  const r = spawnSync('git', args, { encoding: 'utf8' });
  return r.status === 0 ? (r.stdout ?? '').trim() : null;
}

function main(): void {
  const shell = process.platform === 'win32';
  const list = spawnSync('npx', ['wrangler', 'secret', 'list', '--format', 'json'], { encoding: 'utf8', shell });
  const names = list.status === 0 ? secretNames(list.stdout ?? '') : null;
  if (!names) {
    console.error(
      'deploy:worker: `wrangler secret list` failed: log in with `npx wrangler login`; on a first deploy, `npx wrangler secret put TMB_APP_ID` creates the Worker. Nothing deployed.',
    );
    process.exit(1);
  }
  const missing = missingSecrets(names);
  if (missing.length) {
    console.error(`deploy:worker: missing Worker secrets: ${missing.join(', ')}. Set each with \`npx wrangler secret put <NAME>\`. Nothing deployed.`);
    process.exit(1);
  }
  console.log(`deploy:worker: secrets present (${REQUIRED_SECRETS.join(', ')})`);
  const version = (JSON.parse(readFileSync('app.json', 'utf8')) as { version: string }).version;
  const sha = git(['rev-parse', '--short', 'HEAD']);
  const build = buildLabel(version, sha, !!sha && !!git(['status', '--porcelain']));
  console.log(`deploy:worker: BUILD=${build} (/v1/health data.build)`);
  if (process.argv.includes('--check')) return;
  const deploy = spawnSync('npx', ['wrangler', 'deploy', '--var', `BUILD:${build}`], { stdio: 'inherit', shell });
  process.exit(deploy.status ?? 1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename ?? '')) main();
