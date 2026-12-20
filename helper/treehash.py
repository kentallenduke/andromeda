"""The copied file set, shared by the installer, verifier and tree hash."""

import fnmatch
import hashlib
from pathlib import Path
import shutil
import stat


EXCLUDES = [
    '.*', 'docs', 'tools', 'helper', 'packaging', 'connect', 'data/dbus-1', 'data/systemd', '*.zip',
    'data/backgrounds', 'data/gnome-background-properties',  # System wallpaper and picker data.
    'AGENTS.md', 'install.sh', 'meson.build', 'meson.options', 'cursors', 'build',
    'schemas/gschemas.compiled', '__pycache__',
    'wt', 'vm-results',  # Developer worktrees and VM test output kept inside the checkout.
    'gdm-helper-path', 'paths.json', 'build-info.json',  # Meson-generated, not portable extension content.
]


def excluded(relative):
    relative = Path(relative)
    return any(
        fnmatch.fnmatchcase(relative.as_posix(), pattern) if '/' in pattern else
        any(fnmatch.fnmatchcase(part, pattern) for part in relative.parts)
        for pattern in EXCLUDES
    )


def tree_entries(root):
    """Yield (relative path, is_directory), pruning excluded directories.

    Internal symlinks are dereferenced into ordinary files/directories; links
    outside the source and directory cycles cannot become part of an install.
    """
    root = Path(root).resolve(strict=True)

    def walk(directory, ancestors):
        for entry in sorted(directory.iterdir()):
            relative = entry.relative_to(root)
            if excluded(relative):
                continue
            resolved = entry.resolve(strict=True)
            if not resolved.is_relative_to(root):
                raise ValueError(f'{relative}: symlink points outside the tree')
            mode = entry.stat().st_mode
            if stat.S_ISDIR(mode):
                if resolved in ancestors:
                    raise ValueError(f'{relative}: directory symlink cycle')
                yield relative, True
                yield from walk(entry, ancestors | {resolved})
            elif stat.S_ISREG(mode):
                yield relative, False
            else:
                raise ValueError(f'{relative}: not a regular file or directory')

    yield from walk(root, {root})


def tree_files(root):
    return sorted((relative for relative, directory in tree_entries(root) if not directory),
                  key=lambda relative: relative.as_posix())


def copy_tree(source, destination):
    """Copy into an empty directory, normalizing permissions for the greeter."""
    source = Path(source).resolve(strict=True)
    destination = Path(destination).resolve()
    if destination.is_relative_to(source) or source.is_relative_to(destination):
        raise ValueError('Source and destination trees must not overlap')
    destination.mkdir(mode=0o755, parents=True, exist_ok=True)
    if any(destination.iterdir()):
        raise ValueError(f'Copy destination is not empty: {destination}')
    destination.chmod(0o755)
    for relative, directory in tree_entries(source):
        target = destination / relative
        if directory:
            target.mkdir(mode=0o755)
            target.chmod(0o755)
        else:
            shutil.copyfile(source / relative, target)
            target.chmod(0o644 | ((source / relative).stat().st_mode & 0o111))


def tree_hash(root):
    root = Path(root)
    digest = hashlib.sha256()
    for relative in tree_files(root):
        digest.update(relative.as_posix().encode('utf-8'))
        digest.update(b'\0')
        with (root / relative).open('rb') as source:
            for chunk in iter(lambda: source.read(1024 * 1024), b''):
                digest.update(chunk)
        digest.update(b'\0')
    return digest.hexdigest()


if __name__ == '__main__':
    import argparse

    parser = argparse.ArgumentParser(description='Hash the extension files copied by Andromeda.')
    parser.add_argument('directory', type=Path)
    print(tree_hash(parser.parse_args().directory))
