# Build an Andromeda widget

Andromeda renders native desktop widgets from JSON. A widget can be a folder with
static layouts and optional commands, or part of an installed app that sends updates
over the session bus. Layouts contain data, not JavaScript, HTML, CSS, or templates.
Your program runs in its own process; Andromeda creates the desktop UI.

New to widgets? [Install a widget](INSTALL.md) walks through installing, a first
widget in five minutes, and sharing. This page is the full reference.

## Start with a folder

You need GJS and Python 3. Run these commands from the repository root:

```sh
tools/andromeda-widget new com.example.Pomodoro --command
tools/andromeda-widget validate com.example.Pomodoro
tools/andromeda-widget pack com.example.Pomodoro
```

`new` creates a folder in the current directory and refuses to overwrite one.
Without `--command`, it creates a static widget. With it, the scaffold includes an
executable `refresh.sh` that prints a complete layout. Replace the script's sample
data with your own. Logic belongs in that command or in an app, not in the layout.

`validate` accepts a folder or a `.andromeda-widget` file. It checks the manifest,
layout, preview, package paths, and package limits. It exits with status 1 on error
and reports paths such as `layout.json: $.layouts["2x1"].children[1].value`.
`pack` validates first and writes `<id>.andromeda-widget` in the current directory.
Entries have sorted names, fixed timestamps, and normalized permissions; packing
unchanged contents produces the same archive bytes on the same Python/zlib runtime.
Keep the output outside the source folder. A package is a ZIP containing one top-level
folder named by the widget ID, rather than loose files at the archive root.

The tool also runs outside GNOME Shell with plain GJS:

```sh
gjs -m tools/andromeda-widget validate com.example.Pomodoro
gjs -m tools/andromeda-widget -- new com.example.Timer --command
```

The `--` in the second command protects the widget option from GJS's own `--command`
option. The executable wrapper handles this automatically.

A typical package looks like this:

```text
com.example.Pomodoro/
  manifest.json
  layout.json
  preview.json       # optional sample data for the picker
  refresh.sh         # optional executable command
  images/tomato.png  # optional assets
```

IDs are reverse DNS, at most 128 characters, matching
`^[A-Za-z][A-Za-z0-9_-]*(\.[A-Za-z0-9_-]+){2,}$`. The folder name must match `id`.
Paths are relative to that folder: no leading `/`, backslashes, empty segments, or
`..` segments. `./refresh.sh` is allowed. Packages cannot contain symlinks or special
files. Packaged assets and relative executables must remain inside the folder after resolution.

## Manifest

```json
{
  "format": 1,
  "id": "com.example.Pomodoro",
  "name": "Pomodoro",
  "description": "A quiet focus timer",
  "author": "Example",
  "version": "1.0",
  "group": "Focus tools",
  "icon": "alarm-symbolic",
  "spans": [2, 1],
  "minSpans": [2, 1],
  "maxSpans": [4, 2],
  "keepAspect": false,
  "layout": "layout.json",
  "preview": "preview.json",
  "commands": {
    "refresh": {"argv": ["./refresh.sh"], "timeout": 10, "output": "layout"}
  },
  "refreshOn": ["add", "unlock", "resume"]
}
```

| Key | Meaning and default |
| --- | --- |
| `format` | Required; integer `1`. |
| `id` | Required; reverse DNS ID matching the folder name. |
| `name` | Required; nonempty, at most 40 characters. |
| `description` | Optional; at most 120 characters. |
| `author`, `version` | Optional; at most 40 characters each. Version is a display string; replacement does not require a higher version. |
| `app` | Optional installed desktop ID, such as `org.example.Focus.desktop`, at most 255 characters. Groups the widget under that app and makes empty-card clicks open it by default. |
| `group` | Optional picker group, at most 40 characters; empty or absent means `Other widgets`. Used when `app` is unavailable. |
| `icon` | Optional themed icon name or an SVG/PNG path in the folder, at most 255 characters. The installed app icon takes priority; otherwise a puzzle-piece fallback is available. |
| `spans` | Default size `[width, height]` in grid cells; defaults to `[2, 2]`. |
| `minSpans`, `maxSpans` | Resize bounds; each defaults to `spans`. All coordinates are integers 1–8 and must satisfy `minSpans ≤ spans ≤ maxSpans` in both directions. |
| `keepAspect` | Boolean, default `false`; preserves the widget aspect ratio during resizing. |
| `layout` | Required path to the current layout JSON. |
| `preview` | Optional path to a layout with sample data; defaults to `layout`. Previews never run commands. |
| `commands` | Optional object of named commands; at most 64. See below. |
| `refreshOn` | Optional array containing `add`, `unlock`, and/or `resume`; duplicates are harmless. Runs `commands.refresh` for those events. No periodic refresh is implied. |

