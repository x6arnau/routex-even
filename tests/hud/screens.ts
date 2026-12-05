// npm run screens [-- --lang en,es] [--out docs/screenshots] [--flatten]
//
// Without --out: the full screen gallery (every screen × variant, plus the menu) into
// tests/hud/out/gallery/<lang>/, for review.
// With --out: the README set (tests/hud/readme-screens.ts), in English and Spanish (the README
// links both, so --out needs both languages). Runs the `readme-screens` gallery scenario and the
// phone scenarios that capture the phone shots (with `storeShot=1`: the phone UI as a production
// build shows it), then writes
//   <out>/<lang>/NN-<slug>.png      HUD screens, 576×288 (--flatten: green on black, 8-bit RGB;
//                                    otherwise the simulator's raw RGBA, brightness in alpha)
//   <out>/<lang>/<phone-slug>.png   phone WebView screenshots
//   <out>/manifest.json             rows with EN / ES titles and descriptions, files, screen ids
// File names come from buildManifest only. Every capture is checked and encoded in memory first;
// only then are the old PNGs in <out>/<lang>/ removed and the new set + manifest written, so a
// failed run leaves the previous set untouched.
// `npm run readme:screens` then rewrites the README table from the manifest.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodePng, flattenOnBlack, litPixels, smallestOpaque } from './lib/png';
import { APP_DIR } from './lib/sim';
import { buildManifest, PHONE_SHOTS, README_SCREENS, type ScreensLang, type ScreensManifest } from './readme-screens';
import { runScenarios, selectScenarios } from './run-hud';
import type { ReadmeShot } from './scenarios/gallery';

function arg(name: string): string | undefined {
  const i = process.argv.lastIndexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

/** Version of the installed simulator package (the one test:hud launches), for the manifest. */
export function simulatorVersion(appDir = APP_DIR): string {
  const pkg = path.join(appDir, 'node_modules', '@evenrealities', 'evenhub-simulator', 'package.json');
  const version = (JSON.parse(readFileSync(pkg, 'utf8')) as { version?: unknown }).version;
  if (typeof version !== 'string' || !version) throw new Error(`no version in ${pkg}`);
  return version;
}

/** Phone captures are `NN-web-<shot>.png`; exactly one per shot name in a fresh run folder. */
export function pickPhoneShot(files: readonly string[], shot: string): string {
  const re = new RegExp(`^\\d+-web-${shot.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.png$`);
  const hits = files.filter((f) => re.test(f));
  if (hits.length !== 1) throw new Error(`phone shot ${shot}: ${hits.length} captures (${hits.join(', ') || 'none'}), expected exactly 1`);
  return hits[0];
}

/** Checks the README capture list against the manifest rows (same rows, same order). */
export function checkReadmeShots(shots: readonly ReadmeShot[], manifest: ScreensManifest, lang: string): void {
  if (shots.length !== manifest.screens.length) throw new Error(`${lang}: ${shots.length} shots, expected ${manifest.screens.length}`);
  shots.forEach((shot, i) => {
    const row = README_SCREENS[i];
    if (shot.slug !== row.slug || shot.item !== row.item) throw new Error(`${lang}: shot ${i + 1} is ${shot.slug} (${shot.item}), expected ${row.slug} (${row.item})`);
  });
}

interface OutFile {
  name: string;
  data: Buffer;
}

/** Reads, checks and encodes one language's set. Throws before anything is written. */
function collectLang(lang: ScreensLang, manifest: ScreensManifest, flatten: boolean): OutFile[] {
  const src = path.join(APP_DIR, 'tests', 'hud', 'out', 'readme-screens', lang);
  const shots = JSON.parse(readFileSync(path.join(src, 'readme.json'), 'utf8')) as ReadmeShot[];
  checkReadmeShots(shots, manifest, lang);
  const files: OutFile[] = shots.map((shot, i) => {
    const name = manifest.screens[i].file;
    const raw = readFileSync(path.join(src, shot.raw));
    const png = decodePng(raw);
    if (png.width !== 576 || png.height !== 288) throw new Error(`${lang}/${name}: ${png.width}×${png.height}, expected 576×288`);
    if (litPixels(raw) === 0) throw new Error(`${lang}/${name}: nothing lit`);
    return { name, data: flatten ? flattenOnBlack(raw) : raw };
  });
  PHONE_SHOTS.forEach((p, i) => {
    const from = path.join(APP_DIR, 'tests', 'hud', 'out', p.scenario, lang);
    if (!existsSync(from)) throw new Error(`${lang}: no ${p.scenario} capture folder`);
    const file = pickPhoneShot(readdirSync(from), p.shot);
    files.push({ name: manifest.phone[i].file, data: smallestOpaque(readFileSync(path.join(from, file))) });
  });
  const names = new Set(files.map((f) => f.name));
  if (names.size !== files.length) throw new Error(`${lang}: duplicate output file names`);
  return files;
}

function writeLang(outRoot: string, lang: ScreensLang, files: OutFile[]): void {
  const dir = path.join(outRoot, lang);
  mkdirSync(dir, { recursive: true });
  for (const f of readdirSync(dir)) if (f.endsWith('.png')) rmSync(path.join(dir, f));
  for (const f of files) writeFileSync(path.join(dir, f.name), f.data);
  console.log(`screens: ${files.length} screenshots → ${path.relative(APP_DIR, dir)}`);
}

async function main(): Promise<void> {
  const langs = (arg('lang') ?? 'en,es').split(',') as ScreensLang[];
  const out = arg('out');
  if (!out) {
    process.exit((await runScenarios(selectScenarios(['gallery']), langs)) ? 0 : 1);
  }
  if (!langs.includes('en') || !langs.includes('es')) {
    console.error('screens: --out writes the README set, which links English and Spanish: use --lang en,es');
    process.exit(1);
  }
  const outRoot = path.resolve(APP_DIR, out);
  const manifest = buildManifest(langs, simulatorVersion());
  const phoneScenarios = [...new Set(PHONE_SHOTS.map((p) => p.scenario))];
  const ok =
    (await runScenarios(selectScenarios(['readme-screens']), langs)) &&
    (await runScenarios(selectScenarios(phoneScenarios), langs, 'storeShot=1'));
  if (!ok) {
    console.error('screens: a capture scenario failed; nothing exported');
    process.exit(1);
  }
  const sets = langs.map((lang) => ({ lang, files: collectLang(lang, manifest, process.argv.includes('--flatten')) }));
  for (const { lang, files } of sets) writeLang(outRoot, lang, files);
  writeFileSync(path.join(outRoot, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`screens: manifest → ${path.relative(APP_DIR, path.join(outRoot, 'manifest.json'))}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) void main();
