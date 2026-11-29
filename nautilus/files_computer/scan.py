import os
import stat


class ScanCancelled(Exception):
    pass


def _directory(path, parent_fd=None):
    return os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent_fd)


def scan_folder(path, cancelled=lambda: False, device_of=lambda info: info.st_dev, *,
                expected_device=None, seen=None):
    """Return apparent bytes and the count of distinct regular-file inodes."""
    if cancelled():
        raise ScanCancelled
    # A trailing slash would bypass O_NOFOLLOW on the final component.
    path = os.fsdecode(path)
    root = _directory(path.rstrip('/') or path)
    try:
        return scan_directory(root, cancelled, device_of, expected_device=expected_device, seen=seen)
    finally:
        os.close(root)


def scan_directory(root, cancelled=lambda: False, device_of=lambda info: info.st_dev, *,
                   expected_device=None, seen=None):
    """Walk an open directory without taking ownership of its descriptor."""
    root_info = os.fstat(root)
    root_device = device_of(root_info)
    if expected_device is not None and root_device != expected_device:
        return 0, 0
    if seen is None:
        seen = set()
    identity = root_info.st_dev, root_info.st_ino
    if identity in seen:
        return 0, 0

    root = os.dup(root)
    stack = []
    try:
        stack.append((root, os.scandir(root)))
    except BaseException:
        os.close(root)
        raise

    seen.add(identity)
    size = files = 0
    try:
        while stack:
            if cancelled():
                raise ScanCancelled
            fd, entries = stack[-1]
            try:
                entry = next(entries)
            except (StopIteration, OSError):
                entries.close()
                os.close(fd)
                stack.pop()
                continue

            try:
                info = entry.stat(follow_symlinks=False)
                if device_of(info) != root_device:
                    continue
                identity = info.st_dev, info.st_ino
                if identity in seen:
                    continue
                if stat.S_ISREG(info.st_mode):
                    seen.add(identity)
                    size += info.st_size
                    files += 1
                elif stat.S_ISDIR(info.st_mode):
                    child = _directory(entry.name, fd)
                    try:
                        info = os.fstat(child)
                        identity = info.st_dev, info.st_ino
                        if identity not in seen and device_of(info) == root_device:
                            stack.append((child, os.scandir(child)))
                            seen.add(identity)
                            child = None
                    finally:
                        if child is not None:
                            os.close(child)
            except OSError:
                continue
    finally:
        for fd, entries in reversed(stack):
            entries.close()
            os.close(fd)
    return size, files
