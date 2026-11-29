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
