// Shared helpers for the pure screen builders.
import type { Lang } from '../../i18n';
import { resolve, t } from '../../i18n';
import { formatClock } from '../../i18n/format';
import { textBox } from '../layouts';
import type {
  BannerView,
  HudRenderState,
  HudScreenView,
  LayoutDescriptor,
  MenuItem,
  RenderFlags,
  ScreenId,
  TextColor,
} from '../types';
import { alignRow, fitLine, fitLines, wrapText } from '../utils';

/** A named example view model (gallery item, page-budget case). */
export interface ScreenVariant<V extends HudScreenView> {
  name: string;
  /** Human title for the gallery log and the README table. */
  title: string;
  view: V;
  flags?: RenderFlags;
}

export interface ScreenModule<V extends HudScreenView> {
  id: V['screen'];
  /** S-number label, e.g. `S4`. */
  code: string;
  render(view: V, lang: Lang, flags?: RenderFlags): HudRenderState;
}

export interface BuildInput {
  screen: ScreenId;
  variant?: string;
  layout: LayoutDescriptor;
  texts: Record<string, string>;
  colors?: Record<string, TextColor>;
  lists?: Record<string, string[]>;
  images?: Record<string, number[] | null>;
  menu?: MenuItem[];
}

/** Assembles a render state; every text container of the layout gets a string (`evt` = ' '). */
export function build(input: BuildInput): HudRenderState {
  const textContents: Record<string, string> = {};
  for (const d of input.layout.text) textContents[d.containerName] = input.texts[d.containerName] ?? (d.containerName === 'evt' ? ' ' : '');
  const images: Record<string, number[] | null> = {};
  for (const d of input.layout.image) images[d.containerName] = input.images?.[d.containerName] ?? null;
  return {
    screen: input.screen,
    ...(input.variant ? { variant: input.variant } : {}),
    layout: input.layout,
    textContents,
    ...(input.colors && Object.keys(input.colors).length ? { textColors: input.colors } : {}),
    ...(input.lists ? { listItems: input.lists } : {}),
    images,
    ...(input.menu ? { menu: input.menu } : {}),
  };
}

/** One header line: left part and right part aligned with measured spaces. */
export function header(layout: LayoutDescriptor, left: string, right = ''): string {
  return alignRow(left, right, textBox(layout, 'hdr').px);
}

/** `21:43  a pie` / `21:43  [L3]`. */
export function clockAnd(now: number, tag: string): string {
  return tag ? `${formatClock(now)}  ${tag}` : formatClock(now);
}

/** Right part with the `[!]` flag when an alert was announced. */
export function flagged(right: string, flag?: boolean): string {
  return flag ? `[!] ${right}` : right;
}

/** One line fitted to a container. */
export function line(layout: LayoutDescriptor, name: string, value: string): string {
  return fitLine(value, textBox(layout, name).px);
}

/** Several lines fitted to a container (extra lines dropped). */
export function lines(layout: LayoutDescriptor, name: string, values: readonly string[]): string {
  const box = textBox(layout, name);
  return fitLines(values, box.px, box.lines);
}

/** Word-wrapped paragraph(s) fitted to a container. */
export function paragraph(layout: LayoutDescriptor, name: string, value: string, maxLines?: number): string {
  const box = textBox(layout, name);
  return wrapText(value, box.px, Math.min(maxLines ?? box.lines, box.lines)).join('\n');
}

export function bannerText(lang: Lang, banner: BannerView): string {
  return resolve(lang, banner.msg);
}

/** `Fuente: TMB · act. 21:52`, or `Fuente: TMB` without an update time. */
export function sourceLine(lang: Lang, src: string, updatedAt?: number): string {
  return updatedAt === undefined ? t(lang, 'common.sourceOnly', { src }) : t(lang, 'common.source', { src, 'hh:mm': { clock: updatedAt } });
}
