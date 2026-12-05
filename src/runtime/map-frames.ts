// Map frames for the HUD (architecture §2.4, §6.4–6.5; hud-design S4 / S5 / §12): fills the
// view's minimap (S4/S6) and overview tiles (S5) from the journey state. Compose never waits for
// tiles: it gets the newest finished frame, and a redraw runs in the background (tile loading +
// raster + PNG) and asks for a render when it is done. One minimap and one overview draw at a
// time.
//
// - Page entry (another screen family was filled in between, or no fill for PAGE_GAP_MS, e.g.
//   after text-only frames) starts a new visit: until a frame drawn during this
//   visit is ready, no frame is returned (an earlier visit's frame, or one still being drawn from
//   it, would flash the wrong place); a draw still running from the earlier visit is followed at
//   once by a reason=first draw at the current position.
// - Minimap: redraw on page entry, then only when shouldRedraw allows it (moved > 4 px or turned
//   > 6°, or the scene changed: route, heading mode, frozen marker, entrance, next maneuver) and
//   at least the adaptive interval (3 s; 6 s / 10 s when image sends are slow) since the last frame.
//   Frozen (GPS lost) → one hollow-marker frame, then none.
// - Overview: drawn on open and on a zoom / scene change; while moving at most one refresh per
//   10 s (none when sends are very slow); only the tiles whose bytes changed are new (the session
//   dedupes the rest), the tile under the user first.
// - Prefetch: once per chosen itinerary, the ICGC z16 tiles around its walk legs (never
//   OpenFreeMap: its terms only allow user-initiated bulk downloads).
// - Logs (no coordinates, no tile x/y): `minimap frame n= reason= moved= turned= dtMs= tiles=
//   src= heading= frozen= entrance= bytes= ms=`, `overview frame n= reason= zoom= changed= first=
//   dtMs= tiles= src= streets=`, `tiles prefetch n=`.
import type { LatLon } from '../../shared/types';
import { DEFAULT_CONFIG, type EngineConfig } from '../engine/config';
import { pointAt } from '../engine/geo';
import { activeHeading } from '../engine/heading';
import { currentPosition, entrancePoint, legAt } from '../engine/journey';
import { legModel, nextManeuverIndex } from '../engine/progress';
import type { JourneyState } from '../engine/types';
import type { HudScreenView, MapImageView } from '../glasses/types';
import { BASE_Z, tilesForBox, toWorld, type TileId, type WorldPx } from '../map/mercator';
import { minimapIntervalMs, minimapTiles, renderMinimapPng, sceneKey, shouldRedraw, type FrameMeta, type MinimapInput, type RedrawDecision } from '../map/minimap';
import {
  diffTiles,
  drawOverview,
  hashBytes,
  keepsPin,
  OVERVIEW_MIN_INTERVAL_MS,
  OVERVIEW_NAMES,
  overviewTiles,
  overviewViewport,
  splitOverview,
  userTileIndex,
  type OverviewInput,
  type OverviewPin,
} from '../map/overview';
import type { DecodedTile, TileLoader, TileSourceId } from '../map/tiles';
import { monotonicNow } from './clock';

/** No fill for this long = the map page was left: the next fill is a page entry. */
export const PAGE_GAP_MS = 2_000;
/** Prefetch corridor half-size (z16 px) and cap. */
const PREFETCH_PX = 200;
const PREFETCH_MAX = 60;

export interface MapFramesDeps {
  loader: TileLoader | null;
  requestRender(): void;
  log(line: string): void;
  warn(line: string): void;
  realNow?: () => number;
  /** Median image send time (session), for the adaptive cadence. */
  medianSendMs?: () => number | null;
  cfg?: EngineConfig;
}

interface MinimapFrame {
  png: number[];
  meta: FrameMeta;
}

interface OverviewFrame {
  pngs: [number[], number[], number[], number[]];
  hashes: number[];
  meta: FrameMeta;
  userTile: number | null;
}

