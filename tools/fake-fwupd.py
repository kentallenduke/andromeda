#!/usr/bin/env python3
"""Private system-bus fwupd fixture. The release file contains only placeholder text.

fake-fwupd.py [--scenario PATH] reads an initial JSON object. At /,
org.andromeda.FakeFwupd.SetScenario(s json) replaces it and emits device and
property changes. StartInstall(s deviceId) simulates an install by another
client. GetCalls returns the observed method counts and last feature flags.
EmitChanged emits the same catalog signal as a refresh.
Omitted sections use defaults. The scenario fields are:

  devices: list of fwupd device dictionaries
  releases: device ID to ordered release dictionaries, or a fwupd error suffix
  remotes: extra remote dictionaries (the fixture adds its own directory remote)
  battery: BatteryLevel and BatteryThreshold (defaults 100 and 10)
  install: stepMs (default 150), error (optional fwupd error suffix), message
  request: a DeviceRequest dictionary sent during install (or null)
  devicesDelayMs: delay the GetDevices reply by this many milliseconds

DeviceRequest uses AppstreamId, UpdateMessage and RequestKind (1 post, 2
immediate). DeviceId defaults to the device being installed. AuthFailed ends
at the permission step. Other errors end after progress has been reported.
"""
import argparse
from collections import Counter
import json
import os
from pathlib import Path
import signal
import tempfile
from urllib.parse import unquote

import gi

gi.require_version('Gio', '2.0')
from gi.repository import Gio, GLib  # noqa: E402

NAME = 'org.freedesktop.fwupd'
CONTROL = 'org.andromeda.FakeFwupd'
PATH = '/'
PROPERTIES = {
    'DaemonVersion': 's', 'Status': 'u', 'Percentage': 'u', 'BatteryLevel': 'u',
    'BatteryThreshold': 'u', 'OnlyTrusted': 'b',
}
XML = f'''<node><interface name="{NAME}">
<method name="GetDevices"><arg type="aa{{sv}}" direction="out"/></method>
<method name="GetUpgrades"><arg type="s" direction="in"/><arg type="aa{{sv}}" direction="out"/></method>
<method name="GetRemotes"><arg type="aa{{sv}}" direction="out"/></method>
<method name="SetHints"><arg type="a{{ss}}" direction="in"/></method>
<method name="SetFeatureFlags"><arg type="t" direction="in"/></method>
<method name="Install"><arg type="s" direction="in"/><arg type="h" direction="in"/>
<arg type="a{{sv}}" direction="in"/></method>
<signal name="DeviceAdded"><arg type="a{{sv}}"/></signal>
<signal name="DeviceRemoved"><arg type="a{{sv}}"/></signal>
<signal name="DeviceChanged"><arg type="a{{sv}}"/></signal>
<signal name="DeviceRequest"><arg type="a{{sv}}"/></signal>
<signal name="Changed"/>
{''.join(f'<property name="{name}" type="{kind}" access="read"/>' for name, kind in PROPERTIES.items())}
</interface><interface name="{CONTROL}">
<method name="SetScenario"><arg type="s" direction="in"/></method>
<method name="StartInstall"><arg type="s" direction="in"/></method>
<method name="GetCalls"><arg type="a{{su}}" direction="out"/></method>
<method name="EmitChanged"/>
</interface></node>'''

DEVICE_FIELDS = {
    'DeviceId': 's', 'Name': 's', 'Vendor': 's', 'Version': 's', 'Flags': 't',
    'Icon': 'as', 'Plugin': 's', 'Problems': 't', 'BatteryLevel': 'u',
    'BatteryThreshold': 'u', 'Status': 'u', 'Percentage': 'u',
    'Guid': 'as',
}
RELEASE_FIELDS = {'AppstreamId': 's', 'Version': 's', 'Description': 's', 'Urgency': 'u',
                  'RemoteId': 's', 'Locations': 'as'}
REMOTE_FIELDS = {'RemoteId': 's', 'Type': 'u', 'Flags': 't', 'Enabled': 'b', 'ModificationTime': 't',
                 'FilenameCache': 's'}
REQUEST_FIELDS = {'DeviceId': 's', 'AppstreamId': 's', 'RequestKind': 'u', 'UpdateMessage': 's'}

