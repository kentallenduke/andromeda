# 48 Toy widgets: Bouncy ball and Eyes

User, 2026-11-13: "Add two more widgets: bouncing red ball, similar to KDE's red ball that bounces
all over the desktop with accurate physics, and XEyes, a floating eyeball that looks at the
position of the cursor."

Both are original drawings and code (no KDE or X11 art or source). They're ordinary spec 32
desktop widgets: they appear in the widget picker under a new **Toys** group, are added, moved,
resized and removed like any other widget, and persist in `desktop.json`. No settings keys and no
prefs rows.

**Numbering:** built and committed as "47 …" before the layout picker took 47 on master; renamed to 48 at merge (2026-11-13).

**Rev 5 (2026-11-29, user):** "for the ball toy, there should be a checkmark to show what size it
is. Also, make an extra large, which is much bigger than large"
- **Checkmark bug:** the Size rows already call `setOrnament(CHECK / NONE)`, but
  `.andromeda-desktop-rev2 .popup-menu-ornament { width: 0 }` collapses the ornament, so the check is
  never seen. Rows whose ornament is CHECK or NONE (stock adds `popup-ornamented-menu-item`) get a 24 px
  ornament column (the same width as the `andromeda-desktop-rev2-icon` column), with the check in it
  before the label; unchecked rows keep the empty column, so the labels line up. This also shows the
  disk widget's Drive check, which had the same bug. Rows with a HIDDEN ornament are unchanged.
- **Extra large:** a fourth size `xlarge`, label "Extra large", 288 dp (1.6× Large), listed after
  Large. Medium stays the default; existing ids keep their sizes. The card stays 1×1, so the home
  circle is still min(ball diameter, card).

**Rev 4 (2026-11-13, user, with a screenshot of an empty away home card):** "The ball needs to be
bigger: current small should be the medium size, current medium should be large, and current large
should be extra large. Also, the ball widget is missing the 'reset ball' label in the middle."
- Sizes move up one step: `small` 88 dp, `medium` 128 dp (still the default), `large` 176 dp (the new
  "extra large"). Ids and menu labels (Small / Medium / Large) stay, so saved configs keep working and
  just grow. The home circle is still min(ball diameter, card), so it fills the 1×1 card at every size.
- **Label bug:** `BallWidget` is an `St.DrawingArea`, and its children never get an allocation (the
  `BinLayout` isn't run for them; seen in a nested shell: `_resetLabel.has_allocation()` false, nothing
  painted). `vfunc_allocate` must allocate the label itself.
- **Label in the middle:** while the ball is away, "Reset ball" sits at the exact center of the card
  (translation 0, same style as Rev 3), and the dashed home circle stays drawn around it. Drop the Rev 3
  "below the circle's center / replace the circle" placement and `_homeCircle`.

**Rev 3 (2026-11-13, user, looking at the selected home card):** "this should stay persistent.
When you click on the bounding area, it should reset the ball's position until you click on it",
then "there should be a 'reset ball' label".
- **Persistent home.** The home card always draws its nest, not only when hovered or selected: a
  rounded-square fill (onSurface at 8%, the card's 32 dp corner radius, matching the selected look
  but quieter) plus the dashed circle. Hover/selection fills still layer on top as for every widget.
- **Reset ball label.** While the ball is away from home, the nest shows a centered label "Reset
  ball" (12 sp, weight 500, onSurface at 70%) below the dashed circle's center (inside the card; if
  the card is too small for both, the label replaces the dashed circle). Hidden while the ball is
  parked at home. Accessible name of the home card while away: "Reset ball".
- **Click home = reset and park.** A plain click anywhere on the home card while the ball is away
  flies the ball home (the existing 450 ms emphasized-decelerate ease) and **parks** it there:
  centered in the dashed circle, no gravity, no ticker running, shadow hidden. It stays parked until
  the user clicks or grabs the ball: a click (no movement) releases it with the existing kick, a drag
  throws it as usual. While parked, clicking the home card does nothing.
- **New balls start parked** in their home (no automatic drop) — Claude's assumption, told to the user.
  With `enable-animations` false the reset is instant and the ball still parks.
- The ball's right-click menu (Rev 2) gets **Reset ball** at the top while the ball is away.
- Parked state isn't persisted beyond the session: after login/enable every ball starts parked.

**Rev 2 (2026-11-13, user):** "The ball should be a little bigger, and right-clicking the ball
should give you options to resize it, remove the widget, or change colors. Also, there should be
less friction when it rolls on the ground."
- Size is a ball setting, not the card span: `item.config.ballSize` = `small` 64 dp, `medium` 88 dp
  (default), `large` 128 dp. The card is fixed at spans [1, 1] (min = max = [1, 1]); the dashed home
  circle is min(ball diameter, card) so it always fits the card.
