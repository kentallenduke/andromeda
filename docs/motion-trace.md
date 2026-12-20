# Motion trace (debug tooling)

Tooling to diagnose Quick Settings and drawer animation jank from painted-frame data.
It has three parts that share one trace format:

1. **Live recorder** in the extension, off by default, armed with a settings key. It records
   every stage frame while Quick Settings is open, plus every open/close/transition call with
   a JS stack, to a JSONL file. The user reproduces the jank on real hardware; Claude reads
   the file.
2. **Probe motion mode** (`PROBE_MODE=motion`) that runs the known janky scenarios in the
   headless shell with the recorder armed, and also saves a slowed-down filmstrip of each.
3. **Analyzer** (`tools/motion/analyze.py`) that turns a trace into a short text report.

Nothing here may cost anything when the key is off: no hooks, no signal handlers.

## 1. Live recorder

### Arming
- New key `debug-motion-trace` (boolean, default false) in
  `schemas/org.gnome.shell.extensions.andromeda.gschema.xml`. It is a debug key, not a feature
  toggle: no prefs row.
- The quick-settings feature watches the key live (`changed::debug-motion-trace`), so it
  turns on and off without logging out. In the user's real session:
  `gsettings set org.gnome.shell.extensions.andromeda debug-motion-trace true`. Never in a probe
  shell: the probe sets it through its keyfile.

### Code layout
- `lib/motionTrace.js`: a generic `MotionTrace` class (no Quick Settings knowledge) so other
  features can reuse it later. API sketch:
  - `watch(name, actor, fn?)`: per frame, record the actor's allocation box height/width
    (`actor.allocation`, never `get_allocation_box()` or anything that can compute layout),
    `opacity`, `visible`, `mapped`, and the names of its running transitions
    (`get_transition` for known names is enough: `andromeda-height`, `opacity`, `height`). `fn`
    may return extra fields.
  - `hook(obj, method, label)`: wrap a method to log an event `{t, ev: label, args, stack}`
    before calling through; returns nothing, restored by `stop()`. Stack = `new Error().stack`
    trimmed to 8 frames, with the extension path prefix stripped.
  - `mark(label, data)`: log a free-form event.
  - `start(reason)` / `stop()`: a session. While started, connect to `global.stage`
    `before-update`, `before-paint` and `after-paint`, and per frame record
    `{t, frame, layout_us, paint_us, gap_us, actors: {...}}` where `t` is
    `GLib.get_monotonic_time()` at after-paint, `layout_us` is before-paint minus
    before-update, `paint_us` is after-paint minus before-paint, `gap_us` is the time since
    the previous after-paint. Use whichever of these stage signals exist on GNOME 51 and
    record which ones were used in the file header.
  - Reading actors in after-paint is allowed only as read-only queries. Never set a property,
    queue a relayout or redraw from a frame handler.
- Quick Settings attaches the recorder while the key is on:
  - A session starts on Quick Settings `open-state-changed` (open) and stops 1 s after it
    closes (cancel the stop if it reopens: that reopen is exactly the bug to catch, so it must
    stay in the same session).
  - Watches: `qs._boxPointer`, `qs._boxPointer.bin`, `qs._grid`, `qs._overlay`, the grid's
    overlay placeholder, and for the active details page its `menu.actor`, `menu.box`, and
    `share.view` / `audioView.view` when present. Extra fields from the QSDetails instance:
    `active` (page title), `collapsed`, `pageOpen` (`menu.isOpen`), `shareClosing`, number of
    running `_transitionTimelines` / `viewTimelines` with their progress.
  - Hooks (events with stacks): `qs.open`, `qs.close`, every page `menu.open` / `menu.close`
    (wrap after `_pageTransitions` has installed its own wrappers, and wrap pages created
    later too), and the QSDetails methods `_show`, `_transition`, `_switchView`,
    `_switchShare`, `_shareWifi`, `_resetShare`, `_stopTransition`, `_stopView`, `_restore`,
    `_finishClose`, `_releaseTransitionLayout`, `_animateHeight`.
  - At session start and stop, and at each `_transition` / `_switchView` start, also write a
    `console.log('andromeda-motion: <session-id> <label> t=<monotonic>')` marker so traces can be
    lined up with `Clutter-WARNING` lines in a probe's shell.log.
