import os
from pathlib import PurePath

import gi

gi.require_version('Adw', '1')
gi.require_version('GioUnix', '2.0')
gi.require_version('Gtk', '4.0')
from gi.repository import Adw, Gio, GioUnix, GLib, Gtk

from .app_overrides import source_filename
from .app_sizes import FLATPAK, PACKAGE
from .apps_proxy import AppsProxy
from .callbacks import Signals, guarded
from .storage_scan import SYSTEM_FLATPAK

APPS_TITLE = 'Apps'
FIXTURE_NOTICE = 'Test mode: sample apps and sizes'
CALCULATING = 'Calculating…'
_SOURCES = {FLATPAK: 'Flatpak', PACKAGE: 'System package'}
_EXPORTS = 'exports/share/applications'


def app_sort_key(size, name, index):
    return size is None, -(size or 0), name.casefold(), index


def app_subtitle(size, source):
    amount = GLib.format_size(size) if size is not None else 'Unavailable'
    return f'{amount} · {_SOURCES[source]}' if source in _SOURCES else amount


def _app_details(info, app_id):
    details = {'id': app_id, 'desktop_path': ''}
    if not isinstance(info, GioUnix.DesktopAppInfo):
        return details

    if flatpak_id := info.get_string('X-Flatpak'):
        details['flatpak_id'] = flatpak_id
    filename = source_filename(info)
    if not filename or not os.path.isabs(filename) or any(char in filename for char in '\0\r\n'):
        return details
    details['desktop_path'] = filename
    path = PurePath(filename)
    exports = ((PurePath(GLib.get_user_data_dir(), 'flatpak', _EXPORTS), 'user'),
               (PurePath(GLib.get_home_dir(), '.local/share/flatpak', _EXPORTS), 'user'),
               (PurePath(SYSTEM_FLATPAK, _EXPORTS), 'system'))
    for prefix, scope in exports:
        if path.is_relative_to(prefix):
            details.update(flatpak_id=flatpak_id or path.stem, scope=scope)
            break
    return details


def using_app_fixture():
    return os.environ.get('ANDROMEDA_FILES_FAKE_APPS') == '1'


def app_fixture_banner():
    if using_app_fixture():
        return Adw.Banner(title=FIXTURE_NOTICE, revealed=True)
    return None


def _installed_apps():
    infos = Gio.AppInfo.get_all()
    if using_app_fixture():
        from .apps_fixture import APPS

        infos = (info for info in infos if info.get_id() in APPS)
    return [info for info in infos if info.should_show()]


class AppRow(Adw.ActionRow):
    __gtype_name__ = 'AndromedaStorageAppRow'

    def __init__(self, info, index, signals, open_app, uninstall):
        name = info.get_display_name()
        super().__init__(title=name, subtitle=CALCULATING, use_markup=False)
        self._index = index
        self.sort_key = app_sort_key(None, name, index)
        icon = info.get_icon() or Gio.ThemedIcon.new('application-x-executable-symbolic')
        self.add_prefix(Gtk.Image(gicon=icon, pixel_size=32))
        open_button = Gtk.Button(label='Open', valign=Gtk.Align.CENTER)
        open_button.update_property([Gtk.AccessibleProperty.LABEL], [f'Open {name}'])
        signals.connect(open_button, 'clicked', open_app, info)
        self.add_suffix(open_button)
        self.uninstall_button = Gtk.Button(label='Uninstall', valign=Gtk.Align.CENTER, visible=False)
        self.uninstall_button.update_property([Gtk.AccessibleProperty.LABEL], [f'Uninstall {name}'])
        signals.connect(self.uninstall_button, 'clicked', uninstall, info.get_id())
        self.add_suffix(self.uninstall_button)

    def set_size(self, size, source):
        self.set_subtitle(app_subtitle(size, source))
        self.sort_key = app_sort_key(size, self.get_title(), self._index)
        self.changed()


