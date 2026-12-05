# Routex – Privacy policy (draft)

**Status:** Draft v0.1 — 2026-12-04

> **Draft — not legal advice; review before publishing.** This text describes the *planned* behaviour of Routex. Before submitting to Even Hub, check every statement against the shipped code and the services actually used, fill in the placeholders in `[brackets]`, and have it reviewed. A Spanish translation will be provided with the published version. Maintainer notes at the end are not part of the published policy.

---

**Routex privacy policy**

Last updated: 2026-12-04

Routex is a navigation app for Even Realities G2 smart glasses. It helps you walk and travel by metro in Catalunya. This policy explains what data Routex uses, why, where it goes, and how long it is kept.

Routex is a navigation aid, not an emergency service. Do not rely on it for emergency routing.

## 1. Who we are

Routex is developed by **[developer name]**, [city, country]. Contact: **[contact email]**.

## 2. Summary

- Routex uses your **precise location** only while the app is open or navigating, to plan routes and guide you.
- Your **saved places, recent destinations and settings stay on your phone**. We do not have a copy.
- To plan a route or show live train times, Routex sends **only the coordinates or search text that request needs** to the services listed below.
- **No accounts, no analytics, no advertising, no tracking.** These are design commitments.
- We do not sell or share your data for marketing.

## 3. What data Routex uses and why

| Data | When | Why | Where it is kept |
|---|---|---|---|
| Precise location (latitude, longitude, accuracy, speed, heading) | While Routex is open on the glasses or a route is active. Not collected after you close the app | Show where you are, plan routes from your position, give turn-by-turn directions, detect when you leave the route, warn you when your station or stop is near | In memory on your phone; the active journey is saved on your phone (see "Active journey") |
| Search text | When you type a destination on your phone | Find addresses, places and points of interest | Not stored by Routex after the search, except a chosen result saved to your recent destinations |
| Saved places (Home, Work, up to 8 favourites) | When you save them | Pick a destination from the glasses | Only on your phone (app storage) |
| Recent destinations (last 10) | When you start a route | Pick a recent destination quickly | Only on your phone |
| Active journey (chosen route, progress, time started, your last known position) | During a route | Resume your trip if the phone closes the app in the background | Only on your phone; deleted when you arrive or end the route, and discarded when it was last updated more than 4 hours ago or the trip is over |
| Settings (language, lift preference, phone compass on/off) | When you change them | Remember your choices | Only on your phone |
| Phone compass direction (optional) | Only if you turn it on in the app | Point the direction arrow when you are walking slowly or standing still | Used on your phone only; never sent anywhere |
| Map tiles (street lines of the areas around your walking route) | While a map is shown, and once when a route starts (the walking parts) | Draw the small map and overview | Kept on your phone (up to 200 tiles, about 2 MB, each for up to 7 days) to save data; nothing about you is stored with them |

Routex does **not** collect your name, email, phone number, contacts, photos, microphone audio or camera images, and does not ask you to create an account.

## 4. Where data is sent

Routex needs online services to plan routes and show live information. It sends the minimum needed for each request.

### 4.1 Through the Routex server

Most requests go through a small server we run on **Cloudflare Workers** (`[routex-api origin]`). It forwards the request to the transport and map services below, so those services see our server, not your phone's IP address. Some services need a key that must stay secret; the server keeps it.

| Service | Operator | What is sent | Purpose |
|---|---|---|---|
| TMB API (route planner, live metro times, station exits and transfers) | Transports Metropolitans de Barcelona | Start and end coordinates and travel time (planner); station code (live times, exits) | Metro routes, arrivals, exits |
| FGC open data | Ferrocarrils de la Generalitat de Catalunya | Nothing about you: the server downloads the full live-data feed | FGC metro live times and disruptions |
| ATM / T-mobilitat open data | Autoritat del Transport Metropolità | Nothing about you: the server downloads the full feed (your phone asks our server only for the line names of your route, e.g. `L3,L5`, and the language) | Service alerts |
| Transitous | Transitous community project | Start and end coordinates and travel time | Backup route planner |
| Valhalla and OSRM (FOSSGIS servers) | FOSSGIS e.V. | Start and end coordinates of a walking section | Walking directions |
| Photon | komoot | Search text and an approximate location (rounded to about 1 km) to rank nearby results | Points of interest (e.g. a museum or hospital) |
| Nominatim | OpenStreetMap Foundation | Search text (only when you submit a search and the other services find nothing) | Search fallback |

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

