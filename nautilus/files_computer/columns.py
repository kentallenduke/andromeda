"""Finder-style columns for guarded Files 51 slots."""
from bisect import bisect_left, bisect_right
from dataclasses import dataclass, replace
from itertools import zip_longest
import logging
from math import ceil, isfinite
from queue import Queue
import sys
from threading import Lock, Thread
from unicodedata import normalize

import gi

gi.require_version('Gdk', '4.0')
gi.require_version('Graphene', '1.0')
gi.require_version('Gsk', '4.0')
gi.require_version('Gtk', '4.0')
from gi.repository import Gdk, Gio, GLib, GObject, Graphene, Gsk, Gtk, Pango

from . import guard, selectors as ui
from .apps_location import is_apps_location
from .callbacks import Signals, guarded, log_once
from .column_actions import ColumnActions
from .column_operations import (
    _CLIPBOARD_MIME, FileOperations, file_list_provider, normalized_file_uri, parse_clipboard_payload,
)
from .directory_model import DirectoryModel
from .item_menu import place_item_menu
from .settings import COLUMNS_ACTIVE_KEY as ACTIVE_KEY, COLUMNS_ENABLED_KEY as ENABLED_KEY
from .settings import COLUMNS_AUTO_FIT_KEY as AUTO_FIT_KEY
from .settings import COLUMNS_PREVIEW_KEY as PREVIEW_KEY
from .settings import COLUMNS_PREVIEW_WIDTH_KEY as PREVIEW_WIDTH_KEY
from .settings import COLUMNS_WIDTH_KEY as WIDTH_KEY
from .settings import OPEN_FOLDERS_DOUBLE_CLICK_KEY

PAGE_NAME = 'andromeda-columns'
COLUMN_CLASS = 'andromeda-files-column'
PREVIEW_CLASS = 'andromeda-files-preview'
TEXT_CLASS = 'andromeda-files-preview-text'
PDF_PAGE_CLASS = 'andromeda-files-preview-pdf-page'
DEFAULT_WIDTH_CHARS = 24
_DEFAULT_PREVIEW_WIDTH_CHARS = 32
MIN_WIDTH_CHARS = 12
MAX_WIDTH_CHARS = 80
_MAX_AUTO_FIT_CHARS = 48
_HANDLE_WIDTH = 6
_CUT_ICON = 'cut-symbolic'
_CLIPBOARD_TIMEOUT_MS = 2000
_CREATE_FOLDER_TIMEOUT_SECONDS = 10
_SCROLL_SETTLE_MS = 150
NAVIGATION_DELAY_MS = 150
_HISTORY_LIMIT = 50
_TEXT_LIMIT = 64 * 1024
_PDF_LIMIT_MB = 200
_PDF_GAP = 12
_PDF_PADDING = 12
_PDF_BORDER = 1
_PDF_TEXTURE_LIMIT = 12
_PDF_RASTER_LIMIT = 8192
_PDF_RESIZE_SETTLE_MS = 150
_PRIORITY = GLib.PRIORITY_LOW
_BLOCKED_SCHEMES = {'computer', 'recent', 'starred', 'network', 'x-network-view', 'x-nautilus-search'}
_DIRECTORY_ATTRS = ('standard::name,standard::display-name,standard::type,standard::icon,'
                    'standard::is-hidden,standard::is-backup,standard::fast-content-type,access::can-read')
_SHORTCUT_MODIFIERS = (Gdk.ModifierType.CONTROL_MASK | Gdk.ModifierType.ALT_MASK
                       | Gdk.ModifierType.SUPER_MASK | Gdk.ModifierType.META_MASK | Gdk.ModifierType.HYPER_MASK)
_open_fallback_logged = False


def eligible(location, searching, *, apps_file=None):
    if location is None or searching or location.get_uri_scheme() in _BLOCKED_SCHEMES:
        return False
    return not (is_apps_location(location, apps_file)
                or (location.has_uri_scheme('trash') and location.get_parent() is None))


def _same_file(first, second):
    return first is not None and second is not None and first.equal(second)


def _slot_loading(slot):
    return slot.find_property(ui.ALLOW_STOP) is not None and slot.get_property(ui.ALLOW_STOP)


def _slot_idle(slot):
    return slot.find_property(ui.ALLOW_STOP) is not None and not slot.get_property(ui.ALLOW_STOP)


def location_chain(location):
    return (location,) if eligible(location, False) else ()


def reconcile_chain(current, location, *, own=False):
    """Return the number of reusable columns and the new path."""
    path = location_chain(location)
    if path:
        for end, directory in enumerate(current, 1):
            if location.equal(directory):
                return end, current[:end]
            if own and location.has_parent(directory):
                if end < len(current) and location.equal(current[end]):
                    return end + 1, current[:end + 1]
                return end, (*current[:end], location)
    return 0, path


def renamed_location(location, old, new):
    """Map a location through a same-parent rename, if affected."""
    if location is None or not _same_file(old.get_parent(), new.get_parent()) or old.equal(new):
        return None
    if location.equal(old):
        return new
    relative = old.get_relative_path(location)
    return new.resolve_relative_path(relative) if relative is not None else None


def renamed_chain(chain, old, new):
    mapped = tuple(renamed_location(directory, old, new) for directory in chain)
    if any(directory is not None for directory in mapped):
        return tuple(new_directory or directory for directory, new_directory in zip(chain, mapped))
    return None


def _location_rename(chain, previous, location):
    if not chain or not _same_file(previous, chain[-1]) or location is None:
        return None
    if any(location.equal(directory) for directory in chain):
        return None
    new = location
    for old in reversed(chain):
        if _same_file(renamed_location(previous, old, new), location):
            return old, new
        new = new.get_parent()
        if new is None:
            break
    return None


def _renamed_names(names, old_name, new_name):
    return tuple(new_name if name == old_name else name for name in names)


class _LocationCoupling:
    def __init__(self, open_location):
        self.open_location = open_location
        self.confirmed = self.sent = self.target = None
        self.target_snapshot = self.sent_snapshot = None
        self.source = 0

    def request(self, location, *, snapshot=None):
        self.cancel()
        if not _same_file(location, self.sent or self.confirmed):
            self.target = location
            self.target_snapshot = snapshot
            self.source = GLib.timeout_add(NAVIGATION_DELAY_MS, self._send)

    def cancel(self):
        if self.source:
            GLib.source_remove(self.source)
            self.source = 0
        self.target = self.target_snapshot = None

    def flush(self):
        if self.source:
            GLib.source_remove(self.source)
        self._send()

    def observe(self, location, *, renamed=False):
        """Return whether the slot acknowledged our open, preserving newer local intent."""
        own = _same_file(self.sent, location)
        self.confirmed = location
        if own or not renamed:
            self.sent = self.sent_snapshot = None
        if not own and not renamed:
            self.cancel()
        elif self.sent is None and self.target is not None and not self.source:
            # The debounce elapsed during an earlier open. Leave the slot's notify handler first.
            self.source = GLib.idle_add(self._send)
        return own

    @guarded
    def _send(self):
        self.source = 0
        if self.sent is None and self.target is not None:
            self.sent, self.target = self.target, None
            snapshot, self.target_snapshot = self.target_snapshot, None
            self.sent_snapshot = snapshot() if snapshot is not None else None
            if not self.open_location(self.sent):
                self.sent = self.sent_snapshot = None
        return GLib.SOURCE_REMOVE


def _poppler():
    try:
        gi.require_version('Poppler', '0.18')
        from gi.repository import Poppler
    except (ImportError, ValueError):
        return None
    return Poppler


def preview_content(count, file_type=None, content_type=None):
    if count == 0:
        return 'current-folder'
    if count > 1:
        return 'multiple'
    if file_type == Gio.FileType.DIRECTORY:
        return 'folder'
    if file_type == Gio.FileType.REGULAR and content_type:
        if Gio.content_type_is_a(content_type, 'application/pdf') and _poppler() is not None:
            return 'pdf'
        if Gio.content_type_is_a(content_type, 'text/plain'):
            return 'text'
    return 'file'


def _scroller(child):
    return Gtk.ScrolledWindow(child=child, hscrollbar_policy=Gtk.PolicyType.NEVER,
                              vscrollbar_policy=Gtk.PolicyType.AUTOMATIC, vexpand=True)


def _clamp_width(chars):
    return max(MIN_WIDTH_CHARS, min(MAX_WIDTH_CHARS, chars))


def _width_after_drag(chars, offset, char_width):
    return _clamp_width(round(chars + offset / char_width))


def _preview_drag_width(chars, offset, char_width):
    if offset < (MIN_WIDTH_CHARS / 2 - chars) * char_width:
        return None
    return _width_after_drag(chars, offset, char_width)


_DIVIDER_COMMANDS = (
    ('this', 'Right Size This Column'),
    ('individually', 'Right Size All Columns Individually'),
    ('equally', 'Right Size All Columns Equally'),
)


class _ColumnFrame(Gtk.Overlay):
    __gtype_name__ = 'AndromedaFilesColumnFrame'

    def __init__(self, content, slot, fit_names, *, preview=False):
        super().__init__()
        self.slot, self.fit_names = slot, fit_names
        self.preview = preview
        self.signals = Signals()
        self.drag_start = None
        self.drag_width = None
        self.drag_restore_idle = 0
        self.manual_width = False
        self.menu = None
        # Only this label contributes to the horizontal measurement. It follows GTK's font
        # automatically and keeps long names or preview contents from widening the column.
        self.measure_label = Gtk.Label(label='0', ellipsize=Pango.EllipsizeMode.MIDDLE, opacity=0,
                                       can_target=False, accessible_role=Gtk.AccessibleRole.PRESENTATION)
        self._width_chars = 0
        key, default = (PREVIEW_WIDTH_KEY, _DEFAULT_PREVIEW_WIDTH_CHARS) if preview else (WIDTH_KEY, DEFAULT_WIDTH_CHARS)
        self.width_chars = slot.settings.get(key, default)
        self.set_child(self.measure_label)
        side = Gtk.Align.START if preview else Gtk.Align.END
        self.handle = Gtk.Box(width_request=_HANDLE_WIDTH, halign=side, valign=Gtk.Align.FILL,
                              accessible_role=Gtk.AccessibleRole.SEPARATOR)
        self.handle.update_property([Gtk.AccessibleProperty.LABEL], ['Resize preview' if preview else 'Resize column'])
        self.handle.set_cursor_from_name('col-resize')
        self.handle.append(Gtk.Separator(orientation=Gtk.Orientation.VERTICAL, hexpand=True, halign=side))
        if preview:
            content.set_margin_start(_HANDLE_WIDTH)
        else:
            content.set_margin_end(_HANDLE_WIDTH)
        self.add_overlay(content)
        self.set_clip_overlay(content, True)
        self.add_overlay(self.handle)

        self.drag = Gtk.GestureDrag(button=Gdk.BUTTON_PRIMARY)
        self.signals.connect(self.drag, 'drag-begin', self._drag_begin)
        self.signals.connect(self.drag, 'drag-update', self._drag_update)
        self.signals.connect(self.drag, 'drag-end', self._drag_end)
        self.signals.connect(self.drag, 'cancel', self._drag_cancel)
        self.handle.add_controller(self.drag)
        self.click = Gtk.GestureClick(button=Gdk.BUTTON_PRIMARY)
        self.signals.connect(self.click, 'pressed', self._handle_pressed)
        self.handle.add_controller(self.click)
        self.controllers = [self.drag, self.click]
        if not preview:
            context = Gtk.GestureClick(button=Gdk.BUTTON_SECONDARY)
            touch = Gtk.GestureLongPress(touch_only=True)
            self.signals.connect(context, 'pressed', self._context_pressed)
            self.signals.connect(touch, 'pressed', self._open_menu)
            for controller in (context, touch):
                self.controllers.append(controller)
                self.handle.add_controller(controller)

    @property
    def width_chars(self):
        return self._width_chars

    @width_chars.setter
    def width_chars(self, chars):
        self._cancel_drag_restore()
        chars = _clamp_width(chars)
        if chars != self._width_chars:
            self._width_chars = chars
            minimum = MIN_WIDTH_CHARS if self.preview else chars
            self.measure_label.set_width_chars(minimum)
            self.measure_label.set_max_width_chars(minimum)
            if self.preview:
                self.queue_resize()

    def resize_column(self, chars):
        self.manual_width = True
        self.width_chars = chars

    def character_width(self):
        # GtkLabel uses the larger of the approximate character and digit widths.
        metrics = self.measure_label.get_pango_context().get_metrics(None, None)
        return max(metrics.get_approximate_char_width(), metrics.get_approximate_digit_width()) / Pango.SCALE

    def fit_width(self, maximum=MAX_WIDTH_CHARS):
        names, gutter = self.fit_names()
        layout = self.measure_label.create_pango_layout(None)
        layout.set_single_paragraph_mode(True)
        widest = 0
        for name in names:
            layout.set_text(name, -1)
            widest = max(widest, layout.get_size()[0])
        return min(maximum, _clamp_width(ceil((widest / Pango.SCALE + gutter) / self.character_width())))

    @staticmethod
    def _surface_x(gesture):
        # Handle-relative offsets change as the handle moves during the drag.
        event = gesture.get_current_event()
        if event is not None:
            valid, x, _y = event.get_position()
            if valid:
                return x
        return None

    @guarded
    def _drag_begin(self, gesture, _x, _y):
        if self.drag_restore_idle:
            self.width_chars = self.drag_restore_width
        self.drag_start = self._surface_x(gesture)
        self.drag_width = self.width_chars
        self.drag_all = not self.preview and bool(gesture.get_current_event_state() & Gdk.ModifierType.ALT_MASK)
        self.drag_all_width = self.drag_width
        if self.preview:
            # Start at the visible divider even when the window caps the chosen width.
            self.drag_preview_pixels = self.get_width()
            allocated = self.drag_preview_pixels / self.character_width()
            self.drag_preview_width = min(self.drag_width, allocated) if allocated > 0 else self.drag_width
        self.drag_changed = False

    @guarded
    def _drag_update(self, gesture, x, _y):
        if self.drag_width is None:
            return
        current = self._surface_x(gesture)
        if current is not None and self.drag_start is not None:
            x = current - self.drag_start
        if self.get_direction() == Gtk.TextDirection.RTL:
            x = -x
        if self.preview:
            if not x and not self.drag_changed:
                return
            self.drag_preview_narrowing = x > 0
            width = _preview_drag_width(self.drag_preview_width, -x, self.character_width())
            if width is None:
                self._drag_cancel(gesture, None)
                self.slot.settings.set(PREVIEW_KEY, False)
            elif width != self.width_chars:
                self.drag_changed = True
                self.width_chars = width
            return
        width = _width_after_drag(self.drag_width, x, self.character_width())
        current_width = self.drag_all_width if self.drag_all else self.width_chars
        if width != current_width or (not self.drag_changed and x):
            self.drag_changed = True
            if self.drag_all:
                self.drag_all_width = width
                self.slot.set_widths(width)
            else:
                self.resize_column(width)

    @guarded
    def _drag_end(self, _gesture, _x, _y):
        start, self.drag_width = self.drag_width, None
        if start is None or not self.drag_changed:
            return
        if self.preview:
            # The resize from the last drag update may still be queued.
            allocated = _dock_width(self.get_parent().get_width(), self.width_chars, self.character_width())
            if allocated == self.drag_preview_pixels:
                self.width_chars = start
                return
            if self.drag_preview_width < start and not self.drag_preview_narrowing:
                self.width_chars = max(start, self.width_chars)
            self.slot.settings.set(PREVIEW_WIDTH_KEY, self.width_chars)
        elif self.drag_all:
            self.slot.set_widths(self.drag_all_width, persist=True)

    @guarded
    def _drag_cancel(self, _gesture, _sequence):
        if self.preview and self.drag_width is not None:
            # Hiding the dock in allocate can cancel the gesture synchronously.
            self.drag_restore_width = self.drag_width
            self.drag_restore_idle = GLib.idle_add(self._restore_drag_width)
        self.drag_width = None

    @guarded
    def _restore_drag_width(self):
        self.drag_restore_idle = 0
        self.width_chars = self.drag_restore_width
        return GLib.SOURCE_REMOVE

    def _cancel_drag_restore(self):
        if self.drag_restore_idle:
            GLib.source_remove(self.drag_restore_idle)
            self.drag_restore_idle = 0

    @guarded
    def _handle_pressed(self, gesture, count, _x, _y):
        if count != 2:
            return
        if self.preview:
            self.width_chars = self.fit_width()
            self.slot.settings.set(PREVIEW_WIDTH_KEY, self.width_chars)
        elif gesture.get_current_event_state() & Gdk.ModifierType.ALT_MASK:
            self.slot.fit_columns()
        else:
            self.resize_column(self.fit_width())

    def _context_pressed(self, gesture, _count, x, y):
        self._open_menu(gesture, x, y)

    @guarded
    def _open_menu(self, gesture, x, y):
        if self.menu is None:
            model = Gio.Menu()
            group = Gio.SimpleActionGroup()
            for command, label in _DIVIDER_COMMANDS:
                model.append(label, f'right-size.{command}')
                action = Gio.SimpleAction.new(command, None)
                self.signals.connect(action, 'activate', self._right_size)
                group.add_action(action)
            self.menu = Gtk.PopoverMenu.new_from_model(model)
            self.menu.insert_action_group('right-size', group)
            place_item_menu(self.menu)
            self.menu.set_parent(self.handle)
        point = Gdk.Rectangle()
        point.x, point.y, point.width, point.height = round(x), round(y), 1, 1
        self.menu.set_pointing_to(point)
        gesture.set_state(Gtk.EventSequenceState.CLAIMED)
        self.menu.popup()

    @guarded
    def _right_size(self, action, _parameter):
        command = action.get_name()
        if command == 'this':
            self.resize_column(self.fit_width())
        else:
            self.slot.fit_columns(equally=command == 'equally')

    def stop(self):
        self._cancel_drag_restore()
        self.signals.clear()
        if self.menu is not None:
            self.menu.popdown()
            self.menu.unparent()
            self.menu = None
        for controller in self.controllers:
            self.handle.remove_controller(controller)


