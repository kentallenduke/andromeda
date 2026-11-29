from collections import Counter

import gi

gi.require_version('Adw', '1')
gi.require_version('Gdk', '4.0')
gi.require_version('GioUnix', '2.0')
gi.require_version('Gtk', '4.0')
from gi.repository import Adw, Gdk, Gio, GioUnix, GLib, GObject, Gtk, Pango

from .app_overrides import (CUSTOM, ICON_FORMATS, AppOverrides, is_customized, source_filename,
                            validate_icon, validate_name)
from .apps import _app_details, _installed_apps, app_fixture_banner
from .apps_proxy import AppsProxy
from .callbacks import Signals, guarded, log_once
from .drives import Drive, os_name
from .helper_client import shared_helper
from .item_menu import place_item_menu
from .selectors import GRID_MODE, LIST_MODE, children
from .settings import Settings
from .storage import present_storage


_VIEW_STYLE = '''
/* Padding inside the scrolled grid, not margins: the view background reaches the edges and
   scrolled cells pass under them, like Files' own views. */
gridview.andromeda-apps-grid {
    padding: 24px;
}
gridview.andromeda-apps-grid > child {
    padding: 6px;
    border-radius: 12px;
}
columnview.andromeda-apps-list {
    padding: 0 16px;
}
columnview.andromeda-apps-list > listview > row {
    border-radius: 9px;
}
columnview.andromeda-apps-list > listview > row > cell {
    padding: 4px 8px;
}
'''
_MENU_SECTIONS = (
    (('open', 'Open'),
     ('new-window', 'New Window'),
     ('shortcuts', 'Shortcuts')),
    (('add-to-taskbar', 'Add to Taskbar'),
     ('remove-from-taskbar', 'Remove from Taskbar'),
     ('rename', 'Rename…'),
     ('change-icon', 'Change Icon…'),
     ('reset', 'Reset Name and Icon')),
    (('app-info', 'App info'),
     ('storage', 'Storage…'),
     ('uninstall', 'Uninstall…')),
    (('close', 'Close'),),
)
_SHELL_ACTIONS = {
    'new-window': ('new_window', ()),
    'close': ('close_app', ()),
    'app-info': ('show_details', ()),
    'add-to-taskbar': ('set_favorite', (True,)),
    'remove-from-taskbar': ('set_favorite', (False,)),
    'uninstall': ('uninstall', ()),
}


def app_sort_key(name):
    return name.casefold()


def _compare(a, b):
    return (a > b) - (a < b)


def _compare_names(a, b, *_args):
    return _compare(app_sort_key(a.display_name), app_sort_key(b.display_name))


def _compare_sizes(a, b, *_args):
    return _compare((a.size is None, a.size or 0), (b.size is None, b.size or 0))


def format_app_size(size):
    return GLib.format_size(size) if size is not None else '—'


def collision_captions(names_and_sources):
    counts = Counter(name.casefold() for name, _source in names_and_sources)
    return [source if counts[name.casefold()] > 1 else '' for name, source in names_and_sources]


def filter_matches(name, query):
    return query.casefold() in name.casefold()


def _shell_menu_actions(state):
    if state is None:
        return set()
    running, favorite, _customized, removable, new_window, details, can_favorite = state
    actions = set()
    if can_favorite:
        actions.add('remove-from-taskbar' if favorite else 'add-to-taskbar')
    if running:
        actions.add('close')
    if new_window:
        actions.add('new-window')
    if details:
        actions.add('app-info')
    if removable:
        actions.add('uninstall')
    return actions


def app_menu_items(info, state=None):
    visible = {'open', 'storage'} | _shell_menu_actions(state)
    shortcuts = Gio.Menu()
    if isinstance(info, GioUnix.DesktopAppInfo):
        for action in info.list_actions():
            if action == 'new-window' and 'new-window' in visible:
                continue
            label = info.get_action_name(action)
            if not label:
                continue
            item = Gio.MenuItem.new(label.replace('_', '__'), None)
            item.set_action_and_target_value('apps-grid.launch-shortcut', GLib.Variant('s', action))
            shortcuts.append_item(item)
        if shortcuts.get_n_items():
            visible.add('shortcuts')
    if _editable(info):
        visible.update(('rename', 'change-icon'))
        if is_customized(info):
            visible.add('reset')

    menu = Gio.Menu()
    for rows in _MENU_SECTIONS:
        section = Gio.Menu()
        for name, label in rows:
            if name not in visible:
                continue
            item = (Gio.MenuItem.new_submenu(label, shortcuts) if name == 'shortcuts'
                    else Gio.MenuItem.new(label, f'apps-grid.{name}'))
            section.append_item(item)
        if section.get_n_items():
            menu.append_section(None, section)
    return menu


def _editable(info):
    return isinstance(info, GioUnix.DesktopAppInfo) and bool(info.get_id() and info.get_filename())


def _folder_write_shortcut(key, modifiers):
    key = Gdk.keyval_to_lower(key)
    control, shift = Gdk.ModifierType.CONTROL_MASK, Gdk.ModifierType.SHIFT_MASK
    return ((key in (Gdk.KEY_Delete, Gdk.KEY_KP_Delete) and modifiers in (0, shift))
            or (key == Gdk.KEY_v and modifiers == control)
            or (key in (Gdk.KEY_Insert, Gdk.KEY_KP_Insert) and modifiers == shift)
            or (key == Gdk.KEY_n and modifiers == control | shift))


