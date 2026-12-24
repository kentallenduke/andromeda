"""Run targeted lanes using two shared probe slots, with 8 GiB free for slot 2.

Sweep probes take both slots, starting with the original heavy-job lock. Between
runs the sweep lets lanes that already wait go first.
"""

import argparse
from collections import defaultdict
from contextlib import ExitStack, contextmanager, suppress
import ctypes
import fcntl
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
from tempfile import TemporaryFile, mkdtemp
import time

from probe_logs import results, timings
from probe_plan import (COVERAGE, EXTRA_LANES, GDM_MODES, GDM_STARTUP, LANES, OVERVIEW_ONLY, QUARTER_WORK_AREA_MODE,
                        ROOT, git, plan, probe_metadata, run_steps, step_closure, step_supported, unscheduled,
                        write_coverage)

HERE = ROOT / 'tools/probe'
LOCK = f'{os.environ.get("XDG_RUNTIME_DIR") or f"/run/user/{os.getuid()}"}/andromeda-heavy.lock'
# MemAvailable (KiB) needed to open slot 2. USER 12-10: the memory guard is 1 GB, so slot 2 opens at 2 GiB
# (a probe shell takes ~1 GB); PROBE_SLOT2_MEMORY_MB overrides it.
SLOT2_MEMORY = int(os.environ.get('PROBE_SLOT2_MEMORY_MB', 2 * 1024)) * 1024
CACHE = Path.home() / '.cache/andromeda-probe'
REQUIRED_SWEEP_STEPS = {'overviewDeskExit': {'s1', 's1667', 's2'}}


class ProbeInterrupted(Exception):
    pass


class Interrupt:
    signum = None
    deferred = False

    def handle(self, signum, _frame):
        if self.signum is None:
            self.signum = signum
            self.check()

    def check(self):
        if self.signum is not None and not self.deferred:
            raise ProbeInterrupted(self.signum)


interrupt = Interrupt()


def parse_scales(value):
    aliases = {'1': 's1', '1.667': 's1667', '1.6666667': 's1667', '1.5': 's15', '2': 's2'}
    lanes = [aliases.get(part, part) for part in value.replace(',', ' ').split()]
    if not lanes or any(lane not in LANES and lane not in EXTRA_LANES for lane in lanes):
        raise argparse.ArgumentTypeError('use a comma-separated list of s1, s15, s1667, s2, lt')
    return list(dict.fromkeys(lanes))


def environment(lane, mode, steps):
    scale, monitor, text = {**LANES, **EXTRA_LANES}[lane]
    gdm = mode in GDM_MODES
    env = dict(PROBE_CONTINUE='1', PROBE_SCALE=scale, MONITOR=monitor, PROBE_TEXT_SCALE=text,
               PROBE_STEPS=','.join(steps), PROBE_MODE='' if mode == 'gdm' else mode,
               SESSION_MODE='gdm' if gdm else 'user')
    if {'secondaryTopBar', 'secondaryDesks', 'windowCornersLook', 'deskSwitchFinish'}.intersection(steps) or mode == 'secondary-top-bar':
        env.update(MONITOR=os.getenv('MONITOR') or (monitor if lane in EXTRA_LANES else '2560x1600'), MONITOR2='1920x1080')
    if 'quarterWorkArea' in steps or mode == QUARTER_WORK_AREA_MODE:
        env['MONITOR2'] = '1920x1080'
    if mode == 'gdm-card':
        # Keep the primary above the card's 1600x900 logical-pixel cutoff.
        env['MONITOR'] = {'1': '2560x1600', '1.6666667': '2880x1800', '2': '3840x2160'}[scale]
    elif 'overviewDeskExit' in steps:
        env['MONITOR'] = '2560x1600'
    return env


def print_plan(names, broad, new, lanes):
    print('Areas: ' + (', '.join(sorted(names)) or 'none') + (' (broad)' if broad else ''))
    if new:
        print('New steps: ' + ', '.join(sorted(new)))
    for lane, runs, deferred in lanes:
        for mode, steps, secs in runs:
            env = ' '.join(f'{name}={value}' for name, value in environment(lane, mode, steps).items())
            inline = 0 if mode or set(steps) <= OVERVIEW_ONLY else 50
            print(f'{lane}  ~{secs + 16 + inline}s ({secs}s steps)  {env}')
        if deferred:
            print(f'{lane}  deferred to sweep: {", ".join(deferred)}')
    sys.stdout.flush()


