from dataclasses import dataclass
from pathlib import Path

from gi.repository import Gio, GLib

from .callbacks import guarded

PINNED_KEY = 'files-pinned-folders'
SEEDED_KEY = 'files-pinned-folders-seeded'
XDG_FOLDERS = (
    GLib.UserDirectory.DIRECTORY_DOCUMENTS, GLib.UserDirectory.DIRECTORY_DOWNLOAD,
    GLib.UserDirectory.DIRECTORY_PICTURES, GLib.UserDirectory.DIRECTORY_MUSIC,
    GLib.UserDirectory.DIRECTORY_VIDEOS,
)
PIN_ATTRIBUTES = 'standard::type,standard::display-name,standard::icon'


@dataclass(frozen=True)
class Pin:
    uri: str
    name: str
    icon: str


def get_pins(settings):
    return settings.get(PINNED_KEY, [])


def set_pins(settings, uris):
    if not settings.set(PINNED_KEY, uris):
        return False
    if not settings.get(SEEDED_KEY, False):
        settings.set(SEEDED_KEY, True)
    return True


def change_pin(settings, uri, pinned):
    uris = get_pins(settings)
    if pinned and uri not in uris:
        return set_pins(settings, [*uris, uri])
    if not pinned and uri in uris:
        return set_pins(settings, [value for value in uris if value != uri])
    return False


def reorder_pin(settings, source, target):
    uris = get_pins(settings)
    if source == target or source not in uris or target not in uris:
        return False
    index = uris.index(target)
    uris.remove(source)
    uris.insert(index, source)
    return set_pins(settings, uris)


def load_pins(settings, cancellable, callback):
    """Validate both saved pins and first-use candidates with asynchronous Gio queries."""
    saved = get_pins(settings)
    seed = not settings.get(SEEDED_KEY, False)
    home = Gio.File.new_for_path(GLib.get_home_dir()).get_uri()
    candidates = saved
    if seed and not saved:
        paths = (GLib.get_user_special_dir(directory) for directory in XDG_FOLDERS)
        candidates = [home, *(Gio.File.new_for_path(path).get_uri() for path in paths
                              if path and Path(path).is_absolute())]
    candidates = [uri for uri in dict.fromkeys(candidates) if GLib.uri_parse_scheme(uri)]
    pending = set(candidates)
    found = {}

    def finish():
        uris = get_pins(settings)
        if seed and not settings.get(SEEDED_KEY, False):
            if not uris:
                uris = [uri for uri in candidates if uri in found]
                if uris:
                    set_pins(settings, uris)
                else:
                    settings.set(SEEDED_KEY, True)
            else:
                settings.set(SEEDED_KEY, True)
        callback(tuple(found[uri] for uri in dict.fromkeys(uris) if uri in found))

    @guarded
    def ready(file, result, uri):
        try:
            info = file.query_info_finish(result)
            if not cancellable.is_cancelled() and info.get_file_type() == Gio.FileType.DIRECTORY:
                icon = info.get_icon()
                name = 'Home' if uri == home else info.get_display_name()
                found[uri] = Pin(uri, name, (icon.to_string() if icon else None) or 'folder')
        except GLib.Error:
            # Saved pins can point to directories that were deleted or are temporarily unavailable.
            pass
        pending.remove(uri)
        if not pending and not cancellable.is_cancelled():
            finish()

    if pending:
        for uri in candidates:
            Gio.File.new_for_uri(uri).query_info_async(
                PIN_ATTRIBUTES, Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, cancellable, ready, uri)
    else:
        finish()