def _reject_drop(_target, drop, _x, _y):
    drop.finish(Gdk.DragAction(0))
    return True


GENERIC_APP_ICON = 'application-x-executable'


def app_icon(icon, has_icon=None):
    """The app's own icon, or the generic one when the theme can't resolve it.

    Never append the generic name to the app's ThemedIcon: GTK tries every name in a theme before the next
    theme, so the current theme's generic icon would win over the app's icon in hicolor.
    """
    if icon is None:
        return Gio.ThemedIcon.new(GENERIC_APP_ICON)
    if isinstance(icon, Gio.ThemedIcon) and has_icon is not None and not has_icon(icon):
        return Gio.ThemedIcon.new(GENERIC_APP_ICON)
    return icon


def _theme_has_icon(widget):
    theme = Gtk.IconTheme.get_for_display(widget.get_display())
    return theme.has_gicon


def _click_settings():
    source = Gio.SettingsSchemaSource.get_default()
    schema = source.lookup('org.gnome.nautilus.preferences', True) if source is not None else None
    if schema is not None and schema.has_key('click-policy'):
        return Gio.Settings.new_full(schema, None, None)
    return None


def _launch(info, context, cancellable, callback):
    def ready(source, result):
        try:
            success = source.launch_uris_finish(result)
        except GLib.Error:
            success = False
        callback(success)

    info.launch_uris_async([], context, cancellable, ready)


class _AppItem(GObject.Object):
    __gtype_name__ = 'AndromedaFilesAppItem'
    size_text = GObject.Property(type=str, default='—')

    def __init__(self, info, name, caption, details=None, size=None):
        super().__init__()
        self.info, self.display_name, self.caption = info, name, caption
        self.details = details if details is not None else _app_details(info, info.get_id())
        self.kind = 'Flatpak app' if self.details.get('flatpak_id') else 'System app'
        self.size = size
        if size is not None:
            self.size_text = format_app_size(size)

    def set_size(self, size):
        self.size = size
        self.size_text = format_app_size(size)


class _AppCell(Gtk.Box):
    __gtype_name__ = 'AndromedaFilesAppCell'

    def __init__(self):
        super().__init__(orientation=Gtk.Orientation.VERTICAL, spacing=4, valign=Gtk.Align.START)
        self.item = None
        self.icon = Gtk.Image(pixel_size=64)
        self.name_label = Gtk.Label(justify=Gtk.Justification.CENTER, lines=2, wrap=True,
                                    wrap_mode=Pango.WrapMode.WORD_CHAR, ellipsize=Pango.EllipsizeMode.MIDDLE,
                                    width_chars=12, max_width_chars=12)
        self.source_label = Gtk.Label()
        self.source_label.add_css_class('caption')
        self.source_label.add_css_class('dim-label')
        for child in (self.icon, self.name_label, self.source_label):
            self.append(child)

    def bind(self, item):
        self.item = item
        self.icon.set_from_gicon(app_icon(item.info.get_icon(), _theme_has_icon(self.icon)))
        self.name_label.set_label(item.display_name)
        self.source_label.set_label(item.caption)
        self.source_label.set_visible(bool(item.caption))

    def unbind(self):
        self.item = None


class _AppListCell(Gtk.Box):
    __gtype_name__ = 'AndromedaFilesAppListCell'

    def __init__(self, field):
        super().__init__(spacing=8)
        self.field, self.item, self.size_binding = field, None, None
        self.label = Gtk.Label(hexpand=True, xalign=1 if field == 'size' else 0)
        if field == 'name':
            self.icon = Gtk.Image(pixel_size=24)
            self.append(self.icon)
            self.label.set_ellipsize(Pango.EllipsizeMode.END)
        self.append(self.label)

    def bind(self, item):
        self.item = item
        if self.field == 'name':
            self.icon.set_from_gicon(app_icon(item.info.get_icon(), _theme_has_icon(self.icon)))
            self.label.set_label(item.display_name)
        elif self.field == 'kind':
            self.label.set_label(item.kind)
        else:
            self.size_binding = item.bind_property('size-text', self.label, 'label', GObject.BindingFlags.SYNC_CREATE)

    def unbind(self):
        if self.size_binding is not None:
            self.size_binding.unbind()
            self.size_binding = None
        self.item = None


