"""Record the files owned by a direct Meson install."""

import argparse
from contextlib import suppress
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import stat


POLICY = '/etc/firefox/policies/policies.json'
STASH_ID_FILE = 'capgaddkbamplhgooopknikmbilgjdgd.json'
MANIFEST = 'install-manifest.json'
FIREFOX = runpy.run_path(str(Path(__file__).with_name('firefox-policy.py')))


def read_regular(directory, name, *, owner=None):
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
    with os.fdopen(os.open(name, flags, dir_fd=directory), 'rb') as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or (owner is not None and
                                              (info.st_uid != owner or info.st_mode & 0o022)):
            raise ValueError(f'Untrusted file: {name}')
        return stream.read()


def installed_paths(build, extras, trees):
    destinations = json.loads((build / 'meson-info/intro-installed.json').read_text())
    files = set()
    for destination in [*destinations.values(), *extras]:
        if not os.path.isabs(destination):
            raise ValueError(f'Invalid Meson install destination: {destination}')
        files.add(os.path.normpath(destination))
    files.update(tree_paths(trees))
    return files


def tree_paths(trees):
    for tree in trees:
        if any(path.is_symlink() for path in (*tree.parents, tree)):
            continue
        for parent, directories, names in os.walk(tree, followlinks=False):
            for name in directories + names:
                path = Path(parent) / name
                if path.is_symlink() or path.is_file():
                    yield str(path)


def remaining_paths(entries):
    for entry in entries:
        if not isinstance(entry, str) or not entry.startswith('/') or '\0' in entry or \
                entry != '/' + os.path.normpath(entry).lstrip('/'):
            continue
        path = Path(entry)
        if not ('andromeda' in entry.lower() or path.name == STASH_ID_FILE):
            continue
        with suppress(OSError, ValueError):
            with FIREFOX['open_directory'](path.parent, create=False) as parent:
                mode = os.stat(path.name, dir_fd=parent, follow_symlinks=False).st_mode
                if stat.S_ISREG(mode) or stat.S_ISLNK(mode):
                    yield entry


def write_manifest(build, directory, extras, trees, firefox_source, *, retired=(), policy=Path(POLICY), owner=0):
    files = installed_paths(build, extras, ())
    retired = set(retired) - files
    with FIREFOX['open_directory'](directory, owner=owner, create=False) as fd:
        previous_hash = None
        previous_files = []
        with suppress(OSError, ValueError, KeyError, TypeError, RecursionError):
            previous = json.loads(read_regular(fd, MANIFEST, owner=owner))
            digest = previous['firefoxPolicySha256']
            if type(previous['version']) is int and previous['version'] == 1 and \
                    isinstance(previous['files'], list) and \
                    (digest is None or (isinstance(digest, str) and re.fullmatch(r'[0-9a-f]{64}', digest))):
                previous_hash = digest
                previous_files = previous['files']

        for entry in remaining_paths(previous_files):
            if entry in retired:
                path = Path(entry)
                with suppress(FileNotFoundError), FIREFOX['open_directory'](path.parent, owner=owner, create=False) as parent:
                    os.unlink(path.name, dir_fd=parent)
            else:
                files.add(entry)
        files.update(entry for entry in tree_paths(trees) if entry not in retired)

        policy_hash = None
        if firefox_source:
            contents = FIREFOX['install'](firefox_source, str(policy), '')
            if contents is not None:
                policy_hash = hashlib.sha256(contents).hexdigest()
        if policy_hash is None and previous_hash:
            with suppress(OSError, ValueError):
                with FIREFOX['open_directory'](policy.parent, create=False) as policy_fd:
                    if hashlib.sha256(read_regular(policy_fd, policy.name)).hexdigest() == previous_hash:
                        policy_hash = previous_hash
        if policy_hash:
            files.add(POLICY)
        manifest = {'version': 1, 'files': sorted(files), 'firefoxPolicySha256': policy_hash}
        FIREFOX['publish'](fd, MANIFEST, (json.dumps(manifest) + '\n').encode(), replace=True)


def main():
    if os.environ.get('DESTDIR'):
        return
    if os.geteuid() != 0:
        raise PermissionError('A direct Andromeda install requires root')
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory', type=Path)
    parser.add_argument('--tree', type=Path, action='append', default=[])
    parser.add_argument('--retired', action='append', default=[])
    parser.add_argument('--firefox-source')
    parser.add_argument('extras', nargs='*')
    args = parser.parse_intermixed_args()
    write_manifest(Path(os.environ['MESON_BUILD_ROOT']), args.directory, args.extras,
                   args.tree, args.firefox_source, retired=args.retired)


if __name__ == '__main__':
    main()
