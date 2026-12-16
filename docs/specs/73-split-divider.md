# 73 Split view divider (user request 2026-11-19)

User: "can we get the split view handle that Googlebook uses?" User chose Googlebook's look: the
two halves leave a **10 px gap** filled by a solid divider bar with a pill handle; dragging the handle
resizes both windows together.

Builds on spec 21 (`features/windowTiling.js`, `lib/windowResize.js`), spec 47 (layout picker) and
the window menu (`features/windowMenu.js`, `lib/windowMenu.js`). Design checked against the Mutter
51.1 source and the Meta 51 typelib (2026-11-19).

## Googlebook values (WM Shell `TilingDividerView`, `DividerHandleView`, `DesktopTilingWindowDecoration`)
- Shown only while two windows are tiled left and right on the same desk and display. Bar
  `split_divider_bar_width` **10dp**, full work-area height; left window's right edge = bar left,
  right window's left edge = bar right. `DividerRoundedCorner` paints the bar color into the window
  corners (`desktop_windowing_freeform_rounded_corner_radius` 16dp), so the windows look inset.
- Handle: pill **4dp wide × 40dp tall**, centered on the bar; `tiling_handle_background_dark` #ffffff
  / `_light` #000000 at **alpha 0.9**. Hover: height ×1.5 → **60dp**, 150 ms `TOUCH_RESPONSE`.
  Press/drag: height ÷2 → **20dp**, 150 ms. Release/leave: back to 40dp, 200 ms `FAST_OUT_SLOW_IN`.
  (Googlebook also lifts it 4dp in Z; skipped here.)
- Hit region `split_divider_handle_region` **48dp wide × 80dp tall**, centered. Cursor is the
  horizontal double arrow only inside it; the rest of the bar has the default cursor and doesn't drag.
- Drag: the bar follows the pointer; a move that would break either window's minimum width is
  rejected. Both windows show a resize veil (app icon on a surface color) during the drag; real
  bounds are committed on release. The inner edges can't be resized any other way.
- Divider fades in **300 ms**, **900 ms** when coming back from the overview.

## 1. All left/right halves become Andromeda halves
Mutter's native tile pairs can't do this: `constrain_tiling` forces the exact tile area (no gap),
and `Meta.Window` has no setter for a tile fraction. So every half tile is Andromeda's geometric
tile (`tiling.tile(window, side)`), moved with `move_resize_frame` like quarters and picker halves
already are. Reroute the three stock entry points while the feature is on:
- **Keys**: `Main.wm.setCustomKeybindingHandler('toggle-tiled-left' / 'toggle-tiled-right',
  Shell.ActionMode.NORMAL, handler)` → `tiling.tile(focusWindow, side)`; the same side again restores
  the floating frame. Also `'unmaximize'` (Super+Down): on an Andromeda half or quarter it restores
  the floating frame, otherwise it calls stock. Handlers fall back to stock once the feature is off
  (pattern `features/quickSwitch.js:109`); disable() restores the default handlers with
  `Meta.keybindings_set_custom_handler(name, null)`.
- **Window menu**: `features/windowMenu.js` `_tile()` stops synthesizing the stock shortcut and calls
  `tiling.tile()`. Its checkmark uses `tiling.getTile(window)` instead of `windowMenuTileSide`
  (which needs `verticallyMaximized`, so geometric halves get no checkmark today).
- **Drag to a side edge**: a stock half preview (`_stockPreview`) becomes an Andromeda zone, so the
  drop goes through `_drop` → `_applyTile` as quarters do.
- Accepted cost: clients lose the xdg "tiled" state (they keep their rounded corners and shadows),
  as picker halves and quarters already do.

## 2. Tile state, split ratio and the gap
- `state.tile` gains `split`: the bar's center as a fraction of the work-area width, default 0.5. A
  pair shares one value. It is saved with the rest of the tile in `windowTiles`, so it survives
  lock/unlock.
- `tileRect(area, side, {split = 0.5, gap = 0} = {})` in `lib/windowResize.js`: the inset applies to
  `left`/`right` only. Bar center `cx = area.x + Math.round(area.width * split)`, but at 0.5 keep
  `area.x + Math.floor(area.width / 2)` (today's odd-pixel rule). Left = `[area.x, cx - gap/2)`,
  right = `[cx + gap/2, area right)`. With the default `gap` 0, quarters, top/bottom and
  `tools/window-tiling-test.js` stay as they are.
- `gap` is `10 * scale_factor` while the divider key is on, else 0. **A single half is always
  inset by 5 px** (half the gap), so a client never reflows when a partner appears or leaves.
- A window tiled beside a partner with a non-0.5 split takes the partner's split (the remaining
  space). Partner = the topmost complementary half on the same monitor and active desk.
- `getTile()` returns `state.tile.side` while the frame matches `state.tile.rect` (±1), as
  `getQuarter` does; keep the exact-half fallback after it.
- Every divider commit sets `state.changing`, calls `state.remember(newRect, side, monitor,
  state.tile.floating)` (keeping the original floating frame), then moves. Otherwise `_syncWindow`
  drops the tile, or `remember()` overwrites `floating`. Dragging a window out of a half restores its
  floating frame at any split.
- Update every `tileRect` call to pass the partner's split and the gap: `windowTiling.js` drop and
  apply paths, the stock preview rect and the layout picker preview. `lib/deskLauncher.js` records
  store only `left`/`right`: add an optional `split` so restored pairs keep their ratio.

## 3. When a pair exists
- Pair = the topmost left half and the topmost right half on one monitor and the active desk, both
  showing (not minimized), with the same split, no other window stacked between them that overlaps
  both, and the monitor not in fullscreen. One divider per monitor. **No divider for quarters or
  top/bottom tiles** in this spec.
- One coalesced `Meta.LaterType.BEFORE_REDRAW` sync, queued from: `global.display` `restacked`,
  `in-fullscreen-changed`, `workareas-changed`; `Main.layoutManager` `monitors-changed`;
  `global.workspace_manager` `active-workspace-changed`; per window `notify::minimized`,
  `workspace-changed`, `unmanaged`; and `_syncWindow` and every place that sets `state.tile = null`
  (e.g. `windowTiling.js:319`).
- On a work-area change, re-apply both rects from their `split`. Quarters follow too, and spec 12 Rev 77 covers slow apps and minimum sizes.
- A client-started resize of either window already clears its tile (`windowTiling.js` ~237-245), so
  the pair breaks and the divider hides; that is the fallback.

