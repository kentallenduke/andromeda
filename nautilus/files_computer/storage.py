import os

import gi

gi.require_version('Adw', '1')
gi.require_version('Gtk', '4.0')
from gi.repository import Adw, Gio, GLib, Gtk, Pango

from .apps import APPS_TITLE, AppsPage
from .callbacks import Signals, guarded, log_once
from .drives import Drive, DriveModel, DriveTarget, SHOW_SYSTEM_KEY, USAGE_OFFSETS, group_drives, os_name
from .helper_client import shared_helper
from .loader import loader
from .settings import ENABLED_KEY
from .space_map import SPACE_MAP_TITLE, SpaceMapPage, start_directory
from .storage_scan import SYSTEM_FLATPAK

STORAGE_ACTION = 'andromeda-storage'
CALCULATING = 'Calculating…'
UNAVAILABLE = 'Unavailable'
CATEGORIES = (APPS_TITLE, 'Downloads', 'Trash', 'Caches', 'Other', 'Free')
HOME_CATEGORIES = {'apps', 'downloads', 'caches'}
THUMBNAILS = 'Clear thumbnail cache'
RUNTIMES = 'Remove unused runtimes'
EMPTY_TRASH = 'Empty Trash'

# The stock offsets use warning/accent/success. Storage uses accent/warning/error.
USAGE_STYLE = '''
levelbar.andromeda-drive-usage > trough > block.low { background-color: var(--accent-bg-color); }
levelbar.andromeda-drive-usage > trough > block.high { background-color: var(--warning-bg-color); }
levelbar.andromeda-drive-usage > trough > block.full { background-color: var(--error-bg-color); }
'''


def _usage_bar():
    bar = Gtk.LevelBar(min_value=0, max_value=1, visible=False)
    bar.add_css_class('andromeda-drive-usage')
    for name, value in USAGE_OFFSETS:
        bar.add_offset_value(name, value)
    return bar


def storage_available(drive):
    return drive.swap is not None or (drive.mounted and bool(drive.uri))


def _level(fraction):
    return min(1, max(0, fraction))


