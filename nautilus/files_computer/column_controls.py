"""View switchers and shortcuts for the selected Files tab."""
import gi

gi.require_version('Adw', '1')
gi.require_version('Gtk', '4.0')
from gi.repository import Adw, Gio, GLib, Gtk

from . import guard, selectors as ui
from .callbacks import Signals, guarded
from .settings import COLUMNS_AUTO_FIT_KEY, COLUMNS_PREVIEW_KEY

ACTION = 'andromeda.columns'
ACCEL = '<Control>3'
RESET_WIDTHS = 'andromeda.reset-column-widths'
_MODES = {'grid': ui.GRID_MODE, 'list': ui.LIST_MODE}
_TOGGLES = (
    ('grid', 'Grid', 'view-grid-symbolic'),
    ('list', 'List', 'view-list-symbolic'),
    ('columns', 'Columns', 'view-dual-symbolic'),
)


def _append_column_options(menu):
    menu.append('Show Preview', f'andromeda.{COLUMNS_PREVIEW_KEY}')
    menu.append('Resize Columns to Fit Filenames', f'andromeda.{COLUMNS_AUTO_FIT_KEY}')
    menu.append('Reset Column Widths', RESET_WIDTHS)


class _Switcher:
    def __init__(self, parts, column_menu):
        self.parts = parts
        self.signals = Signals()
        self.syncing = False
        self.box = Gtk.Box(spacing=6, valign=Gtk.Align.CENTER)
        self.toggles = Adw.ToggleGroup()
        for name, label, icon in _TOGGLES:
            # Adw uses the label for accessibility even with an icon-only custom child.
            self.toggles.add(Adw.Toggle(name=name, label=label, tooltip=label,
                                        child=Gtk.Image.new_from_icon_name(icon)))
        self.box.append(self.toggles)
        self.options = Gtk.MenuButton(icon_name='view-more-symbolic', tooltip_text='View Options')
        self.options.update_property([Gtk.AccessibleProperty.LABEL], ['View Options'])
        self.box.append(self.options)
        self.stock_popover = Gtk.PopoverMenu.new_from_model(parts.menu)
        for name, label in (('zoom-out', 'Zoom Out'), ('zoom-in', 'Zoom In')):
            button = Gtk.Button(icon_name=f'{name}-symbolic', action_name=f'view.{name}', tooltip_text=label)
            button.add_css_class('flat')
            button.update_property([Gtk.AccessibleProperty.LABEL], [label])
            if not self.stock_popover.add_child(button, name):
                raise guard.GuardError(f'missing custom view options item {name}')
        self.column_popover = Gtk.PopoverMenu.new_from_model(column_menu)
        self.parent = None

    def patch(self, select_mode):
        controls, button = self.parts.controls, self.parts.button
        self.parent = controls.get_parent()
        self.button_visible = button.get_visible()
        self.box.set_visible(controls.get_visible())
        self.box.set_sensitive(button.get_sensitive())
        self.signals.connect(controls, 'notify::visible', self._visibility_changed)
        self.signals.connect(button, 'notify::sensitive', self._sensitivity_changed)
        self.signals.connect(self.toggles, 'notify::active-name', self._changed, select_mode)
        self.parent.insert_child_after(self.box, controls.get_prev_sibling())
        button.set_visible(False)

    @guarded
    def _visibility_changed(self, controls, _prop):
        self.box.set_visible(controls.get_visible())

    @guarded
    def _sensitivity_changed(self, button, _prop):
        self.box.set_sensitive(button.get_sensitive())

    @guarded
    def _changed(self, toggles, _prop, select_mode):
        if not self.syncing:
            select_mode(toggles.get_active_name())

    def sync(self, active, ready, mode):
        self.syncing = True
        try:
            self.toggles.get_toggle_by_name('columns').set_enabled(ready)
            name = 'columns' if active else next((name for name, value in _MODES.items() if value == mode), None)
            self.toggles.set_active_name(name)
            popover = self.column_popover if active else self.stock_popover
            if self.options.get_popover() != popover:
                self.options.set_popover(popover)
        finally:
            self.syncing = False

    def stop(self):
        self.signals.clear()
        self.options.set_popover(None)
        if self.parent is not None:
            if self.box.get_parent() == self.parent:
                self.parent.remove(self.box)
            self.parts.button.set_visible(self.button_visible)
            self.parent = None


