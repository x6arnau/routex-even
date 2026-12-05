# Routex

**Walk, ride the metro, arrive. Heads-up navigation for Catalunya.**

Routex is a navigation app for the [Even Realities G2](https://www.evenrealities.com/) smart glasses. It plans a walking + metro journey across Barcelona's metro network, then guides you through it on the glasses HUD: turn-by-turn on foot, which entrance to take, when the next train leaves, how many stops are left, where to change and which exit to use. You don't need to take out your phone.

> **Status: in implementation (v1, 2026-12-04).** The HUD, the navigation engine and the Worker (planner + stations) run in the simulator with mocked GPS; see [Project status](#project-status). The design docs live in [`docs/`](docs/README.md).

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

## Tech Stack

| Layer | Tech |
| --- | --- |
| **Glasses HUD** | Raw `@evenrealities/even_hub_sdk` 0.0.16 (TypeScript). Direct container rendering, no framework. Text measured with `@evenrealities/pretext` |
| **Phone UI** | React 19 + Vite + Tailwind CSS + [`even-toolkit`](https://github.com/fabioglimb/even-toolkit): search, saved places, route preview, settings, licences |
| **Navigation engine** | Plain-TS journey state machine (`IDLE → … → WALK → AT_STATION → WAITING → ON_BOARD → … → ARRIVED`), route snapping, off-route detection, heading, alerts and timing (`src/engine/`) |
| **Map rendering** | [ICGC ContextMaps](https://www.icgc.cat/en/Tools-and-viewers/Viewers/ContextMaps) vector tiles (OpenFreeMap fallback), decoded with `@mapbox/vector-tile` + `pbf`, cached in IndexedDB (200 tiles, street layer only), rasterised straight into 16 grey levels (a small software rasteriser, byte-identical everywhere) and sent as 8-bit greyscale PNG to the 288×144 minimap and the 2×2 overview containers (`src/map/`, `src/runtime/map-frames.ts`) |
| **Backend proxy** | [Hono](https://hono.dev/) on Cloudflare Workers. It holds the TMB keys, caches responses and normalizes every provider into one API (`server/`; `/v1/health`, `/v1/plan`, `/v1/stations/:id/exits` and `/transfers` so far) |
| **Data sources** | TMB API (Planner, iMetro, Transit), FGC open data (GTFS + GTFS-RT), ATM T-mobilitat alerts, Transitous (fallback planner), Valhalla / OSRM (walking), ICGC geocoder, Photon (POIs) |
| **Build tool** | Vite 8 + TypeScript 5.7 |
| **Packaging** | `@evenrealities/evenhub-cli` → `routex.ehpk` for Even Hub distribution (`--sdk-ver 0.0.16`) |

## Project status

Routex is **in implementation** (v1, validated in the Even Hub simulator with mocked GPS). Done so far: tooling and simulator facts (slice 0), the HUD shell with every screen (1), the navigation engine and runtime on the happy path (2), the Cloudflare Worker with the TMB planner, station exits/transfers, station index and recorded fixtures (3), live arrivals and "only just" (4), walking guidance with rerouting: smoothing, off-route detection, turn-around, heading, the Valhalla → OSRM `/v1/walk` route and the Transitous `/v1/plan` fallback (5), and stations and transit (6): entrance and exit choice (approach side, optional lift preference), FGC exits from OpenStreetMap, the underground heuristic, assumed boarding with undo, on-board corrections, the get-off alert and in-station vs street transfers, resume and lifecycle (7): the active journey saved eagerly, restored after a cold start (≤ 4 h) with a "Resuming route" card and a stop check on the metro, foreground/exit events, a location watchdog and keep-alive during a journey, and the phone UI (8): search (ICGC + Photon POIs through `/v1/geocode/poi`), places, route preview with "Start on glasses", settings (language, lift preference, compass opt-in) and licences, and map images (9): the heading-up minimap on S4/S6 and the S5 overview (three zoom levels) from ICGC vector tiles with the OpenFreeMap fallback, an IndexedDB tile cache, redraws only past the 4 px / 6° / 3 s thresholds, only changed overview tiles resent, and the text-only fallback (S4t/S5t) with recovery probes when image sends fail, and service alerts and re-plan (10): `/v1/alerts` merging TMB metro alerts from ATM / T-mobilitat and FGC GTFS-RT alerts, `[!]` flags on route options, the P2 / P6 alert banners during a trip, the alert detail (menu item 4) and the re-plan list (menu item 2, or automatically when a line ahead is suspended or the train is lost), switching to the chosen route mid-journey. Start at **[docs/README.md](docs/README.md)**; decisions are in [docs/decisions.md](docs/decisions.md).

Open checks 1–5 were answered on 2026-12-04 with the TMB keys ([results](docs/data-sources.md#results-2026-12-04)): the planner returns FGC L6/L7/L8/L12 legs with `mode=SUBWAY,WALK` and full OTP walking `steps`; `accessos`/`fisics` match planner stops; iMetro has no L9/L10 trains; TMB metro alerts are in the ATM feed; FGC GTFS-RT covers both networks. Still open (hardware, beta build):

6. Does SDK location keep updating with the phone locked?
7. Is `AppLocation.heading` present while walking, and does the phone-compass permission prompt appear inside the Even app?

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
├── scripts/                # check-bundle, check-app-json, record-fixtures, record-tiles, data/ (station index)
├── tests/                  # unit/, phone/ (jsdom), worker/, hud/ (simulator), fixtures/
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

# 5. Tests
npm run typecheck      # client + Worker
npm test               # unit (engine, HUD, client) + phone UI components (jsdom)
npm run test:worker    # Worker adapters, routes, cache (recorded fixtures, no network)
npm run test:hud -- --scenario happy-path --lang es,en   # simulator scenarios
npm run test:hud -- --scenario phone-search,phone-places,phone-settings,phone-licences --lang es,en
                       # phone UI + HUD together (WebView screenshots: tests/hud/out/phone-*/)
npm run test:hud -- --scenario map-minimap,map-still,map-overview,map-overview-return,map-fallback --lang es,en
                       # map images: minimap thresholds, overview tiles, text-only fallback + probes

# 6. Builds
npm run build          # dev-mode check build + bundle check
npm run pack           # build:prod + evenhub pack → routex.ehpk (needs .env.prod and a real
                       # Worker origin in app.json; refuses the REPLACE_ME placeholder)
```

Data scripts (need `.dev.vars` for TMB; output is redacted): `npm run data:tmb` and `npm run data:fgc` rebuild `server/data/stations.json` and `server/data/fgc-patterns.json`; `npm run fixtures:record` re-records the TMB fixtures and goldens under `tests/fixtures/` (`-- --realtime` records the iMetro and FGC GTFS-RT samples and the plan sets recorded with them); `npm run data:fgc-coverage` is a manual live probe of the FGC line inference (two FGC open-data requests). `npm run fixtures:tiles` records (once) and prunes the map tile fixtures in `tests/fixtures/tiles` (no keys; dev runs with a scenario use them through `tiles=fixtures`, so the simulator never hits ICGC or OpenFreeMap).

### Worker secrets

Routex calls the TMB API only through its own Worker (`server/`, Hono on Cloudflare Workers), so the keys never ship in the app.

1. Register at [developer.tmb.cat](https://developer.tmb.cat), create an application, and copy its `app_id` and `app_key`.
2. Copy `.dev.vars.example` to `.dev.vars` and fill in `TMB_APP_ID` and `TMB_APP_KEY`. The local Worker (`npm run server`, `wrangler dev`) reads them from there.
3. Production: `npx wrangler secret put TMB_APP_ID` and `npx wrangler secret put TMB_APP_KEY`, then `npm run deploy:worker`. Serve the Worker from a **custom domain** (recommended), because the Workers Cache API does nothing on `*.workers.dev`. If you keep the `*.workers.dev` URL, run `npx wrangler kv namespace create ROUTEX_CACHE` and uncomment the `ROUTEX_CACHE` binding in `wrangler.toml` with that id before deploying ([architecture §9.3](docs/architecture.md#93-caching)).
4. Copy `.env.prod.example` to `.env.prod` and set `VITE_WORKER_URL` to the deployed Worker origin; put the same origin in the `network` whitelist of `app.json` (replacing `REPLACE_ME`). `npm run check:app-json` warns about a `*.workers.dev` origin without the KV binding. `npm run dev` ignores `VITE_WORKER_URL` and uses the Vite proxy.

**Never put TMB keys (or any other secret) in the app bundle or in `.env`.** Anyone can extract an `.ehpk`. `scripts/check-bundle.ts` fails the build if `app_key=` or the secret names reach `dist/`.

## Data sources & attribution

- **TMB** (Transports Metropolitans de Barcelona): journey planner, iMetro live arrivals, stations, accesses and transfers. Routex cites the source and the date of last update.
- **FGC** (Ferrocarrils de la Generalitat de Catalunya): GTFS and GTFS-RT, CC BY 4.0.
- **ATM / T-mobilitat**: GTFS-RT service alerts. Routex cites the source and the date of last update.
- **Transitous**: fallback journey planner ([sources](https://transitous.org/sources/)).
- **ICGC** (Institut Cartogràfic i Geològic de Catalunya): geocoder and ContextMaps vector tiles, CC BY 4.0.
- **OpenStreetMap** contributors (ODbL), via Photon, Valhalla / OSRM (FOSSGIS) and OpenFreeMap.

Each source's endpoints, licence, limits and verification status are in **[docs/data-sources.md](docs/data-sources.md)**. Credits are always reachable from the phone's Licences screen.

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

- The SDK is pinned to an exact version (`0.0.16`). When you upgrade it, update `min_sdk_version` in `app.json` and `--sdk-ver` in the `pack` script to match.
- Declare every permission the app uses in `app.json` (an array of `{ name, desc }`, plus `whitelist` for `network`). Routex declares `location`, and `network` whitelisting the Worker origin, `https://eines.icgc.cat`, `https://geoserveis.icgc.cat` and `https://tiles.openfreemap.org`. The privacy policy must cover location and every third-party endpoint.
- Add a 24×24 monochrome icon at `public/icon.png` before publishing.
- Upload with `evenhub create routex.ehpk --name "Routex" --tagline "..." --icon public/icon.png` for the first build, then `evenhub upload routex.ehpk -m "..."`.
- Test the locked-phone behaviour with a beta build (phone locked for 5 minutes) before submitting.
- See the monorepo's [packaging guide](../../docs/packaging.md) and [submission rules](../../docs/submission.md).

## Why Routex exists

Taking the metro in an unfamiliar part of town means juggling a phone: checking the map, looking for the right entrance, watching for the stop, then finding the exit. Each look down takes your eyes off the street. Smart glasses can answer the one question that matters at each moment: *which way now, when is my train, is this my stop, which exit?* Even's built-in navigation covers walking and cycling, and none of the community G2 transit apps covered Catalunya. Routex fills that gap with Barcelona's open transit data, starting with the metro and growing toward every way to get around Catalunya.
