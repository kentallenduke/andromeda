#!/usr/bin/env python3
"""Private-bus feature assertions, launched only by connect-test.sh --features."""
import base64
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import time

import gi

gi.require_version('Gio', '2.0')
from gi.repository import Gio, GLib  # noqa: E402
from connect_test_shell import bus_call, own_shell, DBUS, PROPS, SHELL

SERVICE = 'org.gnome.Andromeda.Connect'
STARTUP = SERVICE + '.Startup'
ROOT = '/org/gnome/Andromeda/Connect'
IFACE = 'org.gnome.Andromeda.Connect1'
DEVICE_IFACE = IFACE + '.Device'
QS_IFACE = IFACE + '.QuickShare'
SYSTEMD = 'org.freedesktop.systemd1'
SYSTEMD_PATH = '/org/freedesktop/systemd1'
MANAGER = SYSTEMD + '.Manager'
APP = 'org.gnome.Andromeda.Phone'
APP_PATH = '/org/gnome/Andromeda/Phone'
REPLY = '12345678-1234-4123-8123-123456789abc'


def main():
    binary, folder = sys.argv[1:]
    fixture = Path(folder)
    fixture.mkdir(parents=True, exist_ok=True)
    tools = Path(__file__).resolve().parent
    bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
    own_shell(bus)
    processes = []
    files = []
    signals = []
    device = None
    dev_id = None

    def call(destination, path, interface, method, signature, args):
        return bus.call_sync(destination, path, interface, method,
            GLib.Variant(signature, args), None, Gio.DBusCallFlags.NO_AUTO_START, 12000 if method == 'MountFiles' else 2000, None).unpack()

    def root(method, signature='()', args=()):
        return call(SERVICE, ROOT, IFACE, method, signature, args)

    def prop(name, on_device=False):
        return call(SERVICE, device if on_device else ROOT, 'org.freedesktop.DBus.Properties',
            'Get', '(ss)', (DEVICE_IFACE if on_device else IFACE, name))[0]

    def features(enabled):
        call(SERVICE, ROOT, 'org.freedesktop.DBus.Properties', 'Set', '(ssv)',
            (IFACE, 'Features', GLib.Variant('as', ['phone'] if enabled else [])))

    def method(name, signature='()', args=()):
        return call(SERVICE, device, DEVICE_IFACE, name, signature, args)

    def action(name, parameter=None, device_id=None, outer='device'):
        target = GLib.Variant('(ssbv)', (device_id or dev_id, name, parameter is not None,
                                        parameter or GLib.Variant('s', '')))
        return call(APP, APP_PATH, 'org.freedesktop.Application', 'ActivateAction',
                    '(sava{sv})', (outer, [target], {}))

    def rejected(function, reason):
        try:
            function()
        except GLib.Error as error:
            assert Gio.DBusError.get_remote_error(error) == 'org.freedesktop.DBus.Error.' + reason, error
        else:
            raise AssertionError('action unexpectedly accepted')

    def invalid(function):
        rejected(function, 'InvalidArgs')

    def files_failed(message):
        try:
            method('MountFiles')
        except GLib.Error as error:
            assert Gio.DBusError.get_remote_error(error) == 'org.freedesktop.DBus.Error.Failed', error
            assert message in error.message, error
        else:
            raise AssertionError('MountFiles accepted invalid/unavailable phone')

    def wait(description, predicate, seconds=25):
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            context = GLib.MainContext.default()
            # Bounded drain so a signal flood cannot hide the deadline.
            for _ in range(128):
                if not context.pending():
                    break
                context.iteration(False)
            try:
                if predicate():
                    return
            except (GLib.Error, FileNotFoundError, ConnectionRefusedError, OSError):
                pass
            if any(p.poll() is not None for p in processes):
                raise AssertionError(f'process exited while waiting for {description}')
            time.sleep(0.05)
        raise AssertionError(f'timed out: {description}')

    def start(argv, name, env=None):
        output = open(fixture / (name + '.log'), 'w', encoding='utf-8')
        files.append(output)
        process = subprocess.Popen(argv, env=env, stdout=output, stderr=subprocess.STDOUT)
        processes.append(process)
        return process

    def log(name):
        try:
            lines = (fixture / name).read_text().splitlines()
        except FileNotFoundError:
            return []
        result = []
        for line in lines:
            try:
                result.append(json.loads(line))
            except ValueError:
                pass  # The writer may still be appending its last line.
        return result

    def received(kind, **fields):
        return any(p['type'] == 'kdeconnect.' + kind and all(p['body'].get(k) == v for k, v in fields.items())
                   for p in log('phone.jsonl'))

    def added(remote, predicate=lambda _: True):
        return any(p['method'] == 'AddNotification' and p['app'] == APP and
                   p['id'] == f'{dev_id}|{remote}' and predicate(p['notification']) for p in log('tray.jsonl'))

    def removed(remote):
        return any(p['method'] == 'RemoveNotification' and p['id'] == f'{dev_id}|{remote}' for p in log('tray.jsonl'))

    def send(command, **fields):
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
            client.settimeout(12)
            client.connect(str(runtime / 'andromeda-fake-android.sock'))
            client.sendall((json.dumps({'command': command, **fields}) + '\n').encode())
            with client.makefile('rb') as reader:
                response = json.loads(reader.readline(512 * 1024))
            assert 'error' not in response, response
            return response

    def owner(name):
        return call('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus',
                    'GetNameOwner', '(s)', (name,))[0]

    def capture(_bus, _sender, _path, _interface, name, parameters, _data):
        signals.append((name, parameters.unpack()))

    first_properties = []

    def check_first_owner(_bus, _sender, _path, _interface, _name, parameters, _data):
        _service, previous, current = parameters.unpack()
        if previous or not current or first_properties:
            return
        try:
            properties, = call(current, ROOT, PROPS, 'GetAll', '(s)', (QS_IFACE,))
        except GLib.Error as error:
            properties = error
        first_properties.append(properties)

    # Give the first owner notification time to reach us if Connect claims the
    # name before its systemd discovery and Quick Share export.
    def delay_unit_path(_bus, _sender, _path, _interface, method, _parameters, invocation):
        paths = GLib.Variant('as', [])
        value = GLib.Variant('(v)', (paths,)) if method == 'Get' else GLib.Variant('(a{sv})', ({'UnitPath': paths},))

        def reply():
            invocation.return_value(value)
            return GLib.SOURCE_REMOVE

        GLib.timeout_add(250, reply)

    runtime = fixture / 'phone-runtime'
    runtime.mkdir(mode=0o700, exist_ok=True)
    phone_home = fixture / 'phone-home'
    phone_home.mkdir(exist_ok=True)
    phone_env = dict(os.environ, HOME=str(phone_home), XDG_RUNTIME_DIR=str(runtime),
                     XDG_CONFIG_HOME=str(phone_home / '.config'), XDG_DATA_HOME=str(phone_home / '.local/share'))
    subscriptions = []
    received_dir = fixture / 'phone-downloads'
    try:
        start([sys.executable, str(tools / 'fake-gtk-notifications.py'), '--log', str(fixture / 'tray.jsonl')], 'tray')
        wait('fake GTK tray', lambda: owner('org.gtk.Notifications'))
        start([sys.executable, str(tools / 'fake-android.py'), 'run', '--log', str(fixture / 'phone.jsonl'),
               '--receive-dir', str(received_dir)], 'phone', phone_env)
        wait('fake phone control', lambda: send('status'))
        assert bus_call(bus, 'NameHasOwner', '(s)', (SERVICE,)) == (False,)
        assert bus_call(bus, 'RequestName', '(su)', (STARTUP, 4)) == (1,)
        contender = subprocess.run([binary], capture_output=True, text=True, timeout=5)
        assert contender.returncode == 1, contender.stderr
        assert bus_call(bus, 'NameHasOwner', '(s)', (SERVICE,)) == (False,)
        assert bus_call(bus, 'ReleaseName', '(s)', (STARTUP,)) == (1,)
        assert bus_call(bus, 'RequestName', '(su)', (SYSTEMD, 4)) == (1,)
        node = Gio.DBusNodeInfo.new_for_xml(f'<node><interface name="{MANAGER}">'
            '<property name="UnitPath" type="as" access="read"/></interface></node>')
        unit_path = bus.register_object(SYSTEMD_PATH, node.lookup_interface(MANAGER), delay_unit_path, None, None)
        first_owner = bus.signal_subscribe(DBUS, DBUS, 'NameOwnerChanged', '/org/freedesktop/DBus',
            SERVICE, Gio.DBusSignalFlags.NONE, check_first_owner, None)
        try:
            started = time.monotonic()
            start([binary], 'connect', dict(os.environ,
                ANDROMEDA_CONNECT_TEST_SHELL_EXE=os.readlink('/proc/self/exe')))
            wait('first Connect name owner', lambda: first_properties, seconds=10)
            properties, = first_properties
            assert isinstance(properties, dict) and 'BluetoothScan' in properties, properties
            print(f'Connect startup integration: PASS (Quick Share GetAll at first name owner, '
                  f'{time.monotonic() - started:.2f} s)')
        finally:
            bus.signal_unsubscribe(first_owner)
            bus.unregister_object(unit_path)
            bus_call(bus, 'ReleaseName', '(s)', (SYSTEMD,))
        assert prop('Version') == 1
        assert owner(STARTUP) == owner(SERVICE)
        # Migration conflict: keep the app name, verify DoNotQueue and recovery.
        reply = call('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus',
                     'RequestName', '(su)', (APP, 4))
        assert reply == (1,)
        features(True)
        wait('app name conflict', lambda: prop('Errors') == {'phone-app': 'name taken'})
        assert owner(APP) == bus.get_unique_name()
        call('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'ReleaseName', '(s)', (APP,))
        wait('app name retry', lambda: owner(APP) == owner(SERVICE) and prop('Errors') == {})
        root('Refresh')
        wait('phone link', lambda: send('status')['linked'])
        dev_id = send('status')['id']
        device = ROOT + '/device/' + dev_id
        wait('exported device', lambda: prop('Reachable', True))
        assert prop('Battery', True) == (False, False, -1)
        files_failed('not connected')
        rejected(lambda: method('SendFiles', '(as)', (['/etc/hostname'],)), 'Failed')
        invalid(lambda: action('ring'))  # unpaired actions are refused
        try:
            method('Ring')
        except GLib.Error as error:
            assert Gio.DBusError.get_remote_error(error) == 'org.freedesktop.DBus.Error.Failed'
        else:
            raise AssertionError('unpaired Ring accepted')
        subscriptions.append(bus.signal_subscribe(None, DEVICE_IFACE, None, device, None,
                                                   Gio.DBusSignalFlags.NONE, capture, None))
        subscriptions.append(bus.signal_subscribe(SERVICE, QS_IFACE, 'TransferChanged', ROOT, None,
                                                   Gio.DBusSignalFlags.NONE, capture, None))
        send('pair')
        wait('pair request signal', lambda: any(name == 'PairRequested' for name, _ in signals))
        key = prop('VerificationKey', True)
        wait('pair request alert', lambda: added('pair-request', lambda n: n['body'] == 'Verification key: ' + key))
        invalid(lambda: action('acceptPair', GLib.Variant('s', '00000000')))
        action('acceptPair', GLib.Variant('s', key))
        wait('paired phone', lambda: prop('Connected', True) and send('status')['paired'])
        wait('pair alert withdrawal', lambda: removed('pair-request'))
        wait('link requests', lambda: received('notification.request', request=True) and received('battery.request', request=True))
        assert prop('Features') == ['phone']
        source = fixture / 'linked-sample.bin'
        empty = fixture / 'linked-empty.txt'
        source.write_bytes(bytes(range(256)) * 1024 + b'\0\xff')
        empty.touch()
        empty_folder = fixture / 'linked-empty-folder'
        empty_folder.mkdir()
        for paths in ([], ['relative.txt'], [str(empty_folder)], [str(fixture / 'missing')]):
            invalid(lambda: method('SendFiles', '(as)', (paths,)))

        def updates(transfer_id):
            return [(state, info) for name, args in signals if name == 'TransferChanged'
                    for ident, state, info in [args] if ident == transfer_id]

        def expect_terminal(ident, expected):
            wait('linked transfer ' + expected, lambda: any(
                state in ('done', 'failed', 'canceled') for state, _ in updates(ident)), seconds=10)
            reports = updates(ident)
            assert reports[0][0] == 'connecting', reports
            assert reports[-1][0] == expected, reports
            assert sum(state in ('done', 'failed', 'canceled') for state, _ in reports) == 1
            assert all(info['linked'] is True and info['device-name'] == prop('Name', True)
                       and 'pin' not in info for _, info in reports), reports
            return [info for state, info in reports if state == 'transferring']

        transfer, = method('SendFiles', '(as)', ([str(source), str(empty)],))
        progress = expect_terminal(transfer, 'done')
        assert progress[0]['done'] == 0
        assert progress[-1]['done'] == progress[-1]['total'] == source.stat().st_size
        wait('phone saves both payloads', lambda: all((received_dir / path.name).exists()
                                                     for path in (source, empty)))
        for path in (source, empty):
            assert (received_dir / path.name).read_bytes() == path.read_bytes()
        requests = [p for p in log('phone.jsonl') if p['type'] == 'kdeconnect.share.request']
        assert [(p['body']['filename'], p['payloadSize']) for p in requests] == [
            (path.name, path.stat().st_size) for path in (source, empty)]
        assert all(p['body']['open'] is False and p['body']['lastModified'] > 0
                   and 1739 <= p['payloadTransferInfo']['port'] <= 1764 for p in requests)

        folder = fixture / 'linked-folder'
        nested = folder / 'nested'
        nested.mkdir(parents=True)
        folder_files = {folder / 'linked-top.txt': b'top level', nested / 'linked-nested.bin': b'\0\xffnested'}
        for path, data in folder_files.items():
            path.write_bytes(data)
        transfer, = method('PrepareFiles', '(as)', ([str(folder)],))
        call(SERVICE, ROOT, QS_IFACE, 'StartTransfer', '(s)', (transfer,))
        progress = expect_terminal(transfer, 'done')
        assert progress[-1]['done'] == progress[-1]['total'] == sum(map(len, folder_files.values()))
        wait('phone saves both folder payloads by basename', lambda: all(
            (received_dir / path.name).read_bytes() == data for path, data in folder_files.items()))

        send('share', accept=False)
        canceled = fixture / 'linked-cancel.bin'
        canceled.write_bytes(b'test')
        transfer, = method('SendFiles', '(as)', ([str(canceled)],))
        wait('linked payload listener', lambda: received('share.request', filename=canceled.name))
        call(SERVICE, ROOT, QS_IFACE, 'CancelTransfer', '(s)', (transfer,))
        assert expect_terminal(transfer, 'canceled') == []
        assert not (received_dir / canceled.name).exists()
        rejected(lambda: call(SERVICE, ROOT, QS_IFACE, 'CancelTransfer', '(s)', (transfer,)), 'UnknownObject')
        send('sftp', password='fixture secret', path='/storage/emulated/0/a #?%')
        uri, password = method('MountFiles')
        assert uri == 'sftp://kdeconnect@10.99.0.1:1739/storage/emulated/0/a%20%23%3F%25', uri
        assert password == 'fixture secret'
        send('sftp', password='shared', delay=0.4)
        before_requests = sum(p['type'] == 'kdeconnect.sftp.request' for p in log('phone.jsonl'))
        with ThreadPoolExecutor(max_workers=4) as pool:
            answers = list(pool.map(lambda _: method('MountFiles'), range(4)))
        assert all(answer == answers[0] and answer[1] == 'shared' for answer in answers)
        assert sum(p['type'] == 'kdeconnect.sftp.request' for p in log('phone.jsonl')) == before_requests + 1
        # The packet's ip is ignored: the URI always uses the authenticated link's peer
        # (a dual-stack Pixel reports its IPv4 while the link is IPv6).
        send('sftp', wrongIp=True, password='peer address')
        uri, password = method('MountFiles')
        assert uri.startswith('sftp://kdeconnect@10.99.0.1:1739/'), uri
        assert password == 'peer address'
        send('sftp', port=1738)
        files_failed('invalid answer')
        send('sftp', errorMessage='private phone text')
        files_failed('phone refused to share files')
        send('sftp', noAnswer=True)
        started = time.monotonic()
        files_failed('phone did not answer')
        assert 9.5 <= time.monotonic() - started <= 11.5
        send('sftp', delay=10.5)
        files_failed('phone did not answer')
        time.sleep(0.75)  # the unsolicited late answer must not poison the next request
        send('sftp', password='fresh')
        assert method('MountFiles')[1] == 'fresh'
        send('sftp')
        # A real PNG, plus bad and oversized payload fixtures.
        png = fixture / 'icon.png'
        png_bytes = base64.b64decode(
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=')
        png.write_bytes(png_bytes)
        expected_icon = ['bytes', {'length': len(png_bytes), 'sha256': sha256(png_bytes).hexdigest()}]
        bad = fixture / 'not-image'
        bad.write_bytes(b'not an image')
        oversized = fixture / 'oversized'
        oversized.write_bytes(b'\x89PNG\r\n\x1a\n' + b'x' * (512 * 1024))
        send('notification', id='icon', appName='Chat', title='Hello', text='World', icon=str(png), actions=['Read'])
        wait('PNG notification', lambda: added('icon', lambda n: n['category'] == 'x-andromeda-phone-app:Chat' and
             n['icon'] == expected_icon))
        action('activateNotification', GLib.Variant('(ss)', ('icon', 'Read')))
        wait('offered action', lambda: received('notification.action', key='icon', action='Read'))
        invalid(lambda: action('activateNotification', GLib.Variant('(ss)', ('icon', 'Not offered'))))
        send('notification', id='reply', appName='Chat', title='Reply', text='Question', requestReplyId=REPLY)
        wait('reply id shape', lambda: added('reply|' + REPLY))
        action('replyNotification', GLib.Variant('(ssa{ss})', (REPLY, 'answer', {})))
        wait('phone reply', lambda: received('notification.reply', requestReplyId=REPLY, message='answer'))
        action('closeNotification', GLib.Variant('s', 'reply'))
        wait('phone close request', lambda: received('notification.request', cancel='reply'))
        wait('local dismissal withdrawal', lambda: removed('reply|' + REPLY))
        send('cancel', id='icon')
        wait('phone cancellation', lambda: removed('icon'))
        send('battery', level=15, threshold=1)
        wait('battery property', lambda: prop('Battery', True) == (True, False, 15))
        wait('low battery alert', lambda: added('battery-low', lambda n: n['category'] == 'x-andromeda-phone-app:Battery' and n['body'] == '15% remaining'))
        send('battery', level=15, charging=True)
        wait('charging withdrawal', lambda: removed('battery-low') and prop('Battery', True) == (True, True, 15))
        method('Ring')
        wait('locate request', lambda: received('findmyphone.request'))
        send('call', event='ringing', contactName='Test Contact', phoneNumber='123')
        wait('ringing signal and alert', lambda: ('CallState', ('ringing', 'Test Contact')) in signals and
             added('call', lambda n: n['priority'] == 'urgent' and n['body'] == 'Incoming call' and n['buttons'][0]['label'] == 'Mute'))
        action('muteCall')
        wait('mute request', lambda: received('telephony.request_mute'))
        send('call', event='talking', contactName='Test Contact')
        wait('talking replacement', lambda: ('CallState', ('talking', 'Test Contact')) in signals and
             added('call', lambda n: n['priority'] == 'normal' and n['body'] == 'Ongoing call' and n['buttons'] == []))
        send('call', event='cancel')
        wait('call withdrawn and idle', lambda: removed('call') and ('CallState', ('idle', '')) in signals)
        for remote, icon in [('oversized', oversized), ('bad-image', bad)]:
            send('notification', id=remote, appName='Chat', title='Fallback', icon=str(icon))
            wait(remote + ' fallback', lambda: added(remote, lambda n: n['icon'] == ['themed', ['phone-symbolic']]))
        # Observe a full payload timeout window: immediate themed posting alone
        # would not detect a later replacement with unchecked bytes.
        deadline = time.monotonic() + 10.5
        while time.monotonic() < deadline:
            for p in log('tray.jsonl'):
                if p['method'] == 'AddNotification' and p['id'] in (f'{dev_id}|oversized', f'{dev_id}|bad-image'):
                    assert p['notification']['icon'][0] == 'themed', p
            assert all(p.poll() is None for p in processes)
            time.sleep(0.05)
        invalid(lambda: action('unknown'))
        invalid(lambda: action('ring', device_id='f' * 32))
        invalid(lambda: action('replyNotification', GLib.Variant('s', 'wrong')))
        invalid(lambda: action('ring', outer='unknown'))
        # Force a real link drop: Battery resets and call state returns idle.
        send('call', event='ringing', contactName='Disconnect Contact')
        wait('second call', lambda: ('CallState', ('ringing', 'Disconnect Contact')) in signals)
        send('disconnect')
        wait('link cleanup', lambda: not prop('Reachable', True) and prop('Battery', True) == (False, False, -1))
        send('announce')
        root('Refresh')
        wait('paired reconnect', lambda: prop('Connected', True))
        send('notification', id='shutdown', appName='Chat', title='Shutdown')
        wait('shutdown notification', lambda: added('shutdown'))
        transfer, = method('SendFiles', '(as)', ([str(source)],))
        wait('linked payload pending at phone off', lambda: sum(
            p['type'] == 'kdeconnect.share.request' and p['body'].get('filename') == source.name
            for p in log('phone.jsonl')) == 2)
        features(False)
        assert expect_terminal(transfer, 'canceled') == []
        wait('phone off cleanup', lambda: not prop('Reachable', True) and removed('shutdown'))
        wait('app name released', lambda: not call('org.freedesktop.DBus', '/org/freedesktop/DBus',
             'org.freedesktop.DBus', 'NameHasOwner', '(s)', (APP,))[0])
        for p in log('tray.jsonl'):
            if p['method'] == 'AddNotification' and p['id'].split('|', 1)[1] in ('oversized', 'bad-image'):
                assert p['notification']['icon'][0] == 'themed'
        live = set()
        for p in log('tray.jsonl'):
            if p['method'] == 'AddNotification':
                live.add(p['id'])
            else:
                live.discard(p['id'])
        assert not live, live
        files_failed('not connected')
        rejected(lambda: method('SendFiles', '(as)', ([str(source)],)), 'Failed')
        assert prop('Errors') == {}
        released, = bus_call(bus, 'ReleaseName', '(s)', (SHELL,))
        assert released == 1
        rejected(lambda: features(False), 'AccessDenied')
        replacement = Gio.DBusConnection.new_for_address_sync(os.environ['DBUS_SESSION_BUS_ADDRESS'],
            Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION, None, None)
        try:
            own_shell(replacement)
            rejected(lambda: features(False), 'AccessDenied')
            replacement.call_sync(SERVICE, ROOT, 'org.freedesktop.DBus.Properties', 'Set',
                GLib.Variant('(ssv)', (IFACE, 'Features', GLib.Variant('as', []))),
                None, Gio.DBusCallFlags.NO_AUTO_START, 2000, None)
        finally:
            replacement.close_sync(None)
        print('Connect features integration: PASS (name conflict/retry, pairing alert, requests, linked file and folder send/cancel, PNG, reply, dismiss, actions, battery, locate, calls, MountFiles validation/timeouts, payload rejection, InvalidArgs, disconnect, phone off)')
    finally:
        for subscription in subscriptions:
            bus.signal_unsubscribe(subscription)
        for process in reversed(processes):
            process.terminate()
        for process in reversed(processes):
            try:
                process.wait(timeout=8)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait(timeout=2)
        for file in files:
            file.close()
        if sys.exc_info()[0]:
            for name in ('connect.log', 'phone.log', 'tray.log'):
                path = fixture / name
                if path.exists():
                    print(f'{name}:\n{path.read_text()}', file=sys.stderr)


if __name__ == '__main__':
    main()
