# Routex: Architecture Decision Records

**Status:** v1.0, 2026-12-05 (all ADRs implemented in v1; open checks 6 and 7 move to the [beta checklist](./beta-checklist.md))

This file logs the architecture decisions for Routex v1 (walking + metro, Catalunya only). Each ADR records the context, the decision, its consequences, the alternatives considered, and the trigger for revisiting it. To change a decision, add a new ADR that supersedes the old one. Don't rewrite an accepted ADR.

Status tags on external facts:

- **Verified**: read on an official page or seen in a live probe on 2026-12-04.
- **Unverified**: from community sources, or an inference.
- **Open check**: needs TMB API keys or G2 hardware to confirm. The open checks are numbered as in [../README.md#project-status](../README.md#project-status).

Related docs: [data-sources.md](./data-sources.md) (endpoints, licences, limits) · [../README.md](../README.md) · monorepo platform docs in [../../../docs/](../../../docs/README.md).

## Index

| ADR | Title | Status | Revisit when |
| --- | --- | --- | --- |
| [ADR-001](#adr-001-tmb-planner-as-primary-journey-planner-transitous-as-fallback) | TMB Planner as primary journey planner, Transitous as fallback | Accepted | Transitous traffic nears 720 `/plan` per day (open check 1 answered 2026-12-04) |
| [ADR-002](#adr-002-single-worker-proxy-one-whitelisted-api-origin) | Single Worker proxy, one whitelisted API origin | Accepted | A provider needs a direct client call; Worker limits are hit |
| [ADR-003](#adr-003-text-first-hud-with-a-sparse-image-minimap) | Text-first HUD with a sparse image minimap | Accepted | Hardware measurements on SDK 0.0.16; image-channel bug fixed |
| [ADR-004](#adr-004-heading-strategy-gps-course-then-phone-compass-then-north-up) | Heading strategy: GPS course → phone compass → north-up | Accepted | Open check 7 (beta checklist); the SDK exposes a magnetometer |
| [ADR-005](#adr-005-icgc-for-geocoding-and-map-tiles) | ICGC for geocoding and map tiles | Accepted | ICGC throttles us; offline maps are needed |
| [ADR-006](#adr-006-metro-means-tmb-l1l5-l9l11-and-fgc-l6-l7-l8-l12) | "Metro" means TMB L1–L5, L9–L11 and FGC L6, L7, L8, L12 | Accepted | v2 (FGC rail and Rodalies) planning starts |
| [ADR-007](#adr-007-repo-create-app-scaffold-instead-of-the-official-minimal-template) | Repo `create-app` scaffold instead of the official minimal template | Accepted | SDK upgrade; official templates catch up |
| [ADR-008](#adr-008-walking-maneuvers-from-valhalla--osrm-until-tmb-otp-steps-are-confirmed) | Walking maneuvers from Valhalla / OSRM until TMB OTP steps are confirmed | Accepted — updated 2026-12-04: TMB steps primary, Valhalla/OSRM for reroutes | Before public launch (self-host) |
| [ADR-009](#adr-009-cloudflare-worker--hono-for-the-backend-like-the-other-apps) | Cloudflare Worker + Hono for the backend, like the other apps | Accepted | Self-hosted routing needs a VPS; Worker CPU or request limits |
| [ADR-010](#adr-010-fgc-line-of-a-gtfs-rt-trip-from-its-static-trip-id-key) | FGC line of a GTFS-RT trip from its static trip-id key | Accepted | FGC publishes a new static GTFS or adds `route_id`; a snapshot logs ignored keys (`:x<n>`) |

---

## ADR-001: TMB Planner as primary journey planner, Transitous as fallback

**Status:** Accepted, 2026-12-04. It depends on Open check 1.

### Context

- Routex needs time-aware walk + metro itineraries for Catalunya: up to 3 options, with leg geometry, line, headsign, intermediate stops and walk legs (`Itinerary`, `Leg` in the canonical types).
- **TMB Planner** (**Verified**, <https://developer.tmb.cat/api-docs/v1/planner>):
  - The endpoint is `GET https://api.tmb.cat/v1/planner/plan`. The docs say it "uses the open source project OpenTripPlanner".
  - Required parameters: `fromPlace`, `toPlace`, `date` (MM-DD-YYYY), `time` (hh:mm am/pm), `arriveBy` and `mode` (e.g. `TRANSIT,WALK`). Optional: `maxWalkDistance` and `showIntermediateStops`.
  - Auth is `app_id` + `app_key`. A bad key returns 403.
- **TMB terms** (**Verified**, <https://developer.tmb.cat/docs/terms-conditions>):
  - Free, non-exclusive, worldwide, indefinite licence. Reproduction and derived works are allowed, and commercial use is not forbidden.
  - Obligations: cite the source **and the date of last update**, don't alter the content, and use the data only for the application declared when you request a key.
  - TMB may change or stop the API or the licence without notice.
- Two things stay unknown until we have keys (**Open check 1**): whether TMB Planner returns FGC legs (L6, L7, L8, L12), and whether its WALK legs carry OTP `steps`.
- **Transitous** (MOTIS 2.11.4) (**Verified**, <https://transitous.org/api/>; feed list <https://github.com/public-transport/transitous/blob/main/feeds/es.json>):
  - It covers TMB, FGC, Rodalies, AMB and TRAM in Catalunya, and sends CORS `*`. A live probe returned FGC L6/L7 legs as `SUBWAY`.
  - Its policy limits use to **open-source, non-commercial** apps. More than 720 `/plan` requests per 24 h counts as heavy use and needs coordination with the maintainers.
  - Clients must identify themselves with a User-Agent or Referer plus contact details, and attribute <https://transitous.org/sources/>. The staging instance must not be used by apps.
  - Walking `steps` are only `CONTINUE` / `STAIRS` (**Verified**), and TMB metro has no real-time data there (**Verified**).

### Decision

- The Worker's `GET /plan` uses a `RoutingProvider` with two implementations:
  - **Primary: `TmbPlannerProvider`.** It calls `planner/plan` with `mode=SUBWAY,WALK` (Verified 2026-12-04: `TRANSIT,WALK` returns bus/Renfe instead of FGC) and `showIntermediateStops=true`. It drops itineraries that use transit outside the v1 metro set ([ADR-006](#adr-006-metro-means-tmb-l1l5-l9l11-and-fgc-l6-l7-l8-l12)), normalizes the rest to `Itinerary[]` and trims the list to 3.
  - **Fallback: `TransitousProvider`.** It calls `https://api.transitous.org/api/v6/plan` with `transitModes=SUBWAY&directModes=WALK`, pinned to `/api/v6`. It is used when:
    - TMB fails (timeout, 5xx or 403) or returns no path; or
    - Open check 1 shows that TMB never returns FGC legs. Then the Worker also queries Transitous, keeps the itineraries that include FGC L-lines, and merges them with the TMB results, ranked by arrival time.
- Transitous ignores `numItineraries` outside `timetableView=true` (**Verified** in the [OpenAPI spec](https://raw.githubusercontent.com/motis-project/motis/master/openapi.yaml)), so the Worker trims its results too.
- Every response sets `source` (`tmb-planner`, `transitous` or `merged`; see [api-contract §2.3](./api-contract.md#23-response-envelope)) in the envelope, so the phone can show the right attribution.
- `/plan` responses are cached for 60 s.

### Consequences

- Planning only works once TMB keys exist. The user registers them at developer.tmb.cat, and development of `/plan` is blocked until then (fixture responses can stand in).
- TMB's attribution rule applies: show "TMB" and the data's last-update date on the Licences screen and in the route preview.
- TMB can withdraw the API without notice. The Transitous fallback limits the damage, but it is not a full replacement because it has no TMB metro real-time data.
- Using Transitous at all requires the Routex repository to be **open source with a LICENSE file**, and Routex to stay **non-commercial**. Its heavy-use threshold is reachable with a few dozen daily users, so the Worker caches results and only re-plans when the user will miss the planned departure.
- Itineraries from two providers use different stop ids. The Worker must map Transitous stops (`stopCode`, `parentId`) to TMB station codes, so that `/stations/:id/exits` and `/realtime/metro/:code` work for both. This mapping is an implementation task (assumption: TMB GTFS / Transit station codes can be matched by code or by name and position).

### Alternatives considered

- **Transitous as primary.** The routing research recommended it for its coverage. It was rejected as primary because of the non-commercial clause, the 720/day threshold, and its missing TMB metro real-time data and usable walking steps.
- **Self-hosted OpenTripPlanner 2.** It has native station `Entrance` support (**Verified**, <https://docs.opentripplanner.org/api/dev-2.x/graphql-gtfs/types/Entrance>). Rejected for v1 because of the RAM needs, graph rebuilds and ops cost. It is a later scale path.
- **Self-hosted MOTIS 2.** It has the same API as Transitous (<https://github.com/motis-project/motis>) (**Verified**, repo README), so switching to it is mostly a base-URL change. It is the preferred scale path once traffic outgrows Transitous.
- **Navitia.** No Barcelona coverage area was found (**Unverified**, <https://doc.navitia.io>).
- **Custom RAPTOR over GTFS.** Too much effort for v1.

### Revisit when

- Open check 1 is answered. If TMB returns FGC legs, the fallback can become TMB-failure-only.
- Transitous-sourced `/plan` traffic approaches 720 requests per 24 h.
- TMB changes its terms or quotas, or withdraws the API.
- v2 needs Rodalies and FGC rail coverage that TMB Planner may not offer.

---

## ADR-002: Single Worker proxy, one whitelisted API origin

**Status:** Accepted, 2026-12-04

### Context

- Even Hub `network` permission whitelists hold full origins with no wildcards, and the whitelist is **not a CORS bypass** ([../../../docs/networking.md](../../../docs/networking.md)). Anyone can extract an `.ehpk`, so no secret can ship in the bundle ([../../../AGENTS.md](../../../AGENTS.md)).
- TMB keys travel as query parameters (`app_id`, `app_key`), so a direct call from the client would leak them (**Verified**, <https://developer.tmb.cat/api-docs/v1>).
- FGC's open data portal has a **5,000 requests/day** quota, read from the `x-ratelimit-limit` header (**Verified**, <https://dadesobertes.fgc.cat>). Phones behind carrier NAT may share it. On 2026-12-04 its GTFS-RT `tripupdates.pb` started with 1,366 bytes of PHP warning HTML before the protobuf (**Verified**, live probe).
- The public services set usage rules:
  - Photon asks for fair use (**Verified**, <https://photon.komoot.io/>).
  - The FOSSGIS routers allow 1 req/s and no heavy use (**Verified** for OSRM, <https://routing.openstreetmap.de/about.html>).
  - Transitous wants an identifying User-Agent and contact details (**Verified**, <https://transitous.org/api/>).
- The ICGC geocoder and tiles, and OpenFreeMap, need no key and send CORS `*` (**Verified**, see [ADR-005](#adr-005-icgc-for-geocoding-and-map-tiles)).

### Decision

- **All transit, routing, real-time, alert, station and POI traffic goes through one Routex Worker origin** (e.g. `https://routex-api.<sub>.workers.dev`). The Worker exposes the normalized API: `/plan`, `/walk`, `/realtime/metro/:stationCode`, `/realtime/fgc/:stopId`, `/stations/:stationId/exits`, `/stations/:stationId/transfers`, `/alerts` and `/geocode/poi`.
- The app never calls TMB, FGC, ATM, Transitous, Valhalla, OSRM or Photon directly.
- **Direct calls from the WebView are allowed only for keyless, CORS-`*`, high-volume or latency-sensitive map services:** the ICGC geocoder (`https://eines.icgc.cat`), ICGC tiles (`https://geoserveis.icgc.cat`) and OpenFreeMap tiles (`https://tiles.openfreemap.org`).
- The `network` whitelist therefore has 4 origins, and only one of them is ours. "One whitelisted origin" in this ADR's title means one *API* origin.
- All Worker responses use the same envelope, `{ data, source, fetchedAt, stale? }`, and errors use `{ error: { code, message }, status }`. Cache TTLs:

| Route | TTL |
| --- | --- |
| `/plan` | 60 s |
| `/walk` | 10 min |
| `/realtime/*` | 15 s |
| `/stations/*` (exits, transfers) | 7 d |
| `/alerts` | 60 s |
| `/geocode/poi` | 24 h |

### Consequences

- Keys, caching, rate limits, protobuf cleanup and provider swaps all live in one place. The client depends only on `shared/types.ts`.
- The Worker is a single point of failure. While a journey is active, the client keeps working from the cached itinerary and shows the `S12 system` "no network" state for live data. It never blanks the HUD.
- The privacy policy must name the Worker and every upstream service it calls.
- Caching makes upstream request counts roughly independent of the number of users for shared data (alerts, real-time per station). Per-user data (`/plan`, `/walk`) scales with use.

### Alternatives considered

- **Direct client calls to every provider.** Rejected: they leak the TMB keys, Renfe and other later providers send no CORS headers, and the FGC quota would be shared unpredictably.
- **Proxying tiles and the ICGC geocoder too.** Rejected for v1 because it adds latency and Worker cost for no gain. It will be reconsidered for OpenFreeMap corridor prefetch, because its offline-download rule asks for a unique User-Agent that a WebView `fetch` can't set (**Unverified** inference, <https://openfreemap.org/tos/>).
- **One Worker per provider.** Rejected: more origins to whitelist and more deployments.

### Revisit when

- A new mode (v2/v3) brings a provider that needs a different pattern.
- Cloudflare plan limits are reached.
- Self-hosted services (Valhalla, MOTIS, Photon) replace public instances, and the Worker may move to or sit beside a VPS.

---

## ADR-003: Text-first HUD with a sparse image minimap

**Status:** Accepted, 2026-12-04

### Context

- Display limits (**Verified**, <https://hub.evenrealities.com/docs/build/display>; [../../../docs/display.md](../../../docs/display.md)):
  - 576×288 px, 4-bit greyscale.
  - At most 4 image containers per page, each up to 288×144.
  - `updateImageRawData` calls must be serialized, never concurrent, with a 100 ms hold per call since SDK 0.0.14. A full-screen refresh takes about 800 ms.
- Measured costs (**Unverified**, community, SDK 0.0.13, <https://github.com/nickustinov/even-g2-notes>):
  - About 104 ms + 3.9 ms/KB per image send, so a 288×144 image costs about 185 ms.
  - `textContainerUpgrade` takes about 83 ms and doesn't flicker.
  - `rebuildPageContainer` takes about 165 ms and flickers.
- RealMapCN (<https://github.com/jiangmuran/amap-hud-g2>, **Unverified**, community) found that a host bug can break the image channel. It falls back to a text HUD, and it redraws the map only after more than 4 px of movement or more than 6° of heading change, about every 3 s while walking.
- A reviewer cycling with G2 navigation noted the cost of looking at a map instead of the road (<https://9to5mac.com/2026/07/31/first-impressions-of-smart-glasses-with-a-display-the-even-realities-g2/>) (**Verified**, article read 2026-12-04).
- The user's reference HUD design (walking navigation with a bottom-right minimap, plus a full-screen overview) sets the visual language.

### Decision

- **Text and glyphs carry every piece of essential information:** maneuver, distance, street, ETA, line, direction, countdown, stops remaining, entrance and exit.
  - Text containers update about once a second with `textContainerUpgrade`.
  - `rebuildPageContainer` is used only on screen changes, and it always re-sends `menuObject`.
- **`S4 walk`** gets one 288×144 heading-up minimap image at the bottom right. It is redrawn only when the position moved more than 4 px or the heading changed more than 6°, at most once every ~3 s while walking.
- The turn arrow may be a small pre-rendered image, sent only when the maneuver changes, with a text-glyph fallback (`← ↑ → ↖ ↗`). The exact layout belongs to the HUD screen spec.
- **`S5 overview`** is a 2×2 grid of 288×124 images below the header row, rendered on request (click or menu item "Overview"). Only changed tiles are sent, the least recently refreshed first.
- **Underground screens `S7`–`S11` are text-only; `S6` keeps the walk family's arrow + minimap.**
- If an image send fails repeatedly, the HUD switches to a **text-only layout** with a probe after 60 s, backing off to 10 min ([HUD §13](./hud-design.md#13-text-only-fallback-mode)). A setting can also turn the minimap off (assumption: offered as a phone Settings toggle).

### Consequences

- The HUD stays glanceable and responsive, and text never waits behind an image send.
- The minimap costs map tile fetching, MVT decoding, rasterising and PNG encoding in the WebView (`src/map/`; slice 9 uses a software rasteriser instead of an OffscreenCanvas, see ADR-005 "Tiles"). It is the most expensive part of v1, and features don't depend on it.
- Every screen needs a text-only variant, which is extra design and test work.
- Real image timings on SDK 0.0.16 are unknown until hardware testing.

### Alternatives considered

- **A full-screen map HUD, car-nav style.** Rejected: about 800 ms per refresh, distracting, and heavy on battery.
- **Text only, no map at all.** Rejected: the user's reference design includes a minimap, and the overview helps orientation, for example after leaving a station.
- **A continuous 1 Hz minimap.** Rejected: it saturates the serialized image channel and delays text updates.

### Revisit when

- Hardware measurements on SDK 0.0.16 show much faster image sends.
- The image-channel host bug is confirmed fixed.
- User testing shows the minimap is ignored, or is needed on transit screens.

---

## ADR-004: Heading strategy: GPS course, then phone compass, then north-up

**Status:** Accepted, 2026-12-04. Open check 7.

### Context

- The glasses have no compass. The SDK IMU reports gravity and acceleration only, so a north-referenced yaw can't be derived (**Unverified**, community, <https://github.com/iinuma/g2peakview>). The official docs list only an IMU (**Verified**, <https://hub.evenrealities.com/docs/build/device-apis>).
- The SDK documents `AppLocation.heading` as "degrees from true north (when available)" (**Verified**, same page). Its source is undocumented and is probably GPS course, which is noisy or missing at low speed (**Open check 7**).
- A phone compass is available through `DeviceOrientationEvent` (`webkitCompassHeading` on iOS). On iOS it needs a permission request from a user gesture (**Verified**, Apple WKUIDelegate docs: <https://developer.apple.com/tutorials/data/documentation/webkit/wkuidelegate/webview(_:requestdeviceorientationandmotionpermissionfor:initiatedbyframe:decisionhandler:).json>).
  - Whether the prompt appears inside the Even app is an **Open check (7)**.
  - RealMapCN's "enable phone compass" button suggests it does (**Unverified**, <https://github.com/jiangmuran/amap-hud-g2>).
- A phone in a pocket doesn't point where the head points (**Unverified**, g2peakview).
- RealMapCN uses GPS course at speeds of 2 m/s or more, and otherwise the phone compass (**Unverified**, community). Walking speed is roughly 1.2–1.4 m/s (assumption), so a 2 m/s threshold would almost never select GPS course for a pedestrian.

### Decision

Heading-source priority, evaluated on every location update:

1. **GPS course** when `speed ≥ 1 m/s`. Use `AppLocation.heading`, or, if it is missing, the bearing between recent fixes (assumption, decided at implementation).
2. **Phone compass**, only if the user enabled it with a tap in the phone UI (`DeviceOrientationEvent` / `webkitCompassHeading`).
3. **North-up**, with a "walk towards …" bearing cue.

- The minimap and turn arrow are heading-up only for sources 1 and 2. Otherwise they are north-up.
- The HUD shows which source is active.
- All thresholds are engine tunables (`src/engine/heading.ts`).

### Consequences

- When the user stands still (for example on leaving a station exit), the heading is unknown until they start walking. The HUD shows north-up with a bearing cue, and off-route detection must tolerate a few wrong first steps (it requires being off-route for at least 4 s and more than max(25 m, accuracy) away).
- The phone-compass path is optional and best-effort, and it adds an iOS permission step.
- Dev and the simulator have no real heading. The mock-GPS replay (`src/location/mock-gps.ts`) must supply speed and heading.

### Alternatives considered

- **Glasses IMU for heading.** Not possible: there is no north reference.
- **Always using the phone compass.** Rejected: it is wrong when the phone is pocketed, and it needs a permission.
- **Always north-up.** Rejected as the default: the reference design is heading-up, and heading-up suits turn-by-turn.

### Revisit when

- Open check 7 is answered (`AppLocation.heading` while walking; the compass prompt in the Even app).
- A future SDK exposes a magnetometer or a fused head orientation.

---

## ADR-005: ICGC for geocoding and map tiles

**Status:** Accepted, 2026-12-04

### Context

- Destination search must handle Catalan addresses, street numbers, toponyms and metro stations, plus POIs.
- **ICGC geocoder** (**Verified**, <https://openicgc.github.io/geocodificador-doc_en>):
  - Endpoints `https://eines.icgc.cat/geocodificador/{cerca,autocompletar,invers}`, with no key and CORS `*`.
  - Parameters `text`, `layers`, `size` (≤40) and `focus.point.lat/lon`. Responses are GeoJSON with `etiqueta`, `nom` and `municipi`.
  - Licence CC BY 4.0, with ICGC cited. ICGC may throttle misuse.
  - Responses can arrive out of order, and POI coverage is weak.
- **Photon** (<https://photon.komoot.io/>, **Verified**):
  - It supplies OSM POIs under a fair-use policy.
  - `lang` accepts only `default`, `de`, `en` and `fr`.
  - Results need filtering, for example `railway=construction`.
- **Nominatim** forbids autocomplete (**Verified**, <https://operations.osmfoundation.org/policies/nominatim/>).
- **ICGC ContextMaps vector tiles** (**Verified**, <https://www.icgc.cat/en/Tools-and-viewers/Viewers/ContextMaps>; live probe):
  - URL `https://geoserveis.icgc.cat/vector-tiles/contextmaps/{z}/{x}/{y}.pbf`, OpenMapTiles schema, z ≤ 16, CORS `*`.
  - Licence CC BY 4.0 inside Catalonia, ODbL elsewhere.
  - The tested tiles contain no subway entrances.
- **OpenFreeMap** (**Verified**, <https://openfreemap.org/>, <https://openfreemap.org/tos/>):
  - `https://tiles.openfreemap.org/planet`, z0–14, free, no key.
  - Offline downloads must be user-initiated and stay within 3,000 tiles / 50 MB.
- At z16 and latitude 41.4°, one pixel is about 1.79 m, so a 288×144 minimap covers about 516×258 m.

### Decision

- **Search (phone):**
  - ICGC `autocompletar` with `focus.point` from the last fix, debounced. Stale responses are dropped.
  - In parallel, Photon through the Worker (`/geocode/poi`, with the Catalunya bbox `0.15,40.5,3.35,42.9`, `lang=default`, cached 24 h).
  - The two result lists are merged and deduplicated.
  - *Implemented (slice 8):* ICGC focus rounded to 3 decimals, Photon bias to 0.01°; either source alone is enough (ICGC down → the Photon list with a "some results may be missing" note); ranking: every typed word matched, then 1 km distance buckets, then stations / landmarks / places / addresses / other POIs; ≤ 8 results ([data-sources](./data-sources.md#photon)). The phone UI talks to the glasses runtime through an in-page bus, never the SDK ([architecture §2.1](./architecture.md#21-phone-ui-react--even-toolkit--implemented-in-slice-8)).
- **Reverse geocoding:** ICGC `invers`.
- **Nominatim:** only a one-shot fallback through the Worker at 1 req/s or less. Never for autocomplete.
- **Tiles:**
  - ICGC ContextMaps at z16 is the primary source. OpenFreeMap (z ≤ 14, overzoomed) is the fallback.
  - Tiles are decoded with `@mapbox/vector-tile@3` + `pbf@5`, rendered on an OffscreenCanvas and quantized to 4-bit (see [ADR-003](#adr-003-text-first-hud-with-a-sparse-image-minimap)).
  - *Implemented (slice 9), one change:* not an OffscreenCanvas but a small software rasteriser (`src/map/render.ts`) that draws straight into 16 grey levels and encodes an 8-bit greyscale PNG with `fflate`. Same result on the glasses (no anti-aliasing, no dithering), but byte-identical in every WebView and in Node, so the frames are unit-tested by hash and need no canvas. Only the `transportation` layer is kept in the IndexedDB cache (200 tiles, 7 days); the overview draws streets only at a display zoom ≥ 13.5 (ICGC tiles below z15 weigh 150–400 KB each). Fixtures: `tests/fixtures/tiles` (`npm run fixtures:tiles`).
  - Tiles are cached client-side.
  - **Overpass is never called at runtime.** (Build time is fine: slice 6 builds the FGC exit extract with one Overpass query per run, `npm run data:osm`; see ADR-006 "Exits".)
- **Attribution:**
  - "ContextMaps: Institut Cartogràfic i Geològic de Catalunya | © OpenMapTiles © OpenStreetMap contributors" on the overview and the Licences screen.
  - The OpenFreeMap credit whenever its tiles are used.

### Consequences

- No keys and no cost, and the data quality for Catalan addresses and stations is the best available.
- It depends on public-agency services with no SLA. ICGC throttling would degrade search, and the Photon results remain as a partial fallback.
- Coverage is Catalunya-focused, which matches the product scope.
- Subway entrances must come from somewhere else: TMB accesses, and an OSM build-time extract for FGC ([ADR-006](#adr-006-metro-means-tmb-l1l5-l9l11-and-fgc-l6-l7-l8-l12)).
- OpenFreeMap corridor prefetch, if ever added, must be user-initiated and within its caps.

### Alternatives considered

- **Nominatim as the main geocoder.** Rejected: its policy forbids autocomplete, and it is limited to 1 req/s.
- **HeiGIT Pelias / openrouteservice geocoding.** Needs a key, and its quotas couldn't be verified (<https://ask.openrouteservice.org/t/deprecating-api-openrouteservice-org-in-favour-of-api-heigit-org/7912>). Kept as a backup.
- **The Transitous geocoder.** Without location bias it returns results worldwide (**Verified** live: "Sagrada Familia" without a bias returned Chile first); its address coverage relative to ICGC is untested (**Unverified**).
- **MapTiler Cloud.** Needs a key, and the free plan has quotas.
- **A self-hosted Protomaps PMTiles extract.** A good v1.x option for reliability and offline use. Not needed for v1.
- **Raster tiles.** Rejected: vector data lets us draw thin, legible lines at 4-bit, and we choose which layers to show (assumption based on the display's limits).

### Revisit when

- ICGC throttles Routex or changes its terms.
- Offline maps or reliability require self-hosted tiles (PMTiles on R2).
- POI quality complaints justify a self-hosted Photon (Spain dump available).

---

## ADR-006: "Metro" means TMB L1–L5, L9–L11 and FGC L6, L7, L8, L12

**Status:** Accepted, 2026-12-04

### Context

- TMB runs metro lines L1–L5 and L9–L11. FGC runs L6, L7, L8 and L12, which are part of Barcelona's metro network (**Unverified**, secondary source: <https://en.wikipedia.org/wiki/Barcelona_Metro>).
- FGC also runs S and R commuter lines, including the underground "Metro del Vallès" sections in Sabadell and Terrassa (**Unverified**, <https://en.wikipedia.org/wiki/Barcelona%E2%80%93Vall%C3%A8s_Line>). They are in the same FGC GTFS feed.
- Planners treat FGC L-lines as subway. Transitous returned FGC L6/L7 as `SUBWAY` next to TMB L3 for a Plaça Catalunya → Provença trip (**Verified**, live probe). Excluding them would produce worse or misleading itineraries in central Barcelona.
- The two operators publish different data:
  - **TMB:** iMetro real-time (**Verified**, <https://developer.tmb.cat/api-docs/v1/imetro>), and station accesses and transfers via Transit (**Verified**, <https://developer.tmb.cat/api-docs/v1/transit>). The line coverage of iMetro predictions is unknown: community sources say L1–L5 and L11 only (**Unverified**, Open check 3).
  - **FGC:** open GTFS and GTFS-RT under CC BY 4.0 (**Verified**, <https://dadesobertes.fgc.cat>). It publishes no entrances and no pathways (**Verified**).

### Decision

- v1 "metro" is **TMB L1, L2, L3, L4, L5, L9, L10, L11 and FGC L6, L7, L8, L12**.
- **Out of scope for v1:**
  - FGC S/R lines, including Metro del Vallès;
  - Rodalies;
  - TRAM;
  - bus;
  - the Funicular de Montjuïc. The brief doesn't name it, so it is excluded with the other non-metro modes (assumption).
- The Worker drops planner itineraries with any transit leg outside this set, and tags legs `agency: 'TMB' | 'FGC'`.
- **Real-time data:**
  - TMB uses iMetro (`/realtime/metro/:stationCode`).
  - FGC uses GTFS-RT through the Worker (`/realtime/fgc/:stopId`). The Worker strips any non-protobuf prefix and validates the payload before decoding.
- **Exits:**
  - TMB uses Transit `accessos` / `fisics` (Open check 2).
  - FGC uses a build-time extract of OSM entrances, `server/data/osm-exits.json`, with `source: 'OSM'`. *(Slice 6: built with one Overpass query per run instead of the Geofabrik Catalunya PBF + osmium; 21 of the 24 L6/L7/L8/L12 stations have exits, 2026-12-05; [data-sources](./data-sources.md#osm-subway-entrance-extract-fgc-exits).)*

### Consequences

- There are two real-time pipelines and two exit sources, which means more code and testing, but the journeys are correct in central Barcelona.
- Lines without live predictions (possibly L9/L10, and any FGC L-line missing from GTFS-RT, Open checks 3 and 5) show scheduled times, clearly labelled as not live.
- FGC exit quality depends on OSM tagging. Some stations may have no named exit, and the HUD then falls back to "Exit towards <street>" (assumption about the copy).
- The scope boundary is clear for v2, which adds FGC rail and Rodalies.

### Alternatives considered

- **TMB lines only.** Simpler: one data source for real-time and exits. Rejected because FGC L6/L7 overlap central Barcelona and planners route through them.
- **Including Metro del Vallès (S1/S2 urban sections).** Deferred to v2 together with the rest of FGC rail. They are commuter lines with different frequencies and stations.

### Revisit when

- v2 (FGC rail and Rodalies) planning starts.
- Open checks 1, 3 and 5 change what data is available per line.

---

## ADR-007: Repo `create-app` scaffold instead of the official minimal template

**Status:** Accepted, 2026-12-04. Already applied: the scaffold exists.

### Context

- The official `minimal` template (**Verified**, <https://github.com/even-realities/evenhub-templates/tree/main/minimal>):
  - pins `@evenrealities/even_hub_sdk` to `^0.0.10` (a caret range), CLI `^0.1.12` and simulator `^0.7.2`;
  - sets `min_sdk_version` to `0.0.10`, below the `0.0.14` review floor;
  - **sets `min_app_version` to `2.0.0`**, which repo guidance says to leave to the CLI;
  - is named "Even Hub Minimal", and **a name containing "Even" is auto-rejected** at review;
  - has a `pack` script with no `--sdk-ver`, and a single `src/main.ts`.
- The repo scaffold `scripts/create-app.js` ([../../../AGENTS.md](../../../AGENTS.md)):
  - pins SDK `0.0.16` exactly, with `min_sdk_version` `0.0.16` and no `min_app_version`;
  - writes `pack` with `--sdk-ver 0.0.16`, plus `qr` and `emulator` scripts;
  - builds a two-layer app: a React + even-toolkit phone UI, and a plain-TS glasses HUD (`src/glasses-main.ts`, `src/glasses/*`).
- Routex needs a rich phone UI (search, saved places, route preview, settings, licences) and a HUD that runs without React.

### Decision

- Use the **repo `npm run create-app` scaffold** (`apps/routex`: `package_id` `com.x6arnau.routex`, name "Routex", `supported_languages: ["es","en"]`, `permissions: []` until features land).
- Keep glasses code React-free.

### Consequences

- The app is compliant with the review rules from the first commit, and consistent with the other apps in the monorepo.
- The phone UI uses React 19 + Tailwind + even-toolkit. The HUD, engine, map and data layers are plain TS and testable on their own.
- SDK upgrades follow the monorepo procedure: update `min_sdk_version`, and `--sdk-ver` in `pack`.

### Alternatives considered

- **The official minimal template, brought up to the rules.** It needs all the fixes above and still has no phone-UI framework.
- **The `text-heavy` / `asr` / `image` templates.** Same version issues, and none of them fits a navigation app better.

### Revisit when

- The SDK is upgraded past 0.0.16 (read the changelog first).
- The official templates adopt current versions and a two-layer layout.

---

## ADR-008: Walking maneuvers from Valhalla / OSRM until TMB OTP steps are confirmed

**Status:** Accepted, 2026-12-04; **amended 2026-12-04 after Open check 1 (exit path taken)**. TMB WALK legs carry full OTP `steps` (`relativeDirection`, `streetName`, `distance`, `lat`/`lon`) plus `ENTER_STATION` / `TRANSFER_STATION` / `EXIT_STATION` steps that name the exit and lifts. **TMB steps are the primary source of walking maneuvers**; Valhalla / OSRM serve only walking reroutes and legs without steps. The title is kept for links. See [data-sources results](./data-sources.md#results-2026-12-04).

### Context

- Turn-by-turn needs typed maneuvers with a direction, a distance and a street (`Maneuver` in the canonical types).
- Transitous walking `steps` are only `CONTINUE` / `STAIRS` (**Verified**, live probe; <https://transitous.org/api/>).
- Whether TMB Planner WALK legs include OTP `steps` (`relativeDirection`, `streetName`, `absoluteDirection`, `distance`) is unknown (**Open check 1**).
- **Valhalla** on FOSSGIS, `https://valhalla1.openstreetmap.de/route` (**Verified** live, <https://valhalla.github.io/valhalla/api/route/api-reference/>):
  - It returns maneuvers with ca-ES / es text and a polyline6 geometry, with CORS `*`.
  - A ~1 km route gave noisy "keep left/right" maneuvers.
  - Its terms: 1 req/s, best effort. Reportedly, high-traffic sites are not permitted (**Unverified**, <https://fossgis.de/arbeitsgruppen/osm-server/nutzungsbedingungen>).
- **OSRM foot** on FOSSGIS, `https://routing.openstreetmap.de/routed-foot/route/v1/foot/` (**Verified**, <https://routing.openstreetmap.de/about.html>):
  - It returns `type`, `modifier` and `name`, with no instruction text.
  - Its terms: 1 req/s, no heavy use, attribution required.
- The public OSRM demo server ignores the foot profile and routes for cars (**Verified**, live probe).
- OpenRouteService has moved to `api.heigit.org` and needs a key (**Verified**, <https://ask.openrouteservice.org/t/deprecating-api-openrouteservice-org-in-favour-of-api-heigit-org/7912>).

### Decision

- **Itinerary walk legs use the TMB Planner `steps`** (implemented in slice 3, `shared/maneuvers.ts`, applied by the Worker in `/plan`):
  - OTP `relativeDirection` → `Maneuver { type, direction }` ([API contract §4.4](./api-contract.md#44-upstream-tmb-planner));
  - `ENTER_STATION` / `EXIT_STATION` → `enter_station` / `exit_station` with the access name, which also selects `Leg.entrance` / `Leg.exit`; `TRANSFER_STATION` is kept as instruction text; `Ascensor - <exit>` steps → `elevator`;
  - `bogusName` and indoor labels never become a street: direction + distance only;
  - the [navigation-engine §5.2](./navigation-engine.md#52-normalization-and-merging) rules (drop no-op continues, merge maneuvers < 15 m, collapse keep-left/right noise) run in the Worker and again on the client (idempotent);
  - the Worker appends the final `arrive`. Those legs need no `/walk` call.
- **`GET /walk` (Valhalla FOSSGIS → OSRM FOSSGIS foot) is only for:**
  1. walking **reroutes** (at most every 15 s);
  2. a WALK leg that arrives **without steps** (e.g. a Transitous fallback itinerary).
  Both routers are normalized to the same `Maneuver` shape and post-processed with the same rules. The Worker throttles each FOSSGIS host to 1 req/s.
- **Routex renders its own ES/EN HUD copy** from `type` + `direction` + `street`. It never displays provider instruction text.
- **Fallback:** if `/walk` fails too, the client derives turns from bearing changes along the leg geometry.
- **Before public launch:** self-host Valhalla (or OSRM) for Catalunya, since reroutes still depend on it.

### Consequences

- Each itinerary needs one or more extra upstream calls, which adds latency before navigation starts. The client can prefetch `/walk` for the first leg as soon as an itinerary is highlighted (assumption).
- The walking geometry from Valhalla can differ from the planner's walk leg. Routex snaps progress to the walking-router geometry for WALK legs (assumption).
- Public FOSSGIS servers are a beta-only convenience. Their 1 req/s limit and possible high-traffic ban make self-hosting a launch prerequisite.
- OSM attribution and the FOSSGIS "fix the map" link must be on the Licences screen.

### Alternatives considered

- **Transitous steps.** Rejected: they only contain `CONTINUE` / `STAIRS`.
- **OpenRouteService (HeiGIT).** Needs a key, and its quotas are unverifiable. Kept as a keyed backup.
- **GraphHopper cloud.** 500 credits/day, non-commercial only (<https://www.graphhopper.com/pricing/>).
- **The public OSRM demo.** Car-only in practice.
- **Self-hosting Valhalla now.** Ops cost before the product is validated. It is scheduled before public launch instead.

### Revisit when

- Open check 1 is answered.
- Before public launch (self-hosting).
- FOSSGIS clarifies its usage policy.

---

## ADR-009: Cloudflare Worker + Hono for the backend, like the other apps

**Status:** Accepted, 2026-12-04

### Context

- Three apps in the monorepo already run a [Hono](https://hono.dev/) backend on Cloudflare Workers through Wrangler on port 3001: `apps/birdie`, `apps/reddit-feed` and `apps/this-day`.
- Birdie's `wrangler.toml` sets `main = "server/index.ts"`, `compatibility_flags = ["nodejs_compat"]`, `[observability] enabled = true`, and non-secret `[vars]`.
- Secrets live in `.dev.vars` locally (with `.dev.vars.example` committed) and are set with `wrangler secret put` in production.
- Those apps cache with the Workers Cache API, using a TTL table and negative caching.
- The client reads `VITE_WORKER_URL` from `.env`. In dev, Vite proxies API paths to `127.0.0.1:3001`, and `dev` runs QR + Vite + `wrangler dev` with `concurrently`.
- Routex needs a small stateless proxy (see [ADR-002](#adr-002-single-worker-proxy-one-whitelisted-api-origin)) that does HTTP fan-out, caching, JSON normalization and GTFS-RT protobuf decoding.

### Decision

- Build the Routex backend as a **Cloudflare Worker with Hono**, following `apps/birdie`. The layout:
  - `server/index.ts`;
  - `server/routes/*.ts`, one file per API group;
  - `server/providers/*.ts`, implementing `RoutingProvider`, `WalkProvider`, `RealtimeProvider`, `StationProvider`, `GeocodeProvider` and `AlertsProvider`;
  - `server/lib/cache.ts` and `server/lib/cors.ts`;
  - `shared/types.ts` for the normalized types shared with the client.
- Use `wrangler.toml` with the same settings as Birdie.
- Secrets `TMB_APP_ID` and `TMB_APP_KEY` go in `.dev.vars` locally and in `wrangler secret put` for production.
- Use the Cache API with the TTLs from ADR-002, negative caching for upstream errors, and `stale: true` when an expired cached value is served after an upstream failure.
  - Update 2026-12-04: the Cache API is a no-op on `*.workers.dev`, so the cache is layered (per-isolate memory, Cache API on a custom domain, optional `ROUTEX_CACHE` KV for exits/transfers) and production needs a custom domain or the KV binding ([architecture §9.3](./architecture.md#93-caching)).
- Dev scripts follow Birdie: `server` runs `wrangler dev --port 3001 --ip 0.0.0.0`, and `dev` runs QR + Vite + server via `concurrently`.

### Consequences

- Same tooling and conventions as the other apps, and no server to operate for v1.
- Throttles kept in a Worker's memory apply per isolate, not globally. Enforcing a strict global 1 req/s towards FOSSGIS would need a Durable Object or a queue (assumption: per-isolate throttling plus caching is enough during beta).
- Worker CPU-time limits may constrain heavy work, such as GTFS-RT decoding on large feeds or any static GTFS processing. Static extracts (OSM exits, station indexes) are built at build time, not in the Worker. The exact plan limits were not checked (**Unverified**).
- Self-hosted Valhalla or MOTIS (ADR-001, ADR-008) will need a VPS later. The Worker stays the single public API origin in front of it.
- `.dev.vars` must be added to `.gitignore` when the Worker lands. The current scaffold ignores `.env` but not `.dev.vars`.

### Alternatives considered

- **A VPS running Node / Express.** Ops overhead for v1. It may still come later to host the self-hosted routers.
- **Vercel / Netlify functions or Deno Deploy.** Viable, but they break consistency with the rest of the monorepo.
- **No backend at all.** Impossible because of the TMB keys (ADR-002).

### Revisit when

- Self-hosted routing needs a VPS, and it makes sense to colocate the proxy.
- The Worker hits CPU, request or cache limits.
- A mode in v2/v3 needs scheduled ingestion (Cron Triggers, KV or D1, as in `apps/this-day`).

---

## ADR-010: FGC line of a GTFS-RT trip from its static trip-id key

**Status:** Accepted, 2026-12-04 (slice 4)

### Context

- FGC trip updates carry no `route_id` ([data-sources](./data-sources.md#fgc-open-data)). The line was inferred from the stop sequence alone (ordered subsequence of the static patterns + end anchoring). That attributes every outbound L-line trip, but not the inbound trips on the shared trunks (Gràcia → Pl. Catalunya: L6, L7, S1, S2; the Llobregat line into Pl. Espanya: L8 and the S/R lines): 10 of 23 and 7 of 18 trips with an L-line candidate on 2026-12-04, far from the plan's ≥ 90 % gate. Those are the main commuting directions.
- The opaque `trip_id`s of the feed are the static GTFS ones: 63 of 63 found in `trips.txt` (**Verified** 2026-12-04). In the whole static feed, the first byte of the part after `|` maps to one line per network (`6f` L6, `6c` L7, `6a` S1, `68` S2, `62` L12 or L8, `61` S4, `63` S8, ...). FGC does not document this scheme (**Observed**).

### Decision

- `npm run data:fgc` writes `tripKeys` (key → lines of the static trips carrying it) into `server/data/fgc-patterns.json`; the Worker intersects each trip's stop-sequence candidates with the lines of its key (`server/lib/fgc-lines.ts`). The network is decided by the stop sequence (`62` → L8 on the Llobregat line).
- Guard per snapshot: a key whose lines are disjoint from the candidates of any trip carrying it is ignored for the whole snapshot (logged `fgc-coverage:…:x<n>`); an empty intersection keeps the candidates. A changed scheme or an outdated table therefore falls back to stop sequences (schedule on the HUD), never to a wrong line.
- The ≥ 90 % gate is a Worker test over the recorded snapshots.

### Consequences

- Recorded 21:04: 17 of 17 L-line trips attributed; 13:33: 15 of 15; live 22:05: 12 of 12 (sequences alone 10 of 17). Inbound L6/L7 toward Pl. Catalunya and L8 toward Pl. Espanya now get live times.
- 14 table entries (< 1 KB) instead of a per-trip map (~13,000 ids, ~400 KB, outdated with every static release).
- Relies on an undocumented property; the guard and the coverage log make a change visible. Rebuild the table with every new FGC static GTFS.

### Alternatives considered

- **Exact `trip_id` → `route_id` map from `trips.txt`.** Exact while the static feed matches, but ~400 KB in the bundle and silently useless after a static release with new service ids.
- **Static timetable start-anchoring** (match the times against `stop_times.txt`). Needs the timetable in the Worker; heavier and still a heuristic.
- **Per-snapshot calibration** (learn key → line from the trips attributed by stop sequences). No bundled table, but a key seen only on ambiguous trips in a snapshot (late evening) stays unresolved; kept implicitly as the guard.
- **Lower the gate.** Leaves the main commuting directions without live data.

### Revisit when

- FGC adds `route_id` to the trip updates, or publishes a static GTFS whose `trip_id`s no longer follow the scheme (a log shows `:x<n>`).

---

## Prior art (community, Unverified unless noted)

| Project | What Routex takes from it | Source |
|---|---|---|
| RealMapCN | 2×2 tiles, changed-only sends, 4 px / 6° redraw thresholds, ~3 s walking map cadence, reroute after ~4 s off-route and ≥ 15 s between reroutes, text fallback | <https://github.com/jiangmuran/amap-hud-g2> |
| Waypoint (London) | 3 alternatives, 8 saved places, 4 h journey recovery, rail boarding needs confirmation | <https://github.com/hridaya423/waypoint-g2> |
| SubwayQuickExit (Seoul) | Live arrivals every 20 s, Worker hides keys | <https://github.com/KimUJeon/SubwayQuickExit> |
| Simple Transit | Timetable dead-reckoning; dev URL params lat/lng/now/ff (Routex names `ff` `speed`, [architecture §11.1](./architecture.md#111-mock-gps-clock-and-fixtures-locationmock-gpsts-srcdev)) | <https://github.com/dragonautilus/simple-transit> |
| even-g2-notes | Image/text timing measurements (SDK 0.0.13) | <https://github.com/nickustinov/even-g2-notes> |

The awesome-even-realities-g2 index lists about 50 navigation/transit apps and none for Catalunya/TMB/FGC (**Unverified**: count as reported on 2026-12-04, re-check before quoting; <https://github.com/pangoleen/awesome-even-realities-g2>).

## Open-check status

Checks as numbered in [data-sources](./data-sources.md#open-checks). Results are recorded there; this table tracks status. Checks 1–5 are closed; 6 and 7 need a beta build on real hardware and are part of the [beta checklist](./beta-checklist.md), whose results log is where their answers go first.

| # | Owner | Status | Result |
|---|---|---|---|
| 1 | user (TMB keys) | **Answered 2026-12-04** | Planner returns FGC L6/L7/L8/L12 with `mode=SUBWAY,WALK`; WALK legs carry OTP `steps` → TMB steps primary (ADR-008 amended). L8/L12 confirmed by the slice-3 probes |
| 2 | user (TMB keys) | **Answered 2026-12-04** | `accessos` / `fisics` / `corresp` fields known; `CODI_GRUP_ESTACIO` = TMB GTFS parent digits; `EXIT_STATION` name = `NOM_ACCES` |
| 3 | user (TMB keys) | **Answered 2026-12-04** (re-check off-peak) | iMetro trains for L1–L5, L11; none for L9N/L9S/L10N/L10S |
| 4 | — | **Answered 2026-12-04** | TMB metro alerts are in the ATM feed (`TMB_1.<line>.1`) |
| 5 | — | **Answered 2026-12-04** | FGC GTFS-RT covers both networks, no `route_id`: the line comes from stop sequences plus the static trip-id key ([ADR-010](#adr-010-fgc-line-of-a-gtfs-rt-trip-from-its-static-trip-id-key), 100 % of L-line trips in three snapshots); the PHP prefix is intermittent (guard kept). Live check against trains: [beta checklist B2 #12](./beta-checklist.md#b2-hardware-only-checks-collected-during-v1) |
| 6 | user (hardware, beta build) | **Open, hardware only** | Not answerable in the simulator (no location API, no lock). Run [beta checklist B2 #1–#2](./beta-checklist.md#b2-hardware-only-checks-collected-during-v1); the runtime already re-arms a stopped stream (location watchdog, slice 7) |
| 7 | user (hardware, beta build) | **Open, hardware only** | The compass opt-in, the iOS re-tap after a restart and the north-up fallback are implemented (slice 8); whether `AppLocation.heading` arrives while walking and the prompt inside the Even app: [beta checklist B2 #3](./beta-checklist.md#b2-hardware-only-checks-collected-during-v1) |