Unknown keys are ignored for forward compatibility. Strings cannot contain NUL.
Optional description, author, version, and group strings may be empty.

Command names match `^[A-Za-z][A-Za-z0-9_-]{0,63}$`. A command has `argv` (1–128
strings, at most 4,096 characters each), `timeout` (1–30 seconds, default 10), and
`output` (`none`, the default, or `layout`). `argv[0]` is nonempty. An absolute
executable path is allowed; a relative one resolves within the widget folder.
Arguments are passed directly, without shell expansion. To use a shell, explicitly
run a script or interpreter. Commands run with the widget folder as their working
directory, so write mutable data in your own cache directory rather than the package.

With `output: "layout"`, print exactly one complete layout JSON document to stdout.
A successful result replaces that instance's layout and is cached under
`$XDG_CACHE_HOME/andromeda/widgets/<id>/<instance>.json` (normally `~/.cache/...`).
Nonzero exits, timeouts, invalid output, and output over 256 KiB keep the previous
layout. The first 2 KiB of stderr go to the journal. One command runs per instance;
requests during it coalesce into one rerun. Commands run only in an unlocked user
session. Use a refresh button or an app provider for further updates.

## Layout documents

```json
{
  "format": 1,
  "background": "surfaceContainer",
  "layouts": {
    "2x1": {
      "type": "row", "padding": 12, "spacing": 8,
      "children": [
        {"type": "text", "text": "25:00", "style": "headline", "color": "primary"},
        {"type": "button", "label": "Refresh", "action": {"type": "refresh"}}
      ]
    },
    "4x2": {
      "type": "column", "padding": 16, "spacing": 12,
      "children": [
        {"type": "text", "text": "Time to focus", "style": "title"},
        {"type": "text", "text": "25:00", "style": "display", "color": "primary"},
        {"type": "button", "label": "Refresh", "action": {"type": "refresh"}}
      ]
    }
  }
}
```

`format` is required and must be `1`. `layouts` is a nonempty object of trees keyed
by `WxH`, with each coordinate 1–8. The largest area that fits both current spans
wins; equal areas prefer the wider layout. If none fits, the smallest layout is
scaled down. Resizing chooses again. Provide more detail at larger sizes.

`background` defaults to `surfaceContainer` and accepts only the surface roles in
the color table below (names starting with `surface`). Optional `action` controls
clicks on empty card space. Without it, an associated app opens. Button actions
remain independent. At least one visible text, icon, image, progress, or button must
remain somewhere in the document; spacers and dividers alone do not make a widget.

## Node vocabulary

Every node has a required `type`. Shared optional fields are `id` (nonempty string,
at most 128 characters), `visible` (boolean, default `true`), `expand` (boolean),
`align` and `valign` (`start`, `center`, `end`, `fill`), `color` and `background` (color
roles), and `radius`. Radius tokens are `none` (0), `small` (8), `medium` (16), `large`
(24), and `full` (pill/circle). Use radius with a background on a container or to clip
an image. Dimensions are logical pixels and scale with the desktop/widget.

Containers require a nonempty `children` array and accept `padding` and `spacing`
from 0 to 32 (both default 0). Use `expand: true` to take free space. Stack children
expand by default; their own `align` and `valign` position them.

### `column`

Places children vertically.

```json
{"type":"column","padding":16,"spacing":8,"children":[{"type":"text","text":"Focus"},{"type":"text","text":"25 minutes"}]}
```

### `row`

Places children horizontally.

```json
{"type":"row","spacing":8,"children":[{"type":"icon","name":"alarm-symbolic"},{"type":"text","text":"Ready"}]}
```

### `stack`

Overlays children; later children paint above earlier ones. Use child alignment to
place badges or labels.

```json
{"type":"stack","padding":8,"background":"primaryContainer","radius":"medium","children":[{"type":"icon","name":"alarm-symbolic","size":48,"align":"center","valign":"center"},{"type":"text","text":"1","align":"end","valign":"start"}]}
```

