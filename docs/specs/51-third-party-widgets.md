# 51 — Third-party widgets, part 1: declarative renderer, local widgets, install from the picker

Status: spec, 2026-11-13. Not built. Parts 2 (app providers over D-Bus) and 3 (developer kit) are
specs 52 and 53.

User (2026-11-13): asked how developers could add their own widgets; agreed to the out-of-process,
declarative design (Android RemoteViews / WidgetKit style), "lets start the 3rd party widget specs",
and "There should be a way to add them through the widget panel".

## Principles

- **No third-party code runs in the Shell.** A widget is data: a manifest plus a layout tree in a
  fixed vocabulary. Andromeda validates and renders it with St. Logic lives outside (a command in
  part 1, an app over D-Bus in part 2).
- **Looks native.** Colors are Material roles from dynamic color only, type comes from a fixed
  scale, shapes from radius tokens. No raw colors, fonts, CSS or markup. A third-party widget follows
  the wallpaper and light/dark like ours.
- **Cheap.** No timers or polling (user rule). Updates come from file changes (inotify, debounced),
  user actions, or (part 2) the provider pushing. Rendering is bounded (node and size limits).
- **Never breaks the desktop.** Bad input shows a "Can't show this widget" card, never throws out
  of `create()`, never loses the user's layout.

## Widget package (on disk)

A widget is a folder named by its id, in either root:
- user: `~/.local/share/andromeda/widgets/<id>/`
- system: `/usr/share/andromeda/widgets/<id>/` (and `/usr/local/share/...`); user wins on a clash.

`<id>` is reverse-DNS (`^[A-Za-z][A-Za-z0-9_-]*(\.[A-Za-z0-9_-]+){2,}$`, max 128), e.g.
`com.example.Uptime`. Folder name must equal `manifest.id`.

### `manifest.json`
```json
{
  "format": 1,
  "id": "com.example.Uptime",
  "name": "Uptime",
  "description": "How long this computer has been on",
  "author": "Example",
  "version": "1.0",
  "app": "org.example.Tools.desktop",
  "group": "Example tools",
  "icon": "icon.svg",
  "spans": [2, 1], "minSpans": [2, 1], "maxSpans": [4, 2], "keepAspect": false,
  "layout": "layout.json",
  "preview": "preview.json",
  "commands": {
    "refresh": {"argv": ["./uptime.sh"], "timeout": 10, "output": "layout"}
  },
  "refreshOn": ["add", "unlock"]
}
```
- `format` must be 1. `name` ≤ 40 chars, `description` ≤ 120, `author`/`version` ≤ 40.
- `app` (optional desktop id): if installed, the picker groups the widget under that app's icon
  and name, and a single click on the widget (outside its buttons) launches it, as spec 32 Rev 17.
  Otherwise `group` (≤ 40, default "Other widgets") names the picker row, with `icon` (an SVG/PNG in
  the folder, or a themed icon name) or a puzzle-piece fallback.
- Spans as ours: integers 1–8, min ≤ default ≤ max.
- `layout`: file in the folder holding the current layout document (below). `preview`: optional
  layout document for the picker (sample data); default = `layout`.
- `commands` (optional): named programs Andromeda may run. `argv` is an array, no shell; a relative
  `argv[0]` resolves inside the widget folder and must stay inside it; absolute paths allowed.
  `timeout` 1–30 s (default 10). `output`: `"layout"` (stdout is a layout document that replaces
  the current one, kept in memory and written to `~/.cache/andromeda/widgets/<id>/<instance>.json`)
  or `"none"`. stdout capped at 256 KB, stderr goes to the journal (first 2 KB), non-zero exit or
  bad output keeps the previous layout and logs once.
- `refreshOn` (optional, subset of `add`, `unlock`, `resume`): run `commands.refresh` when the
  widget is added, the session unlocks, or the machine resumes. Nothing periodic.
- Unknown keys are ignored (forward compatibility). Any other violation → manifest rejected,
  logged once with the reason, and listed in the picker as unavailable with that reason (so a
  developer sees why).

### Layout document
```json
{"format": 1,
 "layouts": {
   "2x1": {"type": "row", "padding": 16, "spacing": 12, "children": [
     {"type": "icon", "name": "computer-symbolic", "size": 24, "color": "primary"},
     {"type": "column", "children": [
        {"type": "text", "text": "Up 3 days", "style": "title", "color": "onSurface"},
        {"type": "text", "text": "since Monday 09:12", "style": "label", "color": "onSurfaceVariant"}]}]},
   "4x2": { "...": "a richer tree" }
 },
 "background": "surfaceContainer",
 "action": {"type": "open-app"}
}
```
- `layouts` is keyed by `WxH` minimum spans. The renderer picks the largest key that fits the
  current span in both directions (fallback: the smallest key, scaled down). Re-picked on resize.
