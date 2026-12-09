# 90 — Quick Settings tile icon motion

User request (2026-11-28): animate Quick Settings tile icons when they turn on or off, like Android 17.
The user reviewed every animation in a live preview over 22 rounds and approved it ("good to implement").

**The reference is `docs/specs/90-qs-icon-motion-reference.html`.** It is the approved preview, copied
verbatim. Its `DEFS` array holds one entry per tile with the exact geometry (paths, pivots, sizes), the
keyframes, the easing per segment and the duration of every transition, in the icon's 16-unit grid.
Port each entry's `build()` / `frame()` 1:1. Don't retime, re-ease or "improve" anything; when this
text and the reference disagree, the reference wins. Its `notes` / `notesFor` text describes each one
in words.

## Scope
- Animated: Andromeda's own tiles and stock GNOME tiles listed below. **A tile added by another
  extension never animates** (user rule); it keeps its instant icon change.
- Not animated: action and slider tiles (Screenshot, Quick note, Active apps, Keyboard brightness).
- Every animation starts on the icon that is showing and ends exactly on the static icon of the new
  state, then hands back to the normal St.Icon.
- With animations off or reduced motion (`adjustAnimationTime(ms) === 0`), the icon just swaps.
  Times use `adjustAnimationTime` only (GNOME's slow-down factor), **not** `motionTime`/`MOTION_SCALE`:
  the user approved the reference at speed 1.
- An animation plays only when the tile's icon is mapped (Quick Settings open, not in edit mode). A
  state change while closed swaps the icon silently. A new change mid-animation starts the new
  transition from the current rest icon (stop the old one first).
- Night Light usually shows as the round button beside the brightness slider (`_pairNightLight` in
  `features/quickSettings.js`), not as a tile: it animates in whichever place it shows. Small (icon-only)
  tiles animate too. Bluetooth tethering (`nm-bluetooth`) uses the Bluetooth animation.

## Tiles (reference IDs)
| ID | Tile | States → static icons |
|---|---|---|
| C1 | Wi-Fi | stock icons (off: network-wireless-disabled; on: stock signal icon) |
| C2 | Wired | stock (network-wired-disconnected / network-wired) |
| C3 | Bluetooth | **Off** bluetooth-disabled · **On** bluetooth-active · **Connected** new `andromeda-bluetooth-connected-symbolic` (rune + r 1.1 dots at (1.5,8) and (14.5,8)). Connected = at least one device connected; the dots follow the connection, not clicks. Subtitle stays stock. |
| C4 | Swoop Share | `andromeda-quick-share-symbolic` (Spiral, see Rev 3) in both states |
| C5 | VPN | stock (network-vpn-disabled / network-vpn) |
| C6 | Mobile Broadband | stock (network-cellular-disabled / network-cellular or stock signal icon) |
| C7 | Airplane Mode | **Off** Adwaita `airplane-mode-disabled-symbolic` · **On** `airplane-mode-symbolic` |
| U1 | Power Mode | stock profile icons; plays on every profile change (3 states, from→to). **Superseded by spec 97 Rev 3 (B2 handoff), also used on the AXB35 Power top-bar icon.** |
| U2 | Do Not Disturb | **Off** `bell-symbolic` · **On** `bell-off-symbolic` (Andromeda icons the top bar already uses) |
| U3 | Focus | `andromeda-focus-symbolic` both states |
| D1 | Dark Mode | **Off** `andromeda-contrast-symbolic` (filled left) · **On** new `andromeda-contrast-on-symbolic` (mirror: filled right) |
| D2 | Night Light | **Off** new `andromeda-night-light-off-symbolic` (crescent only) · **On** `night-light-symbolic` |
| D3 | Keep awake | **Off** new `andromeda-keep-awake-off-symbolic` (hollow cup, handle, saucer, no steam) · **On** new `andromeda-keep-awake-on-symbolic` (cup filled with coffee + steam). Both drawn at 0.75 of the 24 grid about (12.15, 11.3): viewBox `1.483 0.633 21.333 21.333`. Other users of `andromeda-keep-display-on-symbolic` (menu header, indicator) don't change. |
| D4 | Auto Rotate | stock |
| P1–P3 | Camera access, Microphone access, Location | current icons both states |
| A1 | High contrast | new `andromeda-eye-contrast-symbolic` both states (eye of `andromeda-visibility-symbolic` with a 3.6 hole, ring r 2.45 w 0.9, left half of the iris r 2 filled, centered (8, 7.667)) |
| A2–A6 | Zoom, Large text, Screen reader, Screen keyboard, Sticky keys | current icons both states |
| X1 | any tile from another extension | no animation |

The Edit-tiles catalogue (`features/qsEdit.js` `TILE_ICONS`/`EXTRA_TILES`) shows the same icons as the
tiles: dark-mode → contrast, dnd → bell-off, high-contrast → eye contrast.

## New icons (`icons/`)
Symbolic SVGs with **fills only** (St recolors through `fill`: no strokes, no masks; a `clipPath` is OK,
see `bell-off-symbolic.svg`). Geometry is in the reference (`D.*` paths and the `build()` of C3, D1, D2,
D3, A1). The keep-awake pair reuses the shipped `andromeda-keep-display-on-symbolic.svg` paths; the
coffee is the cup's stroke centerline shape `M5 8H17V11.5A6 6 0 0 1 5 11.5Z` filled under the outline
(so no hairline seam).

## Rendering
- `lib/svgPath.js`: parse an SVG path `d` (M L H V C S Q T A Z, absolute and relative, implicit
  repeats, the compact number forms in the reference like `.5.5`, `1.5-1`) and append it to a Cairo
  context (arcs converted to Béziers). Fill rule per path as in the reference (`evenodd` where set).
- `lib/qsIconMotion.js`: the per-tile definitions ported from the reference, drawing with Cairo in
  immediate mode: `draw(cr, {to, from, t})`. SVG `transform` → `cr.save/translate/rotate/scale/restore`;
  part opacity → `push_group()` … `pop_group_to_source(); paint_with_alpha(a)`; the reference's masks
  (slash gaps, the eye hole, keyboard key holes, camera opening, zoom plus) → draw the shape in a group,
  then `Cairo.Operator.CLEAR` / `DEST_OUT` the hole, then pop. The slash draw-on and the Swoop Share arms
  use `set_dash`.
- Overlay: put the tile's stock `St.Icon` and a `St.DrawingArea` in a `St.Widget` with a
  `Clutter.BinLayout` at the icon's place (restore the original parent/position on disable; never do it
  inside a map/unmap). The icon keeps its style class, background circle/square and size; the drawing
  area fills it. During an animation hide only the glyph (the St.Icon's texture child, opacity 0) and
  draw frames; at the end show the glyph again and leave the drawing area empty.
- Map the 16 unit box to the icon's content box: `icon_size × scale_factor` px wide, centered in the
  icon's allocation. The drawing area covers the whole 44 px icon area so pulses and waves may draw past
  the glyph box; Airplane Mode clips to the glyph box. HiDPI: follow `lib/lottieActor.js`.
- Color: the icon's theme-node foreground color, read once per animation start.
- Drive frames from a `Clutter.Timeline` (or the stage frame clock) and `queue_repaint()` only; never
  size or restyle anything from a frame.
- Static icons we own (C3 Connected, C7, U2, D1, D2, D3, A1): set them on the toggle (`gicon`) after
  the stock code syncs, re-apply when stock code writes its own icon, and restore the stock icon on
  disable.

## Hooks
- Two-state tiles: the toggle's `checked`. Power Mode: the profile (the stock icon name tells it).
  Bluetooth: powered + connected-device count from the stock toggle's client. Edit mode, closed menu,
  hidden tile → no animation.
- Find tiles by the stock class map in `lib/qsTiles.js` (`TILE_IDS`) and Andromeda's own tiles
  (`features/qsEdit.js` `EXTRA_TILES`, Focus, Keep awake, Swoop Share). Anything else is third-party.
- `enable()`/`disable()`: everything created is destroyed, every wrapper undone, every icon override
  restored, every timeline stopped. Runs in the `user`, `unlock-dialog` and `gdm` session modes (Rev 5); top-bar
  icons play only in `user`.

## Checks
- `tools/qs-icon-motion-test.js` (gjs, no display): path parser cases (relative, arcs, compact
  numbers); for every definition and transition, the frame at t=0 equals the previous state's rest
  frame and the frame at t=duration equals the next state's rest frame (rasterize both with Cairo and
  compare); for owned static icons, the rest frame matches the new SVG rasterized with Rsvg within a
  small tolerance.
