// S5 overview: header row + north-up map as 2×2 tiles of 288×124 (hud-design §9 S5); S5t text
// overview (leg list) when the image channel is unhealthy or there is no position (S7–S10).
import { t, type Lang } from '../../i18n';
import { formatDistance, formatDuration, lineBadge } from '../../i18n/format';
import { LAYOUT_OVERVIEW, LAYOUT_OVERVIEW_TEXT, textBox } from '../layouts';
import { menuFor } from '../menu';
import type { HudRenderState, OverviewLegView, OverviewView, RenderFlags } from '../types';
import { build, clockAnd, flagged, header, line, lines, type ScreenModule, type ScreenVariant } from './common';
import { DEMO, madrid } from './demo';
import { stopsText } from '../../i18n';
import { bearingText } from './walk-family';

function legLine(lang: Lang, leg: OverviewLegView): string {
  const mark = leg.done ? '●' : '○';
  if (leg.mode === 'WALK') {
    const body = leg.to
      ? t(lang, 'overview.legWalk', { dur: { dur: leg.durationS }, to: leg.to })
      : t(lang, 'overview.legWalkEnd', { dur: { dur: leg.durationS } });
    return `${mark} ${body}`;
  }
  return `${mark} ${t(lang, 'overview.legMetro', { badge: lineBadge(leg.line ?? ''), stops: stopsText(lang, leg.stops ?? 0), to: leg.to ?? '' })}`;
}

function legLines(lang: Lang, legs: readonly OverviewLegView[], maxLines: number): string[] {
  if (legs.length <= maxLines) return legs.map((l) => legLine(lang, l));
  const shown = legs.slice(0, maxLines - 1).map((l) => legLine(lang, l));
  return [...shown, t(lang, 'overview.more', { n: legs.length - (maxLines - 1) })];
}

export function renderOverview(view: OverviewView, lang: Lang, flags?: RenderFlags): HudRenderState {
  const textOnly = flags?.textOnly === true;
  const layout = textOnly ? LAYOUT_OVERVIEW_TEXT : LAYOUT_OVERVIEW;
  const left = clockAnd(view.now, view.modeLine ? lineBadge(view.modeLine) : t(lang, 'mode.walk'));
  const eta = t(lang, 'nav.eta', { 'hh:mm': { clock: view.eta } });
  const right = view.walkOnly
    ? `${eta}  ${formatDistance(view.remainingM, lang)}  ${formatDuration(view.remainingS)}`
    : `${eta}  ${formatDuration(view.remainingS)}`;
  const menu = menuFor('overview', lang);

  if (textOnly) {
    const box = textBox(layout, 'main');
    return build({
      screen: 'overview',
      variant: 'text',
      layout,
      texts: {
        hdr: header(layout, left, flagged(right, view.alertFlag)),
        title: line(layout, 'title', `${bearingText(lang, view.destination)} · ${view.place}`),
        main: lines(layout, 'main', legLines(lang, view.legs, box.lines)),
        foot: line(layout, 'foot', t(lang, 'overview.textFoot')),
      },
      menu,
    });
  }

  const [nw, ne, sw, se] = view.tiles;
  const state = build({
    screen: 'overview',
    layout,
    texts: { hdr: header(layout, left, flagged(right, view.alertFlag)) },
    images: { tileNW: nw.png, tileNE: ne.png, tileSW: sw.png, tileSE: se.png },
    menu,
  });
  return view.userTile ? { ...state, imagePriority: [view.userTile] } : state;
}

// ─────────────────────────── VARIANTS ───────────────────────────

/** Named example view models (gallery, page-budget tests). A function, so production builds drop the data. */
export function VARIANTS(): ScreenVariant<OverviewView>[] {
  const TILE = { status: 'ready' as const, png: null };

  const BASE: OverviewView = {
    screen: 'overview',
    now: madrid(18, 7),
    eta: DEMO.arriveAt,
    remainingM: 3400,
    remainingS: 29 * 60,
    walkOnly: false,
    place: DEMO.place,
    destination: { relativeDeg: 40, absoluteDeg: 55, distanceM: 3400 },
    legs: [
      { mode: 'WALK', durationS: 6 * 60, to: DEMO.l3.from, done: true },
      { mode: 'SUBWAY', durationS: 12 * 60, line: 'L3', stops: 7, to: DEMO.l3.to, done: false },
      { mode: 'SUBWAY', durationS: 3 * 60, line: 'L5', stops: 2, to: DEMO.l5.to, done: false },
      { mode: 'WALK', durationS: 3 * 60, done: false },
    ],
    tiles: [TILE, TILE, TILE, TILE],
  };

  return [
    { name: 'map', title: 'S5 Overview map', view: BASE },
    // Same view as `map`: the images differ (the dev gallery draws this one at zoom 1).
    { name: 'zoom1', title: 'S5 Overview map: zoomed in (zoom 1)', view: BASE },
    {
      name: 'walkOnly',
      title: 'S5 Overview: walk-only trip',
      view: {
        ...BASE,
        walkOnly: true,
        place: 'Mercat de Sant Antoni',
        remainingM: 1800,
        remainingS: 23 * 60,
        eta: madrid(18, 30),
        legs: [{ mode: 'WALK', durationS: 23 * 60, done: false }],
      },
    },
    { name: 'text', title: 'S5t Overview: text-only mode', view: BASE, flags: { textOnly: true } },
    {
      name: 'textLong',
      title: 'S5t Overview: many legs',
      view: {
        ...BASE,
        modeLine: 'L3',
        legs: [
          ...BASE.legs.slice(0, 2),
          { mode: 'WALK', durationS: 4 * 60, to: 'Passeig de Gràcia', done: false },
          { mode: 'SUBWAY', durationS: 5 * 60, line: 'L8', stops: 9, to: 'Molí Nou | Ciutat Cooperativa', done: false },
          { mode: 'SUBWAY', durationS: 3 * 60, line: 'L5', stops: 2, to: DEMO.l5.to, done: false },
          { mode: 'WALK', durationS: 3 * 60, done: false },
        ],
      },
      flags: { textOnly: true },
    },
  ];
}

export const overviewScreen: ScreenModule<OverviewView> = { id: 'overview', code: 'S5', render: renderOverview };
