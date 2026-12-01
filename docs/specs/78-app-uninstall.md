# 78. Uninstall apps

Status: spec 2026-11-20, nothing built. Parts A and B each land as one commit.

User decision 2026-11-20: apps get uninstalled the ChromeOS/Android way, never by deleting something in Files.
1. An **Apps** page under Storage (spec 74 Part 8) lists the installed apps by size, each with **Open** and
   **Uninstall**.
2. **Uninstall** appears in the app icon menu on the taskbar and in the app drawer (spec 36). It was "not ported"
   there before; Googlebook has it after "Add to home screen". Since spec 36 Rev 10 (2026-11-27) only the drawer shows it, not the taskbar.

Both paths use one backend and one confirmation, both owned by the Shell.

## What can be uninstalled

- **Flatpak apps.** The app's `.desktop` file comes from a Flatpak export directory
  (`~/.local/share/flatpak/exports/share/applications` or `/var/lib/flatpak/exports/share/applications`), or its
  `X-Flatpak` key names the app ID.
  - Install scope: user (`--user`) or system (`--system`), found from the export path.
  - Removal: `flatpak uninstall --noninteractive --<scope> [--delete-data] <app-id>`, run with `Gio.Subprocess`.
    For a system install, Flatpak's own polkit prompt asks for the password. Never sudo.
- **System packages (RPM and others via PackageKit).** The `.desktop` file is under `/usr/share/applications`.
  - Resolve the owning package with PackageKit `SearchFiles`.
  - Simulate removal with `RemovePackages` and the SIMULATE flag (or `DependsOn`) to list what else would go.
  - Then call `RemovePackages`, with `allow_deps` only if the user confirmed the extra packages. Polkit prompts.
  - Everything runs async over D-Bus (`org.freedesktop.PackageKit` transactions). Never sudo or `dnf` directly.
- **Never removable.** These show no Uninstall item at all:
  - Core GNOME pieces: Files (`org.gnome.Nautilus`), Settings (`org.gnome.Settings`), Software
    (`org.gnome.Software`), Terminal/Console (`org.gnome.Ptyxis`, `org.gnome.Console`), the Shell and its own
    `.desktop` entries, Andromeda's own launchers (`andromeda-*`), and Extensions (`org.gnome.Extensions`).
  - A package whose simulated removal would take a protected package (`gnome-shell`, `nautilus`, `glibc`,
    `systemd`, `dnf`, `rpm`, `kernel*`, `PackageKit`, `polkit`, `gdm`, `mutter`, `gnome-session*`,
    `gnome-control-center`, `gnome-settings-daemon`, `xdg-desktop-portal*`, `gjs`, `gtk4`, `libadwaita`,
    `NetworkManager`, `pipewire`, `wireplumber`, `flatpak`, `sudo`, `python3`, `nautilus-python`, `andromeda`).
    PackageKit's own protected-package errors are also handled.
  - Apps the Shell can't map to a `.desktop` file (window-only apps).
  - Snap, AppImage and other sources not listed above (no Uninstall in v1).

## Confirmation (Shell modal dialog, Andromeda dialog style like spec 14's)

- Title "Uninstall <App name>?" with the app's icon.
- Body: "<App name> will be removed from this computer. This can't be undone."
- For a system package, show its owning package and a scrollable list of every additional package in the removal plan.
  Tab reaches the list. Arrow keys, Page Up and Page Down, Home and End scroll it.
- For Flatpak only: a check row **Also delete app data** (default off) with the subtitle "Settings and files the app
  stored in ~/.var/app/<id>". RPM apps don't offer it, because their data location isn't known.
- Buttons **Cancel** (default) and **Uninstall** (destructive style).
- While it runs, the dialog shows "Uninstalling…" with a spinner and closes on success.
- On failure the dialog stays open with an error line ("Couldn't uninstall <App>: <short reason>"), and Uninstall
  is re-enabled. A polkit cancel closes the dialog silently, including when lock has already closed it. A D-Bus
  request that ends in cancellation starts the prompt cooldown.
