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
Overview preview headers also gate input with `setReactiveQuiet`, and their close buttons keep `:insensitive`.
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
uses the requested variant for other extensions' stylesheets. If a reload cannot carry Andromeda's
sheet, Andromeda selects the requested set or falls back to the previous set on a cache miss.
When no usable palette is available, it restores the raw sheet and resets the palette and overview
classes, including when GNOME already loaded the raw sheet.
High Contrast and disabling the feature or extension restore the raw sheet, skipping unreadable
custom sheets. If GNOME aborts the reload when High Contrast is turned on or off, Andromeda resolves
the requested stock default and logs a warning for each skipped sheet. When High Contrast is turned
off after an aborted reload, the raw fallback uses the normal stock variant until the queued apply
publishes the palette. Generation and compile failures keep the live theme.
Outside High Contrast changes, an unreadable third-party sheet keeps the old palette on a light/dark switch,
as stock GNOME and earlier Andromeda do (accepted 2026-12-09). The
`dynamicColorPerformance` probe checks the single sheet and the raw fallback.
Before publication, both generated sheets must parse. Runtime and persistent pairs must also be
non-empty and match their SHA-256 content ID. Andromeda reuses verification while both files keep
their size, modification time, change time and inode. A verification or parse failure excludes the
failed cache entry until it can be repaired. Andromeda rebuilds in the runtime directory when
the palette inputs are ready, even when the failed snapshot file cannot be deleted. During regeneration,
Andromeda deletes runtime sheets with malformed UTF-8 and rewrites them at the same content-addressed paths.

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

When GNOME carries the previous palette sheet during a light/dark toggle, Andromeda keeps that
reload live and compiles the requested palette off-stage in idle slices. On a cache miss, it
also builds the requested variant's CSS in idle slices. Both paths publish the requested palette
once. A warm startup reload can likewise carry the raw Andromeda sheet while the saved palette
compiles in idle slices. Sliced compiles read unverified CSS pairs asynchronously before parsing.
If GNOME cannot carry the previous sheet at startup, Andromeda verifies and compiles the saved
replacement synchronously to keep startup styled.
During slideshow extraction, a custom hue still applies to the shell and apps. Its snapshot is
saved once the active slide is known.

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

## Rev — The desk pill draws its icon motion only where it shows (2026-12-09)

Desk changes start the glyph motion on faces whose opacity is above zero. A switch while the pill
is collapsed skips the active face's Cairo repaints and leaves its static glyph in place. If hover
or focus reveals that face during the switch, it draws from the rest face's running timeline at the
same elapsed time. It keeps that timeline through another fade to zero and restores the static glyph
when the motion ends. The desk number still rolls on a switch.

## Rev — Soft shadows reuse their paint geometry (2026-12-09)

Each soft shadow keeps its last painted rectangles, texture coordinates and configured pipelines.
When the paint inputs match, it submits those rectangles in fresh paint nodes. Changes to size,
scale, opacity, shape or color rebuild the cache. The atlas stays recent on every paint.
`tools/soft-shadow-test.js` checks that repeated paints draw the same rectangles without creating
boxes or writing uniforms or colors. It also checks that changed inputs and pipeline resets
rebuild the cache.

## Rev — The Shell's chrome group keeps its :last-child (2026-12-09)

St gives the last visible child of `Main.layoutManager.uiGroup` the `:last-child` pseudo-class and moves it in an
idle when chrome is added, raised, shown or hidden. Each move restyles the whole subtree of the actor that gains or
loses it: about 145 actors per date menu open, and smaller moves when Quick Switch opens or a window maximizes.
No rule styles `:last-child` on uiGroup's children.
`lib/uiGroupStop.js` keeps a plain zero-size `Clutter.Actor` as uiGroup's last child in every session mode. When
`notify::last-child` reports a new last child that is an `St.Widget`, it raises the stop above it before St's idle
runs, so no St widget ever holds `:last-child` there. It does nothing when the stop or a plain actor is already
last, so it never fights the cursor shake copy or the Quick Settings sentinel. The stop is not reactive, takes no
space and paints nothing; `disable()` destroys it.
The quickSwitch probe checks that the open Quick Switch root holds no `:last-child` and that uiGroup's last child
is the stop.

## Rev — Drawer containers keep their :first-child and :last-child (2026-12-09)

St moves `:first-child` and `:last-child` in an idle after a child is added, removed, shown or hidden, and each
move restyles the whole subtree of the child that gains or loses the pseudo-class. No rule styles those states on
the drawer's containers, yet typing a search moved them on every key: the fast scroller showing and hiding moved
`:last-child` onto the scroll view (about 580 actors), the recent row and grid showing and hiding moved both on the
browse box, and the results list showing and hiding moved `:last-child` between browse and results.
The drawer body, the browse box and the drawer viewport keep a plain zero-size `Clutter.Actor` as their last
child, and the body and the browse box also as their first child. St gives a non-St child no pseudo-class, so the real children
never gain or lose one. The stops are not reactive and take no space or focus.
The appDrawer probe types a search and clears it, then checks that the scroll view, browse box, results list and
fast scroller hold neither `:first-child` nor `:last-child`.
Measured with `PERF_PSEUDO_COUNT=1` in `PROBE_MODE=interaction-perf`.

## Rev — Hidden trees get their styles in input-idle slices (2026-12-09)

St computes a widget's style the first time it maps, so the first open of a big hidden tree pays for every widget in
it: the drawer's first open took 140-500 ms against about 35 ms warm, and `st_widget_ensure_style` on first use was
3.4% of all Shell CPU on master 807271526 (stock 0.1%). The work moves to time when the user is not touching anything.
It still runs, so it costs the same CPU, just not inside an open.

`lib/styleWarmup.js` keeps one queue for the whole Shell. A feature registers the root of a tree that stays on the
stage while hidden, with a check that says when the tree may be styled. It calls `queue()` when the tree has changed.
- One `GLib.PRIORITY_LOW` idle source walks the queued trees depth first and calls `ensure_style()` on every St
  widget, hidden subtrees included. It yields after 2 ms and picks up at the same place in the next idle. The walk
  keeps child indexes, not actors, so children added, removed or destroyed between slices only skip or repeat a
  few widgets. A widget whose style is current costs St only a flag check.
- It runs only after 1 s without input, using the core idle monitor's uninhibitable watch.
  It never runs before startup completes, in the overview, under a modal, with any monitor in fullscreen,
  or while the root is mapped (St styles a mapped tree itself) or the feature's own check says no.
- When a gate closes, the source ends. It resumes on the next idle watch and when the overview hides, fullscreen
  changes, startup completes, or a feature queues a tree. A modal that ends without input waits for the next idle
  period; there is no `modalEnded` patch.
- A theme change or a new scale factor queues every registered tree again.
- The first registration connects the signals and arms the idle watch, and the last removal disconnects and removes
  them. A root's `destroy` removes its registration.

The app drawer is the first client. It registers its root while the drawer is closed, the grid is not building,
and no drag or gesture is running. It queues after the grid build or a grid sync finishes, after the recent row adds a button, after its light or
dark classes change, and after a close hides the root.

Quick Settings (`features/quickSettings.js`) keeps its own idle source for edit-page prebuild and for warming
the focus chain and height cap. While that source is scheduled, it holds the shared queue so Quick Settings gets
the available idle slices first. It releases the hold when the source finishes, a gate closes, or the feature is
disabled. The shared queue can then resume from its saved position.
Quick Settings uses 2 ms style slices like the shared queue, and its probe fails after 5 s without progress or at the 60 s cap.

`features/qsDetails.js` `_styleTree` decorates rows, and `features/desksWindows.js` warms a hover state on mapped
previews.

The `styleWarmup` probe step dirties the closed drawer's styles and opens it at once: many drawer widgets emit
`style-changed` during that open (at least a quarter of the tree). Then it dirties them again, waits for the queue to finish without input, and
opens the drawer once more. Now under a tenth as many distinct widgets restyle as in the first open.

## Rev — The layout picker's shadow is ready before the first drag (2026-12-09)

The first drag used to build the layout picker's shadow atlas synchronously in paint. The picker
now prepares it in idle for each distinct resource scale derived from the stage views and skips
preparation in High Contrast. Enabling High Contrast, turning off the picker or disabling window
tiling releases the preparations, and turning off the picker destroys its actor.
In High Contrast, the picker also drops its shadow effect, so it holds no reference to the atlas.

Prepared atlases follow the cache's least-recently-used eviction order. If cache pressure evicts
the atlas, the drag builds it as before. `tools/window-tiling-test.js` checks the atlas keys for
integer and fractional scales and checks preparation and cancellation on enable, scale changes,
setting changes and disable.

## Rev — Quick Switch settles :first-child and :last-child before it shows (2026-12-09)

Quick Switch builds its cards when the popup delay ends. Letting St assign `:first-child` and `:last-child`
after mapping used to restyle about 390 actors per open. Plain zero-size actors bookend the panel, the
card row and the panel content (viewport plus scroll buttons), keeping these pseudo-classes off the panel,
the card slots and the scroll buttons, whose visibility follows overflow and can change while the popup is open. After placement sets the scroll
buttons' visibility, Quick Switch assigns the remaining child pseudo-classes while the subtree is unmapped.
The panel shows in the same callback as the build, with its child styles ready for the first map and
St's idle left to record the same visible endpoints. A quick Alt release still skips the card build.
The quickSwitch probe checks that showing the panel moves no `:first-child` or `:last-child` in its subtree.

## Rev — The layout picker settles :first-child and :last-child before its first show (2026-12-09)

