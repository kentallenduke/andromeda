"""Install the GNOME Shell allocator drop-in for Meson or a checkout."""

import errno
import os
from pathlib import Path
import runpy
import stat
import sys


HERE = Path(__file__).resolve().parent
UNIT_DIR = Path('/usr/lib/systemd/user')
SHELL_UNIT = 'org.gnome.Shell@.service'
DROP_IN = Path(f'{SHELL_UNIT}.d/50-andromeda-malloc.conf')


def install(root, contents, *, remove=False):
    # Share the policy installer's atomic, symlink-safe file publication.
    files = runpy.run_path(str(HERE / 'firefox-policy.py'))
    name = DROP_IN.name
    marker = contents.splitlines(keepends=True)[0]
    try:
        with files['open_directory'](root / DROP_IN.parent, create=not remove) as directory:
            try:
                flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
                with os.fdopen(os.open(name, flags, dir_fd=directory), 'rb') as current:
                    if not stat.S_ISREG(os.fstat(current.fileno()).st_mode) or current.readline(len(marker)) != marker:
                        return
                    if not remove and current.read(len(contents)) == contents[len(marker):]:
                        return
                exists = True
            except FileNotFoundError:
                exists = False
            except OSError as error:
                if error.errno in (errno.EISDIR, errno.ELOOP):
                    return
                raise
            if not remove:
                files['publish'](directory, name, contents, replace=exists)
                return
            if not exists:
                return
            os.unlink(name, dir_fd=directory)
        with files['open_directory'](root, create=False) as parent:
            try:
                os.rmdir(DROP_IN.parent, dir_fd=parent)
            except OSError as error:
                if error.errno not in (errno.ENOENT, errno.ENOTEMPTY, errno.EEXIST):
                    raise
    except FileNotFoundError:
        if not remove:
            raise


def main(user):
    stage = '' if user else os.environ.get('DESTDIR', '')
    try:
        if not stage and not (UNIT_DIR / SHELL_UNIT).is_file():
            return
        if user:
            config = Path(os.environ.get('XDG_CONFIG_HOME') or Path.home() / '.config').resolve()
            root = config / 'systemd/user'
        else:
            root = Path(stage + str(UNIT_DIR))
        remove = user and (UNIT_DIR / DROP_IN).is_file()
        contents = (HERE.parent / 'data/systemd/user' / DROP_IN).read_bytes()
        install(root, contents, remove=remove)
    except (OSError, RuntimeError) as error:
        print(f'Could not update the Andromeda GNOME Shell allocator drop-in: {error}', file=sys.stderr)


if __name__ == '__main__':
    main(user=sys.argv[1:] == ['--user'])
