#!/usr/bin/env python3
"""Exercise the packaged daemon's startup preflight against a private grant."""

import json
import os
from pathlib import Path
import subprocess
import sys
import time

import gi

gi.require_version('Gio', '2.0')
from gi.repository import Gio, GLib  # noqa: E402


def wait(process, log, marker):
    deadline = time.monotonic() + 8
    output = ''
    while time.monotonic() < deadline:
        output = log.read_text(encoding='utf-8')
        if marker in output:
            return
        if process.poll() is not None:
            break
        time.sleep(0.02)
    raise AssertionError(f'Missing {marker!r} in {log.name}: {output}')


def stop(process):
    if process.poll() is None:
        process.terminate()
    try:
        return process.wait(timeout=5)
    except subprocess.TimeoutExpired:
        process.kill()
        return process.wait(timeout=2)


def main():
    binary, temporary = map(Path, sys.argv[1:])
    shim = temporary / 'station.so'
    # Trigger the real startup cleanup probe without creating a host interface.
    subprocess.run(['cc', '-shared', '-fPIC', '-x', 'c', '-o', str(shim), '-'], check=True, text=True, input='''
#include <string.h>
unsigned int if_nametoindex(const char *name) {
    return strcmp(name, "aqsd0") == 0 ? 1 : 0;
}
''')
    bus_address = os.environ['DBUS_SESSION_BUS_ADDRESS']
    env = {**os.environ, 'DBUS_SYSTEM_BUS_ADDRESS': bus_address}
    for name in ('HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_RUNTIME_DIR'):
        directory = temporary / name
        directory.mkdir(mode=0o700)
        env[name] = str(directory)
    env.pop('JOURNAL_STREAM', None)
    log = temporary / 'wifi-direct-probe.jsonl'
    units_log = temporary / 'fake-units.log'
    daemon_log = temporary / 'connectd.log'

    script = Path(__file__).with_name('fake-wifi-direct-units.py')
    with units_log.open('w', encoding='utf-8') as output:
        units = subprocess.Popen([sys.executable, script, log, '--probe-only'], env=env,
                                 stdout=output, stderr=subprocess.STDOUT)
    try:
        wait(units, units_log, 'READY')
        # Prove the same bus actually grants authorization before the daemon runs.
        bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
        result = bus.call_sync('org.freedesktop.PolicyKit1', '/org/freedesktop/PolicyKit1/Authority',
                               'org.freedesktop.PolicyKit1.Authority', 'CheckAuthorization',
                               GLib.Variant('((sa{sv})sa{ss}us)', (
                                   ('system-bus-name', {'name': GLib.Variant('s', bus.get_unique_name())}),
                                   'io.github.kentallenduke.Andromeda.wifi-direct', {}, 0, '')),
                               None, Gio.DBusCallFlags.NO_AUTO_START, 3000, None)
        assert result.unpack() == ((True, False, {}),)
        assert 'Polkit-CheckAuthorization' in log.read_text(encoding='utf-8')
        log.write_text('', encoding='utf-8')

        with daemon_log.open('w', encoding='utf-8') as output:
            daemon = subprocess.Popen([binary], env={**env, 'LD_PRELOAD': str(shim)},
                                      stdout=output, stderr=subprocess.STDOUT)
        try:
            wait(daemon, daemon_log, 'Andromeda Connect ready')
        finally:
            assert stop(daemon) == 0, daemon_log.read_text(encoding='utf-8')
        methods = [json.loads(line) for line in log.read_text(encoding='utf-8').splitlines()]
        assert [entry['unit'] for entry in methods if entry['method'] == 'LoadUnit'] == [
            f'andromeda-wifi-direct-{verb}.service' for verb in ('add', 'del')], methods
        assert not any(entry['method'].startswith('Polkit-') for entry in methods), methods
    finally:
        stop(units)
    print('PASS: the packaged daemon ignores the private-bus Wi-Fi Direct grant')


if __name__ == '__main__':
    main()
