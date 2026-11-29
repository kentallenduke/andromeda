from gi.repository import Gio, GLib

from .callbacks import guarded


BUS_NAME = 'org.gnome.Shell.Extensions.Andromeda.Phones'
OBJECT_PATH = '/org/gnome/Shell/Extensions/Andromeda/Phones'


class PhoneProxy:
    """Watch the Shell export while the Computer page is mapped."""

    def __init__(self):
        self._lifetime = self._proxy = None
        self._handlers = ()
        self._owner_generation = 0

    def start(self, changed):
        cancellable = self._lifetime = Gio.Cancellable()

        def owner_changed(*_args):
            self._owner_generation += 1
            changed()

        def signal(_proxy, _sender, name, _parameters):
            if name == 'Changed':
                changed()

        @guarded
        def ready(_source, result):
            try:
                proxy = Gio.DBusProxy.new_for_bus_finish(result)
            except GLib.Error:
                return
            if cancellable.is_cancelled():
                return
            self._proxy = proxy
            self._handlers = (proxy.connect('notify::g-name-owner', owner_changed),
                              proxy.connect('g-signal', signal))
            if proxy.get_name_owner():
                changed()

        flags = Gio.DBusProxyFlags.DO_NOT_AUTO_START | Gio.DBusProxyFlags.DO_NOT_LOAD_PROPERTIES
        Gio.DBusProxy.new_for_bus(Gio.BusType.SESSION, flags, None, BUS_NAME, OBJECT_PATH, BUS_NAME,
                                  cancellable, ready)

    def stop(self):
        self._lifetime.cancel()
        self._lifetime = None
        for handler in self._handlers:
            self._proxy.disconnect(handler)
        self._proxy = None
        self._handlers = ()

    def list(self, cancellable, callback):
        self._call('ListPhones', None, '(a(ssbsb))', [], 5000, cancellable, callback)

    def mount(self, phone_id, cancellable, callback):
        self._call('Mount', GLib.Variant('(s)', (phone_id,)), '(s)', '', 60000, cancellable, callback)

    def _call(self, method, parameters, signature, default, timeout, cancellable, callback):
        proxy = self._proxy
        owner = proxy.get_name_owner() if proxy is not None else None
        if not owner:
            callback(default)
            return
        generation = self._owner_generation

        @guarded
        def ready(source, result):
            value = default
            try:
                reply = source.call_finish(result)
                if reply.get_type_string() == signature:
                    value, = reply.unpack()
            except GLib.Error:
                # The service can disappear, and mount errors can contain remote paths.
                pass
            if not cancellable.is_cancelled():
                current = (source == self._proxy and generation == self._owner_generation
                           and source.get_name_owner() == owner)
                callback(value if current else default)

        proxy.call(method, parameters, Gio.DBusCallFlags.NO_AUTO_START, timeout, cancellable, ready)