class AppsPage(Adw.NavigationPage):
    __gtype_name__ = 'AndromedaStorageAppsPage'

    def __init__(self, helper):
        super().__init__(title=APPS_TITLE)
        self._helper = helper
        self._proxy = AppsProxy()
        self._lifetime = Gio.Cancellable()
        self._capabilities = self._request = None
        self._uninstalled = set()
        self._rows = {}
        self._row_signals = Signals()

        self._list = Gtk.ListBox(selection_mode=Gtk.SelectionMode.NONE, css_classes=['boxed-list'])
        self._list.set_sort_func(lambda a, b: (a.sort_key > b.sort_key) - (a.sort_key < b.sort_key))
        self._empty = Gtk.Label(label='No apps', wrap=True, css_classes=['dim-label'])
        content = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=12,
                          margin_top=24, margin_bottom=24, margin_start=24, margin_end=24)
        content.append(self._list)
        content.append(self._empty)
        clamp = Adw.Clamp(child=content, maximum_size=560, unit=Adw.LengthUnit.SP)
        scroll = Gtk.ScrolledWindow(hscrollbar_policy=Gtk.PolicyType.NEVER, child=clamp)
        self._toasts = Adw.ToastOverlay(child=scroll)
        toolbar = Adw.ToolbarView(content=self._toasts)
        toolbar.add_top_bar(Adw.HeaderBar())
        if banner := app_fixture_banner():
            toolbar.add_top_bar(banner)
        self.set_child(toolbar)

    def start(self):
        self._monitor = Gio.AppInfoMonitor.get()
        self._monitor_handler = self._monitor.connect('changed', self._refresh)
        self._proxy.start(self._check_capabilities, self._app_uninstalled)
        self._refresh()

    def cancel(self):
        if self._lifetime.is_cancelled():
            return
        self._lifetime.cancel()
        self._monitor.disconnect(self._monitor_handler)
        self._monitor = None
        self._proxy.stop()
        self._cancel_requests()
        self._row_signals.clear()
        self._rows.clear()

    def _cancel_requests(self):
        if self._request is not None:
            self._helper.cancel(self._request)
            self._request = None
        if self._capabilities is not None:
            self._capabilities.cancel()

    def _app_uninstalled(self, app_id):
        # The Shell signal can arrive before the desktop-entry monitor catches up.
        self._uninstalled.add(app_id)
        self._refresh()

    @guarded
    def _refresh(self, *_args):
        self._cancel_requests()
        self._row_signals.clear()
        self._rows.clear()
        self._list.remove_all()
        infos = _installed_apps()
        self._uninstalled.intersection_update(info.get_id() for info in infos)
        apps = []
        for index, info in enumerate(infos):
            app_id = info.get_id()
            if app_id in self._uninstalled:
                continue
            row = AppRow(info, index, self._row_signals, self._open_app, self._uninstall)
            self._list.append(row)
            if app_id:
                self._rows[app_id] = row
                apps.append(_app_details(info, app_id))
            else:
                row.set_size(None, None)
        self._empty.set_visible(self._list.get_row_at_index(0) is None)
        if apps:
            self._check_capabilities()
            self._request_sizes(apps)

    def _request_sizes(self, apps):
        unfinished = set(self._rows)
        finished = False

        @guarded
        def received(reply):
            nonlocal finished
            if reply and 'app' in reply:
                app = reply['app']
                app_id = app['id']
                self._rows[app_id].set_size(app['size'], app['source'])
                unfinished.discard(app_id)
            else:
                finished = True
                self._request = None
                for app_id in unfinished:
                    self._rows[app_id].set_size(None, None)

        request = self._helper.request('app-sizes', received, apps=apps)
        if request is None:
            received(None)
        elif not finished:
            self._request = request

    @guarded
    def _check_capabilities(self):
        if self._capabilities is not None:
            self._capabilities.cancel()
        self._capabilities = Gio.Cancellable()
        for app_id, row in self._rows.items():
            button = row.uninstall_button
            button.set_visible(False)
            button.set_sensitive(True)
            self._proxy.can_uninstall(app_id, self._capabilities,
                                      lambda ok, _kind, button=button: button.set_visible(ok))

    @guarded
    def _open_app(self, button, info):
        if self._lifetime.is_cancelled():
            return

        @guarded
        def ready(source, result):
            try:
                source.launch_uris_finish(result)
            except GLib.Error:
                if not self._lifetime.is_cancelled():
                    self._toasts.add_toast(Adw.Toast.new(f'Could not open {info.get_display_name()}'))

        context = button.get_display().get_app_launch_context()
        info.launch_uris_async([], context, self._lifetime, ready)

    @guarded
    def _uninstall(self, button, app_id):
        row = self._rows.get(app_id)
        if row is None or button != row.uninstall_button or not (button.get_visible() and button.get_sensitive()):
            return
        button.set_sensitive(False)

        def ready(ok):
            button.set_sensitive(True)
            if not ok:
                self._toasts.add_toast(Adw.Toast.new('Could not request uninstall'))

        self._proxy.uninstall(app_id, self._capabilities, ready)
