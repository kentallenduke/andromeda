# 09 Companion app, admin helper and packaging

## Rev (2026-11-04): app removed

The companion app is gone, including its setup flow, launcher, desktop file, icon and
D-Bus client. Only the administrator helper and the extension's own preferences remain:
`prefs.js` + `prefsPages.js`, opened through Extension Manager, handle all settings.
The helper, verifier, tree hash, polkit policy and `gdm-install.sh` remain for the Login
screen switches. Meson installs `paths.json` beside the helper and `gdm-helper-path`
beside `gdm-install.sh`, containing the configured helper path for packaged installs.
Packaging installs the extension, schemas and helper. The earlier app design below is
historical and superseded by this revision.

## First-time setup: to do (user request 2026-11-06, not built yet)

The first-time setup, when it's built, installs the Ocean sound theme from
https://github.com/KDE/ocean-sound-theme and selects it, as `lib/sessionExit.js` plays
`/usr/share/sounds/ocean/stereo/desktop-logout.oga` and the sign-in sound comes from the theme.
That path is system-wide, so the install goes through the administrator helper, or the
path has to learn about a user-level copy. Fedora also packages it as `ocean-sound-theme`.
Licences: CC0-1.0, BSD-2-Clause, CC-BY-SA-4.0; list them in NOTICE.md if it's ever bundled.

The same setup also turns these on by default, with one administrator prompt, as a schema default can't reach them:
- Show on login screen (`andromeda-admin install`). The login animations live in that copy: the bouncer, curtain and user list cross-fade (spec 07). Without it a new user gets GNOME's stock greeter. The user-session entrance (`lib/desktopStartup.js`, `lib/startupChrome.js`, spec 07 Rev 10) has no key and already runs for everyone.
- Boot animation (`andromeda-admin plymouth-enable`, spec 07 Rev 16).

Each is a switch the user can turn off during setup, on by default. Until the setup exists, both stay manual rows under Lock & Login.

Boards: "Companion app — first-run setup", "main window", "new setup step: desktop layout".

## The `gdm` dconf profile (user decision 2026-11-07)

`/etc/dconf/db/gdm.d` only takes effect if a `gdm` dconf profile names `system-db:gdm`. Fedora ships one at `/usr/share/dconf/profile/gdm`; the Arch wiki says Arch doesn't, so `install` and `configure` there would report success while the greeter ignored the settings.

So `install` and `configure` create `/etc/dconf/profile/gdm` when no profile exists at `/etc/dconf/profile/gdm`, `/usr/share/dconf/profile/gdm` or `/usr/local/share/dconf/profile/gdm`, in the same transaction and before `dconf update`:

```
# Created by Andromeda. Removed when Andromeda is uninstalled.
user-db:user
system-db:gdm
file-db:/usr/share/gdm/greeter-dconf-defaults
```

An existing profile is never edited, even if it lacks `system-db:gdm`. `uninstall` and `purge` delete the file only if its first line is that comment, so a profile the user wrote stays. Nothing changes on Fedora.

## Shape
- App: GJS + GTK4/libadwaita, app id e.g. `io.github.kentallenduke.Andromeda` (name is a
  placeholder; avoid Google trademarks if ever published). Lives in a new top-level `app/`.
- Talks to the extension through the same GSettings schema (live changes) and to GNOME Shell's
  `org.gnome.Shell.Extensions` D-Bus interface (GetExtensionInfo for state/version/error,
  EnableExtension, ListExtensions for conflicts).
- Settings move from `prefs.js` into the app; `prefs.js` becomes a page with one button that
  launches the app. (Open question for the user: keep both or only the app.)
- Admin helper replaces `gdm-install.sh`: a script run through `pkexec` with a polkit policy;
  actions: install/refresh the system-wide extension copy (incl. lib/), write the gdm dconf
  profile + `dconf update`, copy the wallpaper and palette for the greeter, uninstall.
- Packaging: meson → RPM (later COPR). The RPM installs the extension system-wide so the
  user session and GDM share one copy, plus the app, helper and polkit policy.
