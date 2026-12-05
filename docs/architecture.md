# Routex: architecture

> **Status:** v1.0 — 2026-12-05 (Routex 0.1.0). Implemented as described; validated in the simulator with mocked data and GPS. Hardware-only behaviour is listed in [beta-checklist.md](./beta-checklist.md).

This document describes how Routex is built: the runtime pieces, how they talk to each other, where state lives, and how the Cloudflare Worker sits between the app and the public transit APIs. It is the reference for anyone implementing v1 (walking + metro in Catalunya).

Related documents:

| Document | What it covers |
|---|---|
| [`../README.md`](../README.md) | What Routex is, how to run it |
| [`./api-contract.md`](./api-contract.md) | Normalized types (`Itinerary`, `Leg`, `Maneuver`, `Arrival`, …), Worker routes, envelope and error format. **Source of truth for every type named here** |
| [`./data-sources.md`](./data-sources.md) | Every upstream API with URL, licence and verification status |
| [`./decisions.md`](./decisions.md) | Why each choice was made, with alternatives |
| Monorepo platform docs | [`display`](../../../docs/display.md), [`page-lifecycle`](../../../docs/page-lifecycle.md), [`input-events`](../../../docs/input-events.md), [`contextual-menu`](../../../docs/contextual-menu.md), [`device-apis`](../../../docs/device-apis.md), [`background-lifecycle`](../../../docs/background-lifecycle.md), [`networking`](../../../docs/networking.md), [`simulator`](../../../docs/simulator.md), [`submission`](../../../docs/submission.md) |

Scope reminders:

- **v1 = WALK + METRO.** "Metro" means TMB L1–L5, L9–L11 and FGC L6, L7, L8, L12. Not FGC S-lines (Metro del Vallès), Rodalies, tram or bus.
- **Catalunya only, free public APIs only.**
- Routex is **not an emergency-routing tool** (Even Hub review rule).

---

## 1. System context

```
                                    ┌──────────────────────────────────────────────────────────────┐
┌─────────────────────┐  BLE 5.2    │ Phone: Even Realities App (Flutter) hosting the Routex WebView│
│ G2 glasses          │◀──────────▶│                                                                │
│ - text/list/image   │  containers │  ┌───────────────┐   ┌─────────────────────────────────────┐  │
│   containers        │  + input    │  │ Phone UI      │   │ Glasses runtime (plain TS)          │  │
│ - temple touchpads, │  events     │  │ React +       │   │  glasses-main.ts  (bootstrap/runner)│  │
│   R1 ring           │             │  │ even-toolkit  │──▶│  glasses/  HUD screens + session    │  │
│ - no app code, no   │             │  │ (search,      │   │  engine/   journey state machine    │  │
│   GPS, no compass   │             │  │  places, …)   │   │  map/      tile fetch + renderer    │  │
└─────────────────────┘             │  └──────┬────────┘   │  location/ SDK location + mock GPS  │  │
                                    │         │ store/     └───────┬──────────────┬──────────────┘  │
                                    │         └───────▶ localStorage + IndexedDB │                 │
                                    │                            │                │                 │
                                    │        EvenAppBridge (SDK 0.0.16): display, input, location   │
                                    └────────────────────────────┼────────────────┼─────────────────┘
                                                                 │ HTTPS          │ HTTPS (direct, CORS *)
                                                                 ▼                ▼
                                  ┌─────────────────────────────────────┐  ┌────────────────────────────┐
                                  │ Routex Worker (Cloudflare + Hono)   │  │ ICGC geocoder              │
                                  │ routex-api.<sub>.workers.dev        │  │  eines.icgc.cat            │
                                  │ - holds TMB_APP_ID / TMB_APP_KEY    │  │ ICGC ContextMaps tiles     │
                                  │ - normalizes to shared/types.ts     │  │  geoserveis.icgc.cat       │
                                  │ - caches, rate-limits, sanitizes    │  │ OpenFreeMap tiles (fallback│
                                  └──┬──────┬──────┬──────┬──────┬──────┘  │  tiles.openfreemap.org     │
                                     │      │      │      │      │         └────────────────────────────┘
                                     ▼      ▼      ▼      ▼      ▼
                                   TMB    FGC    ATM   Transitous  Valhalla (FOSSGIS) / OSRM foot
                                 planner  GTFS-RT GTFS-RT (fallback  Photon (POIs)
                                 iMetro   (ODS)  alerts  planner)
                                 transit
```

- **All app logic runs in the phone WebView.** The glasses only render containers and send input events.
- **Two outbound paths:**
  1. Everything that needs a key, has no usable CORS, has a strict quota, or benefits from shared caching goes through the **Routex Worker**.
  2. The ICGC geocoder and map tiles (no key, CORS `*`, high request volume per user) are called **directly** from the WebView.
- `app.json` `network.whitelist` at implementation time: the Worker origin (e.g. `https://routex-api.<sub>.workers.dev`), `https://eines.icgc.cat`, `https://geoserveis.icgc.cat`, `https://tiles.openfreemap.org`. Plus the `location` permission. All four origins are in `app.json` since slice 9 (the Worker one is still the `REPLACE_ME` placeholder until deploy).

---

## 2. Layers and responsibilities

| Layer | Folder | Runs | Depends on | Responsibility |
|---|---|---|---|---|
| Phone UI | `src/main.tsx`, `src/App.tsx`, `src/phone/` | WebView, React mounted | `store/`, `data/`, `i18n/` | Destination search, saved places, route preview, settings, licences. Optional during a journey |
| Glasses HUD | `src/glasses-main.ts`, `src/glasses/`, `src/runtime/` | WebView, no React | SDK, `engine/`, `map/`, `store/`, `location/`, `i18n/` | `glasses-main.ts` bootstraps the bridge; `runtime/` runs the journey loop (ticker, effect runner, render loop); `glasses/` turns state into containers and maps input |
| Navigation engine | `src/engine/` | Anywhere (pure TS) | `shared/types.ts` only | Journey state machine, progress, off-route, heading choice, alerts, timing. **No SDK, DOM, `fetch` or storage imports**, so it is unit-testable under Node |
| Map renderer | `src/map/` (+ `src/runtime/map-frames.ts`) | WebView | `engine/` (route geometry, progress), IndexedDB | Fetch and cache vector tiles, rasterise minimap/overview in 16 grey levels (software raster, no canvas), encode greyscale PNG bytes |
| Data providers | `src/data/` | WebView | `shared/types.ts`, `fetch` | Typed provider interfaces, Worker client, direct ICGC geocoder client |
| Store | `src/store/` | WebView | `localStorage` | Typed persistence: active journey, places, recents, settings, tile-cache metadata |
| Location | `src/location/` | WebView | SDK | Location stream (SDK), dev mock/replay |
| i18n | `src/i18n/` | Anywhere | — | ES and EN strings for the HUD and phone UI |
| Shared types | `shared/` | Client and Worker | — | Normalized wire types (see [api-contract](./api-contract.md)) |
| Worker | `server/` | Cloudflare | Hono, `shared/types.ts` | Proxy, normalization, caching, rate limiting, secrets |

### 2.1 Phone UI (React + even-toolkit) — implemented in slice 8

`App.tsx` is an even-toolkit `AppShell` with a header (glasses-link dot) and a bottom tab bar (Search, Places, Route, Settings; Licences opens from Settings). Screens are routed with `react-router` 7 (`HashRouter`, already a dependency): the packaged app loads `index.html` from the Even app's local package, where no server rewrites deep links, so the route lives in the URL fragment. The phone copy is `src/i18n/phone.ts` (ES/EN, separate from the HUD tables so the HUD glyph rules do not apply to it); the language follows the setting, else the phone.

| Screen | File | Purpose |
|---|---|---|
| Search | `src/phone/search.tsx` | Destination search: ICGC autocomplete (direct) + Worker POIs (Photon), merged (`src/data/geocode.ts`): ≥ 3 characters, 300 ms debounce, stale answers dropped, the first source shown as soon as it answers, complete answers cached for the session, Retry on error, a notice when one source failed. Picking a result plans the route on the glasses and opens Route; "Save" stores it as Home, Work or a favourite. `?save=home\|work\|favourite` makes it the Places picker. With an empty box it lists your places |
| Places | `src/phone/places.tsx` | Home, Work, up to 8 favourites; last 10 recents (set / change through the picker, remove, clear). These are what S1/S2 show on the glasses |
| RoutePreview | `src/phone/route-preview.tsx` | Mirrors the glasses: PLANNING (Cancel), READY with ≤ 3 itineraries (lines, walk, changes, times, service alerts, source credit) and "Start on glasses", the active journey with "End route" (confirmed), planning errors with Retry |
| Settings | `src/phone/settings.tsx` | Language (Phone / Español / English), lift preference, phone compass opt-in (asks the iOS motion permission in the tap); Licences link; dev-only panel (`src/dev/dev-panel.tsx`) mirroring the dev URL params. Minimap on/off and keep-awake are not settings in v1 (keep-alive runs during a journey, runtime/lifecycle.ts; the minimap is always on since slice 9; the S4 `walk.noMinimap` layout is ready for a future setting) |
| Licences | `src/phone/licences.tsx` (+ `licences-data.ts`) | MIT, attributions per NOTICE provider (TMB + update date, FGC CC BY 4.0 + date, ATM, ICGC geocoder and ContextMaps, OpenStreetMap ODbL, FOSSGIS Valhalla/OSRM, Transitous, Photon), coverage limits, not-for-emergencies |

The phone UI never talks to the SDK directly. It writes the shared store (`store/app-store.ts`: places, recents, settings) and sends commands on the in-page **phone bus** (`store/phone-bus.ts`): `plan` (a Place), `choose` (an itinerary id), `cancel`, `end`, `placesChanged`, `settingsChanged`. On the glasses side `runtime/phone-link.ts` hands them to `RoutexApp.handlePhone`, which uses the HUD's own engine events (`destinationSelected` through the same fresh-fix / gpsWait path as S2, `routeChosen` with the stored prefs, `back`, menu 5), re-reads places, switches the HUD language and starts or stops the compass listener. After every engine step the runtime publishes a small snapshot (state, destination, READY options with their source and fetch time, error, service alerts, search bias rounded to 3 decimals, and `compassBlocked` when an iOS compass stays silent after a restart); the bus drops unchanged snapshots, so the phone re-renders on changes, not ticks. The glasses must keep working with only glasses/ring input after the phone locks (review rule), so nothing on the journey path depends on React being mounted: with no phone UI the bus simply has no listeners.

### 2.2 Glasses HUD (plain TypeScript)

- `glasses-main.ts` only bootstraps: waits for the bridge, builds the clock, location source, providers, storage and `HudSession`, and starts `runtime/app.ts`. The **runtime loop** lives in `src/runtime/`: `app.ts` (engine + HUD UI state, input → engine events, alerts → banners), `ticker.ts` (one engine `tick` per clock second), `runner.ts` (executes engine effects: fetches, polls, location arm/disarm, persistence), `location-mode.ts` and `render-loop.ts` (coalesced renders).
- `glasses/view.ts` builds the HUD view state from the journey state plus HUD-local UI state (list cursor, overview open, banners).
- `glasses/screens/*.ts` contain one pure `render(view) → HudRenderState` per screen ID.
- `glasses/session.ts` (`HudSession`) is the only module that calls display APIs.

### 2.3 Engine (pure TS)