IDLE = 1
DEVICE_RESTART = 4
DEVICE_WRITE = 5
DEVICE_VERIFY = 6
DEVICE_ERASE = 10
WAITING_FOR_AUTH = 11
WAITING_FOR_USER = 14
REQUEST_POST = 1
SHOW_PROBLEMS = 512
DIRECTORY_REMOTE = 'andromeda-fixture'


def variants(fields, types):
    return {key: GLib.Variant(types[key], value) for key, value in fields.items()}


def has_device_id(device, device_id):
    return device.get('DeviceId') == device_id


class FakeFwupd:
    def __init__(self, connection, payload):
        self.connection = connection
        self.payload = payload
        self.devices = []
        self.properties = {'DaemonVersion': '2.1.10', 'Status': IDLE, 'Percentage': 0, 'OnlyTrusted': True}
        self.active_device = None
        self.install_source = 0
        self.calls = Counter()
        self.feature_flags = {}
        self.delayed_replies = set()

    def emit(self, name, parameters=None):
        self.connection.emit_signal(None, PATH, NAME, name, parameters)

    def emit_dictionary(self, name, data, types):
        self.emit(name, GLib.Variant('(a{sv})', (variants(data, types),)))

    def set_properties(self, **values):
        changed = {key: value for key, value in values.items() if self.properties.get(key) != value}
        if changed:
            self.properties.update(changed)
            self.connection.emit_signal(None, PATH, 'org.freedesktop.DBus.Properties', 'PropertiesChanged',
                GLib.Variant('(sa{sv}as)', (NAME, variants(changed, PROPERTIES), [])))

    def device_data(self, device):
        if self.active_device is not None and has_device_id(device, self.active_device):
            return dict(device, Status=self.properties['Status'], Percentage=self.properties['Percentage'])
        return device

    def set_scenario(self, scenario):
        devices = scenario.get('devices', [])
        releases = scenario.get('releases', {})
        remotes = [remote for remote in scenario.get('remotes', []) if remote['RemoteId'] != DIRECTORY_REMOTE]
        remote = {'RemoteId': DIRECTORY_REMOTE, 'Type': 3, 'Flags': 1, 'Enabled': True,
                  'FilenameCache': str(self.payload.parent)}
        remotes.append(remote)
        battery = {'BatteryLevel': 100, 'BatteryThreshold': 10} | scenario.get('battery', {})
        request = scenario.get('request')
        install = scenario.get('install', {})
        delay = scenario.get('devicesDelayMs', 0)
        if not isinstance(delay, int) or not 0 <= delay <= 0xffffffff:
            raise ValueError('devicesDelayMs must be a non-negative integer')

        # Validate the replacement before making any of it visible on D-Bus.
        for device in devices:
            variants(device, DEVICE_FIELDS)
        for entries in releases.values():
            if not isinstance(entries, str):
                for release in entries:
                    variants(release, RELEASE_FIELDS)
        for remote in remotes:
            variants(remote, REMOTE_FIELDS)
        variants(battery, {'BatteryLevel': 'u', 'BatteryThreshold': 'u'})
        if request is not None:
            variants(request, REQUEST_FIELDS)
        step_ms = install.get('stepMs', 150)
        if not isinstance(step_ms, int) or not 1 <= step_ms <= 0xffffffff:
            raise ValueError('install.stepMs must be a positive integer')
        if 'error' in install:
            error = install['error']
            if not isinstance(error, str) or not Gio.dbus_is_interface_name(error if '.' in error else f'{NAME}.{error}'):
                raise ValueError('install.error must be a D-Bus error name or suffix')
        if 'message' in install and not isinstance(install['message'], str):
            raise ValueError('install.message must be a string')

        before = {device['DeviceId']: device for device in self.devices if device.get('DeviceId')}
        after = {device['DeviceId']: device for device in devices if device.get('DeviceId')}
        self.devices, self.releases, self.remotes = devices, releases, remotes
        self.request, self.install = request, install
        self.devices_delay = delay
        self.set_properties(**battery)
        for device_id, device in before.items():
            if device_id not in after:
                self.emit_dictionary('DeviceRemoved', device, DEVICE_FIELDS)
        for device_id, device in after.items():
            if device_id not in before:
                self.emit_dictionary('DeviceAdded', self.device_data(device), DEVICE_FIELDS)
            elif device != before[device_id]:
                self.emit_dictionary('DeviceChanged', self.device_data(device), DEVICE_FIELDS)
        self.emit('Changed')

    def get_property(self, _connection, _sender, _path, _interface, key):
        return GLib.Variant(PROPERTIES[key], self.properties[key])

    @staticmethod
    def return_error(invocation, name, message):
        invocation.return_dbus_error(name if '.' in name else f'{NAME}.{name}', message)

    def find_device(self, device_id):
        return next((device for device in self.devices if has_device_id(device, device_id)), None)

    def get_upgrades(self, invocation, sender, device_id):
        device = self.find_device(device_id)
        if device is None:
            self.return_error(invocation, 'NotFound', 'Device is unavailable')
            return
        entries = self.releases.get(device_id, [])
        if device.get('Problems') and not self.feature_flags.get(sender, 0) & SHOW_PROBLEMS:
            entries = []
        if isinstance(entries, str) or not entries:
            self.return_error(invocation, entries or 'NothingToDo', 'No upgrades available')
            return
        # Always use the generated local file, even when the scenario supplies locations.
        releases = [dict(release, RemoteId=DIRECTORY_REMOTE, Locations=[f'file://{self.payload}'])
                    for release in entries]
        invocation.return_value(GLib.Variant('(aa{sv})', ([variants(r, RELEASE_FIELDS) for r in releases],)))

    def start_install(self, invocation, device_id):
        if self.active_device is not None:
            self.return_error(invocation, 'Busy', 'An install is already running')
            return
        device = self.find_device(device_id)
        if device is None:
            self.return_error(invocation, 'NotFound', 'Device is unavailable')
            return
        releases = self.releases.get(device_id)
        if not isinstance(releases, list) or not releases:
            self.return_error(invocation, 'NothingToDo', 'No upgrades available')
            return
        version = releases[0].get('Version')
        if not version:
            self.return_error(invocation, 'InvalidFile', 'Release has no version')
            return

        self.active_device = device_id
        error = self.install.get('error')
        message = self.install.get('message', 'The simulated install failed')
        request = self.request
        if request is not None:
            request = {'DeviceId': device_id, 'RequestKind': 2} | request
        post = request is not None and request['RequestKind'] == REQUEST_POST

        def progress(status, percentage):
            self.set_properties(Status=status, Percentage=percentage)
            current = self.find_device(device_id)
            if current is not None:
                self.emit_dictionary('DeviceChanged', self.device_data(current), DEVICE_FIELDS)

        def finish(failure=None, reason=message):
            current = self.find_device(device_id)
            self.active_device = None
            self.install_source = 0
            if current is not None:
                current.update(Status=IDLE, Percentage=0)
            if failure is None:
                current['Version'] = version
                if self.releases.get(device_id) == releases:
                    self.releases[device_id] = []
                if post:
                    self.emit_dictionary('DeviceRequest', request, REQUEST_FIELDS)
            progress(IDLE, 0)
            self.emit('Changed')
            if failure is None:
                invocation.return_value(None)
            else:
                self.return_error(invocation, failure, reason)
            return GLib.SOURCE_REMOVE

        steps = [(DEVICE_ERASE, 0), (DEVICE_WRITE, 15), (DEVICE_WRITE, 62)]
        if request is not None and not post:
            steps.append((WAITING_FOR_USER, 0))
        steps.extend([(DEVICE_VERIFY, 85), (DEVICE_RESTART, 100)])
        remaining = iter(steps)

        def advance():
            if self.find_device(device_id) is None:
                return finish('NotFound', 'Device was removed during the install')
            if error in ('AuthFailed', f'{NAME}.AuthFailed'):
                return finish(error)
            stage = next(remaining, None)
            if stage is None:
                return finish(error)
            status, percentage = stage
            progress(status, percentage)
            if status == WAITING_FOR_USER:
                self.emit_dictionary('DeviceRequest', request, REQUEST_FIELDS)
            return GLib.SOURCE_CONTINUE

        progress(WAITING_FOR_AUTH, 0)
        self.install_source = GLib.timeout_add(self.install.get('stepMs', 150), advance)

    def method_call(self, _connection, sender, _path, _interface, method, parameters, invocation):
        try:
            self.calls[method] += 1
            if method == 'GetDevices':
                devices = [variants(self.device_data(device), DEVICE_FIELDS) for device in self.devices]

                def respond():
                    if devices:
                        invocation.return_value(GLib.Variant('(aa{sv})', (devices,)))
                    else:
                        self.return_error(invocation, 'NothingToDo', 'No devices found')

                if self.devices_delay:
                    def respond_delayed():
                        self.delayed_replies.remove(source)
                        respond()
                        return GLib.SOURCE_REMOVE
                    source = GLib.timeout_add(self.devices_delay, respond_delayed)
                    self.delayed_replies.add(source)
                else:
                    respond()
            elif method == 'GetUpgrades':
                self.get_upgrades(invocation, sender, parameters.unpack()[0])
            elif method == 'GetRemotes':
                remotes = [variants(remote, REMOTE_FIELDS) for remote in self.remotes]
                invocation.return_value(GLib.Variant('(aa{sv})', (remotes,)))
            elif method in ('Install', 'StartInstall'):
                # The handle and options are ignored. No file descriptor is opened by the fake.
                self.start_install(invocation, parameters.unpack()[0])
            elif method == 'GetCalls':
                invocation.return_value(GLib.Variant('(a{su})', (dict(self.calls),)))
            else:
                if method == 'SetScenario':
                    self.set_scenario(json.loads(parameters.unpack()[0]))
                elif method == 'EmitChanged':
                    self.emit('Changed')
                elif method == 'SetFeatureFlags':
                    self.feature_flags[sender] = self.calls['FeatureFlags'] = parameters.unpack()[0]
                invocation.return_value(None)
        except (AttributeError, KeyError, OverflowError, TypeError, ValueError, GLib.Error) as error:
            self.return_error(invocation, 'org.freedesktop.DBus.Error.InvalidArgs', str(error))


