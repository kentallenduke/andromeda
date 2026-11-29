from bisect import bisect_left
from contextlib import ExitStack, contextmanager
import errno
import os
import stat

from .mounts import btrfs_device
from .scan import ScanCancelled, _directory, scan_directory, scan_folder


SYSTEM_FLATPAK = '/var/lib/flatpak'
SPACE_MAP_LIMIT = 50


def storage_categories(mount, home, downloads, cancelled, *, system_flatpak=SYSTEM_FLATPAK):
    """Yield the categories as each size becomes available."""
    filesystem = os.statvfs(mount)
    total = filesystem.f_blocks * filesystem.f_frsize
    free = min(total, filesystem.f_bavail * filesystem.f_frsize)
    device = os.stat(mount).st_dev
    backing_device = btrfs_device(mount)

    def same_filesystem(path, path_device):
        return path_device == device or (bool(backing_device) and btrfs_device(path) == backing_device)

    on_home_drive = same_filesystem(home, os.stat(home).st_dev)
    yield {'category': 'free', 'size': free, 'home_drive': on_home_drive}
    seen = set()

    def size(path):
        if cancelled():
            raise ScanCancelled
        try:
            path_device = os.stat(path).st_dev
            if same_filesystem(path, path_device):
                # A category can start on a sibling subvolume. Keep the walk inside its own st_dev.
                return scan_folder(path, cancelled, expected_device=path_device, seen=seen)[0]
        except OSError:
            pass
        return 0

    trash = os.path.join(home, '.local/share/Trash') if on_home_drive else os.path.join(mount, f'.Trash-{os.getuid()}')
    accounted = size(trash)
    yield {'category': 'trash', 'size': accounted}
    if on_home_drive:
        categories = (
            ('downloads', (downloads,) if downloads and os.path.realpath(downloads) != os.path.realpath(home) else ()),
            ('caches', (os.path.join(home, '.cache'),)),
            ('apps', (os.path.join(home, '.local/share/flatpak'), system_flatpak)),
        )
        for category, paths in categories:
            amount = sum(size(path) for path in paths)
            accounted += amount
            yield {'category': category, 'size': amount}
    yield {'category': 'other', 'size': max(0, total - free - accounted)}


def storage_children(path, cancelled, send):
    """Stream one level and retain only its largest entries."""
    if cancelled():
        raise ScanCancelled
    ranked = []
    count = total = listed_size = 0
    key = lambda child: (-child['size'], child['name'])

    with ExitStack() as stack:
        root = _directory(path.rstrip('/') or path)
        stack.callback(os.close, root)
        device = os.fstat(root).st_dev
        entries = stack.enter_context(os.scandir(root))
        for entry in entries:
            if cancelled():
                raise ScanCancelled
            try:
                info = entry.stat(follow_symlinks=False)
            except OSError:
                continue
            if info.st_dev != device:
                continue

            directory = stat.S_ISDIR(info.st_mode)
            size = info.st_size
            if directory:
                try:
                    child = _directory(entry.name, root)
                    try:
                        size = scan_directory(child, cancelled, expected_device=device)[0]
                    finally:
                        os.close(child)
                except OSError:
                    size = 0

            child = {'name': entry.name, 'size': size, 'directory': directory}
            count += 1
            total += size
            rank = bisect_left(ranked, key(child), key=key)
            if rank < SPACE_MAP_LIMIT:
                ranked.insert(rank, child)
                listed_size += size
                if len(ranked) > SPACE_MAP_LIMIT:
                    listed_size -= ranked.pop()['size']
            send({'child': child, 'rank': rank, 'count': count, 'total': total})

    return {'children': ranked, 'other': {'count': count - len(ranked), 'size': total - listed_size}}


@contextmanager
def _thumbnails_directory(home):
    with ExitStack() as stack:
        directory = None
        try:
            for part in (home, '.cache', 'thumbnails'):
                directory = _directory(part, directory)
                stack.callback(os.close, directory)
        except FileNotFoundError:
            yield None
        else:
            yield directory


def thumbnails_size(home, cancelled):
    with _thumbnails_directory(home) as directory:
        return scan_directory(directory, cancelled)[0] if directory is not None else 0


def _mount_id(directory):
    # A bind mount can have the same st_dev as the thumbnail directory.
    with open(f'/proc/self/fdinfo/{directory}', encoding='ascii') as info:
        return next(line for line in info if line.startswith('mnt_id:')).split()[1]


def clear_thumbnails(home, cancelled):
    def clear(directory, mount_id):
        with os.scandir(directory) as entries:
            for entry in entries:
                if cancelled():
                    raise ScanCancelled
                try:
                    if stat.S_ISDIR(entry.stat(follow_symlinks=False).st_mode):
                        child = _directory(entry.name, directory)
                        try:
                            if _mount_id(child) != mount_id:
                                raise OSError(errno.EBUSY, os.strerror(errno.EBUSY), entry.name)
                            clear(child, mount_id)
                        finally:
                            os.close(child)
                        os.rmdir(entry.name, dir_fd=directory)
                    else:
                        os.unlink(entry.name, dir_fd=directory)
                except FileNotFoundError:
                    continue

    with _thumbnails_directory(home) as directory:
        if directory is not None:
            clear(directory, _mount_id(directory))


def unused_flatpak_refs(installation, name, cancellable):
    unused = []
    for ref in installation.list_unused_refs(None, cancellable):
        installed = installation.get_installed_ref(
            ref.get_kind(), ref.get_name(), ref.get_arch(), ref.get_branch(), cancellable)
        unused.append({'ref': ref.format_ref(), 'installation': name, 'size': installed.get_installed_size()})
    return sorted(unused, key=lambda entry: entry['ref'])


def remove_unused_user_refs(flatpak, refs, cancellable):
    installation = flatpak.Installation.new_user(cancellable)
    current = {ref.format_ref() for ref in installation.list_unused_refs(None, cancellable)}
    approved = current.intersection(refs)
    if approved:
        transaction = flatpak.Transaction.new_for_installation(installation, cancellable)
        transaction.set_disable_prune(True)
        transaction.set_disable_related(True)
        for ref in sorted(approved):
            transaction.add_uninstall(ref)
        transaction.run(cancellable)
