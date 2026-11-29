# 11 Window layout menu (maximize hover)

**Status: removed (2026-11-03).** Historical design below; see the removal note at the end.

Board: "Window layout menu on maximize hover" (`project/LayoutMenu.dc.html`). Hovering over
Maximize opens a menu for fullscreen, maximize and snap actions.
Public references: [AOSP `MaximizeButtonView.kt`](https://android.googlesource.com/platform/frameworks/base/+/refs/heads/main/libs/WindowManager/Shell/src/com/android/wm/shell/windowdecor/MaximizeButtonView.kt)
and [AOSP `DesktopModeWindowDecoration.java`](https://android.googlesource.com/platform/frameworks/base/+/refs/heads/main/libs/WindowManager/Shell/src/com/android/wm/shell/windowdecor/DesktopModeWindowDecoration.java).

Built in two commits: **part 1** (feature, menu, actions, right-click, shortcut) and
**part 2** (hover over the app's own maximize button through an AT-SPI helper).

## Feature toggle (part 1)

- Feature `window-layout-menu` in `extension.js`, modes `['user']`, file
  `features/windowLayoutMenu.js`. Keys:
  - `window-layout-menu-enabled` (b, default false): "Window layout menu on the maximize
    button".
  - `window-layout-menu-shortcut` (as, default `['<Super>z']`): "Open the window layout menu
    for the focused window" (`Main.wm.addKeybinding`, `Shell.ActionMode.NORMAL`, as
    `clipboard-shortcut` does; removed in disable()).
  - `window-layout-menu-saved-button-layout` (s, default ''): internal.
  - One prefs row (switch) next to the taskbar/drawer rows.
- Title bar buttons: the menu lives on the maximize button, so the feature makes sure it
  exists. In enable(): if the saved key is '' save the current
  `org.gnome.desktop.wm.preferences button-layout` there, then set it to
  `appmenu:minimize,maximize,close` if it differs. In disable(): restore the saved value and
  clear the key **only when the user turned it off**: `window-layout-menu-enabled` is false,
  or the whole extension is being turned off (`extension.disablingExtension`, set only when
  its manager state is DEACTIVATING, not during a "rebase"; Andromeda supports
  the lock screen, so its own disable() never runs for a lock, and at logout the shell just
  exits). A feature disable from locking leaves the layout alone, so locking never flips the
  user's title bar buttons.

## Menu look (part 1)

All sizes logical px (St scales them). Colors are dynamicColor.js roles; add the rules there
next to the taskbar's, sizes in stylesheet.css. Class prefix `andromeda-layout-menu`.

- Wrapper: padding 2, column: top card, then 2 gap, then the mode pill. Each of the two
  surfaces gets the shared popup shadow (`lib/softShadow.js`, as the clipboard menu does).
- **Top card**: background surfaceContainerLow, radius 16, padding 12 4 10, a row of three
  columns, each with margin 0 4: a 108×60 button, then a caption 4 below it (11px, onSurface,
  centered, one line).
  - **Immersive** (caption "Immersive"): outline box 108×60, radius 6, 1px border; fill
    covers the whole inside (inset = the 1px border), radius 4.
  - **Maximize Screen** (caption "Maximize Screen"): the same box, fill inset 4 from the box.
  - **Resize** (caption "Resize"): the same outline box with padding 4 holding two buttons
    48×52 with a gap of 4 (snap left, snap right), each radius 4.
  - Colors of the Immersive/Maximize boxes:
    | state | border | box background | fill |
    |---|---|---|---|
    | idle | outlineVariant at 60% | surfaceContainerLow | outlineVariant |
    | hover, selected (the window is in that state) | primary | primary at 12% over the card | primary |
    | pressed / keyboard focus | secondary, 2px | primary at 12% | primary |
  - Colors of the Resize box (`SnapOptions`): idle border outlineVariant at 60%, background
    surfaceContainerLow, both halves outlineVariant. Hovering a half (or the window being
    tiled to that side): border primary, background primary at 12%, that half primary, the
    other half primary at 40%. Keyboard focus on a half: an inner 2px onPrimary ring inset 2.
- **Mode pill**: height 52, radius 26, background surfaceContainerLow, padding 0 8, four
  44×36 buttons, radius 18, spread evenly (space-around), each a 20px symbolic icon in
  onSurface: Fullscreen, Split screen, Desktop, Float. The current mode's button is accent
  (primary, icon onPrimary); hover on the others is onSurface at 8%. Draw the four icons as
  our own SVGs in `icons/` from the mockup's paths (24-unit viewBox, stroke 2, round caps):
  `layout-fullscreen-symbolic.svg`, `layout-split-symbolic.svg`,
  `layout-desktop-symbolic.svg`, `layout-float-symbolic.svg`. Each button has an accessible
  name equal to its label, and a tooltip-free hover.
- Buttons whose action can't apply to the window (see Actions) are insensitive: opacity 38%,
  no hover, skipped by keyboard focus.
- Motion: open fades 0→255 and scales from 0.8 to 1 vertically with the pivot at the top,
  200 ms, ease-out-cubic; close fades out in 100 ms. Instant when animations are off.

## Actions (part 1)

Only for windows of type NORMAL that are not skip-taskbar; Immersive/Fullscreen need
`window.can_fullscreen?.() ?? true`, Maximize needs `window.can_maximize()`, Resize/Split/Float
need `window.resizeable` (not `allows_resize()`, which is false while maximized or fullscreen). Every action closes the menu, then acts on the window and
activates it.

- *Immersive* and *Fullscreen*: toggle `make_fullscreen()` / `unmake_fullscreen()`.
- *Maximize Screen*: `maximize()`; if already maximized, `unmaximize()` (restore). Selected
  while maximized.
- *Resize left / right*: tile to that half of the window's monitor work area. Mutter 51
  exposes no tile call to JS, so do it by hand: leave fullscreen, unmaximize, remember the
  window's floating frame rect (only when it isn't tiled already), then
  `move_resize_frame(true, x, y, w, h)` to the half (left half = work area x, width
  floor(w/2); right half = the rest). Remember `{side, floating rect}` per window in a
  WeakMap/Map cleared on `unmanaged`; a later user move/resize that leaves the half
  (frame rect no longer within 2px of it) forgets the side. Selected side = the remembered
  side while the frame still matches.
- *Split screen*: Resize left, then `Main.overview.show()` so the user picks the other
  window. When the overview hides, if the focus window is a different NORMAL window on the
  same workspace and allows resizing, tile it right on the same monitor. Cancel the pending
  split if the first window is unmanaged or the overview hides with that window still
  focused. Selected while the window is tiled to either half.
- *Desktop*: the normal floating window. Leave fullscreen, unmaximize, untile (restore the
  remembered floating rect if there is one), and leave Float (`unmake_above()` and restore the
  rect remembered when it floated). Selected when no other mode is.
- *Float*: leave fullscreen/maximize/tile as Desktop does, remember the floating rect, then
  `make_above()` and move/resize to the bottom-right corner of the work area with a 16 margin:
  width round(work area width × 0.4), height keeping the remembered rect's aspect ratio,
  capped at the work area height × 0.6 (shrink the width to match if capped). Selected while
  `is_above()` and the window was floated by the menu; leaving Float restores the rect and
  calls `unmake_above()` only if the menu made it above.

## Opening and closing (part 1)

- One menu at a time, per window. It closes on: an action, Escape, a click outside it, the
  window being unmanaged/minimized/moved/resized/changing workspace, the overview showing, a
  workspace switch, the session mode changing, and disable().
- **Right-click on a title bar**: patch the instance method
  `Main.wm._windowMenuManager.showWindowMenuForWindow` (restore it in disable()). A CSD title
  bar's right-click reaches mutter as an `xdg_toplevel.show_window_menu` request after the
  button event went to the client, so there is **no** current event then, while Alt+Space
  runs inside its key event. So when the current event (`Clutter.get_current_event()`) is a
  key event, or the window isn't one the menu supports, call the original (Move/Resize/Always
  on Top/workspace moves stay reachable from the keyboard); otherwise open the layout menu
  with its top-left at the click (`rect.x, rect.y`).
