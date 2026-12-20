# 36. Googlebook app icon menu and Manage Windows

User request (2026-11-12): "research how Googlebook handles right-clicking on icons on the
taskbar", then "Yes" to writing the result up as a spec.

Supersedes spec 10 *Rev 5* (the taskbar menu is GNOME's stock `AppMenu` as it comes) and
item 6 of the Rev 10 grouping list, for both the taskbar and the drawer. Spec 24's hover
previews stay as they are; this spec adds a second, click-opened way to show them.

## Googlebook menu behavior

- Taskbar icon menu = the app's own shortcuts, then the system items in this order:
  **Add to Taskbar** / **Remove from Taskbar**, **App info**, [Bubble], **New Window** (only
  apps that support several instances), **Close** (only while the app is running).
- The taskbar omits Pause app, Widgets, Add to home screen, Uninstall and Split screen.
- The all-apps (drawer) menu lists the app's shortcuts, Add to Taskbar /
  Remove from Taskbar, App info, [Pause app], [Widgets], Add to home screen, [Uninstall],
  Close while running. **New Window** appears on the taskbar only.
- No window list in the menu. Clicking a taskbar icon whose app has **more than one**
  running window opens **Manage Windows** (thumbnails of that app's windows) instead of
  activating; clicking the icon again closes it. One window: click activates as before.
- At most 7 rows. Past that, with 2 or more app shortcuts, the menu becomes an accordion of
  two sections, system items and app shortcuts, one open at a time; the open one is
  remembered, with the system section open by default.
- Strings: "Add to Taskbar", "Remove from Taskbar", "App info", "New Window", "Close",
  "Manage Windows", the shortcuts expander's accessible name "Show app shortcuts menu".

Not ported: Bubble, Pause app, Widgets, Uninstall (no GNOME counterpart), Split screen.
The order of the shortcut and system sections inside Google's Compose popup isn't clear
from the code; Launcher3 puts app shortcuts first, so we do too.

## Menu

`TaskbarAppMenu` (features/taskbar.js) takes a new param `context: 'taskbar' | 'drawer'`,
default `'taskbar'`; appDrawer.js passes `'drawer'`. Built on stock `AppMenu` as now.

Shown, top to bottom, in two groups (the grouped-pill styling of Rev 10 item 6, now with
two groups instead of three):

1. **Shortcuts:** stock `_actionSection` (the .desktop actions), unchanged.
2. **System:**
   - `_toggleFavoriteItem`: "Add to Taskbar" when not a favorite, "Remove from Taskbar"
     when it is (replaces "Pin to Taskbar" and stock "Unpin").
   - `_detailsItem`: label "App info", same action (opens Software).
   - Drawer only: "Add to home screen" (the existing `_desktopItem`, same visibility rule).
     The taskbar no longer shows it.
   - Taskbar only: `_newWindowItem`, label "New Window", moved here; visible as stock
     decides (`can_open_new_window()`). Hidden in the drawer.
   - `_quitItem`: label "Close", visible only while the app is running, same action
     (`request_quit`).

Hidden in both contexts: `_openWindowsHeader` and `_windowSection` (the window list), and
`_onGpuMenuItem`. Hide them, don't destroy stock items: stock code still updates them.
Items another extension adds go at the end of the system group, as now.

Middle click still opens a new window. The drawer keeps its rule that pinning and closing
keep the sheet up and everything else closes it; drop the `_windowSection` hookup there.

**Long menus.** Count visible rows (shortcuts plus system items). If more than 7 and the
app has 2 or more shortcuts, the shortcuts group collapses behind one expander row,
"Shortcuts" with a chevron (accessible name "Show app shortcuts menu"), opening in place
like a `PopupSubMenuMenuItem`, and the system group shows. Expanding shortcuts collapses
nothing else (our system group is at most 5 rows, so the menu stays in reach). Remember
whether the user last left shortcuts expanded in a module-level variable (not a setting),
default collapsed. 7 rows or fewer: everything shows, no expander.

## Manage Windows

`TaskbarAppButton.vfunc_clicked` (primary button), when the app has more than one window
on the current workspace's `appWindows()` list (the same list the hover previews use):

- If the previews are open from a click for this button, close them. Otherwise open them
  for this button in **pinned** mode. No activate, no minimize.
- One window or none: unchanged (activate, or minimize all when focused).

`TaskbarPreviews` (features/taskbarPreviews.js) gains the pinned mode:
- Same surface, cards, name label and position as hover. Opens without the `LABEL_DELAY`
  and with the 100 ms fade.
- Leaving the button or the popover doesn't hide it. It closes on: a press outside it, Esc,
  clicking the same icon, activating or closing the last card, opening any menu, a drag
  starting, the overview showing, the app's windows dropping to one or none (then just
  close; don't activate).
- Takes a grab while open: `Main.pushModal(previews, {actionMode: Shell.ActionMode.POPUP})`,
  popped on close (and in `destroy`/disable). Outside presses close it and are not passed on,
  as for menus.
- Cards become focusable (`can_focus`, `:focus` ring as the drawer cells, 2 px inset
  primary) while pinned. When opened with Enter/Space from a focused taskbar icon, focus
  the first card; arrows and Tab move between cards, Enter/Space activates, Delete closes
  that card's window. Hover mode keeps cards unfocusable.
- Accessible name of the popover: "Manage Windows, <app name>".
- Hover mode while pinned is open: hovering other icons doesn't replace it. After it
  closes, hover works as before.

The bar stays up while it shows (as for hover).

## Files

`features/taskbar.js`, `features/taskbarPreviews.js`, `features/appDrawer.js`,
`stylesheet.css` / `features/dynamicColor.js` only if the focus ring or two-group styling
needs rules. Unit tests: extend the existing taskbar/drawer gjs tests where they cover the
menu; add a pure helper for the row count / accordion decision and test it. Probe: update
any step that clicks "Pin to Taskbar", "Unpin", "Quit", "App Details" or the menu's window
rows; add a step that opens Manage Windows for a two-window app and closes it with Esc.
No probe runs while prototyping (user rule): unit tests and a nested demo only.

## Rev 1 — Googlebook menu appearance (2026-11-12)

User request: "the taskbar's right click menu isn't the Googlebook style ... match the
Googlebook". Taskbar and drawer menus now have glyphs, Material card surfaces and the
source row dimensions, sharing the accepted desktop menu's matching rules. Item order,
visibility, actions, accordion memory and stock opening/closing stay unchanged.

The taskbar menu uses 12 sp medium labels. The older menu used 14 sp labels.
New glyphs come from the bundled Apache-2.0 Material Symbols filled weight 400 set.

dp maps to logical px; GNOME supplies display scaling. Every visual value set by this
revision is recorded below, including the requested glyph-size and desktop-style adaptations.

| Property | Googlebook value / role | Andromeda value |
|---|---|---|
| Popup/row width | 216 dp | Content width/min/max 216 px; rows fill it |
| Row height | 52 dp | Height and minimum height 52 px; shared with desktop rows |
| Row horizontal / vertical padding | 12 / 0 dp | `0 12px`; shared with desktop rows |
| Icon-to-label gap | 8 dp | 8 px; shared with desktop rows |
| System glyph and leading slot | 20 dp glyph, preceded by 4 dp, usually in a 24 dp viewport | Filled 24 px glyph in a 24 px slot, at x=12; user explicitly requested 24 dp glyphs; labels still start at x=44 |
| App shortcut icon | Shortcut's own bitmap, 32 dp | App's own `GIcon` at 24 px; `.desktop` actions have no per-action icon, so this keeps every label at x=44; generic application icon if app info is absent |
| Foreign row without an icon | Source system label starts at 12 + 4 + 20 + 8 = 44 dp | Reserve 44 px on the leading side, including RTL; never switch the whole menu to text-only |
| Label size / weight | 12 sp / 500 | 12 px / 500; GNOME's inherited font and line metrics |
| Container padding / row margin / row spacing / border | No enclosing inset or row border | 0 throughout; no stock section padding |
| Card outer corners | 24 dp | 24 px at group ends; a single row has four 24 px corners |
| Inner corners | Continuous group surface with rounded row feedback | Desktop's existing 4 px inner corners, shared through first/last rules; retain that shape during hover/focus/press |
| App/system group separation | 2 dp | Existing logical separator becomes a transparent 2 px gap with zero margin; popup backing is transparent |
| Divider inside system section | 180 × 1 dp divider in outlineVariant between compact icons and rows | Not needed: all our system actions are full rows; stock separator actors remain zero-height/transparent |
| Idle card fill | surfaceContainer | Dynamic `surfaceContainer`; fallback dark `#211f26`, light lavender `#f3edf7`, shared with desktop cards |
| Text / symbolic glyph color | onSurface | Existing neutral `popupInk.text` for dynamic palettes (`#E3E3E3` dark / `#1F1F1F` light); desktop fallbacks `#e6e0e9` / `#1d1b20` |
| Disabled ink | Material subdued on-surface ink | Existing `popupInk.textVariant`; shared with desktop rows |
| Hover fill | surfaceVariant | Dynamic `surfaceVariant`; fallback `#49454f` dark / `#e7e0ec` light |
| Keyboard focus | 3 dp secondary outline | 3 px inset `secondary` ring and `surfaceVariant` fill; fallback `#ccc2dc` dark / `#625b71` light |
| Press feedback | Material state layer over the surface | Desktop's `onSurface` 8% layer over `surfaceVariant`; fallback `#55515b` / `#d7d1dc` |
| Shortcuts leading icon | Source expander is a label with trailing expand arrows | Same 24 px app icon as its actions, per the requested icon column |
| Expander glyph / pill | Expand arrows, 24 dp | Requested desktop `andromeda-expand-more-symbolic`, 18 px centered in the shared 36 × 24 px pill, radius 12 px; 0° collapsed / 180° expanded |
| Expander pill colors | Desktop ExpandRow roles | `surfaceContainerHighest` / `popupInk.textVariant`; shared fallback `#36343b` / `#cac4d0` dark, `#e6e0e9` / `#49454f` light |
| Elevation / shadow radius | Legacy popup elevation 2 dp; current surface elevation 0, system blur separate | Small 2 dp elevation approximation via `softShadow`: (x=0,y=1,blur=3,alpha=.12) + (0,1,2,.24), radius 24 px; preserve the existing BoxPointer mechanics |
| SVG format | Material Symbols, filled weight 400 | New assets: 24 × 24, `viewBox="0 0 960 960"`, `fill="#bebebe"`, recolored symbolically |

| System row | Andromeda glyph |
|---|---|
| Add to Taskbar | `andromeda-pin-symbolic` |
| Remove from Taskbar | `andromeda-unpin-symbolic`, Material `keep_off` |
| App info | Filled `andromeda-properties-symbolic` |
| New Window | `andromeda-new-window-symbolic`, Material `new_window` |
| Close | `andromeda-close-symbolic`, Material `close` |
| Add to home screen (drawer) | `andromeda-add-to-home-symbolic`, Material `add` |

Validation: `tools/app-icon-menu-test.js` covers row glyphs, pin updates, shortcut alignment,
the unchanged accordion behavior, and the actual CSS cascade for light/dark and dynamic
palettes. No probes requested; live Shell rendering remains to be checked after login.

## Rev 2 — one surface and one shadow per group (2026-11-12)

User: "this looks bad, we should clean the shadows up" (taskbar menu, light theme, with and
without the shortcuts group). Two defects, both in the live Rev 1 build:

- **Notches at every row join.** Each row paints its own `surfaceContainer` card with 4 px
  inner corners, so where two rows meet, the four rounded corners leave small V-shaped holes
  on both edges and the shadow underneath shows through them.
- **Gray band between the groups.** The single `softShadow` sits on `this.box`, under the whole
  column, so the 2 px transparent gap between the app-shortcuts group and the system group
  shows the shadow's filled interior.

Fix, matching the source ("Compose has a continuous group surface and rounded row feedback"):

| Property | Rev 1 | Rev 2 |
|---|---|---|
| Idle fill | On each row, 4 px inner corners | On one backing per visible group: a single rounded rect, 24 px corners, spanning that group's first to last visible row. Rows are transparent when idle |
| Hover / focus / press fill | Row card color change | Unchanged colors and shape: painted on the row, 24 px at the group's outer corners, 4 px inner corners, drawn over the group backing |
| Shadow | One `softShadow` on the whole column | One `softShadow` per group backing, same layers and 24 px radius; nothing under the 2 px gap, which stays fully transparent |
| Blur UI / translucency | Per row | None: opaque group backings (user, 2026-11-13: "No menu blur"; spec 40 Rev 2) |

The groups are the two `_regroup()` already computes (app shortcuts incl. the Shortcuts
expander, then the system rows); their rows live in different parents (`this.box`, the
shortcuts submenu box, the action section), so the backing follows the rows' allocated
bounds within the menu without forcing a layout (AGENTS.md: no sizing from `notify::width`
or allocation signals, no `get_allocation_box()` from laters). A group must follow the
Shortcuts accordion opening and closing, rows appearing (AppMenu rebuilds windows in a
later), and the menu's open/close animation. Same rules for the drawer's app icon menu.
Unit test: `tools/app-icon-menu-test.js` gains the group/backing assignment and the
transparent idle rows for both themes.

## Rev 3 — bar menu and phone pill menu in the same look (2026-11-12)

User: "why do these right-click menus look so different from the other ones we built? Match
the googlebook style" (taskbar bar menu: Always show Taskbar + Left/Bottom/Right; phone pill
menu: Phone Link settings / Turn off Phone Link). Both are built in `features/taskbar.js`
(`popupMenu()` and `_phonePopupMenu()`) as plain `PopupMenu`s with the spec 30 unified
popup surface (one blurred translucent sheet, 14 px text, no glyphs, check ornament on the
left), so they don't match the app icon menu.

Googlebook's empty-taskbar popup uses surfaceContainer with the dialog corner radius, 52 dp
rows and 10 dp side padding. The "Always show Taskbar" label is 14 sp onSurface, with a 20 dp
visibility glyph (6 dp margin, onSurface tint) and a Material 3 switch. Row elevation is 2 dp.
[AOSP `TaskbarDividerPopupView.kt`](https://android.googlesource.com/platform/packages/apps/Launcher3/+/refs/heads/main/quickstep/src/com/android/launcher3/taskbar/TaskbarDividerPopupView.kt)

Use the Rev 1 + Rev 2 card styles for both menus.

- Same classes, rows and states as the app icon menu: 216 px wide, 52 px rows, `0 12px`
  padding, 24 px glyph at x=12, label at x=44, 12 px / 500 text, `popupInk` ink, hover
  `surfaceVariant`, keyboard-only 3 px `secondary` ring, press layer; 24 px outer and 4 px
  inner row corners; light/dark/dynamic palettes as Rev 1.
- Group backing and shadow exactly as Rev 2 (one `surfaceContainer` backing + one soft
  shadow per group, nothing in the 2 px gap). Move `AppMenuSurface` (and the group
  bookkeeping it needs) from `features/taskbar.js` into `lib/groupedMenu.js` so all three
  menus share it; no copy.
- Bar menu groups: [Always show Taskbar] then [Left, Bottom, Right] (2 px gap, not today's
  8 px). Glyphs: `visibility` for Always show; position rows use Material Symbols
  `left_panel_open`-style side glyphs if available as filled 400, otherwise the 44 px empty
  leading slot; the current position shows a trailing 20 px check (`check`) in `primary`,
  not stock's leading ornament.
- Always show Taskbar switch: Material 3 switch, 52 × 32 px track; off: `surfaceContainerHighest`
  track, 2 px `outline` border, 16 px `outline` thumb; on: `primary` track, 24 px `onPrimary`
  thumb. Clicking the row toggles it (as today, same setting key).
- Phone menu: one group [Phone Link settings (`settings` glyph), Turn off Phone Link
  (`mobile_off` glyph)].
- New glyphs follow Rev 1's SVG format (Material Symbols filled 400, 24 × 24,
  `viewBox="0 0 960 960"`, `fill="#bebebe"`), loaded with `appMenuIcon()`.
- Keep behavior, anchors, BoxPointer sides (spec 38), the menu manager and open/close
  animation as they are. Remove the unified-popup rules these two menus no longer need.

Unit test: extend `tools/app-icon-menu-test.js` (or a new taskbar-menus test) for both menus'
groups, glyphs, check placement and the CSS cascade in both themes.

## Rev 4 — desktop menu gap and motion for every grouped menu (user, 2026-11-13)

User, pointing at the desktop right-click menu's 8 px space between the wallpaper card and
the Home settings card: "I want the same gap to apply on the taskbar's right-click and
right-click on the app drawer. Share the same styling code, including the right-click the
desktop animation", then "Right-clicking on the phone link app should also have the same
styling and animation". Supersedes Rev 3's "2 px gap, not today's 8 px" and "keep the
open/close animation as they are".

Menus in scope: every `GroupedMenu` (`lib/groupedMenu.js`): the taskbar app icon menu and the
drawer app icon menu (`TaskbarAppMenu`), the empty-taskbar bar menu, and the Phone Link pill
menu (`_phonePopupMenu`, one group, so only the motion shows there); and, added by the user
("same with right-clicking on the titlebar for an app"), the window menu
(`features/windowMenu.js`, spec 40), whose pills are spaced by the column's
`spacing: 6px` today. The desktop menu (`features/desktopMenu.js`, spec 16) is the reference
and must not change visibly.

- **Gap.** 8 px between group surfaces, the desktop menu's value
  (`.andromeda-desktop-home { margin-top: 8px }` today). One CSS rule in `stylesheet.css`
  owns that 8 px for both the desktop menu's second card and `GroupedMenu`'s inter-group gap
  (today the 2 px `.andromeda-menu-group-separator` spacer rule) and the window menu's
  pill gap (column `spacing: 6px` today): a selector list or one shared class (e.g. a
  `margin-top: 8px` class that code puts on each later group surface/spacer), not separate
  copies of the number. The gap stays fully transparent: per-group
  shadows still clip at the facing edges (`AppMenuSurface.vfunc_allocate`), and no backing
  or shadow paints into it. Check `features/dynamicColor.js` for a runtime rule that would
  override the gap.
- **Motion.** Move the desktop menu's BoxPointer open/close motion out of `DesktopMenu`
  (`_installMotion`, `_restoreMotion`, the first-paint hold it uses, `scaleTo` with
  `setTimelineBezier`) into a shared module, e.g. `lib/menuMotion.js`, and use it from both
  `desktopMenu.js`, `GroupedMenu` and the window menu. Values unchanged: open from 0.5 scale and opacity 0,
  hold the first paint (≤150 ms) until ready, then scale to 1.02 over 200 ms
  (0.05, 0.7, 0.1, 1) and settle to 1 over 200 ms (0.3, 0, 0.33, 1) with an 83 ms opacity fade;
  close scales to 0.5 over 233 ms (0.3, 0, 0.8, 0.15) with an 83 ms fade after 150 ms; pivot at
  the menu's arrow alignment, on the side the menu opens from (bottom for taskbar menus
  above a bottom bar, top for the drawer and the window menu). The window menu's existing
  anchoring (`lib/windowMenuAnchor.js`), keyboard-open focus and Move to desk accordion keep
  working; its stock-destroyed-on-close lifecycle must not leak the motion. Honors `enable_animations` and reduced motion
  like today. The readiness test is a parameter: the desktop menu keeps its icon and
  wallpaper-thumbnail checks; grouped menus wait for their icons (`iconsReady`-style) only.
  Desktop menu section accordions (`_holdFirstPaint` for sections) keep working; share the
  hold helper rather than duplicating it.