def _display_name(info):
    return info.get_display_name() or info.get_name() or ''


def _is_folder(info):
    return info.get_file_type() == Gio.FileType.DIRECTORY


def _include_file(info, show_hidden):
    return show_hidden or not (info.get_is_hidden() or info.get_is_backup())


def _file_sort_key(info):
    name = _display_name(info)
    return (not _is_folder(info), name.startswith(('.', '#')),
            GLib.utf8_collate_key_for_filename(name, -1))


def _compare_files(first, second, *_args):
    try:
        a, b = _file_sort_key(first), _file_sort_key(second)
        return (a > b) - (a < b)
    except Exception as error:
        log_once(error)
        return 0


def _can_read(info):
    attr = Gio.FILE_ATTRIBUTE_ACCESS_CAN_READ
    return not info.has_attribute(attr) or info.get_attribute_boolean(attr)


class _Column:
    is_folder = staticmethod(_is_folder)

    def __init__(self, directory, slot, *, readable=True):
        self.directory, self.slot = directory, slot
        self.signals = Signals()
        self.idle = 0
        self.path_name = self.pending_reveal = self.rename_names = None
        self.selected_names = self.user_names = frozenset()
        self.selecting = self.selection_dirty = False
        self.model_changes = 0
        self.created_name, self.created_timeout = None, 0
        self.show_hidden = slot.hidden.get_boolean('show-hidden')
        self.directory_list = self.list_view = self.selection = None
        self.rows = {}
        self.controllers = []
        self.rename_pending = None
        self.rename_tick = 0
        self.rename_frames = 0
        self.fit_tick = self.fit_idle = self.scroll_at = 0

        path = directory.get_parse_name()
        body = Gtk.Overlay(hexpand=True, margin_top=6)
        content = Gtk.Box()
        content.add_css_class('view')
        content.append(body)
        self.widget = _ColumnFrame(content, slot, self._fit_names)
        self.widget.add_css_class(COLUMN_CLASS)
        self.status = Gtk.Label(wrap=True, wrap_mode=Pango.WrapMode.WORD_CHAR,
                                justify=Gtk.Justification.CENTER, margin_start=10, margin_end=10)
        self.status.add_css_class('dim-label')
        self.status.set_tooltip_text(path)
        self.spinner = Gtk.Spinner()
        self.notice = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=8, valign=Gtk.Align.CENTER)
        self.notice.append(self.spinner)
        self.notice.append(self.status)
        body.add_overlay(self.notice)
        body.set_clip_overlay(self.notice, True)
        if not readable:
            self._status('Unable to read this folder.')
            return

        self.directory_list = DirectoryModel(directory, _DIRECTORY_ATTRS, _PRIORITY,
                                             self._loading_changed, self._renamed)
        self.filter = Gtk.CustomFilter.new(self._include)
        self.filtered = Gtk.FilterListModel(model=self.directory_list.store, filter=self.filter, incremental=True)
        self.sorted = Gtk.SortListModel(model=self.filtered, sorter=Gtk.CustomSorter.new(_compare_files),
                                        incremental=True)
        self.selection = self._track_selection(self.sorted)
        factory = Gtk.SignalListItemFactory()
        self.signals.connect(factory, 'setup', self._setup_row)
        self.signals.connect(factory, 'bind', self._bind_row)
        self.signals.connect(factory, 'unbind', self._unbind_row)
        self.signals.connect(factory, 'teardown', self._teardown_row)
        self.list_view = Gtk.ListView(model=self.selection, factory=factory)
        self.list_view.add_css_class('navigation-sidebar')
        self.list_view.update_property([Gtk.AccessibleProperty.LABEL], [path])
        self.scroll = _scroller(self.list_view)
        body.set_child(self.scroll)
        self.controllers = self._pointer_controllers(body)

        focus = Gtk.EventControllerFocus()
        self.signals.connect(focus, 'enter', self._focused)
        self.list_view.add_controller(focus)
        self.focus_controller = focus
        self.signals.connect(self.list_view, 'activate', self._activate)
        self.signals.connect(self.list_view, 'map', self._mapped)
        self.signals.connect(self.selection, 'items-changed', self._loading_changed)
        self.signals.connect(self.scroll.get_vadjustment(), 'value-changed', self._scrolled)
        for model in (self.filtered, self.sorted):
            self.signals.connect(model, 'notify::pending', self._loading_changed)
        self.directory_list.start()
        self._loading_changed()

    @guarded
    def _include(self, info, *_args):
        return _include_file(info, self.show_hidden)

    def set_hidden(self, hidden):
        if self.directory_list is not None and hidden != self.show_hidden:
            self.show_hidden = hidden
            self.filter.changed(Gtk.FilterChange.DIFFERENT)

    def _fit_names(self):
        if self.directory_list is None or self.directory_list.loading:
            return (), 0
        # The row allocations also account for icons, padding, and any visible scrollbar.
        bound = [(item.get_item(), item.get_child().get_first_child().get_next_sibling())
                 for item in self.rows if item.get_item() is not None]
        labels = (label for _info, label in bound)
        gutter = max((self.widget.get_width() - label.get_width() for label in labels if label.get_width() > 0),
                     default=_HANDLE_WIDTH)
        return (_display_name(info) for info, _label in bound), gutter

    def _status(self, text, loading=False):
        self.notice.set_visible(bool(text))
        self.spinner.set_visible(loading)
        self.spinner.set_spinning(loading)
        self.status.set_label(text)

    @guarded
    def _loading_changed(self, *_args):
        error = self.directory_list.error
        loading = self.directory_list.loading
        size = self.selection.get_n_items()
        empty = not size and not (self.filtered.get_pending() or self.sorted.get_pending())
        self._status('Unable to read this folder.' if error else 'Loading…' if loading
                     else 'This folder is empty.' if empty else '', loading)
        self.scroll.set_visible(not (loading or error) or size > 0)
        self._queue_selection()
        self._queue_fit()
        self.slot.column_loading_changed(self)

    def _track_selection(self, model):
        # Bracket the model's propagation through MultiSelection and the list view.
        self.signals.connect(model, 'items-changed', self._model_changing)
        selection = Gtk.MultiSelection(model=model)
        self.signals.connect(selection, 'selection-changed', self._user_selection_changed)
        self.signals.connect(model, 'items-changed', self._model_changed, after=True)
        return selection

    def _model_changing(self, *_args):
        self.model_changes += 1

    def _model_changed(self, *_args):
        self.model_changes -= 1

    @guarded
    def _mapped(self, _view):
        self.slot.column_mapped(self)
        self._queue_reveal()
        self._queue_fit()

    def _scrolled(self, _adjustment):
        self.scroll_at = GLib.get_monotonic_time()

    def _fit_ready(self):
        return (self.slot.auto_fit and not self.widget.manual_width and self.list_view is not None
                and self.list_view.get_mapped() and not (self.directory_list.loading or self.directory_list.error)
                and not (self.filtered.get_pending() or self.sorted.get_pending()))

    def _queue_fit(self):
        if not (self.fit_tick or self.fit_idle) and self._fit_ready():
            self.fit_tick = self.list_view.add_tick_callback(self._fit_on_tick)

    @guarded
    def _fit_on_tick(self, _view, _clock):
        self.fit_tick = 0
        # GTK binds and allocates the visible rows during layout, after the tick.
        self.fit_idle = GLib.idle_add(self._apply_fit)
        return GLib.SOURCE_REMOVE

    @guarded
    def _apply_fit(self):
        self.fit_idle = 0
        if self._fit_ready():
            elapsed = (GLib.get_monotonic_time() - max(self.scroll_at, self.slot.scroll_at)) / 1000
            if elapsed < _SCROLL_SETTLE_MS:
                self.fit_idle = GLib.timeout_add(ceil(_SCROLL_SETTLE_MS - elapsed), self._fit_after_scroll)
            else:
                self.widget.width_chars = self.widget.fit_width(_MAX_AUTO_FIT_CHARS)
        return GLib.SOURCE_REMOVE

    @guarded
    def _fit_after_scroll(self):
        self.fit_idle = 0
        self._queue_fit()
        return GLib.SOURCE_REMOVE

    def _cancel_fit(self):
        if self.fit_tick:
            self.list_view.remove_tick_callback(self.fit_tick)
            self.fit_tick = 0
        if self.fit_idle:
            GLib.source_remove(self.fit_idle)
            self.fit_idle = 0

    @guarded
    def _setup_row(self, _factory, item):
        row = Gtk.Box(spacing=6)
        row.append(Gtk.Image())
        row.append(Gtk.Label(ellipsize=Pango.EllipsizeMode.MIDDLE, hexpand=True, xalign=0))
        row.append(Gtk.Image())
        item.set_child(row)
        self.rows[item] = self._pointer_controllers(row, item)

    @guarded
    def _bind_row(self, _factory, item):
        row, info = item.get_child(), item.get_item()
        folder = _is_folder(info)
        name = _display_name(info)
        image = row.get_first_child()
        cut_uris = self.slot.cut_uris
        cut = bool(cut_uris) and self._row_uri(info) in cut_uris
        self._set_row_icon(image, info, cut)
        label = image.get_next_sibling()
        label.set_label(name)
        label.set_tooltip_text(name)
        arrow = row.get_last_child()
        arrow.set_from_icon_name('go-next-symbolic')
        arrow.set_visible(folder)
        _widget, drop, _signals = self.rows[item][-1]
        drop.set_actions(Gdk.DragAction.COPY if folder else Gdk.DragAction(0))

    def _set_row_icon(self, image, info, cut):
        if cut:
            image.set_from_icon_name(_CUT_ICON)
            image.update_property([Gtk.AccessibleProperty.LABEL], ['Cut'])
        else:
            icon = info.get_icon() if info.has_attribute(Gio.FILE_ATTRIBUTE_STANDARD_ICON) else None
            if icon is None:
                icon = Gio.ThemedIcon.new('folder' if _is_folder(info) else 'text-x-generic')
            image.set_from_gicon(icon)
            image.reset_property(Gtk.AccessibleProperty.LABEL)

    def _row_uri(self, info):
        return normalized_file_uri(self.directory.get_child(info.get_name()).get_uri())

    def refresh_cut_icons(self, changed_uris):
        for item in self.rows:
            if (info := item.get_item()) is not None:
                uri = self._row_uri(info)
                if uri in changed_uris:
                    self._set_row_icon(item.get_child().get_first_child(), info, uri in self.slot.cut_uris)

    @guarded
    def _unbind_row(self, _factory, item):
        actions = self.slot.actions
        if actions is not None and actions.popup is not None and actions.popup.get_parent() == item.get_child():
            actions.close_popup()

    @guarded
    def _teardown_row(self, _factory, item):
        self._remove_controllers(self.rows.pop(item, ()))

    def _pointer_controllers(self, widget, item=None):
        signals = Signals()
        click = Gtk.GestureClick(button=Gdk.BUTTON_SECONDARY)
        signals.connect(click, 'pressed', self._context_pressed, item)
        widget.add_controller(click)
        controllers = [(widget, click, signals)]
        if item is not None:
            drag = Gtk.DragSource(actions=Gdk.DragAction.COPY | Gdk.DragAction.MOVE)
            signals.connect(drag, 'prepare', self._drag_prepare, item)
            widget.add_controller(drag)
            controllers.append((widget, drag, signals))
        # The D-Bus service performs the move. COPY on the wire keeps external drag
        # sources from also removing their files when GTK finishes the drop.
        drop = Gtk.DropTarget.new(Gdk.FileList, Gdk.DragAction.COPY if item is None else Gdk.DragAction(0))
        signals.connect(drop, 'drop', self._dropped, item)
        widget.add_controller(drop)
        controllers.append((widget, drop, signals))
        return controllers

    @staticmethod
    def _remove_controllers(controllers):
        for widget, controller, signals in controllers:
            signals.clear()
            if isinstance(controller, Gtk.DragSource) and controller.get_drag() is not None:
                controller.drag_cancel()
            widget.remove_controller(controller)

    @guarded
    def _context_pressed(self, gesture, _presses, x, y, item):
        if not self.slot.selected:
            return
        self.slot.column_focused(self)
        self.list_view.grab_focus()
        if item is None:
            self.selection.unselect_all()
        elif item.get_item() is not None and not self.selection.is_selected(item.get_position()):
            self.select(item.get_position(), focus=True)
        # An ancestor column's menu acts on that column while the deeper folders stay open.
        navigate = self is self.slot.columns[-1]
        self.flush_selection(navigate=navigate)
        if item is None:
            self.slot.selection_changed(self, (), model_only=not navigate)
        if self in self.slot.columns:
            gesture.set_state(Gtk.EventSequenceState.CLAIMED)
            self.slot.actions.menu(self, gesture.get_widget(), x, y)

    @guarded
    def _drag_prepare(self, _drag, _x, _y, item):
        info = item.get_item()
        if info is None:
            return None
        selected = self.selected() if self.selection.is_selected(item.get_position()) else (info,)
        return file_list_provider(self.directory.get_child(info.get_name()) for info in selected)

    @guarded
    def _dropped(self, _drop, value, _x, _y, item):
        if not self.slot.selected or self not in self.slot.columns:
            return False
        destination = self.directory
        if item is not None:
            info = item.get_item()
            if info is None or not _is_folder(info):
                return False
            destination = destination.get_child(info.get_name())
        return self.slot.file_operations().drop(value.get_files(), destination)

    def operation_selection(self):
        infos = self.selected()
        files = tuple(self.directory.get_child(info.get_name()) for info in infos)
        folder = len(infos) == 1 and _is_folder(infos[0])
        if folder and self.slot.settings.get(OPEN_FOLDERS_DOUBLE_CLICK_KEY, False):
            # Current-directory actions only apply once the folder is the navigation target.
            navigation = self.slot.navigation
            folder = _same_file(files[0], navigation.target or navigation.sent or navigation.confirmed)
        return infos, files, folder

    def flush_selection(self, *, navigate=True):
        if self.idle:
            GLib.source_remove(self.idle)
            self._selection_changed(navigate=navigate)

    def select_created_folder(self, name):
        if self not in self.slot.columns:
            return
        self._clear_created_folder()
        self.created_name = name
        self.created_timeout = GLib.timeout_add_seconds(_CREATE_FOLDER_TIMEOUT_SECONDS, self._created_folder_expired)
        self._queue_selection()

    def _clear_created_folder(self):
        if self.created_timeout:
            GLib.source_remove(self.created_timeout)
            self.created_timeout = 0
        self.created_name = None

    def _created_folder_expired(self):
        self.created_timeout = 0
        self._clear_created_folder()
        return GLib.SOURCE_REMOVE

    def _apply_created_folder(self):
        name = self.created_name
        if name is None or name not in self.directory_list.infos:
            return
        for position, info in enumerate(self.selection):
            if info.get_name() == name and _is_folder(info):
                self._clear_created_folder()
                self.path_name = None
                self.selecting = True
                try:
                    self.select(position)
                    self.selected_names = frozenset({name})
                finally:
                    self.selecting = False
                self.slot.selection_changed(self, (info,), model_only=True)
                break

    def rename_row(self, file, info):
        for item in self.rows:
            if item.get_item() == info and item.get_child().get_mapped():
                self.slot.actions.rename(self, item.get_child(), file, info)
                return
        self.rename_pending = (file, info)
        self.rename_frames = 3
        position = self.selection.get_selection().get_minimum()
        self.list_view.scroll_to(position, Gtk.ListScrollFlags.NONE, None)
        if not self.rename_tick:
            self.rename_tick = self.list_view.add_tick_callback(self._rename_scrolled)

    @guarded
    def _rename_scrolled(self, _view, _clock):
        tick, self.rename_tick = self.rename_tick, 0
        pending, self.rename_pending = self.rename_pending, None
        file, info = pending
        if self is self.slot.active and self.slot.selected and self.selected() == (info,):
            for item in self.rows:
                if item.get_item() == info and item.get_child().get_mapped():
                    self.slot.actions.rename(self, item.get_child(), file, info)
                    return GLib.SOURCE_REMOVE
            self.rename_frames -= 1
            if self.rename_frames:
                self.rename_pending = pending
                self.rename_tick = tick
                return GLib.SOURCE_CONTINUE
        return GLib.SOURCE_REMOVE

    def selected(self):
        selected = self.selection.get_selection()
        return tuple(self.selection.get_item(selected.get_nth(i)) for i in range(selected.get_size()))

    def select(self, position, *, focus=False):
        self.selection.select_item(position, True)
        flags = Gtk.ListScrollFlags.FOCUS if focus else Gtk.ListScrollFlags.NONE
        self.list_view.scroll_to(position, flags, None)

    def set_path(self, child):
        self.path_name = child.get_basename() if child is not None else None
        self._select_path()

    @guarded
    def _renamed(self, old_name, new_name):
        old, new = self.directory.get_child(old_name), self.directory.get_child(new_name)
        self.slot.child_renamed(old, new)
        if self.pending_reveal is not None:
            names, previous, keep_chain = self.pending_reveal
            if old_name in names:
                previous = renamed_location(previous, old, new) or previous
                self.pending_reveal = frozenset(_renamed_names(names, old_name, new_name)), previous, keep_chain
                self._queue_selection()
        if self.path_name in (old_name, new_name):
            self.path_name = new_name
            self._select_path()
        elif self.rename_names is not None or self.pending_reveal is None:
            names = self.rename_names or frozenset(info.get_name() for info in self.selected())
            if old_name in names:
                self.rename_names = frozenset(_renamed_names(names, old_name, new_name))
                self._queue_selection()

    def _select_path(self):
        self.selecting = True
        try:
            position = None
            if self.path_name is not None:
                position = next((i for i, info in enumerate(self.selection)
                                 if info.get_name() == self.path_name), None)
            if position is None:
                self.selection.unselect_all()
            else:
                self.select(position)
            self.selected_names = frozenset(info.get_name() for info in self.selected())
        finally:
            self.selecting = False

    def reveal(self, location, names, previous, *, keep_chain=False, renamed=False):
        if not self.selection_dirty and _same_file(self.directory, location):
            if renamed:
                self.rename_names = frozenset(names)
            elif self.rename_names is None:
                self.pending_reveal = frozenset(names), previous, keep_chain
            else:
                return
            self._apply_reveal()

    def _apply_reveal(self):
        if (not self.slot.selected or self.slot.needs_location or not self.slot.page.get_mapped()
                or self.directory_list.loading or self.filtered.get_pending() or self.sorted.get_pending()):
            return
        renamed = self.rename_names is not None
        if renamed:
            names, previous, keep_chain = self.rename_names, None, True
        else:
            names, previous, keep_chain = self.pending_reveal
        if any(renamed or self.directory_list.queries[name][1]
               for name in names.intersection(self.directory_list.queries)):
            # Wait for the replacement even if an overwritten row is still visible.
            return
        matches = Gtk.Bitset.new_empty()
        found = set()
        for position, info in enumerate(self.selection):
            name = info.get_name()
            if name in names:
                matches.add(position)
                found.add(name)
                if found == names:
                    break
        self.rename_names = self.pending_reveal = None
        if (not keep_chain and len(found) == 1 and _is_folder(self.selection.get_item(matches.get_minimum()))
                and not self.slot.settings.get(OPEN_FOLDERS_DOUBLE_CLICK_KEY, False)):
            # A view switch or Back/Up must not turn a stock highlight into an open.
            child = self.directory.get_child(next(iter(found)))
            if previous is None or previous.equal(child) or previous.has_prefix(child):
                if previous is not None or self.selection.get_selection().is_empty():
                    return
                matches.remove_all()
                found.clear()
        self.selecting = True
        try:
            self.selection.set_selection(matches, Gtk.Bitset.new_range(0, self.selection.get_n_items()))
            self.selected_names = frozenset(found)
        finally:
            self.selecting = False
        if found:
            focused = self.list_view.get_state_flags() & Gtk.StateFlags.FOCUS_WITHIN
            flags = Gtk.ListScrollFlags.FOCUS if focused else Gtk.ListScrollFlags.NONE
            self.list_view.scroll_to(matches.get_minimum(), flags, None)
        if renamed:
            self.slot.selection_revealed(self, keep_chain=True, renamed=True)
        else:
            self.slot.selection_revealed(self, keep_chain=keep_chain)

    @guarded
    def _queue_reveal(self, *_args):
        if self.pending_reveal is not None or self.rename_names is not None:
            self._queue_selection()

    @guarded
    def _user_selection_changed(self, *_args):
        if not self.selecting and not self.model_changes:
            self.selection_dirty = True
            self.user_names = frozenset(info.get_name() for info in self.selected())
            self.rename_names = None
            self._clear_created_folder()
            self.slot._cancel_selection_reveal()
            self._queue_selection()

    @guarded
    def _queue_selection(self, *_args):
        if not self.selecting and not self.idle:
            self.idle = GLib.idle_add(self._selection_changed)

    @guarded
    def _selection_changed(self, *, navigate=True):
        self.idle = 0
        changed = self.selection_dirty
        selected = self.selected()
        names = frozenset(info.get_name() for info in selected)
        expected = self.user_names if changed else self.selected_names
        if names != expected and expected and self.rename_names is None and self.pending_reveal is None:
            if self.filtered.get_pending() or self.sorted.get_pending():
                # Incremental sorting can split a replacement across multiple signals.
                return GLib.SOURCE_REMOVE
            matches = Gtk.Bitset.new_empty()
            for position, info in enumerate(self.selection):
                if info.get_name() in expected:
                    matches.add(position)
                    if matches.get_size() == len(expected):
                        break
            self.selecting = True
            try:
                self.selection.set_selection(matches, Gtk.Bitset.new_range(0, self.selection.get_n_items()))
            finally:
                self.selecting = False
            selected = self.selected()
            names = frozenset(info.get_name() for info in selected)
            changed = changed and names == expected
        self.selection_dirty = False
        if self.path_name is not None and not names and not changed:
            # The path row may still be loading or may have been filtered out.
            self._select_path()
        elif names != self.selected_names and self.rename_names is None:
            self.path_name = None
            self.selected_names = names
            self.slot.selection_changed(self, selected, model_only=not (changed and navigate))
        if not self.scroll.get_visible() and self.selection.get_n_items():
            self.scroll.set_visible(True)
        if self.pending_reveal is not None or self.rename_names is not None:
            self._apply_reveal()
        self._apply_created_folder()
        return GLib.SOURCE_REMOVE

    @guarded
    def _focused(self, _controller):
        self.slot.column_focused(self)

    @guarded
    def _activate(self, _view, position):
        info = self.selection.get_item(position)
        if info is not None:
            self.slot.activate(self, info)

    def stop(self):
        if self.slot.actions is not None:
            self.slot.actions.column_stopped(self)
        if self.rename_tick:
            self.list_view.remove_tick_callback(self.rename_tick)
            self.rename_tick = 0
        self.rename_pending = None
        self._clear_created_folder()
        self._remove_controllers(self.controllers)
        self.controllers.clear()
        for controllers in self.rows.values():
            self._remove_controllers(controllers)
        self.rows.clear()
        self.signals.clear()
        self.widget.stop()
        self._cancel_fit()
        if self.idle:
            GLib.source_remove(self.idle)
            self.idle = 0
        if self.directory_list is not None:
            self.list_view.remove_controller(self.focus_controller)
            self.directory_list.stop()
            self.list_view.set_model(None)
            self.filter.set_filter_func(None)


