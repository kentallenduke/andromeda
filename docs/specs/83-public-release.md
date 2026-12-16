# 83 Public release: independent code and public sources only (2026-11-25)

The repository will be published as open source (GPL-3.0-only). An audit (2026-11-25) found logic, assets and text that came
from a proprietary system image rather than from public sources. This spec records what replaces them. Rules for every later
change: implement from visible behavior; cite only public sources (AOSP, Chromium, GNOME, Material, freedesktop, public videos
and help pages); never copy from, or point to, a local copy of a proprietary image. `tools/check-public.sh` guards the text.

Lanes: **A** assets (icons → Material Symbols 400 v0.48.3; original clock dials; password shapes, battery art and the resize
icon verified against public AOSP android-17.0.0_r1). **C** specs and comments rewritten to behavior. **D** NOTICE, license
wording and the lint guard. **B** below: five pieces of logic redesigned clean-room (designed from requirements only), one kept
with public credit. Implementers: write each function new from this section; don't keep the old internals or constants.

## B1. Glint wiggle detector (`lib/wiggleDetector.js`) — stroke reversals
Requirement: rapidly shaking the pointer back and forth turns Glint on; ordinary fast moves, flicks, slow doodles and tremor
don't. Public API unchanged: `feed(x, y, tMs, isTouchpad)`, `ignore(t, pressed)`, `reset()`, `setSensitivity(0..3)`,
signal `'triggered'`; logical px; callers and schema untouched.
- State: `pivot` (sample where the current stroke started), `tip` (sample farthest from `pivot` so far), `prev` (last valid
  stroke vector or null), `chain` (count of valid reversing strokes), `lastT`, `ignoreUntil`, `cooldownUntil`.
- `feed` ignores non-finite coordinates or timestamps and timestamps earlier than `lastT` without changing state.
- `feed`: if `lastT` and `t - lastT >= 30000` → `ignoreUntil = max(ignoreUntil, t + 500)` (wake guard; `lastT` survives
  `reset()`). Set `lastT = t`. If a button is held, `t < ignoreUntil` or `t < cooldownUntil` → clear stroke state, return.
  `P = LEVELS[touchpad ? 'touchpad' : 'mouse'][level]`. No `pivot`, device kind changed, or gap since the previous sample
  `> P.ms` → `chain = 0; pivot = tip = S`; return. If `dist(S, pivot) >= dist(tip, pivot)` → `tip = S`; return (still
  extending). If `dist(S, tip) < 8` → return (turn hysteresis). Otherwise a turn: `v = tip - pivot`;
  `ok = |v| >= P.stroke && tip.t - pivot.t <= P.ms`; `chain = !ok ? 0 : (chain > 0 && cos(v, prev) <= -0.5) ? chain + 1 : 1`;
  `prev = ok ? v : null`; `pivot = tip; tip = S`; if `chain >= P.turns` → emit `'triggered'`, `cooldownUntil = t + 1000`,
  clear stroke state.
- `ignore(t, pressed)`: pressed → suppressed until release; release → `ignoreUntil = t + 400`; clear stroke state.
- Levels 0..3 as (turns, min stroke px, max stroke ms). Mouse: (6, 64, 150), (5, 48, 175), (4, 32, 200), (3, 24, 250).
  Touchpad: same turns and ms, strokes 48, 36, 24, 18. Higher levels fire on more gestures; not a strict superset (a pause just before a zigzag can reset one level's pivot and not another's).
- Unit test table (fired at levels 0/1/2/3): straight 50×40 px steps at 60 ms 0000; flick 1500 px in 250 ms 0000; flick
  800 px + 20 px overshoot 0000; zigzag 7 legs × 40 px at 60 ms mouse 0011, touchpad 0111; zigzag 28 px legs mouse 0001,
  touchpad 0011; zigzag 40 px at 260 ms/leg 0000; sine 5 Hz 120 px p-p sampled 125 Hz and 60 Hz 1111; same diagonal and with
  150 px/s drift 1111; sine 3 Hz 300 px 0111; sine 1.5 Hz 200 px 0000; 5 Hz 14 px tremor 0000; sawtooth travelling at ±45°
  0000; 200 px strokes with 300 ms dwell at each end 0000; fast out / slow back ×6 0000; 4 strokes 0001; 5 strokes 0011;
  circle 3.5 rev/s d 120 1111; circle 1 rev/s 0000. Stateful at level 2: cooldown, held button, 400 ms after a click, wake
  guard (31 s idle then a 420 ms wiggle → 0; continuing → 1).