## 4. Divider actor
- `lib/splitDivider.js`: `SplitDivider` (`GObject.registerClass`, plain `St.Widget` root with a
  custom allocate; no BoxLayout). Children: bar, two corner caps, handle pill, handle hit area, two
  veils. One instance per paired monitor, created and destroyed by the sync.
- **Stacking**: a child of `global.window_group`, placed directly above the higher pair member's
  window actor (the members' own popups stay above it). On `restacked`, re-place it only when its
  previous sibling changed (pattern `lib/sessionExit.js:100-110`); hide it if that window actor isn't
  parented to `window_group`. Check that `features/desksAnimation.js` desk-switch clones still cover
  it the way they cover windows (they sit above `window_group`).
- **Overview and lock**: hidden for free (`window_group` is hidden there). Opacity 0 on
  `Main.overview` `showing`; ease to 255 over 900 ms on `hidden`. Pair formed: fade in 300 ms.
  Pair broken: hide at once.
- **Input**: the root is reactive across the bar plus **2 px** over each window edge, with the
  default cursor, and swallows presses there: that disables inner-edge resizing as on Googlebook.
  The handle hit area (48 × 80, centered) has `Clutter.CursorType.COL_RESIZE` (precedent
  `features/screenCapture.js:1181`). `queue_relayout()` on the root whenever it shows, hides or moves
  (AGENTS.md sprite re-pick rule). Use `track_hover`/`hover` for the handle's hover, not `has-pointer`.
- **Drag**: press in the hit area → `global.stage.grab(root)`, handle eases to 20 px tall. Each motion
  stores the pointer x and queues one BEFORE_REDRAW later that clamps to both minimum widths and
  moves the bar and the two veils. No client configures during the drag, no polling, nothing from
  allocation. Escape cancels (bar and veils return, nothing moves). Release: `_resize.move(window,
  rect)` for both windows with no `source`; keep the veils until both resolve (its 1 s timeout), then
  fade them out over 150 ms and re-read the frames. If a client refused its width, retry once with
  the width it took; if it still differs, break the pair.
- **Minimum width**: `window.get_min_size()` converted with `client_rect_to_frame_rect`, with a floor
  of **360 px logical** when the client gives none or less.
- **Veils**: children of the root covering each window's new rect, solid `surfaceContainer` fill,
  the app's icon (64 px logical, `Shell.WindowTracker` app icon) centered, no shadow. They also hide
  the unfocused look clients get while the stage grab is active.

## 5. Look
- Bar color: `outlineVariant` token from `features/dynamicColor.js` (new rule for
  `.andromeda-split-divider`), with a static fallback in `stylesheet.css` under the light/dark
  selectors the layout picker uses. Handle: #000000 in light, #ffffff in dark, at 0.9 opacity, from
  the same rule set, so bar and handle can't disagree.
- Pill radius = half its width. Animate the handle's `height` (its allocation from the root's
  allocate, driven by a transition value), never `scale_y`.
- Corner caps: two `St.DrawingArea` strips, `gap + 2 × (15 + 1)` wide and 15 tall (Rev 6), at the top and bottom
  of the bar, painted in the bar color minus two quarter circles of radius 15 (Rev 6; as
  `features/screenCorners.js:24-34`), above the windows. No `box-shadow` anywhere (AGENTS.md).
- Paint the bar **1 px over each window edge** so rounding at 1.667 can't open a wallpaper seam.

## 6. Display scale
- JS sizes × `St.ThemeContext.get_for_stage(global.stage).scale_factor`: gap 10, inset 5, cap radius
  15 (Rev 6), handle 4 × 40 / 60 / 20, hit area 48 × 80, the 2 px edge overlap, the 1 px bar overlap, veil
  icon 64.
- Work-area and frame values are already logical: never multiply them, never use the fractional
  monitor scale. Round every position and size to whole px.
- CSS holds colors, the veil fill and nothing with text, so Large Text changes nothing here.

## 7. Setting
`window-tiling-divider` (b, default **true**), summary "Gap and resize handle between side-by-side
windows". No prefs row: list it under "Simpler preferences" in `docs/specs/README.md`. Off = no gap
(`gap` 0), no divider, and the section 1 entry points back to stock. Changing it re-applies existing halves.

## 8. enable()/disable()
- The feature lives in `features/windowTiling.js` (or a `features/splitDivider.js` it owns) and runs in
  `user` mode only.
- disable(): destroy every divider, release a running grab without moving windows, remove the later,
  disconnect every signal, restore the three keybinding handlers and the window menu path. Leave
  windows where they are (an inset half stays inset; that is fine).

## 9. Tests
- `tools/window-tiling-test.js`: `tileRect` with split 0.5/0.3/0.7 and gap 0/10/20 (odd widths, both
  sides, quarters unchanged); partner split inheritance; `getTile` at a non-0.5 split; `remember`
  keeps the floating frame across a divider commit; minimum-width clamp (both sides, 360 floor).
- Targeted probe `PROBE_MODE=split-divider` (scale 1, `PROBE_SCALE=1.6666667 MONITOR=2560x1600`, and
  2): two windows tiled left and right via the keybinding handler → divider exists, bar width 10 ×
  scale, windows inset; virtual-pointer drag of the handle 200 px right → both frames match the new
  split, gap still 10, no wallpaper seam column; minimize one → divider gone; restore → back; overview
  show/hide → hidden then shown; Super+Down on a half → floating frame. No JS ERROR or CRITICAL.
  `PROBE_MODE=shots`: `split-divider.png`, `split-divider-drag.png` (veils showing).

## *Rev 1* Double-click the bar to swap the windows (user request 2026-11-19)
User, trying spec 73 in a nested shell: "allow double clicking the middle bar to switch the window to the
other side". Googlebook has no such gesture; ChromeOS's split view divider swaps its two windows on a
double tap, and each window keeps its size. Do the same.

- **Gesture**: two primary-button presses on the divider's reactive area (bar, handle hit area, the 2 px
  edge overlap) within `double_click_time` and `double_click_distance` from
  `global.stage.get_context().get_settings()` (never `Clutter.Settings.get_default()`, AGENTS.md). Detect
  it ourselves from press times and coords; don't rely on an event click count.
