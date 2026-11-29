**Restored 2026-11-06 (new user request): the timed reveal returns for all top bar menus. Finger tracking and stretch returned the same night; see "Finger tracking restored" at the end, which overrides the Swipe rule under Timing. The historical Replacement section is superseded by this revision.**

# 25 Shade reveal: Quick Settings and notifications open like the Googlebook

The shade and its controls reveal together from the opening edge. This replaces the fade + slide + 0.9 scale in `lib/pullDownMenu.js` and stock BoxPointer's open/close for top-level `PopupMenu` instances sourced inside `Main.panel`, including future third-party menus. QS retains its inner fades, the tray scales in, and other menus use the floating reveal. A painted BoxPointer border/background (including a visible arrow) keeps the whole pointer's stock fade: clipping only its contents would leave the arrow or backing painting alone. Custom widths and margins are preserved; explicit custom corner radii remain the settled radius.

The panel's top edge is fixed and it **unrolls downward**: a clip that grows, content not scaled and not moving. Both directions use one driver with progress p in 0..1.

## Quick Settings (floating reveal)
With H_full the panel's height, r its corner radius (36 here), d = p × H_full (px):
- **Visible height**: opening: `0.25 × d` while d < detach (3r); past that it catches up to d through a spring, stiffness 380, damping ratio 0.9. Closing: d while d > attach (2r); below that it springs to 0 with the same spring.
- **Visible width**: full width − 28 × (1 − clamp(d / 3r, 0, 1)) dp, centered, on the same spring.
- **Opacity**: 0 while visible height < 24 dp, then 1 through a spring, stiffness 1200, damping ratio 0.99; reverse closing.
- **Inner fades** (linear in p): the header row 0.15→0.25, the toolbar row 0.20→0.33. Status bar pill: not applicable here.
- The visible rectangle keeps rounded corners: 28 dp minimum (`MinRadius`) up to r at full size.

## Notifications (scale reveal)
- Visible height = p × H_full, width full, no opacity spring, same rounded clip. Tray contents fade 0.33→0.50 of p.

## Timing
- **Click, keyboard, shortcut**: p tweens 0→1 in **300 ms** with FastOutSlowIn (bezier 0.4, 0, 0.2, 1). Closing is the same transition reversed. A toggle mid-way reverses from where it is. The video can't confirm this (it jumps a frame); the code does.
- **Swipe (superseded, see "Finger tracking restored"; still the fallback when there is no motion or no reveal)**: keep the current act-once recognizer: 4 fingers for QS, 3 for the tray, down to open and up to close after 56 touchpad px of predominantly vertical travel. Crossing the threshold starts the same timed reveal as a click. There is no finger tracking, takeover, flick commit, stretch or overpull. The four-finger freeze was never explained; this revision does not restore that path.
- Reduced motion, animations off, power saver: jump.

## Implementation rules
- New `lib/shadeReveal.js`, used by `lib/pullDownMenu.js` and by the two features' open/close paths. Drive from one `Clutter.Timeline` `new-frame`; JS progress functions are dropped in GNOME 51; use `lib/spring.js`/`lib/easing.js`. Nothing per frame may relayout: no `height`/`width` sets on the panel. Its final allocation is computed once before the reveal, from the actor's natural size.
- Rounded clip: one shared shader effect in `lib/roundedClip.js`'s style with uniforms for the visible rect and radius, on the panel's content actor. It's an offscreen only during the motion and must be removed when settled, so idle frames paint nothing extra. Hover and input must work when settled.
- Panel shadow (`lib/softShadow.js`): it sits outside the clip and follows the visible rectangle's centered x, fixed top and width. With settled radius r, its height is `max(visibleHeight, 2r)` and opacity is `visibleOpacity × clamp(visibleHeight / (2r), 0, 1)` (use visible opacity directly when r is zero). This keeps the shadow's clamped radius constant without per-frame atlas generation. The reported paint volume stays at the final geometry, with height at least 2r, so BoxPointer's offscreen isn't reallocated each frame. Closing starts at the full rectangle and opacity 1. Don't draw a blurred St `box-shadow` here.
- Stock `BoxPointer.open`/`close` for these two menus: `menu.open({animate: false})` as `PullDownMenu` does, or a patch that falls back to the original once disabled (AGENTS.md). Stock `PopupMenu` closes via `_boxPointer.close`: the actor must remain visible until the reverse ends and hide at the end; `{animate: false}` still closes at once.
- Slow first popup frame trap: hold the timeline start until the first `after-paint` of the mapped popup, or the animation jumps (project history).
- BoxPointer offscreen trap: if the effect sits on the BoxPointer, its paint volume includes the arrow; put it on the panel's content, not on BoxPointer.
- Teardown: remove timeline, effect, clip, restore opacity and inner fades on disable, destroyed menu and close-without-animation.
- QS details pages' height motion (`lib/popupResize.js`) and notification list motion work once settled. Opening the QS with a details page, closing mid-resize and multi-monitor don't jank.

