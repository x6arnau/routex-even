// Map raster (slice 9): PNG encoding, deterministic minimap / overview output for a fixed input
// (FNV hash of the PNG bytes), brightness hierarchy, and frames that fit the page budget.
import { validateEvenHubPageContainer } from '@evenrealities/even_hub_sdk';
import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import { toSdkPage } from '../../../src/glasses/page';
import { renderScreen } from '../../../src/glasses/screens';
import { VARIANTS as OVERVIEW_VARIANTS } from '../../../src/glasses/screens/overview';
import { VARIANTS as WALK_VARIANTS } from '../../../src/glasses/screens/walk';
import type { OverviewView, WalkView } from '../../../src/glasses/types';
import { BASE_Z, toWorld } from '../../../src/map/mercator';
import { drawMinimap, minimapTiles, renderMinimapPng, type MinimapInput } from '../../../src/map/minimap';
import { creditText, drawOverview, hashBytes, overviewTiles, overviewViewport, splitOverview, type OverviewInput } from '../../../src/map/overview';
import { t } from '../../../src/i18n';
import { encodeGreyPng, GreyRaster, project, textWidth } from '../../../src/map/render';
import { decodePolyline } from '../../../shared/polyline';
import { FIRST_WALK, fixtureTiles, PLAN } from './helpers';

/** FNV-1a of the minimap PNG for MINIMAP_INPUT (update deliberately when the style changes). */
const MINIMAP_HASH = 0x40066703;

const AT = Math.floor(FIRST_WALK.length * 0.3);
const MINIMAP_INPUT: MinimapInput = {
  user: FIRST_WALK[AT],
  headingDeg: 45,
  routeAhead: FIRST_WALK.slice(AT),
  nextManeuver: FIRST_WALK[Math.min(FIRST_WALK.length - 1, AT + 3)],
  frozen: false,
};

function decode(png: number[]): PNG {
  return PNG.sync.read(Buffer.from(png));
}

describe('encodeGreyPng', () => {
  it('writes an 8-bit greyscale PNG with level × 17 samples', () => {
    const levels = new Uint8Array([0, 1, 15, 7, 0, 3]);
    const png = decode(encodeGreyPng(levels, 3, 2));
    expect([png.width, png.height]).toEqual([3, 2]);
    // pngjs expands grey to RGBA.
    const greys = Array.from({ length: 6 }, (_, i) => png.data[i * 4]);
    expect(greys).toEqual([0, 17, 255, 119, 0, 51]);
  });
});

describe('GreyRaster primitives', () => {
  it('draws capsules, dashes and text within bounds, max-blended', () => {
    const r = new GreyRaster(40, 20);
    r.line(-10, 10, 50, 10, 3, 5);
    r.line(20, 0, 20, 19, 1, 2); // dimmer line does not darken the brighter one
    expect(r.data[10 * 40 + 20]).toBe(5);
    const dashed = new GreyRaster(100, 5);
    dashed.polyline([0, 2.5, 100, 2.5], 1, 15, [4, 6]);
    const row = Array.from(dashed.data.subarray(2 * 100, 3 * 100));
    expect(row.filter((v) => v === 15).length).toBeGreaterThan(30);
    expect(row.filter((v) => v === 0).length).toBeGreaterThan(30);
    const t = new GreyRaster(60, 10);
    t.text('ICGC · © OSM', 59, 1, 4, 'right');
    expect(t.lit()).toBeGreaterThan(40);
    expect(textWidth('N')).toBe(5);
  });
});

