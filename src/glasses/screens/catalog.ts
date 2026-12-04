// Every screen × variant in a fixed order (S1 first, S12 last): the dev gallery, the page-budget
// tests and the README screenshots all read this list. Not imported by production code.
import type { HudScreenView, RenderFlags, ScreenId } from '../types';
import { VARIANTS as APPROACH } from './approach';
import { VARIANTS as ARRIVED } from './arrived';
import type { ScreenVariant } from './common';
import { VARIANTS as DESTINATIONS } from './destinations';
import { VARIANTS as EXIT } from './exit';
import { VARIANTS as HOME } from './home';
import { SCREENS } from './index';
import { VARIANTS as ON_BOARD } from './on-board';
import { VARIANTS as OVERVIEW } from './overview';
import { VARIANTS as PLATFORM } from './platform';
import { VARIANTS as ROUTE_OPTIONS } from './route-options';
import { VARIANTS as SYSTEM } from './system';
import { VARIANTS as TRANSFER } from './transfer';
import { VARIANTS as WALK } from './walk';

const BY_SCREEN: Record<ScreenId, () => ReadonlyArray<ScreenVariant<HudScreenView>>> = {
  home: HOME,
  destinations: DESTINATIONS,
  routeOptions: ROUTE_OPTIONS,
  walk: WALK,
  overview: OVERVIEW,
  approach: APPROACH,
  platform: PLATFORM,
  onBoard: ON_BOARD,
  transfer: TRANSFER,
  exit: EXIT,
  arrived: ARRIVED,
  system: SYSTEM,
};

export interface GalleryItem {
  screen: ScreenId;
  /** S-number, e.g. `S4`. */
  code: string;
  variant: string;
  title: string;
  view: HudScreenView;
  flags?: RenderFlags;
}

export function galleryItems(): GalleryItem[] {
  return SCREENS.flatMap((module) =>
    BY_SCREEN[module.id]().map((v) => ({
      screen: module.id,
      code: module.code,
      variant: v.name,
      title: v.title,
      view: v.view,
      ...(v.flags ? { flags: v.flags } : {}),
    })),
  );
}
