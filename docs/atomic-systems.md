# Andromeda on atomic Fedora (Silverblue, Bazzite)

Research and test plan, 2026-12-09, reviewed once. Nothing here is built yet. The next step is the Silverblue VM
test at the end, on the desktop, after the Ubuntu and CachyOS tests. Items marked **(check)** come from documentation or memory, not from this repo
or a test run, so confirm them in the VM.

## Goal

Run Andromeda on atomic Fedora with the login screen, the sound theme and, if possible, the boot animation.

Today `install.sh` stops when it finds `rpm-ostree` or a read-only `/usr` (lines 360-365), and `runChecks()` in
`lib/compatibility.js` (lines 232-273) turns off the login screen, boot animation and package installs on any
system with `/run/ostree-booted`.

## Decision (user, 2026-12-09)

Ship Andromeda to atomic systems as a layered RPM (`rpm-ostree install`), built from `packaging/andromeda.spec`.
After the public release, Andromeda will rarely update (a new Googlebook build that changes things, or a major
GNOME release), so a reboot per update doesn't matter, and the RPM is the most complete option: login screen,
sounds, polkit prompts, Wi-Fi Direct, clean rollback and uninstall.

Dropped:

- **Install to `/usr/local` and `~/.local`.** No boot animation, generic admin prompts, no Wi-Fi Direct, and
  `/usr/local` doesn't roll back with the OS.
- **Hybrid** (a small system RPM plus `/usr/local`). Only worth it with frequent updates.

Still open: **COPR or an RPM attached to each GitHub release.** Either one is a public channel, so it's the
user's call.

## Not blocking Fedora upgrades

A layered package only blocks `rpm-ostree upgrade` or `rebase` when it can't be installed on the new release.

- **Dependencies:** keep every `Requires` unversioned or minimum-only. This is already true
  (`gnome-shell >= 51`, `NetworkManager >= 1.58`). No files go into Python `site-packages`, so nothing pins
  `python(abi)`; keep it that way. Still to check: which libraries the Andromeda Connect binary links.
- **Repository:** COPR repository files use `$releasever`, so the upgrade fails until a build for the new
  Fedora exists. Avoid that with a fixed baseurl, `skip_if_unavailable=True`, or by layering a local RPM file,
  which rpm-ostree carries across rebases **(check)**.
- **New GNOME:** `shell-version` in `metadata.json` turns the extension off until it's updated. The OS upgrade
  goes through and the stock login screen comes back.
- **Escape hatch:** the rebase command plus `--uninstall andromeda` **(check)**.

## Boot animation without slower OS updates

Source-checked, not yet tested.

The usual way to change the boot splash on atomic systems is `rpm-ostree initramfs --enable`, which rebuilds the
initramfs locally with dracut on every OS update. That's the slowdown to avoid.

Plymouth upstream (commit 56aff91, `src/daemon/plymouthd-theme-resolver.c`) reads `Theme=` and `ThemeDir=` from
`[Daemon]` in `/etc/plymouth/plymouthd.conf` and looks for the theme in this order:

1. `/run/plymouth/themes`
2. `ThemeDir`
3. `/usr/share/plymouth/themes`

Fedora 45's `plymouthd` contains the same strings (not yet confirmed by a run).

Our theme (`plymouth/andromeda.plymouth`) uses the `two-step` plugin, like Fedora's stock `bgrt` theme.
`plymouth-populate-initrd` puts that plugin, `label-freetype.so` and a fallback font (`usr/share/fonts/Plymouth.ttf`)
into the image's initramfs. On Fedora 45, `fc-match 'Cantarell 12'` returns Noto Sans, so don't expect Cantarell
itself in the initramfs. That leaves our theme files and the config.

Manual setup for the test (as root):

