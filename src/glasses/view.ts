// View-model assembly (architecture §6): engine JourneyState + HUD-local UI state → the
// HudScreenView the pure screen builders render. Pure: the time comes in `ctx.now`, nothing
// reads the clock, storage or the bridge. Language-neutral (message keys and raw names only).
import type { Arrival, ExitKind, Leg, Place, StationExit } from '../../shared/types';
import { DEFAULT_CONFIG, type EngineConfig } from '../engine/config';
import { bearingDeg, haversineM, signedDeltaDeg } from '../engine/geo';
import { isActive, isInStationTransfer, legAt, realtimeKey, selectExit } from '../engine/journey';
import { currentStreet, legModel, nextManeuverIndex, stageFor } from '../engine/progress';
import {
  departureStatus,
  journeyEta,
  matchingArrivals,
  planSpeedMps,
  rideEstimate,
  rideOffsets,
  rideStops,
  scheduledArrival,
  walkSeconds,
} from '../engine/timing';
import type { JourneyState } from '../engine/types';
import { destinationEntries, type DestinationEntry, type PlacesData } from '../store/places';
import type {
  ApproachView,
  ArrivalView,
  ArrivedView,
  BannerView,
  BearingView,
  DepartureStatus,
  DestinationItem,
  ExitScreenView,
  ExitView,
  HomeItem,
  HudRenderState,
  HudScreenView,
  ManeuverView,
  OnBoardView,
  OverviewLegView,
  OverviewView,
  PlatformView,
  RouteOptionsView,
  TextColor,
  TransferView,
  WalkFamilyView,
  WalkView,
} from './types';

// ─────────────────────────── HUD-local UI state ───────────────────────────

/** Which HUD page is up. `journey` = follow the engine state (S3–S11). */
export type HudPage =
  | 'boot' | 'firstRun' | 'home' | 'destinations' | 'searchHint' | 'gpsWait' | 'error' | 'offline' | 'endConfirm' | 'journey';

export interface HudUi {
  page: HudPage;
  destMode: 'saved' | 'recent';
  /** S5 overview toggled on top of WALK / AT_STATION. */
  overview: boolean;
  /** Info card index (swipes). */
  card: number;
  errorReason?: 'generic' | 'noRoutes' | 'outOfArea' | 'upstream';
  /** S1 `Ruta terminada` note after a stale restore (slice 7). */
  homeNote?: 'ended';
  refreshing?: boolean;
  /** gpsWait: when it was shown (clock ms). */
  gpsWaitSince?: number;
  /** gpsWait: a cached fix may be used by click (set by the runtime, hud-design S12). */
  canUseLast?: boolean;
}

export function initialUi(): HudUi {
  return { page: 'boot', destMode: 'saved', overview: false, card: 0 };
}

export interface ViewContext {
  now: number;
  ui: HudUi;
  places: PlacesData;
  recents: readonly Place[];
  banner: BannerView | null;
  tmbDate: string;
  metroAlerts?: number;
  offline?: boolean;
  cfg?: EngineConfig;
}

/** S1, the boot card and the first-run card are root pages: double-tap → exit dialog. */
export function isRootPage(ui: HudUi): boolean {
  return ui.page === 'boot' || ui.page === 'firstRun' || ui.page === 'home';
}

/** S1 list items: resume + end only while a journey runs in the background. */
export function homeItems(state: JourneyState): HomeItem[] {
  const base: HomeItem[] = [{ kind: 'saved' }, { kind: 'recent' }, { kind: 'search' }];
  if (!isActive(state.name)) return base;
  return [{ kind: 'resume', place: placeName(state) }, ...base, { kind: 'end' }];
}

export function placeName(state: JourneyState): string {
  const it = state.itinerary;
  return state.destination?.name || it?.legs[it.legs.length - 1]?.to.name || '';
}

function destinationItem(entry: DestinationEntry, from: { lat: number; lon: number } | undefined): DestinationItem {
  return {
    kind: entry.kind,
    ...(entry.kind === 'favourite' || entry.kind === 'recent' ? { name: entry.place.name } : {}),
    ...(from ? { distanceM: Math.round(haversineM(from, entry.place.location)) } : {}),
  };
}

// ─────────────────────────── Journey views ───────────────────────────

function exitView(exit: StationExit | null | undefined): ExitView | null {
  if (!exit) return null;
  return { name: exit.name, kind: exit.kind as ExitKind, ...(exit.accessible ? { accessible: true } : {}) };
}

