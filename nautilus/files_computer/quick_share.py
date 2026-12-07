from dataclasses import dataclass
import json
from pathlib import Path

import gi

gi.require_version('Adw', '1')
gi.require_version('Gtk', '4.0')
from gi.repository import Adw, Gio, GLib, Gtk

from .callbacks import Signals, guarded, log_once
from .settings import QUICK_SHARE_SEEN_KEY

INBOX_FILE = 'quick-share-received.json'
INBOX_TITLE = 'Received with Swoop Share'
EMPTY_INBOX = 'Nothing received yet'
MAX_RECORDS = 100
MAX_TIMESTAMP = 253402300799  # Last Unix second in GLib.DateTime's year range.


def swoop_share_folder():
    # Same folder as the daemon, Stash and install.sh: a Download dir set to Home means ~/Downloads.
    home = GLib.get_home_dir()
    downloads = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DOWNLOAD)
    if not downloads or Path(downloads) == Path(home):
        downloads = Path(home) / 'Downloads'
    return Gio.File.new_for_path(str(Path(downloads) / 'Swoop Share'))


def prepare_swoop_share_folder():
    folder = swoop_share_folder()
    try:
        folder.make_directory_with_parents(None)
    except GLib.Error as error:
        if not error.matches(Gio.io_error_quark(), Gio.IOErrorEnum.EXISTS):
            log_once(error)
    return folder


@dataclass(frozen=True)
class Receipt:
    path: str
    name: str
    sender: str
    time: int


def parse_receipts(contents):
    try:
        history = json.loads(contents)
    except (ValueError, RecursionError):
        return ()
    if (not isinstance(history, dict) or type(history.get('version')) is not int
            or history['version'] != 1 or not isinstance(history.get('received'), list)):
        return ()
    records = []
    # The daemon appends in order, including files saved in the same second.
    for item in reversed(history['received']):
        if not isinstance(item, dict):
            continue
        path, name, sender = (item.get(key) for key in ('path', 'name', 'from'))
        timestamp = item.get('time')
        if (not all(isinstance(value, str) and value and '\0' not in value for value in (path, name, sender))
                or not path.startswith('/') or type(timestamp) is not int or not 0 <= timestamp <= MAX_TIMESTAMP):
            continue
        try:
            (path + name + sender).encode('utf-8')
        except UnicodeEncodeError:
            continue
        records.append(Receipt(path, name, sender, timestamp))
    records.sort(key=lambda record: record.time, reverse=True)
    return tuple(records[:MAX_RECORDS])


def inbox_caption(records, seen):
    new = sum(record.time > seen for record in records)
    if new:
        return f'{new} new'
    return f'{len(records)} files' if records else EMPTY_INBOX


class InboxStore:
    def __init__(self, changed):
        state = Path(GLib.get_user_state_dir())
        if not state.is_absolute():
            state = Path(GLib.get_home_dir()) / '.local' / 'state'
        self._path = state / 'andromeda' / INBOX_FILE
        self._changed = changed
        self._signals = Signals()
        self._monitor = self._watch_path = self._load = None
        self._idle = 0
        self.refresh()

    def refresh(self):
        self._cancel_load()
        if not self._idle:
            self._idle = GLib.idle_add(self._reload)

    def _watch(self, directory, path):
        if self._watch_path == path.get_path():
            return
        self._clear_monitor()
        try:
            self._monitor = directory.monitor_directory(Gio.FileMonitorFlags.WATCH_MOVES, None)
        except GLib.Error as error:
            log_once(error)
            return
        self._watch_path = path.get_path()
        self._signals.connect(self._monitor, 'changed', self._file_changed,
                              {self._watch_path, directory.get_path()})

    @guarded
    def _file_changed(self, _monitor, file, other, _event, affected):
        if file.get_path() in affected or other is not None and other.get_path() in affected:
            self.refresh()

    @guarded
    def _reload(self):
        self._idle = 0
        load = self._load = Gio.Cancellable()
        file = Gio.File.new_for_path(str(self._path))

        @guarded
        def directory_ready(directory, result, path):
            try:
                is_directory = directory.query_info_finish(result).get_file_type() == Gio.FileType.DIRECTORY
            except GLib.Error:
                is_directory = False
            if load != self._load:
                return
            if is_directory:
                self._watch(directory, path)
            elif (parent := directory.get_parent()) is not None:
                # Follow creation of a missing state directory from its nearest existing ancestor.
                parent.query_info_async(Gio.FILE_ATTRIBUTE_STANDARD_TYPE, Gio.FileQueryInfoFlags.NONE,
                                        GLib.PRIORITY_DEFAULT, load, directory_ready, directory)
                return
            file.load_contents_async(load, self._loaded, load)

        file.get_parent().query_info_async(Gio.FILE_ATTRIBUTE_STANDARD_TYPE, Gio.FileQueryInfoFlags.NONE,
                                           GLib.PRIORITY_DEFAULT, load, directory_ready, file)
        return GLib.SOURCE_REMOVE

    @guarded
    def _loaded(self, file, result, load):
        try:
            _success, data, _etag = file.load_contents_finish(result)
        except GLib.Error as error:
            missing = any(error.matches(Gio.io_error_quark(), code)
                          for code in (Gio.IOErrorEnum.NOT_FOUND, Gio.IOErrorEnum.NOT_DIRECTORY,
                                       Gio.IOErrorEnum.IS_DIRECTORY))
            self._report(load, not missing, ())
            return
        if load != self._load:
            return
        records = parse_receipts(data)
        if not records:
            self._report(load, True, ())
            return

        pending = {record.path for record in records}
        present = set()

        @guarded
        def checked(file, result, path):
            try:
                file_type = file.query_info_finish(result).get_file_type()
            except GLib.Error:
                file_type = Gio.FileType.UNKNOWN
            if load != self._load:
                return
            if file_type == Gio.FileType.REGULAR:
                present.add(path)
            pending.remove(path)
            if not pending:
                self._report(load, True, tuple(record for record in records if record.path in present))

        for path in pending:
            Gio.File.new_for_path(path).query_info_async(
                Gio.FILE_ATTRIBUTE_STANDARD_TYPE, Gio.FileQueryInfoFlags.NONE,
                GLib.PRIORITY_DEFAULT, load, checked, path)

    def _report(self, load, available, records):
        if load == self._load:
            self._load = None
            self._changed(available, records)

    def _cancel_load(self):
        if self._load is not None:
            self._load.cancel()
            self._load = None

    def _clear_monitor(self):
        self._signals.clear()
        if self._monitor is not None:
            self._monitor.cancel()
            self._monitor = self._watch_path = None

    def stop(self):
        self._clear_monitor()
        if self._idle:
            GLib.source_remove(self._idle)
            self._idle = 0
        self._cancel_load()