def output_root(path):
    path = path.expanduser().resolve()
    if any(path.is_relative_to(Path(ram)) for ram in ('/tmp', '/dev/shm', '/run')):
        raise ValueError('Output must be on disk. Choose a directory outside /tmp, /dev/shm, and /run.')
    path.mkdir(parents=True, exist_ok=True)
    return path


def available_memory():
    with open('/proc/meminfo') as meminfo:
        return next(int(line.split()[1]) for line in meminfo if line.startswith('MemAvailable:'))


def wait_for_memory():
    while True:
        available = available_memory()
        if available >= 3 * 1024 * 1024:
            return
        print(f'Waiting for 3 GiB available memory ({available // 1024} MiB now)', flush=True)
        time.sleep(20)


def try_lock(lock):
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        return False
    return True


def lane_message(lane, message):
    for line in message.splitlines():
        sys.stdout.write(f'{lane} {line}\n')
        sys.stdout.flush()


@contextmanager
def probe_slot(lane):
    with open(LOCK, 'a') as first, open(f'{LOCK}.2', 'a') as second, open(f'{LOCK}.wait', 'a') as waiters:
        fcntl.flock(waiters, fcntl.LOCK_SH)
        waiting = allow_second = False
        next_memory_check = 0
        while True:
            if try_lock(first):
                slot = 1
                break
            now = time.monotonic()
            if now >= next_memory_check:
                allow_second = available_memory() >= SLOT2_MEMORY
                next_memory_check = now + 10
            if allow_second and try_lock(second):
                # The memory reading may have changed since we last checked.
                if available_memory() >= SLOT2_MEMORY:
                    slot = 2
                    break
                fcntl.flock(second, fcntl.LOCK_UN)
                allow_second = False
                next_memory_check = now + 10
            if not waiting:
                lane_message(lane, 'waiting for a probe slot')
                waiting = True
            time.sleep(0.25)
        fcntl.flock(waiters, fcntl.LOCK_UN)
        lane_message(lane, f'started in slot {slot}')
        yield


@contextmanager
def sweep_slots():
    with open(LOCK, 'a') as first, open(f'{LOCK}.2', 'a') as second, open(f'{LOCK}.wait', 'a') as waiters:
        while True:
            fcntl.flock(first, fcntl.LOCK_EX)
            fcntl.flock(second, fcntl.LOCK_EX)
            if try_lock(waiters):
                fcntl.flock(waiters, fcntl.LOCK_UN)
                break
            # Waiting lanes hold this lock shared. They poll, so leave the slots free long enough for one to start.
            fcntl.flock(second, fcntl.LOCK_UN)
            fcntl.flock(first, fcntl.LOCK_UN)
            time.sleep(1)
        yield


def finish_process(process):
    if process.returncode is None:
        # Let the runner signal the Shell before terminating its private bus.
        with suppress(ProcessLookupError):
            process.terminate()
        # Let runprobe.sh stop the Shell and clean up the runtime directory.
        with suppress(subprocess.TimeoutExpired):
            process.wait(timeout=20)
    with suppress(ProcessLookupError):
        os.killpg(process.pid, signal.SIGKILL)
    process.wait()

    # The private bus can launch services that create their own sessions. As a
    # subreaper we adopt them and can wait for them before releasing the flock.
    children = Path(f'/proc/self/task/{os.getpid()}/children')
    while True:
        try:
            pid, _ = os.waitpid(-1, os.WNOHANG)
        except ChildProcessError:
            break
        if pid == 0:
            for child in children.read_text().split():
                with suppress(ProcessLookupError):
                    os.kill(int(child), signal.SIGKILL)
            time.sleep(0.05)


def run_process(command, **kwargs):
    # PR_SET_CHILD_SUBREAPER. This runner owns one subprocess tree at a time.
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.prctl(36, 1, 0, 0, 0) != 0:
        errno = ctypes.get_errno()
        raise OSError(errno, os.strerror(errno))
    process = None
    interrupt.deferred = True
    try:
        process = subprocess.Popen(command, start_new_session=True, **kwargs)
        while interrupt.signum is None:
            try:
                return process.wait(timeout=1)
            except subprocess.TimeoutExpired:
                continue
    finally:
        try:
            if process is not None:
                finish_process(process)
        finally:
            interrupt.deferred = False
            interrupt.check()


