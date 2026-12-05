# Routex – Data sources

Status: **v1.0 — 2026-12-05** (every provider below that v1 uses is implemented; probes dated where they were made)

This file lists every external service Routex v1 (walking + metro) uses, which role each one plays, how it is called, and what its licence asks of us. It also lists the providers planned for later modes. Related docs: [architecture](./architecture.md), [decisions](./decisions.md). Platform rules: [networking](../../../docs/networking.md), [submission](../../../docs/submission.md).

**Status tags** used in every table:

| Tag | Meaning |
|---|---|
| **Verified** | Read on the official page or confirmed by a live probe on 2026-12-04. |
| **Unverified** | Community source, specification, or inference. Not confirmed against the provider itself. |
| **Open check** | Needs TMB keys or hardware. See [Open checks](#open-checks). |

**Scope reminder.** "Metro" in v1 means TMB L1–L5, L9–L11 and FGC L6, L7, L8, L12. FGC S-lines (Metro del Vallès), Rodalies, tram and bus are out of scope until later versions (see [Later modes](#later-modes-v2v3)). Routex is not an emergency-routing tool.

---

## Contents

1. [Summary matrix](#summary-matrix)
2. [Call path rules](#call-path-rules)
3. [TMB API](#tmb-api)
4. [FGC open data](#fgc-open-data)
5. [ATM / T-mobilitat GTFS-RT alerts](#atm--t-mobilitat-gtfs-rt-alerts)
6. [OSM subway-entrance extract (FGC exits)](#osm-subway-entrance-extract-fgc-exits)
7. [Transitous (fallback planner)](#transitous-fallback-planner)
8. [Walking routers: Valhalla and OSRM (FOSSGIS)](#walking-routers-valhalla-and-osrm-fossgis)
9. [ICGC geocoder](#icgc-geocoder)
10. [Photon](#photon)
11. [Nominatim (fallback only)](#nominatim-fallback-only)
12. [ICGC ContextMaps vector tiles](#icgc-contextmaps-vector-tiles)
13. [OpenFreeMap (tile fallback)](#openfreemap-tile-fallback)
14. [Later modes (v2–v3)](#later-modes-v2v3)
15. [Outbound budget and rate limiting](#outbound-budget-and-rate-limiting)
16. [Attribution and licences](#attribution-and-licences)
17. [app.json network whitelist](#appjson-network-whitelist)
18. [Open checks](#open-checks)

---

## Summary matrix

"Worker" is the Routex Cloudflare Worker (Hono) under `server/`. "WebView" is the app running in the Even Realities App on the phone. Provider interfaces are the ones in `src/data/providers.ts`.

| Need | Provider | Role | Called from | Worker route | Interface |
|---|---|---|---|---|---|
| Walk + metro itineraries (≤3) | TMB Planner (`planner/plan`) | Primary | Worker | `GET /plan` | `RoutingProvider` |
| Walk + metro itineraries (≤3) | Transitous `/api/v6/plan` | Fallback (TMB down, or TMB lacks FGC legs) | Worker | `GET /plan` | `RoutingProvider` |
| Walking turn-by-turn | Valhalla (FOSSGIS) | Primary (beta) | Worker | `GET /walk` | `WalkProvider` |
| Walking turn-by-turn | OSRM foot (FOSSGIS) | Fallback | Worker | `GET /walk` | `WalkProvider` |
| Walking turn-by-turn | Self-hosted Valhalla | Primary before public launch | Worker | `GET /walk` | `WalkProvider` |
| TMB metro live arrivals | TMB iMetro | Primary | Worker | `GET /realtime/metro/:stationCode` | `RealtimeProvider` |
| TMB metro scheduled times | TMB Planner leg times / Transit `horaris` | Fallback (no prediction, e.g. L9/L10) | Worker | `GET /realtime/metro/:stationCode` (`realtime: false`) | `RealtimeProvider` |
| FGC metro live arrivals | FGC GTFS-RT trip updates | Primary | Worker | `GET /realtime/fgc/:stopId` | `RealtimeProvider` |
| FGC metro scheduled times | Itinerary leg times (planner) | Fallback | WebView (from the active itinerary) | none | `RealtimeProvider` |
| TMB station exits (accesses) | TMB Transit `accessos`, `accessos/fisics` | Primary | Worker (refresh job) | `GET /stations/:stationId/exits` | `StationProvider` |
| TMB station exits (accesses) | TMB Static GTFS entrances (`location_type=2`) | Fallback | Build/refresh job | `GET /stations/:stationId/exits` | `StationProvider` |
| FGC station exits | OSM entrance extract (`server/data/osm-exits.json`, one Overpass query at build time) | Primary (only source) | Build-time script (`npm run data:osm`) | `GET /stations/:stationId/exits` | `StationProvider` |
| Transfers inside stations | TMB Transit `corresp` | Primary | Worker (refresh job) | `GET /stations/:stationId/transfers` | `StationProvider` |
| Station and line index | TMB Transit + TMB Static GTFS; FGC GTFS | Primary | Build/refresh job | `GET /stations/...` | `StationProvider` |
| Service alerts, TMB metro | ATM / T-mobilitat GTFS-RT alerts | Primary (coverage is an open check) | Worker | `GET /alerts?lines=` | `AlertsProvider` |
| Service alerts, FGC | FGC GTFS-RT alerts | Primary | Worker | `GET /alerts?lines=` | `AlertsProvider` |
| Address, street and place search | ICGC geocoder `autocompletar` / `cerca` | Primary | **WebView** (direct) | none | `GeocodeProvider` |
| Reverse geocoding | ICGC geocoder `invers` | Primary | **WebView** (direct) | none | `GeocodeProvider` |
| POI search | Photon (komoot) | Primary for POIs | Worker | `GET /geocode/poi` | `GeocodeProvider` |
| Search fallback | Nominatim (OSMF) | Fallback, explicit submit only | Worker | not in the canonical API yet (see [Nominatim](#nominatim-fallback-only)) | `GeocodeProvider` |
| Minimap and overview tiles | ICGC ContextMaps vector tiles | Primary | **WebView** (direct) | none | `map/tiles.ts` |
| Minimap and overview tiles | OpenFreeMap | Fallback | **WebView** (direct) | none | `map/tiles.ts` |

Not used in v1: TMB iBus, FGC vehicle positions, ATM trip updates, OpenRouteService (keyed backup), Overpass at runtime (it is used once per build of the FGC exit extract, [below](#osm-subway-entrance-extract-fgc-exits)).

---

## Call path rules

1. **Keys never reach the `.ehpk`.** TMB `app_id`/`app_key` live only in the Worker (`.dev.vars` locally, `wrangler secret put TMB_APP_ID` / `TMB_APP_KEY` in production). Never put them in a `VITE_*` variable: Vite inlines those into the bundle.
2. **The WebView calls only four origins:** the Worker, `eines.icgc.cat`, `geoserveis.icgc.cat`, `tiles.openfreemap.org`. The three third-party origins send `Access-Control-Allow-Origin: *` (Verified, probe 2026-12-04); the Worker sets its own CORS headers ([architecture §9.6](./architecture.md#96-cors)). Every other provider goes through the Worker, because it needs a key, has no CORS, has a shared quota, needs an identifying User-Agent, or returns data we must clean (FGC protobuf prefix).
3. **The Worker normalizes.** Every route returns the envelope `{ data, source, fetchedAt, sourceUpdatedAt?, stale?: true }` or `{ error: { code, message, param?, retryAfterS? }, status }` ([API contract §2.3–2.4](./api-contract.md#23-response-envelope)), using the shared types in `shared/types.ts`. Provider-specific fields never leak to the client.
4. **Cache TTLs (Workers Cache API):** plan 60 s, walk 10 min, realtime 15 s, exits/stations/transfers 7 d, alerts 60 s, poi 24 h. On upstream failure the Worker serves the last cached copy with `stale: true` if one exists. Negative results (404, empty) are cached too, as in `apps/birdie/server`.
5. **Identify ourselves.** Worker requests to Transitous, FOSSGIS, Photon and Nominatim send `User-Agent: Routex/<version> (+https://github.com/x6arnau/routex-even)`. The contact is the repository URL, never a personal address. The repository must be public with an open-source LICENSE before any Worker build calls Transitous, FOSSGIS, Photon or Nominatim; until then use only fixtures or local routers.

---

## TMB API

Transports Metropolitans de Barcelona. Base URL `https://api.tmb.cat/v1/`. API docs: <https://developer.tmb.cat/api-docs/v1> (viewable in a browser; the portal needs a login to create keys).

### Registration (done by the user)

1. Open <https://developer.tmb.cat> and register a user account (the portal redirects to a login at `auth.tmb.cat`).
2. Read the terms at <https://developer.tmb.cat/docs/terms-conditions>.
3. Create an application. Declare it as "Routex: walking and metro navigation HUD for Even Realities G2 glasses, Catalunya". The licence lets us use the data only for the application declared here, so keep the description accurate.
4. Copy `app_id` and `app_key` into `.dev.vars` (`TMB_APP_ID`, `TMB_APP_KEY`; only `.dev.vars.example` with empty values is committed).
5. Production: `wrangler secret put TMB_APP_ID` and `wrangler secret put TMB_APP_KEY`.
6. After registration, note any quota or plan limit shown on the application page in this file (none is known today).

### Licence obligations (Verified, <https://developer.tmb.cat/docs/terms-conditions>)

- Free, non-exclusive, worldwide, indefinite licence. Reproduction, distribution and derived works are allowed; commercial use is not forbidden.
- **Cite the source and the date of last update** wherever TMB data is shown (see [Attribution](#attribution-and-licences)).
- Do not alter or denature the content. Reformatting into our normalized types is fine; changing meaning (for example inventing arrival times or renaming stations) is not.
- Use the data only for the application declared at registration.
- TMB may change or stop the API or the licence without notice. Every TMB-backed feature needs a fallback path or a clear "not available" state.

### General properties

| Item | Detail | Status | Source |
|---|---|---|---|
| Auth | `app_id` and `app_key` query parameters on every call; 401/403 without them | Verified | <https://developer.tmb.cat/api-docs/v1> |
| CORS | Reflects the request `Origin` with `Allow-Credentials: true`. Not used: keys must not be bundled, so all calls go through the Worker | Verified (probe) | `api.tmb.cat` probe 2026-12-04 |
| Quota | None stated in the terms; no `x-ratelimit-*` headers on 401 responses | Unverified | <https://developer.tmb.cat/docs/terms-conditions> |
| GTFS-RT | TMB publishes none; TMB metro has no real time in Transitous | Verified | <https://mobilitydatabase.org/feeds/gtfs/mdb-2359> |

### Planner (primary itinerary source)

Docs: <https://developer.tmb.cat/api-docs/v1/planner>. The page states it "uses the open source project OpenTripPlanner".

| Item | Detail | Status | Source |
|---|---|---|---|
| Endpoint | `GET https://api.tmb.cat/v1/planner/plan` | Verified | <https://developer.tmb.cat/api-docs/v1/planner> |
| Required params | `fromPlace` (`lat,lon`), `toPlace`, `date` (`MM-DD-YYYY`), `time` (`hh:mm` + `am`/`pm`), `arriveBy`, `mode` (e.g. `TRANSIT,WALK`), `app_id`, `app_key` | Verified | same |
| Optional params | `maxWalkDistance`, `showIntermediateStops` | Verified | same |
| Response | `{ requestParameters, plan: { date, from, to, itineraries[] }, debugOutput, error: { id, msg, message, missing, noPath } }`; `error.message` is `PLAN_OK` on success. 403 on auth error | Verified | same |
| Coverage of FGC L6/L7/L8/L12 | **Yes, with `mode=SUBWAY,WALK`**: FGC L6, L7, **L8 and L12** legs returned (`mode: SUBWAY`, `agencyName: FGC`; L8/L12 confirmed by the slice-3 probes, see [Open check 1 follow-up](#1-planner-fgc-legs-and-walk-steps)). With `mode=TRANSIT,WALK` the planner prefers TMB bus and Renfe Cercanías and returned no FGC leg. It also covers Renfe Cercanías (`RAIL`) and FGC S-lines (`RAIL`), useful for v2 | Verified (keys, 2026-12-04) — [results](#results-2026-12-04) | live probe |
| WALK legs with OTP `steps` (`relativeDirection`, `streetName`, `absoluteDirection`, `distance`) | **Yes.** Step fields: `distance, relativeDirection, streetName, absoluteDirection, stayOn, area, bogusName, lon, lat, elevation, walkingBike`. Includes station steps `ENTER_STATION`, `TRANSFER_STATION` (e.g. `L1 - L2`, 120 m) and `EXIT_STATION` naming the **exit** (e.g. `Mallorca - Marina`) and lifts (`Ascensor - Mallorca - Marina`). Unnamed streets come as `Carrer Sense Nom` with `bogusName: true` | Verified (keys, 2026-12-04) | live probe |
| Leg real-time | Every transit leg had `realTime: false`; arrivals must come from iMetro / FGC GTFS-RT | Verified (keys, 2026-12-04) | live probe |
| Called from | Worker, route `GET /plan`. The Worker converts the ISO `time` to Europe/Madrid local `date`/`time`, sends **`mode=SUBWAY,WALK`** and `showIntermediateStops=true`, drops itineraries that use any line outside the v1 allow-list, and returns at most 3 | Design | — |
| Cache TTL | 60 s | Design | — |

v1 line allow-list (Worker filter, `shared/lines.ts`): TMB `L1 L2 L3 L4 L5 L9N L9S L10N L10S L11`, FGC `L6 L7 L8 L12`, and the leg's `agencyName` must be that line's operator (FGC also has an unrelated `L1`, Lleida–La Pobla, in its GTFS). Planner legs carry the line in `routeShortName` (`L1`, `L6`, `L9S`, ...); TMB stop ids look like `3:1.122` with `stopCode` `122`, which is the iMetro `codi_estacio`; FGC stop ids look like `2:GR1` (platform `stop_id`, no `stopCode`) (Verified 2026-12-04).

### iMetro (TMB metro live arrivals)

Docs: <https://developer.tmb.cat/api-docs/v1/imetro>.

| Item | Detail | Status | Source |
|---|---|---|---|
| Endpoint | `GET https://api.tmb.cat/v1/itransit/metro/estacions?estacions=122,321` (comma-separated station codes) | Verified | <https://developer.tmb.cat/api-docs/v1/imetro> |
| Response | `{ timestamp, linies: [{ codi_linia, nom_linia, nom_familia, codi_familia, color_linia, estacions: [{ codi_via, id_sentit, codi_estacio, linies_trajectes: [{ codi_linia, nom_linia, color_linia, codi_trajecte, desti_trajecte, propers_trens: [{ codi_servei, temps_arribada }] }] }] }] }` | Verified | same |
| Semantics | `codi_via` 1 or 2 (track); `id_sentit` 1 = outbound (anada), 2 = return (tornada); `temps_arribada` is epoch ms | Verified | same |
| Freshness | Prediction based on the last known train position, updated no more often than every 10–15 s | Verified | same |
| Line coverage | **L1–L5 and L11 return trains; L9N, L9S, L10N, L10S and FM (funicular) are listed but `propers_trens` is empty.** Use the timetable for L9/L10 (scheduled, not live). Probed Friday ~17:00 and again ~21:05 (slice 4 recordings `tests/fixtures/tmb/imetro/{sants-l5,diagonal-l3-l5,no-l9}.json`: L5 and L3 with 2 trains per direction, 916 L9S/L10S empty); re-check at the weekend | Verified (keys, 2026-12-04) | live probe |
| Called from | Worker, `GET /realtime/metro/:stationCode`. Polled by the client every 15–20 s only in S6 `approach`, S7 `platform`, S9 `transfer` | Design | — |
| Cache TTL | 15 s (matches the upstream update interval) | Design | — |
| Fallback | No prediction for the station/line → return scheduled times from the active itinerary or Transit `horaris` with `realtime: false`; the HUD shows them as scheduled | Design | — |

Mapping to `Arrival`: `nom_linia` → `line`, `desti_trajecte` → `headsign`, `codi_via` → `track`, `temps_arribada` → `at`, `realtime: true`, `source: 'tmb-imetro'`. `platform` is not provided by iMetro.

### Transit (static network, exits, transfers)

Docs: <https://developer.tmb.cat/api-docs/v1/transit>. Base `https://api.tmb.cat/v1/transit/`. Responses are GeoJSON in EPSG:4326 (change with `srsName`); filter with `filter=FIELD=value`. All Verified on that page.

| Endpoint | Use in Routex |
|---|---|
| `linies/metro` | Line list, codes, colours (station index job) |
| `linies/metro/{codi_linia}/estacions` | Stations per line, with station codes (index; iMetro codes) |
| `linies/metro/{codi_linia}/trams` | Line segments (geometry for the overview, optional) |
| `estacions` | Grouped stations (`codi_grup_estacio`) for interchange stations |
| `estacions/{codi_grup_estacio}/accessos` | **Station accesses = exits** (S6 entrance, S10 exit) |
| `estacions/{codi_grup_estacio}/accessos/{codi_acces}/fisics` | **Physical accesses** (lift, stairs, escalator) → `StationExit.kind` |
| `linies/metro/{l}/estacions/{e}/accessos` | Accesses of one line's station |
| `linies/metro/{l}/estacions/{e}/accessos/fisics` | Physical accesses of one line's station |
| `linies/metro/{l}/estacions/{e}/corresp` | **Transfers** (S9 `transfer`) |
| `estacions/{grup}/accessos/{acces}/corresp` | Connections from an access (to other modes) |
| `linies/metro/{l}/horaris` | Timetables (scheduled fallback, headways) |
| `interc` | Interchanges |
| Bus equivalents (`linies/bus/...`) | Later (v3) |

| Item | Detail | Status | Source |
|---|---|---|---|
| Field contents of `accessos` | `ID_ACCES, CODI_ACCES, NOM_ACCES` (e.g. `Mallorca - Marina`), `CODI_GRUP_ESTACIO, ID_ESTACIO, NOM_ESTACIO, ID_TIPUS_ACCESSIBILITAT, NOM_TIPUS_ACCESSIBILITAT` (`Accessible` / `No accessible`), `NUM_ASCENSORS`, `DATA` (last update, needed for TMB attribution), plus a GeoJSON point. Sagrada Família: 4 accesses | Verified (keys, 2026-12-04) | live probe |
| Field contents of `fisics` | One row per physical element: `NOM_TIPUS_ACCES` (e.g. `Ascensor`, `Escala d'obra`), `CODI_ACCES_FISIC`, `CODI_ACCES`, `NOM_ACCES` | Verified (keys, 2026-12-04) | live probe |
| Field contents of `corresp` | Connections at a station (bus lines etc.): `NOM_LINIA, DESC_LINIA, NOM_OPERADOR, NOM_FAMILIA, NOM_ELEMENT_CORRESP, DESC_CORRESP`. Lists *what* connects, not the in-station path; the path comes from the planner's `TRANSFER_STATION` step | Verified (keys, 2026-12-04) | live probe |
| Matching access/station codes to planner stop ids | Planner `stopCode` = line-station `CODI_ESTACIO` (= iMetro code). The planner's `EXIT_STATION` step name equals `NOM_ACCES`, so exits can be matched by name within the station group. `CODI_GRUP_ESTACIO` is the 7-digit TMB GTFS parent id (`6660216`) | Verified (keys, 2026-12-04) | live probe |
| Station index | `server/data/stations.json`, built by `npm run data:tmb` from `linies/metro` + `linies/metro/{l}/estacions` (138 v1 stations, 163 line-station codes on 2026-12-04); see [API contract §9](./api-contract.md#9-station-identifier-mapping) | Built 2026-12-04 | script |
| Called from | A Worker refresh job builds a station index (stations, accesses, physical accesses, transfers) and serves it via `GET /stations/:stationId/exits` and `GET /stations/:stationId/transfers` | Design | — |
| Cache TTL | 7 d | Design | — |

Mapping to `StationExit`: one exit per access; `name` from the access name; `location` from the GeoJSON point; `kind` from the physical accesses (`stairs`, `escalator`, `elevator`, or `mixed` when there are several); `source: 'TMB'`; `accessible` from `NOM_TIPUS_ACCESSIBILITAT`. Field names confirmed on 2026-12-04 (see [results](#results-2026-12-04)).

### Static GTFS

| Item | Detail | Status | Source |
|---|---|---|---|
| Endpoint | `GET https://api.tmb.cat/v1/static/datasets/gtfs.zip?app_id=<APP_ID>&app_key=<APP_KEY>` | Verified | <https://developer.tmb.cat/api-docs/v1> |
| Update frequency | Weekly | Verified | <https://tmb.cat/en/tmb-app-and-other-apps/tools-for-developers> |
| Size | About 7.6–8.2 MB | Unverified | <https://mobilitydatabase.org/feeds/gtfs/mdb-2359> |
| Contents useful to us | Entrances (`stops.txt`, `location_type=2`), `pathways.txt`, `transfers.txt`. Community counts: ~504 entrances, ~1,065 pathways | Unverified / Open check 2 | <https://github.com/KubaDusza/barcelona-smart-city/blob/main/dev/exploration/mobility_findings.md> |
| Called from | Build/refresh job only (never the WebView). Fallback source for exits and transfers if `accessos`/`corresp` are poor | Design | — |
| Refresh | Weekly, matching TMB's update cadence | Design | — |

### iBus (later)

Bus real-time arrives in v3. Community code uses `https://api.tmb.cat/v1/itransit/bus/parades/{codi}` (legacy `v1/ibus/stops/{code}`). **Unverified**, <https://github.com/alemuro/tmb>. Not used in v1.

---

## FGC open data

Ferrocarrils de la Generalitat de Catalunya. Portal: <https://dadesobertes.fgc.cat> (Opendatasoft). Routex v1 uses FGC for L6, L7, L8 and L12 only.

| Item | Detail | Status | Source |
|---|---|---|---|
| Static GTFS | `https://www.fgc.cat/google/google_transit.zip` (1,213,253 bytes on 2026-12-04; Last-Modified 2026-12-03) | Verified (probe) | <https://dadesobertes.fgc.cat> (`gtfs_zip` dataset) |
| Static GTFS CORS | None | Verified (probe) | same |
| Static GTFS contents | 8 files; **no `pathways.txt`, no entrances** | Verified (probe) | same |
| GTFS-RT trip updates | ODS dataset `trip-updates-gtfs_realtime` (`tripupdates.pb`, ~25 KB) | Verified (probe) | <https://dadesobertes.fgc.cat/api/explore/v2.1/catalog/datasets/trip-updates-gtfs_realtime/records?limit=1> |
| GTFS-RT vehicle positions | ODS dataset `vehicle-positions-gtfs_realtime`. Not used in v1 | Verified (earlier probe) | <https://dadesobertes.fgc.cat/api/explore/v2.1/catalog/datasets/vehicle-positions-gtfs_realtime/records?limit=1> |
| GTFS-RT alerts | ODS dataset `alerts-gtfs_realtime` | Verified (earlier probe) | <https://dadesobertes.fgc.cat/api/explore/v2.1/catalog/datasets/alerts-gtfs_realtime/records?limit=1> |
| File URL resolution | `GET https://dadesobertes.fgc.cat/api/explore/v2.1/catalog/datasets/<id>/records?limit=1` → `results[0].file.url`. Always resolve; don't hard-code the file id | Verified (probe) | same |
| Auth | None | Verified | same |
| CORS (ODS API and file URLs) | `Access-Control-Allow-Origin: *`. We still call it from the Worker (quota, cleaning) | Verified (probe) | same |
| Quota | `x-ratelimit-limit: 5000` per day, reset 00:00 UTC (`x-ratelimit-reset: 2026-12-05 00:00:00+00:00`). **File downloads count too**: `x-ratelimit-remaining` dropped by one on the records call and again on the file download (Observed 2026-12-04). Whether it is per IP is unknown | Verified (limit, file downloads) / Unverified (per IP) | response headers |
| Licence | CC BY 4.0 | Verified | `gtfs_zip` dataset metadata |
| Data freshness | Trip updates are ~1.5–2 min old | Unverified | <https://github.com/Some1sm/Arribo/blob/main/docs/research/catalonia-2026/07-other-modes.md> |
| Line coverage of GTFS-RT | 41–67 trip updates per file; **no `route_id`**; the opaque `trip_id`s are the static GTFS ones (63 of 63 found in `trips.txt`). `stop_id`s are station code + platform digit (`PC2`, `SR1`, `TB1`, `RE1`, `PE1`, ...) covering both the Barcelona–Vallès (L6, L7, L12, S-lines) and Llobregat–Anoia (L8, S/R) networks. Every trip lists its remaining stops up to its terminus, with absolute arrival/departure times. The line is inferred from the stop sequence against the static GTFS, narrowed by the trip-id key ([api-contract §6.2](./api-contract.md#62-get-v1realtimefgcstopid-fgc-gtfs-rt), [ADR-010](./decisions.md#adr-010-fgc-line-of-a-gtfs-rt-trip-from-its-static-trip-id-key)) | Verified (2026-12-04, 5 probes) | live probe + `trips.txt` |
| Stop ids | Same as the static GTFS platform `stop_id`s (2 letters + digit); the parent is the 2-letter prefix | Verified (2026-12-04) | probe + `server/data/stations.json` |

### PHP-prefix issue (Verified, probe 2026-12-04)

On 2026-12-04 `tripupdates.pb` began with **1,366 bytes of PHP warning HTML** before the protobuf payload. A standard GTFS-RT decoder fails on it. The Worker must:

1. Try to decode from byte 0.
2. If that fails, try each offset of a `0x0A` byte (the tag of `FeedMessage.header`) within the first 16 KiB, and accept the first decode that yields `header.gtfs_realtime_version` and a `header.timestamp` within the last 10 minutes.
3. If nothing decodes, keep serving the previous snapshot with `stale: true` and log the event (Workers observability).

Apply the same routine to the alerts feed. Whether the prefix persists is **Open check 5**.

**Follow-up (slice 4, 2026-12-04):** the 13:33 capture (kept as `tests/fixtures/fgc/gtfs-rt/tripupdates-php-prefix.pb`) has 1,366 bytes of HTML **plus a newline**, so the protobuf starts at byte 1,367; the sanitizer finds it there. The files fetched at ~20:50, 21:04, 21:10 and 22:05 the same day were clean. The prefix is intermittent: the sanitizer stays.

**Line inference (slice 4).** Stop-sequence matching with end anchoring attributes every **outbound** L-line trip (L6 to Sarrià, L7 to Av. Tibidabo, L8 to Molí Nou, L12) but not the **inbound** trips on the shared trunks, which match S/R lines too. The trip-id key (first byte of the `trip_id` part after `|`, mapped to lines from the static `trips.txt`, [ADR-010](./decisions.md#adr-010-fgc-line-of-a-gtfs-rt-trip-from-its-static-trip-id-key)) resolves those:

| Snapshot (2026-12-04) | Trips | Sequences alone: attributed / with an L candidate | With the trip-id key | Keys ignored |
|---|---|---|---|---|
| 13:33, recorded (`tripupdates-php-prefix.pb`) | 64 | — | 15 / 15 (100 %) | 0 |
| 21:04, recorded (`tripupdates-clean.pb`) | 63 | 10 / 23 (43 %) | 17 / 17 (100 %) | 0 |
| 21:10, live | 54 | 7 / 18 (39 %) | not measured (before the key) | — |
| 22:05, live (`npm run data:fgc-coverage`) | 41 | 10 / 17 (59 %) | 12 / 12 (100 %) | 0 |

With the key, the S1/S2 trips on the Gràcia → Pl. Catalunya trunk are recognised as S-line trips and drop out of the denominator. The plan's "≥ 90 % of L-line trips" gate is met and enforced by `tests/worker/lib/fgc-lines.test.ts`. The id scheme is undocumented (**Observed**): every snapshot logs keys that contradict a stop sequence (`:x<n>`), and such a key is ignored. Rebuild the table (`npm run data:fgc`) with every FGC static release.

### How Routex uses FGC

| Use | Worker route | Upstream cadence | Route TTL |
|---|---|---|---|
| FGC metro arrivals (S6, S7, S9) | `GET /realtime/fgc/:stopId` | One global trip-updates snapshot, refreshed at most every 60 s and only while someone asks; resolved file URL cached 60 s (re-resolve on 404) | 15 s |
| FGC alerts | `GET /alerts?lines=L6,…` | Global alerts snapshot at most every 5 min (30 min last-good), same snapshot / sanitizer / quota pipeline as trip updates (`server/providers/fgc-alerts.ts`, slice 10) | 60 s |
| Station index (stop ids, names, coordinates) for every FGC station, plus ordered stop sequences per route (S/R lines included, for GTFS-RT line inference) | `server/data/stations.json`, `server/data/fgc-patterns.json` | Build-time from the static GTFS (`npm run data:fgc`, <https://www.fgc.cat/google/google_transit.zip>; 100 stations, 47 patterns, 20 lines on 2026-12-04) | bundled |

**FGC alerts (slice 10, recorded 2026-12-05):** the feed (6.7 KB, 45 entities, no PHP prefix) carried only per-train `OBSERVATIONS_*` notes ("Enllaç amb autobús…", "Els tres primers cotxes"), each with a `stop_id` selector and no `route_id`, in Catalan only, `effect` UNKNOWN_EFFECT. Lines: `route_id` → `routeIdToLine` (L6, L7, L8, L12 kept); a `stop_id` alone only names the lines of a station served by v1 lines alone (L7 Pàdua, El Putxet, Pl. Molina, Av. Tibidabo; L12 Reina Elisenda), else it is dropped (an S/R station cannot say which line a note is for); an `agency_id` alone → every FGC v1 line. None of the recorded notes reaches a v1 line. Fixture: `tests/fixtures/fgc/gtfs-rt/alerts-sample.pb` (unmodified) plus synthetic feeds built in `tests/worker/pbf-writer.ts`.

The 60 s upstream interval is set in [architecture §9.5](./architecture.md#95-fgc-gtfs-rt-fetch-sanitize-decode): the feed is ~1.5–2 min old anyway, and continuous worst-case use is ~3,456 requests/day (see architecture §9.5), under the 5,000 quota. Phones behind carrier NAT would share an IP quota, which is a further reason to keep FGC behind the Worker.

Mapping to `Arrival`: line inferred from the stop sequence (filter to L6/L7/L8/L12), headsign = last station of the matched static pattern, predicted arrival (or departure) time → `at`, `realtime: true`, `source: 'fgc-gtfsrt'`. Uses standard GTFS-RT fields (<https://gtfs.org/documentation/realtime/reference/>; checked against this feed 2026-12-04 with the Worker's own reader, `server/lib/gtfs-rt.ts`).

---

## ATM / T-mobilitat GTFS-RT alerts

Autoritat del Transport Metropolità, integrated feeds (CGIM) at t-mobilitat.cat. Coverage table: <https://t-mobilitat.cat/en/web/t-mobilitat/dades-obertes>.

| Item | Detail | Status | Source |
|---|---|---|---|
| Alerts endpoint | `https://t-mobilitat.cat/opendata/alerts/user/token/open` (protobuf) | Verified (probe, 200) | <https://t-mobilitat.cat/en/web/t-mobilitat/dades-obertes> |
| Trip updates endpoint | `https://t-mobilitat.cat/opendata/trip_updates/user/token/open` (protobuf; JSON at `.../trip_updates/json/user/token/open`). Not used in v1: the 2026-12-04 sample had only `TMB_2.*` (bus) trips for TMB and no FGC | Verified (probe) | same |
| Vehicle positions | `.../vehicle_positions/user/token/open` returns 404 | Verified (probe) | same |
| Auth | Public "open" token in the path | Verified | same |
| CORS | Reflects the request `Origin`. Called from the Worker anyway (protobuf decoding, filtering by line, caching) | Verified (probe) | same |
| Coverage table | Real time listed for TMB, TBS, TBX, AMB | Verified | same |
| TMB metro alerts present? | **Yes.** Metro uses `TMB_1.*` ids (bus is `TMB_2.*`): e.g. `route_id` `TMB_1.1.1` (L1), `TMB_1.5.1` (L5), `stop_id` `TMB_1.517`, `TMB_1.120` (station codes). Texts come in `en`, `es` and `cat` (e.g. "Closed transfer"). The JSON variant `…/alerts/json/user/token/open` works (124 entities on 2026-12-04) | Verified (2026-12-04) | live probe |
| Quota | None published | Verified (absent) | <https://t-mobilitat.cat/web/t-mobilitat/condicions-dades-obertes> |
| Licence | Free reuse; **cite the source and the update date**; do not alter or distort; as-is, no warranty; a dataset's CC licence applies where stated | Verified | <https://t-mobilitat.cat/web/t-mobilitat/condicions-dades-obertes> |
| Called from | Worker, `GET /alerts?lines=L1,L6` (merged with FGC alerts) | Design | — |
| Cache TTL | 60 s | Design | — |

Mapping to `ServiceAlert` uses standard GTFS-RT alert fields (header text, description text, active period, informed entities; <https://gtfs.org/documentation/realtime/reference/>, checked against this feed 2026-12-05). If Open check 4 shows no TMB metro alerts, v1 shows FGC alerts only and the S12 service-alert banner never appears for TMB lines; this limit must be stated on the phone's Licences/About screen.

**Implemented (slice 10, `server/providers/atm-alerts.ts`):** the Worker reads the **JSON** variant (`…/alerts/json/user/token/open`: the same fields with enum names, no protobuf decoding needed; ~230 KB, 123 entities on 2026-12-05), with the `User-Agent`, a 4 s timeout, a 60 s cache and a 30 min last-good copy. `route_id` `TMB_1.<CODI_LINIA>.<n>` → the v1 line with that TMB line code (L1–L5, L11; 91 / 94 → L9S / L9N, 101 / 104 → L10S / L10N, the Transit codes of `server/data/stations.json`); a metro `stop_id` alone (`TMB_1.<CODI_ESTACIO>`) → the line of that code. Everything else (bus `TMB_2.*`, tram `TBX_*` / `TBS_*`, `ROD_*`, `AMB_*`) is dropped. The feed has no `severity_level`: severity comes from `effect` (`NO_SERVICE` → severe; reduced service, delays, detour, modified service → warning; else info). Texts in `en`, `es`, `cat`. Fixture: `tests/fixtures/atm/alerts-sample.json` (5 of the 123 entities, unmodified text).

---

## OSM subway-entrance extract (FGC exits)

FGC publishes no entrances (see above). Routex builds FGC exits from OpenStreetMap **at build time** with **one Overpass API query** per run (`npm run data:osm`, `scripts/data/build-osm-exits.ts`). ADR-005 bans Overpass at runtime only; the Worker and the app never call it. Implemented in slice 6.

| Item | Detail | Status | Source |
|---|---|---|---|
| Input | One POST to `https://overpass-api.de/api/interpreter` (`--endpoint` for another public instance): `railway=subway_entrance` / `railway=train_station_entrance` nodes and `highway=elevator` nodes within 200 m of every FGC station of `server/data/stations.json` (100 stations, every line), plus the `entrance=*` nodes of station buildings (`building=train_station`, `railway=station`, `public_transport=station` ways within 150 m). The raw answer is kept in `.cache/osm/overpass.json` (gitignored); `--offline` rebuilds from it | Implemented | <https://wiki.openstreetmap.org/wiki/Tag:railway=subway_entrance> |
| Usage policy | One request per run, run by hand when the data needs a refresh (never in CI), custom `User-Agent: Routex/0.1 build-osm-exits (+https://github.com/x6arnau/routex-even)`, **no retry loop**: on 429 / 504 / "at capacity" the script stops; run it again later. The query takes ~1 min on the server | Implemented | <https://dev.overpass-api.de/overpass-doc/en/preface/commons.html> |
| Transform | `server/lib/osm-exits.ts` (pure, unit-tested on the recorded sample `tests/fixtures/osm/overpass-sample.json`): each entrance goes to the nearest FGC station within 200 m and to every other one within 100 m and at most 40 m farther (interchange complexes share accesses, e.g. Pl. Molina / Sant Gervasi); entrances whose `operator`/`network` names TMB and not FGC are skipped (interchanges); name = `name` unless it only repeats the station name, else `ref`, else `addr:street`, else the compass point from the station (`NE`); names repeated within a station are told apart by each door's compass point (`Via Augusta-Doctor Roux NE` / `… SW`), never a number; lift = `elevator=yes`, `highway=elevator` on the node, or a street-level lift node (not `indoor=yes` / `location=underground`, not itself an entrance) within 20 m of an entrance not tagged `wheelchair=no`; `conveying=*` → escalator, otherwise stairs (assumption); `wheelchair` is kept in the file, but on the wire `accessible: true` only for a lift entrance (`wheelchair=yes` alone = step-free, not a lift), `false` for `no`/`limited` | Implemented | — |
| Output | `server/data/osm-exits.json`, compact: `{ meta, byStation: { "FGC:GR": [{ id, name, lat, lng, wheelchair?, lift?, escalator? }] } }`, 6-decimal coordinates; `meta.osmBase` = the OSM data date (envelope `sourceUpdatedAt`). Bundled with the Worker and served by `server/providers/fgc-exits.ts` through `GET /stations/FGC:<id>/exits` (`source: 'osm-exits'`, items `source: 'OSM'`) | Implemented | — |
| Coverage (build of 2026-12-05, OSM base 2026-12-05T01:05Z; rebuilt `--offline` from the same answer after the slice 6 review) | 130 exits. **v1 lines (L6, L7, L8, L12): 22 of 24 stations (92 %)**; missing Sant Boi, Molí Nou - Ciutat Cooperativa (no entrance mapped in OSM). Pl. Molina was missing only because each entrance went to its single nearest station: its five accesses lie 50–73 m from it and slightly nearer Sant Gervasi; it now shares them. All 100 FGC stations (S / R lines included): 47 (47 %); the rest are suburban and rural stops with no mapped entrance. Stations without exits answer `data: []` and S10 shows "Sal por cualquier salida" with `Fuente: © OSM` | Verified (build output) | — |
| Safety checks | The script refuses an answer whose `remark` reports an Overpass runtime error (query timeout / out of memory come back as HTTP 200 with partial `elements`) or that has no elements, and does not overwrite `osm-exits.json` when the new extract's v1 coverage is below 80 % or it lost more than 20 % of the current file's stations with exits (`--force` overrides; `overpassProblem` / `coverageRegression`, unit-tested) | Implemented | <https://dev.overpass-api.de/overpass-doc/en/preface/commons.html> |
| Known limitation | Untagged metro accesses next to an FGC station (no `operator` / `network`) cannot be told from FGC ones: at Pl. Espanya `Creu Coberta`, `Tarragona` and `Avinguda Paral·lel` look like TMB L1/L3 Espanya accesses. Filtering them by TMB access names would need the TMB access list at build time (it is fetched at runtime with the app key only); not done. They are real entrances to the same underground complex, so S6/S10 still point at a door into the station | Assumption | — |
| Refresh | By hand, monthly or when an FGC station changes; review the diff of `osm-exits.json` | Design | — |
| Licence | ODbL 1.0. Credit "© OpenStreetMap contributors" (NOTICE; S10 `Fuente: © OSM`; envelope `source: 'osm-exits'`, [API contract §2.13](./api-contract.md#213-attribution)). `osm-exits.json` is a derived database: if distributed publicly, under ODbL | Verified | <https://osmfoundation.org/wiki/Licence/Attribution_Guidelines> |
| Runtime alternative | OpenFreeMap z14 `poi` layer has class `entrance` (subway entrances) in central Barcelona; ICGC tiles have none. Not used in v1 (tiles are ~1.3 MB decoded) | Verified (probe) | <https://github.com/openmaptiles/openmaptiles/blob/master/layers/poi/mapping.yaml> |

```bash
npm run data:osm                    # one Overpass request → server/data/osm-exits.json + coverage report
npm run data:osm -- --offline       # rebuild from .cache/osm/overpass.json (no network)
npm run data:osm -- --print-query   # the Overpass QL only
```

The Geofabrik PBF + `osmium` pipeline of the original design (a 275 MB download for ~150 nodes) was replaced by this single query. The extract covers FGC stations only: the TMB fallback to OSM when Transit `accessos` fails (API contract §7.1) is not implemented; TMB keeps its 30-day last-good copy.

---

## Transitous (fallback planner)

Community-run MOTIS 2 instance (Server `MOTIS v2.11.4`). Policy: <https://transitous.org/api/>.

| Item | Detail | Status | Source |
|---|---|---|---|
| Endpoint | `GET https://api.transitous.org/api/v6/plan` (pin v6; v5 also works) | Verified (probe) | <https://transitous.org/api/> |
| Params we use | `fromPlace`, `toPlace`, `time`, `arriveBy`, `transitModes=SUBWAY`, `directModes=WALK`. `numItineraries` only applies with `timetableView=true`; trim to 3 in the Worker | Verified | <https://raw.githubusercontent.com/motis-project/motis/master/openapi.yaml> |
| Coverage | TMB, FGC, Rodalies, AMB, TRAM in Catalunya. `SUBWAY` returns TMB L-lines and FGC L6/L7 (`agencyName: FGC`) | Verified (probe) | <https://raw.githubusercontent.com/public-transport/transitous/main/feeds/es.json> |
| Real time | No TMB metro real time; FGC legs showed `realTime:false` in samples | Verified (TMB) / Unverified (FGC) | same |
| Walking steps | Only `CONTINUE`/`STAIRS`: useless for turn-by-turn. Walking maneuvers come from `/walk` | Verified (probe) | same |
| Auth | None | Verified | <https://transitous.org/api/> |
| CORS | `*`. Called from the Worker anyway (User-Agent, cache, one code path) | Verified (probe) | same |
| Policy | Open-source **and non-commercial** clients only; more than 720 `/plan` per 24 h is heavy use (coordinate with maintainers); send a User-Agent (or Referer) with contact; best effort, may be withdrawn; **staging must not be used by apps** | Verified | <https://transitous.org/api/> |
| Attribution | Link to <https://transitous.org/sources/> and follow OSM attribution guidelines | Verified | <https://transitous.org/api/> |
| Role | Fallback for `GET /plan` when the TMB Planner errors, times out, or returns no v1 itinerary (implemented in slice 5, `server/providers/transitous.ts`). The FGC merge is not needed: the TMB Planner returns FGC L-lines (Open check 1) | Implemented | — |
| Stop ids | `<feed>_<GTFS stop_id>`: TMB metro `…(Bus-y-Metro)_1.518` (route type `1` + iMetro code; parent `…_P.6660319` = `CODI_GRUP_ESTACIO`), FGC `…_GR1` (parent `…_GR`). The Worker maps them with the bundled station index (`TMB:<grup>` / `FGC:<parent>` + `realtimeId`) | Observed (recorded 2026-12-04 23:40, `tests/fixtures/transitous/plan-{ft1,ft3-gracia}.json`) | live probe |
| Response extras | Echoes `requestParameters` and `debugOutput` (dropped); `direct[]` walk-only connections (ignored) | Observed | live probe |
| Cache TTL | 60 s | Design | — |

Consequences: while Transitous is in the stack, Routex must stay non-commercial and its repository must carry an open-source licence. Apply the same v1 line allow-list as for the TMB Planner.

---

## Walking routers: Valhalla and OSRM (FOSSGIS)

Both are public servers run by FOSSGIS e.V. on OSM data. They feed `GET /walk` (`WalkRoute` = geometry + `Maneuver[]`).

### Valhalla (primary, beta)

| Item | Detail | Status | Source |
|---|---|---|---|
| Endpoint | `https://valhalla1.openstreetmap.de/route` (pedestrian costing) | Verified (probe) | <https://valhalla.github.io/valhalla/api/route/api-reference/> |
| Output | Maneuvers with type, street names, length and text (Catalan `ca-ES` and Spanish available); shape as polyline6. Noisy: a ~1 km test route had 14 maneuvers, including keep left/right | Verified (probe) | same |
| Auth | None | Verified | same |
| CORS | `*`. Called from the Worker (rate limit, User-Agent, cache) | Verified (probe) | `https://valhalla1.openstreetmap.de/route` probe 2026-12-04 |
| Policy | Max 1 request/s; best effort; high-traffic sites reportedly not permitted | Unverified (terms page behind a bot wall) | <https://fossgis.de/arbeitsgruppen/osm-server/nutzungsbedingungen> |
| Licence / attribution | OSM data: "© OpenStreetMap contributors" | Verified | <https://osmfoundation.org/wiki/Licence/Attribution_Guidelines> |
| Cache TTL | 10 min | Design | — |
| Observed output | `type` 1, 3, 4, 6, 9, 10, 15, 23, 24 and 39 (`ElevatorEnter`, at the end of the Hotel → Espanya L3 walk) in the recorded routes; 40 (`StepsEnter`) in the live smoke near Passeig de Gràcia; `begin_shape_index` into the polyline6 shape; `street_names[0]`; `length` in km. Recorded 2026-12-04 (`tests/fixtures/valhalla/route-{provenca-pedrera,espanya-hotel}.json`) | Observed | live probe |

### OSRM foot (fallback)

| Item | Detail | Status | Source |
|---|---|---|---|
| Endpoint | `https://routing.openstreetmap.de/routed-foot/route/v1/foot/{lon},{lat};{lon},{lat}?steps=true&geometries=polyline6&overview=full` | Verified (probe) | <https://routing.openstreetmap.de/about.html> |
| Output | Steps with `maneuver.type`, `maneuver.modifier`, `name`; no instruction text | Verified (probe) | same |
| Auth | None | Verified | same |
| CORS | `*`. Called from the Worker | Verified (probe) | `https://routing.openstreetmap.de/routed-foot/route/v1/foot/…` probe 2026-12-04 |
| Policy | "One request per second max", no scraping, no heavy usage, valid User-Agent and referrer, attribution plus a "fix the map" link | Verified | <https://routing.openstreetmap.de/about.html> |
| Cache TTL | 10 min | Design | — |
| Observed output | `code: "Ok"`; steps `depart`, `turn`, `continue`, `end of road`, `arrive` with `modifier` (`uturn`, `slight right` included); unnamed footways have `name: ""`. Recorded 2026-12-04 (`tests/fixtures/osrm/route-*.json`) | Observed | live probe |

Not usable: the public OSRM demo (`router.project-osrm.org`) ignores the `foot` profile and routes by car (Verified probe, <https://github.com/Project-OSRM/osrm-backend/wiki/Demo-server>). OpenRouteService moved to `api.heigit.org` and needs a key (Verified, <https://ask.openrouteservice.org/t/deprecating-api-openrouteservice-org-in-favour-of-api-heigit-org/7912>): keyed backup only, not in v1.

### Normalization and self-host plan

- The Worker maps both routers to `Maneuver { type, direction, distanceM, street, instruction, location }`, merges consecutive same-street maneuvers, drops turns shorter than ~15 m and collapses keep-left/right noise. HUD text comes from `src/i18n/{es,en}.ts`; the router's `instruction` is only a fallback.
- **Etiquette (implemented, slice 5):** every call carries `User-Agent: Routex/0.1 (+https://github.com/x6arnau/routex-even)` (no personal data) and goes through a 1 request/s slot per host (`server/lib/upstream-guard.ts`, per isolate until a Durable Object); a request that would wait longer than its share of the 5 s `/walk` chain budget (≤ 1 s for Valhalla, ≤ 2 s for the last router) moves to the next router, and a local throttle is never cached as an upstream error ([api-contract §2.11–2.12](./api-contract.md#211-rate-limiting)). Answers are cached 10 min (24 h last-good). The recorder spaces its calls ≥ 1.1 s.
- If both routers fail, the client derives turns from bearing changes along the planner's walk-leg geometry (degraded mode).
- **Before public launch:** self-host Valhalla with a Catalunya extract (same Geofabrik PBF) and point `WalkProvider` at it. The FOSSGIS servers stay as fallback for development and beta. Cost and RAM are estimates to confirm with a test import.

---

## ICGC geocoder

Institut Cartogràfic i Geològic de Catalunya. Docs: <https://openicgc.github.io/geocodificador-doc_en>. Called **directly from the WebView** (`src/data/geocode-icgc.ts`).

| Item | Detail | Status | Source |
|---|---|---|---|
| Endpoints | `https://eines.icgc.cat/geocodificador/cerca`, `/autocompletar`, `/invers` | Verified (probe) | <https://openicgc.github.io/geocodificador-doc_en> |
| Params | `text` (municipality after a comma), `layers` (`address`, `tops`, `topo1`, `topo2`, `pk`, …), `size` (default 10, max 40), `focus.point.lat` / `focus.point.lon`; `invers` takes `lat`, `lon` | Verified | <https://openicgc.github.io/geocodificador-doc_en/parametres_autocompletar> |
| Response | GeoJSON FeatureCollection; properties include `etiqueta`, `nom`, `municipi` | Verified (probe) | same |
| Ordering | Responses can arrive out of order: tag each request with a sequence number and drop stale ones | Verified | same |
| Auth | None | Verified (probe) | `https://eines.icgc.cat/geocodificador/autocompletar` probe 2026-12-04 |
| CORS | `*` | Verified (probe) | `https://eines.icgc.cat/geocodificador/autocompletar` probe 2026-12-04 |
| Quota / policy | None published; ICGC may slow or block on excessive use or misuse | Verified | <https://www.icgc.cat/en/ICGC/Public-Information/Transparency/Re-use-information> |
| Licence | ICGC data CC BY 4.0, always cite ICGC (Verified, re-use page); the geocoder output's own licence is not stated (Unverified, treated as CC BY 4.0) | Verified / Unverified | same |
| Strength | Official addresses, street numbers, toponyms, metro stations. Weak on POIs (Photon covers those) | Verified (probe) | `https://eines.icgc.cat/geocodificador/autocompletar` probe 2026-12-04 |
| Our usage | `autocompletar` with `layers=address,topo1,topo2`, `size=5` (per layer: up to 15 features), `focus.point` = the glasses' last fix **rounded to 3 decimals**, ≥ 3 characters, debounced 300 ms, the previous request aborted and late answers dropped (`src/data/geocode-icgc.ts`, `geocode.ts`, slice 8). `invers` is implemented in the client (`reverse`) but no screen uses it yet; `cerca` on submit is not implemented (autocomplete covers v1) | Implemented (slice 8) | — |
| Response details | `distancia` is in **km**; `etiqueta` of an address ends with ` - [primer portal]` (stripped for the label); `layer` `address` / `topo1` / `topo2` (`addendum.tipus` e.g. `Barri`, `Equipament`) | Verified (recorded answer `tests/fixtures/icgc/autocompletar-sagrada-familia.json`, 2026-12-05) | same |
| Cache | In-memory per page session, no persistent cache: complete merged answers (ICGC + Photon, neither failed) keyed by normalised text + focus rounded to 3 decimals, ≤ 50 entries, least recently used evicted (`src/data/geocode.ts` `createGeocoder`). Answers with a failed source are not cached, so the next keystroke retries it | Implemented (slice 8) | — |

Privacy: the WebView sends the typed text and the focus point (user position) to ICGC. The privacy policy must list ICGC.

---

## Photon

komoot's public Photon instance (OSM-based). Called from the Worker via `GET /geocode/poi?q=&lat=&lon=`.

| Item | Detail | Status | Source |
|---|---|---|---|
| Endpoint | `https://photon.komoot.io/api?q=<q>&bbox=0.15,40.5,3.35,42.9&lang=default` | Verified (probe) | <https://photon.komoot.io/> |
| `lang` | Only `default`, `de`, `en`, `fr`; `ca`/`es` return 400. Use `lang=default` (local names) | Verified (probe) | same |
| Location bias | `lat`/`lon` parameters | Unverified | <https://github.com/komoot/photon> |
| Filtering | Drop `railway=construction` and other non-destination results by `osm_key`/`osm_value` | Verified (probe) | `https://photon.komoot.io/api` probe 2026-12-04 |
| Auth | None | Verified | `https://photon.komoot.io/api` probe 2026-12-04 |
| CORS | `*`. Called from the Worker (cache, fair-use control) | Verified (probe) | `https://photon.komoot.io/api` probe 2026-12-04 |
| Policy | "please be fair - extensive usage will be throttled"; no availability guarantee | Verified | <https://photon.komoot.io/> |
| Licence | Data: ODbL (OSM). Software: Apache 2.0 | Verified | <https://github.com/komoot/photon> |
| Cache TTL | 24 h | Design | — |
| Later | Self-host with the Spain dump `photon-db-spain-1.0-latest.tar.bz2` | Verified (exists) | <https://download1.graphhopper.com/public/europe/spain/index.html> |

The phone merges ICGC and Photon results and removes duplicates within ~50 m (`mergePlaces`, slice 8): places containing every typed word (accent-insensitive) first, then by 1 km distance bucket, inside a bucket stations, landmarks (tourism, historic, leisure, places of worship…), places, addresses, other POIs; at most 8. ICGC and Photon run in parallel and either alone is enough: when ICGC fails the Photon list is shown with a "some results may be missing" note (the fallback), and vice versa; only both failing shows the error with Retry.

**Implemented (slice 8):** `GET /v1/geocode/poi` (`server/routes/geocode.ts`, `server/providers/photon.ts`, mapper `shared/photon.ts`): Routex User-Agent, 1 request/s slot (wait ≤ 1 s), 4 s timeout, 24 h cache / 7 d last-good / 24 h negative cache. Live smoke 2026-12-05 through `wrangler dev`: `q=sagrada familia` (bias 41.39,2.17) → 8 places, MISS then HIT for ` Sagrada  Familia` with bias 41.391,2.168 (same normalized key). Recorded answer: `tests/fixtures/photon/search-sagrada-familia.json`.

---

## Nominatim (fallback only)

OpenStreetMap Foundation public instance.

| Item | Detail | Status | Source |
|---|---|---|---|
| Endpoint | `https://nominatim.openstreetmap.org/search` | Verified | <https://operations.osmfoundation.org/policies/nominatim/> |
| Policy | Absolute max 1 request/s; **no autocomplete** ("you must not implement such a service on the client side using the API"); identifying User-Agent or Referer; cache results | Verified | same |
| CORS | `*`. Called from the Worker only (rate limit, User-Agent) | Verified (probe) | `https://nominatim.openstreetmap.org/search` probe 2026-12-04 |
| Licence | ODbL; attribution required | Verified | same |
| Role | One-shot fallback when the user explicitly submits a search and ICGC + Photon return nothing. Never on keystrokes | Design | — |
| Worker route | Not in the canonical Worker API. Proposal: `GET /geocode/search?q=` (to be agreed in [architecture](./architecture.md)) | Assumption | — |
| Cache TTL | 24 h (same as poi) | Assumption | — |

---

## ICGC ContextMaps vector tiles

Called **directly from the WebView** (`src/map/tiles.ts`) for the S4 minimap and S5 overview.

| Item | Detail | Status | Source |
|---|---|---|---|
| Endpoint | `https://geoserveis.icgc.cat/vector-tiles/contextmaps/{z}/{x}/{y}.pbf` | Verified | <https://www.icgc.cat/en/Tools-and-viewers/Viewers/ContextMaps> |
| Zoom | z ≤ 16 (z17 returns 404). Overzoom from z16 if needed | Verified (probe) | `https://geoserveis.icgc.cat/vector-tiles/contextmaps/16/…` probe 2026-12-04 |
| Schema | OpenMapTiles (+ ICGC). Layers seen: `transportation`, `transportation_name`, `building`, `water`, `landuse`, `place`, `waterway`, `poi`. No subway entrances | Verified (probe) | same |
| Do not use | `servei/catalunya/mapa-base2/vt/...` from the style JSON: stops at z15, lacks `poi` and `transportation_name` | Verified (probe) | style JSON <https://geoserveis.icgc.cat/contextmaps/icgc_mapa_base_gris_simplificat.json> probe 2026-12-04 |
| Auth | None | Verified | `https://geoserveis.icgc.cat/vector-tiles/contextmaps/16/…` probe 2026-12-04 |
| CORS | `*`; `Content-Encoding: gzip` (browser decodes) | Verified (probe) | `https://geoserveis.icgc.cat/vector-tiles/contextmaps/16/…` probe 2026-12-04 |
| Policy | Usable as "Map as a Service" on third-party sites; no published quota | Verified | same |
| Licence | CC BY 4.0 in Catalonia (ICGC data); ODbL elsewhere (OSM) | Verified | same |
| Attribution | "ContextMaps: Institut Cartogràfic i Geològic de Catalunya \| © OpenMapTiles © OpenStreetMap contributors" | Verified | style JSON <https://geoserveis.icgc.cat/contextmaps/icgc_mapa_base_gris_simplificat.json> |
| Attribution (verbatim) | Style JSON: "ContextMaps: Institut Cartogràfic i Geològic de Catalunya \| Mapa resta del món: © OpenMapTiles © OpenStreetMap contributors"; Routex uses the shortened form from the brief (row above) | Verified | same style JSON |
| Decoding | `@mapbox/vector-tile@3` + `pbf@5` (`PbfReader`); pinned `3.0.0` / `5.2.1` (slice 9) | Verified | <https://github.com/mapbox/vector-tile-js> |
| Cache | IndexedDB LRU, 200 tiles, 7 d per tile, `transportation` layer only (a z16 tile: ~19 KB → ~2 KB) | Implemented (slice 9, `map/tiles.ts`) | architecture §7.2 |
| Probe (slice 9) | `16/33159/24480` (Plaça d'Espanya): 200, `Access-Control-Allow-Origin: *`, gzip 10.9 KB (18.7 KB decoded). Gzip sizes grow fast at low zoom: z15 ~41 KB, z14 ~147 KB, z13 ~400 KB per tile, so the overview draws streets only at display zoom ≥ 13.5 (tiles z14–16) and the route alone below that. `transportation` classes seen in Barcelona: `minor`, `minor_limit` (curb lines, not drawn), `busway`, `service`, `pedestrian`, `sidewalk` (not drawn), `rail` (`brunnel=tunnel` for the metro, not drawn); the ICGC `building` layer holds block outlines | Verified (probe 2026-12-05) | same |

At z16 and 41.4° N one pixel is ~1.79 m, so a 288×144 minimap covers ~516×258 m.

---

## OpenFreeMap (tile fallback)

Called **directly from the WebView** when ICGC tiles fail.

| Item | Detail | Status | Source |
|---|---|---|---|
| TileJSON | `https://tiles.openfreemap.org/planet` (gives the versioned tile path, e.g. `planet/20261122_124456_pt/{z}/{x}/{y}.pbf`) | Verified (probe) | <https://openfreemap.org/> |
| Zoom | z0–14 (overzoom for the minimap) | Verified (probe) | same |
| Schema | OpenMapTiles; includes `poi` class `entrance` | Verified (probe) | `https://tiles.openfreemap.org/planet` probe 2026-12-04 |
| Auth | None | Verified | <https://openfreemap.org/> |
| CORS | `*` | Verified (probe) | `https://tiles.openfreemap.org/planet` probe 2026-12-04 |
| Policy | Free, no request limits, commercial OK, no SLA, may stop without notice. No automated collection except **user-initiated** offline downloads of ≤ 3,000 tiles / 50 MB, ≤ 4 parallel requests, unique User-Agent | Verified | <https://openfreemap.org/tos/> |
| Licence | OSM data, ODbL | Verified | same |
| Attribution | "OpenFreeMap © OpenMapTiles Data from OpenStreetMap" | Verified | TileJSON |
| Cache | TileJSON 1 h (its `max-age=3600`); tiles in the same IndexedDB LRU, 7 d | Implemented (slice 9) | — |
| Probe (slice 9) | TileJSON 200, CORS `*`, `max-age=3600`; tile path `planet/20261122_124456_pt/{z}/{x}/{y}.pbf`. Routex asks for the z ≤ 14 parent of the wanted tile when ICGC fails or backs off (2 ICGC network failures in a row, cache hits not counted: ICGC skipped for 2 min), never prefetches it; the TileJSON request has the same 8 s timeout as tiles and is shared by concurrent loads; after 2 OpenFreeMap network failures in a row only cached OpenFreeMap tiles are used for 1 min | Verified (probe 2026-12-05) | `https://tiles.openfreemap.org/planet` |
| v1 rule | No route-corridor prefetch from OpenFreeMap (the WebView cannot set a User-Agent; prefetch would count as an offline download). Prefetch, if any, only from ICGC | Design | — |

---

## Later modes (v2–v3)

None of these are called in v1. They are listed so the Worker's provider interfaces stay general.

| Mode (version) | Provider | Endpoint(s) | Auth | CORS | Licence / attribution | Status | Source |
|---|---|---|---|---|---|---|---|
| Rodalies (v2) | Renfe static GTFS (all Spain Cercanías; filter Catalan lines) | `https://ssl.renfe.com/ftransit/Fichero_CER_FOMENTO/fomento_transit.zip` (~15.8 MB) | None | None → Worker | CC BY 4.0; **"Origen de los datos: Renfe Operadora"** + update date; don't distort; no endorsement implied | Verified | <https://data.renfe.com/dataset/horarios-cercanias>, <https://data.renfe.com/legal> |
| Rodalies (v2) | Renfe GTFS-RT | `https://gtfsrt.renfe.com/trip_updates.pb` (`.json`), `vehicle_positions.pb`, `alerts.pb`; regional `trip_updates_LD.pb`, `vehicle_positions_LD.pb` | None | None → Worker | CC BY 4.0, same attribution | Verified (trip updates probed) | <https://data.renfe.com/legal> |
| FGC rail S/R (v2) | Same FGC feeds as above, wider line filter | as [FGC](#fgc-open-data) | None | `*` (ODS) | CC BY 4.0 | Verified | <https://dadesobertes.fgc.cat> |
| TRAM (v3) | TRAM Barcelona open data | GTFS `https://opendata.tram.cat/GTFS/zip/TBX.zip`, `.../TBS.zip`; REST `https://opendata.tram.cat/api/v1/...` | GTFS none; API **OAuth2** client credentials (`POST /connect/token`, 1 h token, `Authorization: Bearer`) | None → Worker | "Powered by TRAM Barcelona", 1-year agreement (manual is v1.0, 2017) | Verified (OAuth2, manual) / Unverified (terms) | <https://opendata.tram.cat/manual_en.pdf> |
| AMB bus (v3) | AMB GTFS-RT | `https://www.ambmobilitat.cat/transit/trips-updates/trips.bin`, `https://www.ambmobilitat.cat/transit/alerts/alerts.bin`; static `https://www.ambmobilitat.cat/OpenData/google_transit.zip` (401 to curl) | None (RT) | None → Worker | Not stated | Verified (RT) / Unverified (static, licence) | <https://mobilitydatabase.org/feeds/gtfs_rt/mdb-2368> |
| TMB bus (v3) | TMB iBus / Transit bus endpoints; ATM `TMB_2.*` trip updates | see [TMB](#tmb-api) | TMB keys | Worker | TMB terms | Unverified | <https://developer.tmb.cat/api-docs/v1> |
| Interurban bus (v3) | Generalitat interurban GTFS | `https://territori.gencat.cat/.../busos-interurbans-GTFS.zip` (~24 MB) | None | `*.gencat.cat` only (invalid for us) → Worker | Not confirmed | Verified (exists) | <https://mobilitydatabase.org/feeds/gtfs/mdb-2926> |
| All operators | ATM integrated feeds (CGIM) | GTFS-RT trip updates/alerts (see [ATM](#atm--t-mobilitat-gtfs-rt-alerts)); integrated static GTFS via token registration | Open token / free token | Reflects origin | Cite source + update date | Verified (RT) / Unverified (static flow) | <https://t-mobilitat.cat/en/web/t-mobilitat/dades-obertes> |

---

## Outbound budget and rate limiting

Upstream limits the Worker must respect. A per-isolate limiter is approximate on Cloudflare; a global limit needs a Durable Object or the Workers rate-limiting binding (choice recorded in [architecture](./architecture.md)).

| Upstream | Limit | Worker control |
|---|---|---|
| TMB (all) | Unknown | Cache per TTL table; one iMetro request serves every user at that station for 15 s |
| FGC ODS | 5,000/day | Global snapshots (60 s trip updates, 5 min alerts), URL resolution cached 60 s |
| ATM alerts | None published | 60 s cache |
| Transitous | > 720 `/plan` per 24 h = coordinate | Used only as fallback; 60 s cache; count daily calls in logs |
| Valhalla FOSSGIS | 1 req/s (Unverified) | Global 1 rps; overflow → OSRM; client reroutes at most every 15 s |
| OSRM FOSSGIS | 1 req/s | Global 1 rps; overflow → degraded client-side turns |
| Photon | Fair use | 24 h cache, debounce on the phone, per-client limit |
| Nominatim | 1 req/s, no autocomplete | Global 1 rps, explicit submit only |
| ICGC (WebView) | Fair use | 300 ms debounce, `size=5`, drop stale responses |
| Tiles (WebView) | Fair use / OpenFreeMap ToS | LRU cache; redraw only on movement > 4 px or heading change > 6° |

---

## Attribution and licences

### Rules

- **TMB:** source **and date of last update**. "Date of last update" = the date of the TMB static data the Worker holds (station index/GTFS build date) for static data; live arrivals carry their fetch time. The Worker returns both dates in a small `GET /stations/...` metadata field or the envelope's `fetchedAt` (exact field to be fixed in [architecture](./architecture.md); assumption).
- **ATM / T-mobilitat:** source and update date.
- **FGC, ICGC:** CC BY 4.0 → credit, licence name/link, and indicate changes ("adapted").
- **OSM (via ICGC outside Catalonia, OpenFreeMap, OSM extract, Photon, Nominatim, Valhalla, OSRM):** "© OpenStreetMap contributors", ODbL. A start-up splash is acceptable if the credit stays findable afterwards (Licences screen) (<https://osmfoundation.org/wiki/Licence/Attribution_Guidelines>). The live minimap is not a "static image", so the small-image exemption does not apply.
- **Transitous:** link to <https://transitous.org/sources/>. **OSRM FOSSGIS:** attribution + "fix the map" link.
- Glyphs: `©` (U+00A9) and `·` (U+00B7) are in the Latin-1 range the glasses render ([display](../../../docs/display.md#available-glyphs)). No emoji.

### Glasses: start-up splash (S12 `boot` card, shown on cold start until the first click or 5 s)

The boot card doubles as the attribution splash ([HUD S12](./hud-design.md#s12-system-system-states) `boot` variant; final copy and keys `sys.splash.*` in [HUD §14](./hud-design.md#14-copy-table-es--en)). `title` `Routex`, `main` 4 lines (the card holds at most 4, each ≤ 544 px). Placeholder `{tmbDate}` in `dd/mm/yyyy` (ES) or `yyyy-mm-dd` (EN).

| ES | EN |
|---|---|
| `Datos: TMB ({tmbDate}) · FGC · ATM` | `Data: TMB ({tmbDate}) · FGC · ATM` |
| `Mapa: ICGC · OpenFreeMap · © OpenMapTiles · © OSM` | `Map: ICGC · OpenFreeMap · © OpenMapTiles · © OSM` |
| `Rutas a pie: FOSSGIS` | `Walking routes: FOSSGIS` |
| `Licencias: móvil > Licencias` | `Licences: phone > Licences` |

The full forms (FGC CC BY 4.0 and its date, "© OpenStreetMap contributors", Valhalla/OSRM) are on the phone Licences screen. When the Transitous fallback produced the plan, S3 `routeOptions` `detail` line 2 reads `Fuente: Transitous · act. {hh:mm}` / `Source: Transitous · upd. {hh:mm}`. The phone route preview credits the same way, with the plan's fetch time (`JourneySnapshot.planFetchedAt`, the engine's `planFetchedAt`): `Fuente: TMB · act. {hh:mm}` / `Source: TMB · upd. {hh:mm}`, `Source: Transitous · upd. {hh:mm} · © OpenStreetMap contributors`, `Source: TMB · Transitous · upd. {hh:mm}` (`src/i18n/phone.ts` `route.source.*`).

### Glasses: overview credit (S5 `overview`)

S5 credit: drawn into `tileSE` (bottom-right) as part of the map image, not as a text container ([HUD S5](./hud-design.md#s5-overview-overview-map)).

| Tiles in use | ES / EN (`overview.credit.*`) |
|---|---|
| ICGC ContextMaps | `ICGC · © OSM` |
| OpenFreeMap | `OFM · © OSM` |

The S4 minimap carries no text credit (no room); the splash plus the Licences screen covers it.

Implemented in slice 9 (`map/overview.ts` `creditText`, kept equal to the `overview.credit.*` copy by `tests/unit/map/render.test.ts`): a 7-px bitmap font at grey level 4 on a black knock-out box. `OFM · © OSM` shows when the frame was drawn only from OpenFreeMap tiles.

### Phone: Licences screen (`src/phone/licences.tsx`)

One entry per provider, with the strings below, a link, and (where required) the last-update date. **Implemented (slice 8, `src/phone/licences-data.ts`):** TMB, FGC, ATM, ICGC geocoder, ICGC ContextMaps, OpenStreetMap, walking routes (FOSSGIS), Transitous and Photon, with these strings. Dates (`src/data/data-dates.ts` `DATA_DATES`, shared with the HUD boot card; `tests/unit/data/data-dates.test.ts` fails when they drift from the data files): TMB `{tmbDate}` = `server/data/stations.json` `meta.tmb.dataDate` (the Transit `DATA` field), also on the HUD boot card; FGC `{fgcDate}` = the FGC GTFS build of `server/data/fgc-patterns.json`; ATM is live data, credited with "time of each request" (its feed has no single static date); the OpenStreetMap entry also names the FGC exits extract and its date (`osm-exits.json` `meta.osmBase`). OpenFreeMap was added with the map slice (9) (the entry after ICGC ContextMaps, 10 entries); Nominatim is added when the code uses it (not implemented in v1). The screen also states the coverage limits and that Routex is not for emergencies.

| Provider | EN | ES | Link |
|---|---|---|---|
| TMB | `Source: Transports Metropolitans de Barcelona (TMB). Last updated: {tmbDate}. Reformatted for display; content not altered.` | `Fuente: Transports Metropolitans de Barcelona (TMB). Última actualización: {tmbDate}. Formato adaptado; contenido sin alterar.` | <https://developer.tmb.cat> |
| FGC | `Source: Ferrocarrils de la Generalitat de Catalunya (FGC), CC BY 4.0. Last updated: {fgcDate}. Adapted (filtered and reformatted).` | `Fuente: Ferrocarrils de la Generalitat de Catalunya (FGC), CC BY 4.0. Última actualización: {fgcDate}. Adaptado (filtrado y reformateado).` | <https://dadesobertes.fgc.cat>, <https://creativecommons.org/licenses/by/4.0/> |
| ATM | `Source: Autoritat del Transport Metropolità (ATM), T-mobilitat open data. Last updated: {atmDate}.` | `Fuente: Autoritat del Transport Metropolità (ATM), datos abiertos T-mobilitat. Última actualización: {atmDate}.` | <https://t-mobilitat.cat/web/t-mobilitat/condicions-dades-obertes> |
| ICGC geocoder | `Search: Institut Cartogràfic i Geològic de Catalunya (ICGC) Geocoder, CC BY 4.0.` | `Búsqueda: Geocodificador del Institut Cartogràfic i Geològic de Catalunya (ICGC), CC BY 4.0.` | <https://www.icgc.cat/en/ICGC/Public-Information/Transparency/Re-use-information> |
| ICGC ContextMaps | `ContextMaps: Institut Cartogràfic i Geològic de Catalunya \| © OpenMapTiles © OpenStreetMap contributors. CC BY 4.0 (Catalonia), ODbL (rest of the world).` | `ContextMaps: Institut Cartogràfic i Geològic de Catalunya \| © OpenMapTiles © colaboradores de OpenStreetMap. CC BY 4.0 (Cataluña), ODbL (resto del mundo).` | <https://www.icgc.cat/en/Tools-and-viewers/Viewers/ContextMaps> |
| OpenFreeMap | `OpenFreeMap © OpenMapTiles Data from OpenStreetMap` | `OpenFreeMap © OpenMapTiles Datos de OpenStreetMap` | <https://openfreemap.org/> |
| OpenStreetMap | `© OpenStreetMap contributors. Data available under the Open Database Licence (ODbL). Fix the map: openstreetmap.org/fixthemap` | `© colaboradores de OpenStreetMap. Datos bajo la Open Database Licence (ODbL). Corrige el mapa: openstreetmap.org/fixthemap` | <https://www.openstreetmap.org/copyright>, <https://www.openstreetmap.org/fixthemap> |
| Walking routes | `Walking directions: FOSSGIS e.V. routing servers (Valhalla, OSRM), data © OpenStreetMap contributors.` | `Indicaciones a pie: servidores de FOSSGIS e.V. (Valhalla, OSRM), datos © colaboradores de OpenStreetMap.` | <https://routing.openstreetmap.de/about.html> |
| Transitous | `Fallback itineraries: Transitous. Data sources: transitous.org/sources` | `Itinerarios alternativos: Transitous. Fuentes: transitous.org/sources` | <https://transitous.org/sources/> |
| Photon | `Place search: Photon by komoot, data © OpenStreetMap contributors.` | `Búsqueda de lugares: Photon de komoot, datos © colaboradores de OpenStreetMap.` | <https://photon.komoot.io/> |
| Nominatim | `Search fallback: Nominatim (OpenStreetMap Foundation), data © OpenStreetMap contributors.` | `Búsqueda alternativa: Nominatim (OpenStreetMap Foundation), datos © colaboradores de OpenStreetMap.` | <https://nominatim.org/> |

Later modes add: `Origen de los datos: Renfe Operadora` (kept in Spanish in both languages, as required) + update date; `Powered by TRAM Barcelona` (Unverified wording).

The Licences screen also states the coverage limits that affect users: live arrivals may be scheduled-only on some lines (Open check 3), and TMB metro alerts may be missing (Open check 4).

---

## app.json network whitelist

`app.json` declares `location` (slice 2) and `network` (slice 3). Slice 3 whitelisted the Worker origin (placeholder `https://routex-api.REPLACE_ME.workers.dev` until the first `wrangler deploy`) and `https://eines.icgc.cat`; the map slice (9) added `https://geoserveis.icgc.cat` and `https://tiles.openfreemap.org` and the tile wording of `desc`, so `app.json` now matches the target below. `npm run check:app-json` (run by `build:prod` / `pack`) validates the manifest and **fails while `REPLACE_ME` is present** or when `.env.prod`'s `VITE_WORKER_URL` origin is not whitelisted. Origins are full `https://` origins, no wildcards ([networking](../../../docs/networking.md)). Current (since slice 9):

```json
"permissions": [
	{
		"name": "location",
		"desc": "Uses your position to plan routes, give walking turn-by-turn directions and show nearby metro arrivals."
	},
	{
		"name": "network",
		"desc": "Loads routes, metro arrivals and alerts from the Routex server, place search from ICGC, and map tiles from ICGC and OpenFreeMap.",
		"whitelist": [
			"https://routex-api.<sub>.workers.dev",
			"https://eines.icgc.cat",
			"https://geoserveis.icgc.cat",
			"https://tiles.openfreemap.org"
		]
	}
]
```

- `<sub>` is the Cloudflare account subdomain, known after the first `wrangler deploy`. A custom domain would replace it.
- In development the Vite dev server proxies the Worker prefix `/v1` to `http://127.0.0.1:3001`, so Worker calls are same-origin.
- **Not whitelisted** (Worker-only): `api.tmb.cat`, `dadesobertes.fgc.cat`, `www.fgc.cat`, `t-mobilitat.cat`, `api.transitous.org`, `valhalla1.openstreetmap.de`, `routing.openstreetmap.de`, `photon.komoot.io`, `nominatim.openstreetmap.org`, `download.geofabrik.de` (build only).
- Changing the whitelist needs a re-pack and re-upload. The privacy policy must cover location and list every origin above plus the Worker's upstreams.

---

## Open checks

### Results (2026-12-04)

Checks 1–5 were run on 2026-12-04 (~17:00, Friday) with the project's TMB keys, using read-only requests; keys were never printed or stored outside `.dev.vars`.

| # | Check | Result | Design impact |
|---|---|---|---|
| 1 | Planner: FGC legs and WALK `steps` | FGC L6/L7 returned **only with `mode=SUBWAY,WALK`** (with `TRANSIT,WALK` it chose TMB bus / Renfe). WALK legs carry full OTP `steps` with `relativeDirection` (`DEPART, CONTINUE, LEFT, RIGHT, SLIGHTLY_LEFT, SLIGHTLY_RIGHT, HARD_RIGHT, UTURN_LEFT, ENTER_STATION, TRANSFER_STATION, EXIT_STATION`), `streetName`, `absoluteDirection`, `distance`, `lat`/`lon`, `bogusName`. `EXIT_STATION` names the exit; lifts appear as `Ascensor - <exit>`. All legs `realTime: false` | Send `mode=SUBWAY,WALK`. TMB `steps` become the **primary** source of walking maneuvers and of the exit/transfer to use; Valhalla/OSRM drop to fallback (ADR-008 updated). `bogusName` street names are never shown: the Worker omits `street` and the HUD uses its generic wording. **Follow-up (slice 3):** L8 (Espanya → Molí Nou) and L12 (Catalunya → Reina Elisenda, via L3 + L6 + L12) both come back. The Transitous FGC merge of api-contract §4.6 was therefore never built (Transitous is only the failure fallback, slice 5) |
| 2 | `accessos` / `fisics` / `corresp` | Access name, point, accessibility, lift count, update date; physical elements (lift, stairs); `corresp` lists connecting lines. Planner `stopCode` = `CODI_ESTACIO`; `EXIT_STATION` name = `NOM_ACCES` | Exit matching works by station + name. Static GTFS entrance count not yet checked |
| 3 | iMetro line coverage | Trains for L1–L5, L11; none for L9N/L9S/L10N/L10S/FM | L9/L10 show scheduled times, marked "not live". Re-check off-peak / weekend |
| 4 | TMB metro alerts in ATM feed | Present as `TMB_1.<line>.1` routes and `TMB_1.<station>` stops, ES/EN/CA text | v1 shows TMB metro alerts from ATM and FGC alerts from FGC |
| 5 | FGC GTFS-RT lines, PHP prefix | Covers both FGC networks; no `route_id`; stops `XX<digit>`; prefix seen at 13:33 (1,367 bytes), absent at ~20:50, 21:04, 21:10, 22:05 | Worker joins trip updates to static GTFS by stop sequence + trip-id key (slice 4: 100 % of L-line trips attributed in three snapshots; see the follow-ups above); keep the prefix guard |
| 6, 7 | Locked phone, heading | Not run: needs a beta build on hardware (the simulator has no location API) | Open: [beta checklist](./beta-checklist.md) B2 #1–#3; record the answers here |

From the shared brief. Checks 1–3 need TMB keys (the user registers them; see [Registration](#registration-done-by-the-user)). Load keys from `.dev.vars` into the shell; never paste real keys into docs, issues or commits. Coordinates below are approximate. Save outputs under a scratch folder, not in the repo.

### 1. Planner: FGC legs and WALK `steps`

```bash
# Plaça de Catalunya -> near Sarrià (FGC L6 terminus): should need an FGC leg
curl -s "https://api.tmb.cat/v1/planner/plan?fromPlace=41.3870,2.1700&toPlace=41.3990,2.1220&date=12-04-2026&time=10:30am&arriveBy=false&mode=TRANSIT,WALK&showIntermediateStops=true&app_id=<APP_ID>&app_key=<APP_KEY>" -o plan.json

jq '.error' plan.json                                   # expect message PLAN_OK
jq '.plan.itineraries[0].legs[] | keys' plan.json       # discover leg field names
jq '.plan.itineraries[].legs[] | {mode, route}' plan.json   # look for L6/L7 legs
jq '[.plan.itineraries[].legs[] | select(.mode=="WALK") | .steps] | .[0]' plan.json
```

Repeat for an L8 trip (Espanya → Cornellà area) and an L12 trip. Compare with Transitous for the same pair (no key): `curl -s "https://api.transitous.org/api/v6/plan?fromPlace=41.3870,2.1700&toPlace=41.3990,2.1220&transitModes=SUBWAY&directModes=WALK"`. Record: FGC present (yes/no), line names as written, `steps` fields present.

**Follow-up, 2026-12-04 ~19:50 (slice 3, `npm run fixtures:record`, `mode=SUBWAY,WALK`):** recorded responses are in `tests/fixtures/tmb/planner/` (keys scrubbed) with normalized goldens in `tests/fixtures/expected/plan/`.

| Set | Route | Itineraries returned (after the v1 filter) |
|---|---|---|
| `ft1` | Sants Estació → Sagrada Família | L5 (14 min) |
| `ft3` | Pl. Catalunya → Sarrià | L3 → Fontana, walk to FGC Gràcia, **L6** (54 min); walk only (91 min); L3 + **L7** (62 min). No direct L6 from Catalunya was offered at that time |
| `ft4` | Liceu → Av. Tibidabo | L3 (35 min); L3 + **L7** (35 min) |
| `ft5` | Sants Estació → Aeroport T1 | L5 → Collblanc → **L9S** (45 min) |
| `espanya-sagrada-rec` | Pl. Espanya hotel → Sagrada Família | L3 » L5 at Sants (20 min); L5 (24 min) |
| `l8-probe` | Pl. Espanya → Molí Nou | **L8** (28 min): yes, the planner returns L8 |
| `l12-probe` | Pl. Catalunya → Reina Elisenda | L3 + **L6** + **L12** (47 and 51 min): yes, the planner returns L12 |
| `nopath` | a point in the sea | `200`, `itineraries: []`, no `error` → `data: []` |
| `auth-error` | invalid keys | **`401`** `Authentication failed. Invalid credentials` (the docs say 403; both are handled) |

Other facts from the recordings: geometry is precision 5; times are epoch ms; FGC legs carry `stopId` `2:<platform>`; transfers between TMB lines are separate WALK legs whose single step is `TRANSFER_STATION` (`L3 - L5`); some step names are indoor labels (`Platforms 1-3`, `Vies 1-2`, `default level`, `open area`, `-1`) and are treated like `bogusName`.

### 2. `accessos` / `fisics` contents and id matching

```bash
K="app_id=<APP_ID>&app_key=<APP_KEY>"
curl -s "https://api.tmb.cat/v1/transit/linies/metro?$K" | jq '.features[0].properties'
curl -s "https://api.tmb.cat/v1/transit/linies/metro/<CODI_LINIA>/estacions?$K" | jq '.features[0].properties'
curl -s "https://api.tmb.cat/v1/transit/estacions/<CODI_GRUP_ESTACIO>/accessos?$K" | jq '.features[] | {p: .properties, g: .geometry}'
curl -s "https://api.tmb.cat/v1/transit/estacions/<CODI_GRUP_ESTACIO>/accessos/<CODI_ACCES>/fisics?$K" | jq '.features[].properties'
curl -s "https://api.tmb.cat/v1/transit/linies/metro/<CODI_LINIA>/estacions/<CODI_ESTACIO>/corresp?$K" | jq '.features[].properties'
```

Use a large interchange (Passeig de Gràcia or Sagrada Família) and a small station. Record: access names, coordinates, lift/stairs/escalator markers, and whether station codes match the stop identifiers in the planner legs from check 1 and the `codi_estacio` used by iMetro. Also list entrances in the static GTFS: download `gtfs.zip`, then count `stops.txt` rows with `location_type=2` and check for `pathways.txt`.

### 3. iMetro line coverage

```bash
curl -s "https://api.tmb.cat/v1/itransit/metro/estacions?estacions=<CODE_L1>,<CODE_L9S>,<CODE_L10N>,<CODE_L11>&app_id=<APP_ID>&app_key=<APP_KEY>" \
  | jq '.linies[] | {nom_linia, trens: [.estacions[].linies_trajectes[].propers_trens | length]}'
```

Take the codes from check 2. Run at peak, off-peak and late evening on a weekday and once at the weekend. Record which `nom_linia` values return non-empty `propers_trens`.

### 4. TMB metro alerts in the ATM feed

No key needed. Decode the protobuf with the official bindings in an isolated Python run:

```bash
mkdir -p atm && curl -s -o atm/alerts.pb https://t-mobilitat.cat/opendata/alerts/user/token/open
python -I -m pip install --user gtfs-realtime-bindings
python -I - atm/alerts.pb <<'EOF'
import sys
from google.transit import gtfs_realtime_pb2
feed = gtfs_realtime_pb2.FeedMessage()
feed.ParseFromString(open(sys.argv[1], 'rb').read())
for e in feed.entity:
    if e.HasField('alert'):
        ents = [(i.agency_id, i.route_id, i.stop_id) for i in e.alert.informed_entity]
        print(e.id, ents[:5])
EOF
```

Run on several days, ideally during a known metro incident (TMB announces them on its website and social accounts). Record whether any entity refers to TMB metro routes or stations, and which id format they use.

### 5. FGC GTFS-RT lines and the PHP prefix

```bash
URL=$(curl -s "https://dadesobertes.fgc.cat/api/explore/v2.1/catalog/datasets/trip-updates-gtfs_realtime/records?limit=1" | jq -r '.results[0].file.url')
curl -s -D fgc/headers.txt -o fgc/tu.pb "$URL"
grep -i 'x-ratelimit' fgc/headers.txt        # quota headers
head -c 200 fgc/tu.pb | od -c | head         # starts with "<br />" or "<b>" -> prefix present
```

Then strip the prefix as described in [PHP-prefix issue](#php-prefix-issue-verified-probe-2026-12-04), decode with the same Python bindings, and list the distinct `trip_update.trip.route_id` and a sample of `stop_time_update.stop_id`. Repeat for `alerts-gtfs_realtime`. Run on several days. Record: lines present (L6/L7/L8/L12?), prefix seen (date/time), whether the file download changed `x-ratelimit-remaining`.

### 6. SDK location with the phone locked

Hardware, beta build (QR sideload dies when the phone locks; see [background lifecycle](../../../docs/background-lifecycle.md)).

1. Add a debug build flag that appends every `onAppLocationChanged` fix (`timestamp`, `latitude`, `longitude`, `accuracy`, `speed`, `heading`) to a capped `localStorage` ring buffer and shows the fix count on S12.
2. `npm run pack`, `evenhub upload`, `evenhub promote <version> --to beta`; install on iOS and Android.
3. Start a walking route, lock the phone, walk for at least 5 minutes, unlock.
4. Export the buffer on the phone UI. Record gaps longer than 5 s, and whether the HUD kept updating while locked.

### 7. Heading source

Same debug build as check 6.

1. Walk at normal speed (≥ 1 m/s) and log whether `AppLocation.heading` is present and stable.
2. Stand still and log it again (expected absent or noisy).
3. On the phone UI, tap "Enable compass": on iOS call `DeviceOrientationEvent.requestPermission()` and read `webkitCompassHeading`; on Android read `deviceorientationabsolute`. Record whether the permission prompt appears inside the Even app on each OS and whether values arrive.

### Additional checks (not blocking v1 design)

- TMB quota: read the application page after registration; note any limit here.
- FGC quota scope: per IP or global; does the file download count (check 5 headers).
- FOSSGIS terms: read <https://fossgis.de/arbeitsgruppen/osm-server/nutzungsbedingungen> in a browser to confirm 1 req/s and the high-traffic clause.
- Photon `lat`/`lon` bias: one request with and without, compare ordering.
