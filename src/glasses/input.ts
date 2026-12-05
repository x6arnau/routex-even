// SDK events → HudCommand (hud-design §7, architecture §6.6). Pure apart from the injected clock.
// - CLICK_EVENT often arrives as eventType `undefined` (on textEvent, listEvent or sysEvent).
// - Swipes are throttled to one per 300 ms.
// - A click within 350 ms after a menu selection is dropped: the tap that closes the OS menu
//   must not also act on the page.
// - listEvent carries the highlighted index (absent = 0: protobuf omits default values).
import { OsEventTypeList, type EvenHubEvent } from '@evenrealities/even_hub_sdk';

export type HudCommand =
  | { type: 'click'; listIndex?: number }
  | { type: 'doubleClick' }
  | { type: 'up' }
  | { type: 'down' }
  | { type: 'longPress' }
  | { type: 'longPressRelease' }
  | { type: 'menu'; itemID: number }
  | { type: 'foregroundEnter' }
  | { type: 'foregroundExit' }
  /** SYSTEM_EXIT_EVENT, or ABNORMAL_EXIT_EVENT (`abnormal`). */
  | { type: 'systemExit'; abnormal?: boolean }
  | { type: 'none' };

export const SWIPE_THROTTLE_MS = 300;
export const MENU_CLICK_GUARD_MS = 350;

export class InputMapper {
  private lastSwipeAt = Number.NEGATIVE_INFINITY;
  private lastMenuAt = Number.NEGATIVE_INFINITY;

  constructor(private readonly now: () => number = () => Date.now()) {}

  map(event: EvenHubEvent): HudCommand {
    const at = this.now();

    const itemID = event.menuItemClickEvent?.itemID;
    if (itemID !== undefined && itemID !== null) {
      this.lastMenuAt = at;
      return { type: 'menu', itemID: Number(itemID) };
    }

    const item = event.listEvent ?? event.textEvent ?? event.sysEvent;
    if (!item) return { type: 'none' };
    const raw = item.eventType as unknown;
    const type = raw === undefined || raw === null ? OsEventTypeList.CLICK_EVENT : (raw as OsEventTypeList);

    switch (type) {
      case OsEventTypeList.CLICK_EVENT: {
        if (at - this.lastMenuAt < MENU_CLICK_GUARD_MS) return { type: 'none' };
        if (!event.listEvent) return { type: 'click' };
        // Index 0 is the protobuf default and is omitted from the payload (simulator 0.9.5).
        const index = event.listEvent.currentSelectItemIndex;
        return { type: 'click', listIndex: index === undefined || index === null ? 0 : Number(index) };
      }
      case OsEventTypeList.DOUBLE_CLICK_EVENT:
        return { type: 'doubleClick' };
      case OsEventTypeList.SCROLL_TOP_EVENT:
      case OsEventTypeList.SCROLL_BOTTOM_EVENT:
        if (at - this.lastSwipeAt < SWIPE_THROTTLE_MS) return { type: 'none' };
        this.lastSwipeAt = at;
        return { type: type === OsEventTypeList.SCROLL_TOP_EVENT ? 'up' : 'down' };
      case OsEventTypeList.LONG_PRESS_EVENT:
        return { type: 'longPress' };
      case OsEventTypeList.LONG_PRESS_RELEASE_EVENT:
        return { type: 'longPressRelease' };
      case OsEventTypeList.FOREGROUND_ENTER_EVENT:
        return { type: 'foregroundEnter' };
      case OsEventTypeList.FOREGROUND_EXIT_EVENT:
        return { type: 'foregroundExit' };
      case OsEventTypeList.SYSTEM_EXIT_EVENT:
        return { type: 'systemExit' };
      case OsEventTypeList.ABNORMAL_EXIT_EVENT:
        return { type: 'systemExit', abnormal: true };
      default:
        return { type: 'none' };
    }
  }
}
