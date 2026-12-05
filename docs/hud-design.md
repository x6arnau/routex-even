# Routex: HUD design

> Status: **v1.0, 2026-12-05**. Every screen below is implemented as a pure builder (`src/glasses/screens/*`, typed view models in `src/glasses/types.ts`) driven by the engine (`src/glasses/view.ts`). `npm run screens` captures the whole gallery in the simulator; `npm run screens -- --lang en,es --out docs/screenshots --flatten` writes the README set ([screenshots](./screenshots/), shown in the [README](../README.md#screens)).

This document specifies everything Routex draws on the Even Realities G2 glasses: layout grid, typography, glyphs, copy, the twelve screens (S1–S12), gestures, the contextual menu, alerts, the image budget and the text-only fallback. v1 covers **walking + metro** (TMB L1–L5, L9–L11 and FGC L6, L7, L8, L12) in Catalunya.

Platform references (monorepo): [display](../../../docs/display.md), [UI patterns](../../../docs/ui-patterns.md), [contextual menu](../../../docs/contextual-menu.md), [input events](../../../docs/input-events.md), [page lifecycle](../../../docs/page-lifecycle.md). App overview: [README](../README.md). Related Routex docs: [navigation engine](./navigation-engine.md) (states, thresholds and tunables the HUD reacts to), [architecture](./architecture.md) (`glasses/view.ts`, `glasses/screens/*`, image session), [API contract](./api-contract.md) (types shown on screen), [product spec](./product-spec.md).

**Authority.** This doc owns layout, glyphs and final copy. Copy examples in other docs are illustrative; where they differ (e.g. `›`, `…`, spaces before units), this doc wins. Thresholds and timings belong to the engine; they are quoted here by tunable name (`APPROACH_M`, `BOARD_GRACE_S`, …) so the two docs cannot drift.

Visual language follows the user-provided reference HUD: the system home menu (bordered list on the left), the "Select destination:" list, the walking screen (clock and walk mode top-left, distance and duration top-right, turn arrow with distance and street bottom-left, heading-up minimap bottom-right) and the north-up overview after a click.

All example data in mockups (times, stations, exits, streets) is illustrative.

---

## Contents

1. [Design principles](#1-design-principles)
2. [Grid and spacing](#2-grid-and-spacing)
3. [Typography and brightness](#3-typography-and-brightness)
4. [Glyphs](#4-glyphs)
5. [Formats: numbers, time, names](#5-formats-numbers-time-names)
6. [Container conventions](#6-container-conventions)
7. [Gestures](#7-gestures)
8. [Screen flow](#8-screen-flow)
9. [Screens S1–S12](#9-screens-s1s12)
10. [Contextual menu](#10-contextual-menu)
11. [Alert presentation and priority](#11-alert-presentation-and-priority)
12. [Image pipeline budget](#12-image-pipeline-budget)
13. [Text-only fallback mode](#13-text-only-fallback-mode)
14. [Copy table (ES / EN)](#14-copy-table-es--en)
15. [Validate on hardware](#15-validate-on-hardware)
16. [Assumptions](#16-assumptions)
17. [Phone UI companion](#17-phone-ui-companion)

---

## 1. Design principles

| # | Principle | What it means on screen |
|---|---|---|
| 1 | **Glanceable** | A walking screen answers three questions in under a second: *which way*, *how far*, *which street*. Everything else is secondary and dimmer. |
| 2 | **Text first, image sparse** | Distances, streets, times and countdowns are native text (`textContainerUpgrade`, ~83 ms, flicker-free). Images are limited to the turn arrow and a small minimap while walking, and a full map only on demand (S5). Underground screens (S7–S10) have no images at all. |
| 3 | **Keep the centre clear** | The walk screens leave the middle band (y ≈ 76–210 on the left, 76–143 on the right) empty, like the reference. The user looks *through* the HUD at the street. |
| 4 | **No long reading while walking** | Walking screens show at most ~60 changing characters. Long text (route lists, alert details) appears only on S3, S12 and transit screens, and S12 alert detail hides the description while the user moves at ≥ 1 m/s ("Detente para leer el detalle"). |
| 5 | **Stable positions** | The same element always sits in the same place across screens (header row, banner row, footer row). Screens of one page family share containers so transitions are text upgrades, not rebuilds. |
| 6 | **Brightness = importance** | Only the one actionable item is at `textColor` 4. Hints and attribution are at 1. See [§3](#3-typography-and-brightness). |
| 7 | **Honest data** | Scheduled or estimated times carry `~`. Stale real-time is dimmed. Assumed states (boarding assumed, derived turns) are marked. The minimap shows whether it is heading-up or north-up. Source and update time are shown where TMB/ICGC terms require attribution. |
| 8 | **Every gesture gives feedback** | Every gesture changes something visible (Even Hub review rule); Routex targets ≤ 300 ms (our own goal). Gestures with no action on a screen briefly brighten the footer hint (or `hdr` on pages without `foot`, [§7](#7-gestures)). |
| 9 | **Flicker is a signal** | `rebuildPageContainer` flickers. Routex avoids it in normal operation and uses it deliberately only for the highest-priority alert (get off / transfer now), because the G2 has no speaker or vibration. |
| 10 | **Not an emergency tool** | No copy suggests emergency routing (Even Hub content rule). Routes follow mapped pedestrian ways; the HUD never tells the user to cross or hurry unsafely. "Hurry" copy is informational. |
| 11 | **Bilingual, official names** | HUD copy exists in Spanish and English ([§14](#14-copy-table-es--en)). Station and street names stay in their official form (usually Catalan), with standard abbreviations only where width is tight ([§5](#5-formats-numbers-time-names)). |

---

## 2. Grid and spacing

### Canvas and line metrics

- Canvas **576 × 288 px**, origin top-left. Black = pixel off; there is no background fill.
- Fixed line height **27 px**, single proportional font, no size/bold/alignment. Measure with `@evenrealities/pretext` (`getTextWidth`, `measureTextWrap`, `pxTruncate`).
- Text container height for *n* lines: **h = 27·n + 2·(paddingLength + borderWidth)**.
  With the default `paddingLength: 4`, `borderWidth: 0`: 1 line = 35, 2 lines = 62, 3 lines = 89, 4 lines = 116, 6 lines = 170.
- List rows are a fixed **40 px**: **h = 40·rows + 2·(paddingLength + borderWidth)**.

### Margins and columns

| Token | Value | Use |
|---|---|---|
| Outer margin | 12 px left/right, 4 px top | Text containers start at x = 12; full width = 552 (inner 544 at padding 4) |
| Padding | 4 px | All text and list containers (2 px inside the bordered alert banner) |
| Left half | x 12–284 | Bottom-left instruction cluster on walk screens |
| Quadrant lines | x = 288, y = 144 | Image placement (minimap = bottom-right quadrant, flush to the screen edge as in the reference) |
| Map area (S5) | y 40–288 | 2 × 2 tiles of 288 × 124 below the header row |

### Rows

Rows use a 36 px pitch (27 px line + 8 px padding + 1 px gap): **y = 4 + 36·k**.

| Row | y | Typical container | Notes |
|---|---|---|---|
| 0 | 4 | `hdr` | Clock + mode left, totals/ETA right |
| 1 | 40 | `banner` | Alert / info-card slot |
| 2 | 76 | `title` or `main` (2 lines to y 138) | Primary statement |
| 3 | 112 | `main` (2–4 lines) | Primary data |
| 4 | 148 | — | Minimap starts at y 144 on walk screens |
| 5 | 184 | `detail` (2 lines to y 246) | Secondary data |
| foot | 249 | `foot` | Click hint; ends at y 284 |

Walk-screen bottom-left cluster: `arrow` image 64 × 64 at (16, 214); `instr` text 196 × 62 at (88, 214), inner width 188 px (about 18 characters; see abbreviations in [§5](#5-formats-numbers-time-names)).

> Implementation note: border radius must stay within 0–10; Routex uses 6 (`BORDER_RADIUS` in `src/glasses/layouts.ts`).

---

## 3. Typography and brightness

There is one font and one size, so hierarchy comes only from **brightness (`textColor` 0–4)**, **position** and **borders**. `textColor` is set **per container**, so every hierarchy level needs its own container. `textContainerUpgrade` can change `textColor` without a rebuild; borders can only change with a rebuild.

| `textColor` | Role | Examples |
|---|---|---|
| 4 | The one actionable item; active alerts | `200m` / `C/ de Mallorca`, `Próximo: 2min`, `▼ Bájate en la próxima: Diagonal` |
| 3 | Header and titles of static pages | `21:43  a pie … 1,8km  23min`, S12 body |
| 2 | Secondary information; default banner cards; stale or degraded values | `Luego → C/ d'Aragó`, `4 paradas · baja en Diagonal`, instruction while GPS is lost |
| 1 | Hints and attribution | `Clic: ya en el tren`, `Fuente: TMB · act. 21:52` |
| 0 | Not used (may be invisible on hardware) | — |

| `borderColor` (0–15) / `borderWidth` / `borderRadius` | Use |
|---|---|
| 13 / 1 / 6 | S1 list frame (mirrors the system home menu) |
| 5 / 1 / 6 | S1 side panel (subtle) |
| 15 / 2 / 6 | P1 alert banner (get off / transfer now), padding 2 so it stays 35 px high |
| 0 / 0 / 0 | Everything else |

List selection uses the firmware highlight (`isItemSelectBorderEn: 1`); lists have no `textColor`.

Case: sentence case everywhere. No ALL CAPS (no bold exists, and caps reduce legibility at a glance).

---

## 4. Glyphs

Emoji are not rendered, and characters outside the firmware fonts are silently skipped. Routex uses only glyphs from the confirmed tables in [display.md](../../../docs/display.md#available-glyphs).

### Walk mode glyph: decision

The reference shows a walking-person icon. There is no such glyph in the confirmed set, and the brief's candidate `⇡` (U+21E1) is **outside** the confirmed arrows (U+2190–2199, U+21D2, U+21D4), so it would render as nothing. **Decision for v1: the walk mode is the text tag `a pie` (ES) / `walk` (EN)** in the header; the metro mode is the line badge (`[L3]`). A 24 × 24 walker icon as an image container was rejected: it would cost one image send on every rebuild for no navigational value.

### Glyph meanings

| Glyph | Code | Meaning in Routex |
|---|---|---|
| `↑ ↗ → ↘ ↓ ↙ ← ↖` | U+2190–2199 | Maneuver direction in text (previews, text-only mode); bearing to destination |
| `↕` | U+2195 | Stairs or lift maneuver (text-only mode) |
| `▲` | U+25B2 | User position on maps when a heading is known (points along the heading); "exit station" maneuver |
| `▼` | U+25BC | Get off (alert banner) / enter station |
| `◎` | U+25CE | Destination; arrived |
| `●` `○` | U+25CF, U+25CB | Done / pending leg (text overview); `○` = train position on the progress bar; `○` prefixes recent places in lists; on maps a filled dot is the user when **no** heading is known (hollow when the fix is lost) |
| `N` | ASCII | Drawn inside the minimap image only: north tick at the edge. Fixed at the top = north-up; moves round the edge = heading-up. This is the heading-source indicator the engine asks for (`headingSource`) |
| `━` `─` | U+2501, U+2500 | Progress bar: travelled / remaining |
| `★` | U+2605 | Saved place (favourite) |
| `▶` | U+25B6 | Resume / start |
| `▷` | U+25B7 | Action continues on the phone |
| `■` | U+25A0 | End / stop |
| `[L3]` | ASCII | Line badge (TMB L1–L5, L9–L11; FGC L6, L7, L8, L12 — numbers do not collide) |
| `»` | U+00BB | Sequence of lines (`L3 » L5`) |
| `→` | U+2192 | Direction / headsign (`→ Trinitat Nova`), "from → to" times |
| `·` | U+00B7 | Separator (also appears in Catalan names such as `Paral·lel`) |
| `~` | ASCII | Scheduled or estimated value, not real-time; before a maneuver distance it marks a turn **derived** from the route shape (no router step, no street name) |
| `[!]` | ASCII | Service alert |
| `±` | U+00B1 | GPS accuracy |

### Maneuver arrows

The turn arrow comes from `Maneuver.direction` (relative to the direction of travel), so it **does not need a compass**. Only the minimap orientation and the "Destino ↗" bearing need heading.

| `Maneuver.type` / `direction` | Arrow sprite (image) | Text glyph (fallback) |
|---|---|---|
| `depart`, `continue`, `straight` | straight up | `↑` |
| `slight_left` / `slight_right` | bent 45° | `↖` / `↗` |
| `left` / `right` | 90° turn (reference style) | `←` / `→` |
| `sharp_left` / `sharp_right` | 135° turn | `↙` / `↘` |
| `uturn` | U-turn | `↓` |
| `stairs` / `elevator` | stairs / lift pictogram | `↕` |
| `enter_station` | down arrow + `M` | `▼` |
| `exit_station` | up arrow out of a box | `▲` |
| `arrive` | target ring | `◎` |

The arrow follows the engine's maneuver **stage** ([navigation engine §5.3](./navigation-engine.md#53-next-maneuver-and-stages)):

| Stage | Distance to maneuver | Arrow | `instr` |
|---|---|---|---|
| `far` | > `ANNOUNCE_FAR_M` (200 m) | straight up (keep going) | `450m` / `por C/ de Mallorca` (current street) |
| `prepare` | ≤ 200 m | the maneuver's arrow | `200m` / target street |
| `near` | ≤ `ANNOUNCE_NEAR_M` (50 m) | same | same, 5 m rounding; banner shows the full instruction at `textColor` 4 |
| `now` | ≤ `ANNOUNCE_NOW_M` (15 m) or ≤ 5 s away | same | `Ahora` / target street |

While `REROUTING`, or after a failed reroute, the arrow is replaced by a **direct-bearing arrow** to `leg.to` (8-way, relative to the heading) with the straight-line distance; without a heading the text shows a cardinal instead (`Destino NE 350m`).

### Do not use

| Character | Why |
|---|---|
| Emoji (`🚶`, `🚇`, `⚠️`) | Not rendered |
| `⇡` U+21E1 and other arrows outside U+2190–2199 | Missing from firmware fonts |
| `…` U+2026 | Not in the confirmed set; write `...` (also what `pxTruncate` appends) |
| `›` U+203A | Not in the confirmed set; the brief's `L3 › L5` is written `L3 » L5` |
| `⚠` U+26A0, `✓` U+2713, `⏱`, `⌂` U+2302 | Not in the confirmed set |
| `┄ ┈ ╌` dashed box drawing | Missing; dotted routes exist only inside images |

---

## 5. Formats: numbers, time, names

Numeric tokens are written **without a space before the unit** to match the reference (`7,5km`, `23min`, `200m`) and to save width. Spanish uses a decimal comma, English a decimal point.

| Quantity | Rule | ES | EN |
|---|---|---|---|
| Distance < 100 m | round to 5 m | `45m` | `45m` |
| Distance 100–999 m | round to 10 m | `200m`, `450m` | `200m`, `450m` |
| Distance 1–9.9 km | one decimal | `1,8km` | `1.8km` |
| Distance ≥ 10 km | integer | `12km` | `12km` |
| Maneuver at stage `now` (≤ 15 m or ≤ 5 s) | word instead of distance | `Ahora` | `Now` |
| Duration < 1 min | — | `<1min` | `<1min` |
| Duration < 60 min | integer minutes | `23min` | `23min` |
| Duration ≥ 60 min | hours + minutes | `1h05` | `1h05` |
| Clock | 24 h, zero-padded | `09:05`, `21:43` | `09:05`, `21:43` |
| Arrival time | prefix | `Lleg. 22:09` | `ETA 22:09` |
| Countdown < 30 s | word | `ahora` | `now` |
| Countdown ≥ 30 s | floor(min), minimum 1 | `2min` | `2min` |
| Scheduled / estimated | `~` prefix (the engine's "programado / scheduled" label; spelled out only on S7 `detail`) | `~22:01`, `~3min` | same |
| Stops | singular / plural | `1 parada`, `4 paradas` | `1 stop`, `4 stops` |
| GPS accuracy | `±` + metres | `±8m` | `±8m` |
| Cardinal (text-only, no heading) | 8 points | `N NE E SE S SO O NO` | `N NE E SE S SW W NW` |

Countdowns are computed locally every second from `Arrival.at` (epoch ms); the text is upgraded only when the displayed value changes.

Units are written without a space (`1,8km`, as in the reference). The engine's examples with a space (`1,2 km`) are resolved by `i18n` and follow this table.

### Line badges

`[L1]`…`[L5]`, `[L9N]`, `[L9S]`, `[L10N]`, `[L10S]`, `[L11]` (TMB) and `[L6]`, `[L7]`, `[L8]`, `[L12]` (FGC), from the normalized `Leg.line` / `Arrival.line` (`V1_LINES` in the [API contract](./api-contract.md)). The brackets stand in for the coloured line roundel; there is no colour on the G2. In S3 list items, where every character counts, bare codes are used: `L3 » L5`.

### Names

- Station and street names stay official (usually Catalan): `Passeig de Gràcia`, `Trinitat Nova`, `Vall d'Hebron`.
- Where width is tight (`instr`, `banner` on walk screens) street-type prefixes use the standard Catalan abbreviations: `Carrer de` → `C/ de`, `Avinguda` → `Av.`, `Passeig` → `Pg.`, `Plaça` → `Pl.`, `Ronda` → `Rda.`, `Travessera` → `Trav.`, `Gran Via de les Corts Catalanes` → `Gran Via`. Station names are never abbreviated.
- Anything still too wide is cut with `pxTruncate(s, innerWidth)` (appends `...`).
- Router instruction strings (e.g. Valhalla text) are **not** shown on the HUD. Copy is generated from `Maneuver.type` + `direction` + `street` ([§14](#14-copy-table-es--en)) so it is bilingual and length-controlled.

---

## 6. Container conventions

### ID registry

Container IDs and names are fixed app-wide so `textContainerUpgrade` (which needs an exact `containerID` + `containerName` match) is predictable.

| ID | `containerName` | Type | Role | Used on |
|---|---|---|---|---|
| 1 | `evt` | text | Full-screen input capture, content `" "`, no border, lowest `zOrderIndex` (1). Draws nothing. | All non-list pages |
| 2 | `hdr` | text | Header row: left part (clock + mode) and right part (totals/ETA) in one container, right part aligned with spaces measured by `getTextWidth` | All |
| 3 | `banner` | text | Alert / info-card slot (row 1) | Walk and transit families |
| 4 | `title` | text | Primary statement | Transit and card families |
| 5 | `main` | text | Primary data, 2–4 lines | S4–S12 |
| 6 | `detail` | text | Secondary data (dim) | S3, transit family, S11 |
| 7 | `foot` | text | Click hint (dim) | S3, transit and card families, text-only layouts |
| 8 | `instr` | text | Maneuver distance + street | Walk family |
| 9 | `info` | text | Side panel | S1 |
| 10 | `list` | list | Native list (captures input) | S1–S3 (not the S3 loading card) |
| 11 | `arrow` | image 64 × 64 | Turn arrow sprite | S4, S6 |
| 12 | `minimap` | image 288 × 144 | Heading-up minimap | S4, S6 |
| 21–24 | `tileNW` `tileNE` `tileSW` `tileSE` | image 288 × 124 | Overview tiles | S5 |

Rules applied on every page (checked for each screen below):

- ≤ 4 image + ≤ 8 text/list containers; `containerTotalNum` equals the number passed.
- Exactly one `isEventCapture: 1`: `list` on list pages, `evt` everywhere else.
- Image containers within 20–288 × 20–144.
- Lists ≤ 20 items, each ≤ 63 UTF-8 bytes (simulator 0.9.5 counts bytes, not characters).
- Text ≤ 999 UTF-8 bytes per container on create/rebuild, ≤ 1999 on `textContainerUpgrade` (bytes, as above). `·`, `»`, accented letters take 2 bytes; arrows, `★`, `○`, `━` take 3.
- `evt` overlaps every other container, so **every non-list page sets `zOrderIndex` on all its containers** (all-or-nothing, unique values, `evt` = 1 at the back). List pages have no overlaps and set no `zOrderIndex`.
- Images draw above text where they could meet; no text is placed on top of map pixels.

### Page families

Screens in one family use the same container set, so moving between them is only `textContainerUpgrade` (no flicker, images kept).

| Family | Screens | Containers | Images |
|---|---|---|---|
| List | S1, S2, S3 | `hdr`, `list` (+ `info` / `detail`, `foot`) | 0 |
| Walk | S4, S6 | `evt`, `hdr`, `banner`, `main`, `instr`, `arrow`, `minimap` | 2 |
| Map | S5 | `evt`, `hdr`, 4 tiles | 4 |
| Transit | S7, S8, S9, S10 | `evt`, `hdr`, `banner`, `title`, `main`, `detail`, `foot` | 0 |
| Card | S3 loading, S11, S12 | `evt`, `hdr`, `title`, `foot` (+ `main` on S11/S12, + `detail` on S11) | 0 |
| Walk, no minimap | S4, S6 with the phone setting *Minimap* off | Walk family without `minimap` | 1 |
| Text-only | S4t, S5t ([§13](#13-text-only-fallback-mode)) | S4t: `evt`, `hdr`, `banner`, `main`, `instr`, `foot`; S5t: `evt`, `hdr`, `title`, `main`, `foot` | 0 |

### Update mechanisms and transition cost

Timings are community measurements (SDK 0.0.13): text upgrade ≈ 83 ms, rebuild ≈ 165 ms (flickers), image ≈ 104 ms + 3.9 ms/KB.

| Change | Mechanism | Cost |
|---|---|---|
| Any text inside a page | `textContainerUpgrade` (also changes `textColor`) | ~83 ms per container, deduplicated |
| Within a family (S4 ↔ S6, S7 ↔ S8 ↔ S9 ↔ S10) | upgrades only | no flicker; images kept |
| List items change | `rebuildPageContainer` (lists cannot be updated in place) | ~165 ms |
| Border on/off (P1 alert banner) | rebuild | ~165 ms (flicker used as the cue) |
| S4 → S5 | rebuild + 4 tile sends | ~0.2 s + ~0.8 s |
| S5 → S4 / S6 | rebuild + `arrow` + `minimap` | ~0.2 s + ~0.3 s |
| S6 → S7, S10 → S4 | rebuild (family change) | ~0.2 s (+ ~0.3 s images for S4) |

Every rebuild of a navigation page (S4–S10, S5, text-only layouts) re-sends `menuObject` ([§10](#10-contextual-menu)).

### Startup page

`createStartUpPageContainer` is called exactly once, with the **S12 boot card** (`Routex` + the attribution credit lines in `main` at `textColor` 1 + `Cargando...`; see the S12 `boot` variant), a text-only page as [architecture](./architecture.md) requires. Images cannot be sent during startup anyway. The app then rebuilds into S1, the S12 first-run card or the S12 resuming card (saved journey). The boot card doubles as the attribution splash (until the first click or 5 s, on every cold start: with a saved journey the engine resumes underneath and the resuming card, or the reconciled screen, follows the splash) and behaves as a root page (double-tap → `shutDownPageContainer(1)`). If create fails because a page already exists (hot reload), the session falls back to a rebuild.

---

## 7. Gestures

| Gesture | SDK event | Default meaning |
|---|---|---|
| Click | `CLICK_EVENT` (0, often `undefined`) on `textEvent` / `listEvent` / `sysEvent` | The screen's **primary action**, always spelled out in `foot` on S3 and S7–S12. On S4 it toggles the overview (S5) |
| Double-tap | `DOUBLE_CLICK_EVENT` | **Back.** On root pages (S1, boot card, first-run card) → `shutDownPageContainer(1)` (system exit dialog). From any navigation screen (S4–S10) back goes to S1; the journey keeps running and S1 offers `▶ Continuar` |
| Swipe up / down | `SCROLL_TOP_EVENT` / `SCROLL_BOTTOM_EVENT` | Lists: firmware moves the highlight. Other pages: cycle the info card (down = next, up = previous). S5: zoom in / out. Throttled to one action per 300 ms |
| Long press | `LONG_PRESS_EVENT` (always `sysEvent`) | **Repeat current instruction**: shows the full instruction card in `banner` at `textColor` 4 for 5 s and forces a location/real-time refresh. It is a shortcut only; the same card is reachable by swipe |
| Tap, then long press | OS | Opens the contextual menu ([§10](#10-contextual-menu)) |

**Menu tap guard.** On S4–S10 a click is acted on only after 350 ms with no `LONG_PRESS_EVENT` and no `FOREGROUND_ENTER_EVENT`; either of those cancels the pending click. Visible feedback (foot/banner brighten) is immediate; only the journey action is deferred. Independently, `glasses/input.ts` drops a click that arrives within 350 ms **after** a menu selection (the tap that closes the OS menu); the deferral above belongs to the runtime (`src/runtime/app.ts`, `MENU_TAP_GUARD_MS`, real time). A double-tap or a menu selection also drops a held click. S1–S3, S5, S11 and S12 clicks act at once.

- `glasses/input.ts` maps gestures to the engine's semantic events: click → `confirm` (on S4–S10, where the click is a journey action) or a HUD-local action (S1–S3, S5, S11, S12); double-tap → `back` (non-root) or `shutDownPageContainer(1)` (root, handled by the HUD, never by the engine); long press → `repeat`; menu → `menu(itemID)`.
- Long press is never the only path to anything (it can be intercepted by the OS menu).
- Gestures without an action on the current screen briefly raise `foot` (or `hdr` on pages without `foot`: S1, S2, S5) by one `textColor` level for 1.5 s (visible feedback rule).
- `FOREGROUND_ENTER_EVENT` / `FOREGROUND_EXIT_EVENT` also fire when the contextual menu opens and closes: never pause navigation or clear state on them.

---

## 8. Screen flow

```mermaid
flowchart TD
    BOOT["S12 boot card (startup page, root)"]
    BOOT -->|no saved places and no recents| FR["S12 first run (root)"]
    BOOT -->|journey saved at most 4 h ago| RSM["S12 resuming (PAUSED)"]
    BOOT -->|otherwise; a stale saved journey is discarded: Ruta terminada| S1
    FR -->|click| S1
    S1["S1 home (root)"] -->|Saved places / Recent| S2["S2 destinations"]
    S1 -->|Search on phone| SH["S12 search hint"]
    S1 -->|Resume: journey still running| NAV
    S1 -->|End route| EC["S12 end-route confirm"]
    SH -->|destination picked on phone| PL["S3 loading (PLANNING)"]
    S2 -->|click place| PL
    S2 -->|no fix yet| GW["S12 GPS wait"]
    GW -->|first fix| PL
    PL -->|1 to 3 itineraries| S3["S3 route options (READY)"]
    PL -->|no routes / error / offline| ER["S12 error / offline"]
    S3 -->|click itinerary| S4["S4 walk"]
    S3 -->|within 300 m of the entrance| S6
    RSM -->|reconciled state| NAV
    RSM -.->|double-tap: journey keeps running| S1
    S4 -->|click / menu 1| S5["S5 overview"]
    S5 -->|click / double-tap / 20 s / alert| S4
    S4 -->|300 m to entrance| S6["S6 approach"]
    S6 -->|more than 400 m away| S4
    S6 -->|click / underground heuristic| S7["S7 platform"]
    S7 -->|click / train left + 30 s| S8["S8 on board"]
    S8 -.->|menu 3 within 120 s of assumed boarding| S7
    S8 -->|alighting stop, next leg metro| S9["S9 transfer"]
    S9 -->|click / transfer time elapsed| S7
    S8 -->|alighting stop, next leg walk| S10["S10 exit"]
    S10 -->|click / good fix near exit / 180 s| S4
    S4 -->|20 m from destination / click within 50 m| S11["S11 arrived"]
    NAV -->|menu 2: re-plan results| RP["S3 re-plan"]
    RP -->|click option| NAV
    RP -.->|double-tap: keep current route| NAV
    S11 -->|click / double-tap / 5 min| S1
    NAV(["any of S4 to S10"]) -.->|double-tap: journey keeps running| S1
    NAV -.->|menu 5 End route| EC
    NAV -.->|menu 4 Alerts| AD["S12 alert detail"]
    AD -.->|double-tap| NAV
    EC -->|click: yes| S1
    EC -.->|double-tap: no| NAV
    S2 -.->|double-tap| S1
    S3 -.->|double-tap| S2
    PL -.->|double-tap: cancel| S2
    SH -.->|double-tap| S1
    GW -.->|double-tap| S2
    ER -.->|double-tap| S1
    S1 -.->|double-tap| EXIT(["shutDownPageContainer 1: system exit dialog"])
    FR -.->|double-tap| EXIT
    BOOT -.->|double-tap| EXIT
```

Solid arrows are forward transitions (gesture or engine event); dotted arrows are back, undo and menu paths. Notes:

- S3 (and the S3 loading card) double-tap returns to S1 instead of S2 when the destination came from the phone search (implemented in slice 8: `RoutexApp` remembers that the plan came from the phone).
- `NAV` stands for whichever of S4–S10 matches the current engine state. Double-tap from it goes to S1 **without ending the journey**; S1 then offers `▶ Continuar`.
- Only S1, the boot card and the first-run card are root pages. Nothing else ever calls `shutDownPageContainer`.
- An out-of-station change (TMB ↔ FGC, or any change with a street walk) is not S9: it flows S10 → S4 → S6 like any walk to a station.

### Journey state → screen

| Engine state | Screen | Page family |
|---|---|---|
| `IDLE` | S1 (or S12 first run; S12 GPS wait while a pick waits for a fix) | List / Card |
| `PLANNING` | S3 loading card (`Buscando rutas...`) | Card |
| `READY` | S3 | List |
| `WALK` | S4 (S5 on demand; S5 is a view toggle, not a state) | Walk / Map |
| `REROUTING` | S4 with banner `Recalculando...` and the direct-bearing arrow | Walk |
| `AT_STATION` | S6 | Walk |
| `WAITING` | S7 | Transit |
| `ON_BOARD` | S8 | Transit |
| `TRANSFER` | S9 | Transit |
| `EXITING` | S10 | Transit |
| `ARRIVED` | S11 | Card |
| `PAUSED` (cold restore or suspension gap) | S12 resuming card (cold restore only) until the first fresh good fix or `RESTORE_WAIT_S` (10 s), then the reconciled state's screen with banner `Ruta reanudada` (P7, 4 s; `Ruta reanudada · comprueba la parada` when the user must confirm: S8 stop, S9/S10 "¿Ya bajaste?"). A suspension gap without a kill stays on the current screen and only shows the banner. Double-tap on the resuming card → S1, where `▶ Continuar` / `■ Terminar ruta` are offered (the journey is being resumed) | Card → any |

A mid-journey re-plan is the engine's `replan` sub-state of the active state ([engine §2.3](./navigation-engine.md#23-transition-table) #8b, #11), not a move to `PLANNING`/`READY`: guidance continues underneath, and S3 is shown in its re-plan variant only from menu item 2.

---

## 9. Screens S1–S12

Mockup legend: one character = 8 × 16 px; the left column is y in px, the ruler is x in px. `╭─╮` = text/list border, `:···:` = image container edge (not drawn on the glasses), `[...]` = firmware list highlight. Rendering is approximate: the real font is proportional.

### S1 `home`: Home (root page)

**Purpose.** Root of the app. Pick saved places, recent destinations or search on the phone; resume or end an active journey. Mirrors the system home menu (bordered list on the left, panel on the right).

```text
y\x  0       64      128     192     256     320     384     448     512   576
    +------------------------------------------------------------------------+
  0 |                                                                        |
 16 |  Routex                                                         21:43  |
 32 | ╭────────────────────────────────────╮ ╭─────────────────────────────╮ |
 48 | │                                    │ │ Ruta activa                 │ |
 64 | │ [▶ Continuar: Sagrada Família]     │ │                             │ |
 80 | │                                    │ │ → Sagrada Família           │ |
 96 | │  ★ Lugares guardados               │ │                             │ |
112 | │                                    │ │ Lleg. 22:09                 │ |
128 | │                                    │ │                             │ |
144 | │  ○ Recientes                       │ │                             │ |
160 | │                                    │ │ Metro: normal               │ |
176 | │  ▷ Buscar en el móvil              │ │                             │ |
192 | │                                    │ │ GPS ±8m                     │ |
208 | │                                    │ ╰─────────────────────────────╯ |
224 | │  ■ Terminar ruta                   │                                 |
240 | ╰────────────────────────────────────╯                                 |
256 |                                                                        |
272 |                                                                        |
    +------------------------------------------------------------------------+
```

| ID | containerName | Type | x | y | w | h | Border w/c/r | Pad | textColor | Capture | z | Updated by |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 2 | `hdr` | text | 12 | 4 | 552 | 35 | 0/0/0 | 4 | 3 | 0 | — | upgrade (clock, 60 s) |
| 10 | `list` | list | 12 | 40 | 300 | 210 | 1/13/6 | 4 | — | 1 | — | rebuild |
| 9 | `info` | text | 324 | 40 | 240 | 172 | 1/5/6 | 4 | 2 | 0 | — | upgrade (alerts, GPS, journey) |

Totals: 0 image + 3 text/list = 3 containers (`containerTotalNum: 3`); no `zOrderIndex` (no overlaps); capture = `list`. List: 5 rows visible ((210 − 2 − 8) / 40), `itemWidth` 0, `isItemSelectBorderEn: 1`.

**List items** (≤ 5; `itemName` measured to fit 290 px):

| Item | Shown when | Click |
|---|---|---|
| `▶ Continuar: {place}` | Journey running in the background (after a double-tap from S4–S10) | Rebuild the current state's screen (S4–S10) |
| `★ Lugares guardados` | Always | S2 (saved) |
| `○ Recientes` | Always | S2 (recent) |
| `▷ Buscar en el móvil` | Always | S12 search hint |
| `■ Terminar ruta` | Active journey | S12 end-route confirm |

**`info` panel** (6 lines, `textColor` 2): active journey (`Ruta activa` / `→ {place}` / `Lleg. {hh:mm}`) or the app name and date; metro status (`Metro: normal` or `[!] 2 avisos metro`, from `GET /alerts` for all v1 lines); GPS (`GPS ±8m`, `GPS: buscando...`); offline (`Sin conexión`); after a stale restore was discarded, `Ruta terminada` for 60 s (slice 7: shown on the S1 that follows the boot card, which is then never the first-run card; runtime log `home-note=ended|none`).

**Updates.** Item set changes → rebuild. `info` and clock → upgrade.

| Gesture | Result |
|---|---|
| Click | Item action (table above) |
| Double-tap | `shutDownPageContainer(1)` |
| Swipe | Firmware moves the highlight |
| Long press | Refresh GPS and alert status in `info` (`Actualizando...`). *Implemented (slice 10):* the every-line `/alerts` poll goes out at once and, without a journey (no location stream running), one fix is asked (log `home refresh`) |

**Menu:** none (rebuild without `menuObject`).

**Edge states.** First launch with nothing saved → S12 first-run card instead. No GPS → `info` says so; S2 then omits distances. Offline → `info` `Sin conexión`; picking a place shows S12 offline.

---

### S2 `destinations`: Destination list

**Purpose.** "Select destination:" like the reference. Shows either saved places (Home, Work, up to 8 favourites) or the last 10 recent destinations, chosen in S1.

```text
y\x  0       64      128     192     256     320     384     448     512   576
    +------------------------------------------------------------------------+
  0 |                                                                        |
 16 |  Selecciona destino:                                        Guardados  |
 32 |                                                                        |
 48 |                                                                        |
 64 |  [Casa · 2,1km]                                                        |
 80 |                                                                        |
 96 |   Trabajo · 4,8km                                                      |
112 |                                                                        |
128 |                                                                        |
144 |   ★ Sagrada Família · 1,3km                                            |
160 |                                                                        |
176 |   ★ Mercat de Sant Antoni · 2,2km                                      |
192 |                                                                        |
208 |                                                                        |
224 |   ★ Camp Nou · 5,0km                                                   |
240 |                                                                        |
256 |   ★ Platja de la Barceloneta · 3,1km                                   |
272 |                                                                        |
    +------------------------------------------------------------------------+
```

| ID | containerName | Type | x | y | w | h | Border w/c/r | Pad | textColor | Capture | z | Updated by |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 2 | `hdr` | text | 12 | 4 | 552 | 35 | 0/0/0 | 4 | 3 | 0 | — | rebuild with list |
| 10 | `list` | list | 12 | 40 | 552 | 248 | 0/0/0 | 4 | — | 1 | — | rebuild |

Totals: 0 image + 2 text/list = 2 containers (`containerTotalNum: 2`); no `zOrderIndex`; capture = `list`. 6 rows visible; ≤ 10 items (saved: 2 + 8; recent: 10), well under the 20-item limit. Unbordered list, firmware highlight on, as in the reference.

**Item format.** `{prefix}{name} · {straight-line distance}`: no prefix for Home/Work, `★` for favourites, `○` for recents. The distance is computed locally from the last fix and omitted without a fix. Names are cut with `pxTruncate` to keep the whole item ≤ 63 UTF-8 bytes and ≤ 544 px.

**Updates.** Static after the rebuild (distances are not refreshed while the list is shown).

| Gesture | Result |
|---|---|
| Click | Plan to the place → S3 loading card → S3 (S12 GPS wait first if there has never been a fix) |
| Double-tap | Back to S1 |
| Swipe | Firmware highlight |
| Long press | No action (feedback only) |

**Menu:** none.

**Edge states.** Empty list (a list needs ≥ 1 item): single item `Abre Routex en el móvil`; click shows the S12 first-run text. No GPS: planning waits for a fix (S12 GPS wait), max 30 s.

---

### S3 `routeOptions`: Route options

**Purpose.** Up to 3 itineraries (walk + metro) to choose from, with alerts flagged.

```text
y\x  0       64      128     192     256     320     384     448     512   576
    +------------------------------------------------------------------------+
  0 |                                                                        |
 16 |  Rutas a Sagrada Família                                        21:43  |
 32 |                                                                        |
 48 |                                                                        |
 64 |  [22min · L3 » L5 · 7min a pie · lleg. 22:05]                          |
 80 |                                                                        |
 96 |   25min · L3 » L2 · 6min a pie · lleg. 22:08                           |
112 |                                                                        |
128 |                                                                        |
144 |   [!] 28min · L4 · 12min a pie · lleg. 22:11                           |
160 |                                                                        |
176 |                                                                        |
192 |  [!] L4: frecuencia reducida                                           |
208 |  Fuente: TMB · act. 21:43                                              |
224 |                                                                        |
240 |                                                                        |
256 |  Clic: empezar · Doble: atrás                                          |
272 |                                                                        |
    +------------------------------------------------------------------------+
```

| ID | containerName | Type | x | y | w | h | Border w/c/r | Pad | textColor | Capture | z | Updated by |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 2 | `hdr` | text | 12 | 4 | 552 | 35 | 0/0/0 | 4 | 3 | 0 | — | rebuild with list |
| 10 | `list` | list | 12 | 40 | 552 | 128 | 0/0/0 | 4 | — | 1 | — | rebuild |
| 6 | `detail` | text | 12 | 176 | 552 | 62 | 0/0/0 | 4 | 2 | 0 | — | upgrade (alerts) |
| 7 | `foot` | text | 12 | 249 | 552 | 35 | 0/0/0 | 4 | 1 | 0 | — | static |

Totals: 0 image + 4 text/list = 4 containers (`containerTotalNum: 4`); no `zOrderIndex`; capture = `list`. 3 rows visible ((128 − 8) / 40), ≤ 3 items.

**Item format** (one line, ≤ 63 UTF-8 bytes): `{duration} · {lines} · {walk} a pie · lleg. {hh:mm}`, from `Itinerary.durationS`, the `SUBWAY` legs' `line`, the summed walk time and `arrival`. Walk-only itineraries: `23min · a pie · 1,8km · lleg. 22:06`. `[!]` prefix when an active `ServiceAlert` matches a line of the itinerary. Bare line codes (`L3 » L5`, no brackets) save width in this row-only context. Order = planner order (fastest first).

**`detail`.** Line 1: most severe alert touching any option (`[!] L4: frecuencia reducida`), else empty. Line 2: attribution with update time (`Fuente: TMB · act. 21:43`), required by the TMB terms (cite source and date of last update); `Fuente: Transitous · act. {hh:mm}` when the plan came from the Transitous fallback (`source` `transitous` or `merged`). The list does not report highlight moves, so `detail` cannot follow the selection; everything per option lives in the item string.

| Gesture | Result |
|---|---|
| Click | Start the highlighted itinerary (`READY` → `WALK`): S4; S6 if already within 300 m of the entrance. If the plan is older than 2 min, re-plan first (S3 loading) |
| Double-tap | Back to S2 (S1 when the destination came from the phone) |
| Swipe | Firmware highlight |
| Long press | Re-plan now (S3 loading) |

**Menu:** none.

**Edge states.** No itineraries → S12 error (`Sin rutas para este destino`). Offline → S12 offline. Stale plan (> 60 s TTL) is only refreshed on start.

**Loading variant (`PLANNING`).** While `/plan` is in flight, S3 is a card-family page (a list needs real items): `evt` (1, z1), `hdr` (2, z2) `Rutas a Sagrada Família`, `title` (4, z3) `Buscando rutas...` at `textColor` 4, `foot` (7, z4) `Doble: cancelar` at `textColor` 1, using the card-family geometry of [S12](#s12-system-system-states). 4 containers, 0 images, capture = `evt`. Double-tap cancels (`back` → `IDLE`) and returns to S2. The result rebuilds into the list layout above.

**Re-plan variant (mid-journey).** When the engine re-plans during a journey ([navigation engine §8.3](./navigation-engine.md#83-re-plan-plan-only-when-the-departure-is-lost)) or the user picks menu item 2 on S6–S10, results appear in the same list layout with `hdr` `Otra ruta a {place}` and `foot` `Clic: cambiar · Doble: seguir igual`. Guidance on the old itinerary keeps running underneath. Click switches to the chosen option (rebuild into its state's screen); double-tap keeps the current route and returns to the navigation screen. Automatic re-plan results are announced first by the P2 banner `Otra ruta disponible · Menú: Recalcular` ([§11](#11-alert-presentation-and-priority)); S3 opens only when the user then picks menu item 2, so a re-plan never steals the screen mid-walk. Menu item 2 on S6–S10 opens it directly (after S3 loading).

*Implemented (slice 10):* the flags and the `detail` alert line come from the engine's §16 matching per option (`optionAlerts` in `glasses/view.ts`; log `route-options options|replan flags=1,1,0`). The re-plan variant is the engine's `replan` sub-state shown over the navigation screen while `replan.show`: its loading card is the S3 loading layout with the re-plan title (`Otra ruta a {place}`, view flag `replan`), then the list (`routeOptions:replan`). Click switches (the menu tap guard applies, as on S4–S10; log `replan chosen=<id> lines= state=`), swipes track the highlight (on the loading card they only give the click feedback, and the list starts with the highlight and the tracked cursor on row 0), double-tap keeps the route (the options stay for menu item 2 for 2 min). A re-plan that finds nothing closes the list with the P4 banner `Sin otra ruta · sigue la actual` (5 s). No menu on either variant. Results the user is not looking at (an automatic re-plan, or a list closed while loading) raise the P2 `Otra ruta disponible · Menú: Recalcular` (log `alert=other_route replan=1 shown=1`), except while a P2 `… · Menú: Recalcular` is already up or waiting (`shown=0`); opening the list clears it. Like S5, the list over the journey closes (options kept) when the engine state changes or the S8 get-off P1 fires (engine `closeReplanList`), so time-critical screens and banners are never hidden behind it.

---

### S4 `walk`: Walking navigation

**Purpose.** Turn-by-turn walking, following the reference layout: top-left clock + walk mode, top-right remaining distance + duration, bottom-left turn arrow + distance + street, bottom-right heading-up minimap.

The mockup shows a walk-only trip (as in the reference). On a walk leg towards the metro the header right shows the remaining distance and time **of the current walk leg** (to the station entrance); the trip's arrival time is on S5 and the transit screens.

```text
y\x  0       64      128     192     256     320     384     448     512   576
    +------------------------------------------------------------------------+
  0 |                                                                        |
 16 |  21:43  a pie                                            1,8km  23min  |
 32 |                                                                        |
 48 |  Luego → C/ d'Aragó                                                    |
 64 |                                                                        |
 80 |                                                                        |
 96 |                                                                        |
112 |                                                                        |
128 |                                                                        |
144 |                                    :··································:|
160 |                                    :        ╲     ·       ╱           :|
176 |                                    :         ╲    ·     ╱             :|
192 |                                    :──────────╲───·───╱────           :|
208 |  :······:                          :            ╲ ·  │                :|
224 |  :◀━━━┓ :  200m                    :              ▲  │                :|
240 |  :    ┃ :                          :              │  │                :|
256 |  :    ┃ :  C/ de Mallorca          : minimap 288x144 (course-up)      :|
272 |  :······:                          :··································:|
    +------------------------------------------------------------------------+
```

| ID | containerName | Type | x | y | w | h | Border w/c/r | Pad | textColor | Capture | z | Updated by |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | `evt` | text | 0 | 0 | 576 | 288 | 0/0/0 | 0 | — | 1 | 1 | never (content `" "`) |
| 2 | `hdr` | text | 12 | 4 | 552 | 35 | 0/0/0 | 4 | 3 | 0 | 2 | upgrade ≤1/s |
| 3 | `banner` | text | 12 | 40 | 552 | 35 | 0/0/0 | 4 | 2 | 0 | 3 | upgrade (card / alert, textColor 2↔4) |
| 5 | `main` | text | 12 | 76 | 552 | 62 | 0/0/0 | 4 | 4 | 0 | 4 | upgrade (empty on S4) |
| 8 | `instr` | text | 88 | 214 | 196 | 62 | 0/0/0 | 4 | 4 | 0 | 5 | upgrade ≤1/s |
| 11 | `arrow` | image | 16 | 214 | 64 | 64 | — | — | — | 0 | 6 | image, on maneuver change |
| 12 | `minimap` | image | 288 | 144 | 288 | 144 | — | — | — | 0 | 7 | image, ≤1 per 3 s |

Totals: 2 image + 5 text/list = 7 containers (`containerTotalNum: 7`); `zOrderIndex` on every container; capture = `evt`. `main` is declared empty (`" "`) so S4 ↔ S6 needs no rebuild.

**Turn arrow: image or glyph?** Recommendation: **a 64 × 64 image sprite**, with the text glyph as fallback.

| Option | Pros | Cost |
|---|---|---|
| **Image sprite (recommended)** | Big, bold arrow like the reference; real turn shapes (90°, 135°, U-turn, stairs, station in/out); 13 sprites pre-rendered and PNG-encoded once at start | ~112 ms per send (2 KB of 4-bit data), only when the next maneuver's type/direction changes: typically 1–2 sends/min, capped at 6/min. Uses 1 of 4 image slots |
| Glyph in text (`←` in `instr`) | No image channel use; survives image-channel failure; zero extra latency | Same size as body text (one 27 px line, about 15 px wide), 8 directions only, no stairs/station shapes, easy to miss at a glance |

Why the image is worth it: the arrow is the one element read at a glance while walking, and at ~1–2 sends per minute it costs < 1 % of channel time. The glyph stays as the fallback in S4t ([§13](#13-text-only-fallback-mode)), so a broken image channel never removes the direction.

**Minimap.** z16 (≈ 1.79 m/px → ≈ 516 × 258 m). Heading-up when the engine reports `headingSource` `gps` or `compass`, north-up when `none` (priority: GPS course at ≥ 1 m/s → opt-in phone compass → north-up; [navigation engine §6](./navigation-engine.md#6-heading-strategy)). The `N` tick on the edge shows which: fixed at the top = north-up. User `▲` at (144, 108) so ~70 % of the view is ahead when heading-up; a `●` dot at the centre when north-up. Route ahead dotted at full brightness, passed route not drawn, streets as thin dim lines, next maneuver point as a small ring. No labels (unreadable at this size; streets are named in text). Redraw only when the user moved > 4 px or the heading changed > 6°, at most once per 3 s.

*Implemented (slice 9, `map/minimap.ts`, `runtime/map-frames.ts`):* streets from the ICGC `transportation` layer at grey levels 1–3 (major / busway 3 px at 3, minor 2 px at 2, paths 1 px at 1; curb lines, sidewalks and tunnels not drawn), a dim heading cone (level 1, ±24°, 44 px) ahead of the `▲`, the route ahead as 5 px dashes at level 15 with a black halo (dashes anchored to the ground, so they do not crawl as the user walks), the next maneuver as a ring, the S6 entrance as a framed `M`, the `N` tick at level 6 where north meets the edge. Simulator 0.9.5 shows image levels ≥ 9 at full alpha and level 1 at alpha 96, so the hierarchy uses levels 1–3 for context and 15 for the route and markers. The first frame of a visit is drawn at once; later frames follow the rule above, or a scene change (route, heading mode, frozen marker, entrance, next maneuver), and never when stationary. GPS lost: one frame with the hollow marker, then no sends.

**Updates.**

| Element | Trigger | Mechanism |
|---|---|---|
| `hdr` clock, remaining distance/time | each fix (≤ 1/s), only if the text changed | upgrade |
| `instr` distance | each fix, rounded per [§5](#5-formats-numbers-time-names) | upgrade |
| `instr` street, `arrow` | next maneuver changes | upgrade + image |
| Maneuver stages | `far` straight arrow + current street; `prepare` (200 m) turn arrow + target street; `near` (50 m) banner shows the full instruction at `textColor` 4; `now` (15 m / 5 s) `Ahora` | upgrade (+ arrow image at `far` → `prepare`) |
| `banner` | swipe card, alerts | upgrade (`textColor` 2 for cards, 4 for alerts) |
| `minimap` | 4 px / 6° thresholds, ≤ 1 per 3 s | image |

**Banner cards** (swipe cycles; default is the first):

1. Next maneuver preview: `Luego → C/ d'Aragó`
2. Full instruction: `Gira a la izquierda en C/ de Mallorca` (an unnamed street, e.g. OTP `bogusName`, reads `Gira a la izquierda en la calle` / `Turn left onto the street`; a name is never invented)
3. Arrival: `Lleg. 22:06 · Sagrada Família`
4. Next train for the upcoming metro leg (only if one follows): `[L3] Drassanes ~21:52` (scheduled; no polling in S4)

| Gesture | Result |
|---|---|
| Click | S5 overview. Within 50 m of the destination on the last leg: confirms arrival → S11 |
| Double-tap | S1 (journey continues; `▶ Continuar` at the top) |
| Swipe down / up | Next / previous banner card (cycles: after card 4, or 3 when no metro follows, comes card 1) |
| Long press | Banner card 2 (full instruction) at `textColor` 4 for 5 s + location refresh |

Implementation notes (slice 5): swipes move `ui.card` (logged `card=<n>`) and never a list highlight; long press sends the engine `repeat` event and the answer is a P5 banner with the full instruction of the next maneuver (the arrival when none is left) at `textColor` 4 for 5 s, so a P2–P4 banner keeps priority. When a P2–P4 banner holds the slot (`Recalculando...`, `Fuera de ruta`, `Da la vuelta`, `Sin ruta nueva`, a P3 departure banner) or its dwell would delay a P5, the repeat is **not queued** (it would surface seconds later with a stale instruction): the press gets the click feedback instead and logs `alert=repeat shown=0`. The "No heading" row: the cardinal first instruction and the P7 `walk.startHint` banner follow the engine's `departCue` (navigation-engine §6.1 row 3, `DEPART_CUE_M` 30 m; log `start-hint=1|0`). When the cue is too wide for the `instr` street line next to the arrow it takes both `instr` lines, broken before the street's preposition (`Ve hacia el SE` / `por C/ de Tarragona`); the distance line gives way (the header keeps the remaining distance) rather than cutting the street name. The "location refresh" part is not implemented (the stream already runs at 1 s in `WALK`). Simulator 0.9.5 delivers no long press (testing §4.0); the path is covered by `tests/unit/runtime/reroute.test.ts`.

**Menu:** items 1–5 ([§10](#10-contextual-menu)).

**Edge states.**

| State | Presentation |
|---|---|
| Weak GPS (accuracy > `FIX_MAX_ACCURACY_M`, 50 m) | Banner info card `GPS débil ±65m` (P7); values keep updating but maneuver stages do not fire on degraded fixes; minimap keeps drawing |
| GPS lost (no good fix for `FIX_LOST_S`, 15 s) | `instr` dims to `textColor` 2, banner `Sin GPS · hace 15s` (P7), minimap frozen (no sends), user marker hollow |
| No heading (standing still, no compass) | Minimap north-up, `●` user dot; at the start of a leg banner `Empieza a caminar · se orientará solo`; the first instruction uses a cardinal (`Ve hacia el NE por C/ de Mallorca`) |
| Walking the wrong way (heading > 120° off the route bearing for 10 m, GPS heading only), or walking back ≥ 20 m along the route | Arrow sprite U-turn, banner `Da la vuelta` (P4); `instr` keeps the next maneuver's distance and street; no reroute unless off-route (walking back 30 m counts as off-route) |
| Off route (> max(25 m, accuracy) for ≥ 4 s) | Banner `Fuera de ruta` (P4) while a reroute is held back (15 s rate limit, back-off) → `Recalculando...` while the `/walk` is in flight (when allowed at once, `Fuera de ruta` is skipped); arrow becomes the direct-bearing arrow to `leg.to` and `instr` shows the straight-line distance, dimmed, until the new route arrives; at most one automatic reroute per 15 s |
| Reroute failed (timeout 8 s or error) | Old route kept; banner `Sin ruta nueva · sigue la flecha` (P4) with the direct-bearing arrow; retries back off 15 → 30 → 60 s; the banner stays until back on route (at least 5 s) |
| Menu Reroute within 5 s of the last reroute | Banner `Recalculando en {n}s` (P4, 3 s), no request |
| Derived maneuvers (`/walk` failed, turns from the route shape) | Distance prefixed with `~` (`~120m`), street line empty |
| Departure at risk on the walk to a station | P3 banner (`Vas justo` / `Corre para llegar` / `Lo pierdes · siguiente 22:14`), scheduled times with `~` ([§11](#11-alert-presentation-and-priority)) |
| Within 300 m of the planned station entrance | S6 (same family, no rebuild) |
| Within 20 m of the destination | S11 |
| Image channel failure | Text-only layout S4t ([§13](#13-text-only-fallback-mode)) |
| Phone setting *Minimap* off | Same page without `minimap` (6 containers, 1 image); S5 still opens on click |

---

### S5 `overview`: Overview map

**Purpose.** On-demand full-screen north-up map of the remaining route, like the reference overview, with arrival time in the header.

**Container math.** The header stays in its normal row (y 4–39) and the map is a 2 × 2 grid of **288 × 124** tiles below it (y 40–288), so text never sits on map pixels and only `evt` overlaps other containers. 4 images + 2 text = 6 containers.

```text
y\x  0       64      128     192     256     320     384     448     512   576
    +------------------------------------------------------------------------+
  0 |                                                                        |
 16 |  21:43  a pie                               Lleg. 22:06  1,8km  23min  |
 32 |:··································::··································:|
 48 |:  ╲   │     ╱                     ::   │        ╲                     :|
 64 |:   ╲  │   ╱    · · ·              ::───┼─────────╲────                :|
 80 |:────╲─┼─╱──────·                  ::   │   ○       ╲                  :|
 96 |:     ╲│╱     ▼ ·                  ::   │            ╲                 :|
112 |:      ┼──────·                    ::───┼──────────────                :|
128 |:      │      ·                    ::   │                              :|
144 |:                                  ::                                  :|
160 |:··································::··································:|
176 |:      │      · · · · · ·          ::· · · · ·   ╱                     :|
192 |:──────┼────────────────·          ::────────·──╱───                   :|
208 |:      │       │                   ::        ·  │                      :|
224 |:      │       │                   ::        ◎  │                      :|
240 |:      │       │                   ::           │                      :|
256 |:                                  ::                                  :|
272 |:··································::··································:|
    +------------------------------------------------------------------------+
```

| ID | containerName | Type | x | y | w | h | Border w/c/r | Pad | textColor | Capture | z | Updated by |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | `evt` | text | 0 | 0 | 576 | 288 | 0/0/0 | 0 | — | 1 | 1 | never (content `" "`) |
| 21 | `tileNW` | image | 0 | 40 | 288 | 124 | — | — | — | 0 | 2 | image |
| 22 | `tileNE` | image | 288 | 40 | 288 | 124 | — | — | — | 0 | 3 | image |
| 23 | `tileSW` | image | 0 | 164 | 288 | 124 | — | — | — | 0 | 4 | image |
| 24 | `tileSE` | image | 288 | 164 | 288 | 124 | — | — | — | 0 | 5 | image |
| 2 | `hdr` | text | 12 | 4 | 552 | 35 | 0/0/0 | 4 | 3 | 0 | 6 | upgrade ≤1/s |

Totals: 4 image + 2 text/list = 6 containers (`containerTotalNum: 6`); `zOrderIndex` on every container (unique 1–6, `evt` at the back; `zOrderIndex` affects rendering only, input still goes to `evt`); capture = `evt`. Image sizes 288 × 124 are within 20–288 × 20–144.

*Alternative considered:* four 288 × 144 tiles covering the whole canvas with `hdr` overlapping on top (`hdr` z above the tiles, an earlier architecture sketch) and a black band baked into the top 40 px of `tileNW`/`tileNE`. Also valid (6 containers, unique `zOrderIndex` 1–6 with `hdr` = 6), but it sends ~11 KB of black pixels per full refresh, and since there is no background fill the header becomes unreadable over map lines if the band is ever wrong. Rejected; the header-above layout is the reference look anyway (header row, map below).

**Header.** Walk-only trip: `Lleg. {hh:mm}  {distance}  {duration}`. Multimodal trip: `Lleg. {hh:mm}  {duration}`.

**Rendering.** North-up, fitted to the remaining route plus the user (zoom level 0), z15 or z16 around the user (levels 1–2). Walk legs dotted (as in the reference), metro legs solid 2 px with `○` at transfer stations, user `▲`/`▼` pointing along the course (dot when no heading), destination `◎`. Rendered as one 576 × 248 canvas, split into four tiles.

*Implemented (slice 9, `map/overview.ts`):* streets are drawn only at a display zoom ≥ 13.5 (tiles z14–16; lower zooms would fetch ICGC tiles of 150–400 KB each), so a whole multimodal trip at zoom 0 shows the route alone and swipe up adds the streets. At levels 1–2 the user sits at the centre of the quadrant that faces the route ahead, not at the canvas centre: the centre is the corner of all four tiles, so every step would change all four. The viewport is pinned while the user stays inside the canvas (zoom 0) or ≥ 40 / 24 px from its edges (zoom 1–2), so a live refresh changes only the tiles where the marker was and is; it refits on a zoom or route change, on page entry, or when the user nears the edge.

**Map credit.** `tileSE` carries the OSM/ICGC credit drawn into its bottom-right corner (small pixel text, ~8 px high, mid grey): `ICGC · © OSM` (`overview.credit.icgc`), or `OFM · © OSM` when OpenFreeMap tiles are in use (`overview.credit.ofm`). It is part of the tile image, not a text container, so no text sits on map pixels. Full credits: the boot card ([S12](#s12-system-system-states) `boot` variant, the attribution splash) and the phone Licences screen.

**Updates.** On open: 4 sends, tile containing the user first (~0.8 s total). While moving: only the tile(s) where the user marker was and is, ≤ 1 tile per 10 s (engine cadence for the overview), least-recently-refreshed first; stationary: none. Zoom: 4 sends. `hdr`: upgrade.

*Implemented (slice 9):* a refresh ≥ 10 s after the last frame when the marker moved > 4 screen px or turned > 6°; the changed tiles go (the `overview frame … changed=` log names them, the session's FNV dedupe skips the rest), the user's tile first (`imagePriority`); none when the median image send is > 1.5 s. Swipe up / down zooms (`overview zoom=<n>`, ≤ 1 per 2 s, with the click feedback while the new tiles are drawn; a swipe at the limit, too soon, or when the global image cap (§12) has no room for the 4 tile sends gives the click feedback only: `overview zoom held reason=cap`). Every opening of S5 starts at zoom 0. On S5t swipes only give the click feedback (nothing to zoom). The edge-state auto-return below is implemented in `RoutexApp.syncOverview` (log `overview auto-return reason=<alert|maneuver|moving>`): a P1–P4 banner or a next maneuver within `ANNOUNCE_NEAR_M` (50 m) that comes up *while S5 is open* (one already up when S5 was opened does not close it), or 20 s of engine time since the opening or the last zoom with a speed ≥ 1 m/s. An engine state change (S4 → S6, REROUTING) also closes S5. Dev `overviewReturn=off` disables the auto-return (HUD scenarios that hold S5 while walking).

| Gesture | Result |
|---|---|
| Click | Back to the screen it came from (S4 or S6) |
| Double-tap | Same as click |
| Swipe up / down | Zoom in / out (3 levels; ≤ 1 zoom per 2 s) |
| Long press | Back to S4/S6 with the full-instruction card |

**Menu:** items 1–5; item 1 returns to S4/S6.

**Edge states.** Auto-return to S4/S6 after 20 s while moving (speed ≥ 1 m/s), when the next maneuver is < 50 m away, or when any P1–P4 alert fires (S5 has no banner slot). No fix: user marker drawn hollow at the last position. Image channel failure: text overview S5t ([§13](#13-text-only-fallback-mode)).

---

### S6 `approach`: Approaching station

**Purpose.** Within ~300 m of the planned station entrance: which entrance to take, live arrivals, and the "only just / hurry" warning. Same containers as S4 (walk family): S4 → S6 is text upgrades only.

```text
y\x  0       64      128     192     256     320     384     448     512   576
    +------------------------------------------------------------------------+
  0 |                                                                        |
 16 |  21:43  a pie                                              150m  2min  |
 32 |                                                                        |
 48 |  Vas justo · tren en 3min                                              |
 64 |                                                                        |
 80 |  [L3] → Trinitat Nova                                                  |
 96 |                                                                        |
112 |  3min · 7min · 12min                                                   |
128 |                                                                        |
144 |                                    :··································:|
160 |                                    :      │                           :|
176 |                                    :──────┼──[M]──────────            :|
192 |                                    :      │   ·                       :|
208 |  :······:                          :      │   ·                       :|
224 |  :  ▲   :  150m                    :      │   ▲                       :|
240 |  :  ┃   :                          :      │                           :|
256 |  :  ┃   :  Entrada Rambla          : minimap + entrance [M]           :|
272 |  :······:                          :··································:|
    +------------------------------------------------------------------------+
```

| ID | containerName | Type | x | y | w | h | Border w/c/r | Pad | textColor | Capture | z | Updated by |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | `evt` | text | 0 | 0 | 576 | 288 | 0/0/0 | 0 | — | 1 | 1 | never (content `" "`) |
| 2 | `hdr` | text | 12 | 4 | 552 | 35 | 0/0/0 | 4 | 3 | 0 | 2 | upgrade ≤1/s |
| 3 | `banner` | text | 12 | 40 | 552 | 35 | 0/0/0 | 4 | 2 (4 for alerts) | 0 | 3 | upgrade (card / alert, textColor 2↔4; same container as S4) |
| 5 | `main` | text | 12 | 76 | 552 | 62 | 0/0/0 | 4 | 4 | 0 | 4 | upgrade (poll 15–20 s) |
| 8 | `instr` | text | 88 | 214 | 196 | 62 | 0/0/0 | 4 | 4 | 0 | 5 | upgrade ≤1/s |
| 11 | `arrow` | image | 16 | 214 | 64 | 64 | — | — | — | 0 | 6 | image, on maneuver change |
| 12 | `minimap` | image | 288 | 144 | 288 | 144 | — | — | — | 0 | 7 | image, ≤1 per 3 s |

Totals: 2 image + 5 text/list = 7 containers (`containerTotalNum: 7`); `zOrderIndex` on every container; capture = `evt`. `main` (y 76–138) ends above the minimap (y 144).

**Content.**

| Container | Content | Source |
|---|---|---|
| `hdr` right | Distance and time to the entrance | walk leg |
| `main` line 1 | `[L3] → Trinitat Nova` (line + headsign of the planned leg) | `Leg.line`, `Leg.headsign` |
| `main` line 2 | Up to 3 departures: `3min · 7min · 12min`; `~` per value when `Arrival.realtime` is false | `GET /realtime/metro/:stationCode` (TMB iMetro) or `/realtime/fgc/:stopId`, polled every `REALTIME_POLL_S` (20 s; 15 s when the target departure is < 3 min away) while on S6. Only arrivals matching the leg's line + headsign |
| `instr` | `150m` / `Entrada Rambla` (entrance name; the bare name `Rambla` when the prefixed form does not fit the 188 px box, then `pxTruncate`; kind on the banner card) | `Leg.entrance`, else the engine's entrance pick from `StationExit[]` |
| `arrow` | Next maneuver; `enter_station` sprite at the entrance | walk leg |
| `minimap` | As S4, plus the entrance as a small `[M]` square | — |
| `banner` | P2/P3 alerts at `textColor` 4; otherwise default card at 2 | — |

**Banner cards:** 1 `Entra por: Rambla (escalera mecánica)` (kind from `StationExit.kind`; `ascensor` when `kind = elevator` or `accessible = true`), 2 next maneuver, 3 full instruction, 4 arrival `Lleg. 22:09 · Sagrada Família`. Within `UNDERGROUND_RADIUS_M` (60 m) of the entrance card 1 becomes `Clic: ya estoy dentro` so the click action is visible when it matters. The `approach` alert on entry shows card 1 at `textColor` 4 for 4 s.

**"Only just / run".** The engine computes the status from the tracked departure and the walk ETA to the platform (entrance ETA + `STATION_ACCESS_S`, 90 s) ([navigation engine §14](./navigation-engine.md#14-only-just--run)); the HUD maps it to the P3 banner:

| Engine status | Condition (summary) | Banner (ES) | Banner (EN) |
|---|---|---|---|
| `ok` | slack ≥ 60 s | — (default card) | — |
| `only_just` | 0 ≤ slack < 60 s | `Vas justo · tren en 3min` | `Only just · train in 3min` |
| `run` | missed at walking pace, reachable at a jog, ≤ 600 m | `Corre para llegar · tren en 2min` | `Run to make it · train in 2min` |
| `missed` | otherwise | `Lo pierdes · siguiente 22:14` | `You'll miss it · next 22:14` |

On `missed` the tracked train moves to the next departure automatically (confirming the rule [testing](./testing.md) left open) and `main` follows it; without real time the next departure is the engine's headway estimate and the banner reads `Lo pierdes · siguiente ~22:14`. With a real-time list that has no later train the banner reads `Lo pierdes · sin más trenes conocidos` (`alert.missedNoNext`). A scheduled target keeps the banner with `~` before the minutes (`Vas justo · tren en ~4min`). The walk ETA uses the user's measured pace (`v_eta`), not only the plan speed. The status comes from the engine with its hysteresis (slice 4); the view no longer computes it. If that delays arrival by > `REPLAN_DELAY_S` (10 min) or nothing comes within `MAX_WAIT_S` (20 min), the banner becomes `Otra ruta disponible · Menú: Recalcular` (P2). Menu item 3 (`Siguiente tren`) cycles the target forward manually. The copy is calm and informational: no flashing, no countdown in seconds.

| Gesture | Result |
|---|---|
| Click | "I'm inside / on the platform" → S7 (`confirm`) |
| Double-tap | S1 (journey continues) |
| Swipe down / up | Cycle banner cards |
| Long press | Full-instruction card + immediate real-time refresh |

**Menu:** items 1–5.

**Edge states.**

| State | Presentation |
|---|---|
| Auto entry to S7 (underground heuristic) | Last good fix within 60 m of the entrance, then GPS lost or degraded for ≥ 15 s; or 90 s (`STATION_ACCESS_S`) since that fix |
| Moved > 400 m from the entrance | Back to S4 (hysteresis) |
| Real-time missing (iMetro has no L9/L10 predictions, Verified 2026-12-04; unattributed FGC trips; errors) | One scheduled time with `~` (the itinerary's departure, or the engine's target after a miss / menu 3); the engine's headway estimates are not listed ([navigation engine §14.3](./navigation-engine.md#143-offering-the-next-train-or-an-alternative)) |
| Real-time stale (`stale: true` or fetched > 45 s ago) | Values keep counting down locally, dimmed to `textColor` 2 with `~`; > 3 min old → replaced by schedule |
| No entrance data | `instr` line 2 = station name (`Drassanes`), arrow to the station centroid |
| Offline | Banner info `Sin conexión · datos guardados`; schedule with `~` |

---

### S7 `platform`: Platform / waiting

**Purpose.** In the station, waiting: line, direction, countdown, stops to ride. Text only (no GPS underground).

```text
y\x  0       64      128     192     256     320     384     448     512   576
    +------------------------------------------------------------------------+
  0 |                                                                        |
 16 |  21:43  [L3]                                              Lleg. 22:09  |
 32 |                                                                        |
 48 |                                                                        |
 64 |                                                                        |
 80 |  [L3] → Trinitat Nova                                                  |
 96 |                                                                        |
112 |                                                                        |
128 |  Próximo: 2min                                                         |
144 |  luego 6min · 11min                                                    |
160 |                                                                        |
176 |                                                                        |
192 |  4 paradas · baja en Diagonal                                          |
208 |                                                                        |
224 |  TMB · act. 21:52                                                      |
240 |                                                                        |
256 |  Clic: ya en el tren                                                   |
272 |                                                                        |
    +------------------------------------------------------------------------+
```

| ID | containerName | Type | x | y | w | h | Border w/c/r | Pad | textColor | Capture | z | Updated by |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | `evt` | text | 0 | 0 | 576 | 288 | 0/0/0 | 0 | — | 1 | 1 | never (content `" "`) |
| 2 | `hdr` | text | 12 | 4 | 552 | 35 | 0/0/0 | 4 | 3 | 0 | 2 | upgrade (clock, ETA) |
| 3 | `banner` | text | 12 | 40 | 552 | 35 | 0/0/0 | 4 | 4 | 0 | 3 | rebuild when border toggles; else upgrade |
| 4 | `title` | text | 12 | 76 | 552 | 35 | 0/0/0 | 4 | 4 | 0 | 4 | upgrade |
| 5 | `main` | text | 12 | 112 | 552 | 62 | 0/0/0 | 4 | 4 | 0 | 5 | upgrade (countdown 1 s, poll 15–20 s) |
| 6 | `detail` | text | 12 | 184 | 552 | 62 | 0/0/0 | 4 | 2 | 0 | 6 | upgrade (swipe cycles card) |
| 7 | `foot` | text | 12 | 249 | 552 | 35 | 0/0/0 | 4 | 1 | 0 | 7 | upgrade |

Totals: 0 image + 7 text/list = 7 containers (`containerTotalNum: 7`); `zOrderIndex` on every container; capture = `evt`. Same container set for S7–S10.

**Content.** `title` = line badge + headsign. `main` = tracked departure (`Próximo: 2min`, `ahora`) and the next two (`luego 6min · 11min`), from the real-time poll (`REALTIME_POLL_S`: 20 s, 15 s under 3 min). The tracked train is the engine's `targetDeparture`; it is locked and only moves on menu item 3 or if it vanishes from the feed. Without real-time a single value carries `~` (`Próximo: ~10min`, no `luego` line: later trains would only be headway estimates) and `detail` line 2 reads `Horario programado` instead of the source line. `Arrival.platform` (FGC stop id) and `track` (TMB `codi_via` 1/2) are not shown: neither is a sign a rider sees.

**`detail` cards** (swipe): 1 `4 paradas · baja en Diagonal` / `TMB · act. 21:52`; 2 exit to use at the alighting station `Salida: Provença (ascensor)` (from `Leg.exit` of the last metro leg); 3 `Lleg. 22:09 · Sagrada Família`.

| Gesture | Result |
|---|---|
| Click | "I'm on the train" → S8 |
| Double-tap | S1 (journey continues) |
| Swipe down / up | Cycle `detail` cards |
| Long press | Re-show `Baja en Diagonal` in the banner 5 s + immediate real-time refresh |

**Menu:** items 1–5 (item 1 opens the text overview, S5t layout, because there is no position to draw).

**Edge states.**

| State | Presentation |
|---|---|
| Tracked train departed + `BOARD_GRACE_S` (30 s) without a click | Engine assumes boarding (`boarded = assumed`) → S8 with the assumed marker ([S8](#s8-onboard-on-board)). If the user is still on the platform, menu item 3 within `UNDO_BOARD_S` (120 s) returns here, tracking the next train |
| Real-time missing / stale | As S6: `~` values, dimmed when stale |
| Route-breaking alert on this line | P2 banner `[!] L4: sin servicio · Menú: Recalcular` |
| Offline underground | Schedule with `~`, `detail` line 2 `act. hace 4min` |
| Only just on the platform | Not shown: the user is already there; the countdown says it all |

---

### S8 `onBoard`: On board

**Purpose.** Next stop, stops remaining, progress bar, and the "get off at the next stop" alert.

Normal state:

```text
y\x  0       64      128     192     256     320     384     448     512   576
    +------------------------------------------------------------------------+
  0 |                                                                        |
 16 |  21:43  [L3]                                              Lleg. 22:09  |
 32 |                                                                        |
 48 |                                                                        |
 64 |                                                                        |
 80 |  Próxima: Passeig de Gràcia                                            |
 96 |                                                                        |
112 |                                                                        |
128 |  2 paradas → Diagonal                                                  |
144 |  ━━━━━━━○──────                                                        |
160 |                                                                        |
176 |                                                                        |
192 |  Baja en Diagonal ~22:01                                               |
208 |                                                                        |
224 |  Salida: Provença (ascensor)                                           |
240 |                                                                        |
256 |  Clic: siguiente parada                                                |
272 |                                                                        |
    +------------------------------------------------------------------------+
```

Get-off alert (P1, after a rebuild that adds the border):

```text
y\x  0       64      128     192     256     320     384     448     512   576
    +------------------------------------------------------------------------+
  0 |                                                                        |
 16 |  21:43  [L3]                                              Lleg. 22:09  |
 32 | ╭────────────────────────────────────────────────────────────────────╮ |
 48 | │▼ Bájate en la próxima: Diagonal                                    │ |
 64 | ╰────────────────────────────────────────────────────────────────────╯ |
 80 |  Próxima: Diagonal                                                     |
 96 |                                                                        |
112 |                                                                        |
128 |  1 parada → Diagonal                                                   |
144 |  ━━━━━━━━━━○───                                                        |
160 |                                                                        |
176 |                                                                        |
192 |  Luego cambia a [L5]                                                   |
208 |                                                                        |
224 |  Salida: Provença (ascensor)                                           |
240 |                                                                        |
256 |  Clic: ya bajé                                                         |
272 |                                                                        |
    +------------------------------------------------------------------------+
```

| ID | containerName | Type | x | y | w | h | Border w/c/r | Pad | textColor | Capture | z | Updated by |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | `evt` | text | 0 | 0 | 576 | 288 | 0/0/0 | 0 | — | 1 | 1 | never (content `" "`) |
| 2 | `hdr` | text | 12 | 4 | 552 | 35 | 0/0/0 | 4 | 3 | 0 | 2 | upgrade (clock, ETA) |
| 3 | `banner` | text | 12 | 40 | 552 | 35 | 0/0/0 → **2/15/6** (alert) | 4 → **2** | 4 | 0 | 3 | rebuild when border toggles; else upgrade |
| 4 | `title` | text | 12 | 76 | 552 | 35 | 0/0/0 | 4 | 4 | 0 | 4 | upgrade |
| 5 | `main` | text | 12 | 112 | 552 | 62 | 0/0/0 | 4 | 4 | 0 | 5 | upgrade (progress) |
| 6 | `detail` | text | 12 | 184 | 552 | 62 | 0/0/0 | 4 | 2 | 0 | 6 | upgrade (swipe cycles card) |
| 7 | `foot` | text | 12 | 249 | 552 | 35 | 0/0/0 | 4 | 1 | 0 | 7 | upgrade |

Totals: 0 image + 7 text/list = 7 containers (`containerTotalNum: 7`); `zOrderIndex` on every container; capture = `evt`. Alert banner height: 27 + 2 × (2 + 2) = 35.

**Progress model.** Underground there is no GPS: the engine dead-reckons progress from the boarding time and the leg's scheduled stop times ([navigation engine §11](./navigation-engine.md#11-on-board-progress-estimation)), re-anchored by every click and nudged by a sparse real-time query for the next station once a minute (`ONBOARD_POLL_S`, when the network answers). Estimated values carry `~`. Nothing on S8 waits for the network.

**Progress bar.** Two cells per stop-to-stop gap plus one (`2·(stops − 1) + 1`), capped at 20 cells: `━` travelled, `○` current position (at or between stops), `─` remaining. Width checked with `getTextWidth` against 544 px.

**`detail` cards** (swipe): 1 `Baja en Diagonal ~22:01` / exit preview (`Salida: Provença (ascensor)`) or the next change (`Luego cambia a [L5]`); 2 remaining stop names (`Pg. de Gràcia · Diagonal`, truncated); 3 `Lleg. 22:09 · Sagrada Família`.

**Get-ready hint.** At 2 stops remaining the banner shows `Prepárate · bajas en 2 paradas` at `textColor` 3 (P5, upgrade, no border).

**Get-off alert.** Fires once when the train departs the stop before the alighting stop (estimated; at boarding for a one-stop ride). Rebuild with the bordered banner `▼ Bájate en la próxima: Diagonal` (transfer: `▼ Bájate en la próxima · cambia a [L5]`); the flicker plus the border is the attention cue. `foot` becomes `Clic: ya bajé`. At the estimated arrival at the alighting stop the banner text becomes `▼ Bájate aquí: Diagonal` (upgrade). The engine auto-advances 30 s later (`ALIGHT_GRACE_S`) if there is no click. The next screen (S9/S10) is a rebuild anyway, which clears the border.

**Assumed boarding.** When the engine assumed boarding (train left, no click), `foot` reads `¿En el tren? Clic: sí` instead of `Clic: siguiente parada`, and every time carries `~` (the header too: `Lleg. ~18:37`; also for a timetable-only estimate and the get-off check). While menu item 3 can still undo it (`UNDO_BOARD_S`, 120 s) the banner shows the P5 cue `¿No subiste? Menú: Siguiente tren` (`textColor` 4, upgrade). It yields to any other P1–P5 banner (e.g. `Prepárate` raised in the same step on a short ride or on resume, which it would otherwise pre-empt and drop) and comes back for the time left once that one ends. The first click (or a stop advance) confirms, clears the banner and restores the normal footer. Menu item 3 within 120 s means "I missed it" → back to S7 on the next train. (Slice 6; runtime log `assumed-banner=1|0`, HUD scenario `s8-assumed`.)

| Gesture | Result |
|---|---|
| Click | `confirm`: "we are at the next stop now" (re-anchors the timeline); while the get-off alert shows: "I'm off" → S9 (transfer) or S10 (exit); while boarding is assumed: confirms boarding |
| Double-tap | S1 (journey continues) |
| Swipe down / up | Cycle `detail` cards |
| Long press | Re-show the alighting instruction in the banner 5 s |

**Menu:** items 1–5. Item 3: within 120 s of an **assumed** boarding → back to S7 tracking the next train ("I missed it"); otherwise banner `Ya vas en el metro`.

**Edge states.** Cold restore (or a suspension gap) while on board → banner `Ruta reanudada · comprueba la parada` (P7, 4 s), every value with `~`, and `foot` asks to confirm the estimated stop: `¿Próxima correcta? Clic: sí` (`onboard.resumeCheck`; foot priority: `¿Ya bajaste?` > get-off `Clic: ya bajé` > this > assumed boarding > `Clic: siguiente parada`). The click confirms the estimate (no re-anchor; boarding becomes confirmed, the banner clears, log `resume-check=confirmed`); later clicks are "next stop" again. Until confirmed, the automatic alight waits 5 min past the estimated arrival instead of 30 s. If the restore finds the ride long over (`now` > estimated arrival + 5 min), the engine moves on to S9/S10 flagged assumed, and `foot` asks `¿Ya bajaste? Clic: sí`. (Slice 7; HUD scenario `resume-onboard`.) Missed alighting stop (a rare above-ground GPS fix shows a stop after it) → banner `¿Pasaste Diagonal? Menú: Recalcular` (P2). Service alert on this line: P6 info unless it is severe for a remaining leg (P2).

---

### S9 `transfer`: Transfer

**Purpose.** Change lines inside a station: which line and direction, corridor guidance, next trains.

```text
y\x  0       64      128     192     256     320     384     448     512   576
    +------------------------------------------------------------------------+
  0 |                                                                        |
 16 |  21:43  [L3] » [L5]                                       Lleg. 22:09  |
 32 |                                                                        |
 48 |                                                                        |
 64 |                                                                        |
 80 |  Cambia a [L5] → Vall d'Hebron                                         |
 96 |                                                                        |
112 |                                                                        |
128 |  Próximo [L5]: 3min                                                    |
144 |  luego 8min · 13min                                                    |
160 |                                                                        |
176 |                                                                        |
192 |  Sigue indicadores L5 · ~3min a pie                                    |
208 |                                                                        |
224 |  TMB · act. 21:58                                                      |
240 |                                                                        |
256 |  Clic: ya en el andén                                                  |
272 |                                                                        |
    +------------------------------------------------------------------------+
```

| ID | containerName | Type | x | y | w | h | Border w/c/r | Pad | textColor | Capture | z | Updated by |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | `evt` | text | 0 | 0 | 576 | 288 | 0/0/0 | 0 | — | 1 | 1 | never (content `" "`) |
| 2 | `hdr` | text | 12 | 4 | 552 | 35 | 0/0/0 | 4 | 3 | 0 | 2 | upgrade (clock, ETA) |
| 3 | `banner` | text | 12 | 40 | 552 | 35 | 0/0/0 | 4 | 4 | 0 | 3 | rebuild when border toggles; else upgrade |
| 4 | `title` | text | 12 | 76 | 552 | 35 | 0/0/0 | 4 | 4 | 0 | 4 | upgrade |
| 5 | `main` | text | 12 | 112 | 552 | 62 | 0/0/0 | 4 | 4 | 0 | 5 | upgrade (countdown 1 s, poll 15–20 s) |
| 6 | `detail` | text | 12 | 184 | 552 | 62 | 0/0/0 | 4 | 2 | 0 | 6 | upgrade (swipe cycles card) |
| 7 | `foot` | text | 12 | 249 | 552 | 35 | 0/0/0 | 4 | 1 | 0 | 7 | upgrade |

Totals: 0 image + 7 text/list = 7 containers (`containerTotalNum: 7`); `zOrderIndex` on every container; capture = `evt`.

**Content.**

| Container | Content | Source |
|---|---|---|
| `title` | `Cambia a [L5] → Vall d'Hebron` | next leg `line`, `headsign` |
| `main` | Next departures of that line at the transfer station | `startRealtime(transfer station, next line)`, `REALTIME_POLL_S` |
| `detail` card 1, line 1 | Corridor guidance: `TransferInfo.hint` in the HUD language (`LocalizedText`), shown as returned (never parsed), cut to one line; else the generic `Sigue indicadores L5`. Appended: transfer walk `· ~3min a pie` from the transfer leg duration or `TransferInfo.walkDistanceM` | `GET /stations/:stationId/transfers` ([API contract](./api-contract.md)) |
| `detail` card 1, line 2 | Attribution with update time (`TMB · act. 21:58`); `Fuente: Routex` when `TransferInfo.source` is `curated` (the app's own table) | — |
| `detail` card 2 | Indoor steps of the transfer walk, if the planner gave any: `Escaleras ↑ · Ascensor` | planner `steps` (`stairs`, `elevator`) |
| `detail` card 3 | `Lleg. 22:09 · Sagrada Família` | itinerary |

**Only just.** Same statuses as S6 with the remaining transfer time as the walk (no extra station-access time; `TransferInfo.minTransferS`, default 180 s, when no leg time exists): `Vas justo · [L5] en 2min`, `Corre para llegar · [L5] en 1min`, `Lo pierdes · siguiente 22:14` (retarget).

| Gesture | Result |
|---|---|
| Click | "I'm on the platform" → S7 for the next leg. Without a click the engine moves on after max(`TRANSFER_MIN_S` 60 s, 1.2 × transfer leg duration); with no walk leg the `TransferInfo.minTransferS`, else `TRANSFER_DEFAULT_S` 180 s, stands in for the duration |
| Double-tap | S1 (journey continues) |
| Swipe down / up | Cycle `detail` cards (guidance / arrival) |
| Long press | Re-show `Cambia a [L5] → Vall d'Hebron` in the banner + real-time refresh |

**Menu:** items 1–5.

**Edge states.** No transfer data → generic guidance. Changes the engine classifies as out-of-station (a street walk between two stations, e.g. many TMB ↔ FGC changes; [navigation engine §12.1](./navigation-engine.md#121-when-a-transfer-is-in-station)) flow S10 → S4 → S6 rather than S9. Real-time missing/stale: as S6.

---

### S10 `exit`: Exit station

**Purpose.** Which exit to use, then hand over to the walk leg.

```text
y\x  0       64      128     192     256     320     384     448     512   576
    +------------------------------------------------------------------------+
  0 |                                                                        |
 16 |  21:43  [L5]                                              Lleg. 22:09  |
 32 |                                                                        |
 48 |                                                                        |
 64 |                                                                        |
 80 |  Sal por: Provença (ascensor)                                          |
 96 |                                                                        |
112 |                                                                        |
128 |  Luego ↑ C/ de Provença                                                |
144 |  350m · 5min a pie                                                     |
160 |                                                                        |
176 |                                                                        |
192 |  Sigue los carteles de salida                                          |
208 |                                                                        |
224 |  Fuente: TMB                                                           |
240 |                                                                        |
256 |  Clic: ya estoy fuera                                                  |
272 |                                                                        |
    +------------------------------------------------------------------------+
```

| ID | containerName | Type | x | y | w | h | Border w/c/r | Pad | textColor | Capture | z | Updated by |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | `evt` | text | 0 | 0 | 576 | 288 | 0/0/0 | 0 | — | 1 | 1 | never (content `" "`) |
| 2 | `hdr` | text | 12 | 4 | 552 | 35 | 0/0/0 | 4 | 3 | 0 | 2 | upgrade (clock, ETA) |
| 3 | `banner` | text | 12 | 40 | 552 | 35 | 0/0/0 | 4 | 4 | 0 | 3 | rebuild when border toggles; else upgrade |
| 4 | `title` | text | 12 | 76 | 552 | 35 | 0/0/0 | 4 | 4 | 0 | 4 | upgrade |
| 5 | `main` | text | 12 | 112 | 552 | 62 | 0/0/0 | 4 | 4 | 0 | 5 | upgrade |
| 6 | `detail` | text | 12 | 184 | 552 | 62 | 0/0/0 | 4 | 2 | 0 | 6 | upgrade |
| 7 | `foot` | text | 12 | 249 | 552 | 35 | 0/0/0 | 4 | 1 | 0 | 7 | upgrade |

Totals: 0 image + 7 text/list = 7 containers (`containerTotalNum: 7`); `zOrderIndex` on every container; capture = `evt`.

**Content.** `title` = `Sal por: {StationExit.name} ({kind})` with `kind` mapped: `stairs` → `escalera`, `escalator` → `escalera mecánica`, `elevator` → `ascensor`, `mixed` → `varias`. `ascensor` is also shown when `accessible = true` (on the wire that means a lift; an OSM entrance tagged only `wheelchair=yes`, a ramp or level access, is not labelled `ascensor`, api-contract §7.1). The kind is information only (step-free routing is not in v1). The exit is `Leg.exit` or the engine's pick toward the next walk leg ([navigation engine §13](./navigation-engine.md#13-exit-selection)). `main` = first maneuver of the walk leg (`Luego ↑ C/ de Provença`) + its length and time. `detail` line 1 = `Sigue los carteles de salida`, or, when the chosen exit has no lift but one within 100 m extra walking does, `Ascensor: Provença (+60m)`. `detail` line 2 = `Fuente: TMB` or `Fuente: © OSM` (FGC exits come from the OpenStreetMap extract, ODbL; `StationExit.name` may then be a street pair such as `Via Augusta-Doctor Roux NE` (a repeated name carries the door's compass side, never a number that would read as a street number), a ref or a compass point such as `NE`). With no exit data the credit follows the station: `Fuente: © OSM` for an FGC station (its exit data is the OSM extract), `Fuente: TMB` otherwise. A name too long for the line is cut with `...` before the `(ascensor)` label, never the label itself. With the lift preference (settings) the exit is the lift one when it costs at most 100 m more (navigation engine §13).

| Gesture | Result |
|---|---|
| Click | "I'm outside" → S4 (walk leg) |
| Double-tap | S1 (journey continues) |
| Swipe | No action (feedback only) |
| Long press | Re-show `Sal por: Provença` in the banner 5 s |

**Menu:** items 1–5.

**Edge states.** Auto → S4 on a good fix (accuracy ≤ `EXIT_FIX_ACCURACY_M`, 30 m) within `EXIT_RADIUS_M` (80 m) of the exit or the walk leg, or after `EXIT_TIMEOUT_S` (180 s). Reached without the get-off alert ever showing (the app was paused across the stop, testing A7) → `foot` `¿Ya bajaste? Clic: sí` (the same on S9); the first click confirms. No exit data → `Sal por cualquier salida` (credit `© OSM` on FGC, `TMB` on TMB); the walk leg's first maneuver (and an early reroute from the first real fix) does the rest. Next leg is metro at another station (out-of-station change) → S4 walks to it and S6 follows as usual.

---

### S11 `arrived`: Arrived

**Purpose.** Confirm arrival and summarise the trip. The journey is cleared from the active slot and stored in recents.

```text
y\x  0       64      128     192     256     320     384     448     512   576
    +------------------------------------------------------------------------+
  0 |                                                                        |
 16 |  22:09                                                                 |
 32 |                                                                        |
 48 |                                                                        |
 64 |                                                                        |
 80 |  ◎ Has llegado                                                         |
 96 |                                                                        |
112 |                                                                        |
128 |  Sagrada Família                                                       |
144 |  21:43 → 22:09 · 26min                                                 |
160 |                                                                        |
176 |                                                                        |
192 |  [L3] » [L5] · 1,2km a pie                                             |
208 |                                                                        |
224 |  Datos: TMB · ICGC · OSM                                               |
240 |                                                                        |
256 |  Clic: inicio                                                          |
272 |                                                                        |
    +------------------------------------------------------------------------+
```

| ID | containerName | Type | x | y | w | h | Border w/c/r | Pad | textColor | Capture | z | Updated by |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | `evt` | text | 0 | 0 | 576 | 288 | 0/0/0 | 0 | — | 1 | 1 | never (content `" "`) |
| 2 | `hdr` | text | 12 | 4 | 552 | 35 | 0/0/0 | 4 | 3 | 0 | 2 | upgrade (clock) |
| 4 | `title` | text | 12 | 76 | 552 | 35 | 0/0/0 | 4 | 4 | 0 | 3 | static |
| 5 | `main` | text | 12 | 112 | 552 | 62 | 0/0/0 | 4 | 4 | 0 | 4 | static |
| 6 | `detail` | text | 12 | 184 | 552 | 62 | 0/0/0 | 4 | 2 | 0 | 5 | static |
| 7 | `foot` | text | 12 | 249 | 552 | 35 | 0/0/0 | 4 | 1 | 0 | 6 | static |

Totals: 0 image + 6 text/list = 6 containers (`containerTotalNum: 6`); `zOrderIndex` on every container; capture = `evt`.

| Gesture | Result |
|---|---|
| Click | S1 |
| Double-tap | S1 |
| Swipe / long press | No action (feedback only) |

**Menu:** none (rebuild without `menuObject`). Auto-return to S1 after `ARRIVED_IDLE_S` (5 min); location updates stop after 30 s. The summary is static text, so S11 costs nothing while it waits.

**Content.** `title` `◎ Has llegado`; `main` destination name + `{start} → {end} · {dur}`; `detail` lines used (badges) and walked distance, then the data credit `Datos: TMB · ICGC · OSM` (full attributions live on the phone Licences screen).

---

### S12 `system`: System states

**Purpose.** Full-screen cards for boot, first run, resuming a saved journey, GPS wait, offline, errors, search hint, alert detail and the end-route confirmation. One layout (card family), different content. The service-alert **banner** that appears on other screens is specified in [§11](#11-alert-presentation-and-priority).

First-run card:

```text
y\x  0       64      128     192     256     320     384     448     512   576
    +------------------------------------------------------------------------+
  0 |                                                                        |
 16 |  Routex                                                         21:43  |
 32 |                                                                        |
 48 |                                                                        |
 64 |                                                                        |
 80 |  Bienvenido a Routex                                                   |
 96 |                                                                        |
112 |                                                                        |
128 |  Abre Routex en el móvil para                                          |
144 |  guardar Casa y tus lugares.                                           |
160 |                                                                        |
176 |  Después elige destino aquí.                                           |
192 |                                                                        |
208 |                                                                        |
224 |                                                                        |
240 |                                                                        |
256 |  Clic: continuar · Doble: salir                                        |
272 |                                                                        |
    +------------------------------------------------------------------------+
```

GPS wait card:

```text
y\x  0       64      128     192     256     320     384     448     512   576
    +------------------------------------------------------------------------+
  0 |                                                                        |
 16 |  21:43  a pie                                                  GPS...  |
 32 |                                                                        |
 48 |                                                                        |
 64 |                                                                        |
 80 |  Buscando GPS...                                                       |
 96 |                                                                        |
112 |                                                                        |
128 |  Sal a cielo abierto si puedes.                                        |
144 |  Última posición: hace 40s                                             |
160 |                                                                        |
176 |                                                                        |
192 |                                                                        |
208 |                                                                        |
224 |                                                                        |
240 |                                                                        |
256 |  Doble: atrás                                                          |
272 |                                                                        |
    +------------------------------------------------------------------------+
```

Alert detail card (menu item 4):

```text
y\x  0       64      128     192     256     320     384     448     512   576
    +------------------------------------------------------------------------+
  0 |                                                                        |
 16 |  Avisos 1/2                                                     21:43  |
 32 |                                                                        |
 48 |                                                                        |
 64 |                                                                        |
 80 |  [!] L4: frecuencia reducida                                           |
 96 |                                                                        |
112 |                                                                        |
128 |  Obras entre Verdaguer y Urquinaona.                                   |
144 |  Trenes cada 8 min hasta el 14/12.                                     |
160 |                                                                        |
176 |  Fuente: TMB · act. 21:40                                              |
192 |                                                                        |
208 |                                                                        |
224 |                                                                        |
240 |                                                                        |
256 |  Desliza: siguiente · Doble: atrás                                     |
272 |                                                                        |
    +------------------------------------------------------------------------+
```

| ID | containerName | Type | x | y | w | h | Border w/c/r | Pad | textColor | Capture | z | Updated by |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | `evt` | text | 0 | 0 | 576 | 288 | 0/0/0 | 0 | — | 1 | 1 | never (content `" "`) |
| 2 | `hdr` | text | 12 | 4 | 552 | 35 | 0/0/0 | 4 | 3 | 0 | 2 | upgrade (clock) |
| 4 | `title` | text | 12 | 76 | 552 | 35 | 0/0/0 | 4 | 4 | 0 | 3 | upgrade |
| 5 | `main` | text | 12 | 112 | 552 | 116 | 0/0/0 | 4 | 3 | 0 | 4 | upgrade |
| 7 | `foot` | text | 12 | 249 | 552 | 35 | 0/0/0 | 4 | 1 | 0 | 5 | upgrade |

Totals: 0 image + 5 text/list = 5 containers (`containerTotalNum: 5`); `zOrderIndex` on every container; capture = `evt`. `main` holds up to 4 lines (≈ 200 characters); longer text is cut with `measureTextWrap` + `pxTruncate` (full text on the phone).

**Variants.**

| Variant | Trigger | `title` / `main` | Click | Double-tap |
|---|---|---|---|---|
| `boot` (doubles as the attribution `splash`) | Startup page (only `createStartUpPageContainer` call) | `Routex` / 4 credit lines at `textColor` 1 (`sys.splash.data`, `sys.splash.map`, `sys.splash.walk`, `sys.splash.licences`): `Datos: TMB ({tmbDate}) · FGC · ATM` / `Mapa: ICGC · OpenFreeMap · © OpenMapTiles · © OSM` / `Rutas a pie: FOSSGIS` / `Licencias: móvil > Licencias`; `foot` `Cargando...` (`common.loading`). Shown until the first click or 5 s, then rebuilt into S1, `firstRun` or `resuming` | Skip the rest of the 5 s | Exit dialog (root) |
| `firstRun` | Launch with no saved places and no recents (until one exists; never shown again after setup) | `Bienvenido a Routex` / `Abre Routex en el móvil para guardar Casa y tus lugares. Después elige destino aquí.` | S1 | Exit dialog (root) |
| `searchHint` | S1 `▷ Buscar en el móvil` | `Busca en el móvil` / `Abre Routex en el móvil y elige el destino. La ruta aparecerá aquí.` | Feedback only | S1 |
| `resuming` | Cold start with a saved journey ≤ 4 h old (engine `PAUSED`), after the boot card (5 s or the first click); skipped if the engine already reconciled under the splash (then the reconciled screen, with the held `Ruta reanudada` banner) | `Retomando ruta...` / `→ {place}` + `Esperando GPS...`; `foot` `Doble: atrás` | — (feedback only; moves on by itself after the first fresh good fix or 10 s) | S1 (journey keeps running: `▶ Continuar` comes back here) |
| `gpsWait` | Planning or S4 start without a usable fix (none, or older than `PLAN_FIX_MAX_AGE_S` = 60 s, [engine §19](./navigation-engine.md#19-tunables)) and the one-shot fix has not answered within 1 s | `Buscando GPS...` / tips + `Última posición: hace 40s` | After 30 s, if a cached fix ≤ 5 min old exists: `Clic: usar última posición` | Back |
| `offline` | Planning without network | `Sin conexión` / `Necesito Internet para buscar rutas.` | Retry | Back |
| `error` | Planner/Worker error, no routes | `Algo ha fallado` or `Sin rutas para este destino` / short reason (`error.code` mapped to copy; `OUT_OF_AREA` → `sys.outOfArea`) | Retry | Back |
| `alertDetail` | Menu item 4 | `[!] {lines}: {header}` / `description` + source | — | Back to the navigation screen |
| `endConfirm` | Menu item 5 or S1 `■ Terminar ruta` | `¿Terminar ruta?` / destination | Yes → S1 | No → back |
| *service-alert banner* | New matching `ServiceAlert` | Not a card: one line in the `banner` slot of the current screen ([§11](#11-alert-presentation-and-priority)); details via menu item 4 → `alertDetail` | — | — |

`alertDetail`: one alert per card (`ServiceAlert.header`, `description`, `lines`), severe first, swipe for next/previous, `Avisos {i}/{n}` in `hdr`; `Sin avisos en tu ruta` when empty. Header and description are shown in the language the Worker returns (no machine translation). While the user moves at ≥ 1 m/s the description is replaced by `Detente para leer el detalle` (no long reading while walking).

*Implemented (slice 10):* a HUD page (`alertDetail`) over the journey, opened by menu item 4 on any navigation screen: the alerts on the lines of the legs still ahead (engine §16 match), severe first; swipes page and wrap around (log `alert-detail i= n=`); click gives feedback; double-tap returns to the navigation screen. `main` is the description wrapped to the lines above the last one (cut with `...`), and the credit line `Fuente: ATM · act. hh:mm` (`FGC` for FGC alerts; the time is the Worker's `fetchedAt`) always on its own last line, as the TMB / ATM terms require. Card pages show no banners, so like S5 it returns to the navigation screen (log `alert-detail auto-return reason=<state|getOff|alert>`) when the engine state changes (S7 → S8, S8 → S9 / S10, ARRIVED; `PAUSED` and S4 `WALK` ↔ `REROUTING` are not changes), the S8 get-off P1 fires, or a P1–P4 banner comes up while it is open. "Moving" = a walking state with pace or GPS speed ≥ 1 m/s. Byte budgets are covered by `tests/unit/glasses/page-budget.test.ts` and `tests/unit/runtime/alerts.test.ts`.

The planning state is not an S12 card: it is the [S3 loading variant](#s3-routeoptions-route-options). The other docs' "S12 planning / waiting for GPS" wording maps to S3 loading and `gpsWait`.

**Menu:** none on S12 cards (the navigation screen re-sends it when rebuilt on return).

---

## 10. Contextual menu

Attached (`menuObject`) on **every** rebuild of S4–S10, S5 and the text-only layouts (S4t, S5t), including the P1 alert rebuild; omitted on S1–S3, S11 and S12, which clears it. Item set and order are the same on every navigation screen so the user learns positions. Labels are verbs, all well under 32 UTF-8 bytes and ~16 ASCII characters. No exit item (the system provides "Close"). The menu opens with tap-then-long-press (OS gesture); nothing in Routex is reachable only through it except the five actions below, which are journey-level shortcuts.

| `itemID` | ES `itemName` | EN `itemName` | Bytes ES / EN |
|---|---|---|---|
| 1 | `Vista general` | `Overview` | 13 / 8 |
| 2 | `Recalcular` | `Reroute` | 10 / 7 |
| 3 | `Siguiente tren` | `Next train` | 14 / 10 |
| 4 | `Avisos` | `Alerts` | 6 / 6 |
| 5 | `Terminar ruta` | `End route` | 13 / 9 |

The language of the labels follows the HUD language at rebuild time.

| Item | S4 (walk) | S6 (approach) | S5 | S7 / S9 (waiting) | S8 (on board) | S10 (exit) |
|---|---|---|---|---|---|---|
| 1 Overview | → S5 (S5t in text-only mode) | → S5 (S5t in text-only mode) | → back to S4/S6 | S5t text overview (no position to draw) | S5t | S5t |
| 2 Reroute | Walk reroute from the current fix now (`REROUTING`, `REROUTE_MANUAL_MIN_S`, 5 s; inside it: banner `Recalculando en 4s`). While any P2 banner ending in `Menú: Recalcular` shows: open the S3 re-plan list instead | Re-plan (`/plan`) from the current position → S3 loading → S3 re-plan | Same as the screen it returns to (S4 or S6, shown first) | Re-plan (`/plan`) from this station, departing now → S3 loading → S3 re-plan | Re-plan from the next stop | Re-plan from this station |
| 3 Next train | Banner card with the next departure of the upcoming metro leg (at once from the known or scheduled times, never a train that has left: `Sin datos del tren siguiente`), then one user-initiated real-time fetch of its boarding station whose answer updates the banner; or `Sin más metro en la ruta` | Retarget to the following departure (`Siguiente: [L3] 22:14 (8min)`) | Same as S4/S6 | Retarget to the following departure, banner `Siguiente: [L3] 22:14 (8min)` | Within 120 s of an assumed boarding: back to S7 on the next train ("I missed it"); otherwise banner `Ya vas en el metro` | Next leg's train if another metro leg follows, else `Sin más metro en la ruta` |
| 4 Alerts | S12 alert detail (lines of the remaining legs) | same | same | same | same | same |
| 5 End route | S12 end-route confirm | same | same | same | same | same |

`/plan` from the menu is rate-limited like automatic re-plans (`REPLAN_MIN_INTERVAL_S`, 60 s); inside the limit the banner says `Recalculando en 40s`. *Implemented (slice 10):* re-plan options already on their way or ready (≤ 2 min, e.g. the automatic re-plan a severe alert asked for) open at once without a new `/plan`; on S4 the re-plan replaces the walk reroute while a P2 `… Menú: Recalcular` banner (`alert.serviceReroute`, `alert.otherRoute`) is up or such options exist; menu item 2 closes S5 first. Item 4 opens `alertDetail` (needs a journey; feedback otherwise). Selections arrive on `event.menuItemClickEvent.itemID` regardless of `isEventCapture`. Opening/closing the menu fires `FOREGROUND_ENTER/EXIT`: navigation keeps running and no state is torn down.

---

## 11. Alert presentation and priority

There is **one banner slot** (`banner`, row 1) on walk and transit screens. Only the highest-priority active alert is shown; the rest wait in a queue. When no alert is active the slot shows the screen's default info card at `textColor` 2. S5 has no banner: any P1–P4 alert returns to S4/S6 first. List and card pages (S1–S3, S11, S12) show no banners; S1 `info` and S3 `detail` carry the service-alert summary instead. The G2 has no speaker or vibration, so attention comes only from brightness, a border and (P1 only) a deliberate rebuild flicker.

| P | Alert | Screens | Presentation | Clears when |
|---|---|---|---|---|
| 1 | **Get off / transfer now** (engine `get_off_next`): `▼ Bájate en la próxima: Diagonal`, `▼ Bájate en la próxima · cambia a [L5]`, then `▼ Bájate aquí: Diagonal` | S8 | **Rebuild** with banner border 2/15/6, `textColor` 4; `title` repeats the stop; `foot` `Clic: ya bajé` | Next screen (S9/S10) is built |
| 2 | **Route-breaking**: `severe` `ServiceAlert` on a line of a leg not yet done; missed alighting stop; `Otra ruta disponible` (re-plan results, or the departure is lost with no train within 20 min) | S4, S6, S7, S8, S9, S10; S3 item flag `[!]` | Banner `[!] L4: sin servicio · Menú: Recalcular`, `textColor` 4 | Alert ends, re-plan done, or 30 s after first shown (then `[!]` stays in `hdr`) |
| 3 | **Only just / run / missed** (engine §14): `Vas justo · tren en 3min`, `Corre para llegar · tren en 2min`, `Lo pierdes · siguiente 22:14` | S6, S9 (real-time); S4 on a walk to a station (scheduled, with `~`) | Banner, `textColor` 4; `missed` shows 6 s, then the default card with the retargeted train | Departure passes, status back to `ok`, or menu 3 |
| 4 | **Off route / rerouting / turn around / reroute failed**: `Fuera de ruta`, `Recalculando...`, `Da la vuelta`, `Sin ruta nueva · sigue la flecha` (`Recalculando en {n}s` for 3 s after a too-early menu Reroute) | S4 (S6 never: no off-route while approaching the entrance, engine §8.1) | Banner `textColor` 4; `instr` dims to 2 with the direct-bearing arrow (off route / rerouting / failed); U-turn arrow (turn around) | New route received / back on route / turned (driven by the engine state, `route-banner=<key>` log) |
| 5 | **Guidance cues**: maneuver `near` stage (full instruction), `approach` (`Entra por: Rambla (escalera mecánica)` for 4 s), get-ready hint on S8 (`Prepárate · bajas en 2 paradas`), assumed boarding on S8 (`¿No subiste? Menú: Siguiente tren`) | S4, S6, S8 | Banner `textColor` 3–4, upgrade only; maneuver `prepare`/`now` stages live in `instr` + `arrow`, not the banner | Stage passes / 4 s; the assumed-boarding cue when the undo window (120 s) ends, a click or a stop advance confirms, or menu 3 undoes |
| 6 | **Info service alert**: `warning` or `info` severity on a remaining line, or `severe` on a line not on the remaining route | All navigation screens, S1 `info`, S3 `detail` | Banner `[!] L5: frecuencia reducida`, `textColor` 3 (`warning`) or 2 (`info`), for 8 s; then `[!]` in `hdr` | Alert ends |
| 7 | **Data health**: weak/lost GPS, offline, stale real-time, `Ruta reanudada`, `Ruta reanudada · comprueba la parada` | All navigation screens | Banner `textColor` 2 (4 s for `Ruta reanudada`), dimmed values, `~` | Condition ends |

Rules:

- Higher priority pre-empts immediately. Same priority: newest wins.
- Minimum dwell 4 s before a lower-priority banner may replace another (prevents flapping); P1 ignores dwell.
- A pre-empted timed banner (P5–P7) is dropped, not replayed; a pre-empted P2–P4 banner returns when the higher one clears, if still valid.
- Each service alert is announced once per journey (engine dedupe by `alert.id`); later it is only in menu item 4.
- Banners are one line (≤ 544 px), measured with `getTextWidth` and cut with `pxTruncate`; never two-line alerts while walking.
- Only P1 changes the border (rebuild). All others are `textContainerUpgrade` with `textColor`.
- Alerts work only while the app is open (no push notifications). Locked-phone delivery must be checked with a beta build (open check 6).
- *Implemented (slice 10):* a severe service alert on a line ahead is the P2 `[!] {lines}: {header} · Menú: Recalcular` (30 s, `textColor` 4), a warning / info one the P6 `[!] {lines}: {header}` (8 s, `textColor` 3 / 2); `{lines}` are the alert's lines on the legs ahead. The header is cut (`...`) so the `· Menú: Recalcular` action always fits the 544 px line. `[!]` stays in `hdr` (S4–S10, S5) while an announced alert still touches a line ahead. Runtime log `banner=<id> p=<n>` when the slot changes. S1 `info` counts the alerts active now on every v1 line (polled while S1 is up, with or without a journey; long press polls again). *Deviation:* the P6 for a `severe` alert on a line **not** on the remaining route is not raised: during navigation only the lines ahead (and ready re-plan options) are polled, so such alerts are not known reliably and would add banner noise for lines the user does not ride. They show in S1 `info` (every line) and, if the user re-plans onto that line, as the S3 `[!]` flag.

**When several fire at once (examples).**

| Situation | Shown | Then |
|---|---|---|
| On S8, the get-off alert fires while a `warning` alert for L5 (the next leg) arrives | P1 bordered banner | P6 L5 banner is queued; after the rebuild into S9 it shows for 8 s |
| On S4, off-route while the departure becomes `only_just` | P3 `Vas justo · tren en 3min` | P4 waits; `instr` already dims and the arrow already points direct, so the off-route state is still visible without the banner |
| On S6, `severe` alert on the planned line and `run` status | P2 `[!] L3: sin servicio · Menú: Recalcular` | Running for a train on a broken line is pointless; P3 is suppressed while P2 for the same line is active |
| On S7, GPS lost and stale real-time | P7 `act. hace 2min`, values dimmed | Nothing else; underground GPS loss is expected and not announced on S7–S10 |

---

## 12. Image pipeline budget

### Per-send cost (estimates)

Community model (SDK 0.0.13): ~104 ms + 3.9 ms per KB of 4-bit data. SDK 0.0.14+ also holds the image path 100 ms per call. Some phones measured > 1.5 s per image, hence the adaptive rules below.

| Image | Pixels | 4-bit size | Est. per send |
|---|---|---|---|
| `arrow` 64 × 64 | 4,096 | 2.0 KB | ~112 ms |
| `minimap` 288 × 144 | 41,472 | 20.3 KB | ~185 ms |
| overview tile 288 × 124 | 35,712 | 17.4 KB | ~172 ms |
| all 4 tiles | 142,848 | 69.8 KB | ~0.7–0.8 s |

### Budget per screen

Walking pace ≈ 1.4 m/s; 4 px at z16 ≈ 7 m.

| Screen | On entry | Steady state while walking | Hard cap | Stationary |
|---|---|---|---|---|
| S1, S2, S3 | 0 | 0 | 0 | 0 |
| S4 `walk` | 2 sends (`arrow`, then `minimap`), ~0.3 s | `minimap` ~12/min, `arrow` ~1–2/min | 20 + 6 = **26/min** | 0 |
| S5 `overview` | 4 sends, ~0.8 s | ≤ 1 tile per 10 s (~6/min) | **6/min** live, + 4 per zoom (zoom requests coalesced, ≤ 1 per 2 s); never above the global cap | 0 |
| S6 `approach` | 0 from S4 (same family); 2 after S5 | as S4 (the entrance marker rides along with minimap frames) | **26/min** | 0 |
| S4/S6, *Minimap* off | 1 (`arrow`) | `arrow` ~1–2/min | **6/min** | 0 |
| S4t, S5t | 0 | 0 | 0 (except one `arrow` probe per recovery attempt) | 0 |
| S7–S10 | 0 | 0 (no meaningful position underground) | 0 | 0 |
| S11, S12 | 0 | 0 | 0 | 0 |

Global cap: **30 image sends/min** (≈ 10 % of channel time at ~185 ms). *Implemented (slice 9, `HudSession`):* a sliding 60 s window over the `updateImageRawData` calls; at the cap the queued frames are held (latest wins per container; texts and rebuilds still go) and the queue wakes when a slot frees (log `image cap held pending= inMs=`); `imageSendsLeft()` lets the runtime refuse an S5 zoom that would not fit. Typical walking minute on S4: ~13 sends ≈ 2.5 s of channel time. Text upgrades are ≤ 1/s per container, deduplicated (only changed strings are sent), ≈ 83 ms each. Rebuilds happen only on screen changes and P1 alerts.

### Scheduler rules

1. One serial queue for every bridge call (rebuild, text upgrade, image). Priority: rebuild > text upgrade > image. Never two image sends in flight.
2. Images are latest-wins per container: a newer frame replaces a queued one.
3. After a rebuild, send in this order: `arrow` → `minimap` (S4/S6); on S5, the tile containing the user first, then least-recently-refreshed.
4. Drop queued images whose container is not on the current page. Never send during `createStartUpPageContainer`.
5. Arrow sprites are pre-rendered and PNG-encoded once; the minimap and tiles are rasterised in 16 grey levels on black (slice 9: a software raster in `map/render.ts`, byte-identical everywhere, no anti-aliasing, no dithering) and encoded as 8-bit greyscale PNG.
6. Adaptive cadence: median of the last 5 sends > 600 ms → minimap interval 6 s; > 1.5 s → 10 s and S5 stops live refresh (static after open). (Implemented in slice 9: `HudSession.medianImageSendMs`, `minimapIntervalMs`.)
7. Text never waits for images: a text upgrade queued behind an image goes next, and a minimap frame is skipped (not queued) if the previous send has not completed.
8. A successful result means "accepted", not "lit": no code depends on the image being visible.
9. Rebuild-or-upgrade is decided against the newest page requested (queued rebuild, else the rebuild in flight, else the page shown), never against the shown page alone. A render for the page being built waits and is diffed in once the rebuild lands (no second rebuild); a render for any other page, including the one being left, queues a rebuild (its texts are never upgraded into the page in flight).

---

## 13. Text-only fallback mode

**Triggers** (the session sets `imageChannelHealthy = false`, per [architecture](./architecture.md)):

- 3 consecutive `updateImageRawData` results other than success (a send taking > 3 s counts as a failure);
- the image channel is suspect after a cancelled exit dialog (known host bug: events keep arriving after `shutDownPageContainer(1)`), until a probe succeeds.

The phone setting *Minimap* off is not text-only mode: it removes the minimap and keeps the arrow image.

**Behaviour.**

- S4 and S6 rebuild into the **S4t** layout (no image containers): the arrow becomes a glyph at the start of `instr`, and `foot` shows the straight-line bearing and distance to the destination (heading-relative arrow when a heading is known, else a cardinal: `Destino NE 1,2km`). On S6 `main` keeps the arrivals.
- S5 becomes the **S5t** text overview (leg list). Also used by menu item 1 on S7–S10.
- S1–S3 and S7–S12 are unchanged (no images).
- `foot` (or `hdr`) shows `modo texto` so the user knows the map is off on purpose.
- Recovery: after 60 s, rebuild into the image layout and send the `arrow` as a probe; on failure go back and double the wait (60 s → 2 → 4 → 8 → max 10 min). Probes happen only on S4/S6 while no P1–P4 alert is showing, so a probe flicker never hides an alert.
- *Implemented (slice 9, `glasses/image-health.ts`):* the cancelled-exit-dialog trigger is any gesture after `shutDownPageContainer(1)` was called (log `exit-dialog cancelled`, then `image channel healthy=false reason=suspect`); its probe is due at once (the first S4/S6 frame), a failed one waits 60 s and doubles from there. A probe that is due while the screen may not probe arms no timer: the next screen or banner change re-checks. The first image result after the probe rebuild decides it (`image probe ok` / `image probe failed nextInS=`); while text-only, late results of sends queued before the switch are ignored (one lucky send must not flip the layout back and forth); a probe with no result within 15 s (the page changed first) times out to the same wait. No image is drawn or sent in text-only mode. Dev: `images=fail&imagesFailN=&imageProbeS=` and `images=off` (testing §4.1); HUD scenario `map-fallback`.

S4t (text-only walk):

```text
y\x  0       64      128     192     256     320     384     448     512   576
    +------------------------------------------------------------------------+
  0 |                                                                        |
 16 |  21:43  a pie                                            1,8km  23min  |
 32 |                                                                        |
 48 |  Luego → C/ d'Aragó                                                    |
 64 |                                                                        |
 80 |                                                                        |
 96 |                                                                        |
112 |                                                                        |
128 |                                                                        |
144 |                                                                        |
160 |                                                                        |
176 |                                                                        |
192 |  ←  200m                                                               |
208 |  C/ de Mallorca                                                        |
224 |                                                                        |
240 |                                                                        |
256 |  Destino ↗ 1,2km · modo texto                                          |
272 |                                                                        |
    +------------------------------------------------------------------------+
```

| ID | containerName | Type | x | y | w | h | Border w/c/r | Pad | textColor | Capture | z | Updated by |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | `evt` | text | 0 | 0 | 576 | 288 | 0/0/0 | 0 | — | 1 | 1 | never (content `" "`) |
| 2 | `hdr` | text | 12 | 4 | 552 | 35 | 0/0/0 | 4 | 3 | 0 | 2 | upgrade ≤1/s |
| 3 | `banner` | text | 12 | 40 | 552 | 35 | 0/0/0 | 4 | 2 | 0 | 3 | upgrade |
| 5 | `main` | text | 12 | 76 | 552 | 62 | 0/0/0 | 4 | 4 | 0 | 4 | upgrade |
| 8 | `instr` | text | 12 | 178 | 552 | 62 | 0/0/0 | 4 | 4 | 0 | 5 | upgrade ≤1/s |
| 7 | `foot` | text | 12 | 249 | 552 | 35 | 0/0/0 | 4 | 1 | 0 | 6 | upgrade |

Totals: 0 image + 6 text/list = 6 containers (`containerTotalNum: 6`); `zOrderIndex` on every container; capture = `evt`. `instr` is full width here, so street names rarely need abbreviation.

S5t (text overview):

```text
y\x  0       64      128     192     256     320     384     448     512   576
    +------------------------------------------------------------------------+
  0 |                                                                        |
 16 |  21:43  a pie                                      Lleg. 22:09  26min  |
 32 |                                                                        |
 48 |                                                                        |
 64 |                                                                        |
 80 |  Destino ↗ 1,2km · Sagrada Família                                     |
 96 |                                                                        |
112 |                                                                        |
128 |  ● a pie 4min → Drassanes                                              |
144 |  ○ [L3] 4 paradas → Diagonal                                           |
160 |                                                                        |
176 |  ○ [L5] 2 paradas → Sagrada Família                                    |
192 |                                                                        |
208 |  ○ a pie 2min                                                          |
224 |                                                                        |
240 |                                                                        |
256 |  Clic: volver · modo texto                                             |
272 |                                                                        |
    +------------------------------------------------------------------------+
```

| ID | containerName | Type | x | y | w | h | Border w/c/r | Pad | textColor | Capture | z | Updated by |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | `evt` | text | 0 | 0 | 576 | 288 | 0/0/0 | 0 | — | 1 | 1 | never (content `" "`) |
| 2 | `hdr` | text | 12 | 4 | 552 | 35 | 0/0/0 | 4 | 3 | 0 | 2 | upgrade ≤1/s |
| 4 | `title` | text | 12 | 76 | 552 | 35 | 0/0/0 | 4 | 4 | 0 | 3 | upgrade ≤1/s |
| 5 | `main` | text | 12 | 112 | 552 | 116 | 0/0/0 | 4 | 3 | 0 | 4 | upgrade (leg done) |
| 7 | `foot` | text | 12 | 249 | 552 | 35 | 0/0/0 | 4 | 1 | 0 | 5 | static |

Totals: 0 image + 5 text/list = 5 containers (`containerTotalNum: 5`); `zOrderIndex` on every container; capture = `evt`. Legs: `●` done or current, `○` pending; at most 4 lines (later legs collapse into `+2 tramos`).

---

## 14. Copy table (ES / EN)

Keys map to `src/i18n/es.ts` and `src/i18n/en.ts`. `{…}` are placeholders. HUD language follows the phone setting (Auto / ES / EN). Use `...`, never `…`.

### Common and header

| Key | ES | EN |
|---|---|---|
| `app.name` | Routex | Routex |
| `common.loading` | Cargando... | Loading... |
| `common.retry` | Clic: reintentar | Click: retry |
| `common.back` | Doble: atrás | Double-tap: back |
| `common.exit` | Doble: salir | Double-tap: exit |
| `common.source` | Fuente: {src} · act. {hh:mm} | Source: {src} · upd. {hh:mm} |
| `common.sourceOnly` | Fuente: {src} | Source: {src} |
| `common.updatedAgo` | act. hace {n}min | upd. {n}min ago |
| `common.textMode` | modo texto | text mode |
| `overview.textFoot` | Clic: volver · modo texto | Click: back · text mode |
| `overview.legWalk` | a pie {dur} → {to} | walk {dur} → {to} |
| `overview.legWalkEnd` | a pie {dur} | walk {dur} |
| `overview.legMetro` | {badge} {stops} → {to} | {badge} {stops} → {to} |
| `overview.more` | +{n} tramos | +{n} legs |
| `common.noAction` | Sin acción aquí | No action here |
| `common.notAvailable` | No disponible aquí | Not available here |
| `mode.walk` | a pie | walk |
| `nav.eta` | Lleg. {hh:mm} | ETA {hh:mm} |
| `nav.stops.one` / `.other` | {n} parada / {n} paradas | {n} stop / {n} stops |
| `rt.now` | ahora | now |
| `rt.arriving` | llegando | arriving |

### S1 home and S2 destinations

| Key | ES | EN |
|---|---|---|
| `home.resume` | ▶ Continuar: {place} | ▶ Resume: {place} |
| `home.saved` | ★ Lugares guardados | ★ Saved places |
| `home.recent` | ○ Recientes | ○ Recent |
| `home.search` | ▷ Buscar en el móvil | ▷ Search on phone |
| `home.end` | ■ Terminar ruta | ■ End route |
| `home.info.active` | Ruta activa | Active route |
| `home.info.metroOk` | Metro: normal | Metro: normal |
| `home.info.metroAlerts` | [!] {n} avisos metro | [!] {n} metro alerts |
| `home.info.gps` | GPS ±{n}m | GPS ±{n}m |
| `home.info.gpsWait` | GPS: buscando... | GPS: searching... |
| `home.info.offline` | Sin conexión | Offline |
| `home.info.refreshing` | Actualizando... | Refreshing... |
| `home.info.ended` | Ruta terminada | Route ended |
| `dest.title` | Selecciona destino: | Select destination: |
| `dest.mode.saved` | Guardados | Saved |
| `dest.mode.recent` | Recientes | Recent |
| `dest.home` | Casa | Home |
| `dest.work` | Trabajo | Work |
| `dest.empty` | Abre Routex en el móvil | Open Routex on your phone |

### S3 route options

| Key | ES | EN |
|---|---|---|
| `routes.title` | Rutas a {place} | Routes to {place} |
| `routes.item` | {dur} · {lines} · {walk} a pie · lleg. {hh:mm} | {dur} · {lines} · {walk} walk · arr. {hh:mm} |
| `routes.walkOnly` | {dur} · a pie · {dist} · lleg. {hh:mm} | {dur} · walk · {dist} · arr. {hh:mm} |
| `routes.foot` | Clic: empezar · Doble: atrás | Click: start · Double-tap: back |
| `routes.loading` | Buscando rutas... | Finding routes... |
| `routes.cancel` | Doble: cancelar | Double-tap: cancel |
| `routes.replanTitle` | Otra ruta a {place} | Another route to {place} |
| `routes.replanFoot` | Clic: cambiar · Doble: seguir igual | Click: switch · Double-tap: keep route |

### Walking (S4, S6, S10) and maneuvers

| Key | ES | EN |
|---|---|---|
| `walk.now` | Ahora | Now |
| `walk.along` | por {street} | on {street} |
| `walk.headCardinal` | Ve hacia el {card} por {street} | Head {card} on {street} |
| `walk.then` | Luego {arrow} {street} | Then {arrow} {street} |
| `walk.arrival` | Lleg. {hh:mm} · {place} | ETA {hh:mm} · {place} |
| `walk.nextTrain` | {badge} {station} {countdown} | {badge} {station} {countdown} |
| `walk.startHint` | Empieza a caminar · se orientará solo | Start walking · it will orient itself |
| `walk.turnAround` | Da la vuelta | Turn around |
| `walk.offRoute` | Fuera de ruta | Off route |
| `walk.rerouting` | Recalculando... | Rerouting... |
| `walk.rerouteWait` | Recalculando en {n}s | Rerouting in {n}s |
| `walk.rerouteFailed` | Sin ruta nueva · sigue la flecha | No new route · follow the arrow |
| `walk.destBearing` | Destino {arrow} {dist} | Destination {arrow} {dist} |
| `man.depart` | Camina por {street} | Walk along {street} |
| `man.straight` | Sigue recto por {street} | Continue on {street} |
| `man.slightLeft` | Gira ligeramente a la izquierda en {street} | Bear left onto {street} |
| `man.slightRight` | Gira ligeramente a la derecha en {street} | Bear right onto {street} |
| `man.left` | Gira a la izquierda en {street} | Turn left onto {street} |
| `man.right` | Gira a la derecha en {street} | Turn right onto {street} |
| `man.sharpLeft` | Gira cerrado a la izquierda en {street} | Sharp left onto {street} |
| `man.sharpRight` | Gira cerrado a la derecha en {street} | Sharp right onto {street} |
| `man.genericStreet` | la calle | the street |
| `man.uturn` | Da la vuelta | Make a U-turn |
| `man.stairs` | Usa las escaleras | Take the stairs |
| `man.elevator` | Usa el ascensor | Take the lift |
| `man.enterStation` | Entra en el metro por {entrance} | Enter the metro at {entrance} |
| `man.exitStation` | Sal del metro por {exit} | Leave the metro via {exit} |
| `man.arrive` | Llegas a {place} | Arrive at {place} |

### Station (S6, S7, S8, S9, S10)

| Key | ES | EN |
|---|---|---|
| `approach.enterVia` | Entra por: {entrance} ({kind}) | Enter via: {entrance} ({kind}) |
| `approach.entrance` | Entrada {name} | Entrance {name} |
| `approach.inside` | Clic: ya estoy dentro | Click: I'm inside |
| `exitKind.stairs` | escalera | stairs |
| `exitKind.escalator` | escalera mecánica | escalator |
| `exitKind.elevator` | ascensor | lift |
| `exitKind.mixed` | varias | mixed |
| `platform.next` | Próximo: {countdown} | Next: {countdown} |
| `platform.then` | luego {list} | then {list} |
| `platform.ride` | {stops} · baja en {stop} | {stops} · get off at {stop} |
| `platform.exitPreview` | Salida: {exit} ({kind}) | Exit: {exit} ({kind}) |
| `platform.board` | Clic: ya en el tren | Click: I'm on the train |
| `platform.scheduled` | Horario programado | Scheduled times |
| `onboard.next` | Próxima: {stop} | Next: {stop} |
| `onboard.remaining` | {stops} → {stop} | {stops} → {stop} |
| `onboard.getOffAt` | Baja en {stop} {time} | Get off at {stop} {time} |
| `onboard.thenChange` | Luego cambia a {badge} | Then change to {badge} |
| `onboard.confirm` | Clic: siguiente parada | Click: next stop |
| `onboard.imOff` | Clic: ya bajé | Click: I'm off |
| `onboard.assumed` | ¿En el tren? Clic: sí | On the train? Click: yes |
| `onboard.offCheck` | ¿Ya bajaste? Clic: sí | Got off? Click: yes |
| `onboard.resumeCheck` | ¿Próxima correcta? Clic: sí | Next stop right? Click: yes |
| `transfer.change` | Cambia a {badge} → {headsign} | Change to {badge} → {headsign} |
| `transfer.next` | Próximo {badge}: {countdown} | Next {badge}: {countdown} |
| `transfer.follow` | Sigue indicadores {line} · ~{n}min a pie | Follow signs for {line} · ~{n}min walk |
| `transfer.followGeneric` | Sigue indicadores {line} | Follow signs for {line} |
| `transfer.walk` | · ~{n}min a pie | · ~{n}min walk |
| `transfer.stairsUp` / `.stairsDown` | Escaleras ↑ / Escaleras ↓ | Stairs ↑ / Stairs ↓ |
| `transfer.lift` | Ascensor | Lift |
| `transfer.sourceCurated` | Fuente: Routex | Source: Routex |
| `transfer.confirm` | Clic: ya en el andén | Click: I'm on the platform |
| `exit.via` | Sal por: {name} ({kind}) | Exit via: {name} ({kind}) |
| `exit.then` | Luego {arrow} {street} | Then {arrow} {street} |
| `exit.walk` | {dist} · {dur} a pie | {dist} · {dur} walk |
| `exit.signs` | Sigue los carteles de salida | Follow the exit signs |
| `exit.any` | Sal por cualquier salida | Use any exit |
| `exit.liftAlt` | Ascensor: {name} (+{n}m) | Lift: {name} (+{n}m) |
| `exit.confirm` | Clic: ya estoy fuera | Click: I'm outside |

### Alerts (banner)

| Key | ES | EN |
|---|---|---|
| `alert.getReady` | Prepárate · bajas en {n} paradas | Get ready · off in {n} stops |
| `alert.assumedBoarding` | ¿No subiste? Menú: Siguiente tren | Not on it? Menu: Next train |
| `alert.getOffNext` | ▼ Bájate en la próxima: {stop} | ▼ Get off at the next stop: {stop} |
| `alert.getOffNextTransfer` | ▼ Bájate en la próxima · cambia a {badge} | ▼ Get off next · change to {badge} |
| `alert.getOffHere` | ▼ Bájate aquí: {stop} | ▼ Get off here: {stop} |
| `alert.service` | [!] {lines}: {header} | [!] {lines}: {header} |
| `alert.serviceReroute` | [!] {lines}: {header} · Menú: Recalcular | [!] {lines}: {header} · Menu: Reroute |
| `alert.missedStop` | ¿Pasaste {stop}? Menú: Recalcular | Missed {stop}? Menu: Reroute |
| `alert.tight` | Vas justo · tren en {n}min | Only just · train in {n}min |
| `alert.tightLine` | Vas justo · {badge} en {n}min | Only just · {badge} in {n}min |
| `alert.run` | Corre para llegar · tren en {n}min | Run to make it · train in {n}min |
| `alert.runLine` | Corre para llegar · {badge} en {n}min | Run to make it · {badge} in {n}min |
| `alert.otherRoute` | Otra ruta disponible · Menú: Recalcular | Other route available · Menu: Reroute |
| `alert.replanFailed` | Sin otra ruta · sigue la actual | No other route · keep this one |
| `alert.missed` | Lo pierdes · siguiente {hh:mm} | You'll miss it · next {hh:mm} |
| `alert.nextChosen` | Siguiente: {badge} {hh:mm} ({n}min) | Next: {badge} {hh:mm} ({n}min) |
| `alert.missedNoNext` | Lo pierdes · sin más trenes conocidos | You'll miss it · no later train known |
| `alert.noNextKnown` | Sin datos del tren siguiente | No data on the next train |
| `alert.onTrain` | Ya vas en el metro | You're already on the metro |
| `alert.noMoreMetro` | Sin más metro en la ruta | No more metro on this route |
| `alert.gpsWeak` | GPS débil ±{n}m | Weak GPS ±{n}m |
| `alert.gpsLost` | Sin GPS · hace {n}s | No GPS · {n}s ago |
| `alert.offline` | Sin conexión · datos guardados | Offline · cached data |
| `alert.resumed` | Ruta reanudada | Route resumed |
| `alert.resumedCheck` | Ruta reanudada · comprueba la parada | Route resumed · check your stop |

### S11, S12 and menu

| Key | ES | EN |
|---|---|---|
| `arrived.title` | ◎ Has llegado | ◎ You have arrived |
| `arrived.summary` | {start} → {end} · {dur} | {start} → {end} · {dur} |
| `arrived.lines` | {lines} · {dist} a pie | {lines} · {dist} walk |
| `arrived.walkOnly` | {dist} a pie | {dist} walk |
| `arrived.data` | Datos: TMB · ICGC · OSM | Data: TMB · ICGC · OSM |
| `arrived.foot` | Clic: inicio | Click: home |
| `sys.firstRun.title` | Bienvenido a Routex | Welcome to Routex |
| `sys.firstRun.body` | Abre Routex en el móvil para guardar Casa y tus lugares. Después elige destino aquí. | Open Routex on your phone to save Home and your places. Then pick a destination here. |
| `sys.firstRun.foot` | Clic: continuar · Doble: salir | Click: continue · Double-tap: exit |
| `sys.search.title` | Busca en el móvil | Search on your phone |
| `sys.search.body` | Abre Routex en el móvil y elige el destino. La ruta aparecerá aquí. | Open Routex on your phone and pick a destination. The route will appear here. |
| `sys.resuming.title` | Retomando ruta... | Resuming route... |
| `sys.resuming.gps` | Esperando GPS... | Waiting for GPS... |
| `sys.gpsWait.title` | Buscando GPS... | Waiting for GPS... |
| `sys.gpsWait.hdr` | GPS... | GPS... |
| `sys.gpsWait.body` | Sal a cielo abierto si puedes. | Move to open sky if you can. |
| `sys.gpsWait.last` | Última posición: hace {n}s | Last position: {n}s ago |
| `sys.gpsWait.useLast` | Clic: usar última posición | Click: use last position |
| `sys.offline.title` | Sin conexión | Offline |
| `sys.offline.body` | Necesito Internet para buscar rutas. | Routex needs internet to find routes. |
| `sys.noRoutes` | Sin rutas para este destino | No routes to this destination |
| `sys.noRoutes.body` | Prueba otro destino u otra hora. | Try another destination or time. |
| `sys.outOfArea` | Routex solo funciona en Catalunya | Routex only works in Catalunya |
| `sys.splash.data` | Datos: TMB ({tmbDate}) · FGC · ATM | Data: TMB ({tmbDate}) · FGC · ATM |
| `sys.splash.map` | Mapa: ICGC · OpenFreeMap · © OpenMapTiles · © OSM | Map: ICGC · OpenFreeMap · © OpenMapTiles · © OSM |
| `sys.splash.walk` | Rutas a pie: FOSSGIS | Walking routes: FOSSGIS |
| `sys.splash.licences` | Licencias: móvil > Licencias | Licences: phone > Licences |
| `overview.credit.icgc` | ICGC · © OSM | ICGC · © OSM |
| `overview.credit.ofm` | OFM · © OSM | OFM · © OSM |
| `sys.error.title` | Algo ha fallado | Something went wrong |
| `sys.error.upstream` | El servicio de rutas no responde. | The route service is not responding. |
| `sys.error.generic` | Inténtalo de nuevo en un momento. | Try again in a moment. |
| `sys.alerts.title` | Avisos {i}/{n} | Alerts {i}/{n} |
| `sys.alerts.none` | Sin avisos en tu ruta | No alerts on your route |
| `sys.alerts.stopToRead` | Detente para leer el detalle | Stop walking to read the details |
| `sys.alerts.foot` | Desliza: siguiente · Doble: atrás | Swipe: next · Double-tap: back |
| `sys.end.title` | ¿Terminar ruta? | End route? |
| `sys.end.foot` | Clic: sí · Doble: no | Click: yes · Double-tap: no |
| `menu.1` | Vista general | Overview |
| `menu.2` | Recalcular | Reroute |
| `menu.3` | Siguiente tren | Next train |
| `menu.4` | Avisos | Alerts |
| `menu.5` | Terminar ruta | End route |

`ServiceAlert.header`/`description` are shown in the feed's language (no machine translation in v1).

---

## 15. Validate on hardware

| # | Question | Why it matters |
|---|---|---|
| 1 | Are `textColor` 1 and 2 legible outdoors in daylight? | Footer hints and secondary info depend on them |
| 2 | Does every glyph in [§4](#4-glyphs) render (`★ ▶ ▷ ■ ○ ● ◎ ▲ ▼ ↕ » · ± ━ ─`, accented letters `á é í ó ú ñ ç à è ò ï ü`, `l·l`)? | The tables come from an early simulator; missing glyphs are silently dropped |
| 3 | Is right alignment by space padding in `hdr` stable as values change? | Proportional font; may jitter by a few px |
| 4 | Does the empty full-screen `evt` container (`" "`) at `zOrderIndex` 1 draw nothing and still receive click, double-tap and swipe events with images above it? | Input model of every non-list page |
| 5 | Is a 64 × 64 arrow readable at a glance while walking, and is ~112 ms per change acceptable? | Arrow recommendation |
| 6 | Real image send times on the user's phone (minimap, 4 tiles) | Adaptive cadence thresholds |
| 7 | Is the P1 rebuild flicker + border noticeable enough without sound? | Get-off alert relies on it |
| 8 | Does a list `itemName` of ~30 characters fit in the 300 px S1 list? | `pxTruncate` widths |
| 9 | Do the longest station names (e.g. `Ciutat Universitària`, `Santa Coloma`, `Torrassa`) and EN strings fit their containers? | Copy table widths; `testing.md` hardware checklist |
| 10 | Does the `N` tick make heading-up vs north-up obvious on a 288 × 144 minimap? | Heading-source indicator |
| 11 | Does the tap that starts tap-then-long-press (contextual menu) reach the app as `CLICK_EVENT`? Is 350 ms enough to cancel it? | S8 click re-anchors progress; S4 click opens S5 |

---

## 16. Assumptions

- **Engine-owned defaults.** Every threshold quoted here (`APPROACH_M` 300 m, `APPROACH_EXIT_M` 400 m, underground heuristic 60 m / 15 s / 90 s, `BOARD_GRACE_S` 30 s, `UNDO_BOARD_S` 120 s, `ALIGHT_GRACE_S` 30 s, transfer timer, exit 30 m / 80 m / 180 s, `ARRIVED_IDLE_S` 5 min, `FIX_LOST_S` 15 s, overview refresh 10 s) comes from [navigation engine §19](./navigation-engine.md#19-tunables). HUD-only defaults are: S5 auto-return after 20 s, real-time shown stale after 45 s and replaced by the schedule after 3 min, banner dwell 4 s, P6 banner 8 s, P2 banner 30 s, `Ruta terminada` note 60 s, image fallback 3 failures / > 3 s per send / probe from 60 s.
- **`TransferInfo.hint`** (`LocalizedText`) is displayed as returned, one line, never parsed; `minTransferS` defaults to 180 s per the [API contract](./api-contract.md).
- **`Arrival.platform` / `track`** are not shown: TMB `codi_via` (1/2) and FGC stop ids are not rider-facing.
- **Menu item 3 on S4 / S10** triggers one user-initiated real-time fetch outside the poll set (polling follows the `AT_STATION` / `WAITING` / `TRANSFER` states behind S6/S7/S9, [architecture §5.4](./architecture.md#54-approaching-a-station-and-real-time-polling)); long press on S6/S7/S9 polls the station shown at once.
- **PLANNING is rendered as S3 loading** (as in the engine's state table); the product spec's "S12 planning" step maps to it.
- **Walk mode tag** is text (`a pie` / `walk`), not a glyph, because no walker glyph exists in the confirmed set.
- **`›` replaced by `»`** and **`…` by `...`** for glyph availability; other docs' examples using them render this way.
- **Unit spacing**: no space before units on the HUD (`1,8km`), as in the reference, regardless of examples elsewhere.
- **Spanish only for ES copy.** Catalan HUD copy is not in v1 (`supported_languages` is `es`, `en`); names stay Catalan.
- **Example data** in mockups (exits, times, streets, alerts) is illustrative, not real TMB data.
- **`zOrderIndex` values start at 1**; whether 0 is accepted was not checked.

---

## 17. Phone UI companion

The phone UI (slice 8, [architecture §2.1](./architecture.md#21-phone-ui-react--even-toolkit--implemented-in-slice-8)) is optional: the HUD never waits for it, and every phone action ends in the same HUD flow a gesture would produce. Phone copy lives in `src/i18n/phone.ts` (not in §14: the phone may use `…`, `«»`, `›`); it follows the same language setting as the HUD.

| Phone action | HUD result |
|---|---|
| Search → pick a result (or tap a place in Places / Search) | Leaves the boot / first-run card or S1–S2 without a frame of its own; then S12 `gpsWait` (if no fresh fix within 1 s) or the S3 loading card → S3 options. The pick is added to recents. Double-tap on S3 returns to S1, and so does a double-tap on `gpsWait` (a phone pick has no S2 to return to); a later HUD pick from S2 returns to S2 again |
| Route → choose an option → **Start on glasses** | The same as a click on that S3 row: `routeChosen` with the lift preference → S4 (or S6 within 300 m of the entrance) |
| Route → Cancel (PLANNING / READY, or while the HUD waits for a fix) | The S3 double-tap: S1. While waiting for a fix the pending destination is dropped without planning (the `gpsWait` card, if shown, closes) |
| Route → End route (confirmed on the phone) | Menu item 5 "End route" without the S12 confirmation card (the phone already confirmed): S1, saved journey cleared |
| A pick while a route runs on the glasses | Refused on the phone ("End it first in Route"); the HUD does not change |
| Places: set / remove Home, Work, favourites, recents | S1 / S2 are rebuilt at once if shown; otherwise the next time they are built. The first saved place replaces the S12 `firstRun` card with S1 at once (first run is shown only until a place exists) |
| Settings: language | The HUD re-renders the current screen in the new language at once (`lang=` log) |
| Settings: prefer lifts | Read at the next `routeChosen` (S6 / S10 door choice) |
| Settings: phone compass | Compass readings feed the heading only while it is on (S4 minimap and arrow, navigation-engine §6). On iOS the motion permission does not survive a WebView restart: if the setting is on but no reading arrives within 3 s of starting, Settings shows "Re-enable compass", whose tap asks again (refused → the setting goes off) |

Phone screens (Search, Places, Route, Settings, Licences) use the even-toolkit light theme with two contrast overrides (secondary text `#5f5f5f`, red `#c4271d`, ≥ 4.5:1), one `h1` per screen that takes focus on navigation, live status text for search and planning, labelled switches, and radio groups (language, route options) with the ARIA keyboard pattern: one tab stop on the checked radio, arrow keys / Home / End move the selection and the focus. A language switch re-translates the page without moving focus. Simulator screenshots: `tests/hud/out/phone-*/<lang>/NN-web-*.png` ([testing §4.3](./testing.md#43-scenarios)).