- Right-click (or the menu key / long press) on the **ball** opens the same desktop item menu the
  widget's card opens, positioned at the pointer: Remove, plus a **Size** row (Small / Medium /
  Large, current one checked) and a **Color** swatch row built like the notes' `_noteColours` row.
  The generic "Resize" entry is dropped for this widget (size lives in the menu). Right-click on the
  home card opens the same menu.
- Colors (`item.config.ballColor`, default `red`), each a highlight / body / rim / seam set:
  red `#FF6B5E #E53935 #9E1B16 #B71C1C`, orange `#FFB074 #FB8C00 #B35900 #C26100`, yellow
  `#FFF59D #FDD835 #B59A00 #C9A800`, green `#8EE59A #43A047 #1B5E20 #2E7D32`, blue
  `#8AB4FF #1E88E5 #0D47A1 #1565C0`, purple `#D1A3FF #8E24AA #4A148C #6A1B9A`. Swatch accessible
  names are the color names.
- Changes save through the widget's `saveConfig` and apply live (resize keeps the ball's position,
  re-clamped to the bounds, and wakes it so it settles).
- Rolling resistance on the floor drops from 180 to 40 dp/s² (a ball rolls about 4.5× farther).
  Bounce restitution, air drag and contact friction are unchanged.

**Rev 1 (2026-11-13, user, first nested look):** "The eyes need to be smaller. Also the shape of
the eyes are not quite right, should be skinnier ovals and taller." Eyes default to spans [1, 1]
(min [1, 1], max [2, 2], `keepAspect: true`). Each eye is a **portrait** ellipse: height = the card
height minus 2 × 4 dp padding, width = 0.6 × that height (rx : ry = 0.6 : 1); the pair is centered
in the card with a 4 dp gap and never wider than the card (if it would be, both shrink together
keeping 0.6 : 1). Pupil diameter 0.42 × the eye's width (the shorter axis). Also: a new ball must
never be laid out at a NaN position (the first nested run logged two `clutter_actor_allocate`
isnan CRITICALs and the ball stayed invisible until a forced relayout).

## Shared rules
- Group: `app: 'Toys'`, no `opens` (a plain click on either does nothing, never opens an app).
- No card surface: both widgets draw on a transparent background (the desktop item's hover and
  selection fills, frame and handles still work as for every widget).
- Drawn with `St.DrawingArea` (Cairo), redrawn only when something visible changes. No blurred
  `box-shadow` anywhere (AGENTS.md); soft shadows are drawn radial gradients in Cairo.
- Colors follow the light/dark shell via the existing dynamic color path where they're ink (eye
  outlines); the ball is always red.
- Battery: no polling and no timers that run while nothing changes. Animation runs only while
  needed and stops completely when idle, while the overview is open,
  while the screen is locked/the session mode isn't `user`, and when the widget is unmapped or
  disabled. Everything created is destroyed in `destroy()`/disable (AGENTS.md lifecycle rules).
- `org.gnome.desktop.interface enable-animations` false: the ball doesn't fly (see below); the
  eyes still follow the pointer (that's the function, not decoration).

## Bouncy ball
**Picker:** title "Bouncy ball", description "A ball that bounces around your desktop", spans
[1, 1], min [1, 1], max [2, 2], `keepAspect: true`.

**Pieces.** The widget card is the ball's *home*: a faint dashed circle (1 dp, onSurface at 30%)
the size of the ball, centered in the card. The ball itself is a separate actor, owned by the
widget, added to the desktop feature's widget layer (above wallpaper, icons and widgets, below
windows), so it moves freely over the whole desktop of the card's monitor. Removing the widget
removes the ball. Each Bouncy ball widget has its own ball.

**Look.** Ball diameter = 64 dp × the card's span (1 → 64 dp, 2 → 128 dp). A red sphere: radial
gradient from `#FF6B5E` (highlight side, offset up-left by 30% of the radius) through `#E53935` to
`#9E1B16` at the rim, plus a small soft specular highlight (white, 0→55% alpha) up-left, and one
thin darker seam arc (`#B71C1C`, 1.5 dp) across the ball so spin is visible. Highlight and shading
stay fixed (light from the top-left); only the seam rotates with the ball's angle. A separate
contact shadow actor: a flat ellipse (width 0.9 × diameter, height 0.18 × diameter) drawn as a
radial gradient black 0→28% alpha, sitting on the floor under the ball; its alpha and width shrink
linearly as the ball rises, gone at 3 diameters above the floor.

**Bounds.** The work area of the card's monitor (`Main.layoutManager.getWorkAreaForMonitor`):
the top bar and the taskbar are walls/floor. Recompute on `workareas-changed` and monitor
changes; a ball left outside after a change is clamped back inside.

