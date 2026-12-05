# Routex – Worker API contract

Status: **v1.0 — 2026-12-05** (implemented in `server/`; types in `shared/types.ts`)

This file is the source of truth for the HTTP API between the Routex client (phone WebView + glasses HUD) and the Routex Cloudflare Worker, and for the normalized types in `shared/types.ts`. **Implemented so far (slices 3–5, 2026-12-04):** `/v1/health`, `/v1/plan` (TMB Planner → Transitous fallback, slice 5), `/v1/walk` (Valhalla → OSRM foot, slice 5), `/v1/realtime/*` (slice 4), `/v1/stations/:stationId/exits` and `/transfers` (`server/`), and the client in `src/data/worker-client.ts`. The other routes answer `404 NOT_FOUND` until their slice lands.

Related docs: [architecture](./architecture.md) (Worker internals, caching, rate limiting, FGC pipeline), [data-sources](./data-sources.md) (upstream facts and licences), [decisions](./decisions.md) (ADR-001 planner choice, ADR-006 metro scope, ADR-008 walking router), [navigation-engine](./navigation-engine.md) (how the client uses these types). Platform rules: [networking](../../../docs/networking.md).

**Tags used in this file:**

| Tag | Meaning |
|---|---|
| **Verified** | Read on the provider's official page or seen in a live probe on 2026-12-04 (see [data-sources](./data-sources.md)). |
| **Observed** | Seen in a live sample response saved on 2026-12-04 (Transitous, Valhalla, OSRM, FGC ODS), but not documented by the provider. |
| **Assumption** | Our inference or design choice; must be confirmed when implementing. |
| **Open check N** | Needs TMB keys or hardware; numbered as in [data-sources](./data-sources.md#open-checks). |
| **Addition** | A field or endpoint not listed in the shared brief, added here; see [§10](#10-additions-and-assumptions). |

---

## Contents

1. [Endpoints at a glance](#1-endpoints-at-a-glance)
2. [Conventions](#2-conventions)
3. [Types (`shared/types.ts`)](#3-types-sharedtypests)
4. [Planning: `GET /v1/plan`](#4-planning-get-v1plan)
5. [Walking: `GET /v1/walk`](#5-walking-get-v1walk)
6. [Real time: `GET /v1/realtime/metro/:stationCode` and `GET /v1/realtime/fgc/:stopId`](#6-real-time)
7. [Stations: `GET /v1/stations/:stationId/exits` and `/transfers`](#7-stations)
8. [Alerts and POIs: `GET /v1/alerts`, `GET /v1/geocode/poi`, `GET /v1/health`](#8-alerts-pois-and-health)
9. [Station identifier mapping](#9-station-identifier-mapping)
10. [Additions and assumptions](#10-additions-and-assumptions)
11. [Open checks that can change this contract](#11-open-checks-that-can-change-this-contract)

---

## 1. Endpoints at a glance

All paths are relative to `${VITE_WORKER_URL}` and carry the `/v1` prefix ([§2.1](#21-base-url-and-versioning)). Other Routex docs write them without the prefix (`/plan`, `/walk`, …); they mean the same routes.

| Method + path | Returns (`data`) | Primary upstream → fallbacks | Route TTL | Client limit (per IP) |
|---|---|---|---|---|
| `GET /v1/plan?from&to&time&arriveBy` | `Itinerary[]` (≤ 3) | TMB Planner → Transitous | 60 s | 10/min |
| `GET /v1/walk?from&to&lang` | `WalkRoute` | Valhalla FOSSGIS → OSRM FOSSGIS foot → (client derives) | 10 min | 12/min |
| `GET /v1/realtime/metro/:stationCode` | `Arrival[]` | TMB iMetro → (client: itinerary schedule) | 15 s | 30/min |
| `GET /v1/realtime/fgc/:stopId` | `Arrival[]` | FGC GTFS-RT trip updates → (client: itinerary schedule) | 15 s | 30/min |
| `GET /v1/stations/:stationId/exits` | `StationExit[]` | TMB Transit `accessos` (TMB); bundled OSM extract (FGC) | 7 d | 60/min |
| `GET /v1/stations/:stationId/transfers` | `TransferInfo[]` | TMB Transit `corresp` + curated table | 7 d | 60/min |
| `GET /v1/alerts?lines&lang` | `ServiceAlert[]` | FGC GTFS-RT alerts + ATM GTFS-RT alerts | 60 s | 60/min |
| `GET /v1/geocode/poi?q&lat&lon` | `Place[]` | Photon | 24 h | 30/min |
| `GET /v1/health` *(Addition)* | `{ ok, api, build }` | — | none | 60/min |

Rate limits match [architecture §9.4](./architecture.md#94-rate-limiting). Route TTLs match the brief.

Not served by the Worker: address/toponym search and reverse geocoding (ICGC, called directly from the WebView) and map tiles (ICGC ContextMaps / OpenFreeMap, direct). See [data-sources](./data-sources.md).

---

## 2. Conventions

### 2.1 Base URL and versioning

- **Base URL.** The client reads `VITE_WORKER_URL` from `.env` / `.env.prod` (birdie pattern, `apps/birdie/src/config.ts`) and strips trailing slashes.
  - Production: `${VITE_WORKER_URL}/v1/...`, for example `https://routex-api.<sub>.workers.dev/v1/plan`. The `app.json` `network.whitelist` lists only the origin (`https://routex-api.<sub>.workers.dev`), never a path.
  - Development (`npm run dev`, simulator or QR sideload): the client calls the same-origin path `/v1/...`. The Vite dev server proxies **one prefix**, `/v1` → `http://127.0.0.1:3001` (Wrangler), so the phone needs only the LAN dev-server address.
- **Decision: path versioning with a `/v1` prefix.**
  - Why: a published `.ehpk` is immutable and users update at their own pace, while the Worker deploys instantly. Old builds must keep working after a Worker deploy. A path prefix lets one Worker serve `/v1` and a future `/v2` side by side, with shared secrets, caches and rate limits.
  - Why not a header: a custom request header (for example `X-Api-Version`) turns every request into a non-simple CORS request with a preflight, which costs a round trip on a phone connection. Path versioning needs no header.
  - Why not a new Worker per version: a second origin would also be possible (new builds whitelist the new origin), but doubles deployments and splits caches.
- **Compatibility rules inside `/v1`** (additive only):
  - Allowed: new endpoints, new optional query parameters, new optional response fields, new `DataSource` values.
  - The client **must ignore unknown fields** and **must tolerate unknown enum values** with the fallbacks below.
  - Not allowed in `/v1`: removing or renaming fields, changing units or meaning, making an optional field required, adding a required parameter, adding new values to `Leg.mode` (that is a v2 contract change; see [architecture §13](./architecture.md#13-extension-points-for-future-modes)).
  - Breaking change → `/v2`. `/v1` keeps running until Worker logs show no `/v1` traffic for 30 days.
- Unknown paths and the bare `/` return `404 NOT_FOUND`.

| Field with an enum | Client fallback for an unknown value |
|---|---|
| `Maneuver.type` | Render as `continue` |
| `Maneuver.direction` | Render as `straight` |
| `ServiceAlert.severity` | Treat as `info` |
| `StationExit.kind` | Treat as `mixed` |
| `ApiEnvelope.source` / `DataSource` | Show the generic attribution ("Data: see Licences") |
| `Leg.mode` | Drop the itinerary (cannot be navigated by this build) |

### 2.2 Transport

- HTTPS only. **Methods: `GET` and `OPTIONS` only.** `OPTIONS` answers `204` (CORS preflight, should never be needed).
- Requests carry **no custom headers and no body**, so they are CORS "simple requests" (no preflight).
- Responses: `Content-Type: application/json; charset=utf-8`. Text is UTF-8 in its official form (`Sagrada Família`, `Vall d'Hebron`, `Passeig de Gràcia`). Cloudflare compresses JSON automatically.
- CORS headers (birdie `server/lib/cors.ts` pattern, [architecture §9.6](./architecture.md#96-cors)):
  - `Access-Control-Allow-Origin: ${ALLOWED_ORIGIN}` (`*`: the packaged WebView origin is undocumented, and the Worker uses no cookies or credentials).
  - `Access-Control-Allow-Methods: GET, OPTIONS`, `Access-Control-Allow-Headers: Content-Type`, `Access-Control-Max-Age: 86400`.
  - `Access-Control-Expose-Headers: Retry-After, X-Cache`. **These two are not CORS-safelisted**, so without this header the client cannot read them.
- Debug header `X-Cache: HIT | MISS | STALE | BYPASS` on every response.
- `Cache-Control` towards the client: `no-store` for `/plan`, `/realtime/*`, `/alerts`; `public, max-age=<route TTL>` for `/walk`, `/stations/*`, `/geocode/poi`.

### 2.3 Response envelope

Every `2xx` response body is an `ApiEnvelope<T>`:

```json
{
  "data": [],
  "source": "tmb-imetro",
  "fetchedAt": 1796387405000,
  "sourceUpdatedAt": 1796387404000,
  "stale": true
}
```

| Field | Rule |
|---|---|
| `data` | The payload. **An empty array is a valid answer, not an error** (no route, no arrivals, no exits, no alerts, no POIs). |
| `source` | The `DataSource` that produced `data`. `merged` when more than one upstream contributed (each item then carries its own `source` where the type has one). Drives the attribution text ([§2.13](#213-attribution)). |
| `fetchedAt` | When the **Worker obtained the data from the upstream** (epoch ms), not when the response was sent. A cache hit keeps the original value, so `Date.now() - fetchedAt` is the data's age. |
| `sourceUpdatedAt` *(Addition, optional)* | The upstream's own "last updated" time when known: iMetro `timestamp`, GTFS-RT `header.timestamp`, build date of the TMB station index or OSM extract. TMB and ATM terms require showing the **date of last update**; the Licences screen and route preview use this field. |
| `stale` | Present and `true` **only** when the Worker served a last-good copy because the upstream failed ([§2.10](#210-caching-and-staleness)). Never sent as `false`. The HUD labels stale data (for example arrivals in grey with "~"). |

### 2.4 Errors

Every non-`2xx` response body is an `ApiError`:

```json
{
  "error": {
    "code": "OUT_OF_AREA",
    "message": "'to' is outside Catalunya (bbox 0.15,40.5,3.35,42.9).",
    "param": "to"
  },
  "status": 400
}
```

`status` repeats the HTTP status so the body is self-describing when logged or persisted. `param` *(Addition)* names the offending query or path parameter. `retryAfterS` *(Addition)* mirrors the `Retry-After` header on `429` and `503`.

| HTTP | `code` | When | Client behaviour (HUD state) |
|---|---|---|---|
| 400 | `BAD_REQUEST` | Missing or malformed parameter, value out of range | Bug: log; S12 generic error |
| 400 | `OUT_OF_AREA` | A coordinate parses but is outside the Catalunya bbox | S12 `error` with `sys.outOfArea`: "Routex solo funciona en Catalunya" / "Routex only works in Catalunya" |
| 404 | `NOT_FOUND` | Unknown path, unknown `stationId` / `stationCode` / `stopId` | Hide the feature for that station (no exits, no arrivals) |
| 429 | `RATE_LIMITED` | Per-IP limit hit ([§2.11](#211-rate-limiting)) | Wait `Retry-After`, retry silently; keep showing the last data |
| 500 | `INTERNAL` | Bug in the Worker | Retry once; then S12 error |
| 502 | `UPSTREAM_ERROR` | Every upstream in the chain failed or returned garbage, and no last-good copy exists | Retry once after 2 s; walking: derive maneuvers locally ([§5.6](#56-failure-and-fallback)); real time: show scheduled time |
| 503 | `UPSTREAM_QUOTA` | An upstream quota is exhausted (FGC ODS daily quota, TMB 429) | Same as 502; `Retry-After` may be hours (FGC resets 00:00 UTC) |
| 504 | `UPSTREAM_TIMEOUT` | Every upstream in the chain timed out | Same as 502 |

A network failure (fetch rejects, no response) is not an `ApiError`; the client maps it to the S12 "Sin conexión" / "No network" state.

HUD copy for these states lives with the screen specs; the short ES/EN strings above are only indicative.

### 2.5 Time

- **Responses:** every instant is `EpochMs` (milliseconds since the Unix epoch, UTC, a JSON number): `fetchedAt`, `departure`, `arrival`, `start`, `end`, `at`, `activeFrom`, `activeTo`. Durations are whole seconds (`…S`), distances whole metres (`…M`).
- **Requests:** instants are **ISO 8601 with an explicit offset**: `2026-12-04T13:30:00+01:00` or `2026-12-04T12:30:00Z`. A string without offset is rejected (`400 BAD_REQUEST`), because "13:30" alone is ambiguous across the DST change. The client sends the time of its **injected clock** (`clock.now()`, so dev fake-clock runs and the Worker agree) as `new Date(ms).toISOString()` (`src/data/worker-client.ts`).
- **Display:** the client formats with `Intl.DateTimeFormat(locale, { timeZone: 'Europe/Madrid' })`, so the HUD shows Barcelona time even if the phone is set to another zone.
- **Clock skew:** countdowns compare `Arrival.at` with the phone clock. Phones are NTP-synced; the Worker does not correct for skew (Assumption).

Upstream time formats the Worker converts:

| Upstream | Format | Conversion |
|---|---|---|
| TMB Planner request | `date=MM-DD-YYYY`, `time=hh:mm(am\|pm)`, local Europe/Madrid (**Verified**, planner docs) | [§4.4](#44-upstream-tmb-planner) |
| TMB Planner response (OTP) | epoch ms (**Verified** 2026-12-04, recorded fixtures) | none |
| Transitous `/api/v6/plan` | ISO 8601 UTC strings (`"2026-12-04T12:32:00Z"`, **Observed**) | `Date.parse` |
| TMB iMetro | `temps_arribada` epoch ms (**Verified**, iMetro docs) | none |
| GTFS-RT (FGC, ATM) | POSIX **seconds** (`uint64`) | `× 1000` |
| Valhalla | `time` seconds, `length` **kilometres** (**Observed**) | `length × 1000` |
| OSRM | `duration` seconds, `distance` metres (**Observed**) | round |

### 2.6 Coordinates

- **JSON:** always an object `{ "lat": 41.40384, "lon": 2.17362 }` (`LatLon`), WGS84, rounded to **6 decimals** (~0.11 m).
- **Query strings:** `lat,lon` in that order, decimal degrees, dot as decimal separator, no spaces: `from=41.37905,2.1396`. Regex: `^-?\d{1,3}(\.\d{1,8})?,-?\d{1,3}(\.\d{1,8})?$`.
- **Area check:** both values must lie in the Catalunya bbox `lon 0.15–3.35, lat 40.5–42.9` (the bbox the brief uses for Photon), otherwise `400 OUT_OF_AREA`.
- **Order traps the Worker handles** (never the client):

| Upstream | Order |
|---|---|
| GeoJSON (TMB Transit, Photon, ICGC, OSM extract) | `[lon, lat]` |
| OSRM URL path and `maneuver.location` | `lon,lat` |
| Valhalla `locations` | `{ lat, lon }` objects |
| TMB Planner / Transitous `fromPlace` | `lat,lon` |
| Encoded polylines | lat, lon pairs |

### 2.7 Geometry encoding: polyline6

**Decision:** every geometry (`Leg.geometry`, `WalkRoute.geometry`) is a **Google encoded polyline with precision 6** (coordinates × 10⁶, lat/lon order), type `Polyline6`. No `[lat, lon][]` arrays on the wire.

Why:

- **Native upstream format.** Valhalla returns polyline6 shapes and OSRM returns them with `geometries=polyline6` (**Observed**). Transitous returns `legGeometry` with `precision: 6` (**Observed**). Most legs pass through without decoding.
- **Size.** About 5–8× smaller than JSON arrays. That matters twice: on the phone connection, and in `localStorage`, where the active journey (itinerary + walk routes) must fit to resume after an Android cold start ([architecture §7.1](./architecture.md#71-localstorage-keys), key `routex.activeJourney`, budget < 300 KB).
- **Precision.** 6 decimals is ~0.11 m, below GPS noise. Precision 5 (~1.1 m) would also do, but would need re-encoding of every Valhalla/OSRM/Transitous shape.
- **Cheap to decode.** ~20 lines of code, run once per leg; decoded arrays are kept in memory only.

Rules:

- The Worker **re-encodes** any geometry that is not precision 6. TMB Planner is OTP-based and encodes `legGeometry.points` at **precision 5** (**Verified** 2026-12-04: every recorded shape decodes inside Catalunya at precision 5). The Worker decodes TMB shapes with precision 5 and checks that the result lies inside the Catalunya bbox; if not, it retries with precision 6 and logs the mismatch.
- `Maneuver.geometryIndex` *(Addition)* indexes into the **decoded** points of the geometry it belongs to.
- A shared encoder/decoder (`shared/polyline.ts`, Addition to the planned layout) is used by the Worker and the client, so both agree byte for byte.

### 2.8 Identifiers

| Identifier | Format | Example | Notes |
|---|---|---|---|
| `StationId` | `TMB:<codi_grup_estacio>` or `FGC:<parent stop_id>` | `TMB:6660216`, `FGC:PR` | A whole station, all lines of one operator. Used by `/stations/:stationId/*`. **Verified** 2026-12-04 (Transit `CODI_GRUP_ESTACIO`); see [§9](#9-station-identifier-mapping) |
| TMB `stationCode` | iMetro `codi_estacio`, 3–4 digits | `523` (Sagrada Família L5) | One line at one station. Used by `/realtime/metro/:stationCode`. Carried as `StopRef.realtimeId` |
| FGC `stopId` | FGC GTFS `stop_id`: 2 letters = station, + digit = platform | `PR` (Provença), `PR1` (platform 1) | Used by `/realtime/fgc/:stopId`. Carried as `StopRef.realtimeId` |
| `StationExit.id` | `TMB:<codi_grup_estacio>:<codi_acces>` or `OSM:node/<osm id>` | `TMB:6660216:2` | Stable across fetches |
| `Itinerary.id` | `it_` + first 12 hex chars of SHA-256 over the transit-leg signature | `it_3f9a1c27b04e` | Signature: for each SUBWAY leg `line|from.stationId|to.stationId|start`, joined by `;`; walk-only: `walk|from|to|start`. Identical itineraries from TMB and Transitous get the same id (dedupe), and the id survives a cold restart |
| `ServiceAlert.id` | `<source>:<GTFS-RT entity id>` | `fgc-gtfsrt:4711` | |
| `Place.id` | `photon:<osm_type><osm_id>`, `icgc:<layer>:<lat5>,<lon5>`, `saved:<uuid>` | `photon:W123456789` | ICGC and saved places are built on the client |

`StationId` contains a colon. Colons are legal in URL path segments, but the client always sends `encodeURIComponent(stationId)` (`TMB%3A6660216`) and the Worker decodes it. Validation: `^(TMB:\d{1,10}|FGC:[A-Z]{2})$`.

### 2.9 Language

- Optional `lang=es|en` (default `es`) on `/walk` and `/alerts`, the only endpoints that return human text.
- **The HUD never displays upstream instruction text.** It builds ES/EN copy from `Maneuver.type` + `direction` + `street` ([ADR-008](./decisions.md#adr-008-walking-maneuvers-from-valhalla--osrm-until-tmb-otp-steps-are-confirmed)). `Maneuver.instruction` is for the phone UI and debugging.
- Station, line, street and headsign names are **not translated**; they keep their official (usually Catalan) form.
- Alert text is chosen in this order: requested language → `ca` → `es` → first translation.

### 2.10 Caching and staleness

Storage: a per-isolate memory LRU, the Workers Cache API (`caches.default`, only effective on a custom domain or route) and, for the exits/transfers tiers, an optional Workers KV namespace (`ROUTEX_CACHE`, needed on `*.workers.dev`); see [architecture §9.3](./architecture.md#93-caching). Namespaced synthetic keys as in `apps/birdie/server/lib/cache.ts`, e.g. `https://cache.routex.internal/v1/<route>/<sha256 of normalized params>` (KV keys drop the origin: `v1/<route>/<sha256>`). Keys are hashed so raw coordinates and search text never appear in them.

| Route | TTL | Key normalization | Last-good copy (stale-if-error) | Negative cache |
|---|---|---|---|---|
| `/plan` | 60 s | from/to rounded to 4 decimals (~11 m); time to the minute; `arriveBy` | none (Transitous is the fallback; old plans go stale fast) | no route: 60 s |
| `/walk` | 10 min | from/to rounded to 5 decimals (~1 m); `lang` | 24 h | upstream error: 30 s |
| `/realtime/metro/:code` | 15 s | station code | 2 min (past arrivals removed) | upstream error: 30 s |
| `/realtime/fgc/:stopId` | 15 s | stop id (reads the shared 60 s feed snapshot) | 2 min | upstream error: 30 s |
| `/stations/:id/exits` | 7 d | station id | 30 d | unknown station / no exits: 1 h |
| `/stations/:id/transfers` | 7 d | station id | 30 d | unknown station: 1 h |
| `/alerts` | 60 s | sorted, de-duplicated line list; `lang` | 30 min | — |
| `/geocode/poi` | 24 h | `q` trimmed, whitespace collapsed, lower-cased, NFC; lat/lon rounded to 0.01° | 7 d | empty result: 24 h |

- **Upstream-error marker:** after an upstream failure the Worker caches a 30 s marker so that a broken upstream is not hammered by every client. A local throttle (the Worker's own 1 req/s spacing, [§2.11](#211-rate-limiting)) is not an upstream failure and writes no marker.
- **Stale rule:** when the whole provider chain fails and a last-good copy exists, the Worker returns it with `stale: true`, the original `fetchedAt`, and `X-Cache: STALE`. Real-time last-good copies are filtered to arrivals with `at ≥ now − 30 s` before being served.
- **Caveat:** the Cache API is per Cloudflare data centre, and Cloudflare documents it as a no-op on `*.workers.dev`. **Resolved 2026-12-04:** the Worker skips it there; production must use a custom domain or bind the `ROUTEX_CACHE` KV namespace (exits/transfers fresh + last-good copies). The memory tier works everywhere ([architecture §9.3](./architecture.md#93-caching)).

### 2.11 Rate limiting

- **Per client IP** (`CF-Connecting-IP`), sliding 60 s window. **v1 implementation:** in-isolate counters (`server/lib/rate-limit.ts`), adequate at low traffic but not global; the Cloudflare Rate Limiting binding (or a Durable Object) replaces it before public launch ([architecture §9.4](./architecture.md#94-rate-limiting)). IPs are transient counter keys only and are never logged.
- Limits are in [§1](#1-endpoints-at-a-glance). They are generous because phones behind carrier NAT share IPs; the real protection of upstreams is the cache.
- Excess → `429 RATE_LIMITED` with `Retry-After: <seconds>` and `error.retryAfterS`.
- **Upstream guards** (Worker side, per isolate in v1; a Durable Object before public launch, [architecture §9.4](./architecture.md#94-rate-limiting)):

| Upstream | Policy | Guard |
|---|---|---|
| Valhalla FOSSGIS, OSRM FOSSGIS | ~1 req/s, no heavy use | 1 request/s per host (`server/lib/upstream-guard.ts`: each request reserves the next 1 s slot and waits for it); the first router waits ≤ 1 s, the last ≤ 2 s (and never past the [§2.12](#212-timeouts-and-retries) chain budget), else it is skipped (log note `valhalla-throttled` / `osrm-throttled`). When every router is skipped this way the answer is `503 UPSTREAM_QUOTA` with `retryAfterS: 2` and **no** 30 s error marker: nothing upstream failed, so the client's retry a second later gets a real attempt |
| FGC ODS | 5,000 req/day (**Verified**, `x-ratelimit-limit`) | Feed fetched centrally (60 s trip updates, 5 min alerts); never per client request. Below 20 % `x-ratelimit-remaining`, snapshot TTLs double |
| Transitous | > 720 `/plan` per 24 h = heavy use | Fallback only; same 1 request/s guard; every call logged (`transitous-call`) |
| Photon | Fair use, throttled when extensive | 24 h cache + 1 request/s slot (`upstream-guard.ts`, wait ≤ 1 s, else 503 without an error marker) |
| TMB | Unpublished | Cache per TTL table; log every 403/429 |

All Worker → upstream requests send `User-Agent: ${UPSTREAM_USER_AGENT}` (for example `Routex/0.1 (+https://github.com/x6arnau/routex-even)`), as Transitous, FOSSGIS and Photon ask. No personal contact data.

### 2.12 Timeouts and retries

| Call | Timeout |
|---|---|
| Client → Worker `/plan` | 12 s |
| Client → Worker, other routes | 6 s |
| Worker → TMB Planner | 4 s |
| Worker → Transitous | 5 s |
| Worker → Valhalla → OSRM (`/walk` chain) | **5 s for the whole chain** (`WALK_BUDGET_MS`, below the client's 6 s): the first router has ≤ 3.5 s from its start (slot wait ≤ 1 s included), so the fallback keeps ≥ 1.5 s; the last router gets the rest (request ≤ 4 s); a router with < 1 s left is skipped (a timeout) |
| Worker → iMetro | 3 s |
| Worker → FGC ODS (record + file) | 5 s total |
| Worker → TMB Transit, ATM, Photon | 4 s |

- The client retries an idempotent `GET` **once** after a network error or `5xx` (1 s backoff), never after a `4xx` other than `429`.
- `/walk` budgets nest: Worker chain 5 s < client `/walk` timeout 6 s < engine `REROUTE_TIMEOUT_S` 8 s, so an OSRM answer after a hung Valhalla still reaches a reroute (slice 5 review; before, 2 × (2 s slot wait + 4 s) could exceed both).
- A newer request supersedes an older one of the same kind (reroute, search): the client aborts the old one with an `AbortSignal`.

### 2.13 Attribution

The client derives credits from `source` / item `source` and shows them on the phone Licences screen and, where noted, in the route preview ([data-sources](./data-sources.md#attribution-and-licences)).

| `DataSource` | Credit (plus `sourceUpdatedAt` where the licence asks for the update date) |
|---|---|
| `tmb-planner`, `tmb-imetro`, `tmb-transit` | "Fuente: TMB" / "Source: TMB" + date of last update (copy in hud-design §14) |
| `transitous` | Link <https://transitous.org/sources/> + "© OpenStreetMap contributors" |
| `valhalla`, `osrm-foot` | "© OpenStreetMap contributors" + FOSSGIS routing + "fix the map" link |
| `fgc-gtfsrt` | "FGC (CC BY 4.0)" + update date (prefixed by Fuente/Source) |
| `atm-alerts` | "Fuente: ATM / T-mobilitat" / "Source: ATM / T-mobilitat" + update date |
| `osm-exits`, `photon` | "© OpenStreetMap contributors" (ODbL) |
| `curated`, `derived`, `schedule`, `worker` | none (our own data) |

### 2.14 Security and privacy

- The Worker never forwards client query strings: every upstream URL is rebuilt from validated, typed parameters. `app_id` / `app_key` are appended server-side and redacted from logs.
- Logs record route, provider chain, upstream status, cache status and latency, and **never** coordinates, search text or IPs ([architecture §9.7](./architecture.md#97-secrets-and-observability)).
- The client rounds the POI search bias to 0.01° before sending it (and the ICGC focus point, which it sends directly, to 3 decimals; [privacy](./privacy.md)). Plan and walk coordinates must stay precise to be useful; they reach TMB, Transitous and FOSSGIS through the Worker, which [privacy](./privacy.md) must disclose.

---

## 3. Types (`shared/types.ts`)

These definitions are normative. The client (`src/`) and the Worker (`server/`) both import them; provider-specific fields never leave the Worker.

```ts
// shared/types.ts
// Normalized wire types shared by the Routex client (src/) and Worker (server/).
// Contract: apps/routex/docs/api-contract.md (Draft v0.1). Inside /v1, changes are additive only.

// ─────────────────────────── Primitives ───────────────────────────

export const API_VERSION = 'v1' as const;

/** Milliseconds since the Unix epoch, UTC. Every instant in a response uses this. */
export type EpochMs = number;

/** WGS84 decimal degrees. Always an object in JSON; rounded to 6 decimals. */
export interface LatLon {
  lat: number;
  lon: number;
}

/** Google encoded polyline, precision 6 (factor 1e6), lat/lon order. */
export type Polyline6 = string;

export type Lang = 'es' | 'en';

export interface LocalizedText {
  es: string;
  en: string;
}

export type Agency = 'TMB' | 'FGC';

/** Metro lines in scope for v1 and their operator (ADR-006). Line names are an Assumption (Open check 1). */
export const V1_LINES = {
  L1: 'TMB', L2: 'TMB', L3: 'TMB', L4: 'TMB', L5: 'TMB',
  L9N: 'TMB', L9S: 'TMB', L10N: 'TMB', L10S: 'TMB', L11: 'TMB',
  L6: 'FGC', L7: 'FGC', L8: 'FGC', L12: 'FGC',
} as const satisfies Record<string, Agency>;
export type MetroLine = keyof typeof V1_LINES;

/** 'TMB:<codi_grup_estacio>' | 'FGC:<parent stop_id>'. Assumption pending Open check 2 (§9). */
export type StationId = `TMB:${string}` | `FGC:${string}`;

/** Who produced a piece of data. Drives attribution (§2.13). New values may be added inside /v1. */
export type DataSource =
  | 'tmb-planner' | 'transitous' | 'merged'        // planning (merged = more than one upstream)
  | 'valhalla' | 'osrm-foot'                        // walking
  | 'derived'                                       // client-side maneuvers from leg geometry
  | 'tmb-imetro' | 'fgc-gtfsrt'                     // real time (fgc-gtfsrt also for FGC alerts)
  | 'schedule'                                      // client-side Arrival built from the itinerary
  | 'tmb-transit' | 'osm-exits' | 'curated'         // station data
  | 'atm-alerts'                                    // ATM / T-mobilitat GTFS-RT alerts
  | 'photon'                                        // POI search
  | 'worker';                                       // the Worker itself (health)

// ─────────────────────────── Places ───────────────────────────

export type PlaceKind = 'address' | 'poi' | 'toponym' | 'station' | 'saved' | 'current';

export interface Place {
  /** 'photon:<osm_type><osm_id>' | 'icgc:<layer>:<lat5>,<lon5>' | 'saved:<uuid>' | 'current' */
  id: string;
  /** Primary name in its official form, e.g. 'Basílica de la Sagrada Família'. */
  name: string;
  /** One-line label for lists, e.g. 'Basílica de la Sagrada Família, Barcelona'. ≤ 64 chars after HUD truncation. */
  label: string;
  location: LatLon;
  municipality?: string;
  kind: PlaceKind;
  /** OSM 'key=value' for Photon results, e.g. 'railway=station'. */
  category?: string;
  /** 'user' = saved place or current position, built on the client. */
  source: 'icgc' | 'photon' | 'user';
  /** Straight-line distance from the search bias point, when one was sent. */
  distanceM?: number;
}

// ─────────────────────────── Itineraries ───────────────────────────

/** A point where a leg starts, ends or stops. */
export interface StopRef {
  /** Official name. Empty string for the journey origin/destination: the client shows the chosen Place. */
  name: string;
  location: LatLon;
  /** Set when the point is a metro station. */
  stationId?: StationId;
  /** Key for the real-time route: TMB iMetro codi_estacio ('523') or FGC GTFS stop_id ('PR1'). */
  realtimeId?: string;
  /** Platform/track label when the upstream gives one, e.g. '1'. (Addition) */
  track?: string;
}

export interface IntermediateStop extends StopRef {
  /** Scheduled arrival at this stop (used for underground progress, S8). */
  at?: EpochMs;
}

export type LegMode = 'WALK' | 'SUBWAY';

export interface Leg {
  mode: LegMode;
  from: StopRef;
  to: StopRef;
  start: EpochMs;
  end: EpochMs;
  /** Length along `geometry`. (Addition) */
  distanceM: number;
  geometry: Polyline6;

  // SUBWAY legs only
  /** Normalized line name, e.g. 'L5'. In v1 always a MetroLine. */
  line?: string;
  /** Destination shown on the train, e.g. "Vall d'Hebron". */
  headsign?: string;
  agency?: Agency;
  /** Stops between `from` and `to`, excluding both. */
  intermediateStops?: IntermediateStop[];
  /** Where to enter `from` (set when the previous leg is a street walk). */
  entrance?: StationExit;
  /** Where to leave `to` (set when the next leg is a street walk). */
  exit?: StationExit;

  // WALK legs only
  /** Turn-by-turn steps. Absent when the planner gives none: the client then calls /walk (ADR-008). */
  steps?: Maneuver[];
}

export interface Itinerary {
  /** 'it_' + 12 hex chars; deterministic (§2.8). */
  id: string;
  /** = legs[0].start */
  departure: EpochMs;
  /** = legs[legs.length - 1].end */
  arrival: EpochMs;
  durationS: number;
  /** Sum of WALK legs' distanceM. */
  walkDistanceM: number;
  /** Number of vehicle changes (SUBWAY legs − 1, min 0). */
  transfers: number;
  legs: Leg[];
  /** Language-neutral line chain, e.g. 'L3 » L5' (U+00BB; '›' is not in the G2 font); '' for walk-only. The HUD adds duration and walk time. */
  summary: string;
  /** Planner that produced this itinerary. (Addition) */
  planner: 'tmb-planner' | 'transitous';
}

// ─────────────────────────── Walking ───────────────────────────

export type ManeuverType =
  | 'depart' | 'turn' | 'continue' | 'arrive'
  | 'stairs' | 'elevator' | 'enter_station' | 'exit_station';

export type TurnDirection =
  | 'left' | 'right' | 'slight_left' | 'slight_right'
  | 'sharp_left' | 'sharp_right' | 'straight' | 'uturn';

export interface Maneuver {
  type: ManeuverType;
  /** Required for 'turn'; 'straight' allowed on 'continue'; absent otherwise. */
  direction?: TurnDirection;
  /** Length of the segment from this maneuver to the next one (0 for 'arrive'). */
  distanceM: number;
  /** Street followed after the maneuver, official form. */
  street?: string;
  /** Upstream text in the requested language. Phone UI / debugging only; never shown on the HUD. */
  instruction?: string;
  /** Where the maneuver happens. */
  location: LatLon;
  /** Index into the decoded points of the owning geometry. (Addition) */
  geometryIndex?: number;
}

export interface WalkRoute {
  /** Start and end as snapped by the router. */
  from: LatLon;
  to: LatLon;
  distanceM: number;
  durationS: number;
  geometry: Polyline6;
  /** Same name and type as Leg.steps, so a WalkRoute can be dropped into a WALK leg. */
  steps: Maneuver[];
}

// ─────────────────────────── Stations ───────────────────────────

export type ExitKind = 'stairs' | 'escalator' | 'elevator' | 'mixed';

export interface StationExit {
  /** 'TMB:<codi_grup_estacio>:<codi_acces>' | 'OSM:node/<id>' */
  id: string;
  /** Station this exit belongs to. (Addition) */
  stationId: StationId;
  /** Access name, usually a street, e.g. 'Provença'. OSM fallback: ref or compass point ('NE'). */
  name: string;
  location: LatLon;
  kind: ExitKind;
  /** True when step-free (lift). Informational only: v1 does not do step-free routing. */
  accessible?: boolean;
  source: 'TMB' | 'OSM';
}

export interface TransferInfo {
  /** Station where the change starts. */
  stationId: StationId;
  fromLine: string;
  toLine: string;
  /** Station of the new line: same as stationId, or another one for TMB ↔ FGC changes. */
  toStationId: StationId;
  /** Minimum change time used for "only just" checks. Default 180 s when no source gives one. */
  minTransferS: number;
  walkDistanceM?: number;
  /** Corridor guidance for S9, from the curated table. */
  hint?: LocalizedText;
  source: 'TMB' | 'curated' | 'default';
}

// ─────────────────────────── Real time and alerts ───────────────────────────

export interface Arrival {
  /** 'L5' */
  line: string;
  /** "Vall d'Hebron" */
  headsign: string;
  /** FGC platform stop_id, e.g. 'PR1'. */
  platform?: string;
  /** TMB track (iMetro codi_via '1' | '2'). */
  track?: string;
  /** Predicted (realtime) or scheduled arrival at the station. */
  at: EpochMs;
  realtime: boolean;
  source: DataSource;
}

export type AlertSeverity = 'info' | 'warning' | 'severe';

export interface ServiceAlert {
  /** '<source>:<GTFS-RT entity id>' */
  id: string;
  /** Normalized line names affected, e.g. ['L6']. */
  lines: string[];
  /** Plain text (HTML stripped), in the requested language if available. */
  header: string;
  /** Plain text; '' when the feed has none. */
  description: string;
  /** null = open-ended. */
  activeFrom: EpochMs | null;
  activeTo: EpochMs | null;
  severity: AlertSeverity;
  /** (Addition) */
  source: DataSource;
  /** GTFS-RT alert url, if any. (Addition) */
  url?: string;
}

// ─────────────────────────── Envelope and errors ───────────────────────────

export interface ApiEnvelope<T> {
  data: T;
  source: DataSource;
  /** When the Worker got the data from the upstream (cache hits keep it). */
  fetchedAt: EpochMs;
  /** Upstream's own last-update time, when known. (Addition) */
  sourceUpdatedAt?: EpochMs;
  /** Only present (true) when a last-good copy is served after an upstream failure. */
  stale?: true;
}

export type ApiErrorCode =
  | 'BAD_REQUEST' | 'OUT_OF_AREA' | 'NOT_FOUND' | 'RATE_LIMITED'
  | 'INTERNAL' | 'UPSTREAM_ERROR' | 'UPSTREAM_QUOTA' | 'UPSTREAM_TIMEOUT';

export interface ApiError {
  error: {
    code: ApiErrorCode;
    /** English, for logs; never shown on the HUD. */
    message: string;
    /** Offending parameter. (Addition) */
    param?: string;
    /** Mirrors Retry-After on 429/503. (Addition) */
    retryAfterS?: number;
  };
  /** Same as the HTTP status. */
  status: number;
}

export function isApiError(body: unknown): body is ApiError {
  return typeof body === 'object' && body !== null && 'error' in body && 'status' in body;
}

// Response aliases
export type PlanResponse = ApiEnvelope<Itinerary[]>;
export type WalkResponse = ApiEnvelope<WalkRoute>;
export type ArrivalsResponse = ApiEnvelope<Arrival[]>;
export type ExitsResponse = ApiEnvelope<StationExit[]>;
export type TransfersResponse = ApiEnvelope<TransferInfo[]>;
export type AlertsResponse = ApiEnvelope<ServiceAlert[]>;
export type PoiResponse = ApiEnvelope<Place[]>;
export type HealthResponse = ApiEnvelope<{ ok: true; api: typeof API_VERSION; build: string }>;
```

**Leg invariants** (the Worker guarantees them; tests should assert them):

- Legs are contiguous: `legs[i].end ≤ legs[i+1].start`, and `legs[i].to` is the same place as `legs[i+1].from` (same `stationId` for stations).
- A WALK leg between two SUBWAY legs whose `from.stationId === to.stationId` is an **in-station transfer** (S9). One whose station ids differ (e.g. `TMB:6660328` → `FGC:PR`) is a **street transfer**: the SUBWAY leg before it gets `exit`, the one after it gets `entrance`.
- Two consecutive SUBWAY legs with no WALK leg between them are also a transfer (OTP may omit the walk); the client treats it as an in-station transfer with `minTransferS` from `/transfers`.
- `steps` on a WALK leg that ends at a station end with `enter_station` (at `entrance.location`), not `arrive`. Steps on a WALK leg that starts at a station begin with `exit_station` (at `exit.location`), not `depart`. Only the journey's last WALK leg ends with `arrive`.

---

## 4. Planning: `GET /v1/plan`

Up to three walk + metro itineraries, best first. Implemented by `server/routes/plan.ts` with `server/providers/tmb-planner.ts` → `server/providers/transitous.ts` ([ADR-001](./decisions.md#adr-001-tmb-planner-as-primary-journey-planner-transitous-as-fallback)).

### 4.1 Request

`GET /v1/plan?from=41.37905,2.1396&to=41.40363,2.17436&time=2026-12-04T13:30:00%2B01:00&arriveBy=false`

| Param | Required | Format | Validation | Default |
|---|---|---|---|---|
| `from` | yes | `lat,lon` | [§2.6](#26-coordinates); in bbox (`400 OUT_OF_AREA`) | — |
| `to` | yes | `lat,lon` | as `from`; straight-line distance from `from` ≥ 20 m (the arrival radius), else `400 BAD_REQUEST` | — |
| `time` | no | ISO 8601 with offset ([§2.5](#25-time)); `+` must be URL-encoded as `%2B` | within `[now − 15 min, now + 7 d]` | now |
| `arriveBy` | no | `true` \| `false` | exact strings only | `false` |

`time` is a departure time when `arriveBy=false`, and the latest arrival time when `arriveBy=true` (the v1 UI only uses departures; kept for later).

### 4.2 Response

`200` → `ApiEnvelope<Itinerary[]>`, 0–3 itineraries. `data: []` means no walk + metro route exists for that time (the HUD offers walking only). `source` is `tmb-planner`, `transitous` or `merged`.

Ranking: for departures, earliest `arrival`, then fewer `transfers`, then shorter `walkDistanceM`; for `arriveBy`, latest `departure` first. Duplicates (same `Itinerary.id`) keep the TMB copy.

### 4.3 Example

Sants (Plaça dels Països Catalans) → Basílica de la Sagrada Família, leaving at 13:30 Barcelona time. One itinerary shown; a real response has up to three. Station ids follow [§9](#9-station-identifier-mapping); stop codes, coordinates and parent stations are **Observed** in a Transitous sample, exit names and ids are illustrative.

```json
{
  "data": [
    {
      "id": "it_3f9a1c27b04e",
      "departure": 1796387400000,
      "arrival": 1796388420000,
      "durationS": 1020,
      "walkDistanceM": 247,
      "transfers": 0,
      "summary": "L5",
      "planner": "tmb-planner",
      "legs": [
        {
          "mode": "WALK",
          "from": { "name": "", "location": { "lat": 41.37905, "lon": 2.1396 } },
          "to": {
            "name": "Sants Estació",
            "location": { "lat": 41.37996, "lon": 2.1404 },
            "stationId": "TMB:6660319",
            "realtimeId": "518"
          },
          "start": 1796387400000,
          "end": 1796387580000,
          "distanceM": 123,
          "geometry": "smq|mA_|qaC_I{JcG{Jwe@gY"
        },
        {
          "mode": "SUBWAY",
          "from": {
            "name": "Sants Estació",
            "location": { "lat": 41.37996, "lon": 2.1404 },
            "stationId": "TMB:6660319",
            "realtimeId": "518"
          },
          "to": {
            "name": "Sagrada Família",
            "location": { "lat": 41.40384, "lon": 2.17362 },
            "stationId": "TMB:6660216",
            "realtimeId": "523"
          },
          "start": 1796387700000,
          "end": 1796388300000,
          "distanceM": 3849,
          "geometry": "ofs|mA_nsaC{xGgeIwaGgtIkkJkcN{xGgcOspHcwK",
          "line": "L5",
          "headsign": "Vall d'Hebron",
          "agency": "TMB",
          "intermediateStops": [
            { "name": "Entença", "location": { "lat": 41.38447, "lon": 2.14562 }, "stationId": "TMB:6660519", "realtimeId": "519", "at": 1796387820000 },
            { "name": "Hospital Clínic", "location": { "lat": 41.38861, "lon": 2.15108 }, "stationId": "TMB:6660520", "realtimeId": "520", "at": 1796387910000 },
            { "name": "Diagonal", "location": { "lat": 41.39444, "lon": 2.15883 }, "stationId": "TMB:6660328", "realtimeId": "521", "at": 1796388030000 },
            { "name": "Verdaguer", "location": { "lat": 41.39895, "lon": 2.16709 }, "stationId": "TMB:6660427", "realtimeId": "522", "at": 1796388150000 }
          ],
          "entrance": {
            "id": "TMB:6660319:3",
            "stationId": "TMB:6660319",
            "name": "Plaça dels Països Catalans",
            "location": { "lat": 41.37934, "lon": 2.13998 },
            "kind": "escalator",
            "source": "TMB"
          },
          "exit": {
            "id": "TMB:6660216:2",
            "stationId": "TMB:6660216",
            "name": "Provença",
            "location": { "lat": 41.4042, "lon": 2.1741 },
            "kind": "elevator",
            "accessible": true,
            "source": "TMB"
          }
        },
        {
          "mode": "WALK",
          "from": {
            "name": "Sagrada Família",
            "location": { "lat": 41.40384, "lon": 2.17362 },
            "stationId": "TMB:6660216",
            "realtimeId": "523"
          },
          "to": { "name": "", "location": { "lat": 41.40363, "lon": 2.17436 } },
          "start": 1796388300000,
          "end": 1796388420000,
          "distanceM": 124,
          "geometry": "_{a~mAgjtcCoU_]rNgJ~R_D"
        }
      ]
    }
  ],
  "source": "tmb-planner",
  "fetchedAt": 1796387401000
}
```

The HUD (S3) renders this as `17 min · L5 · 4 min walk` / `17 min · L5 · 4 min a pie`. The walk legs have no `steps`, so after the user picks this option the client calls `/v1/walk` for each of them ([§5](#5-walking-get-v1walk)).

### 4.4 Upstream: TMB Planner

Request (**Verified** parameters, <https://developer.tmb.cat/api-docs/v1/planner>):

```
GET https://api.tmb.cat/v1/planner/plan
    ?fromPlace=41.37905,2.1396
    &toPlace=41.40363,2.17436
    &date=12-04-2026
    &time=01:30pm
    &arriveBy=false
    &mode=SUBWAY,WALK
    &maxWalkDistance=1500
    &showIntermediateStops=true
    &app_id=<TMB_APP_ID>&app_key=<TMB_APP_KEY>
```

`maxWalkDistance=1500` is a tunable (Assumption). `mode=SUBWAY,WALK` is required: with `TRANSIT,WALK` the planner returns TMB bus and Renfe instead of FGC L-lines (Verified 2026-12-04, [results](./data-sources.md#results-2026-12-04)).

**Date/time conversion.** `time` (an instant) → wall-clock time in **Europe/Madrid**, then `date=MM-DD-YYYY` and `time=hh:mm` + `am|pm` (12-hour, zero-padded, lower case, seconds dropped). Use `Intl` (Workers ship full ICU), never manual offsets, so DST is right:

```ts
// server/providers/tmb-planner.ts
const MADRID = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Europe/Madrid',
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hour12: true,
});

export function toTmbDateTime(epochMs: number): { date: string; time: string } {
  const p = Object.fromEntries(MADRID.formatToParts(new Date(epochMs)).map((x) => [x.type, x.value]));
  return { date: `${p.month}-${p.day}-${p.year}`, time: `${p.hour}:${p.minute}${p.dayPeriod.toLowerCase()}` };
}
```

Checked with Node's ICU on 2026-12-04:

| Input (UTC) | Madrid wall clock | `date` | `time` |
|---|---|---|---|
| `2026-12-04T12:30:00Z` | 13:30 CET | `12-04-2026` | `01:30pm` |
| `2026-12-04T11:00:00Z` | 12:00 CET (noon) | `12-04-2026` | `12:00pm` |
| `2026-12-04T23:15:00Z` | 00:15 CET next day | `12-05-2026` | `12:15am` |
| `2026-07-01T10:05:00Z` | 12:05 CEST | `07-01-2026` | `12:05pm` |

**Response mapping.** The documented top level is `{ requestParameters, plan: { date, from, to, itineraries[] }, debugOutput, error: { id, msg, message, missing, noPath } }` (**Verified**). Itinerary and leg fields below follow the OTP schema and were **Verified** against the responses recorded on 2026-12-04 (`tests/fixtures/tmb/planner/`). The planner is OTP2 (`metadata.searchWindowUsed`, page cursors); `requestParameters` echoes the keys and is never read or forwarded, `debugOutput` is dropped.

| TMB / OTP field | Routex field | Notes |
|---|---|---|
| `plan.error.noPath`, an OTP no-route message (`PATH_NOT_FOUND`, `NO_TRANSIT_TIMES`, …), or `itineraries: []` with no error (**Observed** for an unreachable point) | `data: []` | Negative cache 60 s. Any other `error` → failure (→ Transitous, §4.7). A no-path answer also asks Transitous before answering `[]` |
| `itinerary.startTime` / `endTime` | `departure` / `arrival` | epoch ms (Assumption) |
| `itinerary.duration` | `durationS` | confirmed in `alemuro/tmb` |
| `itinerary.walkDistance` | `walkDistanceM` (rounded) | confirmed in `alemuro/tmb`; recomputed from WALK legs if absent |
| `itinerary.transfers` | `transfers` | confirmed in `alemuro/tmb` |
| `leg.mode` | `mode` | `WALK` → `WALK`; `SUBWAY` → `SUBWAY`; anything else → **drop the itinerary** (v1 scope) |
| `leg.routeShortName` (else `route`) | `line` | **Verified** (`L3`, `L6`, `L8`, `L9S`). Normalized by `shared/lines.ts` (`/^L?(\d{1,2})([NS])?$/i` → `L5`, `L9N`). Not in `V1_LINES` → drop the itinerary |
| `leg.agencyName` / `agencyId` | `agency` | `TMB` or `FGC` (**Verified**). The line's v1 operator must match, else the itinerary is dropped (FGC also runs an unrelated `L1`, Lleida–La Pobla) |
| `leg.headsign` | `headsign` | |
| `leg.from` / `leg.to` `{ name, lat, lon, stopId, stopCode }` | `from` / `to` (`StopRef`) | **Verified**: TMB `stopId` `3:1.326` + `stopCode` `326` (= iMetro `codi_estacio` → `realtimeId`); FGC `stopId` `2:GR1`, no `stopCode` (platform → `realtimeId`, parent → `FGC:GR`). Mapped via the station index ([§9](#9-station-identifier-mapping)). Non-station endpoints (`Origin`/`Destination`) → `name: ''` |
| `leg.startTime` / `endTime` | `start` / `end` | |
| `leg.distance` | `distanceM` | |
| `leg.legGeometry.points` | `geometry` | precision 5 (**Verified**) → bbox check → re-encode to 6 ([§2.7](#27-geometry-encoding-polyline6)) |
| `leg.intermediateStops[] { name, lat, lon, stopId, stopCode, arrival }` | `intermediateStops[]` | `arrival` → `at`; ids mapped like `from`/`to` |
| `leg.steps[] { relativeDirection, streetName, absoluteDirection, distance, lat, lon, bogusName }` | `steps` | **Verified** present on WALK legs; mapped by `shared/maneuvers.ts` (table below, then the [navigation-engine §5.2](./navigation-engine.md#52-normalization-and-merging) rules). The client skips `/walk` for those legs |

OTP `relativeDirection` → `Maneuver`:

| `relativeDirection` | `type` | `direction` |
|---|---|---|
| `DEPART` | `depart` | — |
| `CONTINUE` | `continue` | `straight` |
| `LEFT` / `RIGHT` | `turn` | `left` / `right` |
| `SLIGHTLY_LEFT` / `SLIGHTLY_RIGHT` | `turn` | `slight_left` / `slight_right` |
| `HARD_LEFT` / `HARD_RIGHT` | `turn` | `sharp_left` / `sharp_right` |
| `UTURN_LEFT` / `UTURN_RIGHT` | `turn` | `uturn` |
| `CIRCLE_CLOCKWISE` / `CIRCLE_COUNTERCLOCKWISE` | `turn` | from the bearing change ([§5.5](#55-post-processing)) |
| `ELEVATOR` | `elevator` | — |
| `ENTER_STATION` / `EXIT_STATION` (OTP 2, **Verified**) | `enter_station` / `exit_station`; `street` = the access name (= Transit `NOM_ACCES`) | — |
| `TRANSFER_STATION` (`L1 - L3`, an in-station corridor, **Verified**) | not a maneuver of its own: its name becomes the `instruction` of the previous maneuver (distance added), or a leading `continue` when it is the first step | — |
| a step named `Ascensor - <exit>` (**Verified**) | `elevator` | — |
| anything else | `continue` | — |

Street names: `bogusName: true` (`Carrer Sense Nom`, `-1`, …) and generic OTP names (`open area`, `default level`, `Platforms 1-3`, `Vies 1-2`) never become `street`; the maneuver keeps direction and distance only, and the HUD supplies the generic wording. The Worker appends the final `arrive` step, which OTP does not emit, unless the leg ends with `enter_station`. Entrances and exits: `Leg.entrance` / `Leg.exit` are the station accesses named by the adjacent `ENTER_STATION` / `EXIT_STATION` step (same normalized name, else the access within 60 m of the step).

### 4.5 Upstream: Transitous (fallback)

Request (pinned to `/api/v6`, **Verified** in the MOTIS OpenAPI spec and a live probe):

```
GET https://api.transitous.org/api/v6/plan
    ?fromPlace=41.37905,2.1396&toPlace=41.40363,2.17436
    &time=2026-12-04T12:30:00Z&arriveBy=false
    &transitModes=SUBWAY&directModes=WALK
User-Agent: ${UPSTREAM_USER_AGENT}
```

`numItineraries` is ignored outside `timetableView=true` (**Verified**), so the Worker trims to 3 itself. The answer also echoes `requestParameters` and `debugOutput` (**Observed**), never read or forwarded (and scrubbed from fixtures).

| Transitous field (**Observed**) | Routex field | Notes |
|---|---|---|
| `itineraries[].startTime` / `endTime` (ISO) | `departure` / `arrival` | `Date.parse` |
| `duration`, `transfers` | `durationS`, `transfers` | |
| `legs[].mode` | `mode` | `WALK`, `SUBWAY`; other modes → drop the itinerary |
| `legs[].routeShortName` | `line` | `L1` … `L7`; FGC L6/L7 come back as `SUBWAY` (**Observed**) |
| `legs[].agencyName` | `agency` | `TMB`, `FGC` |
| `legs[].headsign` | `headsign` | e.g. `Sarrià` |
| `legs[].from` / `to` `{ name, stopId, parentId, lat, lon, track, vertexType }` | `StopRef` | Strip the feed prefix up to the last `_` ([§9](#9-station-identifier-mapping)); `track` → `track`. `START` / `END` (`vertexType: NORMAL`) → `name: ''`. **Observed 2026-12-04** (`tests/fixtures/transitous/`): TMB `stopId` `…(Bus-y-Metro)_1.518` (= `<route type>.<iMetro code>`, as in the TMB GTFS; parent `…_P.6660319`) → `byTmbCode('518')` = `TMB:6660319`, `realtimeId: '518'`; FGC `…_GR1` (parent `…_GR`) → `FGC:GR`, `realtimeId: 'GR1'`. Unknown ids: same name within 150 m, else the nearest indexed station serving the line within 150 m |
| `legs[].legGeometry { points, precision: 6 }` | `geometry` | pass through |
| `legs[].intermediateStops[]` | `intermediateStops[]` | `arrival` (ISO) → `at` |
| `legs[].distance` (WALK) | `distanceM` | SUBWAY: computed from the geometry |
| `legs[].steps` | — | **Dropped**: only `CONTINUE` / `STAIRS` (**Verified**) |
| `realTime` | — | Ignored; TMB metro is never real time in Transitous (**Verified**) |
| `direct[]` (walk-only) and itineraries without a SUBWAY leg | — | Dropped: the fallback offers walk + metro only |

### 4.6 Merge, filter, enrich

1. **Filter** every itinerary: all legs `WALK` or `SUBWAY`, all lines in `V1_LINES`. FGC S-lines (e.g. S1/S2 at Provença) are dropped in v1 ([ADR-006](./decisions.md#adr-006-metro-means-tmb-l1l5-l9l11-and-fgc-l6-l7-l8-l12)).
2. **Decide whether to call Transitous:**
   - TMB failed (timeout, 403, 5xx, malformed) or returned no itinerary after filtering; or
   - TMB is not known to cover FGC (`TMB_PLANNER_HAS_FGC` var ≠ `true`), returned no FGC leg, and `from` or `to` lies within 800 m of an FGC L6/L7/L8/L12 station (static list). Then the Worker also queries Transitous, keeps its itineraries that use FGC lines, and merges. The 800 m radius is a tunable (Assumption). After Open check 1, set `TMB_PLANNER_HAS_FGC=true` or `false` to make this deterministic.
   - **Slice 5:** Open check 1 answered this (the TMB Planner returns FGC L6/L7/L8/L12 legs with `mode=SUBWAY,WALK`, Verified 2026-12-04), so the merge is **not implemented**: Transitous is called only when TMB fails or returns no v1 itinerary, and `source` is never `merged` today (the client already credits `merged` as `TMB · Transitous`).
3. **Merge and rank** ([§4.2](#42-response)), dedupe by `Itinerary.id`, keep 3.
4. **Map stations** to `StationId` / `realtimeId` with the station index ([§9](#9-station-identifier-mapping)). An unmapped station keeps `stationId` undefined; the HUD then hides exits and live arrivals for it.
5. **Attach `entrance` / `exit`** to SUBWAY legs ([architecture §5.2](./architecture.md#52-planning-a-route)), for every planner (TMB and the Transitous fallback): read the station's exits through the same code as `/stations/:id/exits` (cache first, fetch on miss, 1.5 s budget for the whole step; `attachStationExits` in `server/routes/plan.ts`). TMB stations only: FGC legs carry no `entrance` / `exit`, and the client picks them from `/stations/FGC:<id>/exits` (the OSM extract, slice 6) with the same shared rule, so the result is the same without changing the recorded plan goldens.
   - The planner's `ENTER_STATION` / `EXIT_STATION` step names the access: same name, else the nearest access within 60 m (`matchExit`).
   - **No such step** (Transitous always: MOTIS walk steps are `CONTINUE` / `STAIRS` only), on the access walk from the origin and the egress walk to the destination (not on a walk between two SUBWAY legs): the engine's geometric rule, shared as `pickEntrance` / `pickExit` in `shared/exits.ts` ([navigation-engine §9.2](./navigation-engine.md), [§13](./navigation-engine.md)): `entrance` = the access nearest the walk route's end if within `ENTRANCE_MATCH_M` (60 m), else the one nearest the walk's start among the accesses on the approach side of the station (bearing from the station within ±90° of the bearing to the route point 50 m before its end), else the one nearest the walk's start; `exit` = the access nearest the point `EXIT_LOOKAHEAD_M` (80 m) along the following walk (ties within 20 m → closer to the final destination, then id). The user's lift preference (slice 6) is applied by the client only. *(Slice 5 review: the earlier "closest to the start / end of the street walk" wording is superseded so the Worker and the engine agree.)*
   - Exits not available in time → fields omitted; the client fetches `/exits` later and applies the same rule (`selectEntrance` / `selectExit` call the same helpers).
6. Compute `summary` (`' » '`-joined lines), `walkDistanceM` and `id`.

### 4.7 Cache, failure and fallback

| Situation | Response |
|---|---|
| TMB ok | `200`, `source: tmb-planner` (or `merged` if FGC itineraries were added) |
| TMB fails, Transitous ok | `200`, `source: transitous`; logged (`transitous-call`, `transitous-fallback-after-error`) |
| TMB `noPath` (or no v1 itinerary), Transitous ok | `200`, `source: transitous` (`transitous-fallback-after-empty`) |
| TMB `noPath` and Transitous empty **or failed** | `200`, `data: []`; negative cache 60 s |
| Both fail | `502 UPSTREAM_ERROR` (or `504 UPSTREAM_TIMEOUT` if both timed out). No stale plans: departures in an old plan may already have left |
| TMB answers 429 | `503 UPSTREAM_QUOTA` if Transitous also fails |
| TMB answers 401/403 (bad or missing keys; invalid keys gave **401** on 2026-12-04) | `502 UPSTREAM_ERROR`, logged as `tmb-planner-auth` (a config error). The body never echoes keys |

Cache: 60 s, key = rounded from/to + minute + `arriveBy` ([§2.10](#210-caching-and-staleness)), plus the planner chain when the `PLAN_PROVIDERS` var is not the default `tmb-planner,transitous` (`--var PLAN_PROVIDERS:transitous` forces the fallback in a local smoke test without reading the default chain's cache). The client maps the envelope `source` to `Itinerary.planner`-style credit on S3 (`Fuente: Transitous`, [§2.13](#213-attribution)).

---

## 5. Walking: `GET /v1/walk`

Pedestrian route with turn-by-turn maneuvers for one WALK leg or a reroute ([ADR-008](./decisions.md#adr-008-walking-maneuvers-from-valhalla--osrm-until-tmb-otp-steps-are-confirmed)). `server/routes/walk.ts` → `providers/valhalla.ts` → `providers/osrm-foot.ts`.

### 5.1 Request

`GET /v1/walk?from=41.39282,2.15803&to=41.39492,2.1619&lang=en`

| Param | Required | Format | Validation | Default |
|---|---|---|---|---|
| `from` | yes | `lat,lon` | bbox | — |
| `to` | yes | `lat,lon` | bbox; straight line from `from` between 5 m and **5 km** (protects the FOSSGIS servers; longer walks are not a v1 use case) | — |
| `lang` | no | `es` \| `en` | | `es` |

How the client uses it ([navigation-engine](./navigation-engine.md)):

- When a WALK leg without `steps` starts (slice 5: on entering `WALK`, or `EXITING` for the egress leg; the TMB Planner usually supplies steps, so this is rare), one call per leg. Targets: a leg to a station goes to `entrance.location` of the next SUBWAY leg (not the platform; the chosen entrance once on S6); an egress leg starts at `exit.location`. The `EXITING` request is the only one for that leg: confirming the exit before it answers does not send a second one from `leg.from` (it would supersede the exit-origin request).
- The client then replaces the leg's first step with `exit_station` (egress) and the last step with `enter_station` (access), per the leg invariants in [§3](#3-types-sharedtypests). Station-interior maneuvers come from station data, not from the walking router (ADR-008).
- On reroute (off-route ≥ 4 s, at most every 15 s; menu item 2 at most every 5 s): `from` = the smoothed position ([navigation-engine §3.2](./navigation-engine.md#32-smoothing)), `to` = the leg target. A newer `/walk` aborts the previous one; `lang` follows the HUD language.
- A reroute that supersedes (aborts) a still-pending initial `/walk` and then fails, times out or is cancelled leaves the leg with the [§5.5 derived maneuvers](./navigation-engine.md) (`~`), as if the initial request had failed.

### 5.2 Response

`200` → `ApiEnvelope<WalkRoute>`, `source: valhalla | osrm-foot`.

### 5.3 Example

From the FGC Provença station to Casa Milà (La Pedrera). Coordinates and maneuver text are illustrative but shaped like the **Observed** Valhalla output.

```json
{
  "data": {
    "from": { "lat": 41.39282, "lon": 2.15803 },
    "to": { "lat": 41.39492, "lon": 2.1619 },
    "distanceM": 424,
    "durationS": 326,
    "geometry": "gjl}mA{{ubCwhA{sBwcAooBfJoK",
    "steps": [
      {
        "type": "depart",
        "distanceM": 398,
        "street": "Carrer de Provença",
        "instruction": "Walk northeast on Carrer de Provença.",
        "location": { "lat": 41.39282, "lon": 2.15803 },
        "geometryIndex": 0
      },
      {
        "type": "turn",
        "direction": "right",
        "distanceM": 26,
        "street": "Passeig de Gràcia",
        "instruction": "Turn right onto Passeig de Gràcia.",
        "location": { "lat": 41.3951, "lon": 2.1617 },
        "geometryIndex": 2
      },
      {
        "type": "arrive",
        "distanceM": 0,
        "instruction": "Your destination is on the left.",
        "location": { "lat": 41.39492, "lon": 2.1619 },
        "geometryIndex": 3
      }
    ]
  },
  "source": "valhalla",
  "fetchedAt": 1796388425000
}
```

Valhalla also emitted a "continue" at Rambla de Catalunya (geometry index 1); post-processing merged it because the street did not change.

### 5.4 Upstream mapping

**Valhalla** (primary), `GET https://valhalla1.openstreetmap.de/route?json=<urlencoded>` with:

```json
{
  "locations": [{ "lat": 41.39282, "lon": 2.15803 }, { "lat": 41.39492, "lon": 2.1619 }],
  "costing": "pedestrian",
  "directions_options": { "units": "kilometers", "language": "en-US" }
}
```

`lang=es` → `es-ES`, `lang=en` → `en-US`. Response fields used (**Observed**): `trip.summary.length` (km), `trip.summary.time` (s), `trip.legs[0].shape` (polyline6), `trip.legs[0].maneuvers[] { type, instruction, street_names[], length (km), time, begin_shape_index }`.

| Valhalla `type` (API reference) | `type` | `direction` |
|---|---|---|
| 1–3 Start / StartRight / StartLeft | `depart` | — |
| 4–6 Destination / DestinationRight / DestinationLeft | `arrive` | — |
| 7 Becomes, 8 Continue, 17 RampStraight, 22 StayStraight | `continue` | `straight` |
| 9 SlightRight / 16 SlightLeft | `turn` | `slight_right` / `slight_left` |
| 10 Right / 15 Left | `turn` | `right` / `left` |
| 11 SharpRight / 14 SharpLeft | `turn` | `sharp_right` / `sharp_left` |
| 12 UturnRight / 13 UturnLeft | `turn` | `uturn` |
| 23 StayRight / 24 StayLeft | `continue` (collapsed, [§5.5](#55-post-processing)) | — |
| 26 RoundaboutEnter / 27 RoundaboutExit | `turn` | from the bearing change |
| 39 ElevatorEnter | `elevator` | — |
| 40 StepsEnter, 41 EscalatorEnter | `stairs` | — |
| anything else | `continue` | — |

Types 1, 4, 10, 15, 23, 24 are **Observed** in a live response; the rest of the numbering is from the Valhalla API reference and should be re-checked against the version FOSSGIS runs (Assumption). `street` = `street_names[0]`; `distanceM` = `round(length × 1000)`; `location` = decoded shape point at `begin_shape_index`.

**OSRM foot** (secondary), `GET https://routing.openstreetmap.de/routed-foot/route/v1/foot/2.15803,41.39282;2.1619,41.39492?overview=full&geometries=polyline6&steps=true` (note **lon,lat**). Fields used (**Observed**): `routes[0].distance`, `duration`, `geometry`, `legs[0].steps[] { maneuver { type, modifier, location [lon, lat] }, name, distance }`. No instruction text, so `instruction` stays undefined.

| OSRM `maneuver.type` | `type` | `direction` |
|---|---|---|
| `depart` / `arrive` | `depart` / `arrive` | — |
| `turn`, `end of road`, `fork`, `roundabout`, `rotary`, `exit roundabout` | `turn` | `modifier` with space → underscore (`slight right` → `slight_right`) |
| `continue`, `new name`, `merge` | `turn` if `modifier` is not `straight`, else `continue` | as above |
| anything else | `continue` | — |

### 5.5 Post-processing

Applied by the Worker to both routers' output (and by the client to derived maneuvers), in this order. Thresholds are tunables.

1. **Collapse "stay/keep"** maneuvers (Valhalla 22–24) into the previous step.
2. **Merge** consecutive maneuvers on the same street with no real turn: drop `continue` and `slight_*` turns whose `street` equals the previous step's street, adding their `distanceM` to it.
3. **Cancel zig-zags:** a pair of opposite turns (`left` then `right`, or vice versa) on the same street within 15 m is replaced by `continue` (e.g. crossing a central island on Rambla de Catalunya, **Observed**).
4. **Drop micro-turns:** a turn whose following segment is shorter than ~15 m is merged into the next maneuver, unless it is the last turn before `arrive`.
5. **Bearing-derived direction** (roundabouts, `CIRCLE_*`, derived routes): Δbearing (signed, −180…180) from the segment before to the segment after: |Δ| < 20° `straight`; 20–45° `slight_*`; 45–135° `left`/`right`; 135–170° `sharp_*`; > 170° `uturn`.

### 5.6 Failure and fallback

| Situation | Response |
|---|---|
| Valhalla ok | `200`, `source: valhalla` |
| Valhalla fails (non-2xx, e.g. `400` "no path"), times out, returns garbage or a shape outside Catalunya, or its 1 req/s slot would wait > 2 s | try OSRM → `200`, `source: osrm-foot` (log note `walk-fallback-osrm-foot`) |
| Both fail, last-good copy for the same key (24 h) | `200`, `stale: true` |
| Both fail, nothing cached | `502 UPSTREAM_ERROR` / `504 UPSTREAM_TIMEOUT` |

**Third tier, on the client** (ADR-008): on `502`/`504`, or when the Worker is unreachable (no network), the client builds a `WalkRoute` from the itinerary leg's own `geometry`: emit a `turn` at each vertex with |Δbearing| ≥ 30° after ignoring segments < 10 m, direction per [§5.5](#55-post-processing) step 5, no `street`. It wraps the result in a local envelope with `source: 'derived'`. With no leg geometry (reroute while offline) it falls back to a straight line `from → to` with `depart` + `arrive` and a bearing arrow. Walking speed for derived durations: 1.3 m/s (tunable).

Cache: 10 min; key = from/to rounded to 5 decimals + `lang` (+ the router chain when the `WALK_ROUTERS` var is not the default `valhalla,osrm-foot`; `--var WALK_ROUTERS:osrm-foot` forces the fallback locally). `Cache-Control: public, max-age=600`.

**Implemented in slice 5** (`server/routes/walk.ts`, `server/providers/{valhalla,osrm-foot}.ts`): the §5.4 tables, `normalizeManeuvers` (§5.5 rules 1, 2, 4 and 5; zig-zags of rule 3 come out of the short-merge rule as a net `straight` that is then dropped), `depart` / `arrive` guaranteed at the ends, geometry re-encoded at precision 6. Validation: `from`/`to` as [§2.6](#26-coordinates), 5 m – 5 km apart, `lang` `es`|`en` (else `400`). **Third tier (client):** implemented in the engine: on a failed initial `/walk` the leg's own geometry gives derived turns ([navigation-engine §5.5](./navigation-engine.md#55-fallback-turns-from-polyline-bearings)); a failed reroute keeps the old leg with the direct-bearing arrow (`Sin ruta nueva · sigue la flecha`). The dev fixture client stands in for the router with recorded routes or a synthetic rejoin of the planned leg.

---

## 6. Real time

Both routes return the next departures at one station and are polled by the client every 15–20 s while the journey is in `AT_STATION`, `WAITING` or `TRANSFER` (S6 `approach`, S7 `platform`, S9 `transfer`; also while S1 or the S5 overview is shown over those states), plus one user-initiated fetch per menu item 3 on S4 / S10 and per long press on S6 / S7 / S9 ([architecture §5.4](./architecture.md#54-approaching-a-station-and-real-time-polling)).

**Response rules (both routes):**

- `200` → `ApiEnvelope<Arrival[]>`, sorted by `at` ascending.
- Arrivals with `at < now − 30 s` are removed.
- At most **3 arrivals per (`line`, `headsign`)**, at most 12 in total.
- `data: []` = no prediction available (for example a line iMetro does not cover). The client then shows the scheduled departure from the itinerary, labelled as scheduled, as an `Arrival` it builds itself with `realtime: false, source: 'schedule'`.
- These rules apply to every answer: fresh, from the 15 s route cache and from the last-good copy (implemented in `server/lib/arrivals.ts`, slice 4). Responses carry `Cache-Control: no-store` and `X-Cache` (`MISS` / `HIT` / `STALE`; for FGC, `HIT` also when a new station is answered from the shared snapshot).

### 6.1 `GET /v1/realtime/metro/:stationCode` (TMB iMetro)

| Param | In | Format | Validation |
|---|---|---|---|
| `stationCode` | path | iMetro `codi_estacio` (= `StopRef.realtimeId` of a TMB stop) | `^\d{3,4}$`; unknown to the station index → `404 NOT_FOUND` |

One code = one line at one station. At an interchange the client polls the code of the line it will board.

**Example** — `GET /v1/realtime/metro/523` (Sagrada Família, L5) at 13:30:05 Barcelona time. Values are illustrative; field names are **Verified**.

```json
{
  "data": [
    { "line": "L5", "headsign": "Vall d'Hebron", "track": "1", "at": 1796387500000, "realtime": true, "source": "tmb-imetro" },
    { "line": "L5", "headsign": "Cornellà Centre", "track": "2", "at": 1796387550000, "realtime": true, "source": "tmb-imetro" },
    { "line": "L5", "headsign": "Vall d'Hebron", "track": "1", "at": 1796387780000, "realtime": true, "source": "tmb-imetro" },
    { "line": "L5", "headsign": "Cornellà Centre", "track": "2", "at": 1796387890000, "realtime": true, "source": "tmb-imetro" }
  ],
  "source": "tmb-imetro",
  "fetchedAt": 1796387405000,
  "sourceUpdatedAt": 1796387404000
}
```

**Upstream:** `GET https://api.tmb.cat/v1/itransit/metro/estacions?estacions=523&app_id=…&app_key=…` (**Verified**). Shape (field names **Verified**, values illustrative):

```json
{
  "timestamp": 1796387404000,
  "linies": [{
    "codi_linia": 5, "nom_linia": "L5", "nom_familia": "Metro", "codi_familia": 1, "color_linia": "…",
    "estacions": [{
      "codi_via": 1, "id_sentit": 1, "codi_estacio": 523,
      "linies_trajectes": [{
        "codi_linia": 5, "nom_linia": "L5", "color_linia": "…", "codi_trajecte": "…",
        "desti_trajecte": "Vall d'Hebron",
        "propers_trens": [
          { "codi_servei": "…", "temps_arribada": 1796387500000 },
          { "codi_servei": "…", "temps_arribada": 1796387780000 }
        ]
      }]
    }]
  }]
}
```

| iMetro field | `Arrival` field |
|---|---|
| `linies[].estacions[].linies_trajectes[].nom_linia` | `line` (normalized) |
| `…linies_trajectes[].desti_trajecte` | `headsign` |
| `…estacions[].codi_via` | `track` (`String()`) |
| `…propers_trens[].temps_arribada` | `at` (epoch ms, as is) |
| — | `realtime: true`, `source: 'tmb-imetro'` |
| top-level `timestamp` | envelope `sourceUpdatedAt` |

Numeric vs string types of `codi_*` fields are unknown; the mapper accepts both (Assumption; numbers on 2026-12-04). iMetro predictions update every 10–15 s at most (**Verified**), so the 15 s route cache loses nothing. L9N/L9S/L10N/L10S are listed with empty `propers_trens` (**Verified** 2026-12-04, recorded as `tests/fixtures/tmb/imetro/no-l9.json`): the route answers `[]`. A code shared by two lines (`916` = L9S + L10S at Collblanc) is listed under both `linies`; the mapper keeps only `codi_estacio` = the requested code, only TMB v1 lines (no `FM`), and de-duplicates trains.

When iMetro fails or returns no `propers_trens` for the code, the route returns `data: []` (or an error below) and the client uses the itinerary schedule. Transitous is used only as the fallback planner (`/plan`).

| Situation | Response |
|---|---|
| iMetro ok | `200`, `source: tmb-imetro` |
| iMetro ok but empty for this code | `200`, `data: []` (client shows the scheduled time) |
| iMetro fails, last-good ≤ 2 min | `200`, `stale: true` (past arrivals removed) |
| iMetro fails, nothing cached | `502` / `504` (client shows the scheduled time) |
| TMB 401/403 (bad key) | `502 UPSTREAM_ERROR`, logged as a config error (`tmb-imetro-auth`, `tmb-config-error`) |
| Code malformed / unknown to `byTmbCode` | `400` / `404`, no upstream call |

### 6.2 `GET /v1/realtime/fgc/:stopId` (FGC GTFS-RT)

| Param | In | Format | Validation |
|---|---|---|---|
| `stopId` | path | FGC GTFS `stop_id`: a station (`PR`) or a platform (`PR1`) | `^[A-Z]{2}\d{0,2}$`; station unknown to the index, or a platform the station does not have → `404 NOT_FOUND` |

A 2-letter station id matches every platform `stop_id` that starts with it (`PR` → `PR1`, `PR2`). The 2-letter-prefix rule is **Observed** in Transitous samples (`PC1`–`PC4` with parent `PC`, `PR1` with parent `PR`) and in the GTFS-RT feed (2026-12-04), not documented by FGC (Assumption). **The client always asks for the station** (`GR`, not the planned platform `GR1`, slice 4): GTFS-RT platform numbers need not match the planner's, and the client's line + headsign filter picks the direction.

**Example** — `GET /v1/realtime/fgc/PR` (Provença) at 13:30:12. Values illustrative.

```json
{
  "data": [
    { "line": "L6", "headsign": "Sarrià", "platform": "PR1", "at": 1796387500000, "realtime": true, "source": "fgc-gtfsrt" },
    { "line": "L6", "headsign": "Barcelona - Plaça Catalunya", "platform": "PR2", "at": 1796387550000, "realtime": true, "source": "fgc-gtfsrt" },
    { "line": "L7", "headsign": "Avinguda Tibidabo", "platform": "PR1", "at": 1796387650000, "realtime": true, "source": "fgc-gtfsrt" },
    { "line": "L7", "headsign": "Barcelona - Plaça Catalunya", "platform": "PR2", "at": 1796387780000, "realtime": true, "source": "fgc-gtfsrt" }
  ],
  "source": "fgc-gtfsrt",
  "fetchedAt": 1796387370000,
  "sourceUpdatedAt": 1796387352000
}
```

S1/S2 trains also stop at Provença; they are filtered out in v1.

**Upstream pipeline** ([architecture §9.5](./architecture.md#95-fgc-gtfs-rt-fetch-sanitize-decode)): a shared, Worker-wide snapshot, never one fetch per client request.

1. Resolve the file: `GET https://dadesobertes.fgc.cat/api/explore/v2.1/catalog/datasets/trip-updates-gtfs_realtime/records?limit=1` → `results[0].file.url` (**Verified**). Cached with the snapshot (60 s), re-resolved once when the file answers 404; only `https` URLs on the portal host are fetched.
2. Fetch the `.pb` bytes (records + file: 5 s total; one fetch in flight).
3. **Sanitize:** on 2026-12-04 (13:33) the file began with 1,366 bytes of PHP warning HTML and a newline (**Verified**; protobuf at byte 1,367). Decode from byte 0; else try every `0x0A` offset (the `FeedMessage.header` tag) within the first 16 KiB and accept the first decode that reaches the end with a `gtfs_realtime_version` and a timestamp ≤ 10 min old (else the first such decode, flagged old). Nothing decodes → upstream error (served from the previous snapshot as `stale: true` when there is one). The prefix length is logged (`fgc-prefix-bytes:<n>`).
4. Validate: `header.timestamp` within the last 10 min, else the answer is `stale: true`.
5. Infer each trip's line from its stop sequence (below) and store a compact snapshot for 60 s (×2 below 20 % of the daily quota).

| GTFS-RT field (spec) | `Arrival` field |
|---|---|
| `trip_update.stop_time_update[].stop_id` | match key; → `platform` |
| `stop_time_update.arrival.time` ?? `departure.time` | `at` (`× 1000`). Updates with only `delay` and no absolute time are skipped (no static timetable in the Worker). All updates carried absolute times on 2026-12-04 |
| the trip's stop sequence and `trip_id` (the feed has **no `route_id`**; its opaque `trip_id`s are the static GTFS ones, **Verified** 2026-12-04: 63 of 63 found in `trips.txt`) | `line` by **stop-sequence inference** against `server/data/fgc-patterns.json`, narrowed by the **trip-id key** (rules below); trips that cannot be attributed to FGC v1 lines are skipped |
| the matched static pattern | `headsign` = name of the pattern's last station (`Sarrià`, `Av. Tibidabo`, `Molí Nou - Ciutat Cooperativa`, `Barcelona - Plaça Catalunya`) |
| the trip's last `stop_time_update` | not an `Arrival`: a train takes no passengers at its terminus |
| `schedule_relationship` `SKIPPED` (stop) / `CANCELED` (trip) | skipped |
| `header.timestamp` | envelope `sourceUpdatedAt` |
| — | `realtime: true`, `source: 'fgc-gtfsrt'` |

**Line inference** (`server/lib/fgc-lines.ts`):

1. Map every `stop_id` (`PR1`) to its parent station (`PR`) and collapse repeats.
2. Candidates: the static patterns (all FGC lines, S/R included) that contain the sequence as an **ordered subsequence**.
3. **End anchoring:** the feed lists every remaining stop up to the trip's terminus (**Observed** 2026-12-04), so if some candidates **end** at the trip's last stop only those are kept. An L6 trip ends at Sarrià; S1/S2 trips run through it.
4. **Trip-id key:** the first byte of the `trip_id` part after `|` (`…|6f2dc6e602` → `6f`) identifies the line within a network throughout the static feed (`6f` L6, `6c` L7, `6a` S1, `68` S2; `62` is L12 on the Barcelona–Vallès network and L8 on the Llobregat–Anoia one). `fgc-patterns.json` `tripKeys` (built from `trips.txt` by `npm run data:fgc`) maps each key to its lines; the candidates are intersected with them. **Guard:** a key whose lines are disjoint from the candidates of any trip in the snapshot is ignored for that whole snapshot (logged `:x<n>`), and an empty intersection keeps the candidates, so a changed id scheme or an outdated table degrades to steps 1–3, never to a wrong line. The id scheme is undocumented by FGC (**Observed**); see [ADR-010](./decisions.md#adr-010-fgc-line-of-a-gtfs-rt-trip-from-its-static-trip-id-key).
5. Exactly one FGC v1 line (L6, L7, L8, L12) → that line. **D6 rule:** several candidates that are **all** v1 lines → the trip is published under each of them, only at stations that every one of them serves (e.g. a train arriving at Sarrià is L6 or L12). Any S/R candidate left → dropped: the client shows the scheduled time.

Consequence: steps 1–3 alone attribute the outbound L-line trips but not the inbound trips on the shared trunks (Gràcia → Pl. Catalunya: L6, L7, S1, S2; the Llobregat line into Pl. Espanya: L8 and the S/R lines): ≈ 40–60 % of the trips with an L-line candidate. With step 4, measured on 2026-12-04: 17 of 17 (recorded 21:04 snapshot), 15 of 15 (13:33 snapshot), 12 of 12 live at 22:05 (sequences alone: 10 of 17); the plan's ≥ 90 % gate is enforced by `tests/worker/lib/fgc-lines.test.ts`. See [data-sources](./data-sources.md#fgc-open-data). Each snapshot logs `fgc-coverage:<one line>+<v1-ambiguous>/<trips>:k<narrowed by key>[:x<keys ignored>]`.

FGC data is reportedly 1.5–2 min old (**Unverified**). Quota budget: ~3,456 of 5,000 ODS requests/day ([architecture §9.5](./architecture.md#95-fgc-gtfs-rt-fetch-sanitize-decode)).

| Situation | Response |
|---|---|
| Snapshot ok | `200`, `source: fgc-gtfsrt` |
| Snapshot `header.timestamp` > 10 min old | `200`, `stale: true` |
| Feed broken / undecodable, last-good ≤ 2 min | `200`, `stale: true` |
| ODS quota exhausted (`429` from ODS) | last-good if any, else `503 UPSTREAM_QUOTA` with `Retry-After` until the reset (`x-ratelimit-reset`, 00:00 UTC); no further ODS request until then |
| ODS quota below 20 % (`x-ratelimit-remaining`) | as usual; the snapshot (and file-URL) TTLs double |
| Otherwise | `502` (client shows the scheduled time) |

---

## 7. Stations

Static station data, fetched by the client on READY for every station of the chosen itinerary and stored with the active journey, so it is available underground without signal.

### 7.1 `GET /v1/stations/:stationId/exits`

| Param | In | Format | Validation |
|---|---|---|---|
| `stationId` | path | `StationId`, URL-encoded (`TMB%3A6660216`) | `^(TMB:\d{1,10}\|FGC:[A-Z]{2})$`; unknown → `404 NOT_FOUND` |

`200` → `ApiEnvelope<StationExit[]>` sorted by `name` (Catalan collation). `source: tmb-transit | osm-exits`. `sourceUpdatedAt` = the newest Transit `DATA` date of the accesses (fallback: the station index's TMB data date), or the OSM data date of the extract (`meta.osmBase`, else its build date) for FGC. FGC stations are answered from the bundled extract with no upstream call (`X-Cache: BYPASS`); a station OSM has no entrance for answers `data: []`.

**Example** — `GET /v1/stations/TMB%3A6660216/exits` (Sagrada Família). Shape as served; the real answer (4 accesses, recorded 2026-12-04) is in `tests/fixtures/expected/stations/TMB-6660216.exits.json`, e.g. `TMB:6660216:21601` "Mallorca - Marina" (`mixed`: lift + stairs, `accessible: true`).

```json
{
  "data": [
    { "id": "TMB:6660216:1", "stationId": "TMB:6660216", "name": "Marina", "location": { "lat": 41.40335, "lon": 2.17518 }, "kind": "stairs", "accessible": false, "source": "TMB" },
    { "id": "TMB:6660216:2", "stationId": "TMB:6660216", "name": "Provença", "location": { "lat": 41.4042, "lon": 2.1741 }, "kind": "elevator", "accessible": true, "source": "TMB" },
    { "id": "TMB:6660216:3", "stationId": "TMB:6660216", "name": "Sardenya", "location": { "lat": 41.40442, "lon": 2.1733 }, "kind": "mixed", "accessible": false, "source": "TMB" }
  ],
  "source": "tmb-transit",
  "fetchedAt": 1796300000000,
  "sourceUpdatedAt": 1796256000000
}
```

The S10 copy for exit 2 is "Salida: Provença (ascensor)" / "Exit via: Provença (lift)".

**TMB upstream** (paths and fields **Verified** 2026-12-04, <https://developer.tmb.cat/api-docs/v1/transit>):

1. `GET https://api.tmb.cat/v1/transit/estacions/{codi_grup_estacio}/accessos` → GeoJSON FeatureCollection, one feature per access.
2. For each access: `GET …/estacions/{codi_grup_estacio}/accessos/{codi_acces}/fisics` → physical accesses (lift, stairs, escalator). Bounded N+1 (stations have about 2–10 accesses), cached 7 d.

| TMB data | `StationExit` field | Status |
|---|---|---|
| `CODI_ACCES` | `id` = `TMB:<grup>:<codi_acces>` | **Verified** |
| `NOM_ACCES` (equals the planner's `EXIT_STATION` step name) | `name` | **Verified** |
| feature `geometry.coordinates [lon, lat]` (EPSG:4326 by default, **Verified**) | `location` | |
| `fisics` `NOM_TIPUS_ACCES` (`Ascensor` → elevator, `… mecànica` → escalator, `Escala …` such as `Escala d'obra` → stairs) | `kind`: one distinct type → that type; several → `mixed`; none known → `elevator` if `NUM_ASCENSORS > 0`, else `mixed` | **Verified** names |
| `NOM_TIPUS_ACCESSIBILITAT` = `Accessible` | `accessible` | **Verified** |
| `DATA` (`2026-12-03Z`) | envelope `sourceUpdatedAt` | **Verified** |
| — | `source: 'TMB'` | |

The TMB static GTFS entrances (`stops.txt` `location_type=2`) are a second TMB source to evaluate at Open check 2 ([data-sources](./data-sources.md)).

**OSM upstream** (FGC stations): `server/data/osm-exits.json`, built once at build time by `scripts/data/build-osm-exits.ts` with **one Overpass query** (railway entrances and lifts within 200 m of every FGC station, plus the `entrance=*` nodes of station buildings; ADR-005 bans Overpass only at runtime), matched to the nearest FGC station within 200 m, and also to every other FGC station within 100 m and at most 40 m farther (interchange complexes share their accesses: Pl. Molina L7 and Sant Gervasi L6), and bundled with the Worker (`server/providers/fgc-exits.ts`, [data-sources](./data-sources.md#osm-subway-entrance-extract-fgc-exits)). Coverage of the 2026-12-05 build: 22 of the 24 stations of L6/L7/L8/L12 (92 %), 47 of all 100 FGC stations.

| OSM tag | `StationExit` field |
|---|---|
| node id | `id` = `OSM:node/<id>` |
| `name` (unless it only repeats the station name), else `ref`, else `addr:street`, else compass point from the station (`N`, `NE`, …); a name repeated within a station gets each door's compass point from the group's mean position (`Gal·la Placídia E` / `Gal·la Placídia W`), else from the station, else a letter (`X A`); repeated compass names take the 16-wind point (`NNW` / `WNW`). Never a number (it would read as a street number) | `name` (the HUD renders "Sal por: NE (escalera)" / "Exit via: NE (stairs)") |
| `elevator=yes`, `highway=elevator` on the node, or a street-level `highway=elevator` node (not `indoor=yes` / `location=underground`, not itself an entrance) within 20 m of an entrance not tagged `wheelchair=no` | `kind: 'elevator'`, `accessible: true` unless `wheelchair=no` |
| `conveying=*` | `kind: 'escalator'` |
| otherwise | `kind: 'stairs'` (Assumption: most untagged entrances are stairs) |
| `wheelchair=yes` / `no` / `limited` (no lift) | `accessible` omitted / `false` / `false`. `accessible: true` means a lift (`StationExit.accessible`, the HUD `(ascensor / lift)` label); OSM `wheelchair=yes` alone is step-free (ramp, level access), not a lift, so it is not claimed |
| `operator` / `network` naming TMB and not FGC | skipped (an interchange's metro entrance) |
| — | `source: 'OSM'`; envelope `source: 'osm-exits'` (credit "© OpenStreetMap contributors", ODbL, §2.13) |

| Situation | Response |
|---|---|
| TMB ok | `200`, `source: tmb-transit` |
| TMB station, TMB fails | last-good (30 d, `stale: true`, `X-Cache: STALE`); else `502`. (The OSM fallback for TMB stations of the design is not implemented: the extract covers FGC stations only.) |
| FGC station | OSM extract → `200`, `source: osm-exits`, `X-Cache: BYPASS` (may be `data: []`) |
| Station known but no exits anywhere | `200`, `data: []`; negative cache 1 h. The HUD shows "Sal hacia <street>" / "Exit towards <street>" |

### 7.2 `GET /v1/stations/:stationId/transfers`

| Param | In | Format | Validation |
|---|---|---|---|
| `stationId` | path | `StationId`, URL-encoded | as for `/exits` |

`200` → `ApiEnvelope<TransferInfo[]>`, one entry per ordered pair (`fromLine`, `toLine`) at that station, including changes to another operator's station nearby. The client picks the pair it needs. `source: tmb-transit | curated | merged`.

**Example** — `GET /v1/stations/TMB%3A6660328/transfers` (Diagonal, L3/L5; street link to FGC Provença). Times, distances and hints are illustrative.

```json
{
  "data": [
    {
      "stationId": "TMB:6660328", "fromLine": "L5", "toLine": "L3", "toStationId": "TMB:6660328",
      "minTransferS": 180, "source": "TMB"
    },
    {
      "stationId": "TMB:6660328", "fromLine": "L3", "toLine": "L5", "toStationId": "TMB:6660328",
      "minTransferS": 180, "source": "TMB"
    },
    {
      "stationId": "TMB:6660328", "fromLine": "L5", "toLine": "L6", "toStationId": "FGC:PR",
      "minTransferS": 420, "walkDistanceM": 250,
      "hint": { "es": "Sigue las indicaciones a FGC Provença", "en": "Follow the signs to FGC Provença" },
      "source": "curated"
    }
  ],
  "source": "merged",
  "fetchedAt": 1796300000000
}
```

S9 then shows "Cambia a L3 → Trinitat Nova" / "Change to L3 → Trinitat Nova" (line and headsign from the next leg) plus the `hint`, if any.

**Upstream:**

- TMB: `GET https://api.tmb.cat/v1/transit/linies/metro/{codi_linia}/estacions/{codi_estacio}/corresp` for each TMB line at the station (codes from the station index) (**Verified**). Rows list connecting lines (`NOM_OPERADOR`, `NOM_LINIA`, `CODI_ELEMENT_CORRESP`), not walking times: the Worker keeps the `Metro` rows on v1 TMB lines (`source: 'TMB'`, `minTransferS` 180) and caches only these rows; curated rows and defaults are merged per request.
- Curated table `server/data/transfers.json` (Addition): TMB ↔ FGC interchanges and known long corridors, with `minTransferS`, `walkDistanceM` and ES/EN `hint`. Candidates: Catalunya (L1/L3 ↔ FGC L6/L7), Espanya (L1/L3 ↔ FGC L8), Diagonal ↔ Provença (L3/L5 ↔ FGC L6/L7), Passeig de Gràcia (L2/L4 ↔ L3), Sants Estació (L3 ↔ L5), La Sagrera (L1/L5/L9N/L10N). Values are filled from site visits or TMB pathways data (Assumption).
- Defaults when nothing is known: `minTransferS: 180`, `source: 'default'`.

| Situation | Response |
|---|---|
| TMB ok | `200` (merged with curated rows) |
| TMB fails | curated rows + defaults, `200`; or last-good (30 d, `stale: true`) if it has TMB rows |
| FGC station | curated rows only |
| Unknown station | `404 NOT_FOUND` |

---

## 8. Alerts, POIs and health

### 8.1 `GET /v1/alerts`

| Param | Required | Format | Validation | Default |
|---|---|---|---|---|
| `lines` | no | comma-separated line names | ≤ 10 entries, each `^L\d{1,2}[NS]?$`; `L9` / `L10` match both branches; names outside `V1_LINES` ignored | all v1 lines |
| `lang` | no | `es` \| `en` | | `es` |

`200` → `ApiEnvelope<ServiceAlert[]>`, alerts active now or starting within the next 24 h, `severe` first, then by `activeFrom`. `source: merged` (each alert has its own `source`).

**Example** — `GET /v1/alerts?lines=L1,L6&lang=es`. The alert is invented for illustration.

```json
{
  "data": [
    {
      "id": "fgc-gtfsrt:4711",
      "lines": ["L6"],
      "header": "L6: frecuencias modificadas por obras en Sarrià",
      "description": "Hasta el domingo 6 de diciembre, la L6 circula con frecuencias modificadas por obras en la estación de Sarrià.",
      "activeFrom": 1796367600000,
      "activeTo": 1796594400000,
      "severity": "warning",
      "source": "fgc-gtfsrt"
    }
  ],
  "source": "merged",
  "fetchedAt": 1796387380000
}
```

**Upstreams:**

- FGC: ODS dataset `alerts-gtfs_realtime`, same resolve/sanitize/decode pipeline as trip updates, 5 min snapshot ([§6.2](#62-get-v1realtimefgcstopid-fgc-gtfs-rt)).
- ATM / T-mobilitat: the JSON variant `GET https://t-mobilitat.cat/opendata/alerts/json/user/token/open` (same GTFS-RT fields, enum **names** instead of numbers; the protobuf one is `…/alerts/user/token/open`), 60 s. TMB metro alerts are in it (Open check 4, **Verified** 2026-12-04 / 2026-12-05).

| GTFS-RT `Alert` field (spec) | `ServiceAlert` field |
|---|---|
| `entity.id` | `id` = `<source>:<id>` |
| `informed_entity[].route_id` (+ `agency_id`, `stop_id`) | `lines` per feed (below). Alerts with no v1 line are dropped |
| `header_text` / `description_text` (`TranslatedString`) | `header` / `description`: language order [§2.9](#29-language); HTML stripped, whitespace collapsed |
| `active_period[]` `{ start, end }` (seconds) | `activeFrom` / `activeTo` (`× 1000`, `null` when absent); the current or next period is used |
| `severity_level` `SEVERE` / `WARNING` / `INFO` if present; else `effect` `NO_SERVICE` → `severe`, `REDUCED_SERVICE` · `SIGNIFICANT_DELAYS` · `DETOUR` · `MODIFIED_SERVICE` → `warning`, others → `info` | `severity` |
| `url` | `url` |

| Situation | Response |
|---|---|
| Both feeds ok | `200`, `source: merged` |
| One feed fails | `200` with the other feed's alerts plus the failed feed's last-good alerts (30 min); `stale: true` if any last-good alerts were used |
| Both fail, nothing cached | `502` (the HUD shows no banner; alerts are advisory) |

**Lines per feed** (implemented in slice 10, `server/providers/{atm-alerts,fgc-alerts}.ts`):

| Feed | Selector | Line |
|---|---|---|
| ATM | `route_id` `TMB_1.<CODI_LINIA>.<n>` | The v1 line with that TMB line code: `1`–`5` → L1–L5, `11` → L11, `91` → L9S, `94` → L9N, `101` → L10S, `104` → L10N (Transit `linies/metro` codes, as in `server/data/stations.json`); a bare `9` / `10` → both branches. Bus (`TMB_2.*`), tram (`TBX_*`, `TBS_*`), Rodalies (`ROD_*`), AMB and the funicular are dropped |
| ATM | `stop_id` `TMB_1.<CODI_ESTACIO>` only (no metro route named) | The line of that line-station code (station index) |
| FGC | `route_id` | `fgc-patterns.json` `routeIdToLine` (FGC route_id = line name), kept for L6, L7, L8, L12 |
| FGC | `stop_id` only | The lines of that station only when **every** line serving it is a v1 line (Pàdua, El Putxet, Pl. Molina, Av. Tibidabo → L7; Reina Elisenda → L12); at a station shared with S/R lines (Pl. Espanya, Sarrià…) the stop cannot say which line is meant: dropped |
| FGC | `agency_id` only | Every FGC v1 line |

Text language: `lang` → `ca` (ATM writes `cat`) → `es` → first. Unsafe `url`s (not http/https) are dropped.

**Cache tiers** (§2.10): the answer per (sorted lines, `lang`) 60 s (30 s when `stale`); the ATM feed, language-neutral, 60 s with a 30 min last-good copy and the 30 s error marker; the FGC alerts snapshot 5 min (quota-guarded, central, as trip updates) with a 30 min last-good copy. A request only calls the feeds its lines need (`lines=L6` never calls ATM). `lines` with a malformed entry or more than 10 entries and `lang` other than `es`/`en` → `400 BAD_REQUEST` (the client therefore leaves `lines` out when it wants every v1 line, e.g. S1's 14-line status poll, or more than 10 lines, and keeps only the alerts on the lines it asked; it always sends `lang`, the HUD language); v1-unknown names (`L99`) are ignored, and with none left the answer is `[]`. Rate limit: the default 60/min bucket. `fetchedAt` is the oldest of the feeds used, `sourceUpdatedAt` the oldest feed header time.

**Recorded 2026-12-05** (`tests/fixtures/{atm,fgc/gtfs-rt}/alerts-sample.*`): ATM 123 entities, one TMB metro alert (`TMB_1.1.1`, `TMB_1.5.1`, stops `TMB_1.517`, `TMB_1.120`: "Enlace cerrado", `OTHER_EFFECT` → `info`); FGC 45 entities, all per-train `OBSERVATIONS_*` notes with a `stop_id` only on Llobregat–Anoia stations, none on a v1 line. Live smoke (`wrangler dev`, 2026-12-05): `200`, `source: merged`, 1 alert, MISS then HIT.

### 8.2 `GET /v1/geocode/poi`

POI search (stations, landmarks, shops) to complement the ICGC geocoder that the WebView calls directly. The client merges both lists and dedupes within ~50 m ([architecture §4](./architecture.md#4-provider-interfaces)).

| Param | Required | Format | Validation |
|---|---|---|---|
| `q` | yes | free text | trimmed length 2–100 |
| `lat`, `lon` | no (both or neither) | decimal degrees | bbox; the client sends them rounded to 0.01° |

`200` → `ApiEnvelope<Place[]>`, ≤ 10 places, Photon's relevance order. `source: photon`.

**Example** — `GET /v1/geocode/poi?q=sagrada%20familia&lat=41.39&lon=2.17`. OSM ids are placeholders.

```json
{
  "data": [
    {
      "id": "photon:W123456789",
      "name": "Basílica de la Sagrada Família",
      "label": "Basílica de la Sagrada Família, Barcelona",
      "location": { "lat": 41.40363, "lon": 2.17436 },
      "municipality": "Barcelona",
      "kind": "poi",
      "category": "amenity=place_of_worship",
      "source": "photon",
      "distanceM": 1559
    },
    {
      "id": "photon:N987654321",
      "name": "Sagrada Família",
      "label": "Sagrada Família, Barcelona",
      "location": { "lat": 41.40398, "lon": 2.17511 },
      "municipality": "Barcelona",
      "kind": "station",
      "category": "railway=station",
      "source": "photon",
      "distanceM": 1612
    }
  ],
  "source": "photon",
  "fetchedAt": 1796380000000
}
```

**Upstream:** `GET https://photon.komoot.io/api?q=<q>&lang=default&bbox=0.15,40.5,3.35,42.9&limit=15[&lat=&lon=]` (`lang=default` and `bbox` **Verified**; `limit`, `lat`, `lon` from the Photon README, Assumption).

| Photon GeoJSON | `Place` field |
|---|---|
| `properties.osm_type` + `osm_id` | `id` = `photon:<osm_type><osm_id>` |
| `properties.name`, else `street` + `housenumber` | `name` |
| `name` + `city` | `label` |
| `geometry.coordinates [lon, lat]` | `location` |
| `properties.city` | `municipality` |
| `osm_key`/`osm_value` (`railway=station`, `railway=subway_entrance`, `public_transport=station` → `station`; no name but a house number → `address`; else `poi`) | `kind` |
| `osm_key=osm_value` | `category` |
| distance from `lat`/`lon` | `distanceM` |

Filters: drop `railway=construction` (**Verified** to appear), `railway=proposed|abandoned|disused|razed`, anything outside the bbox, and duplicates with the same name within 50 m. **Implemented (slice 8, `shared/photon.ts`):** also dropped as non-destinations, seen in the recorded answer (`tests/fixtures/photon/search-sagrada-familia.json`, 2026-12-05): `emergency=*` (defibrillators), `railway=stop|platform` and `public_transport=platform|stop_position` (the stop nodes around a station); a same-name twin within 50 m keeps the list position of the first and the better kind (`station` > `poi` > `address`), so a metro station is listed once, as a station. `railway=halt` also maps to `station`. Photon properties other than `osm_key`/`osm_value` are from its documentation; `name`, `street`, `housenumber`, `city`, `osm_type`, `osm_id` are present in the recorded answer.

| Situation | Response |
|---|---|
| Photon ok | `200` (`data: []` allowed; negative cache 24 h) |
| Photon fails, last-good (7 d) | `200`, `stale: true` |
| Photon times out (4 s) | `504 UPSTREAM_TIMEOUT` (or the last-good copy) |
| The 1 req/s slot is more than 1 s away | `503 UPSTREAM_QUOTA`, `retryAfterS: 2`, no 30 s error marker (a local throttle, [§2.11](#211-rate-limiting)) |
| Otherwise | `502` (the phone still shows ICGC results) |

Validation errors are `400 BAD_REQUEST` with `param` (`q` outside 2–100 characters after trimming; only one of `lat` / `lon`; not a number) or `400 OUT_OF_AREA` (bias outside the bbox). The slot wait is capped at 1 s so wait + the 4 s Photon timeout stays under the client's 6 s.

Client side (`src/data/worker-client.ts` `poi.search`, slice 8): the bias is rounded to 0.01° and **left out when it lies outside the bbox** (an unbiased search still answers, instead of a 400 that would hide the Photon results); the POI search is **never retried** (the §2.12 retry of a 5xx / network error does not apply: a 503 throttle or 504 timeout fails at once and the next keystroke searches again). The phone shows ICGC's results as soon as they arrive and merges Photon's when they do (`src/data/geocode.ts`).

### 8.3 `GET /v1/health` (Addition)

No parameters, no upstream calls, not cached. Lets the phone Settings screen and the dev QR flow tell "no network" apart from "Worker down or misconfigured".

```json
{ "data": { "ok": true, "api": "v1", "build": "0.1.0" }, "source": "worker", "fetchedAt": 1796387400000 }
```

---

## 9. Station identifier mapping

> **Verified 2026-12-04 (Open checks 1–2).** Transit `CODI_GRUP_ESTACIO` values are the 7-digit numbers of the TMB GTFS parent stations (`6660216` Sagrada Família), so `TMB:<codi_grup_estacio>` holds. Planner `stopCode` = line-station `CODI_ESTACIO` = iMetro code. FGC parents are the 2-letter GTFS `parent_station` ids.

**Bundled data** (rebuilt by scripts, compact JSON, built date in `meta` → `sourceUpdatedAt`):

| File | Built by | Content |
|---|---|---|
| `server/data/stations.json` | `npm run data:tmb` (TMB Transit `linies/metro` + `linies/metro/{l}/estacions`) and `npm run data:fgc` (FGC static GTFS) | `{ meta, byStationId, byTmbCode, byFgcStop }`: per station `{ name, location, agency, lines, tmb?: [{ line, lineCode, code }], stops? }`; `byTmbCode` maps `CODI_ESTACIO` → `TMB:<grup>`; `byFgcStop` maps platform and parent `stop_id` → `FGC:<parent>`. 138 TMB + 100 FGC stations on 2026-12-04 |
| `server/data/fgc-patterns.json` | `npm run data:fgc` | `{ meta, routeIdToLine, patterns: [{ line, routeId, dir, stops (parent ids, in order), trips }] }` for **every** FGC line, S/R lines included (slice 4 infers the line of GTFS-RT trips from stop sequences) |
| `server/data/transfers.json` | hand-curated | `{ meta, inStation: [{ stationId, lines, minTransferS }], links: [{ a, b, minTransferS, walkDistanceM, hintAtoB, hintBtoA }] }`, expanded to `TransferInfo` rows (`source: 'curated'`) |

**Our scheme:**

- One `StationId` per operator station: `TMB:<codi_grup_estacio>` (all TMB lines at that station) or `FGC:<parent stop_id>` (all FGC platforms at that station).
- Interchanges between operators are **two** stations linked by `TransferInfo` (Catalunya, Espanya, Diagonal ↔ Provença).
- Per-line real-time keys stay separate: TMB `codi_estacio`, FGC platform `stop_id`.
- The Worker bundles a station index (`server/data/stations.json`, built from TMB Transit `estacions` + `linies/metro/{l}/estacions`, and FGC GTFS `stops.txt`) that maps every upstream id below to `{ stationId, realtimeId, name, location, lines }`.

| Source system | Identifier | Level | Example (**Observed** unless noted) | Maps to | Status |
|---|---|---|---|---|---|
| TMB Transit API | `codi_grup_estacio` | Station (all TMB lines) | `6660216` Sagrada Família, `6660319` Sants Estació | `StationId` `TMB:<codi_grup_estacio>` | **Verified** 2026-12-04 |
| TMB Transit API / iMetro | `codi_estacio` | One line at one station | `523` Sagrada Família L5; `216` Sagrada Família L2 | `realtimeId`; station via index | iMetro use **Verified**; values match GTFS (below) |
| TMB Transit API | `codi_acces` | One access | `21601` (Mallorca - Marina) | `StationExit.id` `TMB:<grup>:<acces>` | **Verified** 2026-12-04 |
| TMB GTFS `stops.txt` `stop_id` | `1.<codi_estacio>` | Line platform | `1.523`, `1.216`, `1.518` | `codi_estacio` = text after `1.` | Inferred from two matches: iMetro doc example codes `122,321` = GTFS `1.122` Espanya L1, `1.321` Espanya L3 |
| TMB GTFS `parent_station` | `P.<7 digits>` | Station (all TMB lines) | `P.6660216` (parent of `1.216` **and** `1.523`); `P.6660319` (`1.319` L3 and `1.518` L5, Sants Estació); `P.6660328` (`1.521` Diagonal L5) | `TMB:6660216` (the digits equal `codi_grup_estacio`) | **Verified** 2026-12-04 |
| TMB Planner (OTP) `stopId` / `stopCode` | `<feedId>:<gtfs stop_id>` | Line platform | TMB `3:1.326` + `stopCode` `326`; FGC `2:GR1` (no `stopCode`) | strip up to the first `:` → GTFS id → as above; TMB uses `stopCode` | **Verified** 2026-12-04 |
| Transitous `stopId` / `parentId` | `<feed>_<gtfs id>` | Platform / station | `es-Transporte-metropolitano-de-Barcelona-(Bus-y-Metro)_1.523`, parent `…_P.6660216` | strip up to the **last** `_` → GTFS id | **Observed** 2026-12-04; feed prefixes may change |
| FGC GTFS `stop_id` (platform) | 2 letters + digit | Platform | `PR1` (Provença), `PC1`–`PC4` (Barcelona - Plaça Catalunya) | `realtimeId`; `Arrival.platform` | **Observed** via Transitous |
| FGC GTFS `parent_station` | 2 letters | Station | `PR`, `PC` | `StationId` `FGC:PR`, `FGC:PC` | **Observed** via Transitous |
| FGC GTFS-RT `stop_id` | same as GTFS | Platform | `BT1`, `PN2` (style) | match key in [§6.2](#62-get-v1realtimefgcstopid-fgc-gtfs-rt) | **Unverified** (looks like FGC codes) |
| Transitous FGC `stopId` | `es-Ferrocarriles-de-la-Generalitat-de-Cataluña_<id>` | Platform / station | `…_PR1`, parent `…_PR` | strip up to the last `_` | **Observed** |
| OSM `railway=subway_entrance` / `train_station_entrance`, station-building `entrance=*` | node id | Entrance | — | `StationExit.id` `OSM:node/<id>`; station by nearest match ≤ 200 m (`server/data/osm-exits.json`) | Implemented (slice 6) |

Matching fallback when an id cannot be mapped (e.g. a new station): match by normalized name (lower case, accents and `Barcelona - ` prefix removed) **and** distance ≤ 150 m. Unmatched → `stationId` omitted and the event logged.

---

## 10. Additions and assumptions

**Fields and endpoints added beyond the shared brief** (all optional or derivable, so they can be removed before implementation without breaking anything):

| Addition | Where | Why |
|---|---|---|
| `/v1` path prefix | all routes | Versioning ([§2.1](#21-base-url-and-versioning)) |
| `GET /v1/health` | [§8.3](#83-get-v1health-addition) | Tell "no network" from "Worker down" |
| `sourceUpdatedAt` | `ApiEnvelope` | TMB/ATM terms require the date of last update |
| `param`, `retryAfterS` | `ApiError.error` | Validation feedback; `Retry-After` readable without CORS exposure |
| `distanceM` | `Leg` | Walk time and progress without decoding |
| `planner` | `Itinerary` | Attribution and fallback diagnostics |
| `track` | `StopRef` | Platform label on S7 |
| `realtimeId` | `StopRef` | Key for `/realtime/*` (TMB `codi_estacio`, FGC `stop_id`) |
| `geometryIndex` | `Maneuver` | Progress snapping without nearest-vertex searches |
| `stationId` | `StationExit` | Exits are embedded in legs and stored in the journey |
| `source`, `url` | `ServiceAlert` | Per-item attribution in a merged list |
| `lang` | `/walk`, `/alerts` | Upstream text language |
| `TransferInfo` shape | [§3](#3-types-sharedtypests) | The brief named the type without fields |
| `shared/polyline.ts` | planned layout | One encoder for client and Worker |
| `server/data/{stations,fgc-patterns,transfers,osm-exits}.json` | Worker | Station index, FGC stop-sequence patterns, curated transfers, FGC exits from OSM (ODbL); see [§9](#9-station-identifier-mapping) |
| `BUILD` Worker var | `/v1/health` `data.build` | Which Worker build answers: `dev` locally; `<app.json version>+<git short SHA>` (`.dirty` suffix with uncommitted changes) when deployed with `npm run deploy:worker` |

**Main assumptions** (each is also marked inline):

- ~~TMB Planner fields, epoch-ms times, precision-5 geometry, line short names~~ **Verified** 2026-12-04 (recorded fixtures).
- ~~TMB parent-station digits = `codi_grup_estacio`; `accessos` / `fisics` property names~~ **Verified** 2026-12-04.
- ~~FGC trip updates carry absolute arrival/departure times~~ **Verified** 2026-12-04. Headsign = last station of the matched static pattern; the line is inferred from the stop sequence (the feed has no `route_id`).
- FGC GTFS-RT lists every remaining stop of a trip up to its terminus (**Observed** 2026-12-04; end anchoring relies on it).
- ~~ATM alert `route_id` format and TMB metro coverage (Open check 4).~~ **Verified** 2026-12-05: `TMB_1.<CODI_LINIA>.<n>` (§8.1). The branch codes 91/94/101/104 follow Transit; no L9/L10 alert has been seen yet (**Assumption** that ATM uses the same codes).
- Valhalla maneuver type numbers beyond those observed.
- ~~Workers Cache API is effective on the `workers.dev` hostname.~~ **No** (Cloudflare docs, checked 2026-12-04): custom domain or `ROUTEX_CACHE` KV required; see §2.10.
- Phone clocks are accurate enough for countdowns without skew correction.

---

## 11. Open checks that can change this contract

Numbering as in [data-sources](./data-sources.md#open-checks).

| # | Check | What changes here if the answer differs |
|---|---|---|
| 1 | TMB Planner returns FGC legs? WALK legs carry OTP `steps`? Leg/geometry field names? | **Answered 2026-12-04:** FGC legs with `mode=SUBWAY,WALK` and OTP `steps`, so the §4.6 FGC merge (and its `TMB_PLANNER_HAS_FGC` switch) was never implemented; [§4.4](#44-upstream-tmb-planner) mapping as recorded |
| 2 | `accessos` / `fisics` contents; can they be matched to planner station ids? | **Answered 2026-12-04:** matched by station code + access name ([§9](#9-station-identifier-mapping), [§7.1](#71-get-v1stationsstationidexits)) |
| 3 | Which lines iMetro covers (L9/L10) | **Answered 2026-12-04:** no L9/L10 trains, so those lines use the itinerary schedule ([§6.1](#61-get-v1realtimemetrostationcode-tmb-imetro)); a scheduled-times source may come later |
| 4 | TMB metro alerts in the ATM GTFS-RT feed? | `/alerts` coverage for TMB lines; maybe another source. **Yes** (2026-12-04 / 05): implemented in slice 10 (§8.1) |
| 5 | FGC GTFS-RT line coverage; PHP prefix persists? | FGC sanitizer kept or removed; lines without RT fall back to the itinerary schedule. **2026-12-04:** both FGC networks, no `route_id` (§6.2 inference: stop sequence + trip-id key, 100 % of L-line trips attributed in three snapshots); prefix seen at 13:33, absent at ~20:50, 21:04, 21:10, 22:05: sanitizer kept |
| 6, 7 | Location while locked; `AppLocation.heading` | No contract change (client only); hardware checks in [beta-checklist.md](./beta-checklist.md) |
