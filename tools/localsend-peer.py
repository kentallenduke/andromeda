#!/usr/bin/env python3
"""LocalSend v2 test peer for Andromeda's discovery and transfer stages."""
import argparse
from contextlib import closing
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import http.client
import json
from pathlib import Path
import secrets
import socket
import ssl
import subprocess
import tempfile
from threading import Event
from urllib.parse import parse_qs, urlencode, urlsplit

API = '/api/localsend/v2/'


def address(value):
    ip, port = value.rsplit(':', 1)
    return ip, int(port)


def fingerprint(pem):
    return sha256(ssl.PEM_cert_to_DER_cert(Path(pem).read_text(encoding='ascii'))).hexdigest().upper()


def identity(directory):
    directory = Path(directory)
    directory.mkdir(parents=True, exist_ok=True)
    cert, key = directory / 'cert.pem', directory / 'key.pem'
    if not cert.exists() or not key.exists():
        subprocess.run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
                        '-subj', '/CN=LocalSend Test Peer', '-days', '1',
                        '-out', str(cert), '-keyout', str(key)],
                       check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    return cert, key


def device(cert, port, alias='LocalSend Test Peer', protocol='https'):
    return dict(alias=alias, version='2.2', deviceModel='Linux', deviceType='desktop',
                fingerprint=fingerprint(cert), port=port, protocol=protocol, download=False)


def announce(target, source, info, request_reply=False):
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        if source:
            sock.bind((source, 0))
        sock.sendto(json.dumps(dict(info, announce=request_reply)).encode(), target)


class Connection(http.client.HTTPSConnection):
    def __init__(self, target, context, source, pin):
        super().__init__(*target, context=context, timeout=30,
                         source_address=(source, 0) if source else None)
        self.pin = pin

    def connect(self):
        super().connect()
        if self.pin and sha256(self.sock.getpeercert(binary_form=True)).hexdigest().upper() != self.pin.upper():
            self.close()
            raise ssl.SSLError('LocalSend certificate pin mismatch')


class Peer:
    def __init__(self, target, cert, key, source=None, pin=None):
        self.target, self.source, self.pin = target, source, pin
        self.context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        self.context.check_hostname = False
        self.context.verify_mode = ssl.CERT_NONE
        self.context.load_cert_chain(cert, key)

    def open(self, method, route, body=None, headers=None):
        connection = Connection(self.target, self.context, self.source, self.pin)
        try:
            connection.request(method, API + route, body=body, headers=headers or {})
            return connection
        except BaseException:
            connection.close()
            raise

    def request(self, method, route, body=None, headers=None):
        with closing(self.open(method, route, body, headers)) as connection:
            return result(connection)

    def prepare(self, info, files):
        return self.open('POST', 'prepare-upload', json.dumps(dict(info=info, files=files)),
                         {'Content-Type': 'application/json'})

    def upload(self, session, file, token, data):
        query = urlencode(dict(sessionId=session, fileId=file, token=token))
        return self.request('POST', 'upload?' + query, data)[0]


def result(connection):
    response = connection.getresponse()
    return response.status, response.read()


def file_info(ident, name, size, file_type='application/octet-stream', **fields):
    return dict(id=ident, fileName=name, size=size, fileType=file_type, **fields)


def send(peer, info, paths, text):
    if text is not None:
        files = {'text': file_info('text', 'message', len(text.encode()), 'text/plain', preview=text)}
        uploads = {}
    else:
        uploads = {str(n): path.read_bytes() for n, path in enumerate(paths)}
        files = {str(n): file_info(str(n), path.name, len(uploads[str(n)]),
                                  sha256=sha256(uploads[str(n)]).hexdigest())
                 for n, path in enumerate(paths)}
    with closing(peer.prepare(info, files)) as connection:
        status, body = result(connection)
    print(f'PREPARE {status}', flush=True)
    if text is not None:
        return int(status != 204)
    if status != 200:
        return 1
    grant = json.loads(body)
    for ident, data in uploads.items():
        status = peer.upload(grant['sessionId'], ident, grant['files'][ident], data)
        print(f'UPLOAD {ident} {status}', flush=True)
        if status != 200:
            return 1
    return 0


class Receiver(ThreadingHTTPServer):
    def __init__(self, bind, cert, key, out, alias='LocalSend Test Peer', status=200, client_cert=None):
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(cert, key)
        if client_cert:
            context.load_verify_locations(cafile=client_cert)
            context.verify_mode = ssl.CERT_REQUIRED
        super().__init__(bind, ReceiveHandler)
        self.socket = context.wrap_socket(self.socket, server_side=True, do_handshake_on_connect=False)
        self.info = device(cert, self.server_port, alias)
        self.out = out
        self.out.mkdir(parents=True, exist_ok=True)
        self.status = status
        self.session = None
        self.requests = []
        self.offers = []
        self.hold_prepare = False
        self.pending_ip = None
        self.prepare_started = Event()
        self.hold_upload = False
        self.upload_started = Event()
        self.canceled = Event()

    def get_request(self):
        request, address = super().get_request()
        request.settimeout(10)
        return request, address


