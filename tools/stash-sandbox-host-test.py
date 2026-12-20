import json
import os
import runpy
import select
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
HOST = ROOT / "browser" / "stash-sandbox-host.py"
host = runpy.run_path(str(HOST))
bus = host["stashbus"]
BUS_NAME, INTERFACE, PATH = (host[key] for key in ("BUS_NAME", "INTERFACE", "OBJECT_PATH"))
SOURCE = "Firefox:flatpak:123"
ITEM = {
    "id": "12", "name": " A/\nB\\名 ", "path": "/tmp/O'Reilly\\文\r.txt", "state": "active",
    "received": 2**63 + 21, "total": 2**64 + 1, "mime": "text/plain", "canPause": True, "canCancel": 1,
}


def fails(exception, fn, *args):
    try:
        fn(*args)
    except exception as error:
        return str(error)
    raise AssertionError(f"{fn.__name__} accepted invalid input")


def snapshot(*items):
    return {"type": "downloads", "items": list(items)}


def check_framing():
    message = snapshot({"name": "Résumé あ 😀"})
    frame = host["encode_frame"](message)
    assert struct.unpack("<I", frame[:4]) == (len(frame) - 4,)
    decoder = host["FrameDecoder"]()
    for byte in frame[:-1]:
        assert list(decoder.push(bytes([byte]))) == []
    assert list(decoder.push(frame[-1:] + host["encode_frame"](None))) == [message, None]
    decoder.finish()
    for data in (frame[:3], frame[:-1]):
        assert list(decoder.push(data)) == []
        fails(ValueError, decoder.finish)
        decoder = host["FrameDecoder"]()
    for data in (b"\0" * 4, struct.pack("<I", host["MAX_FRAME"] + 1),
                 b"\x01\0\0\0\xff", b"\x01\0\0\0{"):
        fails(ValueError, list, host["FrameDecoder"]().push(data))


def check_validation():
    validate = host["validate_downloads"]
    assert validate({"type": "downloads", "items": None}) is None
    assert validate({"type": "action", "items": []}) is None
    assert validate(snapshot()) == []
    assert len(validate(snapshot(*([ITEM] * 40)))) == 32
    items = validate(snapshot(ITEM, None, {**ITEM, "path": "relative"}, {**ITEM, "received": True},
                              {**ITEM, "received": -1}, {**ITEM, "total": float("inf")}, {**ITEM, "name": ""}))
    assert items == [{
        "id": "12", "name": "A_B_名", "path": ITEM["path"], "state": "active",
        "received": 2**63 + 21, "total": 2**64 - 1, "mime": "text/plain",
        "can-pause": True, "can-resume": False, "can-cancel": False,
    }]
    browser_for = host["browser_for"]
    assert browser_for([], "org.mozilla.firefox") == ("Firefox", ".part")
    assert browser_for(["/path/manifest.json", "andromeda-stash@kentallenduke.github.io"], None) == ("Firefox", ".part")
    assert browser_for([], "org.chromium.Chromium") == ("Chromium", ".crdownload")
    assert browser_for(["/path/manifest.json", "addon@example.test"], None) == ("Browser", ".part")
    assert browser_for(["chrome-extension://example/"], None) == ("Browser", ".crdownload")


def check_sources():
    class InspectSource(Exception):
        pass

    def inspect(_bus, source, label, suffix, _owner):
        assert (source, label, suffix) == (expected, browser, extension)
        raise InspectSource

    run = host["run"]
    for app, browser, extension, mode in (
        (None, "Firefox", ".part", "host"),
        ("org.mozilla.firefox", "Firefox", ".part", "flatpak"),
        ("org.chromium.Chromium", "Chromium", ".crdownload", "flatpak"),
        ("com.brave.Browser", "Brave", ".crdownload", "flatpak"),
        ("com.microsoft.Edge", "Edge", ".crdownload", "flatpak"),
        ("com.vivaldi.Vivaldi", "Vivaldi", ".crdownload", "flatpak"),
        ("com.google.Chrome", "Chrome", ".crdownload", "flatpak"),
    ):
        expected = f"{browser}:{mode}:{os.getpid()}"
        args = [str(HOST), "/path/manifest.json", "andromeda-stash@kentallenduke.github.io"] if not app else [str(HOST)]
        with patch.dict(os.environ, {"FLATPAK_ID": app} if app else {}, clear=True), patch.object(sys, "argv", args), \
                patch.object(bus.Bus, "connect") as connect, patch.dict(run.__globals__, {"StashHost": inspect}):
            connect.return_value.request.return_value = (":1.1",)
            fails(InspectSource, run)