- **Shortcut** (Super+Z): opens the menu for the focus window. Position: under the cached
  maximize button bounds if part 2 has them, else horizontally centered on the window frame,
  top at frame top + 48.
- Right-click and shortcut menus are modal (`Main.pushModal`, keyboard focus on the first
  sensitive button; arrows/Tab move focus in reading order, Enter/Space activate).
- Placement is clamped to the window's monitor work area with an 8 margin.

## Hover trigger (part 2)

GNOME can't see inside client-side title bars, so a helper process asks the app over AT-SPI
where its own Maximize button is.

- **Helper** `window-layout-helper.js` (gjs -m, `gi://Atspi?version=2.0`; never St/Clutter):
  spawned lazily on the first query with `Gio.SubprocessLauncher` (STDIN_PIPE | STDOUT_PIPE),
  kept running, killed in disable(); respawned on the next query if it exited. Protocol: one
  JSON object per line. Request `{"id": n, "pid": pid, "title": "window title"}`; reply
  `{"id": n, "button": {"x", "y", "width", "height"}, "state": "maximize"|"restore"}` with
  WINDOW-coordinate extents (`Atspi.CoordType.WINDOW`), or `{"id": n, "button": null}`.
  - Find the application among `Atspi.get_desktop(0)` children by `get_process_id()`
    (cache by pid, refresh on a miss), then its frame/window child whose name equals the
    title (else the only child, else the one with the ACTIVE state).
  - Search that window for a push button named Maximize/Restore/Unmaximize (case-insensitive;
    also the same words through `dgettext` for the `gtk40`, `gtk30` and `libadwaita` domains
    so other languages work). Try `Collection.get_matches` with a role PUSH_BUTTON rule first;
    fall back to a breadth-first walk capped at depth 25 and 3000 nodes. Skip results with a
    zero size (Qt apps report 0×0: they get no hover menu, right-click and Super+Z still
    work).
  - Measured 2026-11-01 on the user's session: GTK4/libadwaita (Settings, Ptyxis) report
    34×34 buttons with WINDOW extents; Telegram (Qt) reports 0×0. A full walk of every app
    took 1.5 s, so search only the one window.
