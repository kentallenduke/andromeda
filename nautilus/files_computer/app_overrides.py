"""Per-user desktop entry and icon customizations for the Files Apps page."""

from contextlib import ExitStack, contextmanager
import fcntl
import hashlib
import os
from pathlib import Path
import re
import stat
import sys
from uuid import uuid4

import gi

gi.require_version('Gdk', '4.0')
gi.require_version('GdkPixbuf', '2.0')
from gi.repository import Gdk, GdkPixbuf, GLib

ENTRY = 'Desktop Entry'
CUSTOM = 'X-Andromeda-Custom'
SOURCE = 'X-Andromeda-Source'
_PREFIX = 'X-Andromeda-'
_FULL_NAME = 'X-GNOME-FullName'
_FLAGS = GLib.KeyFileFlags.KEEP_COMMENTS | GLib.KeyFileFlags.KEEP_TRANSLATIONS
MAX_ICON_BYTES = 10 * 1024 * 1024
ICON_FORMATS = {'png': 'png', 'svg': 'svg', 'jpg': 'jpeg', 'jpeg': 'jpeg', 'webp': 'webp'}


def validate_name(name):
    name = name.strip()
    if not name or len(name) > 64:
        raise ValueError('Enter a name between 1 and 64 characters')
    return name


def validate_icon(file, cancellable=None):
    """Read a bounded image and decode it. Call from a worker thread."""
    extension = Path(file.get_basename()).suffix.lower().removeprefix('.')
    if extension not in ICON_FORMATS:
        raise ValueError('Choose a PNG, SVG, JPEG or WebP image')
    contents = bytearray()
    stream = file.read(cancellable)
    try:
        while chunk := stream.read_bytes(min(65536, MAX_ICON_BYTES + 1 - len(contents)), cancellable).get_data():
            contents.extend(chunk)
            if len(contents) > MAX_ICON_BYTES:
                raise ValueError('Choose an image that is 10 MB or smaller')
    finally:
        stream.close(None)
    image = bytes(contents)
    kind = ICON_FORMATS[extension]
    if kind in ('png', 'jpeg'):
        signature = b'\x89PNG\r\n\x1a\n' if kind == 'png' else b'\xff\xd8\xff'
        if not image.startswith(signature):
            raise ValueError('Image contents do not match the file extension')
        Gdk.Texture.new_from_bytes(GLib.Bytes.new(image))
    else:
        loader = GdkPixbuf.PixbufLoader.new_with_type(kind)
        try:
            loader.write(image)
        finally:
            loader.close()
        if loader.get_pixbuf() is None:
            raise ValueError('Could not load the image')
    return image, extension


def _check_id(app_id):
    if (not app_id or not app_id.endswith('.desktop') or app_id == '.desktop'
            or '/' in app_id or any(char in app_id for char in '\0\r\n')):
        raise ValueError('This app has no editable desktop entry')


def icon_filename(app_id, contents, extension):
    _check_id(app_id)
    if extension not in ICON_FORMATS:
        raise ValueError('Choose a PNG, SVG, JPEG or WebP image')
    return f"{app_id.removesuffix('.desktop')}-{hashlib.sha256(contents).hexdigest()[:12]}.{extension}"


def _load(contents):
    entry = GLib.KeyFile()
    entry.load_from_bytes(GLib.Bytes.new(contents), _FLAGS)
    return entry


def _contents(entry):
    return entry.to_data()[0].encode('utf-8')


def _keys(entry, key):
    keys, _length = entry.get_keys(ENTRY)
    return [candidate for candidate in keys if candidate == key or candidate.startswith(f'{key}[')]


def _move_keys(entry, key, replacement=None):
    for candidate in _keys(entry, key):
        if replacement is not None:
            entry.set_value(ENTRY, replacement + candidate[len(key):], entry.get_value(ENTRY, candidate))
        entry.remove_key(ENTRY, candidate)


