"""The small part of the D-Bus wire protocol used by the Stash native host."""

import os
import socket
import struct
import time
from urllib.parse import unquote_to_bytes

BUS = "org.freedesktop.DBus"
BUS_PATH = "/org/freedesktop/DBus"
CALL, RETURN, ERROR, SIGNAL = 1, 2, 3, 4
NO_AUTO_START = 2
MAX_MESSAGE = 1024 * 1024
TIMEOUT = 2
FIELDS = {
    1: ("path", "o"), 2: ("interface", "s"), 3: ("member", "s"),
    4: ("error", "s"), 5: ("reply_serial", "u"), 6: ("destination", "s"),
    7: ("sender", "s"), 8: ("signature", "g"), 9: ("unix_fds", "u"),
}
REQUIRED_FIELDS = {
    CALL: ("path", "member"), RETURN: ("reply_serial",),
    ERROR: ("error", "reply_serial"), SIGNAL: ("path", "interface", "member"),
}
NUMBERS = {
    "y": "B", "b": "I", "n": "h", "q": "H", "i": "i", "u": "I",
    "x": "q", "t": "Q", "d": "d", "h": "I",
}
BASIC_TYPES = NUMBERS.keys() | {"s", "o", "g"}
BODY_SIGNATURES = {"", "s", "u", "su", "sss", "saa{sv}"}


class BusError(Exception):
    pass


def signature_types(signature):
    tokens = iter(signature)

    def read(kind, depth):
        if depth >= 64:
            raise ValueError("D-Bus signature is too deeply nested")
        if kind in BASIC_TYPES or kind == "v":
            return kind
        if kind == "a":
            element = next(tokens, "")
            if element == "{":
                key = next(tokens, "")
                value = read(next(tokens, ""), depth + 1)
                if key not in BASIC_TYPES or next(tokens, "") != "}":
                    raise ValueError("Invalid D-Bus dict-entry signature")
                return "a", ("{", key, value)
            return "a", read(element, depth + 1)
        if kind == "(":
            fields = []
            for field in tokens:
                if field == ")" and fields:
                    return "(", *fields
                fields.append(read(field, depth + 1))
        raise ValueError("Invalid D-Bus signature")

    return tuple(read(kind, 0) for kind in tokens)


def alignment(kind):
    if isinstance(kind, tuple):
        return 4 if kind[0] == "a" else 8
    if kind in NUMBERS:
        return struct.calcsize(NUMBERS[kind])
    return 4 if kind in ("s", "o") else 1


class Reader:
    def __init__(self, data, offset, end, order):
        self.data = data
        self.offset = offset
        self.end = end
        self.order = order

    def take(self, size):
        start = self.offset
        self.offset += size
        if self.offset > self.end:
            raise ValueError("Truncated D-Bus value")
        return self.data[start:self.offset]

    def align(self, size):
        if any(self.take(-self.offset % size)):
            raise ValueError("Nonzero D-Bus padding")

    def number(self, fmt):
        return struct.unpack(self.order + fmt, self.take(struct.calcsize(fmt)))[0]

    def value(self, kind, keep=True, depth=0):
        if depth >= 64:
            raise ValueError("D-Bus value is too deeply nested")
        self.align(alignment(kind))
        if isinstance(kind, tuple):
            container, *fields = kind
            if container == "a":
                element, = fields
                size = self.number("I")
                self.align(alignment(element))
                end = self.offset + size
                if end > self.end:
                    raise ValueError("Truncated D-Bus array")
                outer = self.end
                self.end = end
                values = []
                while self.offset < end:
                    value = self.value(element, keep, depth + 1)
                    if keep:
                        values.append(value)
                self.end = outer
                if keep:
                    return dict(values) if isinstance(element, tuple) and element[0] == "{" else values
                return None
            return tuple(self.value(field, keep, depth + 1) for field in fields)
        if kind in NUMBERS:
            value = self.number(NUMBERS[kind])
            if kind == "b":
                if value not in (0, 1):
                    raise ValueError("Invalid D-Bus boolean")
                return bool(value)
            return value
        if kind == "v":
            signature = signature_types(self.value("g"))
            if len(signature) != 1:
                raise ValueError("Invalid D-Bus variant signature")
            return self.value(signature[0], keep, depth + 1)
        size = self.number("B" if kind == "g" else "I")
        raw = self.take(size)
        if self.take(1) != b"\0" or b"\0" in raw:
            raise ValueError("Invalid D-Bus string terminator")
        value = raw.decode("ascii" if kind == "g" else "utf-8")
        if kind == "g":
            signature_types(value)
        return value


