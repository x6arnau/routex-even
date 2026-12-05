// HUD types: screen ids, per-screen view models and the render state the session sends.
// View models are plain JSON (epoch ms, never Date; message keys + params, never resolved text)
// so they can be snapshotted, replayed and rendered in either language (architecture §6).
import type { ExitKind, LocalizedText, ManeuverType, TurnDirection } from '../../shared/types';
import type { Msg } from '../i18n';

export type EpochMs = number;

/** hud-design §8/§9 screen ids (S1–S12). */
export type ScreenId =
  | 'home' // S1
  | 'destinations' // S2
  | 'routeOptions' // S3
  | 'walk' // S4 (S4t in text-only mode)
  | 'overview' // S5 (S5t in text-only mode)
  | 'approach' // S6
  | 'platform' // S7
  | 'onBoard' // S8
  | 'transfer' // S9
  | 'exit' // S10
  | 'arrived' // S11
  | 'system'; // S12

export const SCREEN_IDS: readonly ScreenId[] = [
  'home', 'destinations', 'routeOptions', 'walk', 'overview', 'approach',
  'platform', 'onBoard', 'transfer', 'exit', 'arrived', 'system',
];

/** `textColor` brightness 0–4 (hud-design §3). */
export type TextColor = 0 | 1 | 2 | 3 | 4;
export type HeadingSource = 'gps' | 'compass' | 'none';
export type ManeuverStage = 'far' | 'prepare' | 'near' | 'now';
export type DepartureStatus = 'ok' | 'only_just' | 'run' | 'missed';
export type GpsState = 'ok' | 'weak' | 'lost';

// ─────────────────────────── Shared view pieces ───────────────────────────

/** The banner the alert queue picked (banners.ts); `null` → the screen's default card. */
export interface BannerView {
  msg: Msg;
  color: TextColor;
  /** P1 only: bordered banner (rebuild). */
  bordered?: boolean;
}

/** A map frame for an image container. `png` is the encoded frame; `null` = not drawn yet. */
export interface MapImageView {
  status: 'ready' | 'frozen';
  png: number[] | null;
}

export interface ManeuverView {
  type: ManeuverType;
  direction?: TurnDirection;
  /** Distance from the user to the maneuver point. */
  distanceM: number;
  /** Street after the maneuver (target street). */
  street?: string;
  stage: ManeuverStage;
  /** Turn derived from the route shape (no router step): `~` distance, no street. */
  derived?: boolean;
}

export interface ArrivalView {
  at: EpochMs;
  realtime: boolean;
}

export interface ExitView {
  name: string;
  kind: ExitKind;
  accessible?: boolean;
}

/** Straight-line pointer to a target (rerouting, S4t foot). */
export interface BearingView {
  /** Bearing relative to the heading; `null` without a heading (cardinal instead). */
  relativeDeg: number | null;
  /** Absolute bearing (0 = north) for the cardinal fallback. */
  absoluteDeg: number;
  distanceM: number;
}

interface ViewBase {
  /** Clock time of this frame. */
  now: EpochMs;
  /** `[!]` in `hdr` after a P2/P6 alert was announced. */
  alertFlag?: boolean;
}

// ─────────────────────────── Per-screen view models ───────────────────────────

export type HomeItem =
  | { kind: 'resume'; place: string }
  | { kind: 'saved' }
  | { kind: 'recent' }
  | { kind: 'search' }
  | { kind: 'end' };

export interface HomeView extends ViewBase {
  screen: 'home';
  items: HomeItem[];
  info: {
    journey?: { place: string; eta: EpochMs };
    /** Active metro alerts on v1 lines (0 = `Metro: normal`). */
    metroAlerts: number;
    /** GPS accuracy in metres; `null` while searching. */
    gpsAccuracyM: number | null;
    offline?: boolean;
    refreshing?: boolean;
    ended?: boolean;
  };
}

export interface DestinationItem {
  kind: 'home' | 'work' | 'favourite' | 'recent';
  /** Required for favourites and recents; Home/Work use the translated label. */
  name?: string;
  /** Straight-line distance from the last fix; omitted without a fix. */
  distanceM?: number;
}

export interface DestinationsView extends ViewBase {
  screen: 'destinations';
  mode: 'saved' | 'recent';
  items: DestinationItem[];
}

export interface RouteOptionView {
  durationS: number;
  /** SUBWAY legs' lines in order; empty = walk only. */
  lines: string[];
  walkS: number;
  walkM: number;
  arrival: EpochMs;
  /** An active ServiceAlert matches one of the lines. */
  alert?: boolean;
}

export interface RouteOptionsView extends ViewBase {
  screen: 'routeOptions';
  variant: 'loading' | 'options' | 'replan';
  /** Loading card of a mid-journey re-plan (#8b): title `Otra ruta a {place}`. */
  replan?: boolean;
  place: string;
  options: RouteOptionView[];
  /** Most severe alert touching any option (detail line 1). */
  alert?: { lines: string[]; header: string };
  /** Planner credit (`Fuente: Transitous` when the fallback produced the plan, api-contract §2.13). */
  source: 'TMB' | 'Transitous' | 'TMB · Transitous';
  updatedAt: EpochMs;
}