On the first window drag, building the layout picker queues St's child-style idles. Assigning
`:first-child` and `:last-child` after the picker mapped used to trigger about 41 restyles and 35 ms
of CPU work between frames. `LayoutPicker` seeds those pseudo-classes on the first and last visible
children of the picker, each target and each glyph before parenting the picker. St's idle finds the
classes already set, and the uiGroup stop keeps `:last-child` off the picker root.
The `windowTiling` probe checks that neither pseudo-class moves after the first map and reports how
many picker widgets emit `style-changed`.

## Rev — The layout picker follows a scale-factor change (2026-12-09)

When St's integer scale factor changes, the existing layout picker resizes its targets and glyphs
and repositions and resizes their panes in place. The layout change refreshes shadow-atlas
preparation, and the next drag places the same picker at the new scale.
The picker hit-tests its targets only once it has allocated at the current scale, and that first
allocation re-samples the pointer. A drop released in the frame before it leaves the window floating,
as a drop before the picker's first-ever layout already does; the drop is not deferred.

## Rev — A light/dark switch restyles the Shell once (2026-12-10)

A light/dark switch took about 2.7 s with Andromeda and 20-30 ms in stock GNOME 51 (headless probe at scale 1.667,
2560x1600, `PROBE_MODE=scheme-switch`). It also replaced St's theme five times, and every replacement restyles
every mapped widget:
1. stock `loadTheme` reloading its light or dark sheet;
2. Andromeda publishing the generated palette pair for the new variant, about 1.7 s after the write, because the
   compile slices waited behind stock's wallpaper decode and the relayout caused by the first restyle;
3. the `accent-color` write when the palette's nearest accent differs between variants;
4. and 5. the icon-theme alias that reloads running apps' icons, written and then restored.

Each scheme change now replaces St's theme once, in the same frame as stock's reload:
- **Ready theme.** After a palette pair is published, Andromeda keeps a parsed `St.Theme` for the other variant,
  compiled off-stage in the existing low-priority slices (about 65 ms of parsing, about 16 MB held). The theme
  retired by a publish becomes the ready theme, so switching back never parses. Nothing is prepared in High
  Contrast or for the greeter.
- **Substitution.** While a generated theme is installed, Andromeda wraps `St.ThemeContext.prototype.set_theme`
  (restored in `disable()`). When stock's reload asks for the other variant and the ready theme still matches the
  inputs (stock default sheet, application sheet, the same custom sheet list, the pair's content id and
  verification stamp; not High Contrast, not a slideshow change, not mid-install), the ready theme is installed in
  its place. Every failed check passes stock's call through unchanged and today's path runs, so the palette's
  validation, raw-CSS fallback and High Contrast handling are not weakened. Ready themes are dropped on a foreign
  theme, a sheet-list change, High Contrast or a new palette.
- **Scheme classes.** While a generated theme is installed, the scheme-only light classes (menus, desktop, taskbar,
  icon plates and the others that follow `isLightShell()`) stay on, and dark generated pairs drop their rules, as
  they already do for `.andromeda-menus-light`. The classes still follow the scheme with the static palette.
- **Icon alias.** Writing and restoring the reload alias blocks St's icon-theme handlers for the synchronous
  write only; when app or folder icons really changed, the Shell rescans its icon theme once.
- **Accent.** The accent bucket comes from the light palette's primary, so one wallpaper seed never moves the
  accent between variants. Different light and dark wallpapers still write it once.

Budgets (scale 1.667, quiet host, ready theme present): exactly one theme change before the new palette is live,
and the new palette live within 1000 ms of the write (target median 400 ms). The Shell is done then; the rest is the
app tail (GTK apps reload through a reduced-motion flip and the icon alias, each held 150 ms so other processes see
it), which must take no longer than on master. Measured 2026-12-10 at scale 1.667, quiet host, 12 switches: the new
palette live after 180 ms (master 1020 ms), one theme change before it (master 2), 3 in total (master 5), all work
done after 2.5 s (master 2.9 s). With
different light and dark wallpapers, at most 3 theme changes in total (theme, accent, icon rescan). A first switch
before the ready theme exists, or right after a palette change, takes today's path with at most 2 theme changes.
A switch while the screen is locked (unlock-dialog mode) behaves the same as in the session; the greeter never
wraps `set_theme`. Extensions with their own light and dark stylesheets, a foreign sheet changed on disk since the
ready theme was parsed, and a `set_theme` wrapper installed by another extension all keep today's path, and
disable() leaves another extension's wrapper in place. The app-tail budget does not cover the Chromium icon refresh,
which reloads the icon alias again 300 ms and 2 s after the switch when a Chromium-family window is open (hidden
from St like the first one). The `scheme-switch` probe mode logs these numbers for Andromeda and stock GNOME, and
with `PERF_LOCKED=1` on the lock screen; `dynamicColorPerformance` keeps its
existing checks with the new change counts. `tools/dynamic-color-test.js` covers substitution, every pass-through
case (High Contrast, slideshow, stamp mismatch, sheet-list change), reuse of the retired theme on a toggle back,
restoring the prototype in `disable()` (also mid-prepare and with a ready theme held), and the icon-alias block
always ending, also when the write throws.

## Rev — Quick Settings and the date menu keep their styles on open (2026-12-10)

Both menu roots take key focus without adding St's `:focus` pseudo-class. Quick Settings warms only its
unfocused styles, and the date menu paints its opaque background through the shade reveal. Measured on
repeat opens, Quick Settings dropped from 133 restyled widgets to 0–4, and the date menu dropped from 84
to 0. The keyboard probes budget 10 restyled widgets per menu through 300 ms after reopening and check
that Tab enters the menu and Escape closes it and releases focus.

## Rev — The updater starts after unlock (2026-12-10)

Forking the updater worker took about 28 ms of the roughly 69 ms spent enabling features on unlock.
The updater now initializes on a three-second, low-priority timeout. Preferences can read the running
build over D-Bus immediately. Disabling removes the pending timeout or cancels initialization if it
already started.

## Rev — The next overview is built while idle (2026-12-11, round 6 A1)

Stock destroys the overview's workspace views on hide and builds them all again inside the next open, before the
first frame can paint. Andromeda adds its thumbnails, names, cards and headers in the same frame. All of it is known
before the user asks, so it is built ahead:

- After the overview has hidden, and once after startup, `WorkspacesDisplay._updateWorkspacesViews()` and the
  thumbnails run while input is idle, then their styles are resolved. The next open (gesture, key, hot corner or snap
  assist) uses those views as they are and only re-syncs their stacking.
- **Same result.** A prebuilt tree equals a fresh one actor for actor. Anything that would change it (windows created,
  closed, minimized or moved, desks added, removed, reordered, renamed or switched, monitors, workspaces only on the
  primary, scale, text scale) drops it, and an open before the rebuild builds as stock does.
- Invalidation detaches the old actors from the stage and live maps and disconnects their window and desk listeners.
  The same idle queue destroys one card, view or strip per turn before building again, so only one retired tree can
  wait. Opening immediately builds fresh and leaves cleanup paused until hide. Lock and disable drain it synchronously.
- **Idle only.** It uses the style warm-up's gates: one second without input, no timers or polling, and never in
  fullscreen, at startup, while locked, under a modal, or during a gesture. Work is split into short slices; opening
  before it finishes completes the rest at once, never twice. A burst of window changes causes one rebuild.
- `disable()` destroys prebuilt views, and no window handler outlives them. Stock still destroys the views on hide.
- Budget: the main-thread time to the first overview frame falls by at least a third in a same-shell comparison, and
  the extra memory of an idle Shell with 3 desks and 12 windows stays under 10 MB.

## Rev — A desk switch builds only the desks it crosses (2026-12-11, round 6 A3)

Every desk switch built a window group, a desktop clone and a status bar scrim for every desk. It now builds the
contiguous range from the desk it leaves to the desk it goes to, including the position a running switch or swipe is
resumed from, as stock does. Touchpad swipes can go anywhere, so they keep building all of them. Wallpaper motion,
windows moved along, the wall and the final desk look the same. Proof: groups built per switch = desks crossed + 1.

## Rev — Drawer search keeps the rows it built (2026-12-11, round 6 B1)

Every drawer search built its result rows inside the first key's handler and destroyed them when they stopped matching
or the search ended: 18 rows and about 200 widgets for the first letter of each search, a few more on later letters.
Each new widget also makes Mutter repaint the whole screen for that frame.

- Rows for apps, settings, Quick Settings, launchers, windows and web searches are kept when they leave the results,
  and come back when they match again. Section headers and groups are kept too. The rows a search always starts with are
  built while input is idle after login.
- What the user sees doesn't change: same order, content, focus, hover, animation, keyboard path and accessibility tree.
  A kept row is as fresh as a new one when it returns (names, icons, running dots, toggle states, window titles).
- At most 64 rows are kept; the least recently used goes first. Rows for closed windows go when the search ends. All go on
  a scale, theme or text size change that would build them differently, and in disable().
- Proof: typing a word a second time builds 0 rows and 0 icon plates, and the 2nd to 4th letters repaint less than half
  the screen.

## Rev — Skip unchanged top bar restyles (2026-12-11)

Toggling `#panel:overview` skips battery and status gap syncs when the battery height and foreground,
icon lookup inputs and preferred width metrics stay the same. Each sync saves plain values because St
disposes the old theme nodes on a theme change. An active charging chip still follows the panel and
indicator allocations.

## Rev — The drawer measures its caption height once per style (2026-12-11)

App captions keep their two-line height per theme node instead of asking Pango on every layout, and the Large Text
state is read when it changes. A font change clears the heights. Opening the drawer a second time dropped from 32–36
font metric lookups to 0.

