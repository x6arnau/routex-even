// S7 platform / waiting: line + headsign, tracked departure and the next two, stops to ride,
// attribution (hud-design §9 S7). Text only.
import { msg, stopsText, t, type Lang } from '../../i18n';
import { formatArrival, lineBadge, minutesUntil } from '../../i18n/format';
import type { HudRenderState, PlatformView } from '../types';
import type { ScreenModule, ScreenVariant } from './common';
import { sourceLine } from './common';
import { DEMO, DEMO_ALERTS, madrid } from './demo';
import { exitKindText } from './approach';
import { renderTransit } from './transit';

function detailCard(view: PlatformView, lang: Lang): string[] {
  const realtime = view.updatedAt !== undefined && !view.offline;
  const second = view.offline && view.updatedAt !== undefined
    ? t(lang, 'common.updatedAgo', { n: minutesUntil(view.now, view.updatedAt) })
    : realtime
      ? sourceLine(lang, view.source, view.updatedAt)
      : t(lang, 'platform.scheduled');
  const cards: string[][] = [
    [t(lang, 'platform.ride', { stops: stopsText(lang, view.stopsToRide), stop: view.alightStop }), second],
  ];
  if (view.exit) cards.push([t(lang, 'platform.exitPreview', { exit: view.exit.name, kind: exitKindText(lang, view.exit) })]);
  cards.push([t(lang, 'walk.arrival', { 'hh:mm': { clock: view.eta }, place: view.place })]);
  return cards[((view.card % cards.length) + cards.length) % cards.length];
}

export function renderPlatform(view: PlatformView, lang: Lang): HudRenderState {
  const live = (realtime: boolean) => realtime && !view.stale && !view.offline;
  const upcoming = view.arrivals.filter((a) => a.at >= view.now - 30_000);
  const [first, ...rest] = upcoming;
  const main = first
    ? [
        t(lang, 'platform.next', { countdown: formatArrival(first.at, view.now, live(first.realtime), lang) }),
        rest.length
          ? t(lang, 'platform.then', { list: rest.slice(0, 2).map((a) => formatArrival(a.at, view.now, live(a.realtime), lang)).join(' · ') })
          : '',
      ]
    : [t(lang, 'platform.scheduled')];
  return renderTransit(
    {
      screen: 'platform',
      now: view.now,
      lines: [view.line],
      eta: view.eta,
      alertFlag: view.alertFlag,
      banner: view.banner,
      title: `${lineBadge(view.line)} → ${view.headsign}`,
      main,
      mainColor: view.stale ? 2 : 4,
      detail: detailCard(view, lang),
      foot: t(lang, 'platform.board'),
    },
    lang,
  );
}

// ─────────────────────────── VARIANTS ───────────────────────────

/** Named example view models (gallery, page-budget tests). A function, so production builds drop the data. */
export function VARIANTS(lang: Lang = 'es'): ScreenVariant<PlatformView>[] {
  const NOW = madrid(18, 13);

  const BASE: PlatformView = {
    screen: 'platform',
    now: NOW,
    eta: DEMO.arriveAt,
    place: DEMO.place,
    banner: null,
    card: 0,
    line: DEMO.l3.line,
    headsign: DEMO.l3.headsign,
    arrivals: [
      { at: madrid(18, 15, 10), realtime: true },
      { at: madrid(18, 19, 30), realtime: true },
      { at: madrid(18, 24, 40), realtime: true },
    ],
    stopsToRide: 7,
    alightStop: DEMO.l3.to,
    exit: { name: 'Provença', kind: 'elevator' },
    source: 'TMB',
    updatedAt: madrid(18, 12, 50),
  };

  return [
    { name: 'realtime', title: 'S7 Platform: live departures', view: BASE },
    {
      name: 'scheduled',
      title: 'S7 Platform: scheduled times',
      view: {
        ...BASE,
        line: 'L9S',
        headsign: 'Aeroport T1',
        alightStop: 'Ciutat de la Justícia',
        stopsToRide: 4,
        updatedAt: undefined,
        arrivals: BASE.arrivals.map((a) => ({ ...a, realtime: false })),
      },
    },
    {
      name: 'exitCard',
      title: 'S7 Platform: exit card',
      view: { ...BASE, card: 1 },
    },
    {
      name: 'alert',
      title: 'S7 Platform: route-breaking alert',
      view: {
        ...BASE,
        alertFlag: true,
        banner: { msg: msg('alert.serviceReroute', { lines: 'L3', header: DEMO_ALERTS.l3NoService[lang] }), color: 4 },
      },
    },
    {
      name: 'offline',
      title: 'S7 Platform: offline underground',
      view: { ...BASE, offline: true, updatedAt: madrid(18, 9), banner: { msg: msg('common.updatedAgo', { n: 4 }), color: 2 } },
    },
  ];
}

export const platformScreen: ScreenModule<PlatformView> = { id: 'platform', code: 'S7', render: renderPlatform };
