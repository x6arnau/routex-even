// HUD scenario runner: npm run test:hud -- --scenario <id> [--lang es,en] [--keep]
// Starts Vite if needed, launches the simulator with the scenario's URL params, runs the steps
// through the automation API and fails on console errors. Screenshots go to tests/hud/out/<id>/.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Automation } from './lib/automation';
import { flattenOnBlack } from './lib/png';
import { APP_DIR, ensureVite, launchSimulator, stopProcess } from './lib/sim';
import { scenarios } from './scenarios/index';

export interface ScenarioContext {
  lang: 'es' | 'en';
  outDir: string;
  /** Saves raw + flattened screenshots; returns the raw RGBA buffer. */
  shot(name: string): Promise<Buffer>;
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

async function runOne(scenario: Scenario, lang: 'es' | 'en'): Promise<boolean> {
  const outDir = path.join(APP_DIR, 'tests', 'hud', 'out', scenario.id, lang);
  mkdirSync(outDir, { recursive: true });
  // reset=1: every scenario starts from empty Routex storage. The simulator's WebView profile can
  // keep localStorage between launches (observed in slice 7: a journey saved at SYSTEM_EXIT by one
  // scenario was resumed by the next), so seeds (seedPlaces, seedJourney, preferLift) are applied
  // after the reset, never inherited.
  const { stop } = await launchSimulator(`${scenario.query(lang)}&lang=${lang}&reset=1`);
  const sim = new Automation();
  let n = 0;
  const ctx: ScenarioContext = {
    lang,
    outDir,
    async shot(name) {
      const raw = await sim.screenshot();
      const file = `${String(++n).padStart(2, '0')}-${name}`;
      writeFileSync(path.join(outDir, `${file}.raw.png`), raw);
      writeFileSync(path.join(outDir, `${file}.png`), flattenOnBlack(raw));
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

async function main(): Promise<void> {
  const ids = (arg('scenario') ?? 'all').split(',');
  const langs = (arg('lang') ?? 'en').split(',') as Array<'es' | 'en'>;
  const selected = ids.includes('all') ? Object.values(scenarios).filter((s) => s.id !== 'smoke') : ids.map((id) => {
    const s = scenarios[id];
    if (!s) throw new Error(`unknown scenario ${id}; known: ${Object.keys(scenarios).join(', ')}`);
    return s;
  });
  const vite = await ensureVite();
  let ok = true;
  try {
    for (const s of selected) for (const lang of langs) ok = (await runOne(s, lang)) && ok;
  } finally {
    stopProcess(vite);
  }
  process.exit(ok ? 0 : 1);
}

void main();
