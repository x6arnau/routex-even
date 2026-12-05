// Walking maneuvers: TMB/OTP `steps` → Maneuver (api-contract §4.4) and the normalization rules
// of navigation-engine §5.2. Shared: the Worker applies them to planner WALK legs, and the
// client may re-apply them (they are idempotent).
//
// OTP relativeDirection (Verified 2026-12-04, data-sources Open check 1):
//   DEPART → depart · CONTINUE → continue/straight · LEFT/RIGHT → turn left/right
//   SLIGHTLY_* → slight_* · HARD_* → sharp_* · UTURN_* → uturn · CIRCLE_* → turn from bearings
//   ELEVATOR → elevator · ENTER_STATION / EXIT_STATION → enter_station / exit_station (street = access name)
//   TRANSFER_STATION ('L1 - L3', an in-station corridor) → kept as instruction text: folded into
//   the previous maneuver, or a leading `continue` when it is the first step
//   anything else → continue
// `bogusName` streets ('Carrer Sense Nom', '-1', 'open area', ...) never become a street name:
// the maneuver keeps its direction and distance only (navigation-engine §5.2 "never invent").
// Lift steps named 'Ascensor - <exit>' become `elevator` maneuvers.
import { bearingDeg, haversineM, signedDeltaDeg } from './geo';
import type { LatLon, Maneuver, ManeuverType, TurnDirection } from './types';

/** navigation-engine §19 tunables used here. */
export const MERGE_SHORT_M = 15;
export const NOISE_BEARING_DEG = 30;
const BEARING_SPAN_M = 10;

/** The subset of an OTP `WalkStep` this module reads. */
export interface OtpStep {
  relativeDirection?: string;
  absoluteDirection?: string;
  streetName?: string;
  bogusName?: boolean;
  distance?: number;
  lat?: number;
  lon?: number;
}

const GENERIC_NAME = /^(carrer sense nom|sense nom|calle sin nombre|unnamed( street| road)?|open area|default level|path|steps|road|service road|sidewalk|footway|footpath|platform|track|bike path|ramp|corridor|link|-?\d+)$/i;
/** Platform areas inside stations ('Platforms 1-3', 'Vies 1-2', 'Andana 2'): not streets. */
const PLATFORM_NAME = /^(platforms?|vies|via|vías?|andanes|andanas?|andén|andenes)(\s+[\d\s,\-–]*)?$/i;

/** Official street name, or undefined for bogus/generic OTP names. */
export function cleanStreetName(name: string | undefined, bogus?: boolean): string | undefined {
  const text = (name ?? '').trim();
  if (!text || bogus || GENERIC_NAME.test(text) || PLATFORM_NAME.test(text)) return undefined;
  return text;
}

const STRUCTURAL: ReadonlySet<ManeuverType> = new Set(['depart', 'arrive', 'stairs', 'elevator', 'enter_station', 'exit_station']);

export function isStructural(m: Pick<Maneuver, 'type' | 'direction'>): boolean {
  return STRUCTURAL.has(m.type) || m.direction === 'uturn';
}

/** navigation-engine §5.5 classification of a signed bearing change; null below 20°. */
export function classifyTurn(deltaDeg: number): TurnDirection | null {
  const a = Math.abs(deltaDeg);
  if (a < 20) return null;
  if (a > 170) return 'uturn';
  const right = deltaDeg > 0;
  if (a < 45) return right ? 'slight_right' : 'slight_left';
  if (a < 135) return right ? 'right' : 'left';
  return right ? 'sharp_right' : 'sharp_left';
}