def decode(frame):
    reader = bus.MessageReader()
    reader.buffer.extend(frame)
    message = reader.pop()
    assert message is not None and not reader.buffer
    return message


def check_wire():
    fields = dict(destination=BUS_NAME, path=PATH, interface=INTERFACE, member="SetDownloads")
    items = host["validate_downloads"](snapshot(ITEM))
    for downloads in ([], [{}, *items, {"id": "あ", "received": 2**64 - 1, "can-cancel": True}]):
        args = (SOURCE, downloads)
        frame = bus.encode_message(bus.CALL, 42, fields, "saa{sv}", args, bus.NO_AUTO_START)
        assert frame[:4] == b"l\x01\x02\x01"
        reader = bus.MessageReader()
        for offset in range(len(frame) - 1):
            reader.buffer.extend(frame[offset:offset + 1])
            assert reader.pop() is None
        reader.buffer.extend(frame[-1:] + frame)
        for _ in range(2):
            message = reader.pop()
            assert (message.kind, message.serial, message.args) == (bus.CALL, 42, args)
            assert message.fields == {**fields, "signature": "saa{sv}"}
        assert reader.pop() is None

    error = "org.freedesktop.DBus.Error.AccessDenied"
    reply = bus.encode_message(bus.ERROR, 90, {"reply_serial": 42, "error": error}, "s", ("Blocked",))
    assert decode(reply).fields["error"] == error

    # A future header field containing a variant of type (ut), followed by REPLY_SERIAL.
    unknown = b"\x63\x04(ut)\0\0" + struct.pack("<I4xQ", 3, 2**63)
    reply_serial = b"\x05\x01u\0" + struct.pack("<I", 42)
    frame = struct.pack("<cBBBIII", b"l", bus.RETURN, 0, 1, 0, 99, len(unknown + reply_serial))
    assert decode(frame + unknown + reply_serial).fields == {"reply_serial": 42}

    big_endian = struct.pack(">cBBBIII", b"B", bus.RETURN, 0, 1, 0, 99, 8)
    assert decode(big_endian + b"\x05\x01u\0" + struct.pack(">I", 42)).fields == {"reply_serial": 42}

    valid = bus.encode_message(bus.RETURN, 3, {"reply_serial": 1}, "s", ("abc",))
    invalid = (
        b"x" + valid[1:], valid[:3] + b"\x02" + valid[4:],
        valid[:8] + b"\0" * 4 + valid[12:],
        valid[:4] + struct.pack("<I", bus.MAX_MESSAGE) + valid[8:],
        valid[:-1] + b"x", valid[:-4] + b"\xffbc\0",
        bus.encode_message(bus.RETURN, 3, {}),
        valid[:18] + b"s" + valid[19:],  # REPLY_SERIAL with the wrong variant type.
        valid[:25] + b"\x02??" + valid[28:],  # Invalid body signature header.
    )
    for frame in invalid:
        reader = bus.MessageReader()
        reader.buffer.extend(frame)
        fails(ValueError, reader.pop)


def check_auth_and_replies():
    class SocketPairEnd:
        def __init__(self, sock):
            self.sock = sock

        def __getattr__(self, name):
            return getattr(self.sock, name)

        def sendall(self, data):
            # The sandbox allows writes to an existing socketpair via write(2).
            assert os.write(self.sock.fileno(), data) == len(data)

    for response in (b"OK " + b"1" * 32 + b"\r\n", b"REJECTED EXTERNAL\r\n"):
        client, server = socket.socketpair()
        with client, server:
            server.settimeout(2)
            SocketPairEnd(server).sendall(response)
            if response.startswith(b"OK "):
                bus.authenticate(SocketPairEnd(client))
                suffix = b"BEGIN\r\n"
            else:
                fails(ValueError, bus.authenticate, SocketPairEnd(client))
                suffix = b""
            expected = b"\0AUTH EXTERNAL " + str(os.getuid()).encode().hex().encode() + b"\r\n" + suffix
            with server.makefile("rb") as stream:
                assert stream.read(len(expected)) == expected

    client, server = socket.socketpair()
    with client, server:
        SocketPairEnd(server).sendall(bus.encode_message(bus.RETURN, 1, {"reply_serial": 8}))
        SocketPairEnd(server).sendall(bus.encode_message(bus.ERROR, 2, {"reply_serial": 1, "error": host["NO_OWNER"]}))
        assert fails(bus.BusError, bus.Bus(SocketPairEnd(client)).request, "GetNameOwner", "s", (BUS_NAME,)) == host["NO_OWNER"]


