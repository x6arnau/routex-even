# Routex – Navigation engine

**Status:** v1.0 — 2026-12-05. Every transition below is implemented (validated in unit tests and the simulator). History: slice 2 implemented the skeleton: `src/engine/{config,types,geo,progress,timing,alerts,journey}.ts` with transitions #1–6, 12–13, 15, 17–18, 21–25, 27 and 32 (the rest are rejected as `ignored` until their slice lands). Slice 4 adds #19–21 and §14. Slice 5 adds walking guidance: §3.2 smoothing, §4.2 turn-around, §5.5 derived maneuvers, `repeat`, `engine/heading.ts` (§6), `engine/offroute.ts` and #7–10 (§8). Slice 7 adds persistence and resume: `engine/resume.ts` (saved format, validation, staleness), `PAUSED` and #28–31 (§18). Slice 10 adds service alerts (#33, §16) and the re-plan sub-state (#8b, #11, §8.3).

The navigation engine turns a chosen `Itinerary` plus a live stream of location fixes, real-time arrivals, service alerts and clock ticks into a **journey state**, a **HUD view model** and **alerts**. Everything the glasses show during a journey comes from here.

Related docs: [architecture](./architecture.md) · [data sources](./data-sources.md) · [decisions](./decisions.md) · [testing](./testing.md) · monorepo [display](../../../docs/display.md), [background lifecycle](../../../docs/background-lifecycle.md), [device APIs](../../../docs/device-apis.md), [contextual menu](../../../docs/contextual-menu.md).

---

## 1. Purpose and boundaries

### 1.1 What the engine is

- **Pure TypeScript**, no React, no SDK imports, no `fetch`, no `Date.now()`, no `localStorage`. It runs identically in the WebView, in unit tests and in a replay harness.
- A **reducer with effects**: `step(state, event) → { state, effects, view, alerts }`. The clock is an input (`event.now`), never read inside.
- Lives in `src/engine/`:

| File | Responsibility |
|---|---|
| `engine/journey.ts` | State machine, transition table, effect emission, view-model assembly |
| `engine/progress.ts` | Fix filtering, smoothing, speed, polyline snapping, progress / remaining distance and time, maneuver tracking |
| `engine/offroute.ts` | Off-route detection, hysteresis, reroute / re-plan decisions and rate limits |
| `engine/heading.ts` | Heading source selection, smoothing, labelled source |
| `engine/alerts.ts` | Engine alerts (maneuver, get-off, only-just, service alerts), dedupe, priorities |
| `engine/timing.ts` | Departure targeting, "only just / run", on-board dead-reckoning, cadences |

### 1.2 Inputs

| Input | Source (shell side) | Notes |
|---|---|---|
| `Itinerary` | `GET /plan` via `RoutingProvider` | One chosen option out of ≤ 3. Legs are `WALK` or `SUBWAY` in v1 |
| `WalkRoute` | `GET /walk` via `WalkProvider` | Replaces a walk leg's `geometry` + `steps` (initial fetch and reroutes) |
| Location fixes | `location/location.ts` (SDK `startAppLocationUpdates` + `onAppLocationChanged`); `location/mock-gps.ts` in dev | `AppLocation { latitude, longitude, accuracy?, altitude?, speed?, heading?, timestamp? }` |
| Phone compass (optional) | `DeviceOrientationEvent` / `webkitCompassHeading`, only after the user taps to enable on the phone | Fed as a separate `compass` event |
| Real-time arrivals | `GET /realtime/metro/:stationCode`, `GET /realtime/fgc/:stopId` via `RealtimeProvider` | `Arrival { line, headsign, platform?, track?, at, realtime, source }` |
| Station data | `GET /stations/:stationId/exits`, `/transfers` via `StationProvider` | `StationExit[]`, `TransferInfo[]` |
| Service alerts | `GET /alerts?lines=…` via `AlertsProvider` | `ServiceAlert { id, lines, header, description, activeFrom, activeTo, severity }` |
| User input | `glasses/input.ts` → semantic events | `confirm` (click), `back`, `menu(itemID)`, `repeat` |
| Clock | `tick` event every 1 s from the shell | Every event carries `now` (epoch ms) |

### 1.3 Outputs

