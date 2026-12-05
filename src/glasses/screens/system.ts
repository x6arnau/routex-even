// S12 system cards: boot (startup page + attribution splash), first run, search hint, resuming,
// GPS wait, offline, error, alert detail and end-route confirm (hud-design §9 S12). No menu.
import { t, type Lang } from '../../i18n';
import { formatClock } from '../../i18n/format';
import { LAYOUT_SYSTEM, textBox } from '../layouts';
import type { HudRenderState, LayoutDescriptor, SystemView, TextColor } from '../types';
import { build, clockAnd, header, line, lines, paragraph, sourceLine, type ScreenModule, type ScreenVariant } from './common';
import { DEMO, madrid, T0 } from './demo';

interface Card {
  hdrLeft: string;
  hdrRight: string;
  title: string;
  /** Fixed lines, or a wrapped paragraph; `last` is kept on its own last line (S12 alertDetail credit). */
  main: string[] | { paragraph: string; last?: string };
  mainColor?: TextColor;
  foot: string;
}

function retryBack(lang: Lang): string {
  return `${t(lang, 'common.retry')} · ${t(lang, 'common.back')}`;
}

function card(view: SystemView, lang: Lang): Card {
  const name = t(lang, 'app.name');
  const clock = formatClock(view.now);
  switch (view.variant) {
    case 'boot':
      return {
        hdrLeft: name,
        hdrRight: clock,
        title: name,
        main: [
          t(lang, 'sys.splash.data', { tmbDate: view.tmbDate }),
          t(lang, 'sys.splash.map'),
          t(lang, 'sys.splash.walk'),
          t(lang, 'sys.splash.licences'),
        ],
        mainColor: 1,
        foot: t(lang, 'common.loading'),
      };
    case 'firstRun':
      return {
        hdrLeft: name,
        hdrRight: clock,
        title: t(lang, 'sys.firstRun.title'),
        main: { paragraph: t(lang, 'sys.firstRun.body') },
        foot: t(lang, 'sys.firstRun.foot'),
      };
    case 'searchHint':
      return {
        hdrLeft: name,
        hdrRight: clock,
        title: t(lang, 'sys.search.title'),
        main: { paragraph: t(lang, 'sys.search.body') },
        foot: t(lang, 'common.back'),
      };
    case 'resuming':
      return {
        hdrLeft: name,
        hdrRight: clock,
        title: t(lang, 'sys.resuming.title'),
        main: [`→ ${view.place}`, t(lang, 'sys.resuming.gps')],
        foot: t(lang, 'common.back'),
      };
    case 'gpsWait':
      return {
        hdrLeft: clockAnd(view.now, t(lang, 'mode.walk')),
        hdrRight: t(lang, 'sys.gpsWait.hdr'),
        title: t(lang, 'sys.gpsWait.title'),
        main: [
          t(lang, 'sys.gpsWait.body'),
          view.lastFixAgoS === null ? '' : t(lang, 'sys.gpsWait.last', { n: view.lastFixAgoS }),
        ],
        foot: view.canUseLast ? `${t(lang, 'sys.gpsWait.useLast')} · ${t(lang, 'common.back')}` : t(lang, 'common.back'),
      };
    case 'offline':
      return {
        hdrLeft: name,
        hdrRight: clock,
        title: t(lang, 'sys.offline.title'),
        main: { paragraph: t(lang, 'sys.offline.body') },
        foot: retryBack(lang),
      };
    case 'error': {
      const noRoutes = view.reason === 'noRoutes';
      const body =
        view.reason === 'noRoutes'
          ? t(lang, 'sys.noRoutes.body')
          : view.reason === 'outOfArea'
            ? t(lang, 'sys.outOfArea')
            : view.reason === 'upstream'
              ? t(lang, 'sys.error.upstream')
              : t(lang, 'sys.error.generic');
      return {
        hdrLeft: name,
        hdrRight: clock,
        title: t(lang, noRoutes ? 'sys.noRoutes' : 'sys.error.title'),
        main: { paragraph: body },
        foot: retryBack(lang),
      };
    }
    case 'alertDetail': {
      const n = view.alerts.length;
      if (n === 0) {
        return {
          hdrLeft: t(lang, 'sys.alerts.title', { i: 0, n: 0 }),
          hdrRight: clock,
          title: t(lang, 'sys.alerts.none'),
          main: [],
          foot: t(lang, 'common.back'),
        };
      }
      const i = ((view.index % n) + n) % n;
      const alert = view.alerts[i];
      const body = view.moving ? t(lang, 'sys.alerts.stopToRead') : alert.description;
      return {
        hdrLeft: t(lang, 'sys.alerts.title', { i: i + 1, n }),
        hdrRight: clock,
        title: t(lang, 'alert.service', { lines: alert.lines.join(', '), header: alert.header }),
        // The credit (`Fuente: ATM · act. hh:mm`, required by the TMB / ATM terms) keeps its own
        // last line however long the description is: the description wraps to the lines above it.
        main: { paragraph: body, last: sourceLine(lang, alert.source, alert.updatedAt) },
        foot: t(lang, 'sys.alerts.foot'),
      };
    }
    case 'endConfirm':
      return {
        hdrLeft: name,
        hdrRight: clock,
        title: t(lang, 'sys.end.title'),
        main: [`→ ${view.place}`],
        foot: t(lang, 'sys.end.foot'),
      };
  }
}