1. Copy `plymouth/andromeda.plymouth`, `plymouth/progress-*.png` and `plymouth/startup-animation-*.png` to
   `/etc/plymouth/themes/andromeda/`. Add `lock.png`, `entry.png` and `bullet.png` from
   `/usr/share/plymouth/themes/spinner/`: two-step fails without them, and the admin helper normally adds them
   (`helper/andromeda-admin` around line 2163). Set `ImageDir=/etc/plymouth/themes/andromeda`. The frames are
   not fitted to the firmware logo in this manual test.
2. In `/etc/plymouth/plymouthd.conf`, under `[Daemon]`: `Theme=andromeda` and `ThemeDir=/etc/plymouth/themes`.
3. `sudo rpm-ostree initramfs-etc --track=/etc/plymouth/plymouthd.conf --track=/etc/plymouth/themes/andromeda`,
   then reboot. `rpm-ostree status` should list both. After editing a tracked file, run
   `sudo rpm-ostree initramfs-etc --force-sync` and reboot **(check: whether `--track` accepts a directory)**.

Shutdown and restart use a looping variant in `/run/plymouth/themes/andromeda`, which comes first in the search
order. Today tmpfiles copies it from `/usr/share/andromeda/plymouth-shutdown` (helper lines 83-88), which can't be
written on atomic. For the test, put `plymouth/loop/*` plus the same three spinner files in
`/etc/plymouth/andromeda-shutdown/` and write `/etc/tmpfiles.d/andromeda-plymouth.conf` with
`C /run/plymouth/themes/andromeda - - - - /etc/plymouth/andromeda-shutdown`. Later the RPM can ship that folder.

To undo: `--untrack` both paths, delete the files and the tmpfiles line, reboot.

Fallback if it fails: the boot animation stays off on atomic systems.

## Code changes after the VM test

- `install.sh`: on atomic, layer the RPM and ask for a reboot instead of stopping.
- `lib/compatibility.js`: when the package is layered, turn on the login screen and sound options (and the boot
  animation, if the trick works) instead of "off on atomic".
- `helper/andromeda-admin` login step: it also writes `/usr/share/andromeda/greeter` (`GREETER_ASSETS`, line 54)
  and a cursor theme under `/usr/share/icons`. On atomic those must come from the RPM or move to `/etc` or `/var`.
- `andromeda-wallpaper.service` (`data/systemd/andromeda-wallpaper.service.in`) rewrites a file under
  `/usr/share/backgrounds/andromeda` at boot; that fails on a read-only `/usr`.
- Boot animation: the `/etc` theme and shutdown variant above, if the test passes.
- `packaging/andromeda.spec` `%post` (lines 99-111): see checklist step 3 for what fails in rpm-ostree's sandbox.
- Updater and uninstaller: say Andromeda updates with the system; uninstall is Uninstall in About first, then
  `rpm-ostree uninstall andromeda`, because rpm-ostree doesn't run `%preun` **(check)**.
- README and FAQ: update the atomic lines.

Related: Glint on Flatpak Chromium (branch `13-glint-flatpak`) is the other piece of atomic support.

## VM setup (desktop)

Three VMs on the desktop, in this order: 1. Ubuntu (`docs/ubuntu-test-plan.md`), 2. CachyOS
(`docs/cachyos-test-plan.md`), 3. Silverblue 45 (`docs/atomic-systems.md`), last. Run one at a time.

- **Tool:** virt-manager (libvirt/KVM). GNOME Boxes works for a quick look but has weaker snapshot control.
- **ISOs:** Ubuntu 26.10 desktop, then 26.04 LTS (ubuntu.com); the current CachyOS desktop ISO (cachyos.org);
  Fedora Silverblue 45 (fedoraproject.org).
- **VM:** UEFI firmware, 4 vCPU, 8 GB RAM, 50 GB qcow2, video model Virtio, SPICE. Turn off "Auto resize VM with
  window" so 2560x1600 sticks. Wayland session (the default).