def run_probe(lane, mode, steps, path, *, sweep=False, skip=(), expected=None):
    if sweep:
        wait_for_memory()
    env = os.environ | environment(lane, mode, steps) | {
        'PROBE_SKIP': ','.join(sorted(skip)), 'PROBE_LATE_ENABLE': '', 'PROBE_SETUP_SWEEP': '',
    }
    if sweep:
        env.setdefault('PROBE_LIMIT', '3600')
    # The runner empties its output directory on launch. Keep its own stdout alongside it.
    runner_log = path.with_name(path.name + '.runner.log')
    with runner_log.open('w') as log:
        status = run_process([HERE / 'runprobe.sh', path], cwd=ROOT, env=env,
                             stdout=log, stderr=subprocess.STDOUT)

    plain_log = path / 'log.txt'
    areas = json.loads(COVERAGE.read_text())['areas']
    requested = set(steps if expected is None else expected)
    required_checks = {name for area in areas.values() if 'text_scale' in area and step_supported(area, lane)
                       for name in area['steps'] if name in requested}
    if sweep:
        required_checks.update(name for name in requested if lane in REQUIRED_SWEEP_STEPS.get(name, ()))
    if mode in GDM_MODES:
        required_checks.update({GDM_STARTUP} & requested)
    if lane == 's1' and mode == 'gdm':
        required_checks.update({'loginBouncerSheet', 'loginGridRev34'} & requested)
    complete, failed, skipped = results(plain_log, required_checks)
    if not complete:
        failed.add('[incomplete run]')
    if status != 0:
        # runprobe.sh greps for ERROR even in labels such as "no JS ERROR: PASS".
        # On its normal check-failure exit, keep using the shared Shell error allowlist.
        grep_failure = complete and status == 1 and 'ERROR' in plain_log.read_text(errors='replace')
        shell_ok = False
        if grep_failure and (path / 'shell.log').is_file():
            with runner_log.open('a') as log:
                shell_ok = run_process(['gjs', '-m', HERE / 'check-shell-log.js', path / 'shell.log'],
                                       cwd=ROOT, stdout=log, stderr=subprocess.STDOUT) == 0
        if not shell_ok:
            failed.add('[runner]')
    return complete, failed, skipped


def report(lane, failed, skipped, flakes=()):
    extra = (' — ' + ', '.join(sorted(failed))) if failed else ''
    if skipped:
        extra += f' (SKIPPED: {", ".join(sorted(skipped))})' if failed else ' — ' + ', '.join(sorted(skipped))
    if flakes:
        extra += ' (known flakes: ' + ', '.join(sorted(flakes)) + ')'
    status = 'FAIL' if failed else 'SKIPPED' if skipped else 'PASS'
    print(f'{status} {lane}{extra}', flush=True)


def run_lane(lane, runs, lane_dir):
    failures, skips = set(), set()
    lane_dir.mkdir()
    with probe_slot(lane):
        for mode, steps, _ in runs:
            _, failed, skipped = run_probe(lane, mode, steps, lane_dir / (mode or 'steps'))
            for index, name in enumerate(sorted(failed.intersection(steps)), start=1):
                retry = lane_dir / f'{mode or "steps"}-retry-{index}'
                lane_message(lane, f'retrying {name}')
                _, retry_failures, retry_skips = run_probe(lane, mode, [name], retry)
                if not (retry_failures or retry_skips):
                    failed.remove(name)
            failures.update(failed)
            skips.update(skipped)
    return failures, skips


def lane_worker(lane, runs, lane_dir, result):
    status = 1
    try:
        interrupt.deferred = False
        interrupt.check()
        failed, skipped = run_lane(lane, runs, lane_dir)
        json.dump([sorted(failed), sorted(skipped)], result)
        result.flush()
        status = 0
    except ProbeInterrupted as error:
        status = 128 + error.args[0]
    except Exception as error:
        lane_message(lane, f'worker failed: {error}')
    finally:
        os._exit(status)