describe('minimap', () => {
  it('is deterministic for a fixed input and fixture tiles', () => {
    const tiles = fixtureTiles(minimapTiles(MINIMAP_INPUT));
    expect(tiles.length).toBeGreaterThan(0);
    const a = renderMinimapPng(MINIMAP_INPUT, tiles);
    const b = renderMinimapPng(MINIMAP_INPUT, fixtureTiles(minimapTiles(MINIMAP_INPUT)));
    expect(a).toEqual(b);
    const png = decode(a);
    expect([png.width, png.height]).toEqual([288, 144]);
    expect(`0x${hashBytes(a).toString(16)}`).toBe(`0x${MINIMAP_HASH.toString(16)}`);
  });

  it('draws the route and the marker at full brightness and the streets dim', () => {
    const r = drawMinimap(MINIMAP_INPUT, fixtureTiles(minimapTiles(MINIMAP_INPUT)));
    const count = (pred: (v: number) => boolean) => r.data.filter(pred).length;
    expect(count((v) => v === 15)).toBeGreaterThan(200); // route dashes, marker, ring
    expect(count((v) => v >= 1 && v <= 3)).toBeGreaterThan(500); // streets + cone
    expect(count((v) => v > 6 && v < 15)).toBe(0); // nothing in between: no noise
    // Heading-up: the ▲ at (144, 108).
    let marker = 0;
    for (let y = 100; y < 116; y++) for (let x = 138; x < 151; x++) if (r.data[y * 288 + x] === 15) marker++;
    expect(marker).toBeGreaterThan(30);
  });

  it('north-up without a heading: ● at the centre and N at the top', () => {
    const north = { ...MINIMAP_INPUT, headingDeg: undefined };
    const r = drawMinimap(north, []);
    expect(r.data[72 * 288 + 144]).toBe(15);
    let topN = 0;
    for (let y = 0; y < 18; y++) for (let x = 136; x < 152; x++) if (r.data[y * 288 + x] > 0) topN++;
    expect(topN).toBeGreaterThan(8);
  });

  it('frozen: hollow marker', () => {
    const r = drawMinimap({ ...MINIMAP_INPUT, frozen: true }, []);
    expect(r.data[104 * 288 + 144]).toBe(0); // inside the hollow ▲
    expect(drawMinimap(MINIMAP_INPUT, []).data[104 * 288 + 144]).toBe(15);
  });

  it('places the route start on the user and the entrance as a framed M', () => {
    const withEntrance = { ...MINIMAP_INPUT, entrance: FIRST_WALK[FIRST_WALK.length - 1] };
    const r = drawMinimap(withEntrance, []);
    const t = { centre: toWorld(MINIMAP_INPUT.user, BASE_Z), anchor: { x: 144, y: 108 }, scale: 1, rotationDeg: 45 };
    const [ex, ey] = project(t, toWorld(withEntrance.entrance, BASE_Z));
    if (ex > 8 && ex < 280 && ey > 8 && ey < 136) {
      let frame = 0;
      for (let y = Math.round(ey) - 8; y <= Math.round(ey) + 8; y++) for (let x = Math.round(ex) - 8; x <= Math.round(ex) + 8; x++) if (r.data[y * 288 + x] === 15) frame++;
      expect(frame).toBeGreaterThan(30);
    }
  });
});

