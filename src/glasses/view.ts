// View-model assembly (architecture §6): engine JourneyState + HUD-local UI state → the
// HudScreenView the pure screen builders render. Pure: the time comes in `ctx.now`, nothing
// reads the clock, storage or the bridge. Language-neutral (message keys and raw names only).
import type { Arrival, ExitKind, Itinerary, Leg, Place, ServiceAlert, StationExit } from '../../shared/types';
import { DEFAULT_CONFIG, type EngineConfig } from '../engine/config';
import { bearingAt, bearingDeg, haversineM, signedDeltaDeg } from '../engine/geo';
import { activeHeading } from '../engine/heading';
import { matchAlerts, serviceAlertKey, severityRank } from '../engine/alerts';
import { currentPosition, departureInputs, hasJourney, isActive, isInStationTransfer, legAt, realtimeKey, selectExit, transferTiming, walkTarget } from '../engine/journey';
import { currentStreet, legModel, nextManeuverIndex, stageFor } from '../engine/progress';
import {
  departureStatus,
  journeyEta,
  legCandidates,
  rideEstimate,
  rideOffsets,
  rideStops,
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
  | 'boot' | 'firstRun' | 'home' | 'destinations' | 'searchHint' | 'gpsWait' | 'error' | 'offline' | 'endConfirm' | 'alertDetail' | 'journey';

export interface HudUi {
  page: HudPage;
  destMode: 'saved' | 'recent';
  /** S5 overview toggled on top of WALK / AT_STATION. */
  overview: boolean;
  /** S5 zoom level: 0 = fit the remaining route, 1 = z15, 2 = z16 on the user (slice 9). */
  overviewZoom?: number;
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
  /** S12 alertDetail: the card shown (swipes page; wraps around). */
  alertIndex?: number;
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

/** S1 list items: resume + end only while a journey runs in the background (or is being resumed). */
export function homeItems(state: JourneyState): HomeItem[] {
  const base: HomeItem[] = [{ kind: 'saved' }, { kind: 'recent' }, { kind: 'search' }];
  if (!hasJourney(state.name)) return base;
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

/**
 * Trains listed on S6/S7/S9: up to 3 real-time ones; on the schedule only the first (the
 * itinerary's time or, after a miss / Next train, the engine's target): headway estimates
 * (`scheduledTrains`) are not shown as a "luego" list (hud-design S7, Honest data).
 */
function listed(arrivals: readonly ArrivalView[], realtime: boolean): ArrivalView[] {
  return arrivals.slice(0, realtime ? 3 : 1);
}

function upcoming(arrivals: readonly Arrival[], now: number): ArrivalView[] {
  return arrivals.filter((a) => a.at >= now - 30_000).map((a) => ({ at: a.at, realtime: a.realtime }));
}

/**
 * Trains of a SUBWAY leg for the HUD (navigation-engine §9.3): matching real-time arrivals, else
 * the scheduled departure (`realtime: false` → `~`). Stale (flag, error or > 45 s old) values are
 * dimmed with `~`; data older than 3 min is replaced by the schedule (hud-design S6).
 */
function legArrivals(state: JourneyState, legIndex: number, leg: Leg, now: number) {
  const entry = state.arrivals[realtimeKey(legIndex, leg)];
  const c = legCandidates(leg, entry, now);
  return { arrivals: upcoming(c.list, now), entry, stale: c.realtime && c.stale, realtime: c.realtime };
}

/**
 * The trains from the engine's target on (§10.2: trains before it are skipped silently) and its
 * §14 status. The status is the engine's, with hysteresis; a view built before the engine
 * evaluated the departure (first frame) falls back to the instant formula.
 */
function departureFor(
  state: JourneyState,
  legIndex: number,
  arrivals: readonly ArrivalView[],
  now: number,
  cfg: EngineConfig,
): { status: DepartureStatus; arrivals: ArrivalView[] } {
  const target = state.target?.legIndex === legIndex ? state.target : undefined;
  const fromTarget = target ? arrivals.filter((a) => a.at >= target.at - 30_000) : [...arrivals];
  const list = fromTarget.length ? fromTarget : [...arrivals];
  if (state.departure?.legIndex === legIndex) return { status: state.departure.status, arrivals: list };
  const inp = departureInputs(state, now, cfg);
  const first = list[0];
  if (!inp || !first) return { status: 'ok', arrivals: list };
  const status = departureStatus({ departureAt: first.at, now, remainingWalkM: inp.remainingM, walkSpeedMps: inp.speedMps, stationAccessS: inp.accessS }, cfg);
  return { status, arrivals: list };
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
  const remainingS = walkSeconds(remainingM, leg, cfg, state.pace);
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
  // §6: the engine's labelled heading (GPS course / compass), else none → north-up, cardinals.
  const heading = activeHeading(state.heading);
  const dest = it.legs[it.legs.length - 1].to.location;
  const gpsState = state.gps.state === 'lost' ? 'lost' : state.gps.state === 'weak' ? 'weak' : 'ok';
  const street = currentStreet(model.maneuvers, s);
  // §8.2 / hud-design S4: off route, rerouting or after a failed reroute the arrow points
  // straight at the leg target with the straight-line distance (dimmed instr). S4 only: S6 never
  // shows it (engine §8.1: no off-route in AT_STATION; hud-design §11 P4).
  const rerouting = state.name === 'REROUTING' || (state.name === 'WALK' && (state.offRoute?.off === true || state.reroute?.failedAt !== undefined));
  const here = currentPosition(state) ?? position;
  const cue = rerouting ? undefined : departCue(state, cfg);
  return {
    now,
    remainingM: Math.round(remainingM),
    remainingS: Math.round(remainingS),
    maneuver: state.derivedLegs?.[String(state.legIndex)] ? { ...maneuver, derived: true } : maneuver,
    ...(street ? { currentStreet: street } : {}),
    ...(then ? { thenManeuver: { type: then.type, ...(then.direction ? { direction: then.direction } : {}), ...(thenStreet(then, state) ? { street: thenStreet(then, state) } : {}) } } : {}),
    eta: journeyEta(it, state.legIndex, now, remainingS),
    place: placeName(state),
    card: ctx.ui.card,
    banner: ctx.banner,
    headingSource: heading === undefined ? 'none' : (state.heading?.source ?? 'none'),
    gps: {
      state: gpsState,
      ...(fix ? { accuracyM: Math.round(fix.accuracyM) } : {}),
      ...(gpsState === 'lost' && state.gps.lastGood ? { lostForS: Math.round((now - state.gps.lastGood.at) / 1000) } : {}),
    },
    ...(rerouting ? { direct: bearingTo(here, walkTarget(state), heading) } : {}),
    ...(state.name === 'WALK' && state.walk?.turnAround && !rerouting ? { turnAround: true } : {}),
    ...(cue ? { departCue: cue } : {}),
    destination: bearingTo(position, dest, heading),
    minimap: { status: gpsState === 'lost' ? 'frozen' : 'ready', png: null },
    ...(journeyAlertFlag(state) ? { alertFlag: true } : {}),
  };
}

/**
 * hud-design S4 "No heading" / engine §6.1 row 3: in WALK with no heading source (standing
 * still, no compass), while the progress on the leg is ≤ DEPART_CUE_M, the first instruction
 * is a cardinal: the route bearing here and the street being walked (`Ve hacia el NE por
 * C/ de Mallorca`). The runtime shows the P7 `walk.startHint` banner on the same condition.
 */
export function departCue(state: JourneyState, cfg: EngineConfig = DEFAULT_CONFIG): { absoluteDeg: number; street?: string } | undefined {
  if (state.name !== 'WALK' || activeHeading(state.heading) !== undefined) return undefined;
  if (state.offRoute?.off === true || state.reroute?.failedAt !== undefined || state.walk?.turnAround) return undefined;
  const leg = legAt(state);
  if (!leg || leg.mode !== 'WALK') return undefined;
  const s = state.walk?.progressM ?? 0;
  if (s > cfg.DEPART_CUE_M) return undefined;
  const model = legModel(leg, cfg);
  if (model.geom.length <= 0) return undefined;
  // The street being walked: a depart / continue / turn street at or behind here (never a station
  // exit name), else the first street ahead.
  const named = model.maneuvers.filter((m) => m.street && m.type !== 'exit_station' && m.type !== 'enter_station' && m.type !== 'arrive');
  const street = [...named].reverse().find((m) => m.alongM <= s + 1)?.street ?? named[0]?.street;
  return { absoluteDeg: Math.round(bearingAt(model.geom, s)), ...(street ? { street } : {}) };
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
  const board = legAt(state, state.legIndex + 1)!;
  const known = legArrivals(state, state.legIndex + 1, board, ctx.now);
  const stale = known.stale;
  const { status, arrivals } = departureFor(state, state.legIndex + 1, known.arrivals, ctx.now, cfg);
  const entrance = state.entrance ?? null;
  const pos = state.walk?.position;
  return {
    ...base,
    screen: 'approach',
    station: board.from.name,
    line: board.line ?? '',
    headsign: board.headsign ?? board.to.name,
    arrivals: listed(arrivals, known.realtime),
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
    ...(journeyAlertFlag(state) ? { alertFlag: true } : {}),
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
    arrivals: listed(arrivals, realtime),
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
    ...(ride.resumeCheck ? { resumeCheck: true } : {}),
  };
}

function transferView(state: JourneyState, ctx: ViewContext, cfg: EngineConfig): TransferView {
  const it = state.itinerary!;
  const leg = legAt(state)!;
  const walk = it.legs[state.legIndex - 1]?.mode === 'WALK' ? it.legs[state.legIndex - 1] : undefined;
  const from = walk ? it.legs[state.legIndex - 2] : it.legs[state.legIndex - 1];
  const known = legArrivals(state, state.legIndex, leg, ctx.now);
  const { entry, stale, realtime } = known;
  const timing = transferTiming(state, ctx.now, cfg);
  const info = timing.info;
  const walkS = timing.walkS;
  const { status, arrivals } = departureFor(state, state.legIndex, known.arrivals, ctx.now, cfg);
  const indoor = (walk?.steps ?? []).filter((s) => s.type === 'elevator').map(() => 'lift' as const);
  return {
    ...transitBase(state, ctx),
    screen: 'transfer',
    fromLine: from?.line ?? '',
    toLine: leg.line ?? '',
    headsign: leg.headsign ?? leg.to.name,
    arrivals: listed(arrivals, realtime),
    ...(stale ? { stale: true } : {}),
    ...(info?.hint ? { hint: info.hint } : {}),
    walkMin: Math.max(1, Math.round(walkS / 60)),
    ...(indoor.length ? { indoorSteps: indoor } : {}),
    source: info?.source === 'curated' ? 'curated' : 'TMB',
    ...(realtime && entry && !entry.error ? { updatedAt: entry.fetchedAt } : {}),
    status,
    ...(state.alightAssumed ? { offCheck: true } : {}),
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
    eta: journeyEta(it, state.legIndex, ctx.now, walkSeconds(walk.distanceM, walk, cfg, state.pace)),
    screen: 'exit',
    line: ride?.line ?? '',
    exit: exitView(exit),
    firstManeuver: first
      ? { type: first.type, ...(first.direction ? { direction: first.direction } : {}), ...(first.street ? { street: first.street } : {}) }
      : { type: 'depart' },
    walkM: Math.round(walk.distanceM),
    walkS: Math.round((walk.end - walk.start) / 1000),
    ...(liftAlt ? { liftAlt } : {}),
    source: exitSource(exit, ride),
    ...(state.alightAssumed ? { offCheck: true } : {}),
  };
}

/**
 * S10 credit: the exit's own source; with no exit, where the station's exit data comes from (FGC
 * stations: the OSM extract, api-contract §7.1; TMB: the TMB access list), so an FGC station OSM
 * has no entrance for never reads `Fuente: TMB`.
 */
export function exitSource(exit: StationExit | null, ride: Leg | undefined): ExitScreenView['source'] {
  if (exit) return exit.source === 'OSM' ? 'OSM' : 'TMB';
  const fgc = ride?.agency === 'FGC' || (ride?.to.stationId ?? '').startsWith('FGC:');
  return fgc ? 'OSM' : 'TMB';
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
    ...(journeyAlertFlag(state) ? { alertFlag: true } : {}),
    ...(leg && leg.mode === 'SUBWAY' && leg.line ? { modeLine: leg.line } : {}),
  };
}

/**
 * S3 options with the §16 flags (hud-design S3): `[!]` when an active alert touches a line of the
 * option (window overlapping its leg), and the `detail` line names the most severe alert touching
 * any option.
 */
export function optionAlerts(state: JourneyState, options: readonly Itinerary[]): { flags: boolean[]; top?: ServiceAlert } {
  const alerts = state.serviceAlerts ?? [];
  let top: ServiceAlert | undefined;
  const flags = options.map((o) => {
    const hits = matchAlerts(state, alerts, o);
    for (const h of hits) if (!top || severityRank(h.alert.severity) < severityRank(top.severity)) top = h.alert;
    return hits.length > 0;
  });
  return { flags, ...(top ? { top } : {}) };
}

function optionViews(state: JourneyState, options: readonly Itinerary[]): { views: RouteOptionsView['options']; alert?: RouteOptionsView['alert'] } {
  const { flags, top } = optionAlerts(state, options);
  const views = options.map((o, i) => {
    const walkLegs = o.legs.filter((l) => l.mode === 'WALK');
    return {
      durationS: o.durationS,
      lines: o.legs.filter((l) => l.mode === 'SUBWAY' && l.line).map((l) => l.line as string),
      walkS: Math.round(walkLegs.reduce((sum, l) => sum + (l.end - l.start) / 1000, 0)),
      walkM: Math.round(o.walkDistanceM),
      arrival: o.arrival,
      ...(flags[i] ? { alert: true } : {}),
    };
  });
  return { views, ...(top ? { alert: { lines: top.lines, header: top.header } } : {}) };
}

function planCredit(source: JourneyState['planSource']): RouteOptionsView['source'] {
  return source === 'transitous' ? 'Transitous' : source === 'merged' ? 'TMB · Transitous' : 'TMB';
}

function routeOptionsView(state: JourneyState, ctx: ViewContext): RouteOptionsView {
  const { views, alert } = optionViews(state, state.options ?? []);
  return {
    screen: 'routeOptions',
    now: ctx.now,
    variant: state.name === 'PLANNING' ? 'loading' : 'options',
    place: placeName(state),
    options: views,
    ...(alert ? { alert } : {}),
    source: planCredit(state.planSource),
    updatedAt: state.planFetchedAt ?? ctx.now,
  };
}

/** S3 re-plan variant (#8b / #11, hud-design S3): the loading card while the /plan runs, then the list. */
function replanView(state: JourneyState, ctx: ViewContext): RouteOptionsView {
  const r = state.replan!;
  if (r.status !== 'ready') {
    return { screen: 'routeOptions', now: ctx.now, variant: 'loading', replan: true, place: placeName(state), options: [], source: 'TMB', updatedAt: ctx.now };
  }
  const { views, alert } = optionViews(state, r.itineraries ?? []);
  return {
    screen: 'routeOptions',
    now: ctx.now,
    variant: 'replan',
    place: placeName(state),
    options: views,
    ...(alert ? { alert } : {}),
    source: planCredit(r.source),
    updatedAt: r.fetchedAt ?? ctx.now,
  };
}

/**
 * `[!]` in the navigation header (hud-design §11 P2 / P6: "then `[!]` in `hdr`"): an announced
 * service alert still touches a line ahead.
 */
export function journeyAlertFlag(state: JourneyState): boolean {
  return matchAlerts(state).some((m) => state.announced[serviceAlertKey(m.alert.id)] !== undefined);
}

/** HUD credit of an alert's feed (`Fuente: ATM · act. hh:mm`). */
export function alertSourceLabel(alert: ServiceAlert): string {
  return alert.source === 'fgc-gtfsrt' ? 'FGC' : alert.source === 'atm-alerts' ? 'ATM' : 'Routex';
}

/**
 * Alerts of menu item 4 (hud-design S12 `alertDetail`): those on the lines of the remaining legs
 * during a journey (every known one otherwise), severe first.
 */
export function detailAlerts(state: JourneyState): ServiceAlert[] {
  if (hasJourney(state.name) && state.itinerary) return matchAlerts(state).map((m) => m.alert);
  return [...(state.serviceAlerts ?? [])].sort((a, b) => severityRank(a.severity) - severityRank(b.severity));
}

/** "Moving" for the alert detail (≥ 1 m/s while walking): the description gives way to `Detente para leer`. */
export function movingForDetail(state: JourneyState): boolean {
  const walking = state.name === 'WALK' || state.name === 'REROUTING' || state.name === 'AT_STATION' || state.name === 'EXITING';
  return walking && isActive(state.name) && (state.pace?.v ?? state.gps.last?.speed ?? 0) >= 1;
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
    default:
      break;
  }
  // The S3 re-plan list (or its loading card) over the navigation screen while the user looks at it.
  if (state.replan?.show && hasJourney(state.name)) return replanView(state, ctx);
  switch (state.name) {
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
      // Cold restore: the S12 resuming card. A suspension gap (#28) keeps the screen of the state
      // being resumed until it is reconciled (hud-design §8).
      if (state.paused && !state.paused.cold && state.paused.from !== 'PAUSED') return journeyView({ ...state, name: state.paused.from, paused: undefined }, ctx);
      return { screen: 'system', now: ctx.now, variant: 'resuming', place: placeName(state) };
    default:
      return homeView(state, ctx);
  }
}

function homeView(state: JourneyState, ctx: ViewContext): HudScreenView {
  const journey = hasJourney(state.name) && state.itinerary ? { place: placeName(state), eta: journeyEta(state.itinerary, state.legIndex, ctx.now, null, rideDeltaMs(state)) } : undefined;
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
    case 'alertDetail': {
      const at = state.serviceAlertsAt ?? now;
      const alerts = detailAlerts(state).map((a) => ({ lines: a.lines, header: a.header, description: a.description, source: alertSourceLabel(a), updatedAt: at }));
      return { screen: 'system', now, variant: 'alertDetail', index: ctx.ui.alertIndex ?? 0, alerts, moving: movingForDetail(state) };
    }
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
