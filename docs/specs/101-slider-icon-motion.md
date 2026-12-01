# 101 — Volume and brightness slider icon motion

User request (2026-11-29): animate the volume and brightness icons while the level changes, in the
on-screen display and in Quick Settings; "the sun icon turns just like Windows 11". The user reviewed
six concepts in a live preview and picked **B2 (Turn and rays)** for brightness and **V1 (Stepped
waves)** for volume.

**The reference is `docs/specs/101-slider-icon-motion-reference.html`** (the reviewed preview, copied
verbatim). Its `CONCEPTS` entries `B2` and `V1` hold the drawing (`sun()`, `scaled()`, `cross()`,
the `P` paths) and the motion (`spring()`, `volInit`/`volStep`, `tw`/`twTo`/`twStep`) on the 16-unit
icon grid. Port those two entries 1:1; B1, B3, V2 and V3 were not chosen and are not built. When this
text and the reference disagree, the reference wins.

## Scope
- **Brightness (B2):** the Quick Settings brightness slider icon (stock `BrightnessItem`,
  `item._iconButton.child`) and the brightness OSD's icon (`features/osd.js`, kind `brightness`).
- **Volume (V1):** the Quick Settings output volume slider icon (the `St.Icon` that
  `_restyleSlider` already puts in `item._iconButton` for `OutputStreamSlider`) and the volume OSD's
  icon (kind `volume`).
- Not animated: the microphone (input) slider, the keyboard backlight OSD, spec 99's per-monitor DDC
  sliders (they have no icon), generic OSDs, the top bar volume indicator.
- No settings key and no prefs row: always on, like specs 90 and 91.

## Brightness: B2 "Turn and rays"
Drawn on the 16 grid, centered at (8, 8):
- Core: a filled circle, r 4.
- Eight rays at angles `k·45° + θ` (k = 0…7): each a stroked segment, width 2, round caps, from radius
  6 to radius `6 + L`. At L = 0 a ray is a round dot (r 1) at radius 6; Cairo draws a zero-length
  segment with round caps as a dot, so keep the segment and don't special-case it.
- θ = level · π (half a turn from 0 to 100%; turning clockwise as the level rises in LTR). L = level.
  level = `slider.value / slider.maximum_value`, clamped to 0…1.
- **Motion:** θ and L each follow their target through a critically damped spring,
  `vel += (ω²·(target − x) − 2ω·vel)·h; x += vel·h`, ω = 26 rad/s, integrated in substeps of at most
  4 ms from the frame clock's real elapsed time. Stop the timeline when `|target − x| < 1e-4` and
  `|vel| < 1e-3` for both (then set x = target exactly).
- The icon is **always drawn** while the feature is on (its rest shape depends on the level), never
  handed back to the stock texture.

