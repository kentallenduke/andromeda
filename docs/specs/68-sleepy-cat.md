# 68 — Sleepy cat toy widget

User request 2026-11-16, after picking it from a list of toy ideas: "mock up sleepy cat and include
animations", then on the mockups: "agree with battery. Wandering should be random, should be not very
often. Yes call it home. No sound. Only one sleepy cat widget allowed." (The paper plane idea was
scrapped the same day; don't build it.)

Mockups: canvas "Googlebook QS mockup", page **Sleepy cat**: `SleepyCatStates` (six looping states,
shown at 2×) and `SleepyCatPlay` (interactive). The drawing geometry is copied below, so the canvas
isn't needed to build this.

## Summary

A ginger cat naps on a cushion on its card. When the pointer comes near, it curls tighter. A click
wakes it (stretch, yawn, sit up); another click while it's awake makes it purr (silently). Left alone,
it goes back to sleep. Rarely and at random, it leaves its card, hops onto the top edge of an open
window, walks along it, sits a while and comes home. Clicking its card or "Call cat home" brings it
back early. No sound at all. Only one Sleepy cat widget can exist.

## Widget definition (`lib/desktopWidgets.js`)

- `kind: 'sleepy-cat'`, `app: 'Toys'` (after Fly), icon `applications-games-symbolic` like the other toys,
  title **Sleepy cat**, description **A cat that naps on your desktop**.
- `spans: [2, 2]`, `minSpans: [1, 1]`, `maxSpans: [2, 2]`, `keepAspect: true`.
- `maxCopies: 1`. Generalize the copy limit (spec 32 Rev 35): `canAddWidget(items, kind, definition)` uses
  `definition.maxCopies ?? MAX_WIDGET_COPIES`. Every path that already enforces the limit (picker click
  and drag, undo restore, drops, layout load trimming) must use the per-kind limit. The notice for a
  one-copy widget is `Main.notify('You can have only one Sleepy cat')` (generally: `You can have only one
  ${title}` when the limit is 1, the existing text otherwise). The picker's limited preview shows the same
  disabled state it shows at five copies, with its count text reading "1 of 1". Load trimming keeps the
  first Sleepy cat; it holds no user text.

## Drawing

