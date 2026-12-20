from dataclasses import dataclass, replace
from enum import StrEnum
import os
from pathlib import PurePosixPath
import re
from threading import Thread

from gi.repository import Gio, GLib

from .callbacks import guarded, log_once
from .mounts import mount_device, mount_entries
from .phones import PhoneProxy

SHOW_SYSTEM_KEY = 'files-show-system-drives'
USAGE_OFFSETS = (('low', 0.75), ('high', 0.9), ('full', 1.0))
USAGE_ATTRIBUTES = 'filesystem::size,filesystem::free'
SYSTEM_PATHS = ('/', '/boot', '/boot/efi', '/efi')
SYSTEM_SUBVOLUMES = ('/sysroot', '/var', '/home', '/usr')
PHONE_SCHEMES = {'mtp', 'gphoto2', 'afc'}
PHONE_ICON = Gio.ThemedIcon.new_from_names(['phone', 'phone-symbolic']).to_string()
NETWORK_SCHEMES = {
    'smb', 'sftp', 'ssh', 'ftp', 'ftps', 'dav', 'davs', 'webdav', 'webdavs',
    'nfs', 'afp', 'google-drive', 'onedrive', 'wsdd', 'smb2', 'smb3',
}
NETWORK_FILESYSTEMS = {'cifs', 'smb3', 'nfs4', 'davfs', '9p', 'ceph', 'glusterfs', 'rclone'}
MONITOR_SIGNALS = (
    'drive-connected', 'drive-disconnected', 'drive-changed',
    'volume-added', 'volume-removed', 'volume-changed',
    'mount-added', 'mount-removed', 'mount-changed',
)
UDISKS_BUS = 'org.freedesktop.UDisks2'
UDISKS_PATH = '/org/freedesktop/UDisks2'
UDISKS_BLOCK = f'{UDISKS_BUS}.Block'
UDISKS_DRIVE = f'{UDISKS_BUS}.Drive'
FILESYSTEM_NAMES = {'btrfs': 'Btrfs', 'xfs': 'XFS', 'f2fs': 'F2FS', 'zfs': 'ZFS'}


class Group(StrEnum):
    SYSTEM = 'System'
    INTERNAL = 'Drives'
    REMOVABLE = 'Removable'
    DISCS = 'Discs'
    NETWORK = 'Network'
    PHONE = 'Phone'


@dataclass(frozen=True)
class Usage:
    free: int
    total: int

    @property
    def fraction(self):
        return (self.total - self.free) / self.total if self.total else 0

    @property
    def caption(self):
        return f'{GLib.format_size(self.free)} free of {GLib.format_size(self.total)}'


@dataclass(frozen=True)
class Drive:
    id: str
    name: str
    uri: str | None = None
    path: str | None = None
    device: str = ''
    fs_type: str = ''
    fs_root: str = '/'
    icon: str = 'drive-harddisk'
    mounted: bool = True
    removable: bool = False
    optical: bool = False
    can_mount: bool = False
    can_unmount: bool = False
    can_eject: bool = False
    swap: Usage | None = None
    paired_phone: bool = False
    reachable: bool = True
    caption: str = ''
    disk_model: str = ''
    encrypted: bool = False


def os_name():
    return GLib.get_os_info('NAME') or 'System'


def disk_line(model, vendor=''):
    model = ' '.join(model.split())
    vendor = ' '.join(vendor.split())
    if model and vendor and vendor.casefold() not in model.casefold():
        return f'{vendor} {model}'
    return model


def disk_caption(fs_type, model='', vendor='', encrypted=False):
    name = disk_line(model, vendor) or ' '.join(vendor.split())
    filesystem = FILESYSTEM_NAMES.get(fs_type, fs_type)
    return ' · '.join(filter(None, (name, filesystem, 'Encrypted' if encrypted else '')))


