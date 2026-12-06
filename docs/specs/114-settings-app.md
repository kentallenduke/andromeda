# 114 Andromeda Settings app

Target: 1.0 Beta 7. User decisions 2026-12-06: build it, mockups approved, icon = the orbit gear with the moon on the
ring. Mockups: https://claude.ai/artifact/Jwh3GH8WwHn2HMGYbnqNJG (prototype:
`~/Documents/gnome-extension-projects/settings-app-proto/app.js`, flash test: `settings-app-proto/flash-test/`).

Andromeda's preferences move from the stock extension prefs window into their own GTK 4 / libadwaita app,
"Andromeda Settings", with a sidebar like GNOME Settings and one search across all pages. The pages themselves
(`prefsPages.js`, `prefsGalaxy.js`, `prefsShortcuts.js`) do not change. Every way into the preferences opens the
app: the "Andromeda Settings" launcher (drawer, desktop, taskbar), Settings in Extensions / Extension Manager,
`gnome-extensions prefs andromeda@kent`, and every Shell link that calls `extension.openPreferences()`.

## Parts and commits
- Part A (one commit, `114: Part A the Settings app`): `lib/textMatch.js` split out of `features/appDrawer.js`,
  `PreferencesPages.createAboutPage()`, and the app (`settings/main.js`, `settings/window.js`).
- Part B (one commit, `114: Part B hand-off to the app`): the desktop entry, the Shell override, the new `prefs.js`,
  the old `prefs.js` body moved to `lib/prefsWindow.js`, tests, probe.
- The icon is already on the branch with this spec: `icons/andromeda-app-settings.svg` (color, file name kept so
  every user of `SETTINGS_ICON_NAME` keeps working) and `icons/andromeda-settings-symbolic.svg` (themed icons mode).
  Do not edit them.

## Part A: the app

### `lib/textMatch.js` (pure GLib, no St, no Gtk)
Move `normalize`, `indexText`, `matchRank`, `indexItem`, `matchIndex` and `matchItems` from `features/appDrawer.js`
into it unchanged and export `indexItem`, `matchIndex`, `matchItems`. `compareNames` stays in `lib/drawerLayout.js`
(St-free); `lib/textMatch.js` imports it from there for `matchItems`' default `compare`. `appDrawer.js` imports the
moved functions back; drawer behavior is unchanged. Add `export function settingsSearchItems(hasNautilusPython)`
to `lib/settingsIndex.js`, returning exactly what `AppDrawer._buildSettingsIndex` builds today (same filter, same
`indexItem(...)` arguments), and make `_buildSettingsIndex` use it. `lib/settingsIndex.js` must stay importable from both Shell and GTK (no `gi://St`).

### `PreferencesPages`
Add `createAboutPage()` (public) that does what `createAboutSubpage()` does without the `NavigationPage` and
`HeaderBar` wrapper: `ensureTagStyle()` then `return this._createAboutPage();`. `createAboutSubpage()` calls it.
Nothing else in `prefsPages.js` changes.

### `settings/main.js` (run as `gjs -m <extension>/settings/main.js`)
- Extension directory = parent of this file's directory (`import.meta.url`). Read `metadata.json` from it.
- Before importing `prefsPages.js`, register the stock prefs resource, which `prefsPages.js` imports
  `misc/config.js` from: find `gnome-shell/org.gnome.Shell.Extensions.src.gresource` under
  `GLib.get_system_data_dirs()` (first hit), `Gio.Resource.load(path)._register()`. Then `await import()`
  `prefsPages.js`, `lib/settingsIndex.js`, `lib/assistants.js`, `lib/textMatch.js` and `settings/window.js`.
  If the resource is missing, print the error and exit 1.
- Settings: if `<extension>/schemas/gschemas.compiled` exists, a `Gio.SettingsSchemaSource.new_from_directory(dir,
  Gio.SettingsSchemaSource.get_default(), false)`, else the default source; schema id
  `metadata['settings-schema']` (same rule as stock `ExtensionPreferences.getSettings()`).
