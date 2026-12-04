import { describe, expect, it } from 'vitest';
import {
  activeBanner,
  BANNER_DWELL_MS,
  clearBanner,
  createBannerQueue,
  pushBanner,
  tickBanners,
  toBannerView,
  type BannerItem,
  type BannerPriority,
} from '../../../src/glasses/banners';
import { menuFor, menuItems, screenHasMenu, toMenuContainer } from '../../../src/glasses/menu';
import { SCREEN_IDS } from '../../../src/glasses/types';
import { utf8Bytes } from '../../../src/glasses/utils';
import { MenuContainerProperty, MenuItemProperty, validateEvenHubPageContainerMenu } from '@evenrealities/even_hub_sdk';

describe('contextual menu', () => {
  it('has items 1–5 in order, each ≤ 32 UTF-8 bytes in ES and EN', () => {
    for (const lang of ['es', 'en'] as const) {
      const items = menuItems(lang);
      expect(items.map((i) => i.itemID)).toEqual([1, 2, 3, 4, 5]);
      for (const item of items) expect(utf8Bytes(item.itemName)).toBeLessThanOrEqual(32);
    }
    expect(menuItems('es').map((i) => i.itemName)).toEqual(['Vista general', 'Recalcular', 'Siguiente tren', 'Avisos', 'Terminar ruta']);
    expect(menuItems('en').map((i) => i.itemName)).toEqual(['Overview', 'Reroute', 'Next train', 'Alerts', 'End route']);
  });

  it('is present on S4–S10 and S5, absent on S1–S3, S11, S12', () => {
    const withMenu = SCREEN_IDS.filter(screenHasMenu);
    expect(withMenu).toEqual(['walk', 'overview', 'approach', 'platform', 'onBoard', 'transfer', 'exit']);
    expect(menuFor('home', 'es')).toBeUndefined();
    expect(menuFor('system', 'en')).toBeUndefined();
  });

  it('builds SDK class instances that pass SDK validation', () => {
    const container = toMenuContainer(menuItems('es'));
    expect(container).toBeInstanceOf(MenuContainerProperty);
    container.menuItems!.forEach((m) => expect(m).toBeInstanceOf(MenuItemProperty));
    expect(validateEvenHubPageContainerMenu({ menuObject: container })).toEqual({ valid: true });
  });
});

const item = (id: string, priority: BannerPriority, extra: Partial<BannerItem> = {}): BannerItem => ({
  id,
  priority,
  msg: { key: 'walk.offRoute' },
  color: 4,
  ...extra,
});

describe('banner queue', () => {
  it('higher priority pre-empts immediately; a pre-empted P2–P4 returns when it clears', () => {
    let q = createBannerQueue();
    q = pushBanner(q, item('offroute', 4), 0);
    q = pushBanner(q, item('tight', 3), 500);
    expect(activeBanner(q)?.id).toBe('tight');
    expect(q.waiting.map((w) => w.id)).toEqual(['offroute']);
    q = clearBanner(q, 'tight', 1_000);
    expect(activeBanner(q)).toBeNull(); // P4 is lower than P3: it returns after the P3's 4 s dwell
    q = tickBanners(q, 500 + BANNER_DWELL_MS);
    expect(activeBanner(q)?.id).toBe('offroute');
  });

  it('a lower-priority successor waits for the 4 s dwell', () => {
    let q = createBannerQueue();
    q = pushBanner(q, item('tight', 3), 0);
    q = pushBanner(q, item('gps', 7), 100);
    expect(activeBanner(q)?.id).toBe('tight');
    q = clearBanner(q, 'tight', 1_000);
    expect(activeBanner(q)).toBeNull(); // 1 s after the P3 appeared: P7 must wait
    q = tickBanners(q, BANNER_DWELL_MS - 1);
    expect(activeBanner(q)).toBeNull();
    q = tickBanners(q, BANNER_DWELL_MS);
    expect(activeBanner(q)?.id).toBe('gps');
  });

  it('drops a pre-empted timed banner (P5–P7)', () => {
    let q = createBannerQueue();
    q = pushBanner(q, item('near', 5), 0);
    q = pushBanner(q, item('offroute', 4), 1_000);
    q = clearBanner(q, 'offroute', 10_000);
    expect(activeBanner(q)).toBeNull();
    expect(q.waiting).toHaveLength(0);
  });

  it('same priority: newest wins', () => {
    let q = createBannerQueue();
    q = pushBanner(q, item('svc1', 6), 0);
    q = pushBanner(q, item('svc2', 6), 100);
    expect(activeBanner(q)?.id).toBe('svc2');
  });

  it('P1 pre-empts anything at once and ignores dwell', () => {
    let q = createBannerQueue();
    q = pushBanner(q, item('svc', 2), 0);
    q = pushBanner(q, item('getOff', 1, { bordered: true }), 10);
    expect(activeBanner(q)?.id).toBe('getOff');
    expect(toBannerView(activeBanner(q))).toEqual({ msg: { key: 'walk.offRoute' }, color: 4, bordered: true });
  });

  it('expires timed banners: P5 4 s, P6 8 s, P2 30 s, or the item duration', () => {
    let q = createBannerQueue();
    q = pushBanner(q, item('svc', 6), 0);
    q = tickBanners(q, 7_999);
    expect(activeBanner(q)?.id).toBe('svc');
    q = tickBanners(q, 8_000);
    expect(activeBanner(q)).toBeNull();

    q = pushBanner(createBannerQueue(), item('route', 2), 0);
    q = tickBanners(q, 29_999);
    expect(activeBanner(q)?.id).toBe('route');
    expect(activeBanner(tickBanners(q, 30_000))).toBeNull();

    q = pushBanner(createBannerQueue(), item('missed', 3, { durationMs: 6_000 }), 0);
    expect(activeBanner(tickBanners(q, 6_000))).toBeNull();

    q = pushBanner(createBannerQueue(), item('offroute', 4), 0);
    expect(activeBanner(tickBanners(q, 600_000))?.id).toBe('offroute'); // condition-based
  });

  it('pushing the same id updates the content in place', () => {
    let q = createBannerQueue();
    q = pushBanner(q, item('tight', 3, { msg: { key: 'alert.tight', params: { n: 3 } } }), 0);
    q = pushBanner(q, item('tight', 3, { msg: { key: 'alert.tight', params: { n: 2 } } }), 60_000);
    expect(activeBanner(q)?.msg.params).toEqual({ n: 2 });
    expect(q.current?.shownAt).toBe(0);
  });
});