describe('overview', () => {
  const legs: OverviewInput['legs'] = PLAN.legs.map((l, i) => ({ mode: l.mode === 'SUBWAY' ? 'SUBWAY' : 'WALK', points: i === 0 ? FIRST_WALK.slice(AT) : decodePolyline(l.geometry, 6) }));
  const base: OverviewInput = { user: FIRST_WALK[AT], headingDeg: 45, stale: false, legs, destination: PLAN.legs[PLAN.legs.length - 1].to.location, zoom: 0, credit: 'icgc' };

  it('zoom 0 fits the whole remaining trip (route only at that scale); zoom 1/2 use z15/z16 tiles', () => {
    const fit = overviewViewport(base);
    expect(fit.displayZ).toBeLessThan(13.5);
    expect(fit.tileZ).toBeNull();
    expect(overviewTiles(fit)).toEqual([]);
    expect(overviewViewport({ ...base, zoom: 1 }).tileZ).toBe(15);
    expect(overviewViewport({ ...base, zoom: 2 }).tileZ).toBe(16);
    // A walk-only trip fits at street scale.
    const walkOnly = overviewViewport({ ...base, legs: [legs[0]], destination: FIRST_WALK[FIRST_WALK.length - 1] });
    expect(walkOnly.tileZ).not.toBeNull();
  });

  it('every point of the fitted route is on the canvas', () => {
    const vp = overviewViewport(base);
    for (const leg of legs) {
      for (const p of leg.points) {
        const [x, y] = project(vp.transform, toWorld(p, BASE_Z));
        expect(x).toBeGreaterThanOrEqual(0);
        expect(x).toBeLessThanOrEqual(576);
        expect(y).toBeGreaterThanOrEqual(0);
        expect(y).toBeLessThanOrEqual(248);
      }
    }
  });

  it('splits into four 288 × 124 PNGs, credit in SE, deterministic', () => {
    const input = { ...base, zoom: 1 };
    const vp = overviewViewport(input);
    const draw = () => splitOverview(drawOverview(input, vp, fixtureTiles(overviewTiles(vp))));
    const a = draw();
    expect(a.map(hashBytes)).toEqual(draw().map(hashBytes));
    for (const png of a) expect([decode(png).width, decode(png).height]).toEqual([288, 124]);
    const r = drawOverview(input, vp, []);
    let credit = 0;
    for (let y = 236; y < 248; y++) for (let x = 470; x < 576; x++) if (r.data[y * 576 + x] === 4) credit++;
    expect(credit).toBeGreaterThan(30);
    const ofm = drawOverview({ ...input, credit: 'ofm' }, vp, []);
    expect(hashBytes(ofm.crop(288, 124, 288, 124).toPng())).not.toBe(hashBytes(r.crop(288, 124, 288, 124).toPng()));
  });
});

describe('overview credit', () => {
  it('matches the copy table (overview.credit.*, hud-design §14) in both languages', () => {
    for (const lang of ['es', 'en'] as const) {
      expect(creditText('icgc')).toBe(t(lang, 'overview.credit.icgc'));
      expect(creditText('ofm')).toBe(t(lang, 'overview.credit.ofm'));
    }
  });
});

describe('frames in the page budget', () => {
  it('S4 with a real minimap and S5 with four real tiles validate as SDK pages', () => {
    const walk = WALK_VARIANTS()[0].view as WalkView;
    const minimap = renderMinimapPng(MINIMAP_INPUT, fixtureTiles(minimapTiles(MINIMAP_INPUT)));
    const s4 = renderScreen({ ...walk, minimap: { status: 'ready', png: minimap } }, 'es', { sprites: { straight: [1, 2, 3] } });
    expect(s4.images.minimap).toEqual(minimap);
    expect(validateEvenHubPageContainer(toSdkPage(s4))).toEqual({ valid: true });
    expect(toSdkPage(s4).imageObject?.length).toBe(2);

    const overview = OVERVIEW_VARIANTS()[0].view as OverviewView;
    const vp = overviewViewport({ ...overviewInputFor(), zoom: 1 });
    const pngs = splitOverview(drawOverview({ ...overviewInputFor(), zoom: 1 }, vp, fixtureTiles(overviewTiles(vp))));
    const s5 = renderScreen({ ...overview, tiles: pngs.map((png) => ({ status: 'ready' as const, png })) as OverviewView['tiles'], userTile: 'tileSW' }, 'en');
    const page = toSdkPage(s5);
    expect(validateEvenHubPageContainer(page)).toEqual({ valid: true });
    expect(page.imageObject?.length).toBe(4);
    expect((page.textObject?.length ?? 0) + (page.listObject?.length ?? 0)).toBeLessThanOrEqual(8);
    expect(s5.imagePriority).toEqual(['tileSW']);
    for (const name of ['tileNW', 'tileNE', 'tileSW', 'tileSE']) {
      const d = s5.layout.image.find((c) => c.containerName === name)!;
      const png = decode(s5.images[name]!);
      expect([png.width, png.height]).toEqual([d.width, d.height]);
    }
  });
});

function overviewInputFor(): OverviewInput {
  return {
    user: FIRST_WALK[AT],
    stale: false,
    legs: [{ mode: 'WALK', points: FIRST_WALK.slice(AT) }],
    destination: FIRST_WALK[FIRST_WALK.length - 1],
    zoom: 0,
    credit: 'icgc',
  };
}
