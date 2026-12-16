# 84 Secondary top bar

> **2026-12-15 (spec 108 Rev 5):** secondary top bars no longer show a desk label.

User request 2026-11-26: with the laptop docked, the laptop's display is the secondary display. Today it
shows only the taskbar: no clock, no status, no Quick Settings, and no desk strip in the overview. The
user chose the minimal top bar on every secondary display (mockup board 2,
https://claude.ai/artifact/824tf6hhouF6DUVsuap6cr#artboard-Recommended; board 3 shows Quick Settings
opening there).

Precedent: ChromeOS shows a status area with the clock and Quick Settings on every display, and its system
tray bubble opens on the display that was clicked. GNOME keeps its top bar on the primary only. Android's
desktop mode on connected displays (AOSP `status_bar_connected_displays`) also gives every display a
status bar. Check that flag against the newest AOSP release tag before quoting it anywhere else.

## Behavior

- **Where:** on every monitor except the primary, in the `user` session mode only (not lock or login).
  Monitors are rebuilt on `monitors-changed`. When the laptop is undocked it becomes the primary, its
  secondary bar goes away, and `Main.panel` takes over as before.
- **Layout:** the Googlebook layout of the primary bar, cut down. It's full width, at the top edge, and
  the same height, font, ink and hover pills as `Main.panel`.
  - Left: the clock exactly as spec `clock-left` shows it ("9:13  Wed, Nov 25", 12/24 h and seconds from
    `org.gnome.desktop.interface`, weather from `clock-left-weather`).
  - Right: one status pill that mirrors exactly what the primary Quick Settings button shows
    (`quickSettings._indicators`), including the battery percentage when shown and indicators that
    other extensions add through `addExternalIndicator()`. Each mirrored icon follows its source's
    `gicon`, `visible` and style classes live (bind the properties; rebuild on child added or
    removed). It never computes status itself.
  - When desks span displays and the desk label is enabled, the label follows the clock (Phase 3).
  - The rest of the panel status area stays on the primary, including the tray, Stash, clipboard,
    Glint, media chip, notifications bell, third-party status-area items and panel overflow.
- **Clock click:** opens the calendar (`dateMenu`) on this display, anchored to this clock.
- **Status pill click:** opens Quick Settings on this display, anchored to this pill (Phase 2). While it is
  open the pill has the primary button's open style.
- **Popups stay singletons.** Opening from a secondary bar moves the one stock menu: its BoxPointer
  source, arrow side and alignment, and its `max-height` from **that monitor's** work area. Closing it,
  or opening it again from the primary, puts everything back on the primary button. Never build a
  second calendar or Quick Settings. Keyboard and gesture opens (shortcuts, spec 25 swipes) stay on the
  primary.
