// Slice 7 scenarios: cold restore and lifecycle (navigation-engine §18, hud-design S12 / S1 / S8,
// testing J5–J9). The simulator's localStorage may or may not survive a relaunch, so the runner
// resets it (`reset=1`) and `seedJourney=<id>` writes the saved journey after the reset, before
// boot (src/dev/seed-journey.ts: replayed through the real engine, saved with the real serializer,
// the fake clock started savedAgoS later). Fixture client and mock GPS only.
//
//  resume-onboard   onboard-l5 (on the L5, saved 40 s ago): the boot card (attribution splash,
//                   5 s, as on every cold start), S12 `Retomando ruta...`, then (the mock GPS is
//                   silent underground, RESTORE_WAIT_S = 10 s from boot) S8 with
//                   `Ruta reanudada · comprueba la parada` and `¿Próxima correcta? Clic: sí`;
//                   a click confirms the stop (`resume-check=confirmed`, normal footer).
//  resume-transfer  transfer-diagonal (L3 → L5 at Diagonal, saved 20 s ago): S12 → S9.
//  resume-expired   expired-4h (saved 4 h 01 min ago): discarded, boot card, S1 `Ruta terminada`.
//  resume-corrupt   corrupt (a cut-off write): discarded silently (no console error), boot, S1.
//  lifecycle        transfer-diagonal resumed, then the contextual menu opened and closed: the
//                   simulator sends FOREGROUND_ENTER / FOREGROUND_EXIT for it (verified), which
//                   must save the journey and change neither the state nor the page (no rebuild:
//                   the `gen` stays). The simulator cannot send SYSTEM_EXIT, so `sysExitAfter=5`
//                   makes the dev harness feed one through the app's own event handler (the same
//                   InputMapper path as a host event) 5 s after the menu-close FOREGROUND_EXIT, so
//                   it always lands after the menu checks: saved synchronously, everything stopped.
import { sleep, type Automation } from '../lib/automation';
import type { Scenario, ScenarioContext } from '../run-hud';
import { click } from './happy-path';
import { shot } from './realtime';

const READY = /\[routex\] ready mode=normal/;

function seedQuery(journey: string, extra = ''): string {
  return `scenario=espanya-sagrada&seedJourney=${journey}&mockGps=route&speed=1&seedPlaces=demo&imageHealth=ignore${extra}`;
}

/** No `state=` line and no rebuild (a `screen=` line with another gen) since `from`. */
function assertNoTeardown(sim: Automation, from: number, gen: string, what: string): void {
  for (const e of sim.seen.slice(from)) {
    const m = e.message;
    if (/\[routex\] state=/.test(m)) throw new Error(`${what}: state changed (${m})`);
    const g = m.match(/\[routex\] screen=\S+ gen=(\d+)/);
    if (g && g[1] !== gen) throw new Error(`${what}: page rebuilt (${m})`);
  }
}

async function resumed(sim: Automation, ctx: ScenarioContext, from: string, screen: string): Promise<number> {
  await sim.waitForLog(READY, 60_000);
  await sim.waitForLog(new RegExp(`\\[routex\\] journey found state=${from} `), 10_000);
  // The boot card stays the attribution splash (5 s) with the engine PAUSED underneath.
  const boot = await sim.waitForLog(/\[routex\] screen=system:boot gen=\d+/, 10_000);
  const card = await sim.waitForLog(/\[routex\] screen=system:resuming gen=\d+/, 15_000, boot.entry + 1);
  await shot(sim, ctx, 'resuming', 300);
  const r = await sim.waitForLog(new RegExp(`\\[routex\\] resume from=${from} to=(\\w+) cold=1 fix=([01]) check=([01])`), 30_000, card.entry + 1);
  await sim.waitForLog(new RegExp(`\\[routex\\] screen=${screen}(?::\\S+)? gen=\\d+`), 10_000, r.entry);
  return r.entry;
}

export const resumeOnboard: Scenario = {
  id: 'resume-onboard',
  query: () => seedQuery('onboard-l5'),
  async run(sim, ctx) {
    await sim.waitForLog(/\[routex\] seed journey=onboard-l5 state=ON_BOARD leg=3 savedAgoS=40/, 60_000);
    const from = await resumed(sim, ctx, 'ON_BOARD', 'onBoard');
    await sim.waitForLog(/\[routex\] resume from=ON_BOARD to=ON_BOARD cold=1 fix=0 check=1/, 1_000, from);
    // The P7 banner lasts 4 s: shoot at once.
    await shot(sim, ctx, 'onboard-confirm-stop', 300);
    // Confirm the estimated stop (the click waits out the 350 ms menu tap guard).
    const mark = await click(sim);
    await sim.waitForLog(/\[routex\] resume-check=confirmed/, 10_000, mark);
    await shot(sim, ctx, 'onboard-confirmed', 1_200);
  },
};

