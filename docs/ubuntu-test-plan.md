# Andromeda on Ubuntu: test plan

Written 2026-12-09, reviewed once, to run on the desktop. Andromeda on Ubuntu is "not fully supported" today;
this test finds out what breaks. The atomic and RPM work in `docs/atomic-systems.md` doesn't apply to Ubuntu (no
rpm-ostree), and Ubuntu Core Desktop is not a target. Items marked **(check)** come from documentation or memory,
not from this repo, so confirm them in the VM.

## Known starting points (from the code, 2026-12-09)

- **Session mode is the big one.** `extension.js` (around lines 274-297) and 134 places in `features/` and
  `lib/` compare `Main.sessionMode.currentMode` with the literal `'user'`. Ubuntu's default session runs in
  mode `ubuntu` **(check)**, so setup likely never starts and most features stay off there.
- `install.sh` `install_dependencies()` only knows `dnf`. Anywhere else it prints the Fedora package names and
  asks for `--skip-deps`.
- `helper/andromeda-admin` already knows `apt-get` (tesseract, nautilus-python and sshfs, checked with
  `dpkg-query`) and the `Debian-gdm` user. It reads the login screen's monitors from `/var/lib/gdm`; Ubuntu uses
  `/var/lib/gdm3` **(check)**.
- `lib/compatibility.js`: Ubuntu gets a "not fully supported" row, WebKit Glint is off on Ubuntu
  (`webkitUsable`), setup won't offer Chromium (it's a Snap launcher there), the boot animation is Fedora-only,
  and dictation needs `python3` to be `python3.15` on x86_64.
- `lib/extensionGuard.js` blocks `ubuntu-dock@ubuntu.com` and `ding@rastersoft.com`. Ubuntu's own
  `ubuntu-appindicators@ubuntu.com` and `tiling-assistant@ubuntu.com` are not in the list.
- Requirements: GNOME 50 or 51 (`metadata.json`), rustc 1.85 or later (`connect/Cargo.toml`), NetworkManager 1.58
  or later for Wi-Fi Direct (`packaging/andromeda.spec`).

## VM setup (desktop)

Three VMs on the desktop, in this order: 1. Ubuntu (`docs/ubuntu-test-plan.md`), 2. CachyOS
(`docs/cachyos-test-plan.md`), 3. Silverblue 45 (`docs/atomic-systems.md`), last. Run one at a time.

- **Tool:** virt-manager (libvirt/KVM). GNOME Boxes works for a quick look but has weaker snapshot control.
- **ISOs:** Ubuntu 26.10 desktop first (expected GNOME 51), then 26.04 LTS (GNOME 50, the "not tested" path),
  from ubuntu.com.
- **VM:** UEFI firmware, 4 vCPU, 8 GB RAM, 50 GB qcow2, video model Virtio, SPICE. Turn off "Auto resize VM with
  window" so 2560x1600 sticks. Wayland session (the default).
- **Snapshot** right after the OS install and first login, before Andromeda. If libvirt refuses an internal
  snapshot with UEFI, shut the VM down and copy the qcow2 and the VM's NVRAM file instead.
- **Scales:** set the VM display to 2560x1600 and test at 100%, 167% and 200% in Settings > Displays (turn on
  fractional scaling if 167% is hidden), plus Large Text.
- **Code:** `install.sh` clones the public repo itself into `~/.local/share/andromeda-source` (`ANDROMEDA_REF`
  picks the branch); it can't use the private repo. For a dev build, clone the private repo by hand and follow
  README "From a checkout": `tools/vendor-connect.sh`, `meson setup build --prefix=/usr`,
  `sudo meson install -C build`, log out and in, `gnome-extensions enable andromeda@kent`.
- **Logs:** `journalctl -b -o cat /usr/bin/gnome-shell > shell.log`, copied out over a virtiofs shared folder or
  `scp`. Results go into `docs/ubuntu-test-results-<date>.md` on the desktop.

Before installing, record `/etc/os-release`, `gnome-shell --version`, `rustc --version`, `python3 --version`,
`nmcli --version`, the gdm3 version and `gnome-extensions list --enabled`.

## Checks

Mark each pass, warn or fail, with `journalctl -b -o cat /usr/bin/gnome-shell` excerpts.

1. **Build dependencies** (apt names **(check)**):
   ```sh
   sudo apt install meson libglib2.0-bin python3 gjs cargo rustc gcc python3-cairo python3-gi gir1.2-rsvg-2.0 \
       python3-numpy python3-pil gstreamer1.0-plugins-good gstreamer1.0-pipewire git curl iw nftables
   curl -fsSL https://raw.githubusercontent.com/kentallenduke/andromeda/stable/install.sh | bash -s -- --skip-deps
   ```
   Note every missing or renamed package, and whether Ubuntu's rustc is new enough.
2. **Session mode.** Log out and in, then record `echo $GNOME_SHELL_SESSION_MODE`. Expected from the code: in
   the `ubuntu` mode, setup never starts and user-mode features stay off. Confirm it. Then
   `sudo apt install gnome-session`, pick the plain GNOME session on the login screen, and run the remaining
   checks there. Do the Yaru comparison in check 4 in both sessions.
3. **First login (GNOME session):** setup runs, the distribution row says "not fully supported", and the
   extension guard asks about Ubuntu Dock and DING. Watch Ubuntu AppIndicators against the system tray, and
   Tiling Assistant against snapping.
4. **Yaru:** the Yaru shell theme doesn't leak into the top bar, Quick Settings, overview, launcher or
   notifications. Compare with Fedora screenshots.
5. **Login screen:** the setup or preferences step writes `/etc/dconf/db/gdm.d/90-andromeda`. The helper creates
   `/etc/dconf/profile/gdm` only if no gdm profile exists in `/etc`, `/usr/share` or `/usr/local/share`. Record the
   helper's "Greeter displays" warning and whether the login screen scale matches the session. After a reboot,
   the Andromeda login screen shows. Check the lock screen too.
6. **Sounds:** login, logout and screenshot sounds use the Andromeda theme instead of Yaru.
7. **Boot animation:** off, with the reason "Only available on Fedora".
8. **Glint:** Snap Chromium is ignored. With the Google Chrome .deb installed, Glint works. Without it, the
   reason text is right.
9. **Dictation:** expected off unless `python3` is `python3.15`. Record what the preferences say.
10. **Phone Link and Swoop Share:** Andromeda Connect builds and starts. Wi-Fi Direct depends on the
    NetworkManager version. Ubuntu uses ufw, not firewalld, so the firewalld zone file does nothing; check that
    Quick Share still connects.
11. **Firefox is a Snap.** Open `about:policies`. The policy installs Stash from
    `file:///usr/share/andromeda/browser/andromeda-stash.xpi`, which the Snap may not be able to read. The native
    messaging host goes to `/usr/lib/x86_64-linux-gnu/mozilla/native-messaging-hosts`; check that Firefox finds it.
12. **Setup package installs** go through apt (tesseract, nautilus-python, sshfs).
13. **Display scale:** 100%, 167% and 200%, plus Large Text.
14. **Update and uninstall:** rerun the installer to update. Uninstall from About brings back Ubuntu Dock, DING,
    Yaru and the stock login screen.

## Output

`docs/ubuntu-test-results-<date>.md` with the table and journal lines. Then decide: whether Andromeda should
accept the `ubuntu` session mode, an apt path in `install.sh`, additions to the extension guard, and the README
and FAQ wording.