- **Login-screen copy must never go stale or incomplete** (lesson from the lib/ bug, see
  README "The login screen has its own copy"):
  - The helper copies the whole extension folder, not a hand-kept file list (exclude only
    `docs/`, `tools/`, `.git`, `*.zip`).
  - After copying, it checks that every relative `import` in the copied JS and every file
    read from the extension's path exists, and fails loudly if not.
  - The app compares the installed copy with the user's (metadata version + a hash of the
    tree). If they differ: Overview banner "The login screen is out of date" + "Update login
    screen" (runs the helper, asks for the password), and the status row reads
    "Out of date" instead of "Up to date".
  - The setup flow's "Checking your computer" step includes this check, and the "Match the
    login screen" step refreshes the copy.
  - Applying needs a logout, never a reboot (the greeter restarts on logout).
  - Once the RPM installs the extension system-wide, user and login screen share one copy and
    this check only guards development installs.

## Setup flow (7 steps, window ~640×480, cards per board)
1 Welcome · 2 Checking your computer (GNOME version, Wayland, extension installed, conflicting
extensions with "Turn off") · 3 Choose what changes (feature tiles) · 4 Desktop layout (Dock:
Googlebook taskbar / Keep stock GNOME; App drawer: Googlebook drawer / stock; Workspaces:
ChromeOS desks / stock; Window buttons: minimize, maximize and close (sets
`org.gnome.desktop.wm.preferences button-layout` to `appmenu:minimize,maximize,close`;
stock is `appmenu:close`); "Keep all stock GNOME") · 5 Match the login screen (switch, asks for
password once) · 6 Magic Pointer (optional: assistant + API key) · 7 Almost done: "log out
once to finish. The login screen you'll see next already has the new look. No restart
needed." Buttons: Later / Log out now.

## Main window
Sidebar: Overview, Top bar & shelf, Quick Settings, Notifications, Tote & clipboard, Colors &
wallpaper, Lock & login screen, Magic Pointer. Overview: status banner (e.g. "GNOME was
updated to 52; the extension was turned off" + Check for update), status rows (extension
version/state, login screen up to date, Magic Pointer, recent errors), buttons Run setup
again / Copy debug report / Restore stock GNOME.

## *Rev 1* Decisions for the build (2026-11-03, user away; Claude decided)
- Name **Andromeda** everywhere (boards say "ChromeOS for GNOME" / "ChromeOS GNOME
  extension": replace). App id `io.github.kentallenduke.Andromeda`. Board sources (exact px/colors):
  `project/AppSetup.dc.html`, `project/AppMain.dc.html`, `project/SetupLayout.dc.html`.
- **prefs.js stays complete** (the extension can be installed without the app); it gains a
  first row "Andromeda app" → "Open" when the app is installed. No settings move out.
- Setup has **7 steps** (counter "n of 7"): Welcome, Checking your computer, Choose what
  changes, Desktop layout (SetupLayout board), Match the login screen, Magic Pointer
  (optional), Almost done. First run = no `~/.config/andromeda/app.ini` with `setup-done=true`.
- **Admin helper** `helper/andromeda-admin` (Python 3, stdlib only), run as root through
  `pkexec`. Subcommands: `install`, `configure`, `uninstall` (same options as today's
  `gdm-install.sh`: `hide-volume=`, `clock-left=`), plus `status --json` (no root: installed?,
  version, tree hash). Copies the whole tree except `.git docs tools app helper packaging
  *.zip schemas/gschemas.compiled`, then verifies every relative import and every
  `${…path}/<file>` reference resolves inside the copy, compiles schemas, copies greeter
  assets (via `tools/install-greeter-assets.js` from the source tree), writes the gdm dconf
  file `/etc/dconf/db/gdm.d/90-andromeda` and its locks file
  `/etc/dconf/db/gdm.d/locks/90-andromeda`, then runs `dconf update`. The locks cover only
  `org/gnome/shell`'s `enabled-extensions`, `disable-user-extensions` and `disabled-extensions`
  so greeter user settings cannot override extension loading. Both files are removed on
  uninstall. Fails loudly (non-zero, message) and leaves the old copy in
  place if verification fails (stage in a temp dir, then swap). Polkit policy
  `helper/io.github.kentallenduke.Andromeda.policy` (auth_admin_keep). `gdm-install.sh` becomes a
  thin wrapper with the same CLI so existing callers keep working.
- Tree hash: SHA-256 over sorted relative paths + file bytes of the copied set; helper and
  app share one implementation (`helper/treehash.py` + a GJS port in the app, same exclusions).
- Packaging (`meson.build`, `packaging/andromeda.spec`): extension to
  `/usr/share/gnome-shell/extensions/andromeda@kent`, app to `/usr/share/andromeda/app` with
  `/usr/bin/andromeda`, desktop file + icon, helper to `/usr/libexec/andromeda-admin`, policy to
  `/usr/share/polkit-1/actions`.

## Rev — Greeter sound theme (user, 2026-11-13)
The gdm dconf file `90-andromeda` also sets `[org/gnome/desktop/sound] theme-name='ocean'`,
so the login screen's theme sounds (volume change and others played through
`play_from_theme`) come from Ocean like the user session's. The greeter otherwise uses the
schema default `freedesktop`. libcanberra falls back to `freedesktop` per sound when Ocean
isn't installed, so the key is written unconditionally and isn't locked. Takes effect after
`sudo ./gdm-install.sh configure` (or `install`).