### `spacer`

Takes free space without content. It has no children.

```json
{"type":"row","children":[{"type":"text","text":"Left"},{"type":"spacer"},{"type":"text","text":"Right"}]}
```

### `text`

`text` is required plain text, including an empty string, at most 500 characters.
Markup is displayed literally. `style` is `display` (48), `headline` (32), `title`
(20), `body` (14, default), or `label` (12). `weight` is `regular` (default), `medium`,
or `bold`. `maxLines` is an integer 1–10 (default 10), with ellipsizing. Text defaults
to `onSurface`; `align` also controls text alignment.

```json
{"type":"text","text":"Time to focus","style":"title","weight":"medium","color":"onSurface","maxLines":2,"align":"center"}
```

### `icon`

Supply exactly one of `name` (a themed icon name, at most 255 characters, using
letters, digits, `_`, `.`, or `-`) and `file` (SVG/PNG). `size` is 12–96 (default 24).
`color` defaults to `primary` and tints symbolic themed icons; full-color images
keep their colors.

```json
{"type":"icon","name":"alarm-symbolic","size":32,"color":"primary"}
```

### `image`

`file` is required. Folder widgets use relative paths in their folder or under
`$XDG_CACHE_HOME/andromeda/widgets/<id>/`; the folder takes priority. Provider widgets
use local `file:///` URIs in their app data/cache roots described below. `fit` is
`contain` (default) or `cover`; `width` and `height` are optional values 1–2,048
(default 96). `radius` clips corners. Each image must be at most 10 MiB.

```json
{"type":"image","file":"images/tomato.png","fit":"contain","width":96,"height":96,"radius":"large"}
```

### `progress`

Required `value` is 0–1. `shape` is `linear` (default) or `circular`. `color` defaults
to `primary`; `track` defaults to `surfaceContainerHighest`.

```json
{"type":"progress","value":0.4,"shape":"circular","color":"primary","track":"surfaceContainerHighest"}
```

### `button`

Supply a nonempty `label` (at most 500 characters) and/or a themed `icon` (same name
rules as an icon node). `action` is required. `style` is `filled` (default), `tonal`,
or `text`. Prefer a visible label for accessibility. Buttons are inert in previews.

```json
{"type":"button","label":"Start","icon":"media-playback-start-symbolic","style":"tonal","action":{"type":"command","command":"start"}}
```

### `divider`

Draws a thin horizontal separator in `outlineVariant`. It has no children.

```json
{"type":"column","spacing":8,"children":[{"type":"text","text":"Today"},{"type":"divider"},{"type":"text","text":"One focus session"}]}
```

## Theme roles

Use role names, never literal colors. Roles follow the user's wallpaper, style,
contrast, and light/dark mode automatically. Pair fills with their matching `on...`
ink role, for example `primaryContainer` and `onPrimaryContainer`.

These reference swatches are hex values computed without a display from the
vendored Material color utilities through Andromeda's scheme builder using the
default fallback seed `#1b6ef3`, standard tonal-spot style, standard contrast, and
the 2025 phone color spec. Wallpaper-derived colors will differ. No screenshots or
swatch images are simulated here.

| Role | Light | Dark |
| --- | --- | --- |
| `primary` | `#4c5e8b` | `#b8c6ee` |
| `onPrimary` | `#f9f8ff` | `#323f60` |
| `primaryContainer` | `#b9cbff` | `#445274` |
| `onPrimaryContainer` | `#30436e` | `#dae3ff` |
| `secondary` | `#585f72` | `#c0c6dc` |
| `onSecondary` | `#f9f8ff` | `#394052` |
| `secondaryContainer` | `#dce2f9` | `#353b4d` |
| `onSecondaryContainer` | `#4b5164` | `#b8bfd5` |
| `tertiary` | `#6b5780` | `#edd8ff` |
| `onTertiary` | `#fff6ff` | `#5b4870` |
| `tertiaryContainer` | `#e1c8f8` | `#e1c8f8` |
| `onTertiaryContainer` | `#523f67` | `#523f67` |
| `error` | `#a83836` | `#fa746f` |
| `onError` | `#fff7f6` | `#490006` |
| `errorContainer` | `#fa746f` | `#871f21` |
| `onErrorContainer` | `#6e0a12` | `#ff9993` |
| `surface` | `#faf8fe` | `#0d0e12` |
| `surfaceDim` | `#d8d9e4` | `#0d0e12` |
| `surfaceBright` | `#faf8fe` | `#292c34` |
| `surfaceContainerLowest` | `#ffffff` | `#000000` |
| `surfaceContainerLow` | `#f3f3fa` | `#121318` |
| `surfaceContainer` | `#ededf6` | `#17191f` |
| `surfaceContainerHigh` | `#e7e7f1` | `#1d1f26` |
| `surfaceContainerHighest` | `#e1e2ed` | `#23262e` |
| `onSurface` | `#30323a` | `#e4e5f0` |
| `onSurfaceVariant` | `#5d5f68` | `#a9aab5` |
| `outline` | `#787a84` | `#73757f` |
| `outlineVariant` | `#b0b1bc` | `#454850` |

