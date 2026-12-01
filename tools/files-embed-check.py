"""In-process integration check installed by files-nested.sh."""
from dataclasses import replace
import hashlib
import json
from math import ceil
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import traceback
from types import SimpleNamespace
from unittest.mock import Mock, patch
from zipfile import ZipFile

import gi

gi.require_version('Adw', '1')
gi.require_version('Gdk', '4.0')
gi.require_version('GioUnix', '2.0')
gi.require_version('Graphene', '1.0')
gi.require_version('Gtk', '4.0')
gi.require_version('Nautilus', '4.1')
from gi.repository import Adw, Gdk, Gio, GioUnix, GLib, GObject, Graphene, Gtk, Nautilus

from files_computer import about, app_overrides, apps_page, callbacks, column_controls, columns, embed, guard, selectors as ui
from files_computer.apps import APPS_TITLE, AppsPage
from files_computer.apps_fixture import APPS, REMOVABLE_ID, SYSTEM_ID, UNKNOWN_ID
from files_computer.apps_proxy import BUS_NAME as APPS_BUS, OBJECT_PATH as APPS_PATH
from files_computer.bookmark_icons import BOOKMARK_ICONS_KEY
from files_computer.column_operations import (
    _CLIPBOARD_MIME, clipboard_payload, file_list_provider, stock_item_uri, stock_selection_model,
)
from files_computer.drives import Drive, Group, SHOW_SYSTEM_KEY, disk_line
from files_computer.page import ComputerPage
from files_computer.embed import APP_CUSTOMIZE_ACTION, APPS_PAGE_NAME, COMPUTER_URI, ON_LAUNCH_KEY, PAGE_NAME, SIDEBAR_CLASS
from files_computer.loader import loader
from files_computer.quick_share import INBOX_FILE, InboxDialog
from files_computer.settings import ENABLED_KEY, OPEN_FOLDERS_DOUBLE_CLICK_KEY, QUICK_SHARE_SEEN_KEY, Settings
from files_computer.sidebar import ACTION_GROUP, APPS_TOGGLE_URI, HIDDEN_KEY
from files_computer.space_map import SPACE_MAP_TITLE, SpaceMapPage
from files_computer.storage import STORAGE_ACTION, StorageDialog

TRASH_URI = 'trash:///'
BOOKMARK_ICON = 'starred-symbolic'
PREVIEW_TEXT = 'Andromeda Columns preview fixture.\n'
PREVIEW_NAME = 'Andromeda Columns preview fixture.txt'
PREVIEW_IMAGE = 'Preview image.png'
PREVIEW_FOLDER = 'Preview folder'
COLUMNS_FIXTURE = ('Columns fixture', 'First', 'Second', 'Third')
COLUMNS_BACKGROUND_ITEM = 'Columns fixture extension action'
ITEM_MENU_ROWS = 160
LAPTOP_HOSTNAME = 'Files test laptop'
LAPTOP_PROPERTIES = {'PrettyHostname': LAPTOP_HOSTNAME, 'IconName': 'computer-laptop', 'Chassis': 'laptop',
                     'HardwareVendor': 'Dell Inc.', 'HardwareModel': 'XPS 13 DX13260'}


def _windows(app):
    return (window for window in app.get_windows() if ui.matches(window, ui.WINDOW))


def _window(app):
    return next(_windows(app), None)


def _selected(tabs):
    page = tabs.get_selected_page() if tabs is not None else None
    return page.get_child() if page is not None else None


def _visible(slot):
    return slot.get_child().get_visible_child() if slot is not None else None


def _focused_within(window, widget):
    focus = window.get_focus()
    return (window.is_active() and widget is not None and widget.get_mapped()
            and focus is not None and (focus == widget or focus.is_ancestor(widget)))


def _uri(slot):
    location = slot.get_property(ui.LOCATION) if slot is not None else None
    return location.get_uri() if location is not None else None


def _loaded(slot, uri):
    # "location" can be the pending URI before Files has created the view.
    # "allow-stop" covers that phase, and "loading" covers the view's load.
    return (_uri(slot) == uri and not slot.get_property(ui.ALLOW_STOP)
            and not slot.get_property('loading') and ui.find(slot.get_child(), ui.FILES_VIEW) is not None)


def _search_button(widget):
    if isinstance(widget, Gtk.ToggleButton) and widget.get_action_name() == ui.SEARCH_GLOBAL:
        return widget
    for child in ui.children(widget):
        button = _search_button(child)
        if button is not None:
            return button
    return None


def _sidebar(widget):
    if widget.has_css_class(SIDEBAR_CLASS):
        return widget
    for child in ui.children(widget):
        result = _sidebar(child)
        if result is not None:
            return result
    return None


def _stock_sidebar_list(window):
    return ui.find(ui.find(window, ui.SIDEBAR), ui.SIDEBAR_LIST)


def _stock_sidebar_rows(window):
    return ui.sidebar_rows(_stock_sidebar_list(window).observe_children())


def _stock_sidebar_row(window, uri):
    return next((row for row in _stock_sidebar_rows(window) if row.get_property(ui.SIDEBAR_URI) == uri), None)


def _icon_is(row, icon):
    current = row.get_property(ui.SIDEBAR_ICON) if row is not None else None
    return current is not None and current.equal(icon)


def _descendants(widget, kind):
    if isinstance(widget, kind):
        yield widget
    for child in ui.children(widget):
        yield from _descendants(child, kind)


def _file_icon_is(image, filename):
    icon = image.get_gicon()
    if not isinstance(icon, Gio.FileIcon):
        return False
    file = icon.get_file()
    return file.get_basename() == filename and file.query_exists(None)


def _visible_menu_buttons(menu):
    if menu is not None:
        yield from (button for button in _descendants(menu, Gtk.Widget)
                    if button.__gtype__.name == 'GtkModelButton' and button.get_mapped())


def _menu_button(menu, label):
    return next((button for button in _visible_menu_buttons(menu) if button.get_property('text') == label), None)


def _allocated(widget):
    return widget.get_mapped() and widget.get_width() > 0 and widget.get_height() > 0


def _widget_geometry(widget):
    return f'{type(widget).__name__} mapped={widget.get_mapped()} size={widget.get_width()}x{widget.get_height()}'


def _render_node(widget):
    # A fresh paintable reads GTK's cached node directly. Existing paintables
    # publish their updated image from an idle after GTK snapshots the widget.
    paintable = Gtk.WidgetPaintable.new(widget)
    snapshot = Gtk.Snapshot()
    paintable.snapshot(snapshot, widget.get_width(), widget.get_height())
    return snapshot.to_node()


def _path_crumbs(window):
    bar = ui.find(window, ui.PATH_BAR)
    viewport = ui.find(ui.find(bar, ui.PATH_BAR_SCROLLER), ui.PATH_BAR_VIEWPORT)
    box = viewport.get_child() if viewport is not None else None
    if box is None:
        return ()
    return tuple((container, ui.find(container, ui.PATH_BAR_BUTTON))
                 for container in ui.children(box))


def _crumb_labels(window):
    return tuple(label.get_label() for container, button in _path_crumbs(window)
                 if container.get_visible() and button is not None and button.get_visible()
                 for label in _descendants(button, Gtk.Label))


def _apps_path_ready(window):
    if _crumb_labels(window) != ('Apps',):
        return False
    container, button = _path_crumbs(window)[-1]
    image = ui.find(button, ui.PATH_BAR_IMAGE)
    return (image is not None and _allocated(image)
            and image.get_storage_type() == Gtk.ImageType.GICON
            and _file_icon_is(image, 'andromeda-files-apps-symbolic.svg')
            and all(not child.get_visible() for child in ui.children(container) if isinstance(child, Gtk.Label)))


def _stock_apps_path(window):
    crumbs = _path_crumbs(window)
    if len(crumbs) < 2 or len(_crumb_labels(window)) != len(crumbs):
        return False
    container, button = crumbs[-1]
    return (ui.find(button, ui.PATH_BAR_IMAGE) is None and _crumb_labels(window)[-1] == 'Apps'
            and any(isinstance(child, Gtk.Label) and child.get_visible() for child in ui.children(container)))


def _computer_crumb_image(window):
    crumbs = _path_crumbs(window)
    return ui.find(crumbs[0][1], ui.PATH_BAR_IMAGE) if len(crumbs) == 1 else None


def _stock_computer_image(image):
    return image is not None and not image.get_visible() and image.get_storage_type() == Gtk.ImageType.EMPTY


def _computer_path_ready(window, *, laptop):
    sidebar = _sidebar(window)
    row = sidebar.get_first_child() if sidebar is not None else None
    row_image = ui.find(row, ui.PATH_BAR_IMAGE)
    crumb_image = _computer_crumb_image(window)
    if (row_image is None or crumb_image is None or not _allocated(crumb_image)
            or any(image.get_storage_type() != Gtk.ImageType.GICON for image in (row_image, crumb_image))):
        return False
    icon = row_image.get_gicon()
    if not icon.equal(crumb_image.get_gicon()):
        return False
    return (_file_icon_is(row_image, 'andromeda-files-laptop-symbolic.svg') if laptop
            else icon.equal(Gio.ThemedIcon.new('computer-symbolic')))


def _overlay(slot):
    view = ui.find(slot.get_child(), ui.FILES_VIEW)
    return ui.find(view, ui.VIEW_OVERLAY)


def _columns_page(slot):
    stack = slot.get_child() if slot is not None else None
    return stack.get_child_by_name(columns.PAGE_NAME) if ui.matches(stack, ui.SLOT_STACK) else None


def _columns_strip(page):
    return page.get_first_child().get_child().get_child()


def _column_frames(page):
    return tuple(child for child in ui.children(_columns_strip(page)) if child.has_css_class(columns.COLUMN_CLASS))


def _columns_menu_entries(window):
    def entries(menu):
        for index in range(menu.get_n_items()):
            action = menu.get_item_attribute_value(index, Gio.MENU_ATTRIBUTE_ACTION, None)
            if action is not None and action.get_string() == column_controls.ACTION:
                yield menu.get_item_attribute_value(index, Gio.MENU_ATTRIBUTE_LABEL, None).get_string()
            section = menu.get_item_link(index, Gio.MENU_LINK_SECTION)
            if section is not None:
                yield from entries(section)

    return [tuple(entries(menu)) for menu in guard.check_column_menus(window)]


def _view_controllers(window):
    return tuple(controller for controller in window.observe_controllers()
                 if isinstance(controller, Gtk.ShortcutController)
                 and controller.get_propagation_phase() == Gtk.PropagationPhase.CAPTURE
                 and any(isinstance(shortcut.get_action(), Gtk.NamedAction)
                         and shortcut.get_action().get_action_name() == column_controls.ACTION
                         for shortcut in controller))


def _press_view_shortcut(window, key):
    controller, = _view_controllers(window)
    trigger = Gtk.ShortcutTrigger.parse_string(f'<Control>{key}').to_string()
    shortcut, = (shortcut for shortcut in controller if shortcut.get_trigger().to_string() == trigger)
    if not shortcut.get_action().activate(Gtk.ShortcutActionFlags.EXCLUSIVE, window, shortcut.get_arguments()):
        raise RuntimeError(f'The window shortcut did not handle Ctrl+{key}')


def _press_column_shortcut(page, trigger):
    trigger = Gtk.ShortcutTrigger.parse_string(trigger).to_string()
    for controller in page.observe_controllers():
        if isinstance(controller, Gtk.ShortcutController):
            for shortcut in controller:
                if shortcut.get_trigger().to_string() == trigger:
                    if shortcut.get_action().activate(Gtk.ShortcutActionFlags.EXCLUSIVE, page, None):
                        return
    raise RuntimeError(f'Columns did not handle {trigger}')


def _nested_keyboard(window):
    """Return key input for use until Files quits."""
    # GtkSearchBar's entry reads the original key event through its input method context.
    # Emitting key-pressed by hand cannot exercise that path.
    bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
    service = 'org.gnome.Mutter.RemoteDesktop'
    path, = bus.call_sync(service, '/org/gnome/Mutter/RemoteDesktop', service, 'CreateSession',
                          None, None, Gio.DBusCallFlags.NONE, 5000, None).unpack()

    def call(method, args=None):
        bus.call_sync(service, path, f'{service}.Session', method, args, None, Gio.DBusCallFlags.NONE, 5000, None)

    def press(*keys):
        for key in keys:
            call('NotifyKeyboardKeysym', GLib.Variant('(ub)', (key, True)))
        for key in reversed(keys):
            call('NotifyKeyboardKeysym', GLib.Variant('(ub)', (key, False)))

    # Headless Mutter has no keyboard until the session's first key press creates the virtual one
    # (ensure_virtual_device in meta-remote-desktop-session.c). Only then does wl_seat announce the
    # keyboard capability and GDK bind wl_keyboard, so that press reaches no client. Repeat a lone
    # Shift until Files sees it; callers wait for reaches_files before pressing real keys.
    primed = 0
    reached = False
    probe = Gtk.EventControllerKey(propagation_phase=Gtk.PropagationPhase.CAPTURE)

    def released(_controller, key, *_args):
        nonlocal reached
        reached = reached or key == Gdk.KEY_Shift_L

    def reaches_files():
        nonlocal primed, probe
        now = GLib.get_monotonic_time()
        if reached and probe is not None:
            window.remove_controller(probe)
            probe = None
        elif not reached and now - primed >= 250_000:
            primed = now
            press(Gdk.KEY_Shift_L)
        return reached

    probe.connect('key-released', released)
    window.add_controller(probe)
    # The session is never stopped: removing the only keyboard clears MetaWaylandKeyboard's
    # key_down_serials, and Mutter 51.1 then dereferences it on the next xdg_popup grab that carries
    # a key serial (meta_wayland_keyboard_can_popup) and crashes. It ends with this D-Bus connection.
    call('Start')
    return press, reaches_files


def _secondary_click(widget):
    return next((controller for controller in widget.observe_controllers()
                 if isinstance(controller, Gtk.GestureClick) and controller.get_button() == Gdk.BUTTON_SECONDARY), None)


def _menu_placement(window, menu):
    surface = menu.get_surface()
    anchored, rect = menu.get_pointing_to()
    if not isinstance(surface, Gdk.Popup) or surface.get_parent() != window.get_surface() or not anchored:
        return None
    ok, point = menu.get_parent().compute_point(window, Graphene.Point().init(rect.x, rect.y))
    if not ok:
        return None
    _, offset_y = window.get_surface_transform()
    click_y = point.y + offset_y
    if menu.get_request_mode() == Gtk.SizeRequestMode.WIDTH_FOR_HEIGHT:
        _, natural_height, _, _ = menu.measure(Gtk.Orientation.VERTICAL, -1)
    else:
        _, natural_width, _, _ = menu.measure(Gtk.Orientation.HORIZONTAL, -1)
        _, natural_height, _, _ = menu.measure(Gtk.Orientation.VERTICAL, natural_width)
    scroll_ranges = []
    for scroller in _descendants(menu, Gtk.ScrolledWindow):
        if scroller.get_mapped():
            adjustment = scroller.get_vadjustment()
            scroll_ranges.append(adjustment.get_upper() - adjustment.get_lower() - adjustment.get_page_size())
    return click_y, surface.get_position_y(), surface.get_height(), natural_height, scroll_ranges


def _menu_labels(model):
    for index in range(model.get_n_items()):
        label = model.get_item_attribute_value(index, Gio.MENU_ATTRIBUTE_LABEL, None)
        if label is not None:
            yield label.get_string()
        for link in (Gio.MENU_LINK_SECTION, Gio.MENU_LINK_SUBMENU):
            child = model.get_item_link(index, link)
            if child is not None:
                yield from _menu_labels(child)


def _top_menu_rows(model):
    for index in range(model.get_n_items()):
        if (section := model.get_item_link(index, Gio.MENU_LINK_SECTION)) is not None:
            yield from _top_menu_rows(section)
        else:
            yield model, index


def _top_submenus(model):
    return {row.get_item_attribute_value(index, Gio.MENU_ATTRIBUTE_LABEL, None).get_string().replace('_', ''): submenu
            for row, index in _top_menu_rows(model)
            if (submenu := row.get_item_link(index, Gio.MENU_LINK_SUBMENU)) is not None}


def _app_menu_sections(popover):
    if popover is None or not popover.get_mapped():
        return []
    model = popover.get_menu_model()
    return [[section.get_item_attribute_value(item, Gio.MENU_ATTRIBUTE_LABEL, None).get_string()
             for item in range(section.get_n_items())]
            for index in range(model.get_n_items())
            if (section := model.get_item_link(index, Gio.MENU_LINK_SECTION)) is not None]


def _zenith_menu(*, running=True, favorite=False, new_window=True, details=True, can_favorite=True):
    favorite_row = ['Remove from Taskbar' if favorite else 'Add to Taskbar'] if can_favorite else []
    return [['Open', *(['New Window'] if new_window else []), 'Shortcuts'],
            [*favorite_row, 'Rename…', 'Change Icon…'],
            [*(['App info'] if details else []), 'Storage…', 'Uninstall…'], *([['Close']] if running else [])]


def _preference_rows(dialog, title):
    group = next((group for group in _descendants(dialog, Adw.PreferencesGroup) if group.get_title() == title), None)
    return list(_descendants(group, Adw.ActionRow)) if group is not None else []


def _about_rows(dialog):
    grid = next(_descendants(dialog.get_child(), Gtk.Grid))
    row = 0
    while (name := grid.get_child_at(0, row)) is not None:
        value = grid.get_child_at(1, row)
        if name != value and isinstance(name, Gtk.Label) and isinstance(value, Gtk.Label):
            yield name, value
        row += 1


