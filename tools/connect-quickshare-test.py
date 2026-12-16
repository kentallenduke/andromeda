#!/usr/bin/env python3
"""Quick Share assertions; connect-test.sh supplies a private netns/session bus.

Creates a separate system bus and fake Avahi/BlueZ, and pairs a scripted phone.
The reference peer provides an independent GPL protocol compatibility check.
The hostile ../escape.txt case is covered by download.rs's daemon-level test.
"""
import base64
import filecmp
import json
import os
from pathlib import Path
import signal
import socket
import struct
import subprocess
import sys
import time
from xml.sax.saxutils import escape

SERVICE = 'org.gnome.Andromeda.Connect'
ROOT = '/org/gnome/Andromeda/Connect'
IFACE = 'org.gnome.Andromeda.Connect1'
QS = IFACE + '.QuickShare'
DEVICE_IFACE = IFACE + '.Device'
NEARBY_IFACE = IFACE + '.Nearby'
MANAGER = 'org.freedesktop.DBus.ObjectManager'
PROPS = 'org.freedesktop.DBus.Properties'
AVAHI = 'org.freedesktop.Avahi'
AVAHI_SERVER = AVAHI + '.Server'
AVAHI_SERVER2 = AVAHI + '.Server2'
BLUEZ_CONTROL = 'org.andromeda.FakeBluez'
NM = 'org.freedesktop.NetworkManager'
NM_ROOT = '/org/freedesktop/NetworkManager'
NM_CONTROL = 'org.andromeda.FakeNetworkManager'
ADAPTER = 'org.bluez.Adapter1'
HCI0 = '/org/bluez/hci0'
FE2C = '0000fe2c-0000-1000-8000-00805f9b34fb'
FEF3 = '0000fef3-0000-1000-8000-00805f9b34fb'
LAN_ADDRESS = '10.99.0.1'  # d0 in the test network namespace
SEND_ADVERTISEMENT = ROOT + '/advertisement'
RECEIVE_ADVERTISEMENT = SEND_ADVERTISEMENT + '/receive'
TERMINAL = {'done', 'declined', 'canceled', 'failed', 'timed-out', 'no-space'}


def reference_modes(peer):
    if not peer or not Path(peer).is_file():
        return set()
    for option in ('--interop-modes', '--invisible'):
        try:
            result = subprocess.run([peer, option], capture_output=True, text=True, timeout=4)
        except (OSError, subprocess.TimeoutExpired):
            continue
        for line in (result.stdout + '\n' + result.stderr).splitlines():
            if line.startswith('MODES ') and result.returncode == 0:
                return set(line.split()[1:])
            if line.startswith('usage: quickshare-peer '):
                # The already-built peer may predate --interop-modes.
                return set(line.split()[2].split('|')) if len(line.split()) > 2 else set()
    return set()


def check_peer(peer):
    modes = reference_modes(peer)
    missing = {'send', 'receive'} - modes
    if missing and os.environ.get('ANDROMEDA_QS_ALLOW_NO_PEER') != '1':
        reason = ('tools/quickshare-peer.sh path found no executable' if not peer
                  else 'reference peer lacks ' + ' and '.join(sorted(missing)) + ' mode(s)')
        raise SystemExit('Quick Share interop requires the pinned rqs_lib peer (' + reason + '). '
                         'Run tools/quickshare-peer.sh build, or set ANDROMEDA_QS_ALLOW_NO_PEER=1 '
                         'for a partial run with SKIP results.')
    return modes


def wait_for_transfer(wait, events, ident, expected):
    def finished():
        return next((params[1:] for member, params in events
            if member == 'TransferChanged' and params[0] == ident and params[1] in TERMINAL), None)

    state, info = wait('transfer result ' + expected, finished)
    assert state == expected, (state, info)
    return info


def wait_for_offer(wait, events):
    return wait('incoming offer', lambda: next((params for member, params in events
        if member == 'IncomingTransfer'), None))


