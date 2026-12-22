# 152 Taskbar attention: hop, then hold

User request 2026-12-20 (the user lifted the v58 feature freeze for this one feature): when a window asks
for attention, the taskbar shows it, doing the same job as the flashing taskbar button on Windows 11 and
the Dock bounce on macOS, without copying either. The user picked "hop, then hold" from the mockups
(Design canvas "Taskbar attention mockups", Animated flows page) and asked that it also work while the
taskbar is hidden, with the icon jumping out of the screen edge, and that fullscreen be decided (it waits).

Precedent (public sources):
- **Windows** (`FlashWindowEx`, `FLASHWINFO`, Microsoft Learn): the taskbar button flashes a set number of
  times (`uCount`) and with `FLASHW_TIMERNOFG` keeps flashing or stays highlighted until the window comes to
  the foreground. An auto-hidden taskbar slides up while a button flashes.
- **macOS** (`NSApplication.requestUserAttention(_:)`, Apple developer docs): an informational request
  bounces the Dock icon once; a critical request bounces it until the app is activated or the request is
  cancelled.
- **GNOME / Mutter**: a window asks through `_NET_WM_STATE_DEMANDS_ATTENTION` or the urgency hint
  (`MetaWindow:demands-attention`, `MetaWindow:urgent`; `MetaDisplay::window-demands-attention`,
  `::window-marked-urgent`). Mutter clears `demands-attention` when the window is focused. Stock Shell posts
  an "is ready" notification (`windowAttentionHandler.js`); Andromeda blocks that by default
  (`ready-notifications-block-enabled`, `features/readyNotificationsBlock.js`), so today nothing shows.

## Behavior

### Which windows count
- A window **needs attention** from the moment `global.display` emits `window-demands-attention` or
  `window-marked-urgent` for it until any of: it becomes the focus window (`global.display.focus_window`,
  or its root ancestor is), both `demands_attention` and `urgent` are false, or it is unmanaged.
- Ignore windows that are `skip_taskbar`, not `NORMAL`/`DIALOG`/`MODAL_DIALOG`, hidden players
  (`isHiddenPlayerWindow`), or the focus window at the time of the request. A transient dialog counts for its
  root ancestor's app (`find_root_ancestor()`); clear it when that ancestor or the dialog is focused.
- Windows that already need attention when the feature starts get the held state with no hops at once; on a
  shown bar their repeat (Hops) starts 4 s later.
- An app button needs attention while any of its app's windows does (`appWindows(app)`, all desks); a window
  button (`taskbar-window-titles`) while its own window does.
- New key `taskbar-attention` (b, default true), summary "Show apps that need attention", description
  "Hop the taskbar icon and mark it red when a window needs attention". Prefs row in Home screen > Taskbar,
  after "Notification dot on app icon": title **"Show apps that need attention"**, subtitle **"Hop the icon
  and mark it red when an app asks for you"**. Add it to `lib/settingsIndex.js` like `taskbar-notification-dots`
  (keywords: taskbar, attention, urgent, flash, bounce, alert). Off = no hops, no red, no lone icon, no mark.
- Do Not Disturb and Focus don't suppress it: the app is waiting for the user, not notifying.

### Held state (no motion)
Colors are Material error roles. `dynamicColor.js` supplies them from the scheme (`c.error`,
`c.errorContainer`, `c.onErrorContainer`), with these static fallbacks in `stylesheet.css`:

| Part | Dark | Light |
|---|---|---|
| Window button fill (titles on) | `#8c1d18` | `#f9dedc` |
| Window button label | `#f9dedc`, weight 600 | `#410e0b`, weight 600 |
| App button halo (icons only): circle the size of `appButton` behind the plate | `#8c1d18` | `#f2b8b5` |
| Running line (indicator) | `#ef4b3f` | `#b3261e` |
| Overflow button halo and line | as app button | as app button |
| Edge mark, lone icon ring | `#ef4b3f` | `#b3261e` |

- The running line keeps its normal length and position; only its color changes. A minimized window's line
  turns red too.
- The red state replaces the focused look on a window button only if the window is not focused (by
  definition it never is). Hover and press feedback still draw on top.
- A notification dot (spec 85) on the same button stays.
- High contrast: same roles; no glow anywhere in this feature.
- Accessible description of a button that needs attention: **"Needs attention"** (set on the button's
  accessible object, cleared with the state).

### Hops (taskbar visible)
- On a new request, the button's icon (plate, icon, shadow, notification dot: what `_setIconTravel`
  moves) hops **3 times** away from the screen edge (up on a bottom bar, right on a left bar, left on a
  right bar):
  - lift **16 dp** (normal) / **12 dp** (compact), as `attentionHop` in `taskbarSizes()`;
  - each hop: **300 ms** out with ease-out (`cubic-bezier(0.2, 0.8, 0.3, 1)`), **300 ms** back with ease-in
    (`cubic-bezier(0.6, 0, 0.9, 0.4)`), then a **2 dp** rebound: 90 ms out, 90 ms back;
  - next hop starts **840 ms** after the previous one started; the sequence ends at **2.46 s**.
