// S9 transfer: change lines inside a station: new line + headsign, its next trains, corridor
// guidance, attribution (hud-design §9 S9). Text only.
import { t, type Lang } from '../../i18n';
import { formatArrival, lineBadge } from '../../i18n/format';
import type { HudRenderState, TransferView } from '../types';
import type { ScreenModule, ScreenVariant } from './common';
import { sourceLine } from './common';
import { DEMO, madrid } from './demo';
import { statusBanner } from './approach';
import { renderTransit } from './transit';

function detailCard(view: TransferView, lang: Lang): string[] {
  const walk = t(lang, 'transfer.walk', { n: view.walkMin });
  const hint = view.hint?.[lang];
  const guidance = hint ? `${hint} ${walk}` : t(lang, 'transfer.follow', { line: view.toLine, n: view.walkMin });
  const source = view.source === 'curated' ? t(lang, 'transfer.sourceCurated') : sourceLine(lang, 'TMB', view.updatedAt);
  const cards: string[][] = [[guidance, source]];
  if (view.indoorSteps?.length) {
    const names = { stairsUp: t(lang, 'transfer.stairsUp'), stairsDown: t(lang, 'transfer.stairsDown'), lift: t(lang, 'transfer.lift') };
    cards.push([view.indoorSteps.map((s) => names[s]).join(' · ')]);
  }
  cards.push([t(lang, 'walk.arrival', { 'hh:mm': { clock: view.eta }, place: view.place })]);
  return cards[((view.card % cards.length) + cards.length) % cards.length];
}

export function renderTransfer(view: TransferView, lang: Lang): HudRenderState {
  const badge = lineBadge(view.toLine);
  const live = (realtime: boolean) => realtime && !view.stale;
  const upcoming = view.arrivals.filter((a) => a.at >= view.now - 30_000);
  const [first, ...rest] = upcoming;
  const banner = view.banner ?? statusBanner(view, badge);
  return renderTransit(
    {
      screen: 'transfer',
      now: view.now,
      lines: [view.fromLine, view.toLine],
      eta: view.eta,
      alertFlag: view.alertFlag,
      banner,
      title: t(lang, 'transfer.change', { badge, headsign: view.headsign }),
      main: first
        ? [
            t(lang, 'transfer.next', { badge, countdown: formatArrival(first.at, view.now, live(first.realtime), lang) }),
            rest.length
              ? t(lang, 'platform.then', { list: rest.slice(0, 2).map((a) => formatArrival(a.at, view.now, live(a.realtime), lang)).join(' · ') })
              : '',
          ]
        : [t(lang, 'platform.scheduled')],
      mainColor: view.stale ? 2 : 4,
      detail: detailCard(view, lang),
      foot: t(lang, view.offCheck ? 'onboard.offCheck' : 'transfer.confirm'),
    },
    lang,
  );
}

// ─────────────────────────── VARIANTS ───────────────────────────

/** Named example view models (gallery, page-budget tests). A function, so production builds drop the data. */
export function VARIANTS(): ScreenVariant<TransferView>[] {
  const NOW = madrid(18, 25);

  const BASE: TransferView = {
    screen: 'transfer',
    now: NOW,
    eta: DEMO.arriveAt,
    place: DEMO.place,
    banner: null,
    card: 0,
    fromLine: 'L3',
    toLine: 'L5',
    headsign: DEMO.l5.headsign,
    arrivals: [
      { at: madrid(18, 28, 5), realtime: true },
      { at: madrid(18, 33, 20), realtime: true },
      { at: madrid(18, 38, 30), realtime: true },
    ],
    walkMin: 3,
    source: 'TMB',
    updatedAt: madrid(18, 24, 50),
    status: 'ok',
  };

  return [
    { name: 'default', title: 'S9 Transfer', view: BASE },
    {
      name: 'onlyJust',
      title: 'S9 Transfer: only just',
      view: { ...BASE, now: madrid(18, 26, 30), status: 'only_just' },
    },
    {
      name: 'run',
      title: 'S9 Transfer: run to make it',
      view: { ...BASE, now: madrid(18, 27, 10), status: 'run' },
    },
    {
      name: 'scheduled',
      title: 'S9 Transfer: scheduled times (L9S)',
      view: { ...BASE, toLine: 'L9S', headsign: 'Aeroport T1', updatedAt: undefined, arrivals: BASE.arrivals.map((a) => ({ ...a, realtime: false })) },
    },
    {
      name: 'curated',
      title: 'S9 Transfer: curated corridor hint',
      view: {
        ...BASE,
        fromLine: 'L1',
        toLine: 'L3',
        headsign: 'Zona Universitària',
        hint: { es: 'Pasillo largo: sigue L3', en: 'Long corridor: follow L3' },
        walkMin: 5,
        source: 'curated',
        indoorSteps: ['stairsDown', 'lift'],
      },
    },
    {
      name: 'steps',
      title: 'S9 Transfer: indoor steps card',
      view: { ...BASE, card: 1, indoorSteps: ['stairsUp', 'lift'] },
    },
    {
      name: 'offCheck',
      title: 'S9 Transfer: reached without the get-off alert (confirm)',
      view: { ...BASE, offCheck: true },
    },
  ];
}

export const transferScreen: ScreenModule<TransferView> = { id: 'transfer', code: 'S9', render: renderTransfer };