- **Mapping** the reply onto the stage (measured in the probe, libadwaita on GNOME 51): GTK4
  WINDOW extents start at the frame origin (the CSD shadow excluded) but sit about 7 px left
  of and 6 px above the real button, so hovering accepts 8 logical px around the mapped rect.
  GTK4 keeps the accessible name "Maximize" while maximized; the reply's state is only
  informational. Cache the
  mapped rect per window keyed by (frame width, frame height, maximized, fullscreen); drop the
  entry on `size-changed` and `unmanaged`. One query in flight at a time; ignore stale
  replies; a query that takes over 1000 ms counts as "no button" for that key.
- **Pointer**: pointer events over client surfaces go to Wayland without passing through
  Clutter, so the stage never sees title-bar hovering (measured in the probe). Follow
  `global.backend.get_cursor_tracker()` `position-invalidated`, coalesced to one Meta later
  per frame (as the magnifier does), read `global.get_pointer()`, and take the topmost showing
  window on the active workspace whose frame contains the point from
  `global.get_window_actors()` (no pick). Do nothing unless it is a supported, non-fullscreen
  window and the pointer is within the top 48 of its frame. Then query once for the cache key if needed, and
  when the pointer is inside the cached button rect start a **350 ms** hover timer
  (`MaximizeButtonView` progress duration); leaving the rect cancels it. When the timer
  fires the menu opens **non-modal**, its top-right aligned with the button's bottom-right,
  4 below it. The handler must stay cheap: no allocations or D-Bus on motion outside the
  band, no pick of its own.
- A hover menu closes **150 ms** (`CLOSE_LAYOUT_MENU_DELAY_MS`) after the pointer leaves both
  the button rect and the menu, and on every close condition above. Clicking the app's
  maximize button still maximizes as usual (the menu doesn't take that click).
- Don't query the shell's own windows or windows of the Andromeda helpers (tote-drag.js).

## Testing

- Probe part 1: open a libadwaita test window (as the taskbar checks do), open the menu via
  the patched window-menu path with a synthetic button event and via the shortcut handler;
  check each action's effect on the window (fullscreen, maximize/restore, left/right halves
  matching the work area, Float above in the corner and back, Desktop restoring the rect),
  the selected states, that Alt+Space-style calls (no button event) still reach the stock
  menu, that every close condition closes it, and that disable() restores the patched method,
  the keybinding and (only when the toggle is off) the button layout. `PROBE_MODE=shots`
  saves `layout-menu.png` for comparison with the board.
