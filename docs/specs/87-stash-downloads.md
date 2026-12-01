# 87 Downloads in progress in Stash

User request 2026-11-28: Stash (Tote) should show downloads while they run, with a progress
bar like ChromeOS's Tote, for browser downloads (Brave/Chrome and Firefox, through an Andromeda
browser extension) and for files received over Swoop Share.

Until now Stash only listed a download after it finished (the Downloads folder monitor), and
ignored partial files.

Three parts, one commit each, in this order:

- **A** Stash model + UI for in-progress items, the D-Bus entry for other processes, and Swoop
  Share receives. No browser code.
- **B** The browser extension (Chromium family + Firefox), its native messaging host, and the
  setup row in preferences.
- **C** A fallback without any browser extension: partial files in Downloads show as
  in-progress rows without a known total.

Files: `features/tote.js`, new `lib/toteDownloads.js`, `features/quickShare.js`, `stylesheet.css`,
(B) new `browser/`, `stash-browser-host.js`, `lib/browserDownloads.js`, `lib/browserHost.js`,
`prefsPages.js`, `lib/uninstall.js`, packaging lists.

## What the user sees

**Downloads section.** Items in progress come first in the existing **Downloads** block, newest
first, followed by finished downloads; the block shows at most 4 rows in total (in-progress rows
win). A row in progress:

- Same row shape and grouping as a file row (`chromeos-tote-row`, first/last/only radii), but
  `min-height: 56px` instead of the fixed height, so two text lines fit with Large Text.
- 24 px file-type icon (from the name's content type; the generic file icon when unknown).
- Text column: name (14 500, middle ellipsis), then a status line (12, the secondary text color
  the prompt uses), then a progress bar: 4 px tall, radius 2, full width of the text column,
  4 px above it; track = text color at 16%, fill = accent.
- Status line text, with sizes from `GLib.format_size`:
  - known total: `12.4 MB of 50.0 MB · Brave`
  - unknown total: `12.4 MB · Firefox`
  - paused: `Paused · 12.4 MB of 50.0 MB`
  - Swoop Share: `From Pixel 9 · 12.4 MB of 50.0 MB`
  - failed (shown for 5 s, then the row goes): `Download failed`, in the error color, bar hidden.
- Unknown total: the bar is indeterminate, a 30%-wide segment that slides back and forth
  (1.2 s each way), running only while the row is mapped; with animations off it is a full-width
  fill at 35% opacity.
- At the end of the row, in place of the pin button, up to two 36 px circle buttons (the
  clipboard × button's look): Pause or Resume (`andromeda-pause-symbolic` /
  `andromeda-play-symbolic`) when the source allows it, and Cancel (`andromeda-cancel-symbolic`).
  Accessible names `Pause download`, `Resume download`, `Cancel download`. Always visible, not
  hover-only.
- The row body is not a button, is not draggable and has no context menu. Its accessible name is
  the file name plus the status line.
- When a download finishes its row goes and the finished file takes the same place as a normal
  row (through the existing recent-file path, with the existing glow and tray preview drop).

**Top bar button.** While at least one item is in progress:

- The Stash button shows even when there is nothing pinned or recent.
- A progress ring is drawn around the newest tray preview slot: a 22 px circle (tile color) with a
  14 px `folder-download-symbolic` icon joins the previews as the newest one, with a 2 px accent
  ring over a 2 px track (text color at 20%) on its edge. With previews off, the same ring is
  drawn around the plain Stash icon instead (no extra circle).
- The ring shows the sum of received bytes over the sum of totals for the items with a known
  total. If no item has a known total it is a full ring at 35% opacity (no animation in the bar).
- The button's accessible name gains `, 1 download in progress` / `, 3 downloads in progress`.

Nothing in progress is saved to GSettings. No sound and no notification (the browser and Swoop
Share already have theirs).

## Part A

### `lib/toteDownloads.js` (pure logic, no St, unit-tested)

- `normalizeDownload(raw)` returns a clean item or `null`:
  `{id, name, path, received, total, state, canPause, canResume, canCancel, origin, mime,
  partialSuffix}`.
  - `id`: non-empty string, at most 64 chars. `name`: required after cleaning (control characters
    removed, at most 255 chars, path separators replaced by `_`). `path`: `''` or an absolute path
    with no NUL (at most 4096). `received`/`total`: finite numbers ≥ 0, floored; `total` 0 means
    unknown; `received` is clamped to `total` when the total is known.
  - `state`: `active`, `paused`, `done` or `failed`; anything else rejects the item.
  - `origin`: label, at most 64 chars, control characters removed. `mime`: optional string.
    `partialSuffix`: `''`, `.crdownload` or `.part` (Part C uses it).
- `DownloadStore`: `setSource(key, items, actions = null)` replaces one source's snapshot (at most
  32 items per source, 8 sources; more are dropped), `removeSource(key)`, `items()` (all items,
  newest first by the time the store first saw each `key/id`), `summary()` (`{count, fraction}` over
  `active`/`paused` items, `fraction` null when no total is known), `act(key, id, action)` calling
  the source's `actions`, and a `changed` callback that fires only when something visible changed.
  It reports separately whether the *set* of rows changed (ids, state, the hidden paths below) or
  only numbers did, so the feature can update in place.
- `hiddenUris()`: the `file://` URIs of the paths of `active`/`paused` items. Stash leaves those
  out of the Downloads rows and the tray previews while they download (Firefox creates the final
  file as an empty placeholder when a download starts; an overwrite keeps the old file's row out
  until the new one is complete). `_recent` itself is not edited.
- `downloadStatus(item)` returns the status line above.
- In-process sources: `setToteDownloadSink(fn)` and
  `publishToteDownloads(source, items, actions)`, which is a no-op while no sink is set.

### `features/tote.js`

- Owns a `DownloadStore`, sets the sink in `enable()` and clears it in `disable()`.
- D-Bus, on the existing object and interface:
  ```xml
  <method name="SetDownloads">
    <arg type="s" direction="in" name="source"/>
    <arg type="aa{sv}" direction="in" name="downloads"/>
  </method>
  <signal name="DownloadAction">
    <arg type="s" name="source"/><arg type="s" name="id"/><arg type="s" name="action"/>
  </signal>
  ```
  - Dict keys: `id` s, `name` s, `path` s, `received` and `total` any of t, u, x, i or d (a
    negative or non-finite value drops the item), `state` s,
    `can-pause` b, `can-resume` b, `can-cancel` b, `origin` s, `mime` s, `partial-suffix` s.
    Unknown keys are ignored; a bad item is dropped, not the whole call.
  - Implement it as `SetDownloadsAsync(params, invocation)` to read the sender. The store key is
    `<sender unique name>\n<source>`; `source` is at most 64 chars. Watch each sender with
    `Gio.bus_watch_name_on_connection`; when it vanishes, remove its sources and unwatch.
    An empty array removes the source (and the watch once the sender has none left).
  - Pause/Resume/Cancel on a D-Bus item emits `DownloadAction` to that sender only
    (`connection.emit_signal(sender, ...)`), with `action` = `pause`, `resume` or `cancel`.
- A `done` item with a `path`: call the existing `_add(Gio.File.new_for_path(path), 'download')`
  once per `key/id` (it validates the file and dedupes by URI), whatever the folder. The row stays,
  with a full bar, until the URI is in `_recent` or the source drops the item.
- Progress updates must not go through `_refresh()` (it closes the context menu and reconciles
  every row). Only a change in the set of rows or hidden URIs queues a refresh; number changes
  update the existing row's status label, bar fraction, buttons and the tray ring in place.
- The bar is an actor that allocates its fill child from the fraction in `vfunc_allocate` (or a
  layout manager). No inline width style per update, no sizing from `notify::width`.
