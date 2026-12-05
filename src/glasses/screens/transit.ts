// Shared rendering for the transit family (S7 platform, S8 on board, S9 transfer, S10 exit):
// evt, hdr, banner, title, main, detail, foot; no images. The P1 get-off alert uses the bordered
// banner layout (rebuild, the flicker is the cue).
import { t, type Lang } from '../../i18n';
import { badgeChain, formatClock } from '../../i18n/format';
import { LAYOUT_TRANSIT, LAYOUT_TRANSIT_ALERT } from '../layouts';
import { menuFor } from '../menu';
import type { BannerView, HudRenderState, TextColor } from '../types';
import { build, clockAnd, flagged, header, line, lines } from './common';

export interface TransitTexts {
  screen: 'platform' | 'onBoard' | 'transfer' | 'exit';
  variant?: string;
  now: number;
  lines: string[];
  eta: number;
  /** The header arrival time is an estimate (`Lleg. ~18:37`): S8 with boarding assumed, a timetable-only estimate or the get-off check (hud-design S8). */
  estimated?: boolean;
  alertFlag?: boolean;
  banner: BannerView | null;
  title: string;
  main: string[];
  mainColor?: TextColor;
  detail: string[];
  foot: string;
}

export function renderTransit(input: TransitTexts, lang: Lang): HudRenderState {
  const bordered = input.banner?.bordered === true;
  const layout = bordered ? LAYOUT_TRANSIT_ALERT : LAYOUT_TRANSIT;
  const right = t(lang, 'nav.eta', { 'hh:mm': input.estimated ? `~${formatClock(input.eta)}` : { clock: input.eta } });
  return build({
    screen: input.screen,
    ...(input.variant ? { variant: input.variant } : {}),
    layout,
    texts: {
      hdr: header(layout, clockAnd(input.now, badgeChain(input.lines)), flagged(right, input.alertFlag)),
      banner: input.banner ? line(layout, 'banner', t(lang, input.banner.msg.key, input.banner.msg.params)) : ' ',
      title: line(layout, 'title', input.title),
      main: lines(layout, 'main', input.main),
      detail: lines(layout, 'detail', input.detail),
      foot: line(layout, 'foot', input.foot),
    },
    colors: { banner: input.banner?.color ?? 4, main: input.mainColor ?? 4 },
    menu: menuFor(input.screen, lang),
  });
}
