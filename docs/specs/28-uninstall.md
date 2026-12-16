# 28. Uninstall (user request 2026-11-07)

"On the extension settings, there should be a uninstall button that reverts all of the features and customizations we've done back to stock GNOME."

A button in preferences that undoes everything Andromeda changed outside its own folder, deletes its data, removes the extension and offers a logout.

This feature deletes things, so three rules come first.
- **Never follow a symlink when deleting.** The live `andromeda@kent` is a symlink to a git worktree in development. Remove the link itself and leave the target untouched. Don't call Shell's `UninstallExtension`: it recursively deletes the children of `extension.dir`, through a symlink, which would empty the worktree.
- **Only ever delete the fixed paths listed here,** built from `GLib.get_user_*_dir()`. Files that hold user content as well as ours get only our part removed.
- **Tests never touch the real system.** See Testing.

## Files
- `prefsPages.js`: the group and the dialogs.
- New `lib/uninstall.js`: the user-level steps. No St, Clutter or Shell imports, because preferences loads it. Imported statically: its own folder is about to disappear, so a dynamic import afterwards would fail.
- `helper/andromeda-admin`: new action `purge`.
- `tools/uninstall-test.js` and new cases in `tools/helper-test.sh`.

## Preferences
Last group on the Lock & Login page, titled "Uninstall", so the window's search finds it. One `Adw.ActionRow` titled "Uninstall Andromeda", subtitle "Restore stock GNOME and remove this extension", with a suffix button "Uninstall…" with style class `destructive-action`.

The button opens an `Adw.AlertDialog`, with "Cancel" as the default and close responses, and "Uninstall" with `Adw.ResponseAppearance.DESTRUCTIVE`:

> **Uninstall Andromeda?**
> This restores stock GNOME, including the login screen and boot animation, and removes this extension. It also deletes your clipboard history, Tote pins, Magic Pointer sign-ins and downloaded models, and desk names. The files you pinned are not touched. This can't be undone.

While it runs, the row reads "Uninstalling, this can take a minute…" and the group is insensitive. On success, a second dialog:

> **Andromeda is uninstalled**
> Log out to finish returning to stock GNOME.

Responses "Later" and "Log Out", the latter calling `org.gnome.SessionManager.Logout(uint32 0)` on the session bus. Either closes the preferences window. If the package manager owns the files (below), the body adds "To delete its files, run: sudo dnf remove andromeda".

On failure, show an alert naming the steps that failed and saying it can be run again. Every step is idempotent. If the administrator prompt is canceled or the system step fails, stop before anything else has changed.

## Order
1. **System**, only if something is there: read `gdm-install.sh status --json` with no privileges, and look for `/var/lib/andromeda`. If anything is installed, `pkexec <path>/gdm-install.sh purge`. Nothing there means no password prompt.
   Purge removes the helper-owned Stash CRX under `/var/lib/andromeda/browser` and its matching
   external extension manifests under `/usr/share/chromium/extensions` and
   `/usr/share/google-chrome/extensions`. Chromium removes the add-on on its next start.
   Packaged Stash files are removed by the package manager.
2. **Disable.** `org.gnome.Shell.Extensions.DisableExtension(uuid)` on the session bus, then poll `GetExtensionInfo` every 100 ms for up to 15 s until `state` is no longer ACTIVE. Timing out is a failure, and nothing below runs, because a running shell would write its state straight back. Then wait 1 s for the async writes that `disable()` starts.
3. **User state**, `uninstall.restoreUser()`, each item in its own try, collecting failures.
4. **Remove the extension**, only if step 3 had no failures, so a retry still has its schema and code.

## 1. System: helper action `purge`
- Add `purge` to the helper's actions. It takes no settings and is root only outside test mode.
- Boot animation first, since it can fail and takes the longest, so a failure there leaves everything else as it was. Set the theme to Fedora's stock `bgrt` with `plymouth-set-default-theme -R bgrt`, whatever is active now and whatever was saved at enable (user decision 2026-11-07): a custom theme such as `bgrt-pixel` doesn't survive. Skip the rebuild if `bgrt` is already the theme. If `bgrt` isn't installed, fall back to the existing `plymouth_disable`. Only `purge` does this: the Boot animation switch keeps restoring the saved theme. On CachyOS the stock theme is `cachyos-bootanimation` (spec 07 Rev 51, user decision 2026-12-14). Other themes' files stay on disk, unused.
- *Spec 07 Rev 47*: the boot animation also owns `/usr/share/andromeda/plymouth-shutdown/`, `/etc/tmpfiles.d/andromeda-plymouth.conf`,
  `/etc/systemd/system/andromeda-update-done.service`, its four `{reboot,kexec,poweroff,halt}.target.wants/` links and the runtime copy
  `/run/plymouth/themes/andromeda`. `purge` (and `plymouth-disable`) remove them, prune the parents that are left empty and unowned, and run
  `systemctl daemon-reload`; `purge --package-erase` does so before it attempts the initramfs rebuild, so an RPM erase that falls back to
  `remove` leaves none of them behind.
- Then exactly what `uninstall` does inside its transaction, with `dconf update`.
- Then delete `/var/lib/andromeda` (`plymouth-previous-theme`, `greeter`). In test mode that's the matching directories beside `--dest`. Reject a symlink at that path, as `plymouth_enable` does.
- A package-owned copy stays, as `uninstall` already guarantees through `COPY_MARKER`.
- `gdm-install.sh` already passes actions through. Check `helper/io.github.kentallenduke.Andromeda.policy` covers it.

## 3. User state
Audit each item against the code. `disable()` restores some of these already and not always unconditionally, so `restoreUser()` does each one again, and it must be harmless if already done. If a restore lives in a module preferences can't import, such as `writeAppReach` in `features/dynamicColor.js`, move its pure part into `lib/` and import it from both. Don't copy it.

**Other schemas, restored to the saved original, not to a default:**
- `org.gnome.mutter dynamic-workspaces` and `org.gnome.desktop.wm.preferences num-workspaces`, from `desks-saved-dynamic` and `desks-saved-count`, as `DesksFeature.restoreSettings` does. Then reset `workspace-names`.
- `org.gnome.desktop.interface` fonts, from `boldText.js`'s saved originals.
- `org.gnome.desktop.sound theme-name`, if it's `andromeda` or a legacy theme, from `chargingSound.js`'s saved original.
- `org.gnome.desktop.interface accent-color` and the Flatpak overrides, from the state in `~/.local/share/andromeda/flatpak-override.json`, through the existing journal logic that keeps the user's later edits. Read that file before deleting it.
- `org.gnome.desktop.a11y.interface reduced-motion` is temporarily changed by the GTK4 app-theme reload path, which restores it after 150 ms and in `disable()`; leave it.
- `show-banners` is the user's Do Not Disturb, the stock meaning. Leave it.

**Files with user content:**
- `~/.config/gtk-3.0/gtk.css` and `gtk-4.0/gtk.css`: strip our blocks, current and legacy, using `_stripAppBlocks`'s logic. Delete the file only if nothing is left but whitespace.
- `~/.local/share/flatpak/overrides/global`: as above.
- ~~My Computer for Nautilus: remove only the files listed by our `.local/share/nautilus-python/extensions/.andromeda-my-computer` ownership marker (entry point, package, schema and compiled translations), recompile the user schemas, then remove the marker. Unmarked user copies, system copies and unrelated files stay (spec 31 Rev 28).~~ Removed by spec 31 Rev 29.
- Nautilus: `lib/toteScripts.js` removes owned legacy scripts and Python menu providers using
  `uninstallLegacyScripts` and `uninstallExtensions`.
- Stash browser downloads (spec 87): remove the owned native host files and manifests, the Firefox
  Flatpak policy entry and its signed add-on files, and the journaled Firefox bus override. Keep
  other policies and overrides. Firefox keeps a `normal_installed` add-on after the policy is
  removed. Remove the add-on in Firefox to stop it from running.
- `~/.config/autostart/libcanberra-login-sound.desktop`: only if it has `X-Andromeda-Managed=true`.