- **Lifecycle (AGENTS.md).** Each patched `open`/`close` falls back to the original once its
  owner is disabled or destroyed; restore the BoxPointer's offscreen redirect, scale and
  opacity, and cancel paint handlers and idles on restore/destroy.

Unit tests: `tools/app-icon-menu-test.js` (or the taskbar-menus test) checks the 8 px gap in
both themes and that grouped menus install the shared motion; the desktop menu's tests still
pass unchanged.

## To check

Taskbar and drawer menus for: a pinned and an unpinned app, running and not running, an
app with no .desktop actions, Brave (several actions), a web app. Manage Windows with two,
three and ten windows, one minimized; keyboard path from a focused taskbar icon; Esc,
outside click, second icon click; closing windows down to one; both themes.

## Rev 5 — full card shadows, one shared helper (user, 2026-11-14)

User, with screenshots of the window menu (titlebar right-click), the empty-taskbar bar menu
and a taskbar app icon menu: "the popup dialog is missing drop shadows at the bottom so it
blends in the background. Make sure these are fixed and also share the same style code so
they are consistent together".

Cause: `AppMenuSurface` (`lib/groupedMenu.js`) and `WindowMenuPill` (`features/windowMenu.js`)
each carry their own copy of a tiny elevation shadow (`y 1, blur 3, 0.12` + `y 1, blur 2,
0.24`) and clip it at every facing edge, so every card but the last has no bottom shadow at
all and the last has a 1–2 px one. On a light wallpaper the cards' lower edges disappear.
The desktop menu fixed the same problem in spec 16's Shadow Rev (296b94a4): complete
`POPUP_SHADOW` shadows per card, all painted beneath all card fills, no facing-edge clips.

