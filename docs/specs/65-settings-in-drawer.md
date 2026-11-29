# 65: Andromeda Settings in the app drawer

User request (2026-11-15): "How difficult would it be to wire OS settings to the app drawer so I can
turn on or off operating system features through the settings?", then "let's do 1-2 together, then 3".
Part 1 is a Settings app tile, Part 2 is Andromeda settings in drawer search, Part 3 is switches
right in the search results (Rev 1, at the end). One commit per part.

Like ChromeOS, where the launcher finds Settings rows by name. No new mockup: the tile is an ordinary
drawer tile and the results reuse the drawer's existing Settings result rows.

Settings still live in the extension preferences (`prefs.js` + `prefsPages.js`); this only adds ways in.
Only rows that exist in preferences become findable. The always-on keys under "Simpler preferences"
in `docs/specs/README.md` have no row, so they get no entry and no result.

## Part 1: the Andromeda Settings tile

### Desktop entry
`lib/settingsDesktopEntry.js` exports `ensureSettingsDesktopEntry(extensionPath, cancellable)`, which
writes `${GLib.get_user_data_dir()}/applications/org.gnome.Andromeda.Settings.desktop` (same naming and
`writeEntry` style as `lib/magicPointerDesktopEntry.js`; share its helper if that's cleaner):

```
[Desktop Entry]
Type=Application
Name=Andromeda Settings
Comment=Turn Andromeda features on or off
Keywords=andromeda;settings;preferences;options;features;extension;
Icon=<extensionPath>/icons/andromeda-app-settings.svg
Exec=gnome-extensions prefs andromeda@kent
TryExec=gnome-extensions
Terminal=false
StartupNotify=false
Categories=Settings;DesktopSettings;
OnlyShowIn=GNOME;
```

- Read the existing file first and write only when the bytes differ, so a normal login doesn't make
  AppSystem reload. Async Gio only, at `GLib.PRIORITY_LOW`, cancellable.
- `StartupNotify=false`: the window never matches this app id (see below), so a startup sequence would
  only spin until it times out.
- The uuid comes from `metadata.json`, not a literal, so a renamed build still opens its own prefs.
- Called from `enable()` of the `app-drawer` feature, user session mode only. `disable()` cancels a
  pending write and leaves the file: it still works while the extension is off (prefs open for a
  disabled extension).
- `lib/uninstall.js` removes it next to `org.gnome.Andromeda.Phone.desktop`, and
  `tools/uninstall-test.js` covers it.
- The RPM does not ship a system copy (it would show twice).

### Icon (user decision 2026-11-15)
The blue cog we designed for GNOME Settings moves to Andromeda Settings, and GNOME Settings gets its
stock icon back:

- `lib/appIconOverrides.js`: the override keyed `org.gnome.Settings.desktop` is re-keyed to
  `org.gnome.Andromeda.Settings.desktop`, same files (`icons/andromeda-app-settings.svg` color,
  `icons/andromeda-settings-symbolic.svg` symbolic). No override for GNOME Settings remains, so it
  shows its own icon everywhere (drawer, taskbar, home screen, search, app icon menu).
- The desktop entry's `Icon=` is `<extensionPath>/icons/andromeda-app-settings.svg`, so stock surfaces
  that don't go through `appIcon()` (Alt+Tab, overview) show the same cog.
- No new icon file. Tests that expect the cog on GNOME Settings (`tools/app-icon-menu-test.js`,
  `tools/themed-icons-test.js`, `tools/desktop-test.js`) now expect it on Andromeda Settings and the
  stock icon on GNOME Settings.

### Home screen (user decision 2026-11-15)
Andromeda Settings replaces GNOME Settings on the default home screen (spec 31 Rev 29 seed):

- `lib/desktopStore.js` `defaultLayout()` seeds `{type: 'app', app: 'org.gnome.Andromeda.Settings.desktop',
  anchor, col, row, follows: 'drives'}` in GNOME Settings' slot, without the `lookupApp` check: we write
  that entry ourselves, and on a first login it may not be in AppSystem yet. The home screen must show
  it as soon as the entry lands (AppSystem `installed-changed`) with no restart; if the host hides
  unknown apps until then, make sure it re-resolves on `installed-changed`.
- One-time migration for home screens seeded before this: an app item `org.gnome.Settings.desktop`
  with `follows: 'drives'` (only the seed sets that) becomes `org.gnome.Andromeda.Settings.desktop` in
  place, keeping its fields, unless an Andromeda Settings item already exists. A GNOME Settings icon the
  user added themselves (no `follows`) stays. Saved once, like the other migrations in `load()`.
- Unit tests: fresh seed, migration of the seeded item, a user-added GNOME Settings left alone, no
  duplicate when Andromeda Settings is already there.

### The open window belongs to the tile
The preferences window runs in GNOME's prefs process, so `Shell.WindowTracker` gives it the hidden
`org.gnome.Shell.Extensions` app and the taskbar shows an "Extensions" icon. Fix it in the taskbar only:

- One helper (in `features/taskbar.js`, used everywhere the taskbar calls `get_window_app`, including
  line ~149 and ~3180): a window whose app id is `org.gnome.Shell.Extensions.desktop` and whose title
  equals `metadata.name` (the window title GNOME gives our prefs; confirm it in the nested shell)
  maps to `org.gnome.Andromeda.Settings.desktop` when AppSystem has it. Every other window and every
  other extension's prefs window keeps the stock app.
- So a pinned Andromeda Settings icon shows its running dot, hover preview, and the window groups
  under it. Clicking the tile while the window is open runs the Exec again, which presents the
  existing window; that's fine.
- Don't patch `Shell.WindowTracker` or `Shell.App`. Alt+Tab and the overview keep the stock icon.

## Part 2: Andromeda settings in drawer search

### The settings index
`lib/settingsIndex.js` exports `SETTINGS_INDEX`, plain data both sides import (no GI imports, so the
Shell and prefs can both load it):

```
{id: 'rounded-screen-corners',      // stable slug, unique
 page: 'appearance',                // Adw.PreferencesPage name
 pageTitle: 'Appearance',
 title: 'Rounded screen corners',   // the row's title, exactly as prefs shows it
 subtitle: '',                      // the row's subtitle, exactly
 keywords: ['corners', 'round', 'screen edge'],
 key: 'screen-corners-enabled',     // GSettings key the row binds, or null
 kind: 'switch'}                    // 'switch' | 'expander' | 'choice' | 'slider' | 'entry' | 'action'
```

- One entry per row a user can see in preferences, including rows inside expanders and the Phone
  Link page's static rows. Skip rows built from runtime data (each phone device, each widget folder),
  the About page's credit and license rows, and the uninstall group.
- `key` and `kind` are unused until Part 3; fill them in now so Part 3 adds no data.
- Keywords: a few plain words a person would type for that row (e.g. Glint: "magic pointer",
  "assistant", "ai"; Stash: "tote", "clipboard"; Drop-in: "quick insert", "emoji"). American spelling.

### Every page has a name
Give every `Adw.PreferencesPage` a `name`: `top-bar`, `appearance`, `home-screen`, `glint`, `phone`,
`lock-login`, `about` (keep the three existing names).

### Opening on a row
`prefs-initial-page` (type `s`) now takes `page` or `page/row-id`. Update its schema description.

In `prefs.js`' `showRequestedPage`:
- Accept any page name the window has (not a fixed list), then `set_visible_page_name`.
- With a row id, look it up in `SETTINGS_INDEX`, find the row on that page whose `title` matches
  (walk the page's widgets once; no new per-row code in prefsPages), expand its parent
  `Adw.ExpanderRow` if it's inside one and the expander can expand, then on idle `grab_focus()` the
  row so the page scrolls to it. If the row isn't found, just show the page.
- Keep the existing reset-then-act order and the `changed::` handler that serves an already open
  window. The three current callers (`phone`, `home-screen`) keep working unchanged.

### Results in the drawer
In `features/appDrawer.js`:

- On each search, match `SETTINGS_INDEX` with the same `matchItems` the GNOME Settings results use
  (name: `title`; keywords: `keywords` plus `pageTitle` and `subtitle`). No D-Bus, no async; it's a
  short in-memory list.
- Merge them with the GNOME Settings provider's results into the one existing **Settings** section,
  ranked together by match score, ties Andromeda first, still at most 3 rows. When the GNOME Settings
  provider is off or absent, the Settings section shows Andromeda rows alone.
- An Andromeda row: title = the row title, subtitle = `Andromeda · <pageTitle>`, icon = the
  `andromeda-app-settings.svg` plate through `_resultIcon` the way the Settings rows get theirs. Reuse key
  `andromeda-settings:<id>`.
- Activating: close the drawer like other results, set `prefs-initial-page` to `page/id`, then
  `this._extension.openPreferences()` (same order as the desktop menu's More home settings).
- Keyboard: arrows, Enter and focus behave as for every other result row.

The Andromeda Settings app tile also matches by name and keywords in the Apps section from Part 1;
that needs nothing here.

## Tests
- A unit test (new `tools/settings-index-test.js`, added to `tools/run-unit-tests.sh`) builds the
  preferences pages with the fakes `tools/desktop-test.js` already uses and checks, both ways, that
  every visible static row has exactly one index entry with the same page, title and subtitle, and
  that every entry matches one real row. Also: ids unique, every `key` exists in the schema, every
  page has a name.
- `prefs-initial-page` with `appearance/rounded-screen-corners` shows Appearance and focuses that row;
  `glint/<a row inside the Use Glint expander>` expands it; an unknown row id shows the page only.
- Drawer: query "corners" puts the Andromeda row in Settings with subtitle `Andromeda · Appearance`;
  activating it sets `prefs-initial-page` before `openPreferences`; GNOME + Andromeda results merge to
  at most 3; with no GNOME Settings provider the section still shows.
- Desktop entry: written once, not rewritten when unchanged, removed by uninstall.
- Taskbar: the window-app helper maps only the Andromeda prefs window.
- `glib-compile-schemas --strict --dry-run schemas/`, `tools/lint.sh`, `tools/run-unit-tests.sh`.

## Rev 1 (2026-11-15): switches in the results (Part 3)
User request: "then 3", meaning on/off switches right in the drawer's Settings results. `extension.js`
already turns features on and off live from `changed::` signals, so flipping a key from the drawer
takes effect at once, with no logout and no preferences window. No new mockup: the switch is the stock
`PopupMenu.Switch` that Quick Settings menus and `features/screenCapture.js` already use.

### Which rows get a switch
An Andromeda result gets a switch when its entry's `kind` is `switch` or `expander` and it has a
`key`. Entries with `key: null` (the login-screen and Stash Files rows that run an admin helper or
install scripts) keep a plain row that opens preferences, as now. GNOME Settings results never get one.

### Index fields
`lib/settingsIndex.js` entries gain two optional fields, so the drawer needs no per-row code:

- `schema`: the schema id when the key isn't Andromeda's. Today that's `org.gnome.desktop.interface`
  for `dark-theme` (`color-scheme`) and `animations` (`enable-animations`).
- `values: [off, on]`: for a string key used as a switch. `dark-theme` gets
  `values: ['default', 'prefer-dark']`, the same writes `prefsPages.js` makes. On means the key
  equals `on`. Every other switch key is a boolean.
- `requires: [key, ...]`: Andromeda boolean keys that must all be true for the row to be usable,
  copied from preferences. The rows inside a feature's expander require the expander's key, since an
  off expander can't be opened. `themed-icons` requires `app-icon-circles`. The wallpaper-color rows
  require `dynamic-color-enabled`, except Bold text, matching prefsPages' bindings. When a required
  key is false, the switch shows its state but is insensitive.

`magic-pointer-enabled` is also insensitive when `this._extension._compatibility.magicAvailable` is
false, as in preferences (no other runtime checks).

### The row
- The switch sits at the row's right end, vertically centered, in the slot the fill-in button uses
  on web rows. The title and subtitle ellipsize before it, never under it.
- Clicking the switch toggles the key and keeps the drawer open: wire it with `_wireButton(button,
  toggle, false)` like the fill-in button. Clicking anywhere else on the row still opens preferences
  on that row (Part 2).
- Keyboard: the row keeps focus as now; Enter opens preferences and Space toggles the switch. The
  row's accessible name stays as is, and it gets `Atk.Role.TOGGLE_BUTTON` semantics on the switch
  plus the `CHECKED` state while on, so Orca reads "on"/"off".
- While a row exists, it follows its key: connect `changed::<key>` (and each `requires` key) on
  the right Gio.Settings with `connectObject(..., row)` so the row's destroy disconnects it. A key
  flipped elsewhere (preferences, Quick Settings, another drawer row) updates the switch at once.
  Reused rows (`reuse(...)`) keep their connections; include nothing about the value in the reuse
  key, so flipping doesn't rebuild the row.
- One `Gio.Settings` per foreign schema, created on first use and dropped in `disable()`.
- Nothing else changes: section caps, ranking, the subtitle `Andromeda · <pageTitle>`, the icon.

### Tests
- `tools/settings-index-test.js`: every `switch`/`expander` entry with a key has a boolean key, or
  a string key with `values` whose two members are valid for it; `schema` resolves; every `requires`
  key is a boolean Andromeda key; rows the test builds that prefsPages makes insensitive through a
  bound key list exactly those keys in `requires`.
- Probe step `settingsDrawer`: query "corners" shows the Rounded screen corners row with a switch
  matching `screen-corners-enabled`. A real pointer click on the switch flips the key, the drawer
  stays open, and preferences don't open. Clicking the row's text still opens preferences.
  Space toggles it back. Flipping the key from the probe updates the switch. "dark theme" writes
  `color-scheme` `prefer-dark`/`default`. "themed icons" is insensitive while `app-icon-circles` is
  false. A `key: null` row ("login screen") has no switch. Shots: `settings-drawer-switches.png`
  at 1.667 dark, with the switch row focused.
- `tools/run-unit-tests.sh`, `tools/lint.sh`.

## Rev 2 (2026-11-15): system toggles and choice menus in the results
User choice (asked what Rev 2 should add): "System toggles", "Choice rows inline", and the open probe
flake. Two commits: system toggles, then choice menus. No new mockup: system rows look like Rev 1
switch rows, and the choice menu is the drawer's existing popup menu styling.

### System toggles
Quick Settings toggles become findable in drawer search with a switch, so "wifi", "bluetooth" or
"do not disturb" turns that feature on or off without opening Quick Settings.

- Source: the shared `watchTiles(callback)` in `lib/widgets/quickToggles.js` (the Quick toggles widget
  already uses it). Subscribe on the drawer's first search, release it in `disable()`. Move
  `watchTiles`/`WidgetTiles`/`tileNames` to a Shell-only `lib/qsTileWatch.js` if importing the widget
  module from the drawer pulls in widget code; the widget then imports it from there.
- Tiles, with their keywords (American spelling) and the GNOME Settings panel a row click opens:

  | tile id | keywords | panel |
  |---|---|---|
  | `wifi` | wireless, network, internet, wlan | `wifi` |
  | `wired` | ethernet, network, cable, lan | `network` |
  | `bluetooth` | wireless, headphones, devices | `bluetooth` |
  | `nm-bluetooth` | tethering, network, phone | `network` |
  | `vpn` | network, private, proxy | `network` |
  | `mobile` | cellular, modem, broadband, data | `wwan` |
  | `airplane` | flight mode, offline, radio | `wifi` |
  | `night-light` | blue light, warm, screen color, evening | `display` |
  | `dnd` | do not disturb, notifications, quiet, silence | `notifications` |
  | `rotation` | auto rotate, orientation, screen | `display` |
  | `keep-display-on` | keep awake, caffeine, screen, sleep | none |

  Left out on purpose: `dark-mode` (the Andromeda Dark theme entry already covers `color-scheme`),
  `quick-share` (the Devices entry covers it), `power-mode` (a choice, not on/off), and
  `keyboard-brightness`, `background-apps`, `quick-note`, `focus` (not on/off).
- Matching: name = the tile's title (`tileNames` fallback), keywords as above, through the same
  `matchItems` call as `_matchSettings`, in the one **Settings** section, still at most 3 rows. Ties
  rank system rows first, then Andromeda, then GNOME Settings.
- A system row shows only while its tile is natively available: the device or service exists. A tile
  the user removed from Quick Settings with Edit (spec qsEdit hides it with `visible = false`) still
  shows; use qsEdit's own record of native visibility (expose a small read-only helper there) and
  fall back to `actor.visible` when the QS edit feature is off. Night Light follows the same helper.
- Dedupe: when a GNOME Settings result is the tile's own panel and its name equals the tile title
  (case-insensitive: "Wi-Fi", "Bluetooth"), the system row replaces it.
- The row: title = tile title, subtitle `Quick Settings` or `Quick Settings · <tile subtitle>` when the
  tile has one (the network name, for example), icon = the tile's current gicon/icon name in the
  same `_resultIcon` plate GNOME Settings rows use. Switch, layout, keyboard (Space toggles, Enter
  activates the row), accessible role and `CHECKED` state exactly as Rev 1.
- State follows the tile live: connect `notify::checked`, `notify::reactive`, `notify::subtitle`,
  `notify::icon-name`, `notify::gicon` with `connectObject(..., row)`. The switch shows `checked`;
  it's insensitive while the tile isn't `reactive`. A tile actor destroyed or no longer available
  re-renders the results (idle, like `_resultsPending`), so the row goes away.
- Toggling: use the shared `activateTile(actor)` in `lib/qsTileWatch.js`, as the Quick toggles widget
  does. For a tile in `toggle_mode` / `toggleMode`, flip `checked` before emitting `clicked` with
  button 0, matching St.Button's native release handler; bound settings such as Do Not Disturb and
  Night Light change through `checked`. Other tiles handle `clicked` themselves (Wi-Fi, rfkill, etc.).
- Row click: launch `gnome-<panel>-panel.desktop` (as `_matchSettings` looks them up, through
  `GioUnix.DesktopAppInfo`, launched like the GNOME Settings results) and close the drawer. No panel,
  or the entry is missing: close the drawer and open the Quick Settings menu.
- Reuse key `quick-settings:<tile id>`; the signature holds the title and subtitle only, never `checked`.

### Choice menus
Choice rows show their current value and change it from a small menu, without opening preferences.

- Index field `choices: [[value, label], ...]`, copied from `prefsPages.js`, on these entries:
  `color-style`, `shell-color-style`, `apps-color-style`, `color-contrast`, `dark-theme-schedule`,
  `web-search-engine`, `restore-apps`, `taskbar-position`. Every other `choice` entry (dark theme
  start/end times: 96 int values; Glint assistant: a runtime list; Vision processor: debugging) keeps
  a plain row that opens preferences.
- `requires` members may now be `key=value` for a string key: `shell-color-style` and
  `apps-color-style` require `dynamic-color-enabled` and `dynamic-color-style=custom` (preferences hides
  them otherwise); `color-style` and `color-contrast` require `dynamic-color-enabled`.
  `dark-theme-schedule` is also insensitive while `nightthemeswitcher@romainvigier.fr` is in
  `org.gnome.shell` `enabled-extensions`, as in preferences (follow that key live).
- The row: at its right end, in the switch slot, a button with the current value's label and a
  `pan-down-symbolic` 16 px icon, styled like a small secondary pill (reuse an existing drawer or menu
  pill class if one fits). Title and subtitle ellipsize before it. The label's width comes from its
  preferred size (Large Text), never a constant.
- Clicking the button, or Space on the focused row, opens a popup menu anchored below the button
  through the drawer's `_menuManager`, with the same classes and grouped shadow as the drawer's app
  menus (`andromeda-desktop-menu`, `andromeda-drawer-menu`, light class when `isLightShell()`),
  above the drawer actor. One item per choice; the current one has the `CHECK` ornament. Picking an
  item writes the key and closes the menu; the drawer stays open and focus returns to the row. With
  the keyboard, the menu opens with focus on the current item. Escape closes the menu only.
- While the menu is open, `_renderResults` defers as it does for app menus (`_menuShowing` on the
  row), and the menu is destroyed with its row.
- Enter and a click on the rest of the row still open preferences on that row.
- Exception, seen in the nested shell: picking a Taskbar position closes the drawer, since the
  drawer is anchored to the taskbar that just moved sides. Accepted.
- The value label follows the key live (`changed::<key>` and each `requires` key, owned by the row);
  an unknown saved value shows the raw value. Accessible: the button is a `COMBO_BOX` role with the
  title as its name and the value label as its description.

### Probe flake
`settings-drawer: real pointer click on result text opens preferences` failed about 1 run in 4, and
`Dark theme Space writes default` failed 3 of 5 untraced runs (2026-11-15, 18 targeted runs on
master). Cause, from an event trace: the Space press after the first Dark theme flip lands while the
Shell restyles for the new scheme, the main loop stalls past the key-repeat delay, and the keyboard
sends 8 auto-repeated presses before the release. The drawer toggles on every press, so an even
count leaves the key where it was. A real bug, not only the probe's: holding Space flips the theme
(or Wi-Fi) over and over, each flip a full restyle.

- Fix: the drawer's Space handling (`_capturedEvent`, the `_drawerToggle` branch, and the choice
  menu's Space) ignores auto-repeated presses (`event.get_flags() & Clutter.EventFlags.REPEATED`),
  still returning `EVENT_STOP` so the repeat doesn't reach the row.
- Probe: a deterministic check replaces the race. Hold Space on the corners row for 700 ms (past
  the repeat delay) and release: the key flips exactly once. Keep the existing checks unchanged.
- The text-click miss wasn't seen in these runs; it most likely followed a repeated-Space run that
  left focus or state off. If it shows up again after the fix, trace it as above.

### Tests
- `tools/settings-index-test.js`: every `choices` list has unique values, each valid for the key's
  schema enum/choices (or plain `s` key), and matches the ComboRow model labels prefsPages builds for
  that row when the fakes expose them; every `key=value` requirement names a string key and a valid
  value; entries with `choices` are `kind: 'choice'`.
- A unit test for the system-tile table: every id is a `TILE_IDS` value, panel names map to installed
  desktop ids, and the excluded ids are absent.
- Probe step `settingsDrawer` gets checks for both features (fake tile actors are fine where the
  headless shell has no device), but per the probe-batching rule they run in the overnight batch; the
  merge check is unit tests, lint, schema dry run and a nested-shell walkthrough: "bluetooth" and
  "do not disturb" switches flip their QS tiles both ways, "taskbar position" menu moves the taskbar,
  "contrast" is insensitive with wallpaper colors off, at 1.667 with Large Text.

## Rev 3 — "color style" finds Style; Search on Andromeda Settings (user, 2026-11-16)

Nested check at 1.667: "color style" found nothing. Drawer search matches the whole query against a
title or one keyword, and the wallpaper-color rows are titled just "Style", "Shell", "Apps",
"Contrast".

### Keywords
- `lib/settingsIndex.js`: add the phrase people would type as a keyword: `color-style` gets
  'color style', `shell-color-style` 'shell color style', `apps-color-style` 'apps color style' and
  'app color style', `color-contrast` 'color contrast'. Keep the existing keywords.

### Search on Andromeda Settings
- "Search in Apps" gets a "Search on Andromeda Settings" row right after "Search on Settings" (or,
  when GNOME Settings has no row, after the last Files/Settings row and before the other apps). It is
  extra to the five provider launchers, not one of them. Icon: the Andromeda Settings app icon
  (`org.gnome.Andromeda.Settings.desktop`, with `icons/andromeda-app-settings.svg` as the fallback).
  Row key `launch:andromeda-settings`. Shown whenever there are search terms, like the others.
- Activating it (click, Enter, Space on the row) opens Andromeda Settings with its search bar open and
  the drawer query typed in, then closes the drawer like the other "Search on" rows.
- Hand-off: a new internal string key `prefs-initial-search` (default '', no prefs row), set
  before `openPreferences()`. prefs.js reads and resets it on open and on `changed::` (an already open
  window is presented, not rebuilt), the same way as `prefs-initial-page`. A search request clears any
  pending row focus, and a page request clears search.
- Opening search in prefs: `Adw.PreferencesWindow` has no public search-text API in libadwaita 1.x.
  The installed libadwaita has no `Gtk.SearchBar` in the window. Walk its widget tree to find the
  first `Gtk.ToggleButton` with `icon_name = 'edit-find-symbolic'` and the first `Gtk.SearchEntry`.
  Set the toggle's `active = true`, set the entry text, put the cursor at the end and focus the entry
  from an idle after the window can be presented. Page requests close search with `active = false`
  when the toggle exists. If either search widget is missing, just show the window with no error.

### Tests
- settings-index-test: each of the new phrases matches its row through `matchItems`.
- web-suggestions-test (or the drawer test that covers "Search on" rows): the row exists after
  "Search on Settings", is not counted in the five launchers, and activating it sets
  `prefs-initial-search` to the query and calls `openPreferences`.
- A unit test for prefs.js's search hand-off if the fakes allow it; otherwise the nested walkthrough
  covers it: type "dark", choose Search on Andromeda Settings, the window opens with "dark" in its
  search bar and matching rows listed.