- **Notification banners** stay on the primary (stock), unchanged.
- **Ink and background** work per monitor, using the same rules as the primary (`status-bar`):
  - transparent over the wallpaper with the SysUiScrim (spec 71's strong scrim on busy wallpaper);
  - dark ink when the wallpaper region behind **this** bar wants dark text;
  - opaque when a window on **this** monitor's active desk touches the bar;
  - in the overview, the same light-overview rule the primary uses.
  The wallpaper region is sampled for this monitor's rect, not the primary's.
- **Work area:** the bar reserves its height (struts), so maximized and tiled windows on that display
  start below it, as on the primary. Everything that today assumes "only the primary has a top bar"
  asks one shared helper instead (see Implementation).
- **Fullscreen:** hides on a monitor in fullscreen (`trackFullscreen: true`), and spec 24 Rev 16's
  fullscreen bar slide treats it like the primary's panel. No `disable_unredirect` is held by the bar.
- **Accessibility:** the clock and the pill are real `St.Button`s, focusable, with accessible names
  "Date and time" and "System status". They are not in the primary's Ctrl+Alt+Tab panel order; the
  bar registers as its own focus group.
- **Scale:** heights come from CSS (St scales them), label sizes from their preferred size, and positions
  from the monitor rect rounded to whole px. It must hold at 1, 1.667 and 2, and with Large Text.
- **Key:** `secondary-top-bar-enabled` (b, default true), with no row in preferences. It goes in the
  "Simpler preferences" list.

## Known limits

- Quick Settings (376 px) and the calendar (672 px) keep their stock widths; a secondary display
  narrower than that isn't handled.

## Implementation

- New `features/secondaryTopBar.js`, class `SecondaryTopBarFeature`, registered in `extension.js` as
  `['secondary-top-bar', ['secondaryTopBar.js', 'SecondaryTopBarFeature'], ['user']]` after `status-bar`.
  Add the key to the schema and metadata as AGENTS.md says.
- One `SecondaryBar` (GObject-registered `St.Widget`) per non-primary monitor, added with
  `Main.layoutManager.addChrome(bar, {affectsStruts: true, trackFullscreen: true})`, positioned at the
  monitor's x/y and width. Style class `andromeda-secondary-bar`. Share the panel's existing CSS by adding
  this selector to the rules that size and color `#panel`, `.chromeos-status-bar*` and the clock/pill
  buttons. Don't copy their values.
- **Clock formatting:** factor `ClockPositionFeature`'s format and weather code into a shared helper
  (`lib/clockFormat.js` or exported from `clockPosition.js`). Both bars use one `GnomeDesktop.WallClock`
  and one weather source; no second fetch.
- **Shared top-bar geometry:** `lib/topBars.js` exports `topBarRect(monitorIndex)`, which returns the
  primary's `panelBox` rect or a secondary bar's resting rect, or `null` when that monitor has none. Use
  it at every primary-only assumption the design review found:
  - `features/taskbar.js:1481` and `:3330` (side taskbar's top inset)
  - `features/windowTiling.js:780`
  - `features/osd.js:402`
  - `features/fullscreenBars.js:89` (`_sources`: give a secondary monitor its bar as `panel`) and `:303`
  - `features/magicPointerOverlay.js:441`

  Grep for `panelBox` and `primaryIndex` near "panel" for any others.
- **Ink:** generalize `StatusBarFeature` to per-monitor state (`{monitorIndex, scrim, darkText, busy}`).
  The primary's state keeps driving `Main.panel`'s classes, exactly as today. Each secondary
  bar's state drives the same class names on that bar. One wallpaper decode is shared, and each monitor
  samples its own region. Workspace-switch scrims cover each monitor's `MonitorGroup`, not only the
  primary's.
- **Calendar/Quick Settings move:** a small helper, e.g. `lib/popupAnchor.js`:
  `openOn(menuButton, anchorActor, monitorIndex)` sets `menu.sourceActor` and
  `_boxPointer.setPosition(anchorActor, alignment)`, and sets max-height from
  `getWorkAreaForMonitor(monitorIndex)`. It restores the stock source on `open-state-changed(false)` and
  in disable. `features/calendar.js:58` already re-anchors its BoxPointer; keep its alignment rule.
  Quick Settings hardcodes the primary in `features/quickSettings.js:186`, `:245` and `:308` (style
  warmup max-height), `features/quickSharePanelBase.js:458` and `features/qsQuickNote.js:134`. Each
  of these must use the monitor the menu is open on.
- **Lifecycle:** bars, mirrors, bindings and anchors are destroyed and restored in disable(). Hotplug and
  primary changes rebuild in a Meta later, never in allocation. Nothing is touched inside a map/unmap.

## Phases (one commit each)

1. **Bar and clock:** the shared geometry helper and its call sites, the bar with the clock, the calendar
   opening on the clicked display, per-monitor ink and scrim, struts, fullscreen and hotplug. The status
   pill is not shown yet.
2. **Status pill and Quick Settings:** the mirrored icons, Quick Settings opening on the clicked display,
   and every Quick Settings sub-panel (details pages, Quick Share, quick note, edit mode) sized for that
   monitor. If this phase slips, Phase 1 ships alone; never show a pill that does nothing.
3. **Desks when they span displays** (only when `workspaces-only-on-primary` is false; Andromeda reads
   that mutter key and never writes it):
   - The desk label (spec 69) appears on secondary bars too.
   - The desk-switch popup (spec 42) shows once, on `global.display.get_current_monitor()`.
     `features/deskSwitcher.js:490` `_updateMenu` hardcodes the primary.
   - Verify the overview's desk strip on the secondary display (`desksOverview.js` already patches
     `SecondaryMonitorDisplay`) with a two-monitor probe at 1.667.

## Checks

- Unit: `tools/run-unit-tests.sh && tools/lint.sh`. Add `tools/secondary-top-bar-test.js` for:
  - which monitors get a bar (primary changes and hotplug);
  - `topBarRect` for each monitor;
  - restoring the anchor after open/close and after disable while open;
  - the icon mirror following `visible`/`gicon` changes.
- Probe (new step `secondaryTopBar`, with `MONITOR=2560x1600 MONITOR2=1920x1080` at `PROBE_SCALE=1`,
  `1.6666667` and `2`):
  - a bar exists on monitor 2 only, at its top-left, as tall as `Main.panel` and as wide as the monitor;
  - monitor 2's work area starts below it;
  - clicking the clock opens the calendar inside monitor 2;
  - Phase 2: clicking the pill opens Quick Settings inside monitor 2, fully on screen, and closing it and
    opening from the primary puts it back on the primary;
  - a maximized window on monitor 2 makes that bar opaque and leaves the primary's state alone;
  - fullscreen on monitor 2 hides that bar;
  - removing monitor 2 destroys the bar cleanly;
  - disable with a popup open on monitor 2 is clean;
  - no JS ERROR or CRITICAL.

  Add the step and `features/secondaryTopBar.js` to `tools/probe/coverage.json`. Run `PROBE_MODE=shots`
  once with both monitors to compare against board 2.

## Phase 2 notes

- The status pill also mirrors Andromeda's custom battery drawing, which replaces GNOME's
  icon and percentage label when the battery feature is active. It reuses the current drawing
  state and takes its ink from the secondary bar.
- Quick Share's send panel follows the Quick Settings display through the file chooser.
  Transfer chips, unsolicited receive panels and share panels opened by external apps use the
  primary top bar. The Wi-Fi password prompt also follows Quick Settings. GNOME's session
  confirmations use the current monitor, and the screenshot tool spans all displays.
- GNOME's own secret-agent password dialog (saved-network re-prompts and retries) keeps GNOME's placement.

## Phase 3 notes

- The secondary labels bind their text, styles and arrows to the primary label. Each uses the same
  input handlers, and the shared drop-down builds its live cards for the monitor that opened it.
- With desks spanning displays, the switcher shows only the stock monitor child for the current
  display. The `secondaryDesks` probe covers the secondary overview strip and exercises live
  changes to Mutter's workspace setting in the isolated probe session.

## Rev 1 (2026-11-27): clock pill and digits match the panel

- The clock's checked pill fills the bar (24px inside the 36px bar) like the panel's. St.Button
  centered the clock box at natural height, so the checked style's 6px margins left a 19px pill,
  and its size jumped when the calendar closed. The box now has `y_expand`.
- The bar uses tabular digits (`font-feature-settings: "tnum"`, as stock `#panel` does), so the
  clock is as wide as the panel's and the items after it no longer sit a few px to the left.
- The `secondaryTopBar` probe checks the pill height and the clock width against the panel clock.

## Rev — Status icon scale refreshes (2026-12-07)

Indicators moved out of the primary panel used to retain their scale watches. Removing an indicator
now releases the whole subtree and drops pending refreshes for icons that have left the stage.
Mirrored icons on the secondary bar defer texture swaps until after Clutter updates stage views.
The copies still follow the source icon, fallback, size, and inline style.

## Rev — Rebuilt bars next to a fullscreen window (2026-12-13)

Shell finds a bar's monitor from its transformed box, which is NaN until the first allocation, and then falls back to the
first monitor. Rebuilding the bars with a fullscreen window open could hide the other monitor's taskbar, or bring the taskbar and
top bar back on top of a window that was fullscreen on the second monitor.
- `Taskbar` and `SecondaryBar` return their resting position and size from `get_transformed_position()` and
  `get_transformed_size()` while they have no allocation. Setting `visible` once after `addChrome()` wasn't enough, because
  Shell looks the monitor up again at every visibility update.
- The `taskbar` probe checks both directions with two monitors (`MONITOR2`).
