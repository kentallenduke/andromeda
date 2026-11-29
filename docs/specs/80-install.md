# 80 Install on another computer

User request 2026-11-21: "I think I'm at the point where I can finally download the andromeda extension to my other
devices. Check the features and see if there are any more gaps. Furthermore, make sure the installer is up to date
with all of the changes we made … Make sure the admin stuff installs correctly." Later the same day: "ship with the
cursor theme".

Three read-only audits of master (2026-11-21) found that a fresh checkout built the way the README says installs
without Quick Share or Phone Link, with no warning, and that a few things only this computer has (the cursor theme, a
reloaded firewall zone, the developer-only repair messages) aren't part of the install. The admin path itself checked
out: the policy's `exec.path` matches the installed helper, every subcommand the JS calls exists, a packaged helper
never runs code from a checkout or home folder, and setup's Fedora 45 package names resolve. This spec covers the
install only. The first-run setup changes are spec 29 Rev 8.

## 1. Andromeda Connect is part of every build
`connect/vendor` is gitignored, and `meson.options` defaults `connect` to `auto`, so without it the build only logs
`Skipping Andromeda Connect` (`meson.build:130-132`). No `andromeda-connectd`, D-Bus service, user units, firewalld
zone or NetworkManager drop-in gets installed, and Quick Share, Phone Link and Wi-Fi Direct are missing.

- `meson.options`: `connect` defaults to `enabled`. `-Dconnect=disabled` stays for development and CI.
- With `connect` enabled and no `connect/vendor`, `error()` reads: `Andromeda Connect needs its vendored crates.
  Run tools/vendor-connect.sh first (it needs a network connection and cargo), or configure with -Dconnect=disabled
  to build without Quick Share and Phone Link.` A missing `cargo` keeps Meson's own required-program error.
- `auto` keeps working as today, but its skip becomes a `warning()` naming the three missing features.

## 2. The prefix is /usr
Several paths are fixed at `/usr` (`meson.build:11` `wifi_direct_dir`, `lib/adminHelper.js:11`,
`helper/andromeda-wifi-direct-access`, `lib/phoneService.js:31`, `lib/compatibility.js:119`, the greeter assets
directory). A `/usr/local` install breaks Wi-Fi Direct and the connect service's activation.
- `meson.build` stops with `error('Andromeda installs into /usr only; configure with --prefix=/usr')` when
  `get_option('prefix') != '/usr'`.
- `tools/package-test.sh` and any other caller that configures another prefix switches to `--prefix=/usr` with a
  `--destdir` install.

## 3. GDM is a requirement
Spec 79 turns Andromeda off when GDM isn't the running login manager, and the RPM already has `Requires: gdm`.
- `meson.build`: `warning('GDM is not installed. Andromeda needs GDM as the login manager and turns itself off
  without it.')` when no `gdm` program is found (look in `/usr/sbin` too).
- README: see 8.

## 4. The Quick Share firewall zone is loaded after install
`data/firewalld/andromeda-quickshare.xml` is installed to `/usr/lib/firewalld/zones` (`meson.build:109`), but
firewalld reads new zone files only on reload, so the hotspot zone isn't active until the next reboot or reload.
- RPM: `BuildRequires: firewalld-filesystem`, `Requires(post): firewalld-filesystem`, and `%firewalld_reload` in
  `%post` (Fedora's macro, which does nothing when firewalld isn't running).
- Meson: an install script (`skip_if_destdir: true`, connect enabled only) runs `firewall-cmd --reload` only when
  `firewall-cmd --state` succeeds. A failure prints one line and doesn't fail the install.

