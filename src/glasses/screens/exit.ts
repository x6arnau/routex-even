// S10 exit: which exit to use, the first maneuver of the walk leg, attribution (hud-design §9 S10).
import { t, type Lang } from '../../i18n';
import { ARROW_GLYPH, arrowKindFor } from '../../map/arrows';
import type { ExitScreenView, HudRenderState } from '../types';
import { abbreviateStreet } from '../utils';
import type { ScreenModule, ScreenVariant } from './common';
import { sourceLine } from './common';
import { DEMO, madrid } from './demo';
import { exitKindText } from './approach';
import { renderTransit } from './transit';

export function renderExit(view: ExitScreenView, lang: Lang): HudRenderState {
  const m = view.firstManeuver;
  const title = view.exit
    ? t(lang, 'exit.via', { name: view.exit.name, kind: exitKindText(lang, view.exit) })
    : t(lang, 'exit.any');
  return renderTransit(
    {
      screen: 'exit',
      now: view.now,
      lines: [view.line],
      eta: view.eta,
      alertFlag: view.alertFlag,
      banner: view.banner,
      title,
      main: [
        t(lang, 'exit.then', { arrow: ARROW_GLYPH[arrowKindFor(m.type, m.direction)], street: abbreviateStreet(m.street ?? '') }),
        t(lang, 'exit.walk', { dist: { dist: view.walkM }, dur: { dur: view.walkS } }),
      ],
      detail: [
        view.liftAlt ? t(lang, 'exit.liftAlt', { name: view.liftAlt.name, n: view.liftAlt.extraM }) : t(lang, 'exit.signs'),
        sourceLine(lang, view.source),
      ],
      foot: t(lang, 'exit.confirm'),
    },
    lang,
  );
}

// ─────────────────────────── VARIANTS ───────────────────────────

/** Named example view models (gallery, page-budget tests). A function, so production builds drop the data. */
export function VARIANTS(): ScreenVariant<ExitScreenView>[] {
  const BASE: ExitScreenView = {
    screen: 'exit',
    now: madrid(18, 32),
    eta: DEMO.arriveAt,
    place: DEMO.place,
    banner: null,
    card: 0,
    line: 'L5',
    exit: { name: 'Marina', kind: 'escalator' },
    firstManeuver: { type: 'continue', direction: 'straight', street: 'Carrer de la Marina' },
    walkM: 250,
    walkS: 4 * 60,
    source: 'TMB',
  };

  return [
    { name: 'default', title: 'S10 Exit', view: BASE },
    {
      name: 'lift',
      title: 'S10 Exit: lift alternative',
      view: {
        ...BASE,
        exit: { name: 'Marina', kind: 'stairs' },
        liftAlt: { name: 'Provença', extraM: 60 },
        firstManeuver: { type: 'turn', direction: 'left', street: 'Carrer de Provença' },
      },
    },
    {
      name: 'any',
      title: 'S10 Exit: no exit data (FGC, OSM)',
      view: { ...BASE, line: 'L7', exit: null, source: 'OSM', firstManeuver: { type: 'depart', street: 'Avinguda de la República Argentina' } },
    },
  ];
}

export const exitScreen: ScreenModule<ExitScreenView> = { id: 'exit', code: 'S10', render: renderExit };
