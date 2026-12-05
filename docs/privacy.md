# Routex – Privacy policy

**Status:** v1.0 (Routex 0.1.0), final text for the first submission — 2026-12-05

> **Before publishing (maintainer):** this text matches the v1 code (checked against it on 2026-12-05; see the maintainer notes at the end, which are not part of the published policy). It is not legal advice. Fill in every placeholder marked **`[TO FILL: …]`** (developer name and city, contact email, the deployed Worker origin, the Cloudflare log retention), publish the policy at a public URL together with a Spanish translation, and link that URL in the Even Hub listing. [beta-checklist.md](./beta-checklist.md) step 1 lists the placeholders.

---

**Routex privacy policy**

Last updated: 2026-12-05

Routex is a navigation app for Even Realities G2 smart glasses. It helps you walk and travel by metro in Catalunya. This policy explains what data Routex uses, why, where it goes, and how long it is kept.

Routex is a navigation aid, not an emergency service. Do not rely on it for emergency routing.

## 1. Who we are

Routex is developed by **[TO FILL: developer name]**, [TO FILL: city, country]. Contact: **[TO FILL: contact email]**.

## 2. Summary

- Routex uses your **precise location** only while the app is open or navigating, to plan routes and guide you.
- Your **saved places, recent destinations and settings stay on your phone**. We do not have a copy.
- To plan a route or show live train times, Routex sends **only the coordinates or search text that request needs** to the services listed below.
- **No accounts, no analytics, no advertising, no tracking.** These are design commitments.
- We do not sell or share your data for marketing.

## 3. What data Routex uses and why

| Data | When | Why | Where it is kept |
|---|---|---|---|
| Precise location (latitude, longitude, accuracy, speed, heading) | While Routex is open on the glasses or a route is active. Not collected after you close the app | Show where you are, plan routes from your position, give turn-by-turn directions, detect when you leave the route, warn you when your station or stop is near, rank search results near you | In memory on your phone; the active journey is saved on your phone (see "Active journey") |
| Search text | When you type a destination on your phone | Find addresses, places and points of interest | Not stored by Routex after the search, except a chosen result saved to your recent destinations |
| Saved places (Home, Work, up to 8 favourites) | When you save them | Pick a destination from the glasses | Only on your phone (app storage) |
| Recent destinations (last 10) | When you start a route | Pick a recent destination quickly | Only on your phone |
| Active journey (chosen route, progress, time started, your last known position) | During a route | Resume your trip if the phone closes the app in the background | Only on your phone; deleted when you arrive or end the route, and discarded when it was last updated more than 4 hours ago or the trip is over |
| Settings (language, lift preference, phone compass on/off) | When you change them | Remember your choices | Only on your phone |
| Phone compass direction (optional) | Only if you turn it on in the app | Point the direction arrow when you are walking slowly or standing still | Used on your phone only; never sent anywhere |
| Map tiles (street lines of the areas around your walking route) | While a map is shown, and once when a route starts (the walking parts) | Draw the small map and overview | Kept on your phone (up to 200 tiles, about 2 MB, each for up to 7 days) to save data; nothing about you is stored with them |
| Silent audio and a page lock (Web Locks) | Only while a journey is active | Keep Routex running when the phone is locked, so guidance and alerts continue | Nothing is recorded or stored; Routex plays no sound and never uses the microphone |

Routex does **not** collect your name, email, phone number, contacts, photos, microphone audio or camera images, and does not ask you to create an account.

## 4. Where data is sent

Routex needs online services to plan routes and show live information. It sends the minimum needed for each request.

### 4.1 Through the Routex server

Most requests go through a small server we run on **Cloudflare Workers** (`[TO FILL: deployed Worker origin, e.g. https://api.example.com]`). It forwards the request to the transport and map services below, so those services see our server, not your phone's IP address. Some services need a key that must stay secret; the server keeps it.

| Service | Operator | What is sent | Purpose |
|---|---|---|---|
| TMB API (route planner, live metro times, station exits and transfers) | Transports Metropolitans de Barcelona | Start and end coordinates and travel time (planner); station code (live times, exits) | Metro routes, arrivals, exits |
| FGC open data | Ferrocarrils de la Generalitat de Catalunya | Nothing about you: the server downloads the full live-data feed | FGC metro live times and disruptions |
| ATM / T-mobilitat open data | Autoritat del Transport Metropolità | Nothing about you: the server downloads the full feed (your phone asks our server only for the line names of your route, e.g. `L3,L5`, and the language) | Service alerts |
| Transitous | Transitous community project | Start and end coordinates and travel time | Backup route planner |
| Valhalla and OSRM (FOSSGIS servers) | FOSSGIS e.V. | Start and end coordinates of a walking section | Walking directions |
| Photon | komoot | Search text and an approximate location (rounded to about 1 km) to rank nearby results | Points of interest (e.g. a museum or hospital) |