Draw with Cairo in an `St.DrawingArea` (like `drawFly`), in a 120 × 84 design box scaled to the actor.
Colors (fixed, the cat doesn't follow dynamic color; the card and cushion do):
fur `#d98a4a`, stripes `#b5672c`, muzzle/chest `#f6dcbc`, ink (eyes, closed-eye lines) `#3b2b20`,
inner ear `#f0a796`, nose `#c75b5b`, open mouth `#7a2f35`. Card: the widget surface like the ball's
nest; cushion = an ellipse `cx 60 cy 74 rx 48 ry 8` in the card's onSurface at 12% (light) / 16% (dark).

Poses (SVG path syntax in the 120 × 84 box; strokes are round-capped):

- **nap**: body ellipse `56,54 r 34×18`; stripes stroke 3 `M42 38 q5 6 1 13 M54 36 q5 6 1 14 M66 38 q5 6 1 13`;
  tail stroke 8 fur `M26 62 C 18 74, 50 80, 82 71` with a stripe-colored tip `M74 73.5 C 78 72.8, 80 72, 82 71`;
  head circle `86,56 r15`; ears `M75 47 L78 33 L87 43 Z M89 42 L97 32 L99 47 Z`, inner
  `M78 43 L79.5 37 L83.5 42 Z M91.5 42.5 L96 37 L97 44 Z`; closed eyes stroke 1.8 `M78 56 q3.5 3 7 0 M89 56 q3.5 3 7 0`;
  muzzle ellipse `87,62.5 r 6×4`; nose `M85.5 60 h3 l-1.5 1.8 z`.
- **curled** (pointer near): body `60,56 r 29×17`, stripes `M48 41 q5 6 1 13 M60 40 q5 6 1 14`; head `83,59 r14`;
  ears `M73 51 L75 38 L83 47 Z` (this one flicks) and `M86 46 L94 37 L96 51 Z`, inner `M91 46.5 L93.5 41.5 L94.5 48 Z`;
  closed eyes `M76 59 q3.5 3 7 0 M86 59 q3.5 3 7 0`; tail drawn last, over the muzzle: stroke 8.5
  `M32 64 C 26 76, 60 80, 98 64`, tip `M90 67.5 C 94 66.5, 96 65.5, 98 64`.
- **stretch**: tail stroke 7 `M30 40 C 18 30, 20 14, 32 8`; hind legs rects `30,46 8×28 r4` and `41,48 8×26 r4`;
  haunch ellipse `40,44 r 15×13`; back ellipse `62,56 r 30×11` rotated 20° about its center; stripes
  `M46 40 q4 5 2 11 M57 45 q4 5 2 11`; forelegs rect `74,68 34×7 r3.5`; head `88,60 r13`; ears
  `M78 52 L79 39 L87 49 Z M89 48 L97 39 L100 54 Z`; squeezed eyes `M81 59 q3 -2 6 0 M91 59 q3 -2 6 0`; muzzle `90,66 r 6×4`.
- **sit** (awake): tail stroke 7 `M46 76 C 24 78, 20 56, 30 46` (tip stripe `M31 50 C 29.5 48, 29.6 47, 30 46`);
  haunch `52,66 r 17×12`; body `60,54 r 17×21`; chest `66,54 r 8×13`; forelegs rects `59,62 7×16 r3.5`, `68,62 7×16 r3.5`;
  head `68,30 r15`; ears `M56 24 L58 9 L67 18 Z M70 17 L79 8 L82 24 Z`, inner `M59 20 L60 13 L64 18 Z M72 17.5 L77.5 12 L79 20 Z`;
  head stripes stroke 2 `M64 17 l1 5 M68 16 v5 M72 17 l-1 5`; open eyes ellipses `62,30` and `74,30` r 2.4×3.2;
  muzzle `68,37 r 6×4`; nose `M66.5 35 h3 l-1.5 1.8 z`; mouth stroke 1.2 `M68 36.8 q-2 2 -3.5 1 M68 36.8 q2 2 3.5 1`.
  - **yawn**: sit with the head group rotated −10° about (68, 30), squeezed eyes `M59 29 q3 -2 6 0 M71 29 q3 -2 6 0`,
    muzzle `68,38 r 6.5×5`, open mouth ellipse `68,39.5 r 3×4` instead of the mouth lines.
  - **purr**: sit with the head rotated +8° about (68, 30), happy closed eyes `M59 31 q3 -3 6 0 M71 31 q3 -3 6 0`,
    tail curled close `M46 76 C 30 80, 22 70, 26 62`.
- **walk** (facing right; mirror for left): tail stroke 7 `M34 44 C 20 38, 18 22, 26 12`; legs rects 7×24 r3.5 at
  x 38, 47 (hind) and 70, 79 (fore), top y 50, rotating ±20° about their top center, diagonal pairs in phase
  (38 with 79, 47 with 70); body `60,46 r 28×13`; belly `62,53 r 18×5`; stripes `M48 34 q3 5 0 11 M58 33 q3 5 0 12 M68 34 q3 5 0 11`;
  head `90,36 r13`; ears `M80 29 L82 15 L90 25 Z M91 24 L98 13 L101 29 Z`, inner `M83 25 L84 19 L88 24 Z`; eye ellipse `94,35 r 2.2×3`;
  muzzle `99,41 r 5×3.5`; nose `M101 38.6 h2.6 l-1.3 1.6 z`. Four leg phases are enough (redraw at 8 fps
  while walking, not every frame).
- **z's** while napping: "z" 11 px, "z" 13 px, "Z" 15 px bold, at (100, 34), (104, 28), (109, 22), each
  rising 26 and drifting 12 to the right over 3.6 s while fading in then out, staggered 1.2 s, in the card's
  onSurfaceVariant. Separate small `St.Label`s (or a tiny drawing area each) animated with Clutter
  transitions, never by redrawing the cat.

Animate with Clutter transitions on actor properties (scale, translation, rotation, opacity). Redraw the
Cairo surface only when the pose or the walk leg phase changes.

## States and timings

`napping` is the default after enable, login and adding the widget.

| State | Look | Leaves when |
|---|---|---|
| napping | nap pose; breathing = body `scale_y` 1 ↔ 1.05, `scale_x` 1 ↔ 1.015, pivot bottom center, 1.6 s each way, auto-reverse; z's | pointer near → curled; click → waking |
| curled | curled pose; one ear flicks (−16°, +5°, 0 over 0.36 s) every 2.4 s; breathing continues | pointer leaves → napping; click → waking |
| waking | stretch pose 1.4 s (whole drawing `scale_x` 0.92 → 1.06 → 1, pivot bottom left), then yawn 0.9 s (head tilt up and back) | → awake |
| awake | sit pose; blink (eyes scaleY 0.12 for 0.16 s) every 4 s; tail swish ±14° about (46, 76), 2.6 s period | click → purring; 8 s with no click → settling |
| purring | purr pose; whole cat shivers ±0.8 px at ~7 Hz for 2.6 s; two tiny "prr" labels rise and fade | → awake (8 s timer restarts) |
| settling | turns once on the cushion (mirror flip with −8° tilt, 0.9 s) | → napping |
| wandering | see below | home → settling |

Clicks: primary button or touch (compare sequences by `get_event_sequence().get_slot()`), on the cat's
body pick box only, consumed. Keyboard: the card is focusable; Enter/Space do what a click on the cat does
(and call it home while away). A drag on the card still moves the widget as for any widget; only a click
(no drag) reaches the cat.

**Pointer near**: while napping or curled and the card is on screen, watch the cursor tracker's
`position-invalidated` (as Eyes and Fly do; never poll). Near = the pointer within 104 dp (one grid
pitch) of the cat's bounding box; leave = farther than 128 dp (hysteresis). Disconnect it in every other
state and while the card is hidden.

## Battery (user: agreed)

- The breathing, z's and ear flick run only while the card is visible (`watchOnScreen` from
  `lib/widgets/onScreen.js`: not covered, not in the overview, screen on, unlocked) **and** the user was
  active within the last 60 s. Use the core idle monitor (`global.backend.get_core_idle_monitor()`:
  `add_idle_watch(60000, …)` to stop, `add_user_active_watch(…)` to resume; event driven, no polling).
  Stopped = the static nap pose, no transitions, no timers.
