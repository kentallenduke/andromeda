import gi

gi.require_version('Gdk', '4.0')
gi.require_version('Gtk', '4.0')
from gi.repository import Gdk, Gio, GLib, Gtk

from . import selectors as ui
from .bookmark_icons import BOOKMARK_ICONS_KEY, BookmarkIcons, is_symbolic_icon
from .callbacks import guarded, log_once
from .drives import SHOW_SYSTEM_KEY
from .settings import QUICK_SHARE_ENABLED_KEY

HIDDEN_KEY = 'files-sidebar-hidden'
APPS_TOGGLE_URI = 'apps:///'
SWOOP_SHARE_TOGGLE_URI = 'swoop-share:///'
LOCATIONS = (
    ('recent:///', 'show-recent', 'Show Recent'),
    ('starred:///', 'show-starred', 'Show Starred'),
    ('network:///', 'show-network', 'Show Network'),
    ('trash:///', 'show-trash', 'Show Trash'),
    (APPS_TOGGLE_URI, 'show-apps', 'Show Apps'),
    (SWOOP_SHARE_TOGGLE_URI, 'show-swoop-share', 'Show Swoop Share'),
)
TOGGLE_URIS = frozenset(uri for uri, _action, _label in LOCATIONS)
ACTION_GROUP = 'computer-sidebar'


def location_hidden(uri, hidden):
    return uri in TOGGLE_URIS and uri in hidden


def set_location_shown(hidden, uri, shown):
    if uri not in TOGGLE_URIS or location_hidden(uri, hidden) == (not shown):
        return hidden
    if shown:
        return [value for value in hidden if value != uri]
    return [*hidden, uri]


class _BookmarkRow:
    def __init__(self, row, changed):
        self.row = row.weak_ref()
        self.stock_icon = self.override = None
        self.handler = row.connect(f'notify::{ui.SIDEBAR_ICON}', changed)

    def sync(self, row, name):
        current = row.get_property(ui.SIDEBAR_ICON)
        # Nautilus binds its bookmark icon to the row and can update it after the rebuild.
        if self.override is None or current != self.override:
            self.stock_icon = current
        if name is None:
            self.override = None
        elif self.override is None or self.override.get_names()[0] != name:
            self.override = Gio.ThemedIcon.new(name)
        icon = self.override if self.override is not None else self.stock_icon
        if current != icon:
            with row.handler_block(self.handler):
                row.set_property(ui.SIDEBAR_ICON, icon)

    @guarded
    def stop(self):
        row = self.row()
        if row is not None:
            row.disconnect(self.handler)
            if self.override is not None and row.get_property(ui.SIDEBAR_ICON) == self.override:
                row.set_property(ui.SIDEBAR_ICON, self.stock_icon)


