#!/usr/bin/env python3
"""Test-only TCP relay to the socketpair fd injected by fake BlueZ."""
import socket
import threading
import time

from gi.repository import Gio, GLib


def inject(bus, suffix='rfcomm'):
    result, fds = bus.call_with_unix_fd_list_sync('org.bluez', '/',
        'org.andromeda.FakeBluez', 'InjectConnection', GLib.Variant('(s)', (suffix,)),
        GLib.VariantType.new('(h)'), Gio.DBusCallFlags.NO_AUTO_START, 4000, None, None)
    return socket.socket(fileno=fds.get(result.unpack()[0]))


class RfcommRelay:
    """The peer speaks TCP, but the daemon receives only the passed RFCOMM fd."""
    def __init__(self, remote, address='127.0.0.1'):
        self.remote = remote
        self.client = None
        self.listener = socket.socket()
        self.listener.bind((address, 0))
        self.listener.listen(1)
        self.listener.settimeout(15)
        self.port = self.listener.getsockname()[1]
        self.threads = []
        self.worker = threading.Thread(target=self._serve, daemon=True)
        self.worker.start()

    @staticmethod
    def _copy(source, destination, bytes_per_second=None):
        try:
            while True:
                data = source.recv(4096 if bytes_per_second else 64 * 1024)
                if not data:
                    break
                if bytes_per_second:
                    time.sleep(len(data) / bytes_per_second)
                destination.sendall(data)
        except OSError:
            pass
        finally:
            try:
                destination.shutdown(socket.SHUT_WR)
            except OSError:
                pass

    def _serve(self):
        try:
            self.client, _ = self.listener.accept()
            self.client.settimeout(20)
            self.remote.settimeout(20)
            for source, destination in [(self.client, self.remote), (self.remote, self.client)]:
                thread = threading.Thread(target=self._copy, args=(source, destination), daemon=True)
                self.threads.append(thread)
                thread.start()
            for thread in self.threads:
                thread.join(21)
        except OSError:
            pass

    def close(self):
        for sock in [self.listener, self.client, self.remote]:
            if sock is not None:
                try:
                    sock.shutdown(socket.SHUT_RDWR)
                except OSError:
                    pass
                sock.close()
        self.worker.join(1)
        for thread in self.threads:
            thread.join(1)
