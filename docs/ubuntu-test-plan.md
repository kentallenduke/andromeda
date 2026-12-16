# Andromeda on Ubuntu

Run the [VM kit](vm-testing.md) on Ubuntu 26.10 with GNOME 51. Spec 124 covers the
[Ubuntu session and installer](specs/124-ubuntu-cachyos.md). Use Ubuntu 26.04 LTS
with GNOME 50 to verify that the installer exits before making any changes.

## Checks

1. Let the kit's installer run dependency setup. It uses `apt-get update` and apt package names.
   Note any unavailable packages and whether Rust meets Andromeda Connect's requirements
   (1.85 or later).
2. Start in Ubuntu's default Wayland session. Andromeda should start setup and load user
   features in mode `ubuntu`, whose parent mode is `user`. Repeat in plain GNOME from a
   clean snapshot if available. Watch for Yaru colors or styling leaking into the taskbar,
   Quick Settings, overview, app drawer, or notifications.
3. Accept the extension guard's conflict replacements in setup. Check Ubuntu Dock and Tiling
   Assistant, Ubuntu AppIndicators when System tray is on, and DING when Desktop icons is on.
   Confirm the stock extensions return after the kit's uninstall check.
4. Check whether GDM uses `/var/lib/gdm3` or `/var/lib/gdm` for `monitors.xml`. Record any
   greeter display warning, the greeter and lock screen scale, and whether the monitor
   configuration is restored on uninstall. Check the login sound. Enable the boot animation
   during setup and check boot, restart and shutdown. Rebuild a kernel image and verify
   the selected theme still appears. Turn off the animation and check that Ubuntu's splash
   returns, then re-enable it and check that uninstall restores the stock splash. On an
   encrypted installation, also check the Plymouth disk password prompt.
5. Try Glint with only Snap Chromium, then with Google Chrome from a `.deb` and Chromium
   from Flathub separately. Check the reason text, the Flatpak setup offer, launch, and file
   drops. Glint skips Snap browsers and Ubuntu has the WebKit fallback turned off.
6. In Snap Firefox, check `about:policies` for Stash and whether the browser can read the
   XPI and find the native messaging host. Try a Quick Share transfer with Ubuntu's firewall
   and NetworkManager version. Check what preferences say about dictation and the installed
   Python version.

For an update test, rerun the public installer before the kit's uninstall step and sign out
and in. Save the generated report and logs with the observations above.
