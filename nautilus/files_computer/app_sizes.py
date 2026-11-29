import os
import re

from .scan import ScanCancelled, scan_folder

FLATPAK = 'flatpak'
PACKAGE = 'package'
_FLATPAK_ID = re.compile(r'[\w-]+(?:\.[\w-]+)+', re.ASCII)
_RPM_SIZE = re.compile(r'[^\t]+\t([0-9]+)')


def parse_rpm_sizes(paths, stdout, stderr):
    # RPM prints query results and unowned-file notices to stdout in argument order.
    # A missing file is reported by path on stderr and takes no slot on stdout.
    errors = stderr.splitlines()
    paths = [path for path in paths if not any(line.startswith(f'error: file {path}: ')
                                              for line in errors)]
    unowned = {f'file {path} is not owned by any package': index for index, path in enumerate(paths)}
    sizes = {}
    start = 0
    block = []

    def add_block(end):
        group = paths[start:end]
        if len(group) == len(block):
            sizes.update(zip(group, block))
        elif len(group) == 1 and block:
            sizes[group[0]] = sum(block)
        # With multiple owners and no path in the format string, a block spanning
        # several paths is ambiguous. Leave it unknown instead of shifting sizes.

    for line in stdout.splitlines():
        if line in unowned:
            end = unowned[line]
            add_block(end)
            start = end + 1
            block.clear()
        elif match := _RPM_SIZE.fullmatch(line):
            block.append(int(match[1]))
    add_block(len(paths))
    return sizes


def _rpm_sizes(paths, cancellable):
    from gi.repository import Gio, GLib

    flags = Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE
    launcher = Gio.SubprocessLauncher.new(flags)
    launcher.setenv('LC_ALL', 'C', True)
    process = None
    try:
        process = launcher.spawnv(['rpm', '-qf', '--qf', r'%{NAME}\t%{SIZE}\n', *paths])
        _ok, stdout, stderr = process.communicate(None, cancellable)
    except GLib.Error:
        if cancellable.is_cancelled():
            if process is not None:
                process.force_exit()
            raise ScanCancelled from None
        return {}
    return parse_rpm_sizes(paths, os.fsdecode(stdout.get_data()), os.fsdecode(stderr.get_data()))


def flatpak_installed_sizes(installation, app_kind, default_arch, cancellable):
    sizes = {}
    for ref in installation.list_installed_refs_by_kind(app_kind, cancellable):
        if cancellable.is_cancelled():
            raise ScanCancelled
        name = ref.get_name()
        rank = (ref.get_is_current(), ref.get_arch() == default_arch)
        if name not in sizes or rank > sizes[name][0]:
            sizes[name] = rank, ref.get_installed_size()
    return {name: size for name, (_rank, size) in sizes.items()}


class _FlatpakSizes:
    def __init__(self, home, cancellable):
        self._home = home
        self._cancel = cancellable
        self._installed = {}
        self._data = {}

    def _installation(self, scope):
        import gi
        from gi.repository import GLib

        try:
            gi.require_version('Flatpak', '1.0')
            from gi.repository import Flatpak

            create = Flatpak.Installation.new_user if scope == 'user' else Flatpak.Installation.new_system
            return flatpak_installed_sizes(create(self._cancel), Flatpak.RefKind.APP,
                                           Flatpak.get_default_arch(), self._cancel)
        except (GLib.Error, ImportError, ValueError):
            if self._cancel.is_cancelled():
                raise ScanCancelled from None
            return {}

    def size(self, flatpak_id, scope):
        if not _FLATPAK_ID.fullmatch(flatpak_id):
            return None
        for candidate in ((scope,) if scope in ('user', 'system') else ('user', 'system')):
            if candidate not in self._installed:
                self._installed[candidate] = self._installation(candidate)
            installed = self._installed[candidate].get(flatpak_id)
            if installed is not None:
                if flatpak_id not in self._data:
                    data = os.path.join(self._home, '.var', 'app', flatpak_id)
                    try:
                        self._data[flatpak_id] = scan_folder(data, self._cancel.is_cancelled)[0]
                    except OSError:
                        self._data[flatpak_id] = 0
                return installed + self._data[flatpak_id]
        return None


def app_sizes(apps, home, cancellable):
    paths = dict.fromkeys(app['desktop_path'] for app in apps if app['desktop_path'] and not app.get('flatpak_id'))
    rpm = _rpm_sizes(paths, cancellable) if paths else {}
    flatpak = _FlatpakSizes(home, cancellable)
    # Deliver the batched results before the per-app Flatpak data walks.
    for app in sorted(apps, key=lambda app: bool(app.get('flatpak_id'))):
        if cancellable.is_cancelled():
            raise ScanCancelled
        if flatpak_id := app.get('flatpak_id'):
            size, source = flatpak.size(flatpak_id, app.get('scope')), FLATPAK
        else:
            size = rpm.get(app['desktop_path'])
            source = PACKAGE if size is not None else None
        yield {'id': app['id'], 'size': size, 'source': source}