## Actions

| JSON | Behavior |
| --- | --- |
| `{"type":"open-app"}` | Opens the manifest's `app`, or the provider app. |
| `{"type":"open-uri","uri":"https://example.com"}` | Opens a URI. Only `https:`, `http:`, `mailto:`, and `file:` are accepted, case insensitive; at most 4,096 characters, with no CR/LF or NUL. |
| `{"type":"command","command":"start"}` | Runs the named manifest command. Declare it in `commands`. |
| `{"type":"refresh"}` | Runs the manifest command named `refresh`. |
| `{"type":"activate","id":"start"}` | Sends an action to a provider app. The nonempty ID is at most 128 characters. Folder widgets have no provider to receive it. |

A command button such as Start needs a corresponding command, for example
`"start": {"argv":["./timer.py","start"],"output":"layout"}`. A Pomodoro command can
store its deadline in its own cache, calculate remaining time, and print the next
layout on Start, Pause, or Refresh. Commands have no periodic callbacks. Use an app
provider when the widget needs to push live countdown updates.

The `activate` action's `id` is the `node_id` passed to the app; it need not match the
node's optional `id`. Layouts have no conditions, loops, substitutions, or script
hooks. Generate concrete text, values, visibility, and trees in your program.

## Limits and validation

A manifest or layout document is at most 256 KiB of UTF-8, including whitespace.
A layout has at most 200 nodes across all size variants, depth 12 (root depth 1),
and four image nodes per variant. File-backed icon nodes are still subject to the
10 MiB asset limit. A package has at most 500 ZIP entries, including directories,
and 20 MiB unpacked content. Symlinks, special files, absolute paths, `..`, duplicate
archive entries, and traversal outside the package are rejected.

The runtime drops invalid subtrees and records reasons. Valid siblings can remain;
an entirely unrenderable document shows an error card. The CLI treats any dropped
subtree or limit warning as a validation error so you can fix it before sharing.

Use [manifest.schema.json](manifest.schema.json) and
[layout.schema.json](layout.schema.json) in an editor supporting JSON Schema
2020-12. Unknown keys stay allowed. The layout schema is strict about every subtree.
For provider documents with image URIs, use its `$defs/providerDocument` schema
resource (`urn:andromeda:provider-layout`) instead of the package document root.

Schema validation complements `validate`: JSON Schema cannot inspect the filesystem,
compare a folder name to `id`, or count serialized UTF-8 bytes. It also has no sum
operator across recursive branches for total nodes or images. These checks stay in
the model and package helper. Depth and the finite span comparisons are checked in
both. Provider URI containment additionally depends on the installed app's roots.

Run the offline agreement and integration suite from the repository root:

```sh
gjs -m tools/widget-sdk-test.js
```

It uses a built-in 2020-12 subset validator, reports the model-only checks, and
requires no network, npm packages, Python `jsonschema`, display, or session bus.

## Install and develop

Open the desktop's widget panel and choose **Install widget**. Choose **Widget file**
to pick a `.andromeda-widget` archive or **Widget folder** to pick a widget folder.
Check the preview, author, version, and listed programs, then choose **Install**.
An existing ID offers **Replace version X**.
Choose its group and **Add** to place it on the desktop.

For a folder install, the install card includes **Developer mode**, off by default.
Turn it on to install a symlink to your source folder. Save edits to the manifest or
layout to see them after the directory monitor's brief debounce. Replacing the root
folder itself may require reopening the picker to rescan. Keep your source folder
at the same path. The widget's **About this widget** card says **Linked to <folder>**.
Developer mode is not offered for archives. Normal installs copy the files.

