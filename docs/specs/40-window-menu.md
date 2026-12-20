# 40. Googlebook window menu (title-bar right click)

User request (2026-11-12): "the right-click menu needs to be redesigned to the Googlebook
style" (screenshot: stock `WindowMenu` over Files: Take Screenshot, Hide, Maximize, Move,
Resize, Always on Top, Always on Visible Workspace, Move to Workspace Right, Close). The user
chose the **stacked pills** layout below over a single card with GNOME's item list.

Replaces the content and look of GNOME's window menu (`resource:///org/gnome/shell/ui/windowMenu.js`,
opened by right-clicking a title bar, Alt+Space, or a CSD app's window-menu request). How and
where it opens stays stock, including `lib/windowMenuAnchor.js`.

## Googlebook menu

Googlebook has no title-bar context menu. Its window menu is the **handle menu**, opened from
the app chip in the window header. The menu shows the app, window modes and actions in
separate pills. See [AOSP `HandleMenu.kt`](https://android.googlesource.com/platform/frameworks/base/+/refs/heads/main/libs/WindowManager/Shell/src/com/android/wm/shell/windowdecor/HandleMenu.kt).

- A column of separate rounded pills, each 218 dp wide, corner radius 26 dp, fill
  `materialColorSurfaceBright`, elevation 1 dp, 2 dp apart. The column has 6 dp padding left,
  right and bottom and the first pill a 4 dp top margin.
- **App pill**, 52 dp: app icon 32 dp (10 dp start margin, 12 dp to the name), app name 14 sp
  single line ellipsized, then a 48 dp chevron button (16 dp padding, expand-less glyph,
  accessible name "Close Menu") that closes the menu.
- **Windowing pill**, 52 dp: a row of 48 dp icon buttons with 14 dp horizontal padding (20 dp
  glyphs). Glyph tint `onSurface`; the button for the window's current mode is *selected* and
  tinted `primary`; hover/focus ripple in `primary` (radius 24 dp). Googlebook's buttons are
  Fullscreen, Split Screen, Bubble, Desktop windowing.
- **More actions pill**: rows 52 dp tall, 16 dp horizontal padding, 20 dp glyph with 16 dp to
  the label, label 14 sp `onSurface`, line height 20 sp, single line ellipsized. Googlebook rows:
  App info, Screenshot, New Window, Manage Windows, Change aspect ratio, Game controls, Restart.
- An **open in browser** pill (single row) at the bottom when relevant.
- Strings: "Screenshot", "New Window", "Manage Windows", "Close Menu".

## Layout (ours)

dp → logical px. Width 218 px for every pill; same column padding/spacing as the source.

1. **App pill**: the window's app icon (`Shell.WindowTracker.get_window_app(window)`, falling
   back to the window's own icon, then the generic application icon) at 32 px, the window's
   app name (fall back to the window title), chevron button that closes the menu.
2. **Windowing pill**, left-aligned buttons in this order, each hidden when it doesn't apply:
   - **Maximize** (glyph: Material "fullscreen"-style frame; accessible name "Maximize", or
     "Restore" when maximized; selected when maximized). Hidden if `!window.can_maximize()`.
   - **Tile left** / **Tile right** (half-screen glyphs, accessible names "Tile left",
     "Tile right"; selected when the window is half-tiled on that side). Use mutter's own
     half tiling (the same result as dragging to the edge / Super+Left/Right). Hidden when the
     window can't maximize.
   - **Always on top** (pin glyph, accessible name "Always on top", selected when above).
     Hidden/disabled under the same conditions stock uses for "Always on Top".
   If every button is hidden, the pill is hidden.
3. **Actions pill**, in order, each hidden when it doesn't apply (Rev 8 removed Manage Windows and Minimize):
   - **Screenshot**: the stock "Take Screenshot" action for this window.
   - **New Window**: `app.open_new_window(-1)` when `app.can_open_new_window()`.
   - **Manage Windows**: when the app has 2+ windows on the current desk and the taskbar is
     enabled; opens spec 36's pinned Manage Windows previews for that app's taskbar button.
   - **Move to desk** › : an expander row (chevron rotates) that opens in place, like spec 36's
     shortcuts expander, listing every other desk by name (`Desks.getName`, "Desk N" fallback),
     in order. Choosing one moves the window there (stock behavior: you stay on this desk).
     Hidden when there is no other desk or the window is on all desks.
   - **Move to monitor** rows, one per direction stock offers ("Move to Monitor Left" etc.),
     only with several monitors.
   - **Show on all desks**: toggle with a trailing check/switch state; stock "Always on Visible
     Workspace" semantics and visibility.
   - **Minimize**: stock "Hide" action; hidden if `!window.can_minimize()`.
4. **Close pill** (single row): "Close", stock close; hidden if `!window.can_close()`.

Dropped from stock: Move and Resize (keyboard move/resize modes; Alt+F7/Alt+F8 still work),
"Move to Workspace Left/Right/Up/Down" (replaced by Move to desk).

Glyphs: 20 px, from the same bundled Material Symbols set and helper the app icon menu (spec 36
Rev 1, `features/taskbar.js` / `lib/appIconMenu.js`) uses. Never icon-theme symbolic icons
(see the Material icons revert).

## Look

- Pill fill: dynamic `surfaceBright` (add the role to `features/dynamicColor.js` if missing;
  fallbacks: dark `#3b383e`, light `#fef7ff`). Text/glyph ink as spec 36 Rev 1's
  (`popupInk.text`). Selected windowing glyph: `primary`. Hover/focus on rows and buttons: as
  spec 36 Rev 1's rows (`surfaceVariant`), round 24 px for the windowing buttons, full pill
  shape (26 px ends) for a single-row pill, 4 px inner corners otherwise as in spec 36.
- Each pill gets the same backing treatment the app icon menu gets today (blur, translucency,
  shadow, Blur UI switch), applied per pill, not to the column; the gaps between pills are
  transparent. No BoxPointer arrow.
- Keyboard: the menu opens with focus on the first actionable item; Up/Down move through
  every item across pills (windowing buttons included, Left/Right move within that row);
  Esc closes. Accessible names on every button.

## Implementation notes

- Patch `WindowMenu.prototype._buildMenu` (or the manager's menu construction) to build this
  layout; restore it in `disable()`. A menu built while the feature is on must still work if
  the feature turns off while it is open; any patched method falls back to stock once off.
- Keep the stock `WindowMenu` class and `PopupMenu` open/close machinery; only the content and
  style classes change, so `windowMenuAnchor.js` and the manager keep working.
- Runs in user session mode only (no window menus on lock/login).
- Files: a new `features/windowMenu.js` (registered in `extension.js`, always on, no settings
  key), `stylesheet.css`, `features/dynamicColor.js` if a role is needed. Unit-test the pure
  parts (item visibility from a window/app description, desk list). Probe: add a
  `window-menu` step that opens the menu for a test window, checks pill count, order, widths
  (218) and that Close closes; no probe runs while prototyping (user rule) — nested demo only.

## Rev 1 — quieter selection, many desks (2026-11-12)

User: "the selection is too strong and we need to be able to handle an edge case where someone
has 16 virtual desks so this dialog doesn't break" (screenshot: Files window menu, light theme,
"Move to desk" with a solid fill and a dark 3 px ring after a mouse click).

**Selection.**
- The 3 px focus ring shows only while the user navigates with the keyboard (arrow keys, Tab,
  or the menu opened from the keyboard: Alt+Space, Menu key). A mouse/touch open or click
  never shows it. Same mechanism the desktop menu uses (`andromeda-desktop-keyfocus` on the
  menu actor in `features/desktopMenu.js`): add an `andromeda-window-keyfocus` class on the
  first key press, remove it on pointer motion/click inside the menu.
- Without the ring, a focused-but-not-hovered row is not filled either: mouse users see only
  hover and press. With keyboard focus, fill `surfaceVariant` + ring as today.
- An expanded "Move to desk" row is not "selected": it keeps the idle pill fill; only the
  chevron rotates (as spec 36's Shortcuts expander).

**Many desks (up to 16, i.e. 15 other desks).**
- The expanded desk list shows at most 5 rows (5 × 52 = 260 px); beyond that it scrolls
  inside the expander (St.ScrollView, vertical only, overlay scrollbar, no horizontal
  scroll), with the rows keeping their 4 px corners. Mouse wheel and touchpad scroll it;
  keyboard Up/Down move through every desk row and scroll the focused row into view.
- The whole menu never extends past the monitor's work area: when expanding would push the
  column off-screen, cap the desk list further (min 2 visible rows) and, if the column is
  still too tall, reposition the menu upward within the work area. Do it from the expander's
  open/close, never from allocation signals.
- Long desk names ellipsize (already).
- Unit test: the desk list for 2, 6 and 16 desks (row count, visible-row cap). Nested demo
  (no probes while prototyping): 16 named desks, menu opened near the bottom of the screen.


## Rev 2 — no blur on menus (user, 2026-11-13)
"No menu blur." Supersedes the "blur, translucency ... Blur UI switch" part of the Look section:
the window menu pills are opaque (`surfaceBright`, fallbacks dark `#3b383e`, light `#fef7ff`) and
keep their per-pill soft shadow; the pills never get `addWallpaperBlur` and the window menu no
longer follows `popup-blur-enabled`. Matches spec 30 Rev 9 (launcher popups and menus opaque) and
the app icon menu, which was never blurred.

## Rev 3 — desktop menu gap and motion (user, 2026-11-13)
The pills are 8 px apart and the menu opens and closes with the desktop menu's motion, through
the same shared CSS rule and motion module as the taskbar, drawer and Phone Link menus. Details
in spec 36 Rev 4.

## Rev 4 — quarter tiling in the windowing pill (user, 2026-11-14)

User, with a screenshot of the Terminal window menu: "we have more tiling options now that we
have quarter tiling, add those to the dialog".

- The windowing pill gets a **second row** of four buttons, same size, spacing, hover/focus,
  selected (`primary` glyph, CHECKED state) and 24 px round as the first row: **Tile top
  left, Tile top right, Tile bottom left, Tile bottom right**, in that order. Row 1 stays
  Maximize/Restore, Tile left, Tile right, Always on top. The pill keeps its width; it
  grows by one row, with the same inner spacing between the two rows as the row padding.
- Glyphs: new bundled `icons/andromeda-tile-<corner>-symbolic.svg` (`top-left`, `top-right`,
  `bottom-left`, `bottom-right`) in the same drawing style as `andromeda-tile-left-symbolic.svg`
  (Material, viewBox `0 -960 960 960`): a 2 × 2 grid of rounded panels with the chosen
  quarter solid and the other three outlined, same stroke width and corner radius as the
  half glyph's outlined panel.
- Action: tile the window to that quarter exactly as a drop into that screen corner does
  (spec 21: quarter of the work area of the window's current monitor, floating rect
  remembered, the 300 ms resize animation, drag-out restores the floating size, unmaximize
  or untile first). Expose this from `features/windowTiling.js` as one public method that
  the drop path also uses (no duplicated tiling code); the window menu calls it after the
  menu's grab is gone, as the half buttons do.
- Selected: the button whose quarter the window currently fills (the feature's remembered
  quarter, or the frame matching `tileRect(area, corner)` within 1 px).
- Shown only when quarter tiling is available: the `window-tiling` feature is enabled,
  `window-tiling-quarters` is on, and the window allows resize and is not fullscreen.
  Otherwise the second row is absent (the pill is one row as today).
- Keyboard: Left/Right move within a row (wrapping within that row); Up/Down move between
  the two rows (same column) and on to the pills above/below as today. Accessible names as
  the labels above.

## Display scale correction (2026-11-16)

218 dp is the minimum pill width, superseding the fixed widths above. All pills share the
column's natural width, measured from their rows and labels, so Large Text grows the menu
instead of clipping its text. The probe checks the minimum, equal widths and that each row
and label's natural width fits its allocation. Desk-list height and work-area fitting use
the actual pill width and the desk rows' preferred heights. Long desk names still ellipsize
within that width, as Rev 1 requires; opening the desk list does not widen the column.
The column and pills are capped at 400 dp so a long app name or window title can't push the
menu off screen; past the cap, labels ellipsize (Large Text 1.5x needs about 327 dp).

## Rev 5 — the menu never runs off the bottom (user report 2026-11-18)
"When right-clicking a window that's close to the bottom, it spills past the bottom of the screen."
Stock `BoxPointer` opens the menu below the click and flips it above only when the whole menu fits
above (`_calculateArrowSide`); it never clamps the pointing axis. Our menu is about 450–500 px tall
(more with New Window and Manage Windows), so on a 924 px work area a click in the middle band
(roughly y 460–540 on the user's 2560x1600 at 1.667) fits neither side and the bottom pills go off-screen.

- Keep stock's choice (below, or above when it fits there). When the chosen side still doesn't fit,
  shift the menu vertically into the monitor's work area: its bottom at the work area's bottom, or its top
  at the work area's top, whichever edge it crossed. Same edges as Rev 1's desk layout, no extra margin.
- If the menu is taller than the work area, its top goes to the work area's top (it can't be taller in
  practice: Rev 1 caps the desk list).
- Applies to every open: pointer (title bar, CSD header bar, Alt+right-drag menu) and keyboard
  (Alt+Space). The horizontal position is stock's (already clamped).
- Do it inside the existing `_boxPointer._reposition` override (install it for every window menu,
  not only when the desk expander exists), using only the allocation box it is given and the
  `_workArea` stock just set: no measuring, no `get_preferred_*`, no relayout. Rev 1's fitted desk
  origin (`state.y`) keeps priority while set. Restore the original `_reposition` on destroy/disable as
  now.
- Unit test (gjs, no compositor): the clamp helper for below-fits, above-fits, neither (crossed bottom),
  taller than the work area.
- Nested check at 2560x1400 and 2560x1600, scale 1.667: clicks across the height, every menu inside the
  work area; open/close motion still starts from the menu's position; no log errors.

## Rev 6 — selected windowing buttons are filled (user report 2026-11-30)
"It's hard to tell if the pin is enabled or not. Make this more obvious on both dark and light theme"
(screenshot: light windowing pill, Always on top on: only the pin glyph turned `#6750a4`, which reads as
just another dark icon next to the black tile glyphs).

- A `.selected` windowing button (Always on top, Maximize/Restore, Tile left/right, the quarter tiles)
  gets a filled 48 px circle: background `primary`, icon `onPrimary`. Unselected buttons are unchanged
  (transparent, ink-colored icon). The glyph swap (pin → pin-filled, fullscreen → restore) stays.
- States on a selected button: hover and keyboard focus `layer(primary, onPrimary, 0.08)`, press
  `layer(primary, onPrimary, 0.12)`; the keyboard focus ring (3 px inset) stays as on other buttons.
  A selected button never shows the `surfaceVariant` hover fill.
- `:insensitive` buttons keep today's look (no fill) even when selected.
- Static CSS (`stylesheet.css`): dark `#d0bcff` / `#381e72`, light (`.andromeda-menus-light`)
  `#6750a4` / `#ffffff`; precomputed hex for the 8 % / 12 % layers. Dynamic color
  (`desktopIconRules` in `features/dynamicColor.js`) emits the same rules from the palette,
  replacing today's `.selected StIcon { color: primary }`, with selectors that outrank its hover,
  focus and active rules.
- Check: light and dark, static and dynamic color, scale 1 and 1.667; pin on/off, maximized, tiled
  left, a quarter tile; hover/press a selected button; keyboard focus on it.

## Rev 7 — submenus use the inset tray (user, 2026-12-07)

Expanded submenu rows sit in the inset tray defined in spec 16 Rev 17 (rounded translucent
surface under the header, shorter child rows, shared icon column only when a row has an icon).

## Rev 8 — Manage Windows and Minimize rows removed (user, 2026-12-17)

- The actions pill is now Screenshot, New Window, Move to desk, Move to monitor, Show on all desks. Close keeps its own pill.
- **Minimize** repeated the title bar button, the taskbar icon click and the minimize shortcut (Super+H by default).
  Googlebook's handle menu has no such row.
- **Manage Windows** repeated a click on the app's taskbar icon, and opened its previews at the taskbar, away from the click.
  Googlebook has the row; we differ on purpose. Spec 36's Manage Windows on the taskbar is unchanged.
- Neither row comes back conditionally (for example for windows with no minimize button).
- Check: `tools/window-menu-test.js` for the row lists; the `window-menu` probe step still finds four pills with Close last.