class _Check:
    def __init__(self, app):
        self.app = app
        self.settings = Settings()
        self.stock = os.environ.get('FILES_CHECK_STOCK') == '1'
        self.text_scale = float(os.environ.get('FILES_TEXT_SCALE', '1'))
        if self.text_scale != 1:
            interface = Gio.Settings.new('org.gnome.desktop.interface')
            if not interface.set_double('text-scaling-factor', self.text_scale):
                raise ValueError('Text scaling factor is out of range')
            # The nested Wayland compositor does not share this process's memory
            # GSettings backend. Give GTK the equivalent DPI used for its text.
            Gtk.Settings.get_default().set_property('gtk-xft-dpi', round(96 * 1024 * self.text_scale))
        self.source = self.deadline = self.poll = 0
        self.step = None
        self.watched = {}
        self._hostname_stub = None
        self._hostname_reply = None
        self._hostname_reads = 0
        self._laptop_ready = False
        if not self.stock:
            properties = {name: GLib.Variant('s', value) for name, value in LAPTOP_PROPERTIES.items()}
            self._laptop_proxy = SimpleNamespace(get_cached_property=properties.get)
            self._hostname_stub = patch.object(embed, 'read_hostname', self._read_laptop_hostname)
            self._hostname_stub.start()
        self.test = self._steps()
        self.finished = False
        self._wake()

    def _read_laptop_hostname(self, cancellable, ready):
        self._hostname_reads += 1
        if self._laptop_ready:
            ready(self._laptop_proxy)
        else:
            self._hostname_reply = cancellable, ready

    def _wake(self, *_args):
        if not self.source and not self.finished:
            self.source = GLib.idle_add(self._drive, priority=GLib.PRIORITY_LOW)

    def _poll(self):
        self._wake()
        return GLib.SOURCE_CONTINUE

    def _watch(self):
        desired = {(self.app, 'window-added'), (self.app, 'window-removed')}
        for window in _windows(self.app):
            for name in ('visible-dialog', 'maximized', 'focus-widget', 'is-active'):
                desired.add((window, f'notify::{name}'))
            dialog = window.get_visible_dialog()
            if isinstance(dialog, about.AboutDialog):
                for label in _descendants(dialog.get_child(), Gtk.Label):
                    desired.update(((label, 'notify::label'), (label, 'notify::visible')))
            elif dialog is not None:
                for row in _descendants(dialog, Adw.ActionRow):
                    desired.update(((row, 'notify::subtitle'), (row, 'notify::visible'), (row, 'notify::sensitive')))
                for storage_apps in _descendants(dialog, AppsPage):
                    for button in _descendants(storage_apps, Gtk.Button):
                        desired.add((button, 'notify::visible'))
                for navigation in _descendants(dialog, Adw.NavigationView):
                    desired.add((navigation, 'notify::visible-page'))
                    page = navigation.get_visible_page()
                    if isinstance(page, (AppsPage, SpaceMapPage)):
                        for rows in _descendants(page, Gtk.ListBox):
                            desired.add((rows.observe_children(), 'items-changed'))
            if not self.stock and (sidebar := _stock_sidebar_list(window)) is not None:
                desired.add((sidebar.observe_children(), 'items-changed'))
            tabs = ui.find(window, ui.TAB_VIEW)
            if tabs is None:
                continue
            pages = tabs.get_pages()
            desired.update(((tabs, 'notify::selected-page'), (pages, 'items-changed')))
            for index in range(pages.get_n_items()):
                slot = pages.get_item(index).get_child()
                for name in (ui.LOCATION, ui.SEARCH_VISIBLE, ui.ALLOW_STOP, 'search-global', 'child', 'loading'):
                    desired.add((slot, f'notify::{name}'))
                stack = slot.get_child()
                if ui.matches(stack, ui.SLOT_STACK):
                    desired.add((stack, 'notify::visible-child'))
                    page = stack.get_visible_child()
                    if isinstance(page, apps_page.AppsGridPage) and page._view is not None:
                        model = page._selection
                        desired.update(((model, 'items-changed'), (model, 'selection-changed')))
                        if page._popover is not None:
                            desired.update(((page._popover, 'closed'), (page._popover, 'notify::parent')))
                    if (page := _columns_page(slot)) is not None:
                        strip = _columns_strip(page)
                        desired.add((strip.observe_children(), 'items-changed'))
                        desired.add((page.get_first_child().get_hadjustment(), 'value-changed'))
                        for view in _descendants(strip, Gtk.ListView):
                            model = view.get_model()
                            if model is not None:
                                desired.update(((model, 'items-changed'), (model, 'selection-changed')))
        for obj, signal in self.watched.keys() - desired:
            obj.disconnect(self.watched.pop((obj, signal)))
        for obj, signal in desired - self.watched.keys():
            self.watched[obj, signal] = obj.connect(signal, self._wake)

    def _drive(self):
        self.source = 0
        try:
            self._watch()
            if self.step is not None:
                label, ready, *_details = self.step
                if not ready():
                    return GLib.SOURCE_REMOVE
                self._clear_step_sources()
                print(f'PASS {label}', flush=True)
            self.step = next(self.test)
            self.deadline = GLib.timeout_add_seconds(15, self._expired)
            self.poll = GLib.timeout_add(100, self._poll)
            self._wake()
        except StopIteration:
            print('PASS Files embed check complete', flush=True)
            self._finish()
        except Exception as error:
            print(f'FAIL {error}', flush=True)
            traceback.print_exc()
            self._finish()
        return GLib.SOURCE_REMOVE

    def _settle(self, ms=1000):
        # Files enables Back/Forward a moment after a location finishes loading (history is updated
        # asynchronously), so navigating right away is silently ignored.
        start = GLib.get_monotonic_time()
        yield 'history settles', lambda: GLib.get_monotonic_time() - start >= ms * 1000

    def _expired(self):
        self.deadline = 0
        label, _ready, *details = self.step
        print(f'FAIL timed out waiting for {label}', flush=True)
        try:
            if details:
                print(details[0](), flush=True)
        finally:
            self._finish()
        return GLib.SOURCE_REMOVE

    def _finish(self):
        self.finished = True
        if self.source:
            GLib.source_remove(self.source)
            self.source = 0
        self._clear_step_sources()
        for (obj, _signal), handler in self.watched.items():
            obj.disconnect(handler)
        self.watched.clear()
        self.step = None
        self.test.close()
        if self._hostname_stub is not None:
            self._hostname_stub.stop()
        self.app.activate_action(ui.QUIT, None)

    def _clear_step_sources(self):
        for source in (self.deadline, self.poll):
            if source:
                GLib.source_remove(source)
        self.deadline = self.poll = 0

    @staticmethod
    def _action(widget, name, parameter=None):
        if not widget.activate_action(name, parameter):
            raise RuntimeError(f'Files did not handle {name}')

    def _computer_visible(self, slot):
        if not _loaded(slot, COMPUTER_URI):
            return False
        stack = slot.get_child()
        if self.stock:
            return (stack.get_child_by_name(PAGE_NAME) is None
                    and ui.find(_visible(slot), ui.FILES_VIEW) is not None)
        return stack.get_visible_child_name() == PAGE_NAME

    @staticmethod
    def _apps_visible(slot, apps_file):
        return (_loaded(slot, apps_file.get_uri()) and slot.get_property(ui.LOCATION).equal(apps_file)
                and slot.get_child().get_visible_child_name() == APPS_PAGE_NAME)

    def _reopen_tab_steps(self, window, tabs, closed, title, visible):
        original = tabs.get_selected_page()
        action = window.lookup_action(ui.RESTORE_TAB.removeprefix('win.'))
        if action is None or not action.get_enabled():
            raise RuntimeError(f'Files cannot restore the closed {title} tab')
        self._action(window, ui.RESTORE_TAB)
        # Nautilus 51.1 adds the restored page after the current one in the background.
        if tabs.get_n_pages() != 2 or tabs.get_selected_page() != original:
            raise RuntimeError(f'Files did not add the restored {title} tab in the background')
        reopened = tabs.get_nth_page(1)
        slot = reopened.get_child()
        yield f'reopening the closed tab restores {title} and its title', lambda: (
            slot != closed and visible(slot) and reopened.get_title() == title)

        tabs.set_selected_page(reopened)
        yield f'selecting the reopened tab shows {title} with its window title', lambda: (
            tabs.get_selected_page() == reopened and visible(slot) and window.get_title() == title)
        self._action(window, ui.CLOSE_TAB)
        yield f'closing the reopened tab returns to the original {title} page', lambda: (
            tabs.get_n_pages() == 1 and tabs.get_selected_page() == original and visible(original.get_child()))

    def _steps(self):
        fixture = Path(os.environ['XDG_DATA_HOME'], 'fixture').as_uri()
        home = Path(GLib.get_home_dir()).as_uri()
        apps_file = Gio.File.new_for_path(str(Path(GLib.get_user_data_dir(), 'andromeda', 'Apps')))
        computer_page = 'the stock Computer view' if self.stock else 'the embedded Computer page'
        if self.stock and self.settings.get(ENABLED_KEY) is not False:
            raise RuntimeError('files-computer-enabled must be false at startup in stock mode')

        def ready():
            candidate = _window(self.app)
            slot = _selected(ui.find(candidate, ui.TAB_VIEW))
            if not _loaded(slot, fixture):
                return False
            stack = slot.get_child()
            if not ui.matches(stack, ui.SLOT_STACK):
                return False
            patched = stack.get_child_by_name(PAGE_NAME) is not None
            has_sidebar = _sidebar(candidate) is not None
            return patched == has_sidebar == (not self.stock)

        launch = ('explicit launch opens its folder in a stock Files window' if self.stock
                  else 'explicit launch opens its folder and patches the Files window')
        yield launch, ready
        window = _window(self.app)
        tabs = ui.find(window, ui.TAB_VIEW)
        original = _selected(tabs)
        columns_only = os.environ.get('FILES_CHECK_COLUMNS_ONLY') == '1'
        output = os.environ.get('ANDROMEDA_FILES_EMBED_SHOTS')
        if columns_only and (self.stock or not output):
            yield from self._columns_steps(window, original)
            return
        if not self.stock and not columns_only:
            yield 'the Apps child has not been created before visiting Apps', lambda: (
                original.get_child().get_child_by_name(APPS_PAGE_NAME) is None)
            yield from self._sidebar_steps(window)
            yield from self._storage_steps(window)

        self._action(original, ui.OPEN_LOCATION, GLib.Variant('s', COMPUTER_URI))
        yield f'computer:/// shows {computer_page}', lambda: self._computer_visible(original)
        computer_image = None
        if self.stock:
            yield 'stock Computer has a hidden crumb image', lambda: _stock_computer_image(_computer_crumb_image(window))
        else:
            yield 'the Computer crumb uses the default Computer sidebar icon', lambda: (
                _computer_path_ready(window, laptop=False) and self._hostname_reply is not None)
            computer_image = _computer_crumb_image(window)
            cancellable, reply = self._hostname_reply
            self._hostname_reply = None
            if cancellable.is_cancelled() or self._hostname_reads != 1:
                raise RuntimeError('expected one active hostname1 read')
            self._laptop_ready = True
            reply(self._laptop_proxy)
            yield 'hostname1 Chassis=laptop sets the same bundled glyph on the Computer row and crumb', lambda: (
                _computer_path_ready(window, laptop=True))
            page = _visible(original)
            yield 'the device header loads the bundled laptop icon for hostname1 Chassis=laptop', lambda: (
                page._device_title.get_label() == LAPTOP_HOSTNAME
                and _file_icon_is(page._device_icon, 'andromeda-laptop.svg'))
        if not self.stock:
            yield from self._about_steps(window, _visible(original))
            if columns_only:
                self._action(original, ui.BACK)
                yield 'Back from Computer restores the launch folder', lambda: _loaded(original, fixture)
                yield from self._columns_steps(window, original)
                self._action(original, ui.OPEN_LOCATION, GLib.Variant('s', apps_file.get_uri()))
                yield 'Apps is visible for the scaled screenshots', lambda: self._apps_visible(original, apps_file)
                yield from self._apps_shots(window, original, output)
                return
            row = _sidebar(window).get_first_child()
            self._action(row, f'{ACTION_GROUP}.{SHOW_SYSTEM_KEY}')
            yield 'the Computer sidebar toggles Show System Drives on', lambda: self.settings.get(SHOW_SYSTEM_KEY)
            self._action(row, f'{ACTION_GROUP}.{SHOW_SYSTEM_KEY}')
            yield 'the Computer sidebar toggles Show System Drives off', lambda: not self.settings.get(SHOW_SYSTEM_KEY)
            yield from self._computer_shortcut_steps(window, original, apps_file)
            yield from self._computer_network_steps(window, original)
            yield from self._computer_inbox_steps(window, original)
            yield from self._computer_menu_steps(window, original)

        yield from self._settle()
        if not self.stock:
            page = _visible(original)
            section, flow = page._groups[Group.PHONE]
            yield 'Phone group stays hidden without errors when the Shell service is absent', lambda: (
                Group.PHONE in page._shown and not section.get_visible() and flow.get_first_child() is None
                and not callbacks._logged)
        self._action(original, ui.BACK)
        yield 'Back restores the previous stock folder', lambda: (
            _loaded(original, fixture) and ui.find(_visible(original), ui.FILES_VIEW) is not None
            and (self.stock or _stock_computer_image(computer_image)))
        yield from self._settle()
        self._action(original, ui.FORWARD)
        yield f'Forward restores {computer_page}', lambda: self._computer_visible(original)
        if not self.stock:
            yield 'the rebuilt Computer crumb uses the cached laptop icon', lambda: (
                _computer_path_ready(window, laptop=True) and self._hostname_reads == 1)

        self._action(window, ui.NEW_TAB)
        yield f'new tab at computer:/// loads {computer_page}', lambda: (
            tabs.get_n_pages() == 2 and _selected(tabs) != original and self._computer_visible(_selected(tabs)))
        tab = _selected(tabs)
        search_button = _search_button(window)
        if search_button is None or not search_button.is_sensitive():
            raise RuntimeError('Files Search Everywhere button is unavailable')
        search_button.emit('clicked')
        yield 'Search Everywhere shows the stock search page', lambda: (
            tab.get_property('search-global') and tab.get_property(ui.SEARCH_VISIBLE)
            and ui.matches(_visible(tab), ui.STOCK_SEARCH))
        search_button.emit('clicked')
        yield f'closing search returns to {computer_page}', lambda: (
            not tab.get_property('search-global') and not tab.get_property(ui.SEARCH_VISIBLE)
            and self._computer_visible(tab))
        computer_title = tabs.get_selected_page().get_title()
        self._action(window, ui.CLOSE_TAB)
        yield 'closing the tab restores the original tab', lambda: (
            tabs.get_n_pages() == 1 and _selected(tabs) == original and self._computer_visible(original)
            and (tab.get_child() is None or tab.get_child().get_child_by_name(PAGE_NAME) is None))
        yield from self._reopen_tab_steps(window, tabs, tab, computer_title, self._computer_visible)
        del tab
        if self.stock:
            return

        yield 'the Computer page takes focus after switching back to its tab', lambda: (
            _focused_within(window, _visible(original)))

        yield from self._settle()
        self._action(original, ui.BACK)
        yield 'previous folder clears the Computer sidebar selection', lambda: (
            _uri(original) == fixture and _sidebar(window).get_selected_row() is None)
        sidebar = _sidebar(window)
        row = sidebar.get_first_child()
        if not row.activate():
            raise RuntimeError('could not activate the Computer sidebar row')
        yield 'activating the sidebar row opens Computer and selects it', lambda: (
            self._computer_visible(original) and sidebar.get_selected_row() == row)

        if not self.settings.set(ON_LAUNCH_KEY, True):
            raise RuntimeError('could not enable Open Files on Computer')
        self.app.activate()

        def home_target():
            for candidate in _windows(self.app):
                slot = _selected(ui.find(candidate, ui.TAB_VIEW))
                if _uri(slot) == home:
                    return candidate, slot
            return None, None

        # Record the selected Home slot before the embed idle can redirect it.
        launch_window, launch_slot = home_target()

        def launch_ready():
            nonlocal launch_window, launch_slot
            if launch_slot is None:
                launch_window, launch_slot = home_target()
            return self._computer_visible(launch_slot)

        yield 'application Activate opens Computer from Home', launch_ready
        yield from self._settle()
        self._action(launch_slot, ui.BACK)
        yield 'Back after application Activate opens Home', lambda: _loaded(launch_slot, home)
        self.settings.set(ON_LAUNCH_KEY, False)
        if launch_window != window:
            launch_window.close()
            yield 'closing the launch window restores the original window', lambda: (
                launch_window not in _windows(self.app) and self._computer_visible(original))
        elif launch_slot != original:
            self._action(window, ui.CLOSE_TAB)
            yield 'closing the launch tab restores the original tab', lambda: (
                tabs.get_n_pages() == 1 and _selected(tabs) == original and self._computer_visible(original))
        else:
            yield from self._settle()
            self._action(original, ui.FORWARD)
            yield 'Computer is visible before toggling the feature', lambda: self._computer_visible(original)

        if output:
            style = Adw.StyleManager.get_default()
            old_scheme = style.get_color_scheme()
            try:
                for name, scheme in (('light', Adw.ColorScheme.FORCE_LIGHT), ('dark', Adw.ColorScheme.FORCE_DARK)):
                    style.set_color_scheme(scheme)
                    # Earlier steps focus cards lower on the page; capture it from the top.
                    for page in _descendants(window, ComputerPage):
                        for scroller in _descendants(page, Gtk.ScrolledWindow):
                            scroller.get_vadjustment().set_value(0)
                    yield from self._shot(window, name, Path(output, f'files-computer-{name}.png'),
                                          ready_to_capture=lambda: _computer_path_ready(window, laptop=True))
            finally:
                style.set_color_scheme(old_scheme)

        press = yield from self._apps_page_steps(window, original, apps_file, home)
        yield from self._apps_read_only_steps(window, original, apps_file, press)
        if os.environ.get('ANDROMEDA_FILES_FAKE_APPS') == '1':
            yield from self._apps_customization_steps(window, original, press)
            yield from self._apps_list_steps(window, original, press)
        if output:
            yield from self._apps_shots(window, original, output)
        if os.environ.get('ANDROMEDA_FILES_FAKE_APPS') == '1':
            yield from self._apps_grid_menu_steps(window, _visible(original), press)

        def stock():
            stack = original.get_child()
            return (_sidebar(window) is None and stack.get_child_by_name(PAGE_NAME) is None
                    and stack.get_child_by_name(APPS_PAGE_NAME) is None
                    and stack.get_visible_child() == stack.get_first_child())

        self._action(window, f'app.{STORAGE_ACTION}', GLib.Variant('s', '/'))
        yield 'Storage is open before turning Computer off', lambda: isinstance(window.get_visible_dialog(), StorageDialog)
        self.settings.set(ENABLED_KEY, False)
        yield 'key off removes Computer and Apps and restores the stock tree and sidebar', lambda: (
            stock() and _loaded(original, apps_file.get_uri()) and apps_file.query_exists(None)
            and _stock_apps_path(window)
            and all(row.get_visible() for row in _stock_sidebar_rows(window) if row.get_property(ui.SIDEBAR_URI))
            and _icon_is(_stock_sidebar_row(window, self._bookmark_uri), self._original_icon))
        yield 'turning Computer off closes Storage and disables its action', lambda: (
            window.get_visible_dialog() is None and not self.app.lookup_action(STORAGE_ACTION).get_enabled())
        self.app.activate_action(STORAGE_ACTION, GLib.Variant('s', '/'))
        yield from self._settle()
        yield 'Storage stays closed when activated while Computer is off', lambda: window.get_visible_dialog() is None
        self.settings.set(ENABLED_KEY, True)
        yield 'key on restores Apps in the same tab and reapplies sidebar settings', lambda: (
            _sidebar(window) is not None and self._apps_visible(original, apps_file)
            and self._custom_sidebar(window) and _apps_path_ready(window) and self._hostname_reads == 1)
        self._action(original, ui.OPEN_LOCATION, GLib.Variant('s', COMPUTER_URI))
        yield 'Computer is visible again before removing the loader', lambda: self._computer_visible(original)

        stub = Path(GLib.get_user_data_dir(), 'nautilus-python', 'extensions', 'andromeda-files-computer.py')
        source = stub.readlink()
        stub.unlink()
        try:
            yield 'removing the loader restores stock Files and removes Storage', lambda: (
                stock() and all(_sidebar(other) is None for other in _windows(self.app))
                and self.app.lookup_action(STORAGE_ACTION) is None)
        finally:
            stub.symlink_to(source)
        yield 'returning the loader re-patches the running Files window', lambda: (
            self._computer_visible(original) and self._custom_sidebar(window)
            and self.app.lookup_action(STORAGE_ACTION) is not None)

        self.settings.set(ENABLED_KEY, False)
        yield 'key off restores the stock Computer crumb and removes the laptop sidebar row', lambda: (
            stock() and _stock_computer_image(_computer_crumb_image(window)))
        find = ui.find
        misses = []

        def missing_sidebar(root, spec):
            if spec == ui.SIDEBAR:
                misses.append(True)
                return None
            return find(root, spec)

        with patch.object(ui, 'find', missing_sidebar):
            self.settings.set(ENABLED_KEY, True)
            yield 'a missing selector leaves the window stock', lambda: bool(misses) and stock()

        self.settings.set(ENABLED_KEY, False)
        self.settings.set(ENABLED_KEY, True)
        yield 'the window is patched again after restoring the selector', lambda: self._computer_visible(original)
        yield from self._columns_steps(window, original)

    def _apps_page_steps(self, window, slot, apps_file, home):
        tabs = ui.find(window, ui.TAB_VIEW)
        sidebar = _sidebar(window)
        computer = sidebar.get_first_child()
        apps = computer.get_next_sibling()
        yield 'the Apps row is directly below Computer in Andromeda’s sidebar', lambda: (
            isinstance(apps, Gtk.ListBoxRow) and apps.get_next_sibling() is None
            and any(label.get_label() == 'Apps' for label in _descendants(apps, Gtk.Label))
            and any(_file_icon_is(icon, 'andromeda-files-apps-symbolic.svg') for icon in _descendants(apps, Gtk.Image)))

        def left_edges(row):
            image = next(_descendants(row, Gtk.Image), None)
            label = next(_descendants(row, Gtk.Label), None)
            if image is None or label is None or not _allocated(image) or not _allocated(label):
                return None
            return tuple(round(widget.compute_bounds(window)[1].get_x()) for widget in (image, label))

        def stock_home_row():
            return next((row for row in _descendants(window, Gtk.ListBoxRow)
                         if ui.matches(row, ui.SIDEBAR_ROW)
                         and any(label.get_label() == 'Home' for label in _descendants(row, Gtk.Label))), None)

        # Large Text collapses Files' sidebar at this window size; compare only when it's shown.
        yield 'Computer and Apps rows line up with the stock Home row (icon and label x)', lambda: (
            not computer.get_mapped() or (home_row := stock_home_row()) is not None and left_edges(home_row) is not None
            and left_edges(computer) == left_edges(home_row) == left_edges(apps)), lambda: (
            f'Home {left_edges(stock_home_row()) if stock_home_row() else None}, '
            f'Computer {left_edges(computer)}, Apps {left_edges(apps)}')

        def visible(candidate=slot):
            return self._apps_visible(candidate, apps_file)

        def grid_focused():
            return visible() and _focused_within(window, _visible(slot)._grid)

        self._action(slot, ui.OPEN_LOCATION, GLib.Variant('s', home))
        yield 'Home clears the Computer and Apps sidebar selection', lambda: (
            _loaded(slot, home) and sidebar.get_selected_row() is None and bool(_crumb_labels(window)))
        home_crumbs = _crumb_labels(window)
        self._action(slot, ui.VIEW_MODE, GLib.Variant('u', ui.GRID_MODE))
        yield from self._settle()
        if not apps.activate():
            raise RuntimeError('could not activate the Apps sidebar row')
        yield 'the Apps row opens the folder and selects the Apps stack child with title Apps', lambda: (
            visible() and sidebar.get_selected_row() == apps and window.get_title() == 'Apps'
            and tabs.get_selected_page().get_title() == 'Apps')
        yield 'Apps shows only its current crumb with the grid icon and no separator', lambda: _apps_path_ready(window)
        hidden_crumbs = tuple(container for container, _button in _path_crumbs(window) if not container.get_visible())
        if not hidden_crumbs:
            raise RuntimeError('the Apps fixture has no ancestor crumbs to restore')

        for action, place, ready in (
            (ui.BACK, 'Home', lambda: _loaded(slot, home) and sidebar.get_selected_row() is None
             and _crumb_labels(window) == home_crumbs and all(crumb.get_visible() for crumb in hidden_crumbs)),
            (ui.BACK, 'Computer', lambda: self._computer_visible(slot) and sidebar.get_selected_row() == computer
             and _computer_path_ready(window, laptop=True)),
            (ui.FORWARD, 'Home', lambda: _loaded(slot, home) and sidebar.get_selected_row() is None),
            (ui.FORWARD, 'Apps', lambda: grid_focused() and sidebar.get_selected_row() == apps
             and _apps_path_ready(window)),
        ):
            yield from self._settle()
            self._action(slot, action)
            yield f'{action.removeprefix("slot.").title()} restores {place} from history', ready

        self._action(window, ui.NEW_TAB)
        yield 'new tab at Apps loads its own Apps grid', lambda: (
            tabs.get_n_pages() == 2 and (tab := _selected(tabs)) != slot and visible(tab)
            and tabs.get_selected_page().get_title() == 'Apps')
        tab = _selected(tabs)
        self._action(window, ui.CLOSE_TAB)
        yield 'closing the Apps tab removes its embedded child', lambda: (
            tabs.get_n_pages() == 1 and _selected(tabs) == slot and visible()
            and (tab.get_child() is None or tab.get_child().get_child_by_name(APPS_PAGE_NAME) is None))
        yield from self._reopen_tab_steps(window, tabs, tab, 'Apps', visible)

        page = _visible(slot)
        yield 'the Apps grid takes focus', grid_focused

        def names():
            model = page._grid.get_model()
            return [model.get_item(i).display_name for i in range(model.get_n_items())]

        def filter_closed():
            return (visible() and not slot.get_property(ui.SEARCH_VISIBLE) and not page._search.get_search_mode()
                    and page._entry.get_text() == '' and names() == installed)

        def location_text():
            focus = window.get_focus()
            entry = focus
            while entry is not None and entry.__gtype__.name != 'NautilusLocationEntry':
                entry = entry.get_parent()
            return focus.get_text() if entry is not None and isinstance(focus, Gtk.Editable) else None

        installed = names()
        press, reaches_files = _nested_keyboard(window)
        yield 'the nested keyboard reaches Files', reaches_files
        press(Gdk.KEY_z)
        yield 'typing filters installed apps without opening Files search', lambda: (
            visible() and not slot.get_property(ui.SEARCH_VISIBLE) and page._entry.get_text() == 'z'
            and page._search.get_search_mode() and _focused_within(window, page._entry)
            and names() == [name for name in installed if 'z' in name.casefold()])
        press(Gdk.KEY_Tab)
        yield 'Tab moves from the Apps filter to the filtered grid', lambda: (
            grid_focused() and page._entry.get_text() == 'z')
        press(Gdk.KEY_Escape)
        yield 'Escape in the grid clears the Apps filter and keeps focus in the grid', lambda: (
            filter_closed() and grid_focused())
        press(Gdk.KEY_q)
        yield 'a filter without matches shows the empty page', lambda: (
            page._entry.get_text() == 'q' and not names() and page._stack.get_visible_child() == page._empty
            and not slot.get_property(ui.SEARCH_VISIBLE))
        press(Gdk.KEY_Escape)
        yield 'Escape in the filter clears it and returns focus to the grid', lambda: (
            filter_closed() and grid_focused())

        page._store.remove_all()
        page.focus_content(window.get_focus())
        yield 'the empty Apps page takes focus when no apps are installed', lambda: (
            page._stack.get_visible_child() == page._empty and _focused_within(window, page._empty))
        press(Gdk.KEY_b)
        yield 'typing on the empty page opens the Apps filter, not Files search', lambda: (
            visible() and not slot.get_property(ui.SEARCH_VISIBLE) and page._entry.get_text() == 'b'
            and _focused_within(window, page._entry))
        press(Gdk.KEY_Tab)
        yield 'Tab moves from the Apps filter to the empty page', lambda: _focused_within(window, page._empty)
        press(Gdk.KEY_Escape)
        yield 'Escape on the empty page closes the Apps filter and keeps focus there', lambda: (
            not page._search.get_search_mode() and page._entry.get_text() == ''
            and not slot.get_property(ui.SEARCH_VISIBLE) and _focused_within(window, page._empty))
        page.refresh()
        page.focus_content(window.get_focus())
        yield 'the installed apps return with focus in the grid', lambda: filter_closed() and grid_focused()

        press(Gdk.KEY_Control_L, Gdk.KEY_l)
        yield 'Ctrl+L at Apps shows the real folder path', lambda: location_text() == apps_file.get_parse_name()
        press(Gdk.KEY_z)
        yield 'typing in the location entry leaves the Apps filter closed', lambda: (
            (location_text() or '').endswith('z') and filter_closed())
        press(Gdk.KEY_Escape)
        yield 'Escape in the location entry returns focus to the Apps grid', lambda: (
            filter_closed() and grid_focused())

        press(Gdk.KEY_z)
        yield 'typing after the location entry filters Apps again', lambda: (
            page._entry.get_text() == 'z' and not slot.get_property(ui.SEARCH_VISIBLE))
        self._action(slot, ui.SEARCH_GLOBAL)
        yield 'Search Everywhere from Apps shows Files’ stock search page', lambda: (
            slot.get_property('search-global') and slot.get_property(ui.SEARCH_VISIBLE)
            and ui.matches(_visible(slot), ui.STOCK_SEARCH))
        press(Gdk.KEY_Escape)
        yield 'Escape from Search Everywhere returns to Apps', lambda: (
            not slot.get_property(ui.SEARCH_VISIBLE) and grid_focused())
        press(Gdk.KEY_Control_L, Gdk.KEY_f)
        yield 'Ctrl+F opens the Apps filter without opening Files search', lambda: (
            visible() and not slot.get_property(ui.SEARCH_VISIBLE) and page._search.get_search_mode()
            and _focused_within(window, page._entry))

        self.settings.set(columns.ACTIVE_KEY, True)
        self._action(slot, ui.OPEN_LOCATION, GLib.Variant('s', home))
        yield 'Columns is active at Home before revisiting Apps', lambda: (
            _loaded(slot, home) and (page := _columns_page(slot)) is not None and _visible(slot) == page)
        if not apps.activate():
            raise RuntimeError('could not return to Apps with Columns active')
        yield 'Apps suspends Columns and shows its list while the stock view stays grid', lambda: (
            visible() and self.settings.get(columns.ACTIVE_KEY) and not _column_frames(_columns_page(slot))
            and page._view == page._list and page._list.get_mapped()
            and ui.view_mode(_overlay(slot).get_child()) == ui.GRID_MODE)
        self.settings.set(columns.ACTIVE_KEY, False)
        yield 'turning Columns off restores the Apps grid', grid_focused

        self._action(computer, f'{ACTION_GROUP}.show-apps')
        yield 'Show Apps removes its sidebar row and leaves the current Apps page open', lambda: (
            apps.get_parent() is None and computer.get_next_sibling() is None and sidebar.get_selected_row() is None
            and APPS_TOGGLE_URI in self.settings.get(HIDDEN_KEY, []) and visible())
        self._action(computer, f'{ACTION_GROUP}.show-apps')
        yield 'Show Apps restores the row and selects it at the Apps location', lambda: (
            (row := computer.get_next_sibling()) is not None and row == sidebar.get_selected_row()
            and APPS_TOGGLE_URI not in self.settings.get(HIDDEN_KEY, []) and visible())
        return press

    def _apps_read_only_steps(self, window, slot, apps_file, press):
        page = _visible(slot)
        path = Path(apps_file.get_path())
        clipboard = window.get_clipboard()
        old_content = clipboard.get_content()
        fixture = Gio.File.new_for_path(str(Path(GLib.get_home_dir(), 'Downloads', 'fixture')))
        clipboard.set_content(file_list_provider([fixture]))
        probes = Gtk.Box(visible=False)
        actions = ('new-folder', 'paste', 'rename', 'move-to-trash')
        buttons = [Gtk.Button(action_name=f'view.{action}') for action in actions]
        for button in buttons:
            probes.append(button)
        page._toasts.get_child().append(probes)
        dialogs = []
        handler = window.connect('notify::visible-dialog', lambda *_args: (
            dialogs.append(dialog) if (dialog := window.get_visible_dialog()) is not None else None))
        try:
            yield 'Apps is empty and 0555 with Files’ write actions disabled for a file clipboard', lambda: (
                path.stat().st_mode & 0o777 == 0o555 and not any(path.iterdir())
                and clipboard.get_formats().contain_gtype(Gdk.FileList)
                and not any(button.get_sensitive() for button in buttons)
                and slot.get_property('templates-menu') is None), lambda: (
                    f'Apps actions={dict(zip(actions, (button.get_sensitive() for button in buttons)))!r}, '
                    f'templates={slot.get_property("templates-menu")}')
            yield 'the Apps grid has focus for the file-write shortcut check', lambda: _focused_within(window, page._grid)
            for name, keys in (
                ('Ctrl+V', (Gdk.KEY_Control_L, Gdk.KEY_v)),
                ('Ctrl+Shift+N', (Gdk.KEY_Control_L, Gdk.KEY_Shift_L, Gdk.KEY_N)),
                ('Delete', (Gdk.KEY_Delete,)),
            ):
                press(*keys)
                yield from self._settle(ms=250)
                yield f'{name} leaves Apps empty and opens no dialog', lambda: (
                    not dialogs and window.get_visible_dialog() is None and not any(path.iterdir())
                    and self._apps_visible(slot, apps_file))
        finally:
            window.disconnect(handler)
            if probes.get_parent() is not None:
                probes.get_parent().remove(probes)
            clipboard.set_content(old_content)

    def _apps_customization_steps(self, window, slot, press):
        page = _visible(slot)
        data = Path(os.environ['XDG_DATA_HOME'])
        source = data / 'fixture' / 'apps-system' / 'applications' / SYSTEM_ID
        target = data / 'applications' / SYSTEM_ID
        png = Path(GLib.get_home_dir(), *COLUMNS_FIXTURE, 'a', 'b', 'c', PREVIEW_IMAGE)
        renamed = 'Aardvark Bridge'
        original = APPS[SYSTEM_ID][0]
        group = app_overrides.ENTRY
        last_entry_text = None
        responses = []
        monitor_changes = 0

        if not source.is_file() or target.exists() or not png.is_file():
            raise RuntimeError('App customization needs the private system entry and PNG fixtures')
        source_bytes = source.read_bytes()

        def desktop():
            entry = GLib.KeyFile()
            entry.load_from_file(str(target), GLib.KeyFileFlags.NONE)
            return entry

        def cell(name):
            return next((cell for cell in _descendants(page._view, (apps_page._AppCell, apps_page._AppListCell))
                         if _allocated(cell) and cell.item is not None and cell.item.info.get_id() == SYSTEM_ID
                         and cell.item.display_name == name
                         and (isinstance(cell, apps_page._AppCell) or cell.field == 'name')), None)

        def selected_and_focused(name):
            selected = page._selection.get_selected_item()
            focus = page._cell_for_widget(window.get_focus())
            shown = cell(name)
            if shown is None or focus is None or selected is None:
                return False
            label = shown.name_label if isinstance(shown, apps_page._AppCell) else shown.label
            return (selected == shown.item == focus.item and _focused_within(window, page._view)
                    and label.get_label() == name)

        def edit_action(label):
            button = _menu_button(page._popover, label)
            if button is None or not button.activate():
                raise RuntimeError(f'Could not activate {label} in the Apps menu\n{details()}')

        def rename_entry():
            dialog = window.get_visible_dialog()
            entry = dialog.get_extra_child() if isinstance(dialog, Adw.AlertDialog) else None
            return entry if isinstance(entry, Gtk.Entry) else None

        def rename_ready(name):
            # Adw exposes the dialog before the sheet opens and can receive key events.
            entry = rename_entry()
            return (entry is not None and _allocated(entry) and _focused_within(window, entry)
                    and entry.get_text() == name)

        def details():
            dialog, entry = window.get_visible_dialog(), rename_entry()
            text = entry.get_text() if entry is not None else last_entry_text
            focus = window.get_focus()
            focused_cell = page._cell_for_widget(focus) if page._view is not None else None
            focused_item = focused_cell.item if focused_cell is not None else None
            model = page._selection
            selected = model.get_selected_item() if model is not None else None
            position = model.get_selected() if model is not None else Gtk.INVALID_LIST_POSITION
            exists = target.exists()
            name = icon = None
            if exists:
                try:
                    contents = desktop()
                    name = contents.get_string(group, 'Name')
                    if 'Icon' in contents.get_keys(group)[0]:
                        icon = contents.get_string(group, 'Icon')
                except (GLib.Error, OSError) as error:
                    name = str(error)
            names = [item.display_name for item in page._store] if page._store is not None else []
            return (f'dialog_open={dialog is not None}, entry_text={text!r}, '
                    f'entry_mapped={entry is not None and entry.get_mapped()}, '
                    f'entry_focused={entry is not None and _focused_within(window, entry)}, '
                    f'responses={responses!r}, popover_open={page._popover is not None}\n'
                    f'override={target}, exists={exists}, Name={name!r}, Icon={icon!r}\n'
                    f'XDG_DATA_HOME plugin={page._overrides.data_dir}, runner={data}, '
                    f'AppInfoMonitor changes={monitor_changes}\n'
                    f'grid names={names!r}, selected_id={selected.details["id"] if selected else None!r}, '
                    f'selected_position={None if position == Gtk.INVALID_LIST_POSITION else position}, '
                    f'focus_widget={focus.__gtype__.name if focus is not None else None}, '
                    f'focused_id={focused_item.details["id"] if focused_item else None!r}, '
                    f'window_active={window.is_active()}')

        if page._overrides.data_dir != data:
            raise RuntimeError(f'App customization needs the runner’s private data directory\n{details()}')

        def app_info_changed(_monitor):
            nonlocal monitor_changes
            monitor_changes += 1

        def dialog_responded(_dialog, response):
            responses.append(response)

        signals = callbacks.Signals()
        signals.connect(page._monitor, 'changed', app_info_changed)
        try:
            # Move to Computer before calling the same exported Gtk action as the drawer, from another process.
            result = {}

            def external_details():
                return f'gdbus result={result!r}, slot URI={_uri(slot)!r}\n{details()}'

            slot.activate_action(ui.OPEN_LOCATION, GLib.Variant('s', COMPUTER_URI))
            yield 'Computer is visible before the external Rename action', lambda: (
                isinstance(_visible(slot), ComputerPage)), external_details
            parameter = GLib.Variant('(ss)', (SYSTEM_ID, 'rename')).print_(False)
            command = Gio.Subprocess.new([
                'gdbus', 'call', '--session', '--dest', 'org.gnome.Nautilus', '--object-path', '/org/gnome/Nautilus',
                '--method', 'org.gtk.Actions.Activate', APP_CUSTOMIZE_ACTION, f'[<{parameter}>]', '{}',
            ], Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE)

            def called(process, reply):
                try:
                    _, out, err = process.communicate_utf8_finish(reply)
                    result.update(ok=process.get_successful(), stdout=out, stderr=err)
                except GLib.Error as error:
                    result['error'] = str(error)
                self._wake()

            command.communicate_utf8_async(None, None, called)

            def external_rename_ready():
                dialog = window.get_visible_dialog()
                selected = page._selection.get_selected_item() if page._selection is not None else None
                return (result.get('ok') and _visible(slot) == page and isinstance(dialog, Adw.AlertDialog)
                        and dialog.get_heading() == 'Rename App' and rename_ready(original)
                        and selected is not None and selected.details['id'] == SYSTEM_ID)

            yield 'the external action opens Rename App on the selected Bridge fixture', external_rename_ready, (
                external_details)
            window.get_visible_dialog().close()
            yield 'cancelling the external Rename dialog restores focus to Bridge', lambda: (
                window.get_visible_dialog() is None and not target.exists() and selected_and_focused(original)), (
                external_details)

            yield 'the original Bridge app is visible in the grid', lambda: cell(original) is not None, details
            page._row_for_cell(cell(original)).grab_focus()
            press(Gdk.KEY_Menu)
            yield 'the real grid popover offers Rename… and Change Icon…', lambda: (
                _menu_button(page._popover, 'Rename…') is not None
                and _menu_button(page._popover, 'Change Icon…') is not None
                and _menu_button(page._popover, 'Reset Name and Icon') is None), details
            edit_action('Rename…')
            yield 'Rename… opens a prefilled entry after the grid popover detaches', lambda: (
                page._popover is None and rename_ready(original)), details
            signals.connect(window.get_visible_dialog(), 'response', dialog_responded)
            last_entry_text = f'  {renamed}  '
            rename_entry().set_text(last_entry_text)
            press(Gdk.KEY_Return)
            yield 'Enter writes the managed override and the grid keeps the renamed app selected and focused', lambda: (
                window.get_visible_dialog() is None and target.is_file()
                and desktop().get_string(group, 'Name') == renamed
                and desktop().get_boolean(group, app_overrides.CUSTOM)
                and desktop().get_string(group, app_overrides.SOURCE) == str(source)
                and selected_and_focused(renamed)), details

            self._action(slot, ui.VIEW_MODE, GLib.Variant('u', ui.LIST_MODE))
            yield 'the list shows the renamed app and retains its selection and focus', lambda: (
                isinstance(page._view, Gtk.ColumnView) and selected_and_focused(renamed)), details
            press(Gdk.KEY_Menu)
            yield 'the real list popover offers Change Icon… and Reset Name and Icon', lambda: (
                _menu_button(page._popover, 'Change Icon…') is not None
                and _menu_button(page._popover, 'Reset Name and Icon') is not None), details
            chooser = Mock()
            chooser.open_finish.return_value = Gio.File.new_for_path(str(png))
            chooser.open.side_effect = lambda _parent, _cancel, ready, data: GLib.idle_add(ready, chooser, None, data)

            def icon_changed():
                if not target.is_file() or not selected_and_focused(renamed):
                    return False
                path = Path(desktop().get_string(group, 'Icon'))
                return (path.parent == data / 'andromeda' / 'app-icons' and path.is_file()
                        and path.read_bytes() == png.read_bytes()
                        and path.name == app_overrides.icon_filename(SYSTEM_ID, png.read_bytes(), 'png')
                        and _file_icon_is(cell(renamed).icon, path.name))

            with patch.object(page, '_icon_dialog', return_value=chooser):
                edit_action('Change Icon…')
                yield 'Change Icon… writes Icon=, copies the PNG and updates the selected list row', icon_changed, details
            copied = Path(desktop().get_string(group, 'Icon'))
            press(Gdk.KEY_Menu)
            yield 'the list popover offers Reset for the customized app', lambda: (
                _menu_button(page._popover, 'Reset Name and Icon') is not None), details
            edit_action('Reset Name and Icon')
            yield 'Reset removes the override and copied icon and restores the original name with focus', lambda: (
                not target.exists() and not copied.exists() and source.read_bytes() == source_bytes
                and selected_and_focused(original)), details
            press(Gdk.KEY_F2)
            yield 'F2 opens Rename App on the focused list row', lambda: rename_ready(original), details
            signals.connect(window.get_visible_dialog(), 'response', dialog_responded)
            last_entry_text = rename_entry().get_text()
            press(Gdk.KEY_Escape)
            yield 'Escape closes F2 Rename without changing the app', lambda: (
                window.get_visible_dialog() is None and not target.exists() and selected_and_focused(original)), details
            self._action(slot, ui.VIEW_MODE, GLib.Variant('u', ui.GRID_MODE))
            yield 'Apps returns to its grid with Bridge still selected and focused', lambda: (
                page._view == page._grid and selected_and_focused(original)), details
        finally:
            signals.clear()

    def _apps_grid_menu_steps(self, window, page, press):
        allowed = _zenith_menu()
        restricted = [['Open'], ['Rename…', 'Change Icon…'], ['App info', 'Storage…']]

        def cell(name):
            return next((cell for cell in _descendants(page._grid, apps_page._AppCell)
                         if _allocated(cell) and cell.name_label.get_label() == name), None)

        def cell_center(name):
            _, bounds = cell(name).compute_bounds(page._grid)
            return bounds.get_x() + bounds.get_width() / 2, bounds.get_y() + bounds.get_height() / 2

        def right_click(name):
            page._context_click.emit('pressed', 1, *cell_center(name))

        def labels():
            return _app_menu_sections(page._popover)

        def button(label):
            return _menu_button(page._popover, label)

        def shown_icons():
            return [image.get_gicon().to_string() for image in _descendants(page._popover, Gtk.Image)
                    if image.get_mapped() and image.get_gicon() is not None] if page._popover is not None else []

        def select_menu_item(label):
            if not button(label).activate():
                raise RuntimeError(f'Could not activate {label} in the Apps grid menu')
            self._wake()

        def menu_detached(menu):
            return not menu.get_visible() and menu.get_parent() is None and page._popover is None

        def selected_name():
            selected = page._selection.get_selected_item()
            return selected.display_name if selected is not None else None

        def focused_name():
            focus = window.get_focus()
            if focus is not None and focus.get_mapped():
                current = page._cell_for_widget(focus)
                if current is not None and current.item is not None:
                    return current.item.display_name
            return None

        def selected_and_focused(name):
            return selected_name() == focused_name() == name

        def names():
            model = page._grid.get_model()
            return [model.get_item(index).display_name for index in range(model.get_n_items())]

        def state():
            focus = window.get_focus()
            return (f'Apps grid shows {names()!r}, selected={selected_name()!r}, focused={focused_name()!r}, '
                    f'focus widget={type(focus).__name__}, window active={window.is_active()}, '
                    f'menu attached={page._popover is not None}, close idle={page._menu_close_idle}, '
                    f'refresh idle={page._refresh_idle}, uninstall signals={sorted(page._uninstalled)!r}, '
                    f'menu sections={labels()!r}, icons={shown_icons()!r}, Shell state={page._app_states!r}')

        yield 'Archive and Zenith are available for the Apps grid menu', lambda: cell('Archive') and cell('Zenith')
        yield 'the fake Apps service recorded only the earlier Storage uninstall', self._fake_apps_call(
            'GetUninstallCalls', ([REMOVABLE_ID],))

        page._menu_motion.emit('motion', *cell_center('Archive'))
        yield 'hovering Archive caches its stopped, unpinnable, non-removable state', lambda: (
            page._app_states.get(UNKNOWN_ID) == (False, False, False, False, False, True, False)), state
        right_click('Archive')
        yield 'Archive’s menu skips the running, pinning and Uninstall rows', lambda: labels() == restricted, state
        page._popover.popdown()
        yield 'closing Archive’s menu restores focus in the grid', lambda: (
            page._popover is None and selected_and_focused('Archive') and window.is_active()), state
        press(Gdk.KEY_Menu)
        yield 'the Menu key opens the focused Archive cell’s menu', lambda: labels() == restricted, state
        page._popover.popdown()
        yield 'the keyboard menu is detached after closing', lambda: page._popover is None

        launched = []

        def launch(info, _context, _cancellable, ready):
            launched.append(info.get_id())
            ready(True)
            self._wake()

        page._menu_motion.emit('motion', *cell_center('Zenith'))
        yield 'hovering Zenith caches its running and removable state', lambda: (
            page._app_states.get(REMOVABLE_ID) == (True, False, False, True, True, True, True)), state
        with patch.object(page, '_launcher', launch):
            right_click('Zenith')
            yield 'right-clicking Zenith shows the shared sections in order without icons', lambda: (
                labels() == allowed and not shown_icons()
                and all(button(label) is not None for group in allowed for label in group)), state
            menu = page._popover
            select_menu_item('Open')
            yield 'Open launches Zenith and closes the Apps grid menu', lambda: (
                launched == [REMOVABLE_ID] and menu_detached(menu)), lambda: f'Launcher calls={launched!r}. {state()}'
        yield 'closing the Open menu returns keyboard focus to Zenith', lambda: (
            selected_and_focused('Zenith') and window.is_active()), state

        # Record what reaches the window, so a timeout says whether the key or the menu went missing.
        seen_keys = []
        key_log = Gtk.EventControllerKey(propagation_phase=Gtk.PropagationPhase.CAPTURE)
        key_log.connect('key-pressed', lambda _c, key, _code, mods: seen_keys.append(
            (Gdk.keyval_name(key), int(mods & Gtk.accelerator_get_default_mod_mask()))) and False)
        window.add_controller(key_log)
        press(Gdk.KEY_Shift_L, Gdk.KEY_F10)
        yield 'Shift+F10 opens the focused Zenith cell’s menu', lambda: labels() == allowed and button('Storage…'), (
            lambda: f'Keys seen by the window={seen_keys!r}. {state()}')
        window.remove_controller(key_log)
        select_menu_item('Storage…')
        yield 'Storage… opens the Storage dialog with its Apps page pushed', lambda: (
            isinstance(dialog := window.get_visible_dialog(), StorageDialog)
            and isinstance(dialog.get_child().get_visible_page(), AppsPage)
            and dialog.get_child().get_visible_page().get_mapped() and page._popover is None)
        window.get_visible_dialog().close()
        yield 'closing Storage… returns to the Apps grid', lambda: window.get_visible_dialog() is None and cell('Zenith')
        page._menu_motion.emit('motion', *cell_center('Zenith'))
        yield 'Zenith’s Shell state is ready before invoking window and taskbar actions', lambda: (
            page._app_states.get(REMOVABLE_ID) == (True, False, False, True, True, True, True)), state

        calls = []
        for label, method, on, expected_menu in (
            ('New Window', 'NewWindow', False, _zenith_menu()),
            ('Add to Taskbar', 'SetFavorite', True, _zenith_menu()),
            ('Close', 'CloseApp', False, _zenith_menu(favorite=True)),
        ):
            right_click('Zenith')
            yield f'Zenith offers {label} in the expected sections', lambda: labels() == expected_menu, state
            select_menu_item(label)
            calls.append((method, REMOVABLE_ID, on))
            observed = {}
            yield f'{label} sends {method} for Zenith to the fake Apps service', self._fake_apps_call(
                'GetMenuCalls', (calls.copy(),), observed=observed), lambda: f'Fake calls={observed!r}. {state()}'
            yield f'the menu closes after {label}', lambda: page._popover is None, state
            if method != 'NewWindow':
                yield f'AppStateChanged refreshes Zenith after {label}', lambda: (
                    page._app_states.get(REMOVABLE_ID) == (
                        method != 'CloseApp', True, False, True, method != 'CloseApp', True, True)), state

        right_click('Zenith')
        yield 'Zenith is pinned and stopped, and still offers Uninstall…', lambda: (
            labels() == _zenith_menu(running=False, favorite=True, new_window=False) and button('Uninstall…')), state
        menu = page._popover
        select_menu_item('Uninstall…')
        yield 'Uninstall… sends exactly one more Zenith request to the fake service', self._fake_apps_call(
            'GetUninstallCalls', ([REMOVABLE_ID, REMOVABLE_ID],))
        emitted = self._fake_apps_call('EmitUninstalled', (), GLib.Variant('(s)', (REMOVABLE_ID,)))
        yield 'Uninstalled removes Zenith from the Apps grid', lambda: (
            emitted() and names() == ['Archive', 'Bridge']), state
        yield 'after uninstall the menu is closed and Bridge has selection and focus', lambda: (
            menu_detached(menu) and selected_and_focused('Bridge')), state

        monitor = Gio.AppInfoMonitor.get()
        installed = apps_page._installed_apps()
        with patch.object(apps_page, '_installed_apps', return_value=[info for info in installed
                                                                   if info.get_id() != UNKNOWN_ID]):
            monitor.emit('changed')
            yield 'AppInfoMonitor changed refreshes the grid and keeps Bridge selected', lambda: (
                names() == ['Bridge'] and selected_and_focused('Bridge'))
        monitor.emit('changed')
        yield 'a second AppInfoMonitor change restores Archive without losing the Bridge selection', lambda: (
            names() == ['Archive', 'Bridge'] and selected_and_focused('Bridge'))

    def _apps_list_steps(self, window, slot, press):
        page = _visible(slot)
        # Keep the original model for diagnostics. Files can remap the page while changing modes.
        initial_selection = page._selection
        preferences = Gio.Settings.new('org.gnome.nautilus.preferences')

        def files_mode(mode):
            return (ui.view_mode(_overlay(slot).get_child()) == mode
                    and preferences.get_enum('default-folder-viewer') == mode)

        def list_visible():
            return (_visible(slot) == page and isinstance(page._view, Gtk.ColumnView)
                    and page._view.get_mapped() and files_mode(ui.LIST_MODE))

        def names():
            return [item.display_name for item in page._selection] if page._selection is not None else []

        def cell(name, field):
            return next((cell for cell in _descendants(page._list, apps_page._AppListCell)
                         if _allocated(cell) and cell.field == field and cell.item is not None
                         and cell.item.display_name == name), None)

        def selected_and_focused(view, name):
            if not _focused_within(window, view):
                return False
            item = view.get_model().get_selected_item()
            if item is None or item.display_name != name:
                return False
            focus = window.get_focus()
            focused = page._cell_for_widget(focus)
            return focus.get_mapped() and focused is not None and focused.item == item

        def menu_labels():
            return _app_menu_sections(page._popover)

        def menu_detached(menu):
            return page._popover is None and menu.get_parent() is None and not menu.get_visible()

        def menu_close_details(menu):
            focus = window.get_focus()
            focused_cell = page._cell_for_widget(focus)
            row = page._row_for_cell(focused_cell) if focused_cell is not None else None
            focused = focused_cell.item if focused_cell is not None else None
            selection = page._selection
            selected = selection.get_selected_item() if selection is not None else None
            return (f'focus widget={_widget_geometry(focus) if focus is not None else None}, '
                    f'focused row={row.__gtype__.name if row is not None else None} '
                    f'app={focused.display_name if focused is not None else None!r}, '
                    f'selected={selected.display_name if selected is not None else None!r} '
                    f'at position={selection.get_selected() if selection is not None else None}, '
                    f'selection model rebuilt={selection != initial_selection}, '
                    f'initial model position={initial_selection.get_selected()}, window active={window.is_active()}, '
                    f'popover detached={menu_detached(menu)}, visible={menu.get_visible()}, '
                    f'parent={type(menu.get_parent()).__name__}, close idle={page._menu_close_idle}, '
                    f'menu sections={menu_labels()!r}')

        was_maximized = window.is_maximized()
        window.maximize()
        self._action(slot, ui.VIEW_MODE, GLib.Variant('u', ui.LIST_MODE))
        yield 'the Files list action shows the Apps columns in Name order', lambda: (
            window.is_maximized() and list_visible() and names() == ['Archive', 'Bridge', 'Zenith']
            and [column.get_title() for column in page._list.get_columns()] == ['Name', 'Kind', 'Size']
            and _focused_within(window, page._list))
        for name, _icon, size, source in APPS.values():
            kind = 'Flatpak app' if source == 'flatpak' else 'System app'
            amount = GLib.format_size(size) if size is not None else '—'
            yield f'{name} shows {kind} and {amount} in the list', lambda: (
                (kind_cell := cell(name, 'kind')) is not None and kind_cell.label.get_label() == kind
                and (size_cell := cell(name, 'size')) is not None and size_cell.label.get_label() == amount)

        def size_header():
            if page._list is None:
                return None
            return next((header for header in _descendants(page._list, Gtk.Widget)
                         if header.get_accessible_role() == Gtk.AccessibleRole.COLUMN_HEADER and _allocated(header)
                         and any(label.get_label() == 'Size' for label in _descendants(header, Gtk.Label))), None)

        def sort_state():
            sorter = page._list.get_sorter()
            column = sorter.get_primary_sort_column()
            return column.get_title() if column is not None else None, sorter.get_primary_sort_order()

        def sort_details():
            if page._list is None:
                return 'Apps list is unmapped'
            column, order = sort_state()
            scroll = page._scroll.get_hadjustment()
            return (f'primary sort={column} {order.value_nick}, '
                    f'rows={[(item.display_name, item.size) for item in page._selection]}, '
                    f'list width={page._list.get_width()}, horizontal scroll={scroll.get_value()}, '
                    f'viewport width={scroll.get_page_size()}, scroll upper={scroll.get_upper()}')

        def size_sorted():
            # The rows the list shows, in order; Files' mode and mapping were proven by the steps above.
            return (isinstance(page._view, Gtk.ColumnView) and sort_state() == ('Size', Gtk.SortType.ASCENDING)
                    and [item.display_name for item in page._selection] == ['Bridge', 'Zenith', 'Archive'])

        yield 'list columns resize by their edges and headers don’t reorder', lambda: (
            all(column.get_resizable() for column in page._list.get_columns()) and not page._list.get_reorderable())
        yield 'the Size sort header is allocated', size_header, sort_details
        # Header clicks are GTK's own ColumnView code; synthetic pointer routing to the header proved unreliable in
        # headless Mutter. Sort through the same column the header toggles and check our numeric sorter.
        size_column = next(column for column in page._list.get_columns() if column.get_title() == 'Size')
        page._list.sort_by_column(size_column, Gtk.SortType.ASCENDING)
        yield 'sorting by the Size column orders by numeric size (unknown last)', size_sorted, sort_details

        allowed = _zenith_menu()

        def list_menu_open():
            return (menu_labels() == allowed and (anchor := cell('Zenith', 'size')) is not None
                    and page._popover.get_parent() == anchor and page._selection.get_selected_item() == anchor.item)

        def target_center():
            target = cell('Zenith', 'size')
            if target is None:
                return None
            view = page._context_click.get_widget()
            ok, bounds = target.compute_bounds(view)
            if ok:
                center = (bounds.get_x() + bounds.get_width() / 2,
                          bounds.get_y() + bounds.get_height() / 2)
                if page._cell_for_widget(view.pick(*center, Gtk.PickFlags.DEFAULT)) == target:
                    return center
            return None

        yield 'Zenith’s Size cell can be picked after sorting', target_center, sort_details
        # Like the grid steps, press the page's own secondary-click gesture at the cell's centre: synthetic pointer
        # routing into the ColumnView is unreliable in headless Mutter, and the gesture is our code under test.
        page._menu_motion.emit('motion', *target_center())
        yield 'hovering Zenith’s list cell caches its Shell state', lambda: (
            page._app_states.get(REMOVABLE_ID) == (True, False, False, True, True, True, True)
            and target_center() is not None), lambda: (
            f'Shell state={page._app_states!r}, Zenith hit target={target_center()!r}, {sort_details()}')
        # Sorting and focus scrolling can move rows while the D-Bus reply is pending.
        page._context_click.emit('pressed', 1, *target_center())
        yield 'right-clicking a list cell selects Zenith and anchors its Apps menu', list_menu_open, (
            lambda: menu_close_details(page._popover) if page._popover is not None else f'menu sections={menu_labels()!r}')
        if page._selection != initial_selection:
            print(f'Apps selection model rebuilt before menu close (initial position={initial_selection.get_selected()}, '
                  f'current position={page._selection.get_selected()})', flush=True)
        menu = page._popover
        menu.popdown()
        yield 'closing the list menu restores the selected row’s focus', lambda: (
            menu_detached(menu) and selected_and_focused(page._list, 'Zenith')), lambda: menu_close_details(menu)
        press(Gdk.KEY_Shift_L, Gdk.KEY_F10)
        yield 'Shift+F10 opens the same menu for the focused list row', lambda: menu_labels() == allowed
        menu = page._popover
        menu.popdown()
        yield 'the keyboard menu closes and keeps list row focus', lambda: (
            menu_detached(menu) and selected_and_focused(page._list, 'Zenith')), lambda: menu_close_details(menu)

        launched = []

        def launch(info, _context, _cancellable, ready):
            launched.append(info.get_id())
            ready(True)

        with patch.object(page, '_launcher', launch):
            press(Gdk.KEY_Return)
            yield 'Enter opens the focused list app', lambda: launched == [REMOVABLE_ID]

        press(Gdk.KEY_z)
        yield 'typing in the list filters to Zenith without starting Files search', lambda: (
            page._entry.get_text() == 'z' and _focused_within(window, page._entry) and names() == ['Zenith']
            and not slot.get_property(ui.SEARCH_VISIBLE))
        press(Gdk.KEY_Tab)
        yield 'Tab returns focus to the filtered Apps list', lambda: selected_and_focused(page._list, 'Zenith')
        press(Gdk.KEY_Control_L, Gdk.KEY_2)
        yield 'Ctrl+2 switches to grid and keeps the Apps filter, selection and focus', lambda: (
            _visible(slot) == page and page._view == page._grid and page._grid.get_model() == page._selection
            and files_mode(ui.GRID_MODE) and page._entry.get_text() == 'z'
            and names() == ['Zenith'] and selected_and_focused(page._grid, 'Zenith'))
        self._action(slot, ui.VIEW_MODE, GLib.Variant('u', ui.LIST_MODE))
        yield 'switching back to list keeps the same filtered app focused', lambda: (
            list_visible() and page._list.get_model() == page._selection and page._entry.get_text() == 'z'
            and selected_and_focused(page._list, 'Zenith'))
        press(Gdk.KEY_Escape)
        yield 'Escape closes the filter and reveals the preserved Size sort', lambda: (
            list_visible() and _focused_within(window, page._list) and not page._search.get_search_mode()
            and not page._entry.get_text() and names() == ['Bridge', 'Zenith', 'Archive'])

        tabs = ui.find(window, ui.TAB_VIEW)
        self._action(window, ui.NEW_TAB)
        yield 'the new Apps tab opens in Files’ list mode', lambda: (
            (tab := _selected(tabs)) != slot and isinstance(other := _visible(tab), apps_page.AppsGridPage)
            and isinstance(other._view, Gtk.ColumnView) and _focused_within(window, other._view))
        self._action(window, ui.CLOSE_TAB)
        yield 'returning to the Apps tab restores list focus and its Size sort', lambda: (
            _selected(tabs) == slot and list_visible() and _focused_within(window, page._list)
            and [item.display_name for item in page._selection] == ['Bridge', 'Zenith', 'Archive'])

        self._action(slot, ui.VIEW_MODE, GLib.Variant('u', ui.GRID_MODE))
        if not was_maximized:
            window.unmaximize()
        yield 'Files and Apps both return to grid', lambda: (
            _visible(slot) == page and page._view == page._grid and _focused_within(window, page._grid)
            and window.is_maximized() == was_maximized and files_mode(ui.GRID_MODE))

    def _apps_shots(self, window, slot, output):
        page = _visible(slot)
        original_mode = ui.view_mode(_overlay(slot).get_child())
        suffix = '-lt' if self.text_scale == 1.5 else f'-text-{self.text_scale:g}' if self.text_scale != 1 else ''
        for mode, name, view in ((ui.GRID_MODE, 'grid', page._grid), (ui.LIST_MODE, 'list', page._list)):
            self._action(slot, ui.VIEW_MODE, GLib.Variant('u', mode))

            def ready():
                return (_visible(slot) == page and page._view == view and _allocated(page) and _allocated(view)
                        and _apps_path_ready(window)
                        and (mode == ui.GRID_MODE or os.environ.get('ANDROMEDA_FILES_FAKE_APPS') != '1'
                             or all(app_id in page._size_cache for app_id in APPS)))

            yield f'Apps {name} is mapped and allocated for screenshots', ready, lambda: (
                f'Apps page active={_visible(slot) == page}, target view active={page._view == view}, '
                f'{_widget_geometry(page)}, {_widget_geometry(view)}')
            yield from self._storage_shots(window, output, f'files-apps-{name}{suffix}',
                                          ready_to_capture=ready, content=view)
        self._action(slot, ui.VIEW_MODE, GLib.Variant('u', original_mode))
        yield 'Apps returns to its previous Files view mode after the screenshots', lambda: (
            page._mode == original_mode and ui.view_mode(_overlay(slot).get_child()) == original_mode)

    def _item_menu_steps(self, window, slot):
        fixture = Path(GLib.get_home_dir(), 'Item menu fixture').as_uri()
        self._action(slot, ui.OPEN_LOCATION, GLib.Variant('s', fixture))
        yield 'the long menu fixture loads in a maximized window', lambda: (
            window.is_maximized() and _loaded(slot, fixture))
        for name, mode, widget_type in (('List', ui.LIST_MODE, Gtk.ColumnView),
                                        ('Grid', ui.GRID_MODE, Gtk.GridView)):
            self._action(slot, ui.VIEW_MODE, GLib.Variant('u', mode))
            yield f'{name} loads the menu fixture', lambda: (
                _loaded(slot, fixture) and ui.view_mode(_overlay(slot).get_child()) == mode)
            root = ui.find(_visible(slot), ui.FILES_VIEW)
            view = next(_descendants(root, widget_type))
            yield from self._item_menu_click_steps(window, root, view, name, Gtk.PositionType.RIGHT)

        self.settings.set(columns.ENABLED_KEY, True)
        yield 'the Columns shortcut is ready for the menu fixture', lambda: bool(_view_controllers(window))
        _press_view_shortcut(window, 3)

        def column_view():
            if (page := _columns_page(slot)) is not None and _visible(slot) == page and page.get_mapped():
                frames = _column_frames(page)
                if frames:
                    view = next(_descendants(frames[-1], Gtk.ListView), None)
                    if view is not None and view.get_model().get_n_items() == ITEM_MENU_ROWS:
                        return view
            return None

        yield 'Columns loads all rows of the menu fixture', lambda: column_view() is not None
        view = column_view()
        yield from self._item_menu_click_steps(window, view, view, 'Columns', Gtk.PositionType.RIGHT)

        self.settings.set(columns.ENABLED_KEY, False)
        self.settings.set(columns.ACTIVE_KEY, False)
        yield 'closing Columns restores the stock view', lambda: _columns_page(slot) is None
        self._action(slot, ui.VIEW_MODE, GLib.Variant('u', ui.LIST_MODE))
        yield 'List is ready for the inactive loader comparison', lambda: (
            _loaded(slot, fixture) and ui.view_mode(_overlay(slot).get_child()) == ui.LIST_MODE)
        stub = Path(GLib.get_user_data_dir(), 'nautilus-python', 'extensions', 'andromeda-files-computer.py')
        source = stub.readlink()
        stub.unlink()
        try:
            yield 'loader removal unpatches the menu fixture', lambda: not loader.active and _sidebar(window) is None
            root = ui.find(_visible(slot), ui.FILES_VIEW)
            view = next(_descendants(root, Gtk.ColumnView))
            yield from self._item_menu_click_steps(window, root, view, 'List with loader off',
                                                  Gtk.PositionType.BOTTOM)
        finally:
            stub.symlink_to(source)
        yield 'the loader returns after the placement checks', lambda: loader.active and _sidebar(window) is not None

    def _item_menu_click_steps(self, window, root, view, name, position):
        model = view.get_model()
        yield f'{name} has all {ITEM_MENU_ROWS} menu fixture items', lambda: model.get_n_items() == ITEM_MENU_ROWS
        index = model.get_n_items() - 1
        item = model.get_item(index)
        is_columns = isinstance(view, Gtk.ListView)
        filename = item.get_name() if is_columns else Gio.File.new_for_uri(stock_item_uri(item)).get_basename()
        if not is_columns:
            model.select_item(index, True)
        flags = Gtk.ListScrollFlags(0)
        if isinstance(view, Gtk.ColumnView):
            view.scroll_to(index, None, flags)
        else:
            view.scroll_to(index, flags)

        def target():
            for label in _descendants(view, Gtk.Label):
                if label.get_text() == filename and _allocated(label):
                    row = label.get_parent()
                    x, y = row.get_width() / 2, row.get_height() / 2
                    ok, point = row.compute_point(window, Graphene.Point().init(x, y))
                    if ok:
                        hit = window.pick(point.x, point.y, Gtk.PickFlags.DEFAULT)
                        if hit is not None and (hit == row or hit.is_ancestor(row)):
                            return row, x, y
            return None

        def menu():
            return next((child for child in _descendants(root, Gtk.PopoverMenu) if child.get_mapped()), None)

        def details():
            if (popup := menu()) is None:
                return 'no mapped item menu'
            return (f'position={popup.get_position().value_nick}, valign={popup.get_valign().value_nick}, '
                    f'arrow={popup.get_has_arrow()}, (click y, popup y, height, natural height, '
                    f'vertical scroll ranges)={_menu_placement(window, popup)!r}')

        def placed():
            popup = menu()
            if (popup is None or not model.is_selected(index) or popup.get_position() != position
                    or popup.get_has_arrow()):
                return False
            if position == Gtk.PositionType.BOTTOM:
                # Stock labels carry mnemonics ("P_roperties").
                return 'Properties' in (label.replace('_', '') for label in _menu_labels(popup.get_menu_model()))
            placement = _menu_placement(window, popup)
            if placement is None or popup.get_valign() != Gtk.Align.START:
                return False
            click_y, top, height, natural, scroll_ranges = placement
            return (click_y > window.get_surface().get_height() * .75 and top < click_y
                    and height >= natural > 0 and all(scroll <= 0 for scroll in scroll_ranges))

        yield f'{name} allocates the last item for a bottom-row click', lambda: target() is not None
        row, x, y = target()
        # Headless pointer motion can reach the surface without being dispatched to the row.
        # Drive the same gesture as the other Columns checks, or the NautilusListBase signal
        # the stock gesture emits after selecting its item. Both open the real menu at this point.
        if is_columns:
            _secondary_click(row).emit('pressed', 1, x, y)
        else:
            stock_view = ui.find(root, ui.LIST_VIEW if isinstance(view, Gtk.ColumnView) else ui.GRID_VIEW)
            stock_view.emit('popup-selection-context-menu', x, y, row)
        expectation = ('opens at the stock BOTTOM position with Properties' if position == Gtk.PositionType.BOTTOM else
                       'opens RIGHT with no arrow and slides above the click at full height without scrolling')
        yield f'{name} item menu {expectation}', placed, details
        popup = menu()
        popup_model = popup.get_menu_model()
        if position == Gtk.PositionType.BOTTOM:
            def stock_shape():
                actions = {value.get_string() for row, index in _top_menu_rows(popup_model)
                           if (value := row.get_item_attribute_value(index, Gio.MENU_ATTRIBUTE_ACTION, None))
                           is not None}
                return ({'view.move-to', 'view.copy-to', 'view.properties'} <= actions
                        and not {'Open in', 'More'} & _top_submenus(popup_model).keys())

            yield f'{name} keeps the stock selection menu model', stock_shape
        elif is_columns:
            yield 'Columns puts Copy path with Properties in the last section', lambda: (
                tuple(_menu_labels(popup_model.get_item_link(popup_model.get_n_items() - 1,
                                                            Gio.MENU_LINK_SECTION)))[-2:]
                == ('Copy path', 'Properties'))
        elif isinstance(view, Gtk.ColumnView):
            yield 'List groups stock actions and displays at most 14 file rows', lambda: (
                bool({'Open in', 'More'} & _top_submenus(popup_model).keys())
                and 0 < len(tuple(_visible_menu_buttons(popup))) <= 14
            ), lambda: (f'submenus={list(_top_submenus(popup_model))}, visible rows='
                        f'{[button.get_property("text") for button in _visible_menu_buttons(popup)]}')
        popup.popdown()
        yield f'{name} item menu closes', lambda: not popup.get_mapped()

    def _columns_steps(self, window, slot):
        fixture = Path(GLib.get_home_dir(), *COLUMNS_FIXTURE)
        base = fixture / 'a/b'
        nested = base / 'c'
        sibling = fixture / 'a/Another'
        sibling_chain = (sibling.as_uri(),)
        stack = slot.get_child()
        stock = stack.get_first_child()
        self.settings.set(columns.ENABLED_KEY, False)
        self.settings.set(columns.ACTIVE_KEY, False)
        self.settings.set(columns.WIDTH_KEY, columns.DEFAULT_WIDTH_CHARS)
        self.settings.set(columns.PREVIEW_KEY, True)
        self.settings.set(columns.PREVIEW_WIDTH_KEY, 32)
        self.settings.set(columns.AUTO_FIT_KEY, False)
        yield 'double-click folder opening is off by default', lambda: (
            self.settings.get(OPEN_FOLDERS_DOUBLE_CLICK_KEY) is False)
        yield 'stock view controls are ready for the Columns checks', lambda: (
            _columns_page(slot) is None and not _view_controllers(window))
        window.maximize()
        if not self.stock:
            yield from self._item_menu_steps(window, slot)
        original_focus = stock.get_can_focus()
        original_children = tuple(ui.children(stack))
        self._action(slot, ui.OPEN_LOCATION, GLib.Variant('s', base.as_uri()))
        yield 'nested fixture loads in a maximized Files window', lambda: (
            window.is_maximized() and _loaded(slot, base.as_uri()))
        parts = guard.check_column_switchers(window)
        stock_layout = tuple((part.controls.get_parent(), tuple(ui.children(part.controls.get_parent())),
                              part.button.get_visible()) for part in parts)

        def controls_restored():
            return all(tuple(ui.children(parent)) == children and part.button.get_visible() == visible
                       for part, (parent, children, visible) in zip(parts, stock_layout))

        def switchers():
            result = []
            for part, (parent, children, _visible) in zip(parts, stock_layout):
                box = part.controls.get_prev_sibling()
                if not isinstance(box, Gtk.Box):
                    return ()
                items = tuple(ui.children(box))
                if len(items) != 2 or not isinstance(items[0], Adw.ToggleGroup) or not isinstance(items[1], Gtk.MenuButton):
                    return ()
                siblings = tuple(ui.children(parent))
                if (tuple(child for child in siblings if child != box) != children or part.button.get_visible()
                        or box.get_visible() != part.controls.get_visible()
                        or box.get_sensitive() != part.button.get_sensitive()):
                    return ()
                result.append((box, *items))
            return tuple(result)

        def switched(name):
            return bool(switchers()) and all(group.get_active_name() == name for _, group, _ in switchers())

        def mode_is(mode):
            overlay = _overlay(slot)
            return overlay is not None and ui.view_mode(overlay.get_child()) == mode

        def grid():
            return mode_is(ui.GRID_MODE)

        self._action(slot, ui.VIEW_MODE, GLib.Variant('u', ui.GRID_MODE))
        self.settings.set(columns.ENABLED_KEY, True)
        yield 'both view-controls holders contain the switcher and the stock menu model', lambda: (
            switched('grid') and grid() and not any(_columns_menu_entries(window))
            and all(button.get_popover().get_menu_model() == part.menu
                    for (_, _, button), part in zip(switchers(), parts)))
        (_, toolbar, toolbar_options), (_, action_bar, _) = switchers()
        toolbar.set_active_name('list')
        yield 'the toolbar List toggle selects the stock list and updates both switchers', lambda: (
            switched('list') and mode_is(ui.LIST_MODE) and _loaded(slot, base.as_uri()))
        action_bar.set_active_name('grid')
        yield 'the action bar Grid toggle selects the stock grid and updates both switchers', lambda: (
            switched('grid') and grid() and _loaded(slot, base.as_uri()))
        toolbar_options.popup()
        yield 'stock View Options maps with its own zoom buttons', lambda: (
            (popover := toolbar_options.get_popover()).get_mapped()
            and {button.get_action_name() for button in _descendants(popover, Gtk.Button)}
            >= {'view.zoom-out', 'view.zoom-in'})
        toolbar_options.popdown()
        yield 'stock View Options closes', lambda: not toolbar_options.get_popover().get_mapped()
        toolbar.set_active_name('columns')
        yield 'the Columns stack child maps and guards focus on the unmapped stock box', lambda: (
            self.settings.get(columns.ACTIVE_KEY) and _columns_page(slot) is not None
            and _visible(slot) == _columns_page(slot) and _visible(slot).get_mapped()
            and not stock.get_mapped() and not stock.get_can_focus() and grid() and switched('columns'))
        page = _columns_page(slot)

        def views():
            return tuple(_descendants(_columns_strip(page), Gtk.ListView))

        def position(view, name):
            return next((index for index, info in enumerate(view.get_model()) if info.get_name() == name), None)

        def selection(view):
            model = view.get_model()
            selected = model.get_selection()
            return [model.get_item(selected.get_nth(i)).get_name() for i in range(selected.get_size())]

        def focused(widget):
            focus = window.get_focus()
            return focus is not None and (focus == widget or focus.is_ancestor(widget))

        def focus_details():
            path, widget = [], window.get_focus()
            while widget is not None and len(path) < 8:
                path.append(widget.__gtype__.name)
                widget = widget.get_parent()
            return f'  focus={" < ".join(path) or None}'

        def pathbar_jump(path):
            pathbar = ui.find(ui.find(window, ui.TOOLBAR), ui.PATH_BAR)
            if pathbar is None:
                raise RuntimeError('Files pathbar is unavailable')
            # Use the same signal and flags as a breadcrumb click.
            pathbar.emit('open-location', Gio.File.new_for_path(str(path)), 0)

        def chain_uris():
            if (current_page := _columns_page(slot)) is None:
                return ()
            # The loading and empty-folder label keeps the folder's parse name.
            return tuple(Gio.File.parse_name(label.get_tooltip_text()).get_uri()
                         for frame in _column_frames(current_page)
                         for label in _descendants(frame, Gtk.Label)
                         if label.has_css_class('dim-label') and label.get_tooltip_text())

        def jump_details(path):
            return (f'  target={path.as_uri()!r} slot_uri={_uri(slot)!r} loading={slot.get_property("loading")} '
                    f'allow_stop={slot.get_property(ui.ALLOW_STOP)} visible_child={stack.get_visible_child_name()!r} '
                    f'chain_uris={chain_uris()!r}\n{focus_details()}')

        yield 'Columns starts with one default-width column rooted at the requested folder', lambda: (
            len(_column_frames(page)) == len(views()) == 1 and chain_uris() == (base.as_uri(),)
            and _column_frames(page)[0].width_chars == columns.DEFAULT_WIDTH_CHARS
            and _allocated(_column_frames(page)[0])
            and not any(label.has_css_class('heading')
                        for label in _descendants(_column_frames(page)[0], Gtk.Label))
            and position(views()[-1], 'c') is not None
            and not selection(views()[-1]) and focused(views()[-1])), focus_details

        initial = _column_frames(page)
        frame = initial[-1]

        def drag(frame, chars):
            offset = frame.character_width() * chars
            frame.drag.emit('drag-begin', 0., 0.)
            frame.drag.emit('drag-update', offset, 0.)
            frame.drag.emit('drag-end', offset, 0.)

        drag(frame, 8)
        yield 'dragging a resize handle changes only that column by eight characters', lambda: (
            frame.width_chars == 32 and all(other.width_chars == 24 for other in initial[:-1])
            and self.settings.get(columns.WIDTH_KEY) == 24)
        parent_view = views()[-1]
        children = _columns_strip(page).observe_children()
        immediate = []

        def track_addition(*_args):
            if len(_column_frames(page)) == 2:
                immediate.append(_uri(slot) == base.as_uri())

        handler = children.connect('items-changed', track_addition)
        try:
            parent_view.get_model().select_item(position(parent_view, 'c'), True)
            yield 'selecting a folder immediately adds its column before the slot navigates', lambda: any(immediate)
        finally:
            children.disconnect(handler)
        yield 'the folder selection navigates the slot and keeps focus in its column', lambda: (
            _loaded(slot, nested.as_uri()) and _visible(slot) == page and focused(parent_view)
            and _column_frames(page)[:-1] == initial and frame.width_chars == 32 and switched('columns')), focus_details

        with patch.object(Gtk.GestureDrag, 'get_current_event_state', return_value=Gdk.ModifierType.ALT_MASK):
            drag(frame, 4)
        yield 'Alt-drag resizes all columns and saves the default width', lambda: (
            all(other.width_chars == 36 for other in _column_frames(page)) and self.settings.get(columns.WIDTH_KEY) == 36)
        frame.click.emit('pressed', 2, 0., 0.)
        yield 'double-click fits the column without changing the saved default', lambda: (
            columns.MIN_WIDTH_CHARS <= frame.width_chars < 36 and self.settings.get(columns.WIDTH_KEY) == 36)
        fitted = tuple(other.fit_width() for other in _column_frames(page))
        with patch.object(Gtk.GestureClick, 'get_current_event_state', return_value=Gdk.ModifierType.ALT_MASK):
            frame.click.emit('pressed', 2, 0., 0.)
        yield 'Alt-double-click fits each column independently and keeps the saved default', lambda: (
            tuple(other.width_chars for other in _column_frames(page)) == fitted
            and self.settings.get(columns.WIDTH_KEY) == 36)

        tabs = ui.find(window, ui.TAB_VIEW)
        original_tab = tabs.get_selected_page()
        self._action(window, ui.NEW_TAB)

        def new_tab_focused():
            other = _selected(tabs)
            if other == slot or (view := _columns_page(other)) is None:
                return False
            lists = tuple(_descendants(_columns_strip(view), Gtk.ListView))
            return bool(lists) and focused(lists[-1])

        yield 'switching to a new tab focuses the last column of its Columns page', new_tab_focused, focus_details
        other_tab = tabs.get_selected_page()
        yield 'new columns use the width saved by Alt-drag', lambda: (
            len(frames := _column_frames(_columns_page(other_tab.get_child()))) == 1
            and all(other.width_chars == 36 for other in frames))
        tabs.set_selected_page(original_tab)
        yield 'switching back focuses the same column of the original Columns page', lambda: (
            _selected(tabs) == slot and focused(parent_view)), focus_details
        tabs.set_selected_page(other_tab)
        yield 'switching to the second tab again focuses its last column', new_tab_focused, focus_details
        self._action(window, ui.CLOSE_TAB)
        yield 'closing the second tab keeps the original column chain and its focus', lambda: (
            _selected(tabs) == slot and _column_frames(page)[:-1] == initial and focused(parent_view)), focus_details

        _secondary_click(frame.handle).emit('pressed', 1, 3., 80.)
        menu = frame.menu
        yield 'a column divider opens the three right-size commands at the pointer', lambda: (
            menu.get_mapped() and tuple(_menu_labels(menu.get_menu_model())) == (
                'Right Size This Column', 'Right Size All Columns Individually', 'Right Size All Columns Equally'))
        widest = max(other.fit_width() for other in _column_frames(page))
        _menu_button(menu, 'Right Size All Columns Equally').emit('clicked')
        yield 'Right Size All Columns Equally applies and persists the largest fit', lambda: (
            all(other.width_chars == widest for other in _column_frames(page))
            and self.settings.get(columns.WIDTH_KEY) == widest and not menu.get_mapped())
        parent_view.grab_focus()

        toolbar_options.popup()
        yield 'Columns View Options maps with Hidden Files, Preview, Auto-Fit, and Reset', lambda: (
            (popover := toolbar_options.get_popover()).get_mapped()
            and tuple(_menu_labels(popover.get_menu_model())) == (
                'Show Hidden Files', 'Show Preview', 'Resize Columns to Fit Filenames', 'Reset Column Widths'))
        self._action(toolbar_options.get_popover(), column_controls.RESET_WIDTHS)
        toolbar_options.popdown()
        yield 'Reset Column Widths restores every column and the default to 24', lambda: (
            all(other.width_chars == 24 for other in _column_frames(page))
            and self.settings.get(columns.WIDTH_KEY) == 24 and not toolbar_options.get_popover().get_mapped())

        yield from self._settle()
        self._action(slot, ui.BACK)
        yield 'Back truncates the chain in place and focuses its last column', lambda: (
            _loaded(slot, base.as_uri()) and _visible(slot) == page and focused(views()[-1])
            and _column_frames(page) == initial), focus_details
        yield from self._settle()
        yield 'single-click Back leaves the parent column unselected without reopening its child', lambda: (
            _loaded(slot, base.as_uri()) and _column_frames(page) == initial and not selection(views()[-1]))
        self._action(slot, ui.FORWARD)
        yield 'Forward restores the chain and parent focus from before Back', lambda: (
            _loaded(slot, nested.as_uri()) and chain_uris() == (base.as_uri(), nested.as_uri())
            and focused(views()[0]) and selection(views()[0]) == [nested.name]), focus_details
        # Leave through Columns so ShowItems can open the fixture with a single column later.
        views()[0].get_model().unselect_all()
        yield 'clearing the path selection returns to the parent folder', lambda: (
            _loaded(slot, base.as_uri()) and chain_uris() == (base.as_uri(),)), focus_details
        yield from self._settle()
        pathbar_jump(sibling)
        yield ('the pathbar jump reaches the slot', lambda: _uri(slot) == sibling.as_uri(),
               lambda: jump_details(sibling))
        yield 'a jump from the stock pathbar rebuilds the chain for a different branch', lambda: (
            _loaded(slot, sibling.as_uri()) and _visible(slot) == page and chain_uris() == sibling_chain
            and _column_frames(page)[0] != initial[0] and focused(views()[-1])), lambda: jump_details(sibling)
        yield from self._settle()

        downloads = Path(GLib.get_home_dir(), 'Downloads')
        if GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DOWNLOAD) != str(downloads) or not downloads.is_dir():
            raise RuntimeError(f'Expected the fixture Downloads special directory at {downloads}')
        downloads_uri = downloads.as_uri()
        downloads_row = None

        def downloads_listed():
            nonlocal downloads_row
            downloads_row = _stock_sidebar_row(window, downloads_uri)
            return downloads_row is not None

        yield f'Downloads ({downloads_uri}) appears in the stock sidebar', downloads_listed
        if not downloads_row.activate():
            raise RuntimeError('could not activate the Downloads sidebar row')
        yield 'opening Downloads from the sidebar starts exactly one Downloads column', lambda: (
            _loaded(slot, downloads_uri) and chain_uris() == (downloads_uri,)
            and position(views()[-1], 'fixture') is not None), lambda: jump_details(downloads)
        long_name = 'W' * 80 + '.txt'
        (downloads / long_name).touch()
        try:
            self._action(toolbar_options, f'andromeda.{columns.AUTO_FIT_KEY}')
            yield 'Resize Columns to Fit Filenames fits a long bound name up to 48 characters', lambda: (
                self.settings.get(columns.AUTO_FIT_KEY) and _column_frames(page)[0].width_chars == 48)
            self._action(toolbar_options, f'andromeda.{columns.AUTO_FIT_KEY}')
            yield 'turning off auto-fit leaves the fitted width in place', lambda: (
                not self.settings.get(columns.AUTO_FIT_KEY) and _column_frames(page)[0].width_chars == 48)
        finally:
            (downloads / long_name).unlink(missing_ok=True)

        toolbar = ui.find(window, ui.TOOLBAR)
        self._action(toolbar, 'toolbar.edit-location')

        def typing():
            focus = window.get_focus()
            return isinstance(focus, Gtk.Editable) and focus.get_editable() and focus.is_ancestor(toolbar)

        yield 'the stock location entry takes focus from Columns', typing, focus_details
        entry = window.get_focus()
        while entry.__gtype__.name != 'NautilusLocationEntry':
            entry = entry.get_parent()
        pathbar_jump(base)
        yield 'a stock navigation rebuilds the chain without taking focus from the location entry', lambda: (
            _loaded(slot, base.as_uri()) and len(views()) == 1 and views()[-1].get_mapped()
            and position(views()[-1], 'c') is not None and typing()), lambda: jump_details(base)
        yield from self._settle()
        entry.emit('cancel')

        def preview_frame():
            return page.get_last_child()

        def preview_selected(view, name, directory, count):
            frame = preview_frame()
            return (_loaded(slot, directory.as_uri()) and _visible(slot) == page
                    and len(_column_frames(page)) == count and selection(view) == [name]
                    and frame is not None and frame.get_mapped()
                    and any(label.get_label() == name for label in _descendants(frame, Gtk.Label)))

        bus = self.app.get_dbus_connection()
        service = 'org.freedesktop.FileManager1'

        def show_item(name):
            replies = []
            bus.call(service, '/org/freedesktop/FileManager1', service, 'ShowItems',
                     GLib.Variant('(ass)', ([(nested / name).as_uri()], '')), None,
                     Gio.DBusCallFlags.NO_AUTO_START, 5000, None, lambda _bus, result: replies.append(result))
            yield f'Files accepts ShowItems for {name} on the session bus', lambda: bool(replies)
            bus.call_finish(replies[0])

        original_slot, original_page, original_stack = slot, page, stack
        yield from show_item(PREVIEW_IMAGE)
        yield 'ShowItems activates the Columns tab for the parent folder', lambda: (
            _loaded(shown := _selected(tabs), nested.as_uri())
            and _columns_page(shown) is not None and _visible(shown) == _columns_page(shown))
        slot = _selected(tabs)
        page, stack = _columns_page(slot), slot.get_child()
        yield 'ShowItems opens the parent in Columns, selects the file, and shows its name in the preview', lambda: (
            _loaded(slot, nested.as_uri()) and chain_uris() == (nested.as_uri(),)
            and position(views()[-1], PREVIEW_NAME) is not None
            and preview_selected(views()[-1], PREVIEW_IMAGE, nested, 1)
            and focused(views()[-1])), lambda: jump_details(nested)
        deepest = views()[-1]
        yield from show_item(PREVIEW_NAME)
        yield 'ShowItems selects and previews a second file in the same Columns folder', lambda: (
            views()[-1] == deepest and preview_selected(deepest, PREVIEW_NAME, nested, 1)
            and focused(deepest)), lambda: jump_details(nested)

        def reveal_edges():
            dock = preview_frame()
            valid, bounds = dock.compute_bounds(page)
            right = bounds.get_x() + bounds.get_width() if valid and _allocated(dock) else None
            return right, page.get_width()

        def revealed():
            right, width = reveal_edges()
            return right == width

        def reveal_details():
            right, width = reveal_edges()
            return f'  dock right edge={right} root width={width} Files width={window.get_width()}'

        def blank_column_area():
            strip = _columns_strip(page)
            first, = _column_frames(page)
            content = first.get_last_child().get_prev_sibling()
            return (strip.get_width() > first.get_width() + 10
                    and strip.has_css_class('view') and content.has_css_class('view')
                    and strip.pick(first.get_width() + 10, 15, Gtk.PickFlags.DEFAULT) == strip)

        window.unmaximize()
        yield 'Files leaves maximized mode for the dock width checks', lambda: not window.is_maximized()
        window.set_default_size(1400, 760)
        yield 'with one file column, the dock ends at the window content edge beside blank column background', lambda: (
            abs(window.get_width() - 1400) <= 32 and revealed() and blank_column_area()), reveal_details
        window.set_default_size(600, 760)

        def narrow_dock():
            dock = preview_frame()
            expected = columns._dock_width(page.get_width(), dock.width_chars, dock.character_width())
            return abs(window.get_width() - 600) <= 32 and (
                _allocated(dock) and dock.get_width() == expected if expected else not dock.get_child_visible())

        yield 'the dock caps its allocation or hides according to the space at 600 px', narrow_dock, reveal_details
        window.set_default_size(1400, 760)
        yield 'the dock returns to its saved width at 1400 px', lambda: (
            abs(window.get_width() - 1400) <= 32 and revealed()
            and self.settings.get(columns.PREVIEW_WIDTH_KEY) == preview_frame().width_chars == 32
            and preview_frame().get_width() == columns._dock_width(
                page.get_width(), 32, preview_frame().character_width())), reveal_details

        if slot != original_slot:
            self._action(window, ui.CLOSE_TAB)
            tabs.set_selected_page(original_tab)
            slot, page, stack = original_slot, original_page, original_stack
        pathbar_jump(base)
        yield 'the original Columns tab starts at the parent folder for the keyboard checks', lambda: (
            _selected(tabs) == slot and _loaded(slot, base.as_uri()) and chain_uris() == (base.as_uri(),)
            and position(views()[-1], 'c') is not None and focused(views()[-1]))
        parent_view = views()[-1]
        parent_view.get_model().select_item(position(parent_view, 'c'), True)
        yield 'drilling down shows the deepest folder in the dock with no file selected', lambda: (
            _loaded(slot, nested.as_uri()) and chain_uris() == (base.as_uri(), nested.as_uri())
            and not selection(views()[-1]) and revealed()
            and {'c', 'Folder – 3 items'} <= {
                label.get_label() for label in _descendants(preview_frame(), Gtk.Label) if label.get_mapped()}
            and not any(button.has_css_class('pill') for button in _descendants(preview_frame(), Gtk.Button)))
        deepest = views()[-1]
        deepest.grab_focus()

        keys = next(controller for controller in page.observe_controllers()
                    if isinstance(controller, Gtk.EventControllerKey))

        def press(key):
            if not keys.emit('key-pressed', key, 0, Gdk.ModifierType(0)):
                raise RuntimeError(f'Columns did not handle {Gdk.keyval_name(key)}')

        press(Gdk.KEY_Left)
        yield 'Left goes to the previous column', lambda: focused(views()[-2])
        press(Gdk.KEY_Right)
        yield 'Right enters the selected folder column', lambda: focused(deepest)
        press(Gdk.KEY_a)

        def text_visible():
            frame = preview_frame()
            if frame is not None and frame.is_visible():
                return any(_allocated(label) and label.has_css_class(columns.TEXT_CLASS)
                           and label.get_label() == PREVIEW_TEXT
                           and label.get_wrap() and not label.get_selectable()
                           and label.get_parent().has_css_class('andromeda-files-preview-page')
                           and _allocated(label.get_parent())
                           for label in _descendants(frame, Gtk.Label))
            return False

        yield 'type-to-select selects the file without opening search and updates the dock', lambda: (
            not slot.get_property(ui.SEARCH_VISIBLE) and selection(deepest) == [PREVIEW_NAME]
            and preview_frame() is not None and text_visible())

        def column_shots(fixture=None):
            yield f'the {fixture or "text"} preview stays at the root end', revealed, reveal_details
            yield from self._column_shots(window, fixture, ready_to_capture=revealed)

        yield 'the dock stays fixed at the root end', revealed, reveal_details
        preview = preview_frame()

        def dock_width_is(chars):
            return (preview.width_chars == self.settings.get(columns.PREVIEW_WIDTH_KEY) == chars
                    and preview.get_width() == ceil(chars * preview.character_width()))

        def resize_details():
            return (f'{reveal_details()} dock width={preview.get_width()} px / {preview.width_chars} chars '
                    f'(saved {self.settings.get(columns.PREVIEW_WIDTH_KEY)}, {preview.character_width():g} px/char), '
                    f'columns={[frame.width_chars for frame in _column_frames(page)]} '
                    f'(saved {self.settings.get(columns.WIDTH_KEY)})')

        yield 'the preview defaults to 32 characters and has no Preview title', lambda: (
            dock_width_is(32) and not any(
                label.get_label() == 'Preview' for label in _descendants(preview, Gtk.Label))), resize_details
        # Each drag starts at the allocated divider. A persisted width can precede the next layout.
        drag(preview, -5)
        yield 'the preview resize handle changes its width independently', lambda: (
            dock_width_is(37) and self.settings.get(columns.WIDTH_KEY) == 24), resize_details
        drag(preview, 5)
        yield 'the dock is back at 32 characters before Alt-drag', lambda: dock_width_is(32), resize_details
        with patch.object(Gtk.GestureDrag, 'get_current_event_state', return_value=Gdk.ModifierType.ALT_MASK):
            drag(preview, -8)
        yield 'Alt-drag on the dock changes only the dock width', lambda: (
            dock_width_is(40) and self.settings.get(columns.WIDTH_KEY) == 24
            and all(frame.width_chars == 24 for frame in _column_frames(page))), resize_details
        drag(preview, 8)
        yield 'the dock returns to its default width after Alt-drag', lambda: dock_width_is(32), resize_details

        def button_with_label(text):
            return next((button for button in _descendants(preview, Gtk.Button)
                         if isinstance(child := button.get_child(), Gtk.Label)
                         and child.get_label() == text and button.get_mapped()), None)

        def labels():
            return {label.get_label() for label in _descendants(preview, Gtk.Label) if label.get_mapped()}

        extra_labels = {'Kind', 'Size', 'Where', '35 bytes', str(nested)}
        yield 'the text page has a caption and collapsed Information rows', lambda: (
            {'Plain Text Document – 35 bytes', 'Information', 'Modified', 'Show More'} <= labels()
            and not extra_labels & labels())
        button_with_label('Show More').emit('clicked')
        yield 'Show More reveals Kind, exact Size, and Where', lambda: (
            extra_labels <= labels() and button_with_label('Show Less') is not None
            and any(label.get_label() == str(nested) and label.get_tooltip_text() == str(nested)
                    and label.get_selectable() for label in _descendants(preview, Gtk.Label)))
        button_with_label('Show Less').emit('clicked')
        yield 'Show Less hides the extra rows', lambda: (
            not extra_labels & labels() and button_with_label('Show More') is not None)

        opened = []
        activate_action = type(window).activate_action

        def capture_open(widget, name, parameter=None):
            if widget == window and name == 'view.open-with-default-application':
                stock_view = ui.find(stock, ui.FILES_VIEW)
                stock_model = stock_selection_model(stock_view)
                selected = stock_model.get_selection()
                opened.append(tuple(stock_item_uri(stock_model.get_item(selected.get_nth(i)))
                                    for i in range(selected.get_size())))
                return True
            return activate_action(widget, name, parameter)

        with (patch.object(type(window), 'activate_action', capture_open),
              patch.object(Gio.AppInfo, 'launch_default_for_uri_async') as launch):
            _press_column_shortcut(page, 'Return|KP_Enter|ISO_Enter')
            deepest.emit('activate', position(deepest, PREVIEW_NAME))
            open_button = next(button for button in _descendants(preview, Gtk.Button)
                               if button.has_css_class('pill') and button.get_mapped())
            open_button.emit('clicked')
            yield 'Enter, list activation and preview Open activate the stock selection', lambda: (
                opened == [((nested / PREVIEW_NAME).as_uri(),)] * 3 and not launch.called)

        yield from column_shots()

        hide = next(button for button in _descendants(preview, Gtk.Button)
                    if button.get_tooltip_text() == 'Hide Preview')
        yield 'the circular Hide Preview button overlays the vertical scroller', lambda: (
            isinstance(hide.get_parent(), Gtk.Overlay)
            and isinstance(hide.get_parent().get_child(), Gtk.ScrolledWindow)
            and hide.has_css_class('circular') and hide.has_css_class('flat'))
        if not hide.grab_focus():
            raise RuntimeError('The Hide Preview button could not take focus')
        hide.emit('clicked')

        def preview_hidden():
            return (not self.settings.get(columns.PREVIEW_KEY) and not preview.get_mapped() and focused(deepest)
                    and page.get_first_child().get_width() == page.get_width()
                    and not any(button.get_tooltip_text() == 'Show Preview'
                                for button in _descendants(page, Gtk.Button)))

        yield 'hiding Preview returns focus to the active column and the strip fills the space', preview_hidden
        self._action(toolbar_options, f'andromeda.{columns.PREVIEW_KEY}')
        yield 'Show Preview in View Options restores the selected text', lambda: (
            self.settings.get(columns.PREVIEW_KEY) and text_visible())
        saved_width = self.settings.get(columns.PREVIEW_WIDTH_KEY)
        # Closing needs the divider dragged below half the minimum width.
        drag(preview, saved_width - columns.MIN_WIDTH_CHARS // 2 + 1)
        yield 'dragging the dock past its close threshold hides it and preserves its width', lambda: (
            preview_hidden() and self.settings.get(columns.PREVIEW_WIDTH_KEY) == saved_width)
        self._action(toolbar_options, f'andromeda.{columns.PREVIEW_KEY}')
        yield 'Show Preview restores the dock at its saved width', lambda: (
            preview.width_chars == saved_width and revealed() and text_visible())

        model = deepest.get_model()
        pdf_fixture, corrupt_pdf = nested / 'Preview document.pdf', nested / 'Preview corrupt.pdf'
        pdf_sizes = ((360, 1440), (480, 960), (600, 420))
        import cairo

        try:
            with cairo.PDFSurface(str(pdf_fixture), *pdf_sizes[0]) as surface:
                context = cairo.Context(surface)
                for number, (width, height) in enumerate(pdf_sizes, 1):
                    surface.set_size(width, height)
                    context.move_to(36, 72)
                    context.show_text(f'Page {number}')
                    context.show_page()
            corrupt_pdf.write_bytes(b'%PDF-1.4\nCorrupt data.\n')
            yield 'the PDF fixtures appear in the deepest column', lambda: all(
                position(deepest, fixture.name) is not None for fixture in (pdf_fixture, corrupt_pdf))
            model.select_item(position(deepest, pdf_fixture.name), True)

            def pdf_pictures():
                return [picture for picture in _descendants(preview, Gtk.Picture)
                        if picture.get_parent().has_css_class(columns.PDF_PAGE_CLASS)]

            reader = preview.slot.preview

            def file_pdf_preview(fixture):
                return (preview_selected(deepest, fixture.name, nested, 2) and reader._pdf is None
                        and not pdf_pictures() and (hero := reader.hero.get_first_child()) is not None
                        and _allocated(hero) and (isinstance(hero, Gtk.Image)
                                                  or hero.has_css_class('andromeda-files-preview-thumbnail')))

            def physical_pdf_texture(picture):
                texture = picture.get_paintable()
                scale = window.get_surface().get_scale()
                return (isinstance(texture, Gdk.MemoryTexture)
                        and texture.get_width() == round(picture.get_width() * scale)
                        and texture.get_height() == round(picture.get_height() * scale))

            def pdf_ready():
                pictures = pdf_pictures()
                return (preview_selected(deepest, pdf_fixture.name, nested, 2)
                        and '3 pages' in labels() and len(pictures) == len(pdf_sizes)
                        and all(_allocated(picture) and picture.get_alternative_text() == f'Page {number} of 3'
                                and abs(picture.get_height() - picture.get_width() * height / width) <= 1
                                for number, (picture, (width, height)) in enumerate(zip(pictures, pdf_sizes), 1))
                        and physical_pdf_texture(pictures[0]) and pictures[2].get_paintable() is None)

            if columns._poppler() is None:
                yield 'a PDF uses the file preview without Poppler', lambda: file_pdf_preview(pdf_fixture)
            else:
                yield 'the PDF caption and three page sizes are correct and page 1 renders at physical size', pdf_ready
                adjustment = reader.scroll.get_vadjustment()
                adjustment.set_value(adjustment.get_upper() - adjustment.get_page_size())
                yield 'scrolling the PDF renders page 3', lambda: (
                    len(pictures := pdf_pictures()) == 3 and physical_pdf_texture(pictures[2]))

                model.select_item(position(deepest, PREVIEW_NAME), True)
                yield 'selecting text restores its preview and removes the PDF pages', lambda: (
                    text_visible() and not pdf_pictures())
                yield from self._settle(300)
                yield 'late PDF renders do not replace the text preview', lambda: text_visible() and not pdf_pictures()

            model.select_item(position(deepest, corrupt_pdf.name), True)
            yield 'a corrupt PDF falls back to the file preview', lambda: file_pdf_preview(corrupt_pdf)
        finally:
            pdf_fixture.unlink(missing_ok=True)
            corrupt_pdf.unlink(missing_ok=True)

        yield 'the image and folder fixtures are in the deepest column', lambda: (
            position(deepest, PREVIEW_IMAGE) is not None and position(deepest, PREVIEW_FOLDER) is not None)
        image_path = nested / PREVIEW_IMAGE
        cache_name = hashlib.md5(image_path.as_uri().encode(), usedforsecurity=False).hexdigest() + '.png'
        cache = Path(GLib.get_user_cache_dir(), 'thumbnails')
        # Stock Files may have cached the fixture while loading its own view for the slot.
        for size in ('large', 'x-large', 'xx-large'):
            (cache / size / cache_name).unlink(missing_ok=True)
        start = GLib.get_monotonic_time()
        model.select_item(position(deepest, PREVIEW_IMAGE), True)

        def image_ready():
            if GLib.get_monotonic_time() - start > 5 * GLib.USEC_PER_SEC:
                raise RuntimeError('The image thumbnail took more than five seconds')
            return (selection(deepest) == [PREVIEW_IMAGE] and any(
                _allocated(picture) and picture.get_paintable() is not None
                and picture.get_content_fit() == Gtk.ContentFit.CONTAIN and picture.get_can_shrink()
                for picture in _descendants(preview, Gtk.Picture)))

        yield 'the selected image gets a thumbnail Picture within five seconds', image_ready
        yield 'the image preview shows Dimensions and saves the generated thumbnail', lambda: (
            {'Dimensions', '64 × 48'} <= labels()
            and any((cache / size / cache_name).is_file() for size in ('x-large', 'xx-large')))
        yield from column_shots('image')

        folder_details = {'Kind', 'Where', str(nested)}
        self.settings.set(OPEN_FOLDERS_DOUBLE_CLICK_KEY, True)
        try:
            deepest.grab_focus()
            model.select_item(position(deepest, PREVIEW_FOLDER), True)
            yield 'the selected folder stays closed and its preview shows its icon and item count', lambda: (
                preview_selected(deepest, PREVIEW_FOLDER, nested, 2) and revealed()
                and any(_allocated(icon) and icon.get_pixel_size() == 128 and icon.get_gicon() is not None
                        for icon in _descendants(preview, Gtk.Image))
                and {'Folder – 1 item', 'Modified', 'Show More'} <= labels())
            yield from column_shots('folder')
            button_with_label('Show More').emit('clicked')
            yield 'Show More reveals Kind and Where for the folder', lambda: (
                folder_details <= labels() and 'Size' not in labels() and button_with_label('Show Less') is not None)
            button_with_label('Show Less').emit('clicked')
            yield 'Show Less hides the folder details', lambda: (
                not folder_details & labels() and button_with_label('Show More') is not None)
        finally:
            self.settings.set(OPEN_FOLDERS_DOUBLE_CLICK_KEY, False)

        model.unselect_all()
        pathbar_jump(nested)
        yield 'the pathbar leaves the image fixture ready to select again', lambda: (
            _loaded(slot, nested.as_uri()) and len(views()) == 2
            and views()[-1] == deepest and focused(deepest) and not selection(deepest)
            and revealed() and 'Folder – 3 items' in labels()), lambda: jump_details(nested)

        with patch.object(columns, '_thumbnail_allowed', return_value=False):
            start = GLib.get_monotonic_time()
            model.select_item(position(deepest, PREVIEW_IMAGE), True)
            yield 'reselecting the image allocates its cached thumbnail with generation off', image_ready
        model.select_item(position(deepest, PREVIEW_NAME), False)
        total = columns._preview_size(image_path.stat().st_size + (nested / PREVIEW_NAME).stat().st_size)

        def selection_preview():
            stack = next(_descendants(preview, Gtk.Fixed), None)
            return (stack is not None and _allocated(stack)
                    and len(icons := list(_descendants(stack, Gtk.Image))) == 2 and all(map(_allocated, icons))
                    and f'2 items – {total}' in labels() and 'Information' not in labels())

        yield 'a multi-selection shows a stack of icons and a total size caption', selection_preview
        yield from column_shots('multiple')
        model.select_item(position(deepest, PREVIEW_NAME), True)
        yield 'the text file is selected again for file operations', lambda: (
            selection(deepest) == [PREVIEW_NAME] and text_visible())

        yield from self._column_operation_steps(window, slot, page, nested, base / 'Another')

        self._action(slot, ui.FOCUS_SEARCH)
        yield 'folder search shows the stock box with its original focus setting', lambda: (
            slot.get_property(ui.SEARCH_VISIBLE) and _visible(slot) == stock
            and stock.get_mapped() and stock.get_can_focus() == original_focus and bool(switchers())
            and all(not group.get_toggle_by_name('columns').get_enabled() for _, group, _ in switchers()))
        slot.set_property(ui.SEARCH_VISIBLE, False)
        yield 'closing search returns to Columns and focuses its last column', lambda: (
            not slot.get_property(ui.SEARCH_VISIBLE) and _visible(slot) == page and len(views()) == 1
            and focused(views()[-1])), focus_details
        self._action(slot, ui.OPEN_LOCATION, GLib.Variant('s', COMPUTER_URI))
        yield 'Computer suspends Columns and restores the stock box focus setting', lambda: (
            self._computer_visible(slot) and stock.get_can_focus() == original_focus
            and self.settings.get(columns.ACTIVE_KEY))
        self._action(slot, ui.OPEN_LOCATION, GLib.Variant('s', nested.as_uri()))
        yield 'returning from Computer restores Columns and focuses its last column', lambda: (
            _loaded(slot, nested.as_uri()) and _visible(slot) == page and len(views()) == 1
            and focused(views()[-1]) and switched('columns')), focus_details

        pathbar_jump(base)
        yield 'the parent column loads before checking double-click navigation', lambda: (
            _loaded(slot, base.as_uri()) and chain_uris() == (base.as_uri(),)
            and position(views()[-1], 'c') is not None)
        parent_view = views()[-1]
        parent_view.get_model().select_item(position(parent_view, 'c'), True)
        yield 'the folder is open before enabling double-click mode', lambda: (
            _loaded(slot, nested.as_uri()) and chain_uris() == (base.as_uri(), nested.as_uri()))
        self.settings.set(OPEN_FOLDERS_DOUBLE_CLICK_KEY, True)
        yield 'enabling double-click mode keeps the folder already open', lambda: (
            _loaded(slot, nested.as_uri()) and len(_column_frames(page)) == 2
            and selection(parent_view) == ['c'] and position(parent_view, 'Another') is not None)

        for name, trigger in (('Another', 'Enter'), ('c', 'double-click')):
            parent_view.grab_focus()
            index = position(parent_view, name)
            parent_view.get_model().select_item(index, True)
            yield f'selecting {name} previews the folder without opening it', lambda: (
                preview_selected(parent_view, name, base, 1))
            if trigger == 'Enter':
                _press_column_shortcut(page, 'Return|KP_Enter|ISO_Enter')
            else:
                parent_view.emit('activate', index)
            yield f'{trigger} opens {name} in the next column', lambda: (
                _loaded(slot, (base / name).as_uri()) and len(_column_frames(page)) == 2
                and selection(parent_view) == [name] and revealed()
                and any(label.get_label() == name for label in _descendants(preview_frame(), Gtk.Label)))

        pathbar_jump(sibling)
        yield 'the pathbar roots the chain at its target with double-click mode on', lambda: (
            _loaded(slot, sibling.as_uri()) and _visible(slot) == page
            and chain_uris() == sibling_chain), lambda: jump_details(sibling)

        def card_activation(single_click):
            if not self._computer_visible(slot):
                return False
            flows = tuple(_descendants(_visible(slot), Gtk.FlowBox))
            return len(flows) == len(Group) + 2 and all(
                flow.get_activate_on_single_click() == single_click for flow in flows)

        self._action(slot, ui.OPEN_LOCATION, GLib.Variant('s', COMPUTER_URI))
        yield 'Computer shortcuts, pins and drive groups require double-click activation', lambda: card_activation(False)
        self.settings.set(OPEN_FOLDERS_DOUBLE_CLICK_KEY, False)
        yield 'Computer shortcuts, pins and drive groups restore single-click activation live', lambda: card_activation(True)

        scroller = page.get_first_child()
        adjustment = scroller.get_hadjustment()

        def scroll_limit():
            return adjustment.get_upper() - adjustment.get_page_size()

        def search_details():
            return (f'  chain_uris={chain_uris()!r} selection={tuple(selection(view) for view in views())!r} '
                    f'slot_uri={_uri(slot)!r} visible_child={stack.get_visible_child_name()!r} '
                    f'search_visible={slot.get_property(ui.SEARCH_VISIBLE)}\n'
                    f'  scroll={adjustment.get_value()} upper={adjustment.get_upper()} '
                    f'page_size={adjustment.get_page_size()}\n{focus_details()}')

        def search_column_ready(folder, name, chain):
            return (_loaded(slot, folder.as_uri()) and _visible(slot) == page and chain_uris() == chain
                    and len(views()) == len(chain) and views()[-1].get_mapped()
                    and position(views()[-1], name) is not None)

        search_root = base.parent
        search_chain = tuple(folder.as_uri() for folder in (search_root, base, nested))
        search_file_uri = (nested / PREVIEW_NAME).as_uri()
        self._action(slot, ui.OPEN_LOCATION, GLib.Variant('s', search_root.as_uri()))
        yield 'Columns opens the first folder of the search fixture', lambda: (
            search_column_ready(search_root, base.name, search_chain[:1])
            and _allocated(preview_frame()) and adjustment.get_page_size() > 0), search_details
        default_width = self.settings.get(columns.WIDTH_KEY)
        first, = _column_frames(page)
        # Three half-viewport columns overflow the strip, with room to reveal the active column.
        first.resize_column(int(adjustment.get_page_size() / (2 * first.character_width())))
        self.settings.set(columns.WIDTH_KEY, first.width_chars)
        for index, (folder, name) in enumerate(((base, nested.name), (nested, PREVIEW_NAME)), start=2):
            view = views()[-1]
            view.get_model().select_item(position(view, folder.name), True)
            yield f'Columns drills into {folder.name} for the search checks', lambda: (
                search_column_ready(folder, name, search_chain[:index])), search_details

        view = views()[-1]
        view.grab_focus()
        view.get_model().select_item(position(view, PREVIEW_NAME), True)
        yield 'the deepest Columns file is selected and previewed with horizontal scrolling', lambda: (
            preview_selected(view, PREVIEW_NAME, nested, 3) and text_visible() and focused(view)
            and adjustment.get_value() == scroll_limit() > 0), search_details
        saved_chain = chain_uris()
        saved_active = next(index for index, view in enumerate(views()) if focused(view))
        saved_offset = adjustment.get_value()

        def search_entry():
            editor = ui.find(window, ui.Selector('NautilusQueryEditor'))
            return next(_descendants(editor, Gtk.Text), None) if editor is not None else None

        def folder_search_open():
            entry = search_entry()
            return (slot.get_property(ui.SEARCH_VISIBLE) and _visible(slot) == stock and stock.get_mapped()
                    and not _column_frames(page) and _loaded(slot, nested.as_uri())
                    and entry is not None and entry.get_mapped() and not entry.get_text())

        def search_results():
            uri = _uri(slot)
            if (not slot.get_property(ui.SEARCH_VISIBLE) or _visible(slot) != stock or not stock.get_mapped()
                    or not (uri or '').startswith('x-nautilus-search://') or not _loaded(slot, uri)):
                return False
            model = stock_selection_model(ui.find(stock, ui.FILES_VIEW))
            return model is not None and any(stock_item_uri(item) == search_file_uri for item in model)

        def search_restored():
            offset = max(adjustment.get_lower(), min(saved_offset, scroll_limit()))
            return (not slot.get_property(ui.SEARCH_VISIBLE) and not slot.get_property('search-global')
                    and _visible(slot) == page and page.get_mapped() and chain_uris() == saved_chain
                    and len(views()) == len(saved_chain) and preview_selected(views()[-1], PREVIEW_NAME, nested, 3)
                    and text_visible() and adjustment.get_value() == offset and focused(views()[saved_active]))

        self._action(slot, ui.FOCUS_SEARCH)
        yield 'folder search opens the empty stock query editor', folder_search_open, search_details
        search_entry().set_text(PREVIEW_NAME)
        yield 'the matching file appears in stock folder search results', search_results, search_details
        slot.set_property(ui.SEARCH_VISIBLE, False)
        yield 'closing folder search with results restores the Columns state', search_restored, search_details

        self._action(slot, ui.FOCUS_SEARCH)
        yield 'folder search reopens with an empty query', folder_search_open, search_details
        slot.set_property(ui.SEARCH_VISIBLE, False)
        yield 'closing folder search without a query restores the Columns state', search_restored, search_details

        self._action(slot, ui.SEARCH_GLOBAL)
        yield 'Search Everywhere shows the stock search page from Columns', lambda: (
            slot.get_property('search-global') and slot.get_property(ui.SEARCH_VISIBLE)
            and ui.matches(_visible(slot), ui.STOCK_SEARCH) and _visible(slot).get_mapped()
            and not _column_frames(page)), search_details
        slot.set_property(ui.SEARCH_VISIBLE, False)
        yield 'closing Search Everywhere restores the Columns state', search_restored, search_details

        recent_uri = 'recent:///'

        def recent_open():
            return (_loaded(slot, recent_uri) and _visible(slot) == stock and stock.get_mapped()
                    and not _column_frames(page))

        self._action(slot, ui.OPEN_LOCATION, GLib.Variant('s', recent_uri))
        yield 'Recent suspends Columns and shows the stock view', recent_open, search_details
        self._action(slot, ui.BACK)
        yield 'Back from Recent restores the Columns state', search_restored, search_details
        self._action(slot, ui.FORWARD)
        yield 'Forward returns to the stock Recent view', recent_open, search_details
        self._action(slot, ui.BACK)
        yield 'Back from Recent restores the Columns state again', search_restored, search_details

        yield 'Downloads is available for the Columns history check', downloads_listed, search_details
        if not downloads_row.activate():
            raise RuntimeError(f'could not activate the Downloads sidebar row\n{search_details()}')
        yield 'the Downloads sidebar jump opens one column', lambda: (
            search_column_ready(downloads, 'fixture', (downloads_uri,))), search_details
        self._action(slot, ui.BACK)
        yield 'Back from Downloads restores the Columns state', search_restored, search_details
        self._action(slot, ui.FORWARD)
        yield 'Forward restores the single Downloads column', lambda: (
            search_column_ready(downloads, 'fixture', (downloads_uri,))), search_details
        self._action(slot, ui.BACK)
        yield 'Back from Downloads restores the Columns state again', search_restored, search_details

        def rename(path, new_name):
            # Rename as the Columns popover does. Files follows only its own renames: one made
            # outside it never reaches the slot unless another view lists the parent folder.
            uri = Gio.File.new_for_path(str(path)).get_uri()
            bus.call(self.app.get_application_id(), '/org/gnome/Nautilus/FileOperations2',
                     'org.gnome.Nautilus.FileOperations2', 'RenameURI',
                     GLib.Variant('(ssa{sv})', (uri, new_name, {})), None, Gio.DBusCallFlags.NONE, -1, None, None)
            return path.with_name(new_name)

        def renamed_state(middle, deepest, name):
            chain = tuple(folder.as_uri() for folder in (search_root, middle, deepest))
            offset = max(adjustment.get_lower(), min(saved_offset, scroll_limit()))
            lists = views()
            return (chain_uris() == chain and len(lists) == len(chain)
                    and selection(lists[0]) == [middle.name] and selection(lists[1]) == [deepest.name]
                    and preview_selected(lists[-1], name, deepest, len(chain)) and text_visible()
                    and focused(lists[saved_active]) and adjustment.get_value() == offset)

        widths = tuple(frame.width_chars for frame in _column_frames(page))
        first_view = views()[0]
        renamed_base = rename(base, f'{base.name}-renamed')
        renamed_nested = renamed_base / nested.name
        yield 'renaming the middle folder keeps the Columns state', lambda: (
            renamed_state(renamed_base, renamed_nested, PREVIEW_NAME) and views()[0] == first_view
            and tuple(frame.width_chars for frame in _column_frames(page)) == widths), search_details

        middle_view = views()[1]
        renamed_nested = rename(renamed_nested, f'{nested.name}-renamed')
        yield 'renaming the deepest folder keeps the Columns state', lambda: (
            renamed_state(renamed_base, renamed_nested, PREVIEW_NAME) and views()[:2] == (first_view, middle_view)
            and tuple(frame.width_chars for frame in _column_frames(page)) == widths), search_details

        renamed_file = rename(renamed_nested / PREVIEW_NAME, f'renamed {PREVIEW_NAME}')
        yield 'renaming the selected file keeps it selected and previewed', lambda: (
            renamed_state(renamed_base, renamed_nested, renamed_file.name)), search_details

        for _ in range(2):
            self._action(slot, ui.FORWARD)
            yield 'Forward from the renamed chain still opens Downloads', lambda: (
                search_column_ready(downloads, 'fixture', (downloads_uri,))), search_details
            self._action(slot, ui.BACK)
            yield 'Back from Downloads restores the renamed chain and file', lambda: (
                renamed_state(renamed_base, renamed_nested, renamed_file.name)), search_details

        rename(renamed_file, PREVIEW_NAME)
        yield 'restoring the file name keeps it selected', lambda: (
            renamed_state(renamed_base, renamed_nested, PREVIEW_NAME)), search_details
        renamed_nested = rename(renamed_nested, nested.name)
        yield 'restoring the deepest folder name keeps the three columns', lambda: (
            renamed_state(renamed_base, renamed_nested, PREVIEW_NAME)), search_details
        rename(renamed_base, base.name)
        yield 'restoring the middle folder name restores the original Columns state', lambda: (
            renamed_state(base, nested, PREVIEW_NAME) and search_restored()), search_details

        self._action(slot, ui.FOCUS_SEARCH)
        yield 'folder search opens before the Downloads sidebar jump', lambda: (
            folder_search_open() and downloads_listed()), search_details
        if not downloads_row.activate():
            raise RuntimeError(f'could not activate the Downloads sidebar row\n{search_details()}')
        yield 'opening Downloads from search starts exactly one Downloads column', lambda: (
            not slot.get_property(ui.SEARCH_VISIBLE)
            and search_column_ready(downloads, 'fixture', (downloads_uri,))), search_details
        self.settings.set(columns.WIDTH_KEY, default_width)

        self._action(slot, ui.OPEN_LOCATION, GLib.Variant('s', nested.as_uri()))
        yield 'returning to the fixture through its history entry restores the Columns chain', lambda: (
            _loaded(slot, nested.as_uri()) and _visible(slot) == page and chain_uris() == saved_chain
            and len(views()) == len(saved_chain) and focused(views()[saved_active])), focus_details

        def restored():
            return (_visible(slot) == stock and tuple(ui.children(stack)) == original_children
                    and stock.get_can_focus() == original_focus and grid())

        def enabled_again():
            if (again := _columns_page(slot)) is None:
                return False
            lists = tuple(_descendants(_columns_strip(again), Gtk.ListView))
            return _visible(slot) == again and len(lists) == 1 and focused(lists[-1]) and switched('columns')

        def stock_mode(name, mode):
            return (not self.settings.get(columns.ACTIVE_KEY) and _columns_page(slot) is None
                    and mode_is(mode) and _loaded(slot, nested.as_uri()) and switched(name))

        _press_view_shortcut(window, 3)
        yield 'Ctrl+3 leaves Columns and restores the previous Grid view and focus', lambda: (
            stock_mode('grid', ui.GRID_MODE) and restored() and focused(stock)), focus_details
        _press_view_shortcut(window, 3)
        yield 'Ctrl+3 enters Columns through the window capture controller', enabled_again, focus_details
        _press_view_shortcut(window, 1)
        yield 'Ctrl+1 leaves Columns for List', lambda: stock_mode('list', ui.LIST_MODE)
        _press_view_shortcut(window, 3)
        yield 'Ctrl+3 re-enters Columns and preserves the hidden List mode', lambda: (
            enabled_again() and mode_is(ui.LIST_MODE)), focus_details
        _press_view_shortcut(window, 2)
        yield 'Ctrl+2 leaves Columns for Grid', lambda: stock_mode('grid', ui.GRID_MODE)
        action_bar.set_active_name('columns')
        yield 'the action bar Columns toggle restores Columns and focuses the last column', enabled_again, focus_details

        page = _columns_page(slot)
        preview_uri = (nested / PREVIEW_NAME).as_uri()
        yield 'the text fixture is ready for the Starred check', lambda: (
            position(views()[-1], PREVIEW_NAME) is not None)
        views()[-1].get_model().select_item(position(views()[-1], PREVIEW_NAME), True)

        def stock_file_position():
            view = ui.find(stock, ui.FILES_VIEW)
            model = stock_selection_model(view)
            if model is None:
                return view, model, None
            index = next((i for i, item in enumerate(model) if stock_item_uri(item) == preview_uri), None)
            return view, model, index

        def file_is_mirrored():
            _, model, index = stock_file_position()
            return index is not None and model.is_selected(index)

        yield 'the preview fixture is selected in the hidden stock view', file_is_mirrored
        yield from self._settle(ms=500)
        self._action(stock_file_position()[0], 'view.star')
        self._action(slot, ui.OPEN_LOCATION, GLib.Variant('s', 'starred:///'))
        yield 'Starred shows the fixture in the stock view', lambda: (
            _loaded(slot, 'starred:///') and _visible(slot) == stock and stock_file_position()[2] is not None)
        star_view, model, index = stock_file_position()
        model.select_item(index, True)
        yield from self._settle(ms=500)
        self._action(star_view, 'view.open-item-location')
        yield 'Open Item Location from Starred starts one column and reveals the selected file', lambda: (
            _loaded(slot, nested.as_uri()) and _visible(slot) == page and chain_uris() == (nested.as_uri(),)
            and preview_selected(views()[-1], PREVIEW_NAME, nested, 1)), lambda: jump_details(nested)

        self.settings.set(columns.ENABLED_KEY, False)
        yield 'disabling Columns restores the exact holder children, stack, focus, menus, and shortcut', lambda: (
            restored() and focused(stock) and not any(_columns_menu_entries(window))
            and controls_restored() and not _view_controllers(window)
            and not window.activate_action(column_controls.ACTION, None)), focus_details

        self.settings.set(columns.ACTIVE_KEY, False)
        with patch.object(guard, 'check_column_switchers', side_effect=guard.GuardError('test missing GtkBox')):
            self.settings.set(columns.ENABLED_KEY, True)
            yield 'a failed switcher guard keeps the exact stock controls and both Columns menu items', lambda: (
                restored() and controls_restored() and _columns_menu_entries(window) == [('Columns',), ('Columns',)])
            self._action(window, column_controls.ACTION)
            yield 'the fallback Columns menu action still opens Columns', lambda: (
                _columns_page(slot) is not None and _visible(slot) == _columns_page(slot) and controls_restored())
            self.settings.set(columns.ENABLED_KEY, False)
            yield 'disabling the fallback removes only its menu items and shortcut', lambda: (
                restored() and controls_restored() and not any(_columns_menu_entries(window))
                and not _view_controllers(window))

        with patch.object(guard, 'check_column_stack', side_effect=guard.GuardError('test missing stock box')) as check:
            self.settings.set(columns.ENABLED_KEY, True)
            yield 'a failed column guard leaves the stock stack and view controls intact', lambda: (
                check.called and restored() and controls_restored() and not any(_columns_menu_entries(window)))
        self.settings.set(columns.ENABLED_KEY, False)

    def _column_shots(self, window, fixture=None, *, ready_to_capture):
        output = os.environ.get('ANDROMEDA_FILES_EMBED_SHOTS')
        if not output:
            return
        stem = 'files-columns' if fixture is None else f'files-columns-{fixture}'
        if self.text_scale == 1.5:
            stem += '-lt'
        elif self.text_scale != 1:
            stem += f'-text-{self.text_scale:g}'
        yield from self._storage_shots(window, output, stem, ready_to_capture=ready_to_capture)

    def _column_operation_steps(self, window, slot, page, source, destination):
        from files_menu_provider_fixture import ACTIVATION_FILE, CHILD_ITEM, SELECTION_ITEM, SUBMENU_ITEM

        def views():
            return tuple(_descendants(_columns_strip(page), Gtk.ListView))

        def press(trigger):
            _press_column_shortcut(page, trigger)

        def position(view, name):
            return next((i for i, info in enumerate(view.get_model()) if info.get_name() == name), None)

        def select(view, name):
            view.grab_focus()
            view.get_model().select_item(position(view, name), True)

        def navigate(path):
            self._action(slot, ui.OPEN_LOCATION, GLib.Variant('s', path.as_uri()))

        def loaded_with(path, name):
            return _loaded(slot, path.as_uri()) and position(views()[-1], name) is not None

        def mirrored():
            model = stock_selection_model(ui.find(slot.get_child().get_first_child(), ui.FILES_VIEW))
            if model is None:
                return False
            selected = model.get_selection()
            return (selected.get_size() == 1
                    and stock_item_uri(model.get_item(selected.get_minimum())) == (source / PREVIEW_NAME).as_uri())

        yield 'Columns mirrors the selected file into the hidden Files model', mirrored
        press('<Control>i')
        yield 'Columns Properties opens a stock dialog', lambda: window.get_visible_dialog() is not None
        window.get_visible_dialog().force_close()
        yield 'closing Properties returns to Columns', lambda: window.get_visible_dialog() is None
        views()[-1].grab_focus()

        def file_row(view, name):
            return next((label.get_parent() for label in _descendants(view, Gtk.Label)
                         if label.get_label() == name and label.get_mapped()), None)

        yield 'the source file row is available for its context menu', lambda: (
            file_row(views()[-1], PREVIEW_NAME) is not None)
        row = file_row(views()[-1], PREVIEW_NAME)

        def context_menu(widget):
            return next((child for child in ui.children(widget) if isinstance(child, Gtk.PopoverMenu)), None)

        def background_for(view):
            widget = view.get_parent()
            while widget is not None and _secondary_click(widget) is None:
                widget = widget.get_parent()
            if widget is None:
                raise RuntimeError('No secondary-click controller on the Columns background')
            return widget

        def menu_labels(widget):
            menu = context_menu(widget)
            return list(_menu_labels(menu.get_menu_model())) if menu is not None and menu.get_mapped() else []

        def menu_button(label):
            return _menu_button(context_menu(row), label)

        def selection_menu_ready():
            labels = menu_labels(row)
            popup = context_menu(row)
            return (labels.count('Copy path') == 1
                    and {SELECTION_ITEM, SUBMENU_ITEM, CHILD_ITEM, 'Send to Nearby Device…',
                         'Properties'}.issubset(labels)
                    and COLUMNS_BACKGROUND_ITEM not in labels
                    and labels.index(SELECTION_ITEM) < labels.index('Copy path') < labels.index('Properties')
                    and _menu_button(popup, 'Move to…') is not None
                    and all(_menu_button(popup, label) is None
                            for label in ('Extract Here', 'Extract to…', 'Set as Background')))

        activation = Path(os.environ['XDG_RUNTIME_DIR'], ACTIVATION_FILE)
        selection_uri = (source / PREVIEW_NAME).as_uri()

        def activated(action):
            return activation.is_file() and activation.read_text(encoding='utf-8').splitlines() == [
                '1', action, selection_uri]

        click = _secondary_click(row)
        click.emit('pressed', 1, 10., 10.)
        yield 'Columns shows Quick Share and the fixture extension before Properties', lambda: (
            selection_menu_ready() and menu_button(SELECTION_ITEM) is not None)
        menu_button(SELECTION_ITEM).emit('clicked')
        yield 'the selection item activates on the existing Files provider and closes the menu', lambda: (
            activated('selection') and context_menu(row) is None)

        click.emit('pressed', 1, 10., 10.)
        yield 'reopening the Columns menu rebuilds the selection extension submenu', lambda: (
            selection_menu_ready() and menu_button(SUBMENU_ITEM) is not None)
        menu_button(SUBMENU_ITEM).emit('clicked')
        yield 'the extension submenu shows its child action', lambda: menu_button(CHILD_ITEM) is not None
        menu_button(CHILD_ITEM).emit('clicked')
        yield 'the submenu child activates on the existing Files provider and closes the menu', lambda: (
            activated('submenu') and context_menu(row) is None)

        view = views()[-1]
        background = background_for(view)
        _secondary_click(background).emit('pressed', 1, 10., 10.)
        yield 'the Columns background menu still shows the background item', lambda: (
            COLUMNS_BACKGROUND_ITEM in (labels := menu_labels(background))
            and not {SELECTION_ITEM, SUBMENU_ITEM, 'Send to Nearby Device…'} & set(labels))
        context_menu(background).popdown()
        yield 'the Columns background menu closes', lambda: context_menu(background) is None
        select(view, PREVIEW_NAME)

        press('<Control>c')
        parent = views()[-2]
        yield 'the paste destination is available in the parent column', lambda: (
            position(parent, destination.name) is not None)
        select(parent, destination.name)
        yield 'the new destination column can take focus for Paste', lambda: (
            views()[-1] != view and views()[-1].get_mapped())
        views()[-1].grab_focus()
        press('<Control>v')
        copied = destination / PREVIEW_NAME
        yield 'Columns Copy and stock Paste copy into the focused destination', lambda: (
            _loaded(slot, destination.as_uri()) and copied.is_file()
            and copied.read_text() == PREVIEW_TEXT and (source / PREVIEW_NAME).is_file())

        cut_name = 'Columns cut fixture.txt'
        cut_source, cut_destination = source / cut_name, destination / cut_name
        cut_source.write_text('Columns cut fixture.\n')
        navigate(source)

        def row_icon(name):
            row = file_row(views()[-1], name)
            return row.get_first_child() if row is not None else None

        def cut_icons():
            return [image for view in views() for image in _descendants(view, Gtk.Image)
                    if image.get_mapped() and image.get_icon_name() == 'cut-symbolic']

        yield 'the cut fixture loads with a file icon in Columns', lambda: (
            loaded_with(source, cut_name) and (image := row_icon(cut_name)) is not None
            and image.get_gicon() is not None
            and (other := row_icon(PREVIEW_NAME)) is not None and other.get_gicon() is not None)
        original_icon = row_icon(cut_name).get_gicon()
        other_icon = row_icon(PREVIEW_NAME).get_gicon()
        clipboard = window.get_clipboard()
        select(views()[-1], cut_name)

        def selected_has_scissors():
            return (cut_icons() == [row_icon(cut_name)] and (image := row_icon(PREVIEW_NAME)) is not None
                    and (icon := image.get_gicon()) is not None and icon.equal(other_icon))

        def native_cut_available():
            content = clipboard.get_content()
            return (content is not None
                    and content.ref_formats().contain_gtype(GObject.type_from_name('NautilusClipboard')))

        press('<Control>x')
        yield 'Columns Cut offers the stock clipboard type and shows scissors only on the cut row', lambda: (
            native_cut_available() and selected_has_scissors())
        press('<Control>c')
        yield 'Columns Copy restores the cut row’s original icon', lambda: (
            not cut_icons() and (image := row_icon(cut_name)) is not None
            and (icon := image.get_gicon()) is not None and icon.equal(original_icon))

        payload = clipboard_payload([Gio.File.new_for_path(str(cut_source))], cut=True)
        clipboard.set_content(Gdk.ContentProvider.new_for_bytes(_CLIPBOARD_MIME, payload))
        yield 'a cut MIME payload set directly on the clipboard also shows scissors', selected_has_scissors

        # In-process Paste needs the native NautilusClipboard type to perform a move.
        press('<Control>x')
        yield 'the cut is ready for stock Paste', native_cut_available
        navigate(destination)
        yield 'the cut destination loads in Files', lambda: _loaded(slot, destination.as_uri())
        views()[-1].grab_focus()
        press('<Control>v')
        yield 'stock Paste moves the file and the destination row has its file icon', lambda: (
            cut_destination.is_file() and not cut_source.exists()
            and not cut_icons() and (image := row_icon(cut_name)) is not None
            and (icon := image.get_gicon()) is not None and icon.equal(original_icon))

        select(views()[-1], cut_name)
        press('Delete|KP_Delete')
        yield 'Columns Delete moves the fixture to Trash', lambda: not cut_destination.exists()
        yield from self._settle(ms=500)
        self._action(window, 'win.undo')
        yield 'stock Undo restores the file trashed in Columns', lambda: loaded_with(destination, cut_name)

        select(views()[-1], cut_name)
        press('F2')

        def rename_entry():
            return next((entry for popup in _descendants(views()[-1], Gtk.Popover) if popup.get_mapped()
                         for entry in _descendants(popup, Gtk.Entry)), None)

        yield 'Columns Rename opens an editable popover on the row', lambda: (
            (entry := rename_entry()) is not None and entry.get_text() == cut_name and entry.get_editable())
        renamed_name = 'Columns renamed fixture.txt'
        entry = rename_entry()
        entry.set_text(renamed_name)
        entry.emit('activate')
        yield 'Columns Rename renames the fixture', lambda: (
            (destination / renamed_name).is_file() and not cut_destination.exists())

        navigate(source)
        yield 'Columns returns to the original preview fixture', lambda: loaded_with(source, PREVIEW_NAME)

        with TemporaryDirectory(prefix='Columns paste fixture ', dir=source.parent) as tree:
            first_path = Path(tree)
            middle_path = first_path / 'Middle'
            deepest_path = middle_path / 'Deepest'
            deepest_path.mkdir(parents=True)
            marker = first_path / 'Columns paste destination.txt'
            move = deepest_path / 'Columns move to first.txt'
            copy = deepest_path / 'Columns copy to middle.txt'
            moved = first_path / move.name
            copy_in_middle = middle_path / copy.name
            stock_copy = deepest_path / marker.name
            for fixture in (marker, move, copy):
                fixture.write_text(f'{fixture.name}\n', encoding='utf-8')
            try:
                navigate(first_path)
                yield 'the first paste test column loads', lambda: (
                    len(views()) == 1 and loaded_with(first_path, middle_path.name)
                    and position(views()[0], marker.name) is not None)
                select(views()[0], middle_path.name)
                yield 'the middle paste test column loads', lambda: (
                    len(views()) == 2 and loaded_with(middle_path, deepest_path.name))
                select(views()[1], deepest_path.name)
                yield 'the deepest paste test column loads', lambda: (
                    len(views()) == 3 and loaded_with(deepest_path, move.name)
                    and position(views()[-1], copy.name) is not None)
                chain = views()
                first, middle, deepest = chain
                select(deepest, move.name)
                press('<Control>x')
                yield 'the deepest column shows scissors on the file to move', lambda: (
                    (image := row_icon(move.name)) is not None and image.get_icon_name() == 'cut-symbolic')
                select(first, marker.name)
                yield from self._settle(ms=500)
                yield 'selecting a file in the first column keeps the deepest folder open', lambda: (
                    views() == chain and _loaded(slot, deepest_path.as_uri()) and (focus := window.get_focus()) is not None
                    and (focus == first or focus.is_ancestor(first)))
                adjustment = page.get_first_child().get_hadjustment()
                offset = adjustment.get_value()
                press('<Control>v')
                yield 'Ctrl+V moves the file to the first column with the chain and scroll intact', lambda: (
                    views() == chain and _loaded(slot, deepest_path.as_uri()) and adjustment.get_value() == offset
                    and moved.is_file() and not move.exists() and position(first, moved.name) is not None
                    and position(deepest, move.name) is None and not cut_icons()
                    and not clipboard.get_formats().contain_mime_type(_CLIPBOARD_MIME)
                    and first.get_model().is_selected(position(first, marker.name)))

                select(deepest, copy.name)
                press('<Control>c')
                background = background_for(middle)
                _secondary_click(background).emit('pressed', 1, 10., 10.)
                yield 'the middle column background menu offers Paste', lambda: (
                    (button := _menu_button(context_menu(background), 'Paste')) is not None and button.get_sensitive())
                _menu_button(context_menu(background), 'Paste').emit('clicked')
                yield 'background Paste copies into the middle column without selecting the copy', lambda: (
                    views() == chain and _loaded(slot, deepest_path.as_uri()) and copy.is_file() and copy_in_middle.is_file()
                    and position(middle, copy.name) is not None and middle.get_model().get_selection().is_empty())

                select(first, marker.name)
                press('<Control>c')
                deepest.grab_focus()
                with patch.object(columns.FileOperations, 'paste') as column_paste:
                    press('<Control>v')
                    yield 'Paste in the deepest column uses the stock Files action', lambda: (
                        views() == chain and stock_copy.is_file() and position(deepest, marker.name) is not None
                        and not column_paste.called)

                first.grab_focus()
                press('<Control><Shift>n')

                def new_folder_entry():
                    return next((entry for popup in _descendants(page, Gtk.Popover)
                                 if popup.get_mapped() and first.is_ancestor(popup.get_parent())
                                 for entry in _descendants(popup, Gtk.Entry)), None)

                yield 'New Folder opens its name popover in the first column', lambda: (
                    (entry := new_folder_entry()) is not None and entry.get_text() == 'Untitled Folder')
                created_name = 'Columns created folder'
                entry = new_folder_entry()
                entry.set_text(created_name)
                entry.emit('activate')
                yield 'New Folder creates and selects the folder in the first column without navigating', lambda: (
                    views() == chain and _loaded(slot, deepest_path.as_uri()) and (first_path / created_name).is_dir()
                    and (position_in_first := position(first, created_name)) is not None
                    and first.get_model().is_selected(position_in_first))
            finally:
                clipboard.set_content(None)
            navigate(source)
            yield 'Columns restores the original preview fixture after the paste checks', lambda: (
                len(views()) == 1 and loaded_with(source, PREVIEW_NAME))

        zip_type = 'application/zip'
        old_handler = Gio.AppInfo.get_default_for_type(zip_type, False)
        files_handler = GioUnix.DesktopAppInfo.new('org.gnome.Nautilus.desktop')
        external_handler = Gio.AppInfo.create_from_commandline(
            '/usr/bin/false', 'Columns archive handler fixture', Gio.AppInfoCreateFlags.NONE)
        toplevel_log = Path(os.environ['XDG_RUNTIME_DIR'], 'toplevels')

        def toplevels():
            return toplevel_log.read_text(encoding='utf-8').splitlines()

        with TemporaryDirectory(prefix='Columns archive fixture ', dir=source.parent) as tree:
            root = Path(tree)
            child = root / 'Child folder'
            grandchild = child / 'Grandchild folder'
            grandchild.mkdir(parents=True)
            middle_file = child / 'Middle properties.txt'
            middle_file.write_text('Middle column Properties.\n')
            deepest_file = grandchild / 'Deepest file.txt'
            deepest_file.write_text('Deepest column stays open.\n')
            one = root / 'Single file.zip'
            many = root / 'Several files.zip'
            extract = root / 'Extract from menu.zip'
            # Files extracts a lone entry next to the archive only when it carries the archive's name;
            # any other archive gets a folder named after it (gnome-autoar).
            fixtures = {one: ('Single file.txt',), many: ('second.txt', 'third.txt'),
                        extract: ('Extract from menu.txt',)}
            for archive, entries in fixtures.items():
                with ZipFile(archive, 'w') as zip_file:
                    for entry in entries:
                        zip_file.writestr(entry, entry + '\n')
            try:
                files_handler.set_as_default_for_type(zip_type)
                navigate(root)
                yield 'the archive fixture and Files Wayland toplevel are ready', lambda: (
                    _loaded(slot, root.as_uri()) and len(views()) == 1 and bool(toplevels())
                    and all(position(views()[0], archive.name) is not None for archive in fixtures))
                view = views()[0]
                existing_windows = toplevels()
                for archive, output in ((one, root), (many, root / many.stem)):
                    select(view, archive.name)
                    # GtkListView emits activate on a double-click.
                    view.emit('activate', position(view, archive.name))
                    check_after = GLib.get_monotonic_time() + 350_000
                    yield f'double-clicking {archive.name} extracts it without opening another window', lambda: (
                        GLib.get_monotonic_time() >= check_after and toplevels() == existing_windows
                        and all((file := output / entry).is_file() and file.read_text(encoding='utf-8') == entry + '\n'
                                for entry in fixtures[archive])), lambda: f'  Wayland toplevel requests: {toplevels()}'

                # Files hides Extract Here when Open already extracts the archive.
                external_handler.set_as_default_for_type(zip_type)
                select(view, child.name)
                yield 'the stock view loads the child before opening the archive menu in its parent', lambda: (
                    _loaded(slot, child.as_uri()) and len(views()) == 2 and file_row(view, extract.name) is not None)
                archive_row = file_row(view, extract.name)
                _secondary_click(archive_row).emit('pressed', 1, 10., 10.)
                settle = GLib.get_monotonic_time() + 400_000
                yield 'the parent column offers Extract Here without moving the stock view', lambda: (
                    GLib.get_monotonic_time() >= settle and _loaded(slot, child.as_uri()) and len(views()) == 2
                    and all(_menu_button(context_menu(archive_row), label) is not None
                            for label in ('Extract Here', 'Extract to…', 'Move to…', 'Copy to…', 'Compress…'))
                    and all(_menu_button(context_menu(archive_row), label) is None
                            for label in ('Star', 'Unstar', 'Set as Background')))
                _menu_button(context_menu(archive_row), 'Extract Here').emit('clicked')
                yield 'Extract Here takes the stock view to the archive and keeps the child column', lambda: (
                    (root / 'Extract from menu.txt').is_file() and toplevels() == existing_windows
                    and not (child / 'Extract from menu.txt').exists() and context_menu(archive_row) is None
                    and _loaded(slot, root.as_uri()) and len(views()) == 2
                    and views()[1].get_mapped())

                self._action(slot, ui.BACK)
                yield 'Back after the action returns to the child folder with both columns', lambda: (
                    _loaded(slot, child.as_uri()) and len(views()) == 2)
                archive_row = file_row(view, extract.name)
                _secondary_click(archive_row).emit('pressed', 1, 10., 10.)
                yield 'the parent column menu offers Properties without moving the stock view', lambda: (
                    _menu_button(context_menu(archive_row), 'Properties') is not None
                    and _loaded(slot, child.as_uri()) and len(views()) == 2)
                _menu_button(context_menu(archive_row), 'Properties').emit('clicked')
                yield 'Properties for the parent column file shows the stock dialog and keeps both columns', lambda: (
                    window.get_visible_dialog() is not None and _loaded(slot, root.as_uri())
                    and len(views()) == 2), lambda: (
                    f'  dialog: {window.get_visible_dialog()}, slot: {slot.get_property(ui.LOCATION).get_uri()}, '
                    f'columns: {len(views())}')
                window.get_visible_dialog().force_close()
                yield 'closing the file Properties returns to Columns', lambda: window.get_visible_dialog() is None

                # A folder shown as the next column is the slot folder: its row menu must not leave it.
                select(view, child.name)
                yield 'the stock view returns to the child folder', lambda: (
                    _loaded(slot, child.as_uri()) and len(views()) == 2 and file_row(view, child.name) is not None)
                child_row = file_row(view, child.name)
                _secondary_click(child_row).emit('pressed', 1, 10., 10.)
                settle = GLib.get_monotonic_time() + 400_000
                yield 'the open folder offers Compress… without moving the stock view', lambda: (
                    GLib.get_monotonic_time() >= settle and _loaded(slot, child.as_uri()) and len(views()) == 2
                    and _menu_button(context_menu(child_row), 'Compress…') is not None
                    and _menu_button(context_menu(child_row), 'Properties') is not None
                    and _menu_button(context_menu(child_row), 'Extract Here') is None)
                _menu_button(context_menu(child_row), 'Properties').emit('clicked')
                yield 'Properties for the open folder shows the stock dialog without navigating', lambda: (
                    window.get_visible_dialog() is not None and _loaded(slot, child.as_uri()) and len(views()) == 2)
                window.get_visible_dialog().force_close()
                yield 'closing the folder Properties returns to Columns', lambda: window.get_visible_dialog() is None
                _secondary_click(child_row).emit('pressed', 1, 10., 10.)
                yield 'the open folder menu is ready for Compress…', lambda: (
                    _menu_button(context_menu(child_row), 'Compress…') is not None)
                _menu_button(context_menu(child_row), 'Compress…').emit('clicked')
                yield 'Compress… opens the stock dialog for the folder in its parent, keeping its column', lambda: (
                    window.get_visible_dialog() is not None and _loaded(slot, root.as_uri())
                    and len(views()) == 2)
                window.get_visible_dialog().force_close()
                yield 'closing Compress… returns to Columns', lambda: window.get_visible_dialog() is None

                yield 'the archive row is ready for the Move to menu', lambda: file_row(view, extract.name) is not None
                archive_row = file_row(view, extract.name)
                _secondary_click(archive_row).emit('pressed', 1, 10., 10.)
                yield 'the selected archive offers Move to…', lambda: (
                    _menu_button(context_menu(archive_row), 'Move to…') is not None)
                _menu_button(context_menu(archive_row), 'Move to…').emit('clicked')

                def move_chooser():
                    return next((dialog for dialog in Gtk.Window.get_toplevels()
                                 if dialog.get_mapped() and dialog.get_title() == 'Select Move Destination'), None)

                yield 'Move to… opens the stock destination folder chooser', lambda: move_chooser() is not None
                # Files 51.1 logs gtk_box_remove CRITICALs from its own path bar if its chooser
                # closes while that is still loading its first location (nautilus-pathbar.c:544).
                settle = GLib.get_monotonic_time() + 1_000_000
                yield 'the stock folder chooser finishes loading', lambda: GLib.get_monotonic_time() >= settle
                move_chooser().close()
                yield 'dismissing the folder chooser leaves the archive in place', lambda: (
                    move_chooser() is None and extract.is_file())

                select(view, child.name)
                yield 'the middle folder is ready to open its child', lambda: (
                    _loaded(slot, child.as_uri()) and len(views()) == 2
                    and position(views()[1], grandchild.name) is not None)
                middle = views()[1]
                select(middle, grandchild.name)
                yield 'three columns are open before the Properties actions', lambda: (
                    len(views()) == 3 and loaded_with(grandchild, deepest_file.name))
                chain = views()
                prior_folder = grandchild

                def dialog_labels():
                    dialog = window.get_visible_dialog()
                    if dialog is None or (content := dialog.get_child()) is None:
                        return []
                    return [label.get_text() for label in _descendants(content, Gtk.Label) if label.get_mapped()]

                def properties_details():
                    state = page.get_last_child().slot
                    actions = state.actions
                    uris = []
                    if (model := actions.selection_model) is not None:
                        selected = model.get_selection()
                        uris = [stock_item_uri(model.get_item(selected.get_nth(i))) for i in range(selected.get_size())]
                    return (f'  dialog labels={dialog_labels()} slot={_uri(slot)!r} '
                            f'loading={slot.get_property("loading")} allow_stop={slot.get_property(ui.ALLOW_STOP)} '
                            f'columns={[item.directory.get_uri() for item in state.columns]} '
                            f'active={state.active.directory.get_uri() if state.active else None} '
                            f'focus={window.get_focus()} stock_selection={uris} '
                            f'pending_action={actions.deferred.name if actions.deferred else None}')

                for column, path in ((middle, middle_file), (view, extract)):
                    yield f'the {path.name} row is ready for Properties', lambda: file_row(column, path.name) is not None
                    row = file_row(column, path.name)
                    _secondary_click(row).emit('pressed', 1, 10., 10.)
                    yield f'the {path.name} menu offers Properties', lambda: (
                        (button := _menu_button(context_menu(row), 'Properties')) is not None
                        and button.get_sensitive() and _loaded(slot, prior_folder.as_uri())
                        and views() == chain), properties_details
                    _menu_button(context_menu(row), 'Properties').emit('clicked')
                    yield f'Properties for {path.name} opens with all three columns', lambda: (
                        path.name in dialog_labels() and _loaded(slot, path.parent.as_uri())
                        and _visible(slot) == page and views() == chain
                        and all(item.get_mapped() for item in chain)), properties_details
                    window.get_visible_dialog().force_close()
                    yield f'closing Properties for {path.name} returns to Columns', lambda: (
                        window.get_visible_dialog() is None and _focused_within(window, column)), properties_details
                    prior_folder = path.parent
                yield from self._settle()
                self._action(slot, ui.BACK)
                yield 'Back after Properties in two ancestors restores all three columns', lambda: (
                    _loaded(slot, child.as_uri()) and len(views()) == 3
                    and all(position(column, path.name) is not None
                            for column, path in zip(views(), (extract, middle_file, deepest_file))))
            finally:
                if old_handler is None:
                    Gio.AppInfo.reset_type_associations(zip_type)
                else:
                    old_handler.set_as_default_for_type(zip_type)
            navigate(source)
            yield 'Columns restores the preview fixture after the archive checks', lambda: (
                len(views()) == 1 and loaded_with(source, PREVIEW_NAME))

    def _about_steps(self, window, page):
        header = page._device_header
        yield 'Computer starts with a device header and a title', lambda: (
            _allocated(header) and header.get_parent().get_first_child() == header
            and header.get_focusable() and bool(page._device_title.get_label().strip()))

        missing = False
        kernel = '7.3.4-300.fc45.x86_64'
        load_text = about._load_text
        release = ' '.join(filter(None, (GLib.get_os_info('NAME') or 'System', GLib.get_os_info('VERSION_ID'))))
        metadata = json.loads((about.EXTENSION_DIR / 'metadata.json').read_text())
        version = str(metadata.get('version-name') or metadata['version'])
        storage_total = 509_300_000_000
        expected = {
            'Model': 'Dell XPS 13 DX13260',
            'Processor': 'Intel® Core™ 5 320 × 6',
            'Memory': '16 GB',
            'Graphics': 'Intel Graphics (Wildcat Lake)',
            'Display': '13.4-inch · 2560 × 1600',
            'Storage': f'{GLib.format_size(storage_total)} · Btrfs · Encrypted',
            'Disk': 'EG6 KIOXIA 512GB',
            'Firmware': '1.6.0 (July 2026)',
            'Operating System': release,
            'GNOME': '51.1',
            'Kernel': kernel,
            'Windowing': 'Wayland',
            'Andromeda': version,
        }

        def deliver(cancel, callback, *values):
            def ready():
                if not cancel.is_cancelled():
                    callback(*values)
                return GLib.SOURCE_REMOVE

            GLib.idle_add(ready)

        def read_proxy(_bus_type, name, _path, cancel, callback):
            properties = {}
            if name == about.HOSTNAME_BUS:
                properties = {key: GLib.Variant('s', value) for key, value in LAPTOP_PROPERTIES.items()}
                if missing:
                    properties.pop('PrettyHostname')
                else:
                    properties.update(FirmwareVersion=GLib.Variant('s', '1.6.0'),
                                      FirmwareDate=GLib.Variant('t', 1784160000000000),
                                      KernelRelease=GLib.Variant('s', kernel))
            elif name == about.SWITCHEROO_BUS and not missing:
                properties['GPUs'] = GLib.Variant('aa{sv}', [
                    {'Name': GLib.Variant('s', 'Intel Corporation Wildcat Lake [Intel Graphics]'),
                     'Default': GLib.Variant('b', True)},
                ])
            elif name == about.SHELL_BUS and not missing:
                properties['ShellVersion'] = GLib.Variant('s', '51.1')
            deliver(cancel, callback, SimpleNamespace(get_cached_property=properties.get) if properties else None)

        def read_text(path, cancel, callback):
            fixtures = {'/proc/cpuinfo': 'model name\t: Intel(R) Core(TM) 5 320\n',
                        '/proc/meminfo': 'MemTotal:   15922024 kB\n'}
            if path in fixtures:
                deliver(cancel, callback, '' if missing else fixtures[path])
            else:
                load_text(path, cancel, callback)

        def read_display(_parent, cancel, callback):
            deliver(cancel, callback, '' if missing else expected['Display'])

        def values(dialog):
            return {name.get_label(): value.get_label() for name, value in _about_rows(dialog)
                    if name.get_visible() and value.get_visible()}

        def button(dialog, label):
            return next(item for item in _descendants(dialog, Gtk.Button) if item.get_label() == label)

        output = os.environ.get('ANDROMEDA_FILES_EMBED_SHOTS')
        maximize = output and not window.is_maximized()
        if maximize:
            window.maximize()
            yield 'Files is maximized for the About This Computer screenshots', window.is_maximized

        root = Drive('file:///', release, path='/', fs_type='btrfs', encrypted=True,
                     disk_model=disk_line('EG6 KIOXIA 512GB', 'KIOXIA'))
        with (patch.object(page, '_launch_desktop_app', return_value=True) as launch,
              patch.object(page, '_root_drive', side_effect=lambda: replace(root, disk_model='') if missing else root),
              patch.object(about, '_read_proxy', read_proxy),
              patch.object(about, '_load_text', read_text),
              patch.object(about, '_read_display', read_display),
              patch.object(about, '_read_filesystem',
                           lambda cancel, callback: deliver(cancel, callback, storage_total, 'btrfs')),
              patch.object(about, '_read_drm_graphics', lambda cancel, callback: deliver(cancel, callback, '')),
              patch.object(about, 'os', SimpleNamespace(cpu_count=lambda: 6, uname=os.uname))):
            header.emit('clicked')
            yield 'activating the device header opens About This Computer over Files', lambda: (
                isinstance(dialog := window.get_visible_dialog(), about.AboutDialog)
                and dialog.get_title() == 'About This Computer' and _allocated(dialog))
            dialog = window.get_visible_dialog()
            yield 'About fills in the hardware and software rows with the laptop details', lambda: (
                dialog._device_title.get_label() == LAPTOP_HOSTNAME
                and _file_icon_is(dialog._device_icon, 'andromeda-laptop.svg')
                and tuple(values(dialog).items()) == tuple(expected.items()))
            launch.assert_not_called()

            if output:
                stem = 'files-about-computer'
                if self.text_scale == 1.5:
                    stem += '-lt'
                elif self.text_scale != 1:
                    stem += f'-text-{self.text_scale:g}'
                yield from self._storage_shots(dialog, output, stem)

            copied = []
            clipboard = window.get_display().get_clipboard()
            button(dialog, 'Copy Details').emit('clicked')
            clipboard.read_text_async(None, lambda source, result: copied.append(source.read_text_finish(result)))
            summary = '\n'.join([LAPTOP_HOSTNAME, *(f'{label}: {value}' for label, value in expected.items())])
            yield 'Copy Details writes the displayed rows to the clipboard and shows Copied', lambda: (
                copied == [summary] and any(label.get_label() == 'Copied' and label.get_mapped()
                                            for label in _descendants(dialog, Gtk.Label)))

            button(dialog, 'More Info…').emit('clicked')
            yield 'More Info opens the About desktop app and closes the dialog', lambda: (
                window.get_visible_dialog() is None and dialog._cancellable.is_cancelled())
            launch.assert_called_once_with('gnome-about-panel.desktop')

            missing = True
            if not header.activate():
                raise RuntimeError('could not activate the device header')
            yield 'keyboard activation also opens About This Computer', lambda: (
                isinstance(window.get_visible_dialog(), about.AboutDialog))
            dialog = window.get_visible_dialog()
            unavailable = {'Model', 'Processor', 'Memory', 'Graphics', 'Display', 'Disk', 'Firmware', 'GNOME'}
            remaining = {label: value for label, value in expected.items() if label not in unavailable}
            remaining['Kernel'] = os.uname().release
            yield 'About hides missing rows and uses the model as the title without a hostname', lambda: (
                dialog._device_title.get_label() == 'Dell XPS 13 DX13260' and values(dialog) == remaining)
            dialog.close()
            yield 'closing About cancels its reads and returns to Computer', lambda: (
                window.get_visible_dialog() is None and dialog._cancellable.is_cancelled())

        if maximize:
            window.unmaximize()
            yield 'Files restores its window size after the About screenshots', lambda: not window.is_maximized()

    def _computer_shortcut_steps(self, window, slot, apps_file):
        page = _visible(slot)
        header = page._device_header

        def tile(title):
            return next(row for row in page._shortcuts if any(
                label.get_label() == title for label in _descendants(row, Gtk.Label)))

        def visible_page():
            dialog = window.get_visible_dialog()
            return dialog.get_child().get_visible_page() if isinstance(dialog, StorageDialog) else None

        def breakdown_visible():
            visible = visible_page()
            return visible is not None and _allocated(visible) and bool(_preference_rows(visible, 'Storage'))

        apps, storage = tile('Apps'), tile('Storage')
        yield 'Apps and Storage tiles are visible under the device header', lambda: (
            header.get_next_sibling() == page._shortcuts
            and all(_allocated(row) and row.get_focusable() for row in (apps, storage)))
        yield 'the Apps tile loads andromeda-apps.svg from the extension', lambda: (
            _file_icon_is(next(_descendants(apps, Gtk.Image)), 'andromeda-apps.svg'))
        yield 'the Apps tile caption reads Installed apps', lambda: any(
            label.get_label() == 'Installed apps' for label in _descendants(apps, Gtk.Label))
        yield 'the Storage tile shows free space for the root drive', lambda: (
            (root := page._root_drive()) is not None and (usage := page._usage.get(root.id)) is not None
            and page._storage_caption.get_label() == f'{GLib.format_size(usage.free)} free')

        if not apps.activate():
            raise RuntimeError('could not activate the Apps tile')
        yield 'the Apps tile navigates to the Apps folder and shows the installed apps page', lambda: (
            self._apps_visible(slot, apps_file) and window.get_visible_dialog() is None)
        yield from self._settle()
        self._action(slot, ui.BACK)
        yield 'Back from the Apps tile returns to Computer', lambda: self._computer_visible(slot)

        if not storage.activate():
            raise RuntimeError('could not activate the Storage tile')
        yield 'the Storage tile opens the Storage breakdown', breakdown_visible
        dialog = window.get_visible_dialog()
        next(row for row in _preference_rows(visible_page(), 'Storage') if row.get_title() == APPS_TITLE).activate()
        yield 'the breakdown still opens Storage’s Apps page', lambda: (
            isinstance(visible := visible_page(), AppsPage) and _allocated(visible))
        dialog.get_child().pop()
        yield 'Back from Storage’s Apps page shows the breakdown', breakdown_visible
        dialog.close()
        yield 'closing the Storage shortcut returns to Computer', lambda: window.get_visible_dialog() is None

        yield from self._computer_card_width_steps(window, page, apps, storage)

    def _computer_card_width_steps(self, window, page, apps, storage):
        drives = page._groups[Group.INTERNAL][1]
        phones = page._groups[Group.PHONE][1]
        header = page._device_header

        def bounds_width(widget):
            return widget.compute_bounds(widget)[1].get_width()

        def card_widths():
            root = page._root_drive()
            drive = drives.get_first_child()
            phone = phones.get_first_child()
            if (root is None or drive is None or drive.computer_id != root.id
                    or phone is None or phone.computer_id != 'phone:pixel'):
                return ()
            pinned = page._pinned_section[1].get_first_child()
            rows = (drive, phone, apps, storage, pinned)
            if pinned is None:
                return ()
            return tuple(map(bounds_width, rows)) if all(map(_allocated, rows)) else ()

        def widths_match(wide):
            if not (widths := card_widths()):
                return False
            drive_width, phone_width, apps_width, storage_width, pinned_width = widths
            # Drive cards share one width; shortcut tiles share the pinned tiles' width.
            # FlowBox gives leftover pixels to the first columns of each line.
            return (drive_width == phone_width and apps_width - storage_width in (0, 1)
                    and abs(apps_width - pinned_width) <= 1 and apps_width < drive_width
                    and bounds_width(header) == bounds_width(page._shortcuts)
                    and (not wide or phone_width < phones.get_width()))

        def phone_icon_is_color():
            phone = phones.get_first_child()
            if phone is None or phone.computer_id != 'phone:pixel':
                return False
            image = next(_descendants(phone, Gtk.Image))
            paintable = image.get_paintable()
            file = paintable.get_file() if isinstance(paintable, Gtk.IconPaintable) else None
            return file is not None and Path(file.get_basename()).stem == 'phone'

        size = window.get_default_size()
        try:
            # Supply an unmounted phone through the real drive refresh alongside the real root drive.
            with patch.object(page._model._phones, 'list',
                              side_effect=lambda _cancel, ready: ready([('pixel', 'Pixel 11 Pro', True, '', False)])):
                page._queue_refresh()
                yield 'the Pixel 11 Pro card resolves the full-color themed phone icon', phone_icon_is_color
                for width, wide in ((760, False), (1280, True)):
                    window.set_default_size(width, size[1])
                    yield f'Computer drive cards share one width and shortcut tiles match pinned tiles at {width}px', lambda: (
                        abs(window.get_width() - width) <= 32 and widths_match(wide)), lambda: (
                        f'Window width {window.get_width()}, card widths (drive, phone, Apps, Storage, pinned) {card_widths()}')
        finally:
            window.set_default_size(*size)
        page._queue_refresh()
        yield 'the fixture phone is removed after the Computer resize check', lambda: phones.get_first_child() is None

    def _computer_network_steps(self, window, slot):
        page = _visible(slot)
        section, flow = page._groups[Group.NETWORK]
        connect_labels = ('Connect to Server', 'SMB, SFTP, WebDAV and more')

        def cards():
            return [tuple(label.get_label() for label in _descendants(row, Gtk.Label)) for row in flow]

        def connect_only():
            return (section.get_visible() and section.get_first_child().get_label() == 'Network'
                    and cards() == [connect_labels] and _allocated(flow.get_first_child()))

        yield 'an empty Network section shows the Connect to Server card', connect_only
        if not flow.get_first_child().activate():
            raise RuntimeError('could not activate the Connect to Server card')

        def stock_address_entry():
            view = ui.find(_visible(slot), ui.Selector('NautilusNetworkView'))
            bar = ui.find(window, ui.Selector('NautilusNetworkAddressBar', 'network_address_bar'))
            entry = ui.find(bar, ui.Selector('GtkEntry', 'address_entry'))
            return (_uri(slot) == 'x-network-view:///' and view is not None
                    and entry is not None and _allocated(entry) and entry.get_editable())

        yield 'Connect to Server opens the stock Network view with its address entry', stock_address_entry
        self._action(slot, ui.BACK)
        yield 'Back returns to Computer with an empty Network section', lambda: (
            self._computer_visible(slot) and connect_only())

        config = Path(os.environ['XDG_CONFIG_HOME'])
        store = config / 'gtk-4.0' / 'servers'
        store.parent.mkdir(exist_ok=True)
        gtk_bookmarks = config / 'gtk-3.0' / 'bookmarks'
        original_bookmarks = gtk_bookmarks.read_bytes()
        smb = 'smb://archive.example.invalid/share'
        sftp = 'sftp://build.example.invalid/work'
        gtk_bookmarks.write_bytes(original_bookmarks + f'{smb} Team Archive\n'.encode())
        bookmark_file = GLib.BookmarkFile.new()
        for uri, stamp in ((smb, '2026-01-02T00:00:00Z'), (sftp, '2026-01-03T00:00:00Z')):
            bookmark_file.set_title(uri, 'Files recent server title')
            bookmark_file.set_visited_date_time(uri, GLib.DateTime.new_from_iso8601(stamp, None))
            bookmark_file.add_application(uri, 'nautilus', 'nautilus %u')
        replacement = store.with_suffix('.new')
        bookmark_file.to_file(str(replacement))
        replacement.replace(store)
        yield 'saved servers appear live in visit order with the host and GTK bookmark names', lambda: cards() == [
            ('build.example.invalid', 'SFTP · Not connected'), ('Team Archive', 'SMB · Not connected'), connect_labels]

        for label, new_window in (('Connect', False), ('Open in New Window', True)):
            if not page._show_menu(flow.get_first_child()):
                raise RuntimeError('could not open the saved server card menu')
            yield f'the saved server card menu shows {label}', lambda: _menu_button(page._popover, label) is not None
            with patch.object(page, '_operate') as operate:
                _menu_button(page._popover, label).emit('clicked')
                yield f'{label} requests a connection as the menu closes', lambda: (
                    page._popover is None and operate.call_count == 1)
                operate.assert_called_once_with(sftp, 'connect', open_after=True, new_window=new_window)

        store.unlink()
        gtk_bookmarks.write_bytes(original_bookmarks)
        yield 'removing the store leaves the Connect to Server card visible', connect_only

    def _computer_inbox_steps(self, window, slot):
        page = _visible(slot)
        tile = page._inbox_tile
        yield 'Swoop Share stays hidden without an inbox file', lambda: not tile.get_visible()

        inbox = Path(os.environ['XDG_STATE_HOME']) / 'andromeda' / INBOX_FILE
        inbox.parent.mkdir(parents=True, exist_ok=True)
        folder = Path(os.environ['XDG_DATA_HOME']) / 'fixture' / 'Quick Share fixture'
        folder.mkdir()
        new = folder / 'Notes & photos.txt'
        old = folder / 'Earlier.txt'
        for file in (new, old):
            file.touch()
        today = GLib.DateTime.new_now_local()
        yesterday = today.add_days(-1)
        records = [
            {'path': str(old), 'name': old.name, 'from': 'Laptop', 'time': yesterday.to_unix()},
            {'path': str(new), 'name': new.name, 'from': 'Pixel 9', 'time': today.to_unix()},
            {'path': str(folder / 'Missing.txt'), 'name': 'Missing.txt', 'from': 'Phone', 'time': today.to_unix()},
        ]
        replacement = inbox.with_suffix('.tmp')
        replacement.write_text(json.dumps({'version': 1, 'received': records}), encoding='utf-8')
        replacement.replace(inbox)
        yield 'Swoop Share appears after Storage with two new files and shares the tile size group', lambda: (
            _allocated(tile) and tile.get_prev_sibling() == page._storage_tile
            and any(label.get_label() == 'Swoop Share' for label in _descendants(tile, Gtk.Label))
            and tile in page._tile_widths.get_widgets() and page._inbox_caption.get_label() == '2 new')
        yield 'Swoop Share loads its color icon from the extension', lambda: (
            _file_icon_is(next(_descendants(tile, Gtk.Image)), 'andromeda-quick-share.svg'))

        def inbox_rows():
            dialog = window.get_visible_dialog()
            if isinstance(dialog, InboxDialog) and dialog.get_title() == 'Received with Swoop Share':
                return list(_descendants(dialog, Adw.ActionRow))
            return []

        if not tile.activate():
            raise RuntimeError('could not activate the Swoop Share tile')
        yield 'the Swoop Share dialog lists existing files newest first with local times and dates', lambda: (
            [(row.get_title(), row.get_subtitle()) for row in inbox_rows()] == [
                (new.name, f'From Pixel 9 · {today.format("%X")}'),
                (old.name, f'From Laptop · {yesterday.format("%x")}')])
        yield 'opening Swoop Share records the seen time and updates the caption', lambda: (
            self.settings.get(QUICK_SHARE_SEEN_KEY, 0) >= today.to_unix()
            and page._inbox_caption.get_label() == '2 files')

        first = inbox_rows()[0]
        with patch.object(Gtk.FileLauncher, 'new') as launch:
            first.activate()
            launch.assert_called_once()
            assert launch.call_args.args[0].get_path() == str(new)
            launch.return_value.launch.assert_called_once()
        yield 'activating a Swoop Share row launches its saved file', lambda: True

        show = next(button for button in _descendants(first, Gtk.Button)
                    if button.get_icon_name() == 'folder-open-symbolic')
        yield 'the Swoop Share row has a flat Show in Files button', lambda: (
            show.has_css_class('flat') and show.get_tooltip_text() == 'Show in Files')
        show.emit('clicked')
        yield 'Show in Files closes Swoop Share and navigates this slot to the folder', lambda: (
            window.get_visible_dialog() is None and _loaded(slot, folder.as_uri()))

        yield from self._settle()
        self._action(slot, ui.BACK)
        yield 'Back returns to Computer with a two-file Swoop Share caption', lambda: (
            self._computer_visible(slot) and _allocated(tile) and page._inbox_caption.get_label() == '2 files')
        if not tile.activate():
            raise RuntimeError('could not reopen the Swoop Share tile')
        yield 'reopening Swoop Share keeps both files marked seen', lambda: (
            len(inbox_rows()) == 2 and page._inbox_caption.get_label() == '2 files')
        window.get_visible_dialog().close()
        yield 'closing Swoop Share returns to Computer', lambda: window.get_visible_dialog() is None
        inbox.unlink()
        yield 'deleting the inbox hides the Swoop Share tile', lambda: not tile.get_visible()

    def _computer_menu_steps(self, window, slot):
        page = _visible(slot)
        section, drives = page._groups[Group.INTERNAL]
        os_name = GLib.get_os_info('NAME') or 'System'

        def root_card():
            return next((row for row in drives if _allocated(row)
                         and (target := page._targets.get(row.computer_id)) is not None
                         and target.info.path == '/'), None)

        def click_item(label):
            yield f'the root drive card is ready for its {label} menu item', lambda: root_card() is not None
            if not page._show_menu(root_card()):
                raise RuntimeError('could not open the root drive card menu')
            yield f'the root drive card menu shows {label}', lambda: _menu_button(page._popover, label) is not None
            _menu_button(page._popover, label).emit('clicked')

        yield 'the internal drive heading is Drives', lambda: section.get_first_child().get_label() == 'Drives'
        yield 'the root drive card shows the OS name', lambda: (
            (row := root_card()) is not None
            and any(label.get_label() == os_name for label in _descendants(row.get_child(), Gtk.Label)))
        yield from click_item('Storage')
        yield 'Storage in the root drive card menu opens Storage with the OS name', lambda: (
            isinstance(dialog := window.get_visible_dialog(), StorageDialog) and dialog.get_title() == os_name)
        window.get_visible_dialog().close()
        yield 'closing Storage returns to the Computer page', lambda: (
            window.get_visible_dialog() is None and self._computer_visible(slot))

        yield from click_item('Open')
        yield 'Open in the Computer card menu navigates to the filesystem root', lambda: _loaded(slot, 'file:///')
        yield from self._settle()
        self._action(slot, ui.BACK)
        yield 'Back from the filesystem root returns to Computer', lambda: self._computer_visible(slot)

    def _storage_steps(self, window):
        self._action(window, 'app.andromeda-storage', GLib.Variant('s', '/'))
        yield 'app.andromeda-storage opens a dialog over the active window', lambda: (
            isinstance(window.get_visible_dialog(), Adw.Dialog)
            and isinstance(window.get_visible_dialog().get_child(), Adw.NavigationView))
        dialog = window.get_visible_dialog()
        categories = ('Apps', 'Downloads', 'Trash', 'Caches', 'Other', 'Free')
        yield 'Storage shows all six categories', lambda: tuple(
            row.get_title() for row in _preference_rows(dialog, 'Storage') if row.get_visible()) == categories
        rows = {row.get_title(): row for row in _preference_rows(dialog, 'Storage')}
        # Trash counts the whole Trash folder: the 211-byte fixture plus its .trashinfo.
        trash_info = Path(GLib.get_user_data_dir(), 'Trash', 'info', 'fixture.trashinfo')
        sizes = {'Trash': 211 + trash_info.stat().st_size, 'Downloads': 127, 'Caches': 389}
        yield 'Trash, Downloads, and Caches match the scratch HOME', lambda: all(
            rows[title].get_subtitle() == GLib.format_size(size) for title, size in sizes.items())
        actions = {row.get_title(): row for row in _preference_rows(dialog, 'Free up space')}
        thumbnail_row = actions['Clear thumbnail cache']
        thumbnail_button = next(button for button in _descendants(thumbnail_row, Gtk.Button)
                                if button.get_label() == 'Clear')
        thumbnail_dir = Path(GLib.get_home_dir(), '.cache/thumbnails')
        yield 'Clear thumbnail cache shows the scratch cache size', lambda: (
            thumbnail_row.get_subtitle() == f'{GLib.format_size(389)} to free'
            and thumbnail_button.get_sensitive() and (thumbnail_dir / 'normal/fixture.png').is_file())
        thumbnail_button.emit('clicked')
        yield 'Clear thumbnail cache asks for confirmation', lambda: isinstance(
            window.get_visible_dialog(), Adw.AlertDialog)
        alert = window.get_visible_dialog()
        confirm = next(button for button in _descendants(alert, Gtk.Button)
                       if button.get_label() == 'Clear thumbnail cache')
        confirm.emit('clicked')
        yield 'Clear thumbnail cache removes the fixture and recalculates Caches', lambda: (
            window.get_visible_dialog() == dialog and rows['Caches'].get_subtitle() == GLib.format_size(0)
            and thumbnail_row.get_subtitle() == f'{GLib.format_size(0)} to free'
            and thumbnail_dir.is_dir() and not any(thumbnail_dir.iterdir()))
        yield from self._space_map_steps(dialog)
        if os.environ.get('ANDROMEDA_FILES_FAKE_APPS') == '1':
            yield from self._apps_steps(dialog, rows[APPS_TITLE])
        dialog.close()
        yield 'closing Storage returns to Files', lambda: window.get_visible_dialog() is None

    def _fake_apps_call(self, method, expected, parameters=None, *, observed=None):
        connection = self.app.get_dbus_connection()
        result = {} if observed is None else observed

        def ready(bus, reply):
            try:
                result['value'] = bus.call_finish(reply).unpack()
            except GLib.Error as error:
                result['error'] = error
            self._wake()

        connection.call(APPS_BUS, APPS_PATH, f'{APPS_BUS}.Test', method, parameters,
                        None, Gio.DBusCallFlags.NO_AUTO_START, 5000, None, ready)

        def matches():
            if 'error' in result:
                raise RuntimeError(f'Fake Apps service failed: {result["error"]}')
            if 'value' not in result:
                return False
            if result['value'] != expected:
                raise RuntimeError(f'Fake Apps service returned {result["value"]!r}, expected {expected!r}')
            return True

        return matches

    def _apps_steps(self, dialog, entry):
        navigation = dialog.get_child()
        breakdown = navigation.get_visible_page()
        yield 'The nested Apps service is a fake and has no calls yet', self._fake_apps_call('GetUninstallCalls', ([],))
        yield 'The Apps row has a navigation chevron', lambda: entry.get_activatable() and any(
            image.get_icon_name() == 'go-next-symbolic' for image in _descendants(entry, Gtk.Image))
        entry.activate()
        yield 'Storage opens the Apps navigation page', lambda: isinstance(navigation.get_visible_page(), AppsPage)
        page = navigation.get_visible_page()
        app_list = next(_descendants(page, Gtk.ListBox))

        def rows():
            return [app_list.get_row_at_index(index) for index in range(len(list(ui.children(app_list))))]

        def visible_buttons(row):
            return sorted(button.get_label() for button in _descendants(row, Gtk.Button) if button.get_visible())

        expected = [('Zenith', f'{GLib.format_size(1_400_000_000)} · Flatpak', ['Open', 'Uninstall']),
                    ('Bridge', f'{GLib.format_size(250_000_000)} · System package', ['Open']),
                    ('Archive', 'Unavailable', ['Open'])]

        def shown():
            return [(row.get_title(), row.get_subtitle(), visible_buttons(row)) for row in rows()]

        yield 'Apps sorts fixture sizes and offers Uninstall only for Zenith', lambda: shown() == expected
        if output := os.environ.get('ANDROMEDA_FILES_EMBED_SHOTS'):
            yield from self._storage_shots(dialog, output, 'files-apps')

        button = next(button for button in _descendants(rows()[0], Gtk.Button) if button.get_label() == 'Uninstall')
        button.emit('clicked')
        yield 'Uninstall sends one request for Zenith to the fake service', self._fake_apps_call(
            'GetUninstallCalls', ([REMOVABLE_ID],))
        emitted = self._fake_apps_call('EmitUninstalled', (), GLib.Variant('(s)', (REMOVABLE_ID,)))
        yield 'Uninstalled refreshes Apps and removes Zenith', lambda: emitted() and shown() == expected[1:]
        navigation.pop()
        yield 'Back from Apps returns to the breakdown', lambda: navigation.get_visible_page() == breakdown

    def _space_map_steps(self, dialog):
        navigation = dialog.get_child()
        breakdown = navigation.get_visible_page()
        entry = next(row for row in _descendants(breakdown, Adw.ActionRow) if row.get_title() == SPACE_MAP_TITLE)
        yield "What's using space is available from Storage", entry.get_sensitive
        output = os.environ.get('ANDROMEDA_FILES_EMBED_SHOTS')
        if output:
            navigation.set_animate_transitions(False)
            yield from self._storage_shots(dialog, output, 'files-storage')

        def map_rows():
            return list(_descendants(navigation.get_visible_page(), Adw.ActionRow))

        fixture = 'Space map fixture'
        entry.activate()
        yield 'Space map opens at the scratch HOME', lambda: (
            navigation.get_visible_page().get_title() == SPACE_MAP_TITLE
            and any(row.get_title() == fixture and row.get_subtitle() == GLib.format_size(1427)
                    for row in map_rows()))
        home = navigation.get_visible_page()
        next(row for row in map_rows() if row.get_title() == fixture).activate()
        expected = (('Folder', 720), ('Large file', 615), ('Small file', 92))

        def sorted_sizes():
            rows = map_rows()
            return (navigation.get_visible_page().get_title() == fixture
                    and [(row.get_title(), row.get_subtitle()) for row in rows]
                    == [(name, GLib.format_size(size)) for name, size in expected]
                    and all(abs(next(_descendants(row, Gtk.LevelBar)).get_value() - size / 1427) < 1e-6
                            for row, (_, size) in zip(rows, expected)))

        yield 'The fixture folder shows sorted rows, sizes, and shares', sorted_sizes
        if output:
            yield from self._storage_shots(dialog, output, 'files-storage-map')
        navigation.pop()
        yield 'Back from the fixture returns to the home space map', lambda: navigation.get_visible_page() == home
        navigation.pop()
        yield 'Back from the space map returns to the breakdown', lambda: navigation.get_visible_page() == breakdown

    def _storage_shots(self, dialog, output, stem, *, ready_to_capture=None, content=None):
        style = Adw.StyleManager.get_default()
        old_scheme = style.get_color_scheme()
        try:
            for name, scheme in (('light', Adw.ColorScheme.FORCE_LIGHT), ('dark', Adw.ColorScheme.FORCE_DARK)):
                style.set_color_scheme(scheme)
                yield from self._shot(dialog, f'{stem} {name}', Path(output, f'{stem}-{name}.png'),
                                      ready_to_capture=ready_to_capture, content=content)
        finally:
            style.set_color_scheme(old_scheme)

    def _custom_sidebar(self, window):
        trash = _stock_sidebar_row(window, TRASH_URI)
        return (trash is not None and not trash.get_visible()
                and _icon_is(_stock_sidebar_row(window, self._bookmark_uri), Gio.ThemedIcon.new(BOOKMARK_ICON)))

    def _sidebar_steps(self, window):
        fixture = Path(os.environ['XDG_DATA_HOME'], 'fixture')
        self._bookmark_uri = (fixture / 'sidebar-bookmark').as_uri()
        added_uri = (fixture / 'sidebar-rebuild').as_uri()

        def initial_rows():
            trash = _stock_sidebar_row(window, TRASH_URI)
            bookmark = _stock_sidebar_row(window, self._bookmark_uri)
            return (trash is not None and trash.get_visible()
                    and _icon_is(bookmark, Gio.ThemedIcon.new('folder-symbolic')))

        yield 'Trash and the initial bookmark appear in the stock sidebar', initial_rows
        bookmark = _stock_sidebar_row(window, self._bookmark_uri)
        self._original_icon = bookmark.get_property(ui.SIDEBAR_ICON)
        old_row = bookmark.weak_ref()
        del bookmark

        def trash_hidden():
            trash = _stock_sidebar_row(window, TRASH_URI)
            return trash is not None and not trash.get_visible()

        if not self.settings.set(HIDDEN_KEY, [TRASH_URI]):
            raise RuntimeError('could not hide Trash')
        yield 'the sidebar key hides Trash', trash_hidden
        if not self.settings.set(BOOKMARK_ICONS_KEY, {self._bookmark_uri: BOOKMARK_ICON}):
            raise RuntimeError('could not set the bookmark icon')
        yield 'the bookmark start-icon matches the saved icon', lambda: self._custom_sidebar(window)

        bookmarks = Path(os.environ['XDG_CONFIG_HOME'], 'gtk-3.0', 'bookmarks')
        replacement = bookmarks.with_suffix('.new')
        replacement.write_text(bookmarks.read_text(encoding='utf-8') + f'{added_uri} Sidebar rebuild\n',
                               encoding='utf-8')
        replacement.replace(bookmarks)
        yield 'rebuilding the sidebar preserves hidden Trash and the bookmark icon', lambda: (
            _stock_sidebar_row(window, added_uri) is not None
            and _stock_sidebar_row(window, self._bookmark_uri) != old_row()
            and self._custom_sidebar(window))

    def _shot(self, widget, name, path, *, ready_to_capture=None, content=None):
        clock = handler = None
        frame = checked_frame = None
        missing_node = None

        def after_paint(clock):
            nonlocal frame
            frame = clock.get_frame_counter()
            self._wake()

        def ready():
            nonlocal clock, handler, checked_frame, missing_node
            if (not _allocated(widget) or (content is not None and not _allocated(content))
                    or (ready_to_capture is not None and not ready_to_capture())):
                checked_frame = frame
                return False
            if clock is None:
                clock = widget.get_frame_clock()
                handler = clock.connect('after-paint', after_paint)
            native = widget.get_native()
            if frame != checked_frame:
                checked_frame = frame
                node = _render_node(widget)
                if node is None:
                    missing_node = type(widget).__name__
                elif content is not None and _render_node(content) is None:
                    missing_node = type(content).__name__
                else:
                    viewport = Graphene.Rect().init(0, 0, widget.get_width(), widget.get_height())
                    texture = native.get_renderer().render_texture(node, viewport)
                    if not texture.save_to_png(str(path)):
                        raise RuntimeError(f'could not save {path}')
                    return True
            # Let the native render pass run with the current allocation. GTK
            # tick callbacks run before layout and do not require a repaint.
            native.get_surface().queue_render()
            return False

        def details():
            widgets = (widget,) if content is None else (widget, content)
            geometry = ', '.join(map(_widget_geometry, widgets))
            return f'{geometry}, frame={frame}, missing render node={missing_node}'

        try:
            yield f'{name} screenshot', ready, details
        finally:
            if handler is not None:
                clock.disconnect(handler)


if os.environ.get('ANDROMEDA_FILES_EMBED_CHECK') == '1':
    class AndromedaEmbedCheck(GObject.GObject, Nautilus.MenuProvider):
        __gtype_name__ = 'AndromedaEmbedCheck'

        def __init__(self):
            super().__init__()
            try:
                self.check = _Check(Gtk.Application.get_default())
            except Exception:
                print('FAIL starting the embed check', flush=True)
                traceback.print_exc(file=sys.stderr)

        def get_file_items(self, _files):
            return []

        def get_background_items(self, folder):
            path = Path(GLib.get_home_dir(), *COLUMNS_FIXTURE, 'a', 'b', 'c')
            if folder is not None and folder.get_uri() == path.as_uri():
                return [Nautilus.MenuItem(name='AndromedaEmbedCheck::ColumnsBackground',
                                          label=COLUMNS_BACKGROUND_ITEM)]
            return []