def _root_disk_details(objects, device):
    device = os.fsencode(device)
    for interfaces in objects.values():
        block = interfaces.get(UDISKS_BLOCK, {})
        aliases = (block.get('PreferredDevice', b''), block.get('Device', b''), *block.get('Symlinks', ()))
        if not any(bytes(alias).partition(b'\0')[0] == device for alias in aliases):
            continue
        backing = block.get('CryptoBackingDevice', '/')
        backing_block = objects.get(backing, {}).get(UDISKS_BLOCK, {})
        drive = (objects.get(backing_block.get('Drive'), {}).get(UDISKS_DRIVE)
                 or objects.get(block.get('Drive'), {}).get(UDISKS_DRIVE))
        if drive is not None:
            return drive.get('Model', ''), drive.get('Vendor', ''), backing != '/'
        break
    return '', '', False


def read_root_disk(device, cancellable, callback):
    if not device.startswith('/dev/'):
        callback('', '', False)
        return

    @guarded
    def objects_ready(bus, result):
        objects = {}
        try:
            objects, = bus.call_finish(result).unpack()
        except GLib.Error:
            pass
        if not cancellable.is_cancelled():
            callback(*_root_disk_details(objects, device))

    @guarded
    def bus_ready(_source, result):
        try:
            bus = Gio.bus_get_finish(result)
        except GLib.Error:
            if not cancellable.is_cancelled():
                callback('', '', False)
            return
        if not cancellable.is_cancelled():
            bus.call(UDISKS_BUS, UDISKS_PATH, 'org.freedesktop.DBus.ObjectManager', 'GetManagedObjects',
                     None, GLib.VariantType.new('(a{oa{sa{sv}}})'), Gio.DBusCallFlags.NONE, 5000,
                     cancellable, objects_ready)

    Gio.bus_get(Gio.BusType.SYSTEM, cancellable, bus_ready)


def classify(drive, root_device=''):
    path = PurePosixPath(drive.path) if drive.path else None
    if drive.swap is not None or drive.path in SYSTEM_PATHS:
        return Group.SYSTEM
    if (path is not None and root_device and drive.device == root_device
            and drive.fs_type == 'btrfs' and drive.fs_root not in ('', '/')
            and any(path.is_relative_to(parent) for parent in SYSTEM_SUBVOLUMES)):
        return Group.SYSTEM

    if drive.paired_phone:
        return Group.PHONE
    scheme = (drive.uri or '').partition(':')[0].lower()
    fs_type = drive.fs_type.removeprefix('fuse.')
    if scheme in PHONE_SCHEMES or fs_type in PHONE_SCHEMES:
        return Group.REMOVABLE
    if (drive.optical or drive.device.startswith(('/dev/sr', '/dev/scd', '/dev/cdrom', '/dev/dvd'))
            or (drive.device.startswith('/dev/loop') and fs_type in ('iso9660', 'udf'))):
        return Group.DISCS
    if (scheme in NETWORK_SCHEMES or fs_type in NETWORK_SCHEMES | NETWORK_FILESYSTEMS
            or (drive.mounted and drive.uri and path is None)):
        return Group.NETWORK
    if drive.removable or drive.can_eject:
        return Group.REMOVABLE
    return Group.INTERNAL


def group_drives(drives, show_system):
    drives = tuple(drives)
    root_device = next((drive.device for drive in drives if drive.path == '/'), '')
    groups = {group: [] for group in Group}
    for drive in drives:
        if drive.path == '/':
            drive = replace(drive, name=os_name())
        group = classify(drive, root_device)
        if group == Group.SYSTEM and not show_system:
            if drive.path == '/':
                groups[Group.INTERNAL].insert(0, drive)
        else:
            groups[group].append(drive)
    return groups


def parse_swaps(contents):
    drives = []
    for line in contents.decode(errors='replace').splitlines()[1:]:
        fields = line.split()
        if len(fields) != 5:
            continue
        try:
            total, used = int(fields[2]) * 1024, int(fields[3]) * 1024
        except ValueError:
            continue
        if total <= 0 or not 0 <= used <= total:
            continue
        device = re.sub(r'\\([0-7]{3})', lambda match: chr(int(match[1], 8)), fields[0])
        drives.append(Drive(f'swap:{device}', 'Swap', device=device, swap=Usage(total - used, total)))
    return drives


@dataclass(frozen=True)
class DriveTarget:
    info: Drive
    volume: Gio.Volume | None = None
    mount: Gio.Mount | None = None
    eject: Gio.Mount | Gio.Volume | Gio.Drive | None = None
    phone_id: str | None = None


