"""Install the generated cursor theme, keeping its relative alias symlinks."""

import os
from pathlib import Path
import shutil
import stat
import sys


def refuse_symlink(path):
    try:
        mode = path.lstat().st_mode
    except FileNotFoundError:
        return
    if stat.S_ISLNK(mode):
        sys.exit(f'Cannot install cursor theme: destination is a symlink: {path}')


def alias_target(path, source):
    link = os.readlink(path)
    relative = Path(link)
    if relative.is_absolute() or '..' in relative.parts:
        sys.exit(f'Invalid cursor alias {path}: {link!r} must be relative and contain no .. component')
    try:
        resolved = (path.parent / relative).resolve(strict=True)
    except (OSError, RuntimeError) as error:
        sys.exit(f'Cannot resolve cursor alias {path}: {error}')
    if source not in resolved.parents:
        sys.exit(f'Invalid cursor alias {path}: {link!r} must resolve inside {source}')
    return link


source, theme = map(Path, sys.argv[1:])
source = source.resolve(strict=True)
destination = Path(os.environ.get('DESTDIR', '') + str(theme))

# Check every destination and alias before changing the installed tree.
refuse_symlink(destination)
entries = []
for path in sorted(source.rglob('*')):
    target = destination / path.relative_to(source)
    link = alias_target(path, source) if path.is_symlink() else None
    if link is None:
        refuse_symlink(target)
    entries.append((path, target, link))

os.umask(0o022)
destination.mkdir(parents=True, exist_ok=True)
destination.chmod(0o755)
for path, target, link in entries:
    if link is None and path.is_dir():
        target.mkdir(exist_ok=True)
        target.chmod(0o755)
    else:
        target.unlink(missing_ok=True)
        if link is None:
            shutil.copyfile(path, target)
            target.chmod(0o644)
        else:
            target.symlink_to(link)
