// S3 route options: 3-row list + alert/attribution detail + foot (hud-design §9 S3), plus the
// card-family loading variant (PLANNING) and the mid-journey re-plan variant. No menu.
import { t, type Lang } from '../../i18n';
import { bareChain, formatClock } from '../../i18n/format';
import { LAYOUT_CARD_LOADING, LAYOUT_ROUTE_OPTIONS, listItemPx } from '../layouts';
import type { HudRenderState, RouteOptionsView, RouteOptionView } from '../types';
import { fitLine, LIST_ITEM_BYTES } from '../utils';
import { build, header, line, lines, sourceLine, type ScreenModule, type ScreenVariant } from './common';
import { DEMO, DEMO_ALERTS, madrid, T0 } from './demo';

export function routeItemText(lang: Lang, option: RouteOptionView): string {
  const body = option.lines.length
    ? t(lang, 'routes.item', {
        dur: { dur: option.durationS },
        lines: bareChain(option.lines),
        walk: { dur: option.walkS },
        'hh:mm': { clock: option.arrival },
      })
    : t(lang, 'routes.walkOnly', { dur: { dur: option.durationS }, dist: { dist: option.walkM }, 'hh:mm': { clock: option.arrival } });
  return option.alert ? `[!] ${body}` : body;
}

export function renderRouteOptions(view: RouteOptionsView, lang: Lang): HudRenderState {
  const title = t(lang, view.variant === 'replan' || view.replan ? 'routes.replanTitle' : 'routes.title', { place: view.place });

  if (view.variant === 'loading') {
    const layout = LAYOUT_CARD_LOADING;
    return build({
      screen: 'routeOptions',
      variant: 'loading',
      layout,
      texts: {
        hdr: header(layout, title, formatClock(view.now)),
        title: line(layout, 'title', t(lang, 'routes.loading')),
        foot: line(layout, 'foot', t(lang, 'routes.cancel')),
      },
    });
  }

  const layout = LAYOUT_ROUTE_OPTIONS;
  const px = listItemPx(layout);
  const items = view.options.slice(0, 3).map((o) => fitLine(routeItemText(lang, o), px, LIST_ITEM_BYTES));
  const alertLine = view.alert ? t(lang, 'alert.service', { lines: view.alert.lines.join(', '), header: view.alert.header }) : '';
  return build({
    screen: 'routeOptions',
    variant: view.variant,
    layout,
    texts: {
      hdr: header(layout, title, formatClock(view.now)),
      detail: lines(layout, 'detail', [alertLine, sourceLine(lang, view.source, view.updatedAt)]),
      foot: line(layout, 'foot', t(lang, view.variant === 'replan' ? 'routes.replanFoot' : 'routes.foot')),
    },
    lists: { list: items.length ? items : [' '] },
  });
}

/** Named example view models (gallery, page-budget tests). A function, so production builds drop the data. */
export function VARIANTS(lang: Lang = 'es'): ScreenVariant<RouteOptionsView>[] {
  const OPTIONS: RouteOptionView[] = [
    { durationS: 31 * 60, lines: ['L3', 'L5'], walkS: 7 * 60, walkM: 560, arrival: madrid(18, 36) },
    { durationS: 33 * 60, lines: ['L3', 'L2'], walkS: 8 * 60, walkM: 640, arrival: madrid(18, 38) },
    { durationS: 34 * 60, lines: ['L1', 'L2'], walkS: 6 * 60, walkM: 480, arrival: madrid(18, 39), alert: true },
  ];

  const base = { screen: 'routeOptions' as const, now: T0, place: DEMO.place, source: 'TMB' as const, updatedAt: T0 };

  return [
    { name: 'loading', title: 'S3 Route options: loading', view: { ...base, variant: 'loading', options: [] } },
    {
      name: 'options',
      title: 'S3 Route options',
      view: { ...base, variant: 'options', options: OPTIONS, alert: { lines: ['L1'], header: DEMO_ALERTS.reducedFrequency[lang] } },
    },
    {
      name: 'walkOnly',
      title: 'S3 Route options: walk only',
      view: {
        ...base,
        variant: 'options',
        place: 'Mercat de Sant Antoni',
        options: [{ durationS: 23 * 60, lines: [], walkS: 23 * 60, walkM: 1800, arrival: madrid(18, 28) }, OPTIONS[0]],
      },
    },
    {
      name: 'replan',
      title: 'S3 Route options: re-plan',
      view: { ...base, now: madrid(18, 20), variant: 'replan', source: 'Transitous', updatedAt: madrid(18, 20), options: OPTIONS.slice(1, 3) },
    },
    {
      name: 'replanLoading',
      title: 'S3 Route options: re-plan loading',
      view: { ...base, now: madrid(18, 20), variant: 'loading', replan: true, options: [] },
    },
    {
      name: 'replanAlert',
      title: 'S3 Route options: re-plan, line suspended',
      view: {
        ...base,
        now: madrid(18, 20),
        variant: 'replan',
        updatedAt: madrid(18, 20),
        options: [{ ...OPTIONS[0], alert: true }, OPTIONS[1], { ...OPTIONS[2], alert: false }],
        alert: { lines: ['L5'], header: DEMO_ALERTS.l5Interrupted[lang] },
      },
    },
  ];
}

export const routeOptionsScreen: ScreenModule<RouteOptionsView> = { id: 'routeOptions', code: 'S3', render: renderRouteOptions };