def _mount_info(location, volume, mount=None):
    drive = volume.get_drive() if volume is not None else None
    if drive is None and mount is not None:
        drive = mount.get_drive()
    device = volume.get_identifier('unix-device') if volume is not None else None
    if device is None and drive is not None:
        device = drive.get_identifier('unix-device')
    source = mount if mount is not None else volume
    icon = source.get_icon()
    icon_names = icon.get_names() if isinstance(icon, Gio.ThemedIcon) else ()
    eject = next((value for value in (mount, volume, drive) if value is not None and value.can_eject()), None)
    uri = location.get_uri() if location is not None else None
    scheme = location.get_uri_scheme() if location is not None else None
    icon_name = (icon.to_string() if icon is not None else None) or 'drive-harddisk'
    # GVfs also uses MTP and gphoto2 for media players and cameras. Use the phone icon when GVfs identifies a phone.
    if scheme in PHONE_SCHEMES and any(name.partition('-')[0] in ('phone', 'smartphone') for name in icon_names):
        icon_name = PHONE_ICON
    path = location.get_path() if location is not None else None
    key = uri if mount is not None else f'volume:{volume.get_uuid() or device or uri or hash(volume)}'
    info = Drive(
        key, source.get_name(), uri=uri, path=path if mount is not None else None,
        device=device or '', icon=icon_name,
        mounted=mount is not None, removable=drive is not None and (drive.is_removable() or drive.is_media_removable()),
        optical=any('optical' in name for name in icon_names),
        can_mount=mount is None and volume.can_mount(),
        can_unmount=mount is not None and mount.can_unmount(), can_eject=eject is not None,
    )
    return DriveTarget(info, volume, mount, eject)