- The first press on the handle still starts a drag as now. A press/release without real movement commits
  nothing (the existing < 3 px no-op). If the second press of a double-click lands while that first
  "drag" changed nothing, it swaps instead of starting a new drag. A press after a drag that did move the
  split is never the second half of a double-click.
- **Swap**: the left window becomes the right half and the right window the left half. Each keeps its
  width: `split' = 1 - split`, i.e. bar center `area.x + area.width - (center - area.x)`, through the same
  `tileRect(area, side, {split, gap})` and the same rounding (at 0.5 it stays 0.5 and the odd-pixel rule
  holds). Clamp with `clampSplitCenter` against the swapped minimum widths; if it can't fit, do nothing.
  Both `state.tile` get the new side and split via `state.remember(...)`, keeping each window's original
  `floating` frame. Stacking and focus don't change.
- **Motion**: both windows move with the existing half-tile animation (spec 11 Rev 3
  `ToggleResizeDesktopTaskTransitionHandler`, 300 ms), passing each window's current frame as the source,
  so they slide past each other. The divider fades out over 100 ms at the start, takes no input while the
  swap runs (Rev 10: it swallows input, it does not let it through), and fades back in over 300 ms at the mirrored position
  when both resolve. No veils.
- **Refusal**: reuse the commit path's retry: if a client keeps a different width, retry once at its
  actual inner edge; if that fails, break the pair as a failed commit does.
- Not on a single half, quarters, in the overview, or while a drag or commit runs.

### Tests
- `tools/window-tiling-test.js`: swap math at split 0.5 / 0.3 / 0.7 with odd and even widths (each window
  keeps its width ±1, gap stays `10 * scale`), floating frames kept, `getTile` reports the new sides,
  minimum-width refusal does nothing; double-click detection: inside time and distance swaps, outside
  either doesn't, drag-then-click doesn't, single click doesn't.
- Probe `PROBE_MODE=split-divider` (scales 1, 1.6666667 with `MONITOR=2560x1600`, 2): after the drag step,
  double-click the bar center with the virtual pointer → the windows traded sides, widths kept (±1), the
  divider is back at the mirrored center with opacity 255, no JS ERROR or CRITICAL.

## *Rev 2* A toggle for the resize placeholder (user request 2026-11-19)
User: "Allow via toggle to enable or disable splash screen when resizing split windows". The "splash screen"
is the resize veil (app icon on a solid fill) that covers both windows while the divider is dragged (§4).

- **Key**: `window-tiling-divider-veil` (b, default **false** (user 2026-11-19: live resize by default)), summary "Cover side-by-side windows with their
  app icon while the divider is dragged". Keep `metadata.json`/schema in sync; check with
  `glib-compile-schemas --strict --dry-run schemas/`.
- **Prefs row**: Appearance > Desktop layout, right after "Layout picker": `_switch(settings,
  'window-tiling-divider-veil', 'Resize placeholder', 'Show app icons over side-by-side windows while you drag
  the divider between them')`. Add it to the prefs search entries the way the Layout picker row is.
- **On**: today's veil-and-commit behavior, unchanged.
- **Off (default): live resize.** No veils. During the drag the bar follows the pointer as now (same BEFORE_REDRAW later,
  same minimum-width clamp), and both windows are resized to the bar's current position:
  - at most one outstanding request per window: after `_resize.move()`/`move_resize_frame` for a window, don't
    send it another size until its frame has changed to the requested one (`size-changed`/frame check in the
    later) or 50 ms have passed; then send the latest bar position. No polling: re-check only from the
    motion later or one 50 ms GLib timeout per window, removed on release/cancel/destroy;
  - both windows get the same bar position in the same later, so the gap stays `10 * scale` whenever both have
    caught up;
  - release: commit the final split through the existing `_commitSplit` path (refusal retry included), so tile
    state, `remember()` and floating frames are handled exactly as with veils;
  - Escape: put both windows back to the split at drag start (one move each, through the same path).
- Changing the key mid-drag takes effect at the next drag.
- **Tests**: `tools/window-tiling-test.js`: with the key off no veil actors are created; one outstanding request
  per window (a second motion before the ack sends nothing, the 50 ms timeout releases it, the latest position
  wins); release commits once; Escape restores the start split; sources removed on destroy/disable. Probe
  `PROBE_MODE=split-divider`: a drag with the key off at scale 1 and 1.6666667 → frames follow during the drag
  (sampled mid-drag), end at the committed split, no JS ERROR or CRITICAL.

