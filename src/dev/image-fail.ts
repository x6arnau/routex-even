// Dev `images=fail` (slice 9, hud-design §13): a bridge wrapper for the HUD session whose image
// sends fail with `imageException` (no bridge call) for the first `failN` sends, or all of them,
// so the real health state machine runs: 3 failures → S4t / S5t, recovery probes with back-off,
// images again once sends work. Logs `dev image fail n=<k>` per failed send. Only reached through
// `if (import.meta.env.DEV) await import(...)`.
import { ImageRawDataUpdateResult, type ImageRawDataUpdate } from '@evenrealities/even_hub_sdk';
import type { BridgeLike } from '../glasses/session';
import { rlog } from '../glasses/log';
import { DEV_SENTINEL } from './sentinel';

export const IMAGE_FAIL_MARKER = DEV_SENTINEL;

export function failingImages(bridge: BridgeLike, failN?: number): BridgeLike {
  let failed = 0;
  return {
    createStartUpPageContainer: (c) => bridge.createStartUpPageContainer(c),
    rebuildPageContainer: (c) => bridge.rebuildPageContainer(c),
    textContainerUpgrade: (c) => bridge.textContainerUpgrade(c),
    async updateImageRawData(data: ImageRawDataUpdate) {
      if (failN === undefined || failed < failN) {
        failed += 1;
        rlog(`dev image fail n=${failed}`);
        return ImageRawDataUpdateResult.imageException;
      }
      return bridge.updateImageRawData(data);
    },
  };
}
