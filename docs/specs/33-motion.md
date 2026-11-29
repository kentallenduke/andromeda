# 33 — Motion: slower, physical easing

Status: draft (Rev 1, 2026-11-11). User request: "Slow down animations across Andromeda slightly
(except for changing virtual desks). Animations should feel smooth and physically accurate
instead of a plain linear animation."

## Why
Durations were copied 1:1 from the Googlebook, which runs at a high refresh rate on small
screens; on the user's 2560x1600 display at 1.667 they read as abrupt. About a third of our
eases still use Penner curves (`EASE_OUT_QUAD`, `EASE_OUT_CUBIC`, `EASE_IN_*`) or `LINEAR`,
which start and stop like a machine rather than a mass.

## One place for motion: `lib/motion.js` (new)
- `MOTION_SCALE = 1.2`. One constant, no settings key, no prefs row.
- `motionTime(ms)`: `Math.round(ms * MOTION_SCALE)`. It does NOT apply reduced motion or
  `slow_down_factor`: `actor.ease()` already applies `adjustAnimationTime`, and code that drives
  its own timelines keeps doing what it does today (`adjustAnimationTime`, the reduced-motion
  checks in `qsDetails.js`, `quickSwitch.js`, `lockScreen.js` etc.) around the scaled value.
- Curves, as `[x1, y1, x2, y2]` (Material 3 motion tokens):
  - `STANDARD` 0.2, 0, 0, 1 — moves and resizes that stay on screen
  - `STANDARD_DECELERATE` 0, 0, 0, 1 — small enters (fade + nudge)
  - `STANDARD_ACCELERATE` 0.3, 0, 1, 1 — small exits
  - `EMPHASIZED_DECELERATE` 0.05, 0.7, 0.1, 1 — panels, popups, sheets entering
  - `EMPHASIZED_ACCELERATE` 0.3, 0, 0.8, 0.15 — panels, popups, sheets leaving
- `easeActor(actor, params, curve)` and `easeAdjustment(adjustment, value, params, curve)`:
  call the stock `ease` with `duration`/`delay` passed through `motionTime`,
  `mode: Clutter.AnimationMode.CUBIC_BEZIER`, then set the curve on every transition that ease
  created (`actor.get_transition(name)` for each eased property, the pattern already used in
  `desksOverview.js` and `widgetPicker.js` via `lib/easing.js` `setTimelineBezier`). With no
  curve given, `STANDARD`. Callers that already pass a curve keep it.
- `springTime(seconds)` / `scaleStiffness(k)`: for spring-driven motion, time is scaled by
  dividing stiffness by `MOTION_SCALE ** 2` (same damping ratio, same shape, 1.2x as long).
  Export whichever form fits the spring call sites in `lib/spring.js` users; don't change
  `spring()` / `criticalSpringTime()` themselves.
- Move `easeOutCubic`/`cubicBezier`/`setTimelineBezier` imports over only where touched;
  `lib/easing.js` stays.