def _custom_field(field):
    return f'{_PREFIX}Custom-{field}'


def _original(field):
    return f'{_PREFIX}Original-{field}'


def _customized(entry, field):
    flag = _custom_field(field)
    return flag in _keys(entry, flag) and entry.get_boolean(ENTRY, flag)


def _managed(entry):
    return CUSTOM in _keys(entry, CUSTOM) and entry.get_boolean(ENTRY, CUSTOM)


def _restore_field(entry, field):
    if not _customized(entry, field):
        return
    for key in (field, _FULL_NAME) if field == 'Name' else (field,):
        _move_keys(entry, key)
        _move_keys(entry, _original(key), key)
    entry.remove_key(ENTRY, _custom_field(field))


def _set_field(entry, field, value):
    if not _customized(entry, field):
        for key in (field, _FULL_NAME) if field == 'Name' else (field,):
            _move_keys(entry, key, _original(key))
        entry.set_boolean(ENTRY, _custom_field(field), True)
    entry.set_string(ENTRY, field, value)


def _original_names(entry):
    prefix = _original('Name') if _customized(entry, 'Name') else 'Name'
    full = _original(_FULL_NAME) if prefix != 'Name' else _FULL_NAME
    names = {entry.get_string(ENTRY, prefix), entry.get_locale_string(ENTRY, prefix, None)}
    try:
        names.add(entry.get_locale_string(ENTRY, full, None))
    except GLib.Error as error:
        if not error.matches(GLib.key_file_error_quark(), GLib.KeyFileError.KEY_NOT_FOUND):
            raise
    return names


def build_override(source, source_path, *, name=None, icon=None):
    """Copy a source key file with only the requested fields customized."""
    entry = _load(_contents(source))
    entry.set_boolean(ENTRY, CUSTOM, True)
    entry.set_string(ENTRY, SOURCE, os.fspath(source_path))
    if name is not None:
        _set_field(entry, 'Name', validate_name(name))
    if icon is not None:
        _set_field(entry, 'Icon', os.fspath(icon))
    return entry


def edit_entry(original, *, name=None, icon=None):
    """Edit a copy, backing up the original fields so they can be restored."""
    entry = _load(_contents(original))
    if name is not None:
        name = validate_name(name)
        if name in _original_names(entry):
            _restore_field(entry, 'Name')
        else:
            _set_field(entry, 'Name', name)
    if icon is not None:
        _set_field(entry, 'Icon', os.fspath(icon))
    return entry


def reset_entry(original):
    """Return the restored user entry, or None to remove a generated override."""
    if _managed(original):
        return None
    entry = _load(_contents(original))
    _restore_field(entry, 'Name')
    _restore_field(entry, 'Icon')
    return entry


def resync_entry(override, source, source_mtime, override_mtime):
    if source_mtime <= override_mtime:
        return override
    fields = {field.lower(): override.get_string(ENTRY, field)
              for field in ('Name', 'Icon') if _customized(override, field)}
    return build_override(source, override.get_string(ENTRY, SOURCE), **fields)


def is_customized(info):
    return any(info.get_boolean(key) for key in (CUSTOM, _custom_field('Name'), _custom_field('Icon')))


def source_filename(info):
    return (info.get_string(SOURCE) if info.get_boolean(CUSTOM) else None) or info.get_filename()


@contextmanager
def _directory(path, *, parent=None, create=False):
    if create:
        try:
            os.mkdir(path, dir_fd=parent)
        except FileExistsError:
            pass
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
    try:
        yield fd
    finally:
        os.close(fd)


