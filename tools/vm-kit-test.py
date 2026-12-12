"""Exercise the host and guest VM kit against isolated fake commands."""

import hashlib
import os
from pathlib import Path
import socket
import subprocess
import tarfile
from tempfile import TemporaryDirectory
import unittest
import zipfile


TOOL_DIR = Path(__file__).resolve().parent / 'vm'
INSTALLER = '#!/usr/bin/env bash\nfake-install "$@"\n'
ISO_NAME = 'ubuntu-26.10-desktop-amd64.iso'
ISO_DATA = b'fake ISO media\n'
FAKE_COMMAND = r'''
import json
import os
from pathlib import Path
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
elif command == "git":
    if "archive" in args:
        if not (Path(args[args.index("-C") + 1]) / "install.sh").is_file() or args[-1] != "HEAD":
            sys.exit("The archive must use the checkout root and HEAD")
        Path(args[args.index("-o") + 1]).write_bytes(b"fake archived commit\n")
elif command == "mkfs.fat":
    with zipfile.ZipFile(args[-1], "w"):
        pass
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
elif command == "virt-install":
    vm = args[args.index("--name") + 1]
    xml = fixture / (vm + ".xml")
    domain = ET.Element("domain")
    nvram = fixture / (vm + " UEFI.fd")
    nvram.write_text("clean NVRAM")
    ET.SubElement(ET.SubElement(domain, "os"), "nvram").text = str(nvram)
    devices = ET.SubElement(domain, "devices")
    disks = [args[index + 1] for index, arg in enumerate(args) if arg == "--disk"]
    for options, target in zip(disks, ("vda", "sdb")):
        path = Path(options.split(",")[0].removeprefix("path="))
        if target == "vda":
            path.write_text("clean disk")
        device = ET.SubElement(devices, "disk", device="disk")
        ET.SubElement(device, "source", file=str(path))
        ET.SubElement(device, "target", dev=target)
    ET.ElementTree(domain).write(xml)
elif command == "virsh":
    if args[:2] != ["--connect", "qemu:///session"]:
        sys.exit("Expected session connection")
    action = args[2]
    if action == "list":
        print("\n".join(xml.stem for xml in fixture.glob("*.xml")))
    else:
        vm = args[4] if action == "dumpxml" else args[3]
        xml = fixture / (vm + ".xml")
        if not xml.exists():
            sys.exit("No domain")
        if action == "domstate":
            print(env.get("FAKE_VM_STATE", "shut off"))
        elif action == "dumpxml":
            print(xml.read_text())
        elif action == "undefine":
            Path(ET.parse(xml).findtext("./os/nvram")).unlink()
            xml.unlink()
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
    if "org.gnome.Shell.Eval" in args:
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
    print(json.dumps({"MESSAGE": "JS ERROR: failure\n@Andromeda in " + env["HOME"] +
                      "/extension.js for " + env["USER"] + " on " + env["FAKE_HOST"]}))
    print(json.dumps({"MESSAGE": "Unrelated journal entry with private content."}))
elif command == "coredumpctl":
    print("No coredumps found.", file=sys.stderr)
    sys.exit(1)
elif command == "mktemp":
    if env.get("FAKE_READ_ONLY") == "1" and ".andromeda-write." in args[-1]:
        sys.exit(1)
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
            'cat curl virsh virt-install mkfs.fat mcopy mdir git sudo rpm rpm-ostree fake-install '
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

    def run_script(self, script, *args, status=0, answers='', **overrides):
        result = subprocess.run(
            ['bash', script, *args], cwd=self.root, env=self.env | overrides, input=answers,
            text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=30, check=False,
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
        self.assertNotIn('--continue-at', self.calls())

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
