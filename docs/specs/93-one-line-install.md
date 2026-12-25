# 93: One-line install from GitHub

User request (2026-11-28): the GitHub page should have a single command to copy and paste that installs the
latest version of Andromeda from GitHub.

## Command

```sh
curl -fsSL https://raw.githubusercontent.com/kentallenduke/andromeda/stable/install.sh | bash
```

Running the same command again updates an existing install.

## `install.sh` (repo root)

- **Version:** the `stable` branch (the tested line; `master` gets merges before they are checked).
  `ANDROMEDA_REF=<branch or tag>` overrides it.
- **Safe to pipe:** the whole body is in functions and the last line calls `{ main "$@"; }`, so a download cut
  off anywhere, even right after `main`, runs nothing. `set -euo pipefail`. Refuses to run as root (it needs the user's session to
  enable the extension) and uses `sudo` only for package installs and `meson install`.
- **Dependencies:** on Fedora (`dnf` present) it installs the build packages from the README's Install
  section plus `git` and `curl`, with one `sudo dnf install` call. Without `dnf` it prints the package
  list and stops, unless `--skip-deps` is passed. On an atomic system (`/usr` read-only, or
  `rpm-ostree` present) it stops with a message: the Meson install writes to `/usr`, so it can't work
  there (decided while verifying; the first draft warned and continued).
- **Source:** a git checkout in `$HOME/.local/share/andromeda-source` (not under
  `andromeda/`, which Uninstall deletes). First run clones `ANDROMEDA_REF`; later runs fetch and
  `reset --hard` to `origin/$ANDROMEDA_REF`, so local edits there are lost (say so in the usage text).
  Clone with `GIT_TERMINAL_PROMPT=0`. While the repository is private an anonymous clone fails, so if it
  fails and `gh auth status` succeeds, clone with `gh repo clone` instead.
- **Build and install:** `tools/vendor-connect.sh`, then `meson setup build --prefix=/usr` (with
  `--reconfigure` when `build/` exists, never `--wipe`, which deletes the install log before the new build works), `meson compile -C build`, `sudo meson install -C build`, then give
  `build/` back to the user (`sudo chown -R`) so the next update and `sudo ninja -C build uninstall` work.
