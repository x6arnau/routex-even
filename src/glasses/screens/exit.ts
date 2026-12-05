// S10 exit: which exit to use, the first maneuver of the walk leg, attribution (hud-design §9 S10).
import { t, type Lang } from '../../i18n';
import { ARROW_GLYPH, arrowKindFor } from '../../map/arrows';
import type { ExitScreenView, HudRenderState } from '../types';
import { LAYOUT_TRANSIT, textBox } from '../layouts';
import { abbreviateStreet, fitWithName } from '../utils';
import type { ScreenModule, ScreenVariant } from './common';
import { sourceLine } from './common';
import { DEMO, madrid } from './demo';
import { exitKindText } from './approach';
import { renderTransit } from './transit';

export function renderExit(view: ExitScreenView, lang: Lang): HudRenderState {
  const m = view.firstManeuver;
  const exit = view.exit;
  // Long OSM names (`Via Augusta-Doctor Roux NE`) are cut, never the `(ascensor)` label.
  const title = exit
    ? fitWithName((name) => t(lang, 'exit.via', { name, kind: exitKindText(lang, exit) }), exit.name, textBox(LAYOUT_TRANSIT, 'title').px)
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
        // OSM exits (FGC) carry the ODbL credit (api-contract §2.13): `Fuente: © OSM`.
        sourceLine(lang, view.source === 'OSM' ? '© OSM' : view.source),
      ],
      foot: t(lang, view.offCheck ? 'onboard.offCheck' : 'exit.confirm'),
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
      name: 'osmLift',
      title: 'S10 Exit: FGC lift exit from OSM',
      view: { ...BASE, line: 'L6', exit: { name: 'Via Augusta', kind: 'elevator', accessible: true }, source: 'OSM', firstManeuver: { type: 'turn', direction: 'right', street: 'Via Augusta' } },
    },
    {
      name: 'offCheck',
      title: 'S10 Exit: reached without the get-off alert (confirm)',
      view: { ...BASE, offCheck: true },
    },
    {
      name: 'any',
      title: 'S10 Exit: no exit data (FGC, OSM)',
      view: { ...BASE, line: 'L7', exit: null, source: 'OSM', firstManeuver: { type: 'depart', street: 'Avinguda de la República Argentina' } },
    },
  ];
}

export const exitScreen: ScreenModule<ExitScreenView> = { id: 'exit', code: 'S10', render: renderExit };