/** Nearest vertex at or after `from` (monotonic along the leg). */
function nearestIndex(points: readonly LatLon[], p: LatLon, from: number): number {
  let best = from;
  let bestD = Infinity;
  for (let i = from; i < points.length; i++) {
    const d = haversineM(points[i], p);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

function pointBack(points: readonly LatLon[], i: number): LatLon | undefined {
  for (let j = i - 1; j >= 0; j--) if (haversineM(points[j], points[i]) >= BEARING_SPAN_M || j === 0) return points[j];
  return undefined;
}

function pointForward(points: readonly LatLon[], i: number): LatLon | undefined {
  for (let j = i + 1; j < points.length; j++) if (haversineM(points[i], points[j]) >= BEARING_SPAN_M || j === points.length - 1) return points[j];
  return undefined;
}

/** Signed bearing change between entering vertex `inAt` and leaving vertex `outAt`; null if unknown. */
export function bearingChange(points: readonly LatLon[] | undefined, inAt: number | undefined, outAt: number | undefined): number | null {
  if (!points || inAt === undefined || outAt === undefined) return null;
  const a = pointBack(points, inAt);
  const b = pointForward(points, outAt);
  if (!a || !b || haversineM(a, points[inAt]) < 1 || haversineM(points[outAt], b) < 1) return null;
  return signedDeltaDeg(bearingDeg(a, points[inAt]), bearingDeg(points[outAt], b));
}

const RELATIVE: Record<string, { type: ManeuverType; direction?: TurnDirection }> = {
  DEPART: { type: 'depart' },
  CONTINUE: { type: 'continue', direction: 'straight' },
  LEFT: { type: 'turn', direction: 'left' },
  RIGHT: { type: 'turn', direction: 'right' },
  SLIGHTLY_LEFT: { type: 'turn', direction: 'slight_left' },
  SLIGHTLY_RIGHT: { type: 'turn', direction: 'slight_right' },
  HARD_LEFT: { type: 'turn', direction: 'sharp_left' },
  HARD_RIGHT: { type: 'turn', direction: 'sharp_right' },
  UTURN_LEFT: { type: 'turn', direction: 'uturn' },
  UTURN_RIGHT: { type: 'turn', direction: 'uturn' },
  ELEVATOR: { type: 'elevator' },
  ENTER_STATION: { type: 'enter_station' },
  EXIT_STATION: { type: 'exit_station' },
};

export interface StepsContext {
  /** Decoded leg geometry (precision already resolved). */
  geometry: readonly LatLon[];
  /** Where the leg ends (the `arrive` maneuver). */
  end: LatLon;
}

/**
 * OTP steps → normalized Maneuver[], with geometry indices and a final `arrive` (OTP emits none)
 * unless the leg ends by entering a station. Returns undefined when there are no steps.
 */
export function otpStepsToManeuvers(steps: readonly OtpStep[] | undefined, ctx: StepsContext): Maneuver[] | undefined {
  if (!steps || steps.length === 0) return undefined;
  const out: Maneuver[] = [];
  let cursor = 0;
  for (const step of steps) {
    const rel = (step.relativeDirection ?? '').toUpperCase();
    const distanceM = Math.max(0, Math.round(step.distance ?? 0));
    const location = { lat: step.lat ?? ctx.geometry[cursor]?.lat ?? ctx.end.lat, lon: step.lon ?? ctx.geometry[cursor]?.lon ?? ctx.end.lon };
    const geometryIndex = ctx.geometry.length ? nearestIndex(ctx.geometry, location, cursor) : undefined;
    if (geometryIndex !== undefined) cursor = geometryIndex;
    const rawName = (step.streetName ?? '').trim();

    if (rel === 'TRANSFER_STATION') {
      const prev = out[out.length - 1];
      if (prev) {
        prev.distanceM += distanceM;
        prev.instruction = prev.instruction ? `${prev.instruction} · ${rawName}` : rawName;
      } else {
        out.push({ type: 'continue', direction: 'straight', distanceM, ...(rawName ? { instruction: rawName } : {}), location, ...(geometryIndex !== undefined ? { geometryIndex } : {}) });
      }
      continue;
    }

    let mapped = RELATIVE[rel] ?? { type: 'continue' as const };
    if (rel === 'CIRCLE_CLOCKWISE' || rel === 'CIRCLE_COUNTERCLOCKWISE') {
      const dir = classifyTurn(bearingChange(ctx.geometry, geometryIndex, geometryIndex) ?? 0);
      mapped = dir ? { type: 'turn', direction: dir } : { type: 'continue', direction: 'straight' };
    }
    let street: string | undefined;
    if (mapped.type === 'enter_station' || mapped.type === 'exit_station') {
      street = cleanStreetName(rawName);
    } else if (/^ascensor\b/i.test(rawName)) {
      mapped = { type: 'elevator' };
    } else {
      street = cleanStreetName(rawName, step.bogusName);
    }
    out.push({
      type: mapped.type,
      ...(mapped.direction ? { direction: mapped.direction } : {}),
      distanceM,
      ...(street ? { street } : {}),
      location,
      ...(geometryIndex !== undefined ? { geometryIndex } : {}),
    });
  }
  const last = out[out.length - 1];
  if (last && last.type !== 'enter_station') {
    out.push({ type: 'arrive', distanceM: 0, location: ctx.end, ...(ctx.geometry.length ? { geometryIndex: ctx.geometry.length - 1 } : {}) });
  }
  return normalizeManeuvers(out, ctx.geometry);
}

function isMovable(m: Maneuver): boolean {
  return (m.type === 'turn' || m.type === 'continue') && m.direction !== 'uturn';
}

/** Street the walker is on just before maneuver `i` (exit/entrance names are not streets). */
function currentStreet(list: readonly Maneuver[], i: number): string | undefined {
  for (let j = i - 1; j >= 0; j--) {
    const m = list[j];
    if (m.type === 'depart' || m.type === 'turn' || m.type === 'continue') {
      if (m.street) return m.street;
      if (m.type !== 'continue') return undefined;
    }
    if (m.type === 'exit_station' || m.type === 'enter_station' || m.type === 'elevator' || m.type === 'stairs') return undefined;
  }
  return undefined;
}

function absorbIntoPrevious(list: Maneuver[], i: number): void {
  const prev = list[i - 1];
  prev.distanceM += list[i].distanceM;
  if (list[i].instruction && !prev.instruction) prev.instruction = list[i].instruction;
  list.splice(i, 1);
}

/**
 * navigation-engine §5.2, idempotent. `geometry` (decoded points of the owning leg) enables the
 * bearing-based rules; without it short maneuvers take the later maneuver's direction.
 */
export function normalizeManeuvers(input: readonly Maneuver[], geometry?: readonly LatLon[]): Maneuver[] {
  const list = input.map((m) => ({ ...m, location: { ...m.location } }));
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 1; i < list.length; i++) {
      const m = list[i];
      if (isStructural(m)) continue;
      const here = currentStreet(list, i);
      // Drop no-op continue: straight on, same (or no) street.
      const straight = m.type === 'continue' || m.direction === 'straight';
      if (straight && (!m.street || m.street === here)) {
        absorbIntoPrevious(list, i);
        changed = true;
        break;
      }
      // Keep-left/right noise on the same street.
      if ((m.direction === 'slight_left' || m.direction === 'slight_right') && m.street && m.street === here) {
        const delta = bearingChange(geometry, m.geometryIndex, m.geometryIndex);
        if (delta === null || Math.abs(delta) < NOISE_BEARING_DEG) {
          absorbIntoPrevious(list, i);
          changed = true;
          break;
        }
      }
    }
    if (changed) continue;
    for (let i = 0; i < list.length - 1; i++) {
      const m = list[i];
      if (!isMovable(m) || m.distanceM >= MERGE_SHORT_M) continue;
      const next = list[i + 1];
      const after = list[i + 2];
      if (isMovable(next) && i >= 1 && m.distanceM + next.distanceM < MERGE_SHORT_M && (!after || isStructural(after))) {
        // Two tiny turns right before a station door / lift / arrival: noise, not a maneuver.
        absorbIntoPrevious(list, i + 1);
        absorbIntoPrevious(list, i);
        changed = true;
        break;
      }
      if (isMovable(next)) {
        const delta = bearingChange(geometry, m.geometryIndex, next.geometryIndex);
        const direction = delta === null ? (next.direction ?? m.direction) : classifyTurn(delta);
        const street = next.street ?? m.street;
        const merged: Maneuver = {
          type: direction && direction !== 'straight' ? 'turn' : 'continue',
          direction: direction ?? 'straight',
          distanceM: m.distanceM + next.distanceM,
          ...(street ? { street } : {}),
          ...(m.instruction || next.instruction ? { instruction: m.instruction ?? next.instruction } : {}),
          location: m.location,
          ...(m.geometryIndex !== undefined ? { geometryIndex: m.geometryIndex } : {}),
        };
        list.splice(i, 2, merged);
        changed = true;
        break;
      }
      if (i >= 1) {
        // A short turn right before a structural maneuver (station door, lift) is noise.
        absorbIntoPrevious(list, i);
        changed = true;
        break;
      }
    }
  }
  return list;
}