function upcoming(arrivals: readonly Arrival[], now: number): ArrivalView[] {
  return arrivals.filter((a) => a.at >= now - 30_000).map((a) => ({ at: a.at, realtime: a.realtime }));
}

/** Matching realtime arrivals for a SUBWAY leg, else its scheduled departure. */
function legArrivals(state: JourneyState, legIndex: number, leg: Leg, now: number) {
  const entry = state.arrivals[realtimeKey(legIndex, leg)];
  const matched = entry ? matchingArrivals(entry.arrivals, leg) : [];
  const list = matched.length ? matched : [scheduledArrival(leg)];
  const stale = !!entry && (entry.stale === true || now - entry.fetchedAt > 45_000);
  return { arrivals: upcoming(list, now), entry, stale, realtime: matched.length > 0 };
}

/**
 * Departure status against the target train (§14): the first arrival still reachable. Trains
 * the user can no longer reach are skipped silently (§14.3 "retarget silently"), so the list
 * returned starts at the target; `missed` only when no listed train is reachable.
 */
function departureFor(
  arrivals: readonly ArrivalView[],
  now: number,
  remainingM: number,
  speed: number,
  accessS: number,
  cfg: EngineConfig,
): { status: DepartureStatus; arrivals: ArrivalView[] } {
  const statusOf = (a: ArrivalView) => departureStatus({ departureAt: a.at, now, remainingWalkM: remainingM, walkSpeedMps: speed, stationAccessS: accessS }, cfg);
  const index = arrivals.findIndex((a) => statusOf(a) !== 'missed');
  if (index < 0) return { status: arrivals.length ? 'missed' : 'ok', arrivals: [...arrivals] };
  return { status: statusOf(arrivals[index]), arrivals: arrivals.slice(index) };
}

function bearingTo(from: { lat: number; lon: number }, to: { lat: number; lon: number }, headingDeg: number | undefined): BearingView {
  const absoluteDeg = Math.round(bearingDeg(from, to));
  return {
    relativeDeg: headingDeg === undefined ? null : Math.round(signedDeltaDeg(headingDeg, absoluteDeg)),
    absoluteDeg,
    distanceM: Math.round(haversineM(from, to)),
  };
}

function walkFamily(state: JourneyState, ctx: ViewContext, cfg: EngineConfig): WalkFamilyView {
  const now = ctx.now;
  const it = state.itinerary!;
  const leg = legAt(state)!;
  const model = legModel(leg, cfg);
  const s = state.walk?.progressM ?? 0;
  const remainingM = Math.max(0, model.geom.length - s);
  const remainingS = walkSeconds(remainingM, leg, cfg);
  const fix = state.gps.last;
  const speed = fix?.speed;
  const mi = nextManeuverIndex(model.maneuvers, s, cfg);
  const m = mi >= 0 ? model.maneuvers[mi] : undefined;
  const maneuver: ManeuverView = m
    ? {
        type: m.type,
        ...(m.direction ? { direction: m.direction } : {}),
        distanceM: Math.round(Math.max(0, m.alongM - s)),
        ...(m.street ? { street: m.street } : {}),
        stage: stageFor(m.alongM - s, speed, cfg),
      }
    : { type: 'arrive', distanceM: Math.round(remainingM), stage: stageFor(remainingM, speed, cfg) };
  const then = mi >= 0 ? model.maneuvers[mi + 1] : undefined;
  const position = state.walk?.position ?? (fix ? { lat: fix.lat, lon: fix.lon } : leg.from.location);
  const heading = fix?.heading !== undefined && (fix.speed ?? 0) >= cfg.HEADING_GPS_MIN_SPEED_MPS ? fix.heading : undefined;
  const dest = it.legs[it.legs.length - 1].to.location;
  const gpsState = state.gps.state === 'lost' ? 'lost' : state.gps.state === 'weak' ? 'weak' : 'ok';
  const street = currentStreet(model.maneuvers, s);
  return {
    now,
    remainingM: Math.round(remainingM),
    remainingS: Math.round(remainingS),
    maneuver,
    ...(street ? { currentStreet: street } : {}),
    ...(then ? { thenManeuver: { type: then.type, ...(then.direction ? { direction: then.direction } : {}), ...(thenStreet(then, state) ? { street: thenStreet(then, state) } : {}) } } : {}),
    eta: journeyEta(it, state.legIndex, now, remainingS),
    place: placeName(state),
    card: ctx.ui.card,
    banner: ctx.banner,
    headingSource: heading === undefined ? 'none' : 'gps',
    gps: {
      state: gpsState,
      ...(fix ? { accuracyM: Math.round(fix.accuracyM) } : {}),
      ...(gpsState === 'lost' && state.gps.lastGood ? { lostForS: Math.round((now - state.gps.lastGood.at) / 1000) } : {}),
    },
    destination: bearingTo(position, dest, heading),
    minimap: { status: gpsState === 'lost' ? 'frozen' : 'ready', png: null },
  };
}