- `background`: a surface role (default `surfaceContainer`), drawn by the existing widget card.
- `action` (optional): what a click on empty card space does; default opens `app` if set.

### Vocabulary (complete list for format 1)
Containers (all take `children`, `padding` 0–32, `spacing` 0–32, `align` start|center|end|fill,
`expand` bool):
- `column`, `row`, `stack` (children overlaid, each with its own `align`/`valign`).
- `spacer` (no children; takes free space).

Leaves:
- `text`: `text` (plain, ≤ 500 chars, no markup), `style` one of display, headline, title, body,
  label (map to our existing widget type scale; size grows with the widget scale like ours),
  `weight` regular|medium|bold, `color` role, `maxLines` 1–10 (ellipsize), `align`.
- `icon`: `name` (themed icon name) or `file` (SVG/PNG inside the widget folder), `size` 12–96,
  `color` role (symbolic icons only).
- `image`: `file` inside the widget folder or the cache dir, `fit` cover|contain, `radius` token,
  `width`/`height` optional. Decoded with `lib/widgets/imageLoader.js` (St.TextureCache, never
  glycin on the main thread), ≤ 10 MB, max 4 images per tree.
- `progress`: `value` 0–1, `shape` linear|circular, `color` role (default primary), `track` role.
- `button`: `label` and/or `icon`, `action`, `style` filled|tonal|text (our widget button styles).
- `divider`.

Shared: `id` (string, used by actions in part 2), `visible` bool, `radius` token
none|small(8)|medium(16)|large(24)|full on containers with a `background` role.

Roles accepted anywhere a color is: primary, onPrimary, primaryContainer, onPrimaryContainer,
secondary, onSecondary, secondaryContainer, onSecondaryContainer, tertiary, onTertiary,
tertiaryContainer, onTertiaryContainer, error, onError, errorContainer, onErrorContainer, surface,
surfaceDim, surfaceBright, surfaceContainerLowest, surfaceContainerLow, surfaceContainer,
surfaceContainerHigh, surfaceContainerHighest, onSurface, onSurfaceVariant, outline,
outlineVariant. They resolve from the current dynamic color scheme, and re-resolve on scheme or
light/dark change like our widgets.

Actions:
- `{"type":"open-app"}` — the manifest's `app`.
- `{"type":"open-uri","uri":"…"}` — `https:`, `http:`, `mailto:`, `file:` only (`openUri` in
  `lib/widgets/localWidget.js`).
- `{"type":"command","command":"<name>"}` — runs `manifest.commands[name]`.
- `{"type":"refresh"}` — shorthand for the `refresh` command.

Limits: ≤ 200 nodes, depth ≤ 12, document ≤ 256 KB. Over a limit or an unknown `type` / bad
value: that subtree is dropped and logged once per widget per document; if nothing renderable is
left, the error card shows.

## Code

- `lib/widgets/declarativeModel.js` (pure, no St/Gio): `parseManifest(json, folder)`,
  `parseLayout(json)`, `pickLayout(layouts, w, h)`, validation with reasons. Unit-testable.
- `lib/widgets/declarative.js`: `DeclarativeWidget` (GObject, same contract as our widgets:
  `create(context)` with `scale`, `config`, `saveConfig`, `preview`, `showItemMenu`) that renders the
  tree with St, reusing `localWidget.js` helpers and existing widget style classes where they fit.
  The renderer builds actors once per document and updates in place when only text/values change
  (same tree shape), so a frequent writer doesn't churn actors.
- `lib/widgets/thirdParty.js`: the registry. Scans both roots on enable (async Gio enumeration,
  never sync I/O on the main thread), one `Gio.FileMonitor` per root and per widget folder
  (directory monitors, not per file; inotify budget is tight on this machine), 250 ms debounce,
  emits `changed`. Definitions look like `WIDGETS` entries with `kind: 'x:<id>'` and
  `thirdParty: true`.
- `lib/desktopWidgets.js` / `features/desktop.js` / `features/widgetPicker.js`: every lookup goes
  through one `widgetDefinition(kind)` / `allWidgets()` that merges `WIDGETS` with the registry.
  A saved item whose kind is missing (uninstalled, or the registry not scanned yet) renders a
  placeholder card "<name or id> isn't installed" with Remove in its menu, and keeps its place and
  config; it comes back to life when the widget appears.
- Commands run with `Gio.Subprocess` (`STDOUT_PIPE | STDERR_PIPE`), cwd = widget folder,
  `communicate_utf8_async`, killed at timeout with a `GLib.timeout_add_seconds` that is removed when
  the process exits. One command per instance at a time; a second request while one runs queues one
  rerun. Never in lock or greeter modes (desktop widgets are user-mode only anyway).
- enable/disable: monitors cancelled, subprocesses force-exited, sources removed (AGENTS.md).

