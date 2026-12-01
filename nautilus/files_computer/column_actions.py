"""Menus, shortcuts, and the hidden Files view used by Columns."""
from itertools import count

from gi.repository import Gdk, Gio, GLib, GObject, Gtk

from . import selectors as ui
from .callbacks import Signals, guarded
from .column_operations import ClipboardWrite, SelectionMirror, stock_item_file, stock_selection_model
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
_BACKGROUND_SECTIONS = (
    (*_OPEN_ROWS, *((f'Open in {label}', name) for label, name in _OPEN_IN_ROWS)),
    _CLIPBOARD_ROWS,
    (*_MANAGE_ROWS, _NEW_FOLDER_ROW),
    (_COPY_PATH_ROW, _PROPERTIES_ROW),
)
_PASTE = 'view.paste'
_NEW_FOLDER = 'view.new-folder'
_PROPERTIES = ('view.properties', 'view.current-directory-properties')
_OPEN_WITH = ('view.open-with-other-application', 'view.open-current-directory-with-other-application')


def _action_menu(entries):
    menu = Gio.Menu()
    for label, name in entries:
        menu.append(label, f'{_GROUP}.{name}')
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
        self.clipboard = self.clipboard_column = None
        self.group = Gio.SimpleActionGroup()
        self.actions = {}
        for section in _BACKGROUND_SECTIONS:
            for _label, name in section:
                action = Gio.SimpleAction.new(name, None)
                self.signals.connect(action, 'activate', self._menu_action, name)
                self.group.add_action(action)
                self.actions[name] = action
        page.insert_action_group(_GROUP, self.group)

        # GtkActionable tracks enabled state in the window's private view action group.
        probes = Gtk.Box(visible=False)
        self.probes = {}
        for name in (_PASTE, _NEW_FOLDER, *_PROPERTIES, *_OPEN_WITH):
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
        uris = None
        if self._view_at(target):
            uris = () if use_directory else tuple(file.get_uri() for file in files)
        self.mirroring = True
        try:
            ready = self.mirror.sync(self.selection_model, uris)
        finally:
            self.mirroring = False
        if ready:
            return _PROPERTIES[use_directory], _OPEN_WITH[use_directory]
        return None, None

    def sync(self):
        if not self.slot.selected or not self.page.get_mapped():
            self.suspend(keep_clipboard=True)
            return
        self._sync_view()
        column = self.slot.active
        if column is None:
            return
        infos, files, folder = column.operation_selection()
        properties, open_with = self._selection_actions(column, files, folder)
        self._sync_deferred(column, files)
        if self.popup_column is not None and self.popup_column is not column:
            self.close_popup()
        if self.extras is not None:
            if self.popup_for_selection is None:
                self.popup_for_selection = bool(files)
            at_target = self._view_at(self._target())
            enabled = {
                'open': bool(files),
                'open-with': open_with is not None and self._enabled(open_with),
                'new-tab': bool(infos) and all(column.is_folder(info) for info in infos),
                'new-window': bool(infos) and all(column.is_folder(info) for info in infos),
                'cut': bool(files),
                'copy': bool(files),
                'paste': not at_target or self._enabled(_PASTE),
                'rename': len(files) == 1,
                'trash': bool(files) and not column.directory.has_uri_scheme('trash'),
                'new-folder': not at_target or self._enabled(_NEW_FOLDER),
                'copy-path': bool(files),
                'properties': properties is not None and self._enabled(properties),
            }
            for name, state in enabled.items():
                self.actions[name].set_enabled(state)
            self._sync_extras(at_target)

    def _target(self):
        navigation = self.slot.navigation
        return navigation.target or navigation.sent or navigation.confirmed

    def _sync_deferred(self, active, files):
        if self.deferred is None:
            return
        name, target, column, selection = self.deferred
        current = self._target()
        if (column not in self.slot.columns or current is None or not target.equal(current)
                or (selection is not None and (column is not active
                                              or selection != tuple(file.get_uri() for file in files)))):
            self._clear_deferred()
        elif self._view_at(target) and not self.slot.slot().get_property(ui.ALLOW_STOP):
            if name == _PASTE and self.clipboard is not None and self.clipboard.pending:
                return
            if (selection is None or self.mirror.ready) and self._enabled(name):
                self._clear_deferred()
                self.page.get_root().activate_action(name, None)
            elif not self.deferred_timeout:
                # The view refreshes action state on a delay after navigation or a clipboard change.
                self.deferred_timeout = GLib.timeout_add(1000, self._expire_deferred)

    def _expire_deferred(self):
        self.deferred_timeout = 0
        self.deferred = None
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
        if self.popup_for_selection:
            label, name = _NEW_FOLDER_ROW
            self.extras.append(label, f'{_GROUP}.{name}')
        if templates is not None and templates.get_n_items():
            self.extras.append_submenu('New Document', templates)
        if self.popup_for_selection:
            label, name = _COPY_PATH_ROW
            self.extras.append(label, f'{_GROUP}.{name}')
        if extensions is not None and extensions.get_n_items():
            self.extras.append_section(None, extensions)

    def menu(self, column, anchor, x, y):
        if column is not self.slot.active:
            return
        self.close_popup()
        self.extras, self.extra_models = Gio.Menu(), None
        self.popup_column = column
        try:
            self.sync()
            if self.popup_column is not column:
                return
            _, files, _ = column.operation_selection()
            menu = Gio.Menu()
            if files:
                from . import extension_items

                opens = _action_menu(_OPEN_ROWS)
                # Like the stock rewrite: no empty group, and a lone row stays flat.
                open_in = tuple(entry for entry in _OPEN_IN_ROWS
                                if (action := self.actions.get(entry[1])) is not None and action.get_enabled())
                if len(open_in) == 1:
                    (label, name), = open_in
                    opens.append(f'Open in {label}', f'{_GROUP}.{name}')
                elif open_in:
                    opens.append_submenu('Open in', _action_menu(open_in))
                menu.append_section(None, opens)
                menu.append_section(None, _action_menu(_CLIPBOARD_ROWS))
                menu.append_section(None, _action_menu(_MANAGE_ROWS))
                selection = extension_items.selection_menu(files, self.mirror, self._add_extension_action)
                if selection is not None and selection.get_n_items():
                    menu.append_section(None, selection)
                if self.extras.get_n_items() == 1:
                    menu.append_section(None, self.extras)
                elif self.extras.get_n_items():
                    more = Gio.Menu()
                    more.append_submenu('More', self.extras)
                    menu.append_section(None, more)
                menu.append_section(None, _action_menu((_PROPERTIES_ROW,)))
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
        self.close_popup()
        self.popup_column = column
        popover = Gtk.Popover()
        content = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=8)
        text = info.get_display_name() or info.get_name()
        # Size to the name in characters (Large Text grows it); GTK's default entry cut long names short.
        chars = max(_RENAME_MIN_CHARS, min(len(text) + 2, _RENAME_MAX_CHARS))
        entry = Gtk.Entry(text=text, placeholder_text='New name', width_chars=chars, max_width_chars=chars)
        button = Gtk.Button(label='Rename')
        button.add_css_class('suggested-action')
        content.append(entry)
        content.append(button)
        popover.set_child(content)

        @guarded
        def changed(_entry):
            name = entry.get_text()
            button.set_sensitive(name not in ('', '.', '..', entry_name) and '/' not in name)

        @guarded
        def submit(_widget):
            if button.get_sensitive():
                self.slot.file_operations().call('RenameURI', file.get_uri(), entry.get_text())
                self.close_popup()

        entry_name = entry.get_text()
        self.popup_signals.connect(entry, 'changed', changed)
        self.popup_signals.connect(entry, 'activate', submit)
        self.popup_signals.connect(button, 'clicked', submit)
        changed(entry)
        self._popup(popover, anchor)
        entry.grab_focus()
        end = entry_name.rfind('.') if not column.is_folder(info) else -1
        entry.select_region(0, end if end > 0 else -1)

    def _popup(self, popup, anchor):
        self.popup = popup
        self.popup_signals.connect(popup, 'closed', self._closed)
        if isinstance(popup, Gtk.PopoverMenu):
            place_item_menu(popup)
        popup.set_parent(anchor)
        popup.popup()

    @guarded
    def _closed(self, _popup):
        if self.extension_actions:
            # GTK can emit closed while dispatching a click. Keep the menu's action muxer
            # rooted until dispatch has finished.
            if not self.close_idle:
                self.close_idle = GLib.idle_add(self._finish_close)
        else:
            self.close_popup()

    @guarded
    def _finish_close(self):
        self.close_idle = 0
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
                column = self.slot.active
            target = self._target()
            if target is not None and column is not None:
                self._clear_deferred()
                self.deferred = (_PASTE if name == 'paste' else _NEW_FOLDER, target, column, None)
                self.slot.navigation.flush()
                self.sync()
            return
        if name == 'show-hidden-files':
            window.activate_action(ui.SHOW_HIDDEN_FILES, None)
            return
        if name in ('properties', 'open-with'):
            navigation = self.slot.navigation
            pending = navigation.target or navigation.sent
            navigation.flush()
        if column not in self.slot.columns:
            return
        infos, files, folder = column.operation_selection()
        if name in ('properties', 'open-with'):
            target = files[0] if folder else column.directory
            if pending is not None and target.equal(pending):
                names = _PROPERTIES if name == 'properties' else _OPEN_WITH
                self._clear_deferred()
                self.deferred = (names[not files or folder], target, column, tuple(file.get_uri() for file in files))
                self.sync()
                return
            self._sync_view()
            properties, open_with = self._selection_actions(column, files, folder)
            action = properties if name == 'properties' else open_with
            if action is not None and self._enabled(action):
                if self.deferred is not None and self.deferred[3] is not None:
                    self._clear_deferred()
                window.activate_action(action, None)
        elif name == 'select-all':
            column.selection.select_all()
        elif name == 'open':
            for info in infos:
                if len(files) == 1 or not column.is_folder(info):
                    self.slot.activate(column, info)
        elif files:
            if name in ('copy', 'cut'):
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
        if self.deferred is not None and self.deferred[2] is column:
            self._clear_deferred()

    def _clear_menu_action(self):
        if self.menu_idle:
            GLib.source_remove(self.menu_idle)
            self.menu_idle = 0
        self.menu_column = None

    def suspend(self, *, keep_clipboard=False):
        self.close_popup()
        self._clear_menu_action()
        self._clear_deferred()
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