/** The street of the maneuver after next; the destination name for `arrive`. */
function thenStreet(m: { type: string; street?: string }, state: JourneyState): string | undefined {
  if (m.street) return m.street;
  return m.type === 'arrive' ? placeName(state) : undefined;
}

function walkView(state: JourneyState, ctx: ViewContext, cfg: EngineConfig): WalkView {
  const base = walkFamily(state, ctx, cfg);
  const next = legAt(state, state.legIndex + 1);
  const view: WalkView = { ...base, screen: 'walk' };
  if (next?.mode === 'SUBWAY' && next.line) {
    const { arrivals, realtime } = legArrivals(state, state.legIndex + 1, next, ctx.now);
    const first = arrivals[0];
    view.nextTrain = { line: next.line, station: next.from.name, at: first?.at ?? next.start, realtime: realtime && !!first?.realtime };
  }
  return view;
}

function approachView(state: JourneyState, ctx: ViewContext, cfg: EngineConfig): ApproachView {
  const base = walkFamily(state, ctx, cfg);
  const walkLeg = legAt(state)!;
  const board = legAt(state, state.legIndex + 1)!;
  const listed = legArrivals(state, state.legIndex + 1, board, ctx.now);
  const stale = listed.stale;
  const { status, arrivals } = departureFor(listed.arrivals, ctx.now, base.remainingM, planSpeedMps(walkLeg, cfg), cfg.STATION_ACCESS_S, cfg);
  const entrance = state.entrance ?? null;
  const pos = state.walk?.position;
  return {
    ...base,
    screen: 'approach',
    station: board.from.name,
    line: board.line ?? '',
    headsign: board.headsign ?? board.to.name,
    arrivals: arrivals.slice(0, 3),
    ...(stale ? { stale: true } : {}),
    status,
    entrance: exitView(entrance),
    ...(entrance && pos && haversineM(pos, entrance.location) <= cfg.UNDERGROUND_RADIUS_M ? { nearEntrance: true } : {}),
  };
}

/** The exit to preview while riding (alighting station, street walk next). */
function predictedExit(state: JourneyState, rideIndex: number, cfg: EngineConfig): ExitView | undefined {
  const it = state.itinerary;
  const next = it?.legs[rideIndex + 1];
  if (!it || !next || next.mode !== 'WALK' || isInStationTransfer(it, rideIndex + 1, cfg)) return undefined;
  return exitView(selectExit(state, rideIndex + 1, cfg)) ?? undefined;
}

/** Line of the next SUBWAY leg when the ride ends in a transfer. */
function thenChange(state: JourneyState, rideIndex: number, cfg: EngineConfig): string | undefined {
  const it = state.itinerary;
  if (!it) return undefined;
  const next = it.legs[rideIndex + 1];
  if (next?.mode === 'SUBWAY') return next.line;
  if (next && isInStationTransfer(it, rideIndex + 1, cfg)) return it.legs[rideIndex + 2]?.line;
  return undefined;
}

function rideDeltaMs(state: JourneyState): number {
  const ride = state.ride;
  const leg = legAt(state);
  if (!ride || !leg) return 0;
  // A late train delays the arrival; an earlier one does not make later legs earlier.
  return Math.max(0, ride.t0 + ride.deltaMs - leg.start);
}

function transitBase(state: JourneyState, ctx: ViewContext) {
  return {
    now: ctx.now,
    eta: journeyEta(state.itinerary!, state.legIndex, ctx.now, null, rideDeltaMs(state)),
    place: placeName(state),
    banner: ctx.banner,
    card: ctx.ui.card,
  };
}

