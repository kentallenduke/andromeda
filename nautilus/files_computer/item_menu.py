import gi

gi.require_version('Gtk', '4.0')
from gi.repository import Gio, GLib, Gtk

from . import selectors as ui
from .callbacks import Signals, guarded, log_once
from .loader import loader


_OPEN_IN = ('view.open-item-new-tab', 'view.open-item-new-window', 'view.console')
_MORE = ('view.move-to', 'view.copy-to', 'view.star', 'view.unstar', 'view.send-email',
         'view.create-link-in-place', 'view.set-as-wallpaper')
_PROPERTIES = 'view.properties'
_BACKGROUND_PROPERTIES = 'view.current-directory-properties'
_SECTION = Gio.MENU_LINK_SECTION
_SUBMENU = Gio.MENU_LINK_SUBMENU
_STRING = GLib.VariantType.new('s')
_TARGETS = {*_OPEN_IN, *_MORE, _PROPERTIES}
# Nautilus 51.1 has a Star action, but its selection menu only has an Unstar row.
_REQUIRED = _TARGETS - {'view.star'}


def _action(model, index):
    value = model.get_item_attribute_value(index, Gio.MENU_ATTRIBUTE_ACTION, _STRING)
    return value.get_string() if value is not None else None


def _target_rows(model, parents=()):
    for index in range(model.get_n_items()):
        action = _action(model, index)
        if action in _TARGETS:
            yield action, parents, (model, index)
        # Stock targets are at most three links deep, in the two sections of Open.
        if len(parents) < 3:
            for link in (_SECTION, _SUBMENU):
                child = model.get_item_link(index, link)
                if child is not None:
                    yield from _target_rows(child, (*parents, (model, index, link)))


def rewrite_selection_menu(model, enabled):
    """Copy Nautilus 51.1's selection menu with the enabled Open in and More rows grouped."""
    for index in range(model.get_n_items()):
        if (model.get_item_link(index, _SECTION) is None
                or model.get_item_link(index, _SUBMENU) is not None or _action(model, index) is not None):
            return None

    locations = {}
    for action, parents, row in _target_rows(model):
        if action in locations or row[0].iterate_item_links(row[1]).next():
            return None
        links = (_SECTION, _SUBMENU, _SECTION) if action in _OPEN_IN else (_SECTION,)
        if tuple(link for _, _, link in parents) != links:
            return None
        locations[action] = parents, row
    if not _REQUIRED <= locations.keys():
        return None

    tab, window, console = (locations[name][0] for name in _OPEN_IN)
    move, copy = (locations[name][0] for name in _MORE[:2])
    file_actions = {locations[name][0] for name in _MORE[2:] if name in locations}
    properties = locations[_PROPERTIES][0]
    if (tab != window or tab[:2] != console[:2] or tab == console
            or move != copy or len(file_actions) != 1 or len({move, properties, *file_actions}) != 3):
        return None

    replacements, branches = {}, {}
    more = None
    for label, names in (('Open in', _OPEN_IN), ('More', _MORE)):
        group = {name: location for name, location in locations.items() if name in names}
        active = [name for name in names if name in group and enabled(name)]
        for name, (parents, row) in group.items():
            if active == [name]:
                continue
            replacements[row] = None
            for parent, index, link in parents:
                branches[parent, index] = link
        if len(active) <= 1:
            continue
        submenu = Gio.Menu()
        for name in active:
            submenu.append_item(Gio.MenuItem.new_from_model(*group[name][1]))
        entry = Gio.MenuItem.new_submenu(label, submenu)
        if names == _MORE:
            section = Gio.Menu()
            section.append_item(entry)
            more = Gio.MenuItem.new_section(None, section)
        else:
            _, first_row = next(iter(group.values()))
            replacements[first_row] = entry

    properties_section = properties[0][:2]

    def rebuild(source):
        result = Gio.Menu()
        for index in range(source.get_n_items()):
            key = source, index
            if more is not None and key == properties_section:
                result.append_item(more)
            if key in replacements:
                if (item := replacements[key]) is not None:
                    result.append_item(item)
                continue
            item = Gio.MenuItem.new_from_model(source, index)
            if (link := branches.get(key)) is not None:
                item.set_link(link, rebuild(source.get_item_link(index, link)))
            result.append_item(item)
        return result

    return rebuild(model)