class SidebarCustomization:
    def __init__(self, row, settings, *, apps_available=False):
        self._row = row
        self._settings = settings
        self._apps_available = apps_available
        self._model = self._model_handler = None
        self._settings_handlers = []
        self._idle = 0
        self._hidden = {}
        self._bookmarks = {}
        self._previews = {}
        self._controllers = []
        self._actions = {}
        self._checks = self._popover = self._dialog = None

    def start(self, sidebar):
        try:
            list_box = ui.find(sidebar, ui.SIDEBAR_LIST)
            if list_box is None:
                raise ValueError('missing sidebar list')
            self._model = list_box.observe_children()
            self._sync_rows()
            self._model_handler = self._model.connect('items-changed', self._queue)
            for key in (HIDDEN_KEY, BOOKMARK_ICONS_KEY):
                self._settings_handlers.append(self._settings.connect_changed(key, self._queue))
            self._add_menu()
            self._settings_handlers.append(self._settings.connect_changed(QUICK_SHARE_ENABLED_KEY, self._sync_checks))
        except Exception as error:
            self._failed(error)

    def _failed(self, error):
        self.stop()
        log_once(f'leaving sidebar stock ({error})')

    @guarded
    def _queue(self, *_args):
        if self._model is not None and not self._idle:
            self._idle = GLib.idle_add(self._sync)

    @guarded
    def _sync(self):
        self._idle = 0
        try:
            self._sync_rows()
            self._sync_actions()
            if self._dialog is not None:
                self._dialog.refresh()
        except Exception as error:
            self._failed(error)
        return GLib.SOURCE_REMOVE

    def _sync_rows(self):
        # Check the entire list before writing to any row.
        rows = list(ui.sidebar_rows(self._model))
        if not rows:
            raise ValueError('no stock sidebar rows')
        hidden = set(self._settings.get(HIDDEN_KEY, []))
        icons = self._settings.get(BOOKMARK_ICONS_KEY, {})
        keep_hidden, keep_bookmarks = set(), set()
        previews = {}
        for row in rows:
            key, uri = hash(row), row.get_property(ui.SIDEBAR_URI)
            kind = ui.sidebar_place_type(row)
            if kind == ui.SIDEBAR_BUILT_IN and location_hidden(ui.sidebar_location_uri(uri), hidden):
                keep_hidden.add(key)
                if row.get_visible():
                    self._hidden[key] = row.weak_ref()
                    row.set_visible(False)
            if kind == ui.SIDEBAR_BOOKMARK and uri is not None:
                keep_bookmarks.add(key)
                state = self._bookmarks.get(key)
                if state is None or state.row() != row:
                    state = self._bookmarks[key] = _BookmarkRow(row, self._queue)
                name = icons.get(uri)
                state.sync(row, name if is_symbolic_icon(name) else None)
                previews[uri] = row.get_property(ui.SIDEBAR_LABEL), state.stock_icon
        for key in self._hidden.keys() - keep_hidden:
            self._restore_visibility(self._hidden.pop(key))
        for key in self._bookmarks.keys() - keep_bookmarks:
            self._bookmarks.pop(key).stop()
        self._previews = previews

    @staticmethod
    @guarded
    def _restore_visibility(ref):
        row = ref()
        if row is not None:
            row.set_visible(True)

    def _add_menu(self):
        menu = Gio.Menu()
        self._checks = Gio.Menu()
        group = Gio.SimpleActionGroup()
        for uri, name, _label in LOCATIONS:
            if uri == APPS_TOGGLE_URI and not self._apps_available:
                continue
            action = Gio.SimpleAction.new_stateful(name, None, GLib.Variant('b', True))
            action.set_enabled(self._settings.has_key(HIDDEN_KEY))
            action.connect('change-state', self._change_state, uri)
            group.add_action(action)
            self._actions[uri] = action
        show_system = self._settings.create_action(SHOW_SYSTEM_KEY)
        if show_system is not None:
            group.add_action(show_system)
        self._sync_checks()
        menu.append_section(None, self._checks)
        action = Gio.SimpleAction.new('bookmark-icons', None)
        action.set_enabled(self._settings.has_key(BOOKMARK_ICONS_KEY))
        action.connect('activate', self._show_bookmark_icons)
        group.add_action(action)
        menu.append('Bookmark icons…', f'{ACTION_GROUP}.bookmark-icons')
        self._sync_actions()
        self._row.insert_action_group(ACTION_GROUP, group)

        self._popover = Gtk.PopoverMenu.new_from_model(menu)
        self._popover.set_parent(self._row)
        secondary = Gtk.GestureClick(button=Gdk.BUTTON_SECONDARY, propagation_phase=Gtk.PropagationPhase.CAPTURE)
        secondary.connect('pressed', self._secondary_press)
        touch = Gtk.GestureLongPress(touch_only=True, propagation_phase=Gtk.PropagationPhase.CAPTURE)
        touch.connect('pressed', self._pointer_menu)
        keys = Gtk.EventControllerKey(propagation_phase=Gtk.PropagationPhase.CAPTURE)
        keys.connect('key-pressed', self._key_menu)
        for controller in (secondary, touch, keys):
            self._row.add_controller(controller)
            self._controllers.append(controller)

    @guarded
    def _sync_checks(self, *_args):
        quick_share_enabled = self._settings.get(QUICK_SHARE_ENABLED_KEY, False)
        self._checks.remove_all()
        for uri, name, label in LOCATIONS:
            if uri in self._actions and (uri != SWOOP_SHARE_TOGGLE_URI or quick_share_enabled):
                self._checks.append(label, f'{ACTION_GROUP}.{name}')
        if self._settings.has_key(SHOW_SYSTEM_KEY):
            self._checks.append('Show System Drives', f'{ACTION_GROUP}.{SHOW_SYSTEM_KEY}')

    def _sync_actions(self):
        hidden = self._settings.get(HIDDEN_KEY, [])
        for uri, action in self._actions.items():
            action.set_state(GLib.Variant('b', not location_hidden(uri, hidden)))

    @guarded
    def _change_state(self, _action, value, uri):
        hidden = self._settings.get(HIDDEN_KEY, [])
        self._settings.set(HIDDEN_KEY, set_location_shown(hidden, uri, value.get_boolean()))
        self._sync_actions()

    @guarded
    def _secondary_press(self, gesture, _presses, x, y):
        self._pointer_menu(gesture, x, y)

    @guarded
    def _pointer_menu(self, gesture, x, y):
        gesture.set_state(Gtk.EventSequenceState.CLAIMED)
        anchor = Gdk.Rectangle()
        anchor.x, anchor.y, anchor.width, anchor.height = round(x), round(y), 1, 1
        self._popover.set_pointing_to(anchor)
        self._popover.popup()

    @guarded
    def _key_menu(self, _controller, key, _code, state):
        if key == Gdk.KEY_Menu or (key == Gdk.KEY_F10 and state & Gdk.ModifierType.SHIFT_MASK):
            self._popover.set_pointing_to(None)
            self._popover.popup()
            return True
        return False

    @guarded
    def _show_bookmark_icons(self, *_args):
        if self._dialog is None:
            self._dialog = BookmarkIcons(self._settings, self._bookmark_preview, self._dialog_closed)
        self._dialog.present(self._row.get_root())

    def _bookmark_preview(self, uri):
        return self._previews.get(uri, (None, None))

    def _dialog_closed(self):
        self._dialog = None

    @guarded
    def stop(self):
        if self._idle:
            GLib.source_remove(self._idle)
            self._idle = 0
        if self._model_handler is not None:
            self._model.disconnect(self._model_handler)
            self._model_handler = None
        self._model = None
        for handler in self._settings_handlers:
            self._settings.disconnect(handler)
        self._settings_handlers.clear()
        for ref in self._hidden.values():
            self._restore_visibility(ref)
        self._hidden.clear()
        for state in self._bookmarks.values():
            state.stop()
        self._bookmarks.clear()
        self._previews.clear()

        if self._dialog is not None:
            dialog, self._dialog = self._dialog, None
            dialog.stop()
        if self._popover is not None:
            self._popover.popdown()
            self._popover.unparent()
            self._popover = None
        for controller in self._controllers:
            self._row.remove_controller(controller)
        self._controllers.clear()
        self._row.insert_action_group(ACTION_GROUP, None)
        self._actions.clear()
        self._checks = None
