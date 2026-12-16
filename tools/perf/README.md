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
`drawer-type-text-paint` measures input to the first paint after the entry's matching `text-changed`
signal. Older recordings label the input-to-next-paint measurement `drawer-type`.
Stock GNOME skips the drawer, taskbar hover, and Andromeda's Wi-Fi details page.
Start stock runs directly with `tools/probe/runprobe.sh`. The lane runner expects `extension: state=1` and marks stock runs incomplete.
Omit `--compare` for the detailed single-run report with GC and JS profile summaries.

For first use, set `PERF_FIRST=search|drawer|quick-settings|date-menu|overview` and
`PERF_FIRST_DELAY_MS` (default 30000). Stock supports the last three. The delay runs from
startup-complete to the opening input. A start more than 250 ms past that deadline fails
the run. If GNOME's startup overview opened before the probe loaded, the probe closes it
first and logs that. For search, the opening input opens the drawer and typing starts after the drawer
settles. The log records the actual opening input and first letter input as `delay_ms` on
their respective events, and the first visible drawer paint as `opened_ms` from startup-complete.

Use `PROBE_HOME` to reuse an absolute probe home. Each launch refreshes the Andromeda
link under the home lock and records the checkout path and commit in `log.txt`. First-use
runs rewrite the monitor configuration at every launch and fail if the effective primary
scale differs from `PROBE_SCALE` by more than 0.01.
`PROBE_KEYS` overlays the settings keyfile. `PROBE_SHELL_ENV` accepts Shell assignments with
the prefixes `MALLOC_`, `GLIBC_`, `G_`, `GJS_`, `CLUTTER_`, `COGL_`, `MUTTER_`, and `MESA_`,
plus the exact name `LD_PRELOAD`.
`PERF_SCENARIOS=freshNode` waits for any Dynamic Color work to finish, logs the active
default stylesheet path and size in bytes, and times 300 uncached theme nodes with either build.
Run `probe_report.py --first <run dirs...>` for first-use median and range by run-name prefix
and requested delay. The handler uses Mutter event marks (profiling defaults on for first use).
Frame time covers stage update to paint, and total latency also includes scheduling gaps.
Drawer, Quick Settings, and date menu opening latency ends at the first stage paint with
visible surface pixels. `prep_ms` measures from the opening input to the first stage
paint after mapping. With menu reveals off, `prep_ms` and total use the same frame.

For each search letter, `echo_ms` ends at the first paint after the entry text changes.
Total latency ends at the first paint with visible results for that query. A letter
without visible results within 3 seconds fails the sample. `unstyled` counts watched widgets
that started without a theme node and were mapped during the sample. `style_changed` counts each emission on watched results,
parked rows, and their descendants, including newly built rows from the time their factory
returns, before insertion. Other new children are watched from `child-added`. `rows_built`
counts result row factory calls during the sample, including any warm-up builds.

`PROBE_GJS_PROFILE=1` and `PROBE_MUTTER_PROFILE=1` save Sysprof captures. Use the same profiler
flags on both runs. `PROBE_NATIVE_PROFILE=1` samples Shell user-space CPU stacks with Linux
`perf` during the interaction step. It writes `native.perf.data` and `native-perf.log` in the
output directory. The probe continues if `perf` is missing or can't attach.

```sh
perf report -i <outdir>/native.perf.data --sort symbol --stdio | head -60
```
