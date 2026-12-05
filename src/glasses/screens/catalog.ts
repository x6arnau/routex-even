// Every screen × variant in a fixed order (S1 first, S12 last): the dev gallery, the page-budget
// tests and the README screenshots all read this list. Not imported by production code.
import type { Lang } from '../../i18n';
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

/** Variants that carry feed text (alerts) take the HUD language; the rest ignore it. */
const BY_SCREEN: Record<ScreenId, (lang: Lang) => ReadonlyArray<ScreenVariant<HudScreenView>>> = {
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

interface EngineSnapshot {
  id: string;
  title: string;
  view: HudScreenView;
}

/** Views produced by the real engine (tests/unit/gallery/build-gallery.test.ts), in walkthrough order. */
const ENGINE_SNAPSHOTS = import.meta.glob<EngineSnapshot>('../../../tests/fixtures/screens/*.json', { eager: true, import: 'default' });
const ENGINE_ORDER = [
  'route-options', 'walk-start', 'walk-prepare', 'approach', 'approach-entrance', 'platform-l3', 'onboard-l3',
  'onboard-getoff', 'transfer', 'platform-l5', 'onboard-l5', 'exit', 'walk-final', 'arrived',
];

export function engineGalleryItems(): GalleryItem[] {
  const codes = new Map(SCREENS.map((m) => [m.id, m.code]));
  const rank = (id: string) => (ENGINE_ORDER.includes(id) ? ENGINE_ORDER.indexOf(id) : ENGINE_ORDER.length);
  return Object.values(ENGINE_SNAPSHOTS)
    .slice()
    .sort((a, b) => rank(a.id) - rank(b.id) || a.id.localeCompare(b.id))
    .map((snap) => ({
      screen: snap.view.screen,
      code: codes.get(snap.view.screen) ?? '',
      variant: `${snap.id}:engine`,
      title: snap.title,
      view: snap.view,
    }));
}

/**
 * Builder VARIANTS first (S1 … S12), then the engine-produced views (`<id>:engine`). `lang` picks
 * the example alert texts (the Worker serves alerts in the requested language); ids and order do
 * not depend on it.
 */
export function galleryItems(lang: Lang = 'es'): GalleryItem[] {
  return [...builderItems(lang), ...engineGalleryItems()];
}

function builderItems(lang: Lang): GalleryItem[] {
  return SCREENS.flatMap((module) =>
    BY_SCREEN[module.id](lang).map((v) => ({
      screen: module.id,
      code: module.code,
      variant: v.name,
      title: v.title,
      view: v.view,
      ...(v.flags ? { flags: v.flags } : {}),
    })),
  );
}