## *Rev 4* Automatic resize placeholder (user request 2026-11-20)
User: live resize is useful, the placeholder is there for machines and apps that can't keep up; how do we
pick the default? Decision: no hardware or VM detection (the cost is the apps' relayout, not the machine).
The setting gets three states and the default, Automatic, resizes live and shows the placeholder only when
(a) the Shell has animations off, or (b) a window measurably fails to follow the drag.
(The 15 px corner caps and the bar fillets are Rev 6 and Rev 7; this revision doesn't touch them.)

- **Key**: replace `window-tiling-divider-veil` (b) with `window-tiling-divider-placeholder` (s, choices
  `auto` / `always` / `never`, default **`auto`**), summary "When to cover side-by-side windows with their app
  icon while the divider is dragged". Remove the boolean key everywhere (schema, feature, prefs, settings index,
  tests, probe); no migration: it shipped on 2026-11-19 with default false. Check with
  `glib-compile-schemas --strict --dry-run schemas/`.
- **Prefs row** (same place, Appearance > Desktop layout after "Layout picker"): `_choice(settings,
  'window-tiling-divider-placeholder', 'Resize placeholder', 'Show app icons over side-by-side windows while
  you drag the divider between them', [['auto', 'Automatic'], ['always', 'Always'], ['never', 'Never']])`.
  `lib/settingsIndex.js`: the `resize-placeholder` entry becomes `kind: 'choice'` with the same choices.
- **Divider option**: `useVeil` becomes `placeholderMode: () => string`, read once at drag start (changing the
  key mid-drag takes effect at the next drag, as in Rev 2).
- **`always`**: Rev 2 "On", unchanged. **`never`**: Rev 2 "Off (live resize)", unchanged, never falls back.
- **`auto`**:
  - `animationsEnabled()` false at drag start (stock Shell turns animations off under software rendering,
    for remote sessions that ask for it and under VNC; it also covers Reduce Motion) → the drag is a
    placeholder drag from the start, exactly as `always`.
  - Otherwise the drag starts live, exactly as `never`, and each window's requests are judged:
    - when a live request is sent, remember the window's frame rect at that moment. The request is **judged**
      only if its target width differs from that frame's width by at least `16 * scale` px (so slow drags and
      clients with resize increments are never judged);
    - a judged request is **late** when its 50 ms timeout fires and the frame rect still equals the remembered
      one (`matches(..., 0)`); it is **on time** when the frame reached the target before the timeout, or the
      timeout fires and the frame has changed at all. One result per judged request, kept per window for the
      last 5 judged requests (`LIVE_LATE_WINDOW = 5`);
    - *(2026-11-20, found by the scale-2 probe)* a request is **not judged at all** when the Shell itself stalled:
      if its timeout callback runs more than 30 ms after it was due (more than 80 ms after the request was sent,
      `GLib.get_monotonic_time()`; `LIVE_STALL_SLACK = 30`), record nothing for it. A long Shell frame delays
      the timeout and the client's commit alike, and the timeout is dispatched before the pending Wayland
      requests are read, so the frame still looks unchanged although the client answered in time;
    - when a window has 3 late results among its last 5 (`LIVE_LATE_LIMIT = 3`), the drag **falls back to the
      placeholder** for both windows (below). Evaluate in the existing timeout callback / motion later only:
      no new source, timer or poll.
  - **Fallback** (at most once per drag; the next drag starts live again, nothing is remembered):
    - stop the live drag: disconnect the windows' `size-changed`/`position-changed`, remove both timeouts,
      send no further requests until release. Remember that live requests were sent, so `_finishDrag` still
      passes `live = true` to `_commit` (final bounds are sent even if the pointer returns to the start);
    - create both veils as `always` does, at opacity 0, positioned for the current drag split, and ease them to
      255 in 150 ms `EASE_OUT_CUBIC` (0 ms if animations went off meanwhile). The grab, cursor, bar position and
      handle state don't change; from here the drag behaves as a placeholder drag (veils follow the bar);
    - both sides are covered, not only the late one: a stalled window keeps its old, wider frame, and when it
      is stacked above its partner that frame would show past the bar over the live window;
    - release: the existing `_finishDrag` path (commit, then the 150 ms veil fade-out); Escape: the existing
      cancel path, restoring the split at drag start.
- **Tests**: `tools/window-tiling-test.js` (the fixture takes the string mode instead of the veil boolean):
  `always` and `never` keep the Rev 2 assertions, and `never` creates no veil however many requests are late;
  `auto` with animations on starts with no veil actors; three late judged requests → two veils, eased to
  opacity 255, no window handlers or timeouts left, later motion moves no window, release commits once with
  `live` true, Escape restores the start split; late/on-time/late/on-time/late falls back, late/late then
  three on-time then late doesn't; a frame change that isn't the target counts as on time; requests under
  `16 * scale` px aren't judged; `auto` with `enable_animations` false or Reduce Motion creates the veils at
  drag start; a second drag after a fallback starts live; sources removed on destroy/disable mid-fallback.
  Probe `PROBE_MODE=split-divider`: use the string key (saved/restored with the others); add
  `tools/probe/slow-resize-window.js`, a GTK4 window that blocks its main loop for 200 ms whenever its size
  changes. In `auto`, where `St.Settings.get().enable_animations` is true: two normal windows dragged 300 px
  in steps over 600 ms never get veils and follow the bar; the slow window paired with a normal one gets both
  veils (opacity 255) during the same drag, and after release both frames match the committed split with the
  `10 * scale` gap and no veil is left. Where animations are off (software-rendered probe): `auto` shows the
  veils from the drag start. Report which branch ran. Scale 1 and 1.6666667, no JS ERROR or CRITICAL.

## *Rev 5* The divider travels with its desk during a desk switch (user request 2026-11-20)
User: "it just vanishes during the animation until it fully switches". Googlebook hides both
dividers at the start of a desk switch and fades them in over 300 ms after it ends. Its windows
fade while the desks slide a quarter of the screen, making the gap hard to see.
Our switch slides both desks fully opaque for 600 ms
(`features/desksAnimation.js`, stock `MonitorGroup`/`WorkspaceGroup` clones above `window_group`), which shows
an empty gap with no corner caps. User chose (2026-11-20): draw a copy of the divider into each sliding desk.

- **Hook** (no patched method): `Main.uiGroup` `child-added`, for stock `MonitorGroup` children, as
  `features/statusBarFeature.js` does (`_coverWorkspaceSwitch`). This covers keyboard switches, touchpad
  swipes and `features/workspaceWall.js`, which all go through `_prepareWorkspaceSwitch`. Track the live
  monitor groups and drop each on its `destroy`. Only while `dividerEnabled`.
- **Which desks get a copy**: for each of the group's `_workspaceGroups` that has a workspace (not the sticky
  group), pick the pair with the same rules as `_syncDividers`, applied to that workspace and to the windows
  that have a clone in that group (`_windowRecords`, in stacking order): topmost left half and topmost right
  half whose frames match their tile rects (1 px), equal `split`, not `blocked` by a window between them that
  overlaps both halves. Factor the pair selection out of `_syncDividers` so both use one function; the
  `monitor.inFullscreen` test stays for the real divider only. A window that travels in the sticky group
  (`movingWindow`, on all workspaces) has no clone in the desk's group, so it can't form a pair there.
- **The copy** is a `SplitDivider` built with a new `passive: true` option, not a second widget: same bar,
  caps and pill at rest (40 dp), so the looks can't drift. Don't move or rewrite the cap code (Rev 6 changes
  its radius). Passive means: not reactive (the actor and its hit region), no cursor, no hover,
  press, drag, double-click or veil handling, no callbacks required, no window signals; shown at once at
  opacity 255 with no fade.
  - Parent: the `WorkspaceGroup`, directly above the clone of the pair's higher window (the stacking the real
    divider has above the real window).
  - Geometry: `place()` with the pair's work area translated by the monitor origin (`area.x - monitor.x`,
    `area.y - monitor.y`) and the pair's `split`: clones sit at `windowActor.x - monitor.x`, so the bar lands
    in the gap at every scale. Whole px as today.
- **Keeping it right during the switch**: on the feature's existing queued sync (it already runs on
  `restacked`, `notify::minimized`, `workspace-changed`, `unmanaged`), re-evaluate every live group: same pair
  → re-place the copy above the higher clone (stock `_syncStacking` re-sorts clones on `restacked`, after
  which the copy has drifted) and re-`place()` it; different or no pair → destroy the copy and create a new
  one if there is a pair. No new signal on stock clones, no polling.