def owner_change(old, new):
    return bus.Message(bus.SIGNAL, 1, {
        "sender": bus.BUS, "path": bus.BUS_PATH, "interface": bus.BUS,
        "member": "NameOwnerChanged", "signature": "sss",
    }, (BUS_NAME, old, new))


def error_reply(serial, name):
    return bus.Message(bus.ERROR, 100 + serial, {"reply_serial": serial, "error": f"{bus.BUS}.Error.{name}"}, ())


def check_pacing_and_replay():
    now = 0
    calls = []
    output = []

    class FakeBus:
        def call(self, destination, path, interface, method, signature, args, flags):
            assert (destination, path, interface, method, signature, flags) == (
                BUS_NAME, PATH, INTERFACE, "SetDownloads", "saa{sv}", bus.NO_AUTO_START)
            assert args[0] == SOURCE
            calls.append((now, args[1]))
            return len(calls)

    stash = host["StashHost"](FakeBus(), SOURCE, "Firefox", ".part", "", lambda: now, output.append)
    stash.handle(owner_change("", ":1.1"))

    def reply(serial):
        stash.handle(bus.Message(bus.RETURN, 100 + serial, {"reply_serial": serial}, ()))

    stash.queue([{"id": "1"}])
    stash.pump()
    stash.queue([{"id": "2"}])
    stash.queue([{"id": "3", "state": "paused"}])
    reply(1)
    for now in (0.1, 0.249):
        assert stash.pump() > 0 and len(calls) == 1
    now = 0.25
    stash.pump()
    assert calls == [(0, [{"id": "1", "origin": "Firefox", "partial-suffix": ".part"}]),
                     (0.25, [{"id": "3", "state": "paused", "origin": "Firefox", "partial-suffix": ".part"}])]

    now = 0.5
    stash.handle(owner_change(":1.1", ""))
    stash.handle(owner_change("", ":1.2"))
    reply(1)
    assert stash.pump() > 0 and len(calls) == 2  # Previous serial did not release the in-flight call.
    stash.handle(error_reply(2, "NameHasNoOwner"))
    stash.pump()
    assert calls[-1] == (0.5, calls[1][1])
    reply(3)
    stash.handle(owner_change(":1.2", ":1.2"))
    assert stash.pump() is None

    stash.handle(owner_change(":1.2", ""))
    now = 0.75
    stash.queue([{"id": "4"}])
    assert stash.pump() is None  # Keep the newest state during the owner gap.
    stash.handle(owner_change("", ":1.3"))
    stash.pump()
    assert calls[-1][0] == 0.75 and calls[-1][1][0]["id"] == "4"
    stash.handle(owner_change(":1.3", ""))
    stash.handle(error_reply(4, "ServiceUnknown"))
    stash.queue([{"id": "5"}])
    now = 1
    assert stash.pump() is None and len(calls) == 4
    stash.handle(owner_change("", ":1.4"))
    stash.pump()
    assert calls[-1][0] == 1 and calls[-1][1][0]["id"] == "5"
    reply(5)
    stash.finish()
    now = 1.249
    assert stash.pump() > 0 and len(calls) == 5
    now = 1.25
    stash.pump()
    assert calls[-1] == (1.25, [])
    reply(6)
    assert stash.done()

    fields = dict(sender=":1.4", path=PATH, interface=INTERFACE, member="DownloadAction", signature="sss")
    for changes, args in (
        ({"sender": ":1.2"}, (SOURCE, "12", "cancel")),
        ({"path": "/wrong"}, (SOURCE, "12", "cancel")),
        ({}, ("Foreign", "12", "cancel")), ({}, (SOURCE, "12b", "cancel")),
        ({}, (SOURCE, "１２", "cancel")), ({}, (SOURCE, "12", "open")),
        ({}, (SOURCE, "12", "cancel")),
    ):
        stash.handle(bus.Message(bus.SIGNAL, 9, {**fields, **changes}, args))
    assert output == [{"type": "action", "id": "12", "action": "cancel"}]

    fresh = host["StashHost"](FakeBus(), SOURCE, "Firefox", ".part", "", lambda: now, output.append)
    fresh.queue([{"id": "1"}])
    fresh.pump()
    fresh.handle(bus.Message(bus.RETURN, 100, {"reply_serial": len(calls)}, ()))
    assert fresh.had_owner  # A successful call counts even before the owner signal arrives.

    for error, initial_owner in (("ServiceUnknown", ""), ("NameHasNoOwner", ""), ("AccessDenied", ":1.3")):
        fresh = host["StashHost"](FakeBus(), SOURCE, "Firefox", ".part", initial_owner, lambda: now, output.append)
        fresh.queue([{"id": "1"}])
        fresh.pump()
        message = error_reply(len(calls), error)
        assert fails(bus.BusError, fresh.handle, message) == message.fields["error"]


