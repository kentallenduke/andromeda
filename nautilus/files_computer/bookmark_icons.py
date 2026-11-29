from dataclasses import dataclass

import gi

gi.require_version('Adw', '1')
gi.require_version('Gtk', '4.0')
from gi.repository import Adw, Gio, GLib, Gtk

from .callbacks import guarded, log_once

BOOKMARK_ICONS_KEY = 'files-bookmark-icons'


@dataclass(frozen=True)
class Bookmark:
    uri: str
    label: str
    native: bool


def parse_bookmarks(contents):
    bookmarks = {}
    for line in contents.split('\n'):
        if not line or line[0].isspace() or '\0' in line:
            continue
        uri, _, label = line.rstrip('\r').partition(' ')
        if not GLib.uri_parse_scheme(uri):
            continue
        file = Gio.File.new_for_uri(uri)
        uri = file.get_uri()
        if not label:
            basename = file.get_basename()
            label = GLib.filename_display_name(basename) if basename else file.get_parse_name()
        bookmarks.setdefault(uri, Bookmark(uri, label, file.is_native()))
    return tuple(bookmarks.values())


def is_symbolic_icon(name):
    return isinstance(name, str) and name.endswith('-symbolic')


def symbolic_icon_names(names):
    return sorted({name for name in names if is_symbolic_icon(name)})


def icon_matches(name, query):
    return query.strip().casefold() in name.casefold()


def _page(title, content):
    toolbar = Adw.ToolbarView(content=content)
    toolbar.add_top_bar(Adw.HeaderBar())
    return Adw.NavigationPage.new(toolbar, title)


def _scroller(child):
    return Gtk.ScrolledWindow(child=child, hscrollbar_policy=Gtk.PolicyType.NEVER, vexpand=True)


