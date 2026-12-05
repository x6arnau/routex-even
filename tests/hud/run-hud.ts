// HUD scenario runner: npm run test:hud -- --scenario <id> [--lang es,en] [--keep]
// Starts Vite if needed, launches the simulator with the scenario's URL params, runs the steps
// through the automation API and fails on console errors. Screenshots go to tests/hud/out/<id>/<lang>/, emptied first.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Automation } from './lib/automation';
import { flattenOnBlack } from './lib/png';
import { APP_DIR, ensureVite, launchSimulator, stopProcess } from './lib/sim';
import { scenarios } from './scenarios/index';

export interface ScenarioContext {
  lang: 'es' | 'en';
  outDir: string;
  /** Saves raw + flattened screenshots; returns the raw RGBA buffer. */
  shot(name: string): Promise<Buffer>;
  /** Files the last `shot` wrote (names relative to outDir), or null before the first one. */
  lastShot: { file: string; raw: string } | null;
  /** Saves the phone WebView screenshot (`/api/screenshot/webview`) as `NN-web-<name>.png`. */
  webShot(name: string): Promise<Buffer>;
}

export interface Scenario {
  id: string;
  query(lang: 'es' | 'en'): string;
  /** Console messages that are expected and must not fail the run. */
  allowErrors?: RegExp[];
  run(sim: Automation, ctx: ScenarioContext): Promise<void>;
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function runOne(scenario: Scenario, lang: 'es' | 'en', extraQuery = ''): Promise<boolean> {
  const outDir = path.join(APP_DIR, 'tests', 'hud', 'out', scenario.id, lang);
  // A fresh folder per run: screenshot numbers shift when a scenario changes, and `npm run screens`
  // must never pick up a capture left by an older run.
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  // reset=1: every scenario starts from empty Routex storage. The simulator's WebView profile can
  // keep localStorage between launches (observed in slice 7: a journey saved at SYSTEM_EXIT by one
  // scenario was resumed by the next), so seeds (seedPlaces, seedJourney, preferLift) are applied
  // after the reset, never inherited.
  const { stop } = await launchSimulator(`${scenario.query(lang)}&lang=${lang}&reset=1${extraQuery ? `&${extraQuery}` : ''}`);
  const sim = new Automation();
  let n = 0;
  const ctx: ScenarioContext = {
    lang,
    outDir,
    lastShot: null,
    async shot(name) {
      const raw = await sim.screenshot();
      const file = `${String(++n).padStart(2, '0')}-${name}`;
      writeFileSync(path.join(outDir, `${file}.raw.png`), raw);
      writeFileSync(path.join(outDir, `${file}.png`), flattenOnBlack(raw));
      ctx.lastShot = { file: `${file}.png`, raw: `${file}.raw.png` };
      return raw;
    },
    async webShot(name) {
      const png = await sim.webviewScreenshot();
      writeFileSync(path.join(outDir, `${String(++n).padStart(2, '0')}-web-${name}.png`), png);
      return png;
    },
  };
  try {
    await sim.waitForPing();
    await scenario.run(sim, ctx);
    await sim.poll();
    const errors = sim.errors(scenario.allowErrors);
    writeFileSync(path.join(outDir, 'console.json'), JSON.stringify(sim.seen.map((e) => ({ level: e.level, message: e.message })), null, 2));
    if (errors.length) {
      console.error(`✗ ${scenario.id} [${lang}] console errors:\n${errors.map((e) => `  ${e.level}: ${e.message}`).join('\n')}`);
      return false;
    }
    console.log(`✓ ${scenario.id} [${lang}] (${n} screenshots → ${path.relative(APP_DIR, outDir)})`);
    return true;
  } catch (error) {
    writeFileSync(path.join(outDir, 'console.json'), JSON.stringify(sim.seen.map((e) => ({ level: e.level, message: e.message })), null, 2));
    console.error(`✗ ${scenario.id} [${lang}]: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  } finally {
    stop();
  }
}

/** `all` = every scenario except `smoke` and the README capture (`readme-screens`, run by `npm run screens -- --out`). */
const NOT_IN_ALL = new Set(['smoke', 'readme-screens']);

export function selectScenarios(ids: string[]): Scenario[] {
  if (ids.includes('all')) return Object.values(scenarios).filter((s) => !NOT_IN_ALL.has(s.id));
  return ids.map((id) => {
    const s = scenarios[id];
    if (!s) throw new Error(`unknown scenario ${id}; known: ${Object.keys(scenarios).join(', ')}`);
    return s;
  });
}

/**
 * Runs every scenario × language (starting Vite when needed); true when all passed. `extraQuery`
 * (e.g. `storeShot=1`) is appended to each launch URL.
 */
export async function runScenarios(selected: Scenario[], langs: Array<'es' | 'en'>, extraQuery = ''): Promise<boolean> {
  const vite = await ensureVite();
  let ok = true;
  try {
    for (const s of selected) for (const lang of langs) ok = (await runOne(s, lang, extraQuery)) && ok;
  } finally {
    stopProcess(vite);
  }
  return ok;
}

async function main(): Promise<void> {
  const ids = (arg('scenario') ?? 'all').split(',');
  const langs = (arg('lang') ?? 'en').split(',') as Array<'es' | 'en'>;
  const ok = await runScenarios(selectScenarios(ids), langs);
  process.exit(ok ? 0 : 1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) void main();
