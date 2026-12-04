// HudRenderState → SDK page payload. Only SDK class instances are created (strict tsc and the
// host mapper both need them). Text is cut to the byte limit for create/rebuild.
import {
  ImageContainerProperty,
  ListContainerProperty,
  ListItemContainerProperty,
  TextContainerProperty,
  type MenuContainerProperty,
} from '@evenrealities/even_hub_sdk';
import { toMenuContainer } from './menu';
import type { HudRenderState } from './types';
import { LIST_ITEM_BYTES, TEXT_BYTES_CREATE, truncateBytes } from './utils';

export interface SdkPage {
  containerTotalNum: number;
  textObject?: TextContainerProperty[];
  listObject?: ListContainerProperty[];
  imageObject?: ImageContainerProperty[];
  menuObject?: MenuContainerProperty;
}

/** Content sent for a text container: never empty (the host rejects ''), byte-capped. */
export function sendableText(value: string | undefined, maxBytes: number): string {
  const v = value === undefined || value === '' ? ' ' : value;
  return truncateBytes(v, maxBytes);
}

export function toSdkPage(state: HudRenderState): SdkPage {
  const { layout } = state;
  const textObject = layout.text.map((d) => {
    const color = state.textColors?.[d.containerName] ?? d.textColor;
    return new TextContainerProperty({
      containerID: d.containerID,
      containerName: d.containerName,
      xPosition: d.xPosition,
      yPosition: d.yPosition,
      width: d.width,
      height: d.height,
      borderWidth: d.borderWidth,
      borderColor: d.borderColor,
      borderRadius: d.borderRadius,
      paddingLength: d.paddingLength,
      isEventCapture: d.isEventCapture,
      content: sendableText(state.textContents[d.containerName], TEXT_BYTES_CREATE),
      ...(d.zOrderIndex !== undefined ? { zOrderIndex: d.zOrderIndex } : {}),
      ...(color !== undefined ? { textColor: color } : {}),
    });
  });
  const listObject = layout.list.map((d) => {
    const items = (state.listItems?.[d.containerName] ?? []).slice(0, 20).map((s) => truncateBytes(s || ' ', LIST_ITEM_BYTES));
    const itemName = items.length ? items : [' '];
    return new ListContainerProperty({
      containerID: d.containerID,
      containerName: d.containerName,
      xPosition: d.xPosition,
      yPosition: d.yPosition,
      width: d.width,
      height: d.height,
      borderWidth: d.borderWidth,
      borderColor: d.borderColor,
      borderRadius: d.borderRadius,
      paddingLength: d.paddingLength,
      isEventCapture: d.isEventCapture,
      ...(d.zOrderIndex !== undefined ? { zOrderIndex: d.zOrderIndex } : {}),
      itemContainer: new ListItemContainerProperty({
        itemCount: itemName.length,
        itemWidth: d.itemWidth,
        isItemSelectBorderEn: d.isItemSelectBorderEn,
        itemName,
      }),
    });
  });
  const imageObject = layout.image.map(
    (d) =>
      new ImageContainerProperty({
        containerID: d.containerID,
        containerName: d.containerName,
        xPosition: d.xPosition,
        yPosition: d.yPosition,
        width: d.width,
        height: d.height,
        ...(d.zOrderIndex !== undefined ? { zOrderIndex: d.zOrderIndex } : {}),
      }),
  );
  return {
    containerTotalNum: textObject.length + listObject.length + imageObject.length,
    ...(textObject.length ? { textObject } : {}),
    ...(listObject.length ? { listObject } : {}),
    ...(imageObject.length ? { imageObject } : {}),
    ...(state.menu?.length ? { menuObject: toMenuContainer(state.menu) } : {}),
  };
}

/**
 * What forces a rebuild: geometry/borders (layout), list items and the menu. Text content and
 * text colours are upgrades. Two states with the same signature share the page.
 */
export function pageSignature(state: HudRenderState): string {
  return JSON.stringify([state.layout, state.listItems ?? null, state.menu ?? null]);
}