class StorageDialog(Adw.Dialog):
    __gtype_name__ = 'AndromedaStorageDialog'

    def __init__(self, parent, drive, usage, settings):
        super().__init__(title=drive.name, content_width=550, content_height=650)
        self._drive = drive
        self._usage = usage
        self._sizes = {}
        self._refs = []
        self._home_drive = False
        self._busy = False
        self._refreshing = self._refresh_again = False
        self._trash_monitor = None
        self._requests = set()
        self._helper = shared_helper()
        self._lifetime = Gio.Cancellable()
        self._usage_cancel = None
        self._settings = settings
        self._system_cleanup = None
        self._signals = Signals()

        self._css = Gtk.CssProvider()
        self._css.load_from_string(USAGE_STYLE)
        self._display = parent.get_display()
        Gtk.StyleContext.add_provider_for_display(self._display, self._css, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION)
        self._signals.connect(self, 'closed', self._closed)

        self._bar = _usage_bar()
        self._caption = Gtk.Label(label=CALCULATING, xalign=0, wrap=True)
        self._caption.add_css_class('dim-label')
        header = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=6)
        header.append(self._bar)
        header.append(self._caption)

        storage = Adw.PreferencesGroup(title='Storage')
        self._categories = {}
        for title in CATEGORIES:
            key = title.lower()
            row = Adw.ActionRow(title=title, subtitle=CALCULATING, visible=key not in HOME_CATEGORIES)
            bar = Gtk.LevelBar(min_value=0, max_value=1, width_request=72, valign=Gtk.Align.CENTER, visible=False)
            row.add_suffix(bar)
            if title == APPS_TITLE:
                row.set_activatable(True)
                row.add_suffix(Gtk.Image.new_from_icon_name('go-next-symbolic'))
                self._signals.connect(row, 'activated', self._open_apps)
            storage.add(row)
            self._categories[key] = row, bar

        self._cleanup = Adw.PreferencesGroup(title='Free up space', visible=False)
        self._actions = {}
        for title, verb in ((EMPTY_TRASH, 'Empty'), (THUMBNAILS, 'Clear'), (RUNTIMES, 'Remove')):
            row = Adw.ActionRow(title=title, subtitle=CALCULATING, visible=False)
            button = Gtk.Button(label=verb, valign=Gtk.Align.CENTER, sensitive=False)
            button.update_property([Gtk.AccessibleProperty.LABEL], [title])
            self._signals.connect(button, 'clicked', self._confirm, title)
            row.add_suffix(button)
            self._cleanup.add(row)
            self._actions[title] = row, button
        self._amounts = {}

        space_map = Adw.PreferencesGroup(visible=bool(drive.path))
        self._space_map = Adw.ActionRow(title=SPACE_MAP_TITLE, activatable=True, sensitive=False)
        self._space_map.add_suffix(Gtk.Image.new_from_icon_name('go-next-symbolic'))
        self._signals.connect(self._space_map, 'activated', self._open_space_map)
        space_map.add(self._space_map)

        sections = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=24,
                           margin_top=24, margin_bottom=24, margin_start=24, margin_end=24)
        for section in (header, storage, self._cleanup, space_map):
            sections.append(section)
        clamp = Adw.Clamp(child=sections, maximum_size=560, unit=Adw.LengthUnit.SP)
        scroll = Gtk.ScrolledWindow(hscrollbar_policy=Gtk.PolicyType.NEVER, child=clamp)
        self._toasts = Adw.ToastOverlay(child=scroll)
        toolbar = Adw.ToolbarView(content=self._toasts)
        toolbar.add_top_bar(Adw.HeaderBar())
        self._navigation = Adw.NavigationView()
        self._navigation.add(Adw.NavigationPage(title=drive.name, child=toolbar))
        self._signals.connect(self._navigation, 'popped', self._page_popped)
        self.set_child(self._navigation)
        if usage is not None:
            self._show_usage(usage)
        self._enabled_handler = settings.connect_changed(ENABLED_KEY, self._enabled_changed)
        loader.connect(self._loader_changed)

    @guarded
    def _closed(self, _dialog):
        if self._lifetime.is_cancelled():
            return
        self._settings.disconnect(self._enabled_handler)
        loader.disconnect(self._loader_changed)
        self._signals.clear()
        self._lifetime.cancel()
        if self._system_cleanup is not None:
            self._system_cleanup.force_exit()
            self._system_cleanup = None
        for page in self._navigation.get_navigation_stack():
            self._page_popped(self._navigation, page)
        if self._usage_cancel is not None:
            self._usage_cancel.cancel()
        for request_id in self._requests:
            self._helper.cancel(request_id)
        self._requests.clear()
        if self._trash_monitor is not None:
            monitor, handler = self._trash_monitor
            monitor.disconnect(handler)
            monitor.cancel()
            self._trash_monitor = None
        Gtk.StyleContext.remove_provider_for_display(self._display, self._css)

    def _loader_changed(self, active):
        if not active and not self._lifetime.is_cancelled():
            self._closed(self)
            self.force_close()

    @guarded
    def _enabled_changed(self, *_args):
        self._loader_changed(self._settings.get(ENABLED_KEY, False))

    @guarded
    def _open_apps(self, _row):
        if self._home_drive:
            self._push_apps()

    def _push_apps(self):
        page = AppsPage(self._helper)
        self._navigation.push(page)
        page.start()

    @guarded
    def _open_space_map(self, _row):
        if self._space_map.get_sensitive():
            path = start_directory(self._drive.path, GLib.get_home_dir(), self._home_drive)
            self._push_map(path, SPACE_MAP_TITLE)

    def _push_map(self, path, title):
        page = SpaceMapPage(path, title, self._helper, self._push_map, self._show_file)
        self._navigation.push(page)
        page.start()

    def _page_popped(self, _navigation, page):
        if isinstance(page, (AppsPage, SpaceMapPage)):
            page.cancel()

    def _show_file(self, uri, toasts):
        def failed():
            toasts.add_toast(Adw.Toast.new('Could not show the file in Files'))

        @guarded
        def ready(connection, result):
            try:
                connection.call_finish(result)
            except GLib.Error:
                if not self._lifetime.is_cancelled():
                    failed()
            else:
                if not self._lifetime.is_cancelled():
                    self.close()

        app = Gio.Application.get_default()
        connection = app.get_dbus_connection() if app is not None else None
        if connection is None:
            failed()
            return
        connection.call('org.freedesktop.FileManager1', '/org/freedesktop/FileManager1',
                        'org.freedesktop.FileManager1', 'ShowItems', GLib.Variant('(ass)', ([uri], '')),
                        None, Gio.DBusCallFlags.NONE, -1, self._lifetime, ready)

    def _request(self, operation, callback, **parameters):
        request_id = None
        finished = False

        @guarded
        def received(reply):
            nonlocal finished
            if reply is None or 'category' not in reply:
                finished = True
                self._requests.discard(request_id)
            if not self._lifetime.is_cancelled():
                callback(reply)

        request_id = self._helper.request(operation, received, **parameters)
        if request_id is None:
            received(None)
        elif not finished:
            self._requests.add(request_id)

    def _refresh(self):
        if self._refreshing:
            self._refresh_again = True
            return
        drive = self._drive
        if drive.swap is not None:
            self._show_usage(drive.swap)
            self._show_nonlocal_categories(drive.swap)
            return

        if self._usage_cancel is not None:
            self._usage_cancel.cancel()
        self._usage_cancel = Gio.Cancellable()
        DriveModel.query_usage(DriveTarget(drive), self._usage_cancel, self._usage_ready)
        if drive.path:
            self._refreshing = True
            self._request('storage', self._storage_ready, mount=drive.path, home=GLib.get_home_dir())

    @guarded
    def _usage_ready(self, usage):
        self._show_usage(usage)
        if not self._drive.path:
            self._show_nonlocal_categories(usage)

    def _show_nonlocal_categories(self, usage):
        self._show_category('trash', 0 if self._drive.swap is not None else None)
        self._show_category('other', usage.total - usage.free if usage else None)
        self._show_category('free', usage.free if usage else None)

    def _show_usage(self, usage):
        self._usage = usage
        self._bar.set_visible(usage is not None)
        if usage is None:
            self._caption.set_label(UNAVAILABLE)
        else:
            self._bar.set_value(usage.fraction)
            used, total = map(GLib.format_size, (usage.total - usage.free, usage.total))
            self._caption.set_label(f'{used} used of {total}')
        for key in self._sizes:
            self._update_share(key)

    def _update_share(self, key):
        bar = self._categories[key][1]
        size = self._sizes[key]
        total = self._usage.total if self._usage is not None else 0
        bar.set_visible(size is not None and total > 0)
        if size is not None and total > 0:
            bar.set_value(_level(size / total))

    def _show_category(self, key, size):
        self._sizes[key] = size
        self._categories[key][0].set_subtitle(GLib.format_size(size) if size is not None else UNAVAILABLE)
        self._update_share(key)

    def _storage_ready(self, reply):
        key = reply.get('category') if reply is not None else None
        if key in self._categories:
            if key == 'free':
                home_drive = reply['home_drive']
                self._space_map.set_sensitive(True)
                if home_drive != self._home_drive:
                    self._home_drive = home_drive
                    for home_key in HOME_CATEGORIES:
                        self._categories[home_key][0].set_visible(home_drive)
                    for title in (THUMBNAILS, RUNTIMES):
                        if home_drive:
                            self._refresh_cleanup(title)
                        else:
                            self._show_action(title, None)
            size = reply['size']
            self._show_category(key, size)
            if key == 'trash':
                self._show_action(EMPTY_TRASH, size)
            return

        self._refreshing = False
        if not reply or 'error' in reply:
            for key, (row, _bar) in self._categories.items():
                if row.get_visible():
                    self._show_category(key, None)
            self._show_action(EMPTY_TRASH, None)
        if self._refresh_again:
            self._refresh_again = False
            self._refresh()

    def _show_action(self, title, size):
        self._amounts[title] = size
        row, button = self._actions[title]
        row.set_visible(bool(size) if title == EMPTY_TRASH else self._home_drive)
        row.set_subtitle(f'{GLib.format_size(size)} to free' if size is not None else UNAVAILABLE)
        button.set_sensitive(not self._busy and bool(size or (title == RUNTIMES and self._refs)))
        self._cleanup.set_visible(any(row.get_visible() for row, _button in self._actions.values()))

    def _refresh_cleanup(self, title):
        if title == THUMBNAILS:
            def ready(reply):
                self._show_action(title, reply.get('size') if reply else None)

            operation = 'thumbnails-size'
        else:
            self._refs = []

            def ready(reply):
                self._refs = reply.get('refs', []) if reply else []
                total = sum(entry['size'] for entry in self._refs)
                self._show_action(title, total if reply and 'refs' in reply else None)

            operation = 'flatpak-unused'
        self._show_action(title, None)
        self._actions[title][0].set_subtitle(CALCULATING)
        self._request(operation, ready)

    def _set_busy(self, busy):
        self._busy = busy
        self.set_can_close(not busy)
        for title, (_row, button) in self._actions.items():
            button.set_sensitive(not busy and bool(self._amounts.get(title) or (title == RUNTIMES and self._refs)))

    @guarded
    def _confirm(self, button, title):
        if self._busy or not button.get_sensitive():
            return
        refs = tuple(self._refs) if title == RUNTIMES else ()
        size = GLib.format_size(self._amounts[title])
        if title == EMPTY_TRASH:
            body = ('Permanently delete all items in Trash, including items on other drives. '
                    f'This drive can free {size}.')
        elif title == THUMBNAILS:
            body = f'Free {size} by deleting cached thumbnails. Files will recreate thumbnails when needed.'
        else:
            body = f'Free up to {size} by removing these unused Flatpak runtimes and extensions.'
        alert = Adw.AlertDialog(heading=f'{title}?', body=body)
        if refs:
            lines = [f"{entry['ref']} · {entry['installation'].capitalize()} · {GLib.format_size(entry['size'])}"
                     for entry in refs]
            label = Gtk.Label(label='\n'.join(lines), xalign=0, wrap=True, wrap_mode=Pango.WrapMode.WORD_CHAR)
            scroll = Gtk.ScrolledWindow(child=label, hscrollbar_policy=Gtk.PolicyType.NEVER,
                                        max_content_height=230, propagate_natural_height=True)
            alert.set_extra_child(scroll)
        alert.add_response('cancel', 'Cancel')
        alert.add_response('confirm', title)
        alert.set_close_response('cancel')
        alert.set_default_response('cancel')
        alert.set_response_appearance('confirm', Adw.ResponseAppearance.DESTRUCTIVE)

        @guarded
        def chosen(source, result, _data):
            if self._lifetime.is_cancelled() or source.choose_finish(result) != 'confirm':
                return
            self._set_busy(True)
            if title == EMPTY_TRASH:
                self._empty_trash()
            elif title == THUMBNAILS:
                self._request('clear-thumbnails', lambda reply: self._helper_cleanup_done(title, reply))
            else:
                self._remove_runtimes(refs)

        alert.choose(self, self._lifetime, chosen, None)

    def _toast(self, message):
        self._toasts.add_toast(Adw.Toast.new(message))

    def _finished(self, title):
        self._set_busy(False)
        if title == EMPTY_TRASH:
            self._show_action(title, None)
        else:
            self._refresh_cleanup(title)
        self._refresh()

    def _helper_cleanup_done(self, title, reply):
        from .sizes import invalidate_folder_sizes

        invalidate_folder_sizes((os.path.join(GLib.get_home_dir(), '.cache', 'thumbnails'),))
        if not reply or reply.get('done') is not True:
            self._toast('Could not clear the thumbnail cache')
        self._finished(title)

    @guarded
    def _trash_changed(self, *_args):
        if not self._busy:
            self._refresh()

    def _empty_trash(self):
        from .sizes import watch_trash_cleanup

        # EmptyTrash acknowledges the request while Files is still deleting in the background.
        watch_trash_cleanup()
        if self._trash_monitor is None:
            try:
                monitor = Gio.File.new_for_uri('trash:///').monitor_file(Gio.FileMonitorFlags.NONE, self._lifetime)
                self._trash_monitor = monitor, monitor.connect('changed', self._trash_changed)
            except GLib.Error as error:
                log_once(error)

        @guarded
        def ready(connection, result):
            try:
                connection.call_finish(result)
            except GLib.Error:
                if not self._lifetime.is_cancelled():
                    self._toast('Could not empty Trash')
            else:
                watch_trash_cleanup()
            if not self._lifetime.is_cancelled():
                self._finished(EMPTY_TRASH)

        app = Gio.Application.get_default()
        connection = app.get_dbus_connection() if app is not None else None
        if connection is None:
            self._toast('Could not empty Trash')
            self._finished(EMPTY_TRASH)
            return
        name = app.get_application_id()
        connection.call(name, app.get_dbus_object_path() + '/FileOperations2',
                        'org.gnome.Nautilus.FileOperations2', 'EmptyTrash', GLib.Variant('(ba{sv})', (False, {})),
                        None, Gio.DBusCallFlags.NONE, -1, self._lifetime, ready)

    def _remove_runtimes(self, refs):
        from .sizes import invalidate_folder_sizes

        user = [entry['ref'] for entry in refs if entry['installation'] == 'user']
        system = any(entry['installation'] == 'system' for entry in refs)

        def user_done(reply):
            invalidate_folder_sizes((os.path.join(GLib.get_user_data_dir(), 'flatpak'),))
            if not reply or reply.get('done') is not True:
                self._toast('Could not remove unused user runtimes')
            if system:
                self._remove_system_runtimes()
            else:
                self._finished(RUNTIMES)

        if user:
            self._request('flatpak-remove-unused-user', user_done, refs=user)
        else:
            self._remove_system_runtimes()

    def _remove_system_runtimes(self):
        from .sizes import invalidate_folder_sizes

        @guarded
        def ready(process, result):
            self._system_cleanup = None
            try:
                process.wait_check_finish(result)
            except GLib.Error:
                if not self._lifetime.is_cancelled():
                    self._toast('Could not remove unused system runtimes')
            invalidate_folder_sizes((SYSTEM_FLATPAK,))
            if not self._lifetime.is_cancelled():
                self._finished(RUNTIMES)

        try:
            process = self._system_cleanup = Gio.Subprocess.new(
                ['flatpak', 'uninstall', '--unused', '--system', '-y'],
                Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE)
            process.wait_check_async(None, ready)
        except GLib.Error:
            self._toast('Could not remove unused system runtimes')
            self._finished(RUNTIMES)