def _read_entry(directory, name):
    try:
        fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
    except FileNotFoundError:
        return None, None
    with os.fdopen(fd, 'rb') as file:
        info = os.fstat(file.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid():
            raise ValueError('This desktop entry is not a regular file owned by you')
        return _load(file.read()), info.st_mtime_ns


def _read_source(path, newer_than=None):
    # Flatpak exports are symlinks. Follow them for reads and check the opened file.
    fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as file:
        info = os.fstat(file.fileno())
        if not stat.S_ISREG(info.st_mode):
            raise ValueError('The original desktop entry is not a regular file')
        if newer_than is None or info.st_mtime_ns > newer_than:
            return _load(file.read()), info.st_mtime_ns
    return None, None


def _atomic_write(directory, name, contents, mtime=None):
    temporary = f'.andromeda-{uuid4().hex}'
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600, dir_fd=directory)
    try:
        with os.fdopen(fd, 'wb') as file:
            file.write(contents)
            file.flush()
            os.fchmod(file.fileno(), 0o644)
            if mtime is not None and mtime > os.fstat(file.fileno()).st_mtime_ns:
                os.utime(file.fileno(), ns=(mtime, mtime))
        os.replace(temporary, name, src_dir_fd=directory, dst_dir_fd=directory)
    finally:
        _unlink(directory, temporary)


def _unlink(directory, name):
    try:
        os.unlink(name, dir_fd=directory)
    except FileNotFoundError:
        pass


