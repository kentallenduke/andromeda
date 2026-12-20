# 74. Computer in Files

Status: spec 2026-11-20, nothing built. Parts 1–10 below each land as one commit.

User request 2026-11-20: rebuild a "Computer" experience in GNOME Files (drives with usage bars, a
column view) as Andromeda's own work, owing no credit to anyone, and make it better than the
third-party plugin that spec 31 Rev 28 once vendored and Rev 29 removed.

## Clean-room rule (applies to every agent and every part)

- Nobody reads the old vendor tree in git history (commit `be99f1e8`, `vendor/nautilus-my-computer/`) or
  the upstream `nautilus-my-computer` project, and nobody searches the web for it. Only its README
  feature list was read, on 2026-11-20; ideas and features are not protected, its code is.
- Our own names, icons, strings and translations. Public name in Files: **Computer**. Internal
  prefix: `files-` for keys, `filesComputer`/`files_computer` for code.
- Reading Nautilus's own source and resources is fine (Nautilus is GPL-3+, Andromeda is GPL-3).
  Facts about Nautilus come from there: the Nautilus 51.1 source, the `.ui` files in its gresource,
  and a throwaway spike run against real Files 51.1 (2026-11-20).

## User decisions (2026-11-20)

- **Hybrid approach:** public nautilus-python APIs (MenuProvider, ColumnProvider, InfoProvider,
  PropertiesModelProvider) wherever possible. Files' widget tree is changed only for the Computer page,
  the column view, and (accepted separately) sidebar row visibility and bookmark icons. Each change
  is version-guarded and falls back to stock Files.
- **Extras, all four:** storage breakdown with Free up space and a space map; eject help and drive
  health; the paired phone as a drive; folder sizes and menu extras.
- **Column view = hybrid columns:** parent folders as columns on the left, Files' real view as the live
  middle column, a preview pane on the right. Not a fully custom file view.
- Settings live in Andromeda's preferences; there is no separate settings app.

## Features

1. **Computer page** at `computer:///`, also reachable from a **Computer** row at the top of the
   sidebar, plus an optional "Open Files on Computer". Contents:
   - Drives in groups: **System** (root, boot, EFI, swap; hidden by default), **On this computer**,
     **Removable**, **Discs**, **Network**, **Phone**.
   - Each drive shows its icon, name, usage bar, "N GB free of M GB", and mount/unmount/eject.
   - A **Pinned folders** row above the groups. Default pins are Home, Documents, Downloads, Pictures,
     Music and Videos, each skipped if missing. Drag to reorder; pin and unpin from the folder context
     menu ("Pin to Computer") and from the row.
   - The page follows the system light/dark scheme and accent color, and mirrors in RTL.
2. **Storage breakdown, Free up space and space map.**
   - **Storage** on a drive's context menu opens a breakdown like ChromeOS Storage management: Apps
     (Flatpak/system apps), Downloads, Trash, Caches, Other, Free.
   - Free up space actions: Empty Trash, Clear thumbnail cache, Remove unused Flatpak runtimes.
     Each shows the space it will free and asks once.
   - "What's using space": a sorted bar list of the largest folders, drilling down one level per
     click (not a treemap).
3. **Eject help and drive health.**
   - When an unmount fails because files are open, the existing Shell dialog that lists the apps
     holding the drive gains a **Close apps** button.
   - A Shell notification fires when a drive reports SMART failure or a critical warning, or when an
     NVMe drive runs hot.
   - GNOME's own low-disk-space notification gains a **Free up space** action that opens the
     breakdown.
4. **Phone as a drive:** the phone paired through Andromeda Connect appears in the Phone group and
   mounts on click (spec 60 `MountFiles`). Send with Quick Share already exists (spec 60 2E).
5. **Folder sizes and menu extras.**
   - Folder sizes: a **Size** column for folders in list view, computed in the background and cached.
   - Menu extra: **Copy path**, which copies the selection's local paths, newline-separated.
   - No "Open in Terminal" item: stock Files already has "Open in Console", which opens Ptyxis on Fedora.
6. **Column view:** a third view mode (**Columns**) next to grid and list, with `Ctrl+3`. It shows
   ancestor columns, the live stock view as the current column, and a preview pane (thumbnail,
   64 KiB text head, file info) in the last column.
7. **Sidebar customization:** show or hide stock locations (Recent, Starred, Network, Trash; Home is
   always shown) and set a custom symbolic icon on any bookmark through a searchable picker.

## Design (decisions from the 2026-11-20 design pass)

### Touching Files' widgets (parts 6, 7, 10)

1. **Entry:** at provider init take `Gtk.Application.get_default()`. On `window-added`, patch only
   windows whose GType name is `NautilusWindow`, deferred to an idle. The portal file chooser shares
   the process, so the type check matters.
2. **Identify widgets by GType name plus `Gtk.Buildable.get_buildable_id()`, never by child index.**
   - Verified ids: `tab_view`, `split_view`, `places_sidebar`, `toolbar`, `action_bar`,
     `view_split_button`, and `overlay` inside `NautilusFilesView`.
   - A slot is the `AdwTabPage` child (`NautilusWindowSlot`); its child is a `GtkStack`.
   - Every selector lives in one table module (`nautilus/files_computer/selectors.py`).
3. **Computer page = one extra `GtkStack` child per slot, over the real `computer:///` location.**
   - Files loads `computer:///` natively: title "Computer", working history, and
     `slot.open-location` (type `s`) navigates.
   - Show our child when the slot's `location` is `computer:///` and `search-visible` is false.
     Switch back to the first child only if ours is the visible one, so stock global search keeps its
     page. Stock never resets the visible child on navigation, so this runs on `notify::location`.
4. **Sidebar Computer row:** our own one-row list added with `AdwToolbarView.add_top_bar()` on the
   parent of `places_sidebar`. Never insert into the stock `GtkListBox`: its sort, header, activate
   and drop code assumes `NautilusSidebarRow`. When the split view is collapsed, a click also hides the
   sidebar.
5. **Sidebar toggles and bookmark icons:** set `visible` and `start-icon` on stock rows matched by
   their `uri` property. Stock rebuilds every row on each update, so reapply on
   `list_box.observe_children()` `items-changed`, coalesced in an idle.
6. **Open on Computer:** `connect_after('activate')` on the app, then navigate the active slot if it
   is at `$HOME`. Only D-Bus Activate emits `activate`; `nautilus <uri>`, `--new-window` and
   Andromeda's desktop folders go through `command_line` and are untouched. Back from Computer goes
   to Home.
7. **Column view is hybrid.**
   - Ancestor columns and the preview pane are overlay children of the files view's `overlay`; the
     stock view stays as the live middle column, narrowed with `margin-start`/`margin-end`.
   - Reapply on the overlay's `notify::child`, because a list/grid switch replaces the child and drops
     the margins. Also set the `floating_bar` margin-end so the status bar isn't covered.
   - Mode entry: append a **Columns** item to the `Gio.Menu` of both `NautilusViewControls` popovers,
     bound to a stateful `andromeda.columns` action inserted on the window. The stock split button
     keeps toggling list/grid.
   - Preview follows the stock view's selection model, including programmatic selection changes.
     Reconnect when the overlay child changes and coalesce updates in the layout idle.
     MenuProvider callbacks also supply selection snapshots for real clicks.
   - Widths use `width-chars` and the label's preferred size, never px constants (Large Text).
8. **Version guard, all-or-nothing per window structure and per slot.**
   - Major-version allowlist `{51}`, read from the first `<release version>` in resource
     `/org/gnome/nautilus/appdata` (`app.get_version()` returns None).
   - Check the window selectors as a group. Check each slot's stack and its `location`,
     `search-visible` and `icon-name` properties separately.
   - On failure, log one line. A failing window structure leaves the window stock. A failing slot
     leaves only that tab stock. The public-API parts keep working. Without the embed, Computer
     opens in our own `Adw.Window` from a background menu item.
9. **No reparenting.** Only additions (a stack child, a top bar, overlay children, a menu item, an
   action group) and these property writes: stack visible child, view margins, sidebar row
   `visible`/`start-icon`. Unpatching removes ours and restores those.

### Process model

10. **Inside Files:** main loop only, no Python threads. Providers, page widgets and Gio async
    (VolumeMonitor, mount operations, `Gtk.DirectoryList`, filesystem info).
11. **One helper process for all scanning and cleanup.**
    - Plain Python with no GTK (`nautilus/files_computer/helper.py`), spawned on demand with
      `Gio.Subprocess`, JSON lines over pipes, nice 19 and idle I/O class, exits on stdin EOF.
    - It handles folder sizes, the storage breakdown, map levels, clearing the thumbnail cache and
      unused Flatpak refs (`Flatpak-1.0` typelib).
    - Empty Trash goes through `org.gnome.Nautilus.FileOperations2.EmptyTrash`.
12. **The folder-size provider returns COMPLETE at once, never IN_PROGRESS.** Files requests extension
    info for every file and allows one in-flight request per directory. Return the cached value or a
    blank, then call `invalidate_extension_info()` when the helper answers.
    - At startup and when the **Folder sizes** switch changes, Files adds the Folder size column
      if needed (after `size` if present, otherwise at the end) and sets
      `files-folder-sizes-column-added` once per enable, then respects manual removal until the
      switch is turned off, when Files removes the column and clears the marker if it was set.
    - Scan only while `files-folder-sizes-enabled` is on and the Folder size column is in
      `org.gnome.nautilus.list-view default-visible-columns`.
    - Sorting by Size compares strings in stock (`strcmp`): v1 is display-only for sorting.
13. **Cache** at `~/.cache/andromeda/files/`, size-capped. It is invalidated only by events:
    - A directory load re-asks, with a rescan if the folder's mtime changed or the entry predates
      this Files session.
    - Our own cleanup actions and mount changes.
    - Usage bars refresh on page map, window activation and mount signals. No polling anywhere.
14. **Preview pane uses thumbnails only** (`thumbnail::path` large sizes, a 64 KiB text head, file
    info). No PDF or image decoding in the Files process; Space still opens stock Sushi.

### Shell side (parts 3, 4, 9)

15. **Drive health is a Shell feature** using a `Gio.DBusObjectManagerClient` on UDisks2 and reacting to
    `PropertiesChanged`.
    - ATA: `Drive.Ata` `SmartFailing`.
    - NVMe: `NVMe.Controller` `SmartCriticalWarning` and `SmartTemperature` (kelvin). This machine's
      drive is NVMe.
    - Never call `SmartUpdate`; udisksd refreshes on its own schedule.
    - Notify once per drive per state change, not again until the state clears.
16. **Low space: no new detector.** gsd-housekeeping already watches and notifies. Match that
    notification through the spec 72 notification path and add a **Free up space** action that opens
    the breakdown for that mount. If it can't be matched reliably, leave the stock notification alone.
17. **Busy drive: reuse the stock pipeline and add one button.**
    - gvfs already runs `lsof -t` without root, and the Shell lists the apps in `ShellProcessesDialog`.
    - Patch `Main.shellMountOpDBusService` `ShowProcessesAsync` (`shellMountOperation.js` ~730) to add
      **Close apps**, which calls `request_quit()` on the listed apps.
    - If gvfs doesn't retry on its own once they exit, answer with the stock "Unmount Anyway" choice
      after they close. Fall back to the original when the feature is off.
    - Our unmounts pass a `Gtk.MountOperation` so the same dialog appears.
18. **Phone group:** the Shell D-Bus interface lists paired phones, their reachability and mount
    state, and signals changes. Files can ask Shell to mount a phone and open the returned URI.
    Mount ownership stays in the extension (spec 60).

### Settings (schema `org.gnome.shell.extensions.andromeda`)

| Key | Type | Default | Prefs row |
|---|---|---|---|
| `files-computer-enabled` | b | true | Files > Computer in Files |
| `files-computer-on-launch` | b | false | Files > Open Files on Computer |
| `files-column-view-enabled` | b | true | Files > Column view |
| `files-folder-sizes-enabled` | b | true | Files > Folder sizes |
| `files-folder-sizes-column-added` | b | false | none (state) |
| `drive-health-notifications-enabled` | b | true | Notifications > Drive health |
| `files-copy-path-enabled` | b | true | none (always-on) |
| `files-pinned-folders` | as | [] (seeded on first run) | none (state) |
| `files-pinned-folders-seeded` | b | false | none (state) |
| `files-sidebar-hidden` | as | [] | none (state) |
| `files-bookmark-icons` | a{ss} | {} | none (state) |
| `files-column-view-active` | b | false | none (state) |
| `files-preview-pane-visible` | b | true | none (state) |
| `files-preview-width-chars` | i | 32 (12–80) | none (state; Rev 8) |
| `files-column-auto-fit` | b | false | none (state; Rev 8, Columns view menu) |
| `files-show-system-drives` | b | false | none (state; the Computer menus) |

- Python reads the schema with `Gio.SettingsSchemaSource.new_from_directory(<extension dir>/schemas)`
  and `Gio.Settings.new_full`.
- Check `schema.has_key()` before every read, because a missing key aborts the process. Listen to
  `changed::` and patch or unpatch live.
- Add `lib/settingsIndex.js` entries for the rows (spec 65).

### Packaging

- A thin loader stub `nautilus/andromeda-files-computer.py` is installed the existing way
  (`lib/toteScripts.js`, into `~/.local/share/nautilus-python/extensions/`).
- The stub adds `<extension dir>/nautilus` to `sys.path`, sets `sys.dont_write_bytecode`, and imports
  `files_computer` inside try/except. The package and the helper stay in the extension directory, so
  code and schema always match.
- Spec 28 uninstall removes the stub with the other scripts.
- `nautilus-python` goes back on spec 29's setup package list.

### Crash safety

- No threads, and weak references to stock widgets, dropped on `destroy`.
- Heavy and third-party work runs in the helper.
- A sentinel file `~/.cache/andromeda/files/patching` exists only while patching and for 2 s after.
  Finding it at startup counts as a hit; two hits turn the widget patches off (public-API parts stay)
  until `files-computer-enabled` is toggled.

## Computer page layout (Part 5; Andromeda decision 2026-11-20, no Googlebook source)

Native libadwaita, no custom colors: it follows light/dark, the accent color and the icon theme.

- **Container:** `Gtk.ScrolledWindow` > `Adw.Clamp` (maximum 960 sp) > a vertical box, 24 px margins,
  24 px between sections. In the standalone window this sits in an `Adw.ToolbarView` with an
  `Adw.HeaderBar` titled "Computer" and a menu button. In Files, the same **Show System Drives**
  check item is in the Computer sidebar row's context menu (Part 7). Both bind to
  `files-show-system-drives`.
- **Section heading:** `Gtk.Label`, style class `heading`, start-aligned, 12 px above its content. Empty
  sections are hidden.
- **Pinned folders:** a homogeneous `Gtk.FlowBox` of tiles, minimum 2 and maximum 8 per line.
  - Each tile is style `card` and activatable: a 48 px themed folder icon over a centered label, ellipsized
    in the middle, 2 lines maximum, sized by `width-chars`.
  - Drag a tile onto another to reorder; the order is saved to `files-pinned-folders`.
  - Right-click: Open, Open in New Window, Unpin.
  - Missing folders are skipped, not shown broken.
- **Drive groups**, in order System (only with the toggle), On this computer, Removable, Discs, Network,
  Phone (Part 9). Each is a homogeneous `Gtk.FlowBox` of cards, 1–3 per line.
  - **Drive card** (style `card`, activatable): a 48 px drive icon (`Gio.Mount`/`Gio.Volume` icon) at
    the start.
  - Beside it: the name (style `heading`, ellipsized), a `Gtk.LevelBar` (0–1, the used fraction; its
    stock `low`/`high`/`full` offsets go to 0.75/0.9/1.0 so a nearly full drive turns warning/error
    colored), and a caption (`caption`, `dim-label`): "120 GB free of 512 GB" (`GLib.format_size`).
  - At the end, a flat circular button: Eject (`media-eject-symbolic`) when the drive can eject,
    otherwise Unmount, otherwise none; tooltip and accessible label "Eject <name>" / "Unmount <name>".
  - An unmounted volume shows no bar, with the caption "Not mounted"; activating it mounts it (with a
    `Gtk.MountOperation` parented to the window), then opens it.
  - Right-click: Open, Open in New Window, Mount/Unmount/Eject (whichever applies), Pin to Computer for
    folders.