class ReceiveHandler(BaseHTTPRequestHandler):
    def log_message(self, *_args):
        pass

    def handle(self):
        try:
            super().handle()
        except (ConnectionError, ssl.SSLError):
            pass

    def reply(self, status, data=None):
        body = json.dumps(data).encode() if data is not None else b''
        self.send_response(status)
        self.send_header('Content-Length', str(len(body)))
        if body:
            self.send_header('Content-Type', 'application/json')
        self.end_headers()
        if body:
            self.wfile.write(body)

    def do_POST(self):
        request = urlsplit(self.path)
        self.server.requests.append(request.path)
        try:
            if request.path == API + 'prepare-upload':
                self.prepare()
            elif request.path in (API + 'upload', API + 'cancel'):
                query = parse_qs(request.query, strict_parsing=True)
                session = self.server.session
                if (request.path == API + 'cancel' and not request.query
                        and self.server.pending_ip == self.client_address[0]):
                    self.server.canceled.set()
                    self.reply(200)
                elif not session or query.get('sessionId') != [session['sessionId']]:
                    self.reply(403)
                elif request.path == API + 'cancel':
                    self.server.session = None
                    self.server.canceled.set()
                    self.reply(200)
                else:
                    self.upload(session, query)
            else:
                self.reply(404)
        except (ConnectionError, ssl.SSLError, TimeoutError):
            self.close_connection = True
        except (KeyError, ValueError, TypeError):
            self.reply(400)
        except FileExistsError:
            self.reply(409)

    def prepare(self):
        length = int(self.headers['Content-Length'])
        if not 0 < length <= 7 * 1024 * 1024:
            self.reply(400)
            return
        offer = json.loads(self.rfile.read(length))
        self.server.offers.append(offer)
        if self.server.status != 200 or self.server.session:
            self.reply(self.server.status if self.server.status != 200 else 409)
            return
        files = offer['files']
        if not files:
            self.reply(400)
            return
        if self.server.hold_prepare:
            self.server.canceled.clear()
            self.server.pending_ip = self.client_address[0]
            self.server.prepare_started.set()
            self.server.canceled.wait(10)
            self.server.pending_ip = None
            self.reply(403)
            return
        if len(files) == 1:
            file = next(iter(files.values()))
            if file['fileType'] == 'text/plain' and file.get('preview') is not None:
                with (self.server.out / 'message.txt').open('x', encoding='utf-8') as output:
                    output.write(file['preview'])
                self.reply(204)
                return
        self.server.canceled.clear()
        self.server.upload_started.clear()
        grant = dict(sessionId=secrets.token_urlsafe(16),
                     files={ident: secrets.token_urlsafe(16) for ident in files})
        self.server.session = dict(grant, offers=files)
        self.reply(200, grant)

    def upload(self, session, query):
        ident, = query['fileId']
        if query['token'] != [session['files'].get(ident)]:
            self.reply(403)
            return
        file = session['offers'][ident]
        length = int(self.headers['Content-Length'])
        name = Path(file['fileName']).name
        if name in ('', '.', '..') or length < 0 or length != file['size']:
            self.reply(400)
            return
        with tempfile.NamedTemporaryFile(dir=self.server.out) as part:
            while length:
                chunk = self.rfile.read(min(length, 64 * 1024))
                if not chunk:
                    self.reply(400)
                    return
                part.write(chunk)
                length -= len(chunk)
                self.server.upload_started.set()
                if self.server.hold_upload:
                    self.server.canceled.wait(10)
                    return
            part.flush()
            (self.server.out / name).hardlink_to(part.name)
        del session['files'][ident]
        if not session['files']:
            self.server.session = None
        self.reply(200)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_subparsers(dest='mode', required=True)
    for mode in ('announce', 'send', 'receive'):
        sub = modes.add_parser(mode)
        sub.add_argument('--addr', type=address, required=mode != 'receive',
                         default=('224.0.0.167', 53317), help='destination IPv4:port')
        sub.add_argument('--source', help='source IPv4 address')
        sub.add_argument('--identity', type=Path, help='directory for the test peer certificate')
        sub.add_argument('--port', type=int, default=53317, help='port in the peer announcement')
        sub.add_argument('--alias', default='LocalSend Test Peer')
    modes.choices['announce'].add_argument('--request-reply', action='store_true')
    modes.choices['announce'].add_argument('--http', action='store_true', help='advertise an HTTP-only peer')
    modes.choices['send'].add_argument('--fingerprint', help='pin the receiver certificate')
    modes.choices['send'].add_argument('--text')
    modes.choices['send'].add_argument('files', nargs='*', type=Path)
    receiver = modes.choices['receive']
    receiver.add_argument('--out', required=True, type=Path)
    status = receiver.add_mutually_exclusive_group()
    for flag, code in (('decline', 403), ('pin', 401), ('busy', 409)):
        status.add_argument('--' + flag, action='store_const', dest='status', const=code, default=200)
    args = parser.parse_args()
    if args.mode == 'send' and (args.text is None) == (not args.files):
        parser.error('send requires files or --text')
    with tempfile.TemporaryDirectory(prefix='localsend-peer-') as directory:
        cert, key = identity(args.identity or directory)
        if args.mode == 'receive':
            with Receiver((args.source or '0.0.0.0', args.port), cert, key, args.out,
                          args.alias, args.status) as peer:
                announce(args.addr, args.source, peer.info)
                print(f'LISTEN {peer.server_port} {peer.info["fingerprint"]}', flush=True)
                try:
                    peer.serve_forever()
                except KeyboardInterrupt:
                    pass
            return 0
        info = device(cert, args.port, args.alias)
        if args.mode == 'announce':
            if args.http:
                info['protocol'] = 'http'
            announce(args.addr, args.source, info, args.request_reply)
            print(f'ANNOUNCED {info["fingerprint"]}', flush=True)
            return 0
        return send(Peer(args.addr, cert, key, args.source, args.fingerprint),
                    info, args.files, args.text)


if __name__ == '__main__':
    raise SystemExit(main())
