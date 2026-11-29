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