export const resumeTransfer: Scenario = {
  id: 'resume-transfer',
  query: () => seedQuery('transfer-diagonal'),
  async run(sim, ctx) {
    await sim.waitForLog(/\[routex\] seed journey=transfer-diagonal state=TRANSFER leg=3 savedAgoS=20/, 60_000);
    const from = await resumed(sim, ctx, 'TRANSFER', 'transfer');
    await sim.waitForLog(/\[routex\] resume from=TRANSFER to=TRANSFER cold=1 fix=0 check=0/, 1_000, from);
    // The L5 poll at Diagonal restarts with the reconciled state.
    await sim.waitForLog(/\[routex\] realtime fetch key=3:\S+:L5 n=\d+/, 10_000, from);
    await shot(sim, ctx, 'transfer-resumed', 300);
  },
};

export const resumeExpired: Scenario = {
  id: 'resume-expired',
  query: () => seedQuery('expired-4h'),
  async run(sim, ctx) {
    await sim.waitForLog(/\[routex\] seed journey=expired-4h state=ON_BOARD/, 60_000);
    await sim.waitForLog(/\[routex\] journey discarded reason=expired detail=age ageMin=241/, 10_000);
    await sim.waitForLog(READY, 60_000);
    await sim.waitForLog(/\[routex\] screen=system:boot gen=\d+/, 10_000);
    await shot(sim, ctx, 'boot');
    const mark = await click(sim);
    await sim.waitForLog(/\[routex\] home-note=ended/, 10_000, mark);
    await sim.waitForLog(/\[routex\] screen=home gen=\d+/, 10_000, mark);
    await shot(sim, ctx, 'home-route-ended');
    if (sim.seen.some((e) => /\[routex\] (state=PAUSED|resume from=)/.test(e.message))) throw new Error('an expired journey was resumed');
  },
};

export const resumeCorrupt: Scenario = {
  id: 'resume-corrupt',
  query: () => seedQuery('corrupt'),
  async run(sim, ctx) {
    await sim.waitForLog(/\[routex\] seed journey=corrupt raw=1/, 60_000);
    await sim.waitForLog(/\[routex\] journey discarded reason=corrupt detail=json/, 10_000);
    await sim.waitForLog(READY, 60_000);
    await sim.waitForLog(/\[routex\] screen=system:boot gen=\d+/, 10_000);
    const mark = await click(sim);
    await sim.waitForLog(/\[routex\] screen=home gen=\d+/, 10_000, mark);
    await shot(sim, ctx, 'home');
    if (sim.seen.some((e) => /\[routex\] (home-note=ended|state=PAUSED)/.test(e.message))) throw new Error('a corrupt journey left a trace');
    if (sim.seen.some((e) => e.level !== 'log' && /\[routex\]/.test(e.message))) throw new Error('a corrupt journey produced a warning');
  },
};

export const lifecycle: Scenario = {
  id: 'lifecycle',
  query: () => seedQuery('transfer-diagonal', '&sysExitAfter=5'),
  async run(sim, ctx) {
    const from = await resumed(sim, ctx, 'TRANSFER', 'transfer');
    await sleep(800);
    await sim.poll();
    const screens = sim.seen.slice(from).map((e) => e.message.match(/\[routex\] screen=transfer\S* gen=(\d+)/)).filter((m): m is RegExpMatchArray => !!m);
    const gen = screens[screens.length - 1][1];
    // Open the contextual menu, then close it without picking: FOREGROUND_ENTER / FOREGROUND_EXIT.
    const mark = sim.mark();
    await sim.input('context_menu');
    await sim.waitForLog(/\[routex\] lifecycle hint=foregroundEnter awayS=\d+ rearm=0/, 10_000, mark);
    await shot(sim, ctx, 'menu-open', 500);
    await sim.input('context_menu');
    await sim.waitForLog(/\[routex\] lifecycle hint=foregroundExit saved=1/, 10_000, mark);
    await sim.waitForLog(/\[routex\] dev sysExit armed inS=5/, 5_000, mark);
    await sim.waitForLog(/\[routex\] journey saved reason=foregroundExit state=TRANSFER leg=3/, 10_000, mark);
    await sleep(1_500);
    await sim.poll();
    assertNoTeardown(sim, mark, gen, 'menu open/close');
    await shot(sim, ctx, 'menu-closed', 0);
    // SYSTEM_EXIT (injected by the dev harness 5 s after the menu closed): synchronous save, then stop.
    const exit = await sim.waitForLog(/\[routex\] dev inject sysEvent=SYSTEM_EXIT/, 15_000, mark);
    await sim.waitForLog(/\[routex\] journey saved reason=systemExit state=(TRANSFER|WAITING) leg=3/, 5_000, exit.entry);
    await sim.waitForLog(/\[routex\] lifecycle exit=system saved=1/, 5_000, exit.entry);
    await sim.waitForLog(/\[routex\] keep-alive=0/, 5_000, exit.entry);
    // Nothing runs after the exit (ticker, polls stopped).
    const after = sim.mark();
    await sleep(3_000);
    await sim.poll();
    const late = sim.seen.slice(after).filter((e) => /\[routex\] (state=|realtime fetch|journey saved)/.test(e.message));
    if (late.length) throw new Error(`activity after SYSTEM_EXIT: ${late[0].message}`);
  },
};

export const resumeScenarios: Scenario[] = [resumeOnboard, resumeTransfer, resumeExpired, resumeCorrupt, lifecycle];
