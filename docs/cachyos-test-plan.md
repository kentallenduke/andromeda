# Andromeda on CachyOS (GNOME edition): test plan

Written 2026-12-09, reviewed once, to run on the desktop. CachyOS is Arch-based and rolling. Andromeda hasn't
been tested on it, so setup shows "This distribution hasn't been tested". This test finds out what breaks. Items
marked **(check)** come from documentation or memory, not from this repo, so confirm them in the VM.

## Known starting points (from the code, 2026-12-09)

- `install.sh` `install_dependencies()` only knows `dnf`. On Arch it prints the Fedora package names and asks for
  `--skip-deps`.
- `helper/andromeda-admin` `PACKAGES` already maps pacman names (`tesseract` and `tesseract-data-eng`,
  `nautilus-python`, `sshfs`, `chromium`). `lib/compatibility.js` counts pacman as a supported package manager,
  so setup can offer Chromium for Glint.
- The boot animation is Fedora-only (`bootAvailable` in `lib/compatibility.js`), so it stays off.
- Dictation needs `python3` to be `python3.15` on x86_64 (`lib/compatibility.js`).
- Stash's Firefox policy goes to `/etc/firefox/policies/policies.json` (`FIREFOX_POLICY` in the helper).
- Requirements: GNOME 50 or 51 (`metadata.json`). A rolling release can move to GNOME 52 before Andromeda
  supports it. Rust 1.85 or later (`connect/Cargo.toml`) is no problem on Arch.

## VM setup (desktop)

Three VMs on the desktop, in this order: 1. Ubuntu (`docs/ubuntu-test-plan.md`), 2. CachyOS
(`docs/cachyos-test-plan.md`), 3. Silverblue 45 (`docs/atomic-systems.md`), last. Run one at a time.

- **Tool:** virt-manager (libvirt/KVM). GNOME Boxes works for a quick look but has weaker snapshot control.
- **ISO:** the current CachyOS desktop ISO from cachyos.org. Pick the GNOME desktop in the installer.
- **VM:** UEFI firmware, 4 vCPU, 8 GB RAM, 50 GB qcow2, video model Virtio, SPICE. Turn off "Auto resize VM with
  window" so 2560x1600 sticks. Wayland session (the default).
- **Secure Boot:** if the ISO won't boot, pick a firmware without Secure Boot **(check)**.
- **CPU mode `host-passthrough`,** so the installer picks CachyOS's x86-64-v3 or v4 optimized repositories, as it
  would on real hardware.
- Pick the bootloader the installer recommends and record it. Keep the default Btrfs layout.
- **Snapshot** right after the OS install and first login, before Andromeda. If libvirt refuses an internal
  snapshot with UEFI, shut the VM down and copy the qcow2 and the VM's NVRAM file instead.
- **Scales:** set the VM display to 2560x1600 and test at 100%, 167% and 200% in Settings > Displays (turn on
  fractional scaling if 167% is hidden), plus Large Text.
- **Code:** `install.sh` clones the public repo itself into `~/.local/share/andromeda-source` (`ANDROMEDA_REF`
  picks the branch); it can't use the private repo. For a dev build, clone the private repo by hand and follow
  README "From a checkout": `tools/vendor-connect.sh`, `meson setup build --prefix=/usr`,
  `sudo meson install -C build`, log out and in, `gnome-extensions enable andromeda@kent`.
- **Logs:** `journalctl -b -o cat /usr/bin/gnome-shell > shell.log`, copied out over a virtiofs shared folder or
  `scp`. Results go into `docs/cachyos-test-results-<date>.md` on the desktop.

Before installing, record `/etc/os-release`, `gnome-shell --version`, `python3 --version`,
`pacman -Q gdm gnome-shell plymouth networkmanager`, the installed browser, the firewall
(`systemctl is-active ufw firewalld`) and `gnome-extensions list --enabled`.

## Checks

Mark each pass, warn or fail, with `journalctl -b -o cat /usr/bin/gnome-shell` excerpts.

1. **Build dependencies** (pacman names **(check)**):
   ```sh
   sudo pacman -S --needed meson glib2 python gjs rust gcc python-cairo python-gobject librsvg python-numpy \
       python-pillow gst-plugins-good gst-plugin-pipewire git curl iw nftables
   curl -fsSL https://raw.githubusercontent.com/kentallenduke/andromeda/stable/install.sh | bash -s -- --skip-deps
   ```
   Optional: `ddcutil`, and OpenVINO (check whether CachyOS packages it or only the AUR has it).
2. **First login:** setup runs, the distribution row says untested, and the extension guard catches whatever
   extensions CachyOS turns on by default. CachyOS's own GNOME defaults (theme, gsettings overrides) don't fight
   Andromeda's.
3. **Login screen:** the setup or preferences step writes `/etc/dconf/db/gdm.d/90-andromeda`. The helper creates
   `/etc/dconf/profile/gdm` only if no gdm profile exists in `/etc`, `/usr/share` or `/usr/local/share`. After a
   reboot, the Andromeda login screen shows at the right scale. Check the lock screen too.
4. **Sounds:** login, logout and screenshot sounds use the Andromeda theme.
5. **Boot animation:** off, with the reason "Only available on Fedora". CachyOS's own boot splash, if it has one,
   is unchanged.
6. **Glint:** with no Chromium-based browser installed, setup offers Chromium through pacman and Glint then works.
   With one already installed, Glint picks it up.
7. **Dictation:** expected off unless `python3` is `python3.15`. Record what the preferences say.
8. **Firefox:** note which browser CachyOS ships. If it's a Firefox fork, check `about:policies` to see whether
   Stash's `/etc/firefox/policies` policy reaches it.
9. **Phone Link and Swoop Share:** Andromeda Connect builds and starts. Wi-Fi Direct depends on the
   NetworkManager version. With ufw instead of firewalld, the firewalld zone file does nothing; check that Quick
   Share connects.
10. **Setup package installs** go through pacman (tesseract, nautilus-python, sshfs).
11. **Display scale:** 100%, 167% and 200%, plus Large Text.
12. **Rolling updates:** rerun the installer to update, then run a full `sudo pacman -Syu` and reboot. Andromeda
    still loads.
13. **Uninstall** from About brings back CachyOS's defaults and the stock login screen.

## Output

`docs/cachyos-test-results-<date>.md` with the table and journal lines. Then decide: a pacman path in
`install.sh`, and the README wording for Arch-based systems.
