from dataclasses import dataclass
import re
from xml.etree import ElementTree

import gi

gi.require_version('Adw', '1')
gi.require_version('Gtk', '4.0')
from gi.repository import Adw, Gio, GLib, Gtk

from . import selectors as ui

ALLOWED_MAJORS = frozenset({51})


class GuardError(Exception):
    pass


def release_major(appdata):
    try:
        release = ElementTree.fromstring(appdata).find('.//release')
    except (ElementTree.ParseError, LookupError, ValueError):
        return None
    if release is None:
        return None
    version = re.fullmatch(r'([0-9]+)(?:\.[0-9]+)*(?:~[a-zA-Z0-9.]+)?', release.get('version', ''))
    return int(version[1]) if version else None


def installed_major():
    try:
        resource = Gio.resources_lookup_data(ui.APPDATA, Gio.ResourceLookupFlags.NONE)
    except GLib.Error:
        return None
    return release_major(resource.get_data())


def _require(widget, spec):
    if not ui.matches(widget, spec):
        label = spec.buildable_id or spec.gtype
        raise GuardError(f'missing or unexpected {label}')
    return widget


def _find(root, spec):
    return _require(ui.find(root, spec), spec)


@dataclass(frozen=True)
class WindowParts:
    tabs: object
    split: object
    sidebar_toolbar: object


def check_window(window, major):
    if major not in ALLOWED_MAJORS:
        raise GuardError(f'unsupported Files major version ({major if major is not None else "unknown"})')
    _require(window, ui.WINDOW)
    split = _find(window, ui.SPLIT_VIEW)
    tabs = _find(split, ui.TAB_VIEW)
    sidebar = _find(split, ui.SIDEBAR)
    sidebar_toolbar = _require(sidebar.get_parent(), ui.SIDEBAR_TOOLBAR)
    return WindowParts(tabs, split, sidebar_toolbar)


def check_slot(slot):
    _require(slot, ui.SLOT)
    for name in (ui.LOCATION, ui.SEARCH_VISIBLE, ui.ICON_NAME):
        if slot.find_property(name) is None:
            raise GuardError(f'missing slot property {name}')
    child = slot.get_child()
    return None if child is None else _require(child, ui.SLOT_STACK)


def check_path_bar(window):
    toolbar = _find(window, ui.TOOLBAR)
    if toolbar.find_property(ui.TOOLBAR_SLOT) is None:
        raise GuardError('missing toolbar window-slot')
    bar = _find(toolbar, ui.PATH_BAR)
    scrollers = [child for child in ui.children(bar) if ui.matches(child, ui.PATH_BAR_SCROLLER)]
    if len(scrollers) != 1:
        raise GuardError('expected one path bar scroller')
    viewports = [child for child in ui.children(scrollers[0]) if ui.matches(child, ui.PATH_BAR_VIEWPORT)]
    if len(viewports) != 1:
        raise GuardError('expected one path bar viewport')
    return toolbar, _require(viewports[0].get_child(), ui.PATH_BAR_BOX)


@dataclass(frozen=True)
class PathCrumb:
    container: object
    separator: object
    body: object
    label: object
    image: object


def path_bar_crumbs(box):
    # Nautilus 51.1 puts the separator beside the button for plain folders.
    containers = tuple(ui.children(box))
    crumbs = []
    for index, container in enumerate(containers):
        parts = tuple(ui.children(_require(container, ui.PATH_BAR_BOX)))
        if len(parts) not in (1, 2):
            raise GuardError('unexpected path bar crumb container')
        separator = _require(parts[0], ui.PATH_BAR_LABEL) if len(parts) == 2 else None
        if separator is not None and separator.get_label() != '/':
            raise GuardError('unexpected path bar separator')
        button = _require(parts[-1], ui.PATH_BAR_BUTTON)
        current = index == len(containers) - 1
        if (not button.has_css_class(ui.PATH_BUTTON_CLASS)
                or button.has_css_class(ui.CURRENT_CRUMB_CLASS) != current
                or (button.get_action_name() == ui.EDIT_LOCATION) != current):
            raise GuardError('unexpected path bar button')
        body = _require(button.get_child(), ui.PATH_BAR_BOX)
        content = tuple(ui.children(body))
        if len(content) != (1 if separator is not None else 2):
            raise GuardError('unexpected path bar crumb contents')
        label = _require(content[-1], ui.PATH_BAR_LABEL)
        image = _require(content[0], ui.PATH_BAR_IMAGE) if separator is None else None
        crumbs.append(PathCrumb(container, separator, body, label, image))
    return crumbs


@dataclass(frozen=True)
class ViewControlsParts:
    controls: object
    button: object
    menu: object


def _view_controls(window, spec):
    controls = _find(_find(window, spec), ui.VIEW_CONTROLS)
    button = _require(controls.get_child(), ui.VIEW_BUTTON)
    popover = button.get_popover()
    menu = popover.get_menu_model() if isinstance(popover, Gtk.PopoverMenu) else None
    if not isinstance(menu, Gio.Menu) or not menu.is_mutable():
        raise GuardError('missing mutable view options menu')
    return ViewControlsParts(controls, button, menu)


def check_column_switchers(window):
    parts = tuple(_view_controls(window, spec) for spec in (ui.TOOLBAR, ui.ACTION_BAR))
    for item in parts:
        _require(item.controls.get_parent(), ui.VIEW_CONTROLS_BOX)
    if not hasattr(Adw, 'ToggleGroup'):
        raise GuardError('missing AdwToggleGroup')
    return parts


def check_column_menus(window):
    menus = []
    for spec in (ui.TOOLBAR, ui.ACTION_BAR):
        try:
            menu = _view_controls(window, spec).menu
        except GuardError:
            continue
        if menu not in menus:
            menus.append(menu)
    if not menus:
        raise GuardError('missing stock view options menus')
    return menus


def check_column_stack(stack):
    _require(stack, ui.SLOT_STACK)
    return _require(stack.get_first_child(), ui.STOCK_SLOT_BOX)