## Rev — Quick Settings ignores writes that change nothing (2026-12-11)

Stock rewrites a tile's title, subtitle and state with the same values many times. The tile editor's setters now skip a
value that both the record and the tile already hold. Twenty same-value subtitle writes queued 20 re-applies and now
queue none; a real change still queues one.

## Rev — The taskbar's input gate leaves its buttons' styles alone (2026-12-11)

Turning the taskbar's input off and on no longer adds and removes `:insensitive` on every button, because nothing in
that state is meant to look disabled. One off-and-on cycle dropped from 100 style changes to 0.

## Rev — The timezone's city is looked up once (2026-12-11)

The sky source stops its walk of the location database at cities, without visiting their weather stations, and keeps the
answer per timezone. A first lookup of America/New_York visits 7,693 places instead of 11,348, a repeat visits none, and
the city found is the same for the 41 timezones compared.

## Rev — Desk switch scrims paint one column (2026-12-11)

The top bar scrims of a desk switch only vary from top to bottom, so each is drawn one logical px wide and stretched to
the monitor. At scale 1.667 a switch paints 1,120 px of scrim instead of 1,720,320, with the same pixels on screen.

## Rev — Bluetooth updates pass only when a listed device changed (2026-12-11)

A scan makes stock rebuild its Bluetooth rows and icon for every unpaired device it hears. The client now passes
`devices-changed` on only when the adapter, the power state or a paired, trusted or connected device changed, at the same
moment and in the same order as stock; removing a listed device always lets the next one through. The first
update after enabling always passes. Fifty updates with no change reached listeners 50 times and now reach them 0 times.
The scan animation still hears every update, before the filter, so a late name of an unpaired device keeps it running.

## Rev — Waiting for a frame redraws one pixel (2026-12-11)

Code that only needs the next `after-paint` asks `lib/frameKick.js` for one pixel on each monitor instead of redrawing
the stage. It is not the waiting actor's own redraw, because Mutter skips the paint when that actor is off screen,
clipped or empty. One pass through Quick Settings, a details page, the drawer and its search made 23–29 full redraws from
these places and now makes 0; the flows take the same time.
Closing Quick Settings repaints 276,763 px in its first frame instead of 1,474,560.

## Rev — Raising a menu that is already on top does nothing (2026-12-11)

Stock raises a menu to the top of uiGroup on every open, and the plain last child (2026-12-09) then went back above it,
which redrew the whole stage. A raised widget now goes to just below that child, which Clutter skips when it is already
there; plain actors still go above it. Opening a menu again dropped from 1 change of uiGroup's last child to 0, and the
order after a raise is the same for every widget in uiGroup. If another extension already overrides
that method on uiGroup, the shortcut stays off.

## Rev — Panel menus reuse their reveal buffer (2026-12-12, round 7)

Opening and closing Quick Settings each allocated about 5.5 MB for the reveal, sometimes taking 5–28 ms of kernel
time in the first frame. The last two menus to settle keep their buffers with both reveal effects disabled.
The next reveal repaints into the same buffer if its size and scale still match. Destroying the menu or disabling
the feature releases the pair.

## Rev — Settled shadows replay their paint nodes (2026-12-12, round 7)

On the stage, a shadow keeps its paint nodes per target color state while its other inputs stay the same.
In the two-layer host test a repeat paint creates 0 shadow nodes and adds 0 rectangles, down from 2 and 18.
It still draws all 18 rectangles and keeps both atlases recent. Offscreen paints get fresh nodes because their
color transform can differ from the view's.
Alternating both versions in one shell, a full-stage frame went from 5.5 to 4.6 ms of CPU time on the desktop and from 6.4 to 5.6 ms in the overview.

## Rev — Desktop drops use a small shared buffer (2026-12-12, round 7)

The transparent desktop drop window mapped 14.7 MB of shared memory into Shell at 2560 × 1600.
Its GTK surface now stays at 120 × 120 logical px (56 KiB per Cairo buffer at scale 1, 225 KiB at scale 2).
Only the actor scales to the desktop, including during a drag (spec 31 Rev 45).

## Rev — The image helper encodes the login cover (2026-12-12, round 7)

On a wallpaper change the helper sends Shell a quality-92 JPEG (typically 1–3 MB) in place of about 36 MB of
monitor-sized pixels. The shared and per-user exports reuse those bytes. Shell still handles both atomic writes
and encodes the cover itself only when the helper is unavailable. Covers of 14 JXL, WebP, SVG, PNG
and JPEG wallpapers are byte-identical to the old ones. Three alternating runs of four wallpaper changes left Shell at
542–558 MB, against 592–675 MB before.

## Rev — Menu shadows are built while idle (2026-12-12)

The first Quick Settings open built its shadow texture (radius 36) inside its first paint, 55–60 ms at scale 1.667. The
date menu needs another one (radius 28), which was only ready because the desktop menu prepares it too.
`lib/shadowPreparation.js` now builds both in idle slices after login and again when the display scale changes; its
preparations run one after the other. High contrast draws no shadows, so nothing is prepared while it is on.
Above a total scale of 2 nothing is prepared, because all the prepared textures together would no longer fit the cache.
Shadow textures built during those opens, with the desktop menu off: 0 at 1, 1.667 and 2 (`perfRound7Small`).

## Rev — The first Alt+Tab and window preview have their shadows ready (2026-12-12)

The first Alt+Tab popup built its own shadow texture in a paint (blur 40, radius 28; 56 ms at 1.667), and so did the first
taskbar window preview (blur 50, radius 20; 53 ms). Both are now prepared while idle: 2 -> 0 built while opening, checked by
the `alt-tab` and `taskbar-hover` scenarios of `PROBE_MODE=interaction-perf`.
At 1.667 the two take 1.37 MB of texture memory from login instead of from first use.

## Rev — Opening a top bar menu lays out only the bar first (2026-12-12)

Opening a menu restyles its button (`:active`), which voids the button's allocation, and the NaN guard in
`lib/windowMenuAnchor.js` then forced a layout of the whole stage before the normal one. It can't simply be skipped: Mutter
lays out the newest queued actor first, so the menu would read its button's old place, 40 px off when a button grows by 40 px
in the same moment. The guard now lays out only the top bar. Forced stage layouts per open of Quick Settings, clipboard,
notifications and focus: 1 -> 0, with the menus in the same place within 0.5 px. The date menu never forced one.
Buttons never allocated and sources outside the bar still force the full layout.

## Rev — No theme is parsed only to be thrown away (2026-12-12)

At startup the raw fallback built a whole `St.Theme` equal to the live one and dropped it again (46 ms, about 10 MB). It now
keeps the live theme when its default and custom sheets are the same files and each is still a readable file. Otherwise it
builds a new one as before, which skips the unreadable sheets. One difference: a third-party sheet whose content broke after
GNOME loaded it keeps its loaded rules until the next reload, because only its readability is checked.
The check that a generated sheet parses uses a theme that is never shown; its sheet is now unloaded right after the check.
Sheets of a theme that was ever on the stage are never unloaded.

## Rev — One idle collection after a theme change (2026-12-12)

A replaced or prepared theme stays in memory until the next garbage collection, which an idle Shell may not run for minutes.
Dynamic color now asks `lib/gcPacer.js` for one collection at the next quiet moment after it swaps or prepares a theme. Only
one request is open at a time, and disabling the feature cancels it. Requests that wait for the same quiet moment, such as
this one and the overview's, now share one collection instead of pausing once each.

These three memory changes together, at 1.667 (before -> after):
- At rest after 30 s, median of 7 runs each: 479 -> 447 MB RSS, 337 -> 314 MB anonymous.
- After 20 wallpaper changes 2.5 s apart, 2 runs each: 820 and 691 -> 585 and 590 MB RSS; peak 1221 and 912 -> 850 and 841 MB.
- A light/dark switch takes as long as before within the noise (about 0.5 s to the new theme).

## Rev — An unchanged slideshow is parsed once (2026-12-12)

The desktop menu parsed a time-of-day wallpaper's XML again after every wallpaper change. It now keeps each parsed slideshow
and parses again only when the file's etag, size, inode or change time differs. Requests for the same file share one running
parse. A failed, empty or cancelled parse is not kept, and a file without an etag is always read again.

## Rev — Round 7 as a whole (2026-12-12)

Quiet runs at 1.667, before -> after, stock GNOME in parentheses:
- First open, median of 6 profiled pairs: Quick Settings 180 -> 118 ms, first taskbar preview 20 -> 14 ms. The first date
  menu, drawer and overview opens stay within the noise.
- Repeated opens, median of 3 rounds, are unchanged: Quick Settings 19 -> 18 ms (8), Alt+Tab press 16 -> 15 (13), closing the
  overview 16 -> 15 (6), and from an idle clock 11 -> 11 (5).
- Memory at rest, median of 3 runs: 500 -> 434 MB RSS, 359 -> 307 MB anonymous (249 and 129).
- After a light and a dark switch, median of 4 runs: 692 -> 482 MB RSS, in the same time.

## Rev — The top bar turns black while the overview closes, not after (2026-12-13)

User: "initial jitter in the animation going from transparent to black" on a trackpad swipe from the overview to a
maximized window. The bar stayed transparent while `Main.overview.visible` was true, so its 200 ms fade to black started on
`hidden`. Stock tears the overview down in that same main-loop step, and the bar's ink class can change there too, which
restyles every widget in the bar. Stock GNOME starts its own panel change on `hiding`, together with the closing motion.

