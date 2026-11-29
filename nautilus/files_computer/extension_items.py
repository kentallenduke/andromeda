"""Selection items from the Python menu providers loaded by Files."""
from functools import cache
import gc
import sys

import gi

gi.require_version('Nautilus', '4.1')
from gi.repository import Gio, GObject, Nautilus

from .column_operations import stock_item_file

_PROVIDER_SUFFIX = '+NautilusPython'
_COPY_PATH = ('files_computer.menu', 'AndromedaFilesComputer::CopyPath')
_logged = set()


def _log_provider_error(cls, error):
    if cls not in _logged:
        _logged.add(cls)
        detail = ' '.join(str(error).splitlines())
        print(f'Andromeda Files Computer: {cls.__module__}.{cls.__name__}: {detail}', file=sys.stderr)


@cache
def _providers():
    # nautilus-python registers a GObject wrapper type for each class it loads.
    # Its wrapper owns a Python instance, which we can find in a single GC scan.
    names = dict.fromkeys(gtype.name.removesuffix(_PROVIDER_SUFFIX) for gtype in GObject.TYPE_OBJECT.children
                          if gtype.name.endswith(_PROVIDER_SUFFIX) and gtype.is_a(Nautilus.MenuProvider.__gtype__))
    if not names:
        return ()
    classes, instances = {}, {}
    for obj in gc.get_objects():
        obj_type = type(obj)
        cls = obj if issubclass(obj_type, type) else obj_type
        name = cls.__name__
        if name in names and issubclass(cls, Nautilus.MenuProvider):
            if obj is cls:
                classes[name] = cls
            else:
                instances[name] = obj

    providers = []
    for name in names:
        try:
            if name in instances:
                providers.append(instances[name])
            elif name in classes:
                providers.append(classes[name]())
        except Exception as error:
            _log_provider_error(classes[name], error)
    return tuple(providers)


def _selection_infos(files, mirror):
    mirrored = {}
    if mirror.ready:
        model = mirror.model
        selected = model.get_selection()
        for index in range(selected.get_size()):
            info = stock_item_file(model.get_item(selected.get_nth(index)))
            if info is not None:
                mirrored[info.get_uri()] = info

    infos = []
    for file in files:
        uri = file.get_uri()
        info = mirrored.get(uri) or Nautilus.FileInfo.lookup_for_uri(uri)
        # Files returns UNKNOWN and a generic MIME type before loading metadata.
        if info is None or info.is_gone() or info.get_file_type() == Gio.FileType.UNKNOWN:
            return []
        infos.append(info)
    return infos


def _append_items(menu, items, module, add_action):
    for item in items:
        if not isinstance(item, Nautilus.MenuItem) or (module, item.props.name) == _COPY_PATH:
            continue
        label, submenu = item.props.label, item.props.menu
        if not label:
            continue
        row = Gio.MenuItem.new(label, add_action(item))
        if submenu is not None:
            children = Gio.Menu()
            _append_items(children, submenu.get_items() or (), module, add_action)
            row.set_submenu(children)
        menu.append_item(row)


def selection_menu(files, mirror, add_action):
    menu = Gio.Menu()
    infos = _selection_infos(files, mirror)
    if infos:
        for provider in _providers():
            cls = type(provider)
            try:
                items = tuple(provider.get_file_items(list(infos)) or ())
            except Exception as error:
                _log_provider_error(cls, error)
                continue
            _append_items(menu, items, cls.__module__, add_action)
    return menu
