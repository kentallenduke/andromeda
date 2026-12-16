# Test Andromeda in a VM

Use a Fedora host with KVM. Run Ubuntu 26.10, CachyOS, and Silverblue 45 one
at a time. Use Ubuntu 26.04 LTS to verify that installation on GNOME 50 is blocked.
Each VM uses UEFI, four virtual CPUs, 8 GB RAM, and a 50 GB virtual disk.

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

### Unattended OS installs

Ubuntu, Ubuntu LTS, and Silverblue can install without a viewer. Put the guest password on the
first line of a private file outside the checkout. Give the file mode `0600` before adding the
password. The host writes a SHA-512 password hash to the separate installer seed disk.

```sh
tools/vm/andromeda-vm new ubuntu --unattended --user tester --password-file "$HOME/vm-password"
tools/vm/andromeda-vm wait-install ubuntu
tools/vm/andromeda-vm start ubuntu --no-viewer
ssh -p 2201 tester@127.0.0.1
```

Add `--ssh-key PUBFILE` to authorize an SSH public key. Unattended VMs turn off SPICE GL and
forward TCP from `127.0.0.1` to guest port 22 using passt. For a manual install, including
CachyOS, add `--ssh-forward` to `new` and enable the SSH server in the guest. You can combine
`--ssh-forward` with `--no-gl`. The host ports are 2201 for Ubuntu, 2202 for Ubuntu LTS, 2203
for CachyOS, and 2204 for Silverblue. Unattended guests boot to GDM with GNOME Initial Setup
already marked complete.

`new` returns once the install starts. The installer writes `install-done` to the ANDROMEDA
drive before powering off. `wait-install` checks the marker, detaches the seed and ISO, deletes
the seed file and marker, and sets the main disk as the first boot device. If the marker is
missing or names a different VM, `wait-install` reports an unfinished install and leaves the
domain and installer media available for diagnosis. You can use other VM commands while it
waits. Use `--timeout MIN` to change the 60-minute wait and rerun `wait-install` after a timeout.

Ubuntu Desktop needs network access to download OpenSSH during installation. Silverblue takes
its installation payload directive from the selected ISO and starts Kickstart from the
`OEMDRV` seed. [Ubuntu autoinstall reference](https://canonical-subiquity.readthedocs-hosted.com/en/latest/reference/autoinstall-reference.html#ssh)
· [Anaconda Kickstart documentation](https://anaconda-installer.readthedocs.io/en/latest/user-guide/kickstart.html#automatically-load-the-kickstart-file)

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

### Scripted desktop answers

Pass `--answers FILE` to supply the desktop answers from a TSV file. Each row has the check name,
`y`, `n`, or `s`, and an optional detail. Separate the fields with literal tabs.

```sh
printf 'Taskbar\ty\tOpened from the bottom bar.\nApp drawer\tn\tThe drawer did not open.\nSounds\ts\tAudio was unavailable.\n' > answers.tsv
bash "$(findmnt -n -o TARGET --source LABEL=ANDROMEDA)/test.sh" --answers answers.tsv
```

Use these exact check names. A missing answer is recorded as SKIP with “No answer was entered.”
An unknown name is an error.

| | | |
| --- | --- | --- |
| Taskbar | App drawer | Quick Settings |
| Overview and desks | Notifications | Lock screen |
| Wallpaper picker | Light and dark themes | Glint |
| Screenshot tool | Sounds | Login screen |

To confirm uninstall from a script, run `bash test.sh uninstall --answers FILE --yes` from the
GNOME session. Without `--yes`, the uninstaller asks for confirmation as usual. If the
uninstaller asks what to do about other accounts and there is no interactive input, it cancels
and exits with an error. Run the uninstall in a terminal to make that choice.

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

## Limits of unattended installs

- Don't turn off or stop a VM while it installs. After an interrupted install, run `remove VM` and then `new VM` again.
- Silverblue writes its marker before Anaconda's last cleanup, so `wait-install` can't see a failure in that cleanup. Check that the first boot reaches the login screen.
- Unattended Ubuntu starts the installer's kernel directly. Firmware that enforces Secure Boot without the legacy fallback refuses that. Use a normal install there.
