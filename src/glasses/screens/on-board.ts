// S8 on board: next stop, stops remaining + progress bar, get-off alert (P1, bordered banner),
// assumed boarding (hud-design §9 S8). Text only.
import { msg, stopsText, t, type Lang } from '../../i18n';
import { formatClock, lineBadge } from '../../i18n/format';
import type { BannerView, HudRenderState, OnBoardView } from '../types';
import type { ScreenModule, ScreenVariant } from './common';
import { DEMO, madrid } from './demo';
import { exitKindText } from './approach';
import { renderTransit } from './transit';

const MAX_CELLS = 20;

/** `━━━━━━━○──────`: 2 cells per stop gap (≤ 20 cells), `○` at the train's position. */
export function progressBar(stops: number, position: number): string {
  const gaps = Math.max(1, stops - 1);
  const cells = Math.min(MAX_CELLS, gaps * 2 + 1);
  const ratio = Math.min(1, Math.max(0, position / gaps));
  const at = Math.round(ratio * (cells - 1));
  return `${'━'.repeat(at)}○${'─'.repeat(cells - 1 - at)}`;
}

function getOffBanner(view: OnBoardView): BannerView | null {
  if (view.getOff === 'here') return { msg: msg('alert.getOffHere', { stop: view.alightStop }), color: 4, bordered: true };
  if (view.getOff === 'next') {
    return view.thenChange
      ? { msg: msg('alert.getOffNextTransfer', { badge: lineBadge(view.thenChange) }), color: 4, bordered: true }
      : { msg: msg('alert.getOffNext', { stop: view.alightStop }), color: 4, bordered: true };
  }
  return null;
}

function detailCard(view: OnBoardView, lang: Lang, mark: string): string[] {
  const getOffAt = t(lang, 'onboard.getOffAt', { stop: view.alightStop, time: `${mark}${formatClock(view.alightAt)}` });
  const change = view.thenChange ? t(lang, 'onboard.thenChange', { badge: lineBadge(view.thenChange) }) : '';
  const exit = view.exit ? t(lang, 'platform.exitPreview', { exit: view.exit.name, kind: exitKindText(lang, view.exit) }) : '';
  // While the get-off alert shows, the change or exit is what matters (mockup: `Luego cambia a [L5]`).
  if (view.getOff) return [change || getOffAt, change ? '' : exit];
  const cards: string[][] = [
    [getOffAt, change || exit],
    [view.remainingStops.join(' · ')],
    [t(lang, 'walk.arrival', { 'hh:mm': `${mark}${formatClock(view.eta)}`, place: view.place })],
  ];
  return cards[((view.card % cards.length) + cards.length) % cards.length];
}

export function renderOnBoard(view: OnBoardView, lang: Lang): HudRenderState {
  const estimated = view.assumed || view.estimated || view.offCheck || view.resumeCheck;
  const mark = estimated ? '~' : '';
  const banner = getOffBanner(view) ?? view.banner;
  const foot = view.offCheck
    ? t(lang, 'onboard.offCheck')
    : view.getOff
      ? t(lang, 'onboard.imOff')
      : view.resumeCheck
        ? t(lang, 'onboard.resumeCheck')
        : view.assumed
        ? t(lang, 'onboard.assumed')
        : t(lang, 'onboard.confirm');
  return renderTransit(
    {
      screen: 'onBoard',
      ...(banner?.bordered ? { variant: 'getOff' } : {}),
      now: view.now,
      lines: [view.line],
      eta: view.eta,
      ...(estimated ? { estimated: true } : {}),
      alertFlag: view.alertFlag,
      banner,
      title: t(lang, 'onboard.next', { stop: view.nextStop }),
      main: [
        view.stopsRemaining > 0
          ? `${mark}${t(lang, 'onboard.remaining', { stops: stopsText(lang, view.stopsRemaining), stop: view.alightStop })}`
          : `→ ${view.alightStop}`,
        progressBar(view.progress.stops, view.progress.position),
      ],
      detail: detailCard(view, lang, mark),
      foot,
    },
    lang,
  );
}

// ─────────────────────────── VARIANTS ───────────────────────────

