# 152 Taskbar attention: hop, then hold

User request 2026-12-20 (the user lifted the v58 feature freeze for this one feature): when a window asks
for attention, the taskbar shows it, doing the same job as the flashing taskbar button on Windows 11 and
the Dock bounce on macOS, without copying either. The user picked "hop, then hold" from the mockups
(Design canvas "Taskbar attention mockups", Animated flows page) and asked that it also work while the
taskbar is hidden, with the icon jumping out of the screen edge, and that fullscreen be decided (it waits).

**Rev 3 (user, 2026-12-22): bigger bounce, soft pulsing glow.** The user found the first look too subtle and asked for a
red glow; strong glows were "way too strong", so they picked mockup **G** (canvas page "Bigger bounce, soft glow"): twice the
bounce, and a soft red glow around the icon that pulses slowly, in place of the solid circle. The old circle was
hard to see because dynamic color pulls the error role toward the wallpaper (salmon `#ffb4a3` on a green scheme), so the
glow and the marks now use a fixed red.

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
The glow, line, edge mark and preview ring are the same fixed red in every scheme and in light and dark:
`dynamicColor.js` must not write them. The other parts are Material error roles that `dynamicColor.js` supplies from
the scheme (`c.error`, `c.errorContainer`, `c.onErrorContainer`), with these static fallbacks in `stylesheet.css`:

| Part | Dark | Light |
|---|---|---|
| Window button fill (titles on) | `#8c1d18` | `#f9dedc` |
| Window button label | `#f9dedc`, weight 600 | `#410e0b`, weight 600 |
| Running line (indicator), edge mark, preview ring | `#dc3a30` | `#dc3a30` |
| App button glow (icons only), overflow button glow, lone icon glow | see Glow | see Glow |

- The running line keeps its normal length and position; only its color changes. A minimized window's line
  turns red too.
- The red state replaces the focused look on a window button only if the window is not focused (by
  definition it never is). Hover and press feedback still draw on top.
- A notification dot (spec 85) on the same button stays.
- High contrast: same colors and glow.
- Accessible description of a button that needs attention: **"Needs attention"** (set on the button's
  accessible object, cleared with the state).

### Glow (app buttons with icons only, overflow button)
- One `St.DrawingArea` paints a soft `rgb(226, 54, 44)` radial gradient centered on the icon plate or the overflow
  icon box. Its profile combines the alpha of these two outer shadows.

  | Bar | Inner shadow | Outer shadow |
  |---|---|---|
  | Normal | `0 0 6px 2px`, alpha 0.85 | `0 0 22px 7px`, alpha 0.5 |
  | Compact | `0 0 4px 1px`, alpha 0.85 | `0 0 12px 4px`, alpha 0.5 |

  St needs a fill to paint an outer `box-shadow`. That fill would show through transparent app icons and gaps between
  the overflow mini icons. The gradient uses a radius 1 dp inside the plate edge as its reference. Outside that
  radius, each shadow uses Gaussian falloff with a standard deviation of half its blur radius. Inside it, the
  combined alpha fades to zero at 60% of the radius. The outer tail eases to zero over the last quarter of the
  outer blur, at a distance of outer spread plus outer blur from the reference radius.
- It moves with the icon, sits below the plate, draws past the bar's edge like the hop, and changes neither the bar's
  allocation nor its input region.
- At rest, the owning monitor's screen edge and both ends of the bar cut the glow, leaving it room to hop inward.
  The cut at the monitor edge moves with the bar while it stashes or slides.
- **Pulse.** The opacity of the glow as a whole goes 0.40 → 0.95 → 0.40, ease-in-out each way, three times per hop cycle
  (7.06 s at normal animation speed, so one pulse is 2.35 s). The pulse passes through a low point between an uninterrupted
  pause and the next run. The first run also multiplies in the 500 ms fade-in.
- The pulse uses the phase curve in `lib/attentionMotion.js`. The hop timeline advances it at the selected animation speed.
  During the pause, an unscaled timeline advances it for 4 s of real time and starts the next run when it completes. Only
  the drawing area's opacity changes on each frame of the pause.
- The glow pulses on a mapped button on a shown or revealed bar outside fullscreen with animations on. Menus and previews
  leave the pulse and hops of an active run alone. Opening either during a pause cancels the pause and sets the glow to the
  hold opacity of **0.70**. If the run ends while the popup is open, the glow steps to **0.70**. In either case, closing
  the popup starts a fresh 4 s pause when the button can repeat. The glow also holds at **0.70** when motion is disabled.
- Window buttons (titles on) keep the still red fill and get no glow; they do get the bigger hops.

### Hops (taskbar visible)
- On a new request, the button's icon (plate, icon, shadow, notification dot: what `_setIconTravel`
  moves) hops **3 times** away from the screen edge (up on a bottom bar, right on a left bar, left on a
  right bar):
  - lift **32 dp** (normal) / **24 dp** (compact), as `attentionHop` in `taskbarSizes()`;
  - each hop: **380 ms** out with ease-out (`cubic-bezier(0.2, 0.8, 0.3, 1)`), **380 ms** back with ease-in
    (`cubic-bezier(0.6, 0, 0.9, 0.4)`), then a **4 dp** rebound: 110 ms out, 110 ms back;
  - next hop starts **1040 ms** after the previous one started; the sequence ends at **3.06 s**.