def _close(resource):
    resource.close_async(_PRIORITY, None, None)


def _item_count(count):
    return f'{count:,} item' + ('s' if count != 1 else '')


_THUMBNAILS = (Gio.FILE_ATTRIBUTE_THUMBNAIL_PATH_XXLARGE, Gio.FILE_ATTRIBUTE_THUMBNAIL_PATH_XLARGE,
               Gio.FILE_ATTRIBUTE_THUMBNAIL_PATH_LARGE)
_FOLDER_UNAVAILABLE = 'Folder information is unavailable.'
_PREVIEW_ATTRS = ('standard::name,standard::display-name,standard::type,standard::size,standard::content-type,'
                  'standard::icon,time::created,time::modified,' + ','.join(_THUMBNAILS))
_PREVIEW_STYLE = '''
.andromeda-files-preview-page {
    background-color: white;
    border-radius: 4px;
    box-shadow: 0 1px 3px alpha(black, 0.25);
}
.andromeda-files-preview-text {
    color: #202124;
    font-family: monospace;
    font-size: 0.7em;
}
.andromeda-files-preview-pdf-page {
    background-color: white;
    border: 1px solid alpha(currentColor, 0.15);
    border-radius: 4px;
}
.andromeda-files-preview-thumbnail {
    border-radius: 6px;
    box-shadow: 0 1px 3px alpha(black, 0.25);
}
.andromeda-files-preview-row {
    padding: 6px 0;
}
.andromeda-files-preview-details.flat {
    padding-left: 0;
    padding-right: 0;
    min-height: 32px;
}
'''


def _preview_date(value, clock_format, now=None):
    date = value.to_local()
    now = GLib.DateTime.new_now_local() if now is None else now.to_local()
    day = date.get_year(), date.get_day_of_year()
    yesterday = now.add_days(-1)
    time = date.format('%-I:%M %p' if clock_format == '12h' else '%H:%M')
    if day == (now.get_year(), now.get_day_of_year()):
        return f'Today, {time}'
    if day == (yesterday.get_year(), yesterday.get_day_of_year()):
        return f'Yesterday, {time}'
    return f'{date.format("%b %-d, %Y")} at {time}'


def _preview_caption(kind, detail=None):
    return kind if detail is None else f'{kind} – {detail}'


def _preview_size(size):
    return GLib.format_size(size).replace('\N{NO-BREAK SPACE}', ' ')


def _selection_caption(count, size, incomplete=False):
    detail = _preview_size(size)
    return _preview_caption(_item_count(count), f'At least {detail}' if incomplete else detail)


def _thumbnail_allowed(mode, limit_mb, native, size):
    return (mode != 'never' and (mode != 'local-only' or native)
            and size is not None and size <= limit_mb * 1_000_000)


def _pdf_allowed(mode, native, size):
    return _thumbnail_allowed('local-only' if mode == 'local-only' else 'always', _PDF_LIMIT_MB, native, size)