- On success a short notification says "<App name> was uninstalled". The app disappears from the drawer, the
  taskbar (pinned entries too) and the home screen, through the normal app-system update.
- Running apps: if the app is running, the body adds "<App name> will be closed." The app gets `request_quit()`
  before removal, plus one 10 s give-up timeout. Removal happens only after it stops; otherwise report that it's
  still running.

## Part A — Shell backend, dialog, app menus

- `lib/appUninstall.js` holds the pure logic: classify a `.desktop` path or `Gio.DesktopAppInfo`
  (flatpak-user / flatpak-system / package / none), the deny list, and the dialog text builders.
- `features/appUninstall.js` (user mode) holds the backend, the dialog, and a session-bus export following the
  existing pattern (`features/phone.js` Phones export): `org.gnome.Shell.Extensions.Andromeda.Apps` at
  `/org/gnome/Shell/Extensions/Andromeda/Apps`.
  - `CanUninstall(s app_id) → (b ok, s kind)`.
  - `Uninstall(s app_id)` returns at once and shows the dialog.
  - Signal `Uninstalled(s app_id)`.
- App icon menu (spec 36: `features/taskbar.js` menu class, shared with the drawer): an **Uninstall** item after
  "Add to home screen", shown for an eligible uninstall target. The D-Bus methods also require a visible launcher.
  Checking is synchronous and cheap (path and deny list). The PackageKit lookup happens when the dialog opens.
- Test seam: when `ANDROMEDA_UNINSTALL_FAKE=1` is in the Shell's environment, the backend replaces Flatpak and
  PackageKit with an in-memory fake (configurable success, failure or cancel). Tests and nested shells always set it.
  **No test, probe or nested run may uninstall a real app.**

## Part B — Storage › Apps page (Files)

