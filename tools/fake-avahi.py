#!/usr/bin/env python3
"""Private system-bus Avahi fixture; no mDNS sockets or real LAN traffic.

fake-avahi.py --log /tmp/avahi.jsonl [--bus-address ADDRESS]
Uses DBUS_SYSTEM_BUS_ADDRESS by default. Logs calls as JSON lines; --commit-state
can exercise the receiver's bounded collision/failure retry. Test-only controls
at / (org.andromeda.FakeAvahi) manage browse items and inject setup or browser failures.
Start emits the snapshot before replying to exercise subscribe-before-Start ordering.
"""
import argparse
import json
import os
import signal

import gi

gi.require_version('Gio', '2.0')
from gi.repository import Gio, GLib  # noqa: E402

SERVER_METHODS = '''
<method name="EntryGroupNew"><arg type="o" direction="out"/></method>
<method name="ResolveService"><arg type="i" direction="in"/><arg type="i" direction="in"/><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="i" direction="in"/><arg type="u" direction="in"/>
<arg type="i" direction="out"/><arg type="i" direction="out"/><arg type="s" direction="out"/><arg type="s" direction="out"/><arg type="s" direction="out"/><arg type="s" direction="out"/><arg type="i" direction="out"/><arg type="s" direction="out"/><arg type="q" direction="out"/><arg type="aay" direction="out"/><arg type="u" direction="out"/></method>
'''
BROWSER_FACTORY = '''<method name="{}"><arg type="i" direction="in"/><arg type="i" direction="in"/><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="u" direction="in"/><arg type="o" direction="out"/></method>'''
SERVERS = f'''<node>
<interface name="org.freedesktop.Avahi.Server">
{SERVER_METHODS}{BROWSER_FACTORY.format('ServiceBrowserNew')}
</interface>
<interface name="org.freedesktop.Avahi.Server2">
{SERVER_METHODS}{BROWSER_FACTORY.format('ServiceBrowserPrepare')}
</interface>
</node>'''
GROUP = '''<node><interface name="org.freedesktop.Avahi.EntryGroup">
<method name="AddService"><arg type="i" direction="in"/><arg type="i" direction="in"/><arg type="u" direction="in"/><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="q" direction="in"/><arg type="aay" direction="in"/></method>
<method name="Commit"/><method name="Reset"/><method name="Free"/>
<method name="GetState"><arg type="i" direction="out"/></method>
<signal name="StateChanged"><arg type="i"/><arg type="s"/></signal>
</interface></node>'''
BROWSER = '''<node><interface name="org.freedesktop.Avahi.ServiceBrowser">
<method name="Start"/><method name="Free"/>
<signal name="ItemNew"><arg type="i"/><arg type="i"/><arg type="s"/><arg type="s"/><arg type="s"/><arg type="u"/></signal>
<signal name="ItemRemove"><arg type="i"/><arg type="i"/><arg type="s"/><arg type="s"/><arg type="s"/><arg type="u"/></signal>
<signal name="Failure"><arg type="s"/></signal>
<signal name="AllForNow"/>
</interface></node>'''
CONTROL = '''<node><interface name="org.andromeda.FakeAvahi">
<method name="AddBrowseItem"><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="q" direction="in"/><arg type="aay" direction="in"/></method>
<method name="RemoveBrowseItem"><arg type="s" direction="in"/></method>
<method name="SetPublicationBrowsing"><arg type="b" direction="in"/></method>
<method name="SetPrepareFailure"><arg type="b" direction="in"/></method>
<method name="FailBrowsers"/>
</interface></node>'''


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--log', required=True)
    parser.add_argument('--bus-address')
    parser.add_argument('--publication-address', default='127.0.0.1')
    parser.add_argument('--commit-state', type=int, choices=(2, 3, 4), default=2)
    args = parser.parse_args()
    address = args.bus_address or os.environ['DBUS_SYSTEM_BUS_ADDRESS']
    connection = Gio.DBusConnection.new_for_address_sync(address,
        Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION,
        None, None)
    loop = GLib.MainLoop()
    groups = {}
    browsers = {}
    browse_items = {}
    published_items = {}
    registrations = {}
    serial = 0
    prepare_failure = False
    publication_browsing = False

    def log(method, path, interface, fields):
        with open(args.log, 'a', encoding='utf-8') as output:
            output.write(json.dumps({'method': method, 'path': path, 'interface': interface,
                'args': fields}) + '\n')

    def state(path, number):
        if path in groups:
            groups[path]['state'] = number
            connection.emit_signal(None, path, 'org.freedesktop.Avahi.EntryGroup',
                'StateChanged', GLib.Variant('(is)', (number, '')))
            sync_publications()
        return False

    def item(path, member, name):
        connection.emit_signal(browsers[path]['owner'], path,
            'org.freedesktop.Avahi.ServiceBrowser', member,
            GLib.Variant('(iisssu)', (1, 0, name, '_FC9F5ED42C8A._tcp', 'local', 0)))

    def sync_publications():
        nonlocal published_items
        next_items = {}
        if publication_browsing:
            for group in groups.values():
                service = group.get('service')
                if group['state'] == 2 and service is not None:
                    next_items[service[3]] = (args.publication_address, service[7], service[8])
        previous, published_items = published_items, next_items
        for path, browser in browsers.items():
            if browser['started']:
                for name in previous.keys() - published_items.keys():
                    item(path, 'ItemRemove', name)
                for name, data in published_items.items():
                    if previous.get(name) != data:
                        item(path, 'ItemNew', name)

    def start_browser(path):
        browser = browsers.get(path)
        if browser is not None and not browser['started']:
            browser['started'] = True
            for service in browse_items | published_items:
                item(path, 'ItemNew', service)
            connection.emit_signal(browser['owner'], path, 'org.freedesktop.Avahi.ServiceBrowser',
                'AllForNow', GLib.Variant('()', ()))
        return False

    def method(_connection, _sender, path, interface, name, parameters, invocation):
        nonlocal serial, prepare_failure, publication_browsing
        fields = parameters.unpack()
        log(name, path, interface,
            [] if name in ('AddBrowseItem', 'RemoveBrowseItem', 'ResolveService') else fields)
        if name == 'ServiceBrowserPrepare' and prepare_failure:
            invocation.return_dbus_error('org.freedesktop.Avahi.Failure', 'Fixture prepare failure')
        elif name in ('EntryGroupNew', 'ServiceBrowserNew', 'ServiceBrowserPrepare'):
            serial += 1
            new = f'/org/freedesktop/Avahi/{"EntryGroup" if name == "EntryGroupNew" else "ServiceBrowser"}{serial}'
            xml = GROUP if name == 'EntryGroupNew' else BROWSER
            registrations[new] = connection.register_object(new,
                Gio.DBusNodeInfo.new_for_xml(xml).interfaces[0], method, None, None)
            if name == 'EntryGroupNew':
                groups[new] = {'state': 0, 'owner': _sender}
            else:
                browsers[new] = {'owner': _sender, 'started': False}
            invocation.return_value(GLib.Variant('(o)', (new,)))
            if name == 'ServiceBrowserNew':
                GLib.idle_add(start_browser, new)
        elif name == 'ResolveService':
            service = browse_items.get(fields[2]) or published_items.get(fields[2])
            if service is None:
                invocation.return_dbus_error('org.freedesktop.Avahi.NotFoundError', 'No fixture service')
            else:
                address, port, txt = service
                invocation.return_value(GLib.Variant('(iissssisqaayu)',
                    (fields[0], fields[1], fields[2], fields[3], fields[4], 'fixture.local',
                     0, address, port, txt, 0)))
        elif name == 'AddBrowseItem':
            browse_items[fields[0]] = fields[1:]
            for browser, data in browsers.items():
                if data['started']:
                    item(browser, 'ItemNew', fields[0])
            invocation.return_value(GLib.Variant('()', ()))
        elif name == 'RemoveBrowseItem':
            browse_items.pop(fields[0], None)
            for browser, data in browsers.items():
                if data['started']:
                    item(browser, 'ItemRemove', fields[0])
            invocation.return_value(GLib.Variant('()', ()))
        elif name == 'SetPrepareFailure':
            prepare_failure = fields[0]
            invocation.return_value(GLib.Variant('()', ()))
        elif name == 'SetPublicationBrowsing':
            publication_browsing = fields[0]
            sync_publications()
            invocation.return_value(GLib.Variant('()', ()))
        elif name == 'FailBrowsers':
            for browser, data in browsers.items():
                if data['started']:
                    connection.emit_signal(data['owner'], browser,
                        'org.freedesktop.Avahi.ServiceBrowser', 'Failure',
                        GLib.Variant('(s)', ('Fixture browser failure',)))
            invocation.return_value(GLib.Variant('()', ()))
        elif name == 'Start':
            start_browser(path)
            invocation.return_value(GLib.Variant('()', ()))
        elif name == 'GetState':
            invocation.return_value(GLib.Variant('(i)', (groups[path]['state'],)))
        else:
            invocation.return_value(GLib.Variant('()', ()))
            if name == 'AddService':
                groups[path]['service'] = fields
            elif name == 'Commit':
                GLib.idle_add(state, path, args.commit_state)
            elif name == 'Reset':
                state(path, 0)
            elif name == 'Free':
                connection.unregister_object(registrations.pop(path))
                if groups.pop(path, None) is not None:
                    sync_publications()
                browsers.pop(path, None)

    for interface in Gio.DBusNodeInfo.new_for_xml(SERVERS).interfaces:
        registrations[interface.name] = connection.register_object('/', interface, method, None, None)
    registrations['control'] = connection.register_object('/',
        Gio.DBusNodeInfo.new_for_xml(CONTROL).interfaces[0], method, None, None)
    def owner_changed(_c, _s, _p, _i, _m, parameters):
        owner, _old, new = parameters.unpack()
        if not new:
            for path, data in list(browsers.items()):
                if data['owner'] == owner:
                    connection.unregister_object(registrations.pop(path))
                    del browsers[path]
            for path, data in list(groups.items()):
                if data['owner'] == owner:
                    connection.unregister_object(registrations.pop(path))
                    del groups[path]
            sync_publications()

    subscription = connection.signal_subscribe('org.freedesktop.DBus', 'org.freedesktop.DBus',
        'NameOwnerChanged', '/org/freedesktop/DBus', None, Gio.DBusSignalFlags.NONE, owner_changed)
    reply = connection.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus',
        'org.freedesktop.DBus', 'RequestName', GLib.Variant('(su)', ('org.freedesktop.Avahi', 4)),
        GLib.VariantType.new('(u)'), Gio.DBusCallFlags.NONE, 5000, None)
    if reply.unpack()[0] != 1:
        raise SystemExit('org.freedesktop.Avahi is already owned')
    for sig in (signal.SIGINT, signal.SIGTERM):
        GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, sig, lambda: (loop.quit(), False)[1])
    try:
        loop.run()
    finally:
        connection.signal_unsubscribe(subscription)
        for registration in registrations.values():
            connection.unregister_object(registration)
        connection.close_sync(None)


if __name__ == '__main__':
    main()