def check_theme():
    parse = host["parse_theme"]
    light = {"dark": False, "colors": {key: "#112233" for key in sorted(host["THEME_KEYS"])}}
    dark = {"dark": True, "colors": {key: "#abcdef" for key in sorted(host["THEME_KEYS"])}}
    light_text = json.dumps(light)
    dark_text = json.dumps(dark)
    assert parse(light_text) == light
    assert parse(dark_text) == dark
    assert parse(json.dumps({"dark": False, "colors": {"frame": "#AaBbCc"}})) == {
        "dark": False, "colors": {"frame": "#AaBbCc"}}
    small = json.dumps({"dark": False, "colors": {"frame": "#112233"}})
    assert parse(small + " " * (8192 - len(small))) == {"dark": False, "colors": {"frame": "#112233"}}
    for invalid in (
        "", None, "null", "{", "[]",
        small + " " * (8193 - len(small)),
        json.dumps({"dark": 1, "colors": {"frame": "#112233"}}),
        json.dumps({"dark": "true", "colors": {"frame": "#112233"}}),
        json.dumps({"dark": False, "colors": {}}),
        json.dumps({"dark": False, "colors": {"frame": "#112233"}, "extra": 1}),
        json.dumps({"dark": False, "colors": {"unknown_key": "#112233"}}),
        json.dumps({"dark": False, "colors": {"frame": "#123"}}),
        json.dumps({"dark": False, "colors": {"frame": "#11223344"}}),
        json.dumps({"dark": False, "colors": {"frame": "rgb(1, 2, 3)"}}),
        json.dumps({"dark": False, "colors": {"frame": "#112233\n"}}),
        json.dumps({"dark": False, "colors": {"frame": 123}}),
    ):
        assert parse(invalid) is None, f"parse_theme accepted {invalid!r}"

    now = 0.0
    calls = []
    requests = []
    output = []

    class FakeBus:
        def request(self, member, signature="", args=(), reply_signature=""):
            requests.append((member, signature, args, reply_signature))
            return ()

        def call(self, destination, path, interface, method, signature, args, flags):
            calls.append((now, destination, path, interface, method, signature, args, flags))
            return len(calls)

    stash = host["StashHost"](FakeBus(), SOURCE, "Firefox", ".part", ":1.1", lambda: now, output.append)
    stash.subscribe_theme()
    assert requests == [("AddMatch", "s", (host["THEME_MATCH"],), "")]
    timeout = stash.pump()
    assert timeout == 5
    assert calls == [(0.0, BUS_NAME, PATH, INTERFACE, "GetTheme", "", (), bus.NO_AUTO_START)]
    assert stash.theme_serial == 1 and stash.serial is None

    stash.handle(bus.Message(bus.RETURN, 10, {"reply_serial": 1, "signature": "s"}, (light_text,)))
    assert output == [{"type": "theme", "theme": light}]
    assert stash.pump() is None  # Idle theme host blocks in select() with no timeout.

    def theme_signal(text, sender=":1.1", path=PATH, interface=INTERFACE):
        stash.handle(bus.Message(bus.SIGNAL, 20, {
            "sender": sender, "path": path, "interface": interface,
            "member": "ThemeChanged", "signature": "s",
        }, (text,)))

    theme_signal(light_text)  # Unchanged theme is not written twice.
    assert len(output) == 1
    theme_signal(dark_text, sender=":1.99")  # Wrong sender ignored.
    theme_signal(dark_text, path="/wrong")
    theme_signal(dark_text, interface="org.example.Other")
    assert len(output) == 1
    theme_signal(dark_text)
    assert output[-1] == {"type": "theme", "theme": dark}
    theme_signal("not json")
    assert output[-1] == {"type": "theme", "theme": None}
    theme_signal("")  # Already null, not written twice.
    assert len(output) == 3

    theme_signal(light_text)
    assert output[-1] == {"type": "theme", "theme": light}
    stash.handle(owner_change(":1.1", ""))
    assert output[-1] == {"type": "theme", "theme": None}
    assert stash.pump() is None

    stash.handle(owner_change("", ":1.2"))
    assert stash.pump() == 5
    assert len(calls) == 2 and calls[-1][4] == "GetTheme"
    stash.handle(bus.Message(bus.RETURN, 11, {"reply_serial": 2, "signature": "s"}, (dark_text,)))
    assert output[-1] == {"type": "theme", "theme": dark}
    assert stash.pump() is None

    # Error reply counts as null.
    stash.handle(owner_change(":1.2", ":1.3"))
    stash.pump()
    assert len(calls) == 3
    stash.handle(error_reply(3, "Failed"))
    assert output[-1] == {"type": "theme", "theme": None}

    # 5 s timeout counts as null.
    stash.handle(owner_change(":1.3", ":1.4"))
    stash.pump()
    assert len(calls) == 4
    stash.handle(bus.Message(bus.RETURN, 12, {"reply_serial": 4, "signature": "s"}, (light_text,)))
    assert output[-1] == {"type": "theme", "theme": light}
    stash.handle(owner_change(":1.4", ":1.5"))
    stash.pump()
    now = 4.999
    assert stash.pump() > 0
    now = 5.0
    assert stash.pump() is None
    assert output[-1] == {"type": "theme", "theme": None}

    # EOF exits immediately with no SetDownloads call.
    stash.queue([{"id": "1"}])
    stash.finish()
    assert stash.pump() is None
    assert stash.done()
    assert all(call[4] == "GetTheme" for call in calls)

    # UNAVAILABLE errors keep today's handling.
    for error, initial_owner in (("ServiceUnknown", ""), ("NameHasNoOwner", ""), ("AccessDenied", ":1.3")):
        fresh = host["StashHost"](FakeBus(), SOURCE, "Firefox", ".part", initial_owner, lambda: now, output.append)
        fresh.subscribe_theme()
        fresh.pump()
        message = error_reply(len(calls), error)
        assert fails(bus.BusError, fresh.handle, message) == message.fields["error"]