- The indeterminate animation and any timeline stop when the row unmaps (`notify::mapped`) and
  on destroy; nothing ticks while the menu is closed.
- `_panel.visible` and the Downloads block's visibility count in-progress items.
- All sizes set from JS are multiplied by `scale_factor`; ring geometry is rounded to whole px.
- `disable()` removes the sink, the name watches, the store and every timeline.

### `features/quickShare.js`

- For an incoming transfer of kind `files`, once it is accepted and `transferring`, publish it as
  source `swoop-share`: `id` = transfer id, `name` = the file's name for one file or `N files`,
  `received`/`total` from `quickShareReceiveProgress`, `origin` = `From <device name>` (the status
  line uses the origin as given for this source: `From Pixel 9 · 12.4 MB of 50.0 MB`),
  `canCancel: true`, `mime` = the content type the notification uses.
- A terminal state removes it from the snapshot. The received files reach Stash through the
  Downloads monitor as they do today; do not add them a second time.
- Cancel from Stash runs the same code as the receive notification's Cancel action (one shared
  method, so `userCanceled` and the notification stay right).
- On feature disable publish an empty snapshot.
- Outgoing sends and text/link receives are not shown.

### Tests and probe (A)

- `tools/tote-downloads-test.js` (`gjs -m`, added to `tools/run-unit-tests.sh`): normalization
  (every reject and clamp above), store snapshots, limits, ordering, `summary()` (known, mixed and
  unknown totals), hidden URIs, row-set versus number-only change reports, status lines, the
  sink no-op.
- Extend `tools/quick-share-test.js` for the published snapshot (accepted transfer, progress,
  terminal states, cancel from Stash, disable).
- Probe step `toteDownloads` (in `tools/probe/probe-ext/extension.js`, listed in
  `tools/probe/coverage.json` under `tote`): call `SetDownloads` on the session bus with one item
  at 40%, one with unknown total and one paused; open Stash; assert three rows with the expected
  status text, the bar fill width within 1 px of 40% of its track, the tray ring present, the
  button visible with no pins or recents; send `done` with a real temp file and assert the row
  becomes a normal file row; send an empty array and assert the block and ring go; press Cancel
  and assert a `DownloadAction` arrives. `PROBE_MODE=shots` saves `tote-downloads.png` (menu open).
  Run it at scale 1, 1.667 and 2.

## Part B

User decisions 2026-11-28: the extension is called **Andromeda Stash**; Firefox gets the full
integration although the user's Firefox is the Flathub Flatpak (`org.mozilla.firefox`, 161.0),
whose build refuses unsigned add-ons everywhere (`MOZ_UNSIGNED_APP_SCOPE`/`SYSTEM_SCOPE` and
`MOZ_ALLOW_ADDON_SIDELOAD` all false) and whose sandbox can only talk to listed bus names. So:
the add-on is signed by Mozilla as an *unlisted* add-on, a small host runs inside Firefox's
sandbox, and one Flatpak override lets Firefox reach one Stash bus name only.

### The Stash bus name (changes Part A)

A Flatpak `--talk-name` exposes every object on the connection that owns the name, and the Shell's
main connection carries `org.gnome.Shell` and much more. So the browser entry moves off it:

- The Tote feature opens its own session-bus connection in `enable()`
  (`Gio.DBusConnection.new_for_address` with
  `Gio.dbus_address_get_for_bus_sync(Gio.BusType.SESSION, null)` and
  `AUTHENTICATION_CLIENT | MESSAGE_BUS_CONNECTION`, async), owns
  `io.github.kentallenduke.Andromeda.Stash` on it (`Gio.bus_own_name_on_connection`, flags NONE:
  no replacement) and exports only this, at `/io/github/kentallenduke/Andromeda/Stash`:
  ```xml
  <interface name="io.github.kentallenduke.Andromeda.Stash1">
    <method name="SetDownloads">
      <arg type="s" direction="in" name="source"/>
      <arg type="aa{sv}" direction="in" name="downloads"/>
    </method>
    <signal name="DownloadAction">
      <arg type="s" name="source"/><arg type="s" name="id"/><arg type="s" name="action"/>
    </signal>
  </interface>
  ```
  Same semantics as Part A's methods (sender watches on this connection, unicast actions).
- `SetDownloads` and `DownloadAction` leave the `org.gnome.Shell.Extensions.Andromeda.Tote`
  interface (Pin/Unpin stay). The `toteDownloads` probe step calls the new name.
- `disable()` unexports, unowns, unwatches and closes the connection (`close` async; a pending
  `new_for_address` is cancelled and its result closed if it still arrives).
- Each sender may hold at most 8 sources and each call at most 32 items (Part A limits), and calls
  from one sender are taken at most 10 times a second (more are answered and dropped), so a
  compromised browser can't flood the Shell.

### Browser extension (`browser/`)

One background script for both families, no UI, no content scripts, no host permissions.

- `browser/background.js`, `browser/manifest.chromium.json` (MV3, `background.service_worker`,
  `minimum_chrome_version` 116, the `key` below), `browser/manifest.firefox.json` (MV2,
  persistent `background.scripts`, `browser_specific_settings.gecko`:
  `id` `andromeda-stash@kentallenduke.github.io`, `strict_min_version` `140.0` (the first release with `data_collection_permissions`; current ESR),
  `data_collection_permissions: {required: ["none"]}`), icons 48/96/128 from the Andromeda icon.
  Both manifests carry the same `version` (start at `1.0.0`; every change to `browser/` bumps it,
  because Mozilla signs each version once).
- Permissions: `downloads`, `nativeMessaging`. Name `Andromeda Stash`; description
  `Shows this browser's downloads in Andromeda's Stash while they are in progress.`
- Chromium `key` (fixes the extension ID to `capgaddkbamplhgooopknikmbilgjdgd`):
  `MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAqvlILoqIIOrcrWheLq0MPgpBXHIjMJ5AQRpalT/e9MjS4a9riHuJAvCRHHrsq7P85LsXK3v7EA5Mq2GAlQbxZbH2+a5OTjKBjaqeXcmidSzUYKSFC4EylMj0OakPIs1UMhl8Wz/AG0cyOvFukbTHce+LsgvxP1NZBIV5LW5lVi+tOqR1U+yizREZxvAIKwe6AX1jG9xg/Ai+sVGayyzSN34yoxSqYzVv412vwIVs72oxe9ylwqgbhoDIP6P5/X+S1OKMwAc7BWCLFVEqXnfcmlggG1aXZvAXIbsw3M95wAbP8hQdd9nSmtK8/EWxWtiQvNw9JM2xvLBW5mSyalZEcwIDAQAB`
- Behavior (`const api = globalThis.browser ?? globalThis.chrome`, promises only):
  - On startup and on `downloads.onCreated` / `onChanged` / `onErased`, sync: search
    `{state: 'in_progress'}`, add the items that finished in the last 5 s (`complete` →
    `done`; `interrupted` → `failed`, except `USER_CANCELED`, which is dropped at once), and post
    `{type: 'downloads', items}` to the native port.
  - Item: `id` (string of the download id), `name` (basename of `filename`, else the last path
    segment of `finalUrl`/`url` decoded, else `Download`), `path` (`filename`), `received`
    (`bytesReceived`), `total` (`totalBytes` when > 0, else 0), `state` (`paused` when `paused`),
    `canPause` (in progress and not paused), `canResume` (`paused && canResume`), `canCancel`,
    `mime`. The URL itself is never sent.
  - While something is in progress and not paused, sync again every second (the API has no byte
    progress event). No timer otherwise.
  - The port (`connectNative('io.github.kentallenduke.andromeda_stash')`) opens on the first
    item and closes after the first empty snapshot is posted, so the host only runs during
    downloads (and the open port keeps the MV3 worker alive meanwhile).
  - Messages in: `{type: 'action', id, action}` → `downloads.pause` / `resume` / `cancel`
    (errors ignored); `{type: 'unavailable'}` → close the port and try again on the next download
    event, at most once a minute.
  - Port disconnect with downloads still running: retry after 5 s, then once a minute.