## The widget panel (picker) — install, browse, remove

- **Left pane:** third-party widgets appear as app rows like ours (grouped by `app` or `group`,
  sorted after ours alphabetically), with an IconPlate app icon or the manifest icon. Search matches
  their name, description and group. Unavailable (rejected) widgets show in their group with the
  reason in place of the description and no Add.
- **Install widget…** row at the end of the left pane's list (same 80 dp row style, `list-add-symbolic`
  in a tonal circle, title "Install widget", subtitle "From a file or folder"). It starts a separate
  GTK process (`widget-installer.js`, same pattern as `phone-file-chooser.js`: `Gtk.FileChooserNative`,
  never GTK in the Shell) that lets the user pick a `.andromeda-widget` file or a folder containing
  `manifest.json`, and prints the chosen URI.
  - A `.andromeda-widget` file is a zip of the widget folder. Extract in a separate process into a
    temp dir under `~/.cache/andromeda/widgets/install-*` (python3 `zipfile` run with `-I`, or the
    gjs helper; reject absolute paths, `..`, symlinks, > 500 entries, > 20 MB unpacked).
  - Validate with `parseManifest` + the layout and preview documents. Failure: an inline error card
    in the picker ("Can't install: <reason>").
  - Success: an **install card** inside the picker (radius 28, same surface as the face chooser):
    widget name, author, version, a live preview at its default span, and, if it declares
    `commands`, "This widget runs programs on your computer:" with each argv on its own line in a
    monospace-free label. Buttons **Cancel** / **Install** (Install is `primary`). Installing a
    newer or equal version of an installed id says "Replace version X" on the button.
  - Install copies into `~/.local/share/andromeda/widgets/<id>/` (atomic: copy to
    `.<id>.tmp`, then rename; the old folder is removed after the rename). The registry picks it up
    through its monitor; the picker selects the new group so the user can Add it right away.
- **Remove:** a third-party group row from the user root gets a trailing overflow button (and the
  same on right click / menu key) with **Remove widget** (one per widget in the group if several).
  A confirm card: "Remove <name>? It will disappear from your desktop." → deletes the folder
  (async), removes its instances from the desktop and their cache files. System-root widgets show no
  Remove.
- Third-party previews are built lazily like ours (only for the selected group).

## Desktop item menu

For a third-party widget instance, spec 31's item menu adds **Refresh** (when it has a refresh
command) above Remove, and **About this widget** (a small card: name, author, version, folder path,
commands it can run).

## Samples (ship in `docs/widgets/samples/`, not installed by default)

- `com.andromeda.sample.Hello`: static two-size layout, icon + title + body + a button that opens a
  URL.
- `com.andromeda.sample.Uptime`: `refresh` command (`uptime.sh`, POSIX sh, prints a layout from
  `/proc/uptime`), `refreshOn: ["add", "unlock", "resume"]`, a Refresh button.
- `com.andromeda.sample.Disk`: circular and linear `progress`, three layout sizes, roles in both
  light and dark.
- A packed `com.andromeda.sample.Hello.andromeda-widget` for the install flow (built by a small
  `tools/widget-samples/pack.sh`, zip of the folder).

## Checks

- Unit (`gjs -m tools/declarative-widgets-test.js`): manifest validation (each rule, unknown keys
  ignored, folder/id mismatch), layout limits, role/token mapping, `pickLayout` for every span,
  action whitelist, zip entry checks (`..`, absolute, symlink, size), install replace/version
  logic, registry merge + missing-kind placeholder, command timeout/queue (fake subprocess).
- Existing suites stay green (`widgets-test`, `desktop-test`, `dynamic-color-test`).
- Nested (allowed for targeted checks; labeled wallpaper "51 third-party widgets"): open the picker,
  install the packed Hello sample through **Install widget**, add Hello, Uptime and Disk, resize
  each across its layout keys, light and dark, Refresh Uptime, remove Hello from the picker and see
  its instance leave the desktop, then reinstall. Journal: no CRITICAL, no JS ERROR.

## Rev 1 (2026-12-09): Install widget card with help, tonal Notes and Battery icons