- **Handoff to the real divider**: the real divider is unchanged while the groups cover it. So the bar doesn't
  blink when the groups are destroyed, a real divider created for a pair that had a copy in the switch that
  just ran appears at full opacity with no 300 ms fade (`setOverview(visible, 0)`); remember the copied pairs
  per monitor for that until the first sync that runs with no switch group left (a divider removed and
  recreated while the groups still cover it must not use the entry up), and forget them then or when the next
  switch starts. Dividers created at any
  other time keep the 300 ms fade.
- **Teardown**: copies are destroyed with their `WorkspaceGroup` by stock code: remove each from the
  feature's set in its `destroy` handler and never call into it afterwards. `disable()` (and the divider key
  going off) destroys any live copies, clears the remembered pairs and disconnects `Main.uiGroup`.
- **Display scale**: nothing new is sized in JS beyond `place()`; check 1, 1.6666667 and 2.
- **Tests**: `tools/window-tiling-test.js`: a monitor group with two desks, a pair on each → one passive copy
  per desk group, above the higher member's clone, at the pair's bar position relative to the monitor
  (non-zero monitor origin included), not reactive; a desk without a pair, a pair with different splits, a
  blocked pair and the sticky group get none; after a simulated stock re-sort the copy is back above the
  higher clone; a member's clone destroyed → the copy goes; group destroyed → the feature holds no copy and
  doesn't touch it; a real divider created right after for the copied pair has opacity 255 and no opacity
  transition, a later one fades; passive dividers ignore press/motion/hover events; disable with live copies.
  Probe `PROBE_MODE=split-divider`: pairs on desk 1 and desk 2; call
  `Main.wm._workspaceAnimation._prepareWorkspaceSwitch()` directly (independent of whether animations are
  on), check one copy per desk group whose bar x is within 1 px of the gap between that desk's two clones,
  stacked directly above the higher clone and not reactive; `_finishWorkspaceSwitch(data)` → no copies left,
  the real divider is mapped at opacity 255 without an opacity transition. Then one real switch to desk 2 and
  back (keyboard path) ending with the real divider for each desk. Scale 1 and 1.6666667, no JS ERROR or
  CRITICAL. If the probe has a screenshot helper usable in this mode, save one with the groups at half
  progress as `split-divider-switch.png`.

## *Rev 6 (2026-11-20)* Corner caps match Adwaita's window radius (user report)
"The rounded corners of these windows don't look good; adjust the split divider so it fits the Adwaita roundness
better." Two causes in `lib/splitDivider.js` `_paintCap`/`vfunc_allocate`:
1. **Radius.** The caps are cut with Googlebook's 16 px freeform radius. libadwaita 1.10 (the installed one) draws
   `window.csd` with `--window-radius: 15px`, so a thin crescent of wallpaper and window shadow shows between the window's
   curve and the cap's. Use **15** (logical px × `scale_factor`), and name it as Adwaita's radius in the code.
2. **Kink.** The bar paints **1 px over each window edge** (section 5), so the visible straight edge is 1 px inside the
   frame. However, the cap's quarter circle is centered on the frame corner, so its curve ends 1 px outside that edge, with a step where
   they meet. Center each quarter circle **overlap + radius** in from the bar edge instead: for the left window,
   center x = barLeft − 1 − 15 and y = 15 at the top (height − 15 at the bottom). Mirror it for the right window. The cut circle then lies
   inside the window's own 15 px curve, which the cap covers, and the visible corner is one smooth 15 px arc tangent to
   the bar's overlap edge. Cap strips become `gap + 2 × (radius + overlap)` wide and `radius` tall, and stay above the windows.
- Every value is scaled by `scale_factor` and rounded. The arcs are drawn at the cap's surface resolution, as now. This keeps scale 1, 1.667 and 2.
- Accepted: GTK3 (adw-gtk3), Chrome and other non-libadwaita windows use other radii. They're matched as closely as one
  radius allows; no per-window detection.
