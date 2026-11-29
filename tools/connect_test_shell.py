"""Own the Shell name on the Connect test rig's private session bus."""
import os
import sys
from contextlib import contextmanager

import gi

gi.require_version('Gio', '2.0')
from gi.repository import Gio, GLib  # noqa: E402

SHELL = 'org.gnome.Shell'
DBUS = 'org.freedesktop.DBus'
PROPS = DBUS + '.Properties'


def bus_call(bus, method, signature, args):
    return bus.call_sync(DBUS, '/org/freedesktop/DBus', DBUS, method, GLib.Variant(signature, args),
        None, Gio.DBusCallFlags.NO_AUTO_START, 5000, None).unpack()


def own_shell(bus):
    # RequestName(DO_NOT_QUEUE) must grant ownership on this connection.
    if bus_call(bus, 'RequestName', '(su)', (SHELL, 4)) != (1,):
        raise RuntimeError('fake Shell did not acquire org.gnome.Shell')


@contextmanager
def temporary_shell(primary, address):
    bus = Gio.DBusConnection.new_for_address_sync(address,
        Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION, None, None)
    try:
        if bus_call(primary, 'ReleaseName', '(s)', (SHELL,)) != (1,):
            raise RuntimeError('fake Shell did not release org.gnome.Shell')
        try:
            own_shell(bus)
            yield bus
        finally:
            if not bus.is_closed():
                bus_call(bus, 'ReleaseName', '(s)', (SHELL,))
                bus.close_sync(None)
            own_shell(primary)
    finally:
        if not bus.is_closed():
            bus.close_sync(None)


def main():
    path, name, *args = sys.argv[1:]
    interface, method = name.rsplit('.', 1)
    if interface == PROPS and method == 'Set':
        iface, prop, value = args
        parameters = GLib.Variant('(ssv)', (iface, prop, GLib.Variant.parse(None, value, None, None).get_variant()))
    elif method == 'ImportPairings':
        parameters = GLib.Variant.parse(GLib.VariantType.new('(a(ssss))'), f'({args[0]},)', None, None)
    else:
        parameters = GLib.Variant('(s)' if args else '()', args)
    bus = Gio.DBusConnection.new_for_address_sync(os.environ['DBUS_SESSION_BUS_ADDRESS'],
        Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION, None, None)
    try:
        own_shell(bus)
        bus.call_sync('org.gnome.Andromeda.Connect', path, interface, method, parameters, None,
            Gio.DBusCallFlags.NO_AUTO_START, 5000, None)
    finally:
        bus.close_sync(None)


if __name__ == '__main__':
    try:
        main()
    except GLib.Error as error:
        sys.exit(str(error))
