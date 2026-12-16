# 38 Taskbar position (left, bottom, right)

User request 2026-11-12: "add taskbar to the left or right. App drawer should slide from the
left or right depending on where the taskbar is. Test how this would look like on a
multi-monitor setup."

The Googlebook taskbar is bottom-only. ChromeOS's shelf offers Left / Bottom / Right
("Shelf position" in its right-click menu); this spec follows that model on top of spec 10
(taskbar and drawer), 24 (integration) and 36 (app icon menu). **Bottom stays the default
and must stay pixel- and behavior-identical to today.** Every rule in spec 10 for the bottom
bar applies to the side bar with the axes swapped, except where this spec says otherwise.

## Setting

- New key `taskbar-position` (s, choices `bottom` | `left` | `right`, default `bottom`).
  Positions are physical, not mirrored for RTL (ChromeOS does the same).
- Prefs: one row **"Taskbar position"** (Adw.ComboRow: Left, Bottom, Right) in the existing
  "Taskbar" group, under "Always show Taskbar".
- Taskbar bar menu (right-click on the empty bar, divider or launcher): below the
  "Always show Taskbar" group add one more grouped card with three rows **Left**, **Bottom**,
  **Right**, the current one with the check ornament (`PopupMenu.Ornament.CHECK`, others
  `NONE`). Choosing one writes the key and closes the menu. Keep the menu's existing style
  (grouped cards, 8 gap).
- Changing the key rebuilds the bars exactly like flipping `taskbar-always-show` does today
  (struts change), closes any taskbar menu, tooltip, preview and the drawer (`close(false)`),
  and leaves no stale timeouts, edge strips, struts or signal handlers.

## Shared geometry (lib/taskbarGeometry.js)

