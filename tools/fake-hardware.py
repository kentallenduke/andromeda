#!/usr/bin/env python3
"""Usage: tools/fake-hardware.py PROFILE --bus ADDRESS [--session-bus ADDRESS]."""

import argparse
from pathlib import Path
import runpy
import signal

from gi.repository import Gio, GLib

from hw_profiles import KEYBOARD_BUS, KEYBOARD_INTERFACE, KEYBOARD_PATH, PROFILES

UPOWER = 'org.freedesktop.UPower'
POWER_MODES = ('power-saver', 'balanced', 'performance')
DBUS = 'org.freedesktop.DBus'


class FixtureBus:
    def __init__(self, address):
        flags = (Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT
                 | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION)
        self.bus = Gio.DBusConnection.new_for_address_sync(address, flags, None, None)
        self.objects = {}

    def own(self, name):
        reply = self.bus.call_sync(DBUS, '/org/freedesktop/DBus', DBUS, 'RequestName',
                                   GLib.Variant('(su)', (name, 4)), GLib.VariantType.new('(u)'),
                                   Gio.DBusCallFlags.NONE, 5000, None)
        if reply.unpack() != (1,):
            raise RuntimeError(f'Could not own {name} on the private bus')

    def add(self, path, interface, properties, methods=None, setters=None):
        methods = methods or {}
        setters = setters or {}
        values = {key: GLib.Variant(*value) for key, value in properties.items()}
        self.objects.setdefault(path, {})[interface] = values
        xml = [f'<node><interface name="{interface}">']
        for key, value in values.items():
            access = 'readwrite' if key in setters else 'read'
            xml.append(f'<property name="{key}" type="{value.get_type_string()}" access="{access}"/>')
        for name, (inputs, outputs, _handler) in methods.items():
            xml.append(f'<method name="{name}">')
            for types, direction in ((inputs, 'in'), (outputs, 'out')):
                xml.extend(f'<arg type="{kind}" direction="{direction}"/>' for kind in types)
            xml.append('</method>')
        xml.append('</interface></node>')
        node = Gio.DBusNodeInfo.new_for_xml(''.join(xml))

        def call(_bus, _sender, _path, _interface, name, params, invocation):
            _, outputs, handler = methods[name]
            result = handler(*params.unpack())
            invocation.return_value(GLib.Variant('(' + ''.join(outputs) + ')', result))

        def get(_bus, _sender, _path, _interface, name):
            return values[name]

        def set_value(_bus, _sender, _path, _interface, name, value):
            return setters[name](value.unpack())

        self.bus.register_object(path, node.interfaces[0], call, get, set_value if setters else None)

    def update(self, path, interface, key, value):
        properties = self.objects[path][interface]
        changed = GLib.Variant(properties[key].get_type_string(), value)
        if properties[key] != changed:
            properties[key] = changed
            self.bus.emit_signal(None, path, DBUS + '.Properties', 'PropertiesChanged',
                                 GLib.Variant('(sa{sv}as)', (interface, {key: changed}, [])))


def register_upower(fixture, charge):
    root = '/org/freedesktop/UPower'
    display = root + '/devices/DisplayDevice'
    battery = root + '/devices/battery_BAT0'
    line = root + '/devices/line_power_AC'
    devices = [line, battery] if charge else [line]
    fixture.add(root, UPOWER, {
        'DaemonVersion': ('s', '1.90.0'), 'OnBattery': ('b', bool(charge)),
        'LidIsPresent': ('b', bool(charge)), 'LidIsClosed': ('b', False),
    }, {
        'EnumerateDevices': ((), ('ao',), lambda: (devices,)),
        'GetDisplayDevice': ((), ('o',), lambda: (display,)),
        'GetCriticalAction': ((), ('s',), lambda: ('PowerOff',)),
    })

    device = UPOWER + '.Device'
    battery_props = {
        'Type': ('u', 2 if charge else 0),
        'PowerSupply': ('b', bool(charge)),
        'IsPresent': ('b', bool(charge)),
        'IsRechargeable': ('b', bool(charge)),
        'Percentage': ('d', charge),
        'State': ('u', 2 if charge else 0),  # Discharging
        'WarningLevel': ('u', 3 if charge == 7 else 1),  # Low, or none
        'Energy': ('d', 0.6 * charge), 'EnergyFull': ('d', 60.0 if charge else 0.0),
        'EnergyRate': ('d', 10.0 if charge else 0.0), 'TimeToEmpty': ('x', 216 * charge),
        'TimeToFull': ('x', 0), 'ChargeThresholdEnabled': ('b', bool(charge)),
        'ChargeThresholdSupported': ('b', bool(charge)),
        'IconName': ('s', 'battery-caution-symbolic' if charge == 7
                     else 'battery-good-symbolic' if charge else 'battery-missing-symbolic'),
    }
    fixture.add(display, device, battery_props)
    if charge:
        def enable_threshold(enabled):
            for path in (battery, display):
                fixture.update(path, device, 'ChargeThresholdEnabled', enabled)
            return ()

        fixture.add(battery, device, {**battery_props, 'Model': ('s', 'Fixture battery'),
                                      'NativePath': ('s', 'BAT0')},
                    {'EnableChargeThreshold': (('b',), (), enable_threshold)})
    fixture.add(line, device, {
        'Type': ('u', 1), 'Online': ('b', not charge), 'PowerSupply': ('b', True),
        'IsPresent': ('b', True), 'NativePath': ('s', 'AC'),
    })
    fixture.own(UPOWER)