User pick A from the mockups (https://claude.ai/artifact/7shTdRFHYxmByyWpZTDPn8). The separate
"Install widget" window (Choose file / Choose folder / Cancel, no help) is replaced by a card inside
the picker.

**Install row selects like any row.** Clicking **Install widget** (or Enter/Space on it) checks that
row, unchecks the others and shows the *start card* in the right pane. No helper process starts yet.
The row stays checked for the whole install flow: the start card, "Checking widget…", the install
card and any "Can't install: …" card. Selecting another row (`selectApp`) leaves the flow as today.
The remove flow (Manage widgets) is unchanged and keeps its group row checked.

**Start card** (same `andromeda-widget-install-card` surface, top to bottom):
- Heading "Install a widget" (`andromeda-widget-local-title`).
- Text "Add a widget someone shared with you, or one you're making." (`andromeda-widget-local-text`,
  typographic apostrophe).
- Two tiles, full width, `St.Button` with `can_focus`, 76 px minimum height, radius 24, tonal
  background (the `andromeda-widget-create` colors), padding 0 20 0 14, content spacing 16:
  a 48 px `andromeda-widget-featured-icon` circle with a 24 px glyph, a title (16 px, the app-title
  style) over a wrapping subtitle (the app-subtitle style), and a trailing 16 px `go-next-symbolic`
  (always that name: St loads Adwaita's `-rtl` variant itself in RTL).
  - **Widget file**: `package-x-generic-symbolic`, subtitle "A packaged .andromeda-widget file".
  - **Widget folder**: `folder-symbolic`, subtitle "A folder with manifest.json, for widgets you're making".
  Hover and focus add the 8% on-color state layer (onSecondaryContainer over secondaryContainer),
  as the app rows do: it lightens in dark mode and darkens in light mode. A tile or link that gets
  keyboard focus scrolls into view in the right pane.
  Subtitles on the tiles and on the selected app row use onSecondaryContainer with Dynamic Color.
  Known limit: at Medium contrast the state layer takes a hovered or focused tile's subtitle to about 4:1.
- Note (`andromeda-widget-local-detail`, wrapping, 4 px side padding): "Only install widgets from
  people you trust. Widgets that run programs list them before you install."
- A wrapping row of two link buttons (flat, radius 20, padding 10 14, hover/focus wash like
  `andromeda-widget-local-button`): a 16 px leading icon, a 14 px medium label, and a 14 px trailing
  `andromeda-open-symbolic` at 63% opacity.
  - **How to install widgets** (`help-browser-symbolic`) opens
    `https://github.com/kentallenduke/andromeda/blob/stable/docs/widgets/INSTALL.md`.
  - **Make your own widget** (`andromeda-widgets-symbolic`) opens
    `https://github.com/kentallenduke/andromeda/blob/stable/docs/widgets/README.md`.
  A link opens the URI in the default browser (`Gio.AppInfo.launch_default_for_uri_async` with
  `global.create_app_launch_context`) and closes the picker. The installed extension has no `docs/`,
  so the links go to the public repo.

**Choosing.** A tile starts `widget-installer.js` with one argument, `file` or `folder`. The helper's
only window is the chooser itself: a `Gtk.ApplicationWindow` titled "Choose widget file" / "Choose
widget folder" holding a `Gtk.FileChooserWidget`, built like `quick-share-chooser.js` (header bar with
**Cancel** at the start and a `suggested-action` **Choose** at the end; the `*.andromeda-widget`
filter for files; activating a file chooses it). Not `Gtk.FileChooserNative`: GTK sends that to the
file chooser portal, whose window belongs to another process, so the picker could not raise it, and
with no portal it answers Cancel at once. The helper prints the chosen URI as JSON (or `null` on
Cancel or close) and quits. The picker hides while the chooser is open and raises the chooser's window
exactly as today (the window-created/shown handling stays: the chooser is the helper's window now).
Cancel in the chooser brings the picker back with the start card. A chosen file or folder continues
into the existing checking → install card flow unchanged, except that the install card's **Cancel**
returns to the start card instead of the previous group. Leaving the flow while "Checking widget…"
runs doesn't kill the check: its result is dropped and its staging folder deleted, as on a newer
choice. A removal that finishes after the user moved on doesn't replace the current card.

**Notes and Battery icons.** The Notes and Battery group rows use the generic tonal
`andromeda-widget-app-icon` circle (no `note`/`battery` class, no blue) with their category glyphs
(`andromeda-note-category-symbolic`, `andromeda-battery-category-symbolic`) at 28 px, like every
other row (user, 2026-12-09). The `.andromeda-widget-app-icon.note` and `.battery` rules are removed
from `stylesheet.css` and from `features/dynamicColor.js`.

**Docs.** `docs/widgets/INSTALL.md` and the README.md section that mention **Choose file** /
**Choose folder** describe the new card: choose **Install widget**, then **Widget file** or
**Widget folder**.

**Checks.** `widgets-test`, `widget-install-chooser-test` and `declarative-widgets-test` cover: the
Install row checks and the others uncheck; the start card's tiles, note and links; a tile spawns
the helper with `file`/`folder`; chooser cancel restores the start card; install-card Cancel returns
to the start card; selecting another row unchecks Install; a link launches its URI and closes the
picker; the Notes and Battery rows have no category class and a 28 px icon. Nested at 1.667 (light and dark) and
Large Text: compare with the mockup's option A, then pick the packed Hello sample through Widget file.