def next_snapshot(owner):
    while True:
        message = owner.reader.pop()
        if message is None:
            owner.receive()
        elif message.kind == bus.CALL:
            assert message.fields["member"] == "SetDownloads"
            return message


def reply_to(owner, message):
    owner.send(bus.RETURN, {"destination": message.fields["sender"], "reply_serial": message.serial})


def check_system_replay(address):
    owner = bus.Bus.connect(address)
    successor = bus.Bus.connect(address)
    with owner.sock, successor.sock:
        assert owner.request("RequestName", "su", (BUS_NAME, 0), reply_signature="u") == (1,)
        env = {**os.environ, "DBUS_SESSION_BUS_ADDRESS": address}
        with subprocess.Popen(["gjs", "-m", str(ROOT / "stash-browser-host.js")], env=env,
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE) as native:
            try:
                native.stdin.write(host["encode_frame"](snapshot({**ITEM, "received": 1, "total": 10})))
                native.stdin.flush()
                reply_to(owner, next_snapshot(owner))

                native.stdin.write(host["encode_frame"](snapshot({**ITEM, "received": 2, "total": 10})))
                native.stdin.flush()
                missed = next_snapshot(owner)
                sender = missed.fields["sender"]
                assert owner.request("ReleaseName", "s", (BUS_NAME,), reply_signature="u") == (1,)
                owner.send(bus.ERROR, dict(destination=sender, reply_serial=missed.serial,
                                           error=f"{bus.BUS}.Error.ServiceUnknown"), "s", ("No Stash owner",))
                assert successor.request("RequestName", "su", (BUS_NAME, 0), reply_signature="u") == (1,)
                replayed = next_snapshot(successor)
                assert replayed.fields["sender"] == sender and replayed.args == missed.args
                reply_to(successor, replayed)

                native.stdin.close()
                cleared = next_snapshot(successor)
                assert cleared.args == (missed.args[0], [])
                reply_to(successor, cleared)
                assert native.wait(timeout=4) == 0
                assert native.stdout.read() == b""
            finally:
                if native.poll() is None:
                    native.kill()