- Output: buffer in memory (cap 20 000 frames, then drop frames but keep events) and write
  once at session stop with `Gio.File.replace_contents_bytes_async` to
  `~/.cache/andromeda/motion/<YYYYmmdd-HHMMSS>-<session>.jsonl` (`GLib.get_user_cache_dir()`).
  First line is a header `{type: 'header', version: 1, shell, scale, monitor, refresh_hz,
  slow_down_factor, signals}`, then one `{type: 'frame'|'event', ...}` per line. Keep the
  newest 30 files, delete older ones.
- disable() and key-off: stop the session, write what is buffered, restore every hooked
  method, disconnect everything.

### Animation durations honor slow-down
All Quick Settings details durations (`_timeline`, `_animateHeight`, `_switchView`'s
timelines, and any other raw `Clutter.Timeline`/`PropertyTransition` in qsDetails.js) go
through `adjustAnimationTime` from `resource:///org/gnome/shell/misc/animationUtils.js`, like
stock `ease()`. This makes `St.Settings.get().slow_down_factor` slow them down (for the
filmstrip) and makes them respect "reduce animations". A zero duration must still run the
completion path (finish synchronously or with a 0 ms timeline), so check that the open, close,
share and audio paths still end in the same layout state.

## 2. Probe motion mode

`PROBE_MODE=motion tools/probe/runprobe.sh <out>`:
- runprobe.sh adds `[org/gnome/shell/extensions/andromeda] debug-motion-trace=true` to the
  keyfile in this mode and points the cache dir at the sandbox HOME, then copies
  `$H/.cache/andromeda/motion/*.jsonl` to `<out>/` before deleting `$H`. Raise the timeout for
  this mode if needed.
- The probe runs these scenarios at normal speed (trace only), each separated by a
  `log('motion: <scenario>')` line and ~1 s idle:
  1. `active-apps-open-close`: open QS, open the Active apps page via its toggle's
     `clicked`, wait, go back with the page's Back button (`clicked`), wait.
  2. `wifi-page-open-close`: same with the Wi-Fi page.
  3. `wifi-share-open-back`: open Wi-Fi page, press the Share Wi-Fi footer, wait, press the
     share view's Back button, wait. The sandbox has no active Wi-Fi: in the probe only,
     stub `details._activeWifi` on the instance to return an `NM.SimpleConnection` with an
     SSID "Probe" and give it a `get_secrets_async`/`get_secrets_finish` pair that returns a
     WPA-PSK secret after 50 ms, so the real `_shareWifi` view and transitions run. Restore
     the instance afterwards.
  4. `wifi-share-close-panel`: share view open, then close the whole panel.
  If a toggle is missing headlessly (Active apps needs background apps), make the probe show
  or fake what is needed the same way the existing steps do, or log `SKIP` with the reason.
- Filmstrip: then set `St.Settings.get().slow_down_factor = 10`, rerun scenarios 1 and 3,
  and during each transition save a stage-area screenshot of `qs._boxPointer` (same margin
  as `shot()`) every 150 ms real time to `<out>/film-<scenario>-NN.png`. Restore the factor.
  runprobe.sh then builds `<out>/film-<scenario>.png` with
  `magick montage <frames> -tile 8x -geometry +4+4 -label '%f'` (frame index labels) so one
  image shows the whole sequence.
- The motion mode does not run the lifecycle checks; it still ends with `DONE` and the
  same JS ERROR / CRITICAL gate.

## 3. Analyzer

`python3 tools/motion/analyze.py <trace.jsonl|dir> [--shell-log FILE] [--journal]`
(stdlib only). For each session, print:
- Header: scale, refresh rate, frame count, duration.
- **Event timeline**: every hooked event with time offset from session start (ms), label and
  the first two stack frames; flag `REOPEN` when a page or the panel closes and opens again
  within 1 s, and `REVERSE` when `_transition`/`_switchView` starts while another is running.
- **Per transition** (from a `_transition`/`_switchView` event until no timelines run):
  first-frame delay (call → first frame where anything moved), frame count vs expected
  (duration × refresh), frame gap p50/p95/max, frames with gap > 1.5× refresh interval,
  `layout_us`/`paint_us` p95/max, and per watched actor: **jumps** (a per-frame change in
  height or opacity more than 3× the median non-zero change in that transition), **direction
  changes** of height/opacity, and the start/end values.