### 4.2 Directly from your phone

| Service | Operator | What is sent | Purpose |
|---|---|---|---|
| ICGC geocoder (`eines.icgc.cat`) | Institut Cartogràfic i Geològic de Catalunya | Search text and an approximate location (rounded to about 100 m) to rank nearby results | Address search |
| ICGC map tiles (`geoserveis.icgc.cat`) | Institut Cartogràfic i Geològic de Catalunya | Which map tiles are needed: squares of about 460 m around your position and your walking route (this reveals the area, not your exact position) | Map drawing |
| OpenFreeMap (`tiles.openfreemap.org`) | OpenFreeMap | Which map tiles are needed (larger squares, about 2 km), only when the ICGC tiles cannot be loaded | Map drawing (backup) |

When your phone contacts these services directly, they also receive your IP address and standard browser information, as with any website. Their own privacy policies apply.

### 4.3 Even Realities

Routex runs inside the Even Realities app, which provides your location to Routex and connects to your glasses. Even Realities processes data under its own privacy policy.

We never send your saved places, recent destinations or settings to any service. We never add an identifier that links requests to you.

## 5. How long data is kept

- **On your phone:** saved places, recents and settings stay until you delete them in the app or uninstall Routex. The active journey is deleted on arrival or when you end the route, and is discarded after 4 hours. Cached map tiles (street lines only) are replaced after 7 days, at most 200 are kept (the least recently used go first), and uninstalling Routex removes them.
- **On the Routex server:** the server keeps no user accounts, no profiles and no user identifiers. To reduce load on the public services, it caches responses for a short time, keyed by the request (for example a pair of coordinates). The cache is shared by all users and does not record who asked:

  | Response | Kept for |
  |---|---|
  | Live train times | 15 seconds (a backup copy up to 2 minutes) |
  | Route plans | 60 seconds |
  | Service alerts | 60 seconds (backup copy up to 30 minutes) |
  | Walking routes | 10 minutes (a backup copy, used only if the routing service fails, up to 24 hours) |
  | Place search results | 24 hours (backup copy up to 7 days) |
  | Station exits and transfers | 7 days (backup copy up to 30 days) |

  Backup copies are used only when a service is down.

- **Server logs:** Cloudflare, our hosting provider, may process technical request data (such as IP address and request details) to run and protect the service, under the Cloudflare privacy policy. Our request logs (Cloudflare Workers Logs) are used only to fix errors and are kept for [TO FILL: N] days. They record which kind of request was made (for example "plan" or "live times"), whether it succeeded, how long it took and whether it came from the cache. They never record your coordinates, your search text or the full request address. To limit abuse, the server counts requests per IP address in memory for 60 seconds; that count is never written to a log or stored.
- **Third-party services** listed in section 4 may keep request logs under their own policies.

## 6. Permissions Routex asks for

| Permission | Why |
|---|---|
| Location | To show where you are and guide you along the route. Used only while Routex is open or navigating. |
| Network | To plan routes, show live train times and alerts, search for places and load maps from the services listed in section 4. |

Routex does not use the microphone, camera, photo album or contacts. If you deny location access, you can still browse saved places, but turn-by-turn guidance will not work.

## 7. Your choices and rights

- Delete saved places and recent destinations at any time in the Routex phone screen. Uninstalling Routex removes all its data from your phone.
- End a route at any time to delete the active journey.
- Turn off location access for the Even Realities app in your phone settings.
- Because we hold no personal data on our server linked to you, there is normally nothing for us to access or delete. You can still contact us with any request about your data, including requests under the EU General Data Protection Regulation (GDPR). You can also complain to your data protection authority (in Spain, the Agencia Española de Protección de Datos, www.aepd.es).

## 8. Children

Routex is not directed at children under 14 and we do not knowingly collect data from them. Routex collects no account or identity data from anyone.

## 9. Security

Requests use encrypted connections (HTTPS). Secret service keys are kept on our server, never in the app. Data stored on your phone is protected by your phone's own security.

## 10. Changes to this policy

If we change how Routex handles data, we will update this policy and the "Last updated" date, and describe significant changes in the app's release notes. If a change requires a new permission, we will update this policy before releasing it.

## 11. Contact

Questions or requests: **[TO FILL: contact email]**.

---

## Maintainer notes (not part of the published policy)

Checked against the v1 code on 2026-12-05 (slice 11). Each item is what makes the text above true; re-check it when the code changes.

