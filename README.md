# Routex

**Walk, ride the metro, arrive. Heads-up navigation for Catalunya.**

Routex is a navigation app for the [Even Realities G2](https://www.evenrealities.com/) smart glasses. It plans a walking + metro journey across Barcelona's metro network, then guides you through it on the glasses HUD: turn-by-turn on foot, which entrance to take, when the next train leaves, how many stops are left, where to change and which exit to use. You don't need to take out your phone.

> **Status: design phase (Draft v0.1, 2026-12-04).** No feature code exists yet. This README describes the planned v1. The design docs live in [`docs/`](docs/README.md).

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
- **Journey resume.** If Android kills the WebView, Routex restores your active journey on relaunch, for journeys up to 4 hours old.

Extras (also in v1):

- **Get-off and transfer alerts.** A stops-remaining countdown with a progress bar, and a "Get off at next stop" alert.
- **Saved places and recents.** Home, Work, up to 8 favourites and your last 10 destinations, all selectable from the glasses.
- **Service alerts.** Disruptions published for your lines are shown before departure and during the trip (FGC and ATM feeds; TMB metro coverage still to be confirmed).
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
| **Navigation engine** | Plain-TS journey state machine (`IDLE → … → WALK → AT_STATION → WAITING → ON_BOARD → … → ARRIVED`), route snapping, off-route detection, heading, alerts and timing (planned, `src/engine/`) |
| **Map rendering** | [ICGC ContextMaps](https://www.icgc.cat/en/Tools-and-viewers/Viewers/ContextMaps) vector tiles (OpenFreeMap fallback), decoded with `@mapbox/vector-tile` + `pbf`, drawn on an OffscreenCanvas and quantized to 4-bit greyscale for 288×144 image containers (planned, `src/map/`) |
| **Backend proxy** | [Hono](https://hono.dev/) on Cloudflare Workers. It holds the TMB keys, caches responses and normalizes every provider into one API (planned, `server/`) |
| **Data sources** | TMB API (Planner, iMetro, Transit), FGC open data (GTFS + GTFS-RT), ATM T-mobilitat alerts, Transitous (fallback planner), Valhalla / OSRM (walking), ICGC geocoder, Photon (POIs) |
| **Build tool** | Vite 8 + TypeScript 5.7 |
| **Packaging** | `@evenrealities/evenhub-cli` → `routex.ehpk` for Even Hub distribution (`--sdk-ver 0.0.16`) |

## Project status

Routex is in the **design phase**. The repo holds the `npm run create-app` scaffold and the design documentation. Start at **[docs/README.md](docs/README.md)**. Architecture decisions are recorded in [docs/decisions.md](docs/decisions.md).

Open checks before implementation (most need TMB API keys or hardware):

1. Does the TMB `planner/plan` return FGC legs, and do its walking legs contain OTP `steps` (`relativeDirection`, `streetName`)?
2. What do the TMB station `accessos` / `fisics` endpoints contain, and can they be matched to planner station ids?
3. Which lines does iMetro cover? Does it cover L9 and L10?
4. Are TMB metro alerts in the ATM GTFS-RT alerts feed?
5. Which FGC lines appear in the FGC GTFS-RT feed, and does its PHP-warning prefix persist?
6. Does SDK location keep updating with the phone locked (beta build)?
7. Is `AppLocation.heading` present while walking, and does the phone-compass permission prompt appear inside the Even app?

## Structure

```
routex/
├── index.html              # Vite entry
├── app.json                # Even Hub manifest (permissions: [] until features land)
├── package.json
├── vite.config.ts
├── tsconfig.json
├── .gitignore
├── README.md
├── docs/                   # Design docs: start at docs/README.md
├── public/
│   └── icon.png            # planned: 24×24 1-bit icon, required before publishing
├── src/
│   ├── main.tsx            # React entry; side-effect-imports glasses-main
│   ├── App.tsx             # Phone UI (even-toolkit/web)
│   ├── app.css             # Tailwind + even-toolkit theme imports
│   ├── glasses-main.ts     # HUD bootstrap (bridge + event loop)
│   ├── glasses/
│   │   ├── types.ts        # Layout + view state types
│   │   ├── utils.ts        # Text alignment helpers
│   │   ├── view.ts         # Layout descriptor + render state builder
│   │   ├── session.ts      # Bridge wrapper (create / rebuild / upgrade)
│   │   ├── screens/        # planned: one module per screen (S1 home … S12 system)
│   │   ├── menu.ts         # planned: contextual menu items
│   │   └── input.ts        # planned: gesture normalization
│   ├── phone/              # planned: Search, Places, RoutePreview, Settings, Licences
│   ├── engine/             # planned: journey state machine, progress, off-route, heading, alerts, timing
│   ├── map/                # planned: tile fetch + cache, render, 4-bit quantize, minimap, overview
│   ├── data/               # planned: provider interfaces, Worker client, ICGC geocoder
│   ├── store/              # planned: localStorage keys, journey store, places, settings
│   ├── location/           # planned: SDK location wrapper, mock-GPS replay for dev
│   └── i18n/               # planned: es.ts, en.ts
├── shared/                 # planned: normalized types shared by client and Worker
├── server/                 # planned: Cloudflare Worker (Hono): routes, providers, cache, CORS
├── wrangler.toml           # planned
├── .dev.vars.example       # planned
└── .env.example            # planned
```

## Getting Started

```bash
# 1. Install dependencies
npm install

# 2. Start the Vite dev server (0.0.0.0:5173)
npm run dev

# 3. (Optional) With `npm run dev` running, open the Even Hub Simulator
#    in another terminal. The simulator has no GPS: a mock-GPS replay is planned.
npm run emulator

# 4. Print a QR code and scan it with the Even App to load Routex on your glasses
npm run qr

# 5. Production build (tsc + vite build)
npm run build

# 6. Package for distribution
npm run pack       # outputs routex.ehpk

# Planned, once the Worker exists (server/ + wrangler.toml):
# npm run server   # wrangler dev --port 3001 --ip 0.0.0.0
# npm run dev      # becomes: QR + Vite + Worker together (concurrently)
```

### Worker secrets (planned)

Routex calls the TMB API only through its own Worker, so the keys never ship in the app.

1. Register at [developer.tmb.cat](https://developer.tmb.cat), create an application, and copy its `app_id` and `app_key`.
2. Copy `.dev.vars.example` to `.dev.vars` and fill in `TMB_APP_ID` and `TMB_APP_KEY`. The local Worker (`wrangler dev`) reads them from there. Add `.dev.vars` to `.gitignore` when the Worker lands.
3. In production, set them with `wrangler secret put TMB_APP_ID` and `wrangler secret put TMB_APP_KEY`.
4. Copy `.env.example` to `.env` and set `VITE_WORKER_URL` to the deployed Worker. In dev, Vite proxies the API paths to `127.0.0.1:3001`.

**Never put TMB keys (or any other secret) in the app bundle or in `.env`.** Anyone can extract an `.ehpk`.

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
- Declare every permission the app uses in `app.json` (an array of `{ name, desc }`, plus `whitelist` for `network`). Routex will need `location`, and `network` whitelisting the Worker origin, `https://eines.icgc.cat`, `https://geoserveis.icgc.cat` and `https://tiles.openfreemap.org`. The privacy policy must cover location and every third-party endpoint.
- Add a 24×24 monochrome icon at `public/icon.png` before publishing.
- Upload with `evenhub create routex.ehpk --name "Routex" --tagline "..." --icon public/icon.png` for the first build, then `evenhub upload routex.ehpk -m "..."`.
- Test the locked-phone behaviour with a beta build (phone locked for 5 minutes) before submitting.
- See the monorepo's [packaging guide](../../docs/packaging.md) and [submission rules](../../docs/submission.md).

## Why Routex exists

Taking the metro in an unfamiliar part of town means juggling a phone: checking the map, looking for the right entrance, watching for the stop, then finding the exit. Each look down takes your eyes off the street. Smart glasses can answer the one question that matters at each moment: *which way now, when is my train, is this my stop, which exit?* Even's built-in navigation covers walking and cycling, and none of the community G2 transit apps covered Catalunya. Routex fills that gap with Barcelona's open transit data, starting with the metro and growing toward every way to get around Catalunya.