- `new Adw.Application({application_id: 'org.gnome.Andromeda.Settings'})` with default flags (single instance: a
  second launch activates the running one). `activate`: create the window once, then `present()` it every time.
  App accels: `app.quit` Ctrl+Q, `window.close` Ctrl+W, `win.search` Ctrl+F.
- Add `<extension>/icons` to `Gtk.IconTheme.get_for_display(...)` search path (prefsPages does it too; harmless).
- `GLib.set_application_name('Andromeda Settings')`; `Gtk.Window.set_default_icon_name` is not used (Wayland
  takes the icon from the desktop entry, whose id matches the app id).

### `settings/window.js`: `SettingsWindow` (`GObject.registerClass`, extends `Adw.ApplicationWindow`)
Layout (values from the approved mockup):
- `title: 'Andromeda Settings'`, `default_width: 1080`, `default_height: 760`, `width_request: 360`,
  `height_request: 294`.
- `content` = `Adw.ToastOverlay` whose child is an `Adw.NavigationSplitView` (`min_sidebar_width: 260`,
  `max_sidebar_width: 300`, `sidebar_width_fraction: 0.25`). An `Adw.Breakpoint` with condition
  `max-width: 640sp` sets the split view's `collapsed` to true (GNOME Settings behavior).
- `add_toast(toast)` method forwarding to the overlay: `updatePreferences.js`, `publishPreferences.js` and
  `prefsPages.js` call `get_root().add_toast()`, which `Adw.PreferencesWindow` had.
- Sidebar: `Adw.NavigationPage({title: 'Andromeda Settings', tag: 'sidebar'})` → `Adw.ToolbarView` with
  - an `Adw.HeaderBar` (title "Andromeda Settings"); start: `Gtk.ToggleButton` icon `edit-find-symbolic`,
    tooltip "Search", action-bound to `win.search`; end: `Gtk.MenuButton` icon `open-menu-symbolic`, tooltip
    "Main Menu", menu with one item "About Andromeda" → `win.about` (shows the About page);
  - a `Gtk.SearchBar` (top bar) holding a `Gtk.SearchEntry` (`placeholder_text: 'Search settings'`, hexpand),
    `key_capture_widget` = the window (typing anywhere starts a search), Escape closes it;
  - content: a `Gtk.Stack` of two scrolled `Gtk.ListBox`es with style class `navigation-sidebar`: `pages`
    and `results`, plus an `Adw.StatusPage` `empty` (icon `edit-find-symbolic`, title "No Results",
    style class `compact`).
- Page rows: one per page in `createPreferencesPages(settings)` order, then About last. Row = `Gtk.Box`
  (spacing 12) with `Gtk.Image({icon_name: page.icon_name})` and `Gtk.Label({label: page.title, xalign: 0,
  hexpand: true})`, row margins top/bottom 4 px (CSS-free, set on the box). Selecting a row shows that page.
- Content: `Adw.NavigationPage({title: <page title>, tag: 'content'})` → `Adw.ToolbarView` with an
  `Adw.HeaderBar` and a `Gtk.Stack` (`transition_type: NONE`) holding the `Adw.PreferencesPage`s by
  `page.name`. The content page's title follows the visible page. In collapsed mode, activating a page row or a
  search result also does `split.show_content = true`.
- About: created on first selection with `pages.createAboutPage()` and added to the stack as `about`; when another
  page is selected (or the window closes), call `pages.closeAboutSubpage()` (stops its update/publish workers, as
  popping the subpage does in prefs today) and remove it from the stack, so the next visit builds it again.
