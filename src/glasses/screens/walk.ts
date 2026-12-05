// S4 walk: clock + mode / remaining distance + time, banner card, turn arrow + instr bottom-left,
// heading-up minimap bottom-right (hud-design §9 S4). S4t (text-only) when flags.textOnly.
import { msg, t, type Lang } from '../../i18n';
import { formatClock, lineBadge, scheduledMark } from '../../i18n/format';
import type { HudRenderState, RenderFlags, WalkFamilyView, WalkView } from '../types';
import type { ScreenModule, ScreenVariant } from './common';
import { DEMO, DEMO_ALERTS, madrid } from './demo';
import { instructionText, renderWalkFamily, thenText } from './walk-family';

function cardText(view: WalkView, lang: Lang): string {
  const cards: string[] = [];
  cards.push(view.thenManeuver ? thenText(lang, view.thenManeuver) : instructionText(lang, view.maneuver, view.place));
  cards.push(instructionText(lang, view.maneuver, view.place));
  cards.push(t(lang, 'walk.arrival', { 'hh:mm': { clock: view.eta }, place: view.place }));
  if (view.nextTrain) {
    const nt = view.nextTrain;
    cards.push(
      t(lang, 'walk.nextTrain', { badge: lineBadge(nt.line), station: nt.station, countdown: `${scheduledMark(nt.realtime)}${formatClock(nt.at)}` }),
    );
  }
  return cards[((view.card % cards.length) + cards.length) % cards.length];
}

export function renderWalk(view: WalkView, lang: Lang, flags?: RenderFlags): HudRenderState {
  return renderWalkFamily(view, lang, flags, { main: [], mainColor: 4, card: cardText(view, lang) });
}

// ─────────────────────────── VARIANTS ───────────────────────────

/** Walk from the hotel to the L3 entrance at Espanya (product-spec §7, step 4). */
export function walkBase(): WalkFamilyView {
  return {
    now: madrid(18, 6),
    remainingM: 650,
    remainingS: 8 * 60,
    maneuver: { type: 'turn', direction: 'left', distanceM: 260, street: 'Carrer de la Creu Coberta', stage: 'far' },
    currentStreet: 'Carrer de Tarragona',
    thenManeuver: { type: 'turn', direction: 'right', street: "Plaça d'Espanya" },
    eta: DEMO.arriveAt,
    place: DEMO.place,
    card: 0,
    banner: null,
    headingSource: 'gps',
    gps: { state: 'ok', accuracyM: 8 },
    destination: { relativeDeg: 40, absoluteDeg: 55, distanceM: 3400 },
    minimap: { status: 'ready', png: null },
  };
}

/** Named example view models (gallery, page-budget tests). A function, so production builds drop the data. */
export function VARIANTS(lang: Lang = 'es'): ScreenVariant<WalkView>[] {
  const WALK_BASE = walkBase();

  const walk = (patch: Partial<WalkView>): WalkView => ({ ...WALK_BASE, screen: 'walk', ...patch });
  const near = { ...WALK_BASE.maneuver, distanceM: 45, stage: 'near' as const };

  return [
    { name: 'far', title: 'S4 Walk: far from the turn', view: walk({}) },
    {
      name: 'prepare',
      title: 'S4 Walk: turn in 180 m',
      view: walk({ now: madrid(18, 8), remainingM: 470, remainingS: 6 * 60, maneuver: { ...WALK_BASE.maneuver, distanceM: 180, stage: 'prepare' } }),
    },
    {
      name: 'near',
      title: 'S4 Walk: near the turn (full instruction)',
      view: walk({
        now: madrid(18, 9),
        remainingM: 335,
        remainingS: 4 * 60,
        maneuver: near,
        banner: { msg: msg('man.left', { street: 'C/ de la Creu Coberta' }), color: 4 },
      }),
    },
    {
      name: 'now',
      title: 'S4 Walk: turn now',
      view: walk({ now: madrid(18, 9), remainingM: 300, remainingS: 4 * 60, maneuver: { ...near, distanceM: 10, stage: 'now' } }),
    },
    {
      name: 'card3',
      title: 'S4 Walk: next-train card',
      view: walk({ card: 3, nextTrain: { line: 'L3', station: 'Espanya', at: madrid(18, 15), realtime: false } }),
    },
    {
      name: 'onlyJust',
      title: 'S4 Walk: only just for the train',
      view: walk({ banner: { msg: msg('alert.tight', { n: 6 }), color: 4 } }),
    },
    {
      name: 'offroute',
      title: 'S4 Walk: off route',
      view: walk({
        banner: { msg: msg('walk.offRoute'), color: 4 },
        direct: { relativeDeg: 75, absoluteDeg: 120, distanceM: 360 },
      }),
    },
    {
      name: 'rerouting',
      title: 'S4 Walk: rerouting',
      view: walk({
        banner: { msg: msg('walk.rerouting'), color: 4 },
        direct: { relativeDeg: 60, absoluteDeg: 105, distanceM: 340 },
      }),
    },
    {
      name: 'rerouteFailed',
      title: 'S4 Walk: reroute failed',
      view: walk({
        banner: { msg: msg('walk.rerouteFailed'), color: 4 },
        direct: { relativeDeg: 70, absoluteDeg: 115, distanceM: 350 },
      }),
    },
    {
      name: 'rerouteWait',
      title: 'S4 Walk: menu Reroute too soon',
      view: walk({ banner: { msg: msg('walk.rerouteWait', { n: 4 }), color: 4 } }),
    },
    {
      name: 'turnAround',
      title: 'S4 Walk: turn around',
      view: walk({ banner: { msg: msg('walk.turnAround'), color: 4 }, turnAround: true }),
    },
    {
      name: 'alertBanner',
      title: 'S4 Walk: service alert banner (P2)',
      view: walk({
        alertFlag: true,
        banner: { msg: msg('alert.serviceReroute', { lines: 'L5', header: DEMO_ALERTS.l5NoService[lang] }), color: 4 },
      }),
    },
    {
      name: 'noHeading',
      title: 'S4 Walk: no heading yet (north-up)',
      view: walk({ headingSource: 'none', banner: { msg: msg('walk.startHint'), color: 2 }, departCue: { absoluteDeg: 45, street: 'Carrer de Mallorca' } }),
    },
    {
      name: 'gpsLost',
      title: 'S4 Walk: GPS lost',
      view: walk({
        gps: { state: 'lost', lostForS: 15 },
        banner: { msg: msg('alert.gpsLost', { n: 15 }), color: 2 },
        minimap: { status: 'frozen', png: null },
      }),
    },
    {
      name: 'derived',
      title: 'S4 Walk: turn derived from the route shape',
      view: walk({ maneuver: { type: 'turn', direction: 'slight_right', distanceM: 120, stage: 'prepare', derived: true } }),
    },
    { name: 'noMinimap', title: 'S4 Walk: minimap off', view: walk({ minimap: null }) },
    {
      name: 'text',
      title: 'S4t Walk: text-only mode',
      view: walk({ maneuver: { ...WALK_BASE.maneuver, distanceM: 200, stage: 'prepare' } }),
      flags: { textOnly: true },
    },
  ];
}

export const walkScreen: ScreenModule<WalkView> = { id: 'walk', code: 'S4', render: renderWalk };
