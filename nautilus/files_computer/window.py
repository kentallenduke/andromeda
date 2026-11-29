import gi

gi.require_version('Adw', '1')
gi.require_version('Gtk', '4.0')
from gi.repository import Adw, Gio, GLib, Gtk

from .callbacks import guarded, log_once
from .drives import SHOW_SYSTEM_KEY
from .loader import loader
from .page import ComputerPage
from .selectors import NETWORK_VIEW_URI
from .settings import ENABLED_KEY


class ComputerWindow(Adw.Window):
    __gtype_name__ = 'AndromedaComputerWindow'

    def __init__(self, settings, model=None, **properties):
        super().__init__(title='Computer', **properties)
        self._settings = settings
        self._app_ref = self._launch_cancel = self._enabled_handler = None
        self.page = ComputerPage(self._navigate, settings, model)
        toolbar = Adw.ToolbarView(content=self.page)
        header = Adw.HeaderBar(title_widget=Adw.WindowTitle(title='Computer'))
        toolbar.add_top_bar(header)
        self.set_content(toolbar)

        actions = Gio.SimpleActionGroup()
        show_system = settings.create_action(SHOW_SYSTEM_KEY)
        if show_system is not None:
            actions.add_action(show_system)
        self.insert_action_group('computer-settings', actions)

        menu = Gio.Menu()
        menu.append('Show System Drives', f'computer-settings.{SHOW_SYSTEM_KEY}')
        menu_button = Gtk.MenuButton(icon_name='open-menu-symbolic', menu_model=menu,
                                     tooltip_text='Menu')
        header.pack_end(menu_button)

        self.connect('map', self._mapped)
        self.connect('unmap', self._unmapped)
        self.connect('close-request', self._closing)

    @guarded
    def _mapped(self, _window):
        self._launch_cancel = Gio.Cancellable()
        app = Gio.Application.get_default()
        if app is not None:
            # Keep Files alive without registering a non-Nautilus window with its application.
            self._app_ref = app.weak_ref()
            app.hold()
        self._enabled_handler = self._settings.connect_changed(ENABLED_KEY, self._enabled_changed)
        loader.connect(self._loader_changed)

    @guarded
    def _unmapped(self, _window):
        if self._launch_cancel is not None:
            loader.disconnect(self._loader_changed)
            self._launch_cancel.cancel()
            self._launch_cancel = None
        self._settings.disconnect(self._enabled_handler)
        self._enabled_handler = None
        if self._app_ref is not None:
            app = self._app_ref()
            if app is not None:
                app.release()
            self._app_ref.unref()
            self._app_ref = None

    @guarded
    def _closing(self, _window):
        self.page.stop()
        return False

    def _loader_changed(self, active):
        if not active:
            self.close()

    @guarded
    def _enabled_changed(self, *_args):
        if not self._settings.get(ENABLED_KEY, False):
            self.close()

    @guarded
    def _navigate(self, uri, new_window=False):
        cancellable = self._launch_cancel
        if cancellable is None:
            return
        context = self.get_display().get_app_launch_context()
        launch_files = new_window or uri == NETWORK_VIEW_URI

        @guarded
        def ready(source, result):
            try:
                if launch_files:
                    source.launch_uris_finish(result)
                else:
                    Gio.AppInfo.launch_default_for_uri_finish(result)
            except GLib.Error as error:
                if not cancellable.is_cancelled():
                    log_once(error)

        if launch_files:
            # Files owns its internal Network view and handles explicit new windows.
            app = Gio.AppInfo.create_from_commandline('nautilus --new-window', None,
                                                      Gio.AppInfoCreateFlags.SUPPORTS_URIS)
            app.launch_uris_async([uri], context, cancellable, ready)
        else:
            Gio.AppInfo.launch_default_for_uri_async(uri, context, cancellable, ready)


def open_computer(settings):
    windows = Gtk.Window.get_toplevels()
    for index in range(windows.get_n_items()):
        window = windows.get_item(index)
        if isinstance(window, ComputerWindow):
            window.present()
            return window
    window = ComputerWindow(settings, default_width=960, default_height=720)
    window.present()
    return window