def present_storage(parent, drive, usage=None, *, settings, initial_page=None):
    if not loader.active or not settings.get(ENABLED_KEY, False):
        return
    dialog = StorageDialog(parent, drive, usage, settings)
    if initial_page == 'apps':
        dialog._push_apps()
    dialog.present(parent)
    dialog._refresh()


class StorageAction:
    def __init__(self, app, settings):
        self._app = app
        self._settings = settings
        self._pending = set()
        self._action = Gio.SimpleAction.new(STORAGE_ACTION, GLib.VariantType.new('s'))
        self._handler = self._action.connect('activate', self._activated)
        self._enabled_handler = settings.connect_changed(ENABLED_KEY, self._enabled_changed)
        self._enabled_changed()
        app.add_action(self._action)

    @guarded
    def _activated(self, _action, value):
        settings = self._settings
        if not loader.active or not settings.get(ENABLED_KEY, False):
            return
        path = value.get_string()
        if not os.path.isabs(path):
            return
        path = os.path.normpath(path)
        cancellable = Gio.Cancellable()
        app = self._app

        @guarded
        def ready(targets):
            if cancellable not in self._pending:
                return
            self._pending.remove(cancellable)
            try:
                if not loader.active or not settings.get(ENABLED_KEY, False):
                    return
                groups = group_drives((target.info for target in targets), settings.get(SHOW_SYSTEM_KEY, False))
                drive = next((drive for group in groups.values() for drive in group if drive.path == path), None)
                if drive is None:
                    uri = Gio.File.new_for_path(path).get_uri()
                    drive = Drive(uri, os.path.basename(path) or os_name(), uri=uri, path=path)
                parent = app.get_active_window()
                if parent is None:
                    from .window import open_computer
                    parent = open_computer(settings)
                parent.present()
                present_storage(parent, drive, settings=settings)
            finally:
                app.release()

        app.hold()
        self._pending.add(cancellable)
        try:
            DriveModel().read(cancellable, ready)
        except Exception:
            if cancellable in self._pending:
                self._pending.remove(cancellable)
                app.release()
            raise

    def _cancel_pending(self):
        pending, self._pending = self._pending, set()
        for cancellable in pending:
            cancellable.cancel()
            self._app.release()

    @guarded
    def _enabled_changed(self, *_args):
        enabled = bool(self._settings.get(ENABLED_KEY, False))
        self._action.set_enabled(enabled)
        if not enabled:
            self._cancel_pending()

    def stop(self):
        self._settings.disconnect(self._enabled_handler)
        self._action.disconnect(self._handler)
        self._app.remove_action(STORAGE_ACTION)
        self._cancel_pending()