Supersedes Rev 2/Rev 3/Rev 4's "nothing in the gap" and spec 40's per-pill shadow:

- **One shared helper**, `lib/menuCardShadows.js`: owns a set of shadow-only actors (one per
  card) that a surface inserts below every card fill, allocates each to its card's
  rectangle, and uses one shared value set: `POPUP_SHADOW` layers, the card's corner radius
  (24 for grouped menu groups, the window menu pill's radius for its pills). No other file
  defines menu card shadow layers. The desktop menu (`features/desktopMenu.js`) already
  renders the same thing with its own two actors; it moves to the helper once the P2
  performance job on that file is merged (not in this change).
- **Grouped menus** (`AppMenuSurface`: taskbar/drawer app menus, the bar menu, Phone Link
  pill menu): the per-group clip + backing shadow is replaced by the helper; the group
  backing fills stay where they are, above every shadow.
- **Window menu**: the per-pill `addSoftShadow` and `WindowMenuPill`'s facing-edge clip go;
  the menu gets a surface (or equivalent layer below the column) that paints the helper's
  shadows beneath all pills, following each pill's rectangle (including the Move to desk
  accordion growing and the motion's scale).
- The 8 px gap stays free of card fill and row content; both neighboring shadows composite
  into it normally (darker, never a pale seam), as on the desktop menu.
- Shadows must not be cropped by the BoxPointer/menu-motion offscreen redirect during open
  and close (bound the paint volume as the desktop menu does).
- disable()/destroy remove every shadow actor and effect; no lingering stock changes.

Check: nested screenshots at 1.667 of all three menus on a flat light wallpaper and in
dark: each card's bottom edge has a visible shadow, no pale seam in the gaps, no cropping
mid-animation; the desktop menu unchanged.

## Rev 6 — Files menu: places and Trash (user, 2026-11-14)

User: "Remove trash bin from the desktop and instead integrate it with the right-click menu on
nautilus. In addition, add Home, Documents, Pictures, Videos, Download, and / (for root, use
the non-root mode)", then "Determine ordering and additional menus as well".

Applies only to the Files app (`org.gnome.Nautilus.desktop`), in both the taskbar and the
drawer menu. Every other app's menu is unchanged. The desktop Trash icon goes away (spec 31
Rev 23). ChromeOS keeps Trash inside the Files app, and this menu is that app's entry point.