- In the Storage breakdown (spec 74 Part 8), the **Apps** row gets a chevron and pushes an **Apps** navigation page.
- The page shows installed apps (`Gio.AppInfo.get_all()` that `should_show()`), sorted by size, largest first.
  - Each row: the icon, the name, a subtitle with the size and source ("Flatpak", "System package"), an **Open**
    button, and **Uninstall** (only when the Shell's `CanUninstall` says yes).
  - Sizes come from the Files helper: Flatpak installed size from libflatpak
    `InstalledRef.get_installed_size()` plus the `~/.var/app/<id>` data size, and RPM sizes from one batched
    `rpm -qf --qf` over the `.desktop` paths. Rows show "Calculating…" until a size arrives.
- **Uninstall** calls the Shell's `Uninstall` (so the Shell dialog appears). The page refreshes on the
  `Uninstalled` signal and on `Gio.AppInfoMonitor` changes. Without the Shell service, Uninstall buttons are
  hidden and Open still works.
- The real-Files check covers the page with fake apps through the helper (env var) and a fake Shell `Apps` service on
  the nested bus. It never touches real packages.

## Tests

- JS unit (`tools/app-uninstall-test.js`):
  - classification and the deny list
  - dialog text (extra packages, running app, Flatpak data row)
  - the flows with the fake backend, including silent authorization cancellation after lock and the D-Bus cooldown
  - keyboard focus and scrolling for an overflowing package list
  - teardown across lock and Shell rebases, plus full turn-off before and after a PackageKit submission
  - D-Bus export mapping, menu item visibility, and teardown
- Nested shell (`tools/nested.sh`, `ANDROMEDA_UNINSTALL_FAKE=1`): open a fake-removable app's menu on the taskbar →
  Uninstall → dialog → confirm → the fake reports success → notification. Then check that Settings' menu has no
  Uninstall.
- The Python unit and real-Files check cover Part B.

## Security fix (2026-11-21, Mythos audit M1)
`mythos-audit/findings-1121-guard-uninstall.md` M1: `lib/appUninstall.js` treated any launcher
that has an `X-Flatpak` key as that Flatpak (`... || flatpakId`). A launcher that belongs to a
Flatpak but isn't the app itself, such as a web app a Flatpak browser installed through the
portal's dynamic launcher in `~/.local/share/applications`, offered "Uninstall YouTube?" and then
removed the whole browser, and with "Also delete app data" its profiles too. A crafted launcher
could name one app while another user-scope Flatpak got removed.
- A launcher is a Flatpak target only when its path is inside a Flatpak export directory
  (system `/var/lib/flatpak/exports/share/applications/` or the user one). Launchers anywhere else
  that carry `X-Flatpak` (or `X-Flatpak-Part-Of`) get no Uninstall item.
- The Flatpak id comes from the desktop id: the file must be `<id>.desktop` or start with `<id>.`.
  When `X-Flatpak` is present it must equal that id; otherwise the launcher isn't uninstallable.
- The dialog text is unchanged: after this rule the name the dialog shows always belongs to the Flatpak it removes.
- Tests: `tools/app-uninstall-test.js` gets cases for
  - a web-app launcher outside the exports with `X-Flatpak=org.gnome.Epiphany` → null;
  - an export launcher `org.gnome.Epiphany.WebApp_x.desktop` with `X-Flatpak=org.gnome.Epiphany` →
    flatpak-user `org.gnome.Epiphany`, which matches stock Flatpak, where web apps of an exported
    browser share its id;
  - a mismatched `X-Flatpak` inside the exports → null;
  - the existing cases still passing.
- **Review round 1 (Codex review of 62fadb6f, Claude-verified):**
  - **Owner from the export link, not the name.** Flatpak's export entries are symlinks into
    `<root>/app/<id>/<arch>/<branch>/<commit>/export/share/applications/` (system root `/var/lib/flatpak`, user root
    `~/.local/share/flatpak`). The Flatpak id is the `app/<id>/` segment of the link's resolved target under the same
    root as the export directory. A regular file, or a link that resolves outside `<root>/app/`, is not uninstallable.
    - The desktop id must start with `<id>.` or `<id>-` (Flatpak allows both, e.g. `org.gnome.Papers-previewer.desktop`).
    - `X-Flatpak` / `X-Flatpak-Part-Of`, when present, must equal that id.
    - This closes the shorter-dotted-prefix case (`X-Flatpak=org.foo` on `org.foo.bar.desktop` owned by `org.foo.bar`).
  - **The dialog names what is removed.** When the launcher isn't the Flatpak's main launcher
    (`<id>.desktop`), the title uses the main launcher's name (`Shell.AppSystem` lookup of `<id>.desktop`, else the id),
    e.g. "Uninstall LibreOffice?". The body adds one line, "<launcher name> is part of <main name>. Its other apps are
    removed too.", and the app-data checkbox subtitle is unchanged.
  - Tests: Papers-previewer (hyphen) → `org.gnome.Papers`, LibreOffice Writer (dot) → `org.libreoffice.LibreOffice` with
    the main-name title, a regular file in exports → null, a link outside `app/` → null, and the prefix-declaration case → null.
- **Review round 2 (Codex review of 0b9fd554), deferred to a follow-up, Claude 2026-11-21.** M1 itself is closed: a
  launcher outside Flatpak's exports, or one whose link or declared id doesn't match its owner, gets no Uninstall. Round 2
  found edge cases, most of them pre-existing:
  - (a) Exports from a stale user installation root after an `XDG_DATA_HOME` change.
  - (b) A secondary launcher's dialog checks only that launcher's running state; the owner's other running apps should
    quit too.
  - (c) The owner name should come from the verified deployment's main launcher, not a global lookup. The success
    notification should name the owner.
  - (d) Require the resolved target to sit in the deployment's `export/share/applications`. Keep and pass the full
    `app/<id>/<arch>/<branch>` ref, so a stable+beta install isn't ambiguous.
  Do these in one follow-up commit.
- **Review round 3 (Codex review of 03a3aa2f, Claude 2026-11-21).**
  - Fix now: when another installed ref (another arch or branch, same scope) shares the Flatpak id, the
    "Also delete app data" checkbox is insensitive, with the subtitle "Shared with another installed version of
    <name>". `--delete-data` is never passed then, and this is rechecked at confirm.
  - Deferred (rare multi-branch cases, morning list):
    - quitting only the matching branch's windows when GNOME groups two refs under one `Shell.App`;
    - counting a sibling launcher that is still STARTING as running.

## Rev 2 — browser web apps and sideloaded Flatpaks (2026-11-21, user request)
User: "We need to make it so we're able to uninstall chrome apps or flatpaks installed outside of the flatpak store. As it
stands with default distros, this isn't possible and errors out."

### Sideloaded Flatpaks (bundles, or a remote that was removed)
- Already classified by export link (M1 rules): e.g. `com.nuvio.media.desktop`, system scope, origin `desktop-origin`
  that isn't in `flatpak remotes`. Removal by ref (`flatpak uninstall --noninteractive --<scope> <ref>`) doesn't need the
  origin remote. Make sure nothing on our path looks the origin up (no `flatpak remote-info`, no update check).
- When system authorization is denied or canceled, the dialog closes silently. For other failures, the dialog shows
  Flatpak's stderr reason on one line, with whitespace collapsed and long reasons shortened to about 160 characters.
  The app stays listed.
- Tests: a fixture with an origin missing from the remotes list classifies and builds the same command as a Flathub app;
  a failing fake `flatpak` surfaces its message. Never uninstall a real app in tests.

### Browser web apps (Chromium family)
- **What counts** (all must hold, the M1 rule that the shown name belongs to what is removed):
  - The launcher is a regular file in `$XDG_DATA_HOME/applications/` named `<prefix>-<app id>-<profile>.desktop`, where
    `<app id>` is a Chromium app id (32 characters `a`–`p`) and `<prefix>` is a known browser prefix (`chrome`,
    `chromium`, `brave`, `brave-browser`, `msedge`, `vivaldi`, and Brave Origin's `brave`).
  - Its `Exec` runs a known Chromium-family browser binary that exists (`/opt/google/chrome/…`, `/usr/bin/chromium-browser`,
    `/usr/bin/chromium`, `/opt/brave.com/brave/…`, `/opt/brave.com/brave-origin/…`, `/opt/microsoft/msedge/…`,
    `/opt/vivaldi/…`, or their `/usr/bin` wrappers) with `--app-id=<app id>` equal to the file's id and
    `--profile-directory=<profile>` equal to the file's profile (`Default` when absent).
  - Flatpak browsers' web apps (portal dynamic launchers with `X-Flatpak`/`X-Flatpak-Part-Of`) stay out (M1 case).
- **Removal.** **Uninstall…** shows the title `Uninstall <name>?` and the body `<name> is a <Browser> web app.
  It opens in its own window: choose ⋮ › Uninstall <name>… there.` The single **Open `<name>`** button re-verifies the
  desktop entry and launches it through Gio with GNOME Shell's launch context. Startup notification is enabled on the
  in-memory entry so Gio can request a Wayland activation token, and the context lets Shell assign the process an app scope.
  The web app's own **⋮ › Uninstall `<name>`…** command removes the app and its launcher. The Shell and Files refresh
  through `installed-changed` / `Gio.AppInfoMonitor` when the launcher disappears.

  On Linux, Chromium's `ValidateLaunchUrlWebUnsafe` accepts `chrome://` URLs from the command line only in headless mode
  with `--allow-chrome-scheme-url` or for the exact reset-profile settings URL. Graphical launches drop
  `brave://app-settings/<id>`, `brave://apps`, and `chrome://apps`. [Chromium `url_util.cc`](https://github.com/chromium/chromium/blob/main/chrome/browser/ui/startup/url_util.cc#L46-L80)
- `CanUninstall` returns kind `web-app` (plus the browser's display name); Files' Apps page and Storage › Apps show
  **Uninstall…** for it (it opens the same Shell dialog); app data choice isn't offered (the browser owns it).
- Tests cover Brave and Chrome classifier fixtures, the re-verified desktop entry and Shell launch context, dialog text,
  and rejection of mismatched IDs or profiles, unknown or missing binaries, and `X-Flatpak` launchers. Tests use fixture
  desktop entries and a fake desktop app launcher.

## Customized apps (spec 74 5f)

- For a launcher marked `X-Andromeda-Custom=true` in `$XDG_DATA_HOME/applications/`, use its
  `X-Andromeda-Source` only when the source exists, has the same desktop filename, and passes the existing
  uninstall checks. The source must be a regular file or a verified Flatpak export symlink. Unmarked
  launchers are classified by their own entries, including browser web app launchers customized in place.
- The confirmation names the original app and adds `Shown as “<custom name>”.` when the launcher name differs.
  For a secondary Flatpak launcher, the title still names the whole Flatpak and the body explains what else goes.
- After successful removal, delete the per-user override if it still carries the marker and points to the same
  source. Delete its referenced copied icon only within `$XDG_DATA_HOME/andromeda/app-icons/`.
  Browser web apps continue to use the browser’s own uninstall flow.

**Security lows (2026-11-23)** — Fixed L4, L5, L6, L7, and L8. Files uninstall requires a visible
launcher and D-Bus prompts pause briefly after cancellation. PackageKit exposes the full removal plan and
protects additional core packages. Shell and Files label simulated data, and Files verifies the Shell
connection. Active removals finish across lock and report their result after unlock.

Known limits (accepted 11-23 after three review rounds; none lets an unconfirmed removal run): turning Andromeda off
while Shell is still re-enabling another extension skips the second `disable()`, so an already confirmed, not yet
submitted PackageKit removal can still run; a confirmed D-Bus removal that turn-off cancels before submission, and a
queued D-Bus request that lock or reload drops before its dialog exists, skip the 3 s cooldown, so that client can
prompt again right after the feature returns.

**Batch c1 review, round 1.** Lock and Shell rebases preserve an active removal and let it report when the feature
returns. Turning Andromeda off clears queued results and cancels work still safe to stop, including PackageKit
preparation before `RemovePackages` is sent. A submitted PackageKit removal or a started Flatpak process can
settle, and its result is discarded even if Andromeda is enabled again.

## Rev 3 — the trash sound on uninstall (2026-11-29, user request)
User: uninstall should "use the same sound as the sound theme" (Empty Trash). When a removal succeeds (Flatpak,
PackageKit or browser web app, real or simulated), `_reportRemoval` in `features/appUninstall.js` plays the theme's
`trash-empty` event once, with the "<name> was uninstalled" notification: `global.display.get_sound_player()
.play_from_theme('trash-empty', 'App uninstalled', null)`. Nothing plays on failure or cancel. Meta's sound player
already honors `event-sounds`, so no switch. The theme marker that silenced `trash-empty` is removed (spec 58 Rev 13).

## Rev 4 — no notification chime on uninstall banners (2026-12-01, user request)
User: uninstalling played both the trash sound and the notification sound; only the trash sound should play. `_notify`
sets `_andromedaSilent = true` on every uninstall result banner (success and failure), so spec 56's alert sounds skip
them. Success still plays `trash-empty` once; failure plays nothing, as Rev 3 says.

## Rev 5 — error sound on a failed uninstall (2026-12-01, user request)
User: "If an uninstall fails, it should play the error chime." This replaces Rev 3's "nothing plays on failure".
Whenever an uninstall error is reported (the dialog's "Couldn't uninstall/open …" line from `_handleFailure`, or the
failure banner from `_reportRemoval` after the dialog is gone), play `themeSound('dialog-error', 'dialog-warning')` once
with `play_from_theme(..., 'App uninstall failed', null)`, the same name spec 56 uses for system errors. The banner
stays `_andromedaSilent` (Rev 4), so the error sound is the only sound. Cancel still plays nothing.
