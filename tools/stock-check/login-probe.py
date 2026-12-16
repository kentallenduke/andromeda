#!/usr/bin/python3 -I
"""Run the login coverage group through the checkout's shared probe lanes."""
import fcntl
import json
from pathlib import Path
import signal
import sys

probe = Path(__file__).resolve().parents[1] / 'probe'
sys.path.insert(0, str(probe))
sys.dont_write_bytecode = True
from probe_lanes import LOCK, ProbeInterrupted, available_memory, interrupt, lane_message, report, run_probe

MIN_MEMORY_KIB = 1024 * 1024


def main(output):
    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, interrupt.handle)
    steps = json.loads((probe / 'coverage.json').read_text())['areas']['login']['steps']
    try:
        # Share slot 1 with the targeted probes and sweeps.
        with open(LOCK, 'a') as first:
            fcntl.flock(first, fcntl.LOCK_EX)
            if available_memory() < MIN_MEMORY_KIB:
                return 3
            output.mkdir()
            _, failed, skipped = run_probe('s1', 'gdm', steps, output / 'gdm')
            for index, name in enumerate(sorted(failed.intersection(steps)), start=1):
                retry = output / f'gdm-retry-{index}'
                if available_memory() < MIN_MEMORY_KIB:
                    lane_message('s1', 'Skipping retries because less than 1 GB was available.')
                    break
                lane_message('s1', f'retrying {name}')
                _, retry_failures, retry_skips = run_probe('s1', 'gdm', [name], retry)
                if not (retry_failures or retry_skips):
                    failed.remove(name)
    except ProbeInterrupted as error:
        return 128 + error.args[0]
    report('s1', failed, skipped)
    return 1 if failed else 2 if skipped else 0


if __name__ == '__main__':
    raise SystemExit(main(Path(sys.argv[1])))