- **Group rules** (pure, unit-tested):
  - **System:** mounts at `/`, `/boot`, `/boot/efi`, `/efi`, plus any `/sysroot`/`/var`/`/home`/`/usr`
    subvolume mount of the root filesystem, and swap. **On this computer** shows a single "This computer"
    card for `/` when System is hidden.
  - **On this computer:** other fixed internal volumes and mounts.
  - **Removable:** the drive is removable or can eject and isn't optical.
  - **Discs:** an optical drive or a loop-mounted ISO.
  - **Network:** remote mounts (smb, sftp, ftp, dav, nfs, afp, google-drive, onedrive …) by URI scheme or
    `Gio.Mount` without a local path.
  - **Phone:** paired Andromeda Connect phones. Show "Not connected" when unreachable and "Not mounted"
    when reachable without a mount. USB phone mounts (`mtp`, `gphoto2`, `afc`) go to Removable.
- **Usage refresh:** `query_filesystem_info_async` on page map, window `is-active` becoming true, and
  `Gio.VolumeMonitor` signals. Never a timer.
- **Opening:** the page takes a `navigate(uri, new_window=False)` callback. The standalone window uses
  `Gio.AppInfo.launch_default_for_uri`; Part 6 passes the slot's `open-location`.
- **Accessibility:** cards and tiles are focusable, Enter activates, and the context menu opens on
  Shift+F10 / Menu.
- **Large Text and display scale:** every size comes from `width-chars` or the preferred size, never fixed
  px for text.

## Sidebar customization UI (Part 7; Andromeda decision 2026-11-20)

The controls live on **our** Computer sidebar row's context menu (right-click, long-press, or Menu/Shift+F10),
because stock row menus can't be extended without more widget surgery:
- Check items **Show Recent**, **Show Starred**, **Show Network** and **Show Trash**, bound to `files-sidebar-hidden`
  (it stores the hidden stock locations' URIs: `recent:///`, `starred:///`, `network:///`, `trash:///`). Home is
  always shown and has no item.
- **Show System Drives** is bound to `files-show-system-drives` and updates the Computer page.
- **Bookmark icons…** opens a dialog (`Adw.Dialog`) that lists the user's bookmarks (`~/.config/gtk-3.0/bookmarks`,
  read async, refreshed when the file changes through `Gio.FileMonitor`). Each row shows the bookmark's current
  icon and name, plus **Change** and (when customized) **Reset**.
  - **Change** opens a searchable picker: a `Gtk.SearchEntry` over a `Gtk.GridView` of the icon theme's
    `*-symbolic` names, filtered as you type.
  - The choice is stored in `files-bookmark-icons` (URI → icon name) and applied to the stock sidebar row's
    `start-icon` (design item 5).
- Stock rows are matched by their `uri` property and reapplied on the list box's `items-changed`, coalesced in an
  idle. Turning `files-computer-enabled` off restores every row's `visible` and `start-icon`.

## Storage breakdown, Free up space and space map (Part 8; Andromeda decision 2026-11-20)

Opened by choosing **Storage** from a drive card's context menu (Computer page Rev 10). It's an `Adw.Dialog`
titled with the drive name, holding an `Adw.NavigationView`.

- **Breakdown page:**
  - A header with the drive's usage bar (same level bar as the card) and "N GB used of M GB".
  - An `Adw.PreferencesGroup` "Storage" with one `Adw.ActionRow` per category: **Apps**, **Downloads**,
    **Trash**, **Caches**, **Other**, **Free**. Each row has a subtitle (the size) and a thin suffix level bar for
    its share of the total. Rows show "Calculating…" until the helper answers.
  - Categories apply to the drive that holds `$HOME`:
    - Apps: Flatpak installations (`~/.local/share/flatpak`, `/var/lib/flatpak`) on that drive.
    - Downloads: the XDG download dir. Trash: `~/.local/share/Trash`. Caches: `~/.cache`.
    - Other: used minus the sum of the others, floored at 0.
  - Other drives show only Trash (`<mount>/.Trash-<uid>`), Other and Free.
- **Free up space group** below it (`Adw.PreferencesGroup` "Free up space"). Each row shows what it frees and has a
  button; each asks once with an `Adw.AlertDialog`.
  - **Empty Trash:** `org.gnome.Nautilus.FileOperations2.EmptyTrash`. Hidden when Trash is empty.
  - **Clear thumbnail cache:** deletes `~/.cache/thumbnails/*` in the helper.
  - **Remove unused runtimes:** Flatpak refs that no installed app uses, listed with their sizes in the confirm
    dialog. Removal runs in the helper through the `Flatpak` typelib for the user installation. System-installation
    refs are listed but removed with `flatpak uninstall --unused --system -y` only if the user confirms. Polkit asks
    as usual. Never sudo.

  After an action, the affected rows recalculate.
- **What's using space:** an `Adw.ActionRow` with a chevron that pushes a navigation page.
  - The page is a sorted bar list of the largest children of a folder: the drive that holds `$HOME` starts at
    `$HOME`, other drives start at their mount root.
  - Each row shows the name, the size, and a level bar for its share of the parent. Folders drill down by pushing
    another page; files open their parent folder in Files with the file selected (FileManager1 `ShowItems`).
  - At most 50 entries per level, the rest summed as "N other items". The helper answers one level per request,
    cancelled when the page is popped.