def _pdf_page_window(starts, ends, value, page_size):
    first = max(0, bisect_right(ends, value) - 1)
    stop = min(len(starts), bisect_left(starts, value + page_size) + 1)
    if stop - first > _PDF_TEXTURE_LIMIT:
        middle = bisect_right(ends, value + page_size / 2)
        first = max(first, min(middle - _PDF_TEXTURE_LIMIT // 2, stop - _PDF_TEXTURE_LIMIT))
        stop = first + _PDF_TEXTURE_LIMIT
    return range(first, stop)


def _preview_settings(schema_id, *keys):
    source = Gio.SettingsSchemaSource.get_default()
    schema = source.lookup(schema_id, True) if source is not None else None
    return Gio.Settings.new_full(schema, None, None) if schema and all(schema.has_key(key) for key in keys) else None


class _HeroLayout(Gtk.LayoutManager):
    __gtype_name__ = 'AndromedaFilesPreviewHeroLayout'

    def __init__(self, width, height, *, stretch=False, scale_child=False):
        super().__init__()
        self.width, self.height = width, height
        self.stretch, self.scale_child = stretch, scale_child

    def _size(self, available_width, available_height):
        # Fit the aspect ratio inside the available square, including portrait pages and thumbnails.
        width = min(available_width, max(1, round(available_height * self.width / self.height)))
        if not self.stretch:
            width = min(width, self.width)
        height = min(available_height, max(1, round(width * self.height / self.width)))
        return width, height

    def do_get_request_mode(self, _widget):
        return Gtk.SizeRequestMode.HEIGHT_FOR_WIDTH

    def do_measure(self, widget, orientation, for_size):
        if widget.get_first_child() is None:
            return 0, 0, -1, -1
        if orientation == Gtk.Orientation.HORIZONTAL:
            return 0, self.width, -1, -1
        width = for_size if for_size >= 0 else self.width
        _, height = self._size(width, width)
        return height, height, -1, -1

    def do_allocate(self, widget, width, height, _baseline):
        child_width, child_height = self._size(width, min(width, height))
        child = widget.get_first_child()
        if child is None or child_width <= 0 or child_height <= 0:
            return
        offset = Graphene.Point().init((width - child_width) // 2, (height - child_height) // 2)
        transform = Gsk.Transform.new().translate(offset)
        if self.scale_child and child_width < self.width:
            scale = child_width / self.width
            transform = (transform or Gsk.Transform.new()).scale(scale, scale)
            child_width, child_height = self.width, self.height
        child.allocate(child_width, child_height, -1, transform)


def _dock_width(width, chars, char_width):
    cap = width - ceil(DEFAULT_WIDTH_CHARS * char_width)
    return min(ceil(chars * char_width), cap) if cap >= ceil(MIN_WIDTH_CHARS * char_width) else 0


class _DockLayout(Gtk.LayoutManager):
    __gtype_name__ = 'AndromedaFilesColumnsDockLayout'

    def __init__(self, width_changed):
        super().__init__()
        self.width_changed = width_changed
        self.dock_width = 0
        self.width_idle = 0
        self.visibility_changed = self.focus_lost = False

    def do_measure(self, widget, orientation, for_size):
        scroller, dock = widget.get_first_child(), widget.get_last_child()
        minimum, natural, min_baseline, nat_baseline = scroller.measure(orientation, for_size)
        if orientation == Gtk.Orientation.HORIZONTAL and dock.get_visible():
            natural += ceil(dock.width_chars * dock.character_width())
        return minimum, natural, min_baseline, nat_baseline

    def do_allocate(self, widget, width, height, baseline):
        scroller, dock = widget.get_first_child(), widget.get_last_child()
        previous = self.dock_width
        dock_width = _dock_width(width, dock.width_chars, dock.character_width()) if dock.get_visible() else 0
        self.dock_width = dock_width
        if bool(previous) != bool(dock_width):
            self.visibility_changed = True
            if not dock_width:
                root = widget.get_root()
                focus = root.get_focus() if root is not None else None
                self.focus_lost |= focus is not None and (focus == dock or focus.is_ancestor(dock))
        scroller_width = width - dock_width
        rtl = widget.get_direction() == Gtk.TextDirection.RTL
        dock.set_child_visible(dock_width > 0)
        for child, size, x in ((scroller, scroller_width, dock_width if rtl else 0),
                               (dock, dock_width, 0 if rtl else scroller_width)):
            if size > 0:
                transform = Gsk.Transform.new().translate(Graphene.Point().init(x, 0)) if x else None
                child.allocate(size, height, baseline, transform)
        if dock_width != previous and not self.width_idle:
            self.width_idle = GLib.idle_add(self._notify_width)

    @guarded
    def _notify_width(self):
        self.width_idle = 0
        visibility_changed, focus_lost = self.visibility_changed, self.focus_lost
        self.visibility_changed = self.focus_lost = False
        self.width_changed(visibility_changed, focus_lost)
        return GLib.SOURCE_REMOVE

    def reset(self):
        if self.width_idle:
            GLib.source_remove(self.width_idle)
            self.width_idle = 0
        self.dock_width = 0
        self.visibility_changed = self.focus_lost = False


class _PdfPreview:
    def __init__(self, file, token, scroll, show, fallback):
        self.token, self.scroll, self.show, self.fallback = token, scroll, show, fallback
        self.adjustment = scroll.get_vadjustment()
        self.widget = self.thumbnail = self.surface = None
        self.signals, self.surface_signals = Signals(), Signals()
        self.requests = Queue()
        self.handoffs, self.handoff_lock = set(), Lock()
        self.stopped = self.pending = False
        self.tick = self.idle = self.delay = 0
        self.size = self.next_size = self.geometry = None
        self.wanted = range(0)
        self.rendered, self.failed = set(), set()
        Thread(target=self._work, args=(file,), daemon=True).start()

    def _handoff(self, callback, *args):
        def dispatch():
            with self.handoff_lock:
                self.handoffs.remove(source)
            return callback(*args)

        # Publish the source ID before dispatch or stop can take it.
        with self.handoff_lock:
            if not self.stopped and not self.token.is_cancelled():
                source = GLib.idle_add(dispatch)
                self.handoffs.add(source)

    def _work(self, file):
        try:
            import cairo
            gi.require_foreign('cairo')
        except ImportError:
            self._handoff(self._failed)
            return
        errors = (GLib.Error, cairo.Error, ValueError, OverflowError, MemoryError)
        try:
            if self.stopped or self.token.is_cancelled():
                return
            poppler = _poppler()
            if poppler is None:
                raise ValueError('Poppler unavailable')
            document = poppler.Document.new_from_gfile(file, None, self.token)
            sizes = []
            for index in range(document.get_n_pages()):
                if self.stopped or self.token.is_cancelled():
                    return
                page = document.get_page(index)
                if page is None:
                    raise ValueError('Missing PDF page')
                width, height = page.get_size()
                if not (0 < width < float('inf') and 0 < height < float('inf') and isfinite(height / width)):
                    raise ValueError('Invalid PDF page size')
                sizes.append((width, height))
            if not sizes:
                raise ValueError('Empty PDF')
        except errors:
            self._handoff(self._failed)
            return
        self._handoff(self._loaded, sizes)

        # The main loop requests one page at a time so completed textures cannot pile up.
        while (request := self.requests.get()) is not None:
            if self.stopped or self.token.is_cancelled():
                return
            index, size, height = request
            try:
                texture = self._render_page(cairo, document, index, sizes[index], size, height)
            except errors:
                texture = None
            self._handoff(self._finished, index, size, texture)
            del texture

    def _render_page(self, cairo, document, index, page_size, size, height):
        width, scale = size
        width, height = width * scale, height * scale
        reduction = min(1, _PDF_RASTER_LIMIT / max(width, height))
        width, height = width * reduction, height * reduction
        image = cairo.ImageSurface(cairo.FORMAT_ARGB32, max(1, round(width)), max(1, round(height)))
        context = cairo.Context(image)
        context.set_source_rgb(1, 1, 1)
        context.paint()
        page_width, page_height = page_size
        context.scale(width / page_width, height / page_height)
        page = document.get_page(index)
        if page is None:
            raise ValueError('Missing PDF page')
        page.render(context)
        image.flush()
        if self.stopped or self.token.is_cancelled():
            return None
        return Gdk.MemoryTexture.new(image.get_width(), image.get_height(), Gdk.MemoryFormat.B8G8R8A8_PREMULTIPLIED,
                                     GLib.Bytes.new(image.get_data()), image.get_stride())

    @guarded
    def _loaded(self, sizes):
        if self.stopped or self.token.is_cancelled():
            return GLib.SOURCE_REMOVE
        count = len(sizes)
        self.widget = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=_PDF_GAP, margin_top=40,
                              margin_start=_PDF_PADDING, margin_end=_PDF_PADDING)
        self.caption = Gtk.Label(label=f'{count:,} ' + ('page' if count == 1 else 'pages'))
        self.caption.add_css_class('caption')
        self.caption.add_css_class('dim-label')
        self.widget.append(self.caption)
        self.ratios = [height / width for width, height in sizes]
        self.pictures, self.placeholders = [], []
        for index in range(count):
            picture = Gtk.Picture(alternative_text=f'Page {index + 1} of {count}', can_shrink=True,
                                  content_fit=Gtk.ContentFit.CONTAIN)
            # Give the overlay a fixed page height independent of its texture's intrinsic size.
            placeholder = Gtk.Box()
            frame = Gtk.Overlay(child=placeholder, overflow=Gtk.Overflow.HIDDEN)
            frame.add_css_class(PDF_PAGE_CLASS)
            frame.add_overlay(picture)
            frame.set_clip_overlay(picture, True)
            self.widget.append(frame)
            self.pictures.append(picture)
            self.placeholders.append(placeholder)
        self.pictures[0].set_paintable(self.thumbnail)
        self.signals.connect(self.adjustment, 'value-changed', self.queue_update)
        self.signals.connect(self.adjustment, 'changed', self.queue_update)
        self.signals.connect(self.widget, 'map', self.queue_update)
        self.show(self.widget)
        self._layout(self._page_width())
        self.queue_update()
        return GLib.SOURCE_REMOVE

    def set_thumbnail(self, texture):
        self.thumbnail = texture
        if self.widget is not None and 0 not in self.rendered and 0 not in self.failed:
            self.pictures[0].set_paintable(texture)

    def queue_update(self, *_args):
        if self.widget is not None and not self.stopped and not (self.tick or self.idle):
            self.tick = self.widget.add_tick_callback(self._on_tick)

    @guarded
    def _on_tick(self, _widget, _clock):
        self.tick = 0
        # Read the viewport and adjustment once the frame's layout has run.
        self.idle = GLib.idle_add(self._update)
        return GLib.SOURCE_REMOVE

    @guarded
    def _update(self):
        self.idle = 0
        if not self.widget.get_mapped():
            return GLib.SOURCE_REMOVE
        native = self.widget.get_native()
        surface = native.get_surface() if native is not None else None
        if surface != self.surface:
            self.surface_signals.clear()
            self.surface = surface
            if surface is not None:
                self.surface_signals.connect(surface, 'notify::scale', self.queue_update)
        width = self._page_width()
        size = width, surface.get_scale() if surface is not None else 1
        if size != self.next_size:
            self.next_size = size
            if self.delay:
                GLib.source_remove(self.delay)
                self.delay = 0
            if size != self.size:
                self.delay = GLib.timeout_add(_PDF_RESIZE_SETTLE_MS, self._resize)
        # The placeholders follow the width at once, so the scroll height is right. Only rendering waits.
        self._layout(width)
        if self.delay:
            return GLib.SOURCE_REMOVE
        value, page_size = self.adjustment.get_value(), self.adjustment.get_page_size()
        self.center = value + page_size / 2
        self.wanted = _pdf_page_window(self.starts, self.ends, value, page_size)
        self._render_next()
        return GLib.SOURCE_REMOVE

    @guarded
    def _resize(self):
        self.delay = 0
        self.size = self.next_size
        for index in tuple(self.rendered):
            self._evict(index)
        if 0 in self.failed:
            self.pictures[0].set_paintable(self.thumbnail)
        self.failed.clear()
        self.queue_update()
        return GLib.SOURCE_REMOVE

    def _page_width(self):
        # The viewport's width accounts for any space used by the scrollbar.
        return max(1, self.scroll.get_child().get_width() - 2 * (_PDF_PADDING + _PDF_BORDER))

    def _layout(self, width):
        first_y = (self.widget.get_margin_top() + _PDF_GAP
                   + self.caption.measure(Gtk.Orientation.VERTICAL, width)[1])
        if (width, first_y) == self.geometry:
            return
        self.geometry = width, first_y
        self.starts, self.ends, self.heights = [], [], []
        y = first_y
        for ratio, placeholder in zip(self.ratios, self.placeholders):
            height = max(1, round(width * ratio))
            placeholder.set_size_request(-1, height)
            self.heights.append(height)
            self.starts.append(y)
            y += height + 2 * _PDF_BORDER
            self.ends.append(y)
            y += _PDF_GAP

    def _render_next(self):
        if self.pending or self.tick or self.idle or self.delay or not self.widget.get_mapped():
            return
        for index in self.wanted:
            if index not in self.rendered and index not in self.failed:
                self.pending = True
                self.requests.put((index, self.size, self.heights[index]))
                break

    def _evict(self, index):
        self.pictures[index].set_paintable(self.thumbnail if index == 0 else None)
        self.rendered.remove(index)

    @guarded
    def _finished(self, index, size, texture):
        if self.stopped or self.token.is_cancelled():
            return GLib.SOURCE_REMOVE
        self.pending = False
        if size == self.size and texture is None:
            self.failed.add(index)
            self.pictures[index].set_paintable(None)
        elif size == self.size and index in self.wanted and self.widget.get_mapped():
            if len(self.rendered) == _PDF_TEXTURE_LIMIT:
                farthest = max(self.rendered - set(self.wanted),
                               key=lambda i: abs((self.starts[i] + self.ends[i]) / 2 - self.center))
                self._evict(farthest)
            self.pictures[index].set_paintable(texture)
            self.rendered.add(index)
        self._render_next()
        return GLib.SOURCE_REMOVE

    @guarded
    def _failed(self):
        if not self.stopped and not self.token.is_cancelled():
            self.fallback()
        return GLib.SOURCE_REMOVE

    def stop(self):
        with self.handoff_lock:
            if self.stopped:
                return
            self.stopped = True
            handoffs = tuple(self.handoffs)
            self.handoffs.clear()
        self.requests.put(None)
        if self.tick:
            self.widget.remove_tick_callback(self.tick)
        for source in (self.idle, self.delay, *handoffs):
            if source:
                GLib.source_remove(source)
        self.tick = self.idle = self.delay = 0
        self.surface_signals.clear()
        self.signals.clear()


class _Preview:
    _providers = {}  # display -> (provider, number of visible previews)

    def __init__(self, settings, activate=None):
        self._activate = activate
        self._display = None
        self._delay = 0
        self._pdf = None
        self._details = self._toggle = None
        self.widget = Gtk.Box()
        self.widget.add_css_class(PREVIEW_CLASS)
        self.widget.add_css_class('view')
        main = Gtk.Overlay(hexpand=True)
        self.widget.append(main)
        self.button = self._button('Hide Preview', 'view-conceal-symbolic')
        self.button.add_css_class('circular')
        self.button.set_halign(Gtk.Align.END)
        self.button.set_valign(Gtk.Align.START)
        self.button.set_margin_top(4)
        self.button.set_margin_end(4)
        self.button.connect('clicked', self._hide, settings)
        self.body = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=12,
                            margin_start=16, margin_end=16, margin_top=40, margin_bottom=16)
        self.hero = Gtk.Box()
        self.body.append(self.hero)
        self.content = Gtk.Box(orientation=Gtk.Orientation.VERTICAL)
        self.content.append(self.body)
        self.scroll = _scroller(self.content)
        main.set_child(self.scroll)
        main.add_overlay(self.button)
        self.token = self.key = None
        self._signals = Signals()
        self._thumbnail_settings = _preview_settings('org.gnome.nautilus.preferences',
                                                     'show-image-thumbnails', 'thumbnail-limit')
        self._clock_settings = _preview_settings('org.gnome.desktop.interface', 'clock-format')

    @staticmethod
    def _button(label, icon):
        button = Gtk.Button(icon_name=icon, tooltip_text=label)
        button.add_css_class('flat')
        button.update_property([Gtk.AccessibleProperty.LABEL], [label])
        return button

    @staticmethod
    @guarded
    def _hide(_button, settings):
        settings.set(PREVIEW_KEY, False)

    def _load_style(self):
        if self._display is not None:
            return
        display = self.widget.get_display()
        provider, users = self._providers.get(display, (None, 0))
        if provider is None:
            provider = Gtk.CssProvider()
            provider.load_from_string(_PREVIEW_STYLE)
            Gtk.StyleContext.add_provider_for_display(display, provider, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION)
        self._providers[display] = provider, users + 1
        self._display = display

    def _cancel(self):
        self._signals.clear()
        if self._delay:
            GLib.source_remove(self._delay)
            self._delay = 0
        if self.token is not None:
            self.token.cancel()
        self._close_pdf()
        self.token = self.key = None
        self._details = self._toggle = None

    def stop(self):
        self._cancel()
        self._clear_content()
        if self._display is not None:
            provider, users = self._providers[self._display]
            if users == 1:
                Gtk.StyleContext.remove_provider_for_display(self._display, provider)
                del self._providers[self._display]
            else:
                self._providers[self._display] = provider, users - 1
            self._display = None

    def update(self, folder, files, *, unreadable=False):
        key = folder.get_uri(), tuple(file.get_uri() for file in files), unreadable
        if key == self.key:
            self._sync_details()
            return
        self._cancel()
        self._load_style()
        self.key = key
        self.token = token = Gio.Cancellable()
        self._clear_content()
        if unreadable:
            self._unavailable_folder(folder)
        elif preview_content(len(files)) == 'multiple':
            icons = self._stack(min(3, len(files)))
            caption = self._title(f'{_item_count(len(files))} selected', _item_count(len(files)))
            self._total_size(zip_longest(files, icons), 0, False, caption, len(files), token)
        else:
            file = files[0] if files else folder
            file.query_info_async(_PREVIEW_ATTRS, Gio.FileQueryInfoFlags.NONE, _PRIORITY,
                                  token, self._file_info, (token, len(files)))

    @staticmethod
    def _label(text, **kwargs):
        return Gtk.Label(label=text, wrap_mode=Pango.WrapMode.WORD_CHAR, **kwargs)

    def _title(self, name, caption):
        block = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=4)
        title = self._label(name, wrap=True, lines=3, ellipsize=Pango.EllipsizeMode.MIDDLE,
                            justify=Gtk.Justification.CENTER, selectable=True, tooltip_text=name)
        title.add_css_class('title-4')
        block.append(title)
        label = self._label(caption, ellipsize=Pango.EllipsizeMode.END, justify=Gtk.Justification.CENTER)
        label.add_css_class('caption')
        label.add_css_class('dim-label')
        block.append(label)
        self.body.append(block)
        return label

    def _info_row(self, section, key, value):
        row = Gtk.Box(spacing=8)
        row.add_css_class('andromeda-files-preview-row')
        label = self._label(key, xalign=0, wrap=True, valign=Gtk.Align.START)
        label.add_css_class('dim-label')
        row.append(label)
        path = key == 'Where'
        row.append(self._label(value, hexpand=True, xalign=1, justify=Gtk.Justification.RIGHT,
                               wrap=not path, selectable=True, valign=Gtk.Align.START,
                               ellipsize=Pango.EllipsizeMode.MIDDLE if path else Pango.EllipsizeMode.NONE,
                               tooltip_text=value if path else None))
        if section.get_first_child() is not None or section == self._details:
            section.append(Gtk.Separator())
        section.append(row)

    def _information(self, info, file, description, size):
        section = Gtk.Box(orientation=Gtk.Orientation.VERTICAL)
        header = Gtk.Box(spacing=4)
        heading = self._label('Information', wrap=True, xalign=0, hexpand=True)
        heading.add_css_class('heading')
        header.append(heading)
        self._toggle = self._label('Show More', wrap=True, xalign=1, justify=Gtk.Justification.RIGHT)
        button = Gtk.Button(child=self._toggle, valign=Gtk.Align.CENTER)
        button.add_css_class('flat')
        button.add_css_class('andromeda-files-preview-details')
        self._signals.connect(button, 'clicked', self._toggle_details)
        header.append(button)
        section.append(header)
        rows = Gtk.Box(orientation=Gtk.Orientation.VERTICAL)
        section.append(rows)
        self._details = Gtk.Box(orientation=Gtk.Orientation.VERTICAL)
        section.append(self._details)
        clock = self._clock_settings.get_string('clock-format') if self._clock_settings is not None else '24h'
        for key, date in (('Created', info.get_creation_date_time()), ('Modified', info.get_modification_date_time())):
            if date is not None:
                self._info_row(rows, key, _preview_date(date, clock))
        self._info_row(self._details, 'Kind', description)
        if size is not None:
            self._info_row(self._details, 'Size', f'{size:,} ' + ('byte' if size == 1 else 'bytes'))
        if (parent := file.get_parent()) is not None:
            self._info_row(self._details, 'Where', parent.get_parse_name())
        self._signals.connect(self.widget, 'map', self._sync_details)
        self._sync_details()
        self.body.append(section)
        return rows

    def _sync_details(self, _widget=None):
        if self._details is not None:
            expanded = getattr(self.widget.get_root(), '_andromeda_files_preview_expanded', False)
            self._details.set_visible(expanded)
            self._toggle.set_label('Show Less' if expanded else 'Show More')

    @guarded
    def _toggle_details(self, _button):
        if (window := self.widget.get_root()) is not None:
            window._andromeda_files_preview_expanded = not self._details.get_visible()
            self._sync_details()

    @guarded
    def _open(self, _button, file, token):
        if token == self.token:
            self._activate(file)

    def _clear_content(self):
        while (child := self.body.get_last_child()) != self.hero:
            self.body.remove(child)
        self._clear_hero()

    def _clear_hero(self):
        if (child := self.hero.get_first_child()) is not None:
            self.hero.remove(child)

    def _set_hero(self, child, width, height, **kwargs):
        self._clear_hero()
        self.hero.set_layout_manager(_HeroLayout(width, height, **kwargs))
        self.hero.append(child)

    def _unavailable_folder(self, file):
        self._set_hero(Gtk.Image(icon_name='folder', pixel_size=128), 128, 128, scale_child=True)
        self._title(file.get_basename() or file.get_parse_name(), _FOLDER_UNAVAILABLE)

    def _picture(self, picture):
        paintable = picture.get_paintable()
        if paintable is None:
            return False
        width, height = paintable.get_intrinsic_width(), paintable.get_intrinsic_height()
        if width <= 0 or height <= 0:
            return False
        picture.set_content_fit(Gtk.ContentFit.CONTAIN)
        picture.set_can_shrink(True)
        frame = Gtk.Box(overflow=Gtk.Overflow.HIDDEN)
        frame.add_css_class('andromeda-files-preview-thumbnail')
        picture.set_hexpand(True)
        frame.append(picture)
        self._set_hero(frame, width, height, stretch=True)
        return True

    def _stack(self, count):
        if count == 2:
            width = 142
            positions = ((8, 8, -8), (44, 32, 0))
        else:
            width = 168
            positions = ((8, 8, -8), (64, 8, 8), (36, 32, 0))
        height = 130
        stack = Gtk.Fixed(width_request=width, height_request=height)
        icons = []
        for x, y, angle in positions:
            image = Gtk.Image(icon_name='text-x-generic', pixel_size=96)
            stack.put(image, x, y)
            if angle:
                transform = (Gsk.Transform.new().translate(Graphene.Point().init(x + 48, y + 48))
                             .rotate(angle).translate(Graphene.Point().init(-48, -48)))
                stack.set_child_transform(image, transform)
            icons.append(image)
        self._set_hero(stack, width, height, scale_child=True)
        return icons

    @guarded
    def _file_info(self, file, result, data):
        token, count = data
        if token != self.token:
            return
        try:
            info = file.query_info_finish(result)
        except GLib.Error:
            if count:
                self._title(file.get_basename() or file.get_parse_name(), 'File information is unavailable.')
            else:
                self._unavailable_folder(file)
            return
        content_type = info.get_content_type()
        kind = preview_content(count, info.get_file_type(), content_type)
        is_folder = kind in ('folder', 'current-folder')
        icon = info.get_icon() or Gio.ThemedIcon.new('folder' if is_folder else 'text-x-generic')
        self._set_hero(Gtk.Image(gicon=icon, pixel_size=128), 128, 128, scale_child=True)
        size = None if is_folder or not info.has_attribute(Gio.FILE_ATTRIBUTE_STANDARD_SIZE) else info.get_size()
        description = (Gio.content_type_get_description(content_type) or content_type) if content_type else 'File'
        name = info.get_display_name() or file.get_parse_name()
        kind_title = 'Folder' if is_folder else ' '.join(word[:1].upper() + word[1:] for word in description.split())
        detail = _preview_size(size) if size is not None else None
        caption = self._title(name, _preview_caption(kind_title, detail))
        rows = self._information(info, file, 'Folder' if is_folder else description, size)
        if is_folder:
            file.enumerate_children_async('standard::name', Gio.FileQueryInfoFlags.NONE, _PRIORITY,
                                          token, self._enumerated, (token, caption))
        else:
            app = Gio.AppInfo.get_default_for_type(content_type, not file.is_native()) if content_type else None
            label = self._label(f'Open with {app.get_display_name()}' if app is not None else 'Open',
                                wrap=True, justify=Gtk.Justification.CENTER)
            button = Gtk.Button(child=label, halign=Gtk.Align.CENTER, sensitive=self._activate is not None)
            button.add_css_class('pill')
            self._signals.connect(button, 'clicked', self._open, file, token)
            self.body.append(button)
        if kind == 'text':
            file.read_async(_PRIORITY, token, self._opened, token)
        elif kind in ('file', 'pdf'):
            paths = [path for attr in _THUMBNAILS if (path := info.get_attribute_byte_string(attr))]
            if paths:
                self._load_cached_thumbnail(iter(paths), token)
            mime_type = (Gio.content_type_get_mime_type(content_type) or content_type) if content_type else ''
            image = mime_type.startswith('image/')
            settings = self._thumbnail_settings
            mode = settings.get_string('show-image-thumbnails') if settings is not None else 'local-only'
            generate = (mime_type and not paths and info.get_file_type() == Gio.FileType.REGULAR and settings is not None
                        and _thumbnail_allowed(mode, settings.get_uint64('thumbnail-limit'), file.is_native(), size))

            def thumbnail():
                if generate or image:
                    modified = info.get_modification_date_time()
                    mtime = modified.to_unix() if modified is not None else 0
                    self._delay = GLib.timeout_add(250, self._load_media, file, mime_type, mtime, generate, image,
                                                   rows, token)

            if kind == 'pdf' and _pdf_allowed(mode, file.is_native(), size):
                def fallback():
                    self._close_pdf()
                    thumbnail()

                self._pdf = _PdfPreview(file, token, self.scroll, self._show_pdf, fallback)
            else:
                thumbnail()

    def _show_pdf(self, widget):
        self.hero.hide()
        self.body.set_margin_top(_PDF_GAP)
        self.content.prepend(widget)
        self.scroll.get_vadjustment().set_value(0)

    def _close_pdf(self):
        pdf, self._pdf = self._pdf, None
        if pdf is not None:
            pdf.stop()
            if pdf.widget is not None:
                self.content.remove(pdf.widget)
                self.body.set_margin_top(40)
                self.hero.show()
                self.scroll.get_vadjustment().set_value(0)

    def resize_pdf(self):
        if self._pdf is not None:
            self._pdf.queue_update()

    def _cached_picture(self, texture):
        if self._picture(Gtk.Picture.new_for_paintable(texture)) and self._pdf is not None:
            self._pdf.set_thumbnail(texture)

    def _load_cached_thumbnail(self, paths, token):
        path = next(paths, None)
        if path is None:
            return
        file = Gio.File.new_for_path(path)
        try:
            gi.require_version('Gly', '2')
            gi.require_version('GlyGtk4', '2')
            from gi.repository import Gly, GlyGtk4
        except (ValueError, ImportError):
            file.load_bytes_async(token, self._cached_bytes, (paths, token))
        else:
            Gly.Loader.new(file).load_async(token, self._cached_image, (paths, token, GlyGtk4.frame_get_texture))

    @guarded
    def _cached_image(self, loader, result, data):
        paths, token, get_texture = data
        if token != self.token:
            return
        try:
            image = loader.load_finish(result)
        except GLib.Error:
            self._load_cached_thumbnail(paths, token)
        else:
            image.next_frame_async(token, self._cached_frame, (paths, token, get_texture))

    @guarded
    def _cached_frame(self, image, result, data):
        paths, token, get_texture = data
        if token == self.token:
            try:
                texture = get_texture(image.next_frame_finish(result))
            except GLib.Error:
                self._load_cached_thumbnail(paths, token)
            else:
                self._cached_picture(texture)

    @guarded
    def _cached_bytes(self, file, result, data):
        paths, token = data
        if token != self.token:
            return
        try:
            contents, _etag = file.load_bytes_finish(result)
        except GLib.Error:
            self._load_cached_thumbnail(paths, token)
            return

        def decode(task, _source, _task_data, _cancellable):
            if task.return_error_if_cancelled():
                return
            try:
                texture = Gdk.Texture.new_from_bytes(contents)
            except GLib.Error as error:
                task.return_error(error)
            else:
                task.return_value(texture)

        task = Gio.Task.new(None, token, self._cached_texture, data)
        task.set_priority(_PRIORITY)
        task.run_in_thread(decode)

    @guarded
    def _cached_texture(self, _source, task, data):
        paths, token = data
        if token == self.token:
            try:
                _, texture = task.propagate_value()
            except GLib.Error:
                self._load_cached_thumbnail(paths, token)
            else:
                self._cached_picture(texture)

    @guarded
    def _load_media(self, file, mime_type, mtime, generate, image, rows, token):
        self._delay = 0
        if token != self.token:
            return GLib.SOURCE_REMOVE
        if image:
            try:
                gi.require_version('Gly', '2')
                from gi.repository import Gly
            except (ValueError, ImportError):
                pass
            else:
                Gly.Loader.new(file).load_async(token, self._dimensions, (rows, token))
        if generate:
            try:
                gi.require_version('GnomeDesktop', '4.0')
                from gi.repository import GnomeDesktop
            except (ValueError, ImportError):
                return GLib.SOURCE_REMOVE
            sizes = GnomeDesktop.DesktopThumbnailSize
            size = sizes.XXLARGE if self.widget.get_scale_factor() > 1 else sizes.XLARGE
            factory = GnomeDesktop.DesktopThumbnailFactory.new(size)
            uri = file.get_uri()
            if factory.can_thumbnail(uri, mime_type, mtime):
                factory.generate_thumbnail_async(uri, mime_type, token, self._generated, (uri, mtime, token))
        return GLib.SOURCE_REMOVE

    @guarded
    def _dimensions(self, loader, result, data):
        rows, token = data
        if token != self.token:
            return
        try:
            image = loader.load_finish(result)
        except GLib.Error:
            return
        if (width := image.get_width()) > 0 and (height := image.get_height()) > 0:
            self._info_row(rows, 'Dimensions', f'{width} × {height}')

    @guarded
    def _generated(self, factory, result, data):
        uri, mtime, token = data
        try:
            thumbnail = factory.generate_thumbnail_finish(result)
        except GLib.Error:
            thumbnail = None
        if thumbnail is None:
            if not token.is_cancelled():
                factory.create_failed_thumbnail_async(uri, mtime, None, self._thumbnail_saved, False)
        else:
            factory.save_thumbnail_async(thumbnail, uri, mtime, None, self._thumbnail_saved, True)
            if token == self.token:
                self._picture(Gtk.Picture.new_for_paintable(Gdk.Texture.new_for_pixbuf(thumbnail)))

    @staticmethod
    @guarded
    def _thumbnail_saved(factory, result, success):
        try:
            if success:
                factory.save_thumbnail_finish(result)
            else:
                factory.create_failed_thumbnail_finish(result)
        except GLib.Error:
            pass

    @guarded
    def _enumerated(self, file, result, data):
        token, label = data
        try:
            enumerator = file.enumerate_children_finish(result)
        except GLib.Error:
            if token == self.token:
                label.set_label(_FOLDER_UNAVAILABLE)
            return
        if token != self.token:
            _close(enumerator)
        else:
            enumerator.next_files_async(128, _PRIORITY, token, self._count_batch, (token, label, 0))

    @guarded
    def _count_batch(self, enumerator, result, data):
        token, label, count = data
        if token == self.token:
            try:
                batch = enumerator.next_files_finish(result)
            except GLib.Error:
                label.set_label(_FOLDER_UNAVAILABLE)
            else:
                if batch:
                    enumerator.next_files_async(128, _PRIORITY, token, self._count_batch,
                                                (token, label, count + len(batch)))
                    return
                label.set_label(_preview_caption('Folder', _item_count(count)))
        _close(enumerator)

    def _total_size(self, remaining, size, incomplete, label, count, token):
        file, image = next(remaining, (None, None))
        if file is None:
            label.set_label(_selection_caption(count, size, incomplete))
        else:
            attrs = 'standard::size,standard::type' + (',standard::icon' if image is not None else '')
            file.query_info_async(attrs, Gio.FileQueryInfoFlags.NONE, _PRIORITY, token, self._sized,
                                  (remaining, image, size, incomplete, label, count, token))

    @guarded
    def _sized(self, file, result, data):
        remaining, image, size, incomplete, label, count, token = data
        if token != self.token:
            return
        try:
            info = file.query_info_finish(result)
            if image is not None and (icon := info.get_icon()) is not None:
                image.set_from_gicon(icon)
            if info.get_file_type() != Gio.FileType.DIRECTORY:
                if info.has_attribute(Gio.FILE_ATTRIBUTE_STANDARD_SIZE):
                    size += info.get_size()
                else:
                    incomplete = True
        except GLib.Error:
            incomplete = True
        self._total_size(remaining, size, incomplete, label, count, token)

    @guarded
    def _opened(self, file, result, token):
        try:
            stream = file.read_finish(result)
        except GLib.Error:
            return
        if token != self.token:
            _close(stream)
        else:
            stream.read_bytes_async(_TEXT_LIMIT, _PRIORITY, token, self._read, (token, bytearray()))

    @guarded
    def _read(self, stream, result, data):
        token, content = data
        if token != self.token:
            _close(stream)
            return
        try:
            chunk = stream.read_bytes_finish(result).get_data()
        except GLib.Error:
            _close(stream)
            return
        content.extend(chunk)
        if chunk and len(content) < _TEXT_LIMIT:
            stream.read_bytes_async(_TEXT_LIMIT - len(content), _PRIORITY, token, self._read, data)
            return
        _close(stream)
        encoding = 'utf-16' if content.startswith((b'\xff\xfe', b'\xfe\xff')) else 'utf-8-sig'
        if '\0' not in content.decode(encoding, errors='replace'):
            # Cap the source and the UTF-8 label. A UTF-16 head can grow during conversion.
            head = content[:4096].decode(encoding, errors='replace')
            head = head.encode('utf-8')[:4096].decode('utf-8', errors='ignore')
            text = ''.join(head.splitlines(keepends=True)[:60])
            card = Gtk.Overlay(overflow=Gtk.Overflow.HIDDEN)
            card.add_css_class('andromeda-files-preview-page')
            view = self._label(text, wrap=True, xalign=0, yalign=0, margin_start=10, margin_end=10,
                               margin_top=10, margin_bottom=10)
            view.add_css_class(TEXT_CLASS)
            card.add_overlay(view)
            card.set_clip_overlay(view, True)
            self._set_hero(card, 220, 285)


