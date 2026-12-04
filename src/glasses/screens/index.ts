// Screen registry: dispatches a view model to its pure builder. Example view models (VARIANTS)
// live next to each builder but are only gathered by ./catalog (dev gallery, tests), so they are
// tree-shaken from production builds.
import type { Lang } from '../../i18n';
import type { HudRenderState, HudScreenView, RenderFlags, ScreenId } from '../types';
import { approachScreen } from './approach';
import { arrivedScreen } from './arrived';
import type { ScreenModule } from './common';
import { destinationsScreen } from './destinations';
import { exitScreen } from './exit';
import { homeScreen } from './home';
import { onBoardScreen } from './on-board';
import { overviewScreen } from './overview';
import { platformScreen } from './platform';
import { routeOptionsScreen } from './route-options';
import { systemScreen } from './system';
import { transferScreen } from './transfer';
import { walkScreen } from './walk';

type AnyModule = ScreenModule<HudScreenView>;

/** S1 … S12 in order. */
export const SCREENS: readonly AnyModule[] = [
  homeScreen,
  destinationsScreen,
  routeOptionsScreen,
  walkScreen,
  overviewScreen,
  approachScreen,
  platformScreen,
  onBoardScreen,
  transferScreen,
  exitScreen,
  arrivedScreen,
  systemScreen,
] as unknown as readonly AnyModule[];

const BY_ID = new Map<ScreenId, AnyModule>(SCREENS.map((s) => [s.id, s]));

export function renderScreen(view: HudScreenView, lang: Lang, flags?: RenderFlags): HudRenderState {
  const module = BY_ID.get(view.screen);
  if (!module) throw new Error(`no builder for screen ${view.screen}`);
  return module.render(view, lang, flags);
}
