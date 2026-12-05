// Dev-only screen gallery (`?gallery=1`): steps through every screen × variant from the builders'
// VARIANTS in a fixed order. Click → next item, double-tap → previous (never exits here). Swipes
// are ignored: on S1–S3 they move the firmware list highlight. Each item logs
//   [routex] gallery <i>/<n> id=<screen>:<variant> title=<human title>
// only after the session queue drained (frame complete), so the runner can screenshot right away.
// `items=<screen:variant>,…` restricts the gallery to those items, in that order (the README
// screenshot set, tests/hud/readme-screens.ts); an unknown id is logged and skipped.
import type { EvenAppBridge } from '@evenrealities/even_hub_sdk';
import { InputMapper } from '../glasses/input';
import { rlog } from '../glasses/log';
import { renderScreen } from '../glasses/screens';
import { galleryItems } from '../glasses/screens/catalog';
import { HudSession } from '../glasses/session';
import type { HudScreenView } from '../glasses/types';
import type { Lang } from '../i18n';
import { preloadArrowSprites } from '../map/arrows';
import { galleryMapDecorator } from './gallery-maps';
import type { DevParams } from './params';
import { DEV_SENTINEL } from './sentinel';

export async function runGallery(bridge: EvenAppBridge, lang: Lang, params: DevParams): Promise<void> {
  const all = galleryItems(lang);
  const byId = new Map(all.map((it) => [`${it.screen}:${it.variant}`, it]));
  const items = params.galleryIds
    ? params.galleryIds.flatMap((id) => {
        const it = byId.get(id);
        if (!it) rlog(`gallery unknown item=${id}`);
        return it ? [it] : [];
      })
    : all;
  const n = items.length;
  const sprites = await preloadArrowSprites();
  const session = new HudSession(bridge, { ignoreImageHealth: params.imageHealthIgnore });
  const views = new Map<number, HudScreenView>();
  // Real map frames (slice 9) from the espanya-sagrada plan and the recorded tiles.
  const maps = await galleryMapDecorator();

  const startId = params.galleryItem;
  let target = Math.max(0, startId ? items.findIndex((it) => `${it.screen}:${it.variant}` === startId) : 0);
  let shown = -1;
  let running = false;

  const show = async (i: number) => {
    const item = items[i];
    let view = views.get(i);
    if (!view) {
      view = await maps(item.view, item.variant);
      views.set(i, view);
    }
    await session.render(renderScreen(view, lang, { ...item.flags, sprites }));
    await session.whenIdle();
    shown = i;
    rlog(`gallery ${i + 1}/${n} id=${item.screen}:${item.variant} title=${item.title}`);
  };

  const pump = async () => {
    if (running) return;
    running = true;
    try {
      while (shown !== target) await show(target);
    } finally {
      running = false;
    }
  };

  const input = new InputMapper();
  bridge.onEvenHubEvent((event) => {
    const command = input.map(event);
    if (command.type === 'menu') {
      rlog(`menu item=${command.itemID}`);
      return;
    }
    if (command.type === 'click') {
      if (target < n - 1) target += 1;
      else rlog('gallery done');
      void pump();
    } else if (command.type === 'doubleClick') {
      if (target > 0) target -= 1;
      void pump();
    }
  });

  rlog(`gallery start items=${n} ${DEV_SENTINEL}`);
  await pump();
  rlog(`ready mode=gallery lang=${lang} items=${n}`);
}
