# 23 Performance and cheaper blur

User request (2026-11-04): "as optimized as possible"; make blur much cheaper.
Source: Codex read-only audit of master f6b12fd, saved as `docs/perf-audit-2026-11-04.md`
(file:line references, cost estimates, risks). This spec fixes the decisions; the audit
has the details. Each task below is one branch/commit with its own probe checks.
Headless timings are indicative only; the probe must also count work (captures, blur
preparations, actors created, owned sources) so regressions are visible without a GPU.

## Decisions
- **One blur source: the wallpaper, blurred once.** New `lib/wallpaperBlur.js`: a bounded,
  reference-counted cache keyed by (wallpaper URI + etag/mtime, picture-options, monitor
  geometry, scale, strength). It renders the monitor's wallpaper crop at **¼ size** (⅛ for
  strengths ≥ 30 if it looks the same), blurs it once (fixed-radius Shell.BlurEffect into a
  texture, or CPU on a small pixbuf in chunked idles), and hands consumers a texture they
  sample through their rounded masks with linear filtering. Invalidate on wallpaper/monitor/
  scale change; release on last unref and in disable(). Two strengths max: lock/login
  (sigma 30) and desks (≈ 18) — or one, if screenshots show no visible difference.
- **No live backdrop capture** for the lock bouncer card, lock notification rows, the GDM
  prompt scrim or the desks overview. Transient content passing behind a card is accepted
  as not blurred (the wallpaper is what's there 99% of the time).
- **Animate prepared layers, never the radius**: the desks overview crossfades sharp → blurred
  wallpaper (opacity follows overview progress); the greeter sign-in "unblur" (spec 07 rev 3)
  becomes a crossfade from the blurred layer to the sharp wallpaper.
- lib/roundedBlur.js stays only if something still needs live content; otherwise delete it.
- Popup shadows: lib/softShadow.js renders a cached alpha atlas (corners + edge strips) per
  (blur, radius, scale), drawn as nine-slice textures; no per-fragment integration.
  Remaining CSS `box-shadow: 0 10px 50px` (end-session dialog, OSD, Wi-Fi dialog) move to it.

## Tasks (in order; parallel where files don't overlap)
1. Wallpaper blur cache + migrate lock bouncer, lock notification rows, GDM scrim
   (`lib/wallpaperBlur.js`, `lib/wallpaper.js`, `lib/bouncer.js`, `lib/lockCurtain.js`,
   `features/lockScreen.js`, `features/loginScreen.js`). Probe: after preparation, typing a
   password, fades, swipes and notification expansion cause **zero** re-blurs (counter);
   one preparation per key with 3 consumers; crops correct at scale 1, 2 and 1.667; power
   saving still turns blur off; disable releases everything.
2. Desks overview fixed prepared layers (`features/desksOverview.js`). Probe: radius
   constant across 5 open/close cycles and gestures; preparation count unchanged after the
   first; overview-perf motion trace no worse.
3. Shadows atlas + CSS shadows (`lib/softShadow.js`, `stylesheet.css`, osd/wifi/endSession).
   Probe: screenshot parity (pixel diff ≤ 2/255 mean) for QS, notifications, banners, menus;
   resize of a popup draws no shader integration (counter).
4. Dynamic color: cache seed/scheme/CSS by wallpaper identity; async file I/O; skip theme
   reinstall when output is unchanged; app-only changes don't touch the shell theme
   (`features/dynamicColor.js`). Probe: warm enable does no quantization; identical output →
   no St.Theme swap.
5. Quick Insert: async cached provider discovery (file monitors), bounded recent files with
   async existence checks, virtualized/paged character grid (actors ∝ viewport), keyed result
   reconciliation (`features/quickInsert.js`, `lib/quickInsertSources.js`). Probe: Emoji
   category creates ≤ 200 buttons; no sync I/O on open; focus/scroll survive provider replies.
6. Startup + drawer: mode-specific lazy feature imports (GDM loads only gdm features), direct
   Material-utilities imports, drawer grid built in budgeted idle chunks with keyed reuse
   (`extension.js`, `features/appDrawer.js`). Probe: GDM module count; drawer refresh keeps
   unchanged actors.
7. Notifications: dirty-set updates (hover touches one group), no minute sweep while closed,
   completion signals instead of 16 ms polling (`features/notifications.js`,
   `features/lockScreen.js` row scan, `lib/notificationMotion.js`). Probe: hover with 50
   notifications updates one group; zero owned sources after close.
8. Tote + small pollers: no 30 ms pointer poll (cursor invalidation, one update per frame),
   batched metadata/saves, row reconciliation (`features/tote.js`, `lib/toteDragSurface.js`);
   battery.js 100 ms attach poll → signals; shared battery proxy model (battery, charging
   sound, quick settings). Probe: stationary open Tote has no repeating timer; drag hand-off
   probes pass.
9. Media waveform: cached strip translated per frame (no Cairo per frame) (`features/media.js`).

## Rev 2 (2026-11-23): GC pacing

**Problem (measured).** The live shell's main thread stops for 36-117 ms every 10.0 s, whatever the user
is doing: GJS's full, non-incremental garbage collection. GJS 1.90.1 keeps one pending GLib source named
`[gjs] Garbage Collection` (G_PRIORITY_LOW, 10 s; recreated after the first JS callback following each
run, `gjs/context.cpp:872-903`), and any GObject wrapper toggle-down (`gi/object.cpp:2200-2223`) marks it
forced, so in an active shell it always fires as `JS_GC(BIG_HAMMER)`. In the probe the pause is 8-36 ms with
Andromeda off and 33-125 ms with Andromeda on (heap 151k vs 331k GC things, plus Andromeda's garbage).
At 120 Hz that is 4-14 dropped frames on a fixed clock. Separately, desks overview runs `System.gc()`
(71-103 ms) at idle after every close (`_queueCollect`). The `overviewSnap` probe also caught a 69 ms
Big Hammer and a 61 ms explicit collection during the snap crossfade after input had stopped.

**Decision (fable-solver, 2026-11-23).** Retime GJS's pending GC and schedule explicit overview collection
when input is idle and the stage has stopped painting.
- New always-on feature `gc-pacing` (`lib/gcPacer.js` + a small feature module), key
  `gc-pacing-enabled` (default true, no prefs row, listed under Simpler preferences). It runs in user,
  unlock-dialog and gdm sessions without patching stock code.
- Capture the GC source at creation. In a main-loop callback, attach and destroy a dummy idle
  source for ID `N`, run a synchronous nested JS callback with `GLib.MainContext.invoke_full()`,
  then take a second dummy ID `M`. The return to GJS schedules its GC if none is pending. Look up
  only `N + 1` and only when `M === N + 2`. Require the name prefix `[gjs] Garbage Collection` and
  remember the original ready time `orig`. A foreign source can finalize after its owner is gone
  if JS drops the last boxed reference.
- Attach a one-shot timeout at `PRIORITY_LOW` after the captured source. Mirror the GC's effective
  deadline on every retime. GLib dispatches these ready sources in attach order in the same iteration.
  The companion sees the GC source destroyed and captures the successor as the nested callback returns.
- Bootstrap on enable or after losing the chain while input is active. A seconds-aligned `PRIORITY_LOW`
  timeout tries once a second and stops on capture, at input idle, or after 12 ticks. A new active
  interval can start bootstrap again.
- During input, the core idle monitor's active watch moves the GC to the earlier of `orig + 20 s`
  and the previous GC's effective fire time plus 30 s. This bounds a late successor, too.
- After 1000 ms without input, a held source or pending overview request starts a shared paint wait.
  A request arriving while input is already idle can start or join the wait. One stage `after-paint`
  handler re-arms a 150 ms one-shot, capped at 5 s from the start of the wait. When the timer fires,
  disconnect the handler, restore the stock deadline and run pending overview collections. An
  overdue source can dispatch immediately. Input during the wait removes the handler and timer,
  keeps the source postponed and leaves the overview request queued for the next idle transition.
- The overview waits for the window-tiling snap motion promise (`getOverviewSnapMotion()`) before
  handing its request to the pacer. Before running `System.gc()`, the callback checks that the request
  is still valid, the overview is hidden, and no overview animation is in progress. Reopening or
  disabling the overview cancels the request. If pacing is off or turns off with a request pending,
  the overview uses its own idle `System.gc()` with the same validity check.
- `disable()` removes the paint handler and timer, restores the held source's original deadline,
  destroys the companion, stops bootstrap and removes both idle monitor watches.
- The pacer adds no recurring wakeups or paint callbacks in steady idle. It makes one JS call per
  stage paint only during the bounded wait. The companion runs in the GC's own iteration, and
  bootstrap ticks only while input is active.
- The debug flag logs input transitions. The probe reports `captures`, `captureSkips` for unexpected ID
  gaps, `captureDisabled` for attempts blocked by the cap, `nameMismatches`, `mismatchNames`,
  `lostChains`, `bootstrapTicks`, `postponements` and `totalDeferredMs`. Deferred time counts each
  hold's elapsed time past the stock deadline, up to its effective deadline.
- Accepted limits: a hitch can still land during motion when the paint wait or GC deferral reaches its
  limit. Input arriving during an idle GC waits for it.
  A deferred GC collects up to three periods of garbage, so the idle pause is longer.
  A GC source that GLib already marked ready when input arrives still dispatches in that iteration.
  `set_ready_time()` cannot clear that readiness, so that cycle behaves as stock.
  Pin up to 64 foreign wrappers for the Shell session. At the cap, use stock GC timing.

**Rejected.** Removing GJS's source (leaves GJS's `m_auto_gc_id` stale, can't be undone in disable); an
always-connected per-frame `presented`/`after-paint` signal (a JS call and boxed wrapper every frame); a broad
lazy-import refactor (pause scales ~0.1 ms per 1k GC things, so lazy-loading a third of Andromeda's code
saves ~2.5 ms of 33; measure single modules with gc-idle before any lazy import).

**Verify.** Unit test with source, idle monitor and stage doubles for capture, companion ordering and
retiming, bootstrap, the GC cap, paint rearming, the 5 s paint limit, activity cancellation and disable
cleanup. Probe gc-idle without input should show hammers every 10 s as stock.
Compare interaction-perf with pacing on and off. With pacing on, check for zero "Big Hammer hit" GC
marks in interaction windows, an overdue GC after ~1.15 s of input idle when the screen is static,
and at most 30 s between GCs.
Use `PERF_SETTLE_MS` to adjust the pause between repetitions (600 ms by default). Compare overviewPerf
with pacing on and off.

## Rev 3 (2026-11-24): desktop drag helper starts at a static point
Probe GJS profile of `overviewSnap` and the `overview-perf` close: on every overview `hidden`, `lib/desktopDragSurface.js`
`sync()` → `_start()` (`lib/toteDragSurface.js`) spawns the drag helper subprocess synchronously (it was stopped on
`showing`): ~17 ms on the main thread, landing in the frames right after the close while a snapped window's crossfade
still runs (overviewSnap keeps one 54-63 ms frame after the warm paint in 2 of 3 runs on master after GC pacing).
1. **Spawn is deferred.** A wanted start never spawns inside the calling handler. It is queued and runs once the stage
   has been paint-free for 150 ms (an `after-paint` watch that pushes a one-shot timer back, as `lib/gcPacer.js`
   `_waitForStatic`), at most 2 s after the request. One queued start at a time; `_stop()`, unavailability, `showing`,
   session-mode changes and `disable()` cancel it (timer and paint watch removed).
2. **Same state when it runs.** The queued start re-checks everything `_start()` checks today (enabled, availability,
   window-effects map, user mode, no running helper) and then does exactly today's start plus what `sync()` does after it
   (`disarm` when blocked, pointer and place queues).
3. **No helper yet = today's pre-start behavior.** Anything that needs the helper before it is running (a desktop item
   press, Tote drag-out, a place request) behaves as it does today before the helper's first start; nothing waits on it
   synchronously. If a code path needs the helper *now* (a drag already in progress), it may start it immediately: name
   each such path in the commit.
Target: no `_start` time inside overview close or while the stage still paints after it in `overview-perf` (a start
150 ms after the last paint on a static stage is the intended point; the 2 s cap is best-effort under a busy main loop); overviewSnap's
post-warm-paint frames all within two refresh intervals in 3/3 runs at 1.667.
Probe: overview open/close then a desktop icon drag-out still works (existing desktop drag steps), and a drag started
within 100 ms of `hidden` still completes.

## Rev 4 (2026-11-24): stock deferred work and the first GCs stay out of animations
Measured (overviewSnap at 1.667, failing run, slow frames timed against a GJS profile): the 61 ms frame is stock
`main.js` `_runAllDeferredWork` from its 20 s `DEFERRED_TIMEOUT_SECONDS` timer, running Dash `_redisplay` (~26 ms, 18 of
them `_adjustIconSize` → `ensure_style`) and AppDisplay `_redisplay` (~20 ms) mid-crossfade; the 73 ms frame is GJS's
periodic full GC ("Big Hammer", 69 ms) that `lib/gcPacer.js` had not captured yet: acquisition only starts while input is
active and needs a tick queued behind a stock GC, so the first two GCs after start went unheld under input. Both timers
are armed at shell start, so start + 20 s is always the deferred batch followed by the second GC. The drag-helper start
(Rev 3) and window tiling were ruled out.
1. **Hidden dash does no work.** While the taskbar keeps the stock dash hidden (`features/taskbar.js`), an instance override
   of `dash._queueRedisplay` only marks it dirty (stock calls it dynamically from its signal handlers). Restoring the dash
   deletes the override and, if dirty, calls the stock method once, so a re-shown dash is current on its next map.
2. **Startup batch runs before the first desktop frame.** In `lib/desktopStartup.js` `enable()` (startup, user mode), queue
   the dash's and the app grid's startup work through stock's own mapped path: for each `[actor, workId]` pair
   (`dash._box`/`dash._workId`, `controls._appDisplay`/`_redisplayWorkId`) shadow `actor.mapped` as `true` only for the
   synchronous `Main.queueDeferredWork(id)` call (own property, removed in `finally`), so stock runs it in the next
   BEFORE_REDRAW later and removes its own 20 s timer. If a future shell stops reading `mapped` from JS, the call is a no-op
   on an already queued id and stock timing returns.
3. **Pacer: unchanged (deferred).** Starting bootstrap from `enable()` regardless of input captured nothing in 3/3 probe
   runs (12 ticks, 12 capture skips), with seconds-aligned or absolute ticks alike; the Rev 2 pacer captures by about 20 s
   after start. The first one or two stock GCs after login stay unheld; a capture rule that works from enable is a
   follow-up.
Accepted: AppDisplay re-queues from `installed-changed`/`folder-children` keep stock's map-or-20 s rule (rare,
user-initiated); with the taskbar off the dash keeps stock behavior.
Target: overviewSnap's post-warm-paint frames within two refresh intervals in 3/3 runs at 1.667; no `_runAllDeferredWork`
samples after startup and no full GC inside the click-to-crossfade window in a profiled run.
Probe: frame-timing steps (overviewSnap, overviewPerf, interaction-perf) wait first (≤ 30 s) until the pacer has captured
(`counters.captures >= 1`, skipped when GC pacing is off; steady state, as in a running session) and the startup batch ran (`controls._appDisplay._overviewHiddenId
!== 0`); the frame checks stay strict and print the pacer counters with any slow-frame report. session-startup asserts the
batch ran by startup-complete; with the taskbar on, `dash._adjustIconSize` is called 0 times during overviewSnap; after
taskbar disable `Object.hasOwn(dash, '_queueRedisplay')` is false.

