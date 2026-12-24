# 116 Preferences cleanup and custom theme color

User request 2026-12-06. Every feature stays: a removed row keeps its key, its schema default and the code
that reads it, like the keys under "Simpler preferences" in `README.md`. A value already saved stays,
because no row can change it now. Don't re-add these rows without asking.

Part A (rows, groups and pages) and Part B (custom color) are built separately; Part B owns
`_createColorGroup` and its index entries, Part A everything else.

## Part A: rows, groups and pages (`prefsPages.js`, `lib/settingsIndex.js`, tests)

### A1 Top Bar > Dictation: "Ready" is a small checkmark, not a row
The status row titled "Ready" looks like a button. In the `ready` state:
- The status row (`status`) is hidden.
- The "Use Dictation" row shows, before its switch, a suffix `Gtk.Box` (horizontal, `spacing: 6`,
  `valign: CENTER`) holding a `Gtk.Image` `icon_name: 'object-select-symbolic'`, `pixel_size: 16`,
  `css_classes: ['success']`, and a `Gtk.Label` `label: 'Ready'`, `css_classes: ['caption', 'dim-label']`.
  Both visible only in the `ready` state (and only while `rambler-enabled` is on).
- An `Adw.SwitchRow` puts its own switch before added suffixes, so "Use Dictation" becomes an
  `Adw.ActionRow` with a `Gtk.Switch` suffix bound to `rambler-enabled`, `activatable_widget` the switch,
  exactly like the Themed icons row on the Home screen page. Title and subtitle stay.
- Every other state (installing, downloading N%, failed + Retry, no network) keeps the status row as today.

### A2 Top Bar > Files: remove "Open Files on Computer"
Row gone (and its `sensitive` binding). Key `files-computer-on-launch` (default false) stays.

### A3 Sounds: its own page
The "Sounds" group leaves the Top Bar page and becomes a page:
`new Adw.PreferencesPage({name: 'sounds', title: 'Sounds', icon_name: 'audio-volume-high-symbolic'})`,
built by a new `_createSoundsPage(settings)`, with one untitled group holding the same three rows, same
order, titles and subtitles (Notification sounds, Alert sounds, Sound when signing in and out).
Current page order: top-bar, appearance, home-screen, glint, agents, phone, **sounds**, keyboard, lock-login, screen-saver, hot-corners.
Index entries for the three rows move to `page: 'sounds', pageTitle: 'Sounds'`.

### A4 System tray moves to Top Bar > Bar
Appearance's "Top bar" group goes. "System tray" (same key, title, subtitle) is the last row of
Top Bar > "Bar", after Media chip. Index entry moves to `page: 'top-bar', pageTitle: 'Top Bar'`.

### A5 Appearance: new "App drawer" group
These four rows leave "Desktop layout", same order, into a new group titled `App drawer`:
Web search engine, Web suggestions in search, Dictionary in search, Show recent apps.
"Desktop layout" keeps Layout picker, Window suggestions, Resize placeholder and Show tips while I work.
Appearance group order: Wallpaper colors (Part B may rename), Dark theme, Desktop layout, **App drawer**,
Desks, Animations, Shapes, Display.

### A6 Home screen: remove the "Context menu" group
Group and row gone. Key `desktop-menu-enabled` (default true) stays; the desktop right-click menu keeps
its home settings toggles. Home screen groups: Desktop, Appearance, Taskbar. Remove the
"Home screen exception" sentence about `desktop-menu-enabled` from README's Simpler preferences.

### A7 Glint: settings always expanded
No `Adw.ExpanderRow`. The page's second group (still untitled) holds, as top-level rows in this order:
"Use Glint" (`Adw.SwitchRow` bound to `magic-pointer-enabled`, same subtitle), Wiggle to start,
Cursor wiggling sensitivity, Keyboard shortcut, Assistant, Run Glint setup again, Vision processor.
- Every row after "Use Glint" is insensitive while `magic-pointer-enabled` is off; Wiggle to start and
  the sensitivity row are also insensitive while `cursor-shake-enabled` is on (their existing rule and
  subtitle). Track both keys on `changed::`, disconnect on row destroy.
- When `this._checks.magicAvailable` is false: "Use Glint" is insensitive, its subtitle is
  `this._checks.magicReason`, it is not bound, and every row after it is insensitive.
- `_expander` loses its `magic-pointer-enabled` special case.
- Index entry `use-glint` becomes `kind: 'switch'`.

### A8 Index, docs and tests
- `lib/settingsIndex.js`: delete `open-files-on-computer` (the 'Open Files on Computer' entry) and
  `home-context-menu`; apply the page moves above. Every remaining entry's page must match where the row
  now lives (the index test checks that).
