# 01 Quick Settings panel

Boards: "Proposed — Googlebook layout", "Proposed — power menu open", "Now" (for contrast).
Files: `features/quickSettings.js`, `stylesheet.css`, `features/dynamicColor.js`.

## Panel
- Width **376** (currently 474: `.quick-toggle` min/max-width 217 → **168**; two columns,
  gap 8). Corner radius 36 (keep), padding 16, popup shadow (README).
  The shadow is drawn by `lib/softShadow.js` because St truncates `box-shadow` at the blur radius.
- Fix the stylesheet comment that says 474/w720dp: the Googlebook is sw600dp, so 376 wins.

## Toolbar (top row, height 36)
Left to right:
1. **Battery**: battery icon + percentage text (14px, 600) on a tile-color pill (36 tall,
   radius 18, padding 0 10 0 8; user decision 2026-10-30, the mockup's is transparent).
   Click opens Settings › Power.
   The icon is the top bar's battery (`paintBattery`) at the same 13px height and the same
   width (body + cap or attribution), uniformly scaled: never squeezed into a fixed 24px box.
2. **Settings** button: 36×36 circle, transparent, 20px gear icon.
3. Flexible space, then the **power button**: height 36, padding 6, pill (radius 18), no
   fill at rest (user decision 2026-10-30), 18px power icon + 20px chevron, 4px apart. While
   its menu is open: still a pill, accent fill, chevron points up.

**States** (all four buttons): hover/focus = onSurface 8% state layer over the button's base
(transparent for settings and power, tile for battery), pressed = 12%; the power button's open
state stays accent. Our buttons don't carry GNOME's `.button`/`.icon-button` classes, so
dynamicColor.js needs its own rules for them.

Remove from the toolbar: screenshot and lock buttons (lock moves into the power menu,
screenshot becomes a tile). Remove the full-width "N Background Apps" row.

## Active apps row (user decision 2026-10-30, replaces the toolbar pill)
Superseded on 2026-11-16 by "Rev — Active apps is a tile" at the end of this spec. The full-width
row is gone.

## Power menu (dropdown under the power button, end-aligned)
- Width 172, 4px below the button, rows 44 tall, padding 0 14, icon box 24 with 18px icon,
  12 between icon and label, grouped (outer 20, inner 4, gap 2), elevation-50 shadow.
- Items in order: **Lock, Sleep, Sign out, Restart, Power off** (Googlebook's Lock, Sign out,
  Restart, Power off with Sleep beside Lock, user decision 2026-10-31; GNOME's existing actions;
  Sleep is `can-suspend`/`activateSuspend` with the `weather-clear-night-symbolic` moon,
  user decision 2026-10-30; Adwaita has no `system-suspend-symbolic`).
- Lock screen (user decision 2026-10-30): Sleep, Sign out, Restart and Power off, as on
  ChromeOS. Stock SystemActions hides power off/restart while locked unless
  `org.gnome.desktop.screensaver restart-enabled` (default false) and always hides logout
  while locked, so the menu was empty and `PopupMenu.open()` refused to open. Andromeda shows
  power off/restart while locked whenever gnome-session reports them AVAILABLE or BLOCKED
  (stock's own lock-screen rule; never CHALLENGE: polkit can't prompt over the lock screen), and Sign out whenever
  `org.gnome.desktop.lockdown disable-log-out` is off (user session too, even single-user;
  never on the login screen). These go through gnome-session directly because the stock
  `activate*` methods throw when their action is unavailable; gnome-session then shows the
  end-session dialog above the lock screen.

## Toolbar buttons on the lock and login screens
- Settings stays hidden. Battery can't open anything while locked, so it shows as disabled
  (user decision 2026-10-30): unreactive, content at 38% opacity (Material disabled), no
  hover/pressed layer. The percentage stays readable text. The volume row's tune button is
  hidden instead (Rev below, 2026-11-13).
- Item states: hover/focus = onSurface 8% layer over the item's fill, pressed 12% (they had
  no hover at all on 2026-10-30).

## Sliders (brightness, volume)
- Track 32 tall, outer corners 12, inner corners 2; thumb **3×40** radius 2; 6 gap each side
  of the thumb. Fill = accent, rest = tile color.
- Icon 20px, placed as on the Googlebook (user decision 2026-10-30; the mockup's
  brightness row is wrong here): at the far end of the inactive part, 6 from its end, while
  `20 < inactiveWidth - 2*6`; else at the end of the active part (6 before the gap) while
  `20 < activeWidth - 2*6`; else not drawn. Switching sides cross-fades it (out on the old side,
  in on the new, ~150 ms), never a jump. Its color follows the part it sits on.
- Brightness row: slider + **Night Light** round button (32, tile color; accent when on).
- Volume row: **speaker volume** icon + round **sound settings** button (32, "tune"
  icon) that opens the Audio page (spec 02). Remove the old menu arrow. (Amended 2026-10-31,
  user decision: the speaker replaces the earlier music note. It follows the level like stock's
  `getIcon()`, `audio-volume-{muted,low,medium,high,overamplified}-symbolic`, but never switches
  to the headphones icon.)
- **Amended 2026-10-31 (headphone request, supersedes the speaker-only rule above):** the top-bar output indicator, QS volume slider and Audio output controls use `audio-headphones-symbolic` or `audio-headset-symbolic` for the active Gvc UI device/port; muted or zero volume keeps `audio-volume-muted-symbolic`, and other outputs keep stock speaker level icons.
- Volume feedback sounds (output and microphone sliders) come from the user's sound theme
  (`play_from_theme('audio-volume-change')`, e.g. Ocean), never stock's hard-coded
  `${datadir}/sounds/audio-volume-change.oga`.