- Section 4's "16" and section 6's "cap radius 16" now read **15** (Adwaita, not Googlebook's 16).

## *Rev 7 (2026-11-20)* Bar fillets at a snapped window's outer corners (user decision)
User: "there are also exposed pixels when snapping windows to the left or right (same with the bottom taskbar)."
The window's outer corners next to the top bar and taskbar show wallpaper. Squaring them isn't possible: the client draws its own
radius and only drops it for xdg `tiled-*` states, which only Mutter's native tiling sends (no gap, see section 1).
Googlebook keeps its halves rounded (`DefaultWindowDecoration.getCornerRadiusId`: 0 only when the bounds equal the
stable bounds), and its taskbar once had 16 dp concave corners. That was spec 10 Rev 3, removed in Rev 5 by user decision. The user chose
**fillets only while a window is snapped**, so the bars look unchanged the rest of the time.
- **When:** for each window that Andromeda tiles (`state.tile`: left/right halves, quarters, and top/bottom halves), every frame corner that
  lands exactly on a work-area corner which borders a bar gets one fillet. Top corners border the top bar. Bottom corners border the taskbar,
  but only while the taskbar reserves a strut ("Always show Taskbar" on). With an autohiding taskbar, or none on that monitor, the bottom
  corner sits on the screen edge, so draw nothing there (accepted). Only the work-area outer edges count: the divider side already has caps,
  and a lone half's divider side is inset by 5 px.
- **Shape:** a 15 × 15 square (`ADWAITA_WINDOW_RADIUS` from Rev 6, × `scale_factor`) in the frame's corner, minus a circle of radius 15 centered
  15 px in from both of the window's edges. That makes it a concave piece that fills exactly the gap between the window's 15 px curve and
  the square corner. It also extends **1 px into the bar** (over the bar's edge) so no seam opens at 1.667. Same CLEAR-arc drawing as the divider caps, rounded to whole px.
- **Color:** the color and opacity the adjacent bar actually paints: the top bar's background for top corners, the taskbar's background for
  bottom corners. Read them from those actors' theme nodes or their existing background color source at paint time, and repaint on their
  `style-changed` (light/dark, dynamic color). If a bar is translucent, the fillet uses the same alpha over the same wallpaper, so it reads as part of the bar.
- **Stacking:** each fillet sits directly above its own window's actor in `global.window_group`, not above all windows, so a floating window over
  that corner covers it. Re-stack on `global.display` `restacked` (AGENTS.md: Mutter's stack sync lowers window actors below plain children).
  No input: `reactive: false`, and keep it out of picks (`Shell.util_set_hidden_from_pick` or a non-reactive actor). It never intercepts the
  window's resize edges.
- **Visibility:** shown only while the window is tiled, mapped, not minimized, on the active workspace, and not fullscreen or maximized. Hide
  during the overview and window drags, the same way the divider does. Fade in **300 ms** with the divider's timing (EASE_OUT_CUBIC). Hide
  immediately when the tile breaks or the window moves off its tile rect. Follow moves and resizes from `position-changed`/`size-changed`
  through one deferred later, never from allocation.
- Off with the `window-tiling-divider` key, like the rest of this spec. `disable()` destroys every fillet, signal and later.
- Probe (PROBE_MODE=split-divider): with a left/right pair at scale 1, 1.6666667 and 2, top fillets exist at the two outer top corners, are
  15·sf × 15·sf, are stacked directly above their window and fill the top bar's color. Bottom fillets exist only while the taskbar reserves a strut. A floating window
  over the corner hides the fillet. Unsnapping removes the fillets.
- *Rev 7 fix (2026-11-20, user report "when dragging, the corners lose their roundness")*: the divider-drag **veils** are
  plain rectangles, so they square off both windows' outer corners for the whole drag. Googlebook's `ResizeVeil` surface is
  a child of the task surface, so it inherits the task's rounded corners. Give each veil **border-radius 15 px** (the same
  `ADWAITA_WINDOW_RADIUS`, CSS so St scales it) on all four corners. On the divider side, the caps still paint above the veils and
  keep the corner tangent to the bar overlap. The outer corners' **fillets stay visible during a divider drag**, because those
  corners don't move. Only a window drag (grab-op on a tiled window) or the overview hides them. The veils stay below the caps and bar, and above the fillets.
  Probe: during a divider drag, the veil actors have 15·sf corner radius and the outer fillets are visible.

## *Rev 8 (2026-11-20)* Fillets travel with their desk during a desk switch (user request)
After Rev 5, the divider has copies in the sliding desk groups, but the Rev 7 fillets live in `global.window_group`. That
group isn't in the stock switch clones, so for the 600 ms slide the snapped windows' outer corners show wallpaper again. User
asked to fix that. Do it the way Rev 5 does it for the divider, in the same hook (`features/windowTiling.js` `_syncDividerCopies`,
`_dividerCopies`, re-evaluated from `_queueDividers`' later while `_switchGroups` is non-empty).
- **Which windows:** in each desk's `WorkspaceGroup` (not the sticky group), every window clone (`_windowRecords`) whose window is
  Andromeda-tiled. Use the same tile state and outer-corner rules as Rev 7: work-area corners next to the top bar, and the bottom
  only while the taskbar reserves a strut. Rev 7's "hidden on other workspaces" applies to the real fillets only. A copy is for
  the desk that's sliding, so windows on the hidden desk count, even though they're unmapped. Factor the corner selection out of
  the real fillet sync so both use one function.
- **The copy:** a passive `WindowFillets` (or the same paint function), built with the same geometry and bar colors, read at
  paint time as now. Not reactive, hidden from pick, shown at once at opacity 255 with no fade. Parent: the `WorkspaceGroup`,
  stacked directly above that window's clone, the way the real fillets sit above the real window actor. Position the copies
  relative to the monitor origin like Rev 5's divider copies (`clone.x` is `windowActor.x − monitor.x`). Whole px.
- **Stacking with the divider copy:** a window that has fillet copies and is the pair's higher member gets its fillet copy directly
  above its clone, and the divider copy above that. That's the same order as the real actors (`this._fillets.get(above) ?? actor`).
- **Keeping it right:** on the same queued re-evaluation as Rev 5, re-stack and re-place the copies, and add or remove them when the
  tile state changes. No new signals on stock clones, no polling.
- **Handoff:** when the groups are destroyed, the real fillets of the newly shown desk appear at full opacity with no 300 ms fade,
  using the same remembered-switch entry as Rev 5's divider handoff. Fillets created at any other time keep the fade.
- **Teardown:** copies die with their `WorkspaceGroup` (stock destroys it). Drop them from the feature's set on `destroy` and never
  touch them afterwards. `disable()` and the divider key turning off destroy any live copies.
- Tests: `tools/window-tiling-test.js`: two desks with tiled windows give fillet copies per desk group above each tiled clone, at
  monitor-relative positions (non-zero monitor origin included), not reactive. There's no bottom copy with an autohiding taskbar,
  no copy in the sticky group, and the copy is re-stacked after a stock re-sort. A destroyed group leaves nothing held. Real fillets
  right after the switch have opacity 255 and no transition.
  Probe `PROBE_MODE=split-divider`: extend the Rev 5 switch steps. During `_prepareWorkspaceSwitch()`, each desk group has the
  outer-corner fillet copies of its pair, directly above their clones and below the divider copy. After
  `_finishWorkspaceSwitch`, the real fillets are visible at 255. Scale 1 and 1.6666667, no JS ERROR or CRITICAL.

## *Rev 9 (2026-11-29)* Split view janks: swap drift, drop latency, overview order (user report)
User, on the desktop (AW2725Q at fractional 1.5, mouse, Ptyxis + Brave, default settings): "When double clicking on the
handle, the split bar moves ... (it should stay in the middle). Also, when one window is snapped to the right, dragging
another window to the left causes a 0.5sec delay before it snaps to the left and the split view bar shows up. Also, when
entering overview mode ... if terminal is opened before brave, it gets put to the top left in overview even though it was
snapped to the right." Follow-ups: the swap did happen and the bar ended "a few pixels" off-center; the terminal had been
dragged to the right edge (Snap Assist opened, dismissed). The user was asleep for the design; fable-solver decided it.

Measured with a headless probe at 1.5 (real Brave + Ptyxis, plus `tools/probe/slow-resize-window.js`): the drop requests
the tile 18 ms after release, but nothing visible happens until the client's first resized frame (60 ms fast client,
260 ms at 200 ms per resize, 657 ms at 600 ms); the divider maps at that same moment. The overview shows windows in
creation order. The swap math is exact at 0.5 (checked over 1600 width/gap cases), so the drift needs a split already
off 0.5: a click that wobbles 3 px or more while held commits a nudged split, and the next swap mirrors it (twice the offset).

### Part A: swap and near-middle detent
Let `mid = area.x + Math.floor(area.width / 2)` (the 0.5 center, odd-pixel rule) and `detent = 8 * scale_factor`.
- **Detent while dragging**: in `SplitDivider._dragTo`, after the clamp, `|center - mid| <= detent` → `center = mid`.
  The 3 px "moved" threshold stays as it is elsewhere.
- **Canonical split**: `splitAtCenter(area, center)` in `lib/splitDivider.js` returns exactly 0.5 when `center === mid`, else
  `(center - area.x) / area.width`. Use it everywhere a split is derived from a center: the drag (`_dragTo`), the swap's
  clamped center and the commit retry in `features/windowTiling.js` (`_changeSplit`, `_moveSplit`).
- **Swap re-centers**: in `_changeSplit` swap, replace the `currentSplit === 0.5` test with `|currentCenter - mid| <= detent`
  → `mirrored = mid`, `split = 0.5`. Exception to Rev 1: within the detent the pair is equalized instead of each window
  keeping its width. Outside it the exact mirror stays. The swap reads tile state, never frames, so repeated swaps alternate
  between exactly two centers.

### Part B: a desktop tile moves at once; the divider shows when both tiles are requested
- **Snapshot motion for plain desktop tiles**: in `_applyTile`, when the zone has no `preview`, `snap`, `paired` or
  `pendingGeometry`, isn't `'full'`, and has a `source`: compute `geometry` first; finish any native effect
  (`Main.wm._sizeChangeWindowDone`); take `from = window.get_frame_rect()`; `preview = this._resize.prepare(window, rect,
  from, zone.monitor)` **before** `unmaximize()` (`_canCapture` consumes `skipNextEffect`); set `state.previewTile` as the
  snap branch does; then `unmaximize(window, preview, rect)` and `move(window, rect, null, tolerance, preview, hold)`.
  Covers edge drops, picker halves, quarters and keyboard/menu tiles. Swap (`paired`) and untile keep the stock path.
  Motion is the existing preview path's (250 ms EASE_OUT_QUAD from the second frame, 100 ms fade once motion is done and the
  client has acked). Keep `lib/windowResize.js`'s animation machinery; no new animation system.
- **Divider early**: `_selectDividerPair` also accepts a member whose `getPendingTileRect(window)` equals its `tile.rect`.
  Call `_queueDividers()` right after `remember()` and `setPendingTile()` in `_applyTile`. The 300 ms fade runs alongside
  the motion. While either member is pending the divider takes no input: `SplitDivider.setPending(bool)`, checked in
  `vfunc_pick` like `_swapping`, `queue_relayout()` on change; the sync clears it once both frames match. Fillets stay
  frame-gated.
- **1 s timeout** (`windowResize.js` `move`): keep the constant. On expiry with a snapshot, call `_fadePreview` instead of
  `finish()`, so nothing pops. Don't drop the tile on expiry: if the frame still equals the pre-request frame, set
  `state.tile.awaiting = thatFrame`. `_syncHalves` and the quarter branch of `_syncWindow` skip the "frame mismatch →
  `tile = null`" rule while `awaiting` is set. In `_syncWindow`, a frame that matches the tile clears `awaiting` (late ack
  adopted; the divider appears through the normal sync). Each differing frame restarts a 3 s wait. If no match arrives
  before it expires, drop the tile and save the current frame as floating. Until then, preserve the pre-tile floating frame.
