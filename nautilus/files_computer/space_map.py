import os
from pathlib import Path

import gi

gi.require_version('Adw', '1')
gi.require_version('Gtk', '4.0')
from gi.repository import Adw, GLib, Gtk

from .callbacks import guarded
from .storage_scan import SPACE_MAP_LIMIT

SPACE_MAP_TITLE = "What's using space"


def start_directory(mount, home, home_drive):
    return home if home_drive else mount


def _display_name(name):
    return os.fsencode(name).decode('utf-8', errors='replace')


class SpaceMapPage(Adw.NavigationPage):
    __gtype_name__ = 'AndromedaSpaceMapPage'

    def __init__(self, path, title, helper, open_folder, show_file):
        super().__init__(title=title)
        self._path = path
        self._helper = helper
        self._open_folder = open_folder
        self._show_file = show_file
        self._request = None
        self._rows = []
        self._total = self._share_idle = 0

        self._list = Gtk.ListBox(selection_mode=Gtk.SelectionMode.NONE, css_classes=['boxed-list'])
        self._status = Gtk.Label(label='Calculating…', wrap=True, css_classes=['dim-label'])
        content = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=12,
                          margin_top=24, margin_bottom=24, margin_start=24, margin_end=24)
        content.append(self._list)
        content.append(self._status)
        clamp = Adw.Clamp(child=content, maximum_size=560, unit=Adw.LengthUnit.SP)
        scroll = Gtk.ScrolledWindow(hscrollbar_policy=Gtk.PolicyType.NEVER, child=clamp)
        self._toasts = Adw.ToastOverlay(child=scroll)
        toolbar = Adw.ToolbarView(content=self._toasts)
        toolbar.add_top_bar(Adw.HeaderBar())
        self.set_child(toolbar)

    def start(self):
        self._request = self._helper.request('children', self._received, path=self._path)
        if self._request is None:
            self._received(None)

    def cancel(self):
        if self._request is not None:
            self._helper.cancel(self._request)
            self._request = None
        self._clear_share_idle()

    def _clear_share_idle(self):
        if self._share_idle:
            GLib.source_remove(self._share_idle)
            self._share_idle = 0

    def _clear_rows(self):
        for row, _bar, _size in self._rows:
            self._list.remove(row)
        self._rows.clear()

    def _insert(self, rank, name, size, activate=None, folder=False):
        row = Adw.ActionRow(title=name, subtitle=GLib.format_size(size), use_markup=False,
                            activatable=activate is not None)
        bar = Gtk.LevelBar(min_value=0, max_value=1, width_request=72, valign=Gtk.Align.CENTER)
        row.add_suffix(bar)
        if folder:
            row.add_suffix(Gtk.Image.new_from_icon_name('go-next-symbolic'))
        if activate is not None:
            row.connect('activated', activate)
        self._rows.insert(rank, (row, bar, size))
        self._list.insert(row, rank)

    @guarded
    def _received(self, reply):
        if reply and 'child' in reply:
            if reply['count'] == 1:
                # The client may replay a read after restarting the helper.
                self._clear_rows()
            child = reply['child']
            rank = reply['rank']
            if rank < SPACE_MAP_LIMIT:
                name = _display_name(child['name'])
                path = os.path.join(self._path, child['name'])
                folder = child['directory']
                activate = (lambda _row: self._open_folder(path, name)) if folder else (
                    lambda _row: self._show_file(Path(path).as_uri(), self._toasts))
                self._insert(rank, name, child['size'], guarded(activate), folder)
                if len(self._rows) > SPACE_MAP_LIMIT:
                    self._list.remove(self._rows.pop()[0])
            self._total = reply['total']
            if not self._share_idle:
                self._share_idle = GLib.idle_add(self._flush_shares)
            return

        self._request = None
        self._clear_share_idle()
        if not reply or 'error' in reply:
            self._status.set_label('Unavailable')
            self._update_shares()
            return
        if not reply['children']:
            self._clear_rows()
            self._status.set_label('No items')
            return
        self._status.set_visible(False)
        other = reply['other']
        count = other['count']
        if count:
            label = '1 other item' if count == 1 else f'{count} other items'
            self._insert(len(self._rows), label, other['size'])
        self._update_shares()

    @guarded
    def _flush_shares(self):
        self._share_idle = 0
        self._update_shares()
        return GLib.SOURCE_REMOVE

    def _update_shares(self):
        for _row, bar, size in self._rows:
            bar.set_value(size / self._total if self._total else 0)