- The red fill or glow fades in over **500 ms** from the start of the first hop; the line turns red at once.
- Use `motionTimeline` / `adjustAnimationTime`, as the launch hop does. A launch hop, bounce or drag on the
  same button wins: stop the attention hops and keep the red. Don't start hops while a menu or the previews of
  that bar are open; the red still shows, and that request plays no hops later.
- The hop draws past the bar edge (the plate rises 24 dp above a 56 dp bar). The bar must not clip it (no `clip_to_allocation`
  on the path, as for the launch ring), and it must not change the bar's allocation or input region.
- A second request from a window that already needs attention does nothing. A request from another window of
  the same app starts a new sequence only if none is running on that button.
- **Repeat** (user request 2026-12-22): while the button still needs attention, the 3-hop sequence plays again
  **4 s** after the previous one ended (a **7.06 s** cycle; hops fill 43% of it), until the state clears. Why 4 s:
  the gap is longer than the 3.06 s run, so each run reads as a fresh call and not as a constant wobble,
  yet a glance back at the screen still meets a run within about 4 s. Precedent: a critical macOS request bounces until the app is activated; Windows
  keeps the button flashing or highlighted until the window comes to the foreground.
  - Each looping button uses one pause clock (`ATTENTION_REPEAT_PAUSE` in `lib/attentionMotion.js`). App and overflow
    buttons use the unscaled glow timeline. Window buttons (titles on) use a `GLib.timeout_add` and draw no animation
    frames during the pause. The pause starts when a run ends with no popup open and is cancelled when the state clears,
    the button or bar goes away, a popup opens, or the feature disables.
  - Repeat runs use the same curve and lift; the fill doesn't fade again (only the first run fades it in).
  - A repeat plays only where a first run may: bar shown (always or revealed), not fullscreen, animations on,
    no menu or previews of that bar open, button mapped, no launch hop, bounce or drag on it. If a run is due
    while one of these blocks it, it is skipped and the loop rests; the next `_syncAttention()` with nothing
    blocking (menu or previews closed, fullscreen left, desk shown) arms a fresh 4 s pause.
  - A new request from another window of the same app while the pause runs plays at once and restarts the cycle.
  - The overflow button and window buttons (titles on) repeat the same way.
  - A hidden or fullscreen-covered bar repeats with the lone icon instead (below); a revealed auto-hide bar repeats its hops.
- The overflow button hops (its `iconBox`) when the button that needs attention is in the overflow popup; the
  row in the popup gets the held state, no hops.

### Taskbar hidden or covered by a fullscreen window
**Rev 4 (user, 2026-12-22):** "since we're doing a cycle, no need to have the red outline at the bottom anymore. Have it bounce
every 3-5 seconds, for both autohide and fullscreen". The edge mark is gone while animations are on, and the lone icon
repeats like the hops do. This replaces the earlier rules that a hidden bar jumps once and that fullscreen waits.

This applies when the bar is stashed (`taskbar-always-show` off) and when its monitor is in fullscreen (`monitor.inFullscreen`)
with either setting, unless the overview shows the bar. The bar stays hidden. A **lone icon** jumps out of the screen edge:
- A new actor per bar and run, added with `Main.layoutManager.addChrome(actor, {trackFullscreen: false})` so that it also
  shows over a fullscreen window, stacked like the bar's edge strip (`_syncStacking`), not reactive except as below.
- Content: the app's `IconPlate` at `iconPlate` size (40 / 28 dp) with the same glow as an app button (Glow) at a still
  opacity of **0.95**. No circle and no ring: the user rejected a solid red disc.
- Position along the edge: the center of the button's plate as it would be on the revealed bar (the overflow
  button's if the app is in overflow). Use the bar's resting layout; don't reveal the bar to measure.
- The plate and glow start fully past the screen edge. Each of the **3 jumps** takes **320 ms** out (ease-out) and
  **320 ms** back (ease-in). At the peak, the whole plate is visible with a **20 dp gap** between the screen edge and the
  nearest side of the plate. The plate spans **20–60 dp** from the edge on a normal bar and **20–48 dp** on a compact bar.
  The clip leaves room for the glow at the peak, and its faint tail can meet the screen edge. Each jump starts **840 ms**
  after the previous one started. The run ends at **2.32 s**. No rebound. Destroy the actor after the run.
- **Repeat:** the next run starts **4 s** (`ATTENTION_REPEAT_PAUSE`) after the previous one ended, a **6.32 s** cycle, until
  attention clears. 4 s matches the shown bar; 3 s would be close to constant motion over the user's work, and 5 s is easier
  to miss. One GLib timeout per bar; between runs no actor, timeline or frame exists. When several apps wait, they take turns,
  one app per run. A new request during the pause plays at once and restarts the pause.