- The fill follows where the overview is going: it uses `Main.overview.visibleTarget`, so a bar with a window under it
  starts to fade on `hiding`, however the overview closes. The duration and easing stay 200 ms EASE_IN_OUT_QUAD.
- On a monitor in fullscreen the bar shows only in the overview. It stays transparent until `hidden`, when the fullscreen
  window covers it again, so it never turns black in sight or jumps when the overview is reopened.
- Reopening the overview during the fade reverses it (`showing`), as any other target change does.
- While the overview is open or opening, the bar stays transparent. A half session (spec 12 Rev 53 item 19) is unchanged.
- The ink keeps its rule: white on an opaque bar; otherwise the overview's ink while the overview is visible, then the
  wallpaper's.
- Check: the unit test covers open, closing, reopened and hidden, with and without a window under the bar. The
  `overview-swipe-close` scenario of `PROBE_MODE=interaction-perf` records the fill and ink of every painted frame.
- Measured on the swipe at 2560x1600, 120 Hz and scale 1.667, medians of 16, times from finger lift (before -> after): the
  fade starts at 337 -> 16 ms and ends at 541 -> 217 ms, with the overview closed at 329 ms in both. The longest frame gap
  inside the fade is 14.3 -> 11.2 ms. With the light overview on it is unchanged (11.4 -> 11.6 ms).
- With the light overview on, the ink changes in the first frame of the close instead of the last. That restyle makes the
  longest gap there 17 -> 28 ms. Changing the ink halfway would put it inside the fade.
- Owed: the user tries the swipe on the laptop screen, whose variable refresh rate the headless probe doesn't show.

## Rev — The top bar's fade waits for the first painted frame (2026-12-13)

On a plain maximize or restore, the first frame after the window changes size can take 20 to 60 ms, and longer under load.
The fade's clock already ran during that frame, so the next one jumped ahead, by 15 to 31 percent of the fill in 3 of 6
probe actions and to the end under heavy load.

- A new fade is created at once, but its clock starts after the next paint of a view that shows the bar. The bar asks for
  that paint itself.
- If no paint comes within 100 ms, the wait ends and the clock starts anyway. On a monitor that isn't drawing, the fade runs
  when drawing resumes, as before; nothing shows the bar until then.
- A target that flips back while the fade waits drops it: nothing has moved yet. Flips during a running fade reverse it as before.
- Immediate changes (animations off, reduced motion, fullscreen, unmapped bar), a removed bar and `disable()` drop the wait, too.
- Duration and easing don't change.
- Check: unit tests for each point above. `PROBE_MODE=interaction-perf` with
  `PERF_SCENARIOS=window-maximize,overview-swipe-close` records the fill of every painted frame. It only records, because
  timings depend on load. Between two frames `g` ms apart, the curve moves the fill by at most `1 - 4 * (0.5 - g / 400)^2`
  (0.08 at 120 Hz, 0.16 at 60 Hz); a step more than 0.03 above that is a jump.
- Measured 2026-12-13 on a quiet machine, 10 actions of each kind per build: the fade jumped at its first step in 4 of 20
  maximize and restore actions before (by 0.09 to 0.32) and in none of 20 after. A slow frame in the middle of a fade still
  makes a step: one jump in each build, and the fade also ran on through frame gaps of 65 to 159 ms (one before, three
  after). Two of those three and the one before came at the last restore of a run, with 3 to 5 ms of Shell work per frame;
  the cause is not known.
- The cost is about one frame: after a swipe the fade starts at 28 ms instead of 16 (medians). On maximize and restore it
  ends about 40 ms before the window's own animation instead of 50, and at worst 31 ms after it.

## Rev — A resizing popup frees its old textures at once (2026-12-13)

A shadow replays its paint nodes only when it paints straight to the screen, so it compared the paint context's framebuffer with
the view's. An open panel menu is painted offscreen, with a new texture at every size. The comparison wrapped each one in JS,
which kept it until the next garbage collection. Expanding and collapsing a notification group once added 100 to 130 MB of
graphics memory, in versions 39 to 41. The GC pacer can hold a collection back for 20 to 30 s in use and 300 s without
input, so an unattended test shell grew to 10 GB.

- Before it asks for the framebuffer, a shadow looks from its own actor up to the stage for an opacity override. Clutter sets
  one on every actor it paints into an offscreen or for a clone. Those paints take the path without replay and never see the framebuffer.
- Shadows painted straight to the screen replay as before, with the exact framebuffer check still in place.
- Check: `tools/soft-shadow-test.js` fails if a redirected paint asks for the framebuffer, with the override on the shadow's
  own actor (255 and 0) or on an ancestor.
- Measured at 2560x1600 and scale 1.667, with a group of 10 text cards, five expand and collapse rounds without a collection
  and two shells per build: graphics memory grew by 517 to 643 MB before and by 59 to 92 MB after.
  Ten rounds in a row: 945 and 1,040 MB before, 70 and 74 MB after.
- Cost: the lookup takes 0.04 to 0.08 ms of CPU time per full redraw (3 or 4 shadows, 30 to 36 parents). Switching between both versions
  in one shell, the median redraw was about 0.1 ms slower with it (2.2 to 2.5 ms in all, two shells). Every settled
  shadow still replayed: 6 replays and no rebuilt node per redraw in both versions, on the desktop, in the tray and in Quick Settings.
- Compare builds inside one shell. Medians of separate shells differed by up to 0.8 ms for the same code and once showed a loss
  that wasn't there.
- Known limit: a monitor recording whose color state differs from the screen's repaints the stage into its own buffer without an
  override, so a shadow still wraps that buffer. The stream keeps the same 2 to 8 buffers, so this doesn't grow; they're
  freed at the first collection after the recording. GJS has no call that tells such a paint apart.

## Rev — The app drawer's surface paints without a JS paint function (2026-12-13)

Clutter hands an effect's `paint` a new paint node on every paint. When the effect overrides `vfunc_paint` in JS, GJS wraps that
node and keeps it until the next garbage collection, with everything the effect adds below it: its offscreen, the texture and
the pipeline. An effect that gets a new texture on each opening therefore keeps the old ones. The app drawer held about 15 MB
of graphics memory per opening this way (2560x1600, scale 1.667): 20 openings without a collection added 233 and 337 MB,
and 21 and 22 MB with the override removed.

- `DrawerSurface` has no `vfunc_paint`. Its other behavior stays.
- **No zero-size offscreen:** the override skipped a zero-size actor, because Mutter scales by stage size divided by target
  size. `RevealBounds` always sits directly before the surface and now reports at least 1 x 1 px, so the target is never empty.
- **Drawer trace:** the paint counters (composites, dirty paints, texture size) move to a subclass in
  `lib/drawerMotionTrace.js`. The trace puts it in place of the drawer's surface effect while it runs, with the same enabled
  state and alpha, and puts a plain one back at the end. The recorded fields and their meaning don't change.
- Check: a host test fails if the class defines a vfunc that receives a paint node, and covers the trace swap. Probe step
  `drawerMemory` opens the drawer 20 times and reads the Shell's own `drm-total-gtt`: less than 100 MB above the start. It
  needs at least 2560x1600 pixels, starts over if a collection ran in between, and counts that every motion used the surface.
- After the change, one shell each at 1.667: 37 MB in 20 openings, against 810 MB for the old code in the same test.
- `RevealClip` has the same override; see the next revision.
- Also measured over 10 rounds: 3 MB for `RoundedBoxClip` in the overview, nothing for the notification swipe corners or a desk switch.

## Rev — Quick Settings with a details page frees its old textures (2026-12-13)

User decision: fix it in version 42. Opening Quick Settings, showing a details page and closing again added about 17 MB of
graphics memory per round until the next garbage collection (20 rounds at 1.667: 337 and 342 MB). At a fractional scale an
offscreen is drawn at the next whole resource scale, so at 1.667 each of these textures has four pixels per logical one.

- `RevealClip` has no `vfunc_paint`, for the same reason as the drawer's surface. It also used to repaint its source once after
  unparking, since the content may have changed while the effect was off. Clutter queues that redraw itself when the effect is
  enabled on a mapped actor and drops it on an unmapped one. In that case the effect queues it when the actor is next mapped.
  Parking again before that, or removing the effect, cancels it.
- A finished reveal asked for the effect's texture only to see whether it had painted. It now asks for the target's size, which
  wraps nothing.
- The details overlay got a new clip on every opening. A removed effect keeps its last texture for as long as its JS object lives, so
  each menu now reuses one clip. It starts every reveal with an empty outline and no fades.
- Not a leak: switching pages with the menu open. The panel has a new size on every frame, and the driver returns freed
  buffers a few seconds late. Thirty switches level off at 80 to 110 MB and are gone 4 s later without a collection.
- Check: host tests for the missing vfunc, the refresh after unparking on mapped and unmapped actors, and the reused clip. Probe
  step `qsDetailsMemory`: 20 rounds, less than 100 MB above the start 4 s later, without a collection in between. The page stays
  open through every close, and the step fails if a close didn't paint it through the overlay's clip.
- Measured at 1.667, 20 rounds without a collection, two per build, read 4 s later: 165 and 161 MB before, 0 and 0 MB after.
  During the rounds the peak was 226 MB before and 62 MB after.
- First frames, old and new code at 1.667 and 2, for Quick Settings, calendar, notifications and desktop menu: each was opened
  and closed twice, and its content changed color while it was closed. The new color appeared in the same frame in both
  builds, and no frame showed the old one.

## Rev — Round 8: first-use probes