**Physics** (stage pixels, scaled by the monitor's St scale factor so behavior matches at 1.0 and
1.667):
- Fixed time step 1/240 s, integrated with semi-implicit (symplectic) Euler; the frame callback
  runs as many steps as fit the real elapsed time (capped at 0.1 s per frame so a stall doesn't
  teleport the ball).
- Gravity 2500 dp/s² down. Air drag: v -= v × 0.15 × dt.
- Walls/floor/ceiling: reflect the normal velocity with restitution 0.78 (floor and ceiling) and
  0.82 (side walls); resolve penetration by moving the ball back onto the boundary.
- Spin: angular velocity ω (rad/s). On each contact the tangential velocity at the contact point
  is reduced by surface friction (coefficient 0.25 × the normal impulse, capped so it can't
  reverse), and the removed tangential impulse goes into spin, treating the ball as a solid
  sphere (I = 2/5 m r²). Rolling on the floor therefore converges to ω = vx / r. Rolling
  resistance while in floor contact: vx -= sign(vx) × min(|vx|, 180 dp/s² × dt).
- Ball–ball: two balls on the same monitor collide elastically along the center line (equal mass,
  restitution 0.9), with positional correction so they never overlap.
- Rest: when the ball is in floor contact with |vy| < 30 dp/s, |vx| < 8 dp/s for 0.5 s, snap vy and
  vx to 0, ω to 0, and **stop the frame callback**. A resting ball costs nothing.

**Start.** When the widget is created (added from the picker, or restored at login/enable) the
ball appears in its home and drops from there with a small random sideways velocity
(±150–350 dp/s).

**Interaction.** The ball actor is reactive on its circle only (pick: ignore presses outside the
radius so icons under its corners still get clicks).
- Press on the ball: grab it (it follows the pointer, physics paused, spin kept and damped).
- Release: throw it with the pointer's velocity, computed from the pointer samples of the last
  80 ms (least squares or first/last), capped at 6000 dp/s.
- A click without movement (< 4 dp, < 250 ms) kicks it: vy = −1800 dp/s, vx random ±300 dp/s.
- Click the empty home (the card) when the ball is away: the ball flies home along a 450 ms
  emphasized-decelerate ease, then drops in place.
- Drags of the widget card itself work as for every widget; the ball isn't moved by them.
- Use `Clutter.GrabState`/`global.stage.grab` the way the desktop's other drags do, so a release
  over a window still ends the drag.

**Reduce motion** (`enable-animations` false): no automatic drop or bounce; the ball sits on the
floor directly below its home. Dragging moves it; releasing sets it straight down on the floor.

**Frame driving.** One shared ticker for all balls (e.g. a `Clutter.Timeline` with `repeat_count
-1` on the ball layer, or the stage's frame clock via a `Clutter.Timeline` attached to the ball
actor), started when any ball is moving and stopped when all are at rest. Positions are applied
with `set_position` / `set_translation`; never `ease()` per frame. The seam rotates via the
DrawingArea redraw only when ω ≠ 0 (or via `rotation_angle_z` on the seam layer — pick the cheaper
one and say which).

## Eyes
**Picker:** title "Eyes", description "Eyes that follow your pointer", spans [1, 1], min [1, 1],
max [2, 2], `keepAspect: true` (Rev 1).

**Look.** Two eyes side by side, each an ellipse filling half the card width (minus a 6 dp gap
between them and 4 dp padding) and the full card height (minus padding). White sclera
(`#FFFFFF`), 2 dp outline in onSurface (dark ink in light, light ink in dark — read from the
widget's theme node like other widgets do). Pupil: a black circle (`#1B1B1F`) with diameter
0.38 × the eye's shorter axis, plus a tiny white catchlight (diameter 0.12 × pupil, offset up-left
by 0.25 × pupil radius).

**Tracking (XEyes math).** For each eye with center c and radii (rx, ry), pupil radius p: the
pupil may move inside the inner ellipse with radii (rx − p − 2 dp, ry − p − 2 dp). Let d = pointer
− c (stage coordinates). If d lies inside that inner ellipse, the pupil center is the pointer;
otherwise it's c + d scaled to the inner ellipse boundary (scale t = 1 / sqrt((dx/a)² + (dy/b)²)).
Pupil motion is direct (no easing), so it never lags.