- Probe: a step that opens Quick Settings and toggles Bluetooth, Do Not Disturb, Dark Mode and Wi-Fi,
  with no JS errors or CRITICALs; add it and `lib/qsIconMotion.js` to `tools/probe/coverage.json`.
- Display scale 1, 1.667 and 2, and Large Text (icon size doesn't change with Large Text).

## Rev 1 — Owned rest icons, no texture bridge (manager + fable-solver decision, 2026-11-28)
Two review rounds kept finding seams in cross-fading drawn frames into asynchronously loaded stock
textures, so that bridge is deleted. Every state an animation draws rests on an Andromeda-owned
`FileIcon` that matches the drawn rest frame (unit-tested raster match); stock textures never take part
in an animation.
- **Ownership** (`icons/andromeda-…-symbolic.svg`, fills only; slashes follow `bell-off-symbolic.svg`'s
  evenodd clipPath gap + filled slash; dim parts use `fill-opacity="0.35"`):
  Wi-Fi off, on at four levels none/weak/ok/full (stock good and excellent → full; acquiring and offline →
  none); Wired off/on (acquiring → on); Bluetooth off/on/connected (acquiring and the tether's cellular names
  ignored); VPN off/on (acquiring → on); Mobile off/on (antenna; acquiring → on); Airplane off/on; Auto Rotate
  (arrows, both states, as approved); Power Mode saver/balanced/performance; Night Light off/on; Camera,
  Microphone, Location, Zoom, Large text, Screen reader, keyboard (Screen and Sticky keys) one each; DND,
  Dark Mode, Keep awake, High contrast, Focus, Swoop Share keep their files.
- **Pass-through stock names** (shown as stock, never animated from/to; a change into or out of them is a
  one-frame cut): Wi-Fi `network-wireless-no-route`, `-hotspot`; Wired `network-wired-no-route`; Mobile
  `network-cellular-signal-*`. Any other or unknown stock name maps to the state's owned icon. Tiles
  therefore stop showing stock "acquiring" glyphs; the top bar still does.
- **Wi-Fi level in Cairo:** arc alphas (outer, middle, dot): none .35 .35 .35, weak .35 .35 1, ok .35 1 1,
  full 1 1 1. Off→On: the approved frame with each arc's alpha × `lerp(1, L, prog(t, 800, 900, lin))`.
  On→Off: × `lerp(L, 1, prog(t, 0, 100, lin))`. A level change within one state never animates.
- **Timing:** the timeline is exactly `round(adjustAnimationTime(approved duration))`; nothing runs past it.
- **Start / end / wait / reversal:** the first frame is `rest(from, fromVariant)`. A change into or out of a
  pass-through glyph never animates, in either direction (a cut). At completion, if the icon's child for the requested gicon has content, stop at
  once (unhide + clear in one paint); otherwise hold the last frame until it arrives or 250 ms wall-clock
  (`GLib.timeout_add_once`, removed in stop/destroy), then stop regardless. A new change mid-play or mid-hold
  stops and replays from the current rest at t = 0.
- The Edit-tiles catalogue uses the owned names. `disable()` restores every tile's stock icon.
- A same-state variant change (e.g. Wi-Fi acquiring → signal-good during the turn-on) never stops or restarts a
  running animation or hold: it only updates the target variant, which the remaining frames and the handoff use.
- The handoff never touches stock actors while Quick Settings is closing (the shade keeps `isOpen` until its
  close animation ends): a timer expiry during close defers the stop until the menu has closed or the close is
  cancelled. The handoff waits for the texture of the target `Gio.Icon` captured when playback (or the variant
  update) set it, never the icon's mutable current `gicon`.

## Rev 2 — Keep awake becomes a mug on the 16 grid (user pick, 2026-11-29)
The cup-and-saucer was a 24-grid drawing shown at 16 px, so its strokes came out 1.33 px beside the
2 px Adwaita icons in the top bar (Wired, Bluetooth, Power) and it looked thin. Of five iterations
(`docs/specs/90-keep-awake-reference.html`, IDs K1–K5) the user picked **K1 Mug**. It replaces D3; the
D3 entry in `90-qs-icon-motion-reference.html` is superseded.

**Geometry** (16 grid, viewBox `0 0 16 16`, no scaling or recentering):
- Mug, 2 px stroke, round joins: `M2 6.5H11V11A3.5 3.5 0 0 1 7.5 14.5H5.5A3.5 3.5 0 0 1 2 11Z`.
- Handle, 2 px stroke, round caps: `M11 7.5H12A2 2 0 0 1 12 11.5H11`.
- Two wisps, 1.75 px stroke, round caps: `M4.75 1Q6.15 2.3 4.75 3.6` and `M8.25 1Q9.65 2.3 8.25 3.6`.
- Coffee: the mug path above filled (its stroke centerline, under the outline so no seam), clipped to the
  rect x 1–12 from y `lerp(14.6, 6.5, fill)` down to 15.6.
- No saucer, no cross. Ink spans x 1–15, y 0.125–15.5.

**Icons** (fills only, strokes outlined; Rev 1's raster-match test applies):
- `andromeda-keep-awake-off-symbolic.svg`: hollow mug + handle (fill 0, no wisps).
- `andromeda-keep-awake-on-symbolic.svg`: filled mug + handle + both wisps (fill 1).
- The top-bar indicator and the Keep awake menu header use `andromeda-keep-awake-on-symbolic`;
  `andromeda-keep-display-on-symbolic.svg` is deleted (it had no other users).

**Motion** (`keep-display-on` definition, times at speed 1, easings as named in the reference;
`prog` defaults to standard):
- **On, 760 ms:** fill = `prog(t, 0, 380, in-out)`. Wisp i (0 left, 1 right), d = 90·i:
  opacity `prog(t, 300+d, 460+d)`, y offset `2.2·(1 − prog(t, 300+d, 660+d, decelerate))`.
- **Off, 460 ms:** wisp i, d = 50·i: opacity `1 − prog(t, d, d+200)`, y offset
  `−2·prog(t, d, d+200, accelerate)`; fill = `1 − prog(t, 120, 440, in-out)`.
- Rest on = fill 1, both wisps opacity 1; rest off = fill 0, no wisps.

## Rev 3 — Swoop Share motion for the Spiral mark (user pick, 2026-12-01)
The Swoop Share mark is now "Spiral" (spec 59 Rev 2026-12-01), so C4's tray, shaft and head are replaced. The
entry in `90-qs-icon-motion-reference.html` is updated to match. Durations stay 760 ms (on) and 420 ms (off).

**Geometry** (24 grid, drawn under `cr.scale(0.6667, 0.6667)` as before, 2 px round strokes): the arrow arm,
plain arm and head centerlines from spec 59. Core (the pivot for every transform below): `cx 9, cy 13.2`.
Arm lengths are measured from the path (64 samples per cubic segment), not typed in.

**Rest:** both arms and the head, no transform. It must match the SVG so the overlay swap doesn't show.

**On (760 ms):** the galaxy winds in, then spins out with the arrow leading.
- Whole glyph (one `part` around the core): rotation `kf [[0, 0], [240, -120, E.acc], [660, 0, E.dec]]` degrees,
  scale `kf [[0, 1], [240, 0.7, E.acc], [660, 1, E.dec]]`.
- Arms, 0–240 ms: retract from the tips toward the core. Visible length = `length * (1 - prog(t, 40, 240, E.acc))`,
  kept at the core end (dash offset 0).
- Arms, 240–760 ms: draw from the core outward. Visible length = `length * prog(t, 260, 620, E.dec)`. Both arms
  share the same progress.
- Head: opacity `1 - prog(t, 0, 120)` in the first phase, 0 from 120 to 560 ms, then opacity `prog(t, 560, 640)`
  and scale `kf [[560, 0.4], [660, 1.12, E.dec], [760, 1]]` around the arrow tip `cx 20.5, cy 8.31`.

**Off (420 ms):** one `part` around the core holding both arms and the head: rotation
`kf [[0, 0], [160, -18], [420, 0]]`, scale `kf [[0, 1], [160, 0.92], [420, 1]]`.

Nothing may paint outside the 24 x 24 box at any time (the head is hidden while the glyph is rotated).

## Rev 4 — Wired becomes the Material ethernet glyph on the 16 grid (user pick, 2026-12-04)
The user compared today's Wired icon (Adwaita-style network map) with Material Symbols `settings_ethernet`
(Android's ethernet icon, AOSP `stat_sys_ethernet`) and `lan`, then picked `settings_ethernet` redrawn with
the same 2 px round strokes as Wi-Fi and the other top-bar icons (Material's own glyph is ~1 px at 16 px).
Mockups and the motion prototype: https://claude.ai/artifact/BVeBr6yjTqmQeivfRg7Esh (artboards "Ethernet icon
options" and "Animated Material ethernet icon", 2 px weight). It replaces C2; the C2 entry in
`90-qs-icon-motion-reference.html` is superseded. Applies everywhere the `wired` definition draws: the QS
Wired tile, the Edit-tiles catalogue and the top-bar wired indicator (spec 100). Pass-through names
(`network-wired-no-route`) and durations (on 560 ms, off 420 ms) are unchanged.

**Geometry** (16 grid, viewBox `0 0 16 16`, no scaling or recentering):
- Left bracket, 2 px stroke, round caps and joins: `M4.5 3.5L1 8L4.5 12.5`.
- Right bracket, same stroke: `M11.5 3.5L15 8L11.5 12.5`.
- Three dots, filled circles r 1 at (5, 8), (8, 8), (11, 8).
- Off cross, 2 px stroke, round caps: `M6.5 6.5L9.5 9.5M9.5 6.5L6.5 9.5`, pivot (8, 8).
- Ink spans x 0–16, y 2.5–13.5. Nothing paints outside the 16 x 16 box at any frame.

**Icons** (fills only, strokes outlined; Rev 1's raster-match test applies):
- `andromeda-wired-on-symbolic.svg`: both brackets + three dots, full opacity.
- `andromeda-wired-off-symbolic.svg`: both brackets at `fill-opacity="0.35"`, no dots, cross at full opacity.

**Motion** (`wired` definition, times at speed 1, easings as in the file: `prog`/`kf` default standard;
`x` offsets in 16-grid units; dot `i` = 0 left, 1 middle, 2 right; each dot scales around its own center):
- **Rest:** on = brackets 1, dots 1, no cross. Off = brackets 0.35, no dots, cross 1.
- **On, 560 ms:**
  - Cross: `px = prog(t, 0, 200, E.acc)`; rotation `90·px` degrees, scale `1 − px`, pivot (8, 8).
  - Left bracket: opacity `lerp(0.35, 1, prog(t, 100, 300))`; x `kf(t, [[0, 0], [100, 0], [260, 0.5, E.dec], [460, 0]])`.
  - Right bracket: opacity `lerp(0.35, 1, prog(t, 140, 340))`; x `kf(t, [[0, 0], [140, 0], [300, -0.5, E.dec], [500, 0]])`.
  - Dot i, `a = 240 + 60·i`: scale `kf(t, [[a, 0], [a + 120, 1.2, E.dec], [a + 200, 1]])` (0 before `a`),
    opacity `prog(t, a, a + 80)`.
- **Off, 420 ms:**
  - Dot i, `a = 50·(2 − i)`, `q = prog(t, a, a + 120, E.acc)`: scale `1 − q`, opacity `1 − q`.
  - Left bracket opacity `lerp(1, 0.35, prog(t, 80, 300))`; right bracket `lerp(1, 0.35, prog(t, 100, 320))`. No x offset.
  - Cross: scale `kf(t, [[0, 0], [150, 0], [330, 1.15, E.dec], [420, 1]])`, rotation `lerp(-90, 0, prog(t, 150, 380, E.dec))`
    degrees, pivot (8, 8).
- The cross's 115 % overshoot stays inside the box (half-diagonal ≈ 2.8 px around (8, 8)).

**Code:** replace `wiredTop/Bar/Left/Stem/Box/Cross` in `lib/qsIconMotion.js` with the parts above (brackets
and cross through `strokePath(d, 2)`, dots through `circle`). `tools/qs-icon-motion-test.js` keeps its t=0 /
t=duration rest-frame and raster-match checks for `wired`; update any wired-specific expectations. Nothing else
(network widgets' `network-wired-symbolic`, QS details pages) changes.

**Top bar (Rev 4 addendum, review finding 2026-12-04).** Spec 100 left Wired out of the top bar, so with Ethernet as
the primary connection the shared network indicator (`panel._network._primaryIndicator`) still shows the stock
Adwaita glyph. Rev 4 needs the new glyph there too:
- **Rest:** while `_primaryIndicatorBinding.source === _wiredToggle` and the stock name's basename is `network-wired`
  or `network-wired-acquiring`, the indicator shows `andromeda-wired-on-symbolic` (owned `FileIcon`, re-applied when
  stock code writes its icon). `network-wired-no-route`, `network-wired-disconnected` and every other name stay
  stock. Wi-Fi ownership (`wifiOwnsPrimary`) and the offline icon in `features/statusIcons.js` are unchanged.
- **Motion:** the indicator is one icon with one binding: make that binding choose `wifi` or `wired` from the current
  `_primaryIndicatorBinding.source` (no second record on the same icon). When the source becomes `_wiredToggle` while
  the tile is checked (plugging in), play the `wired` off→on motion (560 ms) in place, from the off rest frame.
  A change of source away from `_wiredToggle` (unplugging; GNOME hands the indicator to Wi-Fi or none) is a cut, as
  today. A Wi-Fi ↔ Wired source change never plays the Wi-Fi motion. Pass-through names never animate.
- `disable()` restores the stock icon on the indicator; mid-motion source changes stop and resync like Rev 1.

**Rev 4 follow-ups (open, pre-existing on master, from the final review):** (1) on a Wi-Fi-only machine, turning
Wi-Fi off can snap its 360 ms motion to the last frame when GNOME clears the primary source and briefly hides the
indicator (the unmap sets `view.interrupted`); coalesce that hide/show at the existing idle. (2) The top-bar glyph
preload only creates `Gio.FileIcon` descriptors; warming `St.TextureCache` at the indicator's size, scale and colors
would make a first-time handoff cut in one frame instead of relying on Rev 1's 250 ms hold.

## Rev 5 — Tiles animate on the lock and login screens (user report, 2026-12-08)
- QS tiles toggled on the lock screen or login screen cut instead of playing: the feature was registered for `user`
  only, so locking disabled it and GDM never loaded it. Register it for `user`, `unlock-dialog` and `gdm`
  (`extension.js`). Tile motion needs no new gate; `_canPlay` already requires the menu open, no edit mode and
  animations on.
- Staying on across a lock also drops the disable/enable on every lock and unlock, so tiles keep their owned icons
  (the restore path behind the lock-screen empty pill, fixed in 1a0b64157, no longer runs at lock).
- Top-bar icons keep their owned rest glyphs on both screens, matching the user session, but still never play there:
  `_canPlayTopBar` requires `user` and `canAnimateChip()` requires the session unlocked. Unchanged.