def next_call(owner, expected_member):
    while True:
        message = owner.reader.pop()
        if message is None:
            owner.receive()
        elif message.kind == bus.CALL:
            assert message.fields["member"] == expected_member, message.fields["member"]
            return message


def read_native_frame(stream):
    assert select.select([stream], [], [], 4)[0], "No native frame received"
    header = stream.read(4)
    assert len(header) == 4, "Truncated native header"
    size, = struct.unpack("<I", header)
    payload = stream.read(size)
    assert len(payload) == size, "Truncated native payload"
    return json.loads(payload.decode("utf-8"))


def check_live_theme(address, command):
    light = {"dark": False, "colors": {"frame": "#112233", "toolbar": "#223344"}}
    dark = {"dark": True, "colors": {"frame": "#010203", "toolbar": "#040506"}}
    owner = bus.Bus.connect(address)
    successor = bus.Bus.connect(address)
    impostor = bus.Bus.connect(address)
    with owner.sock, successor.sock, impostor.sock:
        env = {**os.environ, "DBUS_SESSION_BUS_ADDRESS": address, "FLATPAK_ID": "org.mozilla.firefox"}
        # Without an owner, theme-subscribe reports unavailable and exits.
        with subprocess.Popen(command, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE) as native:
            try:
                native.stdin.write(host["encode_frame"]({"type": "theme-subscribe"}))
                native.stdin.flush()
                assert read_native_frame(native.stdout) == {"type": "unavailable"}
                assert native.wait(timeout=4) == 0
            finally:
                if native.poll() is None:
                    native.kill()

        assert owner.request("RequestName", "su", (BUS_NAME, 0), reply_signature="u") == (1,)
        with subprocess.Popen(command, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE) as native:
            try:
                native.stdin.write(host["encode_frame"]({"type": "theme-subscribe"}))
                native.stdin.flush()
                call = next_call(owner, "GetTheme")
                owner.send(bus.RETURN, {"destination": call.fields["sender"], "reply_serial": call.serial},
                           "s", (json.dumps(light),))
                assert read_native_frame(native.stdout) == {"type": "theme", "theme": light}

                impostor.send(bus.SIGNAL, dict(path=PATH, interface=INTERFACE, member="ThemeChanged"),
                              "s", (json.dumps({"dark": True, "colors": {"frame": "#ff0000"}}),))
                owner.send(bus.SIGNAL, dict(path=PATH, interface=INTERFACE, member="ThemeChanged"),
                           "s", (json.dumps(dark),))
                assert read_native_frame(native.stdout) == {"type": "theme", "theme": dark}

                # Bad payloads become null; repeated bad payloads are deduplicated.
                owner.send(bus.SIGNAL, dict(path=PATH, interface=INTERFACE, member="ThemeChanged"),
                           "s", (json.dumps({"dark": False, "colors": {"unknown": "#112233"}}),))
                assert read_native_frame(native.stdout) == {"type": "theme", "theme": None}
                owner.send(bus.SIGNAL, dict(path=PATH, interface=INTERFACE, member="ThemeChanged"),
                           "s", ("not json",))
                owner.send(bus.SIGNAL, dict(path=PATH, interface=INTERFACE, member="ThemeChanged"),
                           "s", (json.dumps(light) + " " * 9000,))
                owner.send(bus.SIGNAL, dict(path=PATH, interface=INTERFACE, member="ThemeChanged"),
                           "s", (json.dumps(dark),))
                assert read_native_frame(native.stdout) == {"type": "theme", "theme": dark}

                assert owner.request("ReleaseName", "s", (BUS_NAME,), reply_signature="u") == (1,)
                assert read_native_frame(native.stdout) == {"type": "theme", "theme": None}

                assert successor.request("RequestName", "su", (BUS_NAME, 0), reply_signature="u") == (1,)
                call = next_call(successor, "GetTheme")
                successor.send(bus.RETURN, {"destination": call.fields["sender"], "reply_serial": call.serial},
                               "s", (json.dumps(light),))
                assert read_native_frame(native.stdout) == {"type": "theme", "theme": light}

                native.stdin.close()
                assert native.wait(timeout=4) == 0
                assert native.stdout.read() == b""
                assert not select.select([successor.sock], [], [], 0.1)[0], "Theme host called bus on EOF"
            finally:
                if native.poll() is None:
                    native.kill()
        assert successor.request("ReleaseName", "s", (BUS_NAME,), reply_signature="u") == (1,)


