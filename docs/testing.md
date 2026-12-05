# Routex – Test strategy

**Status:** v1.0 — 2026-12-05. Layers 1–3 are implemented and green; layers 4–5 are the [beta checklist](./beta-checklist.md).

How Routex is tested, from fast unit tests on the navigation engine up to walking real Barcelona routes with G2 glasses. Read with [architecture](./architecture.md) (state machine, code layout), [data sources](./data-sources.md) (provider status and open checks), [decisions](./decisions.md) and the monorepo platform docs: [simulator](../../../docs/simulator.md), [submission](../../../docs/submission.md), [background lifecycle](../../../docs/background-lifecycle.md), [display](../../../docs/display.md).

> Sections 1–4 and 8 describe what is implemented (Vitest 5, the simulator runner `tests/hud/run-hud.ts`). Sections 5–7 are run by hand on hardware: [beta-checklist.md](./beta-checklist.md) is the step-by-step version with a results log.

---

## 1. Test pyramid

| Layer | What | Tool | Runs where | When |
|---|---|---|---|---|
| 1. Unit – engine | `src/engine/*`, `src/store/*`, `src/map/quantize.ts`, `src/i18n/*`, page-budget checks of `src/glasses/screens/*` | Vitest (node env, fake timers) | Laptop / CI | Every change; `npm test` |
| 1b. Unit – phone UI | `src/phone/*` screens with the real store and phone bus (search debounce / stale drop, places CRUD, settings persistence, route preview, licences content) | Vitest project `phone` (jsdom + `@testing-library/react`) | Laptop / CI | Every change; `npm test` (or `npm run test:phone`) |
| 2. Worker | `server/providers/*` adapters, `server/routes/*`, `server/lib/cache.ts`, `lib/cors.ts` | Vitest + recorded fixtures (optionally `@cloudflare/vitest-pool-workers` for the real `caches.default`) | Laptop / CI | Every change; `npm run test:worker` |
| 3. HUD – simulator | Whole app in `evenhub-simulator` with the automation API, mock GPS replay and the dev fixture client (no Worker needed) | Node script driving `http://127.0.0.1:9898` | Laptop (CI later) | Before every PR that touches `src/glasses/*`; `npm run test:hud` |
| 4. Hardware – QR sideload | Real glasses, real input timing, image transfer | `npm run dev` + `npm run qr` | Desk / short walks on the same Wi-Fi | UI changes, image pipeline changes |
| 5. Hardware – private / beta build | Packaged `.ehpk`, locked phone, Android cold start, real GPS outdoors | `npm run pack` → `evenhub create/upload` → `evenhub promote … --to beta` | Barcelona field tests | Before every submission |

Rule of thumb: logic bugs must be caught at layers 1–2; layer 3 proves the screens and gestures; layers 4–5 prove what the simulator cannot (BLE timing, fonts, LZ4 images, GPS, locked phone, Android process death).

### Layout and scripts

Counts at v1 (2026-12-05): **1,314** unit + phone tests in 61 files (`npm test`), **371** Worker tests in 20 files (`npm run test:worker`), **44** HUD scenarios × 2 languages (`npm run test:hud -- --scenario all --lang es,en`) plus `smoke` and the README capture `readme-screens`.

```
tests/
  unit/            Vitest project `unit` (node)
    engine/        journey, guards, progress, offroute, reroute, heading, guidance, timing, realtime,
                   stations, resume, alerts-replan, walk-carry-over, purity (+ helpers)
    runtime/       app, ticker, pollers, location-mode, lifecycle, resume, reroute, stations,
                   map-frames, overview, alerts, phone-link
    glasses/       page-budget, session, input, menu-banners, maneuver-copy, image-health, utils
    map/           tiles, render, thresholds
    store/         journey-store, places, phone-store      data/  worker-client, geocode, data-dates
    dev/           params, mock-gps, seed-journey, fixture-realtime, fixture-walk, recorded-scenarios
    i18n/ location/ shared/ gallery/ fixtures/ (no-secrets) scripts/ (check-app-json, release-scripts)
  phone/           Vitest project `phone` (jsdom + @testing-library/react): search, places,
                   route-preview, settings, licences
  worker/          Vitest project `worker`: providers/, routes/, lib/ (+ setup.ts, golden.ts, pbf-writer.ts)
  hud/
    run-hud.ts     starts Vite if needed + the simulator per scenario × language (`reset=1`), drives
                   the automation API, fails on console errors; screenshots in tests/hud/out/<id>/<lang>/
    screens.ts     `npm run screens`: the full gallery, or with --out the README set (readme-screens.ts)
    lib/           automation.ts (API client) sim.ts (process control) png.ts (lit pixels, flatten)
    scenarios/     smoke, gallery + readme-screens, root-exit, happy-path, checkpoint, recorded,
                   realtime, walk-guidance, stations, resume, phone, maps, alerts
  fixtures/        (see §8)
```

| Script | Command |
|---|---|
| `test` | `vitest run --project unit --project phone` (`test:unit`, `test:phone` run one project) |
| `test:worker` | `vitest run --project worker` (`setup.ts` mocks `caches.default` and resets the per-isolate memory tier; KV is a fake `ROUTEX_CACHE` in the cache/route tests) |
| `test:hud` | `tsx tests/hud/run-hud.ts --scenario <id[,id…]\|all> --lang es,en` |
| `sim:smoke` | `test:hud --scenario smoke` (the slice 0 simulator probe, §4.0) |
| `screens` | `tsx tests/hud/screens.ts`: the full gallery (review), or `-- --lang en,es --out docs/screenshots --flatten` for the README set; `readme:screens` then rewrites the README table |
| `fixtures:record` | `tsx scripts/record-fixtures.ts` (needs `.dev.vars` with TMB keys; see §8.2) |
| `fixtures:tiles` | `tsx scripts/record-tiles.ts` (map tile fixtures, slice 9; no keys) |

---

## 2. Unit tests – navigation engine (Vitest)

All engine modules are pure TypeScript: every event carries `now`, so engine tests pass times explicitly and feed synthetic fixes (no fake timers). Fake timers or an injected clock are only for runtime tests (`tests/unit/runtime/ticker.test.ts` drives the ticker with `FakeClock` and a manual `wake()`). Geometry helpers are tested with real Barcelona coordinates so metre-level maths is checked at 41.4° N.