- Probe (`tools/probe/probe-ext/extension.js`, the wiggle checks): "waypoint gap resets" uses 260 ms legs and expects none;
  "post-idle ignore" / "post-idle expires" use a gap of at least 30 s. Other checks unchanged.

## B2. Unlock reveal (`lib/unlockAnimation.js`) — center-out bloom
Requirement: after unlock, desktop items appear with a short, polished stagger; total time fixed for any grid.
- Replace the ring functions with `unlockOrder(items, columns, rows)` → `[{actor, delay}]`: for each item (deduped by actor)
  `u = (col + w/2 - columns/2) / (columns/2)`, `v` likewise for rows, `d = hypot(u, v)`;
  `delay = (d - dMin) / (dMax - dMin)`, or 0 if all equal. And `revealFrame(delay, fraction)`:
  `p = clamp((fraction - 0.4 * delay) / 0.6, 0, 1)`, `e = emphasizedDecelerate(p)` (the existing emphasized curve) →
  `{alpha: e, scale: 0.9 + 0.1 * e, translation: 0.06 * (1 - e)}`.
- `HOME_UNLOCK_TIME = 500` ms (200 ms stagger span, 300 ms per item). Drop the unused `hotseat` parameter. `_start` keeps
  `[{record, delay}]` and paints per item. The taskbar fade (300 ms; public AOSP `TaskbarViewController` keyguard alpha), the
  content/backdrop stages, lifecycle and `_paintActors` stay. Remove comments that quote other implementations' amplitudes.
- Tests (`tools/unlock-anim-test.js`, `tools/probe/unlockAnimation.js`): center delay 0, corners 1, mirrored cells equal, a
  widget uses its span center, empty and single-item grids, `revealFrame(·, 0) = {0, 0.9, 0.06}`, `(·, 1) = {1, 1, 0}`,
  monotone, a 20×20 grid completes in 500 ms. Probe `PROBE_MODE=shots` at 1, 1.667, 2 must show the bloom.

## B3. Desk preview packing (`lib/deskLayout.js`) — Chromium's overview grid
Public source: Chromium `ash/wm/overview/overview_grid.cc` @8146efb2 (BSD-3-Clause; header in the file, row in NOTICE.md):
`OverviewGrid::GetWindowRects` (bisect on row height, row balancing with `right_bound`, the last-adjustment pass, vertical
offset `(bottom - max_bottom) / 2`), `FitWindowRectsInBounds`, `MaybeCenterOverviewItems`; item width
`max(1, floor(w * (H - header) / h))` as in `CalculateWidthAndMaybeSetUnclippedBounds`.
- Height search bounds: Chromium's `low = gap`, `high = max(low, effH + 1)`, with our guard `low = max(gap, ceil(header) + 1)`.
  No row cap, no minimum width; omit Chromium's `kMaxHeight = 512` (the desk card bounds the previews).