function platformView(state: JourneyState, ctx: ViewContext, cfg: EngineConfig): PlatformView {
  const leg = legAt(state)!;
  const all = legArrivals(state, state.legIndex, leg, ctx.now);
  const { entry, stale, realtime } = all;
  // Trains before the locked target already left (or are not the one we wait for).
  const from = state.target && state.target.legIndex === state.legIndex ? state.target.at : ctx.now - 30_000;
  const arrivals = all.arrivals.filter((a) => a.at >= from);
  return {
    ...transitBase(state, ctx),
    screen: 'platform',
    line: leg.line ?? '',
    headsign: leg.headsign ?? leg.to.name,
    arrivals: arrivals.slice(0, 3),
    ...(stale ? { stale: true } : {}),
    stopsToRide: (leg.intermediateStops?.length ?? 0) + 1,
    alightStop: leg.to.name,
    ...(predictedExit(state, state.legIndex, cfg) ? { exit: predictedExit(state, state.legIndex, cfg) } : {}),
    source: leg.agency === 'FGC' ? 'FGC' : 'TMB',
    ...(realtime && entry && !entry.error ? { updatedAt: entry.fetchedAt } : {}),
    ...(entry?.error ? { offline: true } : {}),
  };
}

function onBoardView(state: JourneyState, ctx: ViewContext, cfg: EngineConfig): OnBoardView {
  const leg = legAt(state)!;
  const ride = state.ride!;
  const est = rideEstimate(ride, rideOffsets(leg), ctx.now, cfg);
  const stops = rideStops(leg);
  const remaining = stops.slice(Math.min(est.n, est.reached + 1)).map((s) => s.name);
  const exit = predictedExit(state, state.legIndex, cfg);
  const change = thenChange(state, state.legIndex, cfg);
  return {
    ...transitBase(state, ctx),
    screen: 'onBoard',
    line: leg.line ?? '',
    nextStop: stops[est.nextIndex].name,
    stopsRemaining: est.stopsRemaining,
    alightStop: leg.to.name,
    alightAt: est.est[est.n],
    progress: { stops: est.n + 1, position: Math.round(est.position * 100) / 100 },
    remainingStops: remaining.length ? remaining : [leg.to.name],
    ...(exit ? { exit } : {}),
    ...(change ? { thenChange: change } : {}),
    ...(est.atAlight ? { getOff: 'here' as const } : est.getOff ? { getOff: 'next' as const } : {}),
    ...(ride.boarded === 'assumed' ? { assumed: true } : {}),
  };
}

function transferView(state: JourneyState, ctx: ViewContext, cfg: EngineConfig): TransferView {
  const it = state.itinerary!;
  const leg = legAt(state)!;
  const walk = it.legs[state.legIndex - 1]?.mode === 'WALK' ? it.legs[state.legIndex - 1] : undefined;
  const from = walk ? it.legs[state.legIndex - 2] : it.legs[state.legIndex - 1];
  const listed = legArrivals(state, state.legIndex, leg, ctx.now);
  const { entry, stale, realtime } = listed;
  const info = from?.to.stationId
    ? state.stations[from.to.stationId]?.transfers?.find((t) => t.fromLine === from.line && t.toLine === leg.line)
    : undefined;
  const walkS = walk ? (walk.end - walk.start) / 1000 : (info?.minTransferS ?? cfg.TRANSFER_MIN_S);
  const elapsedS = state.transferStartedAt !== undefined ? (ctx.now - state.transferStartedAt) / 1000 : 0;
  const walkM = walk?.distanceM ?? info?.walkDistanceM ?? 0;
  const remainingM = walkS > 0 ? Math.max(0, walkM * (1 - elapsedS / walkS)) : 0;
  const speed = walk ? planSpeedMps(walk, cfg) : cfg.WALK_SPEED_DEFAULT_MPS;
  const { status, arrivals } = departureFor(listed.arrivals, ctx.now, remainingM, speed, 0, cfg);
  const indoor = (walk?.steps ?? []).filter((s) => s.type === 'elevator').map(() => 'lift' as const);
  return {
    ...transitBase(state, ctx),
    screen: 'transfer',
    fromLine: from?.line ?? '',
    toLine: leg.line ?? '',
    headsign: leg.headsign ?? leg.to.name,
    arrivals: arrivals.slice(0, 3),
    ...(stale ? { stale: true } : {}),
    ...(info?.hint ? { hint: info.hint } : {}),
    walkMin: Math.max(1, Math.round(walkS / 60)),
    ...(indoor.length ? { indoorSteps: indoor } : {}),
    source: info?.source === 'curated' ? 'curated' : 'TMB',
    ...(realtime && entry && !entry.error ? { updatedAt: entry.fetchedAt } : {}),
    status,
  };
}

