// Engine alerts (navigation-engine §5.3, §11.4, §16): creation and dedupe. Each alert id is
// announced at most once per journey; the `announced` map lives in JourneyState so a restore
// never repeats an announcement.
import type { Stage } from './progress';
import { STAGE_RANK } from './progress';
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
