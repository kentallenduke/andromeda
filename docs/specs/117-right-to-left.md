# 117 Right-to-left layout and input

## Goal

Make Andromeda's layout and keyboard controls follow GNOME's text direction in Hebrew and Arabic.
Keep existing left-to-right layout and behavior. Translation work is outside this spec.

1. App drawer search places the best app match on the right in RTL. Focus and activation follow the same ranking.
2. Drawer result subtitles and inline notification timestamps leave a gap next to their titles. The gap moves to the right of the secondary label and the separator follows the RTL reading direction.
3. End-session dialog text aligns to the right in RTL. The buttons reverse visually and remain at the end of the row in reading order, with the confirm button keeping initial focus.
4. Quick Settings uses Pango end ellipses for overflowing RTL tile labels. Short labels fit at the reading start and mixed-script labels keep their own text direction.
5. Top-bar edge and corner targets open the menu on their physical side. Left and Right move to the nearest available button in that direction.
6. With a start-aligned bottom taskbar, the drawer opens from the launcher's right edge in RTL. Centered and side taskbars use their own placement.
7. RTL slider tracks and thumbs use whole-pixel boundaries. The system tray puts its first icon on the right, and arrow keys follow the displayed grid.

## Check

Run the user probe with `PROBE_LANG=he_IL.UTF-8 PROBE_MODE=shots` and select `appDrawer`,
`notifications`, `lockNotifications`, `endSession`, `qsLabelMarquee`, `topbarEdges`, `panelMenuClicks`, `taskbarAlignment`,
`sliderIconMotion`, `osds`, and `systemTray`. Use `MONITOR=2560x1600` and repeat at
`PROBE_SCALE=1`, `1.6666667`, and `2`, including `PROBE_TEXT_SCALE=1.5`. The `topbarEdges` step
also exercises the lock screen. Run `topbarEdgesGdm` and `osds` with `SESSION_MODE=gdm`.
`CLUTTER_TEXT_DIRECTION=rtl` can force the mirrored layout with English strings. Use
`PROBE_CONTINUE=1` when collecting shots through unrelated checks that assume LTR.

## Rev — Mirror layout and physical input (2026-12-07)

The single-row drawer and tray grids now map ranked items to physical columns. Inline separators
use a directional mark and widget padding to space mixed-script text. End-session labels and
button flow follow the dialog direction. Quick Settings gives long RTL labels an ellipsis.
The top bar uses the displayed button positions for mirrored input, the bottom drawer takes
its alignment from the launcher bar, and RTL slider boundaries round to whole pixels.

## Rev 2 — Mirrored grids, Up next and text that follows its own direction (2026-12-07)

A Hebrew shots run on master 6ae821f0, after the first Rev, still shows four RTL problems.
This Rev fixes them and makes the drawer and widget checks follow the tested direction.
Andromeda stays English only: translations wait for Andromeda OS (user decision, 2026-12-07).

1. **App drawer grid.** In RTL the first app sits at the top right and each row fills toward the left, like
   Android's launcher. Today the grid keeps LTR order (הגדרות, Settings, top left), while `_adjacentSlot` already
   treats Right as "previous" in RTL, so Right now moves focus to the app on its left. After this Rev,
   Left and Right move focus to the visual neighbor. Dragging to rearrange drops into the slot under the pointer,
   and the saved `drawer-layout` order stays the same in both directions: switching direction mirrors
   the grid but never reorders it. The recent row and folders follow the same rule.
2. **Widget picker gallery.** The first preview in each category sits at the top right and rows fill toward
   the left; keyboard focus moves with the displayed order. The category list and scrollbars already mirror.
3. **Up next widget.** The task row mirrors: the check button moves to the left and "No tasks" / "Next task: …"
   aligns right. The same holds for the recent-files rows and the event block.
4. **Text that follows its own direction.** App-supplied text aligns by its own first strong character, as on
   Android: notification titles and bodies (banners, tray, lock screen) and media titles and artists. English stays
   left-aligned in an RTL session and Hebrew right-aligned in an LTR one. Andromeda's own labels keep following
   the session direction. Pick the direction with `Pango.find_base_dir()` when the text changes and set it through a
   style class whose CSS has `text-align` (St reapplies `text-align` on every restyle, see AGENTS.md). Neutral
   text (numbers, emoji only) follows the session direction.

Hold at scales 1, 1.667 and 2 and with Large Text. LTR layout and order do not change.

### Check

`PROBE_LANG=he_IL.UTF-8 PROBE_STEPS=appDrawer,widgets,systemWidgets,notifications,lockNotifications,media`
with `MONITOR=2560x1600` at `PROBE_SCALE=1`, `1.6666667` and `2`, plus `PROBE_TEXT_SCALE=1.5`, then the same
steps in English. In both directions:
- The drawer `rev13` geometry checks (hint and typed text share x, header and row insets, Web Search chevron,
  inline subtitle, cells on grid columns) measure from the start edge instead of the left edge, so they pass in
  Hebrew. A new check confirms the first grid app is in the start-most column and that Right and Left move focus
  to the visual neighbor.
- The widgets step adds the same first-preview and arrow-key checks for the picker gallery. Before this Rev, the
  Hebrew run threw `TypeError: can't access property "config", note is undefined` in `widgets`. Find out whether
  that also happens in English; if it happens only in RTL, fix it here.
- Notifications get one English and one Hebrew card in each direction and check each body's alignment.
- Shots: `app-drawer-grid`, `app-drawer-results`, `widgets-picker`, `system-widgets-rows`, `notif-banner`.
