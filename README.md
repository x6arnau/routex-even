# Routex

**Walk, ride the metro, arrive. Heads-up navigation for Catalunya.**

Routex is a navigation app for the [Even Realities G2](https://www.evenrealities.com/) smart glasses. It plans a walking + metro journey across Barcelona's metro network, then guides you through it on the glasses HUD: turn-by-turn on foot, which entrance to take, when the next train leaves, how many stops are left, where to change and which exit to use. You don't need to take out your phone.

> **Status: v1 validated in the simulator (0.1.0, 2026-12-05).** Every v1 feature runs end to end in the Even Hub simulator 0.9.5 with mocked data and a mocked GPS ([screens](#screens)). Next: a beta build on real glasses, following the [beta checklist](docs/beta-checklist.md). The design docs live in [`docs/`](docs/README.md).

## What it does

Routex is a Google-Maps-style journey companion built for the G2 display. You pick a destination on your phone, or pick a saved place on the glasses, and Routex offers up to three walk + metro itineraries. After you choose one, the glasses follow you through every stage of the trip: a walking screen with a turn arrow, distance, street name and a small heading-up minimap; an approach screen with the entrance to use and live arrivals; a platform countdown; an on-board view with stops remaining and a "get off at the next stop" alert; transfer guidance; and the exit to take for the final walk.

v1 covers **walking and metro only**. "Metro" means the TMB lines **L1–L5 and L9–L11** and the FGC lines **L6, L7, L8 and L12**. Rodalies, FGC S/R lines, tram, bus, bike and car come in later versions (see [Roadmap](#roadmap)). Routex only uses free public data, and its coverage is limited to Catalunya.

Routex is a convenience tool. **It is not meant for emergency routing.**

## Key Features

Core (v1):

- **Destination search on the phone.** Search addresses, places and stations with the ICGC geocoder, plus points of interest from OpenStreetMap.
- **Walk + metro itineraries.** Get up to 3 options, each with total time, lines and walking time (for example `22min · L3 » L5 · 7min walk`).
- **Walking turn-by-turn.** A big turn arrow, the distance to the next maneuver and the street name, with cues at 200 m, at 50 m and at the turn.
- **Heading-up minimap.** A small monochrome map, drawn from ICGC vector tiles, sits next to the instructions. Click to open a full-screen north-up overview with your ETA.
- **Right entrance, right exit.** Routex tells you which station entrance to take and which exit to leave by (for example "Exit via: Provença (lift)").
- **Live metro arrivals.** Real-time departures appear as you approach the station (TMB iMetro, FGC GTFS-RT). Where no live data exists for a line, Routex shows scheduled times, clearly labelled.
- **Automatic walking reroute.** If you leave the route, Routex plans a new walking path.
- **Journey resume.** If Android kills the WebView (or you reopen Routex), the glasses show "Resuming route…" and pick the journey up where it should be now, for journeys saved up to 4 hours ago. On the metro Routex estimates your stop from the elapsed time and asks you to confirm it; an older or finished journey is dropped and Home shows "Route ended".

Extras (also in v1):

- **Get-off and transfer alerts.** A stops-remaining countdown with a progress bar, and a "Get off at next stop" alert.
- **Saved places and recents.** Home, Work, up to 8 favourites and your last 10 destinations, all selectable from the glasses.
- **Service alerts.** Disruptions published for your lines are shown before departure (`[!]` on the route options) and during the trip (a one-time banner; details through the menu), from the FGC and ATM / T-mobilitat feeds. A suspended line ahead offers another route (menu: Reroute).
- **"Only just / run" warning.** If you're likely to miss the train, Routex warns you and offers the next one.
- **Transfer guidance.** Inside interchange stations: "Change to L3 → Trinitat Nova", with corridor hints and the next trains.

## How it works

1. **Launch.** Open Routex from the Even Hub. The glasses show **Home**: Saved places, Recent, and "Search on phone". On first run, the glasses ask you to open Routex on your phone to save Home.
2. **Choose a destination.** Pick a saved or recent place on the glasses (**Select destination:** list), or search on the phone.
3. **Pick a route.** The glasses list up to 3 itineraries. Swipe to compare them and click to start.
4. **Walk.** Follow the turn arrow, distance and street name. Click to toggle the full-screen overview map. If you go off-route, Routex reroutes you.
5. **Approach the station.** About 300 m before the station, Routex shows the entrance to use and the live arrivals. If you're cutting it close, it shows **Run / only just**.
6. **Wait on the platform.** The screen shows the line, the direction, a countdown to the train and the number of stops to ride.
7. **Ride.** The screen shows the next stop, stops remaining and a progress bar. At the stop before yours, Routex alerts you to get off at the next stop. Underground there is no GPS, so progress follows the timetable and live times. Click to confirm "I'm here / next stop".
8. **Transfer (if needed).** Routex tells you which line and direction to change to, with corridor guidance and the next trains.
9. **Exit and walk.** Routex tells you which exit to use, then walks you to your destination.
10. **Arrive.** A short summary appears. Double-tap to go back, and double-tap on **Home** to exit through the system exit dialog.

## On the phone

Open Routex in the Even app on your phone (the phone side of the app). Four tabs at the bottom:

| Tab | What you do there |
| --- | --- |
| **Search** | Type at least 3 letters of an address, place or station (Catalunya only; results near you first). Tap a result to plan the trip on the glasses, or **Save** it as Home, Work or a favourite. With an empty box it lists your places. |
| **Places** | Set or change **Home** and **Work**, add up to 8 **favourites**, remove them, and clear the last 10 **recent** destinations. These are exactly what the glasses list under Saved places and Recent. Tap one to plan a trip there. |
| **Route** | The options the glasses found (time, lines, walking, changes, departure and arrival, service alerts). Pick one and tap **Start on glasses**, or **Cancel**. While a route runs, it shows where you are in the trip and lets you **End route**. |
| **Settings** | **Language** (follow the phone, Español, English) for the phone and the glasses, **Prefer lifts** (entrances and exits with a lift when there is one), **Phone compass** (opt-in: the arrow follows the phone compass when you walk slowly or stand still; readings never leave the phone), and **Licences and data sources**. |

The phone is optional during a trip: the glasses keep guiding you with the phone in your pocket or locked. Everything you save stays on the phone.

## Glasses Gestures

| Screens | Click | Swipe up / down | Double-tap | Long press |
| --- | --- | --- | --- | --- |
| **Home** (root) | Open the highlighted item | Move the highlight | System exit dialog (`shutDownPageContainer(1)`) | Refresh GPS and alerts |
| **Destinations** | Plan to the place | Move the highlight | Back to Home | — |
| **Route options** | Start the route | Move the highlight | Back | Re-plan now |
| **Walking** | Open the overview | Cycle the info card (next turn, full instruction, arrival, next train) | Home, journey kept | Show the full instruction |
| **Overview** | Back to Walking | Zoom in / out | Back to Walking | Back with the full instruction |
| **Approaching, Platform, On board, Transfer, Exit** | Confirm progress ("I'm inside / on the train / next stop / off / outside") | Cycle info cards | Home, journey kept | Re-show the current instruction |
| **Arrived** | Home | — | Home | — |
| **System cards** | Card action (retry, continue, confirm) | Next alert (alert detail) | First-run and start-up cards: system exit dialog; others: back | — |

**Navigation menu (tap, then long press).** This opens the system contextual menu with Routex's items: **Overview, Reroute, Next train, Alerts, End route**. A long press on its own is only a shortcut, never the only way to reach a feature.

## Screens

<!-- screens:start -->
<!-- Generated by `npm run readme:screens` from docs/screenshots/manifest.json: edit tests/hud/readme-screens.ts, not this table. -->

The glasses HUD (576 × 288, green on black as on the display), in English. The same screens in Spanish: [docs/screenshots/es/](docs/screenshots/es/).

| Screen | Screenshot |
| --- | --- |
| **S12 Start-up**<br>Splash with the data sources while GPS and the network start. | ![S12 Start-up](docs/screenshots/en/01-boot.png) |
| **S12 First run**<br>Nothing saved yet: open Routex on the phone to save Home. | ![S12 First run](docs/screenshots/en/02-first-run.png) |
| **S12 Resuming a route**<br>After a restart, the saved journey picks up where it should be now. | ![S12 Resuming a route](docs/screenshots/en/03-resuming.png) |
| **S1 Home**<br>Root page: saved places, recents, search on the phone; metro and GPS status. | ![S1 Home](docs/screenshots/en/04-home.png) |
| **S1 Home: journey running**<br>Double-tap during a trip comes here; the journey keeps running. | ![S1 Home: journey running](docs/screenshots/en/05-home-active.png) |
| **S1 Home: route ended**<br>A saved journey too old to resume is dropped. | ![S1 Home: route ended](docs/screenshots/en/06-home-ended.png) |
| **S2 Destinations**<br>Home, Work and favourites with their distance. | ![S2 Destinations](docs/screenshots/en/07-destinations.png) |
| **S3 Route options: loading**<br>Planning the trip. | ![S3 Route options: loading](docs/screenshots/en/08-routes-loading.png) |
| **S3 Route options**<br>Up to 3 walk + metro itineraries; `[!]` flags a line with a service alert. | ![S3 Route options](docs/screenshots/en/09-routes.png) |
| **S3 Re-plan**<br>Other routes from where you are when a line ahead is suspended. | ![S3 Re-plan](docs/screenshots/en/10-replan.png) |
| **S4 Walk**<br>Turn arrow, distance and street, with the heading-up minimap. | ![S4 Walk](docs/screenshots/en/11-walk.png) |
| **S4 Walk: near the turn**<br>The full instruction replaces the next-turn card at 50 m. | ![S4 Walk: near the turn](docs/screenshots/en/12-walk-near.png) |
| **S4 Walk: rerouting**<br>Off the route: the arrow points straight at the target while a new path loads. | ![S4 Walk: rerouting](docs/screenshots/en/13-walk-rerouting.png) |
| **S4 Walk: turn around**<br>Walking the wrong way along the route. | ![S4 Walk: turn around](docs/screenshots/en/14-walk-turn-around.png) |
| **S4t Walk: text only**<br>The layout used when image sends fail (no arrow or minimap images). | ![S4t Walk: text only](docs/screenshots/en/15-walk-text.png) |
| **S5 Overview**<br>Click on S4: north-up map of the whole trip with the ETA. | ![S5 Overview](docs/screenshots/en/16-overview.png) |
| **S5 Overview: zoomed in**<br>Swipe to zoom (three levels). | ![S5 Overview: zoomed in](docs/screenshots/en/17-overview-zoom1.png) |
| **S5t Overview: text only**<br>The trip as a list of legs when images are off. | ![S5t Overview: text only](docs/screenshots/en/18-overview-text.png) |
| **S6 Approach**<br>The entrance to use and the next trains, about 300 m before the station. | ![S6 Approach](docs/screenshots/en/19-approach.png) |
| **S6 Approach: only just**<br>You will barely make the train. | ![S6 Approach: only just](docs/screenshots/en/20-approach-only-just.png) |
| **S7 Platform**<br>Line and direction, live countdown, stops to ride. | ![S7 Platform](docs/screenshots/en/21-platform.png) |
| **S8 On board**<br>Next stop, stops remaining and a progress bar. | ![S8 On board](docs/screenshots/en/22-on-board.png) |
| **S8 Get off at the next stop**<br>The P1 alert at the stop before yours. | ![S8 Get off at the next stop](docs/screenshots/en/23-get-off.png) |
| **S8 On board: boarding assumed**<br>Underground, boarding is inferred from the timetable; the menu undoes it. | ![S8 On board: boarding assumed](docs/screenshots/en/24-on-board-assumed.png) |
| **S9 Transfer**<br>Which line and direction to change to, with the next trains. | ![S9 Transfer](docs/screenshots/en/25-transfer.png) |
| **S10 Exit**<br>The exit to leave by and the first turn outside. | ![S10 Exit](docs/screenshots/en/26-exit.png) |
| **S10 Exit: lift alternative**<br>A lift exit nearby, and how much longer it is. | ![S10 Exit: lift alternative](docs/screenshots/en/27-exit-lift.png) |
| **S11 Arrived**<br>Trip summary. | ![S11 Arrived](docs/screenshots/en/28-arrived.png) |
| **P2 Service alert banner**<br>A disruption on a line ahead, shown once during the trip; the alert text comes in your language when the operator publishes it. | ![P2 Service alert banner](docs/screenshots/en/29-alert-banner.png) |
| **Navigation menu**<br>The system contextual menu: Overview, Reroute, Next train, Alerts, End route. | ![Navigation menu](docs/screenshots/en/30-menu.png) |
| **S12 Alert detail**<br>Menu → Alerts: the full text of each alert on your lines. | ![S12 Alert detail](docs/screenshots/en/31-alert-detail.png) |
| **S12 Waiting for GPS**<br>No position fix yet. | ![S12 Waiting for GPS](docs/screenshots/en/32-gps-wait.png) |
| **S12 Offline**<br>No network: planning needs internet; click to retry. | ![S12 Offline](docs/screenshots/en/33-offline.png) |
| **S12 Error**<br>A data source failed; click to retry. | ![S12 Error](docs/screenshots/en/34-error.png) |

The phone side (the Routex page inside the Even app):

| Phone screen | Screenshot |
| --- | --- |
| **Search**<br>ICGC addresses and stations plus OpenStreetMap places, nearest first. | <img src="docs/screenshots/en/phone-search.png" alt="Search" width="300"> |
| **Route preview**<br>The options the glasses found; Start on glasses. | <img src="docs/screenshots/en/phone-route.png" alt="Route preview" width="300"> |
| **Places**<br>Home, Work, favourites and recents, the same lists the glasses show. | <img src="docs/screenshots/en/phone-places.png" alt="Places" width="300"> |
| **Settings**<br>Language, prefer lifts, phone compass, licences. | <img src="docs/screenshots/en/phone-settings.png" alt="Settings" width="300"> |

_Simulator 0.9.5 · mocked data and GPS_
<!-- screens:end -->

## Tech Stack

| Layer | Tech |
| --- | --- |
| **Glasses HUD** | Raw `@evenrealities/even_hub_sdk` 0.0.16 (TypeScript). Direct container rendering, no framework. Text measured with `@evenrealities/pretext` |
| **Phone UI** | React 19 + Vite + Tailwind CSS + [`even-toolkit`](https://github.com/fabioglimb/even-toolkit): search, saved places, route preview, settings, licences |
| **Navigation engine** | Plain-TS journey state machine (`IDLE → … → WALK → AT_STATION → WAITING → ON_BOARD → … → ARRIVED`), route snapping, off-route detection, heading, alerts and timing (`src/engine/`) |
| **Map rendering** | [ICGC ContextMaps](https://www.icgc.cat/en/Tools-and-viewers/Viewers/ContextMaps) vector tiles (OpenFreeMap fallback), decoded with `@mapbox/vector-tile` + `pbf`, cached in IndexedDB (200 tiles, street layer only), rasterised straight into 16 grey levels (a small software rasteriser, byte-identical everywhere) and sent as 8-bit greyscale PNG to the 288×144 minimap and the 2×2 overview containers (`src/map/`, `src/runtime/map-frames.ts`) |
| **Backend proxy** | [Hono](https://hono.dev/) on Cloudflare Workers. It holds the TMB keys, caches responses and normalizes every provider into one API (`server/`: `/v1/health`, `/v1/plan`, `/v1/walk`, `/v1/realtime/metro/:code`, `/v1/realtime/fgc/:stop`, `/v1/stations/:id/exits`, `/v1/stations/:id/transfers`, `/v1/alerts`, `/v1/geocode/poi`; [API contract](docs/api-contract.md)) |
| **Data sources** | TMB API (Planner, iMetro, Transit), FGC open data (GTFS + GTFS-RT), ATM T-mobilitat alerts, Transitous (fallback planner), Valhalla / OSRM (walking reroutes), ICGC geocoder and ContextMaps tiles, OpenFreeMap (tile fallback), Photon (POIs), OpenStreetMap (FGC exits) |
| **Build tool** | Vite 8 + TypeScript 5.7 |
| **Packaging** | `@evenrealities/evenhub-cli` → `routex.ehpk` for Even Hub distribution (`--sdk-ver 0.0.16`) |

## Project status

**v1 is complete and validated in the Even Hub simulator** (0.9.5, mocked data and GPS): features F01–F17 of the [product spec](docs/product-spec.md#v1-status-2026-12-05), screens S1–S12, the navigation engine, the Worker and the phone UI. It was built in twelve slices (tooling, HUD shell, engine, Worker, live arrivals, walking guidance, stations, resume, phone UI, map images, alerts and re-plan, release prep). The test suites are green: 1,314 unit and phone tests, 371 Worker tests and 44 simulator scenarios in Spanish and English ([testing](docs/testing.md#44-final-scenario-list-v1-2026-12-05)).

Open checks 1–5 were answered on 2026-12-04 with the TMB keys ([results](docs/data-sources.md#results-2026-12-04)). Checks 6 (location with the phone locked) and 7 (`AppLocation.heading` and the compass prompt) need real hardware: they are in the **[beta checklist](docs/beta-checklist.md)**, together with every other check the simulator cannot do (images over BLE, real GPS underground, Android cold restart, keep-alive, whitelist enforcement…).

## Structure

```
routex/
├── index.html              # Vite entry
├── app.json                # Even Hub manifest (location + network permissions)
├── LICENSE                 # MIT
├── NOTICE                  # Data sources and their licences
├── package.json
├── vite.config.ts
├── tsconfig.json
├── .gitignore
├── README.md
├── docs/                   # Design docs: start at docs/README.md
│   ├── beta-checklist.md   # Deploy, pack, upload, and the hardware checks
│   └── screenshots/        # README screen set (en/, es/, manifest.json)
├── public/
│   └── icon.png            # 24×24 1-bit icon (scripts/make-icon.ts)
├── src/
│   ├── main.tsx            # React entry (hash router); side-effect-imports glasses-main
│   ├── App.tsx             # Phone UI shell: header, tabs, routes (even-toolkit/web)
│   ├── app.css             # Tailwind + even-toolkit theme imports
│   ├── glasses-main.ts     # HUD bootstrap (bridge + event loop)
│   ├── glasses/
│   │   ├── types.ts        # Layout + view state types
│   │   ├── utils.ts        # Text alignment helpers
│   │   ├── view.ts         # Layout descriptor + render state builder
│   │   ├── session.ts      # Bridge wrapper (create / rebuild / upgrade)
│   │   ├── screens/        # One module per screen (S1 home … S12 system)
│   │   ├── menu.ts         # Contextual menu items
│   │   └── input.ts        # Gesture normalization
│   ├── phone/              # Search, Places, RoutePreview, Settings, Licences
│   ├── engine/             # Journey state machine, progress, alerts, timing (off-route, heading planned)
│   ├── map/                # tiles (fetch, decode, IndexedDB LRU), render (16-level raster + PNG), minimap, overview, arrows
│   ├── data/               # Provider interfaces, Worker client, ICGC geocoder + phone search
│   ├── store/              # localStorage wrapper, places, settings, journey store, phone bus
│   ├── location/           # SDK location wrapper, phone compass, mock GPS for dev
│   ├── i18n/               # es.ts, en.ts (HUD), phone.ts (phone UI), formatting
│   ├── runtime/            # App loop, effect runner, clock, ticker
│   ├── dev/                # Dev-only harness (fixtures, fake clock, gallery); never in prod builds
│   └── config.ts           # Worker URL (VITE_WORKER_URL / dev proxy)
├── shared/                 # Wire types, polyline6, line names, maneuvers (client + Worker)
├── server/                 # Cloudflare Worker (Hono): routes/, providers/, lib/, data/
├── scripts/                # check-bundle, check-prod-bundle, check-app-json, deploy-worker, readme-screens, make-icon, record-*, data/
├── tests/                  # unit/, phone/ (jsdom), worker/, hud/ (simulator runner, screens), fixtures/
├── wrangler.toml           # Worker config (secrets in .dev.vars / wrangler secret)
├── .dev.vars.example
├── .env.example
└── .env.prod.example
```

## Getting Started

```bash
# 1. Install dependencies
npm install

# 2. Worker secrets (once): copy .dev.vars.example to .dev.vars and fill in your TMB keys
#    (see "Worker secrets" below). .dev.vars is gitignored; never print or commit it.

# 3. Start everything: QR code + Vite (0.0.0.0:5173) + local Worker (wrangler dev, :3001)
npm run dev
#    or separately: npm run dev:web / npm run server / npm run qr
#    In dev the app calls same-origin /v1/..., which Vite proxies to the Worker.

# 4. (Optional) Open the Even Hub Simulator on the running dev server
npm run emulator
#    Offline demo without the Worker or keys: add ?scenario=espanya-sagrada&mockGps=route
#    (fixture client, fake clock, mock GPS). Recorded real plans: ?scenario=ft1 (ft3, ft4,
#    ft5, espanya-sagrada-rec, l8-probe, l12-probe). The phone UI is the simulator's
#    WebView window; &phoneRoute=places opens a phone screen directly. On a phone (QR
#    sideload) the same dev params can be saved in Settings > Dev panel (dev builds only).

# 5. Tests and builds: see the scripts table below
npm run typecheck && npm test && npm run test:worker && npm run build
```

### Scripts

| Script | What it does |
| --- | --- |
| `npm run dev` | QR code + Vite (`dev:web`, 0.0.0.0:5173) + the local Worker (`server`, `wrangler dev` on :3001), together |
| `npm run dev:web` / `npm run server` / `npm run qr` | Each of the three on its own (`qr` prints the sideload QR for the LAN dev server) |
| `npm run emulator` | Even Hub simulator on `http://localhost:5173/` |
| `npm run typecheck` | `tsc` for the client and the Worker |
| `npm test` | Unit tests (engine, runtime, HUD builders, map, store, scripts) + phone UI tests (jsdom); `test:unit` / `test:phone` run one project |
| `npm run test:worker` | Worker adapters, routes and cache on recorded fixtures (no network) |
| `npm run test:hud -- --scenario <id[,id…]\|all> --lang es,en` | Simulator scenarios ([testing §4.4](docs/testing.md#44-final-scenario-list-v1-2026-12-05)); screenshots in `tests/hud/out/<id>/<lang>/` (emptied at the start of each run) |
| `npm run sim:smoke` | The simulator probe (`test:hud --scenario smoke`) |
| `npm run screens` | Every screen × variant in the simulator (`tests/hud/out/gallery/`); `-- --lang en,es --out docs/screenshots --flatten` writes the README set (both languages; nothing is replaced unless every capture passes its checks) |
| `npm run readme:screens` | Rewrites the [Screens](#screens) table from `docs/screenshots/manifest.json` (idempotent) |
| `npm run build` | Typecheck + dev-mode `vite build` + `check-bundle` (no dev code, no secrets) + `check-prod-bundle` (a prod build with a dummy Worker URL, checked with `--prod`) |
| `npm run build:prod` | Typecheck + `check-app-json` + `vite build --mode prod` (needs `.env.prod`) + `check-bundle --prod` |
| `npm run pack` | `build:prod` + `evenhub pack … -o routex.ehpk --sdk-ver 0.0.16`; refuses while `app.json` has the `REPLACE_ME` Worker origin |
| `npm run check:app-json` | Validates `app.json` against the Even Hub rules and `.env.prod` (refuses the placeholder) |
| `npm run check:prod-bundle` | The prod-bundle regression check on its own |
| `npm run deploy:worker` | Checks that the Worker secrets exist (`wrangler secret list`, names only), then `wrangler deploy` with `BUILD` set to `<version>+<git sha>` (shown by `/v1/health`); `-- --check` only checks |
| `npm run make:icon` | Regenerates `public/icon.png` (24×24, 1-bit) |
| `npm run data:tmb` / `data:fgc` / `data:osm` | Rebuild `server/data/stations.json`, `fgc-patterns.json`, `osm-exits.json` (`data:tmb` needs `.dev.vars`; output redacted) |
| `npm run data:fgc-coverage` | Manual live probe of the FGC line inference (two FGC open-data requests) |
| `npm run fixtures:record` | Re-records the TMB fixtures and goldens under `tests/fixtures/` (`-- --realtime`, `-- --walk --transitous`, `-- --goldens-only`) |
| `npm run fixtures:synthetic` | Rebuilds the synthetic `espanya-sagrada` journey fixtures |
| `npm run fixtures:tiles` | Records (once) and prunes the map tile fixtures in `tests/fixtures/tiles` (no keys) |

Dev runs with a scenario use the fixture client, the recorded tiles (`tiles=fixtures`) and the fixture geocoder, so the simulator never calls TMB, ICGC or OpenFreeMap.

### Worker secrets

Routex calls the TMB API only through its own Worker (`server/`, Hono on Cloudflare Workers), so the keys never ship in the app.

1. Register at [developer.tmb.cat](https://developer.tmb.cat), create an application, and copy its `app_id` and `app_key`.
2. Copy `.dev.vars.example` to `.dev.vars` and fill in `TMB_APP_ID` and `TMB_APP_KEY`. The local Worker (`npm run server`, `wrangler dev`) reads them from there.
3. Production: `npx wrangler secret put TMB_APP_ID` and `npx wrangler secret put TMB_APP_KEY`, then `npm run deploy:worker`. Serve the Worker from a **custom domain** (recommended), because the Workers Cache API does nothing on `*.workers.dev`. If you keep the `*.workers.dev` URL, run `npx wrangler kv namespace create ROUTEX_CACHE` and uncomment the `ROUTEX_CACHE` binding in `wrangler.toml` with that id before deploying ([architecture §9.3](docs/architecture.md#93-caching)).
4. Copy `.env.prod.example` to `.env.prod` and set `VITE_WORKER_URL` to the deployed Worker origin; put the same origin in the `network` whitelist of `app.json` (replacing `REPLACE_ME`). `npm run check:app-json` warns about a `*.workers.dev` origin without the KV binding. `npm run dev` ignores `VITE_WORKER_URL` and uses the Vite proxy.

**Never put TMB keys (or any other secret) in the app bundle or in `.env`.** Anyone can extract an `.ehpk`. `scripts/check-bundle.ts` fails the build if `app_key=` or the secret names reach `dist/`.

## Data sources & licences

| Source | Used for | Licence / terms |
| --- | --- | --- |
| **TMB** (Transports Metropolitans de Barcelona) | Journey planner, iMetro live arrivals, stations, accesses and transfers (through the Worker) | TMB open-data terms: cite the source and the date of last update |
| **FGC** (Ferrocarrils de la Generalitat de Catalunya) | Static GTFS (station index, line patterns), GTFS-RT arrivals and alerts | CC BY 4.0 |
| **ATM / T-mobilitat** | Service alerts of the TMB metro lines | Open-data terms: cite the source and the update date |
| **ICGC** (Institut Cartogràfic i Geològic de Catalunya) | Address search (called from the phone), ContextMaps vector tiles for the minimap and overview | CC BY 4.0 (© OpenMapTiles © OpenStreetMap outside Catalunya) |
| **OpenFreeMap** | Map tiles when ICGC fails | OpenFreeMap terms; © OpenMapTiles, OSM data |
| **OpenStreetMap** contributors | FGC station exits (extract in `server/data/osm-exits.json`), and the data behind Photon, Valhalla / OSRM and OpenFreeMap | ODbL 1.0 |
| **Transitous** | Fallback journey planner when TMB fails | Open-source / non-commercial use policy ([sources](https://transitous.org/sources/)) |
| **FOSSGIS** Valhalla / OSRM | Walking routes for reroutes | FOSSGIS usage policy |
| **Photon** (komoot) | Points of interest in search (through the Worker) | Fair use; OSM data |

Credits are always reachable from the phone's **Licences** screen, and the glasses boot card names the sources. Endpoints, limits and verification status: **[docs/data-sources.md](docs/data-sources.md)**; full terms: [NOTICE](NOTICE). The code is MIT ([LICENSE](LICENSE)).

## Known limitations

- **Validated in the simulator only.** Locked-phone location, heading, image rendering over BLE, real GPS underground, Android cold restart and whitelist enforcement still need the [beta checklist](docs/beta-checklist.md).
- **Underground there is no GPS.** Progress on the metro follows the timetable and live times; boarding can be assumed (with an undo through the menu) and a click confirms each stop.
- **No live trains on L9 and L10** (iMetro has none): Routex shows scheduled times marked `~`. FGC lines are inferred from the GTFS-RT trip ids (checked against recorded and live snapshots, not yet against trains on the platform).
- **Exits:** TMB exits come from TMB (cached up to 30 days if TMB is down; no OpenStreetMap fallback for TMB stations). FGC exits come from a one-off OpenStreetMap extract; at Pl. Espanya some untagged metro accesses next to the FGC station may be listed as FGC entrances.
- **"Prefer lifts" is information only**, not step-free routing.
- **Search** needs 3+ characters and covers Catalunya; there is no Nominatim fallback and no "what is here" search.
- **Alerts and guidance only while Routex is open** (Even Hub apps have no push notifications). Alert texts are shown as the operator publishes them.
- **Long press** is only ever a shortcut (the simulator delivers none); every feature is also in the menu or a click.
- **The phone compass** is opt-in and, on iOS, needs a tap in Settings again after every restart of the Even app.
- **Keep-alive** during a journey uses silent audio and a Web Lock; how it interacts with other audio apps is not yet checked on hardware.
- **Worker cache:** on a `*.workers.dev` origin the Cache API does nothing; use a custom domain or the `ROUTEX_CACHE` KV binding.

## Roadmap

| Version | Modes |
| --- | --- |
| **v1** | Walking + metro (TMB L1–L5, L9–L11; FGC L6, L7, L8, L12) |
| **v2** | Rodalies + FGC rail (S and R lines, including Metro del Vallès) |
| **v3** | Bus (TMB, AMB, interurban) + TRAM |
| **v4** | Bike |
| **v5** | Car |

Later / considered (not in v1): step-free / accessible routing, best carriage or door, voice destination search, ETA sharing, crowding, fares.

## Releasing

Step by step in **[docs/beta-checklist.md](docs/beta-checklist.md)**: deploy the Worker (`npx wrangler secret put TMB_APP_ID` / `TMB_APP_KEY`, then `npm run deploy:worker`), set `.env.prod` (see [`.env.prod.example`](.env.prod.example)) and the Worker origin in `app.json`, `npm run pack`, `evenhub create` / `upload`, `evenhub promote 0.1.0 --to beta`, then the hardware checks.

- `app.json`: `com.x6arnau.routex`, version `0.1.0`, `min_sdk_version` `0.0.16` (the pinned SDK; `pack` passes `--sdk-ver 0.0.16`, so the Even App floor is 2.2.10), languages `es`, `en`. Permissions: `location`, and `network` whitelisting the Worker origin, `https://eines.icgc.cat`, `https://geoserveis.icgc.cat` and `https://tiles.openfreemap.org`. `npm run check:app-json` enforces the rules and refuses the `REPLACE_ME` placeholder.
- When you upgrade the SDK, update `min_sdk_version` in `app.json`, `PINNED_SDK` in `scripts/check-app-json.ts` and `--sdk-ver` in the `pack` script together.
- The privacy policy ([docs/privacy.md](docs/privacy.md)) covers location and every endpoint; fill its `[TO FILL: …]` placeholders and publish it (EN + ES) before submitting.
- Icon: `public/icon.png`, 24×24, 1-bit (`npm run make:icon`). Store screenshots: [`docs/screenshots/`](docs/screenshots/).
- Never commit `routex.ehpk`, `.env.prod` or `.dev.vars`; never put a key in the app. See the monorepo [packaging guide](../../docs/packaging.md) and [submission rules](../../docs/submission.md).

## Why Routex exists

Taking the metro in an unfamiliar part of town means juggling a phone: checking the map, looking for the right entrance, watching for the stop, then finding the exit. Each look down takes your eyes off the street. Smart glasses can answer the one question that matters at each moment: *which way now, when is my train, is this my stop, which exit?* Even's built-in navigation covers walking and cycling, and none of the community G2 transit apps covered Catalunya. Routex fills that gap with Barcelona's open transit data, starting with the metro and growing toward every way to get around Catalunya.