/** Fields shared by the walk family (S4 walk and S6 approach). */
export interface WalkFamilyView extends ViewBase {
  /** Remaining distance/time of the current walk leg (to the entrance on S6). */
  remainingM: number;
  remainingS: number;
  maneuver: ManeuverView;
  /** Street the user is on now (`far` stage: `por C/ de Mallorca`). */
  currentStreet?: string;
  /** Maneuver after the next one (banner card `Luego → C/ d'Aragó`). */
  thenManeuver?: { type: ManeuverType; direction?: TurnDirection; street?: string };
  eta: EpochMs;
  place: string;
  /** Default banner card index (swipe cycles); ignored while `banner` is set. */
  card: number;
  banner: BannerView | null;
  headingSource: HeadingSource;
  gps: { state: GpsState; accuracyM?: number; lostForS?: number };
  /** Off route / REROUTING / reroute failed: direct-bearing arrow + straight-line distance to `leg.to`. */
  direct?: BearingView;
  /** Walking the wrong way (engine §4.2 / §6): uturn arrow with the P4 `Da la vuelta` banner. */
  turnAround?: boolean;
  /**
   * No heading at the start of a leg (engine §6.1 row 3, hud-design S4 "No heading"): the first
   * instruction names a cardinal, `Ve hacia el NE por C/ de Mallorca` (route bearing here, street).
   */
  departCue?: { absoluteDeg: number; street?: string };
  /** Bearing to the destination for the S4t foot. */
  destination: BearingView;
  /** `null` when the phone setting *Minimap* is off. */
  minimap: MapImageView | null;
}

export interface WalkView extends WalkFamilyView {
  screen: 'walk';
  /** Next train of the upcoming metro leg (card 4), scheduled. */
  nextTrain?: { line: string; station: string; at: EpochMs; realtime: boolean };
}

export interface ApproachView extends WalkFamilyView {
  screen: 'approach';
  station: string;
  line: string;
  headsign: string;
  arrivals: ArrivalView[];
  /** Real-time older than 45 s: values dimmed and marked `~`. */
  stale?: boolean;
  status: DepartureStatus;
  /** Next departure after a `missed` one. */
  nextAt?: EpochMs;
  entrance: ExitView | null;
  /** Within UNDERGROUND_RADIUS_M of the entrance: card 1 becomes `Clic: ya estoy dentro`. */
  nearEntrance?: boolean;
}

export interface OverviewLegView {
  mode: 'WALK' | 'SUBWAY';
  durationS: number;
  line?: string;
  stops?: number;
  /** Leg end (station or destination); omitted for the final walk. */
  to?: string;
  done: boolean;
}

export interface OverviewView extends ViewBase {
  screen: 'overview';
  eta: EpochMs;
  remainingM: number;
  remainingS: number;
  walkOnly: boolean;
  place: string;
  destination: BearingView;
  legs: OverviewLegView[];
  /** NW, NE, SW, SE tiles (288×124). */
  tiles: [MapImageView, MapImageView, MapImageView, MapImageView];
  /** The tile under the user: sent first (hud-design S5 "Updates"). */
  userTile?: 'tileNW' | 'tileNE' | 'tileSW' | 'tileSE';
  /** Header mode tag: `a pie` on a walk leg, else the line badge. */
  modeLine?: string;
}

interface TransitBase extends ViewBase {
  eta: EpochMs;
  place: string;
  banner: BannerView | null;
  /** detail card index (swipe cycles). */
  card: number;
}

export interface PlatformView extends TransitBase {
  screen: 'platform';
  line: string;
  headsign: string;
  arrivals: ArrivalView[];
  stale?: boolean;
  stopsToRide: number;
  alightStop: string;
  /** Exit at the alighting station (card 2). */
  exit?: ExitView;
  source: 'TMB' | 'FGC';
  /** Time of the last real-time update; `undefined` = schedule only. */
  updatedAt?: EpochMs;
  offline?: boolean;
}

export interface OnBoardView extends TransitBase {
  screen: 'onBoard';
  line: string;
  nextStop: string;
  stopsRemaining: number;
  alightStop: string;
  alightAt: EpochMs;
  /** Stops of the leg including both ends, and the position along them (0 … n−1, fractional between stops). */
  progress: { stops: number; position: number };
  remainingStops: string[];
  exit?: ExitView;
  /** Line of the next leg when the ride ends in a transfer. */
  thenChange?: string;
  /** P1 get-off alert: `next` (bordered, after the stop before) or `here` (at the stop). */
  getOff?: 'next' | 'here';
  /** Boarding assumed (no click): every time carries `~`, foot asks to confirm. */
  assumed?: boolean;
  /** Restore found the ride long over: foot asks `¿Ya bajaste?`. */
  offCheck?: boolean;
  /** Resumed ride (navigation-engine §18.3): the stop is an estimate (`~`), foot asks to confirm it. */
  resumeCheck?: boolean;
  estimated?: boolean;
}

