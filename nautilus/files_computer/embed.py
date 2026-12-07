import sys

import gi

gi.require_version('Gtk', '4.0')
from gi.repository import Gio, GLib, Gtk, Pango

from . import columns, guard, selectors as ui
from .apps_location import is_apps_location, prepare_apps_folder
from .callbacks import Signals as _Signals, guarded, log_once
from .column_controls import ColumnControls
from .device import computer_symbolic_icon, hostname_property, read_hostname
from .item_menu import StockMenuPlacement
from .loader import loader
from .path_bar import COMPUTER_URI, apps_icon, PathBarCustomization, at_computer, swoop_share_icon
from .quick_share import prepare_swoop_share_folder, swoop_share_folder
from .sentinel import CrashSentinel
from .settings import ENABLED_KEY, QUICK_SHARE_ENABLED_KEY
from .sidebar import APPS_TOGGLE_URI, HIDDEN_KEY, SWOOP_SHARE_TOGGLE_URI, SidebarCustomization, location_hidden

ON_LAUNCH_KEY = 'files-computer-on-launch'
PAGE_NAME = 'andromeda-computer'
APPS_PAGE_NAME = 'andromeda-apps'
APP_CUSTOMIZE_ACTION = 'andromeda-app-customize'
SIDEBAR_CLASS = 'andromeda-computer-sidebar'
_TEMPLATES_MENU = 'templates-menu'
_CUSTOMIZE_VERBS = {'rename': 'rename', 'icon': 'change-icon', 'reset': 'reset'}


def page_visibility(at_location, searching, page_visible):
    """Return the new visibility, or None when the stack should be left alone."""
    show = at_location and not searching
    return show if show != page_visible else None


def apps_view_mode(stock_mode, columns_active):
    return ui.LIST_MODE if columns_active or stock_mode == ui.LIST_MODE else ui.GRID_MODE


def _selected_slot(tabs):
    page = tabs.get_selected_page() if tabs is not None else None
    return page.get_child() if page is not None else None


def _open(slot, uri):
    if not slot.activate_action(ui.OPEN_LOCATION, GLib.Variant('s', uri)):
        raise RuntimeError('Files did not handle the slot navigation action')


def _show_stock(stack, page):
    first = stack.get_first_child()
    if first is not None and first != page:
        stack.set_visible_child(first)


