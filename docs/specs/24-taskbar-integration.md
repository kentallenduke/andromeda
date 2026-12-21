# 24 Googlebook taskbar integration

**Approved 2026-11-05:** build A, B, C and D, plus two visual changes from E: icon circle
plates behind non-square icons, and a near-opaque bar (`surface` at **0.94** instead of 0.56,
light fallback `rgba(250,250,251,0.94)`; the solid maximized state stays). All of it applies
only while `taskbar-enabled`; no new settings keys. Build split: A in its own module
(`features/quickSwitch.js`); B–E in `features/taskbar.js`.

User request (2026-11-04): "Look at the Googlebook taskbar again and see how you can integrate
its design further into GNOME. Ours is close but not quite there."

"Get started with your Googlebook" (2:40–3:40) and Mishaal Rahman's 2880×1800 capture
show the baseline taskbar geometry from spec 10. The bar is 56 dp high. A 68×48 dp launcher
slot initially used a 62×36 dp pill. App icons are 40 dp at 64 dp pitch, with a 3×21 dp
divider and a 12×2 dp running indicator.

## A. Alt+Tab = Googlebook keyboard quick switch (recommended first)
Replaces GNOME's app/window switcher popup (Alt+Tab, Super+Tab; Alt+` stays stock) while
`taskbar-enabled`.
- Container: horizontal row centered above the taskbar, bottom **24** above the bar's top,
  **16** from the monitor ends, padding/spacing **16**, radius **28**, fill `surfaceBright`,
  1 px stroke `outlineVariant` at 20 %, shadow blur **40** y **10** black 20 % (dark) / 10 %
  (light) via lib/softShadow.js.
- One card per window, most recent first: **168×276**, radius **16**, the window's live
  thumbnail (Clutter.Clone, aspect-fill, clipped by RoundedClip) with the app icon **52**
  centered over it; the title under/over it in 14/20 `onSurface`.
- Selection: **3 px** ring **5 px** outside the card (`secondary` for keyboard focus,
  `primary` on hover). Tab/Shift+Tab/arrows move; releasing Alt activates; Esc cancels;
  click activates. Scroll buttons 36×64 radius 18 when it overflows; no wrap of the view.
- Motion: container fades 83 ms; content slides from x −32 (500 ms emphasized) and y −40
  (333 ms emphasized-decelerate), alpha in after 83 ms delay; close = y −40 (333 ms
  emphasized-accelerate) + 83 ms fade.
- "No recent items" pane (32 icon + 14 text) when there are no windows.

## B. Taskbar overflow
When pinned + running icons don't fit, the last slots collapse into an overflow button
(stacked mini icons) that opens a grid popup of the hidden apps;
today our row just shrinks/clips.

## C. Drag-to-pin placeholder
Dragging an app from the drawer or a window's icon over the bar opens a gap with a dashed
placeholder at the drop index, then animates the icon in.

Spec 31 Rev 20 also accepts drawer, taskbar and overflow app drags on the visible desktop.
A desktop drop adds or moves its shortcut there, leaving taskbar pins and their order
unchanged. Taskbar drag-end still clears drop feedback and refreshes the app list.

## D. App menu "Manage windows" row
For apps with 2+ windows, the stock AppMenu gets a row of window thumbnails (click to
focus, × to close) above the window list.

## E. Visual options (the user decides)
- Icon plates: Googlebook shows every app as a uniform 40 dp circle. GNOME icons vary in
  shape/padding (Files reads as a thin rectangle next to Software). Spec 19's shaped icons
  were removed by the user on 2026-11-03; a narrower option is a subtle `surfaceBright`
  circle plate behind non-square icons only.
- Bar opacity: Googlebook's dark bar is ~opaque `surface`; ours is `surface` at 56 % by the
  user's earlier choice.

Not adopted: the second "remote apps" pill (apps streamed from a connected Android phone).

## *Rev 2* Tinted bar and the Googlebook launcher pill (user report 2026-11-05)