## *Rev 2* Helper security fixes (security audit 2026-11-19, user approved fixing)
Source: `mythos-audit/findings.md` H1-H3 (outside the repo). Three bugs let a process running as
the user get root through the helper. Each part below is one commit with a test in
`tools/helper-test.sh` (which never runs as root).

**A. Root never reads a path the user controls (H1).** `copy_greeter_assets` ran
`install-greeter-assets.js` as root, which copied whatever file the user's
`~/.cache/andromeda/greeter-palette.json` named as `wallpaperUri` into
`/usr/share/andromeda/greeter/wallpaper`, mode 0644 (`/etc/shadow` included).
- The palette export and the wallpaper are read by a child that runs as the installing user
  (`PKEXEC_UID`, else `SUDO_UID`): `setgroups([])`, `setgid`, `setuid`, then check the switch
  stuck. The child gives root bytes only: the validated colors/theme/blur and the wallpaper's
  contents. Root writes those two files itself; it never opens a user path.
- The wallpaper must be a regular file of at most 64 MiB whose first bytes identify PNG, JPEG,
  WebP, AVIF/HEIF (`ftyp`), JPEG XL or SVG. Anything else: no wallpaper (stock greeter
  background), with the existing "Wallpaper unavailable" message.
- With no installing uid (root ran the helper directly, uid 0): skip the palette and wallpaper.
- Test: a palette naming a file the user can't read, a symlink to one, a non-image and a
  65 MiB file each leave no wallpaper; a PNG is copied byte for byte.

**B. Test flags and `--source` can't be abused as root (H3).**
- `--dest`, `--no-dconf` and `--no-greeter` are refused with an error when `geteuid() == 0`.
  They exist for `helper-test.sh`, which runs unprivileged.
- In a packaged install (`paths.json` beside the helper), `--source` must resolve to `DEST`,
  otherwise the helper exits with an error; root installs only the root-owned packaged tree.
- The polkit action's `allow_active` becomes `auth_admin` (no retained authorization).

