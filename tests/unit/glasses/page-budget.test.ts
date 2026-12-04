// Page budget for every screen builder × variant × language (testing §2.9, hud-design §6).
import {
  ImageContainerProperty,
  ListContainerProperty,
  MenuContainerProperty,
  TextContainerProperty,
  validateEvenHubPageContainer,
} from '@evenrealities/even_hub_sdk';
import { getTextWidth } from '@evenrealities/pretext';
import { describe, expect, it } from 'vitest';
import { ALL_LAYOUTS } from '../../../src/glasses/layouts';
import { screenHasMenu } from '../../../src/glasses/menu';
import { toSdkPage } from '../../../src/glasses/page';
import { renderScreen, SCREENS } from '../../../src/glasses/screens';
import { galleryItems } from '../../../src/glasses/screens/catalog';
import { SCREEN_IDS, type HudRenderState, type HudScreenView, type RenderFlags } from '../../../src/glasses/types';
import { innerWidth, linesFor, utf8Bytes } from '../../../src/glasses/utils';
import { ARROW_KINDS } from '../../../src/map/arrows';

const LANGS = ['es', 'en'] as const;
const FAKE_SPRITES: RenderFlags['sprites'] = Object.fromEntries(ARROW_KINDS.map((k) => [k, [137, 80, 78, 71]]));

interface Case {
  id: string;
  view: HudScreenView;
  flags?: RenderFlags;
}

function longCases(): Case[] {
  const longName = 'Molí Nou | Ciutat Cooperativa Molí Nou | Ciutat Cooperativa';
  return [
    {
      id: 'destinations:20items',
      view: {
        screen: 'destinations',
        now: 0,
        mode: 'recent',
        items: Array.from({ length: 20 }, (_, i) => ({ kind: 'recent' as const, name: `${longName} ${i}`, distanceM: 12_345 })),
      },
    },
    {
      id: 'home:longResume',
      view: {
        screen: 'home',
        now: 0,
        items: [{ kind: 'resume', place: longName }, { kind: 'saved' }, { kind: 'recent' }, { kind: 'search' }, { kind: 'end' }],
        info: { journey: { place: longName, eta: 0 }, metroAlerts: 12, gpsAccuracyM: 150, offline: true },
      },
    },
    {
      id: 'system:hugeAlert',
      view: {
        screen: 'system',
        now: 0,
        variant: 'alertDetail',
        index: 3,
        moving: false,
        alerts: [{ lines: ['L1', 'L2', 'L3', 'L4', 'L5'], header: longName.repeat(3), description: 'Obras. '.repeat(400), source: 'TMB', updatedAt: 0 }],
      },
    },
  ];
}

function allCases(): Case[] {
  const fromGallery = galleryItems().map((item) => ({ id: `${item.screen}:${item.variant}`, view: item.view, flags: item.flags }));
  // Every walk/overview variant also in text-only mode.
  const textOnly = galleryItems()
    .filter((item) => (item.screen === 'walk' || item.screen === 'approach' || item.screen === 'overview') && !item.flags?.textOnly)
    .map((item) => ({ id: `${item.screen}:${item.variant}:textOnly`, view: item.view, flags: { textOnly: true } }));
  return [...fromGallery, ...textOnly, ...longCases()];
}

function check(state: HudRenderState, view: HudScreenView): void {
  const page = toSdkPage(state);
  const texts = page.textObject ?? [];
  const lists = page.listObject ?? [];
  const images = page.imageObject ?? [];

  // Class instances only.
  texts.forEach((t) => expect(t).toBeInstanceOf(TextContainerProperty));
  lists.forEach((l) => expect(l).toBeInstanceOf(ListContainerProperty));
  images.forEach((i) => expect(i).toBeInstanceOf(ImageContainerProperty));
  if (page.menuObject) expect(page.menuObject).toBeInstanceOf(MenuContainerProperty);

  // Counts.
  expect(images.length).toBeLessThanOrEqual(4);
  expect(texts.length + lists.length).toBeLessThanOrEqual(8);
  expect(page.containerTotalNum).toBe(texts.length + lists.length + images.length);

  // Exactly one capture container.
  const all = [...texts, ...lists, ...images] as Array<{ isEventCapture?: number; containerID?: number; containerName?: string; zOrderIndex?: number; xPosition?: number; yPosition?: number; width?: number; height?: number }>;
  expect(all.filter((c) => c.isEventCapture === 1)).toHaveLength(1);

  // Unique ids and names; inside the canvas.
  expect(new Set(all.map((c) => c.containerID)).size).toBe(all.length);
  expect(new Set(all.map((c) => c.containerName)).size).toBe(all.length);
  for (const c of all) {
    expect(c.xPosition! >= 0 && c.yPosition! >= 0).toBe(true);
    expect(c.xPosition! + c.width!).toBeLessThanOrEqual(576);
    expect(c.yPosition! + c.height!).toBeLessThanOrEqual(288);
  }
  for (const i of images) {
    expect(i.width!).toBeGreaterThanOrEqual(20);
    expect(i.width!).toBeLessThanOrEqual(288);
    expect(i.height!).toBeGreaterThanOrEqual(20);
    expect(i.height!).toBeLessThanOrEqual(144);
  }

  // zOrderIndex all-or-none, unique.
  const z = all.map((c) => c.zOrderIndex).filter((v) => v !== undefined);
  expect(z.length === 0 || z.length === all.length).toBe(true);
  expect(new Set(z).size).toBe(z.length);

  // Borders and colours.
  for (const c of [...texts, ...lists]) {
    expect(c.borderWidth ?? 0).toBeGreaterThanOrEqual(0);
    expect(c.borderWidth ?? 0).toBeLessThanOrEqual(5);
    expect(c.borderColor ?? 0).toBeLessThanOrEqual(15);
    expect(c.borderRadius ?? 0).toBeLessThanOrEqual(10);
  }
  for (const t of texts) {
    if (t.textColor !== undefined) expect([0, 1, 2, 3, 4]).toContain(t.textColor);
    // Text: ≤ 999 bytes, fits its box (lines × 27 px, each line within the inner width).
    const content = t.content ?? '';
    expect(utf8Bytes(content)).toBeLessThanOrEqual(999);
    expect(content).not.toMatch(/\{[a-zA-Z:]+\}/);
    if (t.containerName === 'evt') continue;
    const px = innerWidth(t.width!, t.paddingLength!, t.borderWidth);
    const maxLines = linesFor(t.height!, t.paddingLength!, t.borderWidth);
    const contentLines = content.split('\n');
    expect(contentLines.length, `${t.containerName} lines`).toBeLessThanOrEqual(Math.max(1, maxLines));
    for (const l of contentLines) expect(getTextWidth(l), `${t.containerName}: "${l}"`).toBeLessThanOrEqual(px);
  }
  for (const l of lists) {
    const items = l.itemContainer?.itemName ?? [];
    expect(items.length).toBeGreaterThan(0);
    expect(items.length).toBeLessThanOrEqual(20);
    expect(l.itemContainer?.itemCount).toBe(items.length);
    const px = innerWidth(l.width!, l.paddingLength!, l.borderWidth);
    for (const item of items) {
      expect(utf8Bytes(item), item).toBeLessThanOrEqual(63);
      expect(getTextWidth(item), item).toBeLessThanOrEqual(px);
    }
  }

  // Menu: S4–S10 (incl. S4t/S5/S5t and the S8 P1 rebuild); none on S1–S3, S11, S12.
  if (screenHasMenu(view.screen)) {
    const items = page.menuObject?.menuItems ?? [];
    expect(items.map((m) => m.itemID)).toEqual([1, 2, 3, 4, 5]);
    for (const m of items) expect(utf8Bytes(m.itemName ?? '')).toBeLessThanOrEqual(32);
  } else {
    expect(page.menuObject).toBeUndefined();
  }

  // SDK-side validation (z-order, menu, brightness).
  expect(validateEvenHubPageContainer(page)).toEqual({ valid: true });
}