1. **Tint.** The bar reads as flat gray. Keep the 0.94 alpha, but tint it: surface =
   `layer(c.surface, c.primary, 0.08)` (Material's surface tint at elevation 2) in both
   themes; the solid (maximized) state uses `layer(c.surfaceContainerLowest, c.primary, 0.08)`.
   The static fallbacks in stylesheet.css follow (mix the fallback primary in at 8%). The
   overflow popup and tooltips are unchanged.
2. **Launcher pill.** The **68×48 dp** button has **4 dp** top and bottom insets and
   **0 dp** side insets. The previous **62×36 dp** shape with **18 dp** corners becomes
   a **68×40 dp** capsule with **20 dp** corners. Fill it with **surfaceContainerHighest**
   in both themes, replacing the dark **16%** onSurface lift and the light white fill with
   **1 px** outline. Use **primary** while the drawer is open. Glyph colors are onSurfaceVariant
   and onPrimary, respectively. Hover/pressed layer onSurface at **8% / 12%** over the fill.
   The pill extends to the slot's right edge and retains the divider spacing.

## *Rev 3* Fully opaque, one color (user report 2026-11-05)

The bar is **100% opaque** at rest, with neutral tone **98** in light and **6** in dark
before the Andromeda tint. Show/hide animates its alpha between **0 and 1**.

- `.andromeda-taskbar-surface` is opaque: `hex(layer(c.surface, c.primary, 0.08))`; the tint from
  Rev 2 stays (the user asked for it; the Googlebook's chroma comes from neutral1). Replace 0.94.
  Same for the fallbacks in `stylesheet.css`.
- With no translucency the separate maximized color has no purpose and Googlebook has one color:
  remove `andromeda-taskbar-solid`, `_queueSolid`, `_setSolid`, `_solid*` and their signal connections
  and rules, and any probe check of them. Check first that nothing else reads them.
- Probe: the surface's background alpha is 255 in light and dark, with and without a maximized window.

## *Rev 4* The divider moves between pinned and unpinned apps (user report 2026-11-05)

The row has two divider slots. Both use the same dimensions and appearance.
Public reference for the divider popup: [Launcher3 TaskbarDividerPopupView](https://android.googlesource.com/platform/packages/apps/Launcher3/+/refs/heads/main/quickstep/src/com/android/launcher3/taskbar/TaskbarDividerPopupView.kt).
Here, recents are running apps that aren't pinned. LTR order:

    all apps · [divider A] · pinned · [divider B] · recents

- **B** is visible when there is at least one recents item; **A** is visible when there are none.
  So exactly one shows: with an unpinned app running, the line sits between pinned and unpinned and
  **nothing separates the launcher from the first pinned app**.
- No pinned and no recents: neither shows (`if recents empty && pinned empty: A = GONE`).
- No pinned apps but some recents: B shows, A doesn't.
- RTL mirrors the same order.
- Both dividers are 3×21, vertically centered, with round caps and `outline` fill.

Implementation in `features/taskbar.js`:
- Today's divider keeps its slot (A) and its measured spacing. Add B as a second slot in the row
  between the last pinned app and the first unpinned one, moved with row changes.
- B's geometry, derived from A's measured spacing (line center to the next icon's visible edge 28):
  slot width 32, line centered, so 28 from both neighbors' visible edges. The pitch across B is
  therefore 96 instead of 64. A's width collapses when hidden, so the launcher pill's right edge
  to the first icon's visible edge is then 24 + 28 − (A's slot width) as the row works out; check that
  the launcher's slot + the first app slot still leave no overlap, and report the number you get.
- `ROW_START`, `_dropPosition`, the drop gap, `iconGeometry`, overflow width and icon animations
  must account for whichever slot shows. Overflowed unpinned apps don't count: B shows only when
  an unpinned app is visible in the row. The overflow button stays after the last visible app.
- Motion: when an app's pin state or running state moves the divider, A and B's width and opacity
  ease with the same duration and curve as the existing add/remove-app animation, so the row recentres
  once and doesn't jump. Reduced motion jumps. A dragged app crossing from unpinned to pinned follows
  the same path.
- Right-clicking B opens the same menu as A (its empty-area menu, "Always show Taskbar").
- Pinned app with windows stays in the pinned part, as now; only unpinned running apps count.

Probe, including at scale 1.667: pinned only → A visible, B absent or zero width; launch an unpinned app →
B between the groups, A zero width, row centered, 28 from both neighbors; pin it → back to A; unpin a
pinned running app → B again; no apps → neither; overflow with only overflowed unpinned apps → A;
RTL order; drop positions land on the right side of B; no JS ERROR or CRITICAL.
`PROBE_MODE=shots`: `taskbar-divider-pinned.png`, `taskbar-divider-unpinned.png`.

## *Rev 5* Inverted top corners; screen corners match (user request 2026-11-05)

Supersedes spec 10 *Rev 5* "No curved corners". Measured on the Googlebook (Mishaal Rahman clip,
2880×1800, frame 0.2 s; pixel rows at the left edge): the bar's color starts 28 px above its top
edge at x = 0, ~16 px at x = 4, ~12 px at x = 8, ~4 px at x = 16, so it is a **concave** corner of
**16 dp** (88 px bar = 56 dp). The area above the bar reads as a rounded rectangle.
The square variant uses **0 dp** corner roundness and was later selected in Rev 9.

- Two corners, 16×16 logical, sitting directly on the bar's top edge at the monitor's left and right:
  the square minus a circle of radius 16 centered on the square's top-inner corner. One `St.DrawingArea`
  each, non-reactive, children of the bar's sliding actor at y = −16 and **outside** the clipping `base`
  (`clip_to_allocation` would cut them off). Antialiased in Cairo. No box-shadow, no blur, no shader.
- Color: exactly the bar's surface color, read from the surface's theme node, repainted when the
  style changes (deferred to an idle per AGENTS.md, never in allocation). Since Rev 3 the bar is
  opaque, so no seam can show.
- They take no input and don't change struts, the input region or the overlap rect, which all stay the
  56-tall bar. Clicks in those 16×16 squares reach whatever is under them.
- They move and hide with the bar: autohide's slide distance grows to 72 (56 + 16); hidden, overview
  and fullscreen rules equal the bar's. Every monitor's bar has its own pair. The drawer's sheet and
  scrim keep drawing above them as they do above the bar; check the taskbar-drawer clip.
- **Screen corners**: `features/screenCorners.js` `RADIUS` 18 → **16** (so the top screen corners equal the
  bar's). `workspaceCorners.js` imports it; check that nothing hard-codes 18. Update any test that does.
- Probe, at scale 1 and 1.667: corner actors are 16 × scale, stuck to the bar's top edge and monitor
  edge, on each monitor; pixel just above the bar at the far left is the bar color, pixel at (16, −16)
  isn't; dark and light; struts and input region unchanged; autohide leaves no corner on screen; a click in
  the corner square reaches a window behind it; no JS ERROR or CRITICAL. `PROBE_MODE=shots`:
  `taskbar-corners.png`.

## *Rev 6* Every app icon sits on a white circle (user report 2026-11-05)
Supersedes "non-square icons only". In the Googlebook video every launcher and drawer icon is a white disc in both
light and dark, unless its artwork is already a full circle (Chrome, Dropbox). Our current plate is #39393e in dark and is
skipped for square icons, so dark square icons vanish on a dynamic-colour bar.
- New `lib/iconPlate.js` holds the analysis now in `queuePlate`/`_needsPlate` (async, cached by gicon string, one
  shared cache) and returns `full` when the artwork already fills a circle: at 48 px, alpha ≥ 200 on at least 90% of the
  circle of radius 22 and alpha < 30 at all four corners. Otherwise `plate`. Failures give `plate`.
- `plate`: pure **white** disc, both schemes, no outline or shadow; artwork centered at **70%** of the disc's diameter.
  `full`: no disc; artwork at the disc's diameter. Taskbar disc **40**, drawer **44** (spec 10 Rev 11).
- Taskbar buttons, overflow list, drawer grid, drawer search app results, and both drag actors. Keep the indicator,
  hover and bounce geometry. Non-Shell-icon `create_icon_texture` results resize as `setPlate` does today.
- Crisp at scale 1.667. Probe: a square opaque fixture, a transparent fixture and a full-circle fixture give plate, plate and
  full; white pixels at the disc's rim on light, dark and dynamic color; no St.Icon "Can't update stage views" additions.

## *Rev 7* Square bar corners against a maximized window (user request 2026-11-06)
Rev 5's concave corners hide when both are true for that bar's monitor: `taskbar-always-show` is on, and a maximized window is showing on the
active workspace on that monitor, so the window sits flush and square against the bar. Autohide mode keeps its corners. Any other state keeps them.
- "Maximized": `window.is_maximized()`, both axes; half and quarter tiles don't count. Must be `showing_on_its_workspace()`, not minimized, `located_on_workspace(active)`, `get_monitor()` equal to the bar's. Fullscreen rules stay as they are. Don't count skip-taskbar windows or the helper's popups.
- Per monitor, recomputed in one coalesced Meta later (never in allocation), triggered by what already drives autohide overlap: window created, `position-changed`, `size-changed`, `notify::minimized`, `unmanaged`, `window-entered/left-monitor`, `restacked`, active workspace change, and the setting. Reuse `_trackWindow`/`_queueOverlap`'s tracking, kept alive in always-show mode, instead of a second tracker. Everything disconnects in disable.
- Fade 150 ms EASE_OUT_QUAD via opacity, instant with animations off, and don't re-ease when the state is unchanged. Hidden corners take no paint. The Rev 5 geometry and color don't change.
- Probe: always-show on with a maximized fixture: corners hidden on that monitor; unmaximize, minimize, close, switch workspace, half-tile, or toggle always-show off: corners return; the same window on monitor 2 leaves monitor 1's corners; no JS ERROR or CRITICAL; disable clean.

## *Rev 8* Divider geometry and visibility; no gap above the bar (user report 2026-11-06)

**Divider.** Update Rev 4 in two places:
1. **Recents counts all running unpinned apps, overflowed or not.** Today `_dividerWidth` looks only at the visible prefix, so an overflowed-only recent shows A. Now: B shows when any app in `_orderedApps` (excluding the dragged `_dropApp`) is unpinned; A when none is and there is at least one pinned app or a reserved drop; neither when empty. When recents are all overflowed, B sits between the last pinned app and the overflow button.
2. **The launcher keeps its margin when A is gone.** Each item has an 8 dp margin on both sides; a divider occupies 48 − 2×8 = 32 net. So both dividers are the same 32 slot, and the launcher always has its own 8. Today's A = 40 merges that 8 into the slot, so collapsing A puts the first icon's visible edge only 12 from the pill. Make it: an 8 margin after the launcher always, `DIVIDER_A_WIDTH` = `DIVIDER_B_WIDTH` = 32, remove A's +4 translation (its line stays where it is today: pill edge to line center 24, line center to icon edge 28). With B showing, pill edge to first icon's visible edge = 20; B's center 28 from both neighbors. Row capacity, drop position, `iconGeometry` and the crossfade use the new widths; the combined width moves straight from 32 to 32, so a change of divider doesn't change the row's total width.
Existing probe expectations move accordingly.

**1 px line above the bar.** At scale 1.667 on 2560×1600 the logical stage is 1536×960, so the bar's top is at logical 904 = physical 1506.67. Clients and the bar round differently, leaving one physical row where the wallpaper shows between a maximized window and the bar (user's screenshot, y = 1263: wallpaper-coloured row between window and bar). Struts stay logical integers, so don't move them. Draw the surface color one logical px higher: a non-reactive, unfocusable child of `_background` behind the corners, same style class/colour, y = −1 logical px, full width, moving with the bar. No change to the strut, input region or Rev 5 corner geometry, and it follows style changes like the surface does.
Probe at 1.667 with always-show and a maximized fixture: `Shell.Screenshot`-based row scan across the bar's top edge finds no row that isn't the window's or the bar's color, with a contrasting wallpaper. `taskbar-maximized-seam.png` in shots.

## Icon shadow (user request 2026-11-06)
At a **40 px** icon size, the shadow uses a blur radius of 3.5% of the icon (1.4 px, a sigma near 0.9), ambient alpha 25/255 with no offset, and key alpha 7/255 at y +1/48 of the icon (0.83 px), both of the icon's circular mask. St's CSS shadows take one layer, so this is `lib/softShadow.js` with two layers on a 40 px circle behind the plate and icon. Not on drag actors or the drawer. Earlier tries (`0 1px 3px` 28%, `0 1px 2px` 16%) were too strong.

## Icon circles land on the same pixel phase (user report 2026-11-06)
User report with a video: "when an app that isn't pinned is at the end of the taskbar, the circle outline gets really blurry". Measured in the video at scale 1.667: two circles, same size (66.67 physical px), centers at 123.00 and about 229.6, 64 logical (106.67 physical) apart. Nothing is stuck at a scale. A center on a whole pixel is crisp; 64 logical advances the phase by 0.67, so the circle's cached texture is resampled across pixels. It depends on position, not on being unpinned, though the recents divider changes which phase the last icons get.

Fix: from `_syncIconGeometry()` (a BEFORE_REDRAW later that already runs after every row change, and never forces a relayout), set each button's `_iconPlate.translation_x` so the plate's center lands on a whole device pixel: with `s = global.display.get_monitor_scale(monitorIndex)` and `c = (x + width / 2 - monitor.x) * s`, `translation_x = (Math.round(c) - c) / s`. Factor the unrounded x out of `iconGeometry()`, which keeps returning its rounded rectangle. At integer scales the correction is 0. It covers every bar, including ones with no windows. The button's own `translation_x` stays the row animation's.


## Plated icon artwork on exact device pixels (user report 2026-11-06)
User report, after the phase fix above, with a video: "It's still blurry", then "Only in the white circle". Measured: St.Icon at 28 logical rasterizes at ceil(1.667) = 2, so a 56 px texture is squeezed to 46.67 physical px. Mission Center's real SVG was rendered both ways and compared with the video inside the disc: 56 px resampled to 46.67 fits at RMSE 0.013 and reproduces its gray bars; 47 px drawn 1:1 fits at 0.039 and is visibly sharper, with those bars dark and separate. So the video shows resampling. The disc's edge fits a nearly ideal antialiased circle (sigma about 0.3 px) on every circle, so it isn't changed here. Region recordings are composited on their own grid, so absolute phases read from them don't apply to the monitor; only shapes do.

The fix applies at non-integer monitor scales, to the taskbar's plated icons only. Full-bleed icons and the drawer are unchanged.

`lib/iconPlate.js`: `IconPlate` gets `setDeviceScale(scale)`, which only the taskbar calls.
- Target `size = Math.round(diameter * 0.7 * scale)`. When `scale` is an integer, or `kind` isn't `plate`, or `_icon` isn't an `St.Icon` with a `gicon`, there is no sharp raster: remove it and restore `_icon.opacity = 255`.
- Otherwise look up with `iconTheme.lookup_by_gicon_for_scale(gicon, size, 1, St.IconLookupFlags.FORCE_SIZE)` and `load_icon_async`, never on the caller's path. A symbolic result (`info.is_symbolic()`) or any failure keeps the St.Icon, whose recoloring still applies. Ignore a result that arrives after the view was destroyed or the key changed, using a cancellable canceled on destroy and on each new request.
- On success, a plain non-reactive `Clutter.Actor` child above `_icon`, with `St.ImageContent.new_with_preferred_size(size, size)` filled by `set_data(...)` as in `features/tote.js`, `Cogl.PixelFormat.RGBA_8888` or `RGB_888` by `pixbuf.get_has_alpha()`, and the pixbuf's rowstride. Logical size `size / scale`, with a fixed position `(diameter - size / scale) / 2` on both axes, inside a plain `Clutter.Actor` wrapper (default FixedLayout; `x_expand`, `y_expand`) that fills the plate. A direct BinLayout child won't do: mutter 51's `clutter_actor_allocate_align_fill` floors x1/y1 and ceils x2/y2 even with a fixed position, which would give 5..34 logical instead of 5.9..34.1 and resample the raster. FixedLayout's `allocate_preferred_size` keeps fractions. `_icon.opacity = 0` only once the raster is in, so there's no flash; `_icon` stays allocated. Only `_icon.translation_y` is bound to the raster's (`bind_property`, sync-create), so the bounce still moves it through the code that moves `_icon`.
- Re-request when `setKind` changes the kind, when the theme changes, and when `setDeviceScale` gets a new value.

`features/taskbar.js`, `syncIconPhase()`: call `button._iconPlate.setDeviceScale(scale)`, and align both axes for that raster. With `size` as above: `target = size % 2 ? Math.floor(c) + 0.5 : Math.round(c)`, on `x` and `y`, where `c` is the plate center relative to the monitor in physical px, from `_iconBounds`. Set `translation_x` and `translation_y` of `_iconPlate` to `(target - c) / scale`; the button's own translation stays the row animation's, and bounce uses the children's. This replaces the x-only whole-pixel rule above. Every button uses the same rule, so spacing stays even. The drag actor's source is `_iconPlate`, so it follows.

Unverified in a shell (no probes while prototyping). Checking it at rest needs a PNG from the user: a region recording won't show it, because it isn't composited on the monitor's grid. Expected in a PNG: the artwork's thin horizontal bars are one dark row each instead of two gray ones.


## Launcher icon choice (user request 2026-11-06)

The launcher button's glyph can be changed in preferences. The 3×3 grid stays the default. Fedora is the first distribution logo, a test of the idea; more distributions come later, so adding one must take only an SVG, a schema choice, a table row and a prefs label.

- `schemas/`: new string key `launcher-icon` with choices `grid` and `fedora`, default `'grid'`. Same form as `dynamic-color-style`.
- `features/taskbar.js`: `LAUNCHER_ICON` becomes a table from key to `Gio.FileIcon`: `grid` is `icons/apps-grid-symbolic.svg`, `fedora` is `icons/fedora-symbolic.svg`. An unknown value falls back to the grid. A new bar reads the setting when it builds its launcher, and `changed::launcher-icon` sets `gicon` on every bar's glyph in place, so the change is live and no bar is rebuilt. Keep a reference to the glyph on the bar. The signal goes in the existing `this._settings.connectObject` call in `enable()`, which `disable()` already disconnects.
- `prefsPages.js`, Appearance, Desktop layout: a `_choice` row titled "App drawer button icon" with `grid` = "Grid" and `fedora` = "Fedora", placed straight after the "Googlebook taskbar" switch, with `sensitive` bound to `taskbar-enabled` as the drawer row does.
- `icons/fedora-symbolic.svg`: already in the tree. It is the official logomark from `fedora-logos` (`/usr/share/pixmaps/fedora-logo-sprite.svg`), bubble and "f" joined as one even-odd path, scaled to 20 px in a 24 px box. Its name ends in `-symbolic`, so St recolors it like the grid, in every launcher state, with no CSS change.

Unverified in a shell (no probes while prototyping).

## Window previews on every open app, scrollbar below them (user request 2026-11-06)

Overrides section D's "apps with 2+ windows". "These previews are nice, but it needs to be tweaked so the scroll bar isn't on the previews. Apply previews on every app that's opened, seen via right click."

Screenshot: two cards, and the scrollbar handle drawn over the first card's title. Cause: `overlay_scrollbars: true` paints it over the row, and `.andromeda-taskbar-window-scroll` is 224 px while two cards need 248 (2 × 120 + 8), so two windows always overflow by 24.

`features/taskbar.js`, `TaskbarAppMenu._syncPreviews()`:
- The row shows when the app has any window: `windows.length < 1` replaces `< 2`. The menu is shared, so the drawer's right-click menu gets this too. An app with no windows stays as it is.
- `overlay_scrollbars: false`, so St puts the bar below the row and reserves its height (`st-scroll-view.c`), only while it overflows.
- A single card sits centered in the row: `x_expand: true, x_align: Clutter.ActorAlign.CENTER` on the card when `windows.length === 1`. The title label stays 120 wide.

`stylesheet.css`:
- `.andromeda-taskbar-window-scroll { width: 248px; }`, so two windows fit with no bar and scrolling starts at three.
- `.andromeda-taskbar-window-scroll StScrollBar { padding-top: 6px; }`, a gap between titles and the bar. Must beat the general `StScrollView StScrollBar` rule.

The menu grows by 24 px to fit. Unverified in a shell (no probes while prototyping).

## Launcher icons: more distributions, larger Fedora (user request 2026-11-06)
New choices for `launcher-icon`, in this order after Grid and Fedora: `ubuntu` Ubuntu, `opensuse` openSUSE, `bazzite` Bazzite, `universal-blue` Universal Blue, `steamos` SteamOS, `framework` Framework. Each needs a schema `<choice>`, a `LAUNCHER_ICONS` entry and a label in `prefsPages.js`, in that order. The SVGs are already in `icons/<id>-symbolic.svg` and are listed in NOTICE.md. Symbolic files stay fill-only with `#bebebe`: St's symbolic loader forces `fill` on every path and ignores strokes, which is why Bazzite's stroked D-pad outline was dropped from its press kit file. SteamOS uses Valve's arc mark, not the Steam piston.

Fedora: its viewBox is cropped to the logo (`2 2 20 20`), so it fills the 24 px glyph box, 20% larger than before. `icon_size` stays 24, as do the other logos' full-box drawings.

## Launcher icons: Arch Linux (user request 2026-11-07)
New choice for `launcher-icon`: `arch`, labeled Arch Linux, straight after `opensuse` in the schema `<choices>`, in `LAUNCHER_ICONS` and in the prefs list, so the distributions stay together. The SVG is already in `icons/arch-symbolic.svg` and is listed in NOTICE.md. It is the Simple Icons path without its small TM glyph, which would be a smudge at 24 px.

## Window previews on hover (user request 2026-11-07)
"For the window preview on right-clicking the app, it looks really jank (why is there a scrollbar). Let's also make window previews show up when hovering over the app icon instead of a right click. The name of the app should be underneath the preview too."

Supersedes section D and "Window previews on every open app". The scrollbar came from a scroll view fixed at 248 px, which holds two cards. There is no scroll view now.

**Right-click.** `TaskbarAppMenu` loses all preview code and CSS, so the drawer's menu loses it too. The menu's items and its grouping stay, as does stock's window list, which is also the keyboard and touch route to a window. `_previewsDestroyed` still guards the groups, so rename it `_destroyed`.

**Hover.** Hovering an app button with at least one `appWindows()` window shows a popover above it, in place of the name tooltip. Apps with no windows keep the tooltip.
- It opens after `LABEL_DELAY`. If a popover is already showing for another app, it switches at once.
- Leaving the button or the popover hides it after 200 ms unless the pointer is on either, so the pointer can cross the gap.
- `hideTooltip()` with no argument hides it at once, which covers a press, a menu, a drag and the overview. `hideTooltip(button)` hides it at once for that button. The button's own hover-out uses the 200 ms path instead.
- While it shows, the bar stays up, as for the tooltip in `syncVisibility`.

**Surface.** New `features/taskbarPreviews.js`, class `TaskbarPreviews`, created beside the tooltip and destroyed with it. A vertical box added with `Main.layoutManager.addTopChrome`, class `andromeda-taskbar-previews`: radius 20, padding 12, spacing 8, opaque, `addSoftShadow` with radius 20. Centered on the button, 8 px above the bar, clamped 8 px inside the monitor. Fades in with opacity over 100 ms and hides without a fade.

**Cards.** A row of cards, spacing 8, wrapping onto a new row past `min(monitor width - 32, 1000)`, at most 3 rows; further windows aren't shown. Stock's `get_windows()` is most recent first, so the recent ones stay.
- Preview height 112. Width follows the window's frame aspect, clamped to 112 to 200, in a plate of `surfaceBright`, radius 12.
- The clone shows the window's frame rect, not its buffer rect, so client-side shadows don't shrink the window inside the plate: scale by the frame, offset by `frame - buffer`, clipped to the frame's scaled size with rounded corners. A window with no actor shows the empty plate.
- Click activates the window and hides the popover. The close button stays, top right, showing while the card is hovered. A closed window updates the popover through `windows-changed`, coalesced in an idle along with `size-changed`, without fading again. No windows left hides it.
- Not focusable. The preview's accessible name is the window title, or the app name.

**Name.** One label under all the rows, the app's name, 13 px 500, centered and ellipsized at the width of the widest row. One label rather than one per card, so several windows don't repeat it.

`features/dynamicColor.js`: the rules scoped to `.andromeda-taskbar-menu .andromeda-taskbar-windows` and `-window-*` become `.andromeda-taskbar-previews` ones with the same colors, listing the light selector too as the tooltip's rule does. The overflow content rule stays.

Unverified in a shell (no probes while prototyping). To check: one, two, three and ten windows; a minimized window; moving onto the popover and closing a window from it; moving between icons; a press, a right-click and a drag dismissing it; an auto-hiding bar staying up; both themes.

## Window preview motion (user request 2026-11-07)
"Add animation to the window preview popup." It fades in over 100 ms, hides with no motion, and jumps when moving between apps. Plain eases only: springs on popups were removed at the user's request (2026-10-29).

All in `features/taskbarPreviews.js`. `pivot_point` is (0.5, 1), the popover's bottom center, so it grows out of the taskbar. At rest: opacity 255, scale 1, translations 0; `dismiss()` restores this.

**Open** (it wasn't visible): start at opacity 1, scale 0.94, `translation_y` +8 px scaled. Then ease to rest: scale and translation 200 ms `EASE_OUT_CUBIC`, opacity 120 ms `EASE_OUT_QUAD`.

**Hover-out** (the `queueHide` path only, once its 200 ms delay has passed): ease to opacity 0, scale 0.97, `translation_y` +4 px scaled, 120 ms `EASE_IN_CUBIC`, then `dismiss()` in `onComplete`. `dismiss()` itself stays instant, so a press, a menu, a drag and the overview still hide it at once, as this spec's hover section says.

Rev 2026-12-21: moving from the popover's button onto an app button with no windows is a hover-out too. The label's show step calls `close()`, which runs the same 120 ms ease, instead of `dismiss()`.
Rev 2026-12-21: a click on a preview card also calls `close()`, pinned or not, so the popover fades out while the window comes forward.
While the popover fades, window and desk refreshes wait; they apply if the fade reverses, and are dropped when it ends. Known limit: if the app loses its last window during the 120 ms fade and the pointer returns to its icon before the fade ends, the icon shows no name label until the pointer leaves and comes back. Known limit: if the taskbar row shifts during a fade and the pointer returns to the icon before it ends, the popover comes back at its old place until the next refresh.

**Coming back during the hover-out**: `cancelHide()` also stops the exit and eases back to rest over 120 ms `EASE_OUT_CUBIC`. Every route back already calls it: the popover's hover, the button's hover, and `showFor`.

**Moving to another app** (it was visible, and the app differs): rebuild, then start from where the old one was, with no relayout during the motion: `translation_x` = old center - new center, `scale_x` = old width / new width, `scale_y` = old height / new height, easing to rest over 200 ms `EASE_OUT_CUBIC`. Each direct child (rows and name) starts at opacity 1 and eases to 255 over 150 ms `EASE_OUT_QUAD`, hiding the brief distortion. A `windows-changed` or `size-changed` rebuild of the same app doesn't animate, as before.

**First frame.** Building clones makes the first frame slow, and a Clutter timeline counts that time, so the motion would skip. For open and for moving apps: set the start state, and begin the eases from a one-shot `after-paint` on `global.stage`, disconnected in `dismiss()` and when replaced by a newer start. Opacity is 1, not 0, on both paths, because opacity 0 skips the paint and moves the cost to the next frame. Hover-out during the hold goes straight to `dismiss()`.

**Close button.** Its show and hide on card hover ease opacity over 100 ms `EASE_OUT_QUAD` rather than switching.

Reduced motion needs nothing extra: `ease` takes `enable-animations` into account.

Unverified in a shell (no probes while prototyping). To check: opening; leaving and coming back within 120 ms; moving along several icons quickly, including apps with very different window counts; a press during the opening; a popover clamped at the screen edge; closing a window from the popover; 1.667 display scale; animations turned off.

## *Rev 9* Square top corners (user decision 2026-11-07)
The user said the corners looked wrong ("the roundness goes down, not up") and, shown the three choices (Rev 5's concave sweep, a convex rounded bar, square), chose **square**. The taskbar and display corners have **0 dp** radius. This replaces
Rev 5's bar corners and Rev 7 entirely.
- `features/taskbar.js`: delete the two corner `St.DrawingArea`s, `CORNER_RADIUS`, `_cornerColor`, `_queueCorners` and its idle/style-changed hook, `_cornersShown`, `_syncCornerVisibility` and every call to it, and the corner handling in the bar's state/teardown paths. The bar is the plain 56-tall rectangle plus the Rev 8 1-px seam (keep the seam).
- Autohide slide distance back to the bar height alone (`_stashDistance = height`); the overlap rect, struts and input region are already the 56-tall bar.
- Rev 7's window tracking was kept alive in always-show mode only for the corners: if nothing else needs `_trackWindow`/`_queueOverlap` in always-show mode now, return it to the autohide-only behavior it had before Rev 7 (check `git log -S _syncCornerVisibility` for the commit that widened it); if something else does, leave it.
- Leave `features/screenCorners.js` (top screen corners, radius 16) and `workspaceCorners.js` unchanged.
- Probe: remove or rewrite the steps that assert on `bar._corners` / `_cornersShown` / `taskbar-corners-*` shots (tools/probe/probe-ext/extension.js) so they assert the bar has no corner actors and the pixel just above the bar's top-left and top-right is not the bar color; the drawer clip check no longer mentions corners. Not run now (prototyping); owed with the drawer Rev 21 checks.

## *Rev 10* Launcher pill and Open Windows heading (user report 2026-11-08)
**Light launcher pill.** On a light scheme the bar is translucent, so its lightness moves with the wallpaper (measured L* 80-84 on the user's, about 93 when opaque) and passes through `surfaceContainerHighest`, so the pill disappeared. Tone 80 was tried and measured L* 80, no better. The light pill is `surfaceContainerLowest` (white), matching the app icon discs beside it; its hover and active layers build on that value. Dark is unchanged. The no-palette light fallback becomes `#ffffff`.

**Open Windows heading.** Stock's heading is a labeled separator, so the 48 px menu card left its label at the top of the row with about 40 px of empty space under it. The heading row is 32 px with its label vertically centered. Window rows stay 48 px.

## *Rev 11* Launcher pill back to Googlebook's color (user, 2026-11-10)
"Because we're reverting blur, we should revert the app drawer button as well: match
Googlebook's color for the button." With spec 30 Rev 8 the bar is opaque again, so Rev 10's
reason for a white light pill is gone. The pill is `surfaceContainerHighest` on both schemes
(Rev 2, the launcher's value); the no-palette light fallback is `#e2e2e9` again, and its hover and
active layers build on that. Rev 10's Open Windows heading stays.

## *Rev 12* Workspace switcher clears the taskbar (user report 2026-11-12)
"workspace switcher needs to be raised up a little more so it doesn't touch the taskbar."
The stock workspace switcher pill keeps its `4em` (≈59 px) bottom margin, which leaves it about
3 px above the 56 px bar. While the taskbar is enabled at the bottom, `TaskbarFeature` puts
`andromeda-taskbar-bottom` on `uiGroup` and `.andromeda-taskbar-bottom .workspace-switcher`
sets `margin-bottom: 68px` (BAR_HEIGHT + 12, the OSD gap). Left/right bars keep the stock margin.

## *Rev 13* Window titles on the hover previews (user request 2026-11-14)
"For the window previews, make it so the title of the application (ie the two terminals) also
shows. Increase the width and height of the preview frame if needed." With two Terminal windows
the cards are told apart only by their thumbnails. Each card gets its window's title, as
ChromeOS's shelf previews do. Supersedes the **Cards** sizes in "Window previews on hover".

All in `features/taskbarPreviews.js`, `stylesheet.css` and `features/dynamicColor.js`.
- **Card.** `_createCard` becomes a vertical stack: a title row, then the thumbnail plate.
  `PREVIEW_HEIGHT` (the plate) goes from 112 to 120; the plate's width follows the frame aspect,
  clamped to **168–240** (was 112–200) and still capped at the row budget. The card is the title
  row + 6 px + the plate tall; every size is multiplied by the scale factor as today. The row
  wrapping, the 3-row cap and the popover's measured size and placement are unchanged (they read
  the cards' preferred sizes, so the taller cards just work).
- **Title.** `St.Label`, class `andromeda-taskbar-window-title`: 12 px, weight 500, start-aligned
  (end in RTL), one line, `Pango.EllipsizeMode.END` at the card's width, with 4 px start/end
  padding so it lines up inside the plate's 12 px radius. Text: `window.title`, or the app name
  when the title is empty. It follows `notify::title` (the handler that already updates the
  accessible name), connected with `card` as the owner so it goes with the card. No pan: it
  ellipsizes.
- **Color.** The title uses the popover's ink: `color: inherit` on the static rule, and
  `features/dynamicColor.js` lists `.andromeda-taskbar-previews .andromeda-taskbar-window-title`
  (and the light selector) beside the `-previews-name` rule, with `ink.text`: the same ink as the name.
- **Close.** Stays on the plate's top-right corner, shown on card hover; it moves with the plate,
  not onto the title row. Click and keyboard behavior, the focus ring (on the plate) and Delete
  are unchanged; the whole card (title included) still activates the window.
- **App name.** The single centered app-name label under all rows stays.

To check: two Terminal windows with different titles (the user's case), a window whose title
changes while the popover is open, an untitled window, a very long title, a narrow (portrait)
window at the 168 floor, ten windows wrapping to rows, left/right bars, light and dark, 1.667
scale, and Manage Windows (pinned, keyboard focus).

## *Rev 14* Hovered window titles scroll (user request 2026-11-14)
"This looks good, also make it so mouse hover on the window scrolls truncated titles." Rev 13's
titles end in "…" when they don't fit. While a card is hovered, or holds keyboard focus in Manage
Windows, a truncated title pans to show the rest, with the same motion as the app name under the
rows (`panLabel` in `lib/titlePan.js`: 400 ms delay, 30 ms per px, at least 1 s, sine ease,
back and forth until the hover ends).

All in `features/taskbarPreviews.js` `_createCard`.
- The title label sits in a clip box (`St.Widget`, `clip_to_allocation`, `Clutter.FixedLayout`,
  width = the card width, height = the label's one-row preferred height), so the panning text
  never draws outside the card. The label keeps its 4 px padding, class and colors.
- At rest the label is the card width and ellipsized (`END`), as in Rev 13.
- Start (card `notify::hover` true, or the focus button's `key-focus-in`): only if
  `animationsEnabled()` and the full width (measured with ellipsize `NONE`,
  `get_preferred_width(-1)[1]`) exceeds the card width. Then: ellipsize `NONE`, label width = full
  width, `panLabel(label, full - cardWidth, rtl)`.
- Stop (hover false and no key focus on the card, or `key-focus-out` without hover):
  `remove_all_transitions()`, `translation_x = 0`, width back to the card width, ellipsize `END`.
- A `notify::title` while panning stops and restarts the pan for the new text. Rebuilds destroy the
  card, which ends any pan; nothing outlives the card (connect with `card` as the owner).
- Reduced motion or animations off: no pan, the title stays ellipsized.
- Measure and resize only from these signal handlers, never from `notify::width`/allocation.

To check: hover a long title (pans, returns to "…" on leave), a short title (no motion), leaving
during the 400 ms delay, a title change while hovered, Manage Windows Tab focus, animations off.

## *Rev 15* Fullscreen guard: nothing of Andromeda's over a fullscreen window (user request 2026-11-20)
User: "how can we ensure that full screen games and apps maintain exclusive full screen to maximize performance."
On Wayland, the "exclusive fullscreen" equivalent is Mutter's **direct scanout**: the fullscreen window's buffer goes straight
to the CRTC and the stage isn't composited. libmutter 51's reasons for refusing it: unredirect inhibited
(`global.compositor.disable_unredirect()`), the window actor has no scanout candidate, overlapping software cursors, no
scanout-compatible buffer, a color state that needs mapping. While scanout runs, Clutter skips painting that view, so Shell
chrome over the window isn't drawn. That's why stock Shell disables unredirect while an OSD or banner shows.
Audit (2026-11-20): the taskbar, the split divider and its fillets/copies, the layout picker, and the cat and fly widgets already
hide on a fullscreen monitor. `disable_unredirect` is held only while an OSD shows (`features/osd.js`) and during the taskbar's
minimize transition (`features/taskbar.js`), as stock does. Nothing forces a software cursor
(`lib/sessionExit.js` inhibits cursor visibility only at logout), and no permanent effect is attached to window actors.
**Gap: `features/screenCorners.js`** adds its four black corners with `addTopChrome(corner)` and keeps them visible over
fullscreen windows. They'd vanish while scanout runs and flash back whenever something inhibits it.
- **Screen corners:** pass `{trackFullscreen: true}` to `Main.layoutManager.addTopChrome`, so the corners on a monitor that's in
  fullscreen hide, using stock `_updateActorVisibility` per monitor. They return when the monitor leaves fullscreen. Corners on
  other monitors stay. No fade. This also applies to the lock screen and unlock dialog (fullscreen there is rare;
  stock tracking handles it). `workspaceCorners.js` reads only the radius and is unaffected.
- **Rule for every future overlay** (added to AGENTS.md): any Andromeda actor that can paint above windows hides on a monitor in
  fullscreen (`trackFullscreen: true` or `monitor.inFullscreen` with `in-fullscreen-changed`). `disable_unredirect()` is held
  only while something transient is on screen, and it's always paired with `enable_unredirect()`, including in `disable()` and on
  destroy. Never `inhibit_hw_cursor` or force a software cursor outside logout.
- **Probe** (new `PROBE_MODE=fullscreen-guard`, also run inside the default mode's step list if it's cheap): make a test window
  fullscreen on the primary monitor and wait for `in-fullscreen-changed`. Then walk `Main.uiGroup` and `global.window_group`
  for every *mapped, visible, opacity > 0* actor whose transformed box intersects that monitor and is stacked above
  the fullscreen window's actor. Fail if any belongs to Andromeda: style class or name prefixed
  `andromeda-`/`chromeos-`, or created by a feature module (keep an allowlist of stock actors such as the hidden panelBox).
  Wrap `global.compositor.disable_unredirect`/`enable_unredirect` for the step and assert the net count is 0 after 2 s idle
  in fullscreen. Then leave fullscreen and check the screen corners are visible again. Run at scale 1 and 1.6666667.
- Real-hardware check (user, optional): with a game fullscreen, `MUTTER_DEBUG=kms` in a debug session shows
  "Assigning scanout to stage view". The probe can't see this, since headless and nested sessions have no KMS.

**Spec 147 section 5 exception (2026-12-17).** The desktop-control light stays over fullscreen while
the session warrants a light. The floating control pill stays for four seconds on entry. Together
they take one unredirect hold while the pill is visible or the light is visible over fullscreen.

## *Rev 16* Bars slide away when a window goes fullscreen (user request 2026-11-20)
User: "Add an animation when entering full screen that slides the dock down and the top bar up, just like when logging off."
Today, stock chrome tracking (`trackFullscreen`) hides the top bar and taskbar in the same frame the monitor enters fullscreen.
Reuse the sign-out motion (spec 14):
- **Top bar:** slides up by its height, **300 ms EASE_OUT_CUBIC** (`lib/sessionExit.js` `_animateExit`).
- **Taskbar:** slides down by its stash distance, **300 ms `EMPHASIZED_ACCELERATE`** (`features/taskbar.js` `_setShown(false, true)`,
  `TASKBAR_STASH_DURATION`), the path its `session-exit` slide uses.
- **Leaving fullscreen:** the mirror image, recommended so the bars don't pop back. The top bar slides down from −height to 0 over
  300 ms EASE_OUT_CUBIC, and the taskbar slides up over 300 ms `EMPHASIZED_DECELERATE` (its show curve).
- **How (no fighting stock visibility):** stock hides the real bars as soon as `in-fullscreen-changed` fires. So on entry, paint the
  slide with **`Clutter.Clone`s** of `Main.layoutManager.panelBox` (primary monitor) and of the taskbar actor on each monitor that just
  entered fullscreen. Clones paint their source even while it's hidden. Put the clones in top chrome (`Main.layoutManager.addTopChrome`, not
  tracked for fullscreen, no input, `reactive: false`) at the bars' last positions and sizes, ease their translation, and destroy them on
  completion. Snapshot positions before stock's change takes effect: keep the last known rects from a `notify::allocation`-free source
  (`get_transformed_extents` read in a later or on `in-fullscreen-changed`; the bars don't move during the event). Never
  restyle in allocation.
  On exit, the real bars become visible again through stock tracking. Set their `translation_y` to the off-screen value in the same
  frame (before the first paint, e.g. in the `in-fullscreen-changed` handler), then ease to 0. If the taskbar's own `_setShown`
  path already does this, reuse it instead of a second ease.
- **Only when it's visible and meaningful:**
  - Only for monitors whose fullscreen state actually changed. Skip the top bar unless the primary monitor changed.
  - Skip the taskbar on a monitor where it's autohidden or stashed at that moment, since there's nothing visible to slide.
  - Skip everything when `global.window_group` is hidden (overview), outside `user` session mode, during session exit
    (`_endingSession`), and with animations off or reduced motion. In that last case, stock's instant hide/show stays.
  - A fullscreen toggle mid-slide retargets: destroy the entry clones and let the exit slide start from the clone's current offset, or
    jump. There must be no doubled bar and no stuck clone.
- **Fullscreen guard (Rev 15):** while a clone paints over the fullscreen window, hold `global.compositor.disable_unredirect()`. Pair it
  with `enable_unredirect()` when that monitor's last clone is destroyed, on interruption, in `disable()` and on monitor changes.
  After the 300 ms, nothing of Andromeda's is above the fullscreen window and scanout can resume. The fullscreen-guard probe's
  "balanced after 2 s idle" check must still pass.
- **Setting:** key `fullscreen-bar-slide-enabled` (b, default **true**), summary "Slide the top bar and taskbar away when a window goes
  fullscreen". No prefs row: list it under "Simpler preferences" in `docs/specs/README.md`. Keep `metadata.json` and the schema in sync.
- **Lifecycle:** a small feature module (e.g. `features/fullscreenBars.js`) registered for `['user']` in `extension.js`, with
  `enable()`/`disable()` per AGENTS.md. `connectObject` on `global.display` `in-fullscreen-changed`. `disable()` mid-slide destroys the
  clones, restores real bar translations to 0, and releases unredirect.
- **Display scale:** distances come from the actors' real heights (logical px, already scaled). Round the clone positions. Check 1,
  1.6666667 and 2.
- **Probe** (`PROBE_MODE=fullscreen-guard`, extend it): with animations forced on, entering fullscreen creates a top-bar clone and a taskbar
  clone, at the bars' rects ±1 px, that move up and down (translation monotonic over the 300 ms), then are destroyed. Unredirect is
  balanced afterwards, and the existing "no Andromeda actors above the fullscreen window" check runs after the slide. Leaving fullscreen
  shows the real bars at translation 0 after about 300 ms, starting off-screen on the first frame. With animations off, no clones and an
  instant hide. Scale 1 and 1.6666667.
- *Rev 15 fix (2026-11-20, found by the fullscreen-guard trace)*: `features/statusBarFeature.js` `_sync` (~230) eases the
  status-bar scrim's opacity on every queued sync (restack, window move), even when the opacity is already at its target. Each
  stock `ease()` holds `disable_unredirect` from prepare to cleanup (≥ 240 ms, measured at 630–830 ms in a busy probe). The scrim sits
  under a fullscreen window and stays mapped, so every restack during a game would drop direct scanout for that time with nothing
  visible changing. Fix: no ease when `this._scrim.opacity` already equals the target and no opacity transition is running toward a
  different value. When the primary monitor is in fullscreen (and `global.window_group` is visible), set the opacity at once instead of
  easing. Same for any other always-mapped Andromeda actor that `_sync` eases (check the classes it toggles; CSS transitions don't hold
  unredirect). Probe: in `fullscreen-guard`, while fullscreen, force a restack (raise the fullscreen window, or `global.display` restack via
  a second test window) and assert no new unredirect hold is taken by `statusBarFeature.js` (use the probe's unredirect tracer).
- *Rev 16 fix (2026-11-20, manager review)*: `features/fullscreenBars.js` connects `global.stage` `after-paint` to `_rememberBars()`, which
  snapshots both bars' transformed extents after **every painted frame**. That is per-frame JS for something needed only when a monitor
  enters fullscreen (AGENTS.md "no polling" spirit). Remove the `after-paint` hook. Read the bar rects when they're needed: hidden actors keep their allocation,
  so in the `in-fullscreen-changed` handler read `get_transformed_extents()` from `allocation`-backed geometry (or
  `actor.allocation` plus the parent's transformed position), not `get_allocation_box()`. If a source has no allocation yet, skip
  its slide. If a measurement shows that geometry is lost once stock hides the actor, cache instead from the bars' own
  `notify::allocation`/`notify::position` through one coalesced Meta later (not per frame, never from allocation). The tests and the
  fullscreen-guard probe must still pass, and the probe's clone rect check (±1 px) covers correctness.

## *Rev 17* Manage Windows fades out when it closes (user report 2026-11-22)
"When clicking on an app icon with multiple windows, the preview animates, which is good. But when clicking off, it doesn't
animate, which is bad." The pinned popover (opened by a click) closed instantly on an outside press, Escape, a revoked grab or a
card click. Only the hover path ran the fade-out. Now all four paths run the hover fade (`_easeOut`: opacity 0, scale 0.97, 4 px
toward the bar, `HIDE_DURATION`, emphasized accelerate). The modal grab is released and the popover is hidden from pick when
the fade starts, so the closing press and the pointer reach what is underneath during the fade. Clicking an icon mid-fade reopens
the popover cleanly. Other dismissals (windows gone, teardown, disable) stay instant.

## *Rev 18* Multi-window icon click: the app first, then the picker (user decision 2026-11-22)
User asked whether opening the picker on click is right when hover already shows previews. Review (fable-solver):
- The Googlebook opens Manage Windows on a click because it has no hover previews; hovering shows only a name tooltip
  (`TaskbarActivityContext.onTaskbarIconClicked`, `TaskbarHoverToolTipController`).
- Classic ChromeOS shows a window-title menu on the click.
- Andromeda added hover previews (spec 24, 11-07), so the click repeated the hover UI and took two clicks to reach the app's last window.
- The user chose "app first, then the picker" (Ubuntu Dock's focus-or-previews).

Behavior. A primary click, a tap, or Enter/Space on a taskbar icon (or an overflow-menu icon) whose app has 2+ windows on the
current desk:
- **App not focused:** activate it the way the 1-window click does (`this.app.activate()`, or the hidden-player branch). No
  popover opens. If the hover popover is showing for this icon, it fades out (`_easeOut`) instead of vanishing on the press.
- **App focused:** open Manage Windows pinned. If the hover popover is already showing for this icon, pin it in place: no
  dismiss on press and no reopen (fixes the press-dismiss/release-reopen blink). Otherwise open it with the usual open motion.
- **Manage Windows pinned for this icon:** a click on the icon closes it with the Rev 17 fade (the outside-press path already
  does this; keep it working).
- **Keyboard open:** focus starts on the second card when the first card is the focused window (the previous window, for
  Alt-Tab-like use); otherwise on the first card.
- **Unchanged:** the 1-window toggle (activate, or minimize when focused), middle-click for a new window, the right-click menu
  and its window list, hover previews and their timing.

To check: an unfocused 2-window Terminal (one click focuses the last window, no popover); the same with the hover popover
showing (it fades, no blink); focused (popover pins in place from hover, and opens from no hover); second click closes it with the fade;
keyboard Enter on a focused app's icon (focus on card 2); touch tap twice; overflow-menu icons; bars on the bottom, left and right; scale 1.667.

## *Rev 19* Hover previews for an app whose windows are on another desk (user report 2026-11-22)
"If an app is opened on one virtual desktop and you move to a different desk, the window preview doesn't load on the
different desk." The hover path built its cards from `appWindows(app, activeWorkspace)` only. An app running only on another
desk still shows its icon (running indicator), but hovering it showed just the name tooltip.

Behavior:
- Hover previews use the app's windows on the current desk. If it has none there, they use its windows on all desks (same
  filters: no hidden player, no skip-taskbar; `app.get_windows()` MRU order). The name tooltip shows only when the app has no
  windows anywhere.
- The open popover re-syncs with the same rule on a desk switch, a window moving desks, and windows opening or closing. For
  example, opening a window of the app on the current desk swaps the other-desk cards for it.
- A card click already runs `Main.activateWindow`, which switches to that window's desk.
- **Unchanged:** click behavior (Rev 18 counts only current-desk windows; a click with none there activates the app, which
  switches desks), the right-click menu, the pinned Manage Windows popover (current desk only), and timing and motion.

To check: Terminal open on desk 1 only. Switch to desk 2 and hover its icon: a card with a live thumbnail (not blank), and
clicking it switches to desk 1 and focuses the window. Then 2 windows on desk 1 shown from desk 2, plus one window on each desk
(desk 2 shows only its own). Check scale 1.667 and a bar on the side.

## *Rev 20* Fullscreen bar slides move with the window zoom (user report 2026-11-22)
"Entering fullscreen and exiting fullscreen is janky. Look at the taskbar as it animates in and out." A per-frame trace in a headless
nested shell at 2560x1600 @ 1.667, with Ptyxis toggling fullscreen, showed the cause. The bars and the window ran different curves on
different clocks.
- Stock zooms the window 250 ms `EASE_OUT_QUAD`. It starts at the client's resize commit (shellwm `size-changed`), about 55–85 ms
  after `in-fullscreen-changed`.
- Rev 16 started both bars at `in-fullscreen-changed`. The top bar ran 300 ms ease-out cubic. The taskbar ran 360 ms emphasized
  accelerate on entry and emphasized decelerate on exit.
- Entry: the taskbar had moved 10 of 56 px when the window was 84% zoomed. It lingered over the fullscreen window, then flicked off
  after the top bar was gone.
- Exit: the taskbar jumped 21 px in its first frame and was 76% in while the window had shrunk 5%. It popped in over the still
  fullscreen-sized window.

Behavior (supersedes Rev 16's curve, duration and start lines; everything else in Rev 16 stays):
- **One curve:** both bars, in both directions, use `Clutter.AnimationMode.EASE_OUT_QUAD` over
  `adjustAnimationTime(WINDOW_ANIMATION_TIME)`. Import `WINDOW_ANIMATION_TIME` from stock `windowManager.js`, as
  `lib/windowResize.js` does. Don't use `motionTime()` or the `EMPHASIZED_*` curves. `features/taskbar.js` `_setShown` (autohide
  stash) keeps its own curves.
- **One clock with the window:** in `_syncFullscreen`, create each monitor's slides at their start offsets as today, but don't start
  their timelines while the zoom is still pending.
  - If any window actor on that monitor is in `Main.wm._resizePending`, connect `Main.wm._shellwm` `size-changed` for that monitor
    (only while armed). On the first emission whose actor is on that monitor and in `Main.wm._resizing`, start every unstarted slide
    timeline of that monitor in one loop. Stock's handler runs first, so the window's ease has already started.
  - A 400 ms `GLib.timeout_add` fallback starts them anyway (hung client, no size change).
  - While the zoom runs, the slides take its elapsed time on every tick, theirs and the window's (2026-12-13). A window that spans two
    monitors can zoom on the other monitor's clock; with only the first tick aligned, the bars trailed it by up to about 35 ms.
  - Nothing pending (workspace switch, fullscreen window closed, zoom already running): today's path. Entry starts after the overlay's
    first after-paint; exit starts at once.
  - While armed, the entry clones sit at rest and the exit bars stay at their off-screen offset with the clip, as today.
- **Cleanup:** when a monitor's last slide stops (`_stopSlide`, so also `_cancelSlides`, `_syncMonitors`, `disable()`), disconnect the
  handler and remove the timeout. Guard the private `_resizePending`/`_resizing` with `?.`; if they are missing, take the nothing-pending
  path. Unredirect holds are unchanged.
- **Not changed:** the desktop drag helper still stops while the desktop layer is hidden and respawns on exit; the trace showed no stall
  tied to it. Autohide-taskbar exit still goes through `_setShown`.
- **Display scale:** no geometry changes; distances still come from actor heights and `_stashDistance`.
- **Tests:** `tools/taskbar-fullscreen-slide-test.js` expects 250 ms `EASE_OUT_QUAD` for both kinds. It also covers:
  - an armed slide not running until `size-changed` for an actor in `_resizing`;
  - the 400 ms fallback;
  - the nothing-pending path;
  - a stop while armed disconnecting the handler and removing the source.
- **Probe:** `fullscreen-guard` expects 250 ms for both kinds (elapsed still measured from the last at-rest frame). A new check samples
  every after-paint during the zoom, entry and exit, and asserts bar progress (offset / distance) equals the window's zoom progress
  within 0.1. Run at scale 1 and 1.6666667.

## *Rev 21* Hover previews hold still when the pointer moves onto them (user report 2026-11-23)
"If Brave is open and there's two windows, if I put my cursor over the app icon so the window previews load, then move my cursor
to the preview, the preview shifts down a little bit. This doesn't happen with the other apps."

Cause, from a headless probe at 2560x1600 @ 1.667:
- `TaskbarPreviews` connects its own `style-changed` to `_queueSync()`. The box has `track_hover`, so the pointer entering or leaving
  it switches its `:hover` pseudo class, a new theme node and a `style-changed`. Each one destroys every card and rebuilds the
  popover, then re-measures its height and moves it to `bar.y - height - inset`. The pointer moving from the icon onto a card
  rebuilt it 2 or 3 times.
- The first build runs while the popover is hidden. The card title labels haven't taken their CSS font yet (only the app-name
  label gets `ensure_style()`), so each row measured 143 px instead of 141 and the box 192 instead of 190. Any later rebuild
  measures 190 and moves the box down 2 px. Whatever else differs between builds for an app also shows up as a jump on hover.

Behavior:
- **No rebuild on hover:** `style-changed` re-syncs only when something that sizes the popover changed, compared with what the
  last build measured: the box's padding and border on each side, its font (`get_font().to_string()`), or the theme context's
  `scale_factor`. Store plain values, never the `St.ThemeNode`: a theme reload disposes cached nodes. A pseudo-class-only change
  (`:hover`, `:focus`) never rebuilds.
- **Theme changes still rebuild:** the theme context's `changed` signal (stylesheet reload, Large Text font) queues a re-sync
  while the popover is open, so a change that only resizes child labels is measured again. Connected in `_init`, disconnected on
  destroy.
- **First build measures like later ones:** in `_rebuild`, call `ensure_style()` on every St widget the build created (rows, cards,
  card stacks, title clips and labels, the name clip and label) before measuring the box. St applies a box's CSS `spacing` only
  when its style is computed, so styling the labels alone measured each card without its 6 px title gap (184 px hidden against
  190 mapped at 1.667).
- **Unchanged:** every other re-sync trigger (windows opening or closing, `size-changed`, `workspace-changed`,
  `notify::skip-taskbar`, desk switch), the title pan on hover, close-button fade, timing and motion, Manage Windows.

To check: two Brave windows. Hover the icon, move onto a card and across both cards: the popover and its thumbnails don't move.
Same at scale 1 and 2, with Large Text, and a bar on the side.
- **Probe:** new step `previewHoverStable` in `tools/probe/recentFeatures.js`. It spawns `tools/probe/taskbar-window.js` with two
  windows of one app (new `--windows=N` and `--title=TEXT` options) and a title too long for its card. It hovers the icon, checks
  the box height from the hidden first build equals the mapped height, then moves the pointer onto the first card and over both.
  It checks `_rebuild` doesn't run, and that the box's `y`/`height` and the first card's content position don't change, over
  900 ms with animations forced on (the title pans). Run at PROBE_SCALE 1 and 1.6666667.

## *Rev 22* Icons hold their shape through an icon theme change (user report 2026-11-24)
"When changing wallpapers, the telegram icon keeps flashing. This is the case where the icons don't adopt their white circle
shape." (Screencast: Telegram's full-bleed blue circle shows a white ring, then a white plate with a small glyph, then goes
back, about 1 s after each wallpaper change.)

Cause: with a Chromium window open, a wallpaper change makes dynamic color (`_reloadChromium`) set `icon-theme` to the reload
alias and back 150 ms later, so `St.TextureCache` emits `icon-theme-changed` twice. `queueThemeChange()` in `lib/iconPlate.js`
clears the caches and calls `setKind('plate', true)` on every view before it re-classifies, so every `full` icon (no plate)
shows the plate until the new classification lands: first the plate around the old full-size texture (the ring), then the
plate with the 0.7 glyph. Themed glyphs flash the same way, because `_resetGlyph()` drops the glyph and shows the color icon
until the mask is generated again.

Behavior:
- **No interim state:** an icon theme change keeps every view's current kind, glyph and raster on screen while it
  re-classifies and re-resolves in the background. A view only changes when the new result differs: `setKind` with the new
  kind, a glyph result replaced or removed, a raster replaced.
- **Same result, no change:** a re-classification that returns the current kind changes nothing on screen. A re-resolved glyph
  whose mask has the same size and bytes as the shown one keeps the shown glyph widget and content (just take the new result
  object). A raster reload after a theme change keeps the old raster actor visible until the new one is uploaded, then swaps
  them in one step; the St.Icon never shows in between.
- **Real changes still apply:** a theme that changes an app's artwork, its kind or its glyph shows the new one once it's ready;
  caches are still cleared and in-flight requests cancelled as today. Views created during the re-check start as today
  (cached kind, else `plate`).
- **Unchanged:** classification rules, glyph resolution order, `setIconCircles` / `setThemedIcons` / scale-factor paths, the
  dynamic-color reload alias itself.

To check: Brave open, Telegram (full-bleed) and Signal (plated) in the taskbar, themed icons off and on. Change the wallpaper
several times: neither icon changes shape or flickers. Same at scale 1, 1.667 and 2.
- **Unit:** `tools/themed-icons-test.js`: with a `full` view and a plated themable view with a glyph mapped, emit
  `icon-theme-changed` and check after each flush step that the full view's `kind` never leaves `full`, its plate stays hidden,
  the themed view's glyph widget is the same object with the same content, and the icon opacity never returns to 255. A theme
  change that does change the classification still updates the kind.

## *Rev 23* Window previews and Alt+Tab use the popup panel (user request 2026-11-27)
User: "We've made some color changes to the top bar menus (like calendar and desk). But we didn't apply that to the
window preview. Apply the color changes to the window preview and alt tab." Spec 69's Rev "Top-bar popups share one
surface" (2026-11-26) put every top-bar popup and OSD on the shade panel (`bubbleColors().panel`: secondary tone 80
light / 20 dark) with raised items on `tile` and `popupInk` ink. The taskbar hover previews still fill with
`iconContainer` and their plates with `surfaceBright`; Quick Switch fills with `surfaceBright` and `onSurface` ink.
Both now take the popup roles. Color only: geometry, motion, shadows, behavior and the focus/hover rings don't change.
Supersedes the fill colors in A (Quick Switch "fill `surfaceBright`", title `onSurface`) and the plate's
`surfaceBright` in "Window previews on hover".

`features/dynamicColor.js` (`extensionRoleRules`) and `stylesheet.css`:
- **Hover previews** (`.andromeda-taskbar-previews`, both the plain and `.andromeda-taskbar-light` selectors as today):
  - popover fill `panel` (was `iconContainer`), ink `ink.text` (unchanged);
  - window plate `.andromeda-taskbar-window-preview` fill `tile` (was `surfaceBright`); it shows only around/under a
    window without an actor or before its clone paints;
  - close button idle fill `panel` (was `surfaceContainerHigh`), ink `ink.text`; hover/focus `error`/`onError`
    unchanged;
  - app name and window titles `ink.text` (unchanged); focus ring `primary` (unchanged).
- **Quick Switch** (`.andromeda-quick-switch`, list the `.andromeda-quick-switch-light` selector beside it like the
  previews rules so the generated rule wins in either stylesheet order):
  - container fill `panel`, ink `ink.text` (was `surfaceBright` / `onSurface`); the 1 px stroke becomes `ink.divider`
    (was `outlineVariant` 20 %);
  - thumbnail placeholder `.andromeda-quick-switch-thumbnail` fill `tile` (was `surfaceBright`);
  - title `ink.text` on `panel` at 90 % (was `onSurface` on `surfaceBright` 90 %);
  - scroll buttons ink `ink.text`, fill `ink.text` at 8 %, hover/focus 12 % (was `onSurface`);
  - rings unchanged (`secondary` focus, `primary` hover).
- **Static fallbacks** in `stylesheet.css` (Wallpaper colors off, and before the generated sheet loads) use spec 69's
  neutral popup palette, as the desk menu and switcher do: dark panel `#303030`, tile `#202020`, ink `#E3E3E3`; light
  panel `#c6c6c6`, tile `#e2e2e2`, ink `#1F1F1F`; divider `rgba(255, 255, 255, 0.16)` / `rgba(0, 0, 0, 0.14)`;
  scroll layers from the ink. Close hover keeps `#8c1d18` / `#b3261e` with white ink.
- **Tests:** `tools/dynamic-color-test.js` checks, in light and dark, that the generated preview popover and Quick
  Switch container backgrounds equal the calendar/Quick Settings panel, their plates/thumbnails equal `tile`, the
  close button idle fill equals `panel`, and the inks equal `popupInk().text`; and that the static fallbacks give the
  neutral panel/tile/ink above (extend the existing `surfaces` fallback loop).

## *Rev 24* Bars return when a fullscreen app isn't in front, and with the launcher (user report 2026-11-29)

User report: with an app fullscreen, the launcher key opens only the launcher; the top bar and taskbar stay hidden, so
the user can't get out of the app short of closing it. Alt+Tab to another app doesn't bring the bars back either.

Cause: the bars use stock `trackFullscreen`, which follows Mutter's `in_fullscreen`. Mutter calls a monitor fullscreen
while *any* fullscreen window is on it, unless a **maximized** window is stacked above it (`check_fullscreen_func`).
A normal-sized or tiled window raised by Alt+Tab leaves the monitor "in fullscreen". Stock only reveals the chrome when
the overview hides `global.window_group`, and the launcher draws over the windows instead.

ChromeOS rule (ash `GetWindowForFullscreenMode`): the shelf hides only while the **front** window on that display is
fullscreen, and it shows while the launcher is open. Andromeda takes the same rule for the top bar and the taskbar.

- **Front-window rule.** Monitor *i* counts as fullscreen only when Mutter says so (`get_monitor_in_fullscreen(i)`; we
  only ever turn true into false) **and** the front window on *i* is fullscreen. Find the front window by walking
  `global.display.sort_windows_by_stacking(...)` from the top. Skip a window that is hidden or minimized, not
  `showing_on_its_workspace()`, not on the active workspace (unless on all workspaces), override-redirect, or not a
  NORMAL / DIALOG / MODAL_DIALOG / UTILITY type. Also skip a window whose frame rect doesn't intersect the monitor, and
  an `is_above()` window that isn't focused (PiP or always-on-top). Then walk the first window left up
  `get_transient_for()` to its root. A root that is skip-taskbar and not fullscreen is skipped too (helper popups). The
  first window left decides: `root.is_fullscreen()`. So a fullscreen app's own file chooser or modal keeps the bars
  hidden, and Alt+Tab to any other app shows them. If no window is left, the monitor isn't fullscreen.
- **Launcher.** While the launcher (`features/appDrawer.js`) is open, its monitor (`_monitorIndex`) isn't fullscreen.
  The reveal starts when the open starts (`_prepareOpen` succeeded). It ends when the close animation has finished, not
  when it starts, and then the front-window rule applies again. So the bars slide out after the sheet has gone. The
  taskbar must work as it does over a non-fullscreen window while the launcher is open: icons, the launcher pill and
  the status area. The drawer already handles this outside fullscreen; check it, don't rebuild it.
- **One source of truth.** Every consumer reads fullscreen through `global.display.get_monitor_in_fullscreen(i)` or
  `Main.layoutManager.monitors[i].inFullscreen` (stock `_updateFullscreen`), and reacts to `global.display`
  `in-fullscreen-changed`. That includes stock tracked chrome, the message tray, the Rev 15 guard, the Rev 16 slide and
  about 16 Andromeda listeners. So override `get_monitor_in_fullscreen` as an own property on the `global.display`
  wrapper. It returns the original value AND the rule above, from a cached per-monitor array. When the computed array
  changes and Mutter's didn't, `global.display.emit('in-fullscreen-changed')`; stock `_updateFullscreen` then refreshes
  `inFullscreen`, and the bars hide or show through stock visibility with the Rev 16 slide. When Mutter emits it
  itself, recompute first. Connect before the stock handler can read a stale cache (or recompute lazily inside the
  override). `disable()` deletes the own property and emits once if any monitor's value differs from Mutter's, so stock
  resyncs.
- **When to recompute:** `global.display` `in-fullscreen-changed` (Mutter's), `restacked`, `notify::focus-window`,
  `workspace-manager` `active-workspace-changed`, `monitors-changed`, and the launcher's open/closed. Coalesce them in
  one `Meta.LaterType.BEFORE_REDRAW` later, so Alt+Tab reveals in the frame the focus moves. Emit only on a real change.
  Don't poll. Apart from the focused window (see "Moving windows"), don't connect per-window signals: restack and
  focus cover minimize, close and raise.
- **Struts don't change.** The taskbar strut (Rev 15) and stock panel strut already stay while hidden, so revealing the
  bars over a fullscreen app doesn't resize maximized windows. The bars overlap the fullscreen app, as on ChromeOS.
- **Fullscreen guard (Rev 15):** front-window case: a window in front of the fullscreen one already stops direct scanout,
  so no hold. Launcher case: the fullscreen window is still the top window actor. While the drawer is open, stock
  `Main.pushModal` already holds `disable_unredirect()`. After `popModal`, the drawer's close animation holds one of its
  own (`_closingUnredirect`) until the sheet is gone, released in `_stopAnimation()` on every path. After that, the
  Rev 16 slide holds its own while the bars slide out. The probe checks the count is balanced.
- **Taskbar and top bar input while the launcher is open:** presses on a revealed bar reach it (ChromeOS shelf
  behavior). An app icon press closes the drawer and acts, the launcher pill toggles it, and a top-bar press opens its
  menu with the drawer left open. This holds on every monitor and with a side taskbar. The drawer grabs `global.stage`,
  as the overview does, and filters in its stage `captured-event`. A grab on `Main.uiGroup` doesn't work: Clutter 51
  builds the capture chain only from reactive actors and the stage, and `uiGroup` isn't reactive, so the handler never
  ran (Escape and outside presses were dead). The drawer root's pick re-picks every visible top bar and taskbar bar
  above itself, so they take presses. Presses inside `global.compositor.get_input_panel_group()` (the on-screen
  keyboard) pass through. While the grab lasts, `global.window_group` and `global.top_window_group` are hidden from pick
  (then `queue_relayout()`) and restored on every path; Mutter gives Wayland clients no focus under a grab anyway.
- **Moving windows:** also recompute when the focused window's frame moves or resizes (`position-changed` /
  `size-changed` on `global.display.focus_window`, reconnected on `notify::focus-window`). A focused window dragged
  from another monitor over the fullscreen one changes neither focus nor stacking.
- **Lifecycle:** new always-on feature `features/fullscreenFront.js` (`FullscreenFrontFeature`), id
  `fullscreen-front`, registered in `extension.js` for `['user']` **before** `taskbar` and `fullscreen-bar-slide`. Key
  `fullscreen-front-window-enabled` (b, default **true**), summary "Show the top bar and taskbar when a fullscreen app
  isn't in front or the launcher is open". No prefs row: list it under "Simpler preferences" in `docs/specs/README.md`.
  The launcher tells the feature through `this._extension._features.get('fullscreen-front')?.setLauncherMonitor(index)` /
  `(-1)`, the way the taskbar calls `fullscreen-bar-slide` today. The feature also clears it on its own disable, and
  appDrawer clears it on its own disable.
- **Tests:** a unit test (`tools/fullscreen-front-test.js`, added to `tools/run-unit-tests.sh`) runs the rule on window
  doubles: fullscreen in front → true; a normal window raised above it → false; a modal transient of the fullscreen
  window in front → true; an unfocused above (PiP) window → true; a minimized window above → true; a window on another
  monitor → true; launcher open on that monitor → false; Mutter false → false. It also checks the override emits only
  on a change, and that disable restores the original method.
- **Probe** (`PROBE_MODE=fullscreen-guard`, extend it; add the new feature file to `tools/probe/coverage.json`): with a
  fullscreen test window on the primary monitor, (1) open a second, non-maximized test window and activate it →
  `Main.layoutManager.primaryMonitor.inFullscreen` is false, and the panel box and the primary taskbar are visible and
  mapped; activate the fullscreen window again → both hidden. (2) Open the launcher over the fullscreen window → bars
  visible and one unredirect hold taken; close it → hidden after the close animation, hold released. (3) The unredirect
  hold count is balanced at the end. Run at scale 1, 1.6666667 and 2, and with Large Text.

## *Rev 25* Taskbar menus and hover previews keep the bars over a fullscreen app (user report 2026-11-29)

User report: with the bars revealed over a fullscreen app (Rev 24), right-clicking an app icon, especially the
fullscreen app's, makes the taskbar, its menu and the top bar go away. And on a hover preview the "X" does nothing
while the window is fullscreen.

Cause: both happen while the launcher is what reveals the bars. The drawer's `_capturedEvent` closes the drawer on any
bar press that isn't on the launcher pill. The right-click menu opens, the launcher's reveal ends with its close
animation, the front window is the fullscreen app again, so both bars hide and the menu loses its source. The hover
previews (`TaskbarPreviews`, top chrome) aren't in the drawer root's pass-through, so the drawer root picks above them,
and a press on a card or its "X" counts as an outside press: the drawer closes and stops the event.

ChromeOS rule: the shelf stays while its own context menu or a hover preview is open, and hides afterwards if the
fullscreen app is still in front.

- **Reveal holds.** `FullscreenFrontFeature` keeps a set of reveal holds instead of one launcher monitor:
  `setRevealMonitors(owner, indices)` (an empty list clears the owner). A monitor held by any owner isn't
  fullscreen. `setLauncherMonitor(index)` stays as the launcher's owner (`'launcher'`, -1 clears). A change queues
  the usual recompute; no change does nothing. `disable()` clears every hold.
- **Taskbar owner (`'taskbar'`).** The taskbar holds a bar's monitor while `bar.menuOpen` (app icon menus, the bar
  menu, the phone and overflow menus) or while the hover previews are visible for a button on that bar
  (`_previews.visible && _previews.button?._bar === bar`, pinned or not). Sync it from the callbacks that already
  call `syncVisibility()` for these (menu `open-state-changed`, the previews' visibility callback), before the
  fullscreen early return, and clear it on the taskbar's disable and when bars are rebuilt. When the menu closes or the
  previews finish hiding, the hold ends; if the fullscreen app is in front, the bars slide out (Rev 16) as before.
- **Launcher.** A secondary press (right button, or a touch long-press menu) on a bar icon still closes the drawer;
  the taskbar hold keeps the bars and the menu. The hover previews go into the drawer root's pass-through after the
  bars (top-most), so they pick above the drawer. In `_capturedEvent` a press inside the previews is treated like a
  press on a taskbar icon: close the drawer and `EVENT_PROPAGATE`, so a card activates its window and the "X" closes it.
  Expose the previews actor from the taskbar (`getPreviewsActor()`), the way `getBarActor()` is exposed.
- **Fullscreen guard (Rev 15).** Menus are modal, and stock `pushModal` already holds unredirect. Hover previews
  aren't. `FullscreenFrontFeature` takes one `global.compositor.disable_unredirect()` while any `'taskbar'` hold covers
  a monitor Mutter calls fullscreen, and releases it when that stops and in `disable()`. Always balanced.
- **Tests:** extend `tools/fullscreen-front-test.js`: a taskbar hold on monitor 0 → false, cleared → true again;
  two owners on one monitor: clearing one keeps it false; setting the same holds twice doesn't emit; disable clears
  holds and releases the unredirect hold.
- **Probe** (`PROBE_MODE=fullscreen-guard`, extend it): with a fullscreen test window in front, (1) open the launcher,
  right-click (secondary button press + release) the fullscreen window's taskbar icon → after the drawer's close
  animation, the icon menu is open and the panel box and taskbar are visible and mapped; close the menu → both hide.
  (2) Open the launcher, show the hover previews for the fullscreen app's icon, press + release on the "X" of its card
  → the window gets a delete (it closes, or a test-window close handler records it). (3) Alt+Tab case: activate a second
  normal window, right-click the fullscreen app's icon → bars stay while the menu is open. (4) The unredirect hold
  count is balanced at the end. Run at scale 1, 1.6666667 and 2, and with Large Text.

## *Rev 26* Edge and gap targets: the screen edge and the gaps pick the nearest item (user request 2026-12-01, Beta 4.1.6)

User request: pushing the pointer against the screen edge below the app drawer launcher, Phone Link and the app icons
should hover and click them, as the top bar does (its stock buttons span the full panel height). The gaps between
items count too (user decision 2026-12-01).

Today the bar is `BAR_HEIGHT` 56 thick, but every item is 48 (launcher 68x48, phone 48x48 in a 64 slot, app and
overflow 48x48 in 64 slots), centered. So the outer 4 px at the screen edge, the inner 4 px and the 8-16 px between
items only hit the bar background (whose right-click opens the bar menu).

**Behavior.** Each *target* gets a hit zone. Across the bar it spans the bar's whole thickness (`0` to
`BAR_HEIGHT * scale_factor` in bar coordinates: the screen-edge strip and the inner strip). Along the bar it runs to the
midpoint of the gap to the next target on each side. The first and last targets of the row stop at the outer edge of
their own slot. The exception: with "Center taskbar items" off (spec 38 Rev 4, `bar._centered` false), the target
nearest the bar's start runs all the way to the bar's start edge. That's the launcher: in LTR it reaches the left end of
a bottom bar, in RTL the right end. On a side bar it reaches the top bar's bottom edge (`bar._contentInset`, 0 when
there's no top bar on that monitor), never under the top bar. Swinging the pointer into the corner or along the screen
edge before the launcher picks the app drawer. User decisions 2026-12-01: the screen corners above a side bar stay
with the top bar (clock/calendar top-left, Quick Settings top-right), and side bars line up at the top only when
"Center taskbar items" is off; centered side bars stay vertically centered. With centered items, the screen-edge strip
and the gaps work for every target the same way. Otherwise, the empty bar beyond the row's ends stays bar background, so the bar menu stays reachable there. Inside its zone a target behaves
as if the pointer were on it: hover (`hover`, `:hover` paint, hover previews), primary/middle click, secondary click
(its own menu, not the bar menu), touch, scroll (unchanged: the bar's handler) and stock menu switching. Nothing is
painted or moved: no CSS, size, position, indicator, menu anchor or preview anchor changes. Applies to the bottom bar
and to side bars (axes swapped; the edge strip is the left or right screen edge), LTR and RTL, on every monitor's bar,
centered and left-aligned (spec 38), icon and window-title modes.

**Targets:** the launcher (`bar.launcher`), Phone Link (`bar.phone`, while its slot is shown), every app and window
button in the row (`TaskbarAppButton`/`TaskbarWindowButton`, not the ones inside the overflow menu), and the overflow
button (`bar._overflow`, while its slot is in the row). Everything else in the row (divider slots, the launcher margin,
drop ghost / `_dropSlot`, `_titleFadeAnchor`s, slots of buttons in `_removingButtons`) is gap. Skip a target that is
not mapped, whose `should_pick(context)` is false, that is being dragged (`_dragging`), that is leaving, or whose
box along the bar is under 1 px.

**Mechanism (no paint-volume or layout change).** Mutter 51's `clutter_actor_pick` culls an actor and its children
when the pick point is outside its paint volume, and the row is only 48 thick. So zones can't be picked from the buttons
or the row. Override `Taskbar.vfunc_pick(context)`. Call `super.vfunc_pick(context)` first. Then, for each target,
call `target.pick_box(context, zone)` with the zone in bar coordinates. `clutter_actor_pick_box` logs the box for
*that* actor under the bar's current transform and clip. It does not check `should_pick` itself, hence the explicit
check above. Zones log after the children, so a zone sits above the dividers and the bar background (both
modes). Zones never overlap another target's own box (see the clamp below), so no target can steal another's pixels.
- Map each target's button box and its slot box (the slot is `button._slot`, `phoneSlot`, `_overflowSlot`; the
  launcher is its own slot) into bar coordinates with
  `apply_relative_transform_to_point(bar, new Graphene.Point3D({x, y, z: 0}))` on the two corners. That includes the
  row's stash/alignment translations and slot slides. Never call `get_allocation_box()`, `get_preferred_*` or
  `get_transformed_*` here (AGENTS.md). Read stored `allocation` only, and skip actors without
  `has_allocation()`.
- Pure function in `lib/taskbarGeometry.js`: `edgeHitZones(targets, thickness, leadEdge = null)`. `targets` is
  `[{start, end, slotStart, slotEnd}]` along the bar axis, in bar coordinates, in any order. It returns
  `[{start, end}]` in the input order, and the caller builds the box: across the bar `0..thickness`, along it
  `start..end`. Sort by `start`. Between neighbors `a`, `b` with `a.end <= b.start`, the shared boundary is
  `(a.end + b.start) / 2` and both zones use that exact value, so there is no hole and no overlap. If
  `a.end > b.start` (mid-animation overlap), `a`'s zone ends at `a.end` and `b`'s starts at `b.start`. The first zone
  starts at `min(start, slotStart)` and the last ends at `max(end, slotEnd)`. Never return a zone smaller than the
  target's own `start..end`. `leadEdge` (bar coordinates along the axis, or `null`) is the bar's start edge when the
  row is start-aligned: `0` for LTR bottom bars, `bar._contentInset` for side bars, the bar's length for RTL bottom bars, and `null` when
  centered. If it is `<=` the first sorted start, the first zone starts at `leadEdge`; if it is `>=` the last end,
  the last zone ends at `leadEdge`. Don't round: zones are pick-only and paint nothing, and a shared unrounded boundary
  leaves no gap at fractional scales.
- `vfunc_pick` runs on every pick (pointer motion over the bar). Keep it allocation-free beyond the few Point3D
  corners and a small array: no signal connections, no restyles, no logging.
- Pointer sprites re-pick only after a relayout or transform change (AGENTS.md). Zones follow allocations and
  transforms, so no extra `queue_relayout()` is needed.

**Unchanged:** drag and drop (app buttons have no `handleDragOver`, so stock DND still walks up to the bar's
`handleDragOver` with bar-local coordinates; the drop position logic is untouched), keyboard focus and navigation,
accessibility, the fullscreen guard, autohide reveal, the bar menu from the empty bar beyond the row's ends and from the keyboard Menu key
with no app focused, and long-press on touch (its `_appAt`/`_phoneAt` checks now see the zone's target, which is the
intent).

**Tests.**
- Unit (`tools/taskbar-geometry-test.js`): `edgeHitZones`. Two targets `[0,48]`, `[64,112]` with slots `[-8,56]`,
  `[56,120]` give `[-8,56]` and `[56,120]`. A 32-wide divider gap between `[0,48]` and `[80,128]` splits at 64.
  Unsorted input comes back in input order. Overlap `[0,50]`, `[40,90]` gives `[.,50]` and `[40,.]`. A single
  target gets its slot ends. `leadEdge` 0 stretches the first zone to 0. `leadEdge` 400 (RTL) stretches the last zone
  to 400 and leaves the first at its slot edge. `null` changes nothing. Fractional values (scale 1.6666667 boxes) share the exact boundary. A zone is never
  smaller than its target.
- Probe: new step `taskbarEdgeTargets` (add it to the `taskbar` entry in `tools/probe/coverage.json` with `secs` 8,
  after `taskbarPressSquish` in both step lists of `tools/probe/probe-ext/extension.js`). Model it on
  `taskbarPressSquish` (keyfile backend, fixture `.desktop` apps, virtual pointer, saved and restored keys). Use
  three pinned fixtures and the phone enabled. Run it for `taskbar-position` `bottom`, `left` and `right`. For each,
  using `allocatedBounds` and the monitor rect:
  1. For the launcher, phone and each fixture button: move to the button's center along the bar and to the last
     logical px of the screen edge (`monitor.y + monitor.height - 0.5` for bottom; `monitor.x + 0.5` for left;
     `monitor.x + monitor.width - 0.5` for right). Then `global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y)`
     is that button and `button.hover` is true (poll ≤1 s).
  2. The same at the bar's inner edge (0.5 px inside the bar from the window side).
  3. In the gap between fixtures 1 and 2, at the bar's center line: 2 px before the midpoint picks fixture 1 and
     2 px after picks fixture 2. In the gap between the phone and the first fixture (across the divider), the side of
     the midpoint picks the nearer item.
  4. A primary click at the screen edge under the launcher opens the drawer (`launcher.checked`), and a click again
     closes it. A secondary press + release at the screen edge under fixture 1 opens its app menu
     (`bar.menuOpen`, menu source is fixture 1's button). Close it.
  5. A secondary click on the bar 40 px beyond the row's last slot edge (still inside the bar) opens the bar menu,
     not an app menu. Close it.
  6. Bottom bar only: set `taskbar-centered` to false. At the screen's bottom-left corner
     (`monitor.x + 0.5`, last logical px row), and at the bar's center line 2 px right of the bar's start, the pick is
     the launcher, and a click there opens the drawer. With the key back on (centered), the same point picks no target
     (the bar itself). Restore the key. Left bar with `taskbar-centered` false: at the left screen edge 1 px below the
     top bar's bottom, the pick is the launcher; at the screen's top-left corner (0.5, 0.5) the pick is still in the top
     bar (`Main.panel.contains(actor)`), not the launcher.
  7. Every fixture button's `allocation` is unchanged from before the step (48x48 times `scale_factor`), and no
     `JS ERROR`/`CRITICAL`.
  Run at `PROBE_SCALE=1`, `1.6666667` and `2` (`MONITOR=2560x1600`), and once with `PROBE_TEXT_SCALE=1.25`.

## *Rev 27* The app name label morphs between neighbors (user request 2026-12-01)

**Problem.** Moving the pointer from one taskbar app to the next makes the name label (`_tooltip`) jump: it snaps to the
new icon with the new text in the same frame. The user wants it to slide and change shape smoothly. (8aeb9148 dropped an
earlier glide because the *new* name rode over the *old* icon; the text cross-fade below avoids that.)

**When it morphs.** In `queueTooltip`'s `show()`, when the label is already up for another button, including one that
is fading out (`previousLeft` set today), the new button is on the **same bar** as the previous one, and animations are
on and not reduced. Anything else keeps today's behavior: a fresh open, or a straight jump when it moves across bars.
A title change on the same button (taskbar.js ~956) also morphs, so a new window title cross-fades in place.

**Structure.** In `enable()`, next to the label, add `_tooltipTextBox`, an `St.Widget` with a small registered
`Clutter.LayoutManager` subclass as `layout_manager` (its preferred sizes are `[0, 0]`; its `allocate` gives each child
its own preferred size, rounded, centered in the box, never clamped to the box: `BinLayout` clamps, which re-ellipsized or
re-wrapped the fading name while the pill shrank), `clip_to_allocation: true`, `visible: false`, and `add_accessible_state(Atk.StateType.HORIZONTAL)`.
It sits above `_tooltipLabel` and below `_tooltipArrow`, and follows the pill through
`new Clutter.BindConstraint({source: this._tooltipLabel, coordinate: Clutter.BindCoordinate.ALL})`. It holds two
`St.Label`s, `_tooltipTextA` and `_tooltipTextB`, with style class `andromeda-taskbar-tooltip-body andromeda-taskbar-tooltip-text`
and `x_align`/`y_align` `CENTER`. They get the body's padding, font, ink and `text-align` but no fill. CSS in
`stylesheet.css`, after the body rules:
```
.andromeda-taskbar-tooltip .andromeda-taskbar-tooltip-body.andromeda-taskbar-tooltip-text,
.andromeda-taskbar-tooltip.andromeda-taskbar-light .andromeda-taskbar-tooltip-body.andromeda-taskbar-tooltip-text {
    background-color: transparent;
}
```
Also put the same transparent rule in `features/dynamicColor.js` after its tooltip-body rule (~1912), so the wallpaper
colors don't give the text layers a fill. `disable()` destroys them with the tooltip and nulls the fields.

**Morph, step by step** (everything in `show()`, after measuring the new width and height as today):
1. Before anything is moved, note which text layer is showing. Outside a morph that is the pill's own text: copy
   `_tooltipLabel`'s current text, `line_wrap`, `line_wrap_mode`, `ellipsize` and current size (`width`, `height`) to the
   *outgoing* layer at opacity 255. During a morph (a retarget), the layer with the **higher current opacity** becomes the
   outgoing one and keeps its opacity, and its fade to 0 restarts from there over `LABEL_TEXT_OUT_DURATION` (so it always
   overlaps the incoming layer's 60 ms delay); the other layer becomes the next incoming one. Re-entering the morph's own
   target during the hide fade keeps the morph running and only eases opacity, scale and translation back (200 ms). A quick A → B → C keeps A's still-visible name fading instead of blanking the pill while B's layer is
   still in its fade-in delay.
2. The *incoming* layer gets the new text, the new wrap and ellipsize settings and the new pill size
   (`set_size(width, height)`), at opacity 0. So at the end it lies exactly over the pill's own text.
3. `_tooltipLabel.clutter_text.opacity = 0`; show `_tooltipTextBox`. Set the pill's text and wrap settings as today.
4. Geometry: instead of `set_position`/`set_size`, remove the old transitions on `_tooltip`, `_tooltipLabel` and
   `_tooltipArrow`. Then ease them from their current values to the values today's code would set: the tooltip's `x`,
   `y`, `width`, `height`, the pill's `x`, `y`, `width`, `height`, and the arrow's `x`, `y` (the arrow's size is the same on
   one bar). Use `easeActor(..., {duration: LABEL_MORPH_DURATION}, EMPHASIZED_DECELERATE)` with
   `LABEL_MORPH_DURATION = 200`. Every position here is a fixed position, so easing from the current property is safe.
   The tooltip's opacity, scale and translation ease back to 255 / 1 / 0 over the same 200 ms, which recovers a label
   caught fading out. Set the pivot point as today.
5. Text: the outgoing layer eases to opacity 0 over `LABEL_TEXT_OUT_DURATION = 90` with `STANDARD_ACCELERATE`. The incoming
   layer eases to 255 over `LABEL_TEXT_IN_DURATION = 120` with a `delay` of `LABEL_TEXT_IN_DELAY = 60` and
   `STANDARD_DECELERATE`. So the new name shows only as the pill arrives.
6. End: the tooltip's `x` ease gets `onStopped: finished => ...`, guarded by a morph serial (`this._tooltipMorphSerial`).
   Only if it finished and it is still the current morph, call `_endTooltipMorph()`: the pill's
   `clutter_text.opacity = 255`, both layers lose their transitions and go to opacity 0, and the box hides. A retarget
   bumps the serial, so the old onStopped does nothing.

`_endTooltipMorph()` also runs, before anything else, in the non-animated `_clearTooltip()` path, on a fresh open (no
`previousLeft`), on a cross-bar jump and in `disable()`. In the animated `_clearTooltip(true)` path, leave the morph as it
is: the whole tooltip fades over the moving pill and its layers, and the existing hide `onComplete` calls
`_endTooltipMorph()` before `tooltip.hide()`. `_clearTooltip(true)` must not stop the morph's geometry eases, so the
geometry ends at its target while the label fades. Today's `tooltip.remove_all_transitions()` there would stop them:
remove only `opacity`, `scale-x`, `scale-y`, `translation-x` and `translation-y` (`remove_transition(name)`). A
`queueTooltip` that arrives during that fade (today's `sliding`) runs step 1 as a retarget.

**Unchanged.** The 300 ms first-open delay, the open and hide animations, the previews popover rules, wrapping and
`max-width` for window titles, side-bar placement, clamping at the monitor edge, and the arrow drawing. With reduced
motion or animations off, the label jumps as today.

**Scale and Large Text.** All sizes come from the label's preferred size as today, and JS offsets keep their
`* scale_factor`. Round the eased end values the same way the current code sets them (it already uses whole numbers).

**Probe** (`PROBE_MODE=tooltip`, `tooltipProbe`). Keep the current checks. Add:
- Right after `queueTooltip(b)` plus one idle (wait 40 ms): `tooltip: morph running` (a transition named `x` or `width`
  on `_tooltip`, the pill's `clutter_text.opacity === 0`, the text box visible, and one layer's text equal to b's name).
- After the existing `slide` frames: `tooltip: morph settled` (no transitions on the tooltip, pill or layers; the text box
  hidden; `clutter_text.opacity === 255`; `_tooltipLabel.text` is b's name; `tooltip.x` equals `feature._tooltipLeft`
  for a bottom bar).
- A retarget run when the bar has ≥ 3 windowless buttons: hover a, wait until it is fully shown, then b, wait 50 ms, then c.
  After 500 ms: `tooltip: retarget settles on the third app` (same settled conditions, with c's name).
- In the retarget run, record the higher layer opacity just before c's show runs and check right after it (one idle):
  `tooltip: retarget keeps the visible name` (the higher layer opacity hasn't dropped by more than 40).
  The retarget waits until b's morph has started (`tooltip: retarget starts during a running morph`) and samples every
  painted frame for 300 ms after c: `tooltip: retarget never blanks the name`.
- The animated hide's end removes the tooltip, pill and arrow transitions too: a running ease keeps unredirect off.
- Log `tooltip.x`, `width`, the pill width and both layers' opacity in `frames()` so the slowmo log shows the morph.
- The tooltip mode applies the requested `PROBE_SCALE` first, the same way `taskbarWindowTitlesMotion` does
  (`withTaskbarProbeScale`), and restores it afterwards; without that, the 1.667 and 2 lanes ran at scale 1.
Run it at `PROBE_SCALE=1`, `1.6666667` and `2` (`MONITOR=2560x1600`).

## *Rev 28* Launcher tooltip (user, 2026-12-01, Beta 4.1.7)

The user: "make it so the app drawer has a tooltip that says 'Launcher' when hovering over with a cursor".
- The taskbar launcher button (`this.launcher`, the app drawer button) shows the shared taskbar tooltip with the
  text `Launcher` on pointer hover, through the same path as the Phone Link button: `track_hover: true`,
  `launcher._bar = this`, `launcher._tooltipName = 'Launcher'`, `notify::hover` → `feature.queueTooltip(launcher)`
  / `feature.queueTooltipHide(launcher)`. Same delay, position, arrow, morph between neighbors (Rev 27) and fades
  as the app tooltips. `accessible_name` stays `Apps`.
- No tooltip while the launcher is expanded (drawer open, `feature._launcherExpanded`): `_blocksTooltip()` returns
  true for the launcher then. A click (or Super opening the drawer) hides a showing launcher tooltip at once.
- Touch behaves as on the app and Phone Link buttons (same St hover path; a held finger may show it, as there).
- Works on bottom and side bars (side tooltips sit beside the rail with their arrow, as app tooltips do), at scale
  1, 1.667 and 2 and with Large Text (the label's own preferred size).
- Probe: extend the `taskbarTooltip` step: hover the launcher, check the tooltip shows with text `Launcher` centered
  on the launcher along the bar; then click it and check the tooltip is hidden while the drawer is open.

### Review notes (Rev 7/28/16 review, 2026-12-01)
- Accepted: `lockTopBar` and the launcher tooltip checks run at the probe's startup scale and on the bottom bar only.
  The lock fix is stacking only (scale-free) and side tooltips share the app buttons' code. Follow-up: run both at
  `PROBE_SCALE` and on left/right bars.

## *Rev 29* The launcher pills take the bar's 8% accent tint (user decision 2026-12-14)
User pick (option A, "+8%") after comparing Googlebook, today, +5%, +8%, +12% and the Googlebook bar on 12 of their wallpapers in
dark and light. Our pill already matches the Googlebook's `materialColorSurfaceContainerHighest`, but our bar carries the 8% primary
layer from Rev 3 and the Googlebook's bar doesn't, so the pill sat only about 4 tones above the bar and blended in. +12% went brown or
pink on warm wallpapers; +5% stayed flat in dark.

- `features/dynamicColor.js`: `launcherPill` = `layer(c.surfaceContainerHighest, c.primary, 0.08)`, the same layer as the bar. Hover
  and pressed are computed from it, so they follow. The checked state (primary) is unchanged.
- The `.andromeda-taskbar-launcher-pill` class also draws the Phone Link pill and the desk button's filled track, so all three get the
  tint (intended; the user was told).
- `stylesheet.css` fallbacks: `#35343a` → `#413f4a` (dark) and `#e2e2e9` → `#d8d6e3` (light), the same 8% of the fallback primary
  `#d0bcff` / `#6750a4`, in the plain, hover and pressed rules.
- Example (bee-eaters wallpaper): dark `#23271d` → `#2f3427`, light `#e0e4d4` → `#d4dac7`.
- Owed: a look at scales 1, 1.667 and 2, dark and light, after the next sign-in.