## Historical probe coverage (stale; not run)

The existing `shadeReveals` fixture needs a rewrite: it accesses the old per-feature controller and power watcher, calls removed tracking/flick/takeover APIs, expects child opacity fades and the old constructor, and has no generic menu/arrow/override coverage. Updating it is not trivial and is deferred while probes are prohibited. Display-free state coverage is in `tools/shade-reveal-test.js` and `tools/panel-state-test.js`.

Historical expectations:
`PROBE_MODE=motion` traces for click open, click close, reverse mid-way and a synthetic pull: sample visible height, width, opacity: 300 ms total on click, no DIP/SNAP/HOLD from `analyze.py`, monotonic, H at 25% of the tween below 1/2 of d for QS. Settled: no effect on the actor, 0 idle paints caused by it, panel at full size, correct radii. `PROBE_MODE=shots`: `qs-reveal-*.png`, `tray-reveal-*.png` filmstrips. Reduced motion jumps. No JS ERROR/CRITICAL, no "Can't update stage views" added by this.

## Historical Replacement (2026-11-06; superseded above)
No open or close animation on Quick Settings or the tray: no reveal, shader, stock BoxPointer fade or slide. A swipe doesn't follow the fingers and doesn't stretch: past 56 touchpad px of mostly vertical travel, 4 fingers (QS) or 3 fingers (tray) opens on the way down and closes on the way up, once per swipe. Motion inside the two panels (tray height, group expand, chevron, row removal, details pages) also jumps. Finger-tracked swipe-to-dismiss stays. Googlebook does animate these panels, with a 300 ms reveal whose radius goes 28 to 36: any return of motion is a new user decision.


## Restored implementation and performance audit

