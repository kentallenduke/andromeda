#!/usr/bin/env python3
"""Launch private Connect test buses and clean up their process groups."""
import argparse
from contextlib import ExitStack
import os
from pathlib import Path
import re
import select
import signal
import subprocess
import sys
import tempfile
import time
from urllib.parse import quote
from xml.sax.saxutils import escape


SYSTEM_SESSION_SERVICE_DIRS = (
    Path('/usr/local/share/dbus-1/services'),
    Path('/usr/share/dbus-1/services'),
)


def start_session_bus(fixture, name, env=None):
    fixture = fixture.resolve()
    fixture.mkdir(parents=True, exist_ok=True)
    # The standard session search path includes the developer's user services.
    # Session service filenames can differ from their advertised bus names.
    for directory in SYSTEM_SESSION_SERVICE_DIRS:
        for service in directory.glob('*.service'):
            if not service.is_file():
                continue
            if service.name.startswith('org.gnome.Andromeda.') or re.search(
                    rb'^[ \t]*(Name[ \t]*=[ \t]*org\.gnome\.Andromeda\.|Exec[ \t]*=.*\bandromeda-connectd\b)',
                    service.read_bytes(), re.MULTILINE):
                raise RuntimeError(f'Andromeda activation file in system service directory: {service}')
    services = tempfile.mkdtemp(prefix=name + '-services-', dir=fixture)
    service_config = '\n'.join(f'  <servicedir>{escape(str(directory))}</servicedir>'
                              for directory in (services, *SYSTEM_SESSION_SERVICE_DIRS))
    config = fixture / (name + '.conf')
    config.write_text(f'''<busconfig>
  <type>session</type>
  <listen>unix:tmpdir={quote(str(fixture))}</listen>
  <auth>EXTERNAL</auth>
{service_config}
  <policy context="default">
    <allow send_destination="*"/>
    <allow receive_sender="*"/>
    <allow own="*"/>
  </policy>
</busconfig>
''', encoding='utf-8')
    log = fixture / (name + '.log')
    with log.open('w', encoding='utf-8') as output:
        process = subprocess.Popen(['dbus-daemon', '--config-file=' + str(config), '--nofork',
            '--print-address=1'], stdout=subprocess.PIPE, stderr=output, text=True,
            env=env, start_new_session=True)
    try:
        with process.stdout as addresses:
            if select.select([addresses], [], [], 5)[0]:
                address = addresses.readline().strip()
                if address.startswith('unix:'):
                    return process, address
        raise RuntimeError(f'{name} did not print a bus address\n{log.read_text()}')
    except BaseException:
        stop_group(process)
        raise


def stop_group(process, seconds=4):
    # Descendants such as D-Bus activation children can outlive the group leader.
    def send(sig):
        try:
            os.killpg(process.pid, sig)
        except ProcessLookupError:
            pass

    send(signal.SIGTERM)
    send(signal.SIGCONT)
    if process.returncode is None:
        # Keep the leader's PID reserved until after the last group signal.
        fd = os.pidfd_open(process.pid)
        try:
            select.select([fd], [], [], seconds)
        finally:
            os.close(fd)
    send(signal.SIGKILL)
    return process.wait(timeout=2)


def assert_no_bus_processes(addresses):
    # Compare socket endpoints because clients may omit the optional GUID.
    def endpoint(address):
        return address.partition(b',guid=')[0]

    sockets = {endpoint(os.fsencode(address)) for address in addresses}
    if not sockets:
        return
    deadline = time.monotonic() + 2
    while True:
        survivors = []
        for environ in Path('/proc').glob('[0-9]*/environ'):
            try:
                variables = environ.read_bytes().split(b'\0')
            except (FileNotFoundError, ProcessLookupError, PermissionError):
                continue
            for variable in variables:
                if not variable.startswith(b'DBUS_SESSION_BUS_ADDRESS='):
                    continue
                value = variable.split(b'=', 1)[1]
                if any(endpoint(address) in sockets for address in value.split(b';')):
                    survivors.append(environ.parent.name)
                    break
        if not survivors:
            return
        if time.monotonic() >= deadline:
            raise AssertionError(f'test session bus processes survived teardown: {", ".join(survivors)}')
        time.sleep(0.05)


