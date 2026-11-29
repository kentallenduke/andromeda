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
- **Source:** a git checkout in `${XDG_DATA_HOME:-$HOME/.local/share}/andromeda-source` (not under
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