class Writer:
    def __init__(self):
        self.data = bytearray()

    def align(self, size):
        self.data.extend(b"\0" * (-len(self.data) % size))

    def value(self, kind, value):
        self.align(alignment(kind))
        if isinstance(kind, tuple):
            element = kind[1]
            length_offset = len(self.data)
            self.data.extend(b"\0" * 4)
            self.align(alignment(element))
            start = len(self.data)
            if isinstance(element, tuple) and element[0] == "{":
                for key, field in value.items():
                    self.align(8)
                    self.value("s", key)
                    self.value("v", field)
            else:
                for item in value:
                    self.value(element, item)
            struct.pack_into("<I", self.data, length_offset, len(self.data) - start)
        elif kind == "v":
            field_type = {str: "s", int: "t", bool: "b"}[type(value)]
            self.value("g", field_type)
            self.value(field_type, value)
        elif kind in ("t", "u", "b"):
            self.data.extend(struct.pack("<" + NUMBERS[kind], value))
        else:
            raw = value.encode("utf-8")
            if b"\0" in raw:
                raise ValueError("NUL in D-Bus string")
            self.data.extend(struct.pack("<B" if kind == "g" else "<I", len(raw)))
            self.data.extend(raw + b"\0")


def encode_message(kind, serial, fields, signature="", args=(), flags=0):
    if signature not in BODY_SIGNATURES:
        raise ValueError("Unsupported outgoing D-Bus signature")
    body = Writer()
    for field, value in zip(signature_types(signature), args, strict=True):
        body.value(field, value)
    header = Writer()
    fields = {**fields, "signature": signature} if signature else fields
    for code, (name, field) in FIELDS.items():
        if name in fields:
            header.align(8)
            header.data.append(code)
            header.value("g", field)
            header.value(field, fields[name])
    header_size = len(header.data)
    header.align(8)
    if 16 + len(header.data) + len(body.data) > MAX_MESSAGE:
        raise ValueError("Oversized D-Bus message")
    return (struct.pack("<cBBBIII", b"l", kind, flags, 1, len(body.data), serial, header_size)
            + header.data + body.data)


class Message:
    def __init__(self, kind, serial, fields, args):
        self.kind = kind
        self.serial = serial
        self.fields = fields
        self.args = args


class MessageReader:
    def __init__(self):
        self.buffer = bytearray()

    def pop(self):
        if len(self.buffer) < 16:
            return None
        order = {ord("l"): "<", ord("B"): ">"}.get(self.buffer[0])
        kind = self.buffer[1]
        if order is None or kind not in REQUIRED_FIELDS or self.buffer[3] != 1:
            raise ValueError("Invalid D-Bus fixed header")
        body_size, serial, fields_size = struct.unpack_from(order + "III", self.buffer, 4)
        fields_end = 16 + fields_size
        body_start = fields_end + (-fields_end % 8)
        end = body_start + body_size
        if not serial or end > MAX_MESSAGE:
            raise ValueError("Invalid D-Bus serial or message size")
        if len(self.buffer) < end:
            return None

        reader = Reader(self.buffer, 16, fields_end, order)
        fields = {}
        seen = set()
        while reader.offset < fields_end:
            reader.align(8)
            code = reader.value("y")
            signature = reader.value("g")
            types = signature_types(signature)
            if not code or code in seen or len(types) != 1:
                raise ValueError("Invalid D-Bus header field")
            seen.add(code)
            if code in FIELDS:
                name, expected = FIELDS[code]
                if signature != expected:
                    raise ValueError("Invalid D-Bus header field type")
                fields[name] = reader.value(expected)
            else:
                reader.value(types[0], keep=False)
        if (any(not fields.get(field) for field in REQUIRED_FIELDS[kind])
                or fields.get("unix_fds") or any(self.buffer[fields_end:body_start])):
            raise ValueError("Invalid D-Bus header")

        signature = fields.get("signature", "")
        reader = Reader(self.buffer, body_start, end, order)
        keep = signature in BODY_SIGNATURES
        args = tuple(reader.value(field, keep) for field in signature_types(signature))
        if reader.offset != end:
            raise ValueError("D-Bus body length does not match its signature")
        del self.buffer[:end]
        return Message(kind, serial, fields, args if keep else None)


