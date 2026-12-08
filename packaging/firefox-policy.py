"""Install the Stash policy while preserving an existing Firefox policy."""

from contextlib import ExitStack, contextmanager, suppress
import json
import os
from pathlib import Path
from secrets import token_hex
import stat
import sys


@contextmanager
def open_directory(path, *, owner=None, create=True):
    # Walk from / so O_NOFOLLOW applies to each component of the path.
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    with ExitStack() as stack:
        directory = None
        for part in path.parts:
            try:
                directory = os.open(part, flags, dir_fd=directory)
            except FileNotFoundError:
                if not create:
                    raise
                with suppress(FileExistsError):
                    os.mkdir(part, 0o755, dir_fd=directory)
                directory = os.open(part, flags, dir_fd=directory)
            stack.callback(os.close, directory)
            if owner is not None:
                info = os.fstat(directory)
                if info.st_uid != owner or info.st_mode & 0o022:
                    raise PermissionError(f'Untrusted system directory: {path}')
        yield directory


def matching_policy_contents(directory, name, policy):
    """Return matching bytes, False for a conflict, or None if missing."""
    try:
        if not stat.S_ISREG(os.lstat(name, dir_fd=directory).st_mode):
            return False
        flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
        with os.fdopen(os.open(name, flags, dir_fd=directory), 'rb') as current:
            if not stat.S_ISREG(os.fstat(current.fileno()).st_mode):
                return False
            contents = current.read()
            return contents if json.loads(contents) == policy else False
    except FileNotFoundError:
        return None
    except (OSError, ValueError, RecursionError):
        return False


def publish(directory, name, contents, *, replace):
    staged = f'.{name}.{token_hex(8)}'
    fd = os.open(staged, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600, dir_fd=directory)
    try:
        with os.fdopen(fd, 'wb') as output:
            output.write(contents)
            output.flush()
            os.fchmod(output.fileno(), 0o644)
            os.fsync(output.fileno())
        if replace:
            os.replace(staged, name, src_dir_fd=directory, dst_dir_fd=directory)
        else:
            try:
                os.link(staged, name, src_dir_fd=directory, dst_dir_fd=directory,
                        follow_symlinks=False)
            except FileExistsError:
                return False
        return True
    finally:
        with suppress(FileNotFoundError):
            os.unlink(staged, dir_fd=directory)


def install(source, target, destdir):
    destination = Path(destdir + target).absolute()
    contents = Path(source).read_bytes()
    os.umask(0o022)
    with ExitStack() as stack:
        try:
            directory = stack.enter_context(open_directory(destination.parent))
        except OSError as error:
            if destdir:
                raise
            print(f'Warning: could not install {target} ({error}); '
                  'Firefox will not install Andromeda Stash automatically.', file=sys.stderr)
            return

        name = destination.name
        if destdir:
            publish(directory, name, contents, replace=True)
            return

        policy = json.loads(contents)
        existing = matching_policy_contents(directory, name, policy)
        if existing is None:
            try:
                if publish(directory, name, contents, replace=False):
                    return contents
            except OSError as error:
                # A read-only or full policy folder must not stop the rest of the install.
                print(f'Warning: could not install {target} ({error}); '
                      'Firefox will not install Andromeda Stash automatically.', file=sys.stderr)
                return
            existing = matching_policy_contents(directory, name, policy)
        if existing:
            return existing
    print(f'Warning: {target} already exists; Firefox will not install Andromeda Stash automatically.',
          file=sys.stderr)


if __name__ == '__main__':
    source, target, *options = sys.argv[1:]
    destdir = os.environ.get('DESTDIR', '')
    if destdir or not options:
        install(source, target, destdir)