**Placeholders to fill before publishing:** developer name, city and country (§1); contact email (§1, §11); the deployed Worker origin (§4.1, the same origin as `app.json` and `.env.prod`); the Workers Logs retention `N` (§5: Cloudflare keeps Workers Logs 3 days on the Free plan and 7 days on Workers Paid; check your plan). Then publish the English and Spanish texts at a public URL and link it in the listing ([beta checklist](./beta-checklist.md)).

- [x] `app.json` declares only `location` and `network`; the whitelist is exactly the Worker origin, `https://eines.icgc.cat`, `https://geoserveis.icgc.cat`, `https://tiles.openfreemap.org` (the only hosts the client calls: `src/config.ts`, `src/data/geocode-icgc.ts`, `src/map/tiles.ts`). `scripts/check-app-json.ts` enforces the shape. Any new origin or permission → update sections 4 and 6 first.
- [x] No analytics, crash-reporting or ad SDKs in the phone UI or the HUD (`package.json` dependencies).
- [x] The Worker adds no user identifier, cookie or fingerprint to cache keys or upstream requests; cache keys contain only request parameters, hashed with SHA-256 (`server/lib/cache.ts`). Rate-limit counters (`server/lib/middleware.ts`) use `CF-Connecting-IP` only in memory, per 60 s window.
- [x] Worker logs do not record coordinates or query text: the Worker's own log line carries only the route template, provider status/latency, cache status and fixed notes (`server/lib/log.ts`), and `redact_query_string = true` (`wrangler.toml`) keeps the query string (with `from`/`to`) out of Cloudflare's invocation logs and traces. The retention `N` is a placeholder (above).
- [x] "Approximate location" is rounded on the device before it is sent: ICGC `focus.point` to 3 decimals (~100 m, `src/data/geocode-icgc.ts` `roundIcgcFocus`), the Worker / Photon bias to 0.01° (~1 km, `src/data/worker-client.ts` `poi`; the Worker re-rounds for its cache key). The phone gets only the 3-decimal bias from the glasses runtime (`runtime/phone-link.ts` `searchBias`). ICGC `invers` ("what is here", precise coordinates) is implemented but unused; if a screen starts using it, add it back to section 4.2. Nominatim is not used in v1 (removed from §4.1).
- [x] Location: the stream runs only in the journey states (WALK / EXITING at 1 s, AT_STATION at 1 s, underground at 5 s); otherwise single `getAppLocation` reads (Home's GPS line, planning); `stopAppLocationUpdates` on End route, 30 s after arrival and on `SYSTEM_EXIT` (`src/runtime/location-mode.ts`, `src/location/location.ts`). Logs never contain coordinates (`src/glasses/log.ts`).
- [x] The phone compass is opt-in (user tap; iOS motion permission requested in that tap; after a restart iOS needs that tap again, so Settings offers "Re-enable compass" instead of listening silently) and its readings never leave the device or reach the logs (`src/location/compass.ts`, `runtime/phone-link.ts`; the listener runs only while the setting is on).
- [x] The active journey (`routex.activeJourney` in `localStorage`, with the last accepted fix) is removed on arrival and End route and discarded when older than 4 h or invalid (`src/store/journey-store.ts`, `src/engine/resume.ts`). Other keys: `routex.places`, `routex.recents`, `routex.settings` (`src/store/storage.ts`).
- [x] Map tiles (`src/map/tiles.ts`): the requests carry only the tile path (z/x/y: a z16 tile is ~460 m wide, OpenFreeMap parents at z14 ~1.8 km), no identifier, no coordinates; prefetch asks ICGC for the tiles around the chosen route's walk legs once (never OpenFreeMap). The IndexedDB cache `routex-tiles` holds only the `transportation` layer, ≤ 200 tiles, 7 days each, LRU; logs never contain tile x/y or coordinates.
- [x] Keep-alive (`even-toolkit/keep-alive`: a silent WebAudio context and a Web Lock) runs only while a journey exists (`src/runtime/lifecycle.ts`); no microphone.
- [x] Dev-only features (mock GPS, fake clock, fixtures, gallery, dev panel) are excluded from production builds: `src/dev/*` is reached only through `if (import.meta.env.DEV) await import(...)` and `scripts/check-bundle.ts` fails the build if the dev sentinel reaches `dist/` ([testing](./testing.md)). Trace recording (testing §7.1) is not implemented.
- [ ] Spanish translation published alongside the English text; the listing links to the hosted policy URL (user, before submission).
- [x] Attributions (TMB, FGC, ATM, ICGC, OpenStreetMap, OpenFreeMap / OpenMapTiles, Transitous, FOSSGIS, Photon) live in the in-app Licences screen (`src/phone/licences-data.ts`), not in this policy.