## Volume: V1 "Stepped waves"
States follow the icon name the slider or OSD already sets: `audio-volume-muted|low|medium|high-symbolic`
→ s = 0, 1, 2, 3 (the thresholds stay stock's; only the change between names animates).
- Shapes: the stock Adwaita paths copied in the reference (`P.body`, `P.inner`, `P.outer`).
- Three tweened values: inner `i` (target `s ≥ 1 ? 1 : 0`), outer `o` (target `s = 3 ? 1 : s = 2 ?
  0.34902 : 0`; 0.34902 is Adwaita's fill-opacity for the dim wave), cross `x` (target `s = 0 ? 1 : 0`).
  Each tween eases ease-out cubic from its current value to a new target: 200 ms for i and o, 240 ms
  for x; a new target mid-tween restarts from the current value.
- Draw: body always; inner with alpha `i·(1 − x)`, scaled about (7, 8) by `0.6 + 0.4·i`; outer with
  alpha `o·(1 − x)`, scaled about (7, 8) by `0.6 + 0.4·min(1, o / 0.34902)`; cross with
  `p1 = clamp(2x)`, `p2 = clamp(2x − 1)`, alpha `clamp(3x)`, width 2, round caps: segment
  (10, 6)→(10 + 4p1, 6 + 4p1), then (14, 6)→(14 − 4p2, 6 + 4p2) once p2 > 0.
- Rest frames (s = 0…3, tweens done) must match the stock Adwaita icons (see Checks).
- **Pass-through names** (headphones changed by Rev 1): headphone icons (`outputHeadphoneIcon`), `audio-volume-overamplified-symbolic`
  and any other name show the plain `St.Icon` as today. A change into or out of one is an instant cut,
  never animated; coming back to a drawn state starts from that state's rest frame.

## Rendering (shared)
- New `lib/sliderIconMotion.js`:
  - Pure state + drawing, no St (unit-testable in gjs): `SunMotion` and `VolumeMotion` with
    `snap(...)` (set to a state with no animation), `setTarget(...)`, `advance(ms)` → still animating?,
    `draw(cr, {size, rtl})`. Reuse `lib/svgPath.js` (`compileSvgPath`) for the Adwaita paths, as
    `lib/qsIconMotion.js` does.
  - A `SliderGlyph` widget registered with `GObject.registerClass`: an `St.Widget` with a
    `Clutter.BinLayout` holding a plain `St.Icon` (same `icon_size` as the glyph it replaces: 20 in QS,
    24 in the OSD) and an `St.DrawingArea` over it. It takes the style classes the old glyph had, so
    `SliderOverlayLayout`'s `chromeos-qs-slider-icon-rest` toggling and the OSD's
    `chromeos-osd-slider-icon` keep working; the drawing area inherits `color` from it.
  - API: `setLevel(level)` (brightness), `setIconName(name)` / `setGicon(gicon)` (volume; parses
    `audio-volume-*` names out of a `Gio.ThemedIcon`), `destroy()`.
  - While a drawn state shows, the `St.Icon` is hidden (`opacity 0`) and the drawing area paints; for a
    pass-through name the drawing area is cleared and the `St.Icon` shows.
- HiDPI and color as `features/qsIconMotion.js` `IconOverlay` does: paint at
  `get_surface_size()` physical px, map the 16 box to `icon_size × scale_factor` centered in the area,
  color from the widget's theme node foreground color read in the paint (it changes with the
  rest/on-accent class).
- RTL: mirror the drawing about x = 8 (the stock icons have `-rtl` variants) and turn the sun the other
  way, so it still follows the slider.
- Frames: one `Clutter.Timeline` (actor = the drawing area) runs only while something animates;
  each `new-frame` advances by the real elapsed ms and calls `queue_repaint()`. Never size, relayout
  or restyle from a frame.
- **Animate only while mapped.** A change while the glyph is unmapped snaps. The first state after
  creation snaps (no animation from nothing), so an OSD that appears or a QS menu that opens shows the
  current icon at rest.
- **Animations off / reduced motion:** `adjustAnimationTime(1000) === 0` or
  `St.Settings.get().reducedMotion === REDUCE` → snap every change (the sun still shows its level's
  turn and rays). Otherwise durations go through `adjustAnimationTime` (spec 90 rule: not
  `motionTime`), and the spring's ω is divided by `adjustAnimationTime(1000) / 1000`.

## Hooks
- `features/quickSettings.js` `_restyleSlider`:
  - `OutputStreamSlider`: create the `SliderGlyph` (icon_size 20) where the code now creates
    `icon.child = new St.Icon({icon_size: 20})`; `syncIcon` calls `setIconName(item.getIcon() ??
    'audio-volume-high-symbolic')`. The existing restore of `saved.iconChild` stays.
  - `BrightnessItem` (`this._brightness?.quickSettingsItems[0]`, the item `_pairNightLight` uses):
    save `icon.child`, put a `SliderGlyph` in its place, drive `setLevel` from the slider's
    `notify::value` / `notify::maximum-value`; restore the saved child on disable/unrestyle exactly like
    the volume path.
- `features/osd.js` `_buildSlider` for kinds `volume` and `brightness`: `this.glyph` becomes a
  `SliderGlyph` (icon_size 24, style class `chromeos-osd-slider-icon`, initial opacity 0 as now).
  Every place that writes `this.glyph.icon_name` / `this.glyph.gicon` for these kinds goes through
  `setIconName` / `setGicon`. Brightness level comes from the OSD's own slider value (its value
  follows key presses through `_setLevel` and drags directly). The keyboard and generic kinds keep
  their `St.Icon`.
- Everything created is destroyed in `disable()` / when the OSD content is cleared; every timeline is
  stopped; every replaced child restored. Run in the session modes the hosting feature already uses
  (both Quick Settings and the OSD: `user`, `unlock-dialog` and `gdm`, so the lock and login screens
  animate too).

## Checks
- `tools/slider-icon-motion-test.js` (gjs, no display), added to `tools/run-unit-tests.sh`:
  - Volume rest frames for muted/low/medium/high rasterized with Cairo at 24 px match the Adwaita
    SVGs from `/usr/share/icons/Adwaita/symbolic/status/` rasterized with Rsvg (small tolerance).
  - Every volume transition between two of the four states: the frame at t = 0 equals the start state's
    rest frame and the frame after 240 ms equals the end state's rest frame; a retarget mid-tween is
    continuous (no jump between consecutive frames).
  - Sun: at levels 0, 0.5 and 1 θ is a multiple of 45°, so the frame equals the level's unrotated
    frame; a step 0 → 1 is visually settled by 250 ms (every ray tip within half a
    physical px of rest at 24 px and scale 2), and the timeline stops at the exact thresholds (about 600 ms); `snap` paints the target immediately; RTL mirrors.
