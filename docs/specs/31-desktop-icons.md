# 31 Desktop icons, files, folders and the widget host

User request 2026-11-10: "look at the Googlebook source code and check how ... desktop icons, and
widgets are being handled ... implement all three ... having an option to turn off desktop
icons or add widgets." Behavior reference: "Get started with your Googlebook" at
0:40–2:45 (about 0.94 video px per dp).

Files: new `features/desktop.js` (feature `desktop`, modes `['user']`), new
`lib/desktopStore.js` (layout persistence), new `lib/desktopWidgets.js` (widget registry, one
widget for now; spec 32 fills it), `features/desktopMenu.js` (spec 16 Rev 2), the app context
menu in `features/taskbar.js` (`TaskbarAppMenu`, used by the drawer), `extension.js`,
`stylesheet.css`, `features/dynamicColor.js`, schema + `prefsPages.js`, probe.

## What the Googlebook does
The launcher workspace on desktop is a single grid over the wallpaper, under windows. It holds:
- **App shortcuts**: "Add to home screen" in an app's menu (drawer, taskbar). 48 dp icon on the
  same white circle plate as the taskbar and drawer, label below.
- **Files and folders**: the launcher shows the contents of a "Home screen" directory in shared
  storage (`Home screen/`), with up to **100** items. "New folder" creates a real directory there, named
  `New folder` (unique), placed in the first free cell from the top left, and opens the
  rename dialog. Right-click on a file or folder: **Open, Copy, Rename, Move to trash**
  (video 1:24). "Paste" appears in the desktop menu when the clipboard holds files.
- **App folders** (launcher folders, not directories): drop one app shortcut on another. Icon: a
  48 dp circle with up to 4 mini icons. A single click expands a content-sized panel in place,
  at most 3 × 3 cells per page, padding/gutter 16 dp, with an inline name field below the apps
  (video 1:33–1:52; Rev 5). The name also shows under the folder icon; default "Folder".
- **Widgets**: spans of cells, see "Widget host".
- Middle click on the desktop does nothing.
  Right click on empty space opens the desktop menu (spec 16).

## Grid (launcher values)
- Cell 96 × 96 dp. Icon 48 dp, label 12 sp, icon-label gap 4 dp, at most 2 label lines.
- Choose columns × rows by the monitor’s **physical** pixel size: ≥1920×1080 → 16 × 8, ≥1600×900 →
  13 × 6, ≥1366×768 → 11 × 5, else 10 × 5. These are upper bounds; Rev 3 also caps them
  by the logical work area to leave at least a 24 dp gutter between cells.
- Padding: 20 dp at the start and end of each axis while the available size is under 2776 dp
  wide / 1368 dp tall. Distribute the remaining space evenly into gutters. Available area = the primary monitor's work area (so the top bar and
  a reserved taskbar are excluded).
- Only the primary monitor gets the grid. Monitor or scale changes re-lay out; items keep
  their cell (clamped into the grid, pushed to the next free cell on collision).

## Look
- Labels: white (`#ffffff`), 12 px, centered, max 2 lines then ellipsis, with a soft text shadow
  (`text-shadow: 0 1px 2px rgba(0,0,0,0.6)`) so they read on any wallpaper; no plate behind text.
- App icons: `lib/iconPlate.js` exactly as the drawer draws them (follows `app-icon-circles`).
  File icons: the file's thumbnail if `thumbnail::path` exists, else its themed `standard::icon`,
  48 px, no plate. Directory icon: `folder` themed icon.
- _Hover and pressed fills are superseded by spec 130: the icon grows to 1.1 instead._
- Hover: a rounded rect (radius 16) behind the whole cell content, `onSurface` at 8% on dark
  wallpaper is invisible, so use white at 12%. Pressed 16%. Keyboard focus: 2 px `primary` ring.
- Selected (after a click on a file, or while its menu is open): white 20% rounded rect.
- Drag: the item follows the pointer at 0.9 opacity; empty cells and file→directory targets
  show a white 2 px rounded outline (radius 16) like the video's 0:44 frame. Release snaps
  into an empty cell (ease 200 ms, `cubic-bezier(0.2, 0, 0, 1)`). App→app and app→app-folder
  targets use the folder-preview accept circle and mini-icon drop animation (Rev 6).