function fnvString(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16);
}

function fmtDt(ms: number): string {
  return Number.isFinite(ms) ? String(Math.round(ms)) : '-';
}

function creditOf(tiles: readonly DecodedTile[], fallback: TileSourceId | null): TileSourceId {
  if (tiles.some((t) => t.source === 'icgc')) return 'icgc';
  if (tiles.some((t) => t.source === 'ofm')) return 'ofm';
  return fallback ?? 'icgc';
}

/** The walk leg's remaining route from the user's progress point (hud-design S4: passed route not drawn). */
function remainingOf(points: LatLon[], geomPointAt: (s: number) => LatLon, cum: number[], fromM: number): LatLon[] {
  const out: LatLon[] = [geomPointAt(fromM)];
  for (let i = 0; i < points.length; i++) if (cum[i] > fromM) out.push(points[i]);
  return out;
}

/** Where the walk-family marker sits: the snapped point on route, the raw (smoothed) fix when off it. */
function userPoint(state: JourneyState): LatLon | undefined {
  const offRoute = state.name === 'REROUTING' || state.offRoute?.off === true || state.reroute?.failedAt !== undefined;
  if (!offRoute && state.walk?.legIndex === state.legIndex && state.walk.position) return state.walk.position;
  return currentPosition(state) ?? state.walk?.position;
}

/** Minimap scene from the engine state (S4 / S6). Null when there is no walk leg. */
export function minimapInputFrom(state: JourneyState, view: { screen: 'walk' | 'approach'; minimap: MapImageView }, cfg: EngineConfig = DEFAULT_CONFIG): { input: MinimapInput; routeId: string } | null {
  const leg = legAt(state);
  if (!leg || leg.mode !== 'WALK') return null;
  const model = legModel(leg, cfg);
  const geom = model.geom;
  const progressM = state.walk?.legIndex === state.legIndex ? state.walk.progressM : 0;
  const user = userPoint(state) ?? leg.from.location;
  const mi = nextManeuverIndex(model.maneuvers, progressM, cfg);
  const maneuver = mi >= 0 ? model.maneuvers[mi] : undefined;
  const entrance = view.screen === 'approach' ? entrancePoint(state) : undefined;
  const heading = activeHeading(state.heading);
  const input: MinimapInput = {
    user,
    ...(heading !== undefined ? { headingDeg: heading } : {}),
    routeAhead: remainingOf(geom.points, (s) => pointAt(geom, s), geom.cum, progressM),
    routeOffsetM: progressM,
    ...(maneuver && maneuver.type !== 'arrive' && maneuver.type !== 'enter_station' ? { nextManeuver: pointAt(geom, maneuver.alongM) } : {}),
    ...(entrance ? { entrance } : {}),
    frozen: view.minimap.status === 'frozen',
  };
  return { input, routeId: `${state.itinerary?.id ?? '-'}:${state.legIndex}:${fnvString(leg.geometry)}` };
}

/** Overview scene: the remaining legs (current walk leg from the progress point). */
export function overviewInputFrom(state: JourneyState, zoom: number, credit: TileSourceId, cfg: EngineConfig = DEFAULT_CONFIG): { input: OverviewInput; routeId: string } | null {
  const it = state.itinerary;
  if (!it) return null;
  const legs: OverviewInput['legs'] = [];
  it.legs.forEach((leg, i) => {
    if (i < state.legIndex) return;
    const geom = legModel(leg, cfg).geom;
    if (i === state.legIndex && leg.mode === 'WALK') {
      const progressM = state.walk?.legIndex === i ? state.walk.progressM : 0;
      legs.push({ mode: 'WALK', points: remainingOf(geom.points, (s) => pointAt(geom, s), geom.cum, progressM), offsetM: progressM });
    } else {
      legs.push({ mode: leg.mode === 'SUBWAY' ? 'SUBWAY' : 'WALK', points: geom.points });
    }
  });
  const user = userPoint(state);
  const heading = activeHeading(state.heading);
  const input: OverviewInput = {
    ...(user ? { user } : {}),
    ...(heading !== undefined ? { headingDeg: heading } : {}),
    stale: state.gps.state === 'lost',
    legs,
    destination: it.legs[it.legs.length - 1].to.location,
    zoom,
    credit,
  };
  return { input, routeId: `${it.id}:${state.legIndex}` };
}