class ColumnControls:
    def __init__(self, window, settings, select_mode, reset_widths):
        self.window = window.weak_ref()
        self.settings = settings
        self.select_mode = select_mode
        self.reset_widths = reset_widths
        self.signals = Signals()
        self.group = self.controller = self.action = None
        self.switchers = []
        self.sections = []
        self.fallback_options = None

    def _start(self, window):
        try:
            parts = guard.check_column_switchers(window)
            menu = Gio.Menu()
            menu.append('Show Hidden Files', ui.SHOW_HIDDEN_FILES)
            _append_column_options(menu)
            for item in parts:
                self.switchers.append(_Switcher(item, menu))
        except guard.GuardError:
            for switcher in self.switchers:
                switcher.stop()
            self.switchers.clear()
            menus = guard.check_column_menus(window)
        else:
            menus = ()

        self.group = Gio.SimpleActionGroup()
        self.action = Gio.SimpleAction.new_stateful('columns', None, GLib.Variant('b', False))
        self.signals.connect(self.action, 'change-state', self._change_state)
        self.group.add_action(self.action)
        for key in (COLUMNS_PREVIEW_KEY, COLUMNS_AUTO_FIT_KEY):
            action = self.settings.create_action(key)
            if action is not None:
                self.group.add_action(action)
        reset = Gio.SimpleAction.new('reset-column-widths', None)
        self.signals.connect(reset, 'activate', self._reset)
        self.group.add_action(reset)
        window.insert_action_group('andromeda', self.group)

        self.controller = Gtk.ShortcutController(propagation_phase=Gtk.PropagationPhase.CAPTURE)
        for trigger, mode in (('<Control>1', ui.LIST_MODE), ('<Control>2', ui.GRID_MODE)):
            self.controller.add_shortcut(Gtk.Shortcut.new(
                Gtk.ShortcutTrigger.parse_string(trigger), Gtk.CallbackAction.new(self._shortcut, mode)))
        self.controller.add_shortcut(Gtk.Shortcut.new(
            Gtk.ShortcutTrigger.parse_string(ACCEL), Gtk.NamedAction.new(ACTION)))
        window.add_controller(self.controller)
        for switcher in self.switchers:
            switcher.patch(self._select)
        if menus:
            self.fallback_options = Gio.Menu()
        for menu in menus:
            section = Gio.Menu()
            item = Gio.MenuItem.new('Columns', ACTION)
            item.set_attribute_value('accel', GLib.Variant('s', ACCEL))
            item.set_attribute_value('hidden-when', GLib.Variant('s', 'action-disabled'))
            section.append_item(item)
            section.append_section(None, self.fallback_options)
            self.sections.append((menu, section))
            menu.append_section(None, section)

    def show(self, active, ready, mode):
        if self.group is None:
            window = self.window()
            if window is None:
                return
            self._start(window)
        self.action.set_enabled(ready)
        self.action.set_state(GLib.Variant('b', active))
        self.group.lookup_action('reset-column-widths').set_enabled(active)
        if self.fallback_options is not None:
            populated = bool(self.fallback_options.get_n_items())
            if active and not populated:
                _append_column_options(self.fallback_options)
            elif populated and not active:
                self.fallback_options.remove_all()
        for switcher in self.switchers:
            switcher.sync(active, ready, mode)

    def _select(self, name):
        if name == 'columns':
            self.action.change_state(GLib.Variant('b', True))
        elif name in _MODES:
            self.select_mode(_MODES[name])

    @guarded
    def _shortcut(self, _widget, _args, mode):
        return self.select_mode(mode)

    @guarded
    def _change_state(self, action, value):
        if self.select_mode(None, value.get_boolean()):
            action.set_state(value)

    @guarded
    def _reset(self, _action, _parameter):
        self.reset_widths()

    def hide(self):
        for switcher in self.switchers:
            switcher.stop()
        self.switchers.clear()
        for menu, section in self.sections:
            for index in reversed(range(menu.get_n_items())):
                if menu.get_item_link(index, Gio.MENU_LINK_SECTION) == section:
                    menu.remove(index)
                    break
        self.sections.clear()
        self.fallback_options = None
        self.signals.clear()
        if self.group is not None:
            window = self.window()
            if window is not None:
                if self.controller is not None:
                    window.remove_controller(self.controller)
                window.insert_action_group('andromeda', None)
            self.group = self.controller = self.action = None