`PROBE_HOME` keeps an isolated home across runs and `PROBE_KEYS` overlays the settings reset at startup.
`PROBE_SHELL_ENV` applies environment assignments to Shell, including the allocator settings in the Round 8 comparison.
`PERF_FIRST` selects one first-use interaction at `PERF_FIRST_DELAY_MS` after startup-complete (default 30000).
The probe records actual delays, style counts, search rows built, and observable idle warm-up completions.
`PERF_SCENARIOS=freshNode` times 300 fresh theme nodes. `probe_report.py --first` groups first-use repetitions across runs.

Reused homes refresh the Andromeda symlink under the home lock. Each run logs the checkout path and commit.
Shell environment overrides are restricted to the profiling and graphics variables listed in the perf README.
Quick Settings and calendar record preparation and visible surface paints separately. Search records the text echo
and the visible results for each exact query, with a 3-second deadline per letter. Fresh-node runs wait for Dynamic
Color to finish and log the active default stylesheet path and size before sampling.

## Rev — Search rows keep their child styles between letters (2026-12-14, round 8 F1)

In two fresh shells at scale 1.667, typing `s` moved `:first-child` and `:last-child` 86 times and restyled 446
mapped actors. Extending the query to `se` moved them 14 times, affecting 73 mapped actors. A fresh style took
245 µs with Andromeda's stylesheet and 59 µs with stock GNOME's.

- The results list, row groups and app grid keep visible, zero-size stops at both ends. Real results are inserted
  between them. Each stop's actor sets the redundant role so Clutter's accessible keeps its parent and has no
  focus action.
- Row margins preserve the 2 px gap using `andromeda-drawer-last`. Both grid stops share column zero with the first
  physical tile. Animation, keyboard navigation and scrolling work from real actors, and grid columns still follow RTL.
- New result rows settle the pseudo-classes of their own children while detached. A window row sets its desk pill's
  visibility first. App tiles already build their icon well and caption together. No new timer or idle is needed.
- Host tests cover app order and columns, optional leading cards, animation indexes, focus and scroll after results
  move, and stop reuse and teardown. The manager's `PERF_PSEUDO_COUNT=1` run checks for zero moves on mapped rows on
  the second letter. Pixel comparisons at scales 1, 1.667 and 2, RTL and Large Text remain pending.

## Rev — Style the first search results while the drawer is closed (2026-12-14, round 8 F2)

After F1, typing `s` 30 seconds after startup at scale 1.667 spent 41 ms in the handler, built eight rows and
mapped 51 widgets without styles. The entry painted at 73 ms and results appeared at 112 ms. The next letter
took 6 ms in the handler and 27 ms overall.

