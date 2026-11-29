from gi.repository import Gio, GLib

from .callbacks import guarded, log_once

BUS_NAME = 'org.gnome.Shell.Extensions.Andromeda.Apps'
OBJECT_PATH = '/org/gnome/Shell/Extensions/Andromeda/Apps'
SHELL_NAME = 'org.gnome.Shell'


class AppsProxy:
    """Watch the Shell export while the Apps page is open."""

    def __init__(self):
        self._lifetime = self._proxy = self._shell_proxy = None
        self._handlers = []
        self._owner = None
        self._owner_generation = 0

    def _verified_owner(self):
        owner = self._proxy.get_name_owner() if self._proxy is not None else None
        if owner and self._shell_proxy is not None and owner == self._shell_proxy.get_name_owner():
            return owner
        return None

    def start(self, changed, uninstalled, state_changed=None):
        cancellable = self._lifetime = Gio.Cancellable()
        signals = {'Uninstalled': uninstalled, 'AppStateChanged': state_changed}

        @guarded
        def owner_changed(*_args):
            owner = self._verified_owner()
            if owner != self._owner:
                self._owner = owner
                self._owner_generation += 1
                changed()

        @guarded
        def signal(proxy, sender, name, parameters):
            if (not cancellable.is_cancelled() and proxy == self._proxy and sender and sender == self._verified_owner()
                    and parameters.get_type_string() == '(s)'):
                if callback := signals.get(name):
                    callback(*parameters.unpack())

        def watch(name, path):
            @guarded
            def ready(_source, result):
                try:
                    proxy = Gio.DBusProxy.new_for_bus_finish(result)
                except GLib.Error:
                    return
                if cancellable.is_cancelled():
                    return
                if name == SHELL_NAME:
                    self._shell_proxy = proxy
                else:
                    self._proxy = proxy
                    self._handlers.append((proxy, proxy.connect('g-signal', signal)))
                self._handlers.append((proxy, proxy.connect('notify::g-name-owner', owner_changed)))
                owner_changed()

            flags = Gio.DBusProxyFlags.DO_NOT_AUTO_START | Gio.DBusProxyFlags.DO_NOT_LOAD_PROPERTIES
            if name == SHELL_NAME:
                flags |= Gio.DBusProxyFlags.DO_NOT_CONNECT_SIGNALS
            Gio.DBusProxy.new_for_bus(Gio.BusType.SESSION, flags, None, name, path, name, cancellable, ready)

        watch(SHELL_NAME, '/org/gnome/Shell')
        watch(BUS_NAME, OBJECT_PATH)

    def stop(self):
        if self._lifetime is not None:
            self._lifetime.cancel()
            self._lifetime = None
        for proxy, handler in self._handlers:
            proxy.disconnect(handler)
        self._handlers.clear()
        self._proxy = self._shell_proxy = self._owner = None
        self._owner_generation += 1

    def get_app_state(self, app_id, cancellable, callback):
        """Return (running, favorite, customized, removable, new_window, details, can_favorite), or None."""
        self._call('GetAppState', GLib.Variant('(s)', (app_id,)), '(bbbbbbb)', cancellable, callback)

    def new_window(self, app_id, cancellable, callback):
        self._app_action('NewWindow', GLib.Variant('(s)', (app_id,)), cancellable, callback)

    def close_app(self, app_id, cancellable, callback):
        self._app_action('CloseApp', GLib.Variant('(s)', (app_id,)), cancellable, callback)

    def show_details(self, app_id, cancellable, callback):
        self._app_action('ShowDetails', GLib.Variant('(s)', (app_id,)), cancellable, callback)

    def set_favorite(self, app_id, on, cancellable, callback):
        self._app_action('SetFavorite', GLib.Variant('(sb)', (app_id, on)), cancellable, callback)

    def can_uninstall(self, app_id, cancellable, callback):
        self._call('CanUninstall', GLib.Variant('(s)', (app_id,)), '(bs)', cancellable,
                   lambda fields: callback(*(fields if fields is not None else (False, ''))))

    def uninstall(self, app_id, cancellable, callback):
        self._app_action('Uninstall', GLib.Variant('(s)', (app_id,)), cancellable, callback)

    def _app_action(self, method, parameters, cancellable, callback):
        self._call(method, parameters, '()', cancellable, lambda fields: callback(fields is not None), log_errors=True)

    def _call(self, method, parameters, signature, cancellable, callback, *, log_errors=False):
        if cancellable.is_cancelled():
            return
        proxy = self._proxy
        owner = self._verified_owner()
        if not owner:
            callback(None)
            return
        generation = self._owner_generation

        @guarded
        def ready(source, result):
            fields = None
            try:
                reply = source.call_finish(result)
                if reply.get_type_string() == signature:
                    fields = reply.unpack()
            except GLib.Error as error:
                if log_errors and not cancellable.is_cancelled():
                    log_once(error)
            if not cancellable.is_cancelled():
                current = (proxy == self._proxy and generation == self._owner_generation
                           and self._verified_owner() == owner)
                callback(fields if current else None)

        # Address the checked connection directly. The well-known Apps name can change
        # between the owner check and dispatch.
        proxy.get_connection().call(owner, OBJECT_PATH, BUS_NAME, method, parameters, None,
                                    Gio.DBusCallFlags.NO_AUTO_START, 5000, cancellable, ready)
