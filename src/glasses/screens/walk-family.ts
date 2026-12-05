// Shared rendering for the walk family (S4 walk, S6 approach): same containers, so moving
// between them is text upgrades only. Text-only mode (S4t) swaps the arrow image for a glyph at
// the start of `instr` and adds `foot` with the destination bearing (hud-design §13).
import type { ManeuverType, TurnDirection } from '../../../shared/types';
import { msg, resolve, t, type Lang, type MessageKey, type Msg, type MsgParam } from '../../i18n';
import { formatCardinal, formatDistance, formatDuration, relativeArrow } from '../../i18n/format';
import { ARROW_GLYPH, arrowKindFor, arrowKindForBearing, arrowKindForStage, type ArrowKind } from '../../map/arrows';
import { LAYOUT_WALK, LAYOUT_WALK_NO_MINIMAP, LAYOUT_WALK_TEXT, textBox } from '../layouts';
import { menuFor } from '../menu';
import type { BearingView, HudRenderState, RenderFlags, TextColor, WalkFamilyView } from '../types';
import { abbreviateStreet, wrapText } from '../utils';
import { getTextWidth } from '@evenrealities/pretext';
import { build, clockAnd, flagged, header, line, lines } from './common';

const MANEUVER_KEY: Record<TurnDirection, MessageKey> = {
  straight: 'man.straight',
  slight_left: 'man.slightLeft',
  slight_right: 'man.slightRight',
  left: 'man.left',
  right: 'man.right',
  sharp_left: 'man.sharpLeft',
  sharp_right: 'man.sharpRight',
  uturn: 'man.uturn',
};

/** The full instruction as a message (banners keep Msg, screens resolve it). */
export function maneuverMsg(m: { type: ManeuverType; direction?: TurnDirection; street?: string }, place = ''): Msg {
  const street = m.street ? abbreviateStreet(m.street) : '';
  // Unnamed streets (OTP bogusName, never 'Carrer Sense Nom'): a generic word, never an invented name.
  const onStreet: MsgParam = street || { msg: msg('man.genericStreet') };
  switch (m.type) {
    case 'depart':
      return msg('man.depart', { street: onStreet });
    case 'stairs':
      return msg('man.stairs');
    case 'elevator':
      return msg('man.elevator');
    case 'enter_station':
      return msg('man.enterStation', { entrance: street });
    case 'exit_station':
      return msg('man.exitStation', { exit: street });
    case 'arrive':
      return msg('man.arrive', { place: m.street ?? place });
    default:
      return msg(MANEUVER_KEY[m.direction ?? 'straight'], { street: onStreet });
  }
}

/** Full instruction (banner card 2, `near` stage): generated from type + direction + street. */
export function instructionText(lang: Lang, m: { type: ManeuverType; direction?: TurnDirection; street?: string }, place = ''): string {
  return resolve(lang, maneuverMsg(m, place));
}

/** `Luego → C/ d'Aragó`. */
export function thenText(lang: Lang, m: { type: ManeuverType; direction?: TurnDirection; street?: string }): string {
  return t(lang, 'walk.then', { arrow: ARROW_GLYPH[arrowKindFor(m.type, m.direction)], street: abbreviateStreet(m.street ?? '') });
}

/** `Destino ↗ 1,2km` (heading-relative arrow) or `Destino NE 1,2km` without heading. */
export function bearingText(lang: Lang, b: BearingView): string {
  const arrow = b.relativeDeg === null ? formatCardinal(b.absoluteDeg, lang) : relativeArrow(b.relativeDeg);
  return t(lang, 'walk.destBearing', { arrow, dist: { dist: b.distanceM } });
}

/** Which sprite the `arrow` container shows. */
export function walkArrowKind(view: WalkFamilyView): ArrowKind {
  if (view.turnAround) return 'uturn';
  if (view.direct) return view.direct.relativeDeg === null ? 'straight' : arrowKindForBearing(view.direct.relativeDeg);
  return arrowKindForStage(view.maneuver.type, view.maneuver.direction, view.maneuver.stage);
}