## Rev 5 (2026-11-24): the GC pacer captures and holds GJS's source
In local headless runs, the Rev 2 pacer captured nothing (12 ticks, 12 skips).
GJS zeroes `m_auto_gc_id` before `JS_GC` (`context.cpp:857-869`); any GObject toggle-down during that collection calls
`schedule_gc()` from C (`object.cpp:2196-2224,2312-2316`), so in a "noisy" GC the successor source already exists when the
pacer's tick runs (`m === n + 1`) and lands at an unpredictable id among 24-33 sources created during the collection. Only
"quiet" GCs (no toggle-down) can be captured; the first stock GC after start is noisy in 7/7 runs, about 1 in 3 overall.
Scanning ids is rejected (unpredictable position, each lookup pins a foreign wrapper); `WeakRef` can't detect a GC (GJS never
calls `ClearKeptObjects`); a `GObject.SignalGroup` weak target dies synchronously and can.
Replaces Rev 2's companion, `_follow` and `_postpone` and its counters list. Rev 2's `_capture()` rule (`n + 1` only, name
prefix, 64-wrapper cap) stays.
1. **Bootstrap** from `enable()` regardless of input, and again whenever the held source is found destroyed: try `_capture()`
   at once; then each second a seconds-aligned pair: `pre` at `PRIORITY_LOW - 1` (creates a GC sentinel) and `tick` at
   `PRIORITY_LOW` (dead sentinel = a stock GC just ran, `stockGcs++`; then `_capture()`). After a miss with a GC seen, `pre`
   runs `System.gc()` 10 ticks later (`preCollects++`) so the stock run behind it is quiet (11/11 measured); one +1 tick slip
   allowed. Stop on capture or after 32 ticks; restart on the next input-active edge.