def check_live():
    daemon = shutil.which("dbus-daemon")
    if not daemon:
        print("SKIP: live sandbox host test (dbus-daemon is not on PATH)")
        return
    # Keep the Unix socket path short regardless of the checkout or TMPDIR.
    with tempfile.TemporaryDirectory(prefix="stash-bus-", dir="/tmp") as directory:
        with subprocess.Popen([daemon, "--session", "--nofork", f"--address=unix:path={directory}/bus",
                               "--print-address=1"], stdout=subprocess.PIPE, stderr=subprocess.PIPE) as process:
            try:
                assert select.select([process.stdout], [], [], 4)[0], "Private bus did not start"
                address = process.stdout.readline().decode().strip()
                if not address:
                    process.wait(timeout=2)
                    error = process.stderr.read().decode().strip()
                    if "Failed to bind socket" in error and (
                            "Operation not permitted" in error or "Permission denied" in error):
                        print(f"SKIP: live sandbox host test ({error})")
                        return
                    raise AssertionError(error)

                owner = bus.Bus.connect(address)
                with owner.sock:
                    assert owner.request("RequestName", "su", (BUS_NAME, 0), reply_signature="u") == (1,)
                    env = {**os.environ, "DBUS_SESSION_BUS_ADDRESS": address, "FLATPAK_ID": "org.mozilla.firefox"}
                    with subprocess.Popen([sys.executable, "-I", "-B", str(HOST)], env=env, stdin=subprocess.PIPE,
                                          stdout=subprocess.PIPE) as native:
                        try:
                            native.stdin.write(host["encode_frame"](snapshot(ITEM)))
                            native.stdin.flush()
                            received = next_snapshot(owner)
                            source, items = received.args
                            sender = received.fields["sender"]
                            assert source == f"Firefox:flatpak:{native.pid}"
                            assert items == [{**host["validate_downloads"](snapshot(ITEM))[0],
                                              "origin": "Firefox", "partial-suffix": ".part"}]
                            reply_to(owner, received)
                            assert owner.request("GetNameOwner", "s", (sender,), reply_signature="s") == (sender,)

                            owner.send(bus.SIGNAL, dict(destination=sender, path=PATH, interface=INTERFACE,
                                                        member="DownloadAction"), "sss", (source, "12", "cancel"))
                            expected = host["encode_frame"]({"type": "action", "id": "12", "action": "cancel"})
                            assert select.select([native.stdout], [], [], 4)[0], "No native action received"
                            assert os.read(native.stdout.fileno(), len(expected) + 1) == expected

                            native.stdin.close()
                            cleared = next_snapshot(owner)
                            assert cleared.fields["sender"] == sender and cleared.args == (source, [])
                            reply_to(owner, cleared)
                            assert native.wait(timeout=4) == 0
                            assert native.stdout.read() == b""
                        finally:
                            if native.poll() is None:
                                native.kill()
                check_system_replay(address)
                check_live_theme(address, [sys.executable, "-I", "-B", str(HOST)])
                check_live_theme(address, ["gjs", "-m", str(ROOT / "stash-browser-host.js")])
            finally:
                if process.poll() is None:
                    process.terminate()
    print("Live sandbox host snapshot and unicast action, and system host replay passed")


check_framing()
check_validation()
check_sources()
check_wire()
check_auth_and_replies()
check_pacing_and_replay()
check_theme()
check_live()
print("Sandbox host framing, D-Bus wire protocol, pacing, and replay checks passed.")