class _SlotPatch:
    def __init__(self, slot, apps_file):
        self.slot = slot.weak_ref()
        self._apps_file = apps_file
        self._stack = None
        self._signals = _Signals()
        self._apps_view_signals = _Signals()
        self._apps_overlay = None
        self._hidden_templates = False
        self._menu_placement = StockMenuPlacement()
        self.needs_focus = True
        self.columns = None

    def wait_for_stack(self, changed):
        self._signals.connect(self.slot(), 'notify::child', changed)

    @property
    def attached(self):
        return self._stack is not None

    def attach(self, stack, settings, changed):
        def focus_changed(*_args):
            self.needs_focus = True
            changed()

        self._signals.clear()
        slot = self.slot()
        for name in (ui.LOCATION, ui.SEARCH_VISIBLE, ui.ICON_NAME, ui.ALLOW_STOP, _TEMPLATES_MENU):
            if slot.find_property(name) is not None:
                self._signals.connect(slot, f'notify::{name}', changed)
        self._signals.connect(stack, 'map', focus_changed)
        self._signals.connect(stack, 'notify::visible-child', focus_changed)
        self._stack = stack.weak_ref()
        self._menu_placement.start(stack.get_first_child())
        if settings.get(ENABLED_KEY):
            from .page import ComputerPage

            stack.add_named(ComputerPage(self._navigate, settings, apps_file=self._apps_file, shared_hostname=True),
                            PAGE_NAME)

    @guarded
    def _navigate(self, uri, new_window=False):
        if not self.attached:
            return
        slot = self.slot()
        if slot is None:
            return
        if new_window:
            app = Gtk.Application.get_default()
            app.open([Gio.File.new_for_uri(uri)], ui.NEW_WINDOW_HINT)
        else:
            _open(slot, uri)

    def _sync_apps_mode(self, stack, apps, columns_active, changed):
        # GTK exposes the stock overlay, but has no public action-group getter.
        # Nautilus replaces this child for both the slot action and toolbar toggle.
        overlay = ui.stock_view_overlay(stack)
        if overlay != (self._apps_overlay() if self._apps_overlay is not None else None):
            self._apps_view_signals.clear()
            self._apps_overlay = overlay.weak_ref() if overlay is not None else None
            if overlay is not None:
                self._apps_view_signals.connect(overlay, 'notify::child', changed)
        mode = ui.view_mode(overlay.get_child()) if overlay is not None else None
        apps.set_mode(apps_view_mode(mode, columns_active))

    def _sync_apps_templates(self, slot, stack, show_apps):
        if slot.find_property(_TEMPLATES_MENU) is None:
            return
        if show_apps:
            # The stock view hides New Document on read-only folders, but still
            # exports an Empty Text File fallback to the path bar's folder menu.
            if slot.get_property(_TEMPLATES_MENU) is not None:
                self._hidden_templates = True
                slot.set_property(_TEMPLATES_MENU, None)
        elif self._hidden_templates:
            self._hidden_templates = False
            if slot.get_property(_TEMPLATES_MENU) is None:
                stock = ui.find(stack.get_first_child(), ui.FILES_VIEW)
                if stock is not None:
                    slot.set_property(_TEMPLATES_MENU, stock.get_property(_TEMPLATES_MENU))

    def sync(self, sentinel, hostname, columns_active, changed):
        slot, stack = self.slot(), self._stack()
        if slot is None or stack is None:
            return
        self._menu_placement.sync_view()
        location = slot.get_property(ui.LOCATION)
        at_apps = is_apps_location(location, self._apps_file)
        apps = stack.get_child_by_name(APPS_PAGE_NAME)
        if at_apps and apps is None:
            from .apps_page import AppsGridPage

            with sentinel.patching():
                apps = AppsGridPage()
                stack.add_named(apps, APPS_PAGE_NAME)
        searching = slot.get_property(ui.SEARCH_VISIBLE)
        show_apps = at_apps and not searching
        self._sync_apps_templates(slot, stack, show_apps)
        if show_apps:
            self._sync_apps_mode(stack, apps, columns_active, changed)

        visible = stack.get_visible_child()
        computer = stack.get_child_by_name(PAGE_NAME)
        if computer is not None:
            computer.set_hostname(hostname)
        hide = None
        for page, at_location in ((computer, at_computer(location)), (apps, at_apps)):
            if page is None:
                continue
            show = page_visibility(at_location, searching, visible == page)
            if show:
                stack.set_visible_child(page)
                return
            if show is False:
                hide = page
        if hide is not None:
            _show_stock(stack, hide)

    def visible_page(self):
        stack = self._stack()
        if stack is not None and stack.get_visible_child_name() in (PAGE_NAME, APPS_PAGE_NAME):
            return stack.get_visible_child()
        return None

    def stock_has_focus(self, focus):
        stack = self._stack()
        stock = stack.get_first_child() if stack is not None else None
        return focus is not None and stock is not None and (focus == stock or focus.is_ancestor(stock))

    def sync_focus(self, window):
        if not window.is_active():
            return
        page = self.visible_page()
        if page is None:
            self.needs_focus = False
            return
        if not page.get_mapped():
            return
        focus = window.get_focus()
        if not self.needs_focus and not self.stock_has_focus(focus):
            return
        self.needs_focus = False
        if window.get_visible_dialog() is None and ui.focus_can_move(focus):
            page.focus_content(focus)

    def sync_columns(self, owner, enabled, active, selected, queue):
        if self.columns is None and enabled and selected:
            self.columns = columns.ColumnSlot(owner.settings, queue, owner.sentinel, apps_file=self._apps_file)
        stack, slot = self._stack(), self.slot()
        if self.columns is None or stack is None or slot is None:
            return False
        return self.columns.sync(slot, stack, enabled, active, selected)

    @guarded
    def stop(self):
        self._menu_placement.stop()
        self._signals.clear()
        self._apps_view_signals.clear()
        self._apps_overlay = None
        if self.columns is not None:
            self.columns.stop()
            self.columns = None
        if self.attached:
            stack = self._stack()
            self._stack = None
            if stack is not None:
                if (slot := self.slot()) is not None:
                    self._sync_apps_templates(slot, stack, False)
                for name in (PAGE_NAME, APPS_PAGE_NAME):
                    page = stack.get_child_by_name(name)
                    if page is None:
                        continue
                    if stack.get_visible_child() == page:
                        _show_stock(stack, page)
                    page.stop()
                    stack.remove(page)
        self.slot = None


