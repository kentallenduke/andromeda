# Memory measuring kit (round 7)

Nothing here touches the live session. The commands run from this directory.

`mem.sh` needs a checkout with the PERF7 measuring hooks, passed as `MEM_WT`. `instrumented.diff` holds those hooks, but it
applies only to 686915726. On newer code, port the parts for `extension.js`, `features/desksOverview.js` and `tools/probe/`
by hand into a throwaway worktree. Skip its `dynamicColor.js` part (an old prototype) and never merge the hooks.

Build the preload libraries here, and don't commit them:

    gcc -O2 -fPIC -shared -fno-omit-frame-pointer -o p7stat.so p7mem.c
    gcc -O2 -fPIC -shared -fno-omit-frame-pointer -DTRACK -o p7track.so p7mem.c   (every live allocation + stack)

```
One run (headless shell, 2560x1600 at 1.667, user-like keys, 30 s idle, forced GC, then malloc_trim):
    MEM_WT=<worktree> mem.sh <outdir> <name> [ENV=value ...]
    python3 sum.py <outdir>/<name>           peak in-use | after GC: in-use, free heap, arena, RSS, anon | after trim
Useful ENV: PERF7_SERIES=1 (100 ms samples), PERF7_SKIP=<feature,...>,
    PROBE_NO_ANDROMEDA=1 (stock), PERF7_ACTIONS=qs,date,overview,drawer,whatsnew,wallpaper,scheme,accent PERF7_REPS=20,
    PERF7_WALLPAPER_WAIT=<ms>, PERF7_WINDOWS=8, PERF7_NO_PREBUILD=1, PERF7_THEMELOG=1 (who builds which St.Theme),
    PERF7_SHELL_ENV="MALLOC_TRIM_THRESHOLD_=131072 MALLOC_MMAP_THRESHOLD_=131072", PERF7_PRELOAD=$PWD/p7track.so
mem.sh takes probe slot 2 (flock $XDG_RUNTIME_DIR/andromeda-heavy.lock.2) and a 900 s timeout.

Per-feature table (one feature left out per run, ~80 s each, batches of 10):
    table-all.sh <outdir>        -> <outdir>/table.tsv        (table.sh <outdir> <feature|base|stock>... for single rows)

Allocation stacks (p7track.so runs write stacks-<label>.txt):
    python3 cats.py <stacks> [<base stacks>]                  live MB by category
    python3 stacks.py <stacks> [--base <stacks>] [--cum] [--by tag|mod|sym|chain] [--grep RE] [--skip "$(cat skip.re)"] [-n N] [--depth D]
    python3 smaps.py <smaps file> [N]                         RSS/anon/swap by mapping

Read p7.log columns: time label arena inuse free mmapped nmmap top VmHWM VmRSS RssAnon RssFile RssShmem VmSwap VmData.
A loaded machine changes the result: GJS's first GC (10 s timer) then lands in the middle of startup. Compare runs made at a similar load.
```