Implemented in slice 5: `tests/unit/engine/guidance.test.ts` (P5–P7, P10 on the recorded Valhalla golden, the §3.2 smoothing, the turn-around rules, §5.5 derived maneuvers with `~`, `repeat`), `offroute.test.ts` (O1–O4, O6–O8, return hysteresis, suppression zones), `reroute.test.ts` (R1–R6, O5, #9, the 8 s timeout, the 15 → 30 → 60 s back-off), `heading.test.ts` (§6 source selection, hysteresis, jump filter, compass), `tests/unit/runtime/reroute.test.ts` (fake timers: the real ticker + mock GPS `offroute=150` / `reverse=120` + fixture /walk: one reroute, failing reroutes with `offrouteHold=200` ≥ 3 attempts 15 s then 30 s apart, `Turn around` then a reroute forward and `route-banner=none`, O7 with `gpsGap` (no reroute, the P7 `No GPS · Ns ago` banner on S4), long press on S4 repeats the instruction, long press during `Rerouting...` is feedback only (`alert=repeat shown=0`), the P7 start hint + cardinal first instruction with `heading=off` standing still), `tests/unit/engine/walk-carry-over.test.ts` (off-route / failed reroute end at #12 so S6 has no `direct`; no stale smoothed position after a ride; one egress `/walk` from the exit; a reroute that superseded the initial `/walk` leaves derived maneuvers), `tests/worker/routes/walk-budget.test.ts` (the `/walk` chain answers within 5 s with Valhalla hung; a local throttle is a 503 without error marker), `tests/unit/dev/{mock-gps,fixture-walk}.test.ts` (`offroute` / `reverse` once on the first walk leg; the fixture /walk tiers) and `tests/unit/data/worker-client.test.ts` (`/walk?…&lang=`, supersede). Shared walk helpers: `tests/unit/engine/walk-helpers.ts`.

Implemented in slice 10: `tests/worker/providers/alerts.test.ts` (ATM `TMB_1.<code>.<n>` → L1–L5 / L11 / L9N–L10S, metro stop ids through the station index, bus / tram / funicular dropped, the recorded ATM sample → goldens `expected/alerts/atm-sample.{es,en}.json`; the recorded FGC capture decoded by the hand-written reader (45 stop-only notes, none on a v1 line); synthetic FGC feeds from `tests/worker/pbf-writer.ts`: `route_id` → line, S/R dropped, stop-only only at v1-only stations, agency-only → every FGC v1 line, severity from `severity_level` then `effect`, HTML stripped, language fallback, the 24 h window, unsafe URLs dropped), `tests/worker/routes/alerts.test.ts` (merge severe first, MISS then HIT on the normalized key, `no-store`, `User-Agent`, EN text, L9 expansion and ignored names, only the feeds the lines need, 400s, route 60 s / ATM 60 s / FGC snapshot 5 min, ATM down → FGC + ATM last-good `stale`, no copy → FGC alone, both down → 502, ATM timeout → 504, logs without text or coordinates), `tests/unit/engine/alerts-replan.test.ts` (#33 once per alert, severe first, re-announced only when more severe, completed legs / other lines / windows ignored, READY only stores, routeChosen announces at once, the dedupe survives the saved journey; #11 the severe alert's automatic re-plan after `REPLAN_MIN_INTERVAL_S`, ready but not shown, `REPLAN_MAX_PER_JOURNEY`; #8b from S7 (the station), from S8 (the next stop), `Recalculando en {n}s`, ready options reopened without a `/plan`, double-tap keeps the route (and drops a pending `/plan`), `replan_failed`, the switch: new itinerary, same destination and start, `stopRealtime` + `persist` + `pollAlerts`, dismissed alerts stay dismissed, a late `/walk` of the old itinerary ignored, the saved journey is the new one; the fixture client's `replanFrom`), `tests/unit/runtime/alerts.test.ts` (the poll set per state including S1's every-line poll, the 60 s cadence, immediate polls on a new set / `refresh`, one in flight, stale answers dropped; on the checkpoint path with `alerts=demo`: the P2 / P6 banners and `[!]`, menu 4 → `alertDetail` paged and wrapping within the byte budgets, the moving variant, the failing source → `alertsUnavailable` and no banner; menu 2 → the S3 re-plan list with `flags=1,1,0`, a click switches to L1 » L2, double-tap keeps the route). Review fixes (slice 10): engine — the alert window follows a late user's lag, an automatic answer raises `other_route` (none for a shown list), the shown list closes on a state change / the get-off P1 and keeps its options, the walk-growth trigger (§8.3 condition 2), `replanOrigin` ignores a smoothed position older than `PLAN_FIX_CACHED_MAX_S` and never returns made-up coordinates; runtime — S8 + menu 4 + the get-off P1 returns to S8 with the bordered banner, S7 → S8 closes `alertDetail`, the automatic re-plan answered after the service P2 expired shows `Otra ruta disponible`, swipes on the re-plan loading card leave the cursor at 0 so an index-less click picks the highlighted row, S1 over a journey polls every v1 line and its long press polls again, the `alertDetail` credit keeps its own last line under a long description; `worker-client.test.ts` — `/alerts?lines=…&lang=`, no `lines` for every v1 line or more than 10 (the Worker's cap; the 14-line list is checked to be a 400) with the answer cut back to the lines asked. `resume.test.ts`: menu item 2 is no longer "WALK only" (a re-plan on S7), so the PAUSED-ignore case uses item 1. HUD scenarios without fixtures (`phone-places`, `phone-settings`, `phone-licences`) use the Worker client and the runner starts no Worker: S1 now polls `/v1/alerts`, so they allow its `[fetch] 502` (`NO_WORKER_ALERTS` in `tests/hud/scenarios/phone.ts`).

Implemented in slice 6: `tests/unit/engine/stations.test.ts` (E1–E6 plus the approach-side entrance rule, the extra `/walk` to a distant entrance, `Leg.entrance` / `Leg.exit`, the lift preference and the long-name cut that keeps `(ascensor)`; the §10.1 underground heuristic by GPS and by time, degraded fixes never sending S6 back to S4, the `station` location mode in AT_STATION (back to `high` on #14), a user standing still 40 m before the door staying on S6 while a degraded or accuracy-rejected fix there fires the rule, #16b back to S6 on an accurate street fix (not after a click, not on a poor fix); #18 assumed boarding with the `boarded_assumed` alert, the undo by menu item 3 within 120 s and `onTrain` after; boarding by a train-speed fix; on-board corrections (halfway, the ±120 s window and per-update clamp, `[]` / other direction ignored), GPS stop snapping, click re-anchor (A5); the get-off alert once with the egress prefetch and no second `/walk` (A1), a failed prefetch asked again at alight, a pending prefetch superseded when another exit is chosen, late station data on S10 asking the egress `/walk`, the one-stop ride (A2), the transfer variant then S9 (A6), the passed stop with `¿Ya bajaste?` (A7), dedupe across a JSON round trip (A8); in-station vs out-of-station transfers, the `TransferInfo` row of the next station, the `minTransferS` auto-advance without a walk leg and the `TRANSFER_DEFAULT_S` (180 s) one with nothing known; the S8 header `Lleg. ~hh:mm` with boarding assumed; the S10 `© OSM` credit for an FGC station without exits; §13 step 5 from an engine-picked exit), `tests/unit/runtime/stations.test.ts` (the S8 P1 rebuild, the P5 assumed banner and its undo (and, in `app.test.ts`, its yielding to the `get_ready` banner raised in the same step on resume, then coming back), the S9 / S10 station logs, the FT3 exit from the OSM extract, the `preferLift` setting reaching `routeChosen`), `tests/worker/lib/osm-exits.test.ts` (the build transform on the recorded Overpass sample `tests/fixtures/osm/overpass-sample.json`, shared interchange accesses (Pl. Molina / Sant Gervasi), duplicate names by compass side (never a number), a lift entrance not lending its lift to the stairs next to it, `wheelchair=yes` without a lift not claiming `accessible`, the refusal of an Overpass runtime-error `remark` / empty answer and of a coverage regression, the bundled extract's ≥ 80 % coverage of the v1 FGC stations, the provider mapping, the FGC exit goldens of the fixture client) and the `/stations/FGC:*/exits` and Passeig de Gràcia `/transfers` cases of `tests/worker/routes/routes.test.ts`. A4 (the countdown follows real time) is the δ-correction case.

Implemented so far (slice 2): `tests/unit/engine/progress.test.ts` (P1–P4, P8, P9, fix acceptance), `timing.test.ts` (dead reckoning with and without stop times, A1–A3, A5, T1–T4, T7), `journey.test.ts` (J1–J3, key effects, replay determinism = engine scenario 25), `journey-guards.test.ts` (J11–J15: stale data never drives the state machine), `tests/unit/runtime/app.test.ts` (runtime wiring, menu tap guard, gpsWait planning origin), `purity.test.ts` (no `Date.now`/`new Date`/`fetch`/storage/DOM/SDK in `src/engine/**`), `tests/unit/dev/mock-gps.test.ts`, `tests/unit/runtime/ticker.test.ts`, `tests/unit/store/places.test.ts` and `tests/unit/gallery/build-gallery.test.ts` (engine-replayed view snapshots in `tests/fixtures/screens/`; regenerate with `npx vitest run tests/unit/gallery -u`).

Default tunables (from the brief; tests import them from the same config object so a tuning change updates the tests):

| Tunable | Default |
|---|---|
| Off-route distance | `max(25 m, fix.accuracy)` for ≥ 4 s |
| Reroute rate limit | ≤ 1 reroute per 15 s |
| Maneuver announcements | 200 m / 50 m / now |
| Station approach | 300 m to the chosen entrance |
| Arrival radius | 20 m |
| "Only just" | `0 ≤ T_dep − (now + walk ETA + STATION_ACCESS_S) < 60 s` ([engine §14](./navigation-engine.md#14-only-just--run)) |
| Minimap redraw | moved > 4 px or heading change > 6°, at most every ~3 s while walking |
| Real-time polling | every 15–20 s, only in S6 `approach`, S7 `platform`, S9 `transfer` |
| Journey restore window | ≤ 4 h |

### 2.1 Snapping and progress (`engine/progress.ts`)

| # | Case | Expected |
|---|---|---|
| P1 | Fix exactly on the polyline mid-segment | Snapped point equals the fix; `distanceAlongM` matches the hand-computed value ±0.5 m |
| P2 | Fix 10 m to the side of a straight segment | Cross-track distance 10 m ±0.5 m; progress = projection |
| P3 | Fix near a vertex joining two segments at 90° | Snaps to the nearer segment; no progress jump |
| P4 | Route that doubles back (out-and-back street, U-shaped Eixample block) | Snapping uses a search window ahead of the last progress, so it does not jump to the return leg |
| P5 | GPS jitter backwards by 3 m | Progress is monotonic (does not decrease by less than a jitter threshold) |
| P6 | Fix with `accuracy` 60 m (urban canyon, Ciutat Vella) | Snapped but flagged low-confidence; no maneuver advance on that fix alone |
| P7 | Remaining distance and ETA | Remaining metres and walking ETA match the leg geometry and the planned walking speed |
| P8 | Maneuver announcements | Crossing 200 m, 50 m and "now" thresholds emits each announcement exactly once, even with fixes oscillating around the threshold |
| P9 | Arrival | Within 20 m of the destination → `ARRIVED`; 21 m → still `WALK` |
| P10 | polyline6 decode | Decoding a Valhalla polyline6 fixture gives the expected first/last coordinates |

### 2.2 Off-route hysteresis (`engine/offroute.ts`)

| # | Case | Expected |
|---|---|---|
| O1 | 30 m off for 3.9 s, then back on | Not off-route; timer resets |
| O2 | 30 m off for 4.0 s (accuracy 10 m) | Off-route emitted once |
| O3 | 35 m off with `accuracy` 40 m | Not off-route (threshold = max(25, 40) = 40 m) |
| O4 | `accuracy` missing | Threshold falls back to 25 m |
| O5 | Off-route, then returns on-route before reroute completes | Pending reroute cancelled; stays in `WALK` |
| O6 | Single outlier fix 200 m away between two good fixes | Not off-route (needs ≥ 4 s sustained) |
| O7 | No fixes for 10 s (GPS gap) | Neither on- nor off-route; P7 banner `Sin GPS` after `FIX_LOST_S` (15 s), S4 kept; no reroute |
| O8 | Off-route during `ON_BOARD` / `WAITING` | Ignored (off-route only applies to `WALK`) |

### 2.3 Reroute rate limit (`engine/journey.ts`)

| # | Case | Expected |
|---|---|---|
| R1 | Off-route at t=0 | `WALK → REROUTING`, one `/walk` (or `/plan`) request |
| R2 | Off-route again at t=10 s | No new request; next allowed at t=15 s |
| R3 | Off-route persists to t=15 s | Second request at t ≥ 15 s |
| R4 | Manual "Reroute" from the contextual menu (itemID 2) on S4 | At t=5 s after the previous one → allowed (`REROUTE_MANUAL_MIN_S` 5 s); at t=3 s → banner `Recalculando en 2s`, no request |
| R5 | Reroute request fails (network) | Stays on the old route with the P4 banner `Sin ruta nueva · sigue la flecha`; retries no sooner than 15 s |
| R6 | Reroute on a walk leg *to a station* | Re-plans the walk to the same entrance, keeps the chosen train if still catchable; otherwise re-plans the itinerary |

### 2.4 Get-off and transfer alerts (`engine/alerts.ts`)

Underground progress comes from scheduled / iMetro times plus manual confirmation (click = "I'm here / next stop").

| # | Case | Expected |
|---|---|---|
| A1 | Ride of 5 stops; train departs stop 4 (the stop before alighting) | "Get off at next stop" fires on departure from stop 4, not earlier |
| A2 | Ride of 1 stop | Alert fires on departure from the boarding stop |
| A3 | Stops-remaining countdown | 5 → 4 → … → 1 as each stop's scheduled/realtime time passes |
| A4 | Train delayed (realtime later than schedule) | Countdown follows realtime when present |
| A5 | Manual confirm (click in S8) one stop ahead of the estimate | Estimate snaps to the confirmed stop; later stops re-timed from there |
| A6 | Transfer leg next | "Get off" text becomes the transfer variant, then `TRANSFER` → S9 |
| A7 | App paused (no ticks) across the alert time, then resumed | Alert shown on resume if the alighting stop is not yet passed; otherwise jump to `EXITING` / `TRANSFER` with a "you may have passed your stop" message |
| A8 | Alert de-duplication | Each alert fires once per leg, including after a cold restore |

### 2.5 "Only just / run" formula (`engine/timing.ts`; implemented in slice 4, `tests/unit/engine/realtime.test.ts`)

`slack = T_dep − (now + remainingWalkM / v_eta + STATION_ACCESS_S)` (`v_eta` blends the measured pace with the plan speed, [navigation engine §3.3](./navigation-engine.md#33-speed); the table's walk ETAs are already in seconds); `only_just` if 0 ≤ slack < 60 s; `run` if slack < 0, the jog-pace slack ≥ 0 and remaining ≤ 600 m; else `missed` → retarget to the next train (decided, HUD S6). Formula and tunables: [navigation engine §14](./navigation-engine.md#14-only-just--run) (`STATION_ACCESS_S` 90 s, `RUN_SPEED_MPS` 2.5 m/s).

| # | Walk ETA | Departure in | Expected |
|---|---|---|---|
| T1 | 120 s | 300 s | ok (slack 90) |
| T2 | 120 s | 270 s | ok (slack 60, boundary) |
| T3 | 120 s | 269 s | `only_just` (slack 59) |
| T4 | 300 s (≈ 390 m) | 240 s | `run` if 390/2.5 + 90 ≤ 240; here 246 > 240 → `missed` → retarget to the next train |
| T5 | Departure has `realtime: false` | — | Banner still shown but marked as scheduled time |
| T6 | Next train list empty (real-time list with no later train) | — | No "next train" offer; banner text only. Without any real time the headway schedule always offers one (`~`) |
| T7 | State `TRANSFER` | — | `STATION_ACCESS_S` = 0 in the formula |

Also covered there: the hysteresis (worse after 2 tick evaluations, better after 5 s), the silent retarget on `missed` with `departure_missed`, the "other route" flag, target tracking across polls and its lock in `WAITING`, departure evidence when the locked train leaves the feed, and menu item 3 (#19, #19b, #20). Also: `v_eta` (a measured slow walker gets `run` where the plan speed says `ok`; pace updates only from walking states; `tests/unit/engine/progress.test.ts` checks the EMA, moving time and the clamp), and the headway schedule without real time (a missed scheduled train retargets to the next estimated one with `~` and no "other route", menu 3 offers it, S6/S7/S9 list a single scheduled time; FT5 L9S on the empty iMetro answer). `tests/unit/runtime/pollers.test.ts` checks the poll set per state and the 20 s / 15 s / 60 s cadences with fake timers; `tests/unit/dev/fixture-realtime.test.ts` the fixture client's choice between recorded and synthetic arrivals (L9/L10 always `[]`, as the Worker answers).

### 2.6 Exit and entrance selection (`engine/journey.ts` + station data)

| # | Case | Expected |
|---|---|---|
| E1 | Station with several `StationExit`s; next walk leg heads east | Exit nearest to the next walk leg's first point (or the destination for a final leg) |
| E2 | Two exits within 5 m of each other | Deterministic tie-break (e.g. by `id`) |
| E3 | Only OSM exits (FGC station) | Uses `source: 'OSM'` exits; name falls back to `ref` / street name |
| E4 | No exit data at all | S10 shows "Exit: any" equivalent copy; walk leg starts at station location |
| E5 | Entrance choice for the boarding station | Entrance nearest to the user along the walk leg; approach threshold (300 m) measured to that entrance |
| E6 | Exit `kind: 'elevator'` vs `'stairs'` | Kind is passed through to S10 copy (e.g. "(lift)") |

### 2.7 Journey state machine and restore (`engine/journey.ts`, `store/journey-store.ts`)

| # | Case | Expected |
|---|---|---|
| J1 | Happy path walk + metro | `IDLE → PLANNING → READY → WALK → AT_STATION → WAITING → ON_BOARD → EXITING → WALK → ARRIVED`; each state maps to its screen (WALK→S4, AT_STATION→S6, WAITING→S7, ON_BOARD→S8, TRANSFER→S9, EXITING→S10, ARRIVED→S11) |
| J2 | With transfer | `ON_BOARD → TRANSFER → WAITING → ON_BOARD` repeated per transfer |
| J3 | Invalid transitions (e.g. `IDLE → ON_BOARD`) | Rejected; state unchanged; error logged |
| J4 | Persistence | Every transition writes the journey to `localStorage` (eager: debounced 500 ms, synchronous on `FOREGROUND_EXIT` / `SYSTEM_EXIT`) |
| J5 | Cold restore, journey saved recently | Restored into `PAUSED`, then to the state matching time and position (e.g. `ON_BOARD` with the estimate advanced and the stop to confirm if the train should still be running) |
| J6 | Cold restore, saved 4 h 01 min ago | Discarded; S1 `home` shown with `Ruta terminada`; no stale alerts |
| J7 | Cold restore, corrupted JSON / unknown schema version | Discarded safely; no crash, no console error; S1 shown |
| J8 | Cold restore while `ON_BOARD` but the estimated arrival is more than 5 min past | Moves to `EXITING` (or `TRANSFER`) and asks for confirmation |
| J9 | `FOREGROUND_EXIT` / `FOREGROUND_ENTER` from opening the contextual menu | No state change, no teardown, no rebuild |
| J10 | End route (menu itemID 5, also while `PAUSED`) | Journey cleared from storage; S1 shown |
| J11 | `EXITING` → `WALK` (click, fix or `EXIT_TIMEOUT_S`) with the last fix from before going underground | Walk progress starts at the exit (`s = 0`); fixes at the exit stay in `WALK` (no false `ARRIVED`) |
| J12 | `WAITING` entered after the scheduled departure with no realtime (late, or poll failed underground) | No target (never a past time); no assumed boarding on ticks; the next `arrivals` with a reachable train sets the target; click still boards |
| J13 | Leaving `ARRIVED` by click / `back` within `ARRIVED_GPS_OFF_S`, or after `ARRIVED_IDLE_S` | `IDLE` with `setLocationMode(off)` |
| J14 | Late `/plan` answer for a cancelled destination; `/walk` answer for an old request | `ignored` (request id mismatch); a matching `/walk` resets that leg's maneuver stages |
| J15 | `destinationSelected` with a fix older than `PLAN_FIX_MAX_AGE_S` | `ignored` unless `useCached` and the fix is ≤ `PLAN_FIX_CACHED_MAX_S` old |

Slice 7 implements J4–J10 in `tests/unit/engine/resume.test.ts` (engine: format, validation, staleness, #28–31 incl. a click in a suspension-gap `PAUSED`, reconciliation of `WALK`, `AT_STATION`, `WAITING`, `TRANSFER`, `ON_BOARD`, `EXITING`), `tests/unit/store/journey-store.test.ts` (versioning, corrupt values, expiry, debounce, synchronous flush, clear, quota errors), `tests/unit/runtime/lifecycle.test.ts` (hints, exit, watchdog incl. the stationary-WALK back-off, keep-alive), `tests/unit/runtime/location-mode.test.ts` (serialized rearm / apply / dispose) and `tests/unit/runtime/resume.test.ts` (the seeded cold restores through `RoutexApp`), plus the HUD scenarios `resume-*` and `lifecycle` (§4.3).

### 2.8 Other engine and view checks

| Area | Cases |
|---|---|
| Heading (`engine/heading.ts`) | Speed ≥ 1 m/s with `heading` → GPS course; speed < 1 m/s and compass enabled → compass; neither → north-up; `heading` missing at speed → bearing from consecutive fixes (if implemented) or north-up; active source is reported for the HUD label |
| Minimap throttle (`map/minimap.ts`) | Move 3 px & turn 5° → no redraw; move 5 px → redraw; two triggers 1 s apart → second deferred to ~3 s; sends are serialized (a fake bridge asserts no concurrent `updateImageRawData`) |
| Quantize (`map/quantize.ts`) | Output is 4-bit (0–15), exact container size (e.g. 288×144), black background = 0 |
| Real-time polling | Poller runs every 15–20 s only in S6/S7/S9; in `ON_BOARD` exactly one request per `ONBOARD_POLL_S` (60 s) for the next station; none elsewhere or while `PAUSED` |
| Text cadence | Distance/ETA updates use `textContainerUpgrade` at most ~1/s; layout changes use `rebuildPageContainer` |
| Input (`glasses/input.ts`) | Click as `undefined` eventType; click on `textEvent`, `listEvent` and `sysEvent`; swipe throttle ~300 ms; root double-tap → `shutDownPageContainer(1)`; non-root double-tap → back; `long_press` + release pair handled; click followed within 350 ms by `long_press` or `FOREGROUND_ENTER` → no `confirm` emitted (menu tap guard, HUD §7) |
| Menu (`glasses/menu.ts`) | itemIDs 1 Overview, 2 Reroute, 3 Next train, 4 Alerts, 5 End route; ≤ 10 items; each `itemName` ≤ 32 UTF-8 bytes in **both** ES and EN; `menuObject` present on every navigation rebuild |
| i18n parity | `es.ts` and `en.ts` have identical keys; no string contains emoji or glyphs outside the supported set in [display](../../../docs/display.md) |
| Saved places / recents (`store/places.ts`) | Home + Work + ≤ 8 favourites; recents capped at 10, most recent first, de-duplicated by place; phone CRUD: slots set / cleared, favourites full / duplicate within 50 m, recents removed / cleared (`tests/unit/store/phone-store.test.ts`) |
| Settings (`store/settings.ts`) | Defaults; partial updates keep unknown fields; persisted across a new store on the same storage; language setting over the phone language; `preferLift` → engine prefs |
| Phone search (`data/geocode*.ts`) | ICGC mapping of the recorded answer (labels, kinds, km → m); focus rounded to 3 decimals in the URL, POI bias to 0.01°; merge ranking and 50 m dedupe; ICGC down → Photon only (partial), both down → error; session: ≥ 3 chars, one request per 300 ms burst, newer query aborts the older, late answers dropped, Retry (`tests/unit/data/geocode.test.ts`) |
| Phone link (`runtime/phone-link.ts` + `RoutexApp.handlePhone`) | plan → READY snapshot without an S1 flash, recent added; choose → routeChosen with stored prefs; busy / notReady refusals; cancel → S1; a phone plan waiting for a fix then cancelled on the phone or by the `gpsWait` double-tap → S1, after which a HUD pick from S2 returns to S2 (the `phonePlan` flag is cleared); end; placesChanged rebuilds S2 and ends first run at the first saved place; settingsChanged → `lang=`, compass on / off and readings into the engine only while on; iOS-style compass silent for 3 s → `compassBlocked` in the snapshot, cleared by a reading or by turning it off; detach (`tests/unit/runtime/phone-link.test.ts`); compass maths and permission (`tests/unit/location/compass.test.ts`) |
| Phone screens (`tests/phone/*.test.tsx`, jsdom) | Search: labelled search box, debounce, stale drop, bias, partial / error + Retry, pick → plan + `/route`, busy notice, save as favourite, picker mode, Spanish; Places: lists, remove / clear with `placesChanged`, tap → plan, 8-favourite cap, Set Home via the picker; Settings: language (UI switches, `lang` attribute), radio-group keyboard (roving tabindex, arrows / Home, focus kept on a language switch), lift switch, compass permission granted / denied / unsupported / no prompt, "Re-enable compass" after a silent start (granted / refused → off), persistence across a remount, Licences link; RoutePreview: empty, no glasses, PLANNING cancel, READY options + Start, arrow keys on the options, source credit with the update time (TMB, Transitous), active + End route confirm, error + retry; Licences: MIT, every NOTICE provider, data-sources wording, dates, links, Spanish |

### 2.9 Page budget test (every screen)

Each `src/glasses/screens/*.ts` exports a pure builder that returns the container description for a given view-model. `page-budget.test.ts` builds every screen (S1–S12, plus the menu variants and long-content cases: 20-item lists, longest Catalan station names, both languages) and asserts:

- [ ] ≤ 4 image containers and ≤ 8 text/list containers; `containerTotalNum` equals the number passed
- [ ] Exactly one container with `isEventCapture: 1`
- [ ] Image containers 20–288 px wide, 20–144 px high; all containers inside 576×288
- [ ] Unique `containerID` and `containerName` per page; IDs stable across rebuilds of the same screen (so `textContainerUpgrade` matches)
- [ ] Text ≤ 999 UTF-8 bytes on create/rebuild, ≤ 1999 on upgrade (simulator 0.9.5 counts bytes); content fits its box measured with `@evenrealities/pretext` (27 px line height, every line within the inner width)
- [ ] Lists ≤ 20 items, each ≤ 63 UTF-8 bytes; long names truncated with `pxTruncate`
- [ ] `textColor` 0–4, `borderColor` 0–15, `borderWidth` 0–5, `borderRadius` 0–10
- [ ] `zOrderIndex` either on all containers with unique values or on none
- [ ] `menuObject` with items 1–5 is present on every build of S4–S10, S5, S4t, S5t and the S8 P1-alert rebuild, and absent on S1, S2, S3 (including loading and re-plan variants), S11 and every S12 variant
- [ ] No emoji code points in any string
- [ ] SDK objects are class instances (`new TextContainerProperty(...)` etc.), not literals
- [ ] The payload passes the SDK's own `validateEvenHubPageContainer` (z-order, menu, brightness)

Implemented in `tests/unit/glasses/page-budget.test.ts` over every builder × variant (`src/glasses/screens/catalog.ts`) × ES/EN, every walk/overview variant again in text-only mode, and long-content cases (20-item list, long FGC names, oversized alert). With real map frames (slice 9), `tests/unit/map/render.test.ts` builds S4 with a rendered minimap and S5 with four rendered tiles, validates both pages with `validateEvenHubPageContainer`, and checks every PNG's size equals its container (288 × 144, 288 × 124).

### 2.10 Map images (slice 9)

| File | Covers |
|---|---|
| `tests/unit/map/tiles.test.ts` | `filterTileLayers` keeps only `transportation`, byte for byte, idempotent; decoding the recorded ICGC z16 and OpenFreeMap z14 fixtures; road-class buckets (curbs, sidewalks, tunnels dropped); `LruIndex` / `MemoryTileStore` eviction; `TileLoader`: cache hit without refetch, ICGC errors → OpenFreeMap parent + 2-min back-off, 404 = no data (no fallback), stale tile on refetch failure, prefetch ICGC-only, prefetch + load of one tile = one request, cache hits neither reset nor add to the back-off count, OpenFreeMap back-off, the store as a promise; `httpTileFetcher`: the TileJSON request times out, concurrent loads share one TileJSON request and a failed one is retried |
| `tests/unit/map/render.test.ts` | 8-bit grey PNG (level × 17); raster primitives; **minimap determinism**: the same input + fixture tiles give identical bytes and a pinned FNV-1a hash (update it deliberately when the style changes); brightness hierarchy (route / marker at 15, streets 1–3, nothing in between); heading-up ▲ at (144, 108), north-up ● at the centre and `N` at the top, hollow marker when frozen, entrance frame; overview fit / zoom tiles, every fitted point on the canvas, 4 × 288 × 124 split, credit pixels and `overview.credit.*` copy parity; page budget with real frames |
| `tests/unit/map/thresholds.test.ts` | redraw rule: first frame at once, nothing within 3 s, > 4 px / > 6° / scene change after 3 s, wrap-around turns, stationary never, frozen only on a scene change; adaptive interval (3 / 6 / 10 s); scene key; tile diffing; the user's tile first; zoom 1–2 framing (user at a quadrant centre); pinned viewport |
| `tests/unit/glasses/image-health.test.ts` | 3 failures → text-only; probes only when due and allowed; success → images; back-off 60 → 120 → 240 → 480 → 600 s cap; stragglers ignored while unhealthy; probe timeout keeps the wait; dev `ignore` / `forcedOff`; `suspect` (cancelled exit dialog): text-only, probe due at once, a failed one waits 60 s |
| `tests/unit/glasses/session.test.ts` (slice 9 part) | the global cap: 30 image sends in any 60 s, held frames latest-wins, texts still go, the queue wakes when a slot frees |
| `tests/unit/runtime/overview.test.ts` | fake timers + mock GPS through `RoutexApp`: S5 auto-return (moving 20 s, a zoom restarts it; next maneuver near; a P4 `Da la vuelta` that comes up on S5; one already up does not close it; dev `overviewAutoReturn=false`), every opening at zoom 0, S5t swipe = feedback only, a zoom held by the cap; a due probe on S1 renders ≤ 1 frame in 5 s (no 50 ms loop) and starts on S4; a gesture after the exit dialog marks the channel suspect once |
| `tests/unit/runtime/map-frames.test.ts` (entry) | re-entering S4 or S5 while a draw from the previous visit still runs shows no frame until a frame of this visit lands (the old draw is followed by a `reason=first` one) |
| `tests/unit/runtime/map-frames.test.ts` | `MapFrames` on real engine walk states: compose never waits, first frame on page entry, frames only past the thresholds (`moved=` / `dtMs=` in the log), page re-entry, frozen = one hollow frame, overview four tiles then ≤ 1 refresh per 10 s with < 4 changed tiles, zoom change, prefetch once per itinerary (ICGC only), no coordinates in logs |
| `tests/unit/glasses/session.test.ts` | updated: a straggler success no longer restores the channel (probe-only recovery) |

---

## 3. Worker tests (adapters, routes, cache)

The Worker adapters turn upstream responses into the normalized types in `shared/types.ts`. Tests feed **recorded fixtures** (§8) through a stubbed `fetch` and compare the output with golden files in `tests/fixtures/expected/`. No test hits the network.

### 3.1 Adapter mapping

| Adapter | Fixture input | Assertions |
|---|---|---|
| TMB planner → `Itinerary[]` (implemented) | `tmb/planner/<set>.json` → goldens `expected/plan/<set>.json` via `toMatchFileSnapshot` | ≤ 3 itineraries; `legs[].mode` only `WALK`/`SUBWAY`; `line` like `L3`; `agency` `TMB` (or `FGC` if the planner returns FGC legs – Open check 1); `departure`/`arrival`/`durationS`/`walkDistanceM`/`transfers` consistent with legs; `summary` = line chain only, e.g. `L3 » L5` (HUD adds duration and walk time); `intermediateStops` preserved for alert timing |
| TMB planner walk `steps` → `Maneuver[]` (implemented, `tests/worker/lib/maneuvers.test.ts`) | recorded planner responses (all carry steps) + synthetic step lists | `relativeDirection` mapped to `direction` (left/right/slight/sharp/straight/uturn); `streetName` → `street`; `distance` → `distanceM`; unknown values → `continue` |
| TMB planner errors (implemented) | `tmb/planner/nopath.json`, `auth-error.json` (invalid keys → **401**) | no route → `200` with `data: []`; 401/403 → `502 UPSTREAM_ERROR`, logged as `tmb-planner-auth`, never echoing keys |
| TMB iMetro → `Arrival[]` (implemented, `tests/worker/providers/tmb-imetro.test.ts`) | `tmb/imetro/{sants-l5,diagonal-l3-l5}.json` → goldens `expected/realtime/metro-<code>.json` | `temps_arribada` (epoch ms) → `at`; `nom_linia` → `line`; `desti_trajecte` → `headsign`; `codi_via` → `track`; `realtime: true`; `source: 'tmb-imetro'`; sorted by `at`; past arrivals dropped; string `codi_*` accepted; ≤ 3 per (line, headsign), ≤ 12 |
| TMB iMetro missing line (L9/L10) (implemented) | `tmb/imetro/no-l9.json` (Collblanc 916, L9S + L10S listed without trains) | Empty list → client falls back to scheduled times (`realtime: false`) |
| TMB transit `accessos` / `fisics` → `StationExit[]` (implemented) | `tmb/transit/accessos-<grup>.json`, `fisics-<grup>-<acces>.json` | GeoJSON EPSG:4326 point → `location`; physical access type → `kind`; `NOM_TIPUS_ACCESSIBILITAT` → `accessible`; `DATA` → `sourceUpdatedAt`; `source: 'TMB'` |
| TMB transit `corresp` → `TransferInfo[]` (implemented) | `tmb/transit/corresp-<linia>-<estacio>.json` + `server/data/transfers.json` | Metro rows on v1 lines kept; curated rows win; golden `expected/stations/TMB-<grup>.transfers.json` |
| FGC GTFS-RT trip updates → `Arrival[]` (implemented, `tests/worker/providers/fgc-gtfsrt.test.ts`, `tests/worker/lib/fgc-lines.test.ts`) | `fgc/gtfs-rt/tripupdates-clean.pb` + `server/data/fgc-patterns.json` (bundled static patterns; no `fgc/gtfs-static/` subset needed) → goldens `expected/realtime/fgc-<stop>.json` | Only L6/L7/L8/L12; stop-sequence inference (L6 to Sarrià, L7 to Tibidabo, L8 vs S/R on the Llobregat line, trunk-only trips dropped without a key, D6 acceptance at Sarrià); trip-id key (inbound L6/L7/S1 on the trunk, L8 into Pl. Espanya; a contradicting key ignored for the snapshot); **gate: ≥ 90 % of the trips with an L-line candidate attributed** on `tripupdates-clean.pb` and `tripupdates-php-prefix.pb`; stop time update → `at`; headsign from the static station; terminus skipped; `realtime: true`; `source: 'fgc-gtfsrt'` |
| FGC / ATM GTFS-RT alerts → `ServiceAlert[]` (implemented, slice 10) | `fgc/gtfs-rt/alerts-sample.pb` (+ synthetic feeds), `atm/alerts-sample.json` (the JSON variant) → goldens `expected/alerts/atm-sample.{es,en}.json` | `lines` filtered to v1 metro lines; `activeFrom`/`activeTo` from active periods; `header`/`description` translation chosen by app language with fallback |
| Transitous plan → `Itinerary[]` (fallback; implemented, `tests/worker/providers/transitous.test.ts`) | `transitous/plan-{ft1,ft3-gracia}.json` (recorded 2026-12-04 23:40) → goldens `expected/plan/<set>.transitous.json` | Same shape as TMB mapping; stops → `TMB:<grup>` / `FGC:<parent>` + `realtimeId` (`1.518` → `TMB:6660319` / `518`, `GR1` → `FGC:GR`); v1 lines and operators only; walk-only `direct` dropped; walk steps not used for turn-by-turn |
| Valhalla → `WalkRoute` (implemented, `tests/worker/providers/walk-routers.test.ts`) | `valhalla/route-{provenca-pedrera,espanya-hotel}.json` → goldens `expected/walk/<set>.valhalla.json` | polyline6 geometry; maneuver types → `Maneuver.type`/`direction` (table); instructions kept in the request language; `400` "no path" is a failure |
| OSRM foot → `WalkRoute` (fallback; implemented, same file) | `osrm/route-{provenca-pedrera,espanya-hotel}.json` → goldens `expected/walk/<set>.osrm-foot.json` | `type`/`modifier`/`name` → `Maneuver` (table); `NoRoute` is a failure |
| Photon → `Place[]` | `photon/*.json` | Results outside bbox `0.15,40.5,3.35,42.9` dropped; `railway=construction` dropped |

### 3.2 FGC GTFS-RT sanitising (PHP prefix)

On 2026-12-04 FGC's `tripupdates.pb` started with 1,366 bytes of PHP warning HTML before the protobuf. The Worker must strip or reject it.

Implemented in slice 4: `tests/worker/lib/gtfs-rt.test.ts` (reader + sanitizer) and `tests/worker/routes/realtime.test.ts` (route behaviour). Fixtures in `tests/fixtures/fgc/gtfs-rt/`.

| # | Fixture | Expected |
|---|---|---|
| F1 | `tripupdates-clean.pb` (recorded 2026-12-04 21:04, 63 entities, 21.7 KB) | Decodes; arrivals produced |
| F2 | `tripupdates-php-prefix.pb` (real capture 2026-12-04 13:33: 1,366 bytes of HTML + a newline, protobuf at byte 1,367) | Prefix stripped (`fgc-prefix-bytes:1367` logged, never the body); decodes |
| F3 | Synthetic `tripupdates-prefix-{0,1366,5000}.pb` (the clean payload behind a PHP-warning-like prefix of that many bytes) and leading whitespace | Same entities as the clean payload |
| F4 | Body is HTML only (no protobuf) | Upstream error; last good cached response served with `stale: true` if present, else error envelope |
| F5 | Empty body / truncated protobuf | Same as F4 |
| F6 | ODS catalogue lookup (`ods-records.json`: `/records?limit=1` → `results[0].file.url`) | URL extracted; lookup cached with the snapshot; a 404 file re-resolves once; missing `file.url` or a URL off the portal host → upstream error |
| F7 | 429 / quota exhausted (`x-ratelimit-*` headers) | Serves stale cache; does not retry in a loop |

Decoding validation: after stripping, the decoded `FeedMessage` must have a header with a `gtfs_realtime_version` and a timestamp; otherwise treat it as F4.

### 3.3 Routes, envelope, cache, security

| Area | Cases |
|---|---|
| Envelope | Success = `{ data, source, fetchedAt, stale? }`; error = `{ error: { code, message }, status }` with matching HTTP status |
| Validation | Bad `from`/`to` (not `lat,lon`, out of range) → 400; unknown `:stationCode` → 404 |
| Cache TTLs | plan 60 s, walk 10 min, realtime 15 s, exits/stations/transfers 7 d, alerts 60 s, poi 24 h – asserted by advancing a fake clock against the cache layer |
| Negative caching | Upstream "no result" cached briefly; upstream 5xx not cached as success |
| Stale fallback | Upstream down + cached value → `stale: true` |
| CORS | Preflight `OPTIONS` answers with the configured origin, `GET` only, `Content-Type` |
| Secrets | No response body, header or log line contains `TMB_APP_ID`/`TMB_APP_KEY` values (TMB planner echoes `requestParameters` – the adapter must drop it) |
| Privacy | Request logs contain no full coordinates or query text (see [privacy](./privacy.md)) |
| `/geocode/poi` (implemented, `tests/worker/routes/geocode.test.ts`) | Photon mapping of the recorded answer (stations once, no stop nodes or defibrillators, ≤ 10, distances); 400s (`q` length, `lat` without `lon`, not a number) and `OUT_OF_AREA`; MISS then HIT for the same normalized text and 0.01° bias; negative cache; 502 without a copy, `stale` last-good after 24 h; the 1 req/s slot (≤ 1 s wait, else 503 without a marker); logs without the text or the bias; 30/min rate limit |
| Upstream etiquette | FOSSGIS/Transitous/Photon requests carry the app User-Agent; Worker-side rate limit (≤ 1 req/s for FOSSGIS) enforced (implemented for Valhalla, OSRM and Transitous: `tests/worker/routes/walk-plan-fallback.test.ts` checks the header, the ~1 s wait for a second Valhalla slot and the skip to OSRM when the wait would exceed 2 s; `setup.ts` puts the guard on a virtual clock) |
| `/walk` and the `/plan` fallback (implemented, same file) | Valhalla → OSRM; both fail → 502, both time out → 504; 10 min cache, 24 h last-good served `stale`; validation (5 m – 5 km, `lang`); `WALK_ROUTERS` / `PLAN_PROVIDERS` force a chain with its own cache key; TMB 5xx / no path → Transitous (`source: transitous`); TMB 429 + Transitous down → 503; both down → 502; TMB ok → Transitous never called; logs without coordinates |

---

## 4. HUD tests in the simulator

The simulator (`@evenrealities/evenhub-simulator` ^0.9.5, already pinned in `package.json`) renders the glasses page and exposes an automation API. It has **no GPS, no permissions and no background lifecycle** (see [simulator](../../../docs/simulator.md)), so Routex supplies position and time itself.

### 4.0 Simulator 0.9.5: verified behaviour (smoke test, 2026-12-04)

Measured with `npm run sim:smoke` (`?smoke=1`, `src/dev/smoke.ts` + `tests/hud/scenarios/smoke.ts`). Raw result: `tests/hud/out/smoke/en/verdict.json`.

| Probe | Result |
|---|---|
| Image containers | **Rendered.** `updateImageRawData` with PNG `number[]` returns `success` in ~3 ms; both the 64×64 arrow and the 288×144 minimap are lit. The LZ4 concern does not apply to this simulator build, so S4/S5/S6 screenshots show real images and no shim is needed. |
| Contextual menu | `context_menu` opens an overlay that covers the left ~230 px; `down` + `click` delivers `menuItemClickEvent.itemID` (item 2 selected). |
| Long press | `long_press` / `long_press_release` delivered **no** event to the app right after a menu selection. Never make long press the only path to a feature (already a rule); re-check in the input tests. |
| `textColor` 0–4 | Max alpha 131 / 179 / 197 / 230 / 255. Level 0 is dim but visible. |
| Location | `getAppLocation` **throws** (unknown method). The SDK wrapper must catch it; the simulator always uses the mock. |
| Storage | Browser `localStorage` started empty on the 2026-12-04 smoke launch; `getLocalStorage` returns `''`. **But it can survive a relaunch** (slice 7, 2026-12-05: a journey saved at `SYSTEM_EXIT` by one scenario was found by the next launch), so the HUD runner always adds `reset=1` and every seed is applied after it. Seed state with URL params, never rely on persistence (or its absence) between runs. |
| Lifecycle events | Opening the contextual menu sends `FOREGROUND_ENTER` (event type 4), closing it `FOREGROUND_EXIT` (5). `SYSTEM_EXIT` / `ABNORMAL_EXIT` are never sent (dev `sysExitAfter=` injects one through the app's handler). |
| Exit dialog (slice 9, 2026-12-05) | After `shutDownPageContainer(1)` the simulator shows no dialog and delivers **no** further input (`POST /api/input` `down` produced no `EvenHub event`). The cancelled-dialog trigger (hud-design §13) cannot be exercised here: unit tests + hardware. |
| Console API | `GET /api/console` entries are `{id, level, message, ts}`; Vite's own `debug` lines appear first. |
| Image grey levels (slice 9, 2026-12-05) | A 16-band test image (level 0…15) in the minimap container reads back as alpha 0, 96, 131, 157, 179, 197, 214, 230, 244, then 255 for every level ≥ 9 (the same steep curve as `textColor`). The map palette therefore keeps context at levels 1–3 and the route / markers at 15. 8-bit greyscale PNGs (colour type 0) render. |
| WebView (slice 8, 2026-12-05) | `GET /api/screenshot/webview` returns an RGB PNG of the phone page, 900×1170 (a ~600×780 CSS px viewport at 1.5×). The page's DOM can be driven from page code only (the API has no WebView input), hence `phoneScript=`. A `location.replace()` reload works: the bridge comes back, `createStartUpPageContainer` succeeds again and localStorage survives it (`phone-settings`). `DeviceOrientationEvent` exists without `requestPermission` (no prompt, no events). |

### 4.1 Mock GPS replay (dev only)

`src/location/mock-gps.ts` replaces the SDK location stream when `mockGps` (or `lat`+`lng`) is set; the fake clock, the fixture client and the scenario replay live in `src/dev/`. All of it is reached only through `if (import.meta.env.DEV) await import(...)`, and `scripts/check-bundle.ts` fails the build if the dev sentinel reaches `dist/`. Parameters (implemented in `src/dev/params.ts`):

| Param | Example | Meaning |
|---|---|---|
| `scenario` | `espanya-sagrada` | Load `tests/fixtures/scenarios/<id>.json` (start time, origin, destination, seeds); implies `fixtures=client` |
| `mockGps` | `route` | `route` = walk the active walk leg at 1.4 m/s with seeded ±5 m noise (silent underground); `static`; any other value = replay `tests/fixtures/traces/<id>.json` |
| `speed` | `12` | Fake-clock multiplier (1 = real time, 0 = frozen) |
| `lat`, `lng`, `acc` | `41.3791,2.1402,8` | Static fix instead of a trace |
| `now` | `2026-12-04T08:30:00+01:00` | Fake clock start (default: the scenario start) |
| `fixtures` | `client` | The **client** answers from `tests/fixtures/expected/**` (`src/dev/fixture-client.ts`); the Worker is not involved and has no fixture mode (no `X-Routex-Fixture` header). Implied by `scenario=`; without a scenario it uses the `espanya-sagrada` fixtures. With neither, dev builds call the local Worker through the Vite `/v1` proxy |
| `latency`, `hold`, `fail`, `net` | `fail=plan:UPSTREAM_ERROR` | Fixture client: delay, never answer a route, fail a route, `net=offline` |
| `seedPlaces` | `demo` | Seed Home, Work and the scenario destination (recents) |
| `checkpoint` | `onboard-getoff`, `ON_BOARD` | Replay the scenario through the real engine to that point, freeze the clock, render; logs `checkpoint reached=<id>` |
| `seed` | `7` | Mock GPS noise seed |
| `gpsGap` | `120-180` | Drop fixes between those seconds after the clock start (tunnel / GPS loss) |
| `heading` | `off` | Strip `heading` from fixes to test the north-up fallback |
| `offroute` | `150` | 40 m perpendicular excursion after N metres of the first walk leg, once (slice 5) |
| `offrouteHold` | `200` | Metres the `offroute` excursion stays 40 m off (default 40; `offroute-fail` uses 200 so the back-off gets ≥ 3 attempts) |
| `reverse` | `120` | Turn around after N metres of the first walk leg, once (slice 5) |
| `preferLift` | `1` | Seeds the lift preference (`routex.settings`), also for the `checkpoint` replay (slice 6) |
| `seedJourney` | `onboard-l5` | Writes a saved journey before boot from `tests/fixtures/journeys/<id>.json` (slice 7, §8.1): recipes are replayed through the real engine and saved with the real serializer, the fake clock starts `savedAgoS` later (never ages); `corrupt` stores a raw cut-off value. Logs `seed journey=<id> state= leg= savedAgoS=` |
| `sysExitAfter` | `5` | Real seconds after the first `FOREGROUND_EXIT` host event (the menu closing) at which the dev harness feeds a `SYSTEM_EXIT_EVENT` through the app's own event handler (slice 7; tied to scenario progress, not to boot) |
| `reset` | `1` | Clears `activeJourney`, places, recents and settings before any seed; always added by the HUD runner |

The same set is listed in [architecture §11.1](./architecture.md#111-mock-gps-clock-and-fixtures-locationmock-gpsts-srcdev).

Slice 8 adds (dev only):

| Param | Example | Meaning |
|---|---|---|
| `lang` | `es` | Seeds the language **setting** (the HUD and the phone UI read it); the runner always passes it |
| `geocode` | `fixtures` | Phone search from the recorded ICGC + Photon answers (`tests/fixtures/{icgc,photon}`, `src/dev/fixture-geocode.ts`; default with `fixtures=client` or a scenario); `live` = ICGC direct + the Worker. `fail=icgc:OFFLINE` / `poi:…` / `geocode:…` fail one side or both |
| `phoneRoute` | `licences` | Open that phone screen at launch (`search`, `places`, `route`, `settings`, `licences`) |
| `phoneScript` | `search` | Drive the phone UI through the DOM (`src/dev/phone-script.ts`): `search`, `places`, `settings` (+ `settings-verify` after its reload), `licences`, `tour`; it logs `phone shot=<name>` and holds 1.8 s for each WebView capture |

Slice 9 adds (dev only):

| Param | Example | Meaning |
|---|---|---|
| `tiles` | `fixtures` | Map tiles from `tests/fixtures/tiles` (`src/dev/fixture-tiles.ts`; unrecorded tile = "no tile", never a network call; default with `fixtures=client` or a scenario) or `live` |
| `images` | `fail` | `off` = text-only layouts from the start, no probes; `fail` = image sends fail with `imageException` without reaching the bridge (`src/dev/image-fail.ts`, `dev image fail n=`) |
| `imagesFailN` | `4` | With `images=fail`: only the first N sends fail |
| `imageProbeS` | `6` | First recovery-probe wait (s; default 60, doubles per failed probe) |
| `overviewReturn` | `off` | S5 never auto-returns to S4/S6 (`map-overview`, `map-fallback` hold S5 while walking) |

Slice 11 adds `items=<screen:variant>,…` (with `gallery=1`): the gallery shows only those items, in that order (the README set, `tests/hud/readme-screens.ts`); a one-shot like `gallery` and `item`. It also adds `storeShot=1`: the phone Settings page renders as in a production build (no dev panel, no `Routex server: local dev proxy` line), for the README / store phone screenshots; `npm run screens -- --out` appends it to the phone scenarios (`runScenarios(…, 'storeShot=1')`). One-shot as well.

The same parameters work in the QR sideload through the **Settings dev panel** (dev builds only): it saves them under `routex.devParams` and they apply, under the URL's, at the next launch (`reset`, `smoke`, `gallery`, `phoneScript`, `storeShot` are never taken from storage). The panel has one field per setting-like parameter `parseDevParams` reads (a unit test keeps the list complete) plus an "Other params" field; stored keys without a field of their own show there and survive a save.

### 4.2 Running

```bash
# One command: starts Vite if needed, launches the simulator per scenario and language,
# drives it through the automation API and saves screenshots to tests/hud/out/<id>/<lang>/ (emptied at the start of each run)
npm run test:hud -- --scenario happy-path --lang es,en

# By hand – app (fixtures come from the client, no Worker needed in slice 2)
npm run dev
evenhub-simulator "http://localhost:5173/?scenario=espanya-sagrada&mockGps=route&speed=12&seedPlaces=demo" --automation-port 9898

# Probe
curl http://127.0.0.1:9898/api/ping
curl -o s1.png http://127.0.0.1:9898/api/screenshot/glasses
curl "http://127.0.0.1:9898/api/console?since_id=0"
curl -X POST http://127.0.0.1:9898/api/input -H "Content-Type: application/json" -d '{"action":"click"}'
```

`tests/hud/run-hud.ts` automates this: start processes → wait for `[routex] ready` via `GET /api/console` (input is dropped before the first capture container exists) → run the scenario → kill the simulator (there is no shutdown endpoint). Scenarios key off `[routex] screen=<id>[:variant] gen=<n>`, `frame-complete`, `state=<NAME>` and `checkpoint reached=<id>`.

### 4.3 Scenarios

Assertions use the RGBA framebuffer (lit pixel = alpha > 0; never convert to RGB) and console log lines emitted by the view layer (e.g. `[routex] screen=S4`), not timing.

| Scenario | Steps (`POST /api/input`) | Assert |
|---|---|---|
| **Happy path** (`happy-path`, implemented) | `scenario=espanya-sagrada&mockGps=route&speed=12&seedPlaces=demo`: `click` boot → `down` + `click` Recent → `click` the destination → `click` option 1 → mock GPS walks → `click` on S6, S7, S9, S7 → the ride, exit and final walk run by themselves | Screen order S12 → S1 → S2 → S3 → S4 → S6 → S7 → S8 → S9 → S7 → S8 → S10 → S4 → S11 (variants allowed); a lit screenshot of every new screen; no console errors |
| **Approach tight** (`approach-tight`, slice 4) | `scenario=espanya-sagrada&mockGps=route&speed=6&walkSpeed=0.6&seedPlaces=demo`: start the journey, the slow mock walker reaches S6, then menu → item 3 | S6 shows `Vas justo · tren en Nmin` and `Corre para llegar · tren en Nmin` (P3) as the engine logs `departure=only_just` / `departure=run` (either order); a miss on S6 logs `alert=departure_missed next=hh:mm` (a miss still in WALK logs ` shown=0` and does not count) and shows `Lo pierdes · siguiente hh:mm`; menu item 3 logs `effect=refreshRealtime` and `alert=next_train outcome=retarget` and shows `Siguiente: [L3] hh:mm (Nmin)`. Each wait continues from the entry after the previous match (`waitForLog` returns its index), so nothing logged during a screenshot is skipped |
| **FGC L6** (`fgc-l6`, slice 4) | `scenario=ft3-gracia&checkpoint=AT_STATION`, then `click` | The runtime poller fetches the recorded GTFS-RT snapshot after the checkpoint (`realtime fetch key=1:GR1:L6 … realtime≥1`, not the replayed `arrivals key=` lines): S6 `[L6] → Sarrià` with live minutes, S7 `Próximo` + `FGC · act. hh:mm` |
| **L9 scheduled** (`l9-scheduled`, slice 4) | `scenario=ft5&checkpoint=TRANSFER`, then `click` | The fixture client answers `[]` for L9S exactly like the Worker (`realtime fetch key=3:916:L9S n=0 realtime=0` after the checkpoint), so the production schedule path runs: S9 and S7 show the single scheduled `~` time of the itinerary (no `luego` list); S7 detail reads `Horario programado` |
| **Off-route** (`offroute`, slice 5) | `scenario=espanya-sagrada&mockGps=route&offroute=150&speed=4&latency=1200&seedPlaces=demo`: start the journey; 150 m into the first walk the walker steps 40 m off | S4 shows `Recalculando...` / `Rerouting...` (P4, `route-banner=walk.rerouting`) with the dimmed direct-bearing distance; `walk result leg=0 … reroute=1` applies the new route (`route-banner=none`); the trip reaches S6. From the logs: automatic reroutes (`alert=off_route n= t=<fake ms>`) are ≥ 15 s apart and `state=REROUTING` appears once per reroute |
| **Off-route, failing router** (`offroute-fail`, slice 5) | as `offroute` with `offrouteHold=200&fail=walk:UPSTREAM_ERROR` | `Sin ruta nueva · sigue la flecha` (P4); ≥ 3 attempts, the second ≥ 15 s and the third ≥ 30 s after the previous (back-off, asserted from `alert=off_route t=`); `route-banner=none` (back on route, or at the 300 m approach line while still off: #12 ends the reroute state), then S6 with the entrance guidance, never the direct-bearing arrow |
| **Turn around** (`turn-around`, slice 5) | `…&reverse=120&speed=4&latency=1200` | `Da la vuelta` / `Turn around` (P4) with the U-turn arrow (`alert=turn_around`), then a reroute leads forward again |
| **Walk cards** (`walk-swipe`, slice 5) | `…&speed=1`: on S4 `down` ×3, `up`, `down` ×2 | `card=<n>` logs; a screenshot per card: next maneuver, full instruction, arrival, next train, then the wrap to the first card |
| **S8 get off** (`s8-getoff`, slice 6) | `scenario=espanya-sagrada&checkpoint=onboard-getoff`, then `click` | `screen=onBoard:getOff` (the P1 rebuild: bordered `▼ Bájate en la próxima · cambia a [L5]`, `Clic: ya bajé`, one stop left); the click ("I'm off") → `state=TRANSFER`, `transfer in-station from=L3 to=L5`, S9 |
| **S8 assumed** (`s8-assumed`, slice 6) | `checkpoint=onboard-assumed` (the replayed user never clicks on S7), then menu → item 3 | `boarded=assumed`, `assumed-banner=1`: P5 `¿No subiste? Menú: Siguiente tren` and `¿En el tren? Clic: sí`; item 3 → `alert=next_train outcome=missed`, `state=WAITING`, S7 on the next train |
| **S9 transfer** (`s9-transfer`, slice 6) | `checkpoint=transfer`, then `down` | `transfer in-station from=L3 to=L5 walkMin=<n> hint=1 source=curated next=<n>` and a real-time L5 poll after the checkpoint: S9 with `Cambia a [L5] → Vall d'Hebron`, the next trains and the corridor hint with `~3min a pie`; `card=1` shows the next card |
| **S10 lift** (`s10-lift`, slice 6) | `checkpoint=exit&preferLift=1` | `exit name=Provença kind=elevator lift=1 source=TMB pref=1`: S10 `Sal por: Provença (ascensor)` |
| **FGC exit from OSM** (`fgc-ft3-exit`, slice 6) | `scenario=ft3-gracia&mockGps=route&speed=12`: start the journey, `click` on S6 and S7 | A live FT3 journey on L6: `entrance … source=OSM` at Gràcia (S6), `exit … source=OSM` at Les Tres Torres (S10 `Fuente: © OSM`), then the final walk (S4) reached **by itself**: the mock GPS surfaces at the chosen OSM exit and `surfaced by=fix` (#25) must appear within 15 s, with no click (a click or the 180 s `EXIT_TIMEOUT_S` fails the scenario) |
| **Recorded plans** (`rec-<set>-<state>`, implemented in slice 3) | `scenario=<set>&checkpoint=<STATE>` for the recorded TMB goldens (`espanya-sagrada-rec` READY / WALK / AT_STATION / TRANSFER / EXITING, `ft3` READY, `l8-probe` ON_BOARD); fixture client, no Worker | The engine reaches the state on real planner data and the screen renders lit with real station, exit and line names (ES and EN) |
| **README screens** (`readme-screens`, slice 11; not in `all`) | `gallery=1&items=<ids>` (the list in `tests/hud/readme-screens.ts`), `click` per item, `context_menu` for the menu row | The 34 README rows in order, each lit; writes `readme.json`. `npm run screens -- --lang en,es --out docs/screenshots --flatten` runs it, then `phone-search`, `phone-places` and `phone-settings` with `storeShot=1`, checks every capture in memory (sizes, lit pixels, the row order against `tests/hud/readme-screens.ts`, exactly one capture per phone shot), and only then exports `docs/screenshots/{en,es}/NN-<slug>.png` (576×288, green on black, 8-bit RGB), 4 phone shots and `manifest.json`; `npm run readme:screens` rewrites the README block between `<!-- screens:start -->` / `<!-- screens:end -->` (idempotent) |
| **Gallery** (`gallery`, implemented) | `gallery=1`, `click` per item | Every builder variant plus the engine-produced `<checkpoint>:engine` views (`tests/fixtures/screens/*.json`) render lit; since slice 9 the S4 / S6 minimaps and S5 tiles are real frames from the espanya-sagrada plan and the recorded tiles (`src/dev/gallery-maps.ts`) |
| Boot | — | No console errors; something lit; `screen=S1`; first-run copy on S12 if no Home saved |
| Root exit | `double_click` on S1 | `shutDownPageContainer(1)` called (console). Simulator 0.9.5 delivers no input after it (checked in slice 9), so the cancelled-dialog trigger (`exit-dialog cancelled`, `image channel healthy=false reason=suspect`) is covered by `tests/unit/runtime/overview.test.ts` and hardware only |
| Destinations | `click` "Saved places" → `down`×2 → `click` | S2 → S3 with ≤ 3 options |
| Route options | `down` → `click` | S4 (walk) or S6 depending on start position |
| **Map minimap** (`map-minimap`, slice 9) | `scenario=espanya-sagrada&mockGps=route&speed=4&seedPlaces=demo` (recorded tiles): start the walk, walk ~12 s, reach S6 | Minimap rectangle (288,144 288×144) lit (> 1500 px), full-brightness route / marker pixels (> 150), the marker at its anchor ((432,252) heading-up, (432,216) north-up); S6 frames carry the entrance (`entrance=1`); from the `minimap frame` logs every frame after the first is ≥ 3 s after the previous one with `moved` > 4 / `turned` > 6 / a scene change; ≥ 4 S4 frames |
| **Map still** (`map-still`, slice 9) | `mockGps=static&speed=1`: start the walk and stand still | One north-up frame (● at (432,216)), then no `minimap frame` and no minimap send for 12 s |
| **Map overview** (`map-overview`, slice 9) | as `map-minimap` + `overviewReturn=off`: S4 `click` → S5, `up`, wait, `click` | Zoom 0: four tile sends, the user's tile first (`first=`), the map lit; `up` → `overview zoom=1`, every quadrant lit (z15 streets); a live refresh ≥ 10 s later (`dtMs`) resends exactly the tiles its `changed=` names, fewer than four; `click` → S4 with a fresh minimap |
| **Alerts on S3** (`alerts-s3`, slice 10) | `scenario=espanya-sagrada&mockGps=route&alerts=demo&seedPlaces=demo`: boot → S1 → Recent → the destination | `alerts fetch lines=L1,L2,L3,L5 n=2`, `route-options options flags=1,1,0`: `[!]` on L3 » L5 and L3 » L2, none on L1 » L2; `detail` `[!] L5: …` |
| **Alert banners** (`alerts-demo`, slice 10) | as `alerts-s3` with `speed=6`, option 1 (L3 » L5), then menu → item 4 | `alert=service … demo-l5 … major=1` and `… demo-l3 … major=0`; S4 with the P2 `[!] L5: … · Menú: Recalcular` (`banner=svc:atm-alerts:demo-l5 p=2`), then the P6 `[!] L3: …` (`p=6`), then the P2 `Otra ruta disponible · Menú: Recalcular` when the automatic re-plan answers (`alert=other_route replan=1 shown=1`, `banner=otherRoute p=2`), then the default card with `[!]` in `hdr`; `alertDetail` while walking shows `Detente para leer el detalle`; double-tap → S4 |
| **Alert detail** (`alert-detail`, slice 10) | `checkpoint=platform-l3&alerts=demo`, menu → item 4, `down`, `double_click` | S7 with the P2 banner; `Avisos 1/2` (L5, the full description and `Fuente: ATM · act. hh:mm` on its own last line), `Avisos 2/2` (L3), back on S7 |
| **Re-plan mid-walk** (`replan`, slice 10) | as `alerts-demo`; after `replan status=ready show=0 reason=alert` (the automatic re-plan of the severe L5 alert, 60 fake s after the plan), menu → item 2, `down` ×2, `click` | `route-options replan flags=1,1,0`; `routeOptions:replan` (`Otra ruta a …`); `replan chosen=… lines=L1,L2 state=WALK|AT_STATION`; the journey goes on to S6 and, after the entrance click, S7 on L1 |
| **Re-plan from S7** (`replan-s7`, slice 10) | `checkpoint=platform-l3&alerts=demo`, menu → item 2, `down` ×2, `click` | S7 with the L5 P2 banner; the re-plan list from this station; `replan chosen=…r1 lines=L1,L2 state=WAITING`; S7 on L1 |
| **Map overview auto-return** (`map-overview-return`, slice 9) | as `map-minimap`: S4 `click` → S5, then nothing | `overview auto-return reason=moving|maneuver|alert` with no gesture, `screen=walk` with a fresh (`reason=first`) minimap, lit; S5 opens again at zoom 0 |
| **Map fallback** (`map-fallback`, slice 9) | `…&images=fail&imagesFailN=4&imageProbeS=6&overviewReturn=off` (no `imageHealth=ignore`): start the walk, `click` on S4t, `click` back | `image channel healthy=false` after 3 failed sends → `screen=walk:text` (instr + foot lit), S5t (`overview:text`, leg list lit), back; probe 1 (`waitS=6`) fails → `nextInS=12`, S4t again; probe 2 → `image channel healthy=true`, `screen=walk`, minimap lit; exactly 4 `dev image fail`, no image sends while text-only |
| Off-route | see `offroute` / `offroute-fail` above (mock GPS excursion instead of a trace) | `REROUTING` logged once per reroute; next reroute ≥ 15 s later |
| Approach | trace reaches < 300 m of entrance | S6 with entrance name and arrivals (fixture); "only just" banner with a tight `now` |
| Platform → on board | `click` ("I'm here") | S7 → S8; stops-remaining countdown; "Get off at next stop" at the right fake time |
| Transfer | Diagonal fixture route | S9 with "Change to …" and next trains |
| Exit + arrive | continue trace | S10 exit name → S4 → S11 |
| Contextual menu | `context_menu` → `down`… → `click` on each item | Items 1–5 act as specified; menu still present after any rebuild |
| Back | `double_click` on S3, S5 | Goes back, does not exit |
| Long press | `long_press` + `long_press_release` | Visible feedback per the HUD spec's assigned action. Simulator 0.9.5 delivers no long press (§4.0): S4 "repeat the instruction" is covered by `tests/unit/runtime/reroute.test.ts` |
| **Phone search** (`phone-search`, slice 8) | `scenario=espanya-sagrada&mockGps=route&speed=1&phoneScript=search`: the script types `sagr`, then `sagrada familia`, picks the basilica, waits for the preview and taps "Start on glasses" | Exactly one `search seq= n=` (the partial query was debounced away), ≥ 3 results; `phone cmd=plan ok=1` → `state=READY`, S3 options lit; `phone cmd=choose ok=1` → `state=WALK`, S4 lit; WebView captures `search-empty`, `search`, `route-preview`, `route-active` |
| **Phone places** (`phone-places`, slice 8) | `mockGps=static&geocode=fixtures&phoneScript=places` (nothing seeded): Home, Work and a favourite through the Places picker; then `click`s on the glasses | `phone places home=1 work=1 fav=1`, a `phone cmd=placesChanged ok=1` per write; S1 → Saved places → S2 lists Casa / Trabajo / ★ favourite (Home / Work in EN); WebView `places-empty`, `places` |
| **Phone settings** (`phone-settings`, slice 8) | `seedPlaces=demo&phoneScript=settings`: language switched to the other one, lift and compass switched on, then a reload without `reset` / `lang` | `phone settings lang=<other> lift=1 compass=1`; the HUD logs `lang=<other>` and re-renders S1 in it; `compass=on`; after the reload `ready … lang=<other>` and `phone verify lang=<other> lift=1 compass=1 ui=<other>,1,1`; WebView `settings-before`, `settings`, `settings-reloaded` |
| **Phone licences** (`phone-licences`, slice 8; 10 entries since slice 9 added OpenFreeMap) | `speed=0&seedPlaces=demo&phoneScript=licences` | `phone licences entries=10`; WebView `licences` (top) and `licences-end` (scrolled to the bottom) |
| **Resume on board** (`resume-onboard`, slice 7) | `scenario=espanya-sagrada&seedJourney=onboard-l5&mockGps=route&speed=1&seedPlaces=demo` (saved on the L5 40 s before), then `click` | `journey found state=ON_BOARD`, the boot card (`screen=system:boot`, the 5 s attribution splash), then S12 `screen=system:resuming`; 10 s later (the mock is silent underground) `resume from=ON_BOARD to=ON_BOARD cold=1 fix=0 check=1` and S8 with `Ruta reanudada · comprueba la parada`, `~` values and `¿Próxima correcta? Clic: sí`; the click logs `resume-check=confirmed` and restores `Clic: siguiente parada` |
| **Resume transfer** (`resume-transfer`, slice 7) | `seedJourney=transfer-diagonal` (L3 → L5 at Diagonal, saved 20 s before) | S12 resuming → `resume from=TRANSFER to=TRANSFER … check=0` → S9 with a fresh L5 poll (`realtime fetch key=3:…:L5`) |
| **Resume expired** (`resume-expired`, slice 7) | `seedJourney=expired-4h` (saved 4 h 01 min before), `click` the boot card | `journey discarded reason=expired detail=age ageMin=241`; never `state=PAUSED`; S1 (not first run) with `Ruta terminada` (`home-note=ended`) |
| **Resume corrupt** (`resume-corrupt`, slice 7) | `seedJourney=corrupt`, `click` the boot card | `journey discarded reason=corrupt detail=json` (a log line, no warning or error); S1 without the note |
| **Lifecycle** (`lifecycle`, slice 7) | `seedJourney=transfer-diagonal&sysExitAfter=5`: after the resume, `context_menu` twice (open, close without picking) | `lifecycle hint=foregroundEnter … rearm=0`, `lifecycle hint=foregroundExit saved=1`, `journey saved reason=foregroundExit state=TRANSFER`; no `state=` line and no rebuild (`screen=… gen=` unchanged) across the menu; `dev sysExit armed inS=5` on the menu close, 5 s later `dev inject sysEvent=SYSTEM_EXIT` → `journey saved reason=systemExit`, `lifecycle exit=system saved=1`, `keep-alive=0`, then no more activity |
| Cold restore (other states) | — | `WALK`, `AT_STATION`, `WAITING`, `EXITING` restores and the suspension gap (#28) are unit-tested only (`tests/unit/engine/resume.test.ts`); the simulator has no background lifecycle |
| Offline | Worker stopped mid-route | S12 "no network" banner; navigation continues on cached route |
| Image fallback | see `map-fallback` above | Text-only HUD still usable, probes bring images back |

Also run every scenario once with `lang=es` and once with `lang=en` (or the app setting), and save glasses screenshots per screen as store-screenshot candidates.

Simulator limits to remember: clicks arrive as `sysEvent` (hardware sends `textEvent`/`listEvent`, covered by unit tests); LZ4 images are not decompressed and image timing is not realistic; fonts differ, so text fit is confirmed on hardware.


### 4.4 Final scenario list (v1, 2026-12-05)

The rows above without a scenario id (Boot, Destinations, Route options, Approach, Platform → on board, Transfer, Exit + arrive, Contextual menu, Back, Offline) were the slice-0 plan; their checks run inside `happy-path`, the `checkpoint-*` / `rec-*` scenarios, `alerts-*` and the unit tests. The suite `npm run test:hud -- --scenario all --lang es,en` runs these **44** scenarios (88 runs):

| Group (file) | Scenarios | n |
|---|---|---|
| Shell (`gallery.ts`, `root-exit.ts`, `happy-path.ts`) | `gallery`, `root-exit`, `happy-path` | 3 |
| Checkpoints (`checkpoint.ts`) | `checkpoint-approach`, `checkpoint-onboard-getoff`, `checkpoint-transfer` | 3 |
| Recorded plans (`recorded.ts`) | `rec-espanya-sagrada-rec-{ready,walk,at_station,transfer,exiting}`, `rec-ft3-ready`, `rec-l8-probe-on_board` | 7 |
| Real time (`realtime.ts`) | `approach-tight`, `fgc-l6`, `l9-scheduled` | 3 |
| Walking (`walk-guidance.ts`) | `offroute`, `offroute-fail`, `turn-around`, `walk-swipe` | 4 |
| Stations (`stations.ts`) | `s8-getoff`, `s8-assumed`, `s9-transfer`, `s10-lift`, `fgc-ft3-exit` | 5 |
| Resume (`resume.ts`) | `resume-onboard`, `resume-transfer`, `resume-expired`, `resume-corrupt`, `lifecycle` | 5 |
| Phone (`phone.ts`) | `phone-search`, `phone-places`, `phone-settings`, `phone-licences` | 4 |
| Maps (`maps.ts`) | `map-minimap`, `map-still`, `map-overview`, `map-overview-return`, `map-fallback` | 5 |
| Alerts (`alerts.ts`) | `alerts-s3`, `alerts-demo`, `alert-detail`, `replan`, `replan-s7` | 5 |

Not in `all`: `smoke` (`npm run sim:smoke`) and `readme-screens` (`npm run screens -- --out …`). A full run takes about an hour on a laptop; a run that fails only from machine load (a timeout while the simulator is slow) passes when rerun on its own.

---

## 5. Hardware: QR sideload (`npm run qr`)

Good for: real fonts and text fit, real input on temples and R1 ring, swipe throttle feel, image transfer speed (minimap, overview), brightness of `textColor` levels, readability while walking a few blocks.

Limitations:

| Limitation | Consequence |
|---|---|
| Dev WebView dies when the phone locks or the Even app goes to the background (often blank on resume) | Cannot test locked-phone navigation, resume, or long rides |
| Phone must reach the laptop's dev server and `wrangler dev` (port 3001) over the LAN | Only near the Wi-Fi; outdoor tests would need laptop + phone hotspot and are not representative |
| iOS: `navigator.geolocation` is blocked on LAN dev URLs | Routex uses the SDK location API anyway; whether SDK location works in a sideload without a packaged `location` permission is unverified – use `mockGps` traces when it does not |
| No Android cold start, no beta-equivalent keep-alive | Covered only by beta builds |

Checklist per session: every screen readable at a glance; nothing clipped (longest station names, ES and EN); arrows and glyphs render; minimap redraw not sluggish; every gesture gives visible feedback.

---

## 6. Beta build tests (review checklist)

Field tests and pre-submission checks use a packaged build pointing at a deployed staging Worker (`VITE_WORKER_URL`). Only a beta build validates locked-phone behaviour. The step-by-step version (deploy, pack, upload, promote, then every hardware check with a results log) is [beta-checklist.md](./beta-checklist.md).

```bash
npm run pack                                   # build + evenhub pack (--sdk-ver 0.0.16)
evenhub upload routex.ehpk -m "Field test N"   # evenhub create … the first time
evenhub promote <version> --to beta
```

| Review requirement ([submission](../../../docs/submission.md)) | Routex test | Pass |
|---|---|---|
| Renders in reasonable time when launched from the glasses, phone locked | Lock phone, launch Routex from the glasses menu | S1 (or restored journey) within a few seconds; no black screen, no endless spinner |
| Core flow with glasses/ring input only | Locked phone: S1 → Saved place → S3 → start → walk a block | Works without touching the phone |
| Every gesture has visible feedback | Each gesture on each screen | Visible change or acknowledgement every time |
| Long-running task keeps running | Phone locked **5 min** during an active walk or ride | Distance/countdown keep updating; alerts fire; Open check 6 (location while locked) answered and recorded |
| Responsive after 2 min idle | Leave S7 `platform` idle 2 min | Next input acts immediately; arrivals refreshed |
| Unlock → other app → re-lock doesn't break the session | During WALK | Journey continues |
| First run, no black screen; setup remembered | Fresh install with no Home | S12 first-run copy ("Open Routex on your phone to save Home"); after saving, never asked again |
| Root double-tap = `shutDownPageContainer(1)`; WebView closes; Conversate launches afterwards | On S1 | System exit dialog; another first-party app starts without restarting the glasses |
| Permissions used and covered by privacy policy | Review `app.json` | `location` + `network` only; whitelist = Worker origin, `https://eines.icgc.cat`, `https://geoserveis.icgc.cat`, `https://tiles.openfreemap.org`; covered by [privacy](./privacy.md) |
| Not emergency routing | Listing and in-app copy | No emergency claims |

Platform-specific:

| Test | How | Pass |
|---|---|---|
| Android cold restart | Mid-route (ON_BOARD), open several heavy apps or use developer options "Don't keep activities" / stop the Even app process, then relaunch Routex | Resumes the journey (< 4 h) in the correct state; no duplicate alerts |
| Android cold restart > 4 h | Change the saved timestamp in a debug build, or wait | Journey discarded, S1 shown |
| iOS background | Lock 5 min, Even app backgrounded | WebView keeps running; location re-armed on foreground if it stopped |
| Network loss | Airplane mode 30 s mid-walk | S12 banner; navigation continues; recovers without restart |
| Phone compass after a cold start (check 7) | iOS: enable Settings → Phone compass (allow motion), kill the Even app, relaunch Routex and stand still on S4 | Within ~3 s Settings shows "Re-enable compass"; its tap brings the permission prompt and readings back (minimap heading-up while standing); refusing turns the setting off. Android: readings resume with no prompt |

---

## 7. Barcelona field tests

Run with a beta (or private) build, real GPS, glasses on. Fares and accessible routing are out of scope for v1.

| ID | Route | Expected v1 itinerary | Exercises | Watch for |
|---|---|---|---|---|
| FT1 | Sants Estació → Sagrada Família | L5 direct; alternative L3 → Diagonal → L5 | S3 options (≤ 3), entrance choice at Sants, iMetro arrivals (L5), get-off alert, exit choice at Sagrada Família (several accesses) | Whether the planner ranks L5 direct first |
| FT2 | Plaça Espanya → Park Güell area | L3 Espanya → Lesseps or Vallcarca, then long uphill walk | Long walk turn-by-turn, outdoor stairs/escalators, deliberate wrong turn → reroute, minimap and overview | GPS on steep narrow streets; Valhalla maneuver quality |
| FT3 | Plaça Catalunya → Sarrià | FGC L6 Catalunya → Sarrià | FGC legs, FGC GTFS-RT arrivals, OSM-based entrances/exits (FGC Catalunya entrance differs from TMB's) | Whether the planner returns FGC legs (Open check 1); S-line trains (S1/S2) sharing the trunk – record how they appear and whether v1 should accept them |
| FT4 | Liceu → Avinguda Tibidabo via Diagonal / Provença | L3 Liceu → Diagonal, walk to FGC Provença, FGC L7 → Av. Tibidabo; variant: L5 ↔ L3 change inside Diagonal | S9 transfer guidance, cross-operator transfer, corridor walk without GPS, transfer alert | Transfer time realism; `corresp` data quality |
| FT5 | Sants Estació → Aeroport T1 | L5 → Collblanc, L9 Sud → Aeroport T1 | Missing realtime (L9 not in iMetro per community – Open check 3): scheduled times with clear "scheduled" marker; long underground ride with manual confirm; deep-station transfer | Planner may prefer Rodalies (out of v1): mode filter must keep it metro-only |
| FT6 | Plaça Catalunya → Palau de la Música (walk only) | Walk ~10 min through Ciutat Vella | Pure walking, urban-canyon GPS (high `accuracy` values), off-route hysteresis, arrival radius | False off-route triggers |
| FT7 | Any FT1–FT5 with Android cold restart mid-ride | — | Restore after process death, alert de-duplication | — |
| FT8 (optional) | Short ride on L10 or L11 | — | iMetro coverage probe (Open check 3) | Record raw responses |

### 7.1 What to record

> v1 does not implement the trace recorder, the event-log export or the Worker record mode below (design for later); record results in the [beta checklist](./beta-checklist.md#results-log).

| Item | How | Use |
|---|---|---|
| GPS trace | Dev-only "Record trace" toggle in phone Settings writes every `AppLocation` (`latitude`, `longitude`, `accuracy`, `speed`, `heading`, `timestamp`) to a JSON file the tester exports | Committed to `tests/fixtures/traces/` for replay (§4.1) |
| Raw upstream responses | Staging Worker in "record" mode (dev var) stores planner, iMetro, FGC GTFS-RT, alerts and walk responses for the session | `tests/fixtures/<provider>/` (keys scrubbed) |
| Event log | In-app ring buffer of state transitions, alerts, reroutes, poll requests and image send durations; exported from phone Settings | Compare against acceptance criteria |
| Ground truth | Tester notes (or a click marker) for actual train departure/arrival at each stop and the exit actually used | Tune alert timing and progress estimation |
| HUD photos/screens | Photo through the lens for readability issues; simulator screenshots for the same state | Copy and layout fixes |
| Battery | Phone and glasses battery % at start/end, minutes navigated | Track only; no v1 target yet |
| Answers to open checks | Fill in [data sources](./data-sources.md) open checks 1–7 with date and evidence | Close open checks |

Trace hygiene: start and stop recording at stations or public places, never at home or work, and review a trace before committing it (it is precise location data).

### 7.2 Acceptance criteria (v1)

| Area | Criterion |
|---|---|
| Planning | FT1–FT5 each return ≥ 1 walk + metro itinerary using only v1 lines; ≤ 3 options shown |
| Walking | Every turn announced at ~200 m / 50 m / now; no missed turn on FT2/FT6 attributable to the app |
| Off-route | Deliberate detour detected within ~4–6 s; new route within 15 s; ≤ 1 false off-route per 10 min of walking on FT6 |
| Station approach | S6 appears within 300 m of the entrance with the correct entrance name |
| Live arrivals | Arrivals shown for TMB lines covered by iMetro and for FGC L-lines; uncovered lines (L9 Sud) show scheduled times clearly marked |
| Get-off / transfer alerts | Fired after departing the stop before the alighting stop on ≥ 9 of 10 rides; never after the alighting stop when the user has confirmed progress |
| "Only just" | Banner appears whenever walk ETA + 60 s > departure; next train offered |
| Exit | Suggested exit is the one nearest the onward walk on FT1, FT3, FT4 |
| Resume | FT7 resumes the correct state; no duplicate alerts |
| Locked phone | Beta checklist in §6 passes on one iOS and one Android phone |
| Stability | No crash or black screen in a full FT1–FT6 session; HUD responsive after 2 min idle |
| Rate limits | Worker logs show real-time polling only in S6/S7/S9 and ≤ 1 reroute per 15 s |

---

## 8. Test data fixtures

### 8.1 Layout

```
tests/fixtures/
  tmb/
    planner/       ft1.json ft3.json ft4.json ft5.json espanya-sagrada-rec.json l8-probe.json l12-probe.json
                   nopath.json auth-error.json   (+ <name>.meta.json each; recorded 2026-12-04, slice 3)
    imetro/        sants-l5.json  diagonal-l3-l5.json  no-l9.json   (+ .meta.json; recorded 2026-12-04 21:04, slice 4)
    transit/       accessos-<grup>.json  fisics-<grup>-<acces>.json  corresp-<linia>-<estacio>.json
                   index.meta.json   (one sidecar for all transit files: capturedAt, url without keys)
  fgc/
    gtfs-rt/       tripupdates-clean.pb  tripupdates-php-prefix.pb  tripupdates-prefix-{0,1366,5000}.pb  ods-records.json
                   (+ .meta.json; slice 4)   alerts-sample.pb (+ .meta.json; slice 10: the unmodified 2026-12-05 capture)
    gtfs-static/   (not needed: the Worker tests use the bundled server/data/{stations,fgc-patterns}.json built from the static GTFS)
  osm/             overpass-sample.json (+ .meta.json): the slice 6 build query's answer within 200 m of
                   Gràcia, Les Tres Torres, Almeda and Pl. Catalunya (unmodified excerpt, ODbL), for the
                   pure transform in server/lib/osm-exits.ts
  atm/             alerts-sample.json (+ .meta.json; slice 10: 5 of the 123 entities of the JSON feed, 2026-12-05, text unmodified)
  transitous/      plan-ft1.json  plan-ft3-gracia.json   (+ .meta.json; recorded 2026-12-04, slice 5; echoes scrubbed)
  valhalla/        route-provenca-pedrera.json  route-espanya-hotel.json   (+ .meta.json; slice 5)
  osrm/            route-provenca-pedrera.json  route-espanya-hotel.json   (+ .meta.json; slice 5)
  photon/          search-sagrada-familia.json (+ .meta.json; recorded 2026-12-05, slice 8, unmodified ODbL answer)
  icgc/            autocompletar-sagrada-familia.json (+ .meta.json; recorded 2026-12-05, slice 8, ICGC CC BY 4.0)
                   (both serve the Worker / unit tests and the dev fixture geocoder; cerca / invers not recorded: unused)
  tiles/
    icgc-contextmaps/16/<x>/<y>.pbf     (few tiles around FT routes, for map render tests)
  traces/          ft1-sants-sagrada.json  ft2-espanya-parkguell.json  ft6-catalunya-palau.json  synthetic-detour.json
  journeys/        onboard-l5.json  transfer-diagonal.json  expired-4h.json  corrupt.json   (slice 7 `seedJourney` seeds; recipes
                   `{ scenario, checkpoint, savedAgoS }` replayed through the engine at seed time, so their times are relative and
                   they follow the current schema; `corrupt` = `{ raw }`, a cut-off write stored as is)
  expected/        normalized golden outputs per adapter: plan/<set>.json, stations/TMB-<grup>.{exits,transfers}.json,
                   stations/FGC-<id>.exits.json (slice 6: the bundled OSM extract for the FGC stations of the
                   recorded scenarios, written by tests/worker/lib/osm-exits.test.ts),
                   realtime/metro-<code>.json, realtime/fgc-<stop>.json (slice 4; the dev fixture client serves them
                   while the fake clock is ≤ 10 min from their capture, else synthetic arrivals)
                   walk/<set>.{valhalla,osrm-foot}.json and plan/<set>.transitous.json (slice 5; the dev fixture
                   client serves a recorded walk whose ends are ≤ 30 m from the request)
                   alerts/atm-sample.{es,en}.json (slice 10, ServiceAlert[]); synthetic ones keep "synthetic": true
  scenarios/       fixture-client scenarios: espanya-sagrada (synthetic, the HUD default) + one per recorded set
                   (ft3-gracia: FT3's FGC part, planned at the same moment as the GTFS-RT snapshot; `option` = route picked)
```

### 8.2 Rules

- **Recording (slice 5):** `npm run fixtures:record -- --walk --transitous` records the FOSSGIS routers and Transitous only (no keys; ≥ 1.1 s between calls; `User-Agent: Routex/0.1 fixtures (+https://github.com/x6arnau/routex-even)`) and rebuilds their goldens.
- **Recording:** `npm run fixtures:record` (`scripts/record-fixtures.ts`) calls the TMB Planner and Transit with the real `TMB_APP_ID`/`TMB_APP_KEY` from `.dev.vars` and writes raw responses. It **scrubs** `requestParameters` and `debugOutput`, drops elevation strings (size), redacts any key value and refuses to write a file that still contains one; `tests/unit/fixtures/no-secrets.test.ts` greps `tests/fixtures/` and `server/data/` for the key values and for `app_key=` / `app_id=`. It then regenerates the goldens from the raw files (`-- --goldens-only` to skip recording) with the same code the worker tests use (`tests/worker/golden.ts`).
- **Time:** fixtures store their capture time in a sidecar `<name>.meta.json` (`capturedAt`, `url` without keys, `provider`). Tests use `now` = `capturedAt` so arrivals are in the future.
- **Size:** keep binary fixtures small (GTFS-RT samples < 100 KB, static GTFS subset only for v1 lines); no full GTFS zips or PBF extracts in git.
- **Licences:** fixtures are derived from TMB, FGC (CC BY 4.0), ATM, ICGC (CC BY 4.0) and OSM (ODbL) data; keep source and date in the sidecar, as their terms require citing source and last-update date.
- **Synthetic fixtures** (e.g. `synthetic-detour.json`, PHP-prefix variants) are marked `"synthetic": true` in the sidecar.
- **Refresh:** re-record when an upstream schema change breaks the Worker in staging; review the golden diff by hand.

---

## 9. Open items

- Hardware-only checks (locked phone, location while locked, heading and the compass prompt, LZ4 image rendering and timings, `distanceFilter 0` at stations, keep-alive audio, Android cold restart, the real-GPS underground heuristic, the exit dialog, whitelist enforcement, FGC line inference and L9/L10 alert codes against live data): [beta-checklist.md](./beta-checklist.md), with its results log.
- Field-test tooling in §7.1 (in-app trace recording, event-log export, a staging Worker "record" mode) is not implemented in v1: use a QR session with the inspector, the HUD and notes.
- ~~Final names of readiness/screen log lines and dev URL parameters~~: fixed in the code (§4.1, §4.3; `src/dev/params.ts`).
- ~~How S-line trains on the FGC trunk are handled in v1 (FT3)~~: told apart by the trip-id key and dropped (S-lines are v2), slice 4 ([ADR-010](./decisions.md#adr-010-fgc-line-of-a-gtfs-rt-trip-from-its-static-trip-id-key)).
- ~~TMB fixtures for `accessos`/`fisics`/`corresp` and planner `steps`~~ recorded on 2026-12-04 (slice 3).
