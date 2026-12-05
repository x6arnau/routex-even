# Routex – Product specification

> **Status:** v1.0 — 2026-12-05 (Routex 0.1.0). F01–F17 are implemented and validated in the Even Hub simulator with mocked data and GPS (status per feature in [§5](#5-feature-list)); the success criteria in §9 are measured on hardware with the [beta checklist](./beta-checklist.md).
> **Scope of this doc:** what Routex is for, who uses it, what v1 contains, and how we judge success. How the HUD looks is in [hud-design.md](./hud-design.md); how it is built is in [architecture.md](./architecture.md) and [navigation-engine.md](./navigation-engine.md); where the data comes from is in [data-sources.md](./data-sources.md).

## Contents

1. [Vision and problem](#1-vision-and-problem)
2. [Target users](#2-target-users)
3. [v1 scope](#3-v1-scope)
4. [Non-goals](#4-non-goals)
5. [Feature list](#5-feature-list)
6. [User stories and acceptance criteria](#6-user-stories-and-acceptance-criteria)
7. [End-to-end journey walkthrough](#7-end-to-end-journey-walkthrough)
8. [Roadmap by mode](#8-roadmap-by-mode)
9. [Success criteria](#9-success-criteria)
10. [Risks](#10-risks)
11. [Open checks](#11-open-checks)

---

## 1. Vision and problem

**Vision.** Google-Maps-style door-to-door navigation for Catalunya, shown on the Even Realities G2 glasses so the phone can stay in the pocket. Free public data only.

**The problem.**

| Today | Pain |
|---|---|
| Walking directions live on the phone screen | Head down at every junction; hard while carrying bags or in a crowd |
| Metro trips need several apps or signs | Which entrance, which platform direction, when the next train is, where to change, which exit: all looked up separately |
| Underground there is no GPS | Phone apps lose the user between stations; missed stops are common for visitors |
| Even's built-in Navigate covers walking and cycling only | No public transport on the glasses, and no Catalunya transit app exists among the ~50 community G2 navigation/transit apps (see [decisions.md](./decisions.md#prior-art-community-unverified-unless-noted)) |

**What Routex does.** One glanceable HUD that carries the user through the whole trip: walk to the right station entrance, see live arrivals, ride with a stops-remaining countdown and a get-off alert, change lines, take the right exit, and walk the last metres.

**Design principles.**

- **Text and arrow first, map second.** Distance, street and next action are native text; the minimap is a bonus image with a text-only fallback. A glance should take under a second.
- **Never a black screen.** Every state (no GPS, no network, first run, error) has a screen ([S12](./hud-design.md)).
- **Glasses-only operation once a trip has started.** Destination search is on the phone; everything after route selection works with temple or ring gestures alone, also with the phone locked.
- **Honest data.** Live times are labelled live; scheduled times are labelled scheduled; every data source is credited with its update date.

---

## 2. Target users

### Persona A — Marta, Barcelona commuter

| | |
|---|---|
| Profile | 34, lives in Sant Andreu, works near Diagonal; metro twice a day, plus walking errands |
| Language | Spanish (reads Catalan station names natively) |
| Knows | The network, her usual lines |
| Wants | Live next-train times before she reaches the platform; disruption warnings before she leaves; a nudge to get off when she is reading or talking; one-tap "Home" from the glasses |
| Does not want | Turn-by-turn on routes she knows by heart, or a phone in her hand on a crowded platform |
| Key features | Saved places, live arrivals, service alerts, get-off alert, "only just / run" warning |

### Persona B — Tom, visitor

| | |
|---|---|
| Profile | 41, three-day visit from the UK, staying near Plaça d'Espanya |
| Language | English; Catalan names are unfamiliar |
| Knows | Nothing about the network or the streets |
| Wants | Walking turn-by-turn to the right entrance; which direction to take; where to change; which exit puts him next to the sight; recent destinations to get back to the hotel |
| Does not want | To stop in the street to read a phone map; to come up the wrong exit and walk around a block |
| Key features | Destination search, route options, walking turn-by-turn, entrance/exit guidance, transfer guidance, stops-remaining countdown, recent destinations |

**Both personas** wear G2 glasses paired to a phone with the Even Realities App and mobile data. Neither relies on Routex for safety-critical or emergency routing (see [Non-goals](#4-non-goals)).

---

## 3. v1 scope

| Dimension | v1 |
|---|---|
| Region | Catalunya. In practice the metro network is the Barcelona area; walking works anywhere in Catalunya |
| Modes | **Walking** and **metro** |
| "Metro" means | TMB **L1, L2, L3, L4, L5, L9, L10, L11** (including the L9/L10 branches) and FGC **L6, L7, L8, L12** |
| Not metro in v1 | FGC S-lines and R-lines (including "Metro del Vallès" in Sabadell/Terrassa), Rodalies, TRAM, buses, funiculars |
| Itineraries | Walk-only or walk + metro, up to 3 options per search |
| Languages | HUD and phone UI in Spanish and English (`supported_languages: ["es","en"]`). Station and street names keep their official form, usually Catalan |
| Devices | G2 glasses + iOS or Android phone with the Even Realities App (SDK 0.0.16 → Even App floor 2.2.10) |
| Data | Free public APIs only, called through the Routex Worker; no paid APIs, no user accounts |
| Platform | Even Hub app (`com.x6arnau.routex`), phone UI in React + even-toolkit, glasses HUD in plain TypeScript |

---

## 4. Non-goals

| Non-goal | Why |
|---|---|
| Emergency routing, evacuation or safety guidance | Even Hub review rule: "No medical diagnosis, financial advice or emergency routing". The store listing and the in-app Licences/About screen say Routex is not for emergencies |
| Modes beyond walk + metro in v1 | See the [roadmap](#8-roadmap-by-mode). Itineraries that need a bus, tram or train leg are not offered in v1 |
| Coverage outside Catalunya | Data sources (ICGC, TMB, FGC) are Catalan; the geocoder is bounded to Catalunya |
| Alerts when Routex is closed | The platform has no push notifications: plugins are foreground-only on the glasses. Alerts work only while Routex is open |
| Offline maps and offline routing | Needs network for planning, real time and tiles. Cached data is used only to survive short outages |
| Accounts, cloud sync, social features | No login. Saved places live on the phone (`localStorage`) |
| Fare purchase, ticket validation, T-mobilitat integration | Out of scope; see "Later / considered" |
| Replacing official information | Routex shows operator data with attribution; it does not publish its own disruption information |

---

## 5. Feature list

Priority legend: **P0** = MVP, must ship in the first beta; **P1** = in v1, user-selected extras; **Later** = considered, not in v1.

| ID | Feature | Priority | Screens | Summary | Main data |
|---|---|---|---|---|---|
| F01 | Destination search on the phone | P0 | phone Search, S1 | Address and place search with autocomplete; POIs (e.g. "Sagrada Família") included. Results bounded to Catalunya | ICGC geocoder, Photon POIs (via Worker) |
| F02 | Walk + metro itineraries, up to 3 options | P0 | S3, phone RoutePreview | Ranked options with total time, lines, walking time, departure | TMB planner (Worker `/plan`); Transitous as fallback |
| F03 | Walking turn-by-turn | P0 | S4, S5 | Next maneuver arrow, distance, street, ETA; heading-up minimap; north-up overview on click; announcements at 200 m / 50 m / now | Valhalla or OSRM (Worker `/walk`), ICGC ContextMaps tiles |
| F04 | Station entrance and exit guidance | P0 | S6, S10 | Which entrance to walk to; which exit to take, with kind (stairs/escalator/lift) | TMB `accessos`/`fisics`; OSM `railway=subway_entrance` for FGC |
| F05 | Live metro arrivals when approaching the station | P0 | S6, S7 | Next trains for the planned line and direction, refreshed every 15–20 s; "scheduled" label when no live data | TMB iMetro, FGC GTFS-RT |
| F06 | Walking reroute when off-route | P0 | S4, S12 | Automatic new walking route after sustained deviation; re-plan the trip if the planned train will be missed | Worker `/walk`, `/plan` |
| F07 | Resume active journey after cold start | P0 | S12 → active screen | Android may kill the WebView; on relaunch the journey resumes if it is ≤ 4 h old | `localStorage` |
| F08 | Root page, first run and system states | P0 | S1, S12 | Home list; root double-tap opens the system exit dialog; GPS/network/first-run/error screens | — (platform rules) |
| F09 | Attribution and licences | P0 | phone Licences, S11 | Credit every source with its update date (TMB, FGC, ICGC, OSM, routers) | Source metadata from Worker envelope |
| F10 | Bilingual HUD and phone UI (ES/EN) | P0 | all | Follows the user's language; falls back to English | `i18n/es.ts`, `i18n/en.ts` |
| F11 | Get-off and transfer alerts + stops-remaining countdown | P1 | S8, S9 | Countdown of stops; "Get off at next stop" when the train leaves the stop before the alighting stop; manual "I'm here / next stop" confirm underground | Planner intermediate stops, iMetro/schedule |
| F12 | Saved places and recent destinations | P1 | S1, S2, phone Places | Home, Work and up to 8 favourites, plus the last 10 destinations; all selectable on the glasses | `localStorage` |
| F13 | Service alerts on the route | P1 | S3, S12 banner, menu "Alerts" | Disruptions on the planned lines, before departure and during the trip | ATM GTFS-RT alerts, FGC GTFS-RT alerts (Worker `/alerts`) |
| F14 | "Only just / run" warning + next train | P1 | S6, menu "Next train" | Warns when walk ETA + 60 s buffer exceeds the departure; offers the next train and re-times the trip | Walk ETA + `/realtime` |
| F15 | Transfer guidance inside stations | P1 | S9 | "Change to L5 → Vall d'Hebron", corridor hint, next trains on the new line | TMB `corresp`, planner transfer legs |
| F16 | Navigation contextual menu | P1 | S4–S10 | Overview, Reroute, Next train, Alerts, End route (itemIDs 1–5) | — |
| F17 | Phone-compass heading (opt-in) | P1 | S4, phone Settings | When walking slowly or standing, use the phone compass after the user enables it; otherwise GPS course, then north-up | `DeviceOrientationEvent` |
| L01 | Step-free / accessible routing | Later | — | Routes that avoid stairs; lift-only exits | Needs pathway data (TMB GTFS `pathways.txt` unverified) |
| L02 | Best carriage / door for exit or transfer | Later | — | "Board the front of the train" | No open data found; manual curation |
| L03 | Voice destination search | Later | — | Speak a destination into the glasses mic | `g2-microphone` + speech-to-text via proxy |
| L04 | Share ETA | Later | — | Send a live ETA link to a contact | Backend + privacy policy changes |
| L05 | Crowding indicator | Later | — | How busy the next train is | Data probably unavailable |
| L06 | Fares and zones | Later | — | Ticket type and price | Low value on the HUD |
| L07 | Offline basics | Later | — | Cached station graph, exits, timetables | Build-time extracts |
| L08 | "Leave now" reminder | Later | — | Time-to-leave nudge | Only works while app is open (no push) |

Features F01–F17 are in v1. L01–L06 are the explicitly excluded candidates; L07–L08 were considered and deferred.

### v1 status (2026-12-05)

Every feature is implemented. "Simulator" means validated with mocked data and a mocked GPS in Even Hub simulator 0.9.5 (HUD scenarios in [testing §4.4](./testing.md#44-final-scenario-list-v1-2026-12-05)); "Hardware" lists what only the [beta checklist](./beta-checklist.md) can confirm.

| ID | Status | Where it is checked | Hardware still to confirm |
|---|---|---|---|
| F01 | Done | `phone-search`; phone tests | — |
| F02 | Done (TMB planner; Transitous on failure) | `happy-path`, `rec-*`, Worker tests | — |
| F03 | Done (TMB `steps`, Valhalla → OSRM for reroutes; minimap + 3-zoom overview) | `walk-swipe`, `map-*` | Image rendering and timings (B2 #4–#5) |
| F04 | Done (TMB accesses; FGC from the OSM extract; lift preference) | `s10-lift`, `fgc-ft3-exit` | — |
| F05 | Done (iMetro, FGC GTFS-RT; L9/L10 scheduled) | `fgc-l6`, `l9-scheduled` | FGC line inference against live trains (B2 #12) |
| F06 | Done (reroute with back-off; re-plan when a train is lost or a line is suspended) | `offroute`, `offroute-fail`, `turn-around`, `replan` | Real-GPS off-route behaviour (field tests) |
| F07 | Done (≤ 4 h, stop check on board) | `resume-*`, `lifecycle` | Android cold restart (B2 #9) |
| F08 | Done | `root-exit`, `gallery` | Exit dialog + image channel (B2 #10) |
| F09 | Done (boot card, S11, phone Licences) | `phone-licences` | — |
| F10 | Done (ES / EN, follows the phone or the setting) | every scenario in ES and EN | Text fit with the real font |
| F11 | Done (incl. assumed boarding underground) | `s8-getoff`, `s8-assumed`, `checkpoint-onboard-getoff` | Underground heuristic with real GPS (B2 #6–#7) |
| F12 | Done | `phone-places` | — |
| F13 | Done (ATM for TMB lines, FGC GTFS-RT) | `alerts-*`, `alert-detail` | L9/L10 alert codes on a live alert (B2 #13) |
| F14 | Done | `approach-tight` | — |
| F15 | Done (in-station vs street transfers, curated corridor hints) | `s9-transfer`, `checkpoint-transfer` | — |
| F16 | Done (items 1–5) | `alerts-demo`, `replan`, `approach-tight` | — |
| F17 | Done (opt-in, iOS re-tap after restart) | `phone-settings`; unit tests | Open check 7 (B2 #3) |

---

## 6. User stories and acceptance criteria

Thresholds are the engine defaults; they are tunables documented in [navigation-engine.md](./navigation-engine.md). Screen copy is illustrative; final strings live in [hud-design.md](./hud-design.md).

### P0

**F01 — Destination search**
*As Tom, I want to type "Sagrada" on my phone and pick the basilica, so that I don't need to know the address.*

- Given the phone UI is open, when I type ≥ 3 characters, then autocomplete suggestions (addresses and POIs, Catalunya only, biased to my position) appear, and responses that arrive after a newer query are discarded.
- Given I pick a suggestion, when the planner returns, then route options appear on the phone and on the glasses (S3).
- Given the geocoder fails, then the phone shows an error with a retry, and the glasses stay on their current screen.
- *Implemented (slice 8):* ICGC (direct) and the Worker's Photon POIs run in parallel; the first to answer is shown at once and the other is merged in when it arrives; when only one fails, the other's results are shown with a "some results may be missing" note. Complete answers are cached for the session (retyping a query does not refetch). Results are biased to the glasses' last fix, rounded to ~100 m (ICGC) / ~1 km (Photon). A pick plans on the glasses (S3) and the phone shows the same options in Route ("Start on glasses" = a click on S3); a route already running on the glasses is never replaced from the phone (End route first). Each result can also be saved as Home, Work or a favourite.

**F02 — Route options**
*As Marta, I want up to three walk + metro options, so that I can choose between fewer changes and less time.*

- Given a destination, when planning succeeds, then S3 lists 1–3 options, each with total time, lines in order and walking time (e.g. `22min · L3 » L5 · 7min walk` / `22min · L3 » L5 · 7min a pie`).
- Given an option needs a mode outside v1 (bus, tram, Rodalies, FGC S/R), then it is not shown.
- Given no metro option is useful, then a walk-only option is shown.
- Given I swipe on S3, then the highlight moves; when I click, then that route starts (READY → WALK).

**F03 — Walking turn-by-turn**
*As Tom, I want the next turn, its distance and the street name in view, so that I can walk without looking at my phone.*

- Given a walk leg, then S4 shows the maneuver arrow, distance to it, street name, clock, and remaining distance and time.
- Given I approach a maneuver, then it is announced at 200 m, 50 m and "now".
- Given the image channel works, then a heading-up minimap is shown bottom-right; given it fails, then S4 still works as text only.
- Given I click on S4, then S5 (north-up overview with ETA) is shown; clicking again returns to S4.

**F04 — Entrance and exit guidance**
*As Tom, I want to know which entrance to walk to and which exit to take, so that I come up on the right side of the street.*

- Given the next leg is a metro ride, then the walk leg ends at a named entrance and S6 shows its name and kind (stairs/escalator/lift) when available.
- Given the train approaches my alighting station, then S10 shows the exit to use (e.g. `Exit via: Provença (lift)`), chosen as the exit closest to the next walk leg.
- Given no exit data exists for the station, then S10 says "Follow exit signs to <street>" and the walk leg starts from the station centre.

**F05 — Live arrivals on approach**
*As Marta, I want the next trains when I am about 300 m from the entrance, so that I know whether to hurry.*

- Given I am within 300 m of the planned entrance, then S6 shows the next 2 arrivals for my line and direction.
- Given I am on S6, S7 or S9, then arrivals refresh every 15–20 s; on other screens no real-time requests are made.
- Given live data is unavailable for the line or the request fails, then scheduled times are shown with a "scheduled" label.

**F06 — Walking reroute**
*As Tom, I want Routex to notice when I take a wrong turn, so that I get back on track without doing anything.*

- Given I am walking, when my distance to the route exceeds max(25 m, GPS accuracy) for ≥ 4 s, then a new walking route is requested and S4 shows "Rerouting…".
- Given a reroute just happened, then no new reroute is requested for 15 s.
- Given the new walk makes me miss the planned train, then the trip is re-planned and the new departure is shown.
- *Implemented (slice 10, F02 re-plan):* when the departure is lost with no train within 20 min (or one that delays the trip by > 10 min), or a line ahead is suspended, Routex asks `/plan` from the current position in the background (at most once a minute, 5 times per journey) and shows `Otra ruta disponible · Menú: Recalcular`; the options open from menu item 2. A reroute whose new walk to the station is more than 5 min longer than the planned one asks too (walk-growth trigger).
- Given I pick "Reroute" (menu item 2), then a reroute runs immediately (at most once per 5 s, `REROUTE_MANUAL_MIN_S`).

**F07 — Resume after cold start**
*As Marta on Android, I want my trip to continue if the phone killed the app, so that I don't have to search again.*

- Given an active journey is saved and is ≤ 4 h old, when Routex starts cold, then it resumes in the right state and screen after a GPS fix (S12 `resuming` card, `Retomando ruta...` / `Resuming route...`, for up to 10 s meanwhile).
- Given the saved journey is > 4 h old or ARRIVED, then Routex starts on S1 and discards it.
- Given the journey was mid-ride, then it resumes on S8 with schedule-based progress (`~`) and asks to confirm the estimated stop (`¿Próxima correcta? Clic: sí` / `Next stop right? Click: yes`); if the ride should have ended more than 5 min ago, it resumes on S9/S10 asking `¿Ya bajaste?`.
- Given the saved journey is unreadable (corrupt, old schema), then Routex starts on S1 without an error. (Slice 7.)

**F08 — Root page, first run, system states**

- Given I am on S1, when I double-tap, then the system exit dialog opens (`shutDownPageContainer(1)`).
- Given first launch with no saved places, then S1 still offers "Search on phone" and S12 explains: "Open Routex on your phone to save Home".
- Given no GPS fix, no network or an error, then S12 shows the state and what to do; the app never shows an empty screen.

**F09 — Attribution and licences**

- Given any data is displayed, then the phone Licences screen credits its source (TMB, FGC, ICGC, OpenStreetMap contributors, OpenMapTiles, router) with the data's last-update date.
- Given a route finishes, then S11 shows a one-line source credit.
- *Implemented (slice 8):* phone Settings → Licences: MIT licence, one entry per data provider in NOTICE (TMB and FGC with their update dates, ATM, ICGC, OpenStreetMap / ODbL, FOSSGIS Valhalla / OSRM, Transitous, Photon), the coverage limits and the not-for-emergencies statement. Route preview credits the planner with the plan's update time (`Source: TMB · upd. 18:05`, as the HUD S3 detail line). The TMB / FGC / OSM dates are checked against the data files' metadata by a unit test.

**F10 — Bilingual UI**

- Given the user's language is Spanish, then HUD and phone UI copy is Spanish; otherwise English.
- Given any language, then station and street names are shown in their official form.
- *Implemented (slice 8):* phone Settings → Language: Phone (default: Spanish when the phone language is Spanish, else English), Español, English. The HUD and the phone UI switch at once and the choice persists.

### P1

**F11 — Get-off and transfer alerts, stops countdown**
*As Tom, I want a countdown of stops and a clear "get off at the next stop", so that I don't miss my station underground.*

- Given I am on board (S8), then I see the next stop, stops remaining and a progress bar.
- Given the train departs the stop before my alighting or transfer stop, then S8 shows "Get off at next stop: <station>".
- Given there is no GPS underground, then progress follows live or scheduled times, and a click ("I'm here / next stop") corrects it.

**F12 — Saved places and recents**
*As Marta, I want to pick "Home" on the glasses, so that I can start the trip without the phone.*

- Given I saved Home, Work and favourites on the phone (up to 8 favourites), then S1 → S2 lists them; clicking one plans a route to it.
- Given I completed trips, then the last 10 distinct destinations appear under "Recent", newest first.
- Given I delete a place on the phone, then it disappears from S2 the next time S2 is built.
- *Implemented (slice 8):* phone Places: Home and Work (set or change through the search picker, remove), up to 8 favourites, the last 10 recents (remove one, clear all); tapping one plans a route. Every change rebuilds S1/S2 at once if they are on screen.

**F13 — Service alerts**
*As Marta, I want to see disruptions on my lines before I leave, so that I can choose another option.*

- Given an active alert affects a line in an option, then S3 marks that option and the alert header is readable via menu item 4 "Alerts".
- Given an alert for my route appears during the trip, then an S12 banner shows it once; it is not repeated unless it changes.
- Given the alerts source is unavailable, then no banner is shown and the phone notes "Alerts unavailable".
- *Implemented (slice 10):* `/v1/alerts` merges TMB metro alerts (ATM / T-mobilitat) and FGC alerts; the HUD polls it every 60 s for the lines of the options (S3), of the legs still ahead (journey) or every v1 line (S1). S3 marks options `[!]` and names the most severe alert; during the trip a severe alert on a line ahead is a P2 banner `[!] L5: … · Menú: Recalcular` and proposes another route, a minor one a P6 banner; each once per alert (again only if it becomes more severe), then `[!]` stays in the header. Menu item 4 opens the alert detail (paged with swipes; the description is hidden while walking). A failed poll shows no banner and the route preview notes "Alerts unavailable".

**F14 — "Only just / run"**
*As Marta, I want to know if I can still catch the train, so that I either hurry or relax.*

- Given my walking ETA to the platform + 60 s exceeds the departure, then S6 shows "Only just – run" with the time left.
- Given I miss it or choose menu item 3 "Next train", then the trip re-times to the next departure and S6/S7 update.

**F15 — Transfer guidance**
*As Tom, I want clear instructions when changing lines, so that I find the right platform in a large interchange.*

- Given I alight at a transfer station, then S9 shows "Change to <line> → <direction>", a corridor hint when available, and the next trains on the new line.
- Given the next train on the new line departs before my estimated corridor walk ends, then the "only just" rule of F14 applies.

**F16 — Contextual menu**

- Given I am on S4–S10, when I open the system contextual menu, then I see Overview, Reroute, Next train, Alerts, End route (itemIDs 1–5).
- Given I pick "End route", then the journey ends and S1 is shown; the saved journey is cleared.
- *Implemented (slice 10):* item 2 "Reroute" on S6–S10 (and on S4 while a `Menú: Recalcular` banner is up or re-plan options exist) re-plans from the current position (the station on S7/S9, the next stop on S8) and shows the S3 re-plan list; a click continues on the chosen route (the old one is cancelled cleanly), double-tap keeps the current one. Item 4 "Alerts" opens the alert detail.

**F17 — Phone compass (opt-in)**

- Given I enabled the phone compass on the phone (user tap), when I walk slower than 1 m/s, then the minimap heading uses the compass; otherwise GPS course; otherwise north-up.
- Given the active heading source, then the HUD shows which one is in use.
- *Implemented (slice 8):* phone Settings → Phone compass (off by default). The tap asks for the motion permission where the phone has one (iOS); refused or unsupported leaves it off with an explanation. On iOS the grant does not survive a restart of the Even app: when the setting is on but no reading arrives within 3 s, Settings shows "Re-enable compass" (the tap asks again; refused turns the setting off). Only while it is on does the runtime listen to the compass and feed the engine (navigation-engine §6); readings never leave the phone. Real compass behaviour is a hardware check (beta checklist, check 7). Settings → Prefer lifts edits the slice 6 lift preference.

---

## 7. End-to-end journey walkthrough

Illustrative trip: **Tom, from his hotel near Plaça d'Espanya to the Sagrada Família**, weekday 18:05. Walk → L3 → transfer at Diagonal → L5 → exit → walk. Station entrance/exit names, stop counts and times are examples until confirmed against TMB data ([Open check 2](#11-open-checks)).

| # | Engine state | Screen | What Tom sees (EN / ES) | What moves it on |
|---|---|---|---|---|
| 1 | IDLE | S1 `home` | List: Saved places · Recent · Search on phone / Lugares guardados · Recientes · Buscar en el móvil | Opens Routex on the phone, types "Sagrada" |
| 2 | PLANNING | phone Search; S3 loading | Phone: autocomplete with "Basílica de la Sagrada Família". HUD: `Finding routes...` / `Buscando rutas...` | Planner returns 3 options |
| 3 | READY | S3 `routeOptions` | `31min · L3 » L5 · 7min walk · arr. 18:36` · `33min · L3 » L2 · 8min walk` · `34min · L1 » L2 · 6min walk` (ES: `31min · L3 » L5 · 7min a pie · lleg. 18:36`) | Click on option 1 |
| 4 | READY → WALK | S4 `walk` (S12 `gpsWait` only if there has never been a fix) | `← 120 m  Carrer de Tarragona`, top-right `0,4 km  4 min`, minimap | Walks; maneuvers at 200 m / 50 m / now |
| 5 | WALK | S5 `overview` | Click: north-up map, header with `ETA 18:36`; click again → S4 | Within 300 m of the entrance |
| 6 | AT_STATION | S6 `approach` | `Enter via: Pl. d'Espanya (stairs)` / `Entra por: Pl. d'Espanya (escaleras)`; `L3 → Trinitat Nova  2 min · 6 min`; banner `Only just – run` / `Vas justo: corre` | Enters the station; GPS fades; click "I'm here" or arrival at platform time |
| 7 | WAITING | S7 `platform` | `L3 → Trinitat Nova · 7 stops · next 1:40` / `7 paradas · próximo 1:40` | Scheduled/live departure passes; click confirms boarding |
| 8 | ON_BOARD | S8 `onBoard` | `Next: Poble Sec · 7 stops left` / `Próxima: Poble Sec · quedan 7 paradas`, bar `○──────` | Each stop by live/scheduled time; click = "next stop" |
| 9 | ON_BOARD | S8 | Leaving Passeig de Gràcia: `Get off at next stop: Diagonal` / `Bájate en la próxima: Diagonal` | Arrival at Diagonal |
| 10 | TRANSFER | S9 `transfer` | `Change to L5 → Vall d'Hebron` / `Cambia a L5 → Vall d'Hebron`; corridor hint; `L5  3 min · 8 min` | Reaches the L5 platform (corridor time elapsed or click) |
| 11 | WAITING | S7 | `L5 → Vall d'Hebron · 2 stops · next 2:10` | Departure |
| 12 | ON_BOARD | S8 | `Next: Verdaguer · 2 stops left`, then on leaving Verdaguer `Get off at next stop: Sagrada Família` | Arrival at Sagrada Família |
| 13 | EXITING | S10 `exit` | `Exit via: Provença (lift)` / `Sal por: Provença (ascensor)` | Out of the station: first good GPS fix near the exit, or click |
| 14 | WALK | S4 | `→ 80 m  Carrer de la Marina`, `0,2 km  3 min` | Within 20 m of the destination |
| 15 | ARRIVED | S11 `arrived` | `Arrived · 31 min` / `Has llegado · 31 min`; one-line source credit | Click or double-tap → S1; journey cleared |

Variations exercised by the same trip:

- **Off-route (step 4).** Tom walks past the turn → after ≥ 4 s beyond max(25 m, accuracy) S4 shows `Rerouting…` / `Recalculando…` and a new walk leg appears. If the new ETA misses the L3 train, the trip re-times to the next one.
- **Alert (step 3 or 8).** An active L5 disruption marks option 1 on S3 and shows a one-time S12 banner during the trip; details via menu item 4 "Alerts".
- **Android kill (step 8).** The WebView is killed underground. On relaunch Routex restores the journey (≤ 4 h old), shows S8 with schedule-based progress and asks Tom to confirm the current stop.
- **Phone locked (all steps).** The trip continues on the glasses with the phone locked; alerts still appear because Routex is open (to be confirmed on a beta build, [Open check 6](#11-open-checks)).

---

## 8. Roadmap by mode

Each version keeps the same engine, screens and Worker API shape; new modes add providers and leg types. Details and status tags for each source are in [data-sources.md](./data-sources.md).

| Version | Modes added | Data added | New screens / behaviour | Notes |
|---|---|---|---|---|
| **v1** | Walking, metro (TMB L1–L5, L9–L11; FGC L6, L7, L8, L12) | TMB planner, iMetro, TMB Transit (`accessos`, `fisics`, `corresp`); FGC static GTFS + GTFS-RT (trip updates, alerts); OSM `railway=subway_entrance` extract for FGC exits; ATM GTFS-RT alerts; Valhalla / OSRM foot; ICGC geocoder + ContextMaps tiles; Photon POIs; Transitous as fallback planner | S1–S12 | This spec |
| **v2** | Rodalies, FGC rail (S and R lines, incl. Metro del Vallès) | Renfe GTFS + `gtfsrt.renfe.com` trip updates/alerts (CC BY 4.0, Worker for CORS); FGC S/R lines from the same FGC feeds; planner coverage for rail (TMB planner if it covers it, otherwise Transitous within its policy, or self-hosted MOTIS/OTP2) | Platform/track numbers on S7; longer rides with fewer stops | Rail stations are often above ground: GPS-based progress becomes possible |
| **v3** | Bus (TMB, AMB, interurban), TRAM | TMB iBus + TMB GTFS bus; AMB GTFS + `trips.bin`/`alerts.bin`; Generalitat interurban GTFS; TRAM GTFS + OAuth2 API; ATM/CGIM integrated GTFS-RT | Stop-side screens (bus stop instead of entrance/exit), "ring the bell" get-off alert | Bus progress is GPS-trackable; many more stops and lines |
| **v4** | Bike | **Assumption, not researched:** Bicing station availability (GBFS) and a bicycle profile on the walking router (Valhalla supports profiles) | Cycling variant of S4 with larger lookahead | Safety review of HUD use while cycling needed |
| **v5** | Car | **Assumption, not researched:** car profile on Valhalla/OSRM; traffic data source unknown | Driving variant of S4, faster map cadence | Highest distraction risk; may not pass review |

---

## 9. Success criteria

Targets are proposals for the first beta; measure on hardware with a beta build ([testing.md](./testing.md)).

| Area | Criterion | Target |
|---|---|---|
| Journey completion | Test trips (walk + metro, ≥ 1 transfer) completed end to end on glasses without taking the phone out after route selection | ≥ 9 of 10 |
| Time to first instruction | From clicking an option on S3 to the first maneuver on S4 (GPS fix included) | ≤ 5 s median |
| Maneuver timing | Maneuvers announced at 200 m / 50 m / now and before the junction | ≥ 95 % of maneuvers in test walks |
| Off-route recovery | Deviation detected and a new route shown | ≤ 4 s detection + ≤ 3 s request, at most one reroute per 15 s |
| Exit guidance | Stations on the test routes with a named exit (TMB data or OSM) | 100 % of TMB stations on test routes; ≥ 80 % of FGC L-line stations |
| Live arrivals | Arrivals shown on S6 for lines with live data; "scheduled" label otherwise | 100 % labelled correctly |
| Get-off alert | Alert shown before the train reaches the alighting/transfer stop | ≥ 95 % of test rides (with manual confirm allowed) |
| Resume | Journey restored after a forced Android kill within 4 h | 100 % of test kills |
| Review readiness | Passes the [submission rubric](../../../docs/submission.md): root double-tap exit, no black screens, locked phone 5 min, responsive after 2 min idle, permissions used and covered by the privacy policy | Pass on first submission |
| Data budget | Worker stays within upstream fair-use: FGC ODS < 5,000 req/day, FOSSGIS ≤ 1 req/s, Transitous well under 720 `/plan` per 24 h | No upstream throttling during beta |
| Glanceability | Each HUD screen readable in one glance: ≤ 3 text lines of primary information | Design review of every screen in [hud-design.md](./hud-design.md) |

---

## 10. Risks

Likelihood and impact: H/M/L. Open checks are listed in [section 11](#11-open-checks).

### Data

| Risk | L | I | Mitigation |
|---|---|---|---|
| TMB planner returns no FGC legs or no walking `steps` | M | H | Transitous as fallback planner for FGC; walking maneuvers always come from Valhalla/OSRM per walk leg (Open check 1) |
| TMB `accessos`/`fisics` lack names or coordinates, or don't match planner station ids | M | H | Build-time matching table; OSM `railway=subway_entrance` fallback; generic "Follow exit signs" copy (Open check 2) |
| iMetro does not cover L9/L10 (community claim: L1–L5 and L11 only) | H | M | "Scheduled" fallback from timetables, clearly labelled (Open check 3) |
| TMB metro alerts absent from the ATM GTFS-RT alerts feed | M | M | Alerts feature degrades to FGC-only; investigate other TMB sources (Open check 4) |
| FGC GTFS-RT payload malformed (PHP warning prefix seen 2026-12-04) or line coverage partial | H | M | Worker strips/validates before decoding; scheduled fallback (Open check 5) |
| FGC ODS quota (5,000 req/day) shared by all users behind one Worker | M | M | Fetch centrally and cache in the Worker; never call per user |
| TMB may change or stop the API or licence without notice | L | H | Provider interfaces in the Worker; Transitous fallback for planning |
| FOSSGIS walking routers: 1 req/s, best effort, high-traffic use reportedly not permitted | M | H | Cache `/walk` for 10 min; rate-limit in the Worker; self-host Valhalla before public launch |
| Transitous policy: open source and non-commercial only, > 720 `/plan` per 24 h = heavy use | M | M | Fallback role only; open-source licence for the repo; identifying User-Agent; coordinate if usage grows |
| Attribution obligations (cite source and date of last update; don't alter content) | L | M | F09; Worker envelope carries `source` and `fetchedAt` |

### Platform

| Risk | L | I | Mitigation |
|---|---|---|---|
| Location updates stop with the phone locked or the WebView suspended | M | H | Re-arm on foreground; resume logic (F07); test on a beta build with the phone locked 5 min (Open check 6) |
| Android kills the WebView in the background | H | M | Persist the journey eagerly; resume ≤ 4 h (F07) |
| No north-referenced heading on the glasses; `AppLocation.heading` may be missing at walking speed | H | M | GPS course ≥ 1 m/s → opt-in phone compass → north-up, with the source shown (Open check 7) |
| No GPS underground | H | M | Live/scheduled progress + manual confirm (F11) |
| Image sends are slow (~185 ms for 288×144, > 1.5 s on some devices) or the image channel breaks | M | M | Redraw thresholds (> 4 px or > 6°, ≤ every ~3 s); text-only fallback for S4/S5 |
| No push notifications: alerts only while Routex is open | H | M | State it in the store listing and onboarding |
| Battery drain from continuous High-accuracy location | M | M | High accuracy only during active navigation; stop updates on ARRIVED/End route |

### Policy

| Risk | L | I | Mitigation |
|---|---|---|---|
| Review rejection: perceived emergency routing | L | H | Non-goal stated in listing and About; no safety claims |
| Review rejection: platform rules (root double-tap, black screens, locked phone, unused permissions) | M | H | F08; only `location` + `network` (with whitelist) declared; checklist in [testing.md](./testing.md) |
| Privacy: location is sent to the Worker and to upstream APIs | M | M | No storage of location in the Worker, no logs of coordinates; policy covers it ([privacy.md](./privacy.md)) |
| Distraction while walking | M | H | Text-first HUD, short copy, map optional, no animations; "Routex does not replace attention to traffic" in onboarding |

---

## 11. Open checks

These need TMB keys (registered by the user at developer.tmb.cat) or hardware. Owners and status are tracked in [decisions.md](./decisions.md#open-check-status); results are recorded in [data-sources.md](./data-sources.md#open-checks).

1. Does `planner/plan` return FGC legs, and do WALK legs contain OTP `steps` (`relativeDirection`, `streetName`)?
2. What do `accessos` / `fisics` contain (names, coordinates, lift/stairs)? Can they be matched to planner station ids?
3. Which lines does iMetro cover (L9/L10)?
4. Are TMB metro alerts in the ATM GTFS-RT alerts feed?
5. Which FGC lines appear in the FGC GTFS-RT, and does the PHP prefix persist?
6. Does SDK location keep updating with the phone locked (beta build)? **Open:** [beta checklist](./beta-checklist.md) B2 #1–#2.
7. Heading: is `AppLocation.heading` present while walking, and does the phone-compass prompt appear inside the Even app? **Open:** beta checklist B2 #3.

Checks 1–5 were answered on 2026-12-04 ([results](./data-sources.md#results-2026-12-04)).