### Order

Four groups, top to bottom, in the usual grouped-card look (Rev 1–5):

1. **Places**: Recent, Starred, Home, Documents, Downloads, Music, Pictures, Videos, Computer.
2. **Trash**: Trash, Empty trash.
3. **Shortcuts**: Nautilus's own .desktop actions (today only "New Window"), unchanged.
4. **System**: Add/Remove from Taskbar, App info, [Add to home screen in the drawer], Close.

Why this order: the system items stay next to the taskbar (the menu opens toward the screen,
so the last group is closest to the pointer), and the folders come first, like the sidebar of
Nautilus and ChromeOS Files. Places use Nautilus's sidebar order (Recent, Starred, Home, then the
user folders in its order), and Computer comes last because it is used least.

| Row | Opens | Icon (Adwaita `icon_name`) | Shown when |
|---|---|---|---|
| Recent | `recent:///` | `document-open-recent-symbolic` | always |
| Starred | `starred:///` | `starred-symbolic` | always |
| Home | `GLib.get_home_dir()` | `user-home-symbolic` | always |
| Documents | `GLib.get_user_special_dir(DIRECTORY_DOCUMENTS)` | `folder-documents-symbolic` | the dir is set, isn't Home, and exists |
| Downloads | `…DIRECTORY_DOWNLOAD` | `folder-download-symbolic` | same |
| Music | `…DIRECTORY_MUSIC` | `folder-music-symbolic` | same |
| Pictures | `…DIRECTORY_PICTURES` | `folder-pictures-symbolic` | same |
| Videos | `…DIRECTORY_VIDEOS` | `folder-videos-symbolic` | same |
| Computer | `file:///` | `drive-harddisk-symbolic` | always |
| Trash | `trash:///` | `user-trash-symbolic` / `user-trash-full-symbolic` | always |
| Empty trash | confirmation, then empty | `user-trash-full-symbolic` | the trash has items |