- **After:** enable with `gnome-extensions enable andromeda@kent`. If that fails because the running Shell
  hasn't seen the extension yet, say to log out and back in and then enable Andromeda in the Extensions
  app. Always end with "Log out and back in" (Wayland can't load a new extension in place). Print the
  installed version (`version-name` in metadata.json) and the commit.
  Reload the user systemd manager and try restarting `andromeda-connectd.service` before enabling Andromeda,
  then set the window button layout if the user has never chosen one.
- **Flags:** `--dry-run` prints every command instead of running it (with `curl ... | bash -s -- --dry-run`),
  `--skip-deps`, `--help`.
- Plain messages, one line per step, no colors when stdout isn't a terminal.

## README

The Install section starts with the one-line command, what it does (packages via `dnf`, checkout in
`~/.local/share/andromeda-source`, build, install to `/usr` with `sudo`), and that running it again updates.
The current manual steps stay below it under "From a checkout". Uninstall says the Meson build folder for
the one-line install is `~/.local/share/andromeda-source/build`.

## Not in scope

No RPM repository, no GitHub Releases, no auto-update.

## Rev 1 (2026-11-28): fixes from the first install on a second machine

The first one-line install on the user's desktop (Fedora 45, GNOME 51.1) showed two problems that the
laptop never hit, because the laptop runs a developer build of connectd without the packaged unit.

**1. Phone Link and Swoop Share were broken.** Phone Link showed `GDBus.Error:org.freedesktop.DBus.Error.AccessDenied:
caller is sandboxed or could not be identified` and Swoop Share stayed "Unavailable".
Cause: the packaged user unit `data/systemd/user/andromeda-connectd.service.in` set `PrivateTmp`,
`ProtectSystem`, `ProtectHome` and `ReadWritePaths`. A user manager can only apply those by putting the service
in a new user namespace. From a child user namespace the kernel refuses `/proc/<pid>/root` and `/proc/<pid>/exe`
of processes in the parent namespace (`cap_ptrace_access_check`), so `callers.rs` can identify no caller, not even
gnome-shell, and denies every guarded call (`EnableFeature`, so both features stay off). Verified: with only those
settings removed by a drop-in, the same binary accepts calls; without the drop-in it denies them.
- The unit keeps only settings that need no mount namespace: `NoNewPrivileges=yes` and `RestrictAddressFamilies=...`.
  Remove `ExecStartPre` (it existed only to make the mount point; connectd creates its 0700 data directory itself),
  `PrivateTmp`, `ProtectSystem`, `ProtectHome` and `ReadWritePaths`. A comment in the unit says why, so they don't come back.
- `tools/package-test.sh` asserts the unit has none of the namespacing settings (every `Private*` and `Protect*`, `ReadWritePaths`, `ReadOnlyPaths`, `InaccessiblePaths`, `BindPaths`,
  `BindReadOnlyPaths`, `TemporaryFileSystem`, `RootDirectory`, `RootImage`, `MountAPIVFS`) and still has the two that stay.
- `connect/README.md` and spec 60 stop describing the sandbox as current (one line each, pointing here).
- Updating over a running session: after `meson install`, `install.sh` runs `systemctl --user daemon-reload` and
  `systemctl --user try-restart andromeda-connectd.service` (both non-fatal: print a note and go on), so an
  update replaces the sandboxed daemon without a logout. The Shell still retries only at the next login, which the
  closing "Log out and back in" already covers.

**2. Windows had no minimize or maximize button.** The one-line installer originally set `button-layout` when the
installing account had no user value and the key was writable. [Rev 6](#rev-6-2026-11-30-minimize-maximize-and-close-by-default-on-every-install)
replaces that installer step with a system default. Values written by the earlier installer remain user preferences.

## 2026-11-29 — Updater checkout path

The installer uses `$HOME/.local/share/andromeda-source` regardless of `XDG_DATA_HOME`, so the updater
and its root helper can use the same checkout. Existing checkouts under a custom `XDG_DATA_HOME` stay
in place and are no longer used by the installer or updater.

## Rev 2 (2026-11-29): ask for a restart at the end

The Beta 2 install on the desktop ended with "Log out and back in" and never asked for a restart. The installer
changes system files that only a restart picks up cleanly (udev, polkit, NetworkManager's Swoop Share config, the
login screen's extension copy and cursor theme), so it now ends by offering one. This replaces the "Always end with
'Log out and back in'" line under **After**. The updater (spec 95) still says "Log out to finish"; this revision changes
only `install.sh`.

- The last line is `Restart your computer to finish installing Andromeda.` (instead of `Log out and back in`).
  The "enable failed" note becomes `Restart, then enable Andromeda in the Extensions app.`
- Then it asks in the terminal: `Restart now? [y/N] `, reading the answer from `/dev/tty` (under `curl | bash` stdin is
  the script). Only `y` or `yes` (any case) restarts; Enter, anything else, end of input or no readable `/dev/tty` means no.
  There is no timeout: an unattended install waits at the prompt and never restarts on its own. (Review fix: GNOME's
  restart dialog confirms itself when its 60 s countdown ends, and `logout-prompt=false` skips it, so the dialog alone
  would restart a machine the user walked away from.)
- On yes it asks GNOME's session manager to restart with
  `gdbus call --session --dest org.gnome.SessionManager --object-path /org/gnome/SessionManager --method org.gnome.SessionManager.Reboot`.
  GNOME then shows its restart dialog, which lists apps with unsaved work. Not `gnome-session-quit`: it exits 0 when it
  can't reach the session manager, so a failure would go unreported.
- It asks only when all hold: not `--dry-run`, not `--build-only` (that path returns before this), the install
  succeeded, `gdbus` exists, and the installer runs inside the user's graphical session (`DBUS_SESSION_BUS_ADDRESS`
  set and `XDG_SESSION_TYPE` is `wayland` or `x11`). Otherwise it prints only the line above. If the `gdbus` call
  fails, print the message below and exit 0.
- Second review fixes: before asking, discard input already typed on the terminal (so a stray `y` typed during the
  build can't answer); ask only when the installer is the terminal's foreground process group (a backgrounded install
  would otherwise stop on SIGTTIN); call `gdbus` with `--timeout 600`, because the session manager answers only once
  the user confirms or cancels GNOME's dialog (the 25 s default would report a failure while it is still open). On a
  nonzero exit print `Restart canceled or unavailable; restart from the system menu when you're ready.` instead.
- `--dry-run` prints the `gdbus call ... Reboot` command like every other command and asks nothing.
- Never `systemctl reboot`, `sudo reboot`, or a restart without the user's yes.

## Rev 3 (2026-11-29): installs and updates refresh the login screen

After the Beta 2 install the login screen still looked old. The login-screen code was identical between the two installed
commits, but the login screen's own settings were not: `/etc/dconf/db/gdm.d/90-andromeda` was still the one written by
`gdm-install.sh configure` the night before, without the Andromeda cursor that spec 29 Rev 10 added. Only `andromeda-admin
install|configure` writes that state (the GDM dconf file and locks, the greeter cursor theme, greeter `monitors.xml`, the
greeter sound theme); neither `install.sh` nor the updater's `install-update` ran it, so a machine that had finished setup
kept old login-screen settings until someone ran configure by hand. A restart (Rev 2) doesn't change that.

- **New helper action `refresh-login`** in `helper/andromeda-admin`: root only, no arguments. It redoes the configure
  steps that follow the session (verify the installed copy, greeter displays, cursor, the dconf file and locks, `dconf update`,
  the greeter sound theme) and nothing else.
  - It does nothing and exits 0 unless the login screen is configured (the same test `status` uses: dconf file, locks and
    greeter assets directory present; factor it into one function). A machine that never configured GDM stays untouched.
  - It never touches the greeter assets (`copy_greeter_assets`) or the live export directory (`prepare_live_directory`):
    the running session owns `/var/lib/andromeda/greeter`, and resetting it would turn the next login screen stock gray.
  - The user whose cursor, displays and settings it reads: `PKEXEC_UID` or `SUDO_UID`, else the owner of
    `/var/lib/andromeda/greeter` (a real directory, not a symlink, owner not root, parent root-owned). The fallback covers
    the updater, whose `install-update` runs Meson without `PKEXEC_UID`. With no user it does nothing (the cursor
    code would otherwise write a fallback cursor over a good one). One `installing_uid()` helper replaces the inline env reads.
    The owner fallback applies only to `refresh-login`.
  - Any error prints one `Warning: login screen refresh: ...` line and exits 0: a failing install script fails `meson install`.
- **Hook:** `meson.build` adds `meson.add_install_script(python, '-I', libexecdir / 'andromeda-admin', 'refresh-login',
  skip_if_destdir: true)` next to `migrate-wifi-direct`, so it runs the newly installed helper after the files land and covers
  `install.sh` and the updater alike. RPM builds (destdir) skip it. `install.sh` and the updater UI don't change.
- **Palette contract (no runtime change):** a comment at `features/dynamicColor.js` `_exportGreeterPalette` and at the top of
  `lib/greeterTheme.js`: export version 1 is additive; a new role is optional with a reader fallback; never repurpose a
  role; a change of meaning needs version 2 and a reader that still accepts 1. `tools/lock-login-test.js` gains golden cases:
  a v1 export with only the required roles, and one without the `light*` roles, both read as `exported: true` with the dark pill.
- Behavior change, on purpose: the login screen's cursor, displays and hidden volume icon now follow the session at every
  install or update, not only at configure. It adds a `dconf update` and the cursor copy to each install (seconds).
- Tests (`tools/admin-helper-test.js`, test mode): not configured → exit 0, nothing created; configured → dconf file
  rewritten with the fake home's cursor while the live directory and greeter assets stay byte-identical, even with no
  wallpaper; no env uid → the directory owner is used; a forced error → exit 0 with the warning.

## Rev 4 (2026-11-29): install OpenVINO for on-device vision

On the desktop the Magic Pointer page said "OpenVINO not installed". The RPM already lists `python3-openvino` as a
`Recommends` (Glint and Magic Pointer vision, spec 22), but `install.sh` installs with Meson, so it never installed it.
User: "This package should be installed by default whenever andromeda installs."

- **`install.sh`:** `install_dependencies` installs the optional runtime packages after the build packages: an
  `optional` array holding `python3-openvino`, in its own `run sudo dnf install -y "${optional[@]}"`. If that call
  fails, print `Could not install python3-openvino; on-device vision stays off until you install it.` to stderr and
  keep going. It never stops the install. A separate call because Fedora builds `python3-openvino` for x86_64 only, and
  one unavailable package would fail a combined `dnf install` call. dnf skips packages that are already installed, so a
  rerun to update costs nothing.
- Without `dnf`, the printed list adds a second line: `Optional (on-device vision): python3-openvino`.
- `--skip-deps` skips it like the build packages. The updater (`install.sh --build-only`) doesn't install packages and
  doesn't change. Machines installed before this revision get OpenVINO the next time they run the one-line install.
- **README:** the one-line installer paragraph mentions OpenVINO for on-device vision. The "From a checkout" section
  adds `sudo dnf install python3-openvino   # optional: on-device vision for Magic Pointer and Glint`.
- `packaging/andromeda.spec` doesn't change (the `Recommends` is already there).
- Check: `bash install.sh --dry-run` prints both `dnf install` commands. `bash -n install.sh`, the unit tests and lint pass.

## Rev 5 (2026-11-30): an update removes files the new build no longer installs

After the Beta 3 install, uninstalling an app played only the notification sound, not the trash sound from spec 78 Rev 3.
That revision turned the sound on by deleting the mute marker `sounds/andromeda-os/stereo/trash-empty.disabled`. But
`meson install` only adds and overwrites files and never deletes them, so the marker from the earlier install stayed in
`/usr/share/sounds/andromeda-os/stereo/` and in the extension's own `sounds/` copy, and libcanberra kept reporting
"Sound disabled". The extension directory also kept a stale `icons/andromeda-keep-display-on-symbolic.svg`. Any file
removed from the repo stays installed the same way, including mute markers, CSS, JS and schemas (a stale
`.gschema.xml` would even be compiled).

- **`packaging/compile-schemas.py`** (the install script that already finalizes both trees) prunes stale files
  **before** it compiles the schemas. The expected set is the union of:
  1. every destination in `$MESON_BUILD_ROOT/meson-info/intro-installed.json` (covers the generated files Meson
     installs into the extension directory: `build-info.json`, `paths.json`, `gdm-helper-path`, ...), and
  2. the source manifest from `packaging/extension-files.py` run on `$MESON_SOURCE_ROOT` (import or run it with the same
     `python3 -I` as meson.build; no new traversal code): every `file` entry under the extension directory, and every
     `sound` entry also under the data directory (the theme argument minus its trailing `sounds/andromeda-os`).
  Part 2 is required, not optional: both intro JSON files are keyed by **source** path, so a sound file that
  meson.build installs twice (extension copy and `/usr/share/sounds` copy) is listed only once, under the
  `/usr/share/sounds` destination. Pruning from the JSON alone would delete the extension's whole `sounds/` copy.
  It walks the two trees it already gets as arguments, the extension directory and the `sounds/andromeda-os` theme
  directory, both under `$DESTDIR`, and uses paths without `$DESTDIR` to identify stale regular files and symlinks.
  It deletes regular files outside the expected set, then removes the directories the walk emptied, bottom-up,
  except the two roots and any directory the manifest lists as a `directory` entry.
  - Safety check: if the expected set lacks `<extension>/metadata.json`, `<extension>/extension.js`,
    `<extension>/build-info.json` or `<theme>/index.theme`, or either source is missing or unreadable, print
    `Warning: could not list installed files; stale files kept` to stderr and skip the pruning; the install still succeeds.
  - Kept even though Meson doesn't list them: `schemas/gschemas.compiled` (compiled right after) and the two helper
    markers the script already deletes (`.andromeda-admin-copy`, `.andromeda-managed`).
  - Pruning never traverses symlinks. It keeps links at expected paths or above an expected path or manifest
    directory and unlinks the rest.
  - It never touches anything outside those two trees.
  - Print one line per removed file (`Removed stale <path>`), so a dry install log shows what changed.
- An RPM build installs into an empty buildroot, so the prune finds nothing there; RPM upgrades already remove files
  the new package lacks. `install.sh`, the updater's `install-update` and the uninstall path don't change: uninstall
  reads Meson's install log, and pruned files are no longer installed.
- **Test, `tools/package-test.sh`:** before the first `meson install`, the existing "previous helper installation"
  block plants a stale file in each sound theme copy, `icons/stale-test-symbolic.svg`, `stale-dir/old.js`, and
  `stale-link.js`, which points outside the stage. It also links the shared theme's `stereo` directory outside the
  stage. After install, check that the stale entries are gone, both link targets survive, the `stereo` link and
  both sound copies remain, and `schemas/gschemas.compiled` exists. Rerun the finalizer with `build-info.json`
  omitted from the Meson list and check that it warns and keeps both `build-info.json` and a stale file.
- Check: `tools/package-test.sh`, `tools/run-unit-tests.sh && tools/lint.sh`.

## Rev 6 (2026-11-30): minimize, maximize and close by default on every install

Rev 1 item 2 set `button-layout` only from `install.sh`, only for the user who ran it, and only when the key had no
user value. RPM installs, plain `meson install`, the updater and every other account on the machine still got GNOME's
`appmenu:close` (the laptop showed it on 11-30). Replace the per-user write with a system default:

- **New file `data/glib-2.0/20_andromeda.gschema.override`:**
  ```
  # Googlebook windows have minimize, maximize and close. A user's own choice still wins.
  [org.gnome.desktop.wm.preferences]
  button-layout='appmenu:minimize,maximize,close'
  ```
  The `20_` prefix sorts after Fedora's `00_`/`10_` overrides. No `:GNOME-Classic` group (Classic already sets the same).
- **meson.build** installs it into `datadir / 'glib-2.0/schemas'` (mode 0644) and recompiles that directory after
  install, skipped when `DESTDIR` is set (RPM builds; Fedora's glib2 file trigger recompiles on install and erase).
  Use `gnome.post_install(glib_compile_schemas: true)` if it fits the existing install scripts; otherwise an
  `add_install_script(..., skip_if_destdir: true)` running `glib-compile-schemas` on the system schema directory.
  A failed compile prints a warning and doesn't fail the install.
- **packaging/andromeda.spec** lists `%{_datadir}/glib-2.0/schemas/20_andromeda.gschema.override` in `%files`.
- **install.sh:** remove `set_button_layout`, its call, and `tools/button-layout-unset.js`. A value the installer
  wrote earlier stays: it's an ordinary user preference by now.
- **Uninstall:** wherever Andromeda's own uninstall removes Meson-installed system files, the override goes too and
  the system schema directory is recompiled afterwards (non-fatal). If that path doesn't remove Meson's system files,
  leave it alone and say so in the report; RPM erase already handles it.
- The extension still never reads or writes `button-layout` (spec 82); a user value always wins over the override.
- [Spec 129 Part A](129-window-buttons-hidden-bars.md#part-a-window-buttons) lets the Shell read `button-layout` and the Window buttons row write it on user changes.
- **Test, `tools/package-test.sh`:** the staged override exists with mode 0644 and exactly those contents, and
  `glib-compile-schemas --strict --dry-run` on a temp dir holding the stock `org.gnome.desktop.wm.preferences`
  schema (copy it from `/usr/share/glib-2.0/schemas`, skip with a note if absent) plus the override succeeds.
- Check: `tools/package-test.sh`, `tools/run-unit-tests.sh && tools/lint.sh`.

## Rev 7 (2026-12-01): the stock wallpaper is installed, and set on a first install
User: "for the installer, make sure the stock andromeda wallpaper gets installed when andromeda extension first gets
installed. None of the supplemental wallpapers should go in however." User picked: the stock wallpaper is **Andromeda
Prism & Ember**, the time-of-day slideshow (spec 81: 6:00 Ember light, 11:00 Prism light, 17:00 Ember dark, 21:00 Prism
dark, 1 h fades), and a first install **sets it** as the wallpaper. This is the one exception to the rule that
wallpapers ship only with AndromedaOS; no other wallpaper (photos, Eclipse, Orbit, Pattern, Portal, other artwork) is
added. Target: 1.0 Beta 4.1.2.

- **Files (already in the tree):** `data/backgrounds/andromeda/{prism,ember}-{light,dark}.jxl` (5120x3200 16-bit JXL,
  original Andromeda artwork, 716 KB total), `data/backgrounds/andromeda/andromeda-prism-ember.xml` (the slideshow,
  absolute paths under `/usr/share/backgrounds/andromeda/`), `data/gnome-background-properties/andromeda.xml` (one
  picker entry, "Andromeda Prism & Ember"). They are system data, never part of the extension directory or the
  extensions.gnome.org zip (`packaging/extension-files.py` must not list them).
- **meson.build:** install the five background files to `datadir / 'backgrounds/andromeda'` and the picker XML to
  `datadir / 'gnome-background-properties'`, mode 0644. **packaging/andromeda.spec:** list them in `%files` (own the
  `backgrounds/andromeda` directory). Rev 5's stale-file cleanup must treat them like any other installed file.
- **System default (all accounts, RPM and plain meson installs):** add to `data/glib-2.0/20_andromeda.gschema.override`
  ```
  [org.gnome.desktop.background]
  picture-uri='file:///usr/share/backgrounds/andromeda/andromeda-prism-ember.xml'
  picture-uri-dark='file:///usr/share/backgrounds/andromeda/andromeda-prism-ember.xml'

  [org.gnome.desktop.screensaver]
  picture-uri='file:///usr/share/backgrounds/andromeda/andromeda-prism-ember.xml'
  ```
  A user's own choice still wins (it only changes the default for accounts that never picked a wallpaper).
- **First install sets it for the installing user (`install.sh`):** after a successful `meson install`, when this run
  is a first install, set those three keys for the user with `gsettings set`, then create the marker
  `${XDG_STATE_HOME:-$HOME/.local/state}/andromeda/stock-wallpaper-set`. "First install" = before `meson install`
  there was no system install (`/usr/share/gnome-shell/extensions/andromeda@kent/metadata.json` absent) AND the marker
  is absent. An update or reinstall over an existing install only writes the marker and never touches the wallpaper,
  so existing users (including every earlier beta) keep theirs. `--dry-run` prints the commands; no session bus or
  missing `gsettings` prints one line and skips (no marker, no failure). The in-extension updater runs the same path and
  is always an update.
- **Uninstall (`features/uninstall.js` path):** for the three keys, reset only those whose value is still exactly the
  Andromeda slideshow URI (so GNOME's default returns); leave any other value. Remove the system files where the
  uninstall already removes Meson-installed files (Rev 5), and recompile schemas as Rev 6 does.
- **Greeter:** no change; the login screen keeps exporting the configuring user's current wallpaper (spec 07/81).
- **Tests:** `tools/package-test.sh`: the staged files exist with mode 0644 and exact bytes; the override compiles with
  `glib-compile-schemas --strict --dry-run` against the stock background and screensaver schemas; the picker XML and
  slideshow XML parse and every slideshow path exists in the stage; `extension-files.py` output contains none of them.
  An install.sh test (in a temp HOME with stubbed `sudo`/`meson`/`gsettings`): first install sets the three keys and
  writes the marker; a run with an existing system install or with the marker sets nothing; `--dry-run` writes nothing.
  Uninstall test: a key equal to the Andromeda URI is reset, any other value is kept.
- **Review fixes (2026-12-01):** the wallpaper is set only when the slideshow file was actually installed (an older
  `ANDROMEDA_REF` sets nothing); all three keys must be writable or none is written; the session bus check is the
  `gdbus` call alone (no `DBUS_SESSION_BUS_ADDRESS` test).
- **Known limits:** the first update to Rev 7 runs the previous updater code, so it may not write the marker; only a
  later removal of the system files followed by a fresh `install.sh` would then count as a first install. A future
  rename of the picker XML isn't pruned by Rev 5's cleanup.
- [Spec 81's 2026-12-01 revision](81-time-of-day-wallpaper.md#rev-2026-12-01--keep-prism--ember-on-local-time-through-dst)
  replaces the stock slideshow's fixed January anchor with a calendar compiled on install and at graphical boot.

## Rev 8 (2026-12-06): end with the log-out line

User request: a successful install ends with `Log out and log back in to enable Andromeda.`, printed after the
`Restart now? [y/N]` prompt (Rev 2) returns, so someone who answers no still sees what turns the extension on.
The restart line and prompt stay as they are. A failed install never reaches it (`set -e`).

## Rev 9 (2026-12-06): a progress throbber while long steps run

User request (screenshot): after `[2/3] Generating andromeda-cursors` the install sat silent for minutes (step 3
builds `andromeda-connectd` with cargo), so it looked stuck. Long silent steps now show a live status line.

- **Which steps:** `tools/vendor-connect.sh` (label `Vendoring Andromeda Connect dependencies`), `meson setup` and
  `meson compile` (label `Building Andromeda`). Not `sudo dnf install` or `git clone`/`fetch` (they show their own
  progress) and not `sudo meson install`: sudo's password prompt goes to the terminal and a redrawn line would cover it.
- **When:** only when stdout is a terminal and not `--dry-run`. Under `curl … | bash` stdout is still the terminal, so
  it shows there. A pipe or file (the in-extension updater, tests, `install.sh > log`) runs the command exactly as
  before; `--dry-run` prints the same commands as before.
- **How:** `"$@" 2>&1 | <filter> "$label"`. cargo and meson write progress to stderr, so both streams go through the
  filter; `pipefail` (already set in `main`) keeps the command's exit status, and `set -e` still stops on failure. The
  filter is plain bash (`read -r -t 0.1`, `printf`), no new tools. Every output line prints in order, above a single
  bottom status line `<frame> <label> <m:ss>` (elapsed since the step started) that is redrawn at least every 0.1 s
  and after every line (`\r\e[K` clears it before a line is printed, then it is drawn again). A partial line that
  times out is kept and printed once its newline arrives; a final line without a newline is printed at EOF.
- **Frames:** braille `⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏` when `LC_ALL`/`LC_CTYPE`/`LANG` (first one set) names UTF-8, else `|/-\`.
- **Width:** the status line never wraps: it is cut to the terminal width minus one column (width read from the
  terminal on stdout at start and again on `SIGWINCH`; 80 if it can't be read). The label is what gets cut; the frame
  and time stay.
- **Cursor and cleanup:** the cursor is hidden while the status line shows. On EOF, error, `INT` or `TERM` the filter
  clears the status line and shows the cursor again, so a failed build's last lines stay readable and the terminal
  is left as it was. A finished step leaves no status line behind.
- **Tests (`tools/install-test.py`):** under a pty (Python `pty`), a stub `meson compile` that prints lines over time,
  one to stderr, and a last line with no newline: every line appears once, in order; a status line with the label
  and a time appears; the output ends with the status line cleared and the cursor shown. The same stub exiting 7
  makes `install.sh` fail with the same status, and its last lines are visible. A narrow terminal (e.g. 20 columns)
  never gets a status line longer than 19 columns. The existing pipe-based tests and `--dry-run` output are unchanged.

## Rev 10 (2026-12-07): one current copy of the sound theme after every install and update

User report: "not all andromeda sounds are being used. I'm hearing the freedesktop one when hitting the backspace on an
empty field." Then: "make sure the installer installs the new sound files cleanly". This must ship in the next release.

Two causes were found on the user's laptop:
1. **An old user copy hid the installed one.** `~/.local/share/sounds/andromeda-os` (2026-11-28, from before installs
   went system-wide) sat in front of `/usr/share/sounds/andromeda-os` (2026-12-06), because sound lookup checks
   `XDG_DATA_HOME` before `XDG_DATA_DIRS`. Four sounds were old (`audio-volume-change`, `battery-caution`,
   `desktop-login`, `desktop-logout`) and four `.disabled` markers the repo no longer ships (`charging-started-high`,
   `-low`, `-medium`, `trash-empty`) still muted those sounds. `installBundledSoundTheme` (`setup/soundTheme.js`)
   returns early when any user copy exists, so it never refreshes one, and it never removes one when a packaged copy
   is installed. Nothing else touches it.
2. **A test shell put the wrong bell in the session's sound cache.** Mutter plays `bell-window-system` (the error bell
   GTK rings on Backspace in an empty field) from libcanberra's sample cache in PipeWire. The cache entry is keyed by
   event name only, not by theme. `tools/nested.sh` deliberately points the nested shell at the session's Pulse socket
   (`PULSE_SERVER`), but its settings keyfile has no `[org/gnome/desktop/sound]` group, so the nested Mutter used
   `freedesktop` and uploaded `freedesktop/stereo/bell.oga` as `bell-window-system`. The real Mutter then played that
   sample until PipeWire restarted. After removing the sample, the real Mutter uploaded Andromeda's bell again.
   `tools/probe/runprobe.sh` is not affected: its private runtime dir has no Pulse socket.

### A. One copy, always current (`setup/soundTheme.js`)
`installBundledSoundTheme(path, {data, systemData})` becomes `syncBundledSoundTheme(path, {data, systemData})` (update
every caller: `setupSoundTheme`, `tools/probe/probe-ext/soundToggles.js`, `tools/probe/quickShare.js`,
`tools/setup-test.js`). The name `andromeda-os` belongs to Andromeda (spec 28 Rev 5 b), so any user copy is ours.
- **A packaged copy is installed** (`andromedaSoundThemeInstalled(systemData, {packagedOnly: true})`): remove
  `${data}/sounds/andromeda-os`, marked or not. Use the same safety as uninstall's `removeBundledSoundTheme`
  (`fixedFile`/`removeTree` in `lib/uninstall.js`; move them to a module both can import, or import them, whichever
  keeps `tools/desktop-test.js`-style extraction working): a symlink at that path is removed as a link and never
  followed, and a linked parent (`sounds` or the data dir is a symlink) is refused with an error.
- **No packaged copy** (the extension runs from `~/.local/share/gnome-shell/extensions`, or only the helper's marked
  `/usr/local` copy exists): the user copy must be an exact mirror of the extension's bundled `sounds/andromeda-os`.
  The expected set is `index.theme`, `index.theme.license`, `.andromeda-managed`, and every regular
  `stereo/*.oga` / `stereo/*.disabled` in the bundle (the same name filter as today). The copy is current when it is a
  real directory (not a link), it holds exactly those names (nothing extra, nothing missing, no subdirectories besides
  `stereo`) and every file except the marker is byte-identical to the bundle. Otherwise build a fresh copy in a staging
  directory beside it (today's stage code), then swap: move the old copy to `.andromeda-os-old-<uuid>`, move the stage
  into place, then delete the old copy. If any step before the final move fails, the old copy stays in place and the
  stage is deleted (today's cleanup). A link at the target is unlinked, never followed, before the stage moves in.
- A current copy is left untouched (no write, same mtimes), so a normal login writes nothing.
- After it removes or replaces a copy, clear Andromeda's own theme lookup cache (`clearSoundThemeCache()` in
  `lib/soundTheme.js`): `theme-name` doesn't change, so nothing else would drop a cached path or mute marker.
- Comparing reads about 0.6 MB; keep it to one pass with `load_contents` and a byte comparison. No checksums, no
  manifest file.

### B. When it runs
- **First-run setup**, as today (`setupSoundTheme` → `syncBundledSoundTheme`). `setupSoundTheme`'s check for a usable copy
  and `selectSoundTheme` don't change.
- **Every start of the extension in the `user` session mode** (not `unlock-dialog`, not `gdm`), once per `enable()`, from
  a low-priority idle after `Main.layoutManager` startup is complete (the existing startup-complete pattern in
  `extension.js`), so login isn't slowed. The idle is removed in `disable()`. Errors go to `logError(error, 'Syncing the
  Andromeda OS sound theme')` and never stop the extension. It runs whether or not setup has finished. If setup never
  ran, there is no user copy to fix and none is created (only setup creates the first user copy): so on this path,
  with no packaged copy and no user copy, do nothing.
  This covers updates through the in-extension updater (`install-update`), RPM upgrades and `install.sh` alike.
- gsd-sound flushes libcanberra's cached samples when a `sounds` directory changes, and an install ends by asking for a
  log out (Rev 8), which restarts PipeWire. So nothing here flushes the cache itself. The manager checks this on the
  laptop (see Testing).

### C. `install.sh` and the login-screen copy
- **`install.sh`**, right after a successful `sudo meson install`: if `/usr/share/sounds/andromeda-os/index.theme` exists
  and `${XDG_DATA_HOME:-$HOME/.local/share}/sounds/andromeda-os` exists (as a directory or a link), remove it with
  `rm -rf --` (removes a link, never its target), unless `${XDG_DATA_HOME:-$HOME/.local/share}/sounds` or the data
  directory itself is a link (then print a warning and leave it). Print `Removed the old Andromeda OS sounds from your home folder`.
  `--dry-run` prints the command. This makes the new sounds take effect at the log out the installer asks for, even
  before the extension's own pass (B) runs.
- **Marked `/usr/local` copy** (made by `andromeda-admin setup --login` when no `/usr/share` copy existed, spec 29 Rev 5).
  `/usr/local/share` comes before `/usr/share` in the default `XDG_DATA_DIRS`, so a stale marked copy there hides a newer
  installed one from every user and the greeter. `packaging/compile-schemas.py` (the finalizer that already removes the
  helper markers) deletes `/usr/local/share/sounds/andromeda-os` after an install whose sound theme was not installed
  under `/usr/local`, but only when that directory has the `.andromeda-managed` marker, is a real directory (not a link)
  and contains no links. It skips this under `$DESTDIR` (RPM builds) and never touches an unmarked copy. Print
  `Removed stale <path>` as the prune does.

### D. Test shells (`tools/nested.sh`)
- The keyfile gets an `[org/gnome/desktop/sound]` group with `theme-name` copied from the session
  (`gsettings get org.gnome.desktop.sound theme-name`) in every mode, `--gdm` and `NESTED_SYSTEM_BUS` included,
  because the sample cache is shared with the real session in every mode. If the read fails, use `'andromeda-os'`
  when `/usr/share/sounds/andromeda-os/index.theme` exists, else leave the group out.
- `--gdm`: Andromeda's greeter mode resets `theme-name` (`releaseGreeterSoundTheme`), so the copied value would be lost
  and the greeter would fall back to `freedesktop`. In that mode also write `event-sounds=false` in the same group: the
  nested greeter plays no event sounds at all.
- When the session's theme has no system copy but has a user copy (`${XDG_DATA_HOME:-~/.local/share}/sounds/<theme>`, a
  per-user install), copy it (`cp -a`, never through a link) into the nested home's `.local/share/sounds/`, so the nested
  Mutter finds the same files and never falls back to `freedesktop`.
- Add one line to the header comment that says why: sounds go to the session's Pulse server, where samples are cached
  by event name, so a nested shell must use the session's sound theme.

### Testing
- `tools/setup-test.js` (`syncBundledSoundTheme`, temporary data dirs):
  - packaged copy present: a marked user copy, an unmarked one and a symlink to a directory outside the data root are
    each removed; the link target and its files survive; a linked `sounds` parent makes it throw and changes nothing.
  - no packaged copy: a missing user copy is created exactly (marker included); a copy with one changed byte, an extra
    `.disabled`, a missing `.oga`, an extra file at the top level, or a `stereo` that is a symlink is replaced by an exact
    mirror; a current copy keeps its inodes and mtimes; a copy failure part-way (inject one) leaves the old copy byte-for-byte
    intact and no `.andromeda-os-*` directory behind.
  - the enable-time path (B) with no packaged copy and no user copy creates nothing.
- `tools/install-test.py`: with a fake `/usr/share` copy present (use whatever root override the test already uses, or
  add one), a stale user copy is removed after the stub install and the message prints; a linked `sounds` parent is left
  with the warning; `--dry-run` prints the command and changes nothing.
- `tools/package-test.sh`: a staged marked `/usr/local/share/sounds/andromeda-os` is removed by the finalizer; an unmarked one
  and a marked one containing a symlink are kept; nothing happens under `DESTDIR`.
- `tools/nested.sh`: `bash -n`; the generated keyfile (print it in a dry mode if one exists, else check by reading the
  script) has `theme-name` under `[org/gnome/desktop/sound]`.
- Checks: `tools/run-unit-tests.sh && tools/lint.sh`, `tools/package-test.sh`, `python3 -I tools/install-test.py`.
- Manager, on the laptop after merge and a log out: `pactl list samples` shows `bell-window-system` and
  `audio-volume-change` loaded from `/usr/share/sounds/andromeda-os`, no `~/.local/share/sounds/andromeda-os` exists, and
  Backspace in an empty GTK field plays Andromeda's bell. Then run a nested shell, make it ring a bell, and check the
  session's `bell-window-system` sample still comes from `andromeda-os`.

## Rev 11 (2026-12-08): uninstall from the command line

User request: the README gives one command that cleanly undoes an install at any time, for someone who changes their mind
after running the install command. Today the only way is the **Uninstall** button in Andromeda Settings > About (spec 28).
The command runs exactly the same code as the button (`lib/uninstall.js` `run()`); nothing about what gets removed changes.

### A. `install.sh --uninstall`
- New option `--uninstall`, listed in `usage()` ("Restore stock GNOME and remove Andromeda."). It can't be combined
  with `--build-only` or `--skip-deps` (message + `usage >&2`, return 2, like an unknown option). `--dry-run --uninstall`
  prints the commands it would run and changes nothing.
- It runs right after the existing root check and before everything else (no dependency install, no rpm-ostree check, no
  source checkout, no build). It never uses `sudo`: the helper's administrator steps go through `pkexec` as they do from
  the button, so the session's polkit dialog asks for the password.
- It needs the GNOME session: `DBUS_SESSION_BUS_ADDRESS` set and `org.gnome.Shell` owned on the session bus (check with
  `gdbus call --session ... org.freedesktop.DBus.NameHasOwner`). Otherwise print
  "Run the uninstall from a terminal in your GNOME session." to stderr and return 1.
- It finds the installed copy the way GNOME Shell does: `${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions/andromeda@kent`
  first, then `/usr/share/gnome-shell/extensions/andromeda@kent` (each counts only when its `metadata.json` exists).
  - None: print "Andromeda isn't installed." and return 0.
  - Found without `uninstall-cli.js` (Beta 8.0.3 and older): print, as one string,
    "This version of Andromeda can't be uninstalled from the command line. Run the install command to update it, then run this command again, or use Uninstall in Andromeda Settings > About."
    and return 1.
- It asks once, on `/dev/tty` exactly like `offer_restart` (under `curl | bash` stdin is the script; drain queued input
  first): print the button dialog's warning sentence (copy the body text from `prefsPages.js`), then
  `Uninstall Andromeda? [y/N] `. Anything but y/yes prints "Uninstall canceled." and returns 1. No terminal: print
  "The uninstall needs a terminal to ask before it starts." and return 1.
- Then `gjs -m "<dir>/uninstall-cli.js" </dev/tty` (stdin from the terminal so the account question can be answered, and
  so gjs never reads the rest of the piped script). `install.sh` returns its exit status. No restart offer, no
  log-out line from `install.sh` itself; the CLI prints the finish text.

### B. `uninstall-cli.js` (extension root, installed with every other extension file)
- Plain `gjs -m`, no GTK and no Shell modules. It imports `lib/uninstall.js` (which today only needs Gio, GLib, GObject
  and Pango) and whatever small helpers it needs. Keep `lib/uninstall.js` usable outside the Shell.
- Refuses to run as root, and checks the `org.gnome.Shell` owner itself too (same messages as A), so it also works when
  run directly: `gjs -m /usr/share/gnome-shell/extensions/andromeda@kent/uninstall-cli.js`.
- `path` is its own directory (from `import.meta.url`), the same value prefs passes as `this.path`. Settings: the
  schema id from `metadata.json` `settings-schema`; schema source from `<path>/schemas` when `gschemas.compiled` is there
  (parent: the default source), else the default source; same as the extension loader.
- Calls `run({settings, path, onProgress, chooseAccounts})` inside a `GLib.MainLoop`, quitting when it settles.
- `onProgress`: print each label on its own line when it changes (the restore label repeats per step; print it once).
- `chooseAccounts(names)`: print
  `` `${names.join(', ')} still use Andromeda on this computer.` `` and then
  "Keep it installed for them (k), remove it for everyone (r), or cancel (c)? [K/r/c] "; read one line from stdin:
  empty or k → `'account'` (the dialog's default), r → `'machine'`, c or end of input → `'cancel'`; ask again on anything else.
- Result, mirroring the dialogs in `prefsPages.js`:
  - `canceled`: "Uninstall canceled." exit 1.
  - `failures`: "Uninstall could not finish. These steps failed:", one failure per line, then "You can run the uninstall again." exit 1.
  - otherwise a heading line ("Andromeda is uninstalled", or "Uninstall could not finish" when `eraseError` is set), a
    blank line, then `uninstallFinishBody(result)`. Exit 0, or 1 with `eraseError`.
- Export the pieces a host test needs (for example a `main()` that takes `run`, an input reader and an output writer) so
  the test can fake `run()`; running the file as a script calls it with the real ones.

### C. README
- In **Install**, after "Run the same command again to update.": "To undo it, see [Uninstall](#uninstall)."
- **Uninstall** starts with the command, then keeps the button text:

  ```sh
  curl -fsSL https://raw.githubusercontent.com/kentallenduke/andromeda/stable/install.sh | bash -s -- --uninstall
  ```

  "Run it in a terminal in your GNOME session. It does the same as **Uninstall** in Andromeda Settings > About: it
  restores your GNOME settings, the login screen and the boot animation, deletes your Andromeda data and removes the
  installed files. It asks for your password once. From a checkout, run `./install.sh --uninstall`."
  Keep the existing paragraphs (other accounts, RPM, Meson fallback, deleting files by hand) after it, rewording only
  "the button" where it now also means the command.

### Not in scope: install and uninstall started at the same moment
`/run/andromeda-install.lock` keeps an uninstall off a running `meson install` (terminal installer or Settings update)
and stops a queued update from reinstalling after "Remove for Everyone". The third review (2026-12-08) found deeper
races that need an install and an uninstall started at once, or two accounts installing at once: the terminal installer
resetting the shared checkout during a Settings update (older than this Rev), a stale first-install wallpaper decision,
post-install wallpaper keys written after an uninstall's reset, and `directInstall` read before the helper takes the
lock. Each needs the whole install (checkout, build, Meson, post-install) under one lock shared with the updater.
Deferred: not a supported way to use either command.

### D. Window buttons (user question 2026-12-08, no code change)
Uninstall returns the title bar buttons to stock (close only) unless the user chose a layout. This already holds:
since Rev 6 Andromeda never writes `button-layout`; its default is `20_andromeda.gschema.override`, which is in the
install manifest, so erase deletes it and recompiles the system schemas. A user value always wins and is never touched.
Exception: the Rev 1 installer (2026-11-28 to 11-30) wrote a user value with no marker. It can't be told apart from a
user's choice, so it stays; resetting every `appmenu:minimize,maximize,close` would undo real choices. Such an account
runs `gsettings reset org.gnome.desktop.wm.preferences button-layout` itself if it never chose the buttons.

### Testing
- `tools/install-test.py`: `--uninstall` with `--build-only` returns 2; `--dry-run --uninstall` prints the `gjs -m` line
  and changes nothing; no extension → "isn't installed", 0; an extension dir without `uninstall-cli.js` → the update
  message, 1; no Shell on the bus → the session message, 1. Use the test's existing stubs/overrides for paths, `gdbus` and
  `gjs`; add an override for the extension roots only if none exists.
- New host test for `uninstall-cli.js` with a fake `run()`: progress labels printed once each; account answers
  (empty, k, r, c, EOF, junk then r); finish text for success, failures, `eraseError`, canceled; exit codes. Register it in
  `tools/run-unit-tests.sh`.
- Checks: `tools/run-unit-tests.sh && tools/lint.sh`, `python3 -I tools/install-test.py`, `tools/package-test.sh`
  (the new file is installed and in the install manifest).
- Manager, on the laptop after release: install with the one-line command, log out and in, then run the README's
  uninstall command; check the spec 28 Rev 7 leftovers are gone (`/etc/dconf/db/gdm.d/95-andromeda-*`,
  `/etc/firefox/policies/policies.json`, empty `/usr/share` folders) and the greeter journal has no cursor warning. After the user resets `button-layout` (the laptop has a Rev 1 user
  value) and logs out, title bars show close only.

## Rev 12 (2026-12-08): no restart prompt; Andromeda is on after the log-out and setup asks to restart

User request, during the observed 8.0.4 test: the terminal installer only installs Andromeda; Andromeda's own setup
sets up the login screen, boot animation and packages, and the restart is offered once, when setup finishes (its done
page already offers it). After the log-out Andromeda must already be on, so setup's "Finish setting up Andromeda"
notification shows (`setup/setupGate.js` shows it at startup while `setup-stage` isn't `finished`). Replaces Rev 2 and
Rev 8's ending.

- **Remove the restart prompt** (`offer_restart` and its call, and the "Restart your computer to finish installing
  Andromeda." line). Keep `ask_terminal` (the uninstall uses it).
- **Turn Andromeda on for the next log-in.** On Wayland the running Shell doesn't know a newly installed extension, so
  `gnome-extensions enable` fails before the log-out, and an earlier Uninstall leaves the uuid in `disabled-extensions`
  (spec 28 `disableSelf`). Replace the enable step: read `org.gnome.shell enabled-extensions` and `disabled-extensions`
  with `gsettings get`, add `andromeda@kent` to the first and remove it from the second with `gsettings set`, keeping
  every other entry and its order (do the list edit in `python3 -I -c` with `ast.literal_eval`, or a small gjs, not
  sed; GVariant `@as []` for an empty list). Write only when a key changes. If a write fails (locked key, no session
  bus), print "Could not turn on Andromeda. Turn it on in the Extensions app after you log back in." and go on.
  Then still try `gnome-extensions enable andromeda@kent >/dev/null 2>&1 || true` so X11 and a running copy pick it up
  at once. `--dry-run` prints the commands.
- **Ending.** After the "Installed Andromeda <version>" and "Commit" lines, print one of:
  - first install (no `/usr/share/gnome-shell/extensions/andromeda@kent/metadata.json` before `meson install`; the
    script already computes this for the wallpaper as part of `first_install`, but use a separate flag for "the system
    copy was absent", not the wallpaper marker): "Log out and log back in. Andromeda will ask you to finish setting it up."
  - update: "Log out and log back in to finish updating Andromeda."
- README **Install**: say the installer ends by asking you to log out and back in, and that setup then walks you
  through the rest and offers a restart at the end; drop any mention of the installer restarting.
- **Tests** (`tools/install-test.py`): no `Restart now?` prompt and no reboot `gdbus` call in any run; the enabled/disabled
  edit for: both empty; uuid only in disabled; uuid already enabled (no write); other entries kept in order; a failing
  `gsettings set` prints the message and the install still succeeds; first-install vs update ending lines; dry run.
  Remove or rewrite the tests for the restart prompt.
- **Manager check (laptop):** reinstall after the Rev 11 uninstall, log out and in: Andromeda is on, the "Finish
  setting up Andromeda" notification shows, setup runs, and its done page offers the restart.

### B. A throbber for the uninstall (user request 2026-12-08)
`uninstall-cli.js` shows the same live status line as the installer's Rev 9 throbber while each step runs.
- **When:** GJS has no isatty, so `install.sh` decides: it runs `gjs -m "$cli" --throbber </dev/tty` when
  `[[ -t 1 ]]` (and not `--dry-run`), else without the flag. `uninstall-cli.js` accepts `--throbber` when run directly.
  Otherwise (pipe, file, tests) print one plain line per label exactly as now.
- **What:** one bottom status line `<frame> <label> <m:ss>` (time since that label started), redrawn every 100 ms by a
  `GLib.timeout_add` and when the label changes. When the label changes, the finished label is printed as a normal
  line above (so the scrollback lists every step), and the new one takes the status line. Frames, UTF-8 detection,
  cutting the label to the terminal width minus one (width from `stty size </dev/tty` once at start, or `COLUMNS`,
  else 80), hidden cursor and `\r\e[K` clearing: exactly as Rev 9.
- **Prompts:** before `chooseAccounts` writes its question, stop the timer and clear the status line; restart it after
  the answer. Nothing else in the uninstall prompts on the terminal (polkit uses GNOME's dialog).
- **End:** clear the status line and show the cursor before the result text, also on failure and on `SIGINT`/`SIGTERM`
  (`GLib.unix_signal_add`; exit 130/143 after restoring the terminal). All timers removed before exit.
- **Tests:** `tools/uninstall-cli-test.js` with a fake terminal writer: labels print once each above the status line;
  the status line is cleared before the account question and before the result; non-terminal mode output is
  unchanged. Move the removed restart-prompt pty test (typeahead drained, fresh answer read) to the uninstall
  confirmation in `install.sh` (`ask_terminal`) in `tools/install-test.py`.

### C. Review fixes (2026-12-08)
- `install.sh` hands the uninstall to GJS with `exec gjs -m ...` (both branches), so a signal sent to the installer
  reaches the CLI, which restores the terminal.
- When `org.gnome.shell disable-user-extensions` is `true`, GNOME ignores `enabled-extensions` at log-in. After the
  enable step, if `gsettings get` returns `true`, print
  "Extensions are turned off in GNOME. Turn on the main switch in the Extensions app after you log back in." (stderr)
  instead of nothing; never change that key. The ending line stays.
- Not fixed: a helper warning on stderr during the uninstall can print over the throbber line. Piping the helper's
  stderr would need a reader to keep the helper from blocking; warnings are rare and still readable.

## Rev 13 (2026-12-09): Andromeda Outline is the beta's stock wallpaper
User: "beta-outline should be the beta default wallpaper", then picked "Extension beta too": the extension's prerelease
builds install **Andromeda Outline** and set it the way Rev 7 sets Prism & Ember. Prism & Ember stays installed as a
choice. Outline is original Andromeda artwork (`~/Documents/AndromedaOS/branding/wallpapers/artwork/beta-outline/`,
credited in that repo's `CREDITS.md`): the Prism layout as lit outlines with a glass betta ("beta") fish. It has no baked-in
text; a "prerelease" label overlay is a separate, unbuilt feature.

- **Files (already in the tree):** `data/backgrounds/andromeda/{prism,ember}-beta-outline-{light,dark}.jxl` (5120x3200
  16-bit JXL, 1.3 MB total) and `data/backgrounds/andromeda/andromeda-outline.xml`, the daily template. It is
  `andromeda-prism-ember.xml` with only the four image paths changed, so both slideshows share spec 81's schedule
  (6:00 Ember light, 11:00 Prism light, 17:00 Ember dark, 21:00 Prism dark, 1-minute fades).
- **Install:** the four JXLs go next to Prism & Ember's (meson `install_data`, RPM `%files`). The template is installed
  to `datadir/andromeda/` and compiled to `/usr/share/backgrounds/andromeda/andromeda-outline.xml` everywhere the stock
  one is compiled: the meson install script, the RPM `%post` (plus `%ghost` entry) and `andromeda-wallpaper.service`
  (one more `ExecStart=` line). Never in `packaging/extension-files.py`.
- **Picker:** `data/gnome-background-properties/andromeda.xml` gets a first entry "Andromeda Outline" for the new
  slideshow; "Andromeda Prism & Ember" stays.
- **Defaults:** the three keys in `data/glib-2.0/20_andromeda.gschema.override` and the URI that `install.sh` sets on a
  first install become `file:///usr/share/backgrounds/andromeda/andromeda-outline.xml`. Rev 7's rules are unchanged: set
  only on a first install, only when the slideshow file exists, all three keys writable or none, marker as before. An
  update never touches a user's wallpaper, so existing installs keep Prism & Ember; accounts that never picked a
  wallpaper follow the new system default.
- **Both slideshows are "stock":** everything that today compares against `STOCK_WALLPAPER_URI` (`lib/wallpaperSlides.js`
  and its users: `lib/stockSlideshow.js`, `lib/wallpaperBlur.js`, `features/darkTheme.js`, `features/statusBarFeature.js`)
  treats either URI as the stock slideshow, so the time-of-day theme and accent switch, blur and status bar behave the
  same on Outline. Uninstall resets a key whose value is either URI.
- **At 1.0:** the release that drops "Beta" switches the default back to Prism & Ember (the override and `install.sh`'s
  URI; one constant each). Whether Outline then stays in the picker is decided at that point.
- **Tests:** `tools/package-test.sh` covers the new files (mode 0644, exact bytes, both slideshows parse, every path
  exists in the stage, the picker lists both, none in `extension-files.py` output). `tools/install-test.py`: a first
  install sets the Outline URI. `tools/uninstall-test.js`: a key on either URI is reset; any other is kept.
  `tools/wallpaper-slides-test.js`: the Outline template compiles and gives the same slide at each test time as Prism &
  Ember. The probe coverage entry for the slideshow lists the new template.
- **README:** the line naming the installed slideshow names Outline as the beta's default and Prism & Ember as the other
  choice.

## Rev 14 (2026-12-10): The Outline betta is centered and smaller
User: "The betta fish isn't centered" and "should be a little smaller". The four `*-beta-outline-*.jxl` are rendered again
with the whole fish, fins included, centered on the image and about 14% smaller (scale 0.72 to 0.62). File names,
size, slideshow and defaults are unchanged.

## Rev 15 (2026-12-10): Outline is the only wallpaper, on every install
User: "make this the default for all installs for now", then "the non-beta version variants should be cut out entirely".
Replaces Rev 13's "Prism & Ember stays installed as a choice" and "existing installs keep Prism & Ember".

- **Removed:** the Prism & Ember slideshow: `data/backgrounds/andromeda/{prism,ember}-{light,dark}.jxl` and
  `andromeda-prism-ember.xml`, its picker entry, and every install, compile, service and packaging line for them. The masters
  stay in the AndromedaOS repo; Outline's four `*-beta-outline-*` files keep their names.
- **Existing installs, files:** an update already prunes unlisted files from the wallpaper folder
  (`packaging/compile-schemas.py`), so the images and the compiled slideshow go. It also deletes the one leftover template,
  `datadir/andromeda/andromeda-prism-ember.xml`.
- **Existing installs, accounts:** each time Andromeda enables in the user session, any of the three wallpaper keys (desktop,
  desktop dark, lock screen) whose own value is one of the five removed files becomes Outline. Nothing to record: the files are
  gone, so there is no choice to preserve. A locked key and every other wallpaper, including the user's own pictures, stay. An unset
  key already follows the system default. Until the account logs out after updating, its desktop may be blank.
- **Stock check:** `isStockWallpaperUri()` is true for Outline only. Uninstall also resets a key that still holds a removed file.
- **At 1.0:** whether Prism & Ember returns is decided then. A build name without "Beta", such as a nightly, changes nothing.

## Rev 16 (2026-12-10): Outline comes first in the wallpaper picker
User: "Make the beta wallpaper at the very top, must follow day/night cycle and be default". The last two already hold (spec 81's
slideshow, Rev 15's defaults). GNOME Settings sorts the list by name in byte order and shows no names, so the picker entry is named
"01 Andromeda Outline". GNOME pins its own "Default Background" above everything; Andromeda leaves that file alone, so Outline is
second where GNOME's entry is installed and first where it isn't.

Install and update add the GNOME Shell allocator drop-in for the next login using the user or package path in spec 23 Round 8 M2.

## Rev 17 (2026-12-15): Updating over an older build directory
`meson setup build -D<option> --reconfigure` stops with `Unknown option` when `build/` was configured before that option existed (Meson
1.12.1). So `-Dsystem-malloc-drop-in=false`, new in version 43, broke every update from version 42 or earlier; fresh installs were fine.
With an existing `build/`, `install.sh` first runs `meson setup build --prefix=/usr --reconfigure`, then the same command with the option.
Still never `--wipe`. The updater runs the target's own `install.sh`, so no change is needed on the installed side.

## Rev 18 (2026-12-25): Outline has the screen saver's betta and glass
User: "Update the wallpapers with the updated fish and triangles. Composition should be the same as before". The four `*-beta-outline-*.jxl` and the
picker tile are drawn again from the Prism & Ember screen saver's scene (162 Rev 4): the 3D betta and the round-cornered glass triangles, in the first
Outline's composition. File names, size, slideshow and defaults are unchanged. Source: AndromedaOS `generated-source/outline-betta3d/`.
