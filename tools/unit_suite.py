"""Run the display-free unit suite, buffering each test until it finishes."""

import argparse
from contextlib import suppress
import ctypes
from glob import glob
import math
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import sys
from tempfile import TemporaryDirectory
import time


SLOW_TESTS = (
    'package-test.sh', 'helper-test.sh', 'dynamic-color-test.js', 'admin-helper-test.js', 'runner-test.py', 'focus-test.js',
    'greeter-user-test.js', 'update-worker-test.py', 'rambler-helper-test.py',
)
SERIAL = ()  # Checkout-relative paths for tests that need exclusive access.
SKIP_JS = {'setup-test.js', 'phone-shell-test.js'}
PYTHON_TESTS = (
    'check-browser-packages.py', 'browser-packages-test.py', 'fake-android-test.py', 'vision-device-test.py', 'vision-test.py',
    'motion/analyze-test.py', 'probe/runner-test.py', 'probe-sweep-test.py', 'stash-sandbox-host-test.py',
    'update-worker-test.py', 'admin-install-update-test.py', 'publish-dev-test.py',
    'release-stable-test.py', 'public-whats-new-test.py', 'promote-test.py', 'stock-check-test.py',
    'agents-report-test.py', 'agents-mcp-test.py', 'rambler-cleanup-test.py', 'rambler-helper-test.py', 'voice-helper-test.py',
    'model-server-helper-test.py', 'install-test.py', 'vm-kit-test.py', 'nautilus-menu-test.py',
)
# The helper and packaging tests stage installs without root. They ran only by hand and rotted twice
# (11-23, 12-08) before they joined the suite.
SHELL_TESTS = ('helper-test.sh', 'package-test.sh')
# Tests that take minutes even on an idle host get a longer budget, so a loaded host doesn't fail them.
SLOW_TEST_TIMEOUT_FACTOR = {'package-test.sh': 3, 'helper-test.sh': 4, 'performance-test.js': 2}
NODE_TEST = re.compile(rb'^const .*require\(|^import .*node:', re.MULTILINE)


def test_commands():
    publisher = Path('tools/publish-stash-crx.sh')
    yield publisher, ['bash', '-n', str(publisher)]
    # Includes rambler-session-test.js.
    for name in sorted(glob('tools/*-test.js')):
        test = Path(name)
        if test.name in SKIP_JS:
            continue
        if test.name == 'uninstall-test.js':
            yield test, ['tools/uninstall-test.sh']
        else:
            interpreter = ['node'] if NODE_TEST.search(test.read_bytes()) else ['gjs', '-m']
            yield test, [*interpreter, str(test)]
    for name in PYTHON_TESTS:
        test = Path('tools', name)
        if not test.is_file():
            print(f'SKIP: {test} is missing', flush=True)
            continue
        interpreter = ['python3', '-I', '-B'] if name in ('stash-sandbox-host-test.py', 'stock-check-test.py') else ['python3', '-B']
        yield test, [*interpreter, str(test)]
    for name in SHELL_TESTS:
        test = Path('tools', name)
        yield test, ['bash', str(test)]


def stop_jobs(processes):
    for process in processes:
        with suppress(ProcessLookupError):
            os.killpg(process.pid, signal.SIGTERM)
    deadline = time.monotonic() + 1
    while time.monotonic() < deadline and any(process.poll() is None for process in processes):
        time.sleep(0.02)
    for process in processes:
        with suppress(ProcessLookupError):
            os.killpg(process.pid, signal.SIGKILL)
        process.wait()

    # Some fixtures launch private sessions. Reap them after they are adopted.
    children = Path(f'/proc/self/task/{os.getpid()}/children')
    while True:
        try:
            pid, _ = os.waitpid(-1, os.WNOHANG)
        except ChildProcessError:
            return
        if pid == 0:
            for child in children.read_text().split():
                with suppress(ProcessLookupError):
                    os.kill(int(child), signal.SIGKILL)
            time.sleep(0.02)