- **Refused sizes**: outcome unchanged (the plain path clears the tile at the next sync; Snap Assist keeps
  `configuredFrame`). Such a client shows the stand-in for up to 1 s.

### Part C: overview order follows the tiles
- `orderTiledWindows(items)` in `lib/deskLayout.js` (pure): start from GNOME's order (anchor already removed). Of the windows
  on that monitor and desk that aren't minimized and whose `tiling.getTile()` is a half or quarter, if there are two or more,
  sort them by frame `y`, then `x` (ties keep GNOME's order) and place them as one contiguous run at the position of the
  earliest member. Floating and minimized windows keep GNOME's relative order. Apply it to the local `windows` array in the
  `_createBestLayout` patch (`features/desksWindows.js`); never mutate `_sortedWindows`.
- `fitWindowRectsInBounds` gains a `keepWithNext` option (per-index flags): in `fit()`, start a new row before a run member
  when it and the next one don't both fit in the current non-empty row. Note it in the file header as a deviation from the
  Chromium port.
- The Snap Assist half overview uses the same helper with no special case. The keyboard focus chain needs no change: stock
  `getFocusChain()` returns slots in slot order and `_halfFocusChain` filters it.

### Tests
- `tools/window-tiling-test.js` (A, B): release at mid ± 8 gives split exactly 0.5 and center mid, ± 9 doesn't (even and odd
  widths); swap at mid ± d (d ≤ 8) gives 0.5 with both rects `tileRect(0.5)`, ± 9 gives the exact mirror; ten swaps alternate
  between two centers; press, 5 px wobble, release, press on a centered handle swaps and stays at 0.5; a retry landing on mid
  at an odd width yields 0.5. A plain half drop calls `prepare` with a monitor before `unmaximize`; a pair is selected while
  `pendingTile` is set; a pending divider picks nothing; timeout then a late match adopts the tile and keeps `floating`;
  timeout then a different frame clears the tile.
- `tools/desks-windows-test.js` (C): right-first creation order → left, right; a floating window between the pair → the pair is
  adjacent at the earlier slot; four quarters → TL, TR, BL, BR; one tiled or a minimized tiled window → unchanged;
  `keepWithNext` never splits the pair across rows.
- Probe `splitDivider` (scales 1, 1.6666667 with `MONITOR=2560x1600`, 2): a click on the handle with 5 px of travel, then a
  double-click → center equals mid; drag to mid + 6 and release → center equals mid. With `slow-resize-window.js` at 0, 200,
  600 and 1200 ms, dropping on the left edge beside a right half: the first snapshot motion frame and divider opacity > 0
  within 50 ms of the release at every delay; the snapshot gone within 150 ms of the ack; at 1200 ms the snapshot is gone by
  about 1.1 s, `getTile` is `'left'` and the divider is present after the commit, floating frame unchanged.