- The tune icon is the mockup's: two horizontal sliders, each a line with a round knob (top
  knob right of center, bottom knob left). Draw it with **fills only** (strokes outlined to
  paths, knobs as filled rings or discs): St recolors symbolic SVGs through `fill`, so a stroked
  icon stays gray (#bebebe) and its circles fill in.

## Tiles
- 56 tall; off: radius 28 (pill), on: radius 18. Icon 20 in a 44 target, 6 from the start;
  label 14 bold, subtitle 12. Text starts 6 after the icon target, end padding 12.
- Dual-target (has a details page, e.g. Wi-Fi, Bluetooth, Power Mode, DND): off → icon on a
  22-radius circle (iconContainer); on → tile stays tile color and only the icon square
  (radius 12) takes the accent.
- Single-target on (e.g. Dark Style): whole tile accent, text onPrimary.
- Unavailable: faded (surface at low alpha, text onSurfaceVariant 38%).
- Add a **Screenshot** tile (single target, opens GNOME's screenshot UI). Tile order follows
  GNOME's; Screenshot goes last.

## Rev — Edit tiles (user, 2026-11-10)
User request: support adding, moving, resizing and removing Quick Settings tiles. The public
video "Get started with your Googlebook" shows tile editing at 4:40–5:12 (~0.94 px/dp).
New `features/qsEdit.js` (feature `qs-edit`, part of the
quick-settings feature's lifetime, `['user']` only), changes in `features/quickSettings.js`
(toolbar button, grid columns), `stylesheet.css`, `features/dynamicColor.js`, schema, probe.

### Entry
A new toolbar button right **before Settings**, after the battery pill (user, 2026-11-10; was at the start): a "grid with pencil"
symbolic (`document-edit-symbolic` if nothing closer exists in Adwaita 51; check with the
icon theme), accessible name "Edit tiles". User mode only (hidden on lock/login). Clicking it
switches the panel to edit mode in place (no new popup): cross-fade 200 ms.

### Tile sizes and the grid
The Googlebook grid has two tile sizes: **wide** (icon + label, today's tiles) and **small**
(icon only). Switch the stock `QuickSettingsLayout` to **4 columns**: wide tiles span 2, small
span 1; every other child (sliders, the apps row, media, menus) spans all 4. A small tile is the
wide tile's height (56), width = one column, pill radius 28 off / 18 on like wide tiles, icon
centered, label hidden but kept as the accessible name; dual-target small tiles act on the
icon (toggle) and long-press/right-click opens the details page.

### Layout model
- Key `qs-tiles` (s, JSON, default `""` = stock order, all wide). Value: `{"order": [{"id",
  "size": "wide"|"small"}...], "known": [ids...]}`. Tiles not in `order` are hidden
  (`visible = false` through a stored override, restored on disable). Ids are stable strings
  per tile class: `wifi` (NMWirelessToggle), `wired`, `bluetooth` (BluetoothToggle),
  `nm-bluetooth`, `vpn`, `mobile`, `airplane` (RfkillToggle), `power-mode`, `night-light`,
  `dark-mode`, `dnd`, `keyboard-brightness`, `rotation`, `background-apps`, `screenshot` (ours),
  and for extension tiles `ext:<constructor name>` (index suffix if repeated).
- A tile id never seen before (in neither `order` nor `known`) is appended to `order` as wide
  and added to `known`, so new extensions' tiles appear; a removed tile stays removed.
- Accessibility and privacy tiles (new, ours, so the edit catalog matches the Googlebook's
  sections): `QuickToggle`s bound to GSettings — High contrast
  (`org.gnome.desktop.a11y.interface high-contrast`), Zoom (`org.gnome.desktop.a11y.applications
  screen-magnifier-enabled`), Large text (`org.gnome.desktop.interface text-scaling-factor`
  1.25 ↔ 1.0), Screen reader (`screen-reader-enabled`), Screen keyboard
  (`screen-keyboard-enabled`), Sticky keys (`org.gnome.desktop.a11y.keyboard stickykeys-enable`),
  Camera access and Microphone access (`org.gnome.desktop.privacy disable-camera` /
  `disable-microphone`, inverted), Location (`org.gnome.system.location enabled`). They are
  created only while listed in `order` (not part of the default layout).

### Edit mode (video)
- **Top bar** (replaces the toolbar, 48 tall): back arrow (`go-previous-symbolic`, 40 circle
  button) at the start, title **"Edit tiles"** (16 px 500, onSurface) centered in the remaining
  space, then an **undo** circle button (`edit-undo-symbolic`, insensitive with nothing to
  undo) and a **Remove** pill (secondaryContainer, onSecondaryContainer, 14 px 500, padding
  0 16, height 36; insensitive with no selection). Back or Escape leaves edit mode and saves.
- **Current tiles** in a container: `surfaceEffect2`-like fill (tile color of the panel at a
  lighter layer: onSurface 6% over the panel), 1 dp `outlineVariant` border, radius **28**,
  padding **10**; the same 4-column grid at the same sizes. Tiles show their normal look but
  don't act. Click selects: 3 dp `secondary` ring (radius as the tile) and a resize handle on
  the end edge (a 4 × 20 rounded bar, onSurface, centered vertically, 4 inside the ring).
  Clicking the handle or dragging it past half a column toggles wide ↔ small. Drag a tile
  (press-move past the threshold) to reorder; others slide with a 400 ms spring-like ease
  (`EditModeTileDefaults.TilePlacementSpec` damping 0.75, stiffness 400 → use
  `cubic-bezier(0.2, 0, 0, 1)` 300 ms). Dragging a tile out of the container onto the Remove
  pill removes it.
- **Available tiles**, below the container, scrolled with it (the whole edit page scrolls;
  max height as the panel's): sections in this order, each a header row (icon 20 + title
  16 px 500, padding 16 0 8 16) and a 4-column grid of entries: **Connectivity** (Wi-Fi,
  Wired, Bluetooth, VPN, Mobile, Airplane mode), **Utilities** (Power mode, Do Not Disturb,
  Screenshot, Keyboard brightness, Background apps), **Display** (Dark theme, Night Light,
  Auto rotate), **Privacy** (Camera access, Microphone access, Location), **Accessibility**
  (High contrast, Zoom, Large text, Screen reader, Screen keyboard, Sticky keys), **From
  extensions** (`ext:` tiles; section hidden when empty). Each section sits in a rounded
  container like the current one (radius 28, no border, 2 dp gap between sections). Entries
  only for tiles that exist on this machine (e.g. no Mobile without a modem).
- **Entry**: a 48 dp circle (tile color) with the 20 px icon, label under it (12 px,
  onSurfaceVariant, 2 lines max, centered). Not added: a **+** badge (20 dp circle,
  primaryContainer, `list-add-symbolic` 12 px) at the circle's top end; click adds it at the
  end as small (the video's Hotspot) and scrolls the current container to show it. Already
  added: entry at 38% opacity, no badge, not clickable.
- **Reset** pill (secondaryContainer, 36 tall) centered at the bottom → a confirm dialog "Reset
  all tiles?" body "Tiles will reset to their original settings." with Cancel / Reset (spec
  15's dialog look) → stock order, all wide, `known` kept.
- **Undo** reverts the last add, remove, move or resize in this session.
- Every change applies to the live grid immediately and writes `qs-tiles` (debounced 300 ms).

### Probe (`PROBE_STEPS=qsEdit`)
Open QS, enter edit mode, check the top bar, current container radius 28 / padding 10, select
a tile (ring), resize to small (grid spans 1 of 4), move it first, remove it, add Airplane mode
from Connectivity, undo, reset; leave edit mode and check the live grid matches `qs-tiles`;
disable/enable keeps it; screenshots `qs-edit.png`, `qs-edit-available.png`, `qs-small-tiles.png`.

## Rev — Edit page polish (user, 2026-11-11)
"There's uneven gaps (gap between quick settings and connectivity is fine but not the rest).
Also, there is no animation when opening the quick settings editor and the scroll bar is
missing; scroll bar needs to be at the edge." Changes in `features/qsEdit.js`,
`stylesheet.css`, `tools/qs-edit-test.js`. The transition uses Material fade through in the
details pages' style.

- **Gaps**: one **8 px** gap between every card (current tiles, each section), the gap that
  was already below the current tiles; replaces "2 dp gap between sections" above
  (`.andromeda-qs-edit-available` spacing).
- **Transition** (replaces the 200 ms cross-fade under Entry), both ways, 350 ms
  (`adjustAnimationTime`, 0 with animations off or reduced motion): the panel height eases
  with the emphasized decelerate `cubic-bezier(0.2, 0, 0, 1)`; the old view fades out over
  the first 30% (`0.4, 0, 1, 1`); the new one fades in over the rest (`0, 0, 0.2, 1`) while
  scaling 0.92 → 1 from its top center. The timelines start at the first BEFORE_REDRAW after
  the edit page's first paint (painted at opacity 1, the panel held at the old height), so
  the page's slow first frames (~400 + 200 ms at scale 1 nested) don't eat the animation —
  that was why the old cross-fade looked like no animation. The stack is clipped to the
  animating height (`set_clip`, widened by the panel's end padding) during the transition
  and unclipped at rest.
- **Scrollbar at the edge**: the scroll view (`EditScroll`) is allocated over the panel's
  end padding (16 px; from the menu box's theme node, mirrored in RTL) and the body pads
  that side by as much, so content keeps 344 px and is allocated once, at one width. The
  overlay scrollbar (shared Material style, `padding: 4px 4px 4px 0`) sits 4 px from the
  panel's edge, clear of its 36 px corners, and is draggable there.
- Placement easing is skipped (no 0 ms timelines) when animations are off.

## Rev — Edit page design pass (2026-11-11)
- The edit scroll view is a `vfade` (offset 32 px): content scrolled under the top bar or into
  the panel's bottom padding fades instead of stopping at a hard line 16 px above the panel's
  rounded bottom edge, which read as cropped. No fade at rest at the top.
- **Utilities** section header uses the gear (`emblem-system-symbolic`), as the video's 4:46
  frame; `applications-utilities-symbolic` drew an unrecognizable glyph.

## Rev — Reset confirmation fixes (user, 2026-11-11)
- Cancel and Reset in the "Reset all tiles?" card did nothing on a real click. The overlay's
  `event` handler stopped every event, and Clutter 51 cancels a button's ClickGesture when an
  ancestor stops its event. The overlay now lets its two buttons' events through and still stops
  everything else (scrim, card background). Crossing events always propagate; stopping them logged
  `clutter_actor_event: runtime check failed`. The unit test had only emitted `clicked`; it now
  checks what the overlay passes through, and a nested shell confirmed real pointer clicks.
- The scrim dims the whole panel (its 16 px padding and 36 px rounded corners), not only the edit
  page's rectangle: the overlay's layout allocates the scrim to the menu box's bounds, and the
  scrim takes the box's border radius.

## Rev — Shared Quick note and contrast icon (user, 2026-11-11)

Quick note's page and dismissal behavior below is superseded by the 2026-11-12 revision.

- Append a **Quick note** menu tile to the default tiles, before the Active apps footer.
  Use the widget picker's `andromeda-note-category-symbolic.svg` as a symbolic FileIcon.
  There is no checked state. The subtitle is the first line, ellipsized, or “Take a note…”.
  Clicking any part opens the spec 02 details page and focuses the existing `NoteWidget`.
- User mode only. QS edit lists it under Utilities and supports add/remove/resize/reorder.
  Existing custom layouts discover it once through `qs-tiles.known`; removing it thereafter
  survives reload. Reset includes it. Keep the Active apps footer last.
- **Sharing replaces the separate-file proposal.** Quick note edits the first `note` widget
  in `DesktopStore.items` order. Both editors update `config.text` live, with one store-owned
  500 ms debounce and writer. Changes from another view retain the actor, focus and selection.
  Escape, Back, closing QS, unmapping and destruction flush through that same store.
- With no Notes widget, retain text in `desktop.json`'s `quickNote` field. The next Notes widget
  adopts it; removing the last widget retains its text there. Load asynchronously and allow
  Quick note to save with the desktop feature disabled. No `quick-note.txt` file.
- High contrast uses the bundled Material Symbols Rounded 400 filled `contrast` glyph,
  `andromeda-contrast-symbolic.svg`, with Apache-2.0 attribution in `NOTICE.md`. Use FileIcons
  for bundled QS icons; theme-name lookup alone does not search this extension's icons folder.
  Audit of EXTRA_TILES, TILE_ICONS and SECTIONS against installed Adwaita/hicolor and `icons/`
  found no other missing icons.
- Probe `qsQuickNote` covers both edit directions, focused cursor preservation, empty text,
  flush/reopen, hidden storage, widget adoption/removal and saving without desktop UI.
  `qsContrast` resolves the icon through St.IconTheme and checks its rendered alpha mask.
  Screenshots: `qs-quick-note.png`, `qs-high-contrast-tile.png`.

## Rev — Quick note floating card (user, 2026-11-12)

- Any tile activation, including keyboard activation, closes QS and opens one floating
  `NoteWidget` above windows, instead of populating QS. Use a plain `QuickToggle` with
  `toggle_mode: false`; retain the title, icon, live subtitle and Utilities edit controls.
- The card is 280 × 280 dp, inset 16 dp from the primary monitor work area's top and right
  edges (top-left in RTL), below the top bar. Clamp it to small work areas. Match desktop
  Notes: `noteSurface` colors, 28 dp corners and `softShadow`, with no CSS blur shadow.
- Focus the editor at the end after opening, keeping it noneditable until input-method
  focus and respecting locked notes. Keep the shared `desktopStore` note, live updates,
  500 ms debounce and flush behavior, including storage without a desktop Notes widget.
- Fade and slightly scale from the top-right corner (top-left in RTL) using the shared
  motion curves and animation speed; respect reduced motion. Escape, an outside press,
  activating the tile again, locking or disabling close the card and flush. Outside
  presses pass through to their targets; the editor does not take a modal pointer grab.
- The `qsQuickNote` probe now targets the floating card; placement and lifecycle have
  display-free unit coverage. Probes were not run for this revision, as requested.

Rev (user, 2026-11-12): Quick note's tile and edit picker use the original 16×16 `andromeda-quick-note-symbolic.svg` with 2 px weight and symbolic recoloring to match Adwaita QS icons; the widget picker keeps its existing icon.

## Rev — Sliders follow each drag motion (user, 2026-11-11)

- Keep the first press-on-track jump's 250 ms ease. Subsequent motions cancel the ease and
  set fill progress directly, including a motion whose value equals the previous one.
- Shell 51 brightness scales assign `slider.value` directly; volume assigns it through
  `_changeSlider` with its writer blocked. Guard the instance value setter during a drag:
  pointer `_moveHandle` writes win, backend assignments are queued, and release applies only
  the latest queued value with the normal ease and backend writer blocked. Restore the setter
  and method on teardown; retained wrappers delegate after disable.
- Apply the same behavior to the OSD (spec 04), without changing `lib/slider.js` or icon placement.
  `qsSliderDrags` uses real QuickSlider/OSD actors with stub targets, ten virtual-pointer motions
  each, and late backend assignments after every motion. Check thumb position within 1 px,
  the fill's prescribed 6 dp gap, and reconciliation on release.

Validation: display-free QS, edit, desktop-store, widget, motion and panel state tests;
strict schema check, import check and lint. Runtime and screenshot probes are written but
must be run outside the sandbox. Focus/grabs and fractional-scale rendering remain unverified.

## Rev — No tune button where settings can't open (user, 2026-11-13)
On the login and lock screens (`Main.sessionMode.allowSettings` false) the volume row's tune
button is hidden, not shown disabled: the disabled 40 px gray disc with a 38% icon made the
end of the volume slider look broken. The volume track runs to the row's end edge; the
brightness row keeps its Night Light button, so the two tracks end at different points
(user's choice). The button returns when the session mode allows settings again.

## Rev — Night Light stays beside brightness with a customized layout (user, 2026-11-14)
"Night light button is missing from the quick settings." With a customized tile layout
(`qs-tiles` set, or while editing), `_pairNightLight()` returned early and the editor unpaired it,
so the brightness row lost its Night Light button and Night Light became an ordinary tile. Section
"Brightness row" says the row always has the button, as on the Googlebook.
- `_pairNightLight()` no longer checks `this._edit?.customized`; QS edit's `_apply()` no longer
  unpairs it when customized, during edit mode included. The button shows whenever the brightness
  slider shows, customized or not.
- While paired, the editor treats Night Light as not a tile: it isn't in the current tiles, and its
  catalog entry (Display section) is hidden. A saved `night-light` entry in `qs-tiles` is kept as is
  (not rewritten or dropped), so it applies again if the slider goes away.
- Without a brightness slider (no backlight), the tile comes back and follows the layout like any
  other tile, as today; the editor lists it again.
- Tests (`tools/qs-edit-test.js` or the existing QS tests): customized layout with `night-light`
  keeps the button and the tile stays out of the grid; edit mode keeps the button and shows no
  Night Light tile or catalog entry; hiding the slider restores the tile at its layout position;
  disable restores stock as before.

## Rev — Unavailable tiles keep their place (user, 2026-11-15)
"For utilities in the quick settings, if VPN is in the quick settings but not available, it should
still show up on the quick settings but grayed out to avoid layout confusion when editing quick
settings." Today a tile whose stock code hides it (VPN with no connection, Wired with the dongle
unplugged, Bluetooth with the adapter off in rfkill, any tile that sets `visible = false`) drops
out of the grid, so every tile after it shifts.

- **Which tiles**: a tile in the current layout (`qs-tiles` order when customized, the stock order
  otherwise) that has been available on this machine at least once. Remember those ids in a new
  key `qs-tiles-seen` (`as`, default `[]`, no prefs row; one write when an id is first seen, never
  making the layout "customized"). A tile that has never been available (no modem, so no Mobile)
  stays hidden as now. Removing a tile in edit mode removes it as now; it doesn't come back grayed.
- **Live grid**: such a tile stays visible in its place at its size, in the spec's Unavailable look
  (section Tiles: "faded (surface at low alpha, text onSurfaceVariant 38%)"; reuse an existing
  insensitive style if one matches). Subtitle **"Unavailable"** while unavailable; the tile's own
  subtitle comes back when it is available again. Not reactive and not focusable, no menu arrow
  action, accessible state insensitive; keyboard focus skips it.
- **Edit mode**: it is listed in the current tiles with the same faded look and can be selected,
  moved, resized and removed like any tile. Its catalog entry counts as already added.
- **State**: the native visibility the editor already records (`record.visible`, and
  `isNativelyVisible()` for the drawer, spec 65 Rev 2) stays the native value, so the drawer's
  system rows and the Quick toggles widget still see the tile as unavailable. Whenever stock code
  shows the tile again, it returns to normal with no relayout jump.
- Night Light while paired beside brightness is not a tile (Rev above) and is unaffected.
  `background-apps` keeps its own rule.
- `disable()` restores stock visibility, subtitle, reactivity and style for every grayed tile.
- Works at scale 1, 1.667 and 2 and with Large Text (the subtitle wraps like other subtitles).
- Tests (`tools/qs-edit-test.js`): a seen tile hidden by stock code stays in place, grayed, with
  "Unavailable" and not reactive, and recovers its subtitle when shown; a never-seen tile stays
  hidden; seen ids persist and don't mark the layout customized; edit mode moves and removes a
  grayed tile; disable restores stock. Schema check for the new key.

## Rev — Active apps is a tile (user, 2026-11-16)

Board **ActiveAppsTile** (canvas page "Active apps tile"). Replaces the full-width "N apps are active"
row (section "Active apps row" above) with a regular tile. Googlebook ships Active apps the same way:
a tile listed under Utilities in Edit tiles.

- **Tile**: a `QuickToggle` like Quick note (`features/qsQuickNote.js`): same size, look and
  layout as every other tile, never checked (no accent fill), no split arrow. Title **"Active apps"**,
  icon `view-app-grid-symbolic`. A wide tile ends with a `go-next-symbolic` chevron (16 px,
  onSurfaceVariant) at the far end, after the label; a small tile shows no chevron.
- **Subtitle**: one app → that app's name; two or more → "N apps"; none → "None". It updates live
  as apps come and go (the same sources the row used: the stock toggle's `_appsSection` children
  and `notify::title`). Ellipsized like other subtitles; Large Text grows the tile as on other tiles.
- **No apps**: the tile stays in place at its size (the grid doesn't jump) with opacity 60%, subtitle
  "None". It still opens the page, which then shows one centered line "No apps are running in the
  background" (14 px, onSurfaceVariant) under the page subtitle instead of rows.
- **Click** anywhere on the tile (wide or small), Enter or Space opens the Active apps page (spec 02);
  Back returns to the grid. Accessible name "Active apps, <subtitle>".
- **Small tile** (one column): icon only, and while at least one app runs a count badge on the icon's
  top end: min 18 × 18, radius 9, padding 0 5, primary fill, onPrimary 11 px 700 text. No badge at 0.
- **Edit tiles**: a normal tile with id `background-apps` (kept so saved layouts carry over). It can
  be moved anywhere, resized wide ↔ small and removed; the catalog lists it under Utilities as
  "Active apps" with the same icon, and re-adds it like other tiles. Remove every rule that pins it
  last, forces it full width (column span 4), blocks move/resize, centers its preview or hides its
  resize handle. Default order: just before Quick note. A customized layout keeps its saved position
  (today that is last) and its entry's size, which may be rewritten from the forced `wide`.
- **Where it shows**: user mode only, as before; hidden on the lock and login screens (`_restricted()`)
  and the page doesn't open there.
- The stock `BackgroundAppsToggle` stays hidden and keeps feeding the page; only the new tile is
  visible, and only one actor carries the id `background-apps` in the editor, so the catalog, the
  drawer's system rows (spec 65) and the Quick toggles widget (spec 61 B) see one Active apps tile.
  Rename the user-visible "Background apps"/"Background Apps" tile name to "Active apps" there too.
- **Remove** the old row: `_toolbar()`'s `St.Button` in `features/qsDetails.js`, the
  `.andromeda-qs-apps-row` CSS (`stylesheet.css`) and its `dynamicColor.js` rules, and the
  "screenshot goes just before the apps row" ordering in `features/quickSettings.js`.
- `disable()` destroys the tile and restores the stock toggle's visibility and `_syncVisibility`, as
  the row's teardown did.
- Holds at scale 1, 1.667 and 2 and with Large Text.
- Tests: `tools/qs-edit-test.js` (the tile moves, resizes and removes like others; no forced last/
  full width; an old saved layout with `background-apps` last loads unchanged; default order puts it
  before Quick note) and the subtitle rules (0, 1, several apps) and the 60% no-apps look. Update the
  probe steps that look for `.andromeda-qs-apps-row` (`tools/probe/probe-ext/extension.js`) to find the
  tile instead; don't run the probe.

## Rev — Active apps looks like Power Mode (user, 2026-11-16)

The user compared the wide Active apps tile with Power Mode and asked for the same style.
- **Icon circle**: the wide tile's icon sits on the same filled circle as a dual tile's icon (Power
  Mode): same size (20 px icon, 12 px padding, 44 px circle), the same `iconContainer` fill and
  `ink.text` glyph that `dynamicColor.js` gives `.chromeos-qs-dual .quick-toggle .quick-toggle-icon`,
  in dark and light. Hover/focus/pressed change only the tile surface, as on Power Mode.
- **No chevron**: remove the `go-next-symbolic` chevron and its CSS/dynamic-color rules; the label
  runs to the tile's end and ellipsizes there, as on Power Mode.
- **Small tile** unchanged: icon only, no circle (the small-tile rules already strip it), count badge.
- **No apps**: the whole tile, circle included, stays at 60% opacity.
- **Edit tiles** preview: Active apps' wide preview icon gets the same circle as dual tiles'
  (`.andromeda-qs-edit-dual .andromeda-qs-edit-tile-icon`); small preview unchanged.
- Holds at scale 1, 1.667 and 2 and with Large Text. Update the probe check
  `spec01: active-apps-chevron-and-badge` (no chevron; the wide icon has a non-transparent
  background); don't run the probe.

## Rev — Long tile labels fade and scroll once (user, 2026-11-18)

The user asked how Googlebook handles long tile labels. Each label is one line, clipped with
a fade at its end, and scrolls once on its own when it overflows.
For the upstream tile layout, see [AOSP `CommonTile.kt`](https://android.googlesource.com/platform/frameworks/base/+/41cf9d5d613e273de5e5aecd999fc41ac4d66b3b/packages/SystemUI/src/com/android/systemui/qs/panels/ui/compose/infinitegrid/CommonTile.kt).

- **Which labels**: every tile's title and subtitle (`contents._title`, `contents._subtitle`), wide tiles
  only; Active apps included. Exceptions: Do Not Disturb's title keeps its two-line wrap (Rev above),
  small tiles show no label, and the Edit tiles previews stay as they are.
  The Quick note subtitle is a colored note chip (its background is the note color), so it keeps its
  ellipsis: a moving or fading chip would look broken.
- **Shown, not just mapped**: the 2000 ms wait starts when the tile grid is actually presented. When QS
  opens straight onto a details page (the grid mapped at opacity 0), wait until Back shows the grid.
- **Fit**: a label whose text fits is drawn exactly as today (start-aligned, no fade, nothing moves).
- **Overflow**: one line, no ellipsis, clipped to the label's slot. The last **32 dp** at the trailing
  edge fade to transparent. The mask fades the text itself, so it works over any tile color (on, off, hover, pressed,
  unavailable) and in dark and light. The leading edge is a hard clip. RTL: fade at the left end.
- **Scroll once**: 2000 ms after the panel shows the tile, an overflowing label scrolls toward its
  start at **30 dp/s**, linear. A second copy follows after a gap of **one third of the slot width**;
  the scroll covers text width + gap, so it ends with the copy exactly where the text began, then it
  stops (show the original again, translation 0). The fade stays on during the scroll. Each time the
  panel opens it runs again; closing the panel (unmapping) stops it and resets. If the text or the
  slot width changes while shown, restart the 2000 ms wait. No hover trigger: Googlebook scrolls on
  its own.
- **No scroll** when animations are off or reduced motion is on; the fade still shows.
- **Cost**: no polling. The fade effect is enabled only while the label overflows; a timeline runs only
  during the one scroll. Never size or restyle from allocation (defer to a Meta later), as the media
  chip's `MediaTitle` does.
- **Shared code**: the media chip (`features/media.js` `TitleFadeEffect` + `MediaTitle`) already does a
  12 px fade and a 30 dp/s marquee with a one-third gap while hovered. Move the fade effect and the
  scroll into one `lib/` module both use; the media chip's behavior (hover, endless loop, 12 px,
  centered when it fits) must not change.
- **Stock labels**: the stock `St.Label`s stay the tile's labels (style classes, Large Text font,
  accessibility, stock bindings such as subtitle visibility and the subtitle hiding from spec 70).
  If they go into a clip widget, that widget follows the label's `visible`, and every caller of
  `contents._title.get_parent()` (`features/qsEdit.js` small tiles, `features/qsDetails.js` Active
  apps) still gets the labels' box. `disable()` puts the labels back where they were with their
  ellipsize/wrap and translation 0.
- Holds at scale 1, 1.667 and 2 (fade width and speed × `scale_factor`; never the fractional monitor
  scale) and with Large Text, on the user, lock and login screens.
- Tests: a unit test of the scroll math (distance = text + slot/3, duration from 30 dp/s × scale,
  2000 ms delay, one iteration, RTL direction). Probe step `qsLabelMarquee`: give a tile a long subtitle,
  open QS, check no ellipsis, fade enabled only on the overflowing label, translation moves after
  2 s and returns to 0, close resets it; a short label has no fade.
- **Fixed follow-ups (review 3, low)** — A canceled four-finger closing swipe preserves an in-flight
  or finished pass. Closing the panel, returning from details, or changing the text or slot width
  re-arms it. Tiles added during a held reveal keep their pending labels out of paint until the fade
  is in place. Known unrelated probe flakes remain `grid-restored` timing (fails on master too) and
  `mediaScroll` first-finger delta (fails on master).
- **Open follow-ups (review 5, low, not fixed; user asked to stop here 2026-11-18)**: a wrapped label
  is unhidden from a BEFORE_REDRAW later, so on first open it can show one frame late, or one frame
  with a hard cut if its text grew in between (a one-shot `prepare-frame` after layout would fix it);
  a tile another extension detaches while its wrap is pending keeps transparent labels if the grid is
  destroyed before the later runs.
- **Fixed (user, 2026-11-18)**: "For quick settings tiles that are a single line (instead of double),
  the label isn't middle aligned." Do Not Disturb, Keep awake and Screenshot showed their title at the
  top of the tile. Clutter's `show-on-set-parent` (default true) shows an actor when it is parented,
  so wrapping a hidden stock subtitle showed it again (empty, one line tall) and inserting the clip
  showed that too, breaking "follows the label's `visible`" above. `LabelMarquee` keeps the label's
  visibility across its own `add_child`, `wrapTileLabel` syncs the clip after insertion, and
  `restoreTileLabel` keeps it across `replace_child`. The QS test doubles now model show-on-set-parent.

## Rev — Power menu is 172 wide outside, grows with Large Text (2026-11-19)
Found in the spec 70 Large Text review: `.andromeda-qs-power-menu .popup-menu-content` set `width: 172px`
plus `padding: 6px`, and St adds padding to the CSS width, so the menu painted 184 wide instead of the 172
above (Googlebook's width). Decision (user asked for my recommendation, 2026-11-19): the 172 is the
menu's outer width. The content box gets `min-width: 160px` (160 + 2 × 6 padding = 172) and no fixed
`width`/`max-width`, so at text scale 1 the menu is exactly 172 and with Large Text it widens to fit its
longest label instead of clipping it (AGENTS.md: sizes that hold text come from the label). The
desktop menu's 248 is out of scope.
- Check: at text 1 the menu's allocation is 172 logical px wide at scale 1, 1.667 and 2; at text 1.5
  every row label is unclipped (label natural width ≤ its allocation).

## Rev — Drag a tile out of Current tiles to remove it (user, 2026-11-19)
User: "In quick setting's edit mode, allow dragging the tile outside of the active tiles to remove it."
Today a dragged tile is removed only when it's dropped on the **Remove** pill (Edit mode above); a drop
anywhere else outside the Current tiles container snaps it back. Android's and the Googlebook's edit
mode remove a tile that's dragged out of the current grid, so we match that.
1. **Drop outside removes.** Releasing a moved (past the 8 dp threshold) tile drag with the pointer or
   touch point **outside the Current tiles container's box** removes that tile: over the available
   tiles, the top bar (Remove pill included), the Reset row, or outside the Quick Settings panel
   altogether. Inside the container, release reorders exactly as today. Resize-handle drags are
   unchanged (never remove). TOUCH_CANCEL still restores the order from before the drag.
2. **One undo step.** A drag that reordered and then dropped outside is one undo step that restores
   the order from before the drag (the tile back in its original slot), same as today's history rule.
3. **Feedback while outside** (pointer outside the container, drag moved):
   - the ghost fades to opacity 128 (from 220) in 100 ms; back to 220 when it re-enters;
   - the Remove pill shows its `:hover` look as the drop hint (also when it isn't hovered), and it's
     reactive for the drag even if no tile was selected before;
   - no reorder happens while outside: the dragged tile's slot keeps its last in-container position, so
     moving back inside continues the reorder from there.
4. **After the drop:** the tile leaves the grid with the existing removal animation, its catalogue entry
   becomes addable (+ badge) at once, selection clears, `qs-tiles` is written (debounced as today), and
   focus goes to the Current tiles container's next tile (or the previous one when it was last; the
   container when it's now empty). The live grid updates as for the Remove pill.
5. **Accessibility:** unchanged keyboard path (Delete/Backspace, Remove pill). Announce nothing new.
6. **Display scale and Large Text:** "outside" is computed from the container's transformed box in stage
   coordinates (scroll position included, like `_currentPoint`), never from constants, so it holds at
   scale 1, 1.667 and 2 and with Large Text.

Probe (`PROBE_STEPS=qsEdit`, add steps): drag a tile from Current tiles onto an available-tiles section
and release → removed, catalogue entry addable, one undo restores it in its slot; drag out and back in
before releasing → not removed, reordered as the in-container position says; drag past the panel edge
and release → removed; resize-handle drag released outside → size toggles only, not removed; ghost
opacity 128 while outside, 220 inside. Run at scale 1, 1.667 and 2.

## Rev — Edit mode stays smooth (user, 2026-11-24)
User: "The test didn't cover editing quick settings, which is by far the slowest" (worst right after login).
Live recording (2560x1600 at 1.667): the first entry after login is one 783 ms frame (747 ms in a
before-redraw later), 138 ms when warm; while edit mode is open, 25-40 ms laters fire every 70-100 ms during input and
about once a second when idle, each with a full redraw, so edit mode runs near 15 fps; presses on tiles, add, remove,
resize and undo cost 50-157 ms. Probe profile (`PROBE_STEPS=qsEdit PROBE_GJS_PROFILE=1`): a queued `_apply()` costs
1-3 ms outside edit mode and 33-56 ms inside it; one tile press is 119 ms. The cause is `_render()` →
`_renderCatalogue()`, which destroys and rebuilds every catalogue section, button, icon and wrapped label on every
render, and `_render()` runs on every press, select, move, resize, add, remove (twice), undo and every queued
`_apply()` (any watched tile property notify).

### Part 1: steady state (this rev)
1. **Catalogue built once per edit session.** `_renderCatalogue()` rebuilds only when the catalogue's *content*
   changes: its signature is, per section in order, the entries' `id`, `title` and icon identity (`gicon.to_string()`).
   Otherwise each existing entry is updated in place from `added`: `reactive`/`can_focus` = not included, opacity
   97/255, the `+` badge shown only when not included, `accessible_name` unchanged unless the title changed. Entries
   keep their actors, so focus and hover survive a render. The rebuild path keeps today's animation bookkeeping
   (drop queued placement eases of catalogue actors before destroying them).
2. **No writes of unchanged values in `_render()`.** Set a preview's `gicon` only when it isn't `equal()` to the current
   one, `text`/`accessible_name` only when different; style class add/remove as today. `_tileIcon()` returns a cached
   `Gio.Icon` per name, so the same name gives the same object.
3. **One render per action.** `remove()` doesn't render again when `_change()` already applied (it still renders when
   the change was a no-op, so selection clears). The tile press handler and `clicked` (selection only) update just the
   selection state — the selected ring class, handle visibility and the Remove pill — not the whole page.
4. Behavior, layout, focus order, accessibility, undo history and `qs-tiles` writes are unchanged.

Target (probe, scale 1.667): a queued `_apply()` in edit mode ≤ 5 ms; a tile press ≤ 10 ms of JS; add/remove/resize ≤ 20 ms.

### Part 2: first entry stays on cached styles (decided 2026-11-24)
Cause, measured (probe at 1.667, instrumented `_enter`, first entry after start): enter request → crossfade start 422 ms,
→ first later after focus 517 ms. Moving the stock grid out of `menu.box` into the new `_stack` alone costs 139 ms
(`_stack.add_child(grid)`: the whole grid unmaps and re-matches CSS on remap), the page insert 19 ms, the build + `_apply`
while mapped ~200 ms. A catalogue label gets `style-changed` 15 times during one entry and a stock tile 7 times: every
widget is restyled over and over (build inside the mapped `menu.box`, reparent into `_stack`, `_back.grab_key_focus()`
removing `:focus` from `menu.actor`, `:first-child`/`:last-child` updates from the inserts). Live: 747 ms after login.
Rejected: a lazily built catalogue (moves the cost to the first scroll), fewer widgets (the design needs them), texture
pre-warming (the cost is CSS matching, not paint).

**Step A (one commit): no reparenting, build detached.** (Structure verified by fable-solver against the St 51.1
source and in a headless Shell: `st-widget.c` gives `:first-child`/`:last-child` to the nearest *visible* child of any type
but only styles StWidgets; a hidden only child loses both in an idle and regains them on show.)
1. **Slot.** A permanent classless `St.Widget` (`Clutter.BinLayout`, `x_expand`, persistent `HORIZONTAL` accessible state)
   at the grid's index in `menu.box`, installed in `enable()` while Quick Settings is closed. Children, in order:
   `[sentinel, grid, (page), sentinel]`. Sentinels are plain `Clutter.Actor({width: 0, height: 0})`, always visible,
   removed only in `disable()` (same pattern as `features/quickSettings.js` ~150 and stock's grid placeholder). With the
   sentinels holding both ends, neither the grid nor the page ever carries `:first-child`/`:last-child`, whichever is
   hidden. The chain stays all-St (no Clutter.Actor host between `menu.actor` and the views: St focus navigation skips
   non-St children). The slot takes over `_stack`'s role during the crossfade (height transition, clip) and returns to
   natural height with no clip when it ends.
2. **Install and teardown.** Installing the slot changes the grid's theme-node chain once: requeue the existing style
   warm-up (`_queueStyleWarmup` in `features/quickSettings.js`, including its `:focus` variant) after the install, so the
   first open after login doesn't pay the CSS match. `disable()` puts the grid back at its index in `menu.box` and destroys
   the slot and sentinels. The slot has no `child-removed`/`destroy` handler that touches the grid; if the grid or
   `menu.box` dies first (logout), every later call on the slot is guarded and nothing re-adds or touches the grid (a
   destroy handler that re-added a tile once aborted logout).
3. **Overlay offset.** Stock computes the grid's position relative to the box pointer through intermediate actors and
   only listens to `notify::x`/`notify::y` on the grid, the box and the bin. Forward the slot's `notify::x`/`notify::y`
   as `grid.notify('x')`/`grid.notify('y')`, stopped once the grid is dead. Geometry and the overlay offset must equal
   today's at every scale.
4. **Build detached.** The edit page is built and `_apply()`ed with no parent, then inserted once between the grid and
   the last sentinel. While detached nothing may call `get_theme_node()`, a preferred size, `grab_key_focus()` or
   anything that needs the stage; move such calls after the insert. (Headless: building in the mapped tree restyles each
   widget 5-9 times; detached then inserted, once.)
5. **Visibility and focus.** Keep today's mechanism: both views visible during the crossfade, then `outgoing.hide()` in a
   later; on the way back `incoming.show()`. Order on every switch: show incoming, move key focus to its target (`_back`
   on enter, the grid's first tile via `navigate_focus` on leave), then hide outgoing. During the crossfade the outgoing
   view is unpickable with `Shell.util_set_hidden_from_pick` + `slot.queue_relayout()`, cleared at finish; never toggle
   `reactive` on the St views (it flips `:insensitive` over the whole subtree). Never give key focus to `menu.actor` or the
   slot (an ancestor's `:focus` gives the whole panel new theme nodes). While `_crossfading`, Tab in `_editEvent` is
   swallowed.
6. **Leave.** The page fades, is hidden, and is destroyed from the slot; the grid never moves. No class, pseudo-class or
   inline-style change on `menu.box`, `menu.actor` or the slot during enter or leave, and nothing beside the slot in
   `menu.box` is shown or hidden while the menu is open.
Target (probe, first entry): a stock tile restyles at most once per entry and 0 per leave (today 7); a catalogue label
exactly once; enter request → crossfade start ≤ 200 ms (today 422).

**Step B (second commit, after A is merged): page pre-built at idle.** When Quick Settings has been closed for a while,
build the page (detached, as in A) in ≤ 4 ms `PRIORITY_LOW` slices under the same gate stock-style warm-up uses
(`_canWarmStyle` in `features/quickSettings.js`), insert it hidden into the slot (between grid and last sentinel) and
requeue the style warm-up over the new subtree inside the same idle budget (insertion alone resolves nothing). On leave
the page is parked hidden instead of destroyed, with its state reset. The scroll's inline `max-height` is rewritten only
when the string differs (a new value gives the whole catalogue new, uncached theme nodes), or the clamp moves into
`EditScroll`'s preferred height (JS sizes scaled by `scale_factor`). The page is rebuilt on `disable()`, grid destroy and
text-direction change. Entering before the build finishes completes it synchronously. Target: a warm first entry with
crossfade start ≤ 60 ms, a catalogue label ≤ 1 restyle on enter after close/reopen and 0 on leave; if slower, profile
again before anything else.

Probe (`PROBE_STEPS=qsEdit`, add): in edit mode, a render with no catalogue change keeps every catalogue entry actor
(same objects before and after add/remove/resize/select), an added tile's entry loses its `+` badge and becomes
non-reactive at once, a removed one gets it back; a tile title or icon change rebuilds that catalogue. Run at scale 1,
1.667 and 2.
Part 2 probe (`PROBE_STEPS=qsEdit`, add): count `style-changed` from the enter request until one default idle plus one
frame after the crossfade's finish (St applies child classes in an idle; a window ending at finish would pass the old
bug), and the same after leave's dispose: a stock tile that is neither hovered nor the focus target ≤ 1 on enter
(0 when focus was already on a child) and 0 on leave; a catalogue label exactly 1 on enter (Step B: ≤ 1 after a
close/reopen, 0 on re-enter without closing). Log enter request → crossfade start in ms. At every phase: the grid's and
page's pseudo-class strings never contain `first-child`/`last-child`, the slot's pseudo-class string is unchanged,
`grid.get_parent()` is the slot, the sentinels are its first and last child and visible. Keyboard: with edit off, arrows
and Tab still cross the tiles; Tab stays inside the page while editing; focus lands on a tile after leave. Lifecycle:
open → edit → leave → close → open twice; disable while editing restores the grid into `menu.box` at its index; a
logout-order grid destroy; both under `PROBE_G_DEBUG=fatal-criticals`. Scale 1, 1.667, 2 and Large Text: grid stage
position and the stock overlay offset match a run with the feature off.

## Rev — Edit-mode Escape and drag edge cases (2026-11-24)
Open items from the Codex reviews of the Escape fix (856e34e4). User 11-24: "do all of these".
1. **Drag rollback keeps tiles discovered mid-drag.** Escape or a touch cancel during a tile drag restores the
   order the layout had when the drag began, but a tile that appeared during the drag (a toggle that registered
   while dragging) is kept in that order (where the stock grid placed it) and stays in `known`; it is never saved as
   removed.
2. **A canceled or unfinished drag doesn't customize the layout.** A drag that is canceled (Escape, touch cancel,
   dropped back where it started) leaves `_customized` and the saved JSON untouched, so a user still on the default
   layout stays on it. A drag held past the 300 ms save debounce does not save the provisional order; only a
   completed drop (or the edits before the drag) is saved.
3. **Escape still works after a reopen during the close animation.** If Quick Settings is reopened while its close
   animation runs and edit mode is still active, the Escape filter is installed again on open (one filter at a time),
   so Escape leaves edit mode instead of falling back to stock close.
4. **Remapped Escape.** The filter latches an Escape press and swallows its matching release by input device and
   hardware keycode, not keysym, so a remapped key (for example `caps:escape_shifted_capslock`) whose release reports a
   different keysym releases the latch. A latch also clears on key focus loss, QS close and disable.
5. **Discovery preserves the original drop slot.** Rebuild the provisional order from the reconciled baseline and reapply only the dragged tile's move; a drop in its original slot leaves the stock layout unsaved.
6. **Undo keeps newly discovered tiles.** Merge discoveries into existing Undo orders so undoing an earlier edit keeps the new tile included.
7. **Close abandons the active drag.** Invalidate it when QS starts closing and defer ghost cleanup and layout rollback, even if QS reopens before the close finishes.
8. **Reopen restores editor focus.** Once QS has its grab, focus a still-valid editor control, with Reset's Cancel button or Back as the fallback.
9. **Mouse releases match the drag.** Only a release from the initiating device and button can end a mouse drag.
10. **Held Escape keys are independent.** Track each device and hardware keycode so a fresh Escape can dismiss the next editor layer while another Escape is held.
Tests: unit cases for each in `tools/qs-edit-test.js` and qsEdit probe steps for drag discovery, Undo, reopening, focus, and overlapping releases and Escape presses.
### Drag ownership (fable-solver, 2026-11-24, after two review rounds)
Root cause of the repeated drag edge cases: no single owner or commit gate, and the provisional order mutated step by step.
Wider finding: on a stock layout with a hidden tile beside a visible one (`[wifi, wired(hidden), bluetooth]`), dragging Wi-Fi
past Bluetooth and back customized the layout and wrote `qs-tiles`; Ctrl+Left/Right had the same bug.
5. **Derived order.** During a drag `layout.order` is always `placeTile(drag.before, id, anchor, visible, size)` (new pure
   helper in `lib/qsTiles.js`: places only the dragged tile beside a visible anchor; unchanged visible order returns `base`).
   A rebase after discovery sets `drag.before` to the reconciled order. Ctrl+Left/Right moves one visible slot the same way.
   History is unchanged until the drop.
6. **One owner, one gate.** A press or touch-begin from anything while a drag is live rolls it back and is consumed; a preview
   press starts a drag only when no drag exists and its preview is current. Every owner motion/end first checks the drag is
   live (`this._drag === drag`, not abandoned, editor interactive, preview current, backing tile still in the grid
   and available); otherwise it rolls back. Touch ownership matches the source device and sequence slot.
7. **Close start.** `ShadeReveal.closing` (animated close, pull, deferred unmapped close) makes the editor non-interactive;
   `_prepareShade(false)` calls the editor's idempotent `abandonDrag()` (also from `open-state-changed(false)`), which defers
   ghost cleanup and rollback to one tracked later. Nothing commits while closing.
8. **Lifetime.** After any call that can render synchronously, re-check the drag and re-resolve actors from `_previews`.
   Shade settle restores focus only while the editor is enabled and its grid is alive.
Known limits: non-drag edits (+, Remove, Delete) during the 300 ms close still save; a competing press is spent; any pull on
the open panel rolls a drag back; `_previews` lags one render for a tile that just became visible.

Known limits: a second finger landing outside the popup can dismiss Quick Settings while a touch drag is active.

Known limits: with mixed tile sizes, returning to the original press point can still save a reorder if the point falls in a gap.

## Rev — Style warmup never stalls (2026-11-25)
Probe evidence (qsStyleChain at 1.667, 3/6 runs, master 9a250172): 22 s after the last input, `_canWarmStyle()` is true,
`_styleWarmId` is 0, `_styleWarmStack` still holds 9-10 entries and the editor prebuild is pending, so nothing resumes the
warmup until the next input-idle transition and the first Quick Settings open is cold (the 30 ms+ first open). Rule: whenever
warmup or prebuild work is pending and a blocking condition of `_canWarmStyle()` clears (startup complete, overview hidden,
modal popped, menu closed/unmapped, stage/primary monitor available, grid rebuild done, idle reached) the warmup is scheduled
again; a slice that returns early because a condition is false leaves a way to resume (no lost wakeup). No polling timers.
The probe gate waits for the queue and prebuild to finish (`_styleWarmStack === null && !_needsPrebuild`), not just the source.

## Rev — Dark tile hover stays off the panel (2026-11-26)
In dark mode the `tile` (neutral 6 at 54 % over the tone-20 panel) is darker than the panel, so M3's 8 % `onSurface`
hover layer lands back on the panel's own color (seed #408b40: panel #253423, hovered tile #253424) and a hovered
tile seems to vanish. In dark, state layers on `tile` use 12 % hover and 16 % pressed (the same values as the
Wallpaper-colors-off palette, spec 69); light stays 8 %/12 %, and layers on other surfaces (primary, panel,
secondaryContainer…) keep 8 %/12 %. Applies to every tile-based surface: QS tiles and split buttons, notification
cards, Stash/clipboard rows, sub-menus, Quick Share tiles, OSD rests. Tests: unit — for several seeds and every
style, in dark the hovered and pressed tile differ from the panel by at least ΔL* 2 (1.5 for the Vivid style)
and from each other.

## Rev — Unchanged stock writes don't dirty the edit page (2026-11-26)
Stock tile syncs (e.g. Bluetooth's `_sync`) reassign unchanged values through the edit-mode property overrides. Those
writes still queue the override restore but no longer mark the edit page dirty, so they don't re-run its idle prebuild
and style warm-up (found by the qs-edit probe's dirty-source stacks).

## Rev — Resize handle reads on an active tile (user, 2026-11-29)
In edit mode the resize handle bar is `onSurface` (light in dark mode), so on an active tile (accent fill) it was a
pale bar on a pale tile. The handle is a sibling of the tile button in the preview, so CSS can't follow the tile's
`:checked`. Whenever the preview syncs, the handle gets `andromeda-qs-edit-handle-on` when the tile's fill is the
accent: checked, not unavailable, and not a wide dual tile (wide dual tiles keep the surface fill and only their icon
chip turns accent). On that class the bar takes the active tile's foreground: `-st-accent-fg-color` in the static
CSS (dark and light) and `onPrimary` in the dynamic-color rules, the same color as the active tile's icon.
Tests: unit — the class follows checked/unavailable/dual/small; the dynamic rule uses `onPrimary`.

## Rev — Read the active overlay offsets in the edit probe (2026-12-07)

Quick Settings detaches the stock position bindings while its allocation constraint is active.
The slot geometry probe now reads the retained bindings in that state and the attached stock
bindings after disabling the feature. It samples both after allocation and the queued offset
updates, and requires finite positions and offsets before comparing them.

## Rev — Icon refresh after display-scale changes (2026-12-07)

At a new display scale, St could replace an icon's texture during Clutter's stage-view update,
leaving the new texture without an allocation. Quick Settings defers those refreshes in the menu,
its detail overlay, and Edit tiles, including icons added as the editor builds its catalog.
The calendar panel, drawer search entry, and dash managed by the desks overview use the same
deferred refresh. Rebuilding the editor or disabling a feature releases its icon watches.

## Rev — Defer stock menu arrows on reopen (2026-12-07)

Disabling the Quick Settings redesign brings back the stock menu arrows. Reopening the menu
could then replace the Power Mode, Swoop Share, and Keep awake arrow textures during stage-view
updates. The Shell menu keeps its deferred icon refresh through both layouts, including its detail
overlay. Closing cancels the pending idle until the icons map again. Runtime teardown releases the watch.

## Rev — Build name under the tiles (user, 2026-12-10)

While Andromeda is a nightly (`version-name` is `nightly-MMDDYYYY`), the last row of Quick Settings names the build and its commit in small secondary
text, after a bug icon: `Andromeda Nightly 12112026 · 44894b126`. The icon and text are centered as a pair, and the text's
middle lines up with the icon's. The top bar shows nothing (user, 2026-12-10).

- **Text:** `version-name` from metadata and the first 9 characters of `commit` in `build-info.json`. `nightly-12112026` reads
  "Nightly 12112026". A copy without `build-info.json` (a git checkout) shows only the name.
- **Never on public builds:** any other version name has no row: no text, no bug icon, no space kept for it. The version name decides,
  not the update channel, since the public channel carries the nightlies until Public Beta 1 (spec 122, Channels and build names). What's New doesn't use the bug icon
  either, because its older entries stay listed on public builds (user, 2026-12-10).
- **The running build:** an update replaces `build-info.json` while the old code still runs, so `extension.js` loads
  `lib/buildLabel.js` at startup, which reads the commit once per Shell process.
- **Icon:** `icons/andromeda-bug-symbolic.svg`, ChromeOS's beta channel beetle, 14px in the text's color.
- **Where:** the row is the last child of the grid and spans every column, so the details pages, Edit tiles, the shade reveal
  and the cached grid height handle it like any row. Tiles that other code adds later go above it. Edit tiles doesn't track it.
- **Place:** the text is midway between the last tiles and the panel's bottom edge, 16px from each (user, 2026-12-10).
- **Look:** 9pt, dimmer secondary text (`textVariant`, like tile subtitles with wallpaper colors on), not reactive or focusable. It shows wherever Quick Settings does, including the lock
  and login screens.
- **Test:** `tools/build-label-test.js` covers the text. The qsEdit probe checks that only a nightly has the row, that it is the grid's last visible child and below
  every tile, after a late tile is added, and that the icon's and text's middles match and the pair is centered in the grid, within 1px,
  and that the gaps above and below the text match within 1px.

## Rev — Default tile layout (user, 2026-12-14)
The user's own layout becomes the default for new installs and for Reset. The `qs-tiles` default stays `''` ("not customized");
`resetTiles()` in `lib/qsTiles.js` builds it. Two columns, as the user sees it on the laptop:

| | |
|---|---|
| Wi-Fi | Bluetooth |
| Power Mode | Dark Mode |
| Swoop Share | Focus |
| Do Not Disturb (small) + Keep awake (small) | Screenshot |
| Active apps | Quick note |

- Order, absent tiles included so a device tile that appears later takes its place: wired, wifi, mobile, nm-bluetooth, bluetooth,
  power-mode, night-light, dark-mode, quick-share, focus, dnd (small), keyboard-brightness, rotation, keep-display-on (small),
  screenshot, background-apps, quick-note. Everything else is wide.
- VPN and Airplane Mode start in the add list (in `known`, not in `order`); the user confirmed this. Both can be added in Edit tiles.
- Other present tiles (extension tiles, `ext:*`) go wide in stock order before Active apps and Quick note, which stay last (rule
  from the earlier Rev).
- The default catalog includes present tiles, every listed tile, and VPN and Airplane Mode. Reset also keeps previously removed
  tiles in the catalog.
- A tile discovered later in a saved layout (`discoverTiles` / `insertTile`) goes wide before the run of Active apps and Quick note
  that ends the order, so the two stay last after Reset, after Undo and in any layout where the user left them last. Once the
  user puts another tile after them, new tiles are appended. Undo snapshots take a discovered tile by the same rule.
- No migration (rule until Public Beta 1). The user already has this layout saved, so nothing changes for them.
- Airplane Mode's top-bar icon follows native rfkill availability and the on/off state while the tile is in the add list. The
  `_sync` patch and the rfkill callback end with the tile or with the indicator, whichever is destroyed first. Disabling Edit
  tiles restores stock indicator behavior.
- Reset always saves a normal layout (order + known), also when nothing was saved and the order already matched; there is no
  "reset but not customized" state. Undo restores the previous layout and keeps newly discovered tiles.
- The Edit tiles probe checks the two small tiles after Reset and checks that tiles discovered during a drag, in the default
  layout and in a saved one, appear before Active apps and Quick note.
- Owed: a look at 1.667 and with Large Text, for the small pair.

### Default layout, review 3 (2026-12-14)

- The first edit refreshes the unsaved default from the current tile inventory before taking its Undo snapshot. If an extension
  tile leaves before the edit or during its first drag, the first save and Undo snapshot both omit it, even while reconciliation
  is queued.
- Reset forgets absent extension tiles that were in the grid. When one returns, it joins the grid as a wide tile before Active
  apps and Quick note. An absent tile the user previously removed stays in the add list when it returns.
- Undo Reset restores the previous order, sizes and catalog. If a tile returned after Reset, Undo keeps its old slot and size
  when it had one and keeps any newly discovered tile in the layout.

## Rev — A dragged tile never flips back and forth (user, 2026-12-15)
User (screencast): in Edit tiles, a small tile held over a wide one swaps with it continuously.
Cause: each motion event moved the dragged tile to the other side of the tile under the pointer. A wide tile that makes room for
a small one can stay under the pointer, so the next event moved it back.
1. The drop place comes from the pointer's grid cell (`dropAnchor` in `lib/qsTiles.js`), not from the drag direction alone. The dragged
   tile moves to the slot nearest the target that covers that cell. Equal tiles still swap on entry; a small tile passes
   a wide neighbor in its row once the pointer is past the neighbor's middle, and returns by the same rule. Across rows the
   tile takes the slot under the pointer at once, also when that is the near half of a wide tile that moves away.
2. If no slot covers the cell, the tile goes before or after the target by which half the pointer is on, and only when asking again
   at the same cell gives the same answer. Otherwise the order stays.
3. Right-to-left layouts mirror the column; a tile owns its logical start edge, and its end edge belongs to the gap. The cell is matched against the current order, so a second event before the next
   allocation cannot flip the tile either.
4. While a tile is held, Current tiles keeps its tallest height (`heldHeight` in its layout, as minimum and natural height, released on drop or cancel). A reorder that saves a row
   would otherwise leave a still pointer outside the container, and the release would remove the tile.

Tests: `tools/qs-edit-test.js` runs every size mix of five tiles, each dragged tile, reachable order and pointer cell, and checks that a
still pointer moves a tile at most once. The qsEdit probe shakes the pointer on both halves of a wide tile.

## Rev — A drop commits against the live tiles (review 3, 2026-12-15)
Review: a drop could save a reorder against a tile that had already left. While a grid refresh was still queued, the dragged tile's
provisional place leaned on the departed tile's stale preview: the visible order stayed the same, yet `qs-tiles` and Undo changed.
1. A release first runs the queued refresh (`_flushApply` in `features/qsEdit.js`): the same apply and page render the next frame
   would run. A release before the refresh therefore ends like a release after it. A tile that arrived is on the page, in the saved
   order and in the Undo snapshot. A move that only crossed a departed tile is no move: the default layout stays unsaved, and a saved
   layout gets no Undo step.
2. Only the tile inventory is brought up to date. The pointer is still matched against the last allocation, the frame the user saw, so
   a release on a slot places the tile among the tiles that are left, and a release outside the painted card still removes the tile.
3. Delete, Backspace, Ctrl+Left/Right and Ctrl+Space run the queued refresh first as well. If the selected tile has left, the key is
   spent without an edit.
4. The Remove hint follows the card under a still pointer. A discovered tile can add a row under a tile held just below Current tiles;
   after that allocation a later tests the last pointer position again and updates the hint and the ghost, as a release there would
   keep the tile. Allocation itself restyles nothing.

5. Review 4: every input that edits the layout passes one gate, `_editInput`: the Remove, Undo and Reset buttons, an add-list entry,
   the resize handle, the edit keys and a drag's release (reorder, resize and drag-out). It runs the queued refresh, then checks
   that the tile the input names is still on the page as the same preview or add-list button. If not, the input is spent: Remove,
   resize or add of a tile whose extension just unloaded edits nothing, so the tile keeps its slot for when it returns.
6. Review 4: the edit grid's layout keeps the slots of its last allocation (`slots`) apart from the preview actors, and the pointer's
   cell is read from them. A release over the slot a departed tile was painted in still has a cell; the refreshed order decides which
   tile holds it, and the dragged tile takes its place.
7. Review 5-6: when no tile holds that cell in the refreshed order (the departed tile was last in its row, or alone in the last row),
   the drop leaves the order alone, exactly like a release in empty space. That is also what a release after the refresh does, since
   the new allocation has no slot there, so the result never depends on which ran first. An add-list click names a tile by its ID:
   a refresh that rebuilt the add list still lets the click add that ID if the list still offers it, including a new instance of the
   same extension tile, which is the same tile in the saved layout.
8. Review 7: a release reads the slots the refreshed children will get (`pendingSlots`: the same packing as the allocation, in the
   last allocation's box), not the painted ones. A release before the refresh is allocated and one after it are the same calculation,
   including a release in a gap that a departed wide tile opened. Motion keeps reading the painted slots; whether a release is outside
   the card (and removes the tile) is still decided by the painted card.
9. Review 8: a slot only says which row was hit and that the pointer is on a tile, not in a gap; the fractional column comes from the
   grid (`grid`: start, column width and gap of the last allocation), so a still pointer reads one column from the painted and from
   the refreshed slots and a release never moves a tile a second time. A release locates the pointer in the card before it runs the
   refresh: on Mutter 51.1 the transform can allocate a card the refresh just grew, and a release outside the painted card must
   still remove the tile.
10. Review 9: a column runs from its start edge (exactly its index) to the centre of the gap after it (the next index), so a small
   tile passes a wide one exactly at the wide tile's middle, the centre of its inner gap, in both directions. A drag keeps the card
   it last saw (`drag.frame`: the ScrollView's stage offset, the viewport, Current tiles' place and size and the scroll value),
   taken at each motion and after each settled allocation; a release is judged against that frame and never transforms the pointer
   after the refresh, so a card the refresh grew can't take in a release below the painted card.
11. Review 10: the frame is sampled at the press, at every motion (also below the drag threshold), after a settled allocation and
   when the scroll value changes (St scrolls without reallocating), always from the last pointer position. It keeps the ScrollView's
   inverse transform with its scale (two sample points), so a release elsewhere during the 0.92-to-1 entry maps correctly. A motion
   reads its point from the frame it just sampled. Ending a drag drops its queued hint update and its scroll watch. The column scale
   is one linear map whose integer boundaries are the centres of the gaps (`(along + gap / 2) / (column + gap)`, clamped to the hit
   tile's columns), so each side of a wide tile's middle reads as that side in both directions.
12. Review 11-20: the drag judges the card as last painted. While the editor is open it keeps one snapshot (`_painted`): the
   ScrollView's inverse transform, the viewport and card bounds with the scroll value, and the tile slots and columns. The
   stage's `after-paint` replaces it, only when the card is mapped, laid out and on the painted view (the stage paints one
   monitor at a time, and a parked page keeps its old views). The slots carry the text direction they were packed in. The press,
   the motions and the release's inside/outside test read only the snapshot, so a scroll, a grown card, a moved slot or the
   entry scale counts once it is on screen; a release still picks its slot from the packing the queued refresh leaves, in the
   painted grid. A display scale (also a fractional one), monitor layout or text direction that changes while Edit tiles is open
   ends it: a drag moves nothing, no click or key edits the layout any more, Quick Settings shows its tiles again, and the next
   visit lays the page out anew. Before the editor's first paint a press starts no drag. Nothing restyles on a signal, the
   allocation stack or the paint: when a new snapshot changes whether the held pointer is outside, a tracked later updates the
   Remove hint (only then, so a still drag doesn't keep frames coming). Leaving the editor, or losing the grid or menu, ends the
   paint watch; ending a drag drops its later.

Tests: `tools/qs-edit-test.js` runs each race twice, with the release before and after the refresh, and compares the page, order,
Undo and saved value: arrival, departure of the neighbor, and both, on the default and on a saved layout. It also allocates the card
from its preferred height after a row came and went, releases in the retained strip, and checks the hint after a row grows the card.
For the gate it selects, resizes and adds an extension tile, unloads the extension, and activates each control before the refresh.

## Rev — A muted volume slider keeps its level (user, 2026-12-15)

Muting no longer drops the meter to 0. Like ChromeOS, it stays at the volume unmuting returns to and turns gray.

1. Applies to every slider of a stream that can be muted: Quick Settings output and microphone, the volume OSD (spec 04), the
   Sound page's Output, Input and app rows (spec 02) and the Volume mixer widget (spec 61).
2. Fill and thumb: onSurface at 38% over the tile color (`mutedTrack`; `rgba(128,128,128,0.6)` without dynamic color). The inactive
   track doesn't change. An icon on the gray fill uses the popup text color. Nothing moves or eases on mute or unmute.
3. The slider's value is the stream's volume while muted. `lib/mutedLevel.js` replaces the 0 stock passes to
   `StreamSlider._changeSlider`, and restores stock on disable. The OSD also reads `getLevel()` itself, because a mute request can
   carry level 0 or arrive before the sink reports the mute, and because the Quick Settings feature can be off.
4. Moving a muted slider unmutes at the new value, as before; dragging it to 0 mutes. A press that leaves the value alone (a muted
   slider at 100% pulled further) unmutes on release. A drag that ended at 0 never does, whatever level arrives late.
5. The Sound page's Output and Input rows write while dragged. They forwarded their drag to the stock slider, whose drag guard
   (2026-11-11) took the pointer values for backend echoes and dropped them, so a drag there never changed the volume.
   `trackMirrorDrag` in `lib/sliderDrag.js` guards the row's own slider and marks the drag on the stock item instead.

Known limit: scrolling up, or the Right key, on a muted slider already at its maximum changes nothing, so it stays muted. The mute
button, a press on the slider, or any step down unmutes it.
Known limit: with the Quick Settings feature off, dragging the muted OSD slider to exactly 0 keeps the sink's old volume, which
comes back on unmute (stock's hidden slider already reads 0, so it doesn't write).
Known limit: stock's Slider sends no `drag-end` for a canceled touch drag, so the slider can ignore new levels until the next drag
(also before this change).
Known limit: if an app quits while its Volume mixer slider is held, the row can pass to the next app, and the release acts on that
app (the drag already did before this change).
Known limit: if a nonzero level reaches the mixer in the last moments of a Sound page Output or Input drag that ends at 0, the release
applies that level and unmutes. Drag to 0 again, or use the mute button.
Known limit: pressing the zero end of an already muted app slider (Sound page or Volume mixer) unmutes the app if another program changes
its volume during the press.
Known limit: pressing mute within the 100 ms after a volume key restarts the OSD's fill animation, so it ends slightly later.

Tests: `tools/media-widgets-test.js` (level helper, mixer widget) and `tools/quick-settings-test.js` (OSD release, Sound page drag). Probe: `osds`
and `sliderIconMotion`.
