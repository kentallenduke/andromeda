#!/usr/bin/python3 -I
# Andromeda Stash sandbox host

import json
import math
import os
import selectors
import struct
import sys
import time
import unicodedata

# Isolated mode omits the script directory from the import path.
sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
import stashbus

BUS_NAME = "io.github.kentallenduke.Andromeda.Stash"
INTERFACE = f"{BUS_NAME}1"
OBJECT_PATH = "/io/github/kentallenduke/Andromeda/Stash"
MAX_FRAME = 256 * 1024
MAX_ITEMS = 32
MAX_UINT64 = 2**64 - 1
NO_OWNER = f"{stashbus.BUS}.Error.NameHasNoOwner"
NO_OWNER_ERRORS = {NO_OWNER, f"{stashbus.BUS}.Error.ServiceUnknown"}
UNAVAILABLE = NO_OWNER_ERRORS | {f"{stashbus.BUS}.Error.AccessDenied"}
OWNER_MATCH = (f"type='signal',sender='{stashbus.BUS}',path='{stashbus.BUS_PATH}',"
               f"interface='{stashbus.BUS}',member='NameOwnerChanged',arg0='{BUS_NAME}'")
REPORTED = set()


def report(kind, error):
    if kind not in REPORTED:
        REPORTED.add(kind)
        print(f"Andromeda Stash: {kind}: {error}", file=sys.stderr)