function exitScreenView(state: JourneyState, ctx: ViewContext, cfg: EngineConfig): ExitScreenView {
  const it = state.itinerary!;
  const walk = legAt(state)!;
  const ride = it.legs[state.legIndex - 1];
  const exit = state.exit ?? null;
  const first = walk.steps?.[0];
  const stationExits = ride?.to.stationId ? state.stations[ride.to.stationId]?.exits ?? [] : [];
  let liftAlt: ExitScreenView['liftAlt'];
  if (exit && !(exit.accessible || exit.kind === 'elevator')) {
    const alt = stationExits
      .filter((e) => e.id !== exit.id && (e.accessible || e.kind === 'elevator'))
      .map((e) => ({ e, extra: haversineM(e.location, exit.location) }))
      .filter((c) => c.extra <= cfg.EXIT_LIFT_EXTRA_M)
      .sort((a, b) => a.extra - b.extra)[0];
    if (alt) liftAlt = { name: alt.e.name, extraM: Math.round(alt.extra / 10) * 10 };
  }
  return {
    ...transitBase(state, ctx),
    eta: journeyEta(it, state.legIndex, ctx.now, walkSeconds(walk.distanceM, walk, cfg)),
    screen: 'exit',
    line: ride?.line ?? '',
    exit: exitView(exit),
    firstManeuver: first
      ? { type: first.type, ...(first.direction ? { direction: first.direction } : {}), ...(first.street ? { street: first.street } : {}) }
      : { type: 'depart' },
    walkM: Math.round(walk.distanceM),
    walkS: Math.round((walk.end - walk.start) / 1000),
    ...(liftAlt ? { liftAlt } : {}),
    source: exit?.source === 'OSM' ? 'OSM' : 'TMB',
  };
}

function overviewView(state: JourneyState, ctx: ViewContext, cfg: EngineConfig): OverviewView {
  const it = state.itinerary!;
  const fam = walkFamily(state, ctx, cfg);
  const later = it.legs.slice(state.legIndex + 1).reduce((sum, l) => sum + l.distanceM, 0);
  const legs: OverviewLegView[] = it.legs.map((l, i) => ({
    mode: l.mode,
    durationS: Math.round((l.end - l.start) / 1000),
    ...(l.mode === 'SUBWAY' ? { line: l.line, stops: (l.intermediateStops?.length ?? 0) + 1 } : {}),
    ...(i < it.legs.length - 1 ? { to: l.to.name } : {}),
    done: i < state.legIndex,
  }));
  const blank = { status: 'ready' as const, png: null };
  const leg = legAt(state);
  return {
    now: ctx.now,
    screen: 'overview',
    eta: fam.eta,
    remainingM: Math.round(fam.remainingM + later),
    remainingS: Math.max(0, Math.round((fam.eta - ctx.now) / 1000)),
    walkOnly: !it.legs.some((l) => l.mode === 'SUBWAY'),
    place: fam.place,
    destination: fam.destination,
    legs,
    tiles: [blank, { ...blank }, { ...blank }, { ...blank }],
    ...(leg && leg.mode === 'SUBWAY' && leg.line ? { modeLine: leg.line } : {}),
  };
}

function routeOptionsView(state: JourneyState, ctx: ViewContext): RouteOptionsView {
  const options = (state.options ?? []).map((o) => {
    const walkLegs = o.legs.filter((l) => l.mode === 'WALK');
    return {
      durationS: o.durationS,
      lines: o.legs.filter((l) => l.mode === 'SUBWAY' && l.line).map((l) => l.line as string),
      walkS: Math.round(walkLegs.reduce((sum, l) => sum + (l.end - l.start) / 1000, 0)),
      walkM: Math.round(o.walkDistanceM),
      arrival: o.arrival,
    };
  });
  return {
    screen: 'routeOptions',
    now: ctx.now,
    variant: state.name === 'PLANNING' ? 'loading' : 'options',
    place: placeName(state),
    options,
    source: state.planSource === 'transitous' ? 'Transitous' : 'TMB',
    updatedAt: state.planFetchedAt ?? ctx.now,
  };
}

function arrivedView(state: JourneyState, ctx: ViewContext): ArrivedView {
  const it = state.itinerary;
  return {
    screen: 'arrived',
    now: ctx.now,
    place: placeName(state),
    start: state.startedAt ?? ctx.now,
    end: state.arrivedAt ?? ctx.now,
    lines: it ? it.legs.filter((l) => l.mode === 'SUBWAY' && l.line).map((l) => l.line as string) : [],
    walkM: Math.round(it ? it.legs.filter((l) => l.mode === 'WALK').reduce((sum, l) => sum + l.distanceM, 0) : 0),
  };
}