- Labels are fixed English strings as written, not the folder's on-disk name. "Downloads" is
  plural, as in Nautilus.
- **Computer is `/` as the user**: open `file:///` as the logged-in user. Never `admin://`,
  pkexec, or anything that asks for a password.
- **Opening**: launch the Files app's own `Gio.DesktopAppInfo` with the one location
  (`launch_uris_async([uri], global.create_app_launch_context(0, -1), cancellable)`), so Nautilus
  opens a window there. Close the menu first (stock item activation does). If the launch fails,
  log it with `console.warn` and do nothing else.
- Check each folder (does it exist, is it a directory) with an async `query_info_async`
  (`standard::type`) when the menu opens, never synchronously. Until the first answer, keep the
  row's last known visibility (on the first open, hidden). No file monitors on the folders.
- Places and Trash rows don't count toward the 7-row accordion rule. The rule still applies
  to Nautilus's own shortcuts and the system items exactly as before. Places and Trash never
  fold behind the Shortcuts expander.

### Trash rows

- **Trash** always shows. Its icon is `user-trash-full-symbolic` while the trash has items.
- **Empty trash** shows only while the trash has items. On each menu open, read
  `trash::item-count` from `trash:///` with an async `query_info_async`, and keep the last known
  value until the answer arrives (no flicker on later opens). No polling and no trash monitor
  in the taskbar.
