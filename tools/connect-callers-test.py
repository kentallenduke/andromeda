#!/usr/bin/env python3
"""Caller authorization regressions on connect-quickshare-test's private bus.

bwrap gives the caller a /.flatpak-info without installing a Flatpak or changing
the daemon's credential lookup.
"""
from pathlib import Path
import shutil
import subprocess
import sys

import gi

gi.require_version('Gio', '2.0')
from gi.repository import Gio, GLib  # noqa: E402

SERVICE = 'org.gnome.Andromeda.Connect'
ROOT = '/org/gnome/Andromeda/Connect'
IFACE = 'org.gnome.Andromeda.Connect1'
QS = IFACE + '.QuickShare'
DEVICE = IFACE + '.Device'
PROPS = 'org.freedesktop.DBus.Properties'
APP = 'org.gnome.Andromeda.Phone'
APP_PATH = '/org/gnome/Andromeda/Phone'
APP_IFACE = 'org.freedesktop.Application'


def call(bus, interface, method, signature='()', args=(), path=ROOT, service=SERVICE):
    return bus.call_sync(service, path, interface, method, GLib.Variant(signature, args),
        None, Gio.DBusCallFlags.NONE, 5000, None)


def expect_error(bus, reason, *args, detail=None):
    try:
        call(bus, *args)
    except GLib.Error as error:
        assert Gio.DBusError.get_remote_error(error) == 'org.freedesktop.DBus.Error.' + reason, (args[1], error)
        if detail is not None:
            assert detail in str(error), (args[1], error)
    else:
        raise AssertionError(args[1] + ' unexpectedly succeeded')


def native_calls(device):
    bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
    device_id = call(bus, PROPS, 'Get', '(ss)', (DEVICE, 'Id'), device).unpack()[0]
    key = call(bus, PROPS, 'Get', '(ss)', (DEVICE, 'VerificationKey'), device).unpack()[0]
    target = GLib.Variant('(ssbv)', (device_id, 'acceptPair', True, GLib.Variant('s', key)))
    # Check the caller gate even when the one-time migration is closed.
    expect_error(bus, 'AccessDenied', IFACE, 'ImportPairings', '(a(ssss))', ([],),
        detail='caller is not the GNOME Shell process')
    for request in [
            (IFACE, 'EnableFeature', '(s)', ('phone',)),
            (IFACE, 'DisableFeature', '(s)', ('phone',)),
            (PROPS, 'Set', '(ssv)', (IFACE, 'Features', GLib.Variant('as', []))),
            (PROPS, 'Set', '(ssv)', (QS, 'Visibility', GLib.Variant('s', 'everyone'))),
            (PROPS, 'Set', '(ssv)', (DEVICE, 'QuickShareTrusted', GLib.Variant('b', True)), device),
            (DEVICE, 'RequestPair', '()', (), device),
            (DEVICE, 'AcceptPair', '(s)', (key,), device),
            (APP_IFACE, 'ActivateAction', '(sava{sv})', ('device', [target], {}), APP_PATH, APP),
            (QS, 'StartDiscovery', '()', ()),
            (QS, 'StopDiscovery', '()', ()),
            (QS, 'AnswerTransfer', '(sb)', ('unknown', True)),
            (QS, 'SendFiles', '(sas)', ('unknown', ['/etc/hostname'])),
            (QS, 'PrepareFiles', '(sas)', ('unknown', ['/etc/hostname'])),
            (QS, 'SendText', '(ssb)', ('unknown', 'test', False)),
            (DEVICE, 'SendFiles', '(as)', (['/etc/hostname'],), device),
            (DEVICE, 'PrepareFiles', '(as)', (['/etc/hostname'],), device),
            (QS, 'StartTransfer', '(s)', ('unknown',))]:
        expect_error(bus, 'AccessDenied', *request)
    expect_error(bus, 'UnknownObject', QS, 'AnswerTransfer', '(sb)', ('unknown', False))
    expect_error(bus, 'Failed', DEVICE, 'RejectPair', '()', (), device)
    expect_error(bus, 'Failed', DEVICE, 'RejectPairKey', '(s)', (key,), device)
    print('Native non-Shell caller: import, approval, discovery, send and settings denied, declines allowed', flush=True)