### Native hosts

Both hosts speak the same protocol; the Shell can't tell them apart except by `origin`.

- `lib/browserDownloads.js` (pure, unit-tested): native-messaging framing (4-byte little-endian
  length + UTF-8 JSON; reject frames over 256 KiB), a streaming decoder for partial reads, message
  validation (reusing `normalizeDownload`), and `browserFor(exeBasename, args, flatpakId)` →
  `{label, family, partialSuffix}`: `brave*` → Brave, `chrome*`/`google-chrome*` → Chrome,
  `chromium*` → Chromium, `msedge*`/`microsoft-edge*` → Edge, `vivaldi*` → Vivaldi,
  `firefox*`/`librewolf*`/`zen*` or `flatpakId` `org.mozilla.firefox` → Firefox (`.part`); the
  Chromium family uses `.crdownload`; unknown → `Browser` with the family from the arguments
  (Chromium passes `chrome-extension://<id>/`, Firefox passes the manifest path and the add-on ID).
- **System host** `stash-browser-host.js` (top level, run with `gjs -m`; it never imports
  St/Clutter/Shell), for browsers installed on the system: reads frames from stdin
  asynchronously, and for each `downloads` message calls `SetDownloads` on
  `io.github.kentallenduke.Andromeda.Stash` (no auto-start, 2 s timeout, at most one call in
  flight; a newer snapshot replaces a queued one) with source `<label>:<parent pid>`, setting
  `origin` to the label and `partial-suffix`. The parent's executable comes from
  `/proc/<ppid>/exe`. It subscribes to `DownloadAction` and forwards its own
  source's actions as `{type: 'action', ...}`. On stdin EOF it sends an empty snapshot (best effort)
  and exits. It never writes anything but frames to stdout.
- **Sandbox host** `browser/stash-sandbox-host.py`, for Flatpak Firefox. It runs inside Firefox's
  sandbox, where the Freedesktop runtime has `python3` but no PyGObject or gjs. Python
  standard library only, started as `python3 -I`. Same behavior as the system host, with:
  - One persistent session-bus connection for the host's whole life, because Stash keys sources by
    the sender's connection and sends actions to it (a `gdbus call` per snapshot would drop every
    row when its connection closes, and a separate `gdbus monitor` never receives unicast
    actions). The runtime has no D-Bus library for Python, so the host carries a minimal client
    (`browser/stashbus.py`, standard library only, imported by the host; both ship): connect to the
    `unix:path=` in `DBUS_SESSION_BUS_ADDRESS` (inside the sandbox the proxy socket), SASL
    `EXTERNAL` with the uid in hex, `BEGIN`, `Hello`; marshal little-endian method calls with the
    header fields the spec requires (path, interface, member, destination, signature) and a
    `(saa{sv})` body whose values are `s`, `t` and `b` only; read messages, match replies by serial,
    surface `ERROR` replies by name, and pass `SIGNAL` messages whose sender is the owner of the
    Stash name, path, interface and member match `DownloadAction` and body is `(sss)` for its own
    source. Unicast signals reach the destination without a match rule; also `AddMatch` for
    `NameOwnerChanged` of the Stash name (see "replay" below). Reject any message over 1 MiB,
    any header it doesn't understand is skipped by its signature, and a malformed message ends the
    host (Firefox restarts it on the next download event).
  - Calls: at most one in flight, latest snapshot wins, paced as below.
  - Label from `browserFor('', argv, FLATPAK_ID)`; source `<label>:flatpak:<pid>`.

### Both hosts: pacing and replay

