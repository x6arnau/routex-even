// Contextual menu (hud-design §10): the same five items, in the same order, on every navigation
// screen (S4–S10, S5, S4t, S5t, the S8 P1 rebuild). Omitted on S1–S3, S11 and S12, which clears it.
import { MenuContainerProperty, MenuItemProperty } from '@evenrealities/even_hub_sdk';
import { t, type Lang } from '../i18n';
import type { MenuItem, ScreenId } from './types';
import { MENU_ITEM_BYTES, truncateBytes } from './utils';

export const MENU_ITEM = {
  overview: 1,
  reroute: 2,
  nextTrain: 3,
  alerts: 4,
  endRoute: 5,
} as const;

export type MenuItemId = (typeof MENU_ITEM)[keyof typeof MENU_ITEM];

const KEYS = ['menu.1', 'menu.2', 'menu.3', 'menu.4', 'menu.5'] as const;

export function menuItems(lang: Lang): MenuItem[] {
  return KEYS.map((key, i) => ({ itemID: i + 1, itemName: truncateBytes(t(lang, key), MENU_ITEM_BYTES) }));
}

const NAV_SCREENS: ReadonlySet<ScreenId> = new Set<ScreenId>([
  'walk', 'overview', 'approach', 'platform', 'onBoard', 'transfer', 'exit',
]);

/** Whether a screen carries the contextual menu (testing §2.9). */
export function screenHasMenu(screen: ScreenId): boolean {
  return NAV_SCREENS.has(screen);
}

/** Menu for a screen, or undefined (= no menuObject = cleared on rebuild). */
export function menuFor(screen: ScreenId, lang: Lang): MenuItem[] | undefined {
  return screenHasMenu(screen) ? menuItems(lang) : undefined;
}

export function toMenuContainer(items: readonly MenuItem[]): MenuContainerProperty {
  return new MenuContainerProperty({
    menuItems: items.map((item) => new MenuItemProperty({ itemID: item.itemID, itemName: item.itemName })),
  });
}

export function isMenuItemId(value: number): value is MenuItemId {
  return Number.isInteger(value) && value >= 1 && value <= 5;
}