- `panel-menu-reveal-enabled` defaults true, with a Top Bar preference and a feature in user, unlock-dialog and gdm modes. Prototype open/close interception attaches controllers lazily, including on the first close of an already-open menu. The public state signal also catches an extension's own open override or a stock method bound before enable. Own methods and callbacks remain in the call chain. Controller and prototype wrappers delegate once disabled; every controller, constraint, effect, signal, idle and timeline is released, including on foreign menus. Malformed or failing menus fall back to stock.
- Hold the clock until the mapped popup's first after-paint and then an idle. A transparent shader primes the texture/program without actor opacity zero skipping the paint. Closing primes the full rectangle. QS's empty overlay skips offscreen painting until it has a nonzero allocation.
- With a remembered allocation, closing renders the full rounded rectangle and full-opacity outer shadow before the first after-paint; opening still primes invisibly.
- Reveal frames update uniforms only. Allocation constraints trigger geometry refreshes; content and overlay sizes come from actor width/height, which read the stored allocation after margin/alignment adjustments without forcing layout, falling back to the constraint's rect only for zero sizes. Frame callbacks never ask for an allocation or change actor sizes/styles. Real content changes can refresh that geometry. Details/notification height animations use Clutter property transitions when settled; a details page selected during the outer reveal takes its final layout directly.
- Read the already-downloaded **Mutter 51.1 source** (`clutter-shader-effect.c`, `clutter-effect.c`, `clutter-offscreen-effect.c`, `clutter-actor-box.c`, `clutter-actor.c`). Uniform setters use `clutter_effect_queue_repaint`; without `ACTOR_DIRTY`, OffscreenEffect paints the cached texture. Changing descendant opacity would dirty that texture. Inner fades therefore blend texture regions to the opaque panel background (or transparency in QS's sibling overlay), with no child-opacity writes. A separate `RevealBounds` immediately before each `RevealClip` replaces the paint volume, including overflowing children and the disabled shadow's union: OffscreenEffect pre-paint sees only earlier effects, so RevealClip cannot bound its own offscreen. RevealClip also bounds the cumulative non-paint volume; UV mapping accounts for Mutter's offscreen padding.
- The outer shadow follows the visible rectangle with height clamped to at least twice the settled radius and opacity fading below that height. Unlike clamping radius to half each short frame's height, this keeps its atlas radius constant. `SoftShadowEffect._geometry` clamps radius against half-width/half-height; the popup width still exceeds the diameter after narrowing by 28 dp. Sigma and resource scale also stay fixed, so the atlas key (`sigma:radius:scale`) does not change during motion. The existing content shadow stays attached but disabled, retaining its atlas; the temporary outer shadow is removed at settlement. The feature retains the bounded atlas cache between popups and releases that lease on disable, avoiding repeated cold integrations when no persistent soft shadows exist. There is no per-frame atlas generation or Cairo blur introduced by reveal geometry.
- Restore the original content style and shadow at settlement and remove both reveal effects and their preceding bounds effects. Generic reveals use the actual box allocation, without forcing width, height, padding or margins. Each menu keeps its own radius (menus 28, feature panels 36); the clip ends at that radius. A third party's later inline-style replacement is preserved.
- No blur is added; Andromeda's popup surfaces remain opaque. Third-party content/effects and live content updates can still repaint their own textures; this layer does not disable foreign visual effects. One shared power watcher and animation-settings signals replace per-menu watchers. Reduced motion, animations off and power saver finish the reveal immediately.

Static validation: schema strict dry-run, JavaScript parsing, display-free reveal lifecycle tests and panel state tests. No probe, dconf write or GNOME Shell session was run. First-popup latency, GPU rendering/padding at every scale, frame pacing, real grabs, third-party themes and the original four-finger freeze remain unmeasured. `tools/performance-test.js` is also stale: its synchronous loader fixture cannot parse extension.js's existing top-level runtime `await`; it failed there before exercising this change.

## Finger tracking restored (user request 2026-11-06)

"We lost the stretch and mid swipe to the notification and quick settings. Add them back in (including the 4 finger gesture for quick settings)."

3 fingers drive the tray, 4 fingers drive Quick Settings. The panel follows the fingers and stretches past full, as it did before aa530ed. Only these two menus get a pull: no other top bar menu has a `PullDownMenu`.

### Why the 4-finger gesture is dead, and why it froze
`features/desksOverview.js` `_filterSwipe` is a `Clutter.Event.add_filter`. Once a 4-finger swipe has gone 16 unaccelerated px and is mostly vertical, it returns `EVENT_STOP` for every later event of that swipe, END and CANCEL included. In `clutter_stage_handle_event` (mutter 51.1 `clutter-main.c`) a stopped event is never queued, so it reaches no `captured-event` handler. It has been there since 36f6c28.
- Today: `PullDownMenu` needs 56 px and the swipe is cut off at 16 unaccelerated px, so Quick Settings normally never opens by swipe when the taskbar and desks are on.
- The old freeze: the tracked pull claimed at 8 px and opened the menu with its grab. The filter then ate the rest of the swipe, END included, so `release` never ran, and the menu sat grabbed at a sliver of its height.

Read from source, not reproduced in a shell.

### The fix: stopped events still reach the pull
`lib/pullDownMenu.js` keeps a module-level `Set` of live instances and exports `routeSwipe(event)`, which calls `_onSwipe(event)` on each. `_filterSwipe` calls `routeSwipe(event)` when, and only when, it is about to return `EVENT_STOP`. Each event then arrives exactly once: through `captured-event` before the cut-off, through the route after it. The filter keeps stopping the event, because the stock vertical gesture must still never begin on 4 fingers. Instances leave the set in `destroy()`.

### `lib/pullDownMenu.js`
Constants as they were: `REVEAL_START = 8`, `REVEAL_DISTANCE = 220`, `REVEAL_COMMIT = 56`, `REVEAL_FLICK = 1` (touchpad px per event). The act-once path with `SWIPE_DISTANCE = 56` stays as the fallback.

- BEGIN: new swipe state `{x, y, owned, claimed, dropped, velocity, speed, at}`. If an old swipe is still owned, its END was lost: release it first, to whichever side it started on.
- UPDATE, not yet owned, using `get_gesture_motion_delta()`: wait for `Math.abs(y) >= REVEAL_START` and `Math.abs(y) >= Math.abs(x)`. A closed menu claims only downward, and only when `!Main.overview.visible && Main.modalCount === 0`, as today. An open menu claims in either direction. Set `swipe.open = menu.isOpen && reveal.target === 1`, `from = reveal.progress`, `height = reveal.visibleHeight`, `origin = swipe.y`. Don't claim at BEGIN on an open menu: a 4-finger horizontal swipe or a rest of the fingers shouldn't build the offscreen.
- Claiming goes through `pullReveal(menu)?.beginPull()`. If that gives nothing or returns false, this swipe uses the act-once path (reveal feature off, reduced motion, animations off, power saver, incompatible menu).
- UPDATE, owned: `progress = from + (y - origin) / REVEAL_DISTANCE`. `reveal.pull(progress)`, then `reveal.stretch(Math.max(0, progress - 1) * REVEAL_DISTANCE)`. If `pull` returns false (Esc, click outside, power saver or teardown took it), set `dropped`, keep returning `EVENT_STOP` until END, and touch the reveal no further. Track `velocity = my` and `speed = my / Math.max(1 / 240, dt_seconds) / REVEAL_DISTANCE`, where `dt_seconds` is the time since the last update. Return `EVENT_STOP`.
- END or CANCEL, owned: `open = swipe.open`. On END only: `travel = reveal.visibleHeight - swipe.height`, `fresh` = last update under 100 ms ago, `flick = fresh ? velocity : 0`. `travel >= REVEAL_COMMIT * scale || flick > REVEAL_FLICK` opens; `travel <= -REVEAL_COMMIT * scale || flick < -REVEAL_FLICK` closes. Then `reveal.release(open, fresh ? speed : 0)`. `scale` is the theme context's `scale_factor`. END and CANCEL still return `EVENT_PROPAGATE`, so the overview's gesture ends cleanly.
- `open-state-changed` to closed clears `_swipe`, as before aa530ed. `destroy()` with an owned swipe releases it first when the menu is still alive.

### `lib/shadeReveal.js`
The reveal is built lazily by `PanelMenuReveal`. Add a module-level provider: `setPullProvider(fn)` and `export function pullReveal(menu)`. `PanelMenuReveal.enable()` sets `menu => this._prepare(menu).reveal ?? null`, and `disable()` clears it. Everything below runs through the same `_guard` protection as the rest of the class: a thrown error destroys the reveal with `failed` set and logs, and the menu stays usable.

- `get pulling()`.
- `beginPull()`, returns boolean. False if `!_active` or `!_motion()`. Stop the clock and any pending deferred close. Remember `_pointer.pivot_point`. If the menu is closed: `progress = 0; target = 1; _prepare();` then `_original('open', {animate: false})`, and if the menu didn't open, `_finish(0, false, false)` and return false. Then `beforeReveal(true); _syncFades()`, in the same order as `_open`. If it's open: `beforeReveal(false); _prepare()`. Then `_pulling = true`. `target` stays what it was on an open menu.
- `pull(progress)`, returns boolean. False if `!_pulling`. Otherwise `_directionTo(progress >= this.progress ? 1 : 0); this.progress = clamp(progress); _render()`.
- `stretch(pull)`: `0.12 * pull / (pull + 120)`, on `_pointer` with `set_pivot_point(0.5, 0)` and `scale_y = 1 + stretch`. Paint-only, no relayout, no style change.
- `release(open, velocity)`: if `!_active`, nothing. Otherwise `_pulling = false`, `target = open ? 1 : 0`. Closing a pull that began on a closed menu first calls `beforeReveal(false)`. Then `_animate(target, true, velocity)`.
- `_animate(target, animate = true, velocity = null)` stores the velocity for the clock and always clears `_pulling`, so a click, Esc or shortcut during a pull takes over. `_open` and `_close` pass no velocity. The stored velocity applies to one clock only.
- `_startClock`: the after-paint hold in `_prepare` calls it. While `_pulling`, that hold only measures and renders, and starts no clock. A release during the hold starts the clock when the hold ends, with the stored velocity. Two branches, both also decaying any stretch: `stretch = _pointer.scale_y - 1` at the start.
  - No velocity: today's timed tween, with `scale_y = 1 + stretch * (1 - response(elapsed / duration))`.
  - With velocity (zero counts as a velocity, null doesn't): 1200 ms timeline, `[position, speed] = spring(380, 0.9, seconds)`, `kernel = speed / 380`, `progress = clamp(from + (target - from) * position + velocity * kernel)`, `scale_y = 1 + stretch * (1 - position)`. Track the live velocity as `(target - from) * speed + velocity * (1 - position - 2 * 0.9 * Math.sqrt(380) * kernel)`. Finish early once past 100 ms, when progress is within 0.0005 of target, the live velocity is under 0.005 and scale is within 0.0005 of 1. `completed` finishes too. Finishing is one shared path: stop the clock, `progress = target`, render, and `_finish` from an idle, as `completed` does today.
- `_finish`: clear `_pulling` and the stored velocity. When the pointer isn't dead and not `destroyed`, `scale_y = 1` and the remembered pivot back. `_prepare` already resets scale, so don't rely on it here. A release to closed passes no close params, and `_finish` already handles that.
- `observeOpen()` returns at once while `_pulling`. `_callingOriginal` should already keep the emit hook out of `beginPull`'s own open; check it does.
- `_geometry`, `_render`, the fades, the effects and the shadow don't change. The effect stays on through the overpull and comes off in `_finish`.

### Other files
- `features/desksOverview.js`: the `routeSwipe` call, and a comment saying why it's there.
- `features/quickSettings.js`, `features/notifications.js`: replace the "no finger tracking" comments. No wiring change: `new PullDownMenu(menu, SWIPE_FINGERS)` keeps its signature.
- `docs/specs/README.md`: the line on spec 25 says swipes act once without finger tracking; it should say they follow the fingers.
- `tools/shade-reveal-test.js`: add display-free cases: `beginPull` on a closed menu opens once and starts no clock; `pull` and `stretch` set progress and `scale_y`; `release(true, v)` and `release(false, v)` settle with `scale_y` 1 and the pivot restored, and close the menu in the second case; `close()` during a pull makes `pull` return false; a 4-finger END delivered only through `routeSwipe` releases the pull. Update any existing assertion that says tracking is absent.

### Behavior to check once it's in a shell
Unverified until then (no probes while prototyping). 4 fingers down opens QS following the fingers, past full it stretches, release settles; up on open QS closes following the fingers; small pull and release goes back; flick commits; 3 fingers does the same for the tray; 4 fingers sideways still switches desks; no 3- or 4-finger swipe leaves a stuck panel; Esc during a pull closes it.
