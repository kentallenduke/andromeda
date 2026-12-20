# Run with python3 tools/files-computer-test.py. No Nautilus or session bus is needed.
from contextlib import nullcontext, redirect_stderr, redirect_stdout
from base64 import b64decode
from dataclasses import replace
from enum import Enum
import gc
import io
from itertools import product
import json
import os
from pathlib import Path
import runpy
import select
import shutil
import stat
import subprocess
import sys
from tempfile import TemporaryDirectory
import threading
import types
import unittest
from unittest.mock import ANY, Mock, call, patch
import weakref

import gi
gi.require_version('Gdk', '4.0')
gi.require_version('GioUnix', '2.0')
from gi.repository import Gdk, Gio, GioUnix, GLib, GObject

sys.dont_write_bytecode = True
os.environ['GSETTINGS_BACKEND'] = 'memory'
ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / 'nautilus'))

from files_computer import (
    about, about_app, app_overrides, app_sizes, apps, apps_location, apps_page, apps_proxy, bookmark_icons, callbacks,
    column_actions, column_controls, column_operations, columns, device, directory_model, embed, guard, helper_client,
    item_menu, path_bar, quick_share, selectors, sidebar, size_cache, storage_scan,
)
from files_computer.apps_fixture import REMOVABLE_ID, SYSTEM_ID, UNKNOWN_ID
from files_computer.drives import (
    Drive, DriveModel, DriveTarget, Group, SHOW_SYSTEM_KEY, Usage, _mount_info, _root_disk_details, classify,
    disk_caption, disk_line, group_drives, os_name, parse_swaps,
)
from files_computer.embed import COMPUTER_URI, page_visibility
from files_computer.phones import BUS_NAME, OBJECT_PATH, PhoneProxy
from files_computer.pins import PINNED_KEY, SEEDED_KEY, Pin, change_pin, load_pins, reorder_pin
from files_computer.quick_share import INBOX_FILE, InboxStore, Receipt, inbox_caption, parse_receipts
from files_computer.scan import ScanCancelled, scan_folder
from files_computer.sentinel import CrashSentinel
from files_computer.servers import Server, ServerStore, parse_servers, unmounted_servers
from files_computer.settings import OPEN_FOLDERS_DOUBLE_CLICK_KEY, QUICK_SHARE_ENABLED_KEY, QUICK_SHARE_SEEN_KEY, Settings
from files_computer.space_map import start_directory
from files_computer.storage_scan import (
    clear_thumbnails, remove_unused_user_refs, storage_categories, thumbnails_size, unused_flatpak_refs,
)

nautilus = types.ModuleType('gi.repository.Nautilus')
nautilus.ColumnProvider = type('ColumnProvider', (), {})
nautilus.InfoProvider = type('InfoProvider', (), {})
nautilus.MenuProvider = type('MenuProvider', (), {'__gtype__': object()})
nautilus.MenuItem = type('MenuItem', (), {})
nautilus.FileInfo = types.SimpleNamespace(lookup_for_uri=None)
nautilus.Column = types.SimpleNamespace
nautilus.OperationResult = Enum('OperationResult', ('COMPLETE', 'IN_PROGRESS'))
with patch.dict(sys.modules, {'gi.repository.Nautilus': nautilus}), patch.object(gi, 'require_version'):
    from files_computer import extension_items, sizes


def wait_for(condition):
    expired = False

    def timeout():
        nonlocal expired
        expired = True
        return GLib.SOURCE_REMOVE

    context = GLib.MainContext.default()
    source = GLib.timeout_add(6000, timeout)
    while not condition() and not expired:
        context.iteration(True)
    if not expired:
        GLib.source_remove(source)
    if expired:
        raise AssertionError('GLib operation timed out')


class FakeWidget:
    def __init__(self, spec, *children, properties=None):
        self.__gtype__ = types.SimpleNamespace(name=spec.gtype)
        self._id = spec.buildable_id
        self._first = children[0] if children else None
        self._next = self._parent = None
        self._properties = {} if properties is None else properties
        self._handlers = {}
        self._next_handler = 1
        for child, sibling in zip(children, (*children[1:], None)):
            child._parent = self
            child._next = sibling

    def get_buildable_id(self):
        return self._id

    def get_first_child(self):
        return self._first

    def get_next_sibling(self):
        return self._next

    def get_child(self):
        return self._first

    def get_parent(self):
        return self._parent

    def observe_children(self):
        if not hasattr(self, '_children_model'):
            model = self._children_model = FakeWidget(selectors.Selector('GListModel'))
            model.get_n_items = lambda: len(tuple(selectors.children(self)))
            model.get_item = lambda index: tuple(selectors.children(self))[index]
        return self._children_model

    def find_property(self, name):
        return name if name in self._properties else None

    def get_property(self, name):
        return self._properties[name]

    def weak_ref(self):
        return weakref.ref(self)

    def connect(self, signal, callback):
        handler = self._next_handler
        self._next_handler += 1
        self._handlers[handler] = (signal, callback)
        return handler

    def handler_is_connected(self, handler):
        return handler in self._handlers

    def disconnect(self, handler):
        del self._handlers[handler]

    def emit(self, signal, *args):
        for name, callback in list(self._handlers.values()):
            if name == signal:
                callback(self, *args)


class FakeStack(FakeWidget):
    def __init__(self):
        super().__init__(selectors.SLOT_STACK, FakeWidget(selectors.Selector('GtkBox')))
        self._pages = {}
        self._visible = self.get_first_child()

    def add_named(self, page, name):
        self._pages[name] = page

    def get_child_by_name(self, name):
        return self._pages.get(name)

    def get_visible_child(self):
        return self._visible

    def get_visible_child_name(self):
        return next((name for name, page in self._pages.items() if page == self._visible), None)

    def set_visible_child(self, child):
        if self._visible != child:
            self._visible = child
            self.emit('notify::visible-child')

    def remove(self, page):
        self._pages = {name: child for name, child in self._pages.items() if child != page}


def fake_slot(*children):
    ui = selectors
    properties = {ui.LOCATION: Gio.File.new_for_uri(COMPUTER_URI), ui.ICON_NAME: '', ui.SEARCH_VISIBLE: False}
    return FakeWidget(ui.SLOT, *children, properties=properties)


def fake_window(tabs):
    ui = selectors
    toolbar = FakeWidget(ui.SIDEBAR_TOOLBAR, FakeWidget(ui.SIDEBAR))
    split = FakeWidget(ui.SPLIT_VIEW, toolbar, tabs)
    window = FakeWidget(ui.WINDOW, split)
    window.is_active = lambda: False
    window.get_focus = lambda: None
    window.get_visible_dialog = lambda: None
    return window


class FakeInboxDialog(FakeWidget):
    def __init__(self, records, navigate):
        super().__init__(selectors.Selector('AndromedaQuickShareInbox'))
        self.records = records
        self.navigate = navigate

    def present(self, parent):
        self.parent = parent
        parent.get_dialogs().append(self)

    def close(self):
        self.parent.get_dialogs().remove(self)
        self.emit('closed')


class CallbacksTest(unittest.TestCase):
    def test_guarded_logs_one_line_by_default_and_tracebacks_in_debug(self):
        @callbacks.guarded
        def broken():
            raise TypeError('first line\nsecond line')

        for debug in ('0', '1'):
            with self.subTest(debug=debug), patch.dict(os.environ, {'ANDROMEDA_FILES_DEBUG': debug}), \
                    patch.object(callbacks, '_logged', False), redirect_stderr(io.StringIO()) as errors:
                self.assertIsNone(broken())
                self.assertIsNone(broken())
                self.assertTrue(callbacks._logged)
                if debug == '1':
                    self.assertEqual(errors.getvalue().count('Traceback (most recent call last):'), 2)
                    self.assertIn('in broken', errors.getvalue())
                    self.assertIn('TypeError: first line\nsecond line', errors.getvalue())
                else:
                    self.assertEqual(errors.getvalue(), 'Andromeda Files Computer: first line second line\n')


class EmbedCheckTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with patch.dict(sys.modules, {'gi.repository.Nautilus': nautilus}), patch.object(gi, 'require_version'), \
                patch.dict(os.environ, {'ANDROMEDA_FILES_EMBED_CHECK': '0'}):
            script = runpy.run_path(str(ROOT / 'tools/files-embed-check.py'))
        cls.check = script['_Check']

    def start(self, steps):
        self.enterContext(patch.object(self.check, '_watch'))
        self.enterContext(redirect_stdout(io.StringIO()))
        with patch.object(self.check, '_steps', return_value=steps), patch.dict(os.environ, {'FILES_TEXT_SCALE': '1'}):
            check = self.check(Mock())
        self.addCleanup(lambda: check._finish() if not check.finished else None)
        return check

    def test_poll_observes_a_result_without_watched_signals(self):
        ready = Mock(return_value=False)
        next_step = Mock(return_value=False)

        def steps():
            yield 'async result', ready
            self.assertIsNone(GLib.MainContext.default().find_source_by_id(poll))
            yield 'next step', next_step

        check = self.start(steps())
        wait_for(lambda: ready.called)
        poll = check.poll
        self.assertTrue(poll)
        ready.return_value = True
        wait_for(lambda: next_step.called or check.finished)
        self.assertFalse(check.finished)
        self.assertNotEqual(check.poll, poll)
        next_step.return_value = True
        wait_for(lambda: check.finished)
        self.assertEqual((check.source, check.deadline, check.poll), (0, 0, 0))

    def test_step_expiry_cancels_poll(self):
        details = Mock(return_value='slot_uri=file:///tmp loading=False')

        def steps():
            yield 'unfinished', lambda: False, details

        with patch.object(GLib, 'timeout_add_seconds', side_effect=lambda _, tick: GLib.timeout_add(20, tick)):
            check = self.start(steps())
            wait_for(lambda: check.poll)
            poll = check.poll
            wait_for(lambda: check.finished)
        self.assertEqual((check.source, check.deadline, check.poll), (0, 0, 0))
        self.assertIsNone(GLib.MainContext.default().find_source_by_id(poll))
        details.assert_called_once_with()
        self.assertIn(details.return_value, sys.stdout.getvalue())

    def test_item_menu_check_uses_the_picked_rows_menu_entry_point(self):
        gtk = apps_page.Gtk
        steps = self.check._item_menu_click_steps
        for widget_type, selector in ((gtk.ColumnView, selectors.LIST_VIEW), (gtk.GridView, selectors.GRID_VIEW),
                                      (gtk.ListView, None)):
            with self.subTest(view=widget_type):
                window, root, row, stock, gesture = Mock(), Mock(), Mock(), Mock(), Mock(spec=gtk.GestureClick)
                label = Mock(get_parent=Mock(return_value=row), get_text=Mock(return_value='last.txt'),
                             get_mapped=Mock(return_value=True), get_width=Mock(return_value=16),
                             get_height=Mock(return_value=20))
                row.get_width.return_value, row.get_height.return_value = 100, 20
                row.compute_point.return_value = True, types.SimpleNamespace(x=398., y=854.)
                gesture.get_button.return_value = Gdk.BUTTON_SECONDARY
                row.observe_controllers.return_value = (gesture,)
                view = Mock(spec=widget_type)
                model = view.get_model.return_value
                model.get_item.return_value.get_name.return_value = 'last.txt'
                model.get_n_items.return_value = steps.__globals__['ITEM_MENU_ROWS']
                with (patch.dict(steps.__globals__, {'_descendants': Mock(return_value=(label,)),
                                                   'stock_item_uri': Mock(return_value='file:///tmp/last.txt')}),
                      patch.object(selectors, 'find', return_value=stock) as find):
                    click = steps(self.check, window, root, view, 'Test', gtk.PositionType.RIGHT)
                    self.assertTrue(next(click)[1]())
                    _, ready = next(click)
                    window.pick.return_value = None
                    self.assertFalse(ready())
                    window.pick.return_value = row
                    self.assertTrue(ready())
                    next(click)
                    click.close()
                    window.pick.assert_called_with(398., 854., gtk.PickFlags.DEFAULT)
                    if selector is None:
                        gesture.emit.assert_called_once_with('pressed', 1, 50., 10.)
                        model.select_item.assert_not_called()
                    else:
                        model.select_item.assert_called_once_with(model.get_n_items.return_value - 1, True)
                        find.assert_called_once_with(root, selector)
                        stock.emit.assert_called_once_with('popup-selection-context-menu', 50., 10., row)

    def test_screenshot_waits_for_allocation_and_a_painted_view(self):
        check, window, view, clock = Mock(), Mock(), Mock(), Mock()
        for widget in (window, view):
            widget.get_mapped.return_value = True
            widget.get_width.return_value, widget.get_height.return_value = 640, 480
        view.get_width.return_value = 0
        window.get_frame_clock.return_value = clock
        native = window.get_native.return_value
        queue_render = native.get_surface.return_value.queue_render
        render_texture = native.get_renderer.return_value.render_texture
        window_node = object()
        step = self.check._shot(check, window, 'Apps grid', Path('grid.png'), content=view)
        self.addCleanup(step.close)
        _, ready, details = next(step)

        with patch.dict(self.check._shot.__globals__, {'_render_node': Mock(side_effect=(
                None, window_node, None, window_node, object()))}) as script:
            self.assertFalse(ready())
            queue_render.assert_not_called()
            view.get_width.return_value = 640
            self.assertFalse(ready())
            queue_render.assert_called_once_with()
            clock_signal, after_paint = clock.connect.call_args.args
            self.assertEqual(clock_signal, 'after-paint')
            self.assertFalse(ready())
            script['_render_node'].assert_not_called()

            for frame in (1, 2):
                clock.get_frame_counter.return_value = frame
                after_paint(clock)
                self.assertFalse(ready())
                render_texture.assert_not_called()
            self.assertIn('frame=2, missing render node=Mock', details())
            clock.get_frame_counter.return_value = 3
            after_paint(clock)
            self.assertTrue(ready())
            self.assertIs(render_texture.call_args.args[0], window_node)
            render_texture.return_value.save_to_png.assert_called_once_with('grid.png')
        step.close()
        clock.disconnect.assert_called_once_with(clock.connect.return_value)


class ColumnsTest(unittest.TestCase):
    def test_location_eligibility(self):
        for uri, searching, expected in (
            (None, False, False),
            ('file:///', False, True),
            ('file:///home/me', True, False),
            ('smb://server/share/folder', False, True),
            ('mtp://phone/Internal%20storage', False, True),
            ('computer:///', False, False),
            ('x-nautilus-search:///1', False, False),
            ('recent:///', False, False),
            ('starred:///', False, False),
            ('trash:///', False, False),
            ('trash:///folder', False, True),
            ('network:///', False, False),
            ('x-network-view:///', False, False),
        ):
            with self.subTest(uri=uri, searching=searching):
                location = Gio.File.new_for_uri(uri) if uri is not None else None
                self.assertEqual(columns.eligible(location, searching), expected)

    def test_apps_location_is_excluded_from_columns(self):
        apps_file = Gio.File.new_for_path('/tmp/data/andromeda/Apps')
        location = Gio.File.new_for_uri('file:///tmp/data/andromeda/%41pps')
        self.assertFalse(columns.eligible(location, False, apps_file=apps_file))
        self.assertTrue(columns.eligible(apps_file.get_parent(), False, apps_file=apps_file))
        self.assertTrue(columns.eligible(Gio.File.new_for_path('/tmp/Apps'), False, apps_file=apps_file))

    def test_initial_chain_is_rooted_at_the_requested_location(self):
        for uri in ('file:///home/me', 'file:///home/me/Downloads', 'file:///mnt/disk/a',
                    'file:///usr/local', 'smb://host/share/a/b', 'trash:///folder/deep'):
            with self.subTest(uri=uri):
                path = columns.location_chain(Gio.File.new_for_uri(uri))
                self.assertEqual(tuple(folder.get_uri() for folder in path), (uri,))
        self.assertEqual(columns.location_chain(Gio.File.new_for_uri('starred:///')), ())

    def test_stock_navigation_roots_at_new_locations_and_columns_can_extend_its_chain(self):
        home = Gio.File.new_for_path('/home/me')
        a = home.get_child('a')
        b, other = a.get_child('b'), a.get_child('other')
        c = b.get_child('c')
        for source, destination, own, kept, path in (
            ((a, b, c), b, False, 2, (a, b)),
            ((a, b), c, False, 0, (c,)),
            ((a, b), other, False, 0, (other,)),
            ((a, b), home, False, 0, (home,)),
            ((a, b), b, False, 2, (a, b)),
            ((a, b), c, True, 2, (a, b, c)),
            ((a, b), other, True, 1, (a, other)),
            ((a, b, c), b, True, 2, (a, b)),
        ):
            with self.subTest(destination=destination.get_uri(), own=own):
                keep, result = columns.reconcile_chain(source, destination, own=own)
                self.assertEqual(keep, kept)
                self.assertEqual([folder.get_uri() for folder in result],
                                 [folder.get_uri() for folder in path])

    def test_renamed_paths_map_a_chain_and_its_descendants(self):
        root = Gio.File.new_for_path('/home/me')
        first = root.get_child('first')
        middle = first.get_child('middle')
        deepest = middle.get_child('deepest')
        chain = (first, middle, deepest)
        for old, new, expected in (
            (first, root.get_child('new'), ('new', 'new/middle', 'new/middle/deepest')),
            (middle, first.get_child('new'), ('first', 'first/new', 'first/new/deepest')),
            (deepest, middle.get_child('new'), ('first', 'first/middle', 'first/middle/new')),
        ):
            with self.subTest(old=old.get_basename()):
                result = columns.renamed_chain(chain, old, new)
                self.assertEqual(tuple(root.get_relative_path(folder) for folder in result), expected)
                self.assertTrue(columns.renamed_location(old, old, new).equal(new))
                self.assertTrue(columns.renamed_location(deepest, old, new).equal(result[-1]))
        descendants = columns.renamed_chain(chain[1:], first, root.get_child('new'))
        self.assertEqual(tuple(root.get_relative_path(folder) for folder in descendants),
                         ('new/middle', 'new/middle/deepest'))
        for old, new in ((root.get_child('unrelated'), root.get_child('new')),
                         (middle, root.get_child('moved'))):
            self.assertIsNone(columns.renamed_chain(chain, old, new))
            self.assertIsNone(columns.renamed_location(deepest, old, new))

    def test_column_history_classifies_jumps_and_keeps_nearest_entries_last(self):
        history = columns._ColumnHistory()
        snapshot = Mock(return_value=None)
        home = Gio.File.new_for_path('/home/me')
        locations = [home.get_child(name) for name in ('a', 'b', 'c', 'd', 'e')]
        entries = []
        for location in locations:
            history.observe(location, False, snapshot)
            self.assertEqual(history.direction, 'new')
            self.assertEqual(history.back, entries)
            entries.append(history.current)

        a, b, c, d, e = entries
        snapshot.reset_mock()
        history.observe(Gio.File.new_for_uri(b.location.get_uri()), False, snapshot)
        snapshot.assert_called_once_with(e.location)
        self.assertEqual((history.direction, history.back, history.current, history.forward),
                         ('back', [a], b, [e, d, c]))
        snapshot.reset_mock()
        for location in (b.location, Gio.File.new_for_uri('x-nautilus-search:///1'), None):
            history.observe(location, False, snapshot)
            self.assertEqual((history.direction, history.back, history.current, history.forward),
                             ('back', [a], b, [e, d, c]))
        snapshot.assert_not_called()

        history.observe(d.location, False, snapshot)
        self.assertEqual((history.direction, history.back, history.current, history.forward),
                         ('forward', [a, b, c], d, [e]))
        history.observe(home.get_child('new'), False, snapshot)
        self.assertEqual(history.direction, 'new')
        self.assertEqual(history.back, [a, b, c, d])
        self.assertEqual(history.forward, [])
        history.observe(c.location, True, snapshot)
        self.assertEqual(history.direction, 'new')
        self.assertEqual(history.back[2], c)
        self.assertIsNot(history.current, c)
        history.observe(c.location, False, snapshot)
        self.assertEqual(history.direction, 'new')

    def test_column_history_keeps_only_fifty_entries_in_either_direction(self):
        history = columns._ColumnHistory()
        home = Gio.File.new_for_path('/home/me')
        locations = [home.get_child(str(index)) for index in range(55)]
        snapshot = Mock(return_value=None)
        for location in locations:
            history.observe(location, False, snapshot)
        self.assertEqual([entry.location for entry in history.back], locations[4:-1])
        history.observe(locations[4], False, snapshot)
        self.assertEqual(history.direction, 'back')
        self.assertEqual(history.back, [])
        self.assertEqual([entry.location for entry in history.forward], locations[:4:-1])

    def test_slot_location_notification_rebuilds_and_claims_focus_for_stock_navigation(self):
        class Slot(GObject.Object):
            location = GObject.Property(type=Gio.File)

        root = Path(self.enterContext(TemporaryDirectory()))
        (root / 'parent' / 'old').mkdir(parents=True)
        (root / 'parent' / 'sibling').mkdir()
        home = Gio.File.new_for_path(str(root))
        parent = home.get_child('parent')
        old, sibling = parent.get_child('old'), parent.get_child('sibling')

        def make_column(directory, *_args, **_kwargs):
            return Mock(directory=directory)

        for own in (False, True):
            for selected, mapped in ((True, True), (False, True), (True, False)):
                with self.subTest(own=own, selected=selected, mapped=mapped):
                    slot = Slot(location=old)
                    state = columns.ColumnSlot(Mock(), Mock(), Mock())
                    state.settings.get.side_effect = {OPEN_FOLDERS_DOUBLE_CLICK_KEY: True}.get
                    state.slot = slot.weak_ref()
                    state.page, state.strip, state.stack, state.stock = Mock(), Mock(), Mock(), Mock()
                    state.actions = Mock(stock_selection=Mock(return_value=()))
                    state.page.get_root.return_value.get_focus.return_value = None
                    state.page.get_mapped.return_value = mapped
                    state.stack.return_value.get_visible_child.return_value = state.page
                    state.columns = [self._search_column(directory, state) for directory in
                                     (home, parent, sibling if own else old)]
                    previous = tuple(state.columns)
                    state.active = previous[-2] if own else previous[-1]
                    state.selected = selected
                    state.needs_location = state.needs_focus = False
                    state.selection_reveal_pending = False
                    state.navigation.observe(old)
                    if own:
                        state.navigation.sent = sibling
                    state.signals.connect(slot, 'notify::location', state._location_changed)
                    self.addCleanup(state.signals.clear)

                    state.scroller = Mock()
                    slot.props.location = sibling
                    state.queue.assert_called_once_with()
                    claims = []
                    with (patch.object(state, '_reveal'), patch.object(state, '_sync_preview'),
                          patch.object(state, '_focus', side_effect=lambda claim=False: claims.append(
                              (claim, state.active))),
                          patch.object(columns, '_Column', side_effect=make_column)):
                        state._sync_page(slot.props.location)
                    expected = (home, parent, sibling) if own else (sibling,)
                    self.assertEqual(tuple(directory.get_uri() for directory in state._directories()),
                                     tuple(directory.get_uri() for directory in expected))
                    if own:
                        # Our own selection keeps its columns, its active column, and focus where it is.
                        self.assertEqual(tuple(state.columns), previous)
                        self.assertIs(state.active, previous[-2])
                        self.assertEqual(claims, [])
                        self.assertFalse(state.needs_focus)
                        state.actions.stock_selection.assert_not_called()
                    else:
                        for column in previous:
                            column.stop.assert_called_once_with()
                        state.columns[-1].set_path.assert_called_once_with(None)
                        self.assertIs(state.active, state.columns[-1])
                        # The claim is made after the rebuild, and waits for a selected, mapped page.
                        shown = selected and mapped
                        self.assertEqual(claims, [(True, state.columns[-1])] if shown else [])
                        self.assertEqual(state.needs_focus, not shown)
                        self.assertEqual(state.actions.stock_selection.call_args_list, [call(sibling)] if shown else [])

    def _selection_reveal_fixture(self):
        state, old, _window = self._focus_fixture()
        state.settings.get.side_effect = lambda _key, default=False: default
        state.stack, state.stock = Mock(), Mock()
        state.stack.return_value.get_visible_child.return_value = state.page
        state._sync_preview = Mock(return_value=None)
        state._reveal = Mock()
        state._focus = Mock()
        state.actions = Mock()
        self.addCleanup(state.navigation.cancel)

        column, store = self._reveal_column(state, Gio.File.new_for_path('/home/me'))
        old.directory = column.directory.get_child('old')
        state.columns = [column, old]
        state.active = old
        state.navigation.observe(old.directory)
        location = Mock(get_property=Mock(return_value=column.directory), find_property=Mock(return_value=None))
        state.slot = lambda: location
        return state, column, store, location

    def _reveal_column(self, state, directory, column_type=columns._Column):
        column = column_type.__new__(column_type)
        column.directory, column.slot = directory, state
        column.widget, column.scroll = Mock(), Mock()
        column.list_view = Mock(get_state_flags=Mock(return_value=columns.Gtk.StateFlags.NORMAL))
        column.idle = 0
        column.path_name = column.pending_reveal = column.rename_names = None
        column.selecting = column.selection_dirty = False
        column.selected_names = column.user_names = frozenset()
        column.model_changes = 0
        column.created_name, column.created_timeout = None, 0
        column.directory_list = types.SimpleNamespace(loading=True, queries={}, infos={})
        column.filtered, column.sorted = (Mock(get_pending=Mock(return_value=0)) for _ in range(2))
        store = Gio.ListStore.new(Gio.FileInfo)
        column.signals = callbacks.Signals()
        column.selection = column._track_selection(store)
        column.signals.connect(column.selection, 'items-changed', column._queue_selection)
        self.addCleanup(column.signals.clear)
        self.addCleanup(column._clear_created_folder)
        self.addCleanup(column.flush_selection)
        return column, store

    @staticmethod
    def _reveal_info(name, file_type=Gio.FileType.REGULAR):
        info = Gio.FileInfo()
        info.set_name(name)
        info.set_file_type(file_type)
        return info

    def test_stock_reveal_scans_once_after_settle_and_survives_a_row_refresh(self):
        state, column, store, slot = self._selection_reveal_fixture()
        state.selection_reveal_pending = False
        state.actions.stock_selection.side_effect = (None, ('first', 'last', 'hidden'))
        state._location_changed(slot, None)
        state._sync_page(column.directory)
        self.assertEqual(state.columns, [column])
        self.assertTrue(state.selection_reveal_pending)
        self.assertEqual(state.actions.mock_calls[:2], [call.stock_selection(column.directory), call.sync()])

        first, last, hidden = (self._reveal_info(name) for name in ('first', 'last', 'hidden'))
        store.append(first)
        column.selecting = True
        column.selection.select_item(0, True)
        column.selected_names = frozenset({'first'})
        column.selecting = False
        state._sync_page(column.directory)
        self.assertFalse(state.selection_reveal_pending)
        self.assertEqual(column.selected(), (first,))
        refreshed = self._reveal_info('first')
        visits = []

        def rows(model):
            for index in range(model.get_n_items()):
                info = model.get_item(index)
                visits.append(info)
                yield info

        with (patch.object(type(column.selection), '__iter__', rows, create=True),
              patch.object(state, 'selection_revealed', wraps=state.selection_revealed) as revealed):
            store.splice(0, 1, [refreshed])
            wait_for(lambda: not column.idle)
            self.assertFalse(column.selection_dirty)
            self.assertEqual(column.selected(), ())
            self.assertEqual(column.pending_reveal[0], {'first', 'last', 'hidden'})
            self.assertEqual(visits, [])

            column.directory_list.loading = False
            column.filtered.get_pending.return_value = 1
            column._queue_reveal()
            wait_for(lambda: not column.idle)
            self.assertEqual(visits, [])
            column.filtered.get_pending.return_value = 0
            column.sorted.get_pending.return_value = 1
            column.list_view.get_state_flags.return_value = columns.Gtk.StateFlags.FOCUS_WITHIN
            store.insert(0, last)
            wait_for(lambda: not column.idle)
            self.assertEqual(column.selected(), ())
            self.assertEqual(visits, [])
            revealed.assert_not_called()

            column.sorted.get_pending.return_value = 0
            column._queue_reveal()
            wait_for(lambda: not column.idle)
            self.assertIsNone(column.pending_reveal)
            self.assertEqual(visits, [last, refreshed])
            self.assertEqual(column.selected_names, {'first', 'last'})
            column.list_view.scroll_to.assert_called_once_with(0, columns.Gtk.ListScrollFlags.FOCUS, None)
            self.assertIsNone(state.navigation.target)
            store.append(hidden)
            wait_for(lambda: not column.idle)
            self.assertEqual(column.selected(), (last, refreshed))
            self.assertEqual(visits, [last, refreshed])
            revealed.assert_called_once_with(column, keep_chain=False)

    def test_stock_reveal_drops_parent_selection_during_column_navigation(self):
        state, child, store, _slot = self._selection_reveal_fixture()
        location = child.directory
        parent = Mock(directory=location, path_name='child')
        child.directory = location.get_child('child')
        state.columns = [parent, child]
        state.active = child
        state.needs_location = state.needs_focus = False
        state.navigation.observe(location)
        state.navigation.request(child.directory)
        child.directory_list.loading = False
        store.append(self._reveal_info('report.txt'))
        state.actions.stock_selection.return_value = ('report.txt',)

        state.stock_selection_changed()
        state._sync_page(location)

        state.actions.stock_selection.assert_called_once_with(location)
        self.assertFalse(state.selection_reveal_pending)
        self.assertIsNone(child.pending_reveal)
        self.assertEqual(child.selected(), ())
        parent.reveal.assert_not_called()
        self.assertEqual(state.columns, [parent, child])
        self.assertTrue(state.navigation.target.equal(child.directory))

    def test_user_selection_cancels_a_reveal_waiting_for_stock_or_column_rows(self):
        for names in (None, ('to-reveal',)):
            with self.subTest(stock_selection=names):
                state, column, store, slot = self._selection_reveal_fixture()
                state.actions.stock_selection.return_value = names
                state._location_changed(slot, None)
                state._sync_page(column.directory)
                manual = self._reveal_info('manual')
                store.append(manual)
                column.selection.select_item(0, True)
                state.actions.stock_selection.reset_mock()
                state._sync_page(column.directory)
                state.actions.stock_selection.assert_not_called()
                store.append(self._reveal_info('to-reveal'))
                wait_for(lambda: not column.idle)
                self.assertIsNone(column.pending_reveal)
                self.assertEqual(column.selected(), (manual,))

    def test_came_from_folder_is_only_revealed_with_double_click_opening(self):
        for double_click, ancestor in product((False, True), repeat=2):
            with self.subTest(double_click=double_click, ancestor=ancestor):
                state, column, store, slot = self._selection_reveal_fixture()
                old = state.active.directory
                state.navigation.observe(old.get_child('descendant') if ancestor else old)
                state.settings.get.side_effect = lambda key, default=False: (
                    double_click if key == OPEN_FOLDERS_DOUBLE_CLICK_KEY else default)
                state.actions.stock_selection.return_value = ('old',)
                column.directory_list.loading = False
                info = self._reveal_info('old', Gio.FileType.DIRECTORY)
                store.append(info)
                state._location_changed(slot, None)
                state._sync_page(column.directory)
                wait_for(lambda: not column.idle)
                self.assertFalse(state.selection_reveal_pending)
                self.assertEqual(column.selected(), (info,) if double_click else ())
                self.assertEqual(state.columns, [column])
                self.assertIsNone(state.navigation.target)

    def test_first_page_sync_reveals_files_without_opening_folders(self):
        for file_type, double_click, selected in (
            (Gio.FileType.REGULAR, False, True),
            (Gio.FileType.DIRECTORY, False, False),
            (Gio.FileType.DIRECTORY, True, True),
        ):
            with self.subTest(file_type=file_type, double_click=double_click):
                state, column, store, _slot = self._selection_reveal_fixture()
                state.navigation.confirmed = None
                state.settings.get.side_effect = lambda key, default=False: (
                    double_click if key == OPEN_FOLDERS_DOUBLE_CLICK_KEY else default)
                state.actions.stock_selection.return_value = ('item',)
                column.directory_list.loading = False
                info = self._reveal_info('item', file_type)
                store.append(info)
                state._sync_page(column.directory)
                self.assertEqual(column.selected(), (info,) if selected else ())
                self.assertEqual(state.columns, [column])
                self.assertIsNone(state.navigation.target)

    def test_suppressed_same_folder_reveal_clears_existing_selection(self):
        state, column, store, _slot = self._selection_reveal_fixture()
        location = column.directory
        state.columns = [column]
        state.active = column
        state.navigation.observe(location)
        state.needs_location = state.needs_focus = False
        column.directory_list.loading = False
        folder = self._reveal_info('folder', Gio.FileType.DIRECTORY)
        report = self._reveal_info('report.txt')
        store.splice(0, 0, [folder, report])
        column.selection.select_range(0, 2, True)
        column.flush_selection()
        self.assertEqual(column.selected(), (folder, report))
        state.actions.stock_selection.return_value = ('folder',)

        with patch.object(state, 'selection_revealed', wraps=state.selection_revealed) as revealed:
            state.stock_selection_changed()
            state._sync_page(location)

            self.assertEqual(column.selected(), ())
            self.assertEqual(column.selected_names, frozenset())
            self.assertFalse(column.selection_dirty)
            revealed.assert_called_once_with(column, keep_chain=False)
            self.assertEqual(state.columns, [column])
            self.assertIsNone(state.navigation.target)

            revealed.reset_mock()
            state.stock_selection_changed()
            state._sync_page(location)
            revealed.assert_not_called()

    def test_stock_navigation_from_starred_opens_a_selected_folder_in_single_click_mode(self):
        state, column, store, _slot = self._selection_reveal_fixture()
        state.navigation.observe(Gio.File.new_for_uri('starred:///'))
        state._observe_location(column.directory)
        state.actions.stock_selection.return_value = ('folder',)
        column.directory_list.loading = False
        folder = self._reveal_info('folder', Gio.FileType.DIRECTORY)
        store.append(folder)
        child = Mock(directory=column.directory.get_child('folder'))
        with patch.object(columns, '_Column', return_value=child):
            state._sync_page(column.directory)
        self.assertEqual(column.selected(), (folder,))
        self.assertEqual(state.columns, [column, child])
        self.assertTrue(state.navigation.target.equal(child.directory))

    def test_same_location_stock_reveal_handles_reload_and_direct_selection(self):
        class StockView(GObject.Object):
            location = GObject.Property(type=Gio.File)
            loading = GObject.Property(type=bool, default=False)

        class StockFile(GObject.Object):
            location = GObject.Property(type=Gio.File)

            def get_location(self):
                return self.location

            def get_uri(self):
                return self.location.get_uri()

        class StockItem(GObject.Object):
            file = GObject.Property(type=StockFile)

        for reload, own in ((False, False), (True, False), (True, True)):
            with self.subTest(reload=reload, own=own):
                state, column, store, slot = self._selection_reveal_fixture()
                location = column.directory
                state.columns = [column]
                state.active = column
                state.needs_location = state.needs_focus = state.selection_reveal_pending = False
                column.directory_list.loading = False
                original, target = (self._reveal_info(name) for name in ('original', 'target'))
                store.splice(0, 0, [original, target])
                view = StockView(location=location)
                items = Gio.ListStore.new(StockItem)
                for info in (original, target):
                    items.append(StockItem(file=StockFile(location=location.get_child(info.get_name()))))
                model = columns.Gtk.MultiSelection(model=items)
                actions = self._column_actions(state)
                self.addCleanup(actions.stop)
                state.navigation.confirmed = location
                with (patch.object(column_actions.ui, 'find', side_effect=lambda _root, selector: (
                          view if selector == selectors.FILES_VIEW else None)),
                      patch.object(column_actions, 'stock_selection_model', return_value=model),
                      patch.object(actions, 'stock_selection', wraps=actions.stock_selection) as read):
                    column.selection.select_item(0, True)
                    column.flush_selection()
                    state._sync_page(location)
                    self.assertTrue(model.is_selected(0))
                    self.assertFalse(state.selection_reveal_pending)

                    if own:
                        # The local chain is already at the parent when the slot acknowledges its open.
                        column.directory_list.loading = True
                        column.reveal(location, ('target',), None)
                        state.navigation.confirmed = location.get_child('old')
                        state.navigation.sent = location
                        with view.freeze_notify():
                            view.props.loading = True
                            state._location_changed(slot, None)
                        self.assertIsNone(column.pending_reveal)
                        column.directory_list.loading = False
                    elif reload:
                        view.props.loading = True
                    if reload:
                        state._sync_page(location)
                        self.assertEqual(read.called, not own)
                        read.reset_mock()
                    model.select_item(1, True)
                    if reload:
                        view.props.loading = False
                    state._sync_page(location)
                    if own:
                        read.assert_not_called()
                        self.assertEqual(column.selected(), (original,))
                        self.assertTrue(model.is_selected(0))
                        # A later stock load at that same parent is independent of our acknowledgment.
                        view.props.loading = True
                        model.select_item(1, True)
                        view.props.loading = False
                        state._sync_page(location)
                    read.assert_called_once_with(location)
                    self.assertEqual(column.selected(), (target,))
                    self.assertTrue(model.is_selected(1))

                    read.reset_mock()
                    column.selection.select_item(0, True)
                    column.flush_selection()
                    state._sync_page(location)
                    self.assertTrue(model.is_selected(0))
                    self.assertFalse(state.selection_reveal_pending)
                    read.assert_not_called()

    def _focus_fixture(self):
        gtk = columns.Gtk
        state = columns.ColumnSlot(Mock(), Mock(), Mock())
        window = Mock(spec=gtk.Window)
        window.get_parent.return_value = None
        window.get_focus.return_value = None
        state.page, state.strip = Mock(), Mock()
        state.page.get_root.return_value = window
        # A bare Mock's get_parent() never returns None, so focus_can_move() would walk up forever.
        state.page.get_parent.return_value = window
        state.strip.get_parent.return_value = state.page
        state.page.get_mapped.return_value = True
        state.selected = True
        column = Mock()
        column.list_view.get_parent.return_value = state.page
        column.list_view.get_mapped.return_value = True
        column.selection.get_n_items.return_value = 4
        column.selection.get_selection.return_value = gtk.Bitset.new_empty()
        state.active, state.columns = column, [column]

        def cancel():
            if state.focus_idle:
                GLib.source_remove(state.focus_idle)

        self.addCleanup(cancel)
        return state, column, window

    @staticmethod
    def _widget(spec, parent, *inside, **attributes):
        return Mock(spec=spec, get_parent=Mock(return_value=parent),
                    is_ancestor=Mock(side_effect=lambda ancestor: ancestor in inside), **attributes)

    def test_operation_shortcuts_require_focus_in_the_active_list(self):
        state, column, window = self._focus_fixture()
        gtk = columns.Gtk
        view = column.list_view
        row = self._widget(gtk.Widget, view, view, state.page)
        text = self._widget(gtk.TextView, state.page, state.page, get_editable=Mock(return_value=False))
        button = self._widget(gtk.Button, state.page, state.page)
        popup = self._widget(gtk.Popover, row, row, view, state.page)
        state.actions = Mock()
        for name in column_actions._SHORTCUTS.values():
            with self.subTest(shortcut=name):
                for focus in (text, button, popup):
                    state.actions.reset_mock()
                    window.get_focus.return_value = focus
                    self.assertIs(state.operation_shortcut(state.page, None, name), False)
                    state.actions.perform.assert_not_called()
                for focus in (row, view, state.page, None):
                    state.actions.reset_mock()
                    window.get_focus.return_value = focus
                    self.assertIs(state.operation_shortcut(state.page, None, name), True)
                    state.actions.perform.assert_called_once_with(column, name)

    def test_focus_belongs_to_the_active_column_unless_it_is_in_use_elsewhere(self):
        gtk = columns.Gtk
        for name, claim, mapped, expected in (
            # Focus that is nowhere or parked on the page is always ours.
            ('none', False, True, 'list'), ('none', False, False, 'page'),
            ('page', False, True, 'list'), ('page', True, False, 'page'),
            # A loaded column never takes focus from another widget by itself.
            ('button', False, True, None), ('other column', False, True, None), ('preview', False, True, None),
            # Showing the page, selecting its tab, a stock navigation and Left/Right claim it.
            ('button', True, True, 'list'), ('button', True, False, 'page'),
            ('other column', True, True, 'list'), ('preview', True, True, 'list'),
            ('hidden tab row', True, False, 'page'),
            # It is already in the active column.
            ('row', True, True, None), ('list', True, True, None),
            # Typed text and popups keep focus, as they do for stock navigation.
            ('text', True, True, None), ('entry child', True, True, None), ('popover item', True, True, None),
        ):
            with self.subTest(focus=name, claim=claim, mapped=mapped):
                state, column, window = self._focus_fixture()
                page, view = state.page, column.list_view
                view.get_mapped.return_value = mapped
                entry = self._widget(gtk.Entry, window, get_editable=Mock(return_value=True))
                popover = self._widget(gtk.Popover, window)
                window.get_focus.return_value = {
                    'none': None,
                    'page': page,
                    'list': view,
                    'row': self._widget(gtk.Widget, view, view, page),
                    'other column': self._widget(gtk.Widget, page, page),
                    'preview': self._widget(gtk.TextView, page, page, get_editable=Mock(return_value=False)),
                    'button': self._widget(gtk.Button, window),
                    'hidden tab row': self._widget(gtk.Widget, window),
                    'text': self._widget(gtk.Text, entry, entry, get_editable=Mock(return_value=True)),
                    'entry child': self._widget(gtk.Widget, entry, entry),
                    'popover item': self._widget(gtk.Button, popover, popover),
                }[name]
                state._focus(claim)
                self.assertEqual(view.grab_focus.called, expected == 'list')
                self.assertEqual(page.grab_focus.called, expected == 'page')

    def test_focus_enters_the_list_at_its_selected_or_first_row(self):
        for size, selected, position in ((4, None, 0), (4, 3, 3), (0, None, None)):
            with self.subTest(size=size, selected=selected):
                state, column, _window = self._focus_fixture()
                column.selection.get_n_items.return_value = size
                if selected is not None:
                    column.selection.get_selection.return_value = columns.Gtk.Bitset.new_range(selected, 1)
                state._focus()
                expected = [call.grab_focus()]
                if position is not None:
                    expected.insert(0, call.scroll_to(position, columns.Gtk.ListScrollFlags.FOCUS, None))
                self.assertEqual([item for item in column.list_view.method_calls if item != call.get_mapped()],
                                 expected)

    def test_focus_stays_put_while_the_page_is_hidden_or_its_tab_is_not_selected(self):
        for selected, mapped in ((False, True), (True, False)):
            with self.subTest(selected=selected, mapped=mapped):
                state, column, _window = self._focus_fixture()
                state.selected = selected
                state.page.get_mapped.return_value = mapped
                state._focus(claim=True)
                column.list_view.grab_focus.assert_not_called()
                state.page.grab_focus.assert_not_called()

    def test_showing_the_page_or_selecting_its_tab_owes_one_claim(self):
        state, _column, _window = self._focus_fixture()
        state.needs_focus = False
        state._mapped(state.page)
        self.assertTrue(state.needs_focus)
        state.queue.assert_called_once_with()

        state = columns.ColumnSlot(Mock(), Mock(), Mock())
        state.failed = True  # Stop after recording the selection.
        for was, selected, owed in ((False, True, True), (True, True, False), (True, False, False)):
            with self.subTest(was=was, selected=selected):
                state.selected, state.needs_focus = was, False
                state.sync(Mock(), Mock(), True, True, selected)
                self.assertEqual(state.needs_focus, owed)

    def test_loaded_active_column_takes_parked_focus_after_its_list_maps(self):
        state, column, window = self._focus_fixture()
        view = column.list_view
        view.get_mapped.return_value = False
        window.get_focus.return_value = self._widget(columns.Gtk.Button, window)
        state._focus(claim=True)
        state.page.grab_focus.assert_called_once_with()
        view.grab_focus.assert_not_called()
        window.get_focus.return_value = state.page

        other = Mock()
        state.columns.insert(0, other)
        state.column_mapped(other)
        self.assertEqual(state.focus_idle, 0)

        view.get_mapped.return_value = True
        state.column_mapped(column)
        source = state.focus_idle
        self.assertNotEqual(source, 0)
        state.column_mapped(column)
        self.assertEqual(state.focus_idle, source)
        # The map handler itself leaves focus alone.
        view.grab_focus.assert_not_called()
        wait_for(lambda: not state.focus_idle)
        view.grab_focus.assert_called_once_with()

        # A later map, such as a refilled list, leaves focus that the user moved elsewhere.
        view.grab_focus.reset_mock()
        window.get_focus.return_value = self._widget(columns.Gtk.Button, window)
        state.column_mapped(column)
        wait_for(lambda: not state.focus_idle)
        view.grab_focus.assert_not_called()

    def test_removing_the_focused_column_parks_focus_on_the_page_first(self):
        state, column, window = self._focus_fixture()
        page, strip = state.page, state.strip
        order = Mock()
        order.attach_mock(page.grab_focus, 'park')
        order.attach_mock(strip.remove, 'remove')
        kept, dropped = Mock(), Mock()
        window.get_focus.return_value = self._widget(columns.Gtk.Widget, dropped, dropped)

        state._remove(kept)
        self.assertEqual(order.mock_calls, [call.remove(kept)])
        self.assertEqual(state.focus_idle, 0)

        order.reset_mock()
        state._remove(dropped)
        self.assertEqual(order.mock_calls, [call.park(), call.remove(dropped)])
        # The queued attempt uses whichever column is active by then.
        self.assertNotEqual(state.focus_idle, 0)
        replacement = Mock()
        replacement.list_view.get_mapped.return_value = True
        replacement.selection.get_n_items.return_value = 0
        state.active = replacement
        window.get_focus.return_value = page
        wait_for(lambda: not state.focus_idle)
        replacement.list_view.grab_focus.assert_called_once_with()
        column.list_view.grab_focus.assert_not_called()

    def test_dropping_the_focused_column_parks_focus_before_its_rows_go(self):
        state, column, window = self._focus_fixture()
        row = self._widget(columns.Gtk.Widget, column.widget, column.widget)
        window.get_focus.return_value = row
        # GTK keeps a removed row as the window focus, with no parent, until the next frame.
        column.stop.side_effect = lambda: row.is_ancestor.configure_mock(side_effect=lambda _ancestor: False)
        state._set_chain(0, ())
        state.page.grab_focus.assert_called_once_with()
        self.assertNotEqual(state.focus_idle, 0)
        state.strip.remove.assert_called_once_with(column.widget)

    def test_suspending_cancels_a_queued_focus_attempt(self):
        state, column, window = self._focus_fixture()
        state.stack, state.stock = Mock(return_value=None), Mock(return_value=None)
        state.preview, state.preview_frame = Mock(), Mock(get_parent=Mock(return_value=None))
        window.get_focus.return_value = self._widget(columns.Gtk.Widget, column.widget, column.widget)
        state._suspend()
        state.page.grab_focus.assert_called_once_with()
        self.assertEqual(state.focus_idle, 0)
        self.assertTrue(state.needs_focus)
        self.assertEqual(state.columns, [])

    @staticmethod
    def _search_column(directory, state):
        return Mock(directory=directory, selected=Mock(return_value=()), rename_names=None, pending_reveal=None,
                    directory_list=Mock(infos={}), widget=Mock(get_parent=Mock(return_value=state.strip)))

    def _search_fixture(self, home=None):
        state, _column, _window = self._focus_fixture()
        home = home or Gio.File.new_for_path('/home/me')
        documents = home.get_child('Documents')
        path = (home, documents, documents.get_child('Projects'))
        state.columns = [self._search_column(directory, state) for directory in path]
        state.active = state.columns[1]
        state.columns[-1].selected.return_value = tuple(
            self._reveal_info(name) for name in ('saved', 'missing'))
        state._observe_location(path[-1])
        state.needs_focus = state.needs_location = False
        state.settings.get.side_effect = lambda _key, default=False: default
        state._sync_preview = Mock()
        state._focus = Mock()
        state.actions = Mock(stock_selection=Mock(return_value=()))
        state.preview_frame, state.scroller, state.viewport = Mock(), Mock(), Mock()
        state.scroller.get_hadjustment.return_value.get_value.return_value = 240
        state.page.add_tick_callback.return_value = 11

        stack = FakeStack()
        slot = fake_slot(stack)
        stock = stack.get_first_child()
        stock.get_can_focus, stock.set_can_focus = Mock(return_value=True), Mock()
        state.stock_can_focus = True
        state.stack, state.slot, state.stock = stack.weak_ref(), slot.weak_ref(), stock.weak_ref()
        state.page.get_parent.return_value = stack
        stack.add_named(state.page, columns.PAGE_NAME)
        stack.set_visible_child(state.page)
        state.signals.connect(slot, 'notify::location', state._location_changed)
        self.addCleanup(state.stop)

        def sync(searching, location=None, *, enabled=True, active=True, loading=False, notify_first=True):
            slot._properties[selectors.SEARCH_VISIBLE] = searching
            slot._properties[selectors.ALLOW_STOP] = loading
            if location is not None:
                slot._properties[selectors.LOCATION] = location
                if notify_first:
                    slot.emit('notify::location', None)
            browsable = state.sync(slot, stack, enabled, active, selected=True)
            if location is not None and not notify_first:
                slot.emit('notify::location', None)
            return browsable

        slot._properties[selectors.LOCATION] = path[-1]
        return state, stack, path, sync

    def test_search_suspend_only_saves_existing_eligible_columns(self):
        for searching, uri, has_chain in ((True, None, True), (False, COMPUTER_URI, True),
                                          (True, 'recent:///', True), (True, None, False)):
            with self.subTest(searching=searching, uri=uri, has_chain=has_chain):
                state, stack, path, sync = self._search_fixture()
                if not has_chain:
                    state._set_chain(0, ())
                location = Gio.File.new_for_uri(uri) if uri else None
                self.assertFalse(sync(searching, location))
                self.assertIs(stack.get_visible_child(), stack.get_first_child())
                self.assertEqual(state.columns, [])
                saved = state.search_snapshot
                if searching and uri is None and has_chain:
                    self.assertEqual(saved.path, path)
                    self.assertEqual(saved.active_index, 1)
                    self.assertEqual(saved.names, ('saved', 'missing'))
                    self.assertEqual(saved.offset, 240)
                    self.assertEqual(state.history.current.snapshot, saved)
                    self.assertFalse(sync(True, Gio.File.new_for_uri('x-nautilus-search:///1')))
                    self.assertIs(state.search_snapshot, saved)
                else:
                    self.assertIsNone(saved)

        stack = FakeStack()
        slot = fake_slot(stack)
        slot._properties.update({
            selectors.LOCATION: Gio.File.new_for_path('/home/me'),
            selectors.SEARCH_VISIBLE: True,
        })
        state = columns.ColumnSlot(Mock(), Mock(), Mock())
        self.assertFalse(state.sync(slot, stack, True, True, selected=True))
        self.assertIsNone(state.search_snapshot)

    def test_column_history_saves_only_on_a_stock_leave_with_columns(self):
        for own, has_chain in ((False, True), (True, True), (False, False)):
            with self.subTest(own=own, has_chain=has_chain):
                state, _stack, path, sync = self._search_fixture()
                if not has_chain:
                    state._set_chain(0, ())
                state.active = None
                entry = state.history.current
                destination = (path[-1].get_child('child') if own else Gio.File.new_for_uri('recent:///'))
                if own:
                    state.navigation.sent = destination
                    entry.snapshot = state._snapshot_for(entry.location)
                sync(False, destination)
                self.assertIs(state.history.back[-1], entry)
                if not own and has_chain:
                    self.assertEqual(entry.snapshot, columns._ColumnSnapshot(path, 2, ('saved', 'missing'), 240))
                else:
                    self.assertIsNone(entry.snapshot)

    def test_column_history_tracks_stock_pages_before_columns_are_built(self):
        stack = FakeStack()
        slot = fake_slot(stack)
        state = columns.ColumnSlot(Mock(), Mock(), Mock())
        self.addCleanup(state.stop)
        self.assertFalse(state.sync(slot, stack, True, True, selected=True))
        original = state.history.current
        recent = Gio.File.new_for_uri('recent:///')
        slot._properties[selectors.LOCATION] = recent
        slot.emit('notify::location', None)
        self.assertIsNone(state.page)
        self.assertEqual(state.history.current.location, recent)
        self.assertEqual(state.history.back, [original])

    def test_column_history_rebuilds_a_saved_chain_on_back_and_forward(self):
        state, _stack, path, sync = self._search_fixture()
        recent = Gio.File.new_for_uri('recent:///')
        downloads = path[0].get_child('Downloads')
        with patch.object(columns, '_Column', side_effect=self._search_column):
            self.assertFalse(sync(False, recent))
            self.assertEqual(state.columns, [])
            self.assertTrue(sync(False, path[-1]))
            self.assertEqual(state.history.direction, 'back')
            self.assertEqual(state._directories(), path)
            self.assertIs(state.active, state.columns[1])
            self.assertEqual(state.reveal_offset, 240)
            state.columns[-1].reveal.assert_called_once_with(path[-1], ('saved', 'missing'), None, keep_chain=True)
            self.assertIsNone(state.history.current.snapshot)
            self.assertFalse(sync(False, recent))
            self.assertEqual(state.history.direction, 'forward')

            # A stock jump from Recent to Downloads is a new step. Going Back to Recent
            # saves Downloads, and Forward restores it using the stock selection.
            self.assertTrue(sync(False, downloads))
            self.assertEqual(state.history.direction, 'new')
            self.assertEqual(state._directories(), (downloads,))
            self.assertIsNone(state.reveal_offset)
            state.columns[-1].selected.return_value = (self._reveal_info('download'),)
            self.assertFalse(sync(False, recent))
            state.actions.stock_selection.return_value = ('stock',)
            self.assertTrue(sync(False, downloads))
            self.assertEqual(state.history.direction, 'forward')
            self.assertEqual(state._directories(), (downloads,))
            state.columns[-1].reveal.assert_called_once_with(downloads, ('stock',), None, keep_chain=True)
            self.assertIsNone(state.history.current.snapshot)

    def test_column_history_saves_the_parent_of_an_unconfirmed_drill_down(self):
        state, _stack, path, sync = self._search_fixture()
        parent = path[-1]
        child = parent.get_child('child')
        folder = self._reveal_info('child', Gio.FileType.DIRECTORY)
        state.navigation.open_location = Mock(return_value=True)
        with patch.object(columns, '_Column', side_effect=self._search_column):
            state.activate(state.columns[-1], folder)
            state.navigation.flush()
            self.assertEqual(state._directories()[:-1], path)
            self.assertTrue(state.columns[-1].directory.equal(child))
            self.assertIs(state.active, state.columns[-1])
            self.assertTrue(child.equal(state.navigation.sent))
            self.assertEqual(state.history.current.location, parent)

            self.assertFalse(sync(False, Gio.File.new_for_uri('recent:///')))
            self.assertEqual(state.history.back[-1].snapshot, columns._ColumnSnapshot(path, 2, ('child',), 240))
            self.assertTrue(sync(False, parent))
            self.assertEqual(state.history.direction, 'back')
            self.assertEqual(state._directories(), path)
            self.assertIs(state.active, state.columns[-1])
            state.columns[-1].reveal.assert_called_once_with(parent, ('child',), None, keep_chain=True)

    def test_column_history_resaves_pending_selection_and_offset_on_forward(self):
        for notify_first in (True, False):
            with self.subTest(notify_first=notify_first):
                state, _stack, path, sync = self._search_fixture()
                recent = Gio.File.new_for_uri('recent:///')
                self.assertFalse(sync(False, recent))
                saved = state.history.back[-1].snapshot
                state.actions.stock_selection.return_value = None
                with patch.object(columns, '_Column', side_effect=self._search_column):
                    self.assertTrue(sync(False, path[-1], loading=True))
                    self.assertIsNone(state.history.current.snapshot)
                    self.assertTrue(state.selection_reveal_pending)
                    self.assertEqual(state.columns[-1].selected(), ())
                    state.scroller.get_hadjustment.return_value.get_value.return_value = 0

                    self.assertFalse(sync(False, recent, notify_first=notify_first))
                    self.assertEqual(state.history.direction, 'forward')
                    self.assertEqual(state.history.back[-1].snapshot, saved)
                    state.actions.stock_selection.return_value = ()
                    self.assertTrue(sync(False, path[-1]))
                    self.assertEqual(state._directories(), path)
                    self.assertEqual(state.reveal_offset, 240)
                    state.columns[-1].reveal.assert_called_once_with(
                        path[-1], ('saved', 'missing'), None, keep_chain=True)

    def test_column_history_resaves_names_after_they_reach_a_loading_column(self):
        state, _stack, path, sync = self._search_fixture()
        recent = Gio.File.new_for_uri('recent:///')
        state.columns[-1].selected.return_value = (self._reveal_info('saved'),)
        self.assertFalse(sync(False, recent))

        def make_column(directory, state):
            if not directory.equal(path[-1]):
                return self._search_column(directory, state)
            column, _store = self._reveal_column(state, directory)
            column.stop = Mock()
            return column

        with patch.object(columns, '_Column', side_effect=make_column):
            self.assertTrue(sync(False, path[-1]))
            column = state.columns[-1]
            self.assertFalse(state.selection_reveal_pending)
            column._renamed('saved', 'renamed')
            self.assertEqual(column.pending_reveal, (frozenset({'renamed'}), None, True))
            self.assertIsNone(column.rename_names)
            self.assertEqual(column.selected(), ())

            self.assertFalse(sync(False, recent))
            self.assertEqual(state.history.back[-1].snapshot.names, ('renamed',))
            self.assertTrue(sync(False, path[-1]))
            restored = state.columns[-1]
            self.assertEqual(restored.pending_reveal[0], {'renamed'})
            info = self._reveal_info('renamed')
            restored.selection.get_model().append(info)
            restored.directory_list.loading = False
            restored.flush_selection()
            self.assertEqual(restored.selected(), (info,))

    def test_column_history_restores_after_sync_suspends_before_location_notify(self):
        state, _stack, path, sync = self._search_fixture()
        entry = state.history.current
        self.assertFalse(sync(False, Gio.File.new_for_uri('recent:///'), notify_first=False))
        self.assertEqual(state.columns, [])
        self.assertIs(state.history.back[-1], entry)
        self.assertEqual(entry.snapshot, columns._ColumnSnapshot(path, 1, ('saved', 'missing'), 240))

        with patch.object(columns, '_Column', side_effect=self._search_column):
            self.assertTrue(sync(False, path[-1]))
        self.assertEqual(state.history.direction, 'back')
        self.assertEqual(state._directories(), path)
        self.assertIs(state.active, state.columns[1])
        self.assertEqual(state.reveal_offset, 240)
        state.columns[-1].reveal.assert_called_once_with(path[-1], ('saved', 'missing'), None, keep_chain=True)

    def test_column_history_ignores_a_snapshot_for_a_different_folder(self):
        state, _stack, path, sync = self._search_fixture()
        sync(False, Gio.File.new_for_uri('recent:///'))
        state.history.back[-1].snapshot = columns._ColumnSnapshot(path[:-1], 0, ('wrong',), 200)
        with patch.object(columns, '_Column', side_effect=self._search_column):
            sync(False, path[-1])
        self.assertEqual(state.history.direction, 'back')
        self.assertEqual(state._directories(), (path[-1],))
        self.assertIsNone(state.reveal_offset)

    def test_column_history_truncates_when_the_destination_is_already_in_the_chain(self):
        state, _stack, path, sync = self._search_fixture()
        saved = columns._ColumnSnapshot(path[1:-1], 0, ('wrong',), 200)
        state.history.back.append(columns._HistoryEntry(path[1], saved))
        kept = state.columns[:2]
        self.assertTrue(sync(False, path[1]))
        self.assertEqual(state.history.direction, 'back')
        self.assertEqual(state.columns, kept)
        self.assertIs(state.active, kept[-1])
        self.assertIsNone(state.reveal_offset)

    def test_back_after_properties_in_two_ancestors_restores_the_full_chain(self):
        state, _stack, path, sync = self._search_fixture()

        def make_column(directory, state):
            column = self._search_column(directory, state)
            info = self._reveal_info('notes.txt')
            column.operation_selection.return_value = ((info,), (directory.get_child('notes.txt'),), False)
            return column

        state.columns = [make_column(directory, state) for directory in path]
        original_chain = list(state.columns)
        state.columns[-1].selected.return_value = (self._reveal_info('saved'),)
        state.navigation.open_location = Mock(return_value=True)
        actions = self._column_actions(state)
        with (patch.object(columns, '_Column', side_effect=make_column),
              patch.object(actions, '_sync_view'), patch.object(actions, '_view_at', return_value=False),
              patch.object(actions, 'stock_selection', return_value=('stock-name-in-B',))):
            for column in reversed(state.columns[:2]):
                state.column_focused(column)
                actions.perform(column, 'properties')
                self.assertTrue(sync(False, column.directory, loading=True))
                self.assertEqual(state._directories(), path)

            self.assertTrue(sync(False, path[1]))
            self.assertEqual(state.history.direction, 'back')
            self.assertEqual(state.columns, original_chain)
            self.assertIs(state.active, state.columns[0])
            self.assertEqual(state.reveal_offset, 240)
            state.columns[-1].reveal.assert_called_once_with(path[-1], ('saved',), None, keep_chain=True)

    def test_search_snapshot_has_priority_over_column_history(self):
        state, _stack, path, sync = self._search_fixture()
        with patch.object(columns, '_Column', side_effect=self._search_column):
            sync(False, Gio.File.new_for_uri('recent:///'))
            sync(False, path[-1])
            sync(True)
            self.assertEqual(state.history.direction, 'back')
            state.history.current.snapshot = columns._ColumnSnapshot(path[-1:], 0, ('wrong',), 100)
            self.assertTrue(sync(False))
        self.assertEqual(state._directories(), path)
        self.assertIs(state.active, state.columns[1])
        self.assertEqual(state.reveal_offset, 240)

    def test_chain_rename_preserves_columns_and_saved_state_in_either_event_order(self):
        for order in ('column-first', 'slot-first', 'column-before-slot-sync'):
            with self.subTest(order=order):
                root = Path(self.enterContext(TemporaryDirectory()))
                (root / 'Documents' / 'Projects').mkdir(parents=True)
                state, _stack, path, sync = self._search_fixture(Gio.File.new_for_path(str(root)))
                name = 'saved'
                old, new = path[1], path[0].get_child('Renamed')
                new_path = (path[0], new, new.get_child('Projects'))
                stores = {}

                def make_column(directory, state):
                    column, store = self._reveal_column(state, directory)
                    column.stop = Mock()
                    column.widget.get_parent.return_value = state.strip
                    column.widget.width_chars = columns.DEFAULT_WIDTH_CHARS
                    column.widget.manual_width = False
                    stores[directory.get_uri()] = store
                    return column

                state.columns = [make_column(directory, state) for directory in path]
                parent, middle, deepest = state.columns
                state.active = middle
                for index, column in enumerate(state.columns, 1):
                    column.widget.width_chars = 22 + index * 5
                    column.widget.manual_width = index != 3
                parent_store = stores[path[0].get_uri()]
                parent_store.append(self._reveal_info(old.get_basename(), Gio.FileType.DIRECTORY))
                parent.set_path(old)
                deepest_store = stores[path[-1].get_uri()]
                deepest_store.append(self._reveal_info(name))
                deepest.selecting = True
                deepest.selection.select_item(0, True)
                deepest.selecting = False
                deepest.selected_names = frozenset({name})

                saved = columns._ColumnSnapshot(path, 1, (name,), 240)
                state.search_snapshot = saved
                current = state.history.current
                current.snapshot = saved
                back = columns._HistoryEntry(old, columns._ColumnSnapshot(path[:2], 1, ('Projects',), 80))
                outside = Gio.File.new_for_uri('recent:///')
                forward = columns._HistoryEntry(outside, saved)
                state.history.back.append(back)
                state.history.forward.append(forward)

                def monitor_rename():
                    parent._renamed(old.get_basename(), new.get_basename())
                    parent_store.remove(0)
                    parent.flush_selection()
                    self.assertEqual(parent.path_name, new.get_basename())
                    parent_store.append(self._reveal_info(new.get_basename(), Gio.FileType.DIRECTORY))
                    parent.flush_selection()

                (root / 'Documents').rename(root / 'Renamed')
                state.navigation.open_location = Mock()
                with (patch.object(columns, '_Column', side_effect=make_column) as created,
                      patch.object(state.navigation, 'request') as request):
                    if order == 'column-first':
                        monitor_rename()
                        rebuilt = tuple(state.columns)
                        self.assertTrue(sync(False, new_path[-1]))
                    elif order == 'slot-first':
                        # Files follows its own rename with no load: the same step, decided at once.
                        self.assertTrue(sync(False, new_path[-1]))
                        self.assertIs(state.history.current, current)
                        rebuilt = tuple(state.columns)
                        monitor_rename()
                    else:
                        state._observe_location(new_path[-1], followed=True)
                        self.assertIs(state.history.current, current)
                        self.assertEqual(state._directories(), path)
                        monitor_rename()
                        rebuilt = tuple(state.columns)
                        state._sync_page(new_path[-1])
                    self.assertTrue(sync(False, new_path[-1]))
                    self.assertEqual(tuple(state.columns), rebuilt)
                    def uris(path):
                        return tuple(directory.get_uri() for directory in path)

                    self.assertEqual(uris(state._directories()), uris(new_path))
                    self.assertEqual(uris(call.args[0] for call in created.call_args_list), uris(new_path[1:]))
                    self.assertIs(state.columns[0], parent)
                    self.assertEqual(parent.selected_names, {'Renamed'})
                    self.assertEqual([(c.widget.width_chars, c.widget.manual_width) for c in state.columns],
                                     [(27, True), (32, True), (37, False)])
                    self.assertIs(state.active, state.columns[1])
                    self.assertEqual(state.reveal_offset, 240)
                    state.scroller.get_hadjustment.return_value.get_upper.return_value = 450
                    state.scroller.get_hadjustment.return_value.get_page_size.return_value = 100
                    state.scroller.get_hadjustment.return_value.get_lower.return_value = 0
                    state._scroll_to_target()
                    state.viewport.scroll_to.assert_not_called()
                    restored = state.columns[-1]
                    self.assertEqual(restored.rename_names, {name})
                    stores[new_path[-1].get_uri()].append(self._reveal_info(name))
                    restored.directory_list.loading = False
                    restored.flush_selection()
                    self.assertEqual(restored.selected_names, {name})
                    self.assertIs(state.search_preview_column, restored)
                    request.assert_not_called()
                state.navigation.open_location.assert_not_called()
                self.assertIs(state.history.current, current)
                self.assertEqual(state.history.back, [back])
                self.assertEqual(state.history.forward, [forward])
                self.assertTrue(current.location.equal(new_path[-1]))
                for snapshot in (current.snapshot, forward.snapshot, state.search_snapshot):
                    self.assertEqual(uris(snapshot.path), uris(new_path))
                    self.assertEqual(replace(snapshot, path=path), saved)
                self.assertTrue(back.location.equal(new))
                self.assertEqual(uris(back.snapshot.path), uris(new_path[:2]))

    def test_slot_first_move_into_a_listed_folder_is_not_a_rename_and_preserves_history(self):
        state, _stack, path, sync = self._search_fixture()
        archive = path[1].get_child('Archive')
        entry = columns._HistoryEntry(archive, columns._ColumnSnapshot((*path[:2], archive), 2, (), 0))
        state.history.back.append(entry)
        # Files moved the open folder into a sibling of its parent, which the first column lists.
        state.columns[0].directory_list.infos = dict.fromkeys(('Documents', 'Destination'))
        moved = path[0].get_child('Destination').get_child('Projects')

        with patch.object(columns, '_Column', side_effect=self._search_column):
            self.assertTrue(sync(False, moved))

        self.assertEqual(state._directories(), (moved,))
        self.assertTrue(entry.location.equal(archive))
        self.assertTrue(entry.snapshot.path[-1].equal(archive))
        self.assertTrue(state.history.back[-1].location.equal(path[-1]))

    def test_a_loading_navigation_with_a_rename_shape_is_not_a_rename(self):
        # Back, Forward, the sidebar and the path bar raise allow-stop before the location changes.
        state, _stack, path, sync = self._search_fixture()
        sibling = path[1].get_child('Renamed')
        with patch.object(columns, '_Column', side_effect=self._search_column):
            self.assertTrue(sync(False, sibling, loading=True))
        self.assertEqual(state._directories(), (sibling,))
        self.assertIsNone(state.rename_confirmation)
        self.assertTrue(state.history.current.location.equal(sibling))
        self.assertTrue(state.history.back[-1].location.equal(path[-1]))

    def test_slot_first_rename_keeps_a_queued_navigation_and_the_snapshot_of_a_step_left_at_once(self):
        state, _stack, path, sync = self._search_fixture()
        slot = state.slot()
        new = path[0].get_child('Renamed')
        new_path = (path[0], new, new.get_child('Projects'))
        queued = path[-1].get_child('Deeper')
        state.navigation.target = queued
        slot._properties[selectors.ALLOW_STOP] = False
        slot._properties[selectors.LOCATION] = new_path[-1]
        slot.emit('notify::location', None)
        current = state.history.current
        self.assertTrue(current.location.equal(new_path[-1]))
        self.assertEqual(state.history.back, [])
        self.assertTrue(state.navigation.target.equal(queued))

        # Leaving before any sync still rebuilds the chain first, so the step keeps its columns.
        with patch.object(columns, '_Column', side_effect=self._search_column):
            self.assertFalse(sync(False, Gio.File.new_for_uri('recent:///'), loading=True))
        self.assertIs(state.history.back[-1], current)
        self.assertEqual(tuple(directory.get_uri() for directory in current.snapshot.path),
                         tuple(directory.get_uri() for directory in new_path))
        self.assertEqual(current.snapshot.active_index, 1)
        self.assertEqual(current.snapshot.offset, 240)

    def test_chain_rename_remaps_a_queued_or_sent_navigation(self):
        for sent in (False, True):
            with self.subTest(sent=sent):
                state, _stack, path, _sync = self._search_fixture()
                old, new = path[1], path[0].get_child('Renamed')
                navigation = state.navigation
                navigation.open_location = Mock(return_value=True)
                navigation.request(path[-1].get_child('child'))
                if sent:
                    navigation.flush()
                    navigation.open_location.reset_mock()
                source = navigation.source
                with patch.object(columns, '_Column', side_effect=self._search_column):
                    state.child_renamed(old, new)
                state._observe_location(new.get_child('Projects'))
                self.assertEqual(navigation.source, source)
                expected = new.get_child('Projects').get_child('child')
                if sent:
                    self.assertTrue(navigation.sent.equal(expected))
                    navigation.open_location.assert_not_called()
                    self.assertTrue(navigation.observe(expected))
                else:
                    self.assertTrue(navigation.target.equal(expected))
                    navigation.flush()
                    self.assertTrue(navigation.open_location.call_args.args[0].equal(expected))

    def test_chain_rename_keeps_the_offset_until_the_rebuilt_columns_are_allocated(self):
        state, _stack, path, _sync = self._search_fixture()
        state.active = state.columns[-1]
        adjustment = state.scroller.get_hadjustment()
        adjustment.get_lower.return_value = 0
        adjustment.get_upper.return_value = 1269
        adjustment.get_page_size.return_value = 859
        adjustment.get_value.return_value = 410

        def make_column(directory, state):
            column, _store = self._reveal_column(state, directory)
            column.stop = Mock()
            column.widget.get_parent.return_value = state.strip
            column.widget.compute_bounds.return_value = True, columns.Graphene.Rect().init(846, 0, 423, 400)
            return column

        with patch.object(columns, '_Column', side_effect=make_column):
            state.child_renamed(path[1], path[0].get_child('Renamed'))
        target = state.active.widget
        state._reveal_on_tick(state.page, None)
        wait_for(lambda: not state.reveal_idle)
        # A frame is already mapped while its replacement list is still loading.
        self.assertEqual(state.reveal_offset, 410)
        adjustment.set_value.assert_not_called()

        adjustment.get_value.return_value = 0
        for column in state.columns[1:]:
            column.directory_list.loading = False
            state.column_loading_changed(column)
        state._reveal_on_tick(state.page, None)
        wait_for(lambda: not state.reveal_idle)
        adjustment.set_value.assert_called_once_with(410)
        target.compute_bounds.assert_called_once_with(state.strip)
        state.viewport.scroll_to.assert_not_called()
        self.assertIsNone(state.reveal_offset)

    def test_rename_offset_restore_keeps_the_viewport_inside_a_wide_active_column(self):
        state, _stack, path, _sync = self._search_fixture()
        adjustment = state.scroller.get_hadjustment()
        adjustment.get_lower.return_value = 0
        adjustment.get_upper.return_value = 1600
        adjustment.get_page_size.return_value = 300
        column, _store = self._reveal_column(state, path[-1])
        column.directory_list.loading = False
        column.widget.get_parent.return_value = state.strip
        column.widget.compute_bounds.return_value = True, columns.Graphene.Rect().init(400, 0, 800, 400)
        # Inside the column the saved offset stays; outside it moves to the nearer edge.
        for saved, expected in ((600, 600), (100, 400), (1100, 900)):
            with self.subTest(saved=saved):
                adjustment.set_value.reset_mock()
                state.reveal_target, state.reveal_offset = column.widget, saved
                state.rename_scroll_columns = (column,)
                state._scroll_to_target()
                adjustment.set_value.assert_called_once_with(expected)

    def test_search_snapshot_follows_a_rename_while_columns_are_suspended(self):
        root = Path(self.enterContext(TemporaryDirectory()))
        (root / 'Documents' / 'Projects').mkdir(parents=True)
        state, _stack, path, sync = self._search_fixture(Gio.File.new_for_path(str(root)))
        self.assertFalse(sync(True))
        self.assertEqual(state.columns, [])
        (root / 'Documents').rename(root / 'Renamed')
        renamed = path[0].get_child('Renamed').get_child('Projects')
        self.assertFalse(sync(True, renamed))
        self.assertTrue(state.search_snapshot.path[-1].equal(renamed))
        self.assertTrue(state.history.current.location.equal(renamed))
        self.assertEqual(state.history.back, [])
        with patch.object(columns, '_Column', side_effect=self._search_column):
            self.assertTrue(sync(False))
        self.assertTrue(state.columns[-1].directory.equal(renamed))
        self.assertEqual(len(state.columns), 3)
        self.assertIs(state.active, state.columns[1])

    def test_rename_keeps_selected_files_and_folders_selected_without_navigation(self):
        for kind in (Gio.FileType.REGULAR, Gio.FileType.DIRECTORY):
            with self.subTest(kind=kind):
                state, column, store, _slot = self._selection_reveal_fixture()
                state.columns = [column]
                state.active = column
                state.needs_location = False
                column.directory_list.loading = False
                old, new = self._reveal_info('old', kind), self._reveal_info('new', kind)
                store.append(old)
                column.selecting = True
                column.selection.select_item(0, True)
                column.selecting = False
                column.selected_names = frozenset({'old'})
                with patch.object(state, 'selection_changed') as changed:
                    column._renamed('old', 'new')
                    column.directory_list.queries['new'] = object()
                    store.remove(0)
                    column.flush_selection()
                    self.assertFalse(column.selected())
                    self.assertEqual(column.rename_names, {'new'})
                    del column.directory_list.queries['new']
                    store.append(new)
                    column.flush_selection()
                    self.assertEqual(column.selected(), (new,))
                    self.assertIsNone(column.rename_names)
                    changed.assert_not_called()
                state._sync_preview.assert_called()
                self.assertEqual(state.columns, [column])
                self.assertIsNone(state.navigation.target)

    def test_stopping_columns_clears_the_tab_history(self):
        state, _stack, path, sync = self._search_fixture()
        sync(False, Gio.File.new_for_uri('recent:///'))
        sync(False, Gio.File.new_for_uri('starred:///'))
        with patch.object(columns, '_Column', side_effect=self._search_column):
            sync(False, path[-1])
        sync(False, Gio.File.new_for_uri('recent:///'))
        self.assertTrue(state.history.back)
        self.assertTrue(state.history.forward)
        state.stop()
        self.assertEqual(state.history.back, [])
        self.assertEqual(state.history.forward, [])
        self.assertIsNone(state.history.current)
        self.assertIsNone(state.history.direction)

    def test_search_close_rebuilds_the_chain_and_reveals_the_stock_or_saved_names(self):
        for query, names in ((False, ()), (True, ('result',))):
            with self.subTest(query=query, names=names):
                state, stack, path, sync = self._search_fixture()
                restored, store = self._reveal_column(state, path[-1])
                restored.stop = Mock()
                store.splice(0, 0, [self._reveal_info('saved'), self._reveal_info('result')])

                def make_column(directory, state):
                    return restored if directory.equal(restored.directory) else self._search_column(directory, state)

                self.assertFalse(sync(True))
                confirmed = None
                if query:
                    self.assertFalse(sync(True, Gio.File.new_for_uri('x-nautilus-search:///1')))
                    self.assertFalse(sync(False, loading=True))
                    self.assertIsNotNone(state.search_snapshot)
                    confirmed = Gio.File.new_for_uri(path[-1].get_uri())
                state.actions.stock_selection.return_value = None
                with patch.object(columns, '_Column', side_effect=make_column):
                    self.assertTrue(sync(False, confirmed))
                    self.assertIs(stack.get_visible_child(), state.page)
                    self.assertEqual(state._directories(), path)
                    self.assertIs(state.active, state.columns[1])
                    state._focus.assert_called_once_with(claim=True)
                    self.assertIsNone(state.search_snapshot)
                    self.assertTrue(state.selection_reveal_pending)

                    loading_view = Mock(get_property={selectors.LOCATION: path[-1], 'loading': True}.get)
                    state.stock_loading_changed(loading_view, None)
                    state.actions.stock_selection.return_value = names
                    self.assertTrue(sync(False))
                self.assertEqual(restored.selected(), ())
                restored.directory_list.loading = False
                restored._queue_reveal()
                wait_for(lambda: not restored.idle)
                self.assertEqual(tuple(info.get_name() for info in restored.selected()), names or ('saved',))
                self.assertEqual(state._directories(), path)
                self.assertIs(state.active, state.columns[1])
                self.assertIsNone(state.navigation.target)

    def test_search_restore_waits_for_the_first_settled_location(self):
        for returning in (True, False):
            with self.subTest(returning=returning):
                state, stack, path, sync = self._search_fixture()
                sync(True)
                sync(True, Gio.File.new_for_uri('x-nautilus-search:///1'))
                saved = state.search_snapshot
                with patch.object(columns, '_Column', side_effect=self._search_column):
                    sync(False, path[-1], loading=True)
                    self.assertIs(state.search_snapshot, saved)
                    self.assertEqual(state.columns, [])
                    self.assertIs(stack.get_visible_child(), stack.get_first_child())
                    state._focus.assert_not_called()
                    state.actions.stock_selection.assert_not_called()

                    destination = path[-1] if returning else path[0].get_child('Downloads')
                    sync(False, None if returning else destination)
                self.assertIsNone(state.search_snapshot)
                self.assertEqual(state._directories(), path if returning else (destination,))
                self.assertIs(state.active, state.columns[1] if returning else state.columns[-1])

    def test_search_snapshot_is_discarded_at_a_settled_ineligible_location(self):
        for uri in (COMPUTER_URI, 'file:///tmp/Apps', 'trash:///', 'recent:///', 'starred:///',
                    'network:///', 'x-nautilus-search:///1'):
            for searching in ((False,) if uri.startswith('x-nautilus-search:') else (True, False)):
                with self.subTest(uri=uri, searching=searching):
                    state, _stack, path, sync = self._search_fixture()
                    destination = Gio.File.new_for_uri(uri)
                    if uri == 'file:///tmp/Apps':
                        state.apps_file = destination
                    sync(True)
                    saved = state.search_snapshot
                    self.assertIsNotNone(saved)
                    self.assertFalse(sync(searching, destination, loading=True))
                    self.assertIs(state.search_snapshot, saved)
                    self.assertFalse(sync(searching))
                    self.assertIsNone(state.search_snapshot)
                    with patch.object(columns, '_Column', side_effect=self._search_column):
                        self.assertTrue(sync(False, path[-1]))
                    # A real location creates a history step, while a search URI is ignored.
                    virtual = destination.has_uri_scheme('x-nautilus-search')
                    self.assertEqual(state._directories(), path[-1:] if virtual else path)

    def test_search_restore_opens_a_lone_folder_in_single_click_mode(self):
        for double_click, stock_selection in product((False, True), repeat=2):
            with self.subTest(double_click=double_click, stock_selection=stock_selection):
                state, _stack, path, sync = self._search_fixture()
                restored, store = self._reveal_column(state, path[-1])
                restored.stop = Mock()
                name = 'result' if stock_selection else 'saved'
                folder = self._reveal_info(name, Gio.FileType.DIRECTORY)
                store.append(folder)
                restored.directory_list.loading = False
                state.actions.stock_selection.return_value = (name,) if stock_selection else ()
                state.settings.get.side_effect = lambda key, default=False: (
                    double_click if key == OPEN_FOLDERS_DOUBLE_CLICK_KEY else default)

                def make_column(directory, state):
                    return restored if directory.equal(restored.directory) else self._search_column(directory, state)

                sync(True)
                with patch.object(columns, '_Column', side_effect=make_column):
                    sync(False)
                child = path[-1].get_child(name)
                self.assertEqual(restored.selected(), (folder,))
                self.assertEqual(state._directories()[:len(path)], path)
                if double_click:
                    self.assertEqual(len(state.columns), len(path))
                    self.assertIsNone(state.navigation.target)
                else:
                    self.assertEqual(len(state.columns), len(path) + 1)
                    self.assertTrue(state.columns[-1].directory.equal(child))
                    self.assertTrue(state.navigation.target.equal(child))
                self.assertIs(state.active, state.columns[1])
                state._focus.assert_called_once_with(claim=True)
                self.assertIs(state.reveal_target, state.active.widget)
                self.assertEqual(state.reveal_offset, 240)

    def test_search_restore_previews_and_opens_the_selection_with_focus_in_an_earlier_column(self):
        state, _stack, path, sync = self._search_fixture()
        restored, store = self._reveal_column(state, path[-1])
        restored.stop = Mock()
        info = self._reveal_info('result')
        info.set_display_name('result')
        info.set_icon(Gio.ThemedIcon.new('text-x-generic'))
        info.set_content_type('application/octet-stream')
        store.append(info)
        restored.directory_list.loading = False
        state.actions.stock_selection.return_value = ('result',)

        def make_column(directory, state):
            return restored if directory.equal(restored.directory) else self._search_column(directory, state)

        sync(True)
        del state._sync_preview, state._focus
        state.preview = Mock()
        state.preview_frame.drag_width = None
        with patch.object(columns, '_Column', side_effect=make_column):
            sync(False)
        shown_directory, (shown_file,) = state.preview.update.call_args.args
        self.assertEqual(shown_directory, path[-1])
        self.assertTrue(shown_file.equal(path[-1].get_child('result')))
        self.assertIs(state.active, state.columns[1])
        state.active.list_view.grab_focus.assert_called_once_with()
        restored.list_view.grab_focus.assert_not_called()

        preview = columns._Preview.__new__(columns._Preview)
        preview._activate = state._open_file
        preview.token = Gio.Cancellable()
        preview._thumbnail_settings = None
        preview._signals, preview.body = Mock(), Mock()
        preview._set_hero, preview._title, preview._information, preview._label = Mock(), Mock(), Mock(), Mock()
        file = Mock(spec=Gio.File, query_info_finish=Mock(return_value=info), get_uri=shown_file.get_uri)
        with (patch.multiple(columns.Gtk, Image=Mock(), Button=Mock()),
              patch.object(Gio.AppInfo, 'get_default_for_type', return_value=None)):
            preview._file_info(file, Mock(), (preview.token, 1))
            button, signal, clicked, *args = preview._signals.connect.call_args.args
            self.assertEqual(signal, 'clicked')
            clicked(button, *args)
        previewed_column, to_open, selected = state.actions.open_files.call_args.args
        self.assertIs(previewed_column, restored)
        self.assertEqual([child.get_uri() for child in (*to_open, *selected)], [shown_file.get_uri()] * 2)
        self.assertIs(state.active, state.columns[1])

    def test_search_snapshot_is_discarded_on_another_location_or_after_one_use(self):
        for returning in (False, True):
            with self.subTest(returning=returning):
                state, _stack, path, sync = self._search_fixture()
                other = path[0].get_child('Downloads')
                sync(True)
                with patch.object(columns, '_Column', side_effect=self._search_column):
                    if returning:
                        sync(False)
                        self.assertEqual(state._directories(), path)
                        self.assertIsNone(state.search_snapshot)
                    sync(False, other)
                    self.assertEqual(state._directories(), (other,))
                    self.assertIsNone(state.search_snapshot)
                    state.columns[-1].reveal.assert_not_called()

    def test_search_snapshot_is_discarded_on_stop_or_columns_off(self):
        for action in ('stop', 'preference', 'toggle'):
            with self.subTest(action=action):
                state, stack, _path, sync = self._search_fixture()
                sync(True)
                self.assertIsNotNone(state.search_snapshot)
                if action == 'stop':
                    state.stop()
                else:
                    sync(True, enabled=action != 'preference', active=action != 'toggle')
                self.assertIsNone(state.search_snapshot)
                self.assertIsNone(stack.get_child_by_name(columns.PAGE_NAME))

    def test_search_scroll_restores_after_layout_and_clamps_before_revealing_active(self):
        for upper, expected in ((500, 240), (320, 120), (200, 0)):
            with self.subTest(upper=upper):
                state, _stack, _path, sync = self._search_fixture()
                adjustment = state.scroller.get_hadjustment()
                adjustment.get_lower.return_value = 0
                adjustment.get_upper.return_value = upper
                adjustment.get_page_size.return_value = 200
                order = Mock()
                order.attach_mock(adjustment.set_value, 'set_value')
                order.attach_mock(state.viewport.scroll_to, 'scroll_to')
                sync(True)
                adjustment.get_value.return_value = 0
                with patch.object(columns, '_Column', side_effect=self._search_column):
                    sync(False)
                self.assertEqual(order.mock_calls, [])
                state._reveal_on_tick(state.page, None)
                self.assertEqual(order.mock_calls, [])
                # Dock allocation can queue a newer layout before the first scroll idle.
                state._dock_width_changed(False, False)
                state._reveal_on_tick(state.page, None)
                wait_for(lambda: not state.reveal_idle)
                expected_calls = []
                if expected:
                    expected_calls.append(call.set_value(expected))
                    self.assertEqual(order.mock_calls, expected_calls)
                    self.assertNotEqual(state.reveal_tick, 0)
                    state._reveal_on_tick(state.page, None)
                    wait_for(lambda: not state.reveal_idle)
                expected_calls.append(call.scroll_to(state.active.widget, ANY))
                self.assertEqual(order.mock_calls, expected_calls)
                self.assertIsNone(state.reveal_offset)

    def test_search_scroll_stays_pending_until_the_tab_maps_again(self):
        state, _stack, _path, sync = self._search_fixture()
        adjustment = state.scroller.get_hadjustment()
        adjustment.get_lower.return_value = 0
        adjustment.get_upper.return_value = 500
        adjustment.get_page_size.return_value = 200
        sync(True)
        adjustment.get_value.return_value = 0
        with patch.object(columns, '_Column', side_effect=self._search_column):
            sync(False)
        target = state.active.widget
        state._reveal_on_tick(state.page, None)
        state.page.get_mapped.return_value = target.get_mapped.return_value = False
        wait_for(lambda: not state.reveal_idle)
        self.assertIs(state.reveal_target, target)
        self.assertEqual(state.reveal_offset, 240)
        self.assertEqual(state.reveal_tick, 0)
        adjustment.set_value.assert_not_called()
        state.viewport.scroll_to.assert_not_called()

        state.page.get_mapped.return_value = target.get_mapped.return_value = True
        state._mapped(state.page)
        self.assertNotEqual(state.reveal_tick, 0)
        adjustment.set_value.assert_not_called()
        state._reveal_on_tick(state.page, None)
        wait_for(lambda: not state.reveal_idle)
        adjustment.set_value.assert_called_once_with(240)
        state.viewport.scroll_to.assert_not_called()
        state._reveal_on_tick(state.page, None)
        wait_for(lambda: not state.reveal_idle)
        state.viewport.scroll_to.assert_called_once_with(target, ANY)
        self.assertIsNone(state.reveal_offset)

    def test_reveal_waits_for_a_layout_that_includes_the_newest_target(self):
        state = columns.ColumnSlot(Mock(), Mock(), Mock())
        state.page, state.strip, state.viewport = Mock(), Mock(), Mock()
        state.page.add_tick_callback.side_effect = (11, 12)
        first, second = (Mock(get_parent=Mock(return_value=state.strip)) for _ in range(2))
        state._reveal(first)
        state._reveal_on_tick(state.page, None)
        idle = state.reveal_idle
        self.assertNotEqual(idle, 0)

        # A target that arrives after the tick may not have been allocated in that frame.
        state._reveal(second)
        self.assertIsNone(GLib.MainContext.default().find_source_by_id(idle))
        self.assertEqual((state.reveal_idle, state.reveal_tick), (0, 12))
        state.viewport.scroll_to.assert_not_called()
        state._reveal(first)
        self.assertEqual(state.page.add_tick_callback.call_count, 2)

        state._reveal_on_tick(state.page, None)
        wait_for(lambda: not state.reveal_idle)
        self.assertEqual([item.args[0] for item in state.viewport.scroll_to.call_args_list], [first])

    def test_debounce_dispatches_only_the_last_folder_and_stock_back_cancels_it(self):
        folders = [Gio.File.new_for_path('/tmp/' + name) for name in ('a', 'b', 'c')]
        first, second, third = folders
        opened = Mock(return_value=True)
        navigation = columns._LocationCoupling(opened)
        self.addCleanup(navigation.cancel)
        navigation.observe(first)
        navigation.request(second)
        initial = navigation.source
        navigation.request(third)
        self.assertNotEqual(initial, navigation.source)
        self.assertIsNone(GLib.MainContext.default().find_source_by_id(initial))
        opened.assert_not_called()
        wait_for(lambda: opened.called)
        opened.assert_called_once_with(third)
        self.assertTrue(navigation.observe(third))
        navigation.request(second)
        pending = navigation.source
        self.assertFalse(navigation.observe(first))
        self.assertIsNone(GLib.MainContext.default().find_source_by_id(pending))
        self.assertIsNone(navigation.target)
        opened.assert_called_once_with(third)
        navigation.request(first)
        self.assertFalse(navigation.source)

    def test_acknowledgment_preserves_a_newer_debounced_selection(self):
        home = Gio.File.new_for_path('/home/me')
        first, second = (home.get_child(name) for name in ('first', 'second'))
        opened = Mock(return_value=True)
        navigation = columns._LocationCoupling(opened)
        self.addCleanup(navigation.cancel)
        navigation.observe(home)
        navigation.request(first)
        wait_for(lambda: opened.called)
        navigation.request(second)
        wait_for(lambda: not navigation.source)
        opened.assert_called_once_with(first)
        self.assertTrue(navigation.observe(first))
        wait_for(lambda: opened.call_count == 2)
        self.assertEqual(opened.call_args_list, [call(first), call(second)])

    def test_flush_dispatches_the_latest_navigation_immediately(self):
        old, pending = (Gio.File.new_for_path('/tmp/' + name) for name in ('old', 'pending'))
        opened = Mock(return_value=True)
        navigation = columns._LocationCoupling(opened)
        self.addCleanup(navigation.cancel)
        navigation.observe(old)
        navigation.request(pending)
        source = navigation.source
        navigation.flush()
        self.assertIsNone(GLib.MainContext.default().find_source_by_id(source))
        opened.assert_called_once_with(pending)
        navigation.flush()
        opened.assert_called_once_with(pending)

    def _column_actions(self, slot):
        with patch.object(columns.Gtk, 'Box'), patch.object(columns.Gtk, 'Button', side_effect=lambda **_: Mock()):
            slot.actions = column_actions.ColumnActions(slot, slot.page, slot.strip)
        return slot.actions

    def test_file_clipboard_payloads(self):
        first = Gio.File.new_for_path('/tmp/Cut file')
        second = Gio.File.new_for_uri('smb://server/share/folder')
        uris = first.get_uri(), second.get_uri()
        cut = column_operations.clipboard_payload([first, second, first], True).get_data()
        copy = column_operations.clipboard_payload([first, second], False).get_data()
        for payload, expected in (
            (cut, ('cut', uris)),
            (cut.replace(b'\n', b'\r\n') + b'\r\n', ('cut', uris)),
            (copy, ('copy', uris)),
            (b'cut\nfile://localhost/tmp/%63\nfile:///tmp/c', ('cut', ('file:///tmp/c',))),
            (b'', None),
            (b'cut\n', None),
            (b'junk\nfile:///tmp/Cut%20file', None),
            (b'cut\nnot a URI\nfile:///tmp/bad%xy\nfile:///tmp/a\x00b', None),
            (b'cut\n\xff', None),
        ):
            with self.subTest(payload=payload):
                self.assertEqual(column_operations.parse_clipboard_payload(payload), expected)

    def _clipboard_fixture(self):
        slot = columns.ColumnSlot(Mock(), Mock(), Mock())
        self.addCleanup(slot.stop)
        clipboard = Mock(spec=Gdk.Clipboard)
        clipboard.is_local.return_value = False
        mime_type = column_operations._CLIPBOARD_MIME
        clipboard.get_formats.return_value = Gdk.ContentFormats.new([mime_type])
        clipboard.read_finish.side_effect = lambda payload: (
            Gio.MemoryInputStream.new_from_bytes(GLib.Bytes.new(payload)), mime_type)

        def changed():
            slot._clipboard_changed(clipboard)
            formats, _priority, token, callback, data = clipboard.read_async.call_args.args
            self.assertEqual(formats, [mime_type])
            self.assertIs(data, token)
            return token, callback

        return slot, clipboard, changed

    def test_clipboard_uses_only_the_latest_read(self):
        slot, clipboard, changed = self._clipboard_fixture()
        old_token, old_opened = changed()
        old_timeout = slot.clipboard_timeout
        with patch.object(slot, '_clipboard_read_done') as done:
            old_opened(clipboard, b'cut\nfile:///tmp/old', old_token)
            wait_for(lambda: done.called)
        new_token, new_opened = changed()
        self.assertTrue(old_token.is_cancelled())
        self.assertIsNone(GLib.MainContext.default().find_source_by_id(old_timeout))
        new_timeout = slot.clipboard_timeout
        new_opened(clipboard, b'cut\nfile:///tmp/new', new_token)
        wait_for(lambda: slot.clipboard_read is None)
        slot._clipboard_read_done(*done.call_args.args)
        self.assertEqual(slot.cut_uris, {'file:///tmp/new'})
        self.assertIsNone(GLib.MainContext.default().find_source_by_id(new_timeout))

    def test_local_clipboard_reads_a_mime_provider(self):
        slot = columns.ColumnSlot(Mock(), Mock(), Mock())
        self.addCleanup(slot.stop)
        payload = GLib.Bytes.new(b'cut\nfile://localhost/tmp/%63')
        provider = Gdk.ContentProvider.new_for_bytes(column_operations._CLIPBOARD_MIME, payload)
        clipboard = Gdk.Clipboard()
        self.assertTrue(clipboard.set_content(provider))
        with patch.object(Gdk.Clipboard, 'read_async') as pipe:
            slot._clipboard_changed(clipboard)
            wait_for(lambda: slot.clipboard_read is None)
            pipe.assert_not_called()
        self.assertEqual(slot.cut_uris, {'file:///tmp/c'})
        self.assertEqual(slot.clipboard_timeout, 0)

    def test_local_clipboard_serializes_a_typed_provider_into_memory(self):
        class CutValue(GObject.Object):
            pass

        mime = column_operations._CLIPBOARD_MIME
        payload = b'cut\n' + b'file:///tmp/c\n' * 16384

        def serialize(serializer):
            value = serializer.get_value()
            self.assertIsInstance(value, CutValue)
            serializer.get_output_stream().write_all(payload, serializer.get_cancellable())
            serializer.return_success()

        Gdk.content_register_serializer(CutValue, mime, serialize)
        slot = columns.ColumnSlot(Mock(), Mock(), Mock())
        self.addCleanup(slot.stop)
        clipboard = Gdk.Clipboard()
        provider = Gdk.ContentProvider.new_for_value(GObject.Value(CutValue, CutValue()))
        self.assertTrue(clipboard.set_content(provider))
        self.assertFalse(provider.ref_formats().contain_mime_type(mime))
        with patch.object(Gdk.Clipboard, 'read_async') as pipe:
            slot._clipboard_changed(clipboard)
            wait_for(lambda: slot.clipboard_read is None)
            pipe.assert_not_called()
        self.assertEqual(slot.cut_uris, {'file:///tmp/c'})

    def test_stalled_clipboard_clears_scissors_immediately_and_expires(self):
        slot, clipboard, changed = self._clipboard_fixture()
        slot._set_cut_uris(frozenset({'file:///tmp/old'}))
        with patch.object(columns, '_CLIPBOARD_TIMEOUT_MS', 1):
            token, opened = changed()
        source = slot.clipboard_timeout
        self.assertFalse(slot.cut_uris)
        self.assertIsNotNone(GLib.MainContext.default().find_source_by_id(source))
        wait_for(token.is_cancelled)
        self.assertIsNone(slot.clipboard_read)
        self.assertEqual(slot.clipboard_timeout, 0)
        self.assertIsNone(GLib.MainContext.default().find_source_by_id(source))
        opened(clipboard, b'cut\nfile:///tmp/late', token)
        self.assertFalse(slot.cut_uris)

    def test_clipboard_read_error_and_other_formats_clear_cut(self):
        slot, clipboard, changed = self._clipboard_fixture()
        uri = 'file:///tmp/cut'
        slot._set_cut_uris(frozenset({uri}))
        token, opened = changed()
        clipboard.read_finish.side_effect = GLib.Error('Unable to read clipboard')
        opened(clipboard, None, token)
        self.assertFalse(slot.cut_uris)
        self.assertIsNone(slot.clipboard_read)

        slot._set_cut_uris(frozenset({uri}))
        token, opened = changed()
        clipboard.get_formats.return_value = Gdk.ContentFormats.new(['text/plain'])
        slot._clipboard_changed(clipboard)
        self.assertTrue(token.is_cancelled())
        self.assertFalse(slot.cut_uris)
        self.assertIsNone(slot.clipboard_read)
        self.assertEqual(clipboard.read_async.call_count, 2)

    def test_stop_cancels_pending_clipboard_read(self):
        slot, clipboard, changed = self._clipboard_fixture()
        token, opened = changed()
        timeout = slot.clipboard_timeout
        slot.stop()
        self.assertTrue(token.is_cancelled())
        self.assertIsNone(GLib.MainContext.default().find_source_by_id(timeout))
        stream = Mock(spec=Gio.InputStream)
        clipboard.read_finish.side_effect = None
        clipboard.read_finish.return_value = stream, column_operations._CLIPBOARD_MIME
        opened(clipboard, None, token)
        stream.close_async.assert_called_once()
        self.assertIsNone(slot.clipboard_read)
        self.assertFalse(slot.cut_uris)

    def test_cut_icons_update_bound_rows_across_columns(self):
        slot = columns.ColumnSlot(Mock(), Mock(), Mock())

        def make_column(path):
            column = columns._Column.__new__(columns._Column)
            column.slot, column.directory, column.rows = slot, Gio.File.new_for_path(path), {}
            slot.columns.append(column)
            return column

        def bind(column, name, file_type, icon):
            info = Gio.FileInfo()
            info.set_name(name)
            info.set_display_name(name)
            info.set_file_type(file_type)
            if icon is not None:
                info.set_icon(icon)
            image, arrow, drop = Mock(), Mock(), Mock()
            row = Mock(get_first_child=Mock(return_value=image), get_last_child=Mock(return_value=arrow))
            item = Mock(get_child=Mock(return_value=row), get_item=Mock(return_value=info))
            column.rows[item] = [(row, drop, None)]
            column._bind_row(None, item)
            return image, arrow, drop

        first, second = make_column('/tmp/first'), make_column('/tmp/second')
        file_uri = first.directory.get_child('cut.txt').get_uri()
        folder_uri = second.directory.get_child('folder').get_uri()
        icon = Gio.ThemedIcon.new('text-plain')
        file_image, _arrow, file_drop = bind(first, 'cut.txt', Gio.FileType.REGULAR, icon)
        other_image, _arrow, _drop = bind(second, 'cut.txt', Gio.FileType.REGULAR, icon)
        unbound = Mock(get_item=Mock(return_value=None))
        second.rows[unbound] = []

        slot._set_cut_uris(frozenset({file_uri, folder_uri}))
        file_image.set_from_icon_name.assert_called_once_with('cut-symbolic')
        file_image.update_property.assert_called_once_with([columns.Gtk.AccessibleProperty.LABEL], ['Cut'])
        other_image.set_from_icon_name.assert_not_called()

        folder_image, folder_arrow, folder_drop = bind(second, 'folder', Gio.FileType.DIRECTORY, None)
        folder_image.set_from_icon_name.assert_called_once_with('cut-symbolic')
        slot._set_cut_uris(frozenset())
        self.assertEqual(file_image.set_from_gicon.call_args_list, [call(icon), call(icon)])
        file_image.reset_property.assert_called_with(columns.Gtk.AccessibleProperty.LABEL)
        other_image.set_from_gicon.assert_called_once_with(icon)
        self.assertEqual(folder_image.set_from_gicon.call_args.args[0].get_names()[0], 'folder')
        folder_image.reset_property.assert_called_once_with(columns.Gtk.AccessibleProperty.LABEL)
        for image, name in ((file_image, 'cut.txt'), (other_image, 'cut.txt'), (folder_image, 'folder')):
            image.get_next_sibling.return_value.set_label.assert_called_once_with(name)
        file_drop.set_actions.assert_called_once_with(Gdk.DragAction(0))
        folder_drop.set_actions.assert_called_once_with(Gdk.DragAction.COPY)
        folder_arrow.set_visible.assert_called_once_with(True)
        unbound.get_child.assert_not_called()

    def _paste_fixture(self):
        slot, first, window = self._focus_fixture()
        first.directory = Gio.File.new_for_path('/tmp/first')
        middle = Mock(directory=first.directory.get_child('middle'))
        deepest = self._search_column(middle.directory.get_child('deepest'), slot)
        slot.columns.extend((middle, deepest))
        slot.navigation.confirmed = deepest.directory
        slot.scroller = Mock()
        slot.scroller.get_hadjustment.return_value.get_value.return_value = 0
        for column in slot.columns:
            column.operation_selection.return_value = ((), (), False)
        actions = self._column_actions(slot)
        self.addCleanup(actions.stop)
        return slot, actions, window, first, middle, deepest

    @staticmethod
    def _change_reserved_clipboard(clipboard):
        _, changed, *data = clipboard.connect.call_args.args
        changed(clipboard, *data)

    def test_paste_uses_the_active_or_menu_column_even_with_a_folder_selected(self):
        slot, actions, _window, first, middle, deepest = self._paste_fixture()
        first.operation_selection.return_value = ((), (middle.directory,), True)
        slot.clipboard_has_files = True
        payload = slot.clipboard_payload = ('copy', (deepest.directory.get_child('item').get_uri(),))
        slot.operations = Mock()

        with patch.object(slot.navigation, 'flush') as flush:
            self.assertTrue(slot.operation_shortcut(slot.page, None, 'paste'))
            slot.operations.paste.assert_called_once_with(payload, first.directory, on_sent=None)
            actions.popup_column = middle
            actions.actions['paste'].activate(None)
            actions.close_popup()
            wait_for(lambda: not actions.menu_idle)
            self.assertEqual(slot.operations.paste.call_args_list,
                             [call(payload, column.directory, on_sent=None) for column in (first, middle)])
            flush.assert_not_called()

    def test_background_paste_dispatches_after_gtk_closes_the_menu(self):
        slot, actions, _window, _first, middle, deepest = self._paste_fixture()
        slot.clipboard_has_files = True
        payload = slot.clipboard_payload = ('copy', (deepest.directory.get_child('item').get_uri(),))
        slot.operations = Mock()
        popup = actions.popup = Mock(spec=columns.Gtk.PopoverMenu)
        actions.popup_column = middle
        self.assertFalse(actions.extension_actions)

        # GtkModelButton emits closed before resolving its action through the parent menu.
        actions._closed(popup)
        actions.actions['paste'].activate(None)
        wait_for(lambda: not (actions.close_idle or actions.menu_idle))

        popup.unparent.assert_called_once_with()
        slot.operations.paste.assert_called_once_with(payload, middle.directory, on_sent=None)

    def test_closing_the_middle_column_menu_restores_focus_before_properties_loads(self):
        slot, actions, window, first, middle, deepest = self._paste_fixture()
        slot.active = middle
        slot.slot = lambda: Mock(get_property=Mock(return_value=False))
        slot.navigation.open_location = Mock(return_value=True)
        info = self._reveal_info('Middle properties.txt')
        file = middle.directory.get_child(info.get_name())
        middle.operation_selection.return_value = ((info,), (file,), False)
        store = Gio.ListStore.new(Gio.FileInfo)
        store.append(info)
        actions.selection_model = model = columns.Gtk.MultiSelection(model=store)
        actions.probes['view.properties'].get_sensitive.return_value = True
        popup = actions.popup = Mock(spec=columns.Gtk.PopoverMenu)
        actions.popup_column = middle
        menu_button = self._widget(columns.Gtk.Widget, popup, popup)
        window.get_focus.return_value = menu_button

        def focus_middle():
            popup.unparent.assert_not_called()
            window.get_focus.return_value = middle.list_view
            return True

        middle.list_view.grab_focus.side_effect = focus_middle
        with (patch.object(actions, '_sync_view'),
              patch.object(actions, '_view_at', side_effect=lambda location: location.equal(
                  slot.navigation.confirmed)),
              patch.object(column_operations, 'stock_item_uri', return_value=file.get_uri())):
            actions._closed(popup)
            actions.actions['properties'].activate(None)
            wait_for(lambda: not (actions.close_idle or actions.menu_idle))
            popup.unparent.assert_called_once_with()
            slot.navigation.open_location.assert_called_once_with(middle.directory)
            window.activate_action.assert_not_called()

            # GTK can repair a detached popover's stale focus on the next frame.
            if window.get_focus() is menu_button:
                slot.active = first
            self.assertTrue(slot.navigation.observe(middle.directory))
            actions.sync()
            window.activate_action.assert_called_once_with('view.properties', None)
            self.assertTrue(model.is_selected(0))
            self.assertEqual(slot.columns, [first, middle, deepest])
            self.assertIs(slot.active, middle)

    def test_closing_a_column_menu_keeps_focus_that_has_already_moved(self):
        slot, column, window = self._focus_fixture()
        actions = self._column_actions(slot)
        self.addCleanup(actions.stop)
        actions.popup_column = column
        popup = actions.popup = Mock(spec=columns.Gtk.PopoverMenu)
        window.get_focus.return_value = self._widget(columns.Gtk.Button, window)

        actions._closed(popup)
        wait_for(lambda: not actions.close_idle)
        popup.unparent.assert_called_once_with()
        column.list_view.grab_focus.assert_not_called()
        slot.page.grab_focus.assert_not_called()

    def test_paste_menu_uses_mime_for_another_column_and_stock_state_for_the_slot_folder(self):
        slot, actions, window, _first, _middle, deepest = self._paste_fixture()
        slot.slot = Mock(return_value=Mock(get_property=Mock(return_value=False)))
        slot.operations = Mock()
        actions.extras = Gio.Menu()
        with (patch.object(actions, '_sync_view'), patch.object(actions, '_selection_actions', return_value=False),
              patch.object(actions, '_view_at', return_value=True), patch.object(actions, '_sync_extras')):
            probe = actions.probes['view.paste']
            probe.get_sensitive.return_value = True
            actions.sync()
            self.assertFalse(actions.actions['paste'].get_enabled())
            slot.operation_shortcut(slot.page, None, 'paste')
            slot.operations.paste.assert_not_called()
            window.activate_action.assert_not_called()
            slot.clipboard_has_files = True
            slot.clipboard_payload = ('copy', (deepest.directory.get_child('item').get_uri(),))
            probe.get_sensitive.return_value = False
            actions.sync()
            self.assertTrue(actions.actions['paste'].get_enabled())

            slot.active = deepest
            actions.sync()
            self.assertFalse(actions.actions['paste'].get_enabled())
            slot.operation_shortcut(slot.page, None, 'paste')
            window.activate_action.assert_not_called()
            probe.get_sensitive.return_value = True
            actions.sync()
            self.assertTrue(actions.actions['paste'].get_enabled())
            window.activate_action.assert_called_once_with('view.paste', None)
            slot.operations.paste.assert_not_called()

    def test_paste_waits_for_pending_cut_and_drops_a_read_superseded_by_another_clipboard(self):
        slot, actions, _window, first, _middle, deepest = self._paste_fixture()
        slot.operations = Mock()
        write = actions.clipboard = Mock(pending=True, cancellable=Gio.Cancellable())
        actions.perform(first, 'paste')
        slot.operations.paste.assert_not_called()
        slot.clipboard_revision += 1
        slot.clipboard_has_files = True
        slot.clipboard_read = Gio.Cancellable()
        write.pending = False
        actions._sync_deferred()
        slot.operations.paste.assert_not_called()
        payload = b'cut\n' + deepest.directory.get_child('item').get_uri().encode()
        slot._finish_clipboard_read(slot.clipboard_read, payload)
        actions._sync_deferred()
        slot.operations.paste.assert_called_once_with(slot.clipboard_payload, first.directory, on_sent=ANY,
                                                      on_failed=ANY)

        slot.operations.reset_mock()
        # The display clipboard reports the replacement to the reservation too.
        self._change_reserved_clipboard(slot.page.get_clipboard())
        slot.clipboard_revision += 1
        slot.clipboard_payload = None
        slot.clipboard_read = Gio.Cancellable()
        actions.perform(first, 'paste')
        slot.clipboard_revision += 1
        slot._finish_clipboard_read(slot.clipboard_read, payload.replace(b'cut', b'copy'))
        actions._sync_deferred()
        slot.operations.paste.assert_not_called()

    def test_explicit_paste_retries_failed_or_expired_clipboard_reads(self):
        for expired in (False, True):
            with self.subTest(expired=expired):
                slot, actions, _window, first, _middle, deepest = self._paste_fixture()
                slot.operations = Mock()
                self.addCleanup(slot._cancel_clipboard_read)
                clipboard = slot.page.get_clipboard.return_value
                clipboard.is_local.return_value = False
                mime = column_operations._CLIPBOARD_MIME
                clipboard.get_formats.return_value = Gdk.ContentFormats.new([mime])
                with patch.object(columns, '_CLIPBOARD_TIMEOUT_MS', 1):
                    slot._clipboard_changed(clipboard)
                old_read = slot.clipboard_read
                if expired:
                    wait_for(old_read.is_cancelled)
                else:
                    clipboard.read_finish.side_effect = GLib.Error('Unable to read clipboard')
                    slot._clipboard_opened(clipboard, None, old_read)
                self.assertIsNone(slot.clipboard_read)
                revision = slot.clipboard_revision

                actions.perform(first, 'paste')
                formats, _priority, retry, opened, data = clipboard.read_async.call_args.args
                self.assertEqual(clipboard.read_async.call_count, 2)
                self.assertEqual(formats, [mime])
                self.assertIs(retry, data)
                self.assertIs(retry, slot.clipboard_read)
                self.assertIsNot(retry, old_read)
                self.assertFalse(retry.is_cancelled())
                self.assertEqual(slot.clipboard_revision, revision)
                uri = deepest.directory.get_child('retry').get_uri()
                stream = Gio.MemoryInputStream.new_from_bytes(GLib.Bytes.new(f'copy\n{uri}'.encode()))
                clipboard.read_finish.side_effect = None
                clipboard.read_finish.return_value = stream, mime
                opened(clipboard, None, retry)
                wait_for(lambda: slot.clipboard_read is None)
                actions._sync_column_paste()
                slot.operations.paste.assert_called_once_with(('copy', (uri,)), first.directory, on_sent=None)

    def test_cut_clipboard_clears_after_dbus_send_only_for_the_same_payload(self):
        for replaced in (False, True):
            with self.subTest(replaced=replaced):
                slot, actions, window, first, _middle, deepest = self._paste_fixture()
                surface = Mock(export_handle=Mock(return_value=True))
                window.get_surface.return_value = surface
                window.weak_ref.return_value = weakref.ref(window)
                bus = window.get_application.return_value.get_dbus_connection.return_value
                clipboard = slot.page.get_clipboard.return_value
                uri = deepest.directory.get_child('item').get_uri()
                slot.clipboard_has_files = True
                slot.clipboard_payload = ('cut', (uri,))

                with patch.object(column_operations, 'GdkWayland', types.SimpleNamespace(WaylandToplevel=Mock)):
                    actions.perform(first, 'paste')
                    bus.call.assert_not_called()
                    clipboard.set_content.assert_not_called()
                    if replaced:
                        slot.clipboard_payload = ('copy', (uri,))
                    surface.export_handle.call_args.args[0](surface, 'parent')
                args = bus.call.call_args.args
                self.assertEqual(args[3], 'MoveURIs')
                self.assertEqual(args[4].unpack(), ([uri], first.directory.get_uri(), {'parent-handle': 'wayland:parent'}))
                if replaced:
                    clipboard.set_content.assert_not_called()
                else:
                    clipboard.set_content.assert_called_once_with(None)

    def test_cut_is_reserved_as_soon_as_its_first_move_is_queued(self):
        slot, actions, window, first, middle, deepest = self._paste_fixture()
        surface = Mock(export_handle=Mock(return_value=True))
        window.get_surface.return_value = surface
        window.weak_ref.return_value = weakref.ref(window)
        bus = window.get_application.return_value.get_dbus_connection.return_value
        uri = deepest.directory.get_child('item').get_uri()
        slot.clipboard_has_files = True
        slot.clipboard_payload = ('cut', (uri,))
        with patch.object(column_operations, 'GdkWayland', types.SimpleNamespace(WaylandToplevel=Mock)):
            self.assertTrue(slot.operation_shortcut(slot.page, None, 'paste'))
            slot.active = middle
            self.assertTrue(slot.operation_shortcut(slot.page, None, 'paste'))
            bus.call.assert_not_called()
            surface.export_handle.call_args.args[0](surface, 'parent')
        self.addCleanup(slot.operations.stop)
        bus.call.assert_called_once()
        self.assertEqual(bus.call.call_args.args[3], 'MoveURIs')
        self.assertEqual(bus.call.call_args.args[4].unpack()[:2], ([uri], first.directory.get_uri()))

    def test_paste_filters_recursive_sources_and_same_folder_moves(self):
        destination = Gio.File.new_for_path('/tmp/parent/destination')
        same_folder = destination.get_child('already here')
        other_folder = destination.get_parent().get_child('elsewhere')
        uris = [file.get_uri() for file in (destination.get_parent(), destination, same_folder, other_folder)]
        operations = column_operations.FileOperations(Mock())
        self.addCleanup(operations.stop)
        sent = Mock()
        with patch.object(operations, 'call') as dispatch:
            operations.paste(('cut', uris[:-1]), destination, on_sent=sent)
            dispatch.assert_not_called()
            operations.paste(('cut', uris), destination, on_sent=sent)
            operations.paste(('copy', uris), destination)
            self.assertEqual(dispatch.call_args_list, [
                call('MoveURIs', [uris[-1]], destination.get_uri(), on_sent=sent, on_failed=None),
                call('CopyURIs', uris[-2:], destination.get_uri(), on_sent=None, on_failed=None),
            ])

    def test_clicking_a_paste_destination_keeps_the_deeper_columns_open(self):
        slot, _actions, _window, first, middle, deepest = self._paste_fixture()
        slot.clipboard_has_files = True
        slot._sync_preview, slot._reveal = Mock(), Mock()
        info = Gio.FileInfo()
        info.set_file_type(Gio.FileType.REGULAR)
        for column, selected in ((first, (info,)), (middle, ())):
            slot.column_focused(column)
            with patch.object(slot.navigation, 'request') as request:
                slot.selection_changed(column, selected)
            request.assert_not_called()
            self.assertEqual(slot.columns, [first, middle, deepest])
            self.assertIs(slot.active, column)

    def test_model_changes_preserve_a_replaced_selection_and_never_navigate(self):
        slot, _actions, _window, first, middle, deepest = self._paste_fixture()
        column, store = self._reveal_column(slot, first.directory)
        column.directory_list.loading = False
        slot.columns = [column, middle, deepest]
        slot.active = column
        slot.selection_reveal_pending = False
        slot._sync_preview = Mock()
        original = self._reveal_info('overwrite.txt')
        replacement = self._reveal_info('overwrite.txt')
        other = self._reveal_info('unselected.txt')
        store.splice(0, 0, [original, other])
        column.selection.select_item(0, True)
        column.flush_selection(navigate=False)

        # A selection notification during model propagation is not user input.
        column.signals.connect(column.selection, 'items-changed',
                               lambda model, *_args: model.selection_changed(0, model.get_n_items()))
        with patch.object(slot.navigation, 'request') as request:
            store.splice(0, 1, [replacement])
            self.assertFalse(column.selection_dirty)
            column.flush_selection()
            self.assertEqual(column.selected(), (replacement,))

            store.remove(0)
            column.flush_selection()
            self.assertEqual(column.selected(), ())
            self.assertEqual(slot.columns, [column, middle, deepest])
            self.assertIs(slot.active, column)
            request.assert_not_called()

    def test_new_folder_shortcut_and_menu_target_the_invoking_column(self):
        slot, actions, window, first, middle, deepest = self._paste_fixture()
        slot.slot = Mock(return_value=Mock(get_property=Mock(return_value=False)))
        slot.operations = Mock()
        for column in (first, middle):
            column.directory_list = types.SimpleNamespace(infos={'existing': object()})

        with (patch.object(actions, '_name_popover') as popover, patch.object(actions, '_sync_view'),
              patch.object(actions, '_selection_actions', return_value=False),
              patch.object(actions, '_view_at', return_value=True)):
            self.assertTrue(slot.operation_shortcut(slot.page, None, 'new-folder'))
            actions.popup_column = middle
            actions.actions['new-folder'].activate(None)
            actions.close_popup()
            wait_for(lambda: not actions.menu_idle)

            self.assertEqual(popover.call_count, 2)
            for invocation, column in zip(popover.call_args_list, (first, middle)):
                self.assertEqual(invocation.args[:4], (column, column.widget, 'Untitled Folder', 'Create'))
                self.assertEqual(invocation.kwargs, {'title': 'New Folder'})
                submit, available = invocation.args[4:]
                self.assertFalse(available('existing'))
                self.assertTrue(available('Created folder'))
                submit('Created folder')
                args, kwargs = slot.operations.call.call_args
                self.assertEqual(args, ('CreateFolder', column.directory.get_uri(), 'Created folder'))
                column.select_created_folder.assert_not_called()
                kwargs['on_sent']()
                column.select_created_folder.assert_called_once_with('Created folder')

            slot.active = deepest
            self.assertTrue(slot.operation_shortcut(slot.page, None, 'new-folder'))
            window.activate_action.assert_called_once_with('view.new-folder', None)

    def test_new_folder_selection_waits_for_the_monitor_without_navigating(self):
        slot, actions, _window, first, middle, deepest = self._paste_fixture()
        column, store = self._reveal_column(slot, first.directory)
        column.directory_list.loading = False
        slot.columns = [column, middle, deepest]
        slot.active = column
        slot.selection_reveal_pending = False
        slot.settings.get.return_value = False
        slot._sync_preview = Mock()
        store.append(self._reveal_info(middle.directory.get_basename(), Gio.FileType.DIRECTORY))
        column.set_path(middle.directory)
        folder = self._reveal_info('New folder', Gio.FileType.DIRECTORY)
        with (patch.object(slot.navigation, 'request') as navigate, patch.object(actions, 'menu') as menu):
            column._context_pressed(Mock(get_widget=Mock(return_value=column.widget)), 1, 4., 5., None)
            menu.assert_called_once_with(column, column.widget, 4., 5.)
            self.assertEqual(column.selected(), ())
            column.select_created_folder(folder.get_name())
            column.flush_selection()
            self.assertEqual(column.selected(), ())
            column.directory_list.infos[folder.get_name()] = folder
            store.append(folder)
            column.flush_selection()
            self.assertEqual(column.selected(), (folder,))
            self.assertEqual(column.created_timeout, 0)
            self.assertEqual(slot.columns, [column, middle, deepest])
            navigate.assert_not_called()

    def test_properties_and_open_with_take_the_stock_view_to_the_invoking_selection(self):
        for name, selected, expected in (
            ('properties', True, 'view.properties'),
            ('properties', False, 'view.current-directory-properties'),
            ('open-with', True, 'view.open-with-other-application'),
            ('open-with', False, 'view.open-current-directory-with-other-application'),
        ):
            with self.subTest(action=expected):
                slot, actions, window, first, _middle, deepest = self._paste_fixture()
                slot.slot = lambda: Mock(get_property=Mock(return_value=False))
                slot.navigation.open_location = Mock(return_value=True)
                bus = window.get_application.return_value.get_dbus_connection.return_value
                files = (first.directory.get_child('one'), first.directory.get_child('two')) if selected else ()
                first.operation_selection.return_value = ((), files, False)
                store = Gio.ListStore.new(Gio.FileInfo)
                for file in files:
                    store.append(self._reveal_info(file.get_basename()))
                actions.selection_model = model = columns.Gtk.MultiSelection(model=store)
                actions.probes[expected].get_sensitive.return_value = True
                with (patch.object(actions, '_sync_view'),
                      patch.object(actions, '_view_at', side_effect=lambda location: location.equal(
                          slot.navigation.confirmed)),
                      patch.object(column_operations, 'stock_item_uri', side_effect=lambda info:
                                   first.directory.get_child(info.get_name()).get_uri()),
                      patch.object(column_actions, '_DEFERRED_TIMEOUT_MS', 10),
                      patch.object(columns.Gtk.AppChooserDialog, 'new') as chooser):
                    actions.perform(first, name)
                    # Only an action the user picked moves the stock view, and it keeps the chain.
                    slot.navigation.open_location.assert_called_once_with(first.directory)
                    self.assertEqual(slot.columns[-1], deepest)
                    # A slow folder is not a reason to drop Properties or Open With.
                    self.assertFalse(actions.deferred_timeout)
                    waited = []
                    GLib.timeout_add(40, lambda: waited.append(True))
                    wait_for(lambda: waited)
                    window.activate_action.assert_not_called()
                    self.assertTrue(slot.navigation.observe(first.directory))
                    actions.sync()
                    window.activate_action.assert_called_once_with(expected, None)
                    self.assertEqual(model.get_selection().get_size(), len(files))
                    self.assertIsNone(actions.deferred)
                    # FileManager1.ShowItemProperties leaks an application hold in Files 51.1.
                    bus.call.assert_not_called()
                    chooser.assert_not_called()

    def test_a_selected_folder_uses_current_directory_actions_only_where_the_slot_shows_it(self):
        slot, actions, window, first, middle, deepest = self._paste_fixture()
        slot.slot = lambda: Mock(get_property=Mock(return_value=False))
        slot.navigation.open_location = Mock(return_value=True)
        slot.active = middle
        middle.operation_selection.return_value = ((), (deepest.directory,), True)
        actions.selection_model = columns.Gtk.MultiSelection(model=Gio.ListStore.new(Gio.FileInfo))
        actions.probes['view.current-directory-properties'].get_sensitive.return_value = True
        with (patch.object(actions, '_sync_view'),
              patch.object(actions, '_view_at', side_effect=lambda location: location.equal(
                  slot.navigation.confirmed))):
            actions.perform(middle, 'properties')
        slot.navigation.open_location.assert_not_called()
        window.activate_action.assert_called_once_with('view.current-directory-properties', None)

        # With the slot deeper than the folder, the folder is a row in its parent.
        first.operation_selection.return_value = ((), (middle.directory,), True)
        slot.active = first
        with patch.object(actions, '_sync_view'), patch.object(actions, '_view_at', return_value=False):
            actions.perform(first, 'properties')
        slot.navigation.open_location.assert_called_once_with(first.directory)
        self.assertEqual((actions.deferred.name, actions.deferred.uris),
                         ('view.properties', (middle.directory.get_uri(),)))

    def test_context_menu_never_navigates_and_offers_stock_rows_from_the_selection(self):
        slot, actions, _window, first, _middle, deepest = self._paste_fixture()
        slot.slot = lambda: Mock(get_property=Mock(return_value=None))
        slot.navigation.open_location = Mock(return_value=True)
        first.is_folder.side_effect = columns._is_folder
        anchor = self._widget(columns.Gtk.Widget, slot.page)

        def info(name, kind, file_type=Gio.FileType.REGULAR):
            result = self._reveal_info(name, file_type)
            result.set_attribute_string('standard::fast-content-type', kind)
            return result

        def offered(*infos):
            first.operation_selection.return_value = (
                infos, tuple(first.directory.get_child(item.get_name()) for item in infos), False)
            with (patch.object(actions, '_sync_view'), patch.object(actions, '_view_at', return_value=False),
                  patch.object(columns.Gtk.PopoverMenu, 'new_from_model'),
                  patch.object(column_actions, 'place_item_menu'),
                  patch.object(extension_items, 'selection_menu', return_value=None),
                  patch.object(column_operations, 'GnomeAutoar',
                               Mock(check_mime_type_supported=lambda kind: kind == 'application/zip')),
                  patch.object(Gio.AppInfo, 'get_default_for_type', return_value=None)):
                actions.menu(first, anchor, 0, 0)
                rows = {name for name in column_actions._STOCK_ACTIONS if actions.actions[name].get_enabled()}
                actions.close_popup()
            return rows

        transfer = {'move-to', 'copy-to', 'compress'}
        self.assertEqual(offered(info('notes.txt', 'text/plain')), transfer)
        self.assertEqual(offered(info('archive.zip', 'application/zip')), transfer | {'extract-here', 'extract-to'})
        self.assertEqual(offered(info('photo.png', 'image/png')), transfer | {'set-as-wallpaper'})
        self.assertEqual(offered(info('folder', 'inode/directory', Gio.FileType.DIRECTORY)), transfer)
        self.assertEqual(offered(info('archive.zip', 'application/zip'), info('notes.txt', 'text/plain')), transfer)
        self.assertEqual(offered(), set())
        slot.navigation.open_location.assert_not_called()
        self.assertIsNone(slot.navigation.target)
        self.assertEqual(slot.navigation.confirmed, deepest.directory)

    def test_offered_stock_rows_follow_files_rules(self):
        rows = column_operations.offered_stock_rows
        files = Mock(get_id=Mock(return_value='org.gnome.Nautilus.desktop'))
        autoar = Mock(check_mime_type_supported=lambda kind: kind == 'application/zip')
        with (patch.object(column_operations, 'GnomeAutoar', autoar),
              patch.object(Gio.AppInfo, 'get_default_for_type', return_value=files)):
            # Files hides Extract Here when Open already extracts.
            self.assertEqual(rows(('application/zip',), False), {'move-to', 'copy-to', 'compress', 'extract-to'})
        self.assertEqual(rows((), False), frozenset())
        self.assertEqual(rows((None, 'image/png'), False), {'move-to', 'copy-to', 'compress'})

    def test_trash_hides_transfers_and_compress_but_keeps_applicable_file_actions(self):
        rows = column_operations.offered_stock_rows
        autoar = Mock(check_mime_type_supported=lambda kind: kind == 'application/zip')
        with (patch.object(column_operations, 'GnomeAutoar', autoar),
              patch.object(Gio.AppInfo, 'get_default_for_type', return_value=None)):
            self.assertEqual(rows(('application/zip',), True), {'extract-here', 'extract-to'})
            self.assertEqual(rows(('image/png',), True), {'set-as-wallpaper'})
            self.assertEqual(rows(('text/plain',), True), set())

    def test_archive_rows_are_hidden_without_the_autoar_typelib(self):
        with patch.object(column_operations, 'GnomeAutoar', None):
            for trash, expected in ((False, {'move-to', 'copy-to', 'compress'}), (True, set())):
                with self.subTest(trash=trash):
                    self.assertEqual(column_operations.offered_stock_rows(('application/zip',), trash), expected)

    def test_open_keeps_a_waiting_column_paste_and_teardown_drops_both(self):
        slot, actions, _window, first, _middle, deepest = self._paste_fixture()
        slot.slot = lambda: Mock(get_property=Mock(return_value=False))
        slot.navigation.open_location = Mock(return_value=True)
        slot.operations = Mock()
        slot.clipboard_has_files = True
        slot.clipboard_read = Gio.Cancellable()
        actions.perform(first, 'paste')
        self.assertIsNotNone(actions.column_paste)
        info = self._reveal_info('notes.txt')
        slot.active = deepest
        deepest.is_folder.side_effect = columns._is_folder
        deepest.operation_selection.return_value = ((info,), (deepest.directory.get_child('notes.txt'),), False)
        with patch.object(actions, '_sync_view'), patch.object(actions, '_view_at', return_value=False):
            actions.perform(deepest, 'open')
            self.assertEqual(actions.deferred.name, 'view.open-with-default-application')
            self.assertEqual(actions.column_paste[0], first)
            payload = slot.clipboard_payload = ('copy', (deepest.directory.get_child('item').get_uri(),))
            slot.clipboard_read = None
            actions.sync()
            slot.operations.paste.assert_called_once_with(payload, first.directory, on_sent=None)
            self.assertIsNotNone(actions.deferred)

            slot.clipboard_read = Gio.Cancellable()
            actions.perform(first, 'paste')
            actions.suspend(keep_clipboard=True)
        self.assertIsNone(actions.deferred)
        self.assertIsNone(actions.column_paste)
        self.assertFalse(actions.deferred_timeout)

    def test_one_cut_moves_once_across_tabs_and_a_dropped_move_frees_it(self):
        clipboard = Mock()
        tabs = []
        for _tab in range(2):
            slot, actions, window, first, _middle, deepest = self._paste_fixture()
            slot.page.get_clipboard.return_value = clipboard
            surface = Mock(export_handle=Mock(return_value=True))
            window.get_surface.return_value = surface
            window.weak_ref.return_value = weakref.ref(window)
            slot.clipboard_has_files = True
            slot.clipboard_payload = ('cut', (deepest.directory.get_child('item').get_uri(),))
            tabs.append((slot, actions, window, first, surface))
        (slot, actions, window, first, surface), (other_slot, other_actions, other_window, other_first, _) = tabs
        bus = window.get_application.return_value.get_dbus_connection.return_value
        other_bus = other_window.get_application.return_value.get_dbus_connection.return_value

        with patch.object(column_operations, 'GdkWayland', types.SimpleNamespace(WaylandToplevel=Mock)):
            actions.perform(first, 'paste')
            self.addCleanup(self._change_reserved_clipboard, clipboard)
            self.assertTrue(column_operations.cut_reserved(clipboard))
            self.assertEqual(clipboard.connect.call_count, 1)
            other_actions.perform(other_first, 'paste')
            self.assertIsNone(other_slot.operations)

            # The window closed before its handle arrived, so the move was never sent.
            slot.operations.stop()
            self.assertFalse(column_operations.cut_reserved(clipboard))
            clipboard.disconnect.assert_called_once_with(clipboard.connect.return_value)
            other_actions.perform(other_first, 'paste')
            self.addCleanup(other_slot.operations.stop)
            self.assertTrue(column_operations.cut_reserved(clipboard))
            other_window.get_surface.return_value.export_handle.call_args.args[0](
                other_window.get_surface.return_value, 'parent')
        bus.call.assert_not_called()
        other_bus.call.assert_called_once()
        self.assertEqual(other_bus.call.call_args.args[3], 'MoveURIs')
        # Sending clears the cut, and the display clipboard's change ends the reservation.
        clipboard.set_content.assert_called_once_with(None)
        self._change_reserved_clipboard(clipboard)
        self.assertFalse(column_operations.cut_reserved(clipboard))

    def test_dropped_paste_cannot_release_the_next_cut_reservation(self):
        slot, actions, _window, first, middle, deepest = self._paste_fixture()
        clipboard = slot.page.get_clipboard.return_value
        slot.operations = Mock(paste=Mock(return_value=True))
        slot.clipboard_has_files = True
        slot.clipboard_payload = ('cut', (deepest.directory.get_child('old').get_uri(),))
        actions.perform(first, 'paste')
        old_failed = slot.operations.paste.call_args.kwargs['on_failed']
        self._change_reserved_clipboard(clipboard)
        slot.clipboard_revision += 1
        slot.clipboard_payload = ('cut', (deepest.directory.get_child('new').get_uri(),))
        actions.perform(middle, 'paste')
        self.addCleanup(self._change_reserved_clipboard, clipboard)
        new_failed = slot.operations.paste.call_args.kwargs['on_failed']

        old_failed()
        self.assertTrue(column_operations.cut_reserved(clipboard))
        actions.perform(first, 'paste')
        self.assertEqual(slot.operations.paste.call_count, 2)
        new_failed()
        self.assertFalse(column_operations.cut_reserved(clipboard))

    def test_deferred_stock_paste_shares_the_cut_reservation_across_tabs(self):
        for cross_column_first in (True, False):
            with self.subTest(cross_column_first=cross_column_first):
                slot, actions, window, _first, _middle, deepest = self._paste_fixture()
                other, other_actions, _other_window, other_first, _other_middle, _other_deepest = self._paste_fixture()
                clipboard = slot.page.get_clipboard.return_value
                other.page.get_clipboard.return_value = clipboard
                slot.clipboard_payload = other.clipboard_payload = ('cut', (deepest.directory.get_child('item').get_uri(),))
                slot.clipboard_has_files = other.clipboard_has_files = True
                slot.slot = Mock(return_value=Mock(get_property=Mock(return_value=False)))
                other.operations = Mock(paste=Mock(return_value=True))
                probe = actions.probes['view.paste']
                probe.get_sensitive.return_value = False

                def activate(_name, _parameter):
                    self.assertTrue(column_operations.cut_reserved(clipboard))
                    other_actions.perform(other_first, 'paste')
                    other.operations.paste.assert_not_called()
                    return True

                window.activate_action.side_effect = activate
                with (patch.object(actions, '_sync_view'), patch.object(actions, '_view_at', return_value=True),
                      patch.object(actions, '_selection_actions', return_value=False)):
                    actions.perform(deepest, 'paste')
                    self.assertIsNotNone(actions.deferred)
                    if cross_column_first:
                        other_actions.perform(other_first, 'paste')
                        other.operations.paste.assert_called_once()
                        self.addCleanup(self._change_reserved_clipboard, clipboard)
                    probe.get_sensitive.return_value = True
                    actions.sync()
                    self.assertIsNone(actions.deferred)
                    if cross_column_first:
                        window.activate_action.assert_not_called()
                    else:
                        window.activate_action.assert_called_once_with('view.paste', None)
                        self.assertTrue(column_operations.cut_reserved(clipboard))
                        self.addCleanup(self._change_reserved_clipboard, clipboard)

    def test_stock_selection_waits_for_the_view_and_filters_by_parent(self):
        class FileInfo(GObject.Object):
            location = GObject.Property(type=Gio.File)

            def get_location(self):
                return self.location

        class ViewItem(GObject.Object):
            file = GObject.Property(type=FileInfo)

        state, _column, _window = self._focus_fixture()
        actions = self._column_actions(state)
        self.addCleanup(actions.stop)
        location = Gio.File.new_for_path('/tmp/selected')
        state.slot = lambda: Mock(get_property=Mock(return_value=location))
        props = {'loading': True, 'location': location}
        actions.view = Mock(get_property=Mock(side_effect=props.get))
        store = Gio.ListStore.new(ViewItem)
        for path in ('/tmp/selected/one', '/tmp/other/one', '/tmp/selected/two', '/tmp/selected/unselected'):
            store.append(ViewItem(file=FileInfo(location=Gio.File.new_for_path(path))))
        model = columns.Gtk.MultiSelection(model=store)
        actions.selection_model = model
        model.select_range(0, 3, True)
        with patch.object(actions, '_sync_view') as sync_view:
            self.assertIsNone(actions.stock_selection(location))
            sync_view.assert_called_once_with()
            props['loading'] = False
            self.assertIsNone(actions.stock_selection(location.get_parent()))
            self.assertEqual(actions.stock_selection(location), ('one', 'two'))
            props['location'] = None
            self.assertIsNone(actions.stock_selection(location))

    def test_file_operations_survive_column_removal_and_release_on_slot_stop(self):
        slot, _column, window = self._focus_fixture()
        slot.stack = Mock(return_value=None)
        slot.stock = Mock(return_value=None)
        slot.preview = Mock()
        slot.preview_frame = Mock(get_parent=Mock(return_value=None))
        self.addCleanup(slot.stop)
        actions = self._column_actions(slot)
        column = columns._Column.__new__(columns._Column)
        column.slot = slot
        column.directory = Gio.File.new_for_path('/tmp')
        column.widget = self._widget(columns._ColumnFrame, slot.strip, slot.strip)
        column.signals = callbacks.Signals()
        column.controllers, column.rows = [], {}
        column.idle = column.rename_tick = 0
        column.created_timeout = 0
        column.fit_idle = column.fit_tick = 0
        column.directory_list = None
        info = Gio.FileInfo()
        info.set_name('to-trash')
        info.set_file_type(Gio.FileType.REGULAR)
        column.selected = lambda: (info,)
        slot.active, slot.columns = column, [column]

        surface = Mock(export_handle=Mock(return_value=True), is_destroyed=Mock(return_value=False))
        window.weak_ref.return_value = weakref.ref(window)
        window.get_surface.return_value = surface
        app = window.get_application.return_value
        app.get_application_id.return_value = 'org.gnome.Nautilus'
        bus = app.get_dbus_connection.return_value
        wayland = types.SimpleNamespace(WaylandToplevel=Mock)
        with patch.object(column_operations, 'GdkWayland', wayland):
            actions.perform(column, 'trash')
            bus.call.assert_not_called()
            operations = slot.file_operations()
            exported = surface.export_handle.call_args.args[0]
            slot._set_chain(0, ())
            slot.strip.remove.assert_called_once_with(column.widget)
            self.assertFalse(operations.cancellable.is_cancelled())
            exported(surface, 'parent')
            bus.call.assert_called_once()
            args = bus.call.call_args.args
            self.assertEqual(args[3], 'TrashURIs')
            self.assertEqual(args[4].unpack(), (['file:///tmp/to-trash'], {'parent-handle': 'wayland:parent'}))
            self.assertIs(slot.file_operations(), operations)
            surface.drop_exported_handle.assert_not_called()

            slot.stop()
            self.assertTrue(operations.cancellable.is_cancelled())
            surface.drop_exported_handle.assert_called_once_with('parent')

    def test_properties_and_open_with_flush_navigation_and_wait_for_the_stock_view(self):
        for name, folder, expected in (
            ('properties', False, 'view.properties'),
            ('properties', True, 'view.current-directory-properties'),
            ('open-with', False, 'view.open-with-other-application'),
            ('open-with', True, 'view.open-current-directory-with-other-application'),
        ):
            for changed in (False, True):
                with self.subTest(action=expected, selection_changed=changed):
                    slot, column, window = self._focus_fixture()
                    actions = self._column_actions(slot)
                    self.addCleanup(actions.stop)
                    column.directory = Gio.File.new_for_path('/tmp/selected')
                    file = column.directory.get_child('item')
                    target = file if folder else column.directory
                    column.operation_selection.return_value = ((), (file,), folder)
                    model_store = Gio.ListStore.new(Gio.FileInfo)
                    model_store.append(Gio.FileInfo())
                    model = columns.Gtk.MultiSelection(model=model_store)
                    actions.selection_model = model
                    stock_slot = Mock(get_property=Mock(return_value=False))
                    slot.slot = lambda: stock_slot
                    navigation = slot.navigation = columns._LocationCoupling(Mock(return_value=True))
                    self.addCleanup(navigation.cancel)
                    navigation.observe(Gio.File.new_for_path('/tmp'))
                    navigation.request(target)
                    source = navigation.source
                    actions.probes[expected].get_sensitive.return_value = True
                    with (patch.object(actions, '_sync_view'),
                          patch.object(actions, '_view_at', return_value=False) as view_at,
                          patch.object(column_operations, 'stock_item_uri', return_value=file.get_uri())):
                        actions.perform(column, name)
                        navigation.open_location.assert_called_once_with(target)
                        self.assertIsNone(GLib.MainContext.default().find_source_by_id(source))
                        window.activate_action.assert_not_called()
                        self.assertTrue(navigation.observe(target))
                        if changed:
                            column.operation_selection.return_value = ((), (), False)
                        view_at.return_value = True
                        actions.sync()
                        if changed:
                            window.activate_action.assert_not_called()
                        else:
                            window.activate_action.assert_called_once_with(expected, None)
                        self.assertIsNone(actions.deferred)

    def test_open_and_stock_menu_actions_wait_for_the_invoking_columns_whole_selection(self):
        for trigger, name, expected in (
            ('enter', 'open', 'view.open-with-default-application'),
            ('activate', 'open', 'view.open-with-default-application'),
            ('menu', 'open', 'view.open-with-default-application'),
            ('menu', 'move-to', 'view.move-to'),
            ('menu', 'extract-here', 'view.extract-here'),
        ):
            with self.subTest(trigger=trigger, name=name):
                slot, actions, window, first, _middle, deepest = self._paste_fixture()
                slot.active = deepest if trigger == 'menu' else first
                slot.slot = lambda: Mock(get_property=Mock(return_value=False))
                slot.navigation.open_location = Mock(return_value=True)
                first.is_folder.side_effect = columns._is_folder
                infos = tuple(self._reveal_info(name) for name in ('first.zip', 'second.zip'))
                files = tuple(first.directory.get_child(info.get_name()) for info in infos)
                first.operation_selection.return_value = (infos, files, False)
                store = Gio.ListStore.new(Gio.FileInfo)
                store.append(infos[0])
                actions.selection_model = model = columns.Gtk.MultiSelection(model=store)
                window.activate_action.return_value = True
                actions.probes[expected].get_sensitive.return_value = True

                with (patch.object(actions, '_sync_view'),
                      patch.object(actions, '_view_at', side_effect=lambda location: location.equal(
                          slot.navigation.confirmed)),
                      patch.object(column_operations, 'stock_item_uri', side_effect=lambda info:
                                   first.directory.get_child(info.get_name()).get_uri()),
                      patch.object(Gio.AppInfo, 'launch_default_for_uri_async') as launch):
                    if trigger == 'enter':
                        self.assertTrue(slot.operation_shortcut(slot.page, None, name))
                    elif trigger == 'activate':
                        slot.activate(first, infos[0])
                    else:
                        actions.popup_column = first
                        actions.actions[name].activate(None)
                        actions.close_popup()
                        wait_for(lambda: not actions.menu_idle)
                    slot.navigation.open_location.assert_called_once_with(first.directory)
                    window.activate_action.assert_not_called()
                    self.assertTrue(slot.navigation.observe(first.directory))
                    actions.sync()
                    window.activate_action.assert_not_called()
                    self.assertTrue(model.get_selection().is_empty())
                    store.append(infos[1])
                    actions.sync()
                    self.assertTrue(model.get_selection().equals(columns.Gtk.Bitset.new_range(0, 2)))
                    actions.sync()
                    window.activate_action.assert_called_once_with(expected, None)
                    launch.assert_not_called()

    def test_open_falls_back_on_expiry_only_for_the_original_selection(self):
        for outcome in ('loading', 'disabled', 'changed'):
            with self.subTest(outcome=outcome):
                slot, actions, window, first, _middle, _deepest = self._paste_fixture()
                slot.slot = lambda: Mock(get_property=Mock(return_value=False))
                slot.navigation.open_location = Mock(return_value=True)
                info = self._reveal_info('archive.zip')
                file = first.directory.get_child(info.get_name())
                first.operation_selection.return_value = ((info,), (file,), False)
                first.is_folder.side_effect = columns._is_folder
                actions.probes['view.open-with-default-application'].get_sensitive.return_value = False
                with (patch.object(actions, '_sync_view'),
                      patch.object(actions, '_view_at', return_value=outcome == 'disabled'),
                      patch.object(actions.mirror, 'sync', return_value=outcome == 'disabled'),
                      patch.object(column_actions, '_DEFERRED_TIMEOUT_MS', 20),
                      patch.object(Gio.AppInfo, 'launch_default_for_uri_async') as launch):
                    actions.perform(first, 'open')
                    self.assertTrue(actions.deferred_timeout)
                    launch.assert_not_called()
                    if outcome == 'changed':
                        first.operation_selection.return_value = ((), (), False)
                    wait_for(lambda: actions.deferred is None)
                    window.activate_action.assert_not_called()
                    if outcome == 'changed':
                        launch.assert_not_called()
                    else:
                        launch.assert_called_once_with(file.get_uri(), ANY, None, slot._launched)

    def test_open_on_a_folder_enters_its_column(self):
        slot, actions, window, first, _middle, _deepest = self._paste_fixture()
        info = self._reveal_info('folder', Gio.FileType.DIRECTORY)
        first.is_folder.side_effect = columns._is_folder
        first.operation_selection.return_value = ((info,), (first.directory.get_child('folder'),), True)
        with patch.object(slot, '_enter_folder') as enter:
            actions.perform(first, 'open')
        enter.assert_called_once_with(first, info)
        window.activate_action.assert_not_called()

    def test_context_menu_does_not_open_when_focus_is_rejected(self):
        slot, active, _window = self._focus_fixture()
        actions = self._column_actions(slot)
        self.addCleanup(actions.stop)
        column = Mock()
        slot.columns.append(column)
        slot.selected = False
        anchor = self._widget(columns.Gtk.Widget, slot.page, slot.page)
        slot.column_focused(column)
        self.assertIs(slot.active, active)
        with patch.object(columns.Gtk.PopoverMenu, 'new_from_model') as create:
            actions.menu(column, anchor, 0, 0)
            actions.menu(active, anchor, 0, 0)
            create.assert_not_called()
            self.assertIsNone(actions.popup_column)
            self.assertIsNone(actions.extras)

    def test_context_menu_sets_side_placement_before_popup(self):
        slot, _column, _window = self._focus_fixture()
        actions = self._column_actions(slot)
        self.addCleanup(actions.stop)
        gtk = columns.Gtk
        anchor = self._widget(gtk.Widget, slot.page)
        for kind in (gtk.PopoverMenu, gtk.Popover):
            with self.subTest(kind=kind):
                popup = Mock(spec=kind)
                popup.weak_ref.return_value = weakref.ref(popup)
                actions._popup(popup, anchor)
                calls = [call.set_parent(anchor), call.popup()]
                if kind is gtk.PopoverMenu:
                    calls[:0] = [call.set_position(gtk.PositionType.RIGHT), call.set_valign(gtk.Align.START),
                                 call.set_has_arrow(False)]
                else:
                    popup.set_position.assert_not_called()
                    popup.set_valign.assert_not_called()
                    popup.set_has_arrow.assert_not_called()
                popup.assert_has_calls(calls)
                actions.close_popup()

    def test_context_menu_builds_selection_extensions_and_cleans_up_on_close(self):
        def item(name, label, sensitive=True, children=None):
            result = nautilus.MenuItem()
            submenu = types.SimpleNamespace(get_items=lambda: children) if children is not None else None
            result.props = types.SimpleNamespace(name=name, label=label, sensitive=sensitive, menu=submenu)
            result.activate = Mock()
            return result

        def attribute(model, index, name):
            return model.get_item_attribute_value(index, name, None).get_string()

        def labels(model):
            return [attribute(model, i, Gio.MENU_ATTRIBUTE_LABEL) for i in range(model.get_n_items())]

        def action(model, index):
            return attribute(model, index, Gio.MENU_ATTRIBUTE_ACTION).split('.', 1)[1]

        slot, column, _window = self._focus_fixture()
        actions = self._column_actions(slot)
        self.addCleanup(actions.stop)
        column.directory = Gio.File.new_for_path('/tmp')
        slot.navigation.confirmed = column.directory
        file = column.directory.get_child('extension-test.txt')
        column.operation_selection.return_value = ((self._reveal_info('extension-test.txt'),), (file,), False)
        column.is_folder.return_value = False
        stock_rows = ('move-to', 'copy-to', 'compress', 'extract-here', 'extract-to', 'star', 'unstar',
                      'set-as-wallpaper')
        for name in stock_rows:
            actions.probes[f'view.{name}'].get_sensitive.return_value = name in ('move-to', 'copy-to', 'compress')
        templates, background_extensions = Gio.Menu(), Gio.Menu()
        templates.append('Empty Text File', 'view.new-document')
        background_extensions.append('Background extension', 'view.background-extension')
        stock_slot = Mock(get_property={
            'templates-menu': templates, 'extensions-background-menu': background_extensions,
        }.get)
        slot.slot = lambda: stock_slot
        anchor = self._widget(columns.Gtk.Widget, slot.page)
        file_info = Mock(is_gone=Mock(return_value=False), get_file_type=Mock(return_value=Gio.FileType.REGULAR))
        copy_path = item('AndromedaFilesComputer::CopyPath', 'Copy path')
        pin = item('AndromedaFilesComputer::PinFolder', 'Pin to Computer')
        duplicate_name = item('AndromedaFilesComputer::CopyPath', 'Another copy action')
        share = item('extension::share', 'Share')
        child = item('extension::share', 'Share again')
        submenu = item('extension::submenu', 'Other ways to share', children=[child])
        disabled = item('extension::disabled', 'Unavailable', sensitive=False)

        computer = type('Computer', (), {'__module__': 'files_computer.menu',
                                        'get_file_items': Mock(return_value=[copy_path, pin])})()
        broken = type('Broken', (), {'get_file_items': Mock(side_effect=RuntimeError('provider error'))})()
        other = type('Other', (), {'get_file_items': Mock(return_value=[duplicate_name, share, submenu, disabled])})()
        stderr = io.StringIO()
        with (patch.object(actions, '_sync_view'), patch.object(actions, '_popup'),
              patch.object(actions, '_view_at', return_value=True),
              patch.object(actions.mirror, 'sync', return_value=True),
              patch.object(columns.Gtk.PopoverMenu, 'new_from_model') as create,
              patch.object(nautilus.FileInfo, 'lookup_for_uri', return_value=file_info) as lookup,
              patch.object(extension_items, '_providers', return_value=(computer, broken, other)),
              patch.object(extension_items, '_logged', set()), redirect_stderr(stderr)):
            actions.menu(column, anchor, 0, 0)
            actions.sync()  # Later syncs of the open menu don't call providers again.
            lookup.assert_called_once_with(file.get_uri())
            for provider in (computer, broken, other):
                provider.get_file_items.assert_called_once_with([file_info])
            menu = create.call_args.args[0]
            opens, clipboard, manage, extensions, extras, details = (
                menu.get_item_link(i, Gio.MENU_LINK_SECTION) for i in range(menu.get_n_items())
            )
            self.assertEqual(labels(opens), ['Open', 'Open With…'])
            self.assertEqual(labels(clipboard), ['Cut', 'Copy', 'Paste', 'Move to…', 'Copy to…'])
            self.assertEqual(labels(manage), ['Rename…', 'Compress…', 'Extract Here', 'Extract to…',
                                             'Move to Trash', 'New Folder…'])
            self.assertFalse(actions.group.get_action_enabled('new-tab'))
            self.assertFalse(actions.group.get_action_enabled('new-window'))
            self.assertEqual(labels(extras), ['New Document'])
            self.assertEqual(extras.get_item_link(0, Gio.MENU_LINK_SUBMENU), templates)
            self.assertEqual(labels(extensions), ['Pin to Computer', 'Another copy action', 'Share',
                                                  'Other ways to share', 'Unavailable'])
            self.assertEqual(labels(details), ['Star', 'Unstar', 'Set as Background', 'Copy path', 'Properties'])
            for section, indices in ((clipboard, (3, 4)), (manage, (1, 2, 3)), (details, (0, 1, 2))):
                for index in indices:
                    self.assertEqual(attribute(section, index, 'hidden-when'), 'action-disabled')
                    name = action(section, index)
                    self.assertEqual(actions.group.get_action_enabled(name), name in ('move-to', 'copy-to', 'compress'))
            actions.probes['view.extract-here'].get_sensitive.return_value = True
            actions.sync()
            self.assertTrue(actions.group.get_action_enabled('extract-here'))
            children = extensions.get_item_link(3, Gio.MENU_LINK_SUBMENU)
            self.assertEqual(labels(children), ['Share again'])
            share_name, child_name = action(extensions, 2), action(children, 0)
            self.assertNotEqual(share_name, child_name)
            stale_action = actions.group.lookup_action(share_name)
            self.assertTrue(stale_action.get_enabled())
            self.assertFalse(actions.group.get_action_enabled(action(extensions, 4)))
            actions.group.activate_action(child_name, None)
            child.activate.assert_called_once_with()
            stale_action.activate(None)
            share.activate.assert_called_once_with()

            actions.close_popup()
            self.assertFalse(any(name.startswith('extension-') for name in actions.group.list_actions()))
            self.assertTrue(actions.group.has_action('copy-path'))
            stale_action.activate(None)
            share.activate.assert_called_once_with()

            actions.menu(column, anchor, 0, 0)
            new_extensions = create.call_args.args[0].get_item_link(3, Gio.MENU_LINK_SECTION)
            self.assertNotEqual(action(new_extensions, 2), share_name)
            self.assertEqual(other.get_file_items.call_count, 2)
            self.assertEqual(stderr.getvalue().count('provider error'), 1)

            column.operation_selection.return_value = ((), (), False)
            actions.menu(column, anchor, 0, 0)
            background = create.call_args.args[0]
            self.assertEqual(labels(background.get_item_link(0, Gio.MENU_LINK_SECTION)), [
                'Open', 'Open With…', 'Open in New Tab', 'Open in New Window',
            ])
            self.assertEqual(labels(background.get_item_link(3, Gio.MENU_LINK_SECTION)), ['Copy path', 'Properties'])
            extras = background.get_item_link(4, Gio.MENU_LINK_SECTION)
            self.assertEqual(extras.get_item_link(0, Gio.MENU_LINK_SUBMENU), templates)
            self.assertEqual(extras.get_item_link(1, Gio.MENU_LINK_SECTION), background_extensions)
            self.assertEqual(other.get_file_items.call_count, 2)

    def test_extension_file_infos_follow_selection_order_and_require_loaded_metadata(self):
        files = tuple(Gio.File.new_for_path('/tmp/' + name) for name in ('first', 'last'))
        first, last = (Mock(get_uri=Mock(return_value=file.get_uri()), is_gone=Mock(return_value=False),
                            get_file_type=Mock(return_value=Gio.FileType.REGULAR)) for file in files)
        # The hidden view can use a different sort order from Columns.
        rows = [Mock(get_property=Mock(return_value=info)) for info in (last, first)]
        model = Mock(get_selection=Mock(return_value=columns.Gtk.Bitset.new_range(0, len(rows))),
                     get_item=Mock(side_effect=rows.__getitem__))
        mirror = types.SimpleNamespace(ready=True, model=model)
        with patch.object(nautilus.FileInfo, 'lookup_for_uri', side_effect=[first, last]) as lookup:
            self.assertEqual(extension_items._selection_infos(files, mirror), [first, last])
            lookup.assert_not_called()
            mirror.ready = False
            self.assertEqual(extension_items._selection_infos(files, mirror), [first, last])
            self.assertEqual(lookup.call_args_list, [call(file.get_uri()) for file in files])

        last.get_file_type.return_value = Gio.FileType.UNKNOWN
        for unavailable in (None, last):
            with (patch.object(nautilus.FileInfo, 'lookup_for_uri', side_effect=[first, unavailable]),
                  patch.object(extension_items, '_providers') as providers):
                menu = extension_items.selection_menu(files, mirror, Mock())
                self.assertEqual(menu.get_n_items(), 0)
                providers.assert_not_called()

    def test_extension_provider_discovery_reuses_instances_and_caches_fallbacks(self):
        class Existing(nautilus.MenuProvider):
            pass

        class Fallback(nautilus.MenuProvider):
            pass

        class Internal(nautilus.MenuProvider):
            pass

        existing = Existing()
        types_in_files = [types.SimpleNamespace(name=cls.__name__ + '+NautilusPython', is_a=lambda _: True)
                          for cls in (Existing, Fallback)]
        extension_items._providers.cache_clear()
        self.addCleanup(extension_items._providers.cache_clear)
        with (patch.object(GObject, 'TYPE_OBJECT', types.SimpleNamespace(children=types_in_files)),
              patch.object(gc, 'get_objects', return_value=[Existing, existing, Fallback, Internal]) as scan):
            providers = extension_items._providers()
            self.assertEqual(len(providers), 2)
            self.assertIs(providers[0], existing)
            self.assertIsInstance(providers[1], Fallback)
            self.assertIs(extension_items._providers(), providers)
            scan.assert_called_once_with()

    def test_rename_tick_is_cleared_on_exception_and_can_be_retried(self):
        slot, _column, _window = self._focus_fixture()
        slot.actions = Mock()
        column = columns._Column.__new__(columns._Column)
        column.slot = slot
        slot.active = column
        column.rows = {}
        column.selection = Mock()
        column.selection.get_selection.return_value = columns.Gtk.Bitset.new_range(0, 1)
        column.list_view = self._widget(columns.Gtk.ListView, slot.page, slot.page)
        column.list_view.add_tick_callback.side_effect = (11, 12)
        column.rename_tick = 0
        file = Gio.File.new_for_path('/tmp/to-rename')
        info = Gio.FileInfo()
        column.selected = Mock(side_effect=RuntimeError('row lookup failed'))
        column.rename_row(file, info)
        self.assertEqual(column.rename_tick, 11)
        with patch.object(callbacks, 'log_once') as logged:
            self.assertFalse(column._rename_scrolled(column.list_view, None))
            logged.assert_called_once()
        self.assertEqual(column.rename_tick, 0)
        self.assertIsNone(column.rename_pending)

        column.selected.side_effect = None
        column.selected.return_value = (info,)
        column.rename_row(file, info)
        self.assertEqual(column.rename_tick, 12)
        self.assertTrue(column._rename_scrolled(column.list_view, None))
        self.assertEqual(column.rename_tick, 12)
        anchor = self._widget(columns.Gtk.Widget, column.list_view, column.list_view, slot.page,
                              get_mapped=Mock(return_value=True))
        item = Mock(get_item=Mock(return_value=info), get_child=Mock(return_value=anchor))
        column.rows[item] = []
        self.assertFalse(column._rename_scrolled(column.list_view, None))
        self.assertEqual(column.rename_tick, 0)
        slot.actions.rename.assert_called_once_with(column, anchor, file, info)

    def test_drop_moves_only_when_every_filesystem_matches(self):
        for sources, destination, method in (
            (('A', 'A'), 'A', 'MoveURIs'),
            (('A', 'B'), 'A', 'CopyURIs'),
            (('B',), 'A', 'CopyURIs'),
            (('A', None), 'A', 'CopyURIs'),
            (('A',), None, 'CopyURIs'),
            ((), 'A', 'CopyURIs'),
        ):
            with self.subTest(sources=sources, destination=destination):
                self.assertEqual(column_operations.drop_method(sources, destination), method)

    def test_drop_handler_queries_the_filesystem_and_rejects_a_recursive_drop(self):
        window = Mock(get_parent=Mock(return_value=None))
        operations = column_operations.FileOperations(window)
        self.addCleanup(operations.stop)
        with TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / 'source'
            destination = root / 'destination'
            source.mkdir()
            destination.mkdir()
            origin, target, child = (Gio.File.new_for_path(str(path))
                                     for path in (source, destination, source / 'child'))
            with patch.object(operations, 'call') as called:
                self.assertFalse(operations.drop([origin], origin))
                self.assertFalse(operations.drop([origin], child))
                called.assert_not_called()
                self.assertTrue(operations.drop([origin, Gio.File.new_for_uri(origin.get_uri())], target))
                wait_for(lambda: called.called)
                called.assert_called_once_with('MoveURIs', [origin.get_uri()], target.get_uri())

    def test_column_drop_reports_whether_the_transfer_was_accepted(self):
        slot, _column, _window = self._focus_fixture()
        column = columns._Column.__new__(columns._Column)
        column.slot = slot
        slot.columns = [column]
        origin = Gio.File.new_for_path('/tmp/source')
        column.directory = Gio.File.new_for_path('/tmp/destination')
        operations = slot.file_operations()
        self.addCleanup(operations.stop)
        with patch.object(operations, 'drop', side_effect=(False, True)) as drop:
            value = Gdk.FileList.new_from_list([origin])
            self.assertIs(column._dropped(None, value, 0, 0, None), False)
            self.assertIs(column._dropped(None, value, 0, 0, None), True)
            self.assertEqual(drop.call_args_list, [call([origin], column.directory)] * 2)

    def test_empty_strip_drop_targets_the_deepest_readable_folder(self):
        state, parent, _window = self._focus_fixture()
        parent.directory = Gio.File.new_for_path('/home/me')
        child = Mock(slot=state, directory=parent.directory.get_child('child'))
        child._dropped = types.MethodType(columns._Column._dropped, child)
        state.columns.append(child)
        state.unreadable = Mock()
        state.strip.pick.return_value = state.strip
        state.operations = Mock(drop=Mock(return_value=True))
        files = [Gio.File.new_for_path('/tmp/item')]
        value = Mock(get_files=Mock(return_value=files))

        self.assertTrue(state._strip_dropped(None, value, 20, 30))
        state.operations.drop.assert_called_once_with(files, child.directory)
        parent._dropped.assert_not_called()
        state.unreadable._dropped.assert_not_called()

    def test_empty_strip_context_keeps_the_parent_selection_and_child_column(self):
        state, parent, _window = self._focus_fixture()
        parent.directory = Gio.File.new_for_path('/home/me')
        parent.path_name = 'child'
        child = Mock(slot=state, directory=parent.directory.get_child(parent.path_name))
        child._context_pressed = types.MethodType(columns._Column._context_pressed, child)
        state.columns.append(child)
        state.strip.pick.return_value = state.strip
        state.actions = Mock()
        state.navigation, state._sync_preview, state._reveal = Mock(), Mock(), Mock()
        gesture = Mock(get_widget=Mock(return_value=state.strip))

        state._strip_context_pressed(gesture, 1, 20, 30)
        parent.selection.unselect_all.assert_not_called()
        child.selection.unselect_all.assert_called_once_with()
        self.assertEqual(state.columns, [parent, child])
        state.actions.menu.assert_called_once_with(child, state.strip, 20, 30)

    def test_mirror_waits_for_every_uri_and_replaces_the_previous_selection(self):
        class FileInfo(GObject.Object):
            uri = GObject.Property(type=str)

            def get_uri(self):
                return self.uri

        class ViewItem(GObject.Object):
            file = GObject.Property(type=FileInfo)

        store = Gio.ListStore.new(ViewItem)
        other, first, last = ('file:///tmp/' + name for name in ('other', 'one', 'two'))
        for uri in (other, first):
            store.append(ViewItem(file=FileInfo(uri=uri)))
        model = columns.Gtk.MultiSelection(model=store)
        model.select_item(0, True)
        mirror = column_operations.SelectionMirror(Mock())
        self.addCleanup(mirror.stop)

        self.assertFalse(mirror.sync(model, (first, last)))
        self.assertTrue(model.is_selected(0))
        store.append(ViewItem(file=FileInfo(uri=last)))
        self.assertTrue(mirror.sync(model, (first, last)))
        self.assertFalse(model.is_selected(0))
        self.assertTrue(model.is_selected(1))
        self.assertTrue(model.is_selected(2))

    def _directory_model(self, root):
        changed = Mock()
        model = directory_model.DirectoryModel(Gio.File.new_for_path(str(root)), 'standard::name,standard::type',
                                               GLib.PRIORITY_LOW, changed, Mock())
        self.addCleanup(model.stop)
        model.start()
        return model, changed, lambda: sorted(info.get_name() for info in model.store)

    def test_directory_model_follows_the_folder_and_survives_a_file_that_vanishes_before_its_query(self):
        root = Path(self.enterContext(TemporaryDirectory()))
        (root / 'folder').mkdir()
        (root / 'first').write_text('1')
        model, changed, names = self._directory_model(root)
        self.assertTrue(model.loading)
        wait_for(lambda: not model.loading)
        changed.assert_called_once_with()
        self.assertIsNone(model.error)
        self.assertEqual(names(), ['first', 'folder'])

        # GTK 4.24.1's GtkDirectoryList stops updating after this create and delete.
        (root / 'temporary').write_text('x')
        (root / 'temporary').unlink()
        (root / 'second').write_text('2')
        wait_for(lambda: names() == ['first', 'folder', 'second'])
        (root / 'first').rename(root / 'renamed')
        wait_for(lambda: names() == ['folder', 'renamed', 'second'])
        model.renamed.assert_called_once_with('first', 'renamed')
        (root / 'folder').rmdir()
        wait_for(lambda: names() == ['renamed', 'second'])
        self.assertEqual(sorted(model.infos), names())
        self.assertEqual(model.queries, {})

        # The folder's own events must not add it to its listing.
        model._monitor_changed(None, model.directory, None, Gio.FileMonitorEvent.ATTRIBUTE_CHANGED)
        self.assertEqual(model.queries, {})

    def test_directory_model_drops_stale_replies_and_stops_with_a_query_in_flight(self):
        root = Path(self.enterContext(TemporaryDirectory()))
        (root / 'kept').write_text('1')
        model, _changed, names = self._directory_model(root)
        wait_for(lambda: not model.loading)
        kept = Gio.File.new_for_path(str(root / 'kept'))
        replies = []
        kept.query_info_async('standard::name', Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_LOW, None,
                              lambda _file, result: replies.append(result))
        wait_for(lambda: replies)

        # A removal after the query started wins over its late reply.
        model._query(kept)
        token = model.queries['kept']
        model._remove('kept')
        model._queried(kept, replies[0], token)
        self.assertEqual(names(), [])
        self.assertEqual(model.infos, {})

        # GTK 4.24.1's GtkDirectoryList reads freed memory when it is dropped at this point.
        model._query(kept)
        model.stop()
        self.assertIsNone(model.monitor)
        self.assertEqual(model.queries, {})
        done = []
        GLib.timeout_add(200, lambda: done.append(True))
        wait_for(lambda: done)
        self.assertEqual(names(), [])

    def test_directory_model_reports_an_unreadable_folder(self):
        root = Path(self.enterContext(TemporaryDirectory()))
        model, changed, names = self._directory_model(root / 'missing')
        wait_for(lambda: not model.loading)
        changed.assert_called_once_with()
        self.assertTrue(model.error.matches(Gio.io_error_quark(), Gio.IOErrorEnum.NOT_FOUND))
        self.assertEqual(names(), [])

    def test_directory_model_closes_an_enumerator_after_stop(self):
        directory, enumerator, result, changed = Mock(), Mock(), Mock(), Mock()
        directory.enumerate_children_finish.return_value = enumerator
        model = directory_model.DirectoryModel(directory, 'standard::name', GLib.PRIORITY_LOW, changed)
        model.stop()

        model._enumerating(directory, result)
        directory.enumerate_children_finish.assert_called_once_with(result)
        enumerator.close_async.assert_called_once_with(GLib.PRIORITY_LOW, None, None)
        enumerator.next_files_async.assert_not_called()

        enumerator.reset_mock()
        model._listed(enumerator, result)
        enumerator.close_async.assert_called_once_with(GLib.PRIORITY_LOW, None, None)
        enumerator.next_files_finish.assert_not_called()
        changed.assert_not_called()

    def test_folder_sort_uses_display_names_and_the_hidden_filter_matches_files(self):
        def info(name, display_name, file_type, *, hidden=False, backup=False):
            item = Gio.FileInfo()
            item.set_name(name)
            item.set_display_name(display_name)
            item.set_file_type(file_type)
            item.set_is_hidden(hidden)
            item.set_attribute_boolean(Gio.FILE_ATTRIBUTE_STANDARD_IS_BACKUP, backup)
            return item

        folder, regular = Gio.FileType.DIRECTORY, Gio.FileType.REGULAR
        items = (info('first', 'File 10', regular), info('last', 'File 2', regular),
                 info('z', 'Z Folder', folder), info('a', 'A Folder', folder),
                 info('.hidden', '.Hidden', folder, hidden=True),
                 info('file~', 'Backup', regular, backup=True))
        store = Gio.ListStore.new(Gio.FileInfo)
        store.splice(0, 0, items)
        hidden = False
        filter_ = columns.Gtk.CustomFilter.new(lambda item: columns._include_file(item, hidden))
        filtered = columns.Gtk.FilterListModel(model=store, filter=filter_, incremental=True)
        sorted_files = columns.Gtk.SortListModel(
            model=filtered, sorter=columns.Gtk.CustomSorter.new(columns._compare_files), incremental=True)

        def names():
            wait_for(lambda: not filtered.get_pending() and not sorted_files.get_pending())
            return [item.get_display_name() for item in sorted_files]

        self.assertEqual(names(), ['A Folder', 'Z Folder', 'File 2', 'File 10'])
        hidden = True
        filter_.changed(columns.Gtk.FilterChange.DIFFERENT)
        self.assertEqual(names(), ['A Folder', 'Z Folder', '.Hidden', 'Backup', 'File 2', 'File 10'])

    def test_width_is_stored_on_the_measuring_label_in_characters(self):
        frame = Mock(preview=False, _width_chars=0)
        label = frame.measure_label
        width = columns._ColumnFrame.width_chars
        for chars, expected in ((columns.DEFAULT_WIDTH_CHARS, 24), (32, 32), (6, 12), (99, 80)):
            with self.subTest(chars=chars):
                width.fset(frame, chars)
                label.set_width_chars.assert_called_with(expected)
                label.set_max_width_chars.assert_called_with(expected)
                self.assertEqual(width.fget(frame), expected)
        label.set_size_request.assert_not_called()
        frame.preview = True
        width.fset(frame, 32)
        label.set_width_chars.assert_called_with(12)
        label.set_max_width_chars.assert_called_with(12)
        self.assertEqual(width.fget(frame), 32)

    def test_drag_offset_rounds_to_characters_and_clamps_at_each_end(self):
        for char_width in (7.5, 11.25, 15):
            for delta, expected in ((0, 24), (1.4, 25), (1.6, 26), (-1.6, 22), (-20, 12), (80, 80)):
                with self.subTest(char_width=char_width, delta=delta):
                    self.assertEqual(columns._width_after_drag(24, delta * char_width, char_width), expected)

    def _preview_drag_frame(self, saved, allocated, *, rtl=False):
        direction = columns.Gtk.TextDirection.RTL if rtl else columns.Gtk.TextDirection.LTR
        frame = Mock(preview=True, width_chars=saved, drag_restore_idle=0, controllers=[], menu=None,
                     get_width=Mock(return_value=allocated), character_width=Mock(return_value=7.5),
                     get_parent=Mock(return_value=Mock(get_width=Mock(return_value=180 + allocated))),
                     _surface_x=Mock(return_value=None), get_direction=Mock(return_value=direction))
        for name in ('_drag_cancel', '_restore_drag_width', '_cancel_drag_restore'):
            setattr(frame, name, types.MethodType(getattr(columns._ColumnFrame, name), frame))
        self.addCleanup(frame._cancel_drag_restore)
        return frame

    def test_preview_drag_closes_only_past_half_the_minimum_and_keeps_its_saved_width(self):
        for char_width in (7.5, 11.25, 15):
            self.assertEqual(columns._preview_drag_width(32, -26 * char_width, char_width), 12)
            self.assertEqual(columns._preview_drag_width(32, -25 * char_width, char_width), 12)
            self.assertIsNone(columns._preview_drag_width(32, -26 * char_width - 0.1, char_width))
        for rtl in (False, True):
            with self.subTest(rtl=rtl):
                frame = self._preview_drag_frame(32, 240, rtl=rtl)
                direction = -1 if rtl else 1
                gesture = Mock(get_current_event_state=Mock(return_value=Gdk.ModifierType.ALT_MASK))
                columns._ColumnFrame._drag_begin(frame, gesture, 0, 0)
                columns._ColumnFrame._drag_update(frame, gesture, direction * -37.5, 0)
                self.assertEqual(frame.width_chars, 37)
                columns._ColumnFrame._drag_update(frame, gesture, direction * 210, 0)
                columns._ColumnFrame._drag_end(frame, gesture, 0, 0)
                wait_for(lambda: not frame.drag_restore_idle)
                self.assertEqual(frame.width_chars, 32)
                frame.slot.settings.set.assert_called_once_with(columns.PREVIEW_KEY, False)

    def test_dock_alt_drag_changes_only_the_preview_width_at_each_text_scale(self):
        for char_width in (7.5, 11.25, 15):
            with self.subTest(char_width=char_width):
                frame = self._preview_drag_frame(32, 0)
                frame.character_width.return_value = char_width
                frame.get_parent().get_width.return_value = 1100
                gesture = Mock()
                for offset, expected in ((-5, 37), (5, 32), (-8, 40), (8, 32)):
                    frame.get_width.return_value = columns._dock_width(1100, frame.width_chars, char_width)
                    gesture.get_current_event_state.return_value = (
                        Gdk.ModifierType.ALT_MASK if offset == -8 else Gdk.ModifierType(0))
                    columns._ColumnFrame._drag_begin(frame, gesture, 0, 0)
                    columns._ColumnFrame._drag_update(frame, gesture, offset * char_width, 0)
                    columns._ColumnFrame._drag_end(frame, gesture, 0, 0)
                    self.assertEqual(frame.width_chars, expected)
                    self.assertEqual(frame.slot.settings.set.call_args, call(columns.PREVIEW_WIDTH_KEY, expected))
                frame.slot.set_widths.assert_not_called()

    def test_preview_drag_from_a_capped_width_preserves_the_saved_width_when_widening(self):
        for saved, offset, root_width, expected in ((80, -7.5, 330, 19), (80, 7.5, 405, 80), (25, 75, 405, 30)):
            for rtl in (False, True):
                with self.subTest(saved=saved, offset=offset, rtl=rtl):
                    frame = self._preview_drag_frame(saved, 150, rtl=rtl)  # 20 characters
                    gesture = Mock()
                    columns._ColumnFrame._drag_begin(frame, gesture, 0, 0)
                    frame.get_parent().get_width.return_value = root_width
                    columns._ColumnFrame._drag_update(frame, gesture, (1 if rtl else -1) * offset, 0)
                    columns._ColumnFrame._drag_end(frame, gesture, 0, 0)
                    self.assertEqual(frame.width_chars, expected)
                    frame.slot.settings.set.assert_called_once_with(columns.PREVIEW_WIDTH_KEY, expected)

    def test_preview_drag_at_the_cap_keeps_the_saved_width_when_the_allocation_is_unchanged(self):
        for offset, rtl in product((-1, 1, 7.5), (False, True)):
            with self.subTest(offset=offset, rtl=rtl):
                frame = self._preview_drag_frame(80, 150, rtl=rtl)
                gesture = Mock()
                columns._ColumnFrame._drag_begin(frame, gesture, 0, 0)
                columns._ColumnFrame._drag_update(frame, gesture, (1 if rtl else -1) * offset, 0)
                columns._ColumnFrame._drag_end(frame, gesture, 0, 0)
                self.assertEqual(frame.width_chars, 80)
                frame.slot.settings.set.assert_not_called()

    def test_dock_drag_cancel_during_allocation_restores_width_only_from_idle(self):
        for stop in (False, True):
            with self.subTest(stop=stop):
                frame = self._preview_drag_frame(32, 240)
                layout = columns._DockLayout(Mock())
                self.addCleanup(layout.reset)
                page = Mock(get_first_child=Mock(), get_last_child=Mock(return_value=frame),
                            get_root=Mock(return_value=None))
                layout.do_allocate(page, 420, 300, -1)
                gesture = Mock()
                columns._ColumnFrame._drag_begin(frame, gesture, 0, 0)
                columns._ColumnFrame._drag_update(frame, gesture, -37.5, 0)
                frame.set_child_visible.side_effect = lambda visible: (
                    None if visible else frame._drag_cancel(gesture, None))

                layout.do_allocate(page, 245, 300, -1)
                layout.width_changed.assert_not_called()
                self.assertEqual(frame.width_chars, 37)
                restore = frame.drag_restore_idle
                self.assertNotEqual(restore, 0)
                if stop:
                    columns._ColumnFrame.stop(frame)
                    self.assertIsNone(GLib.MainContext.default().find_source_by_id(restore))
                    self.assertEqual(frame.width_chars, 37)
                else:
                    wait_for(lambda: not frame.drag_restore_idle)
                    self.assertEqual(frame.width_chars, 32)
                frame.slot.settings.set.assert_not_called()

    def test_dock_width_reserves_one_default_column_and_hides_below_minimum(self):
        for char_width in (7.5, 11.25, 15):
            reserved = int(24 * char_width)
            minimum = int(12 * char_width)
            with self.subTest(char_width=char_width):
                self.assertEqual(columns._dock_width(reserved + minimum - 1, 32, char_width), 0)
                self.assertEqual(columns._dock_width(reserved + minimum, 32, char_width), minimum)
                self.assertEqual(columns._dock_width(reserved + minimum + 1, 32, char_width), minimum + 1)
                self.assertEqual(columns._dock_width(1400, 32, char_width), int(32 * char_width))

    def test_dock_layout_preserves_the_scroller_minimum_and_reappears_at_the_end(self):
        gtk = columns.Gtk
        width_changed = Mock()
        layout = columns._DockLayout(width_changed)
        self.addCleanup(layout.reset)
        scroller = Mock(measure=Mock(return_value=(30, 160, -1, -1)))
        dock = Mock(width_chars=32, character_width=Mock(return_value=8))
        root = Mock(get_first_child=Mock(return_value=scroller), get_last_child=Mock(return_value=dock),
                    get_direction=Mock(return_value=gtk.TextDirection.LTR))
        self.assertEqual(layout.do_measure(root, gtk.Orientation.HORIZONTAL, -1), (30, 416, -1, -1))
        layout.do_allocate(root, 287, 300, -1)
        dock.set_child_visible.assert_called_with(False)
        dock.allocate.assert_not_called()
        scroller.allocate.assert_called_with(287, 300, -1, None)
        width_changed.assert_not_called()

        layout.do_allocate(root, 300, 300, -1)
        dock.set_child_visible.assert_called_with(True)
        dock_width, _, _, translation = dock.allocate.call_args.args
        self.assertEqual(dock_width, 108)
        self.assertEqual(translation.to_translate(), (192, 0))
        scroller.allocate.assert_called_with(192, 300, -1, None)
        width_changed.assert_not_called()
        wait_for(lambda: not layout.width_idle)
        width_changed.assert_called_once_with(True, False)

        root.get_direction.return_value = gtk.TextDirection.RTL
        layout.do_allocate(root, 300, 300, -1)
        dock.allocate.assert_called_with(108, 300, -1, None)
        self.assertEqual(scroller.allocate.call_args.args[-1].to_translate(), (108, 0))

    def test_dock_auto_hide_restores_column_focus_and_clears_preview_until_allocated(self):
        state, column, window = self._focus_fixture()
        state._reveal = Mock()
        state.settings.get.side_effect = lambda _key, default: default
        preview = object.__new__(columns._Preview)
        preview._signals, preview._display, preview._delay, preview.token = columns.Signals(), None, 0, None
        preview._pdf = None
        hero_children = []
        preview.hero = Mock(get_first_child=Mock(side_effect=lambda: next(iter(hero_children), None)),
                            remove=Mock(side_effect=hero_children.remove))
        body_children = [preview.hero]
        preview.body = Mock(get_last_child=Mock(side_effect=lambda: body_children[-1]),
                            remove=Mock(side_effect=body_children.remove))
        state.preview = Mock(stop=Mock(wraps=preview.stop))
        state.preview_frame = Mock(drag_width=None, width_chars=32, character_width=Mock(return_value=8))
        frame = state.preview_frame
        column.selected.return_value = ()
        layout = columns._DockLayout(state._dock_width_changed)
        self.addCleanup(layout.reset)
        page = state.page
        page.get_layout_manager.return_value = layout
        page.get_last_child.return_value = frame

        state._sync_preview()
        frame.set_visible.assert_called_with(True)
        state.preview.update.assert_not_called()
        layout.do_allocate(page, 430, 300, -1)
        state.preview.update.assert_not_called()
        wait_for(lambda: not layout.width_idle)
        state.preview.update.assert_called_once_with(column.directory, (), unreadable=False)
        state.preview.reset_mock()

        title, thumbnail = Mock(), Mock()
        body_children.append(title)
        hero_children.append(thumbnail)
        preview.token = token = Gio.Cancellable()
        window.get_focus.return_value = self._widget(columns.Gtk.Button, frame, frame)
        layout.do_allocate(page, 240, 300, -1)
        state.preview.stop.assert_not_called()
        self.assertEqual(body_children, [preview.hero, title])
        self.assertEqual(hero_children, [thumbnail])
        self.assertEqual(state.focus_idle, 0)
        window.get_focus.return_value = page  # GTK moves focus to the dock's parent after paint.
        wait_for(lambda: not (layout.width_idle or state.focus_idle))
        column.list_view.grab_focus.assert_called_once_with()
        state.preview.stop.assert_called_once_with()
        self.assertTrue(token.is_cancelled())
        self.assertEqual(body_children, [preview.hero])
        self.assertEqual(hero_children, [])

        column.selected.return_value = (Mock(get_name=Mock(return_value='file.txt')),)
        state._sync_preview()
        state.preview.update.assert_not_called()
        layout.do_allocate(page, 430, 300, -1)
        frame.set_child_visible.assert_called_with(True)
        state.preview.update.assert_not_called()
        self.assertEqual(body_children, [preview.hero])
        self.assertEqual(hero_children, [])
        wait_for(lambda: not layout.width_idle)
        state.preview.update.assert_called_once_with(
            column.directory, (column.directory.get_child('file.txt'),))
        state.settings.set.assert_not_called()
        self.assertTrue(all(item == call(True) for item in frame.set_visible.call_args_list))

    def test_auto_fit_uses_one_idle_after_layout_and_respects_manual_width(self):
        column = object.__new__(columns._Column)
        column.slot = types.SimpleNamespace(auto_fit=True, scroll_at=0)
        column.fit_tick = column.fit_idle = column.scroll_at = 0
        column.directory_list = types.SimpleNamespace(loading=True, error=None)
        column.filtered = Mock(get_pending=Mock(return_value=0))
        column.sorted = Mock(get_pending=Mock(return_value=1))
        column.list_view = Mock(add_tick_callback=Mock(return_value=1))
        column.widget = frame = Mock(manual_width=False, width_chars=24)
        frame.resize_column = types.MethodType(columns._ColumnFrame.resize_column, frame)
        frame.fit_width = types.MethodType(columns._ColumnFrame.fit_width, frame)
        frame.character_width.return_value = 8
        layout = frame.measure_label.create_pango_layout.return_value
        layout.get_size.return_value = (640 * columns.Pango.SCALE, 0)
        frame.fit_names.return_value = (('long filename',), 6)
        self.addCleanup(column._cancel_fit)

        column._queue_fit()
        column.directory_list.loading = False
        column._queue_fit()
        column.list_view.add_tick_callback.assert_not_called()
        column.sorted.get_pending.return_value = 0
        column._queue_fit()
        column._queue_fit()
        column.list_view.add_tick_callback.assert_called_once_with(column._fit_on_tick)
        column._fit_on_tick(None, None)
        column._queue_fit()
        column.list_view.add_tick_callback.assert_called_once_with(column._fit_on_tick)
        wait_for(lambda: not column.fit_idle)
        self.assertEqual(frame.width_chars, 48)

        frame.fit_names.return_value = ((), 0)
        self.assertEqual(frame.fit_width(columns._MAX_AUTO_FIT_CHARS), 12)
        column._queue_fit()
        column._fit_on_tick(None, None)
        frame.resize_column(30)
        wait_for(lambda: not column.fit_idle)
        self.assertEqual(frame.width_chars, 30)

    def test_auto_fit_defers_a_pending_update_while_scrolling(self):
        column = object.__new__(columns._Column)
        column.slot = types.SimpleNamespace(scroll_at=GLib.get_monotonic_time())
        column.scroll_at = column.fit_tick = column.fit_idle = 0
        column._fit_ready = Mock(return_value=True)
        column.widget, column.list_view = Mock(width_chars=24), Mock(add_tick_callback=Mock(return_value=1))
        column.widget.fit_width.return_value = 40
        self.addCleanup(column._cancel_fit)
        column._apply_fit()
        self.assertNotEqual(column.fit_idle, 0)
        self.assertEqual(column.widget.width_chars, 24)
        wait_for(lambda: bool(column.fit_tick))
        column._fit_on_tick(None, None)
        wait_for(lambda: not column.fit_idle)
        self.assertEqual(column.widget.width_chars, 40)

    def test_shared_widths_leave_the_preview_width_and_reset_restores_the_default(self):
        state = columns.ColumnSlot(Mock(), Mock(), Mock())
        frames = [Mock(width_chars=width) for width in (45, 34, 30)]
        for frame in frames:
            frame.resize_column = types.MethodType(columns._ColumnFrame.resize_column, frame)
        state.columns = [Mock(widget=frame) for frame in frames[:2]]
        state.unreadable = Mock(widget=frames[2])
        state.preview_frame = types.SimpleNamespace(width_chars=60)
        state.set_widths(20)
        self.assertEqual([frame.width_chars for frame in frames], [20, 20, 20])
        self.assertTrue(all(frame.manual_width is True for frame in frames))
        state.reset_widths()
        self.assertEqual([frame.width_chars for frame in frames], [24, 24, 24])
        self.assertTrue(all(frame.manual_width is False for frame in frames))
        state.settings.set.assert_called_once_with(columns.WIDTH_KEY, 24)
        for column in state.columns:
            column._queue_fit.assert_not_called()

        for frame, width in zip(frames, (30, 48, 12)):
            frame.fit_width.return_value = width
        state.settings.set.reset_mock()
        state.auto_fit = True
        state.fit_columns(equally=True)
        self.assertEqual([frame.width_chars for frame in frames], [48, 48, 48])
        self.assertTrue(all(frame.manual_width is True for frame in frames))
        state.reset_widths()
        self.assertEqual([frame.width_chars for frame in frames], [24, 24, 24])
        self.assertTrue(all(frame.manual_width is False for frame in frames))
        self.assertEqual(state.settings.set.call_args_list, [call(columns.WIDTH_KEY, 48), call(columns.WIDTH_KEY, 24)])
        for column in state.columns:
            column._queue_fit.assert_called_once_with()
        self.assertEqual(state.preview_frame.width_chars, 60)

    def test_readable_folder_uses_access_attribute_when_present(self):
        item = Gio.FileInfo()
        self.assertTrue(columns._can_read(item))
        item.set_attribute_boolean(Gio.FILE_ATTRIBUTE_ACCESS_CAN_READ, False)
        self.assertFalse(columns._can_read(item))
        item.set_attribute_boolean(Gio.FILE_ATTRIBUTE_ACCESS_CAN_READ, True)
        self.assertTrue(columns._can_read(item))

    def test_double_click_mode_previews_folders_until_explicitly_opened(self):
        state, parent, _window = self._focus_fixture()
        parent.slot = state
        parent.directory = Gio.File.new_for_path('/home/me')
        parent.operation_selection = types.MethodType(columns._Column.operation_selection, parent)
        parent.widget.get_parent.return_value = state.strip
        state.preview_frame = Mock(get_parent=Mock(return_value=None))
        state.preview = Mock()
        state.navigation.observe(parent.directory)
        state.navigation.request = Mock(wraps=state.navigation.request)
        self.addCleanup(state.navigation.cancel)
        state.page.get_direction.return_value = columns.Gtk.TextDirection.LTR
        settings = {}
        state.settings.get.side_effect = settings.get

        def make_column(directory, _slot, **_kwargs):
            widget = Mock(get_parent=Mock(return_value=state.strip))
            view = Mock(get_parent=Mock(return_value=state.page), get_mapped=Mock(return_value=True))
            return Mock(directory=directory, widget=widget, list_view=view,
                        selected=Mock(return_value=()), selection=Mock(get_n_items=Mock(return_value=0)))

        def select(name):
            info = Gio.FileInfo()
            info.set_name(name)
            info.set_file_type(Gio.FileType.DIRECTORY)
            parent.selection.get_item.return_value = info
            parent.selected.return_value = (info,)
            state.selection_changed(parent, (info,))
            return info, parent.directory.get_child(name)

        with patch.object(columns, '_Column', side_effect=make_column), patch.object(state, '_reveal'):
            _, opened = select('already open')
            first_child = state.columns[-1]
            self.assertEqual(len(state.columns), 2)
            self.assertTrue(first_child.directory.equal(opened))
            self.assertTrue(state.navigation.target.equal(opened))
            state.preview.update.assert_called_with(first_child.directory, (), unreadable=False)

            settings[OPEN_FOLDERS_DOUBLE_CLICK_KEY] = True
            state._sync_preview()
            state.preview.update.assert_called_with(first_child.directory, (), unreadable=False)
            self.assertEqual(state.columns, [parent, first_child])
            for name, by_key in (('activate', False), ('right', True)):
                with self.subTest(activation=name):
                    info, child = select(name)
                    self.assertEqual(state.columns, [parent])
                    state.navigation.request.assert_called_with(parent.directory)
                    self.assertIsNone(state.navigation.target)
                    folder, (previewed,) = state.preview.update.call_args.args
                    self.assertIs(folder, parent.directory)
                    self.assertTrue(previewed.equal(child))
                    self.assertFalse(parent.operation_selection()[2])
                    if by_key:
                        parent.selection.get_selection.return_value = columns.Gtk.Bitset.new_range(0, 1)
                        self.assertTrue(state._key_pressed(None, Gdk.KEY_Right, 0, Gdk.ModifierType(0)))
                    else:
                        state.activate(parent, info)
                    self.assertEqual(len(state.columns), 2)
                    self.assertTrue(state.columns[-1].directory.equal(child))
                    self.assertIs(state.active, state.columns[-1])
                    self.assertTrue(state.navigation.target.equal(child))
                    self.assertTrue(parent.operation_selection()[2])
                    state.preview.update.assert_called_with(state.active.directory, (), unreadable=False)

            settings[OPEN_FOLDERS_DOUBLE_CLICK_KEY] = False
            _, opened = select('single click again')
            self.assertEqual(len(state.columns), 2)
            self.assertTrue(state.columns[-1].directory.equal(opened))
            self.assertTrue(state.navigation.target.equal(opened))
            state.preview.update.assert_called_with(state.columns[-1].directory, (), unreadable=False)

    def test_preview_content(self):
        for count, file_type, content_type, expected in (
            (0, None, None, 'current-folder'),
            (2, None, None, 'multiple'),
            (1, Gio.FileType.DIRECTORY, 'inode/directory', 'folder'),
            (1, Gio.FileType.REGULAR, 'text/plain', 'text'),
            (1, Gio.FileType.REGULAR, 'image/png', 'file'),
            (1, Gio.FileType.REGULAR, None, 'file'),
            (1, Gio.FileType.SPECIAL, 'text/plain', 'file'),
        ):
            with self.subTest(count=count, file_type=file_type, content_type=content_type):
                self.assertEqual(columns.preview_content(count, file_type, content_type), expected)

    def test_preview_pdf_content_and_limits(self):
        for available in (False, True):
            with patch.object(columns, '_poppler', return_value=Mock() if available else None) as load:
                for mime in ('application/pdf', 'application/x-pdf'):
                    self.assertEqual(columns.preview_content(1, Gio.FileType.REGULAR, mime),
                                     'pdf' if available else 'file')
                load.reset_mock()
                self.assertEqual(columns.preview_content(1, Gio.FileType.SPECIAL, 'application/pdf'), 'file')
                self.assertEqual(columns.preview_content(1, Gio.FileType.REGULAR, 'text/plain'), 'text')
                load.assert_not_called()
        with patch.object(gi, 'require_version', side_effect=ValueError):
            self.assertIsNone(columns._poppler())

        for mode, native, size, allowed in (
            ('local-only', True, 200_000_000, True),
            ('always', False, 200_000_000, True),
            ('local-only', False, 1, False),
            ('always', True, 200_000_001, False),
            ('always', True, None, False),
            ('never', True, 1, True),
        ):
            with self.subTest(mode=mode, native=native, size=size):
                self.assertEqual(columns._pdf_allowed(mode, native, size), allowed)

    def test_preview_pdf_renders_visible_pages_and_neighbors_with_a_texture_cap(self):
        starts = list(range(0, 2000, 100))
        ends = [start + 88 for start in starts]
        for value, size, expected in (
            (0, 88, range(0, 2)),
            (200, 188, range(1, 5)),
            (188, 12, range(1, 3)),
            (1810, 300, range(17, 20)),
            (0, 2000, range(4, 16)),
        ):
            self.assertEqual(columns._pdf_page_window(starts, ends, value, size), expected)

        with patch.object(columns, 'Thread'):
            pdf = columns._PdfPreview(Mock(), Gio.Cancellable(), Mock(), Mock(), Mock())
        pdf.widget = Mock(get_mapped=Mock(return_value=True))
        pdf.pictures = [Mock() for _ in starts]
        pdf.starts, pdf.ends = starts, ends
        pdf.size, pdf.center, pdf.wanted = (100, 1), 1044, range(9, 12)
        pdf.rendered = set(range(12)) - {10} | {15}
        texture = Mock()
        with patch.object(pdf, '_render_next'):
            pdf._finished(10, pdf.size, texture)
            pdf.pictures[0].set_paintable.assert_called_once_with(None)
            pdf.pictures[10].set_paintable.assert_called_once_with(texture)
        self.assertEqual(pdf.rendered, set(range(1, 12)) | {15})

    def test_preview_pdf_scroll_requests_pages_each_frame_and_only_resize_restarts_debounce(self):
        scroll = Mock(get_child=Mock(return_value=Mock(get_width=Mock(return_value=126))))
        with patch.object(columns, 'Thread'):
            pdf = columns._PdfPreview(Mock(), Gio.Cancellable(), scroll, Mock(), Mock())
        surface = Mock(get_scale=Mock(return_value=1))
        pdf.widget = Mock(get_mapped=Mock(return_value=True), add_tick_callback=Mock(return_value=1))
        pdf.widget.get_native.return_value.get_surface.return_value = pdf.surface = surface
        pdf.size = pdf.next_size = (100, 1)
        pdf.starts = list(range(0, 800, 100))
        pdf.ends = [start + 88 for start in pdf.starts]
        pdf.heights = [86] * len(pdf.starts)
        pdf.pictures = [Mock() for _ in pdf.starts]
        pdf.adjustment.get_page_size.return_value = 88

        def scroll_to(*values):
            for value in values:
                pdf.adjustment.get_value.return_value = value
                pdf.queue_update()

        with (patch.object(pdf, '_layout') as layout, patch.object(GLib, 'idle_add', return_value=2) as idle,
              patch.object(GLib, 'timeout_add', side_effect=[3, 4]) as timeout,
              patch.object(GLib, 'source_remove') as remove):
            def run_frame():
                pdf.widget.add_tick_callback.call_args.args[0](pdf.widget, None)
                pdf.queue_update()  # A signal after the tick still shares the same idle.
                idle.call_args.args[0]()

            scroll_to(0, 10, 15)
            run_frame()
            self.assertEqual(pdf.requests.get_nowait(), (0, (100, 1), 86))
            scroll_to(140, 240, 350)
            pdf._finished(0, pdf.size, Mock())
            self.assertTrue(pdf.requests.empty())
            run_frame()
            self.assertEqual(pdf.requests.get_nowait(), (2, (100, 1), 86))
            self.assertEqual(pdf.widget.add_tick_callback.call_count, 2)
            self.assertEqual(idle.call_count, 2)
            timeout.assert_not_called()

            scroll.get_child().get_width.return_value = 146
            scroll_to(360)
            run_frame()
            timeout.assert_called_once_with(150, pdf._resize)
            # The placeholders take the new width in this idle. Only the re-render waits.
            layout.assert_called_with(120)
            self.assertTrue(pdf.requests.empty())
            scroll_to(450, 470)
            run_frame()
            timeout.assert_called_once_with(150, pdf._resize)
            remove.assert_not_called()
            surface.get_scale.return_value = 2
            pdf.queue_update()
            run_frame()
            self.assertEqual(timeout.call_args_list, [call(150, pdf._resize)] * 2)
            remove.assert_called_once_with(3)

            pdf._finished(2, pdf.size, Mock())
            timeout.call_args.args[1]()
            run_frame()
            self.assertEqual(pdf.requests.get_nowait(), (3, (120, 2), 86))

    def test_preview_pdf_stop_removes_worker_handoffs_and_releases_queued_textures(self):
        with patch.object(columns, 'Thread'):
            pdf = columns._PdfPreview(Mock(), Gio.Cancellable(), Mock(), Mock(), Mock())
        self.addCleanup(pdf.stop)
        callback = Mock(return_value=GLib.SOURCE_REMOVE)
        pdf._handoff(callback)
        wait_for(lambda: callback.called)
        self.assertFalse(pdf.handoffs)

        texture = Mock()
        texture_ref = weakref.ref(texture)
        pdf._handoff(pdf._loaded, [(100, 200)])
        pdf._handoff(pdf._finished, 0, (100, 1), texture)
        pdf._handoff(pdf._failed)
        del texture
        context = GLib.MainContext.default()
        sources = tuple(pdf.handoffs)
        self.assertEqual(len(sources), 3)
        for source in sources:
            self.assertIsNotNone(context.find_source_by_id(source))

        pdf.stop()
        for source in sources:
            self.assertIsNone(context.find_source_by_id(source))
        gc.collect()
        self.assertIsNone(texture_ref())
        pdf._handoff(callback)
        self.assertFalse(pdf.handoffs)
        callback.assert_called_once_with()

    def test_preview_pdf_cancellation_drops_late_pages_and_errors(self):
        token, show, fallback = Gio.Cancellable(), Mock(), Mock()
        with patch.object(columns, 'Thread'):
            pdf = columns._PdfPreview(Mock(), token, Mock(), show, fallback)
        token.cancel()
        pdf._loaded([(100, 200)])
        pdf._finished(0, (100, 1), Mock())
        pdf._failed()
        show.assert_not_called()
        fallback.assert_not_called()
        self.assertEqual(pdf.rendered, set())
        pdf.stop()
        self.assertIsNone(pdf.requests.get_nowait())

    def test_preview_pdf_worker_errors_fall_back(self):
        poppler = columns._poppler()
        if poppler is None:
            self.skipTest('Poppler typelib unavailable')
        with TemporaryDirectory() as directory:
            broken = Path(directory) / 'broken.pdf'
            broken.write_bytes(b'%PDF-1.4\nCorrupt data.\n')
            file = Gio.File.new_for_path(str(broken))
            encrypted = GLib.Error.new_literal(poppler.Error.quark(), 'Document is encrypted', poppler.Error.ENCRYPTED)
            for failure in ('broken', 'encrypted'):
                with self.subTest(failure=failure):
                    token, show, fallback = Gio.Cancellable(), Mock(), Mock()
                    load = {
                        'broken': poppler.Document.new_from_gfile,
                        'encrypted': Mock(side_effect=encrypted),
                    }[failure]
                    backend = types.SimpleNamespace(Document=types.SimpleNamespace(new_from_gfile=load))
                    with patch.object(columns, '_poppler', return_value=backend):
                        pdf = columns._PdfPreview(file, token, Mock(), show, fallback)
                        self.addCleanup(pdf.stop)
                        wait_for(lambda: fallback.called)
                    fallback.assert_called_once_with()
                    show.assert_not_called()

    def test_preview_pdf_caps_long_rasters_and_keeps_failed_pages_as_placeholders(self):
        sizes = [(320, 400), (320, 64000), (320, 480)]
        pages = [Mock(get_size=Mock(return_value=size)) for size in sizes]
        pages[0].render.side_effect = ValueError
        document = Mock(get_n_pages=Mock(return_value=len(pages)), get_page=Mock(side_effect=pages.__getitem__))
        backend = Mock(Document=Mock(new_from_gfile=Mock(return_value=document)))
        fallback = Mock()
        with (patch.object(columns, '_poppler', return_value=backend),
              patch.object(columns._PdfPreview, '_loaded', return_value=GLib.SOURCE_REMOVE) as loaded):
            pdf = columns._PdfPreview(Mock(), Gio.Cancellable(), Mock(), Mock(), fallback)
            self.addCleanup(pdf.stop)
            wait_for(lambda: loaded.called or fallback.called)
        loaded.assert_called_once_with(sizes)
        pdf.widget = Mock(get_mapped=Mock(return_value=True), get_margin_top=Mock(return_value=40))
        pdf.caption = Mock(measure=Mock(return_value=(0, 20, -1, -1)))
        pdf.ratios = [height / width for width, height in sizes]
        pdf.pictures, pdf.placeholders = ([Mock() for _ in sizes], [Mock() for _ in sizes])
        pdf.size, pdf.wanted = (320, 2), range(len(pages))
        pdf._layout(320)
        pdf.set_thumbnail(Mock())
        pdf._render_next()
        wait_for(lambda: pdf.rendered == {1, 2} or fallback.called)

        fallback.assert_not_called()
        self.assertEqual(pdf.failed, {0})
        pdf.pictures[0].set_paintable.assert_called_with(None)
        pdf.pictures[0].set_paintable.reset_mock()
        pdf.set_thumbnail(Mock())
        pdf.pictures[0].set_paintable.assert_not_called()
        pdf.placeholders[1].set_size_request.assert_called_once_with(-1, 64000)
        for index, expected in ((1, (41, 8192)), (2, (640, 960))):
            texture = pdf.pictures[index].set_paintable.call_args.args[0]
            self.assertIsInstance(texture, Gdk.MemoryTexture)
            self.assertEqual((texture.get_width(), texture.get_height()), expected)
        transform = pages[1].render.call_args.args[0].get_matrix()
        self.assertAlmostEqual(transform.xx, transform.yy)

    def test_preview_dates_use_local_calendar_days_and_clock_format(self):
        now = GLib.DateTime.new_local(2027, 1, 1, 15, 30, 0)
        for value, clock, expected in (
            (GLib.DateTime.new_local(2027, 1, 1, 0, 10, 0), '12h', 'Today, 12:10 AM'),
            (GLib.DateTime.new_local(2026, 12, 31, 15, 4, 0), '12h', 'Yesterday, 3:04 PM'),
            (GLib.DateTime.new_local(2026, 12, 31, 15, 4, 0), '24h', 'Yesterday, 15:04'),
            (GLib.DateTime.new_local(2026, 11, 18, 15, 4, 0), '12h', 'Nov 18, 2026 at 3:04 PM'),
            (GLib.DateTime.new_local(2026, 1, 1, 8, 4, 0), '24h', 'Jan 1, 2026 at 08:04'),
        ):
            with self.subTest(expected=expected):
                self.assertEqual(columns._preview_date(value.to_utc(), clock, now), expected)

    def test_preview_captions(self):
        self.assertEqual(columns._preview_caption('Plain Text Document', columns._preview_size(35)),
                         'Plain Text Document – 35 bytes')
        self.assertEqual(columns._preview_caption('Folder'), 'Folder')
        self.assertEqual(columns._preview_caption('Folder', columns._item_count(1)), 'Folder – 1 item')
        self.assertEqual(columns._preview_caption('Folder', columns._item_count(12)), 'Folder – 12 items')
        self.assertEqual(columns._selection_caption(3, 1_200_000), '3 items – 1.2 MB')
        self.assertEqual(columns._selection_caption(3, 1_200_000, True), '3 items – At least 1.2 MB')

    def test_preview_thumbnail_eligibility_follows_nautilus_preferences(self):
        for mode, limit, native, size, allowed in (
            ('never', 50, True, 1, False),
            ('local-only', 50, False, 1, False),
            ('local-only', 50, True, 50_000_000, True),
            ('local-only', 50, True, 50_000_001, False),
            ('always', 1, False, 999_999, True),
            ('always', 1, True, 1_000_001, False),
            ('always', 1, True, None, False),
        ):
            with self.subTest(mode=mode, native=native, size=size):
                self.assertEqual(columns._thumbnail_allowed(mode, limit, native, size), allowed)

    def test_preview_thumbnail_cache_write_outlives_selection(self):
        preview = object.__new__(columns._Preview)
        preview.token, preview._picture = Gio.Cancellable(), Mock()
        token = Gio.Cancellable()
        uri, mtime, result = 'file:///tmp/preview.png', 1, object()
        thumbnail = object()
        factory = Mock(generate_thumbnail_finish=Mock(return_value=thumbnail))
        token.cancel()
        preview._generated(factory, result, (uri, mtime, token))
        factory.save_thumbnail_async.assert_called_once_with(thumbnail, uri, mtime, None, preview._thumbnail_saved, True)
        preview._picture.assert_not_called()

        factory.generate_thumbnail_finish.return_value = None
        preview._generated(factory, result, (uri, mtime, token))
        factory.create_failed_thumbnail_async.assert_not_called()
        preview._generated(factory, result, (uri, mtime, preview.token))
        factory.create_failed_thumbnail_async.assert_called_once_with(uri, mtime, None, preview._thumbnail_saved, False)

    def test_preview_show_more_rows_and_window_state(self):
        preview = object.__new__(columns._Preview)
        window = types.SimpleNamespace()
        preview.widget = Mock(get_root=Mock(return_value=window), get_parent=Mock(return_value=None))
        preview.body = Mock()
        preview._signals = Mock()
        preview._clock_settings = None
        file = Gio.File.new_for_path('/tmp/preview.txt')
        info = Gio.FileInfo()
        info.set_modification_date_time(GLib.DateTime.new_local(2020, 11, 18, 15, 4, 0))
        with (patch.object(columns.Gtk, 'Box', side_effect=lambda **_kwargs: Mock()),
              patch.object(columns.Gtk, 'Button'),
              patch.object(preview, '_label', side_effect=lambda *_args, **_kwargs: Mock()),
              patch.object(preview, '_info_row') as row):
            rows = preview._information(info, file, 'Plain text document', 1_234_567)
        self.assertEqual(row.call_args_list, [
            call(rows, 'Modified', 'Nov 18, 2020 at 15:04'),
            call(preview._details, 'Kind', 'Plain text document'),
            call(preview._details, 'Size', '1,234,567 bytes'),
            call(preview._details, 'Where', '/tmp'),
        ])
        preview._details.set_visible.assert_called_with(False)
        preview._toggle.set_label.assert_called_with('Show More')
        preview._details.get_visible.return_value = False
        preview._toggle_details(None)
        preview._details.set_visible.assert_called_with(True)
        preview._toggle.set_label.assert_called_with('Show Less')

        second_tab = object.__new__(columns._Preview)
        second_tab.widget, second_tab._details, second_tab._toggle = preview.widget, Mock(), Mock()
        second_tab._sync_details()
        second_tab._details.set_visible.assert_called_with(True)
        preview._details.get_visible.return_value = True
        preview._toggle_details(None)
        second_tab._sync_details()
        second_tab._details.set_visible.assert_called_with(False)
        second_tab._toggle.set_label.assert_called_with('Show More')

    def test_preview_text_is_on_a_nonselectable_page_card(self):
        if Gdk.Display.get_default() is None:
            self.skipTest('A GTK display is required to construct the preview')
        preview = columns._Preview(Mock())
        self.addCleanup(preview.stop)
        with TemporaryDirectory() as directory:
            path = Path(directory) / 'preview.txt'
            path.write_text('Preview text\n', encoding='utf-8')
            folder = Gio.File.new_for_path(directory)
            preview.update(folder, (folder.get_child(path.name),))
            wait_for(lambda: (card := preview.hero.get_first_child()) is not None
                     and card.has_css_class('andromeda-files-preview-page'))
            card = preview.hero.get_first_child()
            view = card.get_first_child()
            self.assertTrue(view.has_css_class(columns.TEXT_CLASS))
            self.assertTrue(view.get_wrap())
            self.assertFalse(view.get_selectable())
            self.assertEqual(view.get_label(), 'Preview text\n')

    def test_switcher_guard_failure_uses_stock_menu_item_and_keeps_capture_shortcuts(self):
        window = Mock(get_parent=Mock(return_value=None))
        window.weak_ref.return_value = lambda: window
        settings = Mock()
        settings.create_action.return_value = None
        first, second = Gio.Menu(), Gio.Menu()
        first.append('Stock option', 'slot.stock')
        select_mode = Mock(return_value=True)
        controls = column_controls.ColumnControls(window, settings, select_mode, Mock())
        self.addCleanup(controls.hide)
        with (patch.object(guard, 'check_column_switchers', side_effect=guard.GuardError('missing GtkBox')),
              patch.object(guard, 'check_column_menus', return_value=(first, second)) as fallback):
            controls.show(False, True, selectors.GRID_MODE)
        fallback.assert_called_once_with(window)
        self.assertEqual(controls.switchers, [])
        controller = controls.controller
        self.assertEqual(controller.get_propagation_phase(), columns.Gtk.PropagationPhase.CAPTURE)
        self.assertEqual([item.get_trigger().to_string() for item in controller],
                         [columns.Gtk.ShortcutTrigger.parse_string(f'<Control>{key}').to_string() for key in (1, 2, 3)])
        self.assertEqual(controller.get_item(2).get_action().get_action_name(), column_controls.ACTION)
        controls.action.activate(None)
        select_mode.assert_called_once_with(None, True)
        self.assertTrue(controls.action.get_state().get_boolean())
        self.assertEqual((first.get_n_items(), second.get_n_items()), (2, 1))
        options = controls.fallback_options
        self.assertEqual(options.get_n_items(), 0)
        controls.show(True, True, selectors.GRID_MODE)
        self.assertEqual(tuple(options.get_item_attribute_value(i, Gio.MENU_ATTRIBUTE_ACTION, None).get_string()
                               for i in range(options.get_n_items())),
                         (f'andromeda.{columns.PREVIEW_KEY}', f'andromeda.{columns.AUTO_FIT_KEY}',
                          column_controls.RESET_WIDTHS))
        controls.show(False, True, selectors.GRID_MODE)
        self.assertEqual(options.get_n_items(), 0)
        controls.hide()
        self.assertEqual((first.get_n_items(), second.get_n_items()), (1, 0))
        window.remove_controller.assert_called_once_with(controller)
        window.insert_action_group.assert_called_with('andromeda', None)

    def test_stopping_the_switcher_restores_exact_stock_children_and_visibility(self):
        for visible in (True, False):
            with self.subTest(visible=visible):
                parent = Mock(get_parent=Mock(return_value=None))
                previous = Mock(get_parent=Mock(return_value=parent))
                controls = Mock(get_parent=Mock(return_value=parent),
                                get_prev_sibling=Mock(return_value=previous))
                after = Mock(get_parent=Mock(return_value=parent))
                button = Mock(get_parent=Mock(return_value=controls), get_visible=Mock(return_value=visible))
                stock = [previous, controls, after]
                children = stock.copy()
                switcher = column_controls._Switcher.__new__(column_controls._Switcher)
                switcher.parts = guard.ViewControlsParts(controls, button, Gio.Menu())
                switcher.box = Mock(get_parent=Mock(return_value=parent))
                switcher.options = Mock(get_parent=Mock(return_value=switcher.box))
                switcher.toggles = Mock(get_parent=Mock(return_value=switcher.box))
                switcher.signals = Mock()
                parent.insert_child_after.side_effect = lambda child, sibling: children.insert(
                    children.index(sibling) + 1, child)
                parent.remove.side_effect = children.remove
                switcher.patch(Mock())
                self.assertEqual(children, [previous, switcher.box, controls, after])
                button.set_visible.assert_called_once_with(False)
                switcher.stop()
                self.assertEqual(children, stock)
                self.assertEqual(button.set_visible.call_args_list, [call(False), call(visible)])


class EmbedGuardTest(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.object(selectors, 'Gtk', types.SimpleNamespace(Buildable=FakeWidget)))

    def test_column_stack_requires_the_stock_box_as_the_first_child(self):
        ui = selectors
        stock = FakeWidget(ui.STOCK_SLOT_BOX)
        stack = FakeWidget(ui.SLOT_STACK, stock, FakeWidget(ui.STOCK_SEARCH))
        self.assertIs(guard.check_column_stack(stack), stock)
        wrong = FakeWidget(ui.SLOT_STACK, FakeWidget(ui.STOCK_SEARCH), stock)
        with self.assertRaisesRegex(guard.GuardError, 'GtkBox'):
            guard.check_column_stack(wrong)

    def test_selector_requires_type_and_id_when_both_are_specified(self):
        wanted = selectors.TAB_VIEW
        right = FakeWidget(wanted)
        wrong_id = FakeWidget(replace(wanted, buildable_id='unrelated'))
        wrong_type = FakeWidget(replace(wanted, gtype='GtkBox'))
        nested = FakeWidget(selectors.Selector('GtkBox'), wrong_type, right)
        root = FakeWidget(selectors.WINDOW, wrong_id, nested)
        self.assertIs(selectors.find(root, wanted), right)
        self.assertIs(selectors.find(root, replace(wanted, buildable_id=None)), wrong_id)
        self.assertIs(selectors.find(root, selectors.WINDOW), root)
        self.assertIsNone(selectors.find(root, selectors.SIDEBAR))
        self.assertIsNone(selectors.find(None, wanted))

    def test_version_comes_from_first_release(self):
        for xml, expected in (
            (b'<component><releases><release version="51.1"/><release version="50"/></releases></component>', 51),
            (b'<component><release version="51~rc"/></component>', 51),
            (b'<component><release version="52"/><release version="51.1"/></component>', 52),
            (b'<component><release version="future"/><release version="51.1"/></component>', None),
            (b'<component><release/><release version="51.1"/></component>', None),
            (b'<component/>', None),
            (b'<component><release version="51.1">', None),
        ):
            with self.subTest(xml=xml):
                self.assertEqual(guard.release_major(xml), expected)

    def test_in_process_resource_lookup_fails_closed(self):
        with patch.object(Gio, 'resources_lookup_data', side_effect=GLib.Error('missing')) as lookup:
            self.assertIsNone(guard.installed_major())
            lookup.assert_called_once_with(selectors.APPDATA, Gio.ResourceLookupFlags.NONE)
        resource = GLib.Bytes.new(b'<component><release version="51.1"/></component>')
        with patch.object(Gio, 'resources_lookup_data', return_value=resource):
            self.assertEqual(guard.installed_major(), 51)

    def test_window_structure_without_files_view_or_view_controls(self):
        ui = selectors
        tabs = FakeWidget(ui.TAB_VIEW)
        window = fake_window(tabs)
        split = window.get_child()
        toolbar = split.get_first_child()
        self.assertEqual(guard.check_window(window, 51), guard.WindowParts(tabs, split, toolbar))
        for unsupported in (None, 50, 52):
            with self.assertRaisesRegex(guard.GuardError, 'unsupported Files major version'):
                guard.check_window(window, unsupported)
        toolbar._first = None
        with self.assertRaisesRegex(guard.GuardError, ui.SIDEBAR.buildable_id):
            guard.check_window(window, 51)

    def test_slot_requires_the_three_properties_and_stack_type(self):
        ui = selectors
        stack = FakeWidget(ui.SLOT_STACK)
        self.assertIs(guard.check_slot(fake_slot(stack)), stack)
        for name in (ui.LOCATION, ui.SEARCH_VISIBLE, ui.ICON_NAME):
            slot = fake_slot(stack)
            slot._properties.pop(name)
            with self.subTest(name=name), self.assertRaisesRegex(guard.GuardError, name):
                guard.check_slot(slot)

    def test_stack_visibility_decision(self):
        for case, expected in (
            ((True, False, False), True),
            ((True, False, True), None),
            ((True, True, False), None),
            ((True, True, True), False),
            ((False, False, False), None),
            ((False, False, True), False),
            ((False, True, False), None),
            ((False, True, True), False),
        ):
            with self.subTest(case=case):
                self.assertIs(page_visibility(*case), expected)


class SidebarTest(unittest.TestCase):
    def test_location_toggles_use_spec_uris_and_ignore_other_locations(self):
        hidden = ['trash:///', 'trash:///', 'network:///', 'file:///home/user']
        network = selectors.sidebar_location_uri('x-network-view:///')
        self.assertEqual(network, 'network:///')
        self.assertTrue(sidebar.location_hidden(network, hidden))
        self.assertTrue(sidebar.location_hidden('trash:///', hidden))
        for uri in (None, 'recent:///', 'starred:///', 'file:///home/user'):
            with self.subTest(uri=uri):
                self.assertFalse(sidebar.location_hidden(uri, hidden))
        self.assertEqual(sidebar.set_location_shown(hidden, 'trash:///', True), ['network:///', 'file:///home/user'])
        self.assertEqual(sidebar.set_location_shown(hidden, 'recent:///', False), [*hidden, 'recent:///'])
        self.assertEqual(sidebar.set_location_shown(hidden, 'network:///', False), hidden)
        self.assertEqual(sidebar.set_location_shown(hidden, 'file:///home/user', True), hidden)
        self.assertEqual(sidebar.set_location_shown(hidden, 'apps:///', False), [*hidden, 'apps:///'])
        self.assertEqual(sidebar.set_location_shown([*hidden, 'apps:///'], 'apps:///', True), hidden)

    def test_bookmark_icon_restores_the_latest_stock_value(self):
        class Row(GObject.GObject):
            start_icon = GObject.Property(type=Gio.Icon)

        original = Gio.ThemedIcon.new('folder-symbolic')
        row = Row(start_icon=original)
        changed = Mock()
        state = sidebar._BookmarkRow(row, changed)
        state.sync(row, 'starred-symbolic')
        self.assertEqual(row.props.start_icon.get_names()[0], 'starred-symbolic')
        changed.assert_not_called()

        updated = Gio.ThemedIcon.new('dialog-warning-symbolic')
        row.props.start_icon = updated
        changed.assert_called_once()
        state.sync(row, 'starred-symbolic')
        self.assertEqual(row.props.start_icon.get_names()[0], 'starred-symbolic')
        state.sync(row, None)
        self.assertEqual(row.props.start_icon, updated)

        state.sync(row, 'starred-symbolic')
        state.stop()
        self.assertEqual(row.props.start_icon, updated)

    def test_bookmark_parser_preserves_labels_and_matches_files_uris(self):
        self.assertEqual(bookmark_icons.parse_bookmarks(
            '\n file:///ignored\ninvalid\nfile:///tmp/corrupt\0entry\n'
            'file:///tmp/%41%20%23 My embedded label\r\n'
            'file:///tmp/A%20%23 Duplicate URI\n'
            'file:///tmp/B%2520C\n'
            'file:///tmp/%FF\n'
            'smb://server/share/Team%20Files\n'
            'sftp://host/home Project Files\n'
        ), (
            bookmark_icons.Bookmark('file:///tmp/A%20%23', 'My embedded label', True),
            bookmark_icons.Bookmark('file:///tmp/B%2520C', 'B%20C', True),
            bookmark_icons.Bookmark('file:///tmp/%FF', '\ufffd', True),
            bookmark_icons.Bookmark('smb://server/share/Team%20Files', 'Team Files', False),
            bookmark_icons.Bookmark('sftp://host/home', 'Project Files', False),
        ))

    def test_icon_filter_uses_symbolic_names_and_case_insensitive_search(self):
        names = bookmark_icons.symbolic_icon_names([
            'folder-symbolic', 'folder', 'folder-symbolic', 'starred-symbolic', 'audio-symbolic-rtl',
            'folder-download-symbolic',
        ])
        self.assertEqual(names, ['folder-download-symbolic', 'folder-symbolic', 'starred-symbolic'])
        self.assertEqual([name for name in names if bookmark_icons.icon_matches(name, '  FoLdEr ')], names[:2])
        self.assertTrue(all(bookmark_icons.icon_matches(name, '') for name in names))
        self.assertFalse(any(bookmark_icons.icon_matches(name, 'missing') for name in names))


class PathBarTest(unittest.TestCase):
    def test_only_the_exact_apps_folder_hides_ancestors_and_uses_the_grid_icon(self):
        apps = Gio.File.new_for_path('/tmp/andromeda/Apps')
        icon = device.computer_symbolic_icon('desktop')
        hide_ancestors, crumb_icon = path_bar.crumb_presentation(apps, apps, icon)
        self.assertTrue(hide_ancestors)
        self.assertEqual(crumb_icon.get_file().get_path(), str(ROOT / 'icons/andromeda-files-apps-symbolic.svg'))
        for location in (None, apps.get_parent(), apps.get_child('subfolder'),
                         Gio.File.new_for_path('/tmp/other/Apps')):
            with self.subTest(location=location):
                self.assertEqual(path_bar.crumb_presentation(location, apps, icon), (False, None))
        self.assertEqual(path_bar.crumb_presentation(apps, None, icon), (False, None))

    def test_computer_uses_the_sidebar_icon_without_hiding_ancestors(self):
        computer = Gio.File.new_for_uri(COMPUTER_URI)
        for chassis in ('desktop', 'laptop'):
            with self.subTest(chassis=chassis):
                icon = device.computer_symbolic_icon(chassis)
                hide_ancestors, crumb_icon = path_bar.crumb_presentation(computer, None, icon)
                self.assertFalse(hide_ancestors)
                self.assertIs(crumb_icon, icon)

    def test_symbolic_computer_icon_follows_the_chassis(self):
        for chassis in ('laptop', 'convertible', 'tablet', 'handset'):
            with self.subTest(chassis=chassis):
                icon = device.computer_symbolic_icon(chassis)
                self.assertIsInstance(icon, Gio.FileIcon)
                self.assertEqual(icon.get_file().get_path(), str(ROOT / 'icons/andromeda-files-laptop-symbolic.svg'))
        for chassis in ('desktop', 'server', 'vm', '', None):
            with self.subTest(chassis=chassis):
                self.assertTrue(device.computer_symbolic_icon(chassis).equal(Gio.ThemedIcon.new('computer-symbolic')))
        with patch.object(device, 'EXTENSION_DIR', ROOT / 'missing'):
            self.assertTrue(device.computer_symbolic_icon('laptop').equal(Gio.ThemedIcon.new('computer-symbolic')))


# Nautilus 51.1's selection-menu resource, in section order. Each item has its
# action suffix, untranslated label and, where present, hidden-when value.
_STOCK_OPEN_SECTIONS = (
    (('open-with-default-application', 'Open', 'action-disabled'),
     ('open-item-new-tab', 'Open in New _Tab', 'action-disabled'),
     ('open-item-new-window', 'Open in New _Window', 'action-disabled')),
    (('open-with-other-application', 'Open _With…', 'action-disabled'),
     ('console', 'Open in Consol_e', 'action-disabled')),
)
_STOCK_SELECTION_SECTIONS = (
    (),  # new-folder-with-selection-section
    (('extract-here', '_Extract', 'action-disabled'),
     ('extract-to', 'E_xtract to…', 'action-disabled'),
     ('open-with-other-application', 'Open _With…', 'action-disabled'),
     ('run-in-terminal', '_Run as a Program', 'action-disabled'),
     (None, '_Open', None),
     ('open-item-location', '_Open Item Location', 'action-disabled'),
     (None, '_Scripts', None)),
    (('mount-volume', '_Mount', 'action-disabled'),
     ('unmount-volume', '_Unmount', 'action-disabled'),
     ('eject-volume', '_Eject', 'action-disabled'),
     ('start-volume', '_Start', 'action-disabled'),
     ('stop-volume', '_Stop', 'action-disabled'),
     ('detect-media', '_Detect Media', 'action-disabled')),
    (('cut', 'Cu_t', None), ('copy', '_Copy', None),
     ('move-to', 'Move to…', None), ('copy-to', 'Copy to…', None)),
    (('rename', 'Rena_me…', None),
     ('paste-into', '_Paste Into Folder', 'action-disabled'),
     ('create-link-in-place', 'Create _Link', 'action-disabled'),
     ('compress', 'C_ompress…', 'action-disabled'),
     ('set-as-wallpaper', 'Set as Background…', 'action-disabled'),
     ('send-email', 'Email…', 'action-disabled'),
     ('move-to-trash', 'Mo_ve to Trash', 'action-disabled'),
     ('delete-from-trash', '_Delete From Trash…', 'action-disabled'),
     ('delete-permanently-menu-item', '_Delete Permanently…', 'action-disabled'),
     ('permanent-delete-permanently-menu-item', '_Delete Permanently…', 'action-disabled'),
     ('restore-from-trash', '_Restore From Trash', 'action-disabled'),
     ('remove-from-recent', '_Remove From Recent', 'action-disabled'),
     ('unstar', 'Unstar', 'action-disabled')),
    (('copy-network-address', '_Copy Address', None),
     ('remove-recent-server', '_Remove', 'action-disabled')),
    (),  # selection-extensions-section
    (('properties', 'P_roperties', 'action-disabled'),),
)


def _stock_selection_menu(*, folder=False):
    def sections(rows):
        menu = Gio.Menu()
        for entries in rows:
            section = Gio.Menu()
            for name, label, hidden in entries:
                row = Gio.MenuItem.new(label, f'view.{name}' if name is not None else None)
                if hidden is not None:
                    row.set_attribute_value('hidden-when', GLib.Variant('s', hidden))
                if label == '_Open':
                    row.set_attribute_value('nautilus-menu-item', GLib.Variant('s', 'open_in_view_submenu'))
                    if not folder:
                        row.set_attribute_value('hidden-when', GLib.Variant('s', 'action-missing'))
                    row.set_submenu(sections(_STOCK_OPEN_SECTIONS))
                elif label == '_Scripts':
                    row.set_attribute_value('hidden-when', GLib.Variant('s', 'action-missing'))
                    row.set_submenu(sections(((), (('open-scripts-folder', '_Open Scripts Folder',
                                                    'action-disabled'),))))
                section.append_item(row)
            menu.append_section(None, section)
        return menu

    menu = sections(_STOCK_SELECTION_SECTIONS)
    for index, mode in ((3, 'normal'), (4, 'normal'), (5, 'network')):
        section = Gio.MenuItem.new_from_model(menu, index)
        section.set_attribute_value('show-in-view', GLib.Variant('s', mode))
        if index == 3:
            section.set_attribute_value('show-in-mode', GLib.Variant('s', 'browse'))
        menu.remove(index)
        menu.insert_item(index, section)
    opens = menu.get_item_link(1, Gio.MENU_LINK_SECTION)
    if folder:
        row = Gio.MenuItem.new_from_model(opens, 2)
        row.set_action_and_target_value('doesnt-exist', None)
        opens.remove(2)
        opens.insert_item(2, row)
    else:
        row = Gio.MenuItem.new('Open With _Text Editor', 'view.open-with-default-application')
        row.set_icon(Gio.ThemedIcon.new('accessories-text-editor'))
        opens.prepend_item(row)
    extensions = menu.get_item_link(6, Gio.MENU_LINK_SECTION)
    extensions.append('Pin to Stash', 'extensions.pin')
    extensions.append_item(Gio.MenuItem.new('Open _Example', 'extensions.open("example")'))
    return menu


class StockMenuRewriteTest(unittest.TestCase):
    @staticmethod
    def _section(model, index):
        return model.get_item_link(index, Gio.MENU_LINK_SECTION)

    @staticmethod
    def _attrs(model, index):
        attributes = model.iterate_item_attributes(index)
        found = {}
        while attributes.next():
            found[attributes.get_name()] = attributes.get_value().unpack()
        return found

    def _actions(self, model):
        return [self._attrs(model, index).get('action') for index in range(model.get_n_items())]

    def _open_parts(self, model, folder):
        opens = self._section(model, 1)
        submenu = opens.get_item_link(4 if folder else 5, Gio.MENU_LINK_SUBMENU)
        return self._section(submenu, 0), self._section(submenu, 1)

    def _rewrite(self, model, enabled):
        rewritten = item_menu.rewrite_selection_menu(model, {f'view.{name}' for name in enabled}.__contains__)
        self.assertIsInstance(rewritten, Gio.Menu)
        return rewritten

    def test_file_and_folder_moves_preserve_stock_rows_attributes_and_links(self):
        for folder in (False, True):
            with self.subTest(folder=folder):
                stock = _stock_selection_menu(folder=folder)
                enabled = ['move-to', 'copy-to']
                enabled += (['open-item-new-tab', 'open-item-new-window', 'console', 'create-link-in-place']
                            if folder else ['send-email', 'set-as-wallpaper'])
                if not folder:
                    actions = self._section(stock, 4)
                    row = Gio.MenuItem.new_from_model(actions, 5)
                    row.set_attribute_value('target', GLib.Variant('s', 'test-target'))
                    actions.remove(5)
                    actions.insert_item(5, row)
                rewritten = self._rewrite(stock, enabled)
                self.assertEqual(rewritten.get_n_items(), stock.get_n_items() + 1)
                for index in range(7):
                    self.assertEqual(self._attrs(stock, index), self._attrs(rewritten, index))
                for old, new in ((0, 0), (2, 2), (5, 5), (6, 6), (7, 8)):
                    self.assertEqual(self._section(stock, old), self._section(rewritten, new))
                old_open, new_open = (self._section(model, 1) for model in (stock, rewritten))
                for i in range(old_open.get_n_items()):
                    self.assertEqual(self._attrs(old_open, i), self._attrs(new_open, i))
                self.assertEqual(self._actions(self._section(rewritten, 3)), ['view.cut', 'view.copy'])
                self.assertEqual(self._actions(self._section(rewritten, 4)), [
                    'view.rename', 'view.paste-into', 'view.compress', 'view.move-to-trash',
                    'view.delete-from-trash', 'view.delete-permanently-menu-item',
                    'view.permanent-delete-permanently-menu-item', 'view.restore-from-trash',
                    'view.remove-from-recent',
                ])
                self.assertEqual(self._actions(self._section(stock, 3))[-2:], ['view.move-to', 'view.copy-to'])

                more_section = self._section(rewritten, 7)
                self.assertEqual(self._attrs(more_section, 0)['label'], 'More')
                more = more_section.get_item_link(0, Gio.MENU_LINK_SUBMENU)
                self.assertEqual(self._actions(more), [
                    'view.move-to', 'view.copy-to',
                    *(['view.create-link-in-place'] if folder else ['view.send-email', 'view.set-as-wallpaper']),
                ])
                if not folder:
                    self.assertEqual(self._attrs(more, 2), self._attrs(self._section(stock, 4), 5))

                first, second = self._open_parts(rewritten, folder)
                if folder:
                    self.assertEqual(self._attrs(first, 1)['label'], 'Open in')
                    open_in = first.get_item_link(1, Gio.MENU_LINK_SUBMENU)
                    self.assertEqual(self._actions(open_in), [
                        'view.open-item-new-tab', 'view.open-item-new-window', 'view.console',
                    ])
                    self.assertEqual(self._attrs(open_in, 0), self._attrs(self._open_parts(stock, folder)[0], 1))
                else:
                    self.assertEqual(self._actions(first), ['view.open-with-default-application'])
                self.assertEqual(self._actions(second), ['view.open-with-other-application'])
                self.assertIsNone(item_menu.rewrite_selection_menu(rewritten, lambda _name: True))

    def test_single_row_stays_in_its_original_section_and_empty_groups_disappear(self):
        stock = _stock_selection_menu(folder=True)
        for enabled in ((), ('console', 'unstar')):
            with self.subTest(enabled=enabled):
                rewritten = self._rewrite(stock, enabled)
                self.assertEqual(rewritten.get_n_items(), stock.get_n_items())
                first, second = self._open_parts(rewritten, True)
                self.assertEqual(self._actions(first), ['view.open-with-default-application'])
                self.assertEqual(self._actions(second), [
                    'view.open-with-other-application', *(['view.console'] if enabled else []),
                ])
                file_actions = self._actions(self._section(rewritten, 4))
                self.assertEqual(file_actions[-1], 'view.unstar' if enabled else 'view.remove-from-recent')
                self.assertIsNone(item_menu.rewrite_selection_menu(rewritten, lambda _name: False))

    def test_missing_duplicate_and_misplaced_actions_leave_stock(self):
        for problem in ('missing', 'duplicate', 'misplaced'):
            with self.subTest(problem=problem):
                stock = _stock_selection_menu()
                moves = self._section(stock, 3)
                if problem != 'duplicate':
                    moves.remove(2)
                if problem != 'missing':
                    self._section(stock, 4).append('Move to…', 'view.move-to')
                enabled = Mock(return_value=True)
                self.assertIsNone(item_menu.rewrite_selection_menu(stock, enabled))
                enabled.assert_not_called()

    def test_star_is_grouped_when_present(self):
        stock = _stock_selection_menu()
        self._section(stock, 4).append('Star', 'view.star')
        rewritten = self._rewrite(stock, ('copy-to', 'star'))
        more = self._section(rewritten, 7).get_item_link(0, Gio.MENU_LINK_SUBMENU)
        self.assertEqual(self._actions(more), ['view.copy-to', 'view.star'])


class StockMenuPlacementTest(unittest.TestCase):
    def test_menu_model_places_before_map_and_observers_follow_replacement(self):
        class Popover(FakeWidget):
            pass

        class Menu(Popover):
            def __init__(self):
                super().__init__(selectors.Selector('GtkPopoverMenu'))
                self.get_mapped = Mock(return_value=False)
                self.get_menu_model = Mock(return_value=None)
                self.set_position = Mock()
                self.set_valign = Mock()
                self.set_has_arrow = Mock()
                self.set_menu_model = Mock(side_effect=self.set_model)

            def set_model(self, model=None):
                self.get_menu_model.return_value = model if model is not None else Gio.Menu()
                self.emit('notify::menu-model', None)

        def add_menu(view):
            menu = Menu()
            menu._parent, menu._next = view, view._first
            view._first = menu
            view.observe_children().emit('items-changed', 0, 0, 1)
            return menu

        first = FakeWidget(selectors.FILES_VIEW)
        stock = FakeWidget(selectors.STOCK_SLOT_BOX, first)
        placement = item_menu.StockMenuPlacement()
        gtk = item_menu.Gtk
        probe = Mock()
        probe.get_sensitive.side_effect = lambda: probe.set_action_name.call_args.args[0] in (
            'view.move-to', 'view.copy-to',
        )
        button = Mock(return_value=probe)
        with (patch.object(item_menu, 'Gtk', types.SimpleNamespace(Popover=Popover, PopoverMenu=Menu,
                                                                  Button=button,
                                                                  PositionType=gtk.PositionType, Align=gtk.Align)),
              patch.object(item_menu, 'log_once') as log):
            placement.start(stock)
            self.addCleanup(placement.stop)
            early = add_menu(first)
            early.set_position.assert_not_called()
            original = _stock_selection_menu()
            early.set_model(original)
            early.set_position.assert_called_once_with(gtk.PositionType.RIGHT)
            early.set_valign.assert_called_once_with(gtk.Align.START)
            early.set_has_arrow.assert_called_once_with(False)
            early.set_menu_model.assert_called_once_with(early.get_menu_model())
            self.assertNotEqual(early.get_menu_model(), original)
            button.assert_called_once_with(visible=False)
            probe.set_parent.assert_called_once_with(first)
            probe.unparent.assert_called_once_with()
            self.assertFalse(early._handlers)
            log.assert_not_called()

            background = add_menu(first)
            background_model = Gio.Menu()
            background_model.append('Properties', 'view.current-directory-properties')
            background.set_model(background_model)
            background.set_position.assert_called_once_with(gtk.PositionType.RIGHT)
            background.set_menu_model.assert_not_called()
            self.assertEqual(background.get_menu_model(), background_model)
            button.assert_called_once()

            unexpected = add_menu(first)
            malformed = Gio.Menu()
            malformed.append('Properties', 'view.properties')
            unexpected.set_model(malformed)
            unexpected.set_menu_model.assert_not_called()
            self.assertEqual(unexpected.get_menu_model(), malformed)
            log.assert_called_once()
            log.reset_mock()

            late = add_menu(first)
            late.emit('map')
            late.set_model()
            late.set_position.assert_not_called()
            log.assert_called_once()

            second = FakeWidget(selectors.FILES_VIEW)
            stock._first = second
            stock.observe_children().emit('items-changed', 0, 1, 1)
            detached = add_menu(first)
            detached.set_model()
            detached.set_position.assert_not_called()
            current = add_menu(second)
            current.set_model()
            current.set_position.assert_called_once_with(gtk.PositionType.RIGHT)

            pending = add_menu(second)
            with patch.object(item_menu.loader, 'active', False):
                pending.set_model(original)
            pending.set_position.assert_not_called()
            pending.set_menu_model.assert_not_called()
            self.assertEqual(pending.get_menu_model(), original)
            placement.stop()
            self.assertFalse(stock.observe_children()._handlers)
            self.assertFalse(second.observe_children()._handlers)


class EmbedWindowTest(unittest.TestCase):
    def setUp(self):
        from files_computer import page

        gtk = types.SimpleNamespace(Buildable=FakeWidget, Popover=selectors.Gtk.Popover,
                                    Editable=selectors.Gtk.Editable, TextView=selectors.Gtk.TextView)
        self.enterContext(patch.object(selectors, 'Gtk', gtk))
        self.enterContext(patch.object(page, 'ComputerPage', side_effect=lambda *_args, **_kwargs: Mock()))
        self.check_slot = self.enterContext(patch.object(guard, 'check_slot', wraps=guard.check_slot))
        self.pages = []
        self.selected = None
        self.model = FakeWidget(selectors.Selector('GListModel'))
        self.model.get_n_items = lambda: len(self.pages)
        self.model.get_item = self.pages.__getitem__
        self.tabs = FakeWidget(selectors.TAB_VIEW)
        self.tabs.get_pages = lambda: self.model
        self.tabs.get_selected_page = lambda: self.selected
        self.window = fake_window(self.tabs)
        self.owner = Mock(major=51, apps_file=None)
        self.owner.settings.get.side_effect = {embed.ENABLED_KEY: True}.get
        self.owner.sentinel.patching.return_value = nullcontext()
        self.state = embed._WindowPatch(self.owner, self.window)
        self.addCleanup(self.state.stop)

        def fake_sidebar():
            self.state._sidebar = Mock()
            self.state._sidebar.get_parent.return_value = None
            self.state._row = Mock()

        self.enterContext(patch.object(self.state, '_add_sidebar', side_effect=fake_sidebar))

    def add_tab(self, slot):
        tab = FakeWidget(selectors.Selector('AdwTabPage'), slot)
        self.pages.append(tab)
        self.model.emit('items-changed')
        return tab

    def select(self, tab):
        self.selected = tab
        self.tabs.emit('notify::selected-page')

    def drain(self):
        wait_for(lambda: not self.state._idle)
        self.owner.drop.assert_not_called()

    def test_focus_is_deferred_to_the_selected_visible_page_after_tab_switch_and_history(self):
        self.window.is_active = lambda: True
        self.owner.apps_file = Gio.File.new_for_path('/tmp/andromeda/Apps')
        computer_stack, apps_stack = FakeStack(), FakeStack()
        computer_tab = self.add_tab(fake_slot(computer_stack))
        apps_slot = fake_slot(apps_stack)
        apps_slot._properties[selectors.LOCATION] = self.owner.apps_file
        apps_tab = self.add_tab(apps_slot)
        with (patch.object(apps_page, 'AppsGridPage') as new_page, patch.object(self.state, '_sync_apps_row')):
            self.select(computer_tab)
            self.state.queue()
            self.drain()
            computer, apps = computer_stack.get_child_by_name(embed.PAGE_NAME), new_page.return_value
            computer.focus_content.assert_called_once_with(None)
            apps.focus_content.assert_not_called()

            self.select(apps_tab)
            apps.focus_content.assert_not_called()
            focus = Mock(get_parent=Mock(return_value=None), is_ancestor=Mock(return_value=False))
            self.window.get_focus = lambda: focus
            self.drain()
            apps.focus_content.assert_called_once_with(focus)
            computer.focus_content.assert_called_once_with(None)

            apps_slot._properties[selectors.LOCATION] = Gio.File.new_for_path('/tmp')
            apps_slot.emit('notify::location')
            self.drain()
            self.assertIs(apps_stack.get_visible_child(), apps_stack.get_first_child())
            apps.focus_content.assert_called_once_with(focus)

            apps_slot._properties[selectors.LOCATION] = self.owner.apps_file
            apps_slot.emit('notify::location')
            self.drain()
            self.assertEqual(apps.focus_content.call_args_list, [call(focus), call(focus)])

            self.select(computer_tab)
            self.drain()
            self.assertEqual(computer.focus_content.call_args_list, [call(None), call(focus)])

    def test_a_late_stock_focus_grab_is_repaired_only_if_it_still_owns_focus(self):
        self.window.is_active = lambda: True
        stack = FakeStack()
        self.select(self.add_tab(fake_slot(stack)))
        self.state.queue()
        self.drain()
        page = stack.get_child_by_name(embed.PAGE_NAME)
        page.focus_content.reset_mock()
        stock = stack.get_first_child()
        stock_focus = Mock(get_parent=Mock(return_value=stock), is_ancestor=lambda widget: widget == stock)
        self.window.get_focus = lambda: stock_focus
        self.window.emit('notify::focus-widget')
        page.focus_content.assert_not_called()
        self.drain()
        page.focus_content.assert_called_once_with(stock_focus)

        self.window.emit('notify::focus-widget')
        self.window.get_focus = lambda: Mock(is_ancestor=Mock(return_value=False))
        self.drain()
        page.focus_content.assert_called_once_with(stock_focus)

    def test_activation_leaves_focus_with_dialogs_popovers_and_editable_text(self):
        stack = FakeStack()
        self.select(self.add_tab(fake_slot(stack)))
        self.state.queue()
        self.drain()
        page = stack.get_child_by_name(embed.PAGE_NAME)
        page.focus_content.assert_not_called()
        self.window.is_active = lambda: True

        gtk = columns.Gtk
        popover = Mock(spec=gtk.Popover)
        edit = Mock(spec=gtk.SearchEntry, get_editable=Mock(return_value=True))
        for name, dialog, focus in (
            ('dialog', object(), None),
            ('popover', None, Mock(get_parent=Mock(return_value=popover))),
            ('entry', None, Mock(get_parent=Mock(return_value=edit))),
        ):
            with self.subTest(focus=name):
                self.window.get_visible_dialog = lambda: dialog
                self.window.get_focus = lambda: focus
                self.window.emit('notify::is-active')
                self.drain()
                page.focus_content.assert_not_called()

        self.window.get_focus = lambda: None
        page.get_mapped.return_value = False
        self.window.emit('notify::is-active')
        self.drain()
        page.focus_content.assert_not_called()
        page.get_mapped.return_value = True
        stack.emit('map')
        self.drain()
        page.focus_content.assert_called_once_with(None)
        self.state.queue()
        self.drain()
        page.focus_content.assert_called_once_with(None)

    def test_new_tab_is_checked_and_patched_when_added(self):
        self.state.queue()
        self.drain()
        stack = FakeStack()
        slot = fake_slot(stack)
        self.add_tab(slot)
        self.drain()
        self.check_slot.assert_called_once_with(slot)
        self.assertIsNotNone(stack.get_child_by_name(embed.PAGE_NAME))

    def test_swoop_share_row_follows_apps_visibility_and_quick_share_settings(self):
        keys = {embed.ENABLED_KEY: True, QUICK_SHARE_ENABLED_KEY: True}
        self.owner.settings.get.side_effect = keys.get
        self.owner.apps_file = Gio.File.new_for_path('/tmp/andromeda/Apps')
        self.select(self.add_tab(fake_slot(FakeStack())))
        self.state.queue()
        rows, apps, share = [], Mock(), Mock()
        with (patch.object(self.state, '_sidebar_row', side_effect={'Apps': apps, 'Swoop Share': share}.get)
              as make_row, patch.object(embed.Gtk.Image, 'new_from_gicon')):
            add_sidebar = self.state._add_sidebar.side_effect

            def attach_sidebar():
                add_sidebar()
                rows.append(self.state._row)
                self.state._sidebar.insert.side_effect = lambda row, index: rows.insert(index, row)
                self.state._sidebar.append.side_effect = rows.append
                self.state._sidebar.remove.side_effect = rows.remove

            self.state._add_sidebar.side_effect = attach_sidebar
            self.drain()
            computer = self.state._row
            self.assertEqual(rows, [computer, apps, share])
            self.assertEqual(make_row.call_args.args[0], 'Swoop Share')

            for hidden, enabled, expected in (
                ([sidebar.APPS_TOGGLE_URI], True, [computer, share]),
                ([], True, [computer, apps, share]),
                ([sidebar.SWOOP_SHARE_TOGGLE_URI], True, [computer, apps]),
                ([], True, [computer, apps, share]),
                ([], False, [computer, apps]),
            ):
                keys[sidebar.HIDDEN_KEY] = hidden
                keys[QUICK_SHARE_ENABLED_KEY] = enabled
                self.state.queue()
                self.drain()
                self.assertEqual(rows, expected)

    def test_swoop_share_activation_opens_and_creates_the_folder_in_the_selected_slot(self):
        self.owner.settings.get.side_effect = {embed.ENABLED_KEY: True, QUICK_SHARE_ENABLED_KEY: True}.get
        background, slot = fake_slot(FakeStack()), fake_slot(FakeStack())
        for candidate in (background, slot):
            candidate.activate_action = Mock(return_value=True)
        self.add_tab(background)
        self.select(self.add_tab(slot))
        split = self.window.get_first_child()
        split.get_collapsed = lambda: True
        split.set_show_sidebar = Mock()
        downloads = Path(self.enterContext(TemporaryDirectory())) / 'My Downloads'
        folder = downloads / 'Swoop Share'
        share = Mock()
        with (patch.object(self.state, '_sidebar_row', return_value=share),
              patch.object(embed.Gtk.Image, 'new_from_gicon'),
              patch.object(GLib, 'get_user_special_dir', return_value=str(downloads)),
              patch.object(quick_share, 'log_once') as log):
            self.state.queue()
            self.drain()
            self.assertFalse(folder.exists())
            list_box = self.state._sidebar
            self.state._sidebar_activated(list_box, share)
            self.assertTrue(folder.is_dir())
            opened = call(selectors.OPEN_LOCATION, GLib.Variant('s', folder.as_uri()))
            self.assertEqual(slot.activate_action.call_args_list, [opened])
            background.activate_action.assert_not_called()
            split.set_show_sidebar.assert_called_once_with(False)

            received = folder / 'received.txt'
            received.touch()
            self.state._sidebar_activated(list_box, share)
            self.assertTrue(received.is_file())
            log.assert_not_called()

            received.unlink()
            folder.rmdir()
            self.state._sidebar_activated(list_box, share)
            self.assertTrue(folder.is_dir())
            self.assertEqual(list(folder.iterdir()), [])

            folder.rmdir()
            downloads.rmdir()
            downloads.touch()
            self.state._sidebar_activated(list_box, share)
            log.assert_called_once()
            self.assertEqual(slot.activate_action.call_args_list, [opened, opened, opened, opened])

    def test_swoop_share_selection_tracks_the_selected_slot_location(self):
        self.owner.settings.get.side_effect = {embed.ENABLED_KEY: True, QUICK_SHARE_ENABLED_KEY: True}.get
        slot = fake_slot(FakeStack())
        tab = self.add_tab(slot)
        self.select(tab)
        downloads = Path(self.enterContext(TemporaryDirectory()))
        share = Mock()
        with (patch.object(self.state, '_sidebar_row', return_value=share),
              patch.object(embed.Gtk.Image, 'new_from_gicon'),
              patch.object(GLib, 'get_user_special_dir', return_value=str(downloads))):
            self.state.queue()
            self.drain()
            list_box = self.state._sidebar
            list_box.select_row.assert_called_with(self.state._row)

            folder = Gio.File.new_for_uri(f'{downloads.as_uri()}/%53woop%20Share')
            slot._properties[selectors.LOCATION] = folder
            slot.emit('notify::location')
            self.drain()
            list_box.select_row.assert_called_with(share)

            pending = self.add_tab(fake_slot())
            self.select(pending)
            self.drain()
            share.set_sensitive.assert_called_with(False)
            list_box.unselect_all.assert_called_with()
            list_box.select_row.reset_mock()
            self.select(tab)
            self.drain()
            share.set_sensitive.assert_called_with(True)
            list_box.select_row.assert_called_with(share)

            list_box.select_row.reset_mock()
            list_box.unselect_all.reset_mock()
            slot._properties[selectors.LOCATION] = folder.get_child('Nested')
            slot.emit('notify::location')
            self.drain()
            list_box.select_row.assert_not_called()
            list_box.unselect_all.assert_called_with()

    def test_apps_child_is_lazy_and_yields_to_stock_search(self):
        self.owner.apps_file = Gio.File.new_for_path('/tmp/andromeda/Apps')
        stack = FakeStack()
        slot = fake_slot(stack)
        keys = selectors
        with (patch.object(apps_page, 'AppsGridPage') as new_page,
              patch.object(self.state, '_sync_apps_row')):
            self.select(self.add_tab(slot))
            self.state.queue()
            self.drain()
            new_page.assert_not_called()

            slot._properties[keys.LOCATION] = Gio.File.new_for_uri('file:///tmp/andromeda/%41pps')
            slot.emit(f'notify::{keys.LOCATION}')
            self.drain()
            new_page.assert_called_once_with()
            grid = new_page.return_value
            self.assertIs(stack.get_visible_child(), grid)

            slot._properties[keys.SEARCH_VISIBLE] = True
            slot.emit(f'notify::{keys.SEARCH_VISIBLE}')
            self.drain()
            self.assertIs(stack.get_visible_child(), stack.get_first_child())
            slot._properties[keys.SEARCH_VISIBLE] = False
            slot.emit(f'notify::{keys.SEARCH_VISIBLE}')
            self.drain()
            self.assertIs(stack.get_visible_child(), grid)

        self.state.stop()
        grid.stop.assert_called_once_with()
        self.assertIsNone(stack.get_child_by_name(embed.APPS_PAGE_NAME))
        self.assertIs(stack.get_visible_child(), stack.get_first_child())

    def test_apps_observes_the_stock_view_child_and_never_activates_its_action(self):
        ui = selectors
        self.owner.apps_file = Gio.File.new_for_path('/tmp/andromeda/Apps')
        self.owner.settings.get.side_effect = {columns.ENABLED_KEY: False}.get
        stack = FakeStack()
        slot = fake_slot(stack)
        slot._properties[ui.LOCATION] = self.owner.apps_file
        slot.activate_action = Mock()
        overlay = FakeWidget(ui.VIEW_OVERLAY, FakeWidget(ui.GRID_VIEW))
        stack.get_first_child()._first = FakeWidget(ui.FILES_VIEW, overlay)
        with (patch.object(apps_page, 'AppsGridPage') as new_page,
              patch.object(self.state, '_sync_apps_row')):
            self.select(self.add_tab(slot))
            self.state.queue()
            self.drain()
            page = new_page.return_value
            self.assertEqual(page.set_mode.call_args, call(ui.GRID_MODE))
            overlay._first = FakeWidget(ui.LIST_VIEW)
            overlay.emit('notify::child')
            self.drain()
            self.assertEqual(page.set_mode.call_args, call(ui.LIST_MODE))
            self.assertIs(stack.get_visible_child(), page)
            slot.activate_action.assert_not_called()
        self.state.stop()
        self.assertFalse(overlay._handlers)

    def test_reopened_background_tabs_show_their_page_when_the_location_arrives(self):
        self.owner.apps_file = Gio.File.new_for_path('/tmp/andromeda/Apps')
        original = self.add_tab(fake_slot(FakeStack()))
        self.select(original)
        with (patch.object(apps_page, 'AppsGridPage', side_effect=Mock),
              patch.object(self.state, '_sync_apps_row')):
            self.state.queue()
            self.drain()
            for name, location in ((embed.PAGE_NAME, Gio.File.new_for_uri(COMPUTER_URI)),
                                   (embed.APPS_PAGE_NAME, self.owner.apps_file)):
                with self.subTest(page=name):
                    closed_stack = FakeStack()
                    closed = fake_slot(closed_stack)
                    closed._properties[selectors.LOCATION] = location
                    tab = self.add_tab(closed)
                    self.select(tab)
                    self.drain()
                    previous = closed_stack.get_child_by_name(name)
                    self.assertIsNotNone(previous)

                    self.pages.remove(tab)
                    self.model.emit('items-changed')
                    self.select(original)
                    self.assertIsNone(closed_stack.get_child_by_name(name))

                    stack = FakeStack()
                    reopened = fake_slot(stack)
                    reopened._properties[selectors.LOCATION] = None
                    reopened_tab = self.add_tab(reopened)
                    self.drain()
                    self.assertIs(stack.get_visible_child(), stack.get_first_child())
                    self.assertIsNone(stack.get_child_by_name(embed.APPS_PAGE_NAME))

                    reopened._properties[selectors.LOCATION] = location
                    reopened.emit(f'notify::{selectors.LOCATION}')
                    self.drain()
                    restored = stack.get_child_by_name(name)
                    self.assertIsNotNone(restored)
                    self.assertIsNot(restored, previous)
                    self.assertIs(stack.get_visible_child(), restored)
                    self.assertIs(self.state._selected_slot(), original.get_child())

                    self.pages.remove(reopened_tab)
                    self.model.emit('items-changed')

    def test_slot_waits_for_child_notification_without_blocking_other_tabs(self):
        waiting = fake_slot()
        self.select(self.add_tab(waiting))
        stock_stack = FakeStack()
        self.add_tab(fake_slot(stock_stack))
        self.state.queue()
        self.drain()
        self.assertFalse(self.state.has_page())
        self.assertIsNotNone(stock_stack.get_child_by_name(embed.PAGE_NAME))

        stack = FakeStack()
        waiting._first = stack
        self.assertFalse(self.state._idle)
        waiting.emit('notify::child')
        self.assertTrue(self.state._idle)
        self.drain()
        self.assertTrue(self.state.has_page())
        self.assertIsNotNone(stack.get_child_by_name(embed.PAGE_NAME))
        waiting.emit('notify::child')
        self.assertFalse(self.state._idle)

    def test_wrong_slot_or_stack_type_leaves_that_tab_alone(self):
        stack = FakeStack()
        good = self.add_tab(fake_slot(stack))
        self.select(good)
        self.state.queue()
        self.drain()
        computer = stack.get_child_by_name(embed.PAGE_NAME)
        self.assertIsNotNone(computer)

        bad_slots = (FakeWidget(selectors.Selector('GtkBox')), fake_slot(FakeWidget(selectors.Selector('GtkBox'))))
        for slot in bad_slots:
            with self.subTest(slot=slot), redirect_stderr(io.StringIO()) as errors:
                self.check_slot.reset_mock()
                self.owner.refresh_menus.reset_mock()
                self.select(self.add_tab(slot))
                self.drain()
                self.assertFalse(self.state.has_page())
                self.state._row.set_sensitive.assert_called_with(False)
                self.owner.refresh_menus.assert_called()
                self.select(good)
                self.drain()
                self.assertTrue(self.state.has_page())
                self.assertIs(stack.get_child_by_name(embed.PAGE_NAME), computer)
                self.check_slot.assert_called_once_with(slot)
                self.assertEqual(errors.getvalue().count('leaving tab stock'), 1)

    def test_restoring_the_stock_view_during_window_stop_leaves_no_idle(self):
        slot = fake_slot(FakeStack())
        self.select(self.add_tab(slot))
        self.state.queue()
        self.drain()
        stock, page = Mock(), Mock()
        stack = Mock(get_visible_child=Mock(return_value=page))
        page.get_parent.return_value = stack
        stack.set_visible_child.side_effect = lambda _child: slot.emit('notify::location')
        column_slot = columns.ColumnSlot(self.owner.settings, self.state.queue, self.owner.sentinel)
        column_slot.stock_can_focus = False
        column_slot.stock = lambda: stock
        column_slot.stack = lambda: stack
        column_slot.page = page
        column_slot.preview = Mock()
        column_slot.preview_frame = Mock(get_parent=Mock(return_value=None))
        self.state._slots[hash(slot)].columns = column_slot

        self.state.stop()
        stock.set_can_focus.assert_called_once_with(False)
        stack.set_visible_child.assert_called_once_with(stock)
        stack.remove.assert_called_once_with(page)
        self.assertFalse(self.state._idle)


class EmbedLaunchTest(unittest.TestCase):
    def setUp(self):
        from files_computer import page

        self.enterContext(patch.object(selectors, 'Gtk', types.SimpleNamespace(Buildable=FakeWidget)))
        self.enterContext(patch.object(page, 'ComputerPage', side_effect=lambda *_args, **_kwargs: Mock()))
        self.enterContext(patch.object(guard, 'installed_major', return_value=51))
        self.enterContext(patch.object(embed, 'prepare_apps_folder', return_value=None))
        sentinel = self.enterContext(patch.object(embed, 'CrashSentinel')).return_value
        sentinel.patching.return_value = nullcontext()
        self.open = self.enterContext(patch.object(embed, '_open'))

        def fake_sidebar(state):
            state._sidebar = Mock()
            state._sidebar.get_parent.return_value = None
            state._row = Mock()

        self.enterContext(patch.object(embed._WindowPatch, '_add_sidebar', fake_sidebar))
        self.windows = []
        self.active = None
        self.app = FakeWidget(selectors.Selector('NautilusApplication'))
        self.app.get_windows = lambda: self.windows
        self.app.get_active_window = lambda: self.active
        self.app.connect_after = lambda name, callback: self.app.connect(f'after::{name}', callback)
        actions = Gio.SimpleActionGroup()
        self.app.lookup_action = actions.lookup_action
        self.app.add_action = actions.add_action
        self.app.remove_action = actions.remove_action
        self.keys = {embed.ENABLED_KEY: True, embed.ON_LAUNCH_KEY: True}
        settings = Mock()
        settings.get.side_effect = self.keys.get
        self.embedding = embed.Embedding(self.app, settings, None)
        self.addCleanup(self.app.emit, 'shutdown')
        self.home = Gio.File.new_for_path(GLib.get_home_dir())

    def add_window(self, patched=True):
        tabs = FakeWidget(selectors.TAB_VIEW)
        tabs.pages = []
        model = FakeWidget(selectors.Selector('GListModel'))
        model.get_n_items = lambda: len(tabs.pages)
        model.get_item = tabs.pages.__getitem__
        tabs.get_pages = lambda: model
        tabs.get_selected_page = lambda: tabs.pages[-1] if tabs.pages else None
        window = fake_window(tabs)
        window_id = len(self.windows) + 1
        window.get_id = lambda: window_id
        self.windows.append(window)
        if patched:
            self.embedding._window_added(self.app, window)
        return window

    def test_hostname_read_is_shared_and_cached_until_stop(self):
        desktop = Gio.ThemedIcon.new('computer-symbolic')
        self.assertTrue(self.embedding.computer_icon.equal(desktop))
        with patch.object(embed, 'read_hostname') as read:
            self.embedding._read_hostname()
            self.embedding._read_hostname()
            self.assertEqual(read.call_count, 1)
            cancellable, ready = read.call_args.args
            self.assertFalse(cancellable.is_cancelled())
            self.assertTrue(self.embedding.computer_icon.equal(desktop))

            proxy = Mock(get_cached_property=Mock(return_value=GLib.Variant('s', 'laptop')))
            ready(proxy)
            self.assertIs(self.embedding.hostname, proxy)
            self.assertTrue(self.embedding.computer_icon.equal(device.computer_symbolic_icon('laptop')))
            self.embedding._read_hostname()
            self.assertEqual(read.call_count, 1)
        self.app.emit('shutdown')
        self.assertTrue(cancellable.is_cancelled())

    def test_customize_action_opens_a_window_and_waits_for_apps(self):
        apps_file = Gio.File.new_for_path('/tmp/andromeda/Apps')
        self.embedding.apps_file = apps_file
        self.app.open = Mock()
        info = Mock(get_id=Mock(return_value=SYSTEM_ID))

        def open_window(_files, _hint):
            self.active = self.add_window()
            self.active.present = Mock()
            self.slot = self.add_tab(self.active, loading=True)

        self.app.open.side_effect = open_window
        action = self.app.lookup_action(embed.APP_CUSTOMIZE_ACTION)
        with (patch.object(apps_page, '_installed_apps', return_value=[info]),
              patch.object(apps_page, '_editable', return_value=True),
              patch.object(apps_page, 'AppsGridPage') as grid,
              patch.object(embed._WindowPatch, '_sync_apps_row')):
            action.activate(GLib.Variant('(ss)', (SYSTEM_ID, 'icon')))
            self.app.open.assert_called_once_with([apps_file], selectors.NEW_WINDOW_HINT)
            self.active.present.assert_called_once_with()
            self.drain()
            self.open.assert_called_once_with(self.slot, apps_file.get_uri())
            grid.assert_not_called()
            self.slot._properties[selectors.LOCATION] = apps_file
            self.slot.emit('notify::location')
            self.drain()
            grid.return_value.customize_app.assert_called_once_with(SYSTEM_ID, 'change-icon')
            self.slot.emit('notify::location')
            self.drain()
            grid.return_value.customize_app.assert_called_once()
        self.app.emit('shutdown')
        self.assertIsNone(self.app.lookup_action(embed.APP_CUSTOMIZE_ACTION))

    def test_customize_presents_the_existing_window_during_activation(self):
        self.embedding.apps_file = Gio.File.new_for_path('/tmp/andromeda/Apps')
        self.active = self.add_window()
        self.active.present = Mock()
        self.app.open = Mock()
        state = self.embedding._windows[hash(self.active)]
        info = Mock(get_id=Mock(return_value=SYSTEM_ID))
        action = self.app.lookup_action(embed.APP_CUSTOMIZE_ACTION)
        with (patch.object(apps_page, '_installed_apps', return_value=[info]),
              patch.object(apps_page, '_editable', return_value=True),
              patch.object(state, 'queue_customize') as queue):
            self.active.present.side_effect = lambda: queue.assert_called_once_with(SYSTEM_ID, 'rename')
            action.activate(GLib.Variant('(ss)', (SYSTEM_ID, 'rename')))
        self.active.present.assert_called_once_with()
        self.app.open.assert_not_called()

    def test_customize_reset_directly_handles_a_fixture(self):
        data = Path(self.enterContext(TemporaryDirectory()))
        entries = data / 'applications'
        entries.mkdir()
        entry = entries / SYSTEM_ID
        entry.write_text('[Desktop Entry]\nType=Application\nName=Fixture\nExec=/usr/bin/true\n')
        overrides = app_overrides.AppOverrides(data)
        overrides.change(SYSTEM_ID, str(entry), name='Custom Fixture')
        info = GioUnix.DesktopAppInfo.new_from_filename(str(entry))
        self.app.open = Mock()
        self.assertIsNone(self.embedding.apps_file)
        action = self.app.lookup_action(embed.APP_CUSTOMIZE_ACTION)
        with (patch.object(apps_page, '_installed_apps', return_value=[info]),
              patch.object(app_overrides, 'AppOverrides', return_value=overrides),
              patch.object(embed, 'log_once') as log):
            action.activate(GLib.Variant('(ss)', ('unknown.desktop', 'reset')))
            action.activate(GLib.Variant('(ss)', (SYSTEM_ID, 'unknown')))
            self.assertEqual(log.call_count, 2)
            self.assertIn('Name=Custom Fixture', entry.read_text())
            action.activate(GLib.Variant('(ss)', (SYSTEM_ID, 'reset')))
        self.assertIn('Name=Fixture\n', entry.read_text())
        self.assertNotIn('X-Andromeda-', entry.read_text())
        self.app.open.assert_not_called()

    def test_customize_with_the_apps_page_off_is_ignored_and_logged_once(self):
        self.assertIsNone(self.embedding.apps_file)
        self.app.open = Mock()
        action = self.app.lookup_action(embed.APP_CUSTOMIZE_ACTION)
        stderr = io.StringIO()
        with (patch.object(callbacks, '_logged', False), redirect_stderr(stderr),
              patch.object(apps_page, '_installed_apps') as installed):
            for verb in ('rename', 'icon', 'rename'):
                action.activate(GLib.Variant('(ss)', (SYSTEM_ID, verb)))
        self.assertEqual(stderr.getvalue().count('App customization requires the Apps page in Files'), 1)
        self.app.open.assert_not_called()
        installed.assert_not_called()

    def add_tab(self, window, *, home=False, loading=False):
        slot = fake_slot(FakeStack())
        if home:
            slot._properties[selectors.LOCATION] = self.home
        slot._properties[selectors.ALLOW_STOP] = loading
        tabs = selectors.find(window, selectors.TAB_VIEW)
        tabs.pages.append(FakeWidget(selectors.Selector('AdwTabPage'), slot))
        tabs.get_pages().emit('items-changed')
        tabs.emit('notify::selected-page')
        return slot

    def activate(self, stock=None):
        self.app.emit('activate')
        result = stock() if stock is not None else None
        self.app.emit('after::activate')
        return result

    def drain(self):
        wait_for(lambda: not self.embedding._launch_idle
                 and all(not state._idle for state in self.embedding._windows.values()))

    def finish_loading(self, slot):
        slot._properties[selectors.ALLOW_STOP] = False
        slot.emit(f'notify::{selectors.ALLOW_STOP}')
        self.drain()

    def test_new_window_can_be_patched_after_activate(self):
        self.active = self.add_window()
        self.add_tab(self.active)
        self.drain()
        self.app.emit('activate')
        window = self.add_window(patched=False)
        slot = self.add_tab(window, home=True, loading=True)
        self.app.emit('after::activate')
        self.embedding._window_added(self.app, window)
        self.drain()
        self.open.assert_not_called()

        self.finish_loading(slot)
        # Returning to Home later must not consume the activation again.
        slot.emit(f'notify::{selectors.LOCATION}')
        self.drain()
        self.open.assert_called_once_with(slot, COMPUTER_URI)

    def test_activate_reuses_an_existing_home_window(self):
        self.active = self.add_window()
        self.add_tab(self.active)
        # Wayland may not update the application's active window until after activate.
        home_slot = self.add_tab(self.add_window(), home=True)
        self.drain()
        self.activate()
        self.drain()
        self.open.assert_called_once_with(home_slot, COMPUTER_URI)

    def test_activate_opens_a_home_tab_in_the_existing_window(self):
        self.active = self.add_window()
        self.add_tab(self.active)
        self.drain()
        slot = self.activate(lambda: self.add_tab(self.active, home=True, loading=True))
        self.drain()
        self.open.assert_not_called()
        self.finish_loading(slot)
        self.open.assert_called_once_with(slot, COMPUTER_URI)

    def test_activate_with_open_on_launch_off_leaves_home(self):
        self.keys[embed.ON_LAUNCH_KEY] = False
        self.activate(lambda: self.add_tab(self.add_window(), home=True))
        self.drain()
        self.open.assert_not_called()

    def test_second_activate_replaces_a_request_still_waiting_for_home(self):
        first = self.activate(lambda: self.add_tab(self.add_window(), home=True, loading=True))
        self.drain()
        second = self.activate(lambda: self.add_tab(self.add_window(), home=True, loading=True))
        self.drain()
        self.finish_loading(first)
        self.open.assert_not_called()
        self.finish_loading(second)
        self.open.assert_called_once_with(second, COMPUTER_URI)

    def test_leaving_home_during_load_cancels_the_redirect(self):
        slot = self.activate(lambda: self.add_tab(self.add_window(), home=True, loading=True))
        self.drain()
        slot._properties[selectors.LOCATION] = Gio.File.new_for_path('/tmp')
        self.finish_loading(slot)
        slot._properties[selectors.LOCATION] = self.home
        slot.emit(f'notify::{selectors.LOCATION}')
        self.drain()
        self.open.assert_not_called()

    def test_explicit_home_launch_has_no_activation_request(self):
        self.add_tab(self.add_window(), home=True)
        self.drain()
        self.open.assert_not_called()

    def test_unpatched_window_expires_at_idle(self):
        self.app.emit('activate')
        window = self.add_window(patched=False)
        self.add_tab(window, home=True)
        self.app.emit('after::activate')
        self.drain()
        self.embedding._window_added(self.app, window)
        self.drain()
        self.open.assert_not_called()


class CrashSentinelTest(unittest.TestCase):
    def setUp(self):
        self.directory = Path(self.enterContext(TemporaryDirectory()))
        self.sentinel = CrashSentinel(self.directory)

    def test_two_crashes_survive_restart_until_reset(self):
        self.assertTrue(self.sentinel.check_startup())
        self.sentinel.marker.touch()
        self.assertTrue(self.sentinel.check_startup())
        self.assertEqual(self.sentinel.hits, 1)
        self.assertFalse(self.sentinel.marker.exists())
        self.assertTrue(CrashSentinel(self.directory).check_startup())

        self.sentinel.marker.touch()
        restarted = CrashSentinel(self.directory)
        self.assertFalse(restarted.check_startup())
        self.assertFalse(restarted.marker.exists())
        self.assertEqual(restarted.counter.read_text().strip(), '2')
        self.assertFalse(CrashSentinel(self.directory).check_startup())
        restarted.reset()
        self.assertFalse(restarted.counter.exists())
        self.assertTrue(CrashSentinel(self.directory).check_startup())

    def test_patching_restarts_one_shot_and_clear_cancels_it(self):
        with patch.object(GLib, 'timeout_add', side_effect=[71, 72, 73]) as timeout, \
                patch.object(GLib, 'source_remove') as remove:
            with self.sentinel.patching():
                self.assertTrue(self.sentinel.marker.exists())
                timeout.assert_not_called()
            timeout.assert_called_once_with(2000, self.sentinel._expire)
            with self.sentinel.patching():
                remove.assert_called_once_with(71)
                self.assertTrue(self.sentinel.marker.exists())
            self.assertEqual(timeout.call_count, 2)
            self.assertEqual(self.sentinel._expire(), GLib.SOURCE_REMOVE)
            self.assertFalse(self.sentinel.marker.exists())
            with self.sentinel.patching():
                pass
            self.sentinel.clear()
            remove.assert_called_with(73)
            self.assertFalse(self.sentinel.marker.exists())


class DriveTest(unittest.TestCase):
    def test_group_rules(self):
        root_device = '/dev/nvme0n1p2'
        cases = [
            ('root', Group.SYSTEM, dict(path='/')),
            ('boot', Group.SYSTEM, dict(path='/boot')),
            ('boot efi', Group.SYSTEM, dict(path='/boot/efi')),
            ('efi', Group.SYSTEM, dict(path='/efi')),
            ('swap', Group.SYSTEM, dict(swap=Usage(1024, 2048))),
            ('sysroot subvolume', Group.SYSTEM,
             dict(path='/sysroot', device=root_device, fs_type='btrfs', fs_root='/root')),
            ('var subvolume', Group.SYSTEM,
             dict(path='/var/lib/machines', device=root_device, fs_type='btrfs', fs_root='/machines')),
            ('home subvolume', Group.SYSTEM,
             dict(path='/home', device=root_device, fs_type='btrfs', fs_root='/home')),
            ('usr subvolume', Group.SYSTEM,
             dict(path='/usr', device=root_device, fs_type='btrfs', fs_root='/usr')),
            ('home on separate disk', Group.INTERNAL,
             dict(path='/home', device='/dev/sda1', fs_type='btrfs', fs_root='/home')),
            ('ordinary mount of root device', Group.INTERNAL,
             dict(path='/var/data', device=root_device, fs_type='ext4')),
            ('same device outside system paths', Group.INTERNAL,
             dict(path='/home-backups', device=root_device, fs_type='btrfs', fs_root='/backup')),
            ('fixed volume', Group.INTERNAL, dict(mounted=False, device='/dev/sdb1')),
            ('fixed mount', Group.INTERNAL, dict(path='/mnt/storage', device='/dev/sdb2')),
            ('usb', Group.REMOVABLE, dict(path='/run/media/USB', removable=True)),
            ('sd', Group.REMOVABLE, dict(mounted=False, device='/dev/mmcblk0p1', can_eject=True)),
            ('optical', Group.DISCS, dict(mounted=False, optical=True, can_eject=True)),
            ('dvd', Group.DISCS, dict(path='/media/DISC', device='/dev/sr0', fs_type='udf')),
            ('loop iso', Group.DISCS, dict(path='/mnt/image', device='/dev/loop1', fs_type='iso9660')),
            ('non-iso loop', Group.INTERNAL, dict(path='/mnt/image', device='/dev/loop1', fs_type='ext4')),
            ('smb', Group.NETWORK, dict(uri='smb://server/share', can_eject=True)),
            ('sftp', Group.NETWORK, dict(uri='sftp://server/share')),
            ('ftp', Group.NETWORK, dict(uri='ftp://server/share')),
            ('dav', Group.NETWORK, dict(uri='davs://server/share')),
            ('afp', Group.NETWORK, dict(uri='afp://server/share')),
            ('google-drive', Group.NETWORK, dict(uri='google-drive://user@example.com/')),
            ('onedrive', Group.NETWORK, dict(uri='onedrive://user@example.com/')),
            ('kernel nfs', Group.NETWORK, dict(uri='file:///mnt/nfs', path='/mnt/nfs', fs_type='nfs4')),
            ('fuse rclone', Group.NETWORK, dict(uri='file:///mnt/cloud', path='/mnt/cloud', fs_type='fuse.rclone')),
            ('pathless gio mount', Group.NETWORK, dict(uri='other://server/share')),
            ('mtp', Group.REMOVABLE, dict(uri='mtp://[usb:001,002]/')),
            ('gphoto2', Group.REMOVABLE, dict(uri='gphoto2://[usb:001,002]/')),
            ('afc', Group.REMOVABLE, dict(uri='afc://phone/')),
            ('paired phone fixture', Group.PHONE, dict(uri='sftp://phone/files', paired_phone=True)),
        ]
        for name, expected, fields in cases:
            with self.subTest(name=name):
                self.assertEqual(classify(Drive(name, name, **fields), root_device), expected)

    def test_root_alias_only_appears_when_system_is_hidden(self):
        root = Drive('root', 'Filesystem root', 'file:///', '/', '/dev/sda1')
        boot = Drive('boot', 'Boot', 'file:///boot', '/boot', '/dev/sda2')
        data = Drive('data', 'Data', 'file:///data', '/data', '/dev/sdb1')
        drives = [data, boot, root]
        with patch.object(GLib, 'get_os_info', return_value='Example Linux') as get_os_info:
            groups = group_drives(iter(drives), False)
            system = group_drives(iter(drives), True)
        self.assertEqual(get_os_info.call_args_list, [call('NAME'), call('NAME')])
        named_root = replace(root, name='Example Linux')
        self.assertEqual(groups[Group.SYSTEM], [])
        self.assertEqual(Group.INTERNAL.value, 'Drives')
        self.assertEqual(groups[Group.INTERNAL], [named_root, data])
        self.assertEqual(system[Group.SYSTEM], [boot, named_root])
        self.assertEqual(system[Group.INTERNAL], [data])

    def test_os_name_falls_back_to_system(self):
        with patch.object(GLib, 'get_os_info', return_value=None) as get_os_info:
            self.assertEqual(os_name(), 'System')
        get_os_info.assert_called_once_with('NAME')

    def test_disk_caption(self):
        cases = [
            (('ext4', '  Workstation\tSSD  ', ' Example  Vendor '), 'Example Vendor Workstation SSD · ext4'),
            (('btrfs', ' EG6   KIOXIA 512GB ', '', True), 'EG6 KIOXIA 512GB · Btrfs · Encrypted'),
            (('xfs',), 'XFS'),
            (('ext4', '', 'Example Vendor'), 'Example Vendor · ext4'),
            (('f2fs', 'EG6 KIOXIA 512GB', 'Kioxia'), 'EG6 KIOXIA 512GB · F2FS'),
            (('futurefs', 'Disk'), 'Disk · futurefs'),
            (('ext3',), 'ext3'),
            (('bcachefs',), 'bcachefs'),
            (('zfs',), 'ZFS'),
        ]
        for fields, caption in cases:
            with self.subTest(fields=fields):
                self.assertEqual(disk_caption(*fields), caption)

    def test_disk_line(self):
        self.assertEqual(disk_line('  Workstation\tSSD  ', ' Example  Vendor '), 'Example Vendor Workstation SSD')
        self.assertEqual(disk_line(' EG6   KIOXIA 512GB ', 'kioxia'), 'EG6 KIOXIA 512GB')
        self.assertEqual(disk_line('SSD'), 'SSD')
        self.assertEqual(disk_line('  ', 'Example Vendor'), '')

    def test_udisks_matches_device_aliases_and_follows_crypto_backing(self):
        block_iface = 'org.freedesktop.UDisks2.Block'
        drive_iface = 'org.freedesktop.UDisks2.Drive'
        partition = '/org/freedesktop/UDisks2/block_devices/nvme0n1p2'
        mapper = '/org/freedesktop/UDisks2/block_devices/dm_0'
        disk = '/org/freedesktop/UDisks2/drives/EG6'
        reply = GLib.Variant('(a{oa{sa{sv}}})', ({
            mapper: {block_iface: {
                'Device': GLib.Variant('ay', b'/dev/dm-0\0'),
                'PreferredDevice': GLib.Variant('ay', b'/dev/mapper/luks-root\0'),
                'Symlinks': GLib.Variant('aay', [b'/dev/disk/by-id/dm-root\0']),
                'CryptoBackingDevice': GLib.Variant('o', partition),
                'Drive': GLib.Variant('o', '/'),
            }},
            partition: {block_iface: {
                'Device': GLib.Variant('ay', b'/dev/nvme0n1p2\0'),
                'CryptoBackingDevice': GLib.Variant('o', '/'),
                'Drive': GLib.Variant('o', disk),
            }},
            disk: {drive_iface: {
                'Model': GLib.Variant('s', ' EG6   KIOXIA 512GB '),
                'Vendor': GLib.Variant('s', 'KIOXIA'),
            }},
        },))
        objects, = reply.unpack()
        for device in ('/dev/dm-0', '/dev/mapper/luks-root', '/dev/disk/by-id/dm-root'):
            with self.subTest(device=device):
                self.assertEqual(_root_disk_details(objects, device), (' EG6   KIOXIA 512GB ', 'KIOXIA', True))
        self.assertEqual(_root_disk_details(objects, '/dev/nvme0n1p2'), (' EG6   KIOXIA 512GB ', 'KIOXIA', False))
        objects[disk][drive_iface]['Model'] = ''
        self.assertEqual(_root_disk_details(objects, '/dev/mapper/luks-root'), ('', 'KIOXIA', True))
        del objects[disk]
        self.assertEqual(_root_disk_details(objects, '/dev/mapper/luks-root'), ('', '', False))

    def test_parse_swaps(self):
        swaps = parse_swaps(b'Filename Type Size Used Priority\n'
                            b'/dev/zram0 partition 2048 256 100\n'
                            b'/swap\\040file file 1024 4 -2\n'
                            b'/malformed file 0 50 -2\n')
        self.assertEqual([(drive.device, drive.swap) for drive in swaps],
                         [('/dev/zram0', Usage(1792 * 1024, 2048 * 1024)),
                          ('/swap file', Usage(1020 * 1024, 1024 * 1024))])

    def test_usage_caption_and_level_bar(self):
        from files_computer import page

        usage = Usage(120_000_000_000, 512_000_000_000)
        self.assertEqual(usage.caption, f'{GLib.format_size(usage.free)} free of {GLib.format_size(usage.total)}')
        self.assertEqual(usage.fraction, 392 / 512)
        with patch.object(page.Gtk, 'LevelBar') as new_bar:
            bar = page._usage_bar()
            new_bar.assert_called_once_with(min_value=0, max_value=1, visible=False)
            self.assertEqual(bar.add_offset_value.call_args_list,
                             [call('low', 0.75), call('high', 0.9), call('full', 1.0)])
            caption = Mock()
            page.ComputerPage._update_usage(bar, caption, usage)
            bar.set_value.assert_called_once_with(usage.fraction)
            caption.set_label.assert_called_once_with(usage.caption)

    def test_adapter_merges_unix_mounts_and_only_observes_monitor_signals(self):
        def entry(mount_path, fs_type, fs_root='/', options='', device='/dev/sda1'):
            mount = Mock()
            mount.get_mount_path.return_value = mount_path
            mount.get_device_path.return_value = device
            mount.get_fs_type.return_value = fs_type
            mount.get_root_path.return_value = fs_root
            mount.get_options.return_value = options
            mount.guess_name.return_value = mount_path
            mount.guess_icon.return_value = Gio.ThemedIcon.new('drive-harddisk')
            mount.guess_should_display.return_value = False
            return mount

        root, home, bind = (entry('/', 'btrfs', '/root', 'subvol=/root', '/dev/sda1[/root]'),
                            entry('/home', 'btrfs', '/home', 'subvol=/home', '/dev/sda1[/home]'),
                            entry('/home/user/mirror', 'btrfs', '/home/user/dir', 'subvol=/home'))
        mount = Mock()
        mount.get_root.return_value = Gio.File.new_for_path('/')
        mount.is_shadowed.return_value = False
        mount.get_volume.return_value = mount.get_drive.return_value = None
        mount.get_icon.return_value = Gio.ThemedIcon.new('drive-harddisk')
        mount.get_name.return_value = 'Root'
        monitor = Mock()
        monitor.get_mounts.return_value = [mount]
        monitor.get_volumes.return_value = []
        model = DriveModel(monitor, phones=Mock())
        changed = Mock()
        handlers = model.connect_changed(changed)
        with patch.object(GioUnix, 'mount_entries_get', return_value=([root, home, bind], 0)):
            snapshot = model._snapshot(model._monitor_snapshot())
        changed.assert_not_called()
        self.assertEqual([target.info.path for target in snapshot], ['/', '/home'])
        self.assertIs(snapshot[0].mount, mount)
        self.assertEqual(snapshot[0].info.device, '/dev/sda1')
        self.assertEqual(classify(snapshot[1].info, snapshot[0].info.device), Group.SYSTEM)
        signals = dict(connection.args for connection in monitor.connect.call_args_list)
        signals['mount-added'](monitor, mount)
        signals['volume-changed'](monitor, None)
        self.assertEqual(changed.call_count, 2)
        model.disconnect(handlers)
        self.assertEqual(monitor.disconnect.call_count, len(signals))

    def test_adapter_reads_swap_once_per_refresh_asynchronously(self):
        model = DriveModel(Mock())
        received = Mock()
        cancellable = Gio.Cancellable()
        with (patch.object(Gio.File, 'load_contents_async') as load,
              patch.object(model, '_monitor_snapshot', return_value=[]),
              patch.object(model, '_snapshot', return_value=[])):
            model.read(cancellable, received)
            load.assert_called_once()
            token, callback = load.call_args.args
            self.assertIs(token, cancellable)
            received.assert_not_called()
            file = Mock()
            file.load_contents_finish.return_value = (True, b'Filename Type Size Used Priority\n'
                                                           b'/dev/zram0 partition 10 0 100\n', None)
            callback(file, object())
            wait_for(lambda: received.called)
            targets, = received.call_args.args
            self.assertEqual(len(targets), 1)
            self.assertIsInstance(targets[0], DriveTarget)
            self.assertEqual(targets[0].info.swap, Usage(10240, 10240))
            cancellable.cancel()
            callback(file, object())
            received.assert_called_once()

    def test_stalled_unix_mount_does_not_block_the_window(self):
        model = DriveModel(Mock())
        usb = DriveTarget(Drive('usb', 'USB', path='/media/usb'))
        file = Mock()
        file.load_contents_finish.return_value = (True, b'', None)
        received = Mock()
        stalled = threading.Event()
        self.addCleanup(stalled.set)
        started = []

        def probe(targets):
            # wait_for() sleeps in the main loop, so the thread has to wake it.
            GLib.idle_add(started.append, True)
            stalled.wait(10)
            return targets

        with (patch.object(Gio.File, 'load_contents_async') as load,
              patch.object(model, '_monitor_snapshot', return_value=[usb]),
              patch.object(model, '_snapshot', side_effect=probe)):
            model.read(Gio.Cancellable(), received)
            load.call_args.args[-1](file, object())
            wait_for(lambda: started)
            received.assert_not_called()
            stalled.set()
            wait_for(lambda: received.called)
            received.assert_called_once_with([usb])

    def test_adapter_reads_udisks_asynchronously_and_leaves_filesystem_on_error(self):
        model = DriveModel(Mock())
        root = DriveTarget(Drive('root', 'Root', path='/', device='/dev/sda1', fs_type='xfs'))
        file = Mock()
        file.load_contents_finish.return_value = (True, b'', None)
        bus = Mock()
        received = Mock()
        cancellable = Gio.Cancellable()
        with (patch.object(Gio.File, 'load_contents_async') as load,
              patch.object(model, '_monitor_snapshot', return_value=[]),
              patch.object(model, '_snapshot', return_value=[root]),
              patch.object(Gio, 'bus_get') as bus_get,
              patch.object(Gio, 'bus_get_finish', return_value=bus)):
            model.read(cancellable, received)
            load.call_args.args[-1](file, object())
            wait_for(lambda: bus_get.called)
            bus_type, cancel, bus_ready = bus_get.call_args.args
            self.assertEqual(bus_type, Gio.BusType.SYSTEM)
            self.assertIs(cancel, cancellable)
            received.assert_not_called()
            bus_ready(None, object())
            bus.call.assert_called_once()
            name, path, interface, method, _, reply_type, _, _, cancel, ready = bus.call.call_args.args
            self.assertEqual((name, path, interface, method), (
                'org.freedesktop.UDisks2', '/org/freedesktop/UDisks2',
                'org.freedesktop.DBus.ObjectManager', 'GetManagedObjects'))
            self.assertEqual(reply_type.dup_string(), '(a{oa{sa{sv}}})')
            self.assertIs(cancel, cancellable)
            received.assert_not_called()
            bus.call_finish.side_effect = GLib.Error.new_literal(
                Gio.dbus_error_quark(), 'Access denied', Gio.DBusError.ACCESS_DENIED)
            ready(bus, object())
            received.assert_called_once_with([replace(root, info=replace(root.info, caption='XFS'))])
            cancellable.cancel()
            ready(bus, object())
            received.assert_called_once()


class PhoneTest(unittest.TestCase):
    uri = 'sftp://pixel/files'

    def setUp(self):
        self.bus = Mock(spec=Gio.DBusProxy)
        self.bus.get_name_owner.return_value = None
        self.bus.call_finish.side_effect = lambda result: result
        self.phones = PhoneProxy()
        self.cancel = Gio.Cancellable()
        self.model = DriveModel(Mock(), self.phones)
        self.locals = []
        self.enterContext(patch.object(self.model, '_read_drives',
                                       side_effect=lambda _cancel, ready: ready(self.locals)))
        self.changed = Mock()
        with patch.object(Gio.DBusProxy, 'new_for_bus') as new, patch.object(
                Gio.DBusProxy, 'new_for_bus_finish', return_value=self.bus):
            handlers = self.model.connect_changed(self.changed)
            bus, flags, _, name, path, interface, _, ready = new.call_args.args
            self.assertEqual((bus, name, path, interface), (Gio.BusType.SESSION, BUS_NAME, OBJECT_PATH, BUS_NAME))
            self.assertTrue(flags & Gio.DBusProxyFlags.DO_NOT_AUTO_START)
            ready(None, object())
        self.addCleanup(self.model.disconnect, handlers)
        self.signals = dict(item.args for item in self.bus.connect.call_args_list)

    def owner(self, owner):
        self.bus.get_name_owner.return_value = owner
        self.signals['notify::g-name-owner'](self.bus, None)

    def read(self, rows):
        ready = Mock()
        self.model.read(self.cancel, ready)
        ready.assert_not_called()
        method, _, flags, _, cancel, reply = self.bus.call.call_args.args
        self.assertEqual(method, 'ListPhones')
        self.assertEqual(flags, Gio.DBusCallFlags.NO_AUTO_START)
        self.assertIs(cancel, self.cancel)
        reply(self.bus, GLib.Variant('(a(ssbsb))', (rows,)))
        return ready.call_args.args[0]

    def test_no_owner_and_owner_loss_leave_the_phone_group_empty(self):
        ready = Mock()
        self.changed.assert_not_called()
        self.model.read(self.cancel, ready)
        self.bus.call.assert_not_called()
        self.assertEqual(group_drives((target.info for target in ready.call_args.args[0]), False)[Group.PHONE], [])
        self.owner(':1.2')
        self.model.read(self.cancel, ready)
        old_reply = self.bus.call.call_args.args[-1]
        self.owner(None)
        old_reply(self.bus, GLib.Variant('(a(ssbsb))', ([('pixel', 'Pixel', True, self.uri, True)],)))
        ready.assert_called_with([])
        self.assertEqual(self.changed.call_count, 2)

    def test_changed_refreshes_the_card_and_mount_then_opens(self):
        from files_computer import page

        self.owner(':1.2')
        offline, = self.read([('pixel', 'Pixel', False, '', False)])
        self.signals['g-signal'](self.bus, ':1.2', 'Changed', GLib.Variant('()', ()))
        self.assertEqual(self.changed.call_count, 2)
        online, = self.read([('pixel', 'Pixel', True, '', False)])
        view = types.SimpleNamespace(_targets={offline.info.id: offline}, _navigate=Mock(), _operate=Mock())
        with patch.object(page.Gtk, 'Box'), patch.object(page, '_icon'), patch.object(page, '_label') as label:
            card_page = Mock()
            page.ComputerPage._drive_card(card_page, offline.info)
            self.assertEqual(label.call_args.args[0], 'Not connected')
            page.ComputerPage._drive_card(card_page, online.info)
            self.assertEqual(label.call_args.args[0], 'Not mounted')
        page.ComputerPage._open(view, 'drive', offline.info.id)
        view._operate.assert_not_called()
        view._navigate.assert_not_called()

        view._targets[online.info.id] = online
        view._operation_cancel = self.cancel
        view._operations = set()
        view._model = self.model
        view._operate = types.MethodType(page.ComputerPage._operate, view)
        view._mount_phone = types.MethodType(page.ComputerPage._mount_phone, view)
        view.get_root = object
        with patch.object(page.Gtk, 'Window', object):
            page.ComputerPage._open(view, 'drive', online.info.id, new_window=True)
            request_count = self.bus.call.call_count
            page.ComputerPage._open(view, 'drive', online.info.id, new_window=True)
            self.assertEqual(self.bus.call.call_count, request_count)
        method, args, _, _, _, reply = self.bus.call.call_args.args
        self.assertEqual((method, args.unpack()), ('Mount', ('pixel',)))
        view._navigate.assert_not_called()
        reply(self.bus, GLib.Variant('(s)', (self.uri,)))
        view._navigate.assert_called_once_with(self.uri, new_window=True)

    def test_usb_mounts_use_the_phone_icon_for_phones_and_keep_camera_and_player_icons(self):
        cases = (
            ('mtp', 'phone-symbolic', 'phone'),
            ('mtp', 'multimedia-player', 'multimedia-player'),
            ('gphoto2', 'camera-photo', 'camera-photo'),
            ('gphoto2', 'phone', 'phone'),
            ('afc', 'phone-apple-iphone', 'phone'),
            ('afc', 'multimedia-player-apple-ipod-touch', 'multimedia-player-apple-ipod-touch'),
        )
        mount = Mock()
        mount.get_drive.return_value = None
        mount.get_name.return_value = 'USB device'
        mount.can_eject.return_value = False
        mount.can_unmount.return_value = True
        for scheme, stock_icon, expected in cases:
            with self.subTest(scheme=scheme, stock_icon=stock_icon):
                mount.get_icon.return_value = Gio.ThemedIcon.new(stock_icon)
                drive = _mount_info(Gio.File.new_for_uri(f'{scheme}://device/'), None, mount).info
                self.assertEqual(Gio.Icon.new_for_string(drive.icon).get_names()[0], expected)
                self.assertEqual(classify(drive), Group.REMOVABLE)

    def test_mounted_phone_uses_its_filesystem_and_unmounts_through_gtk(self):
        from files_computer import page

        self.owner(':1.2')
        mount = Mock()
        usb = DriveTarget(Drive('usb', 'USB phone', uri='mtp://[usb:001,002]/'))
        network = DriveTarget(Drive('network', 'Other server', uri='sftp://other/files'))
        self.locals = [DriveTarget(Drive(self.uri, 'Pixel SFTP', uri=self.uri), mount=mount), usb, network]
        targets = self.read([('pixel', 'Pixel', True, self.uri, True)])
        groups = group_drives((target.info for target in targets), False)
        phone = targets[-1]
        self.assertEqual(groups[Group.PHONE], [phone.info])
        self.assertEqual(groups[Group.NETWORK], [network.info])
        self.assertEqual(groups[Group.REMOVABLE], [usb.info])
        self.assertIs(phone.mount, mount)
        self.assertTrue(phone.info.can_unmount)
        self.assertEqual(Gio.Icon.new_for_string(phone.info.icon).get_names()[:2],
                         ['phone', 'phone-symbolic'])

        usage = Usage(24, 128)
        file = Mock()
        info = Gio.FileInfo()
        info.set_attribute_uint64('filesystem::free', usage.free)
        info.set_attribute_uint64('filesystem::size', usage.total)
        file.query_filesystem_info_finish.return_value = info
        bar, caption = Mock(), Mock()
        with patch.object(Gio.File, 'new_for_uri', return_value=file) as new:
            self.model.query_usage(phone, self.cancel, lambda result: page.ComputerPage._update_usage(bar, caption, result))
            new.assert_called_once_with(self.uri)
        file.query_filesystem_info_async.call_args.args[-1](file, object())
        bar.set_value.assert_called_once_with(usage.fraction)
        caption.set_label.assert_called_once_with(usage.caption)

        root = object()
        view = types.SimpleNamespace(_targets={phone.info.id: phone}, _operation_cancel=self.cancel,
                                     _operations=set(), get_root=lambda: root)
        with patch.object(page.Gtk, 'Window', object), patch.object(page.Gtk.MountOperation, 'new') as new_operation:
            page.ComputerPage._operate(view, phone.info.id, 'unmount')
            new_operation.assert_called_once_with(root)
        flags, operation, cancel, ready = mount.unmount_with_operation.call_args.args
        self.assertEqual((flags, operation, cancel), (Gio.MountUnmountFlags.NONE, new_operation.return_value, self.cancel))
        ready(mount, object())
        mount.unmount_with_operation_finish.assert_called_once()
        self.assertFalse(view._operations)


class PinTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.schemas = cls.enterClassContext(TemporaryDirectory())
        subprocess.run(['glib-compile-schemas', '--strict', '--targetdir', cls.schemas,
                        str(ROOT / 'schemas')], check=True)

    def setUp(self):
        self.settings = Settings(self.schemas)
        for key in (PINNED_KEY, SEEDED_KEY, SHOW_SYSTEM_KEY, QUICK_SHARE_ENABLED_KEY, sidebar.HIDDEN_KEY):
            self.settings._settings.reset(key)
        self.home = Path(self.enterContext(TemporaryDirectory()))
        self.downloads = self.home / 'Downloads'
        self.downloads.mkdir()
        (self.home / 'Music').touch()
        self.enterContext(patch.object(GLib, 'get_home_dir', return_value=str(self.home)))
        self.enterContext(patch.object(GLib, 'get_user_special_dir', side_effect=[
            str(self.home), str(self.downloads), str(self.home / 'Missing'), str(self.home / 'Music'), None,
        ]))

    def load(self):
        replies = []
        load_pins(self.settings, Gio.Cancellable(), replies.append)
        wait_for(lambda: bool(replies))
        return replies[0]

    def test_first_use_seeds_existing_unique_folders_only(self):
        self.assertFalse(self.settings.get(SEEDED_KEY))
        self.assertEqual(self.settings.get(PINNED_KEY), [])
        self.assertEqual([pin.name for pin in self.load()], ['Home', 'Downloads'])
        self.assertEqual(self.settings.get(PINNED_KEY), [self.home.as_uri(), self.downloads.as_uri()])
        self.assertTrue(self.settings.get(SEEDED_KEY))
        for uri in self.settings.get(PINNED_KEY):
            self.assertTrue(change_pin(self.settings, uri, False))
        self.assertEqual(self.load(), ())
        self.assertEqual(self.settings.get(PINNED_KEY), [])

    def test_saved_pins_keep_order_and_unavailable_entries(self):
        home, downloads, missing = self.home.as_uri(), self.downloads.as_uri(), (self.home / 'Missing').as_uri()
        self.settings.set(PINNED_KEY, [home, missing, downloads])
        self.assertEqual([pin.uri for pin in self.load()], [home, downloads])
        self.assertTrue(self.settings.get(SEEDED_KEY))
        self.assertTrue(reorder_pin(self.settings, home, downloads))
        other = Settings(self.schemas)
        self.assertEqual(other.get(PINNED_KEY), [missing, downloads, home])
        self.assertEqual([pin.uri for pin in self.load()], [downloads, home])
        self.assertFalse(reorder_pin(self.settings, downloads, downloads))
        self.assertFalse(reorder_pin(self.settings, 'file:///foreign', home))

    def test_show_system_action_tracks_settings_both_ways(self):
        action = self.settings.create_action(SHOW_SYSTEM_KEY)
        self.assertFalse(action.get_state().unpack())
        action.activate(None)
        self.assertTrue(self.settings.get(SHOW_SYSTEM_KEY))
        self.settings.set(SHOW_SYSTEM_KEY, False)
        self.assertFalse(action.get_state().unpack())
        self.assertIsNone(self.settings.create_action('missing-key'))

    def test_sidebar_menu_binds_show_system_drives_apps_and_swoop_share(self):
        row = Mock()
        customization = sidebar.SidebarCustomization(row, self.settings, apps_available=True)
        self.addCleanup(customization.stop)
        gtk = sidebar.Gtk
        with (patch.object(gtk.PopoverMenu, 'new_from_model') as popover,
              patch.object(gtk, 'GestureClick'), patch.object(gtk, 'GestureLongPress'),
              patch.object(gtk, 'EventControllerKey'), patch.object(sidebar.ui, 'find', return_value=Mock()),
              patch.object(customization, '_sync_rows')):
            customization.start(Mock())
        menu, = popover.call_args.args
        checks = menu.get_item_link(0, Gio.MENU_LINK_SECTION)
        index = checks.get_n_items() - 1
        self.assertEqual(checks.get_item_attribute_value(index, Gio.MENU_ATTRIBUTE_LABEL).unpack(),
                         'Show System Drives')
        action_name = checks.get_item_attribute_value(index, Gio.MENU_ATTRIBUTE_ACTION).unpack()
        self.assertEqual(action_name, f'{sidebar.ACTION_GROUP}.{SHOW_SYSTEM_KEY}')
        _, group = row.insert_action_group.call_args.args
        group.activate_action(SHOW_SYSTEM_KEY, None)
        self.assertTrue(self.settings.get(SHOW_SYSTEM_KEY))
        self.settings.set(SHOW_SYSTEM_KEY, False)
        self.assertFalse(group.get_action_state(SHOW_SYSTEM_KEY).unpack())
        self.assertEqual(checks.get_item_attribute_value(index - 2, Gio.MENU_ATTRIBUTE_LABEL).unpack(), 'Show Apps')
        self.assertEqual(checks.get_item_attribute_value(index - 1, Gio.MENU_ATTRIBUTE_LABEL).unpack(),
                         'Show Swoop Share')
        self.assertTrue(group.get_action_state('show-apps').unpack())
        group.activate_action('show-apps', None)
        self.assertEqual(self.settings.get(sidebar.HIDDEN_KEY), ['apps:///'])
        self.assertFalse(group.get_action_state('show-apps').unpack())
        group.activate_action('show-apps', None)
        self.assertEqual(self.settings.get(sidebar.HIDDEN_KEY), [])
        self.assertTrue(group.get_action_state('show-apps').unpack())
        group.activate_action('show-swoop-share', None)
        self.assertEqual(self.settings.get(sidebar.HIDDEN_KEY), [sidebar.SWOOP_SHARE_TOGGLE_URI])
        self.assertFalse(group.get_action_state('show-swoop-share').unpack())
        self.settings.set(QUICK_SHARE_ENABLED_KEY, False)
        self.assertEqual(checks.get_n_items(), index)
        self.assertEqual(checks.get_item_attribute_value(index - 1, Gio.MENU_ATTRIBUTE_LABEL).unpack(),
                         'Show System Drives')
        self.settings.set(QUICK_SHARE_ENABLED_KEY, True)
        self.assertEqual(checks.get_item_attribute_value(index - 1, Gio.MENU_ATTRIBUTE_LABEL).unpack(),
                         'Show Swoop Share')
        self.assertFalse(group.get_action_state('show-swoop-share').unpack())
        group.activate_action('show-swoop-share', None)
        self.assertEqual(self.settings.get(sidebar.HIDDEN_KEY), [])
        self.assertTrue(group.get_action_state('show-swoop-share').unpack())


class ComputerWindowTest(unittest.TestCase):
    def test_present_reuses_the_existing_computer_window(self):
        from files_computer import window

        class FakeWindow:
            def __init__(self, *_args, **_properties):
                self.present = Mock()
                windows.append(self)

        windows = [object()]
        toplevels = Mock()
        toplevels.get_n_items.side_effect = lambda: len(windows)
        toplevels.get_item.side_effect = windows.__getitem__
        with patch.object(window.Gtk.Window, 'get_toplevels', return_value=toplevels), \
                patch.object(window, 'ComputerWindow', FakeWindow):
            settings = Mock()
            first = window.open_computer(settings)
            self.assertIs(window.open_computer(settings), first)
            self.assertEqual(first.present.call_count, 2)
            windows.remove(first)
            self.assertIsNot(window.open_computer(settings), first)


class AboutTest(unittest.TestCase):
    def test_processor_line(self):
        model = 'processor : 0\nmodel name\t: Intel(R) Core(TM) 5 320\nmodel name : unused\n'
        self.assertEqual(about.processor_line(model, 6), 'Intel® Core™ 5 320 × 6')
        self.assertEqual(about.processor_line('model name:  Intel(R)   Example  CPU @ 2.50 GHz\n', 2),
                         'Intel® Example × 2')
        self.assertEqual(about.processor_line(model, None), 'Intel® Core™ 5 320')
        self.assertEqual(about.processor_line('processor : 0\nHardware: ARM\n', 6), '')
        self.assertEqual(about.processor_line('model name:\t \n', 6), '')

    def test_memory_line(self):
        self.assertEqual(about.memory_line('MemTotal:       15922024 kB\nMemFree: 10 kB\n'), '16 GB')
        self.assertEqual(about.memory_line('MemTotal: 1048576 kB\n'), '1 GB')
        self.assertEqual(about.memory_line('MemTotal: 1048577 kB\n'), '2 GB')
        for text in ('MemFree: 1 kB', 'MemTotal: 0 kB', 'MemTotal: 17 MB', 'MemTotal: unknown'):
            with self.subTest(text=text):
                self.assertEqual(about.memory_line(text), '')

    def test_gpu_names(self):
        cases = {
            '  Intel Corporation   Wildcat Lake [Intel Graphics] ': 'Intel Graphics (Wildcat Lake)',
            'NVIDIA Corporation AD104GLM [RTX 3500 Ada Generation Laptop GPU]':
                'RTX 3500 Ada Generation Laptop GPU (AD104GLM)',
            'Advanced Micro Devices, Inc. [AMD/ATI] Navi 33 [Radeon RX 7600]': 'Radeon RX 7600 (Navi 33)',
            'Example Co., Ltd. Example 2': 'Example Example 2',
            'Intel Corporation [Intel Graphics]': 'Intel Graphics',
            'Wildcat Lake [Intel Graphics]': 'Intel Graphics (Wildcat Lake)',
            'Virtio GPU': 'Virtio GPU',
            '': '',
        }
        for name, expected in cases.items():
            with self.subTest(name=name):
                self.assertEqual(about.gpu_name(name), expected)

        gpus = GLib.Variant('aa{sv}', [
            {'Name': GLib.Variant('s', 'NVIDIA Corporation AD104 [GeForce RTX 4070]'),
             'Default': GLib.Variant('b', False)},
            {'Name': GLib.Variant('s', 'Intel Corporation Wildcat Lake [Intel Graphics]'),
             'Default': GLib.Variant('b', True)},
            {'Default': GLib.Variant('b', False)},
        ])
        self.assertEqual(about.graphics_line(gpus.unpack()),
                         'Intel Graphics (Wildcat Lake) · GeForce RTX 4070 (AD104)')
        self.assertEqual(about.graphics_line(None), '')

    def test_drm_pci_fallback(self):
        ids = ('1028  Dell\n\tfd80  Other Device\n'
               '8086  Intel Corporation\n\tfd80  Wildcat Lake [Intel Graphics]\n'
               '\t\t1028 0e53  XPS\n# Comment\n10de  NVIDIA Corporation\n\tfd81  Other Vendor\n')
        self.assertEqual(about.pci_gpu_name(ids, 'DRIVER=xe\nPCI_ID=8086:FD80\nPCI_SUBSYS_ID=1028:0E53\n'),
                         'Intel Graphics (Wildcat Lake)')
        self.assertEqual(about.pci_gpu_name(ids, 'PCI_ID=8086:FD81\n'), '')
        self.assertEqual(about.pci_gpu_name(ids, 'PCI_ID=8086:0E53\n'), '')
        self.assertEqual(about.pci_gpu_name(ids, 'DRIVER=virtio_gpu\n'), '')
        self.assertEqual(about.pci_gpu_name('', 'PCI_ID=8086:FD80\n'), '')

    def test_display_line(self):
        for width, height, scale in ((2560, 1600, 1), (1536, 960, 1.6666667), (1280, 800, 2)):
            with self.subTest(scale=scale):
                self.assertEqual(about.display_line(288, 180, width, height, scale),
                                 '13.4-inch · 2560 × 1600')
        self.assertEqual(about.display_line(0, 180, 2560, 1600, 1), '')
        self.assertEqual(about.display_line(288, 0, 2560, 1600, 1), '')
        self.assertEqual(about.display_line(288, 180, 0, 0, 1), '')

    def test_parentless_display_prefers_built_in_then_first_monitor(self):
        external = Mock(get_connector=lambda: 'HDMI-1', get_width_mm=lambda: 600, get_height_mm=lambda: 340,
                        get_geometry=lambda: types.SimpleNamespace(width=1920, height=1080), get_scale=lambda: 1)
        panel = Mock(get_width_mm=lambda: 288, get_height_mm=lambda: 180,
                     get_geometry=lambda: types.SimpleNamespace(width=1536, height=960), get_scale=lambda: 1.6666667)
        display = Mock(get_monitors=lambda: [external, panel])
        for connector, expected in (('eDP-1', '13.4-inch · 2560 × 1600'), ('LVDS-1', '13.4-inch · 2560 × 1600'),
                                    (None, '27.2-inch · 1920 × 1080')):
            with self.subTest(connector=connector), patch.object(Gdk.Display, 'get_default', return_value=display):
                panel.get_connector.return_value = connector
                ready = Mock()
                about._read_display(None, Gio.Cancellable(), ready)
                ready.assert_called_once_with(expected)

    def test_firmware_line(self):
        self.assertEqual(about.firmware_line('1.6.0', 1784160000000000), '1.6.0 (July 2026)')
        self.assertEqual(about.firmware_line('', 1784160000000000), 'July 2026')
        self.assertEqual(about.firmware_line(' 1.6.0 ', 0), '1.6.0')
        self.assertEqual(about.firmware_line('1.6.0', 2 ** 64 - 1), '1.6.0')
        self.assertEqual(about.firmware_line('', 0), '')

    def test_storage_line(self):
        total = 509_300_000_000
        size = GLib.format_size(total)
        self.assertEqual(about.storage_line(total, 'btrfs', encrypted=True), f'{size} · Btrfs · Encrypted')
        self.assertEqual(about.storage_line(total, 'ext4'), f'{size} · ext4')
        self.assertEqual(about.storage_line(total, ''), size)
        self.assertEqual(about.storage_line(0, 'btrfs', encrypted=True), 'Btrfs · Encrypted')
        self.assertEqual(about.storage_line(0, ''), '')

    def test_load_storage_without_cached_root(self):
        dialog = Mock(_cancellable=Gio.Cancellable())
        total = 509_300_000_000
        with (patch.object(about, '_read_filesystem') as filesystem,
              patch.object(about, '_load_text') as load,
              patch.object(about, 'read_root_disk') as disk):
            about.AboutDialog._load_storage(dialog, None)
            mount_ready = load.call_args.args[-1]
            load.assert_called_once_with('/proc/self/mountinfo', dialog._cancellable, mount_ready)
            mount_ready('1 0 0:1 / / rw - btrfs /dev/dm-0 rw\n')
            disk_ready = disk.call_args.args[-1]
            disk.assert_called_once_with('/dev/dm-0', dialog._cancellable, disk_ready)
            disk_ready('EG6 KIOXIA 512GB', 'KIOXIA', True)
            filesystem.call_args.args[-1](total, 'btrfs')

        dialog._set_row.assert_any_call('Disk', 'EG6 KIOXIA 512GB')
        dialog._set_row.assert_called_with('Storage', f'{GLib.format_size(total)} · Btrfs · Encrypted')

    def test_extension_version(self):
        cases = {'{"version-name": " 1.6.0 ", "version": 1}': '1.6.0',
                 '{"version-name": " ", "version": 1}': '1',
                 '{"version": true}': '', '[]': '', '{}': '', '{': ''}
        for metadata, expected in cases.items():
            with self.subTest(metadata=metadata):
                self.assertEqual(about.extension_version(metadata), expected)

    def test_copy_details(self):
        rows = [('Model', 'Dell XPS 13 DX13260'), ('Graphics', ''), ('Storage', '509.3 GB · Btrfs · Encrypted'),
                ('Disk', 'EG6 KIOXIA 512GB'), ('Operating System', 'Fedora Linux 45')]
        self.assertEqual(about.copy_text('My Laptop', rows),
                         'My Laptop\nModel: Dell XPS 13 DX13260\nStorage: 509.3 GB · Btrfs · Encrypted\n'
                         'Disk: EG6 KIOXIA 512GB\nOperating System: Fedora Linux 45')
        self.assertEqual(about.copy_text('Computer', ()), 'Computer')

    def test_copy_details_uses_visible_values_in_row_order(self):
        dialog = Mock(_rows={
            'Model': (Mock(), Mock(get_visible=lambda: True, get_label=lambda: 'Dell XPS 13')),
            'Graphics': (Mock(), Mock(get_visible=lambda: False, get_label=lambda: 'Intel Graphics')),
            'Operating System': (Mock(), Mock(get_visible=lambda: True, get_label=lambda: 'Fedora Linux 45')),
        })
        dialog._device_title.get_label.return_value = 'My Laptop'
        about.AboutDialog._copy(dialog, None)
        clipboard_value, = dialog.get_display.return_value.get_clipboard.return_value.set.call_args.args
        self.assertEqual(clipboard_value.get_string(), 'My Laptop\nModel: Dell XPS 13\nOperating System: Fedora Linux 45')
        toast, = dialog._toasts.add_toast.call_args.args
        self.assertEqual(toast.get_title(), 'Copied')

    def test_row_visibility_hides_empty_group_heading(self):
        name, detail, memory = Mock(), Mock(), Mock()
        hardware, software = Mock(), Mock()
        dialog = Mock(_rows={'Model': (name, detail), 'Memory': (Mock(), memory)},
                      _groups=[(hardware, ('Model', 'Memory')), (software, about.SOFTWARE)])
        for value, memory_visible, heading_visible in (('Dell XPS 13', False, True), ('', True, True), ('', False, False)):
            with self.subTest(value=value, other_row_visible=memory_visible):
                detail.get_visible.return_value = bool(value)
                memory.get_visible.return_value = memory_visible
                about.AboutDialog._set_row(dialog, 'Model', value)
                detail.set_label.assert_called_with(value)
                name.set_visible.assert_called_with(bool(value))
                detail.set_visible.assert_called_with(bool(value))
                hardware.set_visible.assert_called_with(heading_visible)
        software.set_visible.assert_not_called()

    def test_root_mount(self):
        data = ('2 1 0:2 / /proc rw - proc proc rw\n'
                r'3 1 0:20 /root / rw shared:1 - btrfs /dev/mapper/test\040root rw,subvol=/root')
        self.assertEqual(about.root_mount(data), ('btrfs', '/dev/mapper/test root'))
        self.assertEqual(about.root_mount('2 1 0:2 / /proc rw - proc proc rw\ninvalid\n'), ('', ''))

    def test_more_info_uses_settings_when_about_is_missing(self):
        from files_computer import page

        dialog = Mock(_launch_desktop_app=page._launch_desktop_app)
        settings = Mock()
        with patch.object(page.GioUnix.DesktopAppInfo, 'new', side_effect=[None, settings]) as lookup:
            about.AboutDialog._more_info(dialog, None)
        self.assertEqual(lookup.call_args_list, [call('gnome-about-panel.desktop'), call('org.gnome.Settings.desktop')])
        settings.launch.assert_called_once_with([], None)
        dialog.close.assert_called_once_with()


class AboutLayoutTest(unittest.TestCase):
    def setUp(self):
        if Gdk.Display.get_default() is None:
            self.skipTest('A GTK display is required to construct the About dialog')
        about.Adw.init()
        self.dialog = about.AboutDialog(None, 'Fedora Linux 45', Mock())
        self.addCleanup(self.dialog._closed, self.dialog)

    def test_details_use_one_grid_beside_the_icon(self):
        gtk = about.Gtk
        icon = self.dialog._device_icon
        columns = icon.get_parent()
        self.assertEqual(columns.get_orientation(), gtk.Orientation.HORIZONTAL)
        self.assertIs(columns.get_first_child(), icon)
        self.assertEqual(icon.get_pixel_size(), 128)
        self.assertEqual(icon.get_valign(), gtk.Align.START)

        sections = icon.get_next_sibling().get_child()
        header = sections.get_first_child()
        self.assertIs(header.get_first_child(), self.dialog._device_title)
        self.assertTrue(self.dialog._device_title.has_css_class('title-1'))
        self.assertEqual(self.dialog._device_title.get_xalign(), 0)
        self.assertTrue(self.dialog._device_title.get_wrap())
        self.assertTrue(header.get_last_child().has_css_class('dim-label'))

        grid = header.get_next_sibling()
        self.assertIsInstance(grid, gtk.Grid)
        row = 0
        for title, labels in (('Hardware', about.HARDWARE), ('Software', about.SOFTWARE)):
            with self.subTest(group=title):
                heading = grid.get_child_at(0, row)
                self.assertIs(grid.get_child_at(1, row), heading)
                self.assertEqual(heading.get_label(), title)
                self.assertTrue(heading.has_css_class('heading'))
                self.assertTrue(heading.has_css_class('dim-label'))
                self.assertEqual(heading.get_margin_top(), 12 if row else 0)
                row += 1
                for label in labels:
                    name, value = self.dialog._rows[label]
                    self.assertIs(grid.get_child_at(0, row), name)
                    self.assertIs(grid.get_child_at(1, row), value)
                    self.assertEqual(name.get_label(), label)
                    self.assertTrue(name.has_css_class('dim-label'))
                    self.assertEqual(name.get_xalign(), 1)
                    self.assertFalse(name.get_wrap())
                    self.assertEqual(value.get_xalign(), 0)
                    self.assertTrue(value.get_selectable())
                    self.assertFalse(value.get_wrap())
                    self.assertEqual(value.get_ellipsize(), about.Pango.EllipsizeMode.END)
                    self.assertTrue(value.get_hexpand())
                    row += 1

        buttons = grid.get_next_sibling()
        self.assertIs(buttons, sections.get_last_child())
        self.assertIsInstance(buttons, about.Adw.WrapBox)
        self.assertEqual(buttons.get_align(), 0)
        self.assertEqual(buttons.get_first_child().get_label(), 'Copy Details')
        self.assertEqual(buttons.get_last_child().get_label(), 'More Info…')

    def test_narrow_breakpoint_stacks_the_icon_at_large_text(self):
        gtk, adw = about.Gtk, about.Adw
        content = self.dialog.get_child()
        settings = content.get_settings()
        self.addCleanup(settings.set_property, 'gtk-xft-dpi', settings.get_property('gtk-xft-dpi'))
        settings.set_property('gtk-xft-dpi', 144 * 1024)
        # Build the dialog under Large Text, as a session with it on would.
        self.dialog = about.AboutDialog(None, 'Fedora Linux 45', Mock())
        self.addCleanup(self.dialog._closed, self.dialog)
        content = self.dialog.get_child()
        for label in about.HARDWARE + about.SOFTWARE:
            self.dialog._set_row(label, 'Test value')

        window = adw.Window(default_width=360, default_height=520)
        self.addCleanup(window.destroy)
        window.present()
        self.dialog.present(window)
        self.addCleanup(self.dialog.force_close)
        # The breakpoint applies after the first allocation; wait for the narrow relayout.
        wait_for(lambda: self.dialog.get_current_breakpoint() is not None and 0 < content.get_width() <= 360)

        breakpoint = self.dialog.get_current_breakpoint()
        self.assertIsInstance(breakpoint, adw.Breakpoint)
        self.assertEqual(breakpoint.get_condition().to_string(), 'max-width: 420sp')
        icon = self.dialog._device_icon
        self.assertEqual(icon.get_parent().get_orientation(), gtk.Orientation.VERTICAL)
        self.assertEqual(icon.get_halign(), gtk.Align.CENTER)
        self.assertEqual(icon.get_pixel_size(), 96)
        minimum, _, _, _ = content.measure(gtk.Orientation.HORIZONTAL, -1)
        self.assertLessEqual(minimum, content.get_width())
        self.assertLessEqual(content.get_width(), 360)

    def test_full_dialog_prefers_a_landscape_size_at_scale_one(self):
        gtk, adw = about.Gtk, about.Adw
        content = self.dialog.get_child()
        if content.get_scale_factor() != 1 or adw.LengthUnit.to_px(adw.LengthUnit.SP, 100, content.get_settings()) != 100:
            self.skipTest('The aspect ratio check uses scale 1 and default text size')

        self.dialog._device_title.set_label('My Laptop')
        for label, value in zip(about.HARDWARE + about.SOFTWARE, (
            'Dell XPS 13 DX13260', 'Intel® Core™ 5 320 × 6', '16 GB', 'Intel Graphics (Wildcat Lake)',
            '13.4-inch · 2560 × 1600', '509.3 GB · Btrfs · Encrypted', 'EG6 KIOXIA 512GB', '1.6.0 (July 2026)',
            'Fedora Linux 45', '51.1', '7.0.0-100.fc45.x86_64', 'Wayland', '1.6.0',
        ), strict=True):
            self.dialog._set_row(label, value)
        _, width, _, _ = content.measure(gtk.Orientation.HORIZONTAL, -1)
        _, height, _, _ = content.measure(gtk.Orientation.VERTICAL, width)
        self.assertGreater(height, 0)
        self.assertGreaterEqual(width, height, f'Preferred dialog size is {width} × {height}')


class AboutApplicationTest(unittest.TestCase):
    def test_activate_presents_and_reuses_parentless_dialog_until_closed(self):
        app = about_app.AboutApplication()
        self.assertEqual(app.get_application_id(), 'org.gnome.Andromeda.AboutComputer')
        self.assertFalse(app.get_flags() & Gio.ApplicationFlags.NON_UNIQUE)
        with (patch.object(about_app, 'AboutDialog') as create_dialog,
              patch.object(about_app, 'os_name', return_value='Fedora Linux'),
              patch.object(GLib, 'get_os_info', return_value='45') as os_info,
              patch.object(app, 'hold') as hold,
              patch.object(app, 'release') as release):
            app.do_activate()
            os_info.assert_called_once_with('VERSION_ID')
            create_dialog.assert_called_once_with(None, 'Fedora Linux 45', about_app._launch_desktop_app)
            dialog = create_dialog.return_value
            dialog.present.assert_called_once_with(None)
            dialog.load.assert_called_once_with(None, None)

            app.do_activate()
            self.assertEqual(dialog.present.call_args_list, [call(None), call(None)])
            self.assertEqual(create_dialog.call_count, 1)
            self.assertEqual(dialog.load.call_count, 1)
            hold.assert_called_once_with()
            release.assert_not_called()

            signal, closed = dialog.connect.call_args.args
            self.assertEqual(signal, 'closed')
            closed(dialog)
            release.assert_called_once_with()
            self.assertIsNone(app._dialog)

    def test_more_info_launches_desktop_id_and_closes(self):
        dialog = Mock(_launch_desktop_app=about_app._launch_desktop_app)
        settings = Mock(launch=Mock(return_value=True))
        with patch.object(GioUnix.DesktopAppInfo, 'new', return_value=settings) as lookup:
            about.AboutDialog._more_info(dialog, None)
        lookup.assert_called_once_with('gnome-about-panel.desktop')
        settings.launch.assert_called_once_with([], None)
        dialog.close.assert_called_once_with()


class ComputerPageTest(unittest.TestCase):
    def test_pin_card_menu_sets_side_placement_before_popup(self):
        from files_computer import page

        computer = Mock()
        row = Mock(computer_kind='pin', computer_id='file:///tmp/pinned')
        gtk = page.Gtk
        with patch.object(gtk.PopoverMenu, 'new_from_model') as create:
            self.assertTrue(page.ComputerPage._show_menu(computer, row))
        popover = create.return_value
        popover.assert_has_calls([
            call.set_parent(row), call.set_position(gtk.PositionType.RIGHT), call.set_valign(gtk.Align.START),
            call.set_has_arrow(False), call.popup(),
        ])

    def test_apps_shortcut_uses_the_embedded_location_or_storage(self):
        from files_computer import page

        folder = Gio.File.new_for_path('/tmp/andromeda/Apps')
        for location in (folder, None):
            with self.subTest(location=location), patch.object(page, 'present_storage') as storage:
                window = Mock(spec=page.Gtk.Window)
                tile = Mock(initial_page='apps')
                computer = Mock(_apps_tile=tile, _apps_file=location, _usage={},
                                get_root=Mock(return_value=window))
                page.ComputerPage._activate_shortcut(computer, None, tile)
                if location is None:
                    computer._navigate.assert_not_called()
                    storage.assert_called_once_with(window, computer._root_drive.return_value, None,
                                                    settings=computer._settings, initial_page='apps')
                else:
                    computer._navigate.assert_called_once_with(folder.get_uri())
                    storage.assert_not_called()

    def test_device_title_and_caption(self):
        from files_computer.device import device_title_caption

        cases = [
            ((' My Laptop ', 'Dell Inc.', ' XPS 13  DX13260 ', 'Fedora Linux', '45'),
             ('My Laptop', 'Dell XPS 13 DX13260 · Fedora Linux 45')),
            (('', 'Dell Inc.', 'XPS 13 DX13260', 'Fedora Linux', '45'),
             ('Dell XPS 13 DX13260', 'Fedora Linux 45')),
            (('', 'Dell Inc.', 'dell XPS 13 DX13260'), ('dell XPS 13 DX13260', '')),
            (('My Laptop', '', '', 'Fedora Linux'), ('My Laptop', 'Fedora Linux')),
            ((None, 'Dell Inc.', None, 'Fedora Linux', None), ('Computer', 'Fedora Linux')),
            ((), ('Computer', '')),
        ]
        for values, expected in cases:
            with self.subTest(values=values):
                self.assertEqual(device_title_caption(*values), expected)

    def test_device_vendor_company_suffixes(self):
        from files_computer.device import device_title_caption

        for suffix in (' Inc.', ', Inc.', ' Corporation', ' Corp.', ' Co., Ltd.', ' GmbH', ' Ltd.'):
            with self.subTest(suffix=suffix):
                self.assertEqual(device_title_caption('', f'Example{suffix}', 'Laptop'), ('Example Laptop', ''))

    def test_device_icon_uses_bundled_laptop_for_mobile_chassis(self):
        from files_computer.device import device_icon

        has_icon = Mock(return_value=True)
        for chassis in ('laptop', 'convertible', 'tablet', 'handset'):
            with self.subTest(chassis=chassis):
                self.assertEqual(device_icon(chassis, 'computer-laptop', has_icon), Path('andromeda-laptop.svg'))
        has_icon.assert_not_called()

    def test_device_icon_uses_available_full_color_name_or_computer(self):
        from files_computer.device import device_icon

        available = {'video-display', 'computer-symbolic', 'computer-symbolic-rtl'}
        for chassis in ('desktop', 'server', 'vm', 'container', 'embedded', ''):
            for name, expected in (('video-display', 'video-display'), ('computer-laptop', 'computer'),
                                   ('computer-symbolic', 'computer'), ('computer-symbolic-rtl', 'computer'),
                                   ('', 'computer')):
                with self.subTest(chassis=chassis, name=name):
                    self.assertEqual(device_icon(chassis, name, available.__contains__), expected)

    def test_card_activation_tracks_double_click_setting_until_teardown(self):
        from files_computer import page

        directory = self.enterContext(TemporaryDirectory())
        subprocess.run(['glib-compile-schemas', '--strict', '--targetdir', directory,
                        str(ROOT / 'schemas')], check=True)
        settings, other = Settings(directory), Settings(directory)
        self.assertIs(settings.get(OPEN_FOLDERS_DOUBLE_CLICK_KEY), False)
        self.assertTrue(other.set(OPEN_FOLDERS_DOUBLE_CLICK_KEY, True))
        self.addCleanup(other.set, OPEN_FOLDERS_DOUBLE_CLICK_KEY, False)

        shortcuts, pin_flow, drive_flow = Mock(), Mock(), Mock()
        flows = (shortcuts, pin_flow, drive_flow)
        computer = Mock(_settings=settings, _shared_hostname=False, _root_ref=None, _refresh_idle=0, _pins_idle=0,
                        _refresh_cancel=None, _pins_cancel=None, _shortcuts=shortcuts,
                        _pinned_section=(None, pin_flow),
                        _groups={Group.INTERNAL: (None, drive_flow)}, _row_signals={})
        computer.get_root.return_value = None
        for name in ('_sync_card_activation', '_unmapped'):
            setattr(computer, name, types.MethodType(getattr(page.ComputerPage, name), computer))
        self.enterContext(patch.object(page.Gtk.StyleContext, 'add_provider_for_display'))
        self.enterContext(patch.object(page.Gtk.StyleContext, 'remove_provider_for_display'))
        store = self.enterContext(patch.object(page, 'ServerStore')).return_value
        inbox = computer._inbox
        self.addCleanup(page.ComputerPage.stop, computer)

        page.ComputerPage._mapped(computer, computer)
        cancellable = computer._operation_cancel
        computer._read_hostname.assert_called_once_with(cancellable)
        for flow in flows:
            flow.set_activate_on_single_click.assert_called_once_with(False)
        other.set(OPEN_FOLDERS_DOUBLE_CLICK_KEY, False)
        wait_for(lambda: pin_flow.set_activate_on_single_click.call_count == 2)
        for flow in flows:
            self.assertEqual(flow.set_activate_on_single_click.call_args_list, [call(False), call(True)])

        page.ComputerPage.stop(computer)
        self.assertTrue(cancellable.is_cancelled())
        store.stop.assert_called_once_with()
        inbox.stop.assert_called_once_with()
        self.assertEqual(computer._settings_handlers, [])
        other.set(OPEN_FOLDERS_DOUBLE_CLICK_KEY, True)
        for flow in flows:
            self.assertEqual(flow.set_activate_on_single_click.call_count, 2)

    def test_rebuilt_pin_and_drive_rows_are_collected(self):
        from files_computer import page

        if Gdk.Display.get_default() is None:
            self.skipTest('A GTK display is required to construct Computer cards')
        computer = page.ComputerPage(Mock(), Mock(), Mock())
        self.addCleanup(computer.stop)
        pin = Pin('file:///old', 'Old pin', 'folder')
        drive = Drive('drive', 'Old drive', 'file:///drive', '/drive', can_unmount=True)
        computer._render_pins((pin,))
        computer._targets = {drive.id: DriveTarget(drive)}
        computer._render_drives()
        pin_ref = computer._pin_rows[pin.uri].weak_ref()
        drive_ref = computer._groups[Group.INTERNAL][1].get_first_child().weak_ref()
        self.assertIsNotNone(pin_ref())
        self.assertIsNotNone(drive_ref())

        computer._render_pins((replace(pin, name='New pin'),))
        computer._targets = {drive.id: DriveTarget(replace(drive, name='New drive'))}
        computer._render_drives()
        gc.collect()
        self.assertIsNone(pin_ref())
        self.assertIsNone(drive_ref())


class QuickShareFolderTest(unittest.TestCase):
    def test_missing_xdg_download_dir_falls_back_to_home_downloads(self):
        home = Path(self.enterContext(TemporaryDirectory()))
        with (patch.object(GLib, 'get_user_special_dir', return_value=None) as special_dir,
              patch.object(GLib, 'get_home_dir', return_value=str(home))):
            folder = quick_share.swoop_share_folder()
        special_dir.assert_called_once_with(GLib.UserDirectory.DIRECTORY_DOWNLOAD)
        self.assertEqual(folder.get_path(), str(home / 'Downloads' / 'Swoop Share'))
        self.assertFalse((home / 'Downloads').exists())


class QuickShareInboxTest(unittest.TestCase):
    @staticmethod
    def contents(*records):
        return json.dumps({'version': 1, 'received': records}).encode()

    @staticmethod
    def record(path, timestamp):
        return {'path': str(path), 'name': Path(path).name, 'from': 'Pixel 9', 'time': timestamp}

    def test_orders_and_counts_receipts(self):
        records = parse_receipts(self.contents(self.record('/tmp/old', 2), self.record('/tmp/tie', 4),
                                               self.record('/tmp/middle', 3), self.record('/tmp/new', 4)))
        self.assertEqual([record.name for record in records], ['new', 'tie', 'middle', 'old'])
        self.assertEqual(records[0], Receipt('/tmp/new', 'new', 'Pixel 9', 4))
        self.assertEqual(inbox_caption(records, 3), '2 new')
        self.assertEqual(inbox_caption(records, 4), '4 files')
        self.assertEqual(inbox_caption((), 0), 'Nothing received yet')

    def test_limits_history_to_the_newest_hundred(self):
        records = parse_receipts(self.contents(*(self.record(f'/tmp/{time}', time) for time in range(105))))
        self.assertEqual([record.time for record in records], list(range(104, 4, -1)))

    def test_rejects_malformed_or_unknown_version_history(self):
        for data in (b'', b'\xff', b'{"version":1,"received":[', b'[]', b'{"version":true,"received":[]}',
                     b'{"version":1,"received":{}}', b'{"version":2,"received":[]}'):
            with self.subTest(data=data):
                self.assertEqual(parse_receipts(data), ())

    def test_skips_invalid_records(self):
        records = parse_receipts(self.contents(
            None, self.record('relative.txt', 3), self.record('/tmp/no-time', True),
            self.record('/tmp/bad-time', 10**30), self.record('/tmp/\0', 4), self.record('/tmp/\ud800', 5),
            {'path': '/tmp/missing-name', 'from': 'Pixel 9', 'time': 5}, self.record('/tmp/valid', 6)))
        self.assertEqual(records, (Receipt('/tmp/valid', 'valid', 'Pixel 9', 6),))

    def test_computer_tile_tracks_quick_share_and_opens_the_inbox_without_a_record_file(self):
        from files_computer import page

        root = Path(self.enterContext(TemporaryDirectory()))
        subprocess.run(['glib-compile-schemas', '--strict', '--targetdir', str(root),
                        str(ROOT / 'schemas')], check=True)
        settings = Settings(root)
        settings._settings.reset(QUICK_SHARE_ENABLED_KEY)
        settings._settings.reset(QUICK_SHARE_SEEN_KEY)
        self.addCleanup(settings._settings.reset, QUICK_SHARE_SEEN_KEY)
        dialogs = []
        window = Mock(spec=page.Adw.Window)
        window.get_dialogs.return_value = dialogs
        window.weak_ref.return_value = Mock(return_value=window)
        computer = Mock(_settings=settings, _shared_hostname=True, _refresh_idle=0, _pins_idle=0,
                        _refresh_cancel=None, _pins_cancel=None, _row_signals={})
        computer.get_root.return_value = window
        for name in ('_sync_inbox_tile', '_inbox_ready', '_update_inbox_caption', '_unmapped'):
            setattr(computer, name, types.MethodType(getattr(page.ComputerPage, name), computer))
        computer._inbox = quick_share.Inbox(settings, computer._navigate, computer._inbox_ready)
        self.enterContext(patch.object(GLib, 'get_user_state_dir', return_value=str(root / 'state')))
        self.enterContext(patch.object(page.Gtk.StyleContext, 'add_provider_for_display'))
        self.enterContext(patch.object(page.Gtk.StyleContext, 'remove_provider_for_display'))
        self.enterContext(patch.object(page, 'ServerStore'))
        self.enterContext(patch.object(quick_share, 'InboxDialog', FakeInboxDialog))
        self.addCleanup(page.ComputerPage.stop, computer)

        page.ComputerPage._mapped(computer, computer)
        wait_for(lambda: computer._inbox_caption.set_label.called)
        computer._inbox_caption.set_label.assert_called_once_with('Nothing received yet')
        computer._inbox_tile.set_visible.assert_called_once_with(True)

        settings.set(QUICK_SHARE_ENABLED_KEY, False)
        computer._inbox_tile.set_visible.assert_called_with(False)
        computer._inbox.refresh()
        wait_for(lambda: computer._inbox_caption.set_label.call_count == 2)
        computer._inbox_tile.set_visible.assert_called_with(False)
        settings.set(QUICK_SHARE_ENABLED_KEY, True)
        computer._inbox_tile.set_visible.assert_called_with(True)

        page.ComputerPage._activate_shortcut(computer, None, computer._inbox_tile)
        wait_for(lambda: bool(dialogs))
        dialog, = dialogs
        self.assertEqual(dialog.records, ())
        self.assertGreater(settings.get(QUICK_SHARE_SEEN_KEY), 0)

        other_inbox = quick_share.Inbox(settings, Mock())
        self.addCleanup(other_inbox.stop)
        other_inbox.open(window)
        wait_for(lambda: other_inbox._store is None)
        self.assertEqual(dialogs, [dialog])

        page.ComputerPage.stop(computer)
        self.assertEqual(dialogs, [])
        self.assertIsNone(computer._inbox._store)
        computer._inbox_tile.set_visible.assert_called_with(False)

    def test_watches_creation_replacement_and_removal_and_filters_missing_files(self):
        root = Path(self.enterContext(TemporaryDirectory()))
        state = root / 'state'
        changed = Mock()
        with patch.object(GLib, 'get_user_state_dir', return_value=str(state)):
            store = InboxStore(changed)
        self.addCleanup(store.stop)
        wait_for(lambda: changed.call_args == call(False, ()))

        path = root / 'received.txt'
        path.touch()
        inbox = state / 'andromeda' / INBOX_FILE
        inbox.parent.mkdir(parents=True)
        replacement = inbox.with_suffix('.tmp')
        data = self.contents(self.record(path, 1), self.record(root / 'missing.txt', 2))
        replacement.write_bytes(data)
        replacement.replace(inbox)
        expected = (Receipt(str(path), path.name, 'Pixel 9', 1),)
        wait_for(lambda: changed.call_args == call(True, expected))

        replacement.write_bytes(b'{')
        replacement.replace(inbox)
        wait_for(lambda: changed.call_args == call(True, ()))
        inbox.unlink()
        wait_for(lambda: changed.call_args == call(False, ()))

        store.refresh()
        wait_for(lambda: store._load is not None)
        load = store._load
        store.stop()
        self.assertTrue(load.is_cancelled())
        self.assertIsNone(store._monitor)


class SavedServersTest(unittest.TestCase):
    STORE = b'''<?xml version="1.0" encoding="UTF-8"?>
<xbel version="1.0" xmlns:bookmark="http://www.freedesktop.org/standards/desktop-bookmarks">
  <bookmark href="smb://ARCHIVE.example/share/" visited="2026-01-02T00:00:00Z" modified="2026-01-04T00:00:00Z">
    <title>Do not use the recent-server title</title>
    <info><metadata owner="http://freedesktop.org">
      <bookmark:applications>
        <bookmark:application name="nautilus" exec="&apos;nautilus %u&apos;" count="1"/>
      </bookmark:applications>
    </metadata></info>
  </bookmark>
  <bookmark href="sftp://user@build.example/work" visited="2026-01-03T01:00:00+01:00"/>
  <bookmark href="dav://calendar.example/" modified="2026-01-01T00:00:00Z"/>
  <bookmark href="file:///tmp" visited="2026-02-01T00:00:00Z"/>
</xbel>'''

    def test_parse_native_xbel_by_visit_with_host_and_bookmark_names(self):
        bookmarks = bookmark_icons.parse_bookmarks('smb://archive.example/share Team Archive\n')
        self.assertEqual(parse_servers(self.STORE, bookmarks), (
            Server('sftp://user@build.example/work', 'build.example', 'SFTP'),
            Server('smb://ARCHIVE.example/share/', 'Team Archive', 'SMB'),
            Server('dav://calendar.example/', 'calendar.example', 'DAV'),
        ))
        self.assertEqual(parse_servers(self.STORE)[1].name, 'archive.example')

    def test_mounted_and_duplicate_servers_are_filtered_before_the_six_card_cap(self):
        uris = (
            'smb://ARCHIVE.example/Te%61m/', 'smb://archive.example/Team/Subfolder',
            'smb://archive.example/Teamwork/', 'smb://ARCHIVE.example/Teamwork',
            'sftp://alice@hosts.example/', 'sftp://bob@hosts.example:2222/',
            *(f'sftp://host{index}.example/' for index in range(8)),
        )
        items = ''.join(f'<bookmark href="{uri}" visited="2026-01-{index:02}T00:00:00Z"/>'
                        for index, uri in zip(range(len(uris), 0, -1), uris))
        servers = parse_servers(f'<xbel version="1.0">{items}</xbel>')
        shown = unmounted_servers(servers, ('SMB://archive.example/Team', 'sftp://bob@hosts.example/'))
        self.assertEqual([server.uri for server in shown], [uris[index] for index in (2, 4, 5, 6, 7, 8)])

    def test_malformed_or_missing_store_is_empty(self):
        for contents in (b'', b'<xbel><bookmark', b'<not-xbel/>',
                         b'<xbel version="1.0"><bookmark href="smb://host/" visited="yesterday"/></xbel>',
                         b'<xbel version="1.0"><bookmark href="smb://host/"/><bookmark/></xbel>'):
            with self.subTest(contents=contents):
                self.assertEqual(parse_servers(contents), ())

    def test_store_detects_creation_replacement_bookmark_edits_and_removal(self):
        config = Path(self.enterContext(TemporaryDirectory())) / 'config'
        changed = Mock()
        with patch.object(GLib, 'get_user_config_dir', return_value=str(config)):
            store = ServerStore(changed)
        self.addCleanup(store.stop)
        wait_for(lambda: changed.call_count == 1)
        changed.assert_called_with(())
        self.assertFalse(config.exists())

        servers = config / 'gtk-4.0' / 'servers'
        servers.parent.mkdir(parents=True)
        servers.write_bytes(self.STORE)
        wait_for(lambda: changed.call_args == call(parse_servers(self.STORE)))

        bookmarks = config / 'gtk-3.0' / 'bookmarks'
        bookmarks.parent.mkdir()
        bookmarks.write_text('smb://archive.example/share Team Archive\n')
        wait_for(lambda: changed.call_args.args[0][1].name == 'Team Archive')

        replacement = servers.with_suffix('.new')
        replacement.write_bytes(b'<xbel><bookmark')
        replacement.replace(servers)
        wait_for(lambda: changed.call_args == call(()))
        self.assertEqual(servers.read_bytes(), b'<xbel><bookmark')
        servers.write_bytes(self.STORE)
        wait_for(lambda: bool(changed.call_args.args[0]))
        servers.unlink()
        wait_for(lambda: changed.call_args == call(()))

    def test_saved_server_mounts_then_opens_in_requested_window(self):
        from files_computer import page

        uri = 'sftp://build.example/work'
        server = Server(uri, 'build.example', 'SFTP')
        cancellable = Gio.Cancellable()
        view = Mock(_targets={}, _shown_servers=(server,), _operations=set(), _operation_cancel=cancellable)
        view._open = types.MethodType(page.ComputerPage._open, view)
        view._operate = types.MethodType(page.ComputerPage._operate, view)
        root = view.get_root.return_value
        file = Mock()
        file.get_uri.return_value = uri
        result = object()
        with (patch.object(page.Gtk, 'Window', type(root)), patch.object(page.Gtk.MountOperation, 'new') as new,
              patch.object(Gio.File, 'new_for_uri', return_value=file)):
            action = Gio.SimpleAction.new('connect-new', GLib.VariantType.new('s'))
            page.ComputerPage._activate_menu_action(view, action, GLib.Variant('s', uri))
            page.ComputerPage._activate_card(view, None, types.SimpleNamespace(computer_kind='server', computer_id=uri))
            new.assert_called_once_with(root)
            flags, operation, cancel, ready = file.mount_enclosing_volume.call_args.args
            self.assertEqual((flags, operation, cancel), (Gio.MountMountFlags.NONE, new.return_value, cancellable))
            self.assertEqual(file.mount_enclosing_volume.call_count, 1)
            view._navigate.assert_not_called()
            file.mount_enclosing_volume_finish.side_effect = GLib.Error.new_literal(
                Gio.io_error_quark(), 'Already mounted', Gio.IOErrorEnum.ALREADY_MOUNTED)
            ready(file, result)
            file.mount_enclosing_volume_finish.assert_called_once_with(result)
            view._navigate.assert_called_once_with(uri, new_window=True)
            self.assertFalse(view._operations)


class AppsLocationTest(unittest.TestCase):
    def setUp(self):
        directory = self.enterContext(TemporaryDirectory())
        self.enterContext(patch.object(GLib, 'get_user_data_dir', return_value=directory))
        self.folder = Path(directory, 'andromeda', 'Apps')

    def test_creates_an_empty_read_only_folder_under_the_data_home(self):
        location = apps_location.prepare_apps_folder()
        self.assertEqual(location.get_path(), str(self.folder))
        self.assertEqual(list(self.folder.iterdir()), [])
        self.assertEqual(stat.S_IMODE(self.folder.stat().st_mode), 0o555)

    def test_fixes_mode_without_replacing_existing_content(self):
        self.folder.mkdir(mode=0o700, parents=True)
        existing = self.folder / 'existing'
        existing.touch()
        inode = self.folder.stat().st_ino
        self.assertIsNotNone(apps_location.prepare_apps_folder())
        self.assertEqual(self.folder.stat().st_ino, inode)
        self.assertTrue(existing.is_file())
        self.assertEqual(stat.S_IMODE(self.folder.stat().st_mode), 0o555)

    def test_leaves_a_file_or_symlink_at_the_path_untouched(self):
        self.folder.parent.mkdir()
        self.folder.write_text('existing')
        self.assertIsNone(apps_location.prepare_apps_folder())
        self.assertEqual(self.folder.read_text(), 'existing')
        self.folder.unlink()
        target = self.folder.with_name('elsewhere')
        target.mkdir(mode=0o700)
        self.folder.symlink_to(target, target_is_directory=True)
        self.assertIsNone(apps_location.prepare_apps_folder())
        self.assertTrue(self.folder.is_symlink())
        self.assertEqual(stat.S_IMODE(target.stat().st_mode), 0o700)

    def test_leaves_a_directory_owned_by_someone_else_untouched(self):
        self.folder.mkdir(mode=0o700, parents=True)
        with patch.object(os, 'geteuid', return_value=self.folder.stat().st_uid + 1):
            self.assertIsNone(apps_location.prepare_apps_folder())
        self.assertEqual(stat.S_IMODE(self.folder.stat().st_mode), 0o700)

    def test_disables_apps_when_the_folder_cannot_be_created(self):
        with patch.object(Path, 'mkdir', side_effect=PermissionError):
            self.assertIsNone(apps_location.prepare_apps_folder())


class AppOverrideTest(unittest.TestCase):
    DESKTOP = ('[Desktop Entry]\nType=Application\nName=Original\nExec=/usr/bin/true\n'
               'Icon=utilities-system-monitor\nActions=Open;\n'
               '[Desktop Action Open]\nName=Open\nExec=/usr/bin/true\n')
    LOCALIZED = ('Name[fr]=Original français\nName[es]=Original español\n'
                 'X-GNOME-FullName=Full Name\nX-GNOME-FullName[fr]=Nom complet\n')
    PNG = b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGOwrDgAAAJfAXLF1JTZAAAAAElFTkSuQmCC')
    GROUP = app_overrides.ENTRY

    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.store = app_overrides.AppOverrides(self.root / 'data')
        self.source = self.root / SYSTEM_ID
        self.source.write_text(self.DESKTOP, encoding='utf-8')
        self.target = self.store.applications / SYSTEM_ID

    def load(self, text):
        entry = GLib.KeyFile()
        entry.load_from_bytes(GLib.Bytes.new(text.encode('utf-8')),
                              GLib.KeyFileFlags.KEEP_TRANSLATIONS | GLib.KeyFileFlags.KEEP_COMMENTS)
        return entry

    def keys(self, entry):
        return entry.get_keys(self.GROUP)[0]

    def test_name_validation_trims_and_counts_unicode_characters(self):
        self.assertEqual(app_overrides.validate_name('  Résumé  '), 'Résumé')
        self.assertEqual(app_overrides.validate_name('🥝' * 64), '🥝' * 64)
        for name in ('', ' \t ', 'x' * 65):
            with self.subTest(name=name), self.assertRaises(ValueError):
                app_overrides.validate_name(name)

    def test_override_keeps_flatpak_and_launch_metadata_and_removes_localized_names(self):
        source = self.load(self.DESKTOP.replace('Type=Application\n',
                                                'Type=Application\nX-Flatpak=org.test.App\n' + self.LOCALIZED))
        icon = self.store.icons / 'app.png'
        entry = app_overrides.build_override(source, self.source, name='  Custom \\ Name  ', icon=icon)
        self.assertEqual(entry.get_string(self.GROUP, 'Name'), 'Custom \\ Name')
        self.assertEqual(entry.get_locale_string(self.GROUP, 'Name', 'fr'), 'Custom \\ Name')
        self.assertEqual(entry.get_string(self.GROUP, 'Icon'), str(icon))
        self.assertTrue(entry.get_boolean(self.GROUP, app_overrides.CUSTOM))
        self.assertEqual(entry.get_string(self.GROUP, app_overrides.SOURCE), str(self.source))
        self.assertEqual(entry.get_string(self.GROUP, 'X-Flatpak'), 'org.test.App')
        self.assertEqual(entry.get_string('Desktop Action Open', 'Name'), 'Open')
        self.assertTrue({'Name[fr]', 'Name[es]', 'X-GNOME-FullName[fr]'}.isdisjoint(self.keys(entry)))
        self.assertIn('Name[fr]', self.keys(source))
        self.assertIsNone(app_overrides.reset_entry(entry))

    def test_icon_only_keeps_source_name_and_in_place_reset_restores_locales(self):
        original = self.load(self.DESKTOP.replace('Type=Application\n', 'Type=Application\n' + self.LOCALIZED))
        group = self.GROUP
        icon_only = app_overrides.build_override(original, self.source, icon='/tmp/new.png')
        self.assertEqual(icon_only.get_locale_string(group, 'Name', 'fr'), 'Original français')
        self.assertEqual(icon_only.get_locale_string(group, 'X-GNOME-FullName', 'fr'), 'Nom complet')
        edited = app_overrides.edit_entry(original, name='First', icon='/tmp/one.png')
        edited = app_overrides.edit_entry(edited, name='Second', icon='/tmp/two.png')
        self.assertEqual(edited.get_string(group, 'X-Andromeda-Original-Name'), 'Original')
        self.assertEqual(edited.get_string(group, 'X-Andromeda-Original-Icon'), 'utilities-system-monitor')
        name_reset = app_overrides.edit_entry(edited, name=' Original ')
        self.assertEqual(name_reset.get_locale_string(group, 'Name', 'es'), 'Original español')
        self.assertEqual(name_reset.get_string(group, 'Icon'), '/tmp/two.png')
        restored = app_overrides.reset_entry(edited)
        self.assertEqual({key: restored.get_value(group, key) for key in self.keys(restored)},
                         {key: original.get_value(group, key) for key in self.keys(original)})

    def test_icon_validation_loads_png_and_rejects_type_size_and_corruption(self):
        def validate(filename, data):
            path = self.root / filename
            path.write_bytes(data)
            return app_overrides.validate_icon(Gio.File.new_for_path(str(path)))

        self.assertEqual(validate('valid.PNG', self.PNG), (self.PNG, 'png'))
        for name, contents, error in (
            ('image.gif', self.PNG, ValueError), ('image.jpeg', self.PNG, ValueError),
            ('oversize.png', b'x' * (app_overrides.MAX_ICON_BYTES + 1), ValueError),
            ('broken.png', self.PNG[:24], GLib.Error),
        ):
            with self.subTest(name=name), self.assertRaises(error):
                validate(name, contents)

    def test_icon_filename_depends_on_app_and_contents_and_rejects_paths(self):
        first = app_overrides.icon_filename(SYSTEM_ID, self.PNG, 'png')
        self.assertRegex(first, rf'^{SYSTEM_ID.removesuffix(".desktop")}-[0-9a-f]{{12}}\.png$')
        self.assertNotEqual(first, app_overrides.icon_filename(UNKNOWN_ID, self.PNG, 'png'))
        self.assertNotEqual(first, app_overrides.icon_filename(SYSTEM_ID, b'different', 'png'))
        for app_id, extension in (('../other.desktop', 'png'), ('foo.desktop', '../svg'), ('.desktop', 'png')):
            with self.subTest(app_id=app_id, extension=extension), self.assertRaises(ValueError):
                app_overrides.icon_filename(app_id, self.PNG, extension)

    def test_managed_round_trip_replaces_previous_icon_and_removes_override_and_image(self):
        self.store.change(SYSTEM_ID, self.source, name='Custom')
        self.store.change(SYSTEM_ID, self.source, image=(self.PNG, 'png'))
        group = self.GROUP
        old_icon = Path(self.load(self.target.read_text()).get_string(group, 'Icon'))
        self.assertEqual(old_icon.read_bytes(), self.PNG)
        self.assertEqual(old_icon.parent, self.store.icons)
        for path in (self.target, old_icon):
            self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o644)
        info = GioUnix.DesktopAppInfo.new_from_filename(str(self.target))
        self.assertEqual(info.get_id(), SYSTEM_ID)
        self.assertTrue(app_overrides.is_customized(info))
        self.assertEqual(app_overrides.source_filename(info), str(self.source))
        self.assertEqual(apps._app_details(info, SYSTEM_ID)['desktop_path'], str(self.source))

        svg = b'<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"/>'
        self.store.change(SYSTEM_ID, self.source, image=(svg, 'svg'))
        new_icon = Path(self.load(self.target.read_text()).get_string(group, 'Icon'))
        self.assertEqual(new_icon.read_bytes(), svg)
        self.assertFalse(old_icon.exists())
        self.store.change(SYSTEM_ID, self.source, name='Original')
        self.assertEqual(self.load(self.target.read_text()).get_string(group, 'Name'), 'Original')
        self.assertTrue(new_icon.exists())
        self.store.reset(SYSTEM_ID, self.target)
        self.assertFalse(self.target.exists())
        self.assertFalse(new_icon.exists())
        self.assertEqual(self.source.read_text(), self.DESKTOP)
        self.store.change(SYSTEM_ID, self.source, name='Custom')
        self.store.change(SYSTEM_ID, self.source, name='Original')
        self.assertFalse(self.target.exists())

    def test_reset_keeps_nested_user_entry_and_restores_absent_icon(self):
        user_path = self.store.applications / 'org' / 'gnome' / 'Test.desktop'
        user_path.parent.mkdir(parents=True)
        user_id = 'org-gnome-Test.desktop'
        user_path.write_text(self.DESKTOP.replace('Icon=utilities-system-monitor\n', ''))
        self.store.change(user_id, user_path, name='Personal', image=(self.PNG, 'png'))
        edited = self.load(user_path.read_text())
        self.assertNotIn(app_overrides.CUSTOM, self.keys(edited))
        icon = Path(edited.get_string(self.GROUP, 'Icon'))
        info = GioUnix.DesktopAppInfo.new_from_filename(str(user_path))
        self.assertTrue(app_overrides.is_customized(info))
        self.assertEqual(app_overrides.source_filename(info), str(user_path))
        self.store.reset(user_id, user_path)
        restored = self.load(user_path.read_text())
        self.assertEqual(restored.get_string(self.GROUP, 'Name'), 'Original')
        self.assertNotIn('Icon', self.keys(restored))
        self.assertFalse(icon.exists())
        self.assertFalse((self.store.applications / user_id).exists())
        self.assertFalse(app_overrides.is_customized(GioUnix.DesktopAppInfo.new_from_filename(str(user_path))))

    def test_reset_all_restores_user_entries_and_removes_overrides_and_icons(self):
        self.store.change(SYSTEM_ID, self.source, name='Custom', image=(self.PNG, 'png'))
        localized = self.DESKTOP.replace('Type=Application\n', 'Type=Application\n' + self.LOCALIZED)
        user = self.store.applications / 'User.desktop'
        nested = self.store.applications / 'org' / 'gnome' / 'Test.desktop'
        nested.parent.mkdir(parents=True)
        for path, app_id in ((user, 'User.desktop'), (nested, 'org-gnome-Test.desktop')):
            path.write_text(localized)
            self.store.change(app_id, path, name='Personal', image=(self.PNG, 'png'))
        icons = [Path(self.load(path.read_text()).get_string(self.GROUP, 'Icon'))
                 for path in (self.target, user, nested)]
        self.assertTrue(all(icon.exists() for icon in icons))

        foreign = self.store.applications / 'Foreign.desktop'
        foreign_contents = ('# Keep these bytes\n\n' + self.DESKTOP).encode()
        foreign.write_bytes(foreign_contents)
        outside = self.root / 'outside'
        outside.mkdir()
        outside_entry = outside / 'Outside.desktop'
        outside_contents = self.DESKTOP.replace('[Desktop Entry]\n', '[Desktop Entry]\nX-Andromeda-Custom=true\n')
        outside_entry.write_text(outside_contents)
        linked_entry = self.store.applications / 'Linked.desktop'
        linked_folder = self.store.applications / 'Linked'
        linked_entry.symlink_to(outside_entry)
        linked_folder.symlink_to(outside, target_is_directory=True)

        self.store.reset_all()
        self.store.reset_all()

        self.assertFalse(self.target.exists())
        self.assertFalse(any(icon.exists() for icon in icons))
        original = self.load(localized)
        for path in (user, nested):
            restored = self.load(path.read_text())
            self.assertEqual({key: restored.get_value(self.GROUP, key) for key in self.keys(restored)},
                             {key: original.get_value(self.GROUP, key) for key in self.keys(original)})
        self.assertEqual(foreign.read_bytes(), foreign_contents)
        self.assertTrue(linked_entry.is_symlink() and linked_folder.is_symlink())
        self.assertEqual(outside_entry.read_text(), outside_contents)
        self.assertEqual(self.source.read_text(), self.DESKTOP)

    def test_reset_all_skips_unparsable_entries_and_reports_failures_after_cleaning_the_rest(self):
        self.store.change(SYSTEM_ID, self.source, name='Custom')
        invalid_flag = self.store.applications / 'Invalid.desktop'
        invalid_flag.write_text('[Desktop Entry]\nX-Andromeda-Custom=invalid\n')
        malformed = self.store.applications / 'Malformed.desktop'
        malformed.write_text('[Desktop Entry\nX-Andromeda-Custom=true\n')
        foreign = {path: path.read_bytes() for path in (invalid_flag, malformed)}
        self.store.reset_all()
        self.assertFalse(self.target.exists())
        for path, contents in foreign.items():
            self.assertEqual(path.read_bytes(), contents)

        self.store.change(SYSTEM_ID, self.source, name='Custom')
        locked = self.store.applications / 'locked'
        locked.mkdir()
        locked.chmod(0)
        try:
            with self.assertRaises(ValueError) as error:
                self.store.reset_all()
        finally:
            locked.chmod(0o755)
        self.assertIn('locked', str(error.exception))
        self.assertFalse(self.target.exists())

    def test_reset_all_cli_exit_status(self):
        env = dict(os.environ, HOME=str(self.root), XDG_DATA_HOME=str(self.store.data_dir),
                   XDG_CONFIG_HOME=str(self.root / 'config'), XDG_CACHE_HOME=str(self.root / 'cache'),
                   XDG_STATE_HOME=str(self.root / 'state'), XDG_RUNTIME_DIR=str(self.root / 'runtime'),
                   DBUS_SESSION_BUS_ADDRESS=f'unix:path={self.root}/no-bus')
        command = [sys.executable, '-I', app_overrides.__file__, '--reset-all']
        self.store.change(SYSTEM_ID, self.source, name='Custom')
        bad = self.store.applications / 'locked'
        bad.mkdir()
        bad.chmod(0)

        try:
            failed = subprocess.run(command, env=env, capture_output=True, text=True, check=False)
        finally:
            bad.chmod(0o755)
        self.assertEqual(failed.returncode, 1)
        self.assertIn(bad.name, failed.stderr)
        self.assertFalse(self.target.exists())
        bad.rmdir()
        self.store.change(SYSTEM_ID, self.source, name='Custom again')

        succeeded = subprocess.run(command, env=env, capture_output=True, text=True, check=False)
        self.assertEqual(succeeded.returncode, 0, succeeded.stderr)
        self.assertEqual(succeeded.stderr, '')
        self.assertFalse(self.target.exists())

    def test_resync_uses_new_source_and_keeps_only_customized_fields(self):
        self.store.change(SYSTEM_ID, self.source, name='Custom')
        before = self.load(self.target.read_text())
        revised = (self.DESKTOP.replace('Original', 'New default').replace('utilities-system-monitor', 'new-icon')
                   .replace('Exec=/usr/bin/true', 'Exec=/usr/bin/false'))
        self.assertIs(app_overrides.resync_entry(before, self.load(revised), 9, 10), before)
        self.source.write_text(revised)
        later = self.target.stat().st_mtime_ns + 1_000_000_000
        os.utime(self.source, ns=(later, later))
        self.assertEqual(self.store.resync(SYSTEM_ID, self.target), str(self.target))
        self.assertIsNone(self.store.resync(SYSTEM_ID, self.target))
        updated = self.load(self.target.read_text())
        self.assertEqual(updated.get_string(self.GROUP, 'Icon'), 'new-icon')
        self.assertEqual(updated.get_string(self.GROUP, 'Name'), 'Custom')
        self.assertEqual(updated.get_string(self.GROUP, 'Exec'), '/usr/bin/false')
        self.store.change(SYSTEM_ID, self.source, name='New default')
        self.assertFalse(self.target.exists())
        self.assertEqual(self.source.read_text(), revised)

    def test_flatpak_export_symlink_resyncs_both_custom_fields(self):
        export = self.root / 'flatpak' / 'exports' / 'share' / 'applications' / SYSTEM_ID
        export.parent.mkdir(parents=True)
        flatpak = self.DESKTOP.replace('Type=Application', 'Type=Application\nX-Flatpak=org.test.App')
        self.source.write_text(flatpak)
        export.symlink_to(self.source)
        self.store.change(SYSTEM_ID, export, name='Custom', image=(self.PNG, 'png'))
        before = self.load(self.target.read_text())
        revised = flatpak.replace('Exec=/usr/bin/true', 'Exec=/usr/bin/false')
        self.source.write_text(revised)
        later = self.target.stat().st_mtime_ns + 1_000_000_000
        os.utime(self.source, ns=(later, later))
        self.assertEqual(self.store.resync(SYSTEM_ID, self.target), str(self.target))
        after = self.load(self.target.read_text())
        for key in ('Name', 'Icon', 'X-Flatpak', app_overrides.SOURCE):
            self.assertEqual(after.get_string(self.GROUP, key), before.get_string(self.GROUP, key))
        self.assertEqual(after.get_string(self.GROUP, app_overrides.SOURCE), str(export))
        self.assertEqual(after.get_string(self.GROUP, 'Exec'), '/usr/bin/false')
        self.assertTrue(export.is_symlink())

    def test_write_paths_cannot_follow_symlinks_outside_data_home(self):
        self.store.data_dir.mkdir()
        outside = self.root / 'outside'
        outside.mkdir()
        self.store.applications.symlink_to(outside, target_is_directory=True)
        with self.assertRaises(OSError):
            self.store.change(SYSTEM_ID, self.source, name='Custom')
        self.store.applications.unlink()
        self.store.applications.mkdir()
        self.target.symlink_to(self.source)
        with self.assertRaises(OSError):
            self.store.change(SYSTEM_ID, self.source, name='Custom')
        (self.store.applications / 'org').symlink_to(outside, target_is_directory=True)
        with self.assertRaises(OSError):
            self.store.change('org-sub-Test.desktop', self.store.applications / 'org/sub/Test.desktop', name='Custom')
        self.target.unlink()
        (self.store.data_dir / 'andromeda').symlink_to(outside, target_is_directory=True)
        with self.assertRaises(OSError):
            self.store.change(SYSTEM_ID, self.source, image=(self.PNG, 'png'))
        self.assertEqual(list(outside.iterdir()), [])
        self.assertEqual(self.source.read_text(), self.DESKTOP)

    def test_failed_atomic_desktop_replace_rolls_back_the_new_image(self):
        self.store.change(SYSTEM_ID, self.source, image=(self.PNG, 'png'))
        old_entry = self.target.read_bytes()
        old_images = list(self.store.icons.iterdir())
        replace_file = os.replace

        def fail_desktop(source, destination, **kwargs):
            if destination == SYSTEM_ID:
                raise PermissionError('desktop replace failed')
            replace_file(source, destination, **kwargs)

        with patch.object(os, 'replace', side_effect=fail_desktop), self.assertRaises(PermissionError):
            self.store.change(SYSTEM_ID, self.source, image=(b'<svg/>', 'svg'))
        self.assertEqual(list(self.store.icons.iterdir()), old_images)
        self.assertEqual(self.target.read_bytes(), old_entry)
        self.assertFalse(list(self.store.applications.glob('.andromeda-*')))


class AppsGridTest(unittest.TestCase):
    def test_apps_mode_follows_stock_except_when_columns_are_active(self):
        ui = selectors
        for stock, active, expected in (
            (ui.GRID_MODE, False, ui.GRID_MODE), (ui.LIST_MODE, False, ui.LIST_MODE),
            (None, False, ui.GRID_MODE), (ui.GRID_MODE, True, ui.LIST_MODE),
            (ui.LIST_MODE, True, ui.LIST_MODE), (None, True, ui.LIST_MODE),
        ):
            with self.subTest(stock=stock, active=active):
                self.assertEqual(embed.apps_view_mode(stock, active), expected)

    def test_list_sorters_use_casefolded_names_and_numeric_sizes(self):
        gtk = apps_page.Gtk
        store = Gio.ListStore.new(apps_page._AppItem)
        for name, size in (('Unknown', None), ('STRASSE', 100), ('Straße', 20), ('alpha', 0)):
            store.append(apps_page._AppItem(Mock(), name, '', {'id': name}, size))
        sizes = gtk.CustomSorter.new(apps_page._compare_sizes)
        model = gtk.SortListModel(model=store, sorter=gtk.CustomSorter.new(apps_page._compare_names))
        self.assertEqual([item.display_name for item in model], ['alpha', 'STRASSE', 'Straße', 'Unknown'])
        model.set_sorter(sizes)
        self.assertEqual([item.size for item in model], [0, 20, 100, None])
        store.get_item(0).set_size(10)
        sizes.changed(gtk.SorterChange.DIFFERENT)
        self.assertEqual([item.size for item in model], [0, 10, 20, 100])

    def test_size_placeholder_and_kind(self):
        item = apps_page._AppItem(Mock(), 'App', '', {'id': 'app', 'flatpak_id': 'org.example.App'})
        self.assertEqual(item.kind, 'Flatpak app')
        self.assertIsNone(item.size)
        self.assertEqual(item.size_text, '—')
        for size in (0, 250_000_000, None):
            item.set_size(size)
            self.assertEqual(item.size, size)
            self.assertEqual(item.size_text, GLib.format_size(size) if size is not None else '—')
        self.assertEqual(apps_page._AppItem(Mock(), 'App', '', {'id': 'app'}).kind, 'System app')

    def test_view_swap_keeps_shared_selection_and_focus_when_positions_change(self):
        gtk = apps_page.Gtk
        store = Gio.ListStore.new(apps_page._AppItem)
        infos = [Mock() for _ in range(2)]
        first = apps_page._AppItem(infos[0], 'Alfa', '', {'id': 'a'}, 100)
        second = apps_page._AppItem(infos[1], 'Bravo', '', {'id': 'b'}, 1)
        store.splice(0, 0, [first, second])
        filtered = gtk.FilterListModel(model=store)
        sorted_model = gtk.SortListModel(model=filtered, sorter=gtk.CustomSorter.new(apps_page._compare_sizes))
        selection = gtk.SingleSelection(autoselect=False, can_unselect=True)
        selection.set_model(filtered)
        page = types.SimpleNamespace(_mode=selectors.GRID_MODE, _lifetime=object(), _grid=Mock(), _list=Mock(),
                                     _selection=selection, _filtered=filtered, _sorted=sorted_model,
                                     _selected_app_id=None,
                                     _scroll=Mock(), _context_click=Mock(), _menu_motion=Mock(),
                                     _close_menu=Mock(), _queue_sizes=Mock(),
                                     _cell_for_widget=lambda _focus: types.SimpleNamespace(item=second),
                                     _focus_view=Mock(), get_root=Mock())
        page._view = page._grid
        page.get_root.return_value.get_focus.return_value.is_ancestor.return_value = True
        for name in ('_swap_view', '_app_position', '_remember_selection', '_restore_selection', 'set_mode'):
            setattr(page, name, types.MethodType(getattr(apps_page.AppsGridPage, name), page))
        selection.connect('notify::selected-item', page._remember_selection)
        selection.set_selected(0)
        for mode, view, model, position in ((selectors.LIST_MODE, page._list, sorted_model, 1),
                                            (selectors.GRID_MODE, page._grid, filtered, 0)):
            page.set_mode(mode)
            view.set_model.assert_called_with(selection)
            page._scroll.set_child.assert_called_with(view)
            self.assertIs(selection.get_model(), model)
            self.assertIs(selection.get_selected_item(), first)
            self.assertEqual(selection.get_selected(), position)
            page._focus_view.assert_called_with(1 - position)

    def test_selection_follows_the_app_through_sizes_sort_filter_and_refresh(self):
        methods, gtk = apps_page.AppsGridPage, apps_page.Gtk

        def info(app_id, name):
            return Mock(get_id=Mock(return_value=app_id), get_display_name=Mock(return_value=name))

        for mode in (selectors.GRID_MODE, selectors.LIST_MODE):
            with self.subTest(mode=mode):
                archive, bridge, zenith = (
                    apps_page._AppItem(info(app_id, name), name, '', size=size)
                    for app_id, name, size in ((UNKNOWN_ID, 'Archive', None), (SYSTEM_ID, 'Bridge', 250),
                                               (REMOVABLE_ID, 'Zenith', None)))
                store = Gio.ListStore.new(apps_page._AppItem)
                store.splice(0, 0, [archive, bridge, zenith])
                entry = Mock(get_text=Mock(return_value=''))
                app_filter = gtk.CustomFilter.new(lambda item: apps_page.filter_matches(
                    item.display_name, entry.get_text()))
                filtered = gtk.FilterListModel(model=store, filter=app_filter)
                sorter = gtk.CustomSorter.new(apps_page._compare_sizes)
                ordered = gtk.SortListModel(model=filtered, sorter=gtk.CustomSorter.new(apps_page._compare_names))
                model = ordered if mode == selectors.LIST_MODE else filtered
                selection = gtk.SingleSelection(autoselect=False, can_unselect=True)
                selection.set_model(model)
                root = Mock()
                row = object()
                cell = types.SimpleNamespace(item=zenith)
                root.get_focus.return_value = row

                def focus_view(position):
                    cell.item = model.get_item(position)
                    root.get_focus.return_value = row

                page = types.SimpleNamespace(
                    _mode=mode, _lifetime=object(), _store=store, _filter=app_filter, _filtered=filtered,
                    _selection=selection, _selected_app_id=None, _size_sorter=sorter, _size_cache={},
                    _resort_idle=0, _sizes_idle=0, _size_request=None, _uninstalled=set(),
                    _view=Mock(), _empty=Mock(), _close_menu=Mock(), _update_empty=Mock(),
                    _focus_view=Mock(side_effect=focus_view), get_root=lambda: root,
                    _cell_for_widget=lambda focus: cell if focus is row else None)
                for name in ('_app_position', '_remember_selection', '_restore_selection', '_filter_changed',
                             '_resort_sizes', 'refresh'):
                    setattr(page, name, types.MethodType(getattr(methods, name), page))
                selection.connect('notify::selected-item', page._remember_selection)
                selection.set_selected(2)

                ordered.set_sorter(gtk.CustomSorter.new(lambda a, b, *_args: apps_page._compare_names(b, a)))
                self.assertEqual(selection.get_selected(), 0 if mode == selectors.LIST_MODE else 2)
                self.assertIs(selection.get_selected_item(), zenith)
                ordered.set_sorter(sorter)
                self.assertIs(selection.get_selected_item(), zenith)
                helper = Mock()
                with (patch.object(apps_page, 'shared_helper', return_value=helper),
                      patch.object(GLib, 'idle_add', return_value=12) as idle):
                    methods._load_sizes(page)
                    received = helper.request.call_args.args[1]
                    received({'app': {'id': REMOVABLE_ID, 'size': 1400}})
                    idle.assert_called_once_with(page._resort_sizes)
                self.assertIs(page._resort_sizes(), GLib.SOURCE_REMOVE)
                self.assertIs(selection.get_selected_item(), zenith)
                self.assertEqual(selection.get_selected(), 1 if mode == selectors.LIST_MODE else 2)
                self.assertIs(root.get_focus(), row)
                self.assertIs(cell.item, zenith)
                page._focus_view.assert_not_called()

                for query, expected in (('z', zenith), ('b', None), ('', zenith)):
                    entry.get_text.return_value = query
                    page._filter_changed(entry)
                    self.assertIs(selection.get_selected_item(), expected)

                # Change the display name and replace every object, with Zenith moving to position 0.
                replacement = info(REMOVABLE_ID, 'Aardvark')
                zenith.info.equal.return_value = False

                def recycle_row(*_args):
                    cell.item = None
                    root.get_focus.return_value = None

                store.connect('items-changed', recycle_row)
                with patch.object(apps_page, '_installed_apps', return_value=[archive.info, replacement]):
                    page.refresh()
                self.assertEqual(selection.get_selected(), 0)
                selected = selection.get_selected_item()
                self.assertIs(selected.info, replacement)
                self.assertIs(cell.item, selected)
                self.assertIs(root.get_focus(), row)
                page._focus_view.assert_called_once_with(0)

    def test_sizes_request_only_matching_apps_and_cancels_when_leaving_list(self):
        methods = apps_page.AppsGridPage
        store = Gio.ListStore.new(apps_page._AppItem)
        match = apps_page._AppItem(Mock(), 'Bridge', '', {'id': 'bridge'})
        store.splice(0, 0, [match, apps_page._AppItem(Mock(), 'Zenith', '', {'id': 'zenith'})])
        filtered = apps_page.Gtk.FilterListModel(model=store, filter=apps_page.Gtk.CustomFilter.new(
            lambda item: item.display_name.startswith('B')))
        page = types.SimpleNamespace(_mode=selectors.LIST_MODE, _size_cache={}, _size_request=None,
                                     _filtered=filtered, _sizes_idle=11, _resort_idle=0, _resort_sizes=Mock())
        page._cancel_sizes = types.MethodType(methods._cancel_sizes, page)
        helper = Mock()
        helper.request.return_value = 12
        with (patch.object(apps_page, 'shared_helper', return_value=helper),
              patch.object(GLib, 'idle_add', return_value=13)):
            self.assertIs(methods._load_sizes(page), GLib.SOURCE_REMOVE)
            helper.request.assert_called_once_with('app-sizes', helper.request.call_args.args[1],
                                                   apps=[match.details])
            received = helper.request.call_args.args[1]
            received({'app': {'id': 'bridge', 'size': 42}})
            self.assertEqual(match.size, 42)
            self.assertEqual(page._size_cache, {'bridge': (match.details, 42)})
            page._mode = selectors.GRID_MODE
            methods._queue_sizes(page)
            helper.cancel.assert_called_once_with(12)
            self.assertIsNone(page._size_request)
            self.assertEqual(page._sizes_idle, 0)

    def test_focus_targets_the_filter_active_view_or_empty_state(self):
        gtk = apps_page.Gtk
        for search, has_results, selected, expected in (
            (True, True, 3, '_entry'),
            (True, False, gtk.INVALID_LIST_POSITION, '_entry'),
            (False, True, 3, '_grid'),
            (False, True, gtk.INVALID_LIST_POSITION, '_grid'),
            (False, True, 3, '_list'),
            (False, False, gtk.INVALID_LIST_POSITION, '_empty'),
        ):
            with self.subTest(search=search, has_results=has_results, selected=selected):
                page = types.SimpleNamespace(_entry=Mock(), _grid=Mock(), _list=Mock(), _empty=Mock(), _scroll=Mock())
                page._view = page._list if expected == '_list' else page._grid
                page._search = Mock(get_search_mode=Mock(return_value=search))
                page._stack = Mock(get_visible_child=Mock(return_value=page._scroll if has_results else page._empty))
                page._selection = Mock(get_selected=Mock(return_value=selected))
                page._focus_view = types.MethodType(apps_page.AppsGridPage._focus_view, page)
                target = getattr(page, expected)
                apps_page.AppsGridPage.focus_content(page, None)
                for widget in (page._entry, page._grid, page._list, page._empty):
                    self.assertEqual(widget.grab_focus.call_count, int(widget == target))
                if target == page._grid:
                    position = 0 if selected == gtk.INVALID_LIST_POSITION else selected
                    page._grid.scroll_to.assert_called_once_with(position, gtk.ListScrollFlags.FOCUS, None)
                elif target == page._list:
                    page._list.scroll_to.assert_called_once_with(selected, None, gtk.ListScrollFlags.FOCUS, None)
                else:
                    page._grid.scroll_to.assert_not_called()
                    page._list.scroll_to.assert_not_called()

                child = Mock(is_ancestor=Mock(return_value=True))
                apps_page.AppsGridPage.focus_content(page, child)
                child.is_ancestor.assert_called_once_with(target)
                target.grab_focus.assert_called_once_with()

    def test_escape_outside_the_filter_entry_closes_an_open_filter(self):
        gdk = apps_page.Gdk
        for key, state, search, handled in (
            (gdk.KEY_Escape, gdk.ModifierType(0), True, True),
            (gdk.KEY_Escape, gdk.ModifierType.LOCK_MASK, True, True),
            (gdk.KEY_Escape, gdk.ModifierType(0), False, False),
            (gdk.KEY_Escape, gdk.ModifierType.CONTROL_MASK, True, False),
            (gdk.KEY_a, gdk.ModifierType(0), True, False),
        ):
            with self.subTest(key=key, state=state, search=search):
                focus = Mock()
                page = Mock(_search=Mock(get_search_mode=Mock(return_value=search)))
                page.get_root.return_value.get_focus.return_value = focus
                self.assertIs(apps_page.AppsGridPage._unhandled_key_pressed(page, None, key, 0, state), handled)
                if handled:
                    page._search.set_search_mode.assert_called_once_with(False)
                    page.focus_content.assert_called_once_with(focus)
                else:
                    page._search.set_search_mode.assert_not_called()
                    page.focus_content.assert_not_called()

    def test_sort_casefolds_names_and_keeps_equal_names_in_order(self):
        names = ['zulu', 'Straße', 'STRASSE', 'Alpha', 'alpha']
        self.assertEqual(sorted(names, key=apps_page.app_sort_key), ['Alpha', 'alpha', 'Straße', 'STRASSE', 'zulu'])

    def test_collision_captions_include_all_sources_and_skip_unique_names(self):
        rows = [('Archive', 'System'), ('Bridge', 'System'), ('archive', 'Flatpak'), ('ARCHIVE', 'System')]
        self.assertEqual(apps_page.collision_captions(rows), ['System', '', 'Flatpak', 'System'])
        self.assertEqual(apps_page.collision_captions([]), [])

    def test_filter_is_a_casefolded_name_substring(self):
        self.assertTrue(apps_page.filter_matches('GNOME Straße View', 'STRASSE v'))
        self.assertTrue(apps_page.filter_matches('Archive', ''))
        self.assertFalse(apps_page.filter_matches('Archive', 'pak'))

    def test_menu_matches_shared_fixture(self):
        fixture = json.loads((ROOT / 'tools/fixtures/app-menu-order.json').read_text())
        entry = Path(self.enterContext(TemporaryDirectory()), 'fixture.desktop')

        def assert_menu(info, state, visible, shortcuts):
            groups = {}
            for row in fixture:
                if 'files' in row['surfaces'] and row['id'] in visible:
                    groups.setdefault(row['group'], []).append((row['id'], row['label']))
            menu = apps_page.app_menu_items(info, state)
            actual = []
            for index in range(menu.get_n_items()):
                section = menu.get_item_link(index, 'section')
                rows = []
                for row in range(section.get_n_items()):
                    label = section.get_item_attribute_value(row, 'label', None).get_string()
                    self.assertIsNone(section.get_item_attribute_value(row, 'icon', None))
                    action = section.get_item_attribute_value(row, 'action', None)
                    if action is not None:
                        row_id = action.get_string().removeprefix('apps-grid.')
                    else:
                        row_id = 'shortcuts'
                        submenu = section.get_item_link(row, 'submenu')
                        self.assertEqual(submenu.get_n_items(), len(shortcuts))
                        for shortcut_index, (shortcut_label, target) in enumerate(shortcuts):
                            for key, expected in (('label', shortcut_label), ('target', target),
                                                  ('action', 'apps-grid.launch-shortcut')):
                                self.assertEqual(submenu.get_item_attribute_value(shortcut_index, key, None).get_string(),
                                                 expected)
                    rows.append((row_id, label))
                actual.append(rows)
            self.assertEqual(actual, list(groups.values()))

        for marker, with_shortcut in product(('', 'X-Andromeda-Custom=true', 'X-Andromeda-Custom-Name=true',
                                              'X-Andromeda-Custom-Icon=true'), (False, True)):
            entry.write_text('[Desktop Entry]\nType=Application\nName=Fixture\nExec=/usr/bin/true\n'
                             + (f'{marker}\n' if marker else '')
                             + ('Actions=Fixture;\n\n[Desktop Action Fixture]\nName=Open fixture\nExec=/usr/bin/true\n'
                                if with_shortcut else ''))
            info = GioUnix.DesktopAppInfo.new_from_filename(str(entry))
            local = {'open', 'rename', 'change-icon', 'storage'}
            if marker:
                local.add('reset')
            if with_shortcut:
                local.add('shortcuts')
            shortcuts = [('Open fixture', 'Fixture')] if with_shortcut else []
            assert_menu(info, None, local, shortcuts)
            for (running, new_window), favorite, removable, details, can_favorite in product(
                ((False, False), (True, False), (True, True)), (False, True), (False, True), (False, True), (False, True),
            ):
                with self.subTest(marker=marker, shortcuts=shortcuts, running=running, new_window=new_window,
                                  favorite=favorite, removable=removable, details=details, can_favorite=can_favorite):
                    visible = set(local)
                    if can_favorite:
                        visible.add('remove-from-taskbar' if favorite else 'add-to-taskbar')
                    if running:
                        visible.add('close')
                    if new_window:
                        visible.add('new-window')
                    if removable:
                        visible.add('uninstall')
                    if details:
                        visible.add('app-info')
                    # Files uses its own 5f marker, even while Shell's app monitor catches up.
                    assert_menu(info, (running, favorite, not marker, removable, new_window, details, can_favorite),
                                visible, shortcuts)
        entry.write_text('[Desktop Entry]\nType=Application\nName=Fixture\nExec=/usr/bin/true\n'
                         'Actions=new-window;\n\n[Desktop Action new-window]\nName=Another window\nExec=/usr/bin/true\n')
        info = GioUnix.DesktopAppInfo.new_from_filename(str(entry))
        local = {'open', 'rename', 'change-icon', 'storage'}
        assert_menu(info, None, local | {'shortcuts'}, [('Another window', 'new-window')])
        assert_menu(info, (True, False, False, False, True, False, True),
                    local | {'add-to-taskbar', 'new-window', 'close'}, [])
        assert_menu(Mock(), None, {'open', 'storage'}, [])

    def test_state_cache_cancels_superseded_requests_and_reloads_on_owner_change(self):
        methods = apps_page.AppsGridPage
        page = types.SimpleNamespace(_lifetime=object(), _app_states={}, _state_requests={}, _proxy=Mock())
        for name in ('_prefetch_app_state', '_shell_state_changed', '_clear_app_states', '_shell_owner_changed'):
            setattr(page, name, types.MethodType(getattr(methods, name), page))

        page._prefetch_app_state(REMOVABLE_ID)
        page._prefetch_app_state(REMOVABLE_ID)
        fetch = page._proxy.get_app_state
        fetch.assert_called_once()
        _, old, old_reply = fetch.call_args.args
        page._shell_state_changed(UNKNOWN_ID)
        fetch.assert_called_once()
        page._shell_state_changed(REMOVABLE_ID)
        self.assertTrue(old.is_cancelled())
        old_reply((True, False, False, True, True, False, True))
        self.assertEqual(page._app_states, {})
        state = (False, True, False, True, False, True, True)
        fetch.call_args.args[-1](state)
        self.assertEqual(page._app_states, {REMOVABLE_ID: state})
        page._shell_owner_changed()
        self.assertEqual(fetch.call_count, 3)
        self.assertEqual(page._app_states, {})
        fetch.call_args.args[-1](None)
        self.assertEqual(page._app_states, {REMOVABLE_ID: None})

    def test_menu_shortcut_uses_the_widgets_launch_context(self):
        info = Mock(list_actions=Mock(return_value=['Fixture']))
        popover = Mock()
        popover.get_parent.return_value.item.info = info
        page = types.SimpleNamespace(_popover=popover, get_display=Mock())
        action = Gio.SimpleAction.new('launch-shortcut', GLib.VariantType.new('s'))
        activate = apps_page.AppsGridPage._activate_menu_action
        activate(page, action, GLib.Variant('s', 'Other'))
        info.launch_action.assert_not_called()
        activate(page, action, GLib.Variant('s', 'Fixture'))
        context = page.get_display.return_value.get_app_launch_context.return_value
        info.launch_action.assert_called_once_with('Fixture', context)

    def test_open_menu_dispatches_its_snapshot_after_shell_state_is_invalidated(self):
        methods = apps_page.AppsGridPage
        app_id = REMOVABLE_ID
        cell = Mock()
        cell.item.details = {'id': app_id}
        cell.item.info.get_id.return_value = app_id
        cancellable = Gio.Cancellable()
        page = Mock(_popover=None, _lifetime=cancellable,
                    _app_states={app_id: (True, False, False, True, True, True, True)},
                    _state_requests={})
        for name in ('_show_menu', '_shell_state_changed', '_activate_menu_action', '_activate_shell_action'):
            setattr(page, name, types.MethodType(getattr(methods, name), page))
        gtk = apps_page.Gtk
        with patch.object(gtk.PopoverMenu, 'new_from_model') as make_popover:
            make_popover.return_value.get_parent.return_value = cell
            self.assertTrue(page._show_menu(cell))
        make_popover.return_value.assert_has_calls([
            call.set_parent(cell), call.set_position(gtk.PositionType.RIGHT), call.set_valign(gtk.Align.START),
            call.set_has_arrow(False), call.popup(),
        ])

        page._shell_state_changed(app_id)
        self.assertEqual(page._app_states, {})
        page._activate_menu_action(Gio.SimpleAction.new('add-to-taskbar', None), None)
        page._proxy.set_favorite.assert_called_once()
        called_id, on, token, reply = page._proxy.set_favorite.call_args.args
        self.assertEqual((called_id, on, token), (app_id, True, cancellable))
        reply(False)
        page._toasts.add_toast.assert_called_once()
        page._activate_menu_action(Gio.SimpleAction.new('remove-from-taskbar', None), None)
        page._proxy.set_favorite.assert_called_once()

    def test_context_press_uses_the_current_hit_in_view_coordinates(self):
        gesture = Mock()
        archive, zenith = Mock(), Mock()
        bounds = Mock(get_x=Mock(return_value=250), get_y=Mock(return_value=70))
        zenith.compute_bounds.return_value = True, bounds
        hit_widget = Mock()
        view = Mock(pick=Mock(return_value=hit_widget))
        page = Mock(_view=view, _cell_for_widget=Mock(return_value=zenith))
        page._selection.get_selected_item.return_value = archive
        apps_page.AppsGridPage._context_pressed(page, gesture, 1, 290, 86)
        view.pick.assert_called_once_with(290, 86, apps_page.Gtk.PickFlags.DEFAULT)
        page._cell_for_widget.assert_called_once_with(hit_widget)
        zenith.compute_bounds.assert_called_once_with(view)
        page._show_menu.assert_called_once_with(zenith, 40, 16)
        gesture.set_state.assert_called_once_with(apps_page.Gtk.EventSequenceState.CLAIMED)

    def test_read_only_shortcuts_capture_file_writes(self):
        control, shift = Gdk.ModifierType.CONTROL_MASK, Gdk.ModifierType.SHIFT_MASK
        for key, modifiers, blocked in (
            (Gdk.KEY_v, control, True), (Gdk.KEY_Insert, shift, True), (Gdk.KEY_N, control | shift, True),
            (Gdk.KEY_Delete, 0, True), (Gdk.KEY_KP_Delete, shift, True),
            (Gdk.KEY_F2, 0, False), (Gdk.KEY_n, control, False), (Gdk.KEY_v, 0, False),
        ):
            with self.subTest(key=Gdk.keyval_name(key), modifiers=modifiers):
                self.assertIs(apps_page._folder_write_shortcut(key, modifiers), blocked)
        drop = Mock()
        self.assertTrue(apps_page._reject_drop(None, drop, 0, 0))
        drop.finish.assert_called_once_with(Gdk.DragAction(0))

    def test_open_activates_once_and_restores_the_row_before_deferred_detach(self):
        methods = apps_page.AppsGridPage
        for popdown_first in (True, False):
            for menu_has_focus in (True, False):
                with self.subTest(popdown_first=popdown_first, menu_has_focus=menu_has_focus):
                    item = object()
                    row = Mock()
                    cell = Mock(item=item, get_parent=Mock(return_value=row))
                    popover = Mock(get_parent=Mock(return_value=cell), get_visible=Mock(return_value=True))
                    focus = Mock(is_ancestor=Mock(return_value=menu_has_focus))
                    root = Mock(get_focus=Mock(return_value=focus))
                    row.grab_focus.side_effect = lambda: setattr(root.get_focus, 'return_value', row)
                    row.is_ancestor.return_value = False
                    launch_state = []

                    def launch(item):
                        launch_state.append((item, popover.get_visible(), popover.get_parent(), root.get_focus()))

                    page = types.SimpleNamespace(_popover=popover, _menu_close_idle=0,
                                                 _menu_signals=Mock(), _open_app=launch,
                                                 get_root=lambda: root, _row_for_cell=methods._row_for_cell)
                    for name in ('_close_menu', '_restore_menu_focus', '_finish_menu_close', '_menu_closed'):
                        setattr(page, name, types.MethodType(getattr(methods, name), page))

                    def popdown():
                        if popover.get_visible():
                            popover.get_visible.return_value = False
                            page._menu_closed(popover)

                    popover.popdown.side_effect = popdown
                    with patch.object(GLib, 'idle_add', return_value=11) as idle:
                        if popdown_first:
                            popdown()
                        methods._activate_menu_action(page, Gio.SimpleAction.new('open', None), None)
                        self.assertEqual(launch_state, [(item, False, cell, row if menu_has_focus else focus)])
                        self.assertIs(page._popover, popover)
                        popover.unparent.assert_not_called()
                        idle.assert_called_once_with(page._finish_menu_close, popover)

                    self.assertIs(page._finish_menu_close(popover), GLib.SOURCE_REMOVE)
                    popover.unparent.assert_called_once_with()
                    self.assertIsNone(page._popover)
                    self.assertEqual(page._menu_close_idle, 0)
                    self.assertEqual(row.grab_focus.call_count, int(menu_has_focus))

    def test_list_menu_focus_resolves_to_the_current_selected_position(self):
        view = Mock()
        popover = Mock(get_parent=Mock(return_value=None))
        selected, other = object(), object()
        row = Mock(is_ancestor=lambda widget: widget is view)
        cell = Mock(is_ancestor=lambda widget: widget is view)
        other_row = Mock(is_ancestor=lambda widget: widget is view)
        menu_button = Mock(is_ancestor=lambda widget: widget in (popover, view))
        outside = Mock(is_ancestor=lambda _widget: False)
        unmapped = Mock(is_ancestor=lambda widget: widget is view, get_mapped=Mock(return_value=False))
        cells = {row: types.SimpleNamespace(item=selected), cell: types.SimpleNamespace(item=selected),
                 other_row: types.SimpleNamespace(item=other), menu_button: types.SimpleNamespace(item=selected),
                 unmapped: types.SimpleNamespace(item=selected)}
        page = types.SimpleNamespace(
            _list=view, _view=view, _selection=Mock(get_selected=Mock(return_value=2)),
            _cell_for_widget=cells.get, _focus_view=Mock(), get_root=Mock())
        restore = types.MethodType(apps_page.AppsGridPage._restore_list_menu_focus, page)
        for focus, mapped, item, refocus in (
            (None, True, selected, True),
            (menu_button, True, selected, True),
            (view, True, selected, True),
            (row, True, selected, False),
            (cell, True, selected, False),
            (other_row, True, selected, True),
            (unmapped, True, selected, True),
            (outside, True, selected, False),
            (view, False, selected, False),
            (None, True, None, False),
        ):
            with self.subTest(focus=focus, mapped=mapped, item=item, refocus=refocus):
                page.get_root.return_value.get_focus.return_value = focus
                view.get_mapped.return_value = mapped
                page._selection.get_selected_item.return_value = item
                page._focus_view.reset_mock()
                restore(popover)
                self.assertEqual(page._focus_view.call_args_list, [call(2)] if refocus else [])

    def test_list_menu_focus_uses_the_attached_row_before_it_can_scroll(self):
        item, other = object(), object()
        view = Mock()
        row = Mock()
        anchor = Mock(spec=apps_page._AppListCell, item=item)
        anchor.get_parent.return_value.get_parent.return_value = row
        popover = Mock(get_parent=Mock(return_value=anchor))
        page = types.SimpleNamespace(_list=view, _view=view, _selection=Mock(), get_root=Mock(),
                                     _focus_view=Mock(), _row_for_cell=apps_page.AppsGridPage._row_for_cell)
        page.get_root.return_value.get_focus.return_value = None
        for selected, mapped, grab in ((item, True, True), (item, False, False), (other, True, False)):
            with self.subTest(selected=selected, mapped=mapped):
                page._selection.get_selected_item.return_value = selected
                row.get_mapped.return_value = mapped
                row.grab_focus.reset_mock()
                apps_page.AppsGridPage._restore_list_menu_focus(page, popover)
                self.assertEqual(row.grab_focus.call_count, int(grab))
        page._focus_view.assert_not_called()

    def test_list_menu_rechecks_focus_after_deferred_detach(self):
        methods = apps_page.AppsGridPage
        anchor = Mock(spec=apps_page._AppListCell, item=types.SimpleNamespace(details={'id': REMOVABLE_ID}))
        popover = Mock(get_parent=Mock(return_value=anchor))
        order = []
        page = types.SimpleNamespace(
            _popover=popover, _menu_close_idle=0, _restore_menu_focus=Mock(),
            _restore_list_menu_focus=lambda menu, app_id=None: order.append((menu.get_parent(), app_id)),
            _close_menu=lambda: setattr(popover.get_parent, 'return_value', None))
        page._finish_menu_close = types.MethodType(methods._finish_menu_close, page)
        with patch.object(GLib, 'idle_add', return_value=11) as idle:
            methods._menu_closed(page, popover)
            idle.assert_called_once_with(page._finish_menu_close, popover)
            self.assertEqual(order, [(anchor, None)])
            self.assertEqual(page._menu_close_idle, 11)
        self.assertIs(page._finish_menu_close(popover), GLib.SOURCE_REMOVE)
        page._restore_menu_focus.assert_not_called()
        self.assertEqual(order, [(anchor, None), (None, REMOVABLE_ID)])
        self.assertEqual(page._menu_close_idle, 0)

    def test_list_menu_reselects_its_app_when_the_focused_row_loses_selection(self):
        methods, gtk = apps_page.AppsGridPage, apps_page.Gtk
        zenith = apps_page._AppItem(Mock(), 'Zenith', '', {'id': REMOVABLE_ID}, 1)
        bridge = apps_page._AppItem(Mock(), 'Bridge', '', {'id': SYSTEM_ID}, 2)
        store = Gio.ListStore.new(apps_page._AppItem)
        store.splice(0, 0, [bridge, zenith])
        ordered = gtk.SortListModel(model=store, sorter=gtk.CustomSorter.new(apps_page._compare_sizes))
        selection = gtk.SingleSelection(autoselect=False, can_unselect=True)
        selection.set_model(ordered)
        view = Mock()
        row = Mock(is_ancestor=lambda widget: widget is view)
        cell = types.SimpleNamespace(item=bridge)
        page = types.SimpleNamespace(_list=view, _view=view, _selection=selection,
                                     _cell_for_widget=lambda _focus: cell, _focus_view=Mock(),
                                     get_root=Mock(return_value=Mock(get_focus=Mock(return_value=row))))
        for name in ('_app_position', '_restore_selection'):
            setattr(page, name, types.MethodType(getattr(methods, name), page))
        popover = Mock(get_parent=Mock(return_value=None))

        methods._restore_list_menu_focus(page, popover, REMOVABLE_ID)
        self.assertIsNone(selection.get_selected_item())
        cell.item = zenith
        methods._restore_list_menu_focus(page, popover, REMOVABLE_ID)
        self.assertIs(selection.get_selected_item(), zenith)
        self.assertEqual(selection.get_selected(), 0)
        page._focus_view.assert_not_called()

    def test_monitor_and_uninstall_signals_share_one_refresh_idle(self):
        methods = apps_page.AppsGridPage
        page = types.SimpleNamespace(_refresh_idle=0, _lifetime=object(), _uninstalled=set(),
                                     get_mapped=Mock(return_value=True), refresh=Mock(), _clear_app_states=set)
        page._run_refresh = types.MethodType(methods._run_refresh, page)
        page._queue_refresh = types.MethodType(methods._queue_refresh, page)
        app_uninstalled = types.MethodType(methods._app_uninstalled, page)
        with patch.object(GLib, 'idle_add', side_effect=[11, 12, 13]) as idle:
            page._queue_refresh(Gio.AppInfoMonitor.get())
            app_uninstalled(REMOVABLE_ID)
            page._queue_refresh()
            idle.assert_called_once_with(page._run_refresh)
            self.assertEqual(page._uninstalled, {REMOVABLE_ID})
            page.refresh.assert_not_called()
            self.assertIs(page._run_refresh(), GLib.SOURCE_REMOVE)
            page.refresh.assert_called_once_with()
            self.assertEqual(page._refresh_idle, 0)

            app_uninstalled(UNKNOWN_ID)
            self.assertEqual(page._refresh_idle, 12)
            self.assertIs(page._run_refresh(), GLib.SOURCE_REMOVE)
            self.assertEqual(page.refresh.call_count, 2)

            page._queue_refresh()
            page.get_mapped.return_value = False
            self.assertIs(page._run_refresh(), GLib.SOURCE_REMOVE)
            page._queue_refresh()
            app_uninstalled(SYSTEM_ID)
            self.assertEqual(idle.call_count, 3)
            self.assertEqual(page.refresh.call_count, 2)
            self.assertEqual(page._uninstalled, {REMOVABLE_ID, UNKNOWN_ID})

    def test_uninstall_refocuses_the_nearest_app_when_the_refresh_recycles_the_focused_row(self):
        methods, gtk = apps_page.AppsGridPage, apps_page.Gtk
        for menu_pending in (True, False):
            with self.subTest(menu_pending=menu_pending):
                infos = [Mock(get_id=Mock(return_value=app_id), get_display_name=Mock(return_value=name))
                         for app_id, name in ((UNKNOWN_ID, 'Archive'), (SYSTEM_ID, 'Bridge'), (REMOVABLE_ID, 'Zenith'))]
                store = Gio.ListStore.new(apps_page._AppItem)
                store.splice(0, 0, [apps_page._AppItem(info, info.get_display_name(), '') for info in infos])
                selection = gtk.SingleSelection(model=store, autoselect=False, can_unselect=True)
                selection.set_selected(2)
                old_focus = object()
                root = Mock(get_focus=Mock(return_value=old_focus))
                cell = types.SimpleNamespace(item=selection.get_selected_item())
                page = types.SimpleNamespace(_lifetime=object(), _uninstalled=set(), _refresh_idle=0,
                                             _selection=selection, _grid=Mock(), _empty=Mock(), _size_cache={},
                                             _selected_app_id=REMOVABLE_ID,
                                             _clear_app_states=set,
                                             _update_empty=Mock(), get_root=lambda: root, get_mapped=lambda: True,
                                             _cell_for_widget=lambda focus: cell if focus is old_focus else None)
                page._view = page._grid
                for name in ('_app_position', '_remember_selection', '_restore_selection', '_app_uninstalled',
                             '_focus_view', '_queue_refresh', '_run_refresh', 'refresh'):
                    setattr(page, name, types.MethodType(getattr(methods, name), page))
                selection.connect('notify::selected-item', page._remember_selection)

                def splice(*args):
                    store.splice(*args)
                    cell.item = None
                    root.get_focus.return_value = None

                page._store = Mock(splice=splice, get_n_items=store.get_n_items)
                # A refresh that wins the race with the close idle detaches the old menu button.
                page._close_menu = Mock(side_effect=lambda: setattr(root.get_focus, 'return_value', None)
                                        if menu_pending else None)
                with (patch.object(apps_page, '_installed_apps', return_value=infos),
                      patch.object(GLib, 'idle_add', return_value=12) as idle):
                    page._queue_refresh()  # AppInfoMonitor queued a refresh before the signal arrived.
                    page._app_uninstalled(REMOVABLE_ID)
                    idle.assert_called_once_with(page._run_refresh)
                    self.assertIs(page._run_refresh(), GLib.SOURCE_REMOVE)

                self.assertEqual([item.display_name for item in store], ['Archive', 'Bridge'])
                self.assertEqual(selection.get_selected_item().display_name, 'Bridge')
                self.assertEqual(page._grid.method_calls, [call.scroll_to(1, gtk.ListScrollFlags.FOCUS, None),
                                                           call.grab_focus()])
                self.assertEqual(page._refresh_idle, 0)

    def test_refresh_prefers_the_same_app_then_the_nearest_position(self):
        gtk = apps_page.Gtk
        archive, bridge = (types.SimpleNamespace(details={'id': app_id}) for app_id in (UNKNOWN_ID, SYSTEM_ID))
        model = Mock(get_n_items=Mock(return_value=2), get_item=[archive, bridge].__getitem__)
        page = types.SimpleNamespace(_selection=Mock(get_model=Mock(return_value=model)))
        position = types.MethodType(apps_page.AppsGridPage._app_position, page)
        self.assertEqual(position(SYSTEM_ID, 0), 1)
        self.assertEqual(position(REMOVABLE_ID, 2), 1)
        self.assertEqual(position(None), gtk.INVALID_LIST_POSITION)
        model.get_n_items.return_value = 0
        self.assertEqual(position(REMOVABLE_ID, 2), gtk.INVALID_LIST_POSITION)

    def test_themed_app_icon_is_kept_when_the_theme_has_it(self):
        # Appending the generic name let the current theme's generic icon win over hicolor app icons.
        icon = Gio.ThemedIcon.new_from_names(['org.example.App', 'example-app'])
        self.assertIs(apps_page.app_icon(icon, lambda _icon: True), icon)
        self.assertIs(apps_page.app_icon(icon), icon)

    def test_unresolvable_themed_app_icon_uses_generic_icon(self):
        icon = Gio.ThemedIcon.new('org.example.Missing')
        self.assertEqual(apps_page.app_icon(icon, lambda _icon: False).get_names()[0], 'application-x-executable')

    def test_app_without_icon_uses_generic_icon(self):
        self.assertEqual(apps_page.app_icon(None).get_names()[0], 'application-x-executable')

    def test_app_icon_from_file_is_preserved(self):
        icon = Gio.FileIcon.new(Gio.File.new_for_path('/usr/share/pixmaps/example-app.png'))
        self.assertIs(apps_page.app_icon(icon), icon)


class AppsTest(unittest.TestCase):
    def test_size_sort_uses_name_and_preserves_equal_rows(self):
        entries = [(None, 'Alpha'), (42, 'Beta'), (42, 'alpha'), (42, 'Alpha'),
                   (200, 'Big'), (0, 'Zero'), (None, 'Zulu')]
        ranked = sorted(range(len(entries)), key=lambda index: apps.app_sort_key(*entries[index], index))
        self.assertEqual(ranked, [4, 2, 3, 1, 5, 0, 6])

    def test_subtitle_formats_size_and_only_known_sources(self):
        size = GLib.format_size(1_200_000)
        self.assertEqual(apps.app_subtitle(1_200_000, 'flatpak'), f'{size} · Flatpak')
        self.assertEqual(apps.app_subtitle(1_200_000, 'package'), f'{size} · System package')
        self.assertEqual(apps.app_subtitle(1_200_000, None), size)
        self.assertEqual(apps.app_subtitle(0, None), GLib.format_size(0))
        self.assertEqual(apps.app_subtitle(None, None), 'Unavailable')

    def test_catalogue_uses_should_show(self):
        visible, hidden = Mock(), Mock()
        visible.should_show.return_value = True
        hidden.should_show.return_value = False
        with patch.dict(os.environ, ANDROMEDA_FILES_FAKE_APPS='0'), patch.object(
                Gio.AppInfo, 'get_all', return_value=[visible, hidden]):
            self.assertEqual(apps._installed_apps(), [visible])

    def test_fixture_banner_is_only_shown_with_sample_apps(self):
        with patch.object(apps.Adw, 'Banner') as banner:
            with patch.dict(os.environ, ANDROMEDA_FILES_FAKE_APPS='0'):
                self.assertIsNone(apps.app_fixture_banner())
                banner.assert_not_called()
            with patch.dict(os.environ, ANDROMEDA_FILES_FAKE_APPS='1'):
                self.assertIs(apps.app_fixture_banner(), banner.return_value)
                banner.assert_called_once_with(title='Test mode: sample apps and sizes', revealed=True)

    def test_desktop_entry_identifies_flatpak_by_export_or_key(self):
        root = Path(self.enterContext(TemporaryDirectory()))
        app_id = 'org.example.Zenith.desktop'
        entry = '[Desktop Entry]\nType=Application\nName=Zenith\nExec=/usr/bin/true\n'

        def details(directory, extra=''):
            desktop = directory / app_id
            directory.mkdir(parents=True, exist_ok=True)
            desktop.write_text(entry + extra)
            info = GioUnix.DesktopAppInfo.new_from_filename(str(desktop))
            return apps._app_details(info, app_id)

        with patch.object(GLib, 'get_user_data_dir', return_value=str(root / 'user')), patch.object(
                apps, 'SYSTEM_FLATPAK', str(root / 'system')):
            user = details(root / 'user/flatpak/exports/share/applications')
            system = details(root / 'system/exports/share/applications', 'X-Flatpak=org.example.Other\n')
            key_only = details(root / 'applications', 'X-Flatpak=org.example.Zenith\n')
        self.assertEqual((user['flatpak_id'], user['scope']), ('org.example.Zenith', 'user'))
        self.assertEqual((system['flatpak_id'], system['scope']), ('org.example.Other', 'system'))
        self.assertEqual(key_only['flatpak_id'], 'org.example.Zenith')
        self.assertNotIn('scope', key_only)

    def test_rpm_paths_are_queried_once_and_missing_entries_do_not_shift_sizes(self):
        alpha, unowned, missing, delta = (f'/usr/share/applications/{name}.desktop'
                                         for name in ('alpha', 'unowned', 'missing', 'delta'))
        applications = [dict(id=path, desktop_path=path) for path in (alpha, unowned, missing, delta)]
        applications.append(dict(id='same path', desktop_path=delta))
        result = f'alpha\t420\nfile {unowned} is not owned by any package\ndelta\t820\n'
        errors = f'error: file {missing}: No such file or directory\n'
        launcher = Mock()
        process = launcher.spawnv.return_value
        process.communicate.return_value = True, GLib.Bytes.new(result.encode()), GLib.Bytes.new(errors.encode())
        cancel = Gio.Cancellable()
        with patch.object(Gio.SubprocessLauncher, 'new', return_value=launcher):
            sizes = list(app_sizes.app_sizes(applications, '/home/test', cancel))
        launcher.spawnv.assert_called_once_with(
            ['rpm', '-qf', '--qf', r'%{NAME}\t%{SIZE}\n', alpha, unowned, missing, delta])
        process.communicate.assert_called_once_with(None, cancel)
        self.assertEqual(sizes, [{'id': alpha, 'size': 420, 'source': 'package'},
                                 {'id': unowned, 'size': None, 'source': None},
                                 {'id': missing, 'size': None, 'source': None},
                                 {'id': delta, 'size': 820, 'source': 'package'},
                                 {'id': 'same path', 'size': 820, 'source': 'package'}])

    def test_rpm_multiple_owners_do_not_mislabel_other_paths(self):
        self.assertEqual(app_sizes.parse_rpm_sizes(
            ['/a', '/b', '/c', '/d', '/e'],
            'one\t10\ntwo\t20\nfile /b is not owned by any package\nthree\t30\nfour\t40\nfive\t50\n'
            'file /e is not owned by any package\n', ''), {'/a': 30})

    def test_cancelled_rpm_stops_the_query(self):
        cancel = Gio.Cancellable()

        def communicate(_input, cancellable):
            cancellable.cancel()
            raise GLib.Error('Cancelled')

        launcher = Mock()
        process = launcher.spawnv.return_value
        process.communicate.side_effect = communicate
        with patch.object(Gio.SubprocessLauncher, 'new', return_value=launcher), self.assertRaises(ScanCancelled):
            app_sizes._rpm_sizes(['/usr/share/applications/fixture.desktop'], cancel)
        process.force_exit.assert_called_once_with()

    def test_flatpak_maps_installed_refs_and_adds_local_data(self):
        def ref(name, size, *, current, arch='x86_64'):
            result = Mock()
            result.get_name.return_value = name
            result.get_arch.return_value = arch
            result.get_is_current.return_value = current
            result.get_installed_size.return_value = size
            return result

        home = Path(self.enterContext(TemporaryDirectory()))
        data = home / '.var/app/org.example.Zenith'
        data.mkdir(parents=True)
        (data / 'settings').write_bytes(b'123456')
        user, system = Mock(), Mock()
        user.list_installed_refs_by_kind.return_value = [ref('org.example.Zenith', 1, current=False),
                                                        ref('org.example.Zenith', 50, current=True)]
        system.list_installed_refs_by_kind.return_value = [ref('org.example.Zenith', 100, current=True)]
        cancel = Gio.Cancellable()
        fake_flatpak = types.SimpleNamespace(Installation=types.SimpleNamespace(new_user=Mock(return_value=user),
                                               new_system=Mock(return_value=system)),
                                             RefKind=types.SimpleNamespace(APP=object()),
                                             get_default_arch=lambda: 'x86_64')
        requests = [dict(id=scope or 'unspecified', desktop_path='', flatpak_id='org.example.Zenith', scope=scope)
                    for scope in ('system', 'user', None)]
        requests.append(dict(id='absent', desktop_path='', flatpak_id='org.example.Absent'))
        with patch.object(gi, 'require_version'), patch.dict(sys.modules, {'gi.repository.Flatpak': fake_flatpak}):
            sizes = list(app_sizes.app_sizes(requests, str(home), cancel))
        self.assertEqual([(app['id'], app['size'], app['source']) for app in sizes],
                         [('system', 106, 'flatpak'), ('user', 56, 'flatpak'),
                          ('unspecified', 56, 'flatpak'), ('absent', None, 'flatpak')])
        for installation in (user, system):
            installation.list_installed_refs_by_kind.assert_called_once_with(fake_flatpak.RefKind.APP, cancel)


class AppsProxyTest(unittest.TestCase):
    def setUp(self):
        self.bus = Mock(spec=Gio.DBusConnection)
        self.bus.call_finish.side_effect = lambda result: result
        self.apps_name, self.shell_name = Mock(spec=Gio.DBusProxy), Mock(spec=Gio.DBusProxy)
        self.apps_name.get_connection.return_value = self.bus
        for proxy in (self.apps_name, self.shell_name):
            proxy.get_name_owner.return_value = None
        self.proxy = apps_proxy.AppsProxy()
        self.cancel = Gio.Cancellable()
        self.changed, self.uninstalled = Mock(), Mock()
        self.state_changed = Mock()
        with patch.object(Gio.DBusProxy, 'new_for_bus') as new, patch.object(
                Gio.DBusProxy, 'new_for_bus_finish', side_effect=[self.shell_name, self.apps_name]):
            self.proxy.start(self.changed, self.uninstalled, self.state_changed)
            self.assertEqual(new.call_count, 2)
            for request, (watched, object_path) in zip(new.call_args_list, (
                ('org.gnome.Shell', '/org/gnome/Shell'),
                ('org.gnome.Shell.Extensions.Andromeda.Apps', '/org/gnome/Shell/Extensions/Andromeda/Apps'),
            ), strict=True):
                bus, flags, _, name, path, interface, self.proxy_lifetime, ready = request.args
                self.assertEqual((bus, name, path, interface), (Gio.BusType.SESSION, watched, object_path, watched))
                self.assertTrue(flags & Gio.DBusProxyFlags.DO_NOT_AUTO_START)
                ready(None, object())
        self.addCleanup(self.proxy.stop)
        self.signals = dict(item.args for item in self.apps_name.connect.call_args_list)
        self.shell_signals = dict(item.args for item in self.shell_name.connect.call_args_list)

    def owner(self, name):
        self.apps_owner(name)
        self.shell_owner(name)

    def apps_owner(self, name):
        self.apps_name.get_name_owner.return_value = name
        self.signals['notify::g-name-owner'](self.apps_name, None)

    def shell_owner(self, name):
        self.shell_name.get_name_owner.return_value = name
        self.shell_signals['notify::g-name-owner'](self.shell_name, None)

    def test_service_absent_skips_calls_and_appearance_starts_lookups(self):
        allowed, sent = Mock(), Mock()
        self.proxy.can_uninstall(REMOVABLE_ID, self.cancel, allowed)
        self.proxy.uninstall(REMOVABLE_ID, self.cancel, sent)
        allowed.assert_called_once_with(False, '')
        sent.assert_called_once_with(False)
        self.bus.call.assert_not_called()
        self.changed.assert_not_called()

        self.owner(':1.4')
        self.changed.assert_called_once_with()
        self.proxy.can_uninstall(REMOVABLE_ID, self.cancel, allowed)
        owner, path, interface, method, args, _, flags, _, cancel, reply = self.bus.call.call_args.args
        self.assertEqual((owner, path, interface), (':1.4', apps_proxy.OBJECT_PATH, apps_proxy.BUS_NAME))
        self.assertEqual((method, args.unpack(), flags, cancel),
                         ('CanUninstall', (REMOVABLE_ID,), Gio.DBusCallFlags.NO_AUTO_START, self.cancel))
        reply(self.bus, GLib.Variant('(bs)', (True, 'flatpak-user')))
        allowed.assert_called_with(True, 'flatpak-user')
        self.proxy.uninstall(REMOVABLE_ID, self.cancel, sent)
        owner, _, _, method, args, _, _, _, _, reply = self.bus.call.call_args.args
        self.assertEqual((owner, method, args.unpack()), (':1.4', 'Uninstall', (REMOVABLE_ID,)))
        reply(self.bus, GLib.Variant('()', ()))
        sent.assert_called_with(True)

    def test_owner_loss_rejects_stale_replies_and_signals(self):
        self.owner(':1.4')
        ready = Mock()
        self.proxy.can_uninstall(REMOVABLE_ID, self.cancel, ready)
        reply = self.bus.call.call_args.args[-1]
        self.owner(':1.5')
        reply(self.bus, GLib.Variant('(bs)', (True, 'flatpak-user')))
        ready.assert_called_once_with(False, '')
        signal = self.signals['g-signal']
        parameters = GLib.Variant('(s)', (REMOVABLE_ID,))
        signal(self.apps_name, ':1.4', 'Uninstalled', parameters)
        self.uninstalled.assert_not_called()
        signal(self.apps_name, ':1.5', 'Uninstalled', parameters)
        self.uninstalled.assert_called_once_with(REMOVABLE_ID)
        signal(self.apps_name, ':1.4', 'AppStateChanged', parameters)
        signal(self.apps_name, ':1.5', 'AppStateChanged', GLib.Variant('(b)', (True,)))
        self.state_changed.assert_not_called()
        signal(self.apps_name, ':1.5', 'AppStateChanged', parameters)
        self.state_changed.assert_called_once_with(REMOVABLE_ID)
        self.owner(None)
        self.assertEqual(self.changed.call_count, 4)
        self.proxy.stop()
        self.assertTrue(self.proxy_lifetime.is_cancelled())
        self.assertEqual(self.apps_name.disconnect.call_count, 2)
        self.assertEqual(self.shell_name.disconnect.call_count, 1)

    def test_rejects_an_apps_owner_that_is_not_shell(self):
        self.shell_owner(':1.4')
        self.apps_owner(':1.8')
        allowed, sent = Mock(), Mock()
        self.proxy.can_uninstall(REMOVABLE_ID, self.cancel, allowed)
        self.proxy.uninstall(REMOVABLE_ID, self.cancel, sent)
        self.bus.call.assert_not_called()
        allowed.assert_called_once_with(False, '')
        sent.assert_called_once_with(False)
        self.changed.assert_not_called()
        parameters = GLib.Variant('(s)', (REMOVABLE_ID,))
        for name in ('Uninstalled', 'AppStateChanged'):
            self.signals['g-signal'](self.apps_name, ':1.8', name, parameters)
        self.uninstalled.assert_not_called()
        self.state_changed.assert_not_called()
        self.apps_owner(':1.4')
        self.proxy.can_uninstall(REMOVABLE_ID, self.cancel, allowed)
        self.assertEqual(self.bus.call.call_args.args[0], ':1.4')
        self.shell_owner(None)
        self.bus.call.call_args.args[-1](self.bus, GLib.Variant('(bs)', (True, 'flatpak-user')))
        allowed.assert_called_with(False, '')
        self.assertEqual(self.changed.call_count, 2)

    def test_app_state_falls_back_for_absent_or_older_shell(self):
        ready = Mock()
        self.proxy.get_app_state(REMOVABLE_ID, self.cancel, ready)
        ready.assert_called_once_with(None)
        self.bus.call.assert_not_called()

        self.owner(':1.4')
        self.proxy.get_app_state(REMOVABLE_ID, self.cancel, ready)
        _, _, _, method, args, _, flags, _, cancel, reply = self.bus.call.call_args.args
        self.assertEqual((method, args.unpack(), flags, cancel),
                         ('GetAppState', (REMOVABLE_ID,), Gio.DBusCallFlags.NO_AUTO_START, self.cancel))
        reply(self.bus, GLib.Variant('(bbbbbbb)', (True, False, True, False, False, True, False)))
        ready.assert_called_with((True, False, True, False, False, True, False))

        for old_state in ((True, False, True, False), (True, False, True, False, False, True)):
            self.proxy.get_app_state(REMOVABLE_ID, self.cancel, ready)
            self.bus.call.call_args.args[-1](self.bus, GLib.Variant(f'({"b" * len(old_state)})', old_state))
            ready.assert_called_with(None)

        self.bus.call_finish.side_effect = Gio.DBusError.new_for_dbus_error(
            'org.freedesktop.DBus.Error.UnknownMethod', 'No such method')
        self.proxy.get_app_state(REMOVABLE_ID, self.cancel, ready)
        self.bus.call.call_args.args[-1](self.bus, object())
        ready.assert_called_with(None)

    def test_shell_app_actions_send_typed_arguments_and_ignore_cancelled_replies(self):
        self.owner(':1.4')
        for invoke, method, extra in ((self.proxy.new_window, 'NewWindow', ()),
                                      (self.proxy.close_app, 'CloseApp', ()),
                                      (self.proxy.show_details, 'ShowDetails', ()),
                                      (self.proxy.set_favorite, 'SetFavorite', (True,)),
                                      (self.proxy.set_favorite, 'SetFavorite', (False,))):
            with self.subTest(method=method, extra=extra):
                ready = Mock()
                cancellable = Gio.Cancellable()
                invoke(REMOVABLE_ID, *extra, cancellable, ready)
                _, _, _, name, args, _, flags, _, cancel, reply = self.bus.call.call_args.args
                self.assertEqual((name, args.unpack(), flags, cancel),
                                 (method, (REMOVABLE_ID, *extra), Gio.DBusCallFlags.NO_AUTO_START, cancellable))
                reply(self.bus, GLib.Variant('()', ()))
                ready.assert_called_once_with(True)
                invoke(REMOVABLE_ID, *extra, cancellable, ready)
                cancellable.cancel()
                self.bus.call.call_args.args[-1](self.bus, GLib.Variant('()', ()))
                ready.assert_called_once_with(True)

    def test_shell_action_errors_reach_the_caller_and_are_logged_once(self):
        self.owner(':1.4')
        ready = Mock()
        self.bus.call_finish.side_effect = Gio.DBusError.new_for_dbus_error(
            'org.freedesktop.DBus.Error.Failed', 'Taskbar favorites are locked')
        stderr = io.StringIO()
        with (patch.dict(os.environ, {'ANDROMEDA_FILES_DEBUG': '0'}),
              patch.object(callbacks, '_logged', False), redirect_stderr(stderr)):
            for _ in range(2):
                self.proxy.set_favorite(REMOVABLE_ID, True, self.cancel, ready)
                self.bus.call.call_args.args[-1](self.bus, object())
        self.assertEqual(ready.call_args_list, [call(False), call(False)])
        self.assertEqual(stderr.getvalue().count('Taskbar favorites are locked'), 1)


class StorageActionTest(unittest.TestCase):
    def test_setting_cancels_lookup_and_blocks_activation(self):
        from files_computer import storage

        settings = Mock()
        settings.get.return_value = False
        app = Mock()
        controller = storage.StorageAction(app, settings)
        self.addCleanup(controller.stop)
        value = GLib.Variant('s', '/')
        with patch.object(storage, 'DriveModel') as model, patch.object(storage, 'present_storage') as present:
            controller._activated(controller._action, value)
            model.assert_not_called()
            app.hold.assert_not_called()
            settings.get.return_value = True
            controller._enabled_changed()
            controller._action.activate(value)
            cancel, ready = model.return_value.read.call_args.args
            app.hold.assert_called_once()
            settings.get.return_value = False
            controller._enabled_changed()
            self.assertTrue(cancel.is_cancelled())
            self.assertFalse(controller._action.get_enabled())
            settings.get.return_value = True
            controller._enabled_changed()
            ready([])
            present.assert_not_called()
            app.release.assert_called_once()
            controller._action.activate(value)
            with patch.object(GLib, 'get_os_info', return_value='Example Linux'):
                model.return_value.read.call_args.args[1]([])
            present.assert_called_once()
            self.assertEqual(present.call_args.args[1].name, 'Example Linux')


class ScanTest(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))

    def test_apparent_size_dedupes_hardlinks_and_skips_symlinks_and_special_files(self):
        (self.root / 'sub').mkdir()
        with (self.root / 'sparse').open('wb') as file:
            file.truncate(1024 * 1024)
        (self.root / 'sub/file').write_bytes(b'123')
        os.link(self.root / 'sparse', self.root / 'sub/hardlink')
        (self.root / 'sub/loop').symlink_to('..', target_is_directory=True)
        (self.root / 'link').symlink_to('sub/file')
        os.mkfifo(self.root / 'fifo')
        self.assertEqual(scan_folder(str(self.root)), (1024 * 1024 + 3, 2))
        with self.assertRaises(OSError):
            scan_folder(f'{self.root}/sub/loop/')

    def test_unreadable_directory_is_skipped(self):
        (self.root / 'denied').mkdir()
        (self.root / 'denied/file').write_bytes(b'12345')
        (self.root / 'readable').write_bytes(b'123')
        open_directory = os.open

        def deny(path, *args, **kwargs):
            if path == 'denied':
                raise PermissionError(path)
            return open_directory(path, *args, **kwargs)

        with patch.object(os, 'open', side_effect=deny):
            self.assertEqual(scan_folder(str(self.root)), (3, 1))

    def test_different_devices_are_skipped(self):
        mount = self.root / 'mount'
        mount.mkdir()
        (mount / 'file').write_bytes(b'12345')
        separate_file = self.root / 'mount-file'
        separate_file.write_bytes(b'12345')
        (self.root / 'local').write_bytes(b'123')
        other_inodes = {mount.stat().st_ino, separate_file.stat().st_ino}
        device_of = lambda info: info.st_dev + (info.st_ino in other_inodes)
        self.assertEqual(scan_folder(str(self.root), device_of=device_of), (3, 1))

    def test_cancel_mid_walk(self):
        for number in range(5):
            (self.root / str(number)).touch()
        checked = []

        def device_of(info):
            checked.append(info.st_ino)
            return info.st_dev

        with self.assertRaises(ScanCancelled):
            scan_folder(str(self.root), cancelled=lambda: len(checked) == 3, device_of=device_of)
        self.assertEqual(len(checked), 3)
        self.assertEqual(scan_folder(str(self.root)), (0, 5))


class StorageTest(unittest.TestCase):
    def setUp(self):
        self.mount = Path(self.enterContext(TemporaryDirectory()))
        self.home = self.mount / 'home'
        self.home.mkdir()
        self.downloads = self.home / 'Downloads'
        self.system_flatpak = self.mount / 'var/lib/flatpak'

    def file(self, directory, name, size):
        directory.mkdir(parents=True, exist_ok=True)
        file = directory / name
        file.write_bytes(b'x' * size)
        return file

    def categories(self, used):
        filesystem = types.SimpleNamespace(f_blocks=1000, f_frsize=1, f_bavail=1000 - used)
        with patch.object(os, 'statvfs', return_value=filesystem):
            return list(storage_categories(self.mount, self.home, self.downloads, lambda: False,
                                           system_flatpak=self.system_flatpak))

    def test_category_sizes_dedupe_walks_and_floor_other(self):
        self.file(self.home / '.local/share/Trash/files', 'file', 10)
        download = self.file(self.downloads, 'file', 20)
        cache = self.file(self.home / '.cache', 'file', 30)
        os.link(download, cache.parent / 'hardlink')
        app = self.file(self.home / '.local/share/flatpak', 'user', 40)
        system = self.file(self.system_flatpak, 'system', 50)
        os.link(app, system.parent / 'hardlink')
        replies = self.categories(190)
        self.assertTrue(replies[0]['home_drive'])
        self.assertEqual([(reply['category'], reply['size']) for reply in replies],
                         [('free', 810), ('trash', 10), ('downloads', 20),
                          ('caches', 30), ('apps', 90), ('other', 40)])
        self.assertEqual(self.categories(100)[-1]['size'], 0)

    def test_other_drive_scans_only_its_trash(self):
        self.file(self.mount / f'.Trash-{os.getuid()}/files', 'file', 15)
        self.file(self.home / '.local/share/Trash/files', 'file', 10)
        self.file(self.downloads, 'file', 20)
        self.file(self.system_flatpak, 'system', 50)
        stat = os.stat

        def separate_home(path, *args, **kwargs):
            info = stat(path, *args, **kwargs)
            return types.SimpleNamespace(st_dev=info.st_dev + 1) if path == self.home else info

        with (patch.object(os, 'stat', side_effect=separate_home),
              patch.object(storage_scan, 'btrfs_device', return_value='')):
            replies = self.categories(190)
        self.assertFalse(replies[0]['home_drive'])
        self.assertEqual([(reply['category'], reply['size']) for reply in replies],
                         [('free', 810), ('trash', 15), ('other', 175)])

    def test_btrfs_sibling_subvolumes_share_storage_and_skip_other_filesystems(self):
        self.file(self.home / '.local/share/Trash/files', 'file', 10)
        self.file(self.downloads, 'file', 20)
        self.file(self.home / '.cache', 'file', 30)
        self.file(self.home / '.local/share/flatpak', 'file', 40)
        self.file(self.system_flatpak, 'file', 50)
        stat = os.stat
        scans = []

        def device(path):
            path = Path(path)
            if path == self.system_flatpak:
                return 60
            if path.is_relative_to(self.home):
                return 56
            return 40

        def device_stat(path, *args, **kwargs):
            info = stat(path, *args, **kwargs)
            return types.SimpleNamespace(st_dev=device(path), st_mode=info.st_mode)

        def entry_for(path):
            entry = Mock()
            entry.get_fs_type.return_value = 'btrfs'
            entry.get_device_path.return_value = {
                40: '/dev/mapper/primary[/root]', 56: '/dev/mapper/primary[/home]',
                60: '/dev/mapper/other[/apps]',
            }[device(path)]
            return entry, 0

        def scan(path, cancelled, *, expected_device, seen):
            scans.append(expected_device)
            return (sum(stat(file).st_size for file in Path(path).rglob('*') if not file.is_dir()), 1)

        with (patch.object(os, 'stat', side_effect=device_stat),
              patch.object(GioUnix.MountEntry, 'for_', side_effect=entry_for),
              patch.object(storage_scan, 'scan_folder', side_effect=scan)):
            replies = self.categories(190)
        self.assertTrue(replies[0]['home_drive'])
        self.assertEqual(start_directory(str(self.mount), str(self.home), replies[0]['home_drive']), str(self.home))
        self.assertEqual(scans, [56, 56, 56, 56])
        self.assertEqual([(reply['category'], reply['size']) for reply in replies],
                         [('free', 810), ('trash', 10), ('downloads', 20),
                          ('caches', 30), ('apps', 40), ('other', 90)])

    def test_space_map_starts_at_home_or_mount_root(self):
        self.assertEqual(start_directory('/', str(self.home), True), str(self.home))
        self.assertEqual(start_directory('/home', str(self.home), True), str(self.home))
        self.assertEqual(start_directory('/mnt/drive', str(self.home), False), '/mnt/drive')

    def test_thumbnails_size_and_clear_leave_directory_and_symlink_targets(self):
        directory = self.home / '.cache/thumbnails'
        self.file(directory / 'normal', 'thumbnail', 19)
        outside = self.file(self.mount / 'outside', 'keep', 23)
        (directory / 'link').symlink_to(outside.parent, target_is_directory=True)
        (directory / 'normal' / 'file-link').symlink_to(outside)
        self.assertEqual(thumbnails_size(self.home, lambda: False), 19)
        clear_thumbnails(self.home, lambda: False)
        self.assertTrue(directory.is_dir())
        self.assertEqual(list(directory.iterdir()), [])
        self.assertEqual(outside.read_bytes(), b'x' * 23)
        directory.rmdir()
        directory.symlink_to(outside.parent, target_is_directory=True)
        with self.assertRaises(OSError):
            clear_thumbnails(self.home, lambda: False)
        self.assertEqual(outside.read_bytes(), b'x' * 23)

    def test_flatpak_unused_ref_metadata_comes_from_the_same_installation(self):
        installation = Mock()
        ref = Mock()
        ref.format_ref.return_value = 'runtime/org.example.Platform/x86_64/stable'
        ref.get_kind.return_value = 'runtime'
        ref.get_name.return_value = 'org.example.Platform'
        ref.get_arch.return_value = 'x86_64'
        ref.get_branch.return_value = 'stable'
        installation.list_unused_refs.return_value = [ref]
        installation.get_installed_ref.return_value.get_installed_size.return_value = 101
        cancellable = object()
        self.assertEqual(unused_flatpak_refs(installation, 'system', cancellable), [
            {'ref': 'runtime/org.example.Platform/x86_64/stable', 'installation': 'system', 'size': 101},
        ])
        installation.list_unused_refs.assert_called_once_with(None, cancellable)
        installation.get_installed_ref.assert_called_once_with('runtime', 'org.example.Platform', 'x86_64',
                                                               'stable', cancellable)

    def test_flatpak_removal_only_uninstalls_approved_refs_still_unused(self):
        flatpak = Mock()
        installation = flatpak.Installation.new_user.return_value
        approved = 'runtime/org.example.Approved/x86_64/stable'
        other = 'runtime/org.example.Other/x86_64/stable'
        installation.list_unused_refs.return_value = [Mock(**{'format_ref.return_value': ref})
                                                      for ref in (approved, other)]
        cancellable = object()
        remove_unused_user_refs(flatpak, [approved, 'runtime/org.example.Used/x86_64/stable'], cancellable)
        flatpak.Transaction.new_for_installation.assert_called_once_with(installation, cancellable)
        transaction = flatpak.Transaction.new_for_installation.return_value
        transaction.add_uninstall.assert_called_once_with(approved)
        transaction.set_disable_prune.assert_called_once_with(True)
        transaction.set_disable_related.assert_called_once_with(True)
        transaction.run.assert_called_once_with(cancellable)


class HelperTest(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        (self.root / 'a\nö').write_bytes(b'12345')
        self.script = ROOT / 'nautilus/files_computer/helper.py'

    def read_reply(self, process):
        self.assertTrue(select.select([process.stdout], [], [], 5)[0])
        return json.loads(process.stdout.readline())

    def send(self, process, request_id, path=None):
        request = {'id': request_id, 'op': 'cancel'} if path is None else {
            'id': request_id, 'op': 'folder-size', 'path': path,
        }
        process.stdin.write((json.dumps(request) + '\n').encode())

    def test_protocol_order_error_and_eof(self):
        # Use unbuffered pipes so select also sees lines after the first reply.
        with subprocess.Popen([sys.executable, str(self.script)], stdin=subprocess.PIPE,
                              stdout=subprocess.PIPE, bufsize=0) as process:
            self.send(process, 8, str(self.root))
            self.send(process, 4, str(self.root / 'missing'))
            self.assertEqual(self.read_reply(process), {'id': 8, 'size': 5, 'files': 1})
            reply = self.read_reply(process)
            self.assertEqual(reply['id'], 4)
            self.assertTrue(reply['error'])
            process.stdin.close()
            self.assertEqual(process.wait(timeout=5), 0)

    def test_storage_protocol_streams_fixture_sizes_from_xdg_downloads(self):
        config = self.root / 'config'
        config.mkdir()
        (config / 'user-dirs.dirs').write_text('XDG_DOWNLOAD_DIR="$HOME/Incoming"\n')
        for path, size in (('Incoming', 127), ('.local/share/Trash/files', 211), ('.cache', 389)):
            directory = self.root / path
            directory.mkdir(parents=True)
            (directory / 'fixture').write_bytes(b'x' * size)
        env = dict(os.environ, HOME=str(self.root), XDG_CONFIG_HOME=str(config))
        with subprocess.Popen([sys.executable, str(self.script)], stdin=subprocess.PIPE,
                              stdout=subprocess.PIPE, bufsize=0, env=env) as process:
            request = {'id': 9, 'op': 'storage', 'mount': str(self.root), 'home': str(self.root)}
            process.stdin.write((json.dumps(request) + '\n').encode())
            free = self.read_reply(process)
            self.assertEqual(free['category'], 'free')
            self.assertTrue(free['home_drive'])
            for category, size in (('trash', 211), ('downloads', 127), ('caches', 389)):
                self.assertEqual(self.read_reply(process), {'id': 9, 'category': category, 'size': size})
            self.send(process, 9)
            process.stdin.close()
            self.assertEqual(process.wait(timeout=5), 0)

    def test_children_stream_top_50_and_other(self):
        for size in range(1, 54):
            (self.root / f'file-{size}').write_bytes(b'x' * size)
        folder = self.root / 'folder'
        folder.mkdir()
        (folder / 'content').write_bytes(b'x' * 80)
        os.link(folder / 'content', folder / 'hardlink')
        (folder / 'loop').symlink_to('..', target_is_directory=True)
        with subprocess.Popen([sys.executable, str(self.script)], stdin=subprocess.PIPE,
                              stdout=subprocess.PIPE, bufsize=0) as process:
            request = {'id': 9, 'op': 'children', 'path': str(self.root)}
            process.stdin.write((json.dumps(request) + '\n').encode())
            ranked = []
            partials = []
            for count in range(1, 56):
                reply = self.read_reply(process)
                self.assertEqual((reply['id'], reply['count']), (9, count))
                child = reply['child']
                ranked.insert(reply['rank'], child)
                del ranked[50:]
                partials.append(child)
                self.assertEqual(reply['total'], sum(item['size'] for item in partials))
            reply = self.read_reply(process)
            expected = [{'name': 'folder', 'size': 80, 'directory': True}]
            expected.extend({'name': f'file-{size}', 'size': size, 'directory': False}
                            for size in range(53, 5, -1))
            expected.append({'name': 'a\nö', 'size': 5, 'directory': False})
            self.assertEqual(reply, {'id': 9, 'children': expected, 'other': {'count': 5, 'size': 15}})
            self.assertEqual(ranked, expected)
            process.stdin.close()
            self.assertEqual(process.wait(timeout=5), 0)

    def test_children_cancel_after_first_partial(self):
        program = '''
import sys
sys.path.insert(0, sys.argv[1])
from files_computer import helper
from files_computer import storage_scan

def controlled_scan(directory, cancelled, **kwargs):
    print('walking', file=sys.stderr, flush=True)
    if cancelled.__self__.wait(5):
        raise helper.ScanCancelled
    raise ValueError('walk was not cancelled')

def controlled_children(path, cancelled, send):
    send({'child': {'name': 'first', 'size': 1, 'directory': False}})
    return children(path, cancelled, send)

storage_scan.scan_directory = controlled_scan
children = helper.storage_children
helper.storage_children = controlled_children
helper.run(sys.stdin.buffer, sys.stdout)
'''
        folder = self.root / 'folder'
        (folder / 'hold').mkdir(parents=True)
        with subprocess.Popen([sys.executable, '-B', '-c', program, str(self.script.parent.parent)],
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                              bufsize=0) as process:
            request = {'id': 9, 'op': 'children', 'path': str(folder)}
            process.stdin.write((json.dumps(request) + '\n').encode())
            self.assertEqual(self.read_reply(process)['child']['name'], 'first')
            self.assertTrue(select.select([process.stderr], [], [], 5)[0])
            self.assertEqual(process.stderr.readline(), b'walking\n')
            self.send(process, 9)
            self.send(process, 10, str(self.root))
            self.assertEqual(self.read_reply(process), {'id': 10, 'size': 5, 'files': 1})
            process.stdin.close()
            self.assertEqual(process.wait(timeout=5), 0)

    def test_protocol_cancel_drops_running_and_queued_requests(self):
        # Hold the first walk until the reader receives its cancel frame.
        program = '''
import sys
sys.path.insert(0, sys.argv[1])
from files_computer import helper
scan = helper.scan_folder

def controlled_scan(path, cancelled):
    if path == 'hold':
        print('walking', file=sys.stderr, flush=True)
        if cancelled.__self__.wait(5):
            raise helper.ScanCancelled
        raise ValueError('walk was not cancelled')
    return scan(path, cancelled)

helper.scan_folder = controlled_scan
helper.run(sys.stdin.buffer, sys.stdout)
'''
        with subprocess.Popen([sys.executable, '-B', '-c', program, str(self.script.parent.parent)], stdin=subprocess.PIPE,
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE, bufsize=0) as process:
            self.send(process, 1, 'hold')
            self.assertTrue(select.select([process.stderr], [], [], 5)[0])
            self.assertEqual(process.stderr.readline(), b'walking\n')
            self.send(process, 2, str(self.root))
            self.send(process, 2)
            self.send(process, 1)
            self.send(process, 3, str(self.root))
            self.assertEqual(self.read_reply(process), {'id': 3, 'size': 5, 'files': 1})
            process.stdin.close()
            self.assertEqual(process.wait(timeout=5), 0)

    def test_gio_client_retries_pending_and_gives_up_after_second_death(self):
        errors, replies = [], []
        client = helper_client.HelperClient(errors.append)
        self.addCleanup(client.close)
        spawn = Gio.Subprocess.new
        attempts = []

        def spawn_helper(argv, flags):
            attempts.append(argv)
            if len(attempts) == 1:
                argv = [sys.executable, '-c', 'pass']
            return spawn(argv, flags)

        with patch.object(Gio.Subprocess, 'new', side_effect=spawn_helper):
            self.assertIsNone(client._process)
            client.folder_size(str(self.root), replies.append)
            wait_for(lambda: len(replies) == 1)
            self.assertEqual(replies, [{'id': 1, 'size': 5, 'files': 1}])
            self.assertEqual(attempts, [[sys.executable, str(self.script)]] * 2)
            self.assertFalse(errors)
            self.assertTrue(client._idle)
            client._process.force_exit()
            wait_for(lambda: not client.available)
            self.assertEqual(len(errors), 1)
            self.assertFalse(client._idle)
            self.assertIsNone(client.folder_size(str(self.root), replies.append))

    def test_gio_client_keeps_storage_request_pending_until_done(self):
        client = helper_client.HelperClient(self.fail)
        self.addCleanup(client.close)
        replies = []
        spawn = Gio.Subprocess.new
        program = '''
import json
import sys

request = json.loads(sys.stdin.readline())
for reply in ({'category': 'free', 'size': 500}, {'category': 'other', 'size': 100}, {'done': True}):
    print(json.dumps({'id': request['id'], **reply}), flush=True)
sys.stdin.read()
'''

        def received(reply):
            replies.append((reply, request_id in client._pending))

        with patch.object(Gio.Subprocess, 'new', side_effect=lambda _argv, flags: spawn(
                [sys.executable, '-c', program], flags)):
            request_id = client.request('storage', received, mount=str(self.root), home=str(self.root))
            wait_for(lambda: len(replies) == 3)
        self.assertEqual(replies, [({'id': request_id, 'category': 'free', 'size': 500}, True),
                                   ({'id': request_id, 'category': 'other', 'size': 100}, True),
                                   ({'id': request_id, 'done': True}, False)])

    def test_gio_client_streams_fixture_app_sizes_until_done(self):
        client = helper_client.HelperClient(self.fail)
        self.addCleanup(client.close)
        replies = []

        def received(reply):
            replies.append((reply, request_id in client._pending))

        applications = [dict(id=app_id, desktop_path='') for app_id in (REMOVABLE_ID, UNKNOWN_ID)]
        with patch.dict(os.environ, ANDROMEDA_FILES_FAKE_APPS='1'):
            request_id = client.request('app-sizes', received, apps=applications)
            wait_for(lambda: len(replies) == 3)
        self.assertEqual(replies, [
            ({'id': request_id, 'app': {'id': REMOVABLE_ID, 'size': 1_400_000_000, 'source': 'flatpak'}}, True),
            ({'id': request_id, 'app': {'id': UNKNOWN_ID, 'size': None, 'source': None}}, True),
            ({'id': request_id, 'done': True}, False),
        ])

    def test_gio_client_can_cancel_children_from_a_partial(self):
        client = helper_client.HelperClient(self.fail)
        self.addCleanup(client.close)
        partials, sizes = [], []

        def received(reply):
            partials.append(reply)
            self.assertIn(request_id, client._pending)
            client.cancel(request_id)
            client.folder_size(str(self.root), sizes.append)

        request_id = client.request('children', received, path=str(self.root))
        wait_for(lambda: bool(sizes))
        self.assertEqual(len(partials), 1)
        self.assertEqual(partials[0]['child']['size'], 5)
        self.assertEqual(sizes[0]['size'], 5)

    def test_gio_client_does_not_replay_cleanup_after_a_helper_death(self):
        client = helper_client.HelperClient(self.fail)
        self.addCleanup(client.close)
        cleanup, sizes = [], []
        spawn = Gio.Subprocess.new

        def start(argv, flags):
            if client._last_death is None:
                argv = [sys.executable, '-c', 'import sys; sys.stdin.readline()']
            return spawn(argv, flags)

        with patch.object(Gio.Subprocess, 'new', side_effect=start):
            client.request('clear-thumbnails', cleanup.append)
            client.folder_size(str(self.root), sizes.append)
            wait_for(lambda: bool(cleanup and sizes))
        self.assertEqual(cleanup, [None])
        self.assertEqual(sizes[0]['size'], 5)

    def test_idle_timeout_retires_helper_without_using_a_restart(self):
        client = helper_client.HelperClient(self.fail)
        self.addCleanup(client.close)
        replies = []
        with patch.object(helper_client, 'IDLE_SECONDS', 1):
            client.folder_size(str(self.root), replies.append)
            self.assertFalse(client._idle)
            wait_for(lambda: client._process is None)
        self.assertEqual(replies[0]['size'], 5)
        self.assertTrue(client.available)
        self.assertIsNone(client._last_death)
        client.folder_size(str(self.root), replies.append)
        wait_for(lambda: len(replies) == 2)

    def test_suspending_helper_stops_pending_work_and_can_resume(self):
        client = helper_client.HelperClient(self.fail)
        self.addCleanup(client.close)
        cancelled = Mock()
        client.folder_size(str(self.root), cancelled)
        self.assertIsNotNone(client._process)
        client.set_active(False)
        self.assertFalse(client._idle)
        self.assertIsNone(client._process)
        self.assertFalse(client._pending)
        self.assertIsNone(client.folder_size(str(self.root), cancelled))
        client.set_active(True)
        replies = []
        client.folder_size(str(self.root), replies.append)
        wait_for(lambda: bool(replies))
        self.assertEqual(replies[0]['size'], 5)
        cancelled.assert_not_called()


class CacheTest(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.enterContext(patch.object(GLib, 'get_user_cache_dir', return_value=str(self.root)))
        self.path = self.root / 'andromeda/files/folder-sizes.json'

    def new_cache(self):
        cache = size_cache.SizeCache(lambda: None, self.fail)
        self.addCleanup(cache.close)
        return cache

    def test_loaded_values_stale_across_sessions_and_mtime_must_match(self):
        self.path.parent.mkdir(parents=True)
        self.path.write_text(json.dumps({'/some/folder': [90, 2, 50, 'previous']}))
        cache = self.new_cache()
        wait_for(lambda: not cache.loading)
        self.assertEqual(cache.get('/some/folder'), (90, 2, 50, 'previous'))
        self.assertFalse(cache.is_fresh('/some/folder', 50))
        cache.store('/some/folder', 120, 3, 60)
        self.assertTrue(cache.is_fresh('/some/folder', 60))
        self.assertFalse(cache.is_fresh('/some/folder', 61))
        self.assertFalse(cache.is_fresh('/absent', 60))
        cache.close()
        self.assertEqual(json.loads(self.path.read_text()), {'/some/folder': [120, 3, 60, cache.session]})

    def test_mount_drop_cap_and_coalesced_async_write(self):
        self.path.parent.mkdir(parents=True)
        self.path.write_text(json.dumps({'/mnt/drive/old': [1, 1, 1, 'old']}))
        with patch.object(size_cache, 'MAX_ENTRIES', 3), patch.object(size_cache, 'WRITE_DELAY_MS', 20):
            cache = self.new_cache()
            cache.drop('/mnt/drive')
            wait_for(lambda: not cache.loading)
            self.assertIsNone(cache.get('/mnt/drive/old'))
            self.path.unlink()
            self.path.parent.rmdir()
            cache.store('/oldest', 1, 1, 1)
            timer = cache._timer
            cache.store('/mnt/drive', 2, 1, 1)
            cache.store('/mnt/drive/inside', 3, 1, 1)
            cache.store('/mnt/drive-similar', 4, 1, 1)
            self.assertIsNone(cache.get('/oldest'))
            cache.drop('/mnt/drive')
            self.assertEqual(cache._timer, timer)
            wait_for(lambda: not cache._timer and not cache._writing)
        self.assertEqual(json.loads(self.path.read_text()), {'/mnt/drive-similar': [4, 1, 1, cache.session]})


class FileInfo(GObject.GObject):
    def __init__(self, uri, file_type=Gio.FileType.DIRECTORY):
        super().__init__()
        self.uri = uri
        self.file_type = file_type
        self.attributes = {}
        self.invalidations = 0

    def get_uri(self):
        return self.uri

    def get_file_type(self):
        return self.file_type

    def get_location(self):
        return Gio.File.new_for_uri(self.uri)

    def add_string_attribute(self, attribute, value):
        self.attributes[attribute] = value

    def invalidate_extension_info(self):
        self.invalidations += 1
        self.attributes.clear()


class ProviderTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.schema_dir = Path(cls.enterClassContext(TemporaryDirectory()))
        schema = 'org.gnome.shell.extensions.andromeda.gschema.xml'
        shutil.copyfile(ROOT / 'schemas' / schema, cls.schema_dir / schema)
        (cls.schema_dir / 'org.gnome.nautilus.gschema.xml').write_text('''
<schemalist>
  <schema id="org.gnome.nautilus.list-view" path="/org/gnome/nautilus/list-view/">
    <key name="default-visible-columns" type="as"><default>['name']</default></key>
  </schema>
</schemalist>
''')
        subprocess.run(['glib-compile-schemas', '--strict', str(cls.schema_dir)], check=True)

    def setUp(self):
        self.directory = Path(self.enterContext(TemporaryDirectory()))
        self.path = str(self.directory)
        self.file = FileInfo(self.directory.as_uri())
        self.settings = Settings(self.schema_dir)
        self.settings._settings.reset(sizes.ENABLED_KEY)
        self.settings._settings.reset(sizes.COLUMN_ADDED_KEY)
        self.source = Gio.SettingsSchemaSource.new_from_directory(str(self.schema_dir), None, False)
        schema = self.source.lookup('org.gnome.nautilus.list-view', False)
        self.list_settings = Gio.Settings.new_full(schema, None, None)
        self.list_settings.reset(sizes.VISIBLE_KEY)
        self.helper = Mock()
        self.helper.folder_size.return_value = 1
        self.monitor = Mock()

    def start_provider(self):
        with patch.object(GLib, 'get_user_cache_dir', return_value=self.path), \
                patch.object(Gio.SettingsSchemaSource, 'get_default', return_value=self.source), \
                patch.object(Gio.VolumeMonitor, 'get', return_value=self.monitor), \
                patch.object(sizes, 'Settings', side_effect=lambda: Settings(self.schema_dir)), \
                patch.object(sizes, 'shared_helper', return_value=self.helper):
            self.provider = sizes.AndromedaFolderSizes()
        self.addCleanup(self.provider._close)
        wait_for(lambda: not self.provider._cache.loading)

    def show_column(self, show=True):
        columns = ['name', sizes.COLUMN] if show else ['name']
        self.list_settings.set_strv(sizes.VISIBLE_KEY, columns)

    def assert_columns(self, columns, added):
        self.assertEqual(self.list_settings.get_strv(sizes.VISIBLE_KEY), columns)
        self.assertIs(self.settings.get(sizes.COLUMN_ADDED_KEY), added)

    def update(self, file=None):
        result = self.provider.update_file_info_full(None, None, None, file or self.file)
        self.assertIs(result, nautilus.OperationResult.COMPLETE)

    def test_startup_inserts_column_after_size(self):
        self.list_settings.set_strv(sizes.VISIBLE_KEY, ['name', 'type', 'size', 'date_modified'])
        self.start_provider()
        self.assert_columns(['name', 'type', 'size', sizes.COLUMN, 'date_modified'], True)

    def test_switch_appends_without_size_and_removes_on_disable(self):
        columns = ['name', 'date_modified', 'type']
        self.list_settings.set_strv(sizes.VISIBLE_KEY, columns)
        self.settings.set(sizes.ENABLED_KEY, False)
        self.start_provider()
        self.assert_columns(columns, False)
        self.settings.set(sizes.ENABLED_KEY, True)
        self.assert_columns([*columns, sizes.COLUMN], True)
        self.settings.set(sizes.ENABLED_KEY, False)
        self.assert_columns(columns, False)

    def test_existing_column_keeps_its_position_without_duplicates(self):
        columns = ['name', 'size', 'type', sizes.COLUMN, 'date_modified']
        self.list_settings.set_strv(sizes.VISIBLE_KEY, columns)
        self.start_provider()
        self.assert_columns(columns, True)

    def test_startup_disabled_with_marker_removes_only_folder_size(self):
        self.settings.set(sizes.ENABLED_KEY, False)
        self.settings.set(sizes.COLUMN_ADDED_KEY, True)
        self.list_settings.set_strv(sizes.VISIBLE_KEY, ['name', sizes.COLUMN, 'size', 'type'])
        self.start_provider()
        self.assert_columns(['name', 'size', 'type'], False)

    def test_startup_disabled_without_marker_keeps_manually_added_column(self):
        columns = ['name', 'size', sizes.COLUMN, 'type']
        self.settings.set(sizes.ENABLED_KEY, False)
        self.list_settings.set_strv(sizes.VISIBLE_KEY, columns)
        self.start_provider()
        self.assert_columns(columns, False)

    def test_manual_removal_survives_restart_until_next_enable(self):
        self.start_provider()
        self.show_column(False)
        self.assert_columns(['name'], True)
        self.provider._close()
        self.start_provider()
        self.assert_columns(['name'], True)
        self.settings.set(sizes.ENABLED_KEY, False)
        self.assert_columns(['name'], False)
        self.settings.set(sizes.ENABLED_KEY, True)
        self.assert_columns(['name', sizes.COLUMN], True)

    def test_column_and_immediate_complete_with_stale_and_fresh_cache(self):
        self.start_provider()
        column, = self.provider.get_columns()
        self.assertEqual((column.name, column.attribute, column.label, column.description),
                         (sizes.COLUMN, sizes.ATTRIBUTE, 'Folder size', "Total size of a folder's contents"))
        self.update()
        self.assertEqual(self.file.attributes, {})
        self.update()
        wait_for(lambda: self.helper.folder_size.called)
        self.helper.folder_size.assert_called_once()
        path, callback = self.helper.folder_size.call_args.args
        self.assertEqual(path, self.path)
        callback({'size': 45, 'files': 2})
        self.assertEqual(self.file.invalidations, 1)
        self.update()
        self.assertEqual(self.file.attributes[sizes.ATTRIBUTE], GLib.format_size(45))
        wait_for(lambda: not self.provider._requests)
        self.helper.folder_size.assert_called_once()
        mtime = self.directory.stat().st_mtime + 2
        os.utime(self.directory, (mtime, mtime))
        self.update()
        self.assertEqual(self.file.attributes[sizes.ATTRIBUTE], GLib.format_size(45))
        wait_for(lambda: self.helper.folder_size.call_count == 2)

    def test_both_settings_gate_queries_and_disable_cancels_pending_scan(self):
        self.start_provider()
        self.show_column(False)
        self.update()
        self.assertFalse(self.provider._requests)
        self.settings._settings.set_boolean(sizes.ENABLED_KEY, False)
        self.show_column()
        self.update()
        self.assertFalse(self.provider._requests)
        self.settings._settings.set_boolean(sizes.ENABLED_KEY, True)
        self.assertEqual(self.file.invalidations, 1)
        self.update()
        wait_for(lambda: self.helper.folder_size.called)
        self.show_column(False)
        self.helper.cancel.assert_called_once_with(1)
        callback = self.helper.folder_size.call_args.args[1]
        callback({'size': 45, 'files': 2})
        self.assertIsNone(self.provider._cache.get(self.path))
        self.update()
        self.assertFalse(self.provider._requests)

    def test_nonlocal_files_and_failures_complete(self):
        self.start_provider()
        for file in [FileInfo('sftp://example.org/share'), FileInfo('file://example.org/tmp'),
                     FileInfo(self.directory.as_uri(), Gio.FileType.REGULAR)]:
            self.update(file)
            self.assertFalse(file.attributes)
        broken = Mock()
        broken.get_file_type.side_effect = RuntimeError('row went away')
        diagnostic = io.StringIO()
        with redirect_stderr(diagnostic):
            self.update(broken)
            self.update(broken)
        self.assertEqual(diagnostic.getvalue().count('row went away'), 1)
        self.assertFalse(self.provider._requests)
        self.helper.folder_size.assert_not_called()

    def test_provider_does_not_keep_rows_alive(self):
        self.settings.set(sizes.ENABLED_KEY, False)
        self.start_provider()
        self.update()
        self.assertIn(self.path, self.provider._rows)
        del self.file
        self.assertNotIn(self.path, self.provider._rows)

    def test_cleanup_invalidates_paths_ancestors_and_visible_rows(self):
        self.start_provider()
        affected = ('/', self.path, self.path + '/cache', self.path + '/cache/thumbnails',
                    self.path + '/cache/thumbnails/normal')
        sibling = self.path + '/cache/thumbnail-backups'
        files = {}
        for path in (*affected, sibling):
            file = files[path] = FileInfo(Path(path).as_uri())
            self.provider._rows[path] = file.weak_ref(self.provider._forget_row, path)
            self.provider._cache.store(path, 100, 1, 0)
        request = sizes.FolderRequest(Gio.Cancellable(), 42)
        self.provider._requests[self.path] = request
        sizes.invalidate_folder_sizes((self.path + '/cache/thumbnails',))
        self.assertTrue(request.cancellable.is_cancelled())
        self.helper.cancel.assert_called_once_with(42)
        for path in affected:
            self.assertIsNone(self.provider._cache.get(path))
            self.assertEqual(files[path].invalidations, 1)
        self.assertIsNotNone(self.provider._cache.get(sibling))
        self.assertEqual(files[sibling].invalidations, 0)

    def test_mount_events_drop_cache_and_cancel_affected_work(self):
        self.start_provider()
        self.provider._cache.store(self.path, 200, 4, -1)
        self.update()
        wait_for(lambda: self.helper.folder_size.called)
        callback = self.helper.folder_size.call_args.args[1]
        mount = Mock()
        mount.get_root.return_value = Gio.File.new_for_path(self.path)
        events = dict(call.args for call in self.monitor.connect.call_args_list)
        events['mount-removed'](self.monitor, mount)
        self.assertIsNone(self.provider._cache.get(self.path))
        self.assertEqual(self.file.invalidations, 1)
        self.helper.cancel.assert_called_once_with(1)
        callback({'size': 123, 'files': 1})
        self.assertIsNone(self.provider._cache.get(self.path))
        self.assertIn('mount-added', events)


if __name__ == '__main__':
    unittest.main()