class AppsGridPage(Adw.Bin):
    __gtype_name__ = 'AndromedaFilesAppsGridPage'

    def __init__(self, *, launcher=_launch, data_dir=None, icon_dialog=None):
        """The launcher receives (app_info, launch_context, cancellable, on_success_or_failure)."""
        super().__init__()
        self._launcher = launcher
        self._overrides = AppOverrides(data_dir)
        self._icon_dialog = icon_dialog or Gtk.FileDialog
        self._signals = Signals()
        self._menu_signals = Signals()
        self._proxy = AppsProxy()
        self._uninstalled = set()
        self._lifetime = None
        self._mode = GRID_MODE
        self._view = None
        self._selected_app_id = None
        self._list_sort = ('Name', Gtk.SortType.ASCENDING)
        self._size_cache = {}
        self._sizes_idle = self._resort_idle = 0
        self._size_request = None
        self._refresh_idle = self._menu_close_idle = 0
        self._customize_idle = 0
        self._popover = None
        self._app_states = {}
        self._state_requests = {}
        self._css = Gtk.CssProvider()
        self._css.load_from_string(_VIEW_STYLE)

    def do_map(self):
        self.start()
        Adw.Bin.do_map(self)

    def do_unmap(self):
        Adw.Bin.do_unmap(self)
        self.stop()

    def focus_content(self, focus):
        if self._view is None:
            return
        if self._search.get_search_mode():
            target = self._entry
        else:
            target = self._view if self._stack.get_visible_child() == self._scroll else self._empty
        if not target.get_mapped() or (focus is not None and (focus == target or focus.is_ancestor(target))):
            return
        if target == self._view:
            self._focus_view(self._selection.get_selected())
        else:
            target.grab_focus()

    def _focus_view(self, position):
        position = 0 if position == Gtk.INVALID_LIST_POSITION else position
        if self._view == self._grid:
            self._grid.scroll_to(position, Gtk.ListScrollFlags.FOCUS, None)
        else:
            self._list.scroll_to(position, None, Gtk.ListScrollFlags.FOCUS, None)
        # FOCUS only moves keyboard focus if GTK still considers it inside the view.
        self._view.grab_focus()

    def set_mode(self, mode):
        if mode == self._mode:
            return
        self._mode = mode
        if self._lifetime is not None:
            self._swap_view()

    def _swap_view(self):
        root = self.get_root()
        focus = root.get_focus() if root is not None else None
        restore_focus = (self._view is not None and focus is not None
                         and (focus == self._view or focus.is_ancestor(self._view)))
        cell = self._cell_for_widget(focus) if restore_focus else None
        selected_id = self._selected_app_id
        focused_id = cell.item.details['id'] if cell is not None and cell.item is not None else selected_id
        self._close_menu()
        if self._view is not None:
            self._view.remove_controller(self._context_click)
            self._view.remove_controller(self._menu_motion)
            self._view.set_model(None)
        list_mode = self._mode == LIST_MODE
        self._view = self._list if list_mode else self._grid
        self._selection.set_model(self._sorted if list_mode else self._filtered)
        self._restore_selection(selected_id)
        self._view.set_model(self._selection)
        self._view.add_controller(self._context_click)
        self._view.add_controller(self._menu_motion)
        self._scroll.set_policy(Gtk.PolicyType.AUTOMATIC if list_mode else Gtk.PolicyType.NEVER,
                                Gtk.PolicyType.AUTOMATIC)
        self._scroll.set_child(self._view)
        if restore_focus and self._selection.get_n_items():
            self._focus_view(self._app_position(focused_id))
        self._queue_sizes()

    @guarded
    def start(self):
        if self._lifetime is not None:
            return
        self._lifetime = Gio.Cancellable()
        Gtk.StyleContext.add_provider_for_display(self.get_display(), self._css,
                                                  Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION)
        self._entry = Gtk.SearchEntry(placeholder_text='Filter apps')
        self._search = Gtk.SearchBar(child=self._entry)
        self._search.connect_entry(self._entry)
        self._search.set_key_capture_widget(self)
        self._keys = Gtk.EventControllerKey(propagation_phase=Gtk.PropagationPhase.CAPTURE)
        self.add_controller(self._keys)
        self._unhandled_keys = Gtk.EventControllerKey()
        self.add_controller(self._unhandled_keys)
        # Nautilus exposes Paste as a managed shortcut even when the menu action
        # is disabled. Capture it at the window, including when its toolbar has focus.
        self._window_keys = Gtk.EventControllerKey(propagation_phase=Gtk.PropagationPhase.CAPTURE)
        self._keys_root = self.get_root()
        if self._keys_root is not None:
            self._keys_root.add_controller(self._window_keys)
            self._signals.connect(self._keys_root, 'notify::focus-widget', self._prefetch_focused_state)
        self._drop_target = Gtk.DropTargetAsync.new(None, Gdk.DragAction.COPY | Gdk.DragAction.MOVE | Gdk.DragAction.LINK)
        self._drop_target.set_propagation_phase(Gtk.PropagationPhase.CAPTURE)
        self._signals.connect(self._drop_target, 'drag-enter', lambda *_args: Gdk.DragAction(0))
        self._signals.connect(self._drop_target, 'drag-motion', lambda *_args: Gdk.DragAction(0))
        self._signals.connect(self._drop_target, 'drop', _reject_drop)
        self.add_controller(self._drop_target)

        self._store = Gio.ListStore.new(_AppItem)
        self._filter = Gtk.CustomFilter.new(self._matches)
        self._filtered = Gtk.FilterListModel(model=self._store, filter=self._filter)
        self._selection = Gtk.SingleSelection(autoselect=False, can_unselect=True)
        self._signals.connect(self._selection, 'notify::selected-item', self._remember_selection)
        self._grid = Gtk.GridView(factory=self._factory(_AppCell), min_columns=1, max_columns=12)
        self._grid.add_css_class('andromeda-apps-grid')
        # Like Files' own list: columns resize by dragging their edges; headers don't reorder.
        self._list = Gtk.ColumnView(reorderable=False)
        self._list.add_css_class('andromeda-apps-list')
        self._size_sorter = Gtk.CustomSorter.new(_compare_sizes)
        for title, field, sorter in (('Name', 'name', Gtk.CustomSorter.new(_compare_names)),
                                     ('Kind', 'kind', None), ('Size', 'size', self._size_sorter)):
            column = Gtk.ColumnViewColumn(title=title, factory=self._factory(_AppListCell, field),
                                          expand=field == 'name', resizable=True, sorter=sorter)
            self._list.append_column(column)
            if title == self._list_sort[0]:
                self._list.sort_by_column(column, self._list_sort[1])
        self._sorted = Gtk.SortListModel(model=self._filtered, sorter=self._list.get_sorter())
        self._context_click = Gtk.GestureClick(button=Gdk.BUTTON_SECONDARY,
                                               propagation_phase=Gtk.PropagationPhase.CAPTURE)
        self._signals.connect(self._context_click, 'pressed', self._context_pressed)
        self._menu_motion = Gtk.EventControllerMotion(propagation_phase=Gtk.PropagationPhase.CAPTURE)
        for signal in ('enter', 'motion'):
            self._signals.connect(self._menu_motion, signal, self._prefetch_hovered_state)
        self._scroll = Gtk.ScrolledWindow()
        self._swap_view()
        # AdwStatusPage hands grab_focus() to its children and has none that take it.
        self._empty = Adw.Bin(child=Adw.StatusPage(title='No apps match'), focusable=True)
        self._stack = Gtk.Stack(vexpand=True)
        self._stack.add_child(self._scroll)
        self._stack.add_child(self._empty)
        content = Gtk.Box(orientation=Gtk.Orientation.VERTICAL)
        if banner := app_fixture_banner():
            content.append(banner)
        content.append(self._search)
        content.append(self._stack)
        self._toasts = Adw.ToastOverlay(child=content)
        self.set_child(self._toasts)

        self._signals.connect(self._keys, 'key-pressed', self._key_pressed)
        self._signals.connect(self._window_keys, 'key-pressed', self._window_key_pressed)
        self._signals.connect(self._unhandled_keys, 'key-pressed', self._unhandled_key_pressed)
        self._signals.connect(self._entry, 'changed', self._filter_changed)
        self._signals.connect(self._entry, 'activate', self._activate_selected)
        self._signals.connect(self._filtered, 'items-changed', self._update_empty)
        for view in (self._grid, self._list):
            self._signals.connect(view, 'activate', self._activate)
        actions = Gio.SimpleActionGroup()
        for name in ('open', 'rename', 'change-icon', 'reset', 'storage', 'launch-shortcut', *_SHELL_ACTIONS):
            parameter = GLib.VariantType.new('s') if name == 'launch-shortcut' else None
            action = Gio.SimpleAction.new(name, parameter)
            self._signals.connect(action, 'activate', self._activate_menu_action)
            actions.add_action(action)
        self.insert_action_group('apps-grid', actions)
        self._settings = _click_settings()
        if self._settings is not None:
            self._signals.connect(self._settings, 'changed::click-policy', self._sync_click_policy)
        self._sync_click_policy()
        self.refresh()
        self._monitor = Gio.AppInfoMonitor.get()
        self._signals.connect(self._monitor, 'changed', self._queue_refresh)
        self._proxy.start(self._shell_owner_changed, self._app_uninstalled, self._shell_state_changed)

    def stop(self):
        if self._lifetime is None:
            return
        if self._refresh_idle:
            GLib.source_remove(self._refresh_idle)
            self._refresh_idle = 0
        if self._customize_idle:
            GLib.source_remove(self._customize_idle)
            self._customize_idle = 0
        self._cancel_sizes()
        if self._resort_idle:
            GLib.source_remove(self._resort_idle)
            self._resort_idle = 0
        self._close_menu()
        self._clear_app_states()
        self._proxy.stop()
        self._lifetime.cancel()
        self._lifetime = None
        sorter = self._list.get_sorter()
        if column := sorter.get_primary_sort_column():
            self._list_sort = column.get_title(), sorter.get_primary_sort_order()
        self._view.set_model(None)
        Gtk.StyleContext.remove_provider_for_display(self.get_display(), self._css)
        self._signals.clear()
        self._monitor = None
        self.insert_action_group('apps-grid', None)
        self._search.set_key_capture_widget(None)
        self.remove_controller(self._keys)
        self.remove_controller(self._unhandled_keys)
        self.remove_controller(self._drop_target)
        if self._keys_root is not None:
            self._keys_root.remove_controller(self._window_keys)
        self._keys_root = self._window_keys = self._drop_target = None
        self._view.remove_controller(self._context_click)
        self._view.remove_controller(self._menu_motion)
        self._context_click = self._menu_motion = None
        self.set_child(None)
        self._filter.set_filter_func(None)
        self._settings = self._entry = self._search = self._keys = self._unhandled_keys = None
        self._store = self._filter = self._filtered = self._selection = self._sorted = self._size_sorter = None
        self._grid = self._list = self._view = None
        self._scroll = self._empty = self._stack = self._toasts = None

    def _cancel_sizes(self):
        if self._sizes_idle:
            GLib.source_remove(self._sizes_idle)
            self._sizes_idle = 0
        if self._size_request is not None:
            shared_helper().cancel(self._size_request)
            self._size_request = None

    def _queue_sizes(self):
        self._cancel_sizes()
        if self._mode == LIST_MODE:
            self._sizes_idle = GLib.idle_add(self._load_sizes)

    @guarded
    def _load_sizes(self):
        self._sizes_idle = 0
        pending = {}
        for item in self._filtered:
            app_id = item.details['id']
            if app_id and app_id not in self._size_cache:
                pending[app_id] = item
        if not pending:
            return GLib.SOURCE_REMOVE
        finished = False

        @guarded
        def received(reply):
            nonlocal finished
            if reply and 'app' in reply:
                app = reply['app']
                if item := pending.pop(app['id'], None):
                    size = app['size']
                    self._size_cache[app['id']] = item.details, size
                    item.set_size(size)
                    if size is not None and not self._resort_idle:
                        self._resort_idle = GLib.idle_add(self._resort_sizes)
            else:
                finished = True
                self._size_request = None

        request = shared_helper().request('app-sizes', received, apps=[item.details for item in pending.values()])
        if not finished:
            self._size_request = request
        return GLib.SOURCE_REMOVE

    @guarded
    def _resort_sizes(self):
        self._resort_idle = 0
        selected_id = self._selected_app_id
        self._size_sorter.changed(Gtk.SorterChange.DIFFERENT)
        self._restore_selection(selected_id)
        return GLib.SOURCE_REMOVE

    def _app_uninstalled(self, app_id):
        if self._lifetime is not None and self.get_mapped():
            # The Shell can signal before Gio notices the desktop entry was removed.
            self._uninstalled.add(app_id)
            self._queue_refresh()

    def _clear_app_states(self):
        app_ids = self._app_states.keys() | self._state_requests.keys()
        for request in self._state_requests.values():
            request.cancel()
        self._state_requests.clear()
        self._app_states.clear()
        return app_ids

    def _shell_owner_changed(self):
        for app_id in self._clear_app_states():
            self._prefetch_app_state(app_id)

    def _shell_state_changed(self, app_id):
        if app_id in self._app_states or app_id in self._state_requests:
            self._app_states.pop(app_id, None)
            if request := self._state_requests.pop(app_id, None):
                request.cancel()
            self._prefetch_app_state(app_id)

    def _prefetch_app_state(self, app_id):
        if (not app_id or self._lifetime is None or app_id in self._state_requests
                or app_id in self._app_states):
            return
        request = self._state_requests[app_id] = Gio.Cancellable()

        def ready(state):
            if self._state_requests.get(app_id) == request:
                del self._state_requests[app_id]
                self._app_states[app_id] = state

        self._proxy.get_app_state(app_id, request, ready)

    @guarded
    def _prefetch_focused_state(self, root, _property):
        focus = root.get_focus()
        if focus is not None and self._view is not None and focus.is_ancestor(self._view):
            if (cell := self._cell_for_widget(focus)) is not None and cell.item is not None:
                self._prefetch_app_state(cell.item.details['id'])

    @guarded
    def _prefetch_hovered_state(self, controller, x, y):
        view = controller.get_widget()
        if (cell := self._cell_for_widget(view.pick(x, y, Gtk.PickFlags.DEFAULT))) is not None and cell.item is not None:
            self._prefetch_app_state(cell.item.details['id'])

    def _queue_refresh(self, *_args):
        if not self._refresh_idle and self._lifetime is not None and self.get_mapped():
            self._refresh_idle = GLib.idle_add(self._run_refresh)

    @guarded
    def _run_refresh(self):
        self._refresh_idle = 0
        if self._lifetime is not None and self.get_mapped():
            watched = self._clear_app_states()
            self.refresh()
            if watched:
                for app_id in watched.intersection(item.details['id'] for item in self._store):
                    self._prefetch_app_state(app_id)
        return GLib.SOURCE_REMOVE

    def refresh(self):
        if self._lifetime is None:
            return
        # A closing menu can still own focus. Resolve its row before detaching it.
        root = self.get_root()
        focus = root.get_focus() if root is not None else None
        cell = self._cell_for_widget(focus)
        selected_id = self._selected_app_id
        selected_position = self._selection.get_selected()
        focused_id = cell.item.details['id'] if cell is not None and cell.item is not None else selected_id
        focused_position = self._app_position(focused_id) if cell is not None else selected_position
        self._close_menu()
        installed = _installed_apps()
        self._uninstalled.intersection_update(info.get_id() for info in installed)
        entries = []
        for info in installed:
            app_id = info.get_id()
            if app_id in self._uninstalled:
                continue
            if _editable(info) and info.get_boolean(CUSTOM):
                try:
                    updated = self._overrides.resync(app_id, info.get_filename())
                    if updated:
                        info = GioUnix.DesktopAppInfo.new_from_filename(updated) or info
                except (OSError, GLib.Error, ValueError) as error:
                    log_once(error)
            entries.append((info.get_display_name(), info, _app_details(info, app_id)))
        entries.sort(key=lambda entry: app_sort_key(entry[0]))
        captions = collision_captions([(name, 'Flatpak' if details.get('flatpak_id') else 'System')
                                       for name, _info, details in entries])
        cache = {}
        items = []
        for (name, info, details), caption in zip(entries, captions):
            app_id = details['id']
            previous, size = self._size_cache.get(app_id, (None, None))
            if previous == details:
                cache[app_id] = previous, size
            items.append(_AppItem(info, name, caption, details, size if app_id in cache else None))
        self._size_cache = cache
        self._store.splice(0, self._store.get_n_items(), items)
        self._update_empty()
        if selected_id is not None and any(item.details['id'] == selected_id for item in items):
            self._restore_selection(selected_id)
        else:
            # When an app is removed, keep the selection on the nearest remaining row.
            self._restore_selection(None, selected_position)
        if cell is not None or focus in (self._view, self._empty):
            if self._selection.get_n_items():
                self._focus_view(self._app_position(focused_id, focused_position))
            else:
                self._empty.grab_focus()

    def _remember_selection(self, selection, _property):
        item = selection.get_selected_item()
        self._selected_app_id = item.details['id'] if item is not None else None

    def _restore_selection(self, app_id, fallback=Gtk.INVALID_LIST_POSITION):
        position = self._app_position(app_id, fallback)
        self._selection.set_selected(position)
        if position == Gtk.INVALID_LIST_POSITION:
            # Remember a filtered-out app so clearing the filter can select it again.
            self._selected_app_id = app_id

    def _app_position(self, app_id, fallback=Gtk.INVALID_LIST_POSITION):
        model = self._selection.get_model()
        count = model.get_n_items()
        if app_id is not None:
            for position in range(count):
                if model.get_item(position).details['id'] == app_id:
                    return position
        return min(fallback, count - 1) if count and fallback != Gtk.INVALID_LIST_POSITION else Gtk.INVALID_LIST_POSITION

    def customize_app(self, app_id, action):
        if self._entry.get_text():
            self._entry.set_text('')
        self._search.set_search_mode(False)
        position = self._app_position(app_id)
        if position == Gtk.INVALID_LIST_POSITION:
            return False
        self._selection.set_selected(position)
        self._focus_view(position)
        self._queue_customize(action, self._selection.get_selected_item())
        return True

    def _factory(self, cell_type, *args):
        factory = Gtk.SignalListItemFactory()
        self._signals.connect(factory, 'setup', self._setup_cell, cell_type, args)
        self._signals.connect(factory, 'bind', self._bind_cell)
        self._signals.connect(factory, 'unbind', self._unbind_cell)
        return factory

    @staticmethod
    def _setup_cell(_factory, list_item, cell_type, args):
        list_item.set_child(cell_type(*args))

    @staticmethod
    def _bind_cell(_factory, list_item):
        list_item.get_child().bind(list_item.get_item())

    def _unbind_cell(self, _factory, list_item):
        cell = list_item.get_child()
        if self._popover is not None and self._popover.get_parent() == cell:
            self._close_menu()
        cell.unbind()

    def _cell_for_widget(self, widget):
        while widget is not None and widget != self._view:
            if isinstance(widget, (_AppCell, _AppListCell)):
                return widget
            child = widget.get_first_child()
            if isinstance(child, (_AppCell, _AppListCell)):
                return child
            # ColumnView adds a cell wrapper between the focusable row and our content.
            if child is not None and isinstance(cell := child.get_first_child(), _AppListCell):
                return cell
            widget = widget.get_parent()
        return None

    @staticmethod
    def _row_for_cell(cell):
        parent = cell.get_parent()
        return parent.get_parent() if parent is not None and isinstance(cell, _AppListCell) else parent

    @guarded
    def _context_pressed(self, gesture, _presses, x, y):
        cell = self._cell_for_widget(self._view.pick(x, y, Gtk.PickFlags.DEFAULT))
        if cell is not None:
            ok, bounds = cell.compute_bounds(self._view)
            if ok and self._show_menu(cell, round(x - bounds.get_x()), round(y - bounds.get_y())):
                gesture.set_state(Gtk.EventSequenceState.CLAIMED)

    def _window_key_pressed(self, _controller, key, _code, state):
        dialog = getattr(self._keys_root, 'get_visible_dialog', None)
        return (self.get_mapped() and (dialog is None or dialog() is None)
                and _folder_write_shortcut(key, state & Gtk.accelerator_get_default_mod_mask()))

    @guarded
    def _key_pressed(self, _controller, key, _code, state):
        modifiers = state & Gtk.accelerator_get_default_mod_mask()
        if key == Gdk.KEY_F2 and not modifiers:
            cell = self._cell_for_widget(self.get_root().get_focus())
            if cell is not None and cell.item is not None and _editable(cell.item.info):
                self._restore_selection(cell.item.details['id'])
                self._queue_customize('rename', cell.item)
            return True
        if ((key == Gdk.KEY_Menu and not modifiers)
                or (key == Gdk.KEY_F10 and modifiers == Gdk.ModifierType.SHIFT_MASK)):
            cell = self._cell_for_widget(self.get_root().get_focus())
            return self._show_menu(cell)
        if Gdk.keyval_to_lower(key) == Gdk.KEY_f and modifiers == Gdk.ModifierType.CONTROL_MASK:
            self._search.set_search_mode(True)
            self._entry.grab_focus()
            return True
        return False

    def _unhandled_key_pressed(self, _controller, key, _code, state):
        # The filter entry closes itself on Escape. This is Escape from the grid or the empty page.
        if (key == Gdk.KEY_Escape and not state & Gtk.accelerator_get_default_mod_mask()
                and self._search.get_search_mode()):
            self._search.set_search_mode(False)
            self.focus_content(self.get_root().get_focus())
            return True
        return False

    def _matches(self, item, *_args):
        return filter_matches(item.display_name, self._entry.get_text())

    def _filter_changed(self, _entry):
        selected_id = self._selected_app_id
        self._close_menu()
        self._filter.changed(Gtk.FilterChange.DIFFERENT)
        self._restore_selection(selected_id)

    def _update_empty(self, *_args):
        self._stack.set_visible_child(self._scroll if self._filtered.get_n_items() else self._empty)
        self._queue_sizes()

    def _sync_click_policy(self, *_args):
        single = self._settings is not None and self._settings.get_string('click-policy') == 'single'
        for view in (self._grid, self._list):
            view.set_single_click_activate(single)

    def _activate_selected(self, _entry):
        self._activate(self._view, self._selection.get_selected())

    @guarded
    def _activate(self, _view, position):
        item = self._selection.get_item(position)
        if item is not None:
            self._open_app(item)

    def _open_app(self, item):
        cancellable = self._lifetime

        def ready(success):
            if not success and not cancellable.is_cancelled():
                self._toasts.add_toast(Adw.Toast.new(f"Couldn't open {item.display_name}"))

        context = self.get_display().get_app_launch_context()
        try:
            self._launcher(item.info, context, cancellable, ready)
        except GLib.Error:
            ready(False)

    def _show_menu(self, cell, x=None, y=None):
        if cell is None or cell.item is None:
            return False
        self._close_menu()
        app_id = cell.item.details['id']
        self._restore_selection(app_id)
        self._row_for_cell(cell).grab_focus()
        # A cold lookup warms the next opening. Keep this menu stable while it owns focus.
        state = self._app_states.get(app_id)
        if state is None:
            self._app_states.pop(app_id, None)
        self._prefetch_app_state(app_id)
        menu = app_menu_items(cell.item.info, state)
        popover = Gtk.PopoverMenu.new_from_model(menu)
        popover._shell_actions = _shell_menu_actions(state)
        popover.set_parent(cell)
        if x is not None:
            anchor = Gdk.Rectangle()
            anchor.x, anchor.y, anchor.width, anchor.height = x, y, 1, 1
            popover.set_pointing_to(anchor)
        self._popover = popover
        self._menu_signals.connect(popover, 'closed', self._menu_closed)
        place_item_menu(popover)
        popover.popup()
        return True

    def _close_menu(self):
        if self._menu_close_idle:
            GLib.source_remove(self._menu_close_idle)
            self._menu_close_idle = 0
        popover, self._popover = self._popover, None
        if popover is not None:
            self._menu_signals.clear()
            if popover.get_visible():
                popover.popdown()
            if popover.get_parent() is not None:
                self._restore_menu_focus(popover)
                popover.unparent()

    def _restore_menu_focus(self, popover):
        root = self.get_root()
        focus = root.get_focus() if root is not None else None
        if focus is not None and (focus == popover or focus.is_ancestor(popover)):
            # GTK's popdown tries the non-focusable anchor. Grab its row while it
            # is still attached, before GtkWindow's after-paint focus fallback.
            row = self._row_for_cell(popover.get_parent())
            if row is not None and row.get_mapped():
                row.grab_focus()

    def _restore_list_menu_focus(self, popover, app_id=None):
        view = self._list
        root = self.get_root()
        if root is None or view is None or self._view != view or not view.get_mapped():
            return
        focus = root.get_focus()
        in_menu = focus is not None and (focus == popover or focus.is_ancestor(popover))
        if focus is not None and not in_menu and focus != view and not focus.is_ancestor(view):
            return  # An outside click may already have moved focus to another control.
        cell = self._cell_for_widget(focus) if focus is not None and not in_menu and focus.get_mapped() else None
        selected = self._selection.get_selected_item()
        if selected is None and app_id is not None:
            if cell is not None and cell.item is not None and cell.item.details['id'] != app_id:
                return
            self._restore_selection(app_id)
            selected = self._selection.get_selected_item()
        if selected is None:
            return
        if cell is not None and cell.item == selected:
            return
        anchor = popover.get_parent()
        if anchor is None:
            # Resolve through the model after detaching, when scrolling can recycle cells.
            self._focus_view(self._selection.get_selected())
        elif anchor.item == selected:
            row = self._row_for_cell(anchor)
            if row is not None and row.get_mapped():
                row.grab_focus()

    @guarded
    def _menu_closed(self, popover):
        # GTK may close the popover before its model button activates the action.
        if self._popover is popover and not self._menu_close_idle:
            self._menu_close_idle = GLib.idle_add(self._finish_menu_close, popover)
            if isinstance(popover.get_parent(), _AppListCell):
                self._restore_list_menu_focus(popover)
            else:
                self._restore_menu_focus(popover)

    @guarded
    def _finish_menu_close(self, popover):
        self._menu_close_idle = 0
        if self._popover is popover:
            anchor = popover.get_parent()
            list_menu = isinstance(anchor, _AppListCell)
            app_id = anchor.item.details['id'] if list_menu and anchor.item is not None else None
            self._close_menu()
            if list_menu:
                # GtkPopover tries to focus its anchor after emitting "closed".
                self._restore_list_menu_focus(popover, app_id)
        return GLib.SOURCE_REMOVE

    @guarded
    def _activate_menu_action(self, action, value):
        popover = self._popover
        if popover is None:
            return
        item = popover.get_parent().item
        name = action.get_name()
        popover.popdown()
        if name == 'open':
            self._open_app(item)
        elif name == 'launch-shortcut':
            shortcut = value.get_string()
            if shortcut in item.info.list_actions():
                item.info.launch_action(shortcut, self.get_display().get_app_launch_context())
        elif name in _SHELL_ACTIONS:
            if name in popover._shell_actions:
                self._activate_shell_action(name, item.info.get_id())
        elif name == 'storage' and isinstance(parent := self.get_root(), Gtk.Window):
            drive = Drive('file:///', os_name(), uri='file:///', path='/')
            present_storage(parent, drive, settings=Settings(), initial_page='apps')
        elif name in ('rename', 'change-icon', 'reset') and _editable(item.info):
            self._queue_customize(name, item)

    def _activate_shell_action(self, name, app_id):
        method, args = _SHELL_ACTIONS[name]
        cancellable = self._lifetime

        def ready(ok):
            if not ok and not cancellable.is_cancelled():
                message = 'Could not request uninstall' if name == 'uninstall' else 'Could not complete the app action'
                self._toasts.add_toast(Adw.Toast.new(message))

        getattr(self._proxy, method)(app_id, *args, cancellable, ready)

    def _queue_customize(self, action, item):
        if self._customize_idle:
            GLib.source_remove(self._customize_idle)
        self._customize_idle = GLib.idle_add(self._customize, action, item)

    @guarded
    def _customize(self, action, item):
        self._customize_idle = 0
        self._close_menu()
        if action == 'rename':
            self._rename(item)
        elif action == 'change-icon':
            self._choose_icon(item)
        else:
            try:
                self._overrides.reset(item.info.get_id(), item.info.get_filename())
            except (OSError, GLib.Error, ValueError) as error:
                self._customization_error('Could not reset the app', error)
        return GLib.SOURCE_REMOVE

    def _customization_error(self, message, error):
        detail = error.message if isinstance(error, GLib.Error) else str(error)
        self._toasts.add_toast(Adw.Toast.new(f'{message}. {detail}'))

    def _rename(self, item):
        lifetime = self._lifetime
        alert = Adw.AlertDialog(heading='Rename App')
        entry = Gtk.Entry(text=item.display_name, activates_default=True)
        entry.update_property([Gtk.AccessibleProperty.LABEL], ['App name'])
        alert.set_extra_child(entry)
        alert.add_response('cancel', 'Cancel')
        alert.add_response('rename', 'Rename')
        alert.set_close_response('cancel')
        alert.set_default_response('rename')
        alert.set_response_appearance('rename', Adw.ResponseAppearance.SUGGESTED)

        def update_response(_entry):
            try:
                validate_name(entry.get_text())
            except ValueError:
                alert.set_response_enabled('rename', False)
            else:
                alert.set_response_enabled('rename', True)

        @guarded
        def chosen(dialog, result, _data):
            entry.disconnect(handler)
            if lifetime.is_cancelled() or dialog.choose_finish(result) != 'rename':
                return
            try:
                self._overrides.change(item.info.get_id(), source_filename(item.info), name=entry.get_text())
            except (OSError, GLib.Error, ValueError) as error:
                self._customization_error('Could not rename the app', error)

        handler = entry.connect('changed', update_response)
        update_response(entry)
        # The embedded sheet maps its content on a later frame. Give Adw the
        # entry's focusable delegate to focus when the sheet opens.
        alert.set_focus(entry.get_delegate())
        entry.select_region(0, -1)
        alert.choose(self, lifetime, chosen, None)

    def _choose_icon(self, item):
        parent, lifetime = self.get_root(), self._lifetime
        if not isinstance(parent, Gtk.Window):
            return
        dialog = self._icon_dialog()
        dialog.set_title('Change App Icon')
        images = Gtk.FileFilter(name='PNG, SVG, JPEG and WebP images')
        for extension in ICON_FORMATS:
            images.add_suffix(extension)
        filters = Gio.ListStore.new(Gtk.FileFilter)
        filters.append(images)
        dialog.set_filters(filters)
        dialog.set_default_filter(images)

        @guarded
        def chosen(source, result, _data):
            if lifetime.is_cancelled():
                return
            try:
                file = source.open_finish(result)
            except GLib.Error as error:
                if not any(error.matches(Gtk.dialog_error_quark(), code)
                           for code in (Gtk.DialogError.DISMISSED, Gtk.DialogError.CANCELLED)):
                    self._customization_error('Could not choose an icon', error)
                return
            if file is not None:
                self._load_icon(item.info, file, lifetime)

        dialog.open(parent, lifetime, chosen, None)

    def _load_icon(self, info, file, lifetime):
        app_id, filename = info.get_id(), source_filename(info)
        overrides = self._overrides

        def load(task, _source, _data, token):
            try:
                image = validate_icon(file, token)
                if task.return_error_if_cancelled():
                    return
                overrides.change(app_id, filename, image=image)
            except (OSError, GLib.Error, ValueError) as error:
                detail = error.message if isinstance(error, GLib.Error) else str(error)
                task.return_value(GObject.Value(str, detail))
            else:
                task.return_value(GObject.Value(str, ''))

        @guarded
        def loaded(_source, task, _data):
            if not lifetime.is_cancelled():
                _, error = task.propagate_value()
                if error:
                    self._customization_error('Could not change the icon', error)

        task = Gio.Task.new(None, lifetime, loaded, None)
        task.run_in_thread(load)
