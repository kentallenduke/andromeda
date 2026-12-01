"""Menus, shortcuts, and the hidden Files view used by Columns."""
from dataclasses import dataclass
from itertools import count

from gi.repository import Gdk, Gio, GLib, GObject, Gtk

from . import selectors as ui
from .callbacks import Signals, guarded
from .column_operations import (ClipboardWrite, SelectionMirror, cut_reserved, offered_stock_rows, release_cut,
                                reserve_cut, stock_item_file, stock_selection_model)
from .item_menu import place_item_menu

_GROUP = 'andromeda-column'
_RENAME_MIN_CHARS = 32
_RENAME_MAX_CHARS = 48
_SHORTCUTS = {
    '<Control>v': 'paste',
    '<Control><Shift>n': 'new-folder',
    '<Control>h': 'show-hidden-files',
    'Delete|KP_Delete': 'trash',
    '<Shift>Delete|<Shift>KP_Delete': 'delete',
    'F2': 'rename',
    '<Control>c': 'copy',
    '<Control>x': 'cut',
    '<Control>a': 'select-all',
    'Return|KP_Enter|ISO_Enter': 'open',
    '<Control>i': 'properties',
}
_OPEN_ROWS = (('Open', 'open'), ('Open With…', 'open-with'))
_OPEN_IN_ROWS = (('New Tab', 'new-tab'), ('New Window', 'new-window'))
_CLIPBOARD_ROWS = (('Cut', 'cut'), ('Copy', 'copy'), ('Paste', 'paste'))
_MANAGE_ROWS = (('Rename…', 'rename'), ('Move to Trash', 'trash'))
_NEW_FOLDER_ROW = ('New Folder…', 'new-folder')
_COPY_PATH_ROW = ('Copy path', 'copy-path')
_PROPERTIES_ROW = ('Properties', 'properties')
_TRANSFER_ROWS = (('Move to…', 'move-to'), ('Copy to…', 'copy-to'))
_ARCHIVE_ROWS = (('Compress…', 'compress'), ('Extract Here', 'extract-here'), ('Extract to…', 'extract-to'))
_FILE_ROWS = (('Star', 'star'), ('Unstar', 'unstar'), ('Set as Background', 'set-as-wallpaper'))
_STOCK_ACTIONS = {name: f'view.{name}' for _label, name in (*_TRANSFER_ROWS, *_ARCHIVE_ROWS, *_FILE_ROWS)}
_BACKGROUND_SECTIONS = (
    (*_OPEN_ROWS, *((f'Open in {label}', name) for label, name in _OPEN_IN_ROWS)),
    _CLIPBOARD_ROWS,
    (*_MANAGE_ROWS, _NEW_FOLDER_ROW),
    (_COPY_PATH_ROW, _PROPERTIES_ROW),
)
_PASTE = 'view.paste'
_NEW_FOLDER = 'view.new-folder'
_OPEN = 'view.open-with-default-application'
_PROPERTIES = ('view.properties', 'view.current-directory-properties')
_OPEN_WITH = ('view.open-with-other-application', 'view.open-current-directory-with-other-application')
_DEFERRED_TIMEOUT_MS = 1000
_CONTENT_TYPE = Gio.FILE_ATTRIBUTE_STANDARD_FAST_CONTENT_TYPE


@dataclass
class _DeferredAction:
    name: str
    target: Gio.File
    column: object
    selection: tuple | None = None
    uris: tuple | None = None
    active: object = None
    origin: Gio.File | None = None


def _uris(files):
    return tuple(file.get_uri() for file in files)


def _action_menu(entries):
    menu = Gio.Menu()
    for label, name in entries:
        item = Gio.MenuItem.new(label, f'{_GROUP}.{name}')
        if name in _STOCK_ACTIONS:
            item.set_attribute_value('hidden-when', GLib.Variant('s', 'action-disabled'))
        menu.append_item(item)
    return menu


