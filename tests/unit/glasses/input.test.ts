import {
  List_ItemEvent,
  MenuItemClickEvent,
  OsEventTypeList,
  Sys_ItemEvent,
  Text_ItemEvent,
  type EvenHubEvent,
} from '@evenrealities/even_hub_sdk';
import { describe, expect, it } from 'vitest';
import { InputMapper, MENU_CLICK_GUARD_MS, SWIPE_THROTTLE_MS } from '../../../src/glasses/input';

function mapper() {
  const clock = { now: 10_000 };
  return { clock, input: new InputMapper(() => clock.now) };
}

const sys = (eventType?: OsEventTypeList): EvenHubEvent => ({ sysEvent: new Sys_ItemEvent({ eventType }) });
const text = (eventType?: OsEventTypeList): EvenHubEvent => ({ textEvent: new Text_ItemEvent({ containerID: 1, containerName: 'evt', eventType }) });
const list = (eventType: OsEventTypeList | undefined, index: number): EvenHubEvent => ({
  listEvent: new List_ItemEvent({ containerID: 10, containerName: 'list', currentSelectItemIndex: index, eventType }),
});
const menu = (itemID: number): EvenHubEvent => ({ menuItemClickEvent: new MenuItemClickEvent({ itemID }) });

describe('InputMapper', () => {
  it('treats CLICK_EVENT and an undefined eventType as click on text, list and sys events', () => {
    const { input } = mapper();
    expect(input.map(sys(undefined))).toEqual({ type: 'click' });
    expect(input.map(sys(OsEventTypeList.CLICK_EVENT))).toEqual({ type: 'click' });
    expect(input.map(text(undefined))).toEqual({ type: 'click' });
    expect(input.map(text(OsEventTypeList.CLICK_EVENT))).toEqual({ type: 'click' });
    expect(input.map(list(undefined, 2))).toEqual({ type: 'click', listIndex: 2 });
    expect(input.map(list(OsEventTypeList.CLICK_EVENT, 0))).toEqual({ type: 'click', listIndex: 0 });
  });

  it('reads a list click without currentSelectItemIndex as index 0 (omitted protobuf default)', () => {
    const { input } = mapper();
    const event = { listEvent: { containerID: 10, containerName: 'list' } } as unknown as EvenHubEvent;
    expect(input.map(event)).toEqual({ type: 'click', listIndex: 0 });
  });

  it('maps double click, long press pair, foreground and exit events', () => {
    const { input } = mapper();
    expect(input.map(text(OsEventTypeList.DOUBLE_CLICK_EVENT))).toEqual({ type: 'doubleClick' });
    expect(input.map(sys(OsEventTypeList.DOUBLE_CLICK_EVENT))).toEqual({ type: 'doubleClick' });
    expect(input.map(sys(OsEventTypeList.LONG_PRESS_EVENT))).toEqual({ type: 'longPress' });
    expect(input.map(sys(OsEventTypeList.LONG_PRESS_RELEASE_EVENT))).toEqual({ type: 'longPressRelease' });
    expect(input.map(sys(OsEventTypeList.FOREGROUND_ENTER_EVENT))).toEqual({ type: 'foregroundEnter' });
    expect(input.map(sys(OsEventTypeList.FOREGROUND_EXIT_EVENT))).toEqual({ type: 'foregroundExit' });
    expect(input.map(sys(OsEventTypeList.SYSTEM_EXIT_EVENT))).toEqual({ type: 'systemExit' });
    expect(input.map(sys(OsEventTypeList.ABNORMAL_EXIT_EVENT))).toEqual({ type: 'systemExit', abnormal: true });
    expect(input.map(sys(OsEventTypeList.IMU_DATA_REPORT))).toEqual({ type: 'none' });
    expect(input.map({})).toEqual({ type: 'none' });
    expect(input.map({ audioEvent: { audioPcm: new Uint8Array() } } as unknown as EvenHubEvent)).toEqual({ type: 'none' });
  });

  it('maps menu selections and drops a click within 350 ms after one', () => {
    const { clock, input } = mapper();
    expect(input.map(menu(3))).toEqual({ type: 'menu', itemID: 3 });
    clock.now += MENU_CLICK_GUARD_MS - 1;
    expect(input.map(sys(undefined))).toEqual({ type: 'none' });
    clock.now += 2;
    expect(input.map(sys(undefined))).toEqual({ type: 'click' });
  });

  it('a menu event wins over a gesture in the same payload', () => {
    const { input } = mapper();
    expect(input.map({ ...menu(5), ...sys(undefined) })).toEqual({ type: 'menu', itemID: 5 });
  });

  it('throttles swipes to one per 300 ms', () => {
    const { clock, input } = mapper();
    expect(input.map(text(OsEventTypeList.SCROLL_BOTTOM_EVENT))).toEqual({ type: 'down' });
    clock.now += SWIPE_THROTTLE_MS - 1;
    expect(input.map(text(OsEventTypeList.SCROLL_TOP_EVENT))).toEqual({ type: 'none' });
    clock.now += 1;
    expect(input.map(text(OsEventTypeList.SCROLL_TOP_EVENT))).toEqual({ type: 'up' });
    // Clicks are never throttled.
    expect(input.map(text(undefined))).toEqual({ type: 'click' });
    expect(input.map(text(undefined))).toEqual({ type: 'click' });
  });
});