def run_selected(lanes, root):
    selected = [(lane, runs) for lane, runs, _ in lanes if runs]
    workers, outcomes = {}, {}
    sys.stdout.flush()
    with ExitStack() as files:
        # Publish and reap worker PIDs before acting on a pending signal.
        interrupt.deferred = True
        try:
            for lane, runs in selected:
                if interrupt.signum is not None:
                    break
                result = files.enter_context(TemporaryFile(mode='w+'))
                pid = os.fork()
                if pid == 0:
                    lane_worker(lane, runs, root / lane, result)
                workers[pid] = lane, result
            while workers and interrupt.signum is None:
                for pid, (lane, result) in list(workers.items()):
                    finished, status = os.waitpid(pid, os.WNOHANG)
                    if not finished:
                        continue
                    del workers[pid]
                    if status == 0:
                        result.seek(0)
                        outcomes[lane] = json.load(result)
                    else:
                        outcomes[lane] = (['[worker]'], [])
                if workers:
                    time.sleep(0.1)
        finally:
            for pid in workers:
                with suppress(ProcessLookupError):
                    os.kill(pid, interrupt.signum or signal.SIGTERM)
            for pid in workers:
                os.waitpid(pid, 0)
            interrupt.deferred = False
            interrupt.check()

    # PROBE_KEEP=1 keeps passing lanes too, for screenshots from PROBE_MODE=shots steps.
    keep = os.environ.get('PROBE_KEEP') == '1'
    passed = True
    for lane, _ in selected:
        failures, skips = outcomes[lane]
        report(lane, failures, skips)
        if failures or skips:
            passed = False
        elif not keep:
            shutil.rmtree(root / lane)
    if passed and not keep:
        root.rmdir()
    elif not passed:
        print(f'Failure logs: {root}')
    else:
        print(f'Kept output: {root}')
    return 0 if passed else 1


def refresh_times(logs):
    data = json.loads(COVERAGE.read_text())
    measured = {}
    for path in logs:
        for name, secs in timings(path)['steps'].items():
            measured[name] = max(measured.get(name, 0), secs)
    for area in data['areas'].values():
        for name in area['steps']:
            if name in measured:
                area['secs'][name] = measured[name]
    write_coverage(COVERAGE, data)


def run_sweep_probe(lane, mode, steps, path, **kwargs):
    with sweep_slots():
        return run_probe(lane, mode, steps, path, sweep=True, **kwargs)


def hardware_failure(path, status):
    detail = ['timed out (exit 124)' if status == 124 else f'exit {status}']
    errors = path / 'errors.txt'
    lines = []
    if errors.is_file():
        lines = [line.strip() for line in errors.read_text(errors='replace').splitlines() if line.strip()]
    if not lines:
        log = (path / 'runner.log').read_text(errors='replace').splitlines()
        lines = [line for line in log if line.startswith('FAIL ')] or log[-3:]
    return ' | '.join(detail + lines[:3])


def run_hardware_sweep(root):
    tools = ROOT / 'tools'
    profiles = subprocess.check_output([sys.executable, '-B', tools / 'hw_profiles.py'], text=True).splitlines()
    failed = 0
    total = len(LANES) * len(profiles)
    index = 0
    print(f'Hardware sweep output: {root}', flush=True)
    with (root / 'summary.txt').open('w') as summary:
        for lane, (scale, monitor, text_scale) in LANES.items():
            config = f'{lane} {monitor} scale={scale} text={text_scale}'
            env = os.environ | dict(NESTED_HEADLESS=monitor, NESTED_SCALE=scale, NESTED_TEXT_SCALE=text_scale)
            config_dir = root / lane
            config_dir.mkdir(exist_ok=True)
            for profile in profiles:
                path = config_dir / profile
                try:
                    path.mkdir()
                except FileExistsError:
                    path = Path(mkdtemp(prefix=f'{profile}-', dir=config_dir))
                index += 1
                print(f'RUN {index}/{total} {config} {profile} — {path}', flush=True)
                with sweep_slots():
                    wait_for_memory()
                    start = time.monotonic()
                    with (path / 'runner.log').open('w') as log:
                        status = run_process(['timeout', '--kill-after=10s', '8m', tools / 'hw-nested.sh', profile, path],
                                             cwd=ROOT, env=env, stdout=log, stderr=subprocess.STDOUT)
                    seconds = time.monotonic() - start
                line = f'{config} {profile} {"FAIL" if status else "PASS"} {seconds:.1f}s'
                if status:
                    failed += 1
                    line += f' | {hardware_failure(path, status)}'
                print(line, file=summary, flush=True)
                print(line, flush=True)
    print(f'Hardware sweep: {total - failed}/{total} passed — {root / "summary.txt"}', flush=True)
    return int(failed != 0)


