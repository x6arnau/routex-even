// S1 home (root page): bordered list left, info panel right (hud-design §9 S1). No menu.
import { t, type Lang } from '../../i18n';
import { formatClock, formatShortDate } from '../../i18n/format';
import { LAYOUT_HOME, listItemPx } from '../layouts';
import type { HomeItem, HomeView, HudRenderState } from '../types';
import { fitLine, LIST_ITEM_BYTES } from '../utils';
import { build, header, lines, type ScreenModule, type ScreenVariant } from './common';
import { DEMO, madrid, T0 } from './demo';

function itemText(lang: Lang, item: HomeItem): string {
  switch (item.kind) {
    case 'resume':
      return t(lang, 'home.resume', { place: item.place });
    case 'saved':
      return t(lang, 'home.saved');
    case 'recent':
      return t(lang, 'home.recent');
    case 'search':
      return t(lang, 'home.search');
    case 'end':
      return t(lang, 'home.end');
  }
}

function infoLines(view: HomeView, lang: Lang): string[] {
  const { info } = view;
  const out: string[] = [];
  if (info.journey) {
    out.push(t(lang, 'home.info.active'), `→ ${info.journey.place}`, t(lang, 'nav.eta', { 'hh:mm': { clock: info.journey.eta } }));
  } else {
    out.push(t(lang, 'app.name'), formatShortDate(view.now, lang), '');
  }
  out.push(info.metroAlerts > 0 ? t(lang, 'home.info.metroAlerts', { n: info.metroAlerts }) : t(lang, 'home.info.metroOk'));
  out.push(info.gpsAccuracyM === null ? t(lang, 'home.info.gpsWait') : t(lang, 'home.info.gps', { n: Math.round(info.gpsAccuracyM) }));
  if (info.refreshing) out.push(t(lang, 'home.info.refreshing'));
  else if (info.offline) out.push(t(lang, 'home.info.offline'));
  else if (info.ended) out.push(t(lang, 'home.info.ended'));
  return out;
}

export function renderHome(view: HomeView, lang: Lang): HudRenderState {
  const layout = LAYOUT_HOME;
  const px = listItemPx(layout);
  const items = view.items.slice(0, 5).map((item) => fitLine(itemText(lang, item), px, LIST_ITEM_BYTES));
  return build({
    screen: 'home',
    layout,
    texts: {
      hdr: header(layout, t(lang, 'app.name'), formatClock(view.now)),
      info: lines(layout, 'info', infoLines(view, lang)),
    },
    lists: { list: items },
  });
}

/** Named example view models (gallery, page-budget tests). A function, so production builds drop the data. */
export function VARIANTS(): ScreenVariant<HomeView>[] {
  const IDLE_ITEMS: HomeItem[] = [{ kind: 'saved' }, { kind: 'recent' }, { kind: 'search' }];

  return [
    {
      name: 'default',
      title: 'S1 Home',
      view: { screen: 'home', now: T0, items: IDLE_ITEMS, info: { metroAlerts: 0, gpsAccuracyM: 8 } },
    },
    {
      name: 'active',
      title: 'S1 Home: journey running',
      view: {
        screen: 'home',
        now: madrid(18, 14),
        items: [{ kind: 'resume', place: DEMO.place }, ...IDLE_ITEMS, { kind: 'end' }],
        info: { journey: { place: DEMO.place, eta: DEMO.arriveAt }, metroAlerts: 2, gpsAccuracyM: 8 },
      },
    },
    {
      name: 'offline',
      title: 'S1 Home: offline, no GPS',
      view: { screen: 'home', now: T0, items: IDLE_ITEMS, info: { metroAlerts: 0, gpsAccuracyM: null, offline: true } },
    },
    {
      name: 'ended',
      title: 'S1 Home: route ended',
      view: { screen: 'home', now: madrid(18, 52), items: IDLE_ITEMS, info: { metroAlerts: 0, gpsAccuracyM: 8, ended: true } },
    },
  ];
}

export const homeScreen: ScreenModule<HomeView> = { id: 'home', code: 'S1', render: renderHome };