- Probe `overviewSnap` or `snapAssist`: open the window that will be tiled right first, tile the second left, open the
  overview → left preview x < right preview x on the same row, and Tab focuses the left one first.

### Open risks (accepted)
Brave may repaint more than once per drop (Mutter sends native half, restore and our rect); if a real Brave drop shows two or
three `size-changed`s, avoiding the native tile is a follow-up. Fast clients now show the stretched snapshot for the full
250 ms, as overview and picker snaps already do. The snapshot sits above `window_group` (over always-on-top windows) for
about 350 ms. An early divider on a refused tile disappears without a fade.

## *Rev 10 (2026-11-29)* Repeated clicks on the handle lose the split; re-snapping to the same side stalls (user report)
User: "sometimes, when you repeatedly click on the split handle to move the windows to the side, andromeda loses the split
view. In this state, things start getting a little glitchy. When trying to snap on the right side again, the window jumps
to the bottom right while snapping."

Measured with a headless probe (2560x1600 at 1.667, two GTK header-bar fixtures, animations on):
- Six clicks 130 ms apart on the handle. Press 2 starts the swap. Press 3 arrives while `_swapping`: `vfunc_pick` picks
  nothing, so the pointer goes to the window under the bar, on its inner resize border. The client starts a resize
  (`grab-op-begin` RESIZING_E, then RESIZING_W on the later clicks), and `_grabBegin` clears `state.tile` and
  `state.floating` for a resize op. The pair is gone, the divider is removed and the half-size frame becomes the window's
  floating size. The same hole exists while the divider is `_pending` (Rev 9 B).
- Dropping a window on the edge whose tile rect equals its frame at grab start (the untiled window above, or any right half
  dragged away and dropped on the right edge again): Mutter edge-tiles it, `_applyTile` calls `unmaximize(window, preview,
  rect)`, and Mutter restores the grab-start frame, which equals `rect`. The wait in `WindowResize.unmaximize` ignores a
  `size-changed` whose frame matches the target (meant for the native tile's own acknowledgement), so it runs into its 1 s
  timeout with the actor frozen at the drop position. With Snap Assist (no snapshot) the live window sits at the drop
  position, usually low and to the right of its half, for a second and then jumps; without it the snapshot arrives after
  250 ms and the tile and divider follow 750 ms later.

### Part A: the divider keeps the pointer while it takes no input
"Takes no input" (Rev 1 swap, Rev 9 B pending) means the divider swallows input, never that it lets input through.
- `SplitDivider.vfunc_pick`: a non-passive divider always picks the bar strip (the gap plus 2 px over each window edge,
  full height). While `_swapping` or `_pending` it also picks the handle's hit rectangle (48 × 80, where `_hit` is
  allocated) as a second `pick_box` on the root, and does not pick `_hit`, so the cursor stays the default one and the
  handle shows no hover. Otherwise it picks `_hit` as now. The passive overview/desk-switch copies still pick nothing.
- `_event` already stops presses and releases while `committing` or `_pending`; keep that, and keep them from recording
  `_lastPress`, starting a drag or starting a swap. Every button is swallowed, not only the primary one.
- Keep the `queue_relayout()` on every `_swapping` and `_pending` change (AGENTS.md sprite re-pick rule).

### Part B: `unmaximize` ends its wait on the restore, also when the restore lands on the target
- `WindowResize.unmaximize(window, preview = null, target = null, native = null)`. `native` is the frame of Mutter's own
  maximize or edge tile, whose acknowledgement can still be on its way. The `size-changed` handler ignores an event only
  when `target` and `native` are both given, `native` matches `target` (tolerance 1) and the window's frame matches `target`
  (tolerance 1): only then can that frame be the native tile's acknowledgement instead of the restore. Every other
  `size-changed` for the window finishes the wait. `target` keeps its other meaning (the hold is handed to the caller).
- `_applyTile` passes `native` when the window was maximized: with `Meta.MaximizeFlags.BOTH` the work area of
  `zone.monitor` (`window.get_work_area_for_monitor`); with `VERTICAL` only, `tileRect(area, column)` with no gap, where
  `column` is `'left'` or `'right'` taken from `zone.side` (a half, or the column of a quarter); `null` for any other side.
- Result: with the divider on, the native half is 5 px away from our inset half, so any `size-changed` ends the wait. With
  the divider off (gap 0) a same-side re-snap keeps the 1 s wait, and so does an off-center split whose inset half lands
  within 1 px of the native half (bar 5 px from the middle, inside the Rev 9 detent, so only a client's own width or a
  work-area change gets there); accepted. Telling the two apart would need the grab-start frame carried into the wait.

### Tests
- `tools/window-tiling-test.js`: a swapping divider and a pending one pick the bar strip and the hit rectangle on the root
  and not `_hit`; an idle one picks the strip and `_hit`; a passive one picks nothing. A press during a swap or while
  pending returns `EVENT_STOP`, leaves `_lastPress` unset and takes no grab. `unmaximize` with `target` and a `native` 5 px
  away: a `size-changed` at the target frame resolves the wait at once with the hold. With `native` equal to `target`: a
  `size-changed` at that frame is ignored and the next different frame resolves it. `_applyTile` passes the stock right
  half for a `VERTICAL` window dropped on `'right'` and on `'top-right'`, and the work area for a maximized one.
- Probe `splitDivider` (scales 1, 1.6666667 with `MONITOR=2560x1600`, 2), animations on, on the centered pair:
  six clicks on the handle (held 20 ms, 110 ms between them) → no `grab-op-begin` on `global.display` for either window, the same
  divider actor is still there when it stops committing, both windows hold half tiles on opposite sides and their frames
  match them. Then, Snap Assist off and `edge-tiling` on: drag the right half by its title bar to the right monitor edge at
  mid height and release → within 500 ms of the release `getTile` is `'right'`, the frame matches the tile rect and the
  window actor's allocation origin is the buffer rect's (x and y; not held at the drop position); the floating frame is unchanged and the
  divider is back for the pair.

## Rev — Restore floating after keyboard quarter tiling (2026-12-07)

The split-divider probe enabled keyboard quarters and expected one Super+Down press to restore a half.
With quarters enabled, spec 21 Rev 3 moves the window to the bottom quarter on its current side first.
The probe now checks that step after a swap and resize, then checks that a second press restores the
original floating position and size while the other half stays in place. With quarters off, one press
restores the floating frame from a half.