- Blink and tail swish in `awake` are the only other loops; `awake` lasts at most 8 s at a time.
- No frame clock runs except while walking or leaping (wandering). Everything else is Clutter transitions,
  which stop with the state.
- With animations off (`St.Settings.enable_animations` false): static poses only (nap, sit for awake/purr,
  no stretch/yawn transitions; waking goes straight to sit). It never wanders.

## Wandering (user: random, not very often)

- **When**: one `GLib.timeout_add_seconds` per nap, random **30–90 min** after the cat starts napping (reset
  every time it naps again). When it fires, the cat wanders only if all of these hold: the session is
  unlocked, the overview is closed, no fullscreen window is on the card's monitor, animations are on, the
  user was active within the last 60 s, and a suitable window exists. The card may be covered (that's the
  point: it comes out to visit). Otherwise reschedule 5–15 min.
- **Suitable window**: on the active workspace and the card's monitor; type NORMAL; not minimized,
  maximized or fullscreen; its frame's top edge at least 240 dp wide and at least 120 dp below the work
  area's top; the top edge not covered by another window over the stretch the cat will use (use the
  stacking order from `global.display.sort_windows_by_stacking`). Prefer the topmost such window.
- **Route** (all in stage coordinates on that monitor, in the fly's layer, see below): the cat walks off the
  card toward the window (walk pose, 90 dp/s), leaps onto the nearer end of the top edge (a parabolic arc,
  0.6–0.9 s by distance, peak 80 dp above the higher end, leap pose = walk pose with legs at the extreme
  phase), walks along the edge to a random point at least 120 dp in, sits (awake pose, no swish loop
  needed after 3 s) for 4–10 s, walks back to the end it came from, leaps down to the desktop level of its
  card and walks home, then `settling`. If the straight walk to the leap point would be longer than
  600 dp, leap from 400 dp away instead of walking all the way. Feet sit on the window's top frame edge.
- **Aborts**: if the window moves, resizes, closes, minimizes, gets maximized/fullscreen, the workspace
  changes, the overview opens, the session locks or another window comes on top of its edge, the cat leaps
  down (or, if hidden, appears back on its card) and goes home. Never animate while hidden.
- **Call it home (user: yes)**: while it's away, clicking the card or the item menu's **Call cat home**
  makes it head home at once by the same route back (walk faster, 160 dp/s). Clicking the cat itself while
  it's away does nothing (it's busy). The card shows the empty cushion while the cat is away.