**Our own files, deleted:**
- `~/.local/share/andromeda` (clipboard, models, web sign-ins, `quick-insert.json`, the Flatpak journal)
- `~/.cache/andromeda`, `$XDG_RUNTIME_DIR/andromeda`, `~/.local/share/tote`, `~/.local/share/sounds/andromeda`, plus `LEGACY_THEMES`' directories
- The fixed legacy `$HOME/.cache/andromeda` path too, when it differs from `GLib.get_user_cache_dir()/andromeda`: older greeter palette exports ignored `XDG_CACHE_HOME`. Build this legacy path from `GLib.get_home_dir()`; new exports use `GLib.get_user_cache_dir()`.
- `~/.config/gtk-3.0/{andromeda,chromeos-gnome,tonal}-colors.css` and the same files in `gtk-4.0` (generated app colors, separate from the shared `gtk.css`)
- `~/.local/share/applications/org.gnome.Andromeda.MagicPointer.Web.desktop`

A recursive delete enumerates with `NOFOLLOW_SYMLINKS`, and removes a symlink it meets rather than descending. Grep the code for any other path Andromeda writes and add it here if it's found.

**Last, Andromeda's own settings:** reset every key through `Gio.Settings` and `settings_schema.list_keys()`. Then remove the UUID from `org.gnome.shell disabled-extensions` and `enabled-extensions`.

## 4. Remove the extension
Take `~/.local/share/gnome-shell/extensions/andromeda@kent`:
- A symlink: delete the link and nothing else.
- A real directory, and `this.path` resolves inside it: delete it, as above.
- Absent, or `this.path` is under `/usr`: nothing to remove, and it's package-owned, which adds the `dnf remove` line.

## Known limit
Preferences running from a helper-made copy in `/usr`, with no user copy, can't reach the helper: that copy leaves out `helper/` and `gdm-helper-path`. The `status` call fails and Uninstall stops with a failure before changing anything. The Login screen switches already have this limit. It needs someone to have deleted the user copy by hand. Not fixed.

## Out of scope
Apart from the boot theme above, it only undoes what Andromeda did. Changes made by hand aren't known to the extension and stay, such as kernel flags and other extensions.

## Testing
No test may run the flow against the real session.
- `tools/uninstall-test.js`, under `gjs -m`, launched with `XDG_DATA_HOME`, `XDG_CONFIG_HOME`, `XDG_CACHE_HOME`, `XDG_RUNTIME_DIR` and `HOME` in a temporary directory, `GSETTINGS_BACKEND=memory`, `GSETTINGS_SCHEMA_DIR` at a compiled copy of the schemas. It refuses to start unless `GSETTINGS_BACKEND` is `memory` and `XDG_DATA_HOME` is under the temporary directory. The D-Bus calls and subprocess runs go through an injected object, so the test stubs them.
- Cases: a symlinked extension's target survives with every file intact, and a symlink inside a deleted directory is removed without touching its target; saved settings come back to their originals; a `gtk.css` with user rules keeps them and one with only our block goes; a Nautilus script and autostart file that aren't ours stay; `DisableExtension` timing out runs no later step; a failed step keeps the extension folder; a second run succeeds with nothing left to do.
- `tools/helper-test.sh`, test mode with fake Plymouth: `purge` removes the marked copy, sets `bgrt` even when another theme was saved, falls back when `bgrt` is missing, removes the state directory, a Plymouth failure leaves the rest, and a package-owned copy stays.

Unverified in a shell (no probes while prototyping). To check on a spare user or VM, not on the main session: the whole flow, and that a fresh login is stock.

## Rev 2: what Uninstall and package removal still left behind (2026-11-28)

User, 2026-11-28, after the feature-complete installer check listed them: "yes, close the uninstall and dnf remove
gaps". `lib/uninstall.js` had not changed since 2026-11-23 while features kept adding per-user files, and removing
the package without pressing Uninstall first left every system change the helper made.

### A. User state (`lib/uninstall.js`, `restoreUser`)
Every item is its own step, idempotent, and harmless when there is nothing to do. `restoreUser(settings)` gains a
second argument `{path, command}` (the extension path and the injected subprocess runner `run()` already has).