export interface TransferView extends TransitBase {
  screen: 'transfer';
  fromLine: string;
  toLine: string;
  headsign: string;
  arrivals: ArrivalView[];
  stale?: boolean;
  /** TransferInfo.hint, shown as returned in the HUD language (never parsed). */
  hint?: LocalizedText;
  walkMin: number;
  indoorSteps?: Array<'stairsUp' | 'stairsDown' | 'lift'>;
  source: 'TMB' | 'curated';
  updatedAt?: EpochMs;
  status: DepartureStatus;
  nextAt?: EpochMs;
  /** Reached without the get-off alert showing (testing A7): foot asks `¿Ya bajaste? Clic: sí`. */
  offCheck?: boolean;
}

export interface ExitScreenView extends TransitBase {
  screen: 'exit';
  line: string;
  exit: ExitView | null;
  firstManeuver: { type: ManeuverType; direction?: TurnDirection; street?: string };
  walkM: number;
  walkS: number;
  liftAlt?: { name: string; extraM: number };
  source: 'TMB' | 'OSM';
  /** Reached without the get-off alert showing (testing A7): foot asks `¿Ya bajaste? Clic: sí`. */
  offCheck?: boolean;
}

export interface ArrivedView extends ViewBase {
  screen: 'arrived';
  place: string;
  start: EpochMs;
  end: EpochMs;
  lines: string[];
  walkM: number;
}

export type SystemCard =
  | { variant: 'boot'; tmbDate: string }
  | { variant: 'firstRun' }
  | { variant: 'searchHint' }
  | { variant: 'resuming'; place: string }
  | { variant: 'gpsWait'; lastFixAgoS: number | null; canUseLast: boolean }
  | { variant: 'offline' }
  | { variant: 'error'; reason: 'generic' | 'noRoutes' | 'outOfArea' | 'upstream' }
  | {
      variant: 'alertDetail';
      index: number;
      alerts: Array<{ lines: string[]; header: string; description: string; source: string; updatedAt: EpochMs }>;
      moving: boolean;
    }
  | { variant: 'endConfirm'; place: string };

export type SystemView = ViewBase & { screen: 'system' } & SystemCard;

export type HudScreenView =
  | HomeView
  | DestinationsView
  | RouteOptionsView
  | WalkView
  | OverviewView
  | ApproachView
  | PlatformView
  | OnBoardView
  | TransferView
  | ExitScreenView
  | ArrivedView
  | SystemView;

/** Renderer flags that are not part of the journey (session health, settings, assets). */
export interface RenderFlags {
  /** Image channel unhealthy → S4t / S5t layouts. */
  textOnly?: boolean;
  /** Pre-rendered arrow sprites (map/arrows.ts); missing sprite → empty container. */
  sprites?: Partial<Record<string, number[]>>;
}

// ─────────────────────────── Layout and render state ───────────────────────────

interface ContainerGeometry {
  containerID: number;
  containerName: string;
  xPosition: number;
  yPosition: number;
  width: number;
  height: number;
  /** Set on every container of a page or on none (all-or-nothing). */
  zOrderIndex?: number;
}

export interface TextDescriptor extends ContainerGeometry {
  borderWidth: number;
  borderColor: number;
  borderRadius: number;
  paddingLength: number;
  isEventCapture: 0 | 1;
  /** Default brightness at create/rebuild; `textColors` in the render state overrides it. */
  textColor?: TextColor;
}

export interface ListDescriptor extends ContainerGeometry {
  borderWidth: number;
  borderColor: number;
  borderRadius: number;
  paddingLength: number;
  isEventCapture: 0 | 1;
  itemWidth: number;
  isItemSelectBorderEn: 0 | 1;
}

export type ImageDescriptor = ContainerGeometry;

export interface LayoutDescriptor {
  /** Stable family/page key, e.g. `walk`, `transit`, `transit.alert`. Used in logs. */
  key: string;
  text: TextDescriptor[];
  list: ListDescriptor[];
  image: ImageDescriptor[];
}

export interface MenuItem {
  itemID: number;
  itemName: string;
}

export interface HudRenderState {
  screen: ScreenId;
  /** Builder variant (e.g. `text` for S4t, `loading` for S3, S12 card name). */
  variant?: string;
  layout: LayoutDescriptor;
  /** Text by containerName (every text container of the layout). */
  textContents: Record<string, string>;
  /** Brightness overrides by containerName; changes are sent with textContainerUpgrade. */
  textColors?: Record<string, TextColor>;
  /** List items by containerName (lists cannot be updated in place: a change rebuilds). */
  listItems?: Record<string, string[]>;
  /** PNG bytes by image containerName; `null` = nothing to send yet. */
  images: Record<string, number[] | null>;
  /** Contextual menu; omitted = no menu (a rebuild without menuObject clears it). */
  menu?: MenuItem[];
  /** Image containers to send first (S5: the tile under the user, hud-design §12 rule 3). */
  imagePriority?: string[];
}