def _is_selection(model):
    actions = set()
    for index in range(model.get_n_items()):
        actions.add(_action(model, index))
        if (section := model.get_item_link(index, _SECTION)) is not None:
            actions.update(_action(section, row) for row in range(section.get_n_items()))
    return _BACKGROUND_PROPERTIES not in actions and bool(actions & _TARGETS)


def _rewrite_for_view(model, view):
    get_group = getattr(view, 'get_action_group', None)
    if get_group is not None and (group := get_group('view')) is not None:
        return rewrite_selection_menu(model, lambda name: group.get_action_enabled(name.removeprefix('view.')))

    # GTK4 has no public action-group getter. GtkActionable resolves the same
    # view muxer as the popover and immediately reflects enabled state.
    probe = Gtk.Button(visible=False)
    probe.set_parent(view)
    try:
        def enabled(name):
            probe.set_action_name(name)
            return probe.get_sensitive()

        return rewrite_selection_menu(model, enabled)
    finally:
        probe.unparent()


def place_item_menu(menu):
    menu.set_position(Gtk.PositionType.RIGHT)
    menu.set_valign(Gtk.Align.START)
    menu.set_has_arrow(False)


class StockMenuPlacement:
    def __init__(self):
        self._stock = self._stock_children = self._view = self._view_children = None
        self._pending = None
        self._stock_signals = Signals()
        self._view_signals = Signals()
        self._menu_signals = Signals()

    @guarded
    def start(self, stock):
        if not loader.active:
            return
        if not ui.matches(stock, ui.STOCK_SLOT_BOX):
            log_once('leaving Files context menus stock (missing stock slot box)')
            return
        self._stock = stock.weak_ref()
        self._stock_children = stock.observe_children()
        self._stock_signals.connect(self._stock_children, 'items-changed', self.sync_view)
        self.sync_view()

    @guarded
    def sync_view(self, *_args):
        if not loader.active or self._stock is None:
            return
        view = ui.find(self._stock(), ui.FILES_VIEW)
        if view == (self._view() if self._view is not None else None):
            return
        self._stop_view()
        if view is not None:
            self._view = view.weak_ref()
            self._view_children = view.observe_children()
            self._view_signals.connect(self._view_children, 'items-changed', self._children_changed)

    @guarded
    def _children_changed(self, model, position, removed, added):
        if not loader.active:
            return
        if removed and self._pending is not None and self._pending() not in model:
            self._clear_pending()
        for index in range(position, position + added):
            child = model.get_item(index)
            if not isinstance(child, Gtk.Popover):
                continue
            if (not isinstance(child, Gtk.PopoverMenu) or child.get_mapped()
                    or child.get_menu_model() is not None or self._pending is not None):
                log_once('leaving Files context menu stock (unexpected popover at insertion)')
                continue
            self._pending = child.weak_ref()
            # Files parents the empty popover, sets its model and then calls popup().
            # Both signals must be connected in this emission, before parenting returns.
            self._menu_signals.connect(child, 'map', self._unexpected_map)
            self._menu_signals.connect(child, 'notify::menu-model', self._model_changed)

    @guarded
    def _model_changed(self, menu, _property):
        if self._pending is None or self._pending() != menu:
            return
        # This one-shot handler must be disconnected before set_menu_model notifies again.
        self._clear_pending()
        if not loader.active:
            return
        view = self._view() if self._view is not None else None
        model = menu.get_menu_model()
        if view is None or menu.get_mapped() or model is None or menu.get_parent() != view:
            log_once('leaving Files context menu stock (unexpected menu-model notification)')
            return
        place_item_menu(menu)
        if _is_selection(model):
            rewritten = _rewrite_for_view(model, view)
            if rewritten is not None:
                menu.set_menu_model(rewritten)
            else:
                log_once('leaving Files selection menu model stock (unexpected selection-menu layout)')

    @guarded
    def _unexpected_map(self, _menu):
        self._clear_pending()
        if loader.active:
            log_once('leaving Files context menu stock (mapped before menu-model notification)')

    def _clear_pending(self):
        self._menu_signals.clear()
        self._pending = None

    def _stop_view(self):
        self._clear_pending()
        self._view_signals.clear()
        self._view = self._view_children = None

    def stop(self):
        self._stop_view()
        self._stock_signals.clear()
        self._stock = self._stock_children = None