def authenticate(sock):
    identity = str(os.getuid()).encode("ascii").hex().encode("ascii")
    sock.sendall(b"\0AUTH EXTERNAL " + identity + b"\r\n")
    reply = bytearray()
    deadline = time.monotonic() + TIMEOUT
    while len(reply) < 37 and not reply.endswith(b"\r\n"):
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise TimeoutError("D-Bus authentication timed out")
        sock.settimeout(remaining)
        chunk = sock.recv(1)
        if not chunk:
            raise EOFError("Session bus closed during authentication")
        reply.extend(chunk)
    if (len(reply) != 37 or not reply.startswith(b"OK ") or not reply.endswith(b"\r\n")
            or any(char not in b"0123456789abcdefABCDEF" for char in reply[3:-2])):
        raise ValueError("D-Bus EXTERNAL authentication failed")
    sock.settimeout(TIMEOUT)
    sock.sendall(b"BEGIN\r\n")


class Bus:
    def __init__(self, sock):
        self.sock = sock
        self.reader = MessageReader()
        self.serial = 0

    @classmethod
    def connect(cls, address):
        path = address.split(";", 1)[0].split(",", 1)[0].removeprefix("unix:path=")
        path = unquote_to_bytes(path)
        if not address.startswith("unix:path=") or not path.startswith(b"/") or b"\0" in path:
            raise ValueError("Expected a unix:path= session-bus address")
        sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        try:
            sock.settimeout(TIMEOUT)
            sock.connect(path)
            authenticate(sock)
            bus = cls(sock)
            bus.unique_name, = bus.request("Hello", reply_signature="s")
            return bus
        except BaseException:
            sock.close()
            raise

    def send(self, kind, fields, signature="", args=(), flags=0):
        self.serial = self.serial % 0xffffffff + 1
        self.sock.sendall(encode_message(kind, self.serial, fields, signature, args, flags))
        return self.serial

    def call(self, destination, path, interface, member, signature="", args=(), flags=0):
        fields = dict(destination=destination, path=path, interface=interface, member=member)
        return self.send(CALL, fields, signature, args, flags)

    def receive(self):
        data = self.sock.recv(65536)
        if not data:
            raise EOFError("Session bus disconnected")
        self.reader.buffer.extend(data)

    def request(self, member, signature="", args=(), reply_signature=""):
        serial = self.call(BUS, BUS_PATH, BUS, member, signature, args)
        deadline = time.monotonic() + TIMEOUT
        try:
            while True:
                message = self.reader.pop()
                if message is not None:
                    if message.kind == ERROR and message.fields["reply_serial"] == serial:
                        raise BusError(message.fields["error"])
                    if message.kind == RETURN and message.fields["reply_serial"] == serial:
                        if message.fields.get("signature", "") != reply_signature:
                            raise ValueError("Unexpected D-Bus reply signature")
                        return message.args
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise TimeoutError(f"D-Bus {member} timed out")
                if message is None:
                    self.sock.settimeout(remaining)
                    self.receive()
        finally:
            self.sock.settimeout(TIMEOUT)