/** Named example view models (gallery, page-budget tests). A function, so production builds drop the data. */
export function VARIANTS(): ScreenVariant<OnBoardView>[] {
  const L3 = DEMO.l3Stops;

  const BASE: OnBoardView = {
    screen: 'onBoard',
    now: madrid(18, 21),
    eta: DEMO.arriveAt,
    place: DEMO.place,
    banner: null,
    card: 0,
    line: 'L3',
    nextStop: 'Catalunya',
    stopsRemaining: 2,
    alightStop: DEMO.l3.to,
    alightAt: madrid(18, 24),
    progress: { stops: L3.length, position: 4.5 },
    remainingStops: [...L3.slice(5)],
    thenChange: 'L5',
  };

  return [
    {
      name: 'normal',
      title: 'S8 On board',
      view: { ...BASE, now: madrid(18, 19), nextStop: 'Liceu', stopsRemaining: 4, progress: { stops: L3.length, position: 3.4 }, remainingStops: [...L3.slice(4)] },
    },
    {
      name: 'getReady',
      title: 'S8 On board: get ready',
      view: { ...BASE, banner: { msg: msg('alert.getReady', { n: 2 }), color: 3 } },
    },
    {
      name: 'getOff',
      title: 'S8 On board: get off at the next stop (P1)',
      view: { ...BASE, now: madrid(18, 23), nextStop: DEMO.l3.to, stopsRemaining: 1, progress: { stops: L3.length, position: 6.2 }, remainingStops: [DEMO.l3.to], getOff: 'next' },
    },
    {
      name: 'getOffHere',
      title: 'S8 On board: get off here (L5, exit next)',
      view: {
        ...BASE,
        line: 'L5',
        now: madrid(18, 31),
        nextStop: DEMO.l5.to,
        stopsRemaining: 0,
        alightStop: DEMO.l5.to,
        alightAt: madrid(18, 31),
        progress: { stops: DEMO.l5Stops.length, position: 2 },
        remainingStops: [DEMO.l5.to],
        thenChange: undefined,
        exit: { name: 'Marina', kind: 'escalator' },
        getOff: 'here',
      },
    },
    {
      name: 'assumed',
      title: 'S8 On board: boarding assumed (undo banner)',
      view: {
        ...BASE,
        now: madrid(18, 16),
        nextStop: 'Poble Sec',
        stopsRemaining: 7,
        progress: { stops: L3.length, position: 0.3 },
        remainingStops: [...L3.slice(1)],
        assumed: true,
        banner: { msg: msg('alert.assumedBoarding'), color: 4 },
      },
    },
    {
      name: 'resumeCheck',
      title: 'S8 On board: resumed, confirm the stop',
      view: {
        ...BASE,
        line: 'L5',
        now: madrid(18, 27),
        nextStop: 'Verdaguer',
        stopsRemaining: 2,
        alightStop: DEMO.l5.to,
        alightAt: madrid(18, 31),
        progress: { stops: DEMO.l5Stops.length, position: 0.4 },
        remainingStops: [...DEMO.l5Stops.slice(1)],
        thenChange: undefined,
        exit: { name: 'Marina', kind: 'escalator' },
        resumeCheck: true,
        banner: { msg: msg('alert.resumedCheck'), color: 2 },
      },
    },
    {
      name: 'long',
      title: 'S8 On board: long FGC names',
      view: {
        ...BASE,
        line: 'L8',
        nextStop: 'Molí Nou | Ciutat Cooperativa',
        stopsRemaining: 1,
        alightStop: 'Molí Nou | Ciutat Cooperativa',
        alightAt: madrid(18, 40),
        eta: madrid(18, 52),
        place: 'Parc Agrari del Baix Llobregat',
        progress: { stops: 12, position: 10.1 },
        remainingStops: ['Sant Boi', 'Molí Nou | Ciutat Cooperativa'],
        thenChange: undefined,
        exit: { name: 'NE', kind: 'mixed' },
        estimated: true,
      },
    },
  ];
}

export const onBoardScreen: ScreenModule<OnBoardView> = { id: 'onBoard', code: 'S8', render: renderOnBoard };