- Activating it closes the menu and opens the existing **Empty trash?** confirmation (the
  `EmptyTrashDialog` from `features/desktop.js`, same text and buttons). Confirming empties the
  trash through `emptyTrash()` in `lib/desktopActions.js` (Nautilus `FileOperations2.EmptyTrash`
  with its fallback) and plays the empty-trash sound under `trash-sound-enabled`, with the same
  "only once it is really empty" rule the desktop uses today.
- Move that flow out of `features/desktop.js` into a new `lib/trash.js` that both callers can
  use: the dialog class, `confirmEmptyTrash({settings, cancellable})`, the item-count query, and
  the sound and its 60 s pending-request timeout. The module owns no global state: whoever calls
  it owns the dialog and the timeout and removes both in their own disable()/destroy. The
  taskbar's menus are destroyed in disable, so a dialog it opened closes and its GLib source is
  removed there too.
- User session only (`Main.sessionMode.currentMode === 'user'`), as today.

### Files

`features/taskbar.js` (`TaskbarAppMenu`: the places/trash groups for the Files app, in both
contexts), `features/appDrawer.js` only if the drawer needs the context passed through, new
`lib/trash.js`, `features/desktop.js` (uses `lib/trash.js` only if anything there still needs
it after spec 31 Rev 23, otherwise drops the code). Unit tests: a pure helper that, given the
special-dir values, home, and the exists answers, returns the visible place rows in order, and
its tests (unset dir, dir equal to Home, missing dir, all present); the Trash rows' visibility
for item counts 0 and >0; the accordion count ignores the places and Trash rows. No probe runs
(user rule while prototyping).

### Not added, and why

GTK bookmarks and mounted drives (both can grow
to any length; Nautilus's sidebar already lists them), Network / Other Locations (slow
to open).

User follow-up (same day): "Add Starred and Music too". Both are in the table above.

### Check

Nested shell at 1.667 scale, both themes: right-click Files on the taskbar and in the drawer.
Groups and order exactly as above. Each place opens the right Nautilus window. Computer opens `/`
with no password prompt. With an empty trash: no Empty trash row and an empty Trash icon. Trash
a file and reopen the menu: the row shows. Empty trash asks first, empties the trash, plays the
sound once. Another app (Brave) has the same menu as before. Disable the extension while the
Empty trash dialog is open: it closes and the journal stays clean.

## Rev 7 — compact Files menu (user, 2026-11-14)

User, after seeing Rev 6 in a nested shell (714 px tall; on an 822 px tall screen the Places card
scrolled and Computer was hidden): "That menu is way too big, we should probably shrink it",
then chose a 3×3 places grid. Supersedes Rev 6's Places list, its scrolling Places card, the
Empty trash row and the Shortcuts card for Files. Everything else in Rev 6 (sources, visibility
rules, launching, async queries, the empty-trash flow, the on-screen repositioning) stays.

Files menu, top to bottom (about 430 px instead of 714):

1. **Places grid card.** The same places, in the same order, as icon tiles in rows of three:
   Recent, Starred, Home / Documents, Downloads, Music / Pictures, Videos, Computer. Hidden places
   (unset or missing folders) are skipped, and the rest close up in order: the last row may be
   short, with its tiles left-aligned.
   - The card has the menu's normal width and padding. Tiles split the inner width into thirds
     (about 66 dp each) and are 64 dp tall. Each tile is a 24 dp icon centered in the top part
     with the label under it (12 px, weight 500, centered, one line, ellipsized). Corners are
     16 dp. Hover, press and focus use the same state layer and focus ring as the menu rows.
   - Each tile is a menu item, so activation, closing the menu and the drawer's close-on-activate
     behave as for rows. Keyboard: arrows move within the grid (Left/Right along a row, Up/Down
     by column, falling back to the nearest tile on a short row), Tab and Shift+Tab leave the
     grid for the next or previous card, and Enter/Space activate. The accessible name is the label.
   - No scroll view. Drop the Rev 6 Places max-height and St.ScrollView.
   - Build it with plain St.Widgets and a Clutter.GridLayout or a small custom layout. Remember
     St.BoxLayout ignores `layout_manager` (AGENTS.md).
