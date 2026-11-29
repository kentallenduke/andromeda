#!/usr/bin/env python3
"""Quick Share NetworkManager fixture on a private system bus. The test supplies veths."""
import argparse
import ipaddress
import json
import os
import pwd
import re
import signal
import socket
import subprocess

import gi

gi.require_version('Gio', '2.0')
from gi.repository import Gio, GLib  # noqa: E402

NM = 'org.freedesktop.NetworkManager'
ROOT = '/org/freedesktop/NetworkManager'
LAN_DEVICE = ROOT + '/Devices/3'
WIFI_DEVICE = ROOT + '/Devices/4'
AP = ROOT + '/AccessPoint/1'
STATION_DEVICE = ROOT + '/Devices/5'
PRIMARY_WIFI = ROOT + '/Devices/6'
VRF_DEVICE = ROOT + '/Devices/7'
SECONDARY_WIFI = ROOT + '/Devices/8'
SECONDARY_AP = ROOT + '/AccessPoint/2'
VRF_PROFILE = ROOT + '/Settings/2'
VRF_ACTIVE = ROOT + '/ActiveConnection/2'
PROFILE = ROOT + '/Settings/1'
ACTIVE = ROOT + '/ActiveConnection/1'
IP4 = ROOT + '/IP4Config/1'
CONTROL = 'org.andromeda.FakeNetworkManager'
SUPPLICANT = 'fi.w1.wpa_supplicant1'
IWD = 'net.connman.iwd'
FIREWALLD = 'org.fedoraproject.FirewallD1'
FIREWALL_ROOT = '/org/fedoraproject/FirewallD1'
FIREWALL_ZONE = 'andromeda-quickshare'

INTERFACES = {
    ROOT: f'''
<interface name="{NM}">
<method name="GetDevices"><arg type="ao" direction="out"/></method>
<method name="GetDeviceByIpIface"><arg type="s" direction="in"/><arg type="o" direction="out"/></method>
<method name="GetPermissions"><arg type="a{{ss}}" direction="out"/></method>
<method name="AddAndActivateConnection2">
<arg type="a{{sa{{sv}}}}" direction="in"/><arg type="o" direction="in"/>
<arg type="o" direction="in"/><arg type="a{{sv}}" direction="in"/>
<arg type="o" direction="out"/><arg type="o" direction="out"/><arg type="a{{sv}}" direction="out"/>
</method>
<method name="DeactivateConnection"><arg type="o" direction="in"/></method>
</interface>
<interface name="{CONTROL}">
<method name="SetMode"><arg type="s" direction="in"/></method>
<method name="ChangeStationAddress"><arg type="b" direction="in"/></method>
<method name="PickWifi"/>
<method name="StopFirewall"/>
<method name="GetState"><arg type="b" direction="out"/><arg type="b" direction="out"/>
<arg type="u" direction="out"/></method>
</interface>''',
    ACTIVE: f'''
<interface name="{NM}.Connection.Active">
<property name="State" type="u" access="read"/>
<property name="Ip4Config" type="o" access="read"/>
<property name="Devices" type="ao" access="read"/>
<property name="Controller" type="o" access="read"/>
<property name="Master" type="o" access="read"/>
<signal name="StateChanged"><arg type="u"/><arg type="u"/></signal>
</interface>''',
    IP4: f'''
<interface name="{NM}.IP4Config">
<property name="AddressData" type="aa{{sv}}" access="read"/>
</interface>''',
    PROFILE: f'''
<interface name="{NM}.Settings.Connection">
<method name="Delete"/>
</interface>''',
}
INTERFACES[VRF_PROFILE] = INTERFACES[PROFILE]
INTERFACES[VRF_ACTIVE] = INTERFACES[ACTIVE]
INTERFACES[LAN_DEVICE] = f'''
<interface name="{NM}.Device">
<property name="DeviceType" type="u" access="read"/>
<property name="Interface" type="s" access="read"/>
</interface>'''
INTERFACES[STATION_DEVICE] = f'''
<interface name="{NM}.Device">
<property name="DeviceType" type="u" access="read"/>
<property name="Managed" type="b" access="read"/>
<property name="State" type="u" access="read"/>
<property name="Interface" type="s" access="read"/>
<property name="IpInterface" type="s" access="read"/>
</interface>'''
INTERFACES[VRF_DEVICE] = INTERFACES[STATION_DEVICE]
INTERFACES[PRIMARY_WIFI] = INTERFACES[STATION_DEVICE] + f'''
<interface name="{NM}.Device.Wireless">
<property name="WirelessCapabilities" type="u" access="read"/>
<property name="ActiveAccessPoint" type="o" access="read"/>
</interface>'''
INTERFACES[SECONDARY_WIFI] = INTERFACES[PRIMARY_WIFI]