def register_power_profiles(fixture, active):
    endpoints = (
        ('org.freedesktop.UPower.PowerProfiles', '/org/freedesktop/UPower/PowerProfiles'),
        ('net.hadess.PowerProfiles', '/net/hadess/PowerProfiles'),
    )

    def set_active(value):
        if value not in POWER_MODES:
            return False
        for name, path in endpoints:
            fixture.update(path, name, 'ActiveProfile', value)
        return True

    profiles = [{'Profile': GLib.Variant('s', mode), 'Driver': GLib.Variant('s', 'placeholder')}
                for mode in POWER_MODES]
    for name, path in endpoints:
        fixture.add(path, name, {
            'ActiveProfile': ('s', active), 'Profiles': ('aa{sv}', profiles),
            'PerformanceDegraded': ('s', ''), 'PerformanceInhibited': ('s', ''),
            'Actions': ('as', []), 'ActiveProfileHolds': ('aa{sv}', []),
        }, setters={'ActiveProfile': set_active})
        fixture.own(name)


def register_sensor(fixture):
    name = 'net.hadess.SensorProxy'
    fixture.add('/net/hadess/SensorProxy', name, {
        'HasAmbientLight': ('b', True), 'LightLevel': ('d', 220.0), 'LightLevelUnit': ('s', 'lux'),
        'HasAccelerometer': ('b', False), 'HasProximity': ('b', False),
    }, {
        'ClaimLight': ((), (), tuple),
        'ReleaseLight': ((), (), tuple),
    })
    fixture.own(name)


def register_keyboard(fixture, steps, brightness):
    def set_brightness(value):
        if not 0 <= value <= 100:
            return False
        fixture.update(KEYBOARD_PATH, KEYBOARD_INTERFACE, 'Brightness', value)
        return True

    fixture.add(KEYBOARD_PATH, KEYBOARD_INTERFACE, {'Brightness': ('i', brightness), 'Steps': ('i', steps)},
                setters={'Brightness': set_brightness})
    fixture.own(KEYBOARD_BUS)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('profile', choices=PROFILES)
    parser.add_argument('--bus', required=True)
    parser.add_argument('--session-bus')
    args = parser.parse_args()
    loop = GLib.MainLoop()
    system = FixtureBus(args.bus)
    system.bus.connect('closed', lambda *_args: loop.quit())
    profile = PROFILES[args.profile]
    if profile.power_mode:
        register_upower(system, profile.charge)
        register_power_profiles(system, profile.power_mode)
    if profile.network:
        nm = runpy.run_path(str(Path(__file__).with_name('fake-networkmanager.py')))
        nm['register_ui_network'](system, profile.network)
        system.own(nm['NM'])
    if profile.charge:
        register_sensor(system)
    if args.session_bus:
        session = FixtureBus(args.session_bus)
        session.bus.connect('closed', lambda *_args: loop.quit())
        if profile.keyboard_steps:
            register_keyboard(session, profile.keyboard_steps, profile.keyboard_brightness)

    # The launcher waits for this name before starting Shell.
    name = 'org.gnome.DisplayManager'
    system.add('/org/gnome/DisplayManager/Manager', name + '.Manager', {'Version': ('s', '49.0')}, {
        'RegisterDisplay': ((), (), tuple),
        'RegisterSession': ((), (), tuple),
    })
    system.own(name)
    GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, signal.SIGTERM, lambda: loop.quit() or False)
    loop.run()


if __name__ == '__main__':
    main()