**Pointer source: event-driven, never polled** (user, 2026-11-13: polling "sounds really fast
and a battery hog"). On Wayland the stage gets no motion events while the pointer is over a client
window, but mutter's cursor tracker does: connect `global.backend.get_cursor_tracker()`
`position-invalidated` (with `connectObject`), and on it schedule at most one
`Meta.LaterType.BEFORE_REDRAW` later per frame that reads `global.get_pointer()` and redraws the
pupils, exactly as `features/magicPointer.js` (~line 96) does for its wiggle detector. A still
pointer costs nothing; a moving one costs one small redraw per frame. Skip the redraw when the
pupils would move < 0.5 px. One shared connection for all Eyes widgets, connected only while at
least one Eyes widget is mapped and the overview is closed and the session isn't locked;
disconnected (and any pending later removed) otherwise. No timers.

**Blink.** Every 4–9 s (random) both eyes blink: the upper lid (sclera hidden from the top by a
filled shape in the card's surrounding — transparent, so draw the lid as the eye's outline color
at 85% alpha) closes over 90 ms and opens over 120 ms. No blink with `enable-animations` false.

## Tests
- Unit (`tools/toys-test.js`, run with `gjs -m`): physics step functions as pure code in
  `lib/widgets/ballPhysics.js` — free fall time to the floor within 2% of the analytic value;
  bounce apex ratio ≈ restitution²; energy never increases over 10 s of bouncing; a rolling ball
  converges to ω = v/r; two-ball head-on swap velocities; the ball comes to rest and the step
  function reports idle; throw velocity from synthetic pointer samples; clamping after a work area
  shrink. Eyes math in `lib/widgets/eyesMath.js`: pupil stays inside the inner ellipse for points
  in every direction and distance; pointer inside → pupil at pointer.
- Existing widget suites still pass (`tools/widgets-test.js`, `tools/desktop-test.js`, picker).
- The user checks both in a nested shell; no probe run while prototyping.

## Rev 5 (2026-11-13): Reset ball label on a chip
User: "the ball widget's 'reset ball' label is hardly legible. Draw a chip background behind
the text that's dynamic theme". The label (`BallWidget._resetLabel`) gets style class
`andromeda-widget-toy-chip`: padding 4px 12px, radius 8, 12 px weight 500 (stylesheet.css),
and `secondaryContainer` fill with `onSecondaryContainer` text from `dynamicColor.js`
`widgetRules` (static fallback #4a4458 / #e8def8). The 70 % `widgetInk` inline color is
dropped; the label keeps its centered allocation and visibility rule (shown while the ball is
away).

## Rev 6 (2026-11-18): Low gravity
User: "add low gravity mode to the ball game".
- **Setting.** Per ball, `item.config.lowGravity` (boolean; absent = off), saved through the widget's
  `saveConfig` like `ballSize`/`ballColor` and added to the `bouncy-ball` list in
  `lib/desktopStore.js` (disposable settings). No gsettings key, no prefs row.
- **Menu.** The ball's item menu (opened from the ball or its home card) gets a **Low gravity**
  switch row right after the Size section and before the Color row. Build it like the home menu's
  `HomeSwitch` rows in `features/desktopMenu.js` (a `PopupSwitchMenuItem` whose `activate()` only
  toggles, so the menu stays open; style classes `andromeda-desktop-rev2-row` +
  `andromeda-desktop-toggle-row`; wrapping label). Toggling saves `{lowGravity: value}` through the
  same `save` helper as Size and Color, guarded the same way (extension enabled, item still in the store).
- **Physics.** Low gravity is 1/12 of the normal 2500 dp/s², i.e. ~208 dp/s² (Rev 6a; first built at 1/6, user: "Make it more floaty").
  `stepBall` takes the gravity (dp/s², default 2500) as a new trailing parameter; the ball widget passes
  `ballGravity(config)` from `lib/widgets/ballConfig.js` (2500, or 2500 / 12 when `lowGravity`). The floor
  friction normal (`friction(ball, 0, -1, 2500 * scale * dt)`) uses the same gravity. Unchanged: wall/floor/
  ceiling restitution, air drag, the 40 dp/s² rolling resistance, rest thresholds, throw cap, ball-to-ball
  collisions (balls with different gravity collide as before; each falls with its own).
  Result: a dropped ball falls √12 ≈ 3.46× slower and a bounce rises 12× higher for the same launch speed,
  so it floats and the throw reaches the ceiling easily.
- **Live.** Toggling applies at once: a ball in flight changes its acceleration mid-arc; a ball at rest
  on the floor stays at rest; a parked ball stays parked. If the ball is resting on another ball or idle
  anywhere above the floor, wake it (`idle = false`, `restTime = 0`) and the runtime ticker.
- **Tests.** `tools/toys-test.js`: `ballGravity` default/on/garbage values; with low gravity a drop from
  the same height takes ~√12× longer to reach the floor than normal gravity (±5%); the low-gravity ball
  still comes to rest and reports idle; `setConfig({lowGravity: true})` saves, keeps size/color, and
  changes the gravity the next step uses. `tools/desktop-test.js`: the ball menu has the Low gravity
  switch between Size and Color, reflects the saved state, saves on toggle, and doesn't close the menu.
  `tools/widgets-test.js` / desktopStore test: `lowGravity` is a disposable ball setting.
- The user checks it in a nested shell; no probe while prototyping.