@dataclass(frozen=True)
class _ColumnSnapshot:
    path: tuple[Gio.File, ...]
    active_index: int
    names: tuple[str, ...]
    offset: float
    from_action: bool = False

    def renamed(self, old, new):
        path = renamed_chain(self.path, old, new) or self.path
        names = self.names
        if old.has_parent(self.path[-1]):
            names = _renamed_names(names, old.get_basename(), new.get_basename())
        return replace(self, path=path, names=names) if path is not self.path or names != self.names else self


@dataclass
class _HistoryEntry:
    location: Gio.File
    snapshot: _ColumnSnapshot | None = None


class _ColumnHistory:
    def __init__(self):
        self.back = []
        self.forward = []
        self.current = self.direction = None

    def remap_rename(self, old, new):
        for entry in (*self.back, self.current, *self.forward):
            if entry is not None:
                entry.location = renamed_location(entry.location, old, new) or entry.location
                if entry.snapshot is not None:
                    entry.snapshot = entry.snapshot.renamed(old, new)

    def observe(self, location, own, snapshot_for, *, action_snapshot=None):
        if location is None or location.has_uri_scheme('x-nautilus-search'):
            return
        if self.current is not None:
            if _same_file(self.current.location, location):
                return
            if own:
                self.current.snapshot = action_snapshot
            else:
                self.current.snapshot = snapshot_for(self.current.location) or self.current.snapshot
                for direction, source, destination in (('back', self.back, self.forward),
                                                       ('forward', self.forward, self.back)):
                    for index in range(len(source) - 1, -1, -1):
                        if _same_file(source[index].location, location):
                            # Push the skipped entries in travel order, with the nearest last.
                            destination.append(self.current)
                            destination.extend(reversed(source[index + 1:]))
                            del destination[:-_HISTORY_LIMIT]
                            self.current = source[index]
                            del source[index:]
                            self.direction = direction
                            return
            self.back.append(self.current)
            del self.back[:-_HISTORY_LIMIT]
            self.forward.clear()
        self.current = _HistoryEntry(location)
        self.direction = 'new'

    def take_snapshot(self, location, *, in_chain):
        if self.direction in ('back', 'forward') and _same_file(location, self.current.location):
            saved = self.current.snapshot
            if saved is not None and (saved.from_action or (not in_chain and _same_file(location, saved.path[-1]))):
                self.current.snapshot = None
                return saved
        return None


