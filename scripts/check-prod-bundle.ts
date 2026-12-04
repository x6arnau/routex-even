// Regression guard for the prod bundle without a deployed Worker: builds `--mode prod` with a
// dummy (non-local) VITE_WORKER_URL into .cache/prod-bundle-check/ and runs
// `check-bundle --prod` on it, so dev-only strings (e.g. a local Worker host:port) that would
// break `npm run build:prod` / `npm run pack` are caught by `npm run build`.
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import path from 'node:path';

const outDir = path.resolve('.cache', 'prod-bundle-check');
const env = { ...process.env, VITE_WORKER_URL: 'https://routex-api.prod-bundle-check.invalid' };
const run = (args: string[]): void => {
  const r = spawnSync('npx', args, { stdio: ['ignore', 'ignore', 'inherit'], env, shell: process.platform === 'win32' });
  if (r.status !== 0) {
    console.error(`check-prod-bundle: \`npx ${args.join(' ')}\` failed`);
    process.exit(r.status ?? 1);
  }
};

run(['vite', 'build', '--mode', 'prod', '--outDir', outDir, '--emptyOutDir', '--logLevel', 'error']);
run(['tsx', 'scripts/check-bundle.ts', '--prod', '--dir', outDir]);
rmSync(outDir, { recursive: true, force: true });
console.log('check-prod-bundle: ok');
