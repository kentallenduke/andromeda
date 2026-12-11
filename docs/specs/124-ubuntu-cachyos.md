# Spec 124: Andromeda on Ubuntu and CachyOS

## Goal

Run Andromeda in the GNOME sessions shipped by Ubuntu and CachyOS.

Ubuntu and CachyOS are not tested yet. The behavior below comes from the code and host tests.

## H. Session check

Ubuntu's GNOME Shell reports `ubuntu` as its current mode and `user` as its parent mode.
Andromeda treats a session as a user session when either mode is `user`. Features registered
for `user` load in Ubuntu's session, and pure policies that take a mode string receive `user`.
The lock and login screens still match their exact modes. Locking and unlocking Ubuntu's
session follows the same feature transitions as stock GNOME.

GNOME Shell 51.1 matches extension metadata against both the current mode and its parent, so
the existing metadata already covers Ubuntu's session. Host tests cover the mode check.
Ubuntu remains untested pending the VM run.

## I. Installer packages

The installer looks for `dnf` first, then `pacman`, then `apt-get`. The apt path runs `apt-get update`
once before installing the packages. The pacman path uses `pacman -S --needed --noconfirm` with the
existing package database and tries `ddcutil` separately. Fedora still tries
each optional package separately. A required failure stops the install and an optional failure
prints a warning. `--skip-deps` bypasses the package step.

The atomic check is the only RPM-specific check in the rest of `install.sh`. The fixed paths for
the system extension and its uninstall CLI, sound theme and wallpaper all point under `/usr/share`,
where the Meson install puts them. Confirm those paths on the VMs (check).

## J. Glint and Snap Chromium

The current code can pick up the Google Chrome `.deb` as a native `google-chrome-stable` or
`google-chrome` launcher, and Chromium from Flathub through its exported launcher
([spec 13 Rev AV](13-magic-pointer.md#rev-av-glint-uses-flatpak-chromium-browsers-user-request-2026-12-09)).
Stash uses separate native Chrome policy and Flatpak extension paths in `browserHost.js`.
Both Glint browser routes still need the Ubuntu VM test (check).

Glint skips Snap commands and launchers. Snap confinement has yet to be checked with Glint's
debugging pipe, separate browser profile and file drops. Snap support requires the owner's
approval. With only Snap Chromium on Ubuntu, the Glint reason says “Install Google Chrome or get
Chromium from Flathub.” Setup can still offer the Flatpak when `flatpak` is available. The WebKit
fallback stays off on Ubuntu.

## K. Extension guard and docs

The guard treats Ubuntu AppIndicators like upstream AppIndicator when System tray is on and
blocks Ubuntu Tiling Assistant for the same window layout conflict as upstream
([spec 77](77-extension-guard.md)). README and FAQ list Ubuntu 26.04 or later and Arch-based
systems like CachyOS as in testing. The nightly release notes call out that status too.
Fedora 45 remains the tested system.

The helper still uses `/var/lib/gdm`. Confirm `/var/lib/gdm3` and its configuration layout on
Ubuntu (check). The helper writes, backs up and restores `monitors.xml` using a single ownership
record. An existence-only fallback could apply that record to the wrong directory if both paths
exist or the selected path changes between configure and uninstall.

## VM checklist

Use the behavior in sections H–K as the expected result for the corresponding checks in the
two test plans. Run the installer with dependency setup enabled on each clean VM.

1. On Ubuntu 26.10 and 26.04, verify the `apt-get` package names in check 1 of the
   [Ubuntu plan](../ubuntu-test-plan.md#checks), including the Rust version. Verify the installed
   extension, uninstall CLI, sounds and wallpaper under `/usr/share`. Rerun the installer to
   update, then test uninstall.
2. On CachyOS, verify the `pacman` names in check 1 of the
   [CachyOS plan](../cachyos-test-plan.md#checks), including optional `ddcutil`. Find out whether
   OpenVINO is in the distro repos or only in the AUR. Verify the same installed paths, then update
   and uninstall. If the ISO won't boot, try firmware without Secure Boot and record what works.
3. Record Ubuntu's session mode and parent mode. Verify setup and user features in the Ubuntu and
   plain GNOME sessions, including lock and unlock. Confirm the two Ubuntu extension UUIDs, the
   System tray toggle and tiling conflict, and restoration on uninstall.
4. Check which GDM state directory and monitor config layout Ubuntu uses. Record the greeter display
   warning, verify the greeter and lock screen scales, and check monitor backup and restoration.
5. Check Glint on Ubuntu with only Snap Chromium, then with the Chrome `.deb` and Chromium from
   Flathub separately. Check the reason text, setup's Flatpak offer, and Glint launch and file drops.
   Run the remaining checks in both plans and record the VM results there as directed.