PROFILE_PERMISSIONS = [f'user:{pwd.getpwuid(os.geteuid()).pw_name}:']
COMMON_CONNECTION = {'autoconnect': False, 'zone': 'drop', 'mdns': 0, 'llmnr': 0,
                     'permissions': PROFILE_PERMISSIONS}
ORIGIN = {'data': {'org.freedesktop.NetworkManager.origin': 'andromeda-quickshare'}}
STATION_PROFILE = {
    'connection': {'id': 'Andromeda Quick Share', 'type': '802-11-wireless',
                   'interface-name': 'aqsd0', 'controller': 'aqsvrf0', 'port-type': 'vrf',
                   **COMMON_CONNECTION},
    'user': ORIGIN,
    '802-11-wireless': {'ssid': list(b'DIRECT-BWU-PRIVATE-SSID'), 'mode': 'infrastructure',
                       'band': 'a', 'channel': 36, 'assigned-mac-address': 'random'},
    '802-11-wireless-security': {'key-mgmt': 'wpa-psk', 'proto': ['rsn'],
                                 'pairwise': ['ccmp'], 'group': ['ccmp'],
                                 'psk': 'BWU-PRIVATE-PASSWORD'},
    'ipv4': {'method': 'auto', 'may-fail': False, 'never-default': True,
             'ignore-auto-dns': True, 'ignore-auto-routes': True,
             'dhcp-send-hostname': False, 'dhcp-send-hostname-v2': 0,
             'route-table': 30561},
    'ipv6': {'method': 'disabled'},
}

CONTROLLER_PROFILE = {
    'connection': {'id': 'Andromeda Quick Share VRF', 'type': 'vrf',
                   'interface-name': 'aqsvrf0', **COMMON_CONNECTION},
    'user': ORIGIN,
    'vrf': {'table': 30561},
    'ipv4': {'method': 'disabled'},
    'ipv6': {'method': 'disabled'},
}
CONTROLLER_DEFAULT_ROUTE = ('unreachable', 'default', 'table', '30561', 'metric', '4278198272')

INTERFACES[WIFI_DEVICE] = f'''
<interface name="{NM}.Device">
<property name="DeviceType" type="u" access="read"/>
<property name="State" type="u" access="read"/>
<property name="Interface" type="s" access="read"/>
<property name="IpInterface" type="s" access="read"/>
</interface>
<interface name="{NM}.Device.Wireless">
<property name="WirelessCapabilities" type="u" access="read"/>
<property name="ActiveAccessPoint" type="o" access="read"/>
</interface>'''
INTERFACES[AP] = f'''
<interface name="{NM}.AccessPoint">
<property name="Frequency" type="u" access="read"/>
</interface>'''
INTERFACES[SECONDARY_AP] = INTERFACES[AP]

MODES = ('success', 'activation-failed', 'hold', 'wifi-connected', 'share-denied', 'hotspot-lan',
         'wide-lease', 'wrong-prefix', 'local-lease', 'iwd', 'old-helper', 'no-home-ap', 'direct-send')
FIREWALL_MODES = ('firewall-zone', 'firewall-missing-zone', 'firewall-stopped',
                  'firewall-outdated-zone', 'firewall-stops-active')