- **Opening from outside the page:** the Files process adds an app action `app.andromeda-storage(s mount-path)` on the
  Nautilus `Gtk.Application`, so the Shell can open the breakdown through `org.freedesktop.Application.ActivateAction`
  on `org.gnome.Nautilus` (activating Files if it isn't running).
- **Low-space notification:** see design item 16. Its **Free up space** action calls `app.andromeda-storage` with
  the mount from the notification. If the mount can't be determined, the action uses `/`.

## Column view (Part 10)

- **Columns** is a check item in both Files view-options menus. The window's
  `andromeda.columns` action mirrors `files-column-view-active`. A window-level GTK shortcut
  controller binds Ctrl+3 to the action. The **Column view** preference controls whether Files
  offers it independently of the Computer page preference. Both honor the shared crash sentinel.
- When a tab enters Columns, remember its stock list or grid mode and switch grid to list using
  Files' slot action. The stock split button can still switch views while Columns is on. Leaving
  Columns restores the tab's saved mode. The per-view guard checks the files view, its overlay and
  floating bar when the tab first needs them. The Columns action is available on eligible,
  guarded tabs.
- Local and remote folders can show columns. Computer, search, Recent, Starred, the Trash root,
  and Network use the stock layout. Home follows the same parent rules as other folders. Show up
  to two ancestors, farthest first, stopping at the filesystem or mount root. The selected entry
  in each column shows the path to the current folder. Clicking an entry uses the tab's
  `slot.open-location` action. Each ancestor uses an asynchronous, monitored `Gtk.DirectoryList`
  with folders first, displayed filename sorting, and Files' Show Hidden Files setting.
- The stock content stays in the middle. An idle reapplies its margins and the floating bar's
  end margin after a child swap, resize, or font change. Ancestor widths come from their labels'
  18-character preferred sizes. The preview width comes from its header and button. The middle
  list reserves about 20 characters in the Name cell's font, the Name cell's icon and padding,
  and the natural widths of the other visible stock columns. If GTK's widget tree cannot supply
  the measurements, reserve 560 logical pixels multiplied by the text scale. GTK mirrors the
  start and end sides in RTL. As width falls, drop the farthest ancestor, the nearer ancestor,
  then the preview. The collapsed split view hides both ancestors. The compact preview toggle
  can restore the preview ahead of the ancestors until the window has room again.
- **Preview** uses a cached large or extra-large thumbnail, or a 128 px themed icon. It shows the
  name, kind, size and modified date for a file and reads up to 64 KiB asynchronously for text
  files. Folder previews show an item count. An empty selection shows the current folder.
  Multiple selections show the item count and sum the selected files' sizes without scanning
  folders. The header button hides the pane and leaves a compact **Show Preview** button in its
  place, using `files-preview-pane-visible`. These reads are canceled when the selection or
  location changes, the pane hides, or the tab closes.
- The real-Files runner checks both menu items, mode restoration, the stock child replacement,
  the allocated Name label width, text selection, search and Computer, and teardown. With
  `--shot DIR` it captures `files-columns-light.png` and `files-columns-dark.png`, then launches
  a Columns-only check with `FILES_TEXT_SCALE=1.5` for `files-columns-lt-light.png`.

## Column view Rev 2 — Finder-style columns (2026-11-20, user request)

User, after trying Part 10 on the laptop: the hybrid columns are "very janky and confusing"; match macOS Finder and the
public description of the old plugin ("pick a folder in one column and its contents open in the next, keeping the whole
path in view; a segmented Grid/List/Column switcher; View Options in its own button; its own context menu and
previews"). The clean-room rule still holds: nobody reads that plugin's code. This **supersedes the Part 10 layout**
(overlay ancestor panes, the narrowed stock list, the margin math). It keeps the guard, the selectors, the eligibility
table, the preview pane, the `andromeda.columns` action and the settings keys. The design was
checked against a running Files 51.1. [Nautilus upstream](https://gitlab.gnome.org/GNOME/nautilus/)

### Behavior (Finder)
- Equal simple columns from the chain root to the selection: themed icon, middle-ellipsized name, a chevron for folders.
  No thumbnails in rows.
- Single-click (or arrow to) a folder opens its contents in a new column to the right. The path stays visible, and
  the horizontal scroller auto-reveals the newest column on the next tick.
- Selecting a file adds a **preview column** at the end (the existing preview: cached thumbnail, name, kind, size,
  dates, text head).
- Keys: Up/Down within a column; Right enters the selected folder's column; Left goes back one column; Enter or
  double-click opens files with the default app (folders: Enter goes in); type-to-select within the active column.
  Ctrl+F still opens stock search.
- **Chain root:** Home when the folder is inside Home, otherwise the enclosing mount root, otherwise `/`. No cap on
  the number of columns.
- **Widths:** each column's width is stored in characters, never px (default ~24, minimum 12), measured from a label,
  so Large Text and 1.667 just work. There's a drag handle per column: Alt-drag resizes all, double-click fits.
- **Selection:** `Gtk.MultiSelection` in the active column only. Deeper columns exist only while exactly one folder is
  selected.

### Rendering and location (design items)
1. Our columns are another named child (`andromeda-columns`) of the slot's `GtkStack`, like the Computer page, never
   the files-view overlay. All stock selection keys are bindings on `NautilusFilesView`, so they can't fire on the hidden
   view. The slot banner area is hidden in Columns (accepted).
2. While our child is visible, set `can-focus = False` on the stack's first child (the stock `vbox`), and restore it
   whenever the stock child shows. **This is an added allowed property write.** Without it, every navigation moves
   focus into the unmapped stock view. Grab focus into our active column on map and on tab switch.
3. **The slot location is the deepest folder column.** Selecting folder F navigates the slot to F. Selecting files in
   column k sets the location to that column's folder.
   - The columns update immediately; the `slot.open-location` call is debounced ~150 ms, so key-repeat records one
     history entry where you stop.
   - `notify::location` is the truth: an in-chain location truncates, a descendant extends, anything else rebuilds
     the chain. Back therefore undoes a drill-down.
   - An unreadable folder (pre-check `access::can-read`) shows an inline placeholder and doesn't navigate.
   - The stock view loading every target folder too is accepted.
4. The preview is the last column inside the same horizontal scroller. *(Superseded by Rev 8: docked at the end edge.)*
5. A key controller on our root consumes printable keys for type-to-select, so stock type-to-search doesn't start.
   While `search-visible`, the stock child shows; afterwards, ours returns.

### File operations (design items)
6. Trash, delete, rename, create folder, copy and move go through `org.gnome.Nautilus.FileOperations2` at
   `/org/gnome/Nautilus/FileOperations2` (methods `CopyURIs`, `MoveURIs`, `TrashURIs`, `DeleteURIs`, `CreateFolder`,
   `RenameURI`; `platform_data` `parent-handle` from `Gdk.Toplevel.export_handle`, else `{}`).
   - Undo and Redo use the stock `win.undo` / `win.redo` (Ctrl+Z works), never the D-Bus `Undo`.
7. **Copy/Cut** sets the clipboard to a union of `Gdk.ContentProvider.new_for_bytes('x-special/gnome-copied-files',
   b'cut|copy\n<uris>')` and a `Gdk.FileList`, which is the same as stock.
8. **Paste and New Folder** activate the stock `view.paste` / `view.new-folder` through the window (they act on the
   slot location, which is our target). Flush a pending navigation first. **Never read the clipboard ourselves**:
   `read_async` on stock's own content froze Files in the design spike.
9. **Properties and Open With:**
   - Keep the hidden stock selection model mirroring our selection when the selection lives in the slot location
     (match by `NautilusFileInfo.get_uri()`), then activate `view.properties` / `view.open-with-other-application`.
   - For a single selected folder (which is the slot location), use `view.current-directory-properties` /
     `view.open-current-directory-with-other-application`.
   - Never use `FileManager1.ShowItemProperties`: it leaks an application hold in 51.1.
   - If the mirror isn't ready, the item is insensitive. Menu sensitivity follows the stock actions' enabled state.
10. **Rename** is our own popover on the row, then `RenameURI` (the stock popover can't show from an unmapped view).
11. **Drag and drop:** a `Gtk.DragSource` with a `Gdk.FileList`; a `Gtk.DropTarget` for `Gdk.FileList` on rows (folders)
    and on the column background → `MoveURIs` on the same filesystem, else `CopyURIs`.
12. **Context menu (ours):** Open, Open With…, Open in New Tab, Open in New Window, Cut, Copy, Paste, Rename…, Move to
    Trash, New Folder…, Copy path, Properties.
    - Plus a section from the slot's `extensions-background-menu` (and `templates-menu` under New Document).
    - Lost in Columns: extension items for selected files, Scripts, select-pattern, zoom, sort options, create link,
      rubber-band selection, the floating status bar. Grid/List is one click away.
13. **Keys:** one local shortcut table on our root. App accels (Ctrl+Z/T/W) and slot shortcuts (Ctrl+F, F5,
    Alt+Up, Ctrl+D, Back/Forward) keep working. Ctrl+V, Ctrl+Shift+N and Ctrl+H are re-bound to the stock action
    names; Delete, F2, Ctrl+C/X/A, Enter and Ctrl+I are bound to ours.

### Switcher (design items)
14. In each view-controls holder (`toolbar` and `action_bar`), hide `view_split_button` and insert our `Gtk.Box` just
    before `NautilusViewControls` in its parent `GtkBox`.
    - The box holds an `Adw.ToggleGroup` (Grid, List, Columns: icon toggles with tooltips and accessible names) and a
      `Gtk.MenuButton` "View Options".
    - The MenuButton's `Gtk.PopoverMenu` is built from the same stock `Gio.Menu`, with our own zoom buttons as its
      `zoom-out`/`zoom-in` custom children. In Columns it swaps to a short menu: Show Hidden Files, Show Preview,
      Reset Column Widths.
    - Mirror `NautilusViewControls.visible` and the split button's `sensitive`. Grid/List call
      `slot.files-view-mode` (2/1). The Columns toggle is insensitive on ineligible locations.
    - Guard: holder → `NautilusViewControls` → `AdwSplitButton` → `GtkPopoverMenu` with a mutable `Gio.Menu`, parent
      `GtkBox`, `Adw.ToggleGroup` present. On failure, keep Rev 1's Columns menu item.
    - Unpatch restores the exact child list.
15. **Ctrl+1/2/3:** one window-level shortcut controller in the CAPTURE phase (it beats stock's bubble-phase Ctrl+1/2
    on the slot), so Ctrl+1/2 also leave Columns.
16. Entering Columns no longer forces list mode; the stock mode is kept only so the right toggle shows on leaving.

### Performance (design items)
17. One monitored directory model per column (`directory_model.py`: a `Gio.ListStore` of `Gio.FileInfo` filled by
    `enumerate_children_async` and kept current by its own `Gio.FileMonitor`) at low IO priority, with cheap
    attributes only (name, display-name, type, icon, is-hidden, fast-content-type, can-read).
    - **Not `Gtk.DirectoryList`** (Rev 2b finding, GTK 4.24.1 and upstream main): disposing a monitored list while a
      monitor-triggered `query_info_async` is in flight frees the queued event that the reply then reads
      (`got_new_file_info_cb`, a use-after-free that crashed Files after paste/cut/rename then navigate), and one
      failed monitor query stalls the list forever. Our model uses one cancellable for every call, lets only the
      newest query per name change a row, and drops failed queries.
    - An incremental `SortListModel`/`FilterListModel`: folders first, hidden files following
      `org.gtk.gtk4.Settings.FileChooser` show-hidden like stock.
    - Dropping a column stops its model, which cancels its enumeration, monitor and queries. Inline spinner and
      error states for network folders.

### Keep / delete from Part 10
Keep: `guard.py`, `selectors.py`, `eligible()` and `_BLOCKED_SCHEMES`, `_Ancestor` (it becomes the column class),
`_Preview` whole, `ColumnControls`, the action and settings keys, the crash sentinel, and the per-slot `ColumnSlot`
shell. Delete: the overlay layout, `_Margins`, `_AllocationProbe`, `_list_minimum_width`, `name_text_width`,
`panel_layout`, the floating-bar margin, the `offer_selection` snapshot path, and `check_files_view` /
`check_column_middle`.

### Commits
- **Rev 2a Browse:** items 1–5, 16, 17, keys for navigation, preview column, opening files.
  - Real-Files checks:
    - our child is visible, the stock `vbox` is unmapped and its `can-focus` is false
    - the column count equals the depth, and selecting a folder adds a column while the location follows
    - our child and focus survive navigate and Back, and Back truncates the chain
    - a pathbar jump rebuilds the chain
    - search and Computer show stock, then ours returns
    - disable restores everything
    - 0 CRITICAL
    - light, dark and Large Text 1.5 screenshots
- **Rev 2b Operations:** items 6–13.
  - Real-Files checks:
    - copy in Columns then stock paste copies; cut moves
    - trash then `win.undo` restores
    - rename works
    - the mirror selects the same file in the hidden model
    - Properties gives a non-null `win.get_visible_dialog()`
    - an extension background item appears
    - unit tests for the drop handler
- **Rev 2c Switcher and resize:** items 14, 15, 18 (widths).
  - Real-Files checks:
    - both holders are patched, and each toggle gives the right view
    - the state survives a mode switch and navigation
    - the popover maps
    - disable restores the exact child list
    - a forced guard failure leaves the stock button plus the menu item
- **Need the user at 2560x1600 / 1.667:** physical Ctrl+1/2/3, type-to-select versus stock search, drag and drop,
  the resize handles, and the parented conflict dialogs.

## Column view Rev 3 — double-click option and a Finder-style preview (2026-11-21, user request)

User, after trying Rev 2: "add an option to open folders by double click, keep the current behavior default", and
"look at the preview pane and make it nicer like macOS". macOS is a visual reference only (public knowledge of
Finder's preview column); the clean-room rule above still holds.

### 3a Double-click option
- New key `files-open-folders-double-click` (b, default **false**) and a prefs row in Files, after Column view:
  **Open folders with a double-click** — "A single click only selects folders in Column view and on the Computer
  page". It is always visible (not bound to `files-column-view-enabled`) because it also covers the Computer page.
- **Off (default):** Rev 2 behavior, unchanged.
- **On, Column view:**
  - A single click or Up/Down on a folder only selects it: no new column, and the slot location is the column's
    own folder (as when a file is selected). The chain after that column is truncated, exactly as for a file.
  - A selected folder that isn't opened gets the preview column (the folder preview: icon, name, item count, dates).
  - Double-click, Enter or Right opens it (the existing `_enter_folder` path, which must force the open even
    though the setting is on). Left, Back, pathbar jumps and chain rebuilds from `notify::location` are unchanged:
    a rebuilt chain still shows every folder on the path selected with its column open.
  - Files open on double-click or Enter in both modes, as before.
- **On, Computer page:** pinned-folder and drive cards use `activate-on-single-click = False`, so a double-click
  or Enter opens them; a single click focuses the card (its focus ring shows). Right-click menus unchanged.
- The setting applies live, at the next click; nothing already open is closed.

### 3b Preview column, Finder style
Today's preview is a "Preview" header with a hide button over a 128 px icon (thumbnail only if one is already
cached), centered dim lines (kind, size, "Modified …") and a raw monospace text box. Rev 3 layout, top to bottom,
inside the existing vertical scroller, 16 px side margins:

1. **No "Preview" title row.** The hide button stays as a small flat circular button overlaid at the column's
   top end (`Gtk.Overlay`), tooltip and accessible label "Hide Preview". The Show Preview button for the hidden
   state is unchanged.
2. **Hero preview**, as wide as the content (column width minus margins), at most that width tall, centered:
   - **Thumbnail files** (images, video, PDF, anything the factory can thumbnail): show a cached thumbnail at once,
     preferring `thumbnail::path-xxlarge`, then x-large, then large (all three attrs queried). If none is cached,
     show the themed icon at 128 px and, once the selection has stayed on that one file for **250 ms**, generate one
     with `GnomeDesktop.DesktopThumbnailFactory` (`GnomeDesktop-4.0`, which Nautilus 51.1 links) at `XLARGE`
     (`XXLARGE` when the widget scale factor is > 1): `can_thumbnail` → `generate_thumbnail_async` →
     `save_thumbnail_async`, or `create_failed_thumbnail_async` on failure. The cancellable is the preview token, so
     a selection change cancels it. Respect Nautilus's own `org.gnome.nautilus.preferences`: `show-image-thumbnails`
     (`never` → no generation; `local-only` → native files only) and `thumbnail-limit` (MB; larger files get no
     generation). If the typelib is missing, skip generation silently.
   - The thumbnail is a `Gtk.Picture` (`CONTAIN`, `can-shrink`), with 6 px rounded corners (`overflow: hidden`) and a
     soft GTK CSS shadow (`box-shadow: 0 1px 3px alpha(black, 0.25)`; GTK4 CSS, not St, so this is cheap).
   - **Text files** (the `text` kind): a "page" instead of the raw box. It is a white card with dark text in both
     themes (like a printed page), an 8.5:11 aspect, width = the hero width up to 220 px, 4 px corners and the same
     shadow. Inside it, the head of the file (the existing 64 KB read) in the monospace font at 0.7 em, word-wrapped,
     clipped at the card bottom (no scrollbar, not selectable). Binary content (a NUL) shows the icon instead.
   - **Folders and other files without a thumbnail:** the themed icon at 128 px (no card, no shadow).
   - **Several selected:** a fanned stack of up to 3 of the selected files' icons (96 px), the back two rotated
     −8° and +8° (`Gtk.Fixed` child transforms), offset so the stack stays inside the hero box.
3. **Title block**, centered: the name (`title-4`, wrapped, at most 3 lines, middle-ellipsized past that), then
   one dim `caption` line: "Plain Text Document – 35 bytes"; folders "Folder – 12 items" (the count fills in
   when the enumeration ends, "Folder" until then); several "3 items – 1.2 MB" ("At least …" if incomplete).
4. **Information**, a start-aligned `heading` "Information" with a flat **Show More / Show Less** link button
   at the end, then rows: dim key at the start, value at the end (right-aligned, wraps, selectable), a 1 px
   separator between rows (`Gtk.Separator`), 6 px vertical padding.
   - Always: **Created** (`time::created`, omitted if unavailable), **Modified**, and for images **Dimensions**
     ("4032 × 3024", from `Gly.Loader.new(file).load_async` → `get_width`/`get_height`; `Gly-2`, which Nautilus 51.1
     links; same 250 ms delay and cancellable; image/* only; omitted on failure or if Gly is missing).
   - Show More adds **Kind** (the content-type description), **Size** in exact bytes ("35 bytes" / "1,234,567
     bytes"), and **Where** (the parent folder's parse name, middle-ellipsized, tooltip = full path). The expanded
     state is per window, not saved.
   - Dates: "Today, 12:10 AM", "Yesterday, 3:04 PM", otherwise "Nov 18, 2026 at 3:04 PM". 12 h vs 24 h follows
     `org.gnome.desktop.interface clock-format` (`%-I:%M %p` / `%H:%M`).
   - Several selected: no Information section.
5. **Open button** (single file only, not folders): a pill button centered below the information,
   "Open with <default app name>" (`Gio.AppInfo.get_default_for_type`), or "Open" when there is none; it opens the
   file exactly like double-click (the existing `ColumnSlot.activate` path).

Width: the preview column defaults to `max(column chars, 32)` characters, so it is wider than a file column at the
default 24; dragging its own handle still sets its own width as today. All sizes in logical px/sp; text sizes come
from labels, so Large Text grows the rows. American English strings.

### 3c Extension items for selected files (2026-11-21, user report)
User: "When I right click, none of the Quick Share items show up in [column] view, but in the regular views it's there."
Cause: the Columns context menu (`column_actions.py`) adds only the slot's `extensions-background-menu` (empty-area
items). Stock Files builds the per-selection extension section privately (`get_extension_selection_menu_items` →
`selection-extensions-section` in `nautilus-files-view.c`, Nautilus 51.1 source), so it isn't exposed to us.
- When the right-click target has a selection, the Columns menu gets a **selection extension section**, built the way
  stock builds it: for each `Nautilus.MenuProvider`, `get_file_items(files)`; each `Nautilus.MenuItem` becomes a menu row
  labeled `label`, enabled per `sensitive`, with its `menu` children as a submenu (recursively), and activation calls
  `item.activate()`. The section sits where stock puts `selection-extensions-section` relative to the other sections
  (read the order from Files' `nautilus-files-view-context-menus.ui` resource).
- **Files** are the `Nautilus.FileInfo` objects of the selection: the NautilusFile items from the mirrored stock
  selection when the mirror is ready, otherwise `Nautilus.FileInfo.lookup_for_uri` (or `create_for_uri`), in selection
  order. Providers call `get_file_type()`, `get_uri()` and `get_mime_type()`, so the info must be loaded; a file that
  isn't loaded yet leaves the section out for that popup, and nothing blocks.
- **Providers:** every installed menu provider in this Files is nautilus-python (Andromeda's Quick Share, Stash, Home screen,
  plus GSConnect and Packet); the C `.so` modules are properties-only. Reuse the instances Files created when they can be
  found reliably; otherwise create one instance per provider class, lazily, and cache it for the Files process. The
  provider list is found at popup time (a script installed later shows up after `nautilus -q`, as in stock).
- Our own **Copy path** provider item is skipped, since the menu already has a native Copy path row. Nothing else is
  deduplicated.
- Items are rebuilt on every popup (as stock does), and the items and actions of the previous popup are dropped on close.
  A provider that raises is logged once and skipped; the menu still opens.
- Check: real Files with a test MenuProvider (the harness drops a tiny nautilus-python script whose `get_file_items`
  returns a labeled item, plus a submenu item) shows it in the Columns menu for a selected file, activation reaches the
  provider, the background menu is unchanged, and there are 0 CRITICAL / 0 Gtk-WARNING.

### Rev 3 commits and checks
- **3a** (schema key, prefs row, `columns.py` selection path, `page.py` flow boxes). Real-Files checks with the key on:
  a folder click selects without adding a column and shows the folder preview; Enter and double-click (emit the
  list view's `activate`) add the column; a pathbar jump still rebuilds the selected chain; Computer flow boxes have
  `activate-on-single-click` false and true again after the key goes off. Key off: every Rev 2 check still passes.
- **3b** (`_Preview` only, plus its CSS provider). Real-Files checks: no "Preview" title label; the hide button is in
  an overlay and still hides; the text fixture shows the page card with its text; an image fixture (a PNG written
  by the harness) gets a generated thumbnail `Gtk.Picture` within 5 s and a Dimensions row with its real size;
  Show More adds Kind/Size/Where and Show Less removes them; a multi-selection shows the stack and "N items – …";
  0 CRITICAL. Screenshots light, dark and Large Text 1.5 for a text file, an image, a folder and a multi-selection.
- User check at 1.667: the look against Finder, thumbnail speed while arrowing through a photo folder.

### 3d Reveal the file a stock navigation selects (2026-11-22, user report)
User: in Recents (or Starred, or any view that points at another folder), **Open Item Location** opens the folder
in Columns but nothing is selected, so the file can't be found in a busy folder.
- Nautilus 51.1 (`action_open_item_location` → `nautilus_window_slot_open_location_full` with a selection) loads
  the parent in the hidden stock view and selects the file there in `done_loading`, before it notifies `loading`
  false. Columns rebuilds its chain on the location change and clears the last column (`set_path(None)`), and
  `SelectionMirror` then pushes that empty selection back into the stock model. The same path covers
  `nautilus /path/to/file`, `org.freedesktop.FileManager1.ShowItems` and history Back/Forward.
- On first sync, after a stock location change, or after a stock reload in the same folder, Columns reads the
  stock selection when the view is at that location and done loading, before `ColumnActions.sync()` mirrors
  anything. It also picks up a selection set directly on the settled stock model, as the same-location
  `ShowItems` fast path does in Nautilus 51.1. Acknowledging Columns' own navigation suppresses the stock
  selection from its load. `SelectionMirror` writes never start a reveal.
- Columns keeps only items whose parent is the displayed location. Once the directory finishes loading and
  both the filter and sort finish processing, it scans the last column once, selects the matching names
  together, and updates the preview. Missing or filtered names are dropped. The first match scrolls into
  view, with GTK's focus position following only if the column already holds focus. A user selection change
  or Columns navigation or chain change cancels a pending reveal. A model-only row refresh leaves it pending.
- With double-click opening, a lone revealed folder is highlighted. With single-click opening, it opens as
  the next column only for a stock navigation from a known location outside that folder, such as
  **Open Item Location** on a starred folder. Switching views and same-folder reveals have no previous
  location. Up and Back may select the folder the user came from in stock Files (`determine_new_selection`).
  Columns leaves a lone folder unselected in those cases with single-click opening. Files can be revealed
  on all of these paths.
- Known edge: a ShowItems that arrives while Columns' own navigation is still loading is not revealed.

## Column view Rev 8 — docked preview and Finder column behaviors (2026-11-22, user request)

User, looking at Columns with a file selected: the preview sits right after the last column, so a wide window leaves
dead space to its right ("I'm not a fan of the dead space on the right side"), and "look at how macOS handles the
columns". Current Finder (Mojave and later) docks the Preview pane at the window's end edge behind a draggable
divider; dragging that divider all the way to the end closes it. In Finder, the area past the last column is
blank column background, the columns have no title row, and a sidebar folder becomes the first column. Finder also
has divider right-size commands and (macOS 26.1) "Resize columns to fit filenames". The user chose all four column
changes below. macOS is a visual reference only; the clean-room rule still holds. This **supersedes item 4 of Rev 2**
("the preview is the last column inside the same horizontal scroller") and the preview width rule in 3b.

### 8a Docked preview
1. **Layout.** The stack child named `andromeda-columns` becomes a root container with two children: the existing
   horizontal scroller (columns, hexpand) and the preview dock at the **end** side (the right in LTR, mirrored by GTK in
   RTL). The preview never enters the scroller again; the columns scroll in the space to its start side. Selection,
   keys, type-to-select, focus parking, `ColumnActions` and the stack-visibility checks keep working with the new root.
   The key controller moves to the root so events from the docked preview still reach it (today's preview arrow and
   button handling stays). Tab order: columns, then the preview.
2. **Always docked while shown.** With `files-preview-pane-visible` on and Columns showing, the dock is present
   whatever is selected, so the columns area never changes width when the selection changes:
   - one or more selected files (or a selected folder in double-click mode): today's file/multi-selection preview;
   - no file selection (including a selected folder in single-click mode, which is the deepest column): the deepest
     column's folder, as the folder preview (icon, name, "Folder – N items", dates, no Open button).
   An unreadable deepest folder shows the folder preview's "information is unavailable" form.
3. **Width.** A divider on the dock's start side, with the same 6 px handle and 1 px separator as the column
   dividers. Dragging toward the start widens it; toward the end narrows it. The width is in characters (as the
   columns), clamped to 12–80, default 32, and persisted in a new state key `files-preview-width-chars` (i, default
   32, range 12–80, no prefs row). Alt-drag and the column right-size commands no longer change the preview, and
   `set_widths()` stops touching it. Double-click on the dock's divider fits the selected names (today's
   `_preview_fit_names`). **Drag to close:** when the drag would make it narrower than 12 characters by more than
   half of the 12-character width, the pane hides (`files-preview-pane-visible` false) and the width key keeps the
   width from before the drag.
4. **Narrow windows.** A custom `Gtk.LayoutManager` on the root: its minimum width is the scroller's minimum (the
   dock adds nothing, so the Files window minimum doesn't grow); in allocate the dock gets
   `min(chosen width, root width − one default-width column)`. If that is below the 12-character minimum, the dock
   gets no allocation and `set_child_visible(False)` (as GtkPaned does in allocate), and comes back when the window
   widens. Never queue a resize or change widths from allocate or `notify::width`. The setting is unchanged by this.
5. **Showing it again.** With the pane hidden there is no floating or docked Show Preview button (it would cover the
   last column's rows or leave a strip of dead space). Show Preview stays in the Columns view menu (already there,
   stateful). Remove the strip-appended `show_button` path and `SHOW_PREVIEW_CLASS` if nothing else uses them.
6. **Empty column area.** The scroller area past the last column paints the same background as the columns (in the
   user's dark screenshot it is darker today and reads as a hole); the last column keeps its divider line and nothing
   draws past it. The strip fills at least the viewport width so clicks there reach the same handlers as today's
   empty strip (background menu, drop target if any).
7. **Scrolling.** Remove the reveal of the preview frame (`content_changed` → `_reveal(preview_frame)`). When the dock
   appears, hides or changes width, keep the active column (or the newest column if none) revealed on the next tick,
   with the existing tick-then-idle reveal.

### 8b Finder column structure
8. **No column titles.** Remove each column's title row (`self.title`, its display-name query, `_column_title` if
   unused afterwards, and its tests). The rows start below a 6 px top margin. The Files header path bar already shows
   where you are; the folder's full path stays as the tooltip of the column's empty-folder or loading status label.
   An empty or loading column's fit uses the 12-character minimum.
9. **The first column is the folder you went to.** Columns navigations (clicking or arrowing into a folder in any
   column, Left, Back after a Columns drill-down) reconcile as today. Any other location change (sidebar, path bar,
   typed location, Up, Back/Forward to a folder outside the chain, `nautilus <dir>`, Open Item Location, ShowItems,
   a new window or tab) works like this:
   - the location is already one of the columns → truncate after it (so Back after a drill-down keeps the columns);
   - otherwise → rebuild the chain as one column rooted at the location itself. No more Home or mount-root ancestors
     (`location_chain` loses its Home/mount walk; `reconcile_chain` and its unit tests change with it).
   A navigation is "Columns'" when it is the one `_LocationCoupling` sent and the slot confirmed. Home in the
   sidebar gives a Home column; Downloads gives a Downloads column. Rev 3d's reveal still selects the file on Open
   Item Location/ShowItems in the one rooted column. Known trade-off (accepted): Forward to a folder deeper than the
   chain rebuilds rooted there instead of extending.

### 8c Right-size commands and auto-fit
10. **Alt + double-click** on a column divider right-sizes every column individually (each to its own fit, as a
    plain double-click does for one column). Not persisted.
11. **Divider menu.** Right-click (or long-press) on a column divider opens a small `Gtk.PopoverMenu` at the pointer
    with **Right Size This Column**, **Right Size All Columns Individually** and **Right Size All Columns Equally**.
    Equally gives every column the largest of the columns' individual fits and persists it to
    `files-column-width-chars`, like Alt-drag. The dock's divider has no menu.
12. **Resize columns to fit filenames.** New state key `files-column-auto-fit` (b, default false, no prefs row: it is
    a view option like Show Preview), as a stateful **Resize Columns to Fit Filenames** item in the Columns view menu
    after Show Preview. While on, each column sizes itself to its fit once its folder has finished loading and the
    filter and sort are done, and again (coalesced to one idle) after its model changes, never during a scroll. The
    fit uses the names of the bound rows, as double-click does today ("currently visible" names, as Finder does),
    clamped to 12–48 characters. A manual drag or right-size on a column wins for that column until it shows another
    folder. Turning the option off leaves the current widths. Reset Column Widths resets to the default; with
    auto-fit on it also clears the manual overrides, so the columns fit again (reset means "back to automatic").

### Rev 8 commits and checks
- One commit (`columns.py`, `column_controls.py`, `settings.py`, the schema, tests). Schema: two state keys, no
  prefs rows; `glib-compile-schemas --strict --dry-run schemas/`.
- Unit: `reconcile_chain`/root rule (Columns vs other navigations, in-chain truncate, rebuild rooted at the
  location); the drag-to-close threshold; the dock width cap math; the auto-fit clamp and the manual override.
- Real Files (`tools/files-nested.sh` / `tools/files-computer-test.py`, under the heavy-job flock), text scale 1 and
  1.5, LTR: with one column and a file selected in a 1400 px wide window, the dock's end edge equals the root's end
  edge and the empty area between the last column and the dock has the columns' background; with no selection the
  dock shows the deepest folder; dragging the dock divider past the threshold hides it and the menu item brings it
  back; at a 600 px window the dock gets no allocation and comes back at 1400 px; sidebar Downloads gives exactly
  one column (Downloads); Open Item Location on a starred file gives one column with the file selected; no column
  title labels; the divider menu has the three items and Equally persists the width; auto-fit widens a column of long
  names up to 48 characters. Screenshots light, dark and Large Text 1.5. 0 CRITICAL / 0 Gtk-WARNING.
- User check at 1.667 (after `nautilus -q`): no dead space with a file selected; dragging the divider; sidebar
  folders start the columns; auto-fit on the Downloads folder.

## Column view Rev 9 — columns use the stock view color (2026-11-26, user report)

**Problem.** The Columns view is visibly more tinted than stock list and grid views. Its ancestor columns
(`content` box in each column), the strip behind them and the preview dock carry GTK's `background` class, which
paints `--window-bg-color` (with dynamic color, `surfaceContainer`: #ffecc9 light). Stock Files views paint
`--view-bg-color` (#fff8f2 light, #1b1201 dark).

**Change.** Those three widgets use the `view` class instead of `background`, so the columns, the blank strip
area and the dock paint exactly the color of the stock list/grid view, in light and dark and with or without
Andromeda's dynamic colors. Nothing else changes: the column dividers, row selection and preview page styles stay.

### Rev 9 checks
- `tools/files-embed-check.py`'s blank-column-area check expects the `view` class on the strip and column content.
- Real Files screenshot, light and dark: column, strip and dock pixels equal the stock list view background.

## Computer page Rev 4 — naming, device header, shortcuts, servers, Quick Share (2026-11-21, user request)

User report: the root card read "This computer" under the heading "On this computer", and the Apps page (spec 78) was
only reachable through the drive card's right-click Storage item (which did nothing until the menu fix
`74-computer-menu-fix`). User picks: name the root after the OS, and add all four of a device header, Apps and
Storage tiles, Connect to Server with saved servers, and a Quick Share inbox. Andromeda decisions, no Googlebook
source. Everything stays native libadwaita (Part 5 rules: no custom colors, sizes from text, `card` style).

### 4a Root drive naming
- The section heading **On this computer** becomes **Drives** (`Group.INTERNAL` value; Part 5's group rules keep the
  same membership).
- The `/` card's title is the OS name: `GLib.get_os_info('NAME')` ("Fedora Linux"; later "AndromedaOS"), falling back
  to "System" when os-release has no NAME. Not `PRETTY_NAME`: on this machine it says "Fedora Linux 45 (Budgie)".
- A new dim `caption` line under the title (above the bar) describes the disk: the UDisks2 `Drive.Model` (whitespace
  collapsed, `Drive.Vendor` prefixed when non-empty and not already in the model) behind the root block, then the
  filesystem, then "Encrypted" when the root block's `CryptoBackingDevice` isn't `/`, joined with " · ":
  "EG6 KIOXIA 512GB · Btrfs · Encrypted". Filesystem names: btrfs→Btrfs, ext4/ext3→ext4/ext3, xfs→XFS, f2fs→F2FS,
  bcachefs→bcachefs, zfs→ZFS, anything else as reported. Without UDisks2 (or no drive object) the line is just the
  filesystem. Read once per drive-model refresh, async (`Gio.DBusObjectManagerClient` or one `GetManagedObjects`),
  never on the main thread synchronously; a pure function builds the line and is unit-tested.
- `storage.py`'s fallback name for `/` (`'This computer'`) uses the same OS name, so the Storage dialog title is
  "Fedora Linux".

### 4b Device header and Apps / Storage tiles
- **Device header** (first on the page, above Pinned folders), one activatable `card` row: a 64 px icon from
  `org.freedesktop.hostname1` `IconName` (fallback `computer`), then a `title-2` label and a dim caption.
  - Title: `PrettyHostname` if set; otherwise the hardware model, `HardwareVendor` + `HardwareModel` with company
    suffixes trimmed ("Dell Inc." → "Dell": " Inc.", ", Inc.", " Corporation", " Corp.", " Co., Ltd.", " GmbH",
    " Ltd."), so "Dell XPS 13 DX13260"; otherwise "Computer".
  - Caption: the model (when the title is the hostname) and `NAME VERSION_ID` ("Fedora Linux 45"), joined with " · ".
  - Activating it launches `gnome-about-panel.desktop` through `Gio.DesktopAppInfo` (its Exec is
    `gnome-control-center system about`); hidden activation chevron `go-next-symbolic` at the end.
  - hostname1 is read once per page map with an async `Gio.DBusProxy` (no autostart flags needed; it's
    bus-activatable). The title/caption builder is a pure, unit-tested function.
- **Shortcut tiles** directly under the header, a homogeneous `Gtk.FlowBox` (2–8 per line, the same tile style and
  width as pinned folders, plus a caption):
  - **Apps** (`view-app-grid-symbolic`, caption "Sizes and uninstall"): opens the Storage dialog for `/` with the
    Apps page already pushed; Back returns to the breakdown.
  - **Storage** (`drive-harddisk-symbolic`, caption the root's "391.9 GB free", or "Calculating…" until known): opens
    the Storage dialog for `/`.
  - **Quick Share** (4d).
  - Keyboard and right-click: Enter activates; no context menu.
- `present_storage` gets an `initial_page` argument (`None` or `'apps'`); `app.andromeda-storage` is unchanged.

- **Consistent widths (user report 2026-11-21):** every section is its own `Gtk.FlowBox`, which flows at its
  children's natural width, so sections used to switch column counts at different window widths. All drive-style
  cards (drive groups, Connect to Server, saved servers) share one horizontal `Gtk.SizeGroup`; shortcut and
  pinned tiles share another and the same 2–8 range. A section with fewer cards than columns leaves the line
  partly empty; cards never stretch.

### 4c Connect to Server and saved servers
- The **Network** section is always shown while Computer is on, and ends with a **Connect to Server** card
  (`network-server-symbolic`, caption "SMB, SFTP, WebDAV and more"). Activating it opens Files' own way to connect:
  Files 51.1 has no action for it; its Server address bar (`nautilus-network-address-bar.ui`) shows in the Network
  view, so the card opens `x-network-view:///` through the slot (found in the Nautilus 51.1 source).
- **Saved servers:** the servers Files remembers (`$XDG_CONFIG_HOME/gtk-4.0/servers`, a GBookmarkFile whose `visited`
  time Files updates on each successful connection; names from `$XDG_CONFIG_HOME/gtk-3.0/bookmarks`),
  newest first, at most 6, are shown as Network cards (`folder-remote`, title from the host, or the bookmark name when
  the URI is also a GTK bookmark; caption the scheme in caps, "SMB"/"SFTP", plus "Not connected"). A saved server that
  is already mounted is not repeated: the mounted card wins (compare normalized URIs).
- Activating a saved-server card mounts it with `Gio.File.mount_enclosing_volume` and a `Gtk.MountOperation` parented
  to the window, then opens it, like an unmounted volume (Part 5). Right-click: Connect, Open in New Window.
  Andromeda never writes Files' server store.
- The store is watched with a `Gio.FileMonitor` (no polling); a malformed store shows no saved servers.

### 4d Quick Share inbox
- **Daemon** (`connect/daemon`, Quick Share and LocalSend receive paths): after a transfer that saved files completes,
  append one record per saved file to `$XDG_STATE_HOME/andromeda/quick-share-received.json` (default
  `~/.local/state/andromeda/`): `{"path", "name", "from" (sender device name), "time" (Unix seconds)}`. Keep the newest
  100 records; write atomically (temp file + rename, mode 0600, directory 0700). Text and link transfers aren't recorded.
  Failures to write are logged once and never fail the transfer. Rust unit tests cover append, trim and a corrupt file
  (replaced, not crashed on).
- **Files:** a **Quick Share** shortcut tile (icon `andromeda-quick-share-symbolic` from the extension's `icons/`,
  loaded by path; fallback `send-to-symbolic`). Caption: "N new" for records newer than the last time the inbox was
  opened (new key `files-quick-share-seen`, int64 Unix seconds, state only, no prefs row), otherwise "N files", or
  "Nothing received yet" (tile still shown when Quick Share is set up, hidden when the record file doesn't exist).
- Activating it opens an `Adw.Dialog` "Received with Quick Share": an `Adw.PreferencesGroup` of `Adw.ActionRow`s,
  newest first, each with the file's themed icon, the name and "From Pixel 9 · Today 12:41"
  (`GLib.DateTime.format('%X')` today, otherwise the date); activating a row opens the file
  (`Gtk.FileLauncher`); a flat suffix button (`folder-open-symbolic`, "Show in Files") navigates the slot to its
  folder and closes the dialog. Records whose file no longer exists are hidden. Opening the dialog sets
  `files-quick-share-seen` to now.
- The record file is watched with a `Gio.FileMonitor`; reads are async; at most 100 rows.

### Rev 4 commits and checks
- **4a**, **4b**, **4c**, **4d** in that order, one commit each, after `74-computer-menu-fix` merges (all touch
  `page.py`). 4d's daemon half and Files half can be one commit; the daemon is rebuilt and reinstalled after merge
  (one cargo job at a time, `CARGO_BUILD_JOBS=2`).
- Unit: OS-name/disk-line builder (UDisks fixtures: plain, LUKS, no drive, vendor in model), device header builder
  (pretty hostname set/unset, vendor suffixes, missing everything), saved-server parsing and dedupe, inbox record
  filtering and "N new" counting.
- Real Files (`tools/files-nested.sh`): heading "Drives" and the OS-name root card; header present and activatable
  (launch stubbed); Apps tile opens Storage with the Apps page visible and Back shows the breakdown; Storage tile opens
  Storage; Connect to Server card present with Network otherwise empty; a fixture server store shows its servers and a
  fixture inbox file shows rows, and the dialog's Show in Files navigates. 0 CRITICAL. Screenshots light, dark and
  Large Text 1.5.
- User check at 1.667: the header and tiles against the drive cards, and a real Pixel/iPhone receive showing up.

## Apps page Rev 5 — Finder-style Apps under Computer (2026-11-21, user request)

User request: "put Apps underneath My Computer with a page that lists apps, similar to macOS Finder". Design pass by
fable-solver on the Nautilus 51.1 source (2026-11-21); user picks: the path bar shows only "Apps", and the Computer
page's Apps tile opens this page. Andromeda decisions, no Googlebook source; Finder's public behavior only.

### Location (design facts from Nautilus 51.1)
- A slot only accepts a location that passes its info query (`nautilus-window-slot.c:1925-2024`); otherwise it
  shows "Oops! Something went wrong." and stays put (`1712-1830`). `computer:///apps` doesn't exist in gvfsd-computer
  and a new scheme (`apps:///`) is unsupported; the only non-file view is hard-wired to `x-network-view`
  (`nautilus-window-slot.c:266-292`, `nautilus-scheme.h:11-20`). History records only a different location
  (`2274-2320`), so a sub-state of `computer:///` can't have its own Back entry.
- **Decision:** the Apps page lives at a real, empty, read-only folder `$XDG_DATA_HOME/andromeda/Apps`
  (`~/.local/share/andromeda/Apps`, created at embed start with mode 0555; if creation fails, no Apps row and the
  tile keeps opening Storage › Apps). Files loads it natively: the title is "Apps" (`nautilus-file-utilities.c:55-91`),
  and tabs, back/forward, reopen closed tab and bookmarks work. With the plugin off it's just an empty folder.
- The embed adds a second stack child `andromeda-apps` (created lazily on the first visit), shown when the slot
  location `Gio.File.equal`s the Apps folder and the slot isn't searching, exactly like the Computer child.
- `columns.eligible()` must exclude the Apps folder (Apps wins over Column view).

### Sidebar
- A second row "Apps" (`view-app-grid-symbolic`) in Andromeda's own top-bar list directly under Computer
  (`embed.py` `_add_sidebar`); never touch the stock list box. Activation opens the Apps folder in the slot;
  `_reconcile` selects whichever of our rows matches the location.
- Hide/show: a **Show Apps** check item in the Computer row's menu, stored as the fixed token `apps:///` in
  `files-sidebar-hidden` (no schema change; `sidebar.py` `TOGGLE_URIS` gains the case).

### Page
- `Gtk.ScrolledWindow` > `Gtk.GridView` over `Gio.ListStore` → `Gtk.FilterListModel` → `Gtk.SingleSelection`
  (virtualized; keyboard navigation and RTL for free). Each cell: a 64 px `Gtk.Image` (app gicon) over a centered,
  2-line, middle-ellipsized name sized by `width-chars`, so Large Text grows cells. `card`-free, like Finder's grid;
  hover/selection from the stock grid styling.
- Apps: the same list as Storage › Apps (`apps._installed_apps()`: `Gio.AppInfo.get_all()` + `should_show()`,
  honoring the `ANDROMEDA_FILES_FAKE_APPS` fixture), sorted by case-folded name. When two shown names collide (an RPM
  and a Flatpak), both get a dim caption with their source ("Flatpak", "System").
- Activation follows Files' click policy (`org.gnome.nautilus.preferences click-policy`: double by default; Enter
  always). Launch with `launch_uris_async` like `apps.py`'s open path, with an injectable launcher for tests; a
  failure shows an `Adw.Toast` "Couldn't open <name>".
- Filter: a `Gtk.SearchBar` with a `Gtk.SearchEntry` ("Filter apps"), the page as its key-capture widget, plus
  Ctrl+F on the page. Typing filters by name (case-folded, substring) and never opens Files' global search; the
  toolbar's Search Everywhere button stays stock (its results show the stock view; Escape returns to Apps).
- Escape with the filter open closes it and returns focus to the grid, also when focus is in the grid or the
  empty page (a bubble-phase controller catches the Escape nothing inside handled). The "No apps match" page sits in a
  focusable `Adw.Bin` (`Adw.StatusPage` itself can't take focus), so typing still reaches the filter with zero matches.
- Tests: headless Mutter's RemoteDesktop keyboard appears lazily on the first key press, so the real-Files check primes
  it with Shift until a probe on the window sees a key, and never stops the session (Mutter 51.1 crashes on the next
  popup after its only keyboard is removed).
- Context menu (right-click, Menu, Shift+F10), through the same deferred-teardown popover code as Computer cards:
  **Open**; **Uninstall…** only when `AppsProxy` reports the app removable (the Shell's spec 78 confirmation dialog;
  never a Files-side removal); **Storage…** (opens Storage with the Apps page pushed). No drag-out and no "Add to
  desktop/shelf" in Rev 5 (the Shell only exports `Desktop.AddPlaces`).
- Refresh: `Gio.AppInfoMonitor` `changed` and the proxy's `Uninstalled`, coalesced in one idle, only while mapped.
- Empty state: `Adw.StatusPage` "No apps match" when the filter hides everything.

### Path bar (user pick: only "Apps")
- Files' path bar builds plain crumbs up to Home for any other folder (`nautilus-pathbar.c:1034-1097`), which would
  read "Home › .local › share › andromeda › Apps". While a slot shows the Apps folder, hide every crumb but the last
  (set `visible` on the stock crumb buttons) and restore them when the location changes or the feature turns off.
  Reapply on the path bar's own rebuilds (same reapply pattern and guard as the sidebar row customizations); if
  the path bar's structure isn't what's expected, leave it stock (log once). Ctrl+L still shows the real path.
- **Crumb icons (user report 2026-11-21):** stock Files gives the `computer:///` crumb no icon (`COMPUTER_BUTTON` falls
  through to `NULL` in `nautilus-pathbar.c` `get_gicon`, ~line 917), while Home, Trash, Network etc. get a symbolic
  icon. While the slot shows Computer, set that crumb's image to the Computer sidebar row's icon and make it
  visible; the Apps crumb gets `view-app-grid-symbolic`. Same reapply/restore and guard as above.
- **Laptop glyph:** on a laptop chassis (hostname1 `Chassis` laptop/convertible/tablet/handset, the 4b/icons rule),
  the Computer sidebar row and its crumb use `icons/andromeda-laptop-symbolic.svg` instead of `computer-symbolic`.

### Computer page Apps tile
- When embedded, the tile navigates to the Apps folder; caption "Installed apps". In the standalone `Adw.Window`
  (no embed) it keeps opening Storage › Apps. App sizes stay in Storage (Storage tile, and the page's Storage… item).

### Rev 5 commits and checks
- Heavy-job rule: every `tools/files-nested.sh` run goes under `flock /run/user/1000/andromeda-heavy.lock`.
  That path is probe slot 1. Targeted lanes can also use the `.2` slot with at least 8 GiB available,
  and sweeps hold both slots for each probe.
- **5a** `apps_page.py` widget (model, sort, filter, collision captions, activation, toast) in the standalone harness.
  Unit tests (sort, collisions, filter); headless screenshot.
- **5b** Embed: folder creation, stack child, sidebar row, Show Apps toggle, Columns exclusion, tile switch. Real Files:
  the row sits under Computer; a click gives the Apps folder, visible child `andromeda-apps`, window title "Apps";
  back/forward, new tab, close and reopen tab; typing filters with Files' search not visible; Search Everywhere shows
  the stock view and Escape returns; Columns doesn't claim the folder; key off removes the row and child and restores
  the stock tree; the tile opens the page. 0 CRITICAL; screenshots light, dark, Large Text 1.5.
- **5c** Context menu, Uninstall through `AppsProxy` (fake backend only in tests), Storage…, live refresh.
- **5d** Path bar: only "Apps" on the Apps page, crumb icons for Computer and Apps, laptop glyph on the Computer row and
  crumb (guarded); checks that crumbs and icons come back on leaving and when the key goes off.
- Unverified until 5b runs: Ctrl+F on the page beating the slot's MANAGED shortcut (GTK phase order and the Columns
  precedent at `columns.py:1402` say yes); icon bind cost with ~300 apps; the look at 1.667.
### 5e List view (2026-11-21, user report: "Apps doesn't respect icons vs list view")
- The Apps page follows the slot's Files view mode (`slot.files-view-mode`, the toolbar's grid/list switcher, Ctrl+1/
  Ctrl+2): **grid** shows the 5a grid; **list** shows a list like Files' own list view and Finder's Applications list.
  Column view never claims the Apps folder (5b), so if Column view is the active mode the page shows the list.
  Switching modes while on Apps swaps the page in place (filter text, selection and focus kept); the page never
  changes the user's view mode itself.
- **List:** a `Gtk.ColumnView` over the same filtered model (one model, two views), `rich-list`-free, Files' list
  density: columns **Name** (24 px app icon + name, expands), **Kind** ("Flatpak app" / "System app"), **Size**
  (filled asynchronously from `app_sizes.py`, "—" until known, cached for the page's life; never blocks; sizes for
  hidden or filtered-out apps aren't computed first). Name and Size are sortable by clicking their headers (Name
  ascending by default); the sort persists while the page lives. Row activation follows Files' click policy like the
  grid; Enter always opens.
- Everything else is shared with the grid: type-to-filter and Escape, the empty "No apps match" page, the context menu
  (right-click, Menu, Shift+F10) with the same items and deferred teardown, live refresh, and focus restore after tab
  switches (focus goes to the list in list mode).
- Large Text and scale: row heights and column widths from text; Size column right-aligned; no fixed px for text.
### 5f Read-only Apps folder, custom app name and icon (2026-11-21, user request)
User: "Make it read only so people can't modify the app folder. But if they change the app icon, it should change the
app icon in the launcher and shelf. Same with name."

**Read-only.** The Apps folder stays empty and 0555 (5b). While the Apps page shows, nothing can add to it: Files'
own New Folder / New Document / Paste / Rename / Move to Trash actions are disabled or inert there (Files already
greys out writes for a non-writable folder; prove it, and make the page swallow Ctrl+V, Ctrl+Shift+N, Delete and drops
so no "permission denied" dialog appears). Apps themselves are never moved, copied or deleted from this page (Uninstall
goes through the Shell, 5c).

**Custom name and icon (Finder's Get Info, Andromeda decision).** The Apps page context menu gains **Rename…** (also F2)
and **Change Icon…**, plus **Reset Name and Icon** when the app is customized. Changes apply everywhere the system uses
the app's desktop entry: the Andromeda launcher (app drawer), the shelf/taskbar, desktop icons, search and the Apps page.
- **Mechanism:** a per-user desktop entry override with the same desktop id in `$XDG_DATA_HOME/applications/` (it wins
  over the system and Flatpak copies in XDG data dir order). Created by copying the app's current desktop file
  (`Gio.DesktopAppInfo.get_filename()`), then setting `Name=` (and removing every `Name[locale]=` so the custom name
  shows in all locales) and/or `Icon=` (absolute path of the copied image), and adding `X-Andromeda-Custom=true` and
  `X-Andromeda-Source=<original path>`. If a user-level file with that id already exists and isn't ours, edit only its
  Name/Icon lines in place and keep the originals in `X-Andromeda-Original-Name` / `X-Andromeda-Original-Icon` so Reset
  can restore them. Writes are atomic (temp file + rename, mode 0644). Never touch files outside `$XDG_DATA_HOME`.
- **Resync:** if the source desktop file is newer than our override (an app update), regenerate the override from the
  new source keeping the custom name/icon (done when the Apps page loads its list).
- **Rename…:** an `Adw.AlertDialog` with an entry prefilled with the current name; trimmed, non-empty, at most 64
  characters; Enter saves. Renaming to the original name removes the Name customization.
- **Change Icon…:** `Gtk.FileDialog` filtered to PNG, SVG, JPEG and WebP; reject files over 10 MB or that fail to
  load (checked off the main thread); copy to `$XDG_DATA_HOME/andromeda/app-icons/<desktop-id-stem>-<short hash>.<ext>`
  (a new name per change so icon caches can't show the old one); delete our previous image for that app.
- **Reset Name and Icon:** removes our override file (or restores the originals in the user's own file) and our image.
- After any change the Apps page refreshes through `Gio.AppInfoMonitor`; the Shell refreshes through
  `Shell.AppSystem` `installed-changed`.

**Shell side.** The app drawer, shelf/taskbar (including pinned and running apps), desktop app icons, search results and
any other Andromeda surface showing app names/icons must show the override's name and icon after `installed-changed`
without a restart, including Andromeda's own icon styling (adaptive backgrounds/themed treatment must accept a file
icon). Pinned/favorite ids are unchanged (same desktop id).

**Tests:** never edit real desktop files: unit tests use temp dirs; the nested Files runner and the probe use a private
HOME. Files: rename + change icon + reset round-trip on a fixture app (override file contents, image copy, cleanup),
read-only actions disabled at Apps, no permission dialog on Ctrl+V/drops. Shell (targeted probe): writing an override
in the probe's HOME updates the drawer and shelf label and icon for that app; removing it restores them.

### 5g One shared app menu (2026-11-22, user request)
User: "there's a disconnect between the right-click context menu in the app drawer and the right-click in the apps
folder." User picks: one shared menu, native look per app (GTK popover in Files, the Shell card menu in the drawer).

**Shared order** (same labels in both; hidden rows don't leave gaps; separators between groups; the Files popover
shows text only, no icons, user 2026-11-21):
1. **Open** (Files; the drawer opens on click so it shows no Open) · **New Window** (both, only while the app is
   running) · **Shortcuts ›** (the desktop file's actions, both)
2. **Add to Taskbar / Remove from Taskbar** · **Rename…** · **Change Icon…** · **Reset Name and Icon** (only when the
   app has a 5f override)
3. **App info** · **Storage…** (Files only: the Storage dialog's Apps page) · **Uninstall…** (only when removable)
4. **Close** (only while running)

**One implementation per action:**
- Window/taskbar/app-info actions belong to the Shell. Extend the Shell's `org.gnome.Shell.Extensions.Andromeda.Apps`
  interface (`features/appUninstall.js`, client `nautilus/files_computer/apps_proxy.py`) with:
  `GetAppState(s app_id) → (b running, b favorite, b customized, b removable, b new_window, b details, b can_favorite)`,
  `NewWindow(s app_id)`,
  `CloseApp(s app_id)`, `ShowDetails(s app_id)` (the same "App info" the drawer opens), `SetFavorite(s app_id, b on)`,
  and a signal `AppStateChanged(s app_id)` on running/favorite/customized changes. Each checks the id is a real installed
  app; `CloseApp` uses the same close path as the drawer's Close. Callers are the session bus only (same policy as
  `Uninstall`).
- *(Superseded 2026-12-17 by spec 36 Rev 13: the drawer no longer has these three rows.)* Customization belongs to Files (5f). The drawer's **Rename…**, **Change Icon…** and **Reset Name and Icon** activate a
  new Files app action `app.andromeda-app-customize(ss)` (app id, `rename` | `icon` | `reset`) over `org.gtk.Actions`
  on `org.gnome.Nautilus` (as the low-space notification already does for `app.andromeda-storage`). Files then opens (or
  focuses) a window on the Apps page with that app selected and shows the same dialog as its own menu; `reset` needs no
  window. The drawer shows **Reset** from the override marker it already reads (lib/appIconOverrides.js).
- Shortcuts: both read `Gio.DesktopAppInfo.list_actions()` and launch with `launch_action` (Files) / the stock action
  path (Shell).
**Behavior when the Shell interface is missing** (Files without the extension): Files shows Open, Shortcuts, Rename…,
Change Icon…, Reset, Storage…; the Shell-owned rows are hidden.
**Review follow-up (2026-11-22):** keep stock AppMenu's visibility rules the rewrite dropped.
- **Add to home screen** (spec 31) stays in the drawer and shelf menus, group 2 right after Add/Remove from Taskbar;
  drawer surface only (Files doesn't own the desktop).
- **App info** shows only when `org.gnome.Software.desktop` is installed; `ShowDetails` errors otherwise.
- **New Window** shows only while running and when the app can open one (a `new-window` desktop action or
  `can_open_new_window()`); the `new-window` action then isn't repeated under Shortcuts. `NewWindow` errors otherwise.
- `GetAppState(s)` returns `(bbbbbbb)` with running, favorite, customized, removable, new_window, details, can_favorite.
  Files uses `new_window`, `details` and `can_favorite` for those rows. The Shell and Files hide the taskbar toggle
  when favorites are locked or the app is ineligible, and `SetFavorite` returns an error.
- Files keeps its places and Trash section above the shared rows on the shelf and in the drawer (spec 31 Rev 23).
- Shell Rename and Change Icon require Computer in Files and send GTK an activation token. Reset works without a window.
- A cold Files menu (no cached state) opens at once with the local rows; Files prefetches state on hover/focus.
**Tests:** a shared table of labels/order checked by both a JS unit test (drawer menu) and a Python unit test (Files
menu) from one fixture file `tools/fixtures/app-menu-order.json`; Shell D-Bus methods with fakes; real-Files steps for
the new Files items (fake Apps service); a targeted probe opening the drawer menu and checking the order and that
Rename… activates the Files action (stub the Files bus name in the probe's private session).

## About This Computer Rev 6 (2026-11-21, user request)

User request: clicking the Computer page's device header "should pop up a popup detail just like macOS when you click
About This Mac. Should have the hardware specs, details, Fedora/OS version, etc." Andromeda decisions; macOS's public
look only. Replaces 4b's "header opens Settings › About" (that moves to a **More Info…** button).

### Dialog
- Activating the device header (click, Enter) opens an `Adw.Dialog` titled "About This Computer" over the window
  (content width ~440 sp, height from content, scrolls if it must). Native libadwaita, follows light/dark and accent.
- **Top:** the device icon at 128 px (the 4b/icons chassis rule: `andromeda-laptop.svg` on a laptop, otherwise the
  themed computer icon), the title (same builder as the header: PrettyHostname, else trimmed vendor + model) in
  `title-1`, and the OS line ("Fedora Linux 45": `NAME VERSION_ID`) dim below it. All centered.
- **Hardware** group (`Adw.PreferencesGroup`, `Adw.ActionRow`s with the `property` style class, subtitles
  selectable), each row hidden when its value is unknown:
  - **Model** — trimmed vendor + `HardwareModel` ("Dell XPS 13 DX13260"); shown when the title is the hostname.
  - **Processor** — `/proc/cpuinfo` first `model name`, with "(R)"→"®", "(TM)"→"™", "CPU"/"@ x GHz" tails and
    repeated spaces removed, plus " × N" logical CPUs (`os.cpu_count()`): "Intel® Core™ 5 320 × 6".
  - **Memory** — `MemTotal` from `/proc/meminfo` rounded **up** to whole GiB, shown as "16 GB" (what the user bought,
    not 15.2).
  - **Graphics** — names from `net.hadess.SwitcherooControl` `GPUs` (default GPU first), each with the vendor
    suffix trimmed like the model ("Intel Corporation Wildcat Lake [Intel Graphics]" → "Intel Graphics (Wildcat
    Lake)": when a `[…]` marketing name exists, show it with the codename in parentheses). Without switcheroo: the
    DRM card's PCI ids looked up in `/usr/share/hwdata/pci.ids`; without that, hidden.
  - **Display** — the built-in panel (connector `eDP-*`/`LVDS-*`, else the primary monitor): diagonal from the
    `Gdk.Monitor` physical mm rounded to 0.1 inch and its native pixels (logical geometry × `get_scale()`, rounded):
    "13.4-inch · 2560 × 1600". Hidden when the physical size is 0.
  - **Storage** shows the total size of the root filesystem (`GLib.format_size`), its filesystem name, and
    "Encrypted" when the root disk is encrypted. For example, "509.3 GB · Btrfs · Encrypted". The Storage tile
    shows free space.
  - **Disk** shows the root drive model with the vendor prefix from 4a when needed, for example
    "EG6 KIOXIA 512GB". Hidden when the model is unknown.
  - **Firmware** — `FirmwareVersion` and the month of `FirmwareDate` (µs since epoch): "1.6.0 (July 2026)".
- **Software** group: **Operating System** "Fedora Linux 45" (never the PRETTY_NAME spin label); **GNOME** the
  Shell's `org.gnome.Shell` `ShellVersion` ("51.1"); **Kernel** `KernelRelease` (or `os.uname().release`);
  **Windowing** "Wayland"/"X11" from the GDK display type; **Andromeda** the extension's `metadata.json`
  `version-name` (or `version`).
- **Buttons** (bottom, centered, `pill`): **Copy Details** copies a plain-text summary (one "Label: value" line per
  shown row, the title first) to the clipboard and shows an `Adw.Toast` "Copied"; **More Info…** opens
  `gnome-about-panel.desktop` (falls back to `org.gnome.Settings.desktop`) and closes the dialog.
- **Data:** all D-Bus reads async (`Gio.DBusProxy` with cached properties: hostname1, SwitcherooControl,
  org.gnome.Shell); file reads async (`load_contents_async`); rows fill in as values arrive; closing cancels. Pure
  parsers (cpuinfo cleanup, memory rounding, GPU name, display diagonal, firmware month, copy text) are
  unit-tested. No root, no `dmidecode`, no serial number.
- Large Text and scale: sizes from text; no fixed widths for text.

### Rev 6 checks
- Unit tests for every pure parser (this machine's values as fixtures, plus missing/odd inputs).
- Real Files (`tools/files-nested.sh`, under `flock /run/user/1000/andromeda-heavy.lock`): activating the header opens
  the dialog (stubbed hostname1 as in 4b); rows present for the stubbed values and hidden for missing ones; Copy
  Details puts the expected text on the clipboard; More Info… requests the About desktop id (stubbed launch) and
  closes. Screenshots light, dark, Large Text 1.5.

## Item menu Rev 7 — a shorter right-click menu that always fits (2026-11-21, user report)
User: "the huge context menu for the file manager when right-clicking on items. Because it's so long, sometimes the
menu doesn't load properly." fable-solver made the design calls on 2026-11-21. The user was away, so its calls stand.
Deviation D below is the manager's.

**Cause (from the GTK 4.24.1 and Nautilus 51.1 source; not yet seen live).** Nautilus pops the item and background
menus at the default BOTTOM position with `halign START`. For a top or bottom popover GTK asks the compositor for
`FLIP_Y | SLIDE_X`, plus `RESIZE_Y` because `GtkPopoverMenu` scrolls (`gtkpopover.c` ~596/621/683). Without
`SLIDE_Y`, a menu taller than the space both below and above the click gets shrunk into its own scroller. One folder
gives about 24 rows (~800 logical px) against a ~860 px work area at 1.667. A click in the lower part of the window
therefore shows only 4-6 rows, and the overlay scrollbar stays hidden until hovered. The synchronous providers are
cheap: no I/O, and the GC provider scan is cached.

### 7a Placement: open beside the pointer and slide up
- Every item and background menu Andromeda can reach opens with `position = RIGHT`, `valign = START` and
  `has_arrow = false`. The menu's top-left corner sits at the pointer, and GTK asks for `FLIP_X | SLIDE_Y`, so a tall
  menu slides up to fit instead of shrinking. GTK's scroller stays only as the last resort, for a menu taller than the
  whole work area.
- **Columns menu** (`column_actions.py` `_popup`): set these before `popup()`. This is our own popover, so it needs
  no guard.
- **Stock views** (grid and list, item and background menus): Nautilus builds a new popover for every popup and
  parents it to the files view before `set_menu_model` and `popup` (`nautilus-files-view.c` ~8184-8274). Find a hook
  that runs before the popover's first map. The candidate is `observe_children()` on the view, then
  `notify::menu-model` on the new `GtkPopoverMenu`. An idle runs too late, because the popover is already presented.
  Set the three properties there. The hook runs only while `loader.active` and the embed guard passes
  (`guard.py`, `ALLOWED_MAJORS`). It connects per window and view through the existing embed signal handling and
  disconnects when the loader goes inactive, which restores stock placement. Anything unexpected (no hook fires, the
  child isn't a `GtkPopoverMenu`) leaves the stock popover untouched and logs once.
- If no reliable pre-map hook exists, ship 7a for Columns only, record why under "Still unverified", and skip 7c's
  stock part.
- No new settings key: the feature is always on (see "Simpler preferences").

### 7b Stash: one row by state
- `nautilus/andromeda-stash.py` shows **one** row instead of always both. It shows "Unpin from Stash" when every
  selected local URI is already in the `tote-pinned` key, and "Pin to Stash" otherwise, which covers a mixed
  selection. Activating it calls `Unpin` or `Pin` on the bus as today.
- The key is read from the extension's schema directory, the way `files_computer/settings.py` loads it, with the
  same extension-directory search as `andromeda-files-computer.py`. No D-Bus call is made per popup. If the schema
  or key can't be loaded, the provider falls back to today's two rows.
- **D (deviation from Fable's "one provider for all our items"):** Stash, Quick Share, Add to home screen and Files
  Computer stay separate provider files. Each one is installed and removed by its own rule (the Stash opt-in,
  `syncQuickShare`, `syncDesktop` and the Files Computer loader), and merging them would rewrite the install,
  uninstall and setup paths. There's no "Add to" submenu and no fixed cross-provider order. After 7b the most our
  items add is 5 rows (Copy path, Pin to Computer, Stash, Add to home screen, Quick Share).

### 7c Group the rarely used stock rows (separate commit, after 7a passes)
- In the same pre-map hook, edit the popover's `Gio.MenuModel` before first show. Match rows by **action name**,
  never by translated label:
  - **Open in ▸** holds `view.open-item-new-tab`, `view.open-item-new-window` and `view.console`. It replaces those
    rows where the first of them was.
  - **More ▸** sits as its own section just above Properties and holds `view.move-to`, `view.copy-to`,
    `view.star`/`view.unstar`, `view.send-email`, `view.create-link-in-place` and `view.set-as-wallpaper`.
- Top level keeps Open, Open With…, Cut, Copy, Paste Into Folder, Rename…, Compress…, Move to Trash, the
  context-only rows (archive, drive, trash, recent, network), the extension section, More and Properties.
- A submenu whose enabled rows number zero is left out, and one with a single enabled row stays flat. Enabled state
  comes from the view's action group for that popup.
- If Nautilus hands a model it reuses between popups, rewrite a copy and set it on the popover, with a re-entry guard
  for `notify::menu-model`. A missing action or an unexpected shape leaves the stock model untouched for that popup
  and logs once.
- **Columns menu matches:** Open, Open With…, Open in ▸ (New Tab, New Window) | Cut, Copy, Paste | Rename…,
  Move to Trash | selection extension section | More ▸ (New Folder…, New Document ▸, Copy path) | Properties.
- Target: one file shows at most 14 rows and one folder at most 16, including our items.

### Rev 7 checks
- Unit (no display needed): the 7c model rewrite as a pure function over a `Gio.Menu` fixture that copies the
  Nautilus 51.1 `selection-menu` actions and sections. Cover the moves, a single-row submenu staying flat, the empty
  submenu dropped, the untouched result on a missing action, and idempotence. 7b: the label by pin state, the mixed
  selection, and the missing-schema fallback, in the style of `tools/nautilus-menu-test.py`.
- Real Files (`tools/files-nested.sh`, under `flock /run/user/1000/andromeda-heavy.lock`), at text scale 1 and 1.5:
  - Open the item menu for a file in the bottom rows of a long list view, in the Columns view, and once in grid
    view. Each popover has the RIGHT position with no arrow. Its top is above the click and its height is at least
    its natural height, so nothing scrolls.
  - With the loader inactive, the stock position and model come back.
  - After 7c, the menu holds the expected rows. 0 CRITICAL / 0 Gtk-WARNING.
- User check at 1.667: right-click near the bottom of a maximized window shows the whole menu. Releasing the right
  button over the slid menu activates nothing.

## Computer page Rev 10 — a click on a drive card opens it (2026-11-28, user request)

User: "single clicking the drive should open it rather than showing properties. Properties should be launched via
right-click context menu."
- The usage bar on a drive card is a plain `Gtk.LevelBar` (6 px top and bottom margin, as the old button padding), not a
  button. A click anywhere on the card, the bar included, activates the card and opens the drive (or mounts it), and
  follows `files-open-folders-double-click` like the rest of the card.
- **Storage** stays on the card's context menu (right-click, long-press, Menu/Shift+F10) and in `app.andromeda-storage`;
  the Storage shortcut tile under the device header is unchanged.
- Check: clicking a mounted drive's bar navigates to the drive; right-click → Storage opens the dialog.

## Column view Rev 11 — closing a search brings the columns back (2026-11-28, user request)

User asked how macOS Finder combines search with its hierarchical views, then approved this change. Finder shows search
results flat and, when the search is cleared, returns to exactly the columns and selection it had. Columns already hands
search to the stock view (`eligible()` is false while `search-visible`), which stays. But `ColumnSlot._suspend()` clears
the chain (`_set_chain(0, ())`), so after Esc the Rev 8 rule rebuilds one column rooted at the folder: Home › Documents
› Projects with a file selected comes back as a lone Projects column with nothing selected.

**Nautilus 51.1 facts** (`src/nautilus-window-slot.c` `hide_query_editor`, `nautilus-files-view.c`
`set_search_query`): Esc, the search button or Ctrl+F again set `search-visible` false. If a query was running, the view
loads `location_before_search` (the folder search started in), the slot location goes back to it, and the selected
search results are set as the stock selection, so a result in that folder stays selected. With no query typed, the
location never changed. Search Everywhere (`search-global`) clears the query's location but closes the same way.

### Behavior
1. **Save on open.** When a tab's Columns view is suspended because `search-visible` turned true (not for Computer,
   Apps, Trash root, Recent, Starred, Network or other ineligible locations), the `ColumnSlot` saves a snapshot before
   clearing the chain: the column directories (the chain path), the index of the active column, the selected names in
   the last column, and the horizontal scroll offset. The suspend itself and its teardown stay as they are.
2. **Restore on close.** When search closes and the first settled location Columns observes (the confirmed location
   in `_sync_page`, once the slot is no longer loading, so a navigation still in flight decides) equals the snapshot's
   deepest directory, rebuild the saved chain instead of the one-column rule. The
   active column is the saved index when it still exists, otherwise the last column. Focus goes to the active column as
   after any navigation.
3. **Selection.** Nautilus's own restored selection wins: if the stock view at that location reports a non-empty
   selection once loaded (the Rev 3d path, `stock_selection`), reveal that in the last column. Otherwise reveal the
   snapshot's names through the same `_Column.reveal` path. Names that no longer exist are dropped, as in 3d. With
   single-click opening, a lone restored folder in the last column opens as the next column (Finder shows a selected
   folder's contents; a highlighted-but-unopened folder would ignore a second click). With double-click opening it is
   highlighted. The dock previews the restored selection even when focus goes back to an earlier active column.
4. **Scroll.** Restore the saved horizontal offset after the columns are allocated (existing tick-then-idle reveal
   timing), clamped to the new range; then keep the active column revealed. If the tab is hidden before that runs, the
   offset stays pending until the page maps again. Never set it from allocate or `notify::width`.
5. **Discard.** Any other outcome drops the snapshot and uses the Rev 8 rules unchanged: the location after search is
   not the saved deepest folder (sidebar or path bar click while searching, **Open Item Location** on a result in
   another folder, Back/Forward, a typed location, an ineligible page such as Computer; only the transient
   `x-nautilus-search://` location keeps it), Columns turned off, the Column view preference off, the tab closed or
   `stop()`. A snapshot is used once. Directories that became unreadable or were deleted while searching take the
   existing unreadable/missing handling of a normal chain rebuild.
6. Unchanged: search still shows the stock view and stock results; typing still type-selects; Ctrl+F opens search.
7. Known edges (accepted after the second review, 2026-11-28): reopening search while the restored folder is still
   loading saves an empty selection; with Resize Columns to Fit Filenames on, a later auto-fit can push the active
   column past the viewport (as after any navigation); during that load the view switcher already shows the Columns
   options.

### Rev 11 commit and checks
- One commit: `nautilus/files_computer/columns.py` and tests. No schema or prefs change.
- Unit (`tools/files-computer-test.py`): a snapshot is taken only for a search suspend; restore when the location is the
  saved deepest folder (chain, active index, names); stock selection wins over saved names; discard on a different
  location, on stop, and after one use; the scroll offset clamp.
- Real Files (`FILES_CHECK_COLUMNS_ONLY=1 tools/files-nested.sh`, run by the manager): drill three folders deep, select
  a file, Ctrl+F, type a query that matches it, Esc → the same three columns, the file selected, the preview showing it;
  the same with no query typed; Search Everywhere then close → same; search, then click a sidebar folder → one column
  rooted there. 0 CRITICAL / 0 Gtk-WARNING.
- User check at 1.667 after `nautilus -q`.

## Column view Rev 12 — Back and Forward bring the columns back (2026-12-01, user report, Beta 4.1.1)

User report: "If I click on Recents or any of the sidebar buttons, and then go Back either by the back arrow or my
mouse, the tree view loses track of the columns history." Cause: leaving for an ineligible page (Recent, Starred,
Computer, Network, Trash root, Apps) suspends Columns and `_suspend()` clears the chain; leaving for another folder
(sidebar, path bar) rebuilds a lone column (Rev 8 rule 9). Coming back with Back/Forward then also follows rule 9: the
location is not in the (empty or different) chain, so it becomes one column. Only search (Rev 11) keeps a copy.
Finder: Back and Forward return to the exact column state of that history step.

Nautilus 51.1 does not expose its history to plugins (`slot.back`, `slot.forward`, `slot.back-n` are actions; the
mouse back/forward buttons call the slot directly), so Columns keeps its own mirror of the tab's history.

### Behavior
1. **History mirror.** Each `ColumnSlot` keeps a `back` list and a `forward` list of entries
   `(location: Gio.File, snapshot: _SearchSnapshot | None)`, newest last, each capped at 50 entries (drop the oldest),
   plus the current entry. Rename `_SearchSnapshot` to `_ColumnSnapshot` (same fields: path, active_index, names,
   offset). It is fed from `_observe_location` on every slot location change, also while suspended (the
   `notify::location` handler stays connected after `_suspend()`), for any location, eligible or not.
   `x-nautilus-search://` locations and a location equal to the current entry are ignored (no entry, no change).
2. **Snapshot when leaving.** When a location change that is *not* Columns' own (`navigation.observe()` returned
   False) leaves the current entry while Columns shows a chain (page exists, `self.columns` non-empty), store a
   snapshot of the chain on the current entry before anything is cleared: the column directories, the active column
   index (last column if `self.active` is not a column), the selected names in the last column, and the horizontal
   scroll offset, exactly as Rev 11 builds it. The search suspend (Rev 11 save) also stores the same snapshot on the
   current entry. An own navigation (clicking or arrowing into a folder) leaves the entry with no snapshot: Back to it
   is handled by the existing truncate rule.
3. **Classify the new location L** (not own): search `back` newest-first for an entry equal to L (`Gio.File.equal`).
   Found at index i → **Back**: move the current entry and `back[i+1:]` onto `forward` (so the nearest one is
   `forward[-1]`), set `back = back[:i]`, the found entry becomes current. Else search `forward` newest-first → **Forward**:
   the mirror move in the other direction. Else → **new**: push the current entry onto `back`, clear `forward`, the new
   entry (no snapshot) becomes current. An own navigation is always **new**. The first location a slot observes only
   sets the current entry.
4. **Restore.** In `_sync_page` when `needs_location` is handled and the confirmed location is eligible: Rev 11's search
   snapshot keeps priority. Otherwise, if the location is already one of the columns, truncate as today (rule 9,
   unchanged). Otherwise, if the navigation was classified Back or Forward and the current entry has a snapshot whose
   deepest directory equals the location, rebuild that chain through the same code path as Rev 11 restore: saved
   active index (or last column), selection (the stock selection wins, else the saved names through
   `search_names`/`_Column.reveal`; a lone folder in the last column opens as the next column with single-click
   opening, as Rev 11 item 3), and the saved offset (clamped, tick-then-idle, pending while hidden). The snapshot is
   then removed from the entry (it is saved again when the entry is left). Otherwise rule 9 applies unchanged.
   Rename `search_reveal_names` and friends only if the rename is free; behavior is what matters.
5. **Examples that must hold.** Home › Documents › Projects with `notes.txt` selected → Recent (sidebar) → Back (arrow,
   Alt+Left or mouse button 8) → the same three columns, `notes.txt` selected and previewed, same scroll offset.
   Then Forward → Recent; Back → the three columns again. Projects chain → Downloads (sidebar) → Back → the three
   columns; Forward → one Downloads column (its snapshot). Back after a drill-down still truncates (unchanged).
   Rule 9's accepted trade-off "Forward to a folder deeper than the chain rebuilds rooted there" is now fixed when that
   step was left by a non-own navigation.
6. **Known edge (accepted).** A sidebar, bookmark or path bar click to a folder that is in the mirror's back or forward
   list is classified as Back/Forward and restores that folder's saved columns instead of a lone column (the same view
   Back would give). After that the mirror can differ from Nautilus's own history; a mismatch only means a later
   Back/Forward falls back to rule 9, never a wrong folder.
7. **Discard.** `stop()` (Columns off, the Column view preference off, tab closed, failure) clears both lists and the
   current entry. A snapshot whose directories became unreadable or were deleted takes the existing
   unreadable/missing handling of a normal chain rebuild. No new settings key, no schema or prefs change.

### Rev 12 B — renaming a folder keeps the columns (2026-12-01, user report)
User: "renaming the folder will also remove the columns." Cause: `DirectoryModel._monitor_changed` turns a
`RENAMED` event into remove-old + query-new, so the parent column loses its selected path item, its selection
handler truncates the chain after it (and may send an own navigation to the parent); and Nautilus moves the slot
to the renamed path (it follows renames of the open folder and its ancestors), which is not in the chain, so rule 9
rebuilds a lone column. Finder keeps the columns and the selection, showing the new name.

8. **Pure helper** `renamed_chain(chain, old, new)` (module level, unit-tested): `old` is a chain directory (or an
   ancestor of the deepest one) that was renamed to `new` (`old.get_parent()` equals `new.get_parent()`). Returns the
   chain with every directory `d` that equals or is under `old` replaced by `new.resolve_relative_path(
   old.get_relative_path(d))` (`d == old` → `new`), or `None` when no directory equals or is under `old`. Same mapping
   for a single `Gio.File` (`renamed_location`).
9. **Rename seen by a column first.** `DirectoryModel` reports a `RENAMED` event of a direct child to its owner
   (a callback `renamed(old_name, new_name)` passed like `_loading_changed`; the existing remove/query stays). In the
   `_Column`:
   - `old_name == path_name` (the folder that the next column shows): the slot remaps the chain with
     `renamed_chain(directories, directory.get_child(old), directory.get_child(new))` in place: columns before the
     renamed one are untouched; the renamed and deeper columns are rebuilt at the new paths through `_set_chain(k+1,
     new_path)` keeping each column's width, the active column index, the deepest column's selected names (revealed
     through the existing `_Column.reveal` path) and the horizontal offset. The parent column's `path_name` becomes
     the new name and it re-selects that item when the new item arrives, **without** sending a navigation and
     without truncating (suppress the selection handler for this one change).
   - `old_name` is one of the column's selected names (a file or a folder in the deepest column): when the new item
     arrives, it is selected in place of the old one (the preview follows); no navigation.
10. **Rename seen by the slot first** (decided at once, no I/O, no pending state; fable-solver 2026-12-01). Files
    follows its own rename by setting the slot location without a load, while every real navigation goes through
    `begin_location_change`, which raises `allow-stop` before the location changes (measured: 45/45 navigations had
    `allow-stop` true at `notify::location`, 4/4 rename follows false). A non-own location L that is not in the chain is
    a rename follow only when all hold, decided in the `notify::location` handler (`_followed_rename`):
    - the slot has `allow-stop` and it is false; `_observe_location` called from `sync` never treats L as a rename;
    - L is not our own sent open, is eligible, and matches the shape test (the chain directory `old` at some depth has a
      sibling `new` at L's depth with the same tail);
    - if the column listing `old`'s parent exists and already lists `new`'s basename before the event (a move into an
      existing folder), it is not a rename → rule 9.
    On a match, in the same call, the navigation observes L as renamed, the mirror and the search snapshot are remapped
    and the chain is rebuilt as in item 9 at the next sync. Anything else → rule 9 at once. When the column's own
    rename event then arrives, the chain already matches: only `path_name`/selection update, nothing is rebuilt twice.
    In real use the column event came first in 5/5 renames (2-4 ms), the slot 3-4 ms later.
11. **History.** The same remap applies to the Rev 12 mirror entries (locations and snapshot paths) and a pending
    Rev 11 search snapshot, so Back/Forward still find the renamed steps.
12. Known limits (accepted): a rename made outside Files (another app, a terminal) keeps the columns (column-first)
    but Files 51.1 does not follow it, so the slot stays at the old path until the next click in the columns; stock
    Files has the same limit. A rename follow that arrives while our own open is still loading is not recognized on
    the slot-first path (column-first still covers it). With no parent column to consult (the renamed folder is the
    first column, or Columns is suspended for search), a Files move with a rename's shape remaps mirror entries; that
    costs a rule-9 fallback later, never a wrong folder. Also accepted after the final review (2026-12-01): Files moving
    the open folder into an existing folder while the parent column is still listing reads as a rename (mirror entries
    remapped, same fallback); and Files renaming an ancestor within the 150 ms open debounce of a folder click rebuilds
    one column at the renamed path instead of the chain.
13. Unchanged: renaming a folder that is not on the chain (not selected as path, not a chain directory) only updates
    that column's rows; moving a chain folder to another parent (not a rename) or deleting it keeps the existing
    missing-directory handling.

### Rev 12 C — a wider rename popover (2026-12-01, user report with screenshot)
14. The Columns rename popover's entry used GTK's default width and cut long names ("ension-axb35-pmode"). Its
    `width_chars` and `max_width_chars` are `max(32, min(len(name) + 2, 48))` characters (`column_actions.py`
    `_RENAME_MIN_CHARS`/`_RENAME_MAX_CHARS`), so Large Text grows it. The Rename button fills the same width. Own commit.

### Rev 12 commit and checks
- One commit: `nautilus/files_computer/columns.py`, `tools/files-computer-test.py`, `tools/files-embed-check.py`.
- Unit (`tools/files-computer-test.py`): the mirror classification (Back, Forward, back-n jump, new clears forward,
  50-entry cap, search locations ignored, equal location ignored, own navigation is new); snapshot stored only on a
  non-own leave with a chain; restore on Back/Forward to a snapshotted location; no restore on a new navigation; truncate
  rule wins when the location is in the chain; Rev 11 search snapshot still wins; `stop()` clears the mirror.
- Real Files (`FILES_CHECK_COLUMNS_ONLY=1 tools/files-nested.sh`, run by the manager), after the Rev 11 Search
  Everywhere step (the three-column chain is restored there) and before the Downloads-from-search step:
  open `recent:///` (`ui.OPEN_LOCATION`) → stock Recent page, no column frames; `slot.back` → the saved chain, active
  column, selection, preview and clamped offset (`search_restored`); `slot.forward` → Recent; `slot.back` → restored
  again; activate the Downloads sidebar row → one Downloads column; `slot.back` → restored; `slot.forward` → one
  Downloads column; `slot.back` → restored (so the following Rev 11 steps start from the same state).
  0 CRITICAL / 0 Gtk-WARNING, at text scale 1 and 1.5.
- Rev 12 B is its own commit. Unit: `renamed_chain`/`renamed_location` (rename of the first, a middle and the deepest
  column, unrelated folder → None); column-first and slot-first orders keep the chain, active index, selection and
  offset and send no navigation; a renamed selected file stays selected; mirror and search snapshot remapped. Real
  Files: with the three-column chain and the file selected, rename the middle column's folder through Files'
  `RenameURI` (`org.gnome.Nautilus.FileOperations2`, as the popover does; Files doesn't follow an external rename) → same number of columns at the new paths, the file still selected and previewed, slot
  at the new deepest path; rename the deepest folder → same; rename the selected file → the new name selected and
  previewed; then Back/Forward over the renamed steps still restore; restore the original names afterwards so later
  steps pass.
- User check at 1.667 after `nautilus -q`.

## Column view Rev 13 — cut items show scissors (2026-12-01, user request, Beta 4.1.2)

User: "in GNOME 51.1, nautilus added a feature where an app icon/folder becomes a scissor to show that a cut and paste
is in progress. Apply this to the tree view." Nautilus 51.1 facts (from its binary): each `NautilusViewItem` has an
`is-cut` property (`notify::is-cut`), and the app's GResource ships `/org/gnome/nautilus/icons/scalable/actions/
cut-symbolic.svg` and `cut-large-symbolic.svg`; the item icon is replaced by the scissors while its file is in a
pending cut. Columns rows draw their own `Gtk.Image`, so they keep the file icon.

1. **Cut set.** Each `ColumnSlot` (or one shared watcher per display, if simpler) watches
   `Gdk.Display.get_clipboard()` `changed` and reads `x-special/gnome-copied-files` asynchronously
   (`read_async` with a cancellable; never a sync read). The first line `cut` → the following URIs are the cut set;
   `copy`, another format or a read error → empty set. This covers a cut made by Columns
   (`column_operations.clipboard_payload`) and one made by the stock views or another Files window. A stale read
   (a newer `changed` arrived) is dropped; `stop()` cancels it.
2. **Rows.** A bound row whose file URI is in the cut set shows Nautilus's scissors in place of its file icon:
   icon name `cut-symbolic` at the row's existing icon size (Columns rows use the small list size, like the stock
   list view; `cut-large-symbolic` is not used). Same `Gtk.Image`, same size and position, so the row height and the
   label don't move; it takes the row's normal foreground color (symbolic), dimmed like the stock row by the existing
   label color only (no extra opacity). Name, arrow, selection, drag and drop, and the preview dock are unchanged.
   When the set changes, every bound row in every column is re-evaluated (no rebuild, no selection change, no scroll).
3. **Ends.** The scissors go away when the clipboard stops holding that cut: a paste that moves the files (Nautilus
   clears or replaces the clipboard after a move), any new copy/cut, or another app's clipboard. A moved item's new
   row at the destination is not in the old set, so it shows its normal icon.
4. Accessibility: the scissors image gets the accessible label "Cut" (tooltip unchanged). Large Text and scale: the
   icon size is the row's, so nothing else changes.

### Rev 13 B — Paste goes into the column you clicked (2026-12-01, user report)
User: "if I cut/copy an item in one column, I should be able to click on the column I want to paste into, and then
paste the item there. Currently nautilus will think I'm cutting and pasting in the same directory." Cause:
`ColumnActions.perform('paste')` and the Ctrl+V binding run the stock `view.paste` deferred to `_target()` (the
slot location = the deepest column's folder). Clicking a file or empty space in another column only makes it the
active column; the slot location stays, so the paste lands in the folder the items came from.

5. **Destination.** Paste (Ctrl+V, the row menu and the column background menu) goes into the folder of the column
   it was invoked from: for Ctrl+V the active column (`slot.active`, the column that last got a click or keyboard
   focus); for a menu, the column the menu was opened on. The destination is that column's `directory`, even when a
   folder is selected in it (Finder pastes into the focused column's folder, not into a selected folder).
6. **Same folder as the slot.** When the destination equals the slot location (`_target()`), keep today's stock
   path (`view.paste` deferred), so stock behavior (conflict dialogs, "(copy)" names, clipboard clearing after a
   cut) is unchanged there.
7. **Another column.** Otherwise Columns pastes itself, without navigating (the chain, active column and scroll stay):
   read `x-special/gnome-copied-files` from the display clipboard asynchronously (the Rev 13 parser); `cut` →
   `MoveURIs`, `copy` → `CopyURIs` on `org.gnome.Nautilus.FileOperations2` through the existing
   `FileOperations.call` (so the operation shows in Files' progress and Undo works) with the destination URI. Sources
   whose parent already is the destination are skipped for a cut (a move into the same folder is a no-op); a source
   that is the destination or an ancestor of it is skipped (no folder into itself). After a cut is sent, clear the
   clipboard if it still holds that same cut payload (as Nautilus does after a cut-paste), so the scissors go away.
   An empty or non-file clipboard does nothing.
8. **Enabled state.** The Paste menu row and Ctrl+V are enabled for another column's destination when the clipboard
   offers `x-special/gnome-copied-files` (from the Rev 13 watcher); the stock state still decides for the slot folder.
   The pasted items appear in the destination column through its directory monitor; nothing is selected or revealed
   automatically (the stock paste does not select either in this case).
8b. **New Folder follows the same rule** (added after review, 2026-12-01): Ctrl+Shift+N and the menus' New Folder
   create the folder in the active (or menu) column's folder. The slot folder keeps the stock path. Files' own New Folder
   dialog only creates in the slot location, so for another column Columns asks for the name with the same popover as
   Rename (title "New Folder", default "Untitled Folder", Create button) and calls `CreateFolder` on
   `org.gnome.Nautilus.FileOperations2` with the column's folder + name; the new folder is then selected in that
   column without navigating. Properties and Open With resolve their target from the invoking column's selection the
   same way, never from the slot location alone.
   **Fallback (2026-12-01, 4.1.2 gate):** Properties for an ancestor column does not use
   `FileManager1.ShowItemProperties` (it leaks a Files application hold in Nautilus 51.1, so Files keeps running after
   its last window closes); it takes the stock `view.properties` path as before Rev 13. Open With keeps its own chooser.

### Rev 13 C — read PDFs in the preview (2026-12-01, user request; user picked scrollable pages, Beta 4.1.2)
User: "is there a way users can read PDFs in the preview, just like with txt?" Today a PDF shows its cached
first-page thumbnail (`preview_content` → `file`). Picked over embedding GNOME Papers (heavier, a viewer crash takes
Files down) and over no change.

9. **Kind.** `preview_content` returns `pdf` for a regular file whose content type is `application/pdf` (or a subtype)
   when the `Poppler` 0.18 typelib imports; otherwise behavior is unchanged (thumbnail). Files larger than 200 MB, or
   remote (non-native) files when Files' `show-image-thumbnails` is `local-only`, keep the thumbnail.
10. **Layout.** A vertical `_scroller` (like the text preview) holding one `Gtk.Picture` per page, stacked with a
    12 px gap and 12 px side padding, each page on white with a 1 px `alpha(currentColor, 0.15)` border and 4 px
    corner radius. Each placeholder gets the page's aspect ratio from `Poppler.Page.get_size()` up front, so the scroll
    height is right before any page renders. A dim caption above the pages reads "N pages" ("1 page"). Scroll updates
    coalesce in one idle per frame, which reads the dock's content width after allocation. Width and scale changes
    debounce re-rendering by 150 ms.
11. **Rendering, off the main thread.** One worker thread per preview loads the document
    (`Poppler.Document.new_from_gfile` or from bytes) and renders pages with Cairo into an ARGB32 image surface at
    physical pixels (page width x the native surface's `get_scale()`). Scale down any raster whose long side would
    exceed 8192 px, keeping the page's full logical size. Build the `GLib.Bytes` and `Gdk.MemoryTexture` on the worker
    and hand the finished texture to the main loop with `GLib.idle_add`. All Poppler calls stay on that worker. Render
    the visible pages plus one ahead and one behind, in scroll order. Keep at most 12 textures and drop the farthest
    while keeping their placeholders. A selection change, dock hide, or `stop()` cancels the job and removes queued
    hand-offs. The first page shows the cached thumbnail while it renders.
12. **Errors.** Encrypted (password) PDFs and load errors fall back to the existing thumbnail/file preview. A page
    that fails to render keeps its neutral placeholder while other pages remain readable. No dialog, text selection,
    links, zoom or search (open the PDF for those). Double-click and Enter open it as today.
13. Accessibility: each page picture's alternative text is "Page n of N". Packaging: `Recommends: poppler-glib` in
    `packaging/andromeda.spec` (it ships the typelib); missing → thumbnail fallback.

### Rev 13 D — Columns opens and acts on files like Files does (2026-12-01, user request via session 3e, Beta 4.1.2)
User 2026-12-01: double-clicking a zip in list or grid view extracts it, but in Columns it only opens File Roller.
The Columns context menu also lacks most of the stock selection items. Fold into Rev 13 for 4.1.2.

**Cause.**
- `ColumnSlot._open_file` (columns.py ~2353) calls `Gio.AppInfo.launch_default_for_uri_async`. Stock list and grid
  views open files through `view.open-with-default-application`, which applies Files' own rules: it extracts archives
  itself (Nautilus 51 has no `automatic-decompression` key, so this is always on), asks what to do with executable
  scripts, and runs `.desktop` launchers.
- Spec 74 Columns item 12 left Compress/Extract, Move/Copy to, star and the other stock items out of our menu on purpose.

**Changes.**
1. **Open goes through the stock action.** Enter, double-click and the menu's Open on files (not folders) use the same
   mirror path as Properties and Open With (item 9). Mirror the selection into the hidden stock selection model, then
   activate `view.open-with-default-application`.
   - If the selection isn't in the slot location yet, flush the pending navigation and use the existing
     `deferred` mechanism (the same as Paste/New Folder, 1000 ms expiry).
   - Fall back to the current `launch_default_for_uri_async` only when the deferred action expires, or when the stock
     action is missing or disabled for that selection. Log once at debug level when the fallback runs.
   - Folders keep entering the column, as they do now.
   - Several selected files: one stock activation for the whole selection, as stock does.
2. **Selection menu gains stock items.** They use the same mirror and activate the stock `view.<name>`. Sensitivity
   follows each stock action's enabled state; hide (don't gray out) an item whose stock action is disabled for the
   selection, as stock does. New order, as sections:
   - Open, Open With…, Open in New Tab, Open in New Window
   - Cut, Copy, Paste, **Move to…** (`move-to`), **Copy to…** (`copy-to`)
   - Rename…, **Compress…** (`compress`), **Extract Here** (`extract-here`), **Extract to…** (`extract-to`),
     Move to Trash, New Folder…
   - **Star** / **Unstar** (`star` / `unstar`; add each only if the stock action group has it), **Set as Background**
     (`set-as-wallpaper`), Copy path, Properties
   - The background menu (nothing selected) stays as it is now.
3. **Keys:** none added. Enter keeps its binding and goes through change 1.
4. **Spec text:** shorten the item 12 "Lost in Columns" list to: extension items for selected files, Scripts,
   select-pattern, zoom, sort options, create link, rubber-band selection, the floating status bar.

**Rev 13 D checks** (own commit).
- Unit: Open on a file activates `view.open-with-default-application` once the mirror is ready; it falls back to
  `launch_default_for_uri_async` after the deferred action expires; folders still enter the column; a hidden stock
  action hides its menu item.
- `FILES_CHECK_COLUMNS_ONLY=1 tools/files-nested.sh`: double-click a one-file zip and a multi-file zip in Columns.
  Expected: the file lands next to the zip, and a folder named after the multi-file zip appears. No File Roller window.
  Extract Here works from the menu, and Move to… opens the stock folder chooser.
- Stock action names were checked in the Nautilus 51.1 binary: open-with-default-application, extract-here,
  extract-to, compress, move-to, copy-to, unstar, set-as-wallpaper (`star` wasn't found as its own string, so it's
  conditional).

**Rev 13 D design (fable-solver, 2026-12-01; replaces the menu/target parts above where they differ).** Files'
stock actions only act on the stock view's selection, so the stock view has to be in the item's folder. It goes
there only after the user picks an action, never for a menu, with Columns' own navigation, which keeps the chain.
1. **Menus never navigate.** A menu only sends the navigation its own click already queued. A right-click in an
   earlier column changes neither the slot, Back history nor the chain.
2. **Selection in the slot folder:** mirror plus stock action; row visibility follows the stock enabled state.
3. **Selection elsewhere** (a folder shown as the next column in single-click mode, or any item in an earlier column):
   rows follow Files' own rules (nautilus-files-view.c): Move to…, Copy to…, Compress… always, except in Trash;
   Extract to… when every item is an archive (`GnomeAutoar.check_mime_type_supported` on the fast content type;
   hidden without the typelib); Extract Here the same, unless Files is the default app for all of them; Set as
   Background for one `image/*` file; Star/Unstar hidden (only Files knows the starred state).
4. **Choosing** one of those rows, Properties, Open With or Open on files (also Ctrl+I, Enter, double-click) makes
   one own navigation to the invoking column's folder, then mirror plus stock action. Chain, active column and
   selection stay; no navigation back. A lone folder that is the slot location uses
   `view.current-directory-properties` / `view.open-current-directory-with-other-application` without navigating.
5. **Deadlines.** Open: 1 s from the request, then the `launch_default_for_uri_async` fallback. Others have no
   deadline while the folder loads; they drop when the column, selection or active column changes or another
   navigation supersedes them. Once loaded, Files gets 1 s to enable the action, else it drops silently.
6. Never `FileManager1.ShowItemProperties` (leaks a Files hold) and no own app chooser. A cross-column Paste has its own
   cancellation path, separate from deferred stock actions; teardown clears both. One cut reservation per display
   clipboard, shared by all tabs and windows, released by the clipboard's next change or a dropped call.
**What the user loses:** picking such an action on an item off the path-bar folder moves the path bar to that item's
folder (one new Back step, Forward cleared, like a click into a folder; Back returns with all columns); Star/Unstar
are not offered there; a row Files then refuses (e.g. read-only folder) does nothing after 1 s.
**Known limits (accepted 2026-12-01 for Beta 4.1.2, after the final review):** replacing the clipboard while a
Ctrl+V in the slot folder still waits for its clipboard read pastes the replacement; if Files cancels its own stock
Paste after activation (e.g. its view closes during the read), the shared cut reservation stays until the next
cut/copy, so Columns' cross-column Paste of that cut does nothing; after an action on an ancestor-column item, leaving
that step for another page (e.g. Recent) and coming Back restores only the chain up to the slot folder.

**Follow-up checks (2026-12-01):** When closing a Columns menu, return any focus still in it to the invoking
column before detaching the popup. GTK repairs focus after paint and can otherwise focus a different column
while the stock view loads, cancelling the deferred action. The real-Files check verifies the named file's
Properties dialog, the original three columns and focus after dismissal. The dock drag check waits for each
saved width to be allocated before starting the next gesture, since the drag starts at the visible divider.
**Archive naming (gnome-autoar):** a one-entry archive extracts next to it only when the entry is named after the
archive; otherwise a folder named after the archive is created.

### Rev 13 commit and checks
- One commit: `nautilus/files_computer/columns.py` (watcher + row bind), tests. No schema or prefs change.
- Unit: payload parsing (cut, copy, empty, junk, CRLF), stale read dropped, rows rebind on change, stop cancels.
- Real Files (`FILES_CHECK_COLUMNS_ONLY=1 tools/files-nested.sh`, manager): Columns Cut on the selected file → its
  row icon is `cut-symbolic`, other rows unchanged; Copy → back to the file icon; stock Cut from another window or
  the clipboard set directly with a cut payload → scissors; Paste (move) into another column → no scissors anywhere;
  0 CRITICAL / 0 Gtk-WARNING.
- Rev 13 B is its own commit. Unit: destination choice (active column, menu column, slot folder → stock path),
  cut/copy method, same-folder and into-itself skips, clipboard cleared only when unchanged, disabled with no payload.
  Real Files: cut a file in the deepest column, click a file in the first column, Ctrl+V → the file moves into the
  first column's folder (gone from its old column, listed in the first, chain and scroll unchanged, no scissors);
  copy into a middle column through the background menu → copied; paste in the deepest column → stock path.
- Rev 13 C is its own commit. Unit: `preview_content` for PDF with and without Poppler, size/remote caps; page window
  (visible ±1, 12-texture cap); cancellation drops late pages; encrypted/broken PDF falls back. Real Files: a generated
  3-page PDF fixture (write it with Cairo's PDFSurface in the harness) selected in Columns → caption "3 pages", three
  page pictures with the right aspect ratio, page 1 rendered at physical size; scrolling renders page 3; selecting a
  text file then shows the text preview (no late PDF page); a corrupt `.pdf` shows the thumbnail/file preview.
  0 CRITICAL / 0 Gtk-WARNING at text 1.
- User check at 1.667 after `nautilus -q`.

## Parts (one commit each, lowest risk first)

| # | Part | Tests |
|---|---|---|
| 1 | Loader stub, package skeleton, settings keys, prefs rows, settings index, setup package, uninstall, **Copy path** | Fake-Nautilus unit in the style of `tools/nautilus-menu-test.py`; `glib-compile-schemas --strict --dry-run` |
| 2 | Helper process and folder-size column | Pure Python on temp trees (hardlinks, symlink loops, cross-device, cancel); real Files: opening `/usr` doesn't stall |
| 3 | Shell drive-health notifications | JS unit with a fake UDisks2 object manager; one targeted probe step |
| 4 | Shell **Close apps** | Unit; nested shell calling `org.gtk.MountOperationHandler.ShowProcesses` with our own PIDs |
| 5 | Computer page and drive model, in the standalone `Adw.Window` | Model unit tests with fake volumes; headless screenshot |
| 6 | Embed: guard, slot page, sidebar row, open on launch | Guard unit on fake trees; `tools/files-nested.sh` script (see below) |
| 7 | Sidebar toggles and bookmark icons | Same script: rows survive a bookmark change |
| 8a | Storage breakdown, Free up space, `app.andromeda-storage` | Helper units; real-Files check opens the dialog |
| 8b | Space map, and the low-space notification's **Free up space** action (moved from part 4 on 2026-11-20: it needs the breakdown to open) | Helper units; JS unit for the notification match |
| 9 | Phone group | Unit with a fake Shell interface |
| 10 | Column view and preview | Headless script, plus a user check at 1.667 and with Large Text |

- `tools/files-nested.sh` (part 6) runs real Files in headless mutter under `dbus-run-session`, with
  `GSETTINGS_BACKEND=memory` and a scratch `XDG_DATA_HOME`. It uses a short `XDG_RUNTIME_DIR` path,
  because of the socket length limit.
- Its script asserts that back, forward, new tab, search and close tab all work, that turning the key
  off restores the stock tree, and that there are zero CRITICALs.
- Part 6 rebuilds the design prototype under `tools/`.

## Still unverified (check in the part that needs it)

- A physical Ctrl+3 press reaches the window shortcut (part 10). The runner checks registration
  and directly activates its named action.
- The real-Files run checks `notify::child` and margin reapplication after list/grid switches
  (part 10).
- Column widths hold at 1.667. At Large Text the headless runner checks the Name width and the
  panes that fit on a larger virtual monitor (part 10).
- udisksd's own SMART refresh emits `PropertiesChanged` (part 3).
- The gsd-housekeeping low-space notification can be matched reliably (part 4).
- gvfs retries the unmount after the apps exit (part 4).
- In-process lookup of `/org/gnome/nautilus/appdata` works for the version guard (part 6).

## Rev 2026-12-01 — Swoop Share tile uses the color icon (user request)
The Swoop Share shortcut tile in My Computer shows the full-color `icons/andromeda-quick-share.svg` (spec 59 Rev
2026-12-01) at the tiles' 48 px, like the Apps tile's `andromeda-apps.svg`, instead of the symbolic mark. The
fallback when the file is missing stays `send-to-symbolic`. Caption, visibility and activation don't change.

## Rev 2026-12-06 — Swoop Share always on the Computer page, and in the sidebar below Apps (user request)
User: "I dont see Swoop share in nautilus's computer menu. Add it there. Additionally, add Swoop share below "Apps"".
The tile was hidden until the daemon's record file (`quick-share-received.json`) existed, so a machine that never
received anything showed no Swoop Share at all.

- **Computer page tile:** the Swoop Share shortcut tile shows whenever the extension key `quick-share-enabled` is true,
  whether or not the record file exists, and hides when it is false (follows changes to the key while the page is
  shown). With no file or no records the caption is "Nothing received yet" and activating the tile still opens the
  "Received with Swoop Share" dialog, which then shows its empty description. Caption, icon and the dialog are
  otherwise unchanged.
- **Sidebar row:** Andromeda's own sidebar list gets a **Swoop Share** row right below **Apps** (below **Computer**
  when the Apps row is absent), built with the same `_sidebar_row` structure. Its icon is the symbolic
  `icons/andromeda-quick-share-symbolic.svg` (loaded by path like `apps_icon()`, fallback `send-to-symbolic`) so it
  matches the stock symbolic sidebar rows. It shows when `quick-share-enabled` is true and the user hasn't hidden it.
- **Activating the row** opens the same "Received with Swoop Share" dialog over the Files window (records loaded
  through `InboxStore`, same empty state, sets `files-quick-share-seen` like the tile, only one dialog at a time per
  window). "Show in Files" in that dialog opens the folder in the selected slot, as the Apps row navigates. The row
  is not a location: it never stays selected, and the sidebar selection goes back to whatever matches the current
  location. It is insensitive when the selected slot isn't attached, like the Apps row.
- **Hide toggle:** the sidebar menu gets a **Show Swoop Share** check after **Show Apps**, stored in
  `files-sidebar-hidden` as the pseudo-URI `swoop-share:///` (like `apps:///`), listed only when
  `quick-share-enabled` is true.
- **Tests:** `tools/files-computer-test.py` covers tile visibility with no record file and with the key off, the row's
  position (with and without Apps), activation opening the dialog without changing the selection, and the toggle.

### Rev 2026-12-06 b — the sidebar row opens the Swoop Share folder (user decision)
With received files now saved to `<XDG Download dir>/Swoop Share` (spec 59 Rev 2026-12-06), the user chose that the
sidebar row open that folder instead of the received list. This replaces the "Activating the row" bullet above;
the tile still opens the "Received with Swoop Share" dialog.

- The row is a location like Apps: activating it opens the folder in the selected slot (`_open`), collapses the
  split sidebar like the other rows, and the row is selected whenever the slot's location is that folder (compare
  with `Gio.File.equal`). Elsewhere it is unselected.
- The folder path is `GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DOWNLOAD)` (fallback
  `~/Downloads`) joined with `Swoop Share`, computed in one helper in `quick_share.py`.
- Before opening, the row creates the folder if it is missing (`make_directory_with_parents`, `EXISTS` ignored, any
  other error logged once and the folder opened anyway, so Files shows its own error). Deleting the folder and
  clicking the row therefore recreates it empty.
- The toggle, icon, position and visibility rules above stay.

## Rev 2026-12-16 — A stalled mount no longer freezes Files (kept from the removed spec 138)
`DriveModel` reads VolumeMonitor on the main loop and the Unix mount table in a thread, an exception to rule 10: Gio's display guesses can
`stat` a mount, which blocks for good on a stalled network disk. rclone mounts count as Network.
**Known limit:** while a disk is stalled, the drive cards and Free up space wait for it, and each refresh leaves a waiting thread behind.