- **Server logs:** Cloudflare, our hosting provider, may process technical request data (such as IP address and request details) to run and protect the service, under the Cloudflare privacy policy. Any request logs we enable are used only to fix errors and are kept for a short period ([N] days). We configure them not to store your coordinates or search text.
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

Questions or requests: **[contact email]**.

---

## Maintainer notes (not part of the published policy)

Commitments the implementation must honour for the text above to be true:

- [ ] `app.json` declares only `location` and `network`; the whitelist is exactly the Worker origin, `https://eines.icgc.cat`, `https://geoserveis.icgc.cat`, `https://tiles.openfreemap.org`. Any new origin or permission → update sections 4 and 6 first.
- [ ] No analytics, crash-reporting or ad SDKs in the phone UI or the HUD.
- [ ] The Worker adds no user identifier, cookie or fingerprint to cache keys or upstream requests; cache keys contain only request parameters, hashed with SHA-256 (`server/lib/cache.ts`). Rate-limit counters use the IP only in memory for 60 s.
- [ ] Worker logs (`[observability] enabled = true` in `wrangler.toml`) do not record full coordinates or query text. Done in slice 3: the Worker's own log line carries only the route template, provider status/latency, cache status and fixed notes (`server/lib/log.ts`), and `redact_query_string = true` keeps the query string (with `from`/`to`) out of Cloudflare's invocation logs and traces. Still to do: fill in `[N]` days from the Cloudflare plan's actual log retention before publishing.
- [x] "Approximate location" is rounded on the device before it is sent (slice 8): ICGC `focus.point` to 3 decimals (~100 m, `src/data/geocode-icgc.ts` `roundIcgcFocus`), the Worker / Photon bias to 0.01° (~1 km, `src/data/worker-client.ts` `poi`; the Worker re-rounds for its cache key). The phone gets only the 3-decimal bias from the glasses runtime (`runtime/phone-link.ts` `searchBias`). ICGC `invers` ("what is here", precise coordinates) is implemented but unused; if a screen starts using it, add it back to section 4.2.
- [ ] Location updates start only on the glasses navigation flow and stop when the route ends or the app closes (`stopAppLocationUpdates`).
- [x] The phone compass is opt-in (user tap; iOS motion permission requested in that tap; after a restart iOS needs that tap again, so Settings offers "Re-enable compass" instead of listening silently) and its readings never leave the device or reach the logs (slice 8: `src/location/compass.ts`, `runtime/phone-link.ts`; the listener runs only while the setting is on).
- [ ] Active journey in `localStorage` is cleared on arrival / end route and ignored after 4 h.
- [x] Map tiles (slice 9, `src/map/tiles.ts`): the requests carry only the tile path (z/x/y: a z16 tile is ~460 m wide, OpenFreeMap parents at z14 ~1.8 km), no identifier, no coordinates; prefetch asks ICGC for the tiles around the chosen route's walk legs once (never OpenFreeMap). The IndexedDB cache `routex-tiles` holds only the `transportation` layer, ≤ 200 tiles, 7 days each, LRU; logs never contain tile x/y or coordinates (`minimap frame` / `overview frame` / `tiles` lines carry counts and reasons only).
- [ ] Dev-only features (mock GPS, trace recording, fixture mode) are excluded from production builds (see [testing](./testing.md)).
- [ ] Spanish translation published alongside the English text; the listing links to the hosted policy URL.
- [ ] Attributions (TMB, FGC, ATM, ICGC, OpenStreetMap, OpenMapTiles, Transitous, FOSSGIS) live in the in-app Licences screen, not in this policy.
