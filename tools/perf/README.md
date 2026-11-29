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
