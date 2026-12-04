// S6 approach: walk-family page within ~300 m of the entrance: which entrance, live arrivals,
// the "only just / run / missed" banner (hud-design §9 S6).
import { getTextWidth } from '@evenrealities/pretext';
import { msg, t, type Lang } from '../../i18n';
import { formatArrival, lineBadge, minutesUntil } from '../../i18n/format';
import type { ApproachView, BannerView, ExitView, HudRenderState, RenderFlags } from '../types';
import { LAYOUT_WALK, textBox } from '../layouts';
import type { ScreenModule, ScreenVariant } from './common';
import { DEMO, madrid } from './demo';
import { walkBase } from './walk';
import { instructionText, renderWalkFamily, thenText } from './walk-family';

export function exitKindText(lang: Lang, exit: ExitView): string {
  if (exit.kind === 'elevator' || exit.accessible) return t(lang, 'exitKind.elevator');
  return t(lang, exit.kind === 'stairs' ? 'exitKind.stairs' : exit.kind === 'escalator' ? 'exitKind.escalator' : 'exitKind.mixed');
}

/** `3min · 7min · 12min`, `~` per scheduled (or stale) value. */
export function arrivalsText(lang: Lang, now: number, arrivals: ApproachView['arrivals'], stale?: boolean, max = 3): string {
  return arrivals
    .filter((a) => a.at >= now - 30_000)
    .slice(0, max)
    .map((a) => formatArrival(a.at, now, a.realtime && !stale, lang))
    .join(' · ');
}

/** P3 banner from the departure status (when the alert queue gave nothing higher). */
export function statusBanner(view: { status: ApproachView['status']; arrivals: ApproachView['arrivals']; now: number; nextAt?: number }, badge?: string): BannerView | null {
  const first = view.arrivals[0];
  const n = first ? Math.max(1, minutesUntil(first.at, view.now)) : 0;
  switch (view.status) {
    case 'only_just':
      return { msg: badge ? msg('alert.tightLine', { badge, n }) : msg('alert.tight', { n }), color: 4 };
    case 'run':
      return { msg: badge ? msg('alert.runLine', { badge, n }) : msg('alert.run', { n }), color: 4 };
    case 'missed':
      return view.nextAt === undefined ? null : { msg: msg('alert.missed', { 'hh:mm': { clock: view.nextAt } }), color: 4 };
    default:
      return null;
  }
}

function cardText(view: ApproachView, lang: Lang): string {
  const cards: string[] = [];
  if (view.nearEntrance) cards.push(t(lang, 'approach.inside'));
  else if (view.entrance) cards.push(t(lang, 'approach.enterVia', { entrance: view.entrance.name, kind: exitKindText(lang, view.entrance) }));
  else cards.push(view.station);
  cards.push(view.thenManeuver ? thenText(lang, view.thenManeuver) : instructionText(lang, view.maneuver, view.place));
  cards.push(instructionText(lang, view.maneuver, view.place));
  cards.push(t(lang, 'walk.arrival', { 'hh:mm': { clock: view.eta }, place: view.place }));
  return cards[((view.card % cards.length) + cards.length) % cards.length];
}

const INSTR_PX = textBox(LAYOUT_WALK, 'instr').px;

/** `Entrada Rambla`; the bare name when the prefixed form does not fit the 188 px `instr`. */
function entranceLine(lang: Lang, view: ApproachView, wide: boolean): string {
  if (!view.entrance) return view.station;
  const full = t(lang, 'approach.entrance', { name: view.entrance.name });
  return wide || getTextWidth(full) <= INSTR_PX ? full : view.entrance.name;
}

export function renderApproach(view: ApproachView, lang: Lang, flags?: RenderFlags): HudRenderState {
  const banner = view.banner ?? statusBanner(view);
  const withBanner: ApproachView = { ...view, banner };
  return renderWalkFamily(withBanner, lang, flags, {
    main: [`${lineBadge(view.line)} → ${view.headsign}`, arrivalsText(lang, view.now, view.arrivals, view.stale)],
    mainColor: view.stale ? 2 : 4,
    card: cardText(view, lang),
    instrSecond: entranceLine(lang, view, flags?.textOnly === true),
  });
}

// ─────────────────────────── VARIANTS ───────────────────────────

/** Named example view models (gallery, page-budget tests). A function, so production builds drop the data. */
export function VARIANTS(): ScreenVariant<ApproachView>[] {
  const NOW = madrid(18, 10);

  const BASE: ApproachView = {
    ...walkBase(),
    screen: 'approach',
    now: NOW,
    remainingM: 150,
    remainingS: 2 * 60,
    maneuver: { type: 'enter_station', distanceM: 150, street: "Pl. d'Espanya", stage: 'prepare' },
    thenManeuver: undefined,
    currentStreet: "Plaça d'Espanya",
    station: DEMO.l3.from,
    line: DEMO.l3.line,
    headsign: DEMO.l3.headsign,
    arrivals: [
      { at: madrid(18, 15, 10), realtime: true },
      { at: madrid(18, 19, 30), realtime: true },
      { at: madrid(18, 24, 40), realtime: true },
    ],
    status: 'ok',
    entrance: { name: "Pl. d'Espanya", kind: 'stairs' },
  };

  const approach = (patch: Partial<ApproachView>): ApproachView => ({ ...BASE, ...patch });

  return [
    { name: 'ok', title: 'S6 Approach: entrance and live trains', view: approach({}) },
    {
      name: 'onlyJust',
      title: 'S6 Approach: only just',
      view: approach({ now: madrid(18, 12), status: 'only_just' }),
    },
    {
      name: 'run',
      title: 'S6 Approach: run to make it',
      view: approach({
        now: madrid(18, 13),
        remainingM: 260,
        remainingS: 3 * 60,
        maneuver: { ...BASE.maneuver, distanceM: 260 },
        status: 'run',
      }),
    },
    {
      name: 'missed',
      title: 'S6 Approach: missed, next train',
      view: approach({ now: madrid(18, 14, 40), status: 'missed', nextAt: madrid(18, 19, 30) }),
    },
    {
      name: 'inside',
      title: 'S6 Approach: at the entrance',
      view: approach({
        remainingM: 40,
        remainingS: 30,
        maneuver: { type: 'enter_station', distanceM: 40, street: "Pl. d'Espanya", stage: 'near' },
        nearEntrance: true,
        entrance: { name: 'Reina Maria Cristina', kind: 'escalator', accessible: true },
      }),
    },
    {
      name: 'scheduled',
      title: 'S6 Approach: scheduled times (no live data)',
      view: approach({
        line: 'L9S',
        headsign: 'Aeroport T1',
        station: 'Collblanc',
        arrivals: BASE.arrivals.map((a) => ({ ...a, realtime: false })),
      }),
    },
    {
      name: 'stale',
      title: 'S6 Approach: stale real-time',
      view: approach({ stale: true, banner: { msg: msg('alert.offline'), color: 2 } }),
    },
    {
      name: 'text',
      title: 'S4t Approach: text-only mode',
      view: approach({}),
      flags: { textOnly: true },
    },
  ];
}

export const approachScreen: ScreenModule<ApproachView> = { id: 'approach', code: 'S6', render: renderApproach };