export class MapFrames {
  private minimap: MinimapFrame | null = null;
  private minimapBusy = false;
  private minimapSeenAt = Number.NEGATIVE_INFINITY;
  private minimapFrames = 0;
  /** Visit serial (bumped on page entry) and the visit the shown frame was drawn in. */
  private minimapVisit = 0;
  private minimapReadyVisit = -1;
  private overview: OverviewFrame | null = null;
  private overviewBusy = false;
  private overviewSeenAt = Number.NEGATIVE_INFINITY;
  private overviewFrames = 0;
  private overviewVisit = 0;
  private overviewReadyVisit = -1;
  /** The pinned overview viewport (route + zoom it belongs to, and a serial for the frame key). */
  private pin: { base: string; pin: OverviewPin; id: number; visit: number } | null = null;
  private prefetchedFor: string | null = null;
  /** The map family of the last fill (S4/S6 share the minimap; S5 the overview). */
  private lastFamily: 'minimap' | 'overview' | null = null;
  private readonly realNow: () => number;
  private readonly cfg: EngineConfig;

  constructor(private readonly deps: MapFramesDeps) {
    this.realNow = deps.realNow ?? monotonicNow;
    this.cfg = deps.cfg ?? DEFAULT_CONFIG;
  }

  /** The view with the newest map frames; schedules a redraw when the policy asks for one. */
  fill(view: HudScreenView, state: JourneyState, zoom = 0): HudScreenView {
    this.maybePrefetch(state);
    const family = view.screen === 'walk' || view.screen === 'approach' ? 'minimap' : view.screen === 'overview' ? 'overview' : null;
    if (family !== this.lastFamily) {
      // Another screen came in between (S5 → S4 → S5 within PAGE_GAP_MS too): a new visit.
      if (family === 'minimap') this.minimapSeenAt = Number.NEGATIVE_INFINITY;
      if (family === 'overview') this.overviewSeenAt = Number.NEGATIVE_INFINITY;
      this.lastFamily = family;
    }
    if ((view.screen === 'walk' || view.screen === 'approach') && view.minimap) {
      const png = this.fillMinimap({ screen: view.screen, minimap: view.minimap }, state);
      return { ...view, minimap: { ...view.minimap, png } };
    }
    if (view.screen === 'overview') {
      const frame = this.fillOverview(state, zoom);
      if (!frame) return view;
      const [nw, ne, sw, se] = frame.pngs;
      return {
        ...view,
        tiles: [
          { status: 'ready', png: nw },
          { status: 'ready', png: ne },
          { status: 'ready', png: sw },
          { status: 'ready', png: se },
        ],
        ...(frame.userTile !== null ? { userTile: OVERVIEW_NAMES[frame.userTile] } : {}),
      };
    }
    return view;
  }

  // ─────────────────────────── minimap ───────────────────────────

