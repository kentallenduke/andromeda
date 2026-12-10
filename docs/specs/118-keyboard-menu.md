# 118 Keyboard menu

## Goal

Replace the stock input-source menu (the top-bar `en` chip's menu) with the Googlebook's
Keyboard menu: a titled panel with one rounded row per input source, the current source
filled with the accent color, and the two actions as icon buttons in the header.
Mockup: board "A · Googlebook Keyboard panel" (light) and "A in dark style, 4 sources incl. IBus"
in https://claude.ai/artifact/HQJavC4xoP2MMPeXepNmvJ (user pick, 2026-12-09).

Today the stock menu shows its radio dots below the labels, puts names and short codes at the top
of tall rows, marks the current source with a dot only, and uses Title Case actions.

The values come from the Android 17 large-screen input method switcher (AOSP
`frameworks/base/packages/SystemUI/src/com/android/systemui/inputmethod/ui/composable/`
`LargeScreenImeSwitcherMenuContent.kt` and `ImeSwitcherMenuList.kt`, `LayoutSpecsDefaults.largeScreen`).

## Behavior

1. **Panel.** The menu box gets the class `andromeda-keyboard-menu` and is a panel, not a unified
   menu: add the class to `PANEL_CLASSES` in `lib/menuOwner.js`. Width 320, radius 36,
   padding `14px 0`, panel color, the panel soft shadow (`addSoftShadow(box, {radius: 36})`).
   It keeps the stock anchoring under the chip.
2. **Header.** First row, 50 tall, padding `0 14px 0 30px`. Title "Keyboard" (16 px, weight 600,
   panel text color) fills the row. At its end, two 36 px round icon buttons with a 4 px gap:
   - "Show keyboard layout" (`andromeda-keyboard-symbolic`, 20 px, loaded as `features/screenCapture.js` loads its settings icon) activates the stock
     `_showLayoutItem`;
   - "Keyboard settings" (`andromeda-settings-symbolic`, 20 px) activates the stock
     "Keyboard Settings" action item.
   Each button has that text as its accessible name and tooltip-free hover (state layer:
   panel text at 8 %, 12 % pressed). Both are visible only while `Main.sessionMode.allowSettings`
   is true (the stock rule for those items); on the lock and login screens the header shows the
   title alone. The header row is not reactive and doesn't activate; the buttons take keyboard
   focus in the menu's focus chain.
3. **Source rows.** 8 px below the header, one row per source, 2 px apart. Each row: 14 px from
   the panel's left and right edges, at least 52 tall, padding `4px 14px 4px 6px`, radius 20,
   tile color. Content, start to end:
   - the short name in a 24 px box with margins `8px 16px 8px 8px`, centered, weight 700, shown
     upper-cased (`toLocaleUpperCase()`); 11 px for one or two grapheme clusters, 9 px for three,
     8 px for more (stock `_getGraphemeClusters`). It follows the source's `changed` signal.
   - the display name, 14 px weight 600, one line, ellipsized at the end, vertically centered.
   - for the current IBus source only: a subtitle under the name, 12 px weight 500, 0.4 px letter
     spacing, upper-cased: the label of the checked RADIO sub-property of the engine's
     `InputMode` property (Mozc: "HIRAGANA"). No subtitle when there is none. It updates when the
     stock indicator rebuilds its property section.
   No radio ornament. The current source's row is filled with the accent (`primary`) and its
   text is `onPrimary`; other rows use the tile color and panel text. Hover / focus / press: the
   row's own ink at 8 / 8 / 12 % over its fill. Keyboard focus also draws the project's usual
   2 px focus ring. Rows of a locked or external source stay insensitive at 50 % opacity.
4. **IBus properties.** When the current source has IBus properties, the stock property section
   stays below the rows, after a 16 px gap and without the stock separator. Its rows use the same
   shape as source rows at 48 px min height (tile, radius 20, 2 px apart, 14 px side margins,
   padding `0 16px`, 14 px weight 400); radio and check ornaments stay on those rows, switches
   stay switches, submenus stay submenus.
5. **Removed.** The separator above the actions and the two stock action rows are hidden (they
   stay in the menu so the header buttons can activate them, and so disable() can show them).
6. **Chip.** Unchanged: the chip keeps the shared top-bar chip look, including the chip-highlight
   color while its menu is open.
7. **Colors.** `features/dynamicColor.js` emits the panel, tile, accent and ink rules for
   `.andromeda-keyboard-menu` in both menu schemes (the `.andromeda-menus-light` pair, as for
   `andromeda-desk-label-menu`). `stylesheet.css` holds no-palette fallbacks in the same
   neutral grays the desk label menu uses.
8. **Scale and text.** Every size above is CSS px. Row heights are minimums so Large Text grows
   the rows. RTL mirrors the row (badge on the right) and the header (buttons on the left).

## Lifetime

New feature `features/keyboardMenu.js` (`KeyboardMenuFeature`), registered in `extension.js` as
`keyboard-menu` with modes `['user', 'unlock-dialog', 'gdm']`; always on, no key (see "Simpler
preferences" in README). It works on `Main.panel.statusArea.keyboard` and does nothing if that
indicator is missing.

- enable(): add the box class and shadow, insert the header item at the top, hide the stock action
  separator and rows, override the indicator's `_addSourceIndicators` and `_buildPropSection`
  on the instance (wrap the stock method, then restyle its items), then call the indicator's
  `_keymapChanged()` so the stock code rebuilds the rows through the wrappers and marks the
  current source.
- Current-source marking: wrap each restyled item's `setOrnament` on the instance so DOT means
  "current" (a style class `andromeda-keyboard-current`, ornament hidden) and NO_DOT clears it.
- disable(): delete the instance overrides, remove the header, the shadow, the class and the
  hidden state of the stock action rows, then call `_keymapChanged()` again so the stock code
  rebuilds its own rows with ornaments. Nothing else to undo, since every restyled row is
  destroyed by that rebuild.

## Check

- Unit: a pure helper in `lib/` for the badge size from the grapheme count and for picking the
  `InputMode` subtitle from a property tree (plain JS objects in the test).
- Probe step `keyboardMenu` (add to `tools/probe/coverage.json` with the feature file): set
  `org.gnome.desktop.input-sources sources` to `[('xkb','us'),('xkb','fr')]` through `Gio.Settings`
  in the probe's private keyfile backend and restore it after; wait for the chip; open the menu;
  verify the box class, width 320 at scale 1, two source rows, the current row carrying
  `andromeda-keyboard-current`, the header buttons visible in the user session, the stock action
  rows hidden, no visible ornament; activate the French row and verify the current class moves;
  close; disable and re-enable the feature and verify the stock rows come back with ornaments and
  then the restyle returns. `PROBE_MODE=shots` saves `keyboard-menu.png`. Run at
  `PROBE_SCALE=1`, `1.6666667` and `2` with `MONITOR=2560x1600`, plus `PROBE_TEXT_SCALE=1.5`, and
  once with `SESSION_MODE=gdm` (title only).