- Pacing: a host sends at most 4 snapshots a second (well under the Shell's 10 per sender) and
  always delivers the newest one when the window clears, so a final state change (the last active
  download paused) is never lost.
- Replay: each host keeps its latest snapshot and watches the Stash bus name; when the name gets a
  new owner (Stash re-enabled after unlock, or Andromeda restarted) it sends that snapshot again.
  A successful call or an owner notification establishes that Stash was available. After that,
  `ServiceUnknown` and `NameHasNoOwner` leave the host connected and waiting for the next owner.
  Before the first owner, either error causes `{type: 'unavailable'}` and exit. `AccessDenied`
  (such as a missing Flatpak override) always causes `{type: 'unavailable'}` and exit.
  The watch goes when the host exits.
- The Shell checks the sender's rate before unpacking anything and unpacks at most 32 items of a
  snapshot (`SetDownloads` handles the raw `GLib.Variant` arguments).
- `background.js` uses a one-shot `alarms` alarm (not `setTimeout`) for the one-minute reconnect,
  so an idle MV3 worker that Chromium stopped still retries; the `alarms` permission is added to both
  manifests. The 5 s retry and the 1 s progress sync stay timers (the worker is alive then).
  Once the snapshot is empty, the browser clears the disconnect alarm and resets its back-off.
  An explicit `unavailable` uses its own one-minute alarm, which stays scheduled through an empty snapshot.

### Automatic install

User request 2026-11-28: the browser extension is installed automatically when Andromeda is
installed. Nothing asks the user to load, add or allow anything. Checked on this machine:
Brave Origin 1.100.59 installs a CRX named by `/usr/share/chromium/extensions/<id>.json` (or
`<install dir>/extensions/`) silently and enabled, also into a profile that already existed; Flatpak
Firefox 161 mounts a per-user `~/.local/share/flatpak/extension/org.mozilla.firefox.systemconfig/x86_64/stable/`
at `/app/etc/firefox` and applies `policies/policies.json` from there.

**Packaged files** (spec 80: `meson.build`, `packaging/andromeda.spec` `%files`,
`tools/package-test.sh`; all root:root 0644 unless noted):

| File | For |
|---|---|
| `/usr/libexec/andromeda/andromeda-stash-host` (0755): `#!/bin/sh` exec `gjs -m <extension dir>/stash-browser-host.js "$@"` | system host |
| `/usr/share/andromeda/browser/andromeda-stash.crx` | Chromium family |
| `/usr/share/chromium/extensions/capgaddkbamplhgooopknikmbilgjdgd.json` and `/usr/share/google-chrome/extensions/capgaddkbamplhgooopknikmbilgjdgd.json`: `{"external_crx": "/usr/share/andromeda/browser/andromeda-stash.crx", "external_version": "<version>"}` | Brave, Chromium and other non-Google builds; Chrome |
| `io.github.kentallenduke.andromeda_stash.json` (`allowed_origins` as below, `path` `/usr/libexec/andromeda/andromeda-stash-host`) in `/etc/chromium/native-messaging-hosts/` and `/etc/opt/chrome/native-messaging-hosts/` | Chromium-family host lookup |
| the same name with `allowed_extensions` in `%{_libdir}/mozilla/native-messaging-hosts/` | system Firefox host lookup |
| `/usr/share/mozilla/extensions/{ec8030f7-c20a-464f-9b0e-13a3a9e97384}/andromeda-stash@kentallenduke.github.io.xpi` | system Firefox (asks once to enable it; Firefox's own rule for system add-ons) |

Removing the package removes the JSON, so Chromium removes the extension itself. The version in
the JSON comes from `browser/manifest.chromium.json` at build time; a newer CRX with a higher version
updates the installed one at the browser's next start.

**At enable, per user** (`lib/browserHost.js` `syncBrowserHosts(extensionPath)`, GJS without
St/Clutter/Shell; the Tote feature runs it from `enable()` in the user session, idle + async,
writing a file only when its content differs and preserving foreign files; pattern
`lib/toteScripts.js`): resolve `GLib.get_home_dir()` once per sync with cancellable async queries,
following symlinks in the home path itself (for example `/home` → `/var/home`). Skip symlinks in
managed paths, including their ancestors inside the resolved home. Warn once per skipped symlink
path on each enable, without logging the path.

- **Flatpak Firefox**, when `~/.var/app/org.mozilla.firefox` exists or `flatpak info
  org.mozilla.firefox` is installed (check with `Gio.Subprocess`, async; create the
  `~/.var/app/...` directories we need if Firefox is installed but has never run):
  1. Sandbox host: `~/.var/app/org.mozilla.firefox/config/mozilla/native-messaging-hosts/andromeda-stash-host`
     (0755, `#!/usr/bin/python3 -I`, then the marker `# Andromeda Stash sandbox host`), with its D-Bus
     client `stashbus.py` beside it (0644, first line the marker comment `# Andromeda Stash sandbox
     host`); the host imports it from its own folder. Both are written, checked for ownership and
     removed together. This path is the same inside the sandbox (Flatpak mounts the app's data
     folder at its real path). A unit test starts the installed host from that folder in a temp HOME
     and checks it imports.
  2. Its manifest `io.github.kentallenduke.andromeda_stash.json` (`allowed_extensions`, `path` = the
     host above) in both `~/.var/app/org.mozilla.firefox/config/mozilla/native-messaging-hosts/`
     (Firefox 161 uses the XDG folder) and `~/.var/app/org.mozilla.firefox/.mozilla/native-messaging-hosts/`.
  3. Policy: in `~/.local/share/flatpak/extension/org.mozilla.firefox.systemconfig/x86_64/stable/`
     (the branch comes from `flatpak info`), `andromeda-stash-<version>.xpi` (copy of the signed
     xpi; the version in the name makes the URL change, so Firefox installs each new version) and
     `policies/policies.json` =
     `{"policies": {"ExtensionSettings": {"andromeda-stash@kentallenduke.github.io": {"installation_mode": "normal_installed", "install_url": "file:///app/etc/firefox/andromeda-stash-<version>.xpi"}}}}`,
     plus a marker file `.andromeda-stash` naming what we wrote. Write the marker before creating
     `policies/` or copying the XPI, and clean up files and directories created by a failed setup.
     Skip installation (log once) if the per-user policy exists without our marker. When a
     system-wide `/var/lib/flatpak/extension/org.mozilla.firefox.systemconfig` exists, remove our
     per-user folder and its empty parents we created if it holds only our marker, policy entry
     and add-on files. The per-user folder otherwise stays and Preferences reports the conflict.
     Without a system policy, merge our entry into a marked `policies.json` and preserve any
     other policies added later. Old owned `andromeda-stash-*.xpi` files are removed.
     Installation waits for `browser/andromeda-stash.xpi` to be signed.
  4. Permission: the key `io.github.kentallenduke.Andromeda.Stash=talk` in `[Session Bus Policy]` of
     `~/.local/share/flatpak/overrides/org.mozilla.firefox` (what `flatpak override --user
     --talk-name=…` writes), preserving every other line and comment (`GLib.KeyFile` with
     `KEEP_COMMENTS`, etag-checked async write), with a journal
     `~/.local/share/andromeda/browser/flatpak-firefox.json` so removal deletes the group or file
     only if we created them and nothing else is left. The journal starts as `pending` and is
     marked `applied` after the cancellable keyfile write succeeds. The next setup completes a
     pending entry. When the journal says `applied` and the key is gone, respect the user's removal.

     Accepted limits: if setup is interrupted after journaling and the user adds the same `talk`
     key by hand before the next enable, uninstall removes it; if the user makes the per-user
     Flatpak `extension` folder read-only after we wrote it, our policy folder may stay as a
     conflict until fixed by hand.
  Firefox picks all of this up at its next start. Firefox shows "Your browser is being managed by
  your organization" in its settings while a policy is present; that is the cost of a zero-click
  install in the Flatpak, and the user accepted automatic install.
- **Folder installs** (no package; the Andromeda Stash files under `/usr` are absent): the same
  per-user host wrapper `~/.local/share/andromeda/browser/andromeda-stash-host` (exec `gjs -m` on the
  extension's `stash-browser-host.js`, `GLib.shell_quote`) and per-user host manifests in each
  existing `~/.config/<browser>/NativeMessagingHosts/` (`google-chrome`, `google-chrome-beta`,
  `google-chrome-unstable`, `chromium`, `BraveSoftware/Brave-Browser`,
  `BraveSoftware/Brave-Browser-Beta`, `BraveSoftware/Brave-Browser-Nightly`,
  `BraveSoftware/Brave-Origin`, `microsoft-edge`, `vivaldi`) and `~/.mozilla/native-messaging-hosts/`
  / `~/.config/mozilla/native-messaging-hosts/` (when the parent exists). Chromium has no per-user
  preinstall folder on Linux, so a folder install installs the CRX through the administrator helper:
  `helper/andromeda-admin browser install|remove|status` copies `browser/andromeda-stash.crx` to
  `/var/lib/andromeda/browser/andromeda-stash.crx` and writes the two `/usr/share/.../extensions/<id>.json`
  files pointing at it, with the helper's ownership marker and the same verification as its other
  copies (spec 79/80). It runs from the same place and prompt as the existing GDM setup
  (`gdm-install.sh configure` / first-run setup), not on its own.
- With the package installed, the per-user Chromium/system-Firefox manifests and wrapper are not
  written (and ours are removed if present), so there is one host per browser.

**Allowed origins** for every Chromium-family manifest: `["chrome-extension://capgaddkbamplhgooopknikmbilgjdgd/"]`;
for every Firefox manifest: `allowed_extensions: ["andromeda-stash@kentallenduke.github.io"]`.

Flatpak Chromium-family browsers and Snaps: out of scope (Part C covers them).

### Building the browser files

Both files are built by the manager and checked in, because they need keys that are not in the
repo:

- `browser/andromeda-stash.crx`: `tools/pack-chromium-extension.sh` stages `manifest.json` (from
  `manifest.chromium.json`), `background.js` and the icons, and packs them as CRX3 with the key
  in `$ANDROMEDA_CRX_KEY` (a path outside the repo; never committed), using any installed
  Chromium-family browser's `--pack-extension` in a temporary `--user-data-dir`, then checks the ID
  in the CRX header is `capgaddkbamplhgooopknikmbilgjdgd`.
  The manager runs `tools/publish-stash-crx.sh` whenever the CRX version changes, before the
  release that ships it, to publish the CRX and update manifest for Chrome.
- `browser/andromeda-stash.xpi`: `tools/build-firefox-addon.py` builds the unsigned package
  `andromeda-stash-<version>.zip` deterministically in a scratch directory (sorted entries, fixed
  timestamps, `manifest.json` from `manifest.firefox.json`); `tools/sign-firefox-addon.sh` signs it as
  unlisted (`npx --yes web-ext@<pinned version> sign --channel=unlisted` with `WEB_EXT_API_KEY` /
  `WEB_EXT_API_SECRET` from the environment, never echoed or stored) and copies the result to
  `browser/andromeda-stash.xpi`. The key is the user's, from addons.mozilla.org (Developer Hub →
  Manage API Keys); without it the user can upload the zip by hand (Developer Hub → Submit a New
  Add-on → On your own) and save the signed file there.
- A unit test fails when either file's packaged contents (outside `META-INF/` and the CRX header)
  differ from the sources, or the xpi has no `META-INF/cose.sig`. A file that doesn't exist yet
  reports SKIP, and everything that installs it skips it too.
- `browser/`, `stash-browser-host.js` and `browser/stash-sandbox-host.py` ship inside the
  extension directory like any runtime file. Nothing in `tools/`, `helper/`, `docs/` or a dot path
  is needed at run time.

### Preferences

No setup dialog. In the Stash expander (`prefsPages.js`), one row, no new key: **Browser downloads**,
subtitle `Shows downloads from Brave, Chrome and Firefox while they are in progress`, and a status
line under it from `browserHostStatus()`: `Installed in Brave and Firefox` (the browsers found and
set up), `Firefox: restart Firefox to finish` (shown for 10 minutes after we first write the policy,
since we can't tell when Firefox last started), `Firefox: waiting for the add-on to be signed`
(no xpi yet), `Firefox: another policy is in the way` (a per-user folder with other files or
policies hides a system-wide one), `<Browser>: an old helper file is in the way` (a Chromium-family
browser reads a per-user native messaging manifest first and that manifest is foreign or its
executable is missing), `<Browser>: the helper file couldn't be checked` (a symlink in the user
host directory or manifest prevents checking it), or
`Brave, Chrome: install Andromeda's package or run the login screen setup`
(folder install without the helper's CRX). Add the row to
`lib/settingsIndex.js` if rows without a key are indexed there.

### Uninstall (spec 28, `lib/uninstall.js`)

A new step removes, with the ownership tests above: the per-user host wrapper and manifests, the
Flatpak sandbox host and both manifests, our policy files (or only our entry from a merged
`policies.json`) and the per-user systemconfig folder if it then is empty, and the override key
with either a `pending` or an `applied` journal. `~/.local/share/andromeda` already goes. The
administrator step removes the helper's CRX
and JSON (spec 28's administrator list). Package files go with the package. Each browser then
removes the extension at its next start (Chromium: the JSON is gone; Firefox Flatpak: the policy
is gone, and a `normal_installed` add-on stays until the user removes it, which spec 28's text says).

### Tests (B)

- `tools/browser-downloads-test.js`: framing round trips, split and oversized frames, message
  validation, `browserFor`, the item mapping in `background.js` (load it with a fake `api`: sync on
  events, 1 s timer only while active, finished items kept 5 s, canceled dropped, port opened and
  closed, action messages, the unavailable back-off), manifest generation and the ownership tests
  (in a temp HOME: existing foreign file kept, missing browser dir not created, symlinked directory
  skipped, unchanged content not rewritten, Flatpak manifest path is the in-sandbox path), the
  override editor (new file, existing file with other keys and comments, removal restoring the
  original bytes, a user edit after ours kept, a key the user removed not added again), the policy
  writer (fresh folder, foreign per-user folder left alone, system folder present → skipped, merge
  with the user's own policies and removal of only our entry, old versioned xpi removed, no xpi →
  skipped), cancellation during async home resolution and reuse of the resolved home within a
  sync, package-present → per-user Chromium manifests removed, `browserHostStatus()` with a
  symlinked user host directory and a packaged host, and the CRX and xpi checks.
- `tools/helper-test.sh` covers `andromeda-admin browser install|remove|status` in its staged root.
- `tools/stash-sandbox-host-test.py` (run by `tools/run-unit-tests.sh`): framing; `stashbus.py`
  marshalling round trips (alignment, strings with unicode, empty arrays, large `t`), auth against a
  fake bus on a `socketpair`, error replies, a foreign `DownloadAction` sender or source ignored,
  oversized and malformed messages; pacing and replay with a fake clock. Live tests use a private
  `dbus-daemon` and a Python fake Stash owner to check sandbox snapshots and Cancel delivery, and
  system host replay after a no-owner reply.
- The toteDownloads probe step uses the new bus name, and checks that `org.gnome.Shell`'s Tote
  interface no longer has `SetDownloads`.
- Packaging lists (`packaging/extension-files.py`, `helper/treehash.py` exclusions, `meson.build`)
  include `browser/` and `stash-browser-host.js`; `tools/package-test.sh` checks every packaged file
  in the table above (the CRX/xpi rows only when the file exists in `browser/`).
- The manager checks end to end: a copy of Brave with the CRX in its `extensions/` folder and a
  temporary profile (installs enabled, downloads from a throttled local HTTP server reach Stash,
  Pause/Cancel work), and Flatpak Firefox with the per-user policy, sandbox host and override in a
  temporary profile, against the real Stash name.

## Part C: no extension

For browsers without the extension (and Flatpak browsers), Stash uses the Downloads monitor.

- A file in Downloads named `*.crdownload` or `*.part` that appears or changes while Stash runs
  becomes an in-progress item of the internal source `partial`: name = the file name without the
  suffix, `total` 0 (indeterminate bar), `received` = its size, no buttons, status
  `12.4 MB · Downloading`. `Unconfirmed *.crdownload` (Chromium before it knows the name) is
  skipped. A partial that already existed at startup gets a progress row only if it changes.
- Stash reads each partial's size at most once a second in response to monitor events. Changes
  during the throttle window schedule one trailing read. A row expires 60 s after its last
  change and comes back if the file changes again.
- `DELETED` and `MOVED_OUT` remove a partial's row immediately. A retry that creates the same
  partial path starts a fresh row.
- Completion requires a rename within Downloads. The monitor uses `WATCH_MOVES`, so one
  `RENAMED` event supplies both names. A source name ending in `.crdownload` or `.part` and a
  final destination name confirm completion, even if the partial existed before Stash started
  and never had a row. Stash validates that the destination is a regular file, replaces any
  progress row, and adds or promotes the completed file in recents with one glow. A confirmed
  completion can be zero bytes.
- `CREATED`, `CHANGES_DONE_HINT`, and `MOVED_IN` of a final name are ordinary arrivals. Stash
  adds a regular file to recents when the event's metadata read reports a nonzero size. This
  keeps empty placeholders out of recents.
- No duplicate rows: a partial with suffix S is not shown while any D-Bus source has an
  `active`/`paused` item whose `partialSuffix` is S.
- `tools/tote-downloads-test.js` covers the partial tracker, including the throttle, expiry, and
  suffix dedupe. `tools/performance-test.js` covers monitor routing, metadata validation, and
  promotion. The `totePartial` probe grows a `.crdownload` to verify the progress row, then
  renames it to the final name and checks that Stash stays open, the progress row is gone, the
  regular row is present, and the regular row is mapped and allocated.

## Known limits (accepted 2026-11-28)

Found by the last Part C review and accepted as not worth more machinery (each needs events within
the few milliseconds of one metadata read, and none loses a file for good):
- A download that finishes through both a browser's `done` and the Downloads rename can glow twice.
- A file renamed twice before its metadata read returns can miss its completion glow, and an empty
  file replacing it in that window can inherit it.
- At startup, the scan's metadata for a file can win over a live `CREATED` read pending for the same
  file, so a file created in that instant shows on its next event.

## Rev 2 (2026-12-01): speed and time left, Firefox Flatpak fix, more browsers

User request 2026-12-01 (Beta 4.1.2): Firefox downloads showed only the Part C row (raw temp name,
indeterminate bar, no buttons). Rows should show speed and time left, and every gap in browser
coverage should be closed. One commit. The browser add-on/CRX and the signed xpi do not change.

### R1 Root cause: Flatpak Firefox never found its host manifest

Firefox 161 looks for a user host manifest only in `$HOME/.mozilla/native-messaging-hosts/` (and the
system `/usr/lib/mozilla/`, `/usr/lib64/mozilla/`); it never reads the XDG config folder. Flatpak
binds `~/.var/app/org.mozilla.firefox/.mozilla` over `~/.mozilla` only while the app has no `home`
or `host` filesystem access. With `filesystems=home` or `host` (the user's override has both)
Firefox reads the real `~/.mozilla/native-messaging-hosts/`, which had no manifest, so
`connectNative` failed with "No such native application" (confirmed with an instrumented add-on:
after copying the manifest there, SetDownloads traffic started).

Fix in `lib/browserHost.js`: when Flatpak Firefox is set up, also write
`io.github.kentallenduke.andromeda_stash.json` to the real `~/.mozilla/native-messaging-hosts/`
(create the folders, 0755/0644), always, whatever the permissions say (harmless when the bind
hides it). Content is the Flatpak manifest (`path` = the sandbox host under
`~/.var/app/org.mozilla.firefox/config/mozilla/native-messaging-hosts/andromeda-stash-host`, which
is visible both inside the sandbox with home access and on the host). Keep the two existing
manifests. Ownership, journal, status and uninstall follow the existing manifest rules.
That same file is also the per-user manifest a host (RPM/folder) Firefox reads. When Flatpak
Firefox is set up, the folder-install code must not write the gjs-wrapper manifest there
(one file, pointing at the sandbox host); `browser/stash-sandbox-host.py` must therefore also run
outside Flatpak: `browser_for()` returns `("Firefox", ".part")` when `FLATPAK_ID` is
`org.mozilla.firefox` **or** the arguments contain `andromeda-stash@kentallenduke.github.io`, and
`("Chromium", ".crdownload")` for `FLATPAK_ID` `org.chromium.Chromium` (R5). The source string
stays `<label>:flatpak:<pid>` in Flatpak and becomes `<label>:host:<pid>` outside it.

### R2 Speed and time left (all browser rows and Part C rows; Swoop Share rows unchanged)

Pure logic in `lib/toteDownloads.js`, unit-tested with an injected clock:
- `DownloadRates`: `sample(key, received, nowMs)` per row key (`<source>/<id>`; Part C rows use the
  partial path). Exponential moving average of bytes/s with time constant 3 s:
  `rate += (inst - rate) * (1 - exp(-dtSec / 3))`, `inst = max(0, deltaBytes) / dtSec`, samples
  closer than 250 ms to the previous one are ignored, a `received` that goes down (restart) resets
  the key. `rateOf(key, nowMs)` returns null until the key has samples spanning at least 2 s, and
  null when no byte arrived for 5 s (stalled). Paused/failed/done items and vanished keys are
  dropped (`retain(keys)`).
- `downloadStatus(item, rate)` (the existing function gains the optional `rate` arg):
  - active, total known, rate known: `45.2 MB of 120.0 MB · 3.1 MB/s · 25 sec left`
  - active, total unknown, rate known: `45.2 MB · 3.1 MB/s`
  - rate null: unchanged from today (`45.2 MB of 120.0 MB · Firefox`, `133.9 MB · Downloading`)
  - paused / failed / Swoop Share (`From ...`): unchanged; Swoop Share rows never pass a rate.
  - speed = `GLib.format_size(rate)` + `/s` (same uint64 clamp as `formatSize`).
  - time left `s = (total - received) / rate`: `s < 60` → `N sec left` with N = ceil(s/5)*5
    (min 5); `s < 3600` → `N min left`, N = ceil(s/60); else `N hr M min left` with
    H = floor(s/3600), M = ceil((s % 3600)/60) (M = 60 rolls into H+1; omit ` M min` when M = 0).
- `features/tote.js` samples every row update (browser pushes and Part C size reads already arrive
  about once a second; no new timer or polling) and updates the status label in place as today.
  The cancel/pause buttons Firefox now reports appear through the existing `can-cancel`/`can-pause`
  path; no new button code.

### R3 Firefox partial names (Part C)

Firefox 161 writes `<leaf up to the first dot>.<8 random [A-Za-z0-9_-]>.<rest of the leaf>.part`
(`ubuntu-26.04-desktop-amd64.iso` → `ubuntu-26.qjarrHNg.04-desktop-amd64.iso.part`; a leaf with no
dot → `<leaf>.<tag>.part`). For a `.part` partial, the display name is
`m[1] + (m[2] ?? '')` for `/^([^.]*)\.[A-Za-z0-9_-]{8}(\..*)?\.part$/u`, else the name minus `.part`.
The 0-byte final-name placeholder Firefox creates at the start stays out of recents (existing rule).

### R4 More Chromium-family browsers (package and admin helper)

- Edge reads `/usr/share/microsoft-edge/extensions/` and `/etc/opt/edge/native-messaging-hosts/`:
  add both to `meson.build` (same files as Chrome's) and `packaging/andromeda.spec` `%files`,
  `/usr/share/microsoft-edge/extensions` to `EXTERNAL_EXTENSION_DIRS` in `helper/andromeda-admin`
  (install/remove/status), and `tools/package-test.sh` / `tools/helper-test.sh` expectations.
- Vivaldi and Opera: no verified path; nothing new (per-user host dirs already list Vivaldi).

### R5 Flatpak Chromium (`org.chromium.Chromium`)

Flathub Chromium has the extension point `org.chromium.Chromium.Extension` (`directory=chromium/extensions`,
`subdirectories=true`, `merge-dirs=extensions;native-messaging-hosts;policies/managed;policies/recommended`,
`version=1`); the app reads external extension JSONs from `/app/chromium/extensions/extensions/` and
host manifests from `/app/chromium/extensions/native-messaging-hosts/`. Same pattern as the
Firefox systemconfig folder (an unmaintained per-user Flatpak extension):
- When `org.chromium.Chromium` is installed (`flatpak info`, async, as for Firefox) write
  `~/.local/share/flatpak/extension/org.chromium.Chromium.Extension.AndromedaStash/x86_64/1/` with
  - `andromeda-stash.crx` (copy of `browser/andromeda-stash.crx`)
  - `extensions/capgaddkbamplhgooopknikmbilgjdgd.json`:
    `{"external_crx": "/app/chromium/extensions/AndromedaStash/andromeda-stash.crx", "external_version": "<manifest.chromium.json version>"}`
  - `andromeda-stash-host` (0755, copy of `browser/stash-sandbox-host.py`) and `stashbus.py` beside it
  - `native-messaging-hosts/io.github.kentallenduke.andromeda_stash.json` (`allowed_origins`
    as for every Chromium manifest, `path` `/app/chromium/extensions/AndromedaStash/andromeda-stash-host`)
  - our ownership marker, as the Firefox folder has.
- Override `[Session Bus Policy] io.github.kentallenduke.Andromeda.Stash=talk` in
  `~/.local/share/flatpak/overrides/org.chromium.Chromium`, with the same journal (a second entry
  in `flatpak-firefox.json`'s pattern: `flatpak-chromium.json`) and pending/applied handling.
- Status row: `Chromium` joins the installed list; `Chromium: restart Chromium to finish` for 10
  minutes after the first write. Uninstall removes the folder (if ours) and the override key.
- The manager checks the mount by hand (`flatpak run --command=ls org.chromium.Chromium /app/chromium/extensions/AndromedaStash`); if the branch dir name is wrong, that is a one-line fix.
- Flathub Chrome, Brave, Edge and Vivaldi have no extension point and no in-sandbox path for a
  local CRX: not possible with zero clicks. They keep the Part C row (now with speed, R2).

### R6 Browsers installed later

The system files (package and admin helper) already reach a browser installed later. The per-user
files are written only at `enable()`. Add `watchBrowserInstalls(onChange)` to `lib/browserHost.js`
(returns a stop function; called from the Tote feature's `enable()`, stopped in `disable()`):
`Gio.File.monitor_directory` (no polling) on those of `~/.config`, `~/.config/BraveSoftware`,
`~/.var/app`, `~/.local/share/flatpak/app` and `/var/lib/flatpak/app` that exist at enable. A
`CREATED` or `MOVED_IN` child whose basename is a profile root in `CHROMIUM_DIRS` (first path
component, or the second under `BraveSoftware`), `mozilla`, `org.mozilla.firefox` or
`org.chromium.Chromium` starts one `syncBrowserHosts` 2 s later (one pending GLib timeout,
restarted by further matches, removed in the stop function). A created `BraveSoftware` also
starts monitoring it. Cancel the monitors and the pending sync on stop.

### R7 RPM Firefox without the one-time prompt

The package also installs `/etc/firefox/policies/policies.json` as `%config(noreplace)`:
`{"policies": {"ExtensionSettings": {"andromeda-stash@kentallenduke.github.io": {"installation_mode": "normal_installed", "install_url": "file:///usr/share/andromeda/browser/andromeda-stash.xpi"}}}}`
and the xpi at `/usr/share/andromeda/browser/andromeda-stash.xpi`. The sideload copy in
`/usr/share/mozilla/extensions/{ec8030f7-...}/` is **no longer packaged** (review: a sideload of the
same version that Firefox registered and holds for the one-time prompt makes Firefox 161 skip the
policy install, so the add-on stayed disabled). Dropping the file removes a sideloaded copy at the
next start and the policy installs it. An existing admin `policies.json` wins (RPM leaves ours as
`.rpmnew`); then there is no automatic install, and the status row says
`Firefox: another policy is in the way` when it can see that. Only when the xpi is built (same
`fs.is_file` guard). Update `browserHostStatus`'s packaged-Firefox check to the new xpi path.

### Review fixes (Rev 2)

- R1: the `~/.mozilla/native-messaging-hosts/` manifest is written whenever Firefox is present,
  judged by any of `~/.mozilla`, `~/.config/mozilla` or Flatpak Firefox (a fresh native profile
  lives in `~/.config/mozilla` but Firefox still reads hosts from `~/.mozilla`). Content: the
  sandbox-host manifest while Flatpak Firefox is set up, else the folder-install wrapper manifest
  (folder install) or none (package: the system manifest serves). When Flatpak Firefox is gone,
  our sandbox-host manifest there is recognized as ours and replaced or removed accordingly.
- R5/R6: every Flatpak per-user path (Chromium extension folder, overrides, `flatpak/app` watch,
  `.changed`) comes from `GLib.get_user_data_dir()`, as the Firefox code does.
- R6: also `monitor_file` the Flatpak installations' `.changed` stamps
  (`<user data dir>/flatpak/.changed`, `/var/lib/flatpak/.changed`; Flatpak touches them after a
  deploy finishes). Any `CHANGED`/`CREATED`/`CHANGES_DONE_HINT` on them starts the same 2 s
  debounced sync (the app folder appears before the deploy completes).
- R2: the moving average starts at the first instantaneous rate (the second sample's `inst`), not 0.
- R2: a Part C row whose rate expires (5 s without growth) refreshes its status line at that
  deadline: fold the rate deadline into the existing partial-row expiry timeout (one timeout,
  no file reads, no polling).

### Tests (Rev 2)

- `tools/tote-downloads-test.js`: `DownloadRates` (EMA values, 250 ms skip, 2 s warm-up, 5 s stall,
  reset on decrease, retain), every `downloadStatus` format above including the sec/min/hr
  rounding edges (59 s, 60 s, 3599 s, 3600 s, 3601 s, M rolling to 60), Firefox partial names
  (`ubuntu-26.qjarrHNg.04-desktop-amd64.iso.part`, `a.b-C_d1e2.part` → `a`, a tag containing `-`,
  a plain `x.iso.part`, a `.crdownload`).
- `tools/browser-downloads-test.js` / `browser-host-fixture.js`: the `~/.mozilla` manifest written
  for Flatpak Firefox and not replaced by the wrapper manifest; the Chromium Flatpak folder, JSON,
  host, override and journal; uninstall removes them; status strings; `watchBrowserInstalls`
  match/debounce/stop with fake monitors.
- `tools/stash-sandbox-host-test.py`: `browser_for` with and without `FLATPAK_ID`, the
  Chromium id, and the `host` source string.
- `tools/helper-test.sh`, `tools/package-test.sh`: the Edge paths and the Firefox policy file.
- Probe: extend the existing Stash D-Bus progress step so a source pushes growing counts for 4 s
  and the status line matches `/^\S+ \S+ of \S+ \S+ · \S+ \S+\/s · \d+ (sec|min) left$/`.

## Rev 3 (2026-12-01): Flathub Brave, Edge, Vivaldi and Chrome

User request 2026-12-01 (Beta 4.1.3): cover the Flathub Chromium-family browsers too. User approved
hosting the CRX on GitHub Pages. One commit. The CRX, xpi and add-on code do not change.

Tested on this machine 2026-12-01 (temporary `--user` installs, throwaway profiles):
- `com.brave.Browser`, `com.microsoft.Edge`, `com.vivaldi.Vivaldi` install a local CRX named by
  `<user data dir>/External Extensions/<id>.json` (`external_crx`, absolute path visible in the
  sandbox) silently and enabled. They read user host manifests from their **default** config dir
  (`~/.var/app/<app>/config/<product>/NativeMessagingHosts/`, not a `--user-data-dir`). The sandbox
  host runs with the runtime's `/usr/bin/python3`, and needs the `talk` override for the Stash name
  (SetDownloads arrived from all three).
- `com.google.Chrome` ignores both per-user external JSONs (Google-branded). Its wrapper links host
  `/etc/opt/chrome/policies/<type>/*` into the sandbox (`host-etc`). A managed `ExtensionSettings`
  policy with `normal_installed` + an https `update_url` installs an off-store CRX enabled (checked
  with Flatpak Chromium's policy folder: `location` 6, no disable reasons).

### R1 Flathub Brave, Edge and Vivaldi (per user, no admin step)

Table `FLATPAK_CHROMIUM_APPS` in `lib/browserHost.js` (label, app id, product dir):
`Brave` `com.brave.Browser` `BraveSoftware/Brave-Browser`; `Edge` `com.microsoft.Edge` `microsoft-edge`;
`Vivaldi` `com.vivaldi.Vivaldi` `vivaldi`; plus `Chrome` `com.google.Chrome` `google-chrome` for R2's
host only. For each app installed (`flatpak info`, async, as for Firefox/Chromium; create the
`~/.var/app/<app>/...` folders when the app is installed but never ran):
- `~/.var/app/<app>/data/andromeda-stash/`: `andromeda-stash.crx` (copy), `andromeda-stash-host`
  (0755 copy of `browser/stash-sandbox-host.py`), `stashbus.py`, our ownership marker.
- `~/.var/app/<app>/config/<product>/External Extensions/capgaddkbamplhgooopknikmbilgjdgd.json`:
  `{"external_crx": "<absolute ~/.var/app/<app>/data/andromeda-stash/andromeda-stash.crx>", "external_version": "<manifest.chromium.json version>"}`
  (not for Chrome).
- `~/.var/app/<app>/config/<product>/NativeMessagingHosts/io.github.kentallenduke.andromeda_stash.json`
  (`allowed_origins` as every Chromium manifest, `path` the host above).
- Override `[Session Bus Policy] io.github.kentallenduke.Andromeda.Stash=talk` in
  `<user data dir>/flatpak/overrides/<app>`, journal `flatpak-<app>.json` (generalize the
  Firefox/Chromium journal code; keep the existing two journal file names working).
- Ownership, symlink, pending/applied journal, status and uninstall rules as for Flatpak Chromium.
- `browser/stash-sandbox-host.py` `browser_for`: `FLATPAK_ID` `com.brave.Browser` → Brave,
  `com.microsoft.Edge` → Edge, `com.vivaldi.Vivaldi` → Vivaldi, `com.google.Chrome` → Chrome, all
  with `.crdownload`.
- R6 of Rev 2 (`watchBrowserInstalls`) also matches these four app ids.
- Status: each joins the installed list (`Installed in Brave, Chromium, Edge, and Firefox`: American list format, `Intl.ListFormat('en-US')`, as Rev 2 printed); a Flatpak
  and a native install of the same browser share one name. `<Label>: restart <Label> to finish` for
  10 minutes after the first write, as for Chromium.

### R2 Chrome (native and Flathub) through a managed policy

- Update host (live since 2026-12-01): `https://kentallenduke.github.io/andromeda/stash/updates.xml`
  (gupdate XML, `appid` capgaddkbamplhgooopknikmbilgjdgd, `codebase`
  `https://kentallenduke.github.io/andromeda/stash/andromeda-stash-<version>.crx`), served from the
  `gh-pages` branch of the public repo `kentallenduke/andromeda`.
- Policy file `/etc/opt/chrome/policies/managed/00-andromeda-stash.json` (review fix: Chrome does not merge
  `ExtensionSettings` across files; the lexicographically last file wins the whole key, so `00-` lets
  any administrator file win):
  `{"ExtensionSettings": {"capgaddkbamplhgooopknikmbilgjdgd": {"installation_mode": "normal_installed", "update_url": "https://kentallenduke.github.io/andromeda/stash/updates.xml", "override_update_url": true}}}`
  (`override_update_url` so later CRX versions also come from GitHub Pages; the add-on manifest has no `update_url`).
- Status: when another file in `/etc/opt/chrome/policies/managed/` that sorts after ours sets
  `ExtensionSettings`, Chrome reports `Chrome: another policy is in the way` (read only, never touch it).
  installed by the package (`meson.build`, `packaging/andromeda.spec`, `tools/package-test.sh`) and
  by `helper/andromeda-admin browser install|remove|status` for folder installs (ownership marker,
  verification and removal like its other browser files). It serves native and Flathub Chrome.
- Chrome no longer gets the external JSON: drop `/usr/share/google-chrome/extensions/<id>.json`
  from the package and from `EXTERNAL_EXTENSION_DIRS`; the admin helper's `install` and `remove`
  delete an owned old copy there. `/usr/share/chromium/extensions` and the Edge JSON stay.
- Flathub Chrome gets R1's data folder (no CRX copy needed; host + stashbus + marker),
  NativeMessagingHosts manifest and override, no External Extensions JSON.
- Status: Chrome counts as installed when the policy file is present (ours) and, for Flathub Chrome,
  its host files are ours; else `Chrome: install Andromeda's package or run the login screen setup`
  (the existing folder-install text).
- The browser fetches the CRX at its next start, so the first Chrome install needs network.
  "Managed by your organization" shows in Chrome while the policy is present (accepted, as for
  Flatpak Firefox).

### R3 Publishing a new CRX

`tools/publish-stash-crx.sh` (manager-only, never run by tests): reads the version from
`browser/manifest.chromium.json`, refuses if `browser/andromeda-stash.crx`'s embedded manifest
version differs, then in a temporary clone of the public repo's `gh-pages` branch adds
`stash/andromeda-stash-<version>.crx`, rewrites `stash/updates.xml` to that version, keeps older
CRX files, commits and pushes. Mention it in the "Building the browser files" section: run it
whenever the CRX version changes, before the release that ships it.

### Tests (Rev 3)

- `tools/browser-host-fixture.js` / `tools/browser-downloads-test.js`: per-app files, External
  Extensions JSON (absolute sandbox-visible path, version), host manifest path, override + journal,
  Chrome without the external JSON, status names (Flatpak + native same browser once), uninstall,
  watcher ids, existing Firefox/Chromium journal names still read.
- `tools/stash-sandbox-host-test.py`: the four new `FLATPAK_ID` labels.
- `tools/helper-test.sh`, `tools/package-test.sh`: the Chrome policy file, no google-chrome JSON,
  old owned google-chrome JSON removed by the helper.
- A shell-syntax check of `tools/publish-stash-crx.sh` (`bash -n`) in the unit suite or lint.

### Known limits (Rev 3, accepted 2026-12-01)

From the last Rev 3 review, accepted as not worth more machinery (status or uninstall only, rare
filesystem states; none blocks a working install):
- Native Chrome counts its packaged host from the executable wrapper without re-reading the
  package-owned `/etc/opt/chrome/native-messaging-hosts` manifest.
- Uninstall stops before the Flatpak cleanups if deleting our `~/.mozilla` manifest fails (read-only
  folder); the next uninstall retries.
- An overrides folder replaced by a symlink after setup reads as absent, so uninstall drops that
  app's journal and leaves its `talk` key.
- A later administrator policy delivered as a symlink is not reported as a conflict (Chrome still
  applies it; only the status line misses it).
- No migration from the unshipped `andromeda-stash.json` policy name.

## Rev 4 (2026-12-01): a Meson install keeps an existing Firefox policy

Rev 2 R7 says an existing admin `/etc/firefox/policies/policies.json` wins. That holds for the RPM
(`%config(noreplace)`), but `meson install` overwrote the file and `ninja uninstall` then deleted it,
so the admin's policy was lost. Rev 4 makes the Meson path match the RPM.

1. `meson.build` no longer installs the Firefox policy with `install_dir: '/etc/firefox/policies'`.
   It still generates it from `packaging/stash-firefox-policy.json.in` (same values, same
   `fs.is_file('browser/andromeda-stash.xpi')` guard) and hands the generated file to a new
   install script, `packaging/firefox-policy.py`, run with `python3 -I` via
   `meson.add_install_script` (not `skip_if_destdir`).
2. `packaging/firefox-policy.py <generated policy> /etc/firefox/policies/policies.json`:
   - With `DESTDIR` set (RPM build, `tools/package-test.sh`): write the file under
     `$DESTDIR/etc/firefox/policies/` unconditionally, creating the folders (0755), file mode 0644.
     The RPM `%files` line `%config(noreplace) /etc/firefox/policies/policies.json` stays.
   - Without `DESTDIR`: if the target exists and parses as JSON equal to the generated policy,
     leave it as it is (no write). If it does not exist, publish it with a no-replace operation
     (stage a temp file, `fsync`, then `os.link` it to the target name); on `FileExistsError`
     check the file again: equal to ours means done, anything else gets the warning below. Never
     `os.replace` over the target on a live install (review: an admin's policy saved between the
     check and the replace was overwritten). In any other case (different JSON, not JSON, a symlink, not a regular file)
     leave it untouched and print to stderr
     `Warning: /etc/firefox/policies/policies.json already exists; Firefox will not install Andromeda Stash automatically.`
     and exit 0 (the install goes on).
   - `DESTDIR` staging keeps the atomic temp file + `os.replace`. Never follow a symlinked target or
     parent. On a live install, a folder that can't be opened or created (a symlinked parent, a
     file in the way, no permission) prints
     `Warning: could not install /etc/firefox/policies/policies.json (<error>); Firefox will not install Andromeda Stash automatically.`
     and exits 0; with `DESTDIR` it still fails the install.
3. `ninja uninstall` no longer removes the Firefox policy, because Meson no longer logs it. README
   "Uninstall": add `/etc/firefox/policies/policies.json` to the list of files to remove after
   `ninja uninstall`, with "if it only holds Andromeda Stash's entry".
4. `tools/package-test.sh`: the existing staged-file checks stay as they are. Add a check that runs
   `packaging/firefox-policy.py` with no `DESTDIR` against a temporary target path (the script takes
   the target as its second argument, so tests never touch `/etc`), covering: absent target
   (written, 0644), target equal to ours with other whitespace (kept equal), foreign JSON
   (unchanged bytes, warning on stderr, exit 0), a symlink target (unchanged, warning, exit 0).

The Chrome policy `00-andromeda-stash.json` keeps its plain install: its name is Andromeda's own.

## Not in this spec

Opening a file when its download completes, download history, a public store
listing (Chrome Web Store, a listed addons.mozilla.org page), Vivaldi/Opera RPM system paths,
Snap browsers, outgoing Swoop Share sends.