  private fillMinimap(view: { screen: 'walk' | 'approach'; minimap: MapImageView }, state: JourneyState): number[] | null {
    const now = this.realNow();
    if (now - this.minimapSeenAt > PAGE_GAP_MS) this.minimapVisit += 1;
    this.minimapSeenAt = now;
    // No frame of this visit yet: draw one at once (reason=first) and show nothing until it lands.
    const fresh = this.minimapReadyVisit !== this.minimapVisit;
    const shown = () => (fresh ? null : (this.minimap?.png ?? null));
    const scene = minimapInputFrom(state, view, this.cfg);
    if (!scene) return shown();
    const key = sceneKey(scene.input, scene.routeId);
    const world = toWorld(scene.input.user, BASE_Z);
    const next = { world, ...(scene.input.headingDeg !== undefined ? { headingDeg: scene.input.headingDeg } : {}), key, frozen: scene.input.frozen };
    const interval = fresh ? 0 : minimapIntervalMs(this.deps.medianSendMs?.() ?? null);
    const decision = shouldRedraw(fresh ? null : (this.minimap?.meta ?? null), next, now, interval);
    if (decision.redraw && !this.minimapBusy) {
      void this.drawMinimap(scene.input, { at: now, world, ...(next.headingDeg !== undefined ? { headingDeg: next.headingDeg } : {}), key }, decision, this.minimapVisit);
    }
    return shown();
  }

  private async drawMinimap(input: MinimapInput, meta: FrameMeta, decision: RedrawDecision, visit: number): Promise<void> {
    this.minimapBusy = true;
    const started = this.realNow();
    try {
      const ids = minimapTiles(input);
      const tiles = await this.load(ids);
      const png = renderMinimapPng(input, tiles);
      this.minimap = { png, meta };
      this.minimapReadyVisit = visit;
      this.minimapFrames += 1;
      this.deps.log(
        `minimap frame n=${this.minimapFrames} reason=${decision.reason ?? '-'} moved=${decision.movedPx.toFixed(1)} turned=${decision.turnedDeg.toFixed(1)} dtMs=${fmtDt(decision.dtMs)} tiles=${tiles.length}/${ids.length} src=${creditOf(tiles, this.deps.loader?.source ?? null)} heading=${input.headingDeg === undefined ? 'north' : 'up'} frozen=${input.frozen ? 1 : 0} entrance=${input.entrance ? 1 : 0} bytes=${png.length} ms=${Math.round(this.realNow() - started)}`,
      );
      this.deps.requestRender();
    } catch (error) {
      this.deps.warn(`minimap draw failed${error instanceof Error ? ` (${error.message})` : ''}`);
    } finally {
      this.minimapBusy = false;
    }
  }

  // ─────────────────────────── overview ───────────────────────────

  private fillOverview(state: JourneyState, zoom: number): OverviewFrame | null {
    const now = this.realNow();
    if (now - this.overviewSeenAt > PAGE_GAP_MS) this.overviewVisit += 1;
    this.overviewSeenAt = now;
    const entering = this.overviewReadyVisit !== this.overviewVisit;
    const scene = overviewInputFrom(state, zoom, this.deps.loader?.source ?? 'icgc', this.cfg);
    if (!scene) return entering ? null : this.overview;
    const input = scene.input;
    // Pinned viewport: kept while the user stays inside the inner box (same route and zoom), so
    // a refresh changes only the tiles where the marker was and is; refit on page entry.
    const base = `${scene.routeId}|z${zoom}`;
    if (this.pin?.visit !== this.overviewVisit || this.pin.base !== base || !keepsPin(input, this.pin.pin)) {
      const fresh = overviewViewport(input);
      this.pin = { base, pin: { centre: fresh.transform.centre, displayZ: fresh.displayZ }, id: (this.pin?.id ?? 0) + 1, visit: this.overviewVisit };
    }
    const pin = this.pin.pin;
    const vp = overviewViewport(input, pin);
    const world = input.user ? toWorld(input.user, BASE_Z) : vp.transform.centre;
    // Movement is judged in overview screen pixels (z16 px × scale).
    const scaled = { x: world.x * vp.transform.scale, y: world.y * vp.transform.scale };
    const key = `${base}|pin${this.pin.id}|${input.headingDeg === undefined ? 'north' : 'course'}|${input.stale ? 'stale' : 'live'}`;
    const median = this.deps.medianSendMs?.() ?? null;
    const live = median === null || median <= 1_500;
    const prev = this.overview?.meta ?? null;
    const interval = entering || (prev && prev.key !== key) ? 0 : OVERVIEW_MIN_INTERVAL_MS;
    const decision = shouldRedraw(entering ? null : prev, { world: scaled, ...(input.headingDeg !== undefined ? { headingDeg: input.headingDeg } : {}), key, frozen: input.stale || !live }, now, interval);
    if (decision.redraw && !this.overviewBusy) {
      void this.drawOverview(input, pin, { at: now, world: scaled, ...(input.headingDeg !== undefined ? { headingDeg: input.headingDeg } : {}), key }, decision, entering, this.overviewVisit);
      if (prev?.key !== key) return null;
    }
    // No frame of this visit yet (including one still drawing from an earlier visit): nothing.
    return entering ? null : this.overview;
  }