class InboxDialog(Adw.Dialog):
    __gtype_name__ = 'AndromedaQuickShareInbox'

    def __init__(self, records, navigate):
        super().__init__(title=INBOX_TITLE, content_width=520, content_height=480)
        self._navigate = navigate
        self._records = None
        self._rows = []
        self._row_signals = Signals()
        self._closed_handler = self.connect('closed', self._closed)
        self._group = Adw.PreferencesGroup()
        page = Adw.PreferencesPage()
        page.add(self._group)
        toolbar = Adw.ToolbarView(content=page)
        toolbar.add_top_bar(Adw.HeaderBar())
        self.set_child(toolbar)
        self.set_records(records)

    def set_records(self, records):
        if records == self._records:
            return
        self._records = records
        self._row_signals.clear()
        for row in self._rows:
            self._group.remove(row)
        self._rows.clear()
        self._group.set_description('' if records else EMPTY_INBOX)
        today = GLib.DateTime.new_now_local().get_ymd()
        for record in records:
            date = GLib.DateTime.new_from_unix_local(record.time)
            when = date.format('%X' if date.get_ymd() == today else '%x') if date is not None else ''
            subtitle = f'From {record.sender} · {when}' if when else f'From {record.sender}'
            row = Adw.ActionRow(title=record.name, subtitle=subtitle, use_markup=False, activatable=True)
            content_type, _uncertain = Gio.content_type_guess(record.name, None)
            row.add_prefix(Gtk.Image.new_from_gicon(Gio.content_type_get_icon(content_type)))
            file = Gio.File.new_for_path(record.path)
            self._row_signals.connect(row, 'activated', self._open_file, file)

            show = Gtk.Button(icon_name='folder-open-symbolic', valign=Gtk.Align.CENTER,
                              tooltip_text='Show in Files')
            show.add_css_class('flat')
            show.update_property([Gtk.AccessibleProperty.LABEL], ['Show in Files'])
            self._row_signals.connect(show, 'clicked', self._show_in_files, file.get_parent())
            row.add_suffix(show)
            self._group.add(row)
            self._rows.append(row)

    @guarded
    def _open_file(self, row, file):
        launcher = Gtk.FileLauncher.new(file)
        launcher.launch(row.get_root(), None, self._launched)

    @staticmethod
    @guarded
    def _launched(launcher, result):
        try:
            launcher.launch_finish(result)
        except GLib.Error as error:
            if not error.matches(Gtk.dialog_error_quark(), Gtk.DialogError.DISMISSED):
                log_once(error)

    @guarded
    def _show_in_files(self, _button, folder):
        if folder is not None and self.close():
            self._navigate(folder.get_uri())

    def _closed(self, _dialog):
        self._row_signals.clear()
        self.disconnect(self._closed_handler)


class Inbox:
    def __init__(self, settings, navigate, changed=None):
        self._settings = settings
        self._navigate = navigate
        self._changed = changed
        self._store = self._parent = self._dialog = None
        self._dialog_signals = Signals()

    def refresh(self):
        if self._store is None:
            self._store = InboxStore(self._ready)
        else:
            self._store.refresh()

    def open(self, parent):
        if self._parent is None and self._dialog is None:
            self._parent = parent.weak_ref()
            self.refresh()

    @guarded
    def _ready(self, _available, records):
        if self._changed is not None:
            self._changed(records)
        if self._dialog is not None:
            self._dialog.set_records(records)
        if self._parent is None:
            return
        parent, self._parent = self._parent(), None
        if parent is not None and not any(isinstance(dialog, InboxDialog) for dialog in parent.get_dialogs()):
            dialog = self._dialog = InboxDialog(records, self._navigate)
            self._dialog_signals.connect(dialog, 'closed', self._closed)
            dialog.present(parent)
            self._settings.set(QUICK_SHARE_SEEN_KEY, GLib.DateTime.new_now_local().to_unix())
        elif self._changed is None:
            self.stop()

    def _closed(self, _dialog):
        self._dialog_signals.clear()
        self._dialog = None
        if self._changed is None:
            self.stop()

    def stop(self):
        self._parent = None
        if self._store is not None:
            self._store.stop()
            self._store = None
        if self._dialog is not None:
            self._dialog_signals.clear()
            self._dialog.close()
            self._dialog = None