def sandbox_calls(device):
    assert Path('/.flatpak-info').exists()
    bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)

    # Read-only properties and ObjectManager remain available to a sandbox.
    for interface, name, path in [(IFACE, 'Version', ROOT), (QS, 'Visibility', ROOT),
            (DEVICE, 'Paired', device)]:
        call(bus, PROPS, 'Get', '(ss)', (interface, name), path)
    call(bus, 'org.freedesktop.DBus.ObjectManager', 'GetManagedObjects')
    expect_error(bus, 'AccessDenied', IFACE, 'ImportPairings', '(a(ssss))', ([],),
        detail='caller is sandboxed or could not be identified')

    mutations = [
        (IFACE, 'EnableFeature', '(s)', ('phone',), ROOT),
        (IFACE, 'DisableFeature', '(s)', ('phone',), ROOT),
        (IFACE, 'Refresh', '()', (), ROOT),
        (QS, 'StartDiscovery', '()', (), ROOT),
        (QS, 'StopDiscovery', '()', (), ROOT),
        (QS, 'SendFiles', '(sas)', ('unknown', ['/etc/hostname']), ROOT),
        (QS, 'PrepareFiles', '(sas)', ('unknown', ['/etc/hostname']), ROOT),
        (QS, 'SendText', '(ssb)', ('unknown', 'test', False), ROOT),
        (QS, 'AnswerTransfer', '(sb)', ('unknown', True), ROOT),
        (QS, 'AnswerTransfer', '(sb)', ('unknown', False), ROOT),
        (QS, 'StartTransfer', '(s)', ('unknown',), ROOT),
        (QS, 'CancelTransfer', '(s)', ('unknown',), ROOT),
        (DEVICE, 'MountFiles', '()', (), device),
        (DEVICE, 'SendFiles', '(as)', (['/etc/hostname'],), device),
        (DEVICE, 'PrepareFiles', '(as)', (['/etc/hostname'],), device),
        (DEVICE, 'Ring', '()', (), device),
        (DEVICE, 'RequestPair', '()', (), device),
        (DEVICE, 'AcceptPair', '(s)', ('unknown',), device),
        (DEVICE, 'RejectPair', '()', (), device),
        (DEVICE, 'RejectPairKey', '(s)', ('unknown',), device),
        (DEVICE, 'Unpair', '()', (), device),
    ]
    for interface, name, value, path in [
            (IFACE, 'Features', GLib.Variant('as', []), ROOT),
            (IFACE, 'DeviceName', GLib.Variant('s', 'sandbox'), ROOT),
            (QS, 'Visibility', GLib.Variant('s', 'everyone'), ROOT),
            (QS, 'BluetoothScan', GLib.Variant('b', False), ROOT),
            (DEVICE, 'QuickShareTrusted', GLib.Variant('b', True), device)]:
        mutations.append((PROPS, 'Set', '(ssv)', (interface, name, value), path))
    for request in mutations:
        expect_error(bus, 'AccessDenied', *request)

    # The Phone Link notification buttons are a separate activation interface.
    for method, signature, args in [
            ('ActivateAction', '(sava{sv})', ('device', [], {})),
            ('Activate', '(a{sv})', ({},)), ('Open', '(asa{sv})', ([], {}))]:
        expect_error(bus, 'AccessDenied', APP_IFACE, method, signature, args, APP_PATH, APP)
    print('Sandbox callers: reads open, mutations AccessDenied', flush=True)


def main():
    if sys.argv[1] == '--sandbox':
        sandbox_calls(sys.argv[2])
        return
    fixture, device = sys.argv[1:]
    native_calls(device)
    if not shutil.which('bwrap'):
        print('SKIP sandbox callers: bwrap absent', flush=True)
        return
    marker = Path(fixture).resolve() / 'flatpak-info'
    marker.write_text('[Application]\nname=org.andromeda.Test\n', encoding='utf-8')
    # A read-only bind of / can't gain a new /.flatpak-info mount point, so build the
    # root from a tmpfs and bind the host trees the caller needs (bus sockets live
    # under /tmp or /run).
    prefix = ['bwrap', '--die-with-parent', '--tmpfs', '/']
    for tree in ('/usr', '/etc', '/tmp', '/run', '/home'):
        if Path(tree).exists():
            prefix += ['--bind', tree, tree]
    for name in ('bin', 'sbin', 'lib', 'lib64'):
        if Path('/' + name).is_symlink():
            prefix += ['--symlink', str(Path('/' + name).readlink()), '/' + name]
    prefix += ['--proc', '/proc', '--dev', '/dev', '--ro-bind', str(marker), '/.flatpak-info', '--']
    probe = subprocess.run(prefix + ['/usr/bin/true'], capture_output=True, timeout=5)
    if probe.returncode:
        print('SKIP sandbox callers: bwrap mount namespace unavailable', flush=True)
        return
    subprocess.run(prefix + [sys.executable, str(Path(__file__).resolve()), '--sandbox', device],
        check=True, timeout=30)


if __name__ == '__main__':
    main()
