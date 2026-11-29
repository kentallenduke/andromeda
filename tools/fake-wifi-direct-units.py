#!/usr/bin/env python3
"""Wi-Fi Direct fixture: user systemd jobs and a polkit grant on the private buses."""
import argparse
import json
from pathlib import Path
import socket
import subprocess

import gi

gi.require_version('Gio', '2.0')
from gi.repository import Gio, GLib  # noqa: E402

SYSTEMD = 'org.freedesktop.systemd1'
ROOT = '/org/freedesktop/systemd1'
MANAGER = SYSTEMD + '.Manager'
UNIT = SYSTEMD + '.Unit'
CONTROL = 'org.andromeda.FakeWifiDirectUnits'
POLKIT = 'org.freedesktop.PolicyKit1'
AUTHORITY = POLKIT + '.Authority'
AUTHORITY_PATH = '/org/freedesktop/PolicyKit1/Authority'
ACTION = 'io.github.kentallenduke.Andromeda.wifi-direct'
HELPER = '/usr/libexec/andromeda/andromeda-wifi-direct'
UNITS = {f'andromeda-wifi-direct-{verb}.service': verb for verb in ('add', 'del')}
PATHS = {name: f'{ROOT}/unit/{verb}' for name, verb in UNITS.items()}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('log', type=Path)
    parser.add_argument('--probe-only', action='store_true')
    args = parser.parse_args()
    session = Gio.bus_get_sync(Gio.BusType.SESSION, None)
    system = Gio.bus_get_sync(Gio.BusType.SYSTEM, None)
    subscribers = set()
    add_failure = ''
    add_mode = 'early'
    granted = True
    job_id = 0

    def log(method, **fields):
        with args.log.open('a', encoding='utf-8') as output:
            output.write(json.dumps({'method': method, **fields}) + '\n')

    # Model only the helper's bus contract. The helper's privileged operations
    # and recovery records have their own fixture.
    owned_index = None

    def operate(verb):
        nonlocal owned_index
        if verb == 'add':
            if station_index() is not None:
                raise ValueError('station exists')
            try:
                socket.if_nametoindex('aqsvrf0')
                vrf_exists = True
            except OSError:
                vrf_exists = False
            if vrf_exists == (add_mode == 'legacy'):
                raise ValueError('controller appeared in the wrong order')
            rename('bwu-direct0', 'aqsd0', enslave=add_mode == 'early')
            owned_index = station_index()
        else:
            if owned_index is not None and station_index() == owned_index:
                rename('aqsd0', 'bwu-direct0')
            owned_index = None

    def manager_method(connection, sender, _path, interface, method, parameters, invocation):
        nonlocal add_failure, add_mode, granted, job_id, owned_index
        args = parameters.unpack()
        if interface == CONTROL and method == 'SetAddFailure':
            add_failure, = args
            invocation.return_value(None)
        elif interface == CONTROL and method == 'SetAddMode':
            add_mode, = args
            assert add_mode in ('early', 'no-master', 'legacy')
            invocation.return_value(None)
        elif interface == CONTROL and method == 'SetGranted':
            granted, = args
            invocation.return_value(None)
        elif interface == CONTROL and method == 'AdoptStation':
            owned_index = station_index()
            invocation.return_value(None)
        elif method == 'LoadUnit' and args[0] in UNITS:
            if probe_only:
                log('LoadUnit', unit=args[0])
            invocation.return_value(GLib.Variant('(o)', (PATHS[args[0]],)))
        elif method == 'Subscribe':
            subscribers.add(sender)
            invocation.return_value(None)
        elif method in ('StartUnit', 'StopUnit') and args[0] in UNITS and args[1] == 'replace':
            assert sender in subscribers
            name, _mode = args
            verb = UNITS[name]
            result = 'done'
            if method == 'StartUnit':
                reason = add_failure if verb == 'add' else ''
                if probe_only or reason:
                    result = 'failed'
                else:
                    try:
                        operate(verb)
                    except (OSError, ValueError, subprocess.SubprocessError):
                        result = 'failed'
                if reason:
                    log('Unit-' + verb, result=result, reason=reason)
                else:
                    log('Unit-' + verb, result=result)
            job_id += 1
            job = f'{ROOT}/job/{job_id}'
            # Send the result before the method reply to exercise the subscription race.
            connection.emit_signal(sender, ROOT, MANAGER, 'JobRemoved',
                                   GLib.Variant('(uoss)', (job_id, job, name, result)))
            invocation.return_value(GLib.Variant('(o)', (job,)))
        else:
            invocation.return_dbus_error('org.freedesktop.DBus.Error.InvalidArgs', 'Unknown fixture unit or mode')

    def unit_property(_connection, _sender, _path, _interface, name):
        assert name == 'LoadState'
        return GLib.Variant('s', 'loaded')

    def authority_method(_connection, sender, _path, _interface, method, parameters, invocation):
        if probe_only:
            log('Polkit-' + method)
        if method == 'EnumerateActions':
            actions = [(ACTION, '', '', '', '', '', 0, 0, 0, {'org.freedesktop.policykit.exec.path': HELPER})]
            invocation.return_value(GLib.Variant('(a(ssssssuuua{ss}))', (actions,)))
        else:
            subject, action, details, flags, cancellation_id = parameters.unpack()
            assert (subject, action, details, flags, cancellation_id) == (
                ('system-bus-name', {'name': sender}), ACTION, {}, 0, '')
            invocation.return_value(GLib.Variant('((bba{ss}))', ((granted, False, {}),)))

    probe_only = args.probe_only
    user_interfaces = Gio.DBusNodeInfo.new_for_xml(f'''
<node>
  <interface name="{MANAGER}">
    <method name="LoadUnit"><arg type="s" direction="in"/><arg type="o" direction="out"/></method>
    <method name="Subscribe"/>
    <method name="StartUnit">
      <arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="o" direction="out"/>
    </method>
    <method name="StopUnit">
      <arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="o" direction="out"/>
    </method>
    <signal name="JobRemoved"><arg type="u"/><arg type="o"/><arg type="s"/><arg type="s"/></signal>
  </interface>
  <interface name="{CONTROL}">
    <method name="SetAddFailure"><arg type="s" direction="in"/></method>
    <method name="SetAddMode"><arg type="s" direction="in"/></method>
    <method name="SetGranted"><arg type="b" direction="in"/></method>
    <method name="AdoptStation"/>
  </interface>
  <interface name="{UNIT}"><property name="LoadState" type="s" access="read"/></interface>
</node>''')
    for interface in (MANAGER, CONTROL):
        session.register_object(ROOT, user_interfaces.lookup_interface(interface), manager_method, None, None)
    for path in PATHS.values():
        session.register_object(path, user_interfaces.lookup_interface(UNIT), None, unit_property, None)
    authority = Gio.DBusNodeInfo.new_for_xml(f'''
<node><interface name="{AUTHORITY}">
  <method name="EnumerateActions">
    <arg type="s" direction="in"/><arg type="a(ssssssuuua{{ss}})" direction="out"/>
  </method>
  <method name="CheckAuthorization">
    <arg type="(sa{{sv}})" direction="in"/><arg type="s" direction="in"/>
    <arg type="a{{ss}}" direction="in"/><arg type="u" direction="in"/><arg type="s" direction="in"/>
    <arg type="(bba{{ss}})" direction="out"/>
  </method>
</interface></node>''')
    system.register_object(AUTHORITY_PATH, authority.lookup_interface(AUTHORITY), authority_method, None, None)
    for connection, name in ((system, POLKIT), (session, SYSTEMD)):
        reply = connection.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus',
                                     'org.freedesktop.DBus', 'RequestName', GLib.Variant('(su)', (name, 4)),
                                     None, Gio.DBusCallFlags.NONE, 3000, None)
        assert reply.unpack() == (1,)
    print('READY', flush=True)
    GLib.MainLoop().run()


def station_index():
    try:
        return socket.if_nametoindex('aqsd0')
    except OSError:
        return None


def rename(before, after, *, enslave=False):
    commands = [(before, 'down'), (before, 'name', after)]
    if enslave:
        commands.append((after, 'master', 'aqsvrf0'))
    commands.append((after, 'up'))
    for command in commands:
        subprocess.run(['/usr/bin/ip', 'link', 'set', *command], check=True, timeout=2,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


if __name__ == '__main__':
    main()