/** The screen the engine state shows when the HUD follows the journey. */
export function journeyView(state: JourneyState, ctx: ViewContext): HudScreenView {
  const cfg = ctx.cfg ?? DEFAULT_CONFIG;
  switch (state.name) {
    case 'PLANNING':
    case 'READY':
      return routeOptionsView(state, ctx);
    case 'WALK':
    case 'REROUTING':
      return ctx.ui.overview ? overviewView(state, ctx, cfg) : walkView(state, ctx, cfg);
    case 'AT_STATION':
      return ctx.ui.overview ? overviewView(state, ctx, cfg) : approachView(state, ctx, cfg);
    case 'WAITING':
      return platformView(state, ctx, cfg);
    case 'ON_BOARD':
      return onBoardView(state, ctx, cfg);
    case 'TRANSFER':
      return transferView(state, ctx, cfg);
    case 'EXITING':
      return exitScreenView(state, ctx, cfg);
    case 'ARRIVED':
      return arrivedView(state, ctx);
    case 'PAUSED':
      return { screen: 'system', now: ctx.now, variant: 'resuming', place: placeName(state) };
    default:
      return homeView(state, ctx);
  }
}

function homeView(state: JourneyState, ctx: ViewContext): HudScreenView {
  const journey = isActive(state.name) && state.itinerary ? { place: placeName(state), eta: journeyEta(state.itinerary, state.legIndex, ctx.now, null, rideDeltaMs(state)) } : undefined;
  return {
    screen: 'home',
    now: ctx.now,
    items: homeItems(state),
    info: {
      ...(journey ? { journey } : {}),
      metroAlerts: ctx.metroAlerts ?? 0,
      gpsAccuracyM: state.gps.last ? Math.round(state.gps.last.accuracyM) : null,
      ...(ctx.offline ? { offline: true } : {}),
      ...(ctx.ui.refreshing ? { refreshing: true } : {}),
      ...(ctx.ui.homeNote === 'ended' ? { ended: true } : {}),
    },
  };
}

/** Engine state + HUD state → the view model of the page on the glasses. */
export function buildView(state: JourneyState, ctx: ViewContext): HudScreenView {
  const now = ctx.now;
  switch (ctx.ui.page) {
    case 'boot':
      return { screen: 'system', now, variant: 'boot', tmbDate: ctx.tmbDate };
    case 'firstRun':
      return { screen: 'system', now, variant: 'firstRun' };
    case 'searchHint':
      return { screen: 'system', now, variant: 'searchHint' };
    case 'gpsWait': {
      const last = state.gps.last;
      return { screen: 'system', now, variant: 'gpsWait', lastFixAgoS: last ? Math.round((now - last.at) / 1000) : null, canUseLast: ctx.ui.canUseLast === true };
    }
    case 'error':
      return { screen: 'system', now, variant: 'error', reason: ctx.ui.errorReason ?? 'generic' };
    case 'offline':
      return { screen: 'system', now, variant: 'offline' };
    case 'endConfirm':
      return { screen: 'system', now, variant: 'endConfirm', place: placeName(state) };
    case 'home':
      return homeView(state, ctx);
    case 'destinations': {
      const from = state.gps.last ? { lat: state.gps.last.lat, lon: state.gps.last.lon } : undefined;
      const entries = destinationEntries(ctx.places, ctx.recents, ctx.ui.destMode);
      return { screen: 'destinations', now, mode: ctx.ui.destMode, items: entries.map((e) => destinationItem(e, from)) };
    }
    case 'journey':
      return state.name === 'IDLE' ? homeView(state, ctx) : journeyView(state, ctx);
  }
}

/**
 * Visible feedback for a gesture without an action (hud-design §7): raise `foot` (or `hdr` on
 * pages without one) by one brightness level.
 */
export function withFeedback(state: HudRenderState): HudRenderState {
  const target = state.layout.text.find((d) => d.containerName === 'foot') ?? state.layout.text.find((d) => d.containerName === 'hdr');
  if (!target) return state;
  const current = state.textColors?.[target.containerName] ?? target.textColor ?? 4;
  const raised = Math.min(4, current + 1) as TextColor;
  return { ...state, textColors: { ...state.textColors, [target.containerName]: raised } };
}