Keep `BAR_HEIGHT = 56` (now the bar's *thickness*). Add small pure helpers so no feature
re-derives the side:

- `taskbarEdge(settings)` → `'bottom' | 'left' | 'right'` (unknown value → `'bottom'`).
- `barRestingRect(monitor, edge, thickness, topInset)` → `{x, y, width, height}`:
  - bottom: `{monitor.x, monitor.y + monitor.height − t, monitor.width, t}` (today's rect).
  - left: `{monitor.x, monitor.y + topInset, t, monitor.height − topInset}`.
  - right: `{monitor.x + monitor.width − t, monitor.y + topInset, t, monitor.height − topInset}`.
  - `topInset` is the top bar's height on the monitor that has it (`Main.layoutManager.
    panelBox` bottom − monitor.y when `panelBox` is on that monitor and visible), else 0.
    The side bar runs from below the top bar to the monitor's bottom edge; it never
    overlaps the top bar.
- `subtractBar(area, barRect, edge)` → `area` with the bar's side cut off (bottom: clamp the
  bottom to `bar.y`; left: clamp the left to `bar.x + bar.width`; right: clamp the right to
  `bar.x`). Used by every consumer below instead of their own "`bottom = bar.y`" lines.

Unit-test these helpers (node or gjs, no Shell): three edges, panel on/off, a monitor at a
non-zero origin.

## Side bar (left or right)

Geometry and layering:

- One bar per monitor, each on the **same physical side of its own monitor**, rect from
  `barRestingRect`. Width 56 dp; no margin, outline or shadow; same surface/tint/opaque-
  when-maximized rules as the bottom bar. The `-1` seam overlap that the bottom surface uses
  goes on the bar's inner edge instead.
- Always show: `addChrome(bar, {affectsStruts: true, trackFullscreen: true})` as today.
  Stock `layout.js` names a strut that touches only the monitor's left (right) edge a
  `Meta.Side.LEFT` (`RIGHT`) strut even when it doesn't span the full height, so maximized
  windows end at the bar's inner edge. Any separate strut actor the bottom bar uses must get
  the same side rect.
- **Interior edges:** `meta_workspace_set_builtin_struts` (mutter 51.1
  `src/core/workspace.c`, ~line 1100) only skips *stretching* a strut out to the screen edge
  when that edge has a neighboring monitor; the strut itself is kept. Measured 2026-11-12
  with two 1920×1080 monitors side by side: the right monitor's left bar reserves 56 (work
  area x 1976) and the left monitor's right bar reserves 56 (width 1864). Maximized windows
  stop at every bar, interior edges included.
- `Atk.StateType.VERTICAL` replaces `HORIZONTAL` on the bar and its persistent containers in
  side mode (keep a persistent state; see AGENTS.md).

Content (rotated 90°, column centered vertically on the bar, order top → bottom):

- **Launcher**: slot 56 wide × 68 tall; pill **36 × 62**, radius 18, centered; same fills,
  glyph 24, hover/pressed layers.
- **Divider**: horizontal line **21 wide × 3 tall**, round caps, `outline`. Spacing measured
  vertically: pill bottom edge → line center 24; line center → first icon's visible top 28.
- **App icons**: same 48×48 buttons, icon 40, 64 apart vertically (8 margin top/bottom).
- **Running indicator** on the **screen-edge side** of the icon (ChromeOS puts it toward the
  edge): a vertical line **2 wide × 12 tall**, radius 1, 4 outside the icon's edge-side
  visible edge (left bar: left of the icon; right bar: right of it), vertically centered,
  `tertiary`. All windows minimized: **2 × 6**, `outline`.
- **App bounce** (spec 10 Rev 4): translate along x instead of y. "Down" (toward minimized)
  = toward the screen edge (left bar −4, right bar +4); "up" = away from it. Line *height*
  takes the role of line width (20 peak, 12 running, 6 minimized). Same springs.
- **Overflow**: capacity from the available bar *height* instead of width; the overflow
  menu opens beside the bar (below).
- **Drag to reorder / drop targets** (taskbar, drawer and desktop drags): the insertion
  index and slot animation run along y. Pin/unpin and add/remove slot animations grow the
  slot's *height* 0 → 64 (same durations/curves).
- **Minimize target** (spec 10 Rev 4): unchanged code path; the rect is the button's rect,
  wherever it is.

Popups beside the bar (instead of above it):

- **Tooltip**: to the bar's inner side, vertically centered on the icon, clamped inside the
  monitor's work area vertically. Its 10×10 arrow sits on the tooltip's bar-facing side,
  pointing at the bar; the arrow tip is 4 from the bar's inner edge. Its entrance offset
  (today `translation_y` 8 → 0, exit 4) runs along x toward the bar instead.
- **App icon menu** (spec 36) and **bar menu**: BoxPointer `St.Side.LEFT` for a left bar,
  `St.Side.RIGHT` for a right bar (the menu opens to the bar's inner side). The bar menu's
  anchor is the pointer's *y* on the bar's inner edge.
- **Hover/click window previews** (`taskbarPreviews.js`): the strip opens on the bar's inner
  side, vertically centered on the icon and clamped to the monitor; spacing from the bar
  equals today's gap above the bar.
- **Overflow menu**: same side rule as the app menu.

Autohide (Always show off):

- Overlap test against the side resting rect. Slide along x by the bar width (left −56,
  right +56 dp), same 300 ms curves. The 1-px reveal edge strip is a vertical strip on the
  monitor's left (right) edge spanning the bar's height. On an interior edge the strip still
  exists; crossing into the neighbor monitor may reveal the bar (accepted for this spec;
  note it in the probe output).
- Startup entrance (`prepareStartup` / `releaseStartup`) and unlock alpha: the stashed
  translation is along x in side mode.

## App drawer with a side bar

- **Placement**: the sheet's bar-facing edge sits **8 dp** from the bar's inner edge (left
  bar: `x = bar.x + bar.width + 8`; right bar: `x = bar.x − 8 − width`). Vertically centered
  in the monitor's work area below the top bar (the same height rule as Rev 29:
  min(800 dp, ¾ monitor height, work-area height − 16)). Width unchanged (6 columns).
- **Open/close motion**: identical timing, curves, paint gating and surface caching as
  Revs 28 and 31, but the motion parent translates along **x**: it starts on the bar side
  (left bar: from `−(sheet's right edge − bar's inner edge)`, i.e. fully behind the bar's
  inner edge; right bar: the mirror) and slides to 0; close reverses. Clip the moving sheet
  so nothing paints over or behind the bar: the clip is the monitor minus the bar's rect
  (today's clip is "everything above the bar").
- **Scrim**: covers the drawer's monitor except the bar's rect (left/right instead of bottom).
- **Gestures**: pointer/touch drag-to-close (Rev 27) moves the sheet along x; dragging
  toward the bar closes. Touch swipe on the bar (lib/touchSwipe.js) opens the drawer with an
  inward swipe (left bar: rightward; right bar: leftward), progress = inward distance / travel.
  The 4-finger overview gesture is unchanged.
- **Handle**: hidden in side mode (its pill reads as vertical drag); its 40 dp top band stays
  so the search pill and grid don't move inside the sheet.
- Search, grid, fast scroller, keyboard navigation, menus inside the drawer: unchanged.

## Consumers of the bar rect

Each switches to `subtractBar` / the bar's real edge; bottom behavior stays identical.

- `features/desktop.js` (~line 874): desktop icon grid area excludes the side bar, also with
  autohide (no strut).
- `features/desksOverview.js` `_computeCardGeometry`: with a side bar, available height is the
  full height; available width loses the bar's thickness on its side and the card centers in
  what remains.
- `features/magicPointerOverlay.js` AOI rect: subtract the bar on its side.
- `features/osd.js`: the "above the taskbar" offset (`BAR_HEIGHT + 12`) applies only to a
  bottom bar; side bar → stock 48.
- `features/screenCaptureShelf.js`: bottom uses today's rule; a left bar pushes the shelf's
  x to the bar's inner edge + 12 (it sits at the bottom-left, LTR); a right bar caps an RTL
  shelf's right edge likewise. Watch `translation-x` as well as `translation-y`.
- `lib/touchSwipe.js`: direction rule above.
- Search the tree for any other `bar.y`, `getBarRect`, `getBarActor`, `_stashDistance`,
  `translation_y` on bars, `monitor.height − BAR_HEIGHT` and similar, and fix the side cases.

## Multi-monitor

Each monitor gets its own bar on the chosen side. The drawer opens on the monitor it opens
on today and uses that monitor's bar. Monitors-changed rebuilds as today. Mixed scales: all
sizes are logical dp × the shared St scale, as today.

## Checks

- Unit tests: geometry helpers; `tools/app-drawer-test.js` gains side-placement and
  x-translation cases (both sides, open/close/gesture travel, clip excludes the bar); the
  taskbar's row/indicator/bounce geometry where testable without Shell.
- Probe: new step `taskbarPosition` (runs in the default and `shots` modes) that, for each of
  `left`, `right`, `bottom`:
  1. sets the key on the probe's memory-backend settings (never real dconf), waits for the
     rebuild;
  2. checks one bar per monitor, each on the right edge of its monitor with the expected rect,
     no bar overlapping the top bar, struts as Mutter reports them
     (`Main.layoutManager.getWorkAreaForMonitor(i)` for every monitor; print them and an interior-edge
     bar whose strut was dropped is logged as `INFO interior-edge-no-strut`, not FAIL);
  3. checks launcher/divider/icon/indicator geometry on one bar, the tooltip and app-menu
     side, and the overflow capacity;
  4. opens the drawer through the launcher, checks the sheet rect, that its first moving
     frame starts on the bar side and moves along x only, and that the scrim excludes the bar;
     closes it;
  5. in `shots` mode saves full-stage PNGs `taskbar-<edge>.png` (bars only, one maximized
     window on each monitor if the probe can open one) and `taskbar-<edge>-drawer.png`
     (drawer open on the primary monitor), plus `taskbar-<edge>-tooltip.png`.
  Restores `bottom` at the end and checks today's bottom geometry is unchanged.
- Run with two side-by-side monitors: `MONITOR=1920x1080 MONITOR2=1920x1080
  PROBE_MODE=shots PROBE_STEPS=taskbarPosition tools/probe/runprobe.sh <out>`.
- No `JS ERROR`, `CRITICAL`, or "Can't update stage views" in the shell log.

## *Rev 2* Googlebook overflow button and popup (user report 2026-11-12)

User, on a left bar in a nested shell: "the overflow doesn't look good. Look at how Googlebook
handles it and replicate it." Our overflow button is three bare 24 px icons cascading
diagonally (`_syncOverflow`, `_overflowStack`), and the popup is a 3-column grid. Replace both
with a button that stacks up to four mini icons and a popup with 8 dp spacing and 48 dp
touch targets. Apply this to **all three positions**, including bottom.
See [AOSP Launcher3's overflow button](https://android.googlesource.com/platform/packages/apps/Launcher3/+/2ba372343bc0afa81e30d6d3e80925c4e9971e6b/quickstep/src/com/android/launcher3/taskbar/TaskbarOverflowView.java).

### Button in the existing 48×48 slot and 64 pitch

The taskbar icon box is W = 44 dp, with a visible-area factor of 0.92.
- leave-behind radius R = W × 0.92 / 2 = **20.24**; scaled down **16.8** (0.83 R)
- ring (stroke) width = R / 10 = **2.02**
- mini icon size = 2R × 0.61 = **24.7** (scaled down: 16.8)
- mini icon center offset = R − (24.7 × 0.92 / 2) − 2.02 = **6.86** (active: 0)

Up to **4** hidden apps are drawn (the first four in overflow order). Each mini icon is our
`IconPlate` at the mini size (circle plates, themed icons as elsewhere), drawn over a circle of
radius (0.92 × size / 2 + ring) in the **neutral palette key color**
(`scheme.neutralPalette.keyColor`, Android `materialColorPaletteKeyColorNeutral`; expose it as a
new dynamicColor role `paletteKeyColorNeutral`, falling back to `outline` with dynamic color
off). That ring separates overlapping icons. Draw order: item `count − 1` first, item 0 last
(on top). Center offsets, LTR (mirror x for RTL), unit = the center offset:
- 1 item: centered.
- 2 items: item 1 at (−1, 0), item 0 at (+1, 0).
- 3 items: item 0 at (0, −1) top center, item 1 at (−1, +1), item 2 at (+1, +1).
- 4 items: item 1 (−1, −1), item 0 (+1, −1), item 2 (−1, +1), item 3 (+1, +1).
(x: index 1 is on the left; index 0 is centered when 3 are shown, else right; the last index
is right; others left. y: 2 items are centered; otherwise indices with i + 1 ≤ count / 2 are
on top, the rest below.) The Googlebook flips x for its *pinned* overflow type; we have one
overflow, so use the recents (unflipped) order above. Same layout on side bars (the cluster
is not rotated).

Hover/pressed/focus: the same 48×48 rounded feedback as app buttons. Tooltip on hover:
"More apps" (accessible name keeps the count).

**Active state** (popup open), setIsActive: one 300 ms STANDARD timeline when opening, 500 ms
EMPHASIZED when closing (through `motionTime`/`easeActor` conventions), driving, as fractions
of that timeline (the source plays a 1000 ms AnimatorSet scrubbed by the wrapper):
- offset 6.86 → 0, mini size 24.7 → 16.8, ring 2.02 → 0: segment 0–500 opening, 500–1000
  closing reversed.
- icons tinted (SRC_ATOP) toward the tertiary text color (Android `textColorTertiary`; use
  our `outline` role), tint opacity 0 → 1 over 0–600 opening; closing 1 → 0 over 400–1000.
- leave-behind dot in that same tint, radius 8.4 → 10.12 (16.8/2 → 20.24/2) from 500–1000,
  opacity 0 → 1 over 500–600 opening; closing opacity 1 → 0 over 400–500.
So opening collapses the cluster into one gray dot; closing reverses it. Reversing mid-way
reverses the live timeline. Animations off / reduced motion: jump to the end state.
Implement as a small St.DrawingArea (Cairo circles) for rings and the dot, with the IconPlate
children positioned from the same progress value; repaint only while the timeline runs.
No box-shadow, no blur.

Superseded by spec 83 B6 (2026-11-25).

### Popup (OverflownAppsContainerView)

- One line of app buttons along the **bar's axis**: a horizontal row for a bottom bar
  (as the Googlebook), a vertical column for a side bar. Each item is the taskbar's own app
  button (48×48 icon, running indicator, tooltip, app menu, click, drag to reorder/unpin as
  today), with **8 dp** between items (4 dp margin each side) and **8 dp** padding.
- Background: our existing popup surface (`andromeda-desktop-menu` + `andromeda-taskbar-menu`
  look, radius as today, addGroupedMenuShadow); arrow/anchor as today's taskbar menus,
  centered on the overflow button and clamped to the monitor (bottom: x clamp; side: y clamp).
- When the line would be longer than the monitor's work area along that axis minus 16 dp,
  wrap into more lines (rows for bottom, columns for side) rather than scrolling; keep the
  overflow order reading along the line, then the next line.
- Opening sets the button active; closing (any path: click, Escape, outside click, launch,
  rebuild, disable) sets it inactive.

### Also in this revision

- Bars for a monitor that no longer exists: when monitors are removed, an app sync can run on
  the old bar before `monitors-changed` rebuilds it, and `getWorkAreaForMonitor(staleIndex)`
  logs two Mutter CRITICALs per call (seen 2026-11-12 in a nested shell). Every taskbar /
  previews / drawer work-area lookup for a bar's monitor returns early (or skips the sync)
  when `monitorIndex >= Main.layoutManager.monitors.length`.

### Checks

Unit-test the cluster maths (positions for 1–4 items, LTR/RTL, active progress endpoints and
segment timing) without Shell. Extend the `taskbarPosition` probe step: with enough pinned
fixtures to overflow on each edge, check the overflow button stays a 48×48 slot at the end of
the row, mini icon count/positions, the popup line orientation and item spacing, the active
state at rest after opening and after closing, and in shots mode save
`taskbar-<edge>-overflow.png` and `taskbar-<edge>-overflow-open.png`.

## *Rev 3* Side bar runs the full height, over the top bar (user choice 2026-11-12)

User, on a left bar in a nested shell: "at the very top, the taskbar abruptly ends where the
clock is." Four options were mocked up (canvas board row "Side taskbar: where it meets the top
bar", boards TopEndA–D); the user chose **B, full height**. The mockup showed B's two problems,
and these rules fix them: the bar sits above the top bar (so a black, opaque top bar can't cut
the rail), and the top bar's content moves out from under the bar (so the clock never sits on
the light bar color). This overrides "the side bar runs from below the top bar" above.

- **Geometry**: every side bar is the monitor's full height: `topInset` is 0 on every monitor,
  the primary included (`barRestingRect(monitor, edge, 56, 0)`). Its strut is then a plain
  full-height LEFT/RIGHT strut (`layout.js` second branch). The top bar's TOP strut is
  unchanged; the work area is the rest.
- **Column**: the launcher/divider/apps column stays centered in the part of the bar below the
  top bar on the primary monitor (`panelBox` bottom → monitor bottom), so it doesn't move from
  today; on other monitors it centers in the full height. Overflow capacity uses that same
  span.
- **Stacking**: the bars (and the autohide edge strip) sit **above `Main.layoutManager.panelBox`**
  and still below the screen shield, the panel menus' popups and the drawer. Re-assert after
  rebuilds, like the existing `set_child_below_sibling(screenShieldGroup)` call. Top bar menus
  (Quick Settings, calendar, etc.) must still open above the bar.
- **Top bar content inset**: while the taskbar feature is on with a side bar, and only on the
  primary monitor's panel, pad `Main.panel` on the bar's side by the bar's width (56 dp ×
  scale): left bar → the clock and desk pill start 56 dp further right; right bar → the status
  icons end 56 dp further left. Use an inline style padding (St drops JS margins on restyle;
  see AGENTS.md), merged with any inline style already on the panel, and restore the original
  on disable, position change back to bottom, taskbar off, and session-mode changes. The inset
  stays in autohide too, so the clock doesn't jump when the bar slides in and out. The panel's
  own background (transparent scrim mode and the black opaque mode) still spans the full width;
  the bar simply covers it in its column when shown, and it shows through when the bar is
  autohidden.
- **Dark-text check**: `statusBar.js` `wallpaperRegion` (the wallpaper behind the top bar that
  decides white vs black icons) excludes the bar's column on that side while the bar exists.
- **Autohide**: the edge strip and slide cover the full height; overlap uses the full-height
  rect. The panel stays where it is.
- **Lock / overview / drawer**: unchanged behavior; the bar takes no input while locked and the
  shield covers it. In the overview the panel is transparent and the bar shows full height.
- **Left and right are mirror images, and both must be built and checked** (user, 2026-11-12:
  "do this for the right side taskbar as well"): full height, above the top bar, the panel
  padded on the bar's side (`padding-right` for a right bar, so the Quick Settings/status area
  and its menus' anchors move left of the rail), the dark-text region trimmed on that side, and
  the same probe checks and shots for `right` as for `left`.
- Bottom position: nothing changes (no panel inset, same stacking as today).

### Checks
Extend `taskbarPosition`: on each side edge, the bar's rect is the monitor's full height on
both monitors; it is stacked above `panelBox`; the work area's top is still the panel's bottom
and its left (right) edge the bar's inner edge; `Main.panel` padding on the bar's side equals the
bar width and is restored after switching to bottom and after disable; the clock's left
(`Main.panel` left box first child) is ≥ the bar's inner edge for a left bar, the status area's
right ≤ the bar's inner edge for a right bar; Quick Settings opens above the bar. Shots:
`taskbar-<edge>-topbar.png` (crop of the top-left/top-right 400×200) in transparent and opaque
(a maximized window) top bar states.

### Rev 2 amendment: ring color (user, 2026-11-12)

The mid-grey `paletteKeyColorNeutral` ring read as a muddy outline on the light bar ("this
looks pretty ugly"). The ring now takes the bar's own surface color, so it reads as a cut-out
between stacked mini icons. Geometry, order and the active collapse stay as the Googlebook's.

## *Rev 4* Windows 11 mode: alignment and window titles (user, 2026-11-30)

The user asked for Windows 11's left-aligned taskbar and its labeled buttons. Mockups:
https://claude.ai/artifact/BGEMD21ntNcR9YYjoAWueQ (boards Main, WhenFull, Desktop, DesktopLight,
Drawer, Menu, CenteredTitles, SideBars, Side). The user's picks:
- window titles are **one button per window** (Windows 11 "Combine taskbar buttons: when taskbar is full");
- when they don't fit, **drop the titles first** (back to one icon per app), then overflow;
- with the bar not centered, the **drawer opens above the launcher**;
- defaults keep the Googlebook look (centered, no titles);
- right-click menu **A**: two more switches in the first group;
- side bars get the alignment setting but **never titles** (one icon per app, as today).

Both settings are independent: centered + titles is allowed (board CenteredTitles); the row then
re-centers as windows open, which is why left is the suggested pairing, but nothing enforces it.

Parts, one commit each: **A** alignment, **B** variable-width plumbing (no visible change),
**C** window buttons + fit fallback, **D** polish and probes.

### A. Alignment
- Key `taskbar-centered` (b, default true). Summary "Center taskbar items"; description "Off lines
  the taskbar's apps up from the start: the left of a bottom taskbar (the right in right-to-left
  languages) or the top of a side taskbar."
- **Off, bottom bar**: the row starts **8 dp** from the bar's leading edge (left in LTR, right in
  RTL): the launcher slot's leading edge sits at 8. Off, **side bar**: the column starts 8 dp below
  the content inset (`_contentInset`: the bottom of that monitor's top bar, the primary's or a spec 84
  secondary top bar; 0 on a monitor without one).
  On: today's centering, unchanged.
- Implement with START alignment plus the 8 dp lead as an inline style or a scaled translation, not a
  JS margin (AGENTS.md: St drops JS margins on restyle). One helper (e.g. `_rowLead(rowLength)`)
  gives the row's leading offset for both modes; use it everywhere the code now assumes a centered
  row (`(this[this._length] - inset - rowWidth) / 2`, the drop index and the icon-bounds math).
  Overflow capacity subtracts the 8 dp lead when off.
- RTL mirrors the bottom bar (START follows text direction); side bars have no RTL change.
- **Drawer**: with a bottom bar and the key off, the sheet's leading edge is 8 dp from the
  monitor's leading edge (x = monitor.x + 8 in LTR; monitor right − 8 − width in RTL); vertical
  placement, size and motion unchanged. Put the x math in a pure helper in
  `lib/taskbarGeometry.js` (e.g. `bottomDrawerX(monitor, width, centered, rtl, scale)`) with a unit
  test, so `appDrawer.js` changes one expression (`panelX`, ~line 1797). Side bars: unchanged.
- **Changing the key** at runtime rebuilds the bars like `taskbar-position` does, and closes an
  open drawer first. No stale laters or signal handlers survive.
- **Right-click menu (board Menu, A)**: the first group becomes, in order: Always show Taskbar ·
  Show window titles (added in part C; bottom bar only) · **Center taskbar items** (new switch row,
  same Material 3 switch and wiring as Always show; glyph `icons/andromeda-center-items-symbolic.svg`
  from Material Symbols outlined `align_horizontal_center` fill, vendored in
  `tools/icons/vendor/material-symbols-svg-400-0.48.3/outlined/`, converted the same way as the
  existing menu glyphs). The Left/Bottom/Right group is unchanged. On a side bar the row reads the
  same and means top alignment.
- **Prefs**: a switch row "Center taskbar items" in the Taskbar group (prefsPages.js, after
  Taskbar position), subtitle "Turn off to line up apps from the left, or from the top of a side
  taskbar". `lib/settingsIndex.js` entry with keywords `align, left, center, start, windows`.
  `NOTICE.md`: add the new glyph to the taskbar-menus Material Symbols row.

### B. Variable-width plumbing (no visible change)
Window buttons (part C) are wider than 64 dp and vary. Make the row code width-agnostic first:
- `_rowCapacity` becomes `_rowBudget()` in logical px; the icon-only (combined) row still computes
  `floor(budget / 64)`.
- A button's rest length `_restLength` (64 × scale for app/overflow slots, measured preferred
  length for others) replaces `APP_PITCH` where a slot grows back (`_animateButton`, `clearDrop`,
  the `length < _dropPitch` test, `dropFavorite`'s grow target). The ghost gap during a drag stays 64.
- Window groups: drop-slot code (`_showDrop`, `_moveDropLength`, `_dropSlotsAdjacent`, `clearDrop`)
  handles a group of slots that collapse and return together; `_dropPosition` uses the center of a
  group's span for an app whose own slot is hidden.
- `_iconBounds` gets a plate-rect variant (the 40 dp plate at the button's leading edge) for
  minimize targets and `syncIconPhase`.
- `_allButtons()` iterates app, window and overflow buttons; use it in every loop over
  `buttons.values()` that must reach window buttons.
- Every measurement stays in the existing Meta laters (`_overflowLater`, `queueApps`,
  `queueIconGeometry`); never from `notify::width`/allocation; never `get_preferred_*` on the bar
  itself (a uiGroup child). Unit tests in tools/taskbar-{overflow,drag,order,geometry}-test.js.

### C. Window titles
- Key `taskbar-window-titles` (b, default false). Summary "Show window titles"; description "One
  button per window, with its title, on a bottom taskbar". Prefs switch row after Center taskbar
  items, subtitle "One button per window, with its title. Bottom taskbar only". Menu: the second row
  of the first group (glyph `andromeda-window-titles-symbolic.svg` from outlined `subtitles` fill,
  vendored like part A's), **hidden on side bars**. Side bars ignore the key; it stays set and
  applies again when the bar returns to the bottom.
- **Model**: app buttons stay canonical in `this.buttons` (keyed by app id; windowMenu.js and the
  probe read it). Add `this._windowButtons` keyed by `window.get_stable_sequence()`, holding
  `TaskbarWindowButton` (subclass of TaskbarAppButton). Field names: `_window`, `_titleLabel`
  (never `label`, an St.Button property whose assignment aborts the Shell, nor `metaWindow`, which
  `getAppFromSource` and the workspace thumbnails read).
- **Order**: pinned apps in favorites order (a pinned app with no windows stays an icon-only app
  button there; one with windows shows its window buttons at that spot), divider B, then unpinned
  running apps in launch order, each followed by its windows in open order (stable sequence, not
  `app.get_windows()`, which is MRU). Labeled vs combined only toggles visibility: an app with
  window buttons shown has its own slot hidden (`_grouped`), like `_overflowed`.
- **Which windows**: the current desk's; see "C6 Desk scope" below.
- **Look (boards Desktop, DesktopLight)**: 48 dp tall, fully rounded; padding 0 16 0 4 (mirrored in
  RTL); the 40 dp plate at the leading edge, 10 dp gap, then the title: 14px (10.5pt) medium,
  `onSurface`, one line, ellipsized at the end, `max-width` in CSS em (~160 dp at default text size,
  so Large Text grows it). 4 dp margin each side (8 between buttons). Width from the label's
  preferred size; override `vfunc_get_preferred_width` to return ceil'd values with natural ≥
  minimum (never `natural_width = 0`: fatal Clutter-ERROR). The **focused** window's button fills
  with `surfaceContainerHighest` (the launcher pill's color); one `global.display`
  `notify::focus-window` handler in the feature drives it (`focus_window.find_root_ancestor()`).
  Hover/pressed: `onSurface` 8/12% as on app buttons, same radius.
- **Running line**: under the plate, as on app buttons (12×2 `tertiary`; minimized window 6×2
  `outline`), so a mode switch doesn't move it. Bounce on that window's minimize/restore.
- **Clicks**: primary = focus the window, or minimize it if it's already focused and shown;
  middle = new window of its app (as the app button); secondary/long-press = the same app menu as
  its app. Drag = drags its app (pin/reorder the app; its window group moves together).
- **Tooltip and previews**: the tooltip shows only when the title is ellipsized, with the full
  title. Hover/click previews show that one window (`showFor(button, [window], ...)`); the slide
  check compares buttons, not apps.
- **Notification dot/glow**: per app, shown on the first window button of the group only.
- **Minimize target**: a window's icon geometry is its window button's plate rect while labeled,
  its app button's while combined.
  The minimize animation reads it once, and a window can minimize before the laters and idles queued by the same
  change have run (Mutter shows and hides windows in its CALC_SHOWING laters, ahead of BEFORE_REDRAW).
  So `_refreshIconGeometry()` first calls `_flushLayout()`, the one place that runs what is still queued and can move
  an icon, in frame order. It runs a queued bar rebuild, the drop commit and app sync, the desk pill size idle and
  pending window titles, then on the window's bar (`flushLayout()`) slots left by an unmap and the overflow and
  title fit. This holds for icon shelves too. What those passes hold, the flush holds: titles and the fit during a
  drag, and a row kept at its old fit for the first frame of an alignment slide (2026-12-15).
  The drop later, app sync idle and minimize flush share `_runQueuedApps()`. A drop of an Overview window preview
  waits through Shell's return animation and through `drag-end`, which Shell emits before releasing the grab and
  drag actor. From acceptance to grab release, the drag handler ignores Escape, motion and further release events.
  The taskbar refuses a second `acceptDrop()` while the first is pending. Grab release, taskbar disable and preview
  destruction restore the stock handler if Andromeda still owns it.
  The later retries until release. Queued hover, unmapping the bar and removing the original app slot
  during that wait leave the accepted gap for the same commit. The drop is accepted in the user session. After
  release the commit checks whether `favorite-apps` is still writable and saves once even if the session locked
  during the wait. The commit clears the gap and consumes the pending later before syncing the new desk's apps,
  titles and fit. A finished drag without an accepted
  drop clears its gap before app sync too, skipping the gap animation on a desk switch. Host checks in `tools/taskbar-overflow-test.js`
  and `tools/taskbar-drag-test.js` cover minimize on a desk switch, input and cleanup during the return animation,
  lock before release, a setting that became read-only and cleanup during exit.
  [GNOME Shell 51.1 drag completion](https://github.com/GNOME/gnome-shell/blob/51.1/js/ui/dnd.js#L417-L565).
  No layout runs between the flush and the read: a button the flush set sliding still has its old allocation and a
  rebuilt bar has none. So the read is the slot's resting place (`iconGeometry(icon, plate, false)`, sizes only), and
  a geometry pass that is pending by then, which follows sliding buttons by their allocation, is queued again from
  this frame's BEFORE_REDRAW so it runs after the layout. Probe step `taskbarMinimizeFlush`: a rebuild
  (`taskbar-centered`) and a shorter title, each with `minimize()` in the same turn.
  If Andromeda is disabled before the release (GNOME does so for a moment when another extension goes away at lock),
  `disable()` saves the drop at once, without the bar.
- **Titles change**: each window button connects `notify::title`; changes coalesce into one
  BEFORE_REDRAW later per frame that sets label texts, refreshes an open tooltip/preview of that
  button and queues icon geometry, then rechecks the fit (below). Never resize from the signal.
- **Fit** (board WhenFull), in the existing `_syncOverflow` later: sum the shown buttons' preferred
  lengths (window buttons measured, icon-only app buttons 64, dividers, the phone slot) against
  `_rowBudget()`. Labeled iff the sum fits **and** the sum of the window buttons' *minimum* lengths
  (title fully ellipsized) plus the other slots plus one 64 dp drop gap fits (so a drag can always
  open a full gap, below). Otherwise combined (today's row), then today's count-based overflow.
  Hysteresis: go back from combined to labeled only when the labeled sum is ≥ 64 dp under the
  budget. The mode never changes during a drag (`_dropSource` set). The switch is instant in part C;
  part D adds motion.
- **Drag onto a labeled row** (fable-solver decision 2026-11-30, after three attempts failed review):
  the mode stays frozen and the drop gap is always 64 dp. If the row has less than 64 dp spare, the
  window buttons outside the dragged group give up the shortfall in proportion to (rest − minimum),
  integer lengths, never below their minimum (titles ellipsize), in the same timeline as the gap; the
  row ends at the budget, never past it. Moving the gap slides only the icons between old and new
  position (squeezed lengths stay). Cancel/leave: squeezed slots grow back with the closing gap and
  return to natural size (-1); the mode never left labeled. Accept: the new 64 dp icon takes the gap;
  the squeeze is held until the queued fit pass runs (normal rule, no hysteresis), which normally
  combines; part D's shrink starts from the squeezed width. Any other immediate clear (destroy,
  unmap, desk change) releases the squeeze at once. Combined rows and side bars keep today's
  count-based reserve.
- **C6 Desk scope** (fable-solver decision, delegated by the user 2026-11-30): **window buttons list the
  current desk's windows only; the app set stays all-desk exactly as today; no new setting.** Window-level UI
  already works this way (click, Manage Windows and previews use `appWindows(app, activeWorkspace)`; spec 24
  Rev 18/19; spec 12's overview), and all-desk titles would overflow to combined almost always.
  1. An app's window buttons are `appWindows(app, activeWorkspace)` (lib/appMenuActions.js; it uses
     `located_on_workspace`, so sticky windows and secondary-monitor windows under
     workspaces-only-on-primary show on every desk). Never compare `get_workspace()` to the active one.
     Sort by `get_stable_sequence()`.
  2. Labeled mode, per app: windows here → hide the app slot, show those window slots. None here → the app
     slot, icon-only, with today's indicator (pinned idle apps, pinned apps running elsewhere, unpinned apps
     running only elsewhere, which keep their running-section position and are never hidden).
  3. An app only on other desks behaves exactly as today (click switches desk per spec 24 Rev 18, hover
     previews per Rev 19, same menu). An app here and elsewhere: only this desk's windows get buttons.
  4. Window button click: focused and shown → minimize; otherwise `Main.activateWindow(window)` (also covers a
     stale button whose window just left). A minimized window on this desk keeps its button.
  5. Multi-monitor: every bar shows the same list, as today; the fit is decided per bar.
  6. Resync: add `active-workspace-changed` and each tracked window's `workspace-changed`, both calling
     `queueApps()` (the existing coalesced pass, which reads the active desk when it runs). Never from swipe
     progress, allocation or `notify::width`. Connected only while titles are on and the bar is at the bottom;
     disconnected on rebuild/disable.
  7. A desk switch only toggles visibility: keep a slot for every window of a shown app on all desks (created on
     `windows-changed`, hidden while off-desk, titles tracked while hidden); never create or destroy buttons
     during the desk slide. Move hidden slots by unparent → `hide()` → add; persistent accessible state on slots.
  8. Slots shown or hidden by a desk switch or a window moving desks don't play the launch/close scale or the
     indicator bounce: opacity only, plus the existing offset slide for surviving slots.
  9. The fit may flip on a desk switch; that's expected (hysteresis applies only to same-desk changes).
  10. Minimize target per window: its own visible window slot, else the app slot, else the app's first visible
      window slot, else the overflow button as today.
  11. A desk switch during an app drag holds the title row while Shell owns the source. After an accepted drop,
      minimizing before the pending favorite update commits the drop and targets the new desk.
  Unit test: a pure helper `(apps, windows by desk, active desk, budget) → visible slots + mode` with sticky,
  only-elsewhere, here-and-elsewhere, a fit flip between desks, and stable order after a focus change.
  Probe: desk 1 with 2 windows, desk 2 with 8 → labeled then combined across the switch; no CRITICAL or "Can't
  update stage views"; icon geometry non-null for every window on the active desk; `PROBE_MODE=motion` frame
  check of the switch with 5 + 5 windows at 1, 1.667 and 2 (if frames drop, do the swap at the end of the desk
  slide, `features/desksAnimation.js` `_finishWorkspaceSwitch`, not a different scope).

### D. Polish and checks
- Labeled ↔ combined motion: window slots shrink/grow with the existing add/remove durations
  (250/200 ms); reduced motion and animations off: instant.
- Probe steps (tools/probe/coverage.json): key off/on for both settings on bottom/left/right; labeled
  row with 3 and 6 windows; fallback to combined and then overflow as windows are added; title
  change of an open window (no CRITICALs, no "Can't update stage views"); minimize target on the
  plate; drag of a pinned app with two windows; drawer x with the bar not centered; RTL; at
  `PROBE_SCALE=1|1.6666667|2 MONITOR=2560x1600` and with Large Text.
- Shots compared against the boards: Main, WhenFull, Desktop, DesktopLight, Drawer, SideBars.

## *Rev 5* Window-title buttons: indicator clear of the plate (user, 2026-11-30)
User: "If window titles are turned on, the active indicator on the bottom is too high and blends with the white
circle plate." Probe at 1.5 (`taskbar-rev4-desktop.png`): in labeled buttons the running/active line touches the
bottom of the icon's circle plate (spec 102), while in icon-only buttons there is a clear gap.
- In a labeled (window title) button the indicator sits at the same distance from the bar's bottom edge as in an
  icon-only button, centered under the icon as now, with at least the icon-only gap between the plate's bottom and
  the line. Fix the cause (button/icon vertical placement in labeled mode), not a per-scale offset.
- Holds at scale 1, 1.667, 2 and Large Text; the launch bounce, minimized/running/focused widths and the
  labeled↔icon-only switch are unchanged; side bars unchanged.
- Probe: in `taskbarWindowTitles`, measure the gap between each labeled button's plate bottom and its indicator top
  and require it to equal the icon-only gap (±1 px) and be > 0.

## *Rev 6* Alignment slides; active window stands out (user, 2026-11-30)
User: "when unchecking 'center taskbar items,' there should be an animation where the taskbar items slide to the
left. Also, there should be more legibility with active and inactive windows … it's hard to tell which is active or
not, even in dark mode." Mockups: https://claude.ai/artifact/8FGLNKA4sNE6XfoH4RY9Us. The user picked **C** (fill +
semibold + long accent line on the active window; dimmer labels and a short gray line on the others), **window-title
mode only** (the icon-only bar keeps today's lines). Two parts, one commit each.

### A. Alignment change slides
- Turning **Center taskbar items** off slides the whole row (launcher, phone, dividers, app/window/overflow
  buttons) from its centered spot to its start spot (8 dp lead, Rev 4 A); turning it on slides it back. Bottom bar:
  along x (RTL mirrored); side bars: along y (center ↔ top). Every monitor's bar slides.
- Motion: one translation of the row, `motionTime(500)` with the emphasized decelerate curve used by the drawer /
  overview motion in this file (no new curve); reduced motion or animations off: instant, as today. No per-button
  motion, no fade, no bounce, no relayout per frame (translation only).
- The rebuild path may stay (Rev 4 A: rebuild + close an open drawer), but the new row must **not paint one frame**
  at its final spot before the slide: its first painted frame is at the old row's position. Take the old row's start
  from the old bar's stored allocation (`allocation.x1`/`y1` plus its translation; never `get_allocation_box()`,
  never `get_preferred_*` on a uiGroup child) and the new start from `_rowLead()` with the old row's length (the
  same buttons and widths). If the new row's length differs at the end (an app added mid-toggle), the slide still
  ends at the new layout's real spot (translation → 0).
- The slide offset is its own term: it must not fight the work-area centering already in `row.translation_x`
  (`_queueOverflow` sets it when centered) or pixel shift on `_content`. Overflow math, icon geometry (minimize
  targets), drop positions and tooltips use the resting spot; `queueIconGeometry()` again when the slide ends.
- Interrupt: toggling again mid-slide starts from the current on-screen spot (no jump); disable(), a rebuild for
  another reason, a monitor change, fullscreen, auto-hide stash and the bar being destroyed mid-slide stop it
  cleanly (no stale timeline/later, no CRITICAL).
- Probe (`taskbarAlignment`, extend it): with animations on, set the key off and sample the launcher's on-screen x
  over frames: first frame within 2 px of the centered x, strictly decreasing (LTR) to 8 dp × scale, ends within
  300–700 ms; then on again (increasing back to centered). Same on a left side bar along y. No "Can't update stage
  views", no CRITICAL. With `enable_animations` false: one-step change.

### B. Active window stands out (window-title mode only)
Applies to labeled window buttons (`TaskbarWindowButton` in labeled mode) on the bottom bar. Icon-only app buttons
(combined mode, titles off, side bars) are unchanged.
- **Focused** window button (`window-focused`, existing class and focus handler):
  - fill: dynamic `secondaryContainer`; static dark `#4a4458`, light `#e8def8`; hover/pressed =
    `st-mix(<label color>, <fill>, 8%)` / `12%` (dynamic: the existing `hover()`/`pressed()` helpers);
  - label: `font-weight: 600`, dynamic `onSecondaryContainer`; static dark `#e8def8`, light `#1d192b`;
  - indicator: **24 px** (CSS, St scales it) long, dynamic `primary`; static `-st-accent-color` (both themes).
- **Not focused, running**: no fill (hover as today); label dynamic `onSurfaceVariant`, static dark `#cac5ce`,
  light `#49494f` (the launcher glyph colors); indicator 12 px, dynamic `outline`, static dark `#939099`, light
  `#79767f` (today's minimized line colors).
- **Minimized**: label as not focused; indicator 6 px `outline` / same static colors (unchanged).
- The labels must keep ≥ 4.5:1 contrast on the bar surface in light and dark for every wallpaper palette (dynamic
  and static); unit-test it in the dynamic-color test for a few seeds.
- Width changes go through the existing indicator path: the 12 ↔ 24 dp change on focus eases with the existing
  indicator width motion (no new timeline if one fits; otherwise 200 ms standard), the launch bounce still starts
  from the current width, and Rev 5's plate gap is unchanged. Focus change never relayouts the row: the label's
  semibold weight must not change the button's width; reserve it (measure the label's preferred width at weight
  600 for both states, or keep the button's width from the 600 measurement) so the row does not shift when focus
  moves. Large Text holds.
- Probe (`taskbarWindowTitles`, extend it): two labeled windows; focus A → A's indicator width 24 dp × scale and
  B's 12; focus B → swapped; every button's x unchanged across the focus switch (within 0.5 px: a focus change may relayout once, which can round a sub-pixel float residue, but no button moves visibly); labels' colors differ
  between focused and not. Shots at scale 1, 1.667, 2, Large Text, light and dark, compared with board C.

### Rev 6 known limits (final review, 2026-12-01; accepted for 1.0 Beta 4.1)
- Focused title contrast is ≥ 4.5:1 at rest; on hover/press the 8 %/12 % state mix can drop it to ~3.7:1 with some
  Medium-contrast palettes (same state-layer rule as every other Andromeda button).
- With animations off, a near-full labeled row whose fit changes at the 8 dp start inset can take two paints
  (old fit, then the new one).
- A window title that changes during the 500 ms slide can shift the centered destination; the slide then jumps to
  the new path instead of re-basing from the painted position.
- Opening an app, window, overflow or phone menu (or a pinned preview) during the slide snaps the row to its
  destination first; hover previews and the bar menu let it finish.
- A focus change relayouts the row once (label weight change); positions move by at most a sub-pixel residue.

## *Rev 7* Lock screen keeps the top bar with a side taskbar (user, 2026-12-01, Beta 4.1.7)

The user: "the top bar is gone in the lock screen", every time, with the taskbar on the right. Rev 3 raises
`screenShieldGroup` above the monitor's top bar so a side rail can sit above its panel and below the shield. The
stock order is shield below `panelBox`, so in `unlock-dialog` the lock screen covered the top bar.
- The shield is raised above the top bar only in the `user` session. `Taskbar._syncStacking(actor)` takes the side
  branch only when `Main.sessionMode.currentMode === 'user'`; otherwise it puts the actor just below the shield
  (the bottom-bar branch).
- On every session mode change where `interactive` flips (`TaskbarFeature._syncSession`): leaving `user` calls
  `_restoreBarStacking()` first (shield back to its stock place, below `panelBox`), then each bar re-syncs itself and
  its `_edge` actor (below the shield). Returning to `user` re-syncs each bar and its `_edge` (side bars raise the
  shield above the top bar again, as before). Add `Taskbar.syncShieldStacking()` for that.
- Order on the lock screen: side rail and edge < shield < `panelBox`. The rail never paints over the lock screen,
  including during the shield's slide.
- Probe: the new `lockTopBar` step (lock area) runs with the taskbar at the bottom and then at `right` (probe
  settings only), and checks: locked, top bar painted (mapped, paint opacity > 0, no translation), `panelBox` above
  the shield, and for the side case the rail below the shield; after unlock, the side rail is above the top bar
  again (Rev 3 order).

## *Rev 8* Side bar not centered: drawer opens beside the launcher (user, 2026-12-01)

User: "When taskbar is set to left or right and taskbar alignment is not centered, the app drawer should
be next to the app drawer button, just like if the taskbar was positioned at the bottom with no center
alignment." Rev 4 A left side bars unchanged (drawer vertically centered); this replaces that line.

- **Placement**: left/right bar with `taskbar-centered` off: the sheet's **top edge** lines up with the
  launcher slot's top edge, i.e. `y = bar.y + bar._contentInset + 8 dp` (the same start as the column,
  Rev 4 A), using resting values (not pixel-shift or autohide translation). Clamp so the sheet stays in
  the work area: `y = min(start, area.y + area.height − 8 dp − height)`, then `max(area.y, y)`; round to
  a whole px. x, width, height (min(800 dp, ¾ monitor height, work-area height − 16)), clip, scrim,
  slide along x and gestures are unchanged. Centered, and bottom bars: unchanged.
- **Code**: `sideDrawerGeometry(monitor, area, bar, edge, width, scale, startY = null)` in
  `lib/taskbarGeometry.js` takes the launcher start (`null` = centered, today's math). The taskbar feature
  gets `getSideRowStart(monitorIndex)`: the stage y of the column's leading edge
  (`_restingRect.y + _contentInset + TASKBAR_START_INSET * scale`) for a side bar that isn't centered,
  else `null`. `appDrawer.js _position()` passes it through. The drawer already re-runs `_position()` on
  open and a key change closes it (Rev 4 A), so no new signal is needed.
- **Checks**: `tools/app-drawer-test.js` side-geometry cases at scale 1 and 2: start-aligned y equals the
  start; a start too low is clamped to the work area bottom − 8; `null` keeps the centered result. Probe
  `taskbarAlignment`: for left and right, start-aligned and centered, open the drawer through the launcher
  and check the sheet's allocated y (start: within 1 px of the launcher's allocated top; centered:
  `area.y + (area.height − height) / 2`) and its bar-facing x 8 dp from the bar. `PROBE_MODE=shots`
  saves `taskbar-rev8-<edge>-drawer.png` (start-aligned).

## *Rev 9* Side bar: launcher in the corner (user, 2026-12-02)

A design review (fable-solver, 2026-12-02) found the Rev 3 corner over a side rail dead: `Taskbar.vfunc_pick`
clips the rail out above `_contentInset`, and the padded `Main.panel` under it has no action, so a click in the
56 × 36 dp patch does nothing. The patch shows as a lavender notch next to the black (maximized) top bar, and in
autohide the clock (left bar) or Quick Settings (right bar) waits 56 dp off an empty corner. Mockups:
https://claude.ai/artifact/TbHfpMmWi1gq8WcDFKwBzX (rows Today, A, B). The user chose **A, launcher in the corner**,
with the launcher pinned in **both** alignment modes ("Center taskbar items" stays, and on a side bar it moves
only the apps, as on a ChromeOS side shelf). This overrides, for side bars only, spec 24 Rev 26 "side bars stop at
the top bar, corners stay clock/QS" on the rail's side; the opposite corner keeps the clock or Quick Settings.
Bottom bars: nothing changes.

- **Row origin**: a side bar's row ignores the top bar. `_contentInset` is 0 for every bar (side bars included, on
  every monitor, with or without a spec 84 secondary top bar); remove what that makes dead (the
  `_panelContentInset()` re-sync, the fullscreen "keep its row in place" guard, the pick clip), but keep
  `_syncPanelInset()` (Rev 3 panel padding: clock/desk pill start 56 dp in on a left bar, status/QS end 56 dp in on
  a right bar; unchanged, also in autohide) and the Rev 3 dark-text region trim.
- **Launcher**: on a side bar the launcher slot's leading edge is **8 dp (`TASKBAR_START_INSET`) below the bar's
  top edge** in both modes; slot and pill sizes unchanged. On the primary monitor it now sits beside the top bar.
- **Not centered** (side): the whole row is start-aligned from that 8 dp lead, as Rev 4 A, just 36 dp higher on a
  monitor with a top bar. Phone slot, divider, apps, overflow button follow the launcher at today's spacing.
- **Centered** (side): the launcher stays at the 8 dp lead; the **group** (phone slot, divider, apps, overflow
  button, in today's order and spacing) centers on the bar's full length:
  `groupStart = max(launcherEnd, round((barLength − groupLength) / 2))`, where `launcherEnd` is the launcher
  slot's trailing edge (bar coordinates, resting values) and `barLength` the rail's full height. When the group
  doesn't fit after `launcherEnd`, overflow kicks in as today. `_rowLead` (or one helper beside it) stays the
  single source for this offset; use it in every place that today assumes one contiguous row (drop index,
  icon bounds / minimize geometry, `alignmentFrom` seeding, overflow). The space between launcher and group is
  bar background (no app or launcher hit zone, still a drop target as the bar is today).
  Implementation is Codex's choice (e.g. a non-reactive, unpickable spacer slot after the launcher, sized in the
  existing deferred overflow/later pass), with the AGENTS.md rules: never size from allocation or
  `notify::width/height`, no JS margins on St widgets, whole px, scale by `scale_factor`.
- **Alignment slide** (Rev 6 A): toggling centering on a side bar slides the group only; the launcher stays.
  Same duration and curve as today.
- **Overflow budget** (side): the span is the rail's full height (`this.height`), not capped by the work area:
  `budget = this.height − (TASKBAR_START_INSET + 73 + (phone ? 64 : 0) + divider) × scale` in both modes.
  If the `area.height` cap turns out to guard another case, keep it for that case only and say so in the report.
- **Hit zones** (Rev 26 lazy click, side bars): not centered, one target list with `leadEdge = 0` (the launcher's
  zone runs from the bar's top edge, i.e. the screen corner, across the full bar thickness). Centered, the
  launcher alone gets `edgeHitZones([launcher], thickness, 0)` (zone = bar top → launcher slot end), and the group
  gets its own `edgeHitZones` call with `leadEdge = null` as a centered row does today; the gap between them picks
  the bar, not a target. `vfunc_pick` picks the bar's whole rect (no inset box, no clip).
- **Drawer** (Rev 8, side bars): `getSideRowStart()` returns the launcher's top (`_restingRect.y +
  TASKBAR_START_INSET × scale`) for **every** side bar, centered or not, so the sheet always opens beside the
  launcher, top-anchored. The clamp's top becomes `area.y + 8 dp` for side bars:
  `y = max(area.y + 8 dp, min(start, area.y + area.height − 8 dp − height))`, rounded. On the primary monitor
  that puts the sheet's top 8 dp below the top bar; on a monitor without one, level with the launcher. x, size,
  clip, scrim, motion and gestures unchanged; bottom bars unchanged. `null` stays supported in
  `sideDrawerGeometry` (unit tests).
- **Autohide / fullscreen / lock / overview**: no new behavior. The edge strip already covers the full height, so
  a flick into the corner reveals the rail with the launcher under the pointer. Rev 7 stacking unchanged.

### Checks
- Unit (`tools/app-drawer-test.js`): side cases at scale 1 and 2: start above `area.y + 8` clamps to
  `area.y + 8`; a start too low clamps to the bottom − 8; `null` keeps the centered result. If the group offset
  math lives in `lib/taskbarGeometry.js`, unit-test it too (fits; doesn't fit → `launcherEnd`).
- Probe, left and right, centered and not, at `PROBE_SCALE=1`, `1.6666667` and `2` (`MONITOR=2560x1600`):
  - the launcher's allocated top is the bar's top + 8 dp (±1 px) on the primary monitor;
  - centered: the group's center is within 1 px of the bar's center (or the group starts at `launcherEnd`);
  - `get_actor_at_pos(Clutter.PickMode.REACTIVE, x, mon.y + 0.5)` at the rail's screen corner
    (`mon.x + 0.5` left, `mon.x + mon.width − 0.5` right) returns the launcher or a descendant; a click there
    opens the drawer. This replaces the Rev 26 step-6 corner assertion for side bars; the bottom-bar part and
    the opposite-corner assertion stay as they are;
  - the drawer's allocated y is `area.y + 8 dp` (±1 px) on the primary for both modes (updates the Rev 8 check);
  - Rev 3 checks still hold (panel padding = bar width, restored after bottom/disable; rail above `panelBox`).
  - `PROBE_MODE=shots`: `taskbar-rev9-<edge>-corner.png` (top 400 × 200 crop on the rail's side), desktop and
    maximized window.
- No `JS ERROR`, `CRITICAL`, `-nan` or "Can't update stage views" in the shell log.

## *Rev 10* Shield restore after a side rail (sweep, 2026-12-02)

The full sweep found `lockTopBar` failing after `fullscreenGuard`: on the lock screen the shield was above the panel
box, so the top bar was hidden (also on master before Rev 9). Cause (logged uiGroup order on every restack): Rev 3/7
raised the shield above the top bar for a side rail and remembered the actor just below it, `_shieldSibling`. The app
drawer then restacks itself just below the raised shield (`AppDrawer.syncStacking`), i.e. above the panel box, so
`_restoreBarStacking()` put the shield back above that neighbor, still above the panel box, and it stayed there
through disable/enable.
- `_restoreBarStacking()` puts the shield directly below `panelBox` (stock order) whenever the actual uiGroup order has it
  above the panel box, whether or not the taskbar raised it (`_raisedShield` only records ownership); `_shieldSibling`
  is gone.
- After a restore the bars re-sync below the shield (existing), and `_syncSession` now also calls the drawer's
  `syncStacking()`, as the rebuild path already does.
- Probe `lockTopBar` starts from a bottom bar, switches to a left rail, re-syncs the drawer and checks it now sits
  between the panel box and the raised shield, switches back to bottom, then checks the shield is below the panel box
  before the existing lock checks. The unit fixture starts with the drawer just below the shield (fails on the old code).
