import os

import gi

gi.require_version('GioUnix', '2.0')
from gi.repository import GioUnix


def mount_entries():
    return {entry.get_mount_path(): entry for entry in GioUnix.mount_entries_get()[0]}


def mount_device(entry):
    device = entry.get_device_path() or ''
    if entry.get_fs_type() == 'btrfs':
        device = device.partition('[/')[0]
        if device.startswith('/dev/'):
            device = os.path.realpath(device)
    return device


def btrfs_device(path):
    # Btrfs assigns a different st_dev to each subvolume of the backing device.
    entry, _ = GioUnix.MountEntry.for_(os.path.realpath(path))
    return mount_device(entry) if entry is not None and entry.get_fs_type() == 'btrfs' else ''