**C. Root runs only root-owned helper code (H2).** In a checkout install the extension ran
`pkexec <extension>/gdm-install.sh`, so root executed `gdm-install.sh`, `helper/*.py`,
`install-greeter-assets.js` and the source's `lib/greeterTheme.js`, all writable by the user.
- **Helper bundle.** A checkout install (`gdm-install.sh` or the extension's first `setup`) that
  is not itself running from the bundle installs it, root-owned, in the same layout `meson.build`
  uses: `/usr/libexec/andromeda/{andromeda-admin,treehash.py,verify.py,install-greeter-assets.js,
  greeterTheme.js}` (dirs 0755, files 0644, `andromeda-admin` 0755), the symlink
  `/usr/libexec/andromeda-admin`, and the polkit policy pointing at it. No `paths.json` (that
  file means "packaged"). A marker file records that the helper installed the bundle, so
  `purge` removes it and never touches RPM-owned files. `meson.build` also installs
  `lib/greeterTheme.js` into the helper directory.
- **Data only from `--source`.** `install-greeter-assets.js` imports `greeterTheme.js` from its
  own directory, never from the source tree. Running from the bundle, the helper executes nothing
  under `--source`: the tree is copied and verified (schemas compile) as data.
- **The bundle never updates itself through pkexec.** Once it exists, the extension's prompts
  run it and it does not reinstall the bundle from the checkout. Updating it needs a terminal
  run of `sudo ./gdm-install.sh` (the user deliberately runs checkout code as root there).
- **Extension callers.** One function in `lib/` builds the argv for all four call sites
  (`prefsPages.js` x2, `setup/setupGate.js`, `lib/uninstall.js`): if
  `/usr/libexec/andromeda-admin` resolves to a file owned by uid 0 whose directories up to `/`
  are root-owned and not group/other-writable, run `pkexec /usr/libexec/andromeda-admin
  <action> ... --source <extension path>`. The prompt then matches the policy's message.
  Otherwise (first install) fall back to `pkexec <extension>/gdm-install.sh` as today.
- **Version skew.** If the bundle's tree hash differs from the extension's own `helper/` +
  installer + `greeterTheme.js`, the extension still uses the bundle, and the Login screen page
  shows one line: "Login screen helper is out of date. Run `sudo ./gdm-install.sh` in the
  extension folder to update it."
- **Remaining risk, accepted:** the greeter copy of the extension is whatever the user's
  extension folder contains when `install`/`setup` copies it. It runs as the greeter user, not
  root.

## *Rev 3* Root copies the extension tree from bytes only (security audit M5, 2026-11-21)
Source: `mythos-audit/findings.md` M5 (outside the repo). `install`/`setup` from a checkout copied
the user-owned `--source` tree as root with `treehash.copy_tree`: each entry was resolved and
checked, then `shutil.copyfile(source / relative, target)` opened the path again by name and
followed symlinks. A process running as the user could swap a file for a symlink to a root-only
file between the check and the copy, and root copied it into
`/usr/share/gnome-shell/extensions/andromeda@kent/` with mode 0644. Rev 2 A's rule ("root never
reads a path the user controls") now covers the tree too.
- **The tree is read by the installing user.** `andromeda-admin` copies the source with the same
  forked child as Rev 2 A (`PKEXEC_UID`, else `SUDO_UID`; `drop_greeter_reader_privileges`).
  The child walks `tree_entries(source)` and streams the entries to root over a pipe as a
  `tarfile` stream (`mode='w|'`): directories and regular files only, each file added from a
  descriptor it opened itself (so a symlink swap can only expose what the user can already
  read). It sends no symlinks, devices, owners or times.
- **Root only unpacks bytes.** Root reads the stream into the staged directory itself: it
  accepts only `DIRTYPE` and `REGTYPE` members; every name must be relative, made of non-empty
  components other than `.` and `..`, without NUL or backslash, not excluded by `excluded()`,
  with its parent already created from the stream, and seen once. Files are created with
  `O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW` relative to the parent's directory descriptor,
  dirs 0755, files 0644 plus the exec bits the member declares. Caps: 256 MiB of file data and
  20 000 members (the tree is about 23 MiB today). Anything else aborts the install before the
  staged copy is used, with the error on stderr; the installed copy is unchanged (the
  transaction is not committed).
- **No installing user** (root ran the helper with neither variable set): the source was chosen
  by root, so the same child runs without dropping privileges. Test mode (`helper-test.sh`,
  unprivileged) runs the same child path as the current user.
- `treehash.copy_tree` stays for the unprivileged callers (`helper-test.sh`); `andromeda-admin`
  no longer imports it. `verify(prepared)`, `tree_hash` and `glib-compile-schemas` keep running on
  the root-owned staged copy only. `plymouth_files` and `copy_sound_file` already open with
  `O_NOFOLLOW` and are unchanged.
- **Tests** (`tools/helper-test.sh`): an install from a fixture tree gives the same `tree_hash`
  as the source; the root-side unpacker refuses a crafted stream with a symlink member, a
  hard-link member, `../x`, an absolute name, a duplicate name, a file under a missing parent,
  an excluded name, and a stream over each cap, and each refusal leaves the destination
  unchanged; a test that the copy path in `andromeda-admin` never calls `open`/`copyfile` on a
  path under `--source` from the parent process (patch the child's entry point and assert the
  parent only reads the pipe). Existing helper, package and uninstall tests still pass.