// ─────────────────────────── §5.5 Maneuvers derived from the leg shape ───────────────────────────

/** navigation-engine §19 DERIVE_SIMPLIFY_M: Douglas–Peucker tolerance. */
export const DERIVE_SIMPLIFY_M = 5;

/** Local equirectangular metres around `origin` (enough for one walk leg). */
function toXY(origin: LatLon, p: LatLon): [number, number] {
  const k = (Math.PI / 180) * 6_371_000;
  return [(p.lon - origin.lon) * k * Math.cos((origin.lat * Math.PI) / 180), (p.lat - origin.lat) * k];
}

function segmentDistance(p: [number, number], a: [number, number], b: [number, number]): number {
  const abx = b[0] - a[0];
  const aby = b[1] - a[1];
  const len2 = abx * abx + aby * aby;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * abx + (p[1] - a[1]) * aby) / len2));
  return Math.hypot(p[0] - (a[0] + t * abx), p[1] - (a[1] + t * aby));
}

/** Douglas–Peucker on a polyline (metres); returns the indices kept (first and last always). */
export function simplifyIndices(points: readonly LatLon[], toleranceM = DERIVE_SIMPLIFY_M): number[] {
  if (points.length <= 2) return points.map((_, i) => i);
  const xy = points.map((p) => toXY(points[0], p));
  const keep = new Array<boolean>(points.length).fill(false);
  keep[0] = true;
  keep[points.length - 1] = true;
  const stack: Array<[number, number]> = [[0, points.length - 1]];
  while (stack.length) {
    const [from, to] = stack.pop() as [number, number];
    let worst = -1;
    let worstD = toleranceM;
    for (let i = from + 1; i < to; i++) {
      const d = segmentDistance(xy[i], xy[from], xy[to]);
      if (d > worstD) {
        worstD = d;
        worst = i;
      }
    }
    if (worst >= 0) {
      keep[worst] = true;
      stack.push([from, worst], [worst, to]);
    }
  }
  return keep.flatMap((k, i) => (k ? [i] : []));
}