- Probe part 2: run the helper against the test window, map the reply, move the virtual
  pointer to the mapped center and click: the window must maximize, and clicking the mapped
  center again (now "Restore") must restore it. Do this for a window with a CSD shadow (not
  maximized) to settle the mapping. Then hover the mapped rect for 400 ms and check the menu
  opened non-modally under it, and that it closes ~150 ms after the pointer leaves.

## *Rev 2* (user request 2026-11-02)

Five changes on top of parts 1 and 2. Where they contradict the sections above, this section
wins (the "tooltip-free hover", the 350 ms hover timer, Float's behavior).

### Tooltips

Googlebook has none; the user wants them so every button explains itself.
- Every button in the menu gets a tooltip: a non-reactive `St.Label` (class
  `andromeda-layout-menu-tooltip`) in the menu's layer, Material 3 plain-tooltip look:
  background inverseSurface, text inverseOnSurface, 12px, radius 4, padding 4 8, min-height
  24, one line. Colors in `layoutMenuRules()`, sizes in stylesheet.css (with fallback colors
  like the other menu rules).
- Shown **500 ms** after the pointer enters a button, or right away when keyboard focus moves
  to a button (hover replaces focus while the pointer is moving). Hidden at once on leave,
  press, action, menu close and disable(). One tooltip at a time; fade in 100 ms (instant when
  animations are off).
- Placed outside the menu so it never covers another button: buttons in the top card show
  it **above** the card, mode-pill buttons **below** the pill, centered on the hovered button,
  4 from the surface's edge, clamped to the monitor work area (flip to the other side if it
  doesn't fit). The tooltip is not part of the menu's hover rect (it never keeps a hover menu
  open).
- Texts (also each button's accessible name/description):
  | button | tooltip |
  |---|---|
  | Immersive | Immersive: full screen without the title bar |
  | Maximize Screen | Maximize (while maximized: Restore) |
  | Resize left / right | Tile to the left half / Tile to the right half |
  | Quarter (new, below) | Tile to the top-left quarter, … top-right, … bottom-left, … bottom-right |
  | Fullscreen | Full screen |
  | Split screen | Split screen: tile left, then pick the window for the right |
  | Desktop | Free window |
  | Float | Float: bottom-right corner, always on top, on every workspace |

### Quarter tiling (new 4th column)

Not in Googlebook. A fourth column right of Resize, same column margins, caption
**"Quarter"**.
- The same 108×60 outline box as Resize (radius 6, 1px border, padding 4) holding a 2×2 grid
  of four buttons, each **48×24**, gap 4 both ways (48+4+48 = 100, 24+4+24 = 52), radius 4:
  top-left, top-right, bottom-left, bottom-right. Use a plain `St.Widget` with a
  `Clutter.GridLayout` or two BoxLayout rows (never a layout_manager on St.BoxLayout).
- Colors exactly as the Resize box (`SnapOptions`): idle border outlineVariant at 60%,
  background surfaceContainerLow, all quarters outlineVariant. Hovering a quarter (or the
  window being tiled to that quarter): border primary, background primary at 12%, that
  quarter primary, the other three primary at 40%. Keyboard focus: the same inner 2px
  onPrimary ring inset 2.
- Action: like Resize left/right, generalized. Leave fullscreen, unmaximize, remember the
  floating rect (only when not tiled already), then move/resize to the quarter of the work
  area: left column x = area x, width floor(w/2); right column the rest; top row y = area y,
  height floor(h/2); bottom row the rest. The tile memory's `side` becomes one of `left`,
  `right`, `top-left`, `top-right`, `bottom-left`, `bottom-right`; the "frame no longer within
  2px of the tile forgets it" rule and Desktop's restore apply unchanged. Insensitive unless
  `window.resizeable`. Split screen stays halves-only and is selected only for `left`/`right`.
- Keyboard order: reading order (Immersive, Maximize, left, right, top-left, top-right,
  bottom-left, bottom-right, then the pill).
- The card is now four columns wide; keep the placement clamp (menu stays inside the work
  area).

### Mode pill icons legible in both themes

Split screen, Desktop and Float read as blobs on the dark theme. Cause to confirm: St
recolors `-symbolic` SVGs by forcing **fill** to the foreground color (strokes keep their
literal `#bebebe`), so the stroked `fill="none"` rects get filled solid. Redraw all four
`icons/layout-*-symbolic.svg` as **fill-only** geometry: every outline becomes a filled path
(`fill-rule="evenodd"` rect-minus-rect with the same 2-unit line width and corner radii; the
fullscreen corner brackets and the Desktop stand become filled shapes with round ends), no
`stroke` attributes anywhere, fill `#bebebe`. Same shapes and sizes as now. Check
`PROBE_MODE=shots` screenshots on both the dark and the light theme, idle and selected
(onPrimary on primary): each icon must show its outline shape, not a filled block.

### Float: pinned bottom-right, on top, on every workspace

- Float now also puts the window on **all workspaces**: `window.stick()` after `make_above()`,
  remembering `madeSticky = !window.is_on_all_workspaces()` next to `madeAbove`. Leaving Float
  (Desktop, any other mode, the menu's actions) calls `unstick()` only if the menu made it
  sticky, and `unmake_above()` only if the menu made it above (as now). disable() undoes both
  the same way for windows the menu floated.
- **Pinned**: the window stays anchored to the bottom-right corner (16 margin) of its
  monitor's work area. When that work area changes (`workareas-changed`, monitors changed,
  the taskbar's strut appearing/disappearing) or the window's size changes (the app or the
  user resizing it), move it so its frame's bottom-right is back at the corner, keeping its
  size; coalesce into one Meta later, never from allocation signals, and skip while a user
  grab op is in progress (re-anchor once the grab ends). A user **move** (grab op MOVING that
  ends with the frame elsewhere) unpins it: it stays above and sticky (still Float, still
  selected) but is no longer re-anchored, until Float is chosen again.
- Float is selected while the menu's float state exists and the window `is_above()`; a user
  turning off "Always on Top" or "Always on Visible Workspace" from the stock window menu ends
  Float: forget the float state and pin, and leave the other flag as it is.

### Maximize-button hover effect

`MaximizeButtonView.startHoverAnimation` plays a progress ring around the maximize button
before the menu opens; we draw it as an overlay, since GNOME can't paint inside the app.
- Ring: `circular_progress.xml` ring, inner radius 14, thickness **2** (outer diameter 32),
  butt ends, starting at 12 o'clock and sweeping **clockwise** 0 → 360°. Googlebook tints it
  with the header's icon color at alpha 38/255; that is invisible over GTK's own hover
  circle, so the user asked for a clearly visible effect: draw it in **primary** at 100%
  (dynamicColor role; St.DrawingArea reading the color from its own style, so it follows
  theme changes).
- Timing (`startHoverAnimation`): when the pointer enters the button rect, wait **50 ms**
  (Googlebook's button-background fade-in, which GTK draws itself), then sweep the ring over
  **350 ms** with Android's AccelerateDecelerate curve (= `Clutter.AnimationMode.EASE_IN_OUT_SINE`
  on a `Clutter.Timeline` driving the repaint; never `set_progress_func`). The menu opens when
  the sweep ends (this replaces the plain 350 ms hover timer, so the total is 400 ms) and the
  ring hides at that moment (`setVisibility(INVISIBLE)` on end). Leaving the rect, a click,
  any menu close condition, the window moving/resizing/unmanaging, a workspace switch and
  disable() stop it and hide the ring at once (`cancelHoverAnimation`).
- Placement: a non-reactive 32×32 (logical, × UI scale) `St.DrawingArea` in
  `global.top_window_group`, centered on the **real** button center: the mapped rect's
  center corrected by the offset measured in part 2 (WINDOW extents sit ~7 left and ~6 above
  the real button). Verify the centering in a probe screenshot against the libadwaita test
  window's maximize button and adjust the correction if needed. Created once, hidden when idle;
  destroyed in disable().
- Animations off (`St.Settings.enable_animations` false): no ring, a plain 400 ms timer.

### Testing (rev 2)

- Probe: hover each top-card and pill button and check a tooltip with the right text appears
  after ~500 ms outside the menu surface and hides on leave; focus with Tab shows it at once.
- Probe: each quarter action yields the expected frame rect on the work area and its selected
  state; a manual move afterwards forgets it; Desktop restores the floating rect.
- Probe: Float → `is_above()`, `is_on_all_workspaces()`, frame bottom-right at the corner;
  changing the work area (e.g. toggling a strut, or resizing the window) re-anchors it;
  Desktop unsticks and unmakes above only what the menu set.
- Probe: hovering the mapped maximize rect shows the ring mid-way (sample at ~250 ms: visible,
  partial sweep), the menu opens at ~400 ms with the ring hidden, and leaving at ~200 ms
  cancels both. `PROBE_MODE=shots`: `layout-menu.png` (light), `layout-menu-dark.png`,
  `layout-menu-tooltip.png`, `layout-hover-ring.png` (mid-sweep).

## *Rev 3* (user report 2026-11-02)

### Menu open/close motion

The hover-opened menu animates in but vanishes without animation when it closes. Every close
path (pointer leaves → 150 ms timer, click outside, Escape, an action, the window going away)
must animate, then destroy/hide in the transition's completion. Use the Googlebook values for
both directions, replacing the part 1 motion line:

- **Open**: container `scale_y` 0.8 → 1 and `translation_y` −0.2·h → 0 (pivot top), 300 ms
  EMPHASIZED_DECELERATE = cubic-bezier(0.05, 0.7, 0.1, 1); content (buttons/labels) scale
  1.25 → 1 over 300 ms with the same curve and opacity 0 → 1 over 50 ms linear; the
  background/shadow opacity 0 → 1 over 50 ms.
- **Close**: container `scale_y` 1 → 0.8 and `translation_y` 0 → −0.2·h, 200 ms
  FAST_OUT_LINEAR_IN = cubic-bezier(0.4, 0, 1, 1); content scale 1 → 1.25 (200 ms, same curve)
  and opacity 1 → 0 over 50 ms linear; background/shadow opacity 1 → 0 over 50 ms starting at
  33 ms. Remove it after 200 ms.
- A new open while a close runs cancels the close and opens from the current values. Input
  is off (not reactive) while closing. Animations off: instant both ways.
- Probe: open by hover, leave, sample at ~170 ms after the pointer leaves (menu still mapped,
  scale_y < 1, opacity < 1) and at ~400 ms (gone); same for Escape.

### Tiling animation

Quarter tiling (and Resize left/right, Split's first half, Desktop's restore from a tile)
moves the window with no animation. Googlebook animates every snap/resize toggle: the window
bounds go from start to end over **300 ms** with
EMPHASIZED (approximate with cubic-bezier(0.2, 0, 0, 1)).

- Do it the way GNOME animates maximize (`windowManager.js` `_sizeChangeWindow` /
  `_prepareAnimationInfo`): before `move_resize_frame`, take a snapshot clone of the old window
  content (`actor.paint_to_content` / `Clutter.Clone` frozen as GNOME does); when the new
  geometry lands (`size-changed`), place the clone over the old frame rect and the real actor
  scaled/translated so its frame matches the old rect, then ease both to the new frame
  rect (clone fades out over the first half, actor scales/translates to identity) in 300 ms.
  Clean up on completion, on another resize, on window unmanage and in disable().
- Only for actions from our layout menu (and its keyboard path), only when animations are on.
  Maximize/fullscreen keep GNOME's own effect.
- Probe: tile the test window to each quarter and to the left half; sample at ~150 ms
  (actor transformed between old and new rect) and after 350 ms (identity transform, frame =
  quarter rect).

## *Rev 4* (user report 2026-11-02): hover menu for apps without AT-SPI buttons
The user: hovering the maximize button doesn't open the menu in some apps (Brave). Measured
2026-11-02: Brave (Chromium) doesn't register on the AT-SPI bus at all while accessibility is
off (`org.a11y.Status IsEnabled` false), Electron apps behave the same, and Qt apps report
0×0 button extents. Don't turn accessibility on globally (it costs Chromium a lot). Instead:
- When the helper returns no usable button (no app on the bus, no match, or 0×0), use a
  **geometry profile** for the window, computed from its frame rect (logical px, scale by the
  monitor's scale factor):
  - `chromium` (wm_class or app id matching brave, chrom, google-chrome, vivaldi, microsoft-edge,
    opera, `crx_*`, or an Electron app: the client is Wayland and the window has no GTK
    application id but its app's .desktop `Exec` runs an Electron/Chromium binary; if that's
    not cheaply knowable, treat every CSD window whose app isn't on the AT-SPI bus as
    chromium): caption row 40 tall from the frame top. Two layouts measured in the probe at
    scale 1 (`PROBE_MODE=apps`, Brave Origin 1.98): Chromium's own frame — buttons 32 apart,
    maximize centered at (frame right − 51, frame top + 20); GTK frame mode — 40 apart,
    maximize centered at (right − 63, top + 20). Pick GTK mode when the browser's profile
    says so: read `extensions.theme.system_theme` (1 = GTK) from
    `~/.config/<BraveSoftware/Brave-Origin|BraveSoftware/Brave-Browser|google-chrome|chromium>/Default/Preferences`
    for that browser (async read, cache by file mtime; missing → Chromium frame). Button
    rect = 32×32 around that center.
  - `qt` (app on the AT-SPI bus with a 0×0 Maximize button): GTK-like layout, maximize
    centered at (right − 63, top + 20), 32×32. (Telegram draws its own title bar but its
    button order matches.)
  - Maximized windows: the same offsets from the maximized frame (buttons don't move
    relative to the top-right corner).
- The fallback rect feeds the same 350 ms hover timer, anchoring and 150 ms close as the
  AT-SPI rect. Skip the fallback for fullscreen windows and for windows narrower than 200 px.
- Mark which source produced the rect (`atspi` or `profile:<name>`) in the window's state for
  the probe.
- Probe: `PROBE_MODE=layout-menu` with a fake window state (no helper reply) on a test window
  whose wm_class is set to `brave-browser`: the hover rect equals the chromium profile rect;
  with a stub Preferences file containing `system_theme: 1` it equals the GTK-mode rect.

## *Rev 5* Hover ring centered on the real maximize button (user report 2026-11-03)

The user: hovering the maximize button on **certain apps** draws the progress ring
misaligned. Cause to confirm: `_ringCenter()` adds a fixed **+7, +6** px to every AT-SPI
rect (measured once on libadwaita at scale 1), and `_mapButtonRect()` assumes every toolkit
reports WINDOW extents from the frame origin. That is only true for that one case: GTK3
(WINDOW coords include the CSD shadow margin), plain GTK4 `GtkHeaderBar` apps, maximized/
tiled libadwaita windows (no rounded frame padding), other scales, and the profile fallbacks
can all land elsewhere.

- Replace the constant with a per-window calibration: in the helper, also return the WINDOW
  extents of the toplevel accessible (role FRAME/WINDOW) and, if available, of the header bar
  that contains the button. Map the button so that the toplevel's reported box lines up
  with the window's buffer rect (`get_buffer_rect()`) or frame rect, whichever matches its
  size (that tells whether the toolkit counts the shadow), and derive any remaining offset
  from the header bar's box vs the frame's top edge. No toolkit-specific magic numbers
  unless the probe proves one is needed, and then keyed on toolkit + version (AT-SPI
  `toolkit_name`/`toolkit_version`), in a table with a comment saying where it was measured.
- The ring is centered on the mapped button for every source; the hover rect uses the same
  mapping (so the ring and the hover area always agree).
- Recompute on size/maximize/fullscreen changes as the button key already does.
- Probe: windows from GTK3 (a Python GTK3 window with a `Gtk.HeaderBar` and
  `set_show_close_button`), GTK4 `Gtk.HeaderBar`, and libadwaita (`Adw.HeaderBar`), each
  floating and maximized, at scale 1 and 2 if the headless shell allows: the ring's center is
  within **2 px** of the real button center (get the real center from inside the test app:
  `compute_bounds` of the button relative to the native + the surface's position in the
  frame, printed over the probe's channel). Same check for the Chromium profile against a
  measured value if a Chromium-like window is available, else unchanged.
- Shots: `hover-ring-{gtk3,gtk4,adw}{,-max}.png` cropped around the button.

## *Removed* (user request 2026-11-03)
The user: "completely remove and clean up the hover over maximize action as there are too
many edge cases where the feature won't work". The whole feature is gone: the menu, hover
ring, AT-SPI helper (`window-layout-helper.js`), right-click/Super+Z entry points, keys and
prefs row, CSS, probe modes (`layout-ring`, the `PROBE_SCALE` ring matrix), fixtures and
`tools/probe/layout-ring*`. Quarter tiling moved to dragging (spec 21). Kept for history.