function instrLines(view: WalkFamilyView, lang: Lang, textOnly: boolean, secondLine: string | null, widthPx: number): string[] {
  const m = view.maneuver;
  let distance: string;
  let street: string;
  if (view.direct) {
    distance = formatDistance(view.direct.distanceM, lang);
    street = view.direct.relativeDeg === null ? formatCardinal(view.direct.absoluteDeg, lang) : '';
  } else {
    distance = m.stage === 'now' ? t(lang, 'walk.now') : `${m.derived ? '~' : ''}${formatDistance(m.distanceM, lang)}`;
    if (view.departCue && secondLine === null) {
      // No heading at the start of the leg: `Ve hacia el NE por C/ de Mallorca` (engine §6.1 row 3).
      const cueStreet: MsgParam = view.departCue.street ? abbreviateStreet(view.departCue.street) : { msg: msg('man.genericStreet') };
      const cue = t(lang, 'walk.headCardinal', { card: formatCardinal(view.departCue.absoluteDeg, lang), street: cueStreet });
      // Too wide for one line next to the arrow: the cue takes both lines (the leg has not
      // started; the header keeps the remaining distance), never a truncated street.
      if (getTextWidth(cue) > widthPx) {
        const wrapped = cueLines(cue, typeof cueStreet === 'string' ? cueStreet : resolve(lang, cueStreet.msg), widthPx);
        if (textOnly) wrapped[0] = `${ARROW_GLYPH[walkArrowKind(view)]}  ${wrapped[0]}`;
        return wrapped;
      }
      street = cue;
    } else if (m.derived) street = '';
    else if (m.stage === 'far' && view.currentStreet) street = t(lang, 'walk.along', { street: abbreviateStreet(view.currentStreet) });
    else street = m.street ? abbreviateStreet(m.street) : '';
  }
  if (secondLine !== null) street = secondLine;
  const first = textOnly ? `${ARROW_GLYPH[walkArrowKind(view)]}  ${distance}` : distance;
  return [first, street];
}

/**
 * The cardinal cue over two lines, broken before the street's preposition so the street stays
 * whole: `Ve hacia el SE` / `por C/ de Tarragona` (`Head SE` / `on C/ de Tarragona`); plain
 * word wrap when that split does not fit.
 */
function cueLines(cue: string, street: string, widthPx: number): string[] {
  const at = cue.lastIndexOf(street);
  if (at > 0) {
    const head = cue.slice(0, at).trimEnd();
    const cut = head.lastIndexOf(' ');
    if (cut > 0) {
      const first = head.slice(0, cut);
      const second = `${head.slice(cut + 1)} ${street}`;
      if (getTextWidth(first) <= widthPx && getTextWidth(second) <= widthPx) return [first, second];
    }
  }
  return wrapText(cue, widthPx, 2);
}

export interface WalkFamilyExtras {
  /** S6: arrivals in `main`; S4: empty. */
  main: string[];
  mainColor: TextColor;
  /** Default banner card text when no alert banner is set. */
  card: string;
  /** Replaces the street line of `instr` (S6: entrance). */
  instrSecond?: string | null;
}

export function renderWalkFamily(
  view: WalkFamilyView & { screen: 'walk' | 'approach' },
  lang: Lang,
  flags: RenderFlags | undefined,
  extras: WalkFamilyExtras,
): HudRenderState {
  const textOnly = flags?.textOnly === true;
  const layout = textOnly ? LAYOUT_WALK_TEXT : view.minimap ? LAYOUT_WALK : LAYOUT_WALK_NO_MINIMAP;

  const left = clockAnd(view.now, t(lang, 'mode.walk'));
  const right = `${formatDistance(view.remainingM, lang)}  ${formatDuration(view.remainingS)}`;

  const bannerText = view.banner ? t(lang, view.banner.msg.key, view.banner.msg.params) : extras.card;
  const bannerColor: TextColor = view.banner ? view.banner.color : 2;
  const dimInstr = view.direct !== undefined || view.gps.state === 'lost';

  const texts: Record<string, string> = {
    hdr: header(layout, left, flagged(right, view.alertFlag)),
    banner: line(layout, 'banner', bannerText),
    main: extras.main.length ? lines(layout, 'main', extras.main) : ' ',
    instr: lines(layout, 'instr', instrLines(view, lang, textOnly, extras.instrSecond ?? null, textBox(layout, 'instr').px)),
  };
  if (textOnly) texts.foot = line(layout, 'foot', `${bearingText(lang, view.destination)} · ${t(lang, 'common.textMode')}`);

  const images: Record<string, number[] | null> = {};
  if (!textOnly) {
    images.arrow = flags?.sprites?.[walkArrowKind(view)] ?? null;
    if (view.minimap) images.minimap = view.minimap.png;
  }

  return build({
    screen: view.screen,
    ...(textOnly ? { variant: 'text' } : {}),
    layout,
    texts,
    colors: { banner: bannerColor, main: extras.mainColor, instr: dimInstr ? 2 : 4 },
    images,
    menu: menuFor(view.screen, lang),
  });
}
