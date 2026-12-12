# Andromeda on atomic Fedora (Silverblue and Bazzite)

Andromeda uses a layered RPM on atomic Fedora. The public installer selects an x86_64 RPM
for the running Fedora release. It stages a replacement in one transaction on update.
Applying a layer or changing its version requires a restart. The [VM kit](vm-testing.md)
can test the release installer or an exact RPM built from a clean checkout with
`tools/build-rpm.sh OUTDIR`. See [spec 125](specs/125-atomic-fedora.md) for the design.

## Silverblue checks

Use Fedora 45 Silverblue with GNOME 51, GDM, Wayland, and enforcing SELinux. Repeat on a
matching Bazzite GNOME release when testing that target.

- Check the layered package is staged before restart and booted afterward. For a release
  RPM, check that the installer enables Andromeda. For a local RPM, the kit enables it on
  the first run after restart.
- Review the transaction for scriptlet failures. Check the two daily wallpapers and the
  wallpaper service's handling of read-only `/usr`. Test the packaged polkit prompt,
  Andromeda Connect, Wi-Fi Direct, NetworkManager, firewalld, and the udev rule if a
  compatible USB receiver is passed through.
- Exercise login setup, refresh, and restore, with both the default and a custom cursor.
  The installed and live greeter assets are under `/var/lib/andromeda/greeter` and
  `/var/lib/andromeda/greeter-live`; confirm that GDM can read both under SELinux. Custom
  cursors use `/usr/local/share/icons`. Check sounds in the session and at the greeter.
  The system package and boot animation options stay off, and Plymouth stays stock.
- Exercise a release RPM update and a Fedora upgrade or rebase on a separate clean copy.
  Verify settings and greeter assets persist, check dependency compatibility with newer
  Fedora and GNOME, and exercise rollback. Dependencies should remain unversioned or
  minimum-only, and the RPM should have no Python `site-packages` payload.
- The kit runs the documented uninstall in two steps. Session cleanup restores writable
  settings and greeter assets, then `rpm-ostree uninstall andromeda` stages RPM removal.
  After restart, confirm stock GDM and check for any remaining custom cursors or assets.
  Test the About and multi-user uninstall paths separately if needed.

## Boot animation without slower OS updates

The `/etc` Plymouth approach is deferred research. A separate experiment can track
`/etc/plymouth/plymouthd.conf` and an Andromeda theme under `/etc/plymouth/themes` with
`rpm-ostree initramfs-etc`, without enabling local initramfs regeneration on every update.
Confirm whether tracking accepts a directory. The stock initramfs needs the `two-step` and
`label-freetype` plugins and the fallback Plymouth font. The theme also needs the stock
spinner's `lock.png`, `entry.png`, and `bullet.png`. Plymouth searches
`/run/plymouth/themes` before the configured `ThemeDir`, so a shutdown variant there can
override the boot theme. Check boot, shutdown, restart, and restart with a staged update
if the experiment is revisited.