2. **Trash card**, one row: the **Trash** row (opens `trash:///`, full or empty icon as before).
   While the trash has items, a 32 dp round icon button sits at the row's trailing end:
   `edit-clear-all-symbolic` (or `user-trash-full-symbolic` if missing), accessible name and
   tooltip-style label "Empty trash". It runs the same confirmation as the old row. The button
   is focusable (Tab from the row, or Right arrow), and clicking it must not also activate the row.
3. **System card** as before: Remove/Add to Taskbar, App info, [Add to home screen in the
   drawer], Close while running.

- **New Window is hidden for Files only** (Nautilus's `new-window` .desktop action and stock
  `_newWindowItem`), so the Shortcuts card disappears. Every other app keeps its shortcuts.
  Middle-click on the icon still opens a new window.
- The off-screen repositioning from the Rev 6 follow-up stays for all app menus.
- Tests: update the pure helpers and the menu tests (grid order with 9/7/4 places, the short last
  row, arrow-key navigation targets, the Empty trash button showing only with items and not
  activating the row, Files having no shortcuts card while other apps keep theirs).
- Check: nested shell at 1536×822 and 1536×960: the whole Files menu fits on the taskbar and in
  the drawer with no scrolling; both themes.

## Rev 8 — Files menu: one vertical list with Trash (user, 2026-11-14)

User, with a screenshot of Rev 7 (`docs/specs/images/36-files-menu-grid-before.png`): "we need to
make a vertical list, and trash should be one of them. Trash should be part of the locations,
not in its own bubble." Supersedes Rev 7's grid and its separate Trash card. Rev 7's hidden New
Window and the Empty pill stay.

Files menu, top to bottom:

1. **Locations card**, one vertical list in Rev 6's order with Trash last: Recent, Starred,
   Home, Documents, Downloads, Music, Pictures, Videos, Computer, **Trash**. Hidden folders
   (unset, missing or equal to Home) are skipped as before.
   - Rows are compact so the menu stays short: **40 dp** tall (normal menu rows are 52),
     20 dp icon, the same label style and state layer as the menu's rows. That is about 400 dp for
     10 rows instead of 520.
   - The Trash row keeps its full/empty icon and Rev 7's trailing **Empty** pill (only while the
     trash has items, isolated clicks, accessible name "Empty trash").
   - **Computer opens `computer:///`** (spec 31 Rev 28), not `file:///`.
   - Keyboard: ordinary menu row navigation (Up/Down). Right arrow on the Trash row moves to
     Empty. Drop Rev 7's grid navigation code and helpers.
2. **System card** as before (Add/Remove from Taskbar, App info, [Add to home screen in the
   drawer], Close while running).

Total about 540 dp, from Rev 6's 714. The off-screen repositioning still applies.
Tests: row order with hidden folders, Trash last in the same card, Empty pill rules, 40 dp rows,
Computer's URI, the accordion count still ignoring the Files rows.

## Rev 9 — Files menu: six locations, same rows as the system card (user, 2026-11-14)

User, with a screenshot of Rev 8 (`docs/specs/images/36-files-menu-list-before.png`): "lets change
the ordering of this: Favorites, Computer, Home, Downloads, Documents, and Trash. Make the spacing
the same as the bottom labels".

- **Locations card**, in this order: **Favorites** (`starred:///`, star icon, labeled
  "Favorites"), **Computer** (`computer:///`, spec 31 Rev 28), **Home**, **Downloads**,
  **Documents**, **Trash** (with Rev 7's Empty pill). Recent, Music, Pictures and Videos are
  removed. Downloads and Documents keep Rev 6's visibility rule (hidden when unset, missing or
  equal to Home). The others always show.
- **Same rows as the system card**: drop Rev 8's 40 dp compact rows and 20 dp icons. Location
  rows use exactly the system card's row style: 52 dp height, the same icon size, the same icon
  x position and the same label x position and font. In the screenshot the location icons and
  labels sit a few px left of the system card's. Make them identical: one shared row style, not
  two tuned to match.
- About 6 × 52 + the system card ≈ 480 dp. The off-screen repositioning stays.
- Tests: order, the Favorites label and URI, hidden Downloads/Documents, equal row metrics between
  the two cards (height, icon size, icon and label x).

**2026-11-14 (spec 31 Rev 29):** the bundled Computer plugin is removed. The Computer row stays and opens `computer:///`, Files' own drive list.

## Rev 10 — taskbar menu without Rename, Change Icon, Reset or Uninstall (user, 2026-11-27)

User, with a screenshot of the taskbar app menu: "remove rename, change icon, and uninstall from the taskbar
context menu". Asked which menus: **taskbar only**; the app drawer keeps all of them. Asked about
"Reset Name and Icon": **remove it from the taskbar too**.

- The taskbar menu (`TaskbarAppMenu` with `context` `'taskbar'`, the default) never shows **Rename…**,
  **Change Icon…**, **Reset Name and Icon** or **Uninstall…**, for any app, at any time (including on
  `installed-changed` while open). This matches ChromeOS, whose shelf menu has no Uninstall (see the top of this spec).
- The drawer menu (`context: 'drawer'`) keeps all four with their current visibility rules (spec 74 5f for the
  customization items, spec 78 for Uninstall).