- [St 51.1](https://github.com/GNOME/gnome-shell/blob/51.1/src/st/st-widget.c#L438-L523) clears a widget's theme
  node and its descendants' nodes on every parent change. Even returning to the same group requires a style pass.
  The parked rows stay attached inside the hidden results list and still count against the 64-row pool.
- The idle queue builds the fixed web and launcher rows, then up to five apps and three settings for the most
  common word initial in local names. It builds one row per dispatch and walks the actual headers, groups and
  rows in the usual 2 ms style slices. The entry, focus and keyboard order stay untouched. Opening cancels the
  remaining work. The first query refreshes matching rows and removes unused ones before showing the list.
- Both letters match already indexed local data. Only the transition into search resizes the scroll area, maps
  results and starts the reveal. Those steps need the current layout and animation state. Window matching still
  reads the live window list. Remote search keeps its 150 ms debounce and the warm-up sends no query.
- Host tests cover a full pool, zero builds for the matching initial, a different first query, pausing, opening,
  invalidation and teardown during styling. Actual style counts and timings still need the fresh-shell comparison.
  Other initials, windows and provider replies can require additional rows.

## Rev — Round 8 F4 warms the date menu and orders the idle queue

At scale 1.667, a fresh Shell had 84 unstyled widgets at the first date-menu click and took 143 ms to show
the first visible frame. Stock took 75 ms. Andromeda spent 25 ms in the handler and first painted the mapped
menu at 57 ms. A fresh widget style took about 245 µs.

- The closed date menu queues its staged popup tree, including the month grid, event rows and Up next card.
  Grid, content and theme changes requeue the walk. The menu keeps its existing event actors on open when
  their displayed content matches. Disabling the feature drops the queue entry before restoring the stock menu.
- Among eligible jobs, Quick Settings styles run first, followed by drawer styles, search rows, date-menu
  styles and overview prebuild. Quick Settings edit-page construction and styles run last. The queue yields
  between slices and resumes from signals and the input-idle watch. It pauses for input, startup, modal grabs,
  the lock screen, fullscreen and the overview. It styles the actors in place while their popup is unmapped.
- Host tests cover order, interruptions, calendar content and theme changes, and disable and re-enable.
  Shell targets at 30 s are zero unstyled date-menu widgets at the first click and queue completion within
  15% of the previous 5.6–6 s. Both targets await runtime measurement.

## Rev — Round 8 M2 lets glibc return freed Shell memory (2026-12-14)

glibc raises its trim and mmap thresholds as Shell runs and retains freed memory. With both fixed at 131072 bytes,
desktop RSS went from 448.5 to 375.4 MB for Andromeda at rest, from 504 to 402 MB after 20 wallpaper changes,
and from 263.0 to 232.7 MB for stock Shell at rest. Each result used three runs with 60 s idle.

`50-andromeda-malloc.conf` goes in the `org.gnome.Shell@.service.d/` template directory, which covers Fedora's
`user` and Ubuntu's `ubuntu` instances. RPM and direct Meson installs use `/usr/lib/systemd/user/`. `install.sh`
uses `${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/` when the system drop-in is absent. The updater's
`install.sh --build-only` step also prepares the user drop-in. User changes reload the user manager and take effect
at the next login. At enable, Shell removes each variable whose value is exactly `131072` so launched apps do not inherit it.

Uninstall removes the marked user or direct Meson copy and prunes its drop-in directory if empty. The first update from an older
version writes the user copy while it builds, so a canceled one leaves it until the next update or uninstall; it only affects memory use. RPM erase and
rpm-ostree deployment removal drop the packaged copy. Unmarked files and other drop-ins are preserved.

## Rev — Round 8 results (2026-12-14)

Desktop, quiet, five alternating pairs per row (master before round 8 against the round 8 branch), median ms from input to the last
changed frame. A change ships with a better median and at least 4 of 5 pairs better.

| First use | Delay after login | Before | After | Pairs better |
|---|---|---|---|---|
| Search, first letter | 30 s | 158.5 | 81.2 | 5/5 |
| Search, first letter | 2 s | 173.7 | 112.5 | 5/5 |
| Search, second letter | 30 s | 38.4 | 30.4 | 4/5 |
| Search, second letter | 2 s | 36.1 | 29.0 | 5/5 |
| Calendar | 30 s | 138.2 | 121.4 | 5/5 |
| Calendar | 2 s | 146.3 | 139.3 | 4/5 |

Untouched and within noise: drawer 112.7 to 115.0 (30 s) and 159.9 to 160.8 (2 s), Quick Settings 124.2 to 123.5 and 201.0 to
204.3, overview 30.3 to 30.9 and 72.1 to 62.5 (3/5, so not claimed). The first letter restyles 10 actors instead of 438 and
builds no rows; the calendar has no unstyled actor left at 30 s. Stock at 30 s: calendar 38.0, Quick Settings 39.7, overview 13.9.

- **M2 ships.** Five search runs each, off against on: open 113.7 and 112.8, first letter 80.3 and 79.5, second 29.3 and 29.5.
  It saves 73 MB at rest. The 1 MB mmap variant saves 42 MB, under the 50 MB gate.
- **F3 dropped.** `St.ThemeNode.new` can't take a null `inline_style` from GJS, so nodes warmed there never match the real ones.
- **F5 is the user's call.** At 2 s Quick Settings takes 80 ms longer than at 30 s, the drawer 46, the overview 32. Warming
  earlier would spend CPU during login.
- **F6 stops.** A fresh style costs 236 to 250 µs, and 184 µs with half the stylesheet: not enough for trimming selectors (400 µs).
- **M3 not built.** Dropping the spare theme would save about 17 MB (laptop figure) and delay an unexpected light/dark switch.

## Rev — Version 51, first round (2026-12-17)

User: "make sure Andromeda is very performant and smooth on all working hardware", and less memory; unloading parts of stock GNOME is fine.
Items chosen by Fable from a static review by Astra and measurements of v44, v50 and stock on the desktop. v50 is within 1 to 3 ms of
v44 for warm use. The first search after login is slower (first letter 141 against 159 ms).

### 1. GNOME's app grid: nothing to gain
The plan was to keep the stock grid from being built at login and then emptied. Measured on 2026-12-17: the grid already holds all 109 apps
when Andromeda's first line runs, because stock builds it on its own before extensions load. Emptying it takes 11 ms, once. The promoted work
in `lib/desktopStartup.js` runs after that as an empty pass (0 ms), so removing it changes nothing. Not built.

### 2. Closed clipboard menus keep no rows
Both clipboard menus keep the rows of their last opening, and each row keeps its item, with pictures of up to 20 MB, after the history
has moved on. Rows are built again on every opening anyway.
- When a menu's actor has become hidden and the menu is closed: `content.list.destroy_all_children()`, `content.rows = []`,
  `content.stops.clear()`, `content.numbers = []`, and `initial`, `selected`, `contextRow` and `reveal` are null. That is the state before
  the first opening. Not earlier: the rows stay visible until the closing animation ends.
- The key focus never stays on a destroyed row.
- **Proof:** `tools/clipboard-rows-test.js`, and probe step `clipboardClosedRows`: open and close both menus, then no rows and no children in
  the list; opening again shows the same rows in the same order, a keyboard opening focuses the first row; opening again while the closing
  animation runs keeps the rows. A warm opening takes at most 2 ms longer.

### 3. Timings that depend on the frame clock are marked
`probe_report.py` measures from the input to the first paint after it. When an animation is already running, that is only where the input
fell between two frames. `measure_rep` also records, per sub-event, the first frame's stage update time and the age of the previous frame at
the input. `medfinal.py` marks a row `phase` when that age is under 20 ms in at least half of the repetitions on either side, and prints the
medians of the first frame's update next to it.

**Review (Codex), 2026-12-17.** Fixed: the phase mark now describes the input whose latency is shown, and `medfinal.py` summarizes the rounds that
exist. Known limits:
- `clipboardClosedRows` logs the warm opening time but does not compare it with another build. The 2 ms limit is checked by hand.

## Rev — Version 51, second round (2026-12-17)

Andromeda holds about 106 MB more malloc memory than stock at rest: two parsed themes 34 MB, widgets and their wrappers 32 MB (4,668 actors
against 1,540), compiled JavaScript 18 MB. Closing the overview with a swipe and 12 windows takes 40 ms to the first frame against stock's 20.
Fable chose these three. Line numbers are version 50's. "Today" is version 50.

### 4. An open, settled overview keeps its views when a swipe begins
Cause (read): stock `gestureBegin` (overviewControls.js:757) always calls `prepareToEnterOverview`; workspacesView.js:1033-1039 then rebuilds every view (1063-1092) and connects two more `Main.overview` handlers. Our patch (desksOverview.js:1535) only reuses `_prebuilt`, which is null once the overview has opened (1548), so it calls `original`.
Change (features/desksOverview.js, lib/overviewPrebuild.js):
- lib: pure `canKeepOverview(flags)` = all flags true; cases in tools/overview-prebuild-test.js.
- `gestureBegin` patch (933): after `_releaseFirstFrame(...)` (941), before `_gesture = true`, set `feature._keepViews = feature._canKeepViews()`; clear it in the existing `finally`.
- New `_patch(display, 'prepareToEnterOverview', …)` beside 1535: when `_keepViews`, only `_prebuildWarmup.cancel(); _cancelCollect();` and return; otherwise `original`. `monitors-changed` and `show()` never see the flag and rebuild as today.
- `_canKeepViews()` needs all of: overview `_shownState === 'SHOWN'`, `_shown`, `_visible`, `!_animationInProgress`; `_adjustment.value === 1`, no `value` transition, `!gestureInProgress`; display visible, mapped, `!_leavingOverview`, `!_inWindowDrag`, `!_gestureActive`, its tracker not SCROLLING; `_scroll` without transition and equal to the active index; `!_searchController.searchActive`; overview `!_inWindowDrag`, `!_inItemDrag`, `!_inXdndDrag`; ours `!_half`, `!_snapAction`, `!_closing`, `!_pendingHideDone`, `!_deskDrag`, no `_windowDrags` entry with `.drag`, and `_pendingCards`, `_deskExits`, `_deskEntries`, `_removalGlides` empty; views: `length === monitors.length`, `display._primaryIndex === layout.primaryIndex`, each has a parent, each WorkspacesView `!_animating`, `!_gestureActive`, `_workspaces` matching `n_workspaces` in index order, every card in `_cards` with `_layoutFrozenId === 0` and `!layout_frozen`.
- No JSON signature: live views already follow count, names, scale and work areas (they are what the user is looking at), and `active` in it would force a rebuild after every desk switch. Any false flag = today's rebuild.
State a skipped rebuild could leave stale, and how it is handled:
- Signal connections added per call (`windows-restacked`, `scroll-event`, 1037-1039): the whole method is skipped, so none are added; the pair from the opening call lives until `vfunc_hide`. Stock adds a duplicate pair per swipe today.
- Leaving flags: `display.prepareToLeaveOverview` freezes each card and sets `_leavingOverview`, which only `vfunc_hide` clears (also after a canceled leave). Keep requires it false; otherwise rebuild.
- Window, item, XDND and desk drags: every drag flag excludes keep. Frozen layout after a window close (`_layoutFrozenId`) too.
- Swipe tracker: `_updateSwipeTracker` depends on mapped, `_inWindowDrag`, `_leavingOverview` only; the rebuild never touched it. Evaluate before `_lockWorkspaceScroll()`, which ends a running desk swipe and would start `_scrollToActive` on kept views.
- Scroll adjustment: shared, not reset by stock. A cut ease would leave `_animating` true on a kept view (onComplete never runs), so a transition or `_animating` excludes keep.
- Search: `_searchController.prepareToEnterOverview()` still runs first, as in stock; an active search excludes keep.
- Secondary monitors: `SecondaryMonitorDisplay`s are in the same array, checked and kept the same way; `_ensureThumbnails()` in the 867 patch still runs.
- Our chrome: `_hideChrome()`/`_settleChrome()` run as today; kept cards keep their `_cards` entry. Key focus is still dropped at swipe begin, as in stock.
Could break: a state I did not list leaves a card frozen or unreactive after a canceled swipe. Covered by steps overviewPrebuild, overviewStateRace, desksDrag, desks, desksWindowDrag, desksPreviewHover, desksCardScale, overviewDeskExit, secondaryDesks, overviewSnap, snapAssist, overviewPerf.
New check (overviewPrebuild step): open, wait settled, keep `views = display._workspacesViews` and the cards; `Main.overview._swipeTracker.emit('begin', primaryIndex)`; expect the same array, every card still parented, and `Main.overview._signalConnectionsByName['windows-restacked'].length` unchanged. Fails today for certain: workspacesView.js:1068 assigns a new array on that exact call and 1037 connects again; it compares object identity across one synchronous call, so no timing can hide it. Then: end at 1 (same views, chrome back to 1, display tracker enabled), end at 0 (`hidden` once, views empty, prebuild ready again), begin during a desk ease (views replaced).
Limits (`overview-swipe-close`, PERF_WINDOWS=12, 3 desks, median of 3): first frame <= 20 ms (v50 40, stock 20), first use <= 40 (v50 65), later frames <= 8 ms.

Known limits (Codex review, 2026-12-17), both as in version 50:
- A canceled swipe drops the keyboard focus from a window preview: stock's search preparation clears it.
- With workspaces on all monitors, a desk switch inside the open overview leaves stock's `_animating` set on all views but the last, so the next
  swipe rebuilds the views.

### 5. Build the Quick Settings Edit page on the first Edit press
Read: `_enter()` already builds synchronously when the page is missing (`_refreshPage`, qsEdit.js:1640, "when entry beats the idle"), so the cold path exists and is tested.
Change (features/qsEdit.js only): field `_pageWanted = false` (reset in disable); `_enter()` (1443) sets it true before line 1466; `get _needsPrebuild()` (466) starts with `this._pageWanted &&`. After the first use the idle warm-up keeps the page current as today. No drop timer: a page rebuilt after each Quick Settings use would churn.
Could break: tools/qs-edit-test.js prebuild cases must set `_pageWanted`; the `quick-settings-edit` warm-up row no longer appears at login. Steps: qsEdit, qsStyleChain, shadeReveals.
New check (qsEdit step): 25 s after startup-complete `edit._page` is unset and no `EditContent` is on the stage. Fails today: your census counted those 376 widgets at rest, so it looks at the real object. Then press Edit.
Limits: stage actors <= 4,300 (v50 4,668), expected 4 to 5 MB; cold press to the editor's first paint <= 250 ms at 1.667 (3 runs), second press within 10% of v50. Over 250 ms: leave C out, don't slice it in this version.

### 6. No spare theme at all, parse inside the switch
Not D as written. A predictor's miss is the pre-12-10 path: two theme changes and the palette after about 1020 ms instead of 180 (23-performance.md:641-646), and the Dark theme tile, Settings and Power Saver are all misses. The 65 ms in the brief is only the parse.
Change (features/dynamicColor.js):
- `_prepareShell` tail (4554-4571): keep the early returns; replace the compile and `_readyThemes.set` with `_readVerifiedShellSetStamp(set, cancellable)` -> `_verifiedShellSets.set(variant, stamp)` when still current, then only the default-sheet validation (move 4273-4292 into `*_validateShellDefault(set)`, run through `_runShellSlices`; `_compileSessionTheme` uses it with `yield*`).
- `_substituteReload` (3643): `set = _findShellSet(inputs)`; return false unless it exists and `_verifiedShellSets.get(variant) === shellSetStamp(set)` (no file reads here); keep the stock-default, foreign variant sheet and application checks; drain `_compileSessionTheme(live, set, inputs.ownSheet, stamp)` synchronously as `_publish` does at 4389; no theme, or `_sameSheets(_shellThemeSheets(theme, set.extension, ownSheet), compiled.get_custom_stylesheets())` false -> return false; else `_publish(set, set.shell, compiled)` as now.
- `_publish` (4453): don't keep the retired theme. Remove `_readyThemes`, `_matchesReadyTheme` and `_themeStamps` if nothing else reads them.
Answers:
- Unexpected switch: no such case left. Every switch is one swap with one parse in that frame (about 65 ms on the laptop, expected as one block). A failed check passes stock's call through: today's fallback, unchanged.
- Schedule: default is `sunset` (schema :88); its timer only writes `color-scheme` (darkTheme.js:231), so the same path. No coupling, no pre-compile timer.
- Wallpaper change: publish unchanged; the idle prepare still writes the other variant's files but no longer parses them (one 65 ms idle parse and 16 MB of churn less per change). A switch before the files exist passes through, as today.
- Glass sheet: frostedGlass loads it on the live theme (:45-54), so the sheet list is read at switch time and always matches; a glass or extension toggle no longer throws a spare away.
- Cross-fade: we have none. Stock's `ScreenTransition` (250 ms hold, 500 ms fade) runs only from GNOME Settings (shellDBus.js:278) and stock's own toggle; there the parse is hidden. Tile, schedule and Power Saver get one longer frame, the one that restyles every widget anyway. Don't add a fade in this version: it is a new look the user hasn't seen.
Could break: a wrong sheet list after the swap. Covered by tools/dynamic-color-test.js (change "retired theme reused" to "compiled"; keep every pass-through case and disable() mid-prepare), steps dynamicColorPerformance, frostedGlass, darkTheme, powerSaver, and mode scheme-switch (also PERF_LOCKED=1).
New check: 25 s after startup and 25 s after a switch, `feature._readyThemes?.size ?? 0` is 0. Fails today at both points: 4570 and 4453 set it in every normal session (not High Contrast, not a slideshow).
Limits: scheme-switch, 12 switches: exactly 1 theme change before the palette, 3 in total, palette live median <= 300 ms (v50 180; spec budget 1000); gc-idle anon <= 248 MB (v50 260), 3 runs. One Codex round and one fix batch; if review fails twice, leave D2 out.

### Not built
- B: no known cause. After A the swiped cards are the settled ones, not fresh copies, so measure again first; still 7 to 8 ms -> one Mutter-profiled pair next round.
- E: about 2 MB once D2 holds one theme. Moving 534 rules to a second sheet changes tie order (St: load order wins), stock's reload copies custom sheets into the other variant, and substitution compares sheet lists.
- F: Quick Settings detail pages are daily first uses (Wi-Fi, Bluetooth, sound); Focus popup and wallpaper row are 1 to 2 MB each with their own lifecycle. Decide after a census with C and D2 in.
- A drop timer for C, a schedule predictor or a fade for D2: more states for no measured gain.

### Results (desktop, quiet machine, version 50 against 51, medians of 3 runs)
- **Overview swipe, 12 windows per desk:** first frame 49.2 -> 10.1 ms (stock 27.8), first use 74.4 -> 13.7 (stock 29.2), later frames 6.3 -> 6.5.
  With the standard set of windows 23 -> 6 ms. Every other scenario of `abfinal` is within 1 ms, first uses within 2.
- **Edit page:** cold press to paint 98 ms, warm 10 ms. Actors at rest 4,668 -> 4,292.
  **Laptop, 2026-12-23** (Core 5 320: 2 cores at 4.6 to 4.8 GHz, 4 at 3.4 GHz; 1.667, Large Text): 183 ms on a fast core, 550 to 600 ms on a slow one (CPU time
  180 to 540 ms), over 1 s under load 10. Most of it is one style pass over 310 actors, none styled twice; garbage collection wasn't traced. So the 250 ms limit
  holds on fast cores only. Fable kept the lazy build for v74: building after the first Quick Settings use would bring the 376 actors and 4 to 5 MB back to nearly every session.
  **Known limit:** the first Edit press of a session can take about 0.6 s. The probe now judges CPU time, limit 700 ms, to catch the cost doubling.
- **One theme:** the palette is live after 226 ms instead of 150 (locked 200), one change before it and three in total.
- **Memory:** malloc in use after login 182.7 -> 161.4 MB (themes -18.2). Anonymous memory after GC about 261 -> 253 MB (6 runs of 51), so the 248 MB
  limit of section 6 is missed: the freed space stays in the process as holes that later allocations reuse. After an explicit trim it is
  237 -> 210 MB. Fable decided to ship it: the limit had assumed that freed memory goes back at once.
- **Tried, not kept:** no idle validation of the other default sheet, to leave fewer holes: 254.7 against 255.5 MB.
- **First search after login** (141 -> 159 ms in an earlier run) was machine load: 75.9 against 76.1 ms on a quiet machine, and 80 against version 44's 85.

**For a later round:** widgets and their wrappers hold about 29 MB more than stock and our compiled JavaScript 18 MB. The largest closed trees are the
Quick Settings detail pages (959 actors) and grid (505), the app drawer (381) and the desktop menu (324). Validating stylesheets once, when they are
generated, would remove a parse from the first switch.

## Rev — Version 54: each theme sheet is validated once (2026-12-17)

St only logs parse errors in a theme's default sheet, so each generated default sheet is first parsed on its own (`validateShellSheet`). That parse
ran again at every login, for both variants, although the files had not changed.

- After the parse succeeds, the set's manifest data gets `validated: true`. The manifest already holds the content id and, in `config`, the
  GNOME Shell version and the generator's identity. A manifest whose config doesn't match is never used, so the flag needs no id or version of its own.
- `_validateShellDefault` skips the parse when the manifest says `validated: true` and the file's stamp is the one that was just checked
  against the content id. A file that differs from its id is rejected as before, and a file that changed after that check is parsed.
- The other variant's snapshot is saved after its check instead of before, so the manifest can record it. A set that came from the disk cache takes
  the new manifest's stamp when that is rewritten. Otherwise the next light/dark switch would go through stock's reload.
- Manifests from version 53 and older have no flag: one more parse per variant after the update.

**Checks:**
- Probe step `dynamicColorPerformance` counts off-stage validations: 0 when dynamic color restarts with an unchanged wallpaper, at most 2 for a
  wallpaper change, and 0 for a light/dark switch.
- `tools/dynamic-color-test.js`: a recorded sheet is not parsed, a rewritten one is, a different one is rejected, and a missing or malformed record is parsed.
- `tools/performance-test.js`: a warm startup parses the default sheet once, for the theme itself.
- **Timing, on a quiet machine, read by hand** from `PROBE_MODE=scheme-switch PERF_REPS=6`: first switch at most 300 ms, median of the 12 at most
  240 ms. The probe's own check only fails above a 300 ms median.

No memory is saved: the version 51 trial without idle validation measured 254.7 against 255.5 MB.

## Version 54: profile of the overview swipe's later frames, no change (2026-12-17)

Later frames of a closing overview swipe took 6.5 ms against 2 to 3 ms in stock. Code was to be written only if one cause held at least
1.5 ms per frame. None does, so nothing changed.

Measured with 12 windows on 3 desks at 1.667, first repetition left out, on a machine that was also running other work. The profiler slows both
sides, so only the differences count.

| Mean per swipe frame, both profilers on | Andromeda | Stock |
|---|---|---|
| Relayout | 4.55 ms | 2.33 ms |
| Painting | 2.73 ms | 1.79 ms |
| Finishing the layout | 0.63 ms | 0.43 ms |

Time per swipe frame in Andromeda's own methods and the stock layout classes, from a recorder around each call, without the profilers (highest of 4 repetitions):

| Cause | ms |
|---|---|
| Window title headers (`PreviewHeader` allocation, 24 per frame) | 1.19 |
| `WorkspaceLayout` allocation, stock's code, without its children | 1.14 |
| Soft shadows, painting | 0.45 |
| Everything else | 0.24 or less each |

- **Window title headers** are fully transparent during a swipe but are laid out on every frame, because their width follows the window preview.
  A draft that skips this while the headers are transparent lowered the allocation of the desk views from 2.7 to between 1.6 and 1.9 ms.
  That is below the limit, and it would not bring later frames down to the 4.5 ms goal. It is the first candidate if this is taken up again.
  A fix has to lay the headers out again before the first frame that shows them, also after a canceled swipe.
- **After the release** the only large item is `_finishHide`, about 18 ms per close. It runs stock's work for the hidden overview, including destroying
  the desk views, after the overview has closed. It is a single cost, not one in each frame.

## Rev — Version 55: taskbar order, Mira taps, idle Agents, Alt+Tab release (2026-12-18)

Picked by the user from the v51 candidate list (items 2, 3, 8, 9 and 10) plus the Alt+Tab release gap.
Line numbers are from master 5562000d9. Every new check also runs on v54, where it has to fail.

### 7. The taskbar checks its order once per sync

Today `bar.sync()` (`features/taskbar.js:5534`) calls `this.row.get_children().filter(...)` once for each app to find that app's
slot (`5612-5615`). With N apps on M bars that is `M * (N + 2)` row walks for each queued sync, and a sync is queued on every focus-app
change. `_syncIconGeometry()` (`8603`) then walks the row again for every window (`iconGeometry`) and every bar (`syncIconPhase`, `5843`).

- `bar.sync()` builds the list of active app slots (same filter as `5612-5614`) once before the app loop. Inside the loop it keeps that
  list in step with its own changes: a slot added with `add_child`, and each `set_child_below_sibling` / `set_child_above_sibling` move.
  Nothing else changes the row inside the loop.
- `_syncIconGeometry()` reads each bar's visible slots (`5843`) once per call and passes them to `iconGeometry` and `syncIconPhase`. The
  list lives only for that call.
- **The row order after every sync is the same as before**, for every mix of added, removed, removing, window-title and fading slots.
  Put the ordering step in a pure function in `lib/taskbarOrder.js`. A host test (`tools/taskbar-order-test.js`) checks it against a copy of the
  current algorithm on at least 500 seeded random cases, and checks the row-walk counts below with a fake row.
- **Limits:** one bar, 20 apps, a focus-app change: at most 3 row walks in `bar.sync()` (v54: 22). `_syncIconGeometry()` with 20 apps and
  30 windows: at most 1 row walk for each bar, 2 when finishing a launch card may destroy slots (v54: 30 or more). Probe step `taskbarRowWalks` counts them by wrapping `bar.row.get_children`.
- Known limit: while the shortcut numbers show (Super held), a sync walks the row once more for the badges, so 4 in all. Rare and about
  0.05 ms; not worth a shared list.

### 8. A tap on Mira's shortcut does not leave Whisper loaded

Pressing the shortcut sends `start` right away (`features/voice.js:775`), so a hold records from its first moment. `start` begins loading
Whisper in the speech worker (`andromeda-rambler.py:1257`). A tap (under `TAP_TIME`, 300 ms) then sends `cancel` and opens the text prompt.
The load is not canceled, so a tap to type leaves Whisper in memory for `MODEL_IDLE_SECONDS` (300 s).

- When a session is canceled while the load it started is still running, and no other session has started since, the rambler cancels
  that load and drops the engine (`_drop_engine`, which ends the speech worker).
- When the load had already finished before the cancel, nothing changes: the 300 s idle timer runs as today.
- A hold works as today: the load still starts at the press, and a hold right after a tap loads again.
- **Tests** (`tools/rambler-helper-test.py`, fake worker whose load takes 1 s): a cancel 100 ms after `start` ends the worker within 1 s and
  leaves no idle timer; a `stop` after a 2 s hold gives a result as today; a cancel after the load finished keeps the worker and arms the
  300 s timer. The first one fails on v54.
- **Real check (manager):** with the English model installed, 10 taps in a row leave no `--worker speech` process 2 s after the last tap.
- Known limit: a tap that ends just after the worker becomes ready, before `_dictate()` starts the load, arms the 300 s timer as in v54.
  A narrow timing window, and the cost is v54's. A canceled tap also keeps the worker, and arms the 300 s timer, while a `status`
  request waits on it; that happens only when Mira takes over from Dictation in another language, or when the status overlaps an NPU to CPU
  retry. Same cost as v54.
- **Result (desktop, English model, silent fake microphone, since the desktop has none):** 10 taps of 150 ms. v54 keeps a speech worker
  with Whisper loaded (378 MB) 2 s and 8 s after the last tap; v55 has none.

Not built: `VoiceFeature.enable()` starts the rambler and its speech worker at login when the model is installed (`features/voice.js:300`,
`_engine_info`). The worker imports OpenVINO without loading Whisper and ends after 300 s. Measure its memory first; build only if it
holds more than 100 MB.

### 9. Agents does no work while idle: nothing to build

With Agents on, no session and the list closed, the code map found no timer, process scan or file monitor running. The 60 s prune timer
(`features/agents.js:691`) runs only while the chip or menu is shown, `/proc` is read only for existing sessions, and the
`~/.claude/sessions` monitor starts with the first Claude report. What stays connected is signal handlers that only queue an idle
sync, and the `RemoveNotification` check (`features/agents.js:179-203`), one string compare per call. Nothing changes.

### 10. Alt+Tab release: profile first

v51 baseline, warm medians: releasing Alt after the switcher has opened takes 16.8 ms in v50 against 3.2 ms in stock (v44: 13.6). A quick
tap is already faster than stock (4.0 against 17.1), and a hold release is 7.3 against 3.2. Andromeda uses its own switcher
(`features/quickSwitch.js`); release runs `_finish()` (`442-447`): `close()`, then `Main.activateWindow()`, then about a dozen
focus, key-focus and restack handlers in other features.

- Profile like section "Version 54: profile of the overview swipe": record the time in `_finish()`, `close()`, `Main.activateWindow()`
  and each handler on the release, with 8 windows at 1.667, highest of 4 repetitions after the first.
- Write code only if one cause holds at least 3 ms of the release frame. Otherwise record the table here and change nothing.

### Results (2026-12-18, master 5562000d9, 8 windows at 1.667, 5 repetitions, desktop with other work running)

| Release | Latency warm (2 plain runs) | First-frame update warm | Marked "phase" |
|---|---|---|---|
| Alt-tab (release during the open animation) | 17.8 / 19.8 ms | 3.5 / 4.2 ms | yes |
| Alt-tab-hold (release after the animation) | 6.9 / 7.9 ms | 3.4 / 4.4 ms | no |

The 17 ms is mostly waiting: the release lands while the switcher's open animation is still drawing, so its first frame waits for the
next frame slot (previous frame younger than 20 ms in most repetitions). Andromeda's own work on the release frame is about 3.5 ms.
With the recorder on, the timing shifted out of phase and the same release took 7.2 ms.

Recorded time over the whole 350 ms release (21 frames), highest-cost repetition kind, warm:

| Cause | ms in total |
|---|---|
| Rounded window corners painting (`WindowCornersEffect.paint`, 26 calls) | 5.6 to 6.3, about 0.3 per frame |
| Taskbar icon geometry pass (`_syncIconGeometry`, one call), of which `_iconBounds` (44 calls) | 2.5 to 2.7, 1.9 to 2.1 |
| Soft shadows painting (124 calls) | 2.5 to 2.6 |
| Taskbar app sync (`_syncApps` -> `bar.sync`) | 1.5 to 1.7 |
| Switcher teardown (`_destroyPopup`) | 1.3 to 1.6 |
| Window corners `_sync` | 1.0 to 1.1 |

Each total covers all 21 frames, so it is also the most any one cause can take on the release frame. Only corner painting totals more
than 3 ms, and it is 26 calls of about 0.24 ms. `Main.activateWindow()` runs inside `_finish()` and the switcher's `close()`, and their
total is 1.6 ms. No single cause holds 3 ms of the release frame, so nothing here changes. Section 7 already removes most of `_iconBounds`'s row walks,
the largest single call on the release. Recorder: v54's swipe recorder with every feature's methods added.

## Rev — Version 56: dictation lookups, idle Focus panels (2026-12-18)

The user asked for a last optimization pass on v56 instead of a full sweep. Candidates come from a code map of master 38ad1efdc; two were dropped after reading the code: starting `desktop-drop.js` on the first drag (its drop
surface has to exist before a drag enters the desktop) and narrowing the `/dev` monitor in `lib/hidppBattery.js` (rare events, cheap).

### 11. A second dictation within a minute asks the model server again

`RamblerSession` warms the tidy model 300 ms into a hold, at most once a minute (`WAKE_INTERVAL`). Within that minute `_prepared`
is null after `_reset()`, so the next dictation runs `_dictationModel()` after the release: `findServer`, `listModels`,
`modelLoaded`, and in `chatRoute()` a `GET /api/version`, because `textChatVersions` is a WeakMap keyed by the server object that
`findServer()` makes fresh each time. That is 4 to 6 loopback requests between release and the first token.

- Keep the last resolved model (`{model, time}`) in `RamblerSession`. A press within `WAKE_INTERVAL` of that time sets `_prepared`
  to it instead of null. A request failure or deadline drops the entry the request used, so the next dictation looks again.
  A cache hit rechecks available memory and asks Ollama whether the model is still loaded only if a cold load would not fit.
  `_reset()` keeps the cache; `destroy()` and a change of `local-model-server`, `voice-local-model` or `local-model-name` drop it.
- `chatRoute()`: key the Ollama version cache by the string `${server.url}\n${server.socket ?? ''}` in a Map, not by the server
  object. Drop an entry when a request to that server fails with no-server or a connection error.
- `tools/rambler-session-test.js`: two dictations 10 s apart with the fake mira make one `resolve` call, not two; a third after a
  failed request resolves again. `tools/local-model-test.js` (or the test that covers `chatRoute`): two calls with two fresh server
  objects for the same address fetch `/api/version` once.
- Result: on the second dictation 10 s later, 8 → 1 requests from release to first token (including generation). Across both dictations, model resolves fell from 2 → 1.
- Known limit: a server that stalls past the connect deadline and comes back at the same address with another Ollama version keeps the old route until the Shell restarts or a request fails.
- Review round 2 (v56): the cached model is used only while a cold load of it would fit in available memory (`localModelFits(size, false)`). On a
  machine where it wouldn't, every dictation runs the full discovery with its residency check, as before item 11, so a model the server
  unloaded or a restarted server within the minute can't slip past the memory guard.

### 12. Closed Focus panels don't build or sync

`FocusFeature.enable()` builds two `FocusPanel`s for the chip's popup (`_page`, `_bubble`) and a third for the Quick Settings tile
(`features/focus.js:113-116, 555-561`), each with a `FocusDial` drawing area. `sync()` (`:354`) runs every view's `sync()` on every
tick (once a second while a session runs), mapped or not, so a 90-minute session sets texts and queues dial repaints in three
closed panels 5,400 times.

- Build `_page` and `_bubble` in the chip popup's first pre-show `open-state-changed` signal, and sync the visible panel there
  on each open so GNOME can focus its first control. Build the tile's panel the first time its menu opens.
  Code that reads `_page`/`_bubble` before then treats them as absent. The ending popup
  (`_queueEndingPopup`) builds them before it opens.
- `sync()` calls `view.sync()` only for mapped views; each `FocusPanel` syncs once on `notify::mapped` when it becomes mapped, so
  an opening popup never shows a stale frame. `countdownVisible()` (`:384`) already asks the views and stays as is.
- `tools/focus-test.js`: enable builds no `FocusPanel`; the first popup open builds two and the first tile-menu open one; a
  running session's tick syncs no unmapped panel; a panel mapped mid-session shows the current remaining time.
- Result: enable built 218 → 21 actors in the Focus fixture, including 3 → 0 FocusPanels. Each tick with all three panels closed made 3 → 0 panel `sync()` calls.