User widgets live under `$XDG_DATA_HOME/andromeda/widgets/` (normally
`~/.local/share/andromeda/widgets/`). System widgets can live under
`/usr/local/share/andromeda/widgets/` or `/usr/share/andromeda/widgets/`; user widgets
win on an ID collision. **Remove widget** in the picker's group menu removes a user
installation and its desktop instances. For a linked install it deletes only the
installed link and Andromeda's widget cache; your source remains intact. System
widgets are managed by their installer. Provider widgets are removed by uninstalling
their app; a saved desktop position can show an “isn't installed” placeholder.

Use **Refresh** in a widget's desktop menu when it declares a refresh command. Use
**About this widget** to inspect metadata, the installed/source path, and commands.
To inspect runtime errors:

```sh
journalctl -f -o cat /usr/bin/gnome-shell
```

## App providers over D-Bus

An installed app can declare up to eight widgets. Each widget ID matches
`[A-Za-z0-9_-]{1,32}` and has its own desktop-file group:

```ini
[Desktop Entry]
Type=Application
Name=Example Counter
Exec=gjs -m /absolute/path/provider.js
Icon=accessories-calculator-symbolic
DBusActivatable=true
X-Andromeda-Widgets=counter;

[X-Andromeda-Widget counter]
Name=Counter
Description=A counter from an app
Spans=2x1
MinSpans=2x1
MaxSpans=4x3
Preview=widgets/counter-preview.json
```

The file name could be `org.example.Counter.desktop`. `Name` is required and at most
40 characters; `Description` is optional and at most 120. Spans use `WxH`, with
coordinates 1–8; missing bounds use `Spans`, which defaults to `2x2`. The app must be
D-Bus activatable and own **`org.example.Counter`**, the desktop ID without `.desktop`.
Each declared widget appears under the app in the picker. Internal kind strings use
`p:<desktop id>/<widget id>`; instance IDs are opaque persistent strings.

`Preview` is optional and relative to the app data directory, typically
`/usr/share/org.example.Counter/`, its `/usr/local/share` or XDG data counterpart,
or a Flatpak's exported `share/`. It is a static layout document. Without one, the
picker shows the app icon without activating the provider.

For on-demand activation, also install a session service file such as
`$XDG_DATA_HOME/dbus-1/services/org.example.Counter.service`:

```ini
[D-BUS Service]
Name=org.example.Counter
Exec=/usr/bin/gjs -m /absolute/path/provider.js --gapplication-service
```

Use actual absolute paths for your installation. A Python provider uses the Python
interpreter instead. The sample installation script demonstrates path quoting.

### Protocol

Andromeda owns bus name `org.gnome.Andromeda.Widgets`, object
`/org/gnome/Andromeda/Widgets`, interface `org.gnome.Andromeda.Widgets1`.
All calls use the user's session bus.

| Method | Inputs | Result |
| --- | --- | --- |
| `Update` | `s instance`, `s layout_json` | No output. Push a complete layout for one instance. |
| `Invalidate` | `s widget` | No output. Ask Andromeda to call `GetLayout` for every active instance of this app's widget ID. |

The caller's unique bus name must currently own the instance's app bus name;
unauthorized updates fail with `AccessDenied`. Push only for instances Andromeda has
announced. At most one update per instance per second is applied immediately;
additional updates within that second coalesce to the latest one. More than 60
updates per minute from one app causes its updates to be ignored for 60 seconds.

The app implements `org.gnome.Andromeda.WidgetProvider1` at
`/org/gnome/Andromeda/WidgetProvider` on its own bus name:

| Method | Inputs | Result and purpose |
| --- | --- | --- |
| `GetLayout` | `s widget`, `s instance`, `(ii) spans`, `a{sv} config` | `s layout_json`. Called on add, relevant resize, theme change, or invalidation; 5-second timeout. `config["dark"]` is a boolean. |
| `Activate` | `s widget`, `s instance`, `s node_id`, `a{sv} params` | No output. Handles `activate` actions. `params["activation-token"]` contains the launch token; pass it to your toolkit when raising a window. Saved config and `dark` are also included. |
| `InstanceAdded` | `s widget`, `s instance`, `a{sv} config` | No output. Begin tracking an instance. Treat repeated announcements as idempotent. |
| `InstanceRemoved` | `s widget`, `s instance` | No output. Release instance state and subscriptions. |
| `Configure` (optional) | `s widget`, `s instance` | `a{sv} config`. Exporting it adds **Customize** to the desktop menu. Return saved settings when the dialog closes; later calls receive them. |