def private_bus_address():
    address = os.environ.get('DBUS_SYSTEM_BUS_ADDRESS', '')
    system_sockets = {os.path.realpath(path) for path in
                      ('/run/dbus/system_bus_socket', '/var/run/dbus/system_bus_socket')}
    for entry in address.split(';'):
        transport, _, options = entry.partition(':')
        paths = [unquote(option.partition('=')[2]) for option in options.split(',')
                 if option.startswith(('path=', 'abstract='))]
        if transport != 'unix' or not any(paths) or any(os.path.realpath(path) in system_sockets for path in paths):
            raise SystemExit('Set DBUS_SYSTEM_BUS_ADDRESS to a private D-Bus socket')
    return address


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--scenario', type=Path)
    args = parser.parse_args()
    address = private_bus_address()
    scenario = json.loads(args.scenario.read_text(encoding='utf-8')) if args.scenario else {}
    with tempfile.TemporaryDirectory(prefix='andromeda-fwupd-') as directory:
        payload = Path(directory) / 'fixture.cab'
        payload.write_text('Andromeda test payload\n', encoding='utf-8')
        connection = Gio.DBusConnection.new_for_address_sync(address,
            Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION, None, None)
        fixture = FakeFwupd(connection, payload)
        fixture.set_scenario(scenario)
        node = Gio.DBusNodeInfo.new_for_xml(XML)
        for interface in node.interfaces:
            connection.register_object(PATH, interface, fixture.method_call, fixture.get_property, None)
        reply = connection.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus',
            'RequestName', GLib.Variant('(su)', (NAME, 4)), GLib.VariantType.new('(u)'),
            Gio.DBusCallFlags.NONE, 5000, None)
        if reply.unpack()[0] != 1:
            raise SystemExit(f'{NAME} is already owned')
        loop = GLib.MainLoop()

        def stop():
            loop.quit()
            return GLib.SOURCE_REMOVE

        for sig in (signal.SIGINT, signal.SIGTERM):
            GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, sig, stop)
        print('Ready', flush=True)
        try:
            loop.run()
        finally:
            if fixture.install_source:
                GLib.source_remove(fixture.install_source)
            for source in fixture.delayed_replies:
                GLib.source_remove(source)
            connection.close_sync(None)


if __name__ == '__main__':
    main()
