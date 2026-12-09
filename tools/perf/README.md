# Live frame-timing tools

Mutter exports a Sysprof profiler on the session bus (`/org/gnome/Sysprof3/Profiler` on
`org.gnome.Shell`). These scripts record its marks from the running shell, without restarting it.

- `capture.py <out.syscap> <seconds>`: record the live shell.
- `guided.py [name]`: run in a separate terminal; walks through common interactions and writes
  `<name>.syscap` and `<name>.steps.json` under the scratch directory's `perf/` subdirectory.
  Set `ANDROMEDA_SCRATCH` to override the default `$HOME/ct`, or pass an absolute path prefix
  as `name` to put the recordings elsewhere.
- `analyze.py <cap> [steps.json] [--budget ms]`: per-step frame stats (budget 8.33 ms = 120 Hz),
  slowest frames with their layout/paint/swap/event breakdown, late dispatches (main loop blocked),
  and long marks outside frames.
- `syscap.py`: capture-file parser (marks, samples, jitmaps).

Record when the machine is quiet: builds, probes and tests on the same laptop inflate every number,
and a swapped-out shell (check `VmSwap` in `/proc/$(pidof gnome-shell)/status`) stalls on page faults.

## Headless interaction timings

Record both sessions under the same conditions. Interaction-perf defaults to 2560×1600 at
120 Hz and scale 1.667, with three workspaces, four windows per workspace, and five repetitions.

```sh
PROBE_MODE=interaction-perf tools/probe/runprobe.sh ~/.cache/andromeda-probe/perf-andromeda
PROBE_MODE=interaction-perf PROBE_NO_ANDROMEDA=1 tools/probe/runprobe.sh ~/.cache/andromeda-probe/perf-stock
tools/perf/probe_report.py ~/.cache/andromeda-probe/perf-andromeda --compare ~/.cache/andromeda-probe/perf-stock
```

The comparison shows worst input-to-paint and the percentage of frames over 8.33 ms for each
scenario and sub-event. Each cell shows cold repetition 0 and the median of the warm repetitions.
Differences are the first run minus the second, in milliseconds and percentage points.
Stock GNOME skips the drawer, taskbar hover, and Andromeda's Wi-Fi details page.
Start stock runs directly with `tools/probe/runprobe.sh`. The lane runner expects `extension: state=1` and marks stock runs incomplete.
Omit `--compare` for the detailed single-run report with GC and JS profile summaries.

`PROBE_GJS_PROFILE=1` and `PROBE_MUTTER_PROFILE=1` save Sysprof captures. Use the same profiler
flags on both runs. `PROBE_NATIVE_PROFILE=1` samples Shell user-space CPU stacks with Linux
`perf` during the interaction step. It writes `native.perf.data` and `native-perf.log` in the
output directory. The probe continues if `perf` is missing or can't attach.

```sh
perf report -i <outdir>/native.perf.data --sort symbol --stdio | head -60
```