## 5. Repair messages for an installed copy
`WIFI_DIRECT_MANUAL_INSTALL` (`lib/adminHelper.js:22`) says `Run sudo tools/install-wifi-direct.sh in the Andromeda
folder`, and `AdminHelperError` (`lib/adminHelper.js:28`) says `Run sudo ./gdm-install.sh in the extension folder`.
A system install has no `tools/` folder.
- Packaged install (the extension's `paths.json` exists, as `adminArgv` already checks): `Reinstall Andromeda to
  repair fast transfers` and `Andromeda's system helper is damaged. Reinstall Andromeda to repair it.`
- A development checkout keeps today's text.

## 6. The RPM spec
- `Recommends: plymouth-plugin-two-step plymouth-scripts plymouth-theme-spinner`: `plymouth_status`
  (`helper/andromeda-admin` ~1080) needs `two-step.so`, `plymouth-set-default-theme` and the `spinner` theme.
- `%config %{_sysconfdir}/NetworkManager/conf.d/50-andromeda-quickshare.conf` (plain `%config`, not `noreplace`: the
  Wi-Fi Direct helper requires the file's exact bytes, so a reinstall must restore it; RPM keeps an edited copy as
  `.rpmsave`). Review finding 2026-11-21.
- The cursor theme from 7 in `%files`, and its build dependencies in `BuildRequires`.
- `%firewalld_reload` from 4.

## 7. The Andromeda cursor theme ships with the extension
The `Andromeda` cursor theme (Graphite, built 2026-11-19 from original SVG masters) keeps its
source files and build instructions in `cursors/`. The build produces 17 MB of Xcursor files.

- **Sources.** Keep the 25 SVG masters, `cursors.json` and `build.py` in `cursors/`, with a short
  `cursors/README.md` that explains the files, build steps, Xcursor format and sizes.
  Don't copy `dist/`, `install_theme.py` or `__pycache__`. The artwork is the user's own and
  original; list it in `NOTICE.md` under the project license.
- **Build.** `build.py` gains `--out DIR` (default: today's `../dist/Andromeda`), and nothing else changes in what it
  draws. A new feature option `cursors` defaults to `enabled`. Meson checks the build's Python imports once at setup
  (`cairo`, `numpy`, `PIL`, and `gi` with `Rsvg` 2.0). Missing with `enabled` is an `error()` that names the Fedora
  packages (`python3-cairo python3-gobject librsvg2 python3-numpy python3-pillow`); with `auto` it's a `warning()`
  and no theme. A `custom_target` runs `build.py --out` into the build directory.
- **Install.** To `datadir/icons/Andromeda` (`index.theme`, `cursor.theme`, `cursors/`). The alias names must stay
  symbolic links, not copies (use `install_subdir(..., follow_symlinks: false)` or an install script; check the
  installed tree), files 0644, directories 0755. The sources in `cursors/` are not part of the extension tree: add
  `cursors` to `helper/treehash.py` `EXCLUDES`.
- **Login screen.** When `/usr/share/icons/Andromeda/cursor.theme` exists, the helper's `install` writes
  `cursor-theme='Andromeda'` under `[org/gnome/desktop/interface]` in the greeter's dconf keyfile, next to the keys it
  already writes (`helper/andromeda-admin` ~722), and `remove`/`purge` drop it with the rest. No new subcommand and no change to the pkexec argument
  shapes.
- **User session.** Selecting the theme for the user, and restoring their old one on uninstall, is spec 29 Rev 8's
  job. This spec only installs it.

## 8. README
- **Requirements** gains a row: `Login manager | GDM. Andromeda turns itself off under another login manager.`
  "Others may work" stays for distributions, not login managers.
- **To build** lists `cargo`, `rust`, `gcc` and the cursor build packages from 7.
- **Install** becomes:
  ```sh
  sudo dnf install meson glib2-devel python3 gjs cargo rust gcc \
      python3-cairo python3-gobject librsvg2 python3-numpy python3-pillow
  tools/vendor-connect.sh
  meson setup build --prefix=/usr
  sudo meson install -C build
  ```
  then the existing log out, enable, and setup text.

## 9. Dev files stay out of the installed extension
`packaging/extension-files.py` installs whatever `helper/treehash.py` doesn't exclude, so `AGENTS.md`, `meson.build`
and `meson.options` land in `/usr/share/gnome-shell/extensions/andromeda@kent`. Add them to `EXCLUDES` (with
`cursors` from 7, and `build`, the in-tree build directory the README's `meson setup build` creates; no tracked
file is named `build`). Keep `README.md`, `LICENSE`, `NOTICE.md` and `gdm-install.sh`: the last is the repair fallback
`adminArgv` uses. Both the install and the helper's GDM-copy hash use the same list, so they stay in step. After this
lands, an existing GDM copy reports a hash change until `andromeda-admin install` runs again, which is expected.

## Not in this spec
- Package managers other than dnf, pacman and apt-get (zypper), and `NetworkManager >= 1.58` on other distributions.
- The setup redesign (spec 29 Rev 8), including selecting the cursor theme for the user.

## Testing
- `tools/package-test.sh`: the default configure without `connect/vendor` fails with the 1 message; with it, the
  connect files install; `--prefix=/usr/local` fails with the 2 message; the installed tree has
  `share/icons/Andromeda/cursor.theme`, at least one alias that is a symlink, and no `AGENTS.md`, `meson.build`,
  `meson.options` or `cursors/` in the extension directory.
- `tools/admin-helper-test.js`: the two packaged messages and the two checkout messages.
- `tools/helper-test.sh`: the greeter keyfile gains `cursor-theme` only when the theme is installed, and `remove`
  takes it out again.
- `rpmspec -P packaging/andromeda.spec` parses; `glib-compile-schemas --strict --dry-run schemas/`;
  `python3 -I -m py_compile cursors/build.py`; `tools/lint.sh`.

## Rev 2: feature-complete check (2026-11-28)

User, 2026-11-28: "make sure that the installer you built adds all of the new things we've added. We are now
feature complete". Master 8e106161 was checked again: every tracked file outside the excluded directories lands in
the staged install byte for byte, the shared sound theme copy equals the bundle, every installed path is in `%files`,
and helper-test, admin-helper-test, setup-test, uninstall-test, package-test (with Connect), the unit suite and lint
pass. Two gaps:

1. **Hidden files and folders are never part of an install.** `helper/treehash.py` excludes only `.git` and
   `.andromeda-admin-copy` among hidden names, so a build or a `gdm-install.sh` copy from a working checkout also
   installs `.gitignore` and whatever tool folders sit in it (`.claude`, `.codex`, `.agents`, `.aws`, as empty
   directories or with their contents). `EXCLUDES` gains `'.*'`: any path component that starts with a dot is left
   out of the copy, the Meson manifest, the verifier and the tree hash. Nothing the extension reads at runtime is
   hidden.
2. **RPM dependencies.** `Recommends: nautilus-python` (the Files menu, the Computer and Apps pages and the Tote
   providers need it; setup can install it, but the package should bring it), and `Requires: python3-gobject`
   (About this computer runs `python3 -m files_computer.about_app` with GTK from PyGObject; it is only a
   BuildRequires today).

### Testing
- `tools/helper-test.sh`: a source tree with a hidden file, a hidden empty directory and a hidden directory holding
  a file yields none of them from `tree_entries`, and the helper's copy of that tree has none; the tree hash is the
  same with and without them.
- `tools/package-test.sh`: nothing whose path has a component starting with a dot is installed under the staged
  extension directory, and the recipe has the two new dependency lines.