- Signature: `step(state, event) → { state, effects, view, alerts }`; every event carries `now` ([navigation engine §1.1](./navigation-engine.md#11-what-the-engine-is)). The engine never reads `Date.now()`, so tests and mock GPS can drive a fake clock.
- Effects: `fetchWalk`, `fetchPlan`, `fetchStationData`, `startRealtime`, `stopRealtime`, `pollAlerts`, `setLocationMode`, `persist`, `redrawMinimap` ([engine §1.3](./navigation-engine.md#13-outputs)). `redrawMinimap` stays declared but unused: since slice 9 the runtime decides map redraws at compose time (`runtime/map-frames.ts`, thresholds in §6.5), so the engine stays free of rendering cadence. They are plain data; `src/runtime/runner.ts` executes them and feeds results back as engine events stamped with the injected clock (`src/runtime/clock.ts`; dev: `src/dev/fake-clock.ts`).

### 2.4 Map renderer

Turns vector tiles + route geometry + user position into images:

- **Minimap:** heading-up, 288×144, bottom-right of S4.
- **Overview:** north-up, a 2×2 grid of 288×124 images below the header row (576×248 canvas, S5).
- **Turn arrow:** 13 pre-rendered 64×64 sprites (S4, S6).

It runs only when a screen needs an image, and always behind the image queue (section 6.4).

**Pipeline (implemented in slice 9).**

```
JourneyState ──▶ runtime/map-frames.ts ──▶ map/minimap.ts / map/overview.ts ──▶ map/render.ts ──▶ PNG number[] ──▶ view.minimap / view.tiles ──▶ HudSession image lane
                 (scene from the state,      (scene → viewport, tiles needed,     (GreyRaster: 16 levels,
                  redraw policy, logs)         redraw thresholds, tile diff)        capsule lines, 8-bit grey PNG)
                        │
                        └──▶ map/tiles.ts TileLoader ──▶ IndexedDB LRU ──▶ ICGC (z16) ─┬─▶ OpenFreeMap (z ≤ 14) on ICGC errors
                                                                                      └─▶ (dev) tests/fixtures/tiles
```

- `RoutexApp.compose` calls `MapFrames.fill(view, state, zoom)` when the frame is not text-only. `fill` never waits: it returns the newest finished frame (`null` until the first one) and, when the redraw policy says so, starts one background draw (tiles → raster → PNG) that asks the render loop for an urgent frame when done (past the 1 s text throttle; frames come at most every 3 s). One minimap and one overview draw at a time.
- The scene comes from the engine state: the snapped position on route (the smoothed fix when off route or rerouting), the active heading (`heading-up` / north-up), the current walk leg's geometry from the progress point on (passed route not drawn), the next maneuver point, the S6 entrance (`entrancePoint`), and the frozen flag (GPS lost). The overview takes every remaining leg.
- Map code depends on the engine (geometry helpers), never the reverse; logs carry counts and reasons only, never coordinates or tile x/y.

### 2.5 Data providers, store, location, i18n

These are described in sections 4, 7 and 3. i18n is a typed key map (`en.ts` is the key source; `es.ts` must satisfy `typeof en`). Station and street names are never translated (official, usually Catalan, form).

---

## 3. Source layout (canonical; v1 implemented)

File names follow the monorepo rule (kebab-case TypeScript files). Files marked *(proposed)* are not in the brief's canonical tree; add them only if the module grows.

```
apps/routex/
├── app.json                      manifest: `location` + `network` (Worker origin placeholder until deploy, ICGC geocoder, ICGC + OpenFreeMap tiles)
├── LICENSE, NOTICE               MIT; data sources and their licences
├── wrangler.toml                 Worker config: main = server/index.ts, nodejs_compat, observability, [vars]
├── .dev.vars.example             TMB_APP_ID / TMB_APP_KEY placeholders (real .dev.vars is gitignored)
├── .env.example                  VITE_WORKER_URL for non-dev builds (dev always uses the /v1 proxy)
├── .env.prod.example             VITE_WORKER_URL of the deployed Worker, used by build:prod / pack (birdie pattern)
├── shared/
│   ├── types.ts                  normalized wire types shared by client and Worker (see api-contract.md)
│   ├── polyline.ts               polyline6 codec
│   ├── geo.ts                    haversine, bearings, Catalunya bbox
│   ├── lines.ts                  line-name normalization, V1 allow-list helpers, summary chain
│   ├── maneuvers.ts              OTP steps → Maneuver, navigation-engine §5.2 normalization, §5.5 derived turns (Douglas–Peucker + bearings)
│   └── photon.ts                 Photon GeoJSON → Place[] (filters, same-name dedupe), shared by the Worker route and the dev fixture geocoder
├── src/
│   ├── main.tsx                  React entry: phone geocoder (ICGC + Worker POIs), DEV phone hooks, HashRouter + App; side-effect-imports ./glasses-main
│   ├── App.tsx                   AppShell, header, tab bar and routes of the phone screens
│   ├── app.css                   Tailwind + even-toolkit theme tokens (@theme), contrast overrides
│   ├── phone/
│   │   ├── context.tsx           PhoneProvider: shared store, phone bus snapshot (useSyncExternalStore), settings, language
│   │   ├── ui.tsx                shared bits: focusable h1, live status, labelled switch, kind / line badges
│   │   ├── search.tsx            destination search (ICGC + POIs, debounce, stale drop), plan on pick, save, Places picker
│   │   ├── places.tsx            Home/Work/favourites (≤8) and recents (≤10) management
│   │   ├── route-preview.tsx     PLANNING / READY options (≤3, alerts, credit) / active journey; Start → phone bus `choose`
│   │   ├── settings.tsx          language, lift preference, compass opt-in; dev panel (dev builds only)
│   │   ├── licences.tsx          MIT + data attributions (licences-data.ts: entries, data dates)
│   │   └── licences-data.ts      provider credits (data-sources wording), DATA_DATES
│   ├── glasses-main.ts           bootstrap only: bridge wait, dependencies (clock, location, providers, store, session), DEV-gated dev harness
│   ├── runtime/
│   │   ├── app.ts                RoutexApp: engine state + HUD UI state, input → engine events, alerts → banners, render requests
│   │   ├── clock.ts              Clock interface; production = Date.now (allowlisted), monotonic real time for throttles
│   │   ├── ticker.ts             setInterval(250 ms) → one engine tick per clock second (catch-up ≤ 600), suspension gap
│   │   ├── runner.ts             effect runner: providers → engine events; alerts poll (pollers.ts AlertsPoller, lines follow the state) on engine ticks; persist → journey store; rearmLocation
│   │   ├── lifecycle.ts          FOREGROUND_* hints, SYSTEM_EXIT / ABNORMAL_EXIT, 10 s location watchdog, even-toolkit keep-alive while a journey exists (§8)
│   │   ├── pollers.ts            real-time polls derived from the engine state on every tick (S6/S7/S9 every 20/15 s, on board 60 s), one in flight per key
│   │   ├── location-mode.ts      engine location mode (off/oneShot/high/station/medium) → LocationSource; rearm(); mock context from state (PAUSED: the resumed state's)
│   │   ├── render-loop.ts        coalescing single-flight renders: screen change now, text ≤ 1/s
│   │   └── phone-link.ts         phone bus ↔ RoutexApp: commands → handlePhone, journey snapshot out, language + compass from the settings
│   ├── glasses/
│   │   ├── types.ts              ScreenId, per-screen view models (HudScreenView), HudRenderState, layout/menu descriptors
│   │   ├── utils.ts              pretext measuring, UTF-8 byte limits, alignRow/alignThree/centerLine, wrap, street abbreviations
│   │   ├── layouts.ts            container ID registry + page families (hud-design §6, §9, §13)
│   │   ├── page.ts               HudRenderState → SDK class instances; page signature (what forces a rebuild)
│   │   ├── banners.ts            P1–P7 banner queue with dwell rules (hud-design §11)
│   │   ├── log.ts                `[routex] …` readiness/screen logs (never coordinates)
│   │   ├── view.ts               journey state + UI state → HudViewState; picks the screen
│   │   ├── session.ts            HudSession: create once, rebuild on layout change, upgrade changed text, image queue
│   │   ├── menu.ts               contextual menu (1 Overview, 2 Reroute, 3 Next train, 4 Alerts, 5 End route)
│   │   ├── input.ts              SDK events → HudCommand (click/undefined, double, scroll, long press, menu), swipe throttle
│   │   └── screens/
│   │       ├── index.ts          renderScreen(view) dispatch; catalog.ts gathers every builder's VARIANTS (gallery, tests)
│   │       ├── common.ts, walk-family.ts, transit.ts, demo.ts  shared builder helpers, example data for VARIANTS
│   │       ├── home.ts           S1 home (root page)
│   │       ├── destinations.ts   S2 destination list
│   │       ├── route-options.ts  S3 route options
│   │       ├── walk.ts           S4 walking navigation (+ minimap image)
│   │       ├── overview.ts       S5 overview map (2×2 images + header)
│   │       ├── approach.ts       S6 approaching station
│   │       ├── platform.ts       S7 platform / waiting
│   │       ├── on-board.ts       S8 on board
│   │       ├── transfer.ts       S9 transfer
│   │       ├── exit.ts           S10 exit station
│   │       ├── arrived.ts        S11 arrived
│   │       └── system.ts         S12 system states and banners
│   ├── engine/                   pure TS (a unit test greps it for Date/fetch/storage/DOM/SDK)
│   │   ├── types.ts              JourneyState, EngineEvent, Effect, EngineAlert, Fix
│   │   ├── geo.ts                local projection, haversine, bearings, polyline6 geometry, segment projection
│   │   ├── journey.ts            journey state machine (reducer + effects), state → screen, entrance/exit selection, PAUSED + §18.3 reconciliation
│   │   ├── resume.ts             saved-journey format (v2), validation, staleness (shared by the store and the `restore` event)
│   │   ├── progress.ts           fix acceptance, §3.2 Kalman-lite smoothing, monotonic snapping, turn-around, pace, maneuver stages
│   │   ├── offroute.ts           off-route detection (accuracy-aware threshold, hold + return hysteresis, suppression zones), reroute rate limit / back-off
│   │   ├── heading.ts            heading source priority (GPS course → phone compass → north-up), 3 s switch hold, circular EMA; no IMU head-up
│   │   ├── alerts.ts             maneuver, get-off/transfer and service alerts; dedupe; priorities
│   │   ├── timing.ts             departure targeting, "only just / run", on-board dead-reckoning, ETAs
│   │   └── config.ts             tunables (navigation engine §19)
│   ├── map/
│   │   ├── mercator.ts           Web Mercator world pixels (256-px tiles, z16 base), tile ranges
│   │   ├── tiles.ts              MVT layer filter (transportation only), decode (@mapbox/vector-tile + pbf), road classes, LRU index, IndexedDB / memory stores, http fetcher (ICGC URL, OpenFreeMap TileJSON), TileLoader (ICGC z≤16 → OpenFreeMap z≤14 fallback; back-off counted on network answers only, for both sources; raw fetches shared by prefetch and loads; TileJSON under the 8 s fetch timeout, one request shared; the store may be a promise so the IndexedDB open never delays the boot)
│   │   ├── render.ts             GreyRaster software rasteriser (16 levels, capsule lines, dashes, polygons, 7-px font), 8-bit grey PNG encoder (fflate), street palettes, markers
│   │   ├── quantize.ts           BT.601 greyscale, clamp to 16 levels (no dithering), PNG bytes from a canvas (arrow sprites)
│   │   ├── arrows.ts             13 pre-rendered 64×64 maneuver arrow sprites + text-glyph fallback
│   │   ├── minimap.ts            288×144 frame (heading-up / north-up), scene key, redraw thresholds, adaptive interval
│   │   └── overview.ts           576×248 north-up frame (3 zooms, pinned viewport) split into 4 tiles of 288×124, credit, changed-tile diff
│   ├── data/
│   │   ├── providers.ts          provider interfaces (section 4), Providers bag, ProviderError, unavailable placeholder
│   │   ├── worker-client.ts      Worker HTTP client: ISO time from the injected clock, timeouts, one retry, supersede, ApiError → ProviderError; `poi` (/geocode/poi, bias rounded 0.01° and dropped outside the bbox, no retry)
│   │   ├── geocode-icgc.ts       ICGC autocompletar / invers, direct from the WebView (focus rounded to 3 decimals); merge + ranking + 50 m dedupe
│   │   ├── data-dates.ts         DATA_DATES (TMB / FGC / OSM data dates) for the HUD boot card and the Licences screen
│   │   └── geocode.ts            phone geocoder (ICGC + POIs in parallel, first answer shown at once, session cache) and GeocodeSearch (≥ 3 chars, 300 ms debounce, abort, stale drop)
│   ├── store/
│   │   ├── storage.ts            typed localStorage wrapper, key registry, schema versions, safe writes
│   │   ├── journey-store.ts      active journey: load (corrupt / expired → discarded), eager debounced saves, synchronous flush, clear (slice 7)
│   │   ├── places.ts             saved places and recents (+ the phone CRUD: Home/Work slots, favourites ≤ 8, recents)
│   │   ├── settings.ts           user settings: language, preferLift (engine prefs at routeChosen), compass opt-in
│   │   ├── app-store.ts          the page's one Store (phone UI and glasses runtime share it)
│   │   └── phone-bus.ts          in-page phone ↔ glasses bus: commands, journey snapshot (React- and SDK-free)
│   ├── location/
│   │   ├── types.ts              LocationSource {start, stop, once, onFix, pump?}, LocationContext
│   │   ├── location.ts           SDK getAppLocation / startAppLocationUpdates wrapper: try/catch + own timeout per call
│   │   ├── mock-gps.ts           dev only (DEV_SENTINEL): static / trace / route modes, pull-based from the ticker (§11.1)
│   │   └── compass.ts            phone compass (F17 opt-in): permission in the user's tap, DeviceOrientation → heading, throttled
│   ├── dev/                      dev-only (DEV_SENTINEL; reached via `if (import.meta.env.DEV) await import(...)`)
│   │   ├── harness.ts            reads the dev params, returns the runtime overrides (clock, mock GPS, fixture providers, checkpoint)
│   │   ├── params.ts, smoke.ts, gallery.ts
│   │   ├── gallery-maps.ts       real map frames for the gallery (espanya-sagrada plan + recorded tiles)
│   │   ├── fixture-tiles.ts      `tiles=fixtures`: TileFetcher over tests/fixtures/tiles (import.meta.glob `?url`)
│   │   ├── image-fail.ts         `images=fail`: bridge wrapper whose image sends fail (first `imagesFailN`)
│   │   ├── fake-clock.ts         start (now / scenario) + speed; 0 freezes; never patches Date or timers
│   │   ├── prng.ts               stateless seeded noise (mock GPS, synthetic data)
│   │   ├── seed.ts               seedPlaces=demo
│   │   ├── seed-journey.ts       seedJourney=<id>: tests/fixtures/journeys recipes replayed and saved before boot (slice 7)
│   │   ├── fixture-client.ts     providers from tests/fixtures/** (lazy import.meta.glob, no fetch); latency/hold/fail/net=offline; /walk: recorded route, else a synthetic rejoin of the planned leg, else a straight line (`derived`)
│   │   ├── synth-arrivals.ts     synthetic arrivals: boarding train at leg.start, then every 4 min; L9/L10 scheduled
│   │   │                         (fixture-client.ts serves a recorded expected/realtime answer instead while the clock is ≤ 10 min from its capture)
│   │   ├── scenario-runner.ts    replays a scenario through the real engine to a checkpoint (in-app `checkpoint=`, gallery snapshots)
│   │   ├── param-store.ts        dev panel params (`routex.devParams`) merged under the URL's
│   │   ├── phone-dev.ts          phone dev hooks before React mounts: fixture geocoder, `phoneRoute=`, `phoneScript=`
│   │   ├── fixture-geocode.ts    phone search from tests/fixtures/{icgc,photon} with the production mappers
│   │   ├── phone-script.ts       scripted phone-UI runs for the HUD scenarios (`phone shot=` protocol)
│   │   └── dev-panel.tsx         Settings dev panel (React, lazy, dev builds only)
│   └── i18n/
│       ├── en.ts                 English strings (key source)
│       ├── es.ts                 Spanish strings (typed Record<MessageKey, string>)
│       ├── index.ts              t(), Msg (key + typed params), resolveLang
│       ├── format.ts             distance, duration, Madrid clock, countdown, `~`, cardinals, line badges
│       └── phone.ts              phone UI copy (ES/EN, own key set; phone glyphs allowed), pt()
├── server/                       (tsconfig.json: ES2022 + @cloudflare/workers-types)
│   ├── index.ts                  Hono app: /v1 routes, request log + CORS middleware, 404 + error envelopes
│   ├── types.ts                  Env bindings, Hono context
│   ├── data/
│   │   ├── stations.json         station index (TMB Transit + FGC GTFS), built by scripts/data/*
│   │   ├── fgc-patterns.json     FGC ordered stop sequences per route (all lines) + trip-id key table, built by scripts/data/build-fgc-index.ts
│   │   ├── transfers.json        curated interchanges (hand-edited)
│   │   └── osm-exits.json        FGC station entrances from OpenStreetMap (ODbL), ONE Overpass query at build time by scripts/data/build-osm-exits.ts (slice 6)
│   ├── routes/
│   │   ├── plan.ts               GET /plan
│   │   ├── walk.ts               GET /walk
│   │   ├── realtime.ts           GET /realtime/metro/:stationCode, GET /realtime/fgc/:stopId
│   │   ├── stations.ts           GET /stations/:stationId/exits, GET /stations/:stationId/transfers
│   │   ├── alerts.ts             GET /alerts
│   │   └── geocode.ts            GET /geocode/poi (slice 8: validation, 24 h cache keyed by normalized text + 0.01° bias)
│   ├── providers/
│   │   ├── tmb-planner.ts        TMB planner (OTP-style) → Itinerary[]
│   │   ├── transitous.ts         Transitous /api/v6/plan fallback → Itinerary[] (stops → TMB/FGC StationIds, v1 lines only)
│   │   ├── valhalla.ts           Valhalla pedestrian → WalkRoute (primary)
│   │   ├── osrm-foot.ts          OSRM foot → WalkRoute (backup)
│   │   ├── tmb-imetro.ts         TMB iMetro → Arrival[]
│   │   ├── tmb-transit.ts        TMB transit: accessos, fisics, corresp → StationExit[], TransferInfo[]
│   │   ├── fgc-gtfsrt.ts         FGC GTFS-RT trip updates → compact snapshot (inferred lines, headsigns) → Arrival[]
│   │   ├── fgc-alerts.ts         FGC GTFS-RT alerts snapshot (5 min) → language-neutral FeedAlert[] (slice 10)
│   │   ├── fgc-exits.ts          FGC exits from the bundled OSM extract (server/data/osm-exits.json; no network at runtime)
│   │   ├── atm-alerts.ts         ATM / T-mobilitat alerts (JSON feed): TMB_1.<code>.<n> → L<n> (slice 10)
│   │   └── photon.ts             Photon POI search (1 req/s slot, ≤ 1 s wait, 4 s timeout, User-Agent; mapper in shared/photon.ts)
│   └── lib/
│       ├── cache.ts              memory LRU + Cache API + optional KV tiers, hashed keys, TTL table, negative cache, last-good copies, 30 s error marker
│       ├── cors.ts               CORS headers (+ Expose-Headers)
│       ├── middleware.ts         request log, CORS, OPTIONS 204, per-route rate limit
│       ├── rate-limit.ts         per-IP sliding window (in-isolate in v1)
│       ├── upstream.ts           fetch with timeout + User-Agent, typed UpstreamError, TMB auth
│       ├── upstream-guard.ts     ≤ 1 request/s per upstream host (FOSSGIS Valhalla / OSRM, Transitous); a wait > 2 s skips to the next provider
│       ├── validate.ts           lat,lon / bbox / ISO time / station id validation
│       ├── errors.ts, envelope.ts, log.ts
│       ├── station-index.ts, data.ts   station index types and the bundled JSON
│       ├── itineraries.ts        itinerary ids, ranking, entrance/exit attachment
│       ├── transfers.ts          curated table expansion and merge
│       ├── osm-exits.ts          OSM extract: Overpass query, pure transform (names, lifts, wheelchair), file format → StationExit[]
│       ├── gtfs-rt.ts            hand-written GTFS-RT protobuf reader + PHP-prefix sanitizer + fixture trimming
│       ├── snapshot.ts           shared FGC ODS snapshots: URL resolution, single fetch in flight, quota guard, last-good
│       ├── fgc-lines.ts          FGC line inference (stop-sequence patterns, end anchoring, trip-id key, D6 rule)
│       └── arrivals.ts           real-time post-processing (≥ now − 30 s, ≤ 3 per line+headsign, ≤ 12, sorted)
├── scripts/
│   ├── check-bundle.ts, check-prod-bundle.ts, check-app-json.ts   build guards (dev code / secrets / local Worker URL in dist; manifest rules, Worker placeholder, workers.dev cache warning)
│   ├── deploy-worker.ts          `deploy:worker`: required-secret check (names only), then `wrangler deploy --var BUILD:<version>+<sha>`
│   ├── readme-screens.ts         `readme:screens`: README screens table from docs/screenshots/manifest.json
│   ├── make-icon.ts, make-synthetic-journey.ts   public/icon.png; the synthetic espanya-sagrada fixtures
│   ├── record-tiles.ts           records the map tile fixtures (tests/fixtures/tiles: ICGC z15/z16 around the HUD scenario walks + one OpenFreeMap z14 tile; transportation layer only; prunes unwanted tiles)
│   ├── record-fixtures.ts        records TMB responses (scrubbed) and regenerates goldens + fixture scenarios; `--realtime` records iMetro, the FGC feed and the `rt` plan sets; `--walk` / `--transitous` record the FOSSGIS routers and Transitous (≥ 1.1 s apart, Routex User-Agent, no keys)
│   ├── data/                     build-tmb-stations.ts, build-fgc-index.ts, fgc-coverage.ts (manual live probe of FGC line coverage), build-osm-exits.ts (one Overpass query → osm-exits.json)
│   └── lib/                      dev-vars.ts (reads .dev.vars, redacts), scrub.ts
├── tests/                        unit/ (engine, HUD, client), phone/ (phone UI, jsdom), worker/ (adapters, routes, cache; recorded fixtures), hud/ (simulator runner, scenarios, screens.ts + readme-screens.ts), fixtures/
└── docs/                         design docs, beta-checklist.md, screenshots/{en,es}/ + manifest.json (README set)
```

Notes:

- The root `tsconfig.json` covers `src`, `shared`, `scripts` and the unit/HUD tests; `server/tsconfig.json` covers `server`, `shared` and `tests/worker` with `@cloudflare/workers-types` (`npm run typecheck` runs both).
- `.dev.vars`, `.env`, `.env.prod`, `.wrangler/` and `.cache/` are gitignored.
- The provider interfaces live in `src/data/providers.ts`. They import only `shared/types.ts`, so the Worker adapters can `import type` them. Moving them to `shared/providers.ts` later is a pure rename.

---

## 4. Provider interfaces

All types (`LatLon`, `Place`, `Itinerary`, `Leg`, `WalkRoute`, `Maneuver`, `Arrival`, `StationExit`, `TransferInfo`, `ServiceAlert`) and the response envelope are defined in [api-contract.md](./api-contract.md) and implemented in `shared/types.ts`. `ApiEnvelope<T>` below is that envelope: `{ data, source, fetchedAt, stale? }`.

The same interfaces have two kinds of implementation:

- **Client side** (`src/data/`): call the Worker (or ICGC directly) and unwrap the envelope.
- **Worker side** (`server/providers/`): call the upstream API and normalize.

The Worker can also chain several implementations behind one interface (for example TMB planner → Transitous fallback).

```ts
// src/data/providers.ts
import type {
  ApiEnvelope, LatLon, Place, Itinerary, WalkRoute, Arrival,
  StationExit, TransferInfo, ServiceAlert,
} from '../../shared/types';

export interface RequestOptions {
  signal?: AbortSignal;   // superseded requests are aborted (e.g. a newer reroute)
  timeoutMs?: number;
}

// ---------- Routing: transit itineraries (walk + metro in v1) ----------
export interface PlanRequest {
  from: LatLon;
  to: LatLon;
  time: number;           // epoch ms from the injected clock; sent as ISO 8601, the Worker converts to Europe/Madrid
  arriveBy: boolean;      // false in v1 UI; kept for later
}
export interface RoutingProvider {
  /** Up to 3 itineraries, best first. Empty array = no route (not an error). */
  plan(req: PlanRequest, opts?: RequestOptions): Promise<ApiEnvelope<Itinerary[]>>;
}

// ---------- Walking: geometry + turn-by-turn maneuvers ----------
export interface WalkProvider {
  walk(from: LatLon, to: LatLon, opts?: RequestOptions): Promise<ApiEnvelope<WalkRoute>>;
}

// ---------- Real-time departures ----------
/** Client-side helper type: which real-time source a station uses. */
export type StationRef =
  | { agency: 'TMB'; stationCode: string }   // → GET /realtime/metro/:stationCode (iMetro)
  | { agency: 'FGC'; stopId: string };        // → GET /realtime/fgc/:stopId (GTFS-RT)

export interface RealtimeProvider {
  /** Next departures at a station. `Arrival.realtime === false` means scheduled only. */
  arrivals(station: StationRef, opts?: RequestOptions): Promise<ApiEnvelope<Arrival[]>>;
}

// ---------- Static station data ----------
export interface StationProvider {
  exits(stationId: string, opts?: RequestOptions): Promise<ApiEnvelope<StationExit[]>>;
  transfers(stationId: string, opts?: RequestOptions): Promise<ApiEnvelope<TransferInfo[]>>;
}

// ---------- Geocoding ----------
export interface GeocodeQuery {
  text: string;
  focus?: LatLon;         // rounded before it leaves the device: ICGC 3 decimals (~100 m), Photon / Worker 0.01° (~1 km)
  limit?: number;         // ICGC `size` ≤ 40; UI uses 5
}
export interface GeocodeProvider {
  /** Merged ICGC (addresses, toponyms, stations) + Worker POIs (Photon), deduplicated within ~50 m. */
  search(q: GeocodeQuery, opts?: RequestOptions): Promise<Place[]>;
  /** ICGC `invers`; null if nothing nearby. */
  reverse(at: LatLon, opts?: RequestOptions): Promise<Place | null>;
}

// ---------- Service alerts ----------
export interface AlertsProvider {
  /** Active or upcoming disruptions for the given line names (e.g. ['L1', 'L6']). */
  alerts(lines: string[], opts?: RequestOptions): Promise<ApiEnvelope<ServiceAlert[]>>;
}
```

| Interface | Client implementation | Worker implementation(s) | Worker route |
|---|---|---|---|
| `RoutingProvider` | `worker-client.ts` | `tmb-planner.ts` → fallback `transitous.ts` | `GET /plan` |
| `WalkProvider` | `worker-client.ts` | `valhalla.ts` → fallback `osrm-foot.ts` | `GET /walk` |
| `RealtimeProvider` | `worker-client.ts` | `tmb-imetro.ts`, `fgc-gtfsrt.ts` | `GET /realtime/metro/:stationCode`, `GET /realtime/fgc/:stopId` |
| `StationProvider` | `worker-client.ts` | `tmb-transit.ts`, `fgc-exits.ts` | `GET /stations/:stationId/exits`, `/transfers` |
| `GeocodeProvider` | `geocode.ts` (`createGeocoder`: `geocode-icgc.ts` direct + `worker-client.ts` `poi`, merged) | `photon.ts` (mapper in `shared/photon.ts`) | `GET /geocode/poi` |
| `AlertsProvider` | `worker-client.ts` | `fgc-alerts.ts` (FGC alerts snapshot) + `atm-alerts.ts`, normalized by `server/lib/alerts.ts` | `GET /alerts` |

---

## 5. Runtime data flows

### 5.1 Journey state machine (reference)

The state machine is implemented in `engine/journey.ts`. The canonical state machine is [navigation engine §2.2](./navigation-engine.md#22-diagram); this is a summary.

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
    PAUSED --> IDLE : journey stale or ended
    ARRIVED --> IDLE : confirm / back / 5 min
    note right of PAUSED
      Also entered from any active state on a
      suspension gap; returns to the reconciled state.
      Menu "End route" (5) goes from any active state to IDLE.
      A mid-journey re-plan is the replan sub-state
      of the active state (no state change, #11).
    end note
```

State → screen: WALK→S4, AT_STATION→S6, WAITING→S7, ON_BOARD→S8, TRANSFER→S9, EXITING→S10, ARRIVED→S11.

- IDLE shows S1 or S2.
- PLANNING shows the S3 loading card (`Buscando rutas...`); READY shows S3.
- REROUTING keeps S4 with the `Recalculando...` banner.
- PAUSED after a cold start shows the S12 `resuming` card; after a suspension gap it keeps the current screen and shows the `Ruta reanudada` banner.
- S5 (overview) is a HUD overlay toggled from S4 (click or menu item 1). It is not an engine state.

### 5.2 Planning a route

```mermaid
sequenceDiagram
  autonumber
  participant P as Phone UI (Search)
  participant G as Geocode (ICGC direct)
  participant WC as worker-client
  participant W as Worker
  participant T as TMB planner
  participant X as Transitous
  participant R as Runtime (glasses-main)
  P->>G: autocompletar(text, focus 3 decimals) [debounce 300 ms, seq#, previous aborted]
  P->>WC: GET /geocode/poi?q&lat&lon (0.01°, parallel)
  WC->>W: (Photon, cached 24 h)
  G-->>P: Place[] (drop if seq# stale)
  W-->>P: Place[]
  P->>R: phoneBus.send({type: 'plan', place}) → RoutexApp.handlePhone
  R->>R: engine IDLE→PLANNING, HUD S3 loading
  R->>WC: GET /plan?from&to&time&arriveBy=false
  WC->>W: cache miss
  W->>T: planner/plan (app_id/app_key, Europe/Madrid date/time)
  alt TMB ok and has metro itineraries
    T-->>W: OTP-style plan
  else TMB error / no metro itinerary / missing FGC legs
    W->>X: /api/v6/plan transitModes=SUBWAY, directModes=WALK
    X-->>W: itineraries (filter agency TMB|FGC, trim to 3)
  end
  W->>W: normalize → Itinerary[], keep only v1 metro lines,<br/>attach leg.entrance / leg.exit from cached exits
  W-->>R: { data: Itinerary[], source, fetchedAt }
  R->>R: planResult → READY (S3 / phone RoutePreview); user picks → routeChosen
  R->>WC: GET /walk for each WALK leg (sequential), /stations/:id/transfers, /alerts?lines=
  R->>R: persist routex.activeJourney, arm location (High), → WALK (or AT_STATION if ≤ 300 m)
```

Key points:

- **Line filter (v1).** The Worker drops itineraries that contain any non-WALK, non-metro leg (bus, rail, tram, funicular). Allowed lines: TMB L1–L5, L9–L11 (including their N/S branches) and FGC L6, L7, L8, L12. *Assumption:* the exact `route` short names (for example `L9N`/`L9S`) come from the upstream and must be checked with real responses (Open check 1).
- **Planner choice.** TMB planner is primary. Transitous is the fallback only: it is limited to open-source, non-commercial use and treats more than 720 `/plan` per 24 h as heavy use. The Worker logs every fallback call so usage is visible.
- **Walking maneuvers are fetched lazily, not inside `/plan`.**
  - Valhalla/OSRM on FOSSGIS allow about 1 req/s. Enriching 3 itineraries × 2 walk legs inside `/plan` would take several seconds.
  - If TMB WALK legs carry OTP `steps` (Open check 1), the Worker maps them to `Maneuver[]` and the client skips `/walk` for that leg.
  - Otherwise the client calls `/walk` once per walk leg **after the itinerary is chosen**, one at a time. All results are stored in the active journey, so the egress walk is available even with no signal underground.
- **Entrance and exit choice.** When exits for the boarding/alighting stations are in cache, the Worker sets:
  - `leg.entrance`: the entrance closest (straight line) to the start of the preceding walk leg;
  - `leg.exit`: the exit closest to the end of the following walk leg.

  The first walk leg then routes to `entrance.location`, not to the station centroid. *Assumption:* a straight-line heuristic is good enough for v1; how well TMB `accessos` match planner station IDs is Open check 2.
- **Prefetch on READY:** transfer info for each transfer station, alerts for all lines in the itinerary, and map tiles along the walk legs (ICGC only; section 7.3; implemented when the journey enters WALK, see 7.3).

### 5.3 Walking update tick

Location: `startAppLocationUpdates({ accuracy: High, intervalMs: 1000, distanceFilter: 5 })` (`distanceFilter: 0` in `AT_STATION`, section 8.1). Each fix and each 1 s timer tick feed the engine.

```mermaid
sequenceDiagram
  autonumber
  participant L as location.ts (SDK / mock)
  participant R as Runtime
  participant E as engine (pure)
  participant V as view + screens
  participant S as HudSession
  participant M as map/minimap
  L->>R: AppLocation {lat, lon, accuracy?, speed?, heading?, timestamp?}
  R->>E: step(state, {type:'fix', now, fix})
  E->>E: progress.snap → distanceAlong, remaining, current maneuver
  E->>E: offroute.check (dist > max(25 m, accuracy) for ≥ 4 s)
  E->>E: heading.pick (GPS course if speed ≥ 1 m/s → compass → north-up)
  E->>E: alerts: maneuver announce at 200 m / 50 m / now, approach < 300 m?
  E-->>R: {state, effects:[persist?, startRealtime?, fetchWalk?], view, alerts}
  R->>V: requestRender()
  V->>S: HudRenderState (text: header, instruction, distance/ETA)
  S->>S: textContainerUpgrade for changed containers only (~1 s cadence)
  alt moved > 4 px or heading Δ > 6° (or a scene change), and ≥ 3 s since last frame
    R->>M: MapFrames.fill → background draw (tiles, raster, PNG)
    M-->>R: frame ready → requestRender()
    R->>S: HudRenderState with the new minimap bytes (latest frame per container wins)
  end
```

- **Text** changes about every second. It always uses `textContainerUpgrade` (~83 ms, flicker-free).
- **Minimap** redraws at most once per ~3 s while walking, and only past the 4 px / 6° thresholds. A 288×144 send costs about 185 ms plus the SDK's 100 ms hold (community measurement on SDK 0.0.13).
- **Persist** is throttled while walking: progress at most every 10 s. Every state transition is persisted immediately.
- **Arrival:** within 20 m of the destination (or of the leg target), go to the next state.

### 5.4 Approaching a station and real-time polling

```mermaid
sequenceDiagram
  autonumber
  participant E as engine
  participant R as Runtime
  participant WC as worker-client
  participant W as Worker
  participant U as TMB iMetro / FGC GTFS-RT
  E-->>R: WALK→AT_STATION (remaining to entrance < 300 m), effect startRealtime(stationRef)
  loop every 15–20 s while state ∈ {AT_STATION, WAITING, TRANSFER}
    R->>WC: GET /realtime/metro/:stationCode or /realtime/fgc/:stopId
    WC->>W: (Worker cache 15 s)
    W->>U: iMetro estacions?estacions=… / FGC feed snapshot
    W-->>R: Arrival[] (realtime true/false, stale?)
    R->>E: step(state, {type:'arrivals', now, key, arrivals})
    E->>E: pick the train in the planned direction (headsign),<br/>"only just" if walkETA + 60 s > departure → banner + offer next train
  end
  E-->>R: AT_STATION→WAITING (at entrance, or click "I'm in the station")
  E-->>R: WAITING→ON_BOARD (departure time passed, or click), effect stopRealtime
```

- **Polling follows the journey state, not the screen:** it runs in `AT_STATION`, `WAITING` and `TRANSFER` (the states behind S6, S7 and S9), plus the sparse on-board poll of the next station, every 60 s (§5.5). It also runs while S1 (double tap: the journey keeps running) or the S5 overview is shown over one of those states, because the engine needs it there too: in `WAITING` the poll follows the locked train's delays and detects its departure (#18), and in `AT_STATION` / `TRANSFER` it keeps the §14 status and the retarget current for when the user comes back. It stops in every other state, on journey end and while PAUSED. Implemented (slice 4) in `src/runtime/pollers.ts`: on every tick the wanted polls are derived from the engine state (`desiredPolls`), so a poll can never outlive its state; the engine's `startRealtime` / `refreshRealtime` effects only make a poll due at once (a new poll is due on creation, one already in flight is left alone, so a start sends one request). One request in flight per key; an answer for a key that is no longer wanted is dropped; the envelope's `stale` flag goes to the engine. Two user-initiated refreshes: long press on S6 / S7 / S9 (`refreshRealtime` of the station shown) and menu item 3 on S4 / S10 (`fetchRealtimeOnce`: one fetch of the upcoming metro leg's boarding station outside the poll set; its answer repeats the "next train" banner with live times).
- **FGC polls the whole station** (`/realtime/fgc/GR`, not the planned platform `GR1`): GTFS-RT platform numbers need not match the planner's, and the line + headsign filter picks the direction anyway.
- **Fallback when there is no live data** (L9/L10: iMetro lists them with no trains, Verified; FGC trips the Worker cannot attribute to a line): show the scheduled departure from the itinerary, labelled as scheduled. `Arrival.realtime === false` drives the label.
- **"Next train" (menu item 3)** forces an immediate poll and advances the selected departure by one.

### 5.5 On-board progress underground

GPS is unreliable or absent in tunnels. Progress comes from time plus user confirmation:

1. On entering ON_BOARD, `timing.ts` sets a **delay offset**: `realtimeDeparture − scheduledDeparture` when a matching real-time arrival was seen in S7, otherwise 0.
2. The expected current stop is the last intermediate stop whose `scheduledTime + offset ≤ now`. This drives "next stop", "N stops remaining" and the `━━━○──` progress bar (S8). *Assumption:* `Leg.intermediateStops` carries per-stop scheduled times (shape defined in [api-contract.md](./api-contract.md)).
3. **Click on S8 = "I'm here / next stop".** It re-anchors the offset to `now − scheduledTime(confirmed stop)`. The user's confirmation always wins over the estimate.
4. **Get-off alert** fires when the train departs the stop before the alighting stop (estimated or confirmed). Alerts only work while Routex is open; the platform has no push notifications.
5. A usable fix (good accuracy, near a station on the line, for example on surface sections) snaps progress to that station.
6. ON_BOARD → TRANSFER or EXITING when the expected arrival at the alighting stop passes, or on confirmation. Location stays armed at Medium accuracy with a 5 s interval underground, so the runtime notices when the user is back outside.

### 5.6 Transfer and exit

- **TRANSFER (S9):** shows the `TransferInfo` fetched on READY (corridor guidance) and polls real time for the next line. It moves to WAITING after the corridor time elapses or on click.
- **EXITING (S10):** shows `leg.exit` ("Exit via: Provença (lift)"). It moves to WALK (egress) on a fix with accuracy ≤ `EXIT_FIX_ACCURACY_M` (30 m) within `EXIT_RADIUS_M` (80 m) of the exit or the walk leg, on click, or after `EXIT_TIMEOUT_S` (180 s) ([navigation engine §19](./navigation-engine.md#19-tunables)). If the user comes up at a different exit, normal off-route handling reroutes them (section 5.7).

### 5.7 Reroute

```mermaid
sequenceDiagram
  autonumber
  participant E as engine
  participant R as Runtime
  participant WC as worker-client
  participant W as Worker (Valhalla → OSRM)
  E-->>R: WALK→REROUTING (off-route ≥ 4 s) — only if ≥ 15 s since last reroute<br/>(fetchWalk requestId, from = smoothed position)
  R->>WC: GET /walk?from=current&to=leg target (entrance or destination)&lang [abort previous]
  WC->>W: Valhalla pedestrian (≤ 1 req/s upstream) → OSRM foot on failure
  W-->>R: WalkRoute (source valhalla | osrm-foot)
  R->>E: step(state, {type:'walkResult', now, requestId, legIndex, route, source})
  E->>E: replace geometry + steps (enter_station at an entrance), re-time the leg,<br/>reset snapping / stages / off-route; the next ticks re-run the §14 departure check
  E-->>R: REROUTING→WALK, persist
  Note over R,E: /plan is called again only from menu item 2 (Reroute),<br/>when the planned line is disrupted (alert), or when no train fits.
```

- **Network failure** during a reroute (or no answer in `REROUTE_TIMEOUT_S`, 8 s): stay on the old route, show the P4 banner `Sin ruta nueva · sigue la flecha` with the direct-bearing arrow, and retry with back-off 15 → 30 → 60 s ([engine §8.2](./navigation-engine.md#82-reroute-walk-only)). Guidance keeps working off the stored geometry; a late answer is dropped by its request id.
- **Back on route before the answer** (automatic reroutes only): the engine returns to `WALK` on the old leg and drops the pending request (testing O5).
- **Implemented in slice 5:** `src/engine/{offroute,heading}.ts`, the reroute transitions in `journey.ts`, the P4 banners in `src/runtime/app.ts` (`route-banner=<key>` log), `/v1/walk` in `server/routes/walk.ts`.
- **Menu item 2:** on S4 a walk reroute (`/walk`); on S6–S10, or while a P2 'Recalcular' banner shows, a re-plan (`/plan`) shown as the S3 re-plan list ([HUD §10](./hud-design.md#10-contextual-menu)).
- Metro is high-frequency, so "missed the planned train" normally means "take the next one". A full replan is only needed for disruptions.

---

## 6. HUD rendering model

```
JourneyState (engine) ──┐
HUD UI state ───────────┼─▶ view.ts ─▶ HudViewState ─▶ screens/<id>.ts ─▶ HudRenderState ─▶ HudSession ─▶ bridge
settings / i18n ────────┘   (pure)      {screen, …}      render() (pure)   {layout, text,       (create | rebuild |
                                                                            images, menu}         upgrade | image queue)
```

### 6.1 States

| Stage | Type | Pure? | Contents |
|---|---|---|---|
| View state | `HudViewState` | yes | `screen: ScreenId` (S1…S12), journey snapshot, UI state (list cursor, overview open, active banner, image channel healthy), `now`, language |
| Render state | `HudRenderState` | yes | `layout` (`key`, text descriptors, image descriptors), `textContents` by container name, `images` (per image container: encoded PNG bytes or `null` = nothing to send yet; slice 9 kept encoded frames: `runtime/map-frames.ts` draws in the background and the newest finished frame rides in the view), `imagePriority?` (containers sent first: the S5 tile under the user), `menu?` (items for the contextual menu) |
| Session | `HudSession` | no | What is currently on the glasses: page created?, active layout key, last text per container, menu signature, image generation |

This extends the scaffold's existing `HudViewState → toHudRenderState → HudSession.render` split. `HudRenderState` gains `images` and `menu`.

### 6.2 Session rules

| Situation | Bridge call | Notes |
|---|---|---|
| First render after boot | `createStartUpPageContainer` (exactly once) | Text-only layout (S12 loading or S1). Image data can't be sent during create, so image screens come later via rebuild. If create fails because a page already exists (hot reload), fall back to `rebuildPageContainer` (the scaffold already does this) |
| `layout.key` changed | `rebuildPageContainer` with `menuObject` re-sent | ~165 ms, flickers. Clears text cache and image generation; all images re-queued. **Every rebuild re-sends the menu** when the screen has one, otherwise the menu is cleared |
| Same layout, text changed | `textContainerUpgrade` per changed container | ~83 ms each; exact `containerID` + `containerName`; ≤ 2000 chars. Optional `textColor` 0–4 for emphasis |
| Same layout, image changed | image queue | See 6.4 |
| Screen with a list (S1, S2, S3) | rebuild | Lists can't be updated in place; ≤ 20 items × ≤ 63 UTF-8 bytes |

Constraints enforced in `screens/*` and `utils.ts`:

- ≤ 4 image + ≤ 8 text/list containers per page.
- Exactly one container with `isEventCapture: 1`.
- Text ≤ 999 UTF-8 bytes on create/rebuild and ≤ 1999 on upgrade (`truncateBytes` in `utils.ts`; simulator 0.9.5 counts bytes).
- Widths measured with `@evenrealities/pretext` (27 px line height, no alignment, so padding is done with spaces).
- Glyphs only from the supported set; no emoji.

### 6.3 Render scheduling

- `requestRender()` is **coalescing and single-flight**. If a render is in progress, the runtime marks the view dirty and renders the latest state once more when the current one finishes. Renders never overlap, and stale frames are skipped.
- Text cadence is about 1 s (clock, distance, countdowns). Real-time and engine events trigger extra renders through the same path.

### 6.4 Image queue (serialized)

`HudSession` owns one bridge scheduler with two lanes:

1. **Layout/text lane** (priority): create, rebuild, text upgrades.
2. **Image lane:** `updateImageRawData`, **one call in flight at a time, always awaited**.

*Design choice:* bridge calls are not interleaved. The docs forbid concurrent image sends but say nothing about text calls during an image send, so v1 serializes everything. Relax this after hardware measurements.

Image lane behaviour:

- **Coalescing:** one pending entry per image container. A newer frame replaces the queued one.
- **Latest frame:** an entry holds the newest encoded frame for its container (FNV-1a dedupe against the last frame sent). The map frames are drawn off the render path (`runtime/map-frames.ts`), so the queue still only ever holds finished PNG bytes.
- **Generation check:** entries carry the layout generation. Entries from a previous layout are dropped after a rebuild.
- **Order:** `arrow` → `minimap`; overview: the tile containing the user first (`HudRenderState.imagePriority`), then the others in layout order. Overview tiles go changed-only: the session's FNV dedupe skips unchanged bytes, and `map/overview.ts` pins the viewport so a live refresh only changes the tiles where the marker was and is (the `overview frame … changed=` log names them).
- **Result handling:** `ImageRawDataUpdateResult` other than success (or a send slower than 3 s) counts as a failure. Health lives in `glasses/image-health.ts` (one `ImageHealth` shared by the session, which records results, and the runtime, which reads it): after 3 consecutive failures `imageChannelHealthy = false` and S4/S6 rebuild into **S4t** (no image containers; arrow as a text glyph in `instr`), S5 into **S5t** (text leg list). Recovery: after 60 s (checked in `RoutexApp` compose; a one-shot timer wakes the render loop when the probe falls due, none while it is due but not allowed, so a blocked probe never polls) rebuild with images; the first send (the `arrow`) is the probe; on failure double the wait up to 10 min ([HUD §13](./hud-design.md#13-text-only-fallback-mode)). Probes only on S4/S6 with no P1–P4 banner up. While unhealthy, straggler results are ignored (only a probe restores images); a probe that gets no result within 15 s (page changed) times out without doubling. The *Minimap off* setting is different: it removes only `minimap`. A known host bug can break the image channel after the exit dialog is cancelled, so the text fallback is mandatory: any gesture after `shutDownPageContainer(1)` means the dialog was cancelled, and `ImageHealth.suspect()` makes the channel text-only until a probe (due at once) succeeds (unit-tested in `tests/unit/runtime/overview.test.ts`; simulator 0.9.5 delivers no input event after `shutDownPageContainer(1)`, so it cannot exercise this; the dialog, the host bug and the recovery probe are a hardware check). Global cap: at most 30 `updateImageRawData` calls in any 60 s (`HudSession`, sliding window); held frames wait in the queue (latest wins) and never block texts or rebuilds.
- **Logs:** `image container=<name> ok=<0|1> ms=<n>` per send; `image channel healthy=<bool>`, `image probe inS=`, `image probe start waitS=`, `image probe ok`, `image probe failed nextInS=`, `image probe timeout`.
- **Success means "accepted", not "lit".** No UI logic assumes the frame is visible.

### 6.5 Images: format and cost

| Image | Container(s) | Frame | Redraw policy | Approx. cost |
|---|---|---|---|---|
| Minimap (S4) | 1 × 288×144, bottom-right | Heading-up, z16 (~1.79 m/px → ~516×258 m), streets as thin lines, route dotted, user ▲ | first frame on page entry; then moved > 4 px or heading Δ > 6° (or a scene change: route, heading mode, frozen marker, entrance, next maneuver), and ≥ 3 s since the last frame (6 s / 10 s when the median send is > 600 ms / > 1.5 s); never when stationary; GPS lost → one hollow-marker frame | ~185 ms + 100 ms hold |
| Overview (S5) | 4 × 288×124 (2×2, y 40–288) | North-up, fit remaining route (zoom 0) or z15 / z16 around the user, destination ◎ | On open and on a zoom / route change; then ≤ 1 refresh per 10 s while moving (none when the median send is > 1.5 s), only changed tiles sent | ~800 ms full refresh |
| Arrow (S4, S6) | 1 × 64×64 at (16,214) | pre-rendered PNG sprite | on maneuver type/direction change, ≤ 6/min | ~112 ms |

- **Pixel pipeline (maps, slice 9):** `map/render.ts` rasterises straight into 16 grey levels on black (capsule lines, dashes, scanline polygons, a 7-px bitmap font for `N`, `M` and the credit), **no anti-aliasing and no dithering**, then encodes an 8-bit greyscale PNG (sample = level × 17, zlib via `fflate`) → `number[]`. *Deviation from the canvas plan:* the output is byte-identical in every WebView and in Node, so tests hash it, and no canvas anti-aliasing noise reaches the host's 4-bit conversion. The arrow sprites keep the canvas path (`quantize.ts`: BT.601 → 16 levels → `canvas.toBlob` PNG).
- **Brightness:** simulator 0.9.5 maps image levels 1–8 to alpha 96 / 131 / 157 / 179 / 197 / 214 / 230 / 244 and every level ≥ 9 to 255 ([testing §4.0](./testing.md#40-simulator-095-verified-behaviour-smoke-test-2026-12-04)), so context sits at levels 1–3 (streets and the heading cone; the overview credit at 4) and what matters at 15 (route, markers). Real glasses brightness is a hardware check.
- Frames are always exactly the container size (raw buffers of the wrong size return `imageSizeInvalid`).
- The S5 header is a normal text row (y 4–39) above the tiles; nothing overlaps map pixels ([HUD S5](./hud-design.md#s5-overview-overview-map)).

### 6.6 Input

`glasses/input.ts` normalizes `textEvent` / `listEvent` / `sysEvent` and `menuItemClickEvent` into `HudCommand`s:

| Raw event | Command | Notes |
|---|---|---|
| `CLICK_EVENT` or `eventType === undefined` | `PRIMARY` | Primary action / toggle overview / "I'm here" (per screen) |
| `DOUBLE_CLICK_EVENT` | `BACK` | On the root page (S1) the runtime calls `shutDownPageContainer(1)` (review rule) |
| `SCROLL_TOP_EVENT` / `SCROLL_BOTTOM_EVENT` | `PREV` / `NEXT` | Throttled to one per ~300 ms |
| `LONG_PRESS_EVENT` / `LONG_PRESS_RELEASE_EVENT` (on `sysEvent`) | `LONG_PRESS` | Reserved; the screen spec assigns its meaning |
| `menuItemClickEvent.itemID` 1–5 | `MENU_OVERVIEW`, `MENU_REROUTE`, `MENU_NEXT_TRAIN`, `MENU_ALERTS`, `MENU_END_ROUTE` | Arrives regardless of the capturing container |
| `FOREGROUND_ENTER/EXIT`, `SYSTEM_EXIT`, `ABNORMAL_EXIT` | lifecycle hooks | Section 8 |

Every command produces visible feedback within one render (review rule).

---

## 7. Persistence

### 7.1 localStorage keys

All values are JSON with a schema version field (`v`). `store/storage.ts` is the only module that touches `localStorage`. Writes are wrapped in try/catch so a quota error cannot crash the runtime.

| Key | Owner | Contents | Written | Size budget |
|---|---|---|---|---|
| `routex.activeJourney` | `journey-store.ts` | `v` (2), `startedAt`, `savedAt`, `journey`: the engine state minus transient fields (chosen `Itinerary` with polyline6 geometry and replaced walk legs, state + leg index, walk progress, ride anchor and δ, target, chosen entrance/exit, station data, alert dedupe, last fixes; [navigation engine §18.1](./navigation-engine.md#181-what-is-persisted)) | Every meaningful change, debounced 500 ms; walking progress at most every 10 s; synchronously on `FOREGROUND_EXIT` and `SYSTEM_EXIT` / `ABNORMAL_EXIT` | < 300 KB (a real journey is ~10–20 KB) |
| `routex.places` | `places.ts` | Home, Work, up to 8 favourites (`Place` + label) | On change | small |
| `routex.recents` | `places.ts` | Last 10 destinations (most recent first, deduplicated within ~50 m) | When a journey starts | small |
| `routex.settings` | `settings.ts` | `language` (`auto` \| `es` \| `en`), `compass` opt-in (F17), `preferLift` (slice 6, read at routeChosen); unknown fields kept | On change (phone Settings) | small |
| `routex.devParams` | `dev/param-store.ts` (dev builds only) | `query`: dev URL params saved by the Settings dev panel, merged under the page URL's at launch (QR sideload) | On "Save and reload" | small |

- **Why localStorage:** it survives suspend, kill and app updates and is cleared on uninstall (monorepo guide). Phone UI and HUD share the same WebView and the same `Store` instance (`store/app-store.ts`), so both see the same values; the phone re-reads it whenever the runtime publishes a snapshot.
- **Bridge storage** (`bridge.setLocalStorage`) is not used in v1.
- **Setup is never asked twice.** If Home is missing, S12 explains "Open Routex on your phone to save Home" once and S1 still works with recents and search.

### 7.2 IndexedDB tile cache

Implemented in `map/tiles.ts` (slice 9):

- Database `routex-tiles`, object store `tiles` (keyPath `key`, index `lastUsedAt`).
- Key: `${source}/${z}/${x}/${y}` (`source` ∈ `icgc` | `ofm`).
- Value: `{ key, data: ArrayBuffer, fetchedAt, lastUsedAt }`. Only the `transportation` layer is stored (`filterTileLayers` copies that layer's bytes verbatim): a z16 ICGC tile drops from ~19 KB to ~2 KB, a z15 one from ~84 KB to ~9 KB.
- **LRU limit 200 tiles** (well under 2 MB). The LRU index is built at open from a key cursor on `lastUsedAt` (no tile bytes loaded); a read refreshes `lastUsedAt` at most once a minute. Evictions go in the same transaction as the write that overflows.
- **7 days per tile** (data-sources); a stale tile is refetched, and kept in use when the refetch fails. The `routex.tileCache` localStorage metadata key of the original design is not needed (IndexedDB holds everything) and was dropped.
- IndexedDB unusable, or slower than 1.5 s to open → in-memory LRU of 30 tiles (`MemoryTileStore`). Dev `tiles=fixtures` always uses a 200-tile memory store.
- Decoded tiles are memoised (48) and concurrent loads of one tile share a fetch.

### 7.3 Tile prefetch

- When a chosen itinerary enters WALK (or AT_STATION), `runtime/map-frames.ts` prefetches the **ICGC** z16 tiles within ±200 px (~360 m) of its walk legs, capped at 60 tiles, at most 4 in parallel, into the cache only (not decoded); once per itinerary; it stops while ICGC backs off. (The design said "on READY"; READY lists up to three options, so the prefetch waits for the chosen one.)
- OpenFreeMap tiles are never prefetched automatically: its terms require offline downloads to be user-initiated. They are fetched on demand as a fallback only: the z ≤ 14 parent of the wanted tile; after 2 ICGC network failures in a row ICGC is skipped for 2 min; a 404 is "no data", never a fallback.

### 7.4 Journey restore (≤ 4 h)

On boot, right after the first frame (the boot card) is requested (`RoutexApp.start` → `restoreJourney`):

1. Read `routex.activeJourney` (`JourneyStore.load`). Missing → IDLE (S1 after the boot card). Unparsable, another schema version, or failing validation → discarded and logged (`journey discarded reason=corrupt`, not an error) → IDLE.
2. If `now − savedAt > RESUME_MAX_AGE_H` (4 h, [navigation engine §19](./navigation-engine.md#19-tunables)) or the final arrival + `RESUME_GRACE_S` (60 min) is past, discard it (the destination stays in recents) → IDLE; after the boot card S1 shows `Ruta terminada` for 60 s (never the first-run card).
3. Otherwise the engine gets `restore` → **PAUSED** at once, under the boot card: the boot card stays the attribution splash until the first click or 5 s, as on every cold start ([data sources](./data-sources.md)), then the S12 "Resuming route…" card (or the reconciled screen, if the engine already reconciled; its `Ruta reanudada` banner is held until the splash leaves). Location is armed in the saved state's mode and the engine waits for a good fix (≤ 10 s from boot).
4. Reconcile by phase ([navigation engine §18.3](./navigation-engine.md#183-reconciliation-on-resume)):

| Saved phase | Reconciliation |
|---|---|
| WALK / REROUTING | Snap the new fix to the leg; off-route → reroute at once; near the entrance → AT_STATION |
| AT_STATION / WAITING / TRANSFER | Restart real-time polling; recompute "only just"; if the planned train has gone, track / lock the next one; the transfer timer keeps running |
| ON_BOARD | Estimate the stop from the saved anchor + elapsed time (+ the sparse on-board poll); S8 with `~` values and `¿Próxima correcta? Clic: sí`; ride over by more than 5 min → S9/S10 asking `¿Ya bajaste?` |
| EXITING | A good fix near the exit / walk leg → WALK; else stay on S10 |

Banner `Ruta reanudada` (`· comprueba la parada` when the user must confirm), P7, 4 s.

---

## 8. Lifecycle

| Moment | What the runtime does |
|---|---|
| Module load | Nothing touches the SDK. `glasses-main.ts` calls `await waitForEvenAppBridge()` first; earlier calls silently no-op |
| Bridge ready | Register `onLaunchSource` (fires once), `onEvenHubEvent`, `onAppLocationChanged`. Draw the first frame **immediately** (S12 loading or S1). Never wait for a location fix before the first render (a fix takes ~3 s) |
| After first frame | Journey restore (7.4); load settings and places. Places and recents are read in the constructor |
| `FOREGROUND_ENTER_EVENT` | **Hint only:** it also fires when the contextual menu opens (verified in simulator 0.9.5: opening the menu sends `FOREGROUND_ENTER`, closing it `FOREGROUND_EXIT`). Cancels a click held by the menu tap guard. Re-arms location only when the stream looks dead (a journey that expects fixes, see the watchdog, and none for 10 s), then asks for a frame (a text upgrade); the time since the last `FOREGROUND_EXIT` is not used, because a menu close (EXIT) followed by the next menu open (ENTER) looks like an absence. Real-time polls are not touched: they follow the state, and a real suspension shows up as a ticker gap (#28). **Never reset, never rebuild on this event** (a rebuild would close an open menu) |
| `FOREGROUND_EXIT_EVENT` | Persist the journey synchronously. **No teardown.** It also fires when the menu closes |
| Location watchdog | While the journey expects fixes (`WALK` / `REROUTING`, `AT_STATION` while the last good fix is > 60 m from the door) and none arrived for 10 s, restart the stream once and log `location watchdog restart n=`; the next restart waits 20 s, then 40, 80, 120 s (cap). Only a fix 5 s or more after the last restart resets the back-off: `WALK` streams with a 5 m distance filter, so a user standing still gets no fixes, and a restarted stream usually answers at once with one fix; counting that fix as "alive" would restart every 10 s while the user waits at a light. A `FOREGROUND_ENTER` re-arm uses the same back-off and counts as a restart. All stream calls (mode changes, re-arms, the exit stop) go through `LocationModeController` on one serialized chain; a re-arm re-reads the mode after its stop and never restarts a stream that End route, a mode change or `SYSTEM_EXIT` (`dispose`) has replaced. Never near the door, underground or in `EXITING`: there silence is what the underground heuristic and the surfacing rule read, and a restart could replay a cached street fix. `document.visibilitychange` is not used (Open check) |
| `SYSTEM_EXIT_EVENT` / `ABNORMAL_EXIT_EVENT` | Persist synchronously, deactivate keep-alive, stop the ticker, polls, timers and location updates, unsubscribe the host events (`lifecycle exit=system\|abnormal saved=1`) |
| Root double-tap (S1) | `shutDownPageContainer(1)`, the system exit dialog. A journey in progress stays saved for restore |
| Journey end (ARRIVED or End route) | Stop location updates (or drop to a one-shot fix per launch), stop timers, clear `routex.activeJourney`, deactivate keep-alive |

### 8.1 Location arming

| Engine state | Location mode |
|---|---|
| IDLE / PLANNING | One-shot `getAppLocation({ accuracy: Medium, timeoutMs })` for planning; no stream |
| READY | One-shot (stream starts on `routeChosen`) |
| WALK / REROUTING / EXITING | Stream: `accuracy: High, intervalMs: 1000, distanceFilter: 5` (`high`) |
| AT_STATION | Stream: `accuracy: High, intervalMs: 1000, distanceFilter: 0` (`station`: a phone standing still above ground keeps reporting, so the navigation-engine §10.1 underground rule only sees silence or degraded fixes once the user has gone down) |
| WAITING / ON_BOARD / TRANSFER | Stream: `accuracy: Medium`, `intervalMs: 5000` (`LOCATION_UNDERGROUND_INTERVAL_S`; mostly underground; only used to detect surfacing) |
| PAUSED | Stream per the restored phase, armed by `restore` (#29); a suspension gap (#28) restarts the current stream (`rearmLocation`) |

- No `navigator.geolocation`: iOS blocks it in QR sideload. Use the SDK only, with mock GPS in development.
- The simulator has no GPS, so the mock is required there too.
- Whether SDK location keeps updating with the phone locked is **Open check 6**. It must be tested with a beta build.

### 8.2 Keep-alive and locked phone

- **SDK 0.0.16** handles WebView background keep-alive (since 0.0.10) and fixes repeated `setTimeout`/`setInterval` callbacks. It is pinned exactly.
- `even-toolkit/keep-alive` (`activateKeepAlive` / `deactivateKeepAlive`, even-toolkit 1.7.7) is called **only while a journey exists** (active or `PAUSED`; `runtime/lifecycle.ts`, log `keep-alive=1|0`). What it does: a near-silent WebAudio oscillator (gain 0.001) plus a Web Lock held by a never-settling promise. Caveats: `deactivateKeepAlive` stops the audio but never releases the lock (so the lock stays held for the WebView's life after the first journey, and later activations queue behind it: harmless, one pending request per journey), and a WebView `AudioContext` created without a touch on the phone may stay suspended (iOS), in which case only the lock and the SDK's own keep-alive remain. Whether the silent audio takes audio focus from other apps is a beta-build check. Tests inject a fake (`AppDeps.keepAlive`).
- An optional Screen Wake Lock (`navigator.wakeLock`) is behind the keep-awake setting (RealMapCN pattern). Off by default.
- **Review check:** lock the phone for 5 minutes, then use the core flow from glasses/ring input only; the app must still respond after 2 minutes idle. Only a beta build can test this.

### 8.3 Android cold restart

Android may reclaim the WebView under memory pressure. Nothing restarts it automatically. When the user opens Routex again from the glasses or the phone, boot runs from scratch and section 7.4 restores the journey. This is why the journey is persisted **eagerly** on every transition.

---

## 9. Worker design

### 9.1 Shape

Same pattern as `apps/birdie/server`:

- Hono app in `server/index.ts`.
- Routes registered from `server/routes/*.ts`.
- Upstream adapters in `server/providers/*.ts`.
- Helpers in `server/lib/*.ts`.
- `export default app`.

```toml
# wrangler.toml
name = "routex-api"
main = "server/index.ts"
compatibility_date = "2026-12-01"
compatibility_flags = ["nodejs_compat"]

[observability]
enabled = true
redact_query_string = true   # plan queries carry coordinates

[vars]
ALLOWED_ORIGIN = "*"
BUILD = "dev"               # npm run deploy:worker overrides it: --var BUILD:<version>+<git sha>
UPSTREAM_USER_AGENT = "Routex/0.1 (+https://github.com/x6arnau/routex-even)"

# TMB_APP_ID and TMB_APP_KEY are secrets: .dev.vars locally, `wrangler secret put` in production.

# Only needed when the Worker stays on *.workers.dev (Cache API is a no-op there, §9.3):
# [[kv_namespaces]]
# binding = "ROUTEX_CACHE"
# id = "<namespace id from `npx wrangler kv namespace create ROUTEX_CACHE`>"
```

```ts
// server/types.ts
export interface Env {
  TMB_APP_ID?: string;          // secret
  TMB_APP_KEY?: string;         // secret
  ALLOWED_ORIGIN?: string;      // [vars]
  BUILD?: string;               // [vars] build label reported by /v1/health ('dev' locally; '<app.json version>+<git short sha>' from npm run deploy:worker)
  UPSTREAM_USER_AGENT?: string; // [vars] identifies Routex to FOSSGIS, Photon, Transitous, FGC
  WALK_ROUTERS?: string;        // [vars, optional] /walk chain, default 'valhalla,osrm-foot' (`--var WALK_ROUTERS:osrm-foot` forces the fallback locally)
  PLAN_PROVIDERS?: string;      // [vars, optional] /plan chain, default 'tmb-planner,transitous' (`--var PLAN_PROVIDERS:transitous`)
  ROUTEX_CACHE?: KvLike;        // optional KV binding for the long-lived cache tiers (§9.3)
}
```

### 9.2 Routes

Full request and response shapes are in [api-contract.md](./api-contract.md). All routes are mounted under `/v1` (`app.route('/v1', v1)`, [API contract §2.1](./api-contract.md#21-base-url-and-versioning)); the table omits the prefix.

| Route | Provider chain | Upstream(s) | Notes |
|---|---|---|---|
| `GET /plan?from&to&time&arriveBy` | `tmb-planner` → `transitous` | `api.tmb.cat/v1/planner/plan`; `api.transitous.org/api/v6/plan` | ISO time → `date` MM-DD-YYYY + `time` hh:mm(am\|pm) in Europe/Madrid. Requests `mode=SUBWAY,WALK` (Verified 2026-12-04: returns TMB and FGC L-lines; `TRANSIT,WALK` returns bus/Renfe). Line filter, trim to 3, attach entrance/exit (both planners; Transitous by geometry, `shared/exits.ts`) |
| `GET /walk?from&to&lang` | `valhalla` → `osrm-foot` (`WALK_ROUTERS`) | `valhalla1.openstreetmap.de/route` (pedestrian, polyline6); `routing.openstreetmap.de/routed-foot` | Normalizes to `Maneuver` `type`/`direction`/`street`. Post-processing: merge, drop turns < ~15 m, collapse keep-left/right noise. HUD text is built from structured fields via i18n, not from upstream instruction strings. 1 req/s per router, whole chain ≤ 5 s (api-contract §2.12), 10 min cache, 24 h last-good; a local throttle is a 503 without error marker |
| `GET /realtime/metro/:stationCode` | `tmb-imetro` | `api.tmb.cat/v1/itransit/metro/estacions?estacions=` | `propers_trens[].temps_arribada` (epoch ms) → `Arrival.at`; `desti_trajecte` → `headsign`; `nom_linia` → `line` |
| `GET /realtime/fgc/:stopId` | `fgc-gtfsrt` | FGC ODS `trip-updates-gtfs_realtime` | Reads a shared feed snapshot (9.5) and filters by stop |
| `GET /stations/:stationId/exits` | `tmb-transit` / `fgc-exits` | `transit/estacions/{grup}/accessos` (+ `/fisics`); static OSM extract for FGC | `kind` from physical accesses (lift/stairs/escalator); `source: 'TMB' \| 'OSM'` |
| `GET /stations/:stationId/transfers` | `tmb-transit` | `transit/linies/metro/{l}/estacions/{e}/corresp` | FGC↔TMB transfers: *assumption*, may need a small hand-curated table |
| `GET /alerts?lines=L1,L6` | `fgc-gtfsrt` (alerts) + `atm-alerts` | FGC ODS `alerts-gtfs_realtime`; `t-mobilitat.cat/opendata/alerts/user/token/open` | Whether TMB metro alerts appear in the ATM feed is Open check 4. Alert text is stripped of HTML |
| `GET /geocode/poi?q&lat&lon` | `photon` | `photon.komoot.io/api` | `lang=default`, `bbox=0.15,40.5,3.35,42.9`, drop `railway=construction` |

**Input validation (all routes):**

- Coordinates must parse and lie inside the Catalunya bbox `0.15,40.5,3.35,42.9`; anything else gets a 400 error envelope.
- `q` ≤ 100 chars. `lines` ≤ 10 entries matching `^L\d{1,2}[NS]?$`.
- `stationId` must match `^(TMB:\d{1,10}|FGC:[A-Z]{2})$` (URL-decoded); `stationCode` `^\d{3,4}$`; FGC `stopId` `^[A-Z]{2}\d{0,2}$` ([API contract §6](./api-contract.md#6-real-time)).
- Only `GET` and `OPTIONS` exist.

### 9.3 Caching

Cache keys are namespaced synthetic keys, as in birdie's `server/lib/cache.ts`: a SHA-256 of the normalized parameters, so no raw coordinates or search text sit in cache keys.

**Backends** (`server/lib/cache.ts`), read in this order; a hit in a lower tier refills the memory tier:

1. **Memory:** a bounded per-isolate LRU (512 entries). Always on, on every deployment. Isolates are reused across requests, so hot keys and the 30 s upstream-error marker hold within an isolate.
2. **Workers Cache API** (`caches.default`), per data centre. Cloudflare documents Cache API operations as having no effect on `*.workers.dev` deployments (and in dashboard/Playground previews; [R2 Cache API example](https://developers.cloudflare.com/r2/examples/cache-api/)): it needs a **custom domain or route**. The Worker skips it when the request host ends in `.workers.dev`.
3. **Workers KV** (optional `ROUTEX_CACHE` binding): global, works on `*.workers.dev`. Only the long-lived "durable" routes use it (exits and transfers: fresh 7 d + last-good 30 d), a few writes per station per week. Plan entries (60 s) and upstream-error markers (30 s) never go to KV: KV's minimum expiry is 60 s, it allows 1 write/s per key and the free plan 1,000 writes/day.

A failing backend (Cache API 413, KV quota) never fails the request; it is logged as a note (`kv-write-failed`, …). The first request of each isolate logs the live tiers (`cache:memory+cache-api`, `cache:memory+kv`, …).

**Deployment requirement:** serve the production Worker from a **custom domain** (recommended; whitelist that origin in `app.json`), or, if it stays on `*.workers.dev`, create and bind the `ROUTEX_CACHE` KV namespace. With neither, only the memory tier caches: no shared 7 d exits cache and no last-good copies across isolates. `npm run check:app-json` warns about a `*.workers.dev` origin while the binding is commented out in `wrangler.toml`.

| Data | Route TTL | Key normalization | Upstream-side cache |
|---|---|---|---|
| Plan | 60 s | from/to rounded to 4 decimals (~11 m), time to the minute | — |
| Walk | 10 min | from/to rounded to 5 decimals (~1 m) | — |
| Real time (iMetro) | 15 s | station code | — |
| Real time (FGC) | 15 s | stop ID | Feed snapshot 60 s (9.5) |
| Exits / stations / transfers | 7 d | station ID | TMB transit responses 7 d; FGC exits bundled |
| Alerts | 60 s | sorted line list | FGC alerts feed 5 min; ATM feed 60 s |
| POI | 24 h | lower-cased trimmed `q` + lat/lon rounded to 0.01° | — |

- **Negative caching:**
  - "No route" (`noPath` / empty result): 60 s.
  - Unknown station / no exits: 1 h.
  - Upstream errors (5xx, timeout, malformed payload): 30 s, so a broken upstream is not hammered.
- **Stale-if-error:** each successful walk, real-time, alerts, exits/transfers and POI response is also stored as a **last-good copy** with a longer TTL (walk 24 h, real time 2 min, alerts 30 min, exits/transfers 30 d, POI 7 d; [API contract §2.10](./api-contract.md#210-caching-and-staleness)). If the upstream fails, the Worker returns the last-good copy with `stale: true`, and the HUD labels it.
- **Client HTTP caching:**
  - Real-time responses are sent with `Cache-Control: no-store`.
  - Static data (exits, transfers, POIs) is sent with `max-age` equal to the route TTL.
- **Caveat:** the Cache API is per Cloudflare data centre, not global (and inert on `*.workers.dev`, see Backends above). Routex users are concentrated in Catalunya, so few locations serve them. Section 9.4 covers quota math under that assumption.

### 9.4 Rate limiting

**Client side (per IP):**

| Route | Limit |
|---|---|
| `/plan` | 10/min |
| `/walk` | 12/min (reroutes are ≥ 15 s apart) |
| `/realtime/*` | 30/min |
| `/geocode/poi` | 30/min |
| everything else | 60/min |

- Excess gets 429 with the error envelope.
- **v1 (slice 3):** in-isolate sliding-window counters (`server/lib/rate-limit.ts`), keyed by `CF-Connecting-IP`. Not global; the Cloudflare Workers Rate Limiting binding (`[[ratelimits]]`, needs a namespace id and only allows 10 s / 60 s periods) or a Durable Object replaces it before public launch. IPs are used only as transient counter keys, never logged.

**Upstream side:**

| Upstream | Policy | Worker behaviour |
|---|---|---|
| Valhalla / OSRM (FOSSGIS) | ~1 req/s, no heavy use, identify the app | One slot per second per upstream host (`server/lib/upstream-guard.ts`, slice 5); a request waits for its slot, and one that would wait > 2 s falls over to the other router (then to the client's derived turns); `User-Agent` set (no `Referer`: a Worker has no page). Self-host Valhalla before public launch |
| FGC ODS | 5,000 req/day (`x-ratelimit-limit`) | Feed fetched centrally, never per client request (9.5). Reads `x-ratelimit-remaining`; below 20 % remaining, snapshot TTLs double |
| Photon | Fair use, throttled when extensive | 24 h cache, 1 req/s token bucket, `User-Agent` set |
| Transitous | > 720 `/plan` per 24 h is heavy use; open-source, non-commercial only | Fallback only (TMB failed or answered no route); the same 1 req/s slot guard; every call logged (`transitous-call`); `User-Agent` with repo URL; attribution link in Licences and the S3 credit |
| TMB | Quotas unpublished | Cache per the TTL table; log 403/429 |

- In v1 the token buckets are per Worker isolate. That is adequate at low traffic but not a global guarantee.
- **Before public launch:** move upstream gating (FOSSGIS 1 rps, FGC feed snapshot) into a single **Durable Object** so it is global. *Proposed, not decided*; see [decisions.md](./decisions.md).

### 9.5 FGC GTFS-RT: fetch, sanitize, decode

Implemented in slice 4: `server/lib/snapshot.ts` (shared snapshot, quota guard), `server/lib/gtfs-rt.ts` (reader + sanitizer), `server/lib/fgc-lines.ts` (line inference), `server/providers/fgc-gtfsrt.ts`, `server/routes/realtime.ts`.

1. **Resolve the file URL:** `GET https://dadesobertes.fgc.cat/api/explore/v2.1/catalog/datasets/trip-updates-gtfs_realtime/records?limit=1` → `results[0].file.url`. Cached with the snapshot TTL (60 s); a file that answers 404 makes the Worker resolve once more. Only `https` URLs on `dadesobertes.fgc.cat` are fetched. Both the records call and the file download count against the 5,000/day quota (**Observed** 2026-12-04: `x-ratelimit-remaining` dropped by one on each).
2. **Fetch** the `.pb` file as bytes. One fetch in flight per isolate; both calls share a 5 s budget.
3. **Sanitize.** On 2026-12-04 (13:33) the file started with 1,366 bytes of PHP warning HTML plus a newline, so the protobuf began at byte 1,367; the probes at ~20:50, 21:04 and 21:10 the same day were clean.
   - Decode from byte 0; else from every `0x0A` offset within the first 16 KiB. A candidate must decode to the end and carry `gtfs_realtime_version` and a timestamp; the first one whose timestamp is ≤ 10 min old wins (else the first candidate, flagged old). The prefix length is logged (`fgc-prefix-bytes:<n>`), never the body.
   - Nothing decodes (HTML only, empty, truncated): upstream error (`fgc-undecodable`), 30 s error marker, and the previous snapshot is served with `stale: true` for up to 3 min after it was fetched (60 s fresh + the 2 min last-good of §2.10).
4. **Decode** with a small hand-written reader (`gtfs-rt.ts`, ~200 lines: header, entity, trip_update, stop_time_update, alert). No `pbf` dependency and no runtime code generation (Workers forbid it).
5. **Validate:** `header.timestamp` older than 10 min → served with `stale: true` (`fgc-feed-old`).
6. **Infer the line** of every trip (the feed has **no `route_id`**; its opaque `trip_id`s are the static GTFS ones, Verified 2026-12-04): map each `stop_id` (`PR1`) to its parent station (`PR`), keep the static patterns of `server/data/fgc-patterns.json` that contain that sequence as an ordered subsequence, and, because the feed lists every remaining stop up to the terminus (**Observed**), prefer the patterns that **end** at the trip's last stop (end anchoring: an L6 trip ends at Sarrià, an S1/S2 trip runs through it). Then intersect the candidates with the lines of the trip's **trip-id key** (first byte after `|`; `fgc-patterns.json` `tripKeys`, built from `trips.txt`), which resolves the inbound trips on the shared trunks; a key that contradicts any stop sequence of the snapshot is ignored for that snapshot ([ADR-010](./decisions.md#adr-010-fgc-line-of-a-gtfs-rt-trip-from-its-static-trip-id-key)). Exactly one FGC v1 line (L6, L7, L8, L12) → that line. **D6 rule:** several candidates that are all v1 lines → the trip is published under each of them, only at stations every one of them serves; any S/R candidate left → the trip is dropped and the client shows the scheduled time. The headsign is the name of the last station of the matched pattern (`Sarrià`, `Av. Tibidabo`, `Molí Nou - Ciutat Cooperativa`, `Barcelona - Plaça Catalunya`). A trip never departs from its own last stop, so that stop is skipped.
7. **Store** the processed snapshot (compact trips: candidate lines, headsigns, platform stop ids with times; no trip ids) in the cache store (memory + Cache API) for 60 s; `/realtime/fgc/:stopId` filters it per station (15 s route cache). Each rebuild logs the coverage as `fgc-coverage:<one line>+<v1-ambiguous>/<trips>:k<narrowed by key>[:x<keys ignored>]`.
8. **Quota guard:** `x-ratelimit-*` is read from every ODS answer. Below 20 % remaining every snapshot TTL doubles (`fgc-quota-low`). A 429 blocks the portal until `x-ratelimit-reset` (00:00 UTC): the previous snapshot is served stale; with none, `503 UPSTREAM_QUOTA` with `Retry-After` until the reset. No retry loop.

Measured coverage (2026-12-04, Friday): stop sequences alone attribute the outbound L6/L7/L8/L12 trips (end anchoring) but leave the inbound trips on the shared trunks ambiguous (about 40–60 % of the trips with an L-line candidate). With the trip-id key: recorded 21:04 snapshot 17 of 17, 13:33 snapshot 15 of 15, live 22:05 probe (`npm run data:fgc-coverage`) 12 of 12 (sequences alone 10 of 17); no key was ever ignored. The ≥ 90 % gate of the plan is a test (`tests/worker/lib/fgc-lines.test.ts`). See [data-sources, FGC follow-ups](./data-sources.md#fgc-open-data).

The alerts feed (`alerts-gtfs_realtime`) goes through the same pipeline with a 5 min snapshot (slice 10).

Worst-case daily FGC budget per cache location:

| Feed | Requests |
|---|---|
| Trip updates | 1 records + 1 file call per minute = 2,880 |
| Alerts | 2 calls per 5 min = 576 |
| **Total** | **~3,456 / 5,000** |

FGC data is reported to be 1.5–2 min old anyway (Unverified; the header was 110–170 s old in the 2026-12-04 evening probes), so a 60 s snapshot loses nothing.

### 9.6 CORS

- `server/lib/cors.ts` (birdie pattern) sends `Access-Control-Allow-Origin: ${ALLOWED_ORIGIN}`, `Access-Control-Allow-Methods: GET, OPTIONS`, `Access-Control-Allow-Headers: Content-Type`, `Access-Control-Max-Age: 86400`. `OPTIONS` returns 204.
- `ALLOWED_ORIGIN = "*"` because the packaged WebView origin is not documented, and the Worker uses no cookies or credentials.
- The Even whitelist is the real gate on the client side. The Worker's own protection is rate limiting plus input validation, not CORS.

### 9.7 Secrets and observability

- **Secrets:** `TMB_APP_ID` / `TMB_APP_KEY` are in `.dev.vars` locally (`.dev.vars.example` is committed with placeholders) and set with `wrangler secret put TMB_APP_ID` / `TMB_APP_KEY` in production. They never reach the client bundle.
- **Logs** (`[observability] enabled = true`, `redact_query_string = true` so Cloudflare's own invocation logs drop the query string): one structured JSON line per request (`server/lib/log.ts`) with the route template, provider calls (`provider:status:ms`), cache status, HTTP status, latency and fixed note tokens (`tmb-planner-auth`, `geometry-precision-6`, …). **Never** coordinates, search text, IP addresses or keys; upstream URLs (which carry the TMB keys) are never logged or put in error messages.

---

## 10. Configuration

### 10.1 Client

| File | Variable | Used by | Notes |
|---|---|---|---|
| `.env` (gitignored; `.env.example` committed) | `VITE_WORKER_URL` | `data/worker-client.ts` | In `npm run dev` the client uses same-origin paths and the Vite proxy forwards them to Wrangler |
| `.env.prod` (add to `.gitignore` when created; `.env.prod.example` committed) | `VITE_WORKER_URL` | `build:prod` / `pack` | Must be the deployed Worker; the build refuses a `localhost`/`127.0.0.1` URL in `--mode prod` (birdie's `vite.config.ts` guard) |

**Vite dev proxy** (birdie pattern): one prefix, `/v1` → `http://127.0.0.1:3001` with `changeOrigin: true` ([API contract §2.1](./api-contract.md#21-base-url-and-versioning)).

- ICGC geocoder and tile requests are absolute URLs and are not proxied.
- Birdie's `fullReloadPlugin` is worth copying: SDK singletons (bridge, location stream, HUD session) must be re-initialized on every change.

### 10.2 npm scripts

| Script | Command | Why |
|---|---|---|
| `dev` | `concurrently -n QR,VITE,SERVER -c cyan,green,yellow "npm run qr" "npm run dev:web" "npm run server"` | One command for sideload dev |
| `dev:web` | `vite --host 0.0.0.0 --port 5173` | Vite only |
| `server` | `wrangler dev --port 3001 --ip 0.0.0.0` | Local Worker (reads `.dev.vars`) |
| `typecheck` | `tsc --noEmit && tsc -p server --noEmit` | Client + Worker |
| `build` / `build:prod` | typecheck + `vite build [--mode prod]` + `check-bundle` (prod also runs `check-app-json` first). `build` also runs `check-prod-bundle`: a `--mode prod` build with a dummy Worker URL into `.cache/` checked with `check-bundle --prod`, so a local Worker address in client code fails before deploy | Bundle guards |
| `pack` | `npm run build:prod && evenhub pack app.json dist -o routex.ehpk --sdk-ver 0.0.16` | Keeps `--sdk-ver` matched to the pinned SDK |
| `test` / `test:unit` / `test:phone` / `test:worker` | `vitest run --project unit --project phone` / `--project unit` / `--project phone` / `--project worker` | Unit (node), phone UI components (jsdom + Testing Library) and Worker suites |
| `test:hud`, `sim:smoke` | `tsx tests/hud/run-hud.ts …` | Simulator scenarios |
| `screens` / `readme:screens` | `tsx tests/hud/screens.ts` / `tsx scripts/readme-screens.ts` | Full gallery capture, or (`--out docs/screenshots --flatten`, needs `--lang en,es`) the README set + `manifest.json` (file names from `buildManifest` in `tests/hud/readme-screens.ts`, simulator version read from the installed package; every capture is checked before the old set is replaced); then rewrite the README table between its markers |
| `fixtures:record` | `tsx scripts/record-fixtures.ts` (`-- --realtime`: iMetro + FGC GTFS-RT + the `rt` plan sets only; `-- --goldens-only`) | Re-record TMB fixtures and goldens (needs `.dev.vars`) |
| `data:tmb` / `data:fgc` | `tsx scripts/data/build-tmb-stations.ts` / `build-fgc-index.ts` | Rebuild `server/data/*.json` |
| `data:fgc-coverage` | `tsx scripts/data/fgc-coverage.ts` | Manual live probe of FGC GTFS-RT line coverage (2 ODS requests; refuses below 20 % quota without `--force`) |
| `data:osm` | `tsx scripts/data/build-osm-exits.ts` | Rebuild `server/data/osm-exits.json` with ONE Overpass query (`--offline` from `.cache/osm/overpass.json`, `--print-query`); prints the FGC exit coverage |
| `check:app-json` | `tsx scripts/check-app-json.ts` | Manifest rules; fails while the Worker origin is `REPLACE_ME` |
| `fixtures:tiles` | `tsx scripts/record-tiles.ts` | Record (once) / prune the map tile fixtures in `tests/fixtures/tiles` (ICGC + one OpenFreeMap tile, 250 ms apart, identifying User-Agent) |
| `deploy:worker` | `tsx scripts/deploy-worker.ts` | Checks `TMB_APP_ID` / `TMB_APP_KEY` exist (`wrangler secret list`, names only), then `wrangler deploy --var BUILD:<app.json version>+<git short sha>` (the `/v1/health` build label); `-- --check` stops after the check |
| `check:prod-bundle` / `make:icon` / `fixtures:synthetic` | `tsx scripts/…` | Prod-bundle regression check; `public/icon.png`; the synthetic scenario fixtures |

- **Dependencies added in slice 3:** `hono`; dev: `wrangler`, `@cloudflare/workers-types`, `concurrently`, `fflate` (FGC GTFS unzip at build time). Slice 8 dev (exact pins): `jsdom@31.0.1`, `@testing-library/react@16.3.3`, `@testing-library/dom@10.4.2`. Map rendering (slice 9, exact pins): `@mapbox/vector-tile@3.0.0`, `pbf@5.2.1`, and `fflate@0.8.3` moves to `dependencies` (the map PNG encoder's zlib).
- Check current versions with `npm view` before pinning. The SDK stays an exact pin (`0.0.16`).


---

## 11. Dev tooling

### 11.1 Mock GPS, clock and fixtures (`location/mock-gps.ts`, `src/dev/`)

Active only when `import.meta.env.DEV` is true: `glasses-main.ts` reaches `src/dev/harness.ts` through `if (import.meta.env.DEV) await import(...)`, and `scripts/check-bundle.ts` fails the build if the dev sentinel reaches `dist/`.

| URL param | Effect |
|---|---|
| `lat`, `lng`, `acc` | Fixed position and accuracy (`mockGps=static`, implied by `lat`+`lng`) |
| `now` | Fake clock start (ISO). Without it: the scenario start (`scenario=<id>`), else the real time |
| `speed` | Fake-clock multiplier (`speed=12`; 1 = real time; 0 freezes) |
| `mockGps` | `route` = walk the **active** walk leg at 1.4 m/s with seeded ±5 m noise, accuracy 8–15 m, speed and heading; silent while underground (`WAITING`/`ON_BOARD`/`TRANSFER`, and ~40 fake s into `EXITING`), then resumes at the exit. `static` = `lat`/`lng`. Any other value = replay `tests/fixtures/traces/<id>.json` |
| `seed` | Noise seed (default 1) |
| `gpsGap` | Drop fixes between two seconds after the clock start (e.g. `120-180`) |
| `heading` | `off` = strip `heading` from fixes (north-up fallback) |
| `offroute` | 40 m perpendicular excursion after N metres of the first walk leg (once: after a reroute the walker follows the new route) |
| `reverse` | Turn around after N metres of the first walk leg (walks back, course flipped; once): the turn-around scenario |
| `scenario` | Load `tests/fixtures/scenarios/<id>.json` (start time, origin, destination, seeds) and turn on `fixtures=client` |
| `fixtures` | `client` = the **client** answers from `tests/fixtures/expected/**` (`src/dev/fixture-client.ts`, lazy `import.meta.glob`, no fetch). The Worker has no fixture mode and there is no `X-Routex-Fixture` header |
| `latency`, `hold`, `fail`, `net` | Fixture client: delay every answer (ms); never answer one route (`hold=plan`); fail one route (`fail=plan:UPSTREAM_ERROR`); `net=offline` fails everything with `OFFLINE` |
| `seedPlaces` | `demo` = Home, Work and the scenario destination in recents (`src/dev/seed.ts`) |
| `checkpoint` | Replay the scenario through the real engine to a named checkpoint or state (`src/dev/scenario-runner.ts`), freeze the clock and render; logs `checkpoint reached=<id>` |
| `seedJourney` | Write a saved journey before boot from `tests/fixtures/journeys/<id>.json` (`src/dev/seed-journey.ts`, slice 7): a recipe `{ scenario, checkpoint, savedAgoS }` is replayed through the real engine, saved with the real serializer and the fake clock starts `savedAgoS` later (relative times: seeds never age); `{ raw }` is stored as is (`corrupt`). The recipe's scenario also selects the fixture client when `scenario` is absent |
| `sysExitAfter` | Real seconds after the first `FOREGROUND_EXIT` host event (the contextual menu closing) at which the harness feeds a `SYSTEM_EXIT_EVENT` through the app's own event handler (the simulator cannot send one); logs `dev sysExit armed inS=` |
| `reset` | Remove `activeJourney`, `places`, `recents` and `settings` before any seed. The HUD runner always adds `reset=1` (the simulator's WebView profile can keep localStorage between launches) |
| `lang` | `es` \| `en`: seeds the language **setting** (slice 8: the HUD and the phone UI read the setting) |
| `geocode` | Phone search answers: `fixtures` (recorded ICGC + Photon answers in `tests/fixtures/{icgc,photon}`, `src/dev/fixture-geocode.ts`; default with `fixtures=client` or a scenario) or `live`. `fail=icgc:<CODE>` / `poi:<CODE>` / `geocode:<CODE>` fail one side or both |
| `phoneRoute` | Open a phone screen at launch: `search`, `places`, `route`, `settings`, `licences` (`src/dev/phone-dev.ts`) |
| `phoneScript` | Drive the phone UI through the DOM for the HUD scenarios (`src/dev/phone-script.ts`: `search`, `places`, `settings`, `licences`, `tour`); logs `phone shot=<name>` before each WebView capture |
| `storeShot` | `1`: phone Settings without the dev panel and the dev server line, as a production build shows it (README / store screenshots, slice 11; one-shot) |
| `tiles` | Map tiles (slice 9): `fixtures` = `tests/fixtures/tiles` (`src/dev/fixture-tiles.ts`; a tile not recorded is "no tile", never a network call; the default with `fixtures=client` or a scenario, so HUD runs never hit ICGC or OpenFreeMap) or `live` |
| `images` | `off` = text-only layouts from the start, no probes; `fail` = image sends fail with `imageException` without reaching the bridge (`src/dev/image-fail.ts`, logs `dev image fail n=`), so the real health machine runs |
| `imagesFailN` | With `images=fail`: only the first N sends fail (the `map-fallback` scenario uses 4: three to go text-only, one failed probe) |
| `imageProbeS` | First recovery-probe wait in seconds (default 60; doubles on each failed probe) |
| `imageHealth` | `ignore` = the health machine never leaves healthy (gallery and most HUD scenarios) |

The same set is listed in [testing §4.1](./testing.md#41-mock-gps-replay-dev-only). (Simple Transit's `ff` is called `speed` here.)

- Determinism: the mock GPS is **pull-based**. The ticker (`src/runtime/ticker.ts`) emits one engine tick per fake second on the second boundary and pumps the mock at that instant, so a run replays identically whatever the timer jitter or `speed`. Date and timers are never patched (the SDK wraps timers).
- Example: `evenhub-simulator "http://localhost:5173/?scenario=espanya-sagrada&mockGps=route&speed=12&seedPlaces=demo" --automation-port 9898`.
- `scripts/qr.mjs` builds a bare `http://<lan-ip>:5173` URL, so for QR sideload the same params come from the **dev panel in Settings** (slice 8, dev builds only): saved under `routex.devParams` and merged under the URL's at the next launch (`src/dev/param-store.ts`, `effectiveDevSearch`; `reset`, `smoke`, `gallery`, `phoneScript` and `storeShot` are never taken from storage).
- Both `location.ts` and `mock-gps.ts` implement one `LocationSource` interface (`start`, `stop`, `once`, `onFix`, plus `pump` for pull-based sources). The engine cannot tell them apart.

### 11.2 Simulator automation

Following the [simulator](../../../docs/simulator.md) doc:

1. `npm run dev`, then `evenhub-simulator <url-with-mock-params> --automation-port 9898`.
2. Read boot logs from `GET /api/console` (they are emitted once).
3. Drive the flow with `POST /api/input` (`click`, `up`, `down`, `double_click`, `long_press`, `long_press_release`, `context_menu`).
4. Capture `GET /api/screenshot/glasses` (576×288 RGBA PNG) for each S-screen and compare against reference images; `GET /api/screenshot/webview` (RGB PNG, 900×1170 in 0.9.5) captures the phone UI (`ctx.webShot` in the HUD runner, slice 8).

- The simulator has no GPS, no permissions and no background lifecycle. It does send `FOREGROUND_ENTER` / `FOREGROUND_EXIT` when the contextual menu opens / closes; it never sends `SYSTEM_EXIT` / `ABNORMAL_EXIT` (dev `sysExitAfter=`) and its localStorage may survive a relaunch (slice 7 observation; the HUD runner resets it).
- Simulator 0.9.5 **does render image containers** (smoke test 2026-12-04, [testing §4.0](./testing.md#40-simulator-095-verified-behaviour-smoke-test-2026-12-04)); `getAppLocation` throws there. **Image timings, locked-phone behaviour and heading must still be validated on hardware** (QR sideload, then a beta build).

### 11.3 Tests

Implemented as planned and grown since: see [testing §1](./testing.md#layout-and-scripts) for the layout and counts and [testing §4.4](./testing.md#44-final-scenario-list-v1-2026-12-05) for the simulator scenarios.

- **Engine:** table-driven Vitest tests feeding recorded `/plan` and `/walk` fixtures and GPS tracks through the reducer with a fake clock: state transitions, maneuver announce points, off-route and reroute timing, underground stop estimates and restore reconciliation.
- **Map:** projection / tile math, the deterministic rasteriser and PNG, and the redraw-threshold logic (pure functions).
- **Worker:** adapters against recorded upstream fixtures (including an FGC `.pb` with the PHP prefix), envelope, error and cache-key normalization, routes with a fake KV.
- **Release scripts:** `check-app-json`, the README screens block, the deploy secret check and the icon rules (`tests/unit/scripts/`).

---

## 12. Security and privacy

**Security:**

- **No secrets in the `.ehpk`.** TMB keys live only in the Worker. Every other upstream the client calls directly is keyless. `build:prod` refuses a local Worker URL.
- **Least permissions:** only `location` and `network` (with an explicit whitelist), added when the code uses them.
- **Untrusted upstream text:**
  - Alert texts, station and street names are treated as plain text.
  - The Worker strips HTML from alert bodies.
  - The phone UI renders through React (escaped).
  - The HUD only shows text.
- **Worker hardening:** strict input validation and the Catalunya bbox, GET-only, no cookies, per-IP rate limits, negative caching against upstream failures.

**Privacy (minimal location sharing):**

| Data | Leaves the device to | Precision | Stored |
|---|---|---|---|
| Origin/destination for `/plan`, current position for `/walk` | Worker → TMB / Transitous / Valhalla / OSRM | As needed for routing | Not stored by Routex. Worker cache keys are hashed and expire per the TTL table in §9.3 (walk last-good copies up to 24 h, POI up to 7 d) |
| Search text + focus point | ICGC (direct); Worker → Photon (POIs); Nominatim (explicit-submit fallback, text only; not implemented in v1) | ICGC focus rounded to 3 decimals (~100 m); Photon bias to 0.01° (~1 km); the search box text is never logged | POI cache 24 h, hashed key |
| Map tiles | ICGC / OpenFreeMap | Tile coordinates (≈ area: a z16 tile is ~460 m wide; no identifier is added, the WebView sends its normal headers) | Device-only tile cache (IndexedDB, ≤ 200 tiles, 7 days, transportation layer only) |
| Saved places, recents, active journey | Nowhere | — | Device `localStorage` only |

- No accounts, analytics or device identifiers.
- The privacy policy must name location use and list every endpoint above.
- Location streaming at High accuracy runs **only while a journey is active**.

---

## 13. Extension points for future modes

Roadmap: v2 Rodalies + FGC rail (S/R lines) → v3 bus (TMB, AMB, interurban) + TRAM → v4 bike → v5 car. Each mode is added as **a new leg mode + providers + screens**, without changing the core loop.

| Extension point | v1 | How a new mode plugs in |
|---|---|---|
| `Leg.mode` (shared types) | `'WALK' \| 'SUBWAY'` | Add `'RAIL'` (v2), `'BUS'`, `'TRAM'` (v3), `'BICYCLE'` (v4), `'CAR'` (v5). `agency` gains new values (e.g. Renfe, AMB, TRAM). Updated in [api-contract.md](./api-contract.md) first |
| Engine leg controllers (`engine/journey.ts`) | WALK controller, SUBWAY controller (station → wait → ride → exit) | Each mode registers `onEnter` / `onFix` / `onTick` / `onCommand` and its state→screen map. Rail reuses the SUBWAY controller (platform/track from `Arrival.platform`/`track`). Bus/tram need a "stop" variant with GPS-based stop progress (above ground). Bike/car reuse the WALK controller with different thresholds |
| `RoutingProvider` | TMB planner → Transitous, metro-only filter | Widen the mode filter (`RAIL,REGIONAL_RAIL,SUBURBAN,BUS,TRAM`). Self-hosted MOTIS/OTP2 implements the same interface (base-URL change) |
| `WalkProvider` | Valhalla pedestrian → OSRM foot | Generalize to a street-routing provider with a profile (`pedestrian` / `bicycle` / `auto`; Valhalla `costing`) |
| `RealtimeProvider` | `StationRef` = TMB \| FGC | Add Renfe GTFS-RT (no CORS, so via Worker), TMB iBus, AMB GTFS-RT, TRAM (OAuth2 in the Worker). New union members + new Worker routes |
| `AlertsProvider` | FGC + ATM feeds | Add Renfe and AMB alert feeds; the line filter generalizes to route IDs |
| `StationProvider` | TMB accessos + FGC OSM exits | Rail stations: OSM `train_station_entrance` (same build-time extract) |
| HUD screens | S1–S12 | Transit screens are generic enough for rail (S6–S10). Bus/tram add a stop screen. Bike/car reuse S4/S5 with faster minimap cadence (RealMapCN: ~0.8 s driving) |
| Map renderer | Walk styling, z16 | Per-mode style (cycleways highlighted, car z14–15) and redraw thresholds |
| Worker caching/limits | TTL table above | One row per new upstream; quota-heavy feeds use the same central-snapshot pattern as FGC |

Explicitly out of v1 (later or considered): step-free/accessible routing, best carriage/door, voice search, ETA sharing, crowding, fares.

---

## 14. Open checks that affect this architecture

Repeated from the brief. Checks 1–5 were answered on 2026-12-04 ([data-sources results](./data-sources.md#results-2026-12-04)); the module boundaries below held. 6–7 remain open: hardware only, in the [beta checklist](./beta-checklist.md) (B2 #1–#3):

| # | Check | Affects |
|---|---|---|
| 1 | Does TMB `planner/plan` return FGC legs, and do WALK legs carry OTP `steps`? | Transitous fallback frequency; whether `/walk` is needed for every walk leg |
| 2 | What do `accessos` / `fisics` contain, and do they match planner station IDs? | `tmb-transit.ts`, entrance/exit selection |
| 3 | Which lines does iMetro cover (L9/L10)? | Scheduled-only fallback in S6/S7 |
| 4 | Are TMB metro alerts in the ATM GTFS-RT alerts feed? | `atm-alerts.ts` usefulness for TMB lines |
| 5 | Which FGC lines are in FGC GTFS-RT; does the PHP prefix persist? | `fgc-gtfsrt.ts` sanitizer, FGC real-time coverage. Slice 4: all lines of both networks, no `route_id` (stop-sequence inference + trip-id key, §9.5, 100 % of L-line trips attributed in three snapshots); prefix seen once (13:33), absent in four later probes the same day: the sanitizer stays |
| 6 | Does SDK location keep updating with the phone locked (beta build)? | Lifecycle, keep-alive, watchdog |
| 7 | Is `AppLocation.heading` present while walking; does the phone-compass prompt appear inside the Even app? | `engine/heading.ts`, minimap orientation |
