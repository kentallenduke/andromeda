# Andromeda on CachyOS (GNOME)

Run the [VM kit](vm-testing.md) with the CachyOS desktop ISO. Select GNOME and GDM, use the
recommended bootloader, and keep the default Btrfs layout. If the ISO fails to boot, check
whether the VM uses Secure Boot and retry with UEFI firmware without it. The kit's
host-passthrough CPU lets the installer select optimized CachyOS packages.

## Checks

1. Let the kit's installer run dependency setup. It uses `pacman -S --needed` with the
   existing package database and tries optional `ddcutil` separately. Record missing
   packages, including whether OpenVINO is available from the distribution or the AUR.
   Record the GNOME version after any full system update. A rolling release can move past
   the GNOME versions in Andromeda's metadata.
2. In setup, check that the distribution shows as in testing or untested and confirm that
   conflicts with preinstalled extensions are handled. Look for CachyOS theme or session
   defaults affecting Andromeda, including GDM and the lock screen. Turn on the boot
   animation, then check boot, restart and shutdown, and that the bottom logo is CachyOS's.
3. Test Glint with an installed Chromium-based browser and with setup's pacman Chromium
   option. If the shipped browser is a Firefox fork, use `about:policies` to see whether
   it reads Stash's Firefox policy. Check the dictation availability message against the
   Python version.
4. Try Phone Link and a Quick Share transfer. Record the NetworkManager version and active
   firewall. With ufw, the firewalld zone file does not configure the firewall. Verify the
   optional setup packages (tesseract, Nautilus Python, and sshfs) through pacman.
5. For update coverage, rerun the public installer and exercise a full `sudo pacman -Syu`
   and reboot before the kit's uninstall step. Check that Andromeda reloads and that the
   uninstall returns to CachyOS's GNOME defaults.
   Restart once more: CachyOS's own boot splash shows, `plymouth-set-default-theme` prints
   `cachyos-bootanimation`, and `sudo lsinitcpio` on the booted image lists no `themes/andromeda`.

Save the generated report and logs with the observations above. See
[spec 124](specs/124-ubuntu-cachyos.md) for the expected installer and session behavior.
