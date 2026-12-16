# Spec 125 · Atomic Fedora

Atomic Fedora support is in testing and hasn't been verified in a VM. The design follows the
[atomic Fedora research](../atomic-systems.md). Normal Fedora keeps its existing installer,
setup, RPM scriptlets, in-app updater and uninstall behavior.

- A layered install has both `/run/ostree-booted` and `/usr/share/andromeda/packaged-rpm`. The RPM alone ships that marker. Until the deployment boots, the installer asks for a restart.
- The same install command selects one x86_64 RPM for the host's `VERSION_ID` from the latest GitHub release. Downloads use HTTPS and verify GitHub's SHA-256 when supplied. The installer layers the file on first install and replaces the old local package in one transaction on update. About directs users to rerun the installer and restart.
- Layered setups offer login and sound. The helper writes installed greeter assets to `/var/lib/andromeda/greeter` and keeps the live export in the separately owned `/var/lib/andromeda/greeter-live`. Custom cursors go to `/usr/local/share/icons` through the atomic `/usr/local` link. The RPM provides the sound theme and default Andromeda cursor. Setup still skips system package installs. The boot animation stays off on every atomic system. The research plan's `/etc` Plymouth route is unbuilt.
- The ostree scriptlet copies the shipped daily wallpaper schedules into the deployment. The calendar service skips the read-only backgrounds directory at boot. NetworkManager, firewalld and udev load the shipped files at boot. A fresh layer needs no Wi-Fi Direct grant migration. Login setup can migrate a grant from an older manual install. Plymouth stays stock, so the scriptlet skips dracut. RPM dependencies have unversioned or minimum-only requirements and no Python site-packages payload. `Version` stays `1`, and `Release` tracks `metadata.json`'s `version`. [rpm-ostree scriptlet sandbox](https://github.com/coreos/rpm-ostree/blob/main/src/libpriv/rpmostree-scripts.cxx)
- rpm-ostree removal skips `%preun`. Run **Uninstall** in About or `install.sh --uninstall` to restore the GNOME session and clean up writable system state. Follow it with `sudo rpm-ostree uninstall andromeda` and restart.

## Silverblue VM checklist

Use a clean Fedora 45 Silverblue x86_64 VM with GNOME 51, GDM, Wayland and enforcing SELinux.
Snapshot before installing and record pass, warn or fail with journal excerpts. Repeat the install,
update and uninstall on a Bazzite GNOME VM for a matching Fedora release.

1. From a clean commit in a toolbox, install the spec's build dependencies, then run `tools/build-rpm.sh ~/andromeda-rpms`. Check that it prints the main RPM's path, `Version` is `1`, `Release` matches `metadata.json`, and its dependencies and Connect binary linkage allow a Fedora upgrade. Check the RPM contents for the marker, sound theme, default cursor, and absence of Python site-packages.
2. Layer that exact RPM from the host and reboot. Repeat from the clean snapshot with the shared install command once a matching RPM is attached to the latest GitHub release. Check that a staged deployment contains the package, the running deployment picks it up after restart, and the installer enables Andromeda for the account. For a manually layered RPM, enable Andromeda in Extensions and sign out and back in.
3. Inspect the rpm-ostree transaction and journal for scriptlet failures. Check the skipped wallpaper service and both daily wallpapers in GNOME. Test the packaged polkit prompt, Connect, Wi-Fi Direct grants and transfers, NetworkManager and firewalld configuration, and the udev rule on a receiver if one is passed through.
4. Complete setup and exercise Lock & Login preferences, helper status and refresh, and login screen disable and restore. Use the packaged cursor and a user cursor. Confirm installed and live greeter assets have separate ownership, SELinux allows GDM to read them, and sounds play in the user and greeter sessions. Check at 2560×1600 with 100%, 167% and 200% scaling and Large Text. Verify that system package installs and boot animation controls stay unavailable and Plymouth stays stock at boot, shutdown and restart.
5. Publish a test RPM with a higher Release and rerun the same installer. Confirm a single replacement transaction, the new build after restart, preserved settings and greeter exports, and About offering the installer and restart instructions. Check that an unmatched Fedora release exits before staging a deployment.
6. Test an OS upgrade and rebase with the local RPM layered. Record the original `rpm-ostree status` origin, then rebase a test snapshot to a newer release or change its image tag to `rawhide`. Check dependency compatibility, behavior if GNOME is newer than the extension supports, and rollback. If rebase is blocked, check whether `--uninstall andromeda` lets it proceed.
7. Exercise About and terminal uninstall from separate snapshots. Confirm cleanup leaves the package for the explicit `rpm-ostree uninstall andromeda` step, then reboot and check that stock GDM returns and Andromeda's writable state, custom cursors and deployment files are gone. Check an account-only uninstall on a multi-user VM before testing machine-wide removal.

Capture `journalctl -b -o cat /usr/bin/gnome-shell` and the rpm-ostree transaction log for the results.
Evaluate the deferred Plymouth experiment in a separate snapshot if it is revisited. The
[research procedure](../atomic-systems.md#boot-animation-without-slower-os-updates) covers the
initramfs plugins and fonts, `/etc` tracking, and boot, shutdown and staged-update behavior.

## VM results (2026-12-14/15, Claude)

- **Silverblue 45** (GNOME 51.2, SELinux enforcing): the README install layered public 1-36; setup worked (Glint got
  Flathub Chromium, Phone Link on). 1-36 left an empty login screen after sign-out (GNOME 51.2's getter-only `_user`,
  fixed on master 087588f6a, in v44). Update to 1-44 was one `rpm-ostree uninstall andromeda --install=` transaction.
  README uninstall then `sudo rpm-ostree uninstall andromeda` returned stock GDM with no Andromeda files.
- **Bazzite 45 GNOME** (51.1, image 45.20261207): install, setup, login screen and desktop work. Bazzite's default
  extensions are handled by spec 77 Rev 5/5b/5c. Rev 5c fixed a v44 bug: Bazzite lists GSConnect before Andromeda, so
  GSConnect's service kept port 1716 until the next login. Uninstall with v44 (coordinator): clean, and the guard
  turned the 7 extensions it had disabled back on. Run the in-session uninstall from the desktop session (or
  `systemd-run --user --pty`): over plain SSH the login-screen restore fails with polkit "Not authorized".
- **Step 6, upgrade/rebase with v44 layered:** stable had no newer image, so the test rebased to
  `bazzite-gnome:testing` (testing-45.20261214.2, 178 upgraded, 206 removed, 4 added). The layered package carried over
  with no dependency problem; after restart the Andromeda login screen, desktop and Phone Link worked with no Shell
  errors or failed units. `rpm-ostree rollback` back to stable worked the same. Still open: a base with a newer GNOME
  than `shell-version` lists (both images were GNOME 51.1), and a major Fedora rebase (no Fedora 46 images yet).
- Not tested on either: display scales and Large Text, sounds, Wi-Fi Direct, daily wallpapers, multiple users.