describe('page budget', () => {
  for (const c of allCases()) {
    for (const lang of LANGS) {
      it(`${c.id} [${lang}]`, () => {
        const state = renderScreen(c.view, lang, { ...c.flags, sprites: FAKE_SPRITES });
        check(state, c.view);
      });
    }
  }

  it('covers every ScreenId with at least one variant', () => {
    const covered = new Set(galleryItems().map((i) => i.screen));
    expect([...covered].sort()).toEqual([...SCREEN_IDS].sort());
    expect(SCREENS.map((s) => s.id)).toEqual(SCREEN_IDS);
  });

  it('covers the variants the HUD design lists', () => {
    const ids = new Set(galleryItems().map((i) => `${i.screen}:${i.variant}`));
    for (const id of [
      'routeOptions:loading', 'routeOptions:options', 'routeOptions:replan',
      'walk:far', 'walk:near', 'walk:now', 'walk:rerouting', 'walk:offroute', 'walk:text',
      'overview:map', 'overview:text',
      'approach:ok', 'approach:onlyJust', 'approach:run', 'approach:missed',
      'onBoard:normal', 'onBoard:getOff', 'onBoard:assumed', 'exit:lift',
      'system:boot', 'system:firstRun', 'system:resuming', 'system:gpsWait', 'system:offline', 'system:error',
      'system:searchHint', 'system:alertDetail', 'system:endConfirm',
    ]) {
      expect(ids.has(id), id).toBe(true);
    }
  });

  it('variant names are unique per screen and view models are plain JSON', () => {
    const ids = galleryItems().map((i) => `${i.screen}:${i.variant}`);
    expect(new Set(ids).size).toBe(ids.length);
    for (const item of galleryItems()) expect(JSON.parse(JSON.stringify(item.view))).toEqual(item.view);
  });

  it('S4t / S5t have no image containers; S4/S6 maps keep both images', () => {
    const walkText = renderScreen(galleryItems().find((i) => i.screen === 'walk' && i.variant === 'far')!.view, 'es', { textOnly: true });
    expect(walkText.layout.image).toHaveLength(0);
    expect(walkText.textContents.foot).toContain('modo texto');
    const walk = renderScreen(galleryItems().find((i) => i.screen === 'walk' && i.variant === 'far')!.view, 'es', { sprites: FAKE_SPRITES });
    expect(walk.layout.image.map((d) => d.containerName)).toEqual(['arrow', 'minimap']);
    expect(walk.images.arrow).not.toBeNull();
  });

  it('walk family shares one layout so S4 ↔ S6 needs no rebuild', () => {
    const walk = renderScreen(galleryItems().find((i) => i.variant === 'far')!.view, 'en');
    const approach = renderScreen(galleryItems().find((i) => i.screen === 'approach' && i.variant === 'ok')!.view, 'en');
    expect(approach.layout).toEqual(walk.layout);
  });

  it('every layout keeps rows, borders and capture within the rules', () => {
    for (const layout of ALL_LAYOUTS) {
      const capture = [...layout.text, ...layout.list].filter((c) => c.isEventCapture === 1);
      expect(capture, layout.key).toHaveLength(1);
      if (layout.list.length) expect(capture[0].containerName).toBe('list');
      else expect(capture[0].containerName).toBe('evt');
    }
  });
});
