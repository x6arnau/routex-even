// Slice 8 scenarios: the phone UI in the simulator's WebView, together with the HUD it drives.
// The automation API has no WebView input, so `phoneScript=<id>` (src/dev/phone-script.ts) uses
// the phone screens through the DOM and logs `[routex] phone shot=<name>` whenever the phone shows
// something worth a /api/screenshot/webview capture (it then holds still for 1.8 s).
//
//  phone-search    search "sagrada familia" (fixture geocoder: recorded ICGC + Photon answers;
//                  a partial "sagr" typed first is debounced away: exactly one search request) →
//                  results → pick the basilica → the HUD plans (S3 options) and the phone shows
//                  the route preview → "Start on glasses" → the HUD starts the walk (S4) and the
//                  phone shows the active route.
//  phone-places    Home, Work and a favourite saved through the Places picker (no seed): each
//                  write sends `placesChanged`; then S1 → Saved places on the glasses lists them (S2).
//  phone-settings  language switched to the other one (the HUD re-renders S1 in it at once),
//                  lift preference and compass opt-in on; the page reloads without `reset`/`lang`
//                  and the settings (UI and HUD language) persist.
//  phone-licences  the Licences screen, top and bottom (all 9 providers).
import { PNG } from 'pngjs';
import { sleep, type Automation } from '../lib/automation';
import type { Scenario, ScenarioContext } from '../run-hud';
import { click } from './happy-path';
import { shot } from './realtime';

const READY = /\[routex\] ready mode=normal lang=(es|en)/;

function assertNotBlank(png: Buffer, name: string): void {
  const img = PNG.sync.read(png);
  const step = img.width * 4;
  const first = img.data.readUInt32BE(0);
  let differs = 0;
  for (let y = 0; y < img.height; y += 7) for (let x = 0; x < img.width; x += 7) if (img.data.readUInt32BE(y * step + x * 4) !== first) differs++;
  if (img.width < 200 || img.height < 200 || differs < 50) throw new Error(`webview ${name} looks blank (${img.width}x${img.height}, ${differs} differing samples)`);
}

/** Waits for the phone script to show `name`, then captures the WebView. Returns the log index. */
async function phoneShot(sim: Automation, ctx: ScenarioContext, name: string, from = 0, timeoutMs = 30_000): Promise<number> {
  let hit;
  try {
    hit = await sim.waitForLog(new RegExp(`\\[routex\\] phone shot=${name}$`), timeoutMs, from);
  } catch (error) {
    const failed = sim.seen.find((e) => /phone script=\S+ failed/.test(e.message));
    throw new Error(failed ? failed.message : error instanceof Error ? error.message : String(error));
  }
  await sleep(350);
  assertNotBlank(await ctx.webShot(name), name);
  return hit.entry;
}

async function frame(sim: Automation, screen: RegExp, from: number, timeoutMs = 15_000): Promise<number> {
  const s = await sim.waitForLog(screen, timeoutMs, from);
  const f = await sim.waitForLog(/\[routex\] frame-complete gen=\d+/, 10_000, s.entry);
  return f.entry;
}

/** The screen id of the last `screen=` log (after a fresh poll). */
async function lastScreen(sim: Automation): Promise<string | null> {
  await sleep(300);
  await sim.poll();
  for (let i = sim.seen.length - 1; i >= 0; i--) {
    const m = sim.seen[i].message.match(/\[routex\] screen=([A-Za-z]+(?::[A-Za-z]+)?)/);
    if (m) return m[1].startsWith('system:') ? m[1] : m[1].split(':')[0];
  }
  return null;
}

function count(sim: Automation, re: RegExp, from = 0): number {
  return sim.seen.slice(from).filter((e) => re.test(e.message)).length;
}


/**
 * Runs without fixtures use the Worker client, and the HUD runner starts no Worker: since slice 10
 * S1 polls /v1/alerts for its metro status, which the Vite proxy answers 502. Expected here.
 */
export const NO_WORKER_ALERTS = [/\[fetch\] 502 Bad Gateway \/v1\/alerts\?/];

export const phoneSearch: Scenario = {
  id: 'phone-search',
  query: () => 'scenario=espanya-sagrada&mockGps=route&speed=1&imageHealth=ignore&phoneScript=search',
  async run(sim, ctx) {
    await sim.waitForLog(READY, 60_000);
    let at = await phoneShot(sim, ctx, 'search-empty');
    at = await phoneShot(sim, ctx, 'search', at);
    // Debounce: the partial query never left; one search, 3+ results from both fixture sources.
    if (count(sim, /\[routex\] search seq=\d+ n=\d+/) !== 1) throw new Error('expected exactly one search request (debounce)');
    const n = await sim.waitForLog(/\[routex\] phone results n=(\d+)/, 5_000);
    if (Number(n[1]) < 3) throw new Error(`too few results (${n[1]})`);
    const plan = await sim.waitForLog(/\[routex\] phone cmd=plan ok=1/, 15_000, at);
    await sim.waitForLog(/\[routex\] state=READY/, 15_000, plan.entry - 5);
    at = await frame(sim, /\[routex\] screen=routeOptions:options gen=\d+/, plan.entry - 5);
    await shot(sim, ctx, 'S3-options', 300);
    at = await phoneShot(sim, ctx, 'route-preview', plan.entry);
    const choose = await sim.waitForLog(/\[routex\] phone cmd=choose ok=1/, 15_000, at);
    await sim.waitForLog(/\[routex\] state=(WALK|AT_STATION)/, 10_000, choose.entry - 20);
    await frame(sim, /\[routex\] screen=(walk|approach)(:\S+)? gen=\d+/, choose.entry - 20);
    await shot(sim, ctx, 'S4-walk', 400);
    await phoneShot(sim, ctx, 'route-active', choose.entry);
    await sim.waitForLog(/\[routex\] phone script=search done/, 15_000);
  },
};