def run_tests(batches, output, test_timeout):
    signum = None

    def interrupt(received, _frame):
        nonlocal signum
        if signum is None:
            signum = received

    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, interrupt)

    # PR_SET_CHILD_SUBREAPER keeps detached test fixtures in our process tree.
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.prctl(36, 1, 0, 0, 0) != 0:
        errno = ctypes.get_errno()
        raise OSError(errno, os.strerror(errno))

    passed = failed = 0
    running = {}
    try:
        for batch, limit in batches:
            pending = iter(batch)
            while signum is None:
                for _ in range(limit - len(running)):
                    if signum is not None:
                        break
                    job = next(pending, None)
                    if job is None:
                        break
                    test, command = job
                    log = output / f'{test.name}.log'
                    with log.open('wb') as stream:
                        try:
                            process = subprocess.Popen(command, stdout=stream, stderr=subprocess.STDOUT,
                                                       start_new_session=True)
                        except OSError as error:
                            stream.write(f'{error}\n'.encode())
                            process = None
                    running[test] = process, command, log, \
                        time.monotonic() + test_timeout * SLOW_TEST_TIMEOUT_FACTOR.get(test.name, 1)
                if not running:
                    break
                running_count = len(running)
                for test, (process, command, log, deadline) in list(running.items()):
                    status = process.poll() if process is not None else 1
                    timed_out = status is None and time.monotonic() >= deadline
                    if timed_out:
                        with suppress(ProcessLookupError):
                            os.killpg(process.pid, signal.SIGKILL)
                        status = process.wait()
                    if status is None:
                        continue
                    print(f'Running {" ".join(command)}', flush=True)
                    with log.open('rb') as stream:
                        shutil.copyfileobj(stream, sys.stdout.buffer)
                        if stream.tell():
                            stream.seek(-1, os.SEEK_END)
                            if stream.read(1) != b'\n':
                                sys.stdout.buffer.write(b'\n')
                    sys.stdout.flush()
                    log.unlink()
                    del running[test]
                    if status or timed_out:
                        failed += 1
                        budget = test_timeout * SLOW_TEST_TIMEOUT_FACTOR.get(test.name, 1)
                        suffix = f' (timed out after {budget:g}s)' if timed_out else ''
                        print(f'FAIL: {test}{suffix}', file=sys.stderr, flush=True)
                    else:
                        passed += 1
                if len(running) == running_count:
                    time.sleep(0.02)
    finally:
        stop_jobs([process for process, _, _, _ in running.values() if process is not None])
    return passed, failed, signum


def main():
    start = time.monotonic()
    parser = argparse.ArgumentParser(prog='run-unit-tests.sh')
    parser.add_argument('checkout', type=Path, nargs='?', default=Path(__file__).resolve().parents[1])
    options = parser.parse_args()
    try:
        jobs = int(os.environ['UNIT_JOBS']) if 'UNIT_JOBS' in os.environ else min(
            int(subprocess.check_output(['nproc'])), 12)
        if jobs < 1:
            raise ValueError
    except ValueError:
        parser.error('UNIT_JOBS must be a positive integer')
    try:
        test_timeout = float(os.environ.get('ANDROMEDA_TEST_TIMEOUT', '300'))
        if not math.isfinite(test_timeout) or test_timeout <= 0:
            raise ValueError
    except ValueError:
        parser.error('ANDROMEDA_TEST_TIMEOUT must be a positive number of seconds')
    if not (options.checkout / 'tools').is_dir():
        parser.error(f'{options.checkout} has no tools directory')
    os.chdir(options.checkout)
    os.environ['GSETTINGS_BACKEND'] = 'memory'
    # Tests never talk to the user's GVfs daemons (gvfsd-metadata wrote into a test's temp HOME during cleanup).
    os.environ['GIO_USE_VFS'] = 'local'
    # Nor to the real fwupd, not even to read. Firmware tests start their own fake.
    os.environ['FWUPD_DBUS_SOCKET'] = 'unix:path=/nonexistent/andromeda-no-fwupd'
    for key, prefix in [('GI_TYPELIB_PATH', '/usr/lib64/mutter-51:/usr/lib64/gnome-shell'),
                        ('LD_LIBRARY_PATH', '/usr/lib64/mutter-51:/usr/lib64/gnome-shell')]:
        existing = os.environ.get(key)
        os.environ[key] = f'{prefix}:{existing}' if existing else prefix

    commands = list(test_commands())
    if jobs == 1:
        batches = [(commands, 1)]
    else:
        priority = {name: index for index, name in enumerate(SLOW_TESTS)}
        parallel = [job for job in commands if str(job[0]) not in SERIAL]
        parallel.sort(key=lambda job: priority.get(job[0].name, len(priority)))
        batches = [(parallel, jobs), ([job for job in commands if str(job[0]) in SERIAL], 1)]
    with TemporaryDirectory(prefix='andromeda-unit-') as temporary:
        passed, failed, signum = run_tests(batches, Path(temporary), test_timeout)
    if signum is not None:
        return 128 + signum
    print(f'Wall time: {time.monotonic() - start:.2f}s')
    print(f'Unit suite: {passed} passed, {failed} failed')
    return int(failed != 0)


if __name__ == '__main__':
    sys.exit(main())