def encode_frame(message):
    payload = json.dumps(message, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    if not 0 < len(payload) <= MAX_FRAME:
        raise ValueError("Invalid native message size")
    return struct.pack("<I", len(payload)) + payload


def reject_constant(value):
    raise ValueError(f"Invalid JSON number {value}")


class FrameDecoder:
    def __init__(self):
        self.buffer = bytearray()

    def push(self, data):
        self.buffer.extend(data)
        while len(self.buffer) >= 4:
            size, = struct.unpack_from("<I", self.buffer)
            if not 0 < size <= MAX_FRAME:
                raise ValueError("Invalid native message size")
            end = 4 + size
            if len(self.buffer) < end:
                break
            payload = self.buffer[4:end]
            del self.buffer[:end]
            yield json.loads(payload.decode("utf-8"), parse_constant=reject_constant)

    def finish(self):
        if self.buffer:
            raise ValueError("Truncated native message")


def without_controls(text):
    return "".join(char for char in text if unicodedata.category(char) != "Cc")


def byte_count(value):
    if type(value) not in (int, float) or value < 0 or (isinstance(value, float) and not math.isfinite(value)):
        return None
    return min(math.floor(value), MAX_UINT64)


def validate_downloads(message):
    if not isinstance(message, dict) or message.get("type") != "downloads" or not isinstance(message.get("items"), list):
        return None
    items = []
    for raw in message["items"][:MAX_ITEMS]:
        if not isinstance(raw, dict):
            continue
        item_id, name, path, mime = (raw.get(key, "") for key in ("id", "name", "path", "mime"))
        if not all(isinstance(value, str) for value in (item_id, name, path)):
            continue
        if not isinstance(mime, str):
            mime = ""
        if any(unicodedata.category(char) == "Cs" or char == "\0" for value in (item_id, name, path, mime) for char in value):
            continue
        name = without_controls(name)[:255].strip().replace("/", "_").replace("\\", "_")
        received, total = byte_count(raw.get("received")), byte_count(raw.get("total"))
        state = raw.get("state")
        if not (0 < len(item_id) <= 64 and name and (not path or path.startswith("/")) and len(path) <= 4096 and
                state in ("active", "paused", "done", "failed") and received is not None and total is not None):
            continue
        items.append({
            "id": item_id, "name": name, "path": path, "mime": mime, "state": state,
            "received": min(received, total) if total else received, "total": total,
            "can-pause": raw.get("canPause") is True,
            "can-resume": raw.get("canResume") is True,
            "can-cancel": raw.get("canCancel") is True,
        })
    return items


def browser_for(args, flatpak_id):
    if flatpak_id == "org.mozilla.firefox" or "andromeda-stash@kentallenduke.github.io" in args:
        return "Firefox", ".part"
    chromium = {
        "org.chromium.Chromium": "Chromium",
        "com.brave.Browser": "Brave",
        "com.microsoft.Edge": "Edge",
        "com.vivaldi.Vivaldi": "Vivaldi",
        "com.google.Chrome": "Chrome",
    }.get(flatpak_id)
    if chromium:
        return chromium, ".crdownload"
    if any(arg.startswith("chrome-extension://") for arg in args):
        return "Browser", ".crdownload"
    if any(arg.endswith(".json") and args[index + 1] for index, arg in enumerate(args[:-1])):
        return "Browser", ".part"
    return "Browser", ""


def write_message(message):
    sys.stdout.buffer.write(encode_frame(message))
    sys.stdout.buffer.flush()


class StashHost:
    def __init__(self, bus, source, label, suffix, owner, clock=time.monotonic, write=write_message):
        self.bus = bus
        self.source = source
        self.label = label
        self.suffix = suffix
        self.owner = owner
        self.had_owner = bool(owner)
        self.clock = clock
        self.write = write
        self.latest = None
        self.pending = False
        self.serial = None
        self.deadline = 0
        self.next_send = 0
        self.closing = False

    def queue(self, items):
        self.latest = items
        self.pending = True

    def finish(self):
        self.closing = True
        self.queue([])

    def handle(self, message):
        fields = message.fields
        if message.kind in (stashbus.RETURN, stashbus.ERROR) and fields["reply_serial"] == self.serial:
            self.serial = None
            if message.kind == stashbus.ERROR:
                error = fields["error"]
                if error in NO_OWNER_ERRORS and self.had_owner:
                    return  # NameOwnerChanged controls when to replay the latest snapshot.
                if error in UNAVAILABLE:
                    raise stashbus.BusError(error)
                report("sending download snapshots", error)
            elif fields.get("signature", ""):
                raise ValueError("Unexpected SetDownloads reply signature")
            else:
                self.had_owner = True
        elif message.kind == stashbus.SIGNAL and fields.get("signature") == "sss":
            route = (fields.get("sender"), fields["path"], fields["interface"], fields["member"])
            if route == (stashbus.BUS, stashbus.BUS_PATH, stashbus.BUS, "NameOwnerChanged"):
                name, _, owner = message.args
                if name == BUS_NAME:
                    if owner and owner != self.owner:
                        self.had_owner = True
                        self.pending = self.latest is not None
                    self.owner = owner
            elif self.owner and route == (self.owner, OBJECT_PATH, INTERFACE, "DownloadAction"):
                source, item_id, action = message.args
                if (source == self.source and 0 < len(item_id) <= 20 and item_id.isascii() and item_id.isdecimal()
                        and action in ("pause", "resume", "cancel")):
                    self.write({"type": "action", "id": item_id, "action": action})

    def pump(self):
        now = self.clock()
        if self.serial is not None:
            if now < self.deadline:
                return self.deadline - now
            self.serial = None
            report("sending download snapshots", "SetDownloads timed out")
        if not self.pending or (self.had_owner and not self.owner):
            return None
        if now < self.next_send:
            return self.next_send - now

        items = [{**item, "origin": self.label, "partial-suffix": self.suffix} for item in self.latest]
        self.serial = self.bus.call(BUS_NAME, OBJECT_PATH, INTERFACE, "SetDownloads",
                                    "saa{sv}", (self.source, items), stashbus.NO_AUTO_START)
        self.pending = False
        self.next_send = now + 0.25
        self.deadline = now + stashbus.TIMEOUT
        return max(0, self.deadline - self.clock())

    def done(self):
        return self.closing and self.serial is None and (not self.pending or not self.owner)


def run():
    flatpak_id = os.environ.get("FLATPAK_ID")
    label, suffix = browser_for(sys.argv[1:], flatpak_id)
    source = f"{label}:{'flatpak' if flatpak_id else 'host'}:{os.getpid()}"
    bus = stashbus.Bus.connect(os.environ.get("DBUS_SESSION_BUS_ADDRESS", ""))
    try:
        bus.request("AddMatch", "s", (OWNER_MATCH,))
        try:
            owner, = bus.request("GetNameOwner", "s", (BUS_NAME,), reply_signature="s")
        except stashbus.BusError as error:
            if str(error) != NO_OWNER:
                raise
            owner = ""
        host = StashHost(bus, source, label, suffix, owner)
        decoder = FrameDecoder()
        fd = sys.stdin.fileno()
        with selectors.SelectSelector() as selector:
            selector.register(fd, selectors.EVENT_READ)
            selector.register(bus.sock, selectors.EVENT_READ)
            while True:
                while (message := bus.reader.pop()) is not None:
                    host.handle(message)
                timeout = host.pump()
                if host.done():
                    return
                for key, _ in selector.select(timeout):
                    if key.fileobj == bus.sock:
                        bus.receive()
                        continue
                    try:
                        data = os.read(fd, 65536)
                        if data:
                            for message in decoder.push(data):
                                items = validate_downloads(message)
                                if items is not None:
                                    host.queue(items)
                            continue
                        decoder.finish()
                    except (OSError, ValueError, RecursionError) as error:
                        report("reading native messages", error)
                    selector.unregister(fd)
                    host.finish()
    finally:
        bus.sock.close()


if __name__ == "__main__":
    try:
        run()
    except stashbus.BusError as error:
        if str(error) in UNAVAILABLE:
            write_message({"type": "unavailable"})
        else:
            report("running the native host", error)
    except (OSError, EOFError, ValueError) as error:
        report("running the native host", error)
