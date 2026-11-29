#!/usr/bin/env python3
"""Private system-bus BlueZ fixture; no Bluetooth hardware is accessed.

fake-bluez.py --log /tmp/bluez.jsonl [--bus-address ADDRESS] [--powered]
Uses DBUS_SYSTEM_BUS_ADDRESS by default. Every fixture call logs JSON arguments.
org.andromeda.FakeBluez at / controls AddDevice(s suffix, a{sv} ServiceData),
AddDeviceWithUUIDs(s suffix, a{sv} ServiceData, as UUIDs),
SetServiceData(s suffix, a{sv}), RemoveDevice(s suffix), SetPowered(b),
AddAdapter(s suffix, b powered), RemoveAdapter(s suffix), and SetFailure(s method,
b fail). Device suffixes are under hci0; adapter suffixes are under /org/bluez.
ServiceData uses full UUID keys and byte-array variants, as real BlueZ does.
LE discovery filters match advertised UUID lists, independent of ServiceData.
Test controls also include SetHangProperties(b), InvalidatePowered(), SetFlood(u), SetInProgress(u),
SetInProgressWithClient(u), GetStartDiscoveryCounts(), and SetDelay(s method, u milliseconds).
SetInProgressWithClient registers the sender before replying with InProgress.
--hang-properties retains Get/GetAll without
replying; --flood emits unrelated and FE2C PropertiesChanged before StartDiscovery
replies. LEAdvertisingManager1 logs Register/UnregisterAdvertisement and reads
the client's exported advertisement. ReleaseAdvertisements(o path) removes matching
registrations and calls Release. Unregister does not call Release (BlueZ's
real UnregisterAdvertisement does not either). ProfileManager1 records insecure
RFCOMM profiles (unique UUID and sender/path, typed Channel for listeners); GetProfiles lists (owner, path), InjectConnection(s [adapter/]suffix) calls
Profile1.NewConnection with a socketpair fd and returns the other fd, and Disconnect
and ReleaseProfiles exercise profile cleanup. Alias "" resets to Name, matching BlueZ.
SetDelay("Alias", ms) queues controller name updates: Set returns immediately,
then Alias changes and PropertiesChanged fires after the delay, in write order.
The fixture retains BlueZ's descriptor until POLLHUP and logs NewConnection and
ConnectionHup with a connection id. DisconnectProfile waits for that cleanup
before acknowledging the disconnect.
"""
import argparse
import json
import os
import re
import signal
import socket

import gi

gi.require_version('Gio', '2.0')
from gi.repository import Gio, GLib  # noqa: E402