class AppOverrides:
    def __init__(self, data_dir=None):
        self.data_dir = Path(os.path.abspath(data_dir if data_dir is not None else GLib.get_user_data_dir()))
        self.applications = self.data_dir / 'applications'
        self.icons = self.data_dir / 'andromeda' / 'app-icons'

    @contextmanager
    def _entry(self, app_id, filename, *, create=False):
        _check_id(app_id)
        with (_directory(self.data_dir, create=create) as root,
              _directory('applications', parent=root, create=create) as applications):
            # Multiple tabs or Files processes may be editing different fields of the same entry.
            fcntl.flock(applications, fcntl.LOCK_EX)
            entry, mtime = _read_entry(applications, app_id)
            source = Path(filename)
            if entry is None and source.is_relative_to(self.applications):
                relative = source.relative_to(self.applications)
                if '..' not in relative.parts and '-'.join(relative.parts) == app_id:
                    with ExitStack() as folders:
                        parent = applications
                        for part in relative.parts[:-1]:
                            parent = folders.enter_context(_directory(part, parent=parent))
                        entry, mtime = _read_entry(parent, relative.name)
                        if entry is not None:
                            yield root, parent, relative.name, entry, mtime
                            return
            yield root, applications, app_id, entry, mtime

    @contextmanager
    def _icons(self, root, *, create=False):
        with (_directory('andromeda', parent=root, create=create) as andromeda,
              _directory('app-icons', parent=andromeda, create=create) as icons):
            yield icons

    def _old_icon(self, app_id, entry):
        if entry is None or not _customized(entry, 'Icon'):
            return None
        path = Path(entry.get_string(ENTRY, 'Icon'))
        stem = re.escape(app_id.removesuffix('.desktop'))
        if (path.parent == self.icons
                and re.fullmatch(rf'{stem}-[0-9a-f]{{12}}\.(?:{"|".join(ICON_FORMATS)})', path.name)):
            return path.name
        return None

    def _remove_icon(self, root, icon):
        if icon is not None:
            try:
                with self._icons(root) as directory:
                    _unlink(directory, icon)
            except FileNotFoundError:
                pass

    def change(self, app_id, filename, *, name=None, image=None):
        with self._entry(app_id, filename, create=True) as (root, directory, target, current, mtime):
            managed = current is None or _managed(current)
            target_path = self.applications / app_id
            if current is None:
                source = Path(filename)
                if not source.is_absolute() or source.is_relative_to(self.applications):
                    raise ValueError('Could not find the original desktop entry')
                source_entry, source_mtime = _read_source(source)
                original = build_override(source_entry, source)
            else:
                original, source_mtime = self._rebase(current, mtime, target_path)
            icon = icon_filename(app_id, *image) if image is not None else None
            updated = edit_entry(original, name=name, icon=self.icons / icon if icon is not None else None)
            if managed and not any(_customized(updated, field) for field in ('Name', 'Icon')):
                if current is not None:
                    _unlink(directory, target)
            elif icon is not None:
                previous = self._old_icon(app_id, current)
                with self._icons(root, create=True) as icons:
                    _atomic_write(icons, icon, image[0])
                    try:
                        _atomic_write(directory, target, _contents(updated), source_mtime)
                    except OSError:
                        if icon != previous:
                            _unlink(icons, icon)
                        raise
                    if previous is not None and previous != icon:
                        _unlink(icons, previous)
            elif current is None or _contents(updated) != _contents(current):
                _atomic_write(directory, target, _contents(updated), source_mtime)

    def reset(self, app_id, filename):
        with self._entry(app_id, filename) as (root, directory, target, current, _mtime):
            if current is not None:
                self._reset(root, directory, target, app_id, current)

    def _reset(self, root, directory, target, app_id, current):
        icon = self._old_icon(app_id, current)
        restored = reset_entry(current)
        if restored is None:
            _unlink(directory, target)
        elif _contents(restored) != _contents(current):
            _atomic_write(directory, target, _contents(restored))
        self._remove_icon(root, icon)

    def reset_all(self):
        """Restore the user's desktop entries and remove generated overrides."""
        errors = []
        with ExitStack() as folders:
            try:
                root = folders.enter_context(_directory(self.data_dir))
                applications = folders.enter_context(_directory('applications', parent=root))
            except (FileNotFoundError, NotADirectoryError):
                return
            fcntl.flock(applications, fcntl.LOCK_EX)
            self._reset_directory(root, applications, (), errors)
        if errors:
            raise ValueError('\n'.join(errors))

    def _reset_directory(self, root, directory, parts, errors):
        with os.scandir(directory) as children:
            entries = list(children)
        for child in entries:
            relative = (*parts, child.name)
            try:
                info = child.stat(follow_symlinks=False)
                if stat.S_ISDIR(info.st_mode):
                    with _directory(child.name, parent=directory) as nested:
                        self._reset_directory(root, nested, relative, errors)
                elif (stat.S_ISREG(info.st_mode) and info.st_uid == os.geteuid()
                      and child.name.endswith('.desktop')):
                    try:
                        entry, _mtime = _read_entry(directory, child.name)
                        ours = entry is not None and entry.has_group(ENTRY) and (
                            _managed(entry) or any(_customized(entry, field) for field in ('Name', 'Icon')))
                    except GLib.Error:
                        # Not an entry we could have written. Someone else's broken file is not our failure.
                        continue
                    if ours:
                        self._reset(root, directory, child.name, '-'.join(relative), entry)
            except FileNotFoundError:
                continue
            except (OSError, ValueError, GLib.Error) as error:
                errors.append(f'{"/".join(relative)}: {error}')

    def resync(self, app_id, filename):
        """Rebase a generated entry if its source changed. Return the rewritten path."""
        with self._entry(app_id, filename) as (_root, directory, target, current, mtime):
            if current is None:
                return None
            updated, source_mtime = self._rebase(current, mtime, Path(filename))
            if updated is current:
                return None
            _atomic_write(directory, target, _contents(updated), source_mtime)
            return os.fspath(filename)

    @staticmethod
    def _rebase(current, mtime, target):
        if _managed(current):
            path = Path(current.get_string(ENTRY, SOURCE))
            if path.is_absolute() and path != target:
                try:
                    source, source_mtime = _read_source(path, mtime)
                except FileNotFoundError:
                    pass
                else:
                    if source is not None:
                        return resync_entry(current, source, source_mtime, mtime), source_mtime
        return current, None


def _main():
    if sys.argv[1:] != ['--reset-all']:
        print('Usage: app_overrides.py --reset-all', file=sys.stderr)
        return 1
    try:
        AppOverrides().reset_all()
    except (OSError, ValueError, GLib.Error) as error:
        print(error, file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(_main())