Return complete layout JSON, not a patch. The same vocabulary and limits apply.
Commands belong to folder manifests; app buttons normally use `activate` or
`open-app`/`open-uri`. Use `config["dark"]` for app-specific assets if necessary;
role colors already follow the theme. Providers must not depend on being started
just to display a cached instance.

The last valid provider layout is cached at
`$XDG_CACHE_HOME/andromeda/widgets/p/<instance>.json`. Login can render that cache
without starting the app. Missing uncached layouts and user actions can activate it.
If an app is unavailable, Andromeda keeps the last layout and retries on a later
user action. Add/remove notifications describe the provider's active subscription,
so tolerate reannouncements after a provider or Shell restart.

Images and file-backed icons in provider layouts use local `file:///` URIs under
the app's data directory, `$XDG_CACHE_HOME/<app id>/`, or, for a Flatpak,
`~/.var/app/<app id>/cache/`. They must resolve inside an allowed root; remote hosts,
queries, fragments, and traversal are not allowed. Use exported host-visible paths.

### GJS provider example

The runnable [minimal.js](samples/provider/minimal.js) uses Gio.Application, owns
`org.example.Counter`, implements the four required methods, and pushes a new
layout after each button click. Save this common interface as `provider.xml` beside
either example:

```xml
<node><interface name="org.gnome.Andromeda.WidgetProvider1">
  <method name="GetLayout">
    <arg type="s" direction="in"/><arg type="s" direction="in"/>
    <arg type="(ii)" direction="in"/><arg type="a{sv}" direction="in"/>
    <arg type="s" direction="out"/>
  </method>
  <method name="Activate">
    <arg type="s" direction="in"/><arg type="s" direction="in"/>
    <arg type="s" direction="in"/><arg type="a{sv}" direction="in"/>
  </method>
  <method name="InstanceAdded">
    <arg type="s" direction="in"/><arg type="s" direction="in"/>
    <arg type="a{sv}" direction="in"/>
  </method>
  <method name="InstanceRemoved">
    <arg type="s" direction="in"/><arg type="s" direction="in"/>
  </method>
</interface></node>
```

```js
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';

const xmlFile = Gio.File.new_for_uri(import.meta.url).get_parent().get_child('provider.xml');
const xml = new TextDecoder().decode(xmlFile.load_contents(null)[1]);
const counts = new Map();
function layout(instance) {
    return JSON.stringify({format: 1, layouts: {'2x1': {
        type: 'row', padding: 12, spacing: 8, children: [
            {type: 'text', text: String(counts.get(instance) ?? 0), style: 'headline'},
            {type: 'button', label: '+', action: {type: 'activate', id: 'plus'}},
        ],
    }}});
}
const Counter = GObject.registerClass(class Counter extends Gio.Application {
    _init() { super._init({application_id: 'org.example.Counter'}); }
    vfunc_dbus_register(connection, path) {
        if (!super.vfunc_dbus_register(connection, path)) return false;
        this.exported = Gio.DBusExportedObject.wrapJSObject(xml, {
            GetLayout: (_widget, instance, _spans, _config) => layout(instance),
            InstanceAdded: (_widget, instance, _config) => {
                if (!counts.has(instance)) { counts.set(instance, 0); this.hold(); }
            },
            InstanceRemoved: (_widget, instance) => { if (counts.delete(instance)) this.release(); },
            Activate: (_widget, instance, id, _params) => {
                if (id !== 'plus') return;
                counts.set(instance, (counts.get(instance) ?? 0) + 1);
                connection.call('org.gnome.Andromeda.Widgets', '/org/gnome/Andromeda/Widgets',
                    'org.gnome.Andromeda.Widgets1', 'Update',
                    new GLib.Variant('(ss)', [instance, layout(instance)]), null,
                    Gio.DBusCallFlags.NO_AUTO_START, 5000, null, (bus, result) => {
                        try { bus.call_finish(result); } catch (error) { console.warn(error.message); }
                    });
            },
        });
        this.exported.export(connection, '/org/gnome/Andromeda/WidgetProvider');
        return true;
    }
    vfunc_dbus_unregister(connection, path) {
        this.exported?.unexport(); this.exported = null;
        super.vfunc_dbus_unregister(connection, path);
    }
    vfunc_activate() { print('Add Counter from the widget panel.'); }
});
new Counter().run(ARGV);
```

