#!/usr/bin/env python3
"""LocalSend transfer assertions. connect-test.sh provides private buses and networking."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack, closing
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, HTTPServer
import base64
import json
import os
from pathlib import Path
import runpy
import select
import socket
import ssl
import subprocess
import sys
import re
import time

import gi

gi.require_version('Gio', '2.0')
from gi.repository import Gio, GLib
from connect_test_cleanup import start_session_bus, stop_group
from connect_test_shell import own_shell

TOOLS = Path(__file__).resolve().parent
QS_TEST = runpy.run_path(str(TOOLS / 'connect-quickshare-test.py'))
LS_PEER = runpy.run_path(str(TOOLS / 'localsend-peer.py'))
SERVICE, ROOT, IFACE, QS, PROPS, MANAGER, NEARBY = (
    QS_TEST[name] for name in ('SERVICE', 'ROOT', 'IFACE', 'QS', 'PROPS', 'MANAGER', 'NEARBY_IFACE'))
HOST, ALICE, BOB, CAROL, MULTICAST = ('10.99.0.' + str(n) for n in (1, 2, 3, 4, 250))


def main():
    binary, folder, quickshare_peer = sys.argv[1:]
    fixture = Path(folder)
    has_qs_sender = 'send' in QS_TEST['reference_modes'](quickshare_peer)
    bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
    own_shell(bus)
    flags = Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION
    signals = []
    subscription = bus.signal_subscribe(SERVICE, QS, None, ROOT, None, Gio.DBusSignalFlags.NONE,
        lambda _c, _s, _p, _i, member, params: signals.append((member, params.unpack())))

    def pump():
        context = GLib.MainContext.default()
        for _ in range(128):
            if not context.pending():
                break
            context.iteration(False)

    def wait(description, predicate, seconds=15):
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            pump()
            if daemon.poll() is not None:
                raise AssertionError('connectd exited\n' + (fixture / 'daemon.log').read_text())
            try:
                value = predicate()
                if value:
                    return value
            except (GLib.Error, OSError):
                pass
            time.sleep(0.01)
        raise AssertionError('timed out: ' + description)

    def call(interface, method, signature='()', args=(), path=ROOT, connection=bus,
             destination=SERVICE):
        return connection.call_sync(destination, path, interface, method, GLib.Variant(signature, args),
            None, Gio.DBusCallFlags.NO_AUTO_START, 3000, None).unpack()

    def prop(name, interface=QS, path=ROOT):
        return call(PROPS, 'Get', '(ss)', (interface, name), path)[0]

    def setprop(name, value, interface=QS):
        call(PROPS, 'Set', '(ssv)', (interface, name, value))

    def visibility(value):
        setprop('Visibility', GLib.Variant('s', value))

    def objects():
        return call(MANAGER, 'GetManagedObjects')[0]

    def nearby(name):
        return next((values[NEARBY] for values in objects().values()
            if NEARBY in values and values[NEARBY]['Name'] == name), None)

    def result(ident, state):
        return QS_TEST['wait_for_transfer'](wait, signals, ident, state)

    def offer():
        ident, details = QS_TEST['wait_for_offer'](wait, signals)
        assert details['protocol'] == 'localsend' and not details.get('trusted'), details
        assert prop('Medium', IFACE + '.Transfer', ROOT + '/transfer/' + ident) == 'localsend'
        return ident, details

    def answer(ident, accepted):
        call(QS, 'AnswerTransfer', '(sb)', (ident, accepted))

    def denied(connection, method, signature, args):
        try:
            call(QS, method, signature, args, connection=connection)
        except GLib.Error as error:
            assert Gio.DBusError.get_remote_error(error) == 'org.freedesktop.DBus.Error.AccessDenied', error
        else:
            raise AssertionError('non-Shell caller succeeded: ' + method)

    with ExitStack() as cleanup:
        cleanup.callback(bus.signal_unsubscribe, subscription)
        system, system_address = start_session_bus(fixture, 'localsend-system')
        cleanup.callback(stop_group, system)
        system_bus = Gio.DBusConnection.new_for_address_sync(system_address, flags, None, None)
        cleanup.callback(system_bus.close_sync, None)
        outsider = Gio.DBusConnection.new_for_address_sync(os.environ['DBUS_SESSION_BUS_ADDRESS'], flags, None, None)
        cleanup.callback(outsider.close_sync, None)
        listener = cleanup.enter_context(socket.socket(socket.AF_INET, socket.SOCK_DGRAM))
        listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        listener.bind((MULTICAST, 0))
        listener.setblocking(False)
        udp_port = listener.getsockname()[1]
        with socket.socket() as reserved:
            reserved.bind((HOST, 0))
            port = reserved.getsockname()[1]
        target = (HOST, port)
        discovery_seconds = 40
        env = dict(os.environ, DBUS_SYSTEM_BUS_ADDRESS=system_address,
                   ANDROMEDA_CONNECT_TEST_SHELL_EXE=os.readlink('/proc/self/exe'),
                   ANDROMEDA_CONNECT_QS_CONSENT_SECONDS='8',
                   ANDROMEDA_CONNECT_QS_DISCOVERY_SECONDS=str(discovery_seconds),
                   ANDROMEDA_CONNECT_LS_PORT=str(port),
                   ANDROMEDA_CONNECT_LS_MULTICAST=f'{MULTICAST}:{udp_port}')
        avahi_log = fixture / 'avahi.jsonl'

        def start(argv, name):
            output = cleanup.enter_context((fixture / (name + '.log')).open('w', encoding='utf-8'))
            process = subprocess.Popen(argv, env=env, stdout=output, stderr=subprocess.STDOUT, start_new_session=True)
            cleanup.callback(stop_group, process)
            return process

        start([sys.executable, str(TOOLS / 'fake-avahi.py'), '--log', str(avahi_log)], 'fake-avahi')
        daemon = start([binary], 'daemon')
        workers = cleanup.enter_context(ThreadPoolExecutor(max_workers=4))
        wait('Quick Share available', lambda: prop('Visibility') == 'hidden')
        setprop('Features', GLib.Variant('as', ['quick-share']), IFACE)
        downloads = Path(prop('DownloadDir'))

        def listening():
            with socket.socket() as raw:
                raw.settimeout(0.2)
                return raw.connect_ex(target) == 0

        assert not listening(), 'hidden receiver opened a listener'
        cert, key = LS_PEER['identity'](fixture / 'peer')
        info = LS_PEER['device'](cert, 12345, 'LocalSend fixture')

        def own_announcement():
            data, source = listener.recvfrom(4097)
            packet = json.loads(data)
            assert source[1] == udp_port and packet['announce'] is True and packet['port'] == port, packet
            return packet

        def multicast_reply():
            packet = json.loads(listener.recvfrom(4097)[0])
            return packet if packet['announce'] is False else None

        visibility('everyone')
        own = wait('initial visibility announcement', own_announcement)
        pin = own['fingerprint']
        peers = {ip: LS_PEER['Peer'](target, cert, key, ip, pin) for ip in (ALICE, BOB, CAROL)}
        alice = peers[ALICE]

        registered = []

        class RegisterHandler(BaseHTTPRequestHandler):
            def do_POST(self):
                payload = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                registered.append((self.path, payload))
                self.send_response(200)
                self.end_headers()

            def log_message(self, *_args):
                pass

        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(cert, key)
        with HTTPServer((BOB, 0), RegisterHandler) as peer_listener:
            peer_listener.socket = context.wrap_socket(peer_listener.socket, server_side=True)
            peer_listener.timeout = 7
            callback = dict(info, port=peer_listener.server_port)
            LS_PEER['announce']((HOST, udp_port), BOB, callback, request_reply=True)
            assert wait('multicast reply before discovery', multicast_reply)['fingerprint'] == pin
            assert not select.select([peer_listener], [], [], 0.5)[0], 'announcement opened TCP before StartDiscovery'

            register = workers.submit(peer_listener.handle_request)
            call(QS, 'StartDiscovery')
            wait('announcement when discovery starts', own_announcement)
            register.result(timeout=8)
            assert registered == [(LS_PEER['API'] + 'register',
                                  dict((k, v) for k, v in own.items() if k != 'announce'))]
            LS_PEER['announce']((HOST, udp_port), BOB, callback, request_reply=True)
            assert wait('multicast reply during discovery', multicast_reply)['fingerprint'] == pin
            assert not select.select([peer_listener], [], [], 0.5)[0], 'announcement during discovery opened TCP'
            call(QS, 'StopDiscovery')
        visibility('hidden')
        wait('listener stopped before the occupied-port test', lambda: not listening())
        with socket.socket() as occupied:
            occupied.bind(target)
            occupied.listen(1)
            call(QS, 'StartDiscovery')
            wait('occupied LocalSend port reported',
                 lambda: prop('Errors', IFACE).get('localsend') == 'port-busy')
            call(QS, 'StopDiscovery')
        call(QS, 'StartDiscovery')
        own = wait('announcement after the port is released', own_announcement)
        wait('LocalSend port recovered', lambda: 'localsend' not in prop('Errors', IFACE))
        assert alice.request('GET', 'info')[0] == 403
        assert alice.request('POST', 'prepare-upload', '{}')[0] == 403
        claimed = dict(info, fingerprint='F' * 64)
        assert alice.request('POST', 'register', json.dumps(claimed))[0] == 200
        device = wait('LocalSend registration target', lambda: nearby(info['alias']))
        assert device['Protocol'] == 'localsend' and device['Type'] == 'desktop', device
        assert re.fullmatch(r'ls-[0-9a-f]{32}', device['Id']) and device.get('EndpointKey'), device
        denied(outsider, 'SendText', '(ssb)', (device['Id'], 'unapproved', False))

        udp = dict(info, alias='LocalSend UDP', fingerprint='A' * 64, deviceType='mobile', deviceModel='iPad')
        start([sys.executable, str(TOOLS / 'localsend-peer.py'), 'announce', '--addr',
               f'{HOST}:{udp_port}', '--source', BOB, '--alias', 'LocalSend announce tool', '--identity',
               str(fixture / 'udp-peer')], 'announce')
        wait('UDP target from peer tool', lambda: nearby('LocalSend announce tool'))
        LS_PEER['announce']((HOST, udp_port), BOB, udp)
        wait('UDP tablet target', lambda: (nearby(udp['alias']) or {}).get('Type') == 'tablet')
        assert not nearby('LocalSend announce tool') and nearby(info['alias']), 'replacement should affect only its IP'
        LS_PEER['announce']((HOST, udp_port), BOB,
                            dict(udp, alias='HTTP-only fixture', protocol='http', fingerprint='http-peer'),
                            request_reply=True)
        assert wait('multicast reply to HTTP-only peer', multicast_reply)['fingerprint'] == pin
        # http-only LocalSend peers are ignored, never counted as hidden Quick Share phones.
        time.sleep(1)
        assert prop('HiddenNearby') == 0
        assert not nearby('HTTP-only fixture')  # ignored entirely: it doesn't replace that IP's HTTPS peer either

        raw = b'Quick Share fixture'
        instance = base64.urlsafe_b64encode(b'\x23LsQS\xfc\x9f\x5e\0\0').decode().rstrip('=')
        endpoint = b'n=' + base64.urlsafe_b64encode(bytes([6]) + bytes(16) + bytes([len(raw)])
                    + raw).rstrip(b'=')
        call('org.andromeda.FakeAvahi', 'AddBrowseItem', '(ssqaay)',
             (instance, HOST, 12345, [endpoint]), path='/',
             connection=system_bus, destination='org.freedesktop.Avahi')
        quickshare = wait('Quick Share target alongside LocalSend', lambda: nearby(raw.decode()))
        assert quickshare['Protocol'] == 'quick-share', quickshare
        call(QS, 'StopDiscovery')
        wait('hidden LocalSend listener stopped', lambda: not listening())
        assert not nearby(info['alias'])

        while select.select([listener], [], [], 0)[0]:
            listener.recvfrom(4097)
        visibility('everyone')
        wait('announcement when visibility changes', own_announcement)
        wait('visible HTTPS listener', lambda: alice.request('GET', 'info')[0] == 200)
        assert not select.select([listener], [], [], 21)[0], 'visible idle receiver kept announcing'
        assert alice.request('POST', 'prepare-upload', b'',
                             {'Content-Length': str(2 * 1024 * 1024 + 1)})[0] == 413
        with socket.create_connection(target, timeout=3, source_address=('127.0.0.1', 0)) as raw:
            try:
                with ssl._create_unverified_context().wrap_socket(raw):
                    raise AssertionError('off-subnet connection completed TLS')
            except (ConnectionError, ssl.SSLEOFError):
                pass
        with socket.create_connection(target, timeout=3) as raw:
            raw.sendall(b'GET /api/localsend/v2/info HTTP/1.1\r\nHost: test\r\n\r\n')
            try:
                assert not raw.recv(64).startswith(b'HTTP/'), 'served plaintext HTTP'
            except ConnectionResetError:
                pass

        file = LS_PEER['file_info']
        read = LS_PEER['result']
        payload = b'local bytes'
        args = {'one': file('one', '../sample.txt', len(payload), sha256=sha256(payload).hexdigest()),
                'empty': file('empty', 'sample.txt', 0)}

        def prepare(peer=alice, files=args):
            pump()
            signals.clear()
            connection = cleanup.enter_context(closing(peer.prepare(info, files)))
            future = workers.submit(read, connection)
            ident, details = offer()
            return ident, details, future

        def cooling_down(peer):
            pump()
            offers_before = sum(member == 'IncomingTransfer' for member, _ in signals)
            with closing(peer.prepare(info, args)) as connection:
                assert read(connection)[0] == 429
            pump()
            assert sum(member == 'IncomingTransfer' for member, _ in signals) == offers_before

        ident, details, prepared = prepare()
        assert not downloads.exists(), 'pending offer opened the download directory'
        assert sorted(details['files']) == sorted([('sample.txt', 0), ('sample (1).txt', len(payload))])
        denied(outsider, 'AnswerTransfer', '(sb)', (ident, True))
        assert not prepared.done()
        answer(ident, True)
        status, response = prepared.result(timeout=10)
        assert status == 200
        accepted = json.loads(response)
        sid, tokens = accepted['sessionId'], accepted['files']
        assert alice.upload(sid, 'one', '0' * 32, payload) == 403
        assert peers[BOB].upload(sid, 'one', tokens['one'], payload) == 403
        assert alice.upload('0' * 32, 'one', tokens['one'], payload) == 403
        assert alice.upload(sid, 'one', tokens['one'], b'x' * len(payload)) == 422
        assert alice.upload(sid, 'one', tokens['one'], payload) == 200
        assert alice.upload(sid, 'one', tokens['one'], payload) == 409
        assert alice.upload(sid, 'empty', tokens['empty'], b'') == 200
        paths = list(map(Path, result(ident, 'done')['paths']))
        assert {p.name: p.read_bytes() for p in paths} == {'sample.txt': b'', 'sample (1).txt': payload}

        ident, _, prepared = prepare(peer=peers[BOB], files={'one': file('one', 'oversize', 1)})
        answer(ident, True)
        status, response = prepared.result(timeout=10)
        assert status == 200
        accepted = json.loads(response)
        assert peers[BOB].upload(accepted['sessionId'], 'one', accepted['files']['one'], b'too long') == 400
        call(QS, 'CancelTransfer', '(s)', (ident,))
        result(ident, 'canceled')
        assert not any(p.name.endswith('.andromeda-part') for p in downloads.iterdir())

        ident, _, prepared = prepare(peer=peers[BOB])
        answer(ident, False)
        assert prepared.result(timeout=10)[0] == 403
        result(ident, 'declined')
        bob_retry = time.monotonic() + 10
        cooling_down(peers[BOB])

        ident, _, prepared = prepare(peer=peers[CAROL])
        assert prepared.result(timeout=12)[0] == 403
        result(ident, 'timed-out')

        ident, _, prepared = prepare()
        assert peers[BOB].request('POST', 'cancel')[0] == 403
        assert alice.request('POST', 'cancel')[0] == 200
        assert prepared.result(timeout=10)[0] == 403
        result(ident, 'canceled')
        alice_retry = time.monotonic() + 10
        cooling_down(alice)

        time.sleep(max(0, bob_retry - time.monotonic()))
        signals.clear()
        with closing(peers[BOB].prepare(info, args)):
            disconnected, _ = offer()
        result(disconnected, 'canceled')
        cooling_down(peers[BOB])

        time.sleep(max(0, alice_retry - time.monotonic()))
        ident, _, prepared = prepare()
        for ip in (BOB, CAROL):
            with closing(peers[ip].prepare(info, args)) as connection:
                assert read(connection)[0] == 409
        if has_qs_sender:
            def quickshare_port():
                # The listener re-registers on a new port after each visibility change; use the latest.
                return next((record['args'][7] for line in reversed(avahi_log.read_text().splitlines())
                             if (record := json.loads(line))['method'] == 'AddService'), None)

            qs_port = wait('Quick Share listener advertised', quickshare_port)
            sample = fixture / 'quickshare.txt'
            sample.write_bytes(b'Quick Share beside a LocalSend offer')
            sender = start([quickshare_peer, 'send', '--invisible', '--addr', f'127.0.0.1:{qs_port}',
                            '--timeout', '20', str(sample)], 'quickshare-during-flood')
            qs_id, qs_info = wait('Quick Share offer during LocalSend flood', lambda: next(
                (pair for member, pair in signals if member == 'IncomingTransfer' and pair[0] != ident), None))
            assert 'pin' in qs_info and prop('Medium', IFACE + '.Transfer', ROOT + '/transfer/' + qs_id) == 'wifi-lan'
            answer(qs_id, True)
            assert Path(result(qs_id, 'done')['paths'][0]).read_bytes() == sample.read_bytes()
            assert sender.wait(timeout=10) == 0
        else:
            assert os.environ['ANDROMEDA_QS_ALLOW_NO_PEER'] == '1'
            print('LocalSend flood isolation with Quick Share peer: SKIP (reference peer unavailable)', flush=True)
        assert not prepared.done(), 'LocalSend offer ended before the Quick Share stages completed'
        assert alice.request('POST', 'cancel')[0] == 200
        assert prepared.result(timeout=10)[0] == 403
        result(ident, 'canceled')

        pump()
        signals.clear()
        message = 'LocalSend text — hello'
        sender = start([sys.executable, str(TOOLS / 'localsend-peer.py'), 'send', '--addr', f'{HOST}:{port}',
                        '--source', CAROL, '--identity', str(fixture / 'peer'), '--fingerprint', pin,
                        '--text', message], 'text')
        ident, details = offer()
        assert details['kind'] == 'text' and details['text-preview'] == message
        answer(ident, True)
        assert result(ident, 'done')['text'] == message
        assert sender.wait(timeout=10) == 0 and 'PREPARE 204' in (fixture / 'text.log').read_text()

        visibility('hidden')
        wait('receiver listener closed', lambda: not listening())
        print('Connect LocalSend receive: PASS (discovery, HTTPS, consent, limits, files, hash retry, text, flood isolation)', flush=True)

        while select.select([listener], [], [], 0)[0]:
            listener.recvfrom(4097)
        call(QS, 'StartDiscovery')
        discovery_deadline = time.monotonic() + discovery_seconds
        own = wait('announcement for the send stages', own_announcement)
        out = fixture / 'received-by-peer'
        client_cert = Path(env['XDG_DATA_HOME']) / 'andromeda/connect/identity/localsend-cert.pem'
        with LS_PEER['Receiver']((BOB, 0), cert, key, out, client_cert=client_cert) as receiver:
            serving = workers.submit(receiver.serve_forever)
            try:
                LS_PEER['announce']((HOST, udp_port), BOB, receiver.info)
                target_id = wait('LocalSend receiver', lambda: nearby(receiver.info['alias']))['Id']

                def changed(ident, state):
                    return next((params[2] for member, params in signals
                                 if member == 'TransferChanged' and params[:2] == (ident, state)), None)

                def send_text(text=message, target=target_id):
                    return call(QS, 'SendText', '(ssb)', (target, text, False))[0]

                small = fixture / 'outgoing.txt'
                small.write_bytes(b'LocalSend file from Andromeda\0' * (64 * 1024))
                empty = fixture / 'empty.txt'
                empty.touch()
                args = (target_id, [str(small), str(empty)])
                denied(outsider, 'PrepareFiles', '(sas)', args)
                denied(outsider, 'SendFiles', '(sas)', args)
                denied(outsider, 'SendText', '(ssb)', (target_id, message, False))
                ident, = call(QS, 'PrepareFiles', '(sas)', args)
                denied(outsider, 'StartTransfer', '(s)', (ident,))
                assert prop('Medium', IFACE + '.Transfer', ROOT + '/transfer/' + ident) == 'localsend'
                assert not receiver.requests, receiver.requests
                call(QS, 'StartTransfer', '(s)', (ident,))
                result(ident, 'done')
                assert changed(ident, 'waiting') is not None
                progress = [params[2] for member, params in signals
                            if member == 'TransferChanged' and params[:2] == (ident, 'transferring')]
                total = small.stat().st_size
                assert progress[0] == {'done': 0, 'total': total}, progress
                assert progress[-1] == {'done': total, 'total': total}, progress
                assert receiver.requests == [LS_PEER['API'] + route
                                             for route in ('prepare-upload', 'upload', 'upload')]
                assert receiver.offers[-1]['info'] == dict((k, v) for k, v in own.items() if k != 'announce')
                assert all(file['sha256'] is None for file in receiver.offers[-1]['files'].values())
                assert (out / small.name).read_bytes() == small.read_bytes()
                assert (out / empty.name).read_bytes() == b''

                before = len(receiver.requests)
                try:
                    send_text('\n' * (1024 * 1024))
                except GLib.Error as error:
                    assert Gio.DBusError.get_remote_error(error) == 'org.freedesktop.DBus.Error.InvalidArgs', error
                    assert error.message.endswith(': text-too-long'), error
                else:
                    raise AssertionError('escape-heavy text returned a transfer ID')
                assert len(receiver.requests) == before, 'oversize text sent an HTTP request'

                text = 'é' * (512 * 1024)
                ident = send_text(text)
                result(ident, 'done')
                text_file, = receiver.offers[-1]['files'].values()
                assert text_file['fileType'] == 'text/plain' and text_file['preview'] == text
                assert (out / 'message.txt').read_text(encoding='utf-8') == text
                assert receiver.requests[-1] == LS_PEER['API'] + 'prepare-upload'

                receiver.status = 403
                result(send_text(), 'declined')
                for status, reason in ((401, 'pin-required'), (409, 'busy'), (429, 'busy')):
                    receiver.status = status
                    assert result(send_text(), 'failed')['error'] == reason
                receiver.status = 200

                receiver.hold_prepare = True
                ident, = call(QS, 'SendFiles', '(sas)', args)
                wait('receiver waiting for consent', receiver.prepare_started.is_set)
                call(QS, 'CancelTransfer', '(s)', (ident,))
                assert result(ident, 'canceled')['error'] == 'local-canceled'
                assert receiver.canceled.is_set(), 'session-less cancel did not withdraw the pending offer'
                wait('pending receiver prompt withdrawn', lambda: receiver.pending_ip is None)
                receiver.hold_prepare = False

                retry = fixture / 'retry-upload.txt'
                retry.write_bytes(payload)
                args = (target_id, [str(retry)])
                ident, = call(QS, 'PrepareFiles', '(sas)', args)
                retry.write_bytes(b'')
                call(QS, 'StartTransfer', '(s)', (ident,))
                assert result(ident, 'failed')['error'] == 'source-read-failed'
                assert receiver.canceled.is_set() and receiver.requests[-1] == LS_PEER['API'] + 'cancel'
                retry.write_bytes(payload)
                ident, = call(QS, 'SendFiles', '(sas)', args)
                result(ident, 'done')
                assert (out / retry.name).read_bytes() == payload

                large = fixture / 'cancel-upload.dat'
                with large.open('wb') as stream:
                    stream.truncate(32 * 1024 * 1024)
                receiver.hold_upload = True
                # The successful retry also set this event. Wait for the new upload.
                receiver.upload_started.clear()
                ident, = call(QS, 'PrepareFiles', '(sas)', (target_id, [str(large)]))
                call(QS, 'StartTransfer', '(s)', (ident,))
                wait('first upload chunk received', receiver.upload_started.is_set)
                try:
                    send_text()
                except GLib.Error as error:
                    assert Gio.DBusError.get_remote_error(error) == 'org.freedesktop.DBus.Error.LimitsExceeded', error
                else:
                    raise AssertionError('second LocalSend transfer started')
                call(QS, 'CancelTransfer', '(s)', (ident,))
                assert result(ident, 'canceled')['error'] == 'local-canceled'
                assert receiver.canceled.is_set() and not (out / large.name).exists()
                assert receiver.requests[-1] == LS_PEER['API'] + 'cancel'

                wrong = dict(receiver.info, alias='Wrong LocalSend pin', fingerprint='B' * 64)
                LS_PEER['announce']((HOST, udp_port), BOB, wrong)
                wrong_id = wait('receiver with the wrong advertised pin', lambda: nearby(wrong['alias']))['Id']
                assert not nearby(receiver.info['alias']), 'a new pin at the same IP left the old target'
                before = len(receiver.requests)
                assert result(send_text(target=wrong_id), 'failed')['error'] == 'connect-failed'
                assert len(receiver.requests) == before, 'HTTP request sent despite fingerprint mismatch'

                # Prepare within the start grace period, then let hidden discovery expire.
                receiver.hold_upload = False
                LS_PEER['announce']((HOST, udp_port), BOB, receiver.info)
                # A target whose pin moved and came back is a new row with a new send id (N3).
                target_id = wait('receiver restored after the wrong pin', lambda: nearby(receiver.info['alias']))['Id']
                after_expiry = fixture / 'after-discovery.txt'
                after_expiry.write_bytes(payload)
                time.sleep(max(0, discovery_deadline - 2 - time.monotonic()))
                ident, = call(QS, 'PrepareFiles', '(sas)', (target_id, [str(after_expiry)]))
                wait('discovery expires before starting the prepared send',
                     lambda: not prop('Discovering') and not nearby(receiver.info['alias']) and not listening())
                call(QS, 'StartTransfer', '(s)', (ident,))
                result(ident, 'done')
                assert (out / after_expiry.name).read_bytes() == payload
            finally:
                receiver.shutdown()
                serving.result(timeout=5)
        call(QS, 'StopDiscovery')
        print('Connect LocalSend send: PASS (files, text size, refusals, cancel, retry, discovery expiry, Shell ownership, TLS pin)', flush=True)


if __name__ == '__main__':
    main()
