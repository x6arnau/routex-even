// Engine alerts (navigation-engine §5.3, §11.4, §16): creation and dedupe, and the §16
// service-alert matching (lines still ahead, time window, severity order). Each alert id is
// announced at most once per journey; the `announced` map lives in JourneyState so a restore
// never repeats an announcement.
import type { Stage } from './progress';
import { STAGE_RANK } from './progress';
import type { AlertSeverity, Itinerary, Leg, ServiceAlert } from '../../shared/types';
import type { EngineAlert, EngineAlertKind, JourneyState } from './types';

export interface AlertDraft {
  id: string;
  kind: EngineAlertKind;
  legIndex?: number;
  maneuverIndex?: number;
  data?: Record<string, string | number>;
}

/** Raises an alert once: returns the alert and the state with the id recorded, or null if already announced. */
export function raiseOnce(state: JourneyState, draft: AlertDraft, now: number, marker = '1'): { state: JourneyState; alert: EngineAlert | null } {
  if (state.announced[draft.id] !== undefined) return { state, alert: null };
  return {
    state: { ...state, announced: { ...state.announced, [draft.id]: marker } },
    alert: { ...draft, at: now },
  };
}

/** Plain alert without dedupe (e.g. `plan_failed`, which may happen on every attempt). */
export function makeAlert(draft: AlertDraft, now: number): EngineAlert {
  return { ...draft, at: now };
}

const STAGE_ALERT: Record<Exclude<Stage, 'far'>, EngineAlertKind> = {
  prepare: 'maneuver_200',
  near: 'maneuver_50',
  now: 'maneuver_now',
};

/** `m:<leg>:<maneuver>` → highest stage announced so far. */
export function maneuverKey(legIndex: number, maneuverIndex: number): string {
  return `m:${legIndex}:${maneuverIndex}`;
}

/**
 * Stage advance for a maneuver (§5.3): stages only advance and each fires at most once. A
 * maneuver that becomes "next" already inside a stage jumps straight there and fires only that
 * stage (the skipped ones are not announced).
 */
export function advanceStage(
  state: JourneyState,
  legIndex: number,
  maneuverIndex: number,
  stage: Stage,
  now: number,
): { state: JourneyState; alert: EngineAlert | null; stage: Stage } {
  const key = maneuverKey(legIndex, maneuverIndex);
  const previous = (state.announced[key] as Stage | undefined) ?? 'far';
  if (STAGE_RANK[stage] <= STAGE_RANK[previous]) return { state, alert: null, stage: previous };
  const next = { ...state, announced: { ...state.announced, [key]: stage } };
  if (stage === 'far') return { state: next, alert: null, stage };
  return {
    state: next,
    alert: { id: `${key}:${stage}`, kind: STAGE_ALERT[stage], at: now, legIndex, maneuverIndex },
    stage,
  };
}

/** Stage currently shown for a maneuver (the announced one, which never goes back). */
export function announcedStage(state: JourneyState, legIndex: number, maneuverIndex: number): Stage {
  return (state.announced[maneuverKey(legIndex, maneuverIndex)] as Stage | undefined) ?? 'far';
}

// ─────────────────────────── §16 Service-alert matching ───────────────────────────

const SEVERITY_RANK: Record<AlertSeverity, number> = { severe: 0, warning: 1, info: 2 };

/** Lower = more severe. */
export function severityRank(severity: AlertSeverity): number {
  return SEVERITY_RANK[severity] ?? 3;
}

/** Index of the first leg still ahead: the leg waited for or ridden (WAITING / ON_BOARD / TRANSFER), else the one after the walk. */
export function firstLegAhead(state: JourneyState): number {
  const name = state.name === 'PAUSED' ? (state.paused?.from ?? 'IDLE') : state.name;
  if (name === 'WAITING' || name === 'ON_BOARD' || name === 'TRANSFER') return state.legIndex;
  if (name === 'WALK' || name === 'REROUTING' || name === 'AT_STATION' || name === 'EXITING') return state.legIndex + 1;
  return 0;
}

/** The SUBWAY legs not done yet (§16: alerts on completed legs are ignored). */
export function subwayLegsAhead(state: JourneyState, itinerary: Itinerary | undefined = state.itinerary): Array<{ index: number; leg: Leg }> {
  if (!itinerary) return [];
  const from = itinerary === state.itinerary ? firstLegAhead(state) : 0;
  return itinerary.legs.map((leg, index) => ({ index, leg })).filter((x) => x.index >= from && x.leg.mode === 'SUBWAY' && !!x.leg.line);
}

/**
 * Whether an alert's window overlaps the time on a leg: activeFrom ≤ end and (activeTo open or ≥
 * start). With `now` (legs still ahead on the chosen itinerary) the window follows the user's lag:
 * a leg not started by `now` is taken as starting now and lasting as planned (start' = max(start,
 * now), end' = max(end, now + duration)), so a user behind schedule, e.g. still on the platform
 * after the planned leg end because trains stopped, still matches an alert that began since.
 */
export function alertOverlaps(alert: ServiceAlert, leg: Leg, now?: number): boolean {
  const start = now === undefined ? leg.start : Math.max(leg.start, now);
  const end = now === undefined ? leg.end : Math.max(leg.end, now + Math.max(0, leg.end - leg.start));
  return (alert.activeFrom === null || alert.activeFrom <= end) && (alert.activeTo === null || alert.activeTo >= start);
}

export interface AlertMatch {
  alert: ServiceAlert;
  /** The alert's lines that are on the legs matched, in leg order. */
  lines: string[];
  /** First matching leg. */
  legIndex: number;
}

/**
 * §16: the alerts of `alerts` that touch a SUBWAY leg still ahead (lines ∩ leg line, window
 * overlapping the leg), most severe first, then in leg order. `itinerary` defaults to the chosen
 * one (only its legs ahead); another itinerary (S3 options) is matched on all its legs.
 */
export function matchAlerts(state: JourneyState, alerts: readonly ServiceAlert[] = state.serviceAlerts ?? [], itinerary: Itinerary | undefined = state.itinerary): AlertMatch[] {
  const legs = subwayLegsAhead(state, itinerary);
  // The chosen itinerary's legs follow the user's lag (alertOverlaps); fresh options are timed now.
  const now = itinerary === state.itinerary ? state.now : undefined;
  const out: AlertMatch[] = [];
  for (const alert of alerts) {
    const hits = legs.filter((x) => alert.lines.includes(x.leg.line as string) && alertOverlaps(alert, x.leg, now));
    if (!hits.length) continue;
    out.push({ alert, lines: [...new Set(hits.map((h) => h.leg.line as string))], legIndex: hits[0].index });
  }
  return out.sort((a, b) => severityRank(a.alert.severity) - severityRank(b.alert.severity) || a.legIndex - b.legIndex);
}

/** Dedupe key of a service alert in `announced` (its value is the severity announced). */
export function serviceAlertKey(alertId: string): string {
  return `svc:${alertId}`;
}

/** A match not announced yet, or now more severe than when it was (testing 21: shown once, not repeated unless it changes). */
export function needsAnnouncement(state: JourneyState, match: AlertMatch): boolean {
  const prev = state.announced[serviceAlertKey(match.alert.id)] as AlertSeverity | undefined;
  return prev === undefined || severityRank(match.alert.severity) < severityRank(prev);
}