- Margins: one pass with fixed insets, 24 left/right and 48 top/bottom in card dp; `padding: 0` (half mode) means no inset.
- No repacking of a placed subset: the final pass places what fits, the rest return `null` (needs hundreds of windows).
- Pack only frames with finite, positive width and height, leaving `null` at invalid input indices and keeping each valid slot at its original index.
- Pass the core bounds extended by one gap on the right and bottom (Chromium reserves a trailing gap), center against the
  unextended bounds. Work in integer card dp `(0, 0, floor(W * scale), floor(H * scale))`, map back with `/ scale` rounding
  outward (drops today's epsilon workaround).
- Tests: probe `desksLayout` drops "at most five rows" and "minimum window width", margins become 24/48, gap and aspect checks
  stay; `tools/desks-windows-test.js` add 60 windows all placed and a balanced-rows case. Check the 48 dp top inset clears the
  card's overlay in the probe shots.

## B4. Screen capture placement (`lib/screenCapture.js`)
- `shutterPlacement` (same signature): `g = 16 * scale`, `safe` = area inset by `g`. Obstacles: the toolbar inflated by `g`
  and the pill slot from `pillPlacement()` (always reserved, so the button doesn't jump when the pill appears). Inside,
  centered, only if the region is at least the button plus `2g` on both axes. Otherwise candidates above, below the pill slot
  (`y = pill.y + pill.h + g`), right and left, each `g` from the region, centered and slid along the free axis into `safe`;
  valid if inside `safe` and clear of obstacles. Pick the valid candidate whose center is nearest the region center; ties go
  above, below, right, left. If none is valid, the current Andromeda fallback (clamped candidates plus the four
  toolbar-hugging slots), nearest first; else `null`. Test changes in `tools/screen-capture-test.js` (~50-63):
  `{130,100}`→`{130,116}`, `{270,265}`→`{270,281}`, `{400,210}`→`{400,226}`, others unchanged; add region 220×60 at
  (200,200) → `{210,148}`.
- Shelf dismissal from public AOSP `packages/SystemUI/src/com/android/systemui/screenshot/ui/ScreenshotAnimationController.kt`
  @67946e08 (Apache-2.0): `shelfAdjustedVelocity = dir * max(1.5, (v ?? 0) * dir)` px/ms with
  `dir = shelfDismissDirection(...)` (`MINIMUM_VELOCITY` 1.5). At release, freeze the shelf's geometry at its last allocated
  box, even if a new allocation is pending. Take the box's leading edge in `dir` and add the current translation. The signed
  distance `d` is the capture monitor's edge in `dir` minus that translated edge. For an animated dismissal, finish immediately
  at alpha 0 if `d * dir <= 0`. Otherwise animate to `currentTranslation + d`, with `alpha = 1 - fraction`, duration
  `|d / velocity|` ms, and Android's default ValueAnimator interpolator (accelerate-decelerate,
  `cos((t + 1)π) / 2 + 0.5`). Replaces `SHELF_DISMISSAL`'s spring and `shelfDismissalFrame`'s spring math.
  The velocity tests in `tools/screen-capture-test.js` expect -1.5 for `[0.005,100]`, 1.5 for `[-0.005,900]` and `[-3,900]`,
  and -3 for `[-3,100]`. The fade starts at the current translation and alpha 1 and ends at the monitor edge at alpha 0.
- Only the leading edge of the allocation determines the endpoint. The shadow may overhang a monitor edge during the fade
  and reaches alpha 0 with the shelf. Swipe, return and dismissal use no monitor clip.

## B5. Media seek wave (`features/media.js`) — AOSP's public look as an exact sine
Public source: AOSP `SquigglyProgress.kt` and `dimens.xml` @android13-release (Apache-2.0). Wavelength 20 dp, peak amplitude
1.5 dp, drift 8 dp/s toward the end (user, 2026-12-14; period 2500 ms), stroke 2 dp; taper
`env(x) = clamp((playhead - x) / (1.5 * λ), 0, 1)` (AOSP `transitionPeriods` 1.5): flattens into the thumb, flat beyond.
GLSL: delete `bezierDistanceSquared`, `bezierDistance`, `segmentDistance`; `f(x) = -amp * scale * env(x) *
sin(2π (x + phase * scale) / (λ * scale))` and `f'`; distance `e = p.y - f(p.x)`, `s = f'(p.x)`,
`x1 = p.x + e * s / (1 + s * s)`, `d = length(p - vec2(x1, f(x1)))`; clip band `(SEEK_AMPLITUDE + 2) * scale`;
`SEEK_AMPLITUDE` 3 → 1.5 (now the peak; same visible height). Spring, uniforms, thumb and track unchanged. Update
`tools/media-test.js` (~855 constants, ~914 source markers), `tools/media-widgets-test.js` (~179).

## B6. Taskbar overflow (`lib/taskbarOverflow.js`) — kept, now literally the public formulas
Public source: AOSP Launcher3 `quickstep/src/com/android/launcher3/taskbar/TaskbarOverflowView.java` @2ba37234 (Apache-2.0):
item X/Y offsets with RTL, 4-item cap, draw order, 0.61 and 0.83, and the 1000 ms animation segments (0-0.5, 0-0.6, 0.5-0.6,
0.5-1). Switch the four expressions that differ to the public ones: stroke `R / 5`, mini icon size `2(R - stroke) * 0.61`,
center offset `R - size / 2 - stroke`, ring radius `size / 2 + stroke`. Keep `count === 1 → {0, 0}` (our guard). Credit the
file and revision in a header comment and NOTICE.md. Probe screenshot of an overflowed taskbar at 1.667.

## Acceptance
Unit + lint pass; `tools/probe/select.sh <base> --run` passes; shots at 1, 1.667, 2 for unlock (B2), desks overview (B3),
screen capture shutter (B4), media chip seek bar (B5) and taskbar overflow (B6) look right.