- **Layer**: like the fly (spec 49): a separate actor in `Main.layoutManager.uiGroup` directly above
  `global.window_group`, reactive only on the cat's body box via `vfunc_pick`, removed on disable and when
  the widget is removed. Only exists while wandering. Hidden in the overview, on lock/login screens and on a
  fullscreen monitor (then abort as above).

## Item menu

Like the fly's: **Call cat home** while away, plus the usual entries (About, Remove, …). No Reset,
no settings rows.

## Sound

None (user). No purr, no meow.

## Accessibility

The widget's accessible name follows the state: "Sleepy cat, napping" / "curled up" / "awake" / "purring" /
"out exploring". The wandering actor is not focusable; the card stays the keyboard target.

## Display scale

All sizes are dp × `St.ThemeContext.scale_factor`, positions rounded to whole px; the drawing fills the
card's content box minus 6 dp bottom inset, centered. Check at scale 1, 1.667 (2560×1600) and 2.

## Persistence

Only the widget is saved. After login the cat is napping on its card. The wander timer starts fresh.

## Tests

`tools/cat-test.js` (fakes in the style of `tools/fly-test.js`):
- state machine and timings: napping → curled (near 104 dp, leave 128 dp) → waking 1.4 + 0.9 s → awake →
  purring 2.6 s → awake → settling after 8 s idle → napping; animations off path.
- battery: no transitions/timers once idle 60 s or covered; resume on user-active; tracker connected only
  while napping/curled and shown.
- wander scheduling: timer range 30–90 min, reschedule 5–15 min when conditions fail; window filtering
  (maximized, minimized, too narrow, too high, covered edge, other monitor/workspace); route endpoints;
  call home from the card click and from the menu; aborts on window move/close/unmanage, overview, lock.
- cleanup: removing the widget or disabling destroys the layer, timers, idle watches and tracker handlers.
- the copy limit: picker, drop, undo restore and load all stop at one Sleepy cat; notice text.

Probe: add a `sleepyCat` step to `tools/probe/recentFeatures.js` (and the step list in
`probe-ext/extension.js`): add the widget, check napping, click wakes through stretch/yawn to awake,
second click purrs, a test hook forces a wander onto a probe window and back, Call cat home works mid-walk,
a second Sleepy cat is refused, and removal leaves zero actors/timelines/sources. Run at 1, 1.667 and 2.

## Files

New: `lib/widgets/cat.js`, `tools/cat-test.js`. Edited: `lib/desktopWidgets.js`, `lib/desktopStore.js`
(per-kind limit), `features/desktop.js` (menu entry, click routing, accessible-name sync list,
per-kind notice), `features/widgetPicker.js` (count text), `tools/widgets-test.js` (definition table,
Toys row), probe files, `docs/specs/README.md` (one line).

## Rev 1 — smooth state changes (2026-11-16)

User: "the animation ends too abruptly when transitioning different states, like stretching to idle or
dozing to mouse close". Cause: every state change runs `_stopMotion()`, which snaps every transform to rest
(`CatPicture.stop()`), swaps the Cairo pose in one frame and sets the z's to opacity 0, and every transition
is `LINEAR`. Nothing bridges two poses.

### Pose crossfade

Whenever the card's pose changes while animating (`animate` in `_setState`: allowed, shown, active,
animations on), the old look dissolves into the new one instead of swapping:

- Before stopping the old motion, make a **ghost**: a second, non-reactive `CatPicture` showing the old pose
  and leg phase, with the live transform of the picture, its head group and each part copied over (scale,
  rotation, translation, pivot). It sits directly **below** `_picture`, is allocated to the same box, and has
  the `HORIZONTAL` accessible state like the other parts.
