# 119 Accessibility menu

## Goal

Turn the top-bar accessibility menu (and, since 2026-12-09, the login screen's) into the same Googlebook panel as the Keyboard menu (spec 118):
a titled panel with a settings button in the header and one connected list of rows, each with an
icon, the feature's name and its switch.
Mockup: option "A · Googlebook panel" in https://claude.ai/artifact/MH92oKysENydq67WaXM6i6
(real nested-shell screenshots, user pick, 2026-12-09).

Today the stock menu is a plain switch list with no title and no icons, and "Accessibility
Settings" is a text row under a separator.

The Googlebook has no accessibility chip in its top bar. The values come from its top-bar camera and
microphone popup (Android 17 SystemUI `statusbar/quickactions/av/ui/compose`: panel radius 36,
`DrillInButtonColumn` rows 2 dp apart with 20 dp outer and small inner corners, list items on
`surfaceContainer`) and from spec 118, so the two menus read as one family.

## Behavior

1. **Panel.** The menu box gets the shared panel look (see "Shared panel" below) and the class
   `andromeda-a11y-menu`: width 360 (fixed, also with Large Text), radius 36, padding `14px 0`,
   panel color, the panel soft shadow. It keeps the stock anchoring under the chip.
2. **Header.** The shared header: title "Accessibility" and one 36 px icon button,
   "Accessibility settings" (`andromeda-settings-symbolic`, 20 px), which activates the stock
   "Accessibility Settings" action item. The button shows only while `Main.sessionMode.allowSettings`
   is true, so the lock screen shows the title alone.
3. **Rows.** The ten stock switch rows keep their order, labels, switches and behavior (each still
   writes its own setting, and settings changed elsewhere still move the switch). Each row:
   - 14 px from the panel's left and right edges, 2 px below the row above (8 px below the header),
     at least 52 tall, padding `0 16px 0 18px`, tile color;
   - one connected list: radius 4, except the first row's top corners and the last row's bottom
     corners, which are 20;
   - start to end: a 20 px icon, 16 px gap, the label (14 px, weight 500, one line, ellipsized at
     the end, filling the row), then the stock switch, unchanged;
   - icons, in stock order: High Contrast `andromeda-contrast-symbolic`, Zoom
     `andromeda-zoom-symbolic`, Large Text `andromeda-large-text-symbolic` (these three from the
     extension's `icons/`), Screen Reader `accessibility-screen-reader-symbolic`, Screen Keyboard
     `andromeda-keyboard-symbolic` (extension), Visual Alerts `accessibility-visual-alerts-symbolic`,
     Sticky Keys `accessibility-sticky-keys-symbolic`, Slow Keys `accessibility-slow-keys-symbolic`,
     Bounce Keys `accessibility-bounce-keys-symbolic`, Mouse Keys
     `accessibility-mouse-keys-symbolic` (themed icons the Shell ships);
   - while a row's switch is on, the row has the class `andromeda-a11y-on` and its icon takes the
     accent (`primary`); off, the icon uses the panel text color. It follows the switch's
     `notify::state`, so it tracks both clicks and outside setting changes;
   - hover and focus put the row's text color at 8 % over the tile, press at 12 %; keyboard focus
     also draws the 2 px focus ring that spec 118 rows use. No ornament shows.
4. **Removed.** The separator and the stock "Accessibility Settings" row are hidden and stay hidden
   when the stock code updates them on session changes. They stay in the menu so the header button
   can activate the row and disable() can show both again.
5. **Chip.** Unchanged, including when the stock code shows it (always-show setting or any
   feature on) and its place in the bar.
6. **Colors.** `features/dynamicColor.js` emits the panel, tile, text, accent and state-layer rules
   in both menu schemes, through the shared panel rules plus the `andromeda-a11y-on` icon rule.
   `stylesheet.css` holds the no-palette fallbacks, in the same neutral grays as spec 118.
7. **Scale and text.** Sizes are CSS px, with font sizes in pt like spec 118 (14 px = 10.5pt) so
   Large Text scales them. Row heights are minimums: a row grows only when its text needs more than 52 px. The panel stays
   360 wide, and long labels ellipsize. RTL mirrors each row (icon on the right, switch on the left)
   and the header (button on the left).

8. **Short screens (Rev 2).** The panel is about 624 px tall before popup chrome. When it doesn't
   fit the work area, the header stays put and the rows scroll inside the panel (see "Scrolling,
   Rev 2"). When it fits, nothing changes.
9. **Other extensions.** Only the ten stock switch rows are restyled; a row another extension adds
   to this menu stays stock. Enable records each row as it is styled, so disable undoes exactly
   what was done.

## Login screen (added 2026-12-09, user request)

The login screen has no panel `a11y` indicator. Its accessibility button belongs to the login
dialog (stock `A11yMenuButton`: a `QuickSettingsMenu` holding a two-column grid of the same ten
`QuickToggle`s, in the same order), and `features/loginScreen.js` `_moveA11y()` already moves that
button into the top bar. That menu gets the same panel as the session menu:

1. While moved, the menu box loses the stock `quick-settings` class (so Quick Settings rules don't
   apply; restored on undo) and gets the shared panel with `andromeda-a11y-menu`, title
   "Accessibility" and no header button (the login screen has no settings).
2. The stock toggle grid (`menu._grid`) is hidden. In its place come ten switch rows
   (`PopupSwitchMenuItem`) built from the stock toggles in grid order: each row's label is the
   toggle's `title`; its switch `state` is bound both ways to the toggle's `checked`, and its
   `reactive` to the toggle's `reactive` (Large Text follows its key's writability). The stock
   toggles stay the owners of the settings, so a row writes its setting exactly as the tile did.
3. The rows look and behave exactly like the session rows (icons, connected corners, child-surface
   fill, `andromeda-a11y-on`, state layers, focus ring, keyboard navigation); both use one shared
   row helper in `lib/`, not two copies.
4. Undo (in `_restoreA11y()`, before the stock state is put back, and when the dialog dies):
   destroy the rows and their bindings, show the grid again, undo the panel and put back the
   `quick-settings` class.

## Shared panel (refactor of spec 118, no visible change to the Keyboard menu)

The Keyboard and Accessibility menus share one helper, `lib/menuPanel.js`, extracted from
`features/keyboardMenu.js`. 119 owns the extraction (agreed with the 118 session, 2026-12-09).
`keyboardMenu.js` switches to it in the same commit, and the Keyboard menu looks and behaves exactly
as before.

- Panel: the box gets `andromeda-menu-panel` (radius 36, padding, panel color, no border) and the
  menu's own class (`andromeda-keyboard-menu` 320 px, `andromeda-a11y-menu` 360 px). The popup actor gets
  `andromeda-menu-panel-popup` (`min-width: 0`, so stock `.popup-menu`'s 15em doesn't widen the
  panel under Large Text). The soft shadow is added (`addSoftShadow(box, {radius: 36})`).
  It is in `PANEL_CLASSES` in `lib/menuOwner.js` as `andromeda-menu-panel`, replacing
  `andromeda-keyboard-menu` there.
- Header: a non-reactive `PopupBaseMenuItem` (`andromeda-panel-header`, 50 tall, padding
  `0 14px 0 30px`, mirrored in RTL) with the title (`andromeda-panel-title`, 12pt, weight 600) and
  icon buttons (`andromeda-panel-button`, 36 px round, `andromeda-panel-icon` 20 px, state layer 8 %
  hover and focus, 12 % pressed, focus ring). Each button has its text as accessible name and
  activates a given stock menu item. All buttons follow `Main.sessionMode.allowSettings`.
- Kept-hidden rows: hide a list of stock rows and re-hide them on `notify::visible`; on undo,
  disconnect and set the visibility the caller passes.
- Row base: the stock row gets `andromeda-panel-row` (side margins 14, transparent, no padding,
  border or background image) and paints on a child box, `andromeda-panel-row-content`: tile
  color, radius, state layers (`row:hover > content` …) and the focus ring. In the headless user
  session a stock `.popup-menu-item` resolves its palette fill but paints none, so the fill can't
  sit on the row itself (found on spec 118, commit c6165b6a2). Each menu adds its own shape classes
  (keyboard source rows: radius 20 and their padding; `andromeda-a11y-row` with the connected
  corners above). The a11y content box holds the inserted icon, the stock label and the stock
  switch bin; disable() moves them back to their stock places.
- Undo: one call removes the header, shadow and classes and restores the kept-hidden rows.
- `features/dynamicColor.js` emits the shared rules once for `.andromeda-menu-panel` in both
  menu schemes. The keyboard-only rules (current source, badge, properties) and the a11y-only rule
  (`andromeda-a11y-on` icon) stay in the feature's own selectors.

## Scrolling (Rev 2, 2026-12-09, user request)

Before Rev 2, a work area shorter than about 680 logical px (1920x1080 at 200 %) cut off the bottom
rows. Both accessibility panels (session and login screen) now scroll their rows instead.

1. `addMenuPanel()` takes an option `scrollRows`. With it, the panel puts the rows after the header
   into an `St.ScrollView` (`andromeda-panel-scroll`, plus the stock `vfade` class for the edge fade)
   holding a vertical `St.BoxLayout`, between the header and the end of `menu.box`. The horizontal
   policy is `NEVER`, the vertical `AUTOMATIC`, with `overlay_scrollbars` so the scrollbar takes no
   width and the panel stays 360. Only the accessibility panels pass it; the Keyboard menu doesn't,
   so its actor tree and pixels stay as they are.
2. The rows are moved, not rebuilt. Each moved row keeps its menu registration (its `activate`,
   `active` and key-focus wiring from `addMenuItem`). Undo puts each row back at its saved index in
   `menu.box` in reverse order, then destroys the scroll view. Hidden stock rows (separator, settings
   item) stay where they are.
3. Height: the session menu already gets the stock `max-height` from `PanelMenu.Button` on open
   (work area of the primary monitor, minus the menu's margins, in CSS px). The login-screen
   button is an `St.Button`, so its panel sets the same `max-height` on `menu.actor` each time it
   opens, computed the same way from the work area of the monitor the button is on, and clears it
   on undo. No constant heights. Fix 2: both panels share one cap on the BoxPointer, measured
   from where the menu opens (source bottom plus `-boxpointer-gap`) to the work area's bottom, and
   recomputed before the next redraw whenever the pointer's allocation, the work areas or the theme
   context change while the menu is open, because GNOME emits `open-state-changed` before layout
   and right after a geometry change (lock, taskbar rebuild) those inputs are stale. The login
   pointer gets the stock panel-menu bottom margin (1.75em) so its panel keeps the session's gap.
4. When the rows fit, the scroll view's natural height equals the rows' height and nothing scrolls:
   the panel looks and measures as in Rev 1.
5. Keyboard: when a row gets key focus, `ensureActorVisibleInScrollView()`
   (`misc/animationUtils.js`) scrolls it into view, so arrowing down from the header reaches Mouse
   Keys and arrowing back up returns to High Contrast with each focused row fully visible.
   Scrolling with the wheel or touchpad works as in other St scroll views.
6. Row fills, corners and state layers are descendant selectors under the panel, so they still
   apply inside the scroll view. The bottom panel padding (14 px) stays outside the scroll view.

## Lifetime

New feature `features/accessibilityMenu.js` (`AccessibilityMenuFeature`), registered in
`extension.js` as `accessibility-menu` with modes `['user', 'unlock-dialog']`. These are the modes
whose stock panel has the `a11y` indicator. The login screen's menu is restyled by
`features/loginScreen.js` (section "Login screen"), which already runs there. Always on, no key: add it to the always-on list in `_featureKey()` (see "Simpler
preferences" in README). It works on `Main.panel.statusArea.a11y` and does nothing if that
indicator is missing.

- enable(): apply the shared panel and header, keep the separator and settings row hidden, then
  for each stock `PopupSwitchMenuItem` (in menu order) add the row classes, insert the icon
  before the label, and connect the switch's `notify::state` (with `connectObject(..., this)`).
- disable(): disconnect, destroy the inserted icons, remove the row classes, undo the shared
  panel (shows the separator and settings row again by `Main.sessionMode.allowSettings`, the
  stock rule).

## Check

- Unit: a pure helper in `lib/a11yMenuModel.js` returns the row's icon spec (file or themed name)
  and its corner class (`first`, `last`, `only` or none) from index and count. Test it in a host
  test like `tools/keyboard-menu-test.js`.
- Probe step `a11yMenu` (add it to `tools/probe/coverage.json` with `features/accessibilityMenu.js`
  and `lib/menuPanel.js`): set `org.gnome.desktop.a11y always-show-universal-access-status` to true
  through `Gio.Settings` in the probe's private keyfile backend and restore it after; wait for the
  chip; open the menu; verify the box classes, width 360 at scale 1, ten rows with
  `andromeda-a11y-row` and an icon each, the first and last corner classes, the settings row and
  separator hidden, the header button visible in the user session; activate the Visual Alerts row
  and verify its switch, its setting and `andromeda-a11y-on` change together, then activate it again
  to restore; close; disable and re-enable the feature and verify that the stock rows come back with
  no icons or classes and the separator and settings row visible, and then that the restyle returns.
  `PROBE_MODE=shots` saves `a11y-menu.png`. The existing `keyboardMenu` step must still pass
  unchanged.
  Then lock the screen the way the existing lock-screen steps do, open the menu in
  `unlock-dialog` and verify the title shows with no button and the ten rows are styled, then
  unlock.
- `SESSION_MODE=gdm`: a separate step, `a11yMenuLogin`, opens the moved login-screen button's menu and verifies
  the box classes (no `quick-settings`), width 360 at scale 1, the title with no button, the grid
  hidden, ten rows with icons and painted content fills, and that activating Visual Alerts flips the
  stock toggle's `checked`, the `visual-bell` setting and `andromeda-a11y-on` together (then
  restores it). Disable and re-enable the login-screen feature's a11y move and verify the stock grid
  menu comes back with no rows and its `quick-settings` class.
- Run both steps at `PROBE_SCALE=1`, `1.6666667` and `2` with `MONITOR=2560x1600`, plus
  `PROBE_TEXT_SCALE=1.5` (panel stays 360, labels fit or ellipsize, nothing clips), and once with an
  RTL `PROBE_LANG` as spec 117 does.
- Rev 2, both steps: on a tall work area, verify the rows sit in the scroll view, nothing
  scrolls (`vadjustment.upper <= page_size + 1`) and the panel height equals the Rev 1 height (sum
  of the header, rows and padding). On a short work area (`MONITOR=1920x1080 PROBE_SCALE=2`, work
  area about 960x508), verify the panel's transformed bottom stays inside the work area, the rows
  scroll (`upper > page_size`), and that moving key focus row by row from High Contrast to Mouse Keys
  (with `navigate_focus` or the row's `grab_key_focus()`) leaves each focused row fully inside the
  scroll view's transformed bounds, then back up to High Contrast. Disable and re-enable: the rows
  return to `menu.box` at their stock indices and the scroll view is gone. The `keyboardMenu` step
  stays unchanged and must pass in the same lanes.