def main():
    binary, folder, *peer_argument = sys.argv[1:]
    tools = Path(__file__).resolve().parent
    if peer_argument:
        peer_path = peer_argument[0]
    else:
        peer = subprocess.run([str(tools / 'quickshare-peer.sh'), 'path'],
            capture_output=True, text=True, timeout=10)
        peer_path = peer.stdout.strip() if peer.returncode == 0 else ''
    peer_modes = check_peer(peer_path)

    # Preflight also runs outside the isolated system Python, where gi may be absent.
    import gi

    gi.require_version('Gio', '2.0')
    from gi.repository import Gio, GLib
    from connect_test_cleanup import assert_no_bus_processes, start_session_bus, stop_group
    from connect_test_shell import own_shell, temporary_shell
    from connect_rfcomm_relay import RfcommRelay, inject
    from connect_rfcomm_client import DialListener, OutgoingRelay

    fixture = Path(folder)
    fixture.mkdir(parents=True, exist_ok=True)
    bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
    own_shell(bus)
    processes = []
    outputs = []
    signals = []
    system_daemon = None
    daemon = None
    avahi = None
    bluez = None
    system_bus = None
    blocker = None
    relays = []
    session_addresses = set()
    env = os.environ.copy()
    hotspot_switch = 'ANDROMEDA_CONNECT_HOTSPOT'
    env[hotspot_switch] = '0'  # Only the enabled 3C-4 cases exercise the default.
    env.pop('ANDROMEDA_CONNECT_WIFI_DIRECT', None)
    env.pop('ANDROMEDA_CONNECT_TEST_NM_DROP_IN', None)
    env.pop('ANDROMEDA_CONNECT_TEST_NM_CONFIG', None)
    env['ANDROMEDA_CONNECT_LS_DISABLE'] = '1'
    env['ANDROMEDA_CONNECT_QS_CONSENT_SECONDS'] = '2'
    env['ANDROMEDA_CONNECT_QS_DISCOVERY_SECONDS'] = '5'
    dial_dir = fixture / 'bt'
    dial_dir.mkdir()
    env['ANDROMEDA_CONNECT_QS_BT_DIAL_DIR'] = str(dial_dir)
    dial_listeners = {}
    dial_addresses = {}
    name = 'Andromeda Quick Share Test'
    avahi_log = fixture / 'avahi.jsonl'
    fake_avahi = ['python3', str(tools / 'fake-avahi.py'), '--log', str(avahi_log),
        '--publication-address', LAN_ADDRESS]
    bluez_log = fixture / 'bluez.jsonl'

    def pump():
        context = GLib.MainContext.default()
        for _ in range(128):
            if not context.pending():
                break
            context.iteration(False)

    def wait(description, predicate, seconds=15, watched=None):
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            pump()
            try:
                result = predicate()
                if result:
                    return result
            except (GLib.Error, FileNotFoundError, ConnectionRefusedError):
                pass
            process = daemon if watched is None else watched
            if process is not None and process.poll() is not None:
                raise AssertionError(f'{process.log_path.name} exited: {description}\n'
                                     + process.log_path.read_text(encoding='utf-8')[-4000:])
            time.sleep(0.01)
        raise AssertionError(f'timed out: {description}')

    def call(interface, method, signature='()', args=(), path=ROOT, connection=None):
        return (bus if connection is None else connection).call_sync(SERVICE, path, interface, method, GLib.Variant(signature, args),
            None, Gio.DBusCallFlags.NO_AUTO_START, 3000, None).unpack()

    def bluez_call(method, signature='()', args=(), interface=BLUEZ_CONTROL, path='/'):
        return system_bus.call_sync('org.bluez', path, interface, method,
            GLib.Variant(signature, args), None, Gio.DBusCallFlags.NO_AUTO_START, 3000, None).unpack()

    def discovery_clients(transport):
        return {client: fields for client, fields in bluez_call('GetDiscovery')[0].items()
                if fields.get('Transport') == transport}

    def discovering():
        return bool(discovery_clients('le'))

    def advert(method, suffix='sharing', uuid=FE2C, data=b'\x01\x02\x03'):
        bluez_call(method, '(sa{sv})', (suffix, {uuid: GLib.Variant('ay', list(data))}))

    def quiet(description, predicate, seconds=0.3):
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            pump()
            assert predicate(), description
            assert daemon.poll() is None, description
            time.sleep(0.01)

    def prop(name, interface=QS, path=ROOT):
        return call(PROPS, 'Get', '(ss)', (interface, name), path)[0]

    def setprop(name, value, interface=QS, path=ROOT):
        call(PROPS, 'Set', '(ssv)', (interface, name, value), path)

    def visibility(value):
        setprop('Visibility', GLib.Variant('s', value))

    def features(value):
        setprop('Features', GLib.Variant('as', value), IFACE)

    def start(argv, stem, custom=None):
        output = open(fixture / (stem + '.log'), 'w', encoding='utf-8')
        outputs.append(output)
        child_env = custom or env
        if argv[0] == binary:
            child_env = dict(child_env, ANDROMEDA_CONNECT_TEST_SHELL_EXE=os.readlink('/proc/self/exe'))
        process = subprocess.Popen(argv, env=child_env, stdout=output, stderr=subprocess.STDOUT, start_new_session=True)
        process.log_path = Path(output.name)
        processes.append(process)
        return process

    def stop(process):
        if process in processes:
            stop_group(process)
            processes.remove(process)
        return process.returncode

    def records(path=avahi_log):
        if not path.exists():
            return []
        # A partial last JSON line can be observed while the fixture appends.
        lines = path.read_text(encoding='utf-8').splitlines()
        result = []
        for line in lines:
            try:
                result.append(json.loads(line))
            except json.JSONDecodeError:
                pass
        return result

    def additions():
        return [r for r in records() if r['method'] == 'AddService']

    def scan_calls(method):
        return [r for r in records(bluez_log) if r['method'] == method]

    def advertisement_calls(method, path):
        arg = 1 if method == 'Advertisement' else 0
        return [r for r in scan_calls(method) if r['args'][arg] == path]

    def receive_advertisements():
        return [entry for entry in bluez_call('GetAdvertisements')[0]
                if entry[2] == RECEIVE_ADVERTISEMENT]

    def receive_calls(method):
        return advertisement_calls(method, RECEIVE_ADVERTISEMENT)

    def send_calls(method):
        return advertisement_calls(method, SEND_ADVERTISEMENT)

    def rfcomm_connection(suffix):
        path = '/org/bluez/' + suffix if '/' in suffix else HCI0 + '/' + suffix
        return next((r for r in reversed(scan_calls('NewConnection')) if r['path'] == path), None)

    def rfcomm_hup(description, connection):
        assert connection, 'fixture must have delivered NewConnection'
        return wait('BlueZ HUP: ' + description, lambda: any(
            r['path'] == connection['path'] and r['args'] == connection['args']
            for r in scan_calls('ConnectionHup')), seconds=3)

    def nearby():
        return [s for s in signals if s[0] == 'NearbySharing']

    def assert_no_classic_address(value, source):
        rendered = str(value).lower()
        for address in set(dial_addresses.values()):
            if any(address):
                mac = address.hex(':')
                assert all(form not in rendered for form in (mac, address.hex(), str(list(address)))), (source, mac)

    def nearby_objects(connection=None):
        objects = call(MANAGER, 'GetManagedObjects', connection=connection)[0]
        targets = {path: interfaces[NEARBY_IFACE] for path, interfaces in objects.items()
                   if NEARBY_IFACE in interfaces}
        assert_no_classic_address(targets, 'Nearby GetManagedObjects')
        return targets

    def avahi_call(method, signature, args, interface='org.andromeda.FakeAvahi'):
        return system_bus.call_sync(AVAHI, '/', interface,
            method, GLib.Variant(signature, args), None, Gio.DBusCallFlags.NO_AUTO_START, 3000, None).unpack()

    def endpoint_txt(name, kind=3):
        raw = name.encode('utf-8')
        # Same endpoint layout as Endpoint::encode: flags, random salt, byte length, UTF-8.
        return [b'n=' + base64.urlsafe_b64encode(bytes([kind << 1]) + os.urandom(16)
            + bytes([len(raw)]) + raw).rstrip(b'=')]

    def refused_bt(suffix, description):
        try:
            unexpected = inject(system_bus, suffix)
        except GLib.Error as error:
            assert Gio.DBusError.get_remote_error(error) == 'org.bluez.Error.Rejected', error
            rfcomm_hup(description, rfcomm_connection(suffix))
        else:
            unexpected.close()
            raise AssertionError(description + ': RFCOMM connection accepted')

    def bluetooth_name(ident, name='Bluetooth receiver', kind=1, pcp=3):
        info = bytes([kind << 1]) + bytes(16) + bytes([len(name.encode())]) + name.encode()
        return base64.urlsafe_b64encode(bytes([0x20 | pcp]) + ident.encode()
            + bytes.fromhex('fc9f5e') + bytes(7) + bytes([len(info)]) + info).decode().rstrip('=')

    def ble_advertisement(ident, info, address):
        body = b'\x23\xfc\x9f\x5e' + ident.encode('ascii') + bytes([len(info)]) + info + address + b'\0\0'
        packet = b'\x48\xfc\x9f\x5e' + len(body).to_bytes(4, 'big') + body + b'\xf5\x5f'
        # Extended Pixel shape, including the optional PSM and instant-connection tail.
        blob_len = 131 - len(packet) - 4
        return packet + bytes([3, 0, 0x81, blob_len]) + bytes(blob_len)

    def ble_receiver(suffix, ident, name='Bluetooth receiver', kind=1, listen=False,
                     method='AddDevice', address=None):
        if address is None:
            address = dial_addresses.get(suffix)
            if address is None:
                address = b'\x02' + (len(dial_addresses) + 1).to_bytes(5, 'big')
        dial_addresses[suffix] = address
        if listen and suffix not in dial_listeners:
            mac = ':'.join(f'{byte:02X}' for byte in address)
            dial_listeners[suffix] = DialListener(dial_dir / mac)
        if name is None:
            info = bytes([0x10 | kind << 1]) + bytes(16)
        else:
            raw = name.encode()
            info = bytes([kind << 1]) + bytes(16) + bytes([len(raw)]) + raw
        advert(method, suffix, FEF3, ble_advertisement(ident, info, address))

    def browse_instance(ident):
        assert len(ident) == 4
        return base64.urlsafe_b64encode(b'\x23' + ident.encode('ascii') + b'\xfc\x9f\x5e\0\0').decode().rstrip('=')

    def add_browse(instance, name='Nearby receiver', port=9999, txt=None, address=LAN_ADDRESS):
        avahi_call('AddBrowseItem', '(ssqaay)', (instance, address, port,
            endpoint_txt(name) if txt is None else txt))

    def remove_browse(instance):
        avahi_call('RemoveBrowseItem', '(s)', (instance,))

    def progress_state(events, ident, state):
        return next((params[1:] for member, params in events
            if member == 'TransferChanged' and params[:2] == (ident, state)), None)

    def transfer_result(events, ident, expected):
        return wait_for_transfer(wait, events, ident, expected)

    def first_offer(events):
        return wait_for_offer(wait, events)

    def target_named(device, connection=None):
        target = wait('Nearby ' + device, lambda: next((item for item in nearby_objects(connection).values()
            if item['Name'] == device), None))
        # Type 3 is exported as "laptop" and displayed as Computer by the Shell.
        assert target['Type'] == 'laptop', target
        return target['Id']

    def bluetooth_target():
        return next((item for item in nearby_objects().values()
                     if item['Name'] == 'Bluetooth receiver'), None)

    def lan_computer_stages(peer, modes):
        samples = fixture / 'computer-samples'
        tree = samples / 'Photos'
        (tree / '2026').mkdir(parents=True)
        (tree / 'empty').mkdir()
        file = samples / 'computer-file.bin'
        file.write_bytes(bytes(range(256)) * 4096)
        tree_files = {'first.jpg': b'photo\x00one', '2026/second.jpg': b'photo\x00two'}
        for relative, data in tree_files.items():
            (tree / relative).write_bytes(data)

        def send_to(target, payload, connection=None):
            if isinstance(payload, Path):
                return call(QS, 'SendFiles', '(sas)', (target, [str(payload)]), connection=connection)[0]
            return call(QS, 'SendText', '(ssb)', (target, payload, False), connection=connection)[0]

        def set_on(connection, interface, name, signature, value):
            call(PROPS, 'Set', '(ssv)', (interface, name, GLib.Variant(signature, value)), connection=connection)

        a_name, b_name = 'Andromeda Laptop', 'Andromeda Desktop'
        set_on(bus, IFACE, 'DeviceName', 's', a_name)
        b_root = fixture / 'computer-b'
        for relative in ('.config', '.local/share', '.cache', 'run'):
            (b_root / relative).mkdir(parents=True, mode=0o700)
        second_bus, b_address = start_session_bus(fixture, 'computer-b-bus', env)
        processes.append(second_bus)
        session_addresses.add(b_address)
        b = Gio.DBusConnection.new_for_address_sync(b_address,
            Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION, None, None)
        own_shell(b)
        b_events = []
        b_subscription = b.signal_subscribe(SERVICE, QS, None, ROOT, None, Gio.DBusSignalFlags.NONE,
            lambda _c, _s, _p, _i, member, params: b_events.append((member, params.unpack())))
        b_env = dict(env, HOME=str(b_root),
            XDG_CONFIG_HOME=str(b_root / '.config'), XDG_DATA_HOME=str(b_root / '.local/share'),
            XDG_CACHE_HOME=str(b_root / '.cache'), XDG_RUNTIME_DIR=str(b_root / 'run'), DBUS_SESSION_BUS_ADDRESS=b_address)
        # A keeps the fixed port from the listener recovery test. B needs its
        # own port because both daemons share a network namespace.
        b_env.pop('ANDROMEDA_CONNECT_QS_PORT', None)
        b_daemon = start([binary], 'computer-b-daemon', b_env)

        def exchange(sender, receiver, events, incoming, target, payload, action='accept',
                     check_duplicate=False):
            pump()
            events.clear()
            incoming.clear()
            call(QS, 'StartDiscovery', connection=sender)
            try:
                if check_duplicate:
                    with socket.create_connection((LAN_ADDRESS, fixed_port), timeout=1) as abandoned:
                        abandoned.shutdown(socket.SHUT_WR)
                        assert abandoned.recv(1) == b''
                outgoing_id = send_to(target_named(target, sender), payload, sender)
                receiving_id, offer = first_offer(incoming)
                if check_duplicate:
                    with socket.create_connection((LAN_ADDRESS, fixed_port), timeout=1) as duplicate:
                        assert duplicate.recv(1) == b'', 'second connection while consent is pending'
                waiting = wait('sender PIN', lambda: progress_state(events, outgoing_id, 'waiting'))
                assert waiting[1]['pin'] == offer['pin'] and offer['pin'].isdigit() and len(offer['pin']) == 4
                assert offer['device-name'] == (a_name if sender is bus else b_name)
                if action == 'sender-cancel':
                    call(QS, 'CancelTransfer', '(s)', (outgoing_id,), connection=sender)
                elif action == 'receiver-cancel':
                    call(QS, 'CancelTransfer', '(s)', (receiving_id,), connection=receiver)
                else:
                    call(QS, 'AnswerTransfer', '(sb)', (receiving_id, action == 'accept'), connection=receiver)
                expected = {'accept': 'done', 'decline': 'declined'}.get(action, 'canceled')
                sent = transfer_result(events, outgoing_id, expected)
                received = transfer_result(incoming, receiving_id, expected)
                assert (sent.get('error') == 'local-canceled') == (action == 'sender-cancel')
                local_error = {'receiver-cancel': 'local-canceled', 'decline': 'local-declined'}.get(action)
                if local_error:
                    assert received.get('error') == local_error, received
                else:
                    assert received.get('error') not in ('local-canceled', 'local-declined'), received
                return received
            finally:
                call(QS, 'StopDiscovery', connection=sender)

        try:
            wait('second desktop QuickShare', lambda: call(PROPS, 'Get', '(ss)', (QS, 'Visibility'), connection=b) == ('hidden',))
            set_on(b, IFACE, 'DeviceName', 's', b_name)
            set_on(b, IFACE, 'Features', 'as', ['quick-share'])
            avahi_call('SetPublicationBrowsing', '(b)', (True,))
            visibility('everyone')
            call(QS, 'StartDiscovery')
            try:
                quiet('hidden computer and own publication do not appear', lambda: not nearby_objects())
                set_on(b, QS, 'Visibility', 's', 'everyone')
                target_named(b_name)
                set_on(b, QS, 'Visibility', 's', 'hidden')
                wait('desktop withdrawal removes the target', lambda: not nearby_objects())
                set_on(b, QS, 'Visibility', 's', 'everyone-temporary')
                target_named(b_name)
            finally:
                call(QS, 'StopDiscovery')

            def check_direction(sender, receiver, events, incoming, target):
                result = exchange(sender, receiver, events, incoming, target, file,
                    check_duplicate=receiver is bus)
                assert len(result['paths']) == 1 and Path(result['paths'][0]).read_bytes() == file.read_bytes()
                text = 'Text from ' + (a_name if sender is bus else b_name) + ' 🪐'
                assert exchange(sender, receiver, events, incoming, target, text)['text'] == text
                for action in ('sender-cancel', 'receiver-cancel'):
                    exchange(sender, receiver, events, incoming, target, file, action)

            check_direction(bus, b, signals, b_events, b_name)
            check_direction(b, bus, b_events, signals, a_name)
            b_downloads = b_root / 'Downloads' / 'Swoop Share'
            (b_downloads / 'Photos').mkdir()
            result = exchange(bus, b, signals, b_events, b_name, tree)
            expected = b_downloads / 'Photos (1)'
            assert set(map(Path, result['paths'])) == {expected / relative for relative in tree_files}, result
            assert all((expected / relative).read_bytes() == data for relative, data in tree_files.items())
            assert not (expected / 'empty').exists() and not list((b_downloads / 'Photos').iterdir())
            exchange(bus, b, signals, b_events, b_name, file, 'decline')
            exchange(b, bus, b_events, signals, a_name, file, 'decline')
            a_cooldown = time.monotonic() + 10
            print('Connect Andromeda ↔ Andromeda LAN: PASS (visibility, Computer type, files, tree, text, PINs, decline, cancel both sides, retry after failed handshake, duplicate refused during consent)', flush=True)
        except (AssertionError, GLib.Error):
            status = {}
            for interface, name in ((QS, 'Visibility'), (IFACE, 'Features'), (IFACE, 'Errors')):
                try:
                    status[name] = call(PROPS, 'Get', '(ss)', (interface, name), connection=b)[0]
                except GLib.Error as error:
                    status[name] = str(error)
            print(f'Connect Andromeda ↔ Andromeda LAN: daemon B status {status!r}, '
                f'exit code {b_daemon.poll()!r}', file=sys.stderr, flush=True)
            raise
        finally:
            avahi_call('SetPublicationBrowsing', '(b)', (False,))
            visibility('hidden')
            b.signal_unsubscribe(b_subscription)
            stop(b_daemon)
            b.close_sync(None)
            stop(second_bus)

        def has_mode(mode, stage):
            if mode in modes:
                return True
            reason = f'reference peer lacks {mode} mode' if peer and Path(peer).is_file() else 'reference peer not built'
            print(f'Connect {stage} LAN: SKIP ({reason})', flush=True)
            return False

        def peer_lines(label):
            return (fixture / (label + '.log')).read_text(encoding='utf-8').splitlines()

        def peer_line(label, prefix):
            return wait(label + ' ' + prefix, lambda: next((line for line in peer_lines(label)
                if line.startswith(prefix + ' ')), None))

        if has_mode('receive', 'Andromeda → rqs_lib'):
            for label, payload, expected, decline in [
                ('file', file, {file.name: file.read_bytes()}, False),
                ('folder', tree, {Path(name).name: data for name, data in tree_files.items()}, False),
                ('text', 'Text from Andromeda 🪐', None, False),
                ('decline', file, None, True),
            ]:
                signals.clear()
                stem = 'computer-rqs-receive-' + label
                out = fixture / stem
                out.mkdir()
                peer_proc = start([peer, 'receive', '--invisible', '--out', str(out), '--timeout', '20']
                    + (['--decline'] if decline else []), stem)
                instance = browse_instance('RqRv')
                add_browse(instance, 'rqs_lib Computer', int(peer_line(stem, 'PORT').split()[1]))
                call(QS, 'StartDiscovery')
                try:
                    ident = send_to(target_named('rqs_lib Computer'), payload)
                    waiting = wait('rqs receive PIN', lambda: progress_state(signals, ident, 'waiting'))
                    assert peer_line(stem, 'OFFER').split()[2] == waiting[1]['pin']
                    transfer_result(signals, ident, 'declined' if decline else 'done')
                    assert peer_proc.wait(timeout=10) == (1 if decline else 0), peer_lines(stem)
                    assert ('RESULT Rejected' if decline else 'RESULT Finished') in peer_lines(stem)
                    if expected is not None:
                        assert {path.name: path.read_bytes() for path in out.iterdir()} == expected
                    elif isinstance(payload, str):
                        assert 'PAYLOAD Text(' + json.dumps(payload, ensure_ascii=False) + ')' in peer_lines(stem)
                finally:
                    call(QS, 'StopDiscovery')
                    remove_browse(instance)
                    stop(peer_proc)
            print('Connect Andromeda → rqs_lib LAN: PASS (file, flat folder, text, PINs, decline)', flush=True)

        if has_mode('send', 'rqs_lib → Andromeda'):
            time.sleep(max(0, a_cooldown - time.monotonic()))
            before = len(additions())
            visibility('everyone')
            announcement = wait('Andromeda publishes for rqs sender', lambda: next(iter(additions()[before:]), None))
            try:
                for label, args in [('file', [str(file)]), ('text', ['--text', 'Text from rqs_lib 🪐'])]:
                    pump()
                    signals.clear()
                    stem = 'computer-rqs-send-' + label
                    peer_proc = start([peer, 'send', '--invisible', '--addr', f'127.0.0.1:{announcement["args"][7]}',
                        '--timeout', '20', *args], stem)
                    try:
                        ident, offer = first_offer(signals)
                        assert peer_line(stem, 'PIN').split()[1] == offer['pin']
                        call(QS, 'AnswerTransfer', '(sb)', (ident, True))
                        result = transfer_result(signals, ident, 'done')
                        assert peer_proc.wait(timeout=10) == 0 and 'RESULT Finished' in peer_lines(stem)
                        if label == 'file':
                            assert len(result['paths']) == 1 and Path(result['paths'][0]).read_bytes() == file.read_bytes()
                        else:
                            assert result['text'] == args[1]
                    finally:
                        stop(peer_proc)
            finally:
                visibility('hidden')
            print('Connect rqs_lib → Andromeda LAN: PASS (file, text, PINs)', flush=True)

    hidden_instance = browse_instance('Hid1')
    hidden_txt = [b'n=MgAAAAAAAAAAAAAAAAAAAAA']  # Flags 0x32, 16 salt bytes, no name length.

    def qs_error(method, signature, args, expected):
        try:
            call(QS, method, signature, args)
        except GLib.Error as error:
            assert Gio.DBusError.get_remote_error(error) == 'org.freedesktop.DBus.Error.' + expected, error
        else:
            raise AssertionError(method + ' accepted an invalid call')

    def terminal(ident):
        return next((s for s in signals if s[0] == 'TransferChanged' and s[1][0] == ident
                     and s[1][1] in TERMINAL), None)

    def closed(port):
        try:
            with socket.create_connection(('127.0.0.1', port), timeout=0.2):
                return False
        except OSError:
            return True

    def expect_error(method, args, error):
        try:
            call(QS, method, '(sb)' if method == 'AnswerTransfer' else '(s)', args)
        except GLib.Error as failure:
            assert Gio.DBusError.get_remote_error(failure) == 'org.freedesktop.DBus.Error.' + error, failure
        else:
            raise AssertionError(f'{method} accepted invalid call')

    subscription = bus.signal_subscribe(SERVICE, QS, None, ROOT, None, Gio.DBusSignalFlags.NONE,
        lambda _c, _s, _p, _i, member, params: signals.append((member, params.unpack())))
    properties = []
    object_events = []
    object_subscription = bus.signal_subscribe(SERVICE, MANAGER, None, ROOT, None,
        Gio.DBusSignalFlags.NONE, lambda _c, _s, _p, _i, member, params:
            object_events.append((member, params.unpack())))
    prop_subscription = bus.signal_subscribe(SERVICE, PROPS, 'PropertiesChanged', None, None,
        Gio.DBusSignalFlags.NONE, lambda _c, _s, _p, _i, _m, params: properties.append(params.unpack()))
    def interrupted(signum, _frame):
        raise SystemExit(128 + signum)

    for signum in (signal.SIGINT, signal.SIGTERM):
        signal.signal(signum, interrupted)
    try:
        config = fixture / 'system-bus.conf'
        config.write_text('<busconfig><type>system</type><listen>unix:tmpdir=' + escape(str(fixture))
            + '</listen><auth>EXTERNAL</auth><policy context="default"><allow own="*"/>'
            + '<allow send_destination="*"/><allow receive_sender="*"/></policy></busconfig>', encoding='utf-8')
        system_daemon = start(['dbus-daemon', '--config-file=' + str(config), '--nofork',
            '--print-address=1'], 'system-bus')
        address = wait('private system bus address',
            lambda: (fixture / 'system-bus.log').read_text(encoding='utf-8').strip())
        env['DBUS_SYSTEM_BUS_ADDRESS'] = address
        system_bus = Gio.DBusConnection.new_for_address_sync(address,
            Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION,
            None, None)
        avahi = start(fake_avahi, 'fake-avahi')
        bluez = start(['python3', str(tools / 'fake-bluez.py'), '--log', str(bluez_log)], 'fake-bluez')
        daemon = start([binary], 'daemon')
        wait('QuickShare interface', lambda: prop('Visibility') == 'hidden')
        download = Path(prop('DownloadDir'))
        assert download == Path(env['HOME']) / 'Downloads' / 'Swoop Share'
        assert prop('VisibleUntil') == 0
        assert prop('Features', IFACE) == []
        assert prop('BluetoothScan') is True
        wait('fake BlueZ', lambda: bluez_call('Get', '(ss)', (ADAPTER, 'Powered'), PROPS, HCI0) == (False,))
        bluez_call('SetPowered', '(b)', (True,))
        quiet('disabled feature must not scan', lambda: not scan_calls('StartDiscovery'))
        bluez_call('SetPowered', '(b)', (False,))
        features(['quick-share'])
        wait('BlueZ adapter snapshot', lambda: scan_calls('GetManagedObjects'))
        quiet('unpowered adapter must not scan', lambda: not scan_calls('StartDiscovery'))
        bluez_call('SetPowered', '(b)', (True,))
        wait('powered scan', lambda: scan_calls('StartDiscovery') and discovering())
        assert scan_calls('SetDiscoveryFilter')[-1]['args'] == [{
            'Transport': 'le', 'DuplicateData': True}]
        assert scan_calls('StartDiscovery')[-1]['path'] == HCI0
        advert('AddDevice', 'other', '00001234-0000-1000-8000-00805f9b34fb')
        bluez_call('AddDevice', '(sa{sv})', ('malformed', {FE2C: GLib.Variant('s', 'not bytes')}))
        quiet('non-FE2C/malformed data must be ignored', lambda: not nearby() and not additions())
        advert('AddDevice', uuid=FE2C.upper())
        wait('hidden NearbySharing', nearby)
        assert nearby() == [('NearbySharing', ())]
        advert('SetServiceData')
        quiet('hidden duplicate sighting suppressed', lambda: len(nearby()) == 1)
        before = len(scan_calls('StopDiscovery'))
        setprop('BluetoothScan', GLib.Variant('b', False))
        wait('toggle off stops scan', lambda: len(scan_calls('StopDiscovery')) > before and not discovering())
        advert('AddDevice', 'scan_off')
        quiet('scan off ignores adverts', lambda: len(nearby()) == 1)
        # Check that the fake rejects a service-data-only packet under the old
        # filter and still admits an advert whose UUID list matches.
        bluez_call('SetDiscoveryFilter', '(a{sv})', ({
            'Transport': GLib.Variant('s', 'le'), 'UUIDs': GLib.Variant('as', [FE2C])},), ADAPTER, HCI0)
        bluez_call('StartDiscovery', interface=ADAPTER, path=HCI0)
        try:
            advert('AddDevice', 'filtered_service_data')
            bluez_call('AddDeviceWithUUIDs', '(sa{sv}as)', ('listed_uuid', {}, [FE2C.upper()]))
            devices = bluez_call('GetManagedObjects', interface=MANAGER)[0]
            assert HCI0 + '/filtered_service_data' not in devices
            assert HCI0 + '/listed_uuid' in devices
        finally:
            bluez_call('StopDiscovery', interface=ADAPTER, path=HCI0)
        before = len(scan_calls('StartDiscovery'))
        setprop('BluetoothScan', GLib.Variant('b', True))
        wait('toggle on resumes scan', lambda: len(scan_calls('StartDiscovery')) > before and discovering())
        before = len(scan_calls('StopDiscovery'))
        features([])
        wait('feature off stops scan', lambda: len(scan_calls('StopDiscovery')) > before and not discovering())
        before = len(scan_calls('StartDiscovery'))
        bluez_call('SetPowered', '(b)', (True,))
        quiet('feature off stays stopped', lambda: len(scan_calls('StartDiscovery')) == before)
        features(['quick-share'])
        wait('feature on resumes scan', lambda: len(scan_calls('StartDiscovery')) > before and discovering())
        before = len(scan_calls('StopDiscovery'))
        bluez_call('SetPowered', '(b)', (False,))
        wait('power off stops scan', lambda: len(scan_calls('StopDiscovery')) > before and not discovering())
        before = len(scan_calls('StartDiscovery'))
        quiet('power off stays stopped', lambda: len(scan_calls('StartDiscovery')) == before)
        bluez_call('SetPowered', '(b)', (True,))
        wait('power on resumes scan', lambda: len(scan_calls('StartDiscovery')) > before and discovering())
        # ObjectManager removal/addition and deterministic first-powered selection.
        bluez_call('AddAdapter', '(sb)', ('hci1', True))
        before = len(scan_calls('StartDiscovery'))
        quiet('keep first powered adapter', lambda: len(scan_calls('StartDiscovery')) == before)
        bluez_call('RemoveAdapter', '(s)', ('hci0',))
        wait('adapter removal selects next', lambda: len(scan_calls('StartDiscovery')) > before)
        assert scan_calls('StartDiscovery')[-1]['path'] == '/org/bluez/hci1'
        bluez_call('AddAdapter', '(sb)', ('hci0', True))
        wait('adapter addition selects first', lambda: scan_calls('StartDiscovery')[-1]['path'] == HCI0)
        bluez_call('RemoveAdapter', '(s)', ('hci1',))
        # Leave the toggle off over the existing fixed-port restart below.
        setprop('BluetoothScan', GLib.Variant('b', False))
        wait('scan stopped before restart', lambda: not discovering())
        expect_error('AnswerTransfer', ('unknown', True), 'UnknownObject')
        expect_error('CancelTransfer', ('unknown',), 'UnknownObject')
        try:
            visibility('contacts')
        except GLib.Error as error:
            assert Gio.DBusError.get_remote_error(error) == 'org.freedesktop.DBus.Error.InvalidArgs'
        else:
            raise AssertionError('invalid Visibility accepted')
        setprop('DeviceName', GLib.Variant('s', name), IFACE)
        blocker = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        blocker.bind(('0.0.0.0', 0))
        blocker.listen(1)
        fixed_port = blocker.getsockname()[1]
        # Restart hidden so the daemon reads the override only when it next binds.
        assert stop(daemon) == 0
        daemon = None
        env['ANDROMEDA_CONNECT_QS_PORT'] = str(fixed_port)
        daemon = start([binary], 'daemon-fixed-port',
            dict(env, ANDROMEDA_CONNECT_QS_DISCOVERY_SECONDS='120'))
        wait('fixed-port daemon', lambda: prop('Visibility') == 'hidden')
        assert prop('BluetoothScan') is False
        before = len(scan_calls('StartDiscovery'))
        quiet('persisted scan toggle stays off', lambda: len(scan_calls('StartDiscovery')) == before)
        setprop('BluetoothScan', GLib.Variant('b', True))
        wait('persisted toggle re-enabled', lambda: len(scan_calls('StartDiscovery')) > before and discovering())
        features(['quick-share'])
        visibility('everyone')
        wait('listen failure', lambda: prop('Errors', IFACE).get('quick-share') == 'listen-failed')
        blocker.close()
        blocker = None
        publication = wait('Avahi publication', lambda: additions() and additions()[-1])
        wait('Avahi established', lambda: 'quick-share' not in prop('Errors', IFACE))
        args = publication['args']
        assert args[:3] == [-1, 0, 0]
        assert args[4:7] == ['_FC9F5ED42C8A._tcp', 'local', '']
        port = args[7]
        assert port == fixed_port
        instance = base64.urlsafe_b64decode(args[3] + '==')
        assert instance[:1] == b'\x23' and instance[5:] == b'\xfc\x9f\x5e\0\0'
        assert all(chr(b).isascii() and chr(b).isalnum() for b in instance[1:5])
        txt = bytes(args[8][0]).decode('ascii')
        assert txt.startswith('n=')
        endpoint = base64.urlsafe_b64decode(txt[2:] + '===')
        assert (endpoint[0] >> 1) & 7 in (3, 4)
        assert endpoint[18:18 + endpoint[17]].decode('utf-8') == name
        assert prop('Features', IFACE) == ['quick-share']
        # This daemon has not seen a fresh advert yet; cached snapshot data must
        # not consume the sighting limit. PropertiesChanged triggers the refresh.
        before = len(records())
        before_add = len(additions())
        wait('visible LE burst for re-announce', discovering)
        advert('SetServiceData')
        wait('visible sighting re-announce', lambda: len(additions()) == before_add + 1
            and records()[-1]['method'] == 'Commit')
        refresh = records()[before:]
        assert [r['method'] for r in refresh] == ['Reset', 'AddService', 'Commit'], refresh
        assert all(r['path'] == publication['path'] for r in refresh)
        assert additions()[-1]['args'] == publication['args']
        advert('SetServiceData', uuid=FE2C.upper())
        quiet('second visible sighting within ten seconds ignored', lambda: len(additions()) == before_add + 1)
        # BlueZ failures/absence must leave the listener and root Errors alone.
        for method in ('SetDiscoveryFilter', 'StartDiscovery'):
            setprop('BluetoothScan', GLib.Variant('b', False))
            wait('scan stopped before failure', lambda: not discovering())
            bluez_call('SetFailure', '(sb)', (method, True))
            before = len(scan_calls(method))
            setprop('BluetoothScan', GLib.Variant('b', True))
            wait('injected Bluetooth failure', lambda: len(scan_calls(method)) > before)
            quiet('Bluetooth failure keeps receiving', lambda: 'quick-share' not in prop('Errors', IFACE)
                and not discovering())
            assert not closed(port)
            bluez_call('SetFailure', '(sb)', (method, False))
            setprop('BluetoothScan', GLib.Variant('b', False))
            setprop('BluetoothScan', GLib.Variant('b', True))
            wait('Bluetooth failure recovery', discovering)

        setprop('BluetoothScan', GLib.Variant('b', False))
        wait('scan stopped before wedged discovery', lambda: not discovering())

        for scanner in ('receive', 'send'):
            def scan(wanted):
                if scanner == 'receive':
                    setprop('BluetoothScan', GLib.Variant('b', wanted))
                else:
                    call(QS, 'StartDiscovery' if wanted else 'StopDiscovery')

            bluez_call('SetInProgress', '(u)', (100,))
            before = len(records(bluez_log))
            previous = bluez_call('GetStartDiscoveryCounts')[0]
            scan(True)
            deadline = time.monotonic() + 90
            while True:
                counts = {sender: count - previous.get(sender, 0)
                          for sender, count in bluez_call('GetStartDiscoveryCounts')[0].items()
                          if count > previous.get(sender, 0)}
                assert len(counts) <= 1 and all(count <= 8 for count in counts.values()), (scanner, counts)
                assert not discovering(), scanner
                if time.monotonic() >= deadline:
                    break
                bluez_call('InvalidatePowered')
                time.sleep(1)
            sender, = counts
            calls = [r['method'] for r in records(bluez_log)[before:] if r['sender'] == sender]
            # Each attempt sets a filter and can call StartDiscovery twice.
            assert 1 <= calls.count('SetDiscoveryFilter') <= 4, (scanner, calls)
            assert 2 <= counts[sender] <= 8, (scanner, counts)
            assert 2 <= calls.count('StopDiscovery') <= 8, (scanner, calls)
            bluez_call('SetInProgress', '(u)', (0,))
            if scanner == 'send':
                # The next 60 s retry falls after the panel's 120 s scan window.
                bluez_call('SetPowered', '(b)', (False,))
                bluez_call('SetPowered', '(b)', (True,))
            wait(scanner + ' wedged Bluetooth scan recovers', discovering, seconds=65)
            scan(False)
            wait(scanner + ' scan stopped after wedged discovery', lambda: not discovering())

            for fail_stop in (False, True):
                before = len(records(bluez_log))
                bluez_call('SetInProgressWithClient', '(u)', (2,))
                bluez_call('SetFailure', '(sb)', ('StopDiscovery', fail_stop))
                scan(True)

                def rejected_clients():
                    registered = [r['sender'] for r in records(bluez_log)[before:]
                                  if r['method'] == 'InProgressClient']
                    return registered if len(registered) == 2 else None

                registered = wait(scanner + ' registers on both InProgress replies', rejected_clients)
                sender, = set(registered)
                wait(scanner + ' releases its rejected discovery client', lambda: not discovering()
                    and sum(r['method'] == 'StopDiscovery' and r['sender'] == sender
                            for r in records(bluez_log)[before:]) == 2, seconds=4)
                scan(False)
                bluez_call('SetFailure', '(sb)', ('StopDiscovery', False))

        setprop('BluetoothScan', GLib.Variant('b', True))
        wait('receive scan restored after wedged discovery checks', discovering)

        stop(bluez)
        quiet('missing BlueZ keeps receiving', lambda: 'quick-share' not in prop('Errors', IFACE))
        assert not closed(port)
        before = len(scan_calls('StartDiscovery'))
        bluez = start(['python3', str(tools / 'fake-bluez.py'), '--log', str(bluez_log), '--powered'], 'fake-bluez-restarted')
        wait('bluetoothd owner recovery', lambda: len(scan_calls('StartDiscovery')) > before and discovering())
        # A method reply must remain readable while unrelated signals and far
        # more FE2C sightings than both bounded queues arrive on its connection.
        setprop('BluetoothScan', GLib.Variant('b', False))
        wait('stopped before signal flood', lambda: not discovering())
        bluez_call('SetFlood', '(u)', (2048,))
        bluez_call('SetDelay', '(su)', ('StartDiscovery', 250))
        before_flood = len(scan_calls('FloodComplete'))
        before_stop = len(scan_calls('StopDiscovery'))
        setprop('BluetoothScan', GLib.Variant('b', True))
        wait('signals sent before StartDiscovery reply', lambda: len(scan_calls('FloodComplete')) > before_flood)
        bluez_call('SetPowered', '(b)', (False,))
        # The next lifecycle action proves StartDiscovery completed in the
        # scanner, rather than merely setting Discovering inside the fixture.
        wait('StartDiscovery reply drained during flood',
            lambda: len(scan_calls('StopDiscovery')) > before_stop, seconds=1.5)
        bluez_call('SetFlood', '(u)', (0,))
        bluez_call('SetDelay', '(su)', ('StartDiscovery', 0))
        bluez_call('SetPowered', '(b)', (True,))
        wait('scan recovered after flood', discovering)
        assert not [r for r in records(bluez_log) if r['method'] in ('Pair', 'Connect')
            or (r['method'] == 'Set' and r['args'][1] in ('Powered', 'Trusted'))]
        # Oversized/zero frames are rejected before body allocation; daemon stays live.
        signals.clear()
        with socket.create_connection(('127.0.0.1', port), timeout=1) as client:
            client.shutdown(socket.SHUT_WR)
            assert client.recv(1) == b''
        for size in (0, 5 * 1024 * 1024 + 1, 0xffffffff):
            with socket.create_connection(('127.0.0.1', port), timeout=1) as client:
                client.settimeout(3)
                client.sendall(struct.pack('>I', size))
                try:
                    assert client.recv(1) == b''
                except ConnectionResetError:
                    pass
        assert daemon.poll() is None
        quiet('pre-offer failures must not publish transfers',
            lambda: not [s for s in signals if s[0] in ('IncomingTransfer', 'TransferChanged')])
        try:
            avahi_call('ServiceBrowserPrepare', '(iissu)',
                (-1, 0, '_FC9F5ED42C8A._tcp', 'local', 0), AVAHI_SERVER)
        except GLib.Error as error:
            assert Gio.DBusError.get_remote_error(error) == 'org.freedesktop.DBus.Error.UnknownMethod', error
        else:
            raise AssertionError('legacy Avahi Server accepted ServiceBrowserPrepare')

        # Publication stays healthy while browser setup fails. Without a powered
        # Bluetooth adapter, the panel also gets an attempt-level failure.
        wait('publication has no error', lambda: 'quick-share' not in prop('Errors', IFACE))
        bluez_call('SetPowered', '(b)', (False,))
        avahi_call('SetPrepareFailure', '(b)', (True,))
        property_mark = len(properties)
        call(QS, 'StartDiscovery')
        wait('prepare failure reports both discovery and mDNS errors', lambda:
            prop('DiscoveryFailed') and prop('Errors', IFACE).get('quick-share') == 'mdns-unavailable')
        wait('prepare failure emits Errors change', lambda: any(p[0] == IFACE
            and p[1].get('Errors', {}).get('quick-share') == 'mdns-unavailable'
            for p in properties[property_mark:]))
        assert not closed(port) and not nearby_objects() and prop('HiddenNearby') == 0
        call(QS, 'StopDiscovery')
        wait('stop clears attempt-scoped errors', lambda: not prop('DiscoveryFailed')
            and not prop('Discovering') and 'quick-share' not in prop('Errors', IFACE))
        avahi_call('SetPrepareFailure', '(b)', (False,))
        bluez_call('SetPowered', '(b)', (True,))

        # Restart with a missing Avahi owner, then re-own it: Errors and re-publication.
        add_browse(hidden_instance, txt=hidden_txt)
        call(QS, 'StartDiscovery')
        wait('hidden instance before Avahi loss', lambda: prop('HiddenNearby') == 1)
        wait('discovery retry clears mDNS error', lambda: 'quick-share' not in prop('Errors', IFACE))
        for method in ('ServiceBrowserPrepare', 'ResolveService'):
            calls = [r for r in records() if r['method'] == method]
            assert calls and all(r['interface'] == AVAHI_SERVER2 for r in calls), method
        stop(avahi)
        wait('Avahi loss clears hidden LAN results', lambda: prop('HiddenNearby') == 0)
        wait('missing Avahi error', lambda: prop('Errors', IFACE).get('quick-share') == 'mdns-unavailable')
        before = len(additions())
        avahi = start(fake_avahi, 'fake-avahi-restarted')
        wait('republication on owner return', lambda: len(additions()) > before)
        add_browse(hidden_instance, txt=hidden_txt)
        call(QS, 'StartDiscovery')
        wait('browser retry after owner return', lambda: prop('HiddenNearby') == 1)
        wait('Avahi recovery', lambda: 'quick-share' not in prop('Errors', IFACE))
        call(QS, 'StopDiscovery')
        remove_browse(hidden_instance)
        # Visibility is persistent; temporary expiry has exactly one deadline.
        visibility('everyone-temporary')
        until = prop('VisibleUntil')
        assert 595 <= until - int(time.time()) <= 600
        assert stop(daemon) == 0
        daemon = None
        before = len(additions())
        daemon = start([binary], 'daemon-restarted')
        wait('persisted temporary visibility', lambda: prop('Visibility') == 'everyone-temporary')
        assert prop('BluetoothScan') is True
        assert prop('VisibleUntil') == until
        wait('publication after restart', lambda: len(additions()) > before)
        port = additions()[-1]['args'][7]
        visibility('everyone')
        assert prop('VisibleUntil') == 0
        # Expiry recovery is exercised without waiting ten minutes: a saved past
        # deadline must become hidden after restart, using the production one-shot.
        assert stop(daemon) == 0
        daemon = None
        state_path = Path(env['XDG_DATA_HOME']) / 'andromeda/connect/state.json'
        state = json.loads(state_path.read_text(encoding='utf-8'))
        state['quickShareVisibility'] = 'everyone-temporary'
        state['quickShareVisibleUntil'] = int(time.time()) - 1
        state_path.write_text(json.dumps(state), encoding='utf-8')
        daemon = start([binary], 'daemon-expired')
        wait('expired temporary visibility', lambda: prop('Visibility') == 'hidden')
        assert prop('VisibleUntil') == 0
        before = len(additions())
        visibility('everyone')
        wait('publication for transfers', lambda: len(additions()) > before)
        port = additions()[-1]['args'][7]

        # Reuse the features fixture's real TLS/pairing phone. In this netns its
        # LAN link comes from 10.99.0.1; loopback Quick Share has a different IP.
        runtime = fixture / 'phone-runtime'
        runtime.mkdir(mode=0o700, exist_ok=True)
        phone_home = fixture / 'phone-home'
        phone_home.mkdir(exist_ok=True)
        phone_env = dict(env, HOME=str(phone_home), XDG_RUNTIME_DIR=str(runtime),
            XDG_CONFIG_HOME=str(phone_home / '.config'), XDG_DATA_HOME=str(phone_home / '.local/share'))
        paired_name = 'Trusted paired phone'
        phone = start([sys.executable, str(tools / 'fake-android.py'), 'run', '--name', paired_name,
            '--log', str(fixture / 'phone.jsonl')], 'phone', phone_env)

        def send_phone(command):
            assert phone.poll() is None, 'fake phone exited'
            with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
                client.settimeout(3)
                client.connect(str(runtime / 'andromeda-fake-android.sock'))
                client.sendall((json.dumps({'command': command}) + '\n').encode())
                with client.makefile('rb') as reader:
                    response = json.loads(reader.readline(512 * 1024))
                assert 'error' not in response, response
                return response

        status = wait('fake phone control', lambda: send_phone('status'))
        device_id = status['id']
        device = ROOT + '/device/' + device_id

        def device_prop(name):
            return prop(name, DEVICE_IFACE, device)

        def trust(value):
            setprop('QuickShareTrusted', GLib.Variant('b', value), DEVICE_IFACE, device)

        def pair_phone():
            send_phone('pair')
            wait('incoming phone pairing', lambda: device_prop('PairState') == 'incoming')
            call(DEVICE_IFACE, 'AcceptPair', '(s)', (device_prop('VerificationKey'),), device)
            wait('paired connected phone', lambda: device_prop('Connected') and send_phone('status')['paired'])

        features(['phone', 'quick-share'])
        call(IFACE, 'Refresh')
        wait('exported phone link', lambda: device_prop('Reachable'))
        assert device_prop('QuickShareTrusted') is False
        for value in (True, False):
            try:
                trust(value)
            except GLib.Error as failure:
                assert Gio.DBusError.get_remote_error(failure) == 'org.freedesktop.DBus.Error.AccessDenied', failure
            else:
                raise AssertionError('QuickShareTrusted accepted on an unpaired device')
        pair_phone()
        assert device_prop('QuickShareTrusted') is False
        subprocess.run([sys.executable, str(tools / 'connect-callers-test.py'), str(fixture), device],
            env=env, check=True, timeout=40)
        assert device_prop('Connected') and prop('DeviceName', IFACE) == name
        trust(True)
        assert device_prop('QuickShareTrusted') is True
        trust_path = Path(env['XDG_DATA_HOME']) / f'andromeda/connect/devices/{device_id}.json'
        assert json.loads(trust_path.read_text())['quickShareTrusted'] is True
        assert trust_path.stat().st_mode & 0o777 == 0o600
        wait('QuickShareTrusted true property signal', lambda: any(p[0] == DEVICE_IFACE
            and p[1].get('QuickShareTrusted') is True for p in properties))
        assert stop(daemon) == 0
        daemon = None
        before = len(additions())
        daemon = start([binary], 'daemon-trusted-restarted')
        wait('persisted phone trust', lambda: device_prop('Paired') and device_prop('QuickShareTrusted'))
        send_phone('announce')
        call(IFACE, 'Refresh')
        wait('trusted phone reconnected', lambda: device_prop('Connected'))
        wait('publication after trust restart', lambda: len(additions()) > before)
        port = additions()[-1]['args'][7]

        if 'send' not in peer_modes:
            print('SKIP quickshare receive interop: reference peer send mode unavailable', flush=True)
        else:
            cooldowns = {}

            def send(label, payload, answer=True, kind='files', paused=False,
                     address='127.0.0.1', trusted=False, linked=False, bluetooth=False,
                     bt_device='rfcomm'):
                peer = ('bluetooth', bt_device) if bluetooth else ('lan', address)
                time.sleep(max(0, cooldowns.get(peer, 0) - time.monotonic()))
                signals.clear()
                relay = RfcommRelay(inject(system_bus, bt_device)) if bluetooth else None
                connection = rfcomm_connection(bt_device) if bluetooth else None
                if relay is not None:
                    relays.append(relay)
                    address = '127.0.0.1'
                send_port = relay.port if relay is not None else port
                process = start([peer_path, 'send', '--addr', f'{address}:{send_port}', '--timeout', '12'] + payload,
                    'peer-' + label)
                incoming = wait('incoming ' + label,
                    lambda: next((s for s in signals if s[0] == 'IncomingTransfer'), None))
                ident, info = incoming[1]
                assert info['kind'] == kind
                assert info['trusted'] is trusted, info
                assert info.get('linked', False) is linked, info
                if trusted or linked:
                    assert info['device-id'] == device_id, info
                    assert info['device-name'] == paired_name, info
                else:
                    assert 'device-id' not in info, info
                assert len(info['pin']) == 4 and info['pin'].isdigit()
                assert len(info.get('text-preview', '')) <= 128
                if bluetooth:
                    quiet('Bluetooth must wait for explicit consent', lambda: terminal(ident) is None)
                    assert not list(download.glob('.*.andromeda-part'))
                if paused:
                    process.send_signal(signal.SIGSTOP)
                if answer is not None and not trusted:
                    call(QS, 'AnswerTransfer', '(sb)', (ident, answer))
                if paused:
                    try:
                        wait('part created after consent', lambda: list(download.glob('.*.andromeda-part')))
                        wait('transferring before feature off', lambda: any(s[0] == 'TransferChanged'
                            and s[1][:2] == (ident, 'transferring') for s in signals))
                        features([])
                        result = wait('feature off canceled transfer', lambda: terminal(ident))
                        assert result[1][1] == 'canceled'
                        wait('partial cleanup', lambda: not list(download.glob('.*.andromeda-part')))
                    finally:
                        process.send_signal(signal.SIGCONT)
                        stop(process)
                    return result[1][2]
                result = wait('terminal ' + label, lambda: terminal(ident))
                if bluetooth:
                    rfcomm_hup(label, connection)
                    if answer is False:
                        wait('declined RFCOMM descriptor released by BlueZ', lambda: any(
                            r['path'] == connection['path'] and r['args'] == [connection['args'][0]]
                            for r in scan_calls('ConnectionClosed')))
                        refused_bt(bt_device, 'same-address RFCOMM decline cooldown')
                process.wait(timeout=15)
                if relay is not None:
                    relay.close()
                    relays.remove(relay)
                accepted = trusted or answer is True
                expected = 'done' if accepted else ('timed-out' if answer is None else 'declined')
                assert result[1][1] == expected, result
                if expected in ('declined', 'timed-out'):
                    cooldowns[peer] = time.monotonic() + 10
                text = (fixture / ('peer-' + label + '.log')).read_text(encoding='utf-8')
                assert f'PIN {info["pin"]}' in text, text
                if accepted:
                    assert process.returncode == 0 and 'RESULT Finished' in text, text
                terminals = [s for s in signals if s[0] == 'TransferChanged'
                             and s[1][0] == ident and s[1][1] in TERMINAL]
                assert len(terminals) == 1
                if accepted:
                    updates = [s for s in signals if s[0] == 'TransferChanged'
                               and s[1][:2] == (ident, 'transferring')]
                    assert updates and updates[-1][1][2]['done'] == info['total-size']
                return result[1][2]

            source = fixture / 'sample.txt'
            source.write_bytes(b'Quick Share receive\n' * 1024)
            info = send('trusted', [str(source)], address='10.99.0.1', trusted=True, answer=None)
            saved = Path(info['paths'][0])
            assert saved.parent == download and saved.read_bytes() == source.read_bytes()
            over_cap = []
            for index in range(101):
                item = fixture / f'over-cap-{index}.txt'
                item.write_bytes(b'x')
                over_cap.append(str(item))
            send('trusted-over-cap', over_cap, address='10.99.0.1', answer=False, linked=True)
            assert device_prop('QuickShareTrusted') is True
            assert not any(download.glob('over-cap-*.txt'))
            visibility('everyone-temporary')
            wait('Bluetooth profile for reference sends', lambda: bluez_call('GetProfiles')[0])
            info = send('bluetooth-file', [str(source)], bluetooth=True)
            saved_bt = Path(info['paths'][0])
            assert saved_bt.parent == download and saved_bt.read_bytes() == source.read_bytes()
            send('bluetooth-decline', [str(source)], answer=False, bluetooth=True, bt_device='rfcomm_decline')
            send('bluetooth-timeout', [str(source)], answer=None, bluetooth=True, bt_device='rfcomm_timeout')
            assert device_prop('QuickShareTrusted') is True
            visibility('everyone')
            send('trusted-wrong-ip', [str(source)], answer=False)
            trust(False)
            assert device_prop('QuickShareTrusted') is False
            wait('QuickShareTrusted false property signal', lambda: any(p[0] == DEVICE_IFACE
                and p[1].get('QuickShareTrusted') is False for p in properties))
            send('untrusted-again', [str(source)], address='10.99.0.1', answer=False, linked=True)
            trust(True)
            info = send('file', [str(source)])
            assert len(info['paths']) == 1
            saved = Path(info['paths'][0])
            assert saved.parent == download and saved.read_bytes() == source.read_bytes()
            send('decline', [str(source)], answer=False)
            send('timeout', [str(source)], answer=None)
            text = 'Hello from the reference peer\n' + '🪐' * 200
            assert send('text', ['--text', text], kind='text')['text'] == text
            url = 'https://example.org/andromeda'
            assert send('url', ['--url', url], kind='url')['text'] == url
            # Unpair while the phone is still on, before the feature-off case.
            call(DEVICE_IFACE, 'Unpair', path=device)
            wait('phone unpaired', lambda: not device_prop('Paired') and not send_phone('status')['paired'])
            assert not trust_path.exists()
            assert device_prop('QuickShareTrusted') is False
            pair_phone()
            assert device_prop('QuickShareTrusted') is False
            send('repaired-asks', [str(source)], address='10.99.0.1', answer=False, linked=True)
            send('disable', [str(source)], paused=True)
            wait('port closed when disabled', lambda: closed(port))
            before = len(additions())
            features(['quick-share'])
            wait('enabled publication', lambda: len(additions()) > before)
            port = additions()[-1]['args'][7]
        if 'send' not in peer_modes:
            call(DEVICE_IFACE, 'Unpair', path=device)
            wait('phone unpaired without peer', lambda: not device_prop('Paired') and not send_phone('status')['paired'])
            assert not trust_path.exists()
            assert device_prop('QuickShareTrusted') is False
            pair_phone()
            assert device_prop('QuickShareTrusted') is False

        # Bluetooth Classic receive: only the fake system bus and socketpair.
        def adapter_prop(name):
            return bluez_call('Get', '(ss)', (ADAPTER, name), PROPS, HCI0)[0]

        def adapter_set(name, value):
            bluez_call('Set', '(ssv)', (ADAPTER, name, value), PROPS, HCI0)

        def profiles():
            return bluez_call('GetProfiles')[0]

        def restore_records():
            records = json.loads(state_path.read_text(encoding='utf-8')).get('quickShareBluetoothRestore') or {}
            return {records['adapter']: records} if 'adapter' in records else records

        def restore_record():
            return restore_records().get(HCI0)

        def restored(alias='Fixture Bluetooth', discoverable=False, timeout=180):
            return adapter_prop('Alias') == alias and adapter_prop('Discoverable') is discoverable \
                and adapter_prop('DiscoverableTimeout') == timeout and restore_record() is None

        def receive_off(connectable=False):
            return not receive_advertisements() and adapter_prop('Connectable') is connectable \
                and restored()

        def connectable_writes():
            return [r for r in scan_calls('Set') if r['args'][1] == 'Connectable'
                    and r['sender'] != system_bus.get_unique_name()]

        def check_receive_advertisement(device_name):
            adapter, sender, path = receive_advertisements()[0]
            record = next(r for r in reversed(receive_calls('Advertisement'))
                          if r['path'] == adapter and r['args'][:2] == [sender, path])
            props = record['args'][2]
            assert set(props) == {'Type', 'ServiceUUIDs', 'ServiceData', 'SecondaryChannel',
                                  'MinInterval', 'MaxInterval'}, props.keys()
            assert props['Type'] == 'peripheral' and props['ServiceUUIDs'] == [FEF3]
            assert props['SecondaryChannel'] == '1M' and (props['MinInterval'], props['MaxInterval']) == (100, 150)
            assert set(props['ServiceData']) == {FEF3}
            data = bytes(props['ServiceData'][FEF3])
            lan = additions()[-1]['args']
            endpoint_id = base64.urlsafe_b64decode(lan[3] + '==')[1:5]
            txt = bytes(lan[8][0]).decode('ascii')
            info = base64.urlsafe_b64decode(txt[2:] + '===')
            assert info[0] == 6 and info[17:] == bytes([len(device_name.encode())]) + device_name.encode()
            assert len(data) == 45 + len(device_name.encode())
            expected = b'\x48\xfc\x9f\x5e' + struct.pack('>I', 17 + len(info)) + b'\x23\xfc\x9f\x5e'
            expected += endpoint_id + bytes([len(info)]) + info
            expected += bytes.fromhex('02 11 22 33 44 55 00 00')
            assert data[:-2] == expected, 'BLE bytes differ from the LAN endpoint or wire layout'
            return data[-2:], endpoint_id

        def restart_hidden(label, *, legacy=None):
            nonlocal daemon
            state = json.loads(state_path.read_text(encoding='utf-8'))
            state['quickShareVisibility'] = 'hidden'
            state['quickShareVisibleUntil'] = 0
            if legacy is not None:
                state['quickShareBluetoothRestore'] = legacy
            state_path.write_text(json.dumps(state), encoding='utf-8')
            daemon = start([binary], label)
            wait(label + ' starts hidden', lambda: prop('Visibility') == 'hidden')

        visibility('hidden')
        wait('hidden unregisters RFCOMM and stops BLE receive', lambda: not profiles() and receive_off())
        adapter_set('Alias', GLib.Variant('s', ''))
        assert adapter_prop('Alias') == adapter_prop('Name'), 'BlueZ empty Alias resets to Name'
        legacy_begin = len(scan_calls('Set'))
        # Seed records and controller state as left by 3A, including the
        # single-record format and a controller write still queued at crash.
        encoded_alias = bluetooth_name('Old1', 'Old Bluetooth name', 3)
        for case in ('queued-alias', 'user-renamed', 'discoverable', 'timeout-only'):
            assert stop(daemon) == 0
            daemon = None
            original_discoverable = case != 'discoverable'
            original_timeout = 180 if case in ('discoverable', 'timeout-only') else 0
            legacy = {'adapter': HCI0, 'alias': 'Fixture Bluetooth', 'encodedAlias': encoded_alias,
                      'aliasAccepted': True, 'discoverable': original_discoverable,
                      'discoverableTimeout': original_timeout, 'discoverableSet': case == 'discoverable',
                      'timeoutSet': original_timeout != 0}
            adapter_set('DiscoverableTimeout', GLib.Variant('u', 600 if original_timeout else 0))
            adapter_set('Discoverable', GLib.Variant('b', True))
            if case == 'queued-alias':
                bluez_call('SetDelay', '(su)', ('Alias', 600))
            adapter_set('Alias', GLib.Variant('s', 'User renamed' if case == 'user-renamed' else encoded_alias))
            marker = len(scan_calls('Set'))
            restart_hidden('daemon-legacy-' + case, legacy=legacy)
            if case == 'queued-alias':
                wait('restoring Alias queued behind old write', lambda: any(
                    r['args'][1:] == ['Alias', 'Fixture Bluetooth'] for r in scan_calls('Set')[marker:]))
                assert restore_record(), 'record deleted before controller confirmation'
                wait('controller applies queued legacy name', lambda: adapter_prop('Alias') == encoded_alias)
                assert restore_record(), 'record deleted while legacy alias is still applied'
            wait('legacy ' + case + ' startup restore', lambda: restored(
                'User renamed' if case == 'user-renamed' else 'Fixture Bluetooth',
                original_discoverable, original_timeout))
            if case == 'user-renamed':
                assert not any(r['args'][1] == 'Alias' for r in scan_calls('Set')[marker:])
            if original_timeout == 0:
                assert not any(r['args'][1] in ('Discoverable', 'DiscoverableTimeout')
                               for r in scan_calls('Set')[marker:])
            bluez_call('SetDelay', '(su)', ('Alias', 0))
            adapter_set('Alias', GLib.Variant('s', ''))
        adapter_set('Discoverable', GLib.Variant('b', False))
        adapter_set('DiscoverableTimeout', GLib.Variant('u', 180))
        legacy_end = len(scan_calls('Set'))
        visibility('everyone')
        wait('permanent RFCOMM profile', profiles)
        registration = scan_calls('RegisterProfile')[-1]
        assert registration['args'][1:] == ['a82efa21-ae5c-3dde-9bbc-f16da7b16c5a', {
            'Name': 'Quick Share', 'Channel': 0, 'RequireAuthentication': False,
            'RequireAuthorization': False, 'AutoConnect': False}]
        try:
            bluez_call('RegisterProfile', '(osa{sv})', ('/duplicate_uuid',
                'a82efa21-ae5c-3dde-9bbc-f16da7b16c5a', {'Role': GLib.Variant('s', 'client')}),
                'org.bluez.ProfileManager1', '/org/bluez')
        except GLib.Error as error:
            assert Gio.DBusError.get_remote_error(error) == 'org.bluez.Error.NotPermitted', error
        else:
            raise AssertionError('fake BlueZ allowed a duplicate UUID')
        test_uuid = '00000000-0000-0000-0000-000000000060'
        bluez_call('RegisterProfile', '(osa{sv})', ('/fixture_profile', test_uuid,
            {'Role': GLib.Variant('s', 'client')}), 'org.bluez.ProfileManager1', '/org/bluez')
        try:
            bluez_call('RegisterProfile', '(osa{sv})', ('/fixture_profile', test_uuid, {}),
                'org.bluez.ProfileManager1', '/org/bluez')
        except GLib.Error as error:
            assert Gio.DBusError.get_remote_error(error) == 'org.bluez.Error.AlreadyExists', error
        else:
            raise AssertionError('fake BlueZ allowed a repeated sender/path')
        bluez_call('UnregisterProfile', '(o)', ('/fixture_profile',), 'org.bluez.ProfileManager1', '/org/bluez')
        quiet('permanent visibility has no BLE advertisement without a sighting', receive_off)
        # RequestDisconnection and Release are restricted to BlueZ's unique owner.
        destination, profile_path = profiles()[0]
        for member, signature, arguments in [('Release', '()', ()),
                ('RequestDisconnection', '(o)', (HCI0 + '/rfcomm',))]:
            try:
                system_bus.call_sync(destination, profile_path, 'org.bluez.Profile1', member,
                    GLib.Variant(signature, arguments), None, Gio.DBusCallFlags.NONE, 3000, None)
            except GLib.Error as error:
                assert Gio.DBusError.get_remote_error(error) == 'org.freedesktop.DBus.Error.AccessDenied', error
            else:
                raise AssertionError('Profile1 accepted a non-BlueZ sender')
        local, remote = socket.socketpair()
        try:
            descriptors = Gio.UnixFDList.new()
            handle = descriptors.append(local.fileno())
            try:
                system_bus.call_with_unix_fd_list_sync(destination, profile_path, 'org.bluez.Profile1',
                    'NewConnection', GLib.Variant('(oha{sv})', (HCI0 + '/untrusted', handle, {})),
                    GLib.VariantType.new('()'), Gio.DBusCallFlags.NONE, 3000, descriptors, None)
            except GLib.Error as error:
                assert Gio.DBusError.get_remote_error(error) == 'org.freedesktop.DBus.Error.AccessDenied', error
            else:
                raise AssertionError('Profile1 accepted a non-BlueZ descriptor')
        finally:
            local.close()
            remote.close()
        # A fresh scanner process has no rate-limit history. Reset only through
        # a genuine daemon restart, then exercise the production 120-second window.
        with inject(system_bus, 'shutdown'):
            connection = rfcomm_connection('shutdown')
            assert stop(daemon) == 0
            daemon = None
            rfcomm_hup('daemon shutdown with peer held open', connection)
        before = len(additions())
        daemon = start([binary], 'daemon-bluetooth-window')
        wait('Bluetooth window daemon', lambda: prop('Visibility') == 'everyone' and profiles() and discovering())
        wait('Bluetooth window LAN publication', lambda: len(additions()) > before)
        port = additions()[-1]['args'][7]
        before_lan = len(additions())
        wait('LE burst for ordinary FE2C beacon', discovering)
        advert('AddDevice', 'bt_window')
        wait('ordinary FE2C still refreshes LAN', lambda: len(additions()) > before_lan)
        quiet('ordinary FE2C does not advertise FEF3', receive_off)
        beacon = bytes.fromhex('fc 12 8e 01') + bytes(20)
        wait('LE burst for service-data-only beacon', discovering)
        first_sighting = time.monotonic()
        advert('AddDevice', 'bt_service_data_only', data=beacon)
        wait('service-data-only FE2C opens the permanent window', lambda:
            receive_advertisements() and adapter_prop('Connectable') and restore_record())
        assert restore_record()['connectableSet']
        original_identity = check_receive_advertisement(name)
        wait('open receive window suspends scanning', lambda: not discovering())
        quiet('open window stays off the scanner', lambda: not discovering())
        registered = len(receive_calls('RegisterAdvertisement'))
        writes = len(connectable_writes())
        wait('permanent window resumes scanning in its last 15 seconds', discovering, seconds=110)
        assert time.monotonic() - first_sighting >= 104
        advert('SetServiceData', 'bt_service_data_only', data=beacon)
        wait('extended window suspends scanning again', lambda: not discovering(), seconds=4)
        time.sleep(max(0, first_sighting + 121 - time.monotonic()))
        assert receive_advertisements() and len(receive_calls('RegisterAdvertisement')) == registered, \
            'second Quick Share sighting must extend the advertisement without re-registering'
        assert prop('Visibility') == 'everyone' and not closed(port)
        assert len(connectable_writes()) == writes
        closed_at = time.monotonic()
        setprop('BluetoothScan', GLib.Variant('b', False))
        wait('turning scan off closes permanent BLE without dropping Connectable', lambda:
            not receive_advertisements() and adapter_prop('Connectable') and restore_record())
        advert('SetServiceData', 'bt_service_data_only', data=beacon)
        quiet('scan off keeps permanent visibility LAN-only during grace', lambda:
            not receive_advertisements() and adapter_prop('Connectable'))
        wait('Connectable restores after the grace period', receive_off, seconds=32)
        assert time.monotonic() - closed_at >= 29
        setprop('BluetoothScan', GLib.Variant('b', True))
        wait('LE burst after grace expiry', discovering)
        advert('SetServiceData', 'bt_service_data_only', data=beacon)
        wait('new qualified sighting opens another window', receive_advertisements)
        writes = len(connectable_writes())
        setprop('BluetoothScan', GLib.Variant('b', False))
        wait('permanent window closes before temporary window reopens', lambda: not receive_advertisements())
        visibility('everyone-temporary')
        wait('temporary window advertises even with scanning off', lambda:
            profiles() and receive_advertisements() and adapter_prop('Connectable'))
        assert check_receive_advertisement(name) == original_identity
        saved = restore_record()
        assert saved and saved['adapter'] == HCI0 and saved['connectableSet']
        before_unregister = len(receive_calls('UnregisterAdvertisement'))
        renamed_device = name + ' BLE'
        setprop('DeviceName', GLib.Variant('s', renamed_device), IFACE)
        wait('rename unregisters the old advertisement', lambda:
            len(receive_calls('UnregisterAdvertisement')) > before_unregister)
        wait('rename re-registers the BLE advertisement', lambda: receive_advertisements()
            and bytes(receive_calls('Advertisement')[-1]['args'][2]['ServiceData'][FEF3])[35:-10]
            == renamed_device.encode())
        wait('rename republishes LAN endpoint', lambda:
            base64.urlsafe_b64decode(bytes(additions()[-1]['args'][8][0])[2:] + b'===')[18:]
            == renamed_device.encode())
        assert check_receive_advertisement(renamed_device) == original_identity
        assert len(connectable_writes()) == writes, 'changing windows or renaming flapped Connectable'
        registered = len(receive_calls('RegisterAdvertisement'))
        bluez_call('SetPowered', '(b)', (False,))
        wait('power off withdraws receive and resets Connectable', receive_off)
        bluez_call('SetPowered', '(b)', (True,))
        wait('power on re-registers receive with Connectable enabled', lambda:
            len(receive_calls('RegisterAdvertisement')) > registered and receive_advertisements()
            and adapter_prop('Connectable') and (restore_record() or {}).get('connectableSet'))
        assert check_receive_advertisement(renamed_device) == original_identity
        setprop('BluetoothScan', GLib.Variant('b', True))
        quiet('temporary receive suppresses scanning with the toggle on', lambda: not discovering())
        port = additions()[-1]['args'][7]
        # A BR/EDR ACL can fail during SMP without delivering an RFCOMM fd.
        # The receive window and the existing profile must survive that attempt.
        acl_profile = profiles()
        acl_adverts = receive_advertisements()
        acl_changes = [len(receive_calls(method)) for method in ('RegisterAdvertisement', 'UnregisterAdvertisement')]
        acl_writes = len(connectable_writes())
        acl_connections = len(scan_calls('NewConnection'))
        acl_signals = len(signals)
        acl_state = restore_record()
        acl_until = prop('VisibleUntil')
        bluez_call('DropEarlyAcl', '(s)', ('early_acl_drop',))
        quiet('early ACL drop leaves the receive window open', lambda:
            prop('Visibility') == 'everyone-temporary'
            and prop('VisibleUntil') == acl_until
            and profiles() == acl_profile and receive_advertisements() == acl_adverts
            and adapter_prop('Connectable') and restore_record() == acl_state)
        assert acl_changes == [len(receive_calls(method)) for method in
                               ('RegisterAdvertisement', 'UnregisterAdvertisement')]
        assert len(connectable_writes()) == acl_writes
        assert len(scan_calls('NewConnection')) == acl_connections
        assert not any(s[0] in ('IncomingTransfer', 'NearbySharing') for s in signals[acl_signals:])
        with inject(system_bus, 'early_acl_drop'):
            assert len(scan_calls('NewConnection')) == acl_connections + 1
        rfcomm_hup('RFCOMM retry after early ACL drop', rfcomm_connection('early_acl_drop'))
        # Shared inbound cap: four RFCOMM slots also refuse a fifth and TCP.
        held = [inject(system_bus, 'slot' + str(i)) for i in range(4)]
        try:
            refused_bt('slot0', 'second RFCOMM connection from the same address')
            try:
                extra = inject(system_bus, 'extra')
            except GLib.Error:
                rfcomm_hup('inbound cap rejection', rfcomm_connection('extra'))
            else:
                extra.close()
                raise AssertionError('fifth Bluetooth connection accepted')
            with socket.create_connection(('127.0.0.1', port), timeout=2) as extra:
                extra.settimeout(2)
                assert extra.recv(1) == b'', 'TCP and RFCOMM must share inbound slots'
            bluez_call('Disconnect', '(s)', ('slot0',))
            rfcomm_hup('inbound cancellation', rfcomm_connection('slot0'))
            held[0].settimeout(3)
            assert held[0].recv(1) == b''
            visibility('hidden')
            try:
                extra = inject(system_bus, 'hidden_with_active_links')
            except GLib.Error:
                rfcomm_hup('hidden inbound rejection', rfcomm_connection('hidden_with_active_links'))
            else:
                extra.close()
                raise AssertionError('hidden router accepted an inbound connection')
            visibility('everyone-temporary')
        finally:
            for stream in held:
                stream.close()
        with wait('malformed RFCOMM connection', lambda: inject(system_bus, 'malformed')) as remote:
            connection = rfcomm_connection('malformed')
            remote.sendall(struct.pack('>I', 0x7fffffff))
            rfcomm_hup('malformed framing failure with peer held open', connection)
        # Release is already an unregister in BlueZ. A new adapter event
        # can recover, and a Settings page defers restoration until it closes.
        wait('BLE advertisement after inbound cap checks', receive_advertisements)
        adapter_set('Discoverable', GLib.Variant('b', True))
        release_marker = len(receive_calls('RegisterAdvertisement'))
        writes = len(connectable_writes())
        bluez_call('ReleaseAdvertisements', '(o)', (RECEIVE_ADVERTISEMENT,))
        wait('BlueZ Release drops the receive advertisement', lambda: not receive_advertisements())
        quiet('Release stays idle and Settings keeps Connectable', lambda:
            len(receive_calls('RegisterAdvertisement')) == release_marker
            and adapter_prop('Discoverable') and adapter_prop('Connectable') and restore_record())
        adapter_set('Discoverable', GLib.Variant('b', False))
        quiet('Discoverable false while visible neither restores Connectable nor retries Release', lambda:
            len(receive_calls('RegisterAdvertisement')) == release_marker and adapter_prop('Connectable'))
        bluez_call('SetPowered', '(b)', (True,))
        wait('adapter change retries after Release', lambda:
            receive_advertisements() and adapter_prop('Connectable'))
        assert len(connectable_writes()) == writes, 'Release and retry flapped Connectable'
        adapter_set('Discoverable', GLib.Variant('b', True))
        marker = len(scan_calls('Get'))
        visibility('hidden')
        wait('hidden withdraws BLE while Discoverable defers Connectable restore', lambda:
            not receive_advertisements() and not profiles() and adapter_prop('Connectable') and restore_record())
        def daemon_discoverable_reads(since):
            return [r for r in scan_calls('Get')[since:] if r['args'][1] == 'Discoverable'
                    and r['sender'] != system_bus.get_unique_name()]

        wait('hidden attempts the deferred restore', lambda: daemon_discoverable_reads(marker))
        quiet('Settings keeps Connectable while hidden', lambda: adapter_prop('Connectable'))
        marker = len(scan_calls('Get'))
        quiet('deferred restoration does not poll Discoverable', lambda: not daemon_discoverable_reads(marker))
        adapter_set('Discoverable', GLib.Variant('b', False))
        wait('Discoverable PropertiesChanged completes Connectable restore', receive_off)

        adapter_set('Connectable', GLib.Variant('b', True))
        visibility('everyone-temporary')
        wait('preexisting Connectable permits BLE receive', receive_advertisements)
        assert restore_record() is None
        visibility('hidden')
        wait('preexisting Connectable remains true', lambda: receive_off(connectable=True))
        adapter_set('Connectable', GLib.Variant('b', False))
        bluez_call('SetConnectableAvailable', '(b)', (False,))
        visibility('everyone-temporary')
        wait('adapter without Connectable still advertises', receive_advertisements)
        assert restore_record() is None
        visibility('hidden')
        wait('adapter without Connectable stops advertising', lambda: not receive_advertisements())
        bluez_call('SetConnectableAvailable', '(b)', (True,))

        # Startup restores even while hidden after BlueZ drops the client.
        visibility('everyone-temporary')
        wait('write-ahead record before crash', lambda: receive_advertisements()
            and adapter_prop('Connectable') and (restore_record() or {}).get('connectableSet'))
        daemon.kill()
        daemon.wait(timeout=3)
        daemon = None
        wait('crash drops the advertisement and profile', lambda:
            not receive_advertisements() and not profiles())
        assert adapter_prop('Connectable') and restore_record()
        restart_hidden('daemon-bluetooth-crash-recovery')
        wait('startup restores Connectable before any receive window', receive_off)
        setprop('DeviceName', GLib.Variant('s', name), IFACE)
        visibility('everyone-temporary')
        wait('hci0 record before unplug', lambda: receive_advertisements()
            and (restore_record() or {}).get('connectableSet'))
        old_hci0 = restore_record().copy()
        bluez_call('AddAdapter', '(sb)', ('hci1', True))
        bluez_call('RemoveAdapter', '(s)', ('hci0',))
        hci1 = '/org/bluez/hci1'
        wait('hci1 advertises with hci0 record retained', lambda:
            hci1 in restore_records() and any(entry[0] == hci1 for entry in receive_advertisements()))
        assert restore_record() == old_hci0, (restore_record(), old_hci0)
        if 'send' in peer_modes:
            received = send('bluetooth-hci1-with-hci0-record', [str(source)], bluetooth=True,
                bt_device='hci1/hotplug')
            assert Path(received['paths'][0]).read_bytes() == source.read_bytes()
        else:
            remote = inject(system_bus, 'hci1/hotplug')
            remote.close()
        # Startup must recover the present adapter and retain the absent one.
        daemon.kill()
        daemon.wait(timeout=3)
        daemon = None
        wait('hotplug crash profile removed', lambda: not profiles())
        state = json.loads(state_path.read_text(encoding='utf-8'))
        state['quickShareVisibility'] = 'hidden'
        state['quickShareVisibleUntil'] = 0
        state_path.write_text(json.dumps(state), encoding='utf-8')
        daemon = start([binary], 'daemon-bluetooth-multi-adapter-recovery')
        wait('present hci1 restored at startup', lambda: prop('Visibility') == 'hidden'
            and hci1 not in restore_records() and restore_record() == old_hci0)
        assert bluez_call('Get', '(ss)', (ADAPTER, 'Connectable'), PROPS, hci1)[0] is False
        bluez_call('AddAdapter', '(sb)', ('hci0', True))
        wait('absent hci0 restored on return while hidden', lambda: receive_off() and not profiles())
        bluez_call('RemoveAdapter', '(s)', ('hci1',))
        setprop('BluetoothScan', GLib.Variant('b', False))
        assert stop(daemon) == 0
        daemon = None
        state = json.loads(state_path.read_text(encoding='utf-8'))
        state['quickShareVisibility'] = 'everyone-temporary'
        state['quickShareVisibleUntil'] = int(time.time()) + 5
        state_path.write_text(json.dumps(state), encoding='utf-8')
        # Give the discovery isolation check below time for a full 4 s/8 s receive cycle.
        daemon = start([binary], 'daemon-bluetooth-short-window',
            dict(env, ANDROMEDA_CONNECT_QS_DISCOVERY_SECONDS='30'))
        wait('short persisted temporary window advertises', receive_advertisements)
        wait('temporary window expiry restores adapter', lambda: prop('Visibility') == 'hidden'
            and receive_off() and not profiles())

        # The send client keeps its own LE session during receive scan bursts.
        assert prop('BluetoothScan') is False and not discovering()
        call(QS, 'StartDiscovery')
        send_clients = wait('sender LE scan before receive burst', lambda: discovery_clients('le'))
        send_client, = send_clients
        le_filter = {'Transport': 'le', 'DuplicateData': True}
        assert send_clients == {send_client: le_filter}

        def receive_scan_clients():
            active = discovery_clients('le')
            assert prop('Discovering'), 'send discovery ended during receive burst cycle'
            assert active.get(send_client) == le_filter, active
            return {client: fields for client, fields in active.items() if client != send_client}

        before_stop = len(scan_calls('StopDiscovery'))
        setprop('BluetoothScan', GLib.Variant('b', True))
        receive_clients = wait('receive burst alongside send discovery', receive_scan_clients)
        receive_client, = receive_clients
        assert receive_clients == {receive_client: le_filter}
        wait('receive burst pauses', lambda: not receive_scan_clients())
        wait('receive burst resumes', receive_scan_clients)
        stops = [r['sender'] for r in scan_calls('StopDiscovery')[before_stop:]]
        assert stops == [receive_client], stops
        call(QS, 'StopDiscovery')
        wait('receive burst survives StopDiscovery', lambda: receive_client in discovery_clients('le')
            and send_client not in discovery_clients('le'))

        for condition in ('off', 'unpowered'):
            if condition == 'off':
                features([])
            else:
                features(['quick-share'])
                bluez_call('SetPowered', '(b)', (False,))
            visibility('everyone-temporary')
            quiet(condition + ' must not register RFCOMM or BLE', lambda: not profiles() and not receive_advertisements())
            visibility('hidden')
        bluez_call('SetPowered', '(b)', (True,))
        features(['quick-share'])
        # Failed writes/registration retry only at an adapter change or new
        # window. An unresponsive receive read must leave scanner, LAN and
        # StartDiscovery independent from it.
        def failed_calls(method):
            if method == 'SetConnectable':
                return [r for r in scan_calls('Set') if r['args'][1:] == ['Connectable', True]]
            if method == 'RegisterAdvertisement':
                return receive_calls(method)
            return scan_calls(method)

        for failure in ('RegisterProfile', 'RegisterAdvertisement', 'SetConnectable'):
            bluez_call('SetFailure', '(sb)', (failure, True))
            before_failure = len(failed_calls(failure))
            visibility('everyone-temporary')
            wait('Bluetooth injected failure call', lambda: len(failed_calls(failure)) > before_failure)
            quiet('Bluetooth failure has no busy retry', lambda: len(failed_calls(failure)) == before_failure + 1)
            wait('Bluetooth failure preserves LAN', lambda: 'quick-share' not in prop('Errors', IFACE))
            if failure == 'RegisterAdvertisement':
                assert adapter_prop('Connectable') and restore_record()
                writes = len(connectable_writes())
            bluez_call('SetFailure', '(sb)', (failure, False))
            bluez_call('SetPowered', '(b)', (True,))
            wait('Bluetooth adapter event retries failure', lambda: profiles() and receive_advertisements())
            if failure == 'RegisterAdvertisement':
                assert len(connectable_writes()) == writes, 'registration failure and retry flapped Connectable'
            visibility('hidden')
            wait('failure cleanup', lambda: not profiles() and receive_off())
        visibility('everyone-temporary')
        wait('receive advertisement before feature off', receive_advertisements)
        features([])
        wait('feature off unregisters BLE and restores Connectable', receive_off)
        visibility('hidden')
        features(['quick-share'])
        visibility('everyone-temporary')
        wait('receive advertisement before daemon stop', receive_advertisements)
        assert stop(daemon) == 0
        daemon = None
        wait('daemon stop unregisters BLE and restores Connectable', receive_off)
        restart_hidden('daemon-after-receive-shutdown')
        wait('scanner resumes after feature on', discovering)
        bluez_call('SetDelay', '(su)', ('GetConnectable', 10000))
        before_get = len(scan_calls('Get'))
        before_lan = len(additions())
        before_register = len(receive_calls('RegisterAdvertisement'))
        before_stop = len(scan_calls('StopDiscovery'))
        visibility('everyone-temporary')
        wait('unanswered receive Connectable read', lambda: any(
            r['args'][1] == 'Connectable' for r in scan_calls('Get')[before_get:]))
        wait('LAN is published despite the unanswered receive read', lambda: len(additions()) > before_lan)
        began = time.monotonic()
        call(QS, 'StartDiscovery')
        assert time.monotonic() - began < 1.5, 'StartDiscovery waited for BLE receive'
        call(QS, 'StopDiscovery')
        wait('the temporary receive window stops scanning despite its unanswered property read', lambda:
            len(scan_calls('StopDiscovery')) > before_stop and not discovering())
        setprop('BluetoothScan', GLib.Variant('b', False))
        visibility('hidden')
        quiet('canceled property read cannot register outside the window', lambda:
            len(receive_calls('RegisterAdvertisement')) == before_register)
        bluez_call('SetDelay', '(su)', ('GetConnectable', 0))
        setprop('BluetoothScan', GLib.Variant('b', True))
        wait('scanner resumes after receive cancellation', discovering)
        before = len(additions())
        visibility('everyone')
        wait('LAN publication after Bluetooth stage', lambda: len(additions()) > before)
        port = additions()[-1]['args'][7]
        print('Connect BLE receive: PASS (exact FEF3 bytes, visibility and scan gates, expiry, rename, '
              'Connectable, Release, crash and legacy restore, admission, independent scan and LAN)', flush=True)

        # Sending discovery uses the persistent caller's connection, independently
        # of visibility and of 2A-2's background Bluetooth scan.
        assert prop('Discovering') is False
        assert prop('HiddenNearby') == 0
        own_instance = additions()[-1]['args'][3]
        add_browse(own_instance, 'This must be skipped')
        add_browse(browse_instance('Bad1'), txt=[b'n=!'])
        add_browse('not-an-instance')
        good_instance = browse_instance('Good')
        add_browse(good_instance, ' \u202eNearby\0 receiver ')
        add_browse(hidden_instance, txt=hidden_txt)
        before_register = len(send_calls('RegisterAdvertisement'))
        bluez_call('SetPowered', '(b)', (False,))
        wait('scanner stopped for unpowered sender test', lambda: not discovering())
        property_mark = len(properties)
        call(QS, 'StartDiscovery')
        assert prop('Discovering') is True
        found = wait('prepared browser initial snapshot', lambda: nearby_objects())
        assert len(found) == 1, found
        nearby_path, target = next(iter(found.items()))
        assert nearby_path == ROOT + '/nearby/' + target['Id']
        assert target['Name'] == 'Nearby receiver' and target['Type'] == 'laptop', target
        assert DEVICE_IFACE not in call(MANAGER, 'GetManagedObjects')[0][nearby_path]
        wait('nameless instance counted', lambda: prop('HiddenNearby') == 1)
        wait('HiddenNearby addition signal', lambda: any(p[0] == QS
            and p[1].get('HiddenNearby') == 1 for p in properties[property_mark:]))
        assert len(nearby_objects()) == 1
        add_browse(hidden_instance, txt=hidden_txt)
        quiet('unpowered adapter must not advertise', lambda:
            len(send_calls('RegisterAdvertisement')) == before_register)
        assert prop('HiddenNearby') == 1
        property_mark = len(properties)
        remove_browse(hidden_instance)
        wait('ItemRemove clears hidden count', lambda: prop('HiddenNearby') == 0)
        wait('HiddenNearby removal signal', lambda: any(p[0] == QS
            and p[1].get('HiddenNearby') == 0 for p in properties[property_mark:]))
        remove_browse(good_instance)
        wait('ItemRemove removes Nearby', lambda: not nearby_objects())
        wait('ObjectManager Nearby removal signal', lambda: any(member == 'InterfacesRemoved'
            and data[0] == nearby_path and NEARBY_IFACE in data[1] for member, data in object_events))
        call(QS, 'StopDiscovery')
        assert prop('Discovering') is False
        wait('unpowered discovery leaves no inquiry', lambda: not discovery_clients('le'))
        for instance in (own_instance, browse_instance('Bad1'), 'not-an-instance'):
            remove_browse(instance)
        bluez_call('SetPowered', '(b)', (True,))
        wait('scanner still independent', discovering)
        setprop('BluetoothScan', GLib.Variant('b', False))
        wait('background scanner off before starting sender', lambda: not discovering())
        add_browse(good_instance)
        add_browse(hidden_instance, txt=hidden_txt)
        call(QS, 'StartDiscovery')
        wait('hidden instance before explicit stop', lambda: prop('HiddenNearby') == 1)
        send_clients = wait('powered send scan', lambda: discovery_clients('le'))
        setprop('BluetoothScan', GLib.Variant('b', True))
        wait('background scan runs alongside send scan', lambda: len(discovery_clients('le')) == 2)
        wait('powered BLE advertisement', lambda:
            len(send_calls('RegisterAdvertisement')) > before_register and send_calls('Advertisement'))
        ad = send_calls('Advertisement')[-1]['args'][2]
        assert ad == {'Type': 'broadcast', 'ServiceData': {FE2C:
            [252, 18, 142, 1, 66, 0, 0, 0, 0, 0, 0, 0, 0, 0, 191, 45, 91, 160, 225, 216, 117, 36, 202, 0]}}, ad
        before_unregister = len(send_calls('UnregisterAdvertisement'))
        setprop('BluetoothScan', GLib.Variant('b', False))
        wait('scan toggle off retains send scan', lambda: discovery_clients('le') == send_clients)
        quiet('scan toggle retains sender advertisement', lambda:
            len(send_calls('UnregisterAdvertisement')) == before_unregister)
        call(QS, 'StopDiscovery')
        wait('StopDiscovery unregisters advertisement', lambda:
            len(send_calls('UnregisterAdvertisement')) > before_unregister)
        assert not nearby_objects()
        assert prop('HiddenNearby') == 0
        wait('StopDiscovery stops the send scan', lambda: not discovering())

        with temporary_shell(bus, env['DBUS_SESSION_BUS_ADDRESS']) as caller:
            caller.call_sync(SERVICE, ROOT, QS, 'StartDiscovery', GLib.Variant('()', ()),
                None, Gio.DBusCallFlags.NO_AUTO_START, 3000, None)
            wait('caller-scoped Nearby', nearby_objects)
            wait('caller-scoped HiddenNearby', lambda: prop('HiddenNearby') == 1)
        wait('caller vanished ends discovery', lambda:
            not prop('Discovering') and not nearby_objects() and prop('HiddenNearby') == 0)
        wait('caller vanished ends send scan', lambda: not discovery_clients('le'))
        # Wait for any caller-owned registration cleanup before measuring the cap.
        quiet('caller cleanup settles', lambda: not prop('Discovering'))
        before_unregister = len(send_calls('UnregisterAdvertisement'))
        before_register = len(send_calls('RegisterAdvertisement'))
        call(QS, 'StartDiscovery')
        began = time.monotonic()
        wait('advertisement before cap', lambda:
            len(send_calls('RegisterAdvertisement')) > before_register)
        wait('Nearby before cap', nearby_objects)
        wait('HiddenNearby before cap', lambda: prop('HiddenNearby') == 1)
        # An idempotent Start does not renew the one-shot cap.
        call(QS, 'StartDiscovery')
        wait('five-second discovery cap', lambda:
            not prop('Discovering') and not nearby_objects() and prop('HiddenNearby') == 0, seconds=8)
        assert time.monotonic() - began < 7
        wait('discovery cap stops send scan', lambda: not discovery_clients('le'))
        wait('cap unregisters advertisement', lambda:
            len(send_calls('UnregisterAdvertisement')) > before_unregister)
        remove_browse(good_instance)
        remove_browse(hidden_instance)
        # The Nearby cap also bounds a snapshot emitted before Start replies.
        for index in range(40):
            add_browse(browse_instance(f'{index:04d}'), f'Receiver {index}')
        call(QS, 'StartDiscovery')
        wait('32 Nearby cap', lambda: len(nearby_objects()) == 32)
        for index in range(40):
            add_browse(browse_instance(f'H{index:03d}'), txt=hidden_txt)
        wait('32 HiddenNearby cap', lambda: prop('HiddenNearby') == 32)
        quiet('Nearby and HiddenNearby stay bounded', lambda:
            len(nearby_objects()) == 32 and prop('HiddenNearby') == 32)
        call(QS, 'StopDiscovery')
        assert not nearby_objects()
        assert prop('HiddenNearby') == 0
        for index in range(40):
            remove_browse(browse_instance(f'{index:04d}'))
            remove_browse(browse_instance(f'H{index:03d}'))

        # FEF3 service data discovers receivers and merges rotating addresses and LAN.
        call(QS, 'StartDiscovery')
        send_clients = wait('sender LE scan', lambda: discovery_clients('le'))
        send_client, = send_clients
        assert send_clients == {send_client: {'Transport': 'le', 'DuplicateData': True}}
        own_id = base64.urlsafe_b64decode(own_instance + '=' * (-len(own_instance) % 4))[1:5].decode()
        ble_receiver('own_ble', own_id)
        ble_receiver('no_address', 'Zero', address=bytes(6))
        advert('AddDevice', 'header', FEF3, b'VSAgABAKBAADAQC1rzsgAIE')
        for length in (6, 10, 27, 92):
            advert('AddDevice', f'short_{length}', FEF3, bytes([0x4a]) + bytes(length - 1))
        quiet('self, missing address, header and fast adverts are ignored', lambda:
            not nearby_objects() and prop('HiddenNearby') == 0)
        ble_receiver('hidden_ble', 'Hid1', name=None)
        ble_receiver('hidden_rotated', 'Hid1', name=None, address=dial_addresses['hidden_ble'])
        add_browse(hidden_instance, txt=hidden_txt)
        wait('hidden endpoint counted once across rotated BLE and LAN', lambda: prop('HiddenNearby') == 1)
        # Wait until Avahi actually resolves the duplicate before testing the fallback.
        quiet('LAN and BLE hidden endpoint stays deduplicated', lambda: prop('HiddenNearby') == 1)
        bluez_call('RemoveDevice', '(s)', ('hidden_ble',))
        remove_browse(hidden_instance)
        quiet('remaining rotated hidden advert keeps count', lambda: prop('HiddenNearby') == 1)
        bluez_call('RemoveDevice', '(s)', ('hidden_rotated',))
        wait('last hidden advert removed', lambda: prop('HiddenNearby') == 0)

        ble_receiver('ble_named', 'Ble1')
        target = wait('named BLE receiver', bluetooth_target)
        assert target['Type'] == 'phone' and set(target) == {'Id', 'Name', 'Type', 'EndpointKey', 'Protocol'} and target['Protocol'] == 'quick-share'
        ident = target['Id']
        ble_receiver('ble_rotated', 'Ble1', address=dial_addresses['ble_named'])
        quiet('rotated BLE address keeps one target', lambda: len(nearby_objects()) == 1)
        bluez_call('RemoveDevice', '(s)', ('ble_named',))
        quiet('rotated BLE address keeps the same id', lambda:
            len(nearby_objects()) == 1 and bluetooth_target()['Id'] == ident)
        ble_receiver('ble_rotated', 'Ble1', 'Renamed tablet', kind=2, method='SetServiceData')
        wait('ServiceData change updates endpoint', lambda: any(item['Id'] == ident
            and item['Name'] == 'Renamed tablet' and item['Type'] == 'tablet' for item in nearby_objects().values()))
        instance = browse_instance('Ble1')
        add_browse(instance, 'LAN wins')
        wait('one target with LAN preferred', lambda: len(nearby_objects()) == 1
            and next(iter(nearby_objects().values()))['Name'] == 'LAN wins')
        lan_id = next(iter(nearby_objects().values()))['Id']
        assert lan_id != ident
        remove_browse(instance)
        wait('LAN removal falls back to Bluetooth', lambda: len(nearby_objects()) == 1
            and next(iter(nearby_objects().values()))['Name'] == 'Renamed tablet')
        assert next(iter(nearby_objects().values()))['Id'] not in (ident, lan_id)
        advert('SetServiceData', 'ble_rotated', FEF3, b'VSAgABAKBAADAQC1rzsgAIE')
        wait('invalid ServiceData removes last BLE target', lambda: not nearby_objects())
        call(QS, 'StopDiscovery')
        wait('sender LE scan stopped', lambda: not discovery_clients('le'))
        assert any(r['sender'] == send_client for r in scan_calls('StopDiscovery'))
        for suffix in ('own_ble', 'no_address', 'header', 'short_6', 'short_10', 'short_27', 'short_92', 'ble_rotated'):
            bluez_call('RemoveDevice', '(s)', (suffix,))

        # Browser errors and Avahi owner loss remove only LAN sources. A merged
        # endpoint gets a new send id and immediately becomes Bluetooth-only.
        for failure in ('browser-failure', 'owner-loss', 'absent'):
            call(QS, 'StartDiscovery')
            if failure == 'browser-failure':
                wait('send scan before Avahi failures', discovering)
                ble_receiver('isolated', 'Solo')
            target = wait('BLE target before ' + failure, lambda: next((item
                for item in nearby_objects().values() if item['Name'] == 'Bluetooth receiver'), None))
            ident = target['Id']
            if failure != 'absent':
                add_browse(browse_instance('Solo'), 'Merged LAN receiver')
                add_browse(browse_instance('Only'), 'LAN-only receiver')
                wait('LAN targets before ' + failure, lambda: len(nearby_objects()) == 2
                    and any(item['Id'] != ident and item['Name'] == 'Merged LAN receiver'
                        for item in nearby_objects().values()))
            if failure == 'browser-failure':
                avahi_call('FailBrowsers', '()', ())
                wait('browser failure reports mDNS while BLE remains available', lambda:
                    prop('Errors', IFACE).get('quick-share') == 'mdns-unavailable'
                    and not prop('DiscoveryFailed'))
            elif failure == 'owner-loss':
                stop(avahi)
                avahi = None
            wait('Bluetooth target survives ' + failure, lambda: len(nearby_objects()) == 1
                and next(iter(nearby_objects().values()))['Name'] == 'Bluetooth receiver')
            fallback_id = next(iter(nearby_objects().values()))['Id']
            assert (fallback_id == ident) == (failure == 'absent')
            quiet('send scan survives ' + failure, lambda: prop('Discovering')
                and not prop('DiscoveryFailed') and bool(discovery_clients('le')) and len(nearby_objects()) == 1
                and next(iter(nearby_objects().values()))['Id'] == fallback_id)
            if failure == 'browser-failure':
                wait('browser failure automatically recreates LAN browser', lambda: len(nearby_objects()) == 2
                    and any(item['Id'] != fallback_id and item['Name'] == 'Merged LAN receiver'
                        for item in nearby_objects().values()), seconds=3)
                wait('browser recovery clears the mDNS diagnostic', lambda: 'quick-share' not in prop('Errors', IFACE))
                avahi_call('FailBrowsers', '()', ())
                wait('second browser failure clears LAN', lambda: len(nearby_objects()) == 1)
                call(QS, 'StartDiscovery')
                wait('repeated StartDiscovery restarts LAN immediately', lambda: len(nearby_objects()) == 2,
                    seconds=1.5)
            call(QS, 'StopDiscovery')
            wait('StopDiscovery without LAN', lambda: not discovery_clients('le') and not nearby_objects())
            if failure == 'browser-failure':
                remove_browse(browse_instance('Solo'))
                remove_browse(browse_instance('Only'))

        # Caller lifetime and expiry also work while Avahi is absent.
        with temporary_shell(bus, env['DBUS_SESSION_BUS_ADDRESS']) as caller:
            caller.call_sync(SERVICE, ROOT, QS, 'StartDiscovery', GLib.Variant('()', ()),
                None, Gio.DBusCallFlags.NO_AUTO_START, 3000, None)
            wait('Bluetooth-only caller target', nearby_objects)
        wait('Bluetooth-only caller loss stops discovery', lambda: not prop('Discovering')
            and not discovery_clients('le') and not nearby_objects())
        call(QS, 'StartDiscovery')
        wait('Bluetooth-only target before expiry', nearby_objects)
        wait('Bluetooth-only discovery expires', lambda: not prop('Discovering')
            and not discovery_clients('le') and not nearby_objects(), seconds=8)
        call(QS, 'StartDiscovery')
        target = next(iter(wait('Bluetooth target before Avahi restart', nearby_objects).values()))
        avahi = start(fake_avahi, 'fake-avahi-after-discovery-loss')
        wait('Avahi owner returns during send scan', lambda:
            system_bus.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus',
                'org.freedesktop.DBus', 'GetNameOwner', GLib.Variant('(s)', ('org.freedesktop.Avahi',)),
                None, Gio.DBusCallFlags.NONE, 3000, None))
        quiet('Avahi restart retains Bluetooth target', lambda: prop('Discovering')
            and bool(discovery_clients('le')) and len(nearby_objects()) == 1
            and next(iter(nearby_objects().values()))['Id'] == target['Id'])
        add_browse(browse_instance('Solo'), 'LAN after owner return')
        add_browse(browse_instance('Only'), 'LAN-only after owner return')
        wait('Avahi owner return recreates LAN browser', lambda: len(nearby_objects()) == 2
            and any(item['Id'] != target['Id'] and item['Name'] == 'LAN after owner return'
                for item in nearby_objects().values()))
        remove_browse(browse_instance('Solo'))
        remove_browse(browse_instance('Only'))
        call(QS, 'StopDiscovery')
        bluez_call('RemoveDevice', '(s)', ('isolated',))

        # Power, adapter removal and feature-off end this client's inquiry too.
        add_browse(browse_instance('Gate'), 'LAN remains')
        call(QS, 'StartDiscovery')
        wait('send scan before adapter lifecycle changes', discovering)
        ble_receiver('ble_gate', 'Gate')
        target = wait('adapter lifecycle target', lambda: next((o for o in nearby_objects().values()
            if o['Name'] == 'LAN remains'), None))
        bluez_call('SetPowered', '(b)', (False,))
        wait('power off retains LAN target', lambda: not discovery_clients('le')
            and len(nearby_objects()) == 1 and next(iter(nearby_objects().values()))['Name'] == 'LAN remains')
        assert next(iter(nearby_objects().values()))['Id'] == target['Id']
        bluez_call('SetPowered', '(b)', (True,))
        wait('power on resumes send scan and target', lambda: discovery_clients('le') and nearby_objects())
        bluez_call('RemoveAdapter', '(s)', ('hci0',))
        wait('adapter removed retains LAN target', lambda: not discovery_clients('le')
            and len(nearby_objects()) == 1 and next(iter(nearby_objects().values()))['Id'] == target['Id'])
        bluez_call('AddAdapter', '(sb)', ('hci0', True))
        wait('adapter added resumes send scan', lambda: discovery_clients('le') and nearby_objects())
        remove_browse(browse_instance('Gate'))
        wait('adapter return restores Bluetooth source', lambda: len(nearby_objects()) == 1
            and next(iter(nearby_objects().values()))['Name'] == 'Bluetooth receiver')
        features([])
        wait('feature off ends send scan and discovery', lambda: not discovery_clients('le') and not prop('Discovering') and not nearby_objects())
        bluez_call('RemoveDevice', '(s)', ('ble_gate',))
        features(['quick-share'])

        # A failed dial leaves the BLE target listed. Cancel closes a direct socket.
        visibility('hidden')
        wait('hidden before direct Bluetooth sends', lambda: not profiles())
        call(QS, 'StartDiscovery')
        wait('send scan before direct dial tests', discovering)
        ble_receiver('unreachable', 'Fail')
        target = wait('unreachable BLE receiver', bluetooth_target)
        before_register = len(scan_calls('RegisterProfile'))
        failed = call(QS, 'SendText', '(ssb)', (target['Id'], 'failed connection', False))[0]
        result = wait('direct dial failure', lambda: terminal(failed))
        assert result[1][1:] == ('failed', {'error': "Couldn't connect over Bluetooth"}), result
        assert bluetooth_target() == target
        assert prop('BluetoothLinks') == 0

        ble_receiver('unreachable', 'Fail', listen=True, method='SetServiceData')
        for _ in range(2):
            ident = call(QS, 'SendText', '(ssb)', (target['Id'], 'cancel connection', False))[0]
            with wait('direct dial accepted', dial_listeners['unreachable'].accept) as remote:
                wait('direct link counted', lambda: prop('BluetoothLinks') == 1)
                call(QS, 'CancelTransfer', '(s)', (ident,))
                assert wait('direct send canceled', lambda: terminal(ident))[1][1] == 'canceled'
                remote.settimeout(3)
                while remote.recv(4096):
                    pass
                assert prop('BluetoothLinks') == 0
        assert not profiles() and len(scan_calls('RegisterProfile')) == before_register
        call(QS, 'StopDiscovery')
        bluez_call('RemoveDevice', '(s)', ('unreachable',))
        print('Connect BLE send discovery: PASS (FEF3 validation, rotation, hidden count, merging, '
              'independent LE scan, dial failure, cancel and retry)', flush=True)

        visibility('hidden')
        wait('hidden before sending', lambda: closed(port))
        if 'receive' in peer_modes:
            outbound_sample = fixture / 'outgoing.bin'
            outbound_sample.write_bytes(b'Andromeda sender\n' * 200000)
            large_source = fixture / 'outgoing-large.bin'
            with large_source.open('wb') as output:
                output.truncate(128 * 1024 * 1024)

            def receive(label, method, signature, payload, decline=False, cancel=False, bluetooth=False,
                        both=False, lose_avahi=False):
                nonlocal avahi
                signals.clear()
                peer_name = 'Reference receiver 🪐'
                out = fixture / ('received-' + label)
                out.mkdir()
                process = start([peer_path, 'receive', '--out', str(out), '--name', peer_name,
                    '--timeout', '20'] + (['--decline'] if decline else []), 'receiver-' + label)
                log_path = fixture / ('receiver-' + label + '.log')

                def peer_lines():
                    return log_path.read_text(encoding='utf-8').splitlines()

                peer_port = int(wait('peer receive port', lambda:
                    next((line.split()[1] for line in peer_lines() if line.startswith('PORT ')), None)))
                instance = browse_instance('Send')
                if not bluetooth or both:
                    add_browse(instance, peer_name, peer_port)
                call(QS, 'StartDiscovery')
                if bluetooth or both:
                    wait('send scan before reference advert', discovering)
                    ble_receiver('outgoing', 'Send', peer_name + (' BT' if both else ''), kind=3, listen=True)
                target = wait('reference Nearby name', lambda: next((item for item in nearby_objects().values()
                    if item['Name'] == peer_name), None))
                if label == 'file':
                    empty_dir = fixture / 'empty-outgoing'
                    empty_dir.mkdir()
                    for paths in ([], [str(empty_dir)], [str(fixture / 'missing')],
                            [os.path.relpath(outbound_sample)], [str(outbound_sample)] * 1001):
                        qs_error('SendFiles', '(sas)', (target['Id'], paths), 'InvalidArgs')
                    qs_error('SendText', '(ssb)', (target['Id'], 'x' * 65537, False), 'InvalidArgs')
                if both:
                    wait('dual-medium LE scan', lambda: discovery_clients('le'))
                    quiet('LAN/BT is one target', lambda: len(nearby_objects()) == 1)
                if lose_avahi:
                    stop(avahi)
                    avahi = None
                    wait('merged receiver falls back after Avahi loss', lambda: len(nearby_objects()) == 1
                        and next(iter(nearby_objects().values()))['Name'] == peer_name + ' BT')
                    bluetooth_target = next(iter(nearby_objects().values()))
                    assert bluetooth_target['Id'] != target['Id']
                    target = bluetooth_target
                    bluetooth = True
                    both = False
                before_register = len(scan_calls('RegisterProfile'))
                ident = call(QS, method, signature, (target['Id'], *payload))[0]
                if bluetooth:
                    remote = wait('outgoing RFCOMM socket', dial_listeners['outgoing'].accept)
                    relay = OutgoingRelay(remote, peer_port)
                    relays.append(relay)
                waiting = wait('outgoing waiting PIN', lambda: next((s for s in signals
                    if s[0] == 'TransferChanged' and s[1][:2] == (ident, 'waiting')), None))
                pin = waiting[1][2]['pin']
                offer = wait('reference OFFER', lambda: next((line for line in peer_lines()
                    if line.startswith('OFFER ')), None))
                assert offer.split()[2] == pin, (offer, pin)
                assert any(s[0] == 'TransferChanged' and s[1][:2] == (ident, 'connecting') for s in signals)
                if cancel:
                    wait('mid-send progress', lambda: any(s[0] == 'TransferChanged'
                        and s[1][:2] == (ident, 'transferring') for s in signals))
                    process.send_signal(signal.SIGSTOP)
                    assert not terminal(ident), 'cancel fixture finished too soon'
                    call(QS, 'CancelTransfer', '(s)', (ident,))
                try:
                    result = wait('outgoing terminal ' + label, lambda: terminal(ident))
                    assert result[1][1] == ('canceled' if cancel else 'declined' if decline else 'done'), result
                finally:
                    if cancel:
                        process.send_signal(signal.SIGCONT)
                        stop(process)
                if not cancel:
                    process.wait(timeout=10)
                    if not decline:
                        assert process.returncode == 0 and 'RESULT Finished' in peer_lines(), peer_lines()
                        assert any(line.startswith('PAYLOAD ') for line in peer_lines()), peer_lines()
                        if method == 'SendFiles':
                            source = Path(payload[0][0])
                            assert (out / source.name).read_bytes() == source.read_bytes()
                        else:
                            assert any(payload[0] in line for line in peer_lines() if line.startswith('PAYLOAD ')), peer_lines()
                            if bluetooth:
                                expected = 'PAYLOAD Text(' + json.dumps(payload[0], ensure_ascii=False) + ')'
                                assert expected in peer_lines(), peer_lines()
                assert len([s for s in signals if s[0] == 'TransferChanged'
                    and s[1][0] == ident and s[1][1] in TERMINAL]) == 1
                if bluetooth:
                    relay.close()
                    relays.remove(relay)
                    wait('direct RFCOMM closed', lambda: prop('BluetoothLinks') == 0)
                assert not profiles() and len(scan_calls('RegisterProfile')) == before_register
                if both:
                    assert dial_listeners['outgoing'].accept() is None, 'dual-medium send must prefer LAN'
                call(QS, 'StopDiscovery')
                if avahi is not None and (not bluetooth or both):
                    remove_browse(instance)
                if bluetooth or both:
                    bluez_call('RemoveDevice', '(s)', ('outgoing',))
                wait('sender LE scan stopped', lambda: not discovery_clients('le'))
                assert prop('Visibility') == 'hidden' and closed(port)

            receive('file', 'SendFiles', '(sas)', ([str(outbound_sample)],))
            receive('decline', 'SendFiles', '(sas)', ([str(outbound_sample)],), decline=True)
            receive('text', 'SendText', '(ssb)', ('Hello from Andromeda 🪐', False))
            receive('url', 'SendText', '(ssb)', ('https://example.org/andromeda-send', True))
            receive('cancel', 'SendFiles', '(sas)', ([str(large_source)],), cancel=True)
            receive('bluetooth-file', 'SendFiles', '(sas)', ([str(outbound_sample)],), bluetooth=True)
            receive('bluetooth-text', 'SendText', '(ssb)', ('Bluetooth sender 🪐', False), bluetooth=True)
            receive('bluetooth-decline', 'SendText', '(ssb)', ('Decline Bluetooth', False), decline=True, bluetooth=True)
            receive('lan-and-bluetooth', 'SendText', '(ssb)', ('Prefer LAN', False), both=True)
            receive('bluetooth-avahi-loss', 'SendText', '(ssb)', ('Bluetooth after Avahi loss', False),
                both=True, lose_avahi=True)
            receive('bluetooth-no-avahi', 'SendText', '(ssb)', ('Bluetooth without Avahi', False), bluetooth=True)
            avahi = start(fake_avahi, 'fake-avahi-after-bluetooth-sends')
            wait('Avahi owner after Bluetooth sends', lambda:
                system_bus.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus',
                    'org.freedesktop.DBus', 'GetNameOwner', GLib.Variant('(s)', ('org.freedesktop.Avahi',)),
                    None, Gio.DBusCallFlags.NONE, 3000, None))

            print('Connect BLE send interop: PASS (SendFiles/SendText byte-identical, matching PINs, '
                  'decline, LAN preference and Bluetooth fallback)', flush=True)

        # Phase 4A: the scripted phone hosts the offered socket; base LAN and
        # fake RFCOMM both exercise the real receive/send sessions and D-Bus.
        if {'send', 'receive'} <= peer_modes:
            capability = subprocess.run([peer_path, '--bwu-version'], env=env,
                capture_output=True, text=True, timeout=5)
            assert capability.stdout.strip() == 'BWU 4A.1', 'Rebuild tools/quickshare-peer.sh build for Phase 4A'
            # The destination policy rejects all of the daemon's own interfaces.
            # Give the scripted phone a real remote IP in a child network namespace.
            namespace = start(['unshare', '--net', '--', 'sleep', 'infinity'], 'bwu-netns')  # killed at cleanup
            wait('BWU phone network namespace', lambda: namespace.poll() is None and
                os.readlink(f'/proc/{namespace.pid}/ns/net') != os.readlink('/proc/self/ns/net'))
            phone_net = ['nsenter', '-t', str(namespace.pid), '-n', '--']
            for command in (
                ['ip', 'link', 'add', 'bwu0', 'type', 'veth', 'peer', 'name', 'bwu1'],
                ['ip', 'link', 'set', 'bwu1', 'netns', str(namespace.pid)],
                ['ip', 'addr', 'add', '10.99.1.1/24', 'dev', 'bwu0'],
                ['ip', 'link', 'set', 'bwu0', 'up'],
                phone_net + ['ip', 'link', 'set', 'lo', 'up'],
                phone_net + ['ip', 'addr', 'add', '10.99.1.2/24', 'dev', 'bwu1'],
                phone_net + ['ip', 'addr', 'add', '10.99.1.3/24', 'dev', 'bwu1'],
                phone_net + ['ip', 'addr', 'add', '10.99.3.2/32', 'dev', 'bwu1'],
                phone_net + ['ip', 'link', 'set', 'bwu1', 'up'],
                ['ip', 'route', 'add', '10.99.3.2/32', 'via', '10.99.1.2', 'dev', 'bwu0'],
            ):
                subprocess.run(command, check=True, timeout=5)
            # Model a physical LAN interface on the fake system bus. A real veth
            # would be excluded from the daemon's Bluetooth destination policy.
            fake_lan_nm = start(['python3', str(tools / 'fake-networkmanager.py'),
                                 '--log', str(fixture / 'networkmanager-lan.jsonl'),
                                 '--interface', 'bwu0', '--address', '10.99.1.1',
                                 '--lan-only'], 'fake-networkmanager-lan')

            def nm_call(method, signature='()', args=()):
                return system_bus.call_sync(NM, NM_ROOT, NM_CONTROL, method,
                    GLib.Variant(signature, args), None, Gio.DBusCallFlags.NO_AUTO_START,
                    3000, None).unpack()

            def nm_idle():
                return nm_call('GetState') == (False, False, 0)

            wait('LAN NetworkManager fixture ready', nm_idle)
            bwu_source = fixture / 'upgrade.bin'
            bwu_source.write_bytes(bytes(range(256)) * (32 * 1024))
            transfer_iface = IFACE + '.Transfer'
            capability = subprocess.run([peer_path, '--lan-offer-version'], env=env,
                capture_output=True, text=True, timeout=5)
            assert capability.stdout.strip() == 'BWU 3C-3', 'Rebuild tools/quickshare-peer.sh build for 3C-3'
            for case, expected, proposal_count, outcomes in (
                ('in-flight', 'done', 1, ['ok']),
                ('retry', 'done', 2, ['refused', 'ok']),
                ('timeout', 'done', 1, ['timeout']),
                ('cancel', 'canceled', 1, []),
                ('decline', 'declined', 0, []),
            ):
                label = f'bwu-client-{case}'
                signals.clear()
                properties_start = len(properties)
                log_offset = daemon.log_path.stat().st_size
                before = len(additions())
                visibility('everyone-temporary')
                wait('BWU LAN offer publication', lambda: len(additions()) > before and profiles())
                suffix = 'bwu_client_' + case.replace('-', '_')
                relay = RfcommRelay(inject(system_bus, suffix), address='10.99.1.1')
                relays.append(relay)
                connection = rfcomm_connection(suffix)
                process = start(phone_net + [peer_path, 'send', '--upgrade', 'client-' + case,
                    '--addr', f'10.99.1.1:{relay.port}', '--file', str(bwu_source)], label)

                def client_lines():
                    return process.log_path.read_text(encoding='utf-8').splitlines()

                incoming = wait('BWU LAN offer consent', lambda: next((s for s in signals
                    if s[0] == 'IncomingTransfer'), None))
                ident, info = incoming[1]
                assert prop('Medium', transfer_iface, ROOT + '/transfer/' + ident) == 'bluetooth'
                wait('BWU pre-consent check', lambda: 'BWU CONSENT_READY' in client_lines())
                log = daemon.log_path.read_bytes()[log_offset:].decode()
                assert 'quick share: upgrade proposed WIFI_LAN' not in log, log
                call(QS, 'AnswerTransfer', '(sb)', (ident, case != 'decline'))
                began = time.monotonic()
                if case == 'cancel':
                    wait('BWU LAN offer cancellation point', lambda: 'BWU CANCEL_READY' in client_lines())
                    began = time.monotonic()
                    call(QS, 'CancelTransfer', '(s)', (ident,))
                result = wait(label, lambda: terminal(ident), seconds=25)
                assert result[1][1] == expected, result
                if case == 'cancel':
                    assert time.monotonic() - began < 2, result
                process.wait(timeout=5)
                lines = client_lines()
                assert process.returncode == 0 and f'PIN {info["pin"]}' in lines, lines
                switched = case in ('in-flight', 'retry')
                assert ('BWU SWITCHED' in lines) == switched, lines
                if expected == 'done':
                    assert 'RESULT Finished' in lines, lines
                    assert Path(result[1][2]['paths'][0]).read_bytes() == bwu_source.read_bytes(), label
                else:
                    assert not list(download.glob('.*.andromeda-part')), label
                for marker in {
                    'in-flight': ('BWU CROSSING_REFUSED', 'BWU BAD_INTRODUCTIONS_CLOSED'),
                    'retry': ('BWU FIRST_REFUSED',),
                    'timeout': ('BWU TIMED_OUT',),
                    'cancel': ('BWU CANCELED',),
                    'decline': ('BWU DECLINED',),
                }[case]:
                    assert marker in lines, lines
                changes = [values['Medium'] for iface, values, _ in properties[properties_start:]
                           if iface == transfer_iface and 'Medium' in values]
                assert changes == (['wifi-lan'] if switched else []), (label, changes)
                log = daemon.log_path.read_bytes()[log_offset:].decode()
                proposed = 'quick share: upgrade proposed WIFI_LAN'
                outcome_prefix = 'quick share: upgrade result WIFI_LAN '
                assert [line.split(proposed, 1)[1] for line in log.splitlines()
                        if proposed in line] == [''] * proposal_count, log
                assert [line.split(outcome_prefix, 1)[1] for line in log.splitlines()
                        if outcome_prefix in line] == outcomes, log
                assert log.count('quick share: peer mediums [WIFI_LAN] medium_role '
                                 '[support_wifi_direct_group_client]') == 1, log
                wait('BWU LAN offer transfer removed', lambda: ROOT + '/transfer/' + ident
                    not in call(MANAGER, 'GetManagedObjects')[0])
                rfcomm_hup(label, connection)
                relay.close()
                relays.remove(relay)
                visibility('hidden')
                wait('BWU LAN offer profile released', lambda: not profiles())
            print('Connect Bluetooth receive LAN offers: PASS (in-flight, retry, timeout, cancel, decline)', flush=True)
            cases = ('before', 'in-flight', 'no-ack', 'unreachable', 'early', 'no-safe',
                     'second', 'second-after-last', 'direct', 'hotspot', 'local', 'third-party',
                     'cancel-prepare', 'cancel-drain', 'off-subnet', 'consent-accept', 'consent-decline')
            for sending in (False, True):
                for bluetooth in (False, True):
                    for case in cases:
                        if case == 'third-party' and bluetooth:
                            continue  # Same-subnet hosts are allowed for Bluetooth.
                        if (case == 'off-subnet' and not bluetooth) or (case.startswith('consent-') and sending):
                            continue
                        decline = case == 'consent-decline'
                        label = f'bwu-{sending}-{bluetooth}-{case}'
                        signals.clear()
                        # Later sections read the whole property log (BluetoothScan); only mark the start.
                        properties_start = len(properties)
                        out = fixture / label
                        initial_medium = 'bluetooth' if bluetooth else 'wifi-lan'
                        relay = None
                        connection = None
                        local_service = None
                        upgrade_ip = {'third-party': '10.99.1.3', 'off-subnet': '10.99.3.2'}.get(case, '10.99.1.2')
                        args = phone_net + [peer_path, 'receive' if sending else 'send', '--upgrade', case,
                                '--upgrade-ip', upgrade_ip, '--bind', '10.99.1.2']
                        if case == 'local':
                            local_service = socket.socket()
                            local_service.bind(('10.99.1.1', 0))
                            local_service.listen(1)
                            local_service.settimeout(0.02)
                            args += ['--candidate-ip', '10.99.1.1',
                                     '--candidate-port', str(local_service.getsockname()[1])]
                        if sending:
                            args += ['--out', str(out)]
                            process = start(args, label)
                            log_path = fixture / (label + '.log')
                            peer_port = int(wait('BWU phone listener', lambda: next((line.split()[1]
                                for line in log_path.read_text(encoding='utf-8').splitlines()
                                if line.startswith('PORT ')), None)))
                            instance = browse_instance('Bwu1')
                            if not bluetooth:
                                add_browse(instance, 'BWU receiver', peer_port, address='10.99.1.2')
                            call(QS, 'StartDiscovery')
                            if bluetooth:
                                wait('send scan before BWU advert', discovering)
                                ble_receiver('bwu_send', 'Bwu1', 'BWU receiver', listen=True)
                            target = wait('BWU target', lambda: next((item for item in nearby_objects().values()
                                if item['Name'] == 'BWU receiver'), None))
                            ident = call(QS, 'SendFiles', '(sas)', (target['Id'], [str(bwu_source)]))[0]
                            assert prop('Medium', transfer_iface, ROOT + '/transfer/' + ident) == initial_medium
                            if bluetooth:
                                remote = wait('BWU outbound fd', dial_listeners['bwu_send'].accept)
                                relay = OutgoingRelay(remote, peer_port, address='10.99.1.2')
                                relays.append(relay)
                        else:
                            before = len(additions())
                            visibility('everyone-temporary')
                            wait('BWU publication', lambda: len(additions()) > before and profiles())
                            publication = additions()[-1]
                            port = publication['args'][7]
                            encoded_id = publication['args'][3]
                            our_id = base64.urlsafe_b64decode(encoded_id + '=' * (-len(encoded_id) % 4))[1:5].decode()
                            if bluetooth:
                                suffix = 'bwu_' + case.replace('-', '_')
                                relay = RfcommRelay(inject(system_bus, suffix), address='10.99.1.1')
                                relays.append(relay)
                                connection = rfcomm_connection(suffix)
                            args += ['--addr', f'10.99.1.1:{relay.port if relay else port}',
                                     '--expected-id', our_id, '--file', str(bwu_source)]
                            process = start(args, label)
                            log_path = fixture / (label + '.log')
                            incoming = wait('BWU consent', lambda: next((s for s in signals
                                if s[0] == 'IncomingTransfer'), None))
                            ident = incoming[1][0]
                            assert prop('Medium', transfer_iface, ROOT + '/transfer/' + ident) == initial_medium
                            if case.startswith('consent-'):
                                wait('BWU offer deferred', lambda: 'BWU DEFERRED' in
                                     log_path.read_text(encoding='utf-8').splitlines())
                            call(QS, 'AnswerTransfer', '(sb)', (ident, not decline))
                        cancel = case.startswith('cancel-')
                        if cancel:
                            wait('BWU cancellation point', lambda: 'BWU CANCEL_READY' in
                                 log_path.read_text(encoding='utf-8').splitlines())
                        began = time.monotonic()
                        if cancel:
                            call(QS, 'CancelTransfer', '(s)', (ident,))
                        result = wait(label, lambda: terminal(ident), seconds=25)
                        expected = ('canceled' if cancel else 'declined' if decline
                                    else 'failed' if case == 'no-safe' else 'done')
                        assert result[1][1] == expected, result
                        if cancel:
                            assert time.monotonic() - began < 2, result
                        process.wait(timeout=8)
                        lines = log_path.read_text(encoding='utf-8').splitlines()
                        assert process.returncode == 0, (label, lines)
                        if sending:
                            waiting = next(s for s in signals if s[0] == 'TransferChanged'
                                and s[1][:2] == (ident, 'waiting'))
                            expected_pin = waiting[1][2]['pin']
                        else:
                            expected_pin = incoming[1][1]['pin']
                        assert f'PIN {expected_pin}' in lines, lines
                        refused = case in ('unreachable', 'direct', 'hotspot', 'local', 'third-party', 'off-subnet')
                        if cancel:
                            assert 'BWU CANCELED' in lines, lines
                            assert not list(download.glob('.*.andromeda-part'))
                        elif case == 'no-safe':
                            assert 'BWU BOUNDED_ERROR' in lines and time.monotonic() - began < 15, lines
                            assert not list(download.glob('.*.andromeda-part'))
                        elif decline:
                            assert 'BWU DECLINED' in lines and 'BWU INTRODUCTION' not in lines, lines
                            assert not list(download.glob('.*.andromeda-part'))
                        else:
                            assert 'RESULT Finished' in lines, lines
                            if refused:
                                assert 'BWU REFUSED' in lines and 'BWU SWITCHED' not in lines, lines
                            else:
                                assert 'BWU INTRODUCTION' in lines and 'BWU SWITCHED' in lines, lines
                            if case in ('second', 'second-after-last'):
                                assert 'BWU SECOND_REFUSED' in lines, lines
                            saved = out / bwu_source.name if sending else Path(result[1][2]['paths'][0])
                            assert saved.read_bytes() == bwu_source.read_bytes(), label
                        changes = [values['Medium'] for iface, values, _ in properties[properties_start:]
                                   if iface == transfer_iface and 'Medium' in values]
                        assert changes == ([] if refused or decline or case == 'cancel-prepare' else ['wifi-lan']), (label, changes)
                        if local_service is not None:
                            try:
                                accepted, _ = local_service.accept()
                            except socket.timeout:
                                pass
                            else:
                                accepted.close()
                                raise AssertionError('BWU connected to a local service')
                            finally:
                                local_service.close()
                        assert len([s for s in signals if s[0] == 'TransferChanged'
                            and s[1][0] == ident and s[1][1] in TERMINAL]) == 1
                        wait('BWU transfer object removed', lambda: ROOT + '/transfer/' + ident
                            not in call(MANAGER, 'GetManagedObjects')[0])
                        if bluetooth and sending:
                            wait('BWU outbound RFCOMM closed', lambda: prop('BluetoothLinks') == 0)
                        elif bluetooth:
                            rfcomm_hup(label, connection)
                        if relay is not None:
                            relay.close()
                            relays.remove(relay)
                        if sending:
                            call(QS, 'StopDiscovery')
                            if bluetooth:
                                bluez_call('RemoveDevice', '(s)', ('bwu_send',))
                            else:
                                remove_browse(instance)
                        visibility('hidden')
                        wait('BWU base profile released', lambda: not profiles())
                        # Neither daemon nor scripted phone may print offer credentials.
                        for log in fixture.glob('*.log'):
                            content = log.read_text(encoding='utf-8', errors='replace')
                            assert not any(secret in content for secret in (
                                'BWU-PRIVATE-SSID', 'BWU-PRIVATE-PASSWORD', 'BWU-PRIVATE-GATEWAY')), log
            stop(fake_lan_nm)
            request_capability = subprocess.run([peer_path, '--direct-request-version'], env=env,
                capture_output=True, text=True, timeout=5)
            assert request_capability.stdout.strip() == 'BWU 3C Rev 9', (
                'Rebuild tools/quickshare-peer.sh build for the 3C Rev 9 cases')
            switch = 'ANDROMEDA_CONNECT_WIFI_DIRECT'
            drop_in = fixture / '50-andromeda-quickshare.conf'
            drop_in_text = ('[device-andromeda-qs]\n'
                            'match-device=interface-name:aqsd0;interface-name:aqsvrf0\n'
                            'allowed-connections=origin:andromeda-quickshare\n')
            drop_in.write_text(drop_in_text, encoding='ascii')
            env['ANDROMEDA_CONNECT_TEST_NM_DROP_IN'] = str(drop_in)
            nm_config = fixture / 'NetworkManager.conf'
            env['ANDROMEDA_CONNECT_TEST_NM_CONFIG'] = str(nm_config)
            helper = fixture / 'andromeda-wifi-direct'
            current_helper = tools.parent / 'helper/andromeda-wifi-direct'
            old_helper = fixture / 'andromeda-wifi-direct-old'
            old_helper.write_text("#!/bin/sh\nprintf '6\\n'\n", encoding='ascii')
            old_helper.chmod(0o755)
            env['ANDROMEDA_CONNECT_TEST_WIFI_DIRECT_HELPER'] = str(helper)
            sys_class_net = fixture / 'direct-sys-class-net'
            for interface, phy in (('wlan-fixture', 'phy4'), ('wlan-secondary', 'phy7'), ('aqsd0', 'phy4')):
                path = sys_class_net / interface / 'phy80211'
                path.mkdir(parents=True)
                (path / 'name').write_text(phy + '\n', encoding='ascii')
            env['ANDROMEDA_CONNECT_TEST_SYS_CLASS_NET'] = str(sys_class_net)
            device_status = fixture / 'direct-device-status'
            # nmcli orders the helper's adapter first. D-Bus GetDevices returns the secondary first.
            device_status.write_text('wlan-fixture:wifi:connected:/org/freedesktop/NetworkManager/Devices/6\n'
                                     'wlan-secondary:wifi:connected:/org/freedesktop/NetworkManager/Devices/8\n',
                                     encoding='ascii')
            env['ANDROMEDA_CONNECT_TEST_NM_DEVICE_STATUS'] = str(device_status)
            backend_fixtures = json.loads((tools / 'wifi-direct-backend-fixtures.json').read_text())
            default_backend = next(config for config, allowed in backend_fixtures if allowed)
            iwd_backend = next(config for config, allowed in backend_fixtures if not allowed and '[device-unrelated]' in config)
            nm_config.write_text(default_backend, encoding='ascii')

            def run_ip(*args):
                subprocess.run(['ip', *args], check=True, timeout=5, capture_output=True)

            # The Wi-Fi Direct peer endpoint is separate from the RFCOMM relay.
            run_ip('link', 'add', 'bwu-direct0', 'type', 'veth', 'peer', 'name', 'bwu2')
            run_ip('link', 'set', 'bwu2', 'netns', str(namespace.pid))
            run_ip('link', 'set', 'bwu-direct0', 'addrgenmode', 'none')
            run_ip('link', 'set', 'bwu-direct0', 'up')
            for command in (('addr', 'add', '10.99.2.2/24', 'dev', 'bwu2'), ('link', 'set', 'bwu2', 'up')):
                subprocess.run(phone_net + ['ip', *command], check=True, timeout=5)

            nm_log = fixture / 'networkmanager.jsonl'
            fake_nm = start(['python3', str(tools / 'fake-networkmanager.py'), '--log', str(nm_log),
                             '--interface', 'bwu-direct0', '--address', '10.99.2.1', '--station'],
                            'fake-networkmanager')
            wait('Direct NetworkManager fixture ready', nm_idle, watched=fake_nm)
            fake_units = start(['python3', str(tools / 'fake-wifi-direct-units.py'), str(nm_log)],
                               'fake-wifi-direct-units')
            wait('Wi-Fi Direct unit and polkit fixtures ready',
                 lambda: 'READY' in fake_units.log_path.read_text(encoding='utf-8').splitlines(),
                 watched=fake_units)

            def direct_units(method, signature='()', params=()):
                return bus.call_sync('org.freedesktop.systemd1', '/org/freedesktop/systemd1',
                                     'org.andromeda.FakeWifiDirectUnits', method,
                                     GLib.Variant(signature, params), None,
                                     Gio.DBusCallFlags.NO_AUTO_START, 3000, None)

            def unit_result(method, result, start=0, **fields):
                return {'method': 'Unit-' + method, 'result': result, **fields} in records(nm_log)[start:]

            def direct_daemon_ready():
                owner, = bus.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus',
                    'org.freedesktop.DBus', 'GetNameOwner', GLib.Variant('(s)', (SERVICE,)), None,
                    Gio.DBusCallFlags.NO_AUTO_START, 3000, None).unpack()
                return owner and prop('Visibility')

            # Startup reconciles even if an interrupted add never created a station.
            assert stop(daemon) == 0
            startup_offset = len(records(nm_log))
            daemon = start([binary], 'daemon-no-station')
            wait('startup reconciles without a station', lambda: unit_result('del', 'done', startup_offset),
                 watched=daemon)
            assert socket.if_nametoindex('bwu-direct0')
            # A leftover owned station is cleaned at startup. A foreign one is preserved.
            assert stop(daemon) == 0
            run_ip('link', 'set', 'bwu-direct0', 'down')
            run_ip('link', 'set', 'bwu-direct0', 'name', 'aqsd0')
            run_ip('link', 'set', 'aqsd0', 'up')
            startup_offset = len(records(nm_log))
            daemon = start([binary], 'daemon-foreign-station')
            wait('startup reconciles with a foreign station', lambda: unit_result('del', 'done', startup_offset),
                 watched=daemon)
            assert socket.if_nametoindex('aqsd0')
            assert stop(daemon) == 0
            direct_units('AdoptStation')
            startup_offset = len(records(nm_log))
            daemon = start([binary], 'daemon-owned-station')
            wait('startup removes the owned station', lambda: unit_result('del', 'done', startup_offset), watched=daemon)
            assert socket.if_nametoindex('bwu-direct0')
            wait('station daemon ready', lambda: prop('Visibility') == 'hidden', watched=daemon)

            direct_cases = (
                ('success', 'success', '', None),
                ('no-home-ap', 'no-home-ap', '', None),
                ('old-helper', 'old-helper', '', None),
                ('plaintext', 'success', '-plaintext', None),
                ('plaintext-cancel', 'success', '-plaintext-cancel', None),
                ('encrypted-cancel', 'success', '-encrypted-cancel', None),
                ('plaintext-wrong-mode', 'success', '-plaintext-wrong-mode', None),
                ('encrypted-wrong-mode', 'success', '-encrypted-wrong-mode', None),
                ('kill-switch', 'success', '-blocked', None),
                ('no-grant', 'success', '-blocked', 'helper unavailable'),
                ('no-drop-in', 'success', '-blocked', 'helper unavailable'),
                ('iwd', 'iwd', '-blocked', 'backend'),
                ('table-route', 'success', '-blocked', 'route table busy'),
                ('old-helper-table-route', 'old-helper', '-blocked', 'route table busy'),
                ('table-rule', 'success', '-blocked', 'route table busy'),
                ('wrong-master', 'success', '-failed', 'not isolated'),
                ('local-lease', 'local-lease', '-failed', 'not isolated'),
                ('wide-lease', 'wide-lease', '-failed', 'not isolated'),
                ('wrong-prefix', 'wrong-prefix', '-failed', 'not isolated'),
                ('change-before', 'success', '-change-before', 'lease changed'),
                ('change-after', 'success', '-change-after', 'lease changed'),
                ('bad-ssid', 'success', '-bad-ssid', None),
                ('unknown-channel', 'success', '-unknown-channel', None),
                ('dfs-channel', 'success', '-dfs-channel', None),
                ('activation-failed', 'activation-failed', '-failed', 'activation failed'),
                ('helper-failed', 'success', '-failed', 'helper failed'),
                ('refused', 'success', '-refused', None),
                ('silent', 'success', '-silent', None),
                ('cancel', 'hold', '-cancel', None),
                ('kill', 'success', '-kill', None),
                ('shutdown', 'hold', '-cancel', None),
            )
            for case, mode, suffix, reason in direct_cases:
                plaintext = suffix.startswith('-plaintext')
                wrong_mode = suffix.endswith('-wrong-mode')
                switched_cancel = suffix in ('-plaintext-cancel', '-encrypted-cancel')
                legacy = mode == 'old-helper'
                switched = case in ('success', 'no-home-ap', 'old-helper', 'change-after') or plaintext or wrong_mode or switched_cancel
                configure_kill_switch = (case == 'kill-switch') != (env.get(switch) == '0')
                if configure_kill_switch or case in ('no-grant', 'no-drop-in'):
                    assert stop(daemon) == 0
                    daemon = None
                    if case == 'kill-switch':
                        env[switch] = '0'
                    else:
                        env.pop(switch, None)
                if case == 'no-drop-in':
                    drop_in.unlink()
                direct_units('SetGranted', '(b)', (case != 'no-grant',))
                # Both services own bus names in iwd mode. The merged policy
                # still prevents a request from reaching the peer.
                nm_config.write_text(iwd_backend if case == 'iwd' else default_backend, encoding='ascii')
                add_failure = 'helper failed' if case == 'helper-failed' else ''
                direct_units('SetAddFailure', '(s)', (add_failure,))
                add_mode = 'legacy' if legacy else 'no-master' if case == 'wrong-master' else 'early'
                direct_units('SetAddMode', '(s)', (add_mode,))
                helper.unlink(missing_ok=True)
                helper.symlink_to(old_helper if legacy else current_helper)
                if daemon is None:
                    startup_offset = len(records(nm_log))
                    daemon = start([binary], f'daemon-direct-{case}')
                    wait('Direct daemon ready', lambda: prop('Visibility') == 'hidden', watched=daemon)
                    if case != 'no-grant':
                        wait('Direct startup cleanup', lambda: unit_result('del', 'done', startup_offset),
                             watched=daemon)
                nm_call('SetMode', '(s)', (mode,))

                busy = None
                if case in ('table-route', 'old-helper-table-route'):
                    busy = ('route', 'blackhole', '198.18.0.0/24', 'table', '30561')
                elif case == 'table-rule':
                    busy = ('-6', 'rule', 'pref', '10561', 'lookup', '30561')
                if busy:
                    verb_position = 2 if busy[0] == '-6' else 1
                    run_ip(*busy[:verb_position], 'add', *busy[verb_position:])

                nm_start = len(records(nm_log))
                daemon_log = daemon.log_path
                log_offset = daemon_log.stat().st_size
                signals.clear()
                properties_start = len(properties)
                label = f'direct-{case}'
                bt_device = 'bwu_' + label.replace('-', '_')
                before = len(additions())
                visibility('everyone-temporary')
                wait('Direct base profile', lambda: len(additions()) > before and profiles(), watched=daemon)
                encoded_id = additions()[-1]['args'][3]
                our_id = base64.urlsafe_b64decode(encoded_id + '=' * (-len(encoded_id) % 4))[1:5].decode()
                relay = RfcommRelay(inject(system_bus, bt_device), address='10.99.1.1')
                relays.append(relay)
                process = start(phone_net + [peer_path, 'send', '--upgrade', 'direct-request' + suffix,
                    '--expected-ap-frequency', 'none' if case == 'no-home-ap' else '5180' if legacy else '2437',
                    '--bind', '10.99.2.2', '--addr', f'10.99.1.1:{relay.port}',
                    '--expected-id', our_id, '--file', str(bwu_source)], label)

                def peer_lines():
                    return process.log_path.read_text(encoding='utf-8').splitlines()

                incoming = wait('Direct consent', lambda: next((s for s in signals
                    if s[0] == 'IncomingTransfer'), None), seconds=20, watched=process)
                ident = incoming[1][0]
                transfer_path = ROOT + '/transfer/' + ident
                assert prop('Medium', transfer_iface, transfer_path) == 'bluetooth'
                cleanup_methods = {'DeactivateConnection', 'Delete', 'ClientGone', 'ProfileRemoved', 'ControllerRemoved'}
                early = [entry for entry in records(nm_log)[nm_start:]
                         if entry['method'] not in cleanup_methods and not entry['method'].endswith('-del')]
                assert not early, f'Wi-Fi Direct probe started before consent ({case}): {early[:4]}'
                call(QS, 'AnswerTransfer', '(sb)', (ident, True))

                if case in ('change-before', 'change-after'):
                    wait('peer ready for lease change', lambda: 'BWU WAIT_LEASE_CHANGE' in peer_lines(),
                         watched=process)
                    nm_call('ChangeStationAddress', '(b)', (case == 'change-after',))
                stopped = case in ('kill', 'shutdown')
                if case == 'kill':
                    wait('Direct TCP connection ready', lambda: 'BWU CANCEL_READY' in peer_lines()
                         and nm_call('GetState') == (False, True, 2), watched=process)
                    daemon.kill()
                    assert daemon.wait(timeout=5) == -signal.SIGKILL
                elif case in ('cancel', 'shutdown'):
                    wait('Direct port activating', lambda: nm_call('GetState') == (False, True, 1),
                         watched=process)
                    if case == 'cancel':
                        call(QS, 'CancelTransfer', '(s)', (ident,))
                    else:
                        assert stop(daemon) == 0

                if not stopped:
                    result = wait('Direct transfer ' + case, lambda: terminal(ident), seconds=35)
                    if switched_cancel or case == 'cancel':
                        expected = 'canceled'
                    elif wrong_mode or case == 'change-after':
                        expected = 'failed'
                    else:
                        expected = 'done'
                    assert result[1][1] == expected, result
                    if expected == 'done':
                        assert Path(result[1][2]['paths'][0]).read_bytes() == bwu_source.read_bytes(), label
                    wait('Direct transfer object removed', lambda: transfer_path not in call(MANAGER, 'GetManagedObjects')[0])
                process.wait(timeout=8)
                lines = peer_lines()
                assert process.returncode == 0, (label, lines)
                marker = {
                    '-blocked': 'BWU NO_DIRECT_REQUEST', '-refused': 'BWU REQUEST_REFUSED',
                    '-silent': 'BWU REQUEST_IGNORED', '-cancel': 'BWU CANCELED', '-kill': 'BWU CANCELED',
                    '-change-after': 'BWU LEASE_LOST', '': 'BWU SWITCHED', '-plaintext': 'BWU SWITCHED',
                    '-plaintext-cancel': 'BWU CANCELED', '-encrypted-cancel': 'BWU CANCELED',
                    '-plaintext-wrong-mode': 'BWU WRONG_MODE_REJECTED',
                    '-encrypted-wrong-mode': 'BWU WRONG_MODE_REJECTED',
                }.get(suffix, 'BWU REFUSED')
                assert marker in lines, lines
                if suffix == '-failed':
                    assert lines.count('BWU REFUSED') == 2, lines
                if not switched_cancel and not wrong_mode and suffix not in ('-cancel', '-kill', '-change-after'):
                    assert 'RESULT Finished' in lines, lines

                log = daemon_log.read_bytes()[log_offset:].decode()
                requests = int(suffix != '-blocked')
                assert lines.count('BWU DIRECT_REQUEST') == requests, lines
                assert log.count('quick share: upgrade requested WIFI_DIRECT') == requests, log
                if reason:
                    assert any(line.endswith(f'wifi-direct: {reason}') or line.endswith(f'failed ({reason})')
                               for line in log.splitlines()), (label, log)
                changes = [values['Medium'] for iface, values, _ in properties[properties_start:]
                           if iface == transfer_iface and 'Medium' in values]
                assert changes == (['wifi-direct'] if switched else []), (label, changes)
                switch_log = f'quick share: upgrade result WIFI_DIRECT ok (encryption {"off" if plaintext else "on"})'
                close_log = 'quick share: wifi-direct link closed'
                assert log.count(switch_log) == log.count(close_log) == int(switched), (label, log)
                if wrong_mode:
                    assert f'{close_log} (bad-frame)' in log, (label, log)
                if switched_cancel:
                    assert f'{close_log} (cancelled)' in log, (label, log)

                if stopped:
                    daemon = None
                wait('Direct profiles removed', nm_idle, seconds=5)
                port_added = switched or case in ('local-lease', 'wrong-prefix', 'wide-lease',
                                                  'change-before', 'activation-failed', 'cancel', 'kill', 'shutdown')
                controller_added = port_added or case in ('wrong-master', 'helper-failed')
                if controller_added and case != 'kill':
                    wait('Direct station removed', lambda: unit_result('del', 'done', nm_start))
                methods = [entry['method'] for entry in records(nm_log)[nm_start:]]
                assert methods.count('ControllerAdded') == int(controller_added), methods
                assert methods.count('PortAdded') == int(port_added), methods
                assert methods.count('AddAndActivateConnection2') == int(controller_added) + int(port_added), methods
                channel = 'shared' if legacy else 'split'
                channel_logs = [line for line in log.splitlines() if 'wifi-direct: channel ' in line]
                assert len(channel_logs) == int(controller_added and case not in ('helper-failed', 'no-home-ap')), log
                assert all(line.endswith(f'wifi-direct: channel {channel}') for line in channel_logs), log
                if controller_added:
                    assert methods.count('Unit-add') == 1, methods
                    assert (methods.index('Unit-add') < methods.index('ControllerAdded')) == legacy, methods
                    if port_added:
                        assert methods.index('Unit-add') < methods.index('PortAdded'), methods
                    if case == 'kill':
                        assert methods[-3:] == [
                            'ClientGone', 'ProfileRemoved', 'ControllerRemoved'], methods
                        assert not {'DeactivateConnection', 'Delete', 'Unit-del'}.intersection(methods), methods
                    else:
                        cleanup = ['DeactivateConnection', 'ProfileRemoved', 'Delete'] if port_added else []
                        cleanup += ['DeactivateConnection', 'ControllerRemoved', 'Delete', 'Unit-del']
                        assert methods[methods.index('DeactivateConnection'):] == cleanup, methods
                        assert socket.if_nametoindex('bwu-direct0')
                    if switched or case in ('change-before', 'kill'):
                        assert 'StationLeaseIsolated' in methods, methods
                    assert 'wifi-direct: route table busy' not in log, log
                else:
                    assert 'Unit-add' not in methods, methods
                if add_failure:
                    assert unit_result('add', 'failed', nm_start, reason=add_failure), methods
                if busy:
                    run_ip(*busy[:verb_position], 'del', *busy[verb_position:])
                if case == 'no-drop-in':
                    drop_in.write_text(drop_in_text, encoding='ascii')
                if not stopped:
                    rfcomm_hup(label, rfcomm_connection(bt_device))
                    visibility('hidden')
                    wait('Direct base profile released', lambda: not profiles())
                relay.close()
                relays.remove(relay)
                if case == 'kill':
                    rfcomm_hup(label, rfcomm_connection(bt_device))
                    assert socket.if_nametoindex('aqsd0')
                    startup_offset = len(records(nm_log))
                    daemon = start([binary], 'daemon-after-direct-kill')
                    wait('Direct daemon ready after kill', direct_daemon_ready, watched=daemon)
                    wait('startup reconciles the killed Direct session',
                         lambda: unit_result('del', 'done', startup_offset), watched=daemon)
                    assert socket.if_nametoindex('bwu-direct0')
                    assert nm_idle(), 'Both killed Direct profiles must be gone after reconciliation'
                    visibility('hidden')
                    wait('Direct base profile released after restart', lambda: not profiles())

            daemon = start([binary], 'daemon-direct-send',
                dict(env, ANDROMEDA_CONNECT_QS_DISCOVERY_SECONDS='60'))
            wait('Direct send daemon ready', direct_daemon_ready, watched=daemon)
            visibility('hidden')
            wait('Direct send starts without a receive profile', lambda: not profiles())
            nm_call('SetMode', '(s)', ('direct-send',))
            bulk_source = fixture / 'direct-bulk.bin'
            bulk_size = 1024 ** 3
            with bulk_source.open('wb') as output:
                output.write(b'first')
                output.seek(bulk_size - 4)
                output.write(b'last')
            for plaintext in (False, True):
                signals.clear()
                properties_start = len(properties)
                nm_start = len(records(nm_log))
                log_offset = daemon.log_path.stat().st_size
                mode = 'off' if plaintext else 'on'
                label = f'direct-send-encryption-{mode}'
                out = fixture / label
                source = bulk_source if plaintext else bwu_source
                process = start(phone_net + [peer_path, 'receive', '--upgrade',
                    'direct-password-plaintext' if plaintext else 'direct-password',
                    '--bind', '10.99.1.2', '--upgrade-ip', '10.99.2.2', '--out', str(out),
                    '--expect-direct', 'password', '--expected-ap-frequency', '5220',
                    *(['--measure-direct'] if plaintext else [])], label)

                def send_peer_lines():
                    return process.log_path.read_text(encoding='utf-8').splitlines()

                port = int(wait('Direct receiver listener', lambda: next((line.split()[1]
                    for line in send_peer_lines() if line.startswith('PORT ')), None), watched=process))
                bt_device = f'bwu_direct_send_{mode}'
                receiver_name = f'Direct receiver {mode}'
                call(QS, 'StartDiscovery')
                wait('send scan before Direct advert', discovering)
                ble_receiver(bt_device, 'DirP' if plaintext else 'DirE', receiver_name, listen=True)
                target = wait('Direct receiver found', lambda: next((item for item in nearby_objects().values()
                    if item['Name'] == receiver_name), None), watched=daemon)
                before_register = len(scan_calls('RegisterProfile'))
                ident = call(QS, 'SendFiles', '(sas)', (target['Id'], [str(source)]))[0]
                transfer_path = ROOT + '/transfer/' + ident
                assert prop('Medium', transfer_iface, transfer_path) == 'bluetooth'
                remote = wait('Direct send RFCOMM fd', dial_listeners[bt_device].accept)
                relay = OutgoingRelay(remote, port, address='10.99.1.2',
                    bytes_per_second=None if plaintext else 32 * 1024)
                relays.append(relay)

                result = wait(label, lambda: terminal(ident), seconds=35)
                assert result[1][1] == 'done', (result, send_peer_lines()[-30:],
                    daemon.log_path.read_bytes()[log_offset:].decode(errors='replace')[-4000:])
                assert process.wait(timeout=8) == 0, send_peer_lines()
                lines = send_peer_lines()
                assert 'BWU SWITCHED' in lines and 'RESULT Finished' in lines, lines
                assert ('DIRECT_CHANNELS supports_5_ghz=true ap_frequency=5220 available_channels=[5220] '
                        'wifi_direct_cli_usable_channels=[5220]') in lines, lines
                assert filecmp.cmp(source, out / source.name, shallow=False), label
                if plaintext:
                    _, count, chunk, rate = next(line.split() for line in lines
                                                 if line.startswith('DIRECT_THROUGHPUT '))
                    assert bulk_size * 9 // 10 <= int(count) <= bulk_size and int(chunk) == 512 * 1024, lines
                    print(f'Connect Direct throughput: {rate} MB/s ({count} bytes on Direct)', flush=True)
                    assert float(rate) >= 100, f'Direct throughput below 100 MB/s: {rate}'
                changes = [values['Medium'] for iface, values, _ in properties[properties_start:]
                           if iface == transfer_iface and 'Medium' in values]
                assert changes == ['wifi-direct'], (label, changes)
                log = daemon.log_path.read_bytes()[log_offset:].decode()
                assert f'quick share: upgrade result WIFI_DIRECT ok (encryption {mode})' in log, log
                assert 'wifi-direct: channel shared' in log, log
                wait('Direct send RFCOMM closed', lambda: prop('BluetoothLinks') == 0)
                wait('Direct send profiles removed', nm_idle, seconds=5)
                wait('Direct send station removed', lambda: unit_result('del', 'done', nm_start))
                wait('Direct send transfer removed', lambda: transfer_path not in call(MANAGER, 'GetManagedObjects')[0])
                assert any(item == target for item in nearby_objects().values())
                relay.close()
                relays.remove(relay)
                call(QS, 'StopDiscovery')
                bluez_call('RemoveDevice', '(s)', (bt_device,))
                assert not profiles() and len(scan_calls('RegisterProfile')) == before_register
            assert stop(daemon) == 0
            print('Connect BWU 3C Rev 9: PASS (5 GHz Direct send, encrypted and plaintext, 1 GiB)', flush=True)

            for log_path in [*fixture.glob('*.log'), nm_log]:
                content = log_path.read_text(encoding='utf-8', errors='replace')
                assert not any(secret in content for secret in (
                    'BWU-PRIVATE-SSID', 'BWU-PRIVATE-PASSWORD', 'BWU-PRIVATE-GATEWAY',
                    '10.99.2.1', '10.99.2.2', '10.99.2.3')), log_path
            stop(fake_nm)
            stop(fake_units)
            env.pop('ANDROMEDA_CONNECT_TEST_WIFI_DIRECT_HELPER')
            env.pop('ANDROMEDA_CONNECT_TEST_SYS_CLASS_NET')
            env.pop('ANDROMEDA_CONNECT_TEST_NM_DEVICE_STATUS')
            daemon = start([binary], 'daemon-after-direct')
            wait('daemon ready after Direct shutdown', direct_daemon_ready, watched=daemon)
            visibility('hidden')
            wait('Direct base profile released after shutdown', lambda: not profiles())
            run_ip('link', 'del', 'bwu-direct0')
            print(f'Connect BWU 3C Rev 7: PASS ({len(direct_cases)} Direct cases, early VRF attachment, old helper, '
                  'encrypted channel hints, isolation, cleanup and Bluetooth fallback)', flush=True)
            capability = subprocess.run([peer_path, '--hotspot-version'], env=env,
                capture_output=True, text=True, timeout=5)
            assert capability.stdout.strip() == 'BWU 3C-4 Rev 1', 'Run tools/quickshare-peer.sh build for 3C-4 Rev 1'
            # The test phone "joins" by dialing the AP's advertised address on a
            # separate veth. Only fake NM assigns the AP address on activation.
            for command in (
                ['ip', 'link', 'add', 'hotspot0', 'type', 'veth', 'peer', 'name', 'hotspot1'],
                ['ip', 'link', 'set', 'hotspot1', 'netns', str(namespace.pid)],
                ['ip', 'link', 'set', 'hotspot0', 'up'],
                phone_net + ['ip', 'addr', 'add', '10.99.4.2/24', 'dev', 'hotspot1'],
                phone_net + ['ip', 'link', 'set', 'hotspot1', 'up'],
            ):
                subprocess.run(command, check=True, timeout=5)
            hotspot_source = fixture / 'hotspot.bin'
            hotspot_source.write_bytes(bytes(range(256)) * (36 * 1024))
            nm_log = fixture / 'networkmanager-hotspot.jsonl'
            secrets_file = fixture / 'hotspot-credentials'
            fake_nm = start(['python3', str(tools / 'fake-networkmanager.py'), '--log', str(nm_log),
                             '--hotspot', '--station', '--interface', 'hotspot0', '--address', '10.99.4.1',
                             '--lan-interface', 'bwu0', '--hotspot-credentials-file', str(secrets_file)],
                            'fake-networkmanager-hotspot')
            wait('hotspot NetworkManager fixture ready', nm_idle)
            direct_switch = 'ANDROMEDA_CONNECT_WIFI_DIRECT'
            assert env[hotspot_switch] == '0' and direct_switch not in env
            hotspot_cases = (
                ('off', 'success', 'never', None, None),
                ('success', 'success', 'success', 'ok', 'ok'),
                ('firewall-zone', 'firewall-zone', 'success', 'ok', 'ok'),
                ('firewall-missing-zone', 'firewall-missing-zone', 'never', 'no firewall zone', None),
                ('firewall-stopped', 'firewall-stopped', 'never', 'no firewall zone', None),
                ('firewall-outdated-zone', 'firewall-outdated-zone', 'never', 'no firewall zone', None),
                ('firewall-outdated-zone-again', 'firewall-outdated-zone', 'never', 'no firewall zone', None),
                ('connected', 'wifi-connected', 'never', 'no idle wifi', None),
                ('denied', 'share-denied', 'never', 'not authorized', None),
                ('activation-failed', 'activation-failed', 'never', 'activation failed', None),
                ('refused', 'success', 'refused', 'no client', 'refused'),
                ('lan-fallback', 'hotspot-lan', 'lan-fallback', 'ok', 'ok'),
                ('wifi-picked', 'success', 'wifi-picked', 'no client', 'refused'),
                ('wifi-picked-after-ack', 'success', 'wifi-picked-after-ack', None, None),
                ('wifi-picked-switched', 'success', 'wifi-picked-switched', 'ok', 'ok'),
                ('firewall-stops-active', 'firewall-stops-active', 'wifi-picked-switched', 'ok', 'ok'),
                ('cancel', 'success', 'cancel', None, None),
                ('kill', 'success', 'kill', None, None),
                ('shutdown', 'success', 'cancel', None, None),
                ('no-client', 'success', 'timeout', 'no client', 'timeout'),
            )
            for case, mode, peer_case, stage, upgrade_result in hotspot_cases:
                if case == 'success':
                    assert stop(daemon) == 0
                    hotspot_direct_log = fixture / 'hotspot-direct-probe.jsonl'
                    hotspot_units = start(['python3', str(tools / 'fake-wifi-direct-units.py'),
                                           str(hotspot_direct_log), '--probe-only'], 'fake-hotspot-direct-units')
                    wait('hotspot Direct grant fixture ready',
                         lambda: 'READY' in hotspot_units.log_path.read_text(encoding='utf-8').splitlines(),
                         watched=hotspot_units)
                    env.pop(hotspot_switch)
                    daemon = start([binary], 'daemon-hotspot')
                    wait('default-enabled hotspot daemon', lambda: prop('Visibility') == 'hidden')
                if daemon is None:
                    daemon = start([binary], f'daemon-hotspot-{case}')
                    wait('hotspot daemon restarted', lambda: prop('Visibility'))
                    visibility('hidden')
                    wait('hotspot Bluetooth profile cleared after restart', lambda: not profiles())
                if case != 'off':
                    # Startup probes the delete unit independently of transfer upgrades.
                    hotspot_probe_start = len(records(hotspot_direct_log))
                nm_call('SetMode', '(s)', (mode,))
                nm_start = len(records(nm_log))
                properties_start = len(properties)
                daemon_log = daemon.log_path
                log_offset = daemon_log.stat().st_size
                signals.clear()
                before = len(additions())
                label = f'3c4-{case}'
                visibility('everyone-temporary')
                wait('hotspot profile publication', lambda: len(additions()) > before and profiles())
                suffix = 'bwu_hotspot_' + case.replace('-', '_')
                relay = RfcommRelay(inject(system_bus, suffix), address='10.99.1.1')
                relays.append(relay)
                # The fixture has a connected Wi-Fi device and a Direct grant.
                # The phone advertises both media and must see the hotspot first.
                extra = ['--also-direct'] if case == 'success' else []
                process = start(phone_net + [peer_path, 'send', '--upgrade', 'hotspot-client-' + peer_case,
                    '--addr', f'10.99.1.1:{relay.port}', '--file', str(hotspot_source), *extra], label)

                def hotspot_lines():
                    return process.log_path.read_text(encoding='utf-8').splitlines()

                incoming = wait('hotspot consent', lambda: next((s for s in signals
                    if s[0] == 'IncomingTransfer'), None))
                ident, info = incoming[1]
                path = ROOT + '/transfer/' + ident
                assert prop('Medium', transfer_iface, path) == 'bluetooth'
                wait('hotspot pre-consent check', lambda: 'BWU CONSENT_READY' in hotspot_lines())
                assert not records(nm_log)[nm_start:], 'Hotspot probed NM before consent'
                call(QS, 'AnswerTransfer', '(sb)', (ident, True))
                ends_daemon = case in ('kill', 'shutdown')
                drops_switched_link = case in ('wifi-picked-switched', 'firewall-stops-active')
                if ends_daemon or drops_switched_link or case in ('cancel', 'wifi-picked', 'wifi-picked-after-ack'):
                    marker = 'BWU ACKED' if case == 'wifi-picked-after-ack' else 'BWU CANCEL_READY'
                    wait('hotspot has an active profile and the peer is ready', lambda:
                         marker in hotspot_lines() and nm_call('GetState') == (False, True, 2)
                         and (not drops_switched_link or 'quick share: upgrade result WIFI_HOTSPOT ok'
                              in daemon_log.read_bytes()[log_offset:].decode()))
                    changed_at = time.monotonic()
                    if case == 'cancel':
                        call(QS, 'CancelTransfer', '(s)', (ident,))
                    elif case == 'kill':
                        daemon.kill()
                        assert daemon.wait(timeout=5) == -signal.SIGKILL
                        daemon = None
                    elif case == 'shutdown':
                        assert stop(daemon) == 0
                        daemon = None
                    elif case == 'firewall-stops-active':
                        nm_call('StopFirewall')
                    else:
                        nm_call('PickWifi')
                if not ends_daemon:
                    timeout = 5 if case in ('wifi-picked-after-ack', 'firewall-stops-active') else 38
                    result = wait(label, lambda: terminal(ident), seconds=timeout)
                    expected = {'cancel': 'canceled', 'wifi-picked-after-ack': 'failed',
                                'wifi-picked-switched': 'failed',
                                'firewall-stops-active': 'failed'}.get(case, 'done')
                    assert result[1][1] == expected, result
                    if case == 'cancel':
                        assert time.monotonic() - changed_at < 2, result
                    if case == 'wifi-picked-after-ack':
                        assert result[1][2]['error'] == 'transfer-failed', result
                    if expected == 'done':
                        assert Path(result[1][2]['paths'][0]).read_bytes() == hotspot_source.read_bytes(), label
                    wait('hotspot transfer removed', lambda: path not in call(MANAGER, 'GetManagedObjects')[0])
                process.wait(timeout=5)
                lines = hotspot_lines()
                assert process.returncode == 0 and f'PIN {info["pin"]}' in lines, (label, lines)
                switched = drops_switched_link or case in ('success', 'firewall-zone', 'lan-fallback')
                assert ('BWU SWITCHED' in lines) == switched, lines
                if case == 'cancel' or ends_daemon:
                    assert 'BWU CANCELED' in lines, lines
                elif not drops_switched_link and case != 'wifi-picked-after-ack':
                    assert 'RESULT Finished' in lines, lines
                if case == 'no-client':
                    assert 'BWU TIMED_OUT' in lines, lines
                changes = [values['Medium'] for iface, values, _ in properties[properties_start:]
                           if iface == transfer_iface and 'Medium' in values]
                if case == 'wifi-picked-after-ack':
                    # The daemon can publish Medium when it sends its own LAST_WRITE.
                    assert changes in ([], ['wifi-hotspot']), (label, changes)
                else:
                    assert changes == (['wifi-hotspot'] if switched else []), (label, changes)
                wait('hotspot profile removed ' + case, nm_idle, seconds=4)
                entries = records(nm_log)[nm_start:]
                methods = [entry['method'] for entry in entries]
                no_zone_query = ('off', 'connected', 'denied', 'firewall-stopped')
                assert methods.count('getZoneSettings2') == int(case not in no_zone_query), methods
                if case in no_zone_query or mode in ('firewall-missing-zone', 'firewall-outdated-zone'):
                    assert 'AddAndActivateConnection2' not in methods, methods
                    if case == 'off':
                        assert not methods, methods
                    if case == 'denied':
                        assert 'GetPermissions' in methods, methods
                else:
                    assert methods.count('ProfileAdded') == methods.count('ProfileRemoved') == 1, methods
                    profile = next(entry['connection'] for entry in entries if entry['method'] == 'ProfileAdded')
                    assert profile == {'zone': 'andromeda-quickshare'}, profile
                    assert methods.index('getZoneSettings2') < methods.index('AddAndActivateConnection2'), methods
                    if case == 'kill':
                        assert methods.index('ClientGone') < methods.index('ProfileRemoved'), methods
                        assert 'DeactivateConnection' not in methods, methods
                    elif case == 'firewall-stops-active':
                        assert (methods.index('StopFirewall') < methods.index('DeactivateConnection')
                                < methods.index('ProfileRemoved')), methods
                    elif not case.startswith('wifi-picked'):
                        assert 'DeactivateConnection' in methods, methods
                log = daemon_log.read_bytes()[log_offset:].decode()
                assert 'quick share: upgrade requested WIFI_DIRECT' not in log, label
                assert log.count('Quick Share hotspot zone is outdated; reinstall it with firewall-cmd '
                                 '--permanent --delete-zone=andromeda-quickshare and the command in '
                                 'tools/install-connect.sh') == int(case == 'firewall-outdated-zone'), label
                for prefix, expected in (
                    ('quick share: hotspot: ', [stage] if stage else []),
                    ('quick share: upgrade proposed WIFI_HOTSPOT', [] if peer_case == 'never' else ['']),
                    ('quick share: upgrade result WIFI_HOTSPOT ', [upgrade_result] if upgrade_result else []),
                ):
                    assert [line.split(prefix, 1)[1] for line in log.splitlines() if prefix in line] == expected, label
                if case == 'lan-fallback':
                    assert log.count('quick share: upgrade proposed WIFI_LAN') == 1, label
                    assert 'quick share: upgrade result WIFI_LAN refused' in log, label
                # On SIGKILL the relay must close its RFCOMM end to give BlueZ HUP.
                if case != 'kill':
                    rfcomm_hup(label, rfcomm_connection(suffix))
                relay.close()
                relays.remove(relay)
                if case == 'kill':
                    rfcomm_hup(label, rfcomm_connection(suffix))
                if daemon is not None:
                    visibility('hidden')
                    wait('hotspot Bluetooth profile released', lambda: not profiles())
                if case != 'off':
                    # Leftover-unit cleanup from the previous case is not a Direct probe.
                    cleanup_methods = {'DeactivateConnection', 'Delete', 'ClientGone', 'ProfileRemoved', 'ControllerRemoved'}
                    # Read-only polkit queries and loading the cleanup unit start no Direct link either.
                    read_only = {'Polkit-EnumerateActions', 'Polkit-CheckAuthorization'}
                    probes = [entry for entry in records(hotspot_direct_log)[hotspot_probe_start:]
                              if entry['method'] not in cleanup_methods | read_only
                              and not entry['method'].endswith('-del')
                              and not (entry['method'] == 'LoadUnit' and entry.get('unit', '').endswith('-del.service'))]
                    assert not probes, ('Hotspot did not preempt the Direct probe', label, probes[:4])

            assert stop(daemon) == 0
            stop(hotspot_units)
            secrets = secrets_file.read_text(encoding='ascii').splitlines()
            assert len(secrets) == 2 * sum(peer_case != 'never' or case == 'activation-failed'
                                            for case, _, peer_case, _, _ in hotspot_cases)
            for log in [*fixture.rglob('*.log'), *fixture.rglob('*.jsonl')]:
                content = log.read_text(encoding='utf-8', errors='replace')
                assert not any(secret in content for secret in secrets), f'hotspot credential leaked to {log.name}'
            secrets_file.unlink()
            stop(fake_nm)
            env[hotspot_switch] = '0'
            env.pop('ANDROMEDA_CONNECT_TEST_NM_DROP_IN')
            env.pop('ANDROMEDA_CONNECT_TEST_NM_CONFIG')
            daemon = start([binary], 'daemon-after-hotspot')
            wait('daemon back to defaults', lambda: prop('Visibility') == 'hidden')
            subprocess.run(['ip', 'link', 'del', 'hotspot0'], check=True, timeout=5)
            print('Connect BWU 3C-4: PASS (hotspot default on, kill switch, priority, LAN fallback, bytes and Medium, idle Wi-Fi, permission, '
                  'firewall zone and owner loss, activation failure, 30 s timeout, refusal, Wi-Fi picked before and after ACK, '
                  'cancel, crash and shutdown cleanup, and privacy)', flush=True)
            subprocess.run(['ip', 'link', 'del', 'bwu0'], check=True, timeout=5)
            stop(namespace)
            print('Connect BWU 4A: PASS (60 cases: receive/send × LAN/RFCOMM; consent deferral, subnet filtering, byte identity, counters, late duplicates, Medium, local/third-party refusals, prompt cancellation during preparation/drain, bounded teardown, no credential logs)', flush=True)
        else:
            print('Connect BWU 4A: SKIP (build tools/quickshare-peer.sh build)', flush=True)
            print('Connect BWU 3C Rev 6: SKIP (no reference peer to script WIFI_DIRECT offers)', flush=True)
            print('Connect BWU 3C-4: SKIP (no reference peer to join the hotspot)', flush=True)

        powered = bluez_call('Get', '(ss)', (ADAPTER, 'Powered'), PROPS, HCI0)[0]
        bluez_call('SetPowered', '(b)', (False,))
        try:
            lan_computer_stages(peer_path, peer_modes)
        finally:
            bluez_call('SetPowered', '(b)', (powered,))

        # Four pending outgoing handshakes are independent of incoming limits;
        # the fifth is rejected, and feature-off cancels every one.
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as stalled:
            stalled.bind((LAN_ADDRESS, 0))
            stalled.listen(8)
            instance = browse_instance('Hold')
            add_browse(instance, 'Stalled receiver', stalled.getsockname()[1])
            add_browse(hidden_instance, txt=hidden_txt)
            before_register = len(send_calls('RegisterAdvertisement'))
            call(QS, 'StartDiscovery')
            target = next(iter(wait('stalled Nearby', nearby_objects).values()))
            wait('hidden instance before feature off', lambda: prop('HiddenNearby') == 1)
            identifiers = [call(QS, 'SendText', '(ssb)', (target['Id'], 'held', False))[0] for _ in range(4)]
            qs_error('SendText', '(ssb)', (target['Id'], 'fifth', False), 'LimitsExceeded')
            qs_error('AnswerTransfer', '(sb)', (identifiers[0], True), 'InvalidArgs')
            before_unregister = len(send_calls('UnregisterAdvertisement'))
            wait('feature-off advertisement registered', lambda:
                len(send_calls('RegisterAdvertisement')) > before_register)
            features([])
            for ident in identifiers:
                result = wait('feature off cancels outgoing', lambda: terminal(ident))
                assert result[1][1] == 'canceled', result
            wait('feature off ends browsing', lambda:
                not prop('Discovering') and not nearby_objects() and prop('HiddenNearby') == 0)
            wait('feature off ends the send scan', lambda: not discovery_clients('le'))
            wait('feature off unregisters sender advertisement', lambda:
                len(send_calls('UnregisterAdvertisement')) > before_unregister)
            remove_browse(instance)
            remove_browse(hidden_instance)
        features(['quick-share'])
        setprop('BluetoothScan', GLib.Variant('b', True))
        before = len(additions())
        visibility('everyone')
        wait('publication after send tests', lambda: len(additions()) > before)
        port = additions()[-1]['args'][7]
        before = len([r for r in records() if r['method'] == 'Free'])
        features([])
        wait('feature off withdrawal', lambda: len([r for r in records() if r['method'] == 'Free']) > before)
        wait('feature off listener closed', lambda: closed(port))
        before = len(additions())
        features(['quick-share'])
        wait('publication after feature off', lambda: len(additions()) > before)
        port = additions()[-1]['args'][7]
        before = len([r for r in records() if r['method'] == 'Free'])
        visibility('hidden')
        wait('hidden withdrawal', lambda: len([r for r in records() if r['method'] == 'Free']) > before)
        wait('hidden listener closed', lambda: closed(port))
        assert any(r['method'] == 'Reset' for r in records())
        wait('Visibility property signals', lambda: any(p[0] == QS and 'Visibility' in p[1] for p in properties))
        wait('BluetoothScan property signals', lambda: any(p[0] == QS and 'BluetoothScan' in p[1] for p in properties))
        # Initial cache/Get stalls and an in-flight invalidated Powered read
        # must not keep toggle-off, feature-off, or SIGTERM from cleanup.
        stop(bluez)
        before_get = len(scan_calls('Get')) + len(scan_calls('GetAll'))
        bluez = start(['python3', str(tools / 'fake-bluez.py'), '--log', str(bluez_log),
            '--powered', '--hang-properties'], 'fake-bluez-hung-properties')
        wait('unanswered BlueZ property read',
            lambda: len(scan_calls('Get')) + len(scan_calls('GetAll')) > before_get)
        setprop('BluetoothScan', GLib.Variant('b', False))
        bluez_call('SetHangProperties', '(b)', (False,))
        before = len(scan_calls('StartDiscovery'))
        setprop('BluetoothScan', GLib.Variant('b', True))
        wait('toggle cancels initial unanswered property read',
            lambda: len(scan_calls('StartDiscovery')) > before and discovering(), seconds=3)
        for action in ('toggle', 'feature', 'shutdown'):
            bluez_call('SetHangProperties', '(b)', (True,))
            before_get = len(scan_calls('Get')) + len(scan_calls('GetAll'))
            before_stop = len(scan_calls('StopDiscovery'))
            bluez_call('InvalidatePowered')
            wait('unanswered invalidated Powered read',
                lambda: len(scan_calls('Get')) + len(scan_calls('GetAll')) > before_get)
            began = time.monotonic()
            if action == 'shutdown':
                # Cleanup itself is also bounded when its reply never arrives
                # within the scanner's deadline.
                bluez_call('SetDelay', '(su)', ('StopDiscovery', 10000))
                assert stop(daemon) == 0, 'SIGTERM required forced termination'
                assert time.monotonic() - began < 4, 'SIGTERM blocked on BlueZ'
                daemon = None
                assert len(scan_calls('StopDiscovery')) > before_stop
                break
            if action == 'toggle':
                setprop('BluetoothScan', GLib.Variant('b', False))
            else:
                features([])
            wait(action + ' cancels unanswered property read and stops discovery',
                lambda: len(scan_calls('StopDiscovery')) > before_stop, seconds=3)
            assert time.monotonic() - began < 4
            bluez_call('SetHangProperties', '(b)', (False,))
            before = len(scan_calls('StartDiscovery'))
            setprop('BluetoothScan', GLib.Variant('b', True))
            features(['quick-share'])
            wait(action + ' recovery', lambda: len(scan_calls('StartDiscovery')) > before and discovering())
        normal_writes = scan_calls('Set')[:legacy_begin] + scan_calls('Set')[legacy_end:]
        assert not any(r['args'][1] in ('Alias', 'Discoverable', 'DiscoverableTimeout')
                       for r in normal_writes if r['sender'] != system_bus.get_unique_name()), \
            'BLE receive must never write Classic advertising properties'
        ble_log_prefix = 'quick share: ble advert '
        ble_events = {line.partition(ble_log_prefix)[2].strip()
                      for log in fixture.glob('daemon*.log')
                      for line in log.read_text(encoding='utf-8').splitlines()
                      if ble_log_prefix in line}
        assert {'registered', 'released', 'failed (connectable)', 'failed (registration)'} <= ble_events
        assert {'unregistered (window closed)', 'unregistered (visibility)', 'unregistered (rename)',
                'unregistered (released)', 'unregistered (stopping)'} <= ble_events
        assert ble_events <= {'registered', 'released', 'failed (address)', 'failed (identity)',
                              'failed (bus)', 'failed (export)', 'failed (manager)',
                              'failed (connectable)', 'failed (registration)', 'unregistered (window closed)',
                              'unregistered (visibility)', 'unregistered (rename)', 'unregistered (released)',
                              'unregistered (failed)', 'unregistered (stopping)'}
        assert not scan_calls('Pair'), 'Quick Share must never pair'
        assert not any(r['args'][1] in ('Trusted', 'Powered') for r in scan_calls('Set')), 'Quick Share must not trust or power adapters'
        assert not scan_calls('GetAll'), 'BlueZ proxies must never initialize a property cache'
        pump()
        for member, (_, interfaces) in object_events:
            if member == 'InterfacesAdded' and NEARBY_IFACE in interfaces:
                assert_no_classic_address(interfaces[NEARBY_IFACE], 'Nearby InterfacesAdded')
        for interface, changed, _ in properties:
            if interface == NEARBY_IFACE:
                assert_no_classic_address(changed, 'Nearby PropertiesChanged')
        for log in fixture.glob('*daemon*.log'):
            assert_no_classic_address(log.read_text(encoding='utf-8'), log)
        print('Connect quickshare integration: PASS (send discovery/owner/cap/Nearby/HiddenNearby/advertisement, outgoing limits/cancellation, phone trust, Bluetooth scan, bounded cancellation, signal flood, sightings, re-announce, owner recovery, persistence, publication, framing, expiry, hidden; receive/send interop when built)', flush=True)
    finally:
        # Ignore a repeated termination signal while the bounded cleanup runs.
        for signum in (signal.SIGINT, signal.SIGTERM):
            signal.signal(signum, signal.SIG_IGN)
        try:
            for relay in relays:
                relay.close()
            for listener in dial_listeners.values():
                listener.close()
            if blocker is not None:
                blocker.close()
            bus.signal_unsubscribe(subscription)
            bus.signal_unsubscribe(prop_subscription)
            bus.signal_unsubscribe(object_subscription)
        finally:
            cleanup_errors = []
            for process in reversed(processes.copy()):
                if process is not system_daemon:
                    try:
                        stop(process)
                    except (OSError, subprocess.TimeoutExpired) as error:
                        cleanup_errors.append(error)
            for output in outputs:
                output.close()
            try:
                if system_bus is not None:
                    system_bus.close_sync(None)
            finally:
                try:
                    if system_daemon is not None:
                        stop(system_daemon)
                finally:
                    assert_no_bus_processes(session_addresses)
            if cleanup_errors:
                raise RuntimeError(f'fixture cleanup failed: {cleanup_errors}')


if __name__ == '__main__':
    if len(sys.argv) == 3 and sys.argv[1] == '--check-peer':
        check_peer(sys.argv[2])
    else:
        main()
