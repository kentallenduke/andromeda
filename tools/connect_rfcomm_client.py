#!/usr/bin/env python3
"""Test-only relay from the direct dial stand-in to a TCP receiver."""
import socket
import threading

from connect_rfcomm_relay import RfcommRelay


class DialListener:
    def __init__(self, path):
        self.path = path
        self.socket = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.socket.bind(str(path))
        self.socket.listen()
        self.socket.setblocking(False)

    def accept(self):
        try:
            return self.socket.accept()[0]
        except BlockingIOError:
            return None

    def close(self):
        self.socket.close()
        self.path.unlink(missing_ok=True)


class OutgoingRelay:
    def __init__(self, remote, port, address='127.0.0.1', bytes_per_second=None):
        self.remote = remote
        self.peer = socket.create_connection((address, port), timeout=20)
        self.remote.settimeout(20)
        self.threads = []
        for source, destination in [(self.remote, self.peer), (self.peer, self.remote)]:
            rate = bytes_per_second if source is self.remote else None
            thread = threading.Thread(target=RfcommRelay._copy, args=(source, destination, rate), daemon=True)
            self.threads.append(thread)
            thread.start()

    def close(self):
        for sock in (self.remote, self.peer):
            try:
                sock.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
            sock.close()
        for thread in self.threads:
            thread.join(1)