class ColumnActions:
    def __init__(self, slot, page, strip):
        self.slot, self.page = slot, page
        self.signals, self.popup_signals, self.view_signals = Signals(), Signals(), Signals()
        self.model_signals = Signals()
        self.mirror = SelectionMirror(slot.queue)
        self.selection_model = None
        self.mirroring = False
        self.view = self.popup = self.popup_column = self.extras = None
        self.popup_for_selection = None
        self.extra_models = None
        self.extension_actions = []
        self.extension_serial = count()
        self.close_idle = 0
        self.menu_idle = self.deferred_timeout = 0
        self.menu_column = None
        self.deferred = None
        self.column_paste = None
        self.clipboard = self.clipboard_column = None
        self.group = Gio.SimpleActionGroup()
        self.actions = {}
        for section in (*_BACKGROUND_SECTIONS, _TRANSFER_ROWS, _ARCHIVE_ROWS, _FILE_ROWS):
            for _label, name in section:
                action = Gio.SimpleAction.new(name, None)
                self.signals.connect(action, 'activate', self._menu_action, name)
                self.group.add_action(action)
                self.actions[name] = action
        page.insert_action_group(_GROUP, self.group)

        # GtkActionable tracks enabled state in the window's private view action group.
        probes = Gtk.Box(visible=False)
        self.probes = {}
        for name in (_PASTE, _NEW_FOLDER, _OPEN, *_PROPERTIES, *_OPEN_WITH, *_STOCK_ACTIONS.values()):
            button = Gtk.Button(action_name=name)
            probes.append(button)
            self.probes[name] = button
            self.signals.connect(button, 'notify::sensitive', slot.queue)
        strip.append(probes)

        self.shortcuts = Gtk.ShortcutController(propagation_phase=Gtk.PropagationPhase.CAPTURE)
        for trigger, name in _SHORTCUTS.items():
            self.shortcuts.add_shortcut(Gtk.Shortcut.new(
                Gtk.ShortcutTrigger.parse_string(trigger),
                Gtk.CallbackAction.new(slot.operation_shortcut, name)))
        page.add_controller(self.shortcuts)

    def _view_at(self, target):
        if self.view is None or target is None or self.view.get_property('loading'):
            return False
        view_location = self.view.get_property(ui.LOCATION)
        slot_location = self.slot.slot().get_property(ui.LOCATION)
        return (view_location is not None and target.equal(view_location)
                and slot_location is not None and target.equal(slot_location))

    def _sync_view(self):
        view = ui.find(self.slot.stock(), ui.FILES_VIEW)
        if view != self.view:
            self.view_signals.clear()
            self.view = view
            if view is not None:
                self.view_signals.connect(view, 'notify::loading', self.slot.stock_loading_changed)
                self.view_signals.connect(view, 'notify::location', self.slot.queue)
                overlay = ui.find(view, ui.VIEW_OVERLAY)
                if overlay is not None:
                    self.view_signals.connect(overlay, 'notify::child', self.slot.queue)
                if view.get_property('loading'):
                    self.slot.stock_loading_changed(view, None)
        model = stock_selection_model(view)
        if model != self.selection_model:
            self.model_signals.clear()
            self.selection_model = model
            if model is not None:
                self.model_signals.connect(model, 'selection-changed', self._stock_selection_changed)

    @guarded
    def _stock_selection_changed(self, model, *_args):
        # Nautilus 51.1 also has an equal-location fast path that sets selection without reloading.
        # Observe the model synchronously so a mirror write can be excluded at its source.
        if (not self.mirroring and self._view_at(self.slot.navigation.confirmed)
                and not model.get_selection().is_empty()):
            self.slot.stock_selection_changed()

    def stock_selection(self, location):
        self._sync_view()
        if not self._view_at(location):
            return None
        model = self.selection_model
        if model is None:
            return ()
        names = []
        selected = model.get_selection()
        for index in range(selected.get_size()):
            file = stock_item_file(model.get_item(selected.get_nth(index)))
            if file is not None and (child := file.get_location()) is not None and child.has_parent(location):
                names.append(child.get_basename())
        return tuple(names)

    def _enabled(self, name):
        return self.probes[name].get_sensitive()

    def _selection_actions(self, column, files, folder):
        use_directory = not files or folder
        target = files[0] if folder else column.directory
        return self._mirror_at(target, () if use_directory else _uris(files))

    def _mirror_at(self, target, uris):
        self.mirroring = True
        try:
            return self.mirror.sync(self.selection_model, uris if self._view_at(target) else None)
        finally:
            self.mirroring = False

    def sync(self):
        if not self.slot.selected or not self.page.get_mapped():
            self.suspend(keep_clipboard=True)
            return
        self._sync_view()
        column = self.slot.active
        if column is None:
            return
        infos, files, folder = column.operation_selection()
        if self._sync_deferred():
            return
        if self.popup_column is not None and self.popup_column is not column:
            self.close_popup()
        target = self._target()
        column_at_target, folder = self._selection_place(column, files, folder, target)
        ready = ((self.deferred is None or self.deferred.uris is None)
                 and self._selection_actions(column, files, folder))
        if self.extras is not None:
            if self.popup_for_selection is None:
                self.popup_for_selection = bool(files)
            at_target = self._view_at(target)
            # Elsewhere the action goes to the selection's folder first, once it has been chosen.
            selection_at_target = column_at_target or folder
            properties, open_with = _PROPERTIES[not files or folder], _OPEN_WITH[not files or folder]
            offered = () if column_at_target else self._offered_rows(column, infos)
            enabled = {
                'open': bool(files),
                'open-with': not selection_at_target or (ready and self._enabled(open_with)),
                'new-tab': bool(infos) and all(column.is_folder(info) for info in infos),
                'new-window': bool(infos) and all(column.is_folder(info) for info in infos),
                'cut': bool(files),
                'copy': bool(files),
                'paste': self._enabled(_PASTE) if column_at_target else self.slot.clipboard_has_files,
                'rename': len(files) == 1,
                'trash': bool(files) and not column.directory.has_uri_scheme('trash'),
                'new-folder': not column_at_target or self._enabled(_NEW_FOLDER),
                'copy-path': bool(files),
                'properties': not selection_at_target or (ready and self._enabled(properties)),
            }
            for name, state in enabled.items():
                self.actions[name].set_enabled(state)
            for name, action in _STOCK_ACTIONS.items():
                self.actions[name].set_enabled(bool(files) and (
                    ready and self._enabled(action) if column_at_target else name in offered))
            self._sync_extras(at_target)

    @staticmethod
    def _selection_place(column, files, folder, target):
        """Return whether the stock view shows the column, or else the lone selected folder itself."""
        column_at_target = target is not None and target.equal(column.directory)
        # A selected folder is a row in its parent, and the current directory only where the slot is in it.
        return column_at_target, bool(folder and not column_at_target and target is not None
                                      and target.equal(files[0]))

    @staticmethod
    def _offered_rows(column, infos):
        kinds = tuple(None if column.is_folder(info) else info.get_attribute_string(_CONTENT_TYPE)
                      for info in infos)
        return offered_stock_rows(kinds, column.directory.has_uri_scheme('trash'))

    def _target(self):
        navigation = self.slot.navigation
        return navigation.target or navigation.sent or navigation.confirmed

    def _load_target(self, target):
        navigation = self.slot.navigation
        current = self._target()
        if current is None or not target.equal(current):
            navigation.request(target, snapshot=self.slot.action_snapshot)
        navigation.flush()

    def _perform_selection(self, column, name, target, selection, uris):
        """Run a stock action on the column's selection, moving the stock view to its folder first."""
        self._clear_deferred()
        self.deferred = _DeferredAction(name, target, column, _uris(selection), uris, self.slot.active,
                                        self.slot.navigation.confirmed)
        if name == _OPEN:
            # Only Open has another way to run. The other actions wait for the folder to load.
            self.deferred_timeout = GLib.timeout_add(_DEFERRED_TIMEOUT_MS, self._expire_deferred)
        self._load_target(target)
        self.sync()

    def open_files(self, column, files, selection):
        self._perform_selection(column, _OPEN, column.directory, selection, _uris(files))

    def pending_clipboard_write(self):
        return self.clipboard if self.clipboard is not None and self.clipboard.pending else None

    def _deferred_current(self, action):
        if action.column not in self.slot.columns:
            return False
        if action.selection is not None and (action.active is not self.slot.active
                or action.selection != _uris(action.column.operation_selection()[1])):
            return False
        current = self._target()
        if current is None:
            return False
        # If loading the invoking folder failed, Open can still fall back at expiry.
        return (action.target.equal(current)
                or (action.name == _OPEN and action.origin is not None and action.origin.equal(current)
                    and self.slot.navigation.target is None and self.slot.navigation.sent is None))

    def _sync_deferred(self):
        self._sync_column_paste()
        action = self.deferred
        if action is None:
            return False
        if not self._deferred_current(action):
            self._clear_deferred()
        elif self._view_at(action.target) and not self.slot.slot().get_property(ui.ALLOW_STOP):
            if action.name == _PASTE and (self.pending_clipboard_write() is not None
                                          or self.slot.clipboard_read is not None):
                return False
            if (action.uris is None or self._mirror_at(action.target, action.uris)) and self._enabled(action.name):
                self._clear_deferred()
                if action.name == _PASTE:
                    self._paste_stock()
                elif not self.page.get_root().activate_action(action.name, None) and action.name == _OPEN:
                    self.slot.launch_open_fallback(action.uris)
                return action.uris is not None
            elif not self.deferred_timeout:
                # The view refreshes action state on a delay after navigation or a clipboard change.
                self.deferred_timeout = GLib.timeout_add(_DEFERRED_TIMEOUT_MS, self._expire_deferred)
        return False

    def _paste_stock(self):
        clipboard = self.page.get_clipboard()
        if cut_reserved(clipboard):
            return
        payload = self.slot.clipboard_payload
        token = reserve_cut(clipboard) if payload is not None and payload[0] == 'cut' else None
        if not self.page.get_root().activate_action(_PASTE, None) and token is not None:
            release_cut(clipboard, token)

    def _sync_column_paste(self):
        if self.column_paste is None:
            return
        column, revision, write = self.column_paste
        current = self.slot.clipboard_revision
        if (column not in self.slot.columns or current > revision
                or (write is not None and write.cancellable.is_cancelled())):
            self.column_paste = None
            return
        if self.slot.clipboard_read is not None or (write is not None and write.pending):
            return
        self.column_paste = None
        payload = self.slot.clipboard_payload
        if current != revision or payload is None:
            return
        if payload[0] != 'cut':
            self.slot.file_operations().paste(payload, column.directory, on_sent=None)
            return
        clipboard = self.page.get_clipboard()
        # The move may still be waiting for a Wayland window handle, here or in another tab.
        if (token := reserve_cut(clipboard)) is None:
            return

        def clear_cut():
            if (self.slot.clipboard_revision == revision and self.slot.clipboard_payload is payload
                    and self.pending_clipboard_write() is None):
                clipboard.set_content(None)

        def release():
            release_cut(clipboard, token)

        if not self.slot.file_operations().paste(
                payload, column.directory, on_sent=clear_cut, on_failed=release):
            release()

    @guarded
    def _expire_deferred(self):
        self.deferred_timeout = 0
        action, self.deferred = self.deferred, None
        if (action is not None and action.name == _OPEN and self.slot.selected and self.page.get_mapped()
                and self._deferred_current(action)):
            self.slot.launch_open_fallback(action.uris)
        return GLib.SOURCE_REMOVE

    def _clear_deferred(self):
        if self.deferred_timeout:
            GLib.source_remove(self.deferred_timeout)
            self.deferred_timeout = 0
        self.deferred = None

    def _sync_extras(self, at_target):
        slot = self.slot.slot()
        templates = slot.get_property('templates-menu') if at_target else None
        extensions = (slot.get_property('extensions-background-menu')
                      if at_target and not self.popup_for_selection else None)
        models = templates, extensions
        if models == self.extra_models:
            return
        self.extra_models = models
        self.extras.remove_all()
        if templates is not None and templates.get_n_items():
            self.extras.append_submenu('New Document', templates)
        if extensions is not None and extensions.get_n_items():
            self.extras.append_section(None, extensions)

    def menu(self, column, anchor, x, y):
        if column is not self.slot.active or not self.slot.selected or not self.page.get_mapped():
            return
        self.close_popup()
        self.extras, self.extra_models = Gio.Menu(), None
        self.popup_column = column
        try:
            # A menu only sends the navigation its own click queued, never one of its own.
            # Rows for a selection that the stock view does not hold come from _offered_rows.
            self.slot.navigation.flush()
            self.sync()
            if self.popup_column is not column:
                return
            _, files, _ = column.operation_selection()
            menu = Gio.Menu()
            if files:
                from . import extension_items

                open_in = tuple((f'Open in {label}', name) for label, name in _OPEN_IN_ROWS
                                if self.actions[name].get_enabled())
                menu.append_section(None, _action_menu((*_OPEN_ROWS, *open_in)))
                menu.append_section(None, _action_menu((*_CLIPBOARD_ROWS, *_TRANSFER_ROWS)))
                rename, trash = _MANAGE_ROWS
                menu.append_section(None, _action_menu((rename, *_ARCHIVE_ROWS, trash, _NEW_FOLDER_ROW)))
                selection = extension_items.selection_menu(files, self.mirror, self._add_extension_action)
                if selection is not None and selection.get_n_items():
                    menu.append_section(None, selection)
                menu.append_section(None, self.extras)
                menu.append_section(None, _action_menu((*_FILE_ROWS, _COPY_PATH_ROW, _PROPERTIES_ROW)))
            else:
                for entries in _BACKGROUND_SECTIONS:
                    menu.append_section(None, _action_menu(entries))
                menu.append_section(None, self.extras)
            popover = Gtk.PopoverMenu.new_from_model(menu)
            point = Gdk.Rectangle()
            point.x, point.y, point.width, point.height = round(x), round(y), 1, 1
            popover.set_pointing_to(point)
            self._popup(popover, anchor)
        except Exception:
            self.close_popup()
            raise

    def _add_extension_action(self, item):
        name = f'extension-{next(self.extension_serial)}'
        action = Gio.SimpleAction.new(name, None)
        action.set_enabled(item.props.sensitive)
        self.popup_signals.connect(action, 'activate', self._activate_extension, item)
        self.group.add_action(action)
        self.extension_actions.append(name)
        return f'{_GROUP}.{name}'

    @staticmethod
    @guarded
    def _activate_extension(_action, _parameter, item):
        item.activate()

    def rename(self, column, anchor, file, info):
        text = info.get_display_name() or info.get_name()

        def submit(name):
            self.slot.file_operations().call('RenameURI', file.get_uri(), name)

        self._name_popover(column, anchor, text, 'Rename', submit, lambda name: name != text,
                           select_stem=not column.is_folder(info))

    def new_folder(self, column):
        if column.directory_list is None:
            return

        def submit(name):
            self.slot.file_operations().call('CreateFolder', column.directory.get_uri(), name,
                                             on_sent=lambda: column.select_created_folder(name))

        self._name_popover(column, column.widget, 'Untitled Folder', 'Create', submit,
                           lambda name: name not in column.directory_list.infos, title='New Folder')

    def _name_popover(self, column, anchor, text, verb, submit, available, *, title=None, select_stem=False):
        self.close_popup()
        self.popup_column = column
        popover = Gtk.Popover()
        content = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=8)
        if title is not None:
            label = Gtk.Label(label=title, xalign=0)
            label.add_css_class('heading')
            content.append(label)
        # Size to the name in characters (Large Text grows it); GTK's default entry cut long names short.
        chars = max(_RENAME_MIN_CHARS, min(len(text) + 2, _RENAME_MAX_CHARS))
        entry = Gtk.Entry(text=text, placeholder_text='New name', width_chars=chars, max_width_chars=chars)
        button = Gtk.Button(label=verb)
        button.add_css_class('suggested-action')
        content.append(entry)
        content.append(button)
        popover.set_child(content)

        @guarded
        def changed(_entry):
            name = entry.get_text()
            button.set_sensitive(name not in ('', '.', '..') and '/' not in name and available(name))

        @guarded
        def accepted(_widget):
            changed(entry)
            if button.get_sensitive():
                submit(entry.get_text())
                self.close_popup()

        self.popup_signals.connect(entry, 'changed', changed)
        self.popup_signals.connect(entry, 'activate', accepted)
        self.popup_signals.connect(button, 'clicked', accepted)
        changed(entry)
        self._popup(popover, anchor)
        entry.grab_focus()
        end = text.rfind('.') if select_stem else -1
        entry.select_region(0, end if end > 0 else -1)

    def _popup(self, popup, anchor):
        self.popup = popup
        self.popup_signals.connect(popup, 'closed', self._closed)
        if isinstance(popup, Gtk.PopoverMenu):
            place_item_menu(popup)
        popup.set_parent(anchor)
        popup.popup()

    @guarded
    def _closed(self, popup):
        if isinstance(popup, Gtk.PopoverMenu):
            # GtkModelButton closes the popover before activating its action.
            if not self.close_idle:
                self.close_idle = GLib.idle_add(self._finish_close)
        else:
            self.close_popup()

    @guarded
    def _finish_close(self):
        self.close_idle = 0
        column, popup = self.popup_column, self.popup
        if (popup is not None and column is not None and column is self.slot.active
                and self.slot.selected and self.page.get_mapped()):
            focus = self.page.get_root().get_focus()
            if focus is None or focus == popup or focus.is_ancestor(popup):
                # GTK repairs focus after paint. Restore it while the popup is still attached,
                # or GTK can focus another column and cancel a deferred menu action.
                view = column.list_view
                if not view.get_mapped() or not view.grab_focus():
                    self.page.grab_focus()
        self.close_popup()
        return GLib.SOURCE_REMOVE

    def close_popup(self):
        if self.close_idle:
            GLib.source_remove(self.close_idle)
            self.close_idle = 0
        self.popup_signals.clear()
        popup, self.popup = self.popup, None
        self.popup_column = self.extras = self.extra_models = None
        self.popup_for_selection = None
        if popup is not None:
            popup.popdown()
            popup.unparent()
        for name in self.extension_actions:
            self.group.remove_action(name)
        self.extension_actions.clear()

    @guarded
    def _menu_action(self, _action, _parameter, name):
        column = self.popup_column
        if column is not None and not self.menu_idle:
            self.menu_column = column
            self.menu_idle = GLib.idle_add(self._run_menu_action, name)

    @guarded
    def _run_menu_action(self, name):
        self.menu_idle = 0
        column, self.menu_column = self.menu_column, None
        if column in self.slot.columns and self.slot.selected and self.page.get_mapped():
            self.perform(column, name)
        return GLib.SOURCE_REMOVE

    def perform(self, column, name):
        column.flush_selection()
        window = self.page.get_root()
        if name in ('paste', 'new-folder'):
            # Selecting a mount can replace the entire chain while flushing selection.
            if column not in self.slot.columns:
                return
            target = self._target()
            write = self.pending_clipboard_write() if name == 'paste' else None
            if name == 'paste' and write is None and cut_reserved(self.page.get_clipboard()):
                return
            if name == 'paste':
                # The newest paste replaces one that is still waiting, on either path.
                self.column_paste = None
                if self.deferred is not None and self.deferred.name == _PASTE:
                    self._clear_deferred()
            if target is not None and target.equal(column.directory):
                self._clear_deferred()
                self.deferred = _DeferredAction(_PASTE if name == 'paste' else _NEW_FOLDER, target, column)
                if name == 'paste' and write is None:
                    self.slot.ensure_clipboard_read(self.page.get_clipboard())
                self.slot.navigation.flush()
                self.sync()
            elif name == 'new-folder':
                self.new_folder(column)
            elif self.slot.clipboard_has_files or write is not None:
                # Ctrl+X publishes the native cut provider asynchronously.
                revision = self.slot.clipboard_revision + (write is not None)
                self.column_paste = (column, revision, write)
                if write is None:
                    self.slot.ensure_clipboard_read(self.page.get_clipboard())
                self._sync_column_paste()
            return
        if name == 'show-hidden-files':
            window.activate_action(ui.SHOW_HIDDEN_FILES, None)
            return
        if column not in self.slot.columns:
            return
        infos, files, folder = column.operation_selection()
        if name in ('properties', 'open-with'):
            # Only the stock view can show these (FileManager1.ShowItemProperties leaks an application hold).
            _, folder = self._selection_place(column, files, folder, self._target())
            names = _PROPERTIES if name == 'properties' else _OPEN_WITH
            use_directory = not files or folder
            self._perform_selection(column, names[use_directory], files[0] if folder else column.directory,
                                    files, () if use_directory else _uris(files))
        elif name == 'select-all':
            column.selection.select_all()
        elif files:
            if name == 'open':
                if len(infos) == 1 and column.is_folder(infos[0]):
                    self.slot.activate(column, infos[0])
                elif to_open := tuple(file for info, file in zip(infos, files) if not column.is_folder(info)):
                    self.open_files(column, to_open, files)
            elif name in _STOCK_ACTIONS:
                self._perform_selection(column, _STOCK_ACTIONS[name], column.directory, files, _uris(files))
            elif name in ('copy', 'cut'):
                self._stop_clipboard()
                self.clipboard_column = column
                self.clipboard = ClipboardWrite(self.page.get_clipboard(), files, name == 'cut', self.slot.queue)
            elif name == 'copy-path':
                self._stop_clipboard()
                text = '\n'.join(file.get_path() or file.get_uri() for file in files)
                self.page.get_clipboard().set(GObject.Value(str, text))
            elif name in ('trash', 'delete'):
                delete = name == 'delete' or column.directory.has_uri_scheme('trash')
                self.slot.file_operations().call('DeleteURIs' if delete else 'TrashURIs',
                                                 [file.get_uri() for file in files])
            elif name == 'rename' and len(files) == 1:
                column.rename_row(files[0], infos[0])
            elif name == 'new-window' and all(column.is_folder(info) for info in infos):
                window.get_application().open(list(files), ui.NEW_WINDOW_HINT)
            elif name == 'new-tab' and all(column.is_folder(info) for info in infos):
                tabs = ui.find(window, ui.TAB_VIEW)
                if tabs is not None:
                    # win.new-tab clones the slot URI (nautilus-window.c:541).
                    for file in files:
                        old = tabs.get_selected_page()
                        if (window.activate_action(ui.NEW_TAB, None)
                                and (new := tabs.get_selected_page()) is not None and new != old):
                            new.get_child().activate_action(ui.OPEN_LOCATION, GLib.Variant('s', file.get_uri()))

    def _stop_clipboard(self):
        if self.clipboard is not None:
            self.clipboard.stop()
            self.clipboard = self.clipboard_column = None

    def column_stopped(self, column):
        if self.popup_column is column:
            self.close_popup()
        if self.menu_column is column:
            self._clear_menu_action()
        if self.clipboard_column is column:
            self._stop_clipboard()
        if self.deferred is not None and self.deferred.column is column:
            self._clear_deferred()
        if self.column_paste is not None and self.column_paste[0] is column:
            self.column_paste = None

    def _clear_menu_action(self):
        if self.menu_idle:
            GLib.source_remove(self.menu_idle)
            self.menu_idle = 0
        self.menu_column = None

    def suspend(self, *, keep_clipboard=False):
        self.close_popup()
        self._clear_menu_action()
        self._clear_deferred()
        self.column_paste = None
        if not keep_clipboard:
            self._stop_clipboard()
            self.view_signals.clear()
            self.view = None
            self.model_signals.clear()
            self.selection_model = None
        self.mirror.stop()

    def stop(self):
        self.suspend()
        self.signals.clear()
        self.page.remove_controller(self.shortcuts)
        self.page.insert_action_group(_GROUP, None)
