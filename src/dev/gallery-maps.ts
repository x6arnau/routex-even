// Dev gallery map frames (slice 9): the gallery's view models carry no journey, so their map
// images are drawn by the real renderer (map/minimap.ts, map/overview.ts) from the
// espanya-sagrada plan fixture and the recorded tiles (tests/fixtures/tiles): the S4 minimap a
// third of the way along the first walk, S6 near its end with the entrance, the S5 overview of
// the whole trip (zoom 0, route only at that scale) or, for the walk-only variant, of that walk
// with its streets; the `zoom1` variant draws the same trip at zoom 1. Frames are cached per
// screen / heading mode / marker state / zoom.
// Only reached through `if (import.meta.env.DEV) await import(...)`.
import type { Itinerary, LatLon } from '../../shared/types';
import { bearingAt, decodeGeom, pointAt, type LineGeom } from '../engine/geo';
import type { HudScreenView } from '../glasses/types';
import { minimapTiles, renderMinimapPng, type MinimapInput } from '../map/minimap';
import { drawOverview, overviewTiles, overviewViewport, splitOverview, type OverviewInput } from '../map/overview';
import { MemoryTileStore, TileLoader } from '../map/tiles';
import { fixtureTileFetcher } from './fixture-tiles';
import { DEV_SENTINEL } from './sentinel';

export const GALLERY_MAPS_MARKER = DEV_SENTINEL;

const PLAN = import.meta.glob<{ data: Itinerary[] }>('../../tests/fixtures/expected/plan/espanya-sagrada.json', { import: 'default' });

function remaining(geom: LineGeom, s: number): LatLon[] {
  return [pointAt(geom, s), ...geom.points.filter((_, i) => geom.cum[i] > s)];
}

export async function galleryMapDecorator(): Promise<(view: HudScreenView, variant?: string) => Promise<HudScreenView>> {
  const load = Object.values(PLAN)[0];
  const it = (await load()).data[0];
  const walk = it.legs[0];
  const geom = decodeGeom(walk.geometry);
  const loader = new TileLoader({ fetcher: fixtureTileFetcher(), store: new MemoryTileStore(200) });
  const cache = new Map<string, HudScreenView>();

  return async (view, variant) => {
    if ((view.screen === 'walk' || view.screen === 'approach') && view.minimap && !view.minimap.png) {
      const key = `${view.screen}:${view.headingSource}:${view.minimap.status}`;
      const hit = cache.get(key);
      if (hit && (hit.screen === 'walk' || hit.screen === 'approach')) return { ...view, minimap: hit.minimap };
      const s = geom.length * (view.screen === 'approach' ? 0.82 : 0.35);
      const next = (walk.steps ?? []).find((step) => step.type !== 'depart' && step.type !== 'arrive' && step.type !== 'enter_station');
      const input: MinimapInput = {
        user: pointAt(geom, s),
        ...(view.headingSource !== 'none' ? { headingDeg: bearingAt(geom, s) } : {}),
        routeAhead: remaining(geom, s),
        ...(next && view.screen === 'walk' ? { nextManeuver: next.location } : {}),
        ...(view.screen === 'approach' ? { entrance: geom.points[geom.points.length - 1] } : {}),
        frozen: view.minimap.status === 'frozen',
      };
      const png = renderMinimapPng(input, await loader.loadAll(minimapTiles(input)));
      const filled = { ...view, minimap: { ...view.minimap, png } };
      cache.set(key, filled);
      return filled;
    }
    if (view.screen === 'overview' && view.tiles.some((t) => !t.png)) {
      const zoom = variant === 'zoom1' ? 1 : 0;
      const key = `overview:${view.walkOnly ? 'walk' : 'trip'}:${zoom}`;
      const hit = cache.get(key);
      if (hit && hit.screen === 'overview') return { ...view, tiles: hit.tiles };
      const s = geom.length * 0.3;
      const legs: OverviewInput['legs'] = view.walkOnly
        ? [{ mode: 'WALK', points: remaining(geom, s) }]
        : it.legs.map((leg, i) => ({ mode: leg.mode === 'SUBWAY' ? 'SUBWAY' : 'WALK', points: i === 0 ? remaining(geom, s) : decodeGeom(leg.geometry).points }));
      const input: OverviewInput = {
        user: pointAt(geom, s),
        headingDeg: bearingAt(geom, s),
        stale: false,
        legs,
        destination: view.walkOnly ? geom.points[geom.points.length - 1] : it.legs[it.legs.length - 1].to.location,
        zoom,
        credit: 'icgc',
      };
      const vp = overviewViewport(input);
      const pngs = splitOverview(drawOverview(input, vp, await loader.loadAll(overviewTiles(vp))));
      const filled: HudScreenView = { ...view, tiles: [0, 1, 2, 3].map((i) => ({ status: 'ready' as const, png: pngs[i] })) as typeof view.tiles };
      cache.set(key, filled);
      return filled;
    }
    return view;
  };
}