class ColumnSlot:
    def __init__(self, settings, queue, sentinel, *, apps_file=None):
        self.settings, self.queue, self.sentinel = settings, queue, sentinel
        self.apps_file = apps_file
        self.signals = Signals()
        self.navigation = _LocationCoupling(self._open_location)
        self.history = _ColumnHistory()
        self.columns = []
        self.active = self.unreadable = None
        self.page = self.stack = self.stock = self.slot = None
        self.hidden = self.preview = self.preview_frame = None
        self.scroller = self.viewport = self.strip = None
        self.actions = None
        self.operations = None
        self.cut_uris = frozenset()
        self.clipboard_read = None
        self.clipboard_timeout = 0
        self.clipboard_revision = 0
        self.clipboard_has_files = False
        self.clipboard_payload = None
        self.keys = None
        self.reveal_tick = self.reveal_idle = 0
        self.reveal_target = self.reveal_offset = None
        self.rename_scroll_columns = ()
        self.search_snapshot = self.search_reveal_names = None
        self.search_preview_column = None
        self.stock_can_focus = None
        self.selected = self.failed = False
        self.needs_location = self.needs_focus = True
        self.selection_reveal_pending = True
        self.previous_location = self.location_load = None
        self.location_rename = self.rename_confirmation = None
        self.focus_idle = 0
        self.auto_fit = False
        self.scroll_at = 0
        self.typed = ''
        self.typed_at = 0

    def sync(self, slot, stack, enabled, active, selected):
        self.needs_focus |= selected and not self.selected
        self.selected = selected
        if not enabled or self.failed:
            self.stop()
            return False
        folder = slot.get_property(ui.LOCATION)
        searching = slot.get_property(ui.SEARCH_VISIBLE)
        folder_eligible = eligible(folder, False, apps_file=self.apps_file)
        browsable = folder_eligible and not searching
        try:
            stock = guard.check_column_stack(stack)
            if not active:
                self.stop()
                return browsable
            if self.slot is None:
                self.slot = slot.weak_ref()
                self.signals.connect(slot, 'notify::location', self._location_changed)
                self._observe_location(folder)
            if not browsable:
                if searching and folder_eligible and (saved := self._snapshot_for(folder)) is not None:
                    self.search_snapshot = saved
                elif self.search_snapshot is not None and not _slot_loading(slot):
                    # Search can still be at its start folder or showing its virtual results.
                    if not (searching and folder is not None and (
                            _same_file(folder, self.search_snapshot.path[-1])
                            or folder.has_uri_scheme('x-nautilus-search'))):
                        self.search_snapshot = None
                self._suspend()
                self.navigation.observe(folder)
            elif selected or self.page is not None:
                if self.page is None:
                    with self.sentinel.patching():
                        self._add_page(slot, stack, stock)
                self._sync_page(folder)
            return browsable
        except Exception as error:
            self.failed = True
            self.stop()
            if isinstance(error, guard.GuardError):
                print(f'Andromeda Files Computer: leaving columns off for this tab ({error})', file=sys.stderr)
            else:
                log_once(error)
            return False

    def _add_page(self, slot, stack, stock):
        self.selection_reveal_pending = True
        self.stack, self.stock = stack.weak_ref(), stock.weak_ref()
        self.hidden = Gio.Settings.new_with_path('org.gtk.gtk4.Settings.FileChooser',
                                                 '/org/gtk/gtk4/settings/file-chooser/')
        self.signals.connect(self.hidden, 'changed::show-hidden', self._hidden_changed)
        self.signals.connect(stack, 'notify::visible-child', self.queue)
        for name in ('extensions-background-menu', 'templates-menu'):
            if slot.find_property(name) is not None:
                self.signals.connect(slot, f'notify::{name}', self.queue)

        self.strip = Gtk.Box()
        self.strip.add_css_class('view')
        context = Gtk.GestureClick(button=Gdk.BUTTON_SECONDARY)
        self.signals.connect(context, 'pressed', self._strip_context_pressed)
        self.strip.add_controller(context)
        drop = Gtk.DropTarget.new(Gdk.FileList, Gdk.DragAction.COPY)
        self.signals.connect(drop, 'drop', self._strip_dropped)
        self.strip.add_controller(drop)

        self.viewport = Gtk.Viewport(child=self.strip, scroll_to_focus=False)
        self.scroller = Gtk.ScrolledWindow(child=self.viewport, hexpand=True,
                                           hscrollbar_policy=Gtk.PolicyType.AUTOMATIC,
                                           vscrollbar_policy=Gtk.PolicyType.NEVER)
        self.signals.connect(self.scroller.get_hadjustment(), 'value-changed', self._scrolled)
        self.page = Gtk.Box(focusable=True, hexpand=True, vexpand=True)
        self.page.set_layout_manager(_DockLayout(self._dock_width_changed))
        self.page.append(self.scroller)
        self.signals.connect(self.page, 'map', self._mapped)
        keys = Gtk.EventControllerKey(propagation_phase=Gtk.PropagationPhase.CAPTURE)
        self.signals.connect(keys, 'key-pressed', self._key_pressed)
        self.page.add_controller(keys)
        self.keys = keys
        self.actions = ColumnActions(self, self.page, self.strip)
        self.preview = _Preview(self.settings, self._open_file)
        self.preview_frame = _ColumnFrame(self.preview.widget, self, self._preview_fit_names, preview=True)
        self.preview_frame.set_visible(False)
        self.page.append(self.preview_frame)
        stack.add_named(self.page, PAGE_NAME)
        clipboard = stack.get_display().get_clipboard()
        self.signals.connect(clipboard, 'changed', self._clipboard_changed)
        self._clipboard_changed(clipboard)

    def _take_clipboard_read(self):
        if self.clipboard_timeout:
            GLib.source_remove(self.clipboard_timeout)
            self.clipboard_timeout = 0
        token, self.clipboard_read = self.clipboard_read, None
        return token

    def _cancel_clipboard_read(self):
        if (token := self._take_clipboard_read()) is not None:
            token.cancel()

    def _clipboard_expired(self):
        self.clipboard_timeout = 0
        self._cancel_clipboard_read()
        self.queue()
        return GLib.SOURCE_REMOVE

    @guarded
    def _clipboard_changed(self, clipboard):
        self._cancel_clipboard_read()
        self.clipboard_revision += 1
        self.clipboard_payload = None
        self._set_cut_uris(frozenset())
        self.clipboard_has_files = clipboard.get_formats().contain_mime_type(_CLIPBOARD_MIME)
        self.ensure_clipboard_read(clipboard)
        self.queue()

    def ensure_clipboard_read(self, clipboard):
        if not self.clipboard_has_files or self.clipboard_read is not None or self.clipboard_payload is not None:
            return
        token = self.clipboard_read = Gio.Cancellable()
        self.clipboard_timeout = GLib.timeout_add(_CLIPBOARD_TIMEOUT_MS, self._clipboard_expired)
        if clipboard.is_local():
            self._read_local_clipboard(clipboard, token)
        else:
            clipboard.read_async([_CLIPBOARD_MIME], _PRIORITY, token, self._clipboard_opened, token)

    def _read_local_clipboard(self, clipboard, token):
        # GTK's local MIME read uses a pipe. A synchronous serializer can fill it
        # before the async reader gets the other end.
        provider = clipboard.get_content()
        if provider is not None:
            formats = provider.ref_formats()
            if formats.contain_mime_type(_CLIPBOARD_MIME):
                output = Gio.MemoryOutputStream.new_resizable()
                provider.write_mime_type_async(_CLIPBOARD_MIME, output, _PRIORITY, token,
                                               self._clipboard_written, (token, output))
                return
            types = Gdk.ContentFormats.new([_CLIPBOARD_MIME]).union_serialize_gtypes()
            value_type = formats.match_gtype(types)
            if value_type != GObject.TYPE_INVALID:
                # Stock Nautilus supplies the value directly. Serialize it into memory ourselves.
                clipboard.read_value_async(value_type, _PRIORITY, token, self._clipboard_value, (token, value_type))
                return
        self._finish_clipboard_read(token)

    @guarded
    def _clipboard_value(self, clipboard, result, data):
        token, value_type = data
        if token is not self.clipboard_read:
            return
        try:
            value = clipboard.read_value_finish(result)
            if not isinstance(value, GObject.Value):
                value = GObject.Value(value_type, value)
            output = Gio.MemoryOutputStream.new_resizable()
            Gdk.content_serialize_async(output, _CLIPBOARD_MIME, value, _PRIORITY, token,
                                        self._clipboard_written, (token, output))
        except GLib.Error:
            self._finish_clipboard_read(token)

    @guarded
    def _clipboard_written(self, provider, result, data):
        token, output = data
        if token is not self.clipboard_read:
            return
        try:
            if provider is None:
                Gdk.content_serialize_finish(result)
            else:
                provider.write_mime_type_finish(result)
            output.close()
        except GLib.Error:
            self._finish_clipboard_read(token)
        else:
            self._finish_clipboard_read(token, output.steal_as_bytes().get_data())

    @guarded
    def _clipboard_opened(self, clipboard, result, token):
        try:
            stream, _mime_type = clipboard.read_finish(result)
        except GLib.Error:
            self._finish_clipboard_read(token)
            return
        if token is not self.clipboard_read:
            _close(stream)
            return
        output = Gio.MemoryOutputStream.new_resizable()
        flags = Gio.OutputStreamSpliceFlags.CLOSE_SOURCE | Gio.OutputStreamSpliceFlags.CLOSE_TARGET
        output.splice_async(stream, flags, _PRIORITY, token, self._clipboard_read_done, token)

    @guarded
    def _clipboard_read_done(self, output, result, token):
        if token is not self.clipboard_read:
            return
        try:
            output.splice_finish(result)
        except GLib.Error:
            self._finish_clipboard_read(token)
        else:
            self._finish_clipboard_read(token, output.steal_as_bytes().get_data())

    def _finish_clipboard_read(self, token, data=None):
        if token is self.clipboard_read:
            self._take_clipboard_read()
            payload = self.clipboard_payload = parse_clipboard_payload(data) if data is not None else None
            self._set_cut_uris(frozenset(payload[1]) if payload is not None and payload[0] == 'cut' else frozenset())
            self.queue()

    def _set_cut_uris(self, uris):
        changed = self.cut_uris ^ uris
        self.cut_uris = uris
        if changed:
            for column in self.columns:
                column.refresh_cut_icons(changed)

    def _scrolled(self, _adjustment):
        self.scroll_at = GLib.get_monotonic_time()

    @guarded
    def _strip_context_pressed(self, gesture, presses, x, y):
        if self.columns and self.strip.pick(x, y, Gtk.PickFlags.DEFAULT) == self.strip:
            self.columns[-1]._context_pressed(gesture, presses, x, y, None)

    @guarded
    def _strip_dropped(self, drop, value, x, y):
        if self.columns and self.strip.pick(x, y, Gtk.PickFlags.DEFAULT) == self.strip:
            return self.columns[-1]._dropped(drop, value, x, y, None)
        return False

    def _sync_page(self, folder):
        slot = self.slot()
        loading = _slot_loading(slot)
        if self.search_snapshot is not None and loading:
            # The stock view can still be navigating away from the search's start folder.
            return
        if self.navigation.sent is not None and not loading:
            # A failed or stopped open can finish without changing the location.
            if self.rename_confirmation is not None and _same_file(folder, self.navigation.confirmed):
                self.navigation.observe(folder)
            else:
                self._observe_location(folder)
        if self.navigation.confirmed is None:
            self._observe_location(folder)
        stack, stock = self.stack(), self.stock()
        auto_fit = self.settings.get(AUTO_FIT_KEY, False)
        if auto_fit != self.auto_fit:
            self.auto_fit = auto_fit
            for column in self.columns:
                if auto_fit:
                    column._queue_fit()
                else:
                    column._cancel_fit()
        self._apply_location_rename()
        if self.needs_location:
            self.needs_location = False
            confirmed = self.navigation.confirmed
            if eligible(confirmed, False, apps_file=self.apps_file):
                saved, self.search_snapshot = self.search_snapshot, None
                if saved is None or not _same_file(confirmed, saved.path[-1]):
                    keep, path = reconcile_chain(self._directories(), confirmed)
                    saved = self.history.take_snapshot(confirmed, in_chain=bool(keep))
                if saved is not None:
                    self._restore_snapshot(saved)
                else:
                    self._set_chain(keep, path)
                    self.active = self.columns[-1]
                self.typed = ''
                self.columns[-1].set_path(None)
                self._reveal(self.active.widget)
                self.reveal_offset = saved.offset if saved is not None else None
                # Stock moves focus to its view on every navigation, which the guarded box refuses.
                self.needs_focus = True
        if stack.get_visible_child() != self.page:
            if self.stock_can_focus is None:
                self.stock_can_focus = stock.get_can_focus()
                stock.set_can_focus(False)
            stack.set_visible_child(self.page)
            self.needs_focus = True
        if self.actions is not None and self.columns and self.selected and self.page.get_mapped():
            self._sync_selection_reveal()
        self._sync_preview()
        if self.actions is not None:
            self.actions.sync()
        if self.needs_focus and self.selected and self.page.get_mapped():
            self.needs_focus = False
            self._focus(claim=True)

    def _sync_selection_reveal(self):
        column = self.columns[-1]
        if not self.selection_reveal_pending:
            if self.needs_focus:
                column._queue_reveal()
            return
        location = self.navigation.confirmed
        names = self.actions.stock_selection(location)
        if names is None:
            return
        self.location_load = None
        previous, self.previous_location = self.previous_location, None
        saved, self.search_reveal_names = self.search_reveal_names, None
        self.selection_reveal_pending = False
        # An action can leave the slot in an ancestor. Its stock selection belongs to that folder.
        names = (names or saved) if _same_file(location, column.directory) else saved
        if names:
            column.reveal(column.directory, names, previous, keep_chain=saved is not None)

    def _cancel_selection_reveal(self):
        self.selection_reveal_pending = False
        self.previous_location = self.search_reveal_names = None
        for column in self.columns:
            column.pending_reveal = None

    def _request_selection_reveal(self, previous=None, *, search_names=None):
        self._cancel_selection_reveal()
        self.selection_reveal_pending = True
        self.previous_location = previous
        self.search_reveal_names = search_names

    def _directories(self):
        return tuple(column.directory for column in self.columns)

    def action_snapshot(self):
        if self.columns and (saved := self._snapshot_for(self.columns[-1].directory)) is not None:
            return replace(saved, from_action=True)
        return None

    def _snapshot_for(self, location):
        if self.page is None:
            return None
        path = self._directories()
        index = next((i for i, directory in enumerate(path) if _same_file(location, directory)), None)
        if index is None:
            return None
        deepest = self.columns[-1]
        if index + 1 < len(path):
            names = (path[index + 1].get_basename(),)
        elif deepest.rename_names is not None:
            names = tuple(deepest.rename_names)
        elif deepest.pending_reveal is not None:
            names = tuple(deepest.pending_reveal[0])
        elif self.selection_reveal_pending and self.search_reveal_names is not None:
            names = self.search_reveal_names
        else:
            names = tuple(info.get_name() for info in deepest.selected())
        active_index = self.columns.index(self.active) if self.active in self.columns else len(path) - 1
        offset = self.reveal_offset
        if offset is None:
            offset = self.scroller.get_hadjustment().get_value()
        return _ColumnSnapshot(path[:index + 1], min(active_index, index), names, offset)

    def _restore_snapshot(self, saved):
        keep = 0
        if saved.from_action:
            for column, directory in zip(self.columns, saved.path):
                if not column.directory.equal(directory):
                    break
                keep += 1
        self._set_chain(keep, saved.path)
        self.active = (self.columns[saved.active_index]
                       if saved.active_index < len(self.columns) else self.columns[-1])
        self._request_selection_reveal(search_names=saved.names)

    def set_widths(self, chars, *, persist=False):
        chars = _clamp_width(chars)
        for frame in self._column_frames():
            frame.resize_column(chars)
        if persist:
            self.settings.set(WIDTH_KEY, chars)

    def _column_frames(self):
        yield from (column.widget for column in self.columns)
        if self.unreadable is not None:
            yield self.unreadable.widget

    def fit_columns(self, *, equally=False):
        fits = [(frame, frame.fit_width()) for frame in self._column_frames()]
        if fits and equally:
            self.set_widths(max(width for _frame, width in fits), persist=True)
        else:
            for frame, width in fits:
                frame.resize_column(width)

    def reset_widths(self):
        for frame in self._column_frames():
            frame.width_chars = DEFAULT_WIDTH_CHARS
            frame.manual_width = False
        self.settings.set(WIDTH_KEY, DEFAULT_WIDTH_CHARS)
        if self.auto_fit:
            for column in self.columns:
                column._queue_fit()

    def _preview_fit_names(self):
        column = self.search_preview_column or self.active
        names = (_display_name(info) for info in column.selected()) if column is not None else ()
        gutter = self.preview.body.get_margin_start() + self.preview.body.get_margin_end()
        return names, gutter + _HANDLE_WIDTH

    def _set_chain(self, keep, path):
        self._remove_unreadable()
        dropped = self.columns[keep:]
        del self.columns[keep:]
        if any(column in dropped for column in self.rename_scroll_columns):
            self.rename_scroll_columns = ()
            self.reveal_offset = None
        if self.active in dropped:
            self.active = None
        if self.search_preview_column in dropped:
            self.search_preview_column = None
        for column in reversed(dropped):
            # Park first. Stopping the column drops its rows, and GTK keeps a dropped row as the
            # window focus, outside the frame, until it moves focus itself on the next frame.
            self._park_focus(column.widget)
            column.stop()
            self.strip.remove(column.widget)
        for directory in path[keep:]:
            column = _Column(directory, self)
            self.strip.insert_child_after(column.widget, self.columns[-1].widget if self.columns else None)
            self.columns.append(column)
        for column, child in zip(self.columns, self.columns[1:]):
            if column.path_name != child.directory.get_basename():
                column.set_path(child.directory)

    def _remap_saved_rename(self, old, new):
        self.history.remap_rename(old, new)
        if self.search_snapshot is not None:
            self.search_snapshot = self.search_snapshot.renamed(old, new)
        if (saved := self.navigation.sent_snapshot) is not None:
            self.navigation.sent_snapshot = saved.renamed(old, new)

    def child_renamed(self, old, new):
        confirmed = self.rename_confirmation or self.navigation.confirmed
        self.rename_confirmation = renamed_location(confirmed, old, new) or self.rename_confirmation
        self._remap_saved_rename(old, new)
        self._rename_chain(old, new)

    def _apply_location_rename(self):
        if self.location_rename is not None:
            rename, self.location_rename = self.location_rename, None
            self._rename_chain(*rename)

    def _rename_chain(self, old, new):
        navigation = self.navigation
        navigation.target = renamed_location(navigation.target, old, new) or navigation.target
        navigation.sent = renamed_location(navigation.sent, old, new) or navigation.sent
        directories = self._directories()
        path = renamed_chain(directories, old, new)
        if path is None:
            return
        saved = self._snapshot_for(directories[-1])
        keep = next(i for i, (before, after) in enumerate(zip(directories, path)) if not before.equal(after))
        widths = [(column.widget.width_chars, column.widget.manual_width) for column in self.columns[keep:]]
        preview_index = (self.columns.index(self.search_preview_column)
                         if self.search_preview_column in self.columns else None)
        self._cancel_selection_reveal()
        self._set_chain(keep, path)
        for column, (width, manual) in zip(self.columns[keep:], widths):
            column.widget.width_chars, column.widget.manual_width = width, manual
        self.active = self.columns[saved.active_index]
        if preview_index is not None:
            self.search_preview_column = self.columns[preview_index]
        if saved.names:
            self.columns[-1].reveal(path[-1], saved.names, None, renamed=True)
        self._reveal(self.active.widget)
        self.reveal_offset = saved.offset
        self.rename_scroll_columns = tuple(self.columns[keep:])
        self.needs_focus |= saved.active_index >= keep
        self.queue()

    def _remove_unreadable(self):
        if self.unreadable is not None:
            self.unreadable.stop()
            self._remove(self.unreadable.widget)
            self.unreadable = None

    def _remove(self, widget):
        self._park_focus(widget)
        self.strip.remove(widget)

    def _park_focus(self, widget):
        root = self.page.get_root()
        focus = root.get_focus() if root is not None else None
        if focus is not None and (focus == widget or focus.is_ancestor(widget)):
            # After the focused widget goes away, GTK moves focus to the first widget in the window
            # on the next frame. Park it on the page until the active column can take it.
            self.page.grab_focus()
            self._queue_focus()

    @guarded
    def _location_changed(self, slot, _prop):
        # Files follows a renamed folder by setting the location with no load
        # (nautilus-window-slot.c viewed_file_changed_callback). Every navigation
        # raises allow-stop before its location (begin_location_change).
        followed = _slot_idle(slot)
        self._observe_location(slot.get_property(ui.LOCATION), followed=followed)
        self.queue()

    def _observe_location(self, location, *, followed=False):
        previous = self.navigation.confirmed
        if not _same_file(location, previous):
            self._apply_location_rename()
        if _same_file(location, self.rename_confirmation):
            # A rename confirmation is the same history step, with any newer intent still queued.
            self.navigation.observe(location, renamed=True)
            self.needs_location = not self.columns
            if not _same_file(location, previous):
                self.location_load = location
            return
        if self.rename_confirmation is not None and _same_file(location, previous):
            return
        if followed and (rename := self._followed_rename(location, previous)):
            # The same history step, as when the column reports the rename first.
            self.navigation.observe(location, renamed=True)
            self._confirm_location_rename(location, *rename)
            return
        saved = self.navigation.sent_snapshot
        own = self.navigation.observe(location)
        self._accept_location(location, previous, own, action_snapshot=saved if own else None)

    def _followed_rename(self, location, previous):
        if _same_file(location, self.navigation.sent) or not eligible(location, False, apps_file=self.apps_file):
            return None
        chain = self._directories()
        if not chain and self.search_snapshot is not None and self.history.current is not None:
            chain, previous = self.search_snapshot.path, self.history.current.location
        rename = _location_rename(chain, previous, location)
        if rename is not None and self.columns:
            index = next(i for i, directory in enumerate(chain) if directory.equal(rename[0]))
            # A folder that the parent column already lists was there before: Files moved the
            # open folder into it, which is not a rename.
            if index and rename[1].get_basename() in self.columns[index - 1].directory_list.infos:
                return None
        return rename

    def _confirm_location_rename(self, location, old, new):
        self._remap_saved_rename(old, new)
        self.location_rename = (old, new) if self.columns else None
        self.rename_confirmation = self.location_load = location
        self.needs_location = not self.columns

    def _accept_location(self, location, previous, own, *, action_snapshot=None):
        self.rename_confirmation = self.location_rename = None
        self.history.observe(location, own, self._snapshot_for, action_snapshot=action_snapshot)
        if own:
            # Selection already reconciled the chain. It may now contain newer local intent.
            self._cancel_selection_reveal()
        else:
            self.needs_location = True
            if _same_file(previous, location):
                return
            self._request_selection_reveal(previous)
        # Nautilus updates the slot location before thawing the Files view's loading notify.
        # The location notification has already decided whether to read this load's selection.
        self.location_load = location

    @guarded
    def stock_loading_changed(self, view, _prop):
        if _same_file(self.location_load, view.get_property(ui.LOCATION)):
            self.location_load = None
        elif view.get_property('loading'):
            # An equal-location reload has no slot location notification.
            self._request_selection_reveal(search_names=self.search_reveal_names)
        self.queue()

    def stock_selection_changed(self):
        self._request_selection_reveal(search_names=self.search_reveal_names)
        self.queue()

    def _open_location(self, target):
        slot = self.slot()
        if (slot is None or self.stack().get_visible_child() != self.page
                or not self.settings.get(ENABLED_KEY) or not self.settings.get(ACTIVE_KEY)
                or slot.get_property(ui.SEARCH_VISIBLE)):
            return False
        if (_same_file(slot.get_property(ui.LOCATION), self.navigation.confirmed)
                and slot.activate_action(ui.OPEN_LOCATION, GLib.Variant('s', target.get_uri()))):
            return True
        # Files may already have a pending stock navigation.
        self.needs_location = True
        self.queue()
        return False

    @guarded
    def _mapped(self, _page):
        # The tab view and the stack still move focus themselves after mapping the page.
        self.needs_focus = True
        self._reveal(self.reveal_target)
        self.queue()

    @guarded
    def _hidden_changed(self, settings, _key):
        hidden = settings.get_boolean('show-hidden')
        for column in self.columns:
            column.set_hidden(hidden)

    def _focus(self, claim=False):
        """Keep focus in the active column while this page shows in the selected tab.

        Focus that is nowhere or parked on the page always belongs to the active column. A claim
        (page shown, tab selected, chain rebuilt, column entered with a key) also takes it from
        any other widget, except a popup or text that is being typed.
        """
        if not self.selected or self.page is None or not self.page.get_mapped():
            return
        focus = self.page.get_root().get_focus()
        view = self.active.list_view if self.active is not None else None
        if focus is not None and focus != self.page:
            if not claim or not ui.focus_can_move(focus):
                return
            if view is not None and (focus == view or focus.is_ancestor(view)):
                return
        if view is None or not view.get_mapped():
            # The column is still loading, or it failed. Its list maps once it has rows.
            self.page.grab_focus()
            return
        model = self.active.selection
        if model.get_n_items():
            selected = model.get_selection()
            # Set GTK's focus position before grabbing focus into the list.
            view.scroll_to(0 if selected.is_empty() else selected.get_minimum(), Gtk.ListScrollFlags.FOCUS, None)
        view.grab_focus()

    def _queue_focus(self):
        if not self.focus_idle:
            self.focus_idle = GLib.idle_add(self._focus_parked)

    @guarded
    def _focus_parked(self):
        self.focus_idle = 0
        self._focus()
        return GLib.SOURCE_REMOVE

    def column_mapped(self, column):
        if column is self.active:
            # Leave the map handler first.
            self._queue_focus()

    def column_loading_changed(self, column):
        if column in self.rename_scroll_columns:
            self._reveal(self.reveal_target)

    def column_focused(self, column):
        if column in self.columns and column is not self.active and self.selected:
            previous, self.active = self.active, column
            self.search_preview_column = None
            self.typed = ''
            if previous is not None and previous.path_name is None:
                previous.set_path(None)
            self._sync_preview()
            self._reveal(column.widget)
            if self.actions is not None:
                self.queue()

    def selection_revealed(self, column, *, keep_chain=False, renamed=False):
        selected = column.selected()
        if not keep_chain:
            self.selection_changed(column, selected, revealed=True)
        elif (not renamed and len(selected) == 1 and _is_folder(selected[0])
              and not self.settings.get(OPEN_FOLDERS_DOUBLE_CLICK_KEY, False)):
            self.selection_changed(column, selected, open_folder=True, revealed=True, keep_active=True)
        else:
            self.search_preview_column = column if selected and column is not self.active else None
            self._sync_preview()
            self.queue()

    def selection_changed(self, column, selected, *, open_folder=False, revealed=False, model_only=False,
                          keep_active=False):
        if column not in self.columns or not self.selected or not self.page.get_mapped():
            return
        if model_only:
            if (not self.selection_reveal_pending and self.columns[-1].pending_reveal is None
                    and column in (self.active, self.search_preview_column)):
                self._sync_preview()
            self.queue()
            return
        if not revealed:
            self._cancel_selection_reveal()
        if column is not self.active and not keep_active:
            if not selected:
                if column is self.search_preview_column:
                    self.search_preview_column = None
                    self._sync_preview()
                return
            self.column_focused(column)
        self.search_preview_column = None
        index = self.columns.index(column)
        directory = column.directory
        if (len(selected) == 1 and _is_folder(selected[0])
                and (open_folder or not self.settings.get(OPEN_FOLDERS_DOUBLE_CLICK_KEY, False))):
            child = directory.get_child(selected[0].get_name())
            if _can_read(selected[0]):
                keep, path = reconcile_chain(self._directories(), child, own=True)
                self._set_chain(keep, path)
                if self.active is None:
                    self.active = self.columns[-1]
                self.navigation.request(child)
                target = self.columns[-1].widget
            else:
                self._set_chain(index + 1, self._directories()[:index + 1])
                self.navigation.cancel()
                self.unreadable = _Column(child, self, readable=False)
                self.strip.insert_child_after(self.unreadable.widget, column.widget)
                target = self.unreadable.widget
        else:
            target = column.widget
            # An earlier column stays open as a paste destination while a file transfer is available.
            if (revealed or index == len(self.columns) - 1
                    or not (self.clipboard_has_files
                            or (self.actions is not None and self.actions.pending_clipboard_write() is not None))):
                self._set_chain(index + 1, self._directories()[:index + 1])
                self.navigation.request(directory)
        self._sync_preview()
        self._reveal(self.active.widget if keep_active else target)
        if self.actions is not None:
            self.queue()

    def _enter_folder(self, column, info):
        child = column.directory.get_child(info.get_name())
        index = self.columns.index(column) + 1
        if index >= len(self.columns) or not self.columns[index].directory.equal(child):
            column.set_path(child)
            self.selection_changed(column, (info,), open_folder=True)
        if column in self.columns:
            if index < len(self.columns):
                following = self.columns[index]
                self.column_focused(following)
                self._focus(claim=True)

    def activate(self, column, info):
        if _is_folder(info):
            self._enter_folder(column, info)
        else:
            column.flush_selection()
            if column in self.columns:
                self._open_file(column.directory.get_child(info.get_name()), column)

    def _open_file(self, file, column=None):
        column = column or self.search_preview_column or self.active
        if column is not None:
            infos, files, _ = column.operation_selection()
            to_open = tuple(child for info, child in zip(infos, files) if not _is_folder(info))
            selected = any(child.get_uri() == file.get_uri() for child in to_open)
            self.actions.open_files(column, to_open if selected else (file,), files)

    def launch_open_fallback(self, uris):
        global _open_fallback_logged
        if not _open_fallback_logged:
            _open_fallback_logged = True
            logging.getLogger(__name__).debug('Stock Open unavailable, launching the default application')
        context = self.page.get_display().get_app_launch_context()
        for uri in uris:
            Gio.AppInfo.launch_default_for_uri_async(uri, context, None, self._launched)

    @staticmethod
    @guarded
    def _launched(_app, result):
        Gio.AppInfo.launch_default_for_uri_finish(result)

    @guarded
    def operation_shortcut(self, _widget, _args, name):
        column = self.active
        if column is None or not self.selected or not self.page.get_mapped():
            return False
        focus = self.page.get_root().get_focus()
        view = column.list_view
        if focus not in (None, self.page, view) and (view is None or not focus.is_ancestor(view)):
            return False
        if not ui.focus_can_move(focus):
            return False
        self.actions.perform(column, name)
        return True

    def file_operations(self):
        if self.operations is None:
            self.operations = FileOperations(self.page.get_root())
        return self.operations

    @guarded
    def _key_pressed(self, _controller, key, _code, state):
        if state & _SHORTCUT_MODIFIERS or self.active is None:
            return False
        column = self.active
        char = chr(Gdk.keyval_to_unicode(key))
        focus = self.page.get_root().get_focus()
        if (focus is not None and focus not in (self.page, column.list_view)
                and not focus.is_ancestor(column.list_view)):
            if not ui.focus_can_move(focus):
                return False
            # Let the preview handle arrows and button activation, while keeping typed text
            # away from the window's stock type-to-search controller.
            return char.isprintable() and not (key == Gdk.KEY_space and isinstance(focus, Gtk.Button))
        model = column.selection
        selected = model.get_selection()
        count = selected.get_size()
        position = selected.get_nth(0) if count else None
        if key in (Gdk.KEY_Left, Gdk.KEY_Right, Gdk.KEY_KP_Left, Gdk.KEY_KP_Right):
            backward = key in (Gdk.KEY_Left, Gdk.KEY_KP_Left)
            if self.page.get_direction() == Gtk.TextDirection.RTL:
                backward = not backward
            if backward:
                index = self.columns.index(column)
                if index:
                    self.column_focused(self.columns[index - 1])
                    self._focus(claim=True)
            elif count == 1 and _is_folder(info := model.get_item(position)):
                self._enter_folder(column, info)
        elif key in (Gdk.KEY_Up, Gdk.KEY_Down, Gdk.KEY_KP_Up, Gdk.KEY_KP_Down):
            if state & Gdk.ModifierType.SHIFT_MASK:
                return False
            size = model.get_n_items()
            if size:
                up = key in (Gdk.KEY_Up, Gdk.KEY_KP_Up)
                if position is None:
                    position = size - 1 if up else 0
                else:
                    if not up:
                        position = selected.get_nth(count - 1)
                    position = min(size - 1, max(0, position + (-1 if up else 1)))
                column.select(position, focus=True)
        else:
            if not char.isprintable():
                return False
            now = GLib.get_monotonic_time()
            self.typed = (self.typed if now - self.typed_at < GLib.USEC_PER_SEC else '') + char
            self.typed_at = now
            prefix = normalize('NFC', self.typed.casefold())
            for index, info in enumerate(model):
                if normalize('NFC', _display_name(info).casefold()).startswith(prefix):
                    column.select(index, focus=True)
                    break
            return True
        self.typed = ''
        return True

    def _sync_preview(self):
        show = bool(self.columns) and self.settings.get(PREVIEW_KEY, True)
        frame = self.preview_frame
        if not show and frame.get_visible():
            self._park_focus(frame)
        frame.set_visible(show)
        if not show:
            self.preview.stop()
            return
        if frame.drag_width is None:
            frame.width_chars = self.settings.get(PREVIEW_WIDTH_KEY, _DEFAULT_PREVIEW_WIDTH_CHARS)
        if not self.page.get_layout_manager().dock_width:
            self.preview.stop()
            return

        column = self.search_preview_column or self.active
        if column is not None:
            selected = column.selected()
            if (len(selected) == 1 and _is_folder(selected[0])
                    and (column is not self.columns[-1] or self.unreadable is not None
                         or not self.settings.get(OPEN_FOLDERS_DOUBLE_CLICK_KEY, False))):
                selected = ()
            if selected:
                directory = column.directory
                self.preview.update(directory, tuple(directory.get_child(info.get_name()) for info in selected))
                return
        deepest = self.unreadable or self.columns[-1]
        self.preview.update(deepest.directory, (), unreadable=self.unreadable is not None)

    def _dock_width_changed(self, visibility_changed, focus_lost):
        if focus_lost:
            self._queue_focus()
        if visibility_changed:
            self._sync_preview()
        if self.preview is not None:
            self.preview.resize_pdf()
        if self.columns:
            self._reveal((self.active or self.columns[-1]).widget)

    def _reveal(self, widget):
        if widget is not None:
            if widget != self.reveal_target:
                self.reveal_offset = None
                self.rename_scroll_columns = ()
            self.reveal_target = widget
            if self.reveal_idle:
                # That scroll follows a layout from before this target, which may be new.
                GLib.source_remove(self.reveal_idle)
                self.reveal_idle = 0
            if not self.reveal_tick:
                self.reveal_tick = self.page.add_tick_callback(self._reveal_on_tick)

    @guarded
    def _reveal_on_tick(self, _page, _clock):
        self.reveal_tick = 0
        # GTK runs tick callbacks before layout. Scroll once the new column has its bounds.
        self.reveal_idle = GLib.idle_add(self._scroll_to_target)
        return GLib.SOURCE_REMOVE

    @guarded
    def _scroll_to_target(self):
        self.reveal_idle = 0
        target = self.reveal_target
        if target is None or target.get_parent() != self.strip:
            self.reveal_target = self.reveal_offset = None
            self.rename_scroll_columns = ()
            return GLib.SOURCE_REMOVE
        if not target.get_mapped():
            # The next page map queues a fresh tick for this target and offset.
            return GLib.SOURCE_REMOVE
        # A rebuilt frame maps before its list. Keep the saved offset through the later
        # allocations and focus changes as the replacement lists finish loading.
        if any(column.directory_list.loading or column.filtered.get_pending() or column.sorted.get_pending()
               for column in self.rename_scroll_columns):
            return GLib.SOURCE_REMOVE
        restoring_rename = bool(self.rename_scroll_columns)
        self.rename_scroll_columns = ()
        self.reveal_target = None
        offset, self.reveal_offset = self.reveal_offset, None
        if offset is not None:
            adjustment = self.scroller.get_hadjustment()
            page_size = adjustment.get_page_size()
            limit = adjustment.get_upper() - page_size
            if restoring_rename:
                # Strip coordinates are independent of the scroll position. Restore and
                # reveal in one adjustment update, which also stops any old GTK animation.
                valid, bounds = target.compute_bounds(self.strip)
                if valid:
                    left = bounds.get_x()
                    right = left + bounds.get_width()
                    low, high = sorted((left, right - page_size))
                    offset = min(high, max(offset, low))
                    adjustment.set_value(max(adjustment.get_lower(), min(offset, limit)))
                    return GLib.SOURCE_REMOVE
            value = max(adjustment.get_lower(), min(offset, limit))
            if value != adjustment.get_value():
                adjustment.set_value(value)
                # Viewport.scroll_to reads bounds from before the adjustment until the next layout.
                self._reveal(target)
                return GLib.SOURCE_REMOVE
        scroll = Gtk.ScrollInfo()
        scroll.set_enable_vertical(False)
        self.viewport.scroll_to(target, scroll)
        return GLib.SOURCE_REMOVE

    def _restore_stock(self):
        stock, stack = self.stock(), self.stack()
        if stock is not None and self.stock_can_focus is not None:
            stock.set_can_focus(self.stock_can_focus)
        self.stock_can_focus = None
        if stock is not None and stack is not None and stack.get_visible_child() == self.page:
            stack.set_visible_child(stock)

    def _suspend(self):
        current = self.history.current
        if current is not None and (saved := self._snapshot_for(current.location)) is not None:
            # A sync can suspend before the location notification classifies the step it leaves.
            current.snapshot = saved
        self._cancel_selection_reveal()
        self.location_load = None
        self.location_rename = self.rename_confirmation = None
        self.navigation.cancel()
        self.navigation.sent = self.navigation.sent_snapshot = self.navigation.confirmed = None
        if self.page is None:
            return
        if self.actions is not None:
            self.actions.suspend()
        self.needs_location = self.needs_focus = True
        self.typed = ''
        self.active = None
        self._set_chain(0, ())
        self._sync_preview()
        self.page.get_layout_manager().reset()
        if self.focus_idle:
            GLib.source_remove(self.focus_idle)
            self.focus_idle = 0
        if self.reveal_tick:
            self.page.remove_tick_callback(self.reveal_tick)
            self.reveal_tick = 0
        if self.reveal_idle:
            GLib.source_remove(self.reveal_idle)
            self.reveal_idle = 0
        self.reveal_target = self.reveal_offset = None
        self.rename_scroll_columns = ()
        self._restore_stock()

    def stop(self):
        self.search_snapshot = None
        self.history = _ColumnHistory()
        self.signals.clear()
        self._cancel_clipboard_read()
        self.cut_uris = frozenset()
        self.clipboard_has_files = False
        self.clipboard_payload = None
        if self.operations is not None:
            self.operations.stop()
            self.operations = None
        self._suspend()
        if self.page is not None:
            self.preview_frame.stop()
            if self.actions is not None:
                self.actions.stop()
                self.actions = None
            if self.keys is not None:
                self.page.remove_controller(self.keys)
                self.keys = None
            stack = self.stack()
            if stack is not None and self.page.get_parent() == stack:
                stack.remove(self.page)
        self.page = self.stack = self.stock = self.slot = None
        self.hidden = self.preview = self.preview_frame = None
        self.scroller = self.viewport = self.strip = None