def run_sweep(out, update_times, no_hw):
    with (out / '.sweep.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        head = git('rev-parse', 'HEAD').strip()
        head_entries = len(git('reflog', 'show', 'HEAD').splitlines())

        def unchanged():
            if (git('rev-parse', 'HEAD').strip() != head or
                    len(git('reflog', 'show', 'HEAD').splitlines()) != head_entries):
                print('HEAD changed during the sweep. Completion and timings were not recorded.', file=sys.stderr)
                return False
            if git('status', '--porcelain').strip():
                print('The sweep requires a clean checkout. Completion and timings were not recorded.', file=sys.stderr)
                return False
            return True

        if not unchanged():
            return 1
        stamp = out / 'last-sweep-sha'
        record = os.environ.get('ANDROMEDA_SWEEP_RECORD')
        recorded_pass = not record
        if record and stamp.is_file() and stamp.read_text().strip() == head:
            try:
                verdict = json.loads((Path(record).parent / f'{head}.json').read_text())
                recorded_pass = verdict.get('sha') == head and verdict.get('verdict') == 'pass'
            except (OSError, ValueError, AttributeError):
                pass
        if recorded_pass and stamp.exists() and stamp.read_text().strip() == head:
            print(f'Sweep already completed for {head}')
            return 0

        root = Path(mkdtemp(prefix='sweep-', dir=out))
        print(f'Sweep {head} output: {root}', flush=True)
        data = json.loads(COVERAGE.read_text())
        order, _, _ = probe_metadata()
        # Full lanes use the ordinary unfiltered path. Also exercise steps
        # guarded by a mode or an explicit PROBE_STEPS selection.
        supplements = defaultdict(set)
        supplements[''].update({'pixelShift'} & order.keys())
        for area in data['areas'].values():
            if area['modes']:
                supplements[area['modes'][0]].update(area['steps'])
        by_step = {name: area for area in data['areas'].values() for name in area['steps']}
        flakes = {line.split('#', 1)[0].strip()
                  for line in (HERE / 'known-flakes.txt').read_text().splitlines()} - {''}
        mode_steps = set().union(*supplements.values(), REQUIRED_SWEEP_STEPS)
        logs, all_complete, passed = [], True, True
        lanes = {}
        for lane in LANES:
            lane_logs, reruns = [], []
            failed_modes = defaultdict(set)
            full = root / lane
            unsupported = {name for name, area in by_step.items() if name in order and not step_supported(area, lane)}
            supported = order.keys() - unsupported
            complete, failed, skipped = run_sweep_probe(lane, '', [], full, skip=unsupported,
                                                       expected=supported - mode_steps)
            if complete:
                lane_logs.append(full / 'shell.log')
            failed_modes[''].update(failed & flakes)
            for mode, requested in sorted(supplements.items()):
                if lane == 's1' and mode not in (*GDM_MODES, QUARTER_WORK_AREA_MODE):
                    requested = set()  # Other mode fixtures can require the larger monitor.
                if lane in ('s2', 'lt'):
                    requested = {step for step in requested if by_step[step]['scaled']}
                requested = {step for step in requested if step_closure({step}, by_step) <= supported}
                if not mode:
                    requested.update(name for name, lanes in REQUIRED_SWEEP_STEPS.items() if lane in lanes)
                if not requested:
                    continue
                path = root / f'{lane}-{mode or "steps"}'
                steps = sorted(run_steps(mode, requested, by_step), key=lambda step: order.get(step, len(order)))
                finished, extra, extra_skipped = run_sweep_probe(lane, mode, steps, path)
                complete &= finished
                failed.update(extra)
                failed_modes[mode].update(extra & flakes)
                skipped.update(extra_skipped)
                if finished:
                    lane_logs.append(path / 'shell.log')
            for mode, names in failed_modes.items():
                for name in sorted(names):
                    retry = root / f'{lane}-retry-{mode or "steps"}-{name}'
                    finished, errors, skips = run_sweep_probe(lane, mode, [name], retry, expected=[name])
                    if finished and not errors and not skips and name in timings(retry / 'shell.log')['steps']:
                        reruns.append({'step': name, 'mode': mode, 'result': 'passes alone', 'log': str(retry)})
            recovered = {name for name in failed & flakes if all(
                any(run['step'] == name and run['mode'] == mode for run in reruns)
                for mode, names in failed_modes.items() if name in names)}
            failed -= recovered
            report(lane, failed, skipped, recovered)
            logs.extend(lane_logs)
            all_complete &= complete
            passed &= not (failed or skipped)
            ran = set().union(*(timings(log)['steps'] for log in lane_logs))
            lanes[lane] = dict(complete=complete, passed=len(ran - failed - skipped), failed=sorted(failed),
                               skipped=sorted(skipped), reruns=reruns)
            if not unchanged():
                return 1
        hardware = None
        if no_hw:
            print('SKIPPED hw (--no-hw)', flush=True)
        else:
            hw = root / 'hw'
            status = run_process([ROOT / 'tools/hw-sweep.sh', hw], cwd=ROOT)
            hardware = status == 0
            print(f'{"FAIL" if status else "PASS"} hw — {hw / "summary.txt"}', flush=True)
            passed &= status == 0
            if not unchanged():
                return 1
        if update_times and logs:
            refresh_times(logs)
        qualifies = all_complete and passed and hardware
        if qualifies:
            temporary = root / 'sweep-sha'
            temporary.write_text(head + '\n')
            temporary.replace(stamp)
        if record and not no_hw:
            verdict = dict(schema=1, sha=head, lanes=lanes, hardware=hardware, clean=True,
                           verdict='pass' if qualifies else 'fail')
            Path(record).write_text(f'{head}\n{json.dumps(verdict)}\n', encoding='utf-8')
        return 0 if all_complete and passed else 1


def parse_steps(value):
    steps = set(filter(None, value.split(',')))
    if not steps:
        raise argparse.ArgumentTypeError('--steps needs at least one step name')
    return steps


def main():
    action, *args = sys.argv[1:]
    parser = argparse.ArgumentParser(prog=f'{action}.sh')
    if action == 'hw-sweep':
        parser.add_argument('outdir', nargs='?', type=Path,
                            default=Path.home() / '.cache/andromeda-hwtest' / time.strftime('sweep-%Y%m%d-%H%M'),
                            help='output root (default ~/.cache/andromeda-hwtest/sweep-YYYYmmdd-HHMM)')
    else:
        parser.add_argument('--out', metavar='DIR', type=Path, default=CACHE,
                            help='output root (default ~/.cache/andromeda-probe)')
    if action == 'select':
        parser.add_argument('base', help='base commit or explicit revision range')
        parser.add_argument('--run', action='store_true', help='execute the planned lanes')
        parser.add_argument('--scales', metavar='LIST', type=parse_scales,
                            help='override automatic lanes with s1,s15,s1667,s2,lt or a subset')
        parser.add_argument('--steps', metavar='LIST', type=parse_steps,
                            help='run exactly these probe steps instead of the planned set, without the time budget')
    elif action == 'sweep':
        parser.add_argument('--update-times', action='store_true', help='update coverage.json from this sweep')
        parser.add_argument('--no-hw', action='store_true',
                            help='skip the hardware sweep and leave the completion stamp unchanged')
    options = parser.parse_args(args)
    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, interrupt.handle)
    try:
        if action == 'sweep':
            return run_sweep(output_root(options.out), options.update_times, options.no_hw)
        if action == 'hw-sweep':
            return run_hardware_sweep(output_root(options.outdir))
        selected = plan(options.base, options.scales, options.steps)
        if selected is None:
            print('no probe needed')
            return 0
        names, broad, new, lanes, own = selected
        print_plan(names, broad, new, lanes)
        if options.steps and unscheduled(options.steps, lanes):
            raise ValueError(f'No lane in this plan runs: {", ".join(unscheduled(options.steps, lanes))}')
        ran = {step for _, runs, _ in lanes for _, steps, _ in runs for step in steps}
        missing = [step for step in own if step not in ran]
        if missing:
            print(f'Own steps not in this broad plan (run with --steps): {",".join(missing)}')
        status = 0
        if options.run:
            root = Path(mkdtemp(prefix='select-', dir=output_root(options.out)))
            status = run_selected(lanes, root)
        if broad:
            print('SWEEP DUE')
        return status
    except ProbeInterrupted as error:
        signum, = error.args
        print(f'{parser.prog}: interrupted ({signal.Signals(signum).name})', file=sys.stderr)
        return 128 + signum
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        parser.exit(1, f'{parser.prog}: {error}\n')


if __name__ == '__main__':
    sys.exit(main())