def register_ui_network(fixture, mode):
    """Export a static libnm object graph for fake-hardware.py."""
    wifi = mode == 'wifi'
    connected = mode != 'offline'
    device = WIFI_DEVICE if wifi else LAN_DEVICE
    devices = [device] if connected else []
    active = ACTIVE if connected else '/'
    connections = [PROFILE] if connected else []
    device_type = '802-11-wireless' if wifi else '802-3-ethernet'
    iface = 'wlan0' if wifi else 'eth0'
    title = 'Andromeda Lab' if wifi else 'Wired connection'
    uuid = '78414478-d48c-41f1-9656-f31f18d1e25a'
    variant = GLib.Variant
    add = fixture.add

    add(ROOT, NM, {
        'Version': ('s', '1.52.0'),
        'State': ('u', 70 if connected else 20),
        'Connectivity': ('u', 4 if connected else 1),
        'NetworkingEnabled': ('b', True),
        'WirelessEnabled': ('b', wifi),
        'WirelessHardwareEnabled': ('b', wifi),
        'Devices': ('ao', devices),
        'AllDevices': ('ao', devices),
        'PrimaryConnection': ('o', active),
        'PrimaryConnectionType': ('s', device_type if connected else ''),
        'ActiveConnections': ('ao', [active] if connected else []),
    }, {
        'GetDevices': ((), ('ao',), lambda: (devices,)),
        'GetAllDevices': ((), ('ao',), lambda: (devices,)),
        'GetPermissions': ((), ('a{ss}',), lambda: ({NM + '.network-control': 'yes'},)),
        'CheckConnectivity': ((), ('u',), lambda: (4 if connected else 1,)),
    })
    add(ROOT + '/Settings', NM + '.Settings', {
        'Connections': ('ao', connections),
        'Hostname': ('s', 'andromeda-lab'),
        'CanModify': ('b', False),
    }, {'ListConnections': ((), ('ao',), lambda: (connections,))})
    add('/org/freedesktop', 'org.freedesktop.DBus.ObjectManager', {}, {
        'GetManagedObjects': ((), ('a{oa{sa{sv}}}',), lambda: ({
            path: interfaces for path, interfaces in fixture.objects.items()
            if path == ROOT or path.startswith(ROOT + '/')
        },)),
    })
    if not connected:
        return

    add(device, NM + '.Device', {
        'DeviceType': ('u', 2 if wifi else 1),
        'Interface': ('s', iface),
        'IpInterface': ('s', iface),
        'Managed': ('b', True),
        'Real': ('b', True),
        'State': ('u', 100),
        'StateReason': ('(uu)', (100, 0)),
        'ActiveConnection': ('o', ACTIVE),
        'AvailableConnections': ('ao', connections),
        'Ip4Config': ('o', IP4),
        'HwAddress': ('s', '02:00:00:00:00:01'),
    })
    settings = {
        'connection': {'id': variant('s', title), 'uuid': variant('s', uuid),
                       'type': variant('s', device_type), 'interface-name': variant('s', iface)},
        device_type: {},
        'ipv4': {'method': variant('s', 'auto')},
        'ipv6': {'method': variant('s', 'disabled')},
    }
    if wifi:
        settings[device_type] = {'ssid': variant('ay', title.encode()), 'mode': variant('s', 'infrastructure')}
        settings['802-11-wireless-security'] = {'key-mgmt': variant('s', 'wpa-psk')}
        wireless = NM + '.Device.Wireless'

        def scan(_options):
            fixture.update(device, wireless, 'LastScan', GLib.get_monotonic_time() // 1000)
            return ()

        add(device, wireless, {
            'AccessPoints': ('ao', [AP]),
            'ActiveAccessPoint': ('o', AP),
            'Mode': ('u', 2),
            'Bitrate': ('u', 144000),
            'WirelessCapabilities': ('u', 0x3f),
            'LastScan': ('x', -1),
        }, {
            'GetAccessPoints': ((), ('ao',), lambda: ([AP],)),
            'GetAllAccessPoints': ((), ('ao',), lambda: ([AP],)),
            'RequestScan': (('a{sv}',), (), scan),
        })
        add(AP, NM + '.AccessPoint', {
            'Ssid': ('ay', title.encode()),
            'HwAddress': ('s', '02:00:00:00:00:02'),
            'Mode': ('u', 2),
            'Frequency': ('u', 5180),
            'MaxBitrate': ('u', 144000),
            'Strength': ('y', 78),
            'Flags': ('u', 1),
            'WpaFlags': ('u', 0),
            'RsnFlags': ('u', 0x188),
        })
    else:
        add(device, NM + '.Device.Wired', {'Carrier': ('b', True), 'Speed': ('u', 1000)})
    add(PROFILE, NM + '.Settings.Connection', {'Unsaved': ('b', False), 'Flags': ('u', 0)}, {
        'GetSettings': ((), ('a{sa{sv}}',), lambda: (settings,)),
    })
    add(ACTIVE, NM + '.Connection.Active', {
        'Connection': ('o', PROFILE),
        'Id': ('s', title),
        'Uuid': ('s', uuid),
        'Type': ('s', device_type),
        'SpecificObject': ('o', AP if wifi else '/'),
        'Devices': ('ao', devices),
        'State': ('u', 2),
        'Default': ('b', True),
        'Ip4Config': ('o', IP4),
        'Vpn': ('b', False),
    })
    add(IP4, NM + '.IP4Config', {
        'AddressData': ('aa{sv}', [{'address': variant('s', '192.0.2.64'), 'prefix': variant('u', 24)}]),
        'Gateway': ('s', '192.0.2.1'),
    })


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--log', required=True)
    parser.add_argument('--bus-address')
    parser.add_argument('--interface', required=True)
    parser.add_argument('--address', required=True)
    parser.add_argument('--prefix', type=int, default=24)
    parser.add_argument('--lan-only', action='store_true')
    parser.add_argument('--hotspot', action='store_true')
    parser.add_argument('--lan-interface')
    parser.add_argument('--hotspot-credentials-file')
    parser.add_argument('--station', action='store_true')
    args = parser.parse_args()
    bus = Gio.DBusConnection.new_for_address_sync(args.bus_address or os.environ['DBUS_SYSTEM_BUS_ADDRESS'],
        Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION,
        None, None)
    loop = GLib.MainLoop()
    mode = 'success'
    activation_timer = 0
    dhcp_timer = 0
    client = None
    active_device = None
    active_state = 0
    has_address = False
    user_has_address = False

    vrf_client = None
    lease_changed = False
    extra_address = False

    def ip(*command):
        return subprocess.check_output(['/usr/bin/ip', *command], text=True, stderr=subprocess.PIPE, timeout=2)

    def lease_prefix():
        return {'wide-lease': 16, 'wrong-prefix': 31}.get(mode, args.prefix)

    def ip4_changed():
        bus.emit_signal(None, IP4, 'org.freedesktop.DBus.Properties', 'PropertiesChanged',
            GLib.Variant('(sa{sv}as)', (NM + '.IP4Config', {}, ['AddressData'])))

    def apply_station_lease():
        address = ipaddress.ip_interface(f'{args.address}/{lease_prefix()}')
        if mode == 'old-helper':
            ip('link', 'set', 'aqsd0', 'master', 'aqsvrf0')
        ip('address', 'add', str(address), 'dev', 'aqsd0')
        if mode == 'local-lease':
            ip('route', 'add', 'local', args.address, 'dev', 'lo', 'table', 'local')
        if mode in ('success', 'old-helper', 'no-home-ap', 'direct-send'):
            assert not json.loads(ip('-j', 'route', 'show', 'table', 'main', 'dev', 'aqsd0'))
            assert not json.loads(ip('-j', 'route', 'show', 'table', 'local', 'dev', 'aqsd0'))
            route, = json.loads(ip('-j', 'route', 'get', '10.99.2.2', 'from', args.address, 'oif', 'aqsd0'))
            assert str(route.get('table')) == '30561' and route['dev'] == 'aqsd0'
            log('StationLeaseIsolated')

    def hotspot_address(action):
        subprocess.run(['ip', 'addr', action, f'{args.address}/{args.prefix}', 'dev', args.interface],
                       check=True, timeout=3, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    def record_credentials(wireless, security):
        if args.hotspot_credentials_file:
            # This private test input is used only to scan logs for accidental disclosure.
            fd = os.open(args.hotspot_credentials_file, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
            with os.fdopen(fd, 'a', encoding='ascii') as out:
                out.write(bytes(wireless['ssid']).decode('ascii') + '\n' + security['psk'] + '\n')

    def valid_hotspot_profile(settings):
        wireless = settings.get('802-11-wireless', {})
        security = settings.get('802-11-wireless-security', {})
        ssid = wireless.get('ssid')
        psk = security.get('psk')
        return (
            isinstance(ssid, (bytes, list)) and re.fullmatch(rb'[A-Za-z0-9]{12}', bytes(ssid))
            and wireless.get('mode') == 'ap' and wireless.get('band') == 'bg'
            and security.get('key-mgmt') == 'wpa-psk' and security.get('proto') == ['rsn']
            and security.get('pairwise') == ['ccmp'] and isinstance(psk, str)
            and re.fullmatch(r'[A-Za-z0-9]{20}', psk)
            and settings.get('connection', {}).get('type') == '802-11-wireless'
            and settings.get('connection', {}).get('permissions') == PROFILE_PERMISSIONS
            and settings.get('ipv4', {}).get('method') == 'shared'
        )

    def log(event, **details):
        # Keep credentials out of fixture logs as well as the daemon journal.
        with open(args.log, 'a', encoding='utf-8') as out:
            out.write(json.dumps({'method': event, **details}) + '\n')

    def get_zone_settings(_bus, _sender, _path, interface, name, params, invocation):
        log(name)
        if params.unpack() != (FIREWALL_ZONE,) or mode == 'firewall-missing-zone':
            invocation.return_dbus_error(interface + '.Exception', 'INVALID_ZONE')
            return
        settings = {'target': GLib.Variant('s', 'ACCEPT' if mode == 'firewall-outdated-zone' else 'default'),
                    'forward': GLib.Variant('b', False)}
        invocation.return_value(GLib.Variant('(a{sv})', (settings,)))

    def set_name_owner(name, owned):
        method = 'RequestName' if owned else 'ReleaseName'
        params = (GLib.Variant('(su)', (name, 4)) if owned
                  else GLib.Variant('(s)', (name,)))
        result = bus.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus',
            method, params, GLib.VariantType.new('(u)'), Gio.DBusCallFlags.NONE, 5000, None)
        if result.unpack() != (1,):
            raise RuntimeError('Could not change fixture name ownership')

    def clear_activation():
        nonlocal client, active_device, active_state, has_address, activation_timer, dhcp_timer
        nonlocal lease_changed, extra_address
        if activation_timer:
            GLib.source_remove(activation_timer)
            activation_timer = 0
        if dhcp_timer:
            GLib.source_remove(dhcp_timer)
            dhcp_timer = 0
        if client:
            if active_device == STATION_DEVICE and has_address:
                if mode == 'local-lease':
                    ip('route', 'del', 'local', args.address, 'dev', 'lo', 'table', 'local')
                if extra_address:
                    ip('address', 'del', '10.99.2.3/24', 'dev', 'aqsd0')
                ip('address', 'del', f'{args.address}/{lease_prefix()}', 'dev', 'aqsd0')
                ip('link', 'set', 'aqsd0', 'nomaster')
            elif active_device == WIFI_DEVICE and has_address and not user_has_address:
                hotspot_address('del')
            client = None
            active_device = None
            active_state = 0
            has_address = False
            lease_changed = False
            extra_address = False
            log('ProfileRemoved')

    def clear_controller():
        nonlocal vrf_client
        if vrf_client:
            ip('-4', 'route', 'del', *CONTROLLER_DEFAULT_ROUTE)
            ip('link', 'del', 'aqsvrf0')
            vrf_client = None
            log('ControllerRemoved')

    def add_address():
        nonlocal has_address, dhcp_timer
        dhcp_timer = 0
        if active_device == STATION_DEVICE:
            apply_station_lease()
        elif active_device == WIFI_DEVICE:
            hotspot_address('add')
        has_address = True
        ip4_changed()
        return False

    def activate():
        nonlocal active_state, activation_timer, dhcp_timer
        activation_timer = 0
        active_state = 4 if mode == 'activation-failed' else 2
        log('ActivationFailed' if active_state == 4 else 'Activated')
        bus.emit_signal(None, ACTIVE, NM + '.Connection.Active', 'StateChanged',
            GLib.Variant('(uu)', (active_state, 0)))
        if active_state == 2:
            dhcp_timer = GLib.timeout_add(350, add_address)
        return False

    def station_exists():
        try:
            return socket.if_nametoindex('aqsd0') != 0
        except OSError:
            return False

    def method(_bus, sender, path, _interface, name, params, invocation):
        nonlocal mode, client, activation_timer, active_state, user_has_address, active_device
        nonlocal vrf_client, lease_changed, extra_address
        body = params.unpack()
        if name != 'GetState':
            log(name)
        if name == 'GetDevices':
            paths = [LAN_DEVICE] if args.lan_only else []
            if args.hotspot:
                paths.append(WIFI_DEVICE)
                if mode == 'hotspot-lan':
                    paths.append(LAN_DEVICE)
            if args.station:
                paths.extend((SECONDARY_WIFI, PRIMARY_WIFI))
                if station_exists():
                    paths.append(STATION_DEVICE)
                if vrf_client:
                    paths.append(VRF_DEVICE)
            result = GLib.Variant('(ao)', (paths,))
        elif name == 'GetDeviceByIpIface':
            if args.station and body == ('aqsd0',) and station_exists():
                result = GLib.Variant('(o)', (STATION_DEVICE,))
            elif args.station and body == ('aqsvrf0',) and vrf_client:
                result = GLib.Variant('(o)', (VRF_DEVICE,))
            else:
                invocation.return_dbus_error(NM + '.UnknownDevice', 'Fixture device unavailable')
                return
        elif name == 'GetPermissions':
            permissions = {}
            if args.station:
                permissions.update({NM + '.network-control': 'yes', NM + '.settings.modify.own': 'yes'})
            if args.hotspot:
                permissions[NM + '.wifi.share.protected'] = 'no' if mode == 'share-denied' else 'yes'
            result = GLib.Variant('(a{ss})', (permissions,))
        elif name == 'SetMode':
            new_mode = body[0]
            if (new_mode not in MODES and (not args.hotspot or new_mode not in FIREWALL_MODES)
                    or client or vrf_client):
                invocation.return_dbus_error(NM + '.Failed', 'Fixture mode unavailable')
                return
            if user_has_address:
                hotspot_address('del')
                user_has_address = False
            if (mode == 'firewall-stopped') != (new_mode == 'firewall-stopped'):
                set_name_owner(FIREWALLD, new_mode != 'firewall-stopped')
            if (mode == 'iwd') != (new_mode == 'iwd'):
                set_name_owner(IWD, new_mode == 'iwd')
            mode = new_mode
        elif name == 'ChangeStationAddress':
            if active_device != STATION_DEVICE or not has_address:
                invocation.return_dbus_error(NM + '.Failed', 'No station lease to change')
                return
            if body[0]:
                # Exercise the kernel watch without an NM signal.
                ip('address', 'add', '10.99.2.3/24', 'dev', 'aqsd0')
                extra_address = True
            else:
                lease_changed = True
                ip4_changed()
        elif name == 'PickWifi':
            if active_device != WIFI_DEVICE or not has_address:
                invocation.return_dbus_error(NM + '.Failed', 'No active hotspot to replace')
                return
            # Model a user network retaining the same address so loss of the
            # active connection, even with a viable TCP route, must end BWU.
            user_has_address = True
            bus.emit_signal(None, ACTIVE, NM + '.Connection.Active', 'StateChanged',
                            GLib.Variant('(uu)', (4, 0)))
            clear_activation()
        elif name == 'StopFirewall':
            if mode != 'firewall-stops-active' or active_device != WIFI_DEVICE or not has_address:
                invocation.return_dbus_error(NM + '.Failed', 'No active hotspot for firewall shutdown')
                return
            # Leave the NM profile and address up until the daemon tears them down.
            set_name_owner(FIREWALLD, False)
            mode = 'firewall-stopped'
        elif name == 'GetState':
            result = GLib.Variant('(bbu)', (False, client is not None or vrf_client is not None, active_state))
        elif name == 'AddAndActivateConnection2':
            settings, device, specific, options = body
            common = (not client and specific == '/'
                      and options == {'persist': 'volatile', 'bind-activation': 'dbus-client'}
                      and settings.get('connection', {}).get('autoconnect') is False)
            if common and device == '/' and args.station and not vrf_client and settings == CONTROLLER_PROFILE:
                ip('link', 'add', 'aqsvrf0', 'type', 'vrf', 'table', '30561')
                ip('link', 'set', 'aqsvrf0', 'addrgenmode', 'none')
                ip('link', 'set', 'aqsvrf0', 'up')
                # A VRF can already have routes before the station port activates.
                ip('-4', 'route', 'add', *CONTROLLER_DEFAULT_ROUTE)
                vrf_client = sender
                log('ControllerAdded')
                invocation.return_value(GLib.Variant('(ooa{sv})', (VRF_PROFILE, VRF_ACTIVE, {})))
                return
            if device == STATION_DEVICE:
                station_profile = STATION_PROFILE
                if mode == 'direct-send':
                    station_profile = dict(STATION_PROFILE)
                    station_profile['802-11-wireless'] = dict(STATION_PROFILE['802-11-wireless'], channel=44)
                valid = args.station and vrf_client == sender and station_exists() and settings == station_profile
                if valid and mode != 'old-helper':
                    link, = json.loads(ip('-j', 'link', 'show', 'dev', 'aqsd0'))
                    valid = link.get('master') == 'aqsvrf0'
            else:
                valid = (device == WIFI_DEVICE and args.hotspot and mode not in ('wifi-connected', 'share-denied')
                         and settings.get('ipv6', {}).get('method') == 'ignore'
                         and valid_hotspot_profile(settings))
            if not common or not valid:
                invocation.return_dbus_error(NM + '.Failed', 'Unexpected fixture profile')
                return
            client = sender
            active_device = device
            active_state = 1
            if device == WIFI_DEVICE:
                record_credentials(settings['802-11-wireless'], settings['802-11-wireless-security'])
                connection = settings['connection']
                log('ProfileAdded', connection={'zone': connection['zone']} if 'zone' in connection else {})
            else:
                log('PortAdded')
            if mode != 'hold':
                activation_timer = GLib.timeout_add(100, activate)
            result = GLib.Variant('(ooa{sv})', (PROFILE, ACTIVE, {}))
        elif name == 'DeactivateConnection':
            if body == (ACTIVE,) and client == sender:
                clear_activation()
            elif body == (VRF_ACTIVE,) and vrf_client == sender and not client:
                clear_controller()
            else:
                invocation.return_dbus_error(NM + '.Failed', 'Unknown fixture activation')
                return
        elif name == 'Delete':
            if not ((path == PROFILE and not client) or (path == VRF_PROFILE and not vrf_client)):
                invocation.return_dbus_error(NM + '.Failed', 'Deactivate before deleting the profile')
                return
        else:
            invocation.return_dbus_error(NM + '.Failed', 'Unknown fixture method')
            return
        invocation.return_value(result if name in ('GetDevices', 'GetDeviceByIpIface', 'GetPermissions',
                                                   'GetState', 'AddAndActivateConnection2')
                                else GLib.Variant('()', ()))

    def get_property(_bus, _sender, path, interface, name):
        if interface == NM + '.Device':
            if path == LAN_DEVICE:
                return (GLib.Variant('u', 1) if name == 'DeviceType'
                        else GLib.Variant('s', args.lan_interface or args.interface))
            kind = 53 if path == VRF_DEVICE else 2
            if name == 'DeviceType':
                return GLib.Variant('u', kind)
            if name == 'Managed':
                return GLib.Variant('b', True)
            if name == 'State':
                connected = (path in (SECONDARY_WIFI, VRF_DEVICE)
                             or (path == PRIMARY_WIFI and mode != 'no-home-ap')
                             or (path == WIFI_DEVICE and (mode == 'wifi-connected' or user_has_address))
                             or (path == active_device and has_address))
                return GLib.Variant('u', 100 if connected else 30)
            names = {WIFI_DEVICE: args.interface, STATION_DEVICE: 'aqsd0',
                     PRIMARY_WIFI: 'wlan-fixture', SECONDARY_WIFI: 'wlan-secondary', VRF_DEVICE: 'aqsvrf0'}
            return GLib.Variant('s', names[path])
        if interface == NM + '.Device.Wireless':
            if name == 'WirelessCapabilities':
                return GLib.Variant('u', 0x400 if path == PRIMARY_WIFI else 0x40)
            if path == SECONDARY_WIFI:
                return GLib.Variant('o', SECONDARY_AP)
            if path == PRIMARY_WIFI and mode == 'no-home-ap':
                return GLib.Variant('o', '/')
            return GLib.Variant('o', AP if path == PRIMARY_WIFI or active_state == 2 else '/')
        if interface == NM + '.AccessPoint':
            if path == SECONDARY_AP:
                return GLib.Variant('u', 2462)
            return GLib.Variant('u', {'old-helper': 5180, 'direct-send': 5220}.get(mode, 2437))
        if interface == NM + '.Connection.Active':
            if name == 'State':
                log('ReadControllerState' if path == VRF_ACTIVE else 'ReadActiveState')
                return GLib.Variant('u', (2 if vrf_client else 4) if path == VRF_ACTIVE else active_state)
            if name in ('Controller', 'Master'):
                return GLib.Variant('o', VRF_DEVICE if path == ACTIVE and active_device == STATION_DEVICE else '/')
            if name == 'Devices':
                device = VRF_DEVICE if path == VRF_ACTIVE and vrf_client else active_device
                return GLib.Variant('ao', [device] if device else [])
            return GLib.Variant('o', IP4 if path == ACTIVE and active_state == 2 else '/')
        addresses = [{'address': GLib.Variant('s', args.address),
                      'prefix': GLib.Variant('u', lease_prefix())}] if has_address else []
        if lease_changed:
            addresses.append({'address': GLib.Variant('s', '10.99.2.3'), 'prefix': GLib.Variant('u', 24)})
        return GLib.Variant('aa{sv}', addresses)

    def owner_changed(_conn, _sender, _path, _interface, _member, params):
        owner, _old, new = params.unpack()
        if new:
            return
        if owner == client:
            log('ClientGone')
            clear_activation()
        if owner == vrf_client:
            clear_controller()

    nodes = {path: Gio.DBusNodeInfo.new_for_xml(f'<node>{xml}</node>')
             for path, xml in INTERFACES.items()
             if (path != LAN_DEVICE or args.lan_only or args.lan_interface)
             and (path != WIFI_DEVICE or args.hotspot)
             and (path != AP or args.hotspot or args.station)
             and (path not in (STATION_DEVICE, PRIMARY_WIFI, SECONDARY_WIFI, SECONDARY_AP,
                               VRF_DEVICE, VRF_PROFILE, VRF_ACTIVE)
                  or args.station)}
    for path, node in nodes.items():
        for interface in node.interfaces:
            bus.register_object(path, interface, method, get_property, None)
    if args.hotspot:
        firewall = Gio.DBusNodeInfo.new_for_xml(f'<node><interface name="{FIREWALLD}.zone">'
            '<method name="getZoneSettings2"><arg type="s" direction="in"/>'
            '<arg type="a{sv}" direction="out"/></method></interface></node>')
        bus.register_object(FIREWALL_ROOT, firewall.interfaces[0], get_zone_settings, None, None)
        set_name_owner(FIREWALLD, True)
    if args.station:
        set_name_owner(SUPPLICANT, True)
    bus.signal_subscribe('org.freedesktop.DBus', 'org.freedesktop.DBus', 'NameOwnerChanged',
        '/org/freedesktop/DBus', None, Gio.DBusSignalFlags.NONE, owner_changed)
    result = bus.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus',
        'RequestName', GLib.Variant('(su)', (NM, 4)), GLib.VariantType.new('(u)'),
        Gio.DBusCallFlags.NONE, 5000, None)
    if result.unpack() != (1,):
        raise RuntimeError('NetworkManager fixture name is already in use')
    GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, signal.SIGTERM, lambda: loop.quit() or False)
    loop.run()


if __name__ == '__main__':
    main()