## What scales (every Andromeda-owned animation)
Every duration and delay of an ease, transition, timeline or spring that Andromeda creates in
`features/`, `lib/` and `setup/`, including values documented as Googlebook values (the
user's request overrides them; leave the source comment and note the 1.2x). This includes
the overview/desks overview open and close, desk cards and thumbnails, drawer, taskbar,
QS and its details pages, notifications, OSD, calendar, media, desktop icons/menus/widgets,
Glint, Stash, Drop-in, lock/login, end-session, setup.

## What does not scale
- **Changing desks**: `features/desksAnimation.js` (desk switch slide), `features/workspaceWall.js`
  (swipe, edge rubber band, bump), and any transition in `desksOverview.js` whose job is
  switching the active desk (activating a desk card). Leave their durations, springs and curves
  exactly as they are.
- Motion that follows a finger or pointer 1:1 (drag, swipe tracking, drawer/QS/notification
  drag). Its release/settle animation does scale.
- Functional timers that aren't motion: long-press and hover delays, debounces, dwell timers,
  tooltip delays, wiggle detector windows, auto-hide/OSD hold timeouts, retry/poll intervals.
- Animations locked to a sound or to stock timing: the charging animation's sync with its
  sound, logout window-close bars with the logout sound (spec 14 Rev 6), the lock curtain if
  scaling would break its sync with stock `unlockDialog` — check each and say what you kept.
- Looping indicators (ripples, spinners, pulsing dots): keep their period.
- Stock GNOME animations Andromeda doesn't time itself.

## Curves: replace mechanical easing
- `EASE_OUT_QUAD` / `EASE_OUT_CUBIC` on position, scale, size or clip → `EMPHASIZED_DECELERATE`
  for something appearing or opening, `STANDARD` for something moving between two resting
  places.
- `EASE_IN_QUAD` / `EASE_IN_CUBIC` (exits) → `EMPHASIZED_ACCELERATE` for panels/popups/sheets,
  `STANDARD_ACCELERATE` for small items.
- `EASE_IN_OUT_*` → `STANDARD`.
- `LINEAR` on anything that moves, scales or resizes → the matching curve above.
  `LINEAR` stays only for opacity-only cross-fades of 100 ms or less that run alongside a
  moving element (Material fades are linear), for timelines whose progress is remapped in JS
  or by `set_cubic_bezier_progress` afterwards (check that one actually exists), and loops.
- Opacity-only fades longer than 100 ms → `STANDARD_DECELERATE` in, `STANDARD_ACCELERATE` out.
- Existing M3 beziers and springs are already physical: scale their time only.
- Interruptible motion (popup resize, QS panel/details height, drawer open/close, desktop menu
  growth) must keep reversing from its current value and velocity without a jump; where a
  spring already does this keep the spring. Don't convert ease-based code to springs in this
  revision.

## Guards that wait for animations
Fallback timeouts and completion guards that wait for an animation (for example
`NotificationCompletion`'s 1000 ms fallback, any `GLib.timeout_add` sized from a duration)
must stay longer than the scaled animation they wait for. Derive them from the same
`motionTime` value where they are computed from a duration.

## Tests
- `tools/probe/probe-ext/extension.js` checks that assert a duration, a frame count or a
  position at a time (desktop menu rev10, motion probes, shade reveal, QS details) are updated
  to the scaled timing, not loosened.
- `tools/*-test.js` unit tests that hardcode durations: update them the same way.
- `tools/lint.sh` and `python3 tools/check-imports.py` pass.
- Deliverable note: a table in the commit message or a short `docs/motion-audit.md` listing,
  per file, what was scaled, which curves changed and what was deliberately left alone.

## Rev 2 — Animation scale preference (2026-11-11)

User request: a slider from 0.25× to 2× in quarter steps, default 1×. User correction: "it's
the opposite. Keep it like Android: 0.25x is fastest". So it is a **duration scale** like
Android's animator duration scale: 0.25× takes a quarter of the time, 2× twice the time. Also
"make sure there's a toggle to turn off animations". This
revision supersedes Rev 1's exclusions for stock GNOME animations and changing desks:
window open/close/minimize, overview and workspace switching follow the preference too.
Sound-coordinated charging/sign-out sequences and functional timers retain their clocks.

- Schema key `animation-scale`: double, default `1.0`, range `0.25..2.0`. Clamp and snap
  to the nearest 0.25 step on every read; an off-step stored value need not be rewritten.
- `lib/animationScale.js` owns the preference, enabled from `extension.js` in user,
  unlock-dialog and gdm modes, including the setup gate. Enable saves the current
  `St.Settings.get().slow_down_factor`, then writes the snapped scale itself. It only follows
  `changed::animation-scale`, never `notify::slow-down-factor`. Disable disconnects the
  listener and restores the saved factor only if the current value is still its last write.
  Speed 1 writes exactly 1, independently of the pre-enable factor. GDM uses its own settings.
- Keep `MOTION_SCALE = 1.2` and `motionTime()` unchanged. Stock `actor.ease()` and
  `adjustAnimationTime()` already apply the slowdown factor, so folding speed into either
  base motion constant would apply it twice.
- Hand-run timelines and animation completion waits use `adjustAnimationTime()` once.
  `scaleStiffness()` divides stiffness by `(MOTION_SCALE * slow_down_factor) ** 2`,
  retaining damping and physical reversal velocity. Spring caps, phase boundaries and
  velocity thresholds use the same time base. Finite animation envelopes on repeating
  repaint clocks use scaled elapsed time; accumulated clocks preserve their age when
  speed changes. Visible media/energy/demo loops follow speed too; repaint clock periods
  themselves have no visual meaning. Direct finger/pointer tracking is unchanged.
- Appearance gains an "Animations" group: an "Animations" switch bound to GNOME's
  `org.gnome.desktop.interface enable-animations` (off ends every Shell and app animation;
  Andromeda already checks `St.Settings.enable_animations` everywhere), then an
  "Animation speed" row, insensitive while the switch is off. User (same day): "instead of
  displaying animation speed like it we can have a generic slider that says slower/faster.
  Internally it would be 0.25, 0.5, etc" — so the scale shows 2 at the left and 0.25 at the
  right (Rev 3: mirrored, not `inverted`), shows no numbers, and labels only its ends "Slower" (left) and "Faster" (right);
  no subtitle. Otherwise: horizontal GTK scale,
  range 0.25–2, step/page increment 0.25, `round-digits: 2`, `digits: 0`, no drawn value.
  Eight marks snap to quarter steps. GTK preferences import no Shell UI types.
- Audit details and commit split: `docs/motion-audit.md`, Rev 2 below the historical audit.

## Rev 3 — Slider fills from the left (2026-11-12)

User: "this is reversed, it should go left to right not right to left". GTK's `inverted`
also fills the trough from the right. The scale is no longer inverted: it runs 0.25–2 left
to right and its position is mirrored, `position = 2.25 - animation-scale`, so Slower (2)
stays at the left, Faster (0.25) at the right, the fill grows from the left and 1× keeps
its place on the fifth mark. Right/Up arrow keys now mean faster.

Checks: `tools/motion-test.js` covers snapping, factor ownership/restoration, accumulated
clocks and spring shape/velocity at multiple speeds; `tools/shade-reveal-test.js` exercises
actual spring releases at factors 0.5, 1 and 4. The `animationScale` probe uses in-process
Gio.Settings to check 2→2, 0.25→0.25, 1→1, snapping, stock ease duration, lock mode, disable
restoration/disconnection and preservation of external overrides. Run in user and gdm modes.
No `gsettings` command is used.

## Rev 4 — Windows take input while a released swipe settles (2026-11-19)

User: "When the user performs the swipe gesture to change workspace, I'm unable to interact
with windows until the animation completes. Fix this".

Cause: stock `WorkspaceAnimationController._prepareWorkspaceSwitch` takes
`Main.pushModal(global.stage)` and stacks its `MonitorGroup` clones over `global.window_group`
until `_finishWorkspaceSwitch`. Stock's release ease lasts 100–250 ms; `workspaceWall.js`
stretches it to `SWITCH_TIME` (700 ms), so every click, tap and key is swallowed for 0.7 s
after the fingers lift. `_commit` already activates the target workspace at release, so the
real windows under the clones are the ones the user will end up on.

Changes, all in `features/workspaceWall.js`, desktop workspace swipe only (keyboard switches,
desk switches from `desksAnimation.js` and the shortcut bump keep stock input handling):
- **Release input at lift.** In the tracker `end` handler, after `_commit`, for the switch GNOME
  just started (`_switchData.gestureActivated`, normal and edge releases alike): pop the
  controller's stage grab (`Main.popModal(animation._grab); animation._grab = null` — stock
  `_finishWorkspaceSwitch` already skips a null grab) and hide each monitor group from pick
  (`Shell.util_set_hidden_from_pick(group, true)`, then `queue_relayout()` so a still pointer
  re-picks; AGENTS.md). The animation keeps playing on top; input reaches the real windows,
  top bar and taskbar beneath it.
- **No press-to-finish.** A click or tap does not end the slide early. Measured in the probe:
  over a Wayland client, Mutter sends motion and presses straight to the client, so no
  Clutter event filter sees them (only crossing events arrive); a filter could only catch
  presses on shell chrome, which would make the behavior inconsistent. The slide finishes on its
  own; input already acts on the real windows underneath.
- **A new swipe during the settle** reuses the switch (stock `_switchWorkspaceBegin` with
  `gestureActivated`). In the tracker `begin` handler, if `_switchData` exists and
  `animation._grab` is null, take the grab back like stock
  (`Main.pushModal(global.stage, {actionMode: Shell.ActionMode.NORMAL})`), make the groups
  pickable again (+ `queue_relayout()`); the next `end` releases
  again.
- `disable()` mid-settle finishes the switch immediately and preserves any open menu's grab.
  With animations off, the switch is already finished at `end`.

Checks: a headless probe replays a swipe through the tracker's
`_beginTouchpadGesture/_updateTouchpadGesture/_endTouchpadGesture` and confirms, right after
the end: `Main.wm._workspaceAnimation._grab === null`, the target workspace active,
`global.stage.get_actor_at_pos(ALL, x, y)` over a window returns its window actor, not a
clone; with input focus cleared, a virtual-pointer press at the center during the settle
focuses the test window (Mutter's click-to-focus, so the press reached the client); a second swipe begun mid-settle has the grab again. Also swipe+Super+N
(Rev history of `_redirect`) still lands on N. Scales 1, 1.667, 2 need no geometry change.

## Rev 5 — Source speed, no extra slowdown (user, 2026-11-28)
The user asked that Andromeda stop slowing its animations by 20%.
- `MOTION_SCALE = 1`. `motionTime()`, `scaleStiffness()` and every caller stay as they are, so all
  Andromeda animations run at their source (Googlebook / Material 3) times, and springs at their source
  stiffness. The M3 curves from Rev 1 stay.
- The Animation scale preference (Rev 2) and GNOME's slow-down factor still apply on top, exactly once.
- Comments that say "1.2x" now say the source time; tests that pinned 1.2x values pin the source values.
