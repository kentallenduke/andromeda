#!/usr/bin/python3
"""Record Mutter's Sysprof marks on the current session bus."""

import argparse
import os
from pathlib import Path
import signal
import sys
import threading

import gi

gi.require_version('Gio', '2.0')
from gi.repository import Gio, GLib

SHELL = 'org.gnome.Shell'
PROFILER = 'org.gnome.Sysprof3.Profiler'
OBJECT_PATH = '/org/gnome/Sysprof3/Profiler'
TIMEOUT_MS = 5000


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    parser.add_argument('seconds', nargs='?', type=float)
    parser.add_argument('--until', type=Path, help='stop when this file appears')
    parser.add_argument('--ready', type=Path, help='touch this file after Start succeeds')
    args = parser.parse_args()
    if (args.seconds is None) == (args.until is None):
        parser.error('supply either seconds or --until FILE')

    stopping = threading.Event()
    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, lambda *_: stopping.set())
    bus = Gio.bus_get_sync(Gio.BusType.SESSION)
    fd_list = Gio.UnixFDList.new()
    fd = os.open(args.output, os.O_RDWR | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        index = fd_list.append(fd)
        bus.call_with_unix_fd_list_sync(
            SHELL, OBJECT_PATH, PROFILER, 'Start', GLib.Variant('(a{sv}h)', ({}, index)),
            None, Gio.DBusCallFlags.NO_AUTO_START, TIMEOUT_MS, fd_list, None)
    finally:
        os.close(fd)

    try:
        if args.ready:
            args.ready.touch()
        if args.until is None:
            print('recording', args.seconds, 's', flush=True)
            stopping.wait(args.seconds)
        else:
            print('recording until', args.until, 'appears', flush=True)
            while not args.until.exists() and not stopping.wait(0.05):
                pass
    finally:
        bus.call_sync(SHELL, OBJECT_PATH, PROFILER, 'Stop', None, None,
                      Gio.DBusCallFlags.NO_AUTO_START, TIMEOUT_MS, None)
    print('stopped', args.output.stat().st_size, 'bytes')


if __name__ == '__main__':
    try:
        main()
    except (GLib.Error, OSError) as error:
        sys.exit(str(error))
