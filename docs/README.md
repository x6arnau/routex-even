# Routex – Design docs

> **Status:** Draft v0.1 — 2026-12-04. Design and documentation only; no feature code exists yet. Every doc below shares this status.

Routex is a walking + metro navigation HUD for the Even Realities G2 glasses, covering Catalunya with free public data. These docs describe what it does, how it looks on the glasses, how it is built and where its data comes from. The app overview is in [../README.md](../README.md); platform rules for every Even Hub app are in the monorepo [AGENTS.md](../../../AGENTS.md) and [docs/](../../../docs/README.md).

## Docs index

| Doc | What it answers | Read when |
|---|---|---|
| [product-spec.md](./product-spec.md) | Why Routex exists, who it is for, v1 scope and non-goals, feature priorities (P0 / P1 / Later), user stories, the end-to-end journey, roadmap by mode, success criteria, risks | Before anything else; when deciding whether a feature is in scope |
| [hud-design.md](./hud-design.md) | What each glasses screen (S1–S12) shows, container layout, gestures, contextual menu, ES/EN copy, glyphs, minimap and overview rendering | Designing or building any glasses screen or HUD copy |
| [architecture.md](./architecture.md) | How the phone UI, glasses HUD, engine, map renderer, storage and Cloudflare Worker fit together; code layout; provider interfaces; lifecycle and restore | Starting implementation; adding a module or a provider |
| [navigation-engine.md](./navigation-engine.md) | The journey state machine, progress snapping, off-route and reroute rules, heading sources, timing of alerts, underground progress, tunable parameters | Working on `src/engine/`, alerts or anything that reacts to GPS or time |
| [data-sources.md](./data-sources.md) | Every external API (TMB, FGC, ATM, Transitous, Valhalla/OSRM, ICGC, Photon, tiles): URLs, auth, CORS, quotas, licences, attribution, status tags | Adding or changing a data call; checking a licence or a limit |
| [api-contract.md](./api-contract.md) | The Routex Worker endpoints, normalized types (`Itinerary`, `Leg`, `Maneuver`, `Arrival`, …), response envelope, errors and cache TTLs | Building the Worker or any client code that calls it |
| [testing.md](./testing.md) | Unit, simulator, mock-GPS replay and hardware test plans; beta-build locked-phone checks; review-readiness checklist | Before a PR; before a beta or a store submission |
| [decisions.md](./decisions.md) | Architecture decision records: what was chosen, the alternatives, why; prior art; status of the open checks | Questioning a design choice; before reversing one |
| [privacy.md](./privacy.md) | What data Routex handles (location, saved places), where it goes, what is stored, permissions, privacy-policy text | Adding a permission, a data flow or an upstream API; writing the store listing |

## Suggested reading order

1. **[product-spec.md](./product-spec.md)** – scope, features and the reference journey.
2. **[hud-design.md](./hud-design.md)** – the screens S1–S12 the journey moves through.
3. **[architecture.md](./architecture.md)** – the moving parts and the code layout.
4. **[navigation-engine.md](./navigation-engine.md)** – how the journey state machine drives the screens.
5. **[api-contract.md](./api-contract.md)** – the Worker API the client depends on.
6. **[data-sources.md](./data-sources.md)** – what each Worker endpoint calls upstream.
7. **[decisions.md](./decisions.md)** – why it is built this way, and the open checks.
8. **[privacy.md](./privacy.md)** and **[testing.md](./testing.md)** – before shipping a beta or submitting for review.

Short paths: building a screen → 2, 4. Building the Worker → 5, 6, 7. Preparing a release → 8 plus the monorepo [submission rubric](../../../docs/submission.md).

## Conventions used across the docs

- **Screen IDs** S1 `home` … S12 `system` are canonical; see [hud-design.md](./hud-design.md).
- **Engine states** (`IDLE`, `PLANNING`, `READY`, `WALK`, `AT_STATION`, `WAITING`, `ON_BOARD`, `TRANSFER`, `EXITING`, `ARRIVED`, `REROUTING`, `PAUSED`) are canonical; see [navigation-engine.md](./navigation-engine.md).
- **Status tags** on external claims: **Verified** (read on the official page or live probe on 2026-12-04), **Unverified** (community source or inference), **Open check** (needs TMB keys or hardware).
- **HUD copy** is given in Spanish and English; station and street names keep their official (usually Catalan) form.

## Glossary

| Term | Meaning |
|---|---|
| **TMB** | Transports Metropolitans de Barcelona. Runs metro lines L1–L5 and L9–L11, and city buses. Its developer API (`api.tmb.cat`, needs `app_id` + `app_key`) provides the planner, iMetro, station data and GTFS |
| **FGC** | Ferrocarrils de la Generalitat de Catalunya. Runs metro lines L6, L7, L8, L12 (in v1) plus S and R commuter lines (v2). Open data without a key at `dadesobertes.fgc.cat` |
| **iMetro** | TMB's real-time metro arrivals service (`/v1/itransit/metro/estacions`): next trains per station, line and direction. Proprietary JSON, not GTFS-RT |
| **ATM / T-mobilitat** | Autoritat del Transport Metropolità; its CGIM platform at `t-mobilitat.cat` publishes integrated GTFS-RT feeds (alerts, trip updates) |
| **GTFS** | General Transit Feed Specification: the standard zip of CSV files for static schedules (stops, routes, trips, stop times; optionally entrances and pathways) |
| **GTFS-RT** | GTFS Realtime: protobuf feeds of trip updates (delays, predictions), vehicle positions and service alerts |
| **OTP** | OpenTripPlanner, an open-source multimodal journey planner. TMB's planner API states it uses OTP |
| **MOTIS / Transitous** | MOTIS is an open-source journey planner; Transitous is a free community-run MOTIS instance covering Catalunya. Routex uses it only as a fallback planner, within its non-commercial, open-source policy |
| **ICGC** | Institut Cartogràfic i Geològic de Catalunya. Provides the geocoder (`eines.icgc.cat`) and the ContextMaps vector tiles used for the minimap and overview |
| **Itinerary** | One complete route option from origin to destination, made of legs. S3 shows up to 3 |
| **Leg** | One part of an itinerary with a single mode: a `WALK` leg or a `SUBWAY` (metro) ride on one line |
| **Maneuver** | One walking instruction inside a walk leg: depart, turn, continue, stairs, lift, enter/exit station, arrive; with direction, distance and street |
| **Entrance / exit / access** | A street-level way into or out of a station. TMB calls them `accessos`; physical accesses (`fisics`) say whether it is stairs, escalator or lift. Routex says "entrance" when walking in (S6) and "exit" when leaving (S10) |
| **Transfer** | Changing from one metro line to another inside a station (S9), with corridor guidance where data exists (TMB `corresp`) |
| **HUD** | Heads-up display: the 576×288 monochrome green G2 display, driven by the Even Hub SDK through text, list and image containers |
| **Worker** | The Routex backend: a Cloudflare Worker (Hono) that holds the TMB keys, calls the upstream APIs, normalizes responses and caches them. The only backend origin the app whitelists |
| **Minimap / overview** | The heading-up 288×144 map image on S4 and the full-screen north-up map on S5 |
| **Mock GPS** | A recorded or synthetic location track replayed in development, because the simulator has no GPS and QR sideload may block real location |