- The red fill or halo fades in over **500 ms** from the start of the first hop; the line turns red at once.
- Use `motionTimeline` / `adjustAnimationTime`, as the launch hop does. A launch hop, bounce or drag on the
  same button wins: stop the attention hops and keep the red. Don't start hops while a menu or the previews of
  that bar are open; the red still shows, and that request plays no hops later.
- The hop draws past the bar edge (16 dp above a 56 dp bar). The bar must not clip it (no `clip_to_allocation`
  on the path, as for the launch ring), and it must not change the bar's allocation or input region.
- A second request from a window that already needs attention does nothing. A request from another window of
  the same app starts a new sequence only if none is running on that button.
- **Repeat** (user request 2026-12-22): while the button still needs attention, the 3-hop sequence plays again
  **4 s** after the previous one ended (a **6.46 s** cycle; hops fill 38% of it), until the state clears. Why 4 s:
  the gap is clearly longer than the 2.46 s run, so each run reads as a fresh call and not as a constant wobble
  (3 s puts motion at 45% of the cycle), yet a glance back at the screen still meets a run within about 6 s
  (5 s stretches that to 7.5 s). Precedent: a critical macOS request bounces until the app is activated; Windows
  keeps the button flashing or highlighted until the window comes to the foreground.
  - The pause is one `GLib.timeout_add` per looping button (`ATTENTION_REPEAT_PAUSE` in `lib/attentionMotion.js`),
    armed when a run ends and removed when the state clears, the button or bar goes away, or the feature
    disables. No timeline or frame runs during the pause.
  - Repeat runs use the same curve and lift; the fill doesn't fade again (only the first run fades it in).
  - A repeat plays only where a first run may: bar shown (`taskbar-always-show`), not fullscreen, animations on,
    no menu or previews of that bar open, button mapped, no launch hop, bounce or drag on it. If a run is due
    while one of these blocks it, it is skipped and the loop rests; the next `_syncAttention()` with nothing
    blocking (menu or previews closed, fullscreen left, desk shown) arms a fresh 4 s pause.
  - A new request from another window of the same app while the pause runs plays at once and restarts the cycle.
  - The overflow button and window buttons (titles on) repeat the same way.
  - A hidden bar does not repeat, also while it is revealed (edge hover, overview): the lone icon jumps once, then the edge mark holds, as below. Jumping out of the
    screen edge over the user's work every few seconds would be far more intrusive than a hop on a shown bar.
- The overflow button hops (its `iconBox`) when the button that needs attention is in the overflow popup; the
  row in the popup gets the held state, no hops.

### Taskbar hidden (`taskbar-always-show` off, bar stashed)
The bar stays hidden. A **lone icon** jumps out of the screen edge instead:
- A new actor per bar, added with `Main.layoutManager.addChrome(actor, {trackFullscreen: true})`, stacked
  like the bar's edge strip (`_syncStacking`), not reactive to the pointer except as below.
- Content: the app's `IconPlate` at `iconPlate` size (40 / 28 dp) on a circle of `appButton` size filled with
  the halo color, ring **2 dp** in the mark color, shadow `0 2px 8px rgba(0,0,0,0.35)`.
- Position along the edge: the center of the button's plate as it would be on the revealed bar (the overflow
  button's if the app is in overflow). Use the bar's resting layout; don't reveal the bar to measure.
- Motion: starts fully past the screen edge; **3 jumps**: **320 ms** out (ease-out) to a peak where the
  circle's inner edge is **16 dp** from the screen edge, **320 ms** back (ease-in) until fully past the edge
  again; the next jump starts **840 ms** after the previous one started (ends at **2.32 s**). No rebound.
  It is out of sight between jumps. Then destroy it.
- Clicking the lone icon while it is visible activates the waiting window (same as clicking the button).
- **Edge mark** after the last jump: a bar **28 × 4 dp** (normal) / **24 × 3 dp** (compact), corner radius
  2 dp on the two corners away from the edge, in the mark color, centered on the same position, flush with the
  screen edge (on a side bar: **4 × 28** / **3 × 24** dp, against that edge). Fades in over **200 ms**.
  Chrome with `addChrome(mark, {trackFullscreen: true})` and `reactive: false` (Shell 51's `addChrome` takes only
  `trackFullscreen` and `affectsStruts`; a non-reactive actor already lets clicks through). Fade it with a
  `motionTimeline` or `Clutter.PropertyTransition`, not `ease()`: Shell's `ease()` turns off unredirect for every
  monitor while it runs, which would break direct scanout of a fullscreen game on another monitor.
- The mark hides (fade 120 ms) when the bar shows (edge hover, overview, drawer, any reveal) and comes back
  when the bar stashes again while attention is still pending. It goes away when attention clears.
- A reveal while the lone icon is jumping cancels it; the button then shows the held state with no hops.