MANAGER = 'org.freedesktop.DBus.ObjectManager'
ADAPTER = 'org.bluez.Adapter1'
ADVERTISING = 'org.bluez.LEAdvertisingManager1'
PROFILE_MANAGER = 'org.bluez.ProfileManager1'
PROFILE = 'org.bluez.Profile1'
DEVICE = 'org.bluez.Device1'
CONTROL = 'org.andromeda.FakeBluez'
PROPS = 'org.freedesktop.DBus.Properties'
HCI0 = '/org/bluez/hci0'
XML = {
    PROPS: '''<node><interface name="org.freedesktop.DBus.Properties">
<method name="Get"><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="v" direction="out"/></method>
<method name="GetAll"><arg type="s" direction="in"/><arg type="a{sv}" direction="out"/></method>
<method name="Set"><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="v" direction="in"/></method>
<signal name="PropertiesChanged"><arg type="s"/><arg type="a{sv}"/><arg type="as"/></signal>
</interface></node>''',
    MANAGER: '''<node><interface name="org.freedesktop.DBus.ObjectManager">
<method name="GetManagedObjects"><arg type="a{oa{sa{sv}}}" direction="out"/></method>
<signal name="InterfacesAdded"><arg type="o"/><arg type="a{sa{sv}}"/></signal>
<signal name="InterfacesRemoved"><arg type="o"/><arg type="as"/></signal>
</interface></node>''',
    ADAPTER: '''<node><interface name="org.bluez.Adapter1">
<property name="Powered" type="b" access="readwrite"/>
<property name="Address" type="s" access="read"/>
<property name="AddressType" type="s" access="read"/>
<property name="Connectable" type="b" access="readwrite"/>
<property name="Name" type="s" access="read"/>
<property name="Alias" type="s" access="readwrite"/>
<property name="Discoverable" type="b" access="readwrite"/>
<property name="DiscoverableTimeout" type="u" access="readwrite"/>
<property name="Discovering" type="b" access="read"/>
<method name="SetDiscoveryFilter"><arg type="a{sv}" direction="in"/></method>
<method name="StartDiscovery"/><method name="StopDiscovery"/>
</interface></node>''',
    DEVICE: '''<node><interface name="org.bluez.Device1">
<property name="Name" type="s" access="read"/>
<property name="Alias" type="s" access="read"/>
<property name="ServiceData" type="a{sv}" access="read"/>
<property name="UUIDs" type="as" access="read"/>
<method name="DisconnectProfile"><arg type="s" direction="in"/></method>
<property name="Adapter" type="o" access="read"/>
</interface></node>''',
    ADVERTISING: '''<node><interface name="org.bluez.LEAdvertisingManager1">
<property name="SupportedInstances" type="y" access="read"/>
<property name="ActiveInstances" type="y" access="read"/>
<property name="SupportedSecondaryChannels" type="as" access="read"/>
<property name="SupportedCapabilities" type="a{sv}" access="read"/>
<method name="RegisterAdvertisement"><arg type="o" direction="in"/><arg type="a{sv}" direction="in"/></method>
<method name="UnregisterAdvertisement"><arg type="o" direction="in"/></method>
</interface></node>''',
    PROFILE_MANAGER: '''<node><interface name="org.bluez.ProfileManager1">
<method name="RegisterProfile"><arg type="o" direction="in"/><arg type="s" direction="in"/><arg type="a{sv}" direction="in"/></method>
<method name="UnregisterProfile"><arg type="o" direction="in"/></method>
</interface></node>''',
    CONTROL: '''<node><interface name="org.andromeda.FakeBluez">
<method name="GetAdvertisements"><arg type="a(oss)" direction="out"/></method>
<method name="ReleaseAdvertisements"><arg type="o" direction="in"/></method>
<method name="SetConnectableAvailable"><arg type="b" direction="in"/></method>
<method name="GetDiscovery"><arg type="a{sa{sv}}" direction="out"/></method>
<method name="GetStartDiscoveryCounts"><arg type="a{su}" direction="out"/></method>
<method name="GetProfiles"><arg type="a(ss)" direction="out"/></method>
<method name="InjectConnection"><arg type="s" direction="in"/><arg type="h" direction="out"/></method>
<method name="DropEarlyAcl"><arg type="s" direction="in"/></method>
<method name="Disconnect"><arg type="s" direction="in"/></method>
<method name="ReleaseProfiles"/>
<method name="AddDevice"><arg type="s" direction="in"/><arg type="a{sv}" direction="in"/></method>
<method name="AddDeviceWithUUIDs"><arg type="s" direction="in"/><arg type="a{sv}" direction="in"/><arg type="as" direction="in"/></method>
<method name="SetServiceData"><arg type="s" direction="in"/><arg type="a{sv}" direction="in"/></method>
<method name="RemoveDevice"><arg type="s" direction="in"/></method>
<method name="SetPowered"><arg type="b" direction="in"/></method>
<method name="AddAdapter"><arg type="s" direction="in"/><arg type="b" direction="in"/></method>
<method name="RemoveAdapter"><arg type="s" direction="in"/></method>
<method name="SetHangProperties"><arg type="b" direction="in"/></method>
<method name="InvalidatePowered"/>
<method name="SetFlood"><arg type="u" direction="in"/></method>
<method name="SetInProgress"><arg type="u" direction="in"/></method>
<method name="SetInProgressWithClient"><arg type="u" direction="in"/></method>
<method name="SetDelay"><arg type="s" direction="in"/><arg type="u" direction="in"/></method>
<method name="SetFailure"><arg type="s" direction="in"/><arg type="b" direction="in"/></method>
</interface></node>''',
}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--log', required=True)
    parser.add_argument('--bus-address')
    parser.add_argument('--powered', action='store_true')
    parser.add_argument('--hang-properties', action='store_true',
        help='never answer Properties.Get/GetAll (control and discovery methods still work)')
    parser.add_argument('--flood', type=int, default=0,
        help='emit this many unrelated and FE2C signals before replying to StartDiscovery')
    args = parser.parse_args()
    address = args.bus_address or os.environ['DBUS_SYSTEM_BUS_ADDRESS']
    connection = Gio.DBusConnection.new_for_address_sync(address,
        Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION,
        None, None)
    loop = GLib.MainLoop()
    objects = {}
    registrations = {}
    discovering = {}
    filters = {}
    streams = {}
    stream_serial = 0
    advertisements = {}
    profiles = {}
    removed_adapters = {}
    discoverable_timers = {}
    alias_writes = {}
    alias_timers = {}
    failures = set()
    pending = []  # Keep deliberately unanswered invocations alive.
    hang_properties = args.hang_properties
    flood = args.flood
    in_progress = 0
    in_progress_with_client = False
    start_discovery_counts = {}
    delays = {}

    def log(method, path, fields, sender=None):
        with open(args.log, 'a', encoding='utf-8') as output:
            output.write(json.dumps({'method': method, 'path': path, 'args': fields, 'sender': sender}) + '\n')

    def close_stream(stream):
        if streams.pop(stream['id'], None) is None:
            return False
        if stream['watch'] is not None:
            GLib.source_remove(stream['watch'])
        if stream['cleanup'] is not None:
            GLib.source_remove(stream['cleanup'])
        # BlueZ disconnects the transport, including connectd's duplicate fd.
        # Merely closing our descriptor would leave an active transfer alive.
        try:
            stream['local'].shutdown(socket.SHUT_RDWR)
        except OSError:
            pass
        stream['local'].close()
        if stream['peer'] is not None and not stream['reply_pending']:
            stream['peer'].close()
        log('ConnectionClosed', stream['path'], [stream['id']], stream['registration'][0])
        for invocation in stream['disconnects']:
            invocation.return_value(GLib.Variant('()', ()))
        return False

    def finish_connection_reply(stream):
        stream['reply_pending'] = False
        if stream['id'] not in streams and stream['peer'] is not None:
            stream['peer'].close()

    def schedule_close(stream):
        if stream['id'] not in streams or stream['cleanup'] is not None:
            return
        if delays.get('HupCleanup'):
            def cleanup():
                stream['cleanup'] = None
                return close_stream(stream)
            stream['cleanup'] = GLib.timeout_add(delays['HupCleanup'], cleanup)
        else:
            close_stream(stream)

    def retain_stream(local, remote, path, registration, direction):
        nonlocal stream_serial
        stream_serial += 1
        stream = {'id': stream_serial, 'local': local, 'peer': remote,
            'path': path, 'registration': registration, 'reply_pending': True,
            'watch': None, 'cleanup': None, 'disconnects': []}
        streams[stream_serial] = stream
        log('NewConnection', path, [stream_serial, direction], registration[0])

        def disconnected(_fd, condition, _data=None):
            if condition & GLib.IOCondition.HUP:
                log('ConnectionHup', path, [stream['id'], direction], registration[0])
            else:
                log('ConnectionWatchError', path, [stream['id'], int(condition)], registration[0])
            stream['watch'] = None
            schedule_close(stream)
            return False

        # Never read the shared endpoint: that would consume connectd's data.
        stream['watch'] = GLib.unix_fd_add_full(GLib.PRIORITY_DEFAULT, local.fileno(),
            GLib.IOCondition.HUP | GLib.IOCondition.ERR | GLib.IOCondition.NVAL, disconnected)
        return stream

    def changed(path, interface, fields):
        objects[path][interface].update(fields)
        connection.emit_signal(None, path, 'org.freedesktop.DBus.Properties',
            'PropertiesChanged', GLib.Variant('(sa{sv}as)', (interface, fields, [])))

    def le_matches(path, uuids):
        if not objects[path][ADAPTER]['Powered'].unpack():
            return False
        advertised = {uuid.lower() for uuid in uuids}
        for client in discovering.get(path, ()):
            discovery_filter = filters.get(path, {}).get(client, {})
            requested = [uuid.lower() for uuid in discovery_filter.get('UUIDs', GLib.Variant('as', [])).unpack()]
            if discovery_filter.get('Transport', GLib.Variant('s', 'auto')).unpack() != 'bredr' \
                    and (not requested or advertised.intersection(requested)):
                return True
        return False

    def powered(path, value):
        fields = {'Powered': GLib.Variant('b', value)}
        if not value:
            # Keep the per-client session until StopDiscovery or disconnect so
            # power-off tests can verify explicit cleanup, as well as no restart.
            fields['Discovering'] = GLib.Variant('b', False)
            if 'Connectable' in objects[path][ADAPTER]:
                fields['Connectable'] = GLib.Variant('b', False)
        changed(path, ADAPTER, fields)

    def adapter_properties(is_powered):
        return {'Powered': GLib.Variant('b', is_powered),
            'Address': GLib.Variant('s', '02:11:22:33:44:55'),
            'AddressType': GLib.Variant('s', 'public'),
            'Connectable': GLib.Variant('b', False),
            'Name': GLib.Variant('s', 'Fixture Bluetooth'),
            'Alias': GLib.Variant('s', 'Fixture Bluetooth'),
            'Discoverable': GLib.Variant('b', False),
            'DiscoverableTimeout': GLib.Variant('u', 180),
            'Discovering': GLib.Variant('b', False)}

    def advertising_instances(active):
        return {'SupportedInstances': GLib.Variant('y', 2 - active),
            'ActiveInstances': GLib.Variant('y', active)}

    def advertising_properties():
        return {**advertising_instances(0),
            'SupportedSecondaryChannels': GLib.Variant('as', ['1M']),
            'SupportedCapabilities': GLib.Variant('a{sv}', {
                'MaxAdvLen': GLib.Variant('y', 251)})}

    def schedule_alias(path):
        value, delay = alias_writes[path][0]

        def applied():
            alias_timers.pop(path, None)
            alias_writes[path].pop(0)
            changed(path, ADAPTER, {'Alias': value})
            log('AliasApplied', path, [value.unpack()])
            if alias_writes[path]:
                schedule_alias(path)
            else:
                alias_writes.pop(path)
            return False

        if delay:
            alias_timers[path] = GLib.timeout_add(delay, applied)
        else:
            applied()

    def adapter_set(path, name, value):
        if name == 'Powered':
            powered(path, value.unpack())
            return
        if name == 'Connectable' and name in objects[path][ADAPTER]:
            fields = {name: value}
            if not value.unpack() and objects[path][ADAPTER]['Discoverable'].unpack():
                fields['Discoverable'] = GLib.Variant('b', False)
            changed(path, ADAPTER, fields)
            return
        if name not in ('Alias', 'Discoverable', 'DiscoverableTimeout'):
            raise ValueError('Read-only adapter property')
        if name == 'Alias' and value.unpack() == '':
            value = objects[path][ADAPTER]['Name']
        if name == 'Alias':
            queued = alias_writes.setdefault(path, [])
            queued.append((value, delays.get('Alias', 0)))
            if len(queued) == 1:
                schedule_alias(path)
            return
        changed(path, ADAPTER, {name: value})
        if name in ('Discoverable', 'DiscoverableTimeout'):
            timer = discoverable_timers.pop(path, None)
            if timer:
                GLib.source_remove(timer)
            props = objects[path][ADAPTER]
            seconds = props['DiscoverableTimeout'].unpack()
            if seconds and props['Discoverable'].unpack():
                def expire():
                    discoverable_timers.pop(path, None)
                    if path in objects:
                        changed(path, ADAPTER, {'Discoverable': GLib.Variant('b', False)})
                    return False
                discoverable_timers[path] = GLib.timeout_add_seconds(seconds, expire)

    def get_property(_c, _sender, path, interface, name):
        log('Get', path, [interface, name], _sender)
        return objects[path][interface][name]

    def set_property(_c, _sender, path, interface, name, value):
        log('Set', path, [interface, name, value.unpack()], _sender)
        if 'Set' + name in failures or 'Set' in failures:
            return False
        adapter_set(path, name, value)
        return True

    def register(path, interface):
        registrations[(path, interface)] = connection.register_object(path,
            Gio.DBusNodeInfo.new_for_xml(XML[interface]).interfaces[0],
            method, get_property, set_property)

    def add(path, interfaces):
        if path in objects:
            raise ValueError('Object already exists')
        objects[path] = interfaces
        for interface in interfaces:
            register(path, interface)
        register(path, PROPS)
        connection.emit_signal(None, '/', MANAGER, 'InterfacesAdded',
            GLib.Variant('(oa{sa{sv}})', (path, interfaces)))

    def remove(path):
        timer = alias_timers.pop(path, None)
        if timer:
            GLib.source_remove(timer)
        alias_writes.pop(path, None)
        timer = discoverable_timers.pop(path, None)
        if timer:
            GLib.source_remove(timer)
        interfaces = objects.pop(path)
        connection.unregister_object(registrations.pop((path, PROPS)))
        for interface in interfaces:
            connection.unregister_object(registrations.pop((path, interface)))
        discovering.pop(path, None)
        filters.pop(path, None)
        for stream in list(streams.values()):
            if stream['path'] == path:
                close_stream(stream)
        advertisements.pop(path, None)
        connection.emit_signal(None, '/', MANAGER, 'InterfacesRemoved',
            GLib.Variant('(oas)', (path, list(interfaces))))

    def suffix_path(prefix, suffix):
        if not re.fullmatch(r'[A-Za-z0-9_]+', suffix):
            raise ValueError('Invalid suffix')
        return prefix + '/' + suffix

    def variants(value):
        # unpack() recursively discards variant signatures. Preserve ay values
        # inside the ServiceData a{sv}, including malformed-value test fixtures.
        return {value.get_child_value(i).get_child_value(0).get_string():
                value.get_child_value(i).get_child_value(1).get_variant()
                for i in range(value.n_children())}

    def method(_c, sender, path, interface, name, parameters, invocation):
        nonlocal hang_properties, flood, in_progress, in_progress_with_client
        fields = parameters.unpack()
        log(name, path, fields, sender)
        if interface == ADAPTER and name == 'StartDiscovery':
            start_discovery_counts[sender] = start_discovery_counts.get(sender, 0) + 1
        if interface == PROPS and name in ('Get', 'GetAll') and hang_properties:
            pending.append(invocation)
            return
        if name in failures:
            invocation.return_dbus_error('org.bluez.Error.Failed', 'Fixture failure')
            return
        try:
            if interface == PROPS:
                if name == 'Get':
                    result = GLib.Variant('(v)', (objects[path][fields[0]][fields[1]],))
                    delay = delays.get('Get' + fields[1], 0)
                    if delay:
                        def reply_property():
                            invocation.return_value(result)
                            return False
                        GLib.timeout_add(delay, reply_property)
                    else:
                        invocation.return_value(result)
                elif name == 'GetAll':
                    invocation.return_value(GLib.Variant('(a{sv})', (objects[path][fields[0]],)))
                else:
                    if fields[0] != ADAPTER or 'Set' + fields[1] in failures:
                        raise ValueError('Fixture property failure')
                    adapter_set(path, fields[1], parameters.get_child_value(2).get_variant())
                    invocation.return_value(GLib.Variant('()', ()))
                return
            if interface == MANAGER:
                invocation.return_value(GLib.Variant('(a{oa{sa{sv}}})', (objects,)))
                return
            if interface == ADAPTER:
                clients = discovering.setdefault(path, set())
                if name == 'SetDiscoveryFilter':
                    filters.setdefault(path, {})[sender] = variants(parameters.get_child_value(0))
                elif name == 'StartDiscovery':
                    if not objects[path][ADAPTER]['Powered'].unpack():
                        invocation.return_dbus_error('org.bluez.Error.NotReady', 'Not powered')
                        return
                    if in_progress:
                        in_progress -= 1
                        if in_progress_with_client:
                            clients.add(sender)
                            log('InProgressClient', path, [], sender)
                        invocation.return_dbus_error('org.bluez.Error.InProgress', 'Operation already in progress')
                        return
                    if sender in clients:
                        invocation.return_dbus_error('org.bluez.Error.InProgress', 'Already started')
                        return
                    clients.add(sender)
                    changed(path, ADAPTER, {'Discovering': GLib.Variant('b', True)})
                    # Both exclusions and bounded handoff are exercised before
                    # the reply. An old sender-only stream deadlocks here.
                    flood_le = le_matches(path, ())
                    for _ in range(flood):
                        for iface, data in (
                            ('org.andromeda.Unrelated', {}),
                            (DEVICE, {'ServiceData': GLib.Variant('a{sv}', {
                                '0000fe2c-0000-1000-8000-00805f9b34fb': GLib.Variant('ay', [1])})}),
                        ):
                            if iface != DEVICE or flood_le:
                                connection.emit_signal(None, path + '/flood', PROPS,
                                    'PropertiesChanged', GLib.Variant('(sa{sv}as)', (iface, data, [])))
                    if flood:
                        log('FloodComplete', path, [flood], sender)
                elif name == 'StopDiscovery':
                    clients.discard(sender)
                    changed(path, ADAPTER, {'Discovering': GLib.Variant('b', bool(clients))})
            elif interface == ADVERTISING:
                clients = advertisements.setdefault(path, set())
                registration = (sender, fields[0])
                active = len(clients)
                if name == 'RegisterAdvertisement':
                    if not objects[path][ADAPTER]['Powered'].unpack():
                        invocation.return_dbus_error('org.bluez.Error.NotReady', 'Not powered')
                        return
                    if len(clients) >= 2 and registration not in clients:
                        invocation.return_dbus_error('org.bluez.Error.NotPermitted', 'No free advertising instances')
                        return
                    properties = connection.call_sync(sender, fields[0], PROPS, 'GetAll',
                        GLib.Variant('(s)', ('org.bluez.LEAdvertisement1',)),
                        GLib.VariantType.new('(a{sv})'), Gio.DBusCallFlags.NONE, 2000, None).unpack()[0]
                    log('Advertisement', path, [sender, fields[0], properties], sender)
                    clients.add(registration)
                else:
                    clients.discard(registration)
                    # No Release call, matching BlueZ.
                if len(clients) != active:
                    changed(path, ADVERTISING, advertising_instances(len(clients)))
            elif interface == PROFILE_MANAGER:
                registration = (sender, fields[0])
                if name == 'RegisterProfile':
                    if registration in profiles:
                        invocation.return_dbus_error('org.bluez.Error.AlreadyExists', 'Profile already registered')
                        return
                    if any(uuid.lower() == fields[1].lower() for uuid, _ in profiles.values()):
                        invocation.return_dbus_error('org.bluez.Error.NotPermitted', 'UUID already registered')
                        return
                    channel = variants(parameters.get_child_value(2)).get('Channel')
                    if channel is not None and channel.get_type_string() != 'q':
                        invocation.return_dbus_error('org.bluez.Error.InvalidArguments', 'Channel must be uint16')
                        return
                    profiles[registration] = (fields[1], fields[2])
                else:
                    profiles.pop(registration, None)
            elif interface == DEVICE and name == 'DisconnectProfile':
                stream = next((s for s in streams.values()
                    if s['path'] == path and s['registration'][0] == sender), None)
                if stream is not None:
                    stream['disconnects'].append(invocation)
                    def disconnected(conn, result, _data=None):
                        try:
                            conn.call_finish(result)
                        except GLib.Error:
                            pass
                        # Like BlueZ's disconn_reply, a callback reply closes
                        # ext_io before the Device1 call completes. A queued HUP
                        # cleanup remains delayed to exercise the ownership wait.
                        schedule_close(stream)
                    destination, profile_path = stream['registration']
                    connection.call(destination, profile_path, PROFILE, 'RequestDisconnection',
                        GLib.Variant('(o)', (path,)), None, Gio.DBusCallFlags.NONE,
                        3000, None, disconnected)
                    return
            elif name == 'GetAdvertisements':
                active = [(adapter, client, advert) for adapter, clients in advertisements.items()
                          for client, advert in sorted(clients)]
                invocation.return_value(GLib.Variant('(a(oss))', (active,)))
                return
            elif name == 'ReleaseAdvertisements':
                for adapter, clients in advertisements.items():
                    released = {entry for entry in clients if entry[1] == fields[0]}
                    clients.difference_update(released)
                    if released:
                        changed(adapter, ADVERTISING, advertising_instances(len(clients)))
                    for destination, advert in released:
                        log('ReleaseAdvertisement', adapter, [destination, advert])
                        connection.call(destination, advert, 'org.bluez.LEAdvertisement1', 'Release',
                            GLib.Variant('()', ()), None, Gio.DBusCallFlags.NONE, 2000, None, None)
            elif name == 'SetConnectableAvailable':
                if fields[0]:
                    changed(HCI0, ADAPTER, {'Connectable': GLib.Variant('b', False)})
                else:
                    objects[HCI0][ADAPTER].pop('Connectable', None)
            elif name == 'GetDiscovery':
                active = {client: filters.get(HCI0, {}).get(client, {}) for client in discovering.get(HCI0, set())}
                invocation.return_value(GLib.Variant('(a{sa{sv}})', (active,)))
                return
            elif name == 'GetStartDiscoveryCounts':
                invocation.return_value(GLib.Variant('(a{su})', (start_discovery_counts,)))
                return
            elif name == 'GetProfiles':
                invocation.return_value(GLib.Variant('(a(ss))', (list(profiles),)))
                return
            elif name == 'DropEarlyAcl':
                device_path = suffix_path(HCI0, fields[0])
                if device_path not in objects:
                    add(device_path, {DEVICE: {'ServiceData': GLib.Variant('a{sv}', {}),
                        'Adapter': GLib.Variant('o', HCI0), 'Connected': GLib.Variant('b', False)}})
                changed(device_path, DEVICE, {'Connected': GLib.Variant('b', True)})
                changed(device_path, DEVICE, {'Connected': GLib.Variant('b', False)})
            elif name == 'InjectConnection':
                if not profiles:
                    raise ValueError('No registered profile')
                registration = next((key for key, (_, options) in profiles.items() if options.get('Role') in (None, 'server') and 'Channel' in options), None)
                if registration is None:
                    raise ValueError('No registered server profile')
                destination, profile_path = registration
                # An optional adapter/suffix allows hotplug tests on hci1.
                parts = fields[0].split('/')
                if len(parts) not in (1, 2):
                    raise ValueError('Invalid device suffix')
                adapter_path = HCI0 if len(parts) == 1 else suffix_path('/org/bluez', parts[0])
                device_path = suffix_path(adapter_path, parts[-1])
                if adapter_path not in objects or not objects[adapter_path][ADAPTER]['Powered'].unpack():
                    raise ValueError('No powered adapter')
                if device_path not in objects:
                    add(device_path, {DEVICE: {'ServiceData': GLib.Variant('a{sv}', {}),
                        'Adapter': GLib.Variant('o', adapter_path)}})
                local, remote = socket.socketpair()
                stream = retain_stream(local, remote, device_path, registration, 'inbound')
                fd_list = Gio.UnixFDList.new()
                handle = fd_list.append(local.fileno())
                def injected(conn, result, _data=None):
                    try:
                        conn.call_with_unix_fd_list_finish(result)
                        outgoing = Gio.UnixFDList.new()
                        index = outgoing.append(remote.fileno())
                        invocation.return_value_with_unix_fd_list(GLib.Variant('(h)', (index,)), outgoing)
                        stream['peer'] = None
                        remote.close()
                    except GLib.Error:
                        # Keep the peer open on rejection too, so only connectd's
                        # shutdown can produce the HUP asserted by the harness.
                        invocation.return_dbus_error('org.bluez.Error.Rejected', 'Profile rejected connection')
                    finally:
                        finish_connection_reply(stream)
                try:
                    connection.call_with_unix_fd_list(destination, profile_path, PROFILE, 'NewConnection',
                        GLib.Variant('(oha{sv})', (device_path, handle, {})), GLib.VariantType.new('()'),
                        Gio.DBusCallFlags.NONE, 3000, fd_list, None, injected)
                except GLib.Error:
                    finish_connection_reply(stream)
                    close_stream(stream)
                    raise
                return
            elif name in ('Disconnect', 'ReleaseProfiles'):
                for destination, profile_path in list(profiles):
                    member = 'Release' if name == 'ReleaseProfiles' else 'RequestDisconnection'
                    params = GLib.Variant('()', ()) if name == 'ReleaseProfiles' else GLib.Variant('(o)', (suffix_path(HCI0, fields[0]),))
                    connection.call(destination, profile_path, PROFILE, member, params, None,
                        Gio.DBusCallFlags.NONE, 3000, None, None)
                if name == 'ReleaseProfiles':
                    profiles.clear()
            elif name in ('AddDevice', 'AddDeviceWithUUIDs', 'SetServiceData'):
                device_path = suffix_path(HCI0, fields[0])
                data = GLib.Variant('a{sv}', variants(parameters.get_child_value(1)))
                if name == 'SetServiceData':
                    uuids = objects[device_path][DEVICE].get('UUIDs', GLib.Variant('as', [])).unpack()
                else:
                    uuids = fields[2] if name == 'AddDeviceWithUUIDs' else []
                if not le_matches(HCI0, uuids):
                    invocation.return_value(GLib.Variant('()', ()))
                    return
                if name == 'SetServiceData':
                    changed(device_path, DEVICE, {'ServiceData': data})
                else:
                    add(device_path, {DEVICE: {'ServiceData': data, 'Adapter': GLib.Variant('o', HCI0),
                        'UUIDs': GLib.Variant('as', uuids)}})
            elif name == 'RemoveDevice':
                remove(suffix_path(HCI0, fields[0]))
            elif name == 'SetPowered':
                powered(HCI0, fields[0])
            elif name == 'AddAdapter':
                adapter_path = suffix_path('/org/bluez', fields[0])
                properties = removed_adapters.pop(adapter_path, None) or adapter_properties(fields[1])
                properties['Powered'] = GLib.Variant('b', fields[1])
                add(adapter_path, {ADVERTISING: advertising_properties(), ADAPTER: properties})
            elif name == 'RemoveAdapter':
                adapter_path = suffix_path('/org/bluez', fields[0])
                removed_adapters[adapter_path] = objects[adapter_path][ADAPTER].copy()
                remove(adapter_path)
            elif name == 'SetHangProperties':
                hang_properties = fields[0]
            elif name == 'InvalidatePowered':
                connection.emit_signal(None, HCI0, PROPS, 'PropertiesChanged',
                    GLib.Variant('(sa{sv}as)', (ADAPTER, {}, ['Powered'])))
            elif name == 'SetFlood':
                flood = fields[0]
            elif name in ('SetInProgress', 'SetInProgressWithClient'):
                in_progress = fields[0]
                in_progress_with_client = name == 'SetInProgressWithClient'
            elif name == 'SetDelay':
                delays[fields[0]] = fields[1]
            elif name == 'SetFailure':
                if fields[1]:
                    failures.add(fields[0])
                else:
                    failures.discard(fields[0])
            if delays.get(name):
                def reply():
                    invocation.return_value(GLib.Variant('()', ()))
                    return False
                GLib.timeout_add(delays[name], reply)
            else:
                invocation.return_value(GLib.Variant('()', ()))
        except (KeyError, ValueError, TypeError, OSError, GLib.Error) as error:
            invocation.return_dbus_error('org.freedesktop.DBus.Error.InvalidArgs', str(error))

    def owner_changed(_c, _s, _p, _i, _m, parameters):
        owner, _old, new = parameters.unpack()
        if not new:
            for entry in list(profiles):
                if entry[0] == owner:
                    profiles.pop(entry)
            for clients in filters.values():
                clients.pop(owner, None)
            for path, clients in advertisements.items():
                active = len(clients)
                clients.difference_update({entry for entry in clients if entry[0] == owner})
                if len(clients) != active:
                    changed(path, ADVERTISING, advertising_instances(len(clients)))
            for path, clients in discovering.items():
                if owner in clients:
                    clients.remove(owner)
                    changed(path, ADAPTER, {'Discovering': GLib.Variant('b', bool(clients))})

    register('/', MANAGER)
    register('/', CONTROL)
    register('/org/bluez', PROFILE_MANAGER)
    add(HCI0, {ADVERTISING: advertising_properties(), ADAPTER: adapter_properties(args.powered)})
    subscription = connection.signal_subscribe('org.freedesktop.DBus', 'org.freedesktop.DBus',
        'NameOwnerChanged', '/org/freedesktop/DBus', None, Gio.DBusSignalFlags.NONE, owner_changed)
    reply = connection.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus',
        'org.freedesktop.DBus', 'RequestName', GLib.Variant('(su)', ('org.bluez', 4)),
        GLib.VariantType.new('(u)'), Gio.DBusCallFlags.NONE, 5000, None)
    if reply.unpack()[0] != 1:
        raise SystemExit('org.bluez is already owned')
    for sig in (signal.SIGINT, signal.SIGTERM):
        GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, sig, lambda: (loop.quit(), False)[1])
    try:
        loop.run()
    finally:
        for stream in list(streams.values()):
            close_stream(stream)
        connection.signal_unsubscribe(subscription)
        for registration in registrations.values():
            connection.unregister_object(registration)
        connection.close_sync(None)


if __name__ == '__main__':
    main()
