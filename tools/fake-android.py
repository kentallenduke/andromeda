#!/usr/bin/env python3
"""Scripted KDE Connect v8 phone; Python stdlib + openssl, no phone shortcuts.

Run: fake-android.py run --log /tmp/phone.jsonl [--accept-pairing] [--only COMPUTER_ID]
Use --receive-dir PATH to save paired Phone Link file sends for byte checks.
The share control command can pause reception with {"command":"share","accept":false}.
Use a private HOME and XDG_RUNTIME_DIR when testing. State/cert live in
$HOME/.local/share/andromeda-fake-android (0700/0600). Control socket:
$XDG_RUNTIME_DIR/andromeda-fake-android.sock (0600).

fake-android.py send '{"command":"pair"}'     # request pairing
fake-android.py send '{"command":"accept"}'   # accept an incoming request
fake-android.py send '{"command":"reject"}'
fake-android.py send '{"command":"notification","id":"1","appName":"Chat",
                      "title":"Hello","text":"World","icon":"/tmp/icon.png",
                      "requestReplyId":"12345678-1234-4123-8123-123456789abc",
                      "actions":["Read"]}'
fake-android.py send '{"command":"cancel","id":"1"}'
fake-android.py send '{"command":"battery","level":15,"charging":false,"threshold":1}'
fake-android.py send '{"command":"call","event":"ringing","contactName":"Test",
                      "phoneNumber":"123"}'  # talking, or isCancel:true to end
Configure files replies: {"command":"sftp","password":"fixture","path":"/storage/emulated/0"}.
Optional delay (seconds), wrongIp:true, noAnswer:true; omitted fields use defaults.
{"command":"sftp"} resets defaults. No SFTP server is started.
Other commands: status, announce, disconnect; connect opens TCP to the last
advertised peer (after learning its cert), exercising the opposite TLS role.
packet sends a raw packet from its `packet` field, for malformed-input tests.
All received packets (including identities) append to --log as JSON lines.

On the main link the TCP opener is the TLS server; the accepter is the TLS client. Python ssl
cannot request arbitrary self-signed client certificates without verifying them,
so initial discovery invites the laptop to open TCP. As TLS client we learn its
cert, pin it, and use it as the trust anchor for subsequent TLS-server handshakes
(including icon payloads). No plaintext identity or payload bypasses TLS.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import selectors
import signal
import socket
import ssl
import subprocess
import threading
import time
import uuid

MAX_LINE = 512 * 1024


def control_path():
    return Path(os.environ['XDG_RUNTIME_DIR']) / 'andromeda-fake-android.sock'


def encoded(packet):
    data = json.dumps(packet, separators=(',', ':')).encode() + b'\n'
    if len(data) > MAX_LINE:
        raise ValueError('packet exceeds line cap')
    return data


def read_packet(stream):
    # Never read ahead across the plaintext/TLS boundary.
    data = bytearray()
    while len(data) < MAX_LINE:
        byte = stream.recv(1)
        if not byte:
            raise EOFError('link closed')
        data.extend(byte)
        if byte == b'\n':
            return json.loads(data)
    raise ValueError('packet exceeds line cap')


def verification_key(certificates, timestamp):
    keys = []
    for certificate in certificates:
        public = subprocess.run(['openssl', 'x509', '-in', str(certificate), '-pubkey', '-noout'],
                                check=True, capture_output=True, timeout=3).stdout
        keys.append(subprocess.run(['openssl', 'pkey', '-pubin', '-outform', 'DER'], input=public,
                                   check=True, capture_output=True, timeout=3).stdout)
    return hashlib.sha256(b''.join(sorted(keys, reverse=True)) + str(timestamp).encode()).hexdigest()[:8].upper()


def listener(first, last):
    for port in range(first, last + 1):
        sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            sock.bind(('', port))
            sock.listen(8)
            return sock
        except OSError:
            sock.close()
    raise OSError('no free protocol port')


class Phone:
    def __init__(self, args):
        self.args = args
        self.state = Path.home() / '.local/share/andromeda-fake-android'
        self.state.mkdir(parents=True, exist_ok=True, mode=0o700)
        self.state.chmod(0o700)
        id_file = self.state / 'id'
        self.id = id_file.read_text() if id_file.exists() else uuid.uuid4().hex
        id_file.write_text(self.id)
        self.cert, self.key = self.state / 'cert.pem', self.state / 'key.pem'
        if not self.cert.exists():
            subprocess.run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048',
                            '-keyout', str(self.key), '-out', str(self.cert),
                            '-sha256', '-days', '30', '-nodes', '-subj', f'/CN={self.id}'],
                           check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        for path in (id_file, self.cert, self.key):
            path.chmod(0o600)
        self.pin = self.state / 'peer.pem'
        self.paired = (self.state / 'paired').exists()
        self.pending = None
        self.online = True
        self.last_peer = None
        self.link = None
        self.sftp = {}
        self.accept_shares = args.receive_dir is not None
        self.lock = threading.RLock()
        self.log_lock = threading.Lock()
        self.tcp = listener(1716, 1764)
        self.identity = {'deviceId': self.id, 'deviceName': args.name,
                         'deviceType': 'phone', 'protocolVersion': 8,
                         'tcpPort': self.tcp.getsockname()[1],
                         'incomingCapabilities': ['kdeconnect.notification.request',
                             'kdeconnect.notification.reply', 'kdeconnect.notification.action',
                             'kdeconnect.battery.request', 'kdeconnect.findmyphone.request',
                             'kdeconnect.telephony.request_mute', 'kdeconnect.sftp.request',
                             'kdeconnect.share.request'],
                         'outgoingCapabilities': ['kdeconnect.notification',
                             'kdeconnect.battery', 'kdeconnect.telephony', 'kdeconnect.sftp']}
        self.udp = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        self.udp.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self.udp.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEPORT, 1)
        self.udp.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
        self.udp.bind(('', 1716))

    def packet(self, kind, body):
        return {'id': int(time.time() * 1000), 'type': f'kdeconnect.{kind}', 'body': body}

    def identity_packet(self):
        return self.packet('identity', self.identity)

    def record(self, packet):
        with self.log_lock, open(self.args.log, 'a', encoding='utf-8') as log:
            log.write(json.dumps(packet) + '\n')

    def context(self, server=False):
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER if server else ssl.PROTOCOL_TLS_CLIENT)
        ctx.minimum_version = ssl.TLSVersion.TLSv1_2
        ctx.check_hostname = False
        ctx.load_cert_chain(self.cert, self.key)
        if self.pin.exists():
            ctx.load_verify_locations(cafile=str(self.pin))
            ctx.verify_flags |= ssl.VERIFY_X509_PARTIAL_CHAIN
            ctx.verify_mode = ssl.CERT_REQUIRED
        elif server:
            raise ValueError('learn a peer certificate through incoming TCP first')
        else:
            ctx.verify_mode = ssl.CERT_NONE
        return ctx

    def announce(self):
        if not self.online:
            return
        self.udp.sendto(encoded(self.identity_packet()), ('255.255.255.255', 1716))

    def send(self, packet):
        with self.lock:
            if self.link is None:
                raise ValueError('phone is not linked')
            self.link.sendall(encoded(packet))

    def pair(self, accept):
        if self.pending is None:
            raise ValueError('no pending pairing request')
        self.send(self.packet('pair', {'pair': accept, **({'timestamp': self.pending} if accept else {})}))
        self.pending = None
        self.paired = accept
        if accept:
            (self.state / 'paired').touch(mode=0o600)
        else:
            (self.state / 'paired').unlink(missing_ok=True)

    def linked(self, raw, outgoing=False):
        stream = raw
        try:
            stream.settimeout(10)
            if outgoing:
                stream.sendall(encoded(self.identity_packet()))
                outer = self.last_peer[1]
            else:
                outer_packet = read_packet(stream)
                outer = outer_packet['body']
                if outer_packet['type'] != 'kdeconnect.identity':
                    raise ValueError('expected identity')
            if not self.online or (self.args.only and outer.get('deviceId') != self.args.only):
                raise ValueError('ignored peer')
            stream = self.context(server=outgoing).wrap_socket(stream, server_side=outgoing)
            peer = stream.getpeercert(binary_form=True)
            subject = subprocess.run(['openssl', 'x509', '-inform', 'DER', '-noout',
                '-subject', '-nameopt', 'sep_multiline,sname'], input=peer, check=True,
                capture_output=True).stdout.decode()
            names = [line.strip()[3:] for line in subject.splitlines() if line.strip().startswith('CN=')]
            if names != [outer['deviceId']]:
                raise ValueError('certificate CN differs from identity')
            with self.lock:
                if self.pin.exists():
                    if ssl.PEM_cert_to_DER_cert(self.pin.read_text()) != peer:
                        raise ValueError('peer pin changed')
                else:
                    self.pin.write_text(ssl.DER_cert_to_PEM_cert(peer))
                    self.pin.chmod(0o600)
            stream.sendall(encoded(self.identity_packet()))
            inner = read_packet(stream)
            self.record(inner)
            if inner['type'] != 'kdeconnect.identity' or any(
                    inner['body'].get(k) != outer.get(k) for k in ('deviceId', 'protocolVersion')):
                raise ValueError('inner identity mismatch')
            with self.lock:
                if self.link is not None:
                    self.link.close()
                self.link = stream
                self.pending = None
            stream.settimeout(None)
            while True:
                packet = read_packet(stream)
                self.record(packet)
                if packet['type'] == 'kdeconnect.sftp.request' and packet['body'].get('startBrowsing'):
                    self.sftp_reply(stream)
                if packet['type'] == 'kdeconnect.share.request' and self.paired and self.accept_shares:
                    try:
                        self.receive_share(stream, packet)
                    except (OSError, ValueError, KeyError):
                        self.record(self.packet('test.share.failed', {}))
                if packet['type'] == 'kdeconnect.pair':
                    with self.lock:
                        body = packet['body']
                        if not body.get('pair'):
                            self.paired = False
                            self.pending = None
                            (self.state / 'paired').unlink(missing_ok=True)
                        elif self.pending is not None:
                            self.paired = True
                            self.pending = None
                            (self.state / 'paired').touch(mode=0o600)
                        else:
                            self.pending = body.get('timestamp', int(time.time()))
                            if self.args.accept_pairing:
                                self.pair(True)
        except (OSError, ValueError, EOFError, KeyError):
            pass
        finally:
            with self.lock:
                if self.link is stream:
                    self.link = None
                    self.pending = None
            stream.close()

    def sftp_reply(self, stream):
        with self.lock:
            config = dict(self.sftp)
        if config.pop('noAnswer', False):
            return
        delay = config.pop('delay', 0)
        wrong_ip = config.pop('wrongIp', False)
        body = {'ip': stream.getsockname()[0], 'port': 1739, 'user': 'kdeconnect',
                'password': uuid.uuid4().hex, 'path': '/storage/emulated/0', **config}
        if wrong_ip:
            body['ip'] = '192.0.2.123'
        def answer():
            if delay:
                time.sleep(delay)
            with self.lock:
                # Delayed replies belong to their original link, never a reconnect.
                if self.link is stream:
                    try:
                        stream.sendall(encoded(self.packet('sftp', body)))
                    except OSError:
                        pass
        threading.Thread(target=answer, daemon=True).start()

    def payload(self, data):
        sock = listener(1739, 1764)
        port = sock.getsockname()[1]
        def serve():
            try:
                sock.settimeout(10)
                raw, _ = sock.accept()
                with raw:
                    raw.settimeout(10)
                    with self.context(server=True).wrap_socket(raw, server_side=True) as tls:
                        tls.sendall(data)
            except (OSError, ValueError):
                pass
            finally:
                sock.close()
        threading.Thread(target=serve, daemon=True).start()
        return port

    def receive_share(self, link, packet):
        name = packet['body']['filename']
        size = packet['payloadSize']
        port = packet['payloadTransferInfo']['port']
        if name in ('', '.', '..') or Path(name).name != name or size < 0 or not 1739 <= port <= 1764:
            raise ValueError('invalid share request')
        address = (link.getpeername()[0], port)
        source = (link.getsockname()[0], 0)
        directory = self.args.receive_dir
        directory.mkdir(parents=True, exist_ok=True)
        part = directory / (uuid.uuid4().hex + '.part')
        try:
            with socket.create_connection(address, timeout=5, source_address=source) as raw:
                with self.context().wrap_socket(raw, suppress_ragged_eofs=False) as tls:
                    if tls.getpeercert(binary_form=True) != ssl.PEM_cert_to_DER_cert(self.pin.read_text()):
                        raise ValueError('payload pin mismatch')
                    try:
                        extra = socket.create_connection(address, timeout=2, source_address=source)
                    except ConnectionRefusedError:
                        pass
                    else:
                        extra.close()
                        raise ValueError('payload port accepted a second TCP connection')
                    with part.open('xb') as output:
                        received = 0
                        while chunk := tls.recv(65536):
                            received += len(chunk)
                            if received > size:
                                raise ValueError('payload exceeded advertised size')
                            output.write(chunk)
                        if received != size:
                            raise ValueError('incomplete payload')
                    tls.unwrap().close()
            part.rename(directory / name)
        finally:
            part.unlink(missing_ok=True)

    def command(self, command):
        command = dict(command)
        kind = command.pop('command')
        if kind == 'status':
            return {'id': self.id, 'linked': self.link is not None, 'paired': self.paired,
                    'pending': self.pending is not None, 'online': self.online, 'only': self.args.only,
                    'verificationKey': verification_key((self.cert, self.pin), self.pending)
                        if self.pending is not None and self.pin.exists() else ''}
        if kind == 'announce':
            self.announce()
        elif kind in ('offline', 'disconnect'):
            if kind == 'offline':
                self.online = False
            with self.lock:
                if self.link is not None:
                    self.link.shutdown(socket.SHUT_RDWR)
        elif kind == 'online':
            self.online = True
            self.announce()
        elif kind == 'unpair':
            self.send(self.packet('pair', {'pair': False}))
            self.paired = False
            self.pending = None
            (self.state / 'paired').unlink(missing_ok=True)
        elif kind == 'connect':
            address, body = self.last_peer
            raw = socket.create_connection((address[0], body['tcpPort']), timeout=10)
            threading.Thread(target=self.linked, args=(raw, True), daemon=True).start()
        elif kind == 'pair':
            self.pending = int(time.time())
            self.send(self.packet('pair', {'pair': True, 'timestamp': self.pending}))
        elif kind in ('accept', 'reject'):
            self.pair(kind == 'accept')
        elif kind == 'sftp':
            with self.lock:
                self.sftp = command
        elif kind == 'share':
            self.accept_shares = self.args.receive_dir is not None and command['accept']
        elif kind == 'packet':
            self.send(command['packet'])
        elif kind == 'notification':
            icon = command.pop('icon', None)
            packet = self.packet('notification', {'isClearable': True, **command})
            if icon:
                data = Path(icon).read_bytes()
                packet['payloadSize'] = len(data)
                packet['payloadTransferInfo'] = {'port': self.payload(data)}
            self.send(packet)
        elif kind == 'cancel':
            self.send(self.packet('notification', {'id': command['id'], 'isCancel': True}))
        elif kind == 'battery':
            self.send(self.packet('battery', {'currentCharge': command['level'],
                'isCharging': command.get('charging', False), 'thresholdEvent': command.get('threshold', 0)}))
        elif kind == 'call':
            if command['event'] == 'cancel':
                command.update(event='talking', isCancel=True)
            self.send(self.packet('telephony', command))
        else:
            raise ValueError('unknown command')
        return {'ok': True}

    def run(self):
        path = control_path()
        path.unlink(missing_ok=True)
        control = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        control.bind(str(path))
        path.chmod(0o600)
        control.listen(8)
        selector = selectors.DefaultSelector()
        for sock in (self.udp, self.tcp, control):
            selector.register(sock, selectors.EVENT_READ)
        self.announce()
        try:
            while True:
                for key, _ in selector.select():
                    if key.fileobj is self.udp:
                        data, addr = self.udp.recvfrom(65536)
                        try:
                            packet = json.loads(data)
                            if (self.online and packet['type'] == 'kdeconnect.identity'
                                    and packet['body']['deviceId'] != self.id
                                    and (not self.args.only or packet['body']['deviceId'] == self.args.only)):
                                self.last_peer = (addr, packet['body'])
                                self.record(packet)
                                self.announce()
                        except (ValueError, KeyError):
                            pass
                    elif key.fileobj is self.tcp:
                        raw, _ = self.tcp.accept()
                        threading.Thread(target=self.linked, args=(raw,), daemon=True).start()
                    else:
                        client, _ = control.accept()
                        with client:
                            client.settimeout(10)
                            try:
                                response = self.command(read_packet(client))
                            except (OSError, ValueError, EOFError, KeyError, TypeError) as error:
                                response = {'error': str(error)}
                            client.sendall(encoded(response))
        finally:
            path.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest='mode', required=True)
    run = sub.add_parser('run')
    run.add_argument('--log', required=True)
    run.add_argument('--only', help='ignore every computer identity except this device ID (UDP and TCP)')
    run.add_argument('--name', default='Andromeda Test Phone')
    run.add_argument('--accept-pairing', action='store_true')
    run.add_argument('--receive-dir', type=Path)
    send = sub.add_parser('send')
    send.add_argument('json')
    args = parser.parse_args()
    if args.mode == 'send':
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
            client.settimeout(12)
            client.connect(str(control_path()))
            client.sendall(encoded(json.loads(args.json)))
            response = read_packet(client)
            print(json.dumps(response))
            if 'error' in response:
                raise SystemExit(1)
    else:
        os.umask(0o077)
        signal.signal(signal.SIGTERM, lambda *_: (_ for _ in ()).throw(KeyboardInterrupt()))
        try:
            Phone(args).run()
        except KeyboardInterrupt:
            pass


if __name__ == '__main__':
    main()