  private async drawOverview(input: OverviewInput, pin: OverviewPin, meta: FrameMeta, decision: RedrawDecision, entering: boolean, visit: number): Promise<void> {
    this.overviewBusy = true;
    try {
      const vp = overviewViewport(input, pin);
      const ids = overviewTiles(vp);
      const tiles = await this.load(ids);
      const credit = creditOf(tiles, this.deps.loader?.source ?? null);
      const raster = drawOverview({ ...input, credit }, vp, tiles);
      const pngs = splitOverview(raster);
      const prevHashes = entering ? null : (this.overview?.hashes ?? null);
      const changed = diffTiles(prevHashes, pngs);
      const userTile = userTileIndex(input, vp);
      this.overview = { pngs, hashes: pngs.map(hashBytes), meta, userTile };
      this.overviewReadyVisit = visit;
      this.overviewFrames += 1;
      this.deps.log(
        `overview frame n=${this.overviewFrames} reason=${decision.reason ?? '-'} zoom=${input.zoom} changed=${changed.length ? changed.map((i) => OVERVIEW_NAMES[i]).join(',') : 'none'} first=${userTile === null ? '-' : OVERVIEW_NAMES[userTile]} dtMs=${fmtDt(decision.dtMs)} tiles=${tiles.length}/${ids.length} src=${credit} streets=${vp.tileZ === null ? 0 : 1}`,
      );
      this.deps.requestRender();
    } catch (error) {
      this.deps.warn(`overview draw failed${error instanceof Error ? ` (${error.message})` : ''}`);
    } finally {
      this.overviewBusy = false;
    }
  }

  // ─────────────────────────── tiles ───────────────────────────

  private async load(ids: readonly TileId[]): Promise<DecodedTile[]> {
    if (!this.deps.loader || !ids.length) return [];
    return this.deps.loader.loadAll(ids);
  }

  private maybePrefetch(state: JourneyState): void {
    const it = state.itinerary;
    const loader = this.deps.loader;
    if (!loader || !it || this.prefetchedFor === it.id) return;
    if (state.name !== 'WALK' && state.name !== 'AT_STATION') return;
    this.prefetchedFor = it.id;
    const ids = new Map<string, TileId>();
    for (const leg of it.legs) {
      if (leg.mode !== 'WALK') continue;
      const geom = legModel(leg, this.cfg).geom;
      for (let s = 0; s <= geom.length; s += 60) {
        const w: WorldPx = toWorld(pointAt(geom, s), BASE_Z);
        for (const t of tilesForBox({ minX: w.x - PREFETCH_PX, minY: w.y - PREFETCH_PX, maxX: w.x + PREFETCH_PX, maxY: w.y + PREFETCH_PX }, BASE_Z, BASE_Z)) {
          ids.set(`${t.x}/${t.y}`, t);
        }
      }
    }
    const list = [...ids.values()].slice(0, PREFETCH_MAX);
    this.deps.log(`tiles prefetch n=${list.length}`);
    void loader.prefetch(list).catch(() => undefined);
  }
}
