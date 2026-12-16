#!/usr/bin/python3 -I
"""Check an installed stock version and handle the user watcher."""
import argparse
import fcntl
import os
from pathlib import Path
import re
import subprocess
import sys
from tempfile import NamedTemporaryFile, mkdtemp
import time

HERE = Path(__file__).resolve().parent
TREE = re.compile(r'([0-9]+(?:\.[0-9]+)*)(?:-[A-Za-z0-9][A-Za-z0-9.-]*)?')
MIN_MEMORY_KIB = 1024 * 1024


def version_key(name):
    return tuple(map(int, TREE.fullmatch(name)[1].split('.')))


def installed_version():
    version = subprocess.check_output(['gnome-shell', '--version'], text=True).split()[-1]
    if not TREE.fullmatch(version):
        raise ValueError(f'invalid GNOME Shell version {version}')
    return version


def signature(folder):
    libraries = []
    for file in sorted(folder.glob('libshell-*.so')):
        try:
            stat = file.stat()
        except FileNotFoundError:
            continue
        libraries.append((file.name, stat.st_ino, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns))
    return libraries


def wait_until_stable(folder, seconds):
    previous = signature(folder)
    since = time.monotonic()
    while time.monotonic() - since < seconds:
        time.sleep(min(1, seconds))
        current = signature(folder)
        if current != previous:
            previous, since = current, time.monotonic()


def atomic_write(path, data):
    with NamedTemporaryFile(mode='w', dir=path.parent, delete=False) as file:
        temporary = Path(file.name)
        try:
            file.write(data)
            file.close()
            temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)


def probe_login(cache):
    memory = Path('/proc/meminfo').read_text()
    available = re.search(r'^MemAvailable:\s+(\d+)\s+kB', memory, re.M)
    if not available or int(available[1]) < MIN_MEMORY_KIB:
        return 'Login-screen probe skipped because less than 1 GB was available.', ''
    # The runner creates the actual output directory. Keep its logs on disk.
    output = Path(mkdtemp(prefix='login-probe-', dir=cache)) / 's1'
    result = subprocess.run(['timeout', '--kill-after=30s', '10m', sys.executable, '-I',
                             HERE / 'login-probe.py', output], text=True, stdout=subprocess.PIPE,
                            stderr=subprocess.STDOUT)
    if result.returncode == 3:
        output.parent.rmdir()
        return 'Login-screen probe skipped because less than 1 GB was available.', result.stdout
    status = {0: 'passed', 2: 'skipped steps', 124: 'timed out', 137: 'timed out'}.get(result.returncode, 'failed')
    return f'Login-screen probe {status}.', f'{result.stdout}\nProbe logs: {output}\n'


def run_check(cache, version, probe):
    subprocess.run([HERE / 'extract.sh', '--name', version], check=True)
    check = [sys.executable, '-I', HERE / 'check.py', '--cache', cache]
    result = subprocess.run([*check, '--stock', version], text=True, capture_output=True)
    if result.stderr or result.returncode not in (0, 1):
        raise RuntimeError(result.stderr.strip() or f'checker exited {result.returncode}')
    sections = [result.stdout.rstrip()]
    errors = sum(line.startswith('ERROR ') for line in result.stdout.splitlines())
    older = [path.name for path in cache.iterdir() if path.is_dir() and TREE.fullmatch(path.name)
             and version_key(path.name) < version_key(version)]
    changes = 0
    if older:
        previous = max(older, key=lambda name: (version_key(name), name == TREE.fullmatch(name)[1], name))
        comparison = subprocess.run([*check, '--diff', previous, version], check=True, text=True, capture_output=True)
        if comparison.stderr:
            raise RuntimeError(comparison.stderr.strip())
        sections.append(comparison.stdout.rstrip())
        changes = int(re.search(r'^Changed patched stock functions: (\d+)$', comparison.stdout, re.M)[1])
    probe_status = ''
    if probe:
        probe_status, logs = probe_login(cache)
        sections.extend((probe_status, logs.rstrip()))
    path = cache / f'report-{version}.txt'
    atomic_write(path, '\n\n'.join(section for section in sections if section) + '\n')
    print(path, flush=True)
    return path, errors, changes, probe_status


def notify(version, summary, body, report):
    stamp = Path(report).with_name('checked')
    with stamp.with_name(f'checked-{version}.lock').open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        if stamp.is_file() and stamp.read_text().strip() == version:
            return
        # --print-id writes the ID once the daemon has the notification; --action then waits for a click or a
        # dismissal, so the version is stamped on delivery, not when the notification closes.
        sender = subprocess.Popen(['notify-send', '--app-name=Andromeda dev', '--print-id',
                                   '--action=default=Open report', '--', summary, body],
                                  text=True, stdout=subprocess.PIPE)
        delivered = sender.stdout.readline().strip()
        # An older notification may stay open through another Shell update.
        if delivered and installed_version() == version:
            atomic_write(stamp, f'{version}\n')
    action = sender.stdout.read().strip()
    if sender.wait() != 0:
        raise subprocess.CalledProcessError(sender.returncode, 'notify-send')
    if action == 'default':
        subprocess.run(['xdg-open', report], check=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--probe', action='store_true')
    parser.add_argument('--watch', action='store_true', help=argparse.SUPPRESS)
    parser.add_argument('--notify', nargs=4, help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.notify:
        notify(*args.notify)
        return 0

    cache = Path(os.environ.get('ANDROMEDA_STOCK_CACHE', Path.home() / '.cache/andromeda-stock')).resolve()
    cache.mkdir(parents=True, exist_ok=True)
    stamp = cache / 'checked'
    if args.watch:
        folder = Path(os.environ.get('ANDROMEDA_STOCK_WATCH_DIR', '/usr/lib64/gnome-shell'))
        seconds = float(os.environ.get('ANDROMEDA_STOCK_SETTLE_SECONDS', '60'))
        wait_until_stable(folder, seconds)
    version = installed_version()
    if args.watch and stamp.is_file() and stamp.read_text().strip() == version:
        return 0

    path, errors, changes, probe_status = run_check(cache, version, args.probe)
    if not args.watch:
        return int(bool(errors))
    summary = (f"GNOME Shell {version} breaks {errors} of Andromeda's stock patches." if errors else
               f"GNOME Shell {version} is compatible with Andromeda's stock patches.")
    body = []
    if changes:
        body.append(f'{changes} patched stock functions changed in GNOME Shell {version}.')
    if probe_status:
        body.append(probe_status)
    # Keep the click handler alive independently of the oneshot so it can
    # receive a click even after the path unit starts watching again.
    subprocess.run(['systemd-run', '--user', '--collect', '--quiet', '--', sys.executable, '-I',
                    HERE / 'watch.py', '--notify', version, summary, '\n'.join(body), path], check=True)
    return 0


if __name__ == '__main__':
    try:
        raise SystemExit(main())
    except (OSError, ValueError, RuntimeError, subprocess.CalledProcessError) as error:
        sys.exit(f'run.sh: {error}')
