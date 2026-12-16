# Spec 124: Andromeda on Ubuntu and CachyOS

## Goal

Run Andromeda in the GNOME sessions shipped by Ubuntu and CachyOS.

Ubuntu 26.10 (GNOME 51) is supported. Ubuntu 26.04 LTS (GNOME 50) is unsupported as of version 45.
Ubuntu VM results are in Revs 2 and 3, CachyOS results in Rev 4.

## H. Session check

Ubuntu's GNOME Shell reports `ubuntu` as its current mode and `user` as its parent mode.
Andromeda treats a session as a user session when either mode is `user`. Features registered
for `user` load in Ubuntu's session, and pure policies that take a mode string receive `user`.
The lock and login screens still match their exact modes. Locking and unlocking Ubuntu's
session follows the same feature transitions as stock GNOME.

GNOME Shell 51.1 matches extension metadata against both the current mode and its parent, so
the existing metadata already covers Ubuntu's session. Host tests cover the mode check.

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
approval. With only Snap Chromium on Ubuntu, the Glint reason says “Setup can install Chromium for
it” when `flatpak` is available, otherwise “Install Google Chrome or get Chromium from Flathub”
([spec 29 Rev 19](29-first-run-setup.md#rev-19-ubuntu-gets-flatpak-for-glints-chromium-2026-12-14)). The WebKit
fallback stays off on Ubuntu.

## K. Extension guard and docs

The guard treats Ubuntu AppIndicators like upstream AppIndicator when System tray is on and
blocks Ubuntu Tiling Assistant for the same window layout conflict as upstream
([spec 77](77-extension-guard.md)). README and FAQ list Ubuntu 26.10 and Arch-based
systems like CachyOS as in testing. The nightly release notes call out that status too.
Fedora 45 remains the tested system.

The helper still uses `/var/lib/gdm`. Confirm `/var/lib/gdm3` and its configuration layout on
Ubuntu (check). The helper writes, backs up and restores `monitors.xml` using a single ownership
record. An existence-only fallback could apply that record to the wrong directory if both paths
exist or the selected path changes between configure and uninstall.

## VM checklist

Use the behavior in sections H–K as the expected result for the corresponding checks in the
two test plans. Run the installer with dependency setup enabled on each clean VM.

1. On Ubuntu 26.10, verify the `apt-get` package names in check 1 of the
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

## Rev 1 · Unattended VM setup and desktop answers

The VM kit can start unattended Ubuntu, Ubuntu LTS, and Silverblue installs with a private
USB seed and loopback SSH forwarding. Silverblue boots to GDM and Ubuntu marks GNOME Initial
Setup complete for the installed release. `wait-install` polls without the shared lock and
clears installer media only after poweroff with a matching completion marker on the ANDROMEDA
drive. CachyOS uses the manual installer and can opt into SSH forwarding with `--ssh-forward`,
as can the other VMs. The guest kit accepts tab-separated desktop answers and records missing
answers as skipped. Scripted uninstall cancels if the other-accounts prompt needs interactive
input. See [VM testing](../vm-testing.md).

## Rev 2 (2026-12-14) Ubuntu 26.10 login setup and uninstall

The v42 VM with GNOME and gdm3 51.0 kept the stock greeter. The packaged `gdm` profile
lists `user-db:user` and `file-db:/var/lib/gdm3/greeter-dconf-defaults`. With
`DCONF_PROFILE=gdm`, [dconf checks `/etc`, then the default system data directories in order](https://github.com/GNOME/dconf/blob/master/engine/dconf-engine-profile.c#L202-L239).
Login setup and refresh add a marked `/etc/dconf/profile/gdm` when the effective
profile under `/usr/local/share` or `/usr/share` lacks `system-db:gdm`. The override
copies the packaged lines in order and adds the database after the first `user-db:`
line, or first if there is none. Refresh rebuilds the marked override from the
current package, and the fallback for a missing profile keeps the contents from
spec 09. Fedora's profile already loads the database. Andromeda preserves an
administrator's unmarked `/etc/dconf/profile/gdm`. If it omits `system-db:gdm` or
isn't world-readable, the helper warns and reports the login customization as
off. Status reports `gdmFilesInstalled` and `gdmConfigured` separately. Settings
keeps the switch off, explains that the profile cannot load the settings and
offers Remove when the files are installed but blocked. Disabling the login screen
or uninstalling identifies the marked override by the bytes on its first line,
removes it and exposes the packaged profile again.

Ubuntu ships Plymouth without `plymouth-set-default-theme`. The helper looks on
`PATH`, then in `/usr/sbin` and `/usr/bin`. With the tool installed, disable restores
the saved theme or an available fallback, and purge prefers stock `bgrt`. A failed
theme query or initramfs rebuild stops the operation and preserves the theme and
saved selection for a retry. RPM package erase still removes its update-screen
files before the rebuild. Without the tool, disable and purge remove Andromeda's
theme, saved selection, loop, tmpfiles and unit files without querying Plymouth.
If `/etc/plymouth/plymouthd.conf` selects `andromeda`, they stop and explain how
to change the selection before removing the theme.
See [spec 07 Rev 50](07-lock-and-login.md#rev-50-the-boot-animation-on-ubuntu-user-request-2026-12-14) for Ubuntu's alternatives selector and boot image rebuild.

Setup's password copy, uninstall progress, and the terminal and Settings uninstall
confirmations mention the boot animation where it is available. Done always
mentions open apps when describing a successful startup and includes the login
screen and boot animation according to the setup step results. The setup
authentication prompt names the login screen, required apps and Swoop Share Wi-Fi
Direct access on all systems, without the boot animation.

## Rev 3 (2026-12-14, support updated 2026-12-15)

Andromeda 45 requires GNOME 51 or later. Ubuntu 26.10 ships GNOME 51 and is
supported. Ubuntu 26.04 LTS ships GNOME 50 and is unsupported. The installer
blocks GNOME 50 before package or build steps. The uninstall path remains available.
The checkout instructions run `bash install.sh --check-version` first and continue
only on success. This checks the same Shell version and prints the same refusal
as the one-line installer before installing packages, vendoring crates or running Meson.

The GNOME 50 compatibility paths were removed from shaders, St and motion settings,
window grabs and transitions, last-input device detection, overview and panel
keyboard handling, reactive login and overview actors, popup animation and input,
notification capture, login and unlock prompts, and wallpaper thumbnails. The
GNOME 51.2 login getter and prompt sensitivity fixes remain in use.

A failed feature import or enable logs the feature ID and original exception
and lets the other features start. The VM check asks `featureReady()` for the
same missing IDs as setup. When Shell denies evaluation, it reads named
failures from the current boot's user journal. It classifies each record
before splitting messages into log lines, so a stack trace keeps its feature
ID. One unattributed Andromeda error makes the journal check fail and leaves
the fallback feature check unconfirmed even if other records name features.
The journal filter includes plain `Error:` messages and excludes records
from `sudo`.

### Super+Up and Super+Down

Ubuntu's desktop installer writes `20_ubuntu-desktop-installer-wm.gschema.override` on every install (its `postinst.d` step, no
package owns it). It makes `maximize` and `unmaximize` empty by default, and Ubuntu's tiling assistant binds the keys itself.
With the assistant turned off nothing is bound, and the assistant's journal has nothing to restore.
`20_andromeda.gschema.override` sets GNOME's defaults again in an `:ubuntu` section, which wins over the installer's plain
section. No user setting is written, a user's own choice still wins, and uninstall removes it with the file.

## Rev 4 (2026-12-14) CachyOS VM results

Clean CachyOS install (GNOME Shell and GDM 51.2, systemd-boot, mkinitcpio, scale 1, no 3D), running master 41418e33e plus the
branches `07-ubuntu-boot` and `20-yaru-folders`.

**Worked.** The source install with every required package, setup with Glint on, the login screen, the app drawer, Quick Settings,
Andromeda Settings, the desktop menu and its wallpaper picker, and folder colors. Setup installed Chromium, tesseract,
nautilus-python and sshfs with pacman, and Glint opened Gemini in Chromium (not signed in). After `pacman -Syu` (62 MB, no
kernel) and a restart, Andromeda still loaded. The Shell journal had no Andromeda errors. Uninstall left no Andromeda files and
listed the right `pacman -Rs` command.

**Found.**

- **Firewall.** CachyOS turns ufw on and denies incoming connections. Port 1716/tcp timed out from a second network namespace
  and connected once ufw allowed it. Setup still says "Ready to connect a phone". Pairing a real phone and incoming Swoop Share
  weren't tried. Ubuntu 26.10 ships ufw turned off. Opening ports is the user's decision.
- **Boot animation.** Setup doesn't offer it, but `andromeda-admin plymouth-enable` works unchanged: Arch's plymouth package has
  `plymouth-set-default-theme`, whose `-R` runs mkinitcpio. Boot, restart and the fade to the login screen showed it, also
  after `mkinitcpio -P`. The logo at the bottom is Arch's, because the spinner theme's watermark is Arch's on CachyOS. Fixed in spec 07 Rev 51.
- **Boot splash after uninstall.** Purge selects `bgrt`, as spec 28 says, but CachyOS's stock theme is `cachyos-bootanimation`. Fixed in spec 07 Rev 51.

**Not from Andromeda.** `ananicy-cpp` failed on boots before the install too. `gnome-session-ctl` crashed at one of three sign-ins
while exiting; the session was normal.

**Not checked.** Sounds by ear, dictation, Stash's Firefox policy, a real phone, an update that brings a new kernel, an encrypted
disk, other boot loaders and other display scales.