## Behavior
- **Click** selects an item. **Double click** (without moving past the drag threshold): app → launch
  (`app.activate()`), file → open with the default app (`Gio.AppInfo.launch_default_for_uri`
  with the shell's launch context), directory → open it in the default file manager.
  App folders expand in place on a **single click** (Rev 5).
- **Drag** to move. Dropping on an occupied cell: app on app → new app folder at the target;
  app on app folder → add; file or directory on a directory → move it into that directory
  (`Gio.File.move`, async, no overwrite: on a name clash keep both by appending " (2)" etc.);
  anything else → swap is not done; the item returns to its cell.
- **Right click** on an item opens an item menu (same component and look as the desktop menu,
  spec 16 Rev 2, no wallpaper row):
  - app: Open, Remove from home screen
  - file / directory: Open, Copy, Rename, Move to trash
  - app folder: Open, Rename, Remove (its apps go back to free cells as shortcuts)
  - widget: see "Widget host"
- **Copy** puts the file on the clipboard as `x-special/gnome-copied-files` (`copy\n<uri>`)
  using `St.Clipboard.set_content` (one MIME type per owner; no GTK helper).
  **Paste** (desktop menu) reads that type or `text/uri-list` and
  copies the files into the desktop directory, async, keep-both naming.
- **Rename** opens the rename dialog: a small modal card, radius 28, surfaceContainerHigh,
  padding 24; title "Rename folder" / "Rename file" (titleLarge 22 → use 18 px 500); an entry
  with the name selected (without the extension for files) and a clear button; Cancel
  (outlined) and Rename (filled primary) pills at the bottom right; Enter renames, Escape
  cancels; empty names or names with `/` keep Rename insensitive. Video 1:26.
- **Move to trash**: `Gio.File.trash_async`. Delete key on a selected file does the same.
- **Live updates**: monitor the directory (`Gio.FileMonitor`, `WATCH_MOVES`); added files take
  the first free cell from the top left scanning **row by row**, removed ones free their cell,
  renamed ones keep it. More than 100 entries: show the 100 newest by modification time.
- **Desktop directory**: `GLib.get_user_special_dir(DIRECTORY_DESKTOP)`, falling back to
  `~/Desktop`; create it if missing. Hidden files (dot files, `standard::is-hidden`) are skipped.
  Regular `.desktop` files use their parsed app name/icon; executable, user-owned launchers
  open the app (Rev 2 below). Other files open with the default app.
- **Add to home screen**: a new item in `TaskbarAppMenu` (drawer and taskbar app menus),
  placed after "Pin to Taskbar"/"Unpin". Hidden when the app is already on the desktop or when
  `desktop-icons-enabled` is false. Adds the shortcut at the first free cell.
- Keyboard: items are focusable (`can_focus`), Enter opens, Menu key / Shift+F10 opens the item
  menu. No keyboard navigation between items is required.

## Layer and input
- One `St.Widget` layer per primary monitor, a child of `Main.layoutManager._backgroundGroup`
  above the background actors (keep it above when backgrounds are re-created). The layer itself
  is **not reactive**, so empty space still reaches the stock background (its click action
  opens the desktop menu, spec 16, and the stock hot/drag behaviors keep working). Only item
  actors are reactive.
- Hidden in the overview (it lives in window_group's background, so the overview's own
  backdrop covers it; check nothing leaks), on the lock screen (feature is user-mode only) and
  while a fullscreen window covers the monitor.
- Item drags must not use Clutter DnD across clients (spec 17 lessons): this is shell-internal
  `DND.makeDraggable` or a manual grab on the item. Dropping files from other apps onto the
  desktop was out of scope here; Rev 10 adds it.

## Persistence (`lib/desktopStore.js`)
- JSON at `~/.local/share/andromeda/desktop.json` (create the directory), written atomically
  (`replace_contents_bytes_async` with a backup-less replace), debounced 500 ms, flushed in
  `disable()` synchronously only if dirty.
- Shape: `{"version": 1, "items": [...]}`; item: `{"type": "app", "app": "<desktop id>",
  "col": n, "row": n}`, `{"type": "folder", "name": s, "apps": [ids...], "col", "row"}`,
  `{"type": "place", "uri": "<file URI>", "col": n, "row": n}`,
  `{"type": "file", "name": "<basename>", "col", "row"}`, `{"type": "widget", "kind": s,
  "id": "<uuid>", "col", "row", "w", "h", "config": {}}`. Unknown types are kept untouched.
- Apps that are no longer installed are hidden, not deleted (so a reinstall restores them).
- First run (no file): empty desktop except files from the directory. Don't auto-add apps.

## Widget host
- Widgets are items spanning `w × h` cells. The registry in `lib/desktopWidgets.js` exports
  `WIDGETS`, an array of `{kind, app, title, description, spans: [w, h], minSpans, maxSpans,
  keepAspect, create(context) }`; `create` returns an `St.Widget` that sizes to its allocation
  and has `destroy()`. `context` = `{settings, scale, monitor}`. This spec ships one entry,
  `digital-clock` (2 × 1: the time, 48 px, onSurface on a surfaceContainer rounded card
  radius 28, date line under it 14 px; updates on the minute with `GnomeDesktop.WallClock`).
  Spec 32 adds the rest and the picker.
- Click on a widget selects it: a 2 px white rounded frame around its cells with four round
  handles at the mid-points of each edge, as the video at 1:06. The current handles use 16 dp dots
  on 24 dp targets ([spec 32 Rev 50](32-widgets.md#rev-50-2026-12-22-bigger-resize-handles)). Dragging a
  handle resizes in whole cells within `minSpans`..`maxSpans` (keep the aspect if
  `keepAspect`); dragging the body moves it. Click elsewhere or Escape deselects.
- Widget item menu: **Remove**, and **Resize** (selects it).
- "Browse widgets" (desktop menu) calls `feature.openWidgetPicker()`. Until spec 32, that adds a
  `digital-clock` at the first free 2 × 1 spot.

## Settings
- `desktop-icons-enabled` (b, default **true**), prefs row "Desktop icons" / "Show apps, files
  and folders on the desktop", in the page where other desktop rows live. Off hides apps,
  files and folders (layout kept) but **not widgets**, and hides "New folder", "Paste" and
  "Add to home screen". The desktop menu's "Home settings" section toggles the same key.
- The feature itself is always on (no key); widgets are always allowed.

## enable() / disable()
Everything created is destroyed, the file monitor canceled, the store flushed, the
`TaskbarAppMenu` item removed, laters/idles removed. The extension also runs on lock and login:
the feature is `['user']` only, and on lock it is disabled like other user features; make sure
re-enable after unlock restores the same layout without reading the JSON twice per second.

## Probe (`PROBE_STEPS=desktopIcons`)
In a temp desktop directory (point the feature at it through a probe-only override, never the
user's real ~/Desktop): create two files and a directory, check they appear in row order from
the top left at 96 dp cells with 20 dp padding; add an app via the app menu item; drag it onto
another app → a folder; open the folder popup; rename a file through the dialog; trash one;
right-click empty space still opens the desktop menu; toggle `desktop-icons-enabled` off and
on; save `desktop-icons.png`. Check the journal for CRITICALs.

## Implementation notes (2026-11-10, manager)
- Grid: both launcher branches apply. Below 2776 dp wide / 1368 dp tall: 20 dp padding, gutter
  takes the remainder. Above (e.g. a 2560×1600 screen at scale 1): fixed 80 dp gutter, the
  remainder split evenly as padding. The physical size picks the column/row count; the stage
  view scale gives the physical size under fractional scaling (`StageView.get_layout()` needs a
  caller-allocated `Mtk.Rectangle`).
- Moving items uses stock `DND.makeDraggable` with the layer as drop target; resize handles use
  a manual grab. A successful drop snaps the item into its cell (200 ms).
- Copy offers only `x-special/gnome-copied-files` (St.Clipboard holds one type per owner).
- Clipboard bytes from `St.Clipboard.get_content` are transfer-none: decode them inside the
  callback (reading them after an await crashed the shell).
- The store never spins the main loop in `flush()`; a late async write can't strand a newer
  revision.

## Rev 2 (2026-11-10)

### Drag selection and multiple items
- Primary press on empty background records the current selection without consuming the press.
  Motion past `St.Settings.get().drag_threshold` starts a rubber band; the layer stays
  non-reactive so stock right-click and stationary long-press still open the desktop menu.
  Shell 51's background `LongPressGesture` is canceled when the band takes its grab.
- The band is an `St.Widget` in the desktop layer, with `primary` fill at 16%, 1 dp
  `primary` border and 4 dp radius (fallback dark primary `#d0bcff`). Items are selected when
  their cell rectangles intersect it, including the full spans of widgets. Ctrl toggles hits
  relative to the selection recorded at press, rather than on every motion.
- The drag grabs the stage on the desktop layer, delivering motion/release over windows.
  Release keeps the resulting selection and dismisses the grab. Escape or a revoked grab
  cancels and restores the previous selection. Overview, hiding and disable dismiss the grab
  and clear selection. Re-rendering after a scan removed a selected item clears selection too.
- Selection is a Set. Plain click selects one item and opens it; Ctrl+click toggles and
  Shift+click adds without opening. Empty click clears. Every selected item keeps the white
  20% cell highlight; widget frames and resize handles show only for a single selected widget.
  Dragging a selected item still moves only that item.
- Delete on the desktop selection uses one action: trash selected files asynchronously in
  sequence, remove selected app shortcuts/app folders/widgets, and scan once at the end.
  Individual trash failures are reported without skipping later items. Removing an app folder
  retains the existing behavior of restoring its apps as individual shortcuts.
- Right-click on a selected member of a multi-selection offers only **Move N items to trash**
  for the file subset and **Remove N from home screen** for the non-file subset. Each count is
  the number that action affects. Right-click on an unselected item selects only that item
  and uses its normal single-item menu.

### Labels and desktop launchers
- Render sets each label's width to the cell span width minus 8 dp. `WORD_CHAR` wrapping and
  end ellipsis operate in that width, with height limited to two font lines. Label sizing is
  never done from allocation signals.
- Scan parses regular `.desktop` files with `GioUnix.DesktopAppInfo.new_from_filename`
  (`DesktopAppInfo`'s platform-specific namespace on this stack). Parsed `get_name()` supplies
  both label and accessible name; `get_icon()` supplies the 48 px icon, including absolute
  Brave web-app icon paths. Launcher name/icon participate in the content key.
- Open calls `appInfo.launch([], global.create_app_launch_context(0, -1))` only when the scan's
  `access::can-execute` is true and `owner::user` equals `GLib.get_user_name()`. Otherwise it
  uses Open with the default app. Malformed entries and non-regular files also use that path.
- Parsing is cached by file name and modification time (including microseconds), including
  failures, during scans; rendering does no parsing. Current scan permissions remain the
  execution gate even when parsed data is reused.

Unit coverage lives in `tools/desktop-test.js`. The desktop-icons probe also bands two isolated
files, verifies the stock menu stays closed, then presses Delete and asserts both disappear.
This revision received static/unit checks only; no shell or probe was run in this worktree.

## Rev 3 (2026-11-10)

### Wider grid

- Keep the physical-pixel table as an upper bound. Cap each axis using the available
  **logical work-area size in dp**: `max(1, min(table, floor((available - 2*20 + 24) / 120)))`.
  Cells stay 96 dp; the step is at least 120 dp (24 dp gutter), except a tiny area may only
  fit the mandatory single cell. Work-area dimensions exclude the panel and reserved taskbar;
  the physical table still uses the full monitor and its actual stage-view scale.
- A 2560×1600 panel with a 1280×712 dp work area gets **10 × 5**. At scale 1, a
  1920×1080 work area gets **15 × 8**. The existing padding/gutter branches still apply.
- Items keep their saved cells, clamped into the grid and pushed to the first free cell on
  collision. Every item stays persisted; overflow hides until the grid has room again. Render
  saves changed positions once and subsequent unchanged renders do not rewrite the store.
  Finding a free cell must not silently mutate positions before render can save them.
- Labels keep their Rev 2 width (cell span minus 8 dp) and two-line limit.

### Places (folder and file shortcuts)

- Add `place` items alongside apps and app folders: `{type: 'place', uri, col, row}`. Targets
  stay elsewhere on disk; adding or removing a shortcut never copies or deletes the target.
- The Files context menu item **Add to home screen** (`nautilus/andromeda-home-screen.py`, spec 60
  2E Rev 1; it was Scripts ▸ Add to Desktop) calls session D-Bus method
  `org.gnome.Shell.Extensions.Andromeda.Desktop.AddPlaces(as uris)` on
  `/org/gnome/Shell/Extensions/Andromeda/Desktop`, destination `org.gnome.Shell`. The method
  returns nothing; calls while the desktop feature is disabled, not ready, or desktop icons
  are off are ignored without error. Export in enable and unexport in disable.
- The provider passes selected local `file://` files and folders as a GVariant string array.
  Install it while desktop icons are enabled and nautilus-python is available. Migration and
  uninstall remove Andromeda's old scripts, including **Add to Desktop** and **Add to home screen**.
- Ignore non-local/non-`file://` URIs, the desktop directory itself and all its descendants,
  and existing place targets (including duplicates within one call or concurrent calls).
  Each new shortcut takes the first free cell; a full grid leaves further targets unadded.
- Query `standard::display-name,standard::icon,standard::type` asynchronously when added and
  on every desktop scan. Cache metadata per URI; rendering does no I/O. Use the display name
  for the label and accessible name, and the exact Gio icon at 48 px, so special folders retain
  icons such as `folder-documents`. Name and icon participate in the content key.
- Missing targets hide while their shortcuts stay in the store; they reappear on a desktop
  scan after the target returns. Desktop icons off hides places along with apps and files.
- Click/Enter or **Open** uses `Gio.AppInfo.launch_default_for_uri_async` with the shell's
  launch context (folders open in the default file manager). The item menu has only **Open**
  and **Remove from home screen**. Multi-selection counts places in **Remove N from home
  screen**; Delete removes the shortcut and never trashes its target.
- Places drag between desktop cells like other shortcuts. Dropping a desktop file or directory
  onto a place whose target is a directory moves it there asynchronously, preserving both on
  a name clash with the existing suffix rules. Apps dropped on places do nothing.

Unit coverage in `tools/desktop-test.js` includes the work-area cap, fractional/theme scaling,
clamping/overflow and one layout update, D-Bus lifecycle, AddPlaces filtering and readiness,
place labels/icons/accessibility, cache refresh and hiding/restoration, open/remove/Delete,
selection menus, dragging and keep-both directory drops. `tools/desktop-store-test.js` covers
the bounded scale-1 table and persistence; `tools/uninstall-test.js` includes the new script,
legacy migration and cleanup even after shipped sources disappear. This revision is checked
with lint and unit tests only; no Shell session or probe was run in this worktree.

## Rev 4 (2026-11-10)

### Double click to open

- A single primary click or tap selects only. Ctrl toggles and Shift adds to selection as
  before. A double click or double tap opens app shortcuts, desktop launchers, ordinary files,
  directories, places and app-folder popups. Enter still opens the focused item. Widgets keep
  their single-click selection and resize behavior.
- Use Shell 51's `Clutter.ClickGesture` with `n_clicks_required: 2`, confirmed against the
  installed Clutter-51 typelib (this system has no Clutter GIR). It uses the system
  double-click time/distance and recognizes on the second press. Keep a single-click gesture
  on the same actor for selection; exclude Ctrl/Shift from the opening gesture so selection
  modifiers remain unchanged.
- The second press cancels the item's stock DnD start gesture and never starts a background
  band. First-click drags still work. A sequence that became a drag cannot open an item.
  There are no additional click timers or sources to clean up.
- The isolated desktop-icons probe now clicks the app folder once and verifies selection
  without opening, then clicks again to verify the popup opens without a drag or band.
  This supersedes the earlier single-click opening behavior in Behavior and Rev 2/3.

### App-like icon plates

- All app-like desktop items use `lib/iconPlate.js`: app shortcuts, parsed `.desktop`
  launchers (including Brave web apps with absolute PNG icon paths), and mini app icons in
  app-folder previews. Files, directories and places retain their plain icons.
- `IconPlate` accepts either a `Shell.App` or a `Gio.Icon`. Both use the identical cached
  classification, white plate, inset glyph, theme/scale refresh and `app-icon-circles`
  behavior. Circles off draws at the full diameter without the glyph class/device-scale
  raster while retaining `view.kind`; turning it on restores the classified appearance live.
- Resolve a launcher to `Shell.AppSystem.lookup_app` by desktop basename, then
  `lookup_startup_wmclass` using a nonempty `StartupWMClass`. Use that app's plate directly
  when found; otherwise pass `DesktopAppInfo.get_icon()` to the plate, falling back to
  `application-x-executable` if missing. Rendering still uses cached launcher metadata.
  Permission/ownership gates on execution are unchanged.

Validation: `tools/desktop-test.js` covers select-only single clicks, native double-click
configuration and opening, modifier/widget/Enter behavior, second-click drag cancellation
and band exclusion, first-click dragging, installed-app and gicon launcher plates, folder
previews, and shared classification/circles behavior. Checks use lint and headless GJS tests;
no Shell session or probe was run in this worktree.

Results: desktop **490** checks, widgets **134** checks, import checker and strict schema
dry-run pass. `tools/lint.sh` cannot reach npm (`EAI_AGAIN`); cached ESLint **9.17.0** passes
with the script's default file list.

## Rev 5 (2026-11-10)

### App folders expand in place

- App folders alone open on a single primary click/tap; Ctrl/Shift still change selection
  without opening. Apps, files, directories and places keep Rev 4's double-click opening.
  Enter and the item menu's **Open** open the same folder panel. Drag sequences never open it.
- One owned root in `Main.layoutManager.uiGroup` holds the panel and a `Main.pushModal` grab.
  Its top-left is the desktop folder cell's top-left, clamped inside the work area. Click
  outside, Escape (when not editing), launching an app, hiding, source removal and disable
  close it and release the grab. Pending idles and closing animations are also cleaned up.
- Limit pages to **3 columns × 3 rows** and size the grid to its contents. Use **1×1** for
  one app, **2×1** for two, **2×2** for three or four, **3×2** for five or six, and **3×3**
  for seven or more. Page every **9** apps, with a next-page control in the footer.
  Use **16 dp** top/side padding, **16 dp** gaps, **96 dp** cells and a **64 dp** footer.
  Panel width is `32 + columns*96 + (columns-1)*16`; height is
  `16 + rows*96 + (rows-1)*16 + 64` dp.
- Each app uses the desktop's 48 dp `IconPlate` and centered two-line 12 px label, with
  `onSurface` text and no wallpaper text shadow. A single click launches an app in the panel.
- Use **28 dp** corners, dynamic neutral tone **94** in light and **#1f2020** (L* **12**)
  in dark. Labels use `onSurface`. Fallback styles follow the light/dark scheme.
- Expand from the 48 dp icon's bounds to the panel with scale, translation and opacity over
  **250 ms**, `cubic-bezier(0.2, 0, 0, 1)`; collapse reverses toward the same bounds.
- A centered **14 px** inline name field sits below the apps, placeholder **Edit Name**.
  Clicking it or choosing **Rename** in the item menu focuses it; Enter or focus-out commits,
  Escape reverts the pending edit and keeps the panel open. Trim whitespace; empty becomes
  **Folder**. Keep its ClutterText noneditable until input focus, and make it noneditable
  before normalizing text after focus-out. App-folder rename never opens the file dialog.
- Apps in the panel use stock Shell DnD. Starting a drag hides the panel and releases its
  modal; retain the hidden source until DnD finishes. Accepting a valid desktop drop removes
  the app from the folder and places it at that destination; normal app-on-app/folder merging
  also works. One remaining app replaces the folder in the same saved cell. Canceled/invalid drops keep all contents.

### Folder previews and file rename

- Folder previews are **48 dp** circles, secondary tone **80** in light and **#1e1f20**
  in dark. Use up to **4** mini `IconPlate`s in a **40 dp** area, two side by side or
  three/four in a **2×2** layout, at **.51/.44** scale and radius factor **1.2**.
  Preview plates follow `app-icon-circles`.
- File/directory rename uses a **20 px** filled circle-x in `onSurfaceVariant`, from
  `icons/andromeda-cancel-symbolic.svg`. See the Material Symbols entry in NOTICE.md.
  The error label is hidden initially and after editing, shown only for a nonempty error.

Validation: `tools/desktop-test.js` covers single-click folder opening and modified clicks,
content sizing at both theme scales, paging/clamping, inline rename/empty/revert/focus-out,
launch/outside/Escape/grab/disable cleanup, drag-out and one-app unwrapping, 2/3/4 previews,
and the rename clear icon/error visibility. The desktop-icons probe now opens an app folder
with one click. Static/unit checks only; no probe or GNOME Shell session was run in this worktree.

Results: desktop **692** checks, import checker, cached ESLint **9.17.0** with the lint script's
default file list, strict schema dry-run and `git diff --check` pass. `tools/lint.sh` cannot
reach npm (`EAI_AGAIN`), so ESLint was run directly from its existing cache.

## Rev 6 (2026-11-10)

### Folder accept and drop animations

Public Launcher3 references: [preview animation](https://android.googlesource.com/platform/packages/apps/Launcher3/+/d0aa5b82db0ba4a173f8baf721f07351123c2290/src/com/android/launcher3/folder/PreviewItemManager.java)
and [clipped preview layout](https://android.googlesource.com/platform/packages/apps/Launcher3/+/26f0467/src/com/android/launcher3/folder/ClippedFolderIconLayoutRule.java).

| Behavior | Value |
|---|---|
| Folder accept delay | **0 ms** for creating a folder or adding to one. Schedule feedback on the next GLib main-loop turn, and cancel on leaving. The video shows about **1 s** of pointer dwell. |
| Accept circle | The **48 dp** preview circle grows from scale **1.0 to 1.2** behind the target icon. |
| Enter and leave accept | **100 ms** with `EASE_IN_OUT_SINE`, equivalent to `(1 − cos(πt))/2`. Remove the temporary circle when it returns to rest. |
| First app on creation | **350 ms**, full workspace icon to preview slot **0** of **2**, with `EASE_IN_OUT_SINE`. |
| Dropped app | **400 ms** with `EASE_OUT_QUART` (`1 − (1 − t)^4`) for position, scale on both axes and opacity. |
| Existing preview items | **400 ms** with `EASE_IN_OUT_SINE` to their new slots. |
| Full preview | Slots **0–3** end at full opacity. Items at index **4** and above move to the center at the four-item scale and fade to **0**. |
| Pointer hover without a drop | Scale **1.1** over **300 ms** with emphasized deceleration **(0.05, 0.7, 0.1, 1)**. Not built in Rev 6; now spec 130. |

- Only valid `_canDrop` app→app / app→app-folder cases arm accept feedback. Moving inside
  the same target does not restart it. Leaving, changing targets or leaving the desktop
  cancels a pending accept; a visible circle eases back to rest. These targets replace the
  cell outline, while empty cells and file→directory drops keep it.
- Preserve Rev 5's preview positions: .51/.44 of the **40 dp** preview area, 1.2 radius
  factor, two side by side and three/four in the requested 2 × 2 grid. New folders animate
  the target into slot 0 and the dropped app into slot 1; additions use the next visible
  slot or the faded center when full. The preview background settles to rest in 100 ms.
- Use independent `IconPlate`s in the desktop layer, including existing minis whose layout
  changes. `acceptDrop` saves the drag actor's last stage position, content offset and
  transformed size in `_drag.snap` before Shell DnD destroys it. Capture target content
  before the model changes. The normal folder icon is transparent until completion, then
  restored; its label remains visible.
- The render creating the folder queues an owned `Meta.LaterType.BEFORE_REDRAW` callback.
  Start eases only after stored `allocation` boxes have nonzero dimensions, retrying on a
  later frame when needed. No allocation signals, actor `x`, or `get_allocation_box()`.
- `St.Settings.enable_animations = false` gives every new animation **0 ms**, including
  accept/rest, first item, existing minis and dropped item. Synchronous completion is safe.
- Cancel, overview/hiding, another drag, re-render, target destruction and disable release
  all temporary plates/circles, transitions, timeout sources and Meta laters. A single
  pending drop survives its first render so it can allocate; subsequent renders cancel it.

Validation: `tools/desktop-test.js` covers timer arming/expiry/reset and same-target motion,
app-only accept filtering and retained outlines, circle stacking/color class/scale/curve,
350/400 ms creation, next-slot/overflow-centre additions, stage/desktop position mapping,
allocation deferral, reduced motion (including inline completion), and cleanup during each
phase. Static/unit checks only; no probe or GNOME Shell session was run in this worktree.

Results: desktop **889** checks, import checker, strict schema dry-run, `git diff --check`
and cached ESLint **9.17.0** with `tools/lint.sh`'s default file list pass. The lint script
cannot reach npm (`EAI_AGAIN`), so ESLint was run directly from its existing cache.

## Rev 7 — Trash, Home screen preferences and file actions (2026-11-10)

Explicit user request; supersedes the earlier always-visible widgets and the short file menus.
Implementation stays on `desktop-extras`, uncommitted, without a Shell session or probe.

### Trash

- New boolean `desktop-trash-enabled`, default **true**. Show one `{type: 'trash', col, row}`
  item while this and `desktop-icons-enabled` are on. After the first desktop scan, place it
  in the first free cell scanning rows bottom-to-top and columns right-to-left. A full grid
  defers creation until space is available. Moving uses normal grid persistence; hiding or
  removing it keeps the saved position. Only the first Trash in a malformed store is shown.
- Label/accessibility name **Trash**; themed **user-trash** / **user-trash-full** at 48 dp.
  Monitor `trash:///` and query `trash::item-count` asynchronously with the host's cancellable.
  Coalesce overlapping monitor events, retry a query when an event arrives during one, and
  reject results after disable or a new enable generation. Cancel/disconnect the monitor at disable.
- Open/double-click launches `trash:///` with the default file manager and Shell launch context.
  Menu: **Open**, **Empty trash**, **Remove from home screen**. Remove turns the key off.
  Delete ignores Trash, including in mixed selections; no menu ever trashes Trash itself.
- Dropping a desktop file or directory on Trash uses the same async `trash()` path as Delete.
  App shortcuts, places and widgets are not trash targets.
- Empty trash opens a rename-style modal (radius 28 and the same surface, shadow and pills):
  **Empty trash?** / **All items in the trash will be permanently deleted.** / **Cancel** / **Empty**.
  Cancel has initial focus; opening/cancelling does no deletion. Confirm prefers async
  `org.gnome.Nautilus.FileOperations2.EmptyTrash(false, {})`; when that service/interface/method
  is unavailable, recursively enumerate and delete `trash:///` children using async Gio calls,
  without following symlinks. Denial, timeout or cancellation never starts a fallback delete.
  Errors remain in the dialog. The monitor updates the icon as deletion completes.

### Dedicated Home screen page

`prefsPages.js` adds page **Home screen**, name `home-screen`, icon `user-desktop-symbolic`,
following Appearance. This is the user's explicit exception to README's simpler-preferences rule.
Move the existing desktop/circles/taskbar rows here, without duplicates elsewhere:

| Group | Rows / keys |
|---|---|
| Desktop | Desktop icons (`desktop-icons-enabled`), Widgets (`desktop-widgets-enabled`), Trash icon (`desktop-trash-enabled`), Add new apps to home screen (`desktop-add-new-apps`), Desktop folder location |
| Appearance | App icons in circles (`app-icon-circles`), Icon labels (`desktop-icon-labels`) |
| Taskbar | Always show Taskbar (`taskbar-always-show`) |
| Context menu | Home settings toggles in the right-click menu (`desktop-menu-enabled`) |

- New booleans `desktop-widgets-enabled` and `desktop-icon-labels` both default **true**.
  Widgets off hides saved widgets, Browse widgets, and guards picker/add calls. Desktop icons
  off still allows widgets when their own key is on. Labels off hides desktop item labels while
  retaining accessible names. All positions, widget configuration and Notes text remain saved.
- Desktop folder location is a read-only XDG desktop path (fallback `~/Desktop`) with an **Open**
  button that launches the directory asynchronously; preferences does not change its location.
- Expanded background-menu Home settings ends with **More home settings** (spec 16 Rev 7).
  It closes the menu, sets new string `prefs-initial-page` to `home-screen`, then calls
  `extension.openPreferences()`. `prefs.js` reads and resets this one-shot key on startup and
  selects the page. Empty/default value leaves the usual starting page.
- All new keys have summaries/descriptions. Schema ID, UUID, Shell versions and session modes
  still match `metadata.json`; this needs no metadata identity change.

### Files and filesystem folders

Single-item menu order is now **Open**, **Open with…**, **Copy**, **Rename**, **Compress…**,
**Pin to Stash**, **Properties**, **Move to trash**. App/place/app-folder/widget menus retain
those items' existing behavior. Multi-selection adds **Compress…** and **Pin to Stash** for
its file subset, before the existing separate trash/remove actions; Trash is excluded from both.

- **Open with…** asynchronously queries content type and opens a second popup with recommended
  apps followed by all apps for that type, deduplicated by AppInfo equality and with their icons.
  Choosing one launches the URI asynchronously with Shell's launch context. Last row
  **Other application…** opens the containing directory without a portal. Late metadata
  cannot create a popup after the source actor disappears or the feature is disabled.
- **Compress…** reuses the rename card, entry, validation, clear icon, pills and inline error.
  Initial name is `<name>.zip` (or the first installed format); multiple files use `Archive.zip`.
  Format pills offer `.zip` for File Roller/zip, `.tar.xz` for File Roller or tar+xz, and `.7z`
  only with 7zz/7z. Changing format updates the suffix after restoring entry input focus.
  No archiver: show an installation hint and do not submit.
- Run `file-roller --add-to=<target>` when installed, otherwise zip, tar or 7-Zip, with literal
  argv via `Gio.SubprocessLauncher` and async communication. Work in the desktop directory;
  build in a hidden unique staging directory, then async-move the completed archive into place
  without overwrite. Scan discovers it normally. Failures show stderr and clean partial output;
  disable cancels communication, terminates/waits for the child, then cleans staging.
- **Pin to Stash** calls the existing session-bus
  `org.gnome.Shell.Extensions.Andromeda.Tote.Pin(as uris)` on its existing Shell object path.
  Only files/directories are passed; hide the row and guard the action when `tote-enabled` is off.
- **Properties** asynchronously calls `org.freedesktop.FileManager1.ShowItemProperties([uri], '')`.
  `lib/desktopActions.js` shares these transports, app enumeration, archive commands and async deletion.
- New filled symbolic Material glyphs: `andromeda-{open-with,compress,pin,properties}-symbolic.svg`.
  Pin and Properties convert launcher's `ic_pin` / `info_24px`; remaining paths use Material
  `open_with` / `archive`. Preserve source viewports, use `Gio.FileIcon`, and extend `NOTICE.md`.

Validation: `gjs -m tools/desktop-test.js` passes **1288** checks; `gjs -m tools/widgets-test.js`
passes **243**. New checks cover placement/movement/visibility, async icon queries and teardown,
Trash drop/Delete/confirmation/fallback/error paths, ordered file/folder/multi-selection menus,
mocked D-Bus and app launches, archive tools/formats/subprocess errors/collisions/cancellation,
and real schema bindings on a memory backend with headless preferences widgets. Strict schema
dry-run, import checker, cached ESLint **9.17.0** with the full default file list and diff whitespace
checks pass. `tools/lint.sh` cannot reach npm (**EAI_AGAIN**), so cached ESLint supplies its lint
check. No GNOME Shell, probe, real trash operation, or visual validation was run.

## Rev 8 — Icons stay through desk switches and fade with the overview (2026-11-11)

User report: swiping between desks makes the desktop icons vanish; swiping up to the overview
hides them at once instead of fading them.

Cause: the icon layer is a child of `Main.layoutManager._backgroundGroup` (inside
`global.window_group`). A desk switch paints stock `MonitorGroup`s above `window_group`, and their
`WorkspaceBackground`s (workspaceAnimation.js) only clone wallpaper and DESKTOP-type windows, so
the layer is covered. The overview hides `window_group` (`layoutManager._updateVisibility`) and
`_syncVisible` hides the layer on `showing`.

Behavior:
- **Desk switch.** Every `workspaceAnimation.js` `WorkspaceBackground` on the layer's monitor
  shows the icons above its wallpaper, so they slide with each desk on a touchpad swipe (the
  same icons are on every desk) and stay put with the stationary wallpaper of the Super+N /
  keyboard switch (desksAnimation.js). They are `Clutter.Clone`s of the layer at its work-area
  position and size (no scaling); nothing is cloned when the layer is hidden (fullscreen window,
  overview, feature off, no monitor).
- **Overview.** From `showing` until `hidden`, a clone of the layer sits in `overviewGroup` just
  above the Andromeda desks backdrop of the layer's monitor (`andromeda-desks-backdrop`) and below
  everything else, so the blurred wallpaper fades in over it and the window cards stay above.
  Its opacity follows the controls' state adjustment: `255 * (1 - clamp(value / 0.5, 0, 1))`,
  gone by half way to the window picker, back in as the overview closes; it follows a finger
  swipe, a canceled swipe and Super alike. Without that backdrop (stock overview) there is no
  clone, as before. On `hidden` the clone is destroyed and the real layer shown.
- Menus, folders, drags and selection still close on `showing` as before.

## Rev 9 — .desktop launchers make app folders too (2026-11-11)

User report: "I cant drag apps into another app to make a folder."

Cause: not a regression. App folders (Revs 5 and 6) accepted only `app` items (apps added with
"Add to home screen"). The user's home screen is made of Brave web-app `.desktop` launchers in
`~/Desktop`, which the desktop shows as `file` items resolved to their app (Rev 3 launchers). A
file dropped on a file that isn't a directory was refused, so the icon snapped back. App on app
still worked (checked in a nested shell at 1.667 scale, and the probe's real-pointer drag).

Behavior, as on the Googlebook, where any app shortcut dropped on another makes a folder:
- **App shortcuts** are `app` items and `file` items whose `.desktop` file parses as a launcher
  (`DesktopAppInfo`). Malformed launchers and every other file stay ordinary files.
- Dropping an app shortcut on another one makes an app folder in the target's cell; dropping one on
  an app folder adds it at the end. Apps and launchers mix in one folder. The accept circle,
  mini-icon animation, in-place panel, inline rename and drag-out work as in Revs 5 and 6 for both.
  An ordinary file on an app shortcut is still refused.
- **Storage.** A folder's `apps` list holds app ids (strings) and `{"file": "<name>"}` entries for
  launchers. **The launcher file stays where it is on disk**: the folder only groups the icons on
  the home screen, like the launcher's own folders, so Nautilus still shows the files in
  `~/Desktop` and nothing is moved, converted or deleted. A rescan doesn't add a file item for a
  launcher that's in a folder.
- A launcher deleted or moved away outside the desktop leaves its folder on the next scan. A
  launcher renamed to another valid `.desktop` launcher stays grouped under its new name; one
  renamed or edited into anything else (e.g. `notes.txt`, a malformed entry) leaves the folder and
  the scan puts it on the grid as an ordinary file. A folder left with one entry becomes that
  shortcut in the folder's cell, and a folder left with none is removed (the same rule as dragging
  the last apps out). If that folder is open, it closes first, committing any name being typed to
  the folder; a rename that finishes after the folder became a shortcut is ignored, so it never
  overwrites the surviving file's name.
- A folder's preview and open panel follow its entries' visibility, names and launcher file
  versions: an edited launcher (new icon or name) rebuilds the preview, and an open panel closes
  with its rebuilt source icon.
- Dragging a launcher out of a folder, or removing the folder, puts the `file` item back on the
  grid. Dropping a launcher from a folder onto a directory or the Trash moves or trashes the file,
  and the next scan removes its entry from the folder.
- Opening a launcher from a folder closes the folder and launches it as on the grid. Launching still
  needs the execute bit and user ownership; otherwise the file opens in its default app.

Tests: `tools/desktop-test.js` covers launcher-on-launcher folders, the entries on disk, rescans,
mixed folders, removing a folder and the pruning on delete. The probe step `desktopIcons` now also
drags one `.desktop` launcher onto another with the virtual pointer. Before the fix that check
fails; the app-on-app check never covered launcher files.
Review fixes (Codex): pending folder name vs. a scan collapsing the folder, renamed launchers
leaving folders, and stale previews after a launcher edit, each with a `tools/desktop-test.js` case.

## Rev 10 — Drop files from other apps (2026-11-11)

User report: files can't be dragged from Files (Nautilus) onto the desktop.

Cause: a Wayland client drag is offered only to the client surface Mutter picks under the
pointer. The desktop layer is a shell actor, so Files never sees a target there.

Design:
- **Drop window.** `desktop-drop.js` is a GTK4 client (gjs, `GSK_RENDERER=cairo`, `GTK_A11Y=none`)
  with one undecorated, fully transparent window and a `Gtk.DropTarget` for `Gdk.FileList`
  (COPY | MOVE, preloaded). `lib/desktopDrop.js` spawns it 500 ms after the feature enables
  (user mode only) and keeps it running: it is ready about 0.3 s after spawning, so the first
  drag after login works. It restarts after 2 s if it dies (three tries without a `ready`) and is
  killed in `disable()`; it also exits when its stdin closes.
- **Stacking and picking.** In `window-created` (matched by pid) the shell sets the window to
  `Meta.WindowType.DESKTOP`, calls `hide_from_window_list()` and `stick()`. The DESKTOP layer
  puts its actor directly above `_backgroundGroup` (the icon layer) and below every other
  window, on every desk; Mutter never focuses it on map and marks it skip-taskbar, so the
  taskbar, Alt+Tab, overview and desk thumbnails ignore it. Its frame follows the layer's area.
  The actor stays at opacity 0, and has an empty clip (no paint, no pick) except while Mutter's
  `MetaDnd` reports a client drag (`dnd-enter` … `dnd-leave`, not emitted for the shell's own
  icon drags), the overview is hidden, the layer is visible and desktop icons are on. Clicks,
  the background menu and icon drags reach the shell as before.
- **Action.** The window prefers MOVE when every file is local and on the desktop folder's file
  system, else COPY (the Files rule); Mutter applies Ctrl (copy) and Shift (move) on top, and
  the helper reports the action it got.
- **Feedback.** The helper reports `enter`/`motion`/`leave` in its own coordinates; the shell
  adds the frame origin and shows the existing cell outline where the drop would go, the same
  outline an internal file drag shows (the app folder accept circle stays app-only).
- **Where it goes** (`_externalDrop`): one directory icon (file or place) or Trash under the
  pointer takes the drop, like internal file drops (moved or copied into the directory; Trash
  trashes the sources). Otherwise each file takes a free cell, the pointer's cell first, then
  the nearest free cells (`nearestFreeCells` in `lib/desktopStore.js`: by distance, ties in
  reading order; widget spans are occupied). An occupied non-target cell therefore drops next
  to it rather than refusing.
- **Transfer** (`dropFiles`, `_transfer`): async Gio with the Paste keep-both names
  (`name (2).ext`). Move uses `move_async`, falling back to copy + delete for a folder across
  file systems; copy reuses `_copyTree`. A file moved from the desktop folder itself only
  changes its icon's cell. The chosen cell is remembered by final name (`_dropCells`) and used
  by the scan that discovers the file while that cell is still free. Moving a folder into
  itself is refused. Drops outside the grid, in the overview, over a fullscreen window or with
  desktop icons off are ignored (the window is not pickable then).

Review fixes (2026-11-11):
- The helper reports its logical size (`ready`/`size`); the shell maps drop and motion points by
  frame size / reported size (`surfaceToStage`), so integer scaling with unscaled stage views
  (physical layout) lands on the right cell. Logical layout (fractional scaling) stays 1:1.
- When the preloaded file list arrives after `enter`, the helper calls `drop.status()` with the
  recomputed preference at once (GTK does not renegotiate), so a stationary release on the same
  file system moves; Ctrl and Shift still override in the compositor.
- In a mixed drop, desktop files that only move are relocated and saved before any external
  transfer starts, so a scan during a transfer finds the new file's cell already vacated.

Out of scope: dropping in the overview, on secondary monitors, onto app icons or widgets
(they drop beside them), and non-file data such as text.

Validation: nested shell (`wl-drop`) with real Files and a GTK4 drag-source client driven by a
virtual pointer: a same-file-system drag moved the file to the cell under the pointer; Ctrl
copied; a cross-file-system two-file drag onto an occupied cell copied both into the nearest
free cells; a drag onto a folder icon moved the file into it; a desktop file dragged from a
client only moved its icon; a second desk works; the first drag after startup works; the cell
outline shows during the drag. Afterwards the background menu, icon selection and internal icon
drags still work, the helper has no taskbar entry or overview card, and the shell log has no
JS ERROR or CRITICAL. After the review fixes: `tools/desktop-drop-test.js` (helper wiring:
preferences, renegotiation on preload, negotiated Ctrl copy) **11** checks; desktop **1331**;
a nested drop at 1.667 logical scale still lands on the cell under the pointer. Integer scaling
is covered only by the mapping unit test (the devkit monitor offers no scale 2). Helper memory: Pss about 22 MB with Cairo (35 MB plus about 40 MB of GPU
memory with GL). `gjs -m tools/desktop-test.js` passes **1326** checks (new: drop cells,
copy/move, keep-both, directory target, local move, refused drops, `nearestFreeCells`).

## Rev 11 — Long-press band leak and resize handle placement (2026-11-11)

Found while checking a headless probe failure ("empty right click reaches stock background").
Right-click, primary click and long-press on empty desktop space all worked in a nested shell; the
probe was clicking the default Trash, which Rev 7 puts in the bottom-right cell. Two real bugs
turned up on the way:

- **Long-press left a live band.** A primary press on empty space starts a pending band; a long
  press opens the stock menu, whose grab swallows the release, so the band stayed. After the menu
  closed, plain pointer motion (no button) crossed the drag threshold, took a stage grab on the
  layer and drew a band that followed the pointer. Every later press then arrived only through the
  layer, started a new band, and lost its release inside that grab, so the desktop stayed stuck in
  band mode until a lucky click. A band now ends (canceled, restoring the pre-press selection) on
  any motion without button 1 held, as it already did on motion while the background menu is open.
- **Widget resize handles were stacked in the widget's center.** The four handles sit in the
  `DesktopItem`'s `BinLayout`, which centers a non-expanding child whatever its alignment; they now
  set `x_expand`/`y_expand`, so `x_align`/`y_align` put them on the frame's edge midpoints (±4 dp
  translation as before).

Probe: the desktopIcons step clicks a free cell's center instead of the bottom-right corner and
adds a long-press check (menu opens, then motion leaves no band or grab); the desktopMenu step
expects Rev 6's scaled previews and Rev 7's fourth Home settings row and waits for the spring to
settle; the widgets step drops Battery above the Trash and waits a frame between pressing a resize
handle and moving (a press dispatched with a later motion in the same frame targets the actor
under the moved pointer).

## Rev 12 — desktop.json could be left empty by flush (2026-11-11)
`DesktopStore.flush()` (disable, i.e. lock/logout) canceled an in-flight
`replace_contents_bytes_async` and then replaced the file synchronously. A canceled GLib replace
racing the sync one left the file **empty** (2 in 2000 runs on tmpfs; `desktop-store-test` failed
about half its runs on master), which would lose the whole desktop layout. flush() no longer
cancels: the async writer finishes, and its callback rewrites the flushed snapshot (the existing
late-writer restore path). Uncancelled races: 0 empty in 1000 runs.

## Rev 13 — open folder polish (2026-11-11, design pass)
- While an app folder's panel is open, its own desktop cell (under the panel, same origin) has
  no hover/selection fill (`andromeda-desktop-folder-open`): the cell's 16 dp fill showed past the
  panel's 28 dp top-start corner as a gray crescent. The class is removed when the panel's root is
  destroyed (unless the cell went first).
- Items inside an open folder use an `onSurface` state layer for hover/focus (8% light, 12% dark,
  from dynamic color). The static white 12% layer was invisible on the light panel.

## Rev 14 — rename clash shown live (user, 2026-11-11)
- New folder already picks a free name ("New folder (2)", …). The rename dialog only learned of a
  clash from Gio after Rename ("Can't rename file, filename already exists", in #ffb4ab, unreadable on
  the light dynamic-color card), and Rename stayed colored while disabled.
- Now, as you type, a name used by another visible desktop file or folder shows "A folder/file with
  that name already exists" and grays Rename (M3 disabled filled: on-surface 12 % fill, 38 % text);
  Enter does nothing. Renaming to the unchanged name just closes. A clash the live check can't see
  (hidden file, not yet scanned) maps Gio's EXISTS to "A file or folder with that name already exists".
- The error text uses the scheme's `error` color (static light fallback #b3261e).
- (follow-up) The grayed look is a class, `andromeda-desktop-rename-disabled`, on a selector that beats the
  shared `.modal-dialog.andromeda-dialog … .modal-dialog-button` rules (specificity 4), which had kept
  the button primary. `:insensitive` rules lost to those rules too. Nested-verified (blue and green schemes).

## Rev 15 — folder removal animations (user, 2026-11-11)

Dragging an app or `.desktop` launcher out of an app folder now animates its source icon as
well as its destination. The **350 ms** forward creation and **100 ms** accept/rest
animations remain as described in Rev 6.

| Apps left | Visual and timing |
|---|---|
| Two or more | Surviving mini `IconPlate`s move and scale to their new `folderPreview()` slots over **400 ms**, `EASE_IN_OUT_SINE`. A previously hidden **fifth** item enters transparently from the overflow center. Removing a hidden item leaves previews in place. The circle stays at rest. |
| Exactly one | Grow the survivor from **slot 0** of a **2-item** preview to the full **48 dp** icon over **200 ms** (initially **350 ms**), with `EASE_IN_OUT_SINE`. Start at slot 0 even if the survivor was in slot **1**. Shrink the temporary circle from **1 to 0** about its center on the same timeline and show the real shortcut on completion. |
| None | Scale the empty circle **1→0.8** and fade **255→0** over **200 ms**, `EASE_OUT_QUAD`, then destroy it. |

- `_takeFolderApp()` captures independent plates and a `_folderCircle()` before changing the
  entries. The store still removes the entry, unwraps a one-entry folder in place or deletes an
  empty folder, and saves immediately. Only the visuals wait. Scan-driven launcher pruning
  through `_settleFolder()` remains instant.
- The first render retains one pending removal and hides only the replacement's icon. An owned
  `Meta.LaterType.BEFORE_REDRAW` waits for nonzero stored allocations before easing; an empty
  folder uses its captured bounds. There are no allocation signals or `get_allocation_box()`
  reads. Positions and sizes respect `unit()` at both theme scales.
- `_folderDuration()` makes every new ease **0 ms** with animations off; inline completion is
  safe. Completion, cancellation, a new drag, a later re-render, target destruction, hiding,
  opening any app folder and disable release temporary actors, transitions and Meta laters.
  Source and destination animations have separate ownership, so dragging into another app or
  folder can animate both simultaneously. Opening a folder also clears an active create/add.
- The drag-out path already records `_drag.snap` in `acceptDrop()`, transfers it in `endDrag()`
  and runs `_snapToCell()` on render. Removal queues alongside it: landing retains the ordinary
  **200 ms**, `cubic-bezier(0.2, 0, 0, 1)` grid drop, with no change to that existing animation.

Validation: `gjs -m tools/desktop-test.js` prints **desktop-host: 1952 checks passed**. New checks
cover all three outcomes, endpoints/curves, both theme scales, removing either item of a pair,
overflow promotion/removal, immediate persistence, ordinary grid landing, simultaneous source
and destination animations, allocation deferral, completion, pending/running cleanup and
zero-duration synchronous completion. `tools/lint.sh features/desktop.js tools/desktop-test.js`
passes offline using cached ESLint **9.17.0** (a temporary `node_modules` symlink, removed after
the run); npm's registry lookup failed with `EAI_AGAIN`. `git diff --check` passes. No GNOME
Shell or D-Bus session was run; visual behavior still needs a user-session check.

## Rev 17 — Googlebook Remove with Undo (user, 2026-11-11)

Folder Remove now deletes the folder and its entries instead of unpacking them onto the
grid. App IDs are dropped; `{file: name}` launcher entries are moved to trash so a scan
cannot resurrect their shortcuts. App and place menus say **Remove**; folder **Rename** /
**Remove**, widget **Remove**, and file **Move to trash** keep their labels. The Trash icon's
**Remove from home screen** still only switches its setting and creates no snackbar.
Existing Open and other unrelated menu actions remain.

Every successful Remove or Move to trash shows **Item removed** with **Undo**. One removal
(or one multi-selection batch) owns the request. A later removal commits the earlier one.
Removal saves immediately; Undo saves restored snapshots again, retaining item order,
col/row, widget size/config, folder name and entry order. Occupied cells use `_freeCell`
with the restored item's span. Nothing is persisted as Undo state.

Undo enumerates `trash:///` asynchronously, matches `trash::orig-path` to the saved original
path and chooses the newest `trash::deletion-date`. Gio moves back without OVERWRITE,
using the feature's cancellable. Missing entries, occupied names and I/O errors leave
those files unrestored, while every other recoverable entry is restored. Failed folder
file entries are omitted; a new file occupying their old path stays intact. The desktop
waits for any older scan before inserting snapshots, then
rescans after restoring; partial failure shows **Can't undo. Go to Files app to restore.**
without an Undo action. An untrashed launcher whose initial trash operation failed can be
scanned back onto the grid; Undo folds that still-existing file back into its folder.

`features/desktopSnackbar.js` is a registered St widget in `Main.layoutManager.uiGroup`,
the same layer as desktop menus and folder popups. Undo is focusable and its root is a
focus group, with no modal grab or focus change on appearance. A null-stage Clutter event
filter observes outside button/touch presses (including presses over clients), always
propagates input and never cancels the child button's ClickGesture. Timeout/outside/Undo
clear the request immediately and animate out; replacement, disable/lock and monitor or
desktop/taskbar geometry changes destroy it immediately. The desktop feature runs only
in `user` mode, so locking calls disable. Every timer/filter/focus group is released, and
all asynchronous completions check the enable generation. Widget removal fades and Rev 15
folder drag-out animations remain; removing a whole folder never starts its drag-out dissolve.

### Remove and Undo dimensions

**Remove** applies to apps, widgets and folders with their contents. Keep **Rename**
and **Move to trash** where specified above. The desktop uses the snackbar values
below. The older view used **180 ms** entry/exit, **12 sp** for shrunken text and a
**4000 ms** small-screen timeout.

| Element | Behavior |
|---|---|
| Text | **Item removed**, **Undo**, or **Can't undo. Go to Files app to restore.** Use the same removal message for files. The reference file action reads **Item moved to trash**. |
| Request | One active request. Replacing it commits the earlier request. Undo runs once. The timeout is **6000 ms**. |
| Anchor | Bottom-center on the desktop monitor, **30 dp** above the taskbar boundary in the work area, including when the taskbar is hidden. |
| Surface | **48 dp** high, radius **24 dp**, maximum width **504 dp**. Clamp natural width between `min(screen − 2×72, 504)` and `min(screen − 2×6, 504)`. The side margin bounds are **72 / 6 dp**. |
| Padding and type | **8 dp** row, label and action padding. A wide desktop uses the full **504 dp** surface. Label and action are single-line **14 sp** in the same style, with regular **400** label weight and bold **700** action weight. |
| Motion | **200 ms** entry, **100 ms** exit. Scale **0.9↔1** from pivot **(0.5, 1)** with cubic Bézier **(0.4, 0, 0.2, 1)**. Alpha is linear **0↔1** (St **0↔255**). Use `ease` and `setTimelineBezier`. |
| Colors | Background neutral tone **95** in light and **#212121** in dark. Label onSurface and action primary (light primary tone **40**). Static background/text/action fallbacks are **#f4eff4 / #1d1b20 / #6750a4** in light and **#212121 / #e6e0e9 / #d0bcff** in dark. Hover/focus uses **12%** primary. |
| Outside press | Button/touch presses dismiss and propagate the input to the underlying target. |

### Deliberate platform differences and limits

- Restore files through Gio trash metadata and moves.
- Model **3 dp** elevation with a GPU soft shadow, **y=3, blur=6, alpha=0.25** and
  radius **24**. Use the inherited font and the existing M3 fallback palette.
- `St.Settings.enable_animations` makes the durations **0 ms** with reduced motion,
  following `_folderDuration`. The timeout stays **6000 ms**. Keyboard focus is
  available during normal navigation.
- Undo is memory-only. Disable (including lock), replacement, timeout and monitor/geometry
  changes commit it. A full desktop with no free cell keeps the saved cell for normal
  rendering/arrangement, matching the host's existing no-space fallback. A partial restore
  can retain a folder with fewer entries to preserve its name/order; failed file entries
  are omitted rather than wrapping or moving the new file at their old path.

Validation: `gjs -m tools/desktop-test.js` prints **desktop-host: 2027 checks passed**.
Coverage includes row labels, whole-folder deletion/trashing, rescans, saved positions /
name / order / widget size/config, newest trash match, real async Gio restoration, occupied
names and missing trash entries, partial failure, replacement/stale callbacks, timeout,
focus/input propagation, source geometry/curves at theme scales **1 and 2**, reduced-motion
synchronous completion, monitor/geometry changes, disable/re-enable and all prior widget /
Rev 15 animation checks. Trash tests use a temporary backend and real Gio moves confined
to `/tmp`, never the user's trash or dconf. `tools/lint.sh` passes for touched JavaScript
with cached ESLint **9.17.0** and a temporary `node_modules` symlink removed after the run;
`git diff --check` passes. No schema changes. No GNOME Shell or D-Bus session was run;
actual St rendering, GVfs trash integration and accessibility navigation remain unverified
in a real user session.


## Rev 16 — mounted drives on the desktop (user, 2026-11-11)

User: "there should be a toggle in the Home settings (enabled by default) that shows mounted drives,
positioned at the top right. If there are multiple drives, the second drive should be underneath."
Not a Googlebook feature (its launcher has no drive items); behavior follows GNOME conventions.

- New boolean `desktop-drives-enabled`, default **true**, summary "Show mounted drives on the
  desktop". Drives show while this and `desktop-icons-enabled` are on.
- **Home settings switch** "Mounted drives", second in the list (after Desktop icons, before Always
  show Taskbar). **Prefs row** "Mounted drives" in the Home screen ▸ Desktop group after "Trash
  icon" (this group is the explicit exception to simpler preferences).
- **Which mounts:** `Gio.VolumeMonitor.get().get_mounts()` minus shadowed mounts
  (`is_shadowed()`), mounts whose root isn't a native local path (`get_root().get_path()` null, e.g.
  smb/sftp/mtp), and the desktop directory or anything containing it. Order = monitor order, stable
  by mount root URI. Watch `mount-added`, `mount-removed`, `mount-changed` (connectObject; coalesce
  into one re-render on a later/idle that disable removes). No polling.
- **Items are transient:** `{type: 'drive', uri}` built from the live mount list each render and
  never written to `desktop.json`. They aren't draggable (drag start ignores them); they can be
  selected, focused and opened from the keyboard like other items.
- **Placement (top right, then underneath):** the drives take cells in the rightmost column from
  the top row down (drive 1 at row 0, drive 2 at row 1, …); a cell already holding a visible stored
  item is skipped (the drive takes the next free cell down; at the column's bottom it continues at
  the top of the next column to the left). Drive cells count as occupied for everything that picks
  a free cell (new apps, new folder, paste, drops, Trash's first placement, `arrange()`), so nothing
  lands under a drive; a stored item dragged onto a drive cell is treated like a drop on any
  occupied non-target cell (falls back the same way). When a drive goes away its cell is free again;
  stored items never move because of drives.
- **Look:** label = `mount.get_name()`, accessible name the same; icon = `mount.get_icon()` at the
  48 dp icon size, same plate/label rules as places.
- **Open** (click/Enter/double-click as for places, and menu **Open**): launch the mount root URI
  with `Gio.AppInfo.launch_default_for_uri_async` and the shell launch context.
- **Menu:** **Open**, then **Eject** when `can_eject()`, otherwise **Unmount** when
  `can_unmount()`. Use the stock `ShellMountOperation` (`resource:///org/gnome/shell/ui/shellMountOperation.js`)
  so busy/password dialogs work; `eject_with_operation` / `unmount_with_operation` async with
  `Gio.MountUnmountFlags.NONE`; on failure show a Shell notification with the error message (not
  for `IOErrorEnum.FAILED_HANDLED`). No Remove-from-home-screen (the toggle hides drives).
- **Delete key / multi-selection:** drives are never trashed or removed; mixed-selection menus and
  counts skip them.
- **Drops onto a drive:** desktop files/directories and external file drops onto a drive **copy**
  into the mount root (cross-filesystem convention), with the existing name-clash suffix rules and
  async Gio copy; app shortcuts, places, widgets and folders do nothing.
- Desktop icons off hides drives; toggling either key re-renders without a rescan of the desktop
  directory.
- enable/disable: the volume monitor signals are disconnected, pending laters removed, any in-flight
  eject/unmount/copy canceled with the host cancellable.

Unit coverage in `tools/desktop-test.js`: mount filtering (shadowed, non-native, desktop dir), top-right
placement with 1/2/3 drives, skipping an occupied top-right cell, column wrap, free-cell pickers
avoiding drive cells, nothing persisted, Delete/multi-select skip drives, menu Eject vs Unmount, and
the key/toggle wiring. Out of scope: the folder/remove/snackbar code (31 Rev 15/17, other branches).

Implementation (2026-11-11): drives live in a separate map keyed by mount-root URI and join
`_visibleItems()` after stored layout is resolved; they never enter the store. Volume-monitor signals
share the existing render later, removed on disable. Eject/Unmount use stock Shell mount dialogs, and drops
reuse the asynchronous directory-copy and keep-both helpers. The prefs row lives in `prefsPages.js`,
which `prefs.js` uses to build the Home screen page. Folder/removal/snackbar behavior is unchanged;
`drop()` only gains a guarded drive-helper call. Desktop host/store/drop, widget and lifecycle tests,
strict schema validation and ESLint pass. The probe includes a toggle/non-persistence check; Shell
rendering and real-device busy/password dialogs remain unverified in the sandbox.

## Rev 18 — item menus keep an 8 dp edge margin (2026-11-11)
- Item menus (right-click on an icon, folder, widget, drive or Trash) for right-column items opened
  flush against the screen edge: stock BoxPointer clamps to the work area with no margin. `_popup`
  now wraps its own menu's `_reposition` to keep 8 dp from every work-area edge, as the desktop menu
  does (16). Nested-verified: a column-10 item's menu ends 8 px from the edge. Found by session 21.

## Rev 19 — drag the whole desktop selection (user, 2026-11-11)

Dragging a selected item moves every selected desktop item, including widgets and mixed
widget/icon selections. Rubber band, Ctrl and Shift keep their existing selection behavior.
Grabbing an unselected item selects and drags only that item; entries inside an expanded
app folder still drag alone. Mounted drives stay in place even in a mixed selection.
Widget body drags participate; resize handles and the Notes editor retain their own input.
Single-widget frames and resize behavior are unchanged.

- The grabbed item remains the stock Shell DND actor. Each companion uses one full-size
  `Clutter.Clone` in the stock drag layer, with the original at opacity 0. Monitor motion
  positions companions immediately at their original grid offsets, including widget spans.
  A pool of outlines previews each grid destination at its full span, without motion eases.
- `groupDragCells()` in `lib/desktopStore.js` translates and clamps the bounding rectangle
  as a whole. It reserves valid destinations before assigning displaced members the nearest
  free rectangle of their span (Manhattan distance, row-major ties). Selected items do not
  block each other at their old cells. A group that cannot fit is rejected as a whole.
  Assignment runs only when the candidate cell changes, rather than on every pointer pixel.
- An empty-grid drop updates all member cells with one `_changed()` / store revision. Each
  surviving actor snaps from its own last drag position through the existing 200 ms source
  animation and Bézier curve; cleanup owns the whole set. Selection retains the same items.
- A Trash drop uses the existing batch removal/Undo path for selected files only; Trash,
  drives, widgets and other non-file items are excluded. A drive/directory drop transfers
  every selected file using the existing per-file policy (copy to drives, move to folders).
  An app-folder or shortcut target accepts the whole group only when every member is a
  shortcut; it appends all entries or creates one folder containing target + members, with
  one store change. Mixed groups instead move on the grid, without partially entering folders.
- Escape, stock cancellation, revoked grabs, overview, source/companion destruction and
  disable release all clones, restore surviving originals and hide outlines without moving
  cells or saving. Disable destroys the outline pool with the desktop layer. Folder entries
  consumed by a successful folder drop and files removed by a successful transfer naturally
  leave the desktop selection with their desktop actors.

External-file requirement: dropping into Files or another client should export every selected
file URI. Inspection found that today's `DesktopItem` exports **no URI**, including a single
file: stock Shell DND is internal to the compositor. Stash solves native Wayland exports by
arming a GTK drag surface **before the original mouse press** (`lib/toteDragSurface.js`).
That bridge is outside this change; external URI export remains outstanding and cannot be
enabled by simply attaching a URI list to the stock drag actor.

Checks: `tools/desktop-drop-test.js` covers layout preservation, every clamp direction,
Manhattan/row-major fallback, reserving other members' cells, mixed widget rectangles and
whole-group rejection. `tools/desktop-test.js` covers cloning, per-cell caching, pooled spans,
one-change commits, all-member snapping, unselected starts, folder/mixed/file targets and
every cancellation path above. Probe step **`desktopGroupDrag`**, focused mode
**`PROBE_MODE=desktop-group-drag`**, uses rubber bands and stepped virtual-pointer DND for
three files, collision with a fourth file, Escape, two widgets + one icon dragged by a widget,
and two shortcuts entering an app folder. It checks one store revision per move/folder drop
and scans its shell log slice for `CRITICAL` / `JS ERROR`. The probe and visual checks must be
run outside the sandbox; no nested shell was run here.

Static validation: full `tools/lint.sh` passes with cached ESLint 9.17.0 (offline, temporary
`node_modules` symlink removed), `python3 tools/check-imports.py` and `git diff --check` pass.
`gjs -m tools/desktop-test.js`: **2416 checks**; `tools/desktop-drop-test.js`: **25 checks**;
`tools/desktop-store-test.js`: **37 checks**. No schemas or widget resize paths changed.

## Rev 20 — Drag apps from the drawer and taskbar onto the desktop (2026-11-11)

User: “dragging apps out of the app drawer or taskbar into the desktop should work”.
Launcher3's all-apps → workspace behavior also applies to the taskbar overflow grid.

- A Shell DND source with `.app` holding a `Shell.App` can drop onto the visible desktop
  grid with Desktop icons enabled. Use the same `_cellAt` placement as desktop items,
  with the draggable's visual grab offset when available and centered targeting otherwise.
  A free cell shows the existing 1×1 drop outline and offers `MOVE_DROP`. A shortcut or
  app folder shows the existing delayed folder target circle instead of the outline.
- A free-cell drop inserts `{type: 'app', app: id, col, row}` at that cell with one store
  change. Capture the drag visual's final stage position before Shell destroys it, then
  use the item drop's snap animation. Drops onto shortcuts create a folder of the two;
  drops onto app folders add the app, using the existing folder drop animation. Each
  folder operation also makes one store change.
- If a standalone shortcut already has that app id, move that same item instead of
  creating another shortcut, including the snap or folder drop animation. If the app
  already lives inside an app folder, leave it there: `NO_DROP`, no outline or folder
  feedback anywhere. The shared folder insertion path also refuses duplicate app ids.
- Disabled icons, a hidden desktop, overview, missing geometry, occupied non-shortcut
  cells and a grid with no space for a new shortcut offer `NO_DROP`, without an outline.
  The layer stays below windows; Shell picking reaches it only on exposed desktop.
- The source owns its stock DND lifecycle. Taskbar pinning and order change only when
  the taskbar accepts the drop; a desktop drop leaves both unchanged and lets the
  taskbar clear its gap as usual. The drawer still pairs `Main.overview.beginItemDrag`
  with `endItemDrag` on success or cancellation.
- Leaving the desktop (including crossing a window), Escape, drag-end, visual
  destruction, disabling icons, hiding the desktop and disabling the feature clear
  feedback. Canceled drops never add items. Remove every temporary DND monitor,
  draggable/visual signal, folder timer and animation during cleanup.

Checks: `tools/desktop-test.js` exercises the real desktop delegate/model without a
display: offsets and centered targeting, insertion, duplicate moves, snapshots and snap
animation, folder creation/insertion with one save, duplicate-folder rejection, full-grid
and visibility guards, leaving/re-entering, cancellation, visual destruction and disable.
Rev 19's group-drag helper and tests stay intact. No schema key is added.

Probe step **`desktopAppDrop`**, focused mode **`PROBE_MODE=desktop-app-drop`**, uses
stepped virtual-pointer drags from the drawer, pinned taskbar buttons and (when enough
apps are installed) the overflow grid. It checks exact cells, one store revision per
accepted drop, unchanged pin order, duplicate moves, folder creation/insertion, rejection
of apps already inside folders, Escape, paired overview signals and cleared drag resources.
It scans its shell log slice for `CRITICAL` / `JS ERROR`. Run outside the sandbox:

```sh
PROBE_MODE=desktop-app-drop tools/probe/runprobe.sh /tmp/probe-desktop-app-drop
rg 'CRITICAL|JS ERROR' /tmp/probe-desktop-app-drop/shell.log
```

Runtime probe and manual nested-shell checks are pending; no shell was started here.

Static validation: `tools/lint.sh` (cached ESLint 9.17.0, offline),
`python3 tools/check-imports.py`, `glib-compile-schemas --strict --dry-run schemas/`
and `git diff --check` pass. `gjs -m tools/desktop-test.js`: **2467 checks**;
`tools/desktop-drop-test.js`: **25 checks**; `tools/desktop-store-test.js`: **37 checks**.

Runtime follow-up (2026-11-11): Claude's saved log places all disposed-IconPlate
criticals at Escape followed immediately by release. Shell 51 dispatches release
during snap-back, starts a second cancellation and replaces the first ease; its
`onStopped` destroys the visual while the replacement ease still uses it. Drawer
and taskbar draggables now ignore further events while that animation completes.
Drawer cancellation retains its drag state through `drag-end`; app-list and search
rebuilds defer until then. Pinned/overflow source removal, replacement and grid
reflow also defer while Shell owns their grab/visual. The desktop refuses a stale
visual and retains only numeric bounds for its snap/folder animations.

The group probe now waits for the background press and band grab separately,
crosses the threshold in an empty gutter and waits for a paint before release.
It chooses a background corner by scene picking and reports actual selection,
expected intersections, requested/actual stage rectangles, geometry and pointer
coordinates on failure. `bandItems()` already uses stage coordinates and partial
intersection, including the work-area offset and widget spans; the three-file
rectangle excludes both fourth-file fixtures. No framebuffer-scale conversion is
needed. Both focused modes now actually apply/restore `PROBE_SCALE`; previously
the environment variable alone did not configure the display. Unit coverage
includes fractional grid spacing, translated work areas, cancellation reentry,
source retention and stale-visual rejection. Desktop host: **2492 checks**;
drop/store: **25/37**. Lint, import validation and whitespace checks pass. Claude
must rerun both runtime probes outside the sandbox; no probe was started here.
## Rev 21 — Denser desktop on large logical work areas (user request 2026-11-11)

- The ≥1920×1080 physical-pixel tier's **16×8 ceiling is removed**. For each axis, grow
  toward `max(1, min(1 + floor((available - 2*20 - 96) / 128), hardMax))`, where `available`
  is the logical work-area size in dp. Hard limits are **24 columns and 14 rows**.
- Preserve the Rev 3 capped table count as a minimum in that tier. This compatibility
  floor is necessary: the 128 dp formula alone would reduce the laptop from 12×7 to 11×6.
  Thus each axis uses `min(hardMax, max(oldCappedCount, pitchCount))`. Smaller physical
  tiers retain their table and Rev 3 fit cap, including 1366×768 at scale 1. The laptop at
  2560×1600 / 1.667 keeps exactly 12×7, the same 20 dp padding and identical steps.
- Cells remain 96 dp. Spread with 20 dp padding on each end. The launcher branch for
  ≥2776 dp width / ≥1368 dp height may still center cells with an 80 dp gutter, **only if**
  `count*96 + (count-1)*80 <= available`; otherwise use the 20 dp padding spread. Clamping
  negative padding alone is insufficient because the last cell would still overflow.
- Saved items keep their column/row; a larger grid adds free cells. A smaller grid uses
  the existing `arrange()` clamping/collision path. Widget spans remain unchanged.

The comparison below rounds monitor dimensions to logical pixels and reserves **60 dp of
height** in total, matching the reported 2560×1380 dp work area. Steps are horizontal ×
vertical in dp. Actual work-area reservations are still read from Shell and the taskbar.

| Monitor / scale | Logical work area | Old grid | Old steps | New grid | New steps |
|---|---|---|---|---|---|
| 1366×768 / 1 | 1366×708 | 11×5 | 123.0×143.0 | 11×5 | 123.0×143.0 |
| 1920×1080 / 1 | 1920×1020 | 15×8 | 127.4×126.3 | 15×8 | 127.4×126.3 |
| 2560×1600 / 1.667 | 1536×900 | 12×7 | 127.3×127.3 | 12×7 | 127.3×127.3 |
| 2880×1800 / 2 | 1440×840 | 11×6 | 130.4×140.8 | 11×6 | 130.4×140.8 |
| 3840×2160 / 1.5 | 2560×1380 | 16×8 | 161.6×176.0 | 19×10 | 134.7×138.2 |
| 3840×2160 / 2 | 1920×1020 | 15×8 | 127.4×126.3 | 15×8 | 127.4×126.3 |
| 5120×2880 / 2 | 2560×1380 | 16×8 | 161.6×176.0 | 19×10 | 134.7×138.2 |

`tools/desktop-store-test.js` and `tools/desktop-test.js` cover every row, work-area/UI scale
conversion, hard limits, gutter fit/fallback at both thresholds, saved cells and widget
spans. The desktop-icons probe now applies/restores `PROBE_SCALE`, checks 128–140 dp steps
on the large logical desktop and unchanged laptop counts/padding/steps. Claude runs Shell
probes; no probe was run in this worktree.

## Rev 22 — Clear desktop (user, 2026-11-12)

User: "In home settings in andromeda settings, offer the ability to clear the desktop."

- Preferences → Home screen → Desktop group: a **Clear desktop** row ("Remove all apps,
  folders and widgets from the desktop") with a destructive-styled **Clear** button. It asks
  first (Adw.AlertDialog: "Clear the desktop?", body "Apps, app folders and widgets are removed
  from the desktop. Files in your Desktop folder are not deleted.", Cancel / Clear
  destructive). Never deletes or moves anything on disk.
- What is removed from the layout (`lib/desktopStore.js` items): app shortcuts (`app`), app
  folders and their contents, widgets (their notes stay in the notes model / Quick note), and
  pinned places. Kept: real files and folders from the Desktop folder (they're on disk and stay
  shown, re-placed from the top right in the usual order), Trash and mounted drives (they have
  their own switches). If the user turns those off they stay off.
- Prefs runs in another process and the shell owns `desktop.json`, so the request goes over
  settings: a new hidden key `desktop-clear-request` (type `x`, default 0, no prefs row; prefs
  writes the current time in ms). The desktop feature watches `changed::desktop-clear-request`
  while enabled, clears through the store (`changed()` → normal save), closes any open desktop
  menu, rename or drag, and relayouts. A value written while the shell isn't running is
  ignored at the next enable (compare with a stored last-handled value, or clear it on read).
- Keep `metadata.json`/schemas in sync; `glib-compile-schemas --strict --dry-run schemas/`.
- Unit tests: the store's clear (which item types go, which stay, notes kept), and the prefs
  row (exists in the Desktop group, asks before writing the key). Also fix
  `tools/desktop-test.js`'s preferences stub so it gets past `Gtk.IconTheme` (currently throws
  "Gtk.IconTheme is undefined" in createPreferencesPages, before this change).


## Rev 23 — Trash leaves the desktop (user, 2026-11-14)

User: "Remove trash bin from the desktop and instead integrate it with the right-click menu on
nautilus." Trash and Empty trash now live in the Files app's taskbar/drawer menu (spec 36
Rev 6). Supersedes Rev 7's Trash section and every later item about the desktop Trash.

- No `trash` item type on the desktop anymore. When the store loads, drop any saved
  `{type: 'trash'}` items and save once, which frees their cells. Nothing re-adds one
  (`_ensureTrash` and its callers go).
- The desktop's own trash monitor, `_refreshTrash`, `_trashFull`, the Trash item menu
  (Open / Empty trash / Remove from home screen), the Trash drop target for internal and
  external drags (spec 31 drop rules), and the Trash cases in the
  arrange/clear/batch/selection code all go. The empty-trash dialog and sound move to `lib/trash.js`
  (spec 36 Rev 6).
- Kept: **Move to trash** in file and folder menus, Delete key and multi-selection trash, all
  through the same async `trash()` path and Undo snackbar. A drop on any free cell or on a
  directory behaves as before; a file dragged where Trash used to be just lands in that cell.
- Settings: remove the `desktop-trash-enabled` key from the schema and its "Trash icon" row
  from the Home screen ▸ Desktop group in `prefsPages.js`. Keep `trash-sound-enabled` and its
  sound row (the Files menu still plays it). Update `tools/desktop-test.js`,
  `tools/desktop-store-test.js` and `tools/probe/probe-ext/extension.js` wherever they use the
  key or a trash item. Probe steps that clicked or dropped on the desktop Trash are removed,
  not rewritten. `glib-compile-schemas --strict --dry-run schemas/` must pass.
- `icons/andromeda-trash-symbolic.svg` stays (file menus use it for "Move to trash").

## Rev 24 — Default home screen and top-right placement (user, 2026-11-14)

User: "By default, icons should be placed on the top right side of the screen first. On default
installations, It should be the up next widget at the top left, then on the top right, you should
have the home folder, Bazaar (or Software if Bazaar isn't installed), mounted drives (if
applicable, they should disappear if none detected), and then settings."

### Placement order for icons

- Every automatic placement of a **1×1 item** (new app via "Add to home screen" or
  `desktop-add-new-apps`, New folder, paste, files appearing in the Desktop folder, overflow
  from `arrange()`, Clear desktop re-placement, drops from the drawer or taskbar onto an
  occupied cell) takes the first free cell scanning **columns from the right, top to bottom**:
  (last column, row 0), (last column, row 1)… then the next column to the left. This replaces
  "first free cell from the top left, row by row".
- **Widgets** keep the top-left, row-by-row scan (`freeCell` with w/h > 1, picker adds).
- Drops at the pointer (`nearestFreeCells`) and explicit drags are unchanged.
- Implement this as an order option on `freeCell`/`arrange` in `lib/desktopStore.js` (e.g.
  `freeCell(items, columns, rows, w, h, {fromRight: w === 1 && h === 1})`). Update every caller
  and the Rev 22 Clear desktop text ("re-placed from the top right").

### Default layout (new installs only)

Seed this only when `desktop.json` doesn't exist yet (first load of a new user). Existing layouts,
including the user's own, are never rewritten. Clear desktop doesn't re-seed.

- **Up next** widget at (0, 0), 3×4, top-left.
- **Rightmost column, top to bottom**:
  1. **Home**: a `place` item for `GLib.get_home_dir()` (label "Home", the folder's themed icon).
  2. **Bazaar** (`io.github.kolunmi.Bazaar.desktop`) when installed, otherwise **Software**
     (`org.gnome.Software.desktop`). If neither is installed, skip it.
  3. **Mounted drives**, one per mount (existing Rev 16 drive items, not stored, appear and
     disappear with the mounts).
  4. **Settings** (`org.gnome.Settings.desktop`).
- Settings follows the drives: the seed stores it with `"follows": "drives"`. While it has that
  flag, it is laid out in the right column directly below the last drive, or below Bazaar/
  Software when there are no drives, and it moves up when drives go away. Dragging it or
  arranging it in any other way clears the flag for good; from then on it is an ordinary item.
  Drives keep their Rev 16 rule (free cells down each column from the right), which now begins
  right after Bazaar/Software, because Settings no longer holds a fixed cell there.
- Items whose app is missing are simply not seeded. App IDs come from `Shell.AppSystem`.
- Bazaar is detected the usual way (the app system sees Flatpak exports). If Bazaar gets
  installed later, nothing changes in an existing layout.

### Tests

`tools/desktop-store-test.js`: `freeCell` ordering both ways, `arrange` overflow fills from the
right for icons, seed contents for each Bazaar/Software combination, no seed when the file
exists, `follows` positions with 0/1/3 drives and after a drag. `tools/desktop-test.js`: new
folder and Add to home screen land at the top right.

### Check

Nested shell with `--plain` and an empty home (a new user): Up next at the top left; Home,
Bazaar or Software, Settings down the right edge. Mount a loop image or a USB stick: it appears
between Bazaar and Settings and Settings moves down. Unmount it: Settings moves back up. Add an
app from the drawer: it lands in the next free right-column cell. Per the user's nested test
rule, also check folders and app folders.

## Rev 25 — Tighter grid (user, 2026-11-14)

User, looking at the Rev 24 home screen in a nested shell: "This should be the default layout.
But in addition, change the desktop grid so the icons are closer together." Rev 24's layout is
confirmed as the default.

The cause: the gutter takes the whole remainder (the launcher's `ofRemainderSpace`), so on a
1536×822 logical window the pitch was 127 × 148 dp for 96 dp cells. On the user's 1536×960 at
1.667 scale it was about 127 × 122.

Supersedes "Grid (launcher values)" counts and padding, Rev 3's cap and Rev 21's dense pitch:

- **Fixed pitch**: `DESKTOP_PITCH = 104` dp on both axes (96 dp cell + 8 dp gutter), one
  exported constant in `lib/desktopStore.js`. Cell, icon, label and widget content sizes are
  unchanged.
- **Counts**: `columns = floor((available width − 2·20 + 8) / 104)`, the same for rows with the
  available height, capped at 24 × 14 and at least 1. The physical-size tiers (16×8, 13×6, 11×5,
  10×5) no longer cap anything.
- **Placement**: center the grid horizontally in the area (the leftover width is split
  between the left and right padding, each at least 20 dp). Vertically, 20 dp padding at the
  top and the leftover at the bottom. `dx = dy = 104 · scale`. Drop the ≥ 2776 / 1368 dp
  80 dp-gutter branch.
- **Widgets** span `96 + (n − 1)·104` dp, so they shrink with the pitch (Up next 3×4 is
  304×408). They already scale with `widgetContentBox`; check that every widget's minimum spans
  still meet its minimum size (Rev 21's minimum-size table). If one doesn't, raise that widget's
  `minSpans` and list it in the report.
- **Existing layouts, migrated once**: desktop.json gets `"grid": 2`. On the first load without
  it, compute the previous column count with the old rules (keep the old `gridSize` + gutter
  logic as `legacyGridSize` for this only, using the same monitor and area) and shift every
  item whose old column center lies in the right half of the old grid right by
  `newColumns − oldColumns`, so icons on the right edge stay on the right edge. Left-half items
  keep their column. Rows aren't shifted (the grid is top-anchored). Then resolve collisions with
  the normal `arrange()` and save. A seeded new layout (Rev 24) is written with `"grid": 2` and
  is never shifted. If the geometry isn't ready on the first load, migrate on the first
  geometry instead and keep the flag unset until then.
- Rev 24's top-right fill uses the new last column. Drives and the Settings follower are unchanged.

Tests: the grid counts and padding for 1536×822, 1536×960 (both at scale 1 and 1.667), 1920×1080,
2560×1440 and a small 1280×720; the migration (right-half shift, left-half unchanged, collision,
the flag set once, seeds untouched); widget minimum sizes at the new pitch.

Check: nested shell at 1536×822 and headless at 1536×960. Icons are visibly closer, Up next is
304×408, the right column hugs the right edge. Also folders and app folders (user rule): new
folder + rename, app on app makes an app folder, open it, drag an app out.

## Rev 26 — Computer on the default home screen; shortcuts (user, 2026-11-14)

User: "Also add Computer above home. Removing those icons will just get rid of the shortcuts.
Add way to add File shortcuts to the desktop."

### Default layout

Rev 24's right column becomes, top to bottom: **Computer**, Home, Bazaar/Software, drives,
Settings. Computer is a `place` item for `file:///` labeled "Computer" with a full-color
computer icon. It always uses `Gio.ThemedIcon({names: ['computer', 'drive-harddisk-system', 'drive-harddisk']})`
instead of the queried root icon, through the same themed-icon and plate path as other places.
It opens `/` in Files as the user, never `admin://`. New installs only, as
in Rev 24. Settings still follows the drives.

### Removing shortcuts never touches the target

Already true for `place` items (Rev 2 "Places"). It is now a tested guarantee: a `place`
item's menu shows Open and **Remove** only (no Rename, no Move to trash). Remove, the Delete
key and multi-selection "Remove N from home screen" only drop the shortcut, with the usual
Undo. The folder or file and its contents are never moved, trashed or deleted. This holds for
Computer and Home too. Add tests asserting that `trash()`, `deleteTree()` and Gio
trash/delete are never called for a place item through any of these paths.

### Adding file and folder shortcuts

1. **Desktop right-click menu → "Add shortcut…"** (after "New folder"; icon
   `andromeda-open-symbolic` or Adwaita `insert-link-symbolic`). It opens the
   xdg-desktop-portal file chooser (`org.freedesktop.portal.FileChooser.OpenFile` over the
   session bus with Gio D-Bus; options `multiple: true`, `modal: true`, title "Add shortcut").
   It accepts files and folders: offer a choice to switch to folders (`directory: true`) as
   the portal allows. If the portal can't select both, add two items, "Add file shortcut…" and
   "Add folder shortcut…". Wait for the `Response` signal on the returned request handle (the
   documented portal flow, no polling). On code 0, call the same path as `AddPlaces(uris)`. The
   new items take free cells from the top right (Rev 24). Cancel does nothing. Remove the
   signal subscription on response, timeout or disable. A 5-minute safety GLib timeout is
   fine; remove it in disable.
2. **Files: "Add to home screen"**. The existing Nautilus script "Add to Desktop" is renamed
   "Add to home screen", which matches "Remove from home screen". Add "Add to Desktop" to the
   legacy names so it gets cleaned up. It is installed whenever desktop icons are on, **no
   longer tied to Stash**. The Stash scripts keep their own switch. The script and the
   `AddPlaces` D-Bus method are unchanged.
3. The selection behavior stays: a file shortcut opens with the default app; a folder shortcut
   opens in Files. Dragging a shortcut onto a directory icon moves the shortcut's position, not
   the target, as now.

Tests: Computer's seed position (above Home), the place menu contents, no target I/O on removal,
the portal request (options, response handling, cancel, disable mid-request), and script
install/rename/cleanup with Stash on and off.

### Clearing fades out (user request 2026-11-14)
"There should be a fade out animation when clearing widgets." Removing one widget already fades
it (`_animateWidgetRemove`: opacity 0 over 200 ms, STANDARD_ACCELERATE, 0 ms with animations off),
but "Clear desktop" (Preferences → Desktop) and turning the **Widgets** switch off make everything
vanish on the next render.

All in `features/desktop.js`:
- **Clear desktop** (`_clearDesktop`): after closing menus/dialogs and ending drags (unchanged),
  fade every rendered desktop item out together, widgets and also app/folder/file icons, with the
  same 200 ms ease, then clear the store as today. Use one shared path with `_animateWidgetRemove`
  (it detaches the actor from `_actors`, makes it non-reactive and destroys it on completion), so
  the next render doesn't destroy or recreate the fading actors. Items whose actor isn't mapped
  are just cleared. The store update stays immediate (files re-appear from the Desktop folder scan
  as today; only their old actors fade).
- **Widgets switch off** (`changed::desktop-widgets-enabled` to false): fade every widget actor
  out the same way before the render that drops them. Switching back on renders them as today.
- Pinned notes on the pinned layer (`_pinnedLayer`) fade too.
- Disable/teardown stays instant: actors still fading are destroyed in disable (the existing
  `_widgetRemovals` set already covers widget actors; icon actors join the same set or a sibling).
- Tests (`tools/desktop-test.js` or the existing desktop widget tests): clear fades all rendered
  items, the store is cleared at once, no actor is recreated mid-fade, disable destroys fading actors,
  widgets switch off fades widgets only, animations off removes at once.

## Rev 27 — Right-anchored icons (2026-11-14, manager, from the Rev 26 nested check)

Found in a nested shell (devkit window, which starts small and is then resized): the Rev 24
seed's `col: MAX_SAFE_INTEGER` was clamped to column 11 at the first, smaller geometry and
saved there. When the window grew to 14 columns the right column was empty, so the drive
follower (Settings) took (13, 0) above everything else. The same clamp also deleted Settings'
`follows: 'drives'` flag (`arrange()` deletes it whenever a position changes), so Settings stopped
following drives right after first login. Any monitor or resolution change has the same effect
on a real session.

Model change (replaces Rev 25's one-time column shift, which is not released yet):

- Items get `anchor: 'end' | 'start'` (missing = `'start'`). For `'end'`, the stored `col` counts
  from the right edge: 0 is the last column, so the display column = `columns − w − col`. Rows
  are unchanged (top-anchored).
- **Which anchor**: anything placed by the top-right fill (seed, Add to home screen, new
  apps, New folder, paste, Add shortcut, AddPlaces, Desktop folder files, overflow placement
  of icons) is `'end'`. A drag or drop decides by where the item's center lands: in the right
  half of the grid → `'end'`, otherwise `'start'`. Widgets placed by the picker stay
  `'start'`; a dragged widget follows the same half rule.
- `arrange()`, `freeCell()`, `nearestFreeCells()`, `groupDragCells()` and drive placement work
  in display columns. Convert at the store boundary in one helper pair
  (`toDisplay(item, columns)` / `fromDisplay(item, displayCol, columns)`). Layout passes that only
  clamp or resolve collisions for display **never write positions back** to the store.
  Positions are written only by a user action or by an explicit placement.
- `follows: 'drives'` is cleared only by a user drag or move of that item, never by
  arrange/clamping.
- Seed (Rev 24/26): Computer, Home, Bazaar/Software, Settings are `{anchor: 'end', col: 0, row: 0…}`,
  and Settings keeps `follows: 'drives'`.
- **Migration** of layouts saved before this (no `grid` key, or `grid: 2` from unreleased
  builds): with the old geometry as in Rev 25, items whose old column center lies in the right
  half become `anchor: 'end'` with `col = oldColumns − w − oldCol`, and the rest stay `'start'`.
  Then write `"grid": 3`. Seeds are written with `grid: 3`.
- Tests: grid growth and shrink keep end-anchored icons on the right edge (12 → 14 → 10 → 14
  columns) with stored positions unchanged; a transient small geometry at startup doesn't move
  or clear anything; Settings keeps `follows` through clamping and loses it on a drag; the drag
  half rule; migration from no-grid and from `grid: 2`; collisions between start- and end-anchored
  items on a narrow grid are resolved for display only.

## Rev 28 — Computer opens "My Computer for Nautilus" (user, 2026-11-14)

User: "For computer, it should load this https://github.com/yannmasoch/nautilus-my-computer, give
full credit to the author".

**The project**: *My Computer for Nautilus* by **Yann Masoch**, MIT license, "Copyright (c) 2026
Yann Masoch". It is a nautilus-python extension that turns the `computer:///` location in GNOME
Files into a panel of drives, volumes and network mounts with usage bars, mount/unmount/eject
and grouping, and adds Computer to the top of the Files sidebar. Version 0.13.4 is vendored
unchanged in `vendor/nautilus-my-computer/`; see its `UPSTREAM` for the commit and what was
copied. Upstream supports GNOME Files 50 and newer and has tested up to 50.2. This machine runs
51.1 with nautilus-python 4.1, which upstream hasn't tested.

### Opening Computer

- The desktop Computer shortcut (Rev 24/26 seed) and the Files menu's Computer row (spec 36
  Rev 8) open **`computer:///`** in Files, with the same launch path as other places. Migrate an
  existing seeded Computer item (`uri: 'file:///'` labeled Computer, from unreleased builds) to
  `computer:///`. A user-added shortcut to `/` stays as it is.
- Without the extension, `computer:///` still opens Files' own drive list (gvfs), so the row
  never fails.
- The Computer icon stays Rev 26's themed `computer` icon.

### Installing the bundled extension

- New preference **"Computer view in Files"** in Home screen ▸ Desktop (or the closest Files
  group), with subtitle "My Computer for Nautilus by Yann Masoch" and a link button to the
  upstream project. Key `files-computer-view` (b, default **true**). One key, one row (AGENTS.md).
- While it's on and the user session is active, install the vendored files into the user's
  home exactly as upstream's install.sh does:
  `~/.local/share/nautilus-python/extensions/nautilus-my-computer.py` and
  `…/extensions/nautilus_my_computer/`, the schema into `~/.local/share/glib-2.0/schemas/`
  followed by `glib-compile-schemas` on that directory, and compiled `.mo` files from `po/` into
  `~/.local/share/locale/<lang>/LC_MESSAGES/nautilus-my-computer.mo` when `msgfmt` exists (skip
  translations otherwise). Use async Gio and subprocesses, never the shell's main thread for
  copies. Write a marker `~/.local/share/nautilus-python/extensions/.andromeda-my-computer`
  holding the vendored version, and reinstall only when it differs.
- **Never overwrite a copy we didn't install.** If the extension files exist without our
  marker, or the extension is installed system-wide
  (`/usr/share/nautilus-python/extensions/nautilus-my-computer.py`, for example from COPR or a
  distro package), leave everything alone and treat it as present.
- When the switch is turned off, or in Andromeda's uninstall (spec 28), remove only the files
  listed in our marker plus the marker, the schema (then recompile) and the `.mo` files.
- After installing or removing, Files must restart to load it. Don't kill Files ourselves. Show a
  one-time notification, "Restart Files to use the Computer view", with a "Restart Files" action
  that runs `nautilus -q` (the same step upstream's installer runs) only when the user clicks it.
- If `nautilus-python` is missing, skip quietly, and let the preference row's subtitle say
  "Needs nautilus-python". First-run setup (spec 29 Rev 3, which installs packages) adds
  `nautilus-python` to its Fedora package list. Update that spec's list.
- Spec 29 setup and spec 28 uninstall tests cover the new files.

### Credit

- `NOTICE.md` gets a Third-party components row: "My Computer for Nautilus (Yann Masoch)",
  `vendor/nautilus-my-computer/`, "MIT, Copyright (c) 2026 Yann Masoch, [license
  text](vendor/nautilus-my-computer/LICENSE), upstream https://github.com/yannmasoch/nautilus-my-computer".
- The About page (spec 37) credits list gets "My Computer for Nautilus by Yann Masoch (MIT)",
  linking to the upstream repository, wherever the other third-party credits appear.
- The preference row's subtitle names the author, as above.
- Don't rename, rebrand or modify the vendored code. Its own sidebar entry and settings stay
  as upstream ships them.

## Rev 29 — Computer integration removed; Documents on the default home screen (user, 2026-11-14)

User: "Lets revert the effort we did to integrate the Computer plugin to the nautilus and desktop.
Instead of Computer at the top right, it should be the Home folder and then Documents, followed by
Software/Bazaar and settings. Remove the extension and remove credit".

Supersedes Rev 28 entirely and Rev 26's Computer seed. Rev 26's shortcut work (removal only
removes the shortcut, Add file/folder shortcut, the Add to home screen script) stays.

### Removed

- The vendored *My Computer for Nautilus* (`vendor/nautilus-my-computer/`), `lib/myComputer.js`,
  `features/myComputer.js` and its `extension.js` entry, `tools/my-computer-test.js`.
- The `files-computer-view` key and its preferences row, the About credit row, the NOTICE row,
  and the "Restart Files" notification. No credit to the project remains anywhere.
- The uninstall step for it (spec 28) and the `nautilus-python` package from setup (spec 29: the
  pending list, the Restart summary row, the helper's `PACKAGES` entry and `package_present`
  case, their tests). Nothing else in Andromeda needs nautilus-python.
- The `file:///` "Computer" → `computer:///` migration in `DesktopStore._load`.
- Nobody has the extension installed (it was never live in a session), so no cleanup code for
  stale installed copies is needed.

### Default layout (new installs only, as Rev 24)

Rightmost column, top to bottom:

1. **Home** (`place`, label "Home").
2. **Documents**: a `place` item for `GLib.get_user_special_dir(DIRECTORY_DOCUMENTS)`, label
   "Documents", the folder's themed icon (`folder-documents`). Skipped when that directory is
   unset or equal to Home (no disk I/O at seed time; a missing folder is hidden by the existing
   place visibility rule, as any place whose target is gone).
3. **Bazaar**, else **Software**, else nothing.
4. Mounted drives (Rev 16/24, unchanged).
5. **Settings**, `follows: 'drives'` as before.

Rows count up from 0 with no gaps for skipped items. Existing layouts are never rewritten.

### Unchanged

- The Files menu's Computer row (spec 36 Rev 9) stays. It opens `computer:///`, which is Files'
  own drive list through gvfs, without any plugin.
- A place whose URI is `file:///` keeps the themed `computer` icon; `computer:///` items use it
  too (Files menu parity), so the icon helper may stay as it is.

### Tests

`tools/desktop-store-test.js`: seed order Home, Documents, Bazaar/Software, Settings for each
app combination, with Documents unset or equal to Home (skipped, rows close up), and no Computer
item. Remove the Computer migration test. `tools/desktop-test.js`, `tools/setup-test.js`,
`tools/uninstall-test.js`, `tools/helper-test.sh`: drop the Computer and nautilus-python cases.
`grep -rni 'masoch\|my.computer\|myComputer\|files-computer-view\|nautilus-python'` outside
`docs/specs/` and `.git` finds nothing.

## Rev 30 — Drag desktop files into apps (user, 2026-11-15)

User: "there's a pretty bad bug where dragging folders from nautilus to the desktop works, but not
the desktop to nautilus." This is the external-export gap recorded under Rev 19: a desktop item
drag is stock Shell DND, internal to the compositor, so Files, browsers and documents never see
it. A Wayland drag can only start from a press the client itself received
(`wayland-drag-from-shell`), so the GTK client has to own the press **before** it happens, the
way Stash (spec 17, `lib/toteDragSurface.js`) and the screenshot shelf
(`lib/screenCaptureDrag.js`) already do.

### Which items
Only items that are real files or directories **inside the desktop folder** (`type === 'file'`)
are exported. Places (Home, Documents), apps/launchers, drives, virtual folders and widgets keep
today's Shell DND unchanged; so does a press when the item is part of a selection that contains
anything other than desktop files (a mixed group drag stays internal). Never export a place: a
move would relocate the user's Home or Documents folder.

### Surface
- New `lib/desktopDragSurface.js`, a `ToteDragSurface` subclass like `CaptureDragSurface`, sharing
  the one hidden, lifted GTK client (`tote-drag.js`, new mode `--desktop-surface`). It is armed
  by **hover**: on cursor `position-invalidated` (no polling), when the pointer is over an
  exportable item's icon+label rect, the desktop layer is visible and interactive, no Shell
  press is in progress (`BUTTON1_MASK` clear), no menu/folder popup/rename/band/widget edit is
  active, the overview is hidden and the session mode is `user`. Otherwise disarm.
- The armed message carries **every URI to export**: the hovered item's file, plus all other
  selected desktop files when the hovered item is selected (in the desktop's selection order),
  and the drag threshold.
- Stacking: the lifted helper sits above the desktop layer and below every window and shell
  popup (a desktop item is never above a window). It must not be pickable over any window or
  chrome that covers the item; clip it to the visible part of the item rect or disarm when
  covered.

### Input relay (helper → shell)
The helper owns the press, so the shell must get the same behavior it has today from relayed
events. Report, with the arm `seq`:
- `enter` / `leave` → the item's hover style (the hover the stock `track_hover` gave it).
- `click` with `button`, `n_press` and modifier `state` (Ctrl, Shift) → run the **same** code
  paths the item's own click/secondary gestures run now: select, Ctrl toggle, Shift range,
  double-click open, primary click on the label of a selected item starting rename (if that
  exists today), and button 3 opening the item menu at the pointer. Middle click follows
  whatever the item does today. Key focus moves to the item as it does on a Shell click.
- `scroll` is not consumed (pass through as today or ignore; the desktop has no scroll).
- Long-press / touch: touch never moves the cursor, so touch sequences still reach the Shell
  item and its long-press DnD; do not arm for touch.

### Drag
- Past the threshold the helper starts a real drag: `Gdk.FileList` of all armed URIs, actions
  **MOVE | COPY** (the target decides, like Files: same file system moves), drag icon = the
  item's icon at its desktop size (multi-file: the icon with a count badge is fine; reuse the
  helper's preview code).
- `drag-begin` → the shell hides the exported originals (opacity 0, as `beginDrag` does for
  members) and closes desktop menus. `drag-end` → restore whatever still exists; files that were
  moved away disappear through the normal scan.
- **Dropping back on the desktop** goes through the existing drop window (Rev 10): it becomes
  pickable on `dnd-enter` for this client drag too, shows the cell outline, and `dropFiles`
  already relocates desktop files that only move. Add: when the drop came from our own export
  (the shell knows an export drag is active), place the files keeping their relative layout
  around the pointer cell (the Rev 19 group placement/clamp helpers), and fall back to nearest
  free cells only for cells that are taken. Dropping onto a desktop directory moves into it, as
  Rev 10 already does. The helper window itself must not be a drop target or sit over the drop
  window during the drag: park/clip it on `drag-begin` (Stash does this).
- Escape or a drop nowhere: `drag-end` with no transfer; originals reappear in place.

### Lifecycle
Created in the desktop feature's `enable()` only in `user` mode, destroyed in `disable()` (helper
process force-exited like `CaptureDragSurface`). Disarm and stop on overview show, session mode
change, desktop icons off, lock. If the helper is not ready or dies, the item falls back to
today's Shell DND (internal moves keep working, no export).

### Tests
- `tools/desktop-test.js`: arming rules (file vs place/app/drive/folder/widget, mixed
  selection), URI list order, relayed click semantics (single, Ctrl, Shift, double, right),
  disarm conditions, teardown.
- Nested shell (`tools/nested.sh`, labeled wallpaper per `feedback-nested-wallpaper`): drag one
  file and a folder from the desktop into a Files window (moves; Ctrl copies), drag a
  three-file selection into Files, drag a file onto a desktop directory icon, drag a file to
  another cell (layout kept), click/double-click/right-click/rename still work on file icons,
  and Home/Documents/app/widget drags behave as before. Check at scale 1 and 2.

### Rev 30 nested findings (manager, 2026-11-15)

Headless nested shell, 2560×1600 at 1.667, real Files (Nautilus 51.1), virtual pointer. Fixed:
- **Pointer re-pick.** Mutter gives Wayland pointer focus to the actor under Clutter's pointer
  sprite (`repick_for_event`), and Clutter re-picks sprites only after a relayout or transform
  change (`clutter_stage_invalidate_devices`), never after `Shell.util_set_hidden_from_pick` or a
  clip change. A press under a pointer that stopped before the surface became pickable went to
  the desktop item (internal drag, no export). `_setPickable()` queues a relayout whenever
  pickability changes, including on hide. Before: one icon of four exported; after: 8/8.
- **Stuck GTK gestures.** The drop target (or a disarm) receives the release, so the helper's
  click gesture kept a half sequence and ignored later presses. Reset it and the drag source on
  every arm and the click gesture on drag-end. GDK applies an input region only on a commit, so
  `syncInput` queues a draw.
- **Double click** is counted by the feature per item across Shell and the surface (GTK's count
  carried across files and split sequences lost clicks); primary clicks no longer disarm, and
  a selection-only change re-arms in place.
- **Ctrl/Shift** come from Shell's seat state (the surface never has keyboard focus).
- **Files copies.** Nautilus 51 answers a foreign MOVE|COPY drag with COPY (protocol:
  `wl_data_source.action(1)` over Files, `action(2)` over our drop window); Shift moves.
  Answered by Rev 31.
- Test-only: a helper started before the seat had a pointer (headless: capabilities 2) never
  gets `wl_pointer` events; create the virtual pointer, then restart the helper.

## Rev 31 — A plain drag into Files moves (user, 2026-11-16)

User, asked whether a plain desktop→Files drag should move: "Yes", then "I will let you make
the decision" on the trade-off below.

Why Files copies: `nautilus_dnd_get_preferred_action()` answers MOVE only when it already has
the dropped file cached, on the same file system and deletable; a desktop file it has not
listed falls back to COPY, and the compositor takes the target's preferred action unless
Shift (MOVE) or Ctrl (COPY) is held. A Wayland source sets its actions once, before the drag
(`wl_data_source.set_actions`), so it cannot adapt to the window under the pointer.

Decision:
- A plain (or Shift) drag offers **MOVE only**: Files has to move, into any folder or the
  trash, also on another disk (Files itself copies there; the desktop moves, like the desktop
  folder's own drops).
- **Ctrl held at the press** offers MOVE | COPY, so the compositor picks COPY: a copy
  into Files, and drops into apps that only take a copy.
- The surface never has keyboard focus, so the shell relays Ctrl: `copy` in every arm, a
  `{copy}` message whenever `global.get_pointer()` shows a change while armed (hover and the
  motion before the drag threshold; no polling), and, because Ctrl can go down with the
  pointer still, a handshake per press: the helper reports `press` (with a press number) on
  every primary press and Shell answers at once with `{copy, press}` from its seat state. The
  helper's `prepare` declines until that answer arrives (GTK asks again on the next motion),
  for at most 150 ms, then sets the actions. Changing Ctrl after the drag has started has no
  effect.
- Cost, accepted: apps whose drop target takes COPY only (Text Editor style
  `GtkDropTarget(…, COPY)`) refuse a plain drag; the icon returns and the file stays. Ctrl-drag
  into them works. Drops back on the desktop and onto desktop folders are unchanged (our drop
  window accepts MOVE).

### Rev 31 nested results (manager, 2026-11-16)
Headless 2560×1600 at 1.667, Nautilus 51.1, a COPY-only GTK4 drop window, 0 JS errors:
plain file and folder into Files move; Ctrl copies; Shift moves; two-file selection moves both;
plain into the COPY-only window is refused (file stays, as designed), Ctrl into it is accepted;
Ctrl pressed with the pointer still, then a quick drag, copies; a press answer delayed 100 ms
still starts the drag (GTK re-runs `prepare`);
cell move, drop onto a desktop folder, select/Ctrl-select, double-click, right-click menu,
Escape cancel and never-arm checks unchanged.
Known, not a regression: a flick that jumps about 1000 px in three 16 ms frames straight from
the press, with no lead-in, drops nothing when the drag offers MOVE | COPY (Ctrl now; every plain
drag before Rev 31). A plain flick like that moves now.

## Rev 32 — Default home screen: Up next, Home, Documents, Settings (user, 2026-11-18)

User, after comparing a `--plain` nested session with the branding mockups: "I'd like to have a
default setup view". A first pass seeded the mockups' widgets (At a Glance, Weather, On this day,
Favorite contacts); the user then arranged the nested desktop themselves (removed those widgets,
added Up next, removed Bazaar) and said "Ok this should be the default".

### Default layout (new installs only, as Rev 24)

- **Up next** 4×5 at the top left, start-anchored (unchanged from before this Rev).
- Rightmost column: **Home**, **Documents** (Rev 29's rules), mounted drives, **Settings**
  (`follows: 'drives'`). **Bazaar/Software is no longer seeded**: Rev 29's item 3 is removed. The
  seed names no installed app, so `defaultLayout` never calls its app lookup (the parameter stays
  for its callers).
- The taskbar's pinned apps are not part of this Rev.
- Existing layouts are never rewritten.

### Tests

`tools/desktop-store-test.js`: for every Bazaar/Software/Settings combination the seed is Up next,
Home, Documents when set, Settings, and the app lookup is never called; Settings follows drives one
row higher; a store seeded with Bazaar installed holds no app but Andromeda Settings.


## Rev 33 — Reset to default layout replaces Clear desktop (user, 2026-11-18)

User: "For Clear desktop, change this to Reset to default layout."

- Preferences → Home screen → Desktop group: the Clear desktop row becomes **Reset to default
  layout**, subtitle "Put back the default home screen: Up next, Home, Documents and Settings",
  with a destructive-styled **Reset** button. It still asks first (Adw.AlertDialog: heading
  "Reset to the default layout?", body "Apps, app folders and widgets you added are removed and
  the default home screen comes back. Files in your Desktop folder are not deleted.", Cancel /
  Reset destructive, Cancel the default and close response). Drawer search (`lib/settingsIndex.js`)
  shows the new title and subtitle; keywords include clear, default and restore.
- What it does: the result is what a fresh install (Rev 32's seed) would show with the same
  Desktop folder contents. Apps, app folders and their contents, widgets and pinned places leave
  the layout as in Rev 22 (notes stay in the notes model); then `defaultLayout()`'s items go back
  (Up next 4×5 top left; Home, Documents, Settings following drives in the rightmost column), and
  the Desktop folder's files are placed after them in the usual order, never on top of a default
  item. Trash, mounted drives and their switches are untouched. Nothing on disk changes.
- Plumbing stays: the hidden key `desktop-clear-request` keeps its name (its summary becomes
  "Reset desktop layout request"), the desktop feature's watcher and stale-request snapshot stay;
  only what it does changes (`DesktopStore.reset()` in place of, or built on, `clear()`).
- Tests: `tools/desktop-store-test.js` (reset yields the seed plus files after it, notes kept,
  files never overlap a default item, nothing on disk touched) and `tools/desktop-test.js`'s
  prefs row (title, asks before writing the key).

## Rev 34 — The rubber band fades out on release (user, 2026-11-19)

User: "when you drag on the desktop and it makes a rectangle with outline, the outline should fade
out upon release of the drag"

- Releasing a band drag keeps the selection and fades the band (fill and outline together) to
  opacity 0 over 150 ms (motion-scaled), `STANDARD_ACCELERATE`; it hides and returns to opacity
  255 when the fade completes. With animations off it hides at once.
- Escape, a revoked grab, overview, hiding and disable still remove the band at once: they cancel
  the drag and restore the earlier selection.
- A new band started mid-fade stops the fade and draws at full opacity. A press that never crossed
  the drag threshold never touches the band, so it can't cut a running fade short.
- Tests: `tools/desktop-test.js` (release starts an opacity-0 ease; completion leaves the band hidden
  at 255) and the desktopIcons probe step (band hidden at 255 with no opacity transition after release).

## Rev 35 — Folders open in a new Files window (user, 2026-11-19)

User: "For icons on the desktop, allow multiple windows to open when double clicked on (if nautilus
is running and I double click documents, it should open another window)"

Today a folder opens with `Gio.AppInfo.launch_default_for_uri_async`, which reaches Nautilus as a
plain `Open`; Nautilus then presents the window already showing that location instead of opening
another. `nautilus --new-window` sends the same open with the hint `new-window`.

- Applies to every desktop item that opens a location: places (Home, Documents and any other
  `place`), drives (mount root) and file items whose `standard::type` is a directory (a symlink to a
  directory too). Double click, Enter and menu **Open** all go through `open()`, so they all change.
- When the default app for `inode/directory` (`Gio.AppInfo.get_default_for_type('inode/directory',
  false)`) has the id `org.gnome.Nautilus.desktop`, call `org.gtk.Application.Open` on bus name
  `org.gnome.Nautilus`, path `/org/gnome/Nautilus`, with `(as s a{sv})` = `([uri], 'new-window',
  platform_data)`. Nautilus is D-Bus activatable, so this also starts it when it isn't running.
  `platform_data` carries the Shell launch context's token for that app and file under both
  `activation-token` and `desktop-startup-id`, so the new window gets focus.
- Every press opens one more window, even when one already shows that folder.
- If the default directory handler is another app, or the D-Bus call fails, fall back to the
  current `launch_default_for_uri_async` path. Ordinary files and launchers are unchanged (a
  document already open in its app is that app's choice).
- Use the existing `desktopCall` helper and `this.run()` error handling; no new settings key.
- Tests: `tools/desktop-test.js` covers a place, a drive and a directory file item calling `Open`
  with the `new-window` hint and the token in platform data; a regular file and a non-Nautilus
  directory handler still using `launch_default_for_uri_async`; a failed `Open` falling back.

## Rev 36 — My Computer above Home, by default (user, 2026-11-21)

User: "Add 'my computer' as the top icon above 'Home' and make that default." (on the desktop; Files' sidebar
already has its Computer row).

- **Item:** a `place` with `uri: 'computer:///'` and `label: 'My Computer'`. The desktop already draws that URI with the
  themed `computer` icon (`features/desktop.js` place icon). gvfs resolves `computer:///` as a directory, so double-click,
  Enter and Open use Rev 35's new-window path, and Files opens it on Andromeda's Computer page (spec 74). Its menu,
  removal, drag and selection are those of any place.
- **Default layout** (`defaultLayout()` in `lib/desktopStore.js`): the rightmost column becomes **My Computer**, Home,
  Documents (when set and not Home), then drives and Settings (`follows: 'drives'`) as before. Up next is unchanged.
  Reset to default layout (Rev 33) therefore brings it back too. Its prefs row and settings-index subtitle become "Put
  back the default home screen: Up next, My Computer, Home, Documents and Settings".
- **Existing layouts: a one-time migration**, overriding Rev 32's "existing layouts are never rewritten" for this one
  item, because the user asked for it on their desktop. On load, if the layout has no `computer:///` place and the store
  hasn't recorded it before, add My Computer into Home's cell (same `anchor`, `col`, `row`), and move Home and every
  non-widget item in that column and anchor at or below Home's row down one row. `arrange()` resolves any overflow as
  usual. With no Home place, put it at the top of the rightmost column (`anchor: 'end'`, `col: 0`, `row: 0`) and shift that
  column the same way. Record the migration in the saved layout (for example a top-level `computerSeeded: true`), so a user
  who removes My Computer doesn't get it back on the next load. New seeds set the flag too. The migration writes the
  layout once through the usual `changed()` path.
- No new settings key or prefs row.
- Tests: `tools/desktop-store-test.js`:
  - the seed order is My Computer, Home, Documents, Settings
  - the migration places My Computer at Home's old cell and shifts that column down, and touches no widget or other column
  - no Home → top of the rightmost column
  - a layout that already has `computer:///` is unchanged
  - after removal and reload, it doesn't come back
  - reset brings it back
  `tools/desktop-test.js`: the place renders with the `computer` icon and label "My Computer", and opening it uses the
  new-window `Open` with `computer:///`; the prefs subtitle matches. One targeted nested-shell check (`tools/nested.sh`) with
  screenshots: My Computer sits above Home at scales 1 and 1.667.

## Rev 37 — Launcher files run only after "Allow Launching" (security audit M6, 2026-11-21)

A `.desktop` file in the Desktop folder ran its `Exec` line on
open when it was executable and owned by the user (`features/desktop.js`, file open path), and it was drawn with its own
`Name` and `Icon`. A launcher extracted from an archive could show as "Invoice.pdf" with a PDF icon and run a command on
double-click. Nautilus and the stock desktop-icons extensions require the `metadata::trusted` mark ("Allow Launching") for
this. Andromeda's own app shortcuts are layout items (`type: 'app'`), not files, and are unaffected.

- **Trusted launcher** = a valid launcher (`desktopLauncher()` parsed an `appInfo`) that is executable
  (`access::can-execute`), owned by the user (`owner::user`), and has `metadata::trusted` equal to `"true"`. Add
  `metadata::trusted` to the queried attributes. The launcher record keeps the parse result and the trust state, and a
  change of either redraws the item (include the trust state in `contentKey`).
- **Untrusted launcher looks like a file**: label = the file name (`item.name`, e.g. `Invoice.pdf.desktop`), icon = the
  file's own content-type icon (`info.get_icon()`, as for any file), never the launcher's `Name` or `Icon`. Grouping into
  folders and drag rules (`_isShortcut`) stay as they are.
- **Opening an untrusted launcher** (double-click, Enter, menu Open) never runs it and never hands it to the default app.
  It shows a modal dialog built like `RenameDialog` (`ModalDialog.ModalDialog`): title "Untrusted app launcher", body
  "“<file name>” wants to run “<Exec line, ellipsized at 120 chars>”. Only allow launchers from sources you trust."
  Buttons: **Cancel** (default, Escape) and **Allow and Open**. Allow and Open sets the mark (below), then launches.
- **Item menu** (single file that is a valid launcher owned by the user): **Allow Launching** when untrusted, **Disallow
  Launching** when trusted, placed right after "Open with…". Allow sets `metadata::trusted` to `"true"` with
  `Gio.File.set_attributes_async` and, if the file isn't executable, adds `u+x` to `unix::mode`; Disallow sets the
  attribute to `"false"` (exec bit unchanged). The item redraws from the new info right away (don't wait for a monitor
  event; gvfs metadata changes may not emit one). A failure shows the existing desktop error notice.
- Launchers owned by another user stay untrusted: no Allow item, and their dialog has only Cancel. A user-owned launcher
  that isn't executable is untrusted but can be allowed: Allow Launching / Allow and Open add `u+x` and the mark.
- No settings key or prefs row.
- Tests (`tools/desktop-test.js`): an executable, user-owned, untrusted launcher with `Name=Invoice.pdf` and a PDF icon
  renders with its file name and the file icon and opening it shows the dialog without launching; Cancel launches nothing;
  Allow and Open sets the attribute and launches once; a trusted one launches directly and shows its `Name`; Disallow
  makes it untrusted again; a foreign-owned launcher never launches and has no Allow item; a user-owned non-executable one doesn't launch until
  Allow, which adds `u+x` and the mark; the
  attribute list includes `metadata::trusted`. One targeted nested-shell check (`tools/nested.sh`, under
  `flock /run/user/1000/andromeda-heavy.lock`) with screenshots of the untrusted icon, the dialog and the menu at scales 1
  and 1.667. This lock is probe slot 1. Targeted probe lanes can also use the `.2` slot with at least
  8 GiB available, and sweep probes hold both slots.

## Rev 38 — File shortcuts open in their app; Properties on shortcuts and drives (user, 2026-11-21)

User: double-clicking a picture shortcut on the home screen "opens nautilus and causes it to be unresponsive. This is
the wrong behavior." And: "there's no properties button for folders, shortcuts, etc on the desktop icons".

Cause: Files' **Add to home screen** (`nautilus/andromeda-home-screen.py` → `AddPlaces`) accepts files as well as
folders, so a `place` item can point at a file (the user's was
`file:///home/user/Downloads/example.png`). Rev 35 sends every `place` to
`openLocationInNewWindow`, so Nautilus gets `Open([png], 'new-window')`, tries to show a PNG as a folder window and hangs.

**1. A place opens as a location only when it is one.** In `open()`, a `place` uses the Rev 35 location path only when
its target is a directory: `standard::type` from `this._places.get(uri)` is `DIRECTORY`, or, when that info is missing,
a fresh `query_info_async(uri, 'standard::type', NONE)` says so (`NONE` follows a symlink to a folder). A non-`file://`
place (`computer:///`) keeps the location path as today. Any other place (a regular file, a symlink to a file) opens
with `launch_default_for_uri_async`, like a desktop file item, so a picture opens in Loupe. A place whose target is gone
(query fails with NOT_FOUND) shows the existing desktop error notice, `Unable to open “<name>”` with the error message,
and launches nothing. Drives and directory file items are unchanged.

**2. Properties on shortcuts and drives.** The single-item menu gets:
- **place** with a `file://` URI (Home, Documents, any added folder or file): **Properties**, right before **Remove**,
  calling the existing `properties()` path (`org.freedesktop.FileManager1.ShowItemProperties`) with the place's own
  URI. `computer:///` (My Computer) gets no Properties.
- **drive**: **Properties** after Eject/Unmount, with the mount root's URI (`mount.get_root().get_uri()`); no item when
  the drive has no mount.
- **app** shortcut: **App info**, right before **Remove**, calling `showAppDetails(app)` from `lib/appMenuActions.js`
  (the taskbar's App info), shown only when `canShowAppDetails()` and the app is installed (`lookup_app` not null).
- App folders (`type: 'folder'`, Andromeda's own grouping, not a filesystem folder) and widgets: no change. Desktop file
  items (including real folders and `.desktop` launchers) already have Properties.

Generalize `properties(item)` to take the URI from the item type (file → `this.directory.get_child(name)`, place →
`item.uri`, drive → mount root) instead of adding a second D-Bus call. Same `properties` icon and `desktopMenuItem` rows
as the file menu. No settings key or prefs row.

Tests (`tools/desktop-test.js`, its existing open/menu fakes): a place whose info is a REGULAR file launches with
`launch_default_for_uri_async` and never calls Nautilus `Open`; a directory place and `computer:///` still call `Open`
with `new-window`; a place with no cached info queries the type first and picks the matching path; a missing target
shows the notice and launches nothing; the menu of a `file://` place, a mounted drive and an installed app shows
Properties / Properties / App info in the stated positions, `computer:///` and app folders show none; Properties on a
place and a drive call `ShowItemProperties` with the place URI and the mount root URI.

## Rev 39 — "About This Computer" on My Computer (user, 2026-11-21)

User: "For 'My computer,' right clicking it should be 'About this computer' or equivalent, which should show the About This
Computer popup with the device and its technical specs".

The popup already exists: spec 74 "About This Computer Rev 6" (`nautilus/files_computer/about.py`, `AboutDialog`,
`present_about`), opened today only from the Files Computer page's device header. The desktop opens the same dialog
without going through Nautilus (Rev 38: a Nautilus round trip is what hung).

- **Menu:** the single-item menu of the `computer:///` place gets **About This Computer** (icon: the existing
  `properties` symbolic) between **Open** and **Remove**. Other places are unchanged (Rev 38 Properties). Double-click /
  Enter / Open still open My Computer in Files.
- **Standalone app:** new `nautilus/files_computer/about_app.py`, run as `python3 -m files_computer.about_app` with
  `PYTHONPATH=<extension>/nautilus`. It is an `Adw.Application` with id `io.github.andromeda.AboutComputer` (single
  instance: a second launch while open re-presents the existing dialog instead of opening another). On activate it
  builds the same `AboutDialog` and presents it with **no parent** (libadwaita shows a parentless `Adw.Dialog` in its own
  window), holding the application until the dialog's `closed` signal. It supplies what the Files page passes today: the
  OS release (`device.os_release()` or the page's equivalent reader), the root drive (`read_root_disk` / the page's
  `_root_drive` equivalent, async, so rows fill in as values arrive), and a `launch_desktop_app` that launches a desktop
  id with `Gio.DesktopAppInfo` (More Info… → Settings › About, then the dialog closes and the app quits).
- **Display row without a parent:** `_read_display(parent, …)` must work with `parent=None`: use the default
  `Gdk.Display`'s built-in panel (connector `eDP-*`/`LVDS-*`, else the first monitor), same rules as Rev 6. Refactor
  `AboutDialog`/`present_about` only as needed so the Files page path behaves exactly as before.
- **Shell side:** `features/desktop.js` spawns the app (user session mode only), following how the extension already
  spawns its own GTK helper windows (e.g. Quick Share's chooser) so the window gets focus (activation token if that
  pattern passes one). A failed spawn shows the existing desktop error notice `Unable to open “About This Computer”`.
  Don't keep a reference that outlives disable(): the process is fire-and-forget (it quits on close), but a spawn
  still pending at disable() is not waited on.
- No settings key, no prefs row. The dialog's look and rows are unchanged from spec 74 Rev 6. Large Text and scale
  rules as Rev 6.

Tests: `tools/desktop-test.js` — the My Computer menu shows Open, About This Computer, Remove in that order; other
places show no About row; activating it spawns `python3 -m files_computer.about_app` with `PYTHONPATH` set to the
extension's `nautilus` dir; a spawn failure shows the notice. Python (`tools/files-computer-test.py`, its existing
style): the display reader with no parent picks the built-in panel from fake monitors; `about_app` presents an
`AboutDialog` with no parent and quits on `closed`; a second activation re-presents rather than duplicating. Manager
check: launch the module in the real session and screenshot the window.

## Rev 40 — About This Computer has its own app icon (user, 2026-11-21)

User: "About this computer should definitely have an app icon". Rev 39's window has no desktop entry, so the taskbar,
Alt+Tab and the overview show a generic icon for it. Give it an app identity the way Andromeda Settings has one.

- **App id:** rename the Rev 39 application id to `org.gnome.Andromeda.AboutComputer` (matches the other Andromeda
  entries: `org.gnome.Andromeda.Settings`, `.Phone`, `.MagicPointer.*`), so Shell's window tracker maps the window to
  the entry below.
- **Desktop entry:** `$XDG_DATA_HOME/applications/org.gnome.Andromeda.AboutComputer.desktop`, written the same way as
  `lib/settingsDesktopEntry.js` writes `org.gnome.Andromeda.Settings.desktop` (async, only when the contents change,
  from the same place in `features/appDrawer.js` enable()). Generalize that file's writer so both entries share it
  rather than copying it. Keys: `Type=Application`, `Name=About This Computer`, `Comment=Device details and technical
  specs`, `Icon=<extension>/icons/andromeda-app-about.svg`, `Exec=env PYTHONPATH=<extension>/nautilus python3 -m
  files_computer.about_app` (path shell-quoted, `%` escaped as `%%`), `Terminal=false`, `StartupNotify=true`,
  `NoDisplay=true` (never listed in the app drawer or search), `OnlyShowIn=GNOME;`. Add it to the owned files that
  `lib/uninstall.js` removes.
- **Launch:** `_openAboutComputer()` launches `Gio.DesktopAppInfo.new('org.gnome.Andromeda.AboutComputer.desktop')`
  with `global.create_app_launch_context(0, -1)`; if the entry isn't there yet (first enable still writing), fall back
  to the Rev 39 in-memory keyfile launch. Same guards and failure notice as Rev 39.
- **Icon:** new `icons/andromeda-app-about.svg`, drawn in the same style, canvas (108×108) and colors as
  `icons/andromeda-app-settings.svg`, with a laptop glyph (reuse the shape language of `icons/andromeda-laptop-symbolic.svg`)
  whose screen holds a small "i" (info) mark. Plus `icons/andromeda-about-symbolic.svg` (16×16 symbolic, laptop + i).
  Register both in `lib/appIconOverrides.js` `overrides` like the Settings entry, so themed/symbolic lookups use them.
  The desktop menu row's icon stays `properties`.
- **Python side:** only the application id changes; the icon comes from the desktop entry, so no
  `set_default_icon_name` and no icon theme paths.

Tests: settings-desktop-entry style test for the new entry's contents and the write-only-on-change rule (whatever
`tools/*-test.js` covers `ensureSettingsDesktopEntry` today; extend it); `tools/desktop-test.js`: launch uses the
desktop id when it exists and the keyfile fallback when it doesn't; `tools/uninstall-test.js`: the new entry is
removed; `tools/files-computer-test.py`: the application id. Manager check: launch in the real session and confirm
the taskbar/Alt+Tab icon.

## Rev 41 — Windows open from their desktop icon; About This Computer is squarer and closes to its taskbar icon (user, 2026-11-22)

User: "for the 'About this Computer,' make the window not as vertically tall, closer to a square like in macOS. Also,
for applications/folders launched on the desktop, the window should animate starting from the folder/application icon
on the desktop and then close normally. For popups like About this computer, it should animate in from the Computer
icon, and then animate out by 'minimizing' to the app icon".

Two independent parts, one commit each.

### 41a — About This Computer layout (Python; amends spec 74 About Rev 6 "Dialog")
Today the dialog is one centered column (128 px icon, title, OS line, then two `Adw.PreferencesGroup`s of
`Adw.ActionRow`s, two lines each), about 440 sp wide and much taller than wide. New layout, macOS-style, close to
square (landscape or square, never taller than wide at scale 1 with all 13 rows shown):
- **Two columns.** Left: the device icon (128 px, same chassis rule), top-aligned, with 24 sp padding. Right: the
  title (`title-1`, left-aligned, wraps), the OS line dim below it, then the details, then the buttons.
- **Details use one `Gtk.Grid` for both groups.** Labels are dim and right-aligned (`xalign=1`). Values are
  left-aligned, selectable, and expandable (`hexpand`). Values stay on one line and ellipsize at the end because
  wrapped labels in the grid made the window open at full monitor height. Row spacing is about 4 sp and column
  spacing about 12 sp. The dim Hardware and Software headings use the `heading` style and each spans both columns.
  The Software heading has a top margin of 12. Unknown rows stay hidden, and `_set_row` hides a heading when all
  rows in its group are hidden.
- **Buttons** (Copy Details, More Info…, `pill`) left-aligned under the details in the right column (WrapBox kept).
- **Size:** the right column's preferred width ~400 sp (replaces the 440 sp `_AboutLayout` preference; total
  ~600 sp with the icon column). Height from content; the ScrolledWindow stays so it still fits a short window.
  No fixed text widths (Large Text grows rows; at Large Text 1.5 it may get taller than wide, that's fine).
- At `max-width: 420sp`, the centered 96 px icon stacks above the left-aligned title, OS line and details.
- The same dialog serves the Files Computer page (spec 74) and the standalone `about_app` (Rev 39): both get it.
- Copy Details text, toasts, More Info…, async loading and row contents are unchanged.

Tests (`tools/files-computer-test.py`) cover one shared grid, full-width headings, and one-line values with end
ellipsizing. `_set_row` shows or hides the label and value together and hides the heading when its group is empty.
Copy Details still uses the full values. For the manager check, launch `about_app` in a nested shell (or the real
session) and check that width ≥ height at scale 1.

### 41b — Launch motion from desktop icons (Shell)
- **Open from the icon.** When the user opens an app shortcut, a launcher file, a file shortcut (default app), a place
  or drive (Files window), an app inside a desktop app-folder popup, or **About This Computer** from My Computer's
  menu, the desktop records a *pending launch*: the icon actor's stage rect at that moment (the icon image, not the
  label; for About, the My Computer icon), the app id expected to map (Shell app id for app shortcuts and launchers;
  `org.gnome.Nautilus.desktop` for locations; the default handler's id for files, from the launch context's
  `launched` signal or `Gio.AppInfo.get_default_for_type`; `org.gnome.Andromeda.AboutComputer.desktop` for About),
  and a deadline (8 s).
- The first window that maps afterwards (types NORMAL, DIALOG, MODAL_DIALOG; not a hidden player window, not
  override-redirect) whose `Shell.WindowTracker` app id matches a pending launch consumes it and animates instead of
  the stock map effect: it starts at uniform scale `iconWidth / frameWidth` (clamped to [0.05, 1]) with its **frame**
  centered on the icon center, opacity 0, then grows to its frame rect with emphasized-decelerate over 300 ms
  (`motionTime`/`adjustAnimationTime`), opacity reaching 255 by 100 ms. Like the taskbar minimize, it moves the frame
  origin (buffer offset × scale corrected per frame) so CSD shadows don't bend the path, paints one frame before
  starting its clock, and holds `disable_unredirect()` + `begin_work()` only while running.
- If the app was already running and just raised an existing window, nothing maps: the pending launch expires
  silently. A launch that maps on another workspace than the active one, or with animations off / reduced motion,
  uses the stock effect. A newer launch of the same app id replaces the older pending one. disable() drops all
  pending launches and finishes running animations (actor back to its buffer origin, scale 1, opacity 255).
- **Close.** Ordinary windows close with the stock effect ("close normally").
- **About This Computer closes to its taskbar icon.** When a window of `org.gnome.Andromeda.AboutComputer` is
  destroyed, it plays the taskbar minimize motion (spec 13/the taskbar's `_minimizeWindow` curve: scale to 0.2 toward
  the taskbar button, 250 ms, standard-accelerate) and fades out in its last 100 ms, then completes the destroy.
  Target: the taskbar button's icon rect for the window's app (ask the taskbar feature; `get_icon_geometry()` as a
  second source). No taskbar button (taskbar off, other monitor without a bar) → shrink into the My Computer desktop
  icon if it's on screen; else the stock destroy effect.
- **One map/destroy hook.** `lib/toteDragSurface.js` already blocks the stock `map` handler and forwards. Move that
  into a small shared `lib/windowEffects.js` (refcounted: first user blocks the stock `map`/`destroy` handlers found
  with `GObject.signal_handler_find`, last user unblocks; ordered claim callbacks; unclaimed windows go to the stock
  bound handler) and use it from both the Stash surface and the desktop. Honor `kill-window-effects` (finish
  immediately, complete the map/destroy exactly once). A stock handler missing → log once and leave stock behavior.
- Fullscreen guard, display scale: rects are stage logical px; nothing is multiplied by the monitor scale; positions
  rounded per frame. No new settings key.

Tests (`tools/desktop-test.js` and a new `tools/window-effects-test.js`): pending launch recorded with the icon rect
and app id for each open path; a matching map consumes it, a non-matching or late map doesn't; an expired or replaced
pending launch never animates; the hook blocks/unblocks stock handlers refcounted and forwards unclaimed windows; the
Stash surface still claims its helper's windows; kill-window-effects completes exactly once; About's destroy targets the
taskbar rect, then the desktop icon, then stock. Probe: add a step to the desktop probe that opens an app shortcut and
samples the window actor's scale (< 0.5 at the first animated frame, 1 at the end) and opacity; add it to
`tools/probe/coverage.json`.

## Rev 42 — Popups from an icon's menu close back into that icon (user, 2026-11-22)

User: "right-clicking My Computer and clicking About this Computer properly does the animation starting from the app
icon. But when you close the window, it goes to the taskbar, which is incorrect. It should inverse the same animation
and go to the app icon on the desktop. The same way with right-clicking on all folders that put a popup (like
properties). If they open a dedicated window, like double clicking on the folder, then the close animation should be
as it is".

Replaces Rev 41b's "About This Computer closes to its taskbar icon" (the "app icon" there was misread as the taskbar
button). Rev 41b's open motion and "ordinary windows close with the stock effect" stay.

- **Popup launches.** These right-click menu items open a popup window and record a pending launch that is marked
  *returns to icon* and remembers the desktop item (not only its rect):
  - **About This Computer** on My Computer (as today, app id `org.gnome.Andromeda.AboutComputer.desktop`).
  - **Properties** on a file, a drive and a `file://` place (Home and other folders). Today `properties()` only calls
    `FileManager1.ShowItemProperties`; it now records a pending launch for `org.gnome.Nautilus.desktop` from the
    item's icon right before the call (the window opens from the icon with the Rev 41b open motion), and forgets the
    record if the call fails.
  Dedicated windows (Open, double-click, Open with…, App info, apps in folder popups) don't return to the icon: they
  keep their current open behavior (the Rev 41b motion where Rev 41b lists the path; Open with… and App info have
  none) and the stock close.
- **Properties matches only the Properties window.** Its record is kept apart from the `org.gnome.Nautilus.desktop`
  Open record (neither replaces the other) and is consumed only by a Nautilus window without a GTK window object path
  (`NautilusPropertiesWindow` is a plain `AdwWindow`; Files main windows are `AdwApplicationWindow`s and export one).
- **Tracking.** When a window consumes a *returns to icon* launch, the desktop remembers window → item until the window
  is destroyed or unmanaged, or the feature is disabled. A later launch of the same app id doesn't change windows that
  are already tracked.
- **Close is the open motion reversed.** When a tracked window is destroyed, the target is the item's desktop icon
  rect **at close time** (`_launchIconRect`, so a moved icon is followed). The window shrinks with uniform scale from 1
  to `iconWidth / frameWidth` (clamped to [0.05, 1], the same scale the open starts at), its frame center moving to the
  icon center on the **same** progress curve as the scale (so it stays centered on the straight path, exactly the open
  in reverse), emphasized-accelerate over 250 ms (`motionTime`/`adjustAnimationTime`), opacity 255 → 0 over the last
  100 ms, then the destroy completes. Frame-origin correction, paint-first start, unredirect/`begin_work` holding,
  fullscreen guard, reduced motion and `kill-window-effects` behave as for the open.
- **No icon → stock.** Item removed, icon unmapped (desktop hidden, other session mode), icon off every monitor, or the
  window on another workspace → stock destroy effect. No taskbar target and no cached `get_icon_geometry()` fallback
  any more; About opened without a desktop launch (or before this change) closes with the stock effect.
- Remove the taskbar minimize-style close (scale 0.2, two curves) from `WindowIconMotion`, and the taskbar's
  `iconRectForWindow` if nothing else uses it.

Tests (`tools/desktop-test.js`, `tools/window-effects-test.js`): About and each Properties path record a returns-to-icon
launch with the item; failed Properties call forgets it; a consuming map tracks the window; a tracked window's
destroy targets the item's current icon rect (after the icon moved), and uses stock when the item was removed or its
icon unmapped; untracked About windows and windows opened by Open / double-click use stock destroy; unmanaged and
disable() drop tracking; the destroy motion's end scale equals the open's start scale for the same icon and frame,
and position and scale share one curve. Probe: extend `desktopLaunchMotion` to open About from My Computer, close it,
and check the scale shrinks toward `iconWidth/frameWidth` and the frame center ends near the My Computer icon center.

## Rev 43 — Home screen apps have a launcher file in ~/Desktop (user, 2026-12-06)

User request: "icons placed into the desktop would be shortcuts in the desktop folder in nautilus. If deleting the
shortcuts in nautilus's desktop folder, it would also clear the icons on the desktop as well."

Files and folders already mirror `~/Desktop` (watched directory, scan drops vanished names), and so do
`.desktop` launchers placed there by other apps (Rev 9). Apps added with **Add to home screen**, drawer drags,
`desktop-add-new-apps` and the seeded Andromeda Settings item live only in `desktop.json`. This Rev gives each of
them a **backing launcher file** in the desktop directory. The in-memory and stored model does not change: app
items stay `{type: 'app', app: id}` and app-folder entries stay app-id strings, so drag, snap, folders, menus,
`follows` and App info keep working untouched. Only a sync step is added.

**Backing file.**
- Name: the app's display name (`app.get_name()`), with `/` replaced by `-`, leading dots stripped, trimmed, and
  `.desktop` appended. If that name is taken in the directory (any file, any case-sensitive match), add ` 2`, ` 3`,
  … before `.desktop`. Empty after cleanup → the app id itself. Pure helper `appLauncherName(displayName, id, taken)`
  exported from `lib/desktopAppFiles.js` (new file).
- Contents: the bytes of the app's own desktop file (`app.get_app_info().get_filename()`), loaded as a
  `GLib.KeyFile` with `KEEP_COMMENTS | KEEP_TRANSLATIONS`, plus `X-Andromeda-App-Id=<app id>` in
  `[Desktop Entry]`, saved with `to_data()`. Write with `replace_contents_bytes_async` (no backup, `REPLACE_DESTINATION`
  not needed: the name is new), then set `unix::mode` 0o755 and `metadata::trusted` = `'true'` with
  `set_attributes_async`, `NOFOLLOW_SYMLINKS` (same attributes as `_setLauncherTrusted`).
  An app with no desktop file (`!hasDesktopEntry(app)`) gets no backing file and stays as it is.
- A **backing file** is any regular `.desktop` file in the desktop directory whose `DesktopAppInfo` parses and has a
  non-empty `X-Andromeda-App-Id` (`appInfo.get_string('X-Andromeda-App-Id')`), owned by the user. Read it in the
  scan's existing launcher pass (`desktopLauncher` result gains `appId`, cached with the rest).
- Backing files are **never shown as `file` items**: the scan leaves them out of the grid and out of app folders
  (they are not Rev 9 launchers). Ordinary launchers without the key behave as today.

**Records.** `desktop.json` gains a top-level `appFiles` object, app id → backing file name, saved with `items` and
`grid` (keep `version: 1`; a missing or non-object `appFiles` loads as `{}`; drop entries whose value is not a
non-empty string without `/`). The store exposes it as `store.appFiles`.

**Sync** (one async pass after each scan, while `desktop-icons-enabled` is true, user mode only, never re-entered:
a pass requested while one runs sets a flag and runs once more after it). Let *desktop ids* = app ids of top-level
`app` items plus string entries of app folders, and *backing* = id → names of backing files found by the scan
(pick the first name in sort order if several share an id; the others stay hidden and untouched).
Decide with a pure, unit-tested function `planAppFiles({desktopIds, records, backing, held})` in
`lib/desktopAppFiles.js` returning `{write, forget, remove, adopt, rename}`:
1. id on the desktop, backing file present → if `records[id]` differs from the found name, **rename** the record
   (the user renamed it in Files; WATCH_MOVES already reports it).
2. id on the desktop, no backing file, **no record** → **write** a backing file and record it (this is also the
   migration: the first pass after the update writes files for every existing app icon, including the seeded
   Andromeda Settings item, which keeps its `follows`).
3. id on the desktop, no backing file, **record present** → the user deleted it: **remove** the icon. A top-level
   item leaves the store; a folder entry leaves its folder and the folder settles (`_settleFolder`). Forget the record.
4. id not on the desktop, backing file present → **adopt**: add `{type: 'app', app: id}` at the first free cell (or
   the drop cell when the file came from a drop, `_dropCells`), record the name. This covers restoring from Trash and
   copying a backing file into the folder. If the app is not installed, adopt nothing and leave the file alone. If
   the grid is full, adopt nothing.
5. id not on the desktop, no backing file, record present → **forget** the record.
- `held`: names in `_removingFiles` / `_restoringFiles`, plus ids whose write is still in flight. A held name or id
  is skipped by every rule in this pass (undo and our own removals restore or trash the file asynchronously).
- Rule 3 only for records that existed **before the scan's enumeration started** (snapshot `appFiles` at scan start),
  so a write that finishes mid-scan is never read as a deletion.
- App not installed (icon hidden by `_entryVisible` today): rules 1, 3 and 5 still apply by file; rule 2 does not
  write (no desktop file to copy).
- Store changes from rules 1–5 go through `_changed()` once per pass.

**Removing from the home screen.** `remove(item)` for an `app` item, and for a folder's string entries, trashes each
backing file the same way it already trashes a folder's `{file}` launchers: names into `_removingFiles` during the
trash, paths into `removal.files` so the existing undo restores them, record kept until rule 5 forgets it (undo then
finds item, record and file together). Removing a single app out of a folder by dragging it out does not touch files.
The **App info** / menu labels stay **Remove from home screen** (the user sees an icon removal, not a file trash).

**Unchanged.** Launching (`Shell.App.activate`), icons, labels, drag/snap, app folders' storage, widgets, places,
drives, Rev 9 launchers. Turning desktop icons off writes and deletes nothing. disable() cancels an in-flight pass
through the feature's existing `_cancellable` and generation checks; no new sources or signals.

**Tests.** `tools/desktop-app-files-test.js` (new, in `run-unit-tests.sh`): `appLauncherName` (slash, leading dot,
empty, ` 2`/` 3` collisions) and every `planAppFiles` rule including `held` and the pre-scan record snapshot.
`tools/desktop-store-test.js`: `appFiles` round-trip and bad values dropped.

### Rev 43 fixes (review, 2026-12-06)
1. **No overwrite, no half-written launcher.** `_writeAppFile` writes to a hidden temporary file
   `.andromeda-launcher-<app id>.tmp` in the desktop directory (`replace_contents_bytes_async`, overwriting a stale one is
   fine), sets `unix::mode` 0o755 and `metadata::trusted` on it, re-checks `_enabled`, generation, user mode and
   `desktop-icons-enabled`, then publishes it with `move_async(target, Gio.FileCopyFlags.NOFOLLOW_SYMLINKS)` (no
   `OVERWRITE`). On `Gio.IOErrorEnum.EXISTS` it retries with the next `appLauncherName` suffix (add the failed name to
   `taken`), at most 20 times. Any failure or bail-out deletes the temporary file (errors ignored). Hidden names are
   already outside the scan.
2. **Remove trashes only a confirmed backing file.** Before trashing a backing file in `remove()`, re-read it with
   `_readLauncher` and trash it only if its `appId` equals the app id being removed; otherwise skip that file and
   `_queueScan()`.
3. **Backing files are found across the whole directory.** The scan classifies every non-hidden regular `.desktop` file
   (`desktopLauncher`, cached as today) **before** the 100-item cap; backing files are taken out first and do not count
   toward the 100. The cap then applies to the remaining ordinary files exactly as before. A backing file renamed to a
   hidden name counts as deleted (as Files' "hide" means it's gone from the folder view).
4. **Session and setting changes.** The write re-checks after every await (see 1). Returning to user mode (the existing
   `Main.sessionMode` `updated` handler, when `currentMode === 'user'` and `this._ready`) calls `_queueScan()`, so changes
   made in Files while locked apply on unlock.
5. **Reset to default layout.** After `DesktopStore.reset()` the desktop trashes (`trash_async`, errors logged via
   `_error`) every backing file whose app id is no longer on the desktop, after confirming it as in 2, and forgets those
   records, so the next scan doesn't adopt them back. No undo (Reset has none). Dialog body (prefsPages.js and its
   test in tools/desktop-test.js) becomes exactly: "Apps, app folders and widgets you added are removed and the default
   home screen comes back. App shortcuts you added go to the Trash; other files in your Desktop folder are not
   deleted."
6. **Duplicates.** Removing an app (top level or a folder's string entry) trashes **every** backing file carrying that app
   id (all names from the scan, each confirmed as in 2), not only the recorded one, so a surviving copy can't re-adopt
   it; all go into `removal.files` so Undo restores them together.
7. **Probe.** `desktopAppDrop` (tools/probe/probe-ext/extension.js, the step that makes
   `andromeda-probe-app-drop-XXXXXX`) failed only in cleanup: the fixture directory now also holds the backing files of
   the apps it dropped, so its final `delete_async` hit "Directory not empty". In its `finally`, after `feature.disable()`,
   delete every remaining child of `directory` (flat; enumerate and delete each, ignoring errors), and save
   `{...feature._store.appFiles}` at the step's start and restore it next to `savedItems`. Do the same appFiles save/restore
   in the other steps that swap the desktop directory (`andromeda-probe-desktop-`, `-group-drag-`, `-widgets-`,
   `-desktop-drag-out-`). Add to `desktopAppDrop`, after its first successful drawer drop of an app onto an empty cell:
   `until('dropped app writes a backing launcher', ...)` that the directory holds a `.desktop` file whose key
   `X-Andromeda-App-Id` equals the app id and that `feature._store.appFiles[id]` names it; then delete that file and
   `until('deleting the backing launcher removes the icon', ...)` that no top-level `app` item with that id remains.
   Place these checks where the rest of the step doesn't depend on that icon afterwards (or re-add it the same way).
8. **Second review (a502c55a).** (a) The staging file name is unique per write:
   `.andromeda-launcher-${GLib.uuid_string_random()}.tmp`, created with `create_async(Gio.FileCreateFlags.NONE)` (fails if
   anything, including a symlink, is there) and written through that stream (`write_bytes_async`, `close_async`);
   cleanup deletes only that write's own staging file. (b) `appLauncherName` caps the stem at 200 UTF-8 bytes (cut on a
   character boundary, before the ` N` suffix) so the name stays under NAME_MAX; and an app id whose write fails for any
   reason other than cancellation goes into a per-enable `_failedAppWrites` set that rule 2 skips until the next enable(),
   so a persistent failure can't loop through the directory monitor. (c) Reset to default layout always calls
   `_queueScan()` after a successful reset.
   Not taken, on purpose: trash-after-confirm and rename-then-remove races (millisecond windows, user's own folder), and
   aborting publication when `unix::mode`/`metadata::trusted` fail (backing files are never launched as files).

## Rev 44 — My Computer shows this device's icon, in its own colors (user, 2026-12-07)

User: "Remove dynamic colors for My Computer as well. Also, using the same logic with My Computer in nautilus, change
the desktop icon depending on the device type." (Screenshot: the desktop's My Computer tile showed Adwaita's
`computer` with its screen tinted orange by spec 20 Rev 8.) The tint half is spec 20 Rev 12; this Rev is the icon.

**Which icon.** The desktop picks the full-color icon the way Files' Computer page header does
(`nautilus/files_computer/device.py` `device_icon` + `set_device_icon`), from hostnamed's `Chassis` and `IconName`
(`org.freedesktop.hostname1`, system bus):
1. Chassis `laptop`, `convertible`, `tablet` or `handset` → the bundled `icons/andromeda-laptop.svg` (a
   `Gio.FileIcon`), if the file exists; else step 3.
2. Otherwise `IconName`, when it is set, does not end in `-symbolic`, `-symbolic-ltr` or `-symbolic-rtl`, and the
   Shell's icon theme has it.
3. Otherwise today's `Gio.ThemedIcon({names: ['computer', 'drive-harddisk-system', 'drive-harddisk']})`.
Until hostnamed answers, and when it can't be reached, the tile shows step 3, so the first paint never waits on
D-Bus.

- Applies to every `place` item whose URI is `computer:///` or `file:///` (the two that use the computer icon today).
  Other places, drives, apps, folders and files don't change. The label stays "My Computer" / the item's label.
- The choice is a pure function in a `lib/` module (chassis list and the three steps, the theme check passed in),
  so the desktop host tests don't need new names in scope. Files' Python copy stays as it is.
- Read `Chassis` and `IconName` once per `enable()` with one async D-Bus call (Properties `GetAll` or two `Get`s),
  cancelled through the feature's cancellable in `disable()`. When the answer changes the icon, rebuild only the
  computer items' icons (their actors or icon children), not the whole desktop. No polling, no signal watch:
  a chassis doesn't change in a session.
- The plate and the themed-icon path stay as they are (`IconPlate`, `themable`, `allowThemedGicon`): with Themed icons
  on, the laptop art becomes a glyph through IconPlate's existing custom-artwork path, like other custom art. With it
  off, the tile is the white plate with the icon in its own colors.
- Rev 28's note that `computer:///` and `file:///` keep the themed `computer` icon is replaced by this Rev.

**Tests.** Unit-test the `lib/` function: each laptop-type chassis → the bundled file; `desktop`, `server`, `vm`, ``,
null → `IconName` when full-color and present, else `computer`; a symbolic `IconName` and a missing one → `computer`;
laptop chassis with the bundled file missing → step 2/3. Extend `tools/desktop-test.js` where it already covers place
icons, if it does, so a laptop chassis gives the computer item a `Gio.FileIcon` and other places keep theirs.

## Rev 45 — A small Wayland surface for desktop drops (2026-12-12)

Rev 9's transparent window stays at 120 × 120 logical px, even during a drag. Move it to the desktop area's
top left and scale its actor by the area size divided by Mutter's buffer rect size in stage units.
Mutter picks the scaled surface and inverts the transform for drag coordinates. Map GTK's points back through the area
using the logical size reported by `ready` or `size`. At 3840 px wide, rounding to Wayland's nearest
1/256 surface px costs at most 0.0625 stage px. 120 px, because Wayland expresses fractional scales in
steps of 1/120: at 1.667 a 64 px window needs 106.7 buffer px, Mutter rounds that up, and drops near the right
edge landed 5 px off. The empty clip still lets clicks reach icons outside a drag.

Cancel an icon's double-click gesture when the icon is destroyed, from a `destroy` handler connected before
`add_action()`. After one click the gesture waits for the second, and Clutter 51 aborts the Shell (`clutter-gesture.c:647`) if that timer fires after the icon is gone, for example when a file is
deleted or the desktop is turned off within about 400 ms of a click.

## Rev 46 — Arming waits for the compositor (2026-12-12)

The drag helper reported its input region as ready when it asked for it, but GDK sends the region with the next drawn
frame, and Mutter doesn't re-pick the pointer when a region changes. Shell's one re-pick (Rev 30) then ran too early when
the pointer went straight from one file to the next and stopped: the press went to the icon, not the helper, so the drag couldn't
leave the desktop. With two monitors that failed most runs of the drag probe. `inputEnabled` is now reported when the frame
callback for the region's frame arrives (reason `input`). A display round trip isn't enough: Mutter can answer it while the
commit still waits for the GPU. An in-place re-arm keeps its open region and is ready at once.