- Clicking the lone icon while it is visible activates the window whose request started that jump.
- A reveal while the lone icon is jumping cancels it. The revealed button hops, repeats and pulses like on an always-shown
  bar. A request that has yet to play (for example app B waiting behind app A's lone icon) hops as soon as the bar shows.
  Only requests that have played start with a fresh 4 s pause. When the bar stashes again, its next repeat uses the lone icon.
- **Edge mark, animations off only:** without motion it is the only sign on a hidden bar, so it stays there: a bar
  **28 × 4 dp** (normal) / **24 × 3 dp** (compact), corner radius 2 dp on the two corners away from the edge, `#dc3a30`,
  centered on the same position, flush with the screen edge (side bar: **4 × 28** / **3 × 24** dp). Shown and hidden without
  a fade. Not over fullscreen (`trackFullscreen: true`, `reactive: false`). It hides while the bar shows.

### Fullscreen
- The lone icon is an exception the user asked for to the fullscreen guard in AGENTS.md. Hold
  `global.compositor.disable_unredirect()` only while a lone icon exists on a fullscreen monitor, paired with
  `enable_unredirect()` on every end of the run (complete, stop, destroy, disable, fullscreen left). Between runs direct
  scanout returns. **Cost:** while an app waits behind a fullscreen game or video, Mutter composites it for 2.32 s of every
  6.32 s (37% of the time), which can cost frames or add a small hitch at each switch. The bar itself never shows, and the buttons take the held state out of sight.
- A request during fullscreen jumps at once if the lone icon is free. Other apps wait for their turn. Entering or leaving
  fullscreen cancels the current run. Only requests that have played start with a fresh pause.
- When fullscreen ends and the bar is shown, the button's hops start only after the bar's slide-in completes
  (`isTaskbarSlidingIn(bar)`; ending the slide, completed or canceled, calls `_syncAttention()`), so the slide's clip never
  cuts a hop. Requests that have yet to play, including requests that arrived during the slide or waited behind another
  app's lone icon, hop as soon as the slide ends.
- The bar on another monitor that isn't fullscreen plays normally.
- If the fullscreen window itself asks, it is focused, so nothing happens.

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
- No hops, no pulse and no lone icon. The held state and line appear at once; on a stashed bar the edge mark appears at
  once. Over fullscreen nothing shows; the mark appears when fullscreen ends if the bar is stashed.

## Out of scope
- No sound (sound scope rule). No notification. The "is ready" notice stays blocked as before.
- GDM / lock screen: the taskbar isn't there; nothing to do.

## Known limits
- A request that arrives while a menu or this bar's previews are open plays no hops when they close; the red
  shows at once, and the repeat starts 4 s after they close. Intended (Hops section).
- Titles on: when a waiting window on another desk has no visible taskbar target (no window button and no app
  button on this desk), its hops wait and play when its desk is shown, if it still waits. If the app still has an
  app button on this desk, that button hops at once. The red state is right either way. (review fix1)
- Titles on: when the bar falls back from titles to icons while an app waits, the slot's width clip cuts the glow at the
  sides during that short transition. (review 2)
- Titles on: a second window of the same app that asks while the lone icon jumps for the first, followed by a reveal during that jump,
  turns red at once but first hops after 4 s. (review 4)

## Testing
- Unit tests: put the timing curve (hop and jump offset at time t, sequence length) in a pure `lib/` module
  (for example `lib/attentionMotion.js`) and test it for real.
  Also test `ATTENTION_REPEAT_PAUSE` (4000) there.
- Probe steps (add to `tools/probe/probe-ext/extension.js` and `tools/probe/coverage.json`):
  1. open a test window, focus another, call `window.set_demands_attention()`; expect the app button to carry
     the attention style class and accessible description, and an attention hop timeline to run;
     after the run ends, expect a pulsing glow pause and no hop timeline. Cut the pause short to start a second run,
     then open and close the menu mid-run and expect the same hop timeline and a changing glow opacity throughout.
     If the menu is open at the end of the run or opened during a pause, expect the glow to hold and a fresh pause
     only after the menu closes;
  2. focus the window; expect the state gone;
  3. with `taskbar-always-show` false and the bar stashed, request again; expect the lone icon actor, no bar reveal and no
     edge mark; after the run, no actor and a pause armed; with the pause cut short, a second run; no pause after clearing;
  4. with a fullscreen window on the bar's monitor (bar set to always show), request; expect the lone icon mapped above the
     fullscreen window with unredirect held, then released after the run and after clearing mid-run; leave fullscreen;
     expect hops on the button and no lone icon; animations off: only the stashed bar shows the edge mark;
  5. titles on: expect the window button styled and the app's other window buttons untouched. With the bar stashed,
     request attention from two windows of one app in order and click the first window's lone icon while it jumps.
     Expect the first window to focus and the second to keep waiting;
  6. `taskbar-attention` false: no state.
- Check at scale 1, 1.667 and 2, compact and normal, bottom and side bars, light and dark.
