"""Menu provider installed in the scratch profile by files-nested.sh."""
import os
from pathlib import Path

import gi

gi.require_version('Nautilus', '4.1')
from gi.repository import Gio, GObject, Nautilus

FILE_NAME = 'Andromeda Columns preview fixture.txt'
SELECTION_ITEM = 'Columns fixture selection action'
SUBMENU_ITEM = 'Columns fixture submenu'
CHILD_ITEM = 'Columns fixture submenu action'
ACTIVATION_FILE = 'columns-menu-activation'


class AndromedaColumnsMenuFixture(GObject.GObject, Nautilus.MenuProvider):
    __gtype_name__ = 'AndromedaColumnsMenuFixture'
    instances = 0

    def __init__(self):
        super().__init__()
        type(self).instances += 1

    def get_file_items(self, files):
        if len(files) != 1:
            return []
        file, = files
        if (file.get_name() != FILE_NAME or file.get_file_type() != Gio.FileType.REGULAR
                or file.get_mime_type() != 'text/plain'):
            return []

        item = Nautilus.MenuItem(name='AndromedaColumnsMenuFixture::Selection', label=SELECTION_ITEM)
        item.connect('activate', self._activate, 'selection', file.get_uri())
        parent = Nautilus.MenuItem(name='AndromedaColumnsMenuFixture::Submenu', label=SUBMENU_ITEM)
        child = Nautilus.MenuItem(name='AndromedaColumnsMenuFixture::Child', label=CHILD_ITEM)
        child.connect('activate', self._activate, 'submenu', file.get_uri())
        submenu = Nautilus.Menu()
        submenu.append_item(child)
        parent.props.menu = submenu
        return [item, parent]

    def _activate(self, _item, action, uri):
        Path(os.environ['XDG_RUNTIME_DIR'], ACTIVATION_FILE).write_text(
            f'{type(self).instances}\n{action}\n{uri}\n', encoding='utf-8')