/** `main` as a wrapped paragraph; with `last`, the paragraph gets one line less and `last` closes the box. */
function paragraphWithLast(layout: LayoutDescriptor, main: { paragraph: string; last?: string }): string {
  if (main.last === undefined) return paragraph(layout, 'main', main.paragraph);
  const rows = textBox(layout, 'main').lines;
  const body = rows > 1 && main.paragraph.trim() ? paragraph(layout, 'main', main.paragraph, rows - 1) : '';
  return [body, line(layout, 'main', main.last)].filter(Boolean).join('\n');
}

export function renderSystem(view: SystemView, lang: Lang): HudRenderState {
  const layout = LAYOUT_SYSTEM;
  const c = card(view, lang);
  const main = Array.isArray(c.main) ? lines(layout, 'main', c.main) : paragraphWithLast(layout, c.main);
  return build({
    screen: 'system',
    variant: view.variant,
    layout,
    texts: {
      hdr: header(layout, c.hdrLeft, c.hdrRight),
      title: line(layout, 'title', c.title),
      main: main || ' ',
      foot: line(layout, 'foot', c.foot),
    },
    colors: { main: c.mainColor ?? 3 },
  });
}

// ─────────────────────────── VARIANTS ───────────────────────────

/** Named example view models (gallery, page-budget tests). A function, so production builds drop the data. */
export function VARIANTS(): ScreenVariant<SystemView>[] {
  const L4_ALERT = {
    lines: ['L4'],
    header: 'frecuencia reducida',
    description: 'Obras entre Verdaguer y Urquinaona. Trenes cada 8 min hasta el 14/12. Usa la L5 o la L2 como alternativa entre Verdaguer y Passeig de Gràcia.',
    source: 'TMB',
    updatedAt: madrid(18, 1),
  };

  const sys = (view: SystemView): SystemView => view;

  return [
    { name: 'boot', title: 'S12 Boot card (attribution splash)', view: sys({ screen: 'system', now: T0, variant: 'boot', tmbDate: DEMO.tmbDate }) },
    { name: 'firstRun', title: 'S12 First run', view: sys({ screen: 'system', now: T0, variant: 'firstRun' }) },
    { name: 'searchHint', title: 'S12 Search on the phone', view: sys({ screen: 'system', now: T0, variant: 'searchHint' }) },
    { name: 'resuming', title: 'S12 Resuming a saved route', view: sys({ screen: 'system', now: madrid(18, 22), variant: 'resuming', place: DEMO.place }) },
    {
      name: 'gpsWait',
      title: 'S12 Waiting for GPS',
      view: sys({ screen: 'system', now: T0, variant: 'gpsWait', lastFixAgoS: 40, canUseLast: false }),
    },
    {
      name: 'gpsWaitLast',
      title: 'S12 Waiting for GPS: use last position',
      view: sys({ screen: 'system', now: T0, variant: 'gpsWait', lastFixAgoS: 95, canUseLast: true }),
    },
    { name: 'offline', title: 'S12 Offline', view: sys({ screen: 'system', now: T0, variant: 'offline' }) },
    { name: 'error', title: 'S12 Error', view: sys({ screen: 'system', now: T0, variant: 'error', reason: 'upstream' }) },
    { name: 'noRoutes', title: 'S12 No routes', view: sys({ screen: 'system', now: T0, variant: 'error', reason: 'noRoutes' }) },
    { name: 'outOfArea', title: 'S12 Out of area', view: sys({ screen: 'system', now: T0, variant: 'error', reason: 'outOfArea' }) },
    {
      name: 'alertDetail',
      title: 'S12 Alert detail',
      view: sys({ screen: 'system', now: madrid(18, 14), variant: 'alertDetail', index: 0, moving: false, alerts: [L4_ALERT, { ...L4_ALERT, lines: ['L5'], header: 'ascensor fuera de servicio en Verdaguer', description: '' }] }),
    },
    {
      name: 'alertMoving',
      title: 'S12 Alert detail while walking',
      view: sys({ screen: 'system', now: madrid(18, 14), variant: 'alertDetail', index: 0, moving: true, alerts: [L4_ALERT] }),
    },
    { name: 'alertNone', title: 'S12 No alerts', view: sys({ screen: 'system', now: madrid(18, 14), variant: 'alertDetail', index: 0, moving: false, alerts: [] }) },
    { name: 'endConfirm', title: 'S12 End route?', view: sys({ screen: 'system', now: madrid(18, 20), variant: 'endConfirm', place: DEMO.place }) },
  ];
}

export const systemScreen: ScreenModule<SystemView> = { id: 'system', code: 'S12', render: renderSystem };