This example changes only widget data and does not raise a window, so it does not
consume the activation token. The [GTK counter app](samples/provider/app.js) adds
multiple sizes and a **Customize** dialog for step size.

### Python provider example

Python uses PyGObject (`gi`) and the same `provider.xml`. The runnable
[provider.py](samples/provider/provider.py) implements the same counter behavior.
Run either example for a given bus name, not both at once.

```python
import json
from pathlib import Path
import sys
from gi.repository import Gio, GLib

XML = (Path(__file__).parent / 'provider.xml').read_text()

class Counter(Gio.Application):
    def __init__(self):
        super().__init__(application_id='org.example.Counter')
        self.counts = {}

    def layout(self, instance):
        return json.dumps({'format': 1, 'layouts': {'2x1': {
            'type': 'row', 'padding': 12, 'spacing': 8, 'children': [
                {'type': 'text', 'text': str(self.counts.get(instance, 0)), 'style': 'headline'},
                {'type': 'button', 'label': '+', 'action': {'type': 'activate', 'id': 'plus'}}]}}})

    def do_dbus_register(self, connection, path):
        if not Gio.Application.do_dbus_register(self, connection, path):
            return False
        info = Gio.DBusNodeInfo.new_for_xml(XML).interfaces[0]
        self.registration = connection.register_object(
            '/org/gnome/Andromeda/WidgetProvider', info, self.call, None, None)
        return True

    def do_dbus_unregister(self, connection, path):
        connection.unregister_object(self.registration)
        Gio.Application.do_dbus_unregister(self, connection, path)

    def call(self, connection, _sender, _path, _interface, method, parameters, invocation):
        args = parameters.unpack()
        instance = args[1]
        if method == 'GetLayout':
            invocation.return_value(GLib.Variant('(s)', (self.layout(instance),)))
            return
        if method == 'InstanceAdded' and instance not in self.counts:
            self.counts[instance] = 0
            self.hold()
        elif method == 'InstanceRemoved' and instance in self.counts:
            del self.counts[instance]
            self.release()
        elif method == 'Activate' and args[2] == 'plus':
            self.counts[instance] = self.counts.get(instance, 0) + 1
            connection.call('org.gnome.Andromeda.Widgets', '/org/gnome/Andromeda/Widgets',
                            'org.gnome.Andromeda.Widgets1', 'Update',
                            GLib.Variant('(ss)', (instance, self.layout(instance))), None,
                            Gio.DBusCallFlags.NO_AUTO_START, 5000, None, self.pushed)
        invocation.return_value(GLib.Variant('()', ()))

    def pushed(self, connection, result):
        try:
            connection.call_finish(result)
        except GLib.Error as error:
            print(error.message, file=sys.stderr)

    def do_activate(self):
        print('Add Counter from the widget panel.')

Counter().run(sys.argv)
```

### Flatpak permissions

Include `--talk-name=org.gnome.Andromeda.Widgets` in the app's finish arguments.
The app must also own its own bus name: the desktop ID without `.desktop`, for
example `org.example.Counter`. Flatpak normally grants ownership of the application
ID automatically; if your packaging uses another allowed name, configure its
`--own-name=...` permission explicitly. Owning an unrelated name does not authorize
updates for this app's instances. No permission to execute code in the Shell is
needed. Export the desktop declaration and static preview with the app.

## Samples

- [Hello](samples/com.andromeda.sample.Hello/README.md): two sizes, themed icon, text, and a URL button.
- [Uptime](samples/com.andromeda.sample.Uptime/README.md): an event-driven POSIX shell command with a Refresh button.
- [Disk](samples/com.andromeda.sample.Disk/README.md): three sizes, circular and linear progress, and theme roles.
- [Counter provider](samples/provider/README.md): a GTK app with push updates, plus minimal GJS and Python providers.

`tools/widget-samples/pack.sh` rebuilds the bundled Hello archive under
`docs/widgets/samples/`. Try linked-folder edits, resizing, light/dark changes,
refreshing, removing, and reinstalling. Screenshots are omitted; the picker renders
real previews from the sample layouts.
