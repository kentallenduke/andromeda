"""Finalize the package-owned install trees, including DESTDIR."""

import errno
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys


def installed_files(extension, sound_theme):
    build = Path(os.environ['MESON_BUILD_ROOT'])
    source = Path(os.environ['MESON_SOURCE_ROOT'])
    destinations = json.loads((build / 'meson-info/intro-installed.json').read_text())
    if not isinstance(destinations, dict) or not destinations:
        raise ValueError('Missing Meson install destinations')
    expected = {Path(path) for path in destinations.values()}
    # Meson's source-keyed list records only the helper's copy of paths.json.
    if str(build / 'paths.json') in destinations:
        expected.add(extension / 'paths.json')

    manifest = subprocess.check_output(
        [sys.executable, '-I', source / 'packaging/extension-files.py', source],
        text=True, stderr=subprocess.DEVNULL)
    if not manifest.strip():
        raise ValueError('Empty extension manifest')
    directories = set()
    for entry in manifest.splitlines():
        mode, relative, kind = entry.split('\t')
        paths = directories if mode == 'directory' else expected
        paths.add(extension / relative)
        if kind == 'sound':
            paths.add(sound_theme.parents[1] / relative)
    return expected, directories


def prune(tree, destdir, expected, directories, ancestors):
    root = Path(destdir + str(tree))
    if any(path.is_symlink() for path in (*reversed(root.parents), root)) or not root.is_dir():
        return
    for parent, children, files, fd in os.fwalk(root, topdown=False, follow_symlinks=False):
        parent = Path(parent)
        for name in files + children:
            path = parent / name
            destination = tree / path.relative_to(root)
            mode = os.lstat(name, dir_fd=fd).st_mode
            if stat.S_ISREG(mode) or stat.S_ISLNK(mode):
                if destination not in expected and (not stat.S_ISLNK(mode) or destination not in ancestors):
                    os.unlink(name, dir_fd=fd)
                    print(f'Removed stale {path}')
            elif stat.S_ISDIR(mode) and destination not in directories:
                try:
                    os.rmdir(name, dir_fd=fd)
                except OSError as error:
                    if error.errno not in (errno.ENOTEMPTY, errno.EEXIST):
                        raise


def remove_retired_wallpaper_template(datadir, destdir):
    template = Path(destdir + str(datadir / 'andromeda/andromeda-prism-ember.xml'))
    if any(path.is_symlink() for path in reversed(template.parents)):
        return
    if template.is_symlink() or template.is_file():
        template.unlink(missing_ok=True)
        print(f'Removed stale {template}')


def remove_stale_local_sound_theme(sound_theme):
    prefix = Path('/usr/local')
    if sound_theme.is_relative_to(prefix) or not (sound_theme / 'index.theme').is_file():
        return
    theme = prefix / 'share/sounds/andromeda-os'
    if any(path.is_symlink() for path in (*reversed(theme.parents), theme)) or not theme.is_dir():
        return
    marker = theme / '.andromeda-managed'
    if marker.is_symlink() or not marker.is_file():
        return
    try:
        for _, dirs, files, fd in os.fwalk(theme, follow_symlinks=False):
            if any(stat.S_ISLNK(os.lstat(name, dir_fd=fd).st_mode) for name in dirs + files):
                return
        shutil.rmtree(theme)
    except OSError as error:
        print(f'Warning: could not remove stale {theme}: {error}', file=sys.stderr)
    else:
        print(f'Removed stale {theme}')


compiler = sys.argv[1]
extension, sound_theme, wallpaper_xml = map(Path, sys.argv[2:])
destdir = os.environ.get('DESTDIR', '')
installed = Path(destdir + str(extension))
try:
    expected, directories = installed_files(extension, sound_theme)
    required = {extension / 'metadata.json', extension / 'extension.js',
                extension / 'build-info.json', sound_theme / 'index.theme'}
    if not required <= expected:
        raise ValueError('Missing required install destinations')
except (KeyError, OSError, TypeError, ValueError, subprocess.CalledProcessError):
    print('Warning: could not list installed files; stale files kept', file=sys.stderr)
else:
    expected.update({extension / 'schemas/gschemas.compiled',
                     extension / '.andromeda-admin-copy', sound_theme / '.andromeda-managed', wallpaper_xml})
    ancestors = {parent for path in expected | directories for parent in path.parents}
    for tree in (extension, sound_theme, wallpaper_xml.parent):
        prune(tree, destdir, expected, directories, ancestors)
    remove_retired_wallpaper_template(wallpaper_xml.parents[2], destdir)

destination = installed / 'schemas'
subprocess.run([compiler, '--strict', str(destination)], check=True)
(destination / 'gschemas.compiled').chmod(0o644)
# A direct Meson install may replace an earlier helper-created copy.
(installed / '.andromeda-admin-copy').unlink(missing_ok=True)
(Path(destdir + str(sound_theme)) / '.andromeda-managed').unlink(missing_ok=True)
if not destdir:
    remove_stale_local_sound_theme(sound_theme)