- **Relayout warnings**: with `--shell-log`, count `Can't update stage views` lines between
  each pair of `andromeda-motion:` markers. With `--journal`, read
  `journalctl -b -o json _COMM=gnome-shell` and match by `__MONOTONIC_TIMESTAMP` (same clock
  as `GLib.get_monotonic_time()`), attributing each warning to the transition it falls in.
- `--frames` prints the raw per-frame table for one transition (`--transition N`).
Null and absent samples are skipped and counted as `missing=N/total`; an entirely missing
series is `unavailable`. Jump/turn calculations never cross a missing sample. Missing drawer
progress or intervals prevent a cadence PASS.
Keep the output compact: a 1 s transition should summarize in ~15 lines.

## Done when
- Probe default mode still passes unchanged; `PROBE_MODE=motion` ends with `DONE`, leaves
  `.jsonl` traces and `film-*.png` montages in `<out>`, and the analyzer reports on them.
- With the key off, no tracer object exists, no method is wrapped and no stage handler is
  connected; only the settings `changed` handler does.
- `glib-compile-schemas --strict --dry-run schemas/` passes.

## Drawer (spec 10 Rev 31)

The same debug key arms `lib/drawerMotionTrace.js`. It records open/close, warm readiness,
gesture tracking/settling and each painted frame, restoring all wrappers and connections on
key-off/disable. The sheet watch includes linear timeline fraction and eased open progress,
intended/painted parent translation, warm/pending state, duration, opacity and resource scale.
The grid watch includes native `queue-relayout` signal counts, actual allocate calls,
allocation changes, card style changes, actual source paints, texture composites, dirty-effect
flags and the actual `OffscreenEffect.get_texture()` dimensions. Counters are deltas per frame.
The drawer has no blur since Rev 25: `blurRedraws=0`, `blurFbo=null` are explicit.

Drawer JSONL also records paired `drawer.work.<phase>` / `drawer.work.<phase>.done`
events for prepare-open, position, query, style and release-surface. The done event's
`elapsed_us` measures that synchronous call, including its nested work; nested spans must
not be added together. These events stay in memory until recording stops, without adding
console writes to the animation. They help attribute JS work outside the stage CPU brackets;
they do not measure GPU completion or time the Shell was descheduled.

`layout_us`/`paint_us` bracket stage CPU work; they are **not GPU/presentation timings**.
The header records this limitation. Missing stage timing signals produce nulls. Sampling uses
stored allocations, so instrumentation cannot itself force a relayout.

`PROBE_MODE=drawer-motion` runs `drawerOpenTrace` at `PROBE_SCALE` on the current output:
five opens/closes through each real input path, starting with fresh drawer actors for each,
then four retained-grid reuses; shared icon-cache coldness is not guaranteed. Gesture open
and close run too. JSONL and `motion-analysis.txt` are copied to the output directory.
`PROBE_MODE=motion PROBE_STEPS=drawerOpenTrace` additionally captures separate slowed
open/close filmstrips, after the normal-speed cadence checks. See spec 10 Rev 31 for the exact
Dell 144 Hz and laptop 120 Hz commands. Store the output under `$HOME`, not the small `/tmp`.

The analyzer recognizes `drawer.animate`, `drawer.gesture` and `drawer.settle`. It reports
preparation HOLD frames separately, first moving travel (<20%), monotonic progress, late
intervals after the first moving frame (>1.5 refresh periods), source/relayout counters and FBO
dimensions. `--frames --transition N` prints the complete recorded fields. Unknown refresh
stays explicit for drawer checks; no 60 Hz fallback can produce a drawer PASS.

Each probe sample prints a `trace summary: PASS/ERROR` check with the maximum frame interval
after first movement, first-move fraction, relayout/allocation/source-paint counters, every
observed FBO size and missing-sample counts. Details appear on success too, before any
fail-fast exception. These checks run inside the Shell, independently of the analyzer.
`runprobe.sh` captures analyzer failures in `motion-analysis.txt` and adds a `motion analysis:
ERROR` check, then cleans up and prints the probe log before returning failure. Its throwaway
home (including caches and recordings) lives beside the output; only the short runtime/socket
directory stays in `/tmp`.

`python3 -B tools/motion/analyze-test.py` covers missing samples and the runner's analyzer
failure/cleanup path without Shell or D-Bus. Drawer trace summaries are checked on a real shell by
the `drawerOpenTrace` probe step (`tools/probe/select.sh <base> --run --steps drawerOpenTrace`).