def run_stage(fixture, command, phone=False):
    fixture = fixture.resolve()
    addresses = []
    interrupted = None

    def interrupt(signum, _frame):
        nonlocal interrupted
        interrupted = signum

    for signum in (signal.SIGTERM, signal.SIGINT):
        signal.signal(signum, interrupt)
    try:
        with ExitStack() as cleanup:
            def bus(name, bus_env=None):
                process, address = start_session_bus(fixture, name, bus_env)
                cleanup.callback(stop_group, process)
                addresses.append(address)
                return address

            env = dict(os.environ)
            for key in ('DBUS_SESSION_BUS_PID', 'DBUS_SESSION_BUS_WINDOWID',
                        'DBUS_STARTER_ADDRESS', 'DBUS_STARTER_BUS_TYPE'):
                env.pop(key, None)
            if phone:
                # Activated helpers inherit the bus environment. Use the same
                # fixture paths as the peers launched directly by the stage.
                def peer_env(peer):
                    home = fixture / (peer + '-home')
                    return dict(HOME=str(home), XDG_CONFIG_HOME=str(home / '.config'),
                        XDG_DATA_HOME=str(home / '.local/share'), XDG_CACHE_HOME=str(home / '.cache'),
                        XDG_RUNTIME_DIR=str(fixture / (peer + '-runtime')), PATH='/usr/bin:/bin',
                        DBUS_SYSTEM_BUS_ADDRESS='unix:path=' + quote(str(fixture / 'no-system-bus')),
                        LANG='C.UTF-8')

                env['DBUS_SESSION_BUS_ADDRESS'] = bus('connect-bus', peer_env('connect'))
                env['ANDROMEDA_TEST_PHONE_BUS_ADDRESS'] = bus('phone-bus',
                    dict(peer_env('phone'), PLASMA_PLATFORM='phone', QT_QPA_PLATFORM='offscreen'))
            else:
                env['DBUS_SESSION_BUS_ADDRESS'] = bus('connect-bus')
            if interrupted is not None:
                return 128 + interrupted
            stage = subprocess.Popen(command, env=env, start_new_session=True)
            try:
                while interrupted is None and not os.waitid(os.P_PID, stage.pid,
                        os.WEXITED | os.WNOHANG | os.WNOWAIT):
                    time.sleep(0.05)
            finally:
                status = stop_group(stage, seconds=20)
            if interrupted is not None:
                return 128 + interrupted
            return status if status >= 0 else 128 - status
    finally:
        assert_no_bus_processes(addresses)


def terminate_pids(pids, seconds=3):
    # pidfds prevent PID reuse races and report exit even for reparented zombies.
    handles = {}
    poller = select.poll()
    try:
        for pid in set(pids) - {os.getpid()}:
            if pid <= 1:
                continue
            try:
                fd = os.pidfd_open(pid)
            except ProcessLookupError:
                continue
            handles[fd] = pid
            poller.register(fd, select.POLLIN)
            for sig in (signal.SIGTERM, signal.SIGCONT):
                try:
                    signal.pidfd_send_signal(fd, sig)
                except ProcessLookupError:
                    pass
        deadline = time.monotonic() + seconds
        while handles:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
            for fd, _event in poller.poll(max(1, int(remaining * 1000))):
                poller.unregister(fd)
                os.close(fd)
                del handles[fd]
        for fd in handles:
            try:
                signal.pidfd_send_signal(fd, signal.SIGKILL)
            except ProcessLookupError:
                pass
        deadline = time.monotonic() + 2
        while handles and time.monotonic() < deadline:
            for fd, _event in poller.poll(100):
                poller.unregister(fd)
                os.close(fd)
                del handles[fd]
        if handles:
            raise RuntimeError(f'fixture processes did not exit: {list(handles.values())}')
    finally:
        for fd in handles:
            os.close(fd)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--phone', action='store_true')
    parser.add_argument('--pid', action='append', type=int, default=[])
    parser.add_argument('fixture', type=Path, nargs='?')
    parser.add_argument('command', nargs=argparse.REMAINDER)
    args = parser.parse_args()
    if args.pid:
        terminate_pids(args.pid)
        return
    if not args.fixture or not args.command:
        parser.error('a fixture directory and stage command are required')
    sys.exit(run_stage(args.fixture, args.command, args.phone))


if __name__ == '__main__':
    main()