- `docs/specs/README.md` Simpler preferences: add a line "Preferences cleanup 116 (2026-12-06):
  `files-computer-on-launch`, `desktop-menu-enabled`, `app-window-shape`."
- Update `tools/settings-index-test.js` (page order, Glint rows), `tools/desktop-test.js` (Home groups
  `Desktop,Appearance,Taskbar`, drop the context-menu row) and any other test that names a moved row.

## Part B: custom theme color (Android 17 "Select a color")

Android 17 (December 2026, Wallpaper & style > Colors) adds a hue slider that sets the theme color while
the wallpaper stays; the existing style choice (Standard / Vivid / Neutral) stays the intensity.

### B1 Schema
- `dynamic-color-source` (s), choices `wallpaper`, `custom`, default `'wallpaper'`.
  Summary: "Theme colors come from the wallpaper or from dynamic-color-custom-hue".
- `dynamic-color-custom-hue` (i), range 0..359, default `269` (the HCT hue of Google blue #1B6EF3).
  Summary: "HCT hue of the custom theme color".

### B2 Generator (`features/dynamicColor.js`)
- Pure helper `customSeed(hue)` = `Hct.from(hue, 48, 50).toInt()` (export it; unit test it).
- In `_apply()`, `inputs.seed` is `customSeed(hue)` when source is `custom`, else `this._seed`; with
  `custom` the apply does not wait for wallpaper extraction (`this._seed === null` must not block it).
  `inputs.wallpaperKey` gets a `|custom:<hue>` suffix in custom mode so no cache key collides with
  wallpaper output.
- Add both keys to `SHELL_SETTINGS` so they are part of the installed set's config and trigger
  `_queueApply()` like the other dynamic-color keys.
- Everything built from the theme seed follows it: shell sheets, GTK app colors, themed icons, the
  lock clock "match theme" color, and the greeter export. Wallpaper extraction keeps running in custom
  mode so switching back to `wallpaper` is instant. Album-art colors in `features/media.js` are not theme
  colors and stay as they are.
- The greeter (login screen) has no user settings and is unchanged.

### B3 Preferences (`_createColorGroup`)
- Group title `Theme colors`; description `Theme the shell and apps with colors from the wallpaper or a
  color you choose`. Header switch unchanged.
- First row: `this._choice(settings, 'dynamic-color-source', 'Colors from', '', [['wallpaper',
  'Wallpaper'], ['custom', 'Custom color']])`.
- Second row, visible only when source is `custom`: `Adw.ActionRow` titled `Select a color`
  (name `custom-color`), suffixes in order:
  - a 24x24 swatch (`Gtk.DrawingArea` or a `Gtk.Box` with a per-widget CSS provider; circle) filled with
    `customSeed(hue)` rendered at tone 50, updating live while dragging;
  - a `Gtk.Scale` 0..359, step 1, `draw_value: false`, `width_request: 240`, `valign: CENTER`, whose
    trough is a hue rainbow: CSS class `andromeda-hue-scale` with `trough { background-image:
    linear-gradient(to right, …) }` built from 13 stops `Hct.from(h, 48, 60)` at h = 0, 30, … 360, added
    once to the display through the existing `ensureTagStyle()`-style provider pattern. Track height 8 px,
    rounded 4 px.
  - The scale writes `dynamic-color-custom-hue` 250 ms after the last `value-changed` (one GLib timeout,
    restarted on each change, removed on destroy and flushed on destroy if pending); it follows
    `changed::dynamic-color-custom-hue` from elsewhere without echoing a write back. Respect
    `this._uninstalling` like the other controls.
- Row order: Colors from, Select a color, Style, Shell, Apps, Contrast, Bold text, Color apps.
  Rows other than Bold text bind `sensitive` to `dynamic-color-enabled` as today.
- **Remove "Googlebook windows"** (and its sync handlers). Key `app-window-shape` (default true) stays
  and `_apply` keeps reading it.
- `lib/settingsIndex.js`: delete the Googlebook windows entry; add `colors-from` (choice,
  key `dynamic-color-source`, keywords `['custom', 'accent', 'theme', 'material you']`) and `custom-color`
  (`Select a color`, kind `action`, keywords `['hue', 'accent', 'theme color', 'custom']`,
  `requires: ['dynamic-color-enabled']`); every `page: 'appearance'` entry in that group keeps its page.
  `tools/web-suggestions-test.js` uses "Googlebook windows" as its sample drawer Settings result: switch
  it to another Appearance row.

## Checks
- Unit + lint, schema dry-run.
- Probe `select.sh <base> --run` for both parts; at s1667 and s2 look at the prefs window shots
  (Top Bar, Sounds, Appearance, Home, Glint) and a custom-hue shell theme (e.g. hue 140 → green panel
  accents) vs wallpaper mode.
