// Fails when dist/ contains dev-only code or secrets. Run after `vite build`.
// --prod also rejects a local Worker URL baked into the bundle. --dir <path> checks another
// build folder (used by scripts/check-prod-bundle.ts).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const dirArg = process.argv.indexOf('--dir');
const dist = path.resolve(dirArg >= 0 && process.argv[dirArg + 1] ? process.argv[dirArg + 1] : 'dist');
const prod = process.argv.includes('--prod');
const banned: Array<[RegExp, string]> = [
  [/__ROUTEX_DEV_ONLY__/, 'dev-only module (src/dev) reached the bundle'],
  [/app_key=/i, 'TMB app_key query string'],
  [/TMB_APP_(ID|KEY)/, 'TMB secret name'],
];
if (prod) banned.push([/(127\.0\.0\.1|localhost):3001/, 'local Worker URL in a prod bundle']);

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}

let failed = false;
for (const file of walk(dist).filter((f) => /\.(js|html|css|json|map)$/.test(f))) {
  const text = readFileSync(file, 'utf8');
  for (const [re, why] of banned) {
    if (re.test(text)) {
      console.error(`check-bundle: ${path.relative(dist, file)}: ${why}`);
      failed = true;
    }
  }
}
if (failed) process.exit(1);
console.log('check-bundle: ok');