- Nothing else changes: the rest of the taskbar menu, its order and groups, and the backends behind
  the four items (`customizeApp`, the app-uninstall feature, its D-Bus API and Files' Storage › Apps page).
- Tests: the taskbar menu's visible rows no longer include the four items (unit test and probe expectations);
  the drawer menu still shows them for an eligible app.

## Rev 11 — submenus use the inset tray (user, 2026-12-07)

Expanded submenu rows sit in the inset tray defined in spec 16 Rev 17 (rounded translucent
surface under the header, shorter child rows, shared icon column only when a row has an icon).

## Rev 12 — an open taskbar menu stays until a click, one right-click switches it (user, 2026-12-17)

User: "If I right-click an app from the taskbar, it should stay open when I move my cursor to the next app."

- Cause: stock `PopupMenuManager._checkHoveredMenu` switches to the menu of the item under the pointer. App menus are
  built on their first open, so it switched only over apps that had been right-clicked before.
- Each bar's `menuManager` no longer switches on hover. This covers every menu on the bar: app, overflow, phone and empty area.
- "If I right-click on a different app, the one before it closes and the new app's right click menu opens": the open
  menu's grab swallowed that press, so it only closed. `_switchMenuOnPress` (an event filter, as in `pressedPill.js`)
  now opens the pressed app's menu in the same click, on any bar. A right press on the menu's own app still closes it.
- The same holds between apps and Phone Link, both ways (user, 2026-12-17): its menu opens only on a right-click on it.
- Unchanged: any other press outside, Esc, or opening another menu closes it. The top bar and the drawer keep their own managers.
- Check: the `taskbar` probe step opens one app's menu, moves over an app whose menu already exists, and the first stays open; then a
  real right-click there closes the first and opens the second.

## Rev 13 — a shorter app menu (user, 2026-12-17)

User, with a screenshot of the Files menu in the drawer: "the nautilus right-click menu is enormous. For all apps in the app
drawer, remove the ability to rename and change icon since that is done through nautilus now. For shortcuts, since there's
only "new window," put it where the "add to home screen" is."

- The drawer menu loses **Rename…**, **Change Icon…** and **Reset Name and Icon** for every app (the taskbar lost them in
  Rev 10). All three stay on Files' Apps page. Replaces the drawer part of spec 74 5f; Files keeps its
  `andromeda-app-customize` action, which the Shell no longer calls.
- When **New Window** is an app's only desktop action, there is no Shortcuts row, running or not: New Window is a plain row.
- With no Shortcuts row, New Window opens the group with Add to / Remove from Taskbar and Add to home screen. With one, it stays
  above Shortcuts as before. Both menus, taskbar and drawer.
- The Files menu loses **Home** (user, 2026-12-17: "Ok remove home"): a click on Files opens Home by default. **Computer** stays, as
  the way to drives and the Apps page. Places are now Favorites, Computer, Downloads, Documents, Trash, on both menus.
- New Window on another desk: Rev 14.
- Known limit: an app whose only action is a New Window under another ID, such as `NewWindow`, keeps it under Shortcuts, as before.
  None of the user's installed apps do this.
- Check: `tools/app-icon-menu-test.js`; the `app-menu` probe opens the drawer menu of a stopped app whose only action is New Window.

## Rev 14 — "New desk" button on New Window (user, 2026-12-17)

User: "the new desk button should be for this release", after seeing it rendered.

- The **New Window** row gets a small trailing button, **New desk**, built by the same helper as Trash's Empty button: same look and
  hover, Right / Left move between row and button, Enter / Space press it, and a click on it never activates the row.
- Press: close the menu, add a desk, switch to it, then open the window with that desk as its launch workspace. The overview and the
  drawer close as for New Window. The row itself still opens on the current desk.
- A stopped app with more shortcuts, such as Brave, now has New Window as a row above Shortcuts instead of inside it, the same as
  when it runs. So every New Window has the button, in one place.
- Shown on every New Window row, taskbar and drawer. Hidden when desks are off or there are already 14.
- Size: 28 px high, 7 px side padding, so label and button fit the 216 px menu. When the row needs more, as with Large Text, the
  whole menu widens to the row's preferred width.
- Accessible name: "New Window on a new desk".
- Known limits: if the app never opens a window, the new desk stays and is empty. The button's visibility and the menu's width are set
  when the menu opens, so reaching 14 desks, turning desks off or changing the text size while it is open shows after reopening.
- Check: `tools/app-icon-menu-test.js`; the `app-menu` probe measures the row, clicks the button with a virtual pointer and checks for one launch on the new desk.

## Mutter 51.2: menus opened before their source is laid out (v55, 2026-12-18)
Mutter 51.2's `get_transformed_extents()` warns and returns an empty rect for a never-allocated actor (51.1 returned NaN). The reposition
guard in `lib/windowMenuAnchor.js` and the height cap in `lib/menuPanel.js` now check `sourceActor.allocation.is_initialized()` before
reading extents; without it, Quick Settings opened at startup allocated its popup at NaN (Clutter-CRITICAL) and its tiles at -4 px.
- Known limit: a menu opened in the first frames after login, before its panel button has a layout box, keeps the placeholder position
  for one frame and moves on the next layout. With animations off that one frame can show at the old (or stage-origin) position. Same
  behavior as on 51.1.
