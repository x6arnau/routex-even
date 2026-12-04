// Dev-only simulator smoke protocol (v1 plan, slice 0). Each click advances one step; every
// result is logged as `[routex] smoke ...` so tests/hud/scenarios/smoke.ts can read it back.
import {
  CreateStartUpPageContainer,
  ImageContainerProperty,
  ImageRawDataUpdate,
  MenuContainerProperty,
  MenuItemProperty,
  OsEventTypeList,
  RebuildPageContainer,
  TextContainerProperty,
  type EvenAppBridge,
  type EvenHubEvent,
} from '@evenrealities/even_hub_sdk';
import { rlog } from '../glasses/log';
import { renderPng } from '../map/quantize';
import { DEV_SENTINEL } from './sentinel';

const W = 576;
const H = 288;

function evt(id: number): TextContainerProperty {
  // Invisible full-screen capture layer (hud-design §6 `evt`).
  return new TextContainerProperty({
    containerID: id, containerName: 'evt', xPosition: 0, yPosition: 0, width: W, height: H,
    borderWidth: 0, paddingLength: 0, content: ' ', isEventCapture: 1,
  });
}

function text(id: number, name: string, y: number, content: string, extra: Partial<TextContainerProperty> = {}) {
  return new TextContainerProperty({
    containerID: id, containerName: name, xPosition: 8, yPosition: y, width: 560, height: 40,
    borderWidth: 0, paddingLength: 4, content, isEventCapture: 0, ...extra,
  });
}

async function checker(width: number, height: number, cell: number): Promise<number[]> {
  return renderPng(width, height, (ctx) => {
    for (let y = 0; y < height; y += cell) {
      for (let x = 0; x < width; x += cell) {
        if (((x / cell) + (y / cell)) % 2 === 0) {
          ctx.fillStyle = '#fff';
          ctx.fillRect(x, y, cell, cell);
        }
      }
    }
    ctx.strokeStyle = '#888';
    ctx.lineWidth = 2;
    ctx.strokeRect(1, 1, width - 2, height - 2);
  });
}

async function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | 'timeout'> {
  return Promise.race([p, new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), ms))]);
}

export async function runSmoke(bridge: EvenAppBridge): Promise<void> {
  rlog(`smoke start ${DEV_SENTINEL.length}`);
  let step = 0;
  let busy = false;

  const steps: Array<() => Promise<void>> = [
    // 1. Boot card (text only) — created once with createStartUpPageContainer.
    async () => {
      const result = await bridge.createStartUpPageContainer(new CreateStartUpPageContainer({
        containerTotalNum: 2,
        textObject: [evt(1), text(2, 'hdr', 100, 'Routex smoke · click to continue')],
      }));
      rlog(`smoke step=boot create=${String(result)}`);
      rlog('ready mode=smoke');
    },
    // 2. Images: 64×64 arrow + 288×144 minimap, walk-family geometry.
    async () => {
      const ok = await bridge.rebuildPageContainer(new RebuildPageContainer({
        containerTotalNum: 4,
        textObject: [evt(1), text(2, 'hdr', 0, 'Images: arrow 64x64 + minimap 288x144')],
        imageObject: [
          new ImageContainerProperty({ containerID: 3, containerName: 'arrow', xPosition: 16, yPosition: 214, width: 64, height: 64 }),
          new ImageContainerProperty({ containerID: 4, containerName: 'minimap', xPosition: 288, yPosition: 144, width: 288, height: 144 }),
        ],
      }));
      rlog(`smoke step=images rebuild=${ok}`);
      await new Promise((r) => setTimeout(r, 350));
      for (const [id, name, w, h, cell] of [[3, 'arrow', 64, 64, 8], [4, 'minimap', 288, 144, 24]] as const) {
        const bytes = await checker(w, h, cell);
        const t0 = performance.now();
        const result = await bridge.updateImageRawData(new ImageRawDataUpdate({ containerID: id, containerName: name, imageData: bytes }));
        rlog(`smoke image name=${name} bytes=${bytes.length} result=${String(result)} ms=${Math.round(performance.now() - t0)}`);
      }
      rlog('smoke step=images done');
    },
    // 3. Contextual menu: the runner opens it with context_menu, moves down and clicks.
    async () => {
      const ok = await bridge.rebuildPageContainer(new RebuildPageContainer({
        containerTotalNum: 2,
        textObject: [evt(1), text(2, 'hdr', 100, 'Menu test: open the menu')],
        menuObject: new MenuContainerProperty({
          menuItems: [
            new MenuItemProperty({ itemName: 'Overview', itemID: 1 }),
            new MenuItemProperty({ itemName: 'Recalcular', itemID: 2 }),
            new MenuItemProperty({ itemName: 'Fin de ruta', itemID: 5 }),
          ],
        }),
      }));
      rlog(`smoke step=menu rebuild=${ok}`);
    },
    // 4. Brightness levels 0–4.
    async () => {
      const ok = await bridge.rebuildPageContainer(new RebuildPageContainer({
        containerTotalNum: 6,
        textObject: [
          evt(1),
          ...[0, 1, 2, 3, 4].map((level) =>
            text(2 + level, `b${level}`, 10 + level * 52, `textColor ${level} ████████ Brightness`, { textColor: level })),
        ],
      }));
      rlog(`smoke step=brightness rebuild=${ok}`);
    },
    // 5. Location API behaviour in this host.
    async () => {
      let outcome: string;
      try {
        const fix = await withTimeout(bridge.getAppLocation({ timeoutMs: 3000 }), 4000);
        outcome = fix === 'timeout' ? 'timeout' : fix === null ? 'null' : 'fix';
      } catch (error) {
        outcome = `throw:${error instanceof Error ? error.message.slice(0, 60) : 'unknown'}`;
      }
      rlog(`smoke step=location outcome=${outcome}`);
      // 6. localStorage persistence across launches.
      const key = 'routex.smoke.launches';
      const before = Number(localStorage.getItem(key) ?? '0');
      localStorage.setItem(key, String(before + 1));
      let bridgeValue = '';
      try {
        bridgeValue = await bridge.getLocalStorage(key);
        await bridge.setLocalStorage(key, String(before + 1));
      } catch {
        bridgeValue = 'throw';
      }
      rlog(`smoke step=storage local=${before} bridge=${bridgeValue || 'empty'}`);
      rlog('smoke done');
    },
  ];

  const advance = async () => {
    if (busy || step >= steps.length) return;
    busy = true;
    try {
      await steps[step++]();
    } catch (error) {
      rlog(`smoke error step=${step} ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      busy = false;
    }
  };

  bridge.onEvenHubEvent((event: EvenHubEvent) => {
    const menuId = event.menuItemClickEvent?.itemID;
    if (menuId !== undefined) {
      rlog(`menu item=${menuId}`);
      return;
    }
    const sys = event.sysEvent?.eventType;
    const item = event.listEvent ?? event.textEvent ?? event.sysEvent;
    const kind = event.listEvent ? 'list' : event.textEvent ? 'text' : event.sysEvent ? 'sys' : 'other';
    rlog(`smoke event kind=${kind} type=${String(item?.eventType)}`);
    if (sys === OsEventTypeList.LONG_PRESS_EVENT || sys === OsEventTypeList.LONG_PRESS_RELEASE_EVENT) return;
    if (item && (item.eventType === OsEventTypeList.CLICK_EVENT || item.eventType === undefined)) void advance();
  });

  await advance();
}