class BookmarkIcons:
    def __init__(self, settings, stock_preview, closed):
        self._settings = settings
        self._stock_preview = stock_preview
        self._closed = closed
        self._bookmarks = ()
        self._rows = {}
        self._load = self._monitor = None
        self._idle = 0

        self._group = Adw.PreferencesGroup()
        self._empty = Gtk.Label(label='No bookmarks', visible=False)
        self._empty.add_css_class('dim-label')
        content = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, margin_start=12, margin_end=12,
                          margin_top=12, margin_bottom=12)
        content.append(self._group)
        content.append(self._empty)
        self._navigation = Adw.NavigationView()
        self._navigation.add(_page('Bookmark icons', _scroller(Adw.Clamp(child=content))))
        self._dialog = Adw.Dialog(title='Bookmark icons', child=self._navigation,
                                  content_width=540, content_height=460)
        self._closed_handler = self._dialog.connect('closed', self._on_closed)

        self._file = Gio.File.new_for_path(GLib.build_filenamev([
            GLib.get_user_config_dir(), 'gtk-3.0', 'bookmarks',
        ]))
        try:
            self._monitor = self._file.monitor_file(Gio.FileMonitorFlags.WATCH_MOVES, None)
            self._monitor_handler = self._monitor.connect('changed', self._queue_reload)
        except GLib.Error as error:
            log_once(error)
        self._reload()

    def present(self, parent):
        self._dialog.present(parent)

    @guarded
    def _queue_reload(self, *_args):
        if not self._idle:
            self._idle = GLib.idle_add(self._reload)

    @guarded
    def _reload(self):
        self._idle = 0
        if self._load is not None:
            self._load.cancel()
        self._load = Gio.Cancellable()
        self._file.load_contents_async(self._load, self._loaded, self._load)
        return GLib.SOURCE_REMOVE

    @guarded
    def _loaded(self, file, result, load):
        try:
            _success, contents, _etag = file.load_contents_finish(result)
        except GLib.Error as error:
            if load != self._load:
                return
            if not error.matches(Gio.io_error_quark(), Gio.IOErrorEnum.NOT_FOUND):
                self._load = None
                log_once(error)
                return
            contents = b''
        if load != self._load:
            return
        self._load = None
        bookmarks = parse_bookmarks(contents.decode('utf-8', errors='replace'))
        if bookmarks != self._bookmarks:
            self._bookmarks = bookmarks
            self._build_rows()
        self._empty.set_visible(not bookmarks)
        self.refresh()

    def _build_rows(self):
        for row, _image, _reset in self._rows.values():
            self._group.remove(row)
        self._rows.clear()
        for bookmark in self._bookmarks:
            row = Adw.ActionRow(use_markup=False)
            image = Gtk.Image(pixel_size=24)
            row.add_prefix(image)
            change = Gtk.Button(label='Change', valign=Gtk.Align.CENTER)
            change.connect('clicked', self._change, bookmark.uri)
            row.add_suffix(change)
            reset = Gtk.Button(label='Reset', valign=Gtk.Align.CENTER)
            reset.connect('clicked', self._reset, bookmark.uri)
            row.add_suffix(reset)
            self._group.add(row)
            self._rows[bookmark.uri] = row, image, reset

    def refresh(self):
        icons = self._settings.get(BOOKMARK_ICONS_KEY, {})
        for bookmark in self._bookmarks:
            row, image, reset = self._rows[bookmark.uri]
            label, icon = self._stock_preview(bookmark.uri)
            name = icons.get(bookmark.uri)
            if is_symbolic_icon(name):
                icon = Gio.ThemedIcon.new(name)
            row.set_title(label or bookmark.label)
            if icon is None:
                icon = Gio.ThemedIcon.new('folder-symbolic' if bookmark.native else 'folder-remote-symbolic')
            image.set_from_gicon(icon)
            reset.set_visible(bookmark.uri in icons)

    @guarded
    def _reset(self, _button, uri):
        self._save(uri, None)

    def _save(self, uri, name):
        if uri not in self._rows:
            return
        icons = self._settings.get(BOOKMARK_ICONS_KEY, {})
        if name is None:
            icons.pop(uri, None)
        else:
            icons[uri] = name
        if self._settings.set(BOOKMARK_ICONS_KEY, icons):
            self.refresh()

    @guarded
    def _change(self, _button, uri):
        if uri not in self._rows:
            return
        row, _image, _reset = self._rows[uri]
        search = Gtk.SearchEntry(placeholder_text='Search icons')
        theme = Gtk.IconTheme.get_for_display(self._dialog.get_display())
        names = Gtk.StringList.new(symbolic_icon_names(theme.get_icon_names()))
        query = ''

        @guarded
        def match(item, *_args):
            return icon_matches(item.get_string(), query)

        icon_filter = Gtk.CustomFilter.new(match)
        filtered = Gtk.FilterListModel.new(names, icon_filter)

        @guarded
        def search_changed(entry):
            nonlocal query
            query = entry.get_text()
            icon_filter.changed(Gtk.FilterChange.DIFFERENT)

        factory = Gtk.SignalListItemFactory()
        factory.connect('setup', self._setup_icon)
        factory.connect('bind', self._bind_icon)
        grid = Gtk.GridView(model=Gtk.NoSelection.new(filtered), factory=factory,
                            min_columns=3, max_columns=10, single_click_activate=True)
        grid.connect('activate', self._choose, filtered, uri)
        search.connect('search-changed', search_changed)

        body = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=8, margin_start=12,
                       margin_end=12, margin_top=12, margin_bottom=12)
        body.append(search)
        body.append(_scroller(grid))
        self._navigation.push(_page(row.get_title(), body))
        search.grab_focus()

    @staticmethod
    @guarded
    def _setup_icon(_factory, item):
        item.set_child(Gtk.Image(pixel_size=24, margin_start=8, margin_end=8,
                                 margin_top=8, margin_bottom=8))

    @staticmethod
    @guarded
    def _bind_icon(_factory, item):
        name = item.get_item().get_string()
        image = item.get_child()
        image.set_from_icon_name(name)
        image.set_tooltip_text(name)
        item.set_accessible_label(name)

    @guarded
    def _choose(self, _grid, position, model, uri):
        item = model.get_item(position)
        if item is not None:
            self._save(uri, item.get_string())
            self._navigation.pop()

    @guarded
    def _on_closed(self, _dialog):
        self._finish()
        self._closed()

    def _finish(self, *, force=False):
        dialog = self._dialog
        dialog.disconnect(self._closed_handler)
        if self._idle:
            GLib.source_remove(self._idle)
            self._idle = 0
        if self._load is not None:
            self._load.cancel()
            self._load = None
        if self._monitor is not None:
            self._monitor.disconnect(self._monitor_handler)
            self._monitor.cancel()
            self._monitor = None
        if force:
            dialog.force_close()
        self._dialog = self._navigation = self._group = self._empty = None
        self._rows.clear()

    @guarded
    def stop(self):
        self._finish(force=True)