- The incoming `_picture` fades 0 → 255 over **180 ms** (`EASE_OUT_QUAD`); the ghost fades 255 → 0 over
  **260 ms** (`EASE_IN_QUAD`) and is destroyed when its fade ends. Old-on-bottom/new-on-top keeps the
  overlap opaque, so the cat never looks see-through halfway.
- At most one ghost exists. A new change during a crossfade destroys the current ghost and makes a new one
  from what is on screen now (the incoming picture at its current opacity counts as the old look).
- No crossfade when not animating (hidden, idle, covered, animations off), for the walk leg phase, or inside
  the wandering layer. `_stopMotion()` from `_sync` (hide/idle) and `_destroy` remove the ghost at once.
- A click or Enter during a crossfade still reaches the cat: the incoming picture stays the click target.
  Changing its opacity can change what Clutter picks, so `queue_relayout()` when the fade starts and ends
  (AGENTS.md: a still pointer is only re-picked after a relayout).
- Coming home from a wander (`_arrive(true)`) crossfades from the layer's last look (walk, mirrored as it
  was) to the card's sit pose; the layer stands on the card's home point, so the ghost uses the card box.

### Motion bridges

On top of the crossfade, these changes get a short motion of the incoming picture (all eased, never linear):

| Change | Bridge |
|---|---|
| napping → curled | body `scale_x` 1.04 → 1 over 400 ms, `EASE_OUT_CUBIC` (it tightens) |
| curled → napping | body `scale_x` 0.96 → 1 over 400 ms, `EASE_OUT_CUBIC` (it relaxes) |
| napping / curled / settling → waking | the stretch keyframes start from rest: whole drawing `scale_x` 1 → 0.92 (0.15) → 1.06 (0.6) → 1 over the same 1.4 s, pivot bottom left, each segment `EASE_IN_OUT_SINE` |
| stretch → yawn | crossfade only; the head tilt keeps its 0.9 s keyframes, segments `EASE_IN_OUT_SINE` |
| yawn → awake, awake ↔ purring | crossfade only |
| awake → settling | crossfade into the turn; the turn's keyframes get `EASE_IN_OUT_SINE` segments |
| settling → napping | **lie down**: after the 0.9 s turn, crossfade sit → nap with the incoming picture `scale_y` 1.1 → 1 (pivot bottom center) over 450 ms, `EASE_OUT_CUBIC`; the state becomes `napping` when the turn ends (as now), so the bridge runs during the first 450 ms of napping and the breathing starts after it |

### Easing the loops and the z's

- `transition()` takes a `mode` (default `EASE_IN_OUT_SINE`) and keyframe transitions use it for every
  segment. Breathing, ear flick, blink, the stretch, yawn and turn keyframes all use it. The purr shiver
  stays `LINEAR` (it's a 7 Hz buzz).
- The awake tail swish starts from rest instead of jumping to −14°: keyframes 0 → −14° (0.25) → +14° (0.75)
  → 0 over one 2.6 s period, `repeat: -1`.
- Breathing starts from rest too (it already does: 1 → 1.05), but now after a bridge has finished, never
  on top of it.
- Leaving sleep or purring fades the floating labels out from wherever they are over 250 ms
  (`EASE_OUT_QUAD`), keeping their current translation, then resets them. Hide/idle/destroy still clear
  them at once.

### Unchanged

State durations (stretch 1.4 s, yawn 0.9 s, awake 8 s, purr 2.6 s, turn 0.9 s), the pose drawings, the
state machine, battery rules (the crossfade and bridges are ≤ 450 ms transitions only while animating; no
frame clock, no timers beyond the existing state timer), reduced motion (static poses, no ghost, no bridge),
and wandering.

### Tests

`tools/cat-test.js`: a pose change while animating creates exactly one ghost below `_picture` with the old
pose and copied transforms, the fades have the durations and modes above, and the ghost is destroyed when
its fade completes; back-to-back changes keep one ghost; no ghost while hidden, idle or with animations off;
napping ↔ curled bridges, the stretch starting at `scale_x` 1, the lie-down after settling, the swish
starting at 0, label fade-outs; removal mid-crossfade leaves zero actors/transitions. Probe `sleepyCat`:
the existing steps still pass at 1, 1.667 and 2, plus a check that a ghost exists right after a click and
is gone 300 ms later.