- Probe: one step that shows the volume OSD and the brightness OSD with stepping levels
  (`Main.osdWindowManager.show`), opens Quick Settings, sets the brightness and volume slider values,
  toggles mute, and checks no JS errors or CRITICALs. Add the step and `lib/sliderIconMotion.js` to
  `tools/probe/coverage.json`.
- Display scale 1, 1.667 and 2 (icon stays crisp and centered), RTL, light and dark (color follows the
  icon's class: on-accent over the fill, normal ink over the empty track).

## Rev 1 — Headphones: H1 "Thump" + mute slash (user pick, 2026-11-30)
The preview gained a Headphones section (H1–H3); the user picked **H1**. The reference file is updated
(its `CONCEPTS` entry `H1` plus `P.hp`, `slash()`, `hpMute`). This replaces the base spec's
"headphone icons are pass-through": `audio-headphones-symbolic` and `audio-headset-symbolic` (the names
`outputHeadphoneIcon` returns) are now drawn by `SliderGlyph` in both QS and the OSD. Overamplified and
unknown names stay pass-through.

- **Shapes:** the Adwaita `audio-headphones-symbolic` and `audio-headset-symbolic` paths (16 grid,
  copied from `/usr/share/icons/Adwaita/symbolic/devices/`), filled. The rest frame (no thump, not
  muted) must match the Adwaita SVG like the volume rest frames do.
- **Thump:** keep `em` (the level the last thump fired at). Each step: if not muted and
  `level − em ≥ 0.055`, start a thump (`kick = 0`) and set `em = level`; if `level < em`, set
  `em = level` (falling never thumps). `kick` runs 0 → 1 over 240 ms (linear). Draw the whole icon
  scaled about (8, 9) by `x = 1 + 0.1·b`, `y = 1 − 0.04·b`, with `b = sin(π·kick)`. The level here is
  the same `slider.value / slider.maximum_value` the brightness path uses (QS slider, or the OSD's own
  slider), clamped to 0…1. The threshold is **0.055**, not the preview's 0.06: gsd's default volume
  step is 6%, and PulseAudio's integer volumes can land a key press just under 0.06, so every
  volume-up press thumps once, as in the preview; a drag thumps about every 5.5%.
- **Mute slash:** tween `x` to 1 when the stream is muted or the level is 0 (240 ms, ease-out cubic,
  retarget from current value), else 0. Draw on with `e = lerp(1.5, 14.5, x)`: first clear a stroke
  from (1.5, 1.5) to (e, e), width 4.2, round caps (Cairo `Operator.CLEAR` inside a group, as spec 90's
  slashes do), then stroke the same segment width 2, round caps. Muted state comes from the item's
  stream (`stream.is_muted`) in QS and from the OSD's level/icon request (level 0 or the muted name) in
  the OSD.
- **Switching** between speaker and headphone outputs is an instant cut (no animation between the
  two icon families). Mirrored in RTL like the others.
- **Checks:** extend `tools/slider-icon-motion-test.js`: headphone and headset rest frames match Adwaita;
  thump fires at +0.055 and not on falls; slash frame at x = 1 equals the muted rest; snap paints the
  muted rest immediately.
- **Wiring:** the volume `SliderGlyph` also takes `setLevel(level)` and `setMuted(muted)`; a headphone
  name selects the headphone drawing, the four `audio-volume-*` names the V1 drawing. QS: level from the
  output slider (`notify::value`), muted from `item.stream?.is_muted` on `stream-updated` (the headphone
  icon override in `lib/audioIcons.js` hides the muted name). OSD: level from the OSD's slider, muted
  when the requested icon is `audio-volume-muted-symbolic` or the level is 0, and from the item's
  stream on `stream-updated` while the OSD shows.

## Rev 2 — Review fixes (manager, 2026-11-30)
- **Volume level is relative to 100%.** For the volume and headphone glyphs (QS and OSD) the level is
  `min(1, slider.value)`, never `value / maximum_value`: with over-amplification allowed the slider's
  maximum is about 1.5, and dividing by it shrank each 6% key step to about 0.039, so the headphone
  thump fired only every second press. Brightness keeps `value / maximum_value` (its maximum is 1).
- Session modes and the sun's settle check were restated above (wording only; behavior unchanged).
- Known and unchanged: with both Quick Settings and Status Icons off, nothing holds
  `acquireOutputIcons`, so the OSD can't tell headphones from speakers (true before this spec too).

## Rev 3: DDC brightness slider (user report, 2026-11-30)

Bug: on a desktop with an external monitor the brightness icon in Quick Settings didn't move.
Spec 99's `DdcBrightnessItem` replaces the stock brightness slider there, and Rev 0 installs the
B2 sun only on `quickSettings._brightness.quickSettingsItems[0]`.

- The DDC brightness slider's icon is the same B2 sun as the stock slider, driven by its main
  slider (`value / maximum_value`), with the same snap rules. Its per-monitor rows still have no icon.
- The OSD is unchanged (DDC has no brightness-key OSD).
- Unit test or probe (`ddcBrightness`): the DDC item gets the glyph and its level follows the slider.

## Rev 4: Headphones H5 "Bass punch" (user pick, 2026-11-30)

User idea: the headphone thump should get more aggressive the louder the volume is, and still thump
when the volume goes down, more softly as it gets quieter. The user reviewed four clips (H1 as shipped,
H4 scaled thump, H5 bass punch, H6 punch and rattle) and picked **H5**. The reference is
`docs/specs/101-headphone-thump-reference.html` (`CONCEPTS` entry `H5`, with `stepped()`,
`zetaOf`, `W`, `peakGain`, `springKick`, `springStep`, `flexed` and `squared`). It replaces Rev 1's
thump only; the shapes, the mute slash, the threshold and Rev 2's level stay.

- **Steps go both ways.** Keep `em`. If not muted and the level is at least 0.005: when
  `level − em ≥ 0.055` **or** `level − em ≤ −0.055` (same rounding allowance as now), fire a thump and
  set `em = level`. Muted or below 0.005: set `em = level`, no thump. Falls no longer just lower `em`.
- **Strength follows the level:** `strength(level) = 0.015 + 0.2 · level²` (the fraction the icon
  widens at the peak; 2% at 10%, 6.5% at 50%, 21.5% at 100%). The level is the one the step fired at.
- **Spring, not a fixed pulse.** One value `f` (flex) with velocity, rest 0. Per substep (≤ 4 ms,
  semi-implicit Euler as `SunMotion` does it: `vel += (−ω²·f − 2ζω·vel)·h; f += vel·h`):
  - `ω = 34 / timeScale` rad/s (about 5.4 Hz), with `timeScale = adjustTime(1000) / 1000` as the sun.
  - `ζ = lerp(0.8, 0.28, level)` from the current target level: one soft swell when quiet, a hit that
    rebounds once or twice when loud.
  - A thump adds `strength · ω / G(ζ)` to the velocity, with
    `G(ζ) = exp(−ζ/√(1−ζ²) · atan2(√(1−ζ²), ζ))`, so a thump from rest peaks at `strength`.
    Thumps add to whatever motion is running, so quick key presses stack.
  - Clamp `f` to −0.15…0.35; at a bound, zero any velocity pushing past it.
  - Settled when `|f| < 1e-4` and `|vel| < 1e-3`: set both to 0 and stop (no timeline while still).
- **Draw:** scale the whole headphone or headset about (8, 9) by `x = 1 + f`, `y = 1 − 0.45·f`, then
  the mute slash exactly as Rev 1. At `f = 0` the frame is the Adwaita rest frame.
- **Room to flex.** At `f = 0.35` the icon is about 1.5 grid units wider than the 16 box on each side,
  so the drawing area may not stop at the icon. `SliderGlyph` keeps its preferred size from the icon
  (layout unchanged), but allocates the drawing area `ceil(icon_size / 4)` logical px larger on every
  side (× `scale_factor`), centered on the icon box. `_paint` already centers the 16 box in the
  surface. No negative margins (AGENTS.md); do it in the widget's allocation, and the area stays
  non-reactive. Check that nothing above the glyph clips it in QS (`_iconButton`) or the OSD.
- **Animations off / reduced motion:** no thump (snap, as now).
- **Checks** (`tools/slider-icon-motion-test.js`, replacing Rev 1's thump assertions):
  - Thump fires at +0.055 **and** −0.055; not while muted; not below the threshold.
  - From rest, the peak `f` of one thump is within 5% of `strength(level)` at levels 0.1, 0.5 and 1.
  - At level 0.1 the motion has no undershoot below −0.005; at level 1 it undershoots (rebounds).
  - Ten thumps 30 ms apart at level 1 never take `f` past 0.35, and the motion settles and
    `advance` returns false within 1.5 s of the last one.
  - The rest frame still matches Adwaita; RTL mirrors.
  - Probe: the existing slider-icon step still passes at scale 1, 1.667 and 2; save a QS and an OSD
    shot mid-thump at 100% to check nothing clips the icon.