- **Snapshot** right after the OS install and first login, before Andromeda. If libvirt refuses an internal
  snapshot with UEFI, shut the VM down and copy the qcow2 and the VM's NVRAM file instead.
- **Scales:** set the VM display to 2560x1600 and test at 100%, 167% and 200% in Settings > Displays (turn on
  fractional scaling if 167% is hidden), plus Large Text.
- **Code:** `install.sh` can't run on atomic (that's what this work changes), so build the RPM from a clone of
  the private dev repo, after `gh auth login` inside a toolbox.
- **Logs:** `journalctl -b -o cat /usr/bin/gnome-shell > shell.log`, copied out over a virtiofs shared folder or
  `scp`. Results go into `docs/atomic-results-<date>.md` on the desktop.

## Silverblue VM checklist

Mark each pass, warn or fail, with journal excerpts.

1. **Build and layer the RPM.** In a toolbox, from the checkout:
   ```sh
   sudo dnf install -y rpm-build git zstd 'dnf-command(builddep)'
   sudo dnf builddep -y packaging/andromeda.spec
   mkdir -p ~/rpmbuild/SOURCES
   tools/vendor-connect.sh --tarball ~/rpmbuild/SOURCES     # needs network
   git archive --format=tar.gz --prefix=andromeda-1/ -o ~/rpmbuild/SOURCES/andromeda-1.tar.gz HEAD
   rpmbuild -bb --nocheck packaging/andromeda.spec
   ```
   `--nocheck` skips `%check`, which starts `dbus-run-session` on the toolbox's shared runtime directory.
   On the host: `rpm-ostree install ~/rpmbuild/RPMS/x86_64/andromeda-1-1.fc45.x86_64.rpm` (not a wildcard, which
   also matches the debuginfo RPMs), then reboot.
2. **Extension and login screen.** Run `gnome-extensions enable andromeda@kent` (the RPM doesn't enable it;
   `install.sh` does), then log out and in. Setup starts. Its login step is off on atomic today, so run the helper
   by hand (command taken from `setup/setupGate.js` and `lib/adminHelper.js`, not yet run):
   `pkexec /usr/libexec/andromeda/andromeda-admin setup --login hide-volume=false --source /usr/share/gnome-shell/extensions/andromeda@kent`.
   Expected today: it fails on the `/usr` writes listed under "Code changes". Record the error. Check whether
   the sound theme plays. Also run `systemctl status andromeda-wallpaper.service`.
3. **`%post` in rpm-ostree's sandbox.** It calls `andromeda-admin migrate-wifi-direct` (without `|| :`, so a
   failure may abort the layering), `refresh-boot-animation`, `nmcli`, `udevadm`, `%firewalld_reload` and
   `wallpaper-calendar.py`. Note which ones fail.
4. **Image initramfs contents:**
   `sudo lsinitrd /usr/lib/modules/$(uname -r)/initramfs.img | grep -E 'two-step|label-freetype|Plymouth.*ttf'`
   shows `two-step.so`, `label-freetype.so` and `usr/share/fonts/Plymouth.ttf` **(check the initramfs path)**.
5. **Boot trick:** set it up as described above. The splash is right at boot, shutdown, restart and a reboot that
   applies a staged `rpm-ostree upgrade`. (rpm-ostree has no separate offline-update screen.)
6. **Fedora upgrade with Andromeda layered.** Run `rpm-ostree status` and copy the origin. If it is
   `fedora:fedora/45/x86_64/silverblue`, run `rpm-ostree rebase fedora:fedora/rawhide/x86_64/silverblue`. If it is
   `ostree-image-signed:docker://quay.io/fedora/fedora-silverblue:45`, change only the tag to `rawhide`. Expected:
   not blocked, and the splash still works. Undo with `rpm-ostree rollback`.
7. **Uninstall:** Uninstall in About, then `rpm-ostree uninstall andromeda` and reboot. The login screen files in
   `/etc` and `/var` are gone.
