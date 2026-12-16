"""Exercise the host and guest VM kit against isolated fake commands."""

import hashlib
import json
import os
from pathlib import Path
import shlex
import socket
import subprocess
import tarfile
from tempfile import TemporaryDirectory
from textwrap import dedent
import time
import unittest
import xml.etree.ElementTree as ET
import zipfile


TOOL_DIR = Path(__file__).resolve().parent / 'vm'
INSTALLER = '#!/usr/bin/env bash\nfake-install "$@"\n'
ISO_NAME = 'ubuntu-26.10-desktop-amd64.iso'
ISO_DATA = b'fake ISO media\n'
PASSWORD_HASH = '$6$testSalt$testHash'
PUBKEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIexample Tester\'s key'
FAKE_COMMAND = r'''
import hashlib
import json
import os
from pathlib import Path
import shlex
import shutil
import sys
import xml.etree.ElementTree as ET
import zipfile

command = Path(sys.argv[0]).name
args = sys.argv[1:]
env = os.environ
fixture = Path(env["VM_FIXTURE"])
installed = fixture / "guest-installed"
distro = env.get("FAKE_DISTRO", "ubuntu")
with (fixture / "calls").open("a") as log:
    print(command, *args, file=log)

if command == "cat":
    if args == ["/etc/os-release"]:
        print('ID=' + distro + '\nVERSION_ID="' + ("45" if distro == "fedora" else "26.10") + '"')
    elif args == ["/proc/sys/kernel/random/boot_id"]:
        print(env.get("FAKE_BOOT", "boot-one"))
    else:
        os.execv("/usr/bin/cat", ["cat", *args])
elif command == "curl":
    url = next(arg for arg in args if arg.startswith("https://"))
    if url.endswith("/install.sh"):
        Path(args[args.index("--output") + 1]).write_text(env["FAKE_INSTALLER"])
    elif url.endswith(".iso"):
        Path(args[args.index("--output") + 1]).write_bytes(b"fake ISO media\n")
    elif url.endswith("SHA256SUMS"):
        print(env["FAKE_HASH"] + " *ubuntu-26.10-desktop-amd64.iso")
    elif url.endswith("CHECKSUM"):
        print("SHA256 (Alternate.iso) = " + env["FAKE_HASH"])
    else:
        sys.exit("Unexpected HTTPS URL")
elif command == "openssl":
    password = sys.stdin.buffer.read()
    if args != ["passwd", "-6", "-stdin"] or hashlib.sha256(password).hexdigest() != env["FAKE_PASSWORD_SHA"]:
        sys.exit("Expected only the first line on stdin")
    secret = password.decode().rstrip("\n")
    if any(secret in item for item in (*sys.argv, *env.values())):
        sys.exit("Password leaked into arguments or the environment")
    print(env["FAKE_PASSWORD_HASH"])
elif command == "git":
    if "archive" in args:
        if not (Path(args[args.index("-C") + 1]) / "install.sh").is_file() or args[-1] != "HEAD":
            sys.exit("The archive must use the checkout root and HEAD")
        Path(args[args.index("-o") + 1]).write_bytes(b"fake archived commit\n")
elif command == "mkfs.fat":
    with zipfile.ZipFile(args[-1], "w"):
        pass
elif command == "xorriso":
    files = fixture / "iso-files"
    if "-find" in args:
        for path in sorted(files.rglob("*.ks")):
            print(shlex.quote("/" + str(path.relative_to(files))))
    elif "-extract" in args:
        source, target = args[-2:]
        source = files / source.lstrip("/")
        if not source.is_file():
            sys.exit(1)
        shutil.copyfile(source, target)
    else:
        sys.exit("Unexpected ISO operation")
elif command == "dump.erofs":
    if "--path=/usr/share/anaconda/interactive-defaults.ks" not in args:
        sys.exit("Unexpected runtime path")
    print(Path(args[-1]).read_text(), end="")
elif command == "mcopy":
    image = Path(args[1])
    files = [arg for arg in args[2:] if arg != "-s"]
    sources, target = files[:-1], files[-1]
    if target == "::/":
        with zipfile.ZipFile(image, "a") as fat:
            for source in map(Path, sources):
                if source.is_dir():
                    for file in source.rglob("*"):
                        if file.is_file():
                            fat.write(file, str(file.relative_to(source.parent)))
                else:
                    fat.write(source, source.name)
    else:
        with zipfile.ZipFile(image) as fat:
            for name in fat.namelist():
                if sources[0] == "::/*" or sources[0] == "::/*.md" and name.endswith(".md") or (
                        sources[0] == "::/logs" and name.startswith("logs/")):
                    fat.extract(name, target)
elif command == "mdir":
    with zipfile.ZipFile(args[1]) as fat:
        names = fat.namelist()
    found = any(name.endswith(".md") if args[-1] == "::/*.md" else name.startswith("logs/") for name in names)
    sys.exit(0 if found else 1)
elif command in ("mtype", "mdel"):
    image = Path(args[1])
    name = args[-1].removeprefix("::/")
    with zipfile.ZipFile(image) as fat:
        if name not in fat.namelist():
            sys.exit(1)
        if command == "mtype":
            sys.stdout.buffer.write(fat.read(name))
            sys.exit(0)
        remaining = {entry: fat.read(entry) for entry in fat.namelist() if entry != name}
    with zipfile.ZipFile(image, "w") as fat:
        for entry, data in remaining.items():
            fat.writestr(entry, data)
elif command == "mount":
    if args[:-1] != ["-t", "vfat", "LABEL=ANDROMEDA"] or not Path(args[-1]).is_dir():
        sys.exit("Expected to mount the ANDROMEDA disk")
    if env.get("FAKE_MOUNT_FAIL") == "1":
        sys.exit("Could not mount ANDROMEDA")
elif command == "umount":
    marker = Path(args[0]) / "install-done"
    with zipfile.ZipFile(env["FAKE_KIT_IMAGE"], "a") as fat:
        fat.write(marker, marker.name)
    marker.unlink()
elif command == "virt-install":
    vm = args[args.index("--name") + 1]
    xml = fixture / (vm + ".xml")
    domain = ET.Element("domain")
    ET.SubElement(domain, "name").text = vm
    nvram = fixture / (vm + " UEFI.fd")
    nvram.write_text("clean NVRAM")
    domain_os = ET.SubElement(domain, "os")
    ET.SubElement(domain_os, "nvram").text = str(nvram)
    ET.SubElement(domain_os, "boot", dev="cdrom")
    ET.SubElement(domain_os, "boot", dev="hd")
    devices = ET.SubElement(domain, "devices")
    disks = [args[index + 1] for index, arg in enumerate(args) if arg == "--disk"]
    for index, options in enumerate(disks):
        target = ("vda", "sdb", "sdc")[index]
        path = Path(options.split(",")[0].removeprefix("path="))
        if target == "vda":
            path.write_text("clean disk")
        device = ET.SubElement(devices, "disk", device="disk")
        ET.SubElement(device, "source", file=str(path))
        ET.SubElement(device, "target", dev=target)
    cdrom = ET.SubElement(devices, "disk", device="cdrom")
    ET.SubElement(cdrom, "target", dev="sda")
    if "--cdrom" in args:
        ET.SubElement(cdrom, "source", file=args[args.index("--cdrom") + 1])
    ET.ElementTree(domain).write(xml)
elif command == "virsh":
    if args[:2] != ["--connect", "qemu:///session"]:
        sys.exit("Expected session connection")
    action = args[2]
    if action == "list":
        print("\n".join(xml.stem for xml in fixture.glob("*.xml")))
    elif action == "define":
        if env.get("FAKE_DEFINE_FAIL") == "1":
            sys.exit("Could not define domain")
        updated = ET.parse(args[3])
        updated.write(fixture / (updated.findtext("name") + ".xml"))
    else:
        vm = args[4] if action == "dumpxml" else args[3]
        xml = fixture / (vm + ".xml")
        if not xml.exists():
            sys.exit("No domain")
        if action == "domstate":
            state = env.get("FAKE_VM_STATE", "shut off")
            if state in ("running then off", "off then running"):
                first_poll = fixture / "first-poll"
                running = first_poll.exists() == (state == "off then running")
                state = "running" if running else "shut off"
                first_poll.touch()
            elif state == "running until signaled":
                first_poll = fixture / "first-poll"
                state = "shut off" if (fixture / "power-off").exists() else "running"
                first_poll.touch()
            print(state)
        elif action == "dumpxml":
            print(xml.read_text())
        elif action == "undefine":
            Path(ET.parse(xml).findtext("./os/nvram")).unlink()
            xml.unlink()
elif command == "virt-viewer":
    pass
elif command == "sudo":
    if args[:2] == ["rpm-ostree", "install"]:
        installed.touch()
    elif args == ["rpm-ostree", "uninstall", "andromeda"]:
        installed.unlink()
    else:
        sys.exit("Unexpected privileged command")
elif command == "rpm":
    print("andromeda", end="")
elif command == "rpm-ostree":
    sys.exit("Use the fake sudo for deployment transactions")
elif command == "fake-install":
    if args == ["--uninstall"]:
        if env.get("FAKE_CONFIRM_UNINSTALL") == "1":
            try:
                with open("/dev/tty") as terminal_input, open("/dev/tty", "w") as terminal_output:
                    terminal_output.write("Uninstall Andromeda? [y/N] ")
                    terminal_output.flush()
                    if terminal_input.readline().strip() != "y":
                        sys.exit("Uninstall canceled.")
                    if env.get("FAKE_OTHER_ACCOUNTS") == "1":
                        terminal_output.write("Keep it installed for them (k), remove it for everyone (r), "
                                              "or cancel (c)? [K/r/c] ")
                        terminal_output.flush()
                        if terminal_input.readline().strip() == "c":
                            sys.exit("Uninstall canceled.")
                        sys.exit("Expected cancellation at the other-accounts prompt.")
                    if env.get("FAKE_KEPT") == "1":
                        terminal_output.write("Andromeda is still installed for other.\n")
                        sys.exit()
                    terminal_output.write("Restart now? Unsaved work in open apps will be lost. [y/N] ")
                    terminal_output.flush()
                    if terminal_input.readline().strip() != "n":
                        sys.exit("Expected to defer restarting.")
            except OSError:
                sys.exit("The uninstall needs a terminal.")
        if distro != "fedora":
            installed.unlink()
    else:
        installed.touch()
        if env.get("GIT_CONFIG_KEY_0"):
            with (fixture / "installer-origin").open("w") as origin:
                print(env["GIT_CONFIG_KEY_0"], env["GIT_CONFIG_VALUE_0"], file=origin)
    print("Installer used " + env["HOME"] + ", " + env["USER"] + ", and " + env["FAKE_HOST"])
elif command == "gnome-shell":
    print("GNOME Shell 51.1")
elif command == "gnome-extensions":
    if args[0] == "info":
        if not installed.exists():
            sys.exit(1)
        print("  State: " + env.get("FAKE_EXTENSION_STATE", "ACTIVE"))
    elif args == ["list", "--enabled"]:
        if installed.exists():
            print("andromeda@kent")
        elif distro == "ubuntu":
            print("ubuntu-dock@ubuntu.com")
    elif args != ["enable", "andromeda@kent"] or not installed.exists():
        sys.exit("Unexpected extension command")
elif command == "gdbus":
    if "org.gnome.Shell.Eval" in args and "featureReady()" in args[-1]:
        status = env.get("FAKE_FEATURES", "ready")
        print("(false, \'\')" if status == "blocked" else f"(true, \'\"{status}\"\')")
    elif "org.gnome.Shell.Eval" in args:
        print("""(true, '["ubuntu","user"]')""" if distro == "ubuntu" else """(true, '["user",null]')""")
    elif "org.freedesktop.DBus.StartServiceByName" in args:
        print("(uint32 1,)")
    else:
        sys.exit("Unexpected D-Bus command")
elif command == "systemctl":
    print("loaded" if "show" in args else "active")
elif command == "dconf":
    print("[desktop/background]\npicture-uri='file://" + env["HOME"] + "/private-wallpaper.png'")
elif command == "stat":
    path = args[-1]
    ostree = path == "/run/ostree-booted" and distro == "fedora"
    kit_file = installed.exists() and any(part in path for part in ("andromeda", "Andromeda"))
    sys.exit(0 if ostree or kit_file and not path.startswith("/etc/dconf/") else 1)
elif command == "find":
    print("\n".join(arg for arg in args if arg.startswith("/")))
elif command == "xdg-user-dir":
    print(env["HOME"] + "/Downloads")
elif command == "gsettings":
    print("'andromeda'" if "theme-name" in args else "true")
elif command == "journalctl":
    for field in ("_COMM", "SYSLOG_IDENTIFIER"):
        assert field in args[-1]
        print(json.dumps({field: "sudo", "MESSAGE": 'COMMAND=journalctl | grep "JS ERROR" | grep andromeda'}))
    if "FAKE_JOURNAL" in env:
        for message in json.loads(env["FAKE_JOURNAL"]):
            print(json.dumps({"_COMM": "gnome-shell", "MESSAGE": message}))
        sys.exit(0)
    print(json.dumps({"MESSAGE": "JS ERROR: failure\n@Andromeda in " + env["HOME"] +
                      "/extension.js for " + env["USER"] + " on " + env["FAKE_HOST"]}))
    print(json.dumps({"MESSAGE": "Unrelated journal entry with private content."}))
elif command == "coredumpctl":
    print("No coredumps found.", file=sys.stderr)
    sys.exit(1)
elif command == "mktemp":
    if env.get("FAKE_READ_ONLY") == "1" and ".andromeda-write." in args[-1]:
        sys.exit(1)
    if env.get("FAKE_STALE_MARKER") == "1" and Path(args[-1]).name.startswith(".kit."):
        with zipfile.ZipFile(Path(args[-1]).parent / "kit.img", "w") as fat:
            fat.writestr("install-done", "ubuntu\n")
            fat.writestr("previous.md", "earlier results")
    os.execv("/usr/bin/mktemp", ["mktemp", *args])
else:
    sys.exit("Unexpected fake command: " + command)
'''