export const phonePlaces: Scenario = {
  id: 'phone-places',
  query: () => 'speed=1&mockGps=static&geocode=fixtures&phoneScript=places',
  allowErrors: NO_WORKER_ALERTS,
  async run(sim, ctx) {
    await sim.waitForLog(READY, 60_000);
    let at = await phoneShot(sim, ctx, 'places-empty');
    await sim.waitForLog(/\[routex\] phone places home=1 work=1 fav=1/, 60_000, at);
    if (count(sim, /\[routex\] phone cmd=placesChanged ok=1/) < 3) throw new Error('placesChanged not sent for every write');
    at = await phoneShot(sim, ctx, 'places', at);
    // Glasses: boot (or first run, if the splash timed out before the first save) → S1 → S2 saved.
    // The boot card may have left by itself (5 s): act on the screen actually shown.
    let mark = sim.mark();
    for (let i = 0; i < 3; i++) {
      const shown = await lastScreen(sim);
      if (shown === 'home') break;
      mark = await click(sim);
      await sim.waitForLog(/\[routex\] screen=(home|system:firstRun)(?::\S+)? gen=\d+/, 8_000, mark);
    }
    await sim.waitForLog(/\[routex\] frame-complete gen=\d+/, 10_000, Math.max(0, mark - 1));
    await shot(sim, ctx, 'S1', 300);
    mark = await click(sim); // S1 item 0: Saved places
    await frame(sim, /\[routex\] screen=destinations(?::\S+)? gen=\d+/, mark);
    await shot(sim, ctx, 'S2-saved', 300);
    await sim.waitForLog(/\[routex\] phone script=places done/, 10_000);
  },
};

export const phoneSettings: Scenario = {
  id: 'phone-settings',
  query: () => 'speed=1&seedPlaces=demo&phoneScript=settings',
  allowErrors: NO_WORKER_ALERTS,
  async run(sim, ctx) {
    const ready = await sim.waitForLog(READY, 60_000);
    const other = ready[1] === 'es' ? 'en' : 'es';
    let mark = await click(sim);
    await frame(sim, /\[routex\] screen=home(?::\S+)? gen=\d+/, mark);
    await shot(sim, ctx, `S1-${ready[1]}`, 300);
    let at = await phoneShot(sim, ctx, 'settings-before', 0);
    const set = await sim.waitForLog(/\[routex\] phone settings lang=(\w+) lift=(\d) compass=(\d)/, 20_000, at);
    if (set[1] !== other || set[2] !== '1' || set[3] !== '1') throw new Error(`settings not applied: ${set[0]}`);
    // The HUD switched language at once (no relaunch) and re-rendered S1.
    const lang = await sim.waitForLog(new RegExp(`\\[routex\\] lang=${other}`), 10_000, at);
    await sim.waitForLog(/\[routex\] frame-complete gen=\d+/, 10_000, lang.entry);
    await shot(sim, ctx, `S1-${other}`, 400);
    await sim.waitForLog(/\[routex\] compass=(on|unavailable)/, 10_000, at);
    at = await phoneShot(sim, ctx, 'settings', at);
    // Reload without reset / lang: storage keeps the settings.
    const reload = await sim.waitForLog(/\[routex\] phone reload/, 10_000, at);
    const again = await sim.waitForLog(READY, 60_000, reload.entry + 1);
    if (again[1] !== other) throw new Error(`HUD language after reload is ${again[1]}, expected ${other}`);
    const verify = await sim.waitForLog(/\[routex\] phone verify lang=(\w+) lift=(\d) compass=(\d) ui=(\w+),(\d),(\d)/, 30_000, again.entry);
    if (verify[1] !== other || verify[2] !== '1' || verify[3] !== '1' || verify[4] !== other || verify[5] !== '1' || verify[6] !== '1') throw new Error(`settings lost on reload: ${verify[0]}`);
    await phoneShot(sim, ctx, 'settings-reloaded', verify.entry);
    mark = await click(sim);
    await frame(sim, /\[routex\] screen=home(?::\S+)? gen=\d+/, mark);
    await shot(sim, ctx, `S1-reloaded-${other}`, 300);
  },
};

export const phoneLicences: Scenario = {
  id: 'phone-licences',
  query: () => 'speed=0&seedPlaces=demo&phoneScript=licences',
  allowErrors: NO_WORKER_ALERTS,
  async run(sim, ctx) {
    await sim.waitForLog(READY, 60_000);
    const at = await phoneShot(sim, ctx, 'licences');
    const n = await sim.waitForLog(/\[routex\] phone licences entries=(\d+)/, 10_000, at);
    if (Number(n[1]) !== 10) throw new Error(`expected 10 licence entries, got ${n[1]}`);
    await phoneShot(sim, ctx, 'licences-end', at);
    await sim.waitForLog(/\[routex\] phone script=licences done/, 10_000);
  },
};

export const phoneScenarios: Scenario[] = [phoneSearch, phonePlaces, phoneSettings, phoneLicences];
