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
