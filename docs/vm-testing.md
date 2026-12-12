# Test Andromeda in a VM

Use a Fedora host with KVM. Run Ubuntu 26.10, Ubuntu 26.04 LTS, CachyOS, and Silverblue 45 one
at a time. Each VM uses UEFI, four virtual CPUs, 8 GB RAM, and a 50 GB virtual disk.

## On the host

Run these commands from the checkout. Replace `ubuntu` with `ubuntu-lts`, `cachyos`, or
`silverblue` for the other VMs.

1. Install the host tools once with `tools/vm/andromeda-vm prepare`.
2. Create the VM and its USB test disk with `tools/vm/andromeda-vm new ubuntu`. Use `--source`
   to test the current commit on Ubuntu or CachyOS. The archive contains committed files.
   For an exact Silverblue build, pass `--rpm FILE` using the main RPM printed by
   `tools/build-rpm.sh OUTDIR`. Add `--source` with the RPM to use the checkout's uninstall script.
   Without a payload, the guest uses the public installer.
3. Open the VM with `tools/vm/andromeda-vm start ubuntu`. Install the OS to the 50 GB disk,
   boot it, and sign in to GNOME once. Pick GNOME and GDM for CachyOS.
4. Shut it down with `tools/vm/andromeda-vm stop ubuntu`, then save the clean system disk and
   UEFI NVRAM with `tools/vm/andromeda-vm save ubuntu`. Start the VM again for testing.

The host resumes partial ISO downloads and verifies each ISO against its published SHA-256.
Use `--iso FILE` for a local copy of the pinned release. For different media, also pass
`--checksum HTTPS_URL` for its published checksum file. Use `--no-gl` if SPICE GL fails to
start. To add a payload later, shut down the guest and run `tools/vm/andromeda-vm kit ubuntu --source`
or `tools/vm/andromeda-vm kit silverblue --rpm FILE`. An existing kit retains its other files.

## In the guest

Open the ANDROMEDA drive in Files after each login to mount it. From a terminal in the GNOME
session, use this command at each stage.

```sh
bash "$(findmnt -n -o TARGET --source LABEL=ANDROMEDA)/test.sh"
```

1. The first run records stock GNOME and installs Andromeda. Sign out and in on Ubuntu or CachyOS.
   Restart Silverblue. For a local RPM, run the command after restarting to enable Andromeda, then
   sign out and in again.
2. Finish Andromeda setup. Enable sounds and login screen customization, then restart so you can
   see the greeter. Run the same command to collect automatic checks and answer the desktop
   questions. At 2560×1600, exercise 100%, 167%, and 200% scaling and Large Text.
3. Restore any display or appearance settings you changed while testing. Run
   `bash "$(findmnt -n -o TARGET --source LABEL=ANDROMEDA)/test.sh" uninstall` and confirm.
   If the uninstaller offers to restart now, answer no so the kit can save its report.
4. Follow the kit's sign-out or restart prompt, then run the original command again to check stock
   GNOME. Add `--dry-run` to preview the current stage at any time.

## Collect results

Shut down the guest. Run `tools/vm/andromeda-vm results ubuntu` to copy the Markdown report and
logs to `./vm-results/`. Run from a separate output directory with the absolute path to
`andromeda-vm` to keep reports outside the checkout. Omit the VM name to collect from all kit VMs
while they are off. If the guest reported that the kit was unwritable, retrieve the report and
`logs/` from the guest's home folder.

Copy results before starting another run. `tools/vm/andromeda-vm reset ubuntu` restores the clean
OS and keeps the USB kit. `tools/vm/andromeda-vm remove ubuntu` removes the VM after confirmation.

Distro-specific checks are in the [Ubuntu plan](ubuntu-test-plan.md),
[CachyOS plan](cachyos-test-plan.md), and [atomic Fedora plan](atomic-systems.md).
