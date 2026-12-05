# Routex – Beta checklist (v0.1.0)

**Status:** v1 (2026-12-05). Everything up to here was validated in the Even Hub simulator 0.9.5 with mocked data and a mocked GPS ([testing](./testing.md)). This checklist is the part only you can do: deploy the Worker, package and upload the app, and run the checks that need real glasses, a real phone and real GPS.

Work through Part A once, then Part B with a beta build on one iOS and one Android phone. Record every result in the [results log](#results-log) at the end of this file (date, phone + OS, Even app version, result, notes), and copy the answers to open checks 6 and 7 into [data-sources](./data-sources.md#open-checks) and [decisions](./decisions.md#open-check-status).

Never print, paste or commit `.dev.vars`, `.env.prod` or a TMB key.

---

## Part A — Deploy, package, upload

### A1. Privacy policy

1. Fill the `[TO FILL: …]` placeholders in [privacy.md](./privacy.md): developer name, city and country (§1); contact email (§1, §11); the Worker origin (§4.1, the one you choose in A2); the Workers Logs retention in days (§5: 3 on the Cloudflare Free plan, 7 on Workers Paid).
2. Translate it into Spanish and publish both at a public URL. You need that URL for the listing.

### A2. Deploy the Worker

1. `npx wrangler login` (interactive, once).
2. Choose the origin:
   - **Recommended: a custom domain.** Add a route to `wrangler.toml`, e.g. `[[routes]]` with `pattern = "routex-api.example.com"` and `custom_domain = true`. The Workers Cache API works there.
   - **Or `*.workers.dev`.** The Cache API is a no-op there, so create the KV namespace for the long-lived cache tiers: `npx wrangler kv namespace create ROUTEX_CACHE`, then uncomment the `[[kv_namespaces]]` block in `wrangler.toml` with the printed id ([architecture §9.3](./architecture.md#93-caching)).
3. Set the TMB secrets (each command prompts for the value; on a first deploy the first one also creates the Worker):

   ```bash
   npx wrangler secret put TMB_APP_ID
   npx wrangler secret put TMB_APP_KEY
   ```

4. `npm run deploy:worker -- --check` checks that both secrets exist (it lists secret **names** only, never values) and prints the build label, without deploying. Then `npm run deploy:worker` checks again and runs `wrangler deploy --var BUILD:<label>`; the label is the `app.json` version plus the git short SHA, e.g. `0.1.0+a03d9e8` (`.dirty` when the working tree has uncommitted changes: commit first).
5. Smoke test: `curl https://<origin>/v1/health` answers `{"data":{"ok":true,…,"build":"<label>"}}` with the label step 4 printed (`dev` means the deploy did not set it); `curl "https://<origin>/v1/alerts?lines=L1&lang=es"` answers an envelope (possibly an empty list).

### A3. Point the app at the Worker

1. `cp .env.prod.example .env.prod` and set `VITE_WORKER_URL=https://<origin>` (no path, no trailing slash).
2. In `app.json`, replace `https://routex-api.REPLACE_ME.workers.dev` in the `network` whitelist with the same origin. Keep the other three entries (`https://eines.icgc.cat`, `https://geoserveis.icgc.cat`, `https://tiles.openfreemap.org`).
3. `npm run check:app-json` must print `ok` (it refuses the placeholder, an origin that differs from `VITE_WORKER_URL`, and warns about `*.workers.dev` without the KV binding).

### A4. Package

```bash
npm run pack     # typecheck → check-app-json → vite build --mode prod → check-bundle --prod → evenhub pack (--sdk-ver 0.0.16)
```

It writes `routex.ehpk` (gitignored; never commit it). The CLI stamps an Even App floor of 2.2.10 (SDK 0.0.16), so testers need Even Realities App 2.2.10 or later.

### A5. Upload and promote to beta

```bash
evenhub login                                            # interactive, once
evenhub create routex.ehpk --name "Routex" \
  --tagline "Walk + metro navigation for Barcelona" --icon public/icon.png    # first build only
evenhub upload routex.ehpk -m "0.1.0 beta"               # later builds
evenhub promote 0.1.0 --to beta
evenhub testers add <tester email>                       # the tester accepts the email → Active
evenhub ls com.x6arnau.routex                            # CHANNEL includes beta
```

A beta install needs a build on the beta channel **and** an Active tester. Published versions are immutable: bump `version` in `app.json` for every new upload. See the monorepo [packaging](../../../docs/packaging.md) and [submission](../../../docs/submission.md) guides.

---

## Part B — Hardware checks (beta build)

Install the beta on the phone, pair the glasses, and run each check on **iOS and Android** unless the row says otherwise. Field routes FT1–FT8 are in [testing §7](./testing.md#7-barcelona-field-tests).

About logs: `[routex] …` lines (named below in `code`) are only visible in a dev build (QR sideload, `npm run dev` + `npm run qr`) with a remote WebView inspector, if your phone and the Even app allow one (unverified). On the beta build, judge by what the HUD shows; use a QR session for the timing checks.

### B1. Review requirements (testing §6)

| # | Check | How | Pass |
|---|---|---|---|
| R1 | Launch with the phone locked | Lock the phone, open Routex from the glasses menu | S12 boot card, then S1 (or the restored journey) within a few seconds; never a black screen |
| R2 | Glasses-only core flow | Phone locked: S1 → Saved places → a place → S3 → click → walk a block | Works without touching the phone |
| R3 | Gesture feedback | Every gesture on every screen (gesture table in the [README](../README.md#glasses-gestures)) | A visible change or acknowledgement every time |
| R4 | Long-running task | Phone locked **5 minutes** during an active walk, then during a ride | Distance / countdown keep updating; banners fire (see B2 #1 and #2) |
| R5 | Idle 2 minutes | Leave S7 idle 2 min | The next input acts at once; arrivals refreshed |
| R6 | Unlock → other app → re-lock | During WALK | The journey continues |
| R7 | First run | Fresh install, nothing saved | S12 "Open Routex on your phone to save Home"; after saving Home, never asked again |
| R8 | Root exit | Double-tap on S1 | The system exit dialog; after confirming, the WebView closes and Conversate (or another first-party app) starts without restarting the glasses |
| R9 | Network loss | Airplane mode 30 s mid-walk | S12 / offline note; guidance continues on the cached route; recovers without a restart |

### B2. Hardware-only checks collected during v1

| # | Check | How | What to look for |
|---|---|---|---|
| 1 | **Locked phone, 5 min** (testing §6, open check 6 part 1) | Start FT6 (walk only) or FT1, lock the phone, keep walking 5 min | The HUD distance, ETA and turn cues keep updating; turns announced at ~200 m / 50 m / now; nothing freezes on unlock |
| 2 | **Location while locked** (open check 6) | During #1, note whether the position moves on the HUD (minimap marker, remaining distance) with the screen off; repeat with the Even app in the background | Updates continue at ~1 s while walking. If they stop: note after how long, and whether the watchdog restarts them (`location watchdog restart n=`); record the answer in data-sources open check 6 |
| 3 | **Heading and phone compass** (open check 7) | Walk straight, then stand still on S4. Then Settings → Phone compass on (iOS: allow motion), stand still and turn around. Then kill the Even app, relaunch Routex, stand still on S4 | Walking: the minimap is heading-up (GPS course; note whether `AppLocation.heading` is present). Standing with the compass on: the minimap follows the phone. After the relaunch, iOS: within ~3 s Settings shows "Re-enable compass"; its tap brings the permission prompt and readings back; refusing turns the setting off. Android: readings resume with no prompt |
| 4 | **Image rendering and brightness** | S4 minimap, S6 minimap with the entrance, S5 overview at the three zoom levels (swipe), the turn arrows | Images appear (the SDK 0.0.16 LZ4 path; the simulator does not exercise it); streets dim but visible (grey levels 1–3), route and markers at full brightness; the arrow sprites crisp; compare with the [screenshots](./screenshots/en/) |
| 5 | **Image send timings** | QR session with the inspector: walk a few blocks, open S5 and zoom | `image container=minimap ok=1 ms=` mostly well under 1 s; a full S5 refresh (4 tiles) about 1–3 s; no `image channel failures` / `screen=walk:text` unless sends really fail |
| 6 | **AT_STATION with `distanceFilter 0`** | Walk to a station entrance (S6), stand still at street level for 1 min, then go down | Above ground the position keeps arriving while standing (no false "underground"); after going down the screen moves on to S7 by itself or after your click; no S12 "waiting for GPS" loop |
| 7 | **Real GPS underground heuristic** | FT1 or FT4 end to end, without clicking on S6 / S7 | The app infers going underground and boarding (S8 with `~` values and "On the train? Click: yes" when assumed), and surfacing at the exit (`surfaced by=fix`); note any wrong inference and the time it took |
| 8 | **Keep-alive vs other apps' audio** | Play music or a podcast, then start a journey; also start a journey first and then play music | Note whether Routex's silent audio pauses or ducks the other app, and whether the other app's audio stops Routex from staying alive with the phone locked |
| 9 | **Android cold restart and resume** (FT7) | Mid-ride (S8), stop the Even app process (Developer options "Don't keep activities", or force-stop), relaunch Routex | S12 "Resuming route…", then the right screen with "check the stop"; no duplicate get-off alert. Repeat with a journey older than 4 h: S1 "Route ended" |
| 10 | **Exit dialog and the image channel** | On S1 double-tap, **cancel** the system dialog; then start a walk | Routex keeps working; the minimap comes back (a cancelled dialog may leave images unhealthy for a moment: `exit-dialog cancelled`, then a probe restores them) |
| 11 | **Whitelist enforcement** | Use search (ICGC), plan a trip (Worker), and open the maps (ICGC tiles; OpenFreeMap only when ICGC fails) | Everything loads. If anything is blocked, note the host: the whitelist in `app.json` must list it (and privacy §4 must cover it) |
| 12 | **FGC line inference vs live trains** (FT3) | At FGC Catalunya or Gràcia (L6/L7), compare S6/S7 minutes and headsigns with the platform display; optionally run `npm run data:fgc-coverage` the same day | Same trains and minutes (± 1 min); S-line trains (S1/S2) never shown as L6/L7; note mismatches with the time |
| 13 | **L9 / L10 alert codes** | When an ATM / TMB alert for L9 or L10 is live, plan a trip that uses that line | S3 shows `[!]` on that option and the alert detail names the right branch (L9N / L9S / L10N / L10S); a bare `9` / `10` code flags both branches |

### B3. Listing and submission

- Screenshots for the store come from the simulator (the PNGs under [`docs/screenshots/`](./screenshots/), from `npm run screens -- --lang en,es --out docs/screenshots --flatten`) and must match the device. The glasses PNGs are the store set. The phone PNGs are captured with `storeShot=1`, so they carry no dev-build rows; the one difference from a production build is that Settings leaves out the "Routex server: <Worker URL>" line, which a dev build cannot know. Compare them with the beta build on your phone before you use them in the listing.
- The listing says Routex is not for emergency routing, and links the privacy policy URL from A1.
- Submit for review in the developer portal (<https://hub.evenrealities.com>) only after Part B passes on both phones.

---

## Results log

| Date | Check | Phone / OS / Even app | Result | Notes |
|---|---|---|---|---|
| | | | | |