class _WindowPatch:
    def __init__(self, owner, window):
        self.owner = owner
        self.key = hash(window)
        self.window = window.weak_ref()
        self._signals = _Signals()
        self._signals.connect(window, 'destroy', self._destroyed)
        self._model = self._tabs = self._toolbar = self._split = None
        self._sidebar = self._row = self._apps_row = self._swoop_share_row = None
        self._computer_image = self._path_bar = None
        self._sidebar_customization = None
        self._column_controls = None
        self._column_guard_failed = False
        self._slots = {}  # None marks a slot that failed the structural check.
        self._customize = None
        self._idle = 0

    @guarded
    def _destroyed(self, _window):
        self.owner.drop(self.key)

    @guarded
    def queue(self, *_args):
        if not self._idle:
            self._idle = GLib.idle_add(self._reconcile)

    def _setup(self, window):
        parts = guard.check_window(window, self.owner.major)
        self._split = parts.split.weak_ref()
        self._toolbar = parts.sidebar_toolbar.weak_ref()
        self._tabs = parts.tabs.weak_ref()
        # AdwTabView caches this model weakly, and the model holds the view weakly.
        self._model = parts.tabs.get_pages()
        self._signals.connect(self._model, 'items-changed', self._items_changed)
        self._signals.connect(parts.tabs, 'notify::selected-page', self._selected_changed)
        self._signals.connect(window, 'notify::is-active', self._queue_selected_focus)
        self._signals.connect(window, 'notify::focus-widget', self._stock_focus_changed)

    def _current_slots(self):
        return {hash(slot): slot for index in range(self._model.get_n_items())
                if (slot := self._model.get_item(index).get_child()) is not None}

    @guarded
    def _items_changed(self, *_args):
        # A detached slot can be transferred to another window before the idle runs.
        for key in self._slots.keys() - self._current_slots().keys():
            state = self._slots.pop(key)
            if state is not None:
                state.stop()
        self.queue()

    @guarded
    def _selected_changed(self, *_args):
        self._queue_selected_focus()
        self.owner.refresh_menus()

    @guarded
    def _queue_selected_focus(self, *_args):
        slot = self._selected_slot()
        state = self._slots.get(hash(slot)) if slot is not None else None
        if state is not None:
            state.needs_focus = True
        self.queue()

    @guarded
    def _stock_focus_changed(self, window, *_args):
        # The stock view can grab focus later, when its directory finishes transitioning.
        slot = self._selected_slot()
        state = self._slots.get(hash(slot)) if slot is not None else None
        if (window.is_active() and state is not None and state.attached and state.visible_page() is not None
                and state.stock_has_focus(window.get_focus())):
            self.queue()

    def _ready_slots(self):
        for key, slot in self._current_slots().items():
            state = self._slots.get(key)
            if key in self._slots and (state is None or state.attached):
                continue
            try:
                stack = guard.check_slot(slot)
            except guard.GuardError as error:
                if state is not None:
                    state.stop()
                self._slots[key] = None
                print(f'Andromeda Files Computer: leaving tab stock ({error})', file=sys.stderr)
                continue
            if state is None:
                state = self._slots[key] = _SlotPatch(slot, self.owner.apps_file)
                if stack is None:
                    state.wait_for_stack(self.queue)
            if stack is not None:
                yield state, stack

    def _selected_slot(self):
        return _selected_slot(self._tabs() if self._tabs is not None else None)

    def has_page(self):
        slot = self._selected_slot()
        state = self._slots.get(hash(slot)) if slot is not None else None
        stack = state._stack() if state is not None and state.attached else None
        return stack is not None and stack.get_child_by_name(PAGE_NAME) is not None

    def _selected_columns(self, slot):
        state = self._slots.get(hash(slot)) if slot is not None else None
        return state.columns if state is not None and state.attached else None

    def _select_column_mode(self, mode, active=False):
        # Reconcile even when the request is refused, so a switcher toggle that already moved snaps back.
        self.queue()
        if not self.owner.settings.get(columns.ENABLED_KEY):
            return False
        window = self.window()
        if window is None or window.get_visible_dialog() is not None:
            return False
        slot = self._selected_slot()
        state = self._selected_columns(slot)
        if state is None or state.failed:
            return False
        if mode is not None:
            if not slot.activate_action(ui.VIEW_MODE, GLib.Variant('u', mode)):
                return False
        elif not columns.eligible(slot.get_property(ui.LOCATION), slot.get_property(ui.SEARCH_VISIBLE),
                                  apps_file=self.owner.apps_file):
            return False
        return self.owner.settings.set(columns.ACTIVE_KEY, active)

    def _reset_column_widths(self):
        state = self._selected_columns(self._selected_slot())
        if state is not None and state.page is not None and state.stack().get_visible_child() == state.page:
            state.reset_widths()

    def _sync_columns(self, window, selected):
        enabled = self.owner.settings.get(columns.ENABLED_KEY) is True and not self._column_guard_failed
        active = enabled and self.owner.settings.get(columns.ACTIVE_KEY, False)
        ready = False
        for state in self._slots.values():
            if state is not None and state.attached:
                is_selected = state.slot() == selected
                if state.sync_columns(self.owner, enabled, active, is_selected, self.queue) and is_selected:
                    ready = True
        selected_columns = self._selected_columns(selected)
        if enabled and selected_columns is not None and not selected_columns.failed:
            if self._column_controls is None:
                self._column_controls = ColumnControls(window, self.owner.settings, self._select_column_mode,
                                                       self._reset_column_widths)
            overlay = ui.stock_view_overlay(selected.get_child())
            mode = ui.view_mode(overlay.get_child()) if overlay is not None else None
            if is_apps_location(selected.get_property(ui.LOCATION), self.owner.apps_file):
                mode = apps_view_mode(mode, active)
            try:
                if self._column_controls.group is None:
                    with self.owner.sentinel.patching():
                        self._column_controls.show(active and ready, ready, mode)
                else:
                    self._column_controls.show(active and ready, ready, mode)
            except Exception as error:
                if isinstance(error, guard.GuardError):
                    print(f'Andromeda Files Computer: leaving window view options stock ({error})', file=sys.stderr)
                else:
                    log_once(error)
                self._column_guard_failed = True
                self._column_controls.hide()
                self.queue()
        elif self._column_controls is not None:
            self._column_controls.hide()
            self._column_controls = None
        return active and not self._column_guard_failed

    @staticmethod
    def _sidebar_row(label, image):
        # Same structure as Files' own NautilusSidebarRow (nautilus-sidebar-row.blp): no box margins, the
        # icon's end margin 8, the label ellipsized in the middle with end margin 2. The stock list pads its rows'
        # contents by 6 more at the start (measured in real Files: Home's icon x 20 vs 14 here), so add that.
        row = Gtk.ListBoxRow(focusable=True)
        body = Gtk.Box(margin_start=6)
        image.set_margin_end(8)
        body.append(image)
        body.append(Gtk.Label(label=label, xalign=0, hexpand=True, ellipsize=Pango.EllipsizeMode.MIDDLE, margin_end=2))
        row.set_child(body)
        return row

    def _add_sidebar(self):
        self._computer_image = Gtk.Image.new_from_gicon(self.owner.computer_icon)
        row = self._sidebar_row('Computer', self._computer_image)
        sidebar = Gtk.ListBox(selection_mode=Gtk.SelectionMode.SINGLE, activate_on_single_click=True)
        sidebar.add_css_class('navigation-sidebar')
        sidebar.add_css_class(SIDEBAR_CLASS)
        sidebar.append(row)
        self._sidebar, self._row = sidebar, row
        self._signals.connect(sidebar, 'row-activated', self._sidebar_activated)
        toolbar = self._toolbar()
        toolbar.add_top_bar(sidebar)
        self._sidebar_customization = SidebarCustomization(row, self.owner.settings,
                                                           apps_available=self.owner.apps_file is not None)
        self._sidebar_customization.start(ui.find(toolbar, ui.SIDEBAR))
        self._path_bar = PathBarCustomization(self.queue)
        self._path_bar.start(self.window())
        self.owner._read_hostname()

    def _sync_apps_row(self):
        show = self.owner.apps_file is not None and not location_hidden(
            APPS_TOGGLE_URI, self.owner.settings.get(HIDDEN_KEY, []))
        if show and self._apps_row is None:
            self._apps_row = self._sidebar_row('Apps', Gtk.Image.new_from_gicon(apps_icon()))
            self._sidebar.insert(self._apps_row, 1)
        elif not show and self._apps_row is not None:
            self._sidebar.remove(self._apps_row)
            self._apps_row = None

    def _sync_swoop_share_row(self):
        settings = self.owner.settings
        show = settings.get(QUICK_SHARE_ENABLED_KEY, False) and not location_hidden(
            SWOOP_SHARE_TOGGLE_URI, settings.get(HIDDEN_KEY, []))
        if show and self._swoop_share_row is None:
            self._swoop_share_row = self._sidebar_row('Swoop Share', Gtk.Image.new_from_gicon(swoop_share_icon()))
            self._sidebar.append(self._swoop_share_row)
        elif not show and self._swoop_share_row is not None:
            self._sidebar.remove(self._swoop_share_row)
            self._swoop_share_row = None

    def _sync_sidebar_selection(self, location):
        if at_computer(location):
            self._sidebar.select_row(self._row)
        elif self._apps_row is not None and is_apps_location(location, self.owner.apps_file):
            self._sidebar.select_row(self._apps_row)
        elif self._swoop_share_row is not None and location is not None and location.equal(swoop_share_folder()):
            self._sidebar.select_row(self._swoop_share_row)
        else:
            self._sidebar.unselect_all()

    @guarded
    def _sidebar_activated(self, _list, row):
        if not self.has_page():
            return
        selected = self._selected_slot()
        if row == self._row:
            uri = COMPUTER_URI
        elif row == self._apps_row and self.owner.apps_file is not None:
            uri = self.owner.apps_file.get_uri()
        elif row == self._swoop_share_row:
            uri = prepare_swoop_share_folder().get_uri()
        else:
            return
        _open(selected, uri)
        split = self._split()
        if split is not None and split.get_collapsed():
            split.set_show_sidebar(False)

    def queue_customize(self, app_id, action):
        self._customize = app_id, action, None
        self.queue()

    def _show_customization(self, slot, state):
        if self._customize is None:
            return
        app_id, action, target = self._customize
        if target is not None and target() != slot:
            self._customize = None
            return
        apps_file = self.owner.apps_file
        if target is None:
            self._customize = app_id, action, slot.weak_ref()
            if slot.get_property(ui.SEARCH_VISIBLE):
                slot.set_property(ui.SEARCH_VISIBLE, False)
            if not is_apps_location(slot.get_property(ui.LOCATION), apps_file):
                _open(slot, apps_file.get_uri())
                return
        if not is_apps_location(slot.get_property(ui.LOCATION), apps_file):
            if not slot.get_property(ui.ALLOW_STOP):
                self._customize = None
            return
        page = state.visible_page()
        if page is not None and page.get_mapped():
            self._customize = None
            if not page.customize_app(app_id, action):
                log_once(f'Unknown app for customization: {app_id!r}')

    @guarded
    def _reconcile(self):
        self._idle = 0
        window = self.window()
        if window is None:
            self.owner.drop(self.key)
            return GLib.SOURCE_REMOVE
        try:
            if self._model is None:
                self._setup(window)
            ready = list(self._ready_slots())
            needs_sidebar = self.owner.settings.get(ENABLED_KEY) and self._sidebar is None
            if ready or needs_sidebar:
                with self.owner.sentinel.patching():
                    for state, stack in ready:
                        state.attach(stack, self.owner.settings, self.queue)
                    if needs_sidebar:
                        self._add_sidebar()
                self.owner.refresh_menus()

            selected = self._selected_slot()
            columns_active = self._sync_columns(window, selected)
            for state in self._slots.values():
                if state is not None and state.attached:
                    state.sync(self.owner.sentinel, self.owner.hostname, columns_active, self.queue)
            state = self._slots.get(hash(selected)) if selected is not None else None
            attached = state is not None and state.attached
            if self._sidebar is not None:
                self._sync_apps_row()
                self._sync_swoop_share_row()
                for row in (self._row, self._apps_row, self._swoop_share_row):
                    if row is not None:
                        row.set_sensitive(attached)
                self._sync_sidebar_selection(selected.get_property(ui.LOCATION) if attached else None)
            if self._computer_image is not None and self._computer_image.get_gicon() != self.owner.computer_icon:
                self._computer_image.set_from_gicon(self.owner.computer_icon)
            if self._path_bar is not None:
                self._path_bar.sync(selected if attached else None, self.owner.apps_file, self.owner.computer_icon)
            self.owner._open_on_launch(self.key, selected, attached)
            if attached:
                # AdwTabView and GtkStack can restore focus after mapping a child.
                state.sync_focus(window)
                self._show_customization(selected, state)
        except guard.GuardError as error:
            print(f'Andromeda Files Computer: leaving window stock ({error})', file=sys.stderr)
            self.owner.drop(self.key)
        except Exception as error:
            self.owner.drop(self.key)
            log_once(error)
        return GLib.SOURCE_REMOVE

    @guarded
    def stop(self):
        if self._idle:
            GLib.source_remove(self._idle)
            self._idle = 0
        self._signals.clear()
        self._customize = None
        if self._path_bar is not None:
            self._path_bar.stop()
            self._path_bar = None
        if self._column_controls is not None:
            self._column_controls.hide()
            self._column_controls = None
        for state in self._slots.values():
            if state is not None:
                state.stop()
        self._slots.clear()
        if self._sidebar_customization is not None:
            self._sidebar_customization.stop()
            self._sidebar_customization = None
        if self._sidebar is not None:
            toolbar = self._toolbar()
            if toolbar is not None and self._sidebar.get_parent() is not None:
                toolbar.remove(self._sidebar)
        self._sidebar = self._row = self._apps_row = self._swoop_share_row = self._computer_image = None
        self.window = self._tabs = self._model = self._toolbar = self._split = None


