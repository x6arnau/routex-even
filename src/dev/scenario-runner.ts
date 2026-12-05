// Dev replay harness. replayScenario() drives the REAL engine synchronously through a fixture
// scenario — synthetic GPS fixes along the route (mock GPS, route mode), one tick per second and
// the clicks a user would make — until a checkpoint holds. Used by:
//   - the in-app `checkpoint=<id>` param (glasses-main): replay, freeze the clock (speed=0),
//     render, log `checkpoint reached=<id>`;
//   - tests/unit/gallery/build-gallery.test.ts: the engine-produced view snapshots under
//     tests/fixtures/screens/<id>.json, which the dev gallery shows as `<id>:engine` items.
// Effects are answered synchronously from FixtureData (no promises, no timers), so the result
// is a pure function of (scenario, checkpoint, seed, config).
import { DEFAULT_CONFIG, type EngineConfig } from '../engine/config';
import { decodeGeom } from '../engine/geo';
import { initialState, legAt, step } from '../engine/journey';
import { rideEstimate, rideOffsets } from '../engine/timing';
import type { Effect, EngineEvent, JourneyPrefs, JourneyState, JourneyStateName, LocationMode, RealtimeStation } from '../engine/types';
import { buildView, initialUi, type HudPage, type HudUi } from '../glasses/view';
import type { HudScreenView } from '../glasses/types';
import { MockGps } from '../location/mock-gps';
import { locationContext } from '../runtime/location-mode';
import { desiredPolls } from '../runtime/pollers';
import { toStationRef } from '../runtime/runner';
import type { FixtureData } from './fixture-client';
import { DEV_SENTINEL } from './sentinel';

export const SCENARIO_RUNNER_MARKER = DEV_SENTINEL;

export interface Checkpoint {
  id: string;
  title: string;
  test(state: JourneyState, cfg: EngineConfig): boolean;
  /** The replayed user never clicks on S7: boarding is assumed when the train leaves (#18). */
  noBoardClick?: boolean;
}

const STATE_NAMES: readonly JourneyStateName[] = [
  'IDLE', 'PLANNING', 'READY', 'WALK', 'REROUTING', 'AT_STATION', 'WAITING', 'ON_BOARD', 'TRANSFER', 'EXITING', 'ARRIVED', 'PAUSED',
];

function walked(state: JourneyState): number {
  return state.walk?.progressM ?? 0;
}

function legLength(state: JourneyState): number {
  const leg = legAt(state);
  return leg ? decodeGeom(leg.geometry).length : 0;
}

/** Named points of the Espanya → Sagrada Família walkthrough (product-spec §7), in order. */
export const CHECKPOINTS: readonly Checkpoint[] = [
  { id: 'route-options', title: 'S3 Route options (engine)', test: (s) => s.name === 'READY' },
  { id: 'walk-start', title: 'S4 Walk to Espanya (engine)', test: (s) => s.name === 'WALK' && s.legIndex === 0 && walked(s) >= 30 },
  { id: 'walk-prepare', title: 'S4 Walk: turn ahead (engine)', test: (s) => s.name === 'WALK' && s.legIndex === 0 && s.announced['m:0:1'] === 'prepare' },
  { id: 'approach', title: 'S6 Approach Espanya (engine)', test: (s) => s.name === 'AT_STATION' },
  { id: 'approach-entrance', title: 'S6 At the entrance (engine)', test: (s) => s.name === 'AT_STATION' && walked(s) >= legLength(s) - 40 },
  { id: 'platform-l3', title: 'S7 Platform L3 (engine)', test: (s) => s.name === 'WAITING' && s.legIndex === 1 },
  {
    id: 'onboard-assumed',
    title: 'S8 Boarding assumed, undo offered (engine)',
    test: (s) => s.name === 'ON_BOARD' && s.legIndex === 1 && s.ride?.boarded === 'assumed',
    noBoardClick: true,
  },
  {
    id: 'onboard-l3',
    title: 'S8 On board L3 (engine)',
    test: (s, cfg) => {
      if (s.name !== 'ON_BOARD' || s.legIndex !== 1 || !s.ride) return false;
      const leg = legAt(s);
      return !!leg && rideEstimate(s.ride, rideOffsets(leg), s.now, cfg).reached >= 2;
    },
  },
  { id: 'onboard-getoff', title: 'S8 Get off next: Diagonal (engine)', test: (s) => s.name === 'ON_BOARD' && s.legIndex === 1 && !!s.ride?.getOffFired },
  { id: 'transfer', title: 'S9 Transfer at Diagonal (engine)', test: (s) => s.name === 'TRANSFER' },
  { id: 'platform-l5', title: 'S7 Platform L5 (engine)', test: (s) => s.name === 'WAITING' && s.legIndex === 3 },
  { id: 'onboard-l5', title: 'S8 On board L5 (engine)', test: (s) => s.name === 'ON_BOARD' && s.legIndex === 3 },
  { id: 'exit', title: 'S10 Exit Sagrada Família (engine)', test: (s) => s.name === 'EXITING' },
  { id: 'walk-final', title: 'S4 Final walk (engine)', test: (s) => s.name === 'WALK' && s.legIndex === 4 && walked(s) >= 40 },
  { id: 'arrived', title: 'S11 Arrived (engine)', test: (s) => s.name === 'ARRIVED' },
];