- Search: on every `search-changed`, empty text → show `pages`; else match `settingsSearchItems(hasNautilusPython)`
  with `matchIndex(index, text, 50, compare)` (`compare` = the drawer's: `compareNames(a.name, b.name, a.id,
  b.id)`), drop entries whose `requires` keys (booleans) are not all true, fill `results` (row = vertical box:
  `Gtk.Label` title, xalign 0, ellipsize END; `Gtk.Label` `pageTitle` with classes `caption`, `dim-label`;
  margins top/bottom 6 px) or show `empty`. Activating a result runs the same navigation as a
  `prefs-initial-page` value `"<page>/<id>"`. Closing the search shows `pages` again with the visible page
  selected. `hasNautilusPython` comes from `await hasNautilusPythonAsync(null)` (`lib/toteScripts.js`, St-free) at window
  construction; until it resolves, use false.
- Deep links: port `prefs.js`'s `showRequestedPage`, `showRequestedSearch`, `focusTarget` and `findRow` logic
  (including `aboutSection` waits via `pages.whenAboutReady()`, `focusFallback` via `pages.wifiDirectAccess`,
  expanding parent expanders, centering the row in its viewport, the tick-callback wait) to this window: read
  `prefs-initial-page` / `prefs-initial-search` at startup and on `changed::`, reset the key after reading, exactly
  as prefs.js does. A page request selects the sidebar row; a search request opens the search bar with the query,
  cursor at the end, entry focused. Unknown page names are ignored.
- Close: `close-request` disconnects every settings signal, cancels pending focus/search work, calls
  `pages.destroy()` (which also closes About) and returns false; the app then quits (no hold).

## Part B: hand-off

### Desktop entry (`lib/settingsDesktopEntry.js` `ensureSettingsDesktopEntry`)
Same id (`org.gnome.Andromeda.Settings.desktop`), Name, Comment, Keywords, Icon, Categories, OnlyShowIn. Change:
`Exec=gjs -m "<extensionPath>/settings/main.js"` (escape the path as `aboutComputerDesktopEntry` does),
`TryExec=gjs`, `StartupNotify=true`, add `StartupWMClass=org.gnome.Andromeda.Settings`. The entry is rewritten
whenever its contents differ (existing `ensureDesktopEntry` behavior), so updated installs switch over.

### Shell override (`features/settingsApp.js`, feature id `settings-app`, session mode `user` only)
- `enable()`: keep `this._original = Main.extensionManager.openExtensionPrefs`; replace it with a function that,
  while the feature is enabled and `uuid === extension.uuid`, opens the app and returns true; any other uuid, or
  the feature disabled, or an exception while launching (`logError`), calls the original with the same arguments
  and returns its result.
- Opening the app: `Shell.AppSystem.get_default().lookup_app('org.gnome.Andromeda.Settings.desktop')`; if found,
  `app.activate()` (launches it, or raises its window if running); if not found (entry not written yet),
  `Gio.Subprocess.new(['gjs', '-m', `${extension.path}/settings/main.js`], Gio.SubprocessFlags.NONE)`.
- `extension.openPreferences()` reaches `Main.extensionManager.openExtensionPrefs`, so every existing caller
  (deep links set the keys first) opens the app with no other change. Extensions, Extension Manager and
  `gnome-extensions prefs` call the Shell's `OpenExtensionPrefs` D-Bus method, which calls the same function.
- `disable()`: put the original back.
- Flash test result (GNOME 51, headless nested): app first frame 155 ms after the D-Bus call, no prefs process.

### `prefs.js` (used only when the override is not active: Andromeda disabled or not yet enabled)
- Move today's `fillPreferencesWindow` body unchanged into `lib/prefsWindow.js`
  `export function fillLegacyPreferencesWindow(prefs, window)` (`prefs` = the `ExtensionPreferences` instance for
  `getSettings()`, `path`, `uuid`, `metadata`).
- New `fillPreferencesWindow(window)`:
  1. Launch the app: `Gio.Subprocess.new(['gjs', '-m', `${this.path}/settings/main.js`], NONE)`. If that throws,
     `fillLegacyPreferencesWindow(this, window)` and return.
  2. Add one `Adw.PreferencesPage` holding an `Adw.StatusPage` (`icon_name: 'andromeda-app-settings'` after adding
     `${this.path}/icons` to the icon theme search path, `title: 'Opening Andromeda Settings…'`, `description:
     'Settings now have their own app.'`, child: `Gtk.Button` "Open Andromeda Settings", classes `pill`,
     `suggested-action`, centered, that launches again and closes the window). `window.set_default_size(520, 460)`,
     `window.search_enabled = false`.
  3. Stop the window from ever showing: GNOME 51's prefs service calls `this._prefsDialog.show()` from JS after
     `fillPreferencesWindow` resolves, so set an own property `window.show = () => { window.emit('close-request');
     Gtk.Window.prototype.destroy.call(window); }` (emitting `close-request` runs the service's handler, which
     forgets the dialog and releases its hold; calling GTK's destroy directly skips the service's `destroy()`
     override that would show an error page). Comment why. If a future GNOME shows the window some other way,
     step 2's page is what the user sees, and its button still works.
  Flash test result: the prefs window is never created; app first frame 236 ms; opening twice in a row works.
  Rejected in the test, do not use: `close()` in `realize` (Gdk/Gtk CRITICALs), `close()` on idle after `map`
  (a surface is created; races on slower machines).

### Unchanged on purpose
- `lib/appMenuActions.js` / `features/taskbar.js` keep mapping an `org.gnome.Shell.Extensions` window titled like
  the extension to the Settings app (the legacy fallback window can still appear). The real app's windows belong
  to `org.gnome.Andromeda.Settings.desktop` natively.
- `lib/uninstall.js` already removes the desktop entry; the app's files are inside the extension tree.
- No new settings keys, no prefs rows.

## Tests (run `tools/run-unit-tests.sh && tools/lint.sh`)
- `tools/text-match-test.js` (plain gjs): `matchIndex` ranks exact > prefix > word start, keyword fallback only for
  3+ characters, `settingsSearchItems(false)` drops `requiresNautilusPython` entries; the drawer's
  `_buildSettingsIndex` result equals `settingsSearchItems` (same ids and order).
- `tools/settings-desktop-entry-test.js`: update for the new Exec/TryExec/StartupNotify/StartupWMClass.
- `tools/settings-app-test.js` (gjs, run under a private `gtk4-broadwayd` like `settings-app-proto/shoot.sh`, with
  `GSETTINGS_BACKEND=memory`; skip with a clear message if `gtk4-broadwayd` is missing): builds `SettingsWindow`
  from the real `PreferencesPages`; checks the sidebar lists every page name in order with About last; search
  "dark" shows results whose first entry is on `appearance`; setting `prefs-initial-page` to `home-screen` switches
  the visible page and resets the key; selecting About then Top Bar calls `closeAboutSubpage()`; closing the window
  calls `pages.destroy()`. Register it in `tools/run-unit-tests.sh`.
- `tools/settings-handoff-test.js` (plain gjs with fakes for `Main.extensionManager` and `Shell.AppSystem`): our
  uuid activates the app and returns true; another uuid and the disabled state call the original; a throwing
  launch falls back to the original; disable restores the original.
- Probe: add a step `settingsAppHandoff` in `tools/probe/probe-ext/extension.js`: call
  `Main.extensionManager.openExtensionPrefs('andromeda@kent', '', {})`, wait up to 5 s for a window whose
  `get_gtk_application_id()` is `org.gnome.Andromeda.Settings`, assert no window of `org.gnome.Shell.Extensions`
  was created meanwhile, then close it. Add `settings/`, `prefs.js`, `lib/prefsWindow.js`,
  `features/settingsApp.js`, `lib/textMatch.js` to `tools/probe/coverage.json` / `probe_plan.py`'s prefs paths.
- Lint: add `settings` to `tools/lint.sh`'s default paths.