class Embedding:
    def __init__(self, app, settings, update_menus):
        self._app = app.weak_ref()
        self.settings = settings
        self.sentinel = CrashSentinel()
        self.major = guard.installed_major()
        self._update_menus = update_menus
        self._menu_idle = 0
        self._windows = {}
        self._home = Gio.File.new_for_path(GLib.get_home_dir())
        self._activation = self._launch = None
        self._launch_idle = 0
        self._signals = _Signals()
        self._hostname_cancel = self.hostname = None
        self.computer_icon = computer_symbolic_icon('')
        self._can_patch = False
        try:
            self._can_patch = self.sentinel.check_startup()
        except (OSError, GLib.Error) as error:
            log_once(error)
        self.apps_file = self._prepare_apps()
        self._signals.connect(app, 'window-added', self._window_added)
        self._signals.connect(app, 'window-removed', self._window_removed)
        self._signals.connect(app, 'activate', self._activating)
        self._signals.connect(app, 'activate', self._activated, after=True)
        self._signals.connect(app, 'notify::active-window', self.refresh_menus)
        self._signals.connect(app, 'shutdown', self._shutdown)
        self._customize_action = None
        if app.lookup_action(APP_CUSTOMIZE_ACTION) is None:
            self._customize_action = Gio.SimpleAction.new(APP_CUSTOMIZE_ACTION, GLib.VariantType.new('(ss)'))
            self._signals.connect(self._customize_action, 'activate', self._customize_activated)
            app.add_action(self._customize_action)
        self._settings_handlers = [settings.connect_changed(ENABLED_KEY, self._enabled_changed),
                                   settings.connect_changed(columns.ENABLED_KEY, self._columns_enabled_changed)]
        self._settings_handlers.extend(settings.connect_changed(key, self._queue_windows)
                                       for key in (columns.ACTIVE_KEY, columns.PREVIEW_KEY,
                                                   columns.PREVIEW_WIDTH_KEY, columns.AUTO_FIT_KEY, HIDDEN_KEY,
                                                   QUICK_SHARE_ENABLED_KEY))
        self._add_existing(app)

    def _prepare_apps(self):
        if self._can_patch and self.major in guard.ALLOWED_MAJORS and self.settings.get(ENABLED_KEY):
            return prepare_apps_folder()
        return None

    @guarded
    def _customize_activated(self, _action, value):
        from .app_overrides import AppOverrides, is_customized
        from .apps_page import _editable, _installed_apps

        app_id, verb = value.unpack()
        if verb not in _CUSTOMIZE_VERBS:
            log_once(f'Unknown app customization verb: {verb!r}')
            return
        if verb != 'reset' and self.apps_file is None:
            log_once('App customization requires the Apps page in Files')
            return
        info = next((info for info in _installed_apps() if info.get_id() == app_id and _editable(info)), None)
        if info is None:
            log_once(f'Unknown app for customization: {app_id!r}')
            return
        if verb == 'reset':
            if is_customized(info):
                AppOverrides().reset(app_id, info.get_filename())
            return
        app = self._app()
        active = app.get_active_window()
        windows = [window for window in app.get_windows() if hash(window) in self._windows
                   and window.get_visible_dialog() is None]
        window = active if active in windows else next(iter(windows), None)
        if window is None:
            before = set(self._windows)
            app.open([self.apps_file], ui.NEW_WINDOW_HINT)
            window = next((window for window in app.get_windows()
                           if hash(window) in self._windows.keys() - before), None)
        if window is not None:
            self._windows[hash(window)].queue_customize(app_id, _CUSTOMIZE_VERBS[verb])
            # GTK receives the Shell's activation token for this action. Present before returning.
            window.present()

    def _read_hostname(self):
        if self._hostname_cancel is None:
            # All embedded pages and windows share this snapshot for the life of the embed.
            self._hostname_cancel = Gio.Cancellable()
            read_hostname(self._hostname_cancel, self._hostname_ready)

    def _hostname_ready(self, proxy):
        self.hostname = proxy
        self.computer_icon = computer_symbolic_icon(hostname_property(proxy, 'Chassis'))
        self._queue_windows()

    def _add_existing(self, app):
        for window in app.get_windows():
            self._window_added(app, window)

    @guarded
    def _window_added(self, _app, window):
        # Stock menu placement also runs with both Computer and Columns switched off.
        if (loader.active and self._can_patch and ui.matches(window, ui.WINDOW)
                and hash(window) not in self._windows):
            state = _WindowPatch(self, window)
            self._windows[state.key] = state
            state.queue()

    @guarded
    def _window_removed(self, _app, window):
        self.drop(hash(window))

    def drop(self, key):
        if self._launch is not None and self._launch[0] == key:
            self._clear_launch()
        state = self._windows.pop(key, None)
        if state is not None:
            state.stop()
            self.refresh_menus()

    @guarded
    def _enabled_changed(self, *_args):
        self._can_patch = False
        try:
            self.sentinel.reset()
            self._can_patch = True
        finally:
            self._unpatch()
            self.apps_file = self._prepare_apps()
            if self._can_patch:
                self._add_existing(self._app())
            self.refresh_menus()

    def _enabled(self):
        return self.settings.get(ENABLED_KEY) or self.settings.get(columns.ENABLED_KEY)

    @guarded
    def _columns_enabled_changed(self, *_args):
        if not self._enabled():
            self._unpatch()
        if self._can_patch:
            self._add_existing(self._app())
            self._queue_windows()

    @guarded
    def _queue_windows(self, *_args):
        for state in self._windows.values():
            state.queue()

    @staticmethod
    def _selected_slots(app):
        return {window: _selected_slot(ui.find(window, ui.TAB_VIEW))
                for window in app.get_windows() if ui.matches(window, ui.WINDOW)}

    def _at_home(self, slot):
        location = slot.get_property(ui.LOCATION)
        return location is not None and location.equal(self._home)

    @guarded
    def _activating(self, app):
        self._clear_launch()
        if (self._can_patch and self.major in guard.ALLOWED_MAJORS
                and self.settings.get(ENABLED_KEY) and self.settings.get(ON_LAUNCH_KEY)):
            self._activation = app.get_active_window(), self._selected_slots(app)

    @guarded
    def _activated(self, app):
        activation, self._activation = self._activation, None
        if activation is None:
            return
        active, before = activation
        candidates = [(window, slot) for window, slot in self._selected_slots(app).items()
                      if ui.matches(slot, ui.SLOT) and slot.find_property(ui.LOCATION) is not None
                      and self._at_home(slot)]
        if not candidates:
            return
        # Files selects the Home tab synchronously, before the compositor changes focus.
        # If selection stayed put, stock prefers the active window, then newest window.
        window, slot = max(candidates, key=lambda item: (
            before.get(item[0]) != item[1], item[0] == active, item[0].get_id()))
        key = hash(window)
        self._launch = key, slot.weak_ref()
        state = self._windows.get(key)
        if state is not None:
            state.queue()
        else:
            self._launch_idle = GLib.idle_add(self._expire_unpatched_launch)

    def _clear_launch(self):
        self._activation = self._launch = None
        if self._launch_idle:
            GLib.source_remove(self._launch_idle)
            self._launch_idle = 0

    def _expire_unpatched_launch(self):
        self._launch_idle = 0
        if self._launch[0] not in self._windows:
            self._clear_launch()
        return GLib.SOURCE_REMOVE

    def _open_on_launch(self, key, slot, attached):
        if self._launch is None or self._launch[0] != key:
            return
        if (not attached or slot != self._launch[1]() or not self.settings.get(ON_LAUNCH_KEY)
                or not self._at_home(slot)):
            self._clear_launch()
            return
        # Files exposes the pending URI before it commits Home to the slot's history.
        if slot.find_property(ui.ALLOW_STOP) is not None and slot.get_property(ui.ALLOW_STOP):
            return
        self._clear_launch()
        _open(slot, COMPUTER_URI)

    def active_window_has_page(self):
        app = self._app()
        window = app.get_active_window() if app is not None else None
        state = self._windows.get(hash(window)) if window is not None else None
        return state is not None and state.has_page()

    @guarded
    def refresh_menus(self, *_args):
        if self._update_menus is not None and not self._menu_idle:
            self._menu_idle = GLib.idle_add(self._refresh_menus)

    @guarded
    def _refresh_menus(self):
        self._menu_idle = 0
        self._update_menus()
        return GLib.SOURCE_REMOVE

    def _unpatch(self):
        self._clear_launch()
        for key in list(self._windows):
            self.drop(key)

    @guarded
    def _shutdown(self, _app):
        self.stop()

    def stop(self):
        self._update_menus = None
        if self._menu_idle:
            GLib.source_remove(self._menu_idle)
            self._menu_idle = 0
        for handler in self._settings_handlers:
            self.settings.disconnect(handler)
        self._signals.clear()
        if self._customize_action is not None:
            app = self._app()
            if app is not None and app.lookup_action(APP_CUSTOMIZE_ACTION) == self._customize_action:
                app.remove_action(APP_CUSTOMIZE_ACTION)
            self._customize_action = None
        if self._hostname_cancel is not None:
            self._hostname_cancel.cancel()
        self.hostname = None
        self._unpatch()
        self.apps_file = None
        self.sentinel.clear()