1. **State folder.** `GLib.get_user_state_dir()/andromeda` (`session.json` from session restore, the Connect
   daemon's `quick-share-received.json`) joins the `owned` list. `tools/uninstall-test.sh` and the test's start-up
   guard also require a temporary `XDG_STATE_HOME`.
2. **Connect daemon.** Before any file is deleted, run `systemctl --user stop andromeda-connectd.service` through
   `command`, so a running daemon can't write its folders back. Best effort: any error (no systemd, no such unit) is
   ignored and is never a failure. A daemon started without the unit exits by itself after 30 s idle.
3. **App names and icons** (Files > Apps and the app drawer's Rename / Change Icon). Two kinds of entry exist under
   `~/.local/share/applications`: a generated override (`X-Andromeda-Custom=true`), and the user's own entry with
   `X-Andromeda-Custom-Name` / `-Icon` and the saved `X-Andromeda-Original-*` fields.
   - `nautilus/files_computer/app_overrides.py` gains `AppOverrides.reset_all()`: holding the same `applications`
     lock as `_entry`, walk `applications/` and its subfolders without following any symlink; for each regular
     `*.desktop` file owned by the user, delete a generated override and restore the original fields of a
     customized user entry (the logic `reset()` uses, atomic write), and remove the custom icon it pointed to.
     Entries without our keys and files that don't parse as desktop entries are left untouched and are not
     failures (someone else's broken file must not block Uninstall). A failure on one of ours (it can't be
     deleted or rewritten, a folder can't be read) doesn't stop the rest; the errors are raised together at the end.
   - It is callable as `python3 -I <path>/nautilus/files_computer/app_overrides.py --reset-all` (exit 0, or 1 with
     the errors on stderr). The module imports only the standard library and `gi`, so `-I` works.
   - `restoreUser` first looks for the text `X-Andromeda-Custom` in the regular `.desktop` files under
     `applications/` (no symlinks followed; it reads the files itself, no subprocess; a file or folder it can't
     read is skipped and the scan goes on) and runs the command only when it finds one, so an account that never
     renamed an app needs no Python. A failing command is a failed step (`App names and icons`).
   - It runs before `~/.local/share/andromeda` is deleted, and that folder (it holds the custom icons) is kept
     when this step failed, like the Flatpak journal rule, so a retry still finds the icons.
4. **Window shape files.** `WINDOW_FILE` and `RESTORE_FILE` (`lib/appWindowShape.js`) are removed from
   `~/.config/gtk-3.0` and `gtk-4.0` with the generated color files. Only `disable()` removed them until now, which
   a Shell crash skips.
5. **Icon theme reload.** If `org.gnome.desktop.interface icon-theme` is still the temporary reload theme, put back
   the theme saved in it (`readReloadIconTheme` + `restoreReloadIconTheme`, `lib/appColors.js`), then delete
   `~/.local/share/icons/<reload theme>`.
6. **Phone settings from earlier versions.** `/org/gnome/shell/extensions/andromeda/phone/` (`name`, `devices`) and
   each `device/<id>/` (it holds the paired phone's certificate) are reset through `phoneSettings()`
   (`lib/phoneDevices.js`; move it to a module preferences can import if that file can't be loaded there). Ids come
   from dconf: skip any id that isn't a single safe path segment, because an invalid `Gio.Settings` path aborts the
   process. A missing schema skips the step. Versions before the Connect daemon stored many more keys there than
   today's schema lists, so the step ends with `dconf reset -f /org/gnome/shell/extensions/andromeda/phone/`
   through `command`, best effort (no `dconf` tool, or another settings backend, is not a failure).
   `~/.local/share/dbus-1/services/org.gnome.Andromeda.Connect.service` (written for a development daemon) joins
   the `owned` list beside the Phone service file, so nothing can start the daemon again.
7. **The finished dialog names the right command.** With a system copy left in `/usr`, `run()` asks
   `rpm -qf --quiet <system metadata.json>` through `command`. Owned by an RPM: `To delete its files, run: sudo dnf
   remove andromeda` (as today). Otherwise (a `meson install`, or no `rpm`): `To delete its files, run: sudo ninja -C
   build uninstall in the folder you installed Andromeda from.` `run()` returns `removeCommand: 'dnf' | 'meson'`
   beside `packageOwned`.

Deliberately left: `color-scheme`, `text-scaling-factor` and `enable-animations` chosen in first-run setup are the
user's own settings, like `show-banners`.

### B. Removing the package (`packaging/andromeda.spec`, `meson.build`, `helper/andromeda-admin`, README)
1. **`%preun`**, on erase only (`$1` is 0, never on upgrade): run the installed helper's `purge --package-erase`; if
   that fails (for example the boot image can't be rebuilt), run `remove`; never fail the transaction:
   `"%{_libexecdir}/andromeda/andromeda-admin" purge --package-erase || "%{_libexecdir}/andromeda/andromeda-admin" remove || :`.
   That removes the GDM dconf file, its locks and the Andromeda-made dconf profile, the greeter assets, live export
   and monitor record, marked cursor theme copies, the boot animation (back to `bgrt`) and `/var/lib/andromeda`,
   as the Uninstall button's system step does.
   - `--package-erase` is valid with `purge` only and skips the Wi-Fi Direct step (`uninstall_wifi_direct`): the
     NetworkManager drop-in is the package's `%config` file and the polkit rule its `%ghost`, so RPM removes both
     (keeping an edited drop-in as `.rpmsave`), and `%postun` reloads NetworkManager. Without it, a stopped
     NetworkManager makes `nmcli general reload conf` fail, the helper rolls back, and nothing is cleaned (review
     finding, 2026-11-28). `remove` already leaves Wi-Fi Direct alone.
2. **`%postun`**, on erase only: `%firewalld_reload` and `/usr/bin/nmcli general reload conf || :`, so the removed
   zone and NetworkManager drop-in stop applying (`Requires(postun): firewalld-filesystem`).
3. **`/usr/share/andromeda`** is owned: `install_emptydir` in `meson.build` and `%dir %{_datadir}/andromeda` in
   `%files`. The helper creates only `greeter` inside it.
4. **Helper, not packaged** (`PATHS` empty): after `uninstall`/`purge` deletes the greeter assets, remove their
   parent directory when it is a real, empty directory. A packaged helper leaves the package's directory alone.
5. **README, Uninstall**: after the Uninstall paragraph, how to delete the installed files: `sudo dnf remove
   andromeda` for the package, `sudo ninja -C build uninstall` for a `meson install` (plus what its install scripts
   created, which Meson doesn't track: the rest of the extension folder and `/usr/share/icons/Andromeda`). And the
   order: use Uninstall in every account first, because the button goes away with the files. Removing the files
   alone restores the login screen and boot animation (package only), but each account keeps its Andromeda settings
   and files; installing Andromeda again brings the button back.

Not changed: `purge` still deletes `/var/lib/andromeda` on a packaged install (the helper recreates it when
needed; `rpm -V` reports it until then), and no `%ghost` entries for helper-made files in `/etc`.

### Testing
- `tools/uninstall-test.js`: the state folder goes; the stop command runs before the first deletion and its failure
  is not a failure; with no `X-Andromeda-Custom` text no Python command runs, with one it runs once and its failure
  is a failed step that keeps the extension; a symlinked `.desktop` or folder is never read or followed; the two
  window files go from both GTK folders and a user file beside them stays; a stuck reload icon theme returns to the
  saved theme (or resets when none was saved) and its folder goes; phone keys and a device's keys are reset, an
  unsafe id is skipped; `removeCommand` is `dnf` when the injected `rpm` succeeds and `meson` when it fails or is
  missing.
- `tools/files-computer-test.py`: `reset_all()` deletes a generated override, restores a customized user entry
  (including a nested one and localized names), removes their custom icons, leaves foreign entries byte for byte,
  doesn't follow a symlinked folder or file, and reports a bad entry after finishing the others; the CLI's exit codes.
- `tools/package-test.sh`: the recipe's `%preun` and `%postun` bodies are extracted like `%post` and run against
  the stage: with `$1` = 1 nothing runs; with `$1` = 0 the helper is called with `purge`, then `uninstall` when
  `purge` fails, and the scriptlet still exits 0 (the calls are `purge --package-erase` and `remove`). `/usr/share/andromeda` is installed and in `%files`.
- `tools/helper-test.sh`: `purge --package-erase` never enters the Wi-Fi Direct step (drop-in and rule untouched,
  no reload) and still cleans the rest; the flag is rejected with any other action. An unpackaged `uninstall` and
  `purge` remove the empty assets parent, keep it when
  something else is inside or it is a symlink, and a packaged helper keeps it.

### Rev 2 review notes (2026-11-28, Claude's verdicts)
- Fixed: package erase with NetworkManager stopped left the login screen configured (`--package-erase`); a failed
  app reset no longer deletes the custom icons; one unreadable folder no longer hides overrides in its siblings; keys
  from older phone schemas are reset; the development Connect service file is removed.
- Skipped: a customized `.desktop` file the user made unreadable is not found by the scan and stays. Reading it is
  the only way to know it is ours.

## Rev 3: progress window with the squiggle meter (user request 2026-12-05)

"While andromeda is uninstalling, there should be a window that says uninstalling with a progress meter that has
the material squiggle."

### A. The window (`prefsPages.js`, new `lib/uninstallProgress.js`)
- After "Uninstall" is chosen, present an `Adw.Dialog` over the preferences window: `content_width: 400`,
  `can_close: false` (Escape and the close request do nothing), no header bar, title "Uninstalling Andromeda".
  Close it with `force_close()` when `run()` returns.
- Drop `window.sensitive = false/true`: an insensitive window grays out its dialog. The modal dialog blocks the
  window, and the existing `close-request` hold stays as it is. The row subtitle and insensitive group stay.
- Content, a vertical `Gtk.Box`, margins 24 on all sides, spacing 12:
  1. Heading "Uninstalling Andromeda", style class `title-2`, centered, wraps.
  2. Body "This can take a minute. Don't log out or turn off the computer.", centered, wraps, `dim-label`.
  3. The squiggle meter (B), `hexpand`, 16 tall, with `margin-top` 12 (via CSS class or `set_margin_top`,
     GTK has no St margin issue).
  4. The current step, left-aligned, wraps, style classes `caption` and `dim-label`.
- Text sizes come from the style classes, so Large Text grows the dialog.
- `lib/uninstallProgress.js` exports the meter and a `createUninstallProgress()` that returns
  `{dialog, setProgress(fraction, label)}`. GTK4/Adwaita only (no St, Clutter, Shell). `prefsPages.js` imports it
  **statically**, like `lib/uninstall.js`, and it imports `lib/squiggle.js` statically: the folder is deleted
  while the dialog is still showing.

### B. The meter
A `Gtk.DrawingArea` subclass (`GObject.registerClass`, GTypeName `AndromedaUninstallSquiggleMeter`) with a
`progress` property 0 to 1, drawn by the existing `drawSquiggle()` from `lib/squiggle.js` with `scale: 1` (GTK's
Cairo context is already in logical px and handles the device scale). It behaves like spec 29's setup meter
(`setup/setupDialog.js` `SquiggleMeter`), ported to GTK:
- Amplitude 0 below 10% and above 90%, 1 between; crossing animates over 500 ms, on with
  `cubicBezierEase(0.2, 0, 0, 1)`, off with `cubicBezierEase(0.3, 0, 0.8, 0.15)`. Starts at 0.
- The wave scrolls toward the end at half a wavelength per second while the amplitude is nonzero.
- Frames come from `add_tick_callback` with the frame clock's time; remove the callback when nothing moves and on
  `unmap`/`unrealize`, add it back on `map` if something moves. No GLib timers.
- When `Gtk.Settings` `gtk-enable-animations` is false: amplitude changes snap and the wave doesn't scroll.
- Color: `Adw.StyleManager.get_default().get_accent_color_rgba()`; redraw on its `notify::accent-color` and
  `notify::dark` (disconnect on unrealize/destroy).
- Progress changes jump, as in setup: no easing of `progress` itself.
- Accessible role `PROGRESS_BAR` with `Gtk.AccessibleProperty.VALUE_MIN` 0, `VALUE_MAX` 100 and `VALUE_NOW`
  updated with progress.

### C. Progress from `run()` (`lib/uninstall.js`)
`run({settings, path, onProgress})`, `onProgress(fraction, label)` optional and wrapped so a throwing callback
can't fail the uninstall. `restoreUser(settings, {path, command, onStep})` calls `onStep()` after each `step()`.
Values, in order (labels end with "…"):

| When | Fraction | Label |
|---|---|---|
| Before `status` | 0.02 | Checking the system… |
| Before `purge`, only if it runs | 0.12 | Restoring the login screen and boot animation… |
| Before `DisableExtension` | 0.35 | Turning off Andromeda… |
| Before `restoreUser` | 0.45 | Restoring your settings… |
| After user step n | 0.45 + 0.45 × min(1, n / USER_STEPS) | Restoring your settings… |
| Before `removeExtension` | 0.92 | Removing Andromeda… |
| Success, before returning | 1 | Done |

`USER_STEPS` is an exported constant equal to the number of `step()` calls in a run where every conditional
branch is taken; count it from the code and comment how. The purge step jumps to 0.12 so the wave is already
moving through the long Plymouth/initramfs wait and the administrator prompt.

### D. Ending
- Success: `setProgress(1, 'Done')`, wait 600 ms (`GLib.timeout_add`, source removed if the window goes away),
  `force_close()` the progress dialog, then present the existing "Andromeda is uninstalled" dialog.
- Failure: `force_close()` it at once, then the existing "Uninstall could not finish" alert. A second Uninstall
  makes a new progress dialog.

### Testing
- `tools/uninstall-test.js`: progress values on a full stubbed run are non-decreasing, start at 0.02, end at 1 with
  "Done"; no 0.12 when nothing needs a purge; a failure stops the sequence (no 1); a throwing `onProgress` doesn't
  change the result; the last user-step fraction is ≥ 0.85 (so `USER_STEPS` isn't far off).
- New `tools/uninstall-progress-shot.js` (gjs, `-m`): opens the dialog in an `Adw.ApplicationWindow` 640×520
  with a fake sequence, and with `--out DIR` saves PNGs through `Gtk.WidgetPaintable` + `Gtk.Snapshot` (like
  `tools/files-computer-shot.py`) at progress 0.02, 0.12, 0.6 and 1, in light and dark
  (`Adw.StyleManager.color_scheme`), names `progress-<light|dark>-<pct>.png`. Run it in a nested shell through
  `tools/nested.sh` (`NESTED_CHECK`, like `tools/files-nested.sh`), never on the user's display.

## Rev 4: Uninstall moves to About, with a new Reset all settings (user request 2026-12-06)

The user: "Uninstall should be put into the about section, along with reset"; asked which reset, they picked a new
"Reset all settings" row, at the bottom of About.

### A. The group
- `_createUninstallGroup(settings)` leaves the Lock & Login page. `_createAboutPage()` adds it as its **last** group,
  after `this._aboutPublish.group`, with `this._settings`. Both About hosts get it: the prefs window's About subpage
  and the Settings app's About page (spec 114), which both build the page through `_createAboutPage()`.
- Group title **"Reset and uninstall"**. Rows in this order:
  1. "Run setup again" (unchanged row and button).
  2. **"Reset all settings"**, subtitle "Put every option in Andromeda Settings back to its default", suffix button
     "Reset…" with `destructive-action`, `activatable_widget` = the button.
  3. "Uninstall Andromeda" (unchanged row, button, dialogs and flow). While it runs the whole group is insensitive, as
     today.
- The `settingsIndex.js` entries `run-setup-again` and `uninstall-andromeda` change only `page: 'about'`,
  `pageTitle: 'About'` (no `aboutSection`: the rows exist as soon as the page is built, so the title lookup finds
  them). The extension guard's "Uninstall…" notification action follows the index, so it now opens
  `about/uninstall-andromeda`. New entry after `run-setup-again`:
  `{id: 'reset-all-settings', page: 'about', pageTitle: 'About', title: 'Reset all settings', subtitle: 'Put every
  option in Andromeda Settings back to its default', keywords: ['defaults', 'restore', 'factory', 'start over'],
  key: null, kind: 'action'}`.

### B. Reset dialog
`Adw.AlertDialog`, "Cancel" the default and close response, "Reset" with `DESTRUCTIVE`:

> **Reset all settings?**
> Every option in Andromeda Settings goes back to its default, including the choices you made in setup and your
> Andromeda shortcuts. Your home screen, app order, Stash pins, clipboard history and desk names stay.

On "Reset": `resetAndromedaSettings(settings)` (C), then, if `get_root()?.add_toast` is a function, an `Adw.Toast`
"Settings reset" (timeout 3). Nothing else: the pages are bound to the keys and the features already follow
`changed::` on every key that a row writes.

### C. What is reset: `lib/settingsReset.js` (new, pure; Gio only)
- `RESET_KEYS`: sorted, unique union of
  - every `SETTINGS_INDEX` entry's `key` where `key` is set and `schema` is not (rows of GNOME's own schemas, Dark
    theme and Animations, stay: they are GNOME settings),
  - every `SHORTCUT_GROUPS` row whose `schema === ANDROMEDA` (GNOME's own shortcuts on the Keyboard page stay),
  - the rows with no index entry of their own: `dynamic-color-enabled` (Wallpaper colors switch), `lock-clock-tone`
    (clock color tone slider), `hot-corner-top-left`, `hot-corner-top-right`, `hot-corner-bottom-left`,
    `hot-corner-bottom-right` (Hot corners page), and `desk-label-enabled` (read by `deskSwitcherPlacement()` when
    `desk-switcher-placement` has no user value; resetting only the latter would turn an old `false` into "gnome").
- `resetAndromedaSettings(settings)`: a second `Gio.Settings({settings_schema: settings.settings_schema, backend: settings.backend})`,
  `delay()`, `reset()` every `RESET_KEYS` key, `apply()`; one dconf write.
- Everything else stays: user data (Stash, drawer and desktop layouts, pinned folders, quick settings tiles),
  saved `*-original` values that Uninstall and disable() restore from, setup/update/tips/nudge state, Quick Settings
  values chosen in their menus (Focus, Keep display on), Files window state, and the always-on feature keys with no
  row (Simpler preferences). The phone schema is not touched.

### D. Review notes
- Updates share the About page now: if `this._aboutUpdates.pending` is set when the user confirms Uninstall, show
  **"Wait for the update to finish"** / "Uninstall can start once Andromeda has finished checking for or installing an
  update." (one "Close" response) and start nothing. While Uninstall runs, the Updates group is insensitive too; a
  failed Uninstall makes it sensitive again. (A shell-side automatic update racing Uninstall was possible before this
  Rev and stays out of scope.)
- Resetting `dark-theme-schedule` applies the default schedule at once, exactly as picking it in its row does; that
  can switch GNOME's Dark theme. Intended.
- Known limit: the legacy fallback preferences window's built-in search covers only its main pages, so it no longer
  finds Uninstall (as it never found Version or Updates). The Settings app's search (SETTINGS_INDEX) does.

### Testing
- New `tools/settings-reset-test.js` (gjs -m): every `RESET_KEYS` key exists in the Andromeda schema; a `KEPT`
  list in the test names every other schema key, and `RESET_KEYS ∪ KEPT` equals the schema exactly with no overlap,
  so a new key fails the test until it is classified; `setup-stage`, `cursor-theme-original`, `tote-pinned`,
  `drawer-layout-custom` and `update-branch` are kept. With a temporary compiled schema and the memory backend
  (`GSETTINGS_BACKEND=memory` set before Gio loads, or `Gio.memory_settings_backend_new()`), changed reset and kept
  keys, call `resetAndromedaSettings`: reset keys are back to default, kept keys untouched.
- `tools/settings-index-test.js`, `tools/extension-guard-test.js`, `tools/settings-app-test.js`: the Uninstall
  row deep link and index expectations move from `lock-login` to `about`; the About page ends with the
  "Reset and uninstall" group and the Lock & Login page no longer has it.
- Probe: prefs page steps through `select.sh`; screenshot of About bottom at s1667 and s2.

## Rev 5: uninstall always drops the Andromeda OS sound theme (user report 2026-12-06)
User: "when uninstalling andromeda, the login sound still played. The sounds should be removed".

Cause: GNOME's own `/usr/share/gnome/autostart/libcanberra-login-sound.desktop` plays `desktop-login` from the
selected sound theme. Stock `freedesktop` has no `desktop-login`, so a stock session is silent. Setup selects
`andromeda-os`. Uninstall's `Bundled sound theme` step (`removeBundledTheme` in `lib/uninstall.js`, spec 29 Rev 5) resets
`theme-name` only when no copy of `andromeda-os` is left on the search path. But `install.sh`'s system install
puts an unmarked copy in `/usr/share/sounds/andromeda-os`, and that copy is still there while Uninstall runs. Any unmarked
user copy in `~/.local/share/sounds/andromeda-os` also blocks the reset. So `andromeda-os` stays selected and the
Andromeda sign-in sound keeps playing.

Change:
- `removeBundledSoundTheme` resets `org.gnome.desktop.sound theme-name` whenever it is `andromeda-os`, whether or
  not a user or system copy exists. `reset()` goes back to the schema default, so a distribution that makes
  `andromeda-os` its default keeps it. If the key is locked, the step fails ("Sound theme is locked") as today.
- File removal is unchanged: only a marked user copy (`.andromeda-managed`) is deleted. Unmarked user copies and
  every system copy stay on disk. They are harmless once the theme isn't selected.
- `removeBundledOcean` is unchanged. Ocean isn't Andromeda's theme, and the user may have chosen it.
- This also resets a user who picked `andromeda-os` on purpose while Andromeda was installed. That's intended:
  uninstall removes Andromeda's sounds, and only setup offers that theme anyway (GNOME Settings has no theme picker).
- When `theme-name` is `andromeda-os` only as a system value (a schema override or a dconf system database, no user
  value), `reset()` changes nothing and the system value stays. That's intended too: the user never chose it, and
  removing a system-wide choice is the administrator's job. So the step compares the saved user value
  (`get_user_value`), not the effective one: a system value or lock with no Andromeda user value never fails the
  step, and a saved `andromeda-os` under a lock fails it ("Sound theme is locked") instead of passing silently.
- The `systemInstalled` option of `removeBundledSoundTheme` has no use any more; drop it.

### Testing
- `tools/uninstall-test.js`: the Andromeda OS matrix now expects `theme-name` reset for every row with `andromeda-os`
  selected: unmanaged, managed, packaged and marked system copies, and missing. `oxygen` stays untouched. File
  expectations are unchanged. The PASS line says the theme is reset whenever it is selected.
- Same file, system default: a `Gio.Settings` built from a temporary compiled schema whose `theme-name` default is
  `andromeda-os` (memory backend). With a user value of `andromeda-os`, the user value is gone afterwards and
  `get_string` still returns `andromeda-os`. With no user value, nothing changes and nothing throws.

### Rev 5 b: uninstall deletes an unmarked user copy too (user decision 2026-12-06)
Asked whether Uninstall should also delete an unmarked `~/.local/share/sounds/andromeda-os`, the user said:
"yes when uninstaller runs". The `andromeda-os` name belongs to Andromeda, so any user copy is ours, whoever made it.
On the user's laptop, the AndromedaOS branding script had left one without the marker.
- `removeBundledSoundTheme` removes `${XDG_DATA_HOME}/sounds/andromeda-os` whenever it exists, with or without
  `.andromeda-managed`. It goes through `fixedFile`/`removeTree` as before, so a linked parent is still refused and a
  symlink at that path is removed as a link, never followed.
- Every system copy stays (packages and the admin helper own those). `removeBundledOcean` is unchanged:
  Ocean is not Andromeda's, and an unmarked Ocean copy stays.

#### Testing
- `tools/uninstall-test.js` Andromeda OS matrix: the `unmanaged` row now expects the user copy gone. A new row (or
  case) puts a symlink at `sounds/andromeda-os` pointing to a directory outside the data root. The link goes and its
  target directory and contents survive. A user copy with files the user added goes whole. A system-only copy stays.

## Rev 6: Uninstall removes everything Andromeda installed and changed (user request 2026-12-07)
User, after a stale sound theme copy hid the installed sounds (spec 93 Rev 10): "make sure ... the uninstaller wipes the
sound files and all andromeda edits entirely ... this is pretty important". An audit of every change Andromeda makes outside
its own folder found these gaps. Decisions: fable-solver, 2026-12-07 (the user's standing order is to send decisions there).

What still stayed after Uninstall on a one-line (`install.sh`) install:
- every installed file in `/usr` and `/etc` (extension, `/usr/share/sounds/andromeda-os`, cursors, wallpapers, schemas
  override, units, policies). The finish dialog only named `sudo ninja -C build uninstall`, and that is weaker than the
  README says: `meson-logs/install-log.txt` is rewritten by every `meson install`, lists no directories and no
  install-script outputs, and is user-writable, so it must never drive a root delete;
- `~/.local/share/andromeda-source` (the installer's clone and build, ~620 MB);
- the greeter's `last-uid` (written by the greeter into GDM's config home, `lib/greeterCover.js` via
  `features/loginScreen.js`), the cursor theme when setup's original was the default, Desktop launchers,
  the Files size column, `show-banners` left off by Do Not Disturb, `color-scheme` left dark by Power Saver,
  wallpapers picked from Andromeda's folder, and keys dropped from the schema in older versions.

Rules from the top of this spec still hold: never follow a symlink, delete only fixed paths, tests never touch the real system.

### A. Proof of a direct install: the install manifest (`meson.build`, new `packaging/install-manifest.py`)
- A final `meson.add_install_script(..., skip_if_destdir: true)`, after every other install script, writes a root-owned
  0644 `/usr/libexec/andromeda/install-manifest.json` (use the configured libexecdir):
  `{"version": 1, "files": [...], "firefoxPolicySha256": "<hex>" | null}`.
  - `files`: every destination from `meson-info/intro-installed.json`, normalized (`os.path.normpath`, absolute, no
    `$DESTDIR`), plus the outputs of the install scripts that Meson doesn't list (the extension tree's generated files,
    `schemas/gschemas.compiled`, `/usr/share/icons/Andromeda`, the generated `andromeda-prism-ember.xml`, the Firefox
    policy). Sorted, unique.
  - `firefoxPolicySha256`: the sha256 of `/etc/firefox/policies/policies.json` when `packaging/firefox-policy.py` wrote it
    during this install (it only writes when the file is absent); otherwise keep the value from the previous manifest if
    the file still has that hash, else `null`.
- RPM and other `DESTDIR` builds never get one. So the manifest's presence, plus `rpm -qf` not owning the extension's
  `metadata.json`, is what "direct install" means from here on, on any distro.
- `status --json` (helper) gains `"directInstall": true|false` (manifest present, a regular root-owned file not writable
  by others, parsed, version 1, and `rpm -qf --quiet` on the extension's `metadata.json` fails or `rpm` is absent).

### B. One administrator prompt for the whole uninstall (`helper/andromeda-admin`, polkit policy, `lib/uninstall.js`)
- New polkit action `io.github.kentallenduke.Andromeda.uninstall`, message "Authentication is required to uninstall
  Andromeda", `auth_admin` (same defaults as the existing action), matching argv1 `uninstall-session`. Check the policy
  file the way the existing action is matched.
- New helper action `uninstall-session` (root only outside test mode). It talks line by line on stdin/stdout:
  1. It prints `OTHERS <comma-separated user names>` (empty after the space when none): every account other than the
     caller (`PKEXEC_UID`) with a home under `/home` or a UID ≥ 1000 from `pwd.getpwall()`, that has `andromeda@kent` in
     its `enabled-extensions` (the existing `read_session_dconf`) or has `~/.local/share/andromeda`. An account it can't
     read counts as using Andromeda.
  2. It reads one line: `machine` or `account`. `account` → print `DONE` and exit 0 (nothing system-wide changes).
  3. `machine` → run today's `purge` (on an RPM install too). Print `PURGED` or `FAILED <reason>` and exit 1 on failure:
     nothing else changes, as today.
  4. It reads one line. `erase` → run C, print `ERASED` or `ERASE-FAILED <reasons>`. EOF or anything else → exit 0 without
     erasing. Prefs sends `erase` only after step 3 of the Order (user state) had no failures and the user link is gone, so
     a retry still has the code and schema.
- `lib/uninstall.js` `run()` starts this session through `pkexec <helper> uninstall-session` with stdin/stdout pipes
  (Gio.Subprocess) when anything system-wide exists (today's test, or `directInstall`). It replaces the separate `purge`
  call. Nothing there and not a direct install → no prompt, as today.
- **Other accounts.** No other accounts → send `machine` at once. Otherwise a second `Adw.AlertDialog`:
  > **Other accounts use Andromeda**
  > `<names>` still use Andromeda on this computer. You can keep it installed for them, or remove it for everyone.
  Responses: "Cancel", "Keep for Them" (default; `account`: only this account is restored, and the login screen, boot
  animation and installed files stay), "Remove for Everyone" (`DESTRUCTIVE`; `machine`: purge and erase run; those accounts
  lose Andromeda at their next login and keep their own per-account leftovers). Cancel closes the session before anything
  changed. The names go in one template string.
  This changes Rev 1 on multi-user machines only, where purge used to run always.

### C. Erase: deleting a direct install's files (helper, step 4 of B)
Runs only when the manifest is trusted (A), `rpm -qf` doesn't own `metadata.json`, and the choice was `machine`.
- Delete these trees whole (no symlink followed; a linked parent is refused): `/usr/share/gnome-shell/extensions/andromeda@kent`,
  `/usr/share/sounds/andromeda-os`, `/usr/share/icons/Andromeda`, `/usr/share/backgrounds/andromeda`, `/usr/share/andromeda`,
  `/var/lib/andromeda`, and `/usr/libexec/andromeda` last (the helper is running from there: it already holds its code).
- Then every manifest file outside those trees, only if it is absolute, has no linked parent, is a regular file or
  symlink (a link is removed, never followed), and its path contains `andromeda` (any case) or ends in the Stash id
  `capgaddkbamplhgooopknikmbilgjdgd.json`. Any other manifest entry is skipped and reported, never deleted.
- `/etc/firefox/policies/policies.json` only if its sha256 equals `firefoxPolicySha256`.
- A manifest file's parent directory goes only if it is now empty and `rpm -qf` owns no file in it (no `rpm`: only if
  empty and its path contains `andromeda`).
- Then, best effort, each failure reported but not fatal: `glib-compile-schemas /usr/share/glib-2.0/schemas`,
  `systemctl daemon-reload`, `udevadm control --reload`, `firewall-cmd --reload` when firewalld runs,
  `nmcli general reload conf`. Prefs then runs `systemctl --user daemon-reload`, best effort.
- An RPM-owned install never erases and never runs dnf: the finish dialog keeps "To delete its files, run: sudo dnf remove
  andromeda". Other packages (pacman, deb) without a manifest get the README fallback line.

### D. The installer's source folder (`lib/uninstall.js`)
Delete `~/.local/share/andromeda-source` (fixed path, `removeTree`, a link is removed not followed) only when no system
copy of the extension is left after this run (erase succeeded, or there never was one) and
`GIT_OPTIONAL_LOCKS=0 git -C <dir> status --porcelain` printed nothing. Otherwise keep it and name it in the finish
dialog. Don't test for unpushed commits: the installer's own clone is ahead of `origin/stable`.

### E. User settings and files (`lib/uninstall.js` `restoreUser`)
- **Cursor:** when the user value of `org.gnome.desktop.interface cursor-theme` is `Andromeda`: `reset()` if the saved
  original is unset, empty, `Andromeda` or the schema default; otherwise set the original. Today a missing original
  leaves `Andromeda` selected.
- **Files size column:** remove exactly `AndromedaFilesComputer::folder_size` from
  `org.gnome.nautilus.list-view default-visible-columns` (skip when the schema is missing).
- **Banners:** set `org.gnome.desktop.notifications show-banners` to true only if Andromeda's `focus-dnd-owned` is true
  and banners are off. A Do Not Disturb the user turned on outside Andromeda stays.
- **Power Saver dark theme:** if `dark-theme-power-saver-restore` is non-empty and `color-scheme` is `prefer-dark`, set it
  back (`default` means `reset()`). Read it before the settings reset erases it.
- **Wallpapers:** reset `picture-uri`, `picture-uri-dark` and the screensaver `picture-uri` when the user value starts
  with `file:///usr/share/backgrounds/andromeda/`, not only when it equals the slideshow XML.
- **Desktop launchers:** in the Desktop folder (`xdg-user-dir DESKTOP` / `GLib.get_user_special_dir`), delete regular,
  non-symlink direct children named `*.desktop` that have an `X-Andromeda-App-Id` key, and `.andromeda-launcher-*.tmp`.
  They are generated copies, not user content.
- **Swoop Share folder:** `rmdir` `~/Downloads/Swoop Share` (the folder `install.sh` and spec 59 use) only if empty.
- **Config folder:** own the whole `~/.config/andromeda`, not only `andromeda/phone`.
- **Old schema keys:** after the settings reset, and only with no failures, `dconf reset -f /org/gnome/shell/extensions/andromeda/`
  through `command`, best effort.
- **Packages:** never removed. From now on setup records the package names it actually installed
  (`~/.local/state/andromeda/installed-packages`, one per line, written by the setup step that installs them); the
  finish dialog lists them with a copyable `sudo dnf remove <names>` line. Read the list before the state folder goes.
- Kept on purpose (unchanged): `color-scheme`, `text-scaling-factor` and `enable-animations` chosen in setup; a manual Do
  Not Disturb; custom media-keys shortcuts (GNOME's own list); wallpapers outside Andromeda's folder; the Plymouth rule
  of Rev 1 (bgrt, user decision 2026-11-07).
- **Greeter:** purge removes `andromeda/` in GDM's config home (`/var/lib/gdm/seat0/config/andromeda`, or
  `/var/lib/gdm/.config/andromeda` before GDM 49), through the helper's existing GDM config access, no link followed.

### F. Sound
- Erase removes `/usr/share/sounds/andromeda-os`; Rev 5/5 b already reset `theme-name` and remove any user copy. A marked
  `/usr/local/share/sounds/andromeda-os` goes with purge as today.
- No cache step: gsd-sound watches every `sounds` directory and the sound settings and removes libcanberra's samples on a
  change. Never delete `~/.cache/event-sound-cache.tdb.*` (shared by all themes).

### G. Finish dialog
Four bodies, each one template string:
- erased: "Log out to finish returning to stock GNOME."
- kept for others: "Andromeda is still installed for `<names>`. Log out to finish returning to stock GNOME."
- RPM: today's text with `sudo dnf remove andromeda`.
- erase failed or no manifest: today's manual-steps text.
Plus, when they apply: "The installer's source folder was kept: `<path>`." and "Andromeda installed these packages: `sudo dnf
remove <names>`." Update `USER_STEPS` for the progress meter (Rev 3) and the README Uninstall section (the button, the RPM
line, the manual fallback).

### Testing
- `tools/uninstall-test.js`: stub the root session (scripted stdin/stdout). `erase` is never sent after a user-step failure,
  after "Keep for Them", or after Cancel; `account` restores this account only; each rule in D and E (cursor reset vs set,
  size column removed exactly, banners only when owned, power-saver scheme, wallpaper prefix, launchers with and without
  the key and a symlinked one, Swoop Share empty vs not, whole config folder, package list read before the state folder
  goes); every finish-dialog body.
- `tools/helper-test.sh` (test mode, fake root): `OTHERS` lists a fake account with Andromeda enabled and one with an
  unreadable dconf; `account` changes nothing; EOF after `PURGED` erases nothing; erase deletes the trees and only
  manifest paths containing `andromeda`; a planted manifest entry like `/usr/bin/bash` is skipped and reported; an edited
  Firefox policy stays; no manifest or an RPM-owned `metadata.json` → no erase; a linked parent is refused; greeter
  `andromeda/` config removed.
- `tools/install-test.py` and `tools/package-test.sh`: a direct install writes the manifest (normalized, script outputs
  included, Firefox hash only when written); a `DESTDIR` build writes none; `status --json` reports `directInstall`.
- Checks: `tools/run-unit-tests.sh && tools/lint.sh`, `tools/helper-test.sh`, `tools/package-test.sh`,
  `python3 -I tools/install-test.py`, `glib-compile-schemas --strict --dry-run schemas/` if a key is added.
- Owed, manager with the user: one real uninstall on a spare account or VM (nothing in B/C was run live), then
  `ls /usr/share/sounds /usr/share/gnome-shell/extensions` and `pactl list samples`.

## Rev 7: leftovers found after a real uninstall (user report 2026-12-08)
The user uninstalled Beta 8.0.3 on their laptop (installed 12-06 with `install.sh`, updated twice through Andromeda's
updater, then "Remove for Everyone"). Every manifest file and every tree in C went. These stayed:
- `/etc/firefox/policies/policies.json` (the Stash policy, pointing at the deleted XPI). The 12-06 install wrote it
  before the manifest existed; the two later updates found an identical policy, so `install()` returned nothing and
  A recorded `firefoxPolicySha256: null`. Every Beta tester who installed before Rev 6 and updated since has this.
- `/etc/dconf/db/gdm.d/95-andromeda-cursor` (and `95-andromeda-os-sound`) from the OS branding `install_theme.py`.
  Their first line is the marker plus ` (branding/cursors/source/install_theme.py)`, so spec 07's exact-line test never
  matched, and nothing removes the drop-in on uninstall anyway. Uninstall deleted `/usr/share/icons/Andromeda`, so the
  login screen now asks for a missing theme: journal `Could not load cursor 'default': No file found` at every greeter.
- Empty `/etc/opt/chrome/policies`, `/etc/opt/edge` and `/usr/share/microsoft-edge`: C removes only a file's own parent.
- `~/.local/share/nautilus-python/extensions/__pycache__/andromeda-*.cpython-*.pyc` for the providers uninstall removed.
- `AndromedaFilesComputer::folder_size` in `org.gnome.nautilus.list-view default-column-order`.

Not ours, unchanged: `/etc/plymouth/plymouthd.confe` comes from a `sed -ie` typo in Fedora's
`plymouth-set-default-theme` (line 143), not from the helper.

### A. Firefox policy hash (`packaging/firefox-policy.py`, `packaging/install-manifest.py`)
- When the existing policy already matches ours (`existing_policy_matches` true), the install records it as ours:
  `firefoxPolicySha256` is the sha256 of the bytes on disk (not of our source bytes: erase compares the file on disk).
  A different policy is still never recorded or touched (spec 87 Rev 4). This heals pre-Rev 6 installs on their next update.
- A `DESTDIR` build is unchanged.

### B. Branding drop-ins on the login screen (`helper/andromeda-admin`; spec 07 Rev 33 item 2 changes with it)
- A drop-in counts as the branding one when it is a regular, root-owned file not writable by group or others, and its
  first line *starts with* the marker: `# Andromeda OS cursor theme for the login screen` for `95-andromeda-cursor`,
  `# Andromeda OS sound theme for the login screen` for `95-andromeda-os-sound`. Read at most one short line; any other
  file is left alone, as today.
- `configure`/`install` delete both (our `90-andromeda` sets the same keys), and so do `uninstall` and `purge`, in the
  same transaction as `90-andromeda`, followed by the dconf update that already runs.

### C. Empty parent folders (erase, `helper/andromeda-admin`)
After a manifest file goes, walk up from its parent: remove each directory while it is empty, `rpm -qf` owns no file in
it (no `rpm`: its path contains `andromeda`), and it is not one of `/`, `/etc`, `/etc/opt`, `/opt`, `/usr`,
`/usr/share`, `/usr/lib`, `/usr/lib64`, `/usr/libexec`, `/var`, `/var/lib` (under the test root in test mode). Stop at
the first one that stays. A non-empty directory is never an error.
A manifest file that is already gone (a retry after a failed `rmdir`) still gets this walk from its parent.

### D. User side (`lib/toteScripts.js`, `lib/uninstall.js`)
- Removing an owned Nautilus provider also removes its byte-code: regular, non-symlink files in the sibling `__pycache__`
  named `<module>.<tag>.pyc` (and `.opt-*.pyc`), where `<module>` is the provider file name without `.py`. Then `rmdir`
  `__pycache__` only if empty (GSConnect keeps its own there).
- The full uninstall also removes that byte-code for each known provider name whose `.py` is already gone (an older
  version removed the provider when the user turned it off). A `.py` that is present but not ours keeps its byte-code.
- "Files size column" also removes exactly `AndromedaFilesComputer::folder_size` from `default-column-order`.

### Testing
- `tools/install-test.py`: a pre-existing identical policy is recorded with the on-disk hash; a different one is not;
  a later manifest keeps it.
- `tools/helper-test.sh` (test mode): both branding drop-ins (with the suffix line) go on configure and on uninstall/purge;
  a drop-in with a different first line, a group-writable one and a symlink stay; erase removes a chain of empty parents
  and stops at a non-empty one, an rpm-owned one (stub) and the protected roots.
- `tools/uninstall-test.js` / the toteScripts tests: provider removal deletes its `.pyc` files only, keeps another
  module's, and leaves a non-empty `__pycache__`; the column-order entry goes and the rest keep their order.
- Review note (declined): Preferences does not start the administrator step for branding drop-ins alone. They exist
  only where the OS branding script ran; with a system install the step runs anyway.
- Owed, manager: the user's laptop already lost the installed copy, so leftovers there are cleaned by hand (the command
  in the 2026-12-08 report); the next real uninstall checks the greeter log for the cursor line.

## Rev 8: uninstall offers a restart (user request 2026-12-08)

User request after the observed 8.0.4 uninstall: an uninstall that removed Andromeda's system files ends by asking for
a restart, like setup does after an install (spec 93 Rev 12). The uninstall already reloads firewalld, NetworkManager,
udev and systemd; the restart is the clean finish, never forced.

- **When (`lib/uninstall.js` `run()`):** add `result.restart`, true only when this run changed system state for the
  whole machine and nothing is left for the user to remove by hand: the helper ran the machine-wide path (`machine`
  chosen, or the `purge` fallback), `keptFor` is unset, `eraseError` is unset and `removeCommand` is unset. Otherwise
  false (Keep for Them, RPM/Meson installs that still need a command, failures).
- **Text (`uninstallFinishBody`):** when `restart` is true the first sentence is
  "Restart your computer to finish returning to stock GNOME." instead of the log-out sentence. Every other case keeps
  its text.
- **Shared call:** export `requestRestart()` from `lib/uninstall.js`: `org.gnome.SessionManager.Reboot` on the session
  bus with no timeout (GNOME shows its restart dialog, which lists unsaved work and can be canceled); resolves true on
  success, false on any error.
- **Settings (`prefsPages.js` finish dialog):** when `result.restart`, the responses are Later / Restart (`restart`,
  suggested appearance) instead of Later / Log Out; Restart calls `requestRestart()` and closes the window when it
  returns; on false log "Unable to restart" with `console.error` and close. Log Out stays for every other case.
- **Terminal (`uninstall-cli.js`):** after the finish text, when `result.restart` and stdin is a terminal, discard input
  typed during the uninstall (non-blocking reads until empty, like `install.sh`'s `ask_terminal`), then ask
  `Restart now? [y/N] `; only y or yes (any case) calls `requestRestart()`; on false print
  "Restart canceled or unavailable; restart from the system menu when you're ready." Exit status is unchanged by the
  answer. Make the prompt injectable in `main()` for tests.
- **Tests:** `tools/uninstall-test.js`: `restart` for machine + direct install erase (true), purge fallback without
  removeCommand (true), Keep for Them, `removeCommand` dnf/meson and `eraseError` (false); `uninstallFinishBody`
  wording for both. `tools/uninstall-cli-test.js`: prompt shown only with `restart`, y/yes/YES restart, Enter/n/EOF
  don't, failure message, exit codes.
- **Manager check (laptop):** the next real uninstall shows the restart question and GNOME's restart dialog on y.

### B. Every copy of the Swoop Share firewall zone goes (user request 2026-12-08)
The zone is installed as `/usr/lib/firewalld/zones/andromeda-quickshare.xml` (manifest; erase already removes it). A
permanent copy in `/etc/firewalld/zones/` survives the uninstall: firewalld writes one when the zone is changed with
`--permanent`, and `tools/install-connect.sh` once created one with `--new-zone-from-file`. The zone name is
Andromeda's, so a machine-wide removal deletes it too; the installer keeps adding the `/usr/lib` copy as today.
- **Helper (`helper/andromeda-admin`):** in the machine-wide paths, `erase_install` (direct install) and `purge` with
  `--package-erase` (RPM `%preun`), remove `/etc/firewalld/zones/andromeda-quickshare.xml` and
  `/etc/firewalld/zones/andromeda-quickshare.xml.old` if present, as regular files only (no symlink following; reuse the
  helper's safe removal for `/etc` files), before the existing `firewall-cmd --reload`. In `purge --package-erase` add
  that reload too if it doesn't run there (skip when firewalld isn't running, same check as erase). Test mode maps
  `/etc` under the destination like the other `/etc` paths. A failure is a warning (`greeter_warning` style), never
  a failed uninstall. Not for "Keep for Them".
- **Tests (`tools/helper-test.sh`):** staged `.xml` and `.xml.old` are removed by erase and by `purge --package-erase`;
  a symlink at that path is not followed (the link goes, its target stays) or is refused, matching how the helper
  treats other `/etc` files; absent files are fine; Keep for Them leaves them.

### C. Restart means restart now (user request 2026-12-08)
Choosing to restart (setup's done page after an install, the uninstall question in the terminal, the uninstall
finish dialog in Settings) already is the confirmation, so it must not open GNOME's restart dialog on top.
- **One call, `lib/uninstall.js` `requestRestart()` (rename the module export only if it reads better; keep one
  shared function, Gio and GLib only):** first `org.freedesktop.login1.Manager.Reboot(false)` on the system bus
  (non-interactive: no polkit prompt; logind reboots at once and GNOME's session ends like at any shutdown). If that
  call fails (for example polkit wants a password because another user is logged in, or an inhibitor blocks it),
  fall back to `org.gnome.SessionManager.Reboot` (GNOME's dialog), so a restart never silently fails. Resolve
  `'rebooting'`, `'dialog'` or `false`.
- **Setup (`setup/setupGate.js` `_reboot`):** same order: logind first, and only when it fails the existing path that
  closes the card and then calls `org.gnome.SessionManager.Reboot` (keep that ordering and the
  "card would paint above GNOME's dialog" handling for the fallback); when neither works, the existing
  `_rebootFailed` page. Use the shared function only if it fits the card's cancel/active handling; otherwise mirror
  its order here.
- **Wording, because unsaved work in open apps is not protected by GNOME's dialog any more:**
  - terminal: `Restart now? Unsaved work in open apps will be lost. [y/N] `
  - Settings finish dialog and setup's done page: add the sentence "Save your work in open apps first." to the text
    shown with the Restart button (setup: the done page body when a restart is offered; Settings: append to the
    body when `result.restart`). One string per sentence.
- **Tests:** `requestRestart()` with injected bus calls: logind success (no SessionManager call), logind failure →
  SessionManager, both fail → false. `tools/uninstall-cli-test.js` prompt text. Setup's reboot order in whatever host
  test covers `setupGate` today (add a small one if none; keep it display-free).

### Review decisions (2026-12-08)
- Setup's fallback stays fire-and-forget: once logind refuses, the card closes and GNOME's restart dialog owns confirm
  and cancel; no failure page. GNOME Session answers a Cancel with an error, so waiting for its reply would report a
  cancel as a failure, and logind and GNOME Session both failing can't happen while setup runs in a GNOME session.
  This replaces the "`_rebootFailed` page when neither works" line in C.
- `purge --package-erase` removes the zone overrides first, before any purge path check or the Plymouth step, because
  RPM falls back to `remove` when anything later in purge fails.

## Rev 9: uninstall offers to remove the Chromium setup installed (user request 2026-12-09)
Spec 29 Rev 17 can install Flathub's `org.chromium.Chromium` for the user, with a marker in `~/.local/state/andromeda/installed-flatpaks`. Packages stay "never removed" (Rev 6); this Flatpak can be removed without root, so uninstall offers it.

- `run()` in `lib/uninstall.js` reads `readInstalledFlatpaks()` next to `readInstalledPackages()`, before the state folder goes. The `Andromeda state` step keeps `installed-flatpaks` as it keeps `installed-packages`, and the final cleanup deletes both.
- **Prefs** (`prefsPages.js`, `Uninstall Andromeda?`): when the list has `org.chromium.Chromium` and `flatpak info --user org.chromium.Chromium` succeeds, the dialog gets a `Gtk.CheckButton` as `extra_child`: `Also remove Chromium, which setup installed for Glint`. It's checked, unless `~/.var/app/org.chromium.Chromium/config/chromium/Default` exists: then the user has opened it as their own browser, and it's unchecked.
- **Checked:** after the user steps, run `flatpak uninstall --user -y --noninteractive org.chromium.Chromium`, best effort. Runtimes stay. A failure isn't an uninstall failure.
- **Unchecked or failed:** the finish dialog adds `Setup installed Chromium for Glint: flatpak uninstall --user org.chromium.Chromium` (one template string), next to the packages line. Update `USER_STEPS` if the step counts toward the meter.
- **CLI** (`uninstall-cli.js`): no prompt; it prints the same line when the marker lists Chromium.

### Testing
`tools/uninstall-test.js`: the marker read before the state folder goes; the check box absent without the marker or when `flatpak info` fails; its default with and without the `Default` folder; checked → the uninstall argv runs once, and a failure prints the line; unchecked → no argv and the line; the CLI prints the line.

## Rev (2026-12-10) Nightly preparation

The user cleanup disables and stops `andromeda-promote.timer`, stops any running preparation or publish unit,
and clears the timer's persistent stamp. The Andromeda config and state cleanup also removes `promote-hold`,
install history, sweep verdicts, the nightly draft and its logs. Package removal or direct-install cleanup removes
the shipped units and notification launcher.

Uninstall removes the marked GNOME Shell allocator drop-in and prunes its empty directory as described in spec 23 Round 8 M2.

## Rev 10. Restore guarded extensions on uninstall (2026-12-14)

After the Shell state poll and the one-second drain, the dialog and CLI restore installed
extensions recorded by the guard (spec 77). Uninstall removes the guard's additions to
`disabled-extensions` and puts back explicit enables in `enabled-extensions`. The two writes
are staged together, before clearing Andromeda's keys or removing its schema. A failure names
the restore step and leaves the record for retry.

On systems with `ID=ubuntu` in `/etc/os-release`, an unset record allows legacy recovery for
Ubuntu Dock, Ubuntu AppIndicators, Desktop Icons NG and Ubuntu Tiling Assistant while any other
Andromeda setting is set. A retry after the settings were cleared restores nothing. Uninstall
removes these UUIDs from `disabled-extensions` if installed and leaves their activation to the
session mode. Both recovery paths list the extensions turned back on in the finish message.

The setup-package hint picks the package manager in the helper's order: `sudo dnf remove`,
`sudo pacman -Rs`, then `sudo apt remove`. Atomic systems
keep their current hints. Setup's summary says setup itself does not restart the computer.

## Rev 11: Restart asks first when other people are signed in (user request 2026-12-14)
Rev 8 C expected logind to refuse `Reboot(false)` when another user is signed in. Fedora 45's policy for
`org.freedesktop.login1.reboot-multiple-sessions` is `active: yes`, so it restarted at once and the other person lost
unsaved work without anyone being told.
- New `lib/otherSessions.js` `othersSignedIn(bus, cancellable)`: logind `ListSessions`, then `GetAll` on each session of
  another uid. True for `Class` `user` with a `State` other than `closing`, the sessions GNOME's dialog lists. The
  user's own SSH or console sessions don't count. If logind can't answer, it returns true.
- `requestRestart()` and setup's `_reboot()` ask it first. True: skip logind and go straight to the existing
  `org.gnome.SessionManager.Reboot` path, whose dialog names the other people (spec 14 Rev 17). False: as before.
- **Accepted:** after an uninstall, or when setup couldn't start Andromeda, that dialog is stock's. It names the other
  people but keeps GNOME's 60 s countdown, as every stock restart does.
- **Accepted:** GNOME Session shows no dialog at all when the user turned off `org.gnome.SessionManager logout-prompt`
  (hidden, on by default) and no app blocks. That choice covers every restart on the system.
- Getting the system bus can throw; `requestRestart()` then goes to the session manager too.
- Setup's card stays locked while it asks; a teardown during the question restarts nothing.
- **Tests** use fake buses only: `tools/other-sessions-test.js`, `tools/uninstall-test.js`, `tools/setup-test.js`.

## Firewall rules (spec 60 Firewall Rev, 2026-12-14)
`purge` also deletes the ufw rules and the profile file that Andromeda added. It never touches other rules and never turns ufw on or off.