class VMKitTest(unittest.TestCase):
    def setUp(self):
        scratch = TemporaryDirectory(prefix='andromeda-vm-kit-')
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        self.bin = self.root / 'bin'
        self.bin.mkdir()
        dispatcher = self.root / 'fake-command'
        dispatcher.write_text('#!/usr/bin/env python3\n' + FAKE_COMMAND)
        dispatcher.chmod(0o755)
        for command in (
            'cat curl openssl virsh virt-install virt-viewer mkfs.fat mcopy mdir mtype mdel mount umount xorriso dump.erofs '
            'git sudo rpm rpm-ostree fake-install '
            'gnome-shell gnome-extensions gdbus systemctl dconf stat find xdg-user-dir gsettings '
            'journalctl coredumpctl mktemp'
        ).split():
            (self.bin / command).symlink_to(dispatcher)
        self.home = self.root / 'private-name home'
        self.home.mkdir()
        self.kit = self.root / 'mounted kit'
        self.kit.mkdir()
        self.guest_script = self.kit / 'test.sh'
        self.guest_script.write_bytes((TOOL_DIR / 'test.sh').read_bytes())
        self.state = self.home / '.local/state/andromeda-vm-test'
        self.storage = self.home / '.local/share/andromeda-vm'
        self.cache = self.home / '.cache/andromeda-vm'
        self.archive = self.kit / 'source.tar.gz'
        self.env = {
            'PATH': f'{self.bin}:/usr/bin:/bin',
            'HOME': str(self.home),
            'USER': 'private-name',
            'LOGNAME': 'private-name',
            'XDG_SESSION_ID': 'first-login',
            'VM_FIXTURE': str(self.root),
            'FAKE_INSTALLER': INSTALLER,
            'FAKE_HASH': hashlib.sha256(ISO_DATA).hexdigest(),
            'FAKE_HOST': socket.gethostname(),
        }

    def run_script(self, script, *args, status=0, answers='', timeout=30, **overrides):
        result = subprocess.run(
            ['bash', script, *args], cwd=self.root, env=self.env | overrides, input=answers,
            text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=timeout, check=False,
            start_new_session=True,
        )
        self.assertEqual(result.returncode, status, result.stdout)
        return result.stdout

    def host(self, *args, **kwargs):
        return self.run_script(TOOL_DIR / 'andromeda-vm', *args, **kwargs)

    def guest(self, *args, **kwargs):
        return self.run_script(self.guest_script, *args, **kwargs)

    def calls(self):
        log = self.root / 'calls'
        return log.read_text() if log.exists() else ''

    def make_archive(self):
        installer = self.root / 'install.sh'
        installer.write_text(INSTALLER)
        with tarfile.open(self.archive, 'w:gz', pax_headers={'comment': '1' * 40}) as archive:
            archive.add(installer, arcname='install.sh')

    def unattended(self, vm, *args, status=0, mode=0o600, password=b'only-on-stdin!\nsecond line\n'):
        credentials = self.root / 'guest password.txt'
        credentials.write_bytes(password)
        credentials.chmod(mode)
        iso = self.root / 'Alternate.iso'
        iso.write_bytes(ISO_DATA)
        return self.host(
            'new', vm, '--unattended', '--user', 'tester', '--password-file', credentials,
            '--iso', iso, '--checksum', 'https://example.org/CHECKSUM', *args, status=status,
            FAKE_PASSWORD_SHA=hashlib.sha256(password.split(b'\n', 1)[0] + b'\n').hexdigest(),
            FAKE_PASSWORD_HASH=PASSWORD_HASH,
        )

    def ubuntu_late_commands(self, vm):
        with zipfile.ZipFile(self.storage / vm / 'seed.img') as image:
            data = image.read('user-data').decode()
        self.assertIn('  shutdown: poweroff\n', data)
        prefix, setup, complete = data.split('  late-commands:\n', 1)[1].split('    - |-\n')
        self.assertFalse(prefix)
        return dedent(setup), dedent(complete)

    def exercise_install_marker(self, vm, script):
        image = self.storage / vm / 'kit.img'
        for mount_fails in ('1', '0'):
            with self.subTest(vm=vm, mount_fails=mount_fails):
                result = subprocess.run(
                    ['sh', '-ec', script], cwd=self.root, capture_output=True, text=True, timeout=5,
                    env=self.env | {'FAKE_MOUNT_FAIL': mount_fails, 'FAKE_KIT_IMAGE': str(image),
                                    'TMPDIR': str(self.root)},
                )
                self.assertEqual(result.returncode, 0, result.stderr)
                with zipfile.ZipFile(image) as fat:
                    if mount_fails == '1':
                        self.assertNotIn('install-done', fat.namelist())
                    else:
                        self.assertEqual(fat.read('install-done'), f'{vm}\n'.encode())

    def test_argument_errors_do_not_call_vm_or_installer_commands(self):
        for args in ((), ('new', 'unknown'), ('new', 'ubuntu', '--iso'), ('kit', 'ubuntu', '--rpm'),
                     ('new', 'ubuntu', '--checksum', 'http://example.org'), ('save', 'a/b'),
                     ('stop', 'ubuntu', '--isos'), ('results', 'ubuntu', 'cachyos')):
            with self.subTest(args=args):
                self.assertIn('Usage:', self.host(*args, status=2))
        self.assertIn('Usage:', self.guest('--unknown', status=2))
        self.assertIn('Run the desktop checks', self.guest('uninstall', status=1))
        self.assertFalse(self.state.exists())
        self.assertEqual(set(self.calls().splitlines()), {'cat'})

    def test_checksum_rejection_and_verified_cache(self):
        iso = self.root / 'ISO with spaces.iso'
        iso.write_bytes(b'wrong ISO')
        self.assertIn('SHA-256 mismatch', self.host('new', 'ubuntu', '--iso', iso, status=1))
        self.assertNotIn('virt-install ', self.calls())
        self.assertEqual(iso.read_bytes(), b'wrong ISO')

        iso.write_bytes(ISO_DATA)
        self.assertIn('Verified SHA-256', self.host('new', 'ubuntu', '--iso', iso, '--no-gl'))
        self.assertIn('spice,listen=none', self.calls())
        self.assertNotIn('accel3d=yes', self.calls())
        self.assertNotIn('--continue-at', self.calls())

        self.host('remove', 'ubuntu', answers='yes\n')
        self.cache.mkdir(parents=True)
        (self.cache / ISO_NAME).write_bytes(ISO_DATA)
        self.host('new', 'ubuntu')
        self.assertIn('virtio,accel3d=yes', self.calls())
        self.assertNotIn('portForward', self.calls())
        self.assertNotIn('--continue-at', self.calls())

    def test_manual_ssh_forward_works_with_or_without_gl(self):
        iso = self.root / 'Alternate.iso'
        iso.write_bytes(ISO_DATA)
        for vm, port in (('ubuntu', 2201), ('ubuntu-lts', 2202), ('cachyos', 2203), ('silverblue', 2204)):
            with self.subTest(vm=vm):
                gl_args = ('--no-gl',) if vm == 'cachyos' else ()
                self.host('new', vm, '--ssh-forward', '--iso', iso, '--checksum', 'https://example.org/CHECKSUM',
                          *gl_args)
                install = self.calls().splitlines()[-1]
                self.assertIn('user,model=virtio,backend.type=passt', install)
                self.assertIn('portForward0.proto=tcp,portForward0.address=127.0.0.1', install)
                self.assertIn(f'portForward0.range0.start={port},portForward0.range0.to=22', install)
                self.assertIn('--cdrom ', install)
                self.assertEqual('accel3d=yes' in install, not gl_args)
                self.assertNotIn('seed.img', install)
                self.assertFalse((self.storage / vm / 'seed.img').exists())

    def test_new_clears_an_old_install_marker(self):
        self.host('new', 'ubuntu', FAKE_STALE_MARKER='1')
        with zipfile.ZipFile(self.storage / 'ubuntu' / 'kit.img') as image:
            self.assertEqual(set(image.namelist()), {'previous.md', 'test.sh'})

    def test_unattended_ubuntu_seeds_and_password_privacy(self):
        key_file = self.root / 'VM key.pub'
        key_file.write_text(PUBKEY + '\n')
        (self.root / 'install.sh').write_text(INSTALLER)
        for vm, port, key_args in (('ubuntu', 2201, ('--ssh-key', key_file)), ('ubuntu-lts', 2202, ())):
            with self.subTest(vm=vm):
                password = b'only-on-stdin!\nsecond line\n' if key_args else b'only-on-stdin!'
                output = self.unattended(vm, '--source', *key_args, password=password)
                self.assertIn(f'Started the unattended install for {vm}', output)
                install = [call for call in self.calls().splitlines() if call.startswith('virt-install ')][-1]
                self.assertIn('kernel=casper/vmlinuz,initrd=casper/initrd --extra-args autoinstall', install)
                self.assertIn('portForward0.address=127.0.0.1', install)
                self.assertIn(f'portForward0.range0.start={port},portForward0.range0.to=22', install)
                self.assertIn('user,model=virtio,backend.type=passt', install)
                self.assertIn('seed.img,format=raw,bus=usb,readonly=on', install)
                self.assertIn('--noautoconsole', install)
                self.assertNotIn('accel3d=yes', install)
                vm_dir = self.storage / vm
                seed = vm_dir / 'seed.img'
                self.assertEqual(seed.stat().st_mode & 0o777, 0o600)
                self.assertIn('-F 16 -n CIDATA', self.calls())
                with zipfile.ZipFile(seed) as image:
                    self.assertEqual(set(image.namelist()), {'user-data', 'meta-data'})
                    data = image.read('user-data').decode()
                    self.assertIn(f'instance-id: {vm}\nlocal-hostname: {vm}', image.read('meta-data').decode())
                for directive in ('#cloud-config', 'version: 1', 'locale: en_US.UTF-8', 'layout: us',
                                  'name: direct', f'hostname: {vm}', "username: 'tester'",
                                  f"password: '{PASSWORD_HASH}'", 'install-server: true', 'allow-pw: true',
                                  'updates: security', 'shutdown: poweroff', 'late-commands:',
                                  'curtin in-target -- runuser -u tester', 'echo yes > "$HOME/.config/gnome-initial-setup-done"'):
                    self.assertIn(directive, data)
                if key_args:
                    self.assertIn("authorized-keys:\n      - '" + PUBKEY.replace("'", "''") + "'", data)
                else:
                    self.assertNotIn('authorized-keys', data)
                self.assertNotIn('autologin', data)
                self.assertNotIn('NOPASSWD', data)
                self.assertEqual({path.name for path in vm_dir.iterdir()}, {'disk.qcow2', 'kit.img', 'seed.img'})
                with zipfile.ZipFile(vm_dir / 'kit.img') as image:
                    self.assertEqual(set(image.namelist()), {'test.sh', 'source.tar.gz'})
                    kit_contents = b''.join(image.read(name) for name in image.namelist())
                self.assertNotIn(PASSWORD_HASH.encode(), kit_contents)
                for secret in (b'only-on-stdin!', b'second line'):
                    self.assertNotIn(secret, (output + self.calls() + data).encode())
                    self.assertNotIn(secret, kit_contents)
                self.assertNotIn(PASSWORD_HASH, output + install)

    def test_ubuntu_initial_setup_uses_target_release_before_marking_install_done(self):
        self.unattended('ubuntu-lts')
        setup, complete = self.ubuntu_late_commands('ubuntu-lts')
        *prefix, script = shlex.split(setup)
        self.assertEqual(prefix, ['curtin', 'in-target', '--', 'runuser', '-u', 'tester', '--', 'sh', '-ec'])
        self.assertIn('. /etc/os-release\n', script)
        release = self.root / 'target release'
        release.write_text('ID=ubuntu\nVERSION_ID="26.04.9"\n')
        subprocess.run(
            ['sh', '-ec', script.replace('/etc/os-release', shlex.quote(str(release)))],
            cwd=self.root, env=self.env, check=True, timeout=5,
        )
        config = self.home / '.config'
        self.assertEqual((config / 'gnome-initial-setup-done').read_text(), 'yes\n')
        self.assertEqual((config / 'gnome-initial-setup/upgrade-26.04.9-done').read_text(), 'yes\n')
        self.exercise_install_marker('ubuntu-lts', complete)

    def test_unattended_refuses_cachyos_and_invalid_password_files(self):
        self.assertEqual(self.host('new', 'cachyos', '--unattended', status=1),
                         'CachyOS has no unattended installer here.\n')
        for mode in (0o640, 0o604):
            with self.subTest(mode=mode):
                self.assertIn('must not be readable by group or others',
                              self.unattended('ubuntu', mode=mode, status=1))
        self.assertIn('nonempty first line', self.unattended('ubuntu', password=b'\nignored', status=1))
        self.assertIn('must fit in 256 bytes', self.unattended('ubuntu', password=b'x' * 257, status=1))
        self.assertFalse(self.calls())

    def test_silverblue_seed_copies_payload_and_boots_graphically(self):
        key_file = self.root / 'key.pub'
        key_file.write_text(PUBKEY)
        kickstart = self.root / 'iso-files' / 'config files' / 'installer.ks'
        kickstart.parent.mkdir(parents=True)
        payload = 'ostreecontainer --transport=oci --url=/fixture-only --stateroot=custom'
        kickstart.write_text('# fixture\nlang es_ES.UTF-8\n' + payload + '\n')
        self.unattended('silverblue', '--ssh-key', key_file)
        install = [call for call in self.calls().splitlines() if call.startswith('virt-install ')][-1]
        self.assertIn('--cdrom ', install)
        self.assertNotIn('--extra-args', install)
        self.assertIn('portForward0.address=127.0.0.1', install)
        self.assertIn('portForward0.range0.start=2204,portForward0.range0.to=22', install)
        self.assertIn('-F 16 -n OEMDRV', self.calls())
        seed = self.storage / 'silverblue' / 'seed.img'
        self.assertEqual(seed.stat().st_mode & 0o777, 0o600)
        with zipfile.ZipFile(seed) as image:
            self.assertEqual(image.namelist(), ['ks.cfg'])
            data = image.read('ks.cfg').decode()
        self.assertEqual(data.splitlines()[0], payload)
        self.assertNotIn('es_ES.UTF-8', data)
        for directive in ('text --non-interactive\nxconfig --startxonboot', 'lang en_US.UTF-8', 'keyboard us',
                          'timezone America/New_York', 'ignoredisk --only-use=vda',
                          'clearpart --all --initlabel --disklabel=gpt', 'autopart --type=btrfs', 'rootpw --lock',
                          f'user --name=tester --groups=wheel --iscrypted --password={PASSWORD_HASH}',
                          'services --enabled=sshd', 'firstboot --disable', 'poweroff',
                          f'sshkey --username=tester "{PUBKEY}"', '%post --erroronfail',
                          'runuser -u tester', 'echo yes > "$HOME/.config/gnome-initial-setup-done"', '%end'):
            self.assertIn(directive, data)
        xml = self.root / 'silverblue.xml'
        self.assertIsNotNone(ET.parse(xml).find('./devices/disk[@device="cdrom"]/source'))
        post, complete = data.split('%post --nochroot\n')
        self.assertTrue(post.rstrip().endswith('%end'))
        self.assertTrue(complete.endswith('%end\n'))
        self.exercise_install_marker('silverblue', complete.removesuffix('%end\n'))
        self.host('wait-install', 'silverblue')
        self.assertIsNone(ET.parse(xml).find('./devices/disk[@device="cdrom"]'))

    def test_silverblue_requires_payload_and_reads_installer_runtime(self):
        self.assertIn('Could not find an ostreesetup or ostreecontainer line', self.unattended('silverblue', status=1))
        self.assertFalse((self.storage / 'silverblue').exists())
        self.assertNotIn('virt-install ', self.calls())
        stage2 = self.root / 'iso-files' / 'images' / 'install.img'
        stage2.parent.mkdir(parents=True)
        payload = 'ostreesetup --osname=fake --url=file:///custom/repo --ref=fake/branch'
        stage2.write_text(payload + '\n')
        self.unattended('silverblue')
        with zipfile.ZipFile(self.storage / 'silverblue' / 'seed.img') as image:
            kickstart = image.read('ks.cfg').decode()
        self.assertIn(payload, kickstart.splitlines())
        self.assertNotIn('sshkey ', kickstart)

    def test_wait_install_rejects_missing_or_wrong_marker(self):
        self.unattended('ubuntu')
        vm = self.storage / 'ubuntu'
        xml = self.root / 'ubuntu.xml'
        before = xml.read_bytes()
        expected = 'The install of ubuntu did not finish.\n'
        self.assertEqual(self.host('wait-install', 'ubuntu', status=1), expected)
        with zipfile.ZipFile(vm / 'kit.img', 'a') as image:
            image.writestr('install-done', 'ubuntu-lts\n')
        before_kit = (vm / 'kit.img').read_bytes()
        self.assertEqual(self.host('wait-install', 'ubuntu', status=1), expected)
        self.assertEqual(xml.read_bytes(), before)
        self.assertEqual((vm / 'kit.img').read_bytes(), before_kit)
        self.assertTrue((vm / 'seed.img').exists())
        self.assertEqual((self.root / 'Alternate.iso').read_bytes(), ISO_DATA)
        self.assertNotIn(' define ', self.calls())

    def test_wait_install_polls_without_lock_and_rechecks_seed(self):
        self.unattended('ubuntu')
        _, complete = self.ubuntu_late_commands('ubuntu')
        self.exercise_install_marker('ubuntu', complete)
        self.host('new', 'ubuntu-lts', '--iso', self.root / 'Alternate.iso',
                  '--checksum', 'https://example.org/CHECKSUM')
        power_off = self.root / 'power-off'
        with subprocess.Popen(
            ['bash', TOOL_DIR / 'andromeda-vm', 'wait-install', 'ubuntu', '--timeout', '1'],
            cwd=self.root, env=self.env | {'FAKE_VM_STATE': 'running until signaled'}, stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
        ) as waiter:
            try:
                deadline = time.monotonic() + 5
                while not (self.root / 'first-poll').exists():
                    self.assertIsNone(waiter.poll())
                    self.assertLess(time.monotonic(), deadline, 'wait-install did not poll the VM')
                    time.sleep(0.02)
                self.host('start', 'ubuntu-lts', '--no-viewer', timeout=5)
                self.host('stop', 'ubuntu-lts', timeout=5)
                self.host('results', 'ubuntu-lts', timeout=5)
                self.host('wait-install', 'ubuntu', timeout=5)
            finally:
                power_off.touch()
                output, _ = waiter.communicate(timeout=10)
        self.assertEqual(waiter.returncode, 1, output)
        self.assertEqual(output, 'No unattended install is pending for ubuntu.\n')
        self.assertEqual(self.calls().count(' define '), 1)

    def test_wait_install_rechecks_power_state(self):
        self.unattended('ubuntu')
        output = self.host('wait-install', 'ubuntu', FAKE_VM_STATE='off then running', status=1)
        self.assertEqual(output, 'Shut down ubuntu first. Its current state is running.\n')
        self.assertNotIn('mtype ', self.calls())
        self.assertNotIn(' define ', self.calls())

    def test_wait_install_and_start_without_viewer(self):
        self.unattended('ubuntu')
        seed = self.storage / 'ubuntu' / 'seed.img'
        kit = self.storage / 'ubuntu' / 'kit.img'
        xml = self.root / 'ubuntu.xml'
        before = xml.read_bytes()
        self.assertIn('Timed out waiting for ubuntu', self.host(
            'wait-install', 'ubuntu', '--timeout', '0', FAKE_VM_STATE='running', status=1))
        self.assertEqual(xml.read_bytes(), before)
        self.assertTrue(seed.is_file())
        self.assertNotIn(' define ', self.calls())
        _, complete = self.ubuntu_late_commands('ubuntu')
        self.exercise_install_marker('ubuntu', complete)
        self.assertIn('Could not define domain', self.host('wait-install', 'ubuntu', FAKE_DEFINE_FAIL='1', status=1))
        self.assertEqual(xml.read_bytes(), before)
        self.assertTrue(seed.is_file())
        with zipfile.ZipFile(kit) as image:
            self.assertEqual(image.read('install-done'), b'ubuntu\n')
        self.assertIn('system disk is ready to boot', self.host(
            'wait-install', 'ubuntu', '--timeout', '1', FAKE_VM_STATE='running then off'))
        self.assertFalse(seed.exists())
        with zipfile.ZipFile(kit) as image:
            self.assertNotIn('install-done', image.namelist())
        domain = ET.parse(xml)
        self.assertFalse(domain.findall('./os/boot'))
        disks = domain.findall('./devices/disk')
        self.assertEqual([Path(disk.find('source').get('file')).name for disk in disks], ['disk.qcow2', 'kit.img'])
        self.assertEqual(disks[0].find('boot').get('order'), '1')
        self.assertIsNone(disks[1].find('boot'))
        self.assertTrue((self.root / 'Alternate.iso').exists())
        self.host('start', 'ubuntu', '--no-viewer')
        self.assertIn('virsh --connect qemu:///session start ubuntu', self.calls())
        self.assertNotIn('virt-viewer', self.calls())
        self.host('start', 'ubuntu', FAKE_VM_STATE='running')
        self.assertIn('virt-viewer --attach --connect qemu:///session ubuntu', self.calls())

    def test_resumable_download_and_checksum_file_override(self):
        self.cache.mkdir(parents=True)
        (self.cache / f'{ISO_NAME}.part').write_bytes(ISO_DATA[:4])
        self.host('new', 'ubuntu')
        self.assertIn('--continue-at - --output', self.calls())
        self.assertEqual((self.cache / ISO_NAME).read_bytes(), ISO_DATA)
        self.assertFalse((self.cache / f'{ISO_NAME}.part').exists())
        self.host('remove', 'ubuntu', answers='y\n')

        alternate = self.root / 'Alternate.iso'
        alternate.write_bytes(ISO_DATA)
        self.host('new', 'ubuntu', '--iso', alternate, '--checksum', 'https://example.org/CHECKSUM')
        self.assertIn('https://example.org/CHECKSUM', self.calls())

    def test_clean_copy_kit_results_and_confirmed_removal(self):
        rpm = self.root / 'Fedora test.rpm'
        rpm.write_text('fake rpm')
        self.host('new', 'ubuntu', '--source', '--rpm', rpm)
        vm = self.storage / 'ubuntu'
        disk = vm / 'disk.qcow2'
        nvram = self.root / 'ubuntu UEFI.fd'
        self.assertIn('Shut down ubuntu first', self.host('save', 'ubuntu', status=1, FAKE_VM_STATE='running'))
        self.host('save', 'ubuntu')
        disk.write_text('changed disk')
        nvram.write_text('changed NVRAM')
        self.host('reset', 'ubuntu')
        self.assertEqual(disk.read_text(), 'clean disk')
        self.assertEqual(nvram.read_text(), 'clean NVRAM')

        with zipfile.ZipFile(vm / 'kit.img', 'a') as image:
            image.writestr('andromeda-ubuntu-26.10.md', 'desktop report')
            image.writestr('logs/journal.log', 'journal excerpt')
        self.host('kit', 'ubuntu')
        with zipfile.ZipFile(vm / 'kit.img') as image:
            self.assertEqual(
                set(image.namelist()),
                {'test.sh', 'source.tar.gz', 'andromeda.rpm', 'andromeda-ubuntu-26.10.md', 'logs/journal.log'},
            )
        self.host('results')
        exported, = (self.root / 'vm-results').glob('ubuntu-*')
        self.assertEqual((exported / 'andromeda-ubuntu-26.10.md').read_text(), 'desktop report')
        self.assertEqual((exported / 'logs/journal.log').read_text(), 'journal excerpt')

        response = self.host('remove', 'ubuntu', answers='no\n')
        self.assertIn('[y/N]', response)
        self.assertIn('Removal canceled.', response)
        self.assertTrue(disk.exists())
        self.assertNotIn('undefine', self.calls())
        self.host('remove', 'ubuntu', answers='y\n')
        self.assertFalse(vm.exists())
        self.assertFalse(nvram.exists())
        self.assertTrue((self.cache / ISO_NAME).exists())
        self.host('new', 'ubuntu')
        self.host('remove', 'ubuntu', '--isos', answers='yes\n')
        self.assertFalse(self.cache.exists())

    def test_guest_partial_start_and_journal(self):
        self.guest()
        report = self.kit / 'andromeda-ubuntu-26.10.md'
        named = "Andromeda feature desktop didn't start:\nError: unavailable\n@andromeda@kent/features/desktop.js"
        unnamed = "JS ERROR: missing method\n@andromeda@kent/lib/roundedClip.js:19"
        for features, records, extension, journal, evidence in [
            ('failed=taskbar,phone', [], 'FAIL', 'PASS', "didn't start: taskbar, phone"),
            ('blocked', ["Andromeda feature desktop didn't start: Error: unavailable"], 'FAIL', 'FAIL', "didn't start: desktop"),
            ('blocked', ["Andromeda feature taskbar didn't start", named, named],
             'FAIL', 'FAIL', "didn't start: desktop, taskbar"),
            ('blocked', [named, unnamed], 'SKIP', 'FAIL', 'could not confirm which features started'),
            ('blocked', [unnamed, named], 'SKIP', 'FAIL', 'could not confirm which features started'),
            ('ready', ['Error: Could not find virtual function\n@andromeda@kent/lib/roundedClip.js:19'],
             'PASS', 'FAIL', 'Error: Could not find virtual function'),
            ('blocked', ['Error: andromeda@kent/lib/roundedClip.js'], 'SKIP', 'FAIL', 'could not confirm which features started'),
            ('blocked', [], 'PASS', 'PASS', 'Active with no reported feature failures'),
            ('ready', ['Error: unrelated'], 'PASS', 'PASS', 'Active with no reported feature failures'),
            ('runtime-off', [], 'FAIL', 'PASS', 'Andromeda runtime'),
        ]:
            with self.subTest(features=features, records=records):
                (self.state / 'stage').write_text('installed\n')
                self.guest(XDG_SESSION_ID='desktop-checks', FAKE_FEATURES=features, FAKE_JOURNAL=json.dumps(records))
                result = report.read_text()
                log = (self.kit / 'logs/journal.log').read_text()
                self.assertIn(f'| {extension} | Andromeda extension |', result)
                self.assertIn(f'| {journal} | GNOME Shell journal |', result)
                self.assertIn(evidence, result + log)
                self.assertNotIn('COMMAND=', log)

    def test_guest_stage_order_checks_and_privacy(self):
        report = self.kit / 'andromeda-ubuntu-26.10.md'
        self.assertIn('public-source', self.guest('--dry-run'))
        self.assertFalse(self.state.exists())
        self.assertFalse(report.exists())
        self.assertIn('Log out, log in', self.guest())
        self.assertIn('private-wallpaper.png', (self.state / 'dconf').read_text())
        self.assertNotIn('Is the Andromeda taskbar visible?', self.guest())

        answers = 'y\nn\n' + f'Broken for {self.env["USER"]} at {self.home}/example | details.\n' + 's\n' * 10
        output = self.guest(answers=answers, XDG_SESSION_ID='desktop-checks')
        self.assertIn('Andromeda taskbar visible?', output)
        self.assertIn('What went wrong?', output)
        result = report.read_text()
        self.assertIn('| PASS | Andromeda extension |', result)
        self.assertIn('| PASS | GNOME Shell session mode | ubuntu, parent user', result)
        self.assertIn('| FAIL | GNOME Shell journal |', result)
        self.assertIn('| SKIP | Login screen settings |', result)
        self.assertIn('| FAIL | App drawer |', result)
        self.assertLess(result.index('| FAIL |'), result.index('| PASS |'))
        self.assertLess(result.index('| PASS |'), result.index('| SKIP |'))
        self.assertIn('~/example', result)
        self.assertIn(r'\| details', result)
        self.assertNotIn('private-wallpaper.png', result)
        for file in [report, *(self.kit / 'logs').iterdir()]:
            contents = file.read_text()
            for private in (self.env['USER'], str(self.home), self.env['FAKE_HOST']):
                self.assertNotIn(private, contents)
            self.assertNotIn('Unrelated journal entry', contents)

        self.assertIn('--uninstall', self.guest('uninstall', '--dry-run'))
        self.assertTrue((self.root / 'guest-installed').exists())
        self.guest('uninstall', XDG_SESSION_ID='desktop-checks')
        self.assertNotIn('Stock enabled extensions', self.guest(XDG_SESSION_ID='desktop-checks'))
        self.guest(XDG_SESSION_ID='stock-checks')
        self.assertIn('| PASS | Stock enabled extensions |', report.read_text())
        self.assertIn('| PASS | Stock GNOME dconf settings |', report.read_text())
        self.assertIn('test is complete', self.guest())

    def test_guest_scripted_answers_and_explicit_uninstall(self):
        answers_file = self.root / 'desktop answers.tsv'
        answers_file.write_bytes(
            b'Taskbar\ty\tOpened from the bottom bar.\r\n'
            b'App drawer\tn\tDrawer did not open.\n'
            b'Sounds\ts\tAudio was unavailable.\n'
            b'Lock screen\ts\t\n'
            b'Wallpaper picker\ty'
        )
        self.guest('--answers', answers_file)
        output = self.guest('--answers', answers_file, XDG_SESSION_ID='desktop-checks', answers='y\n' * 12)
        self.assertNotIn('[y/n/s]', output)
        report = self.kit / 'andromeda-ubuntu-26.10.md'
        for row in (
            '| PASS | Taskbar | Opened from the bottom bar. |',
            '| PASS | Wallpaper picker | Checked by the tester. |',
            '| FAIL | App drawer | Drawer did not open. |',
            '| SKIP | Sounds | Audio was unavailable. |',
            '| SKIP | Lock screen | Skipped by the tester. |',
            '| SKIP | Quick Settings | No answer was entered. |',
        ):
            self.assertIn(row, report.read_text())
        self.guest('--answers', answers_file, '--yes', status=2)
        self.guest('uninstall', '--yes', status=2)
        installed = self.root / 'guest-installed'
        output = self.guest('uninstall', '--answers', answers_file, status=1, FAKE_CONFIRM_UNINSTALL='1')
        self.assertIn('The uninstall needs a terminal.', output)
        self.assertTrue(installed.exists())
        output = self.guest('uninstall', '--answers', answers_file, '--yes', FAKE_CONFIRM_UNINSTALL='1')
        self.assertIn('Uninstall Andromeda? [y/N]', output)
        self.assertIn('Restart now?', output)
        self.assertFalse(installed.exists())
        self.assertIn('| PASS | Uninstall |', report.read_text())

    def test_guest_scripted_uninstall_cancels_at_other_accounts_prompt(self):
        answers_file = self.root / 'answers.tsv'
        answers_file.write_text('Taskbar\ty\tReady.\n')
        self.guest('--answers', answers_file)
        self.guest('--answers', answers_file, XDG_SESSION_ID='desktop-checks')
        output = self.guest(
            'uninstall', '--answers', answers_file, '--yes', status=1, timeout=5,
            FAKE_CONFIRM_UNINSTALL='1', FAKE_OTHER_ACCOUNTS='1',
        )
        self.assertIn('[K/r/c]', output)
        self.assertIn('Uninstall canceled.\n', output)
        self.assertIn('Uninstall canceled because other accounts still use Andromeda and no interactive input', output)
        self.assertTrue((self.root / 'guest-installed').exists())
        self.assertEqual((self.state / 'stage').read_text(), 'tested\n')
        self.assertFalse((self.state / 'session-cleaned').exists())
        self.assertIn('| FAIL | Uninstall |', (self.kit / 'andromeda-ubuntu-26.10.md').read_text())

    def test_silverblue_keeps_the_package_for_other_accounts(self):
        self.state.mkdir(parents=True)
        (self.state / 'stage').write_text('tested')
        (self.state / 'route').write_text('local-rpm')
        script = self.guest_script.read_text()
        harness = self.root / 'harness.sh'
        harness.write_text(script.replace('\nmain "$@"', '') + f"""
state='{self.state}' kit='{self.kit}' route=local-rpm confirm_uninstall=true
uninstall_script() {{ run_uninstaller "$state/install.sh"; }}
uninstall_guest
""")
        (self.state / 'install.sh').write_text(INSTALLER)
        output = self.run_script(harness, FAKE_CONFIRM_UNINSTALL='1', FAKE_KEPT='1')
        self.assertIn('its package stays installed', output)
        self.assertNotIn('rpm-ostree uninstall', self.calls())
        self.assertFalse((self.state / 'session-cleaned').exists())

    def test_guest_rejects_unknown_and_invalid_answers(self):
        answers_file = self.root / 'answers.tsv'
        answers_file.write_text('Taskbar\ty\tReady.\nUnknown check\ty\tUnexpected.\n')
        self.assertIn('Unknown check name in answers file on line 2: Unknown check',
                      self.guest('--answers', answers_file, status=1))
        answers_file.write_text('Taskbar\tyes\tReady.\n')
        self.assertIn('Use y, n, or s', self.guest('--answers', answers_file, status=1))
        self.assertFalse(self.state.exists())

    def test_archived_install_and_unwritable_media(self):
        self.make_archive()
        self.assertIn('archive', self.guest('--dry-run'))
        self.assertIn('home folder', self.guest(FAKE_READ_ONLY='1'))
        self.assertTrue((self.home / 'andromeda-ubuntu-26.10.md').is_file())
        self.assertFalse((self.kit / 'andromeda-ubuntu-26.10.md').exists())
        self.assertNotIn('curl ', self.calls())
        self.assertIn(f'url.{self.state}/source.insteadOf', (self.root / 'installer-origin').read_text())
        self.assertIn('Source archive commit ' + '1' * 40, (self.home / 'logs/install.log').read_text())

    def test_atomic_install_and_uninstall_wait_for_restart(self):
        fedora = {'FAKE_DISTRO': 'fedora'}
        self.make_archive()
        self.assertIn('release-rpm', self.guest('--dry-run', **fedora))
        (self.kit / 'andromeda.rpm').write_text('fake rpm')
        self.assertIn('local-rpm', self.guest('--dry-run', **fedora))
        self.assertIn('Restart, then run it again.', self.guest(**fedora))
        self.assertIn('sudo rpm-ostree install ', self.calls())
        self.assertNotIn('fake-install ', self.calls())
        self.guest(XDG_SESSION_ID='new-login-same-boot', **fedora)
        self.assertNotIn('gnome-extensions enable', self.calls())
        self.assertIn('Log out, log in', self.guest(FAKE_BOOT='boot-two', **fedora))
        self.assertIn('gnome-extensions enable andromeda@kent', self.calls())
        self.guest(FAKE_BOOT='boot-two', XDG_SESSION_ID='second-login', answers='s\n' * 12, **fedora)
        self.guest('uninstall', FAKE_BOOT='boot-two', XDG_SESSION_ID='second-login', **fedora)
        calls = self.calls()
        self.assertLess(calls.index('fake-install --uninstall'), calls.index('sudo rpm-ostree uninstall andromeda'))
        self.assertNotIn('curl ', calls)
        self.assertIn('Restart, then run it again.', self.guest(FAKE_BOOT='boot-two', **fedora))
        self.guest(FAKE_BOOT='boot-three', **fedora)
        self.assertIn('| PASS | Stock enabled extensions |', (self.kit / 'andromeda-fedora-45.md').read_text())

    def test_atomic_without_local_rpm_uses_public_installer(self):
        self.make_archive()
        self.assertIn('Restart, then run it again.', self.guest(FAKE_DISTRO='fedora'))
        self.assertEqual((self.state / 'route').read_text().strip(), 'release-rpm')
        self.assertIn('curl ', self.calls())
        self.assertIn('fake-install', self.calls().splitlines())
        self.assertNotIn('git ', self.calls())


if __name__ == '__main__':
    unittest.main(verbosity=2)
