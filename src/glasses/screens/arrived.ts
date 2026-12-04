// S11 arrived: trip summary card (hud-design §9 S11). No menu.
import { t, type Lang } from '../../i18n';
import { badgeChain, formatClock } from '../../i18n/format';
import { LAYOUT_ARRIVED } from '../layouts';
import type { ArrivedView, HudRenderState } from '../types';
import { build, header, line, lines, type ScreenModule, type ScreenVariant } from './common';
import { DEMO, madrid } from './demo';

export function renderArrived(view: ArrivedView, lang: Lang): HudRenderState {
  const layout = LAYOUT_ARRIVED;
  const durS = Math.round((view.end - view.start) / 1000);
  const used = view.lines.length
    ? t(lang, 'arrived.lines', { lines: badgeChain(view.lines), dist: { dist: view.walkM } })
    : t(lang, 'arrived.walkOnly', { dist: { dist: view.walkM } });
  return build({
    screen: 'arrived',
    layout,
    texts: {
      hdr: header(layout, formatClock(view.now)),
      title: line(layout, 'title', t(lang, 'arrived.title')),
      main: lines(layout, 'main', [
        view.place,
        t(lang, 'arrived.summary', { start: { clock: view.start }, end: { clock: view.end }, dur: { dur: durS } }),
      ]),
      detail: lines(layout, 'detail', [used, t(lang, 'arrived.data')]),
      foot: line(layout, 'foot', t(lang, 'arrived.foot')),
    },
  });
}

/** Named example view models (gallery, page-budget tests). A function, so production builds drop the data. */
export function VARIANTS(): ScreenVariant<ArrivedView>[] {
  return [
    {
      name: 'default',
      title: 'S11 Arrived',
      view: { screen: 'arrived', now: madrid(18, 36), place: DEMO.place, start: DEMO.departAt, end: DEMO.arriveAt, lines: ['L3', 'L5'], walkM: 1150 },
    },
    {
      name: 'walkOnly',
      title: 'S11 Arrived: walk only',
      view: { screen: 'arrived', now: madrid(18, 28), place: 'Mercat de Sant Antoni', start: DEMO.departAt, end: madrid(18, 28), lines: [], walkM: 1800 },
    },
  ];
}

export const arrivedScreen: ScreenModule<ArrivedView> = { id: 'arrived', code: 'S11', render: renderArrived };