2. **Hold.** After capture the pacer owns timing with one LOW one-shot timer at `at`, from `lastGc`: no input since the last
   collection → `lastGc + 5 min`; input idle after input → `lastGc + 10 s`; input active → `max(lastGc + 30 s, firstInput + 20 s)`.
   GJS's own source is parked at `at + 30 s` (dead man), never at -1 and never removed.
3. **Collect.** Timer fires while input is idle → Rev 2's paint wait (`_waitForStatic`), then `System.gc()`, re-base `lastGc`.
   Fires under input (the cap) → collect at once (`capCollects++`). An overview `collectAtIdle` collection also re-bases; a
   denied one does not.
4. **Loss.** Held source destroyed (the dead man fired) → `lostChains++`, bootstrap again.
5. **disable()** removes watches, both bootstrap sources, the timer and the paint wait, resolves pending requests with
   `true`, and hands the held source back at `now + 10 s`.
6. **Counters:** `captures`, `captureSkips`, `captureDisabled`, `nameMismatches`, `mismatchNames`, `lostChains`,
   `bootstrapTicks`, `bootstrapCaptures`, `stockGcs`, `preCollects`, `collects`, `capCollects`, `held`.
7. **Overdue deadline.** Clamp `at` to `now` before parking GJS at `at + 30 s`, so an idle edge after a long park still reaches the paint wait.
8. **Bootstrap alignment.** Give both sources the same absolute deadline on GLib's seconds alignment and place the pre-collection by elapsed slots, even when callbacks run late.
9. **Bootstrap sentinel.** Preserve observations across the pacer's own collections, refresh an uncleared sentinel after collecting, and ignore observations before the predicted window. If both slots pass without an observation, let the next observed GC establish a fresh anchor.
10. **Frame probes.** Require the first ready observation within 30 s, report its elapsed time, and recheck readiness after pointer cooldown. Require `held` with zero losses and name mismatches at the end of paced runs, and check the Shell's profiled major GC events from the snap click through the painted handoff.
Accepted: one wakeup per 5 min in steady idle (fewer than stock's 10 s GC timer); collections at the 30 s cap under
continuous input are unpaced (Rev 2 limit); garbage can wait up to 5 min without input (SpiderMonkey's own triggers still
apply), so deferred collections are bigger (up to ~190 ms, at idle); the first stock GC after login stays unheld.
Verify: unit tests (`tools/gc-pacing-test.js`, fake context/timers/sentinel) for skip-without-lookup, quiet capture + park,
noisy → pre-collect after 10 ticks (one slip, not two), 32-tick bound + restart on active edge, mismatch pin + cap, idle
collect + re-base + 5 min park, input during the paint wait, cap collect, `firstInput + 20 s` after a long park,
`collectAtIdle` re-base, lost chain, disable hand-back. Probe: overviewSnap 3/3 at 1.667 with `PROBE_GC_PROFILE=10`:
`held` within 30 s, `nameMismatches` 0, no stock MajorGC after the capture and no Shell MajorGC from click through handoff,
`lostChains` 0, `held` true; interaction-perf no stock GC after capture.
- Probe (2026-11-25): a rare foreign source at `n + 1` (seen once: `[gio] g_file_real_replace_async complete_in_idle_cb`) is
  skipped and pinned as designed; the end-of-run check requires `held`, `lostChains` 0, `captureDisabled` 0 and fewer than 8
  `nameMismatches`, not zero.

## Rev 6 (2026-11-25): the pacer re-parks GJS's source before it collects, and a lost hold says why
Seen once (session 53, a drawerOpenTrace run): GJS's own collection ran 0.7 s after a pacer collection and the hold was lost
(`lostChains` 1, bootstrap recovered). Measured 2026-11-25 (4 drawerOpenTrace runs, ~12 forced `System.gc()` each while held):
a forced `System.gc()` while held is harmless (`held` stays true, `lostChains` 0), so the probe's own GCs are not the cause.
The loss was not reproduced; the likely path is a pacer timer or paint wait that fires late enough that the parked source
(`at + 30 s`, same LOW priority, older) is due in the same main-loop iteration.
1. **Re-park first.** `_onDeadline`, the paint-wait callback in `_waitForStatic` and every `_collectNow` call on the held path
   first set the held source's ready time to `now + DEADMAN_US`, before `System.gc()` runs. `_schedule()` after the collect then
   moves it to the new `at + DEADMAN_US` as today. Never `-1`, never removed (Rev 5 rule 2 stays).
   The pacer deadline runs at `GLib.PRIORITY_LOW - 1` so it dispatches before the parked GJS source at `GLib.PRIORITY_LOW`
   when both are overdue.
2. **Diagnostics.** Remember `lastCollectAt` (monotonic µs), `parkedAt` (ready time last given to the held source) and whether a
   paint wait was active. On a loss (`_liveHeld()` finds the source destroyed), push one entry
   `{at, sinceCollectMs, overdueMs: (at - parkedAt) / 1000, paintWait}` to a new counter list `lossLog` (keep the last 4) and add
   it to the counters the probe reads. No logging to the journal.
3. Unit tests (`tools/gc-pacer-test.js` or the existing pacer test): a fake clock where the timer fires after the parked ready
   time → the held source is re-parked before the collect and no loss is counted; a destroyed held source → `lossLog` gets one
   entry with the fields above; disable still hands the source back at `now + 10 s`.

## Rev — Wallpaper decode off the main thread (2026-11-26)
Every `enable()` (login, unlock after a disable, the probe's re-enables) and every wallpaper, slideshow or light/dark
change decoded the 1024 px shared wallpaper with `GdkPixbuf.Pixbuf.new_from_stream_at_scale_async`. Only its read is
async: the decode finishes in `gdk_pixbuf_loader_close` on the Shell's main thread, which waits 250–460 ms on the
sandboxed glycin loader (more with 5K JXL wallpapers). Frames stop for that long; the probe's Quick Settings
`grid-restored` check caught it when it landed in its window.
- `lib/wallpaper.js` `decodeWallpaper` decodes native files through the existing image helper process
  (`lib/widgets/imageData.js` `decodeImage`, the same one widgets use), bounded to 1024 px on the long side with
  the aspect kept (small images stay native), embedded orientation applied, and builds the pixbuf from the returned
  pixels. Non-native files, files over the helper's size cap, and helper failures (other than cancellation) fall back
  to the old stream path with one warning. `clearWallpaperCache()` (disable) cancels and reaps an in-flight decode.
- Result: the main thread only spawns the helper and receives pixels; the worst main-loop gap while loading the
  wallpaper is under 50 ms (probe `wallpaperBlurProbe`). The wallpaper-dependent visuals (bar contrast, lock blur)
  can arrive ~100 ms later than before, without blocking.
- The cover path (`loadWallpaperCover`, greeter export) and other in-process decoders (dynamic color seed, icon
  plates, media art, clipboard/Stash thumbnails) are a follow-up Rev.

## Rev — No image decoder in the Shell's main context (2026-11-26)
Follows the previous Rev. `GdkPixbuf.Pixbuf.new_from_stream*_async` (and PixbufLoader close) finish the glycin decode
on the main thread, so every in-process decode can freeze frames for 100+ ms. All remaining Shell-side decodes move to
the image helper process (`lib/widgets/imageData.js` `decodeImage`, with `shrink` where native size must be kept):
the dynamic-color seed (`features/dynamicColor.js`), icon plates (`lib/iconPlate.js`), media art (`features/media.js`),
clipboard and Stash thumbnails (`features/clipboard.js`, `features/tote.js`), and the greeter cover
(`lib/wallpaper.js` `loadWallpaperCover`, which needs the helper's size cap raised for its 2160 px target or a
cover-specific mode). Sources that aren't local files (in-memory bytes, remote art) go to the helper through a
private temp file or stdin, or stay in-process only if they are tiny and documented as such. `get_file_info_async`
size probes that decode a frame under glycin are replaced by the helper's own sizing. A lint guard
(`tools/lint.sh`) rejects new `new_from_stream*`/`PixbufLoader`/`new_from_file*` uses outside the helper and an
explicit allowlist. Behavior, sizes and colors are unchanged; only where the decode runs.

## Rev — Big pixel buffers stay off the JS heap (2026-11-26)
Copying image-sized buffers into JS can restart a stale incremental GC and cost the Shell a roughly 100 ms slice.
Keep full images in `GLib.Bytes` across helper replies, texture uploads and clipboard image history.
Wallpaper blur and widget photos upload through `St.ImageContent.set_bytes`. The status bar reads only the sampled row
spans and the bounded hint bitmap, preserving pixel selection and alpha blending. Clipboard previews read only their rounded edges.

## Rev — Media art without CSS image decodes (2026-11-26)
`features/media.js` decodes each local cover and thumbnail at display resolution through the image helper
and uploads its `GLib.Bytes` directly into `St.ImageContent`. Covers keep their centered crop and theme corner
radii, including grouped cards and the carousel. The previous cover stays visible until the next cover is
ready to crossfade. Track changes and card destruction cancel pending display decodes.

## Rev — Login screen images off the main thread (2026-11-26)

The greeter starts the login wallpaper helper when it creates the startup cover. The
login dialog shares that decode at the primary monitor's physical resolution and
uploads the returned bytes to a centered, clipped texture. Cover sizing uses the
image's embedded orientation so rotated artwork fills the monitor. If the scaled
image would exceed 8192 px on either axis, the helper center-crops it in the same
orientation before scaling. The clock samples those same pixels. The bouncer blur
uses a separate 1024 px helper decode, with solid shading if the image is rejected.

The startup cover is the one synchronous CSS exception. Its exported baseline JPEG is
already sized for the monitor and takes about 21 ms to decode before the first frame.
The Shell bounds its private snapshot to 32 MiB and checks JPEG or PNG dimensions from
the header. Other formats can use the metadata decoder in the installer CLI.

The cover can fade once the login backdrop is painted, the loader returns no image,
or 1.5 s have passed since the decode started. The cover still leaves by 4 s. A
late wallpaper can appear after the fade, and the helper is canceled at 5 s. On a
spawn error, rejection or timeout, the login wallpaper logs one warning and the
dialog shows the same empty backdrop as rejected artwork.

## Rev — Skip taskbar fillet scans on ordinary window moves (2026-12-07)

Floating moves and resizes skip the stacked window query when no half or quarter
tile, tile preview, pending handoff, or divider can contribute a shelf fillet.
Windows that match tile geometry without a saved tile still count. The shelf
clears any remaining fillets once when the last candidate goes away, and a new
candidate uses the same stacking order to account for windows above it.

## Rev — Run startup compatibility checks once (2026-12-07)

The first enable reuses the module's compatibility result if the session mode still
matches. This saves a second synchronous GDM query in the user session and a second
scan of package and browser files. A mode change before enable triggers a fresh check.
Every later enable and each setup or package refresh checks again.

## Rev — Alt+Tab cards wait for the popup (2026-12-07)

Alt+Tab takes the grab and tracks selection in the MRU list during the 150 ms show delay.
A quick tap activates the selected window without creating any thumbnails, icons, or labels.
A hold builds the cards at the current scale and applies the current selection and scroll position.
Closing the switcher or a listed window, or disabling the feature, cancels the pending show.

## Rev — Less work during hover, motion, and Back (2026-12-07)

Scan #3 coalesces overview hover and reuses painted card bounds between frames. Real paints still follow cards under a stationary pointer.
Scan #5 samples Glint wiggles from an input-armed one-shot timer without asking the compositor for a frame.
Scan #6 reuses taskbar preview cards during same-window resizes and updates the affected clones and widths.
Scan #7 reuses the details opening's Quick Settings grid measurement on Back when the tiles and width still match.
Scan #8 snaps only changed desktop plates or layers, with a full pass when the display geometry changes.

## Rev — Quick Settings Back and overview hover caches (2026-12-07)

Opening a Quick Settings detail page measures the grid at the width the panel gave it, even when the tiles request more space.
Back reuses that height while the allocated width and tile layout still match.
Overview hover checks that each card is mapped and its workspace still exists before using its last painted bounds.
Destroying the overview controls cancels any pending hover sample.

## Rev — Measure feature enables on unlock (2026-12-08)

Unlock re-enables roughly 42 user-only features in one synchronous pass as the desktop becomes interactive.
The estimated input delay is 150–400 ms. Lock teardown is already deferred past the lock fade.

With `debug-motion-trace` enabled, the Shell journal logs one registry timing line per mode change
with the sum of feature call times and the features over 2 ms, slowest first. If the mode changes
again before deferred registry work runs, the superseded batch reports 0 ms. On a verified unlock
without screenshots, the `unlockAnimation` probe logs the full unlock batch as `unlockFeatureTimings`
and the longest main-loop gap as `unlockHeartbeatGapMs`.
The measurements will guide whether to slice enables or keep more features alive across lock.

## Rev — Key focus stays off big containers (2026-12-08)

When a large St container takes keyboard focus, its `:focus` pseudo-class changes the theme nodes of its descendants.
Desktop band selection focuses a hidden, zero-size Clutter actor inside the desktop layer.
The drawer uses a zero-size focus stop named App grid outside the app grid layout. It stays visible as the first
child of the viewport and takes keyboard focus only when the grid is visible.
Desktop selection and drawer keyboard behavior stay the same.
The desktop band probe starts with stage focus and checks for exactly one transfer to the band actor without
widget style changes from the transfer.

## Rev — Input gates on containers do not restyle them (2026-12-09)

St mirrors `reactive` into the `:insensitive` pseudo-class, so switching `reactive` on a container restyles
every widget inside it. `setReactiveQuiet` (`lib/quietReactive.js`) blocks the container's `notify::reactive`
handlers during the assignment, so input is gated and no style changes.
The desktop layer (every band selection), the pinned layer (every desktop item drag), the Quick Switch root and
panel (every close) and the Phone Link panel (open and close) use it. No stock, Andromeda or generated rule
styles `:insensitive` on these containers or under them, so looks and input stay the same.
Left alone: the taskbar root, because St also syncs `hover` from that handler and the taskbar tracks hover; and
the Quick Settings grid, which is never reactive.
The probe checks that the desktop layer, the Quick Switch root and panel, and the Phone Link panel change
`reactive` while `:insensitive` stays as it was, and that no desktop widget restyles between the band press and
the focus transfer.

## Rev — The opaque top bar is painted, not styled (2026-12-08)

When a window started or stopped touching the top bar, the bar flipped a style class.
That changed the bar's theme node and made St restyle every widget under it.
A paint effect now draws the black background behind the bar's contents on each display.
The bar keeps the same appearance and fades between transparent and black over 200 ms.
The probe counts style changes during maximize and unmaximize, logs the count and number of widgets watched,
and requires zero changes when the bar's text and icon colors stay the same.

## Rev — Interaction timings against stock GNOME (2026-12-08)

The interaction probe runs shared scenarios on stock GNOME with `PROBE_NO_ANDROMEDA=1` and
logs a skip for each Andromeda-only scenario. It measures a titlebar drag, a bottom-right corner
resize, and keyboard maximize and restore with a floating window at the start of each repetition.
The isolated profile enables Mutter edge tiling for the snap scenario.
`PROBE_NATIVE_PROFILE=1` records a native CPU profile during the interaction step.
The report's `--compare` option shows cold and warm input-to-paint timings and frame budget
percentages side by side with their differences.

## Rev — One generated stylesheet in the session (2026-12-08)

St checks every loaded selector for each fresh theme node. The measured session checked 9,536 selectors
(2,927 generated extension, 2,484 raw extension, and 4,125 shell) versus 2,518 in stock GNOME.
The standalone benchmark measured 620–780 µs per fresh node versus 43–54 µs in stock GNOME.

The session installs one extension sheet with the filtered `stylesheet.css` first and the generated
color rules second. Both variants omit the static light and dark selectors, and dark sets also omit
the light menu selectors. The replacement theme is complete before it is published, and style classes
sync before redraw.

The live theme supplies the other extensions' sheets in order. Andromeda builds each replacement
off-stage with its sheet last and publishes it once. GNOME reloads first on a light/dark toggle and
uses the requested variant for other extensions' stylesheets. Andromeda then parses the requested
set if its files exist, falls back to the previous set if available, or restores the raw sheet.
High Contrast and disabling the feature or extension restore the raw sheet, skipping unreadable
custom sheets. If GNOME aborts a High Contrast reload, Andromeda resolves that stock default
independently. Generation and compile failures keep the live theme. The `dynamicColorPerformance`
probe checks the single sheet and the raw fallback.

## Rev — Palette installs in idle slices (2026-12-08)

User-session palette changes render CSS and load the replacement theme off-stage in idle slices.
Each slice checks that its inputs are still current. A foreign theme or a change to its ordered
sheet list cancels a pending compile and queues a fresh apply. Light and dark CSS files can be
prepared in advance. Their parsed themes last only through compilation and publication. The stock
variant follows GNOME's selection without a pin.

The `dynamicColorPerformance` probe logs the main-loop heartbeat gap of a palette change and a
light/dark toggle and checks for one Andromeda publication in each case. On the 12-09 A/B (same
probe, 1.667, loaded probe host) the palette-change gap fell from 526-619 ms on master to
189-437 ms; the toggle gap did not change (316-1072 vs 317-571 ms). A 50 ms budget failed on both
trees on that host, so the check only fails a stall over 1000 ms.

Zero-parse light/dark toggles and slicing the synchronous warm-startup reload are follow-ups.
When GNOME reloads during warm startup and the saved files are ready, Andromeda compiles the
replacement synchronously and publishes it once.

## Rev — Big roots do not take :hover or :focus (2026-12-09)

St restyles every widget below a container when its `:hover` or `:focus` changes, even when no rule
styles that state.
The taskbar and its window previews track the pointer with enter and leave events, and the taskbar
gates root input with `setReactiveQuiet`.
The taskbar, Phone Link panel, Quick Switch root, desktop folder root and panel, drawer folder
panel, Drop-in root, widget picker surface, and taskbar previews keep key focus without adding `:focus`.
Desk switcher cards and widget previews keep their styled hover and focus states, while the window
menu, Quick Settings menu, and lock and login dialogs keep their existing focus behavior.
The taskbar probe checks the root's pointer state, the button's `:hover`, and zero style changes
outside the button on entry and exit.
The Phone Link, Quick Switch, desktop folder, and drawer folder probes check that the focused
actors hold key focus without the pseudo-class.