class DriveModel:
    """Read monitor objects and the Unix mount table into plain drive records."""

    def __init__(self, monitor=None, phones=None):
        self._monitor = monitor if monitor is not None else Gio.VolumeMonitor.get()
        self._phones = phones if phones is not None else PhoneProxy()

    def connect_changed(self, callback):
        @guarded
        def changed(*_args):
            callback()

        self._phones.start(changed)
        return [self._monitor.connect(signal, changed) for signal in MONITOR_SIGNALS]

    def disconnect(self, handlers):
        self._phones.stop()
        for handler in handlers:
            self._monitor.disconnect(handler)

    def read(self, cancellable, callback):
        def drives_ready(targets):
            self._phones.list(cancellable, lambda phones: callback(self._add_phones(targets, phones)))

        self._read_drives(cancellable, drives_ready)

    def mount_phone(self, target, cancellable, callback):
        self._phones.mount(target.phone_id, cancellable, callback)

    @staticmethod
    def _add_phones(targets, phones):
        mounts = {target.info.uri: target.mount for target in targets if target.mount is not None}
        phone_mounts = set()
        phone_targets = []
        for phone_id, name, reachable, uri, mounted in phones:
            if mounted and uri:
                phone_mounts.add(uri)
            info = Drive(f'phone:{phone_id}', name, uri=uri or None, icon=PHONE_ICON, mounted=mounted,
                         can_mount=reachable and not mounted, can_unmount=mounted and bool(uri),
                         paired_phone=True, reachable=reachable)
            phone_targets.append(DriveTarget(info, mount=mounts.get(uri), phone_id=phone_id))
        return [target for target in targets if target.info.uri not in phone_mounts] + phone_targets

    def _read_drives(self, cancellable, callback):
        @guarded
        def swaps_ready(file, result):
            swaps = []
            try:
                _, contents, _ = file.load_contents_finish(result)
                swaps = parse_swaps(contents)
            except GLib.Error as error:
                if cancellable.is_cancelled():
                    return
                if not error.matches(Gio.io_error_quark(), Gio.IOErrorEnum.NOT_FOUND):
                    log_once(error)
            if cancellable.is_cancelled():
                return
            monitor_targets = self._monitor_snapshot()

            def read_unix():
                try:
                    targets = self._snapshot(monitor_targets)
                except Exception as error:
                    log_once(error)
                    targets = monitor_targets
                GLib.idle_add(snapshot_ready, targets + [DriveTarget(swap) for swap in swaps])

            Thread(target=read_unix, daemon=True).start()

        @guarded
        def snapshot_ready(targets):
            if cancellable.is_cancelled():
                return GLib.SOURCE_REMOVE
            root = next((index for index, target in enumerate(targets) if target.info.path == '/'), None)
            if root is None:
                callback(targets)
                return GLib.SOURCE_REMOVE
            target = targets[root]

            def disk_ready(model, vendor, encrypted):
                info = replace(target.info, caption=disk_caption(target.info.fs_type, model, vendor, encrypted),
                               disk_model=disk_line(model, vendor), encrypted=encrypted)
                targets[root] = replace(target, info=info)
                callback(targets)

            read_root_disk(target.info.device, cancellable, disk_ready)
            return GLib.SOURCE_REMOVE

        Gio.File.new_for_path('/proc/swaps').load_contents_async(cancellable, swaps_ready)

    @staticmethod
    def query_usage(target, cancellable, callback):
        @guarded
        def ready(file, result):
            usage = None
            try:
                info = file.query_filesystem_info_finish(result)
                if info.has_attribute('filesystem::size') and info.has_attribute('filesystem::free'):
                    total = info.get_attribute_uint64('filesystem::size')
                    if total:
                        usage = Usage(min(total, info.get_attribute_uint64('filesystem::free')), total)
            except GLib.Error:
                # Mounts can disappear during a refresh or omit filesystem usage altogether.
                pass
            if not cancellable.is_cancelled():
                callback(usage)

        Gio.File.new_for_uri(target.info.uri).query_filesystem_info_async(
            USAGE_ATTRIBUTES, GLib.PRIORITY_DEFAULT, cancellable, ready)

    def _monitor_snapshot(self):
        targets = []
        for mount in self._monitor.get_mounts():
            if mount.is_shadowed():
                continue
            targets.append(_mount_info(mount.get_root(), mount.get_volume(), mount))
        for volume in self._monitor.get_volumes():
            if volume.get_mount() is None:
                targets.append(_mount_info(volume.get_activation_root(), volume))
        return targets

    def _snapshot(self, monitor_targets):
        # Gio's Unix mount display guesses can stat a mount, which blocks on a stalled disk. Keep them off the GTK thread.
        unix_mounts = mount_entries()
        root = unix_mounts.get('/')
        root_device = mount_device(root) if root is not None else ''
        targets = {}
        for target in monitor_targets:
            entry = unix_mounts.pop(target.info.path, None)
            if entry is not None:
                target = replace(target, info=self._with_unix_info(target.info, entry))
            targets[target.info.id] = target

        for path, entry in unix_mounts.items():
            file = Gio.File.new_for_path(path)
            uri = file.get_uri()
            info = self._with_unix_info(Drive(uri, entry.guess_name(), uri=uri, path=path), entry)
            group = classify(info, root_device)
            # Device-backed mounts can be hidden from VolumeMonitor. Exclude pseudo filesystems
            # and incidental loop mounts unless Gio explicitly presents them as user storage.
            block_device = (info.device.startswith('/dev/') and not info.device.startswith('/dev/loop')
                            and entry.get_root_path() in (None, '/', info.fs_root))
            if (group in (Group.SYSTEM, Group.DISCS, Group.NETWORK)
                    or entry.guess_should_display() or block_device):
                icon = entry.guess_icon()
                targets[uri] = DriveTarget(replace(info, icon=icon.to_string() or info.icon))
        return sorted(targets.values(), key=lambda target: (target.info.path != '/', target.info.name.casefold()))

    @staticmethod
    def _with_unix_info(info, entry):
        fs_type = entry.get_fs_type()
        fs_root = '/'
        if fs_type == 'btrfs':
            mount_root = entry.get_root_path() or '/'
            options = (entry.get_options() or '').split(',')
            subvolume = next((item[7:] for item in options if item.startswith('subvol=')), mount_root)
            if subvolume == mount_root:
                fs_root = mount_root
        return replace(info, device=mount_device(entry), fs_type=fs_type, fs_root=fs_root)
