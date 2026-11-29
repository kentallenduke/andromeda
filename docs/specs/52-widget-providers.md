# 52 — Third-party widgets, part 2: app providers over D-Bus

Status: spec, 2026-11-13. Not built. Depends on spec 51 (vocabulary, renderer, registry, picker
rows). Part 3 is spec 53.

## Why

Spec 51 widgets are folders the user installs; their logic is a command run on add/unlock/click.
Real apps (a music player, a to-do app, a Flatpak) want to ship widgets with the app and push live
updates without a command or a timer. Same vocabulary and renderer; only the source changes.

## Declaring widgets (no install step)

An app declares widgets in its `.desktop` file; installing the app (RPM, Flatpak export) is the
install. Keys (ignored by everything but Andromeda):

```ini
[Desktop Entry]
Name=Tasks
DBusActivatable=true
X-Andromeda-Widgets=today;list

[X-Andromeda-Widget today]
Name=Today's tasks
Description=What's due today
Spans=2x2
MinSpans=2x1
MaxSpans=4x4
Preview=widgets/today-preview.json
```
- `X-Andromeda-Widgets`: ids (`[A-Za-z0-9_-]{1,32}`), max 8 per app. Each needs a group.
- `Preview` (optional): a layout document path relative to the app's data dir
  (`/usr/share/<app id>/`, or the Flatpak's exported `share/`), used by the picker before the app
  ever ran. No preview → a placeholder card with the app icon.
- Kind: `p:<desktop id>/<widget id>`. Grouped in the picker under the app (icon via IconPlate).
- Read with `Gio.DesktopAppInfo` from `Shell.AppSystem`'s `installed-changed` (no extra file
  monitors). The app must be `DBusActivatable=true`; its bus name is the desktop id without
  `.desktop`.

## Protocol

Andromeda owns `org.gnome.Andromeda.Widgets` on the session bus, object `/org/gnome/Andromeda/Widgets`,
interface `org.gnome.Andromeda.Widgets1`:
- `Update(s instance, s layout_json)` — a provider pushes a new layout document for one of its
  instances. The caller's unique name must currently own the instance's app bus name, otherwise
  `AccessDenied`.
- `Invalidate(s widget)` — "all instances of this widget id are stale": Andromeda calls
  `GetLayout` for each.

The app implements `org.gnome.Andromeda.WidgetProvider1` at `/org/gnome/Andromeda/WidgetProvider`
on its own bus name (activated on demand):
- `GetLayout(s widget, s instance, (ii) spans, a{sv} config) → (s layout_json)` — called when an
  instance is added, resized across spans, the theme changes light/dark (passed as
  `config["dark"]`), or after `Invalidate`. 5 s timeout.
- `Activate(s widget, s instance, s node_id, a{sv} params)` — a node with
  `"action": {"type": "activate", "id": "…"}` was clicked (new action type for providers; spec 51's
  actions still work). The app may raise a window; Andromeda passes an activation token in
  `params["activation-token"]` (from `global.create_app_launch_context`) so focus-stealing prevention
  lets it.
- `InstanceAdded(s widget, s instance, a{sv} config)` / `InstanceRemoved(s widget, s instance)` —
  so an app knows what to keep updated. Instance ids are opaque random strings stored in the
  desktop item's config.
- Optional `Configure(s widget, s instance) → (a{sv} config)`: if the provider exports it (checked
  by introspection once), the item menu shows **Customize** and the result is saved in the item's
  config and passed back to every later call.

## Rules

- **Rate limit:** at most 1 `Update` per instance per second honored immediately; extra updates in
  that second are coalesced into the last one, applied when the second ends (one GLib timeout per
  instance, only while updates are arriving: not a poll). More than 60 per minute from one app →
  ignore that app's updates for 60 s and log once.
- **Same limits as spec 51** (200 nodes, depth 12, 256 KB, roles only). Images come as `file://`
  URIs inside the app's data dir, `$XDG_CACHE_HOME/<app id>/`, or for Flatpaks
  `~/.var/app/<app id>/cache/`; anything else is dropped.
- **Cache:** the last layout per instance is written to `~/.cache/andromeda/widgets/p/<instance>.json`
  so the desktop renders instantly at login without activating any app. Apps are activated (D-Bus
  autostart) only when an instance needs a layout it has no cache for, or on user actions.
  Never activate providers for preview-less picker entries.
- **App gone:** uninstalled app → its instances show spec 51's "isn't installed" placeholder; app
  not answering → keep the cached layout, retry on next user action.
- **Flatpak:** the app needs `--talk-name=org.gnome.Andromeda.Widgets` and its own name owned (always
  true). Document both in spec 53.
- **Picker Remove** does not apply to provider widgets (uninstall the app instead); the group row
  shows the app name, no overflow menu.

## Code

- `lib/widgets/providers.js`: desktop-file scan, D-Bus export of `Widgets1` (owner name acquired in
  `enable()`, released in `disable()`), proxies to providers (`Gio.DBusProxy` with
  `DO_NOT_AUTO_START` except where activation is wanted), the rate limiter, the cache.
- Registry (`lib/widgets/thirdParty.js` from spec 51) merges provider definitions; the renderer is
  unchanged except the `activate` action.
- `docs/widgets/samples/provider/`: a sample GTK4 app (`org.andromeda.SampleCounter`, gjs) with a
  .desktop file, a counter widget, `Activate` on +/− buttons, `Configure` for a step size, and a
  `run.sh` that installs it into the nested shell's private data dir.

## Checks

- Unit: desktop key parsing, kind ids, sender ownership check, rate limiter (fake clock), cache
  read/write, Update size limits, image path whitelist.
- Nested (labeled wallpaper "52 widget providers"): sample counter app — add from the picker, click
  +/−, resize across layouts, light/dark, log out of the nested shell and back (cache renders before
  the app starts), uninstall app → placeholder.