### Fullscreen
- Nothing of this feature draws over a fullscreen window (`monitor.inFullscreen` of the bar's monitor): no
  hops, no lone icon, no edge mark. The button still takes the held state out of sight.
- Requests that arrive while the bar's monitor is fullscreen are **queued per bar**. When fullscreen ends,
  if attention is still pending: play the hops (bar shown) or the lone icon jumps (bar hidden) once, then the
  edge mark if hidden. Several queued windows play one sequence. With the fullscreen bar slide on, the hops
  wait until the bar's slide-in completes (`isTaskbarSlidingIn(bar)`; ending the slide, completed or canceled, calls
  `_syncAttention()`), so the slide's clip never cuts the first hop. The slide registers after the taskbar's own
  `in-fullscreen-changed` handler, so the replay first looks again from a `GLib.idle_add` (`_attentionReplayId`).
  While the hop waits, a fill not yet seen stays at opacity 0 and fades in with that hop.
- The bar on another monitor that isn't fullscreen plays normally.
- If the fullscreen window itself asks, it is focused, so nothing happens.
- No `disable_unredirect()` is needed: nothing paints over fullscreen.

### Clicking
- Clicking an app button that needs attention activates **the waiting window** (the most recent request among
  the app's waiting windows) with `Main.activateWindow`, even when the app has several windows on the desk or
  is focused (skip the previews and minimize paths). Middle click keeps its new-window behavior.
- Clicking a window button works as today (it already activates its own window).
- Focusing the window by any means (Alt+Tab, overview, click on the window) clears the state at once: no fade
  for the hold, the line returns to its normal color immediately.

### Window previews (`features/taskbarPreviews.js`)
- A card whose window needs attention: **2 dp** ring in the mark color, offset **2 dp** outside the preview's
  rounded rect (radius 12 + 2), and its title in the error color: `#f2b8b5` on the dark popup, `#8c1d18` on
  the light popup, weight 600. Updates live while the previews are open.

### Reduced motion and animations off
- No hops and no lone icon. The held state and line appear at once; on a hidden bar the edge mark appears at
  once. Fullscreen queuing still applies to the mark.

## Out of scope
- No sound (sound scope rule). No notification. The "is ready" notice stays blocked as before.
- GDM / lock screen: the taskbar isn't there; nothing to do.

## Known limits
- A monitor hotplug while a request waits behind fullscreen drops the queued sequence (Shell rebuilds its monitor
  objects); the button stays red and the edge mark still follows the bar. Rare: needs a display change during
  fullscreen. (review c1)
- A request that arrives while a menu or this bar's previews are open plays no hops when they close; the red
  shows at once, and the repeat starts 4 s after they close. Intended (Hops section).
- Titles on, bar stashed: if a second window of the same app asks while the lone icon still jumps from the first
  window's slot, clicking the icon opens the latest waiting window (the second), not the first. Both are waiting;
  rare. (review fix1)
- Titles on: when a waiting window on another desk has no visible taskbar target (no window button and no app
  button on this desk), its hops wait and play when its desk is shown, if it still waits. If the app still has an
  app button on this desk, that button hops at once. The red state is right either way. (review fix1)
- Opening the overview while a request waits behind fullscreen shows the held fill; if nothing else resyncs the bar,
  the first hop after leaving fullscreen fades that fill in again from 0. Cosmetic, needs the overview in between. (review slide)
- While the 250 ms slide-in holds the replayed hop, every unseen fill on that bar stays clear, also for a second app that
  gets no hop; its red appears when the slide ends. (review slide 2)
- Fullscreen re-entered and left again within the 250 ms slide-in: the carried-over hop doesn't re-arm the idle, so it can
  start before the new slide registers and be clipped briefly. (review slide 2)

## Testing
- Unit tests: put the timing curve (hop and jump offset at time t, sequence length) in a pure `lib/` module
  (for example `lib/attentionMotion.js`) and test it for real.
  Also test `ATTENTION_REPEAT_PAUSE` (4000) there.
- Probe steps (add to `tools/probe/probe-ext/extension.js` and `tools/probe/coverage.json`):
  1. open a test window, focus another, call `window.set_demands_attention()`; expect the app button to carry
     the attention style class and accessible description, and an attention hop timeline to run;
     after the run ends, expect a repeat pause armed (`_attentionRepeatId`) and no timeline; with the pause cut
     short by the probe, expect a second run; open the button's menu while a run is due and expect no run and
     no pause until it closes;
  2. focus the window; expect the state gone;
  3. with `taskbar-always-show` false and the bar stashed, request again; expect the lone icon actor, then the
     edge mark after the sequence, and no bar reveal;
  4. with a fullscreen window on the bar's monitor, request; expect no lone icon, no mark, no hop; leave
     fullscreen; expect the queued sequence;
  5. titles on: expect the window button styled and the app's other window buttons untouched;
  6. `taskbar-attention` false: no state.
- Check at scale 1, 1.667 and 2, compact and normal, bottom and side bars, light and dark.