export interface DerivedEnd {
  /** `arrive` (default) or `enter_station` when the leg ends at a station entrance. */
  type?: 'arrive' | 'enter_station';
  /** Entrance name for `enter_station`. */
  street?: string;
}

/**
 * navigation-engine §5.5 / api-contract §5.6 third tier: turns from the polyline bearings when a
 * walk leg has no usable steps. Simplify (DP, 5 m), measure the bearing change at each kept
 * vertex over ≥ 10 m each side, classify (< 20° none … > 170° uturn), then the §5.2 merge rules
 * (< 15 m apart → one net turn). No street names: the HUD marks these distances `~`.
 */
export function deriveManeuvers(points: readonly LatLon[], end: DerivedEnd = {}): Maneuver[] {
  if (points.length === 0) return [];
  const last = points[points.length - 1];
  const kept = simplifyIndices(points);
  const simple = kept.map((i) => points[i]);
  const cum = [0];
  for (let i = 1; i < points.length; i++) cum.push(cum[i - 1] + haversineM(points[i - 1], points[i]));
  const list: Maneuver[] = [{ type: 'depart', distanceM: 0, location: points[0], geometryIndex: 0 }];
  for (let k = 1; k < simple.length - 1; k++) {
    const delta = bearingChange(simple, k, k);
    const direction = delta === null ? null : classifyTurn(delta);
    if (!direction) continue;
    list.push({ type: 'turn', direction, distanceM: 0, location: simple[k], geometryIndex: kept[k] });
  }
  list.push({
    type: end.type ?? 'arrive',
    distanceM: 0,
    ...(end.street ? { street: end.street } : {}),
    location: last,
    geometryIndex: points.length - 1,
  });
  for (let i = 0; i < list.length - 1; i++) {
    const a = list[i].geometryIndex ?? 0;
    const b = list[i + 1].geometryIndex ?? points.length - 1;
    list[i].distanceM = Math.max(0, Math.round(cum[b] - cum[a]));
  }
  return normalizeManeuvers(list, points);
}

/** Straight line `from → to` (no geometry at all, e.g. a reroute while offline): depart + arrive. */
export function straightLineManeuvers(from: LatLon, to: LatLon, end: DerivedEnd = {}): Maneuver[] {
  return [
    { type: 'depart', distanceM: Math.round(haversineM(from, to)), location: from, geometryIndex: 0 },
    { type: end.type ?? 'arrive', distanceM: 0, ...(end.street ? { street: end.street } : {}), location: to, geometryIndex: 1 },
  ];
}