/** A named checkpoint, or a bare state name (`ON_BOARD` = the first time the state holds). */
export function findCheckpoint(id: string): Checkpoint | undefined {
  const named = CHECKPOINTS.find((c) => c.id === id);
  if (named) return named;
  const name = STATE_NAMES.find((n) => n === id.toUpperCase());
  return name ? { id: name, title: name, test: (s) => s.name === name } : undefined;
}

export interface ReplayOptions {
  cfg?: EngineConfig;
  /** routeChosen preferences (dev `preferLift=1`). */
  prefs?: JourneyPrefs;
  seed?: number;
  /** Fake seconds after the start before giving up. */
  maxSeconds?: number;
}

export interface ReplayResult {
  id: string;
  reached: boolean;
  state: JourneyState;
  now: number;
  page: HudPage;
  /** Every event applied, in order (determinism tests). */
  events: EngineEvent[];
}

/** HUD page for a replayed state. */
export function pageFor(state: JourneyState): HudPage {
  return state.name === 'IDLE' ? 'home' : 'journey';
}

export function replayScenario(data: FixtureData, checkpointId: string, options: ReplayOptions = {}): ReplayResult {
  const cfg = options.cfg ?? DEFAULT_CONFIG;
  const checkpoint = findCheckpoint(checkpointId);
  if (!checkpoint) throw new Error(`unknown checkpoint ${checkpointId}`);
  const scenario = data.scenario;
  const start = data.startMs;
  let now = start;
  let state = initialState(now);
  const events: EngineEvent[] = [];
  const queue: EngineEvent[] = [];
  const polls = new Map<string, { station: RealtimeStation; everyMs: number; nextAt: number }>();
  const answer = (key: string, station: RealtimeStation): EngineEvent => ({ type: 'arrivals', now, key, arrivals: data.arrivals(toStationRef(station), now).data });
  const mock = new MockGps({ mode: 'route', origin: scenario.origin.location, seed: options.seed ?? 1, startMs: start, now: () => now });
  let reached = false;

  const setMode = (mode: LocationMode) => {
    if (mode === 'high') void mock.start({ accuracy: 'high', intervalMs: 1000, distanceFilterM: 5 });
    else if (mode === 'station') void mock.start({ accuracy: 'high', intervalMs: 1000, distanceFilterM: 0 });
    else if (mode === 'medium') void mock.start({ accuracy: 'medium', intervalMs: cfg.LOCATION_UNDERGROUND_INTERVAL_S * 1000, distanceFilterM: 10 });
    else void mock.stop();
    if (mode === 'oneShot') {
      const fix = mock.fixAt(now, locationContext(state));
      if (fix) queue.push({ type: 'fix', now, fix });
    }
  };
  mock.onFix((fix) => queue.push({ type: 'fix', now, fix }));

  const handle = (effect: Effect) => {
    switch (effect.type) {
      case 'fetchPlan':
        queue.push({ type: 'planResult', now, requestId: effect.requestId, itineraries: data.plan(effect.time, effect.from).data });
        return;
      case 'fetchStationData':
        queue.push({
          type: 'stationData',
          now,
          stationId: effect.stationId,
          exits: data.exits(effect.stationId, now).data,
          transfers: data.transfers(effect.stationId, now).data,
        });
        return;
      case 'startRealtime':
      case 'refreshRealtime': {
        // Same rules as runtime/pollers.ts: the poll set follows the state; a start answers now.
        const plan = desiredPolls(state, now, cfg).find((p) => p.key === effect.key);
        const station = effect.type === 'startRealtime' ? effect.station : plan?.station;
        if (!station) return;
        const everyMs = plan?.everyMs ?? cfg.REALTIME_POLL_S * 1000;
        polls.set(effect.key, { station, everyMs, nextAt: now + everyMs });
        queue.push(answer(effect.key, station));
        return;
      }
      case 'stopRealtime':
        return;
      case 'pollAlerts':
        if (effect.lines.length) queue.push({ type: 'alerts', now, alerts: [] });
        return;
      case 'setLocationMode':
        setMode(effect.mode);
        return;
      case 'fetchWalk':
        queue.push({ type: 'walkError', now, requestId: effect.requestId, code: 'NOT_FOUND' });
        return;
      default:
        return;
    }
  };

  const apply = (next: EngineEvent) => {
    const result = step(state, next, cfg);
    events.push(next);
    state = result.state;
    for (const effect of result.effects) handle(effect);
  };
  const fire = (event: EngineEvent) => {
    queue.push(event);
    while (queue.length && !reached) {
      apply(queue.shift() as EngineEvent);
      if (checkpoint.test(state, cfg)) reached = true;
    }
    if (reached) {
      // Answers that arrive at the same instant (arrivals, station data) still land, so the
      // checkpoint shows what the screen shows a moment later; nothing else moves on.
      for (const next of queue.splice(0)) {
        if (next.type === 'arrivals' || next.type === 'stationData' || next.type === 'alerts') apply(next);
      }
    }
  };

  // The user opens Routex (one-shot fix), picks the destination, then route option 1.
  setMode('oneShot');
  fire({ type: 'tick', now });
  if (!reached) fire({ type: 'destinationSelected', now, place: scenario.destination });
  now += 5_000;
  const pick = state.options?.[scenario.option ?? 0] ?? state.options?.[0];
  if (!reached && state.name === 'READY' && pick) fire({ type: 'routeChosen', now, itineraryId: pick.id, ...(options.prefs ? { prefs: options.prefs } : {}) });

  const maxSeconds = options.maxSeconds ?? 3 * 3600;
  let atEntranceSince: number | null = null;
  for (let i = 0; i < maxSeconds && !reached; i++) {
    now += 1000;
    fire({ type: 'tick', now });
    const wanted = desiredPolls(state, now, cfg);
    for (const key of [...polls.keys()]) if (!wanted.some((p) => p.key === key)) polls.delete(key);
    for (const plan of wanted) if (!polls.has(plan.key)) polls.set(plan.key, { station: plan.station, everyMs: plan.everyMs, nextAt: now });
    for (const [key, poll] of polls) {
      if (reached || now < poll.nextAt) continue;
      poll.everyMs = wanted.find((p) => p.key === key)?.everyMs ?? poll.everyMs;
      poll.nextAt = now + poll.everyMs;
      fire(answer(key, poll.station));
    }
    if (reached) break;
    mock.pump(now, locationContext(state));
    if (queue.length) fire(queue.shift() as EngineEvent);
    if (reached) break;

    // What a user does (hud-design §7 clicks): inside the station → "I'm inside"; boards the
    // train as it leaves; walks the transfer corridor in 90 s. Exits and arrival are automatic.
    if (state.name === 'AT_STATION' && walked(state) >= legLength(state) - 15) {
      atEntranceSince ??= now;
      if (now - atEntranceSince >= 3_000) {
        atEntranceSince = null;
        fire({ type: 'confirm', now });
      }
    } else if (state.name === 'WAITING' && !checkpoint.noBoardClick && state.target && now >= state.target.at) {
      fire({ type: 'confirm', now });
    } else if (state.name === 'TRANSFER' && state.transferStartedAt !== undefined && now - state.transferStartedAt >= 90_000) {
      fire({ type: 'confirm', now });
    } else if (state.name === 'ARRIVED' && !reached) {
      break;
    }
  }
  return { id: checkpoint.id, reached, state, now, page: pageFor(state), events };
}

/** The view the HUD shows at a replayed checkpoint (scenario seed places, no banner). */
export function checkpointView(data: FixtureData, result: ReplayResult, cfg: EngineConfig = DEFAULT_CONFIG): HudScreenView {
  const ui: HudUi = { ...initialUi(), page: result.page };
  const seed = data.scenario.seed;
  return buildView(result.state, {
    now: result.now,
    ui,
    places: { v: 1, ...(seed.places.home ? { home: seed.places.home } : {}), ...(seed.places.work ? { work: seed.places.work } : {}), favourites: seed.places.favourites },
    recents: seed.recents,
    banner: null,
    tmbDate: '01/12/2026',
    cfg,
  });
}
