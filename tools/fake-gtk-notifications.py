#!/usr/bin/env python3
"""Fake Shell tray on DBUS_SESSION_BUS_ADDRESS (or --bus-address ADDRESS).

fake-gtk-notifications.py --log /tmp/tray.jsonl
Owns org.gtk.Notifications without replacing another owner. Appends Add/Remove
calls as JSON lines. GIcon byte arrays become {length, sha256} (hex); all other
fields retain their unpacked shape. No display server or GTK is needed.
"""
import argparse
from hashlib import sha256
import json
import signal

import gi

gi.require_version('Gio', '2.0')
from gi.repository import Gio, GLib  # noqa: E402

XML = '''<node><interface name="org.gtk.Notifications">
<method name="AddNotification"><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="a{sv}" direction="in"/></method>
<method name="RemoveNotification"><arg type="s" direction="in"/><arg type="s" direction="in"/></method>
</interface></node>'''


def unpack(value):
    if isinstance(value, GLib.Variant):
        return unpack(value.unpack())
    if isinstance(value, dict):
        return {k: unpack(v) for k, v in value.items()}
    if isinstance(value, (tuple, list)):
        if len(value) == 2 and value[0] == 'bytes':
            data = bytes(unpack(value[1]))
            return ['bytes', {'length': len(data), 'sha256': sha256(data).hexdigest()}]
        return [unpack(v) for v in value]
    return value


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--log', required=True)
    parser.add_argument('--bus-address')
    args = parser.parse_args()
    if args.bus_address:
        connection = Gio.DBusConnection.new_for_address_sync(args.bus_address,
            Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION,
            None, None)
    else:
        connection = Gio.bus_get_sync(Gio.BusType.SESSION, None)
    loop = GLib.MainLoop()

    def method(_connection, _sender, _path, _interface, name, parameters, invocation):
        fields = parameters.unpack()
        call = {'method': name, 'app': fields[0], 'id': fields[1]}
        if name == 'AddNotification':
            call['notification'] = unpack(fields[2])
        with open(args.log, 'a', encoding='utf-8') as log:
            log.write(json.dumps(call) + '\n')
        invocation.return_value(GLib.Variant('()', ()))

    registration = connection.register_object('/org/gtk/Notifications',
        Gio.DBusNodeInfo.new_for_xml(XML).interfaces[0], method, None, None)
    reply = connection.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus',
        'org.freedesktop.DBus', 'RequestName', GLib.Variant('(su)', ('org.gtk.Notifications', 4)),
        GLib.VariantType.new('(u)'), Gio.DBusCallFlags.NONE, 5000, None)
    if reply.unpack()[0] != 1:
        raise SystemExit('org.gtk.Notifications is already owned')
    for sig in (signal.SIGINT, signal.SIGTERM):
        GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, sig, lambda: (loop.quit(), False)[1])
    try:
        loop.run()
    finally:
        connection.unregister_object(registration)
        connection.close_sync(None)


if __name__ == '__main__':
    main()
