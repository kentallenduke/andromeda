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

**2. Windows had no minimize or maximize button.** GNOME's default `button-layout` is `appmenu:close`; Googlebook
windows have minimize, maximize and close. The extension never touches `button-layout` (spec 82), so the installer sets it
once: after "Enabling Andromeda", if the key has no user value and is writable (`tools/button-layout-unset.js`, GSettings
`get_user_value`; `dconf read` can't tell a system dconf default from a user choice), run `gsettings set org.gnome.desktop.wm.preferences button-layout 'appmenu:minimize,maximize,close'`
and print one line saying so. A layout the user already set is left alone; if the check fails, skip it with a note. Uninstall
doesn't revert it: it's an ordinary user preference by then. `--dry-run` prints the command as it does every other one.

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