| Output | Consumer | Notes |
|---|---|---|
| `JourneyState` | `store/journey-store.ts` (persistence), phone UI | Serializable; see [§18](#18-persistence-and-resume) |
| `HudViewModel` | `glasses/view.ts` + `glasses/screens/*.ts` | Locale-neutral: message keys + params; `i18n/es.ts` / `en.ts` resolve the strings. The view diffs it and sends only changed containers |
| `EngineAlert[]` | `glasses/screens/*` banner slot | Visual only (no speaker on G2, no push notifications) |
| `Effect[]` | Effect runner `src/runtime/runner.ts` (results come back as engine events stamped with the injected clock; location modes via `src/runtime/location-mode.ts`) | `fetchWalk`, `fetchPlan`, `fetchStationData`, `startRealtime`, `stopRealtime`, `pollAlerts`, `setLocationMode`, `persist`, `redrawMinimap` (declared, never emitted: map redraws are decided by `src/runtime/map-frames.ts` at compose time, slice 9) |

### 1.4 What the engine does not do

- No network, rendering, image encoding, tile fetching or storage I/O (those are effects executed by the shell).
- No routing of its own: it never computes walking routes, only consumes `/walk` and `/plan`.
- No step-free routing, best-carriage advice, crowding or fares (not in v1).
- **Not an emergency-routing tool.** Copy and behaviour must never suggest otherwise (Even Hub review rule).

### 1.5 Engine-internal types (not API; implemented in `src/engine/types.ts`)

These live in `engine/` (or `glasses/types.ts` for the view model). They are internal and are **not** fields of the Worker API.

```ts
type JourneyStateName =
  | 'IDLE' | 'PLANNING' | 'READY' | 'WALK' | 'REROUTING' | 'AT_STATION'
  | 'WAITING' | 'ON_BOARD' | 'TRANSFER' | 'EXITING' | 'ARRIVED' | 'PAUSED';

interface JourneyState {
  name: JourneyStateName;
  // ...persisted fields: see §18.1
  replan?: { status: 'pending' | 'ready' | 'failed'; itineraries?: Itinerary[] }; // mid-journey re-plan sub-state (#11, #8b)
}

type EngineEvent =
  | { type: 'tick'; now: number }
  | { type: 'fix'; now: number; fix: AppLocation }
  | { type: 'compass'; now: number; headingDeg: number; accuracyDeg?: number }
  | { type: 'destinationSelected'; now: number; place: Place; useCached?: boolean } // useCached: gpsWait "use last position"
  | { type: 'planResult'; now: number; requestId: number; itineraries: Itinerary[] } | { type: 'planError'; now: number; requestId: number; code: string }
  | { type: 'routeChosen'; now: number; itineraryId: string }
  | { type: 'walkResult'; now: number; requestId: number; legIndex: number; route: WalkRoute } | { type: 'walkError'; now: number; requestId: number; code: string }
  | { type: 'stationData'; now: number; stationId: string; exits?: StationExit[]; transfers?: TransferInfo[] }
  | { type: 'arrivals'; now: number; key: string; arrivals: Arrival[]; stale?: boolean } | { type: 'arrivalsError'; now: number; key: string }
  | { type: 'alerts'; now: number; alerts: ServiceAlert[] }
  | { type: 'confirm'; now: number }                 // click on the event-capture container
  | { type: 'back'; now: number }                    // double-tap on a non-root page
  | { type: 'menu'; now: number; itemID: 1 | 2 | 3 | 4 | 5 }
  | { type: 'repeat'; now: number }                  // long press, if the HUD maps it to "repeat instruction"
  | { type: 'restore'; now: number; saved: PersistedJourney }
  | { type: 'resumeGap'; now: number; gapMs: number }; // tick gap → WebView was suspended
```

`AppLocation`, `Place`, `Itinerary`, `Leg`, `Maneuver`, `WalkRoute`, `StationExit`, `Arrival`, `TransferInfo`, `ServiceAlert` are the canonical types from `shared/types.ts` (see [architecture](./architecture.md)).

Implementation notes (slice 2; slice 4 adds `state.departure` (§14 status with hysteresis), `target.floorAt`, the `refreshRealtime` effect and the `departure_missed` / `other_route` / `next_train` alerts):

- The engine never imports the SDK: a fix is the engine's own `Fix` type, structurally identical to `AppLocation`. `step()` returns `{ state, effects, alerts, ignored? }`; the HUD view model is built outside the reducer by `buildView(state, ctx)` in `src/glasses/view.ts`, and `screenForState()` in `journey.ts` holds the state → screen table of §2.1.
- An event that is not valid in the current state returns `ignored` with the **same** state object and no effects (testing J3).
- Leg index: in `WALK` / `AT_STATION` / `EXITING`, `legIndex` is the walk leg (in `EXITING`, the street walk about to start); in `WAITING` / `ON_BOARD` / `TRANSFER` it is the `SUBWAY` leg waited for or ridden (in `TRANSFER`, the next one).
- On-board stops (§11): `reached` = largest *i* with `est_i ≤ now`, `left` = largest *i* with `est_i + DWELL_S ≤ now`. *Stops remaining* = `n − reached` (stops still to arrive at, alighting stop included, so `7 paradas` right after boarding at Espanya); the get-off alert fires when `left ≥ n − 1` (or at boarding for `n = 1`).
- `routeChosen` prefetches station data for every station of the chosen itinerary (boarding, transfers, alighting), so exits and transfer hints are known before going underground.
- **Request ids.** `fetchPlan` and `fetchWalk` effects carry a `requestId` from a counter in `JourneyState` (`reqSeq`, kept across journeys); the runner echoes it in `planResult` / `planError` / `walkResult` / `walkError`. The engine accepts a plan answer only for the pending `planReq` and a walk answer only for the pending request of that leg (`walkReq[legIndex]`); anything else (a plan cancelled with double-tap, a /walk of an earlier itinerary) is `ignored`. A replaced walk leg also drops that leg's announced maneuver stages (#9).
- **Planning origin (#1).** `destinationSelected` plans from the last good (else last) fix only if it is at most `PLAN_FIX_MAX_AGE_S` old; with `useCached` (the user accepted it on gpsWait) up to `PLAN_FIX_CACHED_MAX_S`. Otherwise the event is `ignored`, and the runtime asks for a one-shot fix and shows gpsWait if it does not answer within 1 s ([HUD S12](./hud-design.md)). `planOrigin()` in `journey.ts` is shared by both sides.
- **Walk progress seed.** Entering `WALK` (#4, #25 by click, fix or `EXIT_TIMEOUT_S`) seeds `s` from the last fix only when it is at most `FIX_MAX_AGE_S` old and within `max(OFFROUTE_MIN_M, accuracy)` of the leg; otherwise `s = 0` (the leg start, i.e. the exit). A fix from before going underground would otherwise project anywhere on the final leg and, with monotonic progress, cause a false `ARRIVED`.
- **Location off when leaving `ARRIVED` (#32)** by click, `back` or `ARRIVED_IDLE_S`: `setLocationMode(off)` is emitted if the stream is still on (left within `ARRIVED_GPS_OFF_S`).

---

## 2. Journey state machine

### 2.1 States

| State | Meaning | Screen | Location mode |
|---|---|---|---|
| `IDLE` | No journey. Home / destination lists | S1 `home`, S2 `destinations` | Off (one-shot `getAppLocation` for search bias only) |
| `PLANNING` | `/plan` request in flight | S3 `routeOptions` (loading) | One-shot |
| `READY` | ≤ 3 options shown; user picks one | S3 `routeOptions` | One-shot |
| `WALK` | Walking a `WALK` leg (to a station, between stations, or to the destination) | S4 `walk` (S5 `overview` on click) | High, 1 s, 5 m filter |
| `REROUTING` | Off route; new `/walk` in flight (a `/plan` re-plan is the `replan` sub-state, #11) | S4 `walk` + "Recalculating" banner | High |
| `AT_STATION` | Within 300 m of the boarding station entrance | S6 `approach` | High, 1 s, **no** distance filter (`station` mode: a phone standing still above ground keeps reporting, so silence means underground, §10.1) |
| `WAITING` | On the platform (assumed or confirmed) | S7 `platform` | Medium, 5 s (`LOCATION_UNDERGROUND_INTERVAL_S`), only to detect surfacing |
| `ON_BOARD` | Riding a `SUBWAY` leg | S8 `onBoard` | Medium, 5 s (`LOCATION_UNDERGROUND_INTERVAL_S`), only to detect surfacing |
| `TRANSFER` | Changing lines inside a station | S9 `transfer` | Medium, 5 s (`LOCATION_UNDERGROUND_INTERVAL_S`), only to detect surfacing |
| `EXITING` | Leaving the alighting station | S10 `exit` | High |
| `ARRIVED` | Destination reached | S11 `arrived` | Off after 30 s |
| `PAUSED` | Restoring after a cold start or a suspension gap | S12 `system` | Re-armed |

`WALK` is one state for every walk leg; the current `legIndex` and whether `leg.to` is a station or the destination decide the copy. The overview map (S5) is a view toggle inside `WALK`, not a state.

### 2.2 Diagram

```mermaid
stateDiagram-v2
    [*] --> IDLE
    [*] --> PAUSED : cold start with saved journey (≤ 4 h)

    IDLE --> PLANNING : destinationSelected
    PLANNING --> READY : planResult (≥ 1 option)
    PLANNING --> IDLE : planError / back
    READY --> IDLE : back
    READY --> WALK : routeChosen (first leg WALK)
    READY --> AT_STATION : routeChosen and ≤ 300 m from entrance

    WALK --> REROUTING : off-route ≥ 4 s / menu Reroute
    REROUTING --> WALK : walkResult / walkError (keep old leg)
    WALK --> AT_STATION : ≤ 300 m to entrance (next leg SUBWAY)
    WALK --> ARRIVED : within 20 m of destination

    AT_STATION --> WALK : > 400 m from entrance
    AT_STATION --> WAITING : confirm / underground heuristic
    WAITING --> ON_BOARD : confirm / target train departed
    ON_BOARD --> WAITING : menu Next train (missed it)
    ON_BOARD --> TRANSFER : alighting stop reached, next leg SUBWAY
    ON_BOARD --> EXITING : alighting stop reached, next leg WALK
    TRANSFER --> WAITING : confirm / transfer time elapsed
    EXITING --> WALK : fix near exit / confirm / timeout

    PAUSED --> WALK
    PAUSED --> AT_STATION
    PAUSED --> WAITING
    PAUSED --> ON_BOARD
    PAUSED --> TRANSFER
    PAUSED --> EXITING
    PAUSED --> IDLE : End route
    IDLE --> IDLE : restore of a stale journey (discarded, #31)
    ARRIVED --> IDLE : confirm / back / 5 min
    note right of PAUSED
      Also entered from any active state on a
      suspension gap; returns to the reconciled state.
      Menu "End route" (5) goes from any active state to IDLE.
      A mid-journey re-plan is the replan sub-state
      of the active state (no state change, #11).
    end note
```

### 2.3 Transition table

"Active" = `WALK`, `REROUTING`, `AT_STATION`, `WAITING`, `ON_BOARD`, `TRANSFER`, `EXITING`. Tunable names refer to [§19](#19-tunables).

| # | State | Event | Guard | Next state | Side effects |
|---|---|---|---|---|---|
| 1 | `IDLE` | `destinationSelected` | fix ≤ `PLAN_FIX_MAX_AGE_S` old (or ≤ `PLAN_FIX_CACHED_MAX_S` with `useCached`) | `PLANNING` | `fetchPlan(requestId, from = last good fix, to = place, time = now)`; add place to recents (shell) |
| 2 | `PLANNING` | `planResult` | ≥ 1 itinerary | `READY` | Keep first 3; `pollAlerts(lines of all options)` once |
| 3 | `PLANNING` | `planResult` / `planError` | 0 itineraries or error | `IDLE` | Alert `plan_failed` (S12 error) |
| 4 | `READY` | `routeChosen` | first leg `WALK`, distance to boarding entrance > `APPROACH_M` | `WALK` | `setLocationMode(high)`; `fetchWalk` for leg 0 if it has no usable `steps`; `fetchStationData(board station)`; `persist`; start alerts poll |
| 5 | `READY` | `routeChosen` | within `APPROACH_M` of boarding entrance | `AT_STATION` | As #4 plus `startRealtime(board station, line)` |
| 6 | `READY` / `PLANNING` | `back` | — | `IDLE` | — |
| 7 | `WALK` | `fix` | off-route condition held `OFFROUTE_HOLD_S` and reroute allowed ([§8](#8-off-route-detection-and-reroute)) | `REROUTING` | `fetchWalk(from = smoothed pos, to = leg.to)`; alert `off_route` |
| 8 | `WALK` | `menu(2)` Reroute | last reroute ≥ `REROUTE_MANUAL_MIN_S` ago, and no P2 `Menú: Recalcular` banner active (then the HUD opens the S3 re-plan list instead, [HUD §10](./hud-design.md#10-contextual-menu)) | `REROUTING` | As #7 |
| 8b | `AT_STATION`/`WAITING`/`ON_BOARD`/`TRANSFER`/`EXITING` | `menu(2)` | ≥ `REPLAN_MIN_INTERVAL_S` since last /plan | (unchanged, re-plan pending) | `fetchPlan(from = current pos or next stop, to = destination)`; `replan` sub-state as #11, but the S3 re-plan list opens as soon as results arrive (the user asked) |
| 9 | `REROUTING` | `walkResult` | — | `WALK` | Replace leg geometry + steps; reset snapping and maneuver stages; re-run departure check ([§14](#14-only-just--run)); `persist` |
| 10 | `REROUTING` | `walkError` / timeout `REROUTE_TIMEOUT_S` | — | `WALK` | Keep old leg; show direct-bearing arrow to `leg.to`; back-off next attempt |
| 11 | `REROUTING` / `WALK` | departure check | planned departure missed **and** no next train on the line within `MAX_WAIT_S`, or detour adds > `REPLAN_WALK_GROWTH_S` | (unchanged) | `fetchPlan(from = current pos, to = destination)`, rate-limited `REPLAN_MIN_INTERVAL_S`; set `replan = { status: 'pending' }`; on `planResult` set `replan = { status: 'ready', itineraries }` and raise alert `other_route` (P2). The S3 re-plan list is shown only from menu item 2; choosing an option replaces the itinerary and re-enters the matching state. The old itinerary stays active (guidance continues) until then |
| 12 | `WALK` | `fix` / `tick` | next leg `SUBWAY` and remaining distance to entrance ≤ `APPROACH_M` | `AT_STATION` | Select entrance ([§9](#9-station-approach)); `startRealtime(station, line, REALTIME_POLL_S)`; alert `approach`; `setLocationMode(station)` (no distance filter, §10.1) |
| 13 | `WALK` | `fix` | last leg and arrival condition ([§15](#15-arrival-detection)) | `ARRIVED` | `stopRealtime`; `setLocationMode(off)` after `ARRIVED_GPS_OFF_S`; `persist(cleared)` |
| 14 | `AT_STATION` | `fix` | distance to entrance > `APPROACH_EXIT_M` | `WALK` | `stopRealtime`; `setLocationMode(high)` (back to the 5 m filter) |
| 15 | `AT_STATION` | `confirm` | — | `WAITING` | Lock target departure; keep realtime polling |
| 16 | `AT_STATION` | `tick` | underground or time heuristic ([§10.1](#101-at_station--waiting)) | `WAITING` | As #15; alert `underground`; `waitingBy = gps \| time` |
| 16b | `WAITING` (reached by #16, no click) | `fix` | good fix with accuracy ≤ `EXIT_FIX_ACCURACY_M` farther than `UNDERGROUND_RADIUS_M` from both the entrance and the station point | `AT_STATION` | The user never went down: S6 again, the train tracked (unlocked), location mode `station` |
| 17 | `WAITING` | `confirm` | — | `ON_BOARD` | Anchor timeline at `now` (boarded = confirmed); `stopRealtime(board station)`; start sparse on-board poll |
| 18 | `WAITING` | `tick` / `arrivals` | target train departed + `BOARD_GRACE_S` | `ON_BOARD` | Anchor timeline at target departure (boarded = assumed); same as #17 |
| 19 | `WAITING` | `menu(3)` Next train | — | `WAITING` | Retarget to the next arrival on the same line + direction |
| 19b | `AT_STATION` / `TRANSFER` | `menu(3)` Next train | — | (unchanged) | Retarget to the next arrival on the same line + direction; immediate `startRealtime` poll |
| 20 | `ON_BOARD` | `menu(3)` Next train | boarded = assumed, within `UNDO_BOARD_S` | `WAITING` | Retarget to the next arrival; restart realtime polling |
| 21 | `ON_BOARD` | `tick` / `confirm` / `fix` | stop index reaches alighting stop − 1 and train departs it | `ON_BOARD` | Alert `get_off_next` (single-shot); prefetch exit data + final `/walk` |
| 22 | `ON_BOARD` | `tick` / `confirm` | alighting stop reached; next leg `SUBWAY` (or in-station `WALK` then `SUBWAY`) | `TRANSFER` | Load `TransferInfo`; `startRealtime(transfer station, next line)`; alert `transfer` |
| 23 | `ON_BOARD` | `tick` / `confirm` | alighting stop reached; next leg `WALK` to street | `EXITING` | Select exit ([§13](#13-exit-selection)); `fetchWalk(exit → leg.to)` if not prefetched |
| 24 | `TRANSFER` | `confirm` / `tick` | confirm, or transfer walk time × `TRANSFER_TIME_FACTOR` elapsed | `WAITING` | Lock target departure on the new line |
| 25 | `EXITING` | `fix` / `confirm` / `tick` | fix with accuracy ≤ `EXIT_FIX_ACCURACY_M` within `EXIT_RADIUS_M` of exit or walk leg; or confirm; or `EXIT_TIMEOUT_S` | `WALK` | `stopRealtime`; reset snapping on the new walk leg |
| 26 | `EXITING` → `WALK` | (same) | next leg after the walk is `SUBWAY` at another station | `WALK` (then #12) | Out-of-station transfer: normal walk guidance to the next entrance |
| 27 | Active | `menu(5)` End route | — | `IDLE` | `stopRealtime`; `setLocationMode(off)`; `persist(cleared)` |
| 28 | Active | `resumeGap` | gap > `SUSPEND_GAP_S` | `PAUSED` (`paused.cold = false`) | `rearmLocation`; the screen of the paused state stays up; realtime and alerts are refetched when #30 reconciles (the pollers follow the state) |
| 29 | `IDLE` (start) | `restore` | valid record (`engine/resume.ts`), `savedAt` ≤ `RESUME_MAX_AGE_H` ago and final arrival + `RESUME_GRACE_S` not past | `PAUSED` (`paused.cold = true`) | `setLocationMode` of the saved state (re-armed); `fetchStationData` for stations without data; S12 "Resuming route" |
| 30 | `PAUSED` | first fresh **good** `fix`, or `RESTORE_WAIT_S` elapsed (`tick`) | — | reconciled state ([§18.3](#183-reconciliation-on-resume)) | `persist`; `pollAlerts`; that state's polls / location mode; alert `resumed` (`from`, `cold`, `fix`, `check`) |
| 31 | `IDLE` (start) | `restore` | stale: saved more than `RESUME_MAX_AGE_H` ago, or final arrival + `RESUME_GRACE_S` < now | `IDLE` | `persist(cleared)`; alert `route_ended` (`reason: age \| ended`); S1 with the "Route ended" note. An invalid record is `ignored` |
| 32 | `ARRIVED` | `confirm` / `back` / `ARRIVED_IDLE_S` | — | `IDLE` | `setLocationMode(off)` if still on |
| 33 | Any | `alerts` | matching alert not seen yet ([§16](#16-service-alert-matching)) | (unchanged) | Alert `service_alert` |

Menu items 1 (Overview) and 4 (Alerts) are HUD-local view toggles and never reach the engine.

Double-tap handling is owned by the HUD: on S1 (root) it calls `shutDownPageContainer(1)`; elsewhere it emits `back`. During an active journey `back` from S4–S10 returns to S1 **without ending the journey** (the journey keeps running and S1 shows "Resume route"); ending is explicit via menu item 5.

---

## 3. Location processing

All position math happens on filtered fixes. The raw stream is kept only for the dev replay log.

### 3.1 Fix acceptance

| Check | Rule | Default |
|---|---|---|
| Valid | finite lat/lon, not `0,0` | — |
| Ordering | `timestamp` (or receive time if missing) > last accepted | — |
| Freshness | `now − timestamp ≤ FIX_MAX_AGE_S` | 10 s |
| Accuracy | `accuracy ≤ FIX_MAX_ACCURACY_M` → **good**; up to `FIX_DEGRADED_ACCURACY_M` → **degraded** (display only); worse → rejected | 50 m / 100 m |
| Missing accuracy | treat as `FIX_DEFAULT_ACCURACY_M` (assumption) | 20 m |
| Jump | implied speed from the last good fix > `MAX_WALK_SPEED_MPS` and not explained by `accuracy` (distance − accuracy_prev − accuracy_new > speed limit × dt) → rejected, unless `JUMP_CONFIRM_FIXES` consecutive fixes agree (e.g. after leaving a tunnel) | 8 m/s, 3 fixes |

Degraded fixes update the "you are roughly here" display and the station-approach distance, but never trigger off-route, maneuver stages or arrival.

**No fix:** if no good fix arrives for `FIX_LOST_S` (default 15 s) the engine sets `gps: 'lost'`. Above ground in `WALK` the HUD keeps S4 and shows the P7 banner `Sin GPS · hace {n}s` (HUD S4 edge states); underground it feeds the boarding heuristics ([§10](#10-waiting-and-boarding-detection)).

### 3.2 Smoothing

A 2-D "Kalman-lite" per axis in local metres (see [§4.1](#41-local-projection)):

```
P_pred = P + Q · dt            Q = 2 m²/s   (walking process noise)
K      = P_pred / (P_pred + σ²) σ = max(accuracy, 3 m)
x      = x + K · (z − x)
P      = (1 − K) · P_pred
```

- Reset to the raw fix when `dt > 10 s` or after a confirmed jump.
- The smoothed position drives snapping, the minimap and ETA. The raw fix is used only for arrival-radius checks (to avoid smoothing lag at the door).

Implementation notes (slice 5; `smoothFix` in `engine/progress.ts`, `JourneyState.smooth`, not persisted (§18.1, slice 7: `toSavedJourney` drops it)):

- Applied to every accepted fix (good or degraded) in `WALK`, `REROUTING`, `AT_STATION` and `EXITING`; the smoothed position is snapped (§4) and is the reroute origin (§8.2).
- **Prediction (deviation):** when the fix carries a speed and a course, the estimate is first moved `speed · dt` along that course (constant velocity), then the update above runs. The position-only filter trails a 1.4 m/s walker by ~9 m (steady-state K ≈ 0.13 at 10 m accuracy), which would fire maneuver stages late; fixes without a course (e.g. `heading=off`) use the formula as written.
- **Dropped underground:** entering `WAITING` or `ON_BOARD` clears `smooth` (and the §6 derived-course anchor `heading.ref`), so a point from before the ride can never be the "current position" of the egress walk (slice 5 review).
- **Fresh snaps only:** entering `WALK` and applying a `/walk` answer (#4 / #9) seed the progress from the smoothed position, else the last fix, only if it is ≤ `FIX_MAX_AGE_S` old and within `max(OFFROUTE_MIN_M, accuracy)` of the leg; otherwise the progress starts at `s = 0`. A stale point would stick the monotonic progress anywhere on the leg (false arrival, or a reroute loop).
- **Off-route uses the raw fix (deviation):** the §8.1 cross-track `d` is measured from the raw fix around the snapped progress. With Q = 2 m²/s the smoothed position needs ~15 s to show a sustained 30 m sideways step, so testing O2 (off-route after 4.0 s at 30 m) could not hold; the 4 s hold already filters noise.

### 3.3 Speed

- `v_fix = fix.speed` when defined and ≥ 0.
- `v_derived = |p_t − p_(t−Δ)| / Δ` over smoothed positions with `Δ ≥ 5 s`.
- `v = EMA(v_fix ?? v_derived, α = 0.3)`.
- **Moving** when `v ≥ 0.5 m/s`; **stationary** when `v < 0.3 m/s` for 5 s (hysteresis).
- **ETA walking speed:** `v_eta = clamp(w · v_user + (1 − w) · v_plan, 0.8, 1.8)` m/s, where `v_user` is the EMA over moving periods only, `v_plan = leg distance / leg duration` (default `WALK_SPEED_DEFAULT_MPS` = 1.3 m/s if unknown) and `w = min(1, movingSeconds / 60)`.

Implementation notes (slice 4; `updatePace` / `etaSpeedMps` in `engine/progress.ts`, state `JourneyState.pace`, not persisted):

- Fed by the **good** fixes of `WALK`, `REROUTING`, `AT_STATION` and `EXITING` only (a fix on board would measure the train). Samples are clamped to `[0, MAX_WALK_SPEED_MPS]`. `v_derived` uses the raw accepted fixes (re-anchored every ≥ 5 s), not the smoothed ones: over ≥ 5 s the noise is small and the smoothing would only add lag.
- `movingS` counts the time between two moving samples, gaps over 10 s excluded. Reset at the start of every journey.
- `v_eta` feeds `remainingLegS` (S4/S6 time to go, §4.3) and the §14.1 formula: on the walk to a station, and in `TRANSFER` as `remainingM / v_eta` with `remainingM` the planned remaining transfer distance (time-based, `transferTiming`). Constants: `SPEED_EMA_ALPHA` 0.3, `SPEED_DERIVE_MIN_S` 5, `MOVING_MIN_MPS` 0.5, `STATIONARY_MAX_MPS` 0.3, `STATIONARY_HOLD_S` 5, `PACE_FULL_WEIGHT_S` 60 (§19).

---

## 4. Map-matching to the leg polyline

### 4.1 Local projection

On leg start the polyline (polyline6 or `[lat, lon][]`) is decoded and projected to a local equirectangular frame around the leg's first point:

```
x = R · (λ − λ0) · cos φ0      y = R · (φ − φ0)      R = 6 371 000 m
```

Error is well under 1 % over a few kilometres, which is enough for walking legs. The engine precomputes segment lengths `ℓ_i` and cumulative distances `C_i` (`C_0 = 0`, `C_n = legLength`).

### 4.2 Projection onto segments

For segment `A_i → A_(i+1)` and position `P`:

```
t  = clamp( ((P − A_i) · (A_(i+1) − A_i)) / ℓ_i² , 0, 1 )
Q  = A_i + t · (A_(i+1) − A_i)
d  = |P − Q|                       (cross-track distance)
s  = C_i + t · ℓ_i                 (along-track progress)
```

- **Search window:** segments from `lastIndex − 2` up to `SNAP_LOOKAHEAD_M` (100 m) ahead of the last progress. This keeps a route that doubles back on itself from snapping to the wrong pass.
- **Cost:** `cost = d + SNAP_BACKTRACK_PENALTY · max(0, s_last − s)`, penalty 0.5 per metre. Pick the minimum-cost candidate.
- **Full search:** if the windowed best `d` exceeds the off-route threshold, search all segments once; accept a jump only if the new candidate holds for 2 consecutive fixes.
- **Monotonic progress:** `s` may drop by at most `SNAP_BACKTRACK_TOLERANCE_M` (10 m) per fix as GPS noise. Larger sustained drops (≥ 20 m over 10 s while on-route) mean the user is walking backwards: the HUD shows "Turn around / Da la vuelta" and, if it continues for 30 m, the off-route path triggers a reroute.

Implementation notes (slice 5; `snapProgress` / `updateTurnAround` in `engine/progress.ts`):

- The walk progress keeps the **peak** `maxM` (furthest raw snapped `s` of fixes with accuracy ≤ 50 m; a confirmed full-search jump moves it) and `dropM = maxM − s_raw`.
- **Backward walk:** "sustained" is read as `dropM ≥ TURN_AROUND_DROP_M` (20 m) on **2 consecutive good on-route fixes with the drop still growing** (within 1 m of noise). The "over 10 s" wording cannot be a window (a walker covers 14 m in 10 s), so it is not used as one. The flag clears as soon as the drop shrinks (the user turned).
- **Wrong way (§6):** with `headingSource = 'gps'`, a raw course > `WRONG_WAY_DEG` (120°) off the route bearing at `s` for `WRONG_WAY_M` (10 m) walked also sets the flag. Usually this fires first (~7 s at 1.4 m/s).
- **30 m:** `dropM ≥ TURN_AROUND_REROUTE_M` counts as "away" for the §8.1 hold, so the normal off-route rules (4 s, 2 fixes, rate limit) reroute.
- The flag is `walk.turnAround`; the engine raises `turn_around` on its rising edge; the HUD shows P4 `Da la vuelta` with the U-turn arrow.

### 4.3 Remaining distance and time

| Quantity | Formula |
|---|---|
| Remaining in leg | `remainingLegM = legLength − s` |
| Remaining walk time | `remainingLegS = remainingLegM / v_eta` |
| Distance to next maneuver | `maneuver.alongM − s` |
| Journey remaining distance | `remainingLegM + Σ` lengths of later legs (walk geometry length; transit leg geometry length) |
| Journey ETA | If transit legs remain: arrival time of the last `SUBWAY` leg (realtime-shifted, see [§11](#11-on-board-progress-estimation)) + final walk duration scaled by `v_plan / v_eta`. Otherwise `now + remainingLegS` |
| Journey remaining time | `ETA − now` |

The header (`21:43  a pie … 7,5km  23min`, see HUD S4) uses journey totals; the S4 primary block uses the next maneuver.

---

## 5. Maneuvers and announcements

### 5.1 Maneuver source

1. `Leg.steps` from `/walk` (Valhalla or OSRM, normalized to `Maneuver`).
2. Planner `steps` (indoor `stairs` / `elevator` / level changes) for station segments, kept as-is.
3. If neither exists, or `/walk` failed: **derived maneuvers** from polyline bearings ([§5.5](#55-fallback-turns-from-polyline-bearings)).

At leg start each maneuver's `location` is snapped once to the polyline to get `alongM`. Maneuvers that snap more than 30 m from the line are dropped (inconsistent data).

### 5.2 Normalization and merging

Applied client-side on every new walk leg. The Worker may already do some of this; the rules are idempotent.

| Rule | Condition | Action |
|---|---|---|
| Keep structural | `type` ∈ `depart`, `arrive`, `stairs`, `elevator`, `enter_station`, `exit_station`, or `direction = uturn` | Never dropped or merged away |
| Drop no-op continue | `type = continue` or `direction = straight` and the street name does not change (or is empty) | Remove; its distance joins the previous maneuver |
| Keep-left/right noise | `direction` ∈ `slight_left`, `slight_right`, bearing change at the vertex < `NOISE_BEARING_DEG` (30°) and same street | Remove (Valhalla "Queda't a l'esquerra/dreta" pattern) |
| Short maneuver | `distanceM < MERGE_SHORT_M` (15 m) to the next maneuver | Merge with the next: one maneuver at the first location, direction = net bearing change across both (classified per [§5.5](#55-fallback-turns-from-polyline-bearings)), street = the later street |
| Duplicate | Two consecutive turns with the same direction within `MERGE_SHORT_M` | Keep one |
| Unnamed streets | `street` empty | Show direction + distance only; never invent a name |

### 5.3 Next maneuver and stages

- **Next maneuver:** the first maneuver with `alongM > s` that is not marked passed.
- **Passed:** `s > alongM + MANEUVER_PASSED_M` (10 m), or the distance to the maneuver point grows over 2 consecutive good fixes while `s ≥ alongM − 5 m`.

| Stage | Trigger (distance to maneuver) | HUD |
|---|---|---|
| `far` | > 200 m | "Continue 450 m on Carrer de Mallorca" style; arrow = straight |
| `prepare` | ≤ `ANNOUNCE_FAR_M` (200 m) | Arrow + distance + street; alert `maneuver_200` once |
| `near` | ≤ `ANNOUNCE_NEAR_M` (50 m) | Same, emphasized (banner / brighter `textColor`); alert `maneuver_50` once |
| `now` | ≤ `ANNOUNCE_NOW_M` (15 m) or ≤ 5 s at current speed | "Now" text ("Ahora" / "Now"); alert `maneuver_now` once |

- Stages only advance. Each fires at most once per maneuver (stored in `announced` so a restore does not repeat them).
- If a maneuver becomes "next" already inside a stage (short segment), the engine jumps straight to that stage and does **not** fire the skipped ones.
- `repeat` (long press, if mapped) re-shows the current stage banner without changing state. Slice 5: long press on S4 sends `repeat`; the engine answers with a `repeat` alert naming the next maneuver (none = the arrival) and the HUD shows the full instruction as a P5 banner at `textColor` 4 for 5 s. Elsewhere `repeat` is `ignored`.

**Distance formatting** is owned by [HUD §5](./hud-design.md#5-formats-numbers-time-names): < 100 m → nearest 5 m; 100–999 m → nearest 10 m; 1–9.9 km → one decimal (`1,2km` es / `1.2km` en); ≥ 10 km → integer. At stage `now` (≤ `ANNOUNCE_NOW_M` 15 m or ≤ 5 s) the distance is replaced by `Ahora` / `Now`.

### 5.4 Arrow glyphs

The view maps `direction` to a glyph (`↑ ↗ → ↘ ↓ ↙ ← ↖` and the triangle set from [display.md](../../../docs/display.md)); `stairs` / `elevator` / `enter_station` / `exit_station` use text labels. Exact glyph choices belong to the HUD screen spec.

### 5.5 Fallback: turns from polyline bearings

Used when a walk leg has no usable steps.

1. Simplify the projected polyline with Douglas–Peucker, tolerance `DERIVE_SIMPLIFY_M` (5 m).
2. At each interior vertex compute the inbound bearing over the previous ≥ 10 m and the outbound bearing over the next ≥ 10 m; `Δ = normalize(b_out − b_in)` in (−180°, 180°], positive = right.
3. Classify:

| |Δ| | Direction |
|---|---|
| < 20° | none (skip vertex) |
| 20–45° | `slight_left` / `slight_right` |
| 45–135° | `left` / `right` |
| 135–170° | `sharp_left` / `sharp_right` |
| > 170° | `uturn` |

4. Apply the merge rules of [§5.2](#52-normalization-and-merging) (vertices < 15 m apart combine into one net turn).
5. Derived maneuvers have no street name and carry an engine-internal `derived: true` flag; the HUD may show a small "approx." marker.

Implementation notes (slice 5): `deriveManeuvers` / `simplifyIndices` live in `shared/maneuvers.ts` (pure, shared with tests). The engine derives them when the initial `/walk` of a leg without steps fails (`walkError`), or uses a `WalkRoute` the client built with `source: 'derived'`; with no leg geometry at all it falls back to `depart` + `arrive` on a straight line. The flag is `JourneyState.derivedLegs[legIndex]` (per leg, not per maneuver); the HUD prefixes the distance with `~` and leaves the street line empty. A failed **reroute** keeps the old leg and its steps (#10) instead.

**Router steps on the client (slice 5, `adaptWalkSteps`):** every `/walk` answer is normalized again (§5.2, idempotent); its final `arrive` becomes `enter_station` (street = the entrance name) when the leg ends at a station, and on an egress leg's first fetch the first `depart` becomes `exit_station` (api-contract §5.1). The `/walk` target is the chosen entrance on S6, else the planner's `Leg.entrance` of the next SUBWAY leg, else `leg.to` (`walkTarget`).

---

## 6. Heading strategy

The glasses have no compass, and their IMU gives no north-referenced yaw. Heading comes from the phone.

### 6.1 Source priority

| Priority | Source | Use when | Notes |
|---|---|---|---|
| 1 | **GPS course** | `v ≥ HEADING_GPS_MIN_SPEED_MPS` (1.0 m/s) with hysteresis (drop below 0.7 m/s) and fix accuracy ≤ 25 m | `fix.heading` if present, else the bearing between smoothed positions ≥ 8 m apart |
| 2 | **Phone compass** (optional) | User enabled it on the phone (tap required for the iOS permission prompt) and the reading is fresh (< 2 s) with `webkitCompassAccuracy ≤ 25°` when reported | `webkitCompassHeading` (iOS) or `360 − alpha` from an absolute `deviceorientation` event (Android). Reflects where the **phone** points, not the head |
| 3 | **None → north-up** | Neither available | Minimap north-up; departure cue uses a cardinal direction ("Head north-east on …") |

Row 3 implementation (slice 5 review): in `WALK` with no active heading, while the progress on the leg is ≤ `DEPART_CUE_M` (30 m) and the walker is not off route / turned around, the view sets `departCue` (route bearing at the progress + the street being walked) and the `instr` street line reads `Ve hacia el NE por C/ de Mallorca` / `Head NE on C/ de Mallorca` (`walk.headCardinal`); the runtime shows the P7 `walk.startHint` banner on the same condition unless a GPS banner is up (log `start-hint=1|0`).

- **Switching** needs the new condition to hold `HEADING_SWITCH_S` (3 s) to avoid flapping at walking speed.
- **Smoothing:** circular EMA on unit vectors, `α = 0.3`; ignore jumps > 90° from a single GPS fix.
- **Labelled source:** the view model always carries `headingSource: 'gps' | 'compass' | 'none'`; the HUD shows a small indicator so the user knows whether the minimap is heading-up or north-up.
- **Wrong-way at depart:** while moving with `headingSource = 'gps'` and heading differs from the route bearing by > 120° for 10 m, show "Turn around / Da la vuelta" (no reroute unless off-route).
- Open check 7: whether `AppLocation.heading` is present while walking, and whether the compass prompt appears inside the Even app.

Implementation notes (slice 5; `engine/heading.ts`, `JourneyState.heading`):

- Fed by the good fixes of the walking states (`headingFromFix`, with `fix.speed` else the pace EMA for the speed test) and by `compass` events in active states (`headingFromCompass`); every tick re-evaluates freshness and pending switches.
- The 3 s switch hold applies to every change, including the first `none → gps` (no flapping at the start of a walk).
- `heading=off` (dev) strips `fix.heading`: the course is then derived from smoothed positions ≥ 8 m apart, so the source stays `gps` while walking; north-up shows when standing (< 0.7 m/s) without a compass.
- **No IMU / head-up mode:** the glasses' IMU has no north reference and is not used for the heading.
- The view (`glasses/view.ts`) takes `headingSource` and the heading from this state (heading-up minimap, relative bearing arrows), never from the raw fix.

---

## 7. Minimap and overview triggers

The engine decides when a map image is worth sending; `map/minimap.ts` renders it.

- **Redraw** only if the user moved > `MINIMAP_MOVE_PX` (4 px; ≈ 7 m at z16, 1.79 m/px) or heading changed > `MINIMAP_HEADING_DEG` (6°), **and** ≥ `MINIMAP_MIN_INTERVAL_S` (3 s) since the last send.
- No redraw while stationary, in `WAITING`, `ON_BOARD` or `TRANSFER` (no meaningful position).
- The shell serializes image sends and skips a redraw if the previous one has not completed; text never waits for images.
- If the image channel fails (known host bug), the view model keeps working in text-only mode; the engine is unaffected.

---

## 8. Off-route detection and reroute

### 8.1 Detection

```
threshold = max(OFFROUTE_MIN_M, accuracy)        OFFROUTE_MIN_M = 25 m
offRoute  ⇐ d > threshold for ≥ OFFROUTE_HOLD_S (4 s) and ≥ 2 good fixes
onRoute   ⇐ d ≤ OFFROUTE_RETURN_FACTOR · threshold (0.7) for 2 s     (hysteresis)
```

**Suppressed** when:
- the fix is degraded or `gps = 'lost'`;
- within `OFFROUTE_SUPPRESS_START_M` (20 m) of a leg start that is a station exit (exit geometry is fuzzy);
- within `OFFROUTE_SUPPRESS_END_M` (30 m) of a station entrance at the leg end (indoor/approach noise);
- state is not `WALK` (no street reroute in `AT_STATION`; the user is converging on the entrance).

### 8.2 Reroute (walk only)

- **Only `/walk` is re-requested while walking**: `fetchWalk(from = smoothed position, to = leg.to)`. `leg.to` is the chosen entrance, the next station, or the destination.
- **Rate limit:** at most one automatic reroute per `REROUTE_MIN_INTERVAL_S` (15 s). If still off-route when the cooldown ends, request again.
- **Back-off on errors:** 15 s → 30 s → 60 s; reset on success.
- **Timeout:** `REROUTE_TIMEOUT_S` (8 s) → back to `WALK` with the old leg.
- **While `REROUTING` or after a failure:** the HUD shows "Recalculando… / Recalculating…" and a direct-bearing arrow + straight-line distance to `leg.to` (needs a heading; otherwise cardinal text).
- **Manual reroute** (menu item 2) skips the 4 s hold but respects `REROUTE_MANUAL_MIN_S` (5 s).
- Worker cache for `/walk` is 10 min, so identical requests are cheap; a reroute always uses the new origin, so it misses the cache by design.

Implementation notes (slice 5; `engine/offroute.ts`, `journey.ts` #7–#10):

- `d` is the raw fix's cross-track around the snapped progress (§3.2 note); "away" = `d > threshold` or walking back ≥ 30 m (§4.2). Return to on-route needs `OFFROUTE_RETURN_S` (2 s) within 0.7 × threshold. A gap of more than `OFFROUTE_HOLD_S` between good fixes restarts the away run (testing O7). Degraded fixes, the suppression zones and non-walk states are "no evidence" (state unchanged).
- **#7:** in `WALK`, an off-route state and `now ≥ nextRerouteAt` (last reroute + 15 s; after errors 15 → 30 → 60 s) → `REROUTING` with `fetchWalk(reroute: true, from = smoothed position, to = walkTarget)` and an `off_route` alert; checked on every fix and tick (not while `gps = 'lost'`), so a reroute is retried as soon as the cooldown ends.
- **#8:** menu item 2 in `WALK` reroutes at once unless within `REROUTE_MANUAL_MIN_S` of the last reroute (then a `reroute_wait` alert, `Recalculando en {n}s`). The re-plan (#8b, P2 `Menú: Recalcular`) arrived in slice 10 (§8.3): with the event's `replan` flag (set by the HUD while such a banner is up or re-plan options are pending / ready) menu item 2 in `WALK` / `REROUTING` opens the re-plan instead of the walk reroute.
- **#9:** the answer replaces the leg's geometry and steps, re-times the leg (`start = now`, `end = now + durationS`; `legStartedAt = now`), restarts snapping from the current position and the leg's maneuver stages, clears the off-route state and the failure count, and persists.
- **#10:** an error or `REROUTE_TIMEOUT_S` (8 s, checked on ticks) → `WALK` on the old leg, `reroute_failed` alert, `failures + 1`; the request id is dropped so a late answer is `ignored`. The P4 `Sin ruta nueva` state (`reroute.failedAt`) ends when back on route and ≥ `REROUTE_FAILED_SHOW_S` (5 s) after the failure.
- **O5:** an automatic reroute whose user is back on route before the answer returns to `WALK` and drops the request; a manual one is kept.
- While `REROUTING` the old leg is still snapped (pace, off-route), but stages, arrival and approach wait for the new route.
- **#12 ends the reroute presentation:** entering `AT_STATION` clears the off-route state, `reroute.failedAt` and the turn-around flag (none of them apply there, §8.1), so S6 never shows the S4 direct-bearing arrow; the view flags `direct` only in `WALK` / `REROUTING`. Entering `WALK` on a new leg clears them too.
- **A superseded initial `/walk`:** a reroute replaces the leg's pending request id, and the client aborts the initial request (`ABORTED`, ignored). If the reroute then fails, times out or is cancelled (O5) and the leg still has no steps, the §5.5 derived maneuvers are applied as for a failed initial request, so the leg is never left without guidance.
- **Egress request:** `EXITING` asks `/walk` from the chosen exit; entering `WALK` sends no second request while that one is pending (it would supersede it from `leg.from`); without a pending one, an egress leg's request starts at the exit as well.

### 8.3 Re-plan (`/plan`) only when the departure is lost

After every successful reroute, and every `tick` in `WALK` toward a station, the engine runs the departure check of [§14](#14-only-just--run). It calls `/plan` **only** if one of these holds:

1. The planned departure (realtime-adjusted) will be missed **and** no later train on the same line + direction is known within `MAX_WAIT_S` (20 min) — e.g. late night, line closure.
2. The new walk to the station is longer than the original by more than `REPLAN_WALK_GROWTH_S` (5 min): another station or line may now be better.
3. Missing the train pushes the final arrival later by more than `REPLAN_DELAY_S` (10 min) — typically a downstream transfer is lost.

Otherwise a missed metro just retargets the **next train** (no network call beyond realtime). `/plan` is rate-limited to one per `REPLAN_MIN_INTERVAL_S` (60 s, matching the Worker's plan cache) and `REPLAN_MAX_PER_JOURNEY` (5) automatic calls; after that only the menu can trigger it.

Implementation notes (slice 10; `replan`, `replanWanted`, `replanCount` in `JourneyState`, `journey.ts` §8.3 section):

- **What asks for an automatic re-plan (#11):** condition 1 / 3 as the §14.3 "other route" flag (`departure.otherRoute`) in `WALK` / `REROUTING` / `AT_STATION`; condition 2 on a #9 reroute answer toward a station (the next leg is `SUBWAY`) whose walk is longer than the leg's planned walk (its duration before the first reroute, `reroute.planned`) by more than `REPLAN_WALK_GROWTH_S` (`replanWanted = 'departure'`); and a newly announced `severe` service alert on a line still ahead (§16, any active state: "a suspended target line proposes re-plan"). All set `replanWanted`; it fires on the first event at least `REPLAN_MIN_INTERVAL_S` after the last `/plan` (the initial plan counts), at most `REPLAN_MAX_PER_JOURNEY` times (menu re-plans are not counted).
- **Origin (#8b):** the smoothed position (else a fix), either at most `PLAN_FIX_CACHED_MAX_S` old, on S4 / S6 / S10 (S6 / S10 fall back to the station / exit; nothing usable = no `/plan`, never made-up coordinates); the station in `WAITING` / `TRANSFER`; on board the next stop, departing at its estimated time (`replanOrigin`). The destination is kept.
- **Sub-state:** `replan = { status: pending | ready | failed, req, reason: menu | departure | alert, show, at, fetchedAt, itineraries, source }`. Only the answer to `req` is accepted (`planResult` / `planError` while a journey exists); ≤ `MAX_OPTIONS` options, a `pollAlerts` for their lines (S3 flags) and the alert `replan_ready` (`n`, `show`, `auto`), plus `other_route` (`replan: 1`, the P2 `Otra ruta disponible · Menú: Recalcular`) when the list is not shown (#11; the HUD skips it while a P2 `… · Menú: Recalcular` is already up or waiting); none or an error → `status: failed`, `show: false` and `replan_failed` (`code`, `show`). Guidance on the current itinerary continues throughout.
- **Menu item 2 (#8b):** options pending, or ready and at most `REPLAN_RESULT_MAX_AGE_S` (120 s) old, are shown at once (`show: true`, no new `/plan`); otherwise inside `REPLAN_MIN_INTERVAL_S` the answer is `reroute_wait` (`Recalculando en {n}s`), else a `/plan` with `show: true`.
- **List closed by the journey:** the shown list (a card over the navigation screen, which has no banner slot) closes (`show: false`) when the state changes (S7 → S8, S8 → S9 / S10, ARRIVED…; `PAUSED` and `WALK` ↔ `REROUTING` are the same screen) or the get-off alert (P1) fires; ready options stay for menu item 2 and a `/plan` in flight keeps going (its answer is then announced by `other_route`).
- **`back` while shown:** keeps the current route: ready options stay (`show: false`, menu 2 reopens them), a `/plan` in flight is dropped (its late answer is `ignored`).
- **`routeChosen` while shown (switch):** `stopRealtime` (all), then the chosen option goes through #4 / #5 as from `READY` (fresh walk / ride / target state, `walkReq` cleared so the old itinerary's late `/walk` answers are `ignored`, station prefetch, `pollAlerts`, `persist`, which replaces the saved journey). Kept from the old journey: `startedAt`, destination, pace, `replanCount` and the `svc:` announcements (an alert already shown stays dismissed). An option starting on a platform enters `WAITING` (S7); from `ON_BOARD` the new itinerary starts at the next stop (S7 there, or S4 if it starts with a walk): v1 does not keep the user "on board" across a switch.
- `replan` and `replanWanted` are not persisted (§18.1); `replanCount` is.

---

## 9. Station approach

### 9.1 Trigger

`WALK → AT_STATION` when the next leg is `SUBWAY` and the remaining **route** distance to the entrance is ≤ `APPROACH_M` (300 m). If the leg has no usable geometry, straight-line distance is used. Leaving again requires > `APPROACH_EXIT_M` (400 m). Walking guidance continues on S6 in compact form (next maneuver + distance).

### 9.2 Entrance selection

Inputs: `Leg.entrance` (if the planner/Worker supplies it) and `StationExit[]` from `/stations/:stationId/exits` (TMB accesses, or OSM `railway=subway_entrance` for FGC).

1. If `Leg.entrance` is set, use it.
2. Otherwise take the walking route end `E` (last point of the walk leg geometry):
   - **Primary:** the access nearest to `E`, if within `ENTRANCE_MATCH_M` (60 m). Walk routers usually end at an access node.
   - **Else (route ends at the station centroid):** pick the access minimizing `d(user, access)` among the accesses on the side the user approaches from: bearing from the station centroid within ±90° of the bearing from the centroid to the route point 50 m before `E` (`APPROACH_BACK_M`). Fall back to plain nearest-to-user. *(Slice 6: the earlier wording "within ±90° of the user's approach bearing" selected the far side of the station; the intent is the near side.)*
3. If the chosen access is > `ENTRANCE_REROUTE_M` (30 m) from `E`, emit one `fetchWalk(user → access)` (counts toward the reroute rate limit) so the arrow leads to the door actually shown.
4. Show `name` and a kind label (stairs / escalator / lift); show the lift label when `kind = elevator` or `accessible = true`.
5. **Lift preference** (setting `preferLift` in `routex.settings`, default off; passed with `routeChosen` as `prefs`): when the chosen access has no lift, an access with one whose distance from the user is at most `EXIT_LIFT_EXTRA_M` (100 m) more replaces it. Information only, not step-free routing (product-spec L01).

Implementation notes (slice 6; `selectEntrance` / `entranceWalk` in `engine/journey.ts`, the rule in `shared/exits.ts` `pickEntrance`, shared with the Worker's `/plan`):

- The user's position is the smoothed position, else the last fix, else the walk start. `Leg.entrance` (the planner named it) is used as is; the lift preference still applies when the station's exits are known.
- The step-3 `/walk` is asked once per entrance (`entranceWalk = { id, req }`), on entering `AT_STATION` or when the station data arrives later, only with a position. It sets the reroute rate-limit clock (`reroute.lastAt`). Its answer is applied as a walk *from here*: re-timed from now and without the egress `exit_station` first step.
- FGC stations use the OSM exits (`server/data/osm-exits.json`, api-contract §7.1).

Open check 2: what TMB `accessos` / `fisics` contain and whether they map to planner station ids. Until confirmed, the selection only relies on `location`, `kind` and `accessible`.

### 9.3 Real-time polling

- On entering `AT_STATION`: `startRealtime` for the boarding station — `/realtime/metro/:stationCode` (TMB) or `/realtime/fgc/:stopId` (FGC) — every `REALTIME_POLL_S` (20 s; 15 s when the target departure is < 3 min away). The Worker caches 15 s, so faster polling gains nothing.
- **Matching arrivals to the leg:** `arrival.line == leg.line` (normalized, e.g. `L5`) and `arrival.headsign` matches `leg.headsign` (case/accent-insensitive; also accept a match against any stop after the boarding stop on the leg, to cover short-turn trains). Non-matching arrivals are shown as "other direction" only on S7 if space allows.
- **No real-time** (error, stale envelope, or a line not covered — iMetro has no L9/L10 predictions, Verified 2026-12-04; FGC trips the Worker cannot attribute): use the scheduled `leg.start` and label it "programado / scheduled". Arrivals with `realtime: false` get the same label. For retargeting (§14.3, menu item 3) the engine adds headway-estimated trains after it (`scheduledTrains`); the HUD lists only the first scheduled train from the target on.
- Polling stops on `ON_BOARD`, `EXITING`, `WALK` (away), `ARRIVED`, `IDLE`.

Implementation notes (slice 4):

- The poll set is derived from the state on every tick (`src/runtime/pollers.ts`, `desiredPolls`): `AT_STATION` polls the next leg's boarding station, `WAITING` / `TRANSFER` the current leg's, `ON_BOARD` the next stop ahead (60 s, §11.2); nothing else. `startRealtime` / `refreshRealtime` effects only make a poll due at once. One request in flight per key; an answer for a key no longer wanted is dropped; `stale` reaches the engine.
- **FGC polls the whole station** (`realtimeCode`: `GR1` → `GR`): GTFS-RT platform numbers need not match the planner's; line + headsign pick the direction.
- **Headsign matching** uses `stopKey`: case/accent-insensitive, without FGC's `Barcelona - ` prefix, `Av.`/`Pl.` spelled out (`Av. Tibidabo` = `Avinguda Tibidabo`).
- **Stale / old data:** an answer flagged `stale`, an error, or older than 45 s is shown dimmed with `~`; older than 3 min it is replaced by the schedule (hud-design S6 edge states). The same rule feeds the engine (`legCandidates`).

---

## 10. Waiting and boarding detection

GPS is unavailable or poor underground, so the engine combines time, real-time data and user confirmation. Confirmation is always one click on the event-capture container.

### 10.1 `AT_STATION → WAITING`

Any of:
- **Click** ("Estoy en el andén / I'm on the platform").
- **Underground heuristic:** last good fix within `UNDERGROUND_RADIUS_M` (60 m) of the chosen entrance, then `gps = 'lost'` or degraded for ≥ `UNDERGROUND_LOST_S` (15 s), with a positive sign of going down (see the notes).
- **Time heuristic:** last good fix within 60 m of the entrance and `STATION_ACCESS_S` (90 s) have passed since.

Implementation notes (slice 6, #16; `undergroundBy` in `engine/journey.ts`): evaluated on every `tick` in `AT_STATION`; "the entrance" is the chosen entrance, else the walk route's end. The underground rule is "no good fix for 15 s while the last good one is within 60 m" **and** positive evidence of going down: a degraded fix, or one rejected for accuracy (or rejected as a jump with accuracy > `FIX_MAX_ACCURACY_M`), after that good fix (`undergroundSignAt`, cleared by a good fix); or, with no fix at all, the last good fix within `UNDERGROUND_DOOR_M` (20 m) of the door. Silence alone 20–60 m out is a user standing still (a red light, waiting for someone), not one gone down (slice 6 review). To make silence meaningful, `AT_STATION` runs the location stream with **no distance filter** (`station` mode: 1 s, high accuracy, `distanceFilter: 0`); `WALK` / `EXITING` keep the 5 m filter. A `WAITING` reached by #16 without a click is undone by #16b (an accurate good fix back on the street, > 60 m from the door and the station point; a platform fix lies near the station point). The time heuristic counts from the first good fix of the current run inside the 60 m radius (`nearEntranceSince`, reset by a good fix outside it): 90 s spent at the door, e.g. a phone that keeps reporting a cached position underground. Both raise the engine alert `underground` (`by: gps | time`). Underground GPS never drives the walking logic: #14 (back to `WALK` beyond 400 m) needs a **good** fix, off-route runs only in `WALK` / `REROUTING`, arrival needs two good fixes, #25 needs accuracy ≤ 30 m, and in `WAITING` / `ON_BOARD` / `TRANSFER` only good fixes are used (§10.3, §11.2).

### 10.2 Target departure

`targetDeparture` = the earliest matching arrival with `at ≥ now − 30 s` that the user can still reach (in `WAITING`, reachable = `at ≥ now`). Without a matching realtime arrival the scheduled `leg.start` is used, but only if it is itself reachable: entering `WAITING` after the planned departure with no realtime data (late, or the poll failed underground) leaves **no target**, so boarding is never assumed (#18) from a train that left before the user got there. The next `arrivals` answer with a reachable train sets the target; until then the user boards by click (#17). It is re-evaluated on each `arrivals` event; once locked it only moves if that train disappears from the feed before its time (then the next one) or on menu "Next train".

### 10.3 `WAITING → ON_BOARD`

| Signal | Confidence | Rule |
|---|---|---|
| Click ("Subí / I'm on board") | `confirmed` | Timeline anchor = `now` |
| Target departed | `assumed` | `now ≥ targetDeparture.at + BOARD_GRACE_S` (30 s). If the next poll no longer lists an arrival within ±30 s of the target, this is treated as departure evidence |
| Fix moving along the line | `confirmed` | Rare (above-ground stretches): good fix with `v ≥ 6 m/s` within 100 m of the leg geometry |

- **Undo:** while `boarded = assumed` and within `UNDO_BOARD_S` (120 s), menu item 3 "Next train" returns to `WAITING` targeting the next arrival ("I missed it").
- The S8 screen shows a subtle "assumed" marker until a confirming signal (click or stop-advance) arrives.

Implementation notes (slice 6): #18 raises the engine alert `boarded_assumed` (`undoS`); while the undo is possible the HUD shows the P5 banner `¿No subiste? Menú: Siguiente tren` (hud-design S8). Train-speed boarding (row 3) uses `BOARD_MOVING_MIN_MPS` (6 m/s) and `BOARD_MOVING_NEAR_M` (100 m) from the SUBWAY leg's geometry, good fixes only. A click or a GPS stop advance (§11.2) turns `assumed` into `confirmed`.

---

## 11. On-board progress estimation

### 11.1 Timeline model

The ride is a sequence of stops `S_0` (board) … `S_n` (alight) from `Leg.intermediateStops` (assumption: each entry has at least a name and location, optionally a scheduled time; the exact shape is defined in `shared/types.ts`).

- **Per-stop offsets:** `o_i` = scheduled time at `S_i` − scheduled time at `S_0` when available; otherwise proportional to distance along the leg geometry: `o_i = (C(S_i) / C(S_n)) · (leg.end − leg.start)`.
- **Anchor:** `T_0` = boarding time (click time, or the target departure time when assumed).
- **Estimated arrival:** `est_i = T_0 + o_i + δ`, where `δ` is the running correction (starts at 0).
- **Current stop index** `k` = the largest `i` with `est_i + DWELL_S ≤ now` (train has left `S_i`); "next stop" = `S_(k+1)`.

### 11.2 Corrections

| Signal | Effect |
|---|---|
| **Click** on S8 ("Siguiente parada / Next stop" — means "we are at the next stop now") | `k ← k + 1`, re-anchor: `δ ← now − (T_0 + o_k)` |
| **iMetro for stations ahead** (TMB, sparse) | Every `ONBOARD_POLL_S` (60 s), while the network answers, query the next station ahead. Take the earliest matching arrival (same line + headsign) within `[est_(k+1) − 120 s, est_(k+1) + 120 s]`; treat it as our train and move `δ` halfway toward it (`δ ← δ + 0.5 · (at − est_(k+1))`). Corrections are clamped to ±`ONBOARD_MAX_CORRECTION_S` (120 s) per update |
| **FGC GTFS-RT** | Same rule through `/realtime/fgc/:stopId` for the next stop |
| **GPS** (opportunistic) | A good fix within `ONBOARD_STOP_SNAP_M` (150 m) of `S_i` with `i > k` sets `k = i` and re-anchors |

Implementation (slices 4 and 6; `onBoardCorrection`, `onBoardSnap`, `reanchorNextStop`): the sparse poll and the halfway δ update for iMetro and FGC alike; "our train" is the matching arrival nearest `est_(k+1)` inside the ±`ONBOARD_MAX_CORRECTION_S` window, and each half step is clamped to ±`ONBOARD_MAX_CORRECTION_S` as well (with the default window the half step is at most 60 s). An answer with no matching train (`[]` for L9/L10, another direction) leaves δ alone. GPS snapping: a good fix within `ONBOARD_STOP_SNAP_M` of a stop ahead (the nearest wins) sets `k` and re-anchors; a degraded fix is ignored. A click while boarding is assumed only confirms it; otherwise it is "we are at the next stop" (`k ← k + 1`).

This sparse on-board poll is an explicit exception to the rule that real-time polling runs at 15–20 s only in S6/S7/S9: it is one station, once a minute, and only if the request succeeds quickly (underground coverage is not guaranteed). Open check 3 (iMetro line coverage) applies; on uncovered lines only timetable + click are used.

### 11.3 Output

- **Stops remaining:** `n − k − 1` (stops still to arrive at, excluding the current platform if stopped).
- **Progress bar:** fraction `(now − T_0 − δ) / o_n`, clamped to [0, 1], rendered by the view as `━━━○──`.
- **Next stop name** and estimated minutes to the alighting stop.

### 11.4 Get-off alert

- Fired once when the train **departs the stop before the alighting stop**: `k` reaches `n − 1` and `now ≥ est_(n−1) + DWELL_S` (or a click / GPS advances `k` to `n − 1`).
- For a one-stop ride (`n = 1`) it fires at boarding.
- Copy: "Bájate en la próxima / Get off at the next stop", high priority, persistent until the stop is reached.
- Optional early hint at 2 stops remaining ("Prepárate / Get ready"), lower priority.
- Side effect: prefetch exit data and the final `/walk` while the network is likely available.

Implementation notes (slice 6; `prefetchEgress`): when the next leg is a street walk (not an in-station transfer), the alert fetches the alighting station's data if its exits are still unknown, picks the exit (§13) and asks the egress `/walk` from it when the leg needs one (§13 step 5). The request is recorded with its exit (`egressWalk = { legIndex, exitId, req, applied? }`). `EXITING` does not ask again for the same exit only while that request is **pending or was applied**; a prefetch that failed (likely underground) is asked again at alight, and a different exit by then (late or changed station data) asks again. Station data arriving while already on S10 picks the exit and asks the egress `/walk` from it the same way. The S8 rebuild with the bordered banner is the P1 presentation (hud-design S8).

### 11.5 Reaching the alighting stop

`now ≥ est_n` or a click while the get-off alert is showing ("Ya bajé / I'm off"). Auto-advance happens at `est_n + ALIGHT_GRACE_S` (30 s) if no click. Next state per the transition table: `TRANSFER` or `EXITING`.

**Passed stop (testing A7, slice 6):** when a tick arrives after the auto-advance time and the get-off alert never fired (the app was paused across both), the engine moves on to `TRANSFER` / `EXITING` with `alightAssumed` and no late alert; S9 / S10 then show `¿Ya bajaste? Clic: sí` and the first click only confirms it. A pause that ends between the alert time and the stop shows the alert on resume.

---

## 12. Transfer guidance

### 12.1 When a transfer is in-station

Between two `SUBWAY` legs the planner may insert a short `WALK` leg. The engine treats it as an **in-station transfer** (`TRANSFER`, S9) if the two legs share the station (same `stationId` after normalization) or the walk leg is ≤ `TRANSFER_INDOOR_MAX_M` (250 m) and has no named streets. Otherwise it is an **out-of-station transfer**: `EXITING → WALK → AT_STATION` (assumption: heuristic until the planner's station ids are confirmed, open check 2).

### 12.2 Content

| Element | Source |
|---|---|
| "Cambia a L3 → Trinitat Nova / Change to L3 → Trinitat Nova" | Next leg `line` + `headsign` |
| Corridor guidance | `TransferInfo` for the station + line pair (TMB `corresp` data via `/stations/:stationId/transfers`), shown as returned; plus planner `steps` of the transfer walk (`stairs`, `elevator`, level changes) as short lines ("Escaleras ↑ / Stairs up") |
| Transfer walk | Distance and duration of the transfer walk leg (`walkDistanceM` / leg times) |
| Next trains | `startRealtime(transfer station, next line)`; same matching as [§9.3](#93-real-time-polling) |
| Only-just status | [§14](#14-only-just--run) with `t_walk` = remaining transfer time and `STATION_ACCESS_S = 0` |

The `TransferInfo` shape is not fixed yet; the engine treats its text as opaque display content and never parses it for routing.

### 12.3 Leaving `TRANSFER`

To `WAITING` on click ("En el andén / On the platform") or after `max(TRANSFER_MIN_S, transferLegDuration · TRANSFER_TIME_FACTOR)` (60 s, 1.2×), whichever is first. With nothing known (no walk leg, no `TransferInfo` row) `transferLegDuration` is `TRANSFER_DEFAULT_S` (180 s, api-contract §7.2 default).

Implementation notes (slice 6): the `TransferInfo` row is the one for (`fromLine`, `toLine`) whose `toStationId` is the next leg's boarding station, else any row of the pair (`transferInfoFor`). With no in-station walk leg (two SUBWAY legs back to back), the row's `minTransferS` stands in for `transferLegDuration` (else `TRANSFER_DEFAULT_S`, 180 s: e.g. `/transfers` failed underground; it also drives the S9 timing and only-just status). An out-of-station change (§12.1 false) is `EXITING` (S10, exit chosen toward the walk) → `WALK` with its own `/walk` (§13 step 5, or `/walk` of a leg without steps) → `AT_STATION` at the next station. The Worker answers `/stations/:id/transfers` from TMB `corresp` merged with the curated `server/data/transfers.json` (api-contract §7.2), fetched at `routeChosen` for every station of the itinerary.

---

## 13. Exit selection

When the next leg is a street `WALK` (to the destination or to another station):

1. If `Leg.exit` is supplied, use it.
2. Otherwise compute the target point `P`: the point `EXIT_LOOKAHEAD_M` (80 m) along the next walk leg's geometry (or its end if shorter). This captures the direction of travel even when the planner's walk leg starts at the platform.
3. Choose the access minimizing `d(access, P)`. If two candidates are within `EXIT_TIE_M` (20 m) of each other in score, prefer the one closer to the final destination (then the lower id).
4. **Lift label:** show "(ascensor / lift)" when the chosen access has `kind = elevator` or `accessible = true` (`accessible` means a lift on the wire: OSM `wheelchair=yes` without a lift, i.e. a ramp or level access, does not set it; api-contract §7.1). If the chosen access is not accessible but one within `EXIT_LIFT_EXTRA_M` (100 m) extra walking is, S10 may show it as a secondary line ("Ascensor: Provença (+60 m)"). This is information only, not step-free routing. With the **lift preference** (§9.2 step 5) that access is chosen instead: an access with a lift whose distance to `P` is at most `EXIT_LIFT_EXTRA_M` more than the best one's.
5. Request `/walk` from the chosen access to the walk leg's end (prefetched at the get-off alert when possible) so walking guidance starts at the right door.

Implementation notes (slice 6; `selectExit`, `egressNeedsWalk`): step 5 asks for the `/walk` (unless a request from the same exit is pending or was applied, `egressWalk`) when the walk leg has no steps, or when the engine picked the exit (no `Leg.exit`: the planner did not name it, e.g. OSM exits of FGC stations) and it is more than `ENTRANCE_REROUTE_M` (30 m) from where the planned walk starts; a `Leg.exit` named by the planner keeps the planner's steps (they start at that access). The view cuts a long exit name, never the `(ascensor)` label.

S10 copy: "Sal por: Provença (ascensor) / Exit via: Provença (lift)".

---

## 14. "Only just / run"

### 14.1 Formula

Evaluated every `tick` in `WALK` (leg ending at a station), `AT_STATION` and `TRANSFER`:

```
T_dep    = targetDeparture.at (realtime) or scheduled leg.start
t_walk   = remainingWalkM / v_eta + STATION_ACCESS_S
slack    = T_dep − (now + t_walk)
t_run    = remainingWalkM / RUN_SPEED_MPS + STATION_ACCESS_S
slackRun = T_dep − (now + t_run)
```

### 14.2 Status

| Status | Condition | HUD (es / en) |
|---|---|---|
| `ok` | `slack ≥ ONLY_JUST_BUFFER_S` (60 s) | — |
| `only_just` | `0 ≤ slack < 60 s` | "Vas justo / Only just" |
| `run` | `slack < 0` and `slackRun ≥ 0` and `remainingWalkM ≤ RUN_MAX_DISTANCE_M` (600 m) | "Corre para llegar / Run to make it" |
| `missed` | otherwise | "Lo pierdes · siguiente 22:14 / You'll miss it · next 22:14" (hud-design copy `alert.missed`: the clock time of the next train, shown 6 s) |

- `STATION_ACCESS_S` = 90 s by default (entrance → platform); 0 in `TRANSFER` (transfer time already in `t_walk`).
- **Hysteresis:** a worse status applies after 2 consecutive evaluations (2 s); a better one after 5 s.
- The banner is informational. Copy must never pressure unsafe behaviour (no countdown flashing while crossing streets is detectable, so keep it calm and short).

### 14.3 Offering the next train or an alternative

On `missed`:
1. If a later matching arrival exists (realtime or headway-based schedule), retarget silently and show "Siguiente: 4 min / Next: 4 min". Menu item 3 "Next train" cycles the target forward.
2. If the retarget delays the final arrival by > `REPLAN_DELAY_S` (10 min) or no train comes within `MAX_WAIT_S` (20 min), show "Otra ruta disponible / Other route available" and let menu item 2 (Reroute) call `/plan`; item 3 only keeps cycling the target ([§8.3](#83-re-plan-plan-only-when-the-departure-is-lost)).

Implementation notes (slice 4; `trackDeparture` in `engine/journey.ts`, helpers in `engine/timing.ts`):

- **Walking speed:** `t_walk` uses `v_eta` (§3.3), so a measured slow walker is warned earlier than the plan speed would; in `TRANSFER` the planned remaining transfer distance is walked at `v_eta` too.

- **Where:** every `tick` in `WALK` (next leg `SUBWAY`), `AT_STATION` and `TRANSFER` advances the status (`state.departure`, with the hysteresis counted on ticks only); an `arrivals` answer only re-tracks the train (a first status applies at once). The view and the P3 banner read the engine's status; nothing is computed in the view any more.
- **Tracked train:** `state.target` (unlocked) is the earliest matching train whose status is not `missed`; after each poll it is re-identified within ±60 s (`findTrain`), so a moving prediction stays the same train. `AT_STATION → WAITING` / `TRANSFER → WAITING` lock it if it is still to come. In `WAITING` a locked realtime train that vanishes from the feed more than 30 s before its time is replaced by the next realtime one; around its time it counts as departure evidence (assumed boarding, #18) unless the same direction lists a train ≤ 2 min later (a delay). Only an answer that still lists realtime trains of the line and direction counts: `[]` ("no prediction", api-contract §6) or a schedule-only answer leaves the target as it is (the tick still assumes boarding once it has left), and a realtime target is never replaced by the schedule.
- **Missed** (newly, or still missed, e.g. carried from a `WALK` that only had the schedule): retarget silently to the next train still reachable, raise `departure_missed` (banner `Lo pierdes · siguiente 22:14`, 6 s; `~22:14` when that train is scheduled or estimated) and evaluate the new train at once. With a real-time list and no later train in it the status stays `missed` and the banner is `Lo pierdes · sin más trenes conocidos` (no "next train" offer, testing T6). In `WALK` (schedule only, no polling) `missed` is not shown; only `only_just` / `run` are.
- **Headway-based schedule** (no matching real time: L9/L10, an empty or failed answer, FGC trips the Worker cannot attribute): `legCandidates` returns the itinerary's departure followed by one estimated train every `SCHEDULE_HEADWAY_S[line]` up to `MAX_WAIT_S` past max(now, `leg.start`), all `realtime: false`. The values are an **assumption**, deliberately on the long side (an estimate that is too early misleads; one too late only means the train comes sooner): L1–L5 6 min; L9N/L9S/L10N/L10S/L11 10 min (unverified; TMB `horaris` would replace them); L6/L7 15 min, L8 20 min, L12 10 min (the larger of the weekday and weekend daytime medians of the FGC static GTFS, 2026-12-04); other lines 10 min. They drive the retarget on `missed` and menu item 3; the HUD lists only the first scheduled train from the target (no `luego` list of estimates, hud-design S7).
- **"Other route available"** is flagged (`departure.otherRoute`, alert `other_route`, P2 banner for 30 s) when the retargeted train leaves more than `REPLAN_DELAY_S` after the planned departure or more than `MAX_WAIT_S` from now. It is judged only against **known** (real-time) trains: a headway estimate says nothing about the next 20 minutes. The `/plan` call itself (#11) arrived in slice 10 (§8.3 notes).
- **A scheduled target** (`realtime: false`) still gets the banner, with `~` before the minutes (`Vas justo · tren en ~4min`, testing T5).
- **Menu item 3 (Next train):** #19 `WAITING`: next train after the locked one, locked; #19b `AT_STATION` / `TRANSFER`: the following train (later trains only, `floorAt`) plus `refreshRealtime` (immediate poll); #20 `ON_BOARD` with `boarded = assumed` within `UNDO_BOARD_S`: back to `WAITING` on the next train with `startRealtime`, otherwise the answer `Ya vas en el metro`; in `WALK` / `EXITING`: the next departure of the upcoming metro leg still to come, from what is known (`none` when every known train has left), plus `fetchRealtimeOnce` for that leg's boarding station (`state.nextTrainReq`); its `arrivals` answer raises a second `next_train` alert with live times, or `Sin más metro en la ruta`. In `WALK` a `departure_missed` retarget is silent (no P3 `missed` banner on S4). Each answer is an engine `next_train` alert shown as a 5 s P3 banner (`Siguiente: [L3] 22:14 (8min)`, `Sin datos del tren siguiente`).

---

## 15. Arrival detection

On the last `WALK` leg, `WALK → ARRIVED` when any of these holds for 2 consecutive good fixes:
- `remainingLegM ≤ ARRIVAL_RADIUS_M` (20 m);
- raw-fix distance to the destination ≤ `max(ARRIVAL_RADIUS_M, min(accuracy, 40 m))`;
- `s ≥ legLength − 10 m`.

A click on S4 within 50 m of the destination also confirms arrival. ARRIVED shows the summary (total time, walked distance, lines used), stops polling, turns location off after `ARRIVED_GPS_OFF_S` (30 s), clears the persisted journey and leaves the destination in recents.

---

## 16. Service-alert matching

- **Lines of interest:** the set of `line` values of all `SUBWAY` legs in the chosen itinerary (in `PLANNING` / `READY`: all ≤ 3 options, to annotate S3 before departure).
- **Polling:** `pollAlerts(lines)` every `ALERTS_POLL_S` (60 s) in `READY` and all active states; matches the Worker's 60 s TTL.
- **Match:** `alert.lines ∩ linesOfInterest ≠ ∅` (normalized `L1`…`L12`) and the alert window overlaps the time the user is on that line: `activeFrom ≤ leg.end` and (`activeTo` missing or `activeTo ≥ leg.start`); for legs already completed, ignore.
- **Dedupe:** by `alert.id`; each alert is announced once per journey (stored in `seenAlertIds`). Updated text with the same id is shown silently in the menu "Alerts" list (item 4).
- **Priority:** `severity` mapped to banner priority; the highest-severity alert for a line still ahead may add "Otra ruta disponible / Other route available" and enable menu Reroute → `/plan`. The engine never parses alert text to decide that a line is closed.
- Open check 4: whether TMB metro alerts reach the ATM GTFS-RT alerts feed. **Yes** (2026-12-04; slice 10 serves them).

Implementation notes (slice 10; `engine/alerts.ts` matching, `journey.ts` #33, `runtime/pollers.ts` `AlertsPoller`):

- **Polling** follows the state in the runtime, not the effect: `READY` the lines of every option; a journey (active or `PAUSED`) the lines of the SUBWAY legs still ahead plus those of ready re-plan options; while S1 is on the glasses (`IDLE`, or a journey under `▶ Continuar`) every v1 line too (S1 `info`). The client leaves `lines` out when the set covers every v1 line or exceeds the Worker's 10-line cap (api-contract §8.1: absent = every v1 line) and keeps only the alerts on the lines asked; it always sends `lang` (the HUD language). Every `ALERTS_POLL_S`; a new line set polls at once; the `pollAlerts` effect (routeChosen, planResult, #30, a re-plan answer) only makes the next poll immediate. Answers for a line set no longer wanted are dropped; a failure keeps the last list and tells the phone (F13).
- **Legs ahead:** from the leg waited for / ridden (`WAITING` / `ON_BOARD` / `TRANSFER`), else from the leg after the walk (`WALK` / `REROUTING` / `AT_STATION` / `EXITING`). A window with `activeFrom` / `activeTo` `null` is open on that side.
- **Window and lag:** for the legs ahead of the chosen itinerary the leg window follows the user's lag: `start' = max(leg.start, now)`, `end' = max(leg.end, now + (leg.end − leg.start))`. A user behind schedule (still on the platform after the planned leg end because trains stopped) still matches an alert that began since; the planned `leg.start` / `leg.end` rule above alone would miss it. Re-plan and S3 options are freshly timed and use their own times.
- **Announcement (#33):** on `alerts`, `routeChosen` (what is already known is announced at once) and #30; active states only (`READY` only stores the list for the S3 flags). Most severe first, so a P6 never pre-empts the P2 of the same batch. `announced['svc:<id>']` = the severity announced: the same id is announced again only when it becomes more severe; updated text alone is silent. The engine alert is `service_alert` (`alertId`, `severity`, `lines` = the matching lines, `major` = 1 for `severe`). A severe one sets `replanWanted = 'alert'` (§8.3 notes).
- `serviceAlertsAt` (the envelope's `fetchedAt`) is the HUD credit of the alert detail; not persisted.

---

## 17. Timers and cadences

| What | Cadence | Active in | Notes |
|---|---|---|---|
| Engine `tick` | 1 s | All except `IDLE` | Drives timers, only-just, on-board estimate |
| HUD text update | ~1 s, only if changed | All screens | `textContainerUpgrade` (~83 ms, flicker-free) |
| Page rebuild | On screen change only | — | `rebuildPageContainer` (~165 ms, flickers); re-send `menuObject` every time |
| Minimap image | ≤ 1 per 3 s, only if moved > 4 px or heading > 6° | `WALK`, `REROUTING`, `AT_STATION` | Serialized `updateImageRawData`; skipped while a send is pending |
| Overview images | On open, then ≤ 1 per 10 s (assumption) | S5 | 2×2 grid, changed tiles only |
| Location updates | 1 s interval, 5 m distance filter, High accuracy (`AT_STATION`: no distance filter, §10.1); Medium, 5 s (`LOCATION_UNDERGROUND_INTERVAL_S`) in `WAITING`/`ON_BOARD`/`TRANSFER` | Active states | Off in `IDLE`/`ARRIVED`; one-shot fixes in `PLANNING`/`READY` |
| Real-time arrivals | 15–20 s | `AT_STATION`, `WAITING`, `TRANSFER` (S6/S7/S9) | Worker TTL 15 s |
| On-board real-time | 60 s, one station ahead | `ON_BOARD` | Sparse exception, see [§11.2](#112-corrections) |
| Service alerts | 60 s | `READY`, active states | Worker TTL 60 s |
| Reroute (auto) | ≥ 15 s apart | `WALK`, `REROUTING` | Back-off 15 → 30 → 60 s on errors |
| Re-plan | ≥ 60 s apart, ≤ 5 auto per journey | Auto: `WALK`, `REROUTING`, `AT_STATION`; menu item 2: `AT_STATION`–`EXITING` (#8b) | Worker plan TTL 60 s |
| Persist journey | On every transition, leg/stop/target change (debounced 500 ms real time); walking progress at most every 10 s; synchronous on `FOREGROUND_EXIT` and `SYSTEM_EXIT` / `ABNORMAL_EXIT` | Active states, `PAUSED` | `localStorage` write (`store/journey-store.ts`) |
| Suspension check | Tick gap > 10 s → `resumeGap` | Active states | `PAUSED`, re-arm location; refetch realtime/alerts on reconciliation (#28, #30) |
| Location watchdog | No fix for 10 s where fixes are expected → restart the stream; back-off 10 → 20 → 40 → 80 → 120 s | `WALK`, `REROUTING`, `AT_STATION` away from the door | Runtime only (`runtime/lifecycle.ts`), never underground (§10.1) |

Swipe throttling (~300 ms) is handled by `glasses/input.ts`, not the engine.

---

## 18. Persistence and resume

### 18.1 What is persisted

Key `routex.activeJourney` (owned by `store/journey-store.ts`, registered in `store/storage.ts`; schema version in field `v`, currently **2**: `v` 1 was the unvalidated state dump of slices 2–6 and is discarded). The record is `{ v, startedAt, savedAt, journey }`, where `journey` is the engine's `JourneyState` minus what is transient (`toSavedJourney` in `engine/resume.ts`):

| Kept | Why |
|---|---|
| `v`, `startedAt`, `savedAt` | Migration and the 4 h limit |
| `itinerary` (full, including replaced walk legs and derived steps) | No network needed to resume guidance |
| `state` (`name`), `legIndex`, `legStartedAt`, `transferStartedAt`, `exitingStartedAt` | Where to resume, and the running timers (#24, #25) |
| `walk` (progress, snapped segment, peak), last good and last fix (lat/lon/accuracy/time) | Snapping restart and first render before a fix |
| `announced` (maneuver id → stage, alert ids) | Don't repeat announcements (also the service-alert dedupe) |
| `target`, `ride` (`t0`, `δ`, boarded `assumed`/`confirmed`, get-ready / get-off fired) | On-board estimate survives a kill |
| `entrance`, `exit`, `egressWalk`, `entranceWalk` (unless still pending) | Same door after resume |
| `reroute` (count, failures, last time), `derivedLegs`, `prefs`, `destination` | Rate limits, `~` marks and preferences survive a kill |
| `stations` (exits, transfers) | Exit selection and S9 without network underground |

Not persisted: smoothing (`smooth`), heading, pace, off-route run, real-time arrivals and service alerts (refetched; `serviceAlertsAt` too), the re-plan sub-state (`replan`, `replanWanted`; slice 10), the §14 status hysteresis (`departure`), READY options, pending request ids (`planReq`, `walkReq`, `nextTrainReq`: nothing is in flight after a restart, and a stale id would block that leg's `/walk`). `REROUTING` is saved as `WALK` and `PAUSED` as the state it resumes.

**Validation on load** (`parseSavedJourney`, shared by the store and the engine's `restore`): an object with the current `v`, finite `savedAt` / `startedAt`, an active state, an itinerary whose legs have mode, named stops with valid coordinates, times and geometry, a `legIndex` in range whose leg mode fits the state (walk leg for `WALK`/`AT_STATION`/`EXITING`, metro leg otherwise), a `ride` for `ON_BOARD`. Anything else is discarded with a short reason (`journey discarded reason=corrupt detail=…`), never thrown, and the app starts on S1 (testing J7).

### 18.2 When

Eagerly: the engine's `persist` effect (every transition, leg change, reroute result, a confirm that changes the ride) and any other meaningful change the store sees after a step (target, ride anchor, chosen door, stop confirmations; `journeySignature`) schedule one write, debounced by 500 ms of real time so a burst costs one write. Walking progress alone is written at most every 10 s (engine time). `FOREGROUND_EXIT` and `SYSTEM_EXIT` / `ABNORMAL_EXIT` write synchronously (`flush`). Cleared on `ARRIVED`, `End route` (also from `PAUSED`) and a stale restore; a debounced write due after the journey ended never resurrects it. `FOREGROUND_ENTER`/`FOREGROUND_EXIT` (also fired by the contextual menu) never clear or tear down state.

### 18.3 Reconciliation on resume

On cold start the shell reads the key right after the boot frame. If `savedAt` is older than `RESUME_MAX_AGE_H` (4 h) or the itinerary's final arrival (delayed by the ride's δ when on board) + `RESUME_GRACE_S` (60 min) is in the past, the journey is discarded (#31) and S1 shows "Route ended". Otherwise the engine enters `PAUSED` (#29) at once, under the boot card (which stays the attribution splash until the first click or 5 s, as on every cold start); the HUD then shows "Retomando ruta / Resuming route" (or, if the engine already reconciled, the reconciled screen with its banner), location is re-armed in the saved state's mode and the engine waits for the first fresh **good** fix (a degraded one does not count; max `RESTORE_WAIT_S`, 10 s). Then, by saved state (#30):

| Saved state | Reconciliation |
|---|---|
| `WALK` / `REROUTING` | A fresh fix on the leg re-snaps from anywhere on it (the user may have walked on, or back); off the leg (beyond the §8.1 threshold, not suppressed near the ends) → reroute at once (the 4 s hold is bypassed once); within `APPROACH_M` of the entrance → `AT_STATION` (#12). No fix: the saved progress stands. A reroute in flight across a gap ends like O5 (old leg kept) |
| `AT_STATION` | Stay; a fresh fix on the leg re-snaps; the station is polled now and the next reachable train is tracked afresh (§14). A §9.2 `/walk` to a distant chosen entrance that was still pending at the save (dropped from the record) is asked again from the re-snapped or last known position |
| `WAITING` | Stay; keep the locked train if it is still to come, else lock the next one the schedule knows (the first real-time answer replaces it, §10.2); poll now |
| `TRANSFER` | Stay; poll the next line now; the transfer timer (#24) keeps running from the saved `transferStartedAt` |
| `ON_BOARD` | Advance the timeline to `now` (the sparse on-board poll then corrects δ, §11.2). If `now > est_n + RESUME_RIDE_OVER_S` (5 min), the ride is over: go to `TRANSFER`/`EXITING` per the next leg, flagged `alightAssumed` (no late get-off alert), and ask for a click to confirm. Otherwise stay with `ride.resumeCheck`: S8 marks every value `~` and asks `¿Próxima correcta? Clic: sí`; the click confirms the estimate (boarded `confirmed`, no re-anchor); while unconfirmed the auto-alight waits until `est_n + RESUME_RIDE_OVER_S` instead of `ALIGHT_GRACE_S` |
| `EXITING` | A fresh accurate fix near the exit or the walk leg → `WALK` (#25); else stay (the `EXIT_TIMEOUT_S` timer still runs) and ask the egress `/walk` again if it is missing |
| No fresh fix after 10 s | Stay in the saved state; the GPS reads `lost` from the old fix's age (underground states don't need one) |

Every reconciliation raises the `resumed` alert (`from`, `cold`, `fix`, `check` = 1 when the user must confirm: S8 stop, S9/S10 "got off?") and emits `persist` and `pollAlerts`. The HUD shows `Ruta reanudada` / `Ruta reanudada · comprueba la parada` (P7, 4 s).

The same reconciliation runs on `resumeGap` (#28, iOS/Android suspension without a kill); there `PAUSED` keeps the paused state's screen instead of the S12 card. That screen's actions stay live: a user `confirm`, `repeat` or menu item (other than End route, which needs none) in a non-cold `PAUSED` first reconciles (as `RESTORE_WAIT_S` would, with the last fix) and then applies to the reconciled state (S8 `Clic: ya bajé` near the stop alights, S7 boards, S6 "at the entrance"…); if the reconciled state would ignore it, the event is `ignored` and the engine stays `PAUSED`. In a cold `PAUSED` (S12 resuming card) actions are ignored (feedback only).

---

## 19. Tunables

All defaults live in one `engine/config.ts` object (`DEFAULT_CONFIG`) so tests and the replay harness can override them.

| Name | Default | Unit | Used in | Source / rationale |
|---|---|---|---|---|
| `FIX_MAX_AGE_S` | 10 | s | §3.1 | Stale fix guard |
| `FIX_MAX_ACCURACY_M` | 50 | m | §3.1 | Good fix |
| `FIX_DEGRADED_ACCURACY_M` | 100 | m | §3.1 | Display-only fix |
| `FIX_DEFAULT_ACCURACY_M` | 20 | m | §3.1 | Assumption when `accuracy` missing |
| `FIX_LOST_S` | 15 | s | §3.1 | GPS lost |
| `LOCATION_UNDERGROUND_INTERVAL_S` | 5 | s | §2.1 | Medium-accuracy stream in `WAITING`/`ON_BOARD`/`TRANSFER`, only to detect surfacing (battery) |
| `MAX_WALK_SPEED_MPS` | 8 | m/s | §3.1 | Jump rejection |
| `JUMP_CONFIRM_FIXES` | 3 | fixes | §3.1 | Accept a real jump |
| `PLAN_FIX_MAX_AGE_S` | 60 | s | §1.5, #1 | Oldest fix a /plan starts from without asking (assumption: a minute of walking is < 100 m) |
| `PLAN_FIX_CACHED_MAX_S` | 300 | s | §1.5, #1 | Cached fix the user may accept on gpsWait ([HUD S12](./hud-design.md) "≤ 5 min") |
| `GPS_WAIT_USE_LAST_S` | 30 | s | HUD S12 | gpsWait offers "use last position" after this long |
| `WALK_SPEED_DEFAULT_MPS` | 1.3 | m/s | §3.3 | Typical walking pace |
| `WALK_SPEED_MIN_MPS` / `WALK_SPEED_MAX_MPS` | 0.8 / 1.8 | m/s | §3.3 | `v_eta` clamp |
| `SPEED_EMA_ALPHA` | 0.3 | — | §3.3 | Speed EMA |
| `SPEED_DERIVE_MIN_S` | 5 | s | §3.3 | Window of the derived speed |
| `MOVING_MIN_MPS` / `STATIONARY_MAX_MPS` / `STATIONARY_HOLD_S` | 0.5 / 0.3 / 5 | m/s, m/s, s | §3.3 | Moving hysteresis |
| `PACE_FULL_WEIGHT_S` | 60 | s | §3.3 | `w = min(1, movingS / 60)` |
| `SNAP_LOOKAHEAD_M` | 100 | m | §4.2 | Search window |
| `SNAP_BACKTRACK_PENALTY` | 0.5 | m/m | §4.2 | Prefer forward progress |
| `SNAP_BACKTRACK_TOLERANCE_M` | 10 | m | §4.2 | GPS noise |
| `TURN_AROUND_DROP_M` | 20 | m | §4.2 | Backward walk → "Turn around" |
| `TURN_AROUND_REROUTE_M` | 30 | m | §4.2, §8.1 | Backward walk counts as off-route |
| `WRONG_WAY_DEG` / `WRONG_WAY_M` | 120 / 10 | °, m | §6 | Wrong-way course → "Turn around" |
| `KALMAN_Q_M2_PER_S` / `KALMAN_MIN_SIGMA_M` / `SMOOTH_RESET_S` | 2 / 3 / 10 | m²/s, m, s | §3.2 | Kalman-lite |
| `ANNOUNCE_FAR_M` | 200 | m | §5.3 | Brief |
| `ANNOUNCE_NEAR_M` | 50 | m | §5.3 | Brief |
| `ANNOUNCE_NOW_M` | 15 | m | §5.3 | "Now" |
| `MANEUVER_PASSED_M` | 10 | m | §5.3 | — |
| `MERGE_SHORT_M` | 15 | m | §5.2, §5.5 | Brief / routing research |
| `NOISE_BEARING_DEG` | 30 | ° | §5.2 | Keep-left/right noise |
| `DERIVE_SIMPLIFY_M` | 5 | m | §5.5 | Douglas–Peucker tolerance |
| `HEADING_GPS_MIN_SPEED_MPS` | 1.0 (exit 0.7) | m/s | §6 | Brief (RealMapCN uses 2 m/s for driving-capable app) |
| `HEADING_SWITCH_S` | 3 | s | §6 | Anti-flap |
| `HEADING_MAX_ACCURACY_M` / `HEADING_DERIVE_MIN_M` | 25 / 8 | m | §6.1 | GPS course conditions |
| `HEADING_EMA_ALPHA` / `HEADING_JUMP_DEG` | 0.3 / 90 | —, ° | §6.1 | Smoothing, single-jump filter |
| `DEPART_CUE_M` | 30 | m | §6.1 | No heading (source `none`): while the progress on a WALK leg is ≤ this, the first instruction is a cardinal and S4 shows the P7 `Empieza a caminar` hint |
| `COMPASS_FRESH_S` / `COMPASS_MAX_ACCURACY_DEG` | 2 / 25 | s, ° | §6.1 | Phone compass usable |
| `MINIMAP_MOVE_PX` | 4 | px | §7 | Brief / RealMapCN |
| `MINIMAP_HEADING_DEG` | 6 | ° | §7 | Brief / RealMapCN |
| `MINIMAP_MIN_INTERVAL_S` | 3 | s | §7 | Brief / RealMapCN |
| `OFFROUTE_MIN_M` | 25 | m | §8.1 | Brief |
| `OFFROUTE_HOLD_S` | 4 | s | §8.1 | Brief / RealMapCN |
| `OFFROUTE_RETURN_FACTOR` | 0.7 | × | §8.1 | Hysteresis |
| `OFFROUTE_RETURN_S` / `OFFROUTE_MIN_FIXES` | 2 / 2 | s, fixes | §8.1 | Hysteresis |
| `OFFROUTE_SUPPRESS_START_M` | 20 | m | §8.1 | Station exit fuzz |
| `OFFROUTE_SUPPRESS_END_M` | 30 | m | §8.1 | Entrance fuzz |
| `REROUTE_MIN_INTERVAL_S` | 15 | s | §8.2 | Brief / RealMapCN |
| `REROUTE_MANUAL_MIN_S` | 5 | s | §8.2 | Menu spam guard |
| `REROUTE_TIMEOUT_S` | 8 | s | §8.2 | — |
| `REROUTE_BACKOFF_MAX_S` | 60 | s | §8.2 | Error back-off 15 → 30 → 60 s |
| `REROUTE_FAILED_SHOW_S` | 5 | s | §8.2 | `Sin ruta nueva` banner minimum |
| `REPLAN_MIN_INTERVAL_S` | 60 | s | §8.3 | Worker plan TTL |
| `REPLAN_MAX_PER_JOURNEY` | 5 | calls | §8.3 | Upstream fair use |
| `REPLAN_WALK_GROWTH_S` | 300 | s | §8.3 | — |
| `REPLAN_DELAY_S` | 600 | s | §8.3, §14.3 | — |
| `REPLAN_RESULT_MAX_AGE_S` | 120 | s | §8.3 (slice 10) | hud-design S3: a plan older than 2 min is fetched again |
| `MAX_WAIT_S` | 1200 | s | §8.3, §14.3 | — |
| `SCHEDULE_HEADWAY_S` (per line, `engine/timing.ts`) | 360–1200; default 600 | s | §9.3, §14.3 | Headway-based schedule without real time; assumption (FGC values from the static GTFS) |
| `APPROACH_M` | 300 | m | §9.1 | Brief |
| `APPROACH_EXIT_M` | 400 | m | §9.1 | Hysteresis |
| `ENTRANCE_MATCH_M` | 60 | m | §9.2 | — |
| `APPROACH_BACK_M` | 50 | m | §9.2 | The approach side is read from the walk route point this far before its end (shared with the Worker, `shared/exits.ts`) |
| `ENTRANCE_REROUTE_M` | 30 | m | §9.2 | — |
| `REALTIME_POLL_S` | 20 (15 when < 3 min) | s | §9.3 | Brief; SubwayQuickExit 20 s |
| `UNDERGROUND_RADIUS_M` | 60 | m | §10.1 | — |
| `UNDERGROUND_LOST_S` | 15 | s | §10.1 | — |
| `UNDERGROUND_DOOR_M` | 20 | m | §10.1 | With no fix at all after the last good one, the underground rule needs that fix this close to the door (silence farther out = standing still; slice 6 review) |
| `STATION_ACCESS_S` | 90 | s | §10.1, §14 | Entrance → platform estimate |
| `BOARD_GRACE_S` | 30 | s | §10.3 | — |
| `BOARD_MOVING_MIN_MPS` / `BOARD_MOVING_NEAR_M` | 6 / 100 | m/s, m | §10.3 | A good fix this fast this close to the SUBWAY leg = on board (slice 6) |
| `UNDO_BOARD_S` | 120 | s | §10.3 | — |
| `DWELL_S` | 20 | s | §11 | Typical metro dwell (assumption) |
| `ONBOARD_POLL_S` | 60 | s | §11.2 | Sparse |
| `ONBOARD_MAX_CORRECTION_S` | 120 | s | §11.2 | — |
| `ONBOARD_STOP_SNAP_M` | 150 | m | §11.2 | — |
| `ALIGHT_GRACE_S` | 30 | s | §11.5 | — |
| `TRANSFER_INDOOR_MAX_M` | 250 | m | §12.1 | Heuristic |
| `TRANSFER_MIN_S` | 60 | s | §12.3 | Lower bound of #24 |
| `TRANSFER_DEFAULT_S` | 180 | s | §12.3 | Change time when nothing is known (no walk leg, no `TransferInfo` row); api-contract §7.2 default |
| `TRANSFER_TIME_FACTOR` | 1.2 | × | §12.3 | — |
| `EXIT_LOOKAHEAD_M` | 80 | m | §13 | — |
| `EXIT_TIE_M` | 20 | m | §13 | — |
| `EXIT_LIFT_EXTRA_M` | 100 | m | §9.2, §13 | Secondary `Ascensor:` line; with the lift preference, the extra distance a lift access may add |
| `EXIT_RADIUS_M` | 80 | m | §2.3 #25 | — |
| `EXIT_FIX_ACCURACY_M` | 30 | m | §2.3 #25 | — |
| `EXIT_TIMEOUT_S` | 180 | s | §2.3 #25 | — |
| `ONLY_JUST_BUFFER_S` | 60 | s | §14 | Brief |
| `RUN_SPEED_MPS` | 2.5 | m/s | §14 | Brisk jog |
| `RUN_MAX_DISTANCE_M` | 600 | m | §14 | Don't suggest long runs |
| `ARRIVAL_RADIUS_M` | 20 | m | §15 | Brief |
| `ARRIVED_GPS_OFF_S` | 30 | s | §15 | Battery |
| `ARRIVED_IDLE_S` | 300 | s | §2.3 #32 | — |
| `ALERTS_POLL_S` | 60 | s | §16 | Brief / Worker TTL |
| `SUSPEND_GAP_S` | 10 | s | §17 | Tick gap |
| `RESUME_MAX_AGE_H` | 4 | h | §18.3 | Brief / Waypoint |
| `RESUME_GRACE_S` | 3600 | s | §18.3 | — |
| `RESTORE_WAIT_S` | 10 | s | §18.3 | ~3 s first fix plus margin |
| `RESUME_RIDE_OVER_S` | 300 | s | §18.3 | A resumed ride whose estimated arrival is this far past is over (`ON_BOARD` → `TRANSFER`/`EXITING`, asked); also the auto-alight slack while a resumed stop is unconfirmed |

---

## 20. Test scenarios

Full procedures, fixtures (recorded GPS tracks, iMetro samples) and the replay harness live in [testing.md](./testing.md). The engine must pass at least:

1. Straight walk, no turns: progress, ETA and header totals update every second; no spurious alerts.
2. Walk with turns: 200 m / 50 m / now stages each fire exactly once per maneuver; short segment skips earlier stages.
3. Valhalla keep-left/right noise and < 15 m double turns are merged into one instruction.
4. `/walk` failure: derived maneuvers from bearings, no street names, "approx." marker.
5. Noisy urban-canyon track (Eixample, accuracy 30–60 m): no off-route trigger from noise; degraded fixes do not fire stages.
6. Real off-route: reroute after ≥ 4 s; second deviation within 15 s waits for cooldown; error back-off 15/30/60 s.
7. Route that doubles back on itself: snapping stays on the correct pass.
8. Walking backwards: "Turn around" then reroute after 30 m.
9. GPS jump (teleport) rejected; legitimate jump accepted after 3 consistent fixes.
10. Heading: fast walk uses GPS course; stop → compass (if enabled) or north-up; no flapping around 1 m/s.
11. Approach: S6 at 300 m, entrance matches route end; centroid-ended route picks the access on the approach side; extra `/walk` to that access.
12. Only-just transitions ok → only_just → run → missed with realtime retarget; hysteresis holds.
13. Missed train with no next train within 20 min → `/plan`; with next train → no `/plan`.
14. Underground heuristic: fixes vanish near entrance → `WAITING` without a click.
15. Boarding assumed at departure + 30 s; menu "Next train" undoes it within 120 s.
16. On-board dead-reckoning with and without per-stop times; click "next stop" re-anchors; iMetro correction clamped to ±120 s; uncovered line (L9/L10) runs on timetable only.
17. Get-off alert fires when departing the stop before the alighting stop; one-stop ride fires at boarding.
18. In-station transfer (same station) vs out-of-station transfer (walk leg with streets).
19. Exit selection toward the next walk leg; lift label when `kind = elevator` / `accessible`.
20. Arrival within 20 m; poor accuracy uses the widened radius; location turns off after 30 s.
21. Service alert on a line ahead: shown once, deduped by id; expired or past-leg alerts ignored.
22. Cold restore in each state (`WALK`, `WAITING`, `ON_BOARD`, `EXITING`); journey older than 4 h discarded; on-board restore long after arrival asks for confirmation. (Slice 7: `tests/unit/engine/resume.test.ts`.)
23. Suspension gap (> 10 s tick gap) re-arms location and refetches realtime. (Slice 7: same file, `#28`.)
24. Menu open/close (`FOREGROUND_*` events) never resets engine state. (Slice 7: the events never reach the engine; `tests/unit/runtime/{lifecycle,resume}.test.ts` and the `lifecycle` HUD scenario.)
25. Deterministic replay: same events + same clock → identical state, view and alerts.

---

## 21. Open checks and assumptions

**Open checks affecting the engine** (see [data-sources.md](./data-sources.md)):
- #1 Planner FGC legs and OTP walk `steps` — decides how often the `/walk` call and the bearing fallback are used.
- #2 Content of TMB `accessos` / `fisics` and mapping to planner station ids — entrance/exit selection and in-station transfer detection.
- #3 iMetro line coverage (L9/L10) — on-board corrections and S6/S7 "scheduled" fallback.
- #4 TMB metro alerts in the ATM feed — service-alert coverage.
- #6 SDK location updates with the phone locked — whether `WALK` works locked (beta build test).
- #7 `AppLocation.heading` presence and the compass prompt inside the Even app.

**Assumptions made in this doc:**
- `Leg.intermediateStops` entries carry at least name + location, optionally a scheduled time (exact shape in `shared/types.ts`).
- `Leg.start` / `Leg.end` / `Itinerary.departure` / `arrival` are normalized to epoch ms before reaching the engine.
- `TransferInfo` is displayed as opaque text; its fields are defined in [api-contract.md §3](./api-contract.md#3-types-sharedtypests).
- Missing `AppLocation.accuracy` is treated as 20 m.
- Barcelona metro tunnels may have mobile data coverage, but nothing in the engine depends on it.
- All numeric defaults not marked "Brief" or attributed to prior art are initial guesses to be tuned with recorded tracks.